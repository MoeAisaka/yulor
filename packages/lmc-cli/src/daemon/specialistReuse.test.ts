import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { encodeClaudeProjectSlugs } from './nativeSessionTransfer';
import { resumableSpecialistHistory, specialistReuseReceipts } from './specialistReuse';

describe('specialist cross-order resume', () => {
    it.each(['claude', 'codex', 'agy'] as const)('requires actual %s history in the original profile', engine => {
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'spec-reuse-')));
        try {
            const id = 'conversation-12345678';
            const profile = join(root, 'shared-profiles', 'svc');
            const file = engine === 'claude'
                ? join(profile, 'claude-home', 'projects', encodeClaudeProjectSlugs(root)[0], id + '.jsonl')
                : engine === 'codex' ? join(profile, 'codex-home', 'sessions', '2026', 'rollout-' + id + '.jsonl')
                : join(profile, 'sessions', 'lead', 'agy-home', '.gemini', 'antigravity-cli', 'conversations', id + '.db');
            const metadata = { flavor: engine, path: root,
                [engine === 'claude' ? 'claudeSessionId' : engine === 'codex' ? 'codexThreadId' : 'agyConversationId']: id };
            const canResume = (patch = {}) => resumableSpecialistHistory({
                engine, accountId: 'svc', accountUsername: '__specialist__sp_12345678', sessionId: 'lead',
                specialistService: true, specialistId: 'sp_12345678', specialistMemberRun: true,
                specialistRunId: 'sr_1234567890', resume: true, metadata, ...patch,
            } as never, root);
            expect(canResume()).toBeNull();
            mkdirSync(dirname(file), { recursive: true });
            writeFileSync(file, '');
            expect(canResume()).toBeNull();
            writeFileSync(file, 'fixture');
            expect(canResume()).toBe(id);
            for (const patch of [{ project: 'sp_12345678' }, { accountId: 'other' }, { specialistChildWorker: true },
                { resume: false }, { metadata: { ...metadata, flavor: 'other' } }, { metadata: { path: root } }]) {
                expect(canResume(patch)).toBeNull();
            }
            rmSync(file);
            writeFileSync(join(root, 'other'), 'unrelated');
            symlinkSync(join(root, 'other'), file);
            expect(canResume()).toBeNull();
        } finally { rmSync(root, { recursive: true, force: true }); }
    });

    it('distinguishes missing, active, exited and already delivered receipts by both identities', async () => {
        const receipts = specialistReuseReceipts();
        const exited = vi.fn(async () => false);
        receipts.record('order', 'lead', false, 123);
        expect(await receipts.check('other', 'lead', exited)).toEqual({ ok: false });
        expect(await receipts.check('order', 'other', exited)).toEqual({ ok: false });
        expect(exited).not.toHaveBeenCalled();
        expect(await receipts.check('order', 'lead', exited)).toEqual({ ok: true, exited: false });
        expect(exited).toHaveBeenCalledWith(123);
        exited.mockResolvedValue(true);
        expect(await receipts.check('order', 'lead', exited)).toEqual({ ok: true, exited: true });
        receipts.record('success', 'lead', true);
        expect(await receipts.check('success', 'lead', exited)).toEqual({ ok: true, delivered: true });
        expect(exited).toHaveBeenCalledTimes(2);
    });
});
