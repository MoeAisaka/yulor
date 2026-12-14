import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    getFileAsset: vi.fn(),
    downloadFileAsset: vi.fn(),
    fileAssetBlob: vi.fn(),
    machineRPC: vi.fn(),
    machineSetDefaultDownloadDir: vi.fn(),
    showToast: vi.fn(),
    applySettings: vi.fn(),
    refreshMachines: vi.fn(() => Promise.resolve()),
    state: {
        machines: {} as Record<string, any>,
        settings: {
            machineDownloadDirs: {} as Record<string, string>,
            lastDownloadMachineId: null as string | null,
        },
    },
}));

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('@/sync/apiFileAssets', () => ({
    getFileAsset: mocks.getFileAsset,
    downloadFileAsset: mocks.downloadFileAsset,
    fileAssetBlob: mocks.fileAssetBlob,
}));
vi.mock('@/sync/apiSocket', () => ({
    apiSocket: { machineRPC: mocks.machineRPC },
}));
vi.mock('@/sync/ops', () => ({
    machineSetDefaultDownloadDir: mocks.machineSetDefaultDownloadDir,
}));
vi.mock('@/sync/storage', () => ({
    storage: { getState: () => mocks.state },
}));
vi.mock('@/sync/sync', () => ({
    sync: {
        applySettings: mocks.applySettings,
        refreshMachines: mocks.refreshMachines,
    },
}));
vi.mock('@/components/lmc/Toast', () => ({
    showToast: mocks.showToast,
}));
vi.mock('@/text', () => ({
    isChineseLanguage: () => true,
    t: (key: string) => key,
}));

import {
    downloadSavedFileDirect,
    pickPreferredDownloadMachine,
    resolveEffectiveMachineDownloadDir,
    saveSavedFileToMachine,
} from './openSavedFileQuickActions';

describe('openSavedFileQuickActions', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.state.machines = {
            'm-mac': {
                id: 'm-mac',
                active: true,
                metadata: {
                    host: 'MacMini',
                    platform: 'darwin',
                    homeDir: '/Users/alice',
                    defaultDownloadDir: '/Users/alice/Downloads/Custom',
                },
            },
            'm-win': {
                id: 'm-win',
                active: true,
                metadata: {
                    host: 'WorkPC',
                    platform: 'win32',
                    homeDir: 'C:\\Users\\alice',
                },
            },
        };
        mocks.state.settings = { machineDownloadDirs: {}, lastDownloadMachineId: null };
        mocks.getFileAsset.mockResolvedValue({
            manifest: { id: 'f-1', name: 'report.xlsx', mimeType: 'application/vnd.ms-excel', size: 1024, parts: [] },
            key: new Uint8Array(32),
            createdAt: 1,
        });
        mocks.fileAssetBlob.mockResolvedValue(new Blob(['hello']));
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('resolves effective download directory from machine metadata, synced preference, or OS fallback', () => {
        expect(resolveEffectiveMachineDownloadDir(mocks.state.machines['m-mac'], {})).toBe('/Users/alice/Downloads/Custom');
        expect(resolveEffectiveMachineDownloadDir(mocks.state.machines['m-win'], { 'm-win': 'D:\\Reports' })).toBe('D:\\Reports');
        expect(resolveEffectiveMachineDownloadDir(mocks.state.machines['m-win'], {})).toBe('C:\\Users\\alice\\Downloads\\Yulor');
    });

    it('prefers remembered online machine when picking target machine', () => {
        const picked = pickPreferredDownloadMachine(Object.values(mocks.state.machines), 'm-win');
        expect(picked?.id).toBe('m-win');
    });

    it('triggers browser download directly with confirmation toast', async () => {
        await downloadSavedFileDirect('f-1');
        expect(mocks.downloadFileAsset).toHaveBeenCalledTimes(1);
        expect(mocks.showToast).toHaveBeenCalledWith('已开始下载：report.xlsx', 'info');
    });

    it('pushes file to specified machine with custom targetDir, mode, and optional default persistence', async () => {
        mocks.machineRPC.mockResolvedValue({ ok: true, path: 'D:\\Exports\\report.xlsx', mode: 'save' });
        mocks.machineSetDefaultDownloadDir.mockResolvedValue({ ok: true, path: 'D:\\Exports' });

        const res = await saveSavedFileToMachine('f-1', {
            machineId: 'm-win',
            targetDir: 'D:\\Exports',
            mode: 'save',
            saveAsDefault: true,
        });

        expect(res).toEqual({
            ok: true,
            path: 'D:\\Exports\\report.xlsx',
            machineName: 'WorkPC',
            mode: 'save',
        });
        expect(mocks.machineRPC).toHaveBeenCalledWith('m-win', 'open-local-file', expect.objectContaining({
            name: 'report.xlsx',
            targetDir: 'D:\\Exports',
            mode: 'save',
            reveal: false,
        }));
        expect(mocks.machineSetDefaultDownloadDir).toHaveBeenCalledWith('m-win', 'D:\\Exports');
        expect(mocks.applySettings).toHaveBeenCalledWith({
            lastDownloadMachineId: 'm-win',
            machineDownloadDirs: { 'm-win': 'D:\\Exports' },
        });
    });

    it('fails cleanly with error toast when target machine is offline', async () => {
        mocks.state.machines['m-win'].active = false;
        const res = await saveSavedFileToMachine('f-1', { machineId: 'm-win', targetDir: 'D:\\Exports', mode: 'save' });
        expect(res.ok).toBe(false);
        expect(mocks.machineRPC).not.toHaveBeenCalled();
        expect(mocks.showToast).toHaveBeenCalled();
    });
});
