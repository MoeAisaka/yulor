import { APP_NAME } from '@/brand';
import * as React from 'react';
import { Platform, View, useWindowDimensions } from 'react-native';
import { InteractionPressable as Pressable } from './InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { YulorIcon } from './lmc/YulorIcon';
import { YulorLogoEasterEgg } from './lmc/YulorLogoEasterEgg';
import { YulorTierBrandBadge } from './lmc/YulorTierCard';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { openMissionsHub, openScheduledRoutines } from './lmc/ScheduledRoutinesDialog';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { BriefingsNavButton } from './lmc/briefings/BriefingsNavButton';
import { MissionsHubButton } from './lmc/MissionsHubButton';
import { NotificationInboxButton } from './lmc/NotificationInboxDialog';
import { openReviewQueueDialog } from './lmc/ReviewQueueDialog';
import { useReviewQueueStore } from '@/sync/reviewQueueKv';
import { useSetting, useSettingMutable } from '@/sync/storage';
import { runSidebarTransition } from '@/utils/sidebarMotion';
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
import { resolveDesktopSidebarWidth, useSidebarMetrics } from './lmc/sidebarMetrics';
import { PinnedMiniAppsShelf } from './lmc/PinnedMiniAppsShelf';
import { touchTarget, uiFont, uiHeight, uiRadius } from './ui/tokens';

const ACTION_GAP = 2;
// Full 44px height; sideways it stops halfway to the next icon so presses never cross over.
const ACTION_TOUCH_TARGET = touchTarget(uiHeight.sm, ACTION_GAP);

/** Below this the tier badge would be cut off, so it goes; the account menu shows it too. */
const BADGE_MIN_SIDEBAR_WIDTH = 354;
/** Below this the seven buttons tighten so both the brand name and tier badge stay whole at 360px. */
const ROOMY_MIN_SIDEBAR_WIDTH = 388;
const TIGHT_MIN_SIDEBAR_WIDTH = 318;
const COMPACT_ACTION_WIDTH = 26;
const TIGHT_ACTION_WIDTH = 24;
const COMPACT_ACTION_TOUCH_TARGET = touchTarget(COMPACT_ACTION_WIDTH, 0);
const TIGHT_ACTION_TOUCH_TARGET = touchTarget(TIGHT_ACTION_WIDTH, 0);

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
    brandActions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: ACTION_GAP,
        flexShrink: 0,
    },
    brandAction: {
        width: uiHeight.sm,
        height: uiHeight.sm,
        borderRadius: uiRadius.control,
        alignItems: 'center',
        justifyContent: 'center',
    },
    actionBadge: {
        position: 'absolute',
        top: -2,
        right: -2,
        minWidth: 16,
        height: 16,
        borderRadius: uiRadius.pill,
        paddingHorizontal: 4,
        backgroundColor: '#DC2626',
        alignItems: 'center',
        justifyContent: 'center',
    },
    actionBadgeText: {
        ...uiFont.micro,
        color: '#FFFFFF',
        ...Typography.mono('semiBold'),
    },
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
    const windowWidth = useWindowDimensions().width;
    const sidebarWidth = resolveDesktopSidebarWidth(windowWidth, theme.personalization.sidebarWidth);
    const { canViewBriefings } = useCurrentLmcAccount();
    const compactActions = sidebarWidth < ROOMY_MIN_SIDEBAR_WIDTH;
    const tightActions = sidebarWidth < TIGHT_MIN_SIDEBAR_WIDTH;
    const actionWidth = tightActions ? TIGHT_ACTION_WIDTH : compactActions ? COMPACT_ACTION_WIDTH : uiHeight.sm;
    const actionStyle = compactActions ? [styles.brandAction, { width: actionWidth }] : styles.brandAction;
    const actionTouchTarget = tightActions ? TIGHT_ACTION_TOUCH_TARGET : compactActions ? COMPACT_ACTION_TOUCH_TARGET : ACTION_TOUCH_TARGET;
    const wikiLabel = isChineseLanguage(getCurrentLanguage()) ? '使用指南' : 'Yulor Wiki';
    const setHeaderCardHeight = useSidebarMetrics((state) => state.setHeaderCardHeight);
    const reviewItems = useReviewQueueStore((s) => s.items);
    const refreshReviewQueue = useReviewQueueStore((s) => s.refresh);
    const lockedSessionIds = useSetting('lockedSessionIds');
    const [, setZenMode] = useSettingMutable('zenMode');
    const handleCollapseSidebar = React.useCallback(() => {
        runSidebarTransition(() => setZenMode(true));
    }, [setZenMode]);
    const openReviewCount = React.useMemo(() => {
        const locked = new Set(lockedSessionIds);
        return reviewItems.filter((i) => i.status === 'open' && (!i.sessionId || !locked.has(i.sessionId))).length;
    }, [reviewItems, lockedSessionIds]);

    React.useEffect(() => {
        void refreshReviewQueue();
    }, [refreshReviewQueue]);

    return (
        <View style={[styles.container, { paddingTop: safeArea.top + 8 }]}>
            <View {...(Platform.OS === 'web' ? {dataSet: {lmcSurface: 'panel'}} : {})}
                onLayout={(event) => setHeaderCardHeight(event.nativeEvent.layout.height)}
                style={[styles.card, styles.headerCard, lmcSurfaceBorder(theme), lmcElevation(theme, 1)]}
            >
                <View style={[styles.brandRow, compactActions && { gap: 6 }]}>
                    <YulorLogoEasterEgg size={26} borderRadius={8} />
                    <View style={styles.brandIdentity}>
                        <Text numberOfLines={1} style={styles.brandText}>{APP_NAME}</Text>
                        {sidebarWidth >= BADGE_MIN_SIDEBAR_WIDTH + (canViewBriefings ? actionWidth + 2 : 0) ? <YulorTierBrandBadge /> : null}
                    </View>
                    <View style={[styles.brandActions, compactActions && { gap: 0 }]}>
                        <NotificationInboxButton
                            testID="sidebar-inbox-button"
                            size={actionWidth}
                            rowGap={compactActions ? 0 : ACTION_GAP}
                            style={actionStyle}
                        />
                        <Pressable
                            testID="sidebar-review-queue-button"
                            accessibilityRole="button"
                            accessibilityLabel={openReviewCount > 0 ? `${t('lmc.workspace.reviewQueueTitle')} (${openReviewCount})` : t('lmc.workspace.reviewQueueTitle')}
                            tooltip={t('lmc.workspace.reviewQueueTitle')}
                            onPress={openReviewQueueDialog}
                            {...actionTouchTarget}
                            style={({ pressed }) => [actionStyle, { opacity: pressed ? 0.6 : 0.85 }]}
                        >
                            <Ionicons
                                name={openReviewCount > 0 ? 'file-tray-full-outline' : 'file-tray-outline'}
                                size={17}
                                color={openReviewCount > 0 ? '#D97706' : theme.colors.textSecondary}
                            />
                            {openReviewCount > 0 ? (
                                <View
                                    pointerEvents="none"
                                    style={styles.actionBadge}
                                >
                                    <Text style={styles.actionBadgeText}>
                                        {openReviewCount > 9 ? '9+' : openReviewCount}
                                    </Text>
                                </View>
                            ) : null}
                        </Pressable>
                        <Pressable
                            testID="sidebar-routines-button"
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.workspace.routinesTitle')}
                            tooltip={t('lmc.workspace.routinesTitle')}
                            onPress={openScheduledRoutines}
                            {...actionTouchTarget}
                            style={({ pressed }) => [actionStyle, { opacity: pressed ? 0.6 : 0.85 }]}
                        >
                            <Ionicons name="time-outline" size={17} color={theme.colors.textSecondary} />
                        </Pressable>
                        <MissionsHubButton testID="sidebar-missions-button" onOpen={openMissionsHub} size={actionWidth} rowGap={compactActions ? 0 : ACTION_GAP} style={actionStyle} />
                        <Pressable
                            testID="sidebar-reflect-button"
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.workspace.reflectTitle')}
                            tooltip={t('lmc.workspace.reflectTitle')}
                            onPress={openReflectDialog}
                            {...actionTouchTarget}
                            style={({ pressed }) => [actionStyle, { opacity: pressed ? 0.6 : 0.85 }]}
                        >
                            <Ionicons name="sparkles-outline" size={16} color={theme.colors.textSecondary} />
                        </Pressable>
                        <BriefingsNavButton testID="sidebar-briefings-button" size={actionWidth} rowGap={compactActions ? 0 : ACTION_GAP} style={actionStyle} />
                        <Pressable
                            testID="sidebar-wiki-button"
                            accessibilityRole="button"
                            accessibilityLabel={wikiLabel}
                            tooltip={wikiLabel}
                            onPress={() => openWiki()}
                            {...actionTouchTarget}
                            style={({ pressed }) => [actionStyle, { opacity: pressed ? 0.6 : 0.85 }]}
                        >
                            <Ionicons name="book-outline" size={16} color={theme.colors.textSecondary} />
                        </Pressable>
                        <Pressable
                            testID="sidebar-toggle-button"
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.common.collapseList')}
                            accessibilityState={{ expanded: true }}
                            tooltip={t('lmc.common.collapseList')}
                            onPress={handleCollapseSidebar}
                            {...actionTouchTarget}
                            style={({ pressed }) => [actionStyle, { opacity: pressed ? 0.6 : 0.85 }]}
                        >
                            <YulorIcon name="panel-left" size={16.5} color={theme.colors.textSecondary} strokeWidth={1.75} />
                        </Pressable>
                    </View>
                </View>
                <SessionSearchRow query={query} onQueryChange={setQuery} />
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
