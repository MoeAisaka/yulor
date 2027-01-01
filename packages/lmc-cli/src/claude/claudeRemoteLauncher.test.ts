import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoardEntry, Metadata } from '@/api/types';
import { ConversationUnavailable } from '@/modules/common/missingConversation';
import { createWorkerFailureReporter } from '@/modules/orchestration/workerFailure';
import { ClaudeContextResetRequired, claudeRemote } from './claudeRemote';
import { claudeRemoteLauncher } from './claudeRemoteLauncher';
import type { Session } from './session';

vi.mock('./claudeRemote', async importOriginal => ({
    ...await importOriginal<typeof import('./claudeRemote')>(),
    claudeRemote: vi.fn(),
}));
vi.mock('@/utils/terminalStdinCleanup', () => ({ cleanupStdinAfterInk: vi.fn() }));

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.mocked(claudeRemote).mockReset();
});

async function launch(
    outcome: 'throw' | 'eof' | 'cancel' | 'idle' | 'restart' | 'quota' | 'missing' | 'reset',
    { worker = true, consume = true, duplicate = false } = {},
) {
    vi.useFakeTimers();
    vi.stubEnv('HAPPY_REFRESH_RECEIVE_SEQ', undefined);
    const row: BoardEntry = { id: 'current', dispatchId: 'original', attempt: 1, state: 'dispatched',
        stage: 'build', title: 'build', counterpart: 'H', firstAt: 1, updatedAt: 1 };
    let metadata: Metadata = {
        path: 'fixture', host: 'fixture', homeDir: '.', happyHomeDir: '.', happyLibDir: '.', happyToolsDir: '.',
        orchestration: worker ? {
            role: 'worker', hub: { sessionId: 'H', boundAt: 1, by: 'manual' },
            board: [row, { ...row, id: 'queued', dispatchId: 'later', updatedAt: 2 }],
        } : { role: 'hub', workers: [] },
    };
    const sendMail = vi.fn(async (_id: string, _text: string) => {
        // Keep the first delivery in flight when the launcher catches the same failure.
        if (duplicate) await new Promise<void>(resolve => setTimeout(resolve, 1));
        return { ok: true as const };
    });
    const reporter = createWorkerFailureReporter({
        selfId: 'W', metadata: () => metadata, sendMail,
        updateMetadata: async update => { metadata = update(metadata); },
    });
    const handlers: Record<string, () => Promise<void>> = {};
    const onTurnFailure = vi.fn(async (detail: string, fatal?: boolean) => {
        await reporter.onFailure(detail, fatal);
    });
    // End the real /clear wait on its first queue check, after recording
    // whether delivery and the board update have already finished.
    const resetStates: (BoardEntry['state'] | undefined)[] = [];
    const alive = vi.fn();
    const session = {
        reliability: { get monitoring() { return metadata.orchestration?.role === 'worker'; }, alive, stop: vi.fn(), begin: vi.fn() },
        sessionId: null, path: process.cwd(), isSharedAccount: true,
        onTurnStarted: reporter.observeTurnPrompt, onTurnFailure, onAbort: vi.fn(),
        getRefreshSettings: () => ({}), getNativeMode: () => ({}), consumeOneTimeFlags: vi.fn(),
        queue: {
            size: () => 0,
            isClosed: () => {
                resetStates.push(metadata.orchestration?.board?.find(r => r.id === 'current')?.state);
                return true;
            },
            waitForMessagesAndGetAsString: async () => ({
                message: '[task current · attempt 1]\ndispatch  original\ngoal  build\nacceptance  ok',
                hash: 'mode', mode: {}, isolate: outcome === 'restart',
            }),
        },
        client: {
            getMetadata: () => metadata, updateAgentState: vi.fn(), updateMetadata: vi.fn(),
            on: vi.fn(), off: vi.fn(), sendSessionEvent: vi.fn(), closeClaudeSessionTurn: vi.fn(),
            rpcHandlerManager: {
                registerHandler: (name: string, fn: () => Promise<void>) => { handlers[name] = fn; },
                unregisterHandler: vi.fn(),
            },
        },
    };
    vi.mocked(claudeRemote).mockImplementationOnce(async opts => {
        if (!worker && outcome === 'idle') {
            opts.onStreamActivity?.();
            metadata = { ...metadata, orchestration: { role: 'worker', hub: { sessionId: 'H', boundAt: 1, by: 'manual' }, board: [] } };
            opts.onStreamActivity?.();
        }
        if (consume && outcome !== 'idle') await opts.nextMessage();
        if (outcome === 'reset' || outcome === 'missing') {
            const failure = outcome === 'reset'
                ? new ClaudeContextResetRequired('private-resume-id', !consume)
                : new ConversationUnavailable('Claude');
            failure.message += ' private diagnostics 429';
            if (duplicate) void reporter.onFailure('Claude worker exited unexpectedly', true);
            throw failure;
        }
        if (outcome === 'eof' || outcome === 'restart') return;
        if (outcome === 'cancel') void handlers.abort();
        if (outcome === 'quota') throw new Error('429 quota exceeded');
        throw new Error('Claude Code process exited with code 1: private diagnostics');
    }).mockImplementation(async () => { void handlers.switch(); });

    const run = claudeRemoteLauncher(session as unknown as Session);
    // The report must already be delivered before the first 500ms backoff.
    await vi.advanceTimersByTimeAsync(0);
    if (duplicate) await vi.advanceTimersByTimeAsync(1);
    const callsBeforeBackoff = sendMail.mock.calls.length;
    await vi.advanceTimersByTimeAsync(500);
    await run;
    return { alive, sendMail, onTurnFailure, callsBeforeBackoff, resetStates, board: metadata.orchestration?.board };
}

describe('Claude worker launch failures', () => {
    it('listens for thinking activity after a live switch to worker mode', async () => {
        const { alive } = await launch('idle', { worker: false });
        expect(alive).toHaveBeenCalledOnce();
    });
    it.each(['throw', 'eof'] as const)('reports only the consumed dispatch on early %s', async outcome => {
        const { sendMail, board, callsBeforeBackoff } = await launch(outcome);
        expect(callsBeforeBackoff).toBe(1);
        expect(sendMail).toHaveBeenCalledOnce();
        expect(sendMail).toHaveBeenCalledWith('H', expect.stringContaining('[report current · attempt 1 · failed]'));
        expect(sendMail.mock.calls[0][1]).toContain('original');
        expect(sendMail.mock.calls[0][1]).not.toContain('private diagnostics');
        expect(board?.find(r => r.id === 'current')?.state).toBe('failed');
        expect(board?.find(r => r.id === 'queued')?.state).toBe('dispatched');
    });

    it.each(['cancel', 'idle', 'restart'] as const)('does not blame a task for %s', async outcome => {
        expect((await launch(outcome)).onTurnFailure).not.toHaveBeenCalled();
    });

    it('leaves non-worker launch handling unchanged', async () => {
        expect((await launch('throw', { worker: false })).onTurnFailure).not.toHaveBeenCalled();
    });

    describe.each(['missing', 'reset'] as const)('%s conversation', outcome => {
        it('fails only the consumed dispatch before backoff or waiting for /clear', async () => {
            const { sendMail, onTurnFailure, callsBeforeBackoff, resetStates, board } = await launch(outcome);
            expect(onTurnFailure).toHaveBeenCalledExactlyOnceWith('Claude conversation unavailable', true);
            expect(callsBeforeBackoff).toBe(1);
            expect(sendMail).toHaveBeenCalledExactlyOnceWith('H', expect.stringContaining('[report current · attempt 1 · failed]'));
            expect(sendMail.mock.calls[0][1]).toContain('original');
            expect(sendMail.mock.calls[0][1]).not.toMatch(/private|429|later/);
            expect(board?.find(r => r.id === 'current')?.state).toBe('failed');
            expect(board?.find(r => r.id === 'queued')?.state).toBe('dispatched');
            if (outcome === 'reset') expect(resetStates[0]).toBe('failed');
        });

        it('deduplicates a terminal failure already being reported for the same dispatch', async () => {
            const { sendMail, onTurnFailure, resetStates } = await launch(outcome, { duplicate: true });
            expect(onTurnFailure).toHaveBeenCalledOnce();
            expect(sendMail).toHaveBeenCalledOnce();
            if (outcome === 'reset') expect(resetStates[0]).toBe('failed');
        });

        it('does not fail an unconsumed assignment', async () => {
            const idle = await launch(outcome, { consume: false });
            expect(idle.onTurnFailure).not.toHaveBeenCalled();
            expect(idle.sendMail).not.toHaveBeenCalled();
            expect(idle.board?.map(r => r.state)).toEqual(['dispatched', 'dispatched']);
        });

        it('does not report a non-worker session', async () => {
            expect((await launch(outcome, { worker: false })).onTurnFailure).not.toHaveBeenCalled();
        });
    });

    it('retains the blocked quota classification', async () => {
        const { sendMail } = await launch('quota');
        expect(sendMail).toHaveBeenCalledWith('H', expect.stringContaining('[report current · attempt 1 · blocked]'));
        expect(sendMail.mock.calls[0][1]).toContain('quota');
    });
});
