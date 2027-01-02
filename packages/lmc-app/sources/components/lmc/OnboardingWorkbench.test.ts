import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockMachines, copyMock, navigateMock, setLangMock, refreshMachinesMock } = vi.hoisted(() => ({
    mockMachines: { current: [] as any[] },
    copyMock: vi.fn().mockResolvedValue(undefined),
    navigateMock: vi.fn(),
    setLangMock: vi.fn(),
    refreshMachinesMock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('react-native', () => ({
    View: 'View',
    ScrollView: 'ScrollView',
    Platform: { OS: 'web', select: (m: any) => m.web ?? m.default },
    useWindowDimensions: () => ({ width: 1024, height: 800 }),
}));
vi.mock('expo-clipboard', () => ({ setStringAsync: copyMock }));
vi.mock('./MarketplaceDialog', () => ({ openMarketplace: vi.fn() }));
vi.mock('expo-router', () => ({ useRouter: () => ({ navigate: navigateMock }) }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                surface: '#FFFFFF',
                surfaceHigh: '#F8FAFC',
                divider: '#E5E7EB',
                text: '#111827',
                textSecondary: '#6B7280',
                textLink: '#0060F0',
                status: { connected: '#16A34A', connecting: '#0060F0', disconnected: '#9CA3AF' },
            },
        },
    }),
}));
vi.mock('@/hooks/useConnectTerminal', () => ({ useConnectTerminal: () => ({ connectTerminal: vi.fn(), isLoading: false }) }));
vi.mock('@/sync/storage', () => ({
    useAllMachines: () => mockMachines.current,
    useSettingMutable: () => ['zh-Hans', setLangMock],
}));
vi.mock('@/sync/adminSharingOverview', () => ({
    useCurrentLmcAccount: () => ({ isAdmin: true, showQuota: true }),
}));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => 'https://yulor.example.com' }));
vi.mock('@/sync/sync', () => ({ sync: { refreshMachines: refreshMachinesMock } }));
vi.mock('@/utils/lmc/deviceEngineGroups', () => ({
    machineDisplayName: (m: any) => m.metadata?.displayName || m.metadata?.host || m.id,
    machineAgentVersion: (m: any) => m.metadata?.happyCliVersion || null,
}));
vi.mock('@/text', () => ({
    DEFAULT_LANGUAGE: 'en',
    SUPPORTED_LANGUAGE_CODES: ['en', 'zh-Hans'],
    getCurrentLanguage: () => 'zh-Hans',
    getLanguageNativeName: (c: string) => (c === 'zh-Hans' ? '简体中文' : 'English'),
    isChineseLanguage: (c?: string) => String(c || '').startsWith('zh'),
    ensureLanguageLoaded: vi.fn().mockResolvedValue('zh-Hans'),
    t: (k: string) => k,
}));
vi.mock('./HostNetworkEnvDialog', () => ({ openHostNetworkEnvDialog: vi.fn() }));
vi.mock('./settings/LmcSettingsDialog', () => ({ openLmcSettings: vi.fn() }));

import { OnboardingWorkbench } from './OnboardingWorkbench';

describe('OnboardingWorkbench (0-to-1 guided setup)', () => {
    beforeEach(() => {
        mockMachines.current = [];
        copyMock.mockClear();
        navigateMock.mockClear();
        setLangMock.mockClear();
        refreshMachinesMock.mockClear();
    });

    it('interpolates current centre URL, switches POSIX/Windows install commands, copies command, and disables Start when 0 machines online', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(OnboardingWorkbench, {}));
        });

        const cmdText = () => tree.root.findByProps({ testID: 'onboarding-install-command' }).children.join('');
        expect(cmdText()).toContain('https://yulor.example.com');
        expect(cmdText()).toContain('install.sh');

        // Switch to Windows tab (CMD + PowerShell universal one-liner)
        await act(async () => {
            tree.root.findByProps({ testID: 'onboarding-os-windows' }).props.onPress();
        });
        expect(cmdText()).toContain('powershell -NoProfile -ExecutionPolicy Bypass -Command');
        expect(cmdText()).toContain('install.ps1');
        expect(cmdText()).toContain('https://yulor.example.com');
        expect(cmdText()).not.toContain('$env:');

        // Copy install command
        await act(async () => {
            await tree.root.findByProps({ testID: 'onboarding-copy-install-cmd' }).props.onPress();
        });
        expect(copyMock).toHaveBeenCalledWith(expect.stringContaining('install.ps1'));

        // Start button disabled until a machine comes online
        expect(tree.root.findByProps({ testID: 'onboarding-start-session' }).props.disabled).toBe(true);

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('detects online machine + cliAvailability in real time and launches /new on Start', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        mockMachines.current = [
            {
                id: 'm-1',
                active: true,
                metadata: {
                    displayName: 'DevMac',
                    happyCliVersion: '1.2.206',
                    cliAvailability: { claude: true, codex: true, agy: false },
                },
            },
        ];

        const onClose = vi.fn();
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(OnboardingWorkbench, { embedded: true, onClose }));
        });

        const allText = tree.root.findAllByType('Text').map((n: any) => n.children.join('')).join(' ');
        expect(allText).toContain('DevMac');
        expect(allText).toContain('已检测到 2 / 3 个原生引擎就绪');

        const startBtn = tree.root.findByProps({ testID: 'onboarding-start-session' });
        expect(startBtn.props.disabled).toBe(false);
        await act(async () => {
            startBtn.props.onPress();
        });
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(navigateMock).toHaveBeenCalledWith('/new');

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });
});
