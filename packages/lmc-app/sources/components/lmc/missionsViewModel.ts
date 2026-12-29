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
    MissionWorkspaceMode,
    PendingApproval,
} from 'lmc-wire';
import type { CreateMissionDraftBody, MissionBudgetPatch } from '@/sync/apiMissions';
import type { UiTone } from '@/components/ui/tokens';
import { isHiddenSpecialistSession } from '@/utils/lmc/specialistSessionVisibility';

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

/**
 * The mission a chat speaks for: bound to it and still open. That includes a draft, which is how a
 * proposal from the agent shows up; anything already under way comes before a draft.
 */
export function selectSessionMission(missions: readonly AutopilotMission[], sessionId: string): AutopilotMission | null {
    return sortMissions(missions.filter((m) => m.sessionId === sessionId && !isTerminalMission(m)))[0] ?? null;
}

export const DEFAULT_AUTOPILOT_BUDGET = {
    maxTurns: 200,
    maxTotalTokens: 20_000_000,
    maxActiveWallMinutes: 720,
} as const;

export const MISSION_BUDGET_LIMITS = {
    maxTurns: { min: 1, max: 500, fallback: DEFAULT_AUTOPILOT_BUDGET.maxTurns },
    maxTotalTokens: { min: 10_000, max: 50_000_000, fallback: DEFAULT_AUTOPILOT_BUDGET.maxTotalTokens },
    maxActiveWallMinutes: { min: 5, max: 1_440, fallback: DEFAULT_AUTOPILOT_BUDGET.maxActiveWallMinutes },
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

export const MAX_GOAL_LENGTH = 4000;

/** The hub chat a mission mounts on, with what the mission inherits from it. */
export interface MissionHubTarget {
    sessionId: string;
    engine: MissionEngine;
    machineId?: string | null;
    model?: string | null;
    path?: string | null;
}

export interface MissionDraftForm extends MissionBudgetForm {
    /** `current_session` mounts on `hub`; `isolated_worktree` uses the manual engine, repo and branch. */
    workspaceMode: MissionWorkspaceMode;
    hub: MissionHubTarget | null;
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
        workspaceMode: 'isolated_worktree',
        hub: null,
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
    const goal = form.goal.trim();
    const title = form.title.trim() || (goal ? missionTitleFromGoal(goal) : '');
    const budget = parseBudgetForm(form);
    if (!title || title.length > 160 || !goal || goal.length > MAX_GOAL_LENGTH || !budget) return null;
    if (form.workspaceMode === 'current_session') {
        const hub = form.hub;
        if (!hub?.sessionId) return null;
        // A path cut short would name another folder, so an overlong one is left out.
        const path = hub.path && hub.path.length <= 512 ? hub.path : undefined;
        return {
            title,
            goal,
            workspaceMode: 'current_session',
            sessionId: hub.sessionId,
            engine: hub.engine,
            autonomyLevel: form.autonomyLevel,
            budget,
            requireCrossModelReview: form.requireCrossModelReview,
            ...(hub.machineId ? { machineId: hub.machineId } : {}),
            ...(hub.model && hub.model !== 'default' ? { model: hub.model } : {}),
            ...(path ? { repoPath: path, worktreePath: path } : {}),
        };
    }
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

export const IN_CHAT_BUDGETS = {
    short: { maxTurns: 15, maxActiveWallMinutes: 60 },
    standard: { maxTurns: 30, maxActiveWallMinutes: 120 },
    overnight: { maxTurns: 60, maxActiveWallMinutes: 360 },
} as const;

export type InChatBudget = keyof typeof IN_CHAT_BUDGETS;
/** The most an in-chat mission can ask for; `high_autonomy` needs an attested host. */
export type InChatAutonomy = Exclude<MissionAutonomyLevel, 'high_autonomy'>;

export interface InChatLaunch {
    goal: string;
    autonomyLevel?: InChatAutonomy;
    budget?: InChatBudget;
}

/** What a mission needs to know about the chat it runs in. */
export interface InChatSession {
    sessionId: string;
    flavor?: string | null;
    machineId?: string | null;
    path?: string | null;
    model?: string | null;
}

/** `null` when the text is not the command; `goal` is empty for a bare `/autopilot`. */
export function parseAutopilotCommand(text: string): { goal: string } | null {
    const match = /^\/autopilot(?:\s+([\s\S]*))?$/i.exec(text.trim());
    return match ? { goal: (match[1] ?? '').trim() } : null;
}

const TITLE_LENGTH = 80;

export function missionTitleFromGoal(goal: string): string {
    const line = Array.from(goal.trim().split(/\r?\n/, 1)[0].trim());
    return line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH - 1).join('').trimEnd()}…` : line.join('');
}

/** The mission engine behind a session's agent flavor; anything unknown runs as Codex. */
export function missionEngineFromFlavor(flavor: string | null | undefined): MissionEngine {
    const name = (flavor ?? '').toLowerCase();
    if (name === 'agy' || name === 'antigravity' || name === 'gemini') return 'agy';
    return name === 'claude' ? 'claude' : 'codex';
}

/** The parts of a session the hub picker reads. */
export interface HubSessionLike {
    id: string;
    active?: boolean;
    updatedAt?: number;
    modelMode?: string | null;
    metadata?: {
        modelMode?: string | null;
        flavor?: string | null;
        machineId?: string | null;
        path?: string | null;
        isSideChat?: boolean;
        orchestration?: { role?: string } | null;
        dingtalkBot?: { mode?: string } | null;
        specialist?: { specialistId?: string; runId?: string } | null;
    } | null;
}

export interface HubSessionChoice<S extends HubSessionLike> {
    session: S;
    engine: MissionEngine;
    /** Already hosts an open mission; the server would answer 409. */
    busy: boolean;
}

/**
 * Sessions a mission may mount on: no worker children, side chats, group-bot chats, or background specialist runs.
 * Active ones come first, then the most recently updated; busy ones stay listed but marked.
 */
export function selectEligibleHubSessions<S extends HubSessionLike>(sessions: readonly S[], missions: readonly Pick<AutopilotMission, 'sessionId' | 'status'>[]): HubSessionChoice<S>[] {
    const busy = new Set(missions.filter((mission) => mission.sessionId && !isTerminalMission(mission)).map((mission) => mission.sessionId));
    return sessions
        .filter((session) => session.metadata?.orchestration?.role !== 'worker' && !session.metadata?.isSideChat && session.metadata?.dingtalkBot?.mode !== 'group' && !isHiddenSpecialistSession(session))
        .map((session) => ({ session, engine: missionEngineFromFlavor(session.metadata?.flavor), busy: busy.has(session.id) }))
        .sort((a, b) => Number(Boolean(b.session.active)) - Number(Boolean(a.session.active)) || (b.session.updatedAt ?? 0) - (a.session.updatedAt ?? 0));
}

/** What a mission inherits from the hub session it mounts on. */
export function hubTargetOf(choice: HubSessionChoice<HubSessionLike>): MissionHubTarget {
    const meta = choice.session.metadata;
    return { sessionId: choice.session.id, engine: choice.engine, machineId: meta?.machineId ?? null, model: choice.session.modelMode ?? meta?.modelMode ?? null, path: meta?.path ?? null };
}

/** `null` when the goal is empty or longer than the server takes. */
export function toInChatDraftBody(launch: InChatLaunch, session: InChatSession): CreateMissionDraftBody | null {
    const goal = launch.goal.trim();
    if (!goal || goal.length > MAX_GOAL_LENGTH) return null;
    // A path cut short would name another folder, so an overlong one is left out.
    const path = session.path && session.path.length <= 512 ? session.path : undefined;
    return {
        title: missionTitleFromGoal(goal),
        goal,
        workspaceMode: 'current_session',
        sessionId: session.sessionId,
        engine: missionEngineFromFlavor(session.flavor),
        autonomyLevel: launch.autonomyLevel ?? 'balanced',
        budget: launch.budget ? { ...IN_CHAT_BUDGETS[launch.budget] } : { ...DEFAULT_AUTOPILOT_BUDGET },
        ...(session.machineId ? { machineId: session.machineId } : {}),
        ...(session.model && session.model !== 'default' ? { model: session.model } : {}),
        ...(path ? { repoPath: path, worktreePath: path } : {}),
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
    session_already_has_mission: 'lmc.missions.errorSessionBusy',
    worker_session_not_supported: 'lmc.missions.errorWorkerSession',
    isolation_tier_restricted: 'lmc.missions.errorIsolation',
    invalid_input: 'lmc.missions.errorInvalid',
} as const;

export function missionErrorKey(error: unknown): (typeof ERROR_KEYS)[keyof typeof ERROR_KEYS] | 'lmc.missions.errorGeneric' {
    const code = (error as { code?: unknown } | null)?.code;
    return typeof code === 'string' && Object.prototype.hasOwnProperty.call(ERROR_KEYS, code)
        ? ERROR_KEYS[code as keyof typeof ERROR_KEYS]
        : 'lmc.missions.errorGeneric';
}

export type MissionErrorKey = ReturnType<typeof missionErrorKey>;
