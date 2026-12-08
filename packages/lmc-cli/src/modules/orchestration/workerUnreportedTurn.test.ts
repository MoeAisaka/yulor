import { describe, expect, it, vi } from 'vitest';
import type { Metadata } from '@/api/types';
import { createWorkerUnreportedTurnGuard } from './workerUnreportedTurn';

function makeWorkerMetadata(state: 'dispatched' | 'done' = 'dispatched'): Metadata {
    return {
        path: '/work/repo',
        host: 'Yukina-work',
        modelMode: 'gemini-4-neon',
        effortLevel: 'high',
        orchestration: {
            role: 'worker',
            hub: { sessionId: 'hub-1', boundAt: 1000 },
            board: [
                {
                    id: 'review-round-1',
                    attempt: 1,
                    state,
                    dispatchId: 'disp-123',
                    counterpart: 'hub-1',
                    summary: 'Review commit',
                    updatedAt: 1000,
                },
            ],
        },
    } as unknown as Metadata;
}

describe('createWorkerUnreportedTurnGuard', () => {
    it('auto-forwards final assistant reply as a standard [report] envelope when worker ends turn without report_task', async () => {
        let meta = makeWorkerMetadata('dispatched');
        const sent: Array<{ to: string; text: string }> = [];
        const onReportDone = vi.fn();
        const notifySession = vi.fn();

        const guard = createWorkerUnreportedTurnGuard({
            selfId: 'worker-1',
            metadata: () => meta,
            updateMetadata: async (fn) => { meta = fn(meta); },
            sendMail: async (to, text) => {
                sent.push({ to, text });
                return { ok: true };
            },
            onReportDone,
            notifySession,
            now: () => 2000,
        });

        const forwarded = await guard.onTurnCompleted('CHANGES_REQUESTED: 0 P0 / 6 P1 / 5 P2\nDetailed findings...');
        expect(forwarded).toBe(true);
        expect(sent).toHaveLength(1);
        expect(sent[0]!.to).toBe('hub-1');
        expect(sent[0]!.text).toContain('[report review-round-1 · attempt 1 · done]');
        expect(sent[0]!.text).toContain('dispatch');
        expect(sent[0]!.text).toContain('disp-123');
        expect(sent[0]!.text).toContain('CHANGES_REQUESTED: 0 P0 / 6 P1 / 5 P2');
        expect(meta.orchestration?.board?.[0]?.state).toBe('done');
        expect(onReportDone).toHaveBeenCalledTimes(1);
        expect(notifySession).toHaveBeenCalledTimes(1);

        // Subsequent turn completion must not duplicate the report.
        const second = await guard.onTurnCompleted('ignored');
        expect(second).toBe(false);
        expect(sent).toHaveLength(1);
    });

    it('is a no-op when report_task already closed the board entry, or when a schedule/queued prompt is active', async () => {
        const sendMail = vi.fn(async () => ({ ok: true as const }));

        const alreadyReported = createWorkerUnreportedTurnGuard({
            selfId: 'worker-1',
            metadata: () => makeWorkerMetadata('done'),
            updateMetadata: async () => {},
            sendMail,
        });
        expect(await alreadyReported.onTurnCompleted('done')).toBe(false);

        const withSchedule = createWorkerUnreportedTurnGuard({
            selfId: 'worker-1',
            metadata: () => makeWorkerMetadata('dispatched'),
            updateMetadata: async () => {},
            sendMail,
            hasActiveScheduledTask: () => true,
        });
        expect(await withSchedule.onTurnCompleted('waiting on timer')).toBe(false);

        const withPending = createWorkerUnreportedTurnGuard({
            selfId: 'worker-1',
            metadata: () => makeWorkerMetadata('dispatched'),
            updateMetadata: async () => {},
            sendMail,
            hasPendingMessages: () => true,
        });
        expect(await withPending.onTurnCompleted('more queued')).toBe(false);

        const afterExplicitReport = createWorkerUnreportedTurnGuard({
            selfId: 'worker-1',
            metadata: () => makeWorkerMetadata('dispatched'),
            updateMetadata: async () => {},
            sendMail,
        });
        afterExplicitReport.markExplicitReport();
        expect(await afterExplicitReport.onTurnCompleted('explicitly reported newer task')).toBe(false);

        expect(sendMail).not.toHaveBeenCalled();
    });
});
