import { describe, expect, it, vi } from 'vitest';

import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Metadata } from '@/api/types';
import { unchangedTranscript } from '@/modules/common/missingConversation';
import { extractCodexResumeFlag } from './cliArgs';
import {
    canRecoverCodexThread, codexResumeId, missingCodexThread, resumeExistingThread,
    sendWithThreadRecovery, updateCodexThreadBinding,
} from './resumeExistingThread';

const metadata = (fields: Record<string, unknown> = {}): Metadata => ({
    host: 'test', path: '.', homeDir: '.', happyHomeDir: '.', happyLibDir: '.', happyToolsDir: '.', ...fields,
});
function sessionFixture(initial = metadata()) {
    let current = initial;
    return {
        getMetadata: () => current,
        setMetadata: (value: Metadata) => { current = value; },
        updateMetadata: vi.fn(async (handler: (m: Metadata) => Metadata, _options?: { strict?: boolean }) => {
            await Promise.resolve();
            current = handler(current);
        }),
        sendSessionEvent: vi.fn(),
    };
}

describe('resumeExistingThread', () => {
    it('resumes the thread and updates session metadata', async () => {
        const client = {
            resumeThread: vi.fn().mockResolvedValue({
                threadId: '019ccca2-1a77-7481-9873-de72f3464372',
                model: 'gpt-5.4',
            }),
        };
        const session = sessionFixture(metadata({ name: 'preserved' }));
        const messageBuffer = {
            addMessage: vi.fn(),
        };

        const result = await resumeExistingThread({
            client,
            session,
            messageBuffer,
            threadId: '019ccca2-1a77-7481-9873-de72f3464372',
            cwd: '/tmp/project',
            mcpServers: { happy: { command: 'happy-mcp' } },
        });

        expect(result).toEqual({
            threadId: '019ccca2-1a77-7481-9873-de72f3464372',
            model: 'gpt-5.4',
        });
        expect(client.resumeThread).toHaveBeenCalledWith({
            threadId: '019ccca2-1a77-7481-9873-de72f3464372',
            cwd: '/tmp/project',
            mcpServers: { happy: { command: 'happy-mcp' } },
        });
        expect(session.updateMetadata).toHaveBeenCalledWith(expect.any(Function), { strict: true });
        expect(session.getMetadata()).toMatchObject({
            name: 'preserved',
            codexThreadId: '019ccca2-1a77-7481-9873-de72f3464372',
        });
        expect(messageBuffer.addMessage).toHaveBeenCalledWith(expect.stringContaining('Resumed thread'), 'status');
        expect(session.sendSessionEvent).toHaveBeenCalledWith({
            type: 'message',
            message: 'Resumed Codex thread 019ccca2-1a77-7481-9873-de72f3464372',
        });
    });

    it('gives a Chinese explanation when replacement is disallowed', async () => {
        const client = {
            resumeThread: vi.fn().mockRejectedValue(new Error('thread not found')),
        };
        const session = sessionFixture();
        const messageBuffer = {
            addMessage: vi.fn(),
        };

        await expect(
            resumeExistingThread({
                client,
                session,
                messageBuffer,
                threadId: 'thread-404',
                cwd: '/tmp/project',
                mcpServers: {},
            }),
        ).rejects.toThrow('无法恢复原会话');
    });

    it('allows a fresh start only for an explicit missing resume, before accepting a turn', async () => {
        const onMissing = vi.fn(async () => true);
        const resumeThread = vi.fn().mockRejectedValueOnce(new Error('no rollout found for thread id old'))
            .mockRejectedValueOnce(new Error('invalid credentials'));
        const options = { client: { resumeThread }, session: sessionFixture(),
            messageBuffer: { addMessage: vi.fn() }, threadId: 'old', cwd: '.', mcpServers: {}, onMissing };
        expect(await resumeExistingThread(options)).toBeNull();
        expect(options.session.updateMetadata).not.toHaveBeenCalled();
        await expect(resumeExistingThread(options)).rejects.toThrow('invalid credentials');
        expect(onMissing).toHaveBeenCalledOnce();
        for (const error of ['permission denied', 'tool not found', 'network timeout', 'rollout read failed']) {
            expect(missingCodexThread(new Error(error))).toBe(false);
        }
    });
});

describe('Codex missing thread during turn/start', () => {
    const fixture = () => ({
        threadId: 'old',
        send: vi.fn().mockRejectedValueOnce(new Error('thread not found')).mockResolvedValue('ok'),
        cancelled: vi.fn(() => false), noProgress: vi.fn(() => true),
        discard: vi.fn(async () => true), startFresh: vi.fn(async () => {}),
    });
    it('clears once and retries exactly once, even on repeat failure', async () => {
        const turn = fixture();
        expect(await sendWithThreadRecovery(turn)).toBe('ok');
        expect(turn.send).toHaveBeenCalledTimes(2);
        expect(turn.discard).toHaveBeenCalledOnce();
        expect(turn.startFresh).toHaveBeenCalledOnce();
        const failed = fixture();
        failed.send.mockRejectedValue(new Error('thread not found'));
        await expect(sendWithThreadRecovery(failed)).rejects.toThrow();
        expect(failed.send).toHaveBeenCalledTimes(2);
        expect(failed.startFresh).toHaveBeenCalledOnce();
    });
    it('does not resend if the old transcript is created while the replacement starts', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'codex-recovery-'));
        try {
            const path = join(dir, 'old.jsonl');
            const turn = fixture();
            turn.noProgress.mockImplementation(unchangedTranscript(path));
            turn.startFresh.mockImplementation(async () => { appendFileSync(path, 'tool output'); });
            await expect(sendWithThreadRecovery(turn)).rejects.toThrow('无法恢复原会话');
            expect(turn.startFresh).toHaveBeenCalledOnce();
            expect(turn.send).toHaveBeenCalledOnce();
        } finally { rmSync(dir, { recursive: true, force: true }); }
    });

    it.each(['turn/start: no rollout found for thread id other (code=-32600)',
        'tool failed: thread not found', 'thread not found after writing output', 'thread not found: permission denied',
    ])('does not replay ambiguous or unrelated errors (%s)', async reason => {
        const turn = fixture();
        turn.send.mockReset().mockRejectedValue(new Error(reason));
        await expect(sendWithThreadRecovery(turn)).rejects.toThrow(reason);
        expect(turn.discard).not.toHaveBeenCalled();
        expect(turn.send).toHaveBeenCalledOnce();
    });

    it.each(['progress', 'late progress', 'cancelled', 'not eligible', 'transport'])('does not retry on %s', async kind => {
        const turn = fixture();
        if (kind === 'progress') turn.noProgress.mockReturnValue(false);
        if (kind === 'late progress') turn.noProgress.mockReturnValueOnce(true).mockReturnValue(false);
        if (kind === 'cancelled') turn.cancelled.mockReturnValue(true);
        if (kind === 'not eligible') turn.discard.mockResolvedValue(false);
        if (kind === 'transport') turn.send.mockReset().mockRejectedValue(new Error('connection lost'));
        await expect(sendWithThreadRecovery(turn)).rejects.toThrow();
        expect(turn.send).toHaveBeenCalledOnce();
        expect(turn.startFresh).not.toHaveBeenCalled();
    });
});

describe('Codex native binding', () => {
    it.each(['legacy', 'CLI only', 'CLI with null binding'])('clears and rebinds %s after the acknowledged write, preserving concurrent edits', async kind => {
        const legacy = kind === 'legacy';
        const initial = metadata({
            ...(legacy ? { codexThreadId: 'old' } : kind === 'CLI only' ? {} : { codexThreadId: null }),
            engineThreadHistory: [{ id: 'history', engine: 'Codex', flavor: 'codex', endedAt: 1 }],
            agyConversationId: 'other-engine',
        });
        const cli = extractCodexResumeFlag(legacy ? [] : ['--resume=old']);
        const threadId = codexResumeId(cli.resumeThreadId ?? undefined, initial, null, legacy);
        expect(threadId).toBe('old');
        const session = sessionFixture(initial);
        session.updateMetadata.mockImplementationOnce(async handler => {
            handler(initial); // The first proposal lost a version race.
            await Promise.resolve();
            session.setMetadata(handler({ ...initial, name: 'concurrent' }));
        });
        const resumed = await resumeExistingThread({
            client: { resumeThread: vi.fn().mockRejectedValue(new Error('thread/resume: no rollout found for thread id old (code=-32600)')) },
            session, messageBuffer: { addMessage: vi.fn() }, threadId: threadId!, cwd: '.', mcpServers: {},
            onMissing: async expected => {
                expect(expected).toBe(initial.codexThreadId ?? undefined);
                await updateCodexThreadBinding(session, expected, undefined, current => canRecoverCodexThread('old', current, {
                    runtime: null, sessionId: 's', migratedThread: 'old', confidential: false, groupSafeOnly: false,
                }));
                return true;
            },
        });
        expect(resumed).toBeNull();
        expect(session.getMetadata()).not.toHaveProperty('codexThreadId');
        await updateCodexThreadBinding(session, undefined, 'new');
        expect(session.getMetadata()).toEqual({ ...initial, name: 'concurrent', codexThreadId: 'new' });
        expect(session.sendSessionEvent).not.toHaveBeenCalled();
    });

    it.each(['clear', 'replace', 'resume'])('never overwrites a concurrent thread during %s', async operation => {
        const expected = operation === 'replace' ? undefined : 'old';
        const session = sessionFixture(metadata({ codexThreadId: expected }));
        session.updateMetadata.mockImplementationOnce(async handler => {
            handler(session.getMetadata());
            session.setMetadata(metadata({ codexThreadId: 'newer' }));
            session.setMetadata(handler(session.getMetadata()));
        });
        const onMissing = vi.fn(async () => true);
        const result = operation === 'resume'
            ? resumeExistingThread({
                client: { resumeThread: vi.fn().mockResolvedValue({ threadId: 'old', model: 'model' }) },
                session, messageBuffer: { addMessage: vi.fn() }, threadId: 'old', cwd: '.', mcpServers: {}, onMissing,
            })
            : updateCodexThreadBinding(session, expected, operation === 'clear' ? undefined : 'new');
        await expect(result).rejects.toThrow('无法恢复原会话');
        expect(session.getMetadata().codexThreadId).toBe('newer');
        expect(onMissing).not.toHaveBeenCalled();
        expect(session.sendSessionEvent).not.toHaveBeenCalled();
    });

    it('refuses an unacknowledged binding or lost authorization during the write', async () => {
        const session = sessionFixture();
        session.updateMetadata.mockResolvedValueOnce(undefined);
        await expect(updateCodexThreadBinding(session, undefined, 'new')).rejects.toThrow('无法恢复原会话');
        const allowed = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
        await expect(updateCodexThreadBinding(session, undefined, 'new', allowed)).rejects.toThrow('无法恢复原会话');
        expect(session.getMetadata().codexThreadId).toBeUndefined();
    });

    it('stops before resending if a newer binding wins while starting fresh', async () => {
        const session = sessionFixture(metadata({ codexThreadId: 'old' }));
        const send = vi.fn().mockRejectedValueOnce(new Error('turn/start: thread not found: old (code=-32600)'));
        await expect(sendWithThreadRecovery({
            threadId: 'old', send, cancelled: () => false, noProgress: () => true,
            discard: async () => {
                await updateCodexThreadBinding(session, 'old', undefined);
                return true;
            },
            startFresh: async () => {
                session.setMetadata(metadata({ codexThreadId: 'newer' }));
                await updateCodexThreadBinding(session, undefined, 'new');
            },
        })).rejects.toThrow('无法恢复原会话');
        expect(send).toHaveBeenCalledOnce();
        expect(session.getMetadata().codexThreadId).toBe('newer');
    });

    it('does not treat a metadata failure as a missing native resume', async () => {
        const session = sessionFixture();
        session.updateMetadata.mockRejectedValueOnce(new Error('thread not found'));
        const onMissing = vi.fn(async () => true);
        await expect(resumeExistingThread({
            client: { resumeThread: vi.fn().mockResolvedValue({ threadId: 'old', model: 'model' }) },
            session, messageBuffer: { addMessage: vi.fn() }, threadId: 'old', cwd: '.', mcpServers: {}, onMissing,
        })).rejects.toThrow('thread not found');
        expect(onMissing).not.toHaveBeenCalled();
        expect(session.sendSessionEvent).not.toHaveBeenCalled();
    });
});

describe('Codex missing thread authorization', () => {
    const direct = { runtime: null, sessionId: 's', confidential: false, groupSafeOnly: false };
    const runtime = { sessionId: 's', engine: 'codex' as const, resume: true, metadata: { codexThreadId: 'old' } };
    const stored = metadata(runtime.metadata);
    it('uses the live binding on a shared resume with an incomplete launch snapshot', () => {
        const live = metadata({ codexThreadId: 'old.1', dingtalkBot: { mode: 'dm', conversationId: 'chat' } });
        const legacy = { ...runtime, metadata: { dingtalkBot: { botMode: 'dm', conversationId: 'chat' } } };
        expect(codexResumeId(undefined, live, legacy)).toBe('old.1');
        expect(codexResumeId(undefined, live, { ...legacy, resume: false })).toBeUndefined();
        expect(canRecoverCodexThread('old.1', live, { ...direct, runtime: legacy })).toBe(true);
        expect(missingCodexThread('thread/resume: no rollout found for thread id old.1 (code=-32600)', 'old.1')).toBe(true);
        expect(missingCodexThread('thread not found: old.2', 'old.1')).toBe(false);
        expect(() => codexResumeId('..', metadata(), null)).toThrow('无法恢复原会话');
    });
    it.each(['group', 'dm'])('allows only the same DingTalk %s conversation', mode => {
        const fields = { dingtalkBot: { mode, conversationId: 'chat' } };
        const source = { ...direct, groupSafeOnly: mode === 'group', runtime: { ...runtime, metadata: fields } };
        expect(canRecoverCodexThread('old', metadata(fields), source)).toBe(true);
        expect(canRecoverCodexThread('old', metadata(fields), direct)).toBe(false);
        expect(canRecoverCodexThread('old', metadata(fields), { ...source, runtime })).toBe(false);
        expect(canRecoverCodexThread('old', metadata({ dingtalkBot: { mode, conversationId: 'other' } }), source)).toBe(false);
        expect(canRecoverCodexThread('old', metadata(fields), { ...source, confidential: true })).toBe(false);
    });

    it('requires exact server or daemon provenance, never editable migration hints or a cluster flag', () => {
        const fake = metadata({ ...runtime.metadata, migratedThread: 'old', transferProvenance: { codexThreadId: 'old' },
            transferredFromAccountId: 'other', clusterManaged: true, botMode: 'dm' });
        expect(canRecoverCodexThread('old', fake, direct)).toBe(false);
        expect(canRecoverCodexThread('old', stored, { ...direct, migratedThread: 'old' })).toBe(true);
        expect(canRecoverCodexThread('old', stored, { ...direct, migratedThread: 'other' })).toBe(false);
        const cluster = { ...runtime, clusterManaged: true };
        expect(canRecoverCodexThread('old', stored, { ...direct, runtime: cluster })).toBe(false);
        const vault = { ...cluster, clusterSync: { hasVault: true, headSeq: 1, nativeSessionId: 'old' } };
        expect(canRecoverCodexThread('old', stored, { ...direct, runtime: vault })).toBe(true);
        expect(canRecoverCodexThread('old', stored, { ...direct, runtime: { ...vault, sessionId: 'other' } })).toBe(false);
        expect(canRecoverCodexThread('old', stored, { ...direct, runtime: { ...vault, engine: 'claude' } })).toBe(false);
        expect(canRecoverCodexThread('old', stored, { ...direct, runtime: { ...vault, resume: false } })).toBe(false);
        expect(codexResumeId(undefined, stored, runtime)).toBe('old');
        expect(() => codexResumeId('other', stored, runtime)).toThrow('无法恢复原会话');
        expect(() => codexResumeId('other', stored, null)).toThrow('无法恢复原会话');
    });

    it('denies confidential and both direct and shared refresh even for a migrated thread', () => {
        const source = { ...direct, migratedThread: 'old' };
        expect(canRecoverCodexThread('old', metadata({ confidential: { mode: 'executive' } }), source)).toBe(false);
        expect(canRecoverCodexThread('old', metadata({ sessionConfigState: 'queued' }), source)).toBe(false);
        expect(canRecoverCodexThread('old', stored, { ...source, runtime: {
            ...runtime, metadata: { ...runtime.metadata, sessionConfigState: 'refreshing' },
        } })).toBe(false);
        vi.stubEnv('HAPPY_REFRESH_RECEIVE_SEQ', '0');
        try { expect(canRecoverCodexThread('old', stored, source)).toBe(false); }
        finally { vi.unstubAllEnvs(); }
    });
});
