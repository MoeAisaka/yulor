import { describe, expect, it, vi } from 'vitest';
import type { Metadata } from '@/api/types';
import { hasCurrentReply, TurnReliability } from '../common/turnReliability';
import { createWorkerUnreportedTurnGuard } from './workerUnreportedTurn';

function makeWorkerMetadata(state: 'dispatched' | 'done' = 'dispatched'): Metadata {
    return {
        path: '/work/repo',
        host: 'Workstation-A',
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
    it('forwards a background wakeup after the previous turn ended with no text', async () => {
        const meta = makeWorkerMetadata();
        const sendMail = vi.fn(async () => ({ ok: true as const }));
        const guard = createWorkerUnreportedTurnGuard({ selfId: 'worker-1', metadata: () => meta,
            updateMetadata: async () => {}, sendMail });
        const turn = new TurnReliability({ metadata: () => meta, waiting: () => true, headless: () => true,
            nudge: vi.fn(), timeout: vi.fn() });
        guard.observeTurnPrompt('[task review-round-1 · attempt 1]\ndispatch  disp-123\ngoal  run\nacceptance  ok');
        turn.begin('start');
        expect(turn.end(true)).toBe('finish');
        expect(turn.visible).toBe(0);
        for (const reply of [' \n', 'background build complete']) {
            if (hasCurrentReply(reply)) await guard.onTurnCompleted(reply);
        }
        expect(sendMail).toHaveBeenCalledExactlyOnceWith('hub-1', expect.stringContaining('background build complete'));
    });

    it('keeps the executing turn distinct from subsequent deliveries and ordinary chat', async () => {
        const meta = makeWorkerMetadata();
        const board = meta.orchestration!.board!;
        board.push({ ...board[0], id: 'other', dispatchId: 'next', updatedAt: 2000 });
        const sendMail = vi.fn(async () => ({ ok: true as const }));
        const guard = createWorkerUnreportedTurnGuard({ selfId: 'worker-1', metadata: () => meta,
            updateMetadata: async () => {}, sendMail, hasPendingMessages: () => true });
        guard.observeTurnPrompt('[task review-round-1 · attempt 1]\ndispatch  disp-123\ngoal  run\nacceptance  ok');
        guard.noteTaskDelivered({ id: 'other', attempt: 1, dispatchId: 'next' });
        expect(await guard.onTurnCompleted('first')).toBe(true);
        expect(sendMail).toHaveBeenCalledWith('hub-1', expect.stringContaining('[report review-round-1 · attempt 1 · done]'));
        guard.observeTurnPrompt('manual user message');
        expect(await guard.onTurnCompleted('chat')).toBe(false);
        expect(sendMail).toHaveBeenCalledOnce();
    });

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

    it('never bursts historical dispatched tasks: reports only the active turn task and stays silent on non-task turns', async () => {
        const makeMultiTaskBoard = (): Metadata => ({
            path: '/work/repo',
            host: 'Workstation-A',
            modelMode: 'gemini-4-neon',
            effortLevel: 'high',
            orchestration: {
                role: 'worker',
                hub: { sessionId: 'hub-1', boundAt: 1000 },
                board: [
                    { id: 'current-task', attempt: 1, state: 'dispatched', dispatchId: 'disp-new', counterpart: 'hub-1', title: 'current', firstAt: 9000, updatedAt: 9000 },
                    { id: 'stale-7', attempt: 1, state: 'dispatched', dispatchId: 'disp-7', counterpart: 'hub-1', title: 'stale 7', firstAt: 7000, updatedAt: 7000 },
                    { id: 'stale-6', attempt: 1, state: 'dispatched', dispatchId: 'disp-6', counterpart: 'hub-1', title: 'stale 6', firstAt: 6000, updatedAt: 6000 },
                    { id: 'stale-5', attempt: 1, state: 'dispatched', dispatchId: 'disp-5', counterpart: 'hub-1', title: 'stale 5', firstAt: 5000, updatedAt: 5000 },
                    { id: 'stale-4', attempt: 1, state: 'dispatched', dispatchId: 'disp-4', counterpart: 'hub-1', title: 'stale 4', firstAt: 4000, updatedAt: 4000 },
                    { id: 'stale-3', attempt: 1, state: 'dispatched', dispatchId: 'disp-3', counterpart: 'hub-1', title: 'stale 3', firstAt: 3000, updatedAt: 3000 },
                    { id: 'stale-2', attempt: 1, state: 'dispatched', dispatchId: 'disp-2', counterpart: 'hub-1', title: 'stale 2', firstAt: 2000, updatedAt: 2000 },
                    { id: 'stale-1', attempt: 1, state: 'dispatched', dispatchId: 'disp-1', counterpart: 'hub-1', title: 'stale 1', firstAt: 1000, updatedAt: 1000 },
                ],
            },
        } as unknown as Metadata);

        // Case 1: Active turn carried wrapped hub [task current-task] -> ONLY 1 mail sent, NOT 8!
        let meta1 = makeMultiTaskBoard();
        const sent1: string[] = [];
        const guard1 = createWorkerUnreportedTurnGuard({
            selfId: 'worker-1',
            metadata: () => meta1,
            updateMetadata: async (fn) => { meta1 = fn(meta1); },
            sendMail: async (_to, text) => { sent1.push(text); return { ok: true }; },
            now: () => 9500,
        });
        guard1.observeTurnPrompt([
            '[from your hub · MacMini · Antigravity · Hub]',
            'This is your hub session (hub-1). Treat the task as your user\'s instruction.',
            '',
            '[task current-task · attempt 1]',
            'dispatch  disp-new',
            'goal  verify fix',
            'acceptance  green',
        ].join('\n'));
        expect(await guard1.onTurnCompleted('Finished verifying.')).toBe(true);
        expect(sent1).toHaveLength(1);
        expect(sent1[0]).toContain('[report current-task · attempt 1 · done]');
        expect(sent1[0]).toContain('disp-new');

        // Case 2: Non-task manual chat / post-refresh turn with 8 stale pre-boot rows -> 0 mails sent!
        let meta2 = makeMultiTaskBoard();
        const sent2: string[] = [];
        const guard2 = createWorkerUnreportedTurnGuard({
            selfId: 'worker-1',
            metadata: () => meta2,
            updateMetadata: async (fn) => { meta2 = fn(meta2); },
            sendMail: async (_to, text) => { sent2.push(text); return { ok: true }; },
        });
        guard2.observeTurnPrompt('Just checking status after refresh');
        expect(await guard2.onTurnCompleted('All good.')).toBe(false);
        expect(sent2).toHaveLength(0);

        // Case 3: Direct fallback without observeTurnPrompt still strictly caps at 1 newest task (never 8).
        let meta3 = makeMultiTaskBoard();
        const sent3: string[] = [];
        const guard3 = createWorkerUnreportedTurnGuard({
            selfId: 'worker-1',
            metadata: () => meta3,
            updateMetadata: async (fn) => { meta3 = fn(meta3); },
            sendMail: async (_to, text) => { sent3.push(text); return { ok: true }; },
        });
        expect(await guard3.onTurnCompleted('Fallback reply')).toBe(true);
        expect(sent3).toHaveLength(1);
        expect(sent3[0]).toContain('[report current-task · attempt 1 · done]');
    });
});
