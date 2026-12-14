import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    showToast: vi.fn(),
    getFileAsset: vi.fn(),
    fileAssetBlob: vi.fn(),
    downloadFileAsset: vi.fn(),
    saveFileToBoundSshDevice: vi.fn(),
    applySettings: vi.fn(),
    settings: {
        sshDeviceDownloadDirs: {} as Record<string, string>,
        lastDownloadSshAlias: null as string | null,
    },
}));

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn() }));
vi.mock('@/components/lmc/Toast', () => ({ showToast: mocks.showToast }));
vi.mock('@/text', () => ({ isChineseLanguage: () => false, t: (key: string) => key }));
vi.mock('@/sync/apiFileAssets', () => ({
    getFileAsset: mocks.getFileAsset,
    fileAssetBlob: mocks.fileAssetBlob,
    downloadFileAsset: mocks.downloadFileAsset,
}));
vi.mock('@/sync/apiAccounts', () => ({
    saveFileToBoundSshDevice: mocks.saveFileToBoundSshDevice,
}));
vi.mock('@/sync/storage', () => ({
    storage: {
        getState: () => ({
            settings: mocks.settings,
        }),
    },
}));
vi.mock('@/sync/sync', () => ({
    sync: {
        applySettings: mocks.applySettings,
    },
}));

import {
    downloadSavedFileDirect,
    pickPreferredBoundSshDevice,
    resolveBoundDeviceDownloadDir,
    saveSavedFileToBoundDevice,
} from './openSavedFileQuickActions';
import type { LanSshDeviceEntry } from '@/sync/apiAccounts';

const winDev: LanSshDeviceEntry = {
    alias: 'office-win',
    host: '192.168.1.50',
    port: 22,
    username: 'alex',
    os: 'windows',
    verifiedAt: '2026-12-14T00:00:00Z',
    lastTestStatus: 'ok',
    companion: { installed: true, installedAt: '2026-12-14T00:00:00Z', port: 4199, version: '1.4.1', transport: 'ssh_tunnel' },
};

const macDev: LanSshDeviceEntry = {
    alias: 'home-mac',
    host: '192.168.1.60',
    port: 22,
    username: 'alex',
    os: 'macos',
    verifiedAt: '2026-12-14T00:00:00Z',
    lastTestStatus: 'ok',
};

describe('openSavedFileQuickActions (bound personal SSH devices)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.settings.sshDeviceDownloadDirs = {};
        mocks.settings.lastDownloadSshAlias = null;
    });

    it('resolves stored per-device download folders and sensible OS fallbacks', () => {
        expect(resolveBoundDeviceDownloadDir(winDev, {})).toBe('C:\\Users\\alex\\Downloads\\Yulor');
        expect(resolveBoundDeviceDownloadDir(macDev, {})).toBe('~/Downloads/Yulor');
        expect(resolveBoundDeviceDownloadDir(winDev, { 'office-win': 'D:\\Reports' })).toBe('D:\\Reports');
    });

    it('picks last-used device first, then Companion-enabled device, then first device', () => {
        expect(pickPreferredBoundSshDevice([macDev, winDev], 'home-mac')?.alias).toBe('home-mac');
        expect(pickPreferredBoundSshDevice([macDev, winDev], null)?.alias).toBe('office-win');
        expect(pickPreferredBoundSshDevice([macDev], null)?.alias).toBe('home-mac');
        expect(pickPreferredBoundSshDevice([], null)).toBeNull();
    });

    it('saves file to bound SSH device, persists default folder when requested, and notifies', async () => {
        mocks.getFileAsset.mockResolvedValue({
            manifest: { id: 'f1', name: 'report.xlsx', size: 12, mimeType: 'application/octet-stream' },
        });
        mocks.fileAssetBlob.mockResolvedValue(new Blob([new Uint8Array([1, 2, 3, 4])]));
        mocks.saveFileToBoundSshDevice.mockResolvedValue({
            ok: true,
            path: 'D:\\Reports\\report.xlsx',
            dir: 'D:\\Reports',
            name: 'report.xlsx',
            bytes: 4,
            mode: 'reveal',
            transport: 'companion',
            actionApplied: true,
        });

        const res = await saveSavedFileToBoundDevice('f1', {
            device: winDev,
            targetDir: 'D:\\Reports',
            mode: 'reveal',
            saveAsDefault: true,
        });

        expect(res).toEqual({ ok: true, path: 'D:\\Reports\\report.xlsx', name: 'report.xlsx', notice: undefined });
        expect(mocks.saveFileToBoundSshDevice).toHaveBeenCalledWith('office-win', expect.objectContaining({
            name: 'report.xlsx',
            targetDir: 'D:\\Reports',
            mode: 'reveal',
        }));
        expect(mocks.applySettings).toHaveBeenCalledWith({
            lastDownloadSshAlias: 'office-win',
            sshDeviceDownloadDirs: { 'office-win': 'D:\\Reports' },
        });
        expect(mocks.showToast).toHaveBeenCalledWith(expect.stringContaining('office-win'), 'info');
    });

    it('triggers browser download with confirmation toast', async () => {
        mocks.getFileAsset.mockResolvedValue({
            manifest: { id: 'f2', name: 'slides.pdf', size: 100, mimeType: 'application/pdf' },
        });
        mocks.downloadFileAsset.mockResolvedValue(undefined);

        await downloadSavedFileDirect('f2');
        expect(mocks.downloadFileAsset).toHaveBeenCalledTimes(1);
        expect(mocks.showToast).toHaveBeenCalledWith('Download started: slides.pdf', 'info');
    });
});
