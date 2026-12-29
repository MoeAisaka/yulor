import type { ClusterMultiPoolMode, ClusterSettings } from './clusterStore';

/**
 * v2.9.0 compute-cluster scheduler: 3D circuit breaker (`machine × engine × pool`) and pure,
 * deterministic host scoring used for new cluster sessions and idle-session rebalance.
 */

export type ClusterEngine = 'claude' | 'codex' | 'agy';
export type ClusterBreakerScope = 'machine' | 'engine' | 'pool';
export type ClusterEgressStatus = 'ok' | 'degraded' | 'unreachable' | 'region_restricted' | 'unknown';
export type ClusterHealthSignalKind =
    | 'host_unreachable'
    | 'start_failed'
    | 'concurrency_limit'
    | 'cli_unavailable'
    | 'egress_unreachable'
    | 'region_restricted'
    | 'auth_failed'
    | 'quota_exhausted'
    | 'rate_limited'
    | 'recovered';

export const CLUSTER_HEALTH_SIGNAL_KINDS: readonly ClusterHealthSignalKind[] = [
    'host_unreachable', 'start_failed', 'concurrency_limit', 'cli_unavailable',
    'egress_unreachable', 'region_restricted',
    'auth_failed', 'quota_exhausted', 'rate_limited', 'recovered',
];

const SIGNAL_SCOPE: Record<Exclude<ClusterHealthSignalKind, 'recovered'>, { scope: ClusterBreakerScope; cooldownMs: number }> = {
    host_unreachable: { scope: 'machine', cooldownMs: 60_000 },
    start_failed: { scope: 'machine', cooldownMs: 45_000 },
    concurrency_limit: { scope: 'machine', cooldownMs: 30_000 },
    cli_unavailable: { scope: 'engine', cooldownMs: 120_000 },
    egress_unreachable: { scope: 'engine', cooldownMs: 90_000 },
    region_restricted: { scope: 'engine', cooldownMs: 300_000 },
    rate_limited: { scope: 'pool', cooldownMs: 90_000 },
    quota_exhausted: { scope: 'pool', cooldownMs: 600_000 },
    auth_failed: { scope: 'pool', cooldownMs: 900_000 },
};

export const HEARTBEAT_FRESH_MS = 90_000;
export const MEMORY_FLOOR_BYTES = 512 * 1024 * 1024;
export const MEMORY_DYNAMIC_MIN_FLOOR_BYTES = Math.round(1.5 * 1024 * 1024 * 1024);
export const MEMORY_DYNAMIC_FLOOR_RATIO = 0.08;
export const CPU_SATURATED_PCT = 90;

/**
 * Dynamic memory floor protecting large multi-session hosts from severe swap
 * thrashing while keeping sub-4GB test VMs at the 512MB floor.
 */
export function dynamicMemoryFloorBytes(totalBytes: number): number {
    if (!Number.isFinite(totalBytes) || totalBytes <= 0) return MEMORY_FLOOR_BYTES;
    if (totalBytes < 4 * 1024 * 1024 * 1024) return MEMORY_FLOOR_BYTES;
    return Math.max(MEMORY_DYNAMIC_MIN_FLOOR_BYTES, Math.floor(totalBytes * MEMORY_DYNAMIC_FLOOR_RATIO));
}

export type HardwareHeadroomStatus = 'ok' | 'busy' | 'tight';

export interface AdminHardwareHeadroom {
    status: HardwareHeadroomStatus;
    memoryAvailablePct: number;
    memoryAvailableGb: number;
    memoryTotalGb: number;
    cpuUsagePct: number | null;
    cpuIdlePct: number | null;
    cpuCores: number | null;
    load1m?: number | null;
}

export interface SanitizedHardwareHeadroom {
    status: HardwareHeadroomStatus;
    memoryAvailablePct: number;
    cpuIdlePct: number | null;
}

export function summarizeHardwareHeadroom(resources: {
    memory?: { totalBytes: number; availableBytes: number } | null;
    cpu?: { cores: number; usagePct: number; load1m?: number } | null;
} | null | undefined): AdminHardwareHeadroom | null {
    const mem = resources?.memory;
    const cpu = resources?.cpu;
    const total = mem && Number.isFinite(mem.totalBytes) && mem.totalBytes > 0 ? mem.totalBytes : 0;
    const avail = mem && Number.isFinite(mem.availableBytes) && mem.availableBytes >= 0 ? Math.min(total, mem.availableBytes) : -1;
    const hasMem = total > 0 && avail >= 0;
    const hasCpu = Boolean(cpu && Number.isFinite(cpu.usagePct) && cpu.usagePct >= 0);
    if (!hasMem && !hasCpu) return null;

    const memoryAvailablePct = hasMem ? Math.round(clamp((avail / total) * 100, 0, 100) * 10) / 10 : 50;
    const memoryAvailableGb = hasMem ? Math.round((avail / (1024 ** 3)) * 100) / 100 : 0;
    const memoryTotalGb = hasMem ? Math.round((total / (1024 ** 3)) * 100) / 100 : 0;
    const cpuUsagePct = hasCpu ? Math.round(clamp(cpu!.usagePct, 0, 100) * 10) / 10 : null;
    const cpuIdlePct = cpuUsagePct !== null ? Math.round(clamp(100 - cpuUsagePct, 0, 100) * 10) / 10 : null;
    const cpuCores = hasCpu && Number.isFinite(cpu!.cores) && cpu!.cores > 0 ? Math.round(cpu!.cores) : null;
    const load1m = hasCpu && typeof cpu!.load1m === 'number' && Number.isFinite(cpu!.load1m) ? Math.round(cpu!.load1m * 100) / 100 : undefined;

    const memTight = hasMem && (avail < dynamicMemoryFloorBytes(total) || memoryAvailablePct < 12);
    const cpuTight = cpuUsagePct !== null && cpuUsagePct >= CPU_SATURATED_PCT;
    const memBusy = hasMem && memoryAvailablePct < 22;
    const cpuBusy = cpuUsagePct !== null && cpuUsagePct >= 75;
    const status: HardwareHeadroomStatus = (memTight || cpuTight) ? 'tight' : (memBusy || cpuBusy) ? 'busy' : 'ok';

    return {
        status,
        memoryAvailablePct,
        memoryAvailableGb,
        memoryTotalGb,
        cpuUsagePct,
        cpuIdlePct,
        cpuCores,
        ...(load1m !== undefined ? { load1m } : {}),
    };
}

export function sanitizeHardwareHeadroom(summary: AdminHardwareHeadroom | null | undefined): SanitizedHardwareHeadroom | null {
    if (!summary) return null;
    return {
        status: summary.status,
        memoryAvailablePct: Math.round(summary.memoryAvailablePct),
        cpuIdlePct: summary.cpuIdlePct !== null ? Math.round(summary.cpuIdlePct) : null,
    };
}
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
export interface ClusterHealthReporter { kind: 'session' | 'device'; accountId?: string; admin?: boolean }

/** Resolve the breaker key a signal targets; null when required dimensions are missing/unsafe. */
export function breakerKeyForSignal(signal: ClusterHealthSignal): { key: string; scope: ClusterBreakerScope } | null {
    if (!SAFE_KEY_PART.test(signal.machineId)) return null;
    let scope: ClusterBreakerScope;
    if (signal.kind === 'recovered') {
        scope = signal.scope ?? (signal.poolId && signal.engine ? 'pool' : signal.engine ? 'engine' : 'machine');
    } else if (signal.kind === 'egress_unreachable' && !signal.engine) {
        scope = 'machine';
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
    const sessionReports = new Map<string, Map<string, number>>();
    const sessionReportAt = new Map<string, number>();
    const prune = () => {
        const t = now();
        for (const [key, entry] of breakers) {
            if (entry.until <= t) breakers.delete(key);
        }
    };
    return {
        record(signal: ClusterHealthSignal, reporter?: ClusterHealthReporter): ClusterBreakerEntry | null {
            const target = breakerKeyForSignal(signal);
            if (!target) return null;
            if (signal.kind === 'recovered') {
                breakers.delete(target.key);
                sessionReports.delete(target.key);
                sessionReportAt.delete(target.key);
                return null;
            }
            const t = now();
            const cooldown = SIGNAL_SCOPE[signal.kind].cooldownMs;
            const prev = breakers.get(target.key);
            if (reporter?.kind === 'session' && !reporter.admin) {
                if ((target.scope !== 'engine' && target.scope !== 'pool') || !reporter.accountId) return null;
                const last = sessionReportAt.get(target.key) ?? 0;
                if (t - last > 120_000) sessionReports.delete(target.key);
                sessionReportAt.set(target.key, t);
                const reports = sessionReports.get(target.key) ?? new Map<string, number>();
                for (const [id, at] of reports) if (t - at > 120_000) reports.delete(id);
                const isNewReporter = !reports.has(reporter.accountId);
                if (isNewReporter) reports.set(reporter.accountId, t);
                sessionReports.set(target.key, reports);
                const rawPrior = breakers.get(target.key);
                const activePrior = rawPrior && rawPrior.until > t ? rawPrior : null;
                if (reports.size < 2) {
                    if (!isNewReporter) return activePrior;
                    if (activePrior && activePrior.until - t > 30_000) return activePrior;
                    const entry = {
                        key: target.key,
                        scope: target.scope,
                        reason: signal.kind,
                        trippedAt: activePrior?.trippedAt ?? t,
                        until: Math.max(activePrior?.until ?? 0, t + Math.min(30_000, cooldown)),
                    };
                    breakers.set(target.key, entry); return entry;
                }
            }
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
                sessionReports.clear();
                sessionReportAt.clear();
                return n;
            }
            sessionReports.delete(key);
            sessionReportAt.delete(key);
            return breakers.delete(key) ? 1 : 0;
        },
        /** Clears a breaker when a newer healthy probe (`freshAt > trippedAt`) supersedes an earlier fault. */
        clearIfOlderThan(key: string, freshAt: number, reasons?: readonly ClusterHealthSignalKind[]): boolean {
            const entry = breakers.get(key);
            if (!entry) return false;
            if (reasons && !reasons.includes(entry.reason)) return false;
            if (freshAt <= entry.trippedAt) return false;
            sessionReports.delete(key);
            sessionReportAt.delete(key);
            return breakers.delete(key);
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

export interface ClusterCandidateEgress {
    status: ClusterEgressStatus;
    latencyMs?: number | null;
    error?: string | null;
    label?: string | null;
}

export interface ClusterCandidate {
    machineId: string;
    mode: 'pinned' | 'cluster';
    /** Heartbeat fresh (< 90s). */
    active: boolean;
    cliAvailability: Partial<Record<ClusterEngine, boolean>>;
    /** Subscription pool the engine on this host bills against, if known. */
    poolId?: string | null;
    quota?: {
        sevenDayRemainingPct?: number | null;
        sevenDayResetsAt?: number | null;
        fiveHourRemainingPct?: number | null;
        fiveHourResetsAt?: number | null;
    } | null;
    poolActiveSessions?: number;
    poolBusyRequests?: number;
    machineActiveSessions?: number;
    activeMachineTotal?: number;
    maxMachineTotal?: number;
    activeAccountOnMachine?: number;
    maxSharedAccount?: number;
    memory?: { totalBytes: number; availableBytes: number } | null;
    cpu?: { cores: number; usagePct: number; load1m?: number } | null;
    /** Outbound network egress connectivity for this engine on this host. */
    egress?: ClusterCandidateEgress | null;
    /** Non-empty model catalog for the engine, if reported. */
    modelCatalog?: readonly string[] | null;
    /** Optional admin-configured network/capability affinity tags (e.g. `intranet-db`, `gpu`). */
    tags?: readonly string[] | null;
    /** Compute pool this host belongs to (used by multi-pool routing). */
    clusterPoolId?: string | null;
    /** True when explicit subscription-slot drift guard blocks scheduling on this host/engine. */
    bindingDriftBlocked?: boolean;
    /** True when an explicit per-machine policy grant forbids this actor from running `engine` on this host. */
    engineForbidden?: boolean;
}

export interface ClusterSelectionInput {
    engine: ClusterEngine;
    candidates: readonly ClusterCandidate[];
    activeBreakers: ReadonlySet<string>;
    settings: ClusterSettings;
    modelMode?: string | null;
    currentMachineId?: string | null;
    preferredMachineId?: string | null;
    /** Hard affinity filter: candidates missing any tag are excluded (`missing_required_tags`). */
    requiredTags?: readonly string[] | null;
    /** Soft affinity preference: matching candidates receive an affinity score bonus without hard-blocking fallback. */
    preferredTags?: readonly string[] | null;
    now?: number;
}

export interface ClusterScoredCandidate {
    machineId: string;
    score: number;
    quotaPct: number;
    components: { quota: number; resetUrgency: number; load: number; egress: number; memory: number; hardware: number; affinity: number };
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

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const MAX_PLAUSIBLE_RESET_HORIZON_MS = 10 * DAY_MS;
const MAX_PLAUSIBLE_FIVE_HOUR_HORIZON_MS = 12 * HOUR_MS;

/**
 * Quota reset-horizon urgency score in [0, 100]: prioritizes burning healthy weekly quota
 * that resets sooner (`remaining / daysLeft` vs steady 7-day pace), with a lighter secondary
 * pull when the 5-hour window also nears reset with healthy headroom. Tapers safely down when
 * 7d or 5h remaining headroom is tight (<25%) and stays neutral (50) when reset timing is
 * missing or stale.
 */
export function resetUrgencyScoreOf(c: ClusterCandidate, now: number = Date.now()): number {
    const seven = finitePct(c.quota?.sevenDayRemainingPct);
    const five = finitePct(c.quota?.fiveHourRemainingPct);
    const sevenSafety = seven === null ? 1 : clamp(seven / 25, 0, 1);
    const fiveSafety = five === null ? 1 : clamp(five / 25, 0.1, 1);
    const neutral = 50 * sevenSafety * fiveSafety;

    let sevenScore: number | null = null;
    const sevenResetsAt = c.quota?.sevenDayResetsAt;
    if (seven !== null && typeof sevenResetsAt === 'number' && Number.isFinite(sevenResetsAt)) {
        const remainingMs = sevenResetsAt - now;
        if (remainingMs > 0 && remainingMs <= MAX_PLAUSIBLE_RESET_HORIZON_MS) {
            const daysLeft = clamp(remainingMs / DAY_MS, 0.25, 7);
            const paceRatio = (seven / 100) * (7 / daysLeft);
            const raw = 100 * (paceRatio / (paceRatio + 1));
            sevenScore = clamp(raw * sevenSafety * fiveSafety, 0, 100);
        }
    }

    let fiveScore: number | null = null;
    const fiveResetsAt = c.quota?.fiveHourResetsAt;
    if (five !== null && typeof fiveResetsAt === 'number' && Number.isFinite(fiveResetsAt)) {
        const remainingMs = fiveResetsAt - now;
        if (remainingMs > 0 && remainingMs <= MAX_PLAUSIBLE_FIVE_HOUR_HORIZON_MS) {
            const hoursLeft = clamp(remainingMs / HOUR_MS, 0.25, 5);
            const paceRatio = (five / 100) * (5 / hoursLeft);
            const raw = 100 * (paceRatio / (paceRatio + 1));
            const fivePrimarySafety = clamp(five / 25, 0, 1);
            const sevenSecondarySafety = seven === null ? 1 : clamp(seven / 25, 0.1, 1);
            fiveScore = clamp(raw * fivePrimarySafety * sevenSecondarySafety, 0, 100);
        }
    }

    let combined: number;
    if (sevenScore !== null) {
        // Imminent healthy 5h reset adds an upward urgency boost without penalizing hosts that report a fresh 5h window.
        const fiveHealth = five === null ? 0 : clamp((five - 25) / 15, 0, 1);
        const fiveBoost = fiveScore !== null ? 0.22 * Math.max(0, fiveScore - 50) * fiveHealth * sevenSafety : 0;
        combined = sevenScore + fiveBoost;
    } else if (fiveScore !== null) {
        combined = 0.55 * neutral + 0.45 * fiveScore;
    } else {
        combined = neutral;
    }
    return Math.round(clamp(combined, 0, 100) * 100) / 100;
}

/**
 * Multi-session load score in (0, 100]. Uses a gentler rational slope calibrated for
 * multi-user cluster nodes (1–30 active sessions) so heavy session skew (e.g. 17 vs 3)
 * remains clearly distinguishable instead of flattening out above 3 sessions.
 */
function loadScoreOf(c: ClusterCandidate): number {
    const pool = Math.max(0, c.poolActiveSessions ?? 0);
    const busy = Math.max(0, c.poolBusyRequests ?? 0);
    const machine = Math.max(0, c.machineActiveSessions ?? 0);
    return 100 / (1 + pool * 0.14 + busy * 0.25 + machine * 0.08);
}

/**
 * Memory headroom score in [0, 100]. Saturates smoothly once a host has >=45% free RAM
 * (~90–100) so two healthy machines with different baseline OS footprints (e.g. Windows
 * 46% free vs headless Linux 78% free) do not create a structural bias that overrides real
 * session load and quota skew, while low-memory hosts (<35% free) still penalize steeply.
 */
function memScoreOf(c: ClusterCandidate): number {
    const total = c.memory?.totalBytes ?? 0;
    if (!c.memory || total <= 0) return 50;
    const availPct = clamp((c.memory.availableBytes / total) * 100, 0, 100);
    const healthyBase = clamp(availPct / 45, 0, 1) * 90;
    const extraBonus = clamp((availPct - 45) / 55, 0, 1) * 10;
    return clamp(healthyBase + extraBonus, 0, 100);
}

/**
 * CPU headroom score in [0, 100]. Healthy hosts under 45% CPU usage score 90–100;
 * busy hosts ramp down sharply above 45% CPU so saturation steers traffic away cleanly.
 */
function cpuScoreOf(c: ClusterCandidate): number {
    if (!c.cpu || !Number.isFinite(c.cpu.usagePct)) return 50;
    const usagePct = clamp(c.cpu.usagePct, 0, 100);
    if (usagePct <= 45) {
        return clamp(100 - (usagePct / 45) * 10, 90, 100);
    }
    return clamp(((100 - usagePct) / 55) * 90, 0, 90);
}

export function hardwareScoreOf(c: ClusterCandidate): number {
    const memory = memScoreOf(c);
    const cpu = cpuScoreOf(c);
    return 0.65 * memory + 0.35 * cpu;
}

/** Outbound network egress quality score in [0, 100]. */
export function egressScoreOf(c: ClusterCandidate): number {
    const status = c.egress?.status ?? 'unknown';
    if (status === 'unreachable' || status === 'region_restricted') return 0;
    if (status === 'degraded') return 35;
    if (status === 'unknown') return 70;
    const ms = c.egress?.latencyMs;
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return 90;
    if (ms <= 300) return 100;
    return clamp(100 - ((ms - 300) / 2700) * 25, 75, 100);
}

/** Returns a hard-filter failure reason, or null when the candidate is eligible. */
export function hardFilterReason(c: ClusterCandidate, engine: ClusterEngine, breakers: ReadonlySet<string>): string | null {
    if (c.mode !== 'cluster') return 'not_cluster';
    if (!c.active) return 'offline';
    if (c.cliAvailability[engine] !== true) return 'cli_missing';
    if (c.engineForbidden === true) return 'engine_forbidden';
    if (breakers.has(machineBreakerKey(c.machineId))) return 'machine_breaker';
    if (breakers.has(engineBreakerKey(c.machineId, engine))) return 'engine_breaker';
    if (c.poolId && breakers.has(poolBreakerKey(engine, c.poolId))) return 'pool_breaker';
    if (c.egress?.status === 'unreachable') return 'egress_unreachable';
    if (c.egress?.status === 'region_restricted') return 'egress_region_restricted';
    if (c.bindingDriftBlocked === true) return 'binding_drift_blocked';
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

function tagAffinityScoreOf(candidate: ClusterCandidate | undefined, preferredTags: readonly string[]): number {
    if (!candidate || preferredTags.length === 0) return 0;
    const hostTags = new Set((candidate.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean));
    const matchedCount = preferredTags.filter((tag) => hostTags.has(tag)).length;
    if (matchedCount <= 0) return 0;
    return Math.round((matchedCount / preferredTags.length) * 100);
}

function computeBaseScore(components: { quota: number; resetUrgency: number; load: number; egress: number; hardware: number }): number {
    return 0.23 * components.quota
        + 0.20 * components.resetUrgency
        + 0.20 * components.load
        + 0.14 * components.egress
        + 0.13 * components.hardware;
}

const MIN_REBALANCE_SCORE_DELTA = 5;

/**
 * Pure, deterministic cluster host selection.
 * Weights: quota 23% · quota reset urgency 20% · concurrency 20% · egress 14% · hardware 13% · affinity/hysteresis up to 12 points.
 */
export function selectClusterHost(input: ClusterSelectionInput): ClusterSelectionResult {
    const now = typeof input.now === 'number' && Number.isFinite(input.now) ? input.now : Date.now();
    const excluded: Record<string, string> = {};
    let eligible: ClusterCandidate[] = [];
    const requiredTags = Array.isArray(input.requiredTags)
        ? Array.from(new Set(input.requiredTags.map((t) => t.trim().toLowerCase()).filter(Boolean)))
        : [];
    const preferredTags = Array.isArray(input.preferredTags)
        ? Array.from(new Set(input.preferredTags.map((t) => t.trim().toLowerCase()).filter(Boolean)))
        : [];

    for (const c of input.candidates) {
        const reason = hardFilterReason(c, input.engine, input.activeBreakers);
        if (reason) {
            excluded[c.machineId] = reason;
            continue;
        }
        if (requiredTags.length > 0) {
            const hostTags = new Set((c.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean));
            if (requiredTags.some((req) => !hostTags.has(req))) {
                excluded[c.machineId] = 'missing_required_tags';
                continue;
            }
        }
        eligible.push(c);
    }

    const modelMode = input.modelMode?.trim();
    if (modelMode && modelMode.toLowerCase() !== 'default') {
        const matching = eligible.filter((c) => modelMatches(c, modelMode));
        if (matching.length > 0 && matching.length < eligible.length) {
            for (const c of eligible) if (!matching.includes(c)) excluded[c.machineId] = 'model_mismatch';
            eligible = matching;
        }
    }

    const isMemoryTight = (c: ClusterCandidate) => Boolean(c.memory && c.memory.availableBytes < dynamicMemoryFloorBytes(c.memory.totalBytes));
    const isCpuSaturated = (c: ClusterCandidate) => (c.cpu?.usagePct ?? 0) >= CPU_SATURATED_PCT;
    const hasRoomy = eligible.some((c) => !isMemoryTight(c) && !isCpuSaturated(c));
    if (hasRoomy) {
        eligible = eligible.filter((c) => {
            const low = isMemoryTight(c);
            const cpuHot = isCpuSaturated(c);
            if (low || cpuHot) excluded[c.machineId] = low ? 'memory_pressure' : 'cpu_saturated';
            return !low && !cpuHot;
        });
    }

    const bestPeerQuota = eligible
        .filter((c) => c.machineId !== input.currentMachineId)
        .reduce((max, c) => Math.max(max, quotaScoreOf(c)), -1);

    const scored = eligible.map((c) => {
        const quota = quotaScoreOf(c);
        const rawResetUrgency = resetUrgencyScoreOf(c, now);
        // Do not aggressively prioritize burning quota onto a degraded network path.
        const resetUrgency = c.egress?.status === 'degraded' ? Math.min(rawResetUrgency, 50) : rawResetUrgency;
        const load = loadScoreOf(c);
        const egress = egressScoreOf(c);
        const memory = memScoreOf(c);
        const hardware = hardwareScoreOf(c);
        let selfStayAffinity = 0;
        const isAffine = c.machineId === input.currentMachineId || (!input.currentMachineId && c.machineId === input.preferredMachineId);
        if (isAffine) {
            const pressured = quota < input.settings.lowQuotaFloorPct && bestPeerQuota >= input.settings.rebalancePeerMinQuotaPct;
            const egressWeak = c.egress?.status === 'degraded';
            if (!pressured && !egressWeak) selfStayAffinity = 100;
        }
        const tagAffinity = tagAffinityScoreOf(c, preferredTags);
        const affinity = Math.max(selfStayAffinity, tagAffinity);
        const base = computeBaseScore({ quota, resetUrgency, load, egress, hardware });
        const raw = base + 0.1 * affinity;
        // Affinity capped at +12 for an existing idle session.
        const score = Math.round(clamp(Math.min(raw, base + 12), 0, 100) * 100) / 100;
        return {
            candidate: c,
            scored: { machineId: c.machineId, score, quotaPct: quota, components: { quota, resetUrgency, load, egress, memory, hardware, affinity } },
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

export type ClusterRebalanceReason = 'pool_reassigned' | 'current_unhealthy' | 'hardware_pressure' | 'egress_degraded' | 'quota_pressure' | 'score_delta' | null;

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

    const pressureFailure = selection.excluded[input.currentMachineId];
    const pressurePeer = peers.find((p) => p.quotaPct >= input.settings.lowQuotaFloorPct) ?? null;
    if (
        input.settings.rebalanceIdleSessions
        && pressurePeer
        && (pressureFailure === 'memory_pressure' || pressureFailure === 'cpu_saturated')
    ) {
        return { rebalance: true, reason: 'hardware_pressure', target: pressurePeer, currentScore: null, currentFailure: pressureFailure };
    }

    if (currentFailure) {
        return { rebalance: Boolean(bestPeer), reason: bestPeer ? 'current_unhealthy' : null, target: bestPeer, currentScore: null, currentFailure };
    }
    const currentScored = selection.ranked.find((r) => r.machineId === input.currentMachineId) ?? null;
    if (!input.settings.rebalanceIdleSessions || !bestPeer || !currentScored) {
        return { rebalance: false, reason: null, target: null, currentScore: currentScored?.score ?? null, currentFailure: null };
    }
    if (current?.egress?.status === 'degraded') {
        const bestPeerCandidate = input.candidates.find((c) => c.machineId === bestPeer.machineId);
        const peerLatency = bestPeerCandidate?.egress?.latencyMs;
        const peerFast = peerLatency == null || peerLatency <= 1_800;
        const delta = bestPeer.score - currentScored.score;
        const deltaWithoutUrgency = delta - 0.2 * (bestPeer.components.resetUrgency - currentScored.components.resetUrgency);
        if (
            bestPeerCandidate?.egress?.status === 'ok'
            && peerFast
            && bestPeer.quotaPct >= input.settings.lowQuotaFloorPct
            && Math.max(delta, deltaWithoutUrgency) >= 8
        ) {
            return { rebalance: true, reason: 'egress_degraded', target: bestPeer, currentScore: currentScored.score, currentFailure: null };
        }
    }
    if (currentScored.quotaPct < input.settings.lowQuotaFloorPct) {
        const qualifying = peers.filter((p) => p.quotaPct >= input.settings.rebalancePeerMinQuotaPct);
        const rescuePeer = qualifying.find((p) => {
            const candidate = input.candidates.find((c) => c.machineId === p.machineId);
            return candidate?.egress?.status !== 'degraded';
        }) ?? qualifying[0] ?? null;
        if (rescuePeer) {
            return { rebalance: true, reason: 'quota_pressure', target: rescuePeer, currentScore: currentScored.score, currentFailure: null };
        }
    }
    // `rebalanceScoreDelta` IS the hysteresis threshold for idle migration; strip ONLY the
    // self-stay affinity added inside `selectClusterHost` while preserving `current`'s own
    // tag affinity symmetrically against the candidate target so equally tagged hosts never ping-pong,
    // and never score-migrate onto a peer below `lowQuotaFloorPct` (which would bounce back via `quota_pressure`).
    const preferredTags = Array.isArray(input.preferredTags)
        ? Array.from(new Set(input.preferredTags.map((t) => t.trim().toLowerCase()).filter(Boolean)))
        : [];
    const currentBase = computeBaseScore(currentScored.components);
    const currentTagAffinity = tagAffinityScoreOf(current, preferredTags);
    const currentComparableScore = Math.round(clamp(Math.min(currentBase + 0.1 * currentTagAffinity, currentBase + 12), 0, 100) * 100) / 100;
    const effectiveRebalanceDelta = Math.max(
        MIN_REBALANCE_SCORE_DELTA,
        Number.isFinite(input.settings.rebalanceScoreDelta) ? input.settings.rebalanceScoreDelta : MIN_REBALANCE_SCORE_DELTA,
    );
    const scoreTarget = (currentScored.quotaPct < input.settings.lowQuotaFloorPct
        ? peers[0]
        : peers.find((p) => p.quotaPct >= input.settings.lowQuotaFloorPct)) ?? null;
    if (scoreTarget && scoreTarget.score - currentComparableScore >= effectiveRebalanceDelta) {
        return { rebalance: true, reason: 'score_delta', target: scoreTarget, currentScore: currentScored.score, currentFailure: null };
    }
    return { rebalance: false, reason: null, target: null, currentScore: currentScored.score, currentFailure: null };
}

export function isCandidatePressured(
    scored: ClusterScoredCandidate,
    candidate: ClusterCandidate | undefined,
    settings: ClusterSettings,
): boolean {
    if (scored.quotaPct < settings.lowQuotaFloorPct) return true;
    if (candidate?.egress?.status === 'degraded') return true;
    if (candidate?.memory && candidate.memory.availableBytes < dynamicMemoryFloorBytes(candidate.memory.totalBytes)) return true;
    if ((candidate?.cpu?.usagePct ?? 0) >= CPU_SATURATED_PCT) return true;
    return false;
}

export interface MultiPoolSelectionResult {
    selection: ClusterSelectionResult;
    primarySelection: ClusterSelectionResult;
    extraSelection: ClusterSelectionResult;
    /** Ordered attempt list (primary then backup tier depending on routingMode & pressure). */
    orderedRanked: ClusterScoredCandidate[];
    usedExtraPool: boolean;
    primaryPressured: boolean;
}

/**
 * Pure, deterministic multi-pool host selector shared by dispatch and idle rebalance.
 * - `best_fit`: merges primary + extra pool candidates and ranks globally.
 * - `primary_first`: prefers healthy unpressured primary pool nodes; spills to extra pools when
 *   primary has 0 ranked nodes or is quota/egress/hardware pressured and an extra pool is healthier.
 */
export function selectMultiPoolClusterHost(input: Omit<ClusterSelectionInput, 'candidates'> & {
    primaryPoolId: string | null;
    extraPoolIds: readonly string[];
    routingMode: ClusterMultiPoolMode;
    candidates: readonly ClusterCandidate[];
}): MultiPoolSelectionResult {
    const emptySel: ClusterSelectionResult = { best: null, ranked: [], excluded: {} };
    if (!input.primaryPoolId || input.extraPoolIds.length === 0 || input.routingMode === 'best_fit') {
        const merged = selectClusterHost(input);
        const bestCand = merged.best ? input.candidates.find((c) => c.machineId === merged.best!.machineId) : undefined;
        const usedExtraPool = Boolean(
            input.primaryPoolId
            && bestCand?.clusterPoolId
            && bestCand.clusterPoolId !== input.primaryPoolId,
        );
        return {
            selection: merged,
            primarySelection: merged,
            extraSelection: emptySel,
            orderedRanked: merged.ranked,
            usedExtraPool,
            primaryPressured: false,
        };
    }

    const extraSet = new Set(input.extraPoolIds);
    const primaryCandidates = input.candidates.filter((c) => (c.clusterPoolId ?? 'default') === input.primaryPoolId);
    const extraCandidates = input.candidates.filter((c) => extraSet.has(c.clusterPoolId ?? 'default'));

    const primarySelection = selectClusterHost({ ...input, candidates: primaryCandidates });
    const extraSelection = selectClusterHost({ ...input, candidates: extraCandidates });
    const combinedExcluded: Record<string, string> = {
        ...extraSelection.excluded,
        ...primarySelection.excluded,
    };

    const candById = new Map(input.candidates.map((c) => [c.machineId, c]));
    const primaryBest = primarySelection.best;
    const extraBest = extraSelection.best;
    const primaryPressured = primaryBest
        ? isCandidatePressured(primaryBest, candById.get(primaryBest.machineId), input.settings)
        : false;
    const extraPressured = extraBest
        ? isCandidatePressured(extraBest, candById.get(extraBest.machineId), input.settings)
        : true;

    const shouldSpillToExtra = Boolean(
        extraBest
        && (
            !primaryBest
            || (
                primaryPressured
                && !extraPressured
                && (
                    primaryBest.quotaPct >= input.settings.lowQuotaFloorPct
                    || extraBest.quotaPct >= input.settings.rebalancePeerMinQuotaPct
                )
            )
        ),
    );

    const orderedRanked = shouldSpillToExtra
        ? [...extraSelection.ranked, ...primarySelection.ranked]
        : [...primarySelection.ranked, ...extraSelection.ranked];

    return {
        selection: {
            best: orderedRanked[0] ?? null,
            ranked: orderedRanked,
            excluded: combinedExcluded,
        },
        primarySelection,
        extraSelection,
        orderedRanked,
        usedExtraPool: shouldSpillToExtra,
        primaryPressured,
    };
}
