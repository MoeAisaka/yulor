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
import { DESKTOP_LOGO_LEFT, DESKTOP_LOGO_SIZE, DESKTOP_LOGO_TOP, useDesktopShell, useSidebarCollapse } from './lmc/desktopShell';
import { resolveWebTopSafeAreaInset } from './navigation/headerMetrics';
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

const CONTAINER_PADDING = 8;
const CARD_BORDER = 1;
const CARD_PADDING_TOP = 6;
const CARD_PADDING_BOTTOM = 8;
const CARD_PADDING_LEFT = 8;
const BRAND_ROW_HEIGHT = 40;
/** The buttons touch, which still leaves 11px between their icons: four of them fit the narrowest sidebar. */
const ACTION_GAP = 0;

/** The header card's own padding and border around its lead part. */
const HEADER_CARD_CHROME = CARD_PADDING_TOP + CARD_PADDING_BOTTOM + CARD_BORDER * 2;

const stylesheet = StyleSheet.create((theme) => ({
    container: {
        flex: 1,
        gap: 8,
        paddingHorizontal: CONTAINER_PADDING,
        paddingBottom: 8,
    },
    // Three cards rather than one panel: what the workspace is, what is running
    // on it, and who is signed in — each reads as its own surface.
    card: {
        borderRadius: 16,
        backgroundColor: theme.colors.surface,
        overflow: 'hidden',
    },
    headerCard: {
        // The search panel overlays this card's own row, so it must not clip.
        overflow: 'visible',
        zIndex: 5,
        paddingHorizontal: CARD_PADDING_LEFT,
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
        flexShrink: 0,
        fontSize: 15,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    brandAction: {
        width: uiHeight.sm,
        height: uiHeight.sm,
        borderRadius: uiRadius.control,
        alignItems: 'center',
        justifyContent: 'center',
    },
    headerLead: { gap: 4, zIndex: 1 },
    brandActions: { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: ACTION_GAP },
    navRows: { gap: 2, marginTop: 2 },
    listCard: {
        flex: 1,
        minHeight: 0,
        paddingHorizontal: 6,
        paddingTop: 6,
        paddingBottom: 6,
    },
    accountCard: {
        // Together with the 1px border, a uniform 4px inset: 16 - 4 = 12.
        padding: 3,
        // Tall avatar pendants (e.g. illustrated toppers) rise above the card rim and must stay unclipped above siblings.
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
    const topInset = Platform.OS === 'web' ? resolveWebTopSafeAreaInset(safeArea.top) : safeArea.top;
    const accountCardRef = React.useRef<View>(null);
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
            <View {...(Platform.OS === 'web' ? {dataSet: {lmcSurface: 'panel'}} : {})}
                style={[styles.card, styles.headerCard, lmcSurfaceBorder(theme), lmcElevation(theme, 1)]}
            >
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

            <View {...(Platform.OS === 'web' ? {dataSet: {lmcSurface: 'panel'}} : {})} style={[styles.card, styles.listCard, lmcSurfaceBorder(theme), lmcElevation(theme, 1)]}>
                <DeviceEngineSessionList hideSearch hideAccount query={query} />
            </View>

            <PinnedMiniAppsShelf />
            <DingtalkLinkPrompt inset={0} />
            <View {...(Platform.OS === 'web' ? {dataSet: {lmcSurface: 'panel', lmcTourAnchor: 'account-settings'}} : {})} ref={accountCardRef} style={[styles.card, styles.accountCard, lmcSurfaceBorder(theme), lmcElevation(theme, 1)]}>
                <AccountSettingsRow menuCardRef={accountCardRef} />
            </View>
        </View>
    );
});
