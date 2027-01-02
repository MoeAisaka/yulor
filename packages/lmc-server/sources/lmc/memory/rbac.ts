import type { LmcAccountRole } from '@/generated/client';
import { db } from '@/storage/db';
import { parseRuntimeScope } from '../access/runtimeScope';
import { hasLiveGroupSpeaker } from '../access/dingtalk/botTurnAttribution';
import { deriveSharedAccountSlug } from '../access/nmemProvision';
import { memberPolicyStore } from '../access/memberPolicies';
import { isPendingApprovalBlocked } from '../access/pendingApproval';
import { resolveSpecialistMemoryGrant } from '../specialists/memoryPolicy';
import { specialistStore } from '../specialists/store';
import { marketplaceStore } from '../marketplace/store';
import { loadAccountAudienceContext } from '../marketplace/audienceContext';
import { MemoryError, denied } from './types';

type Member = { id: string; role: LmcAccountRole; username?: string; topDeptId?: string };
export type Actor = Member & {
    web?: boolean;
    service?: { spaceId: string; shared: boolean };
    group?: boolean;
    confidential?: boolean;
    specialist?: {
        id: string;
        scope: 'personal_only' | 'department_readonly' | 'public_shared_only';
        owner: Member;
        generation?: string;
        readOnly: boolean;
    };
};
export type Grant = {
    id: string;
    kind: 'personal' | 'company' | 'confidential' | 'dept' | 'specialist' | 'service';
    ownerAccountId?: string;
    specialistId?: string;
    deptId?: string;
    writable: boolean;
    explicit?: boolean;
};
export type Verified = { userId: string; kind: string; extras?: unknown };

async function member(id: string): Promise<Member> {
    const row = await db.account.findUnique({ where: { id }, select: {
        id: true, role: true, enabled: true, username: true,
        dingtalkBinding: { select: { corpId: true, topDeptId: true, offboardedAt: true } },
    } });
    if (!row?.enabled || row.dingtalkBinding?.offboardedAt || await isPendingApprovalBlocked(id, async () => row.role)) denied();
    const binding = row.dingtalkBinding;
    let topDeptId: string | undefined;
    if (binding?.topDeptId && binding.topDeptId !== '__unassigned__' && /^[\w-]{1,64}$/.test(binding.topDeptId)) {
        const dept = await db.lmcDingtalkDepartment.findUnique({
            where: { corpId_deptId: { corpId: binding.corpId, deptId: binding.topDeptId } },
            select: { deptId: true },
        });
        topDeptId = dept?.deptId;
    }
    return { id, role: row.role, username: memberPolicyStore.resolveRuntimeUsername(id, row.username), topDeptId };
}

async function checkMemory(member: Member, sharedOnly = false) {
    const audience = sharedOnly ? null : await loadAccountAudienceContext(member.id);
    if (!marketplaceStore.memoryEnabled(member.id, member.role, sharedOnly, audience)) {
        throw new MemoryError(403, 'memory_disabled');
    }
}

export async function resolveActor(token: Verified, configOnly = false): Promise<Actor> {
    if (!['web', 'device', 'session'].includes(token.kind)) denied();
    const scope = parseRuntimeScope(token.extras);
    if ((token.kind === 'session') !== !!scope || scope?.quickAsk || scope?.specialistChildWorker) denied();
    const actor = await member(token.userId);
    if (scope?.botMode === 'group') {
        if (scope.confidential || scope.specialistService || !hasLiveGroupSpeaker(scope.sessionId)) denied();
        await checkMemory(actor, true);
        return { ...actor, group: true };
    }
    if (scope?.specialistService) {
        if (scope.botMode || scope.confidential || !scope.specialistId || !scope.specialistRunId) denied();
        const grant = await resolveSpecialistMemoryGrant(actor.id, scope, member);
        const spec = specialistStore.getSpecialist(scope.specialistId);
        if (!spec?.enabled || !spec.memoryScope) denied();
        const owner = await member(spec.ownerAccountId);
        const run = specialistStore.getRun(scope.specialistRunId);
        const snap = run?.executionSnapshot;
        if (!run || !snap || run.id !== scope.specialistRunId || spec.id !== scope.specialistId
            || spec.updatedAt !== specialistStore.getSpecialist(scope.specialistId)?.updatedAt
            || spec.serviceAccountId !== actor.id || run.specialistId !== spec.id || run.sessionId !== scope.sessionId
            || snap.machineId !== scope.machineId || snap.memoryOwnerId !== owner.id || snap.memoryScope !== spec.memoryScope
            || !['running', 'queued'].includes(run.status)) denied();
        const allowed = snap.allowedMarketplaceItemIds ?? spec.execution?.allowedMarketplaceItemIds;
        if (allowed?.length && !allowed.includes('nowledge-mem')) denied();
        await checkMemory(owner, !!run.dingtalkGroupReplyTarget || spec.memoryScope !== 'personal_only');
        if (run.dingtalkGroupReplyTarget) return { ...actor, group: true };
        if (spec.memoryScope === 'personal_only' && !grant.specialistOwnerReadOnlySpaceId) denied();
        if (spec.memoryScope === 'department_readonly' && (!owner.topDeptId || grant.specialistDeptMemorySpace !== 'dept-' + owner.topDeptId)) denied();
        return { ...actor, specialist: { id: spec.id, scope: spec.memoryScope, owner, generation: spec.memoryGeneration, readOnly: snap.permissionMode === 'read-only' } };
    }
    if (!configOnly) await checkMemory(actor);
    return { ...actor, web: token.kind === 'web', confidential: scope?.confidential };
}

export function isAdmin(actor: Actor) {
    return actor.web && actor.role === 'admin' && !actor.service && !actor.specialist && !actor.group && !actor.confidential;
}

function personal(member: Member, writable: boolean): Grant {
    return { id: 'personal:' + deriveSharedAccountSlug(member.id, member.username), kind: 'personal', ownerAccountId: member.id, writable };
}

export function grants(actor: Actor): Grant[] {
    const shared: Grant = { id: 'shared-all', kind: 'company', writable: false };
    if (actor.group) return [shared];
    if (actor.service) {
        const own: Grant = { id: actor.service.spaceId, kind: 'service', writable: true };
        return actor.service.shared ? [own, shared] : [own];
    }
    const spec = actor.specialist;
    if (spec) {
        const id = 'specialist:' + spec.id + (spec.generation ? '_' + spec.generation : '');
        const list: Grant[] = [{ id, kind: 'specialist', specialistId: spec.id,
            ownerAccountId: spec.owner.id, writable: !spec.readOnly }];
        if (spec.scope === 'personal_only') list.push(personal(spec.owner, false));
        else {
            list.push(shared);
            if (spec.scope === 'department_readonly' && spec.owner.topDeptId) {
                list.push({ id: 'dept:' + spec.owner.topDeptId, kind: 'dept', deptId: spec.owner.topDeptId, writable: false });
            }
        }
        return list;
    }
    const executive = actor.role === 'admin' || actor.role === 'executive';
    const confidential: Grant = { id: 'exec-conf', kind: 'confidential', writable: true };
    if (actor.confidential) return executive ? [confidential] : denied();
    const writable = !!isAdmin(actor);
    const list = [personal(actor, true), { ...shared, writable }];
    if (actor.topDeptId) list.push({ id: 'dept:' + actor.topDeptId, kind: 'dept', deptId: actor.topDeptId, writable });
    if (executive) list.push({ ...confidential, explicit: true });
    return list;
}
