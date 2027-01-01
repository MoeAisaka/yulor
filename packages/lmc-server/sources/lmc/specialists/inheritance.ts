import { businessSummary } from './boundContext';
import type { RuntimeScope } from '../access/runtimeScope';
import { specialistStore } from './store';
import { isGroupPublicSpecialist } from './groupAccess';
import type { SpecialistRun } from './types';

type Ledger = Pick<typeof specialistStore, 'getRun' | 'getSpecialist'>;

function activeRun(accountId: string, scope: RuntimeScope | null, ledger: Ledger) {
    if (!scope?.specialistService || scope.specialistChildWorker || scope.botMode || scope.quickAsk || scope.confidential
        || !scope.specialistId || !scope.specialistRunId || !scope.sessionId) return null;
    const run = ledger.getRun(scope.specialistRunId);
    const spec = ledger.getSpecialist(scope.specialistId);
    if (!spec?.enabled || !run || run.id !== scope.specialistRunId || run.specialistId !== spec.id
        || spec.id !== scope.specialistId || spec.serviceAccountId !== accountId || run.sessionId !== scope.sessionId
        || run.triggerKind !== 'manual' || !['queued', 'running'].includes(run.status)
        || !run.executionSnapshot || run.executionSnapshot.memoryOwnerId !== spec.ownerAccountId
        || run.executionSnapshot.machineId !== scope.machineId || run.executionSnapshot.memoryScope !== spec.memoryScope) return null;
    return { run, spec };
}

export function manualCaller(accountId: string, scope: RuntimeScope | null, ledger: Ledger = specialistStore) {
    const active = activeRun(accountId, scope, ledger);
    const run = active?.run;
    return run?.executionSnapshot?.inheritMember && !run.dingtalkGroupReplyTarget && run.triggeredByAccountId
        && run.triggeredByAccountId !== accountId ? run.triggeredByAccountId : null;
}

export function sourceReader(accountId: string, scope: RuntimeScope | null, target: string, ledger: Ledger = specialistStore) {
    const caller = manualCaller(accountId, scope, ledger);
    return caller && ledger.getRun(scope!.specialistRunId!)?.sourceSessionId === target ? caller : null;
}

export type GroupPrincipal = { hostId: string; speakerId: string | null; speakerStaffId?: string; conversationId: string };
// Capture the turn once. A later speaker must never change the identity of work already dispatched.
// No credentials are stored, and a restart or eviction drops the grant.
const groupRuns = new Map<string, GroupPrincipal>();

export function bindGroupRun(run: SpecialistRun, principal: GroupPrincipal) {
    if (!run.dingtalkGroupReplyTarget || run.dingtalkGroupReplyTarget.conversationId !== principal.conversationId
        || run.dingtalkGroupReplyTarget.senderStaffId !== principal.speakerStaffId
        || (run.triggeredByAccountId && run.triggeredByAccountId !== principal.speakerId) || run.triggerKind !== 'manual' || groupRuns.has(run.id)) return;
    groupRuns.set(run.id, { ...principal });
    if (groupRuns.size > 2048) groupRuns.delete(groupRuns.keys().next().value!);
}

export function groupRunPrincipal(accountId: string, scope: RuntimeScope | null, ledger: Ledger = specialistStore) {
    if (!scope?.specialistRunId) return null;
    const principal = groupRuns.get(scope.specialistRunId);
    if (!principal) return null;
    const active = activeRun(accountId, scope, ledger);
    if (!active || !isGroupPublicSpecialist(active.spec)
        || (active.run.triggeredByAccountId && active.run.triggeredByAccountId !== principal.speakerId)
        || active.run.dingtalkGroupReplyTarget?.senderStaffId !== principal.speakerStaffId
        || active.run.dingtalkGroupReplyTarget?.conversationId !== principal.conversationId) return null;
    return principal;
}

/** Only ordinary, unlocked member chats can supply a transcript or a shared project. */
export async function readableSource(tag: string, value: unknown) {
    const meta = value as Record<string, unknown> | null;
    if (!meta || meta.dingtalkBot || meta.locked || meta.quickAsk || meta.loungeQuickAsk || meta.specialist
        || /^(?:dm|dingtalk|specialist-worker):/.test(tag)) return false;
    return (await businessSummary(tag, async () => value)) !== null;
}
