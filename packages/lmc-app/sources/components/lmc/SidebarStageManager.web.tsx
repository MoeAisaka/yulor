import * as React from 'react';
import { createPortal, flushSync } from 'react-dom';
import { View, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { usePathname } from 'expo-router';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { ProviderIcon } from '@/components/ProviderIcon';
import { SessionActionsPopover, type SessionActionsAnchor } from '@/components/SessionActionsPopover';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { useLayoutWindowDimensions } from '@/hooks/useLayoutWindowDimensions';
import { useNavigateToSession } from '@/hooks/useNavigateToSession';
import { SESSION_ROW_MENU_STYLE, useWebSecondaryContextMenu } from '@/hooks/useSessionRowMenu';
import { listArchiveRule } from '@/sync/sessionArchive';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { useAllMachines, useAllSessions, useSetting, useUnreadSessionIds } from '@/sync/storage';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { engineKeyForSession } from '@/utils/lmc/deviceEngineGroups';
import { collectWorkingHubIds } from '@/utils/lmc/hubWorkerActivity';
import { isNewTabGesture, openInNewTab, sessionTabPath } from '@/utils/lmc/openInNewTab';
import { describeLmcSessionStatus, type LmcSessionStatusLine } from '@/utils/lmc/sessionStatusLine';
import { selectStageManagerSessions, STAGE_MANAGER_SLOTS, type StageManagerItem } from '@/utils/lmc/stageManagerSessions';
import { isTouchInteraction, readEventPoint } from '@/utils/pointerEvents';
import { getSessionName } from '@/utils/sessionUtils';
import { DESKTOP_NAV_RAIL_WIDTH, DESKTOP_SIDEBAR_INSET, DESKTOP_SIDEBAR_RADIUS } from './desktopShell';
import { lmcPopoverRowSelected, lmcPopoverSurface, lmcSurfaceBorder } from './elevation';
import { lmcColors } from './lmcColors';
import { SessionStatusRing } from './SessionStatusRing';
import { useShellTheme } from './shellSkinContext';
import type { SidebarStageManagerProps } from './SidebarStageManager';

export const STAGE_LEAVE_MS = 180;

const THUMB_WIDTH = 38;
const THUMB_HEIGHT = 34;
/** Thumbnails and deck rows share one pitch, so a card opens level with its own thumbnail. */
const PITCH = 48;
const THUMB_LEFT = (DESKTOP_NAV_RAIL_WIDTH - THUMB_WIDTH) / 2;
/** Above and below the thumbnails: the space to the buttons, the hairline, and a little air inside it. */
const FRAME_MARGIN = 8;
const FRAME_PADDING = 3;
const FRAME = (FRAME_MARGIN + 1 + FRAME_PADDING) * 2;
const HAIRLINE_WIDTH = 28;
const DECK_GAP = 6;
const DECK_WIDTH = 252;
const DECK_HEADER = 34;
const DECK_FOOTER = 45;
const EDGE = 12;
const LONG_PRESS_DELAY_MS = 450;
// Covers SessionActionsPopover's 145ms fade-out before RNModal's ModalFocusTrap unmounts and restores focus.
const MODAL_FOCUS_RESTORE_GUARD_MS = 260;

const STYLE_ID = 'lmc-stage-manager-motion';
const EASING = 'cubic-bezier(.2,.8,.2,1)';

/** Only opacity and transform move, so opening the deck never lays anything out again; the blur behind it is one fixed strength. */
function installStageMotion() {
    if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
[data-lmc-stage-thumb]{transform:perspective(220px) rotateY(16deg);transform-origin:center;transition:transform 200ms ${EASING}}
[data-lmc-stage-strip="open"] [data-lmc-stage-thumb]{transform:perspective(220px) rotateY(6deg)}
[data-lmc-stage-deck]{-webkit-backdrop-filter:blur(16px);backdrop-filter:blur(16px);transform-origin:left center;transition:opacity 200ms ${EASING},transform 200ms ${EASING},visibility 0s}
[data-lmc-stage-deck="closed"]{opacity:0;transform:translateX(-10px) scale(.98);visibility:hidden;transition-delay:0s,0s,200ms}
html[data-lmc-motion="gentle"] :is([data-lmc-stage-deck],[data-lmc-stage-thumb]){transition-duration:140ms}
html[data-lmc-motion="gentle"] [data-lmc-stage-deck="closed"]{transform:none;transition-duration:140ms,140ms,0s;transition-delay:0s,0s,140ms}
html[data-lmc-motion="off"] [data-lmc-stage-deck]{transition:none;transform:none}
html[data-lmc-motion="off"] [data-lmc-stage-strip] [data-lmc-stage-thumb]{transition:none;transform:none}
@media(prefers-reduced-motion:reduce){[data-lmc-stage-deck],[data-lmc-stage-thumb]{transition:none!important;transform:none!important}}
`;
    document.head.appendChild(style);
}

const data = (dataSet: Record<string, string>) => ({ dataSet }) as object;
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The trailing column already has the time, so the second line does not repeat it. */
export function stageStatusText(line: LmcSessionStatusLine, tone: StageManagerItem['tone']): string {
    if (line.tone === 'attention') return line.text;
    if (line.tone === 'working') return line.text === t('lmc.status.working', { elapsed: line.trailing }) ? capitalize(t('lmc.ring.working')) : line.text;
    if (tone === 'working') return capitalize(t('lmc.ring.working'));
    if (tone === 'done') return capitalize(t('lmc.ring.doneUnread'));
    return capitalize(line.tone === 'offline' ? t('lmc.ring.disconnected') : t('lmc.ring.idle'));
}

/** How many thumbnails fit into the rail's free middle. */
export function stageSlots(maxHeight: number): number {
    return Math.max(0, Math.min(STAGE_MANAGER_SLOTS, Math.floor((maxHeight - FRAME) / PITCH)));
}

/** Level with the thumbnails where the window allows it, and always whole on screen. */
export function stageDeckTop(stripTop: number, count: number, windowHeight: number): number {
    const deckHeight = DECK_HEADER + count * PITCH + DECK_FOOTER;
    return Math.round(Math.max(EDGE, Math.min(stripTop - DECK_HEADER, windowHeight - deckHeight - EDGE)));
}

const asElement = (ref: React.RefObject<View | null>) => ref.current as unknown as HTMLElement | null;
const FOCUSABLE = 'button, [role="button"], [tabindex="0"]';
const focusablesIn = (root: ParentNode | null | undefined) => [...(root?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];

function useNow(open: boolean): number {
    const [now, setNow] = React.useState(() => Date.now());
    React.useEffect(() => {
        if (!open) return;
        setNow(Date.now());
        const timer = setInterval(() => setNow(Date.now()), 15_000);
        return () => clearInterval(timer);
    }, [open]);
    return now;
}

/**
 * The rail's middle: open sessions as tilted little windows. Hovering or focusing them opens a
 * floating deck beside the rail with their names and states.
 *
 * The deck hangs on `document.body`, clear of the rail and of whatever the page clips. It is out of
 * the page's own Tab order there, so the keys that lead into it and out again are handled here.
 */
export const SidebarStageManager = React.memo(function SidebarStageManager({ visible, maxHeight, onExpand }: SidebarStageManagerProps) {
    const { theme } = useUnistyles();
    // The strip stands on the rail's card; the deck hangs over the page and keeps the page's look.
    const railTheme = useShellTheme('sidebar');
    const colors = lmcColors(theme);
    const { height } = useLayoutWindowDimensions();
    const pathname = usePathname();
    const navigate = useNavigateToSession();
    const sessions = useAllSessions();
    const machines = useAllMachines({ includeOffline: true });
    const { accountId } = useCurrentLmcAccount();
    const unreadIds = useUnreadSessionIds();
    const lockedSessionIds = useSetting('lockedSessionIds');
    const [wanted, setWanted] = React.useState(false);
    const [stripTop, setStripTop] = React.useState(0);
    const [menu, setMenu] = React.useState<{ sessionId: string; anchor: SessionActionsAnchor | null } | null>(null);
    const menuOpen = menu?.anchor != null;
    const menuOpenRef = React.useRef(false);
    menuOpenRef.current = menuOpen;
    const menuCloserRef = React.useRef<(() => void) | null>(null);
    const menuOpenedByKeyboardRef = React.useRef(false);
    const suppressRestoreFocusUntilRef = React.useRef(0);
    const orderRef = React.useRef<string[]>([]);
    const stripRef = React.useRef<View>(null);
    const deckRef = React.useRef<View>(null);
    const leaveTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    // Set while the focus is put back on the strip by hand, which must not open the deck again.
    const returning = React.useRef(false);
    const zh = isChineseLanguage(getCurrentLanguage());

    const match = pathname.match(/^\/session\/([^/]+)/);
    const activeSessionId = match ? decodeURIComponent(match[1]) : null;
    const slots = stageSlots(maxHeight);
    const open = wanted && visible;
    const openRef = React.useRef(false);
    openRef.current = open;
    const now = useNow(open);
    const fresh = React.useMemo(() => (visible ? selectStageManagerSessions({
        sessions,
        activeSessionId,
        currentAccountId: accountId,
        lockedSessionIds,
        unreadIds,
        workingHubIds: collectWorkingHubIds(sessions),
        isArchived: listArchiveRule(machines),
        limit: slots,
        keepOrder: open ? orderRef.current : null,
    }) : null), [visible, sessions, machines, activeSessionId, accountId, lockedSessionIds, unreadIds, slots, open]);
    // Under the open sidebar nothing is sorted again; the last picture fades out with the rail.
    const lastRef = React.useRef<ReturnType<typeof selectStageManagerSessions>>({ items: [], overflowCount: 0 });
    React.useEffect(() => { if (fresh) lastRef.current = fresh; }, [fresh]);
    const { items, overflowCount } = fresh ?? lastRef.current;
    React.useEffect(() => { orderRef.current = items.map((item) => item.session.id); }, [items]);
    const shown = items.length > 0;

    const cancelLeave = React.useCallback(() => {
        if (leaveTimer.current) clearTimeout(leaveTimer.current);
        leaveTimer.current = null;
    }, []);
    const expand = React.useCallback(() => {
        cancelLeave();
        if (returning.current) return;
        setStripTop(asElement(stripRef)?.getBoundingClientRect().top ?? 0);
        setWanted(true);
    }, [cancelLeave]);
    const handleStripFocus = React.useCallback(() => {
        if (Date.now() < suppressRestoreFocusUntilRef.current) return;
        expand();
    }, [expand]);
    const collapse = React.useCallback(() => {
        cancelLeave();
        openRef.current = false;
        // A hidden card must not keep the focus, or the next key press would go to it.
        if (typeof document !== 'undefined' && asElement(deckRef)?.contains(document.activeElement)) {
            returning.current = true;
            asElement(stripRef)?.focus();
            returning.current = false;
        }
        setWanted(false);
    }, [cancelLeave]);
    const openSessionMenu = React.useCallback((
        sessionId: string,
        point: { x: number; y: number },
        closer: () => void,
        openedByKeyboard = false,
    ) => {
        cancelLeave();
        menuCloserRef.current = closer;
        menuOpenedByKeyboardRef.current = openedByKeyboard;
        menuOpenRef.current = true;
        setMenu({ sessionId, anchor: { type: 'point', x: point.x, y: point.y } });
    }, [cancelLeave]);
    const closeSessionMenuForRow = React.useCallback((sessionId: string, closer: () => void) => {
        if (menuCloserRef.current === closer) {
            menuCloserRef.current = null;
            menuOpenedByKeyboardRef.current = false;
            menuOpenRef.current = false;
        }
        setMenu((prev) => (prev?.sessionId === sessionId && prev.anchor ? { ...prev, anchor: null } : prev));
    }, []);
    const dismissSessionMenu = React.useCallback((alsoCollapse: boolean) => {
        const closer = menuCloserRef.current;
        menuCloserRef.current = null;
        menuOpenedByKeyboardRef.current = false;
        menuOpenRef.current = false;
        if (alsoCollapse) {
            suppressRestoreFocusUntilRef.current = Date.now() + MODAL_FOCUS_RESTORE_GUARD_MS;
        }
        if (closer) closer();
        else setMenu((prev) => (prev?.anchor ? { ...prev, anchor: null } : prev));
        // For keyboard-opened menus keeping the deck open, let RNModal's ModalFocusTrap
        // restore focus to the originating row when the 145ms fade completes.
        if (alsoCollapse) collapse();
    }, [collapse]);
    const handlePopoverClose = React.useCallback(() => {
        // RNModal listens for Escape on keyup while it fades out; ignore a duplicate close after keydown.
        if (!menuOpenRef.current) return;
        dismissSessionMenu(true);
    }, [dismissSessionMenu]);
    const onDeckFocus = React.useCallback(() => {
        if (openRef.current) return;
        // ModalFocusTrap can restore focus to a card inside the closed deck once the modal unmounts;
        // move focus back to the strip under the returning guard without reopening the deck.
        returning.current = true;
        asElement(stripRef)?.focus();
        returning.current = false;
    }, []);

    React.useEffect(installStageMotion, []);
    React.useEffect(() => cancelLeave, [cancelLeave]);
    React.useEffect(() => {
        if (!visible || !shown) {
            cancelLeave();
            if (menuOpenRef.current || menuCloserRef.current) {
                const closer = menuCloserRef.current;
                menuCloserRef.current = null;
                menuOpenedByKeyboardRef.current = false;
                menuOpenRef.current = false;
                closer?.();
            }
            setMenu(null);
            setWanted(false);
        }
    }, [visible, shown, cancelLeave]);
    React.useEffect(() => {
        if (!menu?.anchor) return;
        if (!items.some((item) => item.session.id === menu.sessionId)) {
            dismissSessionMenu(!menuOpenedByKeyboardRef.current);
        }
    }, [items, menu, dismissSessionMenu]);
    // The strip moves when the window or the number of thumbnails changes.
    React.useLayoutEffect(() => {
        if (open) setStripTop(asElement(stripRef)?.getBoundingClientRect().top ?? 0);
    }, [open, height, maxHeight, items.length]);
    React.useEffect(() => {
        if (!open && !menuOpen) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.isComposing) return;
            // The chat uses Escape too; close one overlay layer at a time.
            event.preventDefault();
            event.stopPropagation();
            if (menuOpenRef.current) {
                // Keyboard-opened menus dismiss one layer at a time and keep the deck open;
                // pointer-opened or closed-deck menus also collapse so the hover deck never strands open.
                dismissSessionMenu(!menuOpenedByKeyboardRef.current || !openRef.current);
                return;
            }
            collapse();
        };
        const onPointerDown = (event: Event) => {
            // While the session context menu is open above the deck, clicks belong to that menu.
            if (!openRef.current || menuOpenRef.current) return;
            const target = event.target as Node;
            if (!asElement(stripRef)?.contains(target) && !asElement(deckRef)?.contains(target)) collapse();
        };
        window.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('pointerdown', onPointerDown, true);
        return () => {
            window.removeEventListener('keydown', onKeyDown, true);
            window.removeEventListener('pointerdown', onPointerDown, true);
        };
    }, [open, menuOpen, collapse, dismissSessionMenu]);

    const openSession = React.useCallback((id: string, event: unknown) => {
        if (menuOpenRef.current) dismissSessionMenu(false);
        if (isNewTabGesture(event)) openInNewTab(sessionTabPath(id));
        else navigate(id);
        collapse();
    }, [navigate, collapse, dismissSessionMenu]);
    const openSessionNewTab = React.useCallback((id: string) => {
        if (menuOpenRef.current) dismissSessionMenu(false);
        openInNewTab(sessionTabPath(id));
        collapse();
    }, [collapse, dismissSessionMenu]);

    if (!shown) return null;

    const hoverProps = {
        onMouseEnter: (event: { buttons?: number }) => {
            // A button held down is a text selection or drag passing by, not a hover.
            if (!event?.buttons) {
                suppressRestoreFocusUntilRef.current = 0;
                expand();
            }
        },
        onMouseLeave: () => {
            if (menuOpenRef.current) return;
            cancelLeave();
            leaveTimer.current = setTimeout(collapse, STAGE_LEAVE_MS);
        },
        onBlur: (event: { relatedTarget?: EventTarget | null }) => {
            if (menuOpenRef.current) return;
            const next = event?.relatedTarget as Node | null | undefined;
            if (next && !asElement(stripRef)?.contains(next) && !asElement(deckRef)?.contains(next)) collapse();
        },
    };
    const onStripKeyDown = (event: React.KeyboardEvent) => {
        if (menuOpenRef.current) return;
        const enters = event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowRight' || event.key === 'ArrowDown'
            || (event.key === 'Tab' && !event.shiftKey && open);
        if (!enters) return;
        event.preventDefault();
        // A closed deck cannot take the focus until it has been drawn open.
        flushSync(expand);
        focusablesIn(asElement(deckRef))[0]?.focus();
    };
    const onDeckKeyDown = (event: React.KeyboardEvent) => {
        if (menuOpenRef.current) return;
        const rows = focusablesIn(asElement(deckRef));
        const at = rows.indexOf(document.activeElement as HTMLElement);
        if (at < 0) return;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            rows[(at + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length].focus();
        } else if (event.key === 'Tab' && event.shiftKey && at === 0) {
            event.preventDefault();
            asElement(stripRef)?.focus();
        } else if (event.key === 'Tab' && !event.shiftKey && at === rows.length - 1) {
            event.preventDefault();
            const strip = asElement(stripRef);
            const rail = focusablesIn(strip?.closest('[data-lmc-nav-rail]'));
            collapse();
            (strip ? rail[rail.indexOf(strip) + 1] : undefined)?.focus();
        }
    };
    const showAll = overflowCount > 0
        ? (zh ? `展开完整列表 · 还有 ${overflowCount} 个` : `Show full list · ${overflowCount} more`)
        : t('lmc.common.expandList');
    const name = zh ? '会话速览' : 'Sessions';
    const popover = lmcPopoverSurface(theme);
    const hairline = <View style={{ alignSelf: 'center', width: HAIRLINE_WIDTH, height: 1, backgroundColor: lmcColors(railTheme).border }} />;

    return (
        <>
            <View style={{ paddingVertical: FRAME_MARGIN }}>
                {hairline}
                <View
                    ref={stripRef}
                    testID="stage-manager"
                    accessibilityRole="button"
                    accessibilityLabel={name}
                    {...({ tabIndex: 0, 'aria-haspopup': 'true', 'aria-expanded': open, onFocus: handleStripFocus, onKeyDown: onStripKeyDown, ...hoverProps } as object)}
                    {...data({ lmcStageStrip: open ? 'open' : 'rest', yulorInteraction: 'none' })}
                    style={{ width: DESKTOP_NAV_RAIL_WIDTH, marginVertical: FRAME_PADDING, paddingLeft: THUMB_LEFT, borderRadius: 12 }}
                >
                    {items.map((item) => (
                        <StageThumb
                            key={item.session.id}
                            item={item}
                            menuOpen={menuOpen && menu?.sessionId === item.session.id}
                            onOpen={openSession}
                            onOpenNewTab={openSessionNewTab}
                            onOpenMenu={openSessionMenu}
                            onCloseMenu={closeSessionMenuForRow}
                        />
                    ))}
                </View>
                {hairline}
            </View>
            {visible && typeof document !== 'undefined' ? createPortal(
                // Starts at the rail's edge: the gap before the deck belongs to it, so the pointer never leaves on its way over.
                <View
                    testID="stage-manager-bridge"
                    pointerEvents={open ? 'auto' : 'none'}
                    {...(hoverProps as object)}
                    style={{ position: 'fixed' as 'absolute', zIndex: 1050, left: DESKTOP_NAV_RAIL_WIDTH, top: stageDeckTop(stripTop, items.length, height), paddingLeft: DECK_GAP }}
                >
                    <View
                        ref={deckRef}
                        testID="stage-manager-deck"
                        aria-hidden={!open}
                        {...({ role: 'group', 'aria-label': name, onFocus: onDeckFocus, onKeyDown: onDeckKeyDown } as object)}
                        {...data({ lmcStageDeck: open ? 'open' : 'closed' })}
                        style={[
                            popover as unknown as ViewStyle,
                            {
                                width: DECK_WIDTH, borderRadius: DESKTOP_SIDEBAR_RADIUS, paddingHorizontal: 7,
                                backgroundColor: `color-mix(in srgb, ${popover.backgroundColor} 84%, transparent)`,
                            },
                        ]}
                    >
                        {/* One pixel of each fixed height is the deck's own border. */}
                        <View style={{ height: DECK_HEADER - 1, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8 }}>
                            <Text style={{ fontSize: 12, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{name}</Text>
                        </View>
                        {items.map((item) => (
                            <StageCard
                                key={item.session.id}
                                item={item}
                                now={now}
                                menuOpen={menuOpen && menu?.sessionId === item.session.id}
                                onOpen={openSession}
                                onOpenNewTab={openSessionNewTab}
                                onOpenMenu={openSessionMenu}
                                onCloseMenu={closeSessionMenuForRow}
                            />
                        ))}
                        <View style={{ borderTopWidth: 1, borderTopColor: colors.border, height: DECK_FOOTER - 1, justifyContent: 'center' }}>
                            <Pressable
                                testID="stage-manager-expand"
                                accessibilityRole="button"
                                accessibilityLabel={showAll}
                                onPress={() => { collapse(); onExpand(); }}
                                style={{ height: 34, borderRadius: 9, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 8 }}
                            >
                                <View style={{ width: 24, alignItems: 'center' }}><Ionicons name="list-outline" size={15} color={theme.colors.textSecondary} /></View>
                                <Text numberOfLines={1} style={{ flex: 1, fontSize: 12, color: theme.colors.textSecondary }}>{showAll}</Text>
                            </Pressable>
                        </View>
                    </View>
                </View>,
                document.body,
            ) : null}
            {visible && menu ? (
                <SessionActionsPopover
                    anchor={menu.anchor}
                    onClose={handlePopoverClose}
                    sessionId={menu.sessionId}
                    visible={menuOpen}
                />
            ) : null}
        </>
    );
});

/**
 * A session as a tiny window: engine mark, two text lines and its live state. The mouse can press it
 * directly; keyboards and screen readers get the named card in the deck instead.
 */
const StageThumb = React.memo(function StageThumb({ item, menuOpen, onOpen, onOpenNewTab, onOpenMenu, onCloseMenu }: {
    item: StageManagerItem;
    menuOpen: boolean;
    onOpen: (id: string, event: unknown) => void;
    onOpenNewTab: (id: string) => void;
    onOpenMenu: (id: string, point: { x: number; y: number }, closer: () => void, openedByKeyboard?: boolean) => void;
    onCloseMenu: (id: string, closer: () => void) => void;
}) {
    const theme = useShellTheme('sidebar');
    const colors = lmcColors(theme);
    const { session, tone, active } = item;
    const live = tone === 'attention' || tone === 'working' || tone === 'done';
    const line = { height: 3, borderRadius: 2, backgroundColor: colors.idle } as const;
    const closeMenuRef = React.useRef<() => void>(() => {});
    const { closeMenu, contextHitOverlay, hoverMenuProps } = useWebSecondaryContextMenu({
        isOpen: menuOpen,
        onClose: () => onCloseMenu(session.id, closeMenuRef.current),
        onOpenAt: (point) => onOpenMenu(session.id, point, closeMenuRef.current, false),
    });
    closeMenuRef.current = closeMenu;
    return (
        <View
            testID={`stage-thumb-${session.id}`}
            aria-hidden
            {...({
                ...hoverMenuProps,
                onMouseDown: (event: any) => {
                    if ((event?.nativeEvent ?? event)?.button === 1) event.preventDefault?.();
                    (hoverMenuProps.onMouseDown as ((e: any) => void) | undefined)?.(event);
                },
                onAuxClick: (event: any) => {
                    (hoverMenuProps.onAuxClick as ((e: any) => void) | undefined)?.(event);
                    const ne = event?.nativeEvent ?? event;
                    if (ne?.button !== 1 || !isNewTabGesture(event)) return;
                    event.preventDefault?.();
                    onOpenNewTab(session.id);
                },
                onClick: (event: unknown) => {
                    const button = (event as { button?: number } | null)?.button;
                    if (typeof button === 'number' && button !== 0) return;
                    onOpen(session.id, event);
                },
            } as object)}
            style={[{ height: PITCH, width: THUMB_WIDTH, justifyContent: 'center', cursor: 'pointer' }, SESSION_ROW_MENU_STYLE]}
        >
            {active ? <View testID="stage-thumb-active" style={{ position: 'absolute', left: DESKTOP_SIDEBAR_INSET + 1 - THUMB_LEFT, width: 3, height: 20, borderTopRightRadius: 3, borderBottomRightRadius: 3, backgroundColor: colors.brandInk }} /> : null}
            <View
                {...data({ lmcStageThumb: 'true' })}
                style={[
                    { width: THUMB_WIDTH, height: THUMB_HEIGHT, borderRadius: 9, paddingHorizontal: 5, paddingVertical: 5, justifyContent: 'space-between', position: 'relative' },
                    lmcSurfaceBorder(theme) as ViewStyle,
                    // Frost without a live blur: there is only the rail's plain surface behind it.
                    { backgroundColor: `color-mix(in srgb, ${colors.subtle} 70%, ${theme.colors.surface})` } as object,
                    active || menuOpen ? { borderColor: colors.brandBorder } : null,
                ]}
            >
                {contextHitOverlay}
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                    <ProviderIcon kind={engineKeyForSession(session)} size={13} />
                    {live
                        ? <SessionStatusRing tone={tone} size={9} />
                        : <View style={{ width: 5, height: 5, borderRadius: 3, marginRight: 2, backgroundColor: tone === 'offline' ? colors.offline : colors.idle }} />}
                </View>
                <View style={{ gap: 2, opacity: 0.6 }}>
                    <View style={[line, { width: '100%' }]} />
                    <View style={[line, { width: '62%' }]} />
                </View>
            </View>
        </View>
    );
});

const StageCard = React.memo(function StageCard({ item, now, menuOpen, onOpen, onOpenNewTab, onOpenMenu, onCloseMenu }: {
    item: StageManagerItem;
    now: number;
    menuOpen: boolean;
    onOpen: (id: string, event: unknown) => void;
    onOpenNewTab: (id: string) => void;
    onOpenMenu: (id: string, point: { x: number; y: number }, closer: () => void, openedByKeyboard?: boolean) => void;
    onCloseMenu: (id: string, closer: () => void) => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { session, tone, unread, active } = item;
    const line = describeLmcSessionStatus(session, now);
    const title = getSessionName(session);
    const status = stageStatusText(line, tone);
    const reply = isChineseLanguage(getCurrentLanguage()) ? '待回复' : 'Reply';
    const isTouchRef = React.useRef(false);
    const closeMenuRef = React.useRef<() => void>(() => {});
    const pendingKeyboardOpenRef = React.useRef(false);
    const {
        armClickSuppression,
        closeMenu,
        contextHitOverlay,
        hoverMenuProps,
        lastPointerTypeRef,
        openMenuAt,
        pointRef,
    } = useWebSecondaryContextMenu({
        isOpen: menuOpen,
        onClose: () => onCloseMenu(session.id, closeMenuRef.current),
        onOpenAt: (point) => {
            const openedByKeyboard = pendingKeyboardOpenRef.current;
            pendingKeyboardOpenRef.current = false;
            onOpenMenu(session.id, point, closeMenuRef.current, openedByKeyboard);
        },
    });
    closeMenuRef.current = closeMenu;
    const handlePressIn = React.useCallback((event: any) => {
        const point = readEventPoint(event);
        if (point.x > 0 || point.y > 0) pointRef.current = point;
        isTouchRef.current = isTouchInteraction(event)
            || (lastPointerTypeRef.current !== null && lastPointerTypeRef.current !== 'mouse');
    }, [lastPointerTypeRef, pointRef]);
    const handleLongPress = React.useCallback(() => {
        if (!isTouchRef.current) return;
        armClickSuppression();
        openMenuAt(pointRef.current);
    }, [armClickSuppression, openMenuAt, pointRef]);
    const handleKeyDown = React.useCallback((event: React.KeyboardEvent<HTMLElement>) => {
        if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
        event.preventDefault();
        event.stopPropagation();
        const box = event.currentTarget.getBoundingClientRect();
        pendingKeyboardOpenRef.current = true;
        openMenuAt({ x: Math.round(box.right - 8), y: Math.round(box.top + box.height / 2) });
    }, [openMenuAt]);
    const handleMouseDown = React.useCallback((event: any) => {
        if ((event?.nativeEvent ?? event)?.button === 1) event.preventDefault?.();
        (hoverMenuProps.onMouseDown as ((e: any) => void) | undefined)?.(event);
    }, [hoverMenuProps.onMouseDown]);
    const handleAuxClick = React.useCallback((event: any) => {
        (hoverMenuProps.onAuxClick as ((e: any) => void) | undefined)?.(event);
        const ne = event?.nativeEvent ?? event;
        if (ne?.button !== 1 || !isNewTabGesture(event)) return;
        event.preventDefault?.();
        onOpenNewTab(session.id);
    }, [hoverMenuProps.onAuxClick, onOpenNewTab, session.id]);
    return (
        <Pressable
            testID={`stage-card-${session.id}`}
            accessibilityRole="button"
            accessibilityLabel={`${title}, ${status}`}
            aria-current={active ? 'page' : undefined}
            onPress={(event) => onOpen(session.id, event)}
            onPressIn={handlePressIn}
            onLongPress={handleLongPress}
            delayLongPress={LONG_PRESS_DELAY_MS}
            {...({ ...hoverMenuProps, onMouseDown: handleMouseDown, onAuxClick: handleAuxClick, onKeyDown: handleKeyDown } as object)}
            style={[
                { height: PITCH - 2, marginVertical: 1, borderRadius: 11, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 8, backgroundColor: active || menuOpen ? lmcPopoverRowSelected(theme) : undefined },
                SESSION_ROW_MENU_STYLE,
            ]}
        >
            {contextHitOverlay}
            <View style={{ width: 24, alignItems: 'center' }}><ProviderIcon kind={engineKeyForSession(session)} size={18} /></View>
            <View style={{ flex: 1, minWidth: 0 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default(unread || active ? 'semiBold' : 'regular') }}>{title}</Text>
                    {unread ? <View testID="stage-card-unread" style={{ width: 6, height: 6, borderRadius: 3, flexShrink: 0, backgroundColor: theme.colors.status.connected }} /> : null}
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                    <SessionStatusRing tone={tone} size={9} />
                    <Text numberOfLines={1} style={{ flex: 1, fontSize: 11, lineHeight: 15, color: theme.colors.textSecondary }}>{status}</Text>
                </View>
            </View>
            {line.needsReply ? (
                <View testID="stage-card-reply" style={{ height: 20, borderRadius: 10, paddingHorizontal: 7, justifyContent: 'center', backgroundColor: colors.attentionSoft }}>
                    <Text style={{ fontSize: 11, color: colors.attention, ...Typography.default('semiBold') }}>{reply}</Text>
                </View>
            ) : (
                <Text style={{ fontSize: 11, color: colors.tertiary }}>{line.trailing}</Text>
            )}
        </Pressable>
    );
});
