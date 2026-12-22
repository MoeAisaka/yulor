import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, readdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = await mkdtemp(join(tmpdir(), 'lmc-inbox-home-'));
vi.mock('@/ui/logger', () => ({ logger: { debug: vi.fn(), warn: vi.fn() } }));
vi.mock('@/configuration', () => ({ configuration: { lmcHomeDir: home } }));
const { saveAttachmentsToInbox, formatInboxNote, extractInboxNote, stripInboxNote, safeAttachmentName, looksLikeImage } = await import('./attachmentInbox');

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });
const project = async () => { const dir = await mkdtemp(join(tmpdir(), 'lmc-inbox-project-')); dirs.push(dir); return dir; };
const now = () => new Date(2026, 8, 8, 13, 5, 9);

describe('attachment inbox', () => {
    it('saves files under the project .lmc-inbox with a gitignore and a readable name', async () => {
        const dir = await project();
        const saved = await saveAttachmentsToInbox([{ data: new TextEncoder().encode('hello'), mimeType: 'text/plain', name: 'notes.txt' }], { projectPath: dir, sessionId: 's1', now });
        expect(saved).toHaveLength(1);
        expect(saved[0].path).toBe(join(dir, '.lmc-inbox', '20260908-130509-notes.txt'));
        expect(saved[0].isImage).toBe(false);
        expect(await readFile(saved[0].path, 'utf8')).toBe('hello');
        expect(await readFile(join(dir, '.lmc-inbox', '.gitignore'), 'utf8')).toBe('*\n');
    });

    it('falls back to the agent home when the project directory is unusable', async () => {
        const saved = await saveAttachmentsToInbox([{ data: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1]), mimeType: 'image/png', name: '../../evil/pic.png' }], { projectPath: '/nonexistent/dir', sessionId: 'abc/def', now });
        expect(saved[0].path).toBe(join(home, 'inbox', 'def', '20260908-130509-pic.png'));
        expect(saved[0].isImage).toBe(true);
    });

    it('numbers several files from one message and formats the note', async () => {
        const dir = await project();
        const saved = await saveAttachmentsToInbox([
            { data: new Uint8Array(2048), mimeType: 'application/pdf', name: 'a.pdf' },
            { data: new Uint8Array(10), mimeType: 'text/csv', name: 'b.csv' },
        ], { projectPath: dir, sessionId: 's', now });
        expect((await readdir(join(dir, '.lmc-inbox'))).sort()).toEqual(['.gitignore', '20260908-130509-1-a.pdf', '20260908-130509-2-b.csv']);
        expect(formatInboxNote(saved)).toBe(`\n\n[用户随消息发来的文件已保存到本机，可直接读取]\n- ${saved[0].path} (2.0 KB)\n- ${saved[1].path} (10 B)`);
        expect(formatInboxNote([])).toBe('');
        const note = formatInboxNote(saved);
        expect(extractInboxNote('请看这两张图' + note)).toEqual({ text: '请看这两张图', note });
        expect(stripInboxNote('请看这两张图' + note)).toBe('请看这两张图');
        expect(extractInboxNote(note)).toEqual({ text: '', note });
        // Ordinary user text mentioning the marker phrase without a trailing file list stays untouched.
        const plainMention = '为什么排队条里会显示 [用户随消息发来的文件已保存到本机，可直接读取]？';
        expect(extractInboxNote(plainMention)).toEqual({ text: plainMention, note: '' });
    });

    it('sanitises names and detects images by magic bytes', () => {
        expect(safeAttachmentName('..\\..\\x y.txt')).toBe('x y.txt');
        expect(safeAttachmentName('   ')).toBe('attachment');
        expect(looksLikeImage(new Uint8Array([0xff, 0xd8, 0xff, 0]))).toBe(true);
        expect(looksLikeImage(new TextEncoder().encode('%PDF'))).toBe(false);
    });

    it('keeps same-named attachments from different messages saved in the same second', async () => {
        const dir = await project();
        const saved = await Promise.all(['first image', 'second image'].map(text => saveAttachmentsToInbox([
            { data: new TextEncoder().encode(text), mimeType: 'image/jpeg', name: 'image.jpg' },
        ], { projectPath: dir, sessionId: 's', now })));
        expect(saved.map(items => items.length)).toEqual([1, 1]);
        expect(saved[0][0].path).not.toBe(saved[1][0].path);
        expect(await Promise.all(saved.map(items => readFile(items[0].path, 'utf8')))).toEqual(['first image', 'second image']);
    });

    it('never writes through a symlinked .lmc-inbox: falls back to agent home for owner sessions and rejects shared isolated sessions', async () => {
        const dir = await project();
        const outside = await project();
        await symlink(outside, join(dir, '.lmc-inbox'));

        // Non-shared owner session (e.g. Windows NTFS junction or repo symlink):
        // must never write into the symlink target, and should fall back safely to agent home.
        const fallbackSaved = await saveAttachmentsToInbox(
            [{ data: new TextEncoder().encode('safe-fallback'), mimeType: 'text/plain', name: 'pic.txt' }],
            { projectPath: dir, sessionId: 's-owner-sym', now },
        );
        expect(fallbackSaved).toHaveLength(1);
        expect(fallbackSaved[0].path).toBe(join(home, 'inbox', 's-owner-sym', '20260908-130509-pic.txt'));
        expect(await readFile(fallbackSaved[0].path, 'utf8')).toBe('safe-fallback');
        expect(await readdir(outside)).toEqual([]);

        // Shared isolated session: must refuse symlinked .lmc-inbox outright and block host home fallback.
        const prevShared = process.env.LMC_SHARED_WORKSPACE_ROOT;
        process.env.LMC_SHARED_WORKSPACE_ROOT = dir;
        try {
            await expect(saveAttachmentsToInbox(
                [{ data: new TextEncoder().encode('escape'), mimeType: 'text/plain', name: 'evil.txt' }],
                { projectPath: dir, sessionId: 's-sym', now },
            )).rejects.toThrow(/符号链接/);
            expect(await readdir(outside)).toEqual([]);

            await expect(saveAttachmentsToInbox(
                [{ data: new TextEncoder().encode('fallback'), mimeType: 'text/plain', name: 'f.txt' }],
                { projectPath: '/nonexistent/shared/dir', sessionId: 's-shared', now },
            )).rejects.toThrow(/宿主机/);
        } finally {
            if (prevShared === undefined) delete process.env.LMC_SHARED_WORKSPACE_ROOT;
            else process.env.LMC_SHARED_WORKSPACE_ROOT = prevShared;
        }
    });

    it('handles a dangling .lmc-inbox symlink without creating its target directory', async () => {
        const dir = await project();
        const outsideParent = await project();
        const danglingTarget = join(outsideParent, 'should-not-exist');
        await symlink(danglingTarget, join(dir, '.lmc-inbox'));

        const saved = await saveAttachmentsToInbox(
            [{ data: new TextEncoder().encode('hello'), mimeType: 'text/plain', name: 'a.txt' }],
            { projectPath: dir, sessionId: 's-dangling', now },
        );
        expect(saved[0].path).toBe(join(home, 'inbox', 's-dangling', '20260908-130509-a.txt'));
        expect(await readdir(outsideParent)).toEqual([]);
    });
});
