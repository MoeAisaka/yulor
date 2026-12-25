import { APP_NAME } from '@/brand';
import * as React from 'react';
import { Platform, View } from 'react-native';
import { useRouter } from 'expo-router';
import { InteractionPressable as Pressable } from './InteractionPressable';
import { YulorIcon } from './lmc/YulorIcon';
import { YulorLogoEasterEgg } from './lmc/YulorLogoEasterEgg';
import { YulorTierBrandBadge } from './lmc/YulorTierCard';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { openAutomationHub } from './lmc/ScheduledRoutinesDialog';
import { automationHubTitle, useAutomationAttention } from './lmc/automationHub';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { useUnreadInboxCount } from '@/sync/apiInbox';
import { useBriefings } from './lmc/briefings/briefingsStore';
import { openNotificationInbox } from './lmc/NotificationInboxDialog';
import { SidebarNavRow } from './lmc/SidebarNavRow';
import { useDesktopShell, useSidebarCollapse } from './lmc/desktopShell';
import { openReflectDialog } from './lmc/ReflectDialog';
import { openWiki } from './lmc/wiki/WikiDialog';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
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
import { touchTarget, uiHeight, uiRadius } from './ui/tokens';

/** The header card's own padding and border around its lead part. */
const HEADER_CARD_CHROME = 6 + 8 + 2;

const stylesheet = StyleSheet.create((theme) => ({
    container: {
        flex: 1,
        gap: 8,
        paddingHorizontal: 8,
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
        paddingHorizontal: 8,
        paddingTop: 6,
        paddingBottom: 8,
        gap: 4,
    },
    brandRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingLeft: 4,
        paddingRight: 2,
        height: 40,
        // Seasonal logo decorations (e.g. the Christmas Santa hat) hang past the logo box.
        overflow: 'visible',
    },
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
    navRows: { gap: 2, marginTop: 2 },
    inboxRow: { paddingHorizontal: 9, marginVertical: -2 },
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

export const SidebarView = React.memo(() => {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const safeArea = useSafeAreaInsets();
    const accountCardRef = React.useRef<View>(null);
    const realtimeStatus = useRealtimeStatus();

    const [query, setQuery] = React.useState('');
    const router = useRouter();
    const zh = isChineseLanguage(getCurrentLanguage());
    const { canViewBriefings } = useCurrentLmcAccount();
    const { overview } = useBriefings(canViewBriefings);
    const unreadIssue = (overview?.unreadCount ?? 0) > 0;
    const readingRoom = zh ? 'Yulor 阅览室' : 'Yulor Reading Room';
    const automation = useAutomationAttention();
    const unreadMessages = useUnreadInboxCount(true);
    const inboxLabel = zh ? '消息盒子' : 'Message Box';
    const collapseLabel = zh ? '收起侧边栏' : 'Collapse sidebar';
    const { inLounge, setCollapsed } = useSidebarCollapse();
    const searchRequests = useDesktopShell((state) => state.searchRequests);
    const setHeaderCardHeight = useSidebarMetrics((state) => state.setHeaderCardHeight);

    return (
        <View style={[styles.container, { paddingTop: safeArea.top + 8 }]}>
            <View {...(Platform.OS === 'web' ? {dataSet: {lmcSurface: 'panel'}} : {})}
                style={[styles.card, styles.headerCard, lmcSurfaceBorder(theme), lmcElevation(theme, 1)]}
            >
                {/* The chat's status card lines up with this part, whatever the rows below add. */}
                <View style={styles.headerLead} onLayout={(event) => setHeaderCardHeight(event.nativeEvent.layout.height + HEADER_CARD_CHROME)}>
                    <View style={styles.brandRow}>
                        <YulorLogoEasterEgg size={26} borderRadius={8} />
                        <View style={styles.brandIdentity}>
                            <Text numberOfLines={1} style={styles.brandText}>{APP_NAME}</Text>
                            <YulorTierBrandBadge />
                        </View>
                        <Pressable
                            testID="sidebar-toggle-button"
                            accessibilityRole="button"
                            accessibilityLabel={collapseLabel}
                            accessibilityState={{ expanded: true }}
                            tooltip={collapseLabel}
                            onPress={() => setCollapsed(true)}
                            {...touchTarget(uiHeight.sm, 8)}
                            style={({ pressed }) => [styles.brandAction, { opacity: pressed ? 0.6 : 0.85 }]}
                        >
                            <YulorIcon name="panel-left" size={17} color={theme.colors.textSecondary} strokeWidth={1.75} />
                        </Pressable>
                    </View>
                    <SessionSearchRow query={query} onQueryChange={setQuery} focusRequest={searchRequests} />
                </View>
                <View style={styles.navRows}>
                    {canViewBriefings ? (
                        <SidebarNavRow
                            testID="sidebar-briefings-button"
                            icon="newspaper-outline"
                            label={readingRoom}
                            accessibilityLabel={unreadIssue ? `${readingRoom}${zh ? '，有未读期刊' : ', unread issue'}` : readingRoom}
                            active={inLounge}
                            dot={unreadIssue ? 'accent' : null}
                            onPress={() => router.navigate('/briefings')}
                        />
                    ) : null}
                    <SidebarNavRow
                        testID="sidebar-automation-button"
                        icon="rocket-outline"
                        label={automationHubTitle()}
                        accessibilityLabel={automation.label}
                        count={automation.count}
                        dot={automation.running > 0 ? 'success' : null}
                        onPress={openAutomationHub}
                    />
                    {/* The account menu holds these two on the web; the native app has no such menu. */}
                    {Platform.OS !== 'web' ? (
                        <>
                            <SidebarNavRow testID="sidebar-reflect-button" icon="sparkles-outline" label={t('lmc.workspace.reflectTitle')} onPress={openReflectDialog} />
                            <SidebarNavRow testID="sidebar-wiki-button" icon="book-outline" label="Yulor Wiki" onPress={() => openWiki()} />
                        </>
                    ) : null}
                </View>
            </View>

            {realtimeStatus !== 'disconnected' && (
                <VoiceAssistantStatusBar variant="sidebar" />
            )}

            <View {...(Platform.OS === 'web' ? {dataSet: {lmcSurface: 'panel'}} : {})} style={[styles.card, styles.listCard, lmcSurfaceBorder(theme), lmcElevation(theme, 1)]}>
                <DeviceEngineSessionList hideSearch hideAccount query={query} />
            </View>

            <PinnedMiniAppsShelf />
            <DingtalkLinkPrompt inset={0} />
            {/* Indented like the rows in the cards above it. */}
            <View style={styles.inboxRow}><SidebarNavRow
                testID="sidebar-inbox-button"
                icon="notifications-outline"
                label={inboxLabel}
                accessibilityLabel={unreadMessages > 0 ? `${inboxLabel} (${unreadMessages})` : inboxLabel}
                count={unreadMessages}
                onPress={openNotificationInbox}
            /></View>
            <View {...(Platform.OS === 'web' ? {dataSet: {lmcSurface: 'panel', lmcTourAnchor: 'account-settings'}} : {})} ref={accountCardRef} style={[styles.card, styles.accountCard, lmcSurfaceBorder(theme), lmcElevation(theme, 1)]}>
                <AccountSettingsRow menuCardRef={accountCardRef} />
            </View>
        </View>
    );
});
