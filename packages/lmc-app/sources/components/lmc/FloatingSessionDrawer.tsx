import { APP_NAME } from '@/brand';
import * as React from 'react';
import { useWindowDimensions, View, Platform } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { YulorLogoEasterEgg } from './YulorLogoEasterEgg';
import { YulorTierBrandBadge } from './YulorTierCard';
import { openYulorTierDialog } from './YulorTierDialog';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming, runOnJS } from 'react-native-reanimated';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { overlayHeight, readOverlayViewport, subscribeOverlayViewport } from '@/utils/browserLayoutViewport';
import { useKeyboardState } from 'react-native-keyboard-controller';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { DeviceEngineSessionList } from './DeviceEngineSessionList';
import { openMissionsHub, openScheduledRoutines } from './ScheduledRoutinesDialog';
import { MissionsHubButton } from './MissionsHubButton';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { BriefingsNavButton } from './briefings/BriefingsNavButton';
import { NotificationInboxButton, openNotificationInbox } from './NotificationInboxDialog';
import { openReviewQueueDialog } from './ReviewQueueDialog';
import { useReviewQueueStore } from '@/sync/reviewQueueKv';
import { useSetting } from '@/sync/storage';
import { openReflectDialog } from './ReflectDialog';
import { openWiki } from './wiki/WikiDialog';
import { useSessionDrawer } from './sessionDrawerStore';
import { refreshAdminSharingOverviewIfStale } from '@/sync/adminSharingOverview';
import { lmcElevation, lmcSurfaceBorder } from './elevation';
import { touchTarget } from '@/components/ui/tokens';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';

const DRAWER_MARGIN = 12;
const DRAWER_MAX_WIDTH = 326;
const OPEN_MS = 260;
const HEADER_ACTION_SIZE = 28;
const HEADER_ACTION_GAP = 0;
// Six buttons sit edge to edge here, so each one's touch area only grows up and down.
const HEADER_TOUCH_TARGET = touchTarget(HEADER_ACTION_SIZE, HEADER_ACTION_GAP);
/** Narrower drawers keep the name and drop the tier badge, which the account menu also has. */
const BADGE_MIN_PANEL_WIDTH = 316;

const styles = StyleSheet.create((theme) => ({
    layer: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 2000 },
    scrim: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.32)' },
    panel: {
        position: 'absolute',
        left: DRAWER_MARGIN,
        borderRadius: 24,
        backgroundColor: theme.colors.surface,
        paddingHorizontal: 10,
        paddingTop: 10,
        paddingBottom: 10,
        overflow: 'hidden',
        ...lmcElevation(theme, 4),
        ...lmcSurfaceBorder(theme),
    },
    brandRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingLeft: 4,
        paddingRight: 2,
        height: 36,
        // Seasonal logo decorations (e.g. the Christmas Santa hat) hang past the logo box.
        overflow: 'visible',
        marginBottom: 2,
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
    // Packed like the desktop sidebar's, so the sixth button does not squeeze the brand.
    headerActions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: HEADER_ACTION_GAP,
        flexShrink: 0,
    },
    headerAction: {
        width: HEADER_ACTION_SIZE,
        height: HEADER_ACTION_SIZE,
        borderRadius: 8,
        alignItems: 'center',
        justifyContent: 'center',
    },
}));

/**
 * The approved phone session list: a floating, fully rounded card over the
 * current screen rather than an edge-anchored drawer or a separate page.
 * Opens from the header menu button; closes on scrim tap, swipe left, or
 * after navigating.
 */
export const FloatingSessionDrawer = React.memo(() => {
    const open = useSessionDrawer((s) => s.open);
    const setOpen = useSessionDrawer((s) => s.setOpen);
    const composer = useSessionDrawer((s) => s.composer);
    const { width, height: visualHeight } = useWindowDimensions();
    // See overlayHeight: the visual viewport is not a safe height for an overlay on iOS.
    const [viewport, setViewport] = React.useState(readOverlayViewport);
    React.useEffect(() => subscribeOverlayViewport(() => setViewport(current => {
        const next = readOverlayViewport();
        return next && current && next.layoutHeight === current.layoutHeight && next.editing === current.editing ? current : next;
    })), []);
    const height = viewport ? overlayHeight(visualHeight, viewport.layoutHeight, viewport.editing) : visualHeight;
    const insets = useSafeAreaInsets();
    const keyboard = useKeyboardState();
    const { theme } = useUnistyles();
    const panelRef = React.useRef<View>(null);
    const { canViewBriefings } = useCurrentLmcAccount();
    const panelWidth = Math.min(DRAWER_MAX_WIDTH, width - DRAWER_MARGIN * 2 - 40);
    const top = Math.max(insets.top, 12) + 40;
    // Match AgentContentView's dock inset plus the measured space under the
    // input card. A fixed 40pt guess drifts when the usage row appears/changes.
    const keyboardInset = keyboard.isVisible ? Math.max(0, keyboard.height - insets.bottom) : 0;
    const bottom = composer
        ? insets.bottom + keyboardInset + composer.bottomSpacing
        : Math.max(insets.bottom, 12) + 28;
    const livePanelHeight = Math.max(composer ? 0 : 240, height - top - bottom);

    // Freeze drawer geometry once closing begins so unmounting the previous
    // SessionView (which transiently resets `composer` to null before the next
    // session mounts) never stretches and bounces the bottom search/account bar
    // while the drawer is sliding out.
    const frozenGeometryRef = React.useRef<{ top: number; height: number } | null>(null);
    if (open) {
        frozenGeometryRef.current = { top, height: livePanelHeight };
    }
    const effectiveTop = !open && frozenGeometryRef.current ? frozenGeometryRef.current.top : top;
    const panelHeight = !open && frozenGeometryRef.current ? frozenGeometryRef.current.height : livePanelHeight;

    const progress = useSharedValue(0);
    const [mounted, setMounted] = React.useState(open);
    React.useEffect(() => {
        if (open) {
            setMounted(true);
            refreshAdminSharingOverviewIfStale(15_000);
            progress.value = withTiming(1, { duration: OPEN_MS, easing: Easing.out(Easing.cubic) });
        } else {
            progress.value = withTiming(0, { duration: OPEN_MS - 40, easing: Easing.in(Easing.cubic) }, (finished) => {
                if (finished) runOnJS(setMounted)(false);
            });
        }
    }, [open, progress]);
    React.useEffect(() => {
        if (!mounted && !open) {
            frozenGeometryRef.current = null;
        }
    }, [mounted, open]);

    const close = React.useCallback(() => setOpen(false), [setOpen]);
    const swipeClose = React.useMemo(() => Gesture.Pan()
        .activeOffsetX([-16, 16])
        .failOffsetY([-16, 16])
        .onEnd((event) => { if (event.translationX < -48 || event.velocityX < -600) runOnJS(close)(); }), [close]);

    const scrimStyle = useAnimatedStyle(() => ({ opacity: progress.value }));
    const panelStyle = useAnimatedStyle(() => ({
        opacity: progress.value,
        transform: [{ translateX: (1 - progress.value) * -(panelWidth + DRAWER_MARGIN) }],
    }));

    if (!mounted) return null;
    return (
        <View style={styles.layer} pointerEvents={open ? 'auto' : 'none'}>
            <Animated.View style={[styles.scrim, scrimStyle]}>
                <Pressable interaction="none" accessibilityRole="button" accessibilityLabel={t('lmc.list.closeDrawer')} onPress={close} style={{ flex: 1 }} />
            </Animated.View>
            <GestureDetector gesture={swipeClose} touchAction="pan-y">
                <Animated.View
                    ref={panelRef}
                    testID="floating-session-drawer"
                    style={[styles.panel, panelStyle, { top: effectiveTop, width: panelWidth, height: panelHeight, backgroundColor: theme.colors.surface }]}
                >
                    <View style={styles.brandRow}>
                        <YulorLogoEasterEgg size={24} borderRadius={7} />
                        <View style={styles.brandIdentity}>
                            <Text numberOfLines={1} style={styles.brandText}>{APP_NAME}</Text>
                            {panelWidth >= BADGE_MIN_PANEL_WIDTH + (canViewBriefings ? HEADER_ACTION_SIZE : 0) ? (
                                <YulorTierBrandBadge
                                    testID="drawer-yulor-tier-badge"
                                    onPress={() => { close(); openYulorTierDialog(); }}
                                />
                            ) : null}
                        </View>
                        <View style={styles.headerActions}>
                            <NotificationInboxButton
                                testID="drawer-inbox-button"
                                onOpen={() => { close(); openNotificationInbox(); }}
                                size={HEADER_ACTION_SIZE}
                                rowGap={HEADER_ACTION_GAP}
                                style={styles.headerAction}
                            />
                            <DrawerReviewQueueButton onOpen={() => { close(); openReviewQueueDialog(); }} />
                            <Pressable
                                testID="drawer-routines-button"
                                accessibilityRole="button"
                                accessibilityLabel={t('lmc.workspace.routinesTitle')}
                                onPress={() => { close(); openScheduledRoutines(); }}
                                {...HEADER_TOUCH_TARGET}
                                style={({ pressed }) => [styles.headerAction, { opacity: pressed ? 0.6 : 0.85 }]}
                            >
                                <Ionicons name="time-outline" size={17} color={theme.colors.textSecondary} />
                            </Pressable>
                            <MissionsHubButton
                                testID="drawer-missions-button"
                                onOpen={() => { close(); openMissionsHub(); }}
                                size={HEADER_ACTION_SIZE}
                                rowGap={HEADER_ACTION_GAP}
                                style={styles.headerAction}
                            />
                            <Pressable
                                testID="drawer-reflect-button"
                                accessibilityRole="button"
                                accessibilityLabel={t('lmc.workspace.reflectTitle')}
                                onPress={() => { close(); openReflectDialog(); }}
                                {...HEADER_TOUCH_TARGET}
                                style={({ pressed }) => [styles.headerAction, { opacity: pressed ? 0.6 : 0.85 }]}
                            >
                                <Ionicons name="sparkles-outline" size={16} color={theme.colors.textSecondary} />
                            </Pressable>
                            <BriefingsNavButton testID="drawer-briefings-button" size={HEADER_ACTION_SIZE} rowGap={HEADER_ACTION_GAP} style={styles.headerAction} onOpen={close} />
                            <Pressable
                                testID="drawer-wiki-button"
                                accessibilityRole="button"
                                accessibilityLabel={isChineseLanguage(getCurrentLanguage()) ? '使用指南' : 'Yulor Wiki'}
                                onPress={() => { close(); openWiki(); }}
                                {...HEADER_TOUCH_TARGET}
                                style={({ pressed }) => [styles.headerAction, { opacity: pressed ? 0.6 : 0.85 }]}
                            >
                                <Ionicons name="book-outline" size={16} color={theme.colors.textSecondary} />
                            </Pressable>
                        </View>
                    </View>
                    <DeviceEngineSessionList onNavigate={close} accountMenuPanelRef={panelRef} searchPlacement="bottom" />
                </Animated.View>
            </GestureDetector>
        </View>
    );
});

const DrawerReviewQueueButton = React.memo(function DrawerReviewQueueButton({ onOpen }: { onOpen: () => void }) {
    const { theme } = useUnistyles();
    const items = useReviewQueueStore((s) => s.items);
    const refresh = useReviewQueueStore((s) => s.refresh);
    const lockedSessionIds = useSetting('lockedSessionIds');
    const openCount = React.useMemo(() => {
        const locked = new Set(lockedSessionIds);
        return items.filter((i) => i.status === 'open' && (!i.sessionId || !locked.has(i.sessionId))).length;
    }, [items, lockedSessionIds]);

    React.useEffect(() => {
        void refresh();
    }, [refresh]);

    return (
        <Pressable
            testID="drawer-review-queue-button"
            accessibilityRole="button"
            accessibilityLabel={t('lmc.workspace.reviewQueueTitle')}
            onPress={onOpen}
            {...HEADER_TOUCH_TARGET}
            style={({ pressed }) => [styles.headerAction, { position: 'relative', opacity: pressed ? 0.6 : 0.85 }]}
        >
            <Ionicons
                name={openCount > 0 ? 'file-tray-full-outline' : 'file-tray-outline'}
                size={17}
                color={openCount > 0 ? '#D97706' : theme.colors.textSecondary}
            />
            {openCount > 0 ? (
                <View
                    style={{
                        position: 'absolute',
                        top: 1,
                        right: 1,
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
                        {openCount > 9 ? '9+' : openCount}
                    </Text>
                </View>
            ) : null}
        </Pressable>
    );
});
