import { createHash, randomBytes } from 'node:crypto';
import { db } from '@/storage/db';
import { getPublicUrl } from '@/storage/files';
import { Prisma } from '@/generated/client';
import { authRevocations, normalizeAndValidateUsername, prepareLmcAccount } from '../auth';
import { accessTransaction } from './transaction';
import { AccessError, resolveAllowedMachineEngines, validateAccountChange, type Actor, type AccountRole } from './policy';
import { withHumanAccountWhere } from '../specialists/serviceAccount';
import { clusterStore } from './clusterStore';
import {
    drainRevokedMachineSessions,
    hasNonEmptyDrainSummary,
    type MachineRevocationDrainSummary,
    type MachineRevocationScope,
} from './sessionDrain';
import { sharingChanges } from './resources';
import { notifyAccountAccessChanged } from './sessionNotifications';
import {
    applyOnboardingExtensions,
    hasCustomOnboardingPolicy,
    type OnboardingMachineGrantPreset,
    isPresetEmpty,
    listAvailableOnboardingExtensions,
    normalizeOnboardingPreset,
    onboardingStore,
    type OnboardingPreset,
} from './onboarding';
import { memoryBackend } from '../memory/config';
import { provisionMemberNmemSpaceBestEffort } from './nmemProvision';
import { assertUsernameAvailableForAccount } from './usernameAvailability';
import {
    memberPolicyStore,
    resolveEffectiveMemberPolicy,
    type MemberGovernancePolicyPatch,
} from './memberPolicies';
import {
    resolveRoleProfileForDepartment,
    roleProfileStore,
    type RoleProfile,
    type RoleProfileApplyInput,
    type RoleProfileFromMemberInput,
    type RoleProfileUpsertInput,
} from './roleProfiles';
import { listRecentModelUpgrades, reconcileAutoModelUpgrades } from './modelFamilyUpgrade';
import { portableSshStore } from './portableSsh';
import { resolveAccountClusterPoolAccess, resolveAccountClusterPoolAccessBatch, type AccountClusterPoolAccess } from './clusterPools';
import { isKnownDepartment, resolveAccountDepartment, resolveAccountDepartments, type AccountDepartmentInfo } from './dingtalk/departments';
import { personalBotManager } from './dingtalk/personalBots';

const publicAccount = { id: true, username: true, role: true, enabled: true, accessVersion: true, createdAt: true } as const;
const invitationView = { id: true, createdById: true, createdAt: true, expiresAt: true, consumedAt: true, revokedAt: true } as const;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

async function validateOnboardingPreset(
    actor: Actor,
    rawPreset: OnboardingPreset,
    tx: Pick<Prisma.TransactionClient, 'machine'> = db,
): Promise<OnboardingPreset> {
    const preset = normalizeOnboardingPreset(rawPreset);
    for (const grant of preset.machines) {
        const machine = await tx.machine.findUnique({
            where: { id: grant.machineId },
            select: { id: true, accountId: true, dataEncryptionKey: true },
        });
        if (!machine) throw new AccessError(400, 'invalid_machine', '预设中的共享设备不存在');
        if (!machine.dataEncryptionKey) throw new AccessError(409, 'legacy_key', '设备密钥版本不支持共享，请升级并重新连接');
        if (machine.accountId !== actor.id && actor.role !== 'admin') {
            throw new AccessError(403, 'sharing_forbidden', '没有权限预设此设备的共享');
        }
    }
    if (preset.extensions.length > 0) {
        const available = new Set(listAvailableOnboardingExtensions(actor.id).map((opt) => opt.id));
        for (const extId of preset.extensions) {
            if (!available.has(extId)) throw new AccessError(400, 'invalid_extension', '预设中的扩展权限无效或无权分配');
        }
    }
    return preset;
}

// This hook runs after the account commit. A settings read failure must neither
// contact an external service nor turn a successful registration into an error.
async function provisionExternalMemory(input: { accountId: string; username: string }) {
    if (!process.env.LMC_NMEM_API_URL?.trim()) return;
    const mode = await memoryBackend().catch(() => null);
    if (mode === 'external-nmem' || mode === 'dual-shadow') await provisionMemberNmemSpaceBestEffort(input);
}

export async function loadActor(id: string, tx: Pick<Prisma.TransactionClient, 'account'> = db): Promise<Actor> {
    const actor = await tx.account.findUnique({ where: { id }, select: { id: true, role: true, enabled: true } });
    if (!actor?.enabled) throw new AccessError(401, 'account_unavailable', '账号已停用或登录已失效');
    return actor;
}
export function requireAdmin(actor: Actor) {
    if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
}

/** Admins are never pending, whatever the stored JSON says. */
function approvalView(accountId: string, role: string): { approvalPending: boolean; approvalRequestedAt: number | null } {
    if (role === 'admin') return { approvalPending: false, approvalRequestedAt: null };
    const state = memberPolicyStore.getApprovalState(accountId);
    return { approvalPending: state.pending, approvalRequestedAt: state.requestedAt };
}

export type ApproveMemberInput = {
    /** Start from the team onboarding default preset; explicit fields below override its parts. */
    useDefaultPreset?: boolean;
    /** Start from a named Role Profile preset and bind the approved member to it. */
    roleProfileId?: string;
    grants?: OnboardingMachineGrantPreset[];
    policy?: MemberGovernancePolicyPatch;
    extensions?: string[];
    adminNote?: string | null;
};

function mergeDrainSummaries(
    a: MachineRevocationDrainSummary | undefined,
    b: MachineRevocationDrainSummary | undefined,
): MachineRevocationDrainSummary | undefined {
    if (!a) return b;
    if (!b) return a;
    return {
        drained: a.drained + b.drained,
        deferredBusy: a.deferredBusy + b.deferredBusy,
        stranded: a.stranded + b.stranded,
        stoppedRunners: a.stoppedRunners + b.stoppedRunners,
        targetMachineIds: Array.from(new Set([...a.targetMachineIds, ...b.targetMachineIds])),
    };
}

function validateClusterPoolsInPatch(policy?: MemberGovernancePolicyPatch): void {
    const requestedPoolId = policy?.clusterAccess?.poolId;
    if (requestedPoolId && !clusterStore.poolExists(requestedPoolId)) {
        throw new AccessError(404, 'cluster_pool_not_found', '算力池不存在');
    }
    const requestedExtraPools = policy?.clusterAccess?.extraPoolIds;
    if (Array.isArray(requestedExtraPools)) {
        for (const extraId of requestedExtraPools) {
            if (!clusterStore.poolExists(extraId)) {
                throw new AccessError(404, 'cluster_pool_not_found', '算力池不存在');
            }
        }
    }
}

function sanitizeRoleProfilePolicyForApply(
    profile: RoleProfile,
    bindProfile: boolean,
): MemberGovernancePolicyPatch {
    const raw = profile.policy ?? {};
    let clusterAccess = raw.clusterAccess;
    if (clusterAccess) {
        const poolId = clusterAccess.poolId && clusterStore.poolExists(clusterAccess.poolId)
            ? clusterAccess.poolId
            : null;
        const extraPoolIds = Array.isArray(clusterAccess.extraPoolIds)
            ? clusterAccess.extraPoolIds.filter((pid) => clusterStore.poolExists(pid))
            : undefined;
        clusterAccess = {
            ...clusterAccess,
            ...(poolId ? { poolId } : { poolId: null }),
            ...(extraPoolIds && extraPoolIds.length > 0 ? { extraPoolIds } : { extraPoolIds: null }),
        };
    }
    return {
        promptReviewLevel: raw.promptReviewLevel ?? 'strict',
        ...(raw.modelPolicy !== undefined ? { modelPolicy: raw.modelPolicy } : {}),
        clusterAccess: clusterAccess ?? { enabled: false, engines: [] },
        ...(raw.dingtalkBotAccess ? { dingtalkBotAccess: raw.dingtalkBotAccess } : {}),
        ...(bindProfile ? { roleProfileId: profile.id } : {}),
    };
}
export const accountsService = {
    async me(id: string) {
        const account = await db.account.findUnique({
            where: { id },
            select: { ...publicAccount, firstName: true, lastName: true },
        });
        if (!account?.enabled) {
            throw new AccessError(401, 'account_unavailable', '账号已停用或登录已失效');
        }
        const displayName = [account.firstName, account.lastName]
            .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
            .join(' ')
            .trim() || null;
        const { firstName: _firstName, lastName: _lastName, ...base } = account;
        return {
            ...base,
            ...(displayName ? { displayName } : {}),
            effectivePolicy: resolveEffectiveMemberPolicy(account.id, account.role),
            ...approvalView(account.id, account.role),
        };
    },
    async list(id: string) {
        requireAdmin(await loadActor(id));
        const rows = await db.account.findMany({ where: withHumanAccountWhere(), select: publicAccount, orderBy: { createdAt: 'asc' }, take: 1000 });
        const ids = rows.map((r) => r.id);
        const stored = memberPolicyStore.list(ids);
        const tiers = portableSshStore.summarizeTiers(ids);
        // Organisation structure is display data here: when it cannot be read the list still loads,
        // just without department and pool columns (enforcement never reads this list).
        let departments: Map<string, AccountDepartmentInfo | null> | null = null;
        let poolAccessByAccount: Map<string, AccountClusterPoolAccess> | null = null;
        try {
            departments = await resolveAccountDepartments(ids);
            poolAccessByAccount = await resolveAccountClusterPoolAccessBatch(rows, departments);
        } catch {
            departments = null;
            poolAccessByAccount = null;
        }
        return rows.map((row) => {
            const poolAccess = poolAccessByAccount?.get(row.id) ?? null;
            const poolId = poolAccess && !poolAccess.unrestricted ? poolAccess.primaryPoolId : null;
            return {
                ...row,
                adminNote: stored[row.id]?.adminNote ?? null,
                effectivePolicy: resolveEffectiveMemberPolicy(row.id, row.role, stored[row.id] ?? null),
                ...approvalView(row.id, row.role),
                yulorTier: tiers[row.id],
                ...(departments ? { department: departments.get(row.id) ?? null } : {}),
                // Admins are unrestricted across all pools, so pool restriction fields are omitted for them.
                ...(poolId ? { effectiveClusterPoolId: poolId } : {}),
                ...(poolAccess && !poolAccess.unrestricted && poolAccess.allowedPoolIds ? { effectiveClusterPoolIds: poolAccess.allowedPoolIds } : {}),
                ...(poolAccess && !poolAccess.unrestricted && poolAccess.extraPoolIds.length > 0 ? { extraClusterPoolIds: poolAccess.extraPoolIds } : {}),
                ...(poolAccess && !poolAccess.unrestricted ? { effectiveMultiPoolMode: poolAccess.routingMode } : {}),
            };
        });
    },
    /** Admin override of a member's department (usage accounting and compute-pool routing); null clears it. */
    async setMemberDepartment(actorId: string, targetId: string, deptId: string | null) {
        requireAdmin(await loadActor(actorId));
        const target = await db.account.findUnique({ where: { id: targetId }, select: publicAccount });
        if (!target) throw new AccessError(404, 'not_found', '账号不存在');
        if (deptId !== null && !(await isKnownDepartment(deptId))) {
            throw new AccessError(404, 'department_not_found', '部门不存在，请先同步钉钉组织架构');
        }
        const before = memberPolicyStore.getDepartmentOverrideId(target.id);
        memberPolicyStore.setDepartmentOverrideId(target.id, deptId, actorId);
        if (before !== deptId) {
            await db.lmcAccessAudit.create({
                data: {
                    actorId,
                    targetId: target.id,
                    kind: 'account',
                    action: 'member.department.update',
                    before: { departmentOverrideId: before },
                    after: { departmentOverrideId: deptId },
                },
            });
            // The department may move the member to another compute pool: clients refresh what they may run on.
            sharingChanges.emit('change', { kind: 'account', resourceId: target.id, accountIds: [actorId, target.id] });
            notifyAccountAccessChanged([actorId, target.id]);
        }
        return { department: await resolveAccountDepartment(target.id) };
    },
    async setMemberNote(actorId: string, targetId: string, rawNote: string | null) {
        requireAdmin(await loadActor(actorId));
        const target = await db.account.findUnique({ where: { id: targetId }, select: publicAccount });
        if (!target) throw new AccessError(404, 'not_found', '账号不存在');
        const before = memberPolicyStore.getAdminNote(target.id);
        const after = memberPolicyStore.setAdminNote(target.id, rawNote, actorId);
        if (before !== after) {
            await db.lmcAccessAudit.create({
                data: {
                    actorId,
                    targetId: target.id,
                    kind: 'account',
                    action: 'account.note.update',
                    before: { adminNote: before },
                    after: { adminNote: after },
                },
            });
            sharingChanges.emit('change', { kind: 'account', resourceId: target.id, accountIds: [actorId] });
        }
        return {
            accountId: target.id,
            adminNote: after,
        };
    },
    async updateOwnUsername(actorId: string, rawUsername: string) {
        const nextUsername = normalizeAndValidateUsername(rawUsername);
        if (!nextUsername) {
            throw new AccessError(400, 'invalid_username', '用户名须为 2–64 位，支持多语言文字、数字及 ._- 或单个空格');
        }
        try {
            const { updated, changed, viewerIds } = await accessTransaction(async (tx) => {
                const actor = await loadActor(actorId, tx);
                if (actor.role !== 'admin' && memberPolicyStore.isApprovalPending(actorId)) {
                    throw new AccessError(403, 'approval_pending', '账号待管理员审批通过后方可修改用户名');
                }
                const current = await tx.account.findUnique({ where: { id: actorId }, select: publicAccount });
                if (!current) throw new AccessError(404, 'not_found', '账号不存在');
                if (current.username === nextUsername) {
                    return { updated: current, changed: false, viewerIds: [] as string[] };
                }
                await assertUsernameAvailableForAccount(tx, actorId, nextUsername);
                // Permanently pin the original runtime username before mutating Account.username
                // so host workspaces, SSH keys, browser profiles, and Nowledge Mem spaces never drift.
                if (current.username) {
                    memberPolicyStore.pinRuntimeUsernameIfUnset(actorId, current.username, actorId);
                }
                const saved = await tx.account.update({
                    where: { id: actorId },
                    data: { username: nextUsername },
                    select: publicAccount,
                });
                await tx.lmcAccessAudit.create({
                    data: {
                        actorId,
                        targetId: actorId,
                        kind: 'account',
                        action: 'account.username.update',
                        before: { username: current.username },
                        after: { username: nextUsername },
                    },
                });
                const admins = await tx.account.findMany({
                    where: { enabled: true, role: { in: ['admin', 'co_admin'] } },
                    select: { id: true },
                    take: 100,
                });
                const notifyIds = Array.from(new Set([actorId, ...admins.map((a) => a.id)]));
                return { updated: saved, changed: true, viewerIds: notifyIds };
            });
            if (changed) {
                sharingChanges.emit('change', { kind: 'account', resourceId: actorId, accountIds: viewerIds });
            }
            return {
                ...updated,
                effectivePolicy: resolveEffectiveMemberPolicy(updated.id, updated.role),
                ...approvalView(updated.id, updated.role),
            };
        } catch (error) {
            if ((error as { code?: string })?.code === 'P2002') {
                throw new AccessError(409, 'username_taken', '该用户名已被占用');
            }
            throw error;
        }
    },
    async updateMemberUsername(actorId: string, targetId: string, rawUsername: string) {
        const nextUsername = normalizeAndValidateUsername(rawUsername);
        if (!nextUsername) {
            throw new AccessError(400, 'invalid_username', '用户名须为 2–64 位，支持多语言文字、数字及 ._- 或单个空格');
        }
        try {
            const { updated, changed, viewerIds } = await accessTransaction(async (tx) => {
                requireAdmin(await loadActor(actorId, tx));
                const current = await tx.account.findUnique({ where: { id: targetId }, select: publicAccount });
                if (!current) throw new AccessError(404, 'not_found', '账号不存在');
                if (current.username === nextUsername) {
                    return { updated: current, changed: false, viewerIds: [] as string[] };
                }
                await assertUsernameAvailableForAccount(tx, targetId, nextUsername);
                if (current.username) {
                    memberPolicyStore.pinRuntimeUsernameIfUnset(targetId, current.username, actorId);
                }
                const saved = await tx.account.update({
                    where: { id: targetId },
                    data: { username: nextUsername },
                    select: publicAccount,
                });
                await tx.lmcAccessAudit.create({
                    data: {
                        actorId,
                        targetId,
                        kind: 'account',
                        action: 'account.username.update',
                        before: { username: current.username },
                        after: { username: nextUsername },
                    },
                });
                const admins = await tx.account.findMany({
                    where: { enabled: true, role: { in: ['admin', 'co_admin'] } },
                    select: { id: true },
                    take: 100,
                });
                const notifyIds = Array.from(new Set([actorId, targetId, ...admins.map((a) => a.id)]));
                return { updated: saved, changed: true, viewerIds: notifyIds };
            });
            if (changed) {
                sharingChanges.emit('change', { kind: 'account', resourceId: targetId, accountIds: viewerIds });
            }
            const stored = memberPolicyStore.list([updated.id]);
            const tiers = portableSshStore.summarizeTiers([updated.id]);
            return {
                ...updated,
                adminNote: stored[updated.id]?.adminNote ?? null,
                effectivePolicy: resolveEffectiveMemberPolicy(updated.id, updated.role, stored[updated.id] ?? null),
                ...approvalView(updated.id, updated.role),
                yulorTier: tiers[updated.id],
            };
        } catch (error) {
            if ((error as { code?: string })?.code === 'P2002') {
                throw new AccessError(409, 'username_taken', '该用户名已被占用');
            }
            throw error;
        }
    },
    async getMemberPolicy(actorId: string, targetId: string) {
        requireAdmin(await loadActor(actorId));
        const target = await db.account.findUnique({ where: { id: targetId }, select: publicAccount });
        if (!target) throw new AccessError(404, 'not_found', '账号不存在');
        return {
            accountId: target.id,
            role: target.role,
            policy: resolveEffectiveMemberPolicy(target.id, target.role),
        };
    },
    async setMemberPolicy(actorId: string, targetId: string, patch: MemberGovernancePolicyPatch) {
        requireAdmin(await loadActor(actorId));
        const target = await db.account.findUnique({ where: { id: targetId }, select: publicAccount });
        if (!target) throw new AccessError(404, 'not_found', '账号不存在');
        validateClusterPoolsInPatch(patch);
        if (patch.roleProfileId && !roleProfileStore.get(patch.roleProfileId)) {
            throw new AccessError(404, 'role_profile_not_found', '角色配置不存在');
        }
        if (patch.departmentOverrideId && !(await isKnownDepartment(patch.departmentOverrideId))) {
            throw new AccessError(404, 'department_not_found', '部门不存在，请先同步钉钉组织架构');
        }
        const before = resolveEffectiveMemberPolicy(target.id, target.role);
        const beforePoolAccess = target.role !== 'admin'
            ? await resolveAccountClusterPoolAccess(target.id, target.role).catch(() => null)
            : null;
        const saved = memberPolicyStore.set(target.id, patch, actorId);
        const after = resolveEffectiveMemberPolicy(target.id, target.role, saved);
        const afterPoolAccess = target.role !== 'admin'
            ? await resolveAccountClusterPoolAccess(target.id, target.role).catch(() => null)
            : null;
        if (patch.dingtalkBotAccess !== undefined) {
            // Revoking the personal robot stops it now; the stored settings stay for a later re-grant.
            if (!after.dingtalkBotAccess.personalBot) personalBotManager.stopAccount(target.id);
            else if (!before.dingtalkBotAccess.personalBot) void personalBotManager.reconcileAccount(target.id).catch(() => {});
        }
        await db.lmcAccessAudit.create({
            data: {
                actorId,
                targetId: target.id,
                kind: 'account',
                action: 'account.policy.update',
                before: before as unknown as Prisma.InputJsonValue,
                after: after as unknown as Prisma.InputJsonValue,
            },
        });
        sharingChanges.emit('change', { kind: 'account', resourceId: target.id, accountIds: [actorId, target.id] });
        notifyAccountAccessChanged([actorId, target.id]);
        const beforeClusterEngines = before.clusterAccess.enabled ? before.clusterAccess.engines : [];
        const afterClusterEngines = after.clusterAccess.enabled ? after.clusterAccess.engines : [];
        const lostClusterEngines = beforeClusterEngines.filter((eng) => !afterClusterEngines.includes(eng));
        const beforeAllowedPools = beforePoolAccess?.allowedPoolIds ?? [];
        const afterAllowedPoolSet = new Set(afterPoolAccess?.allowedPoolIds ?? []);
        const lostPools = target.role !== 'admin' && before.clusterAccess.enabled && after.clusterAccess.enabled
            ? beforeAllowedPools.filter((pid) => !afterAllowedPoolSet.has(pid))
            : [];
        let drainSummary: MachineRevocationDrainSummary | undefined;
        const drainScopes: MachineRevocationScope[] = [];
        if (lostClusterEngines.length > 0) {
            const clusterMachineIds = clusterStore.listClusterMachineIds();
            for (const machineId of clusterMachineIds) {
                drainScopes.push({
                    accountId: target.id,
                    machineId,
                    engines: lostClusterEngines,
                });
            }
        }
        if (lostPools.length > 0 && afterClusterEngines.length > 0) {
            const lostPoolSet = new Set(lostPools);
            const machinePools = clusterStore.listMachinePoolIds();
            for (const machineId of clusterStore.listClusterMachineIds()) {
                if (!lostPoolSet.has(machinePools[machineId] ?? 'default')) continue;
                drainScopes.push({
                    accountId: target.id,
                    machineId,
                    engines: afterClusterEngines,
                });
            }
        }
        if (drainScopes.length > 0) {
            const summary = await drainRevokedMachineSessions(actorId, drainScopes).catch(() => null);
            if (hasNonEmptyDrainSummary(summary)) {
                drainSummary = summary!;
            }
        }
        return {
            accountId: target.id,
            role: target.role,
            policy: after,
            ...(drainSummary ? { drainSummary } : {}),
        };
    },
    async getMemberMachineGrants(actorId: string, targetId: string) {
        const actor = await loadActor(actorId);
        requireAdmin(actor);
        const target = await db.account.findUnique({ where: { id: targetId }, select: { id: true } });
        if (!target) throw new AccessError(404, 'not_found', '账号不存在');
        const machines = await db.machine.findMany({
            where: { dataEncryptionKey: { not: null } },
            select: { id: true, accountId: true, active: true },
            orderBy: { updatedAt: 'desc' },
            take: 200,
        });
        const policies = await db.lmcResourcePolicy.findMany({
            where: { kind: 'machine', resourceId: { in: machines.map((m) => m.id) } },
            include: { grants: { where: { accountId: targetId } } },
        });
        const grantByMachine = new Map<string, string[]>();
        for (const p of policies) {
            const raw = p.grants[0]?.actions;
            if (Array.isArray(raw)) grantByMachine.set(p.resourceId, raw.filter((v): v is string => typeof v === 'string'));
        }
        return {
            accountId: targetId,
            grants: machines
                .filter((m) => m.accountId !== targetId && grantByMachine.has(m.id))
                .map((m) => ({
                    machineId: m.id,
                    actions: grantByMachine.get(m.id)!,
                })),
        };
    },
    async setMemberMachineGrants(
        actorId: string,
        targetId: string,
        desiredGrants: Array<{ machineId: string; actions: string[] }>,
    ) {
        const affectedMachines: Array<{ machineId: string; affected: string[] }> = [];
        const revokedScopes: MachineRevocationScope[] = [];
        await accessTransaction(async (tx) => {
            const actor = await loadActor(actorId, tx);
            requireAdmin(actor);
            const target = await tx.account.findUnique({ where: { id: targetId }, select: { id: true, enabled: true } });
            if (!target) throw new AccessError(404, 'not_found', '账号不存在');

            const desiredMap = new Map<string, string[]>();
            for (const g of desiredGrants) {
                if (!g.actions.includes('read')) throw new AccessError(400, 'invalid_actions', '共享设备须包含查看权限');
                desiredMap.set(g.machineId, Array.from(new Set(g.actions)));
            }

            const existingTargetPolicies = await tx.lmcResourcePolicy.findMany({
                where: {
                    kind: 'machine',
                    grants: { some: { accountId: targetId } },
                },
                select: { resourceId: true },
            });
            const candidateIds = Array.from(new Set([
                ...desiredMap.keys(),
                ...existingTargetPolicies.map((p) => p.resourceId),
            ]));
            const candidateMachines = candidateIds.length > 0
                ? await tx.machine.findMany({
                    where: { id: { in: candidateIds }, dataEncryptionKey: { not: null } },
                    select: { id: true, accountId: true },
                })
                : [];
            const machineById = new Map(candidateMachines.map((m) => [m.id, m]));
            for (const machineId of desiredMap.keys()) {
                if (!machineById.has(machineId)) {
                    throw new AccessError(400, 'invalid_machine', '指定的共享设备不存在或密钥版本不支持共享');
                }
            }

            for (const machine of candidateMachines) {
                if (machine.accountId === targetId) continue;
                const existingPolicy = await tx.lmcResourcePolicy.findUnique({
                    where: { kind_resourceId: { kind: 'machine', resourceId: machine.id } },
                    include: { grants: true },
                });
                const existingGrant = existingPolicy?.grants.find((g) => g.accountId === targetId) ?? null;
                const existingActions = Array.isArray(existingGrant?.actions)
                    ? (existingGrant.actions as string[])
                    : null;
                const nextActions = desiredMap.get(machine.id) ?? null;

                const prevKey = existingActions ? [...existingActions].sort().join(',') : '';
                const nextKey = nextActions ? [...nextActions].sort().join(',') : '';
                if (prevKey === nextKey) continue;

                const prevEngines = existingActions?.includes('read') ? resolveAllowedMachineEngines(existingActions) : [];
                const nextEngines = nextActions?.includes('read') ? resolveAllowedMachineEngines(nextActions) : [];
                const lostEngines = prevEngines.filter((eng) => !nextEngines.includes(eng));
                if (lostEngines.length > 0) {
                    revokedScopes.push({ accountId: targetId, machineId: machine.id, engines: lostEngines });
                }

                const updatedPolicy = await tx.lmcResourcePolicy.upsert({
                    where: { kind_resourceId: { kind: 'machine', resourceId: machine.id } },
                    create: { kind: 'machine', resourceId: machine.id, ownerAccountId: machine.accountId, version: 1, adminManaged: false },
                    update: { version: { increment: 1 } },
                });
                if (existingPolicy && existingPolicy.version > 0) {
                    // Preserve live runs for every other member on this machine.
                    await tx.lmcDeviceRun.updateMany({
                        where: {
                            machineId: machine.id,
                            hostOwnerId: machine.accountId,
                            accountId: { not: targetId },
                            policyVersion: existingPolicy.version,
                        },
                        data: { policyVersion: updatedPolicy.version },
                    });
                }
                if (nextActions) {
                    if (existingGrant) {
                        await tx.lmcResourceGrant.update({
                            where: { policyId_accountId: { policyId: updatedPolicy.id, accountId: targetId } },
                            data: { actions: nextActions },
                        });
                    } else {
                        await tx.lmcResourceGrant.create({
                            data: { policyId: updatedPolicy.id, accountId: targetId, actions: nextActions, keyEnvelope: null },
                        });
                    }
                } else if (existingGrant) {
                    await tx.lmcResourceGrant.delete({
                        where: { policyId_accountId: { policyId: updatedPolicy.id, accountId: targetId } },
                    });
                }
                await tx.lmcAccessAudit.create({
                    data: {
                        actorId,
                        targetId: machine.id,
                        kind: 'machine',
                        action: 'member.machine_grants.update',
                        before: { accountId: targetId, actions: existingActions },
                        after: { accountId: targetId, actions: nextActions },
                    },
                });
                affectedMachines.push({
                    machineId: machine.id,
                    affected: Array.from(new Set([
                        machine.accountId,
                        targetId,
                        ...(existingPolicy?.grants.map((g) => g.accountId) ?? []),
                    ])),
                });
            }
        });
        for (const item of affectedMachines) {
            sharingChanges.emit('change', { kind: 'machine', resourceId: item.machineId, accountIds: item.affected });
            notifyAccountAccessChanged(item.affected);
        }
        let drainSummary: MachineRevocationDrainSummary | undefined;
        if (revokedScopes.length > 0) {
            const summary = await drainRevokedMachineSessions(actorId, revokedScopes).catch(() => null);
            if (hasNonEmptyDrainSummary(summary)) {
                drainSummary = summary!;
            }
        }
        const current = await this.getMemberMachineGrants(actorId, targetId);
        return {
            ...current,
            ...(drainSummary ? { drainSummary } : {}),
        };
    },
    /**
     * Approves a pending (self-onboarded) member: applies machine grants, governance policy,
     * onboarding extensions and the admin note — optionally starting from the team default
     * preset — then lifts the pending gate. Every grant step runs before the gate is lifted, so a
     * failure leaves the account pending and the call can simply be retried (all steps idempotent).
     */
    async approveMember(actorId: string, targetId: string, input: ApproveMemberInput) {
        const actor = await loadActor(actorId);
        requireAdmin(actor);
        const target = await db.account.findUnique({ where: { id: targetId }, select: publicAccount });
        if (!target) throw new AccessError(404, 'not_found', '账号不存在');
        if (!target.enabled) throw new AccessError(409, 'account_disabled', '账号已停用，请先启用后再分配权限');
        if (target.role === 'admin' || !memberPolicyStore.isApprovalPending(target.id)) {
            throw new AccessError(409, 'not_pending', '该账号已分配过权限');
        }

        let grants: OnboardingMachineGrantPreset[] = [];
        let extensions: string[] = [];
        let policy: MemberGovernancePolicyPatch | undefined;
        let boundRoleProfileId: string | undefined;
        if (input.roleProfileId) {
            const profile = roleProfileStore.get(input.roleProfileId);
            if (!profile) throw new AccessError(404, 'role_profile_not_found', '角色配置不存在');
            const available = new Set(listAvailableOnboardingExtensions(actor.id).map((item) => item.id));
            const live = profile.machines.length
                ? new Set((await db.machine.findMany({
                    where: { id: { in: profile.machines.map((m) => m.machineId) }, dataEncryptionKey: { not: null } },
                    select: { id: true },
                })).map((m) => m.id))
                : new Set<string>();
            grants = profile.machines.filter((m) => live.has(m.machineId));
            extensions = profile.extensions.filter((extId) => available.has(extId));
            policy = sanitizeRoleProfilePolicyForApply(profile, true);
            boundRoleProfileId = profile.id;
        } else if (input.useDefaultPreset) {
            // Defaults may reference retired devices or extensions: keep only what is still valid.
            const defaults = onboardingStore.getDefaultPreset();
            const available = new Set(listAvailableOnboardingExtensions(actor.id).map((item) => item.id));
            const live = defaults.machines.length
                ? new Set((await db.machine.findMany({
                    where: { id: { in: defaults.machines.map((m) => m.machineId) }, dataEncryptionKey: { not: null } },
                    select: { id: true },
                })).map((m) => m.id))
                : new Set<string>();
            grants = defaults.machines.filter((m) => live.has(m.machineId));
            extensions = defaults.extensions.filter((extId) => available.has(extId));
            policy = defaults.policy;
        }
        if (input.grants !== undefined) grants = input.grants;
        if (input.extensions !== undefined) extensions = input.extensions;
        if (input.policy !== undefined) {
            policy = boundRoleProfileId
                ? { ...input.policy, roleProfileId: input.policy.roleProfileId !== undefined ? input.policy.roleProfileId : boundRoleProfileId }
                : input.policy;
        }
        const preset = await validateOnboardingPreset(actor, {
            machines: grants.filter((g) => g.machineId !== target.id),
            extensions,
            ...(policy ? { policy } : {}),
        });

        if (preset.machines.length > 0) await this.setMemberMachineGrants(actorId, target.id, preset.machines);
        const policyApplied = Boolean(preset.policy && (hasCustomOnboardingPolicy(preset.policy) || Boolean(boundRoleProfileId) || preset.policy.dingtalkBotAccess !== undefined));
        if (policyApplied) {
            const toSave: MemberGovernancePolicyPatch = {
                ...preset.policy!,
                ...(policy?.dingtalkBotAccess ? { dingtalkBotAccess: policy.dingtalkBotAccess } : {}),
                ...(boundRoleProfileId && policy?.roleProfileId !== null ? { roleProfileId: boundRoleProfileId } : {}),
            };
            memberPolicyStore.set(target.id, toSave, actorId);
        }
        if (preset.extensions.length > 0) {
            await applyOnboardingExtensions({ actorId, targetAccountId: target.id, extensionIds: preset.extensions });
        }
        if (input.adminNote !== undefined) memberPolicyStore.setAdminNote(target.id, input.adminNote, actorId);

        await db.lmcAccessAudit.create({
            data: {
                actorId,
                targetId: target.id,
                kind: 'account',
                action: 'account.approval.grant',
                before: { approvalPending: true },
                after: {
                    approvalPending: false,
                    machines: preset.machines.map((m) => ({ machineId: m.machineId, actions: m.actions })),
                    extensions: preset.extensions,
                    policyApplied,
                    clusterAccess: preset.policy?.clusterAccess?.enabled === true ? preset.policy.clusterAccess : null,
                    fromDefaultPreset: input.useDefaultPreset === true,
                } as unknown as Prisma.InputJsonValue,
            },
        });
        memberPolicyStore.setApprovalPending(target.id, false, actorId);
        const runtimeUsername = memberPolicyStore.resolveRuntimeUsername(target.id, target.username) ?? target.id;
        await provisionExternalMemory({ accountId: target.id, username: runtimeUsername });
        sharingChanges.emit('change', { kind: 'account', resourceId: target.id, accountIds: [actorId, target.id] });
        notifyAccountAccessChanged([actorId, target.id]);
        return {
            accountId: target.id,
            approvalPending: false as const,
            machines: preset.machines.length,
            extensions: preset.extensions.length,
            policyApplied,
        };
    },
    /**
     * Auto-approves a newly provisioned pending DingTalk member when their confirmed
     * DingTalk department hierarchy matches a Role Profile. Fails closed (returns approved: false)
     * if department info is missing, no Role Profile matches, the account is not a pending member,
     * or no active administrator exists to sponsor machine/extension grants.
     */
    async autoApprovePendingMemberByDepartment(input: {
        accountId: string;
        deptInfo: AccountDepartmentInfo | null;
        allDeptInfos?: readonly AccountDepartmentInfo[];
        displayName?: string | null;
    }): Promise<{ approved: boolean; roleProfileId?: string; roleProfileName?: string; matchedDeptId?: string; reason?: string }> {
        const infos = input.allDeptInfos && input.allDeptInfos.length > 0
            ? input.allDeptInfos
            : (input.deptInfo ? [input.deptInfo] : []);
        if (infos.length === 0) return { approved: false, reason: 'department_unknown' };
        let match: { profile: RoleProfile; matchedDeptId: string } | null = null;
        for (const info of infos) {
            const resolved = resolveRoleProfileForDepartment(info);
            if (!resolved) {
                return { approved: false, reason: infos.length > 1 ? 'ambiguous_departments' : 'no_matching_role' };
            }
            if (!match) {
                match = resolved;
            } else if (match.profile.id !== resolved.profile.id) {
                return { approved: false, reason: 'ambiguous_departments' };
            }
        }
        if (!match) return { approved: false, reason: 'no_matching_role' };

        const target = await db.account.findUnique({ where: { id: input.accountId }, select: publicAccount });
        if (!target || !target.enabled || target.role !== 'member' || !memberPolicyStore.isApprovalPending(target.id)) {
            return { approved: false, reason: 'not_pending_member' };
        }

        const candidateAdminIds = Array.from(new Set([match.profile.updatedBy, match.profile.createdBy].filter((id) => Boolean(id) && id !== 'system')));
        let sponsorAdmin = candidateAdminIds.length > 0
            ? await db.account.findFirst({ where: { id: { in: candidateAdminIds }, role: 'admin', enabled: true }, select: { id: true } })
            : null;
        if (!sponsorAdmin) {
            sponsorAdmin = await db.account.findFirst({ where: { role: 'admin', enabled: true }, orderBy: { createdAt: 'asc' }, select: { id: true } });
        }
        if (!sponsorAdmin) return { approved: false, reason: 'no_active_admin' };

        await this.approveMember(sponsorAdmin.id, target.id, {
            roleProfileId: match.profile.id,
            ...(input.displayName ? { adminNote: input.displayName } : {}),
        });
        return {
            approved: true,
            roleProfileId: match.profile.id,
            roleProfileName: match.profile.name,
            matchedDeptId: match.matchedDeptId,
        };
    },
    async directory(id: string) {
        const actor = await loadActor(id);
        // Shared directory deliberately excludes provider identity, email and activity;
        // it exposes only safe profile display fields (username, displayName, avatarUrl)
        // for member-grouped session lists and sharing pickers. Admin remarks (`adminNote`)
        // are included strictly for administrator callers and never exposed to regular members.
        const rows = await db.account.findMany({
            where: withHumanAccountWhere({ enabled: true }),
            select: { id: true, username: true, firstName: true, lastName: true, avatar: true, role: true },
            orderBy: { username: 'asc' },
            take: 1000,
        });
        const isAdminCaller = actor.role === 'admin' || actor.role === 'co_admin';
        const canSeeMemberNotes = isAdminCaller || actor.role === 'executive';
        const adminNotes = canSeeMemberNotes
            ? memberPolicyStore.listAdminNotes(rows.map((r) => r.id))
            : {};
        return rows.map((row) => {
            const displayName = [row.firstName, row.lastName]
                .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
                .join(' ')
                .trim() || null;
            const avatarObj = row.avatar && typeof row.avatar === 'object'
                ? (row.avatar as { path?: unknown; url?: unknown })
                : null;
            const avatarUrl = typeof avatarObj?.path === 'string' && avatarObj.path.trim()
                ? getPublicUrl(avatarObj.path.trim())
                : (typeof avatarObj?.url === 'string' && avatarObj.url.trim() ? avatarObj.url.trim() : null);
            const note = adminNotes[row.id];
            const pending = approvalView(row.id, row.role);
            return {
                id: row.id,
                username: row.username,
                displayName,
                avatarUrl,
                ...(note ? { adminNote: note } : {}),
                // Pending markers are an admin concern and only present while pending (otherwise byte-identical).
                ...(isAdminCaller && pending.approvalPending ? pending : {}),
            };
        });
    },
    async getOnboardingDefaults(actorId: string) {
        const actor = await loadActor(actorId);
        requireAdmin(actor);
        const stored = onboardingStore.getDefaultPreset();
        const availableExtensions = listAvailableOnboardingExtensions(actor.id);
        const availableSet = new Set(availableExtensions.map((item) => item.id));
        // Filter out retired machines or unavailable extensions on read so the UI stays accurate.
        const existingMachines = stored.machines.length
            ? await db.machine.findMany({
                  where: { id: { in: stored.machines.map((m) => m.machineId) }, dataEncryptionKey: { not: null } },
                  select: { id: true },
              })
            : [];
        const existingMachineIds = new Set(existingMachines.map((m) => m.id));
        return {
            preset: {
                machines: stored.machines.filter((m) => existingMachineIds.has(m.machineId)),
                extensions: stored.extensions.filter((id) => availableSet.has(id)),
                ...(stored.policy ? { policy: stored.policy } : {}),
            },
            availableExtensions,
        };
    },
    async setOnboardingDefaults(actorId: string, presetInput: OnboardingPreset) {
        const actor = await loadActor(actorId);
        requireAdmin(actor);
        const validated = await validateOnboardingPreset(actor, presetInput);
        const saved = onboardingStore.setDefaultPreset(validated);
        await db.lmcAccessAudit.create({
            data: {
                actorId,
                targetId: 'default',
                kind: 'onboarding',
                action: 'onboarding.defaults.update',
                after: saved,
            },
        });
        return {
            preset: saved,
            availableExtensions: listAvailableOnboardingExtensions(actor.id),
        };
    },
    async update(actorId: string, targetId: string, patch: { role: AccountRole; enabled: boolean; version: number }) {
        const result = await accessTransaction(async tx => {
            const actor = await loadActor(actorId, tx);
            requireAdmin(actor);
            const target = await tx.account.findUnique({ where: { id: targetId }, select: publicAccount });
            if (!target) throw new AccessError(404, 'not_found', '账号不存在');
            if (target.accessVersion !== patch.version) throw new AccessError(409, 'account_conflict', '账号已更新，请刷新后重试');
            validateAccountChange(actor, target, patch, await tx.account.count({ where: { role: 'admin', enabled: true } }));
            const changed = target.role !== patch.role || target.enabled !== patch.enabled;
            // Promoting to admin (or saving an admin) never leaves a pending gate behind; cleared after commit.
            const clearPending = patch.role === 'admin' && memberPolicyStore.isApprovalPending(targetId);
            if (clearPending) {
                await tx.lmcAccessAudit.create({ data: { actorId, targetId, kind: 'account', action: 'account.approval.clear_admin', before: { approvalPending: true }, after: { approvalPending: false } } });
            }
            if (!changed) return { account: target, changed: false, clearPending };
            const account = await tx.account.update({ where: { id: targetId }, data: { role: patch.role, enabled: patch.enabled, accessVersion: { increment: 1 } }, select: publicAccount });
            await tx.lmcLogin.deleteMany({ where: { accountId: targetId } });
            await tx.terminalAuthRequest.updateMany({ where: { responseAccountId: targetId, consumedAt: null }, data: { consumedAt: new Date(), response: null } });
            await tx.lmcAccessAudit.create({ data: { actorId, targetId, kind: 'account', action: 'account.update', before: { role: target.role, enabled: target.enabled }, after: { role: patch.role, enabled: patch.enabled } } });
            return { account, changed: true, clearPending };
        });
        if (result.clearPending) memberPolicyStore.setApprovalPending(targetId, false, actorId);
        if (result.changed) {
            authRevocations.emit('user', targetId);
            // A disabled or re-roled account may no longer run its personal robot.
            void personalBotManager.reconcileAccount(targetId).catch(() => {});
        }
        return result.account;
    },
    async invite(actorId: string, presetOverride?: OnboardingPreset) {
        const token = randomBytes(32).toString('base64url');
        const { invitation, frozenPreset } = await accessTransaction(async tx => {
            const actor = await loadActor(actorId, tx);
            requireAdmin(actor);
            if (await tx.lmcInvitation.count({ where: { consumedAt: null, revokedAt: null, expiresAt: { gt: new Date() } } }) >= 100) throw new AccessError(429, 'invite_limit', '待使用邀请过多，请先撤销旧邀请');
            let frozen: OnboardingPreset | null = null;
            if (presetOverride !== undefined) {
                frozen = await validateOnboardingPreset(actor, presetOverride, tx);
            } else {
                const defaults = onboardingStore.getDefaultPreset();
                if (!isPresetEmpty(defaults)) {
                    const availableSet = new Set(listAvailableOnboardingExtensions(actor.id).map((item) => item.id));
                    const validMachines: OnboardingPreset['machines'] = [];
                    for (const grant of defaults.machines) {
                        const machine = await tx.machine.findUnique({
                            where: { id: grant.machineId },
                            select: { id: true, dataEncryptionKey: true },
                        });
                        if (machine?.dataEncryptionKey) validMachines.push(grant);
                    }
                    const candidate: OnboardingPreset = {
                        machines: validMachines,
                        extensions: defaults.extensions.filter((id) => availableSet.has(id)),
                        ...(defaults.policy ? { policy: defaults.policy } : {}),
                    };
                    if (!isPresetEmpty(candidate)) frozen = candidate;
                }
            }
            const invitation = await tx.lmcInvitation.create({ data: { tokenHash: digest(token), createdById: actorId, expiresAt: new Date(Date.now() + 24 * 3600_000) }, select: invitationView });
            await tx.lmcAccessAudit.create({
                data: {
                    actorId,
                    targetId: invitation.id,
                    kind: 'invitation',
                    action: 'invitation.create',
                    ...(frozen ? { after: { onboardingPreset: frozen } } : {}),
                },
            });
            return { invitation, frozenPreset: frozen };
        });
        if (frozenPreset && !isPresetEmpty(frozenPreset)) {
            onboardingStore.setInvitationPreset(invitation.id, frozenPreset);
        }
        return {
            ...invitation,
            ...(frozenPreset && !isPresetEmpty(frozenPreset) ? { preset: frozenPreset } : {}),
            token,
        }; // returned once; never logged or stored verbatim
    },
    async invitations(actorId: string) {
        requireAdmin(await loadActor(actorId));
        const list = await db.lmcInvitation.findMany({ select: invitationView, orderBy: { createdAt: 'desc' }, take: 100 });
        const presets = onboardingStore.listInvitationPresets(list.map((item) => item.id));
        return list.map((item) => (presets[item.id] ? { ...item, preset: presets[item.id] } : item));
    },
    async revokeInvitation(actorId: string, id: string) {
        await accessTransaction(async tx => {
            requireAdmin(await loadActor(actorId, tx));
            const changed = await tx.lmcInvitation.updateMany({ where: { id, revokedAt: null, consumedAt: null }, data: { revokedAt: new Date() } });
            if (!changed.count) throw new AccessError(409, 'invite_unavailable', '邀请已使用、撤销或不存在');
            await tx.lmcAccessAudit.create({ data: { actorId, targetId: id, kind: 'invitation', action: 'invitation.revoke' } });
        });
        onboardingStore.deleteInvitationPreset(id);
    },
    async accept(token: string, username: string, password: string) {
        const hash = digest(token);
        const valid = (v: { expiresAt: Date; consumedAt: Date | null; revokedAt: Date | null } | null) => v && v.expiresAt.getTime() > Date.now() && !v.consumedAt && !v.revokedAt;
        if (!valid(await db.lmcInvitation.findUnique({ where: { tokenHash: hash } }))) throw new AccessError(410, 'invite_expired', '邀请已过期、撤销或使用');
        const create = await prepareLmcAccount(username, password);
        try {
            const committed = await accessTransaction(async tx => {
                const invitation = await tx.lmcInvitation.findUnique({ where: { tokenHash: hash } });
                if (!valid(invitation)) throw new AccessError(410, 'invite_expired', '邀请已过期、撤销或使用');
                // A demoted or suspended inviter cannot leave active invitations behind.
                const inviter = await loadActor(invitation!.createdById, tx);
                requireAdmin(inviter);
                await assertUsernameAvailableForAccount(tx, null, username);
                const id = await create(tx); // New users always join as members.
                await tx.lmcInvitation.update({ where: { id: invitation!.id }, data: { consumedAt: new Date() } });
                await tx.lmcAccessAudit.create({ data: { actorId: id, targetId: id, kind: 'account', action: 'invitation.accept', after: { invitationId: invitation!.id, role: 'member' } } });

                const preset = onboardingStore.getInvitationPreset(invitation!.id);
                const appliedMachines: Array<{ machineId: string; affected: string[] }> = [];
                if (preset && preset.machines.length > 0) {
                    for (const grant of preset.machines) {
                        const machine = await tx.machine.findUnique({
                            where: { id: grant.machineId },
                            select: { id: true, accountId: true, dataEncryptionKey: true },
                        });
                        if (!machine || !machine.dataEncryptionKey || machine.accountId === id) continue;
                        const stored = await tx.lmcResourcePolicy.findUnique({
                            where: { kind_resourceId: { kind: 'machine', resourceId: machine.id } },
                            include: { grants: true },
                        });
                        if (stored && stored.ownerAccountId !== machine.accountId) continue;
                        const existingGrants = stored?.grants ?? [];
                        const updated = await tx.lmcResourcePolicy.upsert({
                            where: { kind_resourceId: { kind: 'machine', resourceId: machine.id } },
                            create: { kind: 'machine', resourceId: machine.id, ownerAccountId: machine.accountId, version: 1, adminManaged: false },
                            update: { version: { increment: 1 } },
                        });
                        const already = existingGrants.some((g) => g.accountId === id);
                        if (already) {
                            await tx.lmcResourceGrant.update({
                                where: { policyId_accountId: { policyId: updated.id, accountId: id } },
                                data: { actions: grant.actions },
                            });
                        } else {
                            await tx.lmcResourceGrant.create({
                                data: { policyId: updated.id, accountId: id, actions: grant.actions, keyEnvelope: null },
                            });
                        }
                        await tx.lmcAccessAudit.create({
                            data: {
                                actorId: inviter.id,
                                targetId: machine.id,
                                kind: 'machine',
                                action: 'onboarding.machine_grant',
                                after: { accountId: id, actions: grant.actions, version: updated.version, invitationId: invitation!.id },
                            },
                        });
                        appliedMachines.push({
                            machineId: machine.id,
                            affected: Array.from(new Set([machine.accountId, id, ...existingGrants.map((g) => g.accountId)])),
                        });
                    }
                }
                return {
                    id,
                    invitationId: invitation!.id,
                    inviterId: inviter.id,
                    appliedMachines,
                    extensionIds: preset?.extensions ?? [],
                    policy: preset?.policy ?? null,
                };
            });

            for (const change of committed.appliedMachines) {
                sharingChanges.emit('change', { kind: 'machine', resourceId: change.machineId, accountIds: change.affected });
            }
            if (committed.policy && hasCustomOnboardingPolicy(committed.policy)) {
                try {
                    const savedPolicy = memberPolicyStore.set(committed.id, committed.policy, committed.inviterId);
                    const effective = resolveEffectiveMemberPolicy(committed.id, 'member', savedPolicy);
                    await db.lmcAccessAudit.create({
                        data: {
                            actorId: committed.inviterId,
                            targetId: committed.id,
                            kind: 'account',
                            action: 'onboarding.policy_grant',
                            after: { policy: effective, invitationId: committed.invitationId } as unknown as Prisma.InputJsonValue,
                        },
                    });
                    sharingChanges.emit('change', {
                        kind: 'account',
                        resourceId: committed.id,
                        accountIds: [committed.inviterId, committed.id],
                    });
                } catch {
                    // Non-fatal: account creation and machine grants already committed cleanly.
                }
            }
            if (committed.extensionIds.length > 0) {
                try {
                    await applyOnboardingExtensions({
                        actorId: committed.inviterId,
                        targetAccountId: committed.id,
                        extensionIds: committed.extensionIds,
                    });
                } catch {
                    // Non-fatal: account creation and machine grants already committed cleanly.
                }
            }
            onboardingStore.deleteInvitationPreset(committed.invitationId);
            await provisionExternalMemory({ accountId: committed.id, username });
            return { id: committed.id };
        } catch (error) {
            if ((error as { code?: string }).code === 'P2002') throw new AccessError(409, 'username_taken', '此用户名不可用');
            throw error;
        }
    },
    async listModelUpgrades(actorId: string, limit = 30) {
        requireAdmin(await loadActor(actorId));
        return { entries: listRecentModelUpgrades(limit) };
    },
    async reconcileModelUpgrades(actorId: string) {
        requireAdmin(await loadActor(actorId));
        return reconcileAutoModelUpgrades({ trigger: 'admin_manual' });
    },
    async listRoleProfiles(actorId: string) {
        requireAdmin(await loadActor(actorId));
        const profiles = roleProfileStore.list();
        const accounts = await db.account.findMany({
            where: withHumanAccountWhere({ role: { not: 'admin' } }),
            select: { id: true, enabled: true },
            take: 1000,
        });
        const stored = memberPolicyStore.list(accounts.map((a) => a.id));
        const membersByProfile = new Map<string, string[]>();
        for (const acct of accounts) {
            const pid = stored[acct.id]?.roleProfileId;
            if (!pid) continue;
            const bucket = membersByProfile.get(pid) ?? [];
            bucket.push(acct.id);
            membersByProfile.set(pid, bucket);
        }
        return {
            profiles: profiles.map((profile) => {
                const memberIds = membersByProfile.get(profile.id) ?? [];
                return {
                    ...profile,
                    memberCount: memberIds.length,
                    memberIds,
                };
            }),
            availableExtensions: listAvailableOnboardingExtensions(actorId),
        };
    },
    async createRoleProfile(actorId: string, rawInput: RoleProfileUpsertInput) {
        const actor = await loadActor(actorId);
        requireAdmin(actor);
        validateClusterPoolsInPatch(rawInput.policy);
        if ((rawInput.machines && rawInput.machines.length > 0) || (rawInput.extensions && rawInput.extensions.length > 0)) {
            await validateOnboardingPreset(actor, {
                machines: rawInput.machines ?? [],
                extensions: rawInput.extensions ?? [],
            });
        }
        const profile = roleProfileStore.create(rawInput, actorId);
        await db.lmcAccessAudit.create({
            data: {
                actorId,
                targetId: profile.id,
                kind: 'account',
                action: 'role_profile.create',
                after: profile as unknown as Prisma.InputJsonValue,
            },
        });
        return { profile: { ...profile, memberCount: 0, memberIds: [] as string[] } };
    },
    async createRoleProfileFromMember(actorId: string, sourceAccountId: string, rawInput: RoleProfileFromMemberInput) {
        const actor = await loadActor(actorId);
        requireAdmin(actor);
        const source = await db.account.findUnique({ where: { id: sourceAccountId }, select: publicAccount });
        if (!source) throw new AccessError(404, 'not_found', '源成员账号不存在');
        const effective = resolveEffectiveMemberPolicy(source.id, source.role);
        const machineGrants = await this.getMemberMachineGrants(actorId, source.id);
        const machines: OnboardingMachineGrantPreset[] = machineGrants.grants
            .filter((g) => g.actions.includes('read'))
            .map((g) => ({
                machineId: g.machineId,
                actions: g.actions as OnboardingMachineGrantPreset['actions'],
            }));
        const created = await this.createRoleProfile(actorId, {
            name: rawInput.name,
            ...(rawInput.description !== undefined ? { description: rawInput.description } : {}),
            ...(rawInput.tone ? { tone: rawInput.tone } : {}),
            policy: {
                promptReviewLevel: effective.promptReviewLevel,
                modelPolicy: {
                    ...(Object.keys(effective.modelPolicy.allowedModels).length > 0 ? { allowedModels: effective.modelPolicy.allowedModels } : {}),
                    ...(effective.modelPolicy.allowedEffortLevels.length > 0 ? { allowedEffortLevels: effective.modelPolicy.allowedEffortLevels } : {}),
                    ...(Object.keys(effective.modelPolicy.modelEffortLevels).length > 0 ? { modelEffortLevels: effective.modelPolicy.modelEffortLevels } : {}),
                    allowFastMode: effective.modelPolicy.allowFastMode,
                    ...(effective.modelPolicy.autoUpgradeModels === false ? { autoUpgradeModels: false } : {}),
                    ...(effective.modelPolicy.workerOnlyEngines.length > 0 ? { workerOnlyEngines: effective.modelPolicy.workerOnlyEngines } : {}),
                    ...(Object.keys(effective.modelPolicy.workerOnlyModels).length > 0 ? { workerOnlyModels: effective.modelPolicy.workerOnlyModels } : {}),
                    ...(effective.modelPolicy.workerMaxEffort ? { workerMaxEffort: effective.modelPolicy.workerMaxEffort } : {}),
                },
                clusterAccess: effective.clusterAccess,
                dingtalkBotAccess: effective.dingtalkBotAccess,
            },
            machines,
            syncMachines: rawInput.syncMachines !== undefined ? rawInput.syncMachines : machines.length > 0,
            extensions: [],
        });
        const boundSourceMember = source.role !== 'admin' && rawInput.bindSourceMember !== false;
        if (boundSourceMember) {
            memberPolicyStore.set(source.id, { roleProfileId: created.profile.id }, actorId);
            sharingChanges.emit('change', { kind: 'account', resourceId: source.id, accountIds: [actorId, source.id] });
            notifyAccountAccessChanged([actorId, source.id]);
        }
        return {
            profile: {
                ...created.profile,
                memberCount: boundSourceMember ? 1 : 0,
                memberIds: boundSourceMember ? [source.id] : [],
            },
            boundSourceMember,
        };
    },
    async updateRoleProfile(actorId: string, profileId: string, rawInput: RoleProfileUpsertInput) {
        const actor = await loadActor(actorId);
        requireAdmin(actor);
        const before = roleProfileStore.get(profileId);
        if (!before) throw new AccessError(404, 'role_profile_not_found', '角色配置不存在');
        validateClusterPoolsInPatch(rawInput.policy);
        if ((rawInput.machines && rawInput.machines.length > 0) || (rawInput.extensions && rawInput.extensions.length > 0)) {
            await validateOnboardingPreset(actor, {
                machines: rawInput.machines ?? [],
                extensions: rawInput.extensions ?? [],
            });
        }
        const profile = roleProfileStore.update(profileId, rawInput, actorId);
        await db.lmcAccessAudit.create({
            data: {
                actorId,
                targetId: profile.id,
                kind: 'account',
                action: 'role_profile.update',
                before: before as unknown as Prisma.InputJsonValue,
                after: profile as unknown as Prisma.InputJsonValue,
            },
        });
        const syncResult = rawInput.syncAssignedMembers === true
            ? await this.syncRoleProfileMembers(actorId, profile.id)
            : undefined;
        const memberIds = memberPolicyStore.listAccountIdsByRoleProfile(profile.id);
        return {
            profile: {
                ...profile,
                memberCount: memberIds.length,
                memberIds,
            },
            ...(syncResult ? { syncResult } : {}),
        };
    },
    async deleteRoleProfile(actorId: string, profileId: string) {
        requireAdmin(await loadActor(actorId));
        const deleted = roleProfileStore.delete(profileId);
        const unboundAccountIds = memberPolicyStore.clearDeletedRoleProfile(profileId, actorId);
        await db.lmcAccessAudit.create({
            data: {
                actorId,
                targetId: profileId,
                kind: 'account',
                action: 'role_profile.delete',
                before: deleted as unknown as Prisma.InputJsonValue,
                after: { unboundMembers: unboundAccountIds.length } as unknown as Prisma.InputJsonValue,
            },
        });
        if (unboundAccountIds.length > 0) {
            const affected = Array.from(new Set([actorId, ...unboundAccountIds]));
            for (const targetId of unboundAccountIds) {
                sharingChanges.emit('change', { kind: 'account', resourceId: targetId, accountIds: [actorId, targetId] });
            }
            notifyAccountAccessChanged(affected);
        }
        return { deleted: true as const, unboundMembers: unboundAccountIds.length };
    },
    async applyRoleProfile(actorId: string, profileId: string, rawInput: RoleProfileApplyInput) {
        const actor = await loadActor(actorId);
        requireAdmin(actor);
        const profile = roleProfileStore.get(profileId);
        if (!profile) throw new AccessError(404, 'role_profile_not_found', '角色配置不存在');
        const requestedIds = Array.from(new Set(rawInput.accountIds));
        const bindProfile = rawInput.bindProfile !== false;

        const targets = await db.account.findMany({
            where: withHumanAccountWhere({ id: { in: requestedIds } }),
            select: publicAccount,
        });
        const targetById = new Map(targets.map((t) => [t.id, t]));
        const missingAccountIds = requestedIds.filter((id) => !targetById.has(id));
        const skippedAdminIds = targets.filter((t) => t.role === 'admin').map((t) => t.id);
        const eligible = targets.filter((t) => t.role !== 'admin');

        if (eligible.length === 0 && skippedAdminIds.length > 0 && missingAccountIds.length === 0) {
            throw new AccessError(400, 'cannot_apply_role_profile_to_admin', '管理员账号始终保留完整权限，不可套用角色配置');
        }

        const liveMachineRows = profile.syncMachines && profile.machines.length > 0
            ? await db.machine.findMany({
                where: { id: { in: profile.machines.map((m) => m.machineId) }, dataEncryptionKey: { not: null } },
                select: { id: true, accountId: true },
            })
            : [];
        if (profile.syncMachines && profile.machines.length > 0 && liveMachineRows.length === 0) {
            throw new AccessError(
                409,
                'role_profile_machines_retired',
                '该角色配置中的共享设备均已下线或失效，请先编辑角色配置更新设备后再下发',
            );
        }
        const liveMachineOwnerById = new Map(liveMachineRows.map((m) => [m.id, m.accountId]));
        const availableExts = new Set(listAvailableOnboardingExtensions(actor.id).map((item) => item.id));
        const validExtensions = profile.extensions.filter((extId) => availableExts.has(extId));
        const policyPatch = sanitizeRoleProfilePolicyForApply(profile, bindProfile);

        const appliedAccountIds: string[] = [];
        let mergedDrain: MachineRevocationDrainSummary | undefined;
        let partialFailure = false;
        try {
            for (const target of eligible) {
                const policyRes = await this.setMemberPolicy(actorId, target.id, policyPatch);
                mergedDrain = mergeDrainSummaries(mergedDrain, policyRes.drainSummary);
                if (profile.syncMachines) {
                    const applicableMachines = profile.machines.filter((m) => {
                        const owner = liveMachineOwnerById.get(m.machineId);
                        return Boolean(owner && owner !== target.id);
                    });
                    const grantRes = await this.setMemberMachineGrants(actorId, target.id, applicableMachines);
                    mergedDrain = mergeDrainSummaries(mergedDrain, grantRes.drainSummary);
                }
                if (validExtensions.length > 0) {
                    await applyOnboardingExtensions({
                        actorId,
                        targetAccountId: target.id,
                        extensionIds: validExtensions,
                    });
                }
                appliedAccountIds.push(target.id);
            }
        } catch (err) {
            partialFailure = true;
            throw err;
        } finally {
            if (!partialFailure || appliedAccountIds.length > 0) {
                await db.lmcAccessAudit.create({
                    data: {
                        actorId,
                        targetId: profile.id,
                        kind: 'account',
                        action: 'role_profile.apply',
                        after: {
                            profileId: profile.id,
                            profileName: profile.name,
                            bindProfile,
                            syncMachines: profile.syncMachines,
                            appliedAccountIds,
                            skippedAdminIds,
                            missingAccountIds,
                            ...(partialFailure ? { partialFailure: true } : {}),
                            ...(mergedDrain ? { drainSummary: mergedDrain } : {}),
                        } as unknown as Prisma.InputJsonValue,
                    },
                }).catch(() => {});
            }
        }

        return {
            profileId: profile.id,
            appliedAccountIds,
            skippedAdminIds,
            missingAccountIds,
            ...(mergedDrain ? { drainSummary: mergedDrain } : {}),
        };
    },
    async syncRoleProfileMembers(actorId: string, profileId: string) {
        requireAdmin(await loadActor(actorId));
        const profile = roleProfileStore.get(profileId);
        if (!profile) throw new AccessError(404, 'role_profile_not_found', '角色配置不存在');
        const boundIds = memberPolicyStore.listAccountIdsByRoleProfile(profile.id);
        if (boundIds.length === 0) {
            return {
                profileId: profile.id,
                appliedAccountIds: [] as string[],
                skippedAdminIds: [] as string[],
                missingAccountIds: [] as string[],
            };
        }
        return this.applyRoleProfile(actorId, profile.id, { accountIds: boundIds, bindProfile: true });
    },
};
