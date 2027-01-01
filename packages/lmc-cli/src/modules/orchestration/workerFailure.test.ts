import { describe, expect, it, vi } from 'vitest';
import { createWorkerFailureReporter } from './workerFailure';
const worker = () => ({ orchestration: { role: 'worker', hub: { sessionId: 'H', boundAt: 1 }, board: [
    { id: 'deploy', dispatchId: 'dispatch-original', attempt: 1, stage: 'deploy', state: 'dispatched', counterpart: 'H', title: 'deploy', firstAt: 123, updatedAt: 123 },
] } } as any);

describe('worker terminal failure reporting', () => {
    it('reports a hard crash on the executing dispatch even with a newer task queued', async () => {
        const metadata = worker();
        const row = metadata.orchestration.board[0];
        metadata.orchestration.board.push({ ...row, id: 'next', dispatchId: 'newer', updatedAt: 200 });
        const sendMail = vi.fn(async () => ({ ok: true as const }));
        const reporter = createWorkerFailureReporter({ selfId: 'W', metadata: () => metadata, updateMetadata: async () => {}, sendMail });
        reporter.observeTurnPrompt('[task deploy · attempt 1]\ndispatch  dispatch-original\ngoal  run\nacceptance  ok');
        reporter.noteTaskDelivered({ id: 'next', attempt: 1, dispatchId: 'newer' });
        await reporter.onFailure('SIGSEGV internal diagnostics');
        expect(sendMail).toHaveBeenCalledWith('H', expect.stringContaining('[report deploy · attempt 1 · failed]'));
        expect(sendMail).not.toHaveBeenCalledWith('H', expect.stringContaining('diagnostics'));
        row.attempt = 2;
        await reporter.onFailure('fatal', true);
        expect(sendMail).toHaveBeenCalledOnce();
    });

    it('reports a model rejection against the original task and deduplicates concurrent terminal events', async () => {
        let metadata = worker();
        const sendMail = vi.fn(async (_to: string, _text: string) => ({ ok: true as const }));
        const reporter = createWorkerFailureReporter({ selfId: 'W', metadata: () => metadata, updateMetadata: async u => { metadata = u(metadata); }, sendMail });
        const failure = "The 'gpt-6.1' model is not supported when using Codex with a ChatGPT account.";
        await Promise.all([reporter.onFailure(failure), reporter.onFailure(failure)]);
        await reporter.onFailure(failure);
        expect(sendMail).toHaveBeenCalledTimes(1);
        expect(sendMail.mock.calls[0]).toEqual(['H', expect.stringMatching(/\[report deploy · attempt 1 · blocked\]/)]);
        const text = sendMail.mock.calls[0][1];
        expect(text).toContain('dispatch-original'); expect(text).toContain('configuration'); expect(text).toContain('gpt-6.1');
        expect(metadata.orchestration.board[0]).toMatchObject({ state: 'blocked', attempt: 1, dispatchId: 'dispatch-original', firstAt: 123 });
    });
    it.each(['HTTP 401 authentication_error', 'connection closed', '429 quota exceeded'])('reports terminal failure %s for either engine', async detail => {
        const sendMail = vi.fn(async () => ({ ok: true as const }));
        const reporter = createWorkerFailureReporter({ selfId: 'W', metadata: worker, updateMetadata: async () => {}, sendMail });
        expect(await reporter.onFailure(detail)).toBe(true); expect(sendMail).toHaveBeenCalledOnce();
    });
    it('retries failed mail delivery and leaves hub sessions alone', async () => {
        const sendMail = vi.fn().mockResolvedValueOnce({ ok: false, error: 'offline' }).mockResolvedValue({ ok: true });
        const reporter = createWorkerFailureReporter({ selfId: 'W', metadata: worker, updateMetadata: async () => {}, sendMail });
        await reporter.onFailure('connection closed'); await reporter.onFailure('connection closed');
        expect(sendMail).toHaveBeenCalledTimes(2);
        expect(await createWorkerFailureReporter({ selfId: 'H', metadata: () => ({ orchestration: { role: 'hub', workers: [] } } as any), updateMetadata: async () => {}, sendMail }).onFailure('error')).toBe(false);
    });

    it('reports at most one active task even when stale historical dispatched entries remain on the board', async () => {
        let metadata = {
            orchestration: {
                role: 'worker',
                hub: { sessionId: 'H', boundAt: 1 },
                board: [
                    { id: 'current', dispatchId: 'd-cur', attempt: 1, state: 'dispatched', counterpart: 'H', title: 'cur', firstAt: 200, updatedAt: 200 },
                    { id: 'stale-1', dispatchId: 'd-old-1', attempt: 1, state: 'dispatched', counterpart: 'H', title: 'old1', firstAt: 100, updatedAt: 100 },
                    { id: 'stale-2', dispatchId: 'd-old-2', attempt: 1, state: 'dispatched', counterpart: 'H', title: 'old2', firstAt: 50, updatedAt: 50 },
                ],
            },
        } as any;
        const sendMail = vi.fn(async (_to: string, _text: string) => ({ ok: true as const }));
        const reporter = createWorkerFailureReporter({ selfId: 'W', metadata: () => metadata, updateMetadata: async u => { metadata = u(metadata); }, sendMail });
        reporter.observeTurnPrompt('[task current · attempt 1]\ndispatch  d-cur\ngoal  run\nacceptance  ok');
        expect(await reporter.onFailure('429 quota exceeded')).toBe(true);
        expect(sendMail).toHaveBeenCalledTimes(1);
        expect(sendMail.mock.calls[0][1]).toContain('[report current · attempt 1 · blocked]');
    });
});
