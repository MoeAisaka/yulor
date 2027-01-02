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
import { StyleSheet } from 'react-native-unistyles';
import { useShellSkinVars, useShellTheme } from './shellSkinContext';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { DeviceEngineSessionList } from './DeviceEngineSessionList';
import { openAutomationHub } from './ScheduledRoutinesDialog';
import { AutomationHubButton } from './AutomationHubButton';
import { BriefingsNavButton } from './briefings/BriefingsNavButton';
import { HubNavButton } from './resourceHub/native/HubNavButton';
import { NotificationInboxButton, openNotificationInbox } from './NotificationInboxDialog';
import { openWiki } from './wiki/WikiDialog';
import { useSessionDrawer } from './sessionDrawerStore';
import { refreshAdminSharingOverviewIfStale } from '@/sync/adminSharingOverview';
import { lmcElevation, lmcSurfaceBorder } from './elevation';
import { touchTarget } from '@/components/ui/tokens';
import { t } from '@/text';
import { currentMotion } from '@/hooks/usePaneMotion';
import { useWebPresence } from '@/hooks/useWebPresence';
import { motionDuration } from '@/sync/personalization';

const DRAWER_MARGIN = 12;
const DRAWER_MAX_WIDTH = 326;
const OPEN_MS = 260;
const CLOSE_MS = OPEN_MS - 40;
const WEB = Platform.OS === 'web';
/** On the web the browser moves both layers itself; native runs them in a worklet. */
const Layer = (WEB ? View : Animated.View) as typeof Animated.View;
const HEADER_ACTION_SIZE = 32;
const HEADER_ACTION_GAP = 2;
const HEADER_TOUCH_TARGET = touchTarget(HEADER_ACTION_SIZE, HEADER_ACTION_GAP);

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
    const theme = useShellTheme('sidebar');
    const panelRef = React.useRef<View>(null);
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
    const presence = useWebPresence(open, panelRef, OPEN_MS, CLOSE_MS);
    const [nativeMounted, setNativeMounted] = React.useState(open);
    const mounted = WEB ? presence.mounted : nativeMounted;
    React.useEffect(() => { if (open) refreshAdminSharingOverviewIfStale(15_000); }, [open]);
    React.useEffect(() => {
        if (WEB) return;
        if (open) {
            setNativeMounted(true);
            progress.value = withTiming(1, { duration: motionDuration(currentMotion(), OPEN_MS), easing: Easing.out(Easing.cubic) });
        } else {
            progress.value = withTiming(0, { duration: motionDuration(currentMotion(), CLOSE_MS), easing: Easing.in(Easing.cubic) }, (finished) => {
                if (finished) runOnJS(setNativeMounted)(false);
            });
        }
    }, [open, progress]);
    React.useEffect(() => {
        if (!mounted && !open) {
            frozenGeometryRef.current = null;
        }
    }, [mounted, open]);
    useShellSkinVars(panelRef, 'sidebar', mounted);

    const close = React.useCallback(() => setOpen(false), [setOpen]);
    const swipeClose = React.useMemo(() => Gesture.Pan()
        .activeOffsetX([-16, 16])
        .failOffsetY([-16, 16])
        .onEnd((event) => { if (event.translationX < -48 || event.velocityX < -600) runOnJS(close)(); }), [close]);

    const scrimStyle = useAnimatedStyle(() => ({ opacity: progress.value }));
    // Gentle motion fades the card where it stands.
    const travel = currentMotion() === 'full' ? panelWidth + DRAWER_MARGIN : 0;
    const panelStyle = useAnimatedStyle(() => ({
        opacity: progress.value,
        transform: [{ translateX: (1 - progress.value) * -travel }],
    }), [travel]);
    const webTiming = `${presence.durationMs}ms ${open ? 'cubic-bezier(.22,1,.36,1)' : 'cubic-bezier(.4,0,1,1)'}`;
    const webScrim = { opacity: presence.shown ? 1 : 0, transition: `opacity ${webTiming}` } as object;
    const webPanel = {
        opacity: presence.shown ? 1 : 0,
        // `none` at rest: a settled drawer must not be the containing block of what opens inside it.
        transform: presence.shown ? 'none' : `translate3d(${-travel}px, 0, 0)`,
        transition: `transform ${webTiming}, opacity ${webTiming}`,
    } as object;

    if (!mounted) return null;
    return (
        <View style={styles.layer} pointerEvents={open ? 'auto' : 'none'}>
            <Layer testID="floating-session-drawer-scrim" style={[styles.scrim, WEB ? webScrim : scrimStyle]}>
                <Pressable interaction="none" accessibilityRole="button" accessibilityLabel={t('lmc.list.closeDrawer')} onPress={close} style={{ flex: 1 }} />
            </Layer>
            <GestureDetector gesture={swipeClose} touchAction="pan-y">
                <Layer
                    ref={panelRef}
                    testID="floating-session-drawer"
                    style={[styles.panel, WEB ? webPanel : panelStyle, { top: effectiveTop, width: panelWidth, height: panelHeight, backgroundColor: theme.colors.surface }]}
                >
                    <View style={styles.brandRow}>
                        <YulorLogoEasterEgg size={24} borderRadius={7} />
                        <View style={styles.brandIdentity}>
                            <Text numberOfLines={1} style={styles.brandText}>{APP_NAME}</Text>
                            <YulorTierBrandBadge
                                testID="drawer-yulor-tier-badge"
                                onPress={() => { close(); openYulorTierDialog(); }}
                            />
                        </View>
                        <View style={styles.headerActions}>
                            <NotificationInboxButton
                                testID="drawer-inbox-button"
                                onOpen={() => { close(); openNotificationInbox(); }}
                                size={HEADER_ACTION_SIZE}
                                rowGap={HEADER_ACTION_GAP}
                                style={styles.headerAction}
                            />
                            <AutomationHubButton
                                testID="drawer-automation-button"
                                onOpen={() => { close(); openAutomationHub(); }}
                                size={HEADER_ACTION_SIZE}
                                rowGap={HEADER_ACTION_GAP}
                                style={styles.headerAction}
                            />
                            <BriefingsNavButton testID="drawer-briefings-button" size={HEADER_ACTION_SIZE} rowGap={HEADER_ACTION_GAP} style={styles.headerAction} onOpen={close} />
                            <HubNavButton testID="drawer-resources-button" size={HEADER_ACTION_SIZE} rowGap={HEADER_ACTION_GAP} style={styles.headerAction} onOpen={close} />
                            {/* The account menu holds Wiki on the web; the native app has no such menu. */}
                            {Platform.OS !== 'web' ? (
                                <Pressable
                                    testID="drawer-wiki-button"
                                    accessibilityRole="button"
                                    accessibilityLabel="Yulor Wiki"
                                    onPress={() => { close(); openWiki(); }}
                                    {...HEADER_TOUCH_TARGET}
                                    style={({ pressed }) => [styles.headerAction, { opacity: pressed ? 0.6 : 0.85 }]}
                                >
                                    <Ionicons name="book-outline" size={16} color={theme.colors.textSecondary} />
                                </Pressable>
                            ) : null}
                        </View>
                    </View>
                    <DeviceEngineSessionList onNavigate={close} accountMenuPanelRef={panelRef} searchPlacement="bottom" />
                </Layer>
            </GestureDetector>
        </View>
    );
});
