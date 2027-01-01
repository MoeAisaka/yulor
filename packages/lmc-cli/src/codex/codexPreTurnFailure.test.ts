import { describe, expect, it, vi } from 'vitest';
import { createWorkerFailureReporter } from '@/modules/orchestration/workerFailure';
import { createSpecialistUnreportedTurnGuard } from '@/modules/yulor/specialistRuntime';
import { AccountModelSelectionError } from './accountModelGuard';
import { reportCodexPreTurnFailure } from './runCodex';

describe('Codex pre-turn failure reporting', () => {
    const error = new AccountModelSelectionError('private provider diagnostics');
    function specialist(status = 'running') {
        const post = vi.fn().mockResolvedValue({});
        const guard = createSpecialistUnreportedTurnGuard({
            runId: 'sr_1234567890', sessionId: 'lead', serverUrl: 'https://example.test',
            getAuthToken: () => 'test', hasPendingMessages: () => true,
            httpClient: { get: async () => ({ data: { run: { status } } }), post },
        });
        guard.onTurnStarted();
        return { guard, post };
    }

    function targets() {
        const { guard, post } = specialist();
        const worker = createWorkerFailureReporter({
            selfId: 'W', metadata: () => null, sendMail: vi.fn(), updateMetadata: vi.fn(),
        });
        const onFailure = vi.spyOn(worker, 'onFailure');
        const report = async (failure: unknown, cancellation?: { requested: boolean; signal: AbortSignal }) => {
            await reportCodexPreTurnFailure(guard, null, failure, cancellation);
            await reportCodexPreTurnFailure(null, worker, failure, cancellation);
        };
        return { post, onFailure, report };
    }

    it('ignores a preflight rejection during interrupt cleanup without suppressing the next turn', async () => {
        const { report, post, onFailure } = targets();
        const controller = new AbortController();
        const turn = { requested: false, signal: controller.signal };
        const pending = Promise.reject(error).catch(failure => report(failure, turn));
        // The interrupt has begun, but the queue wake-up in finally is still pending.
        turn.requested = true;
        await pending;
        expect(turn.signal.aborted).toBe(false);
        expect(post).not.toHaveBeenCalled();
        expect(onFailure).not.toHaveBeenCalled();

        controller.abort();
        await report(error, { requested: false, signal: controller.signal });
        expect(post).not.toHaveBeenCalled();
        expect(onFailure).not.toHaveBeenCalled();

        await report(error, { requested: false, signal: new AbortController().signal });
        expect(post).toHaveBeenCalledOnce();
        expect(onFailure).toHaveBeenCalledExactlyOnceWith('Codex turn startup failed', 'pre-turn');
    });

    it('ignores abort and cancellation errors even without an outstanding user interrupt', async () => {
        const { report, post, onFailure } = targets();
        for (const failure of [
            Object.assign(new Error('private diagnostics'), { name: 'AbortError' }),
            { code: 'ABORT_ERR' }, { code: 'ERR_ABORTED' }, { code: 'ERR_CANCELED' }, { name: 'CanceledError' },
            new Error('This operation was aborted'), new Error('Turn interrupted by user'), 'cancelled', 'User canceled the request',
        ]) await report(failure);
        expect(post).not.toHaveBeenCalled();
        expect(onFailure).not.toHaveBeenCalled();

        await report(new Error('Connection aborted by remote peer: private diagnostics'));
        expect(post).toHaveBeenCalledOnce();
        expect(JSON.stringify(post.mock.calls)).not.toContain('private');
        expect(onFailure).toHaveBeenCalledExactlyOnceWith('Codex turn startup failed', 'pre-turn');
    });

    it('reports the bound run immediately even with queued input and never forwards diagnostics', async () => {
        const { guard, post } = specialist();
        await reportCodexPreTurnFailure(guard, null, error);
        await reportCodexPreTurnFailure(guard, null, error);
        expect(post).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/sr_1234567890\/report$/),
            { action: 'fail', automatic: true, sessionId: 'lead', error: expect.stringContaining('模型校验失败') }, expect.anything());
        expect(JSON.stringify(post.mock.calls)).not.toContain('private');
    });

    it('respects explicit reports, approval pauses and server terminal state', async () => {
        for (const status of ['completed', 'failed', 'cancelled', 'needs_approval', 'explicit', 'paused']) {
            const { guard, post } = specialist(['explicit', 'paused'].includes(status) ? 'running' : status);
            if (status === 'explicit') guard.markExplicitReport();
            if (status === 'paused') guard.markAwaitingApproval();
            await reportCodexPreTurnFailure(guard, null, error);
            expect(post).not.toHaveBeenCalled();
        }
    });

    it('fails only the active worker dispatch, leaving completed tasks and ordinary sessions alone', async () => {
        const sendMail = vi.fn().mockResolvedValue({ ok: true });
        const row = { id: 'work', dispatchId: 'original', attempt: 1, state: 'dispatched', counterpart: 'H', updatedAt: 1 };
        const metadata: any = { orchestration: { role: 'worker', hub: { sessionId: 'H', boundAt: 1 },
            board: [row, { ...row, id: 'queued', updatedAt: 2 }] } };
        const worker = () => createWorkerFailureReporter({ selfId: 'W', metadata: () => metadata, sendMail, updateMetadata: async () => {} });
        const prompt = '[task work · attempt 1]\ndispatch  original\ngoal  test\nacceptance  ok';
        const reporter = worker();
        reporter.observeTurnPrompt(prompt);
        await reportCodexPreTurnFailure(null, reporter, error);
        await reportCodexPreTurnFailure(null, reporter, error);
        expect(sendMail).toHaveBeenCalledExactlyOnceWith('H', expect.stringContaining('[report work · attempt 1 · failed]'));
        expect(sendMail.mock.calls[0][1]).toContain('original');
        row.state = 'done';
        const closed = worker();
        closed.observeTurnPrompt(prompt);
        await reportCodexPreTurnFailure(null, closed, error);
        metadata.orchestration = undefined;
        await reportCodexPreTurnFailure(null, worker(), error);
        expect(sendMail).toHaveBeenCalledOnce();
    });
});
