import { APP_NAME } from '@/brand';
import * as React from 'react';
import { Platform, View } from 'react-native';
import { InteractionPressable as Pressable } from './InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { YulorIcon } from './lmc/YulorIcon';
import { YulorLogoEasterEgg } from './lmc/YulorLogoEasterEgg';
import { YulorTierBrandBadge } from './lmc/YulorTierCard';
import { t } from '@/text';
import { openScheduledRoutines } from './lmc/ScheduledRoutinesDialog';
import { openReviewQueueDialog } from './lmc/ReviewQueueDialog';
import { useReviewQueueStore } from '@/sync/reviewQueueKv';
import { useSetting, useSettingMutable } from '@/sync/storage';
import { runSidebarTransition } from '@/utils/sidebarMotion';
import { openReflectDialog } from './lmc/ReflectDialog';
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
        gap: 2,
        flexShrink: 0,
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
    },
}));

export const SidebarView = React.memo(() => {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const safeArea = useSafeAreaInsets();
    const accountCardRef = React.useRef<View>(null);
    const realtimeStatus = useRealtimeStatus();

    const [query, setQuery] = React.useState('');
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
                <View style={styles.brandRow}>
                    <YulorLogoEasterEgg size={26} borderRadius={8} />
                    <View style={styles.brandIdentity}>
                        <Text numberOfLines={1} style={styles.brandText}>{APP_NAME}</Text>
                        <YulorTierBrandBadge />
                    </View>
                    <View style={styles.brandActions}>
                        <Pressable
                            testID="sidebar-review-queue-button"
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.workspace.reviewQueueTitle')}
                            tooltip={t('lmc.workspace.reviewQueueTitle')}
                            onPress={openReviewQueueDialog}
                            style={({ pressed }) => ({
                                width: 28,
                                height: 28,
                                borderRadius: 8,
                                alignItems: 'center',
                                justifyContent: 'center',
                                position: 'relative',
                                opacity: pressed ? 0.6 : 0.85,
                            })}
                        >
                            <Ionicons
                                name={openReviewCount > 0 ? 'file-tray-full-outline' : 'file-tray-outline'}
                                size={17}
                                color={openReviewCount > 0 ? '#D97706' : theme.colors.textSecondary}
                            />
                            {openReviewCount > 0 ? (
                                <View
                                    style={{
                                        position: 'absolute',
                                        top: 1,
                                        right: 0,
                                        minWidth: 14,
                                        height: 14,
                                        borderRadius: 7,
                                        paddingHorizontal: 3,
                                        backgroundColor: '#DC2626',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                    }}
                                >
                                    <Text style={{ ...Typography.mono('semiBold'), fontSize: 9, color: '#FFFFFF' }}>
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
                            style={({ pressed }) => ({
                                width: 28,
                                height: 28,
                                borderRadius: 8,
                                alignItems: 'center',
                                justifyContent: 'center',
                                opacity: pressed ? 0.6 : 0.85,
                            })}
                        >
                            <Ionicons name="time-outline" size={17} color={theme.colors.textSecondary} />
                        </Pressable>
                        <Pressable
                            testID="sidebar-reflect-button"
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.workspace.reflectTitle')}
                            tooltip={t('lmc.workspace.reflectTitle')}
                            onPress={openReflectDialog}
                            style={({ pressed }) => ({
                                width: 28,
                                height: 28,
                                borderRadius: 8,
                                alignItems: 'center',
                                justifyContent: 'center',
                                opacity: pressed ? 0.6 : 0.85,
                            })}
                        >
                            <Ionicons name="sparkles-outline" size={16} color={theme.colors.textSecondary} />
                        </Pressable>
                        <Pressable
                            testID="sidebar-toggle-button"
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.common.collapseList')}
                            accessibilityState={{ expanded: true }}
                            tooltip={t('lmc.common.collapseList')}
                            onPress={handleCollapseSidebar}
                            style={({ pressed }) => ({
                                width: 28,
                                height: 28,
                                borderRadius: 8,
                                alignItems: 'center',
                                justifyContent: 'center',
                                opacity: pressed ? 0.6 : 0.85,
                            })}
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
