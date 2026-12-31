import { manualCaller } from './inheritance';
import { memberMemorySpaceId } from '../access/nmemProvision';
import type { RuntimeScope } from '../access/runtimeScope';
import { specialistStore } from './store';
import { isOwnerExclusiveSpecialist, SPECIALIST_ID_RE, SPECIALIST_RUN_ID_RE } from './types';

export interface SpecialistMemoryGrant {
    specialistCallerReadOnlySpaceId?: string;
    specialistCallerDeptSpaceId?: string;
    specialistDeptMemorySpace?: string;
    specialistPersonalSpaceId?: string;
    specialistOwnerReadOnlySpaceId?: string;
}

type Member = { username?: string; topDeptId?: string | null };

/** Only additional spaces. Shared memory itself still requires both marketplace and host approval. */
export async function resolveSpecialistMemoryGrant(
    accountId: string, scope: RuntimeScope, load: (id: string) => Promise<Member | null>,
    store: Pick<typeof specialistStore, 'getSpecialist' | 'getRun'> = specialistStore,
): Promise<SpecialistMemoryGrant> {
    const initial = scope.specialistId && scope.specialistRunId
        ? { spec: store.getSpecialist(scope.specialistId) } : null;
    const callerId = manualCaller(accountId, scope, store);
    // A targeted team role can still carry a legacy personal_only setting. Its owner
    // space stays private, while the dispatcher can grant their own read-only spaces.
    if (callerId && initial?.spec && !(initial.spec.memoryScope === 'personal_only'
        && callerId === initial.spec.ownerAccountId && isOwnerExclusiveSpecialist(initial.spec))) {
        const member = await load(callerId);
        if (!member || manualCaller(accountId, scope, store) !== callerId) return {};
        const space = memberMemorySpaceId(callerId, member.username);
        if (!/^member-[A-Za-z0-9_-]{1,121}$/.test(space)) return {};
        const dept = member.topDeptId;
        const valid = dept && dept !== '__unassigned__' && /^[A-Za-z0-9_-]{1,64}$/.test(dept);
        const base = initial.spec.memoryScope === 'department_readonly'
            ? await resolveBaseMemory(accountId, scope, load, store) : {};
        if (manualCaller(accountId, scope, store) !== callerId) return {};
        return { ...base, specialistCallerReadOnlySpaceId: space,
            ...(valid ? { specialistCallerDeptSpaceId: 'dept-' + dept } : {}) };
    }
    return resolveBaseMemory(accountId, scope, load, store);
}

async function resolveBaseMemory(
    accountId: string, scope: RuntimeScope, load: (id: string) => Promise<Member | null>,
    store: Pick<typeof specialistStore, 'getSpecialist' | 'getRun'>,
): Promise<SpecialistMemoryGrant> {
    const { specialistId, specialistRunId } = scope;
    if (!scope.specialistService || !specialistId || !SPECIALIST_ID_RE.test(specialistId) || !specialistRunId
        || !SPECIALIST_RUN_ID_RE.test(specialistRunId) || scope.specialistChildWorker
        || scope.botMode || scope.quickAsk || scope.confidential) return {};
    const read = () => {
        const spec = store.getSpecialist(specialistId);
        const run = store.getRun(specialistRunId);
        if (!spec?.enabled || !run || spec.id !== specialistId || run.id !== specialistRunId
            || spec.serviceAccountId !== accountId || run.specialistId !== spec.id || !scope.sessionId || run.sessionId !== scope.sessionId
            || !['running', 'queued'].includes(run.status) || !run.executionSnapshot
            || run.executionSnapshot.memoryOwnerId !== spec.ownerAccountId || run.executionSnapshot.memoryScope !== spec.memoryScope
            || run.executionSnapshot.machineId !== scope.machineId) return null;
        return { spec, run };
    };
    const initial = read();
    if (!initial || initial.run.dingtalkGroupReplyTarget) return {};
    if (initial.spec.memoryScope === 'public_shared_only') return {};
    const ownerId = initial.spec.ownerAccountId;
    const actor = initial.run.triggeredByAccountId;
    const autonomous = actor === null && ['schedule', 'webhook'].includes(initial.run.triggerKind);
    if (!actor && !autonomous) return {};
    if (initial.spec.memoryScope === 'personal_only' && (actor && actor !== ownerId || !isOwnerExclusiveSpecialist(initial.spec))) return {};
    const [owner, caller] = await Promise.all([load(ownerId), actor && actor !== ownerId ? load(actor) : null]);
    const current = read();
    if (!owner || !current || current.spec.ownerAccountId !== ownerId || current.run.triggeredByAccountId !== actor
        || current.run.triggerKind !== initial.run.triggerKind) return {};
    const { spec } = current;
    const dept = owner.topDeptId;
    const validDept = typeof dept === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(dept) && dept !== '__unassigned__';
    if (spec.memoryScope === 'department_readonly') {
        const targets = spec.audience.deptIds;
        const authorized = targets.length === 1 ? targets[0] : dept;
        if (!validDept || spec.audience.mode !== 'targeted' || authorized !== dept
            || (actor && actor !== ownerId && caller?.topDeptId !== dept)) return {};
        return { specialistDeptMemorySpace: 'dept-' + dept };
    }
    if (spec.memoryScope !== 'personal_only' || !isOwnerExclusiveSpecialist(spec) || (actor !== ownerId && !autonomous)) return {};
    const ownerSpace = memberMemorySpaceId(ownerId, owner.username);
    if (!/^member-[A-Za-z0-9_-]{1,121}$/.test(ownerSpace)) return {};
    return {
        specialistPersonalSpaceId: 'sp-' + specialistId,
        specialistOwnerReadOnlySpaceId: ownerSpace,
        ...(validDept ? { specialistDeptMemorySpace: 'dept-' + dept } : {}),
    };
}
