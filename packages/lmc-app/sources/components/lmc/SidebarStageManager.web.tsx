import * as React from 'react';
import { createPortal, flushSync } from 'react-dom';
import { View, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { usePathname } from 'expo-router';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { ProviderIcon } from '@/components/ProviderIcon';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { useLayoutWindowDimensions } from '@/hooks/useLayoutWindowDimensions';
import { useNavigateToSession } from '@/hooks/useNavigateToSession';
import { listArchiveRule } from '@/sync/sessionArchive';
import { useAllMachines, useAllSessions, useSetting, useUnreadSessionIds } from '@/sync/storage';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { engineKeyForSession } from '@/utils/lmc/deviceEngineGroups';
import { collectWorkingHubIds } from '@/utils/lmc/hubWorkerActivity';
import { isNewTabGesture, openInNewTab, sessionTabPath } from '@/utils/lmc/openInNewTab';
import { describeLmcSessionStatus, type LmcSessionStatusLine } from '@/utils/lmc/sessionStatusLine';
import { selectStageManagerSessions, STAGE_MANAGER_SLOTS, type StageManagerItem } from '@/utils/lmc/stageManagerSessions';
import { getSessionName } from '@/utils/sessionUtils';
import { DESKTOP_NAV_RAIL_WIDTH } from './desktopShell';
import { lmcPopoverRowSelected, lmcPopoverSurface, lmcSurfaceBorder } from './elevation';
import { lmcColors } from './lmcColors';
import { SessionStatusRing } from './SessionStatusRing';
import type { SidebarStageManagerProps } from './SidebarStageManager';

export const STAGE_LEAVE_MS = 180;

const THUMB_WIDTH = 48;
const THUMB_HEIGHT = 38;
/** Thumbnails and deck rows share one pitch, so a card opens level with its own thumbnail. */
const PITCH = 48;
const THUMB_LEFT = (DESKTOP_NAV_RAIL_WIDTH - THUMB_WIDTH) / 2;
/** Above and below the thumbnails: the space to the buttons, the hairline, and a little air inside it. */
const FRAME_MARGIN = 8;
const FRAME_PADDING = 3;
const FRAME = (FRAME_MARGIN + 1 + FRAME_PADDING) * 2;
const HAIRLINE_WIDTH = 32;
const DECK_GAP = 6;
const DECK_WIDTH = 252;
const DECK_HEADER = 34;
const DECK_FOOTER = 45;
const EDGE = 12;

const STYLE_ID = 'lmc-stage-manager-motion';
const EASING = 'cubic-bezier(.2,.8,.2,1)';

/** Only opacity and transform move, so opening the deck never lays anything out again. */
function installStageMotion() {
    if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
[data-lmc-stage-thumb]{transform:perspective(220px) rotateY(16deg);transform-origin:center;transition:transform 200ms ${EASING}}
[data-lmc-stage-strip="open"] [data-lmc-stage-thumb]{transform:perspective(220px) rotateY(6deg)}
[data-lmc-stage-deck]{transform-origin:left center;transition:opacity 200ms ${EASING},transform 200ms ${EASING},visibility 0s}
[data-lmc-stage-deck="closed"]{opacity:0;transform:translateX(-10px) scale(.98);visibility:hidden;transition-delay:0s,0s,200ms}
[data-lmc-stage-deck="open"]{-webkit-backdrop-filter:blur(24px) saturate(1.4);backdrop-filter:blur(24px) saturate(1.4)}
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
    const colors = lmcColors(theme);
    const { height } = useLayoutWindowDimensions();
    const pathname = usePathname();
    const navigate = useNavigateToSession();
    const sessions = useAllSessions();
    const machines = useAllMachines({ includeOffline: true });
    const unreadIds = useUnreadSessionIds();
    const lockedSessionIds = useSetting('lockedSessionIds');
    const [wanted, setWanted] = React.useState(false);
    const [stripTop, setStripTop] = React.useState(0);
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
    const now = useNow(open);
    const fresh = React.useMemo(() => (visible ? selectStageManagerSessions({
        sessions,
        activeSessionId,
        lockedSessionIds,
        unreadIds,
        workingHubIds: collectWorkingHubIds(sessions),
        isArchived: listArchiveRule(machines),
        limit: slots,
        keepOrder: open ? orderRef.current : null,
    }) : null), [visible, sessions, machines, activeSessionId, lockedSessionIds, unreadIds, slots, open]);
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
    const collapse = React.useCallback(() => {
        cancelLeave();
        // A hidden card must not keep the focus, or the next key press would go to it.
        if (typeof document !== 'undefined' && asElement(deckRef)?.contains(document.activeElement)) {
            returning.current = true;
            asElement(stripRef)?.focus();
            returning.current = false;
        }
        setWanted(false);
    }, [cancelLeave]);

    React.useEffect(installStageMotion, []);
    React.useEffect(() => cancelLeave, [cancelLeave]);
    React.useEffect(() => { if (!visible || !shown) { cancelLeave(); setWanted(false); } }, [visible, shown, cancelLeave]);
    // The strip moves when the window or the number of thumbnails changes.
    React.useLayoutEffect(() => {
        if (open) setStripTop(asElement(stripRef)?.getBoundingClientRect().top ?? 0);
    }, [open, height, maxHeight, items.length]);
    React.useEffect(() => {
        if (!open) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.isComposing) return;
            // The chat uses Escape too; this press only closes the deck.
            event.preventDefault();
            event.stopPropagation();
            collapse();
        };
        const onPointerDown = (event: Event) => {
            const target = event.target as Node;
            if (!asElement(stripRef)?.contains(target) && !asElement(deckRef)?.contains(target)) collapse();
        };
        window.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('pointerdown', onPointerDown, true);
        return () => {
            window.removeEventListener('keydown', onKeyDown, true);
            window.removeEventListener('pointerdown', onPointerDown, true);
        };
    }, [open, collapse]);

    const openSession = React.useCallback((id: string, event: unknown) => {
        if (isNewTabGesture(event)) openInNewTab(sessionTabPath(id));
        else navigate(id);
        collapse();
    }, [navigate, collapse]);

    if (!shown) return null;

    const hoverProps = {
        onMouseEnter: (event: { buttons?: number }) => {
            // A button held down is a text selection or drag passing by, not a hover.
            if (!event?.buttons) expand();
        },
        onMouseLeave: () => {
            cancelLeave();
            leaveTimer.current = setTimeout(collapse, STAGE_LEAVE_MS);
        },
        onBlur: (event: { relatedTarget?: EventTarget | null }) => {
            const next = event?.relatedTarget as Node | null | undefined;
            if (next && !asElement(stripRef)?.contains(next) && !asElement(deckRef)?.contains(next)) collapse();
        },
    };
    const onStripKeyDown = (event: React.KeyboardEvent) => {
        const enters = event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowRight' || event.key === 'ArrowDown'
            || (event.key === 'Tab' && !event.shiftKey && open);
        if (!enters) return;
        event.preventDefault();
        // A closed deck cannot take the focus until it has been drawn open.
        flushSync(expand);
        focusablesIn(asElement(deckRef))[0]?.focus();
    };
    const onDeckKeyDown = (event: React.KeyboardEvent) => {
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
    const hairline = <View style={{ alignSelf: 'center', width: HAIRLINE_WIDTH, height: 1, backgroundColor: colors.border }} />;

    return (
        <>
            <View style={{ paddingVertical: FRAME_MARGIN }}>
                {hairline}
                <View
                    ref={stripRef}
                    testID="stage-manager"
                    accessibilityRole="button"
                    accessibilityLabel={name}
                    {...({ tabIndex: 0, 'aria-haspopup': 'true', 'aria-expanded': open, onFocus: expand, onKeyDown: onStripKeyDown, ...hoverProps } as object)}
                    {...data({ lmcStageStrip: open ? 'open' : 'rest', yulorInteraction: 'none' })}
                    style={{ width: DESKTOP_NAV_RAIL_WIDTH, marginVertical: FRAME_PADDING, paddingLeft: THUMB_LEFT, borderRadius: 12 }}
                >
                    {items.map((item) => <StageThumb key={item.session.id} item={item} onOpen={openSession} />)}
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
                        {...({ role: 'group', 'aria-label': name, onKeyDown: onDeckKeyDown } as object)}
                        {...data({ lmcStageDeck: open ? 'open' : 'closed' })}
                        style={[
                            popover as unknown as ViewStyle,
                            {
                                width: DECK_WIDTH, borderRadius: 16, paddingHorizontal: 5,
                                backgroundColor: `color-mix(in srgb, ${popover.backgroundColor} 84%, transparent)`,
                            },
                        ]}
                    >
                        {/* One pixel of each fixed height is the deck's own border. */}
                        <View style={{ height: DECK_HEADER - 1, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8 }}>
                            <Text style={{ fontSize: 12, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{name}</Text>
                        </View>
                        {items.map((item) => <StageCard key={item.session.id} item={item} now={now} onOpen={openSession} />)}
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
        </>
    );
});

/**
 * A session as a tiny window: engine mark, two text lines and its live state. The mouse can press it
 * directly; keyboards and screen readers get the named card in the deck instead.
 */
const StageThumb = React.memo(function StageThumb({ item, onOpen }: { item: StageManagerItem; onOpen: (id: string, event: unknown) => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { session, tone, active } = item;
    const live = tone === 'attention' || tone === 'working' || tone === 'done';
    const line = { height: 3, borderRadius: 2, backgroundColor: colors.idle } as const;
    return (
        <View
            testID={`stage-thumb-${session.id}`}
            aria-hidden
            {...({ onClick: (event: unknown) => onOpen(session.id, event) } as object)}
            style={{ height: PITCH, width: THUMB_WIDTH, justifyContent: 'center', cursor: 'pointer' }}
        >
            {active ? <View testID="stage-thumb-active" style={{ position: 'absolute', left: -THUMB_LEFT, width: 3, height: 20, borderTopRightRadius: 3, borderBottomRightRadius: 3, backgroundColor: colors.brandInk }} /> : null}
            <View
                {...data({ lmcStageThumb: 'true' })}
                style={[
                    { width: THUMB_WIDTH, height: THUMB_HEIGHT, borderRadius: 9, paddingHorizontal: 7, paddingVertical: 6, justifyContent: 'space-between' },
                    lmcSurfaceBorder(theme) as ViewStyle,
                    // Frost without a live blur: there is only the rail's plain surface behind it.
                    { backgroundColor: `color-mix(in srgb, ${colors.subtle} 70%, ${theme.colors.surface})` } as object,
                    active ? { borderColor: colors.brandBorder } : null,
                ]}
            >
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

const StageCard = React.memo(function StageCard({ item, now, onOpen }: { item: StageManagerItem; now: number; onOpen: (id: string, event: unknown) => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { session, tone, unread, active } = item;
    const line = describeLmcSessionStatus(session, now);
    const title = getSessionName(session);
    const status = stageStatusText(line, tone);
    const reply = isChineseLanguage(getCurrentLanguage()) ? '待回复' : 'Reply';
    return (
        <Pressable
            testID={`stage-card-${session.id}`}
            accessibilityRole="button"
            accessibilityLabel={`${title}, ${status}`}
            aria-current={active ? 'page' : undefined}
            onPress={(event) => onOpen(session.id, event)}
            style={{ height: PITCH - 2, marginVertical: 1, borderRadius: 11, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 8, backgroundColor: active ? lmcPopoverRowSelected(theme) : undefined }}
        >
            {active ? <View testID="stage-card-active" style={{ position: 'absolute', left: 0, width: 3, height: 20, borderRadius: 2, backgroundColor: colors.brandInk }} /> : null}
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
