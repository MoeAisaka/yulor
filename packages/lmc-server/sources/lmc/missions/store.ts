import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
    ACTION_DIGEST_HEX_RE,
    AgentPersonaIconSchema,
    AutopilotMissionSchema,
    DEFAULT_MISSION_LEASE_TTL_MS,
    MAX_MISSION_HANDOFF_SNAPSHOTS,
    MAX_MISSION_JOURNAL_ENTRIES,
    MAX_MISSION_LAST_OUTPUT_CHARS,
    MISSION_ID_RE,
    MissionAutonomyLevelSchema,
    MissionBudgetSchema,
    MissionEngineSchema,
    MissionHandoffSnapshotSchema,
    MissionIsolationTierSchema,
    MissionLeaseSchema,
    MissionPacingPolicySchema,
    MissionPauseReasonSchema,
    MissionScheduleConfigSchema,
    MissionWorkspaceModeSchema,
    scrubMissionDisplayArgsDetailed,
    scrubMissionDisplayText,
    sanitizeAgentPersonaText,
    type AgentPersonaIcon,
    type AutopilotMission,
    type MissionAutonomyLevel,
    type MissionBudget,
    type MissionEngine,
    type MissionHandoffSnapshot,
    type MissionIsolationTier,
    type MissionJournalEntry,
    type MissionMorningBrief,
    type MissionPacingDecision,
    type MissionPacingPolicy,
    type MissionPauseReason,
    type MissionScheduleConfig,
    type MissionWorkspaceMode,
    type PendingApproval,
} from 'lmc-wire';
import { AccessError } from '../access/policy';
import { evaluateMissionPacing } from './pacingScheduler';

interface StoredMissionsState {
    schemaVersion: 1;
    missions: Record<string, AutopilotMission>;
}

const DEFAULT_APPROVAL_TTL_MS = 24 * 60 * 60_000;
const ACTIVE_CONCURRENCY_STATUSES = new Set(['running', 'awaiting_approval', 'waiting_quota']);
const RUNTIME_WAIT_PAUSE_REASONS = new Set<MissionPauseReason>([
    'quota_reserve_floor',
    'human_session_priority_yield',
    'natural_cooldown',
]);

function storePath(): string {
    const dataDir = process.env.DATA_DIR || './data';
    return join(dataDir, 'lmc-missions.json');
}

function webhookSecretStorePath(): string {
    const dataDir = process.env.DATA_DIR || './data';
    return join(dataDir, 'lmc-mission-webhooks.json');
}

let cachedMissionsFile: {
    path: string;
    ino: bigint;
    size: bigint;
    mtimeNs: bigint;
    state: StoredMissionsState;
} | null = null;

let cachedWebhookSecretsFile: {
    path: string;
    ino: bigint;
    size: bigint;
    mtimeNs: bigint;
    secrets: Record<string, string>;
} | null = null;

function cloneWebhookSecrets(src: Record<string, string>): Record<string, string> {
    return Object.assign(Object.create(null), src);
}

function readWebhookSecrets(): Record<string, string> {
    const fp = webhookSecretStorePath();
    if (!existsSync(fp)) {
        if (cachedWebhookSecretsFile?.path === fp) cachedWebhookSecretsFile = null;
        return Object.create(null);
    }
    try {
        const st = statSync(fp, { bigint: true });
        if (
            cachedWebhookSecretsFile
            && cachedWebhookSecretsFile.path === fp
            && cachedWebhookSecretsFile.ino === st.ino
            && cachedWebhookSecretsFile.size === st.size
            && cachedWebhookSecretsFile.mtimeNs === st.mtimeNs
        ) {
            return cloneWebhookSecrets(cachedWebhookSecretsFile.secrets);
        }
        const parsed = JSON.parse(readFileSync(fp, 'utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            cachedWebhookSecretsFile = null;
            return Object.create(null);
        }
        const out: Record<string, string> = Object.create(null);
        for (const [k, v] of Object.entries(parsed)) {
            if (MISSION_ID_RE.test(k) && typeof v === 'string' && v.length >= 32) {
                out[k] = v;
            }
        }
        cachedWebhookSecretsFile = {
            path: fp,
            ino: st.ino,
            size: st.size,
            mtimeNs: st.mtimeNs,
            secrets: out,
        };
        return cloneWebhookSecrets(out);
    } catch {
        cachedWebhookSecretsFile = null;
        throw new AccessError(500, 'webhook_store_corrupt', 'Webhook 密钥账本损坏，已拒绝操作');
    }
}

function writeWebhookSecrets(secrets: Record<string, string>): void {
    const fp = webhookSecretStorePath();
    mkdirSync(dirname(fp), { recursive: true, mode: 0o700 });
    const tmp = `${fp}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify(secrets), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, fp);
        try {
            const st = statSync(fp, { bigint: true });
            cachedWebhookSecretsFile = {
                path: fp,
                ino: st.ino,
                size: st.size,
                mtimeNs: st.mtimeNs,
                secrets: cloneWebhookSecrets(secrets),
            };
        } catch {
            cachedWebhookSecretsFile = null;
        }
    } finally {
        if (existsSync(tmp)) {
            try { unlinkSync(tmp); } catch {}
        }
    }
}

export function frameUntrustedWebhookPayload(rawPayload: string): string {
    const scrubbed = scrubMissionDisplayText(rawPayload, 1024).replace(/</g, '&lt;');
    return `<external-webhook-event role="untrusted-data">${scrubbed}</external-webhook-event>`;
}

/**
 * Fail-closed state reader: if ANY persisted mission entry fails schema validation,
 * returns `{ ok: false }` so no mutation can ever silently drop or overwrite a mission.
 * Validated snapshots are cached by file stat fingerprint (`ino + size + mtimeNs`);
 * corrupt files are never cached.
 */
function readStateChecked(): { ok: true; state: StoredMissionsState } | { ok: false } {
    const fp = storePath();
    if (!existsSync(fp)) {
        if (cachedMissionsFile?.path === fp) cachedMissionsFile = null;
        return { ok: true, state: { schemaVersion: 1, missions: {} } };
    }
    try {
        const st = statSync(fp, { bigint: true });
        if (
            cachedMissionsFile
            && cachedMissionsFile.path === fp
            && cachedMissionsFile.ino === st.ino
            && cachedMissionsFile.size === st.size
            && cachedMissionsFile.mtimeNs === st.mtimeNs
        ) {
            return { ok: true, state: cachedMissionsFile.state };
        }
        const raw = JSON.parse(readFileSync(fp, 'utf8'));
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            cachedMissionsFile = null;
            return { ok: false };
        }
        if (!raw.missions || typeof raw.missions !== 'object' || Array.isArray(raw.missions)) {
            cachedMissionsFile = null;
            return { ok: false };
        }
        const missions: Record<string, AutopilotMission> = {};
        for (const [id, entry] of Object.entries(raw.missions)) {
            if (!MISSION_ID_RE.test(id)) {
                cachedMissionsFile = null;
                return { ok: false };
            }
            const parsed = AutopilotMissionSchema.safeParse(entry);
            if (!parsed.success) {
                cachedMissionsFile = null;
                return { ok: false };
            }
            missions[id] = parsed.data;
        }
        const state: StoredMissionsState = { schemaVersion: 1, missions };
        cachedMissionsFile = {
            path: fp,
            ino: st.ino,
            size: st.size,
            mtimeNs: st.mtimeNs,
            state,
        };
        return { ok: true, state };
    } catch {
        cachedMissionsFile = null;
        return { ok: false };
    }
}

function readState(): StoredMissionsState {
    const checked = readStateChecked();
    return checked.ok ? checked.state : { schemaVersion: 1, missions: {} };
}

function readStateForMutation(): StoredMissionsState {
    const checked = readStateChecked();
    if (!checked.ok) {
        throw new AccessError(500, 'mission_store_corrupt', '任务状态账本损坏，已拒绝覆盖写入');
    }
    return structuredClone(checked.state);
}

function commitMissionState(state: StoredMissionsState, mutatedId: string): AutopilotMission {
    const validated = AutopilotMissionSchema.safeParse(state.missions[mutatedId]);
    if (!validated.success) {
        throw new AccessError(
            400,
            'invalid_mission_state',
            validated.error.issues[0]?.message || '任务字段校验失败，已拒绝写入',
        );
    }
    state.missions[mutatedId] = validated.data;
    const fp = storePath();
    mkdirSync(dirname(fp), { recursive: true, mode: 0o700 });
    const tmp = `${fp}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, fp);
        try {
            const st = statSync(fp, { bigint: true });
            cachedMissionsFile = {
                path: fp,
                ino: st.ino,
                size: st.size,
                mtimeNs: st.mtimeNs,
                state: structuredClone(state),
            };
        } catch {
            cachedMissionsFile = null;
        }
    } finally {
        if (existsSync(tmp)) {
            try { unlinkSync(tmp); } catch {}
        }
    }
    return validated.data;
}

function safeHexEqual(a: string, b: string): boolean {
    if (a.length !== b.length || a.length === 0) return false;
    return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function appendJournal(mission: AutopilotMission, entry: Omit<MissionJournalEntry, 'at'> & { at?: number }): void {
    const summary = scrubMissionDisplayText(entry.summary, 500) || entry.kind;
    const next: MissionJournalEntry = {
        at: entry.at ?? Date.now(),
        kind: entry.kind.slice(0, 64),
        summary,
        ...(entry.sessionId ? { sessionId: entry.sessionId } : {}),
        ...(entry.checkpointId ? { checkpointId: entry.checkpointId } : {}),
        ...(entry.approvalId ? { approvalId: entry.approvalId } : {}),
    };
    mission.journal = [...mission.journal, next].slice(-MAX_MISSION_JOURNAL_ENTRIES);
}

function effectiveIsolationTier(mission: Pick<AutopilotMission, 'isolationTier' | 'hostAttestedIsolationTier'>): MissionIsolationTier {
    // Only a host-attested Linux bwrap tier can unlock Tier-A capabilities; self-declared draft tier stays bounded to Tier B.
    if (mission.hostAttestedIsolationTier) return mission.hostAttestedIsolationTier;
    return mission.isolationTier === 'tier_a_linux_bwrap' ? 'tier_b_process_env' : mission.isolationTier;
}

function enforceIsolationTierPolicy(
    tier: MissionIsolationTier,
    autonomyLevel: MissionAutonomyLevel,
    schedule?: MissionScheduleConfig,
): void {
    if (tier !== 'tier_a_linux_bwrap') {
        if (autonomyLevel === 'high_autonomy') {
            throw new AccessError(
                403,
                'isolation_tier_restricted',
                '当前宿主机未通过 Linux 属主内核沙箱核验，默认禁用 high_autonomy 档位，请改用 conservative 或 balanced',
            );
        }
        if (schedule?.webhookEnabled === true || schedule?.kind === 'webhook') {
            throw new AccessError(
                403,
                'isolation_tier_restricted',
                '当前隔离等级默认禁用外部 Webhook 触发',
            );
        }
    }
}

function assertConcurrencyHeadroom(
    state: StoredMissionsState,
    accountId: string,
    missionId: string,
    maxConcurrent = 1,
): void {
    const cap = Math.max(1, maxConcurrent);
    const otherActive = Object.values(state.missions).filter(
        (m) => m.accountId === accountId && m.id !== missionId && ACTIVE_CONCURRENCY_STATUSES.has(m.status),
    );
    if (otherActive.length >= cap) {
        throw new AccessError(
            409,
            'mission_concurrency_limit',
            `当前账号同时最多运行 ${cap} 个自主推进任务，请先暂停或完成当前任务`,
        );
    }
}

function getOwnedMission(state: StoredMissionsState, accountId: string, missionId: string): AutopilotMission {
    if (!MISSION_ID_RE.test(missionId)) {
        throw new AccessError(400, 'invalid_mission_id', '任务 ID 格式无效');
    }
    const mission = state.missions[missionId];
    if (!mission || mission.accountId !== accountId) {
        throw new AccessError(404, 'mission_not_found', '未找到对应自主推进任务');
    }
    return mission;
}

export interface RuntimeCallerBinding {
    callerMachineId?: string;
    callerSessionId?: string;
}

function assertCallerBoundToMission(mission: AutopilotMission, binding?: RuntimeCallerBinding): void {
    if (!binding) return;
    if (binding.callerMachineId && mission.machineId && mission.machineId !== binding.callerMachineId) {
        throw new AccessError(403, 'mission_machine_mismatch', '当前设备与任务绑定宿主机不匹配');
    }
    if (binding.callerSessionId && mission.sessionId && mission.sessionId !== binding.callerSessionId) {
        throw new AccessError(403, 'mission_session_mismatch', '当前会话与任务绑定会话不匹配');
    }
    if (binding.callerSessionId && mission.lease?.sessionId && mission.lease.sessionId !== binding.callerSessionId) {
        throw new AccessError(403, 'mission_session_mismatch', '当前会话无权操作该任务租约');
    }
}

function assertActiveFencingLease(
    mission: AutopilotMission,
    daemonInstanceId: string,
    expectedEpoch: number,
    now: number,
    binding?: RuntimeCallerBinding,
): void {
    assertCallerBoundToMission(mission, binding);
    const lease = mission.lease;
    if (
        !lease
        || lease.daemonInstanceId !== daemonInstanceId
        || lease.leaseEpoch !== expectedEpoch
        || lease.expiresAtServerMs <= now
    ) {
        throw new AccessError(
            409,
            'lease_stale',
            '任务租约已过期或已被新运行端接管，请重新抢占租约后再继续',
        );
    }
}

export interface CreateMissionDraftInput {
    title: string;
    goal: string;
    agentName?: string | null;
    agentRole?: string | null;
    agentIcon?: AgentPersonaIcon | null;
    autonomyLevel?: MissionAutonomyLevel;
    isolationTier?: MissionIsolationTier;
    engine?: MissionEngine;
    workspaceMode?: MissionWorkspaceMode;
    model?: string;
    machineId?: string;
    sessionId?: string;
    projectKey?: string;
    repoPath?: string;
    worktreePath?: string;
    branch?: string;
    budget?: Partial<MissionBudget>;
    pacing?: Partial<MissionPacingPolicy>;
    schedule?: Partial<MissionScheduleConfig>;
    requireCrossModelReview?: boolean;
    createdByChannel?: 'web' | 'dingtalk_dm' | 'session' | 'api';
}

export interface ParkApprovalInput {
    daemonInstanceId: string;
    expectedEpoch: number;
    approvalId: string;
    toolName: string;
    reason: string;
    actionDigest: string;
    displaySummary: string;
    displayArgs?: Record<string, unknown>;
    targetRef?: string;
    diffPreview?: string;
    executionMode?: 'control_plane_git' | 'tool_grant';
    expiresInMs?: number;
}

export const missionStore = {
    listForAccount(accountId: string): AutopilotMission[] {
        const state = readState();
        return Object.values(state.missions)
            .filter((m) => m.accountId === accountId)
            .sort((a, b) => b.updatedAt - a.updatedAt);
    },

    getForAccount(accountId: string, missionId: string): AutopilotMission | null {
        if (!MISSION_ID_RE.test(missionId)) return null;
        const mission = readState().missions[missionId];
        return mission && mission.accountId === accountId ? mission : null;
    },

    /** Returns the latest non-terminal mission bound to a specific conversation session, or null. */
    getLatestForSession(accountId: string, sessionId: string): AutopilotMission | null {
        const cleanSid = sessionId.trim();
        if (!cleanSid) return null;
        const state = readState();
        const matches = Object.values(state.missions)
            .filter(
                (m) => m.accountId === accountId
                    && m.sessionId === cleanSid
                    && m.status !== 'completed'
                    && m.status !== 'cancelled',
            )
            .sort((a, b) => b.updatedAt - a.updatedAt);
        return matches[0] ?? null;
    },

    /** Always creates a `draft` mission; never trusts self-declared Tier A for high_autonomy/webhooks. */
    createDraft(accountId: string, input: CreateMissionDraftInput, now = Date.now()): AutopilotMission {
        const state = readStateForMutation();
        const requestedTier = MissionIsolationTierSchema.parse(input.isolationTier ?? 'tier_b_process_env');
        // Self-declared drafts start capped at tier_b_process_env (or shared_linux_bwrap) until host daemon attests Tier A.
        const initialTier: MissionIsolationTier = requestedTier === 'shared_linux_bwrap'
            ? 'shared_linux_bwrap'
            : 'tier_b_process_env';
        const autonomyLevel = MissionAutonomyLevelSchema.parse(input.autonomyLevel ?? 'balanced');
        const engine = MissionEngineSchema.parse(input.engine ?? 'codex');
        const workspaceMode = MissionWorkspaceModeSchema.parse(input.workspaceMode ?? 'isolated_worktree');
        const schedule = MissionScheduleConfigSchema.parse(input.schedule ?? {});
        enforceIsolationTierPolicy(initialTier, autonomyLevel, schedule);

        const cleanTitle = scrubMissionDisplayText(input.title, 160);
        const cleanGoal = scrubMissionDisplayText(input.goal, 4000);
        if (!cleanTitle || !cleanGoal) {
            throw new AccessError(400, 'invalid_input', '任务标题与目标不能为空');
        }
        const cleanAgentName = sanitizeAgentPersonaText(input.agentName, 32);
        const cleanAgentRole = sanitizeAgentPersonaText(input.agentRole, 24);
        const cleanAgentIcon = input.agentIcon
            ? AgentPersonaIconSchema.parse(input.agentIcon)
            : undefined;

        const cleanSessionId = input.sessionId?.trim().slice(0, 128) || undefined;
        if (workspaceMode === 'current_session' && !cleanSessionId) {
            throw new AccessError(400, 'invalid_input', '会话内持续推进模式必须绑定有效会话 ID');
        }
        if (cleanSessionId) {
            const existingOnSession = Object.values(state.missions).find(
                (m) => m.accountId === accountId
                    && m.sessionId === cleanSessionId
                    && m.status !== 'completed'
                    && m.status !== 'cancelled',
            );
            if (existingOnSession) {
                throw new AccessError(
                    409,
                    'session_already_has_mission',
                    '当前会话已绑定进行中或待启动的持续推进任务，请先处理现有任务',
                );
            }
        }

        const cleanWorktreePath = input.worktreePath?.trim().slice(0, 512) || undefined;
        const cleanRepoPath = input.repoPath?.trim().slice(0, 512) || (workspaceMode === 'current_session' ? cleanWorktreePath : undefined);

        const id = `mis_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
        const mission = AutopilotMissionSchema.parse({
            id,
            accountId,
            title: cleanTitle,
            goal: cleanGoal,
            ...(cleanAgentName ? { agentName: cleanAgentName } : {}),
            ...(cleanAgentRole ? { agentRole: cleanAgentRole } : {}),
            ...(cleanAgentIcon ? { agentIcon: cleanAgentIcon } : {}),
            status: 'draft',
            autonomyLevel,
            isolationTier: initialTier,
            engine,
            workspaceMode,
            ...(input.model ? { model: input.model.trim().slice(0, 128) } : {}),
            ...(input.machineId ? { machineId: input.machineId.trim().slice(0, 128) } : {}),
            ...(cleanSessionId ? { sessionId: cleanSessionId } : {}),
            ...(input.projectKey ? { projectKey: input.projectKey.trim().slice(0, 64) } : {}),
            ...(cleanRepoPath ? { repoPath: cleanRepoPath } : {}),
            ...(cleanWorktreePath ? { worktreePath: cleanWorktreePath } : {}),
            ...(input.branch ? { branch: input.branch.trim().slice(0, 128) } : {}),
            lease: null,
            lastLeaseEpoch: 0,
            pendingApproval: null,
            budget: MissionBudgetSchema.parse(input.budget ?? {}),
            pacing: MissionPacingPolicySchema.parse(input.pacing ?? {}),
            schedule,
            journal: [],
            handoffSnapshots: [],
            modifiedTestFiles: [],
            requireCrossModelReview: input.requireCrossModelReview === true,
            createdByChannel: input.createdByChannel ?? 'web',
            createdAt: now,
            updatedAt: now,
        });
        appendJournal(mission, {
            at: now,
            kind: 'draft_created',
            summary: `Mission draft created via ${mission.createdByChannel} (${workspaceMode})`,
            ...(cleanSessionId ? { sessionId: cleanSessionId } : {}),
        });
        state.missions[id] = mission;
        return commitMissionState(state, id);
    },

    /**
     * Conversational in-chat Autopilot proposal: creates or updates the single `draft` mission
     * bound to a live conversation session (`workspaceMode: 'current_session'`).
     * Strictly NEVER starts the mission or acquires a lease (human Web click is always required).
     */
    upsertSessionDraft(
        accountId: string,
        input: CreateMissionDraftInput & { sessionId: string },
        now = Date.now(),
    ): AutopilotMission {
        const cleanSessionId = input.sessionId.trim().slice(0, 128);
        if (!cleanSessionId) {
            throw new AccessError(400, 'invalid_input', '必须提供有效会话 ID');
        }
        const safeAutonomy: MissionAutonomyLevel = input.autonomyLevel === 'conservative' ? 'conservative' : 'balanced';
        const state = readStateForMutation();
        const existing = Object.values(state.missions).find(
            (m) => m.accountId === accountId
                && m.sessionId === cleanSessionId
                && m.status !== 'completed'
                && m.status !== 'cancelled',
        );
        if (existing) {
            if (existing.status !== 'draft') {
                throw new AccessError(
                    409,
                    'session_already_has_mission',
                    '当前会话已有运行中或暂停的持续推进任务，无需重复提议',
                );
            }
            const cleanTitle = scrubMissionDisplayText(input.title, 160);
            const cleanGoal = scrubMissionDisplayText(input.goal, 4000);
            if (!cleanTitle || !cleanGoal) {
                throw new AccessError(400, 'invalid_input', '任务标题与目标不能为空');
            }
            existing.title = cleanTitle;
            existing.goal = cleanGoal;
            if (input.agentName !== undefined) {
                existing.agentName = sanitizeAgentPersonaText(input.agentName, 32);
            }
            if (input.agentRole !== undefined) {
                existing.agentRole = sanitizeAgentPersonaText(input.agentRole, 24);
            }
            if (input.agentIcon !== undefined) {
                existing.agentIcon = input.agentIcon === null
                    ? undefined
                    : AgentPersonaIconSchema.parse(input.agentIcon);
            }
            existing.autonomyLevel = safeAutonomy;
            existing.workspaceMode = 'current_session';
            if (input.engine) existing.engine = MissionEngineSchema.parse(input.engine);
            if (input.model) existing.model = input.model.trim().slice(0, 128);
            if (input.machineId) existing.machineId = input.machineId.trim().slice(0, 128);
            if (input.worktreePath) {
                existing.worktreePath = input.worktreePath.trim().slice(0, 512);
                existing.repoPath = input.repoPath?.trim().slice(0, 512) || existing.worktreePath;
            } else if (input.repoPath) {
                existing.repoPath = input.repoPath.trim().slice(0, 512);
            }
            if (input.branch) existing.branch = input.branch.trim().slice(0, 128);
            if (input.budget) {
                existing.budget = MissionBudgetSchema.parse({
                    ...existing.budget,
                    ...input.budget,
                    usedTurns: existing.budget.usedTurns,
                    usedTotalTokens: existing.budget.usedTotalTokens,
                    usedActiveWallMs: existing.budget.usedActiveWallMs,
                });
            }
            if (typeof input.requireCrossModelReview === 'boolean') {
                existing.requireCrossModelReview = input.requireCrossModelReview;
            }
            existing.updatedAt = now;
            appendJournal(existing, {
                at: now,
                kind: 'draft_updated',
                summary: `In-chat Autopilot proposal updated via ${input.createdByChannel ?? 'session'}`,
                sessionId: cleanSessionId,
            });
            return commitMissionState(state, existing.id);
        }
        return this.createDraft(
            accountId,
            {
                ...input,
                sessionId: cleanSessionId,
                autonomyLevel: safeAutonomy,
                workspaceMode: 'current_session',
                schedule: { kind: 'none', webhookEnabled: false },
                createdByChannel: input.createdByChannel ?? 'session',
            },
            now,
        );
    },

    /** Web-only: starts a draft/paused/blocked mission, enforcing per-account concurrency = 1. */
    startMission(
        accountId: string,
        missionId: string,
        actorId: string,
        opts: { now?: number; maxConcurrentPerAccount?: number } = {},
    ): AutopilotMission {
        const now = opts.now ?? Date.now();
        const state = readStateForMutation();
        const mission = getOwnedMission(state, accountId, missionId);
        if (mission.status === 'completed' || mission.status === 'cancelled') {
            throw new AccessError(409, 'mission_terminal', '已结束或已取消的任务不可重新启动');
        }
        if (mission.status === 'awaiting_approval' || mission.pendingApproval?.grantState === 'pending') {
            throw new AccessError(409, 'approval_pending', '任务正等待红灯审批，请先批准、拒绝或暂停后再操作');
        }
        if (mission.pendingApproval?.grantState === 'executing') {
            throw new AccessError(
                409,
                'unknown_remote_outcome',
                '上次受控动作在执行中中断，请先核查远端结果后再手动恢复',
            );
        }
        assertConcurrencyHeadroom(state, accountId, missionId, opts.maxConcurrentPerAccount);
        enforceIsolationTierPolicy(effectiveIsolationTier(mission), mission.autonomyLevel, mission.schedule);

        mission.status = 'running';
        mission.pauseReason = undefined;
        mission.blockedReason = undefined;
        mission.startedViaWebAt = mission.startedViaWebAt ?? now;
        mission.updatedAt = now;
        appendJournal(mission, { at: now, kind: 'started', summary: `Mission started via Web by ${actorId}` });
        return commitMissionState(state, missionId);
    },

    /** Server-clock Fencing Lease acquisition with caller binding, monotonic `leaseEpoch`, host isolation attestation & crash-safe executing detection. */
    acquireLease(
        accountId: string,
        missionId: string,
        input: {
            daemonInstanceId: string;
            machineId: string;
            sessionId?: string;
            hostAttestedIsolationTier?: MissionIsolationTier;
            leaseTtlMs?: number;
            now?: number;
        },
        binding?: RuntimeCallerBinding,
    ): AutopilotMission {
        const now = input.now ?? Date.now();
        const ttlMs = Math.min(300_000, Math.max(15_000, input.leaseTtlMs ?? DEFAULT_MISSION_LEASE_TTL_MS));
        const state = readStateForMutation();
        const mission = getOwnedMission(state, accountId, missionId);
        assertCallerBoundToMission(mission, binding);
        if (mission.machineId && mission.machineId !== input.machineId) {
            throw new AccessError(403, 'mission_machine_mismatch', '宿主机与任务绑定宿主机不匹配');
        }
        if (!mission.startedViaWebAt || mission.status === 'draft') {
            throw new AccessError(403, 'mission_not_started_via_web', '任务尚未通过 Web 登录态启动，拒绝签发执行租约');
        }
        if (mission.status === 'completed' || mission.status === 'cancelled') {
            throw new AccessError(409, 'mission_terminal', '任务已结束，不可签发租约');
        }
        const current = mission.lease;
        if (
            current
            && current.daemonInstanceId !== input.daemonInstanceId
            && current.expiresAtServerMs > now
        ) {
            throw new AccessError(409, 'lease_held', '任务当前正由另一活跃运行端持有有效租约');
        }

        const nextEpoch = mission.lastLeaseEpoch + 1;
        mission.lastLeaseEpoch = nextEpoch;
        const boundSessionId = binding?.callerSessionId ?? input.sessionId ?? mission.sessionId;
        mission.lease = MissionLeaseSchema.parse({
            daemonInstanceId: input.daemonInstanceId,
            machineId: input.machineId,
            ...(boundSessionId ? { sessionId: boundSessionId } : {}),
            leaseEpoch: nextEpoch,
            acquiredAtServerMs: now,
            expiresAtServerMs: now + ttlMs,
        });
        mission.machineId = input.machineId;
        if (boundSessionId && !mission.sessionId) mission.sessionId = boundSessionId;
        if (input.hostAttestedIsolationTier && !binding?.callerSessionId) {
            // Only the host daemon (not a session-scoped token) may attest host OS isolation capability.
            const attested = MissionIsolationTierSchema.parse(input.hostAttestedIsolationTier);
            mission.hostAttestedIsolationTier = attested;
            mission.isolationTier = attested;
        }
        mission.updatedAt = now;

        if (mission.pendingApproval?.grantState === 'executing') {
            mission.status = 'paused';
            mission.pauseReason = 'unknown_remote_outcome';
            appendJournal(mission, {
                at: now,
                kind: 'executing_crash_detected',
                summary: `Lease epoch ${nextEpoch} detected interrupted executing grant ${mission.pendingApproval.approvalId}; paused without replay`,
                approvalId: mission.pendingApproval.approvalId,
            });
        } else if (
            mission.status === 'paused'
            && mission.pauseReason === 'awaiting_host_reconnect'
            && mission.pendingApproval?.grantState === 'approved'
        ) {
            if (now > mission.pendingApproval.expiresAt) {
                mission.pendingApproval.grantState = 'expired';
                mission.pauseReason = 'approval_expired';
                appendJournal(mission, {
                    at: now,
                    kind: 'approval_expired',
                    summary: `Approved grant ${mission.pendingApproval.approvalId} expired before host reconnect`,
                    approvalId: mission.pendingApproval.approvalId,
                });
            } else {
                assertConcurrencyHeadroom(state, accountId, missionId);
                mission.status = 'running';
                mission.pauseReason = undefined;
                appendJournal(mission, {
                    at: now,
                    kind: 'reconnect_resume_approved_grant',
                    summary: `Host reconnected at lease epoch ${nextEpoch}; resuming to consume approved grant ${mission.pendingApproval.approvalId}`,
                    approvalId: mission.pendingApproval.approvalId,
                });
            }
        } else {
            appendJournal(mission, {
                at: now,
                kind: 'lease_acquired',
                summary: `Lease epoch ${nextEpoch} acquired by ${input.machineId}`,
            });
        }

        return commitMissionState(state, missionId);
    },

    /** Extends an active Fencing Lease using server monotonic time. */
    renewLease(
        accountId: string,
        missionId: string,
        input: { daemonInstanceId: string; expectedEpoch: number; leaseTtlMs?: number; now?: number },
        binding?: RuntimeCallerBinding,
    ): AutopilotMission {
        const now = input.now ?? Date.now();
        const ttlMs = Math.min(300_000, Math.max(15_000, input.leaseTtlMs ?? DEFAULT_MISSION_LEASE_TTL_MS));
        const state = readStateForMutation();
        const mission = getOwnedMission(state, accountId, missionId);
        assertActiveFencingLease(mission, input.daemonInstanceId, input.expectedEpoch, now, binding);
        mission.lease!.expiresAtServerMs = now + ttlMs;
        mission.updatedAt = now;
        return commitMissionState(state, missionId);
    },

    /** Reject-and-Park: refuses to overwrite any pending/approved/executing grant; validates scrubbed fields before write. */
    parkForApproval(
        accountId: string,
        missionId: string,
        input: ParkApprovalInput,
        now = Date.now(),
        binding?: RuntimeCallerBinding,
    ): AutopilotMission {
        if (!MISSION_ID_RE.test(input.approvalId)) {
            throw new AccessError(400, 'invalid_approval_id', '审批 ID 格式无效');
        }
        if (!ACTION_DIGEST_HEX_RE.test(input.actionDigest)) {
            throw new AccessError(400, 'invalid_action_digest', '动作摘要格式无效');
        }
        const state = readStateForMutation();
        const mission = getOwnedMission(state, accountId, missionId);
        assertActiveFencingLease(mission, input.daemonInstanceId, input.expectedEpoch, now, binding);
        if (mission.status !== 'running') {
            throw new AccessError(409, 'mission_not_running', '仅运行中的任务可提交红灯停放审批');
        }
        const existing = mission.pendingApproval;
        if (existing && (existing.grantState === 'executing' || existing.grantState === 'approved' || existing.grantState === 'pending')) {
            throw new AccessError(
                409,
                'approval_in_progress',
                `当前已有状态为 ${existing.grantState} 的红灯授权，禁止覆盖`,
            );
        }

        const cleanTool = scrubMissionDisplayText(input.toolName, 128);
        const cleanReason = scrubMissionDisplayText(input.reason, 500);
        const cleanSummary = scrubMissionDisplayText(input.displaySummary, 512);
        if (!cleanTool || !cleanReason || !cleanSummary) {
            throw new AccessError(400, 'invalid_approval_display', '审批工具名、原因与展示摘要不能为空');
        }
        const scrubbedArgs = scrubMissionDisplayArgsDetailed(input.displayArgs ?? {});
        const ttlMs = Math.min(7 * 24 * 3600_000, Math.max(60_000, input.expiresInMs ?? DEFAULT_APPROVAL_TTL_MS));
        const pending: PendingApproval = {
            approvalId: input.approvalId,
            missionId,
            toolName: cleanTool,
            gateTier: 'red',
            reason: cleanReason,
            actionDigest: input.actionDigest,
            displaySummary: cleanSummary,
            displayArgs: scrubbedArgs.args,
            ...(scrubbedArgs.truncated ? { displayArgsTruncated: true } : {}),
            ...(input.targetRef ? { targetRef: scrubMissionDisplayText(input.targetRef, 256) } : {}),
            ...(input.diffPreview ? { diffPreview: scrubMissionDisplayText(input.diffPreview, 2048) } : {}),
            executionMode: input.executionMode ?? 'tool_grant',
            grantState: 'pending',
            createdAt: now,
            expiresAt: now + ttlMs,
        };
        mission.pendingApproval = pending;
        mission.status = 'awaiting_approval';
        mission.pauseReason = undefined;
        mission.updatedAt = now;
        appendJournal(mission, {
            at: now,
            kind: 'parked_for_approval',
            summary: `Parked for Red-Gate approval: ${pending.toolName} (${pending.displaySummary.slice(0, 120)})`,
            approvalId: pending.approvalId,
        });
        return commitMissionState(state, missionId);
    },

    /** Web-only human approval with offline-host preservation and concurrency enforcement. */
    approvePending(
        accountId: string,
        missionId: string,
        actorId: string,
        input: { approvalId: string; note?: string; now?: number },
    ): AutopilotMission {
        const now = input.now ?? Date.now();
        const state = readStateForMutation();
        const mission = getOwnedMission(state, accountId, missionId);
        const pending = mission.pendingApproval;
        if (mission.status !== 'awaiting_approval' || !pending || pending.approvalId !== input.approvalId) {
            throw new AccessError(409, 'approval_not_pending', '当前没有匹配的待审批红灯动作');
        }
        if (pending.grantState !== 'pending') {
            throw new AccessError(409, 'approval_already_decided', '该审批动作已处理');
        }
        if (now > pending.expiresAt) {
            pending.grantState = 'expired';
            mission.status = 'paused';
            mission.pauseReason = 'approval_expired';
            mission.updatedAt = now;
            appendJournal(mission, { at: now, kind: 'approval_expired', summary: 'Approval grant expired before decision', approvalId: pending.approvalId });
            commitMissionState(state, missionId);
            throw new AccessError(409, 'approval_expired', '审批已过期，任务已自动暂停');
        }

        pending.grantState = 'approved';
        pending.decidedAt = now;
        pending.decidedBy = actorId;
        if (input.note) pending.decisionNote = scrubMissionDisplayText(input.note, 500);

        const hostLeaseActive = Boolean(mission.lease && mission.lease.expiresAtServerMs > now);
        if (hostLeaseActive) {
            assertConcurrencyHeadroom(state, accountId, missionId);
            mission.status = 'running';
            mission.pauseReason = undefined;
            appendJournal(mission, {
                at: now,
                kind: 'approval_granted',
                summary: `Approved ${pending.toolName} via Web; host online`,
                approvalId: pending.approvalId,
            });
        } else {
            mission.status = 'paused';
            mission.pauseReason = 'awaiting_host_reconnect';
            appendJournal(mission, {
                at: now,
                kind: 'approval_granted_offline',
                summary: `Approved ${pending.toolName} via Web while host offline; awaiting host reconnect`,
                approvalId: pending.approvalId,
            });
        }
        mission.updatedAt = now;
        return commitMissionState(state, missionId);
    },

    /** Web-only human rejection. */
    rejectPending(
        accountId: string,
        missionId: string,
        actorId: string,
        input: { approvalId: string; note?: string; now?: number },
    ): AutopilotMission {
        const now = input.now ?? Date.now();
        const state = readStateForMutation();
        const mission = getOwnedMission(state, accountId, missionId);
        const pending = mission.pendingApproval;
        if (mission.status !== 'awaiting_approval' || !pending || pending.approvalId !== input.approvalId) {
            throw new AccessError(409, 'approval_not_pending', '当前没有匹配的待审批红灯动作');
        }
        if (pending.grantState !== 'pending') {
            throw new AccessError(409, 'approval_already_decided', '该审批动作已处理');
        }
        pending.grantState = 'rejected';
        pending.decidedAt = now;
        pending.decidedBy = actorId;
        if (input.note) pending.decisionNote = scrubMissionDisplayText(input.note, 500);
        mission.status = 'paused';
        mission.pauseReason = 'approval_rejected';
        mission.updatedAt = now;
        appendJournal(mission, {
            at: now,
            kind: 'approval_rejected',
            summary: `Rejected ${pending.toolName} via Web`,
            approvalId: pending.approvalId,
        });
        return commitMissionState(state, missionId);
    },

    /**
     * Atomically transitions `approved -> executing` BEFORE side effects run.
     * Strictly requires `mission.status === 'running'`, unexpired grant, matching `expectedEpoch`,
     * matching `approvalId`, and exact `actionDigest`.
     */
    beginExecutingGrant(
        accountId: string,
        missionId: string,
        input: { daemonInstanceId: string; expectedEpoch: number; approvalId: string; actionDigest: string; now?: number },
        binding?: RuntimeCallerBinding,
    ): AutopilotMission {
        const now = input.now ?? Date.now();
        const state = readStateForMutation();
        const mission = getOwnedMission(state, accountId, missionId);
        assertActiveFencingLease(mission, input.daemonInstanceId, input.expectedEpoch, now, binding);
        if (mission.status !== 'running') {
            throw new AccessError(409, 'mission_not_running', `任务当前状态为 ${mission.status}，禁止消费红灯授权`);
        }
        const pending = mission.pendingApproval;
        if (!pending || pending.approvalId !== input.approvalId) {
            throw new AccessError(409, 'grant_mismatch', '审批授权不存在或不匹配');
        }
        if (pending.grantState !== 'approved') {
            throw new AccessError(409, 'grant_not_approved', `当前授权状态为 ${pending.grantState}，拒绝重复或非法执行`);
        }
        if (now > pending.expiresAt) {
            pending.grantState = 'expired';
            mission.status = 'paused';
            mission.pauseReason = 'approval_expired';
            mission.updatedAt = now;
            appendJournal(mission, { at: now, kind: 'approval_expired', summary: 'Grant expired before execution began', approvalId: pending.approvalId });
            commitMissionState(state, missionId);
            throw new AccessError(409, 'approval_expired', '红灯授权已过期，拒绝执行');
        }
        if (!safeHexEqual(pending.actionDigest, input.actionDigest)) {
            throw new AccessError(403, 'action_digest_mismatch', '执行参数与已批准动作摘要不一致，已拦截');
        }
        pending.grantState = 'executing';
        pending.executingStartedAt = now;
        mission.updatedAt = now;
        appendJournal(mission, {
            at: now,
            kind: 'grant_executing',
            summary: `Executing single-use grant ${pending.approvalId} (${pending.toolName}) at epoch ${input.expectedEpoch}`,
            approvalId: pending.approvalId,
        });
        return commitMissionState(state, missionId);
    },

    /** Atomically seals a single-use grant `executing -> consumed` after execution finishes. */
    completeExecutingGrant(
        accountId: string,
        missionId: string,
        input: { daemonInstanceId: string; expectedEpoch: number; approvalId: string; remoteCheckNote?: string; now?: number },
        binding?: RuntimeCallerBinding,
    ): AutopilotMission {
        const now = input.now ?? Date.now();
        const state = readStateForMutation();
        const mission = getOwnedMission(state, accountId, missionId);
        assertActiveFencingLease(mission, input.daemonInstanceId, input.expectedEpoch, now, binding);
        const pending = mission.pendingApproval;
        if (!pending || pending.approvalId !== input.approvalId || pending.grantState !== 'executing') {
            throw new AccessError(409, 'grant_not_executing', '当前授权不处于执行态');
        }
        pending.grantState = 'consumed';
        pending.consumedAt = now;
        if (input.remoteCheckNote) {
            pending.remoteCheckNote = scrubMissionDisplayText(input.remoteCheckNote, 1024);
        }
        mission.updatedAt = now;
        appendJournal(mission, {
            at: now,
            kind: 'grant_consumed',
            summary: `Consumed single-use grant ${pending.approvalId} (${pending.toolName})`,
            approvalId: pending.approvalId,
        });
        return commitMissionState(state, missionId);
    },

    /** Web-only: pause a mission, clearing active lease AND revoking any unused approved grant so takeover stops everything cleanly. */
    pauseMission(
        accountId: string,
        missionId: string,
        actorId: string,
        reason: 'user_paused' | 'user_takeover' = 'user_paused',
        now = Date.now(),
    ): AutopilotMission {
        const state = readStateForMutation();
        const mission = getOwnedMission(state, accountId, missionId);
        if (mission.status === 'completed' || mission.status === 'cancelled') {
            throw new AccessError(409, 'mission_terminal', '已结束任务不可暂停');
        }
        if (mission.pendingApproval && (mission.pendingApproval.grantState === 'approved' || mission.pendingApproval.grantState === 'pending')) {
            mission.pendingApproval.grantState = 'expired';
            mission.pendingApproval.decisionNote = `Revoked on ${reason}`;
        }
        mission.status = 'paused';
        mission.pauseReason = reason;
        mission.lease = null;
        mission.updatedAt = now;
        appendJournal(mission, { at: now, kind: 'paused', summary: `Paused (${reason}) via Web by ${actorId}` });
        return commitMissionState(state, missionId);
    },

    /** Web-only: resume a paused or blocked mission, enforcing concurrency cap and unknown-outcome confirmation. */
    resumeMission(
        accountId: string,
        missionId: string,
        actorId: string,
        opts: { note?: string; acknowledgeUnknownOutcome?: boolean; now?: number; maxConcurrentPerAccount?: number } = {},
    ): AutopilotMission {
        const now = opts.now ?? Date.now();
        const state = readStateForMutation();
        const mission = getOwnedMission(state, accountId, missionId);
        if (mission.status !== 'paused' && mission.status !== 'blocked') {
            throw new AccessError(409, 'mission_not_resumable', '仅暂停或阻塞状态的任务可恢复');
        }
        assertConcurrencyHeadroom(state, accountId, missionId, opts.maxConcurrentPerAccount);
        if (mission.pauseReason === 'unknown_remote_outcome') {
            if (opts.acknowledgeUnknownOutcome !== true) {
                throw new AccessError(409, 'acknowledge_unknown_outcome_required', '请先确认已核查上次中断动作的远端结果后再恢复');
            }
            if (mission.pendingApproval?.grantState === 'executing') {
                mission.pendingApproval.grantState = 'consumed';
                mission.pendingApproval.consumedAt = now;
                mission.pendingApproval.remoteCheckNote = scrubMissionDisplayText(opts.note || 'Confirmed manually via Web', 1024);
            }
        }
        mission.status = 'running';
        mission.pauseReason = undefined;
        mission.blockedReason = undefined;
        mission.startedViaWebAt = mission.startedViaWebAt ?? now;
        mission.updatedAt = now;
        appendJournal(mission, {
            at: now,
            kind: 'resumed',
            summary: `Resumed via Web by ${actorId}${opts.note ? `: ${opts.note}` : ''}`,
        });
        return commitMissionState(state, missionId);
    },

    /** Web-only: update budgets safely. */
    updateBudget(accountId: string, missionId: string, patch: Partial<Pick<MissionBudget, 'maxTurns' | 'maxTotalTokens' | 'maxActiveWallMinutes'>>, now = Date.now()): AutopilotMission {
        const state = readStateForMutation();
        const mission = getOwnedMission(state, accountId, missionId);
        mission.budget = MissionBudgetSchema.parse({ ...mission.budget, ...patch });
        mission.updatedAt = now;
        appendJournal(mission, { at: now, kind: 'budget_updated', summary: `Updated budget: turns=${mission.budget.maxTurns}, tokens=${mission.budget.maxTotalTokens}` });
        return commitMissionState(state, missionId);
    },

    /** Web-only: update autonomy/gate policy, enforcing host-attested isolation tier boundaries. */
    updateGatePolicy(
        accountId: string,
        missionId: string,
        patch: { autonomyLevel?: MissionAutonomyLevel; requireCrossModelReview?: boolean; pacing?: Partial<MissionPacingPolicy> },
        now = Date.now(),
    ): AutopilotMission {
        const state = readStateForMutation();
        const mission = getOwnedMission(state, accountId, missionId);
        const nextAutonomy = patch.autonomyLevel ? MissionAutonomyLevelSchema.parse(patch.autonomyLevel) : mission.autonomyLevel;
        enforceIsolationTierPolicy(effectiveIsolationTier(mission), nextAutonomy, mission.schedule);
        mission.autonomyLevel = nextAutonomy;
        if (typeof patch.requireCrossModelReview === 'boolean') {
            mission.requireCrossModelReview = patch.requireCrossModelReview;
        }
        if (patch.pacing) {
            mission.pacing = MissionPacingPolicySchema.parse({ ...mission.pacing, ...patch.pacing });
        }
        mission.updatedAt = now;
        appendJournal(mission, { at: now, kind: 'gate_policy_updated', summary: `Gate policy updated: autonomy=${mission.autonomyLevel}` });
        return commitMissionState(state, missionId);
    },

    /** Web-only: update or clear optional cyber-employee persona tag (name, role, icon). */
    updatePersona(
        accountId: string,
        missionId: string,
        patch: { agentName?: string | null; agentRole?: string | null; agentIcon?: AgentPersonaIcon | null },
        now = Date.now(),
    ): AutopilotMission {
        const state = readStateForMutation();
        const mission = getOwnedMission(state, accountId, missionId);
        if (mission.status === 'cancelled') {
            throw new AccessError(409, 'mission_cancelled', '已取消的任务不可修改电子员工标签');
        }
        const nextName = patch.agentName !== undefined
            ? sanitizeAgentPersonaText(patch.agentName, 32)
            : mission.agentName;
        const nextRole = patch.agentRole !== undefined
            ? sanitizeAgentPersonaText(patch.agentRole, 24)
            : mission.agentRole;
        const nextIcon = patch.agentIcon !== undefined
            ? (patch.agentIcon === null ? undefined : AgentPersonaIconSchema.parse(patch.agentIcon))
            : mission.agentIcon;
        if (nextName === mission.agentName && nextRole === mission.agentRole && nextIcon === mission.agentIcon) {
            return mission;
        }
        mission.agentName = nextName;
        mission.agentRole = nextRole;
        mission.agentIcon = nextIcon;
        mission.updatedAt = now;
        const label = [mission.agentRole, mission.agentName].filter(Boolean).join(' · ') || 'cleared';
        const summary = scrubMissionDisplayText(`Cyber-employee persona updated: ${label}`, 500) || 'persona_updated';
        const lastEntry = mission.journal[mission.journal.length - 1];
        if (lastEntry?.kind === 'persona_updated') {
            lastEntry.at = now;
            lastEntry.summary = summary;
        } else {
            appendJournal(mission, {
                at: now,
                kind: 'persona_updated',
                summary,
            });
        }
        return commitMissionState(state, missionId);
    },

    /** Web-only: cancel a mission permanently. */
    cancelMission(accountId: string, missionId: string, actorId: string, now = Date.now()): AutopilotMission {
        const state = readStateForMutation();
        const mission = getOwnedMission(state, accountId, missionId);
        mission.status = 'cancelled';
        mission.lease = null;
        if (mission.schedule.webhookEnabled) {
            mission.schedule = { ...mission.schedule, webhookEnabled: false };
            try {
                const secrets = readWebhookSecrets();
                if (missionId in secrets) {
                    delete secrets[missionId];
                    writeWebhookSecrets(secrets);
                }
            } catch {
                // Best-effort cleanup of revoked webhook secret.
            }
        }
        if (mission.pendingApproval && (mission.pendingApproval.grantState === 'pending' || mission.pendingApproval.grantState === 'approved')) {
            mission.pendingApproval.grantState = 'rejected';
            mission.pendingApproval.decidedAt = now;
            mission.pendingApproval.decidedBy = actorId;
        }
        mission.updatedAt = now;
        appendJournal(mission, { at: now, kind: 'cancelled', summary: `Cancelled via Web by ${actorId}` });
        return commitMissionState(state, missionId);
    },

    /** Daemon-only (fenced): syncs baseline/latest checkpoint, scrubbed lastOutput, budget usage, modifiedTestFiles, and handoff snapshots. */
    syncRuntimeProgress(
        accountId: string,
        missionId: string,
        input: {
            daemonInstanceId: string;
            expectedEpoch: number;
            sessionId?: string;
            worktreePath?: string;
            branch?: string;
            baselineCheckpointId?: string;
            lastCheckpointId?: string;
            lastOutput?: string;
            deltaTurns?: number;
            deltaTokens?: number;
            deltaActiveWallMs?: number;
            modifiedTestFiles?: string[];
            handoffSnapshot?: MissionHandoffSnapshot;
            journalEntry?: Omit<MissionJournalEntry, 'at'>;
            now?: number;
        },
        binding?: RuntimeCallerBinding,
    ): AutopilotMission {
        const now = input.now ?? Date.now();
        const state = readStateForMutation();
        const mission = getOwnedMission(state, accountId, missionId);
        assertActiveFencingLease(mission, input.daemonInstanceId, input.expectedEpoch, now, binding);

        if (input.sessionId) mission.sessionId = input.sessionId.slice(0, 128);
        if (input.worktreePath) mission.worktreePath = input.worktreePath.slice(0, 512);
        if (input.branch) mission.branch = input.branch.slice(0, 128);
        if (input.baselineCheckpointId && !mission.baselineCheckpointId) {
            mission.baselineCheckpointId = input.baselineCheckpointId.slice(0, 128);
        }
        if (input.lastCheckpointId) mission.lastCheckpointId = input.lastCheckpointId.slice(0, 128);
        if (typeof input.lastOutput === 'string') {
            mission.lastOutput = scrubMissionDisplayText(input.lastOutput, MAX_MISSION_LAST_OUTPUT_CHARS);
        }
        if (typeof input.deltaTurns === 'number' && input.deltaTurns > 0) {
            mission.budget.usedTurns += Math.floor(input.deltaTurns);
        }
        if (typeof input.deltaTokens === 'number' && input.deltaTokens > 0) {
            mission.budget.usedTotalTokens += Math.floor(input.deltaTokens);
        }
        if (typeof input.deltaActiveWallMs === 'number' && input.deltaActiveWallMs > 0) {
            mission.budget.usedActiveWallMs += Math.floor(input.deltaActiveWallMs);
        }
        if (Array.isArray(input.modifiedTestFiles) && input.modifiedTestFiles.length > 0) {
            const merged = new Set([...mission.modifiedTestFiles, ...input.modifiedTestFiles.map((f) => f.trim()).filter(Boolean)]);
            mission.modifiedTestFiles = [...merged].slice(0, 200);
            mission.requireCrossModelReview = true;
        }
        if (input.handoffSnapshot) {
            const parsedSnap = MissionHandoffSnapshotSchema.parse({
                ...input.handoffSnapshot,
                summary: scrubMissionDisplayText(input.handoffSnapshot.summary, 2048),
            });
            mission.handoffSnapshots = [...mission.handoffSnapshots, parsedSnap].slice(-MAX_MISSION_HANDOFF_SNAPSHOTS);
        }
        if (input.journalEntry) {
            appendJournal(mission, { ...input.journalEntry, at: now });
        }
        mission.updatedAt = now;
        return commitMissionState(state, missionId);
    },

    /** Schedules & webhooks can ONLY wake a mission previously started via Web (`waiting_schedule` -> `running`). Never starts `draft`! */
    wakeScheduledMission(
        accountId: string,
        missionId: string,
        source: 'schedule' | 'webhook',
        now = Date.now(),
        binding?: RuntimeCallerBinding,
    ): AutopilotMission {
        const state = readStateForMutation();
        const mission = getOwnedMission(state, accountId, missionId);
        if (binding?.callerMachineId && mission.machineId && mission.machineId !== binding.callerMachineId) {
            throw new AccessError(403, 'machine_scope_mismatch', '会话令牌不可跨机器唤醒其他自主任务');
        }
        if (binding?.callerSessionId && mission.sessionId && mission.sessionId !== binding.callerSessionId) {
            throw new AccessError(403, 'session_scope_mismatch', '会话令牌不可跨会话唤醒其他自主任务');
        }
        if (!mission.startedViaWebAt || mission.status === 'draft') {
            throw new AccessError(403, 'draft_requires_web_start', '草稿任务必须先由登录 Web 手动启动，定时或 Webhook 不可直接启动');
        }
        assertConcurrencyHeadroom(state, accountId, missionId);
        if (source === 'webhook') {
            enforceIsolationTierPolicy(effectiveIsolationTier(mission), mission.autonomyLevel, { ...mission.schedule, webhookEnabled: true });
            if (!mission.schedule.webhookEnabled) {
                throw new AccessError(403, 'webhook_not_enabled', '该任务未启用 Webhook 触发');
            }
            mission.autonomyLevel = 'conservative';
        }
        if (mission.status !== 'waiting_schedule' && mission.status !== 'waiting_quota') {
            throw new AccessError(409, 'mission_not_waiting', '任务当前不处于等待唤醒态');
        }
        if (mission.pauseReason && !RUNTIME_WAIT_PAUSE_REASONS.has(mission.pauseReason)) {
            throw new AccessError(409, 'mission_requires_web_resume', '该暂停状态必须由登录 Web 手动恢复，运行端不可自动唤醒');
        }
        if (typeof mission.schedule.nextRunAt === 'number' && now < mission.schedule.nextRunAt) {
            throw new AccessError(409, 'wake_too_early', '尚未到达错峰唤醒时间，禁止提前唤醒');
        }
        mission.status = 'running';
        mission.pauseReason = undefined;
        if (mission.schedule.nextRunAt !== undefined) {
            mission.schedule = { ...mission.schedule, nextRunAt: undefined };
        }
        mission.updatedAt = now;
        appendJournal(mission, { at: now, kind: `woken_by_${source}`, summary: `Mission woken by ${source}` });
        return commitMissionState(state, missionId);
    },

    /**
     * Pool-wide anti-automation / upstream stewardship pacing gate (daemon/runtime fenced):
     * - Enforces per-subscriptionFingerprint active concurrency = 1 across ALL accounts on the pool.
     * - Yields immediately when live human interactive sessions share the same subscription slot.
     * - Applies natural cooldowns, randomized human-like inter-turn delays, and sticky slot affinity.
     */
    evaluateAndRecordPacing(
        accountId: string,
        missionId: string,
        input: {
            daemonInstanceId: string;
            expectedEpoch: number;
            subscriptionFingerprint?: string;
            activeHumanSessionsOnSlot?: number;
            consecutiveTurns?: number;
            poolLoadRatio?: number;
            timeZone?: string;
            now?: number;
            rng?: () => number;
        },
        binding?: RuntimeCallerBinding,
    ): { mission: AutopilotMission; pacingDecision: MissionPacingDecision } {
        const now = input.now ?? Date.now();
        const state = readStateForMutation();
        const mission = getOwnedMission(state, accountId, missionId);
        assertActiveFencingLease(mission, input.daemonInstanceId, input.expectedEpoch, now, binding);
        if (mission.status !== 'running') {
            throw new AccessError(409, 'mission_not_running', '仅运行中的任务可执行防自动化节流调度，人工暂停或审批挂起任务不可被节流改写状态');
        }

        // Only missions with a LIVE (unexpired) lease count as active slot conflicts,
        // preventing a crashed host's stale `running` mission from permanently starving other accounts.
        const otherActiveMissions = Object.values(state.missions)
            .filter((m) => (
                m.id !== mission.id
                && m.status === 'running'
                && (m.lease
                    ? m.lease.expiresAtServerMs > now
                    : (now - m.updatedAt) < DEFAULT_MISSION_LEASE_TTL_MS)
            ))
            .map((m) => ({
                id: m.id,
                accountId: m.accountId,
                status: m.status,
                stickySubscriptionFingerprint: m.stickySubscriptionFingerprint,
            }));

        const pacingDecision = evaluateMissionPacing({
            mission,
            subscriptionFingerprint: input.subscriptionFingerprint,
            otherActiveMissions,
            activeHumanSessionsOnSlot: input.activeHumanSessionsOnSlot,
            consecutiveTurns: input.consecutiveTurns,
            poolLoadRatio: input.poolLoadRatio,
            nowMs: now,
            timeZone: input.timeZone,
            rng: input.rng,
        });

        let mutated = false;
        if (
            (pacingDecision.decision === 'proceed' || pacingDecision.decision === 'delay')
            && pacingDecision.stickySubscriptionFingerprint
            && !mission.stickySubscriptionFingerprint
        ) {
            mission.stickySubscriptionFingerprint = pacingDecision.stickySubscriptionFingerprint.slice(0, 128);
            mutated = true;
        }
        if (
            pacingDecision.decision === 'yield'
            || pacingDecision.decision === 'cooldown'
            || pacingDecision.decision === 'defer'
        ) {
            mission.status = 'waiting_schedule';
            mission.pauseReason = pacingDecision.pauseReason;
            mission.schedule = { ...mission.schedule, nextRunAt: pacingDecision.nextEligibleAt };
            mission.updatedAt = now;
            appendJournal(mission, {
                at: now,
                kind: pacingDecision.decision === 'yield'
                    ? 'human_priority_yield'
                    : pacingDecision.decision === 'cooldown'
                        ? 'natural_cooldown'
                        : 'slot_concurrency_deferred',
                summary: pacingDecision.reason,
            });
            mutated = true;
        }
        return {
            mission: mutated ? commitMissionState(state, missionId) : mission,
            pacingDecision,
        };
    },

    /** Fenced runtime state transition (`waiting_quota`, `waiting_schedule`, `blocked`, `completed`, `paused`). */
    transitionRuntimeStatus(
        accountId: string,
        missionId: string,
        input: {
            daemonInstanceId: string;
            expectedEpoch: number;
            nextStatus: 'waiting_quota' | 'waiting_schedule' | 'blocked' | 'completed' | 'paused';
            pauseReason?: MissionPauseReason;
            blockedReason?: string;
            nextWakeAt?: number;
            lastOutput?: string;
            summary?: string;
            now?: number;
        },
        binding?: RuntimeCallerBinding,
    ): AutopilotMission {
        const now = input.now ?? Date.now();
        const state = readStateForMutation();
        const mission = getOwnedMission(state, accountId, missionId);
        assertActiveFencingLease(mission, input.daemonInstanceId, input.expectedEpoch, now, binding);

        if (mission.status === 'cancelled') {
            throw new AccessError(409, 'mission_cancelled', '已取消的任务不可流转');
        }
        const isWaitSource = mission.status === 'waiting_quota' || mission.status === 'waiting_schedule';
        if (mission.status !== 'running' && !isWaitSource) {
            throw new AccessError(409, 'mission_state_locked', '人工接管、审批挂起、阻塞或已结束的任务必须由登录 Web 控制，运行端令牌不可越权流转');
        }
        if (isWaitSource && input.nextStatus === 'completed') {
            throw new AccessError(409, 'mission_not_running', '等待中的任务必须先恢复运行后才可标记完成');
        }
        if (
            (input.nextStatus === 'waiting_quota' || input.nextStatus === 'waiting_schedule')
            && input.pauseReason !== undefined
            && !RUNTIME_WAIT_PAUSE_REASONS.has(input.pauseReason)
        ) {
            throw new AccessError(400, 'invalid_wait_pause_reason', '等待态仅允许使用运行端配额/节流等待原因');
        }
        mission.status = input.nextStatus;
        if (input.nextStatus === 'paused' || input.nextStatus === 'waiting_quota' || input.nextStatus === 'waiting_schedule') {
            mission.pauseReason = input.pauseReason;
        } else {
            mission.pauseReason = undefined;
        }
        if (input.nextStatus === 'blocked') {
            mission.blockedReason = scrubMissionDisplayText(input.blockedReason || input.summary || 'Mission blocked', 500);
        } else {
            mission.blockedReason = undefined;
        }
        if (typeof input.nextWakeAt === 'number' && Number.isFinite(input.nextWakeAt) && input.nextWakeAt > 0) {
            const requestedWakeAt = Math.trunc(input.nextWakeAt);
            if (isWaitSource && typeof mission.schedule.nextRunAt === 'number' && requestedWakeAt < mission.schedule.nextRunAt) {
                throw new AccessError(409, 'wake_rewind_forbidden', '等待态任务禁止将下次唤醒时间前拨，仅允许延后');
            }
            mission.schedule = { ...mission.schedule, nextRunAt: requestedWakeAt };
        }
        if (typeof input.lastOutput === 'string') {
            mission.lastOutput = scrubMissionDisplayText(input.lastOutput, MAX_MISSION_LAST_OUTPUT_CHARS);
        }
        if (input.nextStatus === 'completed') {
            mission.lease = null;
        }
        mission.updatedAt = now;
        appendJournal(mission, {
            at: now,
            kind: `status_${input.nextStatus}`,
            summary: input.summary || `Status transitioned to ${input.nextStatus}`,
        });
        return commitMissionState(state, missionId);
    },

    /** Web-only (Tier-A Linux bwrap only): generates or rotates the HMAC webhook secret for a mission. */
    rotateWebhookSecret(accountId: string, missionId: string, now = Date.now()): { mission: AutopilotMission; webhookSecret: string } {
        const state = readStateForMutation();
        const mission = getOwnedMission(state, accountId, missionId);
        enforceIsolationTierPolicy(effectiveIsolationTier(mission), mission.autonomyLevel, { ...mission.schedule, webhookEnabled: true });
        const secret = randomBytes(32).toString('hex');
        const secrets = readWebhookSecrets();
        secrets[missionId] = secret;
        writeWebhookSecrets(secrets);
        mission.schedule = { ...mission.schedule, webhookEnabled: true };
        mission.updatedAt = now;
        appendJournal(mission, { at: now, kind: 'webhook_secret_rotated', summary: 'Webhook HMAC secret rotated via Web' });
        return { mission: commitMissionState(state, missionId), webhookSecret: secret };
    },

    /**
     * External HMAC-signed webhook wakeup:
     * - Strictly requires Tier-A Linux bwrap + `schedule.webhookEnabled` + prior Web start + `waiting_schedule`.
     * - Forces `autonomyLevel: 'conservative'` and wraps payload in `<external-webhook-event>` untrusted framing.
     * - Never overwrites mission scope, goal, or budget.
     */
    triggerWebhook(
        missionId: string,
        rawBody: string,
        signatureHeader: string | undefined,
        now = Date.now(),
    ): { mission: AutopilotMission; framedEvent: string } {
        if (!MISSION_ID_RE.test(missionId)) {
            throw new AccessError(400, 'invalid_mission_id', '任务 ID 格式无效');
        }
        const secrets = readWebhookSecrets();
        const secret = Object.prototype.hasOwnProperty.call(secrets, missionId) ? secrets[missionId] : undefined;
        if (!secret) {
            throw new AccessError(404, 'webhook_not_configured', '未找到已启用的任务 Webhook');
        }
        const rawSig = typeof signatureHeader === 'string' ? signatureHeader.trim() : '';
        const providedHex = rawSig.startsWith('sha256=') ? rawSig.slice(7).trim().toLowerCase() : '';
        const expectedHex = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
        if (!providedHex || !safeHexEqual(providedHex, expectedHex)) {
            throw new AccessError(401, 'invalid_webhook_signature', 'Webhook HMAC 签名校验失败');
        }

        const state = readStateForMutation();
        const mission = state.missions[missionId];
        if (!mission) {
            throw new AccessError(404, 'mission_not_found', '未找到对应自主推进任务');
        }
        if (!mission.startedViaWebAt || mission.status === 'draft') {
            throw new AccessError(403, 'draft_requires_web_start', '草稿任务必须先由登录 Web 手动启动');
        }
        enforceIsolationTierPolicy(effectiveIsolationTier(mission), mission.autonomyLevel, { ...mission.schedule, webhookEnabled: true });
        if (!mission.schedule.webhookEnabled) {
            throw new AccessError(403, 'webhook_not_enabled', '该任务未启用 Webhook 触发');
        }
        if (mission.status !== 'waiting_schedule') {
            throw new AccessError(409, 'mission_not_waiting', '任务当前不处于等待 Webhook 唤醒态');
        }
        if (mission.pauseReason && !RUNTIME_WAIT_PAUSE_REASONS.has(mission.pauseReason)) {
            throw new AccessError(409, 'mission_requires_web_resume', '该暂停状态必须由登录 Web 手动恢复，Webhook 不可自动唤醒');
        }
        if (typeof mission.schedule.nextRunAt === 'number' && now < mission.schedule.nextRunAt) {
            throw new AccessError(409, 'wake_too_early', '任务正处于防自动化冷却或错峰等待窗口，暂不可由 Webhook 提前唤醒');
        }
        assertConcurrencyHeadroom(state, mission.accountId, missionId);

        const framedEvent = frameUntrustedWebhookPayload(rawBody);
        mission.autonomyLevel = 'conservative';
        mission.status = 'running';
        mission.pauseReason = undefined;
        if (mission.schedule.nextRunAt !== undefined) {
            mission.schedule = { ...mission.schedule, nextRunAt: undefined };
        }
        mission.updatedAt = now;
        appendJournal(mission, {
            at: now,
            kind: 'woken_by_webhook',
            summary: scrubMissionDisplayText(`Webhook event received: ${framedEvent}`, 500),
        });
        return { mission: commitMissionState(state, missionId), framedEvent };
    },

    /** Optional Morning Brief summarizing recent overnight missions for the signed-in account. */
    buildMorningBrief(accountId: string, windowHours = 24, now = Date.now()): MissionMorningBrief {
        const clampedHours = Math.max(1, Math.min(168, Math.trunc(windowHours)));
        const cutoff = now - clampedHours * 3600_000;
        const owned = this.listForAccount(accountId).filter((m) => m.updatedAt >= cutoff);
        let completed = 0;
        let awaitingApproval = 0;
        let running = 0;
        let blockedOrPaused = 0;
        let totalTurns = 0;
        let totalTokens = 0;

        const items = owned.map((m) => {
            if (m.status === 'completed') completed += 1;
            else if (m.status === 'awaiting_approval') awaitingApproval += 1;
            else if (m.status === 'running') running += 1;
            else if (m.status === 'blocked' || m.status === 'paused' || m.status === 'waiting_quota') blockedOrPaused += 1;
            totalTurns += m.budget.usedTurns;
            totalTokens += m.budget.usedTotalTokens;
            return {
                missionId: m.id,
                title: m.title,
                status: m.status,
                usedTurns: m.budget.usedTurns,
                usedTotalTokens: m.budget.usedTotalTokens,
                hasPendingApproval: m.pendingApproval?.grantState === 'pending',
                modifiedTestFilesCount: m.modifiedTestFiles.length,
                requireCrossModelReview: m.requireCrossModelReview,
                ...(m.lastOutput ? { lastOutput: scrubMissionDisplayText(m.lastOutput, 300) } : {}),
                updatedAt: m.updatedAt,
            };
        });

        return {
            generatedAt: now,
            windowHours: clampedHours,
            summary: {
                total: owned.length,
                completed,
                awaitingApproval,
                running,
                blockedOrPaused,
                totalTurns,
                totalTokens,
            },
            items,
        };
    },
};
