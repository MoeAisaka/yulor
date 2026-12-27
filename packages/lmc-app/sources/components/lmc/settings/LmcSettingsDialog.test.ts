import '@/components/lmc/honors/bundledImageTestSetup';
import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const {
    modalShow,
    routerPush,
    navigateToSession,
    accountMeMock,
    accountListMock,
    accountDirectoryMock,
    accountRequestMock,
    getSharingMock,
    putSharingMock,
    mockMachines,
    mockSessions,
    mockLanguage,
    mockCurrentAccount,
    mockWindow,
} = vi.hoisted(() => ({
    mockWindow: { width: 1280, height: 900 },
    modalShow: vi.fn(),
    routerPush: vi.fn(),
    navigateToSession: vi.fn(),
    accountMeMock: vi.fn(),
    accountListMock: vi.fn(),
    accountDirectoryMock: vi.fn(),
    accountRequestMock: vi.fn(),
    getSharingMock: vi.fn(),
    putSharingMock: vi.fn(),
    mockMachines: [
        {
            id: 'm-mini',
            active: true,
            activeAt: 1_790_000_000_000,
            metadataVersion: 1,
            daemonStateVersion: 1,
            metadata: {
                displayName: 'MacMini',
                host: 'macmini.local',
                platform: 'darwin',
                managedUpgrades: false,
            },
            daemonState: null,
        },
    ] as any[],
    mockSessions: [
        {
            id: 's-alpha',
            seq: 1,
            createdAt: 1_790_000_000_000,
            updatedAt: 1_790_000_100_000,
            active: true,
            activeAt: 1_790_000_100_000,
            metadataVersion: 1,
            agentStateVersion: 1,
            thinking: false,
            thinkingAt: 0,
            metadata: {
                path: '/work/lmc',
                host: 'macmini.local',
                machineId: 'm-mini',
                name: '设置窗口改造会话',
                flavor: 'claude',
            },
            agentState: null,
        },
    ] as any[],
    mockLanguage: { current: 'zh-Hans' as string },
    mockCurrentAccount: {
        current: {
            isAdmin: true,
            isCoAdmin: false,
            role: 'admin' as 'admin' | 'co_admin' | 'member' | null,
            canManageDevices: true,
            canManageMarketplace: true,
            canViewTeamUsage: true,
            showQuota: true,
            effectivePolicy: null as any,
        },
    },
}));

vi.mock('react-native', () => ({
    View: 'View',
    ScrollView: 'ScrollView',
    Pressable: 'Pressable',
    TextInput: 'TextInput',
    ActivityIndicator: 'ActivityIndicator',
    RefreshControl: 'RefreshControl',
    Image: 'RNImage',
    Keyboard: { dismiss: vi.fn() },
    Appearance: { getColorScheme: () => 'light', setColorScheme: vi.fn() },
    Platform: {
        OS: 'web',
        select: (map: Record<string, unknown>) => map.web ?? map.default,
    },
    useWindowDimensions: () => ({ ...mockWindow }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons', Octicons: 'Octicons' }));
vi.mock('expo-image', () => ({ Image: 'ExpoImage' }));
vi.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
// The multi-device access page has its own tests; here only its place in the dialog matters.
vi.mock('./MultiAccessPane', async () => {
    const R = await import('react');
    const { ItemList } = await import('@/components/ItemList');
    return { MultiAccessPane: () => R.createElement(ItemList, null, R.createElement('MultiAccessPane')) };
});
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn().mockResolvedValue(true) }));
vi.mock('expo-constants', () => ({ default: { expoConfig: { version: '1.0.0' } } }));
vi.mock('expo-system-ui', () => ({ setBackgroundColorAsync: vi.fn() }));
vi.mock('expo-router', () => ({
    useRouter: () => ({ push: routerPush, back: vi.fn() }),
    useLocalSearchParams: () => ({}),
    Stack: { Screen: 'StackScreen' },
}));
vi.mock('../desktopShell', () => ({ useDesktopPane: () => ({ desktop: mockWindow.width >= 680, width: mockWindow.width }) }));
vi.mock('../standaloneNavigation', () => ({ openStandalonePage: vi.fn() }));
vi.mock('../StandalonePage', () => ({
    useLeaveStandalone: () => vi.fn(),
    StandalonePage: ({ title, testID, headerRight, children }: any) => React.createElement('View', { testID }, React.createElement('Text', { testID: 'standalone-title' }, title), headerRight, children),
}));
vi.mock('react-native-safe-area-context', () => ({
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock('react-native-reanimated', () => ({
    default: { View: 'AnimatedView' },
    Easing: { out: (fn: any) => fn, in: (fn: any) => fn, cubic: {} },
    runOnJS: (fn: any) => fn,
    useSharedValue: (v: any) => ({ value: v }),
    useDerivedValue: (fn: () => any) => ({ value: fn() }),
    useAnimatedStyle: (fn: () => any) => fn(),
    withTiming: (v: any) => v,
}));
vi.mock('react-native-unistyles', () => {
    const theme = {
        dark: false,
        personalization: { messageGap: 8 },
        colors: {
            surface: '#ffffff',
            surfaceHigh: '#f8f8f8',
            surfacePressed: '#f0f0f2',
            divider: '#e5e7eb',
            text: '#111827',
            textSecondary: '#6b7280',
            textLink: '#0060F0',
            textDestructive: '#dc2626',
            success: '#34C759',
            groupped: { background: '#f9fafb', chevron: '#9ca3af' },
            status: { connected: '#34C759', connecting: '#0060F0', disconnected: '#9ca3af' },
            glass: { overlay: '#fff', backgroundStrong: '#fff', border: '#eee', shadow: '#000' },
            switch: { track: { active: '#2563eb', inactive: '#d1d5db' }, thumb: { active: '#fff' } },
        },
    };
    return {
        StyleSheet: {
            hairlineWidth: 1,
            absoluteFillObject: {},
            create: (fn: any) => (typeof fn === 'function' ? fn(theme) : fn),
        },
        UnistylesRuntime: {
            setAdaptiveThemes: vi.fn(),
            setTheme: vi.fn(),
            setRootViewBackgroundColor: vi.fn(),
        },
        useUnistyles: () => ({ theme }),
    };
});
// Text and ItemList report the pane context they were drawn in: every section renders at least one.
vi.mock('@/components/StyledText', async () => {
    const { usePaneFill, usePaneInset } = await import('./flatSettings');
    return { Text: (props: any) => React.createElement('Text', { ...props, paneFill: usePaneFill(), paneInset: usePaneInset() }, props.children) };
});
vi.mock('@/components/Item', () => ({ Item: 'Item' }));
vi.mock('@/components/ItemGroup', () => ({ ItemGroup: 'ItemGroup' }));
vi.mock('@/components/ItemList', async () => {
    const { usePaneFill, usePaneInset } = await import('./flatSettings');
    return { ItemList: (props: any) => React.createElement('ItemList', { ...props, paneFill: usePaneFill(), paneInset: usePaneInset() }, props.children) };
});
vi.mock('@/components/Switch', () => ({ Switch: 'Switch' }));
vi.mock('@/components/FileIcon', () => ({ FileIcon: 'FileIcon' }));
vi.mock('@/components/MobileGlass', () => ({ MobileGlassSurface: 'MobileGlassSurface' }));
vi.mock('@/components/OAuthView', () => ({ OAuthView: 'OAuthView' }));
vi.mock('@/components/RuntimeUpdatesPanel', () => ({
    RuntimeUpdatesPanel: 'RuntimeUpdatesPanel',
    RuntimeUpdatesRows: 'RuntimeUpdatesRows',
}));
vi.mock('@/components/lmc/DeviceCliAuthSection', () => ({
    DeviceCliAuthGroup: 'DeviceCliAuthGroup',
    DeviceCliAuthRows: 'DeviceCliAuthRows',
}));
vi.mock('@/components/lmc/DetailSummary', () => ({ DetailSummary: 'DetailSummary' }));
vi.mock('@/components/lmc/SponsorDialog', () => ({
    openSponsorDialog: vi.fn(),
    SponsorDialog: 'SponsorDialog',
    SponsorOverlay: ({ visible, onClose }: { visible: boolean; onClose: () => void }) =>
        visible ? React.createElement('View', { testID: 'sponsor-dialog', onClose }) : null,
}));
vi.mock('@/components/lmc/settings/ProfileSection', () => ({ ProfileSection: 'ProfileSection' }));
vi.mock('@/components/lmc/settings/MarketplacePane', () => ({
    MarketplacePane: () => React.createElement('View', { testID: 'marketplace-pane' }, React.createElement(ItemList)),
}));
vi.mock('@/app/(app)/settings/general', () => ({
    default: () => React.createElement('View', { testID: 'general-pane' }, React.createElement(ItemList)),
}));
vi.mock('@/app/(app)/settings/conversation', () => ({
    default: () => React.createElement('View', { testID: 'conversation-pane' }, React.createElement(ItemList)),
}));
vi.mock('@/app/(app)/settings/appearance', () => ({
    default: () => React.createElement('View', { testID: 'appearance-pane' }, React.createElement(ItemList),
        React.createElement('Open', { onPress: useSettingsNavigation()!.openHolidayFrames })),
}));
vi.mock('./NotificationsPane', () => ({ NotificationsPane: () => React.createElement('View', { testID: 'notifications-pane' }, React.createElement(ItemList)) }));
vi.mock('./CommunityFeaturesPane', () => ({ CommunityFeaturesPane: () => React.createElement('View', { testID: 'community-pane' }, React.createElement(ItemList)) }));
vi.mock('./HolidayFrameMenu', () => ({ HolidayFrameMenu: () => React.createElement('View', { testID: 'holiday-frame-menu' }) }));
vi.mock('@/app/(app)/settings/agents', () => ({
    default: () => React.createElement('View', { testID: 'agents-pane' }, React.createElement(ItemList)),
}));
vi.mock('@/app/(app)/changelog', () => ({
    default: () => React.createElement('View', { testID: 'changelog-screen-body' }),
}));
vi.mock('@/modal', () => ({
    Modal: { show: modalShow, confirm: vi.fn().mockResolvedValue(true), alert: vi.fn(), prompt: vi.fn() },
}));
vi.mock('@/auth/AuthContext', () => ({
    useAuth: () => ({ credentials: { token: 'tok', secret: 'sec' }, logout: vi.fn() }),
}));
vi.mock('@/hooks/useConnectTerminal', () => ({
    useConnectTerminal: () => ({ connectTerminal: vi.fn(), isLoading: false }),
}));
vi.mock('@/hooks/useMultiClick', () => ({ useMultiClick: (cb: () => void) => cb }));
vi.mock('@/hooks/useNavigateToSession', () => ({ useNavigateToSession: () => navigateToSession }));
vi.mock('@/utils/webInputProbeBootstrap', () => ({
    clearWebInputProbeQuery: vi.fn(),
    setWebInputProbeEnabled: vi.fn(),
    webInputProbeQueryEnabled: () => false,
}));
vi.mock('@/brand', () => ({
    APP_NAME: 'Yulor',
    APP_PREVIOUS_NAME: 'LMC / Link my Cli',
    APP_REPOSITORY: 'https://github.com/MoeAisaka/yulor',
    APP_LOGO: 1,
}));
vi.mock('@/utils/openExternalUrl', () => ({ openExternalUrl: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/sync/adminSharingOverview', () => ({
    useCurrentLmcAccount: () => mockCurrentAccount.current,
}));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => 'https://yulor.example.com' }));
vi.mock('@/sync/apiServices', () => ({ disconnectService: vi.fn(), connectService: vi.fn() }));
vi.mock('@/sync/apiFileAssets', () => ({
    listFileAssets: vi.fn().mockResolvedValue({ files: [], next: null }),
    getFileAsset: vi.fn(),
}));
vi.mock('@/sync/ops', () => ({
    machineStopDaemon: vi.fn(),
    machineUpdateMetadata: vi.fn(),
    machineDelete: vi.fn(),
}));
vi.mock('@/sync/sync', () => ({
    sync: {
        refreshProfile: vi.fn(),
        refreshMachines: vi.fn(),
        ensureSessionsLoaded: vi.fn().mockResolvedValue(undefined),
        getCredentials: () => ({ token: 'tok', secret: 'sec' }),
    },
}));
vi.mock('@/sync/storage', () => ({
    storage: {
        getState: () => ({
            sessions: Object.fromEntries(mockSessions.map((s) => [s.id, s])),
            machines: Object.fromEntries(mockMachines.map((m) => [m.id, m])),
        }),
    },
    useProfile: () => ({ id: 'u-admin', firstName: 'Alice', connectedServices: [] }),
    useLocalSettingMutable: () => [false, vi.fn()],
    useSettingMutable: () => [{}, vi.fn()],
    useSetting: (key?: string) => (key === 'preferredLanguage' ? mockLanguage.current : 'blue'),
    useAllMachines: () => mockMachines,
    useAllSessions: () => mockSessions,
    useSessions: () => mockSessions,
    useMachine: (id: string) => mockMachines.find((m) => m.id === id) ?? null,
    useSession: (id: string) => mockSessions.find((s) => s.id === id) ?? null,
}));
// The member detail page embeds the governance editor; its managed-secrets list needs a marketplace backend.
vi.mock('../MemberManagedSecretsSection', () => ({
    MemberManagedSecretsSection: () => null,
}));
// The nightly-maintenance card renders from this status; a bare `{}` body has no `config`.
vi.mock('@/sync/adminOpsApi', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/sync/adminOpsApi')>()),
    fetchAdminServerHealth: vi.fn().mockResolvedValue(null),
    fetchStaleRefreshStatus: vi.fn().mockResolvedValue({
        config: { enabled: false, windowStartHour: 1, windowStartMinute: 15 },
        lastRunDate: null,
        lastRunAt: null,
        lastRunSummary: null,
        running: false,
        windowLabel: '01:15',
    }),
}));
vi.mock('@/sync/apiAccounts', () => ({
    accountMe: accountMeMock,
    accountList: accountListMock,
    accountDirectory: accountDirectoryMock,
    accountRequest: accountRequestMock,
    accountUpdate: vi.fn(),
    getSharing: getSharingMock,
    putSharing: putSharingMock,
    getOnboardingDefaults: vi.fn().mockResolvedValue(null),
    listRoleProfiles: vi.fn().mockResolvedValue(null),
    putOnboardingDefaults: vi.fn().mockResolvedValue(null),
    putMemberNote: vi.fn().mockResolvedValue({ accountId: 'u-1', adminNote: null }),
    updateOnboardingDefaults: vi.fn().mockResolvedValue(null),
    getMemberPolicy: vi.fn().mockResolvedValue({
        policy: {
            promptReviewLevel: 'strict',
            modelPolicy: { allowFastMode: true, allowedEffortLevels: [], allowedModels: {}, modelEffortLevels: {} },
        },
    }),
    getMemberMachineGrants: vi.fn().mockResolvedValue({ grants: [] }),
    putMemberPolicy: vi.fn().mockResolvedValue({}),
    putMemberMachineGrants: vi.fn().mockResolvedValue({}),
    migrateMemberMachine: vi.fn().mockResolvedValue({}),
    fetchMachineRoles: vi.fn().mockResolvedValue({ roles: {} }),
    updateMachineRole: vi.fn().mockResolvedValue({ machineId: 'm-1', role: 'work' }),
    fetchPortableSshProfile: vi.fn().mockResolvedValue({ profile: null, hosts: [] }),
    fetchSharedMachines: vi.fn().mockResolvedValue({ machines: [] }),
    fetchMachineLanSshStatus: vi.fn().mockResolvedValue({ publicKey: '', devices: [] }),
    testAndSaveMachineLanSsh: vi.fn().mockResolvedValue({ ok: true, devices: [] }),
    removeMachineLanSsh: vi.fn().mockResolvedValue({ devices: [] }),
    installMachineLanCompanion: vi.fn().mockResolvedValue({ ok: true, devices: [] }),
    checkMachineLanCompanionStatus: vi.fn().mockResolvedValue({ ok: true, installed: false, online: false, devices: [] }),
    uninstallMachineLanCompanion: vi.fn().mockResolvedValue({ ok: true, removed: true, devices: [] }),
}));
vi.mock('@/text', () => ({
    SUPPORTED_LANGUAGES: {
        en: {},
        'zh-Hans': {},
        'zh-SG': {},
        'zh-TW': {},
        'zh-HK': {},
        'zh-MO': {},
        ja: {},
        fr: {},
        de: {},
        es: {},
        ru: {},
    },
    getCurrentLanguage: () => mockLanguage.current,
    isChineseLanguage: (language: string | null | undefined = mockLanguage.current) =>
        typeof language === 'string' && /^zh(?:[-_]|$)/i.test(language.trim()),
    getDateLocale: () => 'zh-CN',
    t: (key: string, params?: Record<string, unknown>) =>
        ({
            'common.back': '返回',
            'common.save': '保存',
            'common.cancel': '取消',
            'common.rename': '重命名',
            'common.delete': '删除',
            'settings.title': '设置',
            'settings.machines': '设备',
            'settings.account': '账户',
            'tabs.sessions': '会话',
            'status.online': '在线',
            'status.offline': '离线',
            'lmc.settings.close': '关闭设置',
            'lmc.settings.search': '搜索设置',
            'lmc.settings.general': '常规',
            'lmc.settings.generalKeywords': '外观',
            'lmc.settings.devices': '设备与 Agent 升级',
            'lmc.settings.devicesKeywords': '升级',
            'lmc.settings.agents': 'Agent 默认参数',
            'lmc.settings.agentsKeywords': '模型',
            'lmc.settings.account': '账户与设备授权',
            'lmc.settings.accountKeywords': '账号 共享',
            'lmc.settings.about': '关于',
            'lmc.settings.aboutKeywords': '更新日志',
            'lmc.dialogs.closeDialog': `关闭${params?.title ?? ''}`,
            'lmc.dialogs.changelog': '更新日志',
            'lmc.dialogs.machineDetails': '设备详情',
            'lmc.about.title': '关于 Yulor',
            'lmc.about.heroTagline': `自托管多引擎 AI 工作台 · 原 ${params?.previousName ?? ''}`,
            'lmc.about.githubRepo': 'GitHub 开源仓库',
            'lmc.about.githubRepoSubtitle': '查看源码、发布记录与使用文档',
            'lmc.about.githubIssues': '问题反馈与建议',
            'lmc.about.githubIssuesSubtitle': '前往 GitHub Issues 报告问题或提出想法',
            'lmc.about.sponsor': '请我喝杯咖啡',
            'lmc.about.sponsorSubtitle': '项目免费开源，觉得好用欢迎自愿赞赏',
            'lmc.about.sponsorScanHint': '微信扫一扫或长按识别赞赏码',
            'lmc.about.sponsorFootnote': 'Yulor 为免费开源项目，赞赏纯属自愿，不涉及任何功能解锁。',
            'lmc.about.changelog': '更新日志',
            'lmc.about.changelogSubtitle': '看看最近改了什么',
            'lmc.about.webVersion': '网页版本',
            'lmc.about.localBuild': '本地构建',
            'lmc.about.developerMode': '开发者模式',
            'lmc.about.developerModeSubtitle': '',
            'lmc.devices.section': '设备',
            'lmc.devices.none': '还没有设备',
            'lmc.devices.noneHint': '在 Mac 上运行 lmc daemon start 登录，就会出现在这里',
            'lmc.devices.detail': '设备详情',
            'lmc.devices.stopDaemon': '停止守护进程',
            'lmc.lanSsh.title': '个人局域网设备（SSH 免密）',
            'lmc.lanSsh.entrySubtitle': '3 步完成免密配置，让宿主机 Agent 安全 SSH 访问你的个人电脑',
            'lmc.account.connectDevice': '连接设备',
            'lmc.account.quickConnectTitle': '复制快捷接入命令',
            'lmc.account.sharingSection': '共享与成员',
            'lmc.account.mySharing': '我的共享',
            'lmc.account.mySharingSubtitle': '',
            'lmc.account.members': '成员与权限',
            'lmc.account.membersSubtitle': '',
            'lmc.account.connectClaude': '连接 Claude Code 账号',
            'lmc.sharing.membersTitle': '成员与权限',
            'lmc.sharing.resourceSharingTitle': '资源共享',
            'lmc.sharing.sharedResources': '共享资源',
            'lmc.sharing.settingsTitle': '共享设置',
            'lmc.sharing.openSession': '打开会话',
            'lmc.sharing.kindSession': '会话',
            'lmc.sharing.kindMachine': '设备',
            'lmc.sharing.privateOnly': '仅自己可见',
        }[key] ?? key),
}));

import { LMC_SETTINGS_SECTIONS, LmcSettingsView } from './LmcSettingsDialog';
import { preloadSettingsPanes } from './lazySettingsPanes';
import { useSettingsNavigation } from './settingsNavigation';
import { UtilityDialog } from '../UtilityDialog';
import { ItemList } from '@/components/ItemList';

// Hover prefetch has the same effect in the app; the un-prefetched path is covered in lazySettingsPanes.test.ts.
beforeAll(() => preloadSettingsPanes());

describe('LmcSettingsDialog single-window navigation', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockLanguage.current = 'zh-Hans';
        mockWindow.width = 1280;
        mockCurrentAccount.current = {
            isAdmin: true,
            isCoAdmin: false,
            role: 'admin',
            canManageDevices: true,
            canManageMarketplace: true,
            canViewTeamUsage: true,
            showQuota: true,
            effectivePolicy: null,
        };
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => ({
                ok: true,
                json: async () => ({ devices: [] }),
            })),
        );
        accountMeMock.mockResolvedValue({
            account: { id: 'u-admin', username: 'alice', role: 'admin', enabled: true, accessVersion: 1 },
            capabilities: { version: 1, fileSharing: true, sessionSharing: true, sharedExecution: true },
        });
        accountListMock.mockResolvedValue({
            accounts: [
                { id: 'u-admin', username: 'alice', role: 'admin', enabled: true, accessVersion: 1 },
                { id: 'u-bob', username: 'bob', role: 'member', enabled: true, accessVersion: 1 },
            ],
        });
        accountDirectoryMock.mockResolvedValue({
            accounts: [
                { id: 'u-admin', username: 'alice' },
                { id: 'u-bob', username: 'bob' },
            ],
        });
        accountRequestMock.mockImplementation(async (url: string) => {
            if (url === '/v1/lmc/invitations') {
                return { invitations: [] };
            }
            if (url.startsWith('/v1/lmc/sharing/resources')) {
                return {
                    resources: [
                        {
                            id: 's-alpha',
                            kind: 'session',
                            createdAt: '2026-11-03T07:00:00.000Z',
                            updatedAt: '2026-11-03T07:10:00.000Z',
                            grants: [],
                        },
                    ],
                };
            }
            if (url.endsWith('/audit')) {
                return { events: [] };
            }
            return {};
        });
        getSharingMock.mockImplementation(async (kind: string, id: string) => ({
            kind,
            id,
            ownerAccountId: 'u-admin',
            canManage: true,
            sharingSupported: true,
            adminManaged: false,
            grants: [],
        }));
    });

    it('opens Changelog in-place inside About without spawning a new Modal or closing Settings', async () => {
        const onClose = vi.fn();
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(LmcSettingsView, { section: 'about', onLeave: onClose }));
        });

        expect(tree.root.findAllByProps({ testID: 'settings-subpage-header' })).toHaveLength(0);
        const aboutScroll = tree.root.findByProps({ testID: 'settings-root-pane' }).findByType('ScrollView');
        expect(aboutScroll.props.contentContainerStyle).toEqual({ paddingBottom: 16 });
        const changelogRow = tree.root.findAllByType('Item').find((n: any) => n.props.title === '更新日志');
        expect(changelogRow).toBeDefined();

        await act(async () => {
            changelogRow.props.onPress();
        });

        expect(modalShow).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
        expect(tree.root.findAll((n: any) => n.type === 'View' && n.props.testID === 'lmc-settings-page')).toHaveLength(1);
        expect(tree.root.findByProps({ testID: 'settings-subpage-header' })).toBeDefined();
        expect(tree.root.findByProps({ testID: 'changelog-dialog' })).toBeDefined();
        expect(tree.root.findByProps({ testID: 'changelog-screen-body' })).toBeDefined();
        expect(
            tree.root.findAllByProps({ accessibilityLabel: '关闭更新日志' }),
        ).toHaveLength(0);

        const backButton = tree.root.findByProps({ testID: 'settings-back-button' });
        await act(async () => {
            backButton.props.onPress();
        });

        expect(tree.root.findAllByProps({ testID: 'settings-subpage-header' })).toHaveLength(0);
        expect(tree.root.findAllByProps({ testID: 'changelog-dialog' })).toHaveLength(0);

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('drills Devices -> Machine Details -> Sharing Settings inside one window and closes Settings when opening a session', async () => {
        const onClose = vi.fn();
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(LmcSettingsView, { section: 'devices', onLeave: onClose }));
        });

        const devicesScroll = tree.root.findByProps({ testID: 'settings-root-pane' }).findByType('ScrollView');
        expect(devicesScroll.props.contentContainerStyle).toMatchObject({ paddingBottom: 16 });

        const deviceCardHeader = tree.root.findAllByType('Item').find((n: any) => n.props.title === 'MacMini');
        await act(async () => {
            deviceCardHeader.props.onPress();
        });

        const detailItem = tree.root.findAllByType('Item').find((n: any) => n.props.title === '设备详情');
        expect(detailItem).toBeDefined();
        await act(async () => {
            detailItem.props.onPress();
        });
        await act(async () => {
            await Promise.resolve();
        });

        expect(modalShow).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
        expect(tree.root.findByProps({ testID: 'machine-dialog' })).toBeDefined();

        const activeSubpage = tree.root.findByProps({ testID: 'settings-active-subpage' });
        const sharingRow = activeSubpage
            .findAllByType('Item')
            .find((n: any) => n.props.title === '共享设置');
        expect(sharingRow).toBeDefined();

        await act(async () => {
            sharingRow.props.onPress();
        });
        await act(async () => {
            await Promise.resolve();
        });

        expect(modalShow).not.toHaveBeenCalled();
        expect(tree.root.findByProps({ testID: 'resource-sharing-dialog' })).toBeDefined();
        const enteredFrom = () => tree.root.findByProps({ testID: 'settings-active-subpage' }).props.dataSet?.dir;
        expect(enteredFrom()).toBe('right');

        // Pop 1 level back to Machine Details
        await act(async () => {
            tree.root.findByProps({ testID: 'settings-back-button' }).props.onPress();
        });
        expect(tree.root.findAllByProps({ testID: 'resource-sharing-dialog' })).toHaveLength(0);
        expect(tree.root.findByProps({ testID: 'machine-dialog' })).toBeDefined();
        expect(enteredFrom()).toBe('left');

        // Clicking a session row closes the Settings dialog and navigates to that session
        const sessionRow = tree.root
            .findByProps({ testID: 'settings-active-subpage' })
            .findAllByType('Item')
            .find((n: any) => n.props.title === '设置窗口改造会话');
        expect(sessionRow).toBeDefined();
        await act(async () => {
            sessionRow.props.onPress();
        });
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(navigateToSession).toHaveBeenCalledWith('s-alpha');

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('opens Members from its tab, then Member Detail -> Member Resources -> Sharing Settings with breadcrumbs and state kept on pop', async () => {
        const onClose = vi.fn();
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(LmcSettingsView, { section: 'account', onLeave: onClose }));
            await Promise.resolve();
        });

        // Connect Claude account link section has been removed from Account settings
        const connectClaudeItem = tree.root
            .findByProps({ testID: 'settings-root-pane' })
            .findAllByType('Item')
            .find((n: any) => n.props.title === '连接 Claude Code 账号');
        expect(connectClaudeItem).toBeUndefined();

        // Members has its own tab; Account no longer repeats it.
        expect(tree.root.findByProps({ testID: 'settings-root-pane' }).findAllByType('Item').find((n: any) => n.props.title === '成员与权限')).toBeUndefined();
        await act(async () => {
            tree.root.findByProps({ testID: 'settings-tab-members' }).props.onPress();
        });
        await act(async () => {
            await Promise.resolve();
        });
        expect(modalShow).not.toHaveBeenCalled();
        expect(tree.root.findAllByProps({ testID: 'settings-subpage-header' })).toHaveLength(0);
        expect(tree.root.findByProps({ testID: 'settings-tab-members' }).props.accessibilityState).toMatchObject({ selected: true });
        expect(tree.root.findByProps({ testID: 'members-dialog' })).toBeDefined();

        // Level 1: open a member's detail page
        await act(async () => {
            tree.root.findByProps({ testID: 'member-row-u-bob' }).props.onPress();
        });
        expect(tree.root.findByProps({ testID: 'member-detail-view' })).toBeDefined();

        // Level 2: the member's shared resources
        await act(async () => {
            tree.root.findByProps({ testID: 'member-detail-shared-resources' }).props.onPress();
        });
        await act(async () => {
            await Promise.resolve();
        });
        expect(modalShow).not.toHaveBeenCalled();
        expect(tree.root.findByProps({ testID: 'resource-sharing-list' })).toBeDefined();

        // Level 3: Resource sharing settings for s-alpha
        const sessionCard = tree.root
            .findByProps({ testID: 'settings-active-subpage' })
            .findAllByType('Pressable')
            .find((node: any) =>
                node.findAllByType('Text').some((tNode: any) => tNode.children.join('') === '设置窗口改造会话'),
            );
        expect(sessionCard).toBeDefined();
        await act(async () => {
            sessionCard.props.onPress();
        });
        await act(async () => {
            await Promise.resolve();
        });
        expect(modalShow).not.toHaveBeenCalled();
        expect(tree.root.findByProps({ testID: 'resource-sharing-dialog' })).toBeDefined();

        const headerTexts = tree.root
            .findByProps({ testID: 'settings-subpage-header' })
            .findAllByType('Text')
            .map((n: any) => n.children.join(''));
        expect(headerTexts).toEqual(['返回', '成员与权限', 'bob · 共享资源', '共享设置']);

        // Jump straight back to the Members pane via breadcrumb: the member detail page is still open.
        const membersCrumb = tree.root
            .findByProps({ testID: 'settings-subpage-header' })
            .findAllByType('Pressable')
            .find((node: any) =>
                node.findAllByType('Text').some((tNode: any) => tNode.children.join('') === '成员与权限'),
            );
        await act(async () => {
            membersCrumb.props.onPress();
        });
        expect(tree.root.findAllByProps({ testID: 'resource-sharing-dialog' })).toHaveLength(0);
        expect(tree.root.findAllByProps({ testID: 'resource-sharing-list' })).toHaveLength(0);
        expect(tree.root.findByProps({ testID: 'member-detail-view' })).toBeDefined();

        // Switching top-level tab resets subpage stack
        await act(async () => {
            tree.root.findByProps({ testID: 'settings-tab-about' }).props.onPress();
        });
        expect(tree.root.findAllByProps({ testID: 'settings-subpage-header' })).toHaveLength(0);
        expect(tree.root.findAllByProps({ testID: 'members-dialog' })).toHaveLength(0);

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('has a multi-device access section, reachable as its own tab', async () => {
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(LmcSettingsView, { section: 'access', onLeave: vi.fn() }));
        });
        expect(tree.root.findByProps({ testID: 'settings-tab-access' }).props.accessibilityState).toMatchObject({ selected: true });
        expect(tree.root.findAll((n: any) => n.type === 'MultiAccessPane')).toHaveLength(1);
        await act(async () => tree.unmount());
    });

    it('merges chat into General: eleven tabs for admins, ten for members, and old conversation links still land', async () => {
        const tabIds = (tree: any) =>
            tree.root.findAll((n: any) => typeof n.props?.testID === 'string' && n.props.testID.startsWith('settings-tab-') && n.type === 'Pressable')
                .map((n: any) => n.props.testID);
        const original = mockCurrentAccount.current;
        for (const [account, count] of [[original, 11], [{ ...original, isAdmin: false, role: 'member' }, 10]] as const) {
            mockCurrentAccount.current = account;
            let tree: any;
            try {
                await act(async () => {
                    tree = create(React.createElement(LmcSettingsView, { section: 'conversation', onLeave: vi.fn() }));
                });
                expect(tabIds(tree)).toHaveLength(count);
                expect(tabIds(tree)).not.toContain('settings-tab-conversation');
                expect(tree.root.findByProps({ testID: 'settings-tab-general' }).props.accessibilityState).toMatchObject({ selected: true });
                await act(async () => tree.unmount());
            } finally {
                mockCurrentAccount.current = original;
            }
        }
    });

    it('shows the Members tab only to admins (above Account) and falls back to General for everyone else', async () => {
        const tabIds = (tree: any) =>
            tree.root.findAll((n: any) => typeof n.props?.testID === 'string' && n.props.testID.startsWith('settings-tab-') && n.type === 'Pressable')
                .map((n: any) => n.props.testID);

        let tree: any;
        await act(async () => {
            tree = create(React.createElement(LmcSettingsView, { section: 'general', onLeave: vi.fn() }));
        });
        const adminTabs = tabIds(tree);
        expect(adminTabs).toContain('settings-tab-members');
        expect(adminTabs.indexOf('settings-tab-members')).toBeLessThan(adminTabs.indexOf('settings-tab-account'));
        await act(async () => tree.unmount());

        const original = mockCurrentAccount.current;
        mockCurrentAccount.current = { ...original, isAdmin: false, isCoAdmin: true, role: 'co_admin' };
        try {
            // Asking for the admin-only section as a co-admin lands on General, with no Members tab anywhere.
            await act(async () => {
                tree = create(React.createElement(LmcSettingsView, { section: 'members', onLeave: vi.fn() }));
            });
            expect(tabIds(tree).some((id: string) => id === 'settings-tab-members')).toBe(false);
            expect(tree.root.findAllByProps({ testID: 'members-dialog' })).toHaveLength(0);
            expect(tree.root.findByProps({ testID: 'settings-tab-general' }).props.accessibilityState).toMatchObject({ selected: true });
            await act(async () => tree.unmount());
        } finally {
            mockCurrentAccount.current = original;
        }
    });

    it('opens as a wide workspace where every section fills the pane from the same left edge', async () => {
        const flat = (style: any) => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));
        const open = async (section: any) => {
            let tree: any;
            await act(async () => { tree = create(React.createElement(LmcSettingsView, { section, onLeave: vi.fn() })); });
            const root = tree.root.findByProps({ testID: 'settings-root-pane' });
            const scrollers = root.findAll((n: any) => n.type === 'ScrollView' && !n.props.horizontal);
            const drawn = [...root.findAllByType('Text'), ...root.findAllByType('ItemList')];
            const result = {
                selected: tree.root.findByProps({ testID: `settings-tab-${section}` }).props.accessibilityState.selected,
                fill: drawn.map((n: any) => n.props.paneFill),
                inset: drawn.map((n: any) => n.props.paneInset),
                caps: scrollers.map((n: any) => flat(n.props.contentContainerStyle).maxWidth).filter((v: any) => typeof v === 'number'),
                gutters: scrollers.map((n: any) => flat(n.props.style).scrollbarGutter),
            };
            await act(async () => tree.unmount());
            return result;
        };
        for (const [width, inset] of [[1440, 20], [1024, 20], [768, 20], [390, 16]]) {
            mockWindow.width = width;
            mockWindow.height = 1000;
            // Read from the navigation itself, so a new section is covered the day it is added.
            for (const { key } of LMC_SETTINGS_SECTIONS) {
                const at = `${key} at ${width}`;
                const result = await open(key);
                expect(result.selected, at).toBe(true);
                expect(new Set(result.fill), at).toEqual(new Set([true]));
                expect(new Set(result.inset), at).toEqual(new Set([inset]));
                expect(result.caps, at).toEqual([]);
                expect(result.gutters.every((gutter: any) => gutter === 'stable'), at).toBe(true);
            }
        }
        mockWindow.width = 1280;
        mockWindow.height = 900;
        vi.unstubAllGlobals();
    });

    it('lines the desktop title and the search results up with the cards', async () => {
        const flat = (style: any) => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));
        const search = async () => {
            let tree: any;
            await act(async () => { tree = create(React.createElement(LmcSettingsView, { section: 'general', onLeave: vi.fn() })); });
            if (mockWindow.width < 680) await act(async () => { tree.root.findAll((n: any) => n.type === 'Pressable' && n.props.testID === 'settings-mobile-search-toggle')[0].props.onPress(); });
            await act(async () => { tree.root.findByType('TextInput').props.onChangeText('SSH'); });
            const pane = tree.root.findByProps({ testID: 'settings-pane' });
            const results = flat(pane.findByType('ScrollView').props.contentContainerStyle);
            const header = pane.parent.children[0];
            const title = flat(header.props.style).paddingLeft;
            await act(async () => tree.unmount());
            return { results, title };
        };
        const desktop = await search();
        expect(desktop.results.paddingHorizontal).toBe(20);
        expect(desktop.results.maxWidth).toBeUndefined();
        expect(desktop.title).toBe(20);
        mockWindow.width = 390;
        expect((await search()).results.paddingHorizontal).toBe(16);
        mockWindow.width = 1280;
        vi.unstubAllGlobals();
    });

    it.each(['zh-Hans', 'en'])('opens the Community wardrobe for Holiday Frames (%s)', async (code) => {
        mockLanguage.current = code;
        let tree: any;
        await act(async () => { tree = create(React.createElement(LmcSettingsView, { section: 'appearance', onLeave: vi.fn() })); });
        await act(async () => tree.root.findByType('Open').props.onPress());
        expect(tree.root.findByProps({ testID: 'settings-tab-community' }).props.accessibilityState.selected).toBe(true);
        expect(tree.root.findAll((n: any) => n.props.testID === 'community-pane' && n.type === 'View')).toHaveLength(1);
        expect(tree.root.findAllByProps({ testID: 'holiday-frame-menu' })).toHaveLength(0);
        expect(modalShow).not.toHaveBeenCalled();
        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('finds Holiday Frames under both Personalization and Account, in either language', async () => {
        let tree: any;
        await act(async () => { tree = create(React.createElement(LmcSettingsView, { section: 'about', onLeave: vi.fn() })); });
        for (const term of ['节日头像框', '头像框', '节日装扮', '春节', '中秋', '圣诞', 'holiday frames', 'Avatar Frame', 'seasonal']) {
            await act(async () => tree.root.findByType('TextInput').props.onChangeText(term));
            const results = tree.root.findByProps({ testID: 'settings-pane' }).findAll((n: any) => n.type === 'Text').map((n: any) => n.children.join(''));
            expect(results, term).toEqual(expect.arrayContaining(['lmc.settings.appearance', '账户与设备授权']));
        }
        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('finds where to change the avatar under both Community and Account without leaking CJK into English keywords', async () => {
        const previousLang = mockLanguage.current;
        let tree: any;
        try {
            mockLanguage.current = 'en';
            const community = LMC_SETTINGS_SECTIONS.find((entry) => entry.key === 'community')!;
            const account = LMC_SETTINGS_SECTIONS.find((entry) => entry.key === 'account')!;
            expect(community.keywords).not.toMatch(/[\u4e00-\u9fff]/);
            expect(community.keywords.toLowerCase()).toContain('custom avatar');
            expect(account.keywords).not.toContain('自定义头像');
            expect(account.keywords.toLowerCase()).toContain('custom avatar');
            await act(async () => { tree = create(React.createElement(LmcSettingsView, { section: 'about', onLeave: vi.fn() })); });
            for (const term of ['头像', '自定义头像', '更换头像', 'avatar', 'custom avatar', 'change avatar']) {
                await act(async () => tree.root.findByType('TextInput').props.onChangeText(term));
                const results = tree.root.findByProps({ testID: 'settings-pane' }).findAll((n: any) => n.type === 'Text').map((n: any) => n.children.join(''));
                expect(results, term).toEqual(expect.arrayContaining(['Community', '账户与设备授权']));
            }
        } finally {
            if (tree) await act(async () => tree.unmount());
            mockLanguage.current = previousLang;
            vi.unstubAllGlobals();
        }
    });

    it('keeps standalone UtilityDialog chrome intact when rendered outside LmcSettingsDialog', async () => {
        const onClose = vi.fn();
        let tree: any;
        await act(async () => {
            tree = create(
                React.createElement(UtilityDialog, {
                    title: '共享设置',
                    onClose,
                    testID: 'standalone-utility',
                    children: React.createElement('View', { testID: 'standalone-body' }),
                }),
            );
        });
        const closeBtn = tree.root.findByProps({ accessibilityLabel: '关闭共享设置' });
        expect(closeBtn).toBeDefined();
        await act(async () => {
            closeBtn.props.onPress();
        });
        expect(onClose).toHaveBeenCalledTimes(1);
        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('shows the coffee sponsor entry only for Simplified and Traditional Chinese locales', async () => {
        for (const lang of ['zh-Hans', 'zh-SG', 'zh-TW', 'zh-HK', 'zh-MO']) {
            mockLanguage.current = lang;
            let tree: any;
            await act(async () => {
                tree = create(React.createElement(LmcSettingsView, { section: 'about', onLeave: vi.fn() }));
            });
            const sponsorItems = tree.root.findAllByProps({ title: '请我喝杯咖啡' });
            expect(sponsorItems).toHaveLength(1);
            if (lang === 'zh-Hans') {
                // Pressing sponsor floats the overlay above Settings without closing or calling Modal.show
                await act(async () => {
                    sponsorItems[0].props.onPress();
                });
                expect(modalShow).not.toHaveBeenCalled();
                expect(tree.root.findAll((n: any) => n.type === 'View' && n.props.testID === 'lmc-settings-page')).toHaveLength(1);
                const overlay = tree.root.findByProps({ testID: 'sponsor-dialog' });
                expect(overlay).toBeDefined();
                await act(async () => {
                    overlay.props.onClose();
                });
                expect(tree.root.findAllByProps({ testID: 'sponsor-dialog' })).toHaveLength(0);
                expect(tree.root.findAll((n: any) => n.type === 'View' && n.props.testID === 'lmc-settings-page')).toHaveLength(1);
            }
            const searchInput = tree.root.findByType('TextInput');
            await act(async () => {
                searchInput.props.onChangeText('coffee');
            });
            const paneTexts = tree.root
                .findByProps({ testID: 'settings-pane' })
                .findAllByType('Text')
                .map((n: any) => n.children.join(''));
            expect(paneTexts).toContain('关于');
            await act(async () => tree.unmount());
        }

        for (const lang of ['en', 'ja', 'fr', 'de', 'es', 'ru']) {
            mockLanguage.current = lang;
            let tree: any;
            await act(async () => {
                tree = create(React.createElement(LmcSettingsView, { section: 'about', onLeave: vi.fn() }));
            });
            expect(tree.root.findAllByProps({ title: '请我喝杯咖啡' })).toHaveLength(0);
            // Searching "coffee" should also not surface the About section for non-Chinese locales
            const searchInput = tree.root.findByType('TextInput');
            await act(async () => {
                searchInput.props.onChangeText('coffee');
            });
            const paneTexts = tree.root
                .findByProps({ testID: 'settings-pane' })
                .findAllByType('Text')
                .map((n: any) => n.children.join(''));
            expect(paneTexts).not.toContain('关于');
            await act(async () => tree.unmount());
        }
        vi.unstubAllGlobals();
    });

    it('restricts the Devices settings pane to LAN SSH only for regular members without pairing or onboarding prompts', async () => {
        mockCurrentAccount.current = {
            isAdmin: false,
            isCoAdmin: false,
            role: 'member',
            canManageDevices: false,
            canManageMarketplace: false,
            canViewTeamUsage: false,
            showQuota: false,
            effectivePolicy: null,
        };
        const onClose = vi.fn();
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(LmcSettingsView, { section: 'devices', onLeave: onClose }));
        });

        // Header shows plain "设备" rather than "设备与 Agent 升级"
        const headers = tree.root
            .findAllByProps({ accessibilityRole: 'header' })
            .map((n: any) => n.children.join(''));
        expect(headers).toContain('设备');
        expect(headers).not.toContain('设备与 Agent 升级');

        // No management header, pairing/setup buttons, owned machine cards, or host network entry
        expect(tree.root.findAllByProps({ testID: 'devices-management-header' })).toHaveLength(0);
        expect(tree.root.findAllByProps({ testID: 'devices-open-setup-guide' })).toHaveLength(0);

        const rootPaneItems = tree.root
            .findByProps({ testID: 'settings-root-pane' })
            .findAllByType('Item');
        const itemTitles = rootPaneItems.map((n: any) => n.props.title);
        expect(itemTitles).toEqual(['个人局域网设备（SSH 免密）']);

        // Pressing the SSH entry opens LanSshGuideDialog in-place inside Settings
        expect(tree.root.findByProps({ testID: 'devices-lan-ssh-section' })).toBeDefined();
        const sshItem = rootPaneItems[0];
        await act(async () => {
            sshItem.props.onPress();
            await Promise.resolve();
        });
        expect(modalShow).not.toHaveBeenCalled();
        expect(tree.root.findByProps({ testID: 'settings-subpage-header' })).toBeDefined();

        // Back to Devices root, verify search matches SSH but not admin-only "升级"
        await act(async () => {
            tree.root.findByProps({ testID: 'settings-back-button' }).props.onPress();
        });
        const searchInput = tree.root.findByType('TextInput');
        await act(async () => {
            searchInput.props.onChangeText('SSH');
        });
        const sshSearchTexts = tree.root
            .findByProps({ testID: 'settings-pane' })
            .findAllByType('Text')
            .map((n: any) => n.children.join(''));
        expect(sshSearchTexts).toContain('设备');
        expect(sshSearchTexts).not.toContain('设备与 Agent 升级');

        await act(async () => {
            searchInput.props.onChangeText('升级');
        });
        const upgradeSearchTexts = tree.root
            .findByProps({ testID: 'settings-pane' })
            .findAllByType('Text')
            .map((n: any) => n.children.join(''));
        expect(upgradeSearchTexts).not.toContain('设备');
        expect(upgradeSearchTexts).not.toContain('设备与 Agent 升级');

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('keeps Devices pane restricted to LAN SSH for co_admin even though co_admin can see team quota cards', async () => {
        mockCurrentAccount.current = {
            isAdmin: false,
            isCoAdmin: true,
            role: 'co_admin',
            canManageDevices: false,
            canManageMarketplace: true,
            canViewTeamUsage: true,
            showQuota: true,
            effectivePolicy: null,
        };
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(LmcSettingsView, { section: 'devices', onLeave: vi.fn() }));
        });
        const headers = tree.root
            .findAllByProps({ accessibilityRole: 'header' })
            .map((n: any) => n.children.join(''));
        expect(headers).toContain('设备');
        expect(headers).not.toContain('设备与 Agent 升级');
        expect(tree.root.findAllByProps({ testID: 'devices-management-header' })).toHaveLength(0);
        expect(tree.root.findAllByProps({ testID: 'devices-open-setup-guide' })).toHaveLength(0);
        const itemTitles = tree.root
            .findByProps({ testID: 'settings-root-pane' })
            .findAllByType('Item')
            .map((n: any) => n.props.title);
        expect(itemTitles).toEqual(['个人局域网设备（SSH 免密）']);
        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });
});

describe('LmcSettingsDialog on phones', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockLanguage.current = 'zh-Hans';
        mockWindow.width = 390;
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    });

    const host = (tree: any, testID: string) =>
        tree.root.findAll((n: any) => n.props?.testID === testID && typeof n.type === 'string');
    const flat = (style: any): any => Array.isArray(style) ? Object.assign({}, ...style.map(flat)) : (style || {});
    const pressStyle = (node: any) => flat(typeof node.props.style === 'function' ? node.props.style({ pressed: false }) : node.props.style);
    const textOf = (node: any): string => node.findAll((n: any) => n.type === 'Text').map((n: any) => [n.props.children].flat().join('')).join('|') || [node.props.children].flat().join('');

    async function mount(section: any) {
        let tree: any;
        await act(async () => { tree = create(React.createElement(LmcSettingsView, { section })); });
        return tree;
    }

    it('gives every section, Marketplace included, the same header, search entry and large title', async () => {
        const shape = async (section: string) => {
            const tree = await mount(section);
            const result = {
                title: textOf(host(tree, 'standalone-title')[0]),
                toggles: host(tree, 'settings-mobile-search-toggle').length,
                permanentSearch: tree.root.findAll((n: any) => n.type === 'TextInput').length,
                largeTitles: host(tree, 'settings-mobile-large-title').length,
            };
            await act(async () => tree.unmount());
            return result;
        };
        const general = await shape('general');
        expect(general).toMatchObject({ toggles: 1, permanentSearch: 0, largeTitles: 1 });
        expect(await shape('marketplace')).toEqual(general);
    });

    it('opens search from a 34px header icon in the title row and clears it on close or navigation', async () => {
        const tree = await mount('general');
        const toggle = () => host(tree, 'settings-mobile-search-toggle')[0];
        expect(pressStyle(toggle())).toMatchObject({ width: 34, height: 34 });
        expect(toggle().props.hitSlop).toBeTruthy();
        expect(toggle().props.accessibilityState).toEqual({ expanded: false });
        expect(host(tree, 'settings-mobile-search-input')).toHaveLength(0);
        expect(34 + toggle().props.hitSlop * 2).toBe(44);
        // Every way of reaching for a tab warms its pane before the press lands.
        const marketplace = host(tree, 'settings-tab-marketplace')[0];
        for (const intent of ['onHoverIn', 'onFocus', 'onPressIn']) expect(typeof marketplace.props[intent]).toBe('function');

        await act(async () => { toggle().props.onPress(); });
        expect(host(tree, 'settings-mobile-search-input')[0].props.autoFocus).toBe(true);
        expect(toggle().props.accessibilityState).toEqual({ expanded: true });

        await act(async () => { host(tree, 'settings-mobile-search-input')[0].props.onChangeText('MCP'); });
        expect(host(tree, 'settings-root-pane')).toHaveLength(0);
        await act(async () => { toggle().props.onPress(); });
        expect(host(tree, 'settings-mobile-search-input')).toHaveLength(0);
        expect(host(tree, 'settings-root-pane')).toHaveLength(1);

        // Choosing a tab also leaves search.
        await act(async () => { toggle().props.onPress(); });
        await act(async () => { host(tree, 'settings-mobile-search-input')[0].props.onChangeText('MCP'); });
        await act(async () => { host(tree, 'settings-tab-marketplace')[0].props.onPress(); });
        expect(host(tree, 'settings-mobile-search-input')).toHaveLength(0);
        expect(host(tree, 'marketplace-pane')).toHaveLength(1);
        await act(async () => tree.unmount());
    });

    it('pads the tab strip evenly and keeps the floating indicator exactly on the measured tab', async () => {
        const tree = await mount('general');
        const tab = (key: string) => host(tree, `settings-tab-${key}`)[0];
        const strip = tree.root.findAll((n: any) => n.type === 'ScrollView' && n.props.horizontal)[0];
        const content = flat(strip.props.contentContainerStyle);
        expect(content.paddingVertical).toBe(8);
        expect(content).not.toHaveProperty('paddingTop');
        expect(content).not.toHaveProperty('paddingBottom');

        const indicator = () => tree.root.findByProps({ 'data-testid': 'settings-mobile-tab-indicator' }).props.style;
        await act(async () => { tab('general').props.onLayout({ nativeEvent: { layout: { x: 12, y: 8, width: 80, height: 32 } } }); });
        expect(indicator()).toMatchObject({ top: 8, height: 32, width: 80, transform: 'translate3d(12px, 0, 0)' });
        // Equal space above and below inside the strip.
        expect(indicator().top).toBe(content.paddingVertical);
        expect(indicator().height).toBe(pressStyle(tab('general')).height);

        // A taller tab (larger text) moves the indicator with it.
        await act(async () => { tab('general').props.onLayout({ nativeEvent: { layout: { x: 12, y: 10, width: 96, height: 36 } } }); });
        expect(indicator()).toMatchObject({ top: 10, height: 36, width: 96 });
        await act(async () => tree.unmount());
    });

    it('follows its address, and tells it where a tab leads', async () => {
        const onSectionChange = vi.fn();
        let tree: any;
        const draw = (section: any) => React.createElement(LmcSettingsView, { section, onSectionChange });
        await act(async () => { tree = create(draw('general')); });
        await act(async () => { host(tree, 'settings-tab-about')[0].props.onPress(); });
        expect(onSectionChange).toHaveBeenLastCalledWith('about');
        await act(async () => { tree.update(draw('about')); });
        expect(onSectionChange).toHaveBeenCalledTimes(1);
        await act(async () => { tree.update(draw('marketplace')); });
        expect(host(tree, 'settings-tab-marketplace')[0].props.accessibilityState).toMatchObject({ selected: true });
        await act(async () => tree.unmount());
    });
});
