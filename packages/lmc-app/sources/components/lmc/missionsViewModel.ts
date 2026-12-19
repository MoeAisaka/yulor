/**
 * Pure view logic for autonomous missions. No React and no translation calls, so
 * every rule the dashboard and the goal bar rely on can be unit tested.
 */
import type {
    AutopilotMission,
    MissionAutonomyLevel,
    MissionBudget,
    MissionEngine,
    MissionPauseReason,
    MissionStatus,
    PendingApproval,
} from 'lmc-wire';
import type { CreateMissionDraftBody, MissionBudgetPatch } from '@/sync/apiMissions';
import type { UiTone } from '@/components/ui/tokens';

export const MISSION_STATUS_KEYS = {
    draft: 'lmc.missions.statusDraft',
    running: 'lmc.missions.statusRunning',
    awaiting_approval: 'lmc.missions.statusAwaitingApproval',
    waiting_quota: 'lmc.missions.statusWaitingQuota',
    waiting_schedule: 'lmc.missions.statusWaitingSchedule',
    paused: 'lmc.missions.statusPaused',
    blocked: 'lmc.missions.statusBlocked',
    completed: 'lmc.missions.statusCompleted',
    cancelled: 'lmc.missions.statusCancelled',
} as const satisfies Record<MissionStatus, string>;

export const MISSION_PAUSE_REASON_KEYS = {
    user_paused: 'lmc.missions.reasonUserPaused',
    user_takeover: 'lmc.missions.reasonUserTakeover',
    approval_rejected: 'lmc.missions.reasonApprovalRejected',
    approval_expired: 'lmc.missions.reasonApprovalExpired',
    awaiting_host_reconnect: 'lmc.missions.reasonAwaitingHost',
    unknown_remote_outcome: 'lmc.missions.reasonUnknownOutcome',
    human_session_priority_yield: 'lmc.missions.reasonHumanPriority',
    natural_cooldown: 'lmc.missions.reasonCooldown',
    quota_reserve_floor: 'lmc.missions.reasonQuotaFloor',
    host_offline: 'lmc.missions.reasonHostOffline',
} as const satisfies Record<MissionPauseReason, string>;

export const MISSION_AUTONOMY_KEYS = {
    conservative: 'lmc.missions.autonomyConservative',
    balanced: 'lmc.missions.autonomyBalanced',
    high_autonomy: 'lmc.missions.autonomyHigh',
} as const satisfies Record<MissionAutonomyLevel, string>;

export const MISSION_ENGINE_LABELS: Record<MissionEngine, string> = {
    claude: 'Claude',
    codex: 'Codex',
    agy: 'Antigravity',
};

export function missionStatusTone(status: MissionStatus): UiTone {
    switch (status) {
        case 'running': return 'accent';
        case 'completed': return 'success';
        case 'awaiting_approval':
        case 'waiting_quota':
        case 'paused': return 'warning';
        case 'blocked': return 'danger';
        default: return 'neutral';
    }
}

export function isTerminalMission(mission: Pick<AutopilotMission, 'status'>): boolean {
    return mission.status === 'completed' || mission.status === 'cancelled';
}

export function pendingRedGate(mission: Pick<AutopilotMission, 'status' | 'pendingApproval'> | null | undefined): PendingApproval | null {
    const pending = mission?.pendingApproval;
    return mission?.status === 'awaiting_approval' && pending?.grantState === 'pending' ? pending : null;
}

export interface MissionControls {
    canStart: boolean;
    canPause: boolean;
    canTakeover: boolean;
    canResume: boolean;
    canCancel: boolean;
    canEditBudget: boolean;
    /** The last controlled action may or may not have reached the remote; resume needs a human check. */
    needsOutcomeAck: boolean;
}

export function missionControls(mission: AutopilotMission): MissionControls {
    const terminal = isTerminalMission(mission);
    const active = mission.status === 'running'
        || mission.status === 'awaiting_approval'
        || mission.status === 'waiting_quota'
        || mission.status === 'waiting_schedule';
    const canResume = mission.status === 'paused' || mission.status === 'blocked';
    return {
        canStart: mission.status === 'draft',
        canPause: active,
        canTakeover: active && Boolean(mission.sessionId),
        canResume,
        canCancel: !terminal,
        canEditBudget: !terminal,
        needsOutcomeAck: canResume && mission.pauseReason === 'unknown_remote_outcome',
    };
}

export function canSubmitResume(controls: MissionControls, acknowledged: boolean): boolean {
    return controls.canResume && (!controls.needsOutcomeAck || acknowledged);
}

/** Tier B is process-level isolation only; anything a host has not attested stays there. */
export function isProcessIsolationOnly(mission: Pick<AutopilotMission, 'isolationTier' | 'hostAttestedIsolationTier'>): boolean {
    return (mission.hostAttestedIsolationTier ?? mission.isolationTier) === 'tier_b_process_env';
}

export interface DisplayArg {
    key: string;
    value: string;
}

/** Arguments arrive already secret-scrubbed; this only makes them readable. */
export function formatDisplayArgs(args: Record<string, unknown> | undefined): DisplayArg[] {
    return Object.entries(args ?? {}).map(([key, value]) => ({
        key,
        value: typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? String(value),
    }));
}

export function formatTokenCount(value: number): string {
    const trim = (n: number) => String(Math.round(n * 10) / 10);
    if (value >= 1_000_000) return `${trim(value / 1_000_000)}M`;
    if (value >= 1_000) return `${trim(value / 1_000)}K`;
    return String(value);
}

export interface MissionProgress {
    turns: string;
    tokens: string;
    turnRatio: number;
    tokenRatio: number;
}

export function missionProgress(budget: MissionBudget): MissionProgress {
    const ratio = (used: number, max: number) => (max > 0 ? Math.min(1, Math.max(0, used / max)) : 0);
    return {
        turns: `${budget.usedTurns}/${budget.maxTurns}`,
        tokens: `${formatTokenCount(budget.usedTotalTokens)}/${formatTokenCount(budget.maxTotalTokens)}`,
        turnRatio: ratio(budget.usedTurns, budget.maxTurns),
        tokenRatio: ratio(budget.usedTotalTokens, budget.maxTotalTokens),
    };
}

const STATUS_ORDER: Record<MissionStatus, number> = {
    awaiting_approval: 0,
    blocked: 1,
    running: 2,
    paused: 3,
    waiting_quota: 4,
    waiting_schedule: 4,
    draft: 5,
    completed: 6,
    cancelled: 7,
};

/** What needs a person comes first, then the most recently changed. */
export function sortMissions(missions: readonly AutopilotMission[]): AutopilotMission[] {
    return [...missions].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.updatedAt - a.updatedAt);
}

export function countPendingApprovals(missions: readonly AutopilotMission[]): number {
    return missions.filter((mission) => pendingRedGate(mission)).length;
}

/** The mission the composer's goal bar speaks for: bound to this session and still open. */
export function selectSessionMission(missions: readonly AutopilotMission[], sessionId: string): AutopilotMission | null {
    return sortMissions(missions.filter((m) => m.sessionId === sessionId && !isTerminalMission(m) && m.status !== 'draft'))[0] ?? null;
}

export const MISSION_BUDGET_LIMITS = {
    maxTurns: { min: 1, max: 500, fallback: 40 },
    maxTotalTokens: { min: 10_000, max: 50_000_000, fallback: 2_000_000 },
    maxActiveWallMinutes: { min: 5, max: 1_440, fallback: 180 },
} as const;

export interface MissionBudgetForm {
    maxTurns: string;
    maxTotalTokens: string;
    maxActiveWallMinutes: string;
}

export function budgetForm(budget?: MissionBudget): MissionBudgetForm {
    return {
        maxTurns: String(budget?.maxTurns ?? MISSION_BUDGET_LIMITS.maxTurns.fallback),
        maxTotalTokens: String(budget?.maxTotalTokens ?? MISSION_BUDGET_LIMITS.maxTotalTokens.fallback),
        maxActiveWallMinutes: String(budget?.maxActiveWallMinutes ?? MISSION_BUDGET_LIMITS.maxActiveWallMinutes.fallback),
    };
}

/** `null` when any field is not a whole number inside the server's limits. */
export function parseBudgetForm(form: MissionBudgetForm): Required<MissionBudgetPatch> | null {
    const out = {} as Required<MissionBudgetPatch>;
    for (const key of Object.keys(MISSION_BUDGET_LIMITS) as (keyof typeof MISSION_BUDGET_LIMITS)[]) {
        const text = form[key].trim();
        const value = Number(text);
        const { min, max } = MISSION_BUDGET_LIMITS[key];
        if (!/^\d+$/.test(text) || value < min || value > max) return null;
        out[key] = value;
    }
    return out;
}

export interface MissionDraftForm extends MissionBudgetForm {
    title: string;
    goal: string;
    engine: MissionEngine;
    autonomyLevel: MissionAutonomyLevel;
    repoPath: string;
    branch: string;
    requireCrossModelReview: boolean;
}

export function emptyMissionDraft(): MissionDraftForm {
    return {
        ...budgetForm(),
        title: '',
        goal: '',
        engine: 'codex',
        autonomyLevel: 'balanced',
        repoPath: '',
        branch: '',
        requireCrossModelReview: false,
    };
}

export function toDraftBody(form: MissionDraftForm): CreateMissionDraftBody | null {
    const title = form.title.trim();
    const goal = form.goal.trim();
    const budget = parseBudgetForm(form);
    if (!title || title.length > 160 || !goal || goal.length > 4000 || !budget) return null;
    return {
        title,
        goal,
        engine: form.engine,
        autonomyLevel: form.autonomyLevel,
        budget,
        requireCrossModelReview: form.requireCrossModelReview,
        ...(form.repoPath.trim() ? { repoPath: form.repoPath.trim().slice(0, 512) } : {}),
        ...(form.branch.trim() ? { branch: form.branch.trim().slice(0, 128) } : {}),
    };
}

const ERROR_KEYS = {
    web_required: 'lmc.missions.errorWebOnly',
    mission_terminal: 'lmc.missions.errorTerminal',
    mission_not_found: 'lmc.missions.errorNotFound',
    approval_pending: 'lmc.missions.errorApprovalPending',
    approval_not_pending: 'lmc.missions.errorApprovalStale',
    approval_already_decided: 'lmc.missions.errorApprovalStale',
    approval_expired: 'lmc.missions.errorApprovalExpired',
    mission_concurrency_limit: 'lmc.missions.errorConcurrency',
    mission_not_resumable: 'lmc.missions.errorNotResumable',
    acknowledge_unknown_outcome_required: 'lmc.missions.errorAckRequired',
    unknown_remote_outcome: 'lmc.missions.errorAckRequired',
    isolation_tier_restricted: 'lmc.missions.errorIsolation',
    invalid_input: 'lmc.missions.errorInvalid',
} as const;

export function missionErrorKey(error: unknown): (typeof ERROR_KEYS)[keyof typeof ERROR_KEYS] | 'lmc.missions.errorGeneric' {
    const code = (error as { code?: unknown } | null)?.code;
    return typeof code === 'string' && Object.prototype.hasOwnProperty.call(ERROR_KEYS, code)
        ? ERROR_KEYS[code as keyof typeof ERROR_KEYS]
        : 'lmc.missions.errorGeneric';
}
