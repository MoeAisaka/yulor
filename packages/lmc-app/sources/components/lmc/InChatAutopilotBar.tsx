/**
 * Autopilot inside a chat, drawn above the composer: a strip to start it, the agent's proposal,
 * the live controls, and the decisions that need a person.
 *
 * The server accepts every action here from a signed-in web session only, so native builds show the
 * same cards without their buttons. Nothing here may offer voice input or voice confirmation.
 */
import * as React from 'react';
import { Platform, ScrollView, TextInput, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import type { AutopilotMission } from 'lmc-wire';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { approveMission, cancelMission, createMissionDraft, pauseMission, rejectMission, resumeMission, startMission } from '@/sync/apiMissions';
import { applyMission, refreshSessionMission } from '@/sync/missionsStore';
import { lmcColors, touchTarget, uiFont, uiRadius, uiTones } from '@/components/ui/tokens';
import { t } from '@/text';
import {
    IN_CHAT_BUDGETS,
    MAX_GOAL_LENGTH,
    MISSION_AUTONOMY_KEYS,
    MISSION_ENGINE_LABELS,
    MISSION_PAUSE_REASON_KEYS,
    canSubmitResume,
    missionControls,
    missionErrorKey,
    pendingRedGate,
    toInChatDraftBody,
    type InChatAutonomy,
    type InChatBudget,
    type InChatLaunch,
    type InChatSession,
    type MissionErrorKey,
} from './missionsViewModel';
import { MissionBadge, MissionButton, MissionCheckbox, MissionNotice } from './missionUi';
import { RedGateApprovalCard } from './RedGateApprovalCard';

const canControl = () => Platform.OS === 'web';

export type LaunchResult = { ok: true } | { ok: false; errorKey: MissionErrorKey; /** The draft exists; only starting it failed. */ saved: boolean };

/** Creates the mission and starts it right away: pressing Start is the person's go-ahead. */
export async function launchInChatMission(launch: InChatLaunch, session: InChatSession): Promise<LaunchResult> {
    if (!canControl()) return { ok: false, errorKey: 'lmc.missions.errorWebOnly', saved: false };
    const body = toInChatDraftBody(launch, session);
    if (!body) return { ok: false, errorKey: 'lmc.missions.errorInvalid', saved: false };
    let draft: AutopilotMission | null = null;
    try {
        draft = await createMissionDraft(body);
        applyMission(await startMission(draft.id));
        return { ok: true };
    } catch (error) {
        // A saved draft that could not start stays in the chat as a proposal, ready to try again.
        if (draft) applyMission(draft);
        else void refreshSessionMission(session.sessionId);
        return { ok: false, errorKey: missionErrorKey(error), saved: draft !== null };
    }
}

interface AutopilotDraft {
    goal: string;
    /** Bumped for each opening, so the strip starts from the new text. */
    key: number;
}

/** The strip's state, held by the chat so the composer button and `/autopilot` can both drive it. */
export function useInChatAutopilot(session: InChatSession) {
    const { sessionId } = session;
    const [draft, setDraft] = React.useState<AutopilotDraft | null>(null);
    const [busy, setBusy] = React.useState(false);
    const [errorKey, setErrorKey] = React.useState<MissionErrorKey | null>(null);
    const busyRef = React.useRef(false);
    const latest = React.useRef(session);
    latest.current = session;

    React.useEffect(() => {
        busyRef.current = false;
        setDraft(null);
        setBusy(false);
        setErrorKey(null);
    }, [sessionId]);

    // In the strip an error stays beside the form; on its own it goes away by itself.
    React.useEffect(() => {
        if (!errorKey || draft) return;
        const timer = setTimeout(() => setErrorKey(null), 9000);
        return () => clearTimeout(timer);
    }, [errorKey, draft]);

    const open = React.useCallback((goal = '') => {
        setErrorKey(null);
        setDraft((current) => ({ goal, key: (current?.key ?? 0) + 1 }));
    }, []);
    const close = React.useCallback(() => {
        setDraft(null);
        setErrorKey(null);
    }, []);
    const launch = React.useCallback(async (input: InChatLaunch): Promise<boolean> => {
        if (busyRef.current) return false;
        const target = latest.current;
        busyRef.current = true;
        setBusy(true);
        setErrorKey(null);
        const result = await launchInChatMission(input, target);
        // The reader moved to another chat; its own strip must not take over this outcome.
        if (latest.current.sessionId !== target.sessionId) return result.ok;
        busyRef.current = false;
        setBusy(false);
        if (result.ok) {
            setDraft(null);
        } else {
            setErrorKey(result.errorKey);
            // From `/autopilot <goal>` there is no strip yet: open one so the words are not lost.
            // A saved draft is on screen as a proposal instead.
            setDraft((current) => (result.saved ? null : current ?? { goal: input.goal, key: 1 }));
        }
        return result.ok;
    }, []);
    return { draft, busy, errorKey, setErrorKey, open, close, launch };
}

const cardStyle = (theme: ReturnType<typeof useUnistyles>['theme'], borderColor?: string) => ({
    gap: 8,
    padding: 12,
    marginBottom: 8,
    borderRadius: uiRadius.card,
    borderWidth: 1,
    borderColor: borderColor ?? lmcColors(theme).border,
    backgroundColor: theme.colors.surfaceHigh,
});

function budgetDuration(minutes: number): string {
    return minutes % 60 === 0
        ? t('lmc.missions.durationHours', { count: minutes / 60 })
        : t('lmc.missions.durationMinutes', { count: minutes });
}

function PresetChip({ label, active, disabled, onPress, testID }: {
    label: string;
    active: boolean;
    disabled: boolean;
    onPress: () => void;
    testID: string;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <Pressable
            testID={testID}
            accessibilityRole="radio"
            accessibilityLabel={label}
            accessibilityState={{ checked: active, disabled }}
            aria-checked={active}
            disabled={disabled}
            onPress={onPress}
            {...touchTarget(28, 6)}
            style={{
                minHeight: 28,
                justifyContent: 'center',
                paddingHorizontal: 10,
                borderRadius: uiRadius.pill,
                borderWidth: 1,
                borderColor: active ? colors.brandInk : colors.border,
                backgroundColor: active ? colors.brandSoft : 'transparent',
            }}
        >
            <Text numberOfLines={1} style={{ ...uiFont.caption, color: active ? colors.brandInk : theme.colors.textSecondary, ...Typography.default('semiBold') }}>{label}</Text>
        </Pressable>
    );
}

export function InChatAutopilotStrip({ initialGoal, busy, errorKey, onStart, onClose }: {
    initialGoal: string;
    busy: boolean;
    errorKey: MissionErrorKey | null;
    onStart: (launch: InChatLaunch) => void;
    onClose: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [goal, setGoal] = React.useState(initialGoal);
    const [autonomyLevel, setAutonomy] = React.useState<InChatAutonomy>('balanced');
    const [budget, setBudget] = React.useState<InChatBudget>('standard');
    const inputRef = React.useRef<TextInput>(null);
    React.useEffect(() => {
        // A focused textarea starts with its caret before the prefilled goal.
        const field = Platform.OS === 'web' ? inputRef.current as unknown as HTMLTextAreaElement | null : null;
        field?.setSelectionRange?.(initialGoal.length, initialGoal.length);
    }, [initialGoal]);
    const ready = goal.trim().length > 0 && !busy;
    const start = () => { if (ready) onStart({ goal, autonomyLevel, budget }); };
    const budgetLabel = (preset: InChatBudget) => t('lmc.missions.budgetSummary', {
        count: IN_CHAT_BUDGETS[preset].maxTurns,
        duration: preset === 'overnight' ? t('lmc.missions.durationOvernight') : budgetDuration(IN_CHAT_BUDGETS[preset].maxActiveWallMinutes),
    });
    return (
        <View testID="inchat-autopilot-strip" style={cardStyle(theme, colors.brandInk)}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
                <Ionicons name="rocket-outline" size={17} color={colors.brandInk} style={{ marginTop: 6 }} />
                <TextInput
                    ref={inputRef}
                    testID="inchat-autopilot-goal"
                    accessibilityLabel={t('lmc.missions.fieldGoal')}
                    placeholder={t('lmc.missions.inChatGoalPlaceholder')}
                    placeholderTextColor={colors.tertiary}
                    value={goal}
                    onChangeText={setGoal}
                    editable={!busy}
                    maxLength={MAX_GOAL_LENGTH}
                    autoFocus
                    // One line until the text needs more. Enter starts, Shift+Enter breaks the line.
                    multiline
                    numberOfLines={Math.min(4, goal.split('\n').length)}
                    blurOnSubmit
                    onSubmitEditing={start}
                    style={{
                        flex: 1,
                        minWidth: 0,
                        paddingVertical: 4,
                        paddingHorizontal: 0,
                        fontSize: uiFont.body.fontSize,
                        lineHeight: 20,
                        color: theme.colors.text,
                        ...Typography.default(),
                        ...(Platform.OS === 'web' ? ({ outlineStyle: 'none', resize: 'none' } as object) : {}),
                    }}
                />
                <Pressable
                    testID="inchat-autopilot-close"
                    accessibilityRole="button"
                    accessibilityLabel={t('common.cancel')}
                    disabled={busy}
                    onPress={onClose}
                    {...touchTarget(28)}
                    style={({ pressed }) => ({ width: 28, height: 28, alignItems: 'center', justifyContent: 'center', borderRadius: uiRadius.control, opacity: pressed || busy ? 0.5 : 1 })}
                >
                    <Ionicons name="close" size={17} color={theme.colors.textSecondary} />
                </Pressable>
            </View>
            {errorKey ? <MissionNotice testID="inchat-autopilot-error" tone="danger" icon="alert-circle-outline">{t(errorKey)}</MissionNotice> : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 16, rowGap: 6 }}>
                <View accessibilityRole="radiogroup" accessibilityLabel={t('lmc.missions.fieldAutonomy')} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, flexShrink: 1, maxWidth: '100%' }}>
                    {(['conservative', 'balanced'] as const).map((level) => (
                        <PresetChip key={level} testID={`inchat-autonomy-${level}`} label={t(MISSION_AUTONOMY_KEYS[level])} active={autonomyLevel === level} disabled={busy} onPress={() => setAutonomy(level)} />
                    ))}
                </View>
                <View accessibilityRole="radiogroup" accessibilityLabel={t('lmc.missions.editBudget')} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, flexShrink: 1, maxWidth: '100%' }}>
                    {(['short', 'standard', 'overnight'] as const).map((preset) => (
                        <PresetChip key={preset} testID={`inchat-budget-${preset}`} label={budgetLabel(preset)} active={budget === preset} disabled={busy} onPress={() => setBudget(preset)} />
                    ))}
                </View>
                <View style={{ flexGrow: 1, alignItems: 'flex-end' }}>
                    <MissionButton testID="inchat-autopilot-start" kind="primary" icon="play" label={t('lmc.missions.startAutopilot')} disabled={!ready} busy={busy} onPress={start} />
                </View>
            </View>
        </View>
    );
}

/** One action at a time on one mission, with its error kept beside the buttons. */
function useMissionAction(mission: AutopilotMission) {
    const [busy, setBusy] = React.useState<string | null>(null);
    const [errorKey, setErrorKey] = React.useState<MissionErrorKey | null>(null);
    const mounted = React.useRef(true);
    React.useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);
    const run = async (name: string, action: () => Promise<AutopilotMission>) => {
        if (busy || !canControl()) return;
        setBusy(name);
        setErrorKey(null);
        try {
            applyMission(await action());
        } catch (error) {
            if (mounted.current) setErrorKey(missionErrorKey(error));
            // The record may have moved on (expired approval, another tab): show the current one.
            if (mission.sessionId) void refreshSessionMission(mission.sessionId);
        } finally {
            if (mounted.current) setBusy(null);
        }
    };
    const error = errorKey ? <MissionNotice testID="inchat-mission-error" tone="danger" icon="alert-circle-outline">{t(errorKey)}</MissionNotice> : null;
    return { busy, run, error };
}

const LONG_GOAL = 180;

/** A draft in this chat, usually proposed by the agent. It does nothing until a person starts it. */
export function MissionProposalCard({ mission }: { mission: AutopilotMission }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { height } = useWindowDimensions();
    const [expanded, setExpanded] = React.useState(false);
    const { busy, run, error } = useMissionAction(mission);
    const long = mission.goal.length > LONG_GOAL || mission.goal.split('\n').length > 3;
    const goal = (
        <Text selectable numberOfLines={long && !expanded ? 3 : undefined} style={{ ...uiFont.bodySm, color: theme.colors.textSecondary, ...Typography.default() }}>{mission.goal}</Text>
    );
    return (
        <View testID="inchat-mission-proposal" style={cardStyle(theme, colors.brandInk)}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                <Ionicons name="rocket-outline" size={16} color={colors.brandInk} />
                <MissionBadge tone="accent" label={t('lmc.missions.proposalBadge')} />
                <MissionBadge testID="mission-proposal-engine" tone="neutral" label={MISSION_ENGINE_LABELS[mission.engine]} />
                <MissionBadge tone="neutral" label={t(MISSION_AUTONOMY_KEYS[mission.autonomyLevel])} />
                <MissionBadge tone="neutral" label={t('lmc.missions.budgetSummary', { count: mission.budget.maxTurns, duration: budgetDuration(mission.budget.maxActiveWallMinutes) })} />
            </View>
            <Text selectable style={{ ...uiFont.body, color: theme.colors.text, ...Typography.default('semiBold') }}>{mission.title}</Text>
            {expanded ? <ScrollView style={{ maxHeight: Math.round(height * 0.3) }} nestedScrollEnabled>{goal}</ScrollView> : goal}
            {long ? (
                <Pressable
                    testID="inchat-proposal-expand"
                    accessibilityRole="button"
                    accessibilityLabel={t(expanded ? 'lmc.missions.goalCollapse' : 'lmc.missions.goalExpand')}
                    accessibilityState={{ expanded }}
                    onPress={() => setExpanded((value) => !value)}
                    {...touchTarget(24, 8)}
                    style={{ alignSelf: 'flex-start', borderRadius: uiRadius.control, minHeight: 24, justifyContent: 'center' }}
                >
                    <Text style={{ ...uiFont.caption, color: colors.brandInk, ...Typography.default('semiBold') }}>{t(expanded ? 'lmc.missions.goalCollapse' : 'lmc.missions.goalExpand')}</Text>
                </Pressable>
            ) : null}
            {error}
            {canControl() ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 }}>
                    <MissionButton testID="inchat-proposal-dismiss" label={t('lmc.missions.dismissProposal')} disabled={busy !== null} busy={busy === 'dismiss'} onPress={() => void run('dismiss', () => cancelMission(mission.id))} />
                    <MissionButton testID="inchat-proposal-start" kind="primary" icon="play" label={t('lmc.missions.startAutopilot')} disabled={busy !== null} busy={busy === 'start'} onPress={() => void run('start', () => startMission(mission.id))} />
                </View>
            ) : <MissionNotice>{t('lmc.missions.webOnlyNotice')}</MissionNotice>}
        </View>
    );
}

/** Why it waits and what can be done about it, for the goal bar of a mission under way. */
export function MissionInlineControls({ mission, onOpenDetails }: { mission: AutopilotMission; onOpenDetails: () => void }) {
    const { theme } = useUnistyles();
    const { busy, run, error } = useMissionAction(mission);
    const controls = missionControls(mission);
    const canPause = controls.canPause && mission.status !== 'awaiting_approval';
    const nextRunAt = mission.schedule.nextRunAt;
    const hint = [
        mission.pauseReason ? t(MISSION_PAUSE_REASON_KEYS[mission.pauseReason]) : null,
        mission.blockedReason ?? null,
        nextRunAt && nextRunAt > Date.now() && mission.status.startsWith('waiting_')
            ? t('lmc.missions.nextRun', { time: new Date(nextRunAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) })
            : null,
    ].filter(Boolean).join(' · ');
    const stop = async () => {
        const confirmed = await Modal.confirm(t('lmc.missions.cancelTitle'), t('lmc.missions.cancelBody'), {
            cancelText: t('lmc.missions.keep'),
            confirmText: t('lmc.missions.stopAutopilot'),
            destructive: true,
        });
        if (confirmed) await run('stop', () => cancelMission(mission.id));
    };
    return (
        <View testID="inchat-mission-controls" style={{ gap: 6, marginTop: 6 }}>
            {hint ? <Text testID="inchat-mission-hint" style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{hint}</Text> : null}
            {error}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                {canControl() && canPause ? (
                    <MissionButton testID="inchat-mission-pause" icon="pause" label={t('lmc.missions.pause')} disabled={busy !== null} busy={busy === 'pause'} onPress={() => void run('pause', () => pauseMission(mission.id, 'user_paused'))} />
                ) : null}
                {canControl() && controls.canResume && !controls.needsOutcomeAck ? (
                    <MissionButton testID="inchat-mission-resume" kind="primary" icon="play" label={t('lmc.missions.resume')} disabled={busy !== null} busy={busy === 'resume'} onPress={() => void run('resume', () => resumeMission(mission.id))} />
                ) : null}
                {canControl() && controls.canCancel ? (
                    <MissionButton testID="inchat-mission-stop" kind="danger" icon="stop" label={t('lmc.missions.stopAutopilot')} disabled={busy !== null} busy={busy === 'stop'} onPress={() => void stop()} />
                ) : null}
                <Pressable
                    testID="inchat-mission-details"
                    accessibilityRole="button"
                    accessibilityLabel={t('lmc.missions.activity')}
                    tooltip={t('lmc.missions.activity')}
                    onPress={onOpenDetails}
                    {...touchTarget(32, 6)}
                    style={({ pressed }) => ({ width: 32, height: 32, alignItems: 'center', justifyContent: 'center', borderRadius: uiRadius.control, opacity: pressed ? 0.6 : 1 })}
                >
                    <Ionicons name="list-outline" size={17} color={theme.colors.textSecondary} />
                </Pressable>
            </View>
            {canControl() ? null : <MissionNotice>{t('lmc.missions.webOnlyNotice')}</MissionNotice>}
        </View>
    );
}

function InlineRedGate({ mission }: { mission: AutopilotMission }) {
    const { height } = useWindowDimensions();
    const { busy, run, error } = useMissionAction(mission);
    const approval = pendingRedGate(mission);
    if (!approval) return null;
    return (
        <View testID="inchat-redgate" style={{ gap: 6, marginBottom: 8 }}>
            {error}
            {/* A long command scrolls in here, so the chat above stays readable. */}
            <ScrollView style={{ maxHeight: Math.round(Math.min(420, height * 0.5)), borderRadius: uiRadius.card }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
                <RedGateApprovalCard
                    key={approval.approvalId}
                    mission={mission}
                    approval={approval}
                    canDecide={canControl()}
                    busy={busy !== null}
                    now={Date.now()}
                    onDecide={(decision, note) => void run(decision, () => (decision === 'approve' ? approveMission : rejectMission)(mission.id, approval.approvalId, note))}
                />
            </ScrollView>
        </View>
    );
}

/** The last action may or may not have reached the remote. Only someone who has looked can say go on. */
function UnknownOutcomeStrip({ mission }: { mission: AutopilotMission }) {
    const { theme } = useUnistyles();
    const [acknowledged, setAcknowledged] = React.useState(false);
    const { busy, run, error } = useMissionAction(mission);
    const allowed = canSubmitResume(missionControls(mission), acknowledged);
    return (
        <View testID="inchat-unknown-outcome" style={cardStyle(theme, uiTones(theme).warning.border)}>
            <MissionNotice tone="warning" icon="warning-outline">{t('lmc.missions.unknownOutcomeWarning')}</MissionNotice>
            {error}
            {canControl() ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                    <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 200 }}>
                        <MissionCheckbox testID="inchat-unknown-ack" checked={acknowledged} label={t('lmc.missions.unknownOutcomeAck')} onToggle={() => setAcknowledged((value) => !value)} />
                    </View>
                    <MissionButton
                        testID="inchat-unknown-resume"
                        kind="primary"
                        icon="play"
                        label={t('lmc.missions.resume')}
                        disabled={!allowed || busy !== null}
                        busy={busy === 'resume'}
                        onPress={() => { if (allowed) void run('resume', () => resumeMission(mission.id, { acknowledgeUnknownOutcome: true })); }}
                    />
                </View>
            ) : <MissionNotice>{t('lmc.missions.webOnlyNotice')}</MissionNotice>}
        </View>
    );
}

/** Whatever in this chat's mission is waiting for a person; nothing while it runs by itself. */
export function InChatMissionPrompts({ mission }: { mission: AutopilotMission }) {
    if (mission.status === 'draft') return <MissionProposalCard key={mission.id} mission={mission} />;
    if (pendingRedGate(mission)) return <InlineRedGate key={mission.id} mission={mission} />;
    if (missionControls(mission).needsOutcomeAck) return <UnknownOutcomeStrip key={`${mission.id}-${mission.lastLeaseEpoch}`} mission={mission} />;
    return null;
}
