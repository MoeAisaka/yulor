import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { isBlockedLocalOpenExtension, sanitizeLocalFileName, saveAndOpenLocalFile } from './localFileOpen';

describe('localFileOpen', () => {
    it('sanitizes traversal, separators, and unsafe characters from filenames', () => {
        expect(sanitizeLocalFileName('../../evil/report<1>.html')).toBe('report_1_.html');
        expect(sanitizeLocalFileName('C:\\Users\\a\\demo.xlsx')).toBe('demo.xlsx');
        expect(sanitizeLocalFileName('...hidden')).toBe('hidden');
        expect(sanitizeLocalFileName('')).toBe('yulor-file');
    });

    it('blocks executable extensions for direct launch while allowing reveal', async () => {
        expect(isBlockedLocalOpenExtension('setup.exe')).toBe(true);
        expect(isBlockedLocalOpenExtension('run.ps1')).toBe(true);
        expect(isBlockedLocalOpenExtension('preview.html')).toBe(false);
        expect(isBlockedLocalOpenExtension('report.xlsx')).toBe(false);

        const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'yulor-open-test-'));
        try {
            const launcher = vi.fn().mockResolvedValue(undefined);
            const blocked = await saveAndOpenLocalFile(
                { name: 'payload.exe', contentBase64: Buffer.from('MZ').toString('base64'), reveal: false },
                { downloadsDir: tmpDir, launcher },
            );
            expect(blocked.ok).toBe(false);
            if (!blocked.ok) expect(blocked.blocked).toBe(true);
            expect(launcher).not.toHaveBeenCalled();

            const revealed = await saveAndOpenLocalFile(
                { name: 'payload.exe', contentBase64: Buffer.from('MZ').toString('base64'), reveal: true },
                { downloadsDir: tmpDir, launcher },
            );
            expect(revealed.ok).toBe(true);
            expect(launcher).toHaveBeenCalledTimes(1);
            expect(launcher).toHaveBeenCalledWith(path.join(tmpDir, 'payload.exe'), true);
        } finally {
            await rm(tmpDir, { recursive: true, force: true });
        }
    });

    it('writes file bytes cleanly and launches OS opener for safe document types', async () => {
        const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'yulor-open-test-'));
        try {
            const launcher = vi.fn().mockResolvedValue(undefined);
            const html = '<h1>Reference Library</h1>';
            const res = await saveAndOpenLocalFile(
                { name: 'ref.html', contentBase64: Buffer.from(html, 'utf8').toString('base64') },
                { downloadsDir: tmpDir, launcher },
            );
            expect(res.ok).toBe(true);
            if (res.ok) {
                expect(res.path).toBe(path.join(tmpDir, 'ref.html'));
                expect(await readFile(res.path, 'utf8')).toBe(html);
            }
            expect(launcher).toHaveBeenCalledWith(path.join(tmpDir, 'ref.html'), false);
        } finally {
            await rm(tmpDir, { recursive: true, force: true });
        }
    });
});
