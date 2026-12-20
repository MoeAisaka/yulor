import { execFile } from 'node:child_process';
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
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

const TRANSIENT_NETWORK_ERROR_RE = /tls:|x509:|certificate|handshake|timed?\s*out|deadline exceeded|econnreset|econnrefused|enotfound|network is unreachable|no route to host|unexpected eof|connection reset|socket hang up|proxy|\beof\b/i;
const AGY_CLI_LOG_NETWORK_AUTH_RE = /token (?:refresh|validation) failed due to network error|oauth2\.googleapis\.com\/token[^\n]*(?:eof|timed?\s*out|refused|reset|unreachable|proxy)/i;
const AGY_CLI_LOG_TAIL_BYTES = 8 * 1024;
const AGY_CLI_LOG_MAX_AGE_MS = 60_000;

let agyEgressUnreachableProvider: (() => boolean) | null = null;

/** Registers a live daemon egress-health callback so network/proxy outages never get misclassified as signed-out. */
export function setAgyEgressUnreachableProvider(fn: (() => boolean) | null): void {
    agyEgressUnreachableProvider = fn;
}

const AGY_CLI_LOG_GLOG_TS_RE = /^[IWEF](\d{2})(\d{2})\s+(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?/;

function parseRecentGlogLineTimestampMs(line: string, now: number): number | null {
    const m = AGY_CLI_LOG_GLOG_TS_RE.exec(line);
    if (!m) return null;
    const month = Number(m[1]) - 1;
    const day = Number(m[2]);
    const hour = Number(m[3]);
    const minute = Number(m[4]);
    const second = Number(m[5]);
    const nowDate = new Date(now);
    const years = [nowDate.getUTCFullYear() - 1, nowDate.getUTCFullYear(), nowDate.getUTCFullYear() + 1];
    let bestTs: number | null = null;
    let bestDiff = Infinity;
    for (const yr of years) {
        // Go glog formats timestamps in the host OS local timezone (same host as lmc-cli).
        const candidate = new Date(yr, month, day, hour, minute, second).getTime();
        if (!Number.isFinite(candidate)) continue;
        const diff = Math.abs(now - candidate);
        if (diff < bestDiff) {
            bestDiff = diff;
            bestTs = candidate;
        }
    }
    return bestTs;
}

/**
 * Inspects the tail of `~/.gemini/antigravity-cli/cli.log` only when freshly updated within `maxAgeMs`.
 * When an upstream proxy drops OAuth token refresh (`Post "https://oauth2.googleapis.com/token": EOF`),
 * `agy usage --json` still prints "Please sign in..." to stdout/stderr while logging the true network error here.
 * Checks each matching line's own glog timestamp when present so stale proxy errors sitting in the tail
 * can never mask a later genuine sign-out after newer unrelated log lines touch file mtime.
 */
export function hasRecentAgyCliNetworkAuthError(
    logPath = join(homedir(), '.gemini', 'antigravity-cli', 'cli.log'),
    now = Date.now(),
    maxAgeMs = AGY_CLI_LOG_MAX_AGE_MS,
): boolean {
    let fd = -1;
    try {
        const st = statSync(logPath);
        if (!st.isFile() || st.size <= 0) return false;
        if (now - st.mtimeMs > maxAgeMs) return false;
        const readLen = Math.min(st.size, AGY_CLI_LOG_TAIL_BYTES);
        const start = Math.max(0, st.size - readLen);
        fd = openSync(logPath, 'r');
        const buf = Buffer.allocUnsafe(readLen);
        const n = readSync(fd, buf, 0, readLen, start);
        if (n <= 0) return false;
        const lines = buf.subarray(0, n).toString('utf8').split(/\r?\n/);
        for (let i = lines.length - 1; i >= 0; i--) {
            const line = lines[i];
            if (!AGY_CLI_LOG_NETWORK_AUTH_RE.test(line)) continue;
            const lineTs = parseRecentGlogLineTimestampMs(line, now);
            if (lineTs !== null) {
                // Allow slight clock jitter (+10s future) while strictly rejecting lines older than maxAgeMs.
                if (now - lineTs <= maxAgeMs && lineTs - now <= 10_000) return true;
                continue;
            }
            return true;
        }
        return false;
    } catch {
        return false;
    } finally {
        if (fd >= 0) {
            try { closeSync(fd); } catch { /* ignore */ }
        }
    }
}

export interface ProjectAgyQuotaOptions {
    egressUnreachable?: boolean;
    hasRecentNetworkAuthError?: boolean;
}

function classifyAgyCliFailure(error: any): { status: 'ERROR'; error: string } {
    const combined = `${String(error?.stderr ?? '')}\n${String(error?.stdout ?? '')}\n${String(error?.message ?? '')}`;
    if (TRANSIENT_NETWORK_ERROR_RE.test(combined)) {
        return { status: 'ERROR', error: 'network error' };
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
        const { stdout, stderr } = await exec(binary, ['usage', '--json'], options);
        const parsed = tryParseStructuredJson(stdout);
        if (parsed) return parsed;
        return classifyAgyCliFailure({ stdout, stderr });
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
export function projectAgyQuota(raw: unknown, now = Date.now(), opts?: ProjectAgyQuotaOptions): AccountQuotaProvider {
    const root = obj(raw), command = obj(root.command), data = obj(command.data);
    if (root.status !== 'SUCCESS') {
        const error = typeof root.error === 'string' ? root.error.toLowerCase() : '';
        const egressDown = opts?.egressUnreachable === true;
        const recentNetAuthErr = opts?.hasRecentNetworkAuthError === true;
        if (TRANSIENT_NETWORK_ERROR_RE.test(error) || error === 'network error') {
            return unavailableAgy(egressDown ? 'egress_unreachable' : 'unavailable', now);
        }
        if (/not.*available.*location|region|eligibility/.test(error)) {
            return unavailableAgy('region_restricted', now);
        }
        if (/sign in|not authenticated|unauthenticated/.test(error)) {
            if (egressDown || recentNetAuthErr) {
                return unavailableAgy('egress_unreachable', now);
            }
            return unavailableAgy('sign_in_required', now);
        }
        return unavailableAgy(egressDown ? 'egress_unreachable' : 'unavailable', now);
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
export function createAgyQuotaReader(
    run = (): Promise<unknown> => invokeAgyQuotaCommand(),
    deps?: {
        isEgressUnreachable?: () => boolean;
        hasRecentNetworkAuthError?: (now: number) => boolean;
    },
) {
    let cached: AccountQuotaProvider | null = null, at = 0, pending: Promise<AccountQuotaProvider> | null = null;
    const checkEgressDown = () => {
        try {
            return deps?.isEgressUnreachable
                ? deps.isEgressUnreachable()
                : (agyEgressUnreachableProvider?.() ?? false);
        } catch {
            return false;
        }
    };
    const checkRecentLogNetErr = (now: number) => {
        try {
            return deps?.hasRecentNetworkAuthError
                ? deps.hasRecentNetworkAuthError(now)
                : hasRecentAgyCliNetworkAuthError(undefined, now);
        } catch {
            return false;
        }
    };
    return (force = false) => {
        if (!force && cached && Date.now() - at < (cached.status === 'ready' ? 300_000 : 30_000)) return Promise.resolve(cached);
        if (pending) return pending;
        pending = run().then((raw) => {
            if (obj(raw).status === 'NOT_INSTALLED') return unavailableAgy('not_installed');
            const now = Date.now();
            const egressUnreachable = checkEgressDown();
            const root = obj(raw);
            const rawErr = typeof root.error === 'string' ? root.error : '';
            const mightBeAuth = root.status !== 'SUCCESS' && /sign in|not authenticated|unauthenticated/i.test(rawErr);
            return projectAgyQuota(raw, now, {
                egressUnreachable,
                hasRecentNetworkAuthError: mightBeAuth && !egressUnreachable ? checkRecentLogNetErr(now) : false,
            });
        }, () => unavailableAgy(checkEgressDown() ? 'egress_unreachable' : 'unavailable'))
            .then(result => { cached = retainAgyQuotaSample(cached, result); at = Date.now(); return cached; }).finally(() => { pending = null; });
        return pending;
    };
}
export const readAgyQuota = createAgyQuotaReader();
