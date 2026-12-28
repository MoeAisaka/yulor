import { randomUUID } from 'node:crypto';
import { db } from '@/storage/db';
import { Prisma } from '@/generated/client';
import { EventEmitter } from 'node:events';
import { authRevocations, lmcAuth } from '../auth';
import { loadActor } from './accounts';
import { accessTransaction } from './transaction';
import { multiAccountEnabled } from './features';
import { notifyAccountAccessChanged, notifySessionAccessChanged } from './sessionNotifications';
import {
    AccessError,
    canAccess,
    canExecuteMachineEngine,
    canManage,
    resolveAllowedMachineEngines,
    validatePolicyChange,
    type ResourceKind,
    type Policy,
    type Grant,
} from './policy';
import { decryptResourceJson, encryptResourceJson } from './resourceCrypto';
import { sharedActionTarget } from './execution';
import { dispatchSharedDeviceRun } from './deviceRuns';
import {
    drainRevokedMachineSessions,
    hasNonEmptyDrainSummary,
    type MachineRevocationDrainSummary,
    type MachineRevocationScope,
} from './sessionDrain';
import { transferProvenanceStore } from './transferProvenance';
import { isConfidentialSessionTag } from './confidentialSession';

export const sharingChanges = new EventEmitter();
sharingChanges.setMaxListeners(0);
export { multiAccountEnabled } from './features';
type Store = Pick<Prisma.TransactionClient, 'session' | 'machine' | 'project' | 'fileAsset' | 'lmcResourcePolicy' | 'account'>;
async function resourceOwner(kind: ResourceKind, id: string, tx: Store): Promise<string> {
    const select = { accountId: true };
    const resource = kind === 'file' ? await tx.fileAsset.findFirst({ where: { id, state: 'ready' }, select })
        : kind === 'session' ? await tx.session.findUnique({ where: { id }, select })
        : kind === 'machine' ? await tx.machine.findUnique({ where: { id }, select })
        : kind === 'project' ? await tx.project.findUnique({ where: { id }, select }) : null;
    if (!resource) throw new AccessError(404, 'not_found', '资源不存在');
    return resource.accountId;
}
const actions = (value: unknown): string[] => Array.isArray(value) && value.every(v => typeof v === 'string') ? value as string[] : [];
async function policyFor(kind: ResourceKind, resourceId: string, ownerAccountId: string, tx: Store) {
    const stored = await tx.lmcResourcePolicy.findUnique({ where: { kind_resourceId: { kind, resourceId } }, include: { grants: true } });
    if (stored && stored.ownerAccountId !== ownerAccountId) throw new AccessError(409, 'owner_changed', '资源归属已变化，需要重新设置授权');
    const policy: Policy = { ownerAccountId, version: stored?.version ?? 0, adminManaged: stored?.adminManaged ?? false,
        grants: stored?.grants.map(g => ({ accountId: g.accountId, actions: actions(g.actions) })) ?? [] };
    return { policy, stored };
}
export const resourcesService = {
    async list(actorId: string, ownerId: string) {
        const actor = await loadActor(actorId);
        if (actor.id !== ownerId && actor.role !== 'admin') throw new AccessError(403, 'sharing_forbidden', '只能管理自己的资源');
        // Metadata necessary for access management only. No encrypted content/key.
        const [files, sessions, machines, policies] = await Promise.all([
            db.fileAsset.findMany({ where: { accountId: ownerId, state: 'ready' }, select: { id: true, createdAt: true, size: true }, orderBy: { createdAt: 'desc' }, take: 200 }),
            db.session.findMany({ where: { accountId: ownerId }, select: { id: true, tag: true, createdAt: true, updatedAt: true, active: true }, orderBy: { updatedAt: 'desc' }, take: 200 }),
            db.machine.findMany({ where: { accountId: ownerId }, select: { id: true, createdAt: true, updatedAt: true, active: true }, orderBy: { updatedAt: 'desc' }, take: 200 }),
            db.lmcResourcePolicy.findMany({ where: { ownerAccountId: ownerId }, include: { grants: true }, take: 1000 }),
        ]);
        const seenSessionIds = new Set(sessions.map(s => s.id));
        const missingPolicySessionIds = policies
            .filter(p => p.kind === 'session' && p.grants.length > 0 && !seenSessionIds.has(p.resourceId))
            .map(p => p.resourceId);
        const extraSharedSessions = missingPolicySessionIds.length > 0
            ? await db.session.findMany({
                where: { accountId: ownerId, id: { in: missingPolicySessionIds } },
                select: { id: true, tag: true, createdAt: true, updatedAt: true, active: true },
            })
            : [];
        const allSessions = [...sessions, ...extraSharedSessions]
            .filter(s => actor.id === ownerId || !isConfidentialSessionTag(s.tag));
        const policyByKey = new Map(
            policies.map(p => [
                `${p.kind}:${p.resourceId}`,
                {
                    adminManaged: p.adminManaged,
                    grants: p.grants.map(g => ({ accountId: g.accountId, actions: actions(g.actions) })),
                },
            ]),
        );
        const attachPolicy = <T extends { kind: string; id: string }>(item: T) => {
            const p = policyByKey.get(`${item.kind}:${item.id}`);
            return { ...item, adminManaged: p?.adminManaged ?? false, grants: p?.grants ?? [] };
        };
        return [
            ...files.map(f => attachPolicy({ kind: 'file' as const, id: f.id, createdAt: f.createdAt, size: Number(f.size) })),
            ...allSessions.map(s => attachPolicy({ kind: 'session' as const, id: s.id, createdAt: s.createdAt, updatedAt: s.updatedAt, active: s.active, size: null })),
            ...machines.map(m => attachPolicy({ kind: 'machine' as const, id: m.id, createdAt: m.createdAt, updatedAt: m.updatedAt, active: m.active, size: null })),
        ];
    },
    async get(actorId: string, kind: ResourceKind, resourceId: string) {
        const actor = await loadActor(actorId), owner = await resourceOwner(kind, resourceId, db);
        const { policy } = await policyFor(kind, resourceId, owner, db);
        if (actor.id !== owner && actor.role !== 'admin') throw new AccessError(404, 'not_found', '资源不存在');
        const session = kind === 'session' ? await db.session.findUnique({ where: { id: resourceId }, select: { dataEncryptionKey: true, tag: true } }) : null;
        if (session && isConfidentialSessionTag(session.tag)) {
            if (actor.id !== owner) throw new AccessError(404, 'not_found', '资源不存在');
            return {
                ...policy,
                grants: [],
                adminManaged: false,
                kind,
                resourceId,
                canManage: false,
                sharingSupported: false,
                unavailableReason: '高管专属机密会话已锁定权限隔离，禁止共享或转移',
            };
        }
        const machine = kind === 'machine' ? await db.machine.findUnique({ where: { id: resourceId }, select: { dataEncryptionKey: true } }) : null;
        const supported = kind === 'file' || (kind === 'session' && !!session?.dataEncryptionKey) || (kind === 'machine' && !!machine?.dataEncryptionKey);
        return { ...policy, kind, resourceId, canManage: canManage(actor, policy), sharingSupported: supported,
            unavailableReason: supported ? null : kind === 'session' ? '此旧会话使用账号级密钥，须迁移为独立会话密钥后才能共享' : '此资源的执行隔离或密钥分发尚未接通，暂不开放共享' };
    },
    async set(actorId: string, kind: ResourceKind, resourceId: string, input: { version: number; adminManaged: boolean; grants: Grant[] }) {
        const result = await accessTransaction(async tx => {
            const actor = await loadActor(actorId, tx), owner = await resourceOwner(kind, resourceId, tx);
            const { policy } = await policyFor(kind, resourceId, owner, tx);
            validatePolicyChange(actor, policy, input, kind);
            if (kind !== 'file' && kind !== 'session' && kind !== 'machine') throw new AccessError(409, 'sharing_not_ready', '此资源尚未接通共享');
            if (kind === 'machine' && input.grants.some(g => !g.actions.includes('read'))) throw new AccessError(400, 'invalid_actions', '共享设备须包含查看权限');
            if (kind === 'session' && input.grants.some(g => !g.actions.includes('read'))) throw new AccessError(400, 'invalid_actions', '共享会话须包含查看权限');
            const file = kind === 'file' ? await tx.fileAsset.findUniqueOrThrow({ where: { id: resourceId } }) : null;
            const session = kind === 'session' ? await tx.session.findUniqueOrThrow({ where: { id: resourceId } }) : null;
            if (session && isConfidentialSessionTag(session.tag)) {
                if (actor.id !== owner) throw new AccessError(404, 'not_found', '资源不存在');
                if (input.grants.length > 0 || input.adminManaged) {
                    throw new AccessError(403, 'confidential_session_locked', '机密专属会话严禁共享给任何其他成员或交由管理员代管');
                }
            }
            const machine = kind === 'machine' ? await tx.machine.findUniqueOrThrow({ where: { id: resourceId } }) : null;
            if (machine && !machine.dataEncryptionKey && input.grants.length) throw new AccessError(409, 'legacy_key', '设备密钥版本不支持共享，请升级并重新连接');
            if (session && !session.dataEncryptionKey && input.grants.length) throw new AccessError(409, 'legacy_key', '旧会话需要迁移为独立会话密钥后才能共享');
            const grants: Array<Grant & { keyEnvelope: Uint8Array | null }> = [];
            for (const grant of input.grants) {
                const recipient = await tx.account.findUnique({ where: { id: grant.accountId }, select: { enabled: true } });
                if (!recipient?.enabled) throw new AccessError(400, 'invalid_member', '共享对象不存在或已停用');
                let keyEnvelope: Uint8Array | null;
                try { keyEnvelope = kind === 'machine' ? null : await lmcAuth.rewrapResourceKey(tx, file ?? { accountId: owner, ownerKey: session!.dataEncryptionKey!, keyMode: 'sealed' }, grant.accountId); }
                catch { throw new AccessError(409, 'key_unavailable', '无法分发此资源的密钥，原共享设置未改变'); }
                grants.push({ ...grant, keyEnvelope });
            }
            const updated = await tx.lmcResourcePolicy.upsert({ where: { kind_resourceId: { kind, resourceId } },
                create: { kind, resourceId, ownerAccountId: owner, version: 1, adminManaged: input.adminManaged },
                update: { version: { increment: 1 }, adminManaged: input.adminManaged } });
            await tx.lmcResourceGrant.deleteMany({ where: { policyId: updated.id } });
            for (const grant of grants) await tx.lmcResourceGrant.create({ data: { policyId: updated.id, accountId: grant.accountId, actions: grant.actions, keyEnvelope: grant.keyEnvelope ? new Uint8Array(grant.keyEnvelope) : null } });
            if (kind === 'machine' && policy.version > 0) {
                // Preserve live runs for every member who still holds read +
                // execute permission on that run's engine. Only revoked members
                // or explicitly revoked engines remain on the stale policyVersion.
                for (const grant of input.grants) {
                    if (!grant.actions.includes('read')) continue;
                    const allowedEngines = resolveAllowedMachineEngines(grant.actions);
                    if (allowedEngines.length === 0) continue;
                    await tx.lmcDeviceRun.updateMany({
                        where: {
                            machineId: resourceId,
                            hostOwnerId: owner,
                            accountId: grant.accountId,
                            policyVersion: policy.version,
                            engine: { in: allowedEngines },
                        },
                        data: { policyVersion: updated.version },
                    });
                }
            }
            const revokedScopes: MachineRevocationScope[] = [];
            if (kind === 'machine') {
                const nextGrantByAccount = new Map(input.grants.map((g) => [g.accountId, g.actions]));
                for (const prevGrant of policy.grants) {
                    const prevEngines = prevGrant.actions.includes('read')
                        ? resolveAllowedMachineEngines(prevGrant.actions)
                        : [];
                    if (prevEngines.length === 0) continue;
                    const nextActions = nextGrantByAccount.get(prevGrant.accountId) ?? null;
                    const nextEngines = nextActions?.includes('read')
                        ? resolveAllowedMachineEngines(nextActions)
                        : [];
                    const lostEngines = prevEngines.filter((eng) => !nextEngines.includes(eng));
                    if (lostEngines.length > 0) {
                        revokedScopes.push({
                            accountId: prevGrant.accountId,
                            machineId: resourceId,
                            engines: lostEngines,
                        });
                    }
                }
            }
            await tx.lmcAccessAudit.create({ data: { actorId, targetId: resourceId, kind, action: 'sharing.update',
                before: { grants: policy.grants, adminManaged: policy.adminManaged, version: policy.version },
                after: { grants: input.grants, adminManaged: input.adminManaged, version: updated.version } } });
            return { ...input, ownerAccountId: owner, version: updated.version, revokedScopes, affected: Array.from(new Set([owner, ...policy.grants.map(g => g.accountId), ...input.grants.map(g => g.accountId)])) };
        });
        sharingChanges.emit('change', { kind, resourceId, accountIds: result.affected });
        if (kind === 'session') notifySessionAccessChanged(resourceId, result.affected);
        else if (kind === 'machine') notifyAccountAccessChanged(result.affected);
        let drainSummary: MachineRevocationDrainSummary | undefined;
        if (kind === 'machine' && result.revokedScopes.length > 0) {
            const summary = await drainRevokedMachineSessions(actorId, result.revokedScopes).catch(() => null);
            if (hasNonEmptyDrainSummary(summary)) {
                drainSummary = summary!;
            }
        }
        return {
            version: result.version,
            ...(drainSummary ? { drainSummary } : {}),
        };
    },
    async audit(actorId: string, kind: ResourceKind, resourceId: string) {
        await this.get(actorId, kind, resourceId);
        return db.lmcAccessAudit.findMany({ where: { kind, targetId: resourceId }, select: { id: true, actorId: true, action: true, before: true, after: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 50 });
    },
    async transferSession(actorId: string, sessionId: string, targetAccountId: string) {
        const result = await accessTransaction(async tx => {
            const actor = await loadActor(actorId, tx);
            const session = await tx.session.findUnique({ where: { id: sessionId } });
            if (!session) throw new AccessError(404, 'not_found', '会话不存在');
            if (isConfidentialSessionTag(session.tag)) {
                throw new AccessError(403, 'confidential_session_locked', '机密专属会话严禁转移归属');
            }
            const oldOwnerId = session.accountId;
            if (actor.id !== oldOwnerId && actor.role !== 'admin') {
                throw new AccessError(403, 'transfer_forbidden', '只有会话拥有者或管理员可以转移归属');
            }
            if (targetAccountId === oldOwnerId) {
                throw new AccessError(400, 'same_owner', '目标账号已是当前会话拥有者');
            }
            const target = await tx.account.findUnique({
                where: { id: targetAccountId },
                select: { id: true, enabled: true, username: true },
            });
            if (!target?.enabled) throw new AccessError(400, 'invalid_member', '目标账号不存在或已停用');
            if (!session.dataEncryptionKey) {
                throw new AccessError(409, 'legacy_key', '旧会话需要迁移为独立会话密钥后才能转移');
            }

            let newOwnerKey: Uint8Array;
            try {
                newOwnerKey = new Uint8Array(
                    await lmcAuth.rewrapResourceKey(
                        tx,
                        { accountId: oldOwnerId, ownerKey: session.dataEncryptionKey, keyMode: 'sealed' },
                        targetAccountId,
                    ),
                );
            } catch {
                throw new AccessError(409, 'key_unavailable', '无法为目标账号重封装会话密钥');
            }

            const rawMeta = await lmcAuth.withResourceKey(
                tx,
                { accountId: oldOwnerId, ownerKey: session.dataEncryptionKey, keyMode: 'sealed' },
                key => decryptResourceJson(key, session.metadata),
            );
            const metadata = (rawMeta && typeof rawMeta === 'object' && !Array.isArray(rawMeta))
                ? { ...(rawMeta as Record<string, unknown>) }
                : {};

            const machineId = typeof metadata.machineId === 'string' && /^[\w-]{1,191}$/.test(metadata.machineId)
                ? metadata.machineId
                : null;
            const machine = machineId ? await tx.machine.findUnique({ where: { id: machineId } }) : null;
            const isSharedDevice = Boolean(machine && machine.accountId !== targetAccountId);
            const affectedMachineAccounts: string[] = [];

            if (isSharedDevice && machine) {
                if (!machine.dataEncryptionKey) {
                    throw new AccessError(409, 'legacy_machine', '设备密钥版本不支持共享，请升级并重新连接');
                }
                const existingMachinePolicy = await tx.lmcResourcePolicy.findUnique({
                    where: { kind_resourceId: { kind: 'machine', resourceId: machine.id } },
                    include: { grants: true },
                });
                const targetMachineGrant = existingMachinePolicy?.grants.find(g => g.accountId === targetAccountId);
                const targetMachineActions = actions(targetMachineGrant?.actions);
                let machinePolicyVersion = existingMachinePolicy?.version ?? 0;

                const rawFlavor = typeof metadata.flavor === 'string' ? metadata.flavor : 'agy';
                const engine = rawFlavor === 'claude' || rawFlavor === 'codex' || rawFlavor === 'agy' ? rawFlavor : 'agy';

                if (!targetMachineActions.includes('read') || !canExecuteMachineEngine(targetMachineActions, engine)) {
                    if (actor.id !== machine.accountId) {
                        throw new AccessError(409, 'needs_machine_grant', '目标账号尚未获得该设备的运行授权，请先由设备拥有者在设备共享中授权');
                    }
                    const existingEngines = resolveAllowedMachineEngines(targetMachineActions);
                    const nextEngines = Array.from(new Set([...existingEngines, engine]));
                    const nextMachineActions = nextEngines.length >= 3
                        ? ['read', 'execute']
                        : ['read', 'execute', ...nextEngines.map((e) => `execute:${e}`)];
                    const updatedMachinePolicy = await tx.lmcResourcePolicy.upsert({
                        where: { kind_resourceId: { kind: 'machine', resourceId: machine.id } },
                        create: { kind: 'machine', resourceId: machine.id, ownerAccountId: machine.accountId, version: 1, adminManaged: false },
                        update: { version: { increment: 1 } },
                    });
                    machinePolicyVersion = updatedMachinePolicy.version;
                    if (existingMachinePolicy) {
                        // Adding/expanding only targetAccountId's grant must not invalidate
                        // other members' unaffected live runs on this machine.
                        await tx.lmcDeviceRun.updateMany({
                            where: {
                                machineId: machine.id,
                                hostOwnerId: machine.accountId,
                                accountId: { not: targetAccountId },
                                policyVersion: existingMachinePolicy.version,
                            },
                            data: { policyVersion: machinePolicyVersion },
                        });
                    }
                    if (targetMachineGrant) {
                        await tx.lmcResourceGrant.update({
                            where: { policyId_accountId: { policyId: updatedMachinePolicy.id, accountId: targetAccountId } },
                            data: { actions: nextMachineActions },
                        });
                    } else {
                        await tx.lmcResourceGrant.create({
                            data: { policyId: updatedMachinePolicy.id, accountId: targetAccountId, actions: nextMachineActions, keyEnvelope: null },
                        });
                    }
                    await tx.lmcAccessAudit.create({
                        data: {
                            actorId,
                            targetId: machine.id,
                            kind: 'machine',
                            action: 'transfer.machine_grant',
                            after: { accountId: targetAccountId, actions: nextMachineActions, sessionId },
                        },
                    });
                    affectedMachineAccounts.push(
                        machine.accountId,
                        targetAccountId,
                        ...(existingMachinePolicy?.grants.map(g => g.accountId) ?? []),
                    );
                }

                await tx.lmcDeviceRun.upsert({
                    where: { sessionId },
                    create: {
                        sessionId,
                        accountId: targetAccountId,
                        machineId: machine.id,
                        hostOwnerId: machine.accountId,
                        engine,
                        requestId: `transfer:${randomUUID()}`,
                        launchId: randomUUID(),
                        policyVersion: machinePolicyVersion,
                        state: 'inactive',
                    },
                    update: {
                        accountId: targetAccountId,
                        machineId: machine.id,
                        hostOwnerId: machine.accountId,
                        engine,
                        launchId: randomUUID(),
                        policyVersion: machinePolicyVersion,
                        state: 'inactive',
                    },
                });
            } else {
                await tx.lmcDeviceRun.deleteMany({ where: { sessionId } });
            }

            metadata.sharedDevice = isSharedDevice;
            metadata.transferredFromAccountId = oldOwnerId;
            metadata.transferredAt = Date.now();
            transferProvenanceStore.record({
                sessionId,
                sourceAccountId: oldOwnerId,
                sourceIsHostOwner: Boolean(machine && machine.accountId === oldOwnerId),
                targetAccountId,
                sourceWorkspaceDir: typeof metadata.path === 'string' ? metadata.path : null,
                agyConversationId: metadata.agyConversationId,
                claudeSessionId: metadata.claudeSessionId,
                codexThreadId: metadata.codexThreadId,
            });
            const reEncryptedMetadata = await lmcAuth.withResourceKey(
                tx,
                { accountId: targetAccountId, ownerKey: newOwnerKey, keyMode: 'sealed' },
                key => encryptResourceJson(key, metadata),
            );

            const wasActive = Boolean(session.active);
            const machineActive = Boolean(machine?.active);

            await tx.session.update({
                where: { id: sessionId },
                data: {
                    accountId: targetAccountId,
                    projectId: null,
                    dataEncryptionKey: new Uint8Array(newOwnerKey),
                    metadata: reEncryptedMetadata,
                    metadataVersion: { increment: 1 },
                    active: false,
                },
            });

            // Re-assign in-session runtime FileAssets and FileDeliveries so attachments stay intact.
            const runtimeAssets = await tx.fileAsset.findMany({
                where: { accountId: oldOwnerId, runtimeSessionId: sessionId },
            });
            let failedAssetCount = 0;
            for (const asset of runtimeAssets) {
                try {
                    const wrappedAssetKey = await lmcAuth.rewrapResourceKey(tx, asset, targetAccountId);
                    await tx.fileAsset.update({
                        where: { id: asset.id },
                        data: { accountId: targetAccountId, ownerKey: new Uint8Array(wrappedAssetKey), keyMode: 'sealed' },
                    });
                } catch {
                    failedAssetCount += 1;
                }
            }
            await tx.fileDelivery.updateMany({
                where: { accountId: oldOwnerId, sessionId },
                data: { accountId: targetAccountId },
            });

            // Rebuild session sharing policy under new owner, granting full collaboration to admins + previous owner.
            const existingPolicy = await tx.lmcResourcePolicy.findUnique({
                where: { kind_resourceId: { kind: 'session', resourceId: sessionId } },
                include: { grants: true },
            });
            const priorGrants = existingPolicy?.grants ?? [];
            const fullCollabActions = ['read', 'send', 'stop', 'approve', 'configure'];
            const desiredGrants = new Map<string, string[]>();
            for (const g of priorGrants) {
                if (g.accountId === targetAccountId) continue;
                const gActions = actions(g.actions);
                if (gActions.includes('read')) desiredGrants.set(g.accountId, gActions);
            }
            const adminAndPrev = await tx.account.findMany({
                where: {
                    enabled: true,
                    id: { not: targetAccountId },
                    OR: [
                        { role: 'admin' },
                        { id: oldOwnerId },
                        ...(machine ? [{ id: machine.accountId }] : []),
                    ],
                },
                select: { id: true },
            });
            for (const recipient of adminAndPrev) {
                desiredGrants.set(recipient.id, fullCollabActions);
            }

            const updatedPolicy = await tx.lmcResourcePolicy.upsert({
                where: { kind_resourceId: { kind: 'session', resourceId: sessionId } },
                create: { kind: 'session', resourceId: sessionId, ownerAccountId: targetAccountId, version: 1, adminManaged: false },
                update: { ownerAccountId: targetAccountId, version: { increment: 1 } },
            });
            await tx.lmcResourceGrant.deleteMany({ where: { policyId: updatedPolicy.id } });
            const grantedRecipients: string[] = [];
            for (const [recipientId, recipientActions] of desiredGrants.entries()) {
                try {
                    const wrapped = await lmcAuth.rewrapResourceKey(
                        tx,
                        { accountId: targetAccountId, ownerKey: newOwnerKey, keyMode: 'sealed' },
                        recipientId,
                    );
                    await tx.lmcResourceGrant.create({
                        data: {
                            policyId: updatedPolicy.id,
                            accountId: recipientId,
                            actions: recipientActions,
                            keyEnvelope: new Uint8Array(wrapped),
                        },
                    });
                    grantedRecipients.push(recipientId);
                } catch {
                    // Skip disabled/keyless accounts gracefully.
                }
            }

            // Revoke any old session-scoped runner tokens bound to this session.
            const oldSessionLogins = await tx.lmcLogin.findMany({
                where: { accountId: oldOwnerId, kind: 'session' },
                select: { hash: true, extras: true },
            });
            const staleHashes = oldSessionLogins
                .filter(l => (l.extras as { sessionId?: unknown } | null)?.sessionId === sessionId)
                .map(l => l.hash);
            if (staleHashes.length > 0) {
                await tx.lmcLogin.deleteMany({ where: { hash: { in: staleHashes } } });
            }

            await tx.lmcAccessAudit.create({
                data: {
                    actorId,
                    targetId: sessionId,
                    kind: 'session',
                    action: 'session.transfer',
                    before: { ownerAccountId: oldOwnerId },
                    after: {
                        ownerAccountId: targetAccountId,
                        sharedDevice: isSharedDevice,
                        machineId,
                        collaborators: grantedRecipients,
                        ...(failedAssetCount > 0 ? { failedAssetCount } : {}),
                    },
                },
            });

            return {
                sessionId,
                oldOwnerId,
                newOwnerId: targetAccountId,
                sharedDevice: isSharedDevice,
                wasActive,
                machineActive,
                machineId,
                failedAssetCount,
                affectedSessionAccounts: Array.from(new Set([oldOwnerId, targetAccountId, ...priorGrants.map(g => g.accountId), ...grantedRecipients])),
                affectedMachineAccounts: Array.from(new Set(affectedMachineAccounts)),
            };
        });

        // Stop the previous owner's runner and wait briefly so the transferred
        // session can cleanly relaunch in the new owner's isolated runtime.
        let killedOldRunner = false;
        try {
            const oldTarget = await sharedActionTarget(result.oldOwnerId, sessionId, 'killSession');
            const session = await db.session.findUnique({ where: { id: sessionId }, select: { dataEncryptionKey: true } });
            if (session?.dataEncryptionKey) {
                const params = await db.$transaction(tx => lmcAuth.withResourceKey(
                    tx,
                    { accountId: result.newOwnerId, ownerKey: session.dataEncryptionKey!, keyMode: 'sealed' },
                    key => encryptResourceJson(key, {}),
                ));
                await oldTarget.timeout(4_000).emitWithAck('rpc-request', { method: `${sessionId}:killSession`, params }).catch(() => {});
                killedOldRunner = true;
            }
        } catch {
            // Session was offline or already stopped.
        }

        // If the session was running on an online shared device, auto-resume it
        // inside the new owner's isolated runtime immediately after handoff.
        let autoResumed = false;
        if (result.wasActive && result.sharedDevice && result.machineActive) {
            if (killedOldRunner) {
                const disconnectDeadline = Date.now() + 6_000;
                while (Date.now() < disconnectDeadline) {
                    try {
                        await sharedActionTarget(result.oldOwnerId, sessionId, 'killSession');
                        await new Promise((r) => setTimeout(r, 250));
                    } catch {
                        break;
                    }
                }
                // Give the host daemon a brief settle window to reap the exited child process.
                await new Promise((r) => setTimeout(r, 500));
            }
            for (let attempt = 0; attempt < 2; attempt += 1) {
                const nextLaunchId = randomUUID();
                try {
                    // Atomic CAS: only transition from inactive -> pending so we never race a manual resume.
                    const claimed = await db.lmcDeviceRun.updateMany({
                        where: { sessionId, state: 'inactive' },
                        data: { state: 'pending', launchId: nextLaunchId },
                    });
                    if (claimed.count === 0) {
                        const existing = await db.lmcDeviceRun.findUnique({
                            where: { sessionId },
                            select: { state: true },
                        });
                        autoResumed = existing?.state === 'active';
                        break;
                    }
                    await dispatchSharedDeviceRun(sessionId);
                    const runAfter = await db.lmcDeviceRun.findUnique({
                        where: { sessionId },
                        select: { state: true },
                    });
                    if (runAfter?.state === 'active') {
                        autoResumed = true;
                        break;
                    }
                    await db.lmcDeviceRun.updateMany({
                        where: { sessionId, launchId: nextLaunchId, state: { in: ['pending', 'claimed'] } },
                        data: { state: 'inactive' },
                    }).catch(() => {});
                    if (attempt === 0) {
                        await new Promise((r) => setTimeout(r, 1_000));
                    }
                } catch {
                    await db.lmcDeviceRun.updateMany({
                        where: { sessionId, launchId: nextLaunchId, state: { in: ['pending', 'claimed'] } },
                        data: { state: 'inactive' },
                    }).catch(() => {});
                    break;
                }
            }
        }

        if (result.machineId && result.affectedMachineAccounts.length > 0) {
            sharingChanges.emit('change', { kind: 'machine', resourceId: result.machineId, accountIds: result.affectedMachineAccounts });
            notifyAccountAccessChanged(result.affectedMachineAccounts);
        }
        sharingChanges.emit('change', { kind: 'session', resourceId: sessionId, accountIds: result.affectedSessionAccounts });
        notifySessionAccessChanged(sessionId, result.affectedSessionAccounts);
        if (result.oldOwnerId !== result.newOwnerId) {
            authRevocations.emit('session-transfer', { sessionId, oldOwnerId: result.oldOwnerId, newOwnerId: result.newOwnerId });
        }
        return {
            sessionId: result.sessionId,
            ownerAccountId: result.newOwnerId,
            sharedDevice: result.sharedDevice,
            autoResumed,
            ...(result.failedAssetCount > 0 ? { failedAssetCount: result.failedAssetCount } : {}),
        };
    },
};

const PUBLISHED_FILE_PREFIX = 'file-published:';
const ASSET_UUID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

async function readableSharedSessionIdsForOwner(actor: Awaited<ReturnType<typeof loadActor>>, ownerAccountId: string): Promise<string[]> {
    const sessionPolicies = await db.lmcResourcePolicy.findMany({
        where: {
            kind: 'session',
            ownerAccountId,
            grants: { some: { accountId: actor.id, account: { enabled: true } } },
        },
        include: { grants: { where: { accountId: actor.id } } },
        take: 1000,
    });
    const candidateIds = sessionPolicies
        .filter(sp => {
            const g = sp.grants[0];
            if (!g?.keyEnvelope) return false;
            const p: Policy = {
                ownerAccountId: sp.ownerAccountId,
                version: sp.version,
                adminManaged: sp.adminManaged,
                grants: [{ accountId: g.accountId, actions: actions(g.actions) }],
            };
            return canAccess(actor, p, 'read');
        })
        .map(sp => sp.resourceId);
    if (!candidateIds.length) return [];
    const sessions = await db.session.findMany({
        where: { id: { in: candidateIds }, accountId: ownerAccountId, dataEncryptionKey: { not: null } },
        select: { id: true },
    });
    return sessions.map(s => s.id);
}

/** Each file read rechecks the resource, recipient and current grant. */
export async function readableFile(accountId: string, id: string, authKind?: string) {
    const file = await db.fileAsset.findFirst({ where: { id, state: 'ready' } });
    if (!file) return null;
    if (file.accountId === accountId) return file;
    if (!multiAccountEnabled() || (authKind && authKind !== 'web')) return null;
    const actor = await loadActor(accountId);
    const { policy, stored } = await policyFor('file', id, file.accountId, db);
    const grant = stored?.grants.find(g => g.accountId === accountId);
    if (canAccess(actor, policy, 'read') && grant?.keyEnvelope) {
        return { ...file, ownerKey: grant.keyEnvelope, keyMode: 'sealed' };
    }
    const sessionIds = await readableSharedSessionIdsForOwner(actor, file.accountId);
    if (!sessionIds.length) return null;
    const linked = Boolean(file.runtimeSessionId && sessionIds.includes(file.runtimeSessionId))
        || Boolean(await db.sessionMessage.findFirst({ where: { sessionId: { in: sessionIds }, localId: PUBLISHED_FILE_PREFIX + file.id }, select: { id: true } }))
        || Boolean(await db.fileDelivery.findFirst({ where: { accountId: file.accountId, assetId: file.id, sessionId: { in: sessionIds }, state: 'received' }, select: { id: true } }));
    if (!linked) return null;
    try {
        const ownerKey = await lmcAuth.rewrapResourceKey(db, file, accountId);
        return { ...file, ownerKey: new Uint8Array(ownerKey), keyMode: 'sealed' };
    } catch {
        return null;
    }
}
export async function sharedFileIds(accountId: string, authKind?: string): Promise<string[]> {
    if (!multiAccountEnabled() || (authKind && authKind !== 'web')) return [];
    const actor = await db.account.findUnique({ where: { id: accountId }, select: { id: true, role: true, enabled: true } });
    if (!actor?.enabled) return [];
    const [filePolicies, sessionPolicies] = await Promise.all([
        db.lmcResourcePolicy.findMany({ where: { kind: 'file', grants: { some: { accountId } } }, include: { grants: { where: { accountId } } }, take: 1000 }),
        db.lmcResourcePolicy.findMany({ where: { kind: 'session', grants: { some: { accountId } } }, include: { grants: { where: { accountId } } }, take: 1000 }),
    ]);
    const ids = new Set<string>(
        filePolicies.filter(p => p.grants.some(g => actions(g.actions).includes('read') && g.keyEnvelope)).map(p => p.resourceId),
    );
    const readableSessions = sessionPolicies.filter(p => p.grants.some(g => actions(g.actions).includes('read') && g.keyEnvelope));
    if (readableSessions.length > 0) {
        const expectedOwnerBySession = new Map(readableSessions.map(p => [p.resourceId, p.ownerAccountId]));
        const validSessions = await db.session.findMany({
            where: { id: { in: [...expectedOwnerBySession.keys()] }, dataEncryptionKey: { not: null } },
            select: { id: true, accountId: true },
        });
        const ownerBySession = new Map(validSessions.filter(s => expectedOwnerBySession.get(s.id) === s.accountId).map(s => [s.id, s.accountId]));
        if (ownerBySession.size > 0) {
            const sessionIds = [...ownerBySession.keys()];
            const owners = [...new Set(ownerBySession.values())];
            const [runtimeAssets, publishedMsgs, receivedDeliveries] = await Promise.all([
                db.fileAsset.findMany({ where: { accountId: { in: owners }, state: 'ready', runtimeSessionId: { in: sessionIds } }, select: { id: true, accountId: true, runtimeSessionId: true }, take: 1000 }),
                db.sessionMessage.findMany({ where: { sessionId: { in: sessionIds }, localId: { startsWith: PUBLISHED_FILE_PREFIX } }, select: { sessionId: true, localId: true }, take: 1000 }),
                db.fileDelivery.findMany({ where: { accountId: { in: owners }, sessionId: { in: sessionIds }, state: 'received' }, select: { sessionId: true, accountId: true, assetId: true }, orderBy: { createdAt: 'desc' }, take: 1000 }),
            ]);
            for (const a of runtimeAssets) {
                if (a.runtimeSessionId && ownerBySession.get(a.runtimeSessionId) === a.accountId) ids.add(a.id);
            }
            const expectedOwnersByAsset = new Map<string, Set<string>>();
            const addCandidate = (assetId: string, ownerId: string | undefined) => {
                if (!ownerId) return;
                let set = expectedOwnersByAsset.get(assetId);
                if (!set) { set = new Set(); expectedOwnersByAsset.set(assetId, set); }
                set.add(ownerId);
            };
            for (const m of publishedMsgs) {
                const assetId = m.localId?.slice(PUBLISHED_FILE_PREFIX.length);
                if (assetId && ASSET_UUID_RE.test(assetId)) addCandidate(assetId, ownerBySession.get(m.sessionId));
            }
            for (const d of receivedDeliveries) {
                if (ownerBySession.get(d.sessionId) === d.accountId) addCandidate(d.assetId, d.accountId);
            }
            if (expectedOwnersByAsset.size > 0) {
                const assets = await db.fileAsset.findMany({
                    where: { id: { in: [...expectedOwnersByAsset.keys()] }, accountId: { in: owners }, state: 'ready' },
                    select: { id: true, accountId: true },
                });
                for (const a of assets) {
                    if (expectedOwnersByAsset.get(a.id)?.has(a.accountId)) ids.add(a.id);
                }
            }
        }
    }
    return [...ids];
}
