import type {
    AutopilotMission,
    MissionIsolationTier,
    MissionPacingDecision,
    MissionPacingPolicy,
} from 'lmc-wire';

export interface EvaluateMissionPacingInput {
    mission: Pick<AutopilotMission, 'id' | 'accountId' | 'isolationTier' | 'hostAttestedIsolationTier' | 'pacing' | 'stickySubscriptionFingerprint'>;
    /** Subscription slot fingerprint currently assigned to this mission (e.g. `claude:fp_xxx`). */
    subscriptionFingerprint?: string | null;
    /** Other currently active (`running` / `awaiting_approval`) missions across ALL accounts on the pool. */
    otherActiveMissions?: ReadonlyArray<{
        id: string;
        accountId: string;
        status: string;
        stickySubscriptionFingerprint?: string;
    }>;
    /** Number of live interactive human sessions currently active on the same subscription slot. */
    activeHumanSessionsOnSlot?: number;
    /** Consecutive autonomous turns executed since the last natural cooldown break. */
    consecutiveTurns?: number;
    /** Current pool utilization ratio in `[0, 1]` (active runs / pool capacity). */
    poolLoadRatio?: number;
    /** Wall-clock timestamp in ms (injectable for tests). */
    nowMs?: number;
    /** Optional IANA timezone for daytime reserve-floor adjustment (e.g. `Asia/Shanghai`). */
    timeZone?: string;
    /** Optional deterministic RNG in `[0, 1)` for testing. */
    rng?: () => number;
}

const ACTIVE_SLOT_STATUSES = new Set(['running']);

export function hasDispatchedWorker(metadata: Record<string, unknown> | null): boolean {
    const hub = metadata?.orchestration as { role?: unknown; board?: unknown } | undefined;
    if (hub?.role !== 'hub') return false;
    const ledger = metadata?.delegationLedger;
    const rows = ledger && typeof ledger === 'object' ? Object.values(ledger) : [];
    return rows.some(row => row?.state === 'dispatched')
        || (Array.isArray(hub.board) && hub.board.some(row => row?.state === 'dispatched'));
}

export function withDelegateBackoff(
    pacing: MissionPacingDecision,
    mission: Pick<AutopilotMission, 'accountId' | 'sessionId' | 'workspaceMode' | 'pendingApproval'>,
    binding: { sessionId: string; hasDispatchedWorker?: boolean } | null,
    runs: readonly { sourceSessionId?: string | null; triggeredByAccountId?: string | null; status: string }[],
    nowMs: number,
): MissionPacingDecision {
    if (mission.workspaceMode !== 'current_session' || !mission.sessionId || binding?.sessionId !== mission.sessionId
        || mission.pendingApproval?.grantState === 'approved'
        || (pacing.decision !== 'proceed' && pacing.decision !== 'delay')) return pacing;
    if (!binding.hasDispatchedWorker && !runs.some(run => run.sourceSessionId === mission.sessionId
        && run.triggeredByAccountId === mission.accountId && run.status === 'running')) return pacing;
    // Keep the mission runnable so normal report delivery can wake the chat immediately.
    const delayMs = Math.max(pacing.delayMs, 10 * 60_000);
    return { ...pacing, decision: 'delay', awaitingDelegates: true, delayMs,
        nextEligibleAt: nowMs + delayMs, reason: '等待当前会话的执行节点或专员回报' };
}

function randInRange(min: number, max: number, rng: () => number): number {
    if (max <= min) return min;
    return min + Math.floor(rng() * (max - min + 1));
}

export function isDaytimeInTimeZone(nowMs: number, timeZone?: string): boolean {
    const resolvedTz = timeZone?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    try {
        const fmt = new Intl.DateTimeFormat('en-US', {
            hour: 'numeric',
            hour12: false,
            timeZone: resolvedTz,
        });
        const hour = Number(fmt.format(new Date(nowMs)));
        if (!Number.isFinite(hour)) return true;
        return hour >= 9 && hour < 21;
    } catch {
        const hour = new Date(nowMs).getUTCHours();
        return hour >= 9 && hour < 21;
    }
}

/**
 * Computes the effective quota reserve floor for a mission:
 * - On shared compute pools during daytime hours (09:00-21:00), raises the floor by +10%
 *   (clamped at 60%) so interactive human sessions keep comfortable headroom.
 */
export function computeEffectiveReserveFloorPct(
    pacing: MissionPacingPolicy,
    isolationTier: MissionIsolationTier,
    nowMs = Date.now(),
    timeZone?: string,
): number {
    const base = Math.max(5, Math.min(80, Math.trunc(pacing.quotaReserveFloorPct)));
    if (isolationTier === 'shared_linux_bwrap' && isDaytimeInTimeZone(nowMs, timeZone)) {
        return Math.min(60, base + 10);
    }
    return base;
}

function nudgeAwayFromQuarterHour(candidateMs: number, rng: () => number): number {
    // Avoid landing within +/-45 seconds of a 15-minute clock boundary (:00/:15/:30/:45).
    const secIntoQuarter = Math.floor(candidateMs / 1000) % 900;
    if (secIntoQuarter >= 855) {
        const pushPastBoundary = (900 - secIntoQuarter) + randInRange(65, 240, rng);
        return candidateMs + pushPastBoundary * 1000;
    }
    if (secIntoQuarter <= 45) {
        const pushPastBoundary = (45 - secIntoQuarter) + randInRange(45, 210, rng);
        return candidateMs + pushPastBoundary * 1000;
    }
    return candidateMs;
}

/**
 * Computes a non-clock-aligned resume timestamp (`2–8 min` default jitter) and nudges away
 * from exact `:00` / `:15` / `:30` / `:45` wall-clock marks so accounts never wake in bursts.
 */
export function computeNonClockAlignedResumeAt(
    baseMs: number,
    pacing: Pick<MissionPacingPolicy, 'resumeJitterMinMinutes' | 'resumeJitterMaxMinutes'>,
    rng: () => number = Math.random,
): number {
    const minSec = Math.max(60, Math.trunc(pacing.resumeJitterMinMinutes) * 60);
    const maxSec = Math.max(minSec, Math.trunc(pacing.resumeJitterMaxMinutes) * 60);
    const candidateMs = baseMs + randInRange(minSec, maxSec, rng) * 1000;
    return nudgeAwayFromQuarterHour(candidateMs, rng);
}

/**
 * Evaluates all-member anti-automation / upstream stewardship pacing before dispatching a turn:
 * 1. Enforces per-`subscriptionFingerprint` active Mission concurrency = 1 across the pool.
 * 2. Yields immediately when a live human interactive session is using the same subscription slot.
 * 3. Injects mandatory natural cooldown breaks after `cooldownAfterTurns` consecutive turns.
 * 4. Applies randomized human-like inter-turn pacing (`25–90s`, scaling up under pool load).
 * 5. Preserves sticky slot affinity (`stickySubscriptionFingerprint`) to avoid cross-egress hopping.
 */
export function evaluateMissionPacing(input: EvaluateMissionPacingInput): MissionPacingDecision {
    const nowMs = input.nowMs ?? Date.now();
    const rng = input.rng ?? Math.random;
    const pacing = input.mission.pacing;
    const effectiveTier = input.mission.hostAttestedIsolationTier ?? input.mission.isolationTier;
    const effectiveReserveFloorPct = computeEffectiveReserveFloorPct(pacing, effectiveTier, nowMs, input.timeZone);
    const slotFp = input.subscriptionFingerprint?.trim() || input.mission.stickySubscriptionFingerprint?.trim() || undefined;

    // 1. Per-subscriptionFingerprint concurrency cap = 1 across the entire compute pool
    if (slotFp && input.otherActiveMissions?.length) {
        const conflicting = input.otherActiveMissions.find(
            (m) => m.id !== input.mission.id
                && ACTIVE_SLOT_STATUSES.has(m.status)
                && m.stickySubscriptionFingerprint === slotFp,
        );
        if (conflicting) {
            const nextEligibleAt = computeNonClockAlignedResumeAt(nowMs, pacing, rng);
            return {
                decision: 'defer',
                delayMs: Math.max(30_000, nextEligibleAt - nowMs),
                nextEligibleAt,
                effectiveReserveFloorPct,
                ...(slotFp ? { stickySubscriptionFingerprint: slotFp } : {}),
                reason: '同上游订阅槽位已有其他活跃自主任务，为避免并发自动化特征已顺延错峰排队',
            };
        }
    }

    // 2. Interactive human session priority yield
    if (pacing.yieldToHumanSessions !== false && (input.activeHumanSessionsOnSlot ?? 0) > 0) {
        const nextEligibleAt = computeNonClockAlignedResumeAt(nowMs, pacing, rng);
        return {
            decision: 'yield',
            delayMs: Math.max(60_000, nextEligibleAt - nowMs),
            nextEligibleAt,
            pauseReason: 'human_session_priority_yield',
            effectiveReserveFloorPct,
            ...(slotFp ? { stickySubscriptionFingerprint: slotFp } : {}),
            reason: '检测到同订阅槽位存在人工交互会话，自主任务已主动让路暂停',
        };
    }

    // 3. Mandatory natural cooldown break after N consecutive turns
    const consecutiveTurns = Math.max(0, Math.trunc(input.consecutiveTurns ?? 0));
    if (consecutiveTurns > 0 && consecutiveTurns >= pacing.cooldownAfterTurns) {
        const coolSec = randInRange(pacing.cooldownMinSec, Math.max(pacing.cooldownMinSec, pacing.cooldownMaxSec), rng);
        const nextEligibleAt = nudgeAwayFromQuarterHour(nowMs + coolSec * 1000, rng);
        const delayMs = Math.max(coolSec * 1000, nextEligibleAt - nowMs);
        return {
            decision: 'cooldown',
            delayMs,
            nextEligibleAt,
            pauseReason: 'natural_cooldown',
            effectiveReserveFloorPct,
            ...(slotFp ? { stickySubscriptionFingerprint: slotFp } : {}),
            reason: `连续自主推进 ${consecutiveTurns} 轮，进入自然冷却 ${Math.round(delayMs / 60_000)} 分钟`,
        };
    }

    // 4. Randomized human-like inter-turn pacing scaling smoothly with pool load and daytime hours
    const loadRatio = Math.max(0, Math.min(1, Number.isFinite(input.poolLoadRatio) ? (input.poolLoadRatio ?? 0) : 0));
    const daytimeScale = effectiveTier === 'shared_linux_bwrap' && isDaytimeInTimeZone(nowMs, input.timeZone) ? 1.25 : 1;
    const minSec = Math.max(5, Math.trunc(pacing.minTurnDelaySec));
    const maxSec = Math.max(minSec, Math.trunc(pacing.maxTurnDelaySec));
    const scaledMin = Math.round(minSec * (1 + loadRatio * 0.5) * daytimeScale);
    const scaledMax = Math.max(scaledMin, Math.round(maxSec * (1 + loadRatio * 0.6) * daytimeScale));
    const delaySec = consecutiveTurns === 0 ? 0 : randInRange(scaledMin, scaledMax, rng);
    const delayMs = delaySec * 1000;

    return {
        decision: delayMs > 0 ? 'delay' : 'proceed',
        delayMs,
        nextEligibleAt: nowMs + delayMs,
        effectiveReserveFloorPct,
        ...(slotFp ? { stickySubscriptionFingerprint: slotFp } : {}),
        reason: delayMs > 0
            ? `拟人节拍平滑间隔 ${delaySec} 秒`
            : '允许立即进入下一轮推进',
    };
}
