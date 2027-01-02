import { useLayoutWindowDimensions } from '@/hooks/useLayoutWindowDimensions';
import { installSidebarMotion, playSidebarShift } from '@/utils/sidebarMotion';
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
import { DESKTOP_LOGO_TOP, DESKTOP_NAV_RAIL_WIDTH, DESKTOP_RAIL_CARD_WIDTH, DESKTOP_SIDEBAR_INSET, desktopShellTop, isMacTauriShell, useDesktopShell, useDesktopShellCanvas, useInert, useSidebarCollapse } from './lmc/desktopShell';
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

/**
 * The open sidebar. It lies over the page at its full width and never changes size: collapsing fades
 * what is on the card and slides the card itself into the rail's (`sidebarMotion.web.ts`), then hides
 * it all, so Tab goes to the rail and not through an invisible list.
 */
const DesktopSidebarSlot = React.memo(({ width }: { width: number }) => {
    const { collapsed } = useSidebarCollapse();
    const ref = React.useRef<View>(null);
    useInert(ref, collapsed);
    useShellSkinVars(ref, 'sidebar');
    return (
        <View
            ref={ref}
            style={[{ flex: 1, width }, Platform.OS === 'web' ? ({ '--lmc-rail-card-width': `${DESKTOP_RAIL_CARD_WIDTH}px` } as object) : null]}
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
    const canvas = useMainShellSkin()?.tokens.canvasBg ?? pageCanvas;
    const currentAccount = useCurrentLmcAccount();
    // An account awaiting admin approval sees only the waiting screen: no sidebar, drawer or account menu.
    const pendingApproval = auth.isAuthenticated && currentAccount.loaded && currentAccount.approvalPending;
    const workspaceReady = auth.isAuthenticated && !pendingApproval;
    const isDesktopLayout = workspaceReady && isTablet && !isStandalonePreview;
    const showSidebar = isDesktopLayout && !collapsed;
    // Standalone pages open on the rail every time, so what was opened there ends with the visit.
    React.useEffect(() => { if (!standalone) useDesktopShell.getState().setStandaloneExpanded(false); }, [standalone]);
    // The page has its final layout by now; what stood in it glides over from where it was.
    React.useLayoutEffect(() => { playSidebarShift(); }, [showSidebar]);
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

        // On the web the drawer only holds the sidebar's place in the row. It takes its new width in one
        // step, so the page is laid out once; what is seen moving are layers (`sidebarMotion.web.ts`).
        // The card keeps its full width inside and may reach past the drawer while it narrows.
        const platformDrawerStyle = Platform.OS === 'web'
            ? { width: drawerWidth, flexShrink: 0, overflow: 'visible', backgroundColor: 'transparent', pointerEvents: (showSidebar ? 'auto' : 'none') as 'auto' | 'none' }
            : { width: drawerWidth, overflow: 'hidden', backgroundColor: canvas };

        return {
            lazy: false,
            headerShown: false,
            drawerType: 'permanent' as const,
            drawerStyle: {
                // No line: the card floats on the page's own ground. The zero overrides the drawer's default border.
                borderRightWidth: 0,
                ...platformDrawerStyle,
            } as any,
            swipeEnabled: false,
            drawerActiveTintColor: 'transparent',
            drawerInactiveTintColor: 'transparent',
            drawerItemStyle: { display: 'none' as const },
            drawerLabelStyle: { display: 'none' as const },
        };
    }, [isDesktopLayout, drawerWidth, showSidebar, canvas]);

    const shellTop = desktopShellTop(safeArea.top);

    const drawerContent = React.useCallback(
        () => <DesktopSidebarSlot width={fullDrawerWidth} />,
        [fullDrawerWidth]
    );

    return (
        <View
            style={{ flex: 1, overflow: Platform.OS === 'web' ? 'hidden' : undefined }}
            {...(Platform.OS === 'web' ? ({ dataSet: { lmcSidebarShell: 'true' } } as any) : {})}
        >
            {/* The page's own ground under the sidebar and the rail. The page paints over the part it takes back. */}
            {isDesktopLayout && Platform.OS === 'web' && (
                <View
                    pointerEvents="none"
                    {...({ dataSet: { lmcSidebarGround: 'true' } } as object)}
                    style={{ position: 'absolute', top: 0, bottom: 0, left: 0, width: drawerWidth, backgroundColor: canvas }}
                />
            )}
            {/* First in the page, so Tab starts on it as it would on the open sidebar. */}
            {isDesktopLayout && (
                <DesktopNavRail
                    visible={!showSidebar}
                    cardTop={shellTop + DESKTOP_SIDEBAR_INSET}
                    topInset={shellTop + DESKTOP_LOGO_TOP - RAIL_LOGO_OFFSET}
                    bottomInset={safeArea.bottom}
                />
            )}
            {isDesktopLayout && Platform.OS === 'web' && (
                <DesktopBrandLogo collapsed={!showSidebar} top={shellTop + DESKTOP_LOGO_TOP} />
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
