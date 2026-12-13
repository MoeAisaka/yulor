import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import type { AccountQuotaProvider, AccountQuotaWindow } from 'lmc-wire';
import { findAgyBin } from '../agy/constants';

const execute = promisify(execFile);
const obj = (v: any): Record<string, any> => v && typeof v === 'object' && !Array.isArray(v) ? v : {};

type ExecAgyFn = (
    file: string,
    args: readonly string[],
    options: {
        cwd: string;
        timeout: number;
        maxBuffer: number;
        windowsHide: boolean;
        encoding: 'utf8';
    },
) => Promise<{ stdout: string; stderr: string }>;

function isUsageSubcommandUnsupported(error: any): boolean {
    const combined = `${String(error?.stderr ?? '')}\n${String(error?.stdout ?? '')}\n${String(error?.message ?? '')}`;
    return /unknown\s+(?:sub)?command|unrecognized\s+(?:command|arguments?)|invalid\s+choice|unexpected\s+argument|usage:\s+agy/i.test(combined);
}

const TRANSIENT_NETWORK_ERROR_RE = /tls:|x509:|certificate|handshake|timed?\s*out|deadline exceeded|econnreset|econnrefused|enotfound|network is unreachable|\beof\b/i;

function classifyAgyCliFailure(error: any): { status: 'ERROR'; error: string } {
    const combined = `${String(error?.stderr ?? '')}\n${String(error?.message ?? '')}`;
    if (TRANSIENT_NETWORK_ERROR_RE.test(combined)) {
        return { status: 'ERROR', error: '' };
    }
    if (/not.*available.*location|region|eligibility/i.test(combined)) {
        return { status: 'ERROR', error: 'region restricted' };
    }
    if (/sign in|not authenticated|unauthenticated/i.test(combined)) {
        return { status: 'ERROR', error: 'sign in required' };
    }
    return { status: 'ERROR', error: '' };
}

function tryParseStructuredJson(text: unknown): Record<string, any> | null {
    if (typeof text !== 'string' || !text.trim()) return null;
    try {
        const parsed = JSON.parse(text);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

/**
 * Query Antigravity quota via `agy usage --json` (agy 1.5.22+ single fast path),
 * falling back cleanly to `agy models` + `agy --print /usage --output-format json`
 * only when running against older agy versions that lack the `usage` subcommand.
 */
export async function invokeAgyQuotaCommand(
    exec: ExecAgyFn = execute,
    binary: string | null | undefined = findAgyBin(),
): Promise<unknown> {
    if (!binary) return { status: 'NOT_INSTALLED' };
    const options = { cwd: tmpdir(), timeout: 45_000, maxBuffer: 256 * 1024, windowsHide: true, encoding: 'utf8' as const };

    try {
        const { stdout } = await exec(binary, ['usage', '--json'], options);
        const parsed = tryParseStructuredJson(stdout);
        if (parsed) return parsed;
        return { status: 'ERROR' };
    } catch (error: any) {
        const parsedStdout = tryParseStructuredJson(error?.stdout);
        if (parsedStdout && typeof parsedStdout.status === 'string') {
            return parsedStdout;
        }
        if (!isUsageSubcommandUnsupported(error)) {
            return classifyAgyCliFailure(error);
        }
    }

    // Legacy fallback for agy < 1.5.22 (`models` fails closed when signed out).
    try { await exec(binary, ['models'], options); }
    catch (error: any) { return classifyAgyCliFailure(error); }
    try { return JSON.parse((await exec(binary, ['--print', '/usage', '--output-format', 'json', '--print-timeout', '15s'], options)).stdout); }
    catch (error: any) {
        const parsedStdout = tryParseStructuredJson(error?.stdout);
        return parsedStdout ?? classifyAgyCliFailure(error);
    }
}

export function unavailableAgy(status: AccountQuotaProvider['status'], now = Date.now()): AccountQuotaProvider {
    return { engine: 'agy', plan: null, status, checkedAt: now, capturedAt: null, stale: true, refreshFailed: true, windows: [], groups: [], resetCredits: null };
}
/** Project only recognized quota pools. Never send account/project IDs or raw errors. */
export function projectAgyQuota(raw: unknown, now = Date.now()): AccountQuotaProvider {
    const root = obj(raw), command = obj(root.command), data = obj(command.data);
    if (root.status !== 'SUCCESS') {
        const error = typeof root.error === 'string' ? root.error.toLowerCase() : '';
        if (TRANSIENT_NETWORK_ERROR_RE.test(error)) {
            return unavailableAgy('unavailable', now);
        }
        return unavailableAgy(/not.*available.*location|region|eligibility/.test(error) ? 'region_restricted' : /sign in|not authenticated|unauthenticated/.test(error) ? 'sign_in_required' : 'unavailable', now);
    }
    if (!['usage', 'quota'].includes(command.name) || root.num_turns !== 0 || !Array.isArray(data.groups)) return unavailableAgy('unavailable', now);
    const groups: NonNullable<AccountQuotaProvider['groups']> = [];
    for (const value of data.groups) {
        const group = obj(value);
        const id = group.name === 'Gemini Models' ? 'gemini' : group.name === 'Claude and GPT models' ? 'claude_gpt' : null;
        if (!id || groups.some(g => g.id === id) || !Array.isArray(group.buckets)) continue;
        const windows: AccountQuotaWindow[] = [];
        for (const value of group.buckets) {
            const bucket = obj(value);
            const wid = bucket.window === 'weekly' ? 'seven_day' : bucket.window === '5h' ? 'five_hour' : null;
            if (!wid || windows.some(w => w.id === wid)) continue;
            const fraction = bucket.remaining_fraction;
            const reset = typeof bucket.reset_time === 'string' ? Date.parse(bucket.reset_time) : NaN;
            windows.push({ id: wid, remaining: typeof fraction === 'number' && Number.isFinite(fraction) && fraction >= 0 && fraction <= 1 ? fraction * 100 : null,
                resetsAt: Number.isFinite(reset) && reset > 0 ? reset : null, durationMins: wid === 'five_hour' ? 300 : 10080, pending: false });
        }
        if (windows.length) groups.push({ id, windows });
    }
    if (!groups.length) return unavailableAgy('unavailable', now);
    return { ...unavailableAgy('ready', now), capturedAt: now, stale: false, refreshFailed: false, groups };
}

/** A failed check changes status, never the values/time of a verified sample. */
export function retainAgyQuotaSample(previous: AccountQuotaProvider | null | undefined, current: AccountQuotaProvider): AccountQuotaProvider {
    if (current.status === 'ready' || !previous?.capturedAt || !previous.groups?.length) return current;
    return { ...current, capturedAt: previous.capturedAt, groups: previous.groups,
        windows: previous.windows, resetCredits: previous.resetCredits, stale: true, refreshFailed: true };
}

/** Opt-in, serialized, five-minute cache. Native read-only command; no credential access. */
export function createAgyQuotaReader(run = (): Promise<unknown> => invokeAgyQuotaCommand()) {
    let cached: AccountQuotaProvider | null = null, at = 0, pending: Promise<AccountQuotaProvider> | null = null;
    return (force = false) => {
        if (!force && cached && Date.now() - at < (cached.status === 'ready' ? 300_000 : 30_000)) return Promise.resolve(cached);
        if (pending) return pending;
        pending = run().then(raw => obj(raw).status === 'NOT_INSTALLED' ? unavailableAgy('not_installed') : projectAgyQuota(raw), () => unavailableAgy('unavailable'))
            .then(result => { cached = retainAgyQuotaSample(cached, result); at = Date.now(); return cached; }).finally(() => { pending = null; });
        return pending;
    };
}
export const readAgyQuota = createAgyQuotaReader();
