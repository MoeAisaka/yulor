import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '@/storage/db';
import { lmcAuth } from '../auth';
import { activityCache } from '@/app/presence/sessionCache';
import { buildSessionActivityEphemeral, buildUpdateSessionUpdate, eventRouter } from '@/app/events/eventRouter';
import { allocateUserSeq } from '@/storage/seq';
import { randomKeyNaked } from '@/utils/randomKeyNaked';
import { log } from '@/utils/log';
import { ACCOUNT_ROLE_RANK, AccessError, type AccountRole } from './policy';
import { isConfidentialSession, isConfidentialSessionTag } from './confidentialSession';
import { accessTransaction } from './transaction';
import { decryptResourceJson, encryptResourceJson } from './resourceCrypto';
import { sharedActionTarget } from './execution';
import { dispatchSharedDeviceRun, requireMachineExecution } from './deviceRuns';
import { memberPolicyStore } from './memberPolicies';
import { getLiveSessionRuntimeState } from './userTelemetry';
import { collectControlPlaneServerHealth } from './serverHealth';

const idParamsSchema = z.object({ id: z.string().regex(/^[\w-]{1,191}$/) });

export interface AdminMachineSessionItem {
    sessionId: string;
    accountId: string;
    username: string | null;
    adminNote: string | null;
    role: string;
    title: string | null;
    isCustomTitle: boolean;
    isOwnerSession: boolean;
    isSelf: boolean;
    engine: string | null;
    version: string | null;
    stale: boolean;
    busy: boolean;
    refreshPending?: boolean;
    unstartedNative?: boolean;
    online: boolean;
    rssBytes: number;
    lastActiveAt: number;
    createdAt: number;
}

export interface AdminMachineSessionsSnapshot {
    machineId: string;
    machineName: string | null;
    machineVersion: string | null;
    online: boolean;
    totalActive: number;
    staleCount: number;
    busyCount: number;
    ownerActive: number;
    sharedActive: number;
    sessions: AdminMachineSessionItem[];
}

function normalizeVersion(v: unknown): string | null {
    if (typeof v !== 'string') return null;
    const trimmed = v.trim();
    return trimmed ? trimmed : null;
}

function normalizeEngine(meta: Record<string, unknown> | null, fallback?: string | null): string | null {
    const raw = typeof meta?.flavor === 'string' && meta.flavor.trim()
        ? meta.flavor.trim()
        : (typeof fallback === 'string' && fallback.trim() ? fallback.trim() : null);
    return raw;
}

export function resolveAdminSessionTitle(meta: Record<string, unknown> | null): { title: string | null; isCustomTitle: boolean } {
    if (!meta) return { title: null, isCustomTitle: false };
    const customName = typeof meta.customName === 'string' ? meta.customName.trim() : '';
    if (customName) return { title: customName.slice(0, 200), isCustomTitle: true };
    const summaryObj = meta.summary && typeof meta.summary === 'object' ? (meta.summary as Record<string, unknown>) : null;
    const summaryText = typeof summaryObj?.text === 'string' ? summaryObj.text.trim() : '';
    if (summaryText) return { title: summaryText.slice(0, 200), isCustomTitle: false };
    const metaName = typeof meta.name === 'string' ? meta.name.trim() : '';
    if (metaName) return { title: metaName.slice(0, 200), isCustomTitle: false };
    return { title: null, isCustomTitle: false };
}

async function requireActiveAdmin(request: { userId: string; runtimeScope?: unknown; authKind?: unknown }) {
    if (request.runtimeScope || request.authKind === 'session') {
        throw new AccessError(403, 'runtime_scope_forbidden', '会话级令牌无权访问管理员运维接口');
    }
    const actor = await db.account.findUnique({
        where: { id: request.userId },
        select: { id: true, role: true, enabled: true },
    });
    if (!actor?.enabled || (actor.role !== 'admin' && actor.role !== 'co_admin')) {
        throw new AccessError(403, 'admin_required', '需要管理员权限');
    }
    return actor;
}

async function decryptJsonSafe(
    accountId: string,
    ownerKey: Uint8Array | Buffer | null | undefined,
    ciphertext: string | null | undefined,
): Promise<Record<string, unknown> | null> {
    if (!ownerKey || !ciphertext) return null;
    try {
        const parsed = await db.$transaction((tx) => lmcAuth.withResourceKey(
            tx,
            { accountId, ownerKey: new Uint8Array(ownerKey), keyMode: 'sealed' },
            (key) => decryptResourceJson(key, ciphertext),
        ));
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : null;
    } catch {
        return null;
    }
}

export async function loadAdminMachineSessionsSnapshot(
    machineId: string,
    actorUserId: string,
    actorRole: 'admin' | 'co_admin' = 'admin',
): Promise<AdminMachineSessionsSnapshot> {
    const machine = await db.machine.findUnique({
        where: { id: machineId },
        select: {
            id: true,
            accountId: true,
            active: true,
            metadata: true,
            daemonState: true,
            dataEncryptionKey: true,
        },
    });
    if (!machine) {
        throw new AccessError(404, 'machine_not_found', '设备不存在');
    }

    const [machineMeta, daemonState] = await Promise.all([
        decryptJsonSafe(machine.accountId, machine.dataEncryptionKey, machine.metadata),
        decryptJsonSafe(machine.accountId, machine.dataEncryptionKey, machine.daemonState),
    ]);

    const machineVersion = normalizeVersion(machineMeta?.happyCliVersion)
        ?? normalizeVersion(machineMeta?.version)
        ?? normalizeVersion(daemonState?.startedWithCliVersion)
        ?? normalizeVersion(daemonState?.version);
    const machineName = typeof machineMeta?.host === 'string' && machineMeta.host.trim()
        ? machineMeta.host.trim()
        : null;
    const daemonSessionRss: Record<string, number> = {};
    const rawResSessions = (daemonState?.resources as Record<string, unknown> | undefined)?.sessions;
    if (rawResSessions && typeof rawResSessions === 'object' && !Array.isArray(rawResSessions)) {
        for (const [sid, info] of Object.entries(rawResSessions as Record<string, unknown>)) {
            const rss = (info as { rssBytes?: unknown } | null)?.rssBytes;
            if (typeof rss === 'number' && Number.isFinite(rss) && rss > 0) {
                daemonSessionRss[sid] = Math.round(rss);
            }
        }
    }

    const [sharedRuns, ownerSessions] = await Promise.all([
        db.lmcDeviceRun.findMany({
            where: { machineId },
            select: { sessionId: true, accountId: true, engine: true, state: true },
        }),
        db.session.findMany({
            where: { accountId: machine.accountId, active: true },
            select: {
                id: true,
                accountId: true,
                tag: true,
                active: true,
                metadata: true,
                dataEncryptionKey: true,
                lastActiveAt: true,
                createdAt: true,
            },
            take: 300,
        }),
    ]);

    const sharedRunBySessionId = new Map(sharedRuns.map((r) => [r.sessionId, r]));
    const sharedSessionIds = Array.from(sharedRunBySessionId.keys());
    const sharedSessions = sharedSessionIds.length > 0
        ? await db.session.findMany({
            where: { id: { in: sharedSessionIds }, active: true },
            select: {
                id: true,
                accountId: true,
                tag: true,
                active: true,
                metadata: true,
                dataEncryptionKey: true,
                lastActiveAt: true,
                createdAt: true,
            },
        })
        : [];

    const candidateMap = new Map<string, {
        id: string;
        accountId: string;
        tag: string;
        metadata: string;
        dataEncryptionKey: Uint8Array | Buffer | null;
        lastActiveAt: Date;
        createdAt: Date;
        run?: { sessionId: string; accountId: string; engine: string; state: string };
    }>();

    for (const s of sharedSessions) {
        candidateMap.set(s.id, { ...s, run: sharedRunBySessionId.get(s.id) });
    }
    for (const s of ownerSessions) {
        if (!candidateMap.has(s.id)) {
            candidateMap.set(s.id, { ...s });
        }
    }

    const candidates = Array.from(candidateMap.values());
    const accountIds = Array.from(new Set(candidates.map((c) => c.accountId)));
    const [accounts, policyMap] = accountIds.length > 0
        ? await Promise.all([
            db.account.findMany({
                where: { id: { in: accountIds } },
                select: { id: true, username: true, role: true, enabled: true },
            }),
            Promise.resolve(memberPolicyStore.list(accountIds)),
        ])
        : [[], {} as Record<string, { adminNote?: string | null } | undefined>];
    const accountById = new Map(accounts.map((a) => [a.id, a]));

    const now = Date.now();
    const sessions: AdminMachineSessionItem[] = [];

    const canManageTargetRole = (viewerRole: AccountRole, targetRole: AccountRole, isSelf: boolean): boolean => {
        if (viewerRole === 'admin' || isSelf) return true;
        return (ACCOUNT_ROLE_RANK[viewerRole] ?? 0) > (ACCOUNT_ROLE_RANK[targetRole] ?? 0);
    };

    for (const c of candidates) {
        const acct = accountById.get(c.accountId);
        const targetRole = (acct?.role as AccountRole) ?? 'member';
        const isSelf = c.accountId === actorUserId;
        // Strictly enforce 4-tier hierarchy (admin > executive > co_admin > member) BEFORE decrypting metadata or reading runtime state.
        // Full `admin` is completely unrestricted (can inspect & troubleshoot any member's confidential sessions); co_admin stays isolated.
        if (!canManageTargetRole(actorRole, targetRole, isSelf)) {
            continue;
        }
        if (actorRole !== 'admin' && !isSelf && isConfidentialSessionTag(c.tag)) {
            continue;
        }
        const meta = await decryptJsonSafe(c.accountId, c.dataEncryptionKey, c.metadata);
        if (actorRole !== 'admin' && !isSelf && isConfidentialSession({ tag: c.tag, metadata: meta })) {
            continue;
        }
        const isShared = Boolean(c.run);
        if (!isShared) {
            // Host owner's sessions span multiple machines; include only those on this machineId.
            const metaMachineId = typeof meta?.machineId === 'string' ? meta.machineId.trim() : '';
            if (metaMachineId !== machineId) continue;
        }
        const version = normalizeVersion(meta?.version);
        const engine = normalizeEngine(meta, c.run?.engine ?? null);
        const live = getLiveSessionRuntimeState(c.id, now);
        const rssBytes = live.rssBytes > 0 ? live.rssBytes : (daemonSessionRss[c.id] ?? 0);
        const stale = Boolean(machineVersion && version && version !== machineVersion);
        const { title, isCustomTitle } = resolveAdminSessionTitle(meta);
        const cfgState = typeof meta?.sessionConfigState === 'string' ? meta.sessionConfigState : null;
        const refreshPending = cfgState === 'queued' || cfgState === 'refreshing' || cfgState === 'verifying';
        const unstartedNative = meta?.claudeNativeActive === true
            && !(typeof meta?.claudeSessionId === 'string' && meta.claudeSessionId.trim().length > 0);
        sessions.push({
            sessionId: c.id,
            accountId: c.accountId,
            username: acct?.username ?? null,
            adminNote: policyMap[c.accountId]?.adminNote ?? null,
            role: acct?.role ?? 'member',
            title,
            isCustomTitle,
            isOwnerSession: !isShared,
            isSelf: c.accountId === actorUserId,
            engine,
            version,
            stale,
            busy: live.thinking,
            refreshPending,
            unstartedNative,
            online: live.online || Boolean(daemonSessionRss[c.id]),
            rssBytes,
            lastActiveAt: c.lastActiveAt.getTime(),
            createdAt: c.createdAt.getTime(),
        });
    }

    sessions.sort((a, b) => {
        if (a.stale !== b.stale) return a.stale ? -1 : 1;
        if (a.isOwnerSession !== b.isOwnerSession) return a.isOwnerSession ? -1 : 1;
        return b.lastActiveAt - a.lastActiveAt;
    });

    const staleCount = sessions.filter((s) => s.stale).length;
    const busyCount = sessions.filter((s) => s.busy).length;
    const ownerActive = sessions.filter((s) => s.isOwnerSession).length;
    const sharedActive = sessions.length - ownerActive;

    return {
        machineId: machine.id,
        machineName,
        machineVersion,
        online: machine.active,
        totalActive: sessions.length,
        staleCount,
        busyCount,
        ownerActive,
        sharedActive,
        sessions,
    };
}

export async function adminRefreshSingleSession(
    actorId: string,
    sessionId: string,
    opts: { forceIfBusy?: boolean; actorRole?: 'admin' | 'co_admin' } = {},
): Promise<{ status: 'refreshed' | 'skipped_busy' | 'failed'; kind: 'owner' | 'shared'; error?: string }> {
    const [session, run] = await Promise.all([
        db.session.findUnique({
            where: { id: sessionId },
            select: { id: true, accountId: true, tag: true, active: true, metadata: true, dataEncryptionKey: true },
        }),
        db.lmcDeviceRun.findUnique({ where: { sessionId } }),
    ]);
    if (!session || !session.active) {
        throw new AccessError(404, 'session_not_found', '活跃会话不存在');
    }
    const isSelf = session.accountId === actorId;
    if (opts.actorRole && opts.actorRole !== 'admin' && !isSelf) {
        const owner = await db.account.findUnique({ where: { id: session.accountId }, select: { role: true } });
        const actorRank = ACCOUNT_ROLE_RANK[opts.actorRole] ?? 0;
        const targetRank = ACCOUNT_ROLE_RANK[(owner?.role as AccountRole) ?? 'member'] ?? 0;
        if (actorRank <= targetRank) {
            throw new AccessError(403, 'admin_required', '当前角色无权刷新同级或更高级别账号的会话');
        }
    }
    if (opts.actorRole !== 'admin' && !isSelf) {
        if (isConfidentialSessionTag(session.tag)) {
            throw new AccessError(403, 'confidential_session_isolated', '机密专属会话仅限本人操作');
        }
        const decMeta = await decryptJsonSafe(session.accountId, session.dataEncryptionKey, session.metadata);
        if (isConfidentialSession({ tag: session.tag, metadata: decMeta })) {
            throw new AccessError(403, 'confidential_session_isolated', '机密专属会话仅限本人操作');
        }
    }
    const live = getLiveSessionRuntimeState(sessionId);
    if (live.thinking && !opts.forceIfBusy) {
        return { status: 'skipped_busy', kind: run ? 'shared' : 'owner', error: '会话正在运行回复中，已跳过以防中断' };
    }

    if (run) {
        const prepared = await accessTransaction(async (tx) => {
            const access = await requireMachineExecution(tx, run.accountId, run.machineId, run.engine);
            if (access.machine.accountId !== run.hostOwnerId) {
                throw new AccessError(409, 'device_changed', '设备归属已变化');
            }
            if (['pending', 'claimed'].includes(run.state) && Date.now() - run.updatedAt.getTime() < 90_000) {
                throw new AccessError(409, 'start_in_progress', '会话正在刷新启动中');
            }
            await tx.lmcDeviceRun.update({
                where: { sessionId },
                data: { state: 'pending', launchId: randomUUID(), policyVersion: access.version },
            });
            await tx.lmcAccessAudit.create({
                data: {
                    actorId,
                    kind: 'session',
                    targetId: sessionId,
                    action: 'admin.session.refresh',
                    after: { mode: 'shared', machineId: run.machineId, targetAccountId: run.accountId },
                },
            });
            return { runAccountId: run.accountId, dataEncryptionKey: session.dataEncryptionKey };
        });

        let stoppedOldRunner = false;
        try {
            const oldTarget = await sharedActionTarget(prepared.runAccountId, sessionId, 'killSession');
            if (prepared.dataEncryptionKey) {
                const killParams = await db.$transaction((tx) => lmcAuth.withResourceKey(
                    tx,
                    { accountId: prepared.runAccountId, ownerKey: new Uint8Array(prepared.dataEncryptionKey!), keyMode: 'sealed' },
                    (key) => encryptResourceJson(key, {}),
                ));
                await oldTarget.timeout(4_000).emitWithAck('rpc-request', { method: `${sessionId}:killSession`, params: killParams }).catch(() => {});
                stoppedOldRunner = true;
            }
        } catch {
            // Runner was already offline or disconnected.
        }

        if (stoppedOldRunner) {
            const deadline = Date.now() + 8_000;
            while (Date.now() < deadline) {
                try {
                    await sharedActionTarget(prepared.runAccountId, sessionId, 'killSession');
                    await new Promise((r) => setTimeout(r, 250));
                } catch {
                    break;
                }
            }
            await new Promise((r) => setTimeout(r, 600));
        }

        await dispatchSharedDeviceRun(sessionId, { refresh: true });
        return { status: 'refreshed', kind: 'shared' };
    }

    // Owner direct session: invoke safe configure-session { refreshCli: true } RPC
    if (!session.dataEncryptionKey) {
        return { status: 'failed', kind: 'owner', error: '旧密钥格式会话不支持服务端安全刷新' };
    }
    const target = await sharedActionTarget(session.accountId, sessionId, 'configure-session');
    const params = await db.$transaction((tx) => lmcAuth.withResourceKey(
        tx,
        { accountId: session.accountId, ownerKey: new Uint8Array(session.dataEncryptionKey!), keyMode: 'sealed' },
        (key) => encryptResourceJson(key, { refreshCli: true }),
    ));
    const rawResp = await target.timeout(12_000).emitWithAck('rpc-request', {
        method: `${sessionId}:configure-session`,
        params,
    });
    if (typeof rawResp !== 'string') {
        return { status: 'failed', kind: 'owner', error: '会话未返回有效刷新回执' };
    }
    const dec = await db.$transaction((tx) => lmcAuth.withResourceKey(
        tx,
        { accountId: session.accountId, ownerKey: new Uint8Array(session.dataEncryptionKey!), keyMode: 'sealed' },
        (key) => decryptResourceJson(key, rawResp),
    )) as { status?: unknown; error?: unknown } | null;

    await db.lmcAccessAudit.create({
        data: {
            actorId,
            kind: 'session',
            targetId: sessionId,
            action: 'admin.session.refresh',
            after: { mode: 'owner', targetAccountId: session.accountId, resultStatus: dec?.status ?? null },
        },
    }).catch(() => {});

    if (dec && typeof dec.error === 'string' && dec.error.trim()) {
        return { status: 'failed', kind: 'owner', error: dec.error.trim() };
    }
    return { status: 'refreshed', kind: 'owner' };
}

export async function adminArchiveSession(
    actorId: string,
    sessionId: string,
    opts: { actorRole?: 'admin' | 'co_admin' } = {},
): Promise<{ ok: true; sessionId: string }> {
    const session = await db.session.findUnique({
        where: { id: sessionId },
        select: { id: true, accountId: true, tag: true, active: true, metadata: true, metadataVersion: true, dataEncryptionKey: true },
    });
    if (!session) {
        throw new AccessError(404, 'session_not_found', '会话不存在');
    }
    const isSelf = session.accountId === actorId;
    if (opts.actorRole && opts.actorRole !== 'admin' && !isSelf) {
        const owner = await db.account.findUnique({ where: { id: session.accountId }, select: { role: true } });
        const actorRank = ACCOUNT_ROLE_RANK[opts.actorRole] ?? 0;
        const targetRank = ACCOUNT_ROLE_RANK[(owner?.role as AccountRole) ?? 'member'] ?? 0;
        if (actorRank <= targetRank) {
            throw new AccessError(403, 'admin_required', '当前角色无权归档同级或更高级别账号的会话');
        }
    }
    if (opts.actorRole !== 'admin' && !isSelf) {
        if (isConfidentialSessionTag(session.tag)) {
            throw new AccessError(403, 'confidential_session_isolated', '机密专属会话仅限本人归档');
        }
        const decMeta = await decryptJsonSafe(session.accountId, session.dataEncryptionKey, session.metadata);
        if (isConfidentialSession({ tag: session.tag, metadata: decMeta })) {
            throw new AccessError(403, 'confidential_session_isolated', '机密专属会话仅限本人归档');
        }
    }

    // Best-effort graceful stop of the live CLI runner before deactivating DB state.
    if (session.dataEncryptionKey) {
        try {
            const target = await sharedActionTarget(session.accountId, sessionId, 'killSession');
            const killParams = await db.$transaction((tx) => lmcAuth.withResourceKey(
                tx,
                { accountId: session.accountId, ownerKey: new Uint8Array(session.dataEncryptionKey!), keyMode: 'sealed' },
                (key) => encryptResourceJson(key, {}),
            ));
            await target.timeout(4_000).emitWithAck('rpc-request', { method: `${sessionId}:killSession`, params: killParams }).catch(() => {});
        } catch {
            // Runner already offline.
        }
    }

    await db.session.update({
        where: { id: sessionId },
        data: { active: false, lastActiveAt: new Date() },
    });
    // Best-effort metadata cleanup when archiving an offline/unresponsive session so
    // orphaned queued/refreshing/pendingHandoff/claudeNativeActive flags never linger.
    if (session.dataEncryptionKey && session.metadata) {
        try {
            const latest = await db.session.findUnique({
                where: { id: sessionId },
                select: { metadata: true, metadataVersion: true },
            });
            const meta = latest?.metadata
                ? await decryptJsonSafe(session.accountId, session.dataEncryptionKey, latest.metadata)
                : null;
            if (meta && latest) {
                const cfg = typeof meta.sessionConfigState === 'string' ? meta.sessionConfigState : null;
                const needsCleanup = meta.lifecycleState !== 'archived'
                    || cfg === 'queued' || cfg === 'refreshing' || cfg === 'verifying'
                    || Boolean(meta.pendingHandoff)
                    || meta.claudeNativeActive === true;
                if (needsCleanup) {
                    const nextMeta: Record<string, unknown> = {
                        ...meta,
                        lifecycleState: 'archived',
                        lifecycleStateSince: typeof meta.lifecycleStateSince === 'number' && meta.lifecycleState === 'archived'
                            ? meta.lifecycleStateSince
                            : Date.now(),
                        ...(meta.lifecycleState !== 'archived' ? { archivedBy: 'admin', archiveReason: 'Admin archived' } : {}),
                        ...(meta.claudeNativeActive === true ? { claudeNativeActive: false } : {}),
                    };
                    if (cfg === 'queued' || cfg === 'refreshing' || cfg === 'verifying' || meta.pendingHandoff) {
                        nextMeta.sessionConfigState = 'applied';
                        delete nextMeta.sessionConfigError;
                        delete nextMeta.sessionConfigErrorKind;
                        delete nextMeta.sessionConfigStage;
                        delete nextMeta.sessionConfigRequestedAt;
                        delete nextMeta.sessionConfigUpdatedAt;
                        delete nextMeta.sessionConfigBackgroundWork;
                        delete nextMeta.pendingHandoff;
                    }
                    const encrypted = await db.$transaction((tx) => lmcAuth.withResourceKey(
                        tx,
                        { accountId: session.accountId, ownerKey: new Uint8Array(session.dataEncryptionKey!), keyMode: 'sealed' },
                        (key) => encryptResourceJson(key, nextMeta),
                    ));
                    const nextVersion = latest.metadataVersion + 1;
                    const cas = await db.session.updateMany({
                        where: { id: sessionId, metadataVersion: latest.metadataVersion },
                        data: { metadata: encrypted, metadataVersion: nextVersion },
                    });
                    if (cas.count > 0) {
                        const updSeq = await allocateUserSeq(session.accountId);
                        eventRouter.emitUpdate({
                            userId: session.accountId,
                            payload: buildUpdateSessionUpdate(
                                sessionId,
                                updSeq,
                                randomKeyNaked(12),
                                { value: encrypted, version: nextVersion },
                            ),
                            recipientFilter: { type: 'all-interested-in-session', sessionId },
                        });
                    }
                }
            }
        } catch {
            // Best-effort metadata cleanup only; active=false is already committed.
        }
    }
    await db.lmcDeviceRun.updateMany({
        where: { sessionId },
        data: { state: 'inactive' },
    }).catch(() => {});

    activityCache.clearSessionUpdates(sessionId);
    const sessionActivity = buildSessionActivityEphemeral(sessionId, false, Date.now(), false);
    eventRouter.emitEphemeral({
        userId: session.accountId,
        payload: sessionActivity,
        recipientFilter: { type: 'user-scoped-only' },
    });

    await db.lmcAccessAudit.create({
        data: {
            actorId,
            kind: 'session',
            targetId: sessionId,
            action: 'admin.session.archive',
            after: { targetAccountId: session.accountId },
        },
    }).catch(() => {});

    return { ok: true, sessionId };
}

export function registerAdminOpsRoutes(app: FastifyInstance) {
    // GET /v1/lmc/admin/machines/:id/sessions - Admin per-machine active session governance list
    app.get('/v1/lmc/admin/machines/:id/sessions', {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        try {
            const actor = await requireActiveAdmin(request as any);
            const { id } = idParamsSchema.parse(request.params);
            const snapshot = await loadAdminMachineSessionsSnapshot(id, actor.id, actor.role as 'admin' | 'co_admin');
            return reply.send(snapshot);
        } catch (error) {
            if (error instanceof AccessError) {
                return reply.code(error.status).send({ error: error.message, code: error.code });
            }
            if (error instanceof z.ZodError) {
                return reply.code(400).send({ error: '输入无效' });
            }
            log({ module: 'api', level: 'error' }, `Admin machine sessions fetch failed: ${error}`);
            return reply.code(500).send({ error: '读取设备活跃会话失败' });
        }
    });

    // POST /v1/lmc/admin/sessions/:id/refresh - Admin safe refresh for any single active session
    app.post('/v1/lmc/admin/sessions/:id/refresh', {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        try {
            const actor = await requireActiveAdmin(request as any);
            const { id } = idParamsSchema.parse(request.params);
            const body = z.object({ forceIfBusy: z.boolean().optional() }).optional().parse(request.body);
            const res = await adminRefreshSingleSession(actor.id, id, {
                forceIfBusy: body?.forceIfBusy,
                actorRole: actor.role as 'admin' | 'co_admin',
            });
            return reply.send({ ok: res.status === 'refreshed', sessionId: id, ...res });
        } catch (error) {
            if (error instanceof AccessError) {
                return reply.code(error.status).send({ error: error.message, code: error.code });
            }
            if (error instanceof z.ZodError) {
                return reply.code(400).send({ error: '输入无效' });
            }
            log({ module: 'api', level: 'error' }, `Admin session refresh failed: ${error}`);
            return reply.code(500).send({ error: '刷新会话失败' });
        }
    });

    // POST /v1/lmc/admin/machines/:id/refresh-stale-sessions - Admin batch safe refresh across machine
    app.post('/v1/lmc/admin/machines/:id/refresh-stale-sessions', {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        try {
            const actor = await requireActiveAdmin(request as any);
            const { id: machineId } = idParamsSchema.parse(request.params);
            const body = z.object({
                scope: z.enum(['all', 'owner', 'shared']).default('all'),
                onlyStale: z.boolean().default(true),
                includeBusy: z.boolean().default(false),
                excludeSessionIds: z.array(z.string().min(1).max(191)).max(50).optional(),
            }).optional().parse(request.body) ?? { scope: 'all' as const, onlyStale: true, includeBusy: false };

            const snapshot = await loadAdminMachineSessionsSnapshot(machineId, actor.id, actor.role as 'admin' | 'co_admin');
            const excludeSet = new Set(body.excludeSessionIds ?? []);
            const results: Array<{ sessionId: string; username: string | null; status: string; error?: string }> = [];
            const queue: AdminMachineSessionItem[] = [];
            let skippedCurrent = 0;
            let skippedBusy = 0;

            for (const s of snapshot.sessions) {
                if (excludeSet.has(s.sessionId)) continue;
                if (body.scope === 'owner' && !s.isOwnerSession) continue;
                if (body.scope === 'shared' && s.isOwnerSession) continue;
                if (body.onlyStale && !s.stale) {
                    skippedCurrent += 1;
                    continue;
                }
                if ((s.busy && !body.includeBusy) || s.refreshPending || s.unstartedNative) {
                    skippedBusy += 1;
                    results.push({ sessionId: s.sessionId, username: s.username, status: 'skipped_busy' });
                    continue;
                }
                queue.push(s);
            }

            // Bounded concurrency = 2 to avoid CPU/RAM spikes on shared hosts.
            let cursor = 0;
            let refreshed = 0;
            let failed = 0;
            const workers = Array.from({ length: Math.min(2, queue.length) }, async () => {
                while (cursor < queue.length) {
                    const item = queue[cursor++];
                    try {
                        const out = await adminRefreshSingleSession(actor.id, item.sessionId, {
                            forceIfBusy: body.includeBusy,
                            actorRole: actor.role as 'admin' | 'co_admin',
                        });
                        if (out.status === 'refreshed') refreshed += 1;
                        else if (out.status === 'skipped_busy') skippedBusy += 1;
                        else failed += 1;
                        results.push({
                            sessionId: item.sessionId,
                            username: item.username,
                            status: out.status,
                            ...(out.error ? { error: out.error } : {}),
                        });
                    } catch (err) {
                        failed += 1;
                        results.push({
                            sessionId: item.sessionId,
                            username: item.username,
                            status: 'failed',
                            error: err instanceof Error ? err.message.slice(0, 200) : '刷新失败',
                        });
                    }
                }
            });
            await Promise.all(workers);

            await db.lmcAccessAudit.create({
                data: {
                    actorId: actor.id,
                    kind: 'machine',
                    targetId: machineId,
                    action: 'admin.machine.refresh_stale_sessions',
                    after: {
                        scope: body.scope,
                        onlyStale: body.onlyStale,
                        totalActive: snapshot.totalActive,
                        eligible: queue.length,
                        refreshed,
                        skippedBusy,
                        skippedCurrent,
                        failed,
                    },
                },
            }).catch(() => {});

            return reply.send({
                ok: true,
                machineId,
                machineVersion: snapshot.machineVersion,
                totalActive: snapshot.totalActive,
                eligible: queue.length,
                refreshed,
                skippedBusy,
                skippedCurrent,
                failed,
                results,
            });
        } catch (error) {
            if (error instanceof AccessError) {
                return reply.code(error.status).send({ error: error.message, code: error.code });
            }
            if (error instanceof z.ZodError) {
                return reply.code(400).send({ error: '输入无效' });
            }
            log({ module: 'api', level: 'error' }, `Admin batch refresh failed: ${error}`);
            return reply.code(500).send({ error: '批量刷新旧会话失败' });
        }
    });

    // GET /v1/lmc/admin/server-health - Read-only control-plane host/container health telemetry (admin & co_admin)
    app.get('/v1/lmc/admin/server-health', {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        try {
            await requireActiveAdmin(request as any);
            const health = await collectControlPlaneServerHealth({
                pingDatabase: async () => {
                    await db.$queryRaw`SELECT 1`;
                },
            });
            return reply.send(health);
        } catch (error) {
            if (error instanceof AccessError) {
                return reply.code(error.status).send({ error: error.message, code: error.code });
            }
            log({ module: 'api', level: 'error' }, `Admin server-health probe failed: ${error}`);
            return reply.code(500).send({ error: '读取控制面服务器健康状态失败' });
        }
    });

    // POST /v1/lmc/admin/sessions/:id/archive - Admin safe force-archive of any session
    app.post('/v1/lmc/admin/sessions/:id/archive', {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        try {
            const actor = await requireActiveAdmin(request as any);
            const { id } = idParamsSchema.parse(request.params);
            const res = await adminArchiveSession(actor.id, id, { actorRole: actor.role as 'admin' | 'co_admin' });
            return reply.send(res);
        } catch (error) {
            if (error instanceof AccessError) {
                return reply.code(error.status).send({ error: error.message, code: error.code });
            }
            if (error instanceof z.ZodError) {
                return reply.code(400).send({ error: '输入无效' });
            }
            log({ module: 'api', level: 'error' }, `Admin session archive failed: ${error}`);
            return reply.code(500).send({ error: '归档会话失败' });
        }
    });
}
