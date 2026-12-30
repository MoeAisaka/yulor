import * as React from 'react';
import { createPortal } from 'react-dom';
import { ScrollView, StyleSheet, View, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { uiFont, uiRadius, uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { useLayoutWindowDimensions } from '@/hooks/useLayoutWindowDimensions';
import { useNavigateToSession } from '@/hooks/useNavigateToSession';
import { useSpecialistsStore, type DigitalSpecialist } from '@/sync/apiSpecialists';
import { useMissions } from '@/sync/missionsStore';
import { useSetting } from '@/sync/storage';
import { t } from '@/text';
import { isNewTabGesture, openInNewTab, sessionTabPath } from '@/utils/lmc/openInNewTab';
import type { AutomationCrewPopoverProps } from './AutomationCrewPopover';
import { crewGlyph, crewScheduleText, crewStatusView } from './crewText';
import { CrewPresetChips } from './CyberEmployeeTagPicker';
import { buildDigitalCrewRoster, selectCrewGlance, type CrewMember } from './digitalCrew';
import { lmcPopoverSurface } from './elevation';
import { lmcColors } from './lmcColors';
import { openCrewHub, openCrewRecruit, openMissionsDashboard, openSpecialistsHub } from './ScheduledRoutinesDialog';
import { CyberEmployeeAvatarWithBadge, openCyberEmployeeBadge } from './specialists/CyberEmployeeBadgeCard';
import { badgeOfSpecialist, type BadgeTone } from './specialists/cyberBadgeModel';
import { openSpecialistDispatch } from './specialists/SpecialistDispatchDialog';
import { activeTriggers, specialistAccessScope } from './specialists/specialistsModel';

export const CREW_POPOVER_REPLACES_TOOLTIP = true;

const OPEN_MS = 140;
const LEAVE_MS = 180;
const EXIT_MS = 160;
const WIDTH = 344;
const GAP = 6;
const EDGE = 12;
const STYLE_ID = 'lmc-crew-popover-motion';
const EASING = 'cubic-bezier(.2,.8,.2,1)';

/** Only opacity and transform move. */
function installMotion() {
    if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
@keyframes lmc-crew-in-bottom{from{opacity:0;transform:translateY(-6px) scale(.985)}}
@keyframes lmc-crew-in-right{from{opacity:0;transform:translateX(-8px) scale(.985)}}
[data-lmc-crew-card]{-webkit-backdrop-filter:blur(24px) saturate(1.4);backdrop-filter:blur(24px) saturate(1.4);transition:opacity ${EXIT_MS}ms ${EASING},transform ${EXIT_MS}ms ${EASING}}
[data-lmc-crew-card="bottom"]{transform-origin:top left;animation:lmc-crew-in-bottom 180ms ${EASING}}
[data-lmc-crew-card="right"]{transform-origin:left top;animation:lmc-crew-in-right 180ms ${EASING}}
[data-lmc-crew-card][data-lmc-crew-phase="closing"]{opacity:0;transform:scale(.985)}
@keyframes lmc-crew-fade{from{opacity:0}}
html[data-lmc-motion="gentle"] [data-lmc-crew-card]{animation-name:lmc-crew-fade;animation-duration:140ms}
html[data-lmc-motion="gentle"] [data-lmc-crew-card][data-lmc-crew-phase="closing"]{transform:none}
html[data-lmc-motion="off"] [data-lmc-crew-card]{animation:none;transition:none}
@media(prefers-reduced-motion:reduce){[data-lmc-crew-card]{animation:none!important;transition:none!important}}
`;
    document.head.appendChild(style);
}

export interface CrewAnchor { left: number; right: number; top: number; bottom: number }

/**
 * Where the hover area starts, and the padding between the button and the card. That gap belongs to
 * the card, so the pointer never leaves on its way over.
 */
export function crewPopoverPlace(anchor: CrewAnchor, placement: 'bottom' | 'right', card: { width: number; height: number }, view: { width: number; height: number }) {
    const clamp = (value: number, size: number, room: number) => Math.round(Math.max(EDGE, Math.min(value, room - size - EDGE)));
    return placement === 'right'
        ? { left: Math.round(anchor.right), top: clamp(anchor.top - 8, card.height, view.height), paddingLeft: GAP + 14, paddingTop: 0 }
        : { left: clamp(anchor.left - 24, card.width, view.width), top: Math.round(anchor.bottom), paddingLeft: 0, paddingTop: GAP };
}

const FOCUSABLE = 'button, [role="button"], [tabindex="0"]';
const asElement = (ref: React.RefObject<View | null>) => ref.current as unknown as HTMLElement | null;
const rowsIn = (root: HTMLElement | null) => [...(root?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];

/**
 * A glance at the electronic employees from the automation button. It opens on hover, or when the
 * button gets the focus from the keyboard; pressing the button still opens the hub.
 */
export const AutomationCrewPopover = React.memo(function AutomationCrewPopover({ placement, enabled = true, children }: AutomationCrewPopoverProps) {
    const { width, height } = useLayoutWindowDimensions();
    const [phase, setPhase] = React.useState<'closed' | 'open' | 'closing'>('closed');
    const [anchor, setAnchor] = React.useState<CrewAnchor | null>(null);
    const [cardHeight, setCardHeight] = React.useState(0);
    const anchorRef = React.useRef<View>(null);
    const cardRef = React.useRef<View>(null);
    const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    // Set while the focus is put back by hand, which must not open the card again.
    const returning = React.useRef(false);
    const open = phase === 'open';

    const later = React.useCallback((run: (() => void) | null, ms = 0) => {
        if (timer.current) clearTimeout(timer.current);
        timer.current = run ? setTimeout(run, ms) : null;
    }, []);
    const measure = React.useCallback(() => {
        const box = asElement(anchorRef)?.getBoundingClientRect();
        if (box) setAnchor({ left: box.left, right: box.right, top: box.top, bottom: box.bottom });
    }, []);
    const show = React.useCallback(() => {
        later(null);
        if (!enabled) return;
        measure();
        setPhase('open');
    }, [enabled, later, measure]);
    const hide = React.useCallback((focusBack = false) => {
        later(() => setPhase('closed'), EXIT_MS);
        if (focusBack || asElement(cardRef)?.contains(document.activeElement)) {
            returning.current = true;
            rowsIn(asElement(anchorRef))[0]?.focus();
            returning.current = false;
        }
        setPhase((current) => (current === 'closed' ? current : 'closing'));
    }, [later]);
    /** For anything that opens something else: gone at once, and the focus is the next surface's business. */
    const dismiss = React.useCallback(() => { later(null); setPhase('closed'); }, [later]);

    React.useEffect(installMotion, []);
    React.useEffect(() => () => later(null), [later]);
    React.useEffect(() => { if (!enabled) dismiss(); }, [enabled, dismiss]);
    React.useLayoutEffect(() => { if (open) measure(); }, [open, width, height, measure]);
    React.useLayoutEffect(() => {
        const card = asElement(cardRef);
        if (phase === 'closed' || !card) return;
        const read = () => setCardHeight(card.offsetHeight);
        read();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(read);
        observer.observe(card);
        return () => observer.disconnect();
    }, [phase]);
    React.useEffect(() => {
        if (!open) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.isComposing) return;
            // The chat uses Escape too; this press only closes the card.
            event.preventDefault();
            event.stopPropagation();
            hide();
        };
        const onPointerDown = (event: Event) => {
            const target = event.target as Node;
            if (asElement(cardRef)?.contains(target)) return;
            // The button opens the hub, which must not have this card in front of it.
            if (asElement(anchorRef)?.contains(target)) dismiss();
            else hide();
        };
        window.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('pointerdown', onPointerDown, true);
        return () => {
            window.removeEventListener('keydown', onKeyDown, true);
            window.removeEventListener('pointerdown', onPointerDown, true);
        };
    }, [open, hide, dismiss]);

    const onBlur = (event: { relatedTarget?: EventTarget | null }) => {
        const next = event.relatedTarget as Node | null | undefined;
        if (open && next && !asElement(anchorRef)?.contains(next) && !asElement(cardRef)?.contains(next)) hide();
    };
    const onLeave = () => later(hide, LEAVE_MS);
    const anchorProps = {
        onMouseEnter: (event: { buttons?: number }) => {
            // A button held down is a text selection or drag passing by, not a hover.
            if (event.buttons) return;
            if (phase === 'closed') later(show, OPEN_MS);
            else show();
        },
        onMouseLeave: () => (phase === 'closed' ? later(null) : onLeave()),
        onFocus: (event: { target: EventTarget }) => { if (!returning.current && (event.target as HTMLElement).matches?.(':focus-visible')) show(); },
        onBlur,
        onKeyDown: (event: React.KeyboardEvent) => {
            if (!open || !(event.key === 'ArrowDown' || event.key === 'ArrowRight' || (event.key === 'Tab' && !event.shiftKey))) return;
            const first = rowsIn(asElement(cardRef))[0];
            if (!first) return;
            event.preventDefault();
            first.focus();
        },
        onClick: dismiss,
    };
    // The card hangs on the body, outside the page's own Tab order, so the keys are handled here.
    const onCardKeyDown = (event: React.KeyboardEvent) => {
        const rows = rowsIn(asElement(cardRef));
        const at = rows.indexOf(document.activeElement as HTMLElement);
        if (at < 0) return;
        const back = event.key === 'ArrowUp' || (event.key === 'Tab' && event.shiftKey);
        if (!back && event.key !== 'ArrowDown' && event.key !== 'Tab') return;
        event.preventDefault();
        if (event.key === 'Tab' && (back ? at === 0 : at === rows.length - 1)) hide(true);
        else rows[(at + (back ? -1 : 1) + rows.length) % rows.length].focus();
    };

    const place = anchor ? crewPopoverPlace(anchor, placement, { width: WIDTH, height: cardHeight }, { width, height }) : null;
    return (
        <>
            <View ref={anchorRef} {...(anchorProps as object)}>{children}</View>
            {phase !== 'closed' && place ? createPortal(
                <View
                    testID="automation-crew-bridge"
                    pointerEvents={open ? 'auto' : 'none'}
                    {...({ onMouseEnter: () => later(null), onMouseLeave: onLeave, onBlur } as object)}
                    style={{ position: 'fixed' as 'absolute', zIndex: 1110, ...place }}
                >
                    <CrewCard ref={cardRef} placement={placement} closing={!open} maxHeight={height - (placement === 'bottom' ? place.top + GAP : EDGE) - EDGE} onKeyDown={onCardKeyDown} onDone={dismiss} />
                </View>,
                document.body,
            ) : null}
        </>
    );
});

/** Mounted only while it is on screen, so the full roster is asked for only then. */
const CrewCard = React.forwardRef<View, { placement: 'bottom' | 'right'; closing: boolean; maxHeight: number; onKeyDown: (event: React.KeyboardEvent) => void; onDone: () => void }>(function CrewCard({ placement, closing, maxHeight, onKeyDown, onDone }, ref) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const navigate = useNavigateToSession();
    const { missions } = useMissions(30_000);
    const routines = useSetting('scheduledRoutines');
    const lockedSessionIds = useSetting('lockedSessionIds');
    const { specialists } = useSpecialistsStore();
    const { members, summary } = React.useMemo(() => buildDigitalCrewRoster({ missions, routines, specialists, lockedSessionIds }), [missions, routines, specialists, lockedSessionIds]);
    const glance = selectCrewGlance(members);
    const now = Date.now();
    const popover = lmcPopoverSurface(theme);
    const then = (run: () => void) => () => { onDone(); run(); };
    const openMember = (member: CrewMember, event: unknown) => {
        onDone();
        if (member.source === 'specialist') openSpecialistsHub();
        else if (member.sessionId && isNewTabGesture(event)) openInNewTab(sessionTabPath(member.sessionId));
        else if (member.sessionId) navigate(member.sessionId);
        else if (member.source === 'mission') openMissionsDashboard(member.id);
        else openCrewHub('routine');
    };
    const openSpecialistBadge = React.useCallback((specialist: DigitalSpecialist) => {
        onDone();
        const { stats } = specialist;
        const waiting = stats.pendingApprovals > 0;
        const working = stats.activeRuns > stats.pendingApprovals;
        const badgeState: { tone: BadgeTone; label: string } = !specialist.enabled
            ? { tone: 'idle', label: t('lmc.specialists.paused') }
            : waiting
                ? { tone: 'attention', label: t('lmc.specialists.waitingCount', { count: stats.pendingApprovals }) }
                : working
                    ? { tone: 'active', label: t('lmc.specialists.workingCount', { count: stats.activeRuns }) }
                    : { tone: 'scheduled', label: t('lmc.specialists.standby') };
        const triggers = activeTriggers(specialist);
        const canOrder = specialist.triggers.manualEnabled && specialist.canDispatch;
        openCyberEmployeeBadge(
            badgeOfSpecialist(specialist, badgeState, triggers),
            canOrder ? { label: t('lmc.specialists.dispatch'), icon: 'paper-plane-outline', onPress: () => openSpecialistDispatch(specialist, (run) => openSpecialistsHub(run.id)) } : null,
        );
    }, [onDone]);
    return (
        <View
            ref={ref}
            testID="automation-crew-popover"
            {...({ role: 'dialog', 'aria-label': t('lmc.automation.overview'), onKeyDown, dataSet: { lmcCrewCard: placement, lmcCrewPhase: closing ? 'closing' : 'open' } } as object)}
            style={[popover as unknown as ViewStyle, { width: WIDTH, maxHeight, borderRadius: uiRadius.dialog, overflow: 'hidden', backgroundColor: `color-mix(in srgb, ${popover.backgroundColor} 86%, transparent)` }]}
        >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 14, paddingRight: 8, height: 46, flexShrink: 0 }}>
                <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{t('lmc.automation.overview')}</Text>
                <Text testID="automation-crew-active" numberOfLines={1} style={{ ...uiFont.caption, flex: 1, minWidth: 0, color: summary.activeCount > 0 ? uiTones(theme).success.fg : theme.colors.textSecondary, ...Typography.default('semiBold') }}>{t('lmc.crew.onDuty', { count: summary.activeCount })}</Text>
                <Pressable testID="automation-crew-new" accessibilityRole="button" accessibilityLabel={t('lmc.crew.newRoutine')} onPress={then(() => openCrewRecruit())} style={{ flexDirection: 'row', alignItems: 'center', gap: 3, height: 28, paddingHorizontal: 9, borderRadius: uiRadius.control }}>
                    <Ionicons name="add" size={14} color={colors.brandInk} />
                    <Text style={{ ...uiFont.caption, color: colors.brandInk, ...Typography.default('semiBold') }}>{t('lmc.automation.create')}</Text>
                </Pressable>
            </View>
            <ScrollView style={{ flexShrink: 1, flexGrow: 0, borderTopWidth: 1, borderTopColor: colors.border }} contentContainerStyle={{ padding: 6 }}>
                {glance.length === 0 ? (
                    <View testID="automation-crew-empty" style={{ gap: 10, padding: 10 }}>
                        <View style={{ gap: 2 }}>
                            <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{t('lmc.crew.empty')}</Text>
                            <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{t('lmc.crew.emptyHint')}</Text>
                        </View>
                        <CrewPresetChips testIDPrefix="automation-crew-preset" onPick={(preset) => { onDone(); openCrewRecruit(preset.id); }} />
                        <Pressable testID="automation-crew-recruit" accessibilityRole="button" accessibilityLabel={t('lmc.crew.newRoutine')} onPress={then(() => openCrewRecruit())} style={{ height: 34, borderRadius: uiRadius.control, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.brand }}>
                            <Text style={{ ...uiFont.bodySm, color: colors.onBrand, ...Typography.default('semiBold') }}>{t('lmc.crew.newRoutine')}</Text>
                        </Pressable>
                    </View>
                ) : glance.map((member) => <GlanceRow key={member.key} member={member} now={now} onOpen={openMember} onOpenBadge={openSpecialistBadge} />)}
            </ScrollView>
            <View style={{ padding: 6, borderTopWidth: 1, borderTopColor: colors.border, flexShrink: 0 }}>
                <Pressable testID="automation-crew-all" accessibilityRole="button" accessibilityLabel={t('lmc.crew.viewAll')} onPress={then(() => openCrewHub())} style={{ height: 34, borderRadius: uiRadius.control, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 10 }}>
                    <Text style={{ ...uiFont.caption, color: theme.colors.text, ...Typography.default('semiBold') }}>{members.length > glance.length ? `${t('lmc.crew.viewAll')} (${members.length})` : t('lmc.crew.viewAll')}</Text>
                    <Ionicons name="arrow-forward" size={13} color={theme.colors.textSecondary} />
                </Pressable>
            </View>
        </View>
    );
});

const GlanceRow = React.memo(function GlanceRow({ member, now, onOpen, onOpenBadge }: {
    member: CrewMember;
    now: number;
    onOpen: (member: CrewMember, event: unknown) => void;
    onOpenBadge: (specialist: DigitalSpecialist) => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const status = crewStatusView(member);
    const tone = uiTones(theme)[status.tone];
    const line = member.source === 'routine' && member.status === 'standby' ? crewScheduleText(member, now) : member.summary || crewScheduleText(member, now);
    const label = [member.name, member.role, status.label, line].filter(Boolean).join(', ');
    const isExclusiveSpecialist = member.source === 'specialist' && specialistAccessScope(member.specialist) === 'exclusive';
    const textBlock = (
        <View pointerEvents="none" style={{ flex: 1, minWidth: 0 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Text numberOfLines={1} style={{ ...uiFont.bodySm, flexShrink: 1, color: theme.colors.text, ...Typography.default('semiBold') }}>{member.name}</Text>
                {isExclusiveSpecialist ? (
                    <View style={{ flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: 5, borderRadius: uiRadius.pill, borderWidth: 1, borderColor: uiTones(theme).warning.border, backgroundColor: uiTones(theme).warning.bg }}>
                        <Ionicons name="lock-closed-outline" size={9} color={uiTones(theme).warning.fg} />
                        <Text numberOfLines={1} style={{ ...uiFont.micro, color: uiTones(theme).warning.fg, ...Typography.default('semiBold') }}>{t('lmc.specialists.scopeExclusiveShort')}</Text>
                    </View>
                ) : null}
                {member.role ? (
                    <View style={{ flexShrink: 0, maxWidth: 120, paddingHorizontal: 6, borderRadius: uiRadius.pill, backgroundColor: colors.brandSoft }}>
                        <Text numberOfLines={1} style={{ ...uiFont.micro, color: colors.brandInk, ...Typography.default('semiBold') }}>{member.role}</Text>
                    </View>
                ) : null}
            </View>
            <Text numberOfLines={1} style={{ ...uiFont.micro, color: theme.colors.textSecondary, ...Typography.default() }}>
                <Text style={{ ...uiFont.micro, color: status.tone === 'neutral' ? theme.colors.textSecondary : tone.fg, ...Typography.default('semiBold') }}>{status.label}</Text>
                {line ? ` · ${line}` : ''}
            </Text>
        </View>
    );
    if (member.source === 'specialist') {
        const { specialist } = member;
        const { stats } = specialist;
        const badgeTone: BadgeTone = !specialist.enabled
            ? 'idle'
            : stats.pendingApprovals > 0
                ? 'attention'
                : stats.activeRuns > stats.pendingApprovals
                    ? 'active'
                    : 'scheduled';
        return (
            <View style={{ position: 'relative', borderRadius: 10 }}>
                {/* Sibling row trigger keeps the avatar badge button outside any outer button. */}
                <Pressable
                    testID={`automation-crew-row-${member.key}`}
                    accessibilityRole="button"
                    accessibilityLabel={label}
                    onPress={(event) => onOpen(member, event)}
                    style={[StyleSheet.absoluteFill, { borderRadius: 10 }]}
                />
                <View pointerEvents="box-none" style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 54, paddingHorizontal: 8, paddingVertical: 6 }}>
                    <CyberEmployeeAvatarWithBadge
                        testID={`automation-crew-badge-${member.key}`}
                        id={specialist.id}
                        name={specialist.name}
                        avatarUrl={specialist.avatarUrl}
                        tone={badgeTone}
                        size={36}
                        muted={!specialist.enabled}
                        showMiniBadge
                        onOpen={() => onOpenBadge(specialist)}
                    />
                    {textBlock}
                </View>
            </View>
        );
    }
    return (
        <Pressable
            testID={`automation-crew-row-${member.key}`}
            accessibilityRole="button"
            accessibilityLabel={label}
            onPress={(event) => onOpen(member, event)}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 50, paddingHorizontal: 8, paddingVertical: 6, borderRadius: 10 }}
        >
            <View style={{ width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center', flexShrink: 0, backgroundColor: colors.brandSoft }}>
                <Ionicons name={crewGlyph(member)} size={16} color={colors.brandInk} />
                <View style={{ position: 'absolute', right: -1, bottom: -1, width: 11, height: 11, borderRadius: 6, borderWidth: 2, borderColor: theme.colors.surface, backgroundColor: tone.fg }} />
            </View>
            {textBlock}
        </Pressable>
    );
});
