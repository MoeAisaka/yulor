import type { Prisma } from '@/generated/client';
import { db } from '@/storage/db';
import { AccessError } from '../access/policy';
import type { RuntimeScope } from '../access/runtimeScope';
import { childSlots, isAdminExclusive, matchesLeadSnapshot } from './leadPolicy';
import { specialistStore } from './store';
import type { DigitalSpecialist, SpecialistRun } from './types';

export async function canMintLead(
    spec: DigitalSpecialist | null, run: SpecialistRun, tx: Prisma.TransactionClient = db,
): Promise<boolean> {
    if (!spec?.execution.allowChildWorkers || !run.executionSnapshot?.allowChildWorkers
        || !['queued', 'running'].includes(run.status)) return false;
    const liveRun = specialistStore.getRun(run.id);
    if (!liveRun || !['queued', 'running'].includes(liveRun.status)
        || liveRun.specialistId !== run.specialistId || liveRun.sessionId !== run.sessionId) return false;
    const current = specialistStore.getSpecialist(run.specialistId);
    if (!current || !matchesLeadSnapshot(current, liveRun) || !matchesLeadSnapshot(spec, run)) return false;
    return isAdminExclusive(current.ownerAccountId, current.audience, id =>
        tx.account.findUnique({ where: { id }, select: { role: true, enabled: true } }));
}

/** Service account identity is shared across runs. Only server-issued bindings grant peer access. */
export async function requireLeadRun(
    scope: RuntimeScope, accountId: string, tx: Prisma.TransactionClient = db,
) {
    const spec = scope.specialistId && specialistStore.getSpecialist(scope.specialistId);
    const run = scope.specialistRunId && specialistStore.getRun(scope.specialistRunId);
    const parent = scope.specialistChildWorker ? scope.parentSessionId : scope.sessionId;
    const denied = new AccessError(403, 'specialist_session_revoked', '专员执行节点权限已失效');
    if (!scope.specialistService || scope.botMode || scope.quickAsk || scope.confidential
        || !parent || !spec || !run || spec.serviceAccountId !== accountId || run.sessionId !== parent
        || !['queued', 'running'].includes(run.status) || !await canMintLead(spec, run, tx)) throw denied;
    if (scope.specialistChildWorker) {
        const row = await tx.session.findUnique({ where: { id: scope.sessionId }, select: { accountId: true, tag: true } });
        if (!row || row.accountId !== accountId || !childSlots(parent).includes(row.tag)) throw denied;
    } else if (!scope.allowChildWorkers || run.executionSnapshot?.machineId !== scope.machineId) throw denied;
    return { spec, run, parent };
}
