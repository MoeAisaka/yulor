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
    hasPdfMagicHeader,
    isSafeBrowserTabFile,
    openSavedFileInBrowserTab,
    pickPreferredBoundSshDevice,
    resolveBoundDeviceDownloadDir,
    resolveSafeBrowserPreviewMime,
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

    it('blocks active document extensions (HTML/SVG/XHTML/unknown) from same-origin blob tab preview', async () => {
        expect(isSafeBrowserTabFile('report.html')).toBe(false);
        expect(isSafeBrowserTabFile('page.htm')).toBe(false);
        expect(isSafeBrowserTabFile('diagram.svg')).toBe(false);
        expect(isSafeBrowserTabFile('doc.xhtml')).toBe(false);
        expect(isSafeBrowserTabFile('payload.xml')).toBe(false);
        expect(isSafeBrowserTabFile('mystery.bin')).toBe(false);
        expect(resolveSafeBrowserPreviewMime('chart.png')).toBe('image/png');
        expect(resolveSafeBrowserPreviewMime('notes.md')).toBe('text/plain; charset=utf-8');
        expect(resolveSafeBrowserPreviewMime('deck.pdf')).toBe('application/pdf');
        expect(hasPdfMagicHeader(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]))).toBe(true);
        expect(hasPdfMagicHeader(new Uint8Array([0xef, 0xbb, 0xbf, 0x0a, 0x25, 0x50, 0x44, 0x46, 0x2d]))).toBe(true);
        expect(hasPdfMagicHeader(new Uint8Array([0x3c, 0x68, 0x74, 0x6d, 0x6c]))).toBe(false);

        const closeSpy = vi.fn();
        const replaceSpy = vi.fn();
        const createObjectUrlSpy = vi.fn(() => 'blob:https://yulor.example/test');
        const revokeObjectUrlSpy = vi.fn();
        const prevWindow = (globalThis as any).window;
        const prevCreateUrl = URL.createObjectURL;
        const prevRevokeUrl = URL.revokeObjectURL;
        (globalThis as any).window = {
            open: vi.fn(() => ({ closed: false, opener: {}, close: closeSpy, location: { replace: replaceSpy } })),
            setTimeout: vi.fn(),
        };
        URL.createObjectURL = createObjectUrlSpy;
        URL.revokeObjectURL = revokeObjectUrlSpy;
        try {
            // HTML must close popup, skip createObjectURL, and downgrade to safe download
            mocks.getFileAsset.mockResolvedValueOnce({
                manifest: { id: 'f-html', name: 'dashboard.html', size: 128, mimeType: 'text/html' },
            });
            await openSavedFileInBrowserTab('f-html');
            expect(closeSpy).toHaveBeenCalledTimes(1);
            expect(createObjectUrlSpy).not.toHaveBeenCalled();
            expect(replaceSpy).not.toHaveBeenCalled();
            expect(mocks.downloadFileAsset).toHaveBeenCalledTimes(1);

            // Spoofed PDF lacking %PDF- header must also downgrade to safe download
            mocks.getFileAsset.mockResolvedValueOnce({
                manifest: { id: 'f-fake-pdf', name: 'invoice.pdf', size: 32, mimeType: 'application/pdf' },
            });
            mocks.fileAssetBlob.mockResolvedValueOnce(new Blob(['<html><script>alert(1)</script></html>'], { type: 'text/html' }));
            await openSavedFileInBrowserTab('f-fake-pdf');
            expect(closeSpy).toHaveBeenCalledTimes(2);
            expect(createObjectUrlSpy).not.toHaveBeenCalled();
            expect(mocks.downloadFileAsset).toHaveBeenCalledTimes(2);

            // Legitimate PDF with %PDF- magic bytes opens cleanly in tab
            mocks.getFileAsset.mockResolvedValueOnce({
                manifest: { id: 'f-real-pdf', name: 'real.pdf', size: 32, mimeType: 'application/pdf' },
            });
            mocks.fileAssetBlob.mockResolvedValueOnce(new Blob(['%PDF-1.7\nbody'], { type: 'application/pdf' }));
            await openSavedFileInBrowserTab('f-real-pdf');
            expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
            expect(replaceSpy).toHaveBeenCalledWith('blob:https://yulor.example/test');
        } finally {
            (globalThis as any).window = prevWindow;
            URL.createObjectURL = prevCreateUrl;
            URL.revokeObjectURL = prevRevokeUrl;
        }
    });
});
