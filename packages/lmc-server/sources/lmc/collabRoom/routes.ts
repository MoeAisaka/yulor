import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AccessError } from '../access/policy';
import { isSpecialistVisibleToAccount, specialistStore } from '../specialists/store';
import type { SpecialistActor, SpecialistRouteDeps } from '../specialists/routes';
import type { DigitalSpecialist, SpecialistRun } from '../specialists/types';
import { command } from './protocol';
import { dispatchSpeaker, isGroupPublicSpecialist } from '../specialists/groupAccess';

interface Ports {
    requireActor(req: FastifyRequest, opts: { allowGroup: true }): Promise<SpecialistActor>;
    resolveGroupDispatch(actor: SpecialistActor): Promise<void>;
    bindDispatch(actor: SpecialistActor, run: SpecialistRun): void;
    checkRate(key: string, max: number): boolean;
    dispatchCreatedRun(spec: DigitalSpecialist, run: SpecialistRun): Promise<SpecialistRun>;
    revokeSessionTokensBestEffort(accountId?: string | null, sessionId?: string | null): void;
}

export function registerCollabRoom(scope: FastifyInstance<any, any, any, any>, deps: SpecialistRouteDeps, ports: Ports) {
    scope.post('/v1/lmc/specialists/collab-room', { bodyLimit: 16384 }, async (req, reply) => {
        const actor = await ports.requireActor(req, { allowGroup: true });
        const input = command.parse(req.body);
        if (input.action === 'send' && !actor.specialistService) {
            throw new AccessError(403, 'room_forbidden', '当前会话无权执行此协同操作');
        }
        const start = input.action === 'interrupt' && input.text !== '/stop';
        const stop = input.action === 'stop' || (input.action === 'interrupt' && !start);
        if (!stop && !ports.checkRate('room:' + (start ? 'start:' : '') + actor.id, start ? 5 : 90))
            throw new AccessError(429, 'rate_limited', '协同请求过于频繁');
        const audience = !actor.groupSessionId && (start || input.action === 'create') && actor.role !== 'admin'
            ? await deps.loadAudienceContext?.(actor.id).catch(() => null) : null;
        await ports.resolveGroupDispatch(actor);
        const { result, queued, cancelled } = specialistStore.roomCommand(actor, input,
            spec => actor.groupSessionId ? isGroupPublicSpecialist(spec) : (!spec.execution.allowChildWorkers || actor.role === 'admin')
                && isSpecialistVisibleToAccount(spec, actor.id, actor.role, audience), deps.now?.());
        for (const { run } of queued) ports.bindDispatch(actor, run);
        // Cancellation has committed for every generation before any remote stop can yield.
        const speaker = dispatchSpeaker(actor);
        const stops = await Promise.allSettled(cancelled.map(async run => {
            const specialist = specialistStore.getSpecialist(run.specialistId);
            if (run.pendingApproval) deps.onApprovalResolved?.({
                runId: run.id, approvalId: run.pendingApproval.id, decision: 'reject',
                actorId: speaker.id, actorDisplayName: speaker.displayName,
            });
            if (!run.sessionId) return true; // A late session is fenced by prebind and dispatch completion.
            ports.revokeSessionTokensBestEffort(specialist?.serviceAccountId, run.sessionId);
            const machineId = run.executionSnapshot?.machineId || run.machineId;
            return (await deps.stopSpecialistSession?.({ sessionId: run.sessionId, machineId }))?.ok === true;
        }));
        const runs = await Promise.all(queued.map(async ({ specialist, run }) => {
            const latest = specialistStore.getRun(run.id);
            if (latest?.status !== 'queued') return { id: run.id, status: latest?.status ?? 'cancelled' };
            const dispatched = await ports.dispatchCreatedRun(specialist, run);
            return { id: run.id, status: dispatched.status };
        }));
        if (input.action !== 'read' && input.action !== 'list') {
            deps.notifyRealtime?.([actor.id, ...cancelled.flatMap(run => {
                const s = specialistStore.getSpecialist(run.specialistId);
                return s ? [s.ownerAccountId, ...s.approverAccountIds] : [];
            })]);
            await deps.onAudit?.(speaker.id, 'collabRoom.' + (stop ? 'stop' : input.action),
                {
                    ...(actor.groupDispatch ? { source: 'dingtalk_group' } : {}),
                    roomId: 'roomId' in result ? result.roomId : undefined, cancelled: cancelled.length,
                });
        }
        reply.header('Cache-Control', 'no-store');
        return { result, runs, stopUnconfirmed: stops.filter(r => r.status === 'rejected' || !r.value).length };
    });
}
