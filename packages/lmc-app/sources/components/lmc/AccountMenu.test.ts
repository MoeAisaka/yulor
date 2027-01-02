import '@/components/lmc/honors/bundledImageTestSetup';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

const { tierSession, fetchPortableSshProfile, modalShow, openLmcSettings, openUsage, openLeaderboard, openReflectDialog, openMarketplace, openMemory, openFeedback, openChangelog, openMembers, openResourceSharingList, accountMe, feedbackSummaryRequest, mockCurrentAccount, mockOwnHonorFrame } = vi.hoisted(() => ({
    tierSession: { token: null as string | null },
    fetchPortableSshProfile: vi.fn(),
    modalShow: vi.fn(),
    openLmcSettings: vi.fn(),
    openUsage: vi.fn(),
    openLeaderboard: vi.fn(),
    openReflectDialog: vi.fn(),
    openMarketplace: vi.fn(),
    openMemory: vi.fn(),
    openFeedback: vi.fn(),
    openChangelog: vi.fn(),
    openMembers: vi.fn(),
    openResourceSharingList: vi.fn(),
    accountMe: vi.fn(),
    feedbackSummaryRequest: vi.fn(async (_path: string) => ({ openCount: 0, total: 0, canManage: false })),
    mockOwnHonorFrame: { current: null as string | null },
    mockCurrentAccount: {
        current: {
            accountId: null as string | null,
            username: null as string | null,
            role: null as 'admin' | 'co_admin' | 'member' | null,
            showQuota: false,
            isAdmin: false,
        },
    },
}));

vi.mock('react-native', () => ({
    View: 'View',
    ScrollView: 'ScrollView',
    Pressable: 'Pressable',
    Platform: { OS: 'web' },
    useWindowDimensions: () => ({ width: 1200, height: 800 }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('expo-image', () => ({ Image: 'ExpoImage' }));
vi.mock('@/brand', () => ({
    APP_NAME: 'Yulor',
    APP_PREVIOUS_NAME: 'LMC / Link my Cli',
    APP_REPOSITORY: 'https://github.com/MoeAisaka/yulor',
    APP_LOGO: 1,
}));
vi.mock('@/components/lmc/SponsorDialog', () => ({ openSponsorDialog: vi.fn(), SponsorDialog: 'SponsorDialog', SponsorOverlay: () => null }));
vi.mock('@/utils/openExternalUrl', () => ({ openExternalUrl: vi.fn().mockResolvedValue(undefined) }));
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn() }));
vi.mock('expo-router', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/settings' }));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: {
        hairlineWidth: 1,
        create: (fn: (theme: any) => any) => fn({
            colors: {
                surface: '#fff',
                surfacePressed: '#f3f4f6',
                divider: '#e5e7eb',
                text: '#111827',
                textSecondary: '#6b7280',
                textDestructive: '#dc2626',
                groupped: { chevron: '#9ca3af' },
                switch: { track: { active: '#2563eb', inactive: '#d1d5db' }, thumb: { active: '#fff' } },
            },
        }),
    },
    useUnistyles: () => ({
        theme: {
            colors: {
                surface: '#fff',
                surfacePressed: '#f3f4f6',
                divider: '#e5e7eb',
                text: '#111827',
                textSecondary: '#6b7280',
                textDestructive: '#dc2626',
                groupped: { chevron: '#9ca3af' },
                switch: { track: { active: '#2563eb', inactive: '#d1d5db' }, thumb: { active: '#fff' } },
            },
        },
    }),
}));
vi.mock('react-native-reanimated', () => ({
    default: { View: 'AnimatedView' },
    ReduceMotion: { System: 'system' },
    Easing: { out: (fn: any) => fn, in: (fn: any) => fn, cubic: {} },
    runOnJS: (fn: any) => fn,
    useSharedValue: (v: any) => ({ value: v }),
    useDerivedValue: (fn: () => any) => ({ value: fn() }),
    useAnimatedStyle: (fn: () => any) => fn(),
    withTiming: (v: any) => v,
}));
// These checks cover settings navigation and the switch's accessibility contract.
vi.mock('@/hooks/usePersonalizationMotion', () => ({ usePersonalizationMotion: () => 'full' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/ItemList', () => ({ ItemList: 'ItemList' }));
vi.mock('@/components/ItemGroup', () => ({ ItemGroup: 'ItemGroup' }));
vi.mock('@/components/Item', () => ({ Item: 'Item' }));
vi.mock('@/components/lmc/settings/ProfileSection', () => ({ ProfileSection: 'ProfileSection' }));
vi.mock('@/modal', () => ({ Modal: { show: modalShow, confirm: vi.fn(), alert: vi.fn() } }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('@/auth/AuthContext', () => ({ useOptionalAuth: () => null, useAuth: () => ({ credentials: { token: 't', secret: 's' }, logout: vi.fn() }) }));
vi.mock('expo-constants', () => ({ default: { expoConfig: { version: '1.0.0' } } }));
vi.mock('@/utils/webInputProbeBootstrap', () => ({
    clearWebInputProbeQuery: vi.fn(),
    setWebInputProbeEnabled: vi.fn(),
    webInputProbeQueryEnabled: () => false,
}));
vi.mock('@/hooks/useMultiClick', () => ({ useMultiClick: (cb: () => void) => cb }));
vi.mock('@/sync/storage', () => ({
    useProfile: () => ({ id: 'u1', firstName: 'Alice', connectedServices: [] }),
    useLocalSettingMutable: () => [false, vi.fn()],
    useSetting: () => 'zh-Hans',
}));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => 'https://lmc.example' }));
vi.mock('@/hooks/useConnectTerminal', () => ({ useConnectTerminal: () => ({ connectTerminal: vi.fn(), isLoading: false }) }));
vi.mock('@/sync/apiServices', () => ({ disconnectService: vi.fn() }));
vi.mock('@/sync/sync', () => ({ sync: { refreshProfile: vi.fn(), getCredentials: () => (tierSession.token ? { token: tierSession.token } : null) } }));
vi.mock('@/components/lmc/UsageDialog', () => ({ openUsage }));
const communityFlags = { leaderboardEnabled: true, honorsEnabled: true, pointsShopEnabled: true, holidayFramesEnabled: true, feedbackBoardEnabled: true, communityPlazaEnabled: true };
vi.mock('@/sync/useMemberHonors', () => ({ useCommunityFeatures: () => communityFlags, useOwnHonorFrame: () => mockOwnHonorFrame.current }));
vi.mock('@/components/lmc/ReflectDialog', () => ({ openReflectDialog }));
vi.mock('@/components/lmc/LeaderboardDialog', () => ({ openLeaderboard }));
vi.mock('@/components/lmc/MarketplaceDialog', () => ({ openMarketplace }));
vi.mock('@/components/lmc/memory/openMemory', () => ({ openMemory }));
vi.mock('@/components/lmc/FeedbackDialog', () => ({ openFeedback }));
vi.mock('@/components/lmc/ChangelogDialog', () => ({ openChangelog }));
vi.mock('./elevation', () => ({ lmcElevation: () => ({}), lmcSurfaceBorder: () => ({}) }));
vi.mock('./settings/LmcSettingsDialog', () => ({ openLmcSettings }));
vi.mock('./AccountQuotaCards', () => ({ AccountQuotaCards: 'AccountQuotaCards' }));
vi.mock('./MemberResourceCard', () => ({ MemberResourceCard: 'MemberResourceCard' }));
vi.mock('@/sync/adminSharingOverview', () => ({
    useCurrentLmcAccount: () => mockCurrentAccount.current,
}));
vi.mock('@/sync/useAccountQuota', () => ({ useAccountQuota: () => ({ providers: [], loading: false, error: false, refresh: vi.fn() }) }));
vi.mock('@/sync/apiAccounts', () => ({ accountMe, fetchPortableSshProfile, accountRequest: feedbackSummaryRequest }));
vi.mock('@/components/lmc/MembersDialog', () => ({ openMembers }));
vi.mock('@/components/lmc/ResourceSharingDialog', () => ({ openResourceSharingList }));
vi.mock('@/text', () => ({
    SUPPORTED_LANGUAGES: { 'zh-Hans': {}, en: {} },
    getCurrentLanguage: () => 'zh-Hans',
    isChineseLanguage: (language: string | null | undefined = 'zh-Hans') =>
        typeof language === 'string' && /^zh(?:[-_]|$)/i.test(language.trim()),
    t: (key: string) => ({
        'lmc.menu.usage': '仪表盘',
        'lmc.workspace.reflectTitle': '工作复盘',
        'lmc.leaderboard.tab': '天梯榜',
        'lmc.feedback.menuTitle': '产品反馈',
        'lmc.menu.settings': '设置',
        'lmc.memory.title': '记忆中枢',
        'lmc.menu.devices': '设备与 Agent 升级',
        'lmc.menu.profile': '个人资料',
        'lmc.menu.changelog': '更新日志',
        'lmc.menu.signOut': '退出登录',
        'lmc.settings.marketplace': '能力市场',
        'lmc.account.sharingSection': '共享与成员',
        'lmc.account.mySharing': '我的共享',
        'lmc.account.mySharingSubtitle': '管理设备、会话与已保存文件的共享权限',
        'lmc.account.members': '成员与权限',
        'lmc.account.membersSubtitle': '邀请成员、管理角色与账号状态',
        'lmc.account.selfHosted': '自托管账号',
        'lmc.account.selfHostedFooter': '',
        'lmc.account.connectDevice': '连接设备',
        'lmc.account.connectDeviceHint': '',
        'lmc.account.deviceAccess': '设备授权',
        'lmc.account.deviceAccessFooter': '',
        'lmc.account.refresh': '刷新授权列表',
        'lmc.account.noDevices': '暂无设备授权',
        'lmc.account.engines': '引擎账号关联',
        'lmc.account.enginesFooter': '',
        'lmc.account.connectClaude': '连接 Claude Code 账号',
        'lmc.account.noEngines': '暂无关联的引擎账号',
        'lmc.account.signInSection': '登录管理',
        'lmc.about.title': '关于',
        'lmc.about.changelog': '更新日志',
        'lmc.about.changelogSubtitle': '看看最近改了什么',
        'lmc.about.webVersion': 'Web 版本',
        'lmc.about.localBuild': '本地开发构建',
        'lmc.about.developerMode': '开发者模式',
        'lmc.about.developerModeSubtitle': '',
        'lmc.settings.selfHostBlurb': '',
    }[key] ?? key),
}));

import { AccountMenu, AccountMenuLayer, openAccountMenu, useAccountMenu } from './AccountMenu';
import { measureUntransformedElementRect } from './PopoverPresence';
import AccountSettings from '@/app/(app)/settings/account';
import { AboutPane } from './settings/AboutPane';
import { Switch } from '@/components/Switch';

describe('AccountMenu and Settings consolidation', () => {
    it('keeps only usage, settings, and sign-out in AccountMenu (changelog moved into Settings)', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        accountMe.mockClear();
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(AccountMenu, { anchor: { x: 12, y: 700, width: 320 } }));
        });
        const labels = tree.root.findAllByType('Text').map((node: any) => node.children.join(''));
        expect(labels).toEqual(['A', 'Alice', '设置', 'Yulor 能力版本', '查看个人电脑能力', '查看', '仪表盘', 'Yulor Wiki', '产品反馈', '能力市场', '设置', '退出登录']);
        expect(labels).not.toContain('工作复盘');
        // Signed out as far as the sync client knows: no tier request is made.
        expect(fetchPortableSshProfile).not.toHaveBeenCalled();
        expect(labels).not.toContain('设备与 Agent 升级');
        expect(labels).not.toContain('个人资料');
        expect(labels).not.toContain('我的共享');
        expect(labels).not.toContain('成员与权限');
        expect(labels).not.toContain('更新日志');
        expect(accountMe).not.toHaveBeenCalled();
        expect(tree.root.findAllByType('MemberResourceCard')).toHaveLength(0);
        await act(async () => tree.unmount());

        // Member account without quota cards renders MemberResourceCard in the top slot
        mockCurrentAccount.current = {
            accountId: 'member-42',
            username: 'xiaohua',
            role: 'member',
            showQuota: false,
            isAdmin: false,
        };
        let memberMenuTree: any;
        await act(async () => {
            memberMenuTree = create(React.createElement(AccountMenu, { anchor: { x: 12, y: 700, width: 320 } }));
        });
        const resourceCards = memberMenuTree.root.findAllByType('MemberResourceCard');
        expect(resourceCards).toHaveLength(1);
        expect(resourceCards[0].props.accountId).toBe('member-42');
        expect(resourceCards[0].props.onOpenUsage).toBeUndefined();
        const memberLabels = memberMenuTree.root.findAllByType('Text').map((node: any) => node.children.join(''));
        expect(memberLabels).not.toContain('仪表盘');
        expect(memberLabels).toContain('天梯榜');
        expect(memberLabels).toContain('Yulor Wiki');
        expect(memberLabels.indexOf('Yulor Wiki')).toBe(memberLabels.indexOf('天梯榜') + 1);
        expect(memberLabels).not.toContain('工作复盘');
        expect(memberLabels.indexOf('产品反馈')).toBe(memberLabels.indexOf('Yulor Wiki') + 1);
        expect(memberLabels.indexOf('记忆中枢')).toBe(memberLabels.indexOf('能力市场') + 1);
        const memoryEntry = memberMenuTree.root.findAllByType('Pressable').find((b: any) => b.findAllByType('Text').some((n: any) => n.children.join('') === '记忆中枢'));
        await act(async () => memoryEntry.props.onPress());
        expect(openMemory).toHaveBeenCalledTimes(1);
        expect(memberLabels).toContain('设置');
        openLeaderboard.mockClear();
        const lbBtn = memberMenuTree.root.findAllByType('Pressable').find((b: any) =>
            b.findAllByType('Text').some((n: any) => n.children.join('') === '天梯榜'),
        );
        await act(async () => lbBtn.props.onPress());
        expect(openLeaderboard).toHaveBeenCalledTimes(1);
        await act(async () => memberMenuTree.unmount());

        // Co-admin retains access to full Dashboard
        mockCurrentAccount.current = {
            accountId: 'coadmin-1',
            username: 'lead',
            role: 'co_admin',
            showQuota: false,
            isAdmin: false,
        };
        let coAdminMenuTree: any;
        await act(async () => {
            coAdminMenuTree = create(React.createElement(AccountMenu, { anchor: { x: 12, y: 700, width: 320 } }));
        });
        const coAdminCards = coAdminMenuTree.root.findAllByType('MemberResourceCard');
        expect(coAdminCards).toHaveLength(1);
        expect(typeof coAdminCards[0].props.onOpenUsage).toBe('function');
        const coAdminLabels = coAdminMenuTree.root.findAllByType('Text').map((node: any) => node.children.join(''));
        expect(coAdminLabels).toContain('仪表盘');
        expect(coAdminLabels).toContain('天梯榜');
        await act(async () => coAdminMenuTree.unmount());

        // Single-account self-hosted mode (accountId: null) hides the multi-member Leaderboard item.
        mockCurrentAccount.current = { accountId: null, username: null, role: null, showQuota: false, isAdmin: false };
        let singleMenuTree: any;
        await act(async () => {
            singleMenuTree = create(React.createElement(AccountMenu, { anchor: { x: 12, y: 700, width: 320 } }));
        });
        const singleLabels = singleMenuTree.root.findAllByType('Text').map((node: any) => node.children.join(''));
        expect(singleLabels).not.toContain('天梯榜');
        // Product feedback stays reachable in single-account self-hosted mode too.
        expect(singleLabels).toContain('产品反馈');
        openFeedback.mockClear();
        const feedbackBtn = singleMenuTree.root.findAllByType('Pressable').find((b: any) =>
            b.findAllByType('Text').some((n: any) => n.children.join('') === '产品反馈'),
        );
        await act(async () => feedbackBtn.props.onPress());
        expect(openFeedback).toHaveBeenCalledTimes(1);
        await act(async () => singleMenuTree.unmount());
        vi.unstubAllGlobals();
    });

    it('opens beside a narrow trigger with bottoms level, inside the window, without the removed Reflect item', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const render = async (anchor: any) => {
            let tree: any;
            await act(async () => { tree = create(React.createElement(AccountMenu, { anchor })); });
            const style = Object.assign({}, ...tree.root.findByProps({ testID: 'account-menu-card' }).props.style.filter(Boolean));
            return { tree, style };
        };
        const { tree, style } = await render({ x: 8, y: 750, width: 340, beside: { right: 56, bottom: 790 } });
        expect(style).toMatchObject({ left: 64, width: 340, bottom: 10, maxHeight: 782 });
        // Hanging over the bottom edge, it is pulled back in.
        expect((await render({ x: 8, y: 790, width: 340, beside: { right: 56, bottom: 830 } })).style).toMatchObject({ bottom: 8, maxHeight: 784 });
        const recap = tree.root.findAllByType('Pressable').find((node: any) => node.findAllByType('Text').some((label: any) => label.children.join('') === '工作复盘'));
        expect(recap).toBeUndefined();
        expect(openReflectDialog).not.toHaveBeenCalled();
        vi.unstubAllGlobals();
    });

    it('omits Members and Permissions from the account menu (kept solely in Settings) and preserves symmetrical scrollbar layout', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const labels = (tree: any) => tree.root.findAllByType('Text').map((n: any) => n.children.join(''));
        for (const role of ['admin', 'co_admin', 'member'] as const) {
            mockCurrentAccount.current = { accountId: role, username: role, role, showQuota: false, isAdmin: role === 'admin' };
            openLmcSettings.mockClear();
            const onClose = vi.fn();
            let tree: any;
            await act(async () => {
                tree = create(React.createElement(AccountMenu, { anchor: { x: 12, y: 700, width: 320 }, onClose }));
            });
            const texts = labels(tree);
            expect(texts).not.toContain('成员与权限');
            if (role !== 'admin') {
                await act(async () => tree.unmount());
                continue;
            }
            expect(texts).toContain('仪表盘');
            openMarketplace.mockClear();
            const store = tree.root.findAllByType('Pressable').find((node: any) => node.findAllByType('Text').some((label: any) => label.children.join('') === '能力市场'));
            await act(async () => store.props.onPress());
            expect(openMarketplace).toHaveBeenCalledTimes(1);
            expect(openLmcSettings).not.toHaveBeenCalled();
            expect(onClose).toHaveBeenCalled();
            const scroll = tree.root.findByProps({ testID: 'account-menu-scroll' });
            const flatScrollStyle = Array.isArray(scroll.props.style) ? Object.assign({}, ...scroll.props.style.filter(Boolean)) : scroll.props.style;
            const flatContentStyle = Array.isArray(scroll.props.contentContainerStyle)
                ? Object.assign({}, ...scroll.props.contentContainerStyle.filter(Boolean))
                : scroll.props.contentContainerStyle;
            expect(flatScrollStyle.direction).toBe('rtl');
            expect(flatContentStyle.direction).toBe('ltr');
            // The lane stays open and is taken out of the left padding, so a quota
            // card that starts to overflow moves nothing sideways while keeping
            // symmetrical 12px desktop / 14px mobile breathing room on both edges.
            // Vertical padding lives on the outer card so the scrollbar track stops
            // cleanly aligned with the rounded corners on both iOS and desktop.
            const desktopCard = tree.root.findByProps({ testID: 'account-menu-card' });
            const desktopCardStyle = Object.assign({}, ...desktopCard.props.style.filter(Boolean));
            expect(desktopCardStyle.paddingTop).toBe(12);
            expect(desktopCardStyle.paddingBottom).toBe(12);
            expect(flatScrollStyle.scrollbarGutter).toBe('stable');
            expect(flatContentStyle.paddingLeft).toBe('max(0px, calc(10px - var(--lmc-scrollbar-lane, 0px)))');
            expect(flatContentStyle.paddingRight).toBe(10);
            expect(flatContentStyle.paddingVertical).toBe(0);
            await act(async () => tree.unmount());
        }
        mockCurrentAccount.current = { accountId: null, username: null, role: null, showQuota: false, isAdmin: false };
        vi.unstubAllGlobals();
    });

    it('shows the capability tier card for every role and closes the menu before the tier dialog', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.useFakeTimers();
        tierSession.token = 'token-tier';
        fetchPortableSshProfile.mockResolvedValue({
            profile: { devices: [{ alias: 'my-pc' }] },
            hosts: [],
        });
        for (const role of ['admin', 'co_admin', 'member'] as const) {
            mockCurrentAccount.current = { accountId: role, username: role, role, showQuota: false, isAdmin: role === 'admin' };
            modalShow.mockClear();
            const onClose = vi.fn();
            const onNavigate = vi.fn();
            let tree: any;
            await act(async () => {
                tree = create(React.createElement(AccountMenu, { anchor: { x: 12, y: 700, width: 320, onNavigate }, onClose }));
            });
            const card = tree.root.findByProps({ testID: 'yulor-tier-card' });
            expect(card.props.accessibilityRole).toBe('button');
            expect(card.props.accessibilityLabel).toBe('Yulor 进阶版, 已绑定 1 台电脑, 一键升档');
            await act(async () => card.props.onPress());
            expect(onClose).toHaveBeenCalledTimes(1);
            expect(onNavigate).toHaveBeenCalledTimes(1);
            expect(modalShow).not.toHaveBeenCalled();
            await act(async () => { vi.advanceTimersByTime(0); });
            expect(modalShow).toHaveBeenCalledTimes(1);
            expect(modalShow.mock.calls[0][0].component.name).toBe('YulorTierDialog');
            await act(async () => tree.unmount());
        }
        // One request served all three menus.
        expect(fetchPortableSshProfile).toHaveBeenCalledTimes(1);
        tierSession.token = null;
        mockCurrentAccount.current = { accountId: null, username: null, role: null, showQuota: false, isAdmin: false };
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('renders Changelog inside AboutPane without dismissing the parent Settings modal', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        openChangelog.mockClear();
        const onNavigate = vi.fn();
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(AboutPane, { onNavigate }));
        });
        const item = tree.root.findAllByType('Item').find((n: any) => n.props.title === '更新日志');
        expect(item).toBeDefined();
        await act(async () => item.props.onPress());
        expect(openChangelog).toHaveBeenCalledTimes(1);
        expect(onNavigate).not.toHaveBeenCalled();
        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('keeps AccountSettings personal: sharing and sign-out, no administration or device pairing', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ devices: [] }) })));

        accountMe.mockResolvedValueOnce({ account: { id: 'a1', username: 'alice', role: 'admin', enabled: true, accessVersion: 1 }, capabilities: { version: 1, fileSharing: true, sessionSharing: true, sharedExecution: true } });
        let adminTree: any;
        await act(async () => {
            adminTree = create(React.createElement(AccountSettings));
        });
        const adminTitles = adminTree.root.findAllByType('Item').map((node: any) => node.props.title);
        expect(adminTitles).toContain('我的共享');
        for (const gone of ['成员与权限', 'dingtalk.admin.entry']) expect(adminTitles).not.toContain(gone);
        expect(adminTitles).not.toContain('连接 Claude Code 账号');
        expect(adminTree.root.findAllByProps({ testID: 'account-username-edit' })).toHaveLength(0);
        const adminProfile = adminTree.root.findByType('ProfileSection');
        expect(adminProfile.props).toMatchObject({ username: 'alice', role: 'admin', serverUrl: 'https://lmc.example' });

        await act(async () => adminTree.root.findAllByType('Item').find((n: any) => n.props.title === '我的共享').props.onPress());
        expect(openResourceSharingList).toHaveBeenCalledTimes(1);
        await act(async () => adminTree.unmount());

        accountMe.mockResolvedValueOnce({ account: { id: 'm1', username: 'Member', role: 'member', enabled: true, accessVersion: 1 }, capabilities: { version: 1, fileSharing: true, sessionSharing: true, sharedExecution: true } });
        let memberTree: any;
        await act(async () => {
            memberTree = create(React.createElement(AccountSettings));
        });
        const memberTitles = memberTree.root.findAllByType('Item').map((node: any) => node.props.title);
        expect(memberTitles).toContain('我的共享');
        expect(memberTitles).not.toContain('成员与权限');
        expect(memberTree.root.findAllByProps({ testID: 'account-username-edit' })).toHaveLength(0);
        const memberProfile = memberTree.root.findByType('ProfileSection');
        expect(memberProfile.props).toMatchObject({ username: 'Member', role: 'member', serverUrl: 'https://lmc.example' });
        await act(async () => memberTree.unmount());
        vi.unstubAllGlobals();
    });

    it('anchors Web motion directly to account-menu-card with flush vertical mode inside phone drawer', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        useAccountMenu.getState().close();
        let tree: any;
        await act(async () => {
            useAccountMenu.getState().open({ x: 12, y: 660, width: 310, panelTop: 96, cardRadius: 24 });
            tree = create(React.createElement(AccountMenuLayer));
        });
        const card = tree.root.findByProps({ testID: 'account-menu-card' });
        const phoneCardStyle = Object.assign({}, ...card.props.style.filter(Boolean));
        expect(card.props.dataSet).toMatchObject({
            yulorPopover: 'true',
            dir: 'up',
            origin: 'bottom-center',
            flush: 'true',
        });
        expect(phoneCardStyle.paddingTop).toBe(16);
        expect(phoneCardStyle.paddingBottom).toBe(16);
        const phoneScroll = tree.root.findByProps({ testID: 'account-menu-scroll' });
        const phoneContentStyle = Object.assign({}, ...phoneScroll.props.contentContainerStyle.filter(Boolean));
        expect(phoneContentStyle.paddingLeft).toBe('max(0px, calc(12px - var(--lmc-scrollbar-lane, 0px)))');
        expect(phoneContentStyle.paddingRight).toBe(12);
        expect(phoneContentStyle.paddingVertical).toBe(0);

        // Phone drawer with quota cards snaps cleanly to panelTop so the drawer brand row is never half-sliced.
        mockCurrentAccount.current = { accountId: 'admin-1', username: 'admin', role: 'admin', showQuota: true, isAdmin: true };
        await act(async () => {
            useAccountMenu.getState().open({ x: 12, y: 660, width: 310, panelTop: 96, cardRadius: 24 });
        });
        const snappedCard = tree.root.findByProps({ testID: 'account-menu-card' });
        const snappedStyle = Object.assign({}, ...snappedCard.props.style.filter(Boolean));
        expect(snappedStyle.height).toBe(snappedStyle.maxHeight);
        expect(snappedStyle.height).toBeGreaterThan(0);
        mockCurrentAccount.current = { accountId: null, username: null, role: null, showQuota: false, isAdmin: false };

        await act(async () => {
            useAccountMenu.getState().open({ x: 12, y: 700, width: 280, cardRadius: 16 });
        });
        const desktopCard = tree.root.findByProps({ testID: 'account-menu-card' });
        expect(desktopCard.props.dataSet).toMatchObject({
            yulorPopover: 'true',
            dir: 'up',
            origin: 'bottom-left',
        });
        expect(desktopCard.props.dataSet.flush).toBeUndefined();
        expect(desktopCard.props.pointerEvents).toBe('auto');

        // Desktop web keeps the viewport overlay non-blocking (`box-none`, no scrim) so scrolling the main pane still works.
        const desktopLayer = tree.root.findByProps({ testID: 'account-menu-web-layer' });
        expect(desktopLayer.props.pointerEvents).toBe('box-none');
        expect(tree.root.findAllByProps({ testID: 'account-menu-scrim' })).toHaveLength(0);
        const desktopScroll = tree.root.findByProps({ testID: 'account-menu-scroll' });
        const desktopScrollStyle = Object.assign({}, ...desktopScroll.props.style.filter(Boolean));
        expect(desktopScrollStyle.overscrollBehavior).toBe('contain');

        // Phone flush drawer retains its scrim and pointer-catching layer.
        await act(async () => {
            useAccountMenu.getState().open({ x: 12, y: 660, width: 310, panelTop: 96, cardRadius: 24 });
        });
        expect(tree.root.findByProps({ testID: 'account-menu-web-layer' }).props.pointerEvents).toBe('auto');
        expect(tree.root.findAllByProps({ testID: 'account-menu-scrim' }).length).toBeGreaterThan(0);

        // openAccountMenu toggles desktop menu closed on second trigger press.
        await act(async () => {
            useAccountMenu.getState().close();
            openAccountMenu({ x: 12, y: 700, width: 280, cardRadius: 16 });
        });
        expect(useAccountMenu.getState().anchor).not.toBeNull();
        await act(async () => {
            openAccountMenu({ x: 12, y: 700, width: 280, cardRadius: 16 });
        });
        expect(useAccountMenu.getState().anchor).toBeNull();

        await act(async () => {
            useAccountMenu.getState().close();
            tree.unmount();
        });
        vi.unstubAllGlobals();
    });

    it('dismisses desktop web account menu on outside pointerdown without blocking trigger toggles or inside clicks', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const listeners: Record<string, Array<(e: any) => void>> = {};
        const prevDoc = (globalThis as any).document;
        const prevPointerEvent = (globalThis as any).PointerEvent;
        (globalThis as any).PointerEvent = function PointerEvent() {};
        (globalThis as any).document = {
            head: { querySelector: () => ({}) },
            addEventListener: (type: string, fn: (e: any) => void) => {
                (listeners[type] ||= []).push(fn);
            },
            removeEventListener: (type: string, fn: (e: any) => void) => {
                listeners[type] = (listeners[type] || []).filter((f) => f !== fn);
            },
        };
        try {
            useAccountMenu.getState().close();
            let tree: any;
            await act(async () => {
                useAccountMenu.getState().open({ x: 12, y: 700, width: 280, cardRadius: 16 });
                tree = create(React.createElement(AccountMenuLayer));
            });
            expect(listeners.pointerdown?.length).toBe(1);

            // Pointerdown on the trigger button lets onPress toggle closed cleanly.
            const triggerNode = { closest: (sel: string) => sel === '[data-account-menu-trigger="true"]' ? {} : null };
            await act(async () => {
                listeners.pointerdown[0]({ target: triggerNode });
            });
            expect(useAccountMenu.getState().anchor).not.toBeNull();

            // Pointerdown on the right-hand chat pane closes the menu cleanly.
            const outsideNode = { closest: () => null };
            await act(async () => {
                listeners.pointerdown[0]({ target: outsideNode });
            });
            expect(useAccountMenu.getState().anchor).toBeNull();

            await act(async () => { tree.unmount(); });
        } finally {
            (globalThis as any).document = prevDoc;
            (globalThis as any).PointerEvent = prevPointerEvent;
            vi.unstubAllGlobals();
        }
    });

    it('reads settled phone drawer bounds ignoring in-flight slide-in translateX', () => {
        // Simulates FloatingSessionDrawer mid-animation (getBoundingClientRect().left = -154
        // while resting layout is offsetLeft = 12, offsetWidth = 326 inside its layer).
        const layer = {
            clientLeft: 0,
            clientTop: 0,
            scrollLeft: 0,
            scrollTop: 0,
            getBoundingClientRect: () => ({ left: 0, top: 0 }),
        };
        const animatedDrawer = {
            offsetLeft: 12,
            offsetTop: 52,
            offsetWidth: 326,
            offsetParent: layer,
            getBoundingClientRect: () => ({ left: -154, top: 52, width: 326 }),
        };
        expect(measureUntransformedElementRect(animatedDrawer)).toEqual({ x: 12, y: 52, width: 326 });

        // Landscape horizontal safe-area padding shifts offsetParent right without breaking alignment.
        const landscapeLayer = {
            clientLeft: 1,
            clientTop: 2,
            scrollLeft: 4,
            scrollTop: 6,
            getBoundingClientRect: () => ({ left: 47, top: 10 }),
        };
        expect(measureUntransformedElementRect({
            offsetLeft: 12,
            offsetTop: 52,
            offsetWidth: 326,
            offsetParent: landscapeLayer,
        })).toEqual({ x: 56, y: 58, width: 326 });

        // Non-DOM or zero-width refs fall back cleanly to measureInWindow.
        expect(measureUntransformedElementRect(null)).toBeNull();
        expect(measureUntransformedElementRect({ measureInWindow: vi.fn() })).toBeNull();
        expect(measureUntransformedElementRect({ offsetLeft: 12, offsetTop: 52, offsetWidth: 0 })).toBeNull();
    });
});

describe('Unified Switch component', () => {
    it('forwards accessibilityLabel and testID and prevents raw react-native Switch in production screens', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const onChange = vi.fn();
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(Switch, { value: true, accessibilityLabel: '通过', testID: 'agent-mail-switch', onValueChange: onChange }));
        });
        const pressable = tree.root.findByType('Pressable');
        expect(pressable.props.accessibilityRole).toBe('switch');
        expect(pressable.props.accessibilityLabel).toBe('通过');
        expect(pressable.props.testID).toBe('agent-mail-switch');
        expect(pressable.props.accessibilityState).toEqual({ checked: true, disabled: false });
        await act(async () => pressable.props.onPress());
        expect(onChange).toHaveBeenCalledWith(false);
        await act(async () => tree.unmount());
        vi.unstubAllGlobals();

        const sourcesDir = path.resolve(__dirname, '../..');
        const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
            const full = path.join(dir, entry.name);
            return entry.isDirectory() ? walk(full) : /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
        });
        const offenders = walk(sourcesDir).filter((file) => {
            const rel = path.relative(sourcesDir, file).replace(/\\/g, '/');
            if (rel.startsWith('app/(app)/dev/') || rel.endsWith('.test.ts') || rel.endsWith('.spec.ts') || rel === 'components/Switch.tsx') return false;
            const code = fs.readFileSync(file, 'utf8');
            return /import\s*\{[^}]*\bSwitch\b[^}]*\}\s*from\s*['"]react-native['"]/.test(code);
        });
        expect(offenders).toEqual([]);
    });
});

describe('AccountMenu feedback badge', () => {
    it('hides the leaderboard and feedback entries when an admin turns them off', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const before = { ...communityFlags };
        tierSession.token = 'tok';
        mockCurrentAccount.current = { accountId: 'co-1', username: 'lead', role: 'co_admin', showQuota: false, isAdmin: false };
        const menuLabels = async () => {
            let tree: any;
            await act(async () => {
                tree = create(React.createElement(AccountMenu, { anchor: { x: 12, y: 700, width: 320 } }));
            });
            const labels = tree.root.findAllByType('Text').map((node: any) => node.children.join(''));
            await act(async () => tree.unmount());
            return labels;
        };
        try {
            const on = await menuLabels();
            expect(on).toContain('天梯榜');
            expect(on).toContain('产品反馈');
            // The plaza alone keeps the community entry; only both boards off hides it.
            Object.assign(communityFlags, { feedbackBoardEnabled: false, communityPlazaEnabled: true });
            expect(await menuLabels()).toContain('产品反馈');
            Object.assign(communityFlags, { leaderboardEnabled: false, feedbackBoardEnabled: false, communityPlazaEnabled: false });
            feedbackSummaryRequest.mockClear();
            const off = await menuLabels();
            expect(off).not.toContain('天梯榜');
            expect(off).not.toContain('产品反馈');
            expect(feedbackSummaryRequest).not.toHaveBeenCalled();
        } finally {
            Object.assign(communityFlags, before);
        }
    });

    it('shows a capped open-feedback count for admins and co-admins only', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const { setOpenFeedbackCount } = await import('@/sync/apiFeedback');
        const badges = (tree: any) => tree.root.findAll((n: any) => n.props?.testID === 'account-menu-feedback-badge' && typeof n.type === 'string');
        tierSession.token = 'tok';
        feedbackSummaryRequest.mockClear();
        feedbackSummaryRequest.mockImplementation(async () => ({ openCount: 120, total: 130, canManage: true }));

        mockCurrentAccount.current = { accountId: 'co-1', username: 'lead', role: 'co_admin', showQuota: false, isAdmin: false };
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(AccountMenu, { anchor: { x: 12, y: 700, width: 320 } }));
        });
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(feedbackSummaryRequest).toHaveBeenCalledWith('/v1/lmc/feedback/summary', undefined);
        expect(badges(tree)).toHaveLength(1);
        expect(badges(tree)[0].findAllByType('Text')[0].children.join('')).toBe('99+');
        await act(async () => tree.unmount());

        // Members never request the summary and never see a badge, even with a stale count.
        feedbackSummaryRequest.mockClear();
        mockCurrentAccount.current = { accountId: 'm-1', username: 'member', role: 'member', showQuota: false, isAdmin: false };
        await act(async () => {
            tree = create(React.createElement(AccountMenu, { anchor: { x: 12, y: 700, width: 320 } }));
        });
        expect(feedbackSummaryRequest).not.toHaveBeenCalled();
        expect(badges(tree)).toHaveLength(0);
        await act(async () => tree.unmount());

        // Unloaded hydrating state also fails closed without requesting summary or rendering a badge.
        feedbackSummaryRequest.mockClear();
        mockCurrentAccount.current = { accountId: null, username: null, role: null, showQuota: false, isAdmin: false };
        await act(async () => {
            tree = create(React.createElement(AccountMenu, { anchor: { x: 12, y: 700, width: 320 } }));
        });
        expect(feedbackSummaryRequest).not.toHaveBeenCalled();
        expect(badges(tree)).toHaveLength(0);
        await act(async () => tree.unmount());

        await act(async () => setOpenFeedbackCount(0));
        tierSession.token = null;
        mockCurrentAccount.current = { accountId: null, username: null, role: null, showQuota: false, isAdmin: false };
        vi.unstubAllGlobals();
    });

    it('renders the member equipped tall custom frame in the fixed header outside ScrollView with enough headroom', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        mockCurrentAccount.current = { accountId: 'm-1', username: 'member', role: 'member', showQuota: false, isAdmin: false };
        mockOwnHonorFrame.current = 'shop:qq_frog_slacking';
        let tree: any;
        try {
            await act(async () => {
                tree = create(React.createElement(AccountMenu, { anchor: { x: 12, y: 700, width: 320 } }));
            });
            const header = tree.root.find((n: any) => n.type === 'View' && n.props?.testID === 'account-menu-header');
            const scroll = tree.root.findByProps({ testID: 'account-menu-scroll' });
            expect(header.props.style).toMatchObject({ overflow: 'visible', paddingTop: 18 });
            expect(header.findAll((n: any) => n.props?.testID === 'account-menu-avatar-honor-frame').length).toBeGreaterThan(0);
            expect(scroll.findAll((n: any) => n.props?.testID === 'account-menu-avatar')).toHaveLength(0);
            await act(async () => tree.unmount());
        } finally {
            mockOwnHonorFrame.current = null;
            mockCurrentAccount.current = { accountId: null, username: null, role: null, showQuota: false, isAdmin: false };
            vi.unstubAllGlobals();
        }
    });
});
