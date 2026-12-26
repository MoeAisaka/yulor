/**
 * Client for the `/v1/lmc/missions*` control plane. Only the human-facing routes
 * live here: lease, grant and checkpoint endpoints belong to the host daemon.
 */
import type {
    AgentPersonaIcon,
    AutopilotMission,
    MissionAutonomyLevel,
    MissionBudget,
    MissionEngine,
    MissionHookCoverageEntry,
    MissionHookRule,
    MissionMorningBrief,
    MissionPacingPolicy,
    MissionScheduleConfig,
    MissionWorkspaceMode,
} from 'lmc-wire';
import { accountRequest } from './apiAccounts';

export interface CreateMissionDraftBody {
    title: string;
    goal: string;
    autonomyLevel?: MissionAutonomyLevel;
    engine?: MissionEngine;
    /** `current_session` works inside the bound chat; the server's default is a separate worktree. */
    workspaceMode?: MissionWorkspaceMode;
    /** Required with `current_session`. A chat carries at most one open mission. */
    sessionId?: string;
    model?: string;
    machineId?: string;
    projectKey?: string;
    repoPath?: string;
    worktreePath?: string;
    branch?: string;
    budget?: Partial<Pick<MissionBudget, 'maxTurns' | 'maxTotalTokens' | 'maxActiveWallMinutes'>>;
    pacing?: Partial<MissionPacingPolicy>;
    schedule?: Partial<MissionScheduleConfig>;
    requireCrossModelReview?: boolean;
    agentName?: string;
    agentRole?: string;
    agentIcon?: AgentPersonaIcon;
}

export type MissionBudgetPatch = Partial<Pick<MissionBudget, 'maxTurns' | 'maxTotalTokens' | 'maxActiveWallMinutes'>>;

export interface MissionGatePolicyPatch {
    autonomyLevel?: MissionAutonomyLevel;
    requireCrossModelReview?: boolean;
    pacing?: Partial<MissionPacingPolicy>;
}

/** `null` or an empty text takes a field off again; one that is left out stays as it is. */
export interface MissionPersonaPatch {
    agentName?: string | null;
    agentRole?: string | null;
    agentIcon?: AgentPersonaIcon | null;
}

type MissionEnvelope = { ok: true; mission: AutopilotMission };

const BASE = '/v1/lmc/missions';
const missionPath = (id: string, action?: string) => `${BASE}/${encodeURIComponent(id)}${action ? `/${action}` : ''}`;

async function missionAction(id: string, action: string, body?: unknown, method = 'POST'): Promise<AutopilotMission> {
    const result = await accountRequest<MissionEnvelope>(missionPath(id, action), {
        method,
        // Fastify rejects an empty body sent as JSON, so body-less actions send `{}`.
        body: JSON.stringify(body ?? {}),
    });
    return result.mission;
}

export async function listMissions(): Promise<AutopilotMission[]> {
    const result = await accountRequest<{ ok: true; missions: AutopilotMission[] }>(BASE);
    return result.missions;
}

export async function getMission(id: string): Promise<AutopilotMission> {
    const result = await accountRequest<MissionEnvelope>(missionPath(id));
    return result.mission;
}

/** The open mission bound to a chat, drafts included, or null. */
export async function getSessionMission(sessionId: string): Promise<AutopilotMission | null> {
    const result = await accountRequest<{ ok: true; mission: AutopilotMission | null }>(`${BASE}/by-session/${encodeURIComponent(sessionId)}`);
    return result.mission;
}

export async function createMissionDraft(body: CreateMissionDraftBody): Promise<AutopilotMission> {
    const result = await accountRequest<MissionEnvelope>(BASE, {
        method: 'POST',
        body: JSON.stringify({ ...body, createdByChannel: 'web' }),
    });
    return result.mission;
}

export const startMission = (id: string) => missionAction(id, 'start');

export const approveMission = (id: string, approvalId: string, note?: string) =>
    missionAction(id, 'approve', { approvalId, ...(note?.trim() ? { note: note.trim().slice(0, 500) } : {}) });

export const rejectMission = (id: string, approvalId: string, note?: string) =>
    missionAction(id, 'reject', { approvalId, ...(note?.trim() ? { note: note.trim().slice(0, 500) } : {}) });

export const pauseMission = (id: string, reason: 'user_paused' | 'user_takeover' = 'user_paused') =>
    missionAction(id, 'pause', { reason });

export const resumeMission = (id: string, options: { note?: string; acknowledgeUnknownOutcome?: boolean } = {}) =>
    missionAction(id, 'resume', options);

export const updateMissionBudget = (id: string, patch: MissionBudgetPatch) =>
    missionAction(id, 'budget', patch, 'PATCH');

export const updateMissionGatePolicy = (id: string, patch: MissionGatePolicyPatch) =>
    missionAction(id, 'gate-policy', patch, 'PATCH');

/** The electronic-employee name tag. Like every other control, the server takes it from the web only. */
export const updateMissionPersona = (id: string, patch: MissionPersonaPatch) =>
    missionAction(id, 'persona', patch, 'PATCH');

export const cancelMission = (id: string) => missionAction(id, 'cancel');

/** The returned secret is shown once by the server; callers must never persist or log it. */
export async function rotateMissionWebhookSecret(id: string): Promise<{ mission: AutopilotMission; webhookSecret: string }> {
    const result = await accountRequest<MissionEnvelope & { webhookSecret: string }>(missionPath(id, 'webhook-secret'), {
        method: 'POST',
        body: '{}',
    });
    return { mission: result.mission, webhookSecret: result.webhookSecret };
}

export async function getMissionMorningBrief(windowHours = 24): Promise<MissionMorningBrief> {
    const result = await accountRequest<{ ok: true; brief: MissionMorningBrief }>(
        `${BASE}/morning-brief?windowHours=${encodeURIComponent(String(windowHours))}`,
    );
    return result.brief;
}

export interface MissionHooksResponse {
    ok: true;
    hooks: MissionHookRule[];
    updatedAt?: number;
    updatedBy?: string;
    coverageMatrix: MissionHookCoverageEntry[];
}

export const getMissionHooks = () => accountRequest<MissionHooksResponse>(`${BASE}/hooks`);

export const getMissionHookCoverage = () =>
    accountRequest<{ ok: true; coverageMatrix: MissionHookCoverageEntry[] }>(`${BASE}/hooks/coverage`);

/** Full admins only; replaces the whole managed rule set. */
export const replaceMissionHooks = (hooks: MissionHookRule[]) =>
    accountRequest<MissionHooksResponse>(`${BASE}/hooks`, { method: 'PUT', body: JSON.stringify({ hooks }) });
