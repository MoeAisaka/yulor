/**
 * The orchestration pod: everything working for this chat in one place. Execution workers come
 * first, then its autopilot mission and its scheduled routines.
 *
 * It lives in the chat header and never covers a message. Wide desktop web shows a capsule that
 * opens a panel beneath it; phones, narrow panes and native show a small tinted pill that opens the
 * same panel as a dialog. A chat with nothing bound to it shows neither.
 */
import * as React from 'react';
import { Platform, ScrollView, View, useWindowDimensions, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import type { AutopilotMission } from 'lmc-wire';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { ProviderIcon } from '@/components/ProviderIcon';
import { Text } from '@/components/StyledText';
import { Switch } from '@/components/Switch';
import { SlidingThumb, useSlidingThumb } from '@/components/ui/SlidingThumb';
import { lmcColors, touchTarget, uiDangerSolid, uiFont, uiRadius, uiSegmentedColors, uiStableGutter, uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { useNavigateToSession } from '@/hooks/useNavigateToSession';
import { Modal } from '@/modal';
import { pauseMission, resumeMission, startMission } from '@/sync/apiMissions';
import { applyMission, refreshSessionMission, useSessionMission } from '@/sync/missionsStore';
import { sessionAbort } from '@/sync/ops';
import { mutateRoutinesInServerKv } from '@/sync/scheduledRoutinesKv';
import type { ScheduledRoutine } from '@/sync/settings';
import { storage, useAllSessions, useSession, useSetting } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import {
    HUB_POD_CHIPS_MIN_PANE_WIDTH, buildHubOrchestration, hubPodPopoverBox, isRoutineFailing, isRoutineRunPending, patchRoutine, planRoutineRun, routineExecutionMode, routineModeLabel, routineScheduleLabel,
    switchModePatch, toggleRoutinePatch, usesFloatingHubPod, type HubOrchestration, type HubPodGroup, type HubPodPopoverBox, type HubPodSeverity, type RoutinePatch,
} from '@/utils/lmc/hubOrchestrationNodes';
import { isSessionLocked, useLockedChatsStore } from '@/utils/lmc/lockedChats';
import { formatElapsed } from '@/utils/lmc/sessionStatusLine';
import { openSessionInSplitView, SPLIT_PANE_MIN_WIDTH } from '@/utils/lmc/splitPane';
import { getV280CopyB } from '@/utils/lmc/v280CopyB';
import { useIsTablet } from '@/utils/responsive';
import { lmcPopoverSurface } from './elevation';
import { collectStageWorkers, type StageWorker } from './HubWorkersStageTab';
import { MissionBadge, MissionButton, MissionNotice } from './missionUi';
import { MISSION_STATUS_KEYS, missionControls, missionErrorKey, missionStatusTone } from './missionsViewModel';
import { openMissionsDashboard } from './ScheduledRoutinesDialog';
import { SessionStatusRing } from './SessionStatusRing';
import { SmoothChevron, SmoothCollapsible } from './SmoothCollapsible';
import { StopSquareGlyph } from './StopCircleSquareIcon';
import { showToast } from './Toast';
import { UtilityDialog } from './UtilityDialog';
import { useWorkspaceBus } from './workspaceBusStore';

const POPOVER_WIDTH = 368;
const CAPSULE_HEIGHT = 32;
/** Rows sit this far inside the panel, so their corners follow its own (18 - 8 = 10). */
const PANEL_INSET = 8;
const ROW_PAD = 8;
const EXIT_MS = 140;
const STYLE_ID = 'lmc-hub-pod-motion';
const isWeb = Platform.OS === 'web';

const GROUP_ICONS = { workers: 'layers-outline', missions: 'rocket-outline', routines: 'time-outline' } as const satisfies Record<HubPodGroup, keyof typeof Ionicons.glyphMap>;

function installPodMotion() {
    if (!isWeb || typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
@keyframes lmc-hub-pod-in{from{opacity:0;transform:translateY(-6px) scale(.97)}to{opacity:1;transform:none}}
[data-lmc-hub-pod-panel]{transform-origin:top right;animation:lmc-hub-pod-in 200ms cubic-bezier(.16,1,.3,1)}
[data-lmc-hub-pod-panel="closing"]{opacity:0;transform:translateY(-4px) scale(.98);pointer-events:none;animation:none;transition:opacity ${EXIT_MS}ms cubic-bezier(.4,0,1,1),transform ${EXIT_MS}ms cubic-bezier(.4,0,1,1)}
[data-lmc-hub-row="open"]{transition:background-color 120ms ease}
@media(hover:hover) and (pointer:fine){
[data-lmc-hub-row="open"]:hover{background-color:rgba(var(--yulor-feedback-ink),.05)}
[data-lmc-hub-row-reveal]{opacity:0;transition:opacity 120ms ease}
[data-lmc-hub-row]:hover [data-lmc-hub-row-reveal]{opacity:1}
}
[data-lmc-hub-row="open"]:focus-within{background-color:rgba(var(--yulor-feedback-ink),.05)}
[data-lmc-hub-row]:focus-within [data-lmc-hub-row-reveal]{opacity:1}
@keyframes lmc-hub-pod-fade{from{opacity:0}}
html[data-lmc-motion="gentle"] [data-lmc-hub-pod-panel]{animation-name:lmc-hub-pod-fade;animation-duration:140ms;transform:none}
html[data-lmc-motion="off"] :is([data-lmc-hub-pod-panel],[data-lmc-hub-row],[data-lmc-hub-row-reveal]){animation:none;transition:none;transform:none}
@media(prefers-reduced-motion:reduce){[data-lmc-hub-pod-panel],[data-lmc-hub-row],[data-lmc-hub-row-reveal]{animation:none!important;transition:none!important;transform:none!important}}
`;
    document.head.appendChild(style);
}

const data = (dataSet: Record<string, string>) => (isWeb ? { dataSet } : {}) as object;
const isZh = () => isChineseLanguage(getCurrentLanguage());

/** `live` keeps the running times moving; it costs a timer, so only an open panel asks for it. */
function useHubOrchestration(sessionId: string, { enabled, live, embedded }: { enabled: boolean; live: boolean; embedded?: boolean }): HubOrchestration {
    const session = useSession(sessionId);
    const sessions = useAllSessions();
    const routines = useSetting('scheduledRoutines');
    const lockedSessionIds = useSetting('lockedSessionIds');
    const lockedUnlocked = useLockedChatsStore((state) => state.unlocked);
    const mission = useSessionMission(sessionId, enabled);
    const [tick, setTick] = React.useState(0);
    const zh = isZh();
    const model = React.useMemo(() => buildHubOrchestration({
        sessionId,
        session: enabled ? session : null,
        embedded,
        workers: enabled ? collectStageWorkers(session, sessionId, sessions, Date.now()) : [],
        mission,
        routines,
        lockedSessionIds,
        lockedUnlocked,
        zh,
    }), [enabled, session, sessionId, sessions, embedded, mission, routines, lockedSessionIds, lockedUnlocked, zh, tick]);
    const ticking = live && model.workers.workingCount + model.workers.attentionCount > 0;
    React.useEffect(() => {
        if (!ticking) return;
        const timer = setInterval(() => setTick((value) => value + 1), 1000);
        return () => clearInterval(timer);
    }, [ticking]);
    return model;
}

function severityTone(theme: ReturnType<typeof useUnistyles>['theme'], severity: HubPodSeverity) {
    const colors = lmcColors(theme);
    if (severity === 'attention') return { fg: colors.attention, bg: colors.attentionSoft };
    if (severity === 'working') return { fg: colors.brandInk, bg: colors.brandSoft };
    return { fg: theme.colors.text, bg: colors.subtle };
}

/** A count for what waits on a person, a turning ring while something runs, nothing when all is quiet. */
function SeverityMark({ model }: { model: HubOrchestration }) {
    const { theme } = useUnistyles();
    const solid = uiDangerSolid(theme);
    if (model.severity === 'ready') return null;
    if (model.severity === 'working' || model.attentionCount < 2) return <SessionStatusRing tone={model.severity} size={11} />;
    return (
        <View testID="hub-pod-attention" style={{ minWidth: 16, height: 16, borderRadius: 8, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center', backgroundColor: solid.bg }}>
            <Text style={{ fontSize: 11, lineHeight: 16, color: solid.fg, ...Typography.default('semiBold') }}>{model.attentionCount > 9 ? '9+' : model.attentionCount}</Text>
        </View>
    );
}

/** What the entry says to screen readers: the headline and every figure beside it. */
const podSummary = (model: HubOrchestration) => [model.headline, ...model.chips.map((chip) => chip.label)].join(isZh() ? '，' : ', ');
const keepCaret = { onMouseDown: (event: { preventDefault?: () => void }) => event.preventDefault?.() } as object;

/** The chat header's way in: the full capsule on wide desktop web, a small tinted pill everywhere else. */
export const HubOrchestrationHeaderPill = React.memo(function HubOrchestrationHeaderPill({ sessionId, paneWidth, embedded }: {
    sessionId: string;
    /** Width of the chat pane the header spans, without the sidebar and any split pane. */
    paneWidth: number;
    embedded?: boolean;
}) {
    const isTablet = useIsTablet();
    React.useEffect(installPodMotion, []);
    return usesFloatingHubPod({ isTablet, isWeb, paneWidth })
        ? <HubPodCapsule key={sessionId} sessionId={sessionId} paneWidth={paneWidth} embedded={embedded} />
        : <HubPodPill sessionId={sessionId} embedded={embedded} />;
});

/** The capsule and its panel. The panel is drawn on the page itself, so neither the header nor the chat can clip it. */
function HubPodCapsule({ sessionId, paneWidth, embedded }: { sessionId: string; paneWidth: number; embedded?: boolean }) {
    const { theme } = useUnistyles();
    const [phase, setPhase] = React.useState<'closed' | 'open' | 'closing'>('closed');
    const [box, setBox] = React.useState<HubPodPopoverBox>({ top: 0, right: 0, maxHeight: 0 });
    const model = useHubOrchestration(sessionId, { enabled: true, live: phase === 'open', embedded });
    const capsuleRef = React.useRef<View>(null);
    const panelRef = React.useRef<View>(null);
    const { visible } = model;

    React.useEffect(() => { if (!visible) setPhase('closed'); }, [visible]);
    React.useEffect(() => {
        if (phase !== 'closing') return;
        const timer = setTimeout(() => setPhase('closed'), EXIT_MS);
        return () => clearTimeout(timer);
    }, [phase]);
    const close = React.useCallback(() => setPhase((value) => (value === 'open' ? 'closing' : value)), []);

    const place = React.useCallback(() => {
        const capsule = capsuleRef.current as unknown as HTMLElement | null;
        if (!capsule) return;
        const { clientWidth, clientHeight } = document.documentElement;
        const next = hubPodPopoverBox(capsule.getBoundingClientRect(), { width: clientWidth || window.innerWidth, height: clientHeight || window.innerHeight }, POPOVER_WIDTH);
        setBox((prev) => (prev.top === next.top && prev.right === next.right && prev.maxHeight === next.maxHeight ? prev : next));
    }, []);
    // Before each paint while open: new figures, a split or the sidebar can all move the capsule.
    React.useLayoutEffect(() => { if (phase === 'open') place(); });

    React.useEffect(() => {
        if (phase !== 'open') return;
        const capsule = () => capsuleRef.current as unknown as HTMLElement | null;
        const panel = () => panelRef.current as unknown as HTMLElement | null;
        const within = (node: EventTarget | null) => Boolean(panel()?.contains(node as Node) || capsule()?.contains(node as Node));
        let frame = 0;
        const onMove = (event: Event) => {
            // Scrolling the panel's own list, or the chat, moves nothing the capsule sits on.
            if (event.type === 'scroll' && event.target instanceof Element && !event.target.contains(capsule())) return;
            if (!frame) frame = requestAnimationFrame(() => { frame = 0; place(); });
        };
        const onKeyDown = (event: KeyboardEvent) => {
            // The panel sits at the end of the page; Tab reaches it as if it followed the capsule.
            if (event.key === 'Tab') {
                const first = panel()?.querySelector<HTMLElement>('button:not([disabled]), [role="button"]:not([aria-disabled="true"]), [tabindex="0"]');
                const target = !event.shiftKey && document.activeElement === capsule() ? first
                    : event.shiftKey && first && document.activeElement === first ? capsule() : null;
                if (target) { event.preventDefault(); target.focus(); }
                return;
            }
            if (event.key !== 'Escape' || event.isComposing) return;
            // A dialog opened on top closes first.
            if (document.querySelector('[data-lmc-dialog="true"], [aria-modal="true"]')) return;
            // The chat also acts on Escape; this press only closes the panel.
            event.preventDefault();
            event.stopPropagation();
            if (panel()?.contains(document.activeElement)) capsule()?.focus();
            close();
        };
        const onPointerDown = (event: Event) => { if (!within(event.target)) close(); };
        window.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('pointerdown', onPointerDown, true);
        window.addEventListener('resize', onMove);
        window.addEventListener('scroll', onMove, true);
        return () => {
            cancelAnimationFrame(frame);
            window.removeEventListener('keydown', onKeyDown, true);
            window.removeEventListener('pointerdown', onPointerDown, true);
            window.removeEventListener('resize', onMove);
            window.removeEventListener('scroll', onMove, true);
        };
    }, [phase, close, place]);

    if (!visible) return null;

    const tone = severityTone(theme, model.severity);
    const surface = lmcPopoverSurface(theme);
    const attention = model.severity === 'attention';
    // The badge already carries the count.
    const shortHeadline = model.attentionCount > 1 ? (isZh() ? '待处理' : 'need you') : model.headline;

    return (
        <>
            <Pressable
                ref={capsuleRef}
                testID="hub-pod-capsule"
                accessibilityRole="button"
                accessibilityLabel={podSummary(model)}
                accessibilityState={{ expanded: phase === 'open' }}
                aria-expanded={phase === 'open'}
                aria-haspopup="dialog"
                // Pressing it must not take the caret out of the message box.
                {...keepCaret}
                onPress={() => setPhase((value) => (value === 'open' ? 'closing' : 'open'))}
                style={{
                    height: CAPSULE_HEIGHT, borderRadius: CAPSULE_HEIGHT / 2, marginRight: 6, paddingLeft: 3, paddingRight: 12,
                    flexDirection: 'row', alignItems: 'center', gap: 7, flexShrink: 0, borderWidth: 1,
                    borderColor: surface.borderColor, backgroundColor: attention ? tone.bg : surface.backgroundColor,
                }}
            >
                <View style={{ width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: tone.bg }}>
                    <Ionicons name="git-network-outline" size={14} color={tone.fg} />
                </View>
                <SeverityMark model={model} />
                <Text numberOfLines={1} style={{ maxWidth: 180, fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>{shortHeadline}</Text>
                {paneWidth >= HUB_POD_CHIPS_MIN_PANE_WIDTH ? model.chips.map((chip) => (
                    <View key={chip.group} testID={`hub-pod-chip-${chip.group}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                        <Ionicons name={GROUP_ICONS[chip.group]} size={13} color={chip.tone === 'neutral' ? theme.colors.textSecondary : severityTone(theme, chip.tone).fg} />
                        <Text style={{ fontSize: 12, lineHeight: 16, color: chip.tone === 'neutral' ? theme.colors.textSecondary : severityTone(theme, chip.tone).fg, ...Typography.default() }}>{chip.value}</Text>
                    </View>
                )) : null}
            </Pressable>
            {phase === 'closed' ? null : createWebPortal(
                <View
                    ref={panelRef}
                    testID="hub-pod-popover"
                    role="dialog"
                    aria-label={isZh() ? '中枢协同' : 'Hub orchestration'}
                    {...data({ lmcHubPodPanel: phase })}
                    {...keepCaret}
                    style={[
                        surface as unknown as ViewStyle,
                        {
                            backgroundColor: `color-mix(in srgb, ${surface.backgroundColor} 97%, transparent)`,
                            backdropFilter: 'blur(20px) saturate(1.4)',
                            WebkitBackdropFilter: 'blur(20px) saturate(1.4)',
                        } as object,
                        { position: 'fixed' as 'absolute', ...box, zIndex: 1120, width: POPOVER_WIDTH, borderRadius: 18, overflow: 'hidden' },
                    ]}
                >
                    <HubOrchestrationPanel model={model} onLeave={close} />
                </View>,
            )}
        </>
    );
}

function createWebPortal(node: React.ReactNode) {
    const reactDom = require('react-dom') as typeof import('react-dom');
    return reactDom.createPortal(node, document.body);
}

/** Phones, narrow panes and native. Tinted, so it does not read as one more tool button. */
function HubPodPill({ sessionId, embedded }: { sessionId: string; embedded?: boolean }) {
    const { theme } = useUnistyles();
    const model = useHubOrchestration(sessionId, { enabled: true, live: false, embedded });
    if (!model.visible) return null;
    const tone = severityTone(theme, model.severity);
    const { workers, routines, mission } = model;
    const count = workers.workingCount || workers.active.length || (mission ? 1 : 0) || routines.enabledCount;
    return (
        <Pressable
            testID="hub-orchestration-header-pill"
            accessibilityRole="button"
            accessibilityLabel={podSummary(model)}
            tooltip={model.headline}
            onPress={() => Modal.show({ component: HubOrchestrationDialog, props: { sessionId }, blurBackdrop: true, animateExit: true })}
            {...touchTarget(30, 2)}
            style={({ pressed }) => ({
                height: 30, minWidth: 36, marginRight: 4, paddingHorizontal: 9, borderRadius: 15,
                flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5,
                backgroundColor: tone.bg, opacity: pressed ? 0.7 : 1,
            })}
        >
            <Ionicons name="git-network-outline" size={16} color={tone.fg} />
            {model.severity === 'ready'
                ? (count > 0 ? <Text style={{ fontSize: 12, lineHeight: 16, color: tone.fg, ...Typography.default('semiBold') }}>{count}</Text> : null)
                : <SeverityMark model={model} />}
            {model.severity === 'working' && count > 1 ? <Text style={{ fontSize: 12, lineHeight: 16, color: tone.fg, ...Typography.default('semiBold') }}>{count}</Text> : null}
        </Pressable>
    );
}

export const HubOrchestrationDialog = React.memo(function HubOrchestrationDialog({ sessionId, onClose }: { sessionId: string; onClose?: () => void }) {
    const model = useHubOrchestration(sessionId, { enabled: true, live: true });
    return (
        <UtilityDialog testID="hub-orchestration-dialog" title={isZh() ? '中枢协同' : 'Hub orchestration'} onClose={onClose} maxWidth={480} fitContent>
            <HubOrchestrationPanel model={model} onLeave={() => onClose?.()} roomy />
        </UtilityDialog>
    );
});

/** The panel's quiet filter: equal tabs on a soft track, with one raised thumb that slides between them. */
function PodFilter<T extends string>({ options, value, onChange, label, roomy }: {
    options: ReadonlyArray<{ value: T; label: string }>;
    value: T;
    onChange: (value: T) => void;
    label: string;
    roomy: boolean;
}) {
    const { theme } = useUnistyles();
    const palette = uiSegmentedColors(theme);
    const colors = lmcColors(theme);
    const thumb = useSlidingThumb(value, options.map((option) => option.label).join('|'));
    const height = roomy ? 34 : 26;
    const surface = { backgroundColor: palette.thumb, ...(isWeb ? { boxShadow: `0 0 0 1px ${colors.border}, ${palette.thumbShadow}` } : {}) } as ViewStyle;
    const onKeyDown = (event: React.KeyboardEvent, index: number) => {
        const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
        if (!step) return;
        event.preventDefault();
        const next = (index + step + options.length) % options.length;
        (event.currentTarget as HTMLElement).parentElement?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
        onChange(options[next].value);
    };
    return (
        <View testID="hub-pod-filter" accessibilityRole="tablist" accessibilityLabel={label} style={{ flexDirection: 'row', padding: 3, borderRadius: 10, backgroundColor: colors.subtle }}>
            <SlidingThumb testID="hub-pod-filter-thumb" state={thumb} style={[{ top: 3, height, borderRadius: 7 }, surface]} />
            {options.map((option, index) => {
                const active = option.value === value;
                return (
                    <Pressable
                        key={option.value}
                        {...thumb.segmentProps(option.value)}
                        testID={`hub-pod-filter-${option.value}`}
                        interaction="none"
                        accessibilityRole="tab"
                        accessibilityLabel={option.label}
                        accessibilityState={{ selected: active }}
                        {...(isWeb ? { 'aria-selected': active, tabIndex: active ? 0 : -1, onKeyDown: (event: React.KeyboardEvent) => onKeyDown(event, index) } as object : {})}
                        onPress={() => { if (!active) onChange(option.value); }}
                        style={[{ flex: 1, flexBasis: 0, minWidth: 0, height, paddingHorizontal: 4, borderRadius: 7, alignItems: 'center', justifyContent: 'center' }, active && !thumb.box ? surface : null]}
                    >
                        <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: active ? theme.colors.text : theme.colors.textSecondary, ...Typography.default('semiBold') }}>{option.label}</Text>
                    </Pressable>
                );
            })}
        </View>
    );
}

/** `roomy` is the dialog: larger buttons for fingers, and the dialog already has its own title. */
function HubOrchestrationPanel({ model, onLeave, roomy = false }: { model: HubOrchestration; onLeave: () => void; roomy?: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = isZh();
    const [filter, setFilter] = React.useState<HubPodGroup | 'all'>('all');
    // The chosen group can empty out while the panel is open.
    const chosen = filter !== 'all' && model.groups.length > 1 && model.groups.includes(filter) ? filter : 'all';
    const shows = (group: HubPodGroup) => model.groups.includes(group) && (chosen === 'all' || chosen === group);
    const names: Record<HubPodGroup, string> = zh
        ? { workers: '执行节点', missions: '自主任务', routines: '定时任务' }
        : { workers: 'Workers', missions: 'Mission', routines: 'Routines' };
    const short: Record<HubPodGroup, string> = zh ? { workers: '节点', missions: '任务', routines: '定时' } : names;
    const counts: Record<HubPodGroup, string> = {
        workers: String(model.workers.active.length),
        missions: '',
        routines: `${model.routines.enabledCount}/${model.routines.items.length}`,
    };
    const first = model.groups.find(shows);
    const section = (group: HubPodGroup, children: React.ReactNode) => (shows(group) ? (
        <View key={group} testID={`hub-pod-section-${group}`} style={[{ gap: 2 }, group === first ? null : { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 8 }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 26, paddingHorizontal: ROW_PAD }}>
                <Ionicons name={GROUP_ICONS[group]} size={14} color={theme.colors.textSecondary} />
                <Text accessibilityRole="header" style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{names[group]}</Text>
                <Text style={{ fontSize: 12, lineHeight: 16, color: colors.tertiary, ...Typography.default() }}>{counts[group]}</Text>
            </View>
            {children}
        </View>
    ) : null);

    return (
        <View style={{ flexShrink: 1, minHeight: 0 }}>
            {model.groups.length > 1 ? (
                <View style={{ paddingHorizontal: roomy ? PANEL_INSET + ROW_PAD : PANEL_INSET, paddingTop: PANEL_INSET, paddingBottom: 2 }}>
                    <PodFilter
                        label={zh ? '筛选' : 'Filter'}
                        roomy={roomy}
                        value={chosen}
                        onChange={setFilter}
                        options={[{ value: 'all' as const, label: zh ? '全部' : 'All' }, ...model.groups.map((group) => ({ value: group, label: short[group] }))]}
                    />
                </View>
            ) : null}
            {/* The scrollbar's lane is always kept, and taken out of the right padding: nothing
                moves sideways when one tab scrolls and the next one does not. */}
            <ScrollView
                testID="hub-pod-scroll"
                style={[{ flexShrink: 1, minHeight: 0 }, isWeb ? uiStableGutter : null]}
                contentContainerStyle={[
                    { paddingLeft: PANEL_INSET, paddingRight: PANEL_INSET, paddingTop: 6, paddingBottom: PANEL_INSET, gap: 8 },
                    isWeb ? { paddingRight: `max(0px, calc(${PANEL_INSET}px - var(--lmc-scrollbar-lane, 0px)))` } as object : null,
                ]}
            >
                {model.groups.length === 0 ? (
                    <Text testID="hub-pod-empty" style={{ ...uiFont.bodySm, paddingVertical: 16, textAlign: 'center', color: theme.colors.textSecondary }}>{zh ? '当前没有执行节点或任务' : 'Nothing is bound to this chat now'}</Text>
                ) : null}
                {section('workers', <WorkersSection workers={model.workers} onLeave={onLeave} roomy={roomy} />)}
                {section('missions', model.mission ? <View style={{ paddingHorizontal: ROW_PAD, paddingBottom: 6 }}><MissionSection key={model.mission.record.id} mission={model.mission} onLeave={onLeave} /></View> : null)}
                {section('routines', <RoutinesSection routines={model.routines.items} onLeave={onLeave} roomy={roomy} />)}
            </ScrollView>
        </View>
    );
}

/** Opens a session here or beside the chat. The person has moved on either way, so the panel closes. */
function useSessionJump(onLeave: () => void) {
    const navigate = useNavigateToSession();
    const { width } = useWindowDimensions();
    return {
        canSplit: isWeb && width >= SPLIT_PANE_MIN_WIDTH,
        open: (sessionId: string) => { onLeave(); navigate(sessionId); },
        split: (sessionId: string) => {
            onLeave();
            openSessionInSplitView(sessionId);
            useWorkspaceBus.getState().focusStageTab('session');
        },
    };
}

/** A frameless icon button; only Stop carries a tint, because it ends work. */
function IconAction({ testID, icon, label, onPress, disabled, danger, roomy }: {
    testID: string;
    icon?: keyof typeof Ionicons.glyphMap;
    label: string;
    onPress: () => void;
    disabled?: boolean;
    danger?: boolean;
    roomy: boolean;
}) {
    const { theme } = useUnistyles();
    const tone = uiTones(theme).danger;
    const size = roomy ? 34 : 26;
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ disabled }}
            tooltip={label.length > 24 ? undefined : label}
            disabled={disabled}
            onPress={onPress}
            {...touchTarget(size, 4)}
            style={({ pressed }) => ({ width: size, height: size, borderRadius: uiRadius.control, alignItems: 'center', justifyContent: 'center', flexShrink: 0, backgroundColor: danger ? tone.bg : 'transparent', opacity: disabled ? 0.4 : pressed ? 0.7 : 1 })}
        >
            {icon ? <Ionicons name={icon} size={15} color={theme.colors.textSecondary} /> : <StopSquareGlyph size={9} color={tone.fg} />}
        </Pressable>
    );
}

/** Shown while the pointer or the focus is in its row; fingers get it at all times. */
function RowReveal({ roomy, children }: { roomy: boolean; children: React.ReactNode }) {
    return <View {...(roomy ? {} : data({ lmcHubRowReveal: 'true' }))}>{children}</View>;
}

/** Colour and motion are for work in progress and for questions; anything at rest is a small grey dot. */
function WorkerMark({ worker }: { worker: StageWorker }) {
    const { theme } = useUnistyles();
    if (worker.state === 'working' || worker.state === 'attention') return <SessionStatusRing tone={worker.tone} size={13} />;
    return <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: lmcColors(theme).idle, opacity: worker.state === 'idle' ? 1 : 0.45 }} />;
}

function WorkersSection({ workers, onLeave, roomy }: { workers: HubOrchestration['workers']; onLeave: () => void; roomy: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = isZh();
    const [showArchived, setShowArchived] = React.useState(false);
    const row = (worker: StageWorker) => <WorkerRow key={worker.sessionId} worker={worker} onLeave={onLeave} roomy={roomy} />;
    return (
        <>
            {workers.active.map(row)}
            {workers.active.length === 0 ? <Text style={{ ...uiFont.caption, paddingHorizontal: ROW_PAD, color: colors.tertiary }}>{zh ? '当前没有活跃节点' : 'No active workers'}</Text> : null}
            {workers.archived.length > 0 ? (
                <>
                    <Pressable
                        testID="hub-pod-archived-toggle"
                        accessibilityRole="button"
                        accessibilityState={{ expanded: showArchived }}
                        aria-expanded={showArchived}
                        onPress={() => setShowArchived((value) => !value)}
                        style={({ pressed }) => ({ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: roomy ? 40 : 28, paddingHorizontal: ROW_PAD, borderRadius: uiRadius.control, opacity: pressed ? 0.7 : 1 })}
                    >
                        <SmoothChevron expanded={showArchived} size={13} color={theme.colors.textSecondary} />
                        <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>{zh ? `已归档，可唤醒 (${workers.archived.length})` : `Archived, can be woken (${workers.archived.length})`}</Text>
                    </Pressable>
                    <SmoothCollapsible expanded={showArchived} unmountWhenCollapsed><View testID="hub-pod-archived-list" style={{ gap: 2 }}>{workers.archived.map(row)}</View></SmoothCollapsible>
                </>
            ) : null}
        </>
    );
}

function WorkerRow({ worker, onLeave, roomy }: { worker: StageWorker; onLeave: () => void; roomy: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = isZh();
    const copy = getV280CopyB(getCurrentLanguage()).workers;
    const { canSplit, open, split } = useSessionJump(onLeave);
    const [stopping, setStopping] = React.useState(false);
    const canStop = storage((state) => {
        const session = state.sessions[worker.sessionId];
        return !session?.shared || Boolean(session.accessActions?.includes('stop'));
    });
    const running = worker.state === 'working' || worker.state === 'attention';
    const archived = worker.state === 'archived';
    const stop = async () => {
        if (stopping) return;
        setStopping(true);
        try {
            await sessionAbort(worker.sessionId);
            showToast(zh ? '已发送停止指令' : 'Stop signal sent', 'info');
        } catch {
            showToast(zh ? '停止失败，请重试' : 'Could not stop the worker', 'error');
        } finally {
            setStopping(false);
        }
    };
    return (
        <View testID={`hub-pod-worker-${worker.sessionId}`} {...data({ lmcHubRow: 'open' })} style={{ flexDirection: 'row', alignItems: 'center', borderRadius: 10, paddingRight: ROW_PAD }}>
            {/* The row opens the worker; its other actions sit beside this button, never inside it. */}
            <Pressable
                testID={`hub-pod-open-${worker.sessionId}`}
                interaction="none"
                accessibilityRole="button"
                accessibilityLabel={[copy.open, worker.duty, worker.title, copy[worker.state]].filter(Boolean).join(zh ? '，' : ', ')}
                onPress={() => open(worker.sessionId)}
                style={({ pressed }) => ({ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 7, paddingLeft: ROW_PAD, paddingRight: 6, borderRadius: 10, opacity: pressed ? 0.7 : 1 })}
            >
                <View style={{ width: 14, alignItems: 'center' }}><WorkerMark worker={worker} /></View>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        {worker.duty ? (
                            <View style={{ flexShrink: 0, maxWidth: 96, paddingHorizontal: 5, borderRadius: uiRadius.tag, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.subtle }}>
                                <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 15, color: theme.colors.textSecondary, ...Typography.default() }}>{worker.duty}</Text>
                            </View>
                        ) : null}
                        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 18, color: archived ? theme.colors.textSecondary : theme.colors.text, ...Typography.default('semiBold') }}>{worker.title}</Text>
                    </View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                        {worker.engine ? <ProviderIcon kind={worker.engine} size={12} /> : <Ionicons name="hardware-chip-outline" size={12} color={theme.colors.textSecondary} />}
                        {/* The running time comes first, so a long model name can never cut it off. */}
                        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>
                            {[copy[worker.state], running && worker.durationMs !== null ? formatElapsed(worker.durationMs) : null, worker.modelLabel || null].filter(Boolean).join(' · ')}
                        </Text>
                    </View>
                </View>
            </Pressable>
            <View style={{ flexDirection: 'row', gap: 4 }}>
                {canSplit ? <RowReveal roomy={roomy}><IconAction testID={`hub-pod-split-${worker.sessionId}`} icon="albums-outline" label={copy.split} onPress={() => split(worker.sessionId)} roomy={roomy} /></RowReveal> : null}
                {running && canStop ? <IconAction testID={`hub-pod-stop-${worker.sessionId}`} label={zh ? '停止' : 'Stop'} danger disabled={stopping} onPress={() => void stop()} roomy={roomy} /> : null}
            </View>
        </View>
    );
}

function MissionSection({ mission, onLeave }: { mission: NonNullable<HubOrchestration['mission']>; onLeave: () => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { record, redGate } = mission;
    const controls = missionControls(record);
    const [busy, setBusy] = React.useState<string | null>(null);
    // The server takes these actions from a signed-in web session only.
    const run = async (name: string, action: () => Promise<AutopilotMission>) => {
        if (busy || !isWeb) return;
        setBusy(name);
        try {
            applyMission(await action());
        } catch (error) {
            showToast(t(missionErrorKey(error)), 'error');
            if (record.sessionId) void refreshSessionMission(record.sessionId);
        } finally {
            setBusy(null);
        }
    };
    const details = () => { onLeave(); openMissionsDashboard(record.id); };
    const zh = isZh();
    return (
        <View testID="hub-pod-mission" style={{ gap: 8, paddingTop: 4 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>{record.title}</Text>
                <MissionBadge testID="hub-pod-mission-status" tone={missionStatusTone(record.status)} label={t(MISSION_STATUS_KEYS[record.status])} />
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <View accessibilityRole="progressbar" accessibilityLabel={mission.turns} style={{ flex: 1, height: 4, borderRadius: 2, overflow: 'hidden', backgroundColor: colors.subtle }}>
                    <View testID="hub-pod-mission-progress" style={{ width: `${Math.round(mission.turnRatio * 100)}%`, height: 4, borderRadius: 2, backgroundColor: mission.needsPerson ? colors.attention : colors.working }} />
                </View>
                <Text style={{ fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>{zh ? `${mission.turns} 轮` : `${mission.turns} turns`}</Text>
            </View>
            <Text numberOfLines={2} style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{mission.excerpt}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {redGate ? <MissionButton testID="hub-pod-mission-approve" kind="primary" icon="shield-checkmark-outline" label={zh ? '查看并审批' : 'Review request'} onPress={details} /> : null}
                {isWeb && controls.canStart ? <MissionButton testID="hub-pod-mission-start" kind="primary" icon="play" label={t('lmc.missions.startAutopilot')} busy={busy === 'start'} disabled={busy !== null} onPress={() => void run('start', () => startMission(record.id))} /> : null}
                {isWeb && controls.canPause && !redGate ? <MissionButton testID="hub-pod-mission-pause" icon="pause" label={t('lmc.missions.pause')} busy={busy === 'pause'} disabled={busy !== null} onPress={() => void run('pause', () => pauseMission(record.id))} /> : null}
                {/* After an unknown outcome someone has to check first, which the details page asks for. */}
                {isWeb && controls.canResume && !controls.needsOutcomeAck ? <MissionButton testID="hub-pod-mission-resume" kind="primary" icon="play" label={t('lmc.missions.resume')} busy={busy === 'resume'} disabled={busy !== null} onPress={() => void run('resume', () => resumeMission(record.id))} /> : null}
                {redGate ? null : <MissionButton testID="hub-pod-mission-details" label={zh ? '详情' : 'Details'} onPress={details} />}
            </View>
            {isWeb ? null : <MissionNotice>{t('lmc.missions.webOnlyNotice')}</MissionNotice>}
        </View>
    );
}

/**
 * Saves a change to one routine. The server copy is the shared one, so the change is applied to
 * whatever it holds now rather than overwriting it with this device's list.
 */
async function saveRoutine(id: string, patch: RoutinePatch): Promise<boolean> {
    const before = storage.getState().settings.scheduledRoutines ?? [];
    const beforeItem = before.find((item) => item.id === id);
    const local = patchRoutine(before, id, patch).next;
    sync.applySettings({ scheduledRoutines: local });
    const saved = await mutateRoutinesInServerKv((current) => {
        // Nothing stored yet: this device's list becomes the first copy.
        if (current.length === 0) return { next: local, result: true };
        const { next, changed } = patchRoutine(current, id, patch);
        return { next, changed, result: changed };
    }).catch(() => null);
    if (saved) {
        sync.applySettings({ scheduledRoutines: saved.routines });
    } else if (beforeItem) {
        const latest = storage.getState().settings.scheduledRoutines ?? [];
        sync.applySettings({
            scheduledRoutines: latest.map((item) => (item.id === id ? beforeItem : item)),
        });
    }
    return Boolean(saved?.result);
}

function RoutinesSection({ routines, onLeave, roomy }: { routines: ScheduledRoutine[]; onLeave: () => void; roomy: boolean }) {
    return <>{routines.map((routine) => <RoutineRow key={routine.id} routine={routine} onLeave={onLeave} roomy={roomy} />)}</>;
}

function RoutineRow({ routine, onLeave, roomy }: { routine: ScheduledRoutine; onLeave: () => void; roomy: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const tones = uiTones(theme);
    const zh = isZh();
    const { canSplit, open, split } = useSessionJump(onLeave);
    const lockedSessionIds = useSetting('lockedSessionIds');
    const unlocked = useLockedChatsStore((state) => state.unlocked);
    const hubSession = useSession(routine.sessionId);
    const workerId = routine.workerSessionId ?? null;
    const hasWorker = storage((state) => Boolean(workerId && state.sessions[workerId])) && (unlocked || !isSessionLocked(workerId ?? '', lockedSessionIds));
    const [busy, setBusy] = React.useState(false);
    const now = Date.now();
    const isolated = routineExecutionMode(routine) === 'isolated_worker';
    const hubMeta = hubSession?.metadata as { sharedDevice?: unknown; dingtalkBot?: { mode?: unknown } } | undefined;
    const sharedOrGroupHub = Boolean(
        hubSession?.shared
        || hubMeta?.sharedDevice
        || hubMeta?.dingtalkBot?.mode === 'group',
    );
    const canSwitchMode = !sharedOrGroupHub || isolated;
    const pending = isRoutineRunPending(routine, now);
    const failing = isRoutineFailing(routine);
    const copy = getV280CopyB(getCurrentLanguage()).workers;

    const act = async (action: () => Promise<void>) => {
        if (busy) return;
        setBusy(true);
        try {
            await action();
        } catch {
            showToast(zh ? '操作失败，请重试' : 'That did not work. Try again.', 'error');
        } finally {
            setBusy(false);
        }
    };
    const save = async (patch: RoutinePatch) => {
        if (!await saveRoutine(routine.id, patch)) throw new Error('routine not saved');
    };
    const runNow = () => act(async () => {
        const plan = planRoutineRun(routine, workerId ? storage.getState().sessions[workerId] : null);
        if (plan.kind === 'queue') {
            await save({ pendingRunAt: Date.now() });
            showToast(zh ? '已安排，独立子节点稍后开始执行' : 'Queued. A worker will pick it up shortly.', 'success');
            return;
        }
        await sync.sendMessage(plan.sessionId, plan.prompt, { source: 'chat', displayText: `[${zh ? '定时巡检' : 'Scheduled Routine'} · ${routine.title}] ${routine.prompt}`, routineId: routine.id });
        showToast(t('lmc.workspace.routinesTriggered'), 'success');
        // Already running: a failed time stamp is not a failed run.
        void saveRoutine(routine.id, { lastRunAt: Date.now() });
    });

    const note = pending ? (zh ? '已安排，等待子节点执行' : 'Queued, waiting for a worker')
        : failing ? routine.lastError || (zh ? '上次执行失败' : 'The last run failed')
            : routine.lastSummary || null;
    const modeLabel = routineModeLabel(routine, zh);
    const openable = hasWorker && workerId ? workerId : null;
    const heading = (
        <>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, fontSize: 13, lineHeight: 18, color: routine.enabled ? theme.colors.text : theme.colors.textSecondary, ...Typography.default('semiBold') }}>{routine.title}</Text>
                {openable ? <Ionicons name="chevron-forward" size={12} color={colors.tertiary} /> : null}
            </View>
            <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>{routineScheduleLabel(routine, now, zh)}</Text>
        </>
    );
    return (
        <View testID={`hub-pod-routine-${routine.id}`} {...data({ lmcHubRow: 'actions' })} style={{ gap: 6, paddingVertical: 7, paddingHorizontal: ROW_PAD }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                {openable ? (
                    <Pressable
                        testID={`hub-pod-routine-open-${routine.id}`}
                        accessibilityRole="button"
                        accessibilityLabel={[copy.open, routine.title].join(zh ? '，' : ', ')}
                        onPress={() => open(openable)}
                        style={{ flex: 1, minWidth: 0, gap: 1, marginLeft: -6, paddingHorizontal: 6, paddingVertical: 2, marginVertical: -2, borderRadius: uiRadius.control }}
                    >{heading}</Pressable>
                ) : <View style={{ flex: 1, minWidth: 0, gap: 1 }}>{heading}</View>}
                <Switch
                    testID={`hub-pod-routine-toggle-${routine.id}`}
                    accessibilityLabel={zh ? `启用 ${routine.title}` : `Enable ${routine.title}`}
                    value={routine.enabled}
                    disabled={busy}
                    onValueChange={() => void act(() => save(toggleRoutinePatch(routine)))}
                />
            </View>
            {note ? <Text testID={`hub-pod-routine-note-${routine.id}`} numberOfLines={2} style={{ ...uiFont.caption, color: failing && !pending ? tones.danger.fg : theme.colors.textSecondary, ...Typography.default() }}>{note}</Text> : null}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <Pressable
                    testID={`hub-pod-routine-mode-${routine.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={canSwitchMode
                        ? (zh ? `执行方式：${modeLabel}，点按切换` : `Runs as: ${modeLabel}. Press to switch.`)
                        : (zh ? `${modeLabel}，共享或群聊会话仅支持本会话直跑` : `${modeLabel}. Shared or group chats run routines in this chat only.`)}
                    disabled={busy || !canSwitchMode}
                    onPress={() => void act(() => save(switchModePatch(routine)))}
                    {...touchTarget(roomy ? 30 : 24, 4)}
                    style={({ pressed }) => ({
                        flexShrink: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 4, height: roomy ? 30 : 24, paddingHorizontal: 8, borderRadius: uiRadius.pill,
                        borderWidth: 1, borderColor: colors.border, backgroundColor: colors.subtle, opacity: busy || !canSwitchMode ? 0.55 : pressed ? 0.7 : 1,
                    })}
                >
                    <Ionicons name={isolated ? 'git-branch-outline' : 'chatbubble-outline'} size={12} color={theme.colors.textSecondary} />
                    <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>{modeLabel}</Text>
                    {canSwitchMode ? <Ionicons name="swap-horizontal-outline" size={12} color={colors.tertiary} /> : null}
                </Pressable>
                <View style={{ flex: 1 }} />
                {openable && canSplit ? <RowReveal roomy={roomy}><IconAction testID={`hub-pod-routine-split-${routine.id}`} icon="albums-outline" label={copy.split} onPress={() => split(openable)} roomy={roomy} /></RowReveal> : null}
                {/* Lines the bare icon up with the switch above it. */}
                <View style={{ marginRight: roomy ? -8 : -5 }}><IconAction testID={`hub-pod-routine-run-${routine.id}`} icon="play-outline" label={zh ? '立即执行' : 'Run now'} disabled={busy || pending} onPress={() => void runNow()} roomy={roomy} /></View>
            </View>
        </View>
    );
}
