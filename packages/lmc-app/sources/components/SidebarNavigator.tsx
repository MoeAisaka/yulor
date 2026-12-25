import { useLayoutWindowDimensions } from '@/hooks/useLayoutWindowDimensions';
import { installSidebarMotion, runSidebarTransition } from '@/utils/sidebarMotion';
import { useAuth } from '@/auth/AuthContext';
import * as React from 'react';
import { Drawer } from 'expo-router/drawer';
import { useIsTablet, useHeaderHeight } from '@/utils/responsive';
import { SidebarView } from './SidebarView';
import { View, Platform } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { useSetting, useSettingMutable } from '@/sync/storage';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useGlobalSearchParams, usePathname, useRouter } from 'expo-router';
import { YulorIcon } from './lmc/YulorIcon';
import { DESKTOP_HEADER_HEIGHT, resolveWebTopSafeAreaInset } from './navigation/headerMetrics';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { t } from '@/text';
import { isTauri } from '@/utils/isTauri';
import { useOverlayNav } from '@/-session/sessionOverlayNav';
import { DEFAULT_APP_ZOOM } from '@/hooks/useTauriZoom';
import { canRouteForward, canUseRouteBack, getNavigatorCanGoBack } from '@/navigation/browserNavigation';
import { useBrowserNavigationStore } from '@/navigation/browserNavigationStore';
import { FloatingSessionDrawer } from './lmc/FloatingSessionDrawer';
import { SidebarStageManager } from './lmc/SidebarStageManager';
import { AccountMenuLayer } from './lmc/AccountMenu';
import { ToastLayer } from './lmc/Toast';
import { HoverTooltipLayer } from './lmc/HoverTooltip';
import { resolveDesktopSidebarWidth } from './lmc/sidebarMetrics';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { isBriefingsPath } from '@/utils/lmc/briefingsViewModel';
import { isStandaloneFilePreviewParams } from '@/utils/lmc/sessionFileUrl';

const TAURI_HEADER_CONTROL_LEFT = Math.ceil(92 / DEFAULT_APP_ZOOM);

const DesktopSidebarSlot = React.memo(({ width }: { width: number }) => {
    const zen = useSetting('zenMode');
    const zenMode = isBriefingsPath(usePathname()) || zen;
    return (
        <View
            style={{ flex: 1, width }}
            aria-hidden={zenMode}
            pointerEvents={zenMode ? 'none' : 'auto'}
            {...(Platform.OS === 'web'
                ? ({ dataSet: { lmcSidebarPanel: zenMode ? 'collapsed' : 'open' } } as any)
                : {})}
        >
            <SidebarView />
        </View>
    );
});

export const SidebarNavigator = React.memo(() => {
    const auth = useAuth();
    const { theme } = useUnistyles();
    React.useEffect(installSidebarMotion, []);
    const pathname = usePathname();
    const globalSearchParams = useGlobalSearchParams();
    const isStandalonePreview = Platform.OS === 'web' && isStandaloneFilePreviewParams(
        pathname,
        globalSearchParams as Record<string, unknown>,
        typeof window !== 'undefined' ? window.location.search : undefined,
    );
    const isTablet = useIsTablet();
    const zenMode = useSetting('zenMode');
    const currentAccount = useCurrentLmcAccount();
    // An account awaiting admin approval sees only the waiting screen: no sidebar, drawer or account menu.
    const pendingApproval = auth.isAuthenticated && currentAccount.loaded && currentAccount.approvalPending;
    const workspaceReady = auth.isAuthenticated && !pendingApproval;
    const isDesktopLayout = workspaceReady && isTablet && !isStandalonePreview;
    // The executive lounge uses the whole window, whatever the sidebar was set to.
    const inLounge = isBriefingsPath(pathname);
    const showSidebar = isDesktopLayout && !zenMode && !inLounge;
    const { width: windowWidth } = useLayoutWindowDimensions();
    const safeArea = useSafeAreaInsets();

    // Calculate target drawer width
    const fullDrawerWidth = Platform.OS === 'web'
        ? resolveDesktopSidebarWidth(windowWidth, theme.personalization.sidebarWidth)
        : 360;
    // Collapsed keeps a rail of icons rather than nothing, so new session,
    // the list and the account stay one click away. Zen mode still hides all.
    const drawerWidth = showSidebar ? fullDrawerWidth : 0;


    const drawerNavigationOptions = React.useMemo(() => {
        if (!isDesktopLayout) {
            // Non-tablet: use front drawer, hidden
            return {
                lazy: false,
                headerShown: false,
                drawerType: 'front' as const,
                swipeEnabled: false,
                drawerStyle: {
                    width: 0,
                    display: 'none' as const,
                },
            };
        }

        // Desktop Web keeps the drawer at its full width and slides it off-screen
        // via negative marginLeft inside the same flex row as the main pane, so
        // the sidebar edge and chat content move in 1:1 lockstep with zero squishing
        // and zero View Transitions cross-fade lag.
        const webLockstepDrawerStyle = Platform.OS === 'web'
            ? {
                width: fullDrawerWidth,
                flexShrink: 0,
                marginLeft: showSidebar ? 0 : -fullDrawerWidth,
                opacity: showSidebar ? 1 : 0,
                pointerEvents: (showSidebar ? 'auto' : 'none') as 'auto' | 'none',
                transitionProperty: 'margin-left, opacity',
                transitionDuration: 'var(--lmc-motion-duration, 220ms)',
                transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
                willChange: 'margin-left, opacity',
            }
            : {
                width: drawerWidth,
            };

        return {
            lazy: false,
            headerShown: false,
            drawerType: 'permanent' as const,
            drawerStyle: {
                backgroundColor: theme.colors.surface,
                borderRightWidth: 0,
                overflow: 'hidden' as const,
                ...webLockstepDrawerStyle,
            } as any,
            swipeEnabled: false,
            drawerActiveTintColor: 'transparent',
            drawerInactiveTintColor: 'transparent',
            drawerItemStyle: { display: 'none' as const },
            drawerLabelStyle: { display: 'none' as const },
        };
    }, [isDesktopLayout, fullDrawerWidth, drawerWidth, showSidebar, theme.colors.surface]);

    const drawerContent = React.useCallback(
        () => <DesktopSidebarSlot width={fullDrawerWidth} />,
        [fullDrawerWidth]
    );

    return (
        <View
            style={{ flex: 1, overflow: Platform.OS === 'web' ? 'hidden' : undefined }}
            {...(Platform.OS === 'web' ? ({ dataSet: { lmcSidebarShell: 'true' } } as any) : {})}
        >
            <Drawer
                screenOptions={drawerNavigationOptions}
                drawerContent={isDesktopLayout ? drawerContent : undefined}
            />
            {/* Persistent header overlay — always visible on desktop, same position regardless of zen mode */}
            {!inLounge && (
                <>
                    {isDesktopLayout && !showSidebar && <PersistentHeader />}
                    {isDesktopLayout && !showSidebar && <SidebarStageManager topInset={resolveWebTopSafeAreaInset(safeArea.top) + DESKTOP_HEADER_HEIGHT} />}
                </>
            )}
            {/* Phone, and the lounge at any size: the session list is a floating card over whatever screen is open. */}
            {workspaceReady && (!isDesktopLayout || inLounge) && !isStandalonePreview && <FloatingSessionDrawer />}
            {workspaceReady && !isStandalonePreview && (isDesktopLayout || Platform.OS === 'web') && <AccountMenuLayer />}
            <HoverTooltipLayer />
            <ToastLayer />
        </View>
    );
});

// Persistent top-left header shown on desktop whenever the left sidebar is collapsed,
// pairing with SidebarView's collapse button so sidebar toggle stays always reachable.
const PersistentHeader = React.memo(() => {
    const { theme } = useUnistyles();
    const safeArea = useSafeAreaInsets();
    const headerHeight = useHeaderHeight();
    const router = useRouter();
    const [zenMode, setZenMode] = useSettingMutable('zenMode');
    const inTauri = isTauri();
    const isMacTauri = inTauri && typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);

    const routeHistory = useBrowserNavigationStore((s) => s.routeHistory);
    const canGoForward = useBrowserNavigationStore((s) => s.routeHistory ? canRouteForward(s.routeHistory) : false);
    const overlayCanBack = useOverlayNav((s) => s.canBack);
    const overlayCanForward = useOverlayNav((s) => s.canForward);
    const canGoBack = routeHistory
        ? canUseRouteBack(routeHistory, getNavigatorCanGoBack(router))
        : false;

    const handleExpandSidebar = React.useCallback(() => {
        runSidebarTransition(() => setZenMode(false));
    }, [setZenMode]);

    const handleBack = React.useCallback(() => {
        // Intra-session overlay (file diff / file view) consumes back first,
        // so the chat → diff → file flow can be unwound without a close X.
        if (useOverlayNav.getState().back()) return;
        const nav = useBrowserNavigationStore.getState();
        if (!nav.routeHistory || !canUseRouteBack(nav.routeHistory, getNavigatorCanGoBack(router))) return;
        nav.markRouteBack();
        router.back();
    }, [router]);

    const handleForward = React.useCallback(() => {
        if (useOverlayNav.getState().forward()) return;
        if (Platform.OS === 'web' && typeof window !== 'undefined') {
            const nav = useBrowserNavigationStore.getState();
            if (!nav.routeHistory || !canRouteForward(nav.routeHistory)) return;
            nav.markRouteForward();
            window.history.forward();
        }
    }, []);

    const canGoBackEffective = canGoBack || overlayCanBack;
    const canGoForwardEffective = canGoForward || overlayCanForward;
    const effectiveHeaderHeight = Platform.OS === 'web' ? DESKTOP_HEADER_HEIGHT : headerHeight;
    const effectiveTopInset = Platform.OS === 'web' ? resolveWebTopSafeAreaInset(safeArea.top) : safeArea.top;

    return (
        <View
            style={{
                position: Platform.OS === 'web' ? 'fixed' as any : 'absolute',
                top: Platform.OS === 'web' ? 'var(--lmc-session-header-offset, 0px)' as any : 0,
                left: 0,
                right: 0,
                paddingTop: effectiveTopInset,
                paddingLeft: isMacTauri ? TAURI_HEADER_CONTROL_LEFT : 16,
                paddingRight: 16,
                height: effectiveTopInset + effectiveHeaderHeight,
                flexDirection: 'row',
                alignItems: 'center',
                zIndex: 1100,
            }}
            pointerEvents="box-none"
            {...(inTauri ? { dataSet: { tauriDragRegion: 'true' } } : {})}
        >
            {/* Sidebar expand / Back / Forward buttons */}
            <View
                style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
                pointerEvents="auto"
                {...(Platform.OS === 'web'
                    ? ({
                        dataSet: {
                            lmcSidebarToggle: 'true',
                            ...(inTauri ? { tauriDragRegion: 'false' } : {}),
                        },
                    } as any)
                    : (inTauri ? { dataSet: { tauriDragRegion: 'false' } } : {}))}
            >
                <Pressable
                    testID="sidebar-toggle-button"
                    onPress={handleExpandSidebar}
                    hitSlop={10}
                    style={({ pressed }) => ({
                        borderRadius: 9,
                        width: 34,
                        height: 34,
                        alignItems: 'center',
                        justifyContent: 'center',
                        opacity: pressed ? 0.6 : 1,
                    })}
                    accessibilityRole="button"
                    accessibilityLabel={t('lmc.common.expandList')}
                    accessibilityState={{ expanded: !zenMode }}
                    tooltip={t('lmc.common.expandList')}
                >
                    <YulorIcon name="panel-left" size={19} color={theme.colors.header.tint} strokeWidth={1.75} />
                </Pressable>
                {/* Detail screens (message, files, info) have no back button of their own on desktop; this one is always available. */}
                <Pressable
                    onPress={handleBack}
                    disabled={!canGoBackEffective}
                    hitSlop={10}
                    accessibilityRole="button"
                    accessibilityLabel={t('common.back')}
                    tooltip={t('common.back')}
                    style={{ borderRadius: 8, width: 30, height: 30, alignItems: 'center', justifyContent: 'center', opacity: canGoBackEffective ? 1 : 0.3 }}
                >
                    <Ionicons name="chevron-back" size={20} color={theme.colors.header.tint} />
                </Pressable>
                {Platform.OS === 'web' && (
                    <Pressable
                        onPress={handleForward}
                        disabled={!canGoForwardEffective}
                        hitSlop={10}
                        style={{ borderRadius: 8, width: 30, height: 30, alignItems: 'center', justifyContent: 'center', opacity: canGoForwardEffective ? 1 : 0.3 }}
                    >
                        <Ionicons name="chevron-forward" size={20} color={theme.colors.header.tint} />
                    </Pressable>
                )}
            </View>
        </View>
    );
});
