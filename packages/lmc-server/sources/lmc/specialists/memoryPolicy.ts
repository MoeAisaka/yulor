import { memberMemorySpaceId } from '../access/nmemProvision';
import type { RuntimeScope } from '../access/runtimeScope';
import { specialistStore } from './store';
import { isOwnerExclusiveSpecialist, SPECIALIST_ID_RE, SPECIALIST_RUN_ID_RE } from './types';

export interface SpecialistMemoryGrant {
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
    if (!initial || initial.spec.memoryScope === 'public_shared_only') return {};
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
