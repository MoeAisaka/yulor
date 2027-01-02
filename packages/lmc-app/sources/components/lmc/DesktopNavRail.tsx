import * as React from 'react';
import { Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { usePathname, useRouter } from 'expo-router';
import { useMainShellSkin, useShellSkinVars, useShellTheme } from './shellSkinContext';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { uiTones } from '@/components/ui/tokens';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { useUnreadInboxCount } from '@/sync/apiInbox';
import { getAvatarUrl, getDisplayName } from '@/sync/profile';
import { useProfile } from '@/sync/storage';
import { useYulorTier } from '@/sync/useYulorTier';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { isBriefingsPath, isResourcesPath } from '@/utils/lmc/briefingsViewModel';
import { standalonePageOf } from '@/utils/lmc/standalonePages';
import { isNewTabGesture, NEW_SESSION_PATH, openInNewTab } from '@/utils/lmc/openInNewTab';
import { openAccountMenu } from './AccountMenu';
import { AutomationCrewPopover, CREW_POPOVER_REPLACES_TOOLTIP } from './AutomationCrewPopover';
import { openResourceCenter } from './resourceHub/resourceHubController';
import { useAutomationAttention } from './automationHub';
import { useBriefings } from './briefings/briefingsStore';
import { DESKTOP_LOGO_SIZE, DESKTOP_NAV_RAIL_WIDTH, DESKTOP_SIDEBAR_INSET, DESKTOP_SIDEBAR_RADIUS, useDesktopShell, useDesktopShellCanvas, useInert, useSidebarCollapse } from './desktopShell';
import { lmcElevation, lmcSurfaceBorder } from './elevation';
import { lmcColors } from './lmcColors';
import { NavCountBadge, NavDot } from './NavBadge';
import { openNotificationInbox } from './NotificationInboxDialog';
import { openAutomationHub } from './ScheduledRoutinesDialog';
import { SidebarStageManager } from './SidebarStageManager';
import { openLmcSettings } from './settings/LmcSettingsDialog';
import { YulorIcon } from './YulorIcon';
import { YulorLogoEasterEgg } from './YulorLogoEasterEgg';
import { TierAvatar } from './YulorTierCard';

const BUTTON = 36;
const GAP = 6;
/** From the top of the rail's first button to the logo centred in it. */
export const RAIL_LOGO_OFFSET = (BUTTON - DESKTOP_LOGO_SIZE) / 2;
const ACCOUNT_MENU_WIDTH = 340;

const data = (attributes: Record<string, string>) => (Platform.OS === 'web' ? ({ dataSet: attributes } as object) : {});

const RailButton = React.memo(function RailButton({ testID, icon, label, tooltip, active = false, onPress, children }: {
    testID: string;
    icon: keyof typeof Ionicons.glyphMap;
    label: string;
    /** `null` leaves it out, for a button that shows a card of its own. */
    tooltip?: string | null;
    active?: boolean;
    onPress: (event?: unknown) => void;
    children?: React.ReactNode;
}) {
    const theme = useShellTheme('sidebar');
    const skin = useMainShellSkin()?.tokens;
    const accent = skin ? { bg: skin.sidebarActiveBg, fg: skin.sidebarActiveText } : uiTones(theme).accent;
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ selected: active }}
            tooltip={tooltip === null ? undefined : tooltip ?? label}
            tooltipPlacement="right"
            onPress={onPress}
            style={({ pressed }) => ({ width: BUTTON, height: BUTTON, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: active ? accent.bg : 'transparent', opacity: pressed ? 0.6 : 1 })}
        >
            <Ionicons name={icon} size={19} color={active ? accent.fg : theme.colors.textSecondary} />
            {children}
        </Pressable>
    );
});

/**
 * The collapsed desktop sidebar: the same destinations as the open one, as icons. It stays mounted
 * under the open sidebar so the two can cross-fade; hidden, it takes no clicks and no Tab stop.
 */
export const DesktopNavRail = React.memo(function DesktopNavRail({ visible, cardTop = DESKTOP_SIDEBAR_INSET, topInset, bottomInset }: {
    visible: boolean;
    /** Where the card starts, level with the open sidebar's. */
    cardTop?: number;
    topInset: number;
    bottomInset: number;
}) {
    const theme = useShellTheme('sidebar');
    const railRef = React.useRef<View>(null);
    useInert(railRef, !visible);
    const router = useRouter();
    const pathname = usePathname();
    const onBriefings = isBriefingsPath(pathname);
    const onResources = isResourcesPath(pathname);
    const { setCollapsed } = useSidebarCollapse();
    const account = useCurrentLmcAccount();
    const { overview } = useBriefings(account.canViewBriefings);
    const automation = useAutomationAttention();
    const unread = useUnreadInboxCount(true);
    const zh = isChineseLanguage(getCurrentLanguage());
    // What is left between the two groups of buttons; the session thumbnails fill it and never push them.
    const middleRef = React.useRef<View>(null);
    const [middle, setMiddle] = React.useState(0);
    const measureMiddle = React.useCallback(() => {
        if (Platform.OS !== 'web') return;
        const el = middleRef.current as unknown as HTMLElement | null;
        if (!el || typeof el.getBoundingClientRect !== 'function') return;
        const next = Math.floor(el.getBoundingClientRect().height);
        setMiddle((prev) => (prev === next ? prev : next));
    }, []);
    React.useLayoutEffect(() => {
        if (Platform.OS !== 'web') return;
        measureMiddle();
        const el = middleRef.current as unknown as HTMLElement | null;
        if (!el || typeof ResizeObserver === 'undefined') return;
        const ro = new ResizeObserver(measureMiddle);
        ro.observe(el);
        return () => ro.disconnect();
    }, [visible, account.canViewBriefings, account.resourceHub, measureMiddle]);
    const expand = React.useCallback(() => setCollapsed(false), [setCollapsed]);
    const pageCanvas = useDesktopShellCanvas();
    const canvas = useMainShellSkin()?.tokens.canvasBg ?? pageCanvas;
    useShellSkinVars(railRef, 'sidebar');

    const search = React.useCallback(() => {
        setCollapsed(false);
        useDesktopShell.getState().requestSearch();
    }, [setCollapsed]);
    const newChat = React.useCallback((event?: unknown) => {
        if (isNewTabGesture(event)) openInNewTab(NEW_SESSION_PATH);
        else router.navigate(NEW_SESSION_PATH);
    }, [router]);

    const expandLabel = zh ? '展开侧边栏' : 'Expand sidebar';
    const readingRoom = zh ? 'Yulor 决策台' : 'Yulor Executive Desk';
    const unreadIssue = (overview?.unreadCount ?? 0) > 0;
    const inbox = zh ? '消息盒子' : 'Message Box';

    return (
        <View
            ref={railRef}
            testID="desktop-nav-rail"
            aria-hidden={!visible}
            pointerEvents={visible ? 'auto' : 'none'}
            {...data({ lmcNavRail: visible ? 'open' : 'closed' })}
            style={[
                {
                    position: 'absolute', left: 0, top: 0, bottom: 0, width: DESKTOP_NAV_RAIL_WIDTH, zIndex: 20,
                    paddingTop: topInset, paddingBottom: bottomInset + DESKTOP_SIDEBAR_INSET + 8, alignItems: 'center',
                },
                Platform.OS !== 'web' && !visible ? { display: 'none' } : null,
            ]}
        >
            {/* On the web the rail stands on the drawer (SidebarNavigator); native needs its own ground. Either is the page's, with no line beside it. */}
            {Platform.OS === 'web' ? null : <View pointerEvents="none" style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: canvas }} />}
            {/* The open sidebar's card at the rail's width: same corner, border, shadow and skin. On the web that card slides into exactly this one, which only then shows. */}
            <View
                pointerEvents="none"
                testID="rail-surface"
                {...data({ lmcSurface: 'panel', lmcRailCard: 'true' })}
                style={[
                    { position: 'absolute', top: cardTop, bottom: bottomInset + DESKTOP_SIDEBAR_INSET, left: DESKTOP_SIDEBAR_INSET, right: DESKTOP_SIDEBAR_INSET, borderRadius: DESKTOP_SIDEBAR_RADIUS, backgroundColor: theme.colors.surface },
                    lmcSurfaceBorder(theme),
                    lmcElevation(theme, 2),
                ]}
            />
            <View accessibilityRole="toolbar" style={{ gap: GAP, alignItems: 'center' }}>
                {/* On the web the logo over this button is DesktopBrandLogo; native draws its own, only a picture. The button has the press, the name and the Tab stop. */}
                <View {...data({ lmcRailToggle: 'true' })} style={{ width: BUTTON, height: BUTTON, alignItems: 'center', justifyContent: 'center' }}>
                    {Platform.OS === 'web' ? null : <RailLogo />}
                    <Pressable
                        testID="sidebar-toggle-button"
                        accessibilityRole="button"
                        accessibilityLabel={expandLabel}
                        accessibilityState={{ expanded: false }}
                        tooltip={expandLabel}
                        tooltipPlacement="right"
                        onPress={expand}
                        style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: 10, alignItems: 'center', justifyContent: 'center' }}
                    >
                        {Platform.OS === 'web' ? (
                            <View pointerEvents="none" {...data({ lmcRailToggleIcon: 'true' })}>
                                <YulorIcon name="panel-left" size={19} color={theme.colors.text} strokeWidth={1.75} />
                            </View>
                        ) : null}
                    </Pressable>
                </View>
                <View {...data({ lmcRailFade: 'true' })} style={{ gap: GAP, alignItems: 'center' }}>
                    <RailButton testID="rail-new-chat" icon="create-outline" label={t('lmc.list.newSession')} onPress={newChat} />
                    <RailButton testID="rail-search" icon="search-outline" label={t('lmc.list.search')} onPress={search} />
                    {account.canViewBriefings ? (
                        <RailButton
                            testID="rail-briefings-button"
                            icon="newspaper-outline"
                            active={onBriefings}
                            label={unreadIssue ? `${readingRoom}${zh ? '，有未读期刊' : ', unread issue'}` : readingRoom}
                            tooltip={readingRoom}
                            onPress={() => router.navigate('/briefings')}
                        >
                            {unreadIssue ? <NavDot testID="rail-briefings-unread" tone="accent" /> : null}
                        </RailButton>
                    ) : null}
                    {account.resourceHub ? <RailButton testID="rail-resources-button" icon="library-outline" active={onResources} label={t('lmc.hub.title')} onPress={() => void openResourceCenter(account.nativeResourceHub)} /> : null}
                    <AutomationCrewPopover placement="right" enabled={visible}>
                        <RailButton testID="rail-automation-button" icon="rocket-outline" label={automation.label} tooltip={CREW_POPOVER_REPLACES_TOOLTIP ? null : undefined} onPress={() => openAutomationHub()}>
                            {automation.count > 0
                                ? <NavCountBadge testID="rail-automation-badge" count={automation.count} corner />
                                : automation.activeCrewCount > 0 ? <NavDot testID="rail-automation-running" tone="success" /> : null}
                        </RailButton>
                    </AutomationCrewPopover>
                </View>
            </View>
            <View
                ref={middleRef}
                {...data({ lmcRailFade: 'true' })}
                onLayout={(event) => {
                    const next = Math.floor(event.nativeEvent.layout.height);
                    setMiddle((prev) => (prev === next ? prev : next));
                }}
                style={{ flex: 1, minHeight: 0, alignSelf: 'stretch' }}
            >
                <SidebarStageManager visible={visible} maxHeight={middle} onExpand={expand} />
            </View>
            <View {...data({ lmcRailFade: 'true' })} style={{ gap: 8, alignItems: 'center' }}>
                <RailButton testID="rail-inbox-button" icon="notifications-outline" label={unread > 0 ? `${inbox} (${unread})` : inbox} tooltip={inbox} onPress={() => openNotificationInbox()}>
                    {unread > 0 ? <NavCountBadge testID="rail-inbox-badge" count={unread} corner /> : null}
                </RailButton>
                <RailAccountButton active={standalonePageOf(pathname) !== null} />
            </View>
        </View>
    );
});

const RailLogo = React.memo(function RailLogo() {
    return (
        <View aria-hidden pointerEvents="none">
            <YulorLogoEasterEgg size={DESKTOP_LOGO_SIZE} borderRadius={8} testID="rail-logo" />
        </View>
    );
});

const RailAccountButton = React.memo(function RailAccountButton({ active }: { /** One of the pages its menu leads to is open. */ active: boolean }) {
    const theme = useShellTheme('sidebar');
    const ref = React.useRef<View>(null);
    const profile = useProfile();
    const account = useCurrentLmcAccount();
    const tierState = useYulorTier();
    const displayName = getDisplayName(profile) || account.username || 'Yulor';
    const label = t('lmc.list.accountAndSettings');
    return (
        <Pressable
            ref={ref}
            testID="rail-account-button"
            {...data({ accountMenuTrigger: 'true' })}
            accessibilityRole="button"
            accessibilityLabel={label}
            aria-current={active ? 'page' : undefined}
            tooltip={label}
            tooltipPlacement="right"
            onPress={() => {
                if (Platform.OS !== 'web') { openLmcSettings(); return; }
                ref.current?.measureInWindow((x, y, width, height) => {
                    openAccountMenu({ x, y, width: ACCOUNT_MENU_WIDTH, cardRadius: 16, beside: { right: Math.max(x + width, DESKTOP_NAV_RAIL_WIDTH), bottom: y + height } });
                });
            }}
            style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', overflow: 'visible', backgroundColor: active ? uiTones(theme).accent.bg : 'transparent', opacity: pressed ? 0.7 : 1 })}
        >
            <View pointerEvents="none" style={{ overflow: 'visible' }}>
                <TierAvatar
                    size={32}
                    avatarUrl={getAvatarUrl(profile)}
                    fallbackInitial={displayName.trim().charAt(0).toUpperCase()}
                    fallbackBg={lmcColors(theme).brand}
                    tier={tierState.loaded ? tierState.summary.tier : null}
                    hasCompanionUpdate={tierState.loaded && tierState.summary.outdatedCompanionCount > 0}
                    testID="rail-account-avatar"
                />
            </View>
        </Pressable>
    );
});
