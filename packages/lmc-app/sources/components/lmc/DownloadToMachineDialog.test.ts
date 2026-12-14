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
    modalShow: vi.fn((_config: any) => 'm1'),
    theme: { dark: false, textLink: '#0060F0' },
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
    useWindowDimensions: () => ({ width: 390, height: 844 }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: mocks.theme.dark,
            colors: {
                textLink: mocks.theme.textLink,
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
vi.mock('@/modal', () => ({ Modal: { show: mocks.modalShow } }));
vi.mock('@/components/lmc/UtilityDialog', () => ({
    UtilityDialog: ({ title, children, fitContent, testID }: any) => React.createElement('Dialog', { title, fitContent, testID }, children),
}));
vi.mock('@/components/lmc/Toast', () => ({ showToast: mocks.showToast }));
vi.mock('@/components/lmc/LanSshGuideDialog', () => ({ openLanSshGuide: mocks.openLanSshGuide }));
vi.mock('@/components/lmc/settings/settingsPrimitives', () => ({
    SettingsBadge: ({ label }: any) => React.createElement('Badge', null, label),
    SettingsBanner: ({ message }: any) => React.createElement('Banner', null, message),
    SettingsRowIcon: ({ name }: any) => React.createElement('RowIcon', { name }),
    useSettingsTokens: () => ({
        accentInk: 'accent-ink',
        border: 'border',
        borderStrong: 'border-strong',
        divider: 'divider',
        cardBg: 'card-bg',
        cardElevatedBg: 'card-elevated-bg',
        trackBg: 'track-bg',
        thumbBg: 'thumb-bg',
        inputBg: 'input-bg',
        codeBg: 'code-bg',
        radius: { card: 14, control: 9, pill: 999 },
        tones: {
            accent: { fg: 'accent-fg', bg: 'accent-bg', border: 'accent-border' },
            danger: { fg: 'danger-fg', bg: 'danger-bg', border: 'danger-border' },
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

import { readFileSync } from 'node:fs';
import {
    BoundDeviceDownloadDirDialog,
    DownloadToMachineDialog,
    openBoundDeviceDownloadDirDialog,
    openDownloadToMachineDialog,
} from './DownloadToMachineDialog';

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
        mocks.theme.dark = false;
        mocks.theme.textLink = '#0060F0';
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

    const render = async (element: React.ReactElement) => {
        let tree: any;
        await act(async () => {
            tree = create(element);
        });
        return tree;
    };
    const downloadElement = () => React.createElement(DownloadToMachineDialog, {
        fileId: 'f-1',
        fileName: 'demo.xlsx',
        fileSizeBytes: 1024,
        onClose: vi.fn(),
    });
    const host = (tree: any, type: string, testID: string) =>
        tree.root.find((n: any) => n.type === type && n.props.testID === testID);
    const styleOf = (node: any) => typeof node.props.style === 'function' ? node.props.style({ pressed: false }) : node.props.style;

    it('fits content and keeps one gutter with a docked footer in the empty state', async () => {
        mocks.fetchPortableSshProfile.mockResolvedValueOnce({ profile: { devices: [] }, hosts: [] });
        const tree = await render(downloadElement());

        expect(host(tree, 'Dialog', 'download-to-machine-dialog').props.fitContent).toBe(true);
        const scroll = tree.root.findByType('ScrollView');
        expect(scroll.props.contentContainerStyle.paddingHorizontal).toBe(20);
        expect(scroll.findAllByProps({ testID: 'download-go-bind-ssh' })).toHaveLength(0);
        const footer = host(tree, 'View', 'download-dialog-footer');
        expect(styleOf(footer)).toMatchObject({ paddingHorizontal: 20, borderTopWidth: 1, borderTopColor: 'divider' });
        expect(host(tree, 'View', 'download-context-strip').parent.props.style.paddingHorizontal).toBe(20);
        expect(host(tree, 'View', 'download-empty-state')).toBeTruthy();

        const later = styleOf(host(tree, 'Pressable', 'download-later'));
        expect(later).toMatchObject({ minHeight: 42, borderWidth: 1, borderColor: 'border-strong', backgroundColor: 'card-elevated-bg' });
        expect(styleOf(host(tree, 'Pressable', 'download-go-bind-ssh')).minHeight).toBe(42);
        await act(async () => tree.unmount());
    });

    it('renders full-row bound PC selectors, a comfortable path input and a footer outside the scroll area', async () => {
        const tree = await render(downloadElement());

        const option = host(tree, 'Pressable', 'download-machine-option-office-win');
        expect(option.props.accessibilityState).toMatchObject({ selected: true });
        expect(styleOf(option)).toMatchObject({ borderColor: 'accent-border', backgroundColor: 'accent-bg' });
        const input = host(tree, 'TextInput', 'download-target-dir-input');
        expect(input.props.style).toMatchObject({ minHeight: 42, backgroundColor: 'input-bg', fontSize: 16 });
        expect(styleOf(host(tree, 'Pressable', 'download-mode-open')).flex).toBe(1);
        const outerScroll = tree.root.findAllByType('ScrollView')[0];
        expect(outerScroll.findAllByProps({ testID: 'download-to-machine-submit' })).toHaveLength(0);
        await act(async () => tree.unmount());
    });

    it.each([
        { dark: false, textLink: '#0060F0', ink: '#FFFFFF' },
        { dark: true, textLink: '#70A7FF', ink: '#0D0D0D' },
    ])('uses onBrand ink on the primary action (dark=$dark)', async ({ dark, textLink, ink }) => {
        mocks.theme.dark = dark;
        mocks.theme.textLink = textLink;
        const tree = await render(downloadElement());

        const submit = host(tree, 'Pressable', 'download-to-machine-submit');
        expect(styleOf(submit).backgroundColor).toBe(textLink);
        expect(submit.findByType('Text').props.style.color).toBe(ink);
        expect(submit.findByType('Ionicons').props.color).toBe(ink);
        await act(async () => tree.unmount());
    });

    it('fits content in the default-folder dialog and opens both dialogs with blurred, animated modals', async () => {
        const tree = await render(React.createElement(BoundDeviceDownloadDirDialog, { device: boundWinDevice, onClose: vi.fn() }));
        expect(host(tree, 'Dialog', 'download-dir-dialog').props.fitContent).toBe(true);
        await act(async () => tree.unmount());

        openDownloadToMachineDialog({ fileId: 'f-1', fileName: 'demo.xlsx' });
        openBoundDeviceDownloadDirDialog(boundWinDevice);
        expect(mocks.modalShow).toHaveBeenCalledTimes(2);
        for (const [config] of mocks.modalShow.mock.calls) {
            expect(config).toMatchObject({ blurBackdrop: true, animateExit: true });
        }
    });

    it('carries no hardcoded legacy blues or emoji', () => {
        const source = readFileSync(new URL('./DownloadToMachineDialog.tsx', import.meta.url), 'utf8');
        expect(source).not.toMatch(/#2563EB|#0060F0/i);
        expect(source).not.toMatch(/\p{Extended_Pictographic}/u);
    });
});
