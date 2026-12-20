import { z } from 'zod';

/** Non-secret CLI subscription slot label declared locally per device (never emails or tokens). */
export const CliAccountSlotSchema = z.object({
    poolId: z.string().regex(/^[a-zA-Z0-9._-]{1,48}$/).optional(),
    label: z.string().min(1).max(40).optional(),
    egress: z.string().min(1).max(40).optional(),
    /** Owner-chosen recommended number of sessions generating at once on this subscription. */
    concurrencyLimit: z.number().int().min(1).max(99).optional(),
});
export const CliAccountsMetadataSchema = z.object({
    claude: CliAccountSlotSchema.optional(),
    codex: CliAccountSlotSchema.optional(),
    agy: CliAccountSlotSchema.optional(),
});
export type CliAccountSlot = z.infer<typeof CliAccountSlotSchema>;
export type CliAccountsMetadata = z.infer<typeof CliAccountsMetadataSchema>;

/** Sanitized dashboard projection; no identities, tokens, raw errors or other dashboard sources. */
export const AccountQuotaWindowSchema = z.object({
    id: z.enum(['five_hour', 'seven_day', 'fable_week']),
    remaining: z.number().finite().min(0).max(100).nullable(),
    resetsAt: z.number().finite().positive().nullable(), // milliseconds
    durationMins: z.number().finite().positive().nullable(),
    pending: z.boolean(),
});
/** Sessions of one engine on the reporting machine(s): `live` runners, `busy` mid-turn. */
export const AccountQuotaConcurrencySchema = z.object({
    busy: z.number().int().min(0).max(9999),
    live: z.number().int().min(0).max(9999),
});
export type AccountQuotaConcurrency = z.infer<typeof AccountQuotaConcurrencySchema>;

/**
 * One machine's sessions of one engine, sent beside the quota reading (never inside it) on the
 * `account-quota` reply as `machineConcurrency`, so a machine without a reading for that engine,
 * or without any reading, still counts toward the subscription it is signed into. `poolId` is the
 * machine's own CLI slot pool id for that engine, when it has one.
 */
export const AccountQuotaMachineConcurrencySchema = z.object({
    engine: z.enum(['codex', 'claude', 'agy']),
    poolId: z.string().regex(/^[a-zA-Z0-9._-]{1,48}$/).optional(),
    busy: z.number().int().min(0).max(9999),
    live: z.number().int().min(0).max(9999),
});
export const AccountQuotaMachineConcurrencyListSchema = z.array(AccountQuotaMachineConcurrencySchema).max(3);
export type AccountQuotaMachineConcurrency = z.infer<typeof AccountQuotaMachineConcurrencySchema>;

/** Non-secret 16-hex physical host fingerprint for cross-center deduplication. */
export const HostConcurrencyKeySchema = z.string().regex(/^[a-f0-9]{16}$/);

/**
 * Concurrency of another physical host observed through a sibling Yulor center
 * sharing the same named subscription pool(s). Always keyed by `hostKey` so
 * direct connections and multiple dual-homed bridge hosts never double-count.
 */
export const AccountQuotaExternalHostConcurrencySchema = z.object({
    hostKey: HostConcurrencyKeySchema,
    counts: AccountQuotaMachineConcurrencyListSchema,
});
export const AccountQuotaExternalHostConcurrencyListSchema = z.array(AccountQuotaExternalHostConcurrencySchema).max(32);
export type AccountQuotaExternalHostConcurrency = z.infer<typeof AccountQuotaExternalHostConcurrencySchema>;

export interface MachineConcurrencySource {
    machineId: string;
    hostKey?: string;
    counts: readonly AccountQuotaMachineConcurrency[];
    externalHosts?: readonly AccountQuotaExternalHostConcurrency[];
}
export const AccountQuotaProviderSchema = z.object({
    engine: z.enum(['codex', 'claude', 'agy']),
    /** Optional logical subscription pool shared by devices signed into the same CLI account. */
    poolId: z.string().regex(/^[a-zA-Z0-9._-]{1,48}$/).optional(),
    /** Optional human-friendly subscription label (e.g. "Gemini #1"). */
    accountLabel: z.string().min(1).max(40).optional(),
    /** Optional egress / proxy route label (e.g. "US-Resi", "JP-Node"). */
    egressLabel: z.string().min(1).max(40).optional(),
    /** Source machine identity (populated during multi-machine aggregation). */
    machineId: z.string().max(128).optional(),
    machineIds: z.array(z.string().max(128)).max(16).optional(),
    machineNames: z.array(z.string().max(80)).max(16).optional(),
    status: z.enum(['ready', 'region_restricted', 'sign_in_required', 'egress_unreachable', 'unavailable', 'not_installed']).optional(),
    checkedAt: z.number().finite().positive().optional(),
    groups: z.array(z.object({
        id: z.enum(['gemini', 'claude_gpt']),
        windows: z.array(AccountQuotaWindowSchema).max(2),
    })).max(2).optional(),
    plan: z.string().max(40).nullable(),
    capturedAt: z.number().finite().positive().nullable(),
    refreshFailed: z.boolean(),
    stale: z.boolean(),
    windows: z.array(AccountQuotaWindowSchema).max(3),
    usageCredits: z.object({
        balance: z.number().finite().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
        unlimited: z.boolean(), capturedAt: z.number().finite().positive(), stale: z.boolean(),
    }).nullable().optional(),
    supplemental: z.object({
        remaining: z.number().finite().min(0).max(100).nullable(),
        capturedAt: z.number().finite().positive().nullable(),
        resetsAt: z.number().finite().positive().nullable(),
        pending: z.boolean(),
        stale: z.boolean(),
    }).nullable().optional(),
    resetCredits: z.object({ count: z.number().int().min(0), expiresAt: z.number().finite().positive().nullable() }).nullable(),
    /** Live and mid-turn sessions of this subscription, summed by mergeMachineQuotaSnapshots from the
     * machines' `machineConcurrency`; absent when no machine of the pool reports them. */
    concurrency: AccountQuotaConcurrencySchema.optional(),
    /** Owner-chosen recommended concurrency for this subscription (not a provider limit). */
    concurrencyLimit: z.number().int().min(1).max(99).optional(),
});
export const AccountQuotaSnapshotSchema = z.object({
    providers: z.array(AccountQuotaProviderSchema).max(24),
    refreshing: z.boolean().optional(),
});
export type AccountQuotaWindow = z.infer<typeof AccountQuotaWindowSchema>;
export type AccountQuotaProvider = z.infer<typeof AccountQuotaProviderSchema>;
export type AccountQuotaSnapshot = z.infer<typeof AccountQuotaSnapshotSchema>;

const ENGINE_SORT_RANK: Record<AccountQuotaProvider['engine'], number> = {
    codex: 0,
    claude: 1,
    agy: 2,
};

function hasUsableQuotaWindows(provider: AccountQuotaProvider): boolean {
    if (provider.engine === 'agy') {
        return Boolean(provider.groups?.some((group) => group.windows.some((w) => w.remaining !== null)));
    }
    return provider.windows.some((w) => w.remaining !== null);
}

function quotaSampleScore(provider: AccountQuotaProvider): [number, number] {
    const hasWindows = hasUsableQuotaWindows(provider);
    const live = provider.engine === 'agy'
        ? (provider.status === 'ready' && !provider.stale)
        : (!provider.stale && provider.capturedAt != null);
    const ready = hasWindows
        ? (live ? 4 : 2)
        : (live ? 1 : 0);
    const ts = provider.capturedAt ?? provider.checkedAt ?? 0;
    return [ready, ts];
}

function pickBetterUsageCredits(
    primary: AccountQuotaProvider['usageCredits'],
    secondary: AccountQuotaProvider['usageCredits'],
): AccountQuotaProvider['usageCredits'] {
    if (!primary) return secondary ?? undefined;
    if (!secondary) return primary;
    if (primary.stale !== secondary.stale) return primary.stale ? secondary : primary;
    return secondary.capturedAt > primary.capturedAt ? secondary : primary;
}

function pickBetterSupplemental(
    primary: AccountQuotaProvider['supplemental'],
    secondary: AccountQuotaProvider['supplemental'],
): AccountQuotaProvider['supplemental'] {
    if (!primary) return secondary ?? undefined;
    if (!secondary) return primary;
    if (primary.stale !== secondary.stale) return primary.stale ? secondary : primary;
    return (secondary.capturedAt ?? 0) > (primary.capturedAt ?? 0) ? secondary : primary;
}

function mergeProviderSamples(primary: AccountQuotaProvider, secondary: AccountQuotaProvider): AccountQuotaProvider {
    const usageCredits = pickBetterUsageCredits(primary.usageCredits, secondary.usageCredits);
    const supplemental = pickBetterSupplemental(primary.supplemental, secondary.supplemental);
    return {
        ...primary,
        accountLabel: primary.accountLabel ?? secondary.accountLabel,
        egressLabel: primary.egressLabel ?? secondary.egressLabel,
        plan: primary.plan ?? secondary.plan,
        resetCredits: primary.resetCredits ?? secondary.resetCredits,
        ...(usageCredits !== undefined ? { usageCredits } : {}),
        ...(supplemental !== undefined ? { supplemental } : {}),
    };
}

function isBetterQuotaSample(candidate: AccountQuotaProvider, current: AccountQuotaProvider): boolean {
    const [cReady, cTs] = quotaSampleScore(candidate);
    const [curReady, curTs] = quotaSampleScore(current);
    if (cReady !== curReady) return cReady > curReady;
    return cTs > curTs;
}

export interface MachineQuotaSourceEntry {
    machineId: string;
    machineName?: string;
    snapshot: AccountQuotaSnapshot;
}

const poolKey = (engine: AccountQuotaProvider['engine'], poolId: string | undefined, machineId: string) =>
    poolId ? `${engine}::pool:${poolId}` : `${engine}::machine:${machineId}`;

/**
 * Merge per-machine quota snapshots into one multi-pool snapshot:
 * - Providers sharing the same `(engine, poolId)` merge into a single subscription pool,
 *   keeping the freshest ready sample and combining attached device lists.
 * - Providers with distinct `poolId`s (or without `poolId` on different devices) stay
 *   separate so independent per-machine CLI accounts are never conflated or summed.
 * - `counts` (each machine's `machineConcurrency`) join the pool with the same key: the
 *   machine's slot pool id for that engine, else that engine on that machine. Each machine
 *   counts once per pool, whether or not it has a quota reading for the engine; a count that
 *   matches no pool is dropped, never turned into a card.
 */
export function mergeMachineQuotaSnapshots(
    entries: readonly MachineQuotaSourceEntry[],
    counts: readonly MachineConcurrencySource[] = [],
): AccountQuotaSnapshot {
    const groups = new Map<string, {
        winner: AccountQuotaProvider;
        machineIds: string[];
        machineNames: string[];
        concurrencyLimit?: number;
    }>();
    const addConcurrency = (
        group: { concurrencyLimit?: number },
        provider: AccountQuotaProvider,
    ) => {
        const limit = provider.concurrencyLimit;
        if (limit !== undefined && limit > 0 && (group.concurrencyLimit === undefined || limit < group.concurrencyLimit)) {
            group.concurrencyLimit = limit;
        }
    };

    for (const entry of entries) {
        const name = entry.machineName?.trim() || undefined;
        for (const rawProvider of entry.snapshot.providers) {
            const key = poolKey(rawProvider.engine, rawProvider.poolId, entry.machineId);
            const candidate: AccountQuotaProvider = {
                ...rawProvider,
                machineId: rawProvider.machineId ?? entry.machineId,
            };
            const existing = groups.get(key);
            if (!existing) {
                const machineIds = rawProvider.machineIds?.length ? [...rawProvider.machineIds] : [entry.machineId];
                const machineNames = rawProvider.machineNames?.length
                    ? [...rawProvider.machineNames]
                    : (name ? [name] : []);
                const group: { winner: AccountQuotaProvider; machineIds: string[]; machineNames: string[]; concurrencyLimit?: number } = { winner: candidate, machineIds, machineNames };
                addConcurrency(group, rawProvider);
                groups.set(key, group);
                continue;
            }
            addConcurrency(existing, rawProvider);
            for (const id of rawProvider.machineIds?.length ? rawProvider.machineIds : [entry.machineId]) {
                if (id && !existing.machineIds.includes(id)) existing.machineIds.push(id);
            }
            for (const mn of rawProvider.machineNames?.length ? rawProvider.machineNames : (name ? [name] : [])) {
                if (mn && !existing.machineNames.includes(mn)) existing.machineNames.push(mn);
            }
            if (isBetterQuotaSample(candidate, existing.winner)) {
                existing.winner = mergeProviderSamples(candidate, existing.winner);
            } else {
                existing.winner = mergeProviderSamples(existing.winner, candidate);
            }
        }
    }

    // Sessions per pool from every machine signed into it, each machine once.
    const sessions = new Map<string, { machines: Set<string>; externalHosts: Set<string>; busy: number; live: number }>();
    const directHostKeys = new Set<string>();
    for (const source of counts) {
        if (source.hostKey && HostConcurrencyKeySchema.safeParse(source.hostKey).success) {
            directHostKeys.add(source.hostKey);
        }
        for (const count of source.counts) {
            const key = poolKey(count.engine, count.poolId, source.machineId);
            if (!groups.has(key)) continue;
            const sum = sessions.get(key) ?? { machines: new Set<string>(), externalHosts: new Set<string>(), busy: 0, live: 0 };
            if (sum.machines.has(source.machineId)) continue;
            sum.machines.add(source.machineId);
            sum.busy += count.busy;
            sum.live += count.live;
            sessions.set(key, sum);
        }
    }
    // Add remote hosts connected only to sibling Yulor centers sharing the same named pool.
    // Hosts directly connected to this center (present in directHostKeys) are skipped, and each
    // external hostKey is added at most once per pool even when multiple bridge hosts report it.
    for (const source of counts) {
        if (!source.externalHosts?.length) continue;
        for (const ext of source.externalHosts) {
            if (!HostConcurrencyKeySchema.safeParse(ext.hostKey).success) continue;
            if (directHostKeys.has(ext.hostKey)) continue;
            for (const count of ext.counts) {
                if (!count.poolId) continue;
                const key = poolKey(count.engine, count.poolId, ext.hostKey);
                if (!groups.has(key)) continue;
                const sum = sessions.get(key) ?? { machines: new Set<string>(), externalHosts: new Set<string>(), busy: 0, live: 0 };
                if (sum.externalHosts.has(ext.hostKey)) continue;
                sum.externalHosts.add(ext.hostKey);
                sum.busy += count.busy;
                sum.live += count.live;
                sessions.set(key, sum);
            }
        }
    }

    const providers = [...groups.entries()]
        .map(([key, { winner, machineIds, machineNames, concurrencyLimit }]): AccountQuotaProvider => {
            const { concurrency: _ownConcurrency, concurrencyLimit: _ownLimit, ...rest } = winner;
            const sum = sessions.get(key);
            return {
                ...rest,
                machineIds: machineIds.slice(0, 16),
                ...(machineNames.length > 0 ? { machineNames: machineNames.slice(0, 16) } : {}),
                ...(sum ? { concurrency: { busy: Math.min(sum.busy, 9999), live: Math.min(sum.live, 9999) } } : {}),
                ...(concurrencyLimit !== undefined ? { concurrencyLimit } : {}),
            };
        })
        .sort((a, b) => {
            const rankDiff = ENGINE_SORT_RANK[a.engine] - ENGINE_SORT_RANK[b.engine];
            if (rankDiff !== 0) return rankDiff;
            const aKey = a.accountLabel ?? a.poolId ?? a.machineNames?.[0] ?? a.machineId ?? '';
            const bKey = b.accountLabel ?? b.poolId ?? b.machineNames?.[0] ?? b.machineId ?? '';
            return aKey.localeCompare(bKey);
        })
        .slice(0, 24);

    return {
        providers,
        refreshing: entries.some((entry) => entry.snapshot.refreshing === true),
    };
}

const DAY_MS = 86_400_000;
const PACE_BUFFER_MS = 12 * 3_600_000;

/** Rolling 24h dynamic pace with a 12h daytime burst buffer that tapers
 * smoothly to 0 over the final 24h before reset (continuous, zero day-step jumps). */
export function quotaDailyPace(window: AccountQuotaWindow, now: number) {
    if (window.pending || !window.resetsAt || !window.durationMins) return null;
    const total = window.durationMins * 60_000;
    const left = window.resetsAt - now;
    const days = total / DAY_MS;
    if (days < 1 || left <= 0 || left > total) return null;
    const day = Math.min(Math.ceil(days), Math.floor((total - left) / DAY_MS) + 1);
    const buffer = left >= DAY_MS ? PACE_BUFFER_MS : PACE_BUFFER_MS * (left / DAY_MS);
    const floor = Math.max(0, Math.min(100, ((left - buffer) / total) * 100));
    return { day, days: Math.round(days), floor };
}

/** Dashboard convention: a full Fable pool consumes 50 weekly points.
 * This is a visualization assumption, not a provider guarantee or extra quota. */
export function fableWeeklyShare(weekly: number | null, fable: number | null) {
    if (weekly === null || fable === null || !Number.isFinite(weekly) || !Number.isFinite(fable)) return null;
    const weeklyLeft = Math.max(0, Math.min(100, weekly));
    const fableLeft = Math.max(0, Math.min(100, fable));
    const need = fableLeft * 0.5;
    return { need, spent: 50 - need, covered: Math.min(need, weeklyLeft),
        overflow: Math.max(0, need - weeklyLeft), reachPoolPercent: Math.min(100, weeklyLeft * 2) };
}
