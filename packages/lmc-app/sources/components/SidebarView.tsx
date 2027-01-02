import { APP_NAME } from '@/brand';
import * as React from 'react';
import { Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter, usePathname } from 'expo-router';
import { InteractionPressable as Pressable } from './InteractionPressable';
import { YulorIcon } from './lmc/YulorIcon';
import { YulorLogoEasterEgg } from './lmc/YulorLogoEasterEgg';
import { YulorTierBrandBadge } from './lmc/YulorTierCard';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { openAutomationHub } from './lmc/ScheduledRoutinesDialog';
import { AutomationCrewPopover, CREW_POPOVER_REPLACES_TOOLTIP } from './lmc/AutomationCrewPopover';
import { useAutomationAttention } from './lmc/automationHub';
import { NavCountBadge, NavDot } from './lmc/NavBadge';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { useUnreadInboxCount } from '@/sync/apiInbox';
import { openResourceCenter } from '@/components/lmc/resourceHub/resourceHubController';
import { isBriefingsPath, isResourcesPath } from '@/utils/lmc/briefingsViewModel';
import { useBriefings } from './lmc/briefings/briefingsStore';
import { openNotificationInbox } from './lmc/NotificationInboxDialog';
import { SidebarNavRow } from './lmc/SidebarNavRow';
import { DESKTOP_LOGO_LEFT, DESKTOP_LOGO_SIZE, DESKTOP_LOGO_TOP, DESKTOP_SIDEBAR_INSET, DESKTOP_SIDEBAR_RADIUS, desktopShellTop, useDesktopShell, useSidebarCollapse } from './lmc/desktopShell';
import { openReflectDialog } from './lmc/ReflectDialog';
import { openWiki } from './lmc/wiki/WikiDialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StyleSheet } from 'react-native-unistyles';
import { useMainShellSkin, useShellTheme } from './lmc/shellSkinContext';
import { Text } from './StyledText';
import { Typography } from '@/constants/Typography';
import { VoiceAssistantStatusBar } from './VoiceAssistantStatusBar';
import { useRealtimeStatus } from '@/sync/storage';
import { DeviceEngineSessionList, SessionSearchRow } from './lmc/DeviceEngineSessionList';
import { AccountSettingsRow } from './lmc/AccountSettingsRow';
import { DingtalkLinkPrompt } from './lmc/dingtalk/DingtalkLinkPrompt';
import { lmcElevation, lmcSurfaceBorder } from './lmc/elevation';
import { useSidebarMetrics } from './lmc/sidebarMetrics';
import { PinnedMiniAppsShelf } from './lmc/PinnedMiniAppsShelf';
import { touchTarget, uiHeight, uiRadius, uiTones } from './ui/tokens';

const CONTAINER_PADDING = DESKTOP_SIDEBAR_INSET;
const CARD_BORDER = 1;
const CARD_PADDING_TOP = 6;
const CARD_PADDING_BOTTOM = 8;
const CARD_PADDING_LEFT = 8;
const CARD_PADDING_RIGHT = 6;
const BRAND_ROW_HEIGHT = 40;
/** Five of these with their gaps are as wide as five touching 28px ones were, so they fit the narrowest sidebar. */
const ACTION_WIDTH = 26;
const ACTION_GAP = 2;

/** From the card's top edge to its lead part, and from there to the line below the header. */
const HEADER_CARD_CHROME = CARD_PADDING_TOP + CARD_PADDING_BOTTOM + CARD_BORDER * 2;

const stylesheet = StyleSheet.create((theme) => ({
    container: {
        flex: 1,
        paddingHorizontal: CONTAINER_PADDING,
        paddingBottom: CONTAINER_PADDING,
    },
    // One card for the whole sidebar. It never clips: the search field, the seasonal logo and the
    // account's avatar pendants all reach past their own zone. Only the list scrolls inside its zone.
    card: {
        flex: 1,
        minHeight: 0,
        overflow: 'visible',
    },
    // The card's face is a layer of its own, so it can narrow into the rail while what is on it only fades.
    surface: {
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        borderRadius: DESKTOP_SIDEBAR_RADIUS,
    },
    content: {
        flex: 1,
        minHeight: 0,
        padding: CARD_BORDER,
        overflow: 'visible',
    },
    headerZone: {
        overflow: 'visible',
        zIndex: 5,
        paddingLeft: CARD_PADDING_LEFT,
        paddingRight: CARD_PADDING_RIGHT,
        paddingTop: CARD_PADDING_TOP,
        paddingBottom: CARD_PADDING_BOTTOM,
        gap: 4,
    },
    brandRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        // Puts the logo on the very spot it has on the collapsed rail.
        paddingLeft: DESKTOP_LOGO_LEFT - CONTAINER_PADDING - CARD_BORDER - CARD_PADDING_LEFT,
        height: BRAND_ROW_HEIGHT,
        // Seasonal logo decorations (e.g. the Christmas Santa hat) hang past the logo box.
        overflow: 'visible',
    },
    brandLogo: { width: DESKTOP_LOGO_SIZE, height: DESKTOP_LOGO_SIZE, overflow: 'visible' },
    brandIdentity: {
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
    },
    brandText: {
        flexShrink: 1,
        fontSize: 15,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    brandAction: {
        width: ACTION_WIDTH,
        height: uiHeight.sm,
        borderRadius: uiRadius.control,
        alignItems: 'center',
        justifyContent: 'center',
    },
    headerLead: { gap: 4, zIndex: 1 },
    brandActions: { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: ACTION_GAP },
    navRows: { gap: 2, marginTop: 2 },
    listZone: {
        flex: 1,
        minHeight: 0,
        overflow: 'hidden',
        borderTopWidth: StyleSheet.hairlineWidth,
        paddingHorizontal: 6,
        paddingTop: 4,
    },
    accountZone: {
        borderTopWidth: StyleSheet.hairlineWidth,
        // The row's own 12px corner follows the card's: 20 - 1 - 7 = 12.
        paddingHorizontal: 7,
        paddingTop: 5,
        paddingBottom: 7,
        // Tall avatar pendants (e.g. illustrated toppers) rise above the line and must stay unclipped above siblings.
        overflow: 'visible',
        zIndex: 4,
    },
}));

/** One of the header's icon buttons; a mark sits on its top right corner. */
function BrandAction({ testID, icon, label, tooltip, active = false, count = 0, dot = null, onPress }: {
    testID: string;
    icon: keyof typeof Ionicons.glyphMap;
    /** The name with its state in words, for screen readers. */
    label: string;
    tooltip?: string;
    active?: boolean;
    count?: number;
    dot?: 'accent' | 'success' | null;
    onPress: () => void;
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
            tooltip={tooltip}
            tooltipPlacement="bottom"
            onPress={() => onPress()}
            {...touchTarget(uiHeight.sm, ACTION_GAP)}
            style={({ pressed }) => [stylesheet.brandAction, { borderRadius: uiRadius.control, backgroundColor: active ? accent.bg : 'transparent', opacity: pressed ? 0.6 : 1 }]}
        >
            <Ionicons name={icon} size={17} color={active ? accent.fg : theme.colors.textSecondary} />
            {count > 0
                ? <View pointerEvents="none" style={{ position: 'absolute', top: -3, right: -3 }}><NavCountBadge testID={`${testID}-badge`} count={count} /></View>
                : dot ? <View pointerEvents="none" style={{ position: 'absolute', top: 3, right: 3 }}><NavDot testID={`${testID}-dot`} tone={dot} inline /></View> : null}
        </Pressable>
    );
}

export const SidebarView = React.memo(() => {
    const styles = stylesheet;
    const theme = useShellTheme('sidebar');
    const safeArea = useSafeAreaInsets();
    const topInset = desktopShellTop(safeArea.top);
    const accountZoneRef = React.useRef<View>(null);
    const realtimeStatus = useRealtimeStatus();

    const [query, setQuery] = React.useState('');
    const router = useRouter();
    const zh = isChineseLanguage(getCurrentLanguage());
    const { canViewBriefings, resourceHub, nativeResourceHub } = useCurrentLmcAccount();
    const pathname = usePathname();
    const inResources = isResourcesPath(pathname);
    const inLounge = isBriefingsPath(pathname);
    const { overview } = useBriefings(canViewBriefings);
    const unreadIssue = (overview?.unreadCount ?? 0) > 0;
    const readingRoom = zh ? 'Yulor 决策台' : 'Yulor Executive Desk';
    const automation = useAutomationAttention();
    const unreadMessages = useUnreadInboxCount(true);
    const inboxLabel = zh ? '消息盒子' : 'Message Box';
    const collapseLabel = zh ? '收起侧边栏' : 'Collapse sidebar';
    const { setCollapsed } = useSidebarCollapse();
    const searchRequests = useDesktopShell((state) => state.searchRequests);
    const setHeaderCardHeight = useSidebarMetrics((state) => state.setHeaderCardHeight);

    return (
        <View style={[styles.container, { paddingTop: topInset + DESKTOP_LOGO_TOP - (BRAND_ROW_HEIGHT - DESKTOP_LOGO_SIZE) / 2 - CARD_PADDING_TOP - CARD_BORDER }]}>
            <View style={styles.card} testID="sidebar-panel">
            <View
                pointerEvents="none"
                testID="sidebar-surface"
                {...(Platform.OS === 'web' ? { dataSet: { lmcSurface: 'panel', lmcSidebarSurface: 'true' } } : {})}
                style={[styles.surface, { backgroundColor: theme.colors.surface }, lmcSurfaceBorder(theme), lmcElevation(theme, 2)]}
            />
            <View style={styles.content} {...(Platform.OS === 'web' ? { dataSet: { lmcSidebarContent: 'true' } } : {})}>
            <View style={styles.headerZone}>
                {/* The chat's status card lines up with this part, whatever the rows below add. */}
                <View style={styles.headerLead} onLayout={(event) => setHeaderCardHeight(event.nativeEvent.layout.height + HEADER_CARD_CHROME)}>
                    <View style={styles.brandRow}>
                        {/* On the web this is only the logo's place: DesktopBrandLogo stands over it in both states. */}
                        <View style={styles.brandLogo}>
                            {Platform.OS === 'web' ? null : <YulorLogoEasterEgg size={DESKTOP_LOGO_SIZE} borderRadius={8} />}
                        </View>
                        <View style={styles.brandIdentity}>
                            <Text numberOfLines={1} style={styles.brandText}>{APP_NAME}</Text>
                            <YulorTierBrandBadge />
                        </View>
                        <View style={styles.brandActions}>
                            <BrandAction
                                testID="sidebar-inbox-button"
                                icon="notifications-outline"
                                label={unreadMessages > 0 ? `${inboxLabel} (${unreadMessages})` : inboxLabel}
                                tooltip={inboxLabel}
                                count={unreadMessages}
                                onPress={openNotificationInbox}
                            />
                            <AutomationCrewPopover placement="bottom">
                                <BrandAction
                                    testID="sidebar-automation-button"
                                    icon="rocket-outline"
                                    label={automation.label}
                                    tooltip={CREW_POPOVER_REPLACES_TOOLTIP ? undefined : automation.label}
                                    count={automation.count}
                                    dot={automation.activeCrewCount > 0 ? 'success' : null}
                                    onPress={openAutomationHub}
                                />
                            </AutomationCrewPopover>
                            {canViewBriefings ? (
                                <BrandAction
                                    testID="sidebar-briefings-button"
                                    icon="newspaper-outline"
                                    label={unreadIssue ? `${readingRoom}${zh ? '，有未读期刊' : ', unread issue'}` : readingRoom}
                                    tooltip={readingRoom}
                                    active={inLounge}
                                    dot={unreadIssue ? 'accent' : null}
                                    onPress={() => router.navigate('/briefings')}
                                />
                            ) : null}
                            {resourceHub ? (
                                <BrandAction
                                    testID="sidebar-resources-button"
                                    icon="library-outline"
                                    label={t('lmc.hub.title')}
                                    tooltip={t('lmc.hub.title')}
                                    active={inResources}
                                    onPress={() => void openResourceCenter(nativeResourceHub)}
                                />
                            ) : null}
                            <Pressable
                                testID="sidebar-toggle-button"
                                accessibilityRole="button"
                                accessibilityLabel={collapseLabel}
                                accessibilityState={{ expanded: true }}
                                tooltip={collapseLabel}
                                tooltipPlacement="bottom"
                                onPress={() => setCollapsed(true)}
                                {...touchTarget(uiHeight.sm, ACTION_GAP)}
                                style={({ pressed }) => [styles.brandAction, { opacity: pressed ? 0.6 : 1 }]}
                            >
                                <YulorIcon name="panel-left" size={17} color={theme.colors.textSecondary} strokeWidth={1.75} />
                            </Pressable>
                        </View>
                    </View>
                    <SessionSearchRow query={query} onQueryChange={setQuery} focusRequest={searchRequests} />
                </View>
                {/* The account menu holds these two on the web; the native app has no such menu. */}
                {Platform.OS !== 'web' ? (
                    <View style={styles.navRows}>
                        <SidebarNavRow testID="sidebar-reflect-button" icon="sparkles-outline" label={t('lmc.workspace.reflectTitle')} onPress={openReflectDialog} />
                        <SidebarNavRow testID="sidebar-wiki-button" icon="book-outline" label="Yulor Wiki" onPress={() => openWiki()} />
                    </View>
                ) : null}
            </View>

            {realtimeStatus !== 'disconnected' && (
                <VoiceAssistantStatusBar variant="sidebar" />
            )}

            <View testID="sidebar-list-zone" style={[styles.listZone, { borderTopColor: theme.colors.divider }]}>
                <DeviceEngineSessionList hideSearch hideAccount query={query} />
            </View>

            <PinnedMiniAppsShelf />
            <DingtalkLinkPrompt inset={6} />
            <View {...(Platform.OS === 'web' ? {dataSet: {lmcTourAnchor: 'account-settings'}} : {})} ref={accountZoneRef} testID="sidebar-account-zone" style={[styles.accountZone, { borderTopColor: theme.colors.divider }]}>
                <AccountSettingsRow menuCardRef={accountZoneRef} />
            </View>
            </View>
            </View>
        </View>
    );
});
