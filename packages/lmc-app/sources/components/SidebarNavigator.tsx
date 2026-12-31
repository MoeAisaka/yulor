import { useLayoutWindowDimensions } from '@/hooks/useLayoutWindowDimensions';
import { installSidebarMotion } from '@/utils/sidebarMotion';
import { useAuth } from '@/auth/AuthContext';
import * as React from 'react';
import { Drawer } from 'expo-router/drawer';
import { useIsTablet, useHeaderHeight } from '@/utils/responsive';
import { SidebarView } from './SidebarView';
import { View, Platform } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useGlobalSearchParams, usePathname, useRouter } from 'expo-router';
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
import { DesktopNavRail, RAIL_LOGO_OFFSET } from './lmc/DesktopNavRail';
import { DesktopBrandLogo } from './lmc/DesktopBrandLogo';
import { DESKTOP_LOGO_TOP, DESKTOP_NAV_RAIL_WIDTH, useDesktopShell, useDesktopShellCanvas, useInert, useSidebarCollapse } from './lmc/desktopShell';
import { AccountMenuLayer } from './lmc/AccountMenu';
import { ToastLayer } from './lmc/Toast';
import { HoverTooltipLayer } from './lmc/HoverTooltip';
import { resolveDesktopSidebarWidth } from './lmc/sidebarMetrics';
import { MainShellSkinProvider } from './lmc/MainShellSkin';
import { useMainShellSkin, useShellSkinVars } from './lmc/shellSkinContext';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { isBriefingsPath } from '@/utils/lmc/briefingsViewModel';
import { shouldShowDesktopHistoryNav } from '@/utils/lmc/desktopHistoryNav';
import { isStandaloneFilePreviewParams } from '@/utils/lmc/sessionFileUrl';

const TAURI_HEADER_CONTROL_LEFT = Math.ceil(92 / DEFAULT_APP_ZOOM);

/** The Mac shell draws its window buttons over the page's top-left corner. */
const isMacTauriShell = () => isTauri() && typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);

const MOTION = 'var(--lmc-motion-duration, 220ms)';
const MOTION_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

/**
 * The drawer slides, its content does not: `left` gives back exactly what the drawer's margin takes, on
 * the same clock and both in layout, so the sidebar stands still while the drawer's edge passes over it
 * and nothing is dragged behind the logo. It is gone before the rail's icons come (`sidebarMotion.web.ts`),
 * then hidden, so Tab goes to the rail and not through an invisible list.
 */
const DesktopSidebarSlot = React.memo(({ width }: { width: number }) => {
    const { collapsed } = useSidebarCollapse();
    const ref = React.useRef<View>(null);
    useInert(ref, collapsed);
    useShellSkinVars(ref, 'sidebar');
    return (
        <View
            ref={ref}
            style={[{ flex: 1, width }, Platform.OS === 'web' ? ({
                left: collapsed ? width - DESKTOP_NAV_RAIL_WIDTH : 0,
                opacity: collapsed ? 0 : 1,
                visibility: collapsed ? 'hidden' : 'visible',
                transitionProperty: 'left, opacity, visibility',
                transitionDuration: `${MOTION}, calc(${MOTION} * ${collapsed ? 0.45 : 0.75}), 0ms`,
                transitionDelay: `0ms, calc(${MOTION} * ${collapsed ? 0 : 0.2}), ${collapsed ? MOTION : '0ms'}`,
                transitionTimingFunction: `${MOTION_EASE}, ease, linear`,
            } as object) : null]}
            aria-hidden={collapsed}
            pointerEvents={collapsed ? 'none' : 'auto'}
            {...(Platform.OS === 'web'
                ? ({ dataSet: { lmcSidebarPanel: collapsed ? 'collapsed' : 'open' } } as any)
                : {})}
        >
            <SidebarView />
        </View>
    );
});

/** The skin's provider stands here, inside the dialogs' host: what a dialog shows is never under it. */
export const SidebarNavigator = React.memo(() => <MainShellSkinProvider><SidebarShell /></MainShellSkinProvider>);

const SidebarShell = React.memo(() => {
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
    const { collapsed, standalone } = useSidebarCollapse();
    const inLounge = isBriefingsPath(pathname);
    const pageCanvas = useDesktopShellCanvas();
    const canvas = useMainShellSkin()?.tokens.sidebarBg ?? pageCanvas;
    const currentAccount = useCurrentLmcAccount();
    // An account awaiting admin approval sees only the waiting screen: no sidebar, drawer or account menu.
    const pendingApproval = auth.isAuthenticated && currentAccount.loaded && currentAccount.approvalPending;
    const workspaceReady = auth.isAuthenticated && !pendingApproval;
    const isDesktopLayout = workspaceReady && isTablet && !isStandalonePreview;
    const showSidebar = isDesktopLayout && !collapsed;
    // Standalone pages open on the rail every time, so what was opened there ends with the visit.
    React.useEffect(() => { if (!standalone) useDesktopShell.getState().setStandaloneExpanded(false); }, [standalone]);
    const { width: windowWidth } = useLayoutWindowDimensions();
    const safeArea = useSafeAreaInsets();

    // Calculate target drawer width
    const fullDrawerWidth = Platform.OS === 'web'
        ? resolveDesktopSidebarWidth(windowWidth, theme.personalization.sidebarWidth)
        : 360;
    // Collapsed keeps a rail of icons rather than nothing, so new session,
    // search and the account stay one click away.
    const drawerWidth = showSidebar ? fullDrawerWidth : DESKTOP_NAV_RAIL_WIDTH;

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
        // (all but the rail's width) via negative marginLeft inside the same flex row as the main pane, so
        // the sidebar edge and chat content move in 1:1 lockstep with zero squishing
        // and zero View Transitions cross-fade lag.
        const webLockstepDrawerStyle = Platform.OS === 'web'
            ? {
                width: fullDrawerWidth,
                flexShrink: 0,
                marginLeft: showSidebar ? 0 : DESKTOP_NAV_RAIL_WIDTH - fullDrawerWidth,
                pointerEvents: (showSidebar ? 'auto' : 'none') as 'auto' | 'none',
                // The ground dissolves from one room's to the next one's.
                transitionProperty: 'margin-left, background-color',
                transitionDuration: MOTION,
                transitionTimingFunction: `${MOTION_EASE}, ease`,
                willChange: 'margin-left',
            }
            : {
                width: drawerWidth,
            };

        return {
            lazy: false,
            headerShown: false,
            drawerType: 'permanent' as const,
            drawerStyle: {
                // The page's own ground, and no line: sidebar, rail and page are one surface. The zero overrides the drawer's default border.
                backgroundColor: canvas,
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
    }, [isDesktopLayout, fullDrawerWidth, drawerWidth, showSidebar, canvas]);

    const webTopInset = Platform.OS === 'web' ? resolveWebTopSafeAreaInset(safeArea.top) : safeArea.top;
    const railTopInset = webTopInset + (isMacTauriShell() ? DESKTOP_HEADER_HEIGHT : DESKTOP_LOGO_TOP - RAIL_LOGO_OFFSET);

    const drawerContent = React.useCallback(
        () => <DesktopSidebarSlot width={fullDrawerWidth} />,
        [fullDrawerWidth]
    );

    return (
        <View
            style={{ flex: 1, overflow: Platform.OS === 'web' ? 'hidden' : undefined }}
            {...(Platform.OS === 'web' ? ({ dataSet: { lmcSidebarShell: 'true' } } as any) : {})}
        >
            {/* First in the page, so Tab starts on it as it would on the open sidebar. */}
            {isDesktopLayout && (
                <DesktopNavRail
                    visible={!showSidebar}
                    topInset={railTopInset}
                    bottomInset={safeArea.bottom}
                />
            )}
            {isDesktopLayout && Platform.OS === 'web' && (
                <DesktopBrandLogo collapsed={!showSidebar} top={showSidebar ? webTopInset + DESKTOP_LOGO_TOP : railTopInset + RAIL_LOGO_OFFSET} />
            )}
            <Drawer
                screenOptions={drawerNavigationOptions}
                drawerContent={isDesktopLayout ? drawerContent : undefined}
            />
            {/* Back and Forward, shown only in Tauri, overlay stacks, or deep detail routes. */}
            {isDesktopLayout && !showSidebar && !inLounge && <PersistentHeader pathname={pathname} />}
            {/* Phone: the session list is a floating card over whatever screen is open. */}
            {workspaceReady && !isDesktopLayout && !isStandalonePreview && <FloatingSessionDrawer />}
            {workspaceReady && !isStandalonePreview && (isDesktopLayout || Platform.OS === 'web') && <AccountMenuLayer />}
            <HoverTooltipLayer />
            <ToastLayer />
        </View>
    );
});

// Back and Forward at the top left of the page while the sidebar is collapsed;
// hidden on regular Web main workspaces where the permanent left rail and browser
// chrome already handle navigation cleanly.
const PersistentHeader = React.memo(({ pathname }: { pathname: string }) => {
    const { theme } = useUnistyles();
    const safeArea = useSafeAreaInsets();
    const headerHeight = useHeaderHeight();
    const router = useRouter();
    const inTauri = isTauri();
    const isMacTauri = isMacTauriShell();

    const routeHistory = useBrowserNavigationStore((s) => s.routeHistory);
    const canGoForward = useBrowserNavigationStore((s) => s.routeHistory ? canRouteForward(s.routeHistory) : false);
    const overlayCanBack = useOverlayNav((s) => s.canBack);
    const overlayCanForward = useOverlayNav((s) => s.canForward);
    const canGoBack = routeHistory
        ? canUseRouteBack(routeHistory, getNavigatorCanGoBack(router))
        : false;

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

    if (!shouldShowDesktopHistoryNav({ inTauri, pathname, overlayCanBack, overlayCanForward })) {
        return null;
    }

    const canGoBackEffective = canGoBack || overlayCanBack;
    const canGoForwardEffective = canGoForward || overlayCanForward;
    const effectiveHeaderHeight = Platform.OS === 'web' ? DESKTOP_HEADER_HEIGHT : headerHeight;
    const effectiveTopInset = Platform.OS === 'web' ? resolveWebTopSafeAreaInset(safeArea.top) : safeArea.top;

    return (
        <View
            style={{
                position: Platform.OS === 'web' ? 'fixed' as any : 'absolute',
                top: Platform.OS === 'web' ? 'var(--lmc-session-header-offset, 0px)' as any : 0,
                left: DESKTOP_NAV_RAIL_WIDTH,
                right: 0,
                paddingTop: effectiveTopInset,
                paddingLeft: isMacTauri ? Math.max(8, TAURI_HEADER_CONTROL_LEFT - DESKTOP_NAV_RAIL_WIDTH) : 8,
                paddingRight: 16,
                height: effectiveTopInset + effectiveHeaderHeight,
                flexDirection: 'row',
                alignItems: 'center',
                zIndex: 1100,
            }}
            pointerEvents="box-none"
            {...(inTauri ? { dataSet: { tauriDragRegion: 'true' } } : {})}
        >
            {/* Back / Forward buttons */}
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
