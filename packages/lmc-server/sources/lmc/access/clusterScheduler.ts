import type { ClusterSettings } from './clusterStore';

/**
 * v2.9.0 compute-cluster scheduler: 3D circuit breaker (`machine × engine × pool`) and pure,
 * deterministic host scoring used for new cluster sessions and idle-session rebalance.
 */

export type ClusterEngine = 'claude' | 'codex' | 'agy';
export type ClusterBreakerScope = 'machine' | 'engine' | 'pool';
export type ClusterHealthSignalKind =
    | 'host_unreachable'
    | 'start_failed'
    | 'concurrency_limit'
    | 'cli_unavailable'
    | 'auth_failed'
    | 'quota_exhausted'
    | 'rate_limited'
    | 'recovered';

export const CLUSTER_HEALTH_SIGNAL_KINDS: readonly ClusterHealthSignalKind[] = [
    'host_unreachable', 'start_failed', 'concurrency_limit', 'cli_unavailable',
    'auth_failed', 'quota_exhausted', 'rate_limited', 'recovered',
];

const SIGNAL_SCOPE: Record<Exclude<ClusterHealthSignalKind, 'recovered'>, { scope: ClusterBreakerScope; cooldownMs: number }> = {
    host_unreachable: { scope: 'machine', cooldownMs: 60_000 },
    start_failed: { scope: 'machine', cooldownMs: 45_000 },
    concurrency_limit: { scope: 'machine', cooldownMs: 30_000 },
    cli_unavailable: { scope: 'engine', cooldownMs: 120_000 },
    rate_limited: { scope: 'pool', cooldownMs: 90_000 },
    quota_exhausted: { scope: 'pool', cooldownMs: 600_000 },
    auth_failed: { scope: 'pool', cooldownMs: 900_000 },
};

export const HEARTBEAT_FRESH_MS = 90_000;
export const MEMORY_FLOOR_BYTES = 512 * 1024 * 1024;
const SAFE_KEY_PART = /^[A-Za-z0-9._-]{1,191}$/;

export function machineBreakerKey(machineId: string): string {
    return `machine:${machineId}`;
}
export function engineBreakerKey(machineId: string, engine: ClusterEngine): string {
    return `engine:${machineId}:${engine}`;
}
export function poolBreakerKey(engine: ClusterEngine, poolId: string): string {
    return `pool:${engine}:${poolId}`;
}

export interface ClusterBreakerEntry {
    key: string;
    scope: ClusterBreakerScope;
    reason: ClusterHealthSignalKind;
    trippedAt: number;
    until: number;
}

export interface ClusterHealthSignal {
    kind: ClusterHealthSignalKind;
    machineId: string;
    engine?: ClusterEngine;
    poolId?: string;
    /** For `recovered`: which scope to clear (defaults to the narrowest derivable). */
    scope?: ClusterBreakerScope;
}

/** Resolve the breaker key a signal targets; null when required dimensions are missing/unsafe. */
export function breakerKeyForSignal(signal: ClusterHealthSignal): { key: string; scope: ClusterBreakerScope } | null {
    if (!SAFE_KEY_PART.test(signal.machineId)) return null;
    let scope: ClusterBreakerScope;
    if (signal.kind === 'recovered') {
        scope = signal.scope ?? (signal.poolId && signal.engine ? 'pool' : signal.engine ? 'engine' : 'machine');
    } else {
        scope = SIGNAL_SCOPE[signal.kind].scope;
    }
    if (scope === 'machine') return { key: machineBreakerKey(signal.machineId), scope };
    if (!signal.engine) return null;
    if (scope === 'engine') return { key: engineBreakerKey(signal.machineId, signal.engine), scope };
    if (!signal.poolId || !SAFE_KEY_PART.test(signal.poolId)) return null;
    return { key: poolBreakerKey(signal.engine, signal.poolId), scope };
}

/** In-memory 3D breaker registry. Expired breakers auto-clear (half-open on next probe). */
export function createClusterBreakerRegistry(now: () => number = Date.now) {
    const breakers = new Map<string, ClusterBreakerEntry>();
    const prune = () => {
        const t = now();
        for (const [key, entry] of breakers) {
            if (entry.until <= t) breakers.delete(key);
        }
    };
    return {
        record(signal: ClusterHealthSignal): ClusterBreakerEntry | null {
            const target = breakerKeyForSignal(signal);
            if (!target) return null;
            if (signal.kind === 'recovered') {
                breakers.delete(target.key);
                return null;
            }
            const t = now();
            const cooldown = SIGNAL_SCOPE[signal.kind].cooldownMs;
            const prev = breakers.get(target.key);
            const entry: ClusterBreakerEntry = {
                key: target.key,
                scope: target.scope,
                reason: signal.kind,
                trippedAt: t,
                until: Math.max(prev?.until ?? 0, t + cooldown),
            };
            breakers.set(target.key, entry);
            return entry;
        },
        isTripped(key: string): boolean {
            const entry = breakers.get(key);
            if (!entry) return false;
            if (entry.until <= now()) {
                breakers.delete(key);
                return false;
            }
            return true;
        },
        reset(key?: string): number {
            if (key === undefined) {
                const n = breakers.size;
                breakers.clear();
                return n;
            }
            return breakers.delete(key) ? 1 : 0;
        },
        list(): ClusterBreakerEntry[] {
            prune();
            return Array.from(breakers.values()).sort((a, b) => a.key.localeCompare(b.key));
        },
        activeKeys(): Set<string> {
            prune();
            return new Set(breakers.keys());
        },
    };
}
export type ClusterBreakerRegistry = ReturnType<typeof createClusterBreakerRegistry>;

/** Process-wide registry shared by routes and resume integration. */
export const clusterBreakers = createClusterBreakerRegistry();

export interface ClusterCandidate {
    machineId: string;
    mode: 'pinned' | 'cluster';
    /** Heartbeat fresh (< 90s). */
    active: boolean;
    cliAvailability: Partial<Record<ClusterEngine, boolean>>;
    /** Subscription pool the engine on this host bills against, if known. */
    poolId?: string | null;
    quota?: { sevenDayRemainingPct?: number | null; fiveHourRemainingPct?: number | null } | null;
    poolActiveSessions?: number;
    poolBusyRequests?: number;
    machineActiveSessions?: number;
    activeMachineTotal?: number;
    maxMachineTotal?: number;
    activeAccountOnMachine?: number;
    maxSharedAccount?: number;
    memory?: { totalBytes: number; availableBytes: number } | null;
    /** Non-empty model catalog for the engine, if reported. */
    modelCatalog?: readonly string[] | null;
}

export interface ClusterSelectionInput {
    engine: ClusterEngine;
    candidates: readonly ClusterCandidate[];
    activeBreakers: ReadonlySet<string>;
    settings: ClusterSettings;
    modelMode?: string | null;
    currentMachineId?: string | null;
    preferredMachineId?: string | null;
}

export interface ClusterScoredCandidate {
    machineId: string;
    score: number;
    quotaPct: number;
    components: { quota: number; load: number; memory: number; affinity: number };
}

export interface ClusterSelectionResult {
    best: ClusterScoredCandidate | null;
    ranked: ClusterScoredCandidate[];
    excluded: Record<string, string>;
}

function clamp(n: number, lo: number, hi: number): number {
    return Math.min(hi, Math.max(lo, n));
}

function finitePct(v: number | null | undefined): number | null {
    return typeof v === 'number' && Number.isFinite(v) ? clamp(v, 0, 100) : null;
}

export function quotaScoreOf(c: ClusterCandidate): number {
    const seven = finitePct(c.quota?.sevenDayRemainingPct);
    const five = finitePct(c.quota?.fiveHourRemainingPct);
    if (seven !== null && five !== null) return 0.65 * seven + 0.35 * five;
    if (seven !== null) return seven;
    if (five !== null) return five;
    return 50;
}

function loadScoreOf(c: ClusterCandidate): number {
    const pool = Math.max(0, c.poolActiveSessions ?? 0);
    const busy = Math.max(0, c.poolBusyRequests ?? 0);
    const machine = Math.max(0, c.machineActiveSessions ?? 0);
    return 100 / (1 + pool * 0.5 + busy * 0.4 + machine * 0.35);
}

function memScoreOf(c: ClusterCandidate): number {
    const total = c.memory?.totalBytes ?? 0;
    if (!c.memory || total <= 0) return 50;
    return clamp((c.memory.availableBytes / total) * 100, 0, 100);
}

/** Returns a hard-filter failure reason, or null when the candidate is eligible. */
export function hardFilterReason(c: ClusterCandidate, engine: ClusterEngine, breakers: ReadonlySet<string>): string | null {
    if (c.mode !== 'cluster') return 'not_cluster';
    if (!c.active) return 'offline';
    if (c.cliAvailability[engine] !== true) return 'cli_missing';
    if (breakers.has(machineBreakerKey(c.machineId))) return 'machine_breaker';
    if (breakers.has(engineBreakerKey(c.machineId, engine))) return 'engine_breaker';
    if (c.poolId && breakers.has(poolBreakerKey(engine, c.poolId))) return 'pool_breaker';
    if ((c.maxMachineTotal ?? 0) > 0 && (c.activeMachineTotal ?? 0) >= (c.maxMachineTotal ?? 0)) return 'machine_full';
    if ((c.maxSharedAccount ?? 0) > 0 && (c.activeAccountOnMachine ?? 0) >= (c.maxSharedAccount ?? 0)) return 'account_full';
    return null;
}

function modelMatches(c: ClusterCandidate, modelMode: string): boolean {
    const catalog = c.modelCatalog;
    if (!catalog || catalog.length === 0) return true;
    const wanted = modelMode.trim().toLowerCase();
    return catalog.some((m) => m.trim().toLowerCase() === wanted || wanted.startsWith(`${m.trim().toLowerCase()}-`));
}

/**
 * Pure, deterministic cluster host selection.
 * Weights: quota 45% · concurrency 30% · memory 15% · affinity/hysteresis 10%.
 */
export function selectClusterHost(input: ClusterSelectionInput): ClusterSelectionResult {
    const excluded: Record<string, string> = {};
    let eligible: ClusterCandidate[] = [];
    for (const c of input.candidates) {
        const reason = hardFilterReason(c, input.engine, input.activeBreakers);
        if (reason) excluded[c.machineId] = reason;
        else eligible.push(c);
    }

    const modelMode = input.modelMode?.trim();
    if (modelMode && modelMode.toLowerCase() !== 'default') {
        const matching = eligible.filter((c) => modelMatches(c, modelMode));
        if (matching.length > 0 && matching.length < eligible.length) {
            for (const c of eligible) if (!matching.includes(c)) excluded[c.machineId] = 'model_mismatch';
            eligible = matching;
        }
    }

    const hasRoomy = eligible.some((c) => !c.memory || c.memory.availableBytes >= MEMORY_FLOOR_BYTES);
    if (hasRoomy) {
        eligible = eligible.filter((c) => {
            const low = Boolean(c.memory && c.memory.availableBytes < MEMORY_FLOOR_BYTES);
            if (low) excluded[c.machineId] = 'memory_floor';
            return !low;
        });
    }

    const bestPeerQuota = eligible
        .filter((c) => c.machineId !== input.currentMachineId)
        .reduce((max, c) => Math.max(max, quotaScoreOf(c)), -1);

    const scored = eligible.map((c) => {
        const quota = quotaScoreOf(c);
        const load = loadScoreOf(c);
        const memory = memScoreOf(c);
        let affinity = 0;
        const isAffine = c.machineId === input.currentMachineId || (!input.currentMachineId && c.machineId === input.preferredMachineId);
        if (isAffine) {
            const pressured = quota < input.settings.lowQuotaFloorPct && bestPeerQuota >= input.settings.rebalancePeerMinQuotaPct;
            if (!pressured) affinity = 100;
        }
        const raw = 0.45 * quota + 0.3 * load + 0.15 * memory + 0.1 * affinity;
        // Affinity capped at +12 for an existing idle session.
        const score = Math.round(clamp(Math.min(raw, 0.45 * quota + 0.3 * load + 0.15 * memory + 12), 0, 100) * 100) / 100;
        return {
            candidate: c,
            scored: { machineId: c.machineId, score, quotaPct: quota, components: { quota, load, memory, affinity } },
        };
    });

    scored.sort((a, b) => {
        if (b.scored.score !== a.scored.score) return b.scored.score - a.scored.score;
        const pa = a.candidate.poolActiveSessions ?? 0;
        const pb = b.candidate.poolActiveSessions ?? 0;
        if (pa !== pb) return pa - pb;
        const ma = a.candidate.machineActiveSessions ?? 0;
        const mb = b.candidate.machineActiveSessions ?? 0;
        if (ma !== mb) return ma - mb;
        return a.scored.machineId < b.scored.machineId ? -1 : a.scored.machineId > b.scored.machineId ? 1 : 0;
    });

    const ranked = scored.map((s) => s.scored);
    return { best: ranked[0] ?? null, ranked, excluded };
}

export type ClusterRebalanceReason = 'current_unhealthy' | 'quota_pressure' | 'score_delta' | null;

export interface ClusterRebalanceDecision {
    rebalance: boolean;
    reason: ClusterRebalanceReason;
    target: ClusterScoredCandidate | null;
    currentScore: number | null;
    currentFailure: string | null;
}

/** Decide whether an existing cluster session should move from `currentMachineId`. */
export function shouldRebalanceClusterSession(
    input: ClusterSelectionInput & { currentMachineId: string },
): ClusterRebalanceDecision {
    const current = input.candidates.find((c) => c.machineId === input.currentMachineId);
    const currentFailure = current
        ? hardFilterReason({ ...current, mode: 'cluster' }, input.engine, input.activeBreakers)
        : 'offline';
    const selection = selectClusterHost(input);
    const peers = selection.ranked.filter((r) => r.machineId !== input.currentMachineId);
    const bestPeer = peers[0] ?? null;

    if (currentFailure) {
        return { rebalance: Boolean(bestPeer), reason: bestPeer ? 'current_unhealthy' : null, target: bestPeer, currentScore: null, currentFailure };
    }
    const currentScored = selection.ranked.find((r) => r.machineId === input.currentMachineId) ?? null;
    if (!input.settings.rebalanceIdleSessions || !bestPeer || !currentScored) {
        return { rebalance: false, reason: null, target: null, currentScore: currentScored?.score ?? null, currentFailure: null };
    }
    if (currentScored.quotaPct < input.settings.lowQuotaFloorPct && bestPeer.quotaPct >= input.settings.rebalancePeerMinQuotaPct) {
        return { rebalance: true, reason: 'quota_pressure', target: bestPeer, currentScore: currentScored.score, currentFailure: null };
    }
    if (bestPeer.score - currentScored.score >= input.settings.rebalanceScoreDelta) {
        return { rebalance: true, reason: 'score_delta', target: bestPeer, currentScore: currentScored.score, currentFailure: null };
    }
    return { rebalance: false, reason: null, target: null, currentScore: currentScored.score, currentFailure: null };
}
