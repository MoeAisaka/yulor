import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';

const mocks = vi.hoisted(() => ({
    fetchPortableSshProfile: vi.fn(),
    browseBoundSshDeviceDirectories: vi.fn(),
    saveSavedFileToBoundDevice: vi.fn(),
    openLanSshGuide: vi.fn(),
    applySettings: vi.fn(),
    showToast: vi.fn(),
    settings: {
        sshDeviceDownloadDirs: {} as Record<string, string>,
        lastDownloadSshAlias: null as string | null,
    },
}));

vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
    View: 'View',
    Text: 'Text',
    TextInput: 'TextInput',
    ScrollView: 'ScrollView',
    ActivityIndicator: 'ActivityIndicator',
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                surface: '#fff',
                surfaceHigh: '#f8fafc',
                divider: '#e2e8f0',
                text: '#0f172a',
                textSecondary: '#64748b',
            },
        },
    }),
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/modal', () => ({ Modal: { show: vi.fn(() => 'm1') } }));
vi.mock('@/components/lmc/UtilityDialog', () => ({
    UtilityDialog: ({ title, children }: any) => React.createElement('Dialog', { title }, children),
}));
vi.mock('@/components/lmc/Toast', () => ({ showToast: mocks.showToast }));
vi.mock('@/components/lmc/LanSshGuideDialog', () => ({ openLanSshGuide: mocks.openLanSshGuide }));
vi.mock('@/components/lmc/settings/settingsPrimitives', () => ({
    SettingsBadge: ({ label }: any) => React.createElement('Badge', null, label),
    SettingsBanner: ({ message }: any) => React.createElement('Banner', null, message),
    SettingsButton: ({ label, onPress, testID, disabled }: any) => React.createElement('Button', { testID, onPress, disabled }, label),
    SettingsCard: ({ children }: any) => React.createElement('Card', null, children),
    useSettingsTokens: () => ({
        accent: '#2563eb',
        border: '#e2e8f0',
        borderStrong: '#cbd5e1',
        tones: {
            accent: { fg: '#2563eb', bg: '#eff6ff', border: '#93c5fd' },
            danger: { fg: '#dc2626', bg: '#fef2f2', border: '#fca5a5' },
        },
    }),
}));
vi.mock('@/sync/apiAccounts', () => ({
    fetchPortableSshProfile: mocks.fetchPortableSshProfile,
    browseBoundSshDeviceDirectories: mocks.browseBoundSshDeviceDirectories,
}));
vi.mock('@/sync/storage', () => ({
    useSetting: (key: string) => (mocks.settings as any)[key],
}));
vi.mock('@/sync/sync', () => ({ sync: { applySettings: mocks.applySettings } }));
vi.mock('@/text', () => ({ isChineseLanguage: () => false }));
vi.mock('@/utils/fileSize', () => ({ fileSize: (n: number) => `${n} B` }));
vi.mock('@/utils/lmc/openSavedFileQuickActions', () => ({
    normalizeBoundSshAliasKey: (a: string) => a.trim().toLowerCase(),
    pickPreferredBoundSshDevice: (devs: any[], pref?: string | null) =>
        (pref ? devs.find((d) => d.alias === pref) : null) ?? devs[0] ?? null,
    resolveBoundDeviceDownloadDir: (dev: any, dirs?: Record<string, string>) =>
        dirs?.[dev.alias.toLowerCase()] || (dev.os === 'windows' ? `C:\\Users\\${dev.username}\\Downloads\\Yulor` : '~/Downloads/Yulor'),
    saveSavedFileToBoundDevice: mocks.saveSavedFileToBoundDevice,
}));

import { BoundDeviceDownloadDirDialog, DownloadToMachineDialog } from './DownloadToMachineDialog';

const boundWinDevice = {
    alias: 'office-win',
    host: '192.168.1.50',
    port: 22,
    username: 'alex',
    os: 'windows' as const,
    verifiedAt: '2026-12-14T00:00:00Z',
    lastTestStatus: 'ok' as const,
    companion: { installed: true, installedAt: '2026-12-14T00:00:00Z', port: 4199, version: '1.4.1', transport: 'ssh_tunnel' as const },
};

describe('DownloadToMachineDialog & BoundDeviceDownloadDirDialog (bound SSH PCs)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.settings.sshDeviceDownloadDirs = {};
        mocks.settings.lastDownloadSshAlias = null;
        mocks.fetchPortableSshProfile.mockResolvedValue({
            profile: { devices: [boundWinDevice] },
            hosts: [{ id: 'h-1', label: 'Host', active: true }],
        });
        mocks.browseBoundSshDeviceDirectories.mockResolvedValue({
            ok: true,
            currentPath: 'C:\\Users\\alex\\Downloads',
            parentPath: 'C:\\Users\\alex',
            quickDirs: [
                { id: 'downloads', label: 'Downloads', path: 'C:\\Users\\alex\\Downloads' },
                { id: 'desktop', label: 'Desktop', path: 'C:\\Users\\alex\\Desktop' },
            ],
            dirs: [{ name: 'Reports', path: 'C:\\Users\\alex\\Downloads\\Reports' }],
            truncated: false,
            transport: 'companion',
        });
        mocks.saveSavedFileToBoundDevice.mockResolvedValue({
            ok: true,
            path: 'C:\\Users\\alex\\Downloads\\Reports\\demo.xlsx',
            name: 'demo.xlsx',
        });
    });

    it('lets user pick bound SSH PC, browse remote folders, choose mode, save as default, and submit', async () => {
        const onClose = vi.fn();
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(DownloadToMachineDialog, {
                fileId: 'f-1',
                fileName: 'demo.xlsx',
                fileSizeBytes: 1024,
                onClose,
            }));
        });

        await act(async () => {
            tree.root.findByProps({ testID: 'download-dir-item-Reports' }).props.onPress();
        });
        expect(tree.root.findByProps({ testID: 'download-target-dir-input' }).props.value).toBe('C:\\Users\\alex\\Downloads\\Reports');

        await act(async () => {
            tree.root.findByProps({ testID: 'download-mode-reveal' }).props.onPress();
            tree.root.findByProps({ testID: 'download-save-as-default' }).props.onPress();
        });

        await act(async () => {
            tree.root.findByProps({ testID: 'download-to-machine-submit' }).props.onPress();
        });

        expect(mocks.saveSavedFileToBoundDevice).toHaveBeenCalledWith('f-1', {
            device: boundWinDevice,
            targetDir: 'C:\\Users\\alex\\Downloads\\Reports',
            mode: 'reveal',
            saveAsDefault: true,
        });
        expect(onClose).toHaveBeenCalledTimes(1);
        await act(async () => tree.unmount());
    });

    it('guides user to bind a personal PC when account has zero bound SSH devices', async () => {
        mocks.fetchPortableSshProfile.mockResolvedValueOnce({ profile: { devices: [] }, hosts: [] });
        const onClose = vi.fn();
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(DownloadToMachineDialog, {
                fileId: 'f-1',
                fileName: 'demo.xlsx',
                onClose,
            }));
        });
        await act(async () => {
            tree.root.findByProps({ testID: 'download-go-bind-ssh' }).props.onPress();
        });
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(mocks.openLanSshGuide).toHaveBeenCalledWith({ initialFocus: 'ssh' });
        await act(async () => tree.unmount());
    });

    it('updates bound SSH device default download path and recovers cleanly on browse rejection', async () => {
        mocks.browseBoundSshDeviceDirectories.mockRejectedValueOnce(new Error('ssh offline'));
        const onClose = vi.fn();
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(BoundDeviceDownloadDirDialog, {
                device: boundWinDevice,
                onClose,
            }));
        });
        const allText = tree.root
            .findAll((n: any) => typeof n.props?.children === 'string')
            .map((n: any) => n.props.children as string)
            .join('\n');
        expect(allText).toContain('ssh offline');

        await act(async () => {
            tree.root.findByProps({ testID: 'download-dir-input' }).props.onChangeText('D:\\Exports');
        });
        await act(async () => {
            tree.root.findByProps({ testID: 'download-dir-submit' }).props.onPress();
        });
        expect(mocks.applySettings).toHaveBeenCalledWith({
            sshDeviceDownloadDirs: { 'office-win': 'D:\\Exports' },
        });
        expect(onClose).toHaveBeenCalledTimes(1);
        await act(async () => tree.unmount());
    });
});
