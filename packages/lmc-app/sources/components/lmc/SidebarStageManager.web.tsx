import * as React from 'react';
import { View, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { usePathname, useRouter } from 'expo-router';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { ProviderIcon } from '@/components/ProviderIcon';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { useLayoutWindowDimensions } from '@/hooks/useLayoutWindowDimensions';
import { useNavigateToSession } from '@/hooks/useNavigateToSession';
import { listArchiveRule } from '@/sync/sessionArchive';
import { useAllMachines, useAllSessions, useLocalSetting, useSetting, useSettingMutable, useUnreadSessionIds } from '@/sync/storage';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { engineKeyForSession } from '@/utils/lmc/deviceEngineGroups';
import { collectWorkingHubIds } from '@/utils/lmc/hubWorkerActivity';
import { isNewTabGesture, NEW_SESSION_PATH, openInNewTab, sessionTabPath } from '@/utils/lmc/openInNewTab';
import { describeLmcSessionStatus, type LmcSessionStatusLine } from '@/utils/lmc/sessionStatusLine';
import { selectStageManagerSessions, STAGE_MANAGER_SLOTS, type StageManagerItem } from '@/utils/lmc/stageManagerSessions';
import { getSessionName } from '@/utils/sessionUtils';
import { runSidebarTransition } from '@/utils/sidebarMotion';
import { lmcPopoverRowSelected, lmcPopoverSurface, lmcSurfaceBorder } from './elevation';
import { lmcColors } from './lmcColors';
import { SessionStatusRing } from './SessionStatusRing';
import type { SidebarStageManagerProps } from './SidebarStageManager';

export const STAGE_MIN_WIDTH = 960;
export const STAGE_LEAVE_MS = 180;

const THUMB_WIDTH = 48;
const THUMB_HEIGHT = 38;
/** Thumbnails and deck rows share one pitch, so a card opens level with its own thumbnail. */
const PITCH = 48;
const RAIL_LEFT = 8;
const RAIL_WIDTH = RAIL_LEFT + THUMB_WIDTH + 4;
/** Chat text never starts closer to the edge than this, so the tucked rail covers none of it. */
const TUCKED_WIDTH = 12;
/** From the message box's text to the edge of its card, which the chat text lines up with. */
const COMPOSER_INSET = 14;
const DECK_WIDTH = 252;
const DECK_HEADER = 34;
const DECK_FOOTER = 45;
const EDGE = 12;

const STYLE_ID = 'lmc-stage-manager-motion';
const EASING = 'cubic-bezier(.2,.8,.2,1)';

/** Only opacity and transform move, so opening the deck never lays the chat out again. */
function installStageMotion() {
    if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
[data-lmc-stage-rail]{transition:opacity 200ms ${EASING},transform 200ms ${EASING}}
[data-lmc-stage-rail="away"]{opacity:0;transform:translateX(10px)}
[data-lmc-stage-thumb]{transform:perspective(220px) rotateY(16deg);transform-origin:left center}
[data-lmc-stage-deck]{transform-origin:left center;transition:opacity 200ms ${EASING},transform 200ms ${EASING}}
[data-lmc-stage-deck="closed"]{opacity:0;transform:translateX(-14px) scale(.97)}
[data-lmc-stage-deck="open"]{-webkit-backdrop-filter:blur(24px) saturate(1.4);backdrop-filter:blur(24px) saturate(1.4)}
html[data-lmc-motion="off"] :is([data-lmc-stage-rail],[data-lmc-stage-deck]){transition:none;transform:none}
html[data-lmc-motion="off"] [data-lmc-stage-thumb]{transform:none}
@media(prefers-reduced-motion:reduce){[data-lmc-stage-rail],[data-lmc-stage-deck]{transition:none!important;transform:none!important}[data-lmc-stage-thumb]{transform:none!important}}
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

/** How many windows fit between the header and the bottom edge, deck chrome included. */
export function stageSlots(availableHeight: number): number {
    const rows = Math.floor((availableHeight - DECK_HEADER - DECK_FOOTER - EDGE * 2) / PITCH) - 1;
    return Math.max(0, Math.min(STAGE_MANAGER_SLOTS, rows));
}

/** The message box on screen that sits furthest left; hidden screens in the stack do not count. */
function findComposer(): HTMLElement | null {
    return [...document.querySelectorAll<HTMLElement>('textarea[data-lmc-text-input]')]
        .filter((node) => node.offsetWidth > 0 && !node.closest('[aria-hidden="true"]'))
        .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)[0] ?? null;
}

/**
 * True when the space left of the chat is too narrow for thumbnails: a split
 * view, an open side panel, or a small window. A chat counts as narrow until it
 * has been measured, so the rail never lands on text; other pages are centred.
 */
function useNarrowGutter(pathname: string, width: number, enabled: boolean): boolean {
    const splitSessionId = useLocalSetting('splitSessionId');
    const inSession = pathname.startsWith('/session/');
    const [narrow, setNarrow] = React.useState(inSession);
    React.useEffect(() => {
        if (!inSession) { setNarrow(false); return; }
        if (!enabled) return;
        let observer: ResizeObserver | null = null;
        let tries = 0;
        const attach = () => {
            const composer = findComposer();
            if (!composer) {
                if (++tries >= 12) { clearInterval(timer); setNarrow(true); }
                return;
            }
            clearInterval(timer);
            const measure = () => {
                if (composer.offsetWidth > 0) setNarrow(composer.getBoundingClientRect().left - COMPOSER_INSET < RAIL_WIDTH);
            };
            measure();
            if (typeof ResizeObserver === 'undefined') return;
            observer = new ResizeObserver(measure);
            observer.observe(composer);
            // The card stops growing at its maximum width; past that only the pane around it changes size.
            let pane = composer.parentElement;
            while (pane?.parentElement && pane.getBoundingClientRect().left > 1) pane = pane.parentElement;
            if (pane) observer.observe(pane);
        };
        const timer = setInterval(attach, 250);
        attach();
        return () => { clearInterval(timer); observer?.disconnect(); };
    }, [pathname, inSession, width, splitSessionId, enabled]);
    return narrow;
}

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
 * The collapsed sidebar's stage: small session windows on the left edge that
 * open into a floating deck on hover or keyboard focus.
 *
 * The deck stays mounted while hidden so Tab can reach it, and the rail is only
 * its picture: hovering opens the deck under the pointer before a click lands.
 */
export const SidebarStageManager = React.memo(function SidebarStageManager({ topInset }: SidebarStageManagerProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { width, height } = useLayoutWindowDimensions();
    const router = useRouter();
    const pathname = usePathname();
    const navigate = useNavigateToSession();
    const sessions = useAllSessions();
    const machines = useAllMachines({ includeOffline: true });
    const unreadIds = useUnreadSessionIds();
    const lockedSessionIds = useSetting('lockedSessionIds');
    const [, setZenMode] = useSettingMutable('zenMode');
    const [open, setOpen] = React.useState(false);
    const now = useNow(open);
    const orderRef = React.useRef<string[]>([]);
    const stackRef = React.useRef<View>(null);
    const leaveTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const zh = isChineseLanguage(getCurrentLanguage());

    const match = pathname.match(/^\/session\/([^/]+)/);
    const activeSessionId = match ? decodeURIComponent(match[1]) : null;
    const slots = stageSlots(height - topInset);
    const { items, overflowCount } = React.useMemo(() => selectStageManagerSessions({
        sessions,
        activeSessionId,
        lockedSessionIds,
        unreadIds,
        workingHubIds: collectWorkingHubIds(sessions),
        isArchived: listArchiveRule(machines),
        limit: slots,
        keepOrder: open ? orderRef.current : null,
    }), [sessions, machines, activeSessionId, lockedSessionIds, unreadIds, slots, open]);
    React.useEffect(() => { orderRef.current = items.map((item) => item.session.id); }, [items]);
    const shown = width >= STAGE_MIN_WIDTH && items.length > 0;
    const tucked = useNarrowGutter(pathname, width, shown);

    const cancelLeave = React.useCallback(() => {
        if (leaveTimer.current) clearTimeout(leaveTimer.current);
        leaveTimer.current = null;
    }, []);
    const expand = React.useCallback(() => { cancelLeave(); setOpen(true); }, [cancelLeave]);
    const collapse = React.useCallback(() => {
        cancelLeave();
        // A hidden card must not keep the focus, or the next key press would go to it.
        const stack = stackRef.current as unknown as HTMLElement | null;
        const focused = typeof document === 'undefined' ? null : document.activeElement as HTMLElement | null;
        if (focused && stack?.contains?.(focused)) focused.blur();
        setOpen(false);
    }, [cancelLeave]);

    React.useEffect(installStageMotion, []);
    React.useEffect(() => cancelLeave, [cancelLeave]);
    React.useEffect(() => { if (!shown) setOpen(false); }, [shown]);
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
            const stack = stackRef.current as unknown as HTMLElement | null;
            if (!stack?.contains?.(event.target as Node)) collapse();
        };
        window.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('pointerdown', onPointerDown, true);
        return () => {
            window.removeEventListener('keydown', onKeyDown, true);
            window.removeEventListener('pointerdown', onPointerDown, true);
        };
    }, [open, collapse]);

    if (!shown) return null;

    const stackHeight = (items.length + 1) * PITCH;
    const top = topInset + Math.max(DECK_HEADER + EDGE, Math.round((height - topInset - stackHeight) / 2));
    const hoverProps = {
        onMouseEnter: (event: { buttons?: number }) => {
            // A button held down is a text selection or drag passing by, not a hover.
            if (!event?.buttons) expand();
        },
        onMouseLeave: () => {
            cancelLeave();
            leaveTimer.current = setTimeout(collapse, STAGE_LEAVE_MS);
        },
        onFocus: expand,
        onBlur: (event: { relatedTarget?: EventTarget | null; currentTarget?: unknown }) => {
            const next = event?.relatedTarget as Node | null | undefined;
            if (next && !(event.currentTarget as HTMLElement | null)?.contains?.(next)) collapse();
        },
    };
    const newSession = t('lmc.list.newSession');
    const showAll = overflowCount > 0
        ? (zh ? `展开完整列表 · 还有 ${overflowCount} 个` : `Show full list · ${overflowCount} more`)
        : t('lmc.common.expandList');
    const popover = lmcPopoverSurface(theme);

    return (
        <View
            pointerEvents="box-none"
            style={{ position: 'absolute', top: `calc(var(--lmc-session-header-offset, 0px) + ${top}px)` as any, left: 0, width: tucked ? TUCKED_WIDTH : RAIL_WIDTH, height: stackHeight, zIndex: 1050 }}
        >
            <View
                ref={stackRef}
                testID="stage-manager"
                accessibilityLabel={zh ? '会话速览' : 'Session stage'}
                {...(hoverProps as object)}
                style={{ width: '100%', height: '100%' }}
            >
                <View testID="stage-manager-rail" aria-hidden {...data({ lmcStageRail: open ? 'away' : 'rest' })} style={{ paddingLeft: tucked ? 0 : RAIL_LEFT }}>
                    {items.map((item) => (tucked ? <StageTick key={item.session.id} item={item} /> : <StageThumb key={item.session.id} item={item} />))}
                    {tucked ? null : <View style={{ width: THUMB_WIDTH, height: PITCH, alignItems: 'center', justifyContent: 'center' }}>
                        <View style={{ width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.subtle }}>
                            <Ionicons name="add" size={16} color={theme.colors.textSecondary} />
                        </View>
                    </View>}
                </View>
                <View
                    testID="stage-manager-deck"
                    pointerEvents={open ? 'auto' : 'none'}
                    {...data({ lmcStageDeck: open ? 'open' : 'closed' })}
                    style={[
                        popover as unknown as ViewStyle,
                        {
                            position: 'absolute', left: RAIL_LEFT, top: -DECK_HEADER, width: DECK_WIDTH, borderRadius: 16, paddingHorizontal: 5,
                            backgroundColor: `color-mix(in srgb, ${popover.backgroundColor} 84%, transparent)`,
                        },
                    ]}
                >
                    {/* One pixel of each fixed height is the deck's own border. */}
                    <View style={{ height: DECK_HEADER - 1, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8 }}>
                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{zh ? '会话速览' : 'Sessions'}</Text>
                    </View>
                    {items.map((item) => (
                        <StageCard
                            key={item.session.id}
                            item={item}
                            now={now}
                            onOpen={(event) => {
                                if (isNewTabGesture(event)) openInNewTab(sessionTabPath(item.session.id));
                                else navigate(item.session.id);
                                collapse();
                            }}
                        />
                    ))}
                    <Pressable
                        testID="stage-manager-new"
                        accessibilityRole="button"
                        accessibilityLabel={newSession}
                        onPress={(event) => {
                            if (isNewTabGesture(event)) openInNewTab(NEW_SESSION_PATH);
                            else router.navigate(NEW_SESSION_PATH);
                            collapse();
                        }}
                        style={{ height: PITCH - 2, marginVertical: 1, borderRadius: 11, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 8 }}
                    >
                        <View style={{ width: 24, alignItems: 'center' }}><Ionicons name="add" size={18} color={theme.colors.text} /></View>
                        <Text numberOfLines={1} style={{ flex: 1, fontSize: 13, color: theme.colors.text }}>{newSession}</Text>
                    </Pressable>
                    <View style={{ borderTopWidth: 1, borderTopColor: colors.border, height: DECK_FOOTER - 1, justifyContent: 'center' }}>
                        <Pressable
                            testID="stage-manager-expand"
                            accessibilityRole="button"
                            accessibilityLabel={showAll}
                            onPress={() => { collapse(); runSidebarTransition(() => setZenMode(false)); }}
                            style={{ height: 34, borderRadius: 9, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 8 }}
                        >
                            <View style={{ width: 24, alignItems: 'center' }}><Ionicons name="list-outline" size={15} color={theme.colors.textSecondary} /></View>
                            <Text numberOfLines={1} style={{ flex: 1, fontSize: 12, color: theme.colors.textSecondary }}>{showAll}</Text>
                        </Pressable>
                    </View>
                </View>
            </View>
        </View>
    );
});

/** The same session where there is no room for a window: a short bar in its state colour. */
const StageTick = React.memo(function StageTick({ item: { session, tone, active } }: { item: StageManagerItem }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const color = tone === 'attention' ? colors.attention
        : tone === 'working' ? colors.working
            : tone === 'done' ? theme.colors.status.connected
                : active ? colors.brandInk : colors.idle;
    return (
        <View testID={`stage-tick-${session.id}`} style={{ height: PITCH, justifyContent: 'center' }}>
            <View style={{ marginLeft: 3, width: 4, height: active ? 28 : 16, borderRadius: 2, backgroundColor: color }} />
        </View>
    );
});

/** A session as a tiny window: engine mark, two text lines and its live state. */
const StageThumb = React.memo(function StageThumb({ item }: { item: StageManagerItem }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { session, tone, active } = item;
    const live = tone === 'attention' || tone === 'working' || tone === 'done';
    const line = { height: 3, borderRadius: 2, backgroundColor: colors.idle } as const;
    return (
        <View testID={`stage-thumb-${session.id}`} style={{ height: PITCH, justifyContent: 'center' }}>
            {active ? <View testID="stage-thumb-active" style={{ position: 'absolute', left: -RAIL_LEFT, width: 3, height: 20, borderTopRightRadius: 3, borderBottomRightRadius: 3, backgroundColor: colors.brandInk }} /> : null}
            <View
                {...data({ lmcStageThumb: 'true' })}
                style={[
                    { width: THUMB_WIDTH, height: THUMB_HEIGHT, borderRadius: 9, paddingHorizontal: 7, paddingVertical: 6, justifyContent: 'space-between' },
                    lmcSurfaceBorder(theme) as ViewStyle,
                    { backgroundColor: `color-mix(in srgb, ${theme.colors.surface} 72%, transparent)`, backdropFilter: 'blur(10px)', WebkitBackdropFilter: 'blur(10px)' } as object,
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

const StageCard = React.memo(function StageCard({ item, now, onOpen }: { item: StageManagerItem; now: number; onOpen: (event: unknown) => void }) {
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
            onPress={onOpen}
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
