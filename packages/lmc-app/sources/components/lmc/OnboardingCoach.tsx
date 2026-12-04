import * as React from 'react';
import { Platform, View, type LayoutChangeEvent } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { usePathname } from 'expo-router';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { useIsDataReady, useSession, useSettingMutable } from '@/sync/storage';
import { useLayoutWindowDimensions } from '@/hooks/useLayoutWindowDimensions';
import { useIsTablet } from '@/utils/responsive';
import { openLmcSettings } from '@/components/lmc/settings/LmcSettingsDialog';
import { openCollaborationSheet } from '@/components/lmc/CollaborationSheet';
import { useAccountMenu } from '@/components/lmc/AccountMenu';
import { closeSessionDrawer, useSessionDrawer } from '@/components/lmc/sessionDrawerStore';
import { useOnboardingRuntime } from './onboardingTourRuntime';
import { renderOnboardingOverlayPortal } from './onboardingPortal';
import { lmcColors } from './lmcColors';
import { lmcElevation, lmcSurfaceBorder } from './elevation';
import { t } from '@/text';
import {
    computeAnchoredBubblePosition,
    consumePendingPostRegistrationOnboarding,
    extractActiveSessionIdFromPathname,
    hasPendingPostRegistrationOnboarding,
    nextOnboardingTourStage,
    resolveAutoTransitionStage,
    resolveOnboardingBubbleSpec,
    type AnchorRect,
    type OnboardingBubbleSpec,
    type OnboardingBubbleSubstep,
    type OnboardingLiveUi,
    type OnboardingTourAnchorKey,
} from './onboardingTour';

const BUBBLE_MAX_WIDTH = 320;
const ARROW_SIZE = 10;
const DEFAULT_BUBBLE_HEIGHT = 148;
const PHASE_DOT_INDICES: readonly (1 | 2 | 3)[] = [1, 2, 3];

const stopPropagation = (e: { stopPropagation?: () => void }) => {
    e.stopPropagation?.();
};

const webBubbleEventHandlers = Platform.OS === 'web'
    ? {
        onClick: stopPropagation,
        onPointerDown: stopPropagation,
        onTouchStart: stopPropagation,
    }
    : {};

const styles = StyleSheet.create((theme) => ({
    overlay: {
        position: Platform.OS === 'web' ? ('fixed' as any) : 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        zIndex: Platform.OS === 'web' ? 10500 : 4500,
    },
    spotlight: {
        position: 'absolute',
        borderRadius: 12,
        borderWidth: 2,
    },
    anchorWrap: {
        position: 'absolute',
        maxWidth: BUBBLE_MAX_WIDTH,
    },
    bubble: {
        width: '100%',
        paddingHorizontal: 15,
        paddingVertical: 13,
        borderRadius: 16,
        backgroundColor: theme.colors.surface,
    },
    arrow: {
        position: 'absolute',
        width: ARROW_SIZE,
        height: ARROW_SIZE,
        backgroundColor: theme.colors.surface,
        transform: [{ rotate: '45deg' }],
    },
    head: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 7,
        marginBottom: 6,
    },
    iconWrap: {
        width: 24,
        height: 24,
        borderRadius: 8,
        alignItems: 'center',
        justifyContent: 'center',
    },
    title: {
        flex: 1,
        minWidth: 0,
        fontSize: 14,
        lineHeight: 20,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    stepBadge: {
        fontSize: 11,
        ...Typography.mono('semiBold'),
    },
    body: {
        fontSize: 13,
        lineHeight: 19,
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    footer: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        marginTop: 12,
    },
    leftGroup: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
    },
    dots: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
    },
    dot: {
        width: 5,
        height: 5,
        borderRadius: 2.5,
    },
    dotActive: {
        width: 14,
        borderRadius: 2.5,
    },
    skipBtn: {
        paddingHorizontal: 6,
        paddingVertical: 6,
        borderRadius: 8,
    },
    skipLabel: {
        fontSize: 12,
        ...Typography.default(),
    },
    primaryBtn: {
        height: 30,
        paddingHorizontal: 14,
        borderRadius: 15,
        alignItems: 'center',
        justifyContent: 'center',
    },
    primaryLabel: {
        fontSize: 12.5,
        color: '#FFFFFF',
        ...Typography.default('semiBold'),
    },
}));

function rectsEqual(a: AnchorRect | null, b: AnchorRect | null): boolean {
    if (a === b) return true;
    if (!a || !b) return false;
    return (
        Math.round(a.left) === Math.round(b.left)
        && Math.round(a.top) === Math.round(b.top)
        && Math.round(a.width) === Math.round(b.width)
        && Math.round(a.height) === Math.round(b.height)
    );
}

function queryWebAnchorElement(anchorKey: OnboardingTourAnchorKey): HTMLElement | null {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return null;
    const nodes = document.querySelectorAll(`[data-lmc-tour-anchor="${anchorKey}"]`);
    let fallback: HTMLElement | null = null;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 0;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 0;
    for (let i = 0; i < nodes.length; i += 1) {
        const el = nodes[i] as HTMLElement;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (!fallback) fallback = el;
        if (vw > 0 && vh > 0 && rect.bottom > 0 && rect.right > 0 && rect.top < vh && rect.left < vw) {
            return el;
        }
    }
    return fallback;
}

function queryWebAnchorRect(
    primary: OnboardingTourAnchorKey,
    fallback?: OnboardingTourAnchorKey,
): AnchorRect | null {
    const el = queryWebAnchorElement(primary) ?? (fallback ? queryWebAnchorElement(fallback) : null);
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

function getSubstepCopy(
    spec: OnboardingBubbleSpec,
    isDesktopWeb: boolean,
): { icon: keyof typeof Ionicons.glyphMap; title: string; body: string } {
    const map: Record<OnboardingBubbleSubstep, { icon: keyof typeof Ionicons.glyphMap; title: string; body: string }> = {
        ssh_open_entry: {
            icon: 'key-outline',
            title: t('lmc.onboarding.sshTitle'),
            body: isDesktopWeb ? t('lmc.onboarding.sshBodyDesktop') : t('lmc.onboarding.sshBodyMobile'),
        },
        ssh_drawer_account: {
            icon: 'person-circle-outline',
            title: t('lmc.onboarding.sshDrawerTitle'),
            body: t('lmc.onboarding.sshDrawerBody'),
        },
        ssh_menu_settings: {
            icon: 'settings-outline',
            title: t('lmc.onboarding.sshMenuTitle'),
            body: t('lmc.onboarding.sshMenuBody'),
        },
        ssh_devices_tab: {
            icon: 'laptop-outline',
            title: t('lmc.onboarding.sshDevicesTitle'),
            body: t('lmc.onboarding.sshDevicesBody'),
        },
        ssh_lan_entry: {
            icon: 'key-outline',
            title: t('lmc.onboarding.sshLanTitle'),
            body: t('lmc.onboarding.sshLanBody'),
        },
        collab_entry: {
            icon: 'git-network-outline',
            title: t('lmc.onboarding.collabEntryTitle'),
            body: isDesktopWeb ? t('lmc.onboarding.collabEntryBodyDesktop') : t('lmc.onboarding.collabEntryBodyMobile'),
        },
        collab_menu_item: {
            icon: 'git-network-outline',
            title: t('lmc.onboarding.collabMenuTitle'),
            body: t('lmc.onboarding.collabMenuBody'),
        },
        collab_hub: {
            icon: 'compass-outline',
            title: t('lmc.onboarding.collabHubTitle'),
            body: t('lmc.onboarding.collabHubBody'),
        },
        collab_worker: {
            icon: 'layers-outline',
            title: t('lmc.onboarding.collabWorkerTitle'),
            body: t('lmc.onboarding.collabWorkerBody'),
        },
    };
    return map[spec.substep];
}

/**
 * One-time, two-moment contextual moving-bubble tour:
 * 1. After registration -> follows the user from Account/Drawer -> Settings ->
 *    Devices tab -> LAN Passwordless SSH.
 * 2. After creating & entering the first session -> distinguishes PC Web
 *    (right-click active session in left sidebar -> Collaboration…) from Mobile
 *    Web (top-right `⋯` -> Collaboration…), then moves onto Hub ("总控") and
 *    Worker ("执行" / "+ 添加执行单元") inside CollaborationSheet.
 *
 * Persisted in account-synced `settings.onboardingTourStage`, so existing
 * accounts stay untouched and each moment triggers at most once.
 */
export const OnboardingCoach = React.memo(() => {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const pathname = usePathname();
    const isDataReady = useIsDataReady();
    const [stage, setStage] = useSettingMutable('onboardingTourStage');
    const { width: viewportWidth, height: viewportHeight } = useLayoutWindowDimensions();
    const isDesktopWeb = useIsTablet();

    const drawerOpen = useSessionDrawer((s) => s.open);
    const accountMenuOpen = useAccountMenu((s) => s.anchor !== null);
    const settingsOpen = useOnboardingRuntime((s) => s.settingsOpen);
    const settingsSection = useOnboardingRuntime((s) => s.settingsSection);
    const settingsSubpageKey = useOnboardingRuntime((s) => s.settingsSubpageKey);
    const selectSettingsSection = useOnboardingRuntime((s) => s.selectSettingsSection);
    const sessionMenuOpen = useOnboardingRuntime((s) => s.sessionMenuOpen);
    const closeSessionMenu = useOnboardingRuntime((s) => s.closeSessionMenu);
    const collabOpen = useOnboardingRuntime((s) => s.collabOpen);
    const collabSegment = useOnboardingRuntime((s) => s.collabSegment);

    const activeSessionId = React.useMemo(
        () => extractActiveSessionIdFromPathname(pathname),
        [pathname],
    );
    const activeSession = useSession(activeSessionId ?? '');
    const hasActiveSessionRecord = Boolean(activeSessionId && activeSession);

    const liveUi = React.useMemo<OnboardingLiveUi>(() => ({
        isDesktopWeb,
        drawerOpen,
        accountMenuOpen,
        settingsOpen,
        settingsSection,
        settingsSubpageKey,
        sessionMenuOpen,
        collabOpen,
        collabSegment,
    }), [
        isDesktopWeb,
        drawerOpen,
        accountMenuOpen,
        settingsOpen,
        settingsSection,
        settingsSubpageKey,
        sessionMenuOpen,
        collabOpen,
        collabSegment,
    ]);

    // Trigger stage transitions once account settings have hydrated.
    React.useEffect(() => {
        if (!isDataReady) return;
        const pendingReg = hasPendingPostRegistrationOnboarding();
        const next = resolveAutoTransitionStage({
            currentStage: stage,
            activeSessionId,
            hasActiveSessionRecord,
            pendingFromRegistration: pendingReg,
            liveUi,
        });
        if (pendingReg) {
            consumePendingPostRegistrationOnboarding();
        }
        if (next && next !== stage) {
            setStage(next);
        }
    }, [isDataReady, stage, activeSessionId, hasActiveSessionRecord, liveUi, setStage]);

    const spec = React.useMemo(
        () => resolveOnboardingBubbleSpec({
            stage,
            activeSessionId,
            hasActiveSessionRecord,
            liveUi,
        }),
        [stage, activeSessionId, hasActiveSessionRecord, liveUi],
    );

    const [anchorRect, setAnchorRect] = React.useState<AnchorRect | null>(null);
    const [bubbleHeight, setBubbleHeight] = React.useState<number>(DEFAULT_BUBBLE_HEIGHT);

    // Ensure offscreen targets inside scroll containers (e.g. horizontal Mobile Settings tabs, LAN SSH row, or sidebar row) scroll into view once.
    React.useEffect(() => {
        if (!spec || Platform.OS !== 'web' || typeof window === 'undefined') return;
        if (
            spec.anchor !== 'settings-lan-ssh'
            && spec.anchor !== 'settings-tab-devices'
            && spec.anchor !== 'active-session-row'
        ) {
            return;
        }
        const timer = window.setTimeout(() => {
            const el = queryWebAnchorElement(spec.anchor);
            if (!el) return;
            const rect = el.getBoundingClientRect();
            if (
                rect.top < 24
                || rect.bottom > window.innerHeight - 24
                || rect.left < 16
                || rect.right > window.innerWidth - 16
            ) {
                el.scrollIntoView?.({ behavior: 'smooth', block: 'nearest', inline: 'center' });
            }
        }, 60);
        return () => window.clearTimeout(timer);
    }, [spec?.anchor, spec?.substep]);

    // Continuously track live DOM coordinates across modals, drawers, tabs, scroll, and animations.
    React.useEffect(() => {
        if (!spec || Platform.OS !== 'web' || typeof window === 'undefined') {
            setAnchorRect(null);
            return;
        }
        const measure = () => {
            const next = queryWebAnchorRect(spec.anchor, spec.fallbackAnchor);
            setAnchorRect((prev) => (rectsEqual(prev, next) ? prev : next));
        };

        let rafId: number | null = null;
        const scheduleMeasure = () => {
            if (rafId !== null) return;
            rafId = window.requestAnimationFrame(() => {
                rafId = null;
                measure();
            });
        };

        measure();
        const t1 = window.setTimeout(measure, 80);
        const t2 = window.setTimeout(measure, 220);
        const t3 = window.setTimeout(measure, 380);
        window.addEventListener('resize', scheduleMeasure);
        window.addEventListener('scroll', scheduleMeasure, true);

        let observer: MutationObserver | null = null;
        if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined' && document.body) {
            observer = new MutationObserver(scheduleMeasure);
            observer.observe(document.body, { childList: true, subtree: true });
        }

        return () => {
            if (rafId !== null) window.cancelAnimationFrame(rafId);
            window.clearTimeout(t1);
            window.clearTimeout(t2);
            window.clearTimeout(t3);
            window.removeEventListener('resize', scheduleMeasure);
            window.removeEventListener('scroll', scheduleMeasure, true);
            observer?.disconnect();
        };
    }, [
        spec?.anchor,
        spec?.fallbackAnchor,
        spec?.substep,
        pathname,
        viewportWidth,
        viewportHeight,
        drawerOpen,
        accountMenuOpen,
        settingsOpen,
        settingsSection,
        sessionMenuOpen,
        collabOpen,
        collabSegment,
    ]);

    const progress = useSharedValue(0);
    React.useEffect(() => {
        if (!spec) {
            progress.value = 0;
            return;
        }
        progress.value = 0.72;
        progress.value = withTiming(1, {
            duration: 180,
            easing: Easing.out(Easing.cubic),
        });
    }, [progress, spec?.substep, spec?.anchor]);

    const animatedStyle = useAnimatedStyle(() => ({
        opacity: progress.value,
        transform: [{ scale: 0.96 + progress.value * 0.04 }],
    }));

    const handleBubbleLayout = React.useCallback((event: LayoutChangeEvent) => {
        const nextHeight = Math.round(event.nativeEvent.layout.height);
        if (nextHeight > 40 && Math.abs(nextHeight - bubbleHeight) > 2) {
            setBubbleHeight(nextHeight);
        }
    }, [bubbleHeight]);

    if (!spec) return null;

    const bubbleWidth = Math.min(BUBBLE_MAX_WIDTH, Math.max(240, viewportWidth - 24));
    const placement = computeAnchoredBubblePosition({
        anchor: anchorRect,
        preferred: spec.preferred,
        bubbleWidth,
        bubbleHeight,
        viewportWidth,
        viewportHeight,
    });
    const copy = getSubstepCopy(spec, isDesktopWeb);
    const arrowLeft = placement.arrowLeft ?? Math.round(bubbleWidth / 2);
    const arrowTop = placement.arrowTop ?? Math.round(bubbleHeight / 2);

    const handlePrimary = () => {
        switch (spec.primaryAction) {
            case 'open_settings': {
                if (accountMenuOpen) useAccountMenu.getState().close();
                if (drawerOpen) closeSessionDrawer();
                openLmcSettings('general');
                return;
            }
            case 'select_devices': {
                if (selectSettingsSection) {
                    selectSettingsSection('devices');
                } else {
                    openLmcSettings('devices');
                }
                return;
            }
            case 'finish_ssh': {
                setStage(nextOnboardingTourStage('ssh', { inActiveSession: hasActiveSessionRecord }));
                return;
            }
            case 'open_collab': {
                if (sessionMenuOpen) closeSessionMenu?.();
                setStage('collab_hub');
                if (activeSessionId) {
                    openCollaborationSheet(activeSessionId);
                }
                return;
            }
            case 'advance_worker': {
                setStage('collab_worker');
                return;
            }
            case 'done': {
                setStage('done');
                return;
            }
        }
    };

    const handleSkipAll = () => {
        setStage('done');
    };

    const borderSpec = lmcSurfaceBorder(theme);
    const arrowBorderColor = (borderSpec as { borderColor?: string }).borderColor ?? theme.colors.divider;

    const overlay = (
        <View style={styles.overlay} pointerEvents="box-none" testID="onboarding-tour-overlay">
            {anchorRect && (
                <View
                    pointerEvents="none"
                    testID={`onboarding-tour-spotlight-${spec.anchor}`}
                    style={[
                        styles.spotlight,
                        {
                            left: Math.max(2, anchorRect.left - 3),
                            top: Math.max(2, anchorRect.top - 3),
                            width: anchorRect.width + 6,
                            height: anchorRect.height + 6,
                            borderColor: colors.brand,
                            ...(Platform.OS === 'web'
                                ? {
                                    boxShadow: theme.dark
                                        ? '0 0 0 4px rgba(112, 167, 255, 0.18)'
                                        : '0 0 0 4px rgba(0, 96, 240, 0.14)',
                                } as any
                                : {}),
                        },
                    ]}
                />
            )}
            <Animated.View
                testID={`onboarding-tour-bubble-${spec.stage}`}
                pointerEvents="auto"
                {...webBubbleEventHandlers}
                onLayout={handleBubbleLayout}
                style={[
                    styles.anchorWrap,
                    animatedStyle,
                    {
                        width: bubbleWidth,
                        left: placement.left,
                        ...(placement.top !== undefined ? { top: placement.top } : {}),
                        ...(placement.bottom !== undefined ? { bottom: placement.bottom } : {}),
                    },
                ]}
            >
                <View
                    testID={`onboarding-tour-substep-${spec.substep}`}
                    style={[styles.bubble, borderSpec, lmcElevation(theme, 4)]}
                >
                    {placement.arrowDirection === 'up' && (
                        <View
                            pointerEvents="none"
                            style={[
                                styles.arrow,
                                {
                                    top: -(ARROW_SIZE / 2) - 1,
                                    left: arrowLeft - ARROW_SIZE / 2,
                                    borderLeftWidth: 1,
                                    borderTopWidth: 1,
                                    borderColor: arrowBorderColor,
                                },
                            ]}
                        />
                    )}
                    {placement.arrowDirection === 'down' && (
                        <View
                            pointerEvents="none"
                            style={[
                                styles.arrow,
                                {
                                    bottom: -(ARROW_SIZE / 2) - 1,
                                    left: arrowLeft - ARROW_SIZE / 2,
                                    borderRightWidth: 1,
                                    borderBottomWidth: 1,
                                    borderColor: arrowBorderColor,
                                },
                            ]}
                        />
                    )}
                    {placement.arrowDirection === 'left' && (
                        <View
                            pointerEvents="none"
                            style={[
                                styles.arrow,
                                {
                                    left: -(ARROW_SIZE / 2) - 1,
                                    top: arrowTop - ARROW_SIZE / 2,
                                    borderLeftWidth: 1,
                                    borderBottomWidth: 1,
                                    borderColor: arrowBorderColor,
                                },
                            ]}
                        />
                    )}
                    {placement.arrowDirection === 'right' && (
                        <View
                            pointerEvents="none"
                            style={[
                                styles.arrow,
                                {
                                    right: -(ARROW_SIZE / 2) - 1,
                                    top: arrowTop - ARROW_SIZE / 2,
                                    borderRightWidth: 1,
                                    borderTopWidth: 1,
                                    borderColor: arrowBorderColor,
                                },
                            ]}
                        />
                    )}
                    <View style={styles.head}>
                        <View
                            style={[
                                styles.iconWrap,
                                { backgroundColor: theme.dark ? 'rgba(112,167,255,0.16)' : 'rgba(0,96,240,0.09)' },
                            ]}
                        >
                            <Ionicons name={copy.icon} size={14} color={colors.brandInk} />
                        </View>
                        <Text numberOfLines={1} style={styles.title}>{copy.title}</Text>
                        <Text style={[styles.stepBadge, { color: colors.tertiary }]}>
                            {`${spec.phaseStep}/${spec.phaseTotal}`}
                        </Text>
                    </View>
                    <Text style={styles.body}>{copy.body}</Text>
                    <View style={styles.footer}>
                        <View style={styles.leftGroup}>
                            <View style={styles.dots}>
                                {PHASE_DOT_INDICES.map((dotStep) => (
                                    <View
                                        key={dotStep}
                                        style={[
                                            styles.dot,
                                            dotStep === spec.phaseStep && styles.dotActive,
                                            { backgroundColor: dotStep === spec.phaseStep ? colors.brand : colors.border },
                                        ]}
                                    />
                                ))}
                            </View>
                            <Pressable
                                testID="onboarding-tour-skip-all"
                                accessibilityRole="button"
                                onPress={handleSkipAll}
                                style={({ pressed }) => [styles.skipBtn, pressed && { opacity: 0.6 }]}
                            >
                                <Text style={[styles.skipLabel, { color: colors.tertiary }]}>
                                    {t('lmc.onboarding.skipAll')}
                                </Text>
                            </Pressable>
                        </View>
                        <Pressable
                            testID="onboarding-tour-next"
                            accessibilityRole="button"
                            onPress={handlePrimary}
                            style={({ pressed }) => [
                                styles.primaryBtn,
                                { backgroundColor: colors.brand, opacity: pressed ? 0.85 : 1 },
                            ]}
                        >
                            <Text style={styles.primaryLabel}>
                                {t(spec.isLastOfTour ? 'lmc.onboarding.done' : 'lmc.onboarding.next')}
                            </Text>
                        </Pressable>
                    </View>
                </View>
            </Animated.View>
        </View>
    );

    return renderOnboardingOverlayPortal(overlay);
});

export const ONBOARDING_SUPPORTED = Platform.OS === 'web' || Platform.OS === 'ios' || Platform.OS === 'android';
