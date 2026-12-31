/**
 * The collaboration capsule: who else is working with this chat. Digital specialists it dispatched and
 * colleagues' AIs it talks to stand together as overlapping faces, like the members of a group chat.
 *
 * It sits in the chat header beside the orchestration pod and never covers a message. Wide desktop web
 * opens a panel under it; phones, narrow panes and native open the same roster as a dialog. A chat
 * that works alone shows nothing.
 */
import * as React from 'react';
import { Image, Platform, ScrollView, View, useWindowDimensions, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { ProviderIcon } from '@/components/ProviderIcon';
import { Text } from '@/components/StyledText';
import { lmcColors, touchTarget, uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { useNavigateToSession } from '@/hooks/useNavigateToSession';
import { usePersonalizationMotion } from '@/hooks/usePersonalizationMotion';
import { Modal } from '@/modal';
import {
    refreshSessionCollaboration, useSessionCollaboration, type SessionCollaborationChildWorker, type SessionCollaborationColleagueItem, type SessionCollaborationSpecialistItem,
} from '@/sync/apiSessionCollaboration';
import { useSession, useSetting } from '@/sync/storage';
import { t } from '@/text';
import { CHILD_WORKER_ENGINE_NAMES, childWorkerTone, describeChildWorker } from '@/utils/lmc/collaborationChildWorker';
import { hubPodPopoverBox, type HubPodPopoverBox } from '@/utils/lmc/hubOrchestrationNodes';
import { isSessionLocked, useLockedChatsStore } from '@/utils/lmc/lockedChats';
import {
    buildSessionCollaborationPillModel, colleagueAvatarState, colleagueStatusTone, monogram, specialistAvatarState, specialistDetail, specialistStatusTone, usesCollaborationPopover,
    type CollaborationAvatarState, type CollaborationSeverity, type CollaborationTone, type SessionCollaborationLabels, type SessionCollaborationPillModel,
} from '@/utils/lmc/sessionCollaboration';
import { openSessionInSplitView, SPLIT_PANE_MIN_WIDTH } from '@/utils/lmc/splitPane';
import { useIsTablet } from '@/utils/responsive';
import { useBriefingImage } from './briefings/loungeTheme';
import { lmcPopoverSurface } from './elevation';
import { openLiaisonHub, openSpecialistsHub } from './ScheduledRoutinesDialog';
import { UtilityDialog } from './UtilityDialog';
import { useWorkspaceBus } from './workspaceBusStore';

const POPOVER_WIDTH = 368;
const CAPSULE_HEIGHT = 32;
/** The face itself; a ring in the colour of the surface cuts it out of its neighbour. */
const FACE = 22;
const RING = 2;
const OVERLAP = 8;
const EXIT_MS = 140;
const HEADLINE_MIN_PANE_WIDTH = 920;
const STYLE_ID = 'lmc-collab-pill-motion';
const isWeb = Platform.OS === 'web';

type Theme = ReturnType<typeof useUnistyles>['theme'];

/** Only transform and opacity move. Whoever asked for less motion, here or in the system, gets none. */
function installCollabMotion() {
    if (!isWeb || typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
@keyframes lmc-collab-in{from{opacity:0;transform:translateY(-6px) scale(.97)}to{opacity:1;transform:none}}
@keyframes lmc-collab-fade{from{opacity:0}}
@keyframes lmc-collab-pulse{0%{opacity:.75;transform:scale(1)}70%,100%{opacity:0;transform:scale(1.42)}}
[data-lmc-collab-panel]{transform-origin:top right;animation:lmc-collab-in 200ms cubic-bezier(.16,1,.3,1)}
[data-lmc-collab-panel="closing"]{opacity:0;transform:translateY(-4px) scale(.98);pointer-events:none;animation:none;transition:opacity ${EXIT_MS}ms cubic-bezier(.4,0,1,1),transform ${EXIT_MS}ms cubic-bezier(.4,0,1,1)}
[data-lmc-collab-pulse]{animation:lmc-collab-pulse 1800ms cubic-bezier(.2,.6,.3,1) infinite;will-change:transform,opacity}
html[data-lmc-motion="gentle"] [data-lmc-collab-panel]{animation-name:lmc-collab-fade;animation-duration:140ms;transform:none}
html[data-lmc-motion="gentle"] [data-lmc-collab-pulse]{animation-duration:2800ms}
html[data-lmc-motion="off"] :is([data-lmc-collab-panel],[data-lmc-collab-pulse]){animation:none;transition:none;transform:none}
html[data-lmc-motion="off"] [data-lmc-collab-pulse]{opacity:0}
@media(prefers-reduced-motion:reduce){[data-lmc-collab-panel],[data-lmc-collab-pulse]{animation:none!important;transition:none!important;transform:none!important}[data-lmc-collab-pulse]{opacity:0!important}}
`;
    document.head.appendChild(style);
}

const data = (dataSet: Record<string, string>) => (isWeb ? { dataSet } : {}) as object;
/** Pressing it must not take the caret out of the message box. */
const keepCaret = { onMouseDown: (event: { preventDefault?: () => void }) => event.preventDefault?.() } as object;

const SPECIALIST_GLYPHS: Record<string, keyof typeof Ionicons.glyphMap> = {
    analytics: 'analytics-outline', shield: 'shield-checkmark-outline', code: 'code-slash-outline', document: 'document-text-outline', radar: 'radio-outline',
    sparkles: 'sparkles-outline', rocket: 'rocket-outline', megaphone: 'megaphone-outline', layers: 'layers-outline', pulse: 'pulse-outline',
};

const SPECIALIST_STATUS = { running: 'stRunning', needs_approval: 'stNeedsApproval', queued: 'stQueued', completed: 'stCompleted', failed: 'stFailed', cancelled: 'stCancelled' } as const;
const COLLEAGUE_STATUS = { needs_approval: 'csNeedsApproval', active: 'csActive', answered: 'csAnswered', declined: 'csDeclined', expired: 'csExpired' } as const;
const WORKER_STATUS = { attention: 'wkAttention', thinking: 'wkThinking', active: 'wkActive', ended: 'wkEnded' } as const;
const DIRECTION = { outbound: 'dirOutbound', inbound: 'dirInbound', both: 'dirBoth' } as const;

const labels = (): SessionCollaborationLabels => ({
    attention: (count) => t('lmc.collab.attention', { count }),
    working: (count) => t('lmc.collab.working', { count }),
    group: (count) => t('lmc.collab.group', { count }),
    subtitle: t('lmc.collab.subtitle'),
});

function stateInk(theme: Theme, state: CollaborationAvatarState | CollaborationSeverity): string | null {
    const colors = lmcColors(theme);
    return state === 'attention' ? colors.attention : state === 'working' ? colors.brandInk : null;
}

function useCollaborationModel(sessionId: string, { embedded, open }: { embedded?: boolean; open: boolean }): SessionCollaborationPillModel {
    const session = useSession(sessionId);
    const lockedSessionIds = useSetting('lockedSessionIds');
    const unlocked = useLockedChatsStore((state) => state.unlocked);
    const locked = !unlocked && isSessionLocked(sessionId, lockedSessionIds ?? []);
    const enabled = Boolean(session) && !embedded && !locked;
    const answer = useSessionCollaboration(sessionId, enabled, { open });
    // A turn that just ended may have called in a specialist or asked a colleague.
    const thinking = Boolean(session?.thinking);
    React.useEffect(() => { if (enabled) void refreshSessionCollaboration(sessionId); }, [thinking, enabled, sessionId]);
    return React.useMemo(() => buildSessionCollaborationPillModel({ data: answer, locked, embedded, labels: labels() }), [answer, locked, embedded]);
}

/** One face. A portrait when there is one; otherwise a specialist's icon or a colleague's letters. */
function Face({ name, avatarUrl, icon, kind, state, pulse, size = FACE, cutout, testID }: {
    name: string; avatarUrl: string | null; icon: string | null; kind: 'specialist' | 'colleague'; state: CollaborationAvatarState; pulse: boolean; size?: number;
    /** The colour behind it, when it overlaps a neighbour. */
    cutout?: string; testID?: string;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const motion = usePersonalizationMotion();
    const picture = useBriefingImage(avatarUrl);
    const ink = stateInk(theme, state);
    const ring = cutout ? RING : 0;
    const box = size + ring * 2;
    const dot = Math.max(7, Math.round(size * 0.3));
    const specialist = kind === 'specialist';
    return (
        <View testID={testID} accessibilityLabel={name} {...data({ lmcCollabFace: state })} style={{ width: box, height: box }}>
            {pulse && ink && motion !== 'off' ? <View pointerEvents="none" {...data({ lmcCollabPulse: state })} style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: box / 2, borderWidth: 1.5, borderColor: ink, opacity: isWeb ? 1 : 0 }} /> : null}
            <View style={{ width: box, height: box, borderRadius: box / 2, borderWidth: ring, borderColor: cutout ?? 'transparent', overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: specialist ? colors.brandSoft : colors.subtle }}>
                {picture?.src
                    ? <Image source={{ uri: picture.src }} accessibilityIgnoresInvertColors style={{ width: size, height: size, borderRadius: size / 2 }} />
                    : specialist
                        ? <Ionicons name={SPECIALIST_GLYPHS[icon ?? ''] ?? 'person-outline'} size={Math.round(size * 0.56)} color={colors.brandInk} />
                        : <Text numberOfLines={1} style={{ fontSize: size >= 32 ? 13 : 11, lineHeight: size >= 32 ? 18 : 14, color: theme.colors.text, ...Typography.default('semiBold') }}>{Array.from(monogram(name)).slice(0, size >= 32 ? 2 : 1).join('')}</Text>}
            </View>
            {ink ? <View pointerEvents="none" style={{ position: 'absolute', right: 0, bottom: 0, width: dot, height: dot, borderRadius: dot / 2, borderWidth: 1.5, borderColor: cutout ?? theme.colors.surface, backgroundColor: ink }} /> : null}
        </View>
    );
}

function FaceStack({ model, limit, cutout }: { model: SessionCollaborationPillModel; limit: number; cutout: string }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const shown = model.avatars.slice(0, limit);
    const rest = model.totalParticipants - shown.length;
    const box = FACE + RING * 2;
    return (
        <View testID="session-collaboration-stack" style={{ flexDirection: 'row', alignItems: 'center' }}>
            {shown.map((avatar, index) => (
                <View key={avatar.key} style={{ marginLeft: index === 0 ? 0 : -OVERLAP, zIndex: shown.length - index }}>
                    <Face testID={`session-collaboration-face-${avatar.key}`} name={avatar.name} avatarUrl={avatar.avatarUrl} icon={avatar.icon} kind={avatar.kind} state={avatar.state} pulse={avatar.pulse} cutout={cutout} />
                </View>
            ))}
            {rest > 0 ? (
                <View testID="session-collaboration-overflow" accessibilityLabel={t('lmc.collab.more', { count: rest })} style={{ marginLeft: -OVERLAP, minWidth: box, height: box, borderRadius: box / 2, paddingLeft: OVERLAP, paddingRight: 5, borderWidth: RING, borderColor: cutout, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.subtle }}>
                    <Text style={{ fontSize: 11, lineHeight: 14, color: theme.colors.textSecondary, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}>+{rest}</Text>
                </View>
            ) : null}
        </View>
    );
}

const summaryOf = (model: SessionCollaborationPillModel) => `${t('lmc.collab.summary', { count: model.totalParticipants })} · ${model.headline}`;

export const SessionCollaborationPill = React.memo(function SessionCollaborationPill({ sessionId, paneWidth, embedded }: {
    sessionId: string;
    /** Width of the chat pane the header spans, without the sidebar and any split pane. */
    paneWidth: number;
    embedded?: boolean;
}) {
    const isTablet = useIsTablet();
    React.useEffect(installCollabMotion, []);
    return usesCollaborationPopover({ isTablet, isWeb, paneWidth })
        ? <CollaborationCapsule key={sessionId} sessionId={sessionId} paneWidth={paneWidth} embedded={embedded} />
        : <CollaborationCompactPill sessionId={sessionId} embedded={embedded} />;
});

/** The capsule and its panel. The panel is drawn on the page itself, so neither the header nor the chat can clip it. */
function CollaborationCapsule({ sessionId, paneWidth, embedded }: { sessionId: string; paneWidth: number; embedded?: boolean }) {
    const { theme } = useUnistyles();
    const [phase, setPhase] = React.useState<'closed' | 'open' | 'closing'>('closed');
    const [box, setBox] = React.useState<HubPodPopoverBox>({ top: 0, right: 0, maxHeight: 0 });
    const model = useCollaborationModel(sessionId, { embedded, open: phase === 'open' });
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
            // Scrolling the roster itself, or the chat, moves nothing the capsule sits on.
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

    const colors = lmcColors(theme);
    const surface = lmcPopoverSurface(theme);
    const attention = model.severity === 'attention';
    const ground = attention ? colors.attentionSoft : surface.backgroundColor;
    const wordy = paneWidth >= HEADLINE_MIN_PANE_WIDTH;

    return (
        <>
            <Pressable
                ref={capsuleRef}
                testID="session-collaboration-pill"
                accessibilityRole="button"
                accessibilityLabel={summaryOf(model)}
                accessibilityState={{ expanded: phase === 'open' }}
                aria-expanded={phase === 'open'}
                aria-haspopup="dialog"
                tooltip={wordy ? undefined : model.headline}
                {...keepCaret}
                {...data({ lmcCollabSeverity: model.severity })}
                onPress={() => setPhase((value) => (value === 'open' ? 'closing' : 'open'))}
                style={{
                    height: CAPSULE_HEIGHT, borderRadius: CAPSULE_HEIGHT / 2, marginRight: 6, paddingLeft: 2, paddingRight: wordy ? 12 : 4,
                    flexDirection: 'row', alignItems: 'center', gap: 7, flexShrink: 0, borderWidth: 1,
                    borderColor: surface.borderColor, backgroundColor: ground,
                }}
            >
                <FaceStack model={model} limit={model.avatars.length} cutout={theme.colors.surface} />
                {wordy ? <Text testID="session-collaboration-headline" numberOfLines={1} style={{ maxWidth: 160, fontSize: 13, lineHeight: 18, color: stateInk(theme, model.severity) ?? theme.colors.text, ...Typography.default('semiBold') }}>{model.headline}</Text> : null}
            </Pressable>
            {phase === 'closed' ? null : createWebPortal(
                <View
                    ref={panelRef}
                    testID="session-collaboration-popover"
                    role="dialog"
                    aria-label={t('lmc.collab.title')}
                    {...data({ lmcCollabPanel: phase })}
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
                    <CollaborationRoster model={model} onLeave={close} headed maxHeight={box.maxHeight} />
                </View>,
            )}
        </>
    );
}

function createWebPortal(node: React.ReactNode) {
    const reactDom = require('react-dom') as typeof import('react-dom');
    return reactDom.createPortal(node, document.body);
}

/** Phones, narrow panes and native: two faces and how many more, and the roster as a dialog. */
function CollaborationCompactPill({ sessionId, embedded }: { sessionId: string; embedded?: boolean }) {
    const { theme } = useUnistyles();
    const model = useCollaborationModel(sessionId, { embedded, open: false });
    if (!model.visible) return null;
    const colors = lmcColors(theme);
    const ground = model.severity === 'attention' ? colors.attentionSoft : colors.subtle;
    return (
        <Pressable
            testID="session-collaboration-pill"
            accessibilityRole="button"
            accessibilityLabel={summaryOf(model)}
            tooltip={model.headline}
            {...data({ lmcCollabSeverity: model.severity })}
            onPress={() => Modal.show({ component: SessionCollaborationDialog, props: { sessionId }, blurBackdrop: true, animateExit: true })}
            {...touchTarget(30, 2)}
            style={({ pressed }) => ({
                height: 30, marginRight: 4, paddingHorizontal: 2, borderRadius: 15,
                flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
                backgroundColor: ground, opacity: pressed ? 0.7 : 1,
            })}
        >
            <FaceStack model={model} limit={2} cutout={theme.colors.surface} />
        </Pressable>
    );
}

export const SessionCollaborationDialog = React.memo(function SessionCollaborationDialog({ sessionId, onClose }: { sessionId: string; onClose?: () => void }) {
    const model = useCollaborationModel(sessionId, { open: true });
    return (
        <UtilityDialog testID="session-collaboration-dialog" title={t('lmc.collab.title')} onClose={onClose} maxWidth={480} fitContent>
            <CollaborationRoster model={model} onLeave={() => onClose?.()} roomy />
        </UtilityDialog>
    );
});

function Badge({ label, tone, testID }: { label: string; tone: CollaborationTone; testID?: string }) {
    const { theme } = useUnistyles();
    const palette = uiTones(theme)[tone];
    return (
        <View testID={testID} {...data({ lmcCollabTone: tone })} style={{ flexShrink: 0, height: 20, borderRadius: 10, paddingHorizontal: 7, justifyContent: 'center', borderWidth: 1, borderColor: palette.border, backgroundColor: palette.bg }}>
            <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 14, color: palette.fg, ...Typography.default('semiBold') }}>{label}</Text>
        </View>
    );
}

function RowAction({ label, icon, onPress, strong = false, testID }: { label: string; icon: keyof typeof Ionicons.glyphMap; onPress: () => void; strong?: boolean; testID: string }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const ink = strong ? colors.attention : theme.colors.text;
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} {...touchTarget(28, 4)}
            style={({ pressed }) => ({ height: 28, borderRadius: 14, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: strong ? colors.attentionSoft : colors.subtle, opacity: pressed ? 0.7 : 1 })}>
            <Ionicons name={icon} size={13} color={ink} />
            <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: ink, ...Typography.default('semiBold') }}>{label}</Text>
        </Pressable>
    );
}

function SectionTitle({ label, count }: { label: string; count: number }) {
    const { theme } = useUnistyles();
    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 6, paddingTop: 10, paddingBottom: 4 }}>
            <Text accessibilityRole="header" style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{label}</Text>
            <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, fontVariant: ['tabular-nums'], ...Typography.default() }}>{count}</Text>
        </View>
    );
}

/** The same roster under the capsule and in the dialog. */
function CollaborationRoster({ model, onLeave, roomy = false, headed = false, maxHeight }: { model: SessionCollaborationPillModel; onLeave: () => void; roomy?: boolean; /** The dialog already has a title of its own. */ headed?: boolean; /** All the panel may take; the list scrolls inside what the heading leaves. */ maxHeight?: number }) {
    const { theme } = useUnistyles();
    const navigate = useNavigateToSession();
    const { width } = useWindowDimensions();
    const canSplit = isWeb && width >= SPLIT_PANE_MIN_WIDTH;
    const jump = {
        canSplit,
        open: (sessionId: string) => { onLeave(); navigate(sessionId); },
        split: (sessionId: string) => { onLeave(); openSessionInSplitView(sessionId); useWorkspaceBus.getState().focusStageTab('session'); },
        ledger: (runId: string) => { onLeave(); openSpecialistsHub(runId || undefined); },
        liaison: (requestId: string) => { onLeave(); openLiaisonHub(requestId || undefined); },
    };
    return (
        <View testID="session-collaboration-roster" style={{ flexShrink: 1, minHeight: 0 }}>
            <View style={{ paddingHorizontal: roomy ? 20 : 14, paddingTop: headed ? 14 : 4, paddingBottom: 10, gap: 4, borderBottomWidth: 1, borderBottomColor: theme.colors.divider }}>
                {headed ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Text accessibilityRole="header" numberOfLines={1} style={{ flex: 1, fontSize: 15, lineHeight: 22, color: theme.colors.text, ...Typography.default('semiBold') }}>{t('lmc.collab.title')}</Text>
                        <Badge testID="session-collaboration-state" label={model.headline} tone={model.severity === 'attention' ? 'warning' : model.severity === 'working' ? 'accent' : 'neutral'} />
                    </View>
                ) : <View style={{ alignSelf: 'flex-start' }}><Badge testID="session-collaboration-state" label={model.headline} tone={model.severity === 'attention' ? 'warning' : model.severity === 'working' ? 'accent' : 'neutral'} /></View>}
                {model.specialists.length ? (
                    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 5 }}>
                        <Ionicons name="shield-checkmark-outline" size={13} color={theme.colors.textSecondary} style={{ marginTop: 2 }} />
                        <Text testID="session-collaboration-subtitle" style={{ flex: 1, fontSize: 12, lineHeight: 17, color: theme.colors.textSecondary, ...Typography.default() }}>{model.subtitle}</Text>
                    </View>
                ) : null}
            </View>
            <ScrollView style={{ flexShrink: 1, ...(maxHeight ? { maxHeight: Math.max(96, maxHeight - 92) } : {}) }} contentContainerStyle={{ paddingHorizontal: roomy ? 14 : 8, paddingBottom: 10 }} keyboardShouldPersistTaps="handled">
                {model.specialists.length ? <SectionTitle label={t('lmc.collab.specialists')} count={model.specialists.length} /> : null}
                {model.specialists.map((item) => (
                    <React.Fragment key={item.specialistId}>
                        <SpecialistRow item={item} jump={jump} />
                        {item.childWorkers?.length ? <ChildWorkerBranch item={item} workers={item.childWorkers} onOpen={jump.open} /> : null}
                    </React.Fragment>
                ))}
                {model.colleagues.length ? <SectionTitle label={t('lmc.collab.colleagues')} count={model.colleagues.length} /> : null}
                {model.colleagues.map((item) => <ColleagueRow key={item.accountId} item={item} onOpen={() => jump.liaison(item.latestRequestId)} />)}
            </ScrollView>
        </View>
    );
}

interface Jump { canSplit: boolean; open: (sessionId: string) => void; split: (sessionId: string) => void; ledger: (runId: string) => void; liaison: (requestId: string) => void }

function SpecialistRow({ item, jump }: { item: SessionCollaborationSpecialistItem; jump: Jump }) {
    const { theme } = useUnistyles();
    const tones = uiTones(theme);
    const state = specialistAvatarState(item);
    const detail = specialistDetail(item);
    const session = item.canOpenSession && item.specialistSessionId ? item.specialistSessionId : null;
    const awaitsMe = item.status === 'needs_approval' && item.canApprove;
    return (
        <View testID={`session-collaboration-specialist-${item.specialistId}`} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingHorizontal: 6, paddingVertical: 8 }}>
            <Face name={item.name} avatarUrl={item.avatarUrl} icon={item.icon} kind="specialist" state={state} pulse={item.status === 'running' || item.status === 'needs_approval'} size={36} />
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold') }}>{item.name}</Text>
                    {item.role ? <Text numberOfLines={1} style={{ flexShrink: 2, fontSize: 12, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default() }}>{item.role}</Text> : null}
                    <View style={{ flex: 1 }} />
                    <Badge testID={`session-collaboration-specialist-status-${item.specialistId}`} label={t(`lmc.collab.${SPECIALIST_STATUS[item.status] ?? 'stQueued'}`)} tone={specialistStatusTone(item.status)} />
                </View>
                {item.serviceAccountId ? (
                    <View testID={`session-collaboration-isolated-${item.specialistId}`} style={{ alignSelf: 'flex-start', height: 18, borderRadius: 9, paddingHorizontal: 6, flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: tones.neutral.bg }}>
                        <Ionicons name="shield-checkmark-outline" size={11} color={tones.neutral.fg} />
                        <Text style={{ fontSize: 11, lineHeight: 14, color: tones.neutral.fg, ...Typography.default() }}>{t('lmc.collab.isolatedAccount')}</Text>
                    </View>
                ) : null}
                {item.latestTitle ? <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 19, color: theme.colors.text, ...Typography.default() }}>{item.latestTitle}</Text> : null}
                {detail ? <Text numberOfLines={2} style={{ fontSize: 12, lineHeight: 17, color: item.status === 'failed' ? tones.danger.fg : theme.colors.textSecondary, ...Typography.default() }}>{detail}</Text> : null}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingTop: 3 }}>
                    {awaitsMe ? <RowAction testID={`session-collaboration-approve-${item.specialistId}`} strong icon="hand-left-outline" label={t('lmc.collab.handleApproval')} onPress={() => jump.ledger(item.latestRunId)} /> : null}
                    {session ? <RowAction testID={`session-collaboration-open-${item.specialistId}`} icon="chatbubble-ellipses-outline" label={t('lmc.collab.openSession')} onPress={() => jump.open(session)} /> : null}
                    {session && jump.canSplit ? <RowAction testID={`session-collaboration-split-${item.specialistId}`} icon="albums-outline" label={t('lmc.collab.openSplit')} onPress={() => jump.split(session)} /> : null}
                    {!awaitsMe && item.latestRunId ? <RowAction testID={`session-collaboration-ledger-${item.specialistId}`} icon="reader-outline" label={t('lmc.collab.openLedger')} onPress={() => jump.ledger(item.latestRunId)} /> : null}
                </View>
            </View>
        </View>
    );
}

/** The execution workers a lead specialist started, hanging under its card. */
function ChildWorkerBranch({ item, workers, onOpen }: { item: SessionCollaborationSpecialistItem; workers: SessionCollaborationChildWorker[]; onOpen: (sessionId: string) => void }) {
    return (
        <View testID={`session-collaboration-workers-${item.specialistId}`} style={{ paddingLeft: 24, paddingRight: 6, paddingBottom: 6, gap: 2 }}>
            {workers.map((worker, index) => <ChildWorkerRow key={worker.sessionId} worker={worker} number={index + 1} leadSessionId={item.specialistSessionId} onOpen={onOpen} />)}
        </View>
    );
}

/** A session on this device that may be read out. A locked one stays unread, which is not the same as one that has not arrived. */
function useReadableSession(sessionId: string | null) {
    const session = useSession(sessionId ?? '');
    const lockedSessionIds = useSetting('lockedSessionIds');
    const unlocked = useLockedChatsStore((state) => state.unlocked);
    const locked = Boolean(sessionId) && !unlocked && isSessionLocked(sessionId!, lockedSessionIds ?? []);
    return { locked, session: session && sessionId && !locked ? session : null };
}

function ChildWorkerRow({ worker, number, leadSessionId, onOpen }: { worker: SessionCollaborationChildWorker; number: number; leadSessionId: string | null; onOpen: (sessionId: string) => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const own = useReadableSession(worker.sessionId);
    const lead = useReadableSession(leadSessionId);
    // The lead's record names its workers, so it is no source for one that is locked.
    const view = describeChildWorker(worker, own.session, own.locked ? null : lead.session);
    // A duty alone still says which worker this is; the number is for one nothing is known about.
    const title = view.title ?? (view.duty ? null : t('lmc.collab.workerName', { count: number }));
    const status = t(`lmc.collab.${WORKER_STATUS[view.state]}`);
    const label = [view.duty, title, view.engine ? CHILD_WORKER_ENGINE_NAMES[view.engine] : null, status].filter(Boolean).join(' · ');
    const canOpen = worker.canOpenSession;
    return (
        <Pressable testID={`session-collaboration-worker-${worker.sessionId}`} disabled={!canOpen} accessibilityRole={canOpen ? 'button' : 'text'} accessibilityLabel={canOpen ? `${label} · ${t('lmc.collab.openSession')}` : label} tooltip={canOpen ? t('lmc.collab.openSession') : undefined} onPress={canOpen ? () => onOpen(worker.sessionId) : undefined} {...touchTarget(32, 2)}
            style={{ minHeight: 32, borderRadius: 10, paddingHorizontal: 6, paddingVertical: 4, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Ionicons name="return-down-forward-outline" size={13} color={theme.colors.textSecondary} />
            {view.engine ? <ProviderIcon kind={view.engine} size={14} /> : <Ionicons name="hardware-chip-outline" size={14} color={theme.colors.textSecondary} />}
            {view.duty ? (
                <View testID={`session-collaboration-worker-duty-${worker.sessionId}`} style={{ flexShrink: title ? 0 : 1, maxWidth: title ? 96 : undefined, height: 18, borderRadius: 9, paddingHorizontal: 6, justifyContent: 'center', backgroundColor: colors.brandSoft }}>
                    <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 14, color: colors.brandInk, ...Typography.default('semiBold') }}>{view.duty}</Text>
                </View>
            ) : null}
            {title ? <Text testID={`session-collaboration-worker-title-${worker.sessionId}`} numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 12, lineHeight: 17, color: view.state === 'ended' ? theme.colors.textSecondary : theme.colors.text, ...Typography.default() }}>{title}</Text> : <View style={{ flex: 1 }} />}
            <Badge testID={`session-collaboration-worker-status-${worker.sessionId}`} label={status} tone={childWorkerTone(view.state)} />
            {canOpen ? <Ionicons name="chevron-forward" size={13} color={theme.colors.textSecondary} /> : null}
        </Pressable>
    );
}

function ColleagueRow({ item, onOpen }: { item: SessionCollaborationColleagueItem; onOpen: () => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const state = colleagueAvatarState(item);
    const canOpen = Boolean(item.latestRequestId);
    const label = [item.displayName, item.department, t(`lmc.collab.${DIRECTION[item.direction] ?? 'dirBoth'}`), item.latestSubject].filter(Boolean).join(' · ');
    return (
        <Pressable testID={`session-collaboration-colleague-${item.accountId}`} disabled={!canOpen} accessibilityRole={canOpen ? 'button' : 'text'} accessibilityLabel={canOpen ? `${label} · ${t('lmc.collab.openLiaison')}` : label} tooltip={canOpen ? t('lmc.collab.openLiaison') : undefined} onPress={canOpen ? onOpen : undefined}
            style={{ borderRadius: 12, flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingHorizontal: 6, paddingVertical: 8 }}>
            <Face name={item.displayName} avatarUrl={item.avatarUrl} icon={null} kind="colleague" state={state} pulse={state !== 'idle'} size={36} />
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold') }}>{item.displayName}</Text>
                    {item.department ? <Text numberOfLines={1} style={{ flexShrink: 2, fontSize: 12, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default() }}>{item.department}</Text> : null}
                    <View style={{ flex: 1 }} />
                    <Badge testID={`session-collaboration-colleague-status-${item.accountId}`} label={t(`lmc.collab.${COLLEAGUE_STATUS[item.status] ?? 'csActive'}`)} tone={colleagueStatusTone(item.status)} />
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <View testID={`session-collaboration-direction-${item.accountId}`} style={{ flexShrink: 0, height: 18, borderRadius: 9, paddingHorizontal: 6, flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: colors.subtle }}>
                        <Ionicons name={item.direction === 'outbound' ? 'arrow-up-outline' : item.direction === 'inbound' ? 'arrow-down-outline' : 'swap-vertical-outline'} size={11} color={theme.colors.textSecondary} />
                        <Text style={{ fontSize: 11, lineHeight: 14, color: theme.colors.textSecondary, ...Typography.default() }}>{t(`lmc.collab.${DIRECTION[item.direction] ?? 'dirBoth'}`)}</Text>
                    </View>
                    <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, lineHeight: 17, color: theme.colors.textSecondary, ...Typography.default() }}>{t(item.latestKind === 'coordinate' ? 'lmc.collab.kindCoordinate' : 'lmc.collab.kindQuery')}</Text>
                </View>
                {item.latestSubject ? <Text numberOfLines={2} style={{ fontSize: 13, lineHeight: 19, color: theme.colors.text, ...Typography.default() }}>{item.latestSubject}</Text> : null}
            </View>
            {canOpen ? <Ionicons name="chevron-forward" size={14} color={theme.colors.textSecondary} style={{ marginTop: 3 }} /> : null}
        </Pressable>
    );
}
