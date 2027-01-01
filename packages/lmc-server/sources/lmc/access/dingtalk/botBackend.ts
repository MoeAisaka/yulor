import { randomUUID } from 'node:crypto';
import { botSessionError, caughtBotSessionFailure } from './botSessionFailure';
import { completedDmSources, readTurnAsset } from './botAssets';
import { db } from '@/storage/db';
import { allocateSessionSeqBatch, allocateUserSeq } from '@/storage/seq';
import { randomKeyNaked } from '@/utils/randomKeyNaked';
import { buildNewMessageUpdate, eventRouter } from '@/app/events/eventRouter';
import { isLocalStorage, putLocalFile, s3bucket, s3client } from '@/storage/files';
import { lmcAuth } from '../../auth';
import { createClusterRun } from '../clusterDispatch';
import { loadClusterNodes, resolveClusterAllowedEngines } from '../clusterRuntime';
import { DEFAULT_CLUSTER_POOL_ID } from '../clusterStore';
import { evaluatePromptGuardrails } from '../promptGuardrails';
import { SHARED_MACHINE_ENGINES } from '../policy';
import { prismaDepartmentStore, resolveAccountDepartment, resolveDepartmentFromDeptIds } from './departments';
import { clusterPoolLoadOpts, isMachineInAccountPool, resolveAccountClusterPoolAccess } from '../clusterPools';
import { clusterStore } from '../clusterStore';
import { authorizeDeviceRun, resumeSessionForActor } from '../deviceRuns';
import { sharedActionTarget, requireCollaborationAgent } from '../execution';
import { assertModelSelectionAllowed, isStoredSessionSpecialist, isStoredSessionWorker, memberPolicyStore, resolveEffectiveMemberPolicy } from '../memberPolicies';
import { specialistStore } from '../../specialists/store';
import { enforceEncryptedUserMessageGovernance } from '../messageGovernance';
import { AccessError, type AccountRole } from '../policy';
import { decryptResourceJson, encryptResourceJson } from '../resourceCrypto';
import { botScopeFromSessionMetadata, confidentialScopeFromSessionMetadata } from '../runtimeScope';
import { accessTransaction } from '../transaction';
import { isSessionCurrentlyThinking } from '../userTelemetry';
import { botPermissionMode, type BotAllowedModel, type BotRecentSession, type DingtalkBotBackend } from './botBridge';
import { BOT_MEDIA_MAX_FILES, BOT_MEDIA_MAX_TURN_BYTES, safeGroupMedia, buildBotFileRecord, deriveSessionBlobKey, encryptSessionBlob, newSessionAttachmentRef } from './botMedia';
import type { DingtalkClient } from './client';
import { BOT_ENGINES, type DingtalkBotEngine } from './config';
import { prismaDingtalkRepo } from './repo';

/** Rows read per page, and at most in all, while looking for sessions a member can continue. */
const RECENT_SCAN_PAGE = 40;
const RECENT_SCAN_MAX = 200;
/** How long a resumed session may take to bring its runner online before the member is asked to retry. */
const RUNNER_ONLINE_ATTEMPTS = 30;
const RUNNER_ONLINE_INTERVAL_MS = 500;
/**
 * A runner that takes over a directly owned session skips whatever is in its history when it first
 * reads it, so a message is only posted once that first read is over.
 */
const DIRECT_RUNNER_SETTLE_MS = 1_500;

type SessionMeta = Record<string, unknown>;

/**
 * Where a session answers, read strictly: `null` is an ordinary personal session, and metadata that
 * is not an object or carries a marker nobody can read counts as a group session.
 */
function strictBotScope(meta: unknown): 'dm' | 'group' | null {
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return 'group';
    const marker = (meta as SessionMeta).dingtalkBot;
    if (marker === undefined || marker === null) return null;
    return botScopeFromSessionMetadata(meta)?.botMode ?? 'group';
}

/** A member's own conversation: not a group session, not a delegated worker, not a digital specialist run, not a Reading Room quick-ask or confidential session, not a hidden side chat. */
function isContinuableMeta(meta: SessionMeta | null): meta is SessionMeta {
    const quickAsk = meta && typeof meta.loungeQuickAsk === 'object' && meta.loungeQuickAsk && !Array.isArray(meta.loungeQuickAsk)
        ? (meta.loungeQuickAsk as Record<string, unknown>).mode === 'quick_ask'
        : false;
    return meta !== null
        && strictBotScope(meta) !== 'group'
        && !isStoredSessionWorker(meta)
        && !isStoredSessionSpecialist(meta)
        && !quickAsk
        && !confidentialScopeFromSessionMetadata(meta)
        && meta.isSideChat !== true;
}

function safeSpecialistSessionIds(): Set<string> {
    try {
        return specialistStore.listBoundSessionIds();
    } catch {
        console.warn('[dingtalk-bot] stage=session_list status=0 code=specialist_store_unavailable');
        return new Set();
    }
}

function safeIsSpecialistSession(sessionId: string): boolean {
    try {
        return specialistStore.isSpecialistSession(sessionId);
    } catch {
        console.warn('[dingtalk-bot] stage=session_check status=0 code=specialist_store_unavailable');
        return false;
    }
}

/** The run row is authoritative; a directly owned session only has what its runner wrote. */
function sessionEngine(meta: SessionMeta | null, runEngine?: string | null): DingtalkBotEngine | null {
    const raw = runEngine ?? (typeof meta?.flavor === 'string' ? meta.flavor.trim() : null);
    return BOT_ENGINES.find((engine) => engine === raw) ?? null;
}

function sessionTitleOf(meta: SessionMeta): string | null {
    const summary = meta.summary as { text?: unknown } | null | undefined;
    const title = [meta.customName, summary?.text, meta.name].find((value) => typeof value === 'string' && value.trim());
    return typeof title === 'string' ? title.trim().slice(0, 200) : null;
}

const optionalText = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 128) : null);

/** Models of one engine as a machine reports them: `{ models: [...] }` or a bare list, of ids or objects. */
function readCatalog(raw: unknown): BotAllowedModel[] {
    const list = Array.isArray(raw) ? raw : (raw as { models?: unknown } | null | undefined)?.models;
    if (!Array.isArray(list)) return [];
    return list.flatMap((item): BotAllowedModel[] => {
        const model = (typeof item === 'string' ? { id: item } : item ?? {}) as { id?: unknown; name?: unknown; efforts?: unknown };
        const id = optionalText(model.id);
        if (!id || id.toLowerCase() === 'default') return [];
        const efforts = Array.isArray(model.efforts) ? model.efforts.filter((effort): effort is string => typeof effort === 'string') : [];
        return [{ id, name: optionalText(model.name) ?? id, efforts }];
    });
}

/**
 * Production side of the robot bridge: bindings and accounts in the database, sessions on the
 * compute cluster through the shared dispatch helper, and messages through the same governance,
 * storage and event path a message typed in the web app takes.
 */
/**
 * The account that hosts every unified group session: the first enabled admin, by creation time
 * then id, so the choice is stable across restarts. Null when no admin is enabled.
 */
export async function resolveGroupBotHostAccount(): Promise<string | null> {
    const host = await db.account.findFirst({
        where: { role: 'admin', enabled: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true },
    });
    return host?.id ?? null;
}

/**
 * Nodes a shared group session may run on: the `default` pool, or every cluster node when that
 * pool is empty, so a company-wide group is never tied to one department's private pool.
 */
async function loadGroupSessionNodes() {
    const shared = await loadClusterNodes({ poolId: DEFAULT_CLUSTER_POOL_ID });
    return shared.length > 0 ? { poolId: DEFAULT_CLUSTER_POOL_ID as string | null, nodes: shared } : { poolId: null, nodes: await loadClusterNodes() };
}

export function createDingtalkBotBackend(deps: {
    /** The cached DingTalk client for the current credentials, or null while none are configured. */
    client: () => DingtalkClient | null;
    /** Organisation of the company robot, for storing departments seen in group chats. */
    corpId?: () => string | null;
    listStaff?: DingtalkBotBackend['listStaff'];
    onSuspended?: (accountId: string) => void;
    sleep?: (ms: number) => Promise<void>;
}): DingtalkBotBackend {
    const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }));
    /** Decrypted session metadata, or null when it cannot be read. */
    const readMetadata = async (accountId: string, row: { metadata: string; dataEncryptionKey: Uint8Array | null }): Promise<SessionMeta | null> => {
        const ownerKey = row.dataEncryptionKey;
        if (!ownerKey) return null;
        try {
            const meta = await db.$transaction((tx) => lmcAuth.withResourceKey(
                tx,
                { accountId, ownerKey, keyMode: 'sealed' },
                (key) => decryptResourceJson(key, row.metadata),
            ));
            return meta && typeof meta === 'object' && !Array.isArray(meta) ? meta as SessionMeta : null;
        } catch {
            return null;
        }
    };
    /** Engines the account may drive interactively right now; none for a disabled or unknown account. */
    const interactiveEngines = async (accountId: string): Promise<DingtalkBotEngine[]> => {
        const account = await db.account.findUnique({ where: { id: accountId }, select: { role: true, enabled: true } });
        if (!account?.enabled) return [];
        if (account.role === 'admin') return [...BOT_ENGINES];
        const { workerOnlyEngines } = resolveEffectiveMemberPolicy(accountId, account.role as AccountRole).modelPolicy;
        return BOT_ENGINES.filter((engine) => !workerOnlyEngines.includes(engine));
    };
    /** A disconnected runner may be woken. A legacy runner needs an explicit upgrade. */
    const isRunnerOnline = async (accountId: string, sessionId: string, retryDelayMs?: number): Promise<boolean> => {
        try {
            await requireCollaborationAgent(accountId, sessionId, retryDelayMs);
            return true;
        } catch (error) {
            if (error instanceof AccessError && error.code === 'session_offline') return false;
            throw error;
        }
    };
    const requireSession = async (accountId: string, sessionId: string) => {
        const session = await db.session.findFirst({
            where: { id: sessionId, accountId },
            select: { id: true, metadata: true, dataEncryptionKey: true },
        });
        if (!session?.dataEncryptionKey) throw new AccessError(409, 'session_unavailable', '当前会话不可用，请发送 /new 重新开始。');
        return { id: session.id, metadata: session.metadata, dataEncryptionKey: session.dataEncryptionKey };
    };

    const waitForRunner = async (accountId: string, sessionId: string): Promise<boolean> => {
        for (let attempt = 0; attempt < RUNNER_ONLINE_ATTEMPTS; attempt += 1) {
            if (attempt > 0) await sleep(RUNNER_ONLINE_INTERVAL_MS);
            if (await isRunnerOnline(accountId, sessionId, 0)) return true;
        }
        return false;
    };

    /** Wakes an ended session and returns once its runner can take a message. */
    const wakeSession = async (accountId: string, sessionId: string, opts: { direct: boolean; keepHost?: boolean }): Promise<void> => {
        try {
            await resumeSessionForActor({ actorId: accountId, sessionId, ...(opts.keepHost ? { keepHost: true } : {}) });
        } catch (error) {
            const failure = caughtBotSessionFailure(error);
            if (failure) throw botSessionError(failure);
            // The device supplies the message on resume_failed. Its detail is private to the runner.
            if (error instanceof AccessError && error.code === 'resume_failed') throw botSessionError('session_retry');
            throw error;
        }
        if (!await waitForRunner(accountId, sessionId)) {
            throw new AccessError(409, 'session_starting', '会话仍在启动，请稍等片刻再试。');
        }
        if (opts.direct) await sleep(DIRECT_RUNNER_SETTLE_MS);
    };
    /** What the machine this session lives on can run, or an empty list when it cannot be told. */
    const sessionMachineCatalog = async (accountId: string, sessionId: string, engine: DingtalkBotEngine): Promise<BotAllowedModel[]> => {
        const [session, run] = await Promise.all([
            db.session.findFirst({ where: { id: sessionId, accountId }, select: { metadata: true, dataEncryptionKey: true } }),
            db.lmcDeviceRun.findUnique({ where: { sessionId }, select: { accountId: true, machineId: true, hostOwnerId: true } }),
        ]);
        if (!session || (run && run.accountId !== accountId)) return [];
        const machineId = run?.machineId ?? optionalText((await readMetadata(accountId, session))?.machineId);
        const ownerId = run?.hostOwnerId ?? accountId;
        const machine = machineId ? await db.machine.findUnique({ where: { id: machineId }, select: { accountId: true, metadata: true, dataEncryptionKey: true } }) : null;
        if (!machine || machine.accountId !== ownerId) return [];
        const catalogs = (await readMetadata(ownerId, machine))?.modelCatalogs as Record<string, unknown> | null | undefined;
        return readCatalog(catalogs?.[engine]);
    };

    return {
        listStaff: deps.listStaff,
        async readTurnAsset(input) {
            const session = await requireSession(input.accountId, input.sessionId);
            const meta = await readMetadata(input.accountId, session);
            const marker = meta?.dingtalkBot as { mode?: unknown; conversationId?: unknown } | undefined;
            if (input.groupId ? marker?.mode !== 'group' || marker.conversationId !== input.groupId
                : strictBotScope(meta) === 'group') return null;
            const scopes = input.groupId || !meta ? [] : completedDmSources(input.accountId, input.sessionId,
                specialistStore.listRunsForSourceSession(input.sessionId), id => specialistStore.getSpecialist(id));
            return readTurnAsset({ ...input, directPublication: !input.groupId && input.directPublication }, scopes.map(s => s.scope));
        },
        async findSender(corpId, userId) {
            const row = await db.lmcDingtalkBinding.findUnique({
                where: { corpId_userId: { corpId, userId } },
                include: { account: { select: { id: true, role: true, enabled: true } } },
            });
            if (!row) return null;
            return {
                accountId: row.accountId,
                role: row.account.role as AccountRole,
                enabled: row.account.enabled,
                approvalPending: memberPolicyStore.isApprovalPending(row.accountId),
                unionId: row.unionId,
                offboardedAt: row.offboardedAt,
                lastCheckedAt: row.lastCheckedAt,
            };
        },
        async resolveGroupHost() {
            const accountId = await resolveGroupBotHostAccount();
            if (!accountId) return null;
            const { nodes } = await loadGroupSessionNodes();
            const online = nodes.filter((node) => node.active);
            return {
                accountId,
                availableEngines: SHARED_MACHINE_ENGINES.filter((engine) => online.some((node) => node.cliAvailability[engine] === true)) as DingtalkBotEngine[],
            };
        },
        async lookupEmployee(staffId) {
            const client = deps.client();
            if (!client) return { kind: 'unknown' };
            const live = await client.memberStatus(staffId);
            if (live.kind !== 'active') return live.kind === 'gone' ? { kind: 'gone' } : { kind: 'unknown' };
            const corpId = deps.corpId?.() ?? null;
            const department = corpId
                ? await resolveDepartmentFromDeptIds({ client, corpId, deptIds: live.deptIds, store: prismaDepartmentStore() }).catch(() => null)
                : null;
            return { kind: 'active', name: live.name ?? null, department };
        },
        resolveDepartment: (accountId) => resolveAccountDepartment(accountId),
        async findOwner(accountId) {
            const row = await db.lmcDingtalkBinding.findUnique({
                where: { accountId },
                include: { account: { select: { id: true, role: true, enabled: true } } },
            });
            if (!row) return null;
            return {
                accountId: row.accountId,
                role: row.account.role as AccountRole,
                enabled: row.account.enabled,
                approvalPending: memberPolicyStore.isApprovalPending(row.accountId),
                unionId: row.unionId,
                offboardedAt: row.offboardedAt,
                lastCheckedAt: row.lastCheckedAt,
                corpId: row.corpId,
                userId: row.userId,
            };
        },
        async memberStatus(userId, unionId) {
            const client = deps.client();
            return client ? client.memberStatus(userId, unionId) : { kind: 'unknown' };
        },
        touchChecked: (accountId, at) => prismaDingtalkRepo.touchChecked([accountId], at),
        async suspendForOffboarding(accountId) {
            if (await prismaDingtalkRepo.suspendForOffboarding(accountId, { trigger: 'login' })) deps.onSuspended?.(accountId);
        },
        async resolveAccess(accountId, role) {
            return {
                allowedEngines: (await resolveClusterAllowedEngines(accountId)) as DingtalkBotEngine[],
                policy: resolveEffectiveMemberPolicy(accountId, role),
            };
        },
        /** Only a session whose runner is alive and still permitted is continued. */
        async isSessionUsable(accountId, sessionId, engine, onProbe, context) {
            const connected = async () => {
                const online = await isRunnerOnline(accountId, sessionId);
                onProbe?.(online);
                return online;
            };
            const [session, run] = await Promise.all([
                db.session.findFirst({ where: { id: sessionId, accountId }, select: { active: true, metadata: true, dataEncryptionKey: true } }),
                db.lmcDeviceRun.findUnique({ where: { sessionId }, select: { accountId: true, engine: true, machineId: true } }),
            ]);
            if (!session?.active || !session.dataEncryptionKey) return false;
            if (safeIsSpecialistSession(sessionId)) return false;
            if (!run) {
                // Runs directly on the member's own machine: there is no run row, only the runner's metadata.
                const meta = await readMetadata(accountId, session);
                return context?.mode !== 'group' && isContinuableMeta(meta) && sessionEngine(meta) === engine && await connected();
            }
            if (run.accountId !== accountId || run.engine !== engine) return false;
            // Cluster-backed sessions include both DM and unified group sessions, so do NOT exclude group mode here —
            // only block specialist runs and delegated workers (even if pruned from lmc-specialists.json).
            const meta = await readMetadata(accountId, session);
            if (context) {
                const marker = meta?.dingtalkBot as { mode?: unknown; conversationId?: unknown } | undefined;
                if (!meta || (context.mode === 'group'
                    ? marker?.mode !== 'group' || marker.conversationId !== context.conversationId
                    : !isContinuableMeta(meta))) return false;
            }
            if (meta && (isStoredSessionSpecialist(meta) || isStoredSessionWorker(meta))) return false;
            try {
                await accessTransaction((tx) => authorizeDeviceRun(tx, sessionId));
            } catch (error) {
                // A revoked machine or engine ends the chat's hold on this session; a passing state does not.
                if (error instanceof AccessError && error.status === 403) return false;
                if (!(error instanceof AccessError)) throw error;
            }
            // v2.10.50: a chat left on a machine outside the member's compute pool starts afresh inside it.
            if (clusterStore.getMachineMode(run.machineId) === 'cluster' && clusterStore.hasCustomPools()) {
                const account = await db.account.findUnique({ where: { id: accountId }, select: { role: true } });
                if (!account || !isMachineInAccountPool(run.machineId, await resolveAccountClusterPoolAccess(accountId, account.role))) return false;
            }
            return connected();
        },
        isRunnerOnline: (accountId, sessionId, starting) => starting
            ? waitForRunner(accountId, sessionId) : isRunnerOnline(accountId, sessionId),
        async abortTurn(accountId, sessionId, stillCurrent) {
            const session = await requireSession(accountId, sessionId);
            const target = await sharedActionTarget(accountId, sessionId, 'abort');
            const params = await accessTransaction(async tx => {
                await authorizeDeviceRun(tx, sessionId);
                return lmcAuth.withResourceKey(tx, { accountId, ownerKey: session.dataEncryptionKey, keyMode: 'sealed' },
                    key => encryptResourceJson(key, { reason: '钉钉用户已停止本轮' }));
            });
            // The RPC addresses a session. Never send a delayed abort into a subsequent turn.
            if (!stillCurrent()) return;
            await target.timeout(5_000).emitWithAck('rpc-request', { method: sessionId + ':abort', params });
        },
        isSessionBusy: async (sessionId) => isSessionCurrentlyThinking(sessionId),
        /**
         * Puts a session the member picked under this chat, waking it first when it has ended. Every
         * condition is checked here, whatever the list the member picked from said.
         */
        async attachOrResumeSession({ accountId, sessionId, enqueueWhileBusy }) {
            const [session, run] = await Promise.all([
                db.session.findFirst({ where: { id: sessionId, accountId }, select: { active: true, metadata: true, dataEncryptionKey: true } }),
                db.lmcDeviceRun.findUnique({ where: { sessionId }, select: { accountId: true, engine: true } }),
            ]);
            if (!session || (run && run.accountId !== accountId)) throw new AccessError(404, 'not_found', '这个会话不存在，或不属于你的账号。');
            const meta = await readMetadata(accountId, session);
            if (!isContinuableMeta(meta)) throw new AccessError(403, 'session_not_attachable', '这个会话不能在单聊中续接。');
            if (specialistStore.isSpecialistSession(sessionId)) throw new AccessError(403, 'session_not_attachable', '数字专员任务会话不支持在单聊中续接。');
            const engine = sessionEngine(meta, run?.engine);
            if (!engine || !(await interactiveEngines(accountId)).includes(engine)) {
                throw new AccessError(403, 'engine_forbidden', '你的账号当前不能使用这个会话的引擎。');
            }
            const native = { model: optionalText(meta.modelMode) ?? optionalText(meta.currentModelCode), effort: optionalText(meta.effortLevel) };
            if (session.active) {
                await accessTransaction((tx) => authorizeDeviceRun(tx, sessionId));
                // Marked active but without a runner (a crash not yet noticed): wake it like an ended one.
                if (await isRunnerOnline(accountId, sessionId)) {
                    if (!enqueueWhileBusy && isSessionCurrentlyThinking(sessionId)) throw new AccessError(409, 'session_busy', '这个会话正在执行任务，请等它完成后再续接。');
                    return { sessionId, engine, native };
                }
            }
            await wakeSession(accountId, sessionId, { direct: !run });
            return { sessionId, engine, native };
        },
        /**
         * Wakes the stored session of a group chat, so the group keeps one session. False when it is
         * not that group's ended session, or may not run where it lives any more.
         */
        async resumeGroupSession({ accountId, sessionId, conversationId, engine }) {
            const [session, run] = await Promise.all([
                db.session.findFirst({ where: { id: sessionId, accountId }, select: { active: true, metadata: true, dataEncryptionKey: true } }),
                db.lmcDeviceRun.findUnique({ where: { sessionId }, select: { accountId: true, machineId: true, engine: true } }),
            ]);
            if (!session?.dataEncryptionKey || !run || run.accountId !== accountId || safeIsSpecialistSession(sessionId)) return false;
            if (engine && run.engine !== engine) return false;
            const meta = await readMetadata(accountId, session);
            if (!meta || isStoredSessionSpecialist(meta) || isStoredSessionWorker(meta)) return false;
            const marker = meta.dingtalkBot as { mode?: unknown; conversationId?: unknown } | null | undefined;
            if (marker?.mode !== 'group' || marker.conversationId !== conversationId) return false;
            const account = await db.account.findUnique({ where: { id: accountId }, select: { role: true } });
            if (!account) return false;
            // An admin's own sessions may move to any pool; a group session stays in the shared one.
            const keepHost = account.role === 'admin' && clusterStore.hasCustomPools();
            if (keepHost) {
                const { poolId } = await loadGroupSessionNodes();
                if (poolId !== null && clusterStore.getMachinePoolId(run.machineId) !== poolId) return false;
            }
            if (session.active) {
                try {
                    await accessTransaction(tx => authorizeDeviceRun(tx, sessionId));
                } catch (error) {
                    if (error instanceof AccessError && error.status === 403) return false;
                    throw error;
                }
                if (account.role !== 'admin' && clusterStore.getMachineMode(run.machineId) === 'cluster' && clusterStore.hasCustomPools()
                    && !isMachineInAccountPool(run.machineId, await resolveAccountClusterPoolAccess(accountId, account.role))) return false;
                if (await isRunnerOnline(accountId, sessionId)) return true;
            }
            await wakeSession(accountId, sessionId, { direct: false, keepHost });
            return true;
        },
        /**
         * Models the member may pick in a conversation right now: what the session's machine (or else
         * the compute cluster) reports, cut down by the live interactive policy. Models and engines
         * kept for delegated workers never appear for anyone but admins.
         */
        async listAllowedModels(accountId, role, engine, sessionId) {
            const policy = resolveEffectiveMemberPolicy(accountId, role);
            const permitted = (modelMode: string, effortLevel: string | null): boolean => {
                try {
                    assertModelSelectionAllowed({ role, policy, engine, modelMode, effortLevel, fastMode: null, sessionRole: 'interactive' });
                    return true;
                } catch {
                    return false;
                }
            };
            let catalog = sessionId ? await sessionMachineCatalog(accountId, sessionId, engine) : [];
            if (catalog.length === 0) {
                const access = await resolveAccountClusterPoolAccess(accountId, role);
                const nodes = await loadClusterNodes(clusterPoolLoadOpts(access));
                catalog = nodes.filter((node) => node.active && node.cliAvailability[engine] === true).flatMap((node) => readCatalog(node.modelCatalogs?.[engine]));
            }
            // No machine reports a catalog: the member's own allowlist is all that is known.
            if (catalog.length === 0) catalog = (policy.modelPolicy.allowedModels[engine] ?? []).map((id) => ({ id, name: id, efforts: [] }));
            const byId = new Map<string, BotAllowedModel>();
            for (const model of catalog) {
                if (byId.has(model.id) || !permitted(model.id, null)) continue;
                byId.set(model.id, { ...model, efforts: model.efforts.filter((effort) => permitted(model.id, effort)) });
            }
            return [...byId.values()];
        },
        async createSession(input) {
            const result = await createClusterRun({
                actor: { userId: input.accountId, role: input.role },
                sessionRole: 'interactive',
                request: {
                    requestId: randomUUID(),
                    engine: input.routing.engine,
                    title: input.title,
                    ...(input.routing.model ? { modelMode: input.routing.model } : {}),
                    ...(input.routing.effort ? { effortLevel: input.routing.effort } : {}),
                    ...(input.routing.fastMode ? { fastMode: true } : {}),
                    // Autonomous mode is derived here from the chat type, not taken on trust: a group
                    // session never gets it, whatever the caller passed.
                    ...(input.permissionMode && input.botContext.mode === 'dm' && !input.sharedGroup
                        ? { permissionMode: botPermissionMode(false, input.routing.engine) }
                        : {}),
                },
                botContext: input.botContext,
                // Only a shared group session leaves the actor's own pool, and only for the shared one.
                ...(input.sharedGroup && input.botContext.mode === 'group' ? { poolId: (await loadGroupSessionNodes()).poolId } : {}),
            });
            return { sessionId: result.sessionId };
        },
        async findLegacyDelivery(deliveryId) {
            // Only pre-checkpoint journals need a cross-session lookup. IDs are generated
            // by the journal, never taken from the sender or callback body.
            const prior = await db.sessionMessage.findFirst({
                where: { localId: deliveryId }, select: { sessionId: true, session: { select: { accountId: true } } },
            });
            return prior ? { sessionId: prior.sessionId, accountId: prior.session.accountId } : null;
        },
        async hasPostedDelivery(accountId, sessionId, deliveryId) {
            return !!await db.sessionMessage.findFirst({
                where: { sessionId, localId: deliveryId, session: { accountId } }, select: { id: true },
            });
        },
        async postUserMessage(input) {
            // A shared group session runs on an admin account, whose own prompt review is off: what a
            // group member typed is reviewed at the strict member level before anything else happens.
            if (input.strictReview) {
                const decision = evaluatePromptGuardrails({ text: input.strictReview.text, level: 'strict', engine: input.strictReview.engine, actorRole: 'member' });
                if (decision.blocked) throw new AccessError(403, 'prompt_blocked', decision.message ?? '这条消息未通过内容安全检查，请调整后重试。');
            }
            const session = await requireSession(input.accountId, input.sessionId);
            // Same gate a web message passes: the member must still be allowed on that machine and engine.
            await accessTransaction((tx) => authorizeDeviceRun(tx, input.sessionId));
            const ciphertext = await db.$transaction((tx) => lmcAuth.withResourceKey(
                tx,
                { accountId: input.accountId, ownerKey: session.dataEncryptionKey, keyMode: 'sealed' },
                (key) => encryptResourceJson(key, input.record),
            ));
            // Prompt and model governance first; a refused message is never stored.
            await enforceEncryptedUserMessageGovernance({
                accountId: input.accountId,
                sessionId: input.sessionId,
                sessionMetadata: session.metadata,
                sessionDataEncryptionKey: session.dataEncryptionKey,
                ciphertexts: [ciphertext],
                requireUserRole: true,
            });
            const message = await db.$transaction(async (tx) => {
                const [seq] = await allocateSessionSeqBatch(input.sessionId, 1, tx);
                if (input.specialistRunId && !await tx.session.findFirst({
                    where: { id: input.sessionId, accountId: input.accountId, tag: 'specialist:' + input.specialistRunId, account: { enabled: true } },
                    select: { id: true },
                })) throw new AccessError(409, 'specialist_session_changed', '专员会话已变更');
                return tx.sessionMessage.create({
                    data: { sessionId: input.sessionId, localId: input.record.localKey, seq, content: { t: 'encrypted', c: ciphertext } },
                });
            });
            eventRouter.emitUpdate({
                userId: input.accountId,
                payload: buildNewMessageUpdate(message, input.sessionId, await allocateUserSeq(input.accountId), randomKeyNaked(12)),
                recipientFilter: { type: 'all-interested-in-session', sessionId: input.sessionId },
            });
            return { seq: message.seq };
        },
        /**
         * Stores approved inbound files as session attachments, the way the web app
         * does: encrypted with the session's blob key, kept at `sessions/<sid>/attachments/<uuid>.enc`
         * and announced by an encrypted `file` event. The bytes are written outside any transaction.
         */
        async postAttachments(input) {
            const session = await requireSession(input.accountId, input.sessionId);
            // Same gate a web message passes: the member must still be allowed on that machine and engine.
            await accessTransaction((tx) => authorizeDeviceRun(tx, input.sessionId));
            const sealed = await db.$transaction((tx) => lmcAuth.withResourceKey(
                tx,
                { accountId: input.accountId, ownerKey: session.dataEncryptionKey, keyMode: 'sealed' },
                (key) => {
                    let meta: unknown;
                    try { meta = decryptResourceJson(key, session.metadata); } catch { meta = null; }
                    const group = input.companyGroup;
                    const marker = (meta as SessionMeta | null)?.dingtalkBot as { mode?: unknown; conversationId?: unknown } | undefined;
                    if (group) {
                        if (marker?.mode !== 'group' || !group.conversationId || marker.conversationId !== group.conversationId
                            || input.files.length > BOT_MEDIA_MAX_FILES || !input.files.every(safeGroupMedia)
                            || input.files.reduce((sum, file) => sum + file.bytes.length, 0) > BOT_MEDIA_MAX_TURN_BYTES)
                            throw new AccessError(403, 'attachments_forbidden', '当前群会话不能接收此附件。');
                        if (isLocalStorage()) throw new AccessError(503, 'group_storage_unavailable', '群附件需要加密对象存储，请联系管理员配置。');
                        const decision = evaluatePromptGuardrails({ text: group.text, engine: group.engine, level: 'strict', actorRole: 'member' });
                        if (decision.blocked) throw new AccessError(403, 'prompt_blocked', '这条消息未通过内容安全检查。');
                    } else if (strictBotScope(meta) === 'group') {
                        throw new AccessError(403, 'attachments_forbidden', '当前会话不能接收附件。');
                    }
                    const blobKey = deriveSessionBlobKey(key);
                    try {
                        return input.files.map((file) => {
                            const ref = newSessionAttachmentRef(input.sessionId);
                            return {
                                ref,
                                blob: Buffer.from(encryptSessionBlob(file.bytes, blobKey)),
                                ciphertext: encryptResourceJson(key, buildBotFileRecord({ ref, file, size: file.bytes.byteLength, now: Date.now() })),
                            };
                        });
                    } finally {
                        blobKey.fill(0);
                    }
                },
            ));
            for (const item of sealed) {
                if (!input.companyGroup && isLocalStorage()) await putLocalFile(item.ref, item.blob);
                else await s3client.putObject(s3bucket, item.ref, item.blob, item.blob.length);
                const message = await db.$transaction(async (tx) => {
                    const [seq] = await allocateSessionSeqBatch(input.sessionId, 1, tx);
                    return tx.sessionMessage.create({
                        data: { sessionId: input.sessionId, localId: randomUUID(), seq, content: { t: 'encrypted', c: item.ciphertext } },
                    });
                });
                eventRouter.emitUpdate({
                    userId: input.accountId,
                    payload: buildNewMessageUpdate(message, input.sessionId, await allocateUserSeq(input.accountId), randomKeyNaked(12)),
                    recipientFilter: { type: 'all-interested-in-session', sessionId: input.sessionId },
                });
            }
            return { count: sealed.length };
        },
        /**
         * The account's own sessions a member could continue from a single chat, running or ended,
         * newest first. Group sessions, workers, side chats, sessions that cannot be read and engines
         * the member may not drive are left out, so it reads on past them up to a fixed bound.
         */
        async listRecentSessions(accountId, limit) {
            const wanted = Math.max(1, Math.min(20, Math.floor(limit)));
            const engines = await interactiveEngines(accountId);
            const recent: BotRecentSession[] = [];
            if (engines.length === 0) return recent;
            const specialistSessionIds = safeSpecialistSessionIds();
            for (let skip = 0; skip < RECENT_SCAN_MAX; skip += RECENT_SCAN_PAGE) {
                const rows = await db.session.findMany({
                    where: { accountId },
                    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
                    skip,
                    take: RECENT_SCAN_PAGE,
                    select: { id: true, active: true, updatedAt: true, metadata: true, dataEncryptionKey: true },
                });
                const runs = rows.length === 0 ? [] : await db.lmcDeviceRun.findMany({
                    where: { sessionId: { in: rows.map((row) => row.id) } },
                    select: { sessionId: true, accountId: true, engine: true },
                });
                const runOf = new Map(runs.map((run) => [run.sessionId, run]));
                for (const row of rows) {
                    if (specialistSessionIds.has(row.id)) continue;
                    const run = runOf.get(row.id);
                    if (run && run.accountId !== accountId) continue;
                    const meta = await readMetadata(accountId, row);
                    if (!isContinuableMeta(meta)) continue;
                    const engine = sessionEngine(meta, run?.engine);
                    if (!engine || !engines.includes(engine)) continue;
                    recent.push({ sessionId: row.id, title: sessionTitleOf(meta), active: row.active, engine, updatedAt: row.updatedAt.getTime() });
                    if (recent.length >= wanted) return recent;
                }
                if (rows.length < RECENT_SCAN_PAGE) break;
            }
            return recent;
        },
        async openSessionReader(accountId, sessionId) {
            const session = await requireSession(accountId, sessionId);
            // One unwrap per turn instead of one per streamed message; the copy is wiped on close.
            const key = await db.$transaction((tx) => lmcAuth.withResourceKey(
                tx,
                { accountId, ownerKey: session.dataEncryptionKey, keyMode: 'sealed' },
                (sessionKey) => new Uint8Array(sessionKey),
            ));
            return {
                decrypt: (ciphertext) => decryptResourceJson(key, ciphertext),
                close: () => { key.fill(0); },
            };
        },
        subscribe: (sessionId, listener) => eventRouter.subscribeSessionObserver(sessionId, listener),
        async getAppToken() {
            const client = deps.client();
            if (!client) throw new Error('DingTalk credentials unavailable');
            return client.getAppToken();
        },
    };
}
