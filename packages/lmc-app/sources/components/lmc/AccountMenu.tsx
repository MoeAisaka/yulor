import { openUsage } from '@/components/lmc/UsageDialog';
import { usePathname } from 'expo-router';
import { standalonePageOf, type StandalonePage } from '@/utils/lmc/standalonePages';
import { openLeaderboard } from '@/components/lmc/LeaderboardDialog';
import { openMarketplace } from '@/components/lmc/MarketplaceDialog';
import { openFeedback } from '@/components/lmc/FeedbackDialog';
import { useCommunityFeatures, useOwnHonorFrame } from '@/sync/useMemberHonors';
import { openMemory } from '@/components/lmc/memory/openMemory';
import { openWiki } from '@/components/lmc/wiki/WikiDialog';
import { formatFeedbackBadgeCount, useOpenFeedbackCount } from '@/sync/apiFeedback';
import * as React from 'react';
import { Platform, ScrollView, View, useWindowDimensions } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { create } from 'zustand';
import Animated, { Easing, runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useAuth } from '@/auth/AuthContext';
import { lmcElevation, lmcSurfaceBorder } from './elevation';
import { uiStableGutter, uiTones } from '@/components/ui/tokens';
import { openLmcSettings, type LmcSettingsSection } from './settings/LmcSettingsDialog';
import { t } from '@/text';
import { ExternalQuotaPanel } from './ExternalQuotaPanel';
import { useAccountQuota } from '@/sync/useAccountQuota';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { useProfile } from '@/sync/storage';
import { getAvatarUrl, getDisplayName } from '@/sync/profile';
import { lmcColors } from './lmcColors';
import { MemberResourceCard } from './MemberResourceCard';
import { TierAvatar, YulorTierCard } from './YulorTierCard';
import { useYulorTier } from '@/sync/useYulorTier';
import { openYulorTierDialog } from './YulorTierDialog';
import { popoverMotionDataSet, usePopoverPresence, type PopoverPhase } from './PopoverPresence';
import { attachOverlayTouchLock } from '@/utils/webOverlayTouchLock';

export interface AccountMenuAnchor {
    x: number;
    y: number;
    width: number;
    /** When measured from the surrounding card, match its outer width and corners. */
    cardRadius?: number;
    /** Phone drawer's top edge; the bubble starts here and scrolls above the avatar row. */
    panelTop?: number;
    /** Close the parent drawer only after choosing a destination, not while browsing this bubble. */
    onNavigate?: () => void;
    /** Padding between the measured row and the card around it, so the menu can
     *  line up with that card's edges instead of the row's. */
    inset?: number;
    /** Vertical counterpart; cards rarely pad both axes equally. */
    insetY?: number;
    /** Open to the right of a narrow trigger, bottoms level, rather than above it. */
    beside?: { right: number; bottom: number };
}

/** Open/closed state of the desktop account popover; any row can open it, the layer renders it. */
export const useAccountMenu = create<{ anchor: AccountMenuAnchor | null; open: (anchor: AccountMenuAnchor) => void; close: () => void }>((set) => ({
    anchor: null,
    open: (anchor) => set({ anchor }),
    close: () => set({ anchor: null }),
}));

const styles = StyleSheet.create((theme) => ({
    menu: { position: 'absolute', paddingHorizontal: 2, paddingVertical: 0, borderRadius: 24, overflow: 'hidden', backgroundColor: theme.colors.surface, ...lmcSurfaceBorder(theme), ...lmcElevation(theme, 3) },
    divider: { height: StyleSheet.hairlineWidth, backgroundColor: theme.colors.divider, marginVertical: 8 },
    item: { width: '100%', alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 10, paddingVertical: 7, minHeight: 34, borderRadius: 10 },
    itemText: { fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default() },
    badge: { minWidth: 20, height: 18, paddingHorizontal: 6, borderRadius: 9, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
    badgeText: { fontSize: 11, lineHeight: 14, ...Typography.default('semiBold') },
}));

const AccountMenuItem = React.memo(function AccountMenuItem({
    icon,
    label,
    onPress,
    destructive,
    tourAnchor,
    badgeCount,
    page,
}: {
    icon: keyof typeof Ionicons.glyphMap;
    label: string;
    onPress: () => void;
    destructive?: boolean;
    tourAnchor?: string;
    /** Compact right-aligned count pill (hidden at 0, capped at 99+). */
    badgeCount?: number;
    /** The page it leads to, marked while that is open. */
    page?: StandalonePage;
}) {
    const { theme } = useUnistyles();
    const active = standalonePageOf(usePathname()) === page && page !== undefined;
    const badgeTone = uiTones(theme).danger;
    return (
        <Pressable
            {...(Platform.OS === 'web' && tourAnchor ? { dataSet: { lmcTourAnchor: tourAnchor } } : {})}
            accessibilityRole="button"
            aria-current={active ? 'page' : undefined}
            onPress={onPress}
            style={({ pressed }) => [styles.item, active && { backgroundColor: lmcColors(theme).rowSelected }, Platform.OS !== 'web' && pressed && { backgroundColor: theme.colors.surfacePressed }]}
        >
            <Ionicons name={icon} size={18} color={destructive ? theme.colors.textDestructive : theme.colors.textSecondary} />
            <Text style={[styles.itemText, destructive && { color: theme.colors.textDestructive }, badgeCount ? { flex: 1 } : null]}>{label}</Text>
            {badgeCount && badgeCount > 0 ? (
                <View
                    testID="account-menu-feedback-badge"
                    accessibilityLabel={t('lmc.feedback.openBadgeLabel', { count: badgeCount })}
                    style={[styles.badge, { backgroundColor: badgeTone.bg, borderColor: badgeTone.border }]}
                >
                    <Text style={[styles.badgeText, { color: badgeTone.fg }]}>{formatFeedbackBadgeCount(badgeCount)}</Text>
                </View>
            ) : null}
        </Pressable>
    );
});

const AccountMenuQuotaSection = React.memo(function AccountMenuQuotaSection({ tabTrackRadius }: { tabTrackRadius?: number }) {
    const quota = useAccountQuota({ enabled: true });
    return <ExternalQuotaPanel {...quota} onRefresh={quota.refresh} collapsible tabTrackRadius={tabTrackRadius} />;
});

/**
 * The account popover behind the sidebar avatar row (desktop) or phone drawer.
 * Motion styles/attributes are attached directly to the positioned card (never
 * a full-screen wrapper) so left/right edges stay locked to the trigger card.
 */
export function AccountMenu({
    anchor,
    onClose,
    webMotionPhase,
    nativeMotionStyle,
    cardRef,
}: {
    anchor: AccountMenuAnchor;
    onClose?: () => void;
    webMotionPhase?: PopoverPhase;
    nativeMotionStyle?: any;
    cardRef?: React.RefObject<View | null>;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const auth = useAuth();
    const profile = useProfile();
    const currentAccount = useCurrentLmcAccount();
    const tierState = useYulorTier({ enabled: !currentAccount.showQuota });
    const showQuota = currentAccount.showQuota;
    const ownFrame = useOwnHonorFrame(!showQuota);
    const canOpenDashboard = currentAccount.role !== 'member';
    const community = useCommunityFeatures(currentAccount.accountId !== null);
    const canOpenLeaderboard = currentAccount.accountId !== null && community.leaderboardEnabled;
    // Fail-closed while hydrating: only admins, co-admins, or single-account owners poll feedback summary.
    const canManageFeedback = currentAccount.isAdmin === true || currentAccount.role === 'co_admin' || showQuota;
    const openFeedbackCount = useOpenFeedbackCount(canManageFeedback && community.feedbackBoardEnabled);
    const displayName = getDisplayName(profile) || currentAccount.username || 'Yulor';
    const avatarUrl = getAvatarUrl(profile);
    const { width: windowWidth, height } = useWindowDimensions();
    // Keep the bubble above its avatar, and cap long content at the available height.
    const gap = 8;
    const { beside } = anchor;
    const menuWidth = Math.min(anchor.width, windowWidth - 16);
    const left = beside ? Math.max(8, Math.min(beside.right + gap, windowWidth - menuWidth - 8)) : Math.max(8, Math.min(anchor.x - (anchor.inset ?? 0), windowWidth - menuWidth - 8));
    const cardTop = anchor.y - (anchor.insetY ?? anchor.inset ?? 0);
    const spaceAbove = cardTop - gap - 8;
    const top = Math.max(8, anchor.panelTop ?? 8);
    const bottom = beside ? Math.max(8, height - beside.bottom) : anchor.panelTop !== undefined || spaceAbove >= 120 ? height - cardTop + gap : 8;
    const maxHeight = beside ? height - bottom - 8 : anchor.panelTop !== undefined
        ? Math.max(0, Math.min(cardTop - gap, height - 8) - top)
        : spaceAbove >= 120 ? Math.min(height - 16, spaceAbove) : height - 16;

    const go = (fn: () => void) => () => { onClose?.(); anchor.onNavigate?.(); fn(); };
    const open = (section: LmcSettingsSection) => go(() => {
        setTimeout(() => openLmcSettings(section), 0);
    });
    const logout = go(async () => {
        if (!await Modal.confirm(t('lmc.menu.signOut'), t('lmc.menu.signOutConfirm'), { cancelText: t('common.cancel'), confirmText: t('lmc.menu.signOut') })) return;
        try { await auth.logout(); } catch { Modal.alert(t('lmc.menu.signOutFailed'), t('lmc.menu.retryHint')); }
    });

    const isFlushDrawerPanel = anchor.panelTop !== undefined;
    const webPopoverMotion = Platform.OS === 'web' && webMotionPhase
        ? popoverMotionDataSet(webMotionPhase, isFlushDrawerPanel ? 'bottom-center' : 'bottom-left', 'up')
        : undefined;
    const cardDataSet = webPopoverMotion
        ? {
            dataSet: {
                ...webPopoverMotion.dataSet,
                ...(isFlushDrawerPanel ? { flush: 'true' } : {}),
            },
        }
        : {};
    const resolvedCardRadius = anchor.cardRadius ?? 24;
    // Balanced breathing room on all four sides: 14px horizontal and 16px
    // top/bottom on the 24px phone drawer, 12px all around on 16px desktop cards.
    // Vertical padding lives on the outer card (not inside ScrollView content) so
    // the ScrollView's top/bottom bounds — and therefore iOS Safari's native
    // scrollbar indicator as well as Chromium's 8px track inset (16+8=24px) —
    // stay strictly aligned with the rounded corners instead of poking past them.
    const sideInset = isFlushDrawerPanel ? 14 : 12;
    const innerSidePad = sideInset - 2;
    const verticalPad = isFlushDrawerPanel ? 16 : 12;
    // Exact concentric radius (R_card - sideInset): 24 - 14 = 10px on phone, 8px on desktop.
    const concentricTabTrackRadius = Math.max(8, resolvedCardRadius - sideInset);
    // On phone drawer with quota tabs, align flush with the drawer's top edge so
    // the drawer brand header behind it is never half-sliced and tab switches stay steady.
    const snapToDrawerTop = isFlushDrawerPanel && showQuota && maxHeight > 0 && maxHeight <= 720;
    const cardPositionStyle = [
        styles.menu,
        {
            left,
            width: menuWidth,
            maxHeight,
            ...(snapToDrawerTop ? { height: maxHeight } : null),
            bottom,
            borderRadius: resolvedCardRadius,
            paddingTop: verticalPad,
            paddingBottom: verticalPad,
        },
    ];
    const cardBody = (
        <>
                {!showQuota && (
                    <View
                        testID="account-menu-header"
                        style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 12,
                            paddingHorizontal: sideInset + 6,
                            paddingTop: ownFrame ? 18 : 4,
                            paddingBottom: ownFrame ? 10 : 6,
                            flexShrink: 0,
                            overflow: 'visible',
                            zIndex: 2,
                        }}
                    >
                        <View style={{ flexShrink: 0, overflow: 'visible', zIndex: 2 }}>
                            <TierAvatar
                                size={34}
                                avatarUrl={avatarUrl}
                                fallbackInitial={displayName.trim().charAt(0).toUpperCase()}
                                fallbackBg={colors.brand}
                                tier={tierState.loaded ? tierState.summary.tier : null}
                                hasCompanionUpdate={tierState.loaded && tierState.summary.outdatedCompanionCount > 0}
                                testID="account-menu-avatar"
                            />
                        </View>
                        <View style={{ flex: 1, minWidth: 0 }}>
                            <Text numberOfLines={1} style={{ fontSize: 14, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {displayName}
                            </Text>
                            <Text numberOfLines={1} style={{ fontSize: 12, color: theme.colors.textSecondary, ...Typography.default() }}>
                                {[currentAccount.username ? `@${currentAccount.username}` : null, currentAccount.role === 'executive' ? t('lmc.sharing.roleExecutive') : currentAccount.role === 'co_admin' ? t('lmc.sharing.roleCoAdmin') : currentAccount.role === 'member' ? t('lmc.sharing.roleMember') : null].filter(Boolean).join(' · ') || t('lmc.menu.settings')}
                            </Text>
                        </View>
                    </View>
                )}
                {/* Match the sidebar session list: place the web scrollbar on the
                    left gutter (2px inside the card edge) and flip content back to
                    LTR so right-aligned chevrons, refresh buttons, and segmented
                    tabs never collide with the scrollbar track. On engines where
                    scrollbar-gutter: stable reserves a lane (e.g. 6px on desktop
                    Chromium), subtracting --lmc-scrollbar-lane keeps left and right
                    visual margins identical (14px mobile / 12px desktop) with zero
                    horizontal shift when quota cards expand. */}
                <ScrollView
                    testID="account-menu-scroll"
                    showsVerticalScrollIndicator
                    style={[
                        { flexGrow: snapToDrawerTop ? 1 : 0, flexShrink: 1, minHeight: 0 },
                        Platform.OS === 'web' && ({ direction: 'rtl', overscrollBehavior: 'contain', ...uiStableGutter } as any),
                    ]}
                    contentContainerStyle={[
                        { paddingHorizontal: innerSidePad, paddingVertical: 0 },
                        Platform.OS === 'web' && ({
                            direction: 'ltr',
                            paddingLeft: `max(0px, calc(${innerSidePad}px - var(--lmc-scrollbar-lane, 0px)))`,
                            paddingRight: innerSidePad,
                        } as any),
                    ]}
                >
                {showQuota ? (
                    <AccountMenuQuotaSection tabTrackRadius={concentricTabTrackRadius} />
                ) : (
                    (currentAccount.role === 'member' || currentAccount.role === 'co_admin') && (
                        <MemberResourceCard
                            accountId={currentAccount.accountId ?? currentAccount.username ?? 'me'}
                            onOpenUsage={canOpenDashboard ? go(() => openUsage()) : undefined}
                        />
                    )
                )}
                <View style={styles.divider} />
                <YulorTierCard
                    style={{ marginBottom: 6 }}
                    onPress={go(() => { setTimeout(() => openYulorTierDialog(), 0); })}
                />
                {canOpenDashboard && (
                    <AccountMenuItem icon="analytics-outline" label={t('lmc.menu.usage')} onPress={go(() => openUsage())} page="/usage" />
                )}
                {canOpenLeaderboard && (
                    <AccountMenuItem icon="trophy-outline" label={t('lmc.leaderboard.tab')} onPress={go(() => openLeaderboard())} page="/leaderboard" />
                )}
                <AccountMenuItem icon="book-outline" label="Yulor Wiki" onPress={go(() => openWiki())} />
                {(community.communityPlazaEnabled || community.feedbackBoardEnabled) && (
                    <AccountMenuItem icon="chatbubbles-outline" label={t('lmc.feedback.menuTitle')} onPress={go(() => openFeedback())} badgeCount={canManageFeedback ? openFeedbackCount : 0} page="/community" />
                )}
                <AccountMenuItem icon="storefront-outline" label={t('lmc.settings.marketplace')} onPress={go(() => openMarketplace())} page="/marketplace" />
                {/* A single-account server has no memory of its own. */}
                {currentAccount.accountId !== null && (
                    <AccountMenuItem icon="albums-outline" label={t('lmc.memory.title')} onPress={go(() => openMemory())} page="/memory" />
                )}
                <AccountMenuItem icon="settings-outline" label={t('lmc.menu.settings')} onPress={open('general')} tourAnchor="account-menu-settings" page="/settings" />
                <View style={styles.divider} />
                <AccountMenuItem icon="log-out-outline" label={t('lmc.menu.signOut')} onPress={logout} destructive />
                </ScrollView>
        </>
    );

    // The modal layer centres its child; a full-viewport root keeps absolute coordinates matching measureInWindow.
    return (
        <View style={{ width: windowWidth, height }} pointerEvents="box-none">
            {nativeMotionStyle ? (
                <Animated.View ref={cardRef as any} testID="account-menu-card" style={[...cardPositionStyle, nativeMotionStyle]}>
                    {cardBody}
                </Animated.View>
            ) : (
                <View
                    ref={cardRef}
                    testID="account-menu-card"
                    pointerEvents={webMotionPhase === 'closing' ? 'none' : 'auto'}
                    {...(cardDataSet as any)}
                    style={cardPositionStyle}
                >
                    {cardBody}
                </View>
            )}
        </View>
    );
}

export function openAccountMenu(anchor: AccountMenuAnchor) {
    const current = useAccountMenu.getState().anchor;
    if (current && current.panelTop === undefined && anchor.panelTop === undefined) {
        useAccountMenu.getState().close();
        return;
    }
    useAccountMenu.getState().open(anchor);
}

/**
 * Hosts the popover above everything on desktop and mobile web:
 * - Phone flush drawer (`panelTop !== undefined`) uses a scrim + touch lock so iOS Safari
 *   never pans the page behind the drawer.
 * - Desktop web (`panelTop === undefined`) keeps the viewport layer `box-none` with no
 *   full-screen scrim so wheel/trackpad scrolling over the main content keeps working while
 *   the account menu is open, dismissing on outside `pointerdown` or `Escape`.
 */
export function AccountMenuLayer() {
    const anchor = useAccountMenu((s) => s.anchor);
    const close = useAccountMenu((s) => s.close);
    const lastAnchorRef = React.useRef<AccountMenuAnchor | null>(null);
    if (anchor) {
        lastAnchorRef.current = anchor;
    }

    // Web path: pure GPU CSS transitions anchored directly to the menu card.
    const webPresence = usePopoverPresence(Platform.OS === 'web' && Boolean(anchor), 145);

    // Native path: Reanimated timing applied directly to the card (not the full-screen wrapper).
    const [nativeShown, setNativeShown] = React.useState<AccountMenuAnchor | null>(null);
    const progress = useSharedValue(0);
    React.useEffect(() => {
        if (Platform.OS === 'web') return;
        if (anchor) {
            setNativeShown(anchor);
            progress.value = 0;
            progress.value = withTiming(1, { duration: 200, easing: Easing.out(Easing.cubic) });
        } else if (nativeShown) {
            progress.value = withTiming(0, { duration: 140, easing: Easing.in(Easing.cubic) }, (done) => { if (done) runOnJS(setNativeShown)(null); });
        }
    }, [anchor]);

    React.useEffect(() => {
        if (Platform.OS !== 'web' || !anchor || typeof document === 'undefined') return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.isComposing) return;
            // Escape also leaves a chat; this press only closes the menu.
            event.preventDefault();
            event.stopPropagation();
            close();
        };
        document.addEventListener('keydown', onKeyDown, true);
        return () => document.removeEventListener('keydown', onKeyDown, true);
    }, [anchor, close]);

    const webLayerRef = React.useRef<View>(null);
    const webCardRef = React.useRef<View>(null);
    const webActiveAnchor = anchor ?? lastAnchorRef.current;
    const isWebFlushDrawer = webActiveAnchor?.panelTop !== undefined;
    const webLayerMounted = Platform.OS === 'web' && webPresence.mounted;

    // Desktop web dismisses on outside pointerdown without blocking wheel/scroll over the page.
    React.useEffect(() => {
        if (Platform.OS !== 'web' || !anchor || anchor.panelTop !== undefined || typeof document === 'undefined') return;
        const eventName = typeof PointerEvent === 'function' ? 'pointerdown' : 'mousedown';
        const onOutsidePointerDown = (event: Event) => {
            const rawTarget = event.target as (Node & { parentElement?: Element | null }) | null;
            const cardEl = webCardRef.current as unknown as { contains?: (node: Node | null) => boolean } | null;
            if (cardEl && rawTarget && typeof cardEl.contains === 'function' && cardEl.contains(rawTarget)) {
                return;
            }
            const targetEl = rawTarget && 'closest' in rawTarget
                ? (rawTarget as unknown as Element)
                : rawTarget?.parentElement ?? null;
            // Let the trigger button's own onPress toggle the menu closed without double-firing.
            if (targetEl && typeof targetEl.closest === 'function' && targetEl.closest('[data-account-menu-trigger="true"]')) {
                return;
            }
            close();
        };
        document.addEventListener(eventName, onOutsidePointerDown, true);
        return () => document.removeEventListener(eventName, onOutsidePointerDown, true);
    }, [anchor, close]);

    // A drag on the menu (or phone drawer scrim) must not rubber-band the page behind it (iOS Safari).
    React.useEffect(() => {
        const target = (isWebFlushDrawer ? webLayerRef.current : webCardRef.current) as unknown as HTMLElement | null;
        if (!webLayerMounted || !target || typeof target.addEventListener !== 'function') return;
        return attachOverlayTouchLock(target);
    }, [webLayerMounted, isWebFlushDrawer]);

    const nativeFlush = Boolean((anchor ?? nativeShown)?.panelTop !== undefined);
    const nativeCardStyle = useAnimatedStyle(() => ({
        opacity: progress.value,
        transform: nativeFlush
            ? [{ translateY: (1 - progress.value) * 10 }]
            : [
                { translateY: (1 - progress.value) * 8 },
                { scale: 0.96 + progress.value * 0.04 },
            ],
    }));

    if (Platform.OS === 'web') {
        const activeAnchor = webActiveAnchor;
        if (!webPresence.mounted || !activeAnchor) return null;
        const closing = webPresence.phase === 'closing';
        return (
            <View
                ref={webLayerRef}
                testID="account-menu-web-layer"
                pointerEvents={closing ? 'none' : (isWebFlushDrawer ? 'auto' : 'box-none')}
                style={{ position: 'fixed' as any, top: 0, left: 0, right: 0, bottom: 0, zIndex: 3000 }}
            >
                {isWebFlushDrawer ? (
                    <Pressable
                        testID="account-menu-scrim"
                        interaction="none"
                        accessibilityRole="button"
                        accessibilityLabel={t('lmc.menu.close')}
                        onPress={close}
                        style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
                    />
                ) : null}
                <AccountMenu anchor={activeAnchor} onClose={close} webMotionPhase={webPresence.phase} cardRef={webCardRef} />
            </View>
        );
    }

    if (!nativeShown) return null;
    return (
        <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 3000 }}>
            <Pressable interaction="none" accessibilityRole="button" accessibilityLabel={t('lmc.menu.close')} onPress={close} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }} />
            <AccountMenu anchor={nativeShown} onClose={close} nativeMotionStyle={nativeCardStyle} />
        </View>
    );
}
