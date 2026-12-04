import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
    openLmcSettings,
    openCollaborationSheet,
    closeAccountMenu,
    closeSessionDrawer,
    mockPathname,
    mockState,
} = vi.hoisted(() => ({
    openLmcSettings: vi.fn(),
    openCollaborationSheet: vi.fn(),
    closeAccountMenu: vi.fn(),
    closeSessionDrawer: vi.fn(),
    mockPathname: { current: '/new' },
    mockState: {
        isDataReady: true,
        isTablet: true,
        drawerOpen: false,
        accountMenuAnchor: null as unknown,
        stage: 'none' as string,
        sessions: {} as Record<string, any>,
        listeners: new Set<() => void>(),
        setStage: vi.fn((next: string) => {
            mockState.stage = next;
            mockState.listeners.forEach((l) => l());
        }),
        notify: () => {
            mockState.listeners.forEach((l) => l());
        },
    },
}));

vi.mock('react-native', () => ({
    View: 'View',
    Platform: { OS: 'web' },
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('expo-router', () => ({
    usePathname: () => React.useSyncExternalStore(
        (cb) => { mockState.listeners.add(cb); return () => mockState.listeners.delete(cb); },
        () => mockPathname.current,
    ),
}));
vi.mock('react-native-reanimated', () => ({
    default: { View: 'AnimatedView' },
    Easing: { out: (fn: any) => fn, cubic: {} },
    useSharedValue: (v: any) => ({ value: v }),
    useAnimatedStyle: (fn: () => any) => fn(),
    withTiming: (v: any) => v,
}));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: {
        create: (fn: (theme: any) => any) => fn({
            dark: false,
            colors: { surface: '#fff', surfaceHigh: '#f3f4f6', divider: '#e5e7eb', text: '#111', textSecondary: '#666' },
        }),
    },
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: { surface: '#fff', surfaceHigh: '#f3f4f6', divider: '#e5e7eb', text: '#111', textSecondary: '#666' },
        },
    }),
}));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/hooks/useLayoutWindowDimensions', () => ({
    useLayoutWindowDimensions: () => ({ width: mockState.isTablet ? 1280 : 390, height: mockState.isTablet ? 800 : 844 }),
}));
vi.mock('@/utils/responsive', () => ({
    useIsTablet: () => React.useSyncExternalStore(
        (cb) => { mockState.listeners.add(cb); return () => mockState.listeners.delete(cb); },
        () => mockState.isTablet,
    ),
}));
vi.mock('@/sync/storage', () => ({
    useIsDataReady: () => mockState.isDataReady,
    useSession: (id: string) => {
        React.useSyncExternalStore(
            (cb) => { mockState.listeners.add(cb); return () => mockState.listeners.delete(cb); },
            () => mockState.sessions[id] ?? null,
        );
        return mockState.sessions[id] ?? null;
    },
    useSettingMutable: () => {
        const val = React.useSyncExternalStore(
            (cb) => { mockState.listeners.add(cb); return () => mockState.listeners.delete(cb); },
            () => mockState.stage,
        );
        return [val, mockState.setStage];
    },
}));
vi.mock('@/components/lmc/settings/LmcSettingsDialog', () => ({ openLmcSettings }));
vi.mock('@/components/lmc/CollaborationSheet', () => ({ openCollaborationSheet }));
vi.mock('@/components/lmc/AccountMenu', () => ({
    useAccountMenu: Object.assign(
        (selector: (s: { anchor: unknown; close: () => void }) => unknown) => {
            React.useSyncExternalStore(
                (cb) => { mockState.listeners.add(cb); return () => mockState.listeners.delete(cb); },
                () => mockState.accountMenuAnchor,
            );
            return selector({ anchor: mockState.accountMenuAnchor, close: closeAccountMenu });
        },
        { getState: () => ({ anchor: mockState.accountMenuAnchor, close: closeAccountMenu }) },
    ),
}));
vi.mock('@/components/lmc/sessionDrawerStore', () => ({
    useSessionDrawer: (selector: (s: { open: boolean }) => unknown) => {
        React.useSyncExternalStore(
            (cb) => { mockState.listeners.add(cb); return () => mockState.listeners.delete(cb); },
            () => mockState.drawerOpen,
        );
        return selector({ open: mockState.drawerOpen });
    },
    closeSessionDrawer,
}));
vi.mock('./onboardingPortal', () => ({
    renderOnboardingOverlayPortal: (children: React.ReactNode) => children,
}));
vi.mock('./lmcColors', () => ({
    lmcColors: () => ({ brand: '#0060F0', brandInk: '#0060F0', border: '#d1d5db', tertiary: '#6b7280' }),
}));
vi.mock('./elevation', () => ({
    lmcElevation: () => ({}),
    lmcSurfaceBorder: () => ({ borderWidth: 1, borderColor: '#e5e7eb' }),
}));
vi.mock('@/text', () => ({
    t: (key: string) => ({
        'lmc.onboarding.next': '下一步',
        'lmc.onboarding.done': '完成',
        'lmc.onboarding.skipAll': '全部跳过',
        'lmc.onboarding.sshTitle': '配置设备 SSH',
        'lmc.onboarding.sshBodyDesktop': '点左下角账号入口打开「设置」，配好局域网设备免密连接。',
        'lmc.onboarding.sshBodyMobile': '点左上角菜单打开侧栏，进入「设置 → 设备」配好局域网 SSH。',
        'lmc.onboarding.sshDrawerTitle': '打开账号菜单',
        'lmc.onboarding.sshDrawerBody': '点底部账号栏，选择「设置」继续。',
        'lmc.onboarding.sshMenuTitle': '进入「设置」',
        'lmc.onboarding.sshMenuBody': '点「设置」，接下来在「设备」里找到局域网免密 SSH。',
        'lmc.onboarding.sshDevicesTitle': '切换到「设备」',
        'lmc.onboarding.sshDevicesBody': '点这里的「设备」，找到局域网免密 SSH 配置入口。',
        'lmc.onboarding.sshLanTitle': '开启「局域网免密 SSH」',
        'lmc.onboarding.sshLanBody': '点这里一键配好局域网设备连接；完成后就可以开始第一个会话。',
        'lmc.onboarding.collabEntryTitle': '试试「协作」功能',
        'lmc.onboarding.collabEntryBodyDesktop': '右键左侧当前会话，选择「协作…」，即可多会话并行分工。',
        'lmc.onboarding.collabEntryBodyMobile': '点右上角「⋯ → 协作…」，即可多会话并行分工。',
        'lmc.onboarding.collabMenuTitle': '打开「协作…」',
        'lmc.onboarding.collabMenuBody': '点这里打开协作面板，把当前会话设为总控或执行单元。',
        'lmc.onboarding.collabHubTitle': '中枢会话',
        'lmc.onboarding.collabHubBody': '把当前会话设为「总控」即成中枢，负责拆解、派发与验收任务。',
        'lmc.onboarding.collabWorkerTitle': '执行会话',
        'lmc.onboarding.collabWorkerBody': '对中枢说「起一个执行单元」自动建，或在协作页绑定已有会话。',
    }[key] ?? key),
}));

import {
    computeAnchoredBubblePosition,
    consumePendingPostRegistrationOnboarding,
    DEFAULT_ONBOARDING_LIVE_UI,
    extractActiveSessionIdFromPathname,
    markPendingPostRegistrationOnboarding,
    nextOnboardingTourStage,
    resolveAutoTransitionStage,
    resolveOnboardingBubbleSpec,
    resolveVisibleTourStage,
} from './onboardingTour';
import { useOnboardingRuntime } from './onboardingTourRuntime';
import { OnboardingCoach } from './OnboardingCoach';

function resetRuntime() {
    useOnboardingRuntime.setState({
        settingsOpen: false,
        settingsSection: null,
        settingsSubpageKey: null,
        selectSettingsSection: null,
        sessionMenuOpen: false,
        closeSessionMenu: null,
        collabOpen: false,
        collabSegment: null,
    });
}

describe('onboardingTour pure state machine, moving specs & 4-way geometry', () => {
    beforeEach(() => {
        consumePendingPostRegistrationOnboarding();
    });

    it('never triggers for existing accounts (stage=none) unless registration armed it', () => {
        expect(resolveAutoTransitionStage({
            currentStage: 'none',
            activeSessionId: 's1',
            hasActiveSessionRecord: true,
            pendingFromRegistration: false,
        })).toBeNull();
        expect(resolveVisibleTourStage('none', 's1', true)).toBeNull();
    });

    it('follows real UI actions through SSH setup on PC Web vs Mobile Web', () => {
        // PC Web progression: bottom-left account -> AccountMenu Settings -> Devices tab -> LAN SSH row
        expect(resolveOnboardingBubbleSpec({
            stage: 'ssh',
            activeSessionId: null,
            hasActiveSessionRecord: false,
            liveUi: { ...DEFAULT_ONBOARDING_LIVE_UI, isDesktopWeb: true },
        })).toMatchObject({
            substep: 'ssh_open_entry',
            anchor: 'account-settings',
            preferred: 'above',
            phaseStep: 1,
            primaryAction: 'open_settings',
        });

        expect(resolveOnboardingBubbleSpec({
            stage: 'ssh',
            activeSessionId: null,
            hasActiveSessionRecord: false,
            liveUi: { ...DEFAULT_ONBOARDING_LIVE_UI, isDesktopWeb: true, accountMenuOpen: true },
        })).toMatchObject({
            substep: 'ssh_menu_settings',
            anchor: 'account-menu-settings',
            preferred: 'right',
            phaseStep: 1,
        });

        expect(resolveOnboardingBubbleSpec({
            stage: 'ssh',
            activeSessionId: null,
            hasActiveSessionRecord: false,
            liveUi: { ...DEFAULT_ONBOARDING_LIVE_UI, isDesktopWeb: true, settingsOpen: true, settingsSection: 'general' },
        })).toMatchObject({
            substep: 'ssh_devices_tab',
            anchor: 'settings-tab-devices',
            preferred: 'right',
            phaseStep: 2,
            primaryAction: 'select_devices',
        });

        expect(resolveOnboardingBubbleSpec({
            stage: 'ssh',
            activeSessionId: null,
            hasActiveSessionRecord: false,
            liveUi: { ...DEFAULT_ONBOARDING_LIVE_UI, isDesktopWeb: true, settingsOpen: true, settingsSection: 'devices' },
        })).toMatchObject({
            substep: 'ssh_lan_entry',
            anchor: 'settings-lan-ssh',
            preferred: 'above',
            phaseStep: 3,
            primaryAction: 'finish_ssh',
        });

        // Opening LAN SSH guide subpage auto-completes Phase 1 -> await_session
        expect(resolveAutoTransitionStage({
            currentStage: 'ssh',
            activeSessionId: null,
            hasActiveSessionRecord: false,
            pendingFromRegistration: false,
            liveUi: { settingsOpen: true, settingsSection: 'devices', settingsSubpageKey: 'lan-ssh-guide' },
        })).toBe('await_session');

        // Mobile Web progression: top-left drawer trigger -> drawer account -> AccountMenu Settings -> top Devices tab
        expect(resolveOnboardingBubbleSpec({
            stage: 'ssh',
            activeSessionId: null,
            hasActiveSessionRecord: false,
            liveUi: { ...DEFAULT_ONBOARDING_LIVE_UI, isDesktopWeb: false },
        })).toMatchObject({
            substep: 'ssh_open_entry',
            anchor: 'mobile-drawer-trigger',
            preferred: 'below',
            phaseStep: 1,
        });

        expect(resolveOnboardingBubbleSpec({
            stage: 'ssh',
            activeSessionId: null,
            hasActiveSessionRecord: false,
            liveUi: { ...DEFAULT_ONBOARDING_LIVE_UI, isDesktopWeb: false, drawerOpen: true },
        })).toMatchObject({
            substep: 'ssh_drawer_account',
            anchor: 'drawer-account-settings',
            preferred: 'above',
            phaseStep: 1,
        });

        expect(resolveOnboardingBubbleSpec({
            stage: 'ssh',
            activeSessionId: null,
            hasActiveSessionRecord: false,
            liveUi: { ...DEFAULT_ONBOARDING_LIVE_UI, isDesktopWeb: false, settingsOpen: true, settingsSection: 'general' },
        })).toMatchObject({
            substep: 'ssh_devices_tab',
            anchor: 'settings-tab-devices',
            preferred: 'below',
            phaseStep: 2,
        });
    });

    it('distinguishes PC Web (sidebar right-click) vs Mobile Web (top-right ellipsis) for Collaboration and follows Hub -> Worker', () => {
        markPendingPostRegistrationOnboarding();
        expect(consumePendingPostRegistrationOnboarding()).toBe(true);
        expect(consumePendingPostRegistrationOnboarding()).toBe(false);

        expect(extractActiveSessionIdFromPathname('/session/sess-1')).toBe('sess-1');
        expect(extractActiveSessionIdFromPathname('/session/sess-1/info')).toBeNull();

        // PC Web: anchors to left sidebar active session row (never top-right ⋯)
        expect(resolveOnboardingBubbleSpec({
            stage: 'collab_entry',
            activeSessionId: 'sess-1',
            hasActiveSessionRecord: true,
            liveUi: { ...DEFAULT_ONBOARDING_LIVE_UI, isDesktopWeb: true },
        })).toMatchObject({
            substep: 'collab_entry',
            anchor: 'active-session-row',
            preferred: 'right',
            phaseStep: 1,
        });

        // Mobile Web: anchors below top-right ⋯ button
        expect(resolveOnboardingBubbleSpec({
            stage: 'collab_entry',
            activeSessionId: 'sess-1',
            hasActiveSessionRecord: true,
            liveUi: { ...DEFAULT_ONBOARDING_LIVE_UI, isDesktopWeb: false },
        })).toMatchObject({
            substep: 'collab_entry',
            anchor: 'session-actions',
            preferred: 'below',
            phaseStep: 1,
        });

        // Right-click / ⋯ menu open moves bubble to "Collaboration…" item
        expect(resolveOnboardingBubbleSpec({
            stage: 'collab_entry',
            activeSessionId: 'sess-1',
            hasActiveSessionRecord: true,
            liveUi: { ...DEFAULT_ONBOARDING_LIVE_UI, isDesktopWeb: true, sessionMenuOpen: true },
        })).toMatchObject({
            substep: 'collab_menu_item',
            anchor: 'session-action-collab',
            preferred: 'right',
        });

        // Opening CollaborationSheet auto-advances collab_entry -> collab_hub
        expect(resolveAutoTransitionStage({
            currentStage: 'collab_entry',
            activeSessionId: 'sess-1',
            hasActiveSessionRecord: true,
            pendingFromRegistration: false,
            liveUi: { collabOpen: true, collabSegment: 'plain' },
        })).toBe('collab_hub');

        // Selecting Hub inside CollaborationSheet auto-advances collab_hub -> collab_worker
        expect(resolveAutoTransitionStage({
            currentStage: 'collab_hub',
            activeSessionId: 'sess-1',
            hasActiveSessionRecord: true,
            pendingFromRegistration: false,
            liveUi: { collabOpen: true, collabSegment: 'hub' },
        })).toBe('collab_worker');

        // In Hub view, worker step points directly at "+ Add worker"; otherwise at the "Worker" segment tab
        expect(resolveOnboardingBubbleSpec({
            stage: 'collab_worker',
            activeSessionId: 'sess-1',
            hasActiveSessionRecord: true,
            liveUi: { ...DEFAULT_ONBOARDING_LIVE_UI, collabOpen: true, collabSegment: 'hub' },
        })).toMatchObject({
            anchor: 'collab-add-worker',
            preferred: 'below',
            phaseStep: 3,
            isLastOfTour: true,
        });

        expect(resolveOnboardingBubbleSpec({
            stage: 'collab_worker',
            activeSessionId: 'sess-1',
            hasActiveSessionRecord: true,
            liveUi: { ...DEFAULT_ONBOARDING_LIVE_UI, collabOpen: true, collabSegment: 'plain' },
        })).toMatchObject({
            anchor: 'collab-role-worker',
            preferred: 'above',
            phaseStep: 3,
            isLastOfTour: true,
        });

        // Done permanently suppresses all triggers
        expect(nextOnboardingTourStage('collab_worker')).toBe('done');
        expect(resolveAutoTransitionStage({
            currentStage: 'done',
            activeSessionId: 'sess-2',
            hasActiveSessionRecord: true,
            pendingFromRegistration: true,
        })).toBeNull();
    });

    it('computes viewport-clamped anchored bubble placement in all 4 directions plus fallback', () => {
        const above = computeAnchoredBubblePosition({
            anchor: { left: 12, top: 730, width: 260, height: 54 },
            preferred: 'above',
            bubbleWidth: 320,
            viewportWidth: 1280,
            viewportHeight: 800,
        });
        expect(above.arrowDirection).toBe('down');
        expect(above.left).toBe(12);
        expect(above.bottom).toBe(82);

        const below = computeAnchoredBubblePosition({
            anchor: { left: 1220, top: 8, width: 44, height: 44 },
            preferred: 'below',
            bubbleWidth: 320,
            viewportWidth: 1280,
            viewportHeight: 800,
        });
        expect(below.arrowDirection).toBe('up');
        expect(below.left).toBe(948);
        expect(below.top).toBe(64);
        expect(below.arrowLeft).toBeGreaterThanOrEqual(22);

        const right = computeAnchoredBubblePosition({
            anchor: { left: 16, top: 240, width: 240, height: 44 },
            preferred: 'right',
            bubbleWidth: 320,
            bubbleHeight: 140,
            viewportWidth: 1280,
            viewportHeight: 800,
        });
        expect(right.arrowDirection).toBe('left');
        expect(right.left).toBe(268);
        expect(right.arrowTop).toBeGreaterThanOrEqual(20);

        const left = computeAnchoredBubblePosition({
            anchor: { left: 900, top: 240, width: 200, height: 44 },
            preferred: 'left',
            bubbleWidth: 320,
            bubbleHeight: 140,
            viewportWidth: 1280,
            viewportHeight: 800,
        });
        expect(left.arrowDirection).toBe('right');
        expect(left.left).toBe(568);

        const fallback = computeAnchoredBubblePosition({
            anchor: null,
            preferred: 'above',
            bubbleWidth: 320,
            viewportWidth: 390,
            viewportHeight: 844,
        });
        expect(fallback.arrowDirection).toBe('none');
        expect(fallback.bottom).toBe(24);
    });
});

describe('OnboardingCoach component moving-bubble interactions', () => {
    let tree: ReturnType<typeof create> | undefined;

    beforeEach(() => {
        vi.clearAllMocks();
        resetRuntime();
        consumePendingPostRegistrationOnboarding();
        mockPathname.current = '/new';
        mockState.isDataReady = true;
        mockState.isTablet = true;
        mockState.drawerOpen = false;
        mockState.accountMenuAnchor = null;
        mockState.stage = 'none';
        mockState.sessions = {};
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    });

    afterEach(async () => {
        if (tree) await act(async () => tree!.unmount());
        tree = undefined;
        resetRuntime();
        vi.unstubAllGlobals();
    });

    it('walks through Phase 1 (Settings -> Devices -> LAN SSH) and Phase 2 (Collab PC/Mobile -> Hub -> Worker -> Done)', async () => {
        const selectSection = vi.fn();
        markPendingPostRegistrationOnboarding();
        await act(async () => {
            tree = create(React.createElement(OnboardingCoach));
        });
        expect(mockState.setStage).toHaveBeenCalledWith('ssh');

        // Phase 1 Step 1/3: ssh_open_entry -> click Next opens Settings ('general')
        expect(tree!.root.findByProps({ testID: 'onboarding-tour-substep-ssh_open_entry' })).toBeDefined();
        await act(async () => {
            tree!.root.findByProps({ testID: 'onboarding-tour-next' }).props.onPress();
        });
        expect(openLmcSettings).toHaveBeenCalledWith('general');

        // Simulate Settings opening on General tab -> bubble moves to ssh_devices_tab (2/3)
        await act(async () => {
            useOnboardingRuntime.getState().setSettingsState({
                open: true,
                section: 'general',
                subpageKey: null,
                selectSection,
            });
        });
        expect(tree!.root.findByProps({ testID: 'onboarding-tour-substep-ssh_devices_tab' })).toBeDefined();

        // Click Next -> calls selectSettingsSection('devices')
        await act(async () => {
            tree!.root.findByProps({ testID: 'onboarding-tour-next' }).props.onPress();
        });
        expect(selectSection).toHaveBeenCalledWith('devices');

        // Simulate Devices tab active -> bubble moves to ssh_lan_entry (3/3)
        await act(async () => {
            useOnboardingRuntime.getState().setSettingsState({
                open: true,
                section: 'devices',
                subpageKey: null,
                selectSection,
            });
        });
        expect(tree!.root.findByProps({ testID: 'onboarding-tour-substep-ssh_lan_entry' })).toBeDefined();

        // Click Next -> finishes Phase 1 into silent await_session
        await act(async () => {
            tree!.root.findByProps({ testID: 'onboarding-tour-next' }).props.onPress();
        });
        expect(mockState.stage).toBe('await_session');

        // Close Settings & enter first session -> automatically activates collab_entry on PC Web
        await act(async () => {
            useOnboardingRuntime.getState().setSettingsState({ open: false });
            mockPathname.current = '/session/s-first';
            mockState.sessions = { 's-first': { id: 's-first' } };
            mockState.notify();
        });
        expect(mockState.stage).toBe('collab_entry');
        const pcText = JSON.stringify(tree!.toJSON());
        expect(pcText).toContain('右键左侧当前会话');
        expect(pcText).not.toContain('点右上角「⋯');

        // Switch to Mobile viewport -> copy updates to top-right ⋯ entry
        await act(async () => {
            mockState.isTablet = false;
            mockState.notify();
        });
        const mobileText = JSON.stringify(tree!.toJSON());
        expect(mobileText).toContain('点右上角「⋯ → 协作…」');

        // Click Next -> opens CollaborationSheet & advances to collab_hub (2/3)
        await act(async () => {
            tree!.root.findByProps({ testID: 'onboarding-tour-next' }).props.onPress();
        });
        expect(openCollaborationSheet).toHaveBeenCalledWith('s-first');
        expect(mockState.stage).toBe('collab_hub');
        expect(tree!.root.findByProps({ testID: 'onboarding-tour-substep-collab_hub' })).toBeDefined();

        // Click Next -> advances to collab_worker (3/3)
        await act(async () => {
            tree!.root.findByProps({ testID: 'onboarding-tour-next' }).props.onPress();
        });
        expect(mockState.stage).toBe('collab_worker');
        expect(tree!.root.findByProps({ testID: 'onboarding-tour-substep-collab_worker' })).toBeDefined();

        // Click Done -> permanently finishes tour
        await act(async () => {
            tree!.root.findByProps({ testID: 'onboarding-tour-next' }).props.onPress();
        });
        expect(mockState.stage).toBe('done');
    });

    it('lets the user click Skip All at any step to permanently dismiss the tour', async () => {
        mockState.stage = 'ssh';
        await act(async () => {
            tree = create(React.createElement(OnboardingCoach));
        });
        await act(async () => {
            tree!.root.findByProps({ testID: 'onboarding-tour-skip-all' }).props.onPress();
        });
        expect(mockState.stage).toBe('done');
    });
});
