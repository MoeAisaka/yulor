import { readAgyQuota, unavailableAgy, retainAgyQuotaSample } from './antigravityQuota';
import { hasLocalClaudeAuth, readClaudeQuota, retainClaudeQuotaSample, unavailableClaude } from './claudeQuota';
import { readCodexCredits } from './codexCredits';
import { createQuotaBackground } from './quotaBackground';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import { isAbsolute, join } from 'node:path';
import { configuration } from '@/configuration';
import type { EngineConcurrency } from './engineConcurrency';
import type { CLIAvailability } from '@/utils/detectCLI';
import {
    AccountQuotaSnapshotSchema,
    type AccountQuotaExternalHostConcurrency,
    type AccountQuotaProvider,
    type AccountQuotaSnapshot,
    type AccountQuotaWindow,
    type AccountQuotaMachineConcurrency,
    type CliAccountsMetadata,
    type CliAccountSlot,
} from 'lmc-wire';

const settingsPath = () => join(configuration.lmcHomeDir, 'quota-dashboard.json');
function hasLocalAgyInstall(): boolean {
    if (process.env.LMC_QUOTA_AUTO_DISCOVER === '0') return false;
    try {
        return existsSync(join(os.homedir(), '.gemini', 'antigravity-cli'));
    } catch {
        return false;
    }
}
function hasLocalCodexAuth(): boolean {
    if (process.env.LMC_QUOTA_AUTO_DISCOVER === '0') return false;
    try {
        return existsSync(join(os.homedir(), '.codex', 'auth.json'));
    } catch {
        return false;
    }
}
export const hasAccountQuotaSource = () => existsSync(settingsPath()) || hasLocalAgyInstall() || hasLocalCodexAuth() || hasLocalClaudeAuth();
const record = (v: unknown): Record<string, any> => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : {};
const finite = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) ? v : null;
const percent = (v: unknown) => { const n = finite(v); return n !== null && n >= 0 && n <= 100 ? n : null; };
const timestamp = (v: unknown) => { const n = finite(v); return n !== null && n > 0 ? n * 1000 : null; };
const duration = (v: unknown) => { const n = finite(v); return n !== null && n > 0 ? n : null; };
const plan = (v: unknown) => typeof v === 'string' && /^[a-z0-9 +_-]{1,40}$/i.test(v) ? v : null;
const safePoolId = (v: unknown) => typeof v === 'string' && /^[a-zA-Z0-9._-]{1,48}$/.test(v.trim()) ? v.trim() : undefined;
const safeLabel = (v: unknown) => {
    if (typeof v !== 'string') return undefined;
    const cleaned = v.replace(/[\r\n\t\x00-\x1f\x7f]/g, ' ').trim();
    return cleaned.length > 0 && cleaned.length <= 40 ? cleaned : undefined;
};
/** Owner-chosen recommended concurrency: an integer from 1 to 99. */
const safeConcurrencyLimit = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 99 ? v : undefined;

function sanitizeCliAccountSlot(raw: unknown): CliAccountSlot | undefined {
    const cfg = record(raw);
    if (cfg.enabled === false) return undefined;
    const poolId = safePoolId(cfg.poolId);
    const label = safeLabel(cfg.label ?? cfg.accountLabel);
    const egress = safeLabel(cfg.egress ?? cfg.egressLabel);
    const concurrencyLimit = safeConcurrencyLimit(cfg.concurrencyLimit);
    if (!poolId && !label && !egress && concurrencyLimit === undefined) return undefined;
    return {
        ...(poolId ? { poolId } : {}),
        ...(label ? { label } : {}),
        ...(egress ? { egress } : {}),
        ...(concurrencyLimit !== undefined ? { concurrencyLimit } : {}),
    };
}

const CLI_PROVIDERS = ['claude', 'codex', 'agy'] as const;

function readProviderSettings(path: string): Record<string, unknown> {
    try {
        if (!existsSync(path) || statSync(path).size > 64 * 1024) return {};
        return record(record(JSON.parse(readFileSync(path, 'utf8'))).providers);
    } catch {
        return {};
    }
}

/** Only explicit opt-outs override local executable discovery. */
export function readDisabledCliProviders(path = settingsPath()): ReadonlySet<AccountQuotaProvider['engine']> {
    const providers = readProviderSettings(path);
    return new Set(CLI_PROVIDERS.filter(engine => record(providers[engine]).enabled === false));
}

export function applyDisabledCliProviders(avail: CLIAvailability, disabled: ReadonlySet<string>): CLIAvailability {
    const effective = { ...avail };
    for (const engine of CLI_PROVIDERS) {
        if (disabled.has(engine)) effective[engine] = false;
    }
    return effective;
}

/** Read non-secret local CLI subscription slot labels for MachineMetadata declaration. */
export function readCliAccountSlots(path = settingsPath()): CliAccountsMetadata | undefined {
    const providers = readProviderSettings(path);
    const slots: CliAccountsMetadata = {};
    for (const engine of CLI_PROVIDERS) {
        const slot = sanitizeCliAccountSlot(providers[engine]);
        if (slot) slots[engine] = slot;
    }
    return Object.keys(slots).length > 0 ? slots : undefined;
}

export function projectAccountQuota(raw: unknown, now = Date.now()): AccountQuotaSnapshot {
    const sources = record(record(raw).sources);
    const codexEntry = record(sources.codex_spark), codexData = record(codexEntry.data), codex = record(codexData.codex);
    const claudeEntry = record(sources.claude_usage), claude = record(claudeEntry.data);
    // Polling the dashboard cache does NOT mean the provider was sampled again.
    const codexAt = timestamp(codexData.mtime);
    const claudeAt = timestamp(claudeEntry.last_success_ts);
    const window = (id: AccountQuotaWindow['id'], remaining: unknown, resets: unknown, mins: unknown, pending = false): AccountQuotaWindow =>
        ({ id, remaining: percent(remaining), resetsAt: timestamp(resets), durationMins: duration(mins), pending });
    const reserve = record(codexData.reserve);
    const credits = record(codex.resetCredits);
    const count = finite(credits.availableCount);
    const expiry = (Array.isArray(credits.credits) ? credits.credits : []).filter((c: any) => c?.status === 'available')
        .map((c: any) => timestamp(c.expiresAt)).filter((n: number | null): n is number => n !== null && n > now);
    const claudeWindows = Array.isArray(claude.windows) ? claude.windows.map(record) : [];
    const find = (kind: string, scope?: string) => claudeWindows.find(w => w.kind === kind && (!scope || String(w.scopeModel).toLowerCase() === scope)) || {};
    const cw = (id: AccountQuotaWindow['id'], kind: string, mins: number, scope?: string) => {
        const row = find(kind, scope);
        return window(id, row.remainingPercent, row.resetsAt, mins);
    };
    return AccountQuotaSnapshotSchema.parse({ providers: [
        { engine: 'codex', plan: null, capturedAt: codexAt, refreshFailed: codexEntry.ok !== true,
            supplemental: reserve.present === true ? {
                remaining: percent(reserve.remainingWeeklyPercent), capturedAt: codexAt,
                resetsAt: timestamp(reserve.resetsWeeklyAt), pending: reserve.pendingWeekly === true,
                stale: codexEntry.ok !== true || codexData.stale === true || !codexAt || now - codexAt > 65 * 60_000 || codexAt > now + 60_000,
            } : null,
            stale: codexData.stale === true || !codexAt || now - codexAt > 65 * 60_000 || codexAt > now + 60_000,
            windows: [window('five_hour', codex.remaining5hPercent, codex.resets5hAt, codex.window5hMins, codex.pending5h === true),
                window('seven_day', codex.remainingWeeklyPercent, codex.resetsWeeklyAt, codex.windowWeeklyMins, codex.pendingWeekly === true)],
            resetCredits: count !== null && Number.isInteger(count) && count >= 0 ? { count, expiresAt: expiry.length ? Math.min(...expiry) : null } : null },
        { engine: 'claude', plan: plan(claude.subscriptionType), capturedAt: claudeAt, refreshFailed: claudeEntry.ok !== true,
            stale: !claudeAt || now - claudeAt > 30 * 60_000 || claudeAt > now + 60_000,
            windows: [cw('five_hour', 'session', 300), cw('seven_day', 'weekly_all', 10080), cw('fable_week', 'weekly_scoped', 10080, 'fable')],
            resetCredits: null },
    ] });
}

async function readSmallJson(path: string) {
    if (!isAbsolute(path) || (await stat(path)).size > 64 * 1024) throw new Error('Invalid quota configuration');
    return JSON.parse(await readFile(path, 'utf8'));
}

async function readEffectiveQuotaSettings(): Promise<Record<string, any>> {
    const file = settingsPath();
    const detected = {
        agy: hasLocalAgyInstall(),
        codex: hasLocalCodexAuth(),
        claude: hasLocalClaudeAuth(),
    };
    if (existsSync(file)) {
        const stored = record(await readSmallJson(file));
        const storedProviders = record(stored.providers);
        const mergedProviders: Record<string, unknown> = { ...storedProviders };
        for (const engine of ['agy', 'codex', 'claude'] as const) {
            const cfg = record(storedProviders[engine]);
            if (typeof cfg.enabled !== 'boolean') {
                mergedProviders[engine] = { ...cfg, enabled: detected[engine] };
            }
        }
        return { ...stored, providers: mergedProviders };
    }
    if (!detected.agy && !detected.codex && !detected.claude) {
        throw new Error('Invalid quota configuration');
    }
    return {
        providers: {
            agy: { enabled: detected.agy },
            codex: { enabled: detected.codex },
            claude: { enabled: detected.claude },
        },
    };
}

export function createSetQuotaSlotHandler(onChanged?: () => void) {
    return async (params: unknown): Promise<{ ok: boolean; error?: string; slot?: CliAccountSlot }> => {
        const req = record(params);
        const engine = req.engine;
        if (engine !== 'agy' && engine !== 'codex' && engine !== 'claude') {
            return { ok: false, error: 'invalid_engine' };
        }
        // null clears the limit; anything else must be an integer from 1 to 99.
        if ('concurrencyLimit' in req && req.concurrencyLimit !== null && safeConcurrencyLimit(req.concurrencyLimit) === undefined) {
            return { ok: false, error: 'invalid_concurrency_limit' };
        }
        const file = settingsPath();
        let current: Record<string, any> = {};
        if (existsSync(file)) {
            try {
                current = record(await readSmallJson(file));
            } catch {
                current = {};
            }
        } else {
            // Never snapshot-bake `enabled: false` for other engines not logged in yet.
            current = { providers: {} };
        }
        const providers = record(current.providers);
        const prev = record(providers[engine]);
        const nextEngine: Record<string, unknown> = { ...prev };
        if (typeof req.enabled === 'boolean') {
            nextEngine.enabled = req.enabled;
        } else if (typeof prev.enabled === 'boolean') {
            nextEngine.enabled = prev.enabled;
        }
        if ('poolId' in req) {
            const p = safePoolId(req.poolId);
            if (p) nextEngine.poolId = p;
            else delete nextEngine.poolId;
        }
        if ('label' in req || 'accountLabel' in req) {
            const l = safeLabel(req.label ?? req.accountLabel);
            if (l) nextEngine.label = l;
            else delete nextEngine.label;
            delete nextEngine.accountLabel;
        }
        if ('egress' in req || 'egressLabel' in req) {
            const e = safeLabel(req.egress ?? req.egressLabel);
            if (e) nextEngine.egress = e;
            else delete nextEngine.egress;
            delete nextEngine.egressLabel;
        }
        if ('concurrencyLimit' in req) {
            const limit = safeConcurrencyLimit(req.concurrencyLimit);
            if (limit !== undefined) nextEngine.concurrencyLimit = limit;
            else delete nextEngine.concurrencyLimit;
        }
        const updated = {
            ...current,
            providers: {
                ...providers,
                [engine]: nextEngine,
            },
        };
        await writeFile(file, JSON.stringify(updated, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
        onChanged?.();
        return { ok: true, slot: sanitizeCliAccountSlot(nextEngine) };
    };
}

/** Only an operator-configured loopback dashboard can be read. RPC callers cannot
 * supply paths, URLs or tokens. The existing credential stays on this device. */
async function readDashboardSources(settings: Record<string, any>): Promise<AccountQuotaSnapshot> {
    const config = await readSmallJson(settings.configPath);
    const port = config.port ?? 19390;
    if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof config.token !== 'string' || !config.token || /[\r\n]/.test(config.token)) throw new Error('Invalid quota configuration');
    const response = await fetch(`http://127.0.0.1:${port}/api/summary`, {
        headers: { Authorization: `Bearer ${config.token}` }, redirect: 'error', signal: AbortSignal.timeout(4000),
    });
    if (!response.ok || !response.body) throw new Error('Quota source unavailable');
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = response.body.getReader();
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > 4 * 1024 * 1024) throw new Error('Quota response too large');
            chunks.push(value);
        }
    } finally { await reader.cancel().catch(() => {}); }
    const snapshot = projectAccountQuota(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    return snapshot;
}

/** Explicit enablement is independent of collection failures. Missing configuration keeps legacy behavior. */
export function applyQuotaConfiguration(snapshot: AccountQuotaSnapshot, providers: unknown): AccountQuotaSnapshot {
    const configured = record(providers);
    return { providers: snapshot.providers.filter(p => record(configured[p.engine]).enabled !== false).map(p => {
        const cfg = record(configured[p.engine]);
        const poolId = safePoolId(cfg.poolId);
        const accountLabel = safeLabel(cfg.label ?? cfg.accountLabel);
        const egressLabel = safeLabel(cfg.egress ?? cfg.egressLabel);
        const concurrencyLimit = safeConcurrencyLimit(cfg.concurrencyLimit);
        return {
            ...p,
            plan: plan(cfg.plan) ?? p.plan,
            ...(poolId ? { poolId } : {}),
            ...(accountLabel ? { accountLabel } : {}),
            ...(egressLabel ? { egressLabel } : {}),
            ...(concurrencyLimit !== undefined ? { concurrencyLimit } : {}),
        };
    }) };
}
export function createDashboardQuotaReader(
    readSettings = readEffectiveQuotaSettings,
    readDashboard = readDashboardSources,
    readCredits = readCodexCredits,
    readAgy = readAgyQuota,
    readClaude = readClaudeQuota,
) {
    const staleDashboard = (previous?: AccountQuotaSnapshot) => ({
        providers: (previous ?? projectAccountQuota(null)).providers.map(p => ({ ...p, stale: true, refreshFailed: true })),
    });
    let settingsKey = '';
    let dashboardCache = createQuotaBackground<AccountQuotaSnapshot>(15_000, staleDashboard);
    const creditsCache = createQuotaBackground<Awaited<ReturnType<typeof readCredits>>>(
        previous => (previous && !previous.stale) ? 300_000 : 120_000,
        previous => previous ? { ...previous, stale: true } : null);
    const agyCache = createQuotaBackground<Awaited<ReturnType<typeof readAgy>>>(
        previous => previous?.status === 'ready' ? 300_000 : 30_000,
        previous => retainAgyQuotaSample(previous, unavailableAgy('unavailable')));
    const claudeCache = createQuotaBackground<Awaited<ReturnType<typeof readClaude>>>(
        previous => (previous && !previous.stale && !previous.refreshFailed) ? 300_000 : 60_000,
        previous => retainClaudeQuotaSample(previous, unavailableClaude()));
    return async (force = false): Promise<AccountQuotaSnapshot> => {
        // Fail closed before probing anything if this device is not a source.
        const settings = await readSettings();
        const nextKey = JSON.stringify(settings);
        if (nextKey !== settingsKey) {
            settingsKey = nextKey;
            dashboardCache = createQuotaBackground<AccountQuotaSnapshot>(15_000, staleDashboard);
        }
        const providersCfg = record(settings.providers);
        const hasDashboardConnector = typeof settings.configPath === 'string' && settings.configPath.trim().length > 0;
        const agyEnabled = record(providersCfg.agy).enabled === true;
        const codexEnabled = hasDashboardConnector
            ? record(providersCfg.codex).enabled !== false
            : record(providersCfg.codex).enabled === true;
        const claudeEnabled = hasDashboardConnector
            ? record(providersCfg.claude).enabled !== false
            : record(providersCfg.claude).enabled === true;
        const useNativeClaude = !hasDashboardConnector && claudeEnabled;
        if (!hasDashboardConnector && !agyEnabled && !codexEnabled && !useNativeClaude) {
            throw new Error('Invalid quota configuration');
        }
        const [dashboard, credits, agy, claude] = await Promise.all([
            hasDashboardConnector
                ? dashboardCache(() => readDashboard(settings), force)
                : Promise.resolve({ value: { providers: [] as AccountQuotaProvider[] }, refreshing: false }),
            codexEnabled ? creditsCache(() => readCredits(force), force) : Promise.resolve({ value: null, refreshing: false }),
            agyEnabled ? agyCache(() => readAgy(force), force) : Promise.resolve({ value: undefined, refreshing: false }),
            useNativeClaude ? claudeCache(() => readClaude(force), force) : Promise.resolve({ value: undefined, refreshing: false }),
        ]);
        const usageCreditsSnapshot = credits.value
            ? {
                balance: credits.value.balance,
                unlimited: credits.value.unlimited,
                capturedAt: credits.value.capturedAt,
                stale: credits.value.stale,
            }
            : null;
        const baseProviders: AccountQuotaProvider[] = hasDashboardConnector
            ? (dashboard.value ?? projectAccountQuota(null)).providers.map(p =>
                p.engine === 'codex' ? { ...p,
                    plan: p.plan ?? plan(credits.value?.plan),
                    usageCredits: usageCreditsSnapshot,
                    ...(!credits.value?.stale && credits.value?.windows?.length ? { windows: credits.value.windows, capturedAt: credits.value.capturedAt, stale: false, refreshFailed: false } : {}) } : p)
            : [];
        if (!hasDashboardConnector && codexEnabled) {
            const hasCodexWindows = Boolean(credits.value?.windows?.length);
            baseProviders.push({
                engine: 'codex',
                plan: plan(credits.value?.plan),
                // Do not stamp a fresh provider `capturedAt` / `stale: false` when only `usageCredits`
                // arrived without 5h/7d windows; otherwise an empty-window sample looks fresher than
                // sibling machines in the same subscription pool that hold valid windows.
                capturedAt: hasCodexWindows ? (credits.value?.capturedAt ?? null) : null,
                refreshFailed: !credits.value || credits.value.stale,
                stale: !credits.value || credits.value.stale || !hasCodexWindows,
                windows: credits.value?.windows ?? [],
                usageCredits: usageCreditsSnapshot,
                supplemental: null,
                resetCredits: null,
            });
        }
        if (useNativeClaude) {
            baseProviders.push(claude.value ?? {
                ...unavailableClaude(),
                refreshFailed: false,
            });
        }
        const combined: AccountQuotaSnapshot = {
            providers: baseProviders,
            refreshing: dashboard.refreshing || credits.refreshing || agy.refreshing || claude.refreshing,
        };
        if (agyEnabled) combined.providers.push(agy.value ?? {
            ...unavailableAgy(undefined), checkedAt: undefined, refreshFailed: false,
        });
        return { ...applyQuotaConfiguration(combined, settings.providers), refreshing: combined.refreshing };
    };
}
export const readDashboardQuota = createDashboardQuotaReader();

/**
 * This machine's sessions per engine as sent on every account-quota reply, beside the quota
 * reading and never inside it, so a machine with no reading for an engine (or none at all) still
 * counts toward the subscription its slot names. Each count carries the machine's slot pool id for
 * that engine when it has one; the app joins counts to pools by (engine, poolId).
 */
export function machineConcurrencyCounts(counts: EngineConcurrency, slots: CliAccountsMetadata | undefined): AccountQuotaMachineConcurrency[] {
    return (['claude', 'codex', 'agy'] as const).map(engine => {
        const poolId = slots?.[engine]?.poolId;
        return { engine, ...(poolId ? { poolId } : {}), busy: counts[engine].busy, live: counts[engine].live };
    });
}

export type AccountQuotaConcurrencyPayload =
    | AccountQuotaMachineConcurrency[]
    | {
        counts: AccountQuotaMachineConcurrency[];
        hostKey?: string;
        externalHosts?: AccountQuotaExternalHostConcurrency[];
    };

export function createAccountQuotaHandler(read = readDashboardQuota, readConcurrency?: () => AccountQuotaConcurrencyPayload) {
    type Reply = {
        snapshot?: AccountQuotaSnapshot;
        error?: 'unavailable';
        hostKey?: string;
        machineConcurrency?: AccountQuotaMachineConcurrency[];
        externalHostConcurrency?: AccountQuotaExternalHostConcurrency[];
    };
    let pending: Promise<Reply> | null = null;
    let last: Reply | null = null;
    let at = 0;
    // Counted at reply time, on a reading and on a failure alike, and never cached with the reading.
    const fresh = (reply: Reply): Reply => {
        if (!readConcurrency) return reply;
        try {
            const payload = readConcurrency();
            if (Array.isArray(payload)) {
                return { ...reply, machineConcurrency: payload };
            }
            return {
                ...reply,
                machineConcurrency: payload.counts,
                ...(payload.hostKey ? { hostKey: payload.hostKey } : {}),
                ...(payload.externalHosts && payload.externalHosts.length > 0
                    ? { externalHostConcurrency: payload.externalHosts }
                    : {}),
            };
        } catch {
            return reply;
        }
    };
    return (options?: { force?: boolean }): Promise<Reply> => {
        const force = options?.force === true;
        if (!force && last && Date.now() - at < (last.snapshot?.refreshing ? 1_000 : 15_000)) return Promise.resolve(fresh(last));
        if (!pending) {
            pending = read(force).then(snapshot => ({ snapshot }), () => ({ error: 'unavailable' as const }))
                .then(result => { last = result; at = Date.now(); return result; }).finally(() => { pending = null; });
        }
        return pending.then(fresh);
    };
}
