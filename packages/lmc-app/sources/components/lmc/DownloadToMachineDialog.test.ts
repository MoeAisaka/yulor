import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';

const mocks = vi.hoisted(() => ({
    machines: [
        {
            id: 'm-1',
            active: true,
            metadata: { host: 'MacMini', platform: 'darwin', homeDir: '/Users/alice', defaultDownloadDir: '/Users/alice/Downloads/Yulor' },
        },
        {
            id: 'm-2',
            active: true,
            metadata: { host: 'Win-Desktop', platform: 'win32', homeDir: 'C:\\Users\\alice' },
        },
    ] as any[],
    machineDownloadDirs: {} as Record<string, string>,
    lastDownloadMachineId: null as string | null,
    browseDirectories: vi.fn(),
    setDefaultDownloadDir: vi.fn(),
    saveSavedFileToMachine: vi.fn(),
    applySettings: vi.fn(),
    refreshMachines: vi.fn(() => Promise.resolve()),
    showToast: vi.fn(),
}));

vi.mock('react-native', () => ({
    Platform: { OS: 'web', select: (map: Record<string, any>) => map.web ?? map.default },
    View: 'View',
    Text: 'Text',
    TextInput: 'TextInput',
    ScrollView: 'ScrollView',
    KeyboardAvoidingView: 'KeyboardAvoidingView',
    ActivityIndicator: 'ActivityIndicator',
    useWindowDimensions: () => ({ width: 1280, height: 800 }),
}));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                surface: '#ffffff',
                surfaceHigh: '#f1f5f9',
                surfacePressed: '#e5e7eb',
                text: '#111827',
                textSecondary: '#6b7280',
                divider: '#e5e7eb',
                textLink: '#0060F0',
                button: { primary: { background: '#0060F0', tint: '#FFFFFF' } },
                input: { background: '#ffffff' },
                status: { error: '#dc2626' },
            },
        },
    }),
}));
vi.mock('react-native-safe-area-context', () => ({
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/components/FileIcon', () => ({ FileIcon: 'FileIcon' }));
vi.mock('@/components/lmc/elevation', () => ({ lmcSurfaceBorder: () => ({}) }));
vi.mock('@/components/lmc/Toast', () => ({ showToast: mocks.showToast }));
vi.mock('@/modal', () => ({ Modal: { show: vi.fn() } }));
vi.mock('@/sync/storage', () => ({
    useAllMachines: () => mocks.machines,
    useMachine: (id: string) => mocks.machines.find((m) => m.id === id) ?? null,
    useSetting: (key: string) => (key === 'machineDownloadDirs' ? mocks.machineDownloadDirs : mocks.lastDownloadMachineId),
}));
vi.mock('@/sync/ops', () => ({
    machineBrowseDirectories: mocks.browseDirectories,
    machineSetDefaultDownloadDir: mocks.setDefaultDownloadDir,
}));
vi.mock('@/sync/sync', () => ({
    sync: { applySettings: mocks.applySettings, refreshMachines: mocks.refreshMachines },
}));
vi.mock('@/utils/lmc/openSavedFileQuickActions', () => ({
    pickPreferredDownloadMachine: (machines: any[]) => machines.find((m) => m.active) ?? machines[0] ?? null,
    resolveEffectiveMachineDownloadDir: (m: any, stored?: Record<string, string>) =>
        m?.metadata?.defaultDownloadDir || stored?.[m?.id] || '~/Downloads/Yulor',
    resolveFallbackMachineDownloadDir: () => '~/Downloads/Yulor',
    saveSavedFileToMachine: mocks.saveSavedFileToMachine,
}));
vi.mock('@/text', () => ({
    isChineseLanguage: () => true,
    t: (key: string) => key,
}));

import { DownloadDirDialog, DownloadToMachineDialog } from './DownloadToMachineDialog';

describe('DownloadToMachineDialog & DownloadDirDialog', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        mocks.browseDirectories.mockResolvedValue({
            ok: true,
            currentPath: '/Users/alice/Downloads',
            parentPath: '/Users/alice',
            homeDir: '/Users/alice',
            defaultDownloadDir: '/Users/alice/Downloads/Yulor',
            platform: 'darwin',
            quickDirs: [
                { id: 'default-download', label: '默认下载', labelEn: 'Default', path: '/Users/alice/Downloads/Yulor' },
                { id: 'desktop', label: '桌面', labelEn: 'Desktop', path: '/Users/alice/Desktop' },
            ],
            dirs: [{ name: 'Reports', path: '/Users/alice/Downloads/Reports' }],
            truncated: false,
        });
        mocks.saveSavedFileToMachine.mockResolvedValue({ ok: true, path: '/Users/alice/Downloads/Reports/data.xlsx', machineName: 'MacMini', mode: 'reveal' });
        mocks.setDefaultDownloadDir.mockResolvedValue({ ok: true, path: '/Users/alice/Desktop' });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('lets user browse folders, pick mode, save as default, and submit DownloadToMachineDialog', async () => {
        const onClose = vi.fn();
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(DownloadToMachineDialog, {
                fileId: 'file-123',
                fileName: 'data.xlsx',
                fileSizeBytes: 2048,
                onClose,
            }));
        });

        // Click into browsed folder "Reports"
        const folderBtn = tree.root.findByProps({ testID: 'download-dir-entry-Reports' });
        await act(async () => {
            folderBtn.props.onPress();
        });
        expect(tree.root.findByProps({ testID: 'download-target-dir-input' }).props.value).toBe('/Users/alice/Downloads/Reports');

        // Pick "打开文件夹" mode & check "save as default"
        await act(async () => {
            tree.root.findByProps({ testID: 'download-mode-reveal' }).props.onPress();
            tree.root.findByProps({ testID: 'download-save-as-default' }).props.onPress();
        });

        // Submit download
        await act(async () => {
            tree.root.findByProps({ testID: 'download-to-machine-submit' }).props.onPress();
        });

        expect(mocks.saveSavedFileToMachine).toHaveBeenCalledWith('file-123', {
            machineId: 'm-1',
            targetDir: '/Users/alice/Downloads/Reports',
            mode: 'reveal',
            saveAsDefault: true,
        });
        expect(onClose).toHaveBeenCalledTimes(1);
        await act(async () => tree.unmount());
    });

    it('updates machine default download directory in DownloadDirDialog', async () => {
        const onClose = vi.fn();
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(DownloadDirDialog, { machineId: 'm-1', onClose }));
        });

        await act(async () => {
            tree.root.findByProps({ testID: 'download-quick-dir-desktop' }).props.onPress();
        });
        expect(tree.root.findByProps({ testID: 'download-dir-input' }).props.value).toBe('/Users/alice/Desktop');

        await act(async () => {
            tree.root.findByProps({ testID: 'download-dir-submit' }).props.onPress();
        });

        expect(mocks.setDefaultDownloadDir).toHaveBeenCalledWith('m-1', '/Users/alice/Desktop');
        expect(mocks.applySettings).toHaveBeenCalledWith({ machineDownloadDirs: { 'm-1': '/Users/alice/Desktop' } });
        expect(onClose).toHaveBeenCalledTimes(1);
        await act(async () => tree.unmount());
    });

    it('recovers cleanly when directory browsing rejects', async () => {
        mocks.browseDirectories.mockRejectedValueOnce(new Error('rpc disconnected'));
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(DownloadDirDialog, { machineId: 'm-1', onClose: vi.fn() }));
        });
        const allText = tree.root
            .findAll((n: any) => typeof n.props?.children === 'string')
            .map((n: any) => n.props.children as string)
            .join('\n');
        expect(allText).toContain('rpc disconnected');
        await act(async () => tree.unmount());
    });
});
