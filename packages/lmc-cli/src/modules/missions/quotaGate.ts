import type {
    AccountQuotaProvider,
    AccountQuotaSnapshot,
    AccountQuotaWindow,
    MissionEngine,
    MissionPacingPolicy,
} from 'lmc-wire';

export const DEFAULT_QUOTA_HYSTERESIS_PCT = 10;
export const DEFAULT_STALE_GRACE_MS = 15 * 60_000;
export const NO_RESET_BACKOFF_MINUTES = [5, 15, 30] as const;

export interface QuotaGateEvaluationInput {
    engine: MissionEngine;
    /** Optional model hint for Antigravity group selection (`claude`/`gpt` -> `claude_gpt`, otherwise `gemini`). */
    model?: string;
    snapshot: AccountQuotaSnapshot | null | undefined;
    /** Machine ID of the local host executing the mission (strict same-host filter). */
    localMachineId?: string;
    /** Sticky subscription slot fingerprint preferred by this mission to prevent cross-account hopping. */
    stickySubscriptionFingerprint?: string;
    /** Effective reserve floor percentage (already adjusted for daytime shared-pool if applicable). */
    effectiveReserveFloorPct: number;
    pacing: Pick<MissionPacingPolicy, 'resumeJitterMinMinutes' | 'resumeJitterMaxMinutes'>;
    /** True when the mission is currently in `waiting_quota` (applies +10% hysteresis before resuming). */
    wasWaitingQuota?: boolean;
    /** Consecutive `resetsAt === null` wait evaluations for exponential backoff `5m -> 15m -> 30m`. */
    consecutiveNoResetChecks?: number;
    /** Grace window for transient `stale` / `refreshFailed` probes that still carry a retained sample. */
    staleGraceMs?: number;
    /** Explicit opt-in flag allowing budget-only continuation when quota telemetry is transiently unavailable. */
    allowBudgetOnlyFallbackWhenQuotaUnavailable?: boolean;
    /** Allow fallback to a different healthy slot on the EXACT SAME host if sticky slot is below floor. */
    allowSameHostFallback?: boolean;
    nowMs?: number;
    rng?: () => number;
}

export interface QuotaGateDecision {
    decision: 'allow' | 'wait_quota' | 'unavailable';
    mode?: 'normal' | 'stale_grace' | 'budget_only_fallback';
    selectedSubscriptionFingerprint?: string;
    minRemainingPct: number | null;
    effectiveThresholdPct: number;
    resetsAt: number | null;
    nextWakeAt?: number;
    reason: string;
}

function randInRange(min: number, max: number, rng: () => number): number {
    if (max <= min) return min;
    return min + Math.floor(rng() * (max - min + 1));
}

/**
 * Adds randomized 2–8m jitter and nudges strictly outside +/-45s of `:00/:15/:30/:45`
 * so autonomous missions never wake in synchronized bursts.
 */
export function computeJitteredWakeAt(
    baseMs: number,
    pacing: Pick<MissionPacingPolicy, 'resumeJitterMinMinutes' | 'resumeJitterMaxMinutes'>,
    rng: () => number = Math.random,
): number {
    const minSec = Math.max(60, Math.trunc(pacing.resumeJitterMinMinutes) * 60);
    const maxSec = Math.max(minSec, Math.trunc(pacing.resumeJitterMaxMinutes) * 60);
    let candidateMs = baseMs + randInRange(minSec, maxSec, rng) * 1000;
    const secIntoQuarter = Math.floor(candidateMs / 1000) % 900;
    if (secIntoQuarter >= 855) {
        candidateMs += ((900 - secIntoQuarter) + randInRange(65, 240, rng)) * 1000;
    } else if (secIntoQuarter <= 45) {
        candidateMs += ((45 - secIntoQuarter) + randInRange(45, 210, rng)) * 1000;
    }
    return candidateMs;
}

export function deriveSubscriptionFingerprint(provider: AccountQuotaProvider): string {
    const pool = provider.poolId?.trim();
    const label = provider.accountLabel?.trim();
    const machine = provider.machineId?.trim();
    if (pool) return `${provider.engine}:${pool}`;
    if (label) return `${provider.engine}:label:${label}`;
    if (machine) return `${provider.engine}:host:${machine}`;
    return `${provider.engine}:default`;
}

function providerMatchesHost(provider: AccountQuotaProvider, localMachineId?: string): boolean {
    if (!localMachineId) return true;
    if (provider.machineId === localMachineId) return true;
    if (Array.isArray(provider.machineIds) && provider.machineIds.includes(localMachineId)) return true;
    // Local single-host snapshots omit machineId/machineIds.
    if (!provider.machineId && (!provider.machineIds || provider.machineIds.length === 0)) return true;
    return false;
}

function selectRelevantWindows(
    provider: AccountQuotaProvider,
    model?: string,
): AccountQuotaWindow[] {
    if (provider.engine === 'agy') {
        const groups = provider.groups ?? [];
        if (groups.length === 0) return [];
        const wantClaudeGpt = Boolean(model && /(?:claude|gpt|fable|opus|sonnet|o1|o3|o4)/i.test(model));
        const targetId = wantClaudeGpt ? 'claude_gpt' : 'gemini';
        const exact = groups.find((g) => g.id === targetId);
        if (exact && exact.windows.length > 0) return exact.windows;
        return groups.flatMap((g) => g.windows);
    }
    return provider.windows ?? [];
}

function extractQuotaMetrics(
    provider: AccountQuotaProvider,
    model: string | undefined,
    thresholdPct: number,
): { minRemainingPct: number | null; bottleneckResetMs: number | null; hasCreditBalance: boolean } {
    const windows = selectRelevantWindows(provider, model);
    let minRemainingPct: number | null = null;
    let minWindowResetMs: number | null = null;
    // Track the LATEST reset among windows currently below threshold (or earliest if none below)
    // so we don't wake early when an already-healthy 5h window resets while 7d is still exhausted.
    let latestBlockedResetMs: number | null = null;

    for (const w of windows) {
        const rem = typeof w.remaining === 'number' && Number.isFinite(w.remaining) ? w.remaining : null;
        const reset = typeof w.resetsAt === 'number' && Number.isFinite(w.resetsAt) && w.resetsAt > 0 ? w.resetsAt : null;
        if (rem !== null) {
            if (minRemainingPct === null || rem < minRemainingPct) {
                minRemainingPct = rem;
                minWindowResetMs = reset;
            }
            if (rem < thresholdPct && reset !== null) {
                if (latestBlockedResetMs === null || reset > latestBlockedResetMs) {
                    latestBlockedResetMs = reset;
                }
            }
        }
    }

    let bottleneckResetMs = latestBlockedResetMs ?? minWindowResetMs;

    // Codex usageCredits fallback when percentage windows are empty/null (pay-as-you-go or credits-backed pool).
    const credits = provider.usageCredits;
    const hasCreditBalance = Boolean(
        provider.engine === 'codex'
        && credits
        && (credits.unlimited === true || (typeof credits.balance === 'number' && credits.balance > 0)),
    );
    if (minRemainingPct === null && hasCreditBalance && provider.supplemental && typeof provider.supplemental.remaining === 'number') {
        minRemainingPct = provider.supplemental.remaining;
        if (provider.supplemental.resetsAt && provider.supplemental.resetsAt > 0) {
            bottleneckResetMs = provider.supplemental.resetsAt;
        }
    }

    return { minRemainingPct, bottleneckResetMs, hasCreditBalance };
}

function computeNextBackoffWakeAt(
    resetsAt: number | null,
    consecutiveNoResetChecks: number,
    pacing: Pick<MissionPacingPolicy, 'resumeJitterMinMinutes' | 'resumeJitterMaxMinutes'>,
    nowMs: number,
    rng: () => number,
): number {
    if (resetsAt !== null && resetsAt > nowMs) {
        return computeJitteredWakeAt(resetsAt, pacing, rng);
    }
    const idx = Math.max(0, Math.min(NO_RESET_BACKOFF_MINUTES.length - 1, Math.trunc(consecutiveNoResetChecks)));
    const baseMs = nowMs + NO_RESET_BACKOFF_MINUTES[idx] * 60_000;
    return computeJitteredWakeAt(baseMs, { resumeJitterMinMinutes: 1, resumeJitterMaxMinutes: 3 }, rng);
}

function evaluateSingleProvider(
    provider: AccountQuotaProvider,
    input: QuotaGateEvaluationInput,
    nowMs: number,
    rng: () => number,
): QuotaGateDecision {
    const fp = deriveSubscriptionFingerprint(provider);
    const floor = Math.max(5, Math.min(80, Math.trunc(input.effectiveReserveFloorPct)));
    const effectiveThresholdPct = input.wasWaitingQuota
        ? Math.min(95, floor + DEFAULT_QUOTA_HYSTERESIS_PCT)
        : floor;

    // Hard auth/region/install failures NEVER fall back to budget-only mode.
    if (
        provider.status === 'sign_in_required'
        || provider.status === 'region_restricted'
        || provider.status === 'not_installed'
    ) {
        return {
            decision: 'unavailable',
            selectedSubscriptionFingerprint: fp,
            minRemainingPct: null,
            effectiveThresholdPct,
            resetsAt: null,
            reason: `Engine ${provider.engine} quota unavailable (${provider.status})`,
        };
    }

    // Proxy/egress outage: transient connectivity failure (never bypass via budget-only fallback, wait for recovery).
    if (provider.status === 'egress_unreachable') {
        const nextWakeAt = computeNextBackoffWakeAt(
            null,
            input.consecutiveNoResetChecks ?? 0,
            input.pacing,
            nowMs,
            rng,
        );
        return {
            decision: 'wait_quota',
            selectedSubscriptionFingerprint: fp,
            minRemainingPct: null,
            effectiveThresholdPct,
            resetsAt: null,
            nextWakeAt,
            reason: `Engine ${provider.engine} proxy/egress unreachable; waiting for network recovery`,
        };
    }

    const { minRemainingPct, bottleneckResetMs: earliestResetMs, hasCreditBalance } = extractQuotaMetrics(provider, input.model, effectiveThresholdPct);
    const staleGraceMs = input.staleGraceMs ?? DEFAULT_STALE_GRACE_MS;
    const isStale = provider.stale === true || provider.refreshFailed === true || provider.status === 'unavailable';
    const sampleAgeMs = provider.capturedAt ? Math.max(0, nowMs - provider.capturedAt) : Infinity;

    if (isStale) {
        if (minRemainingPct !== null && sampleAgeMs <= staleGraceMs) {
            if (minRemainingPct >= effectiveThresholdPct) {
                return {
                    decision: 'allow',
                    mode: 'stale_grace',
                    selectedSubscriptionFingerprint: fp,
                    minRemainingPct,
                    effectiveThresholdPct,
                    resetsAt: earliestResetMs,
                    reason: `Retained quota ${minRemainingPct.toFixed(1)}% >= ${effectiveThresholdPct}% (within transient stale grace)`,
                };
            }
            const nextWakeAt = computeNextBackoffWakeAt(
                earliestResetMs,
                input.consecutiveNoResetChecks ?? 0,
                input.pacing,
                nowMs,
                rng,
            );
            return {
                decision: 'wait_quota',
                selectedSubscriptionFingerprint: fp,
                minRemainingPct,
                effectiveThresholdPct,
                resetsAt: earliestResetMs,
                nextWakeAt,
                reason: `Retained quota ${minRemainingPct.toFixed(1)}% below threshold ${effectiveThresholdPct}%`,
            };
        }
        if (input.allowBudgetOnlyFallbackWhenQuotaUnavailable === true) {
            return {
                decision: 'allow',
                mode: 'budget_only_fallback',
                selectedSubscriptionFingerprint: fp,
                minRemainingPct: null,
                effectiveThresholdPct,
                resetsAt: earliestResetMs,
                reason: 'Quota telemetry stale beyond grace window; continuing under explicit budget-only fallback',
            };
        }
        const nextWakeAt = computeNextBackoffWakeAt(
            earliestResetMs,
            input.consecutiveNoResetChecks ?? 0,
            input.pacing,
            nowMs,
            rng,
        );
        return {
            decision: 'wait_quota',
            selectedSubscriptionFingerprint: fp,
            minRemainingPct: null,
            effectiveThresholdPct,
            resetsAt: earliestResetMs,
            nextWakeAt,
            reason: 'Quota telemetry unavailable or stale beyond grace window',
        };
    }

    // Fresh reading: Codex credits-only pools without percentage windows are allowed when balance > 0.
    if (minRemainingPct === null && hasCreditBalance) {
        return {
            decision: 'allow',
            mode: 'normal',
            selectedSubscriptionFingerprint: fp,
            minRemainingPct: 100,
            effectiveThresholdPct,
            resetsAt: earliestResetMs,
            reason: 'Codex usage credits active and positive',
        };
    }

    if (minRemainingPct === null) {
        if (input.allowBudgetOnlyFallbackWhenQuotaUnavailable === true) {
            return {
                decision: 'allow',
                mode: 'budget_only_fallback',
                selectedSubscriptionFingerprint: fp,
                minRemainingPct: null,
                effectiveThresholdPct,
                resetsAt: earliestResetMs,
                reason: 'No numeric quota window reported; continuing under explicit budget-only fallback',
            };
        }
        const nextWakeAt = computeNextBackoffWakeAt(
            earliestResetMs,
            input.consecutiveNoResetChecks ?? 0,
            input.pacing,
            nowMs,
            rng,
        );
        return {
            decision: 'wait_quota',
            selectedSubscriptionFingerprint: fp,
            minRemainingPct: null,
            effectiveThresholdPct,
            resetsAt: earliestResetMs,
            nextWakeAt,
            reason: 'No numeric quota window available for engine',
        };
    }

    if (minRemainingPct < effectiveThresholdPct) {
        const nextWakeAt = computeNextBackoffWakeAt(
            earliestResetMs,
            input.consecutiveNoResetChecks ?? 0,
            input.pacing,
            nowMs,
            rng,
        );
        return {
            decision: 'wait_quota',
            selectedSubscriptionFingerprint: fp,
            minRemainingPct,
            effectiveThresholdPct,
            resetsAt: earliestResetMs,
            nextWakeAt,
            reason: input.wasWaitingQuota
                ? `Quota ${minRemainingPct.toFixed(1)}% still below +10% hysteresis resume threshold (${effectiveThresholdPct}%)`
                : `Quota ${minRemainingPct.toFixed(1)}% below reserve floor (${effectiveThresholdPct}%)`,
        };
    }

    return {
        decision: 'allow',
        mode: 'normal',
        selectedSubscriptionFingerprint: fp,
        minRemainingPct,
        effectiveThresholdPct,
        resetsAt: earliestResetMs,
        reason: `Quota ${minRemainingPct.toFixed(1)}% >= ${effectiveThresholdPct}%`,
    };
}

/**
 * Evaluates 3-engine quota headroom strictly on the local host (NEVER cross-host hops):
 * - Preserves sticky slot affinity (`stickySubscriptionFingerprint`) whenever healthy.
 * - Applies +10% hysteresis when resuming from `waiting_quota`.
 * - Handles Antigravity `groups` (`gemini` / `claude_gpt`), Claude `five_hour`/`seven_day`/`fable_week`,
 *   and Codex `windows` + `usageCredits`.
 * - Uses exponential backoff (`5m -> 15m -> 30m`) + non-clock-aligned jitter when `resetsAt === null`.
 */
export function evaluateMissionQuotaGate(input: QuotaGateEvaluationInput): QuotaGateDecision {
    const nowMs = input.nowMs ?? Date.now();
    const rng = input.rng ?? Math.random;
    const floor = Math.max(5, Math.min(80, Math.trunc(input.effectiveReserveFloorPct)));
    const effectiveThresholdPct = input.wasWaitingQuota
        ? Math.min(95, floor + DEFAULT_QUOTA_HYSTERESIS_PCT)
        : floor;

    const providers = (input.snapshot?.providers ?? []).filter(
        (p) => p.engine === input.engine && providerMatchesHost(p, input.localMachineId),
    );

    if (providers.length === 0) {
        if (input.allowBudgetOnlyFallbackWhenQuotaUnavailable === true) {
            return {
                decision: 'allow',
                mode: 'budget_only_fallback',
                minRemainingPct: null,
                effectiveThresholdPct,
                resetsAt: null,
                reason: 'No local host quota provider snapshot present; continuing under explicit budget-only fallback',
            };
        }
        return {
            decision: 'wait_quota',
            minRemainingPct: null,
            effectiveThresholdPct,
            resetsAt: null,
            nextWakeAt: computeNextBackoffWakeAt(null, input.consecutiveNoResetChecks ?? 0, input.pacing, nowMs, rng),
            reason: `No local host quota provider found for engine ${input.engine}`,
        };
    }

    // 1. Honor sticky slot affinity first (anti-sharing / anti-egress-hopping discipline)
    if (input.stickySubscriptionFingerprint) {
        const sticky = providers.find((p) => deriveSubscriptionFingerprint(p) === input.stickySubscriptionFingerprint);
        if (sticky) {
            const stickyEval = evaluateSingleProvider(sticky, input, nowMs, rng);
            if (stickyEval.decision === 'allow' || input.allowSameHostFallback !== true) {
                return stickyEval;
            }
            // Same-host fallback explicitly enabled: search for another healthy slot on the SAME host
            const others = providers
                .filter((p) => p !== sticky)
                .map((p) => evaluateSingleProvider(p, input, nowMs, rng))
                .filter((r) => r.decision === 'allow')
                .sort((a, b) => (b.minRemainingPct ?? -1) - (a.minRemainingPct ?? -1));
            if (others.length > 0) return others[0];
            return stickyEval;
        }
    }

    // 2. Otherwise pick the healthiest local-host provider for this engine
    const evaluated = providers.map((p) => evaluateSingleProvider(p, input, nowMs, rng));
    const allowed = evaluated
        .filter((r) => r.decision === 'allow')
        .sort((a, b) => (b.minRemainingPct ?? -1) - (a.minRemainingPct ?? -1));
    if (allowed.length > 0) return allowed[0];

    const waiting = evaluated
        .filter((r) => r.decision === 'wait_quota')
        .sort((a, b) => (a.nextWakeAt ?? Infinity) - (b.nextWakeAt ?? Infinity));
    if (waiting.length > 0) return waiting[0];

    return evaluated[0];
}
