import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveResourceFile } from '@/modules/common/resourceFiles';
import { stagePersonalPcFileForPublish } from '@/modules/common/personalPcFileFallback';
import { ApiSessionClient } from './apiSession';

vi.mock('@/modules/common/personalPcFileFallback', async importOriginal => ({
    ...await importOriginal<typeof import('@/modules/common/personalPcFileFallback')>(),
    stagePersonalPcFileForPublish: vi.fn(),
}));
vi.mock('@/modules/common/resourceFiles', async importOriginal => ({
    ...await importOriginal<typeof import('@/modules/common/resourceFiles')>(),
    resolveResourceFile: vi.fn(),
}));

describe('specialist file publication', () => {
    const start = vi.fn(() => ({ id: 'job' }));
    const status = vi.fn(async (id: string) => ({ id }));
    function session(readOnly: boolean, permissionMode?: string) {
        return Object.assign(Object.create(ApiSessionClient.prototype), {
            metadata: { path: '/project', permissionMode, specialist: { permissionMode: readOnly ? 'read-only' : 'default' } },
            startFilePublication: start,
            filePublicationStatus: status,
        }) as ApiSessionClient;
    }
    beforeEach(() => {
        vi.stubEnv('LMC_USER_SSH_DIR', 'fixture');
        vi.stubEnv('LMC_SPECIALIST_ID', 'sp_12345678');
        vi.stubEnv('LMC_SPECIALIST_RUN_ID', 'sr_1234567890');
        vi.stubEnv('LMC_SPECIALIST_PERMISSION_MODE', 'default');
        vi.mocked(resolveResourceFile).mockRejectedValue(new Error('missing'));
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.resetAllMocks();
    });

    it.each(['birth', 'resume', 'plan', 'read-only'])('never stages a remote file for a read-only %s', async source => {
        if (source === 'birth') vi.stubEnv('LMC_SPECIALIST_PERMISSION_MODE', 'read-only');
        const client = session(source === 'resume', source);
        for (const path of ['/project/missing.pdf', 'C:/missing.pdf', 'missing.pdf']) {
            await expect(client.publishFile({ path })).rejects.toThrow('无法读取该本地文件');
        }
        for (const input of [{ path: 'file', device_alias: 'pc' }, { path: '//pc/share/file' }]) {
            await expect(client.publishFile(input)).rejects.toThrow('只读专员');
        }
        expect(start).not.toHaveBeenCalled();
        expect(stagePersonalPcFileForPublish).not.toHaveBeenCalled();
    });

    it('publishes a resolved local file once and polls without resolving it again', async () => {
        vi.mocked(resolveResourceFile).mockResolvedValueOnce('/project/report.pdf');
        const client = session(true);
        await client.publishFile({ path: '/project/report.pdf' });
        await client.publishFile({ job_id: 'job' });
        expect(start).toHaveBeenCalledTimes(1);
        expect(status).toHaveBeenCalledTimes(2);
        expect(resolveResourceFile).toHaveBeenCalledTimes(1);
        expect(stagePersonalPcFileForPublish).not.toHaveBeenCalled();
    });

    it('preserves the existing personal PC fallback outside read-only mode', async () => {
        vi.mocked(stagePersonalPcFileForPublish).mockRejectedValueOnce(new Error('fixture staging'));
        await expect(session(false).publishFile({ path: '/missing.pdf' })).rejects.toThrow('fixture staging');
        expect(stagePersonalPcFileForPublish).toHaveBeenCalledTimes(1);
    });
});
