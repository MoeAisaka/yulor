import { describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { FilePublications } from './filePublications';

describe('file publication jobs', () => {
    it('returns immediately, reports progress, and reconnects the same intent without starting a second upload', async () => {
        let finish!: (file: any) => void, report!: (bytes: number, total: number) => void;
        const publish = vi.fn((_path, progress) => { report = progress; return new Promise<any>(resolve => { finish = resolve; }); });
        const jobs = new FilePublications(publish), id = randomUUID();
        expect(jobs.start('report.pdf', id).state).toBe('uploading');
        report(10, 100);
        expect(jobs.start('report.pdf', id).bytes).toBe(10);
        expect(publish).toHaveBeenCalledTimes(1);
        expect(() => jobs.start('different.pdf', id)).toThrow('其他文件');
        finish({ id: randomUUID(), name: 'report.pdf', size: 100, mimeType: 'application/pdf' });
        expect((await jobs.status(id, 100)).state).toBe('ready');
        await jobs.stop();
    });
    it('bounds concurrent uploads and cancels them on a clean session shutdown', async () => {
        const publish = vi.fn((_path, _progress, signal: AbortSignal) => new Promise<any>((_, reject) => signal.addEventListener('abort', () => reject(new Error('cancelled')))));
        const jobs = new FilePublications(publish);
        const first = jobs.start('one'), second = jobs.start('two');
        expect(() => jobs.start('three')).toThrow('两个文件');
        await jobs.stop();
        expect((await jobs.status(first.id)).state).toBe('failed');
        expect((await jobs.status(second.id)).error).toBe('cancelled');
    });

    it('forwards displayName and runs cleanupOnFinish after both ready and failed uploads', async () => {
        const cleanupOk = vi.fn(async () => undefined);
        const cleanupFail = vi.fn(async () => undefined);
        const publish = vi.fn(async (path: string, _progress: unknown, _signal: AbortSignal, options?: { displayName?: string }) => {
            if (path.includes('fail')) throw new Error('upload boom');
            return { id: randomUUID(), name: options?.displayName ?? path, size: 10, mimeType: 'text/plain' };
        });
        const jobs = new FilePublications(publish);
        const okJob = jobs.start('.yulor-publish-stage/abc-temp.xlsx', randomUUID(), {
            displayName: '最终报表.xlsx',
            cleanupOnFinish: cleanupOk,
        });
        const okStatus = await jobs.status(okJob.id, 100);
        expect(okStatus.state).toBe('ready');
        expect(okStatus.file?.name).toBe('最终报表.xlsx');
        await new Promise((r) => setTimeout(r, 10));
        expect(cleanupOk).toHaveBeenCalledTimes(1);

        const failJob = jobs.start('.yulor-publish-stage/fail.xlsx', randomUUID(), {
            displayName: '失败.xlsx',
            cleanupOnFinish: cleanupFail,
        });
        const failStatus = await jobs.status(failJob.id, 100);
        expect(failStatus.state).toBe('failed');
        await new Promise((r) => setTimeout(r, 10));
        expect(cleanupFail).toHaveBeenCalledTimes(1);
    });
});
