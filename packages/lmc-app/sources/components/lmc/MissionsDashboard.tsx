/**
 * The "autonomous missions" tab: draft, start, supervise and approve.
 * Starting, pausing, resuming, budgets and approvals are accepted by the server
 * from a signed-in web session only, so native builds show them read-only.
 */
import * as React from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import type { AutopilotMission, MissionMorningBrief } from 'lmc-wire';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import {
    approveMission,
    cancelMission,
    createMissionDraft,
    getMissionMorningBrief,
    pauseMission,
    rejectMission,
    resumeMission,
    startMission,
    updateMissionBudget,
} from '@/sync/apiMissions';
import { applyMission, refreshMissions, useMissions } from '@/sync/missionsStore';
import { useAllSessions, useLocalSettingMutable } from '@/sync/storage';
import { getSessionName } from '@/utils/sessionUtils';
import { lmcColors, uiFont, uiRadius, uiStableGutter, uiTones } from '@/components/ui/tokens';
import { t } from '@/text';
import {
    MISSION_AUTONOMY_KEYS,
    MISSION_ENGINE_LABELS,
    MISSION_PAUSE_REASON_KEYS,
    MISSION_STATUS_KEYS,
    budgetForm,
    canSubmitResume,
    emptyMissionDraft,
    hubTargetOf,
    selectEligibleHubSessions,
    formatTokenCount,
    isProcessIsolationOnly,
    missionControls,
    missionErrorKey,
    missionProgress,
    missionStatusTone,
    parseBudgetForm,
    pendingRedGate,
    sortMissions,
    toDraftBody,
    type MissionBudgetForm,
    type MissionDraftForm,
} from './missionsViewModel';
import { MissionBadge, MissionButton, MissionCheckbox, MissionField, MissionNotice, MissionSegmented } from './missionUi';
import { RedGateApprovalCard } from './RedGateApprovalCard';
import { SettingsSegmentedControl } from './settings/settingsPrimitives';

const TIMELINE_LIMIT = 20;

const formatTime = (at: number) => new Date(at).toLocaleString();

function BudgetFields({ form, onChange }: { form: MissionBudgetForm; onChange: (patch: Partial<MissionBudgetForm>) => void }) {
    const digits = (value: string) => value.replace(/[^\d]/g, '');
    const fields = [
        ['maxTurns', t('lmc.missions.budgetTurns')],
        ['maxTotalTokens', t('lmc.missions.budgetTokens')],
        ['maxActiveWallMinutes', t('lmc.missions.budgetMinutes')],
    ] as const;
    return (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {fields.map(([key, label]) => (
                <View key={key} style={{ flexGrow: 1, flexBasis: 130, minWidth: 0 }}>
                    <MissionField
                        testID={`mission-budget-${key}`}
                        label={label}
                        value={form[key]}
                        onChangeText={(value) => onChange({ [key]: digits(value) })}
                        keyboardType="number-pad"
                    />
                </View>
            ))}
        </View>
    );
}

function CreateMissionForm({ onDone, onError }: { onDone: () => void; onError: (error: unknown) => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    // A new mission mounts on a hub chat unless the person asks for its own worktree.
    const [form, setForm] = React.useState<MissionDraftForm>(() => ({ ...emptyMissionDraft(), workspaceMode: 'current_session' }));
    const [saving, setSaving] = React.useState(false);
    const [pickedId, setPickedId] = React.useState<string | null>(null);
    const update = (patch: Partial<MissionDraftForm>) => setForm((current) => ({ ...current, ...patch }));
    const sessions = useAllSessions();
    const { missions } = useMissions();
    const choices = React.useMemo(() => selectEligibleHubSessions(sessions, missions), [sessions, missions]);
    const free = choices.filter((choice) => !choice.busy);
    // The pick holds while that chat stays free; otherwise the first free one is taken.
    const picked = free.find((choice) => choice.session.id === pickedId) ?? free[0] ?? null;
    const mounted = form.workspaceMode === 'current_session';
    const body = toDraftBody(mounted ? { ...form, hub: picked ? hubTargetOf(picked) : null } : form);
    const caption = { ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') };

    const submit = async () => {
        if (!body) return;
        setSaving(true);
        try {
            applyMission(await createMissionDraft(body));
            onDone();
        } catch (error) {
            onError(error);
        } finally {
            setSaving(false);
        }
    };

    return (
        <View testID="mission-create-form" style={{ gap: 10, padding: 14, borderRadius: 14, borderWidth: 1, borderColor: colors.brand, backgroundColor: theme.colors.surfaceHigh }}>
            <View style={{ flexDirection: 'row' }}>
                <SettingsSegmentedControl
                    testID="mission-mode"
                    testIDPrefix="mission-mode"
                    role="tab"
                    scrollable
                    value={form.workspaceMode}
                    onChange={(workspaceMode) => update({ workspaceMode })}
                    options={[
                        { value: 'current_session', label: t('lmc.missions.modeHub'), icon: 'chatbubbles-outline' },
                        { value: 'isolated_worktree', label: t('lmc.missions.modeIsolated'), icon: 'git-branch-outline' },
                    ]}
                />
            </View>
            {mounted ? (
                <View testID="mission-hub-picker" style={{ gap: 6 }}>
                    <Text style={caption}>{t('lmc.missions.hubPickerLabel')}</Text>
                    {free.length === 0 ? (
                        <View style={{ gap: 8, alignItems: 'flex-start' }}>
                            <MissionNotice testID="mission-hub-none" icon="chatbubbles-outline">{t('lmc.missions.hubNone')}</MissionNotice>
                            <MissionButton testID="mission-hub-use-isolated" icon="git-branch-outline" label={t('lmc.missions.hubUseIsolated')} onPress={() => update({ workspaceMode: 'isolated_worktree' })} />
                        </View>
                    ) : null}
                    {choices.length > 0 ? (
                        <ScrollView style={{ maxHeight: 216 }} contentContainerStyle={{ gap: 6 }} nestedScrollEnabled>
                            {choices.map(({ session, engine, busy }) => {
                                const selected = picked?.session.id === session.id;
                                const name = getSessionName(session);
                                return (
                                    <Pressable
                                        key={session.id}
                                        testID={`mission-hub-option-${session.id}`}
                                        accessibilityRole="radio"
                                        accessibilityLabel={[name, MISSION_ENGINE_LABELS[engine], busy ? t('lmc.missions.hubBusy') : ''].filter(Boolean).join(', ')}
                                        accessibilityState={{ checked: selected, disabled: busy }}
                                        disabled={busy}
                                        onPress={() => setPickedId(session.id)}
                                        style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10, borderWidth: 1, borderColor: selected ? colors.brand : colors.border, backgroundColor: selected ? colors.rowSelected : 'transparent', opacity: busy ? 0.55 : 1 }}
                                    >
                                        <View accessibilityLabel={session.active ? t('lmc.missions.hubOnline') : undefined} style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: session.active ? uiTones(theme).success.fg : theme.colors.divider, flexShrink: 0 }} />
                                        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                                            <Text numberOfLines={1} style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{name}</Text>
                                            {session.metadata?.path ? <Text numberOfLines={1} ellipsizeMode="head" style={{ ...uiFont.micro, color: theme.colors.textSecondary, ...Typography.default() }}>{session.metadata.path}</Text> : null}
                                        </View>
                                        {busy ? <MissionBadge tone="warning" label={t('lmc.missions.hubBusy')} /> : null}
                                        <MissionBadge tone="neutral" label={MISSION_ENGINE_LABELS[engine]} />
                                    </Pressable>
                                );
                            })}
                        </ScrollView>
                    ) : null}
                    {picked ? (
                        <View testID="mission-hub-target" style={{ flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', maxWidth: '100%', paddingHorizontal: 10, minHeight: 28, borderRadius: uiRadius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.subtle }}>
                            <Ionicons name="link-outline" size={13} color={theme.colors.textSecondary} />
                            <Text numberOfLines={1} style={{ ...uiFont.caption, color: theme.colors.text, flexShrink: 1, ...Typography.default() }}>
                                {[t('lmc.missions.hubTargetLabel'), getSessionName(picked.session), MISSION_ENGINE_LABELS[picked.engine]].join(' · ')}
                            </Text>
                        </View>
                    ) : null}
                </View>
            ) : null}
            <MissionField testID="mission-title-input" label={t('lmc.missions.fieldTitle')} value={form.title} maxLength={160} onChangeText={(title) => update({ title })} />
            <MissionField testID="mission-goal-input" label={t('lmc.missions.fieldGoal')} value={form.goal} maxLength={4000} multiline onChangeText={(goal) => update({ goal })} style={{ minHeight: 88 }} />
            {mounted ? null : <Text style={caption}>{t('lmc.missions.fieldEngine')}</Text>}
            {mounted ? null : <MissionSegmented
                testID="mission-engine"
                value={form.engine}
                onChange={(engine) => update({ engine })}
                options={(['codex', 'claude', 'agy'] as const).map((value) => ({ value, label: MISSION_ENGINE_LABELS[value] }))}
            />}
            <Text style={caption}>{t('lmc.missions.fieldAutonomy')}</Text>
            <MissionSegmented
                testID="mission-autonomy"
                value={form.autonomyLevel}
                onChange={(autonomyLevel) => update({ autonomyLevel })}
                options={(['conservative', 'balanced', 'high_autonomy'] as const).map((value) => ({
                    value,
                    label: t(MISSION_AUTONOMY_KEYS[value]),
                    // A draft starts in Tier B until a Linux host attests otherwise, and the server refuses this level there.
                    disabled: value === 'high_autonomy',
                }))}
            />
            <MissionNotice icon="shield-outline" testID="mission-tier-b-draft">{t('lmc.missions.tierBNotice')}</MissionNotice>
            {mounted ? null : <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <View style={{ flexGrow: 2, flexBasis: 220, minWidth: 0 }}>
                    <MissionField label={t('lmc.missions.fieldRepo')} value={form.repoPath} maxLength={512} autoCapitalize="none" autoCorrect={false} onChangeText={(repoPath) => update({ repoPath })} />
                </View>
                <View style={{ flexGrow: 1, flexBasis: 140, minWidth: 0 }}>
                    <MissionField label={t('lmc.missions.fieldBranch')} value={form.branch} maxLength={128} autoCapitalize="none" autoCorrect={false} onChangeText={(branch) => update({ branch })} />
                </View>
            </View>}
            <BudgetFields form={form} onChange={update} />
            <MissionCheckbox testID="mission-cross-review" checked={form.requireCrossModelReview} label={t('lmc.missions.requireCrossReview')} onToggle={() => update({ requireCrossModelReview: !form.requireCrossModelReview })} />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 }}>
                <MissionButton kind="cancel" label={t('common.cancel')} onPress={onDone} />
                <MissionButton testID="mission-create-submit" kind="primary" label={t('lmc.missions.createDraft')} disabled={!body} busy={saving} onPress={() => void submit()} />
            </View>
        </View>
    );
}

function Timeline({ mission }: { mission: AutopilotMission }) {
    const { theme } = useUnistyles();
    const meta = { ...uiFont.micro, color: theme.colors.textSecondary, ...Typography.default() };
    const body = { ...uiFont.caption, color: theme.colors.text, ...Typography.default() };
    const heading = { ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') };
    const rail = { gap: 2, paddingLeft: 10, borderLeftWidth: 2, borderLeftColor: theme.colors.divider } as const;
    return (
        <View testID={`mission-timeline-${mission.id}`} style={{ gap: 12 }}>
            {mission.handoffSnapshots.length > 0 ? (
                <View testID="mission-handoffs" style={{ gap: 8 }}>
                    <Text style={heading}>{t('lmc.missions.handoffTitle')}</Text>
                    {[...mission.handoffSnapshots].reverse().map((snapshot) => (
                        <View key={snapshot.id} style={rail}>
                            <Text style={meta}>
                                {formatTime(snapshot.at)}
                                {snapshot.contextPct !== undefined ? ` · ${t('lmc.missions.handoffContext', { pct: Math.round(snapshot.contextPct) })}` : ''}
                            </Text>
                            <Text selectable style={body}>{snapshot.summary}</Text>
                            {snapshot.completedItems.length > 0 ? <Text style={meta}>{t('lmc.missions.handoffDone')}</Text> : null}
                            {snapshot.completedItems.map((item, index) => <Text key={`done-${index}`} style={body}>✓ {item}</Text>)}
                            {snapshot.remainingItems.length > 0 ? <Text style={meta}>{t('lmc.missions.handoffRemaining')}</Text> : null}
                            {snapshot.remainingItems.map((item, index) => <Text key={`left-${index}`} style={body}>○ {item}</Text>)}
                            {snapshot.modifiedFiles.length > 0 ? <Text style={meta}>{t('lmc.missions.handoffFiles', { count: snapshot.modifiedFiles.length })}</Text> : null}
                        </View>
                    ))}
                </View>
            ) : null}
            <View style={{ gap: 8 }}>
                <Text style={heading}>{t('lmc.missions.journalTitle')}</Text>
                {mission.journal.length === 0 ? <Text style={meta}>{t('lmc.missions.journalEmpty')}</Text> : null}
                {mission.journal.slice(-TIMELINE_LIMIT).reverse().map((entry, index) => (
                    <View key={`${entry.at}-${index}`} style={rail}>
                        <Text style={meta}>{formatTime(entry.at)} · {entry.kind}</Text>
                        <Text selectable style={body}>{entry.summary}</Text>
                    </View>
                ))}
            </View>
        </View>
    );
}

function MissionCard({ mission, expanded, onToggle, onOpenSession, onError, canControl }: {
    mission: AutopilotMission;
    expanded: boolean;
    onToggle: () => void;
    onOpenSession: (sessionId: string) => void;
    onError: (error: unknown) => void;
    canControl: boolean;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [busy, setBusy] = React.useState<string | null>(null);
    const [budget, setBudget] = React.useState<MissionBudgetForm | null>(null);
    const [acknowledged, setAcknowledged] = React.useState(false);
    const controls = missionControls(mission);
    const approval = pendingRedGate(mission);
    const progress = missionProgress(mission.budget);
    const budgetPatch = budget ? parseBudgetForm(budget) : null;
    const secondary = { ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() };
    const sessions = useAllSessions();
    const hub = mission.sessionId ? sessions.find((session) => session.id === mission.sessionId) ?? null : null;
    const showHub = Boolean(mission.sessionId) && (mission.workspaceMode === 'current_session' || hub !== null);

    const run = async (name: string, action: () => Promise<AutopilotMission>, after?: () => void) => {
        setBusy(name);
        try {
            applyMission(await action());
            after?.();
        } catch (error) {
            onError(error);
            // The record may have moved on (expired approval, other tab): show the current one.
            void refreshMissions();
        } finally {
            setBusy(null);
        }
    };

    const confirmCancel = async () => {
        const confirmed = await Modal.confirm(t('lmc.missions.cancelTitle'), t('lmc.missions.cancelBody'), {
            cancelText: t('lmc.missions.keep'),
            confirmText: t('lmc.missions.cancelMission'),
            destructive: true,
        });
        if (confirmed) await run('cancel', () => cancelMission(mission.id));
    };

    return (
        <View testID={`mission-card-${mission.id}`} style={{ gap: 10, padding: 14, borderRadius: 14, borderWidth: 1, borderColor: approval ? uiTones(theme).warning.border : colors.border, backgroundColor: theme.colors.surfaceHigh }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                <Text style={{ flexGrow: 1, flexShrink: 1, flexBasis: 180, ...uiFont.body, color: theme.colors.text, ...Typography.default('semiBold') }}>{mission.title}</Text>
                <MissionBadge testID="mission-workspace-mode" tone="neutral" label={t(mission.workspaceMode === 'current_session' ? 'lmc.missions.modeCurrentChat' : 'lmc.missions.modeWorktree')} />
                <MissionBadge tone={missionStatusTone(mission.status)} label={t(MISSION_STATUS_KEYS[mission.status])} />
            </View>
            {showHub ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                    <Pressable
                        testID={`mission-hub-chip-${mission.id}`}
                        accessibilityRole="button"
                        accessibilityLabel={t('lmc.missions.mountedHub', { title: hub ? getSessionName(hub) : t('lmc.missions.modeCurrentChat') })}
                        onPress={() => onOpenSession(mission.sessionId!)}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%', flexShrink: 1, minHeight: 28, paddingHorizontal: 10, borderRadius: uiRadius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.subtle }}
                    >
                        <Ionicons name="chatbubbles-outline" size={13} color={colors.brandInk} />
                        <Text numberOfLines={1} style={{ ...uiFont.caption, color: theme.colors.text, flexShrink: 1, ...Typography.default('semiBold') }}>
                            {t('lmc.missions.mountedHub', { title: hub ? getSessionName(hub) : t('lmc.missions.modeCurrentChat') })}
                        </Text>
                        {hub?.active ? <View testID={`mission-hub-live-${mission.id}`} accessibilityLabel={t('lmc.missions.hubOnline')} style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: uiTones(theme).success.fg }} /> : null}
                    </Pressable>
                    <MissionBadge testID={`mission-engine-${mission.id}`} tone="accent" label={MISSION_ENGINE_LABELS[mission.engine]} />
                </View>
            ) : null}
            <Text numberOfLines={expanded ? undefined : 2} style={secondary}>{mission.goal}</Text>
            <Text style={secondary}>
                {MISSION_ENGINE_LABELS[mission.engine]} · {t(MISSION_AUTONOMY_KEYS[mission.autonomyLevel])} · {t('lmc.missions.turnsValue', { value: progress.turns })} · {t('lmc.missions.tokensValue', { value: progress.tokens })}
            </Text>
            <View style={{ height: 4, borderRadius: uiRadius.pill, overflow: 'hidden', backgroundColor: colors.subtle }}>
                <View style={{ height: 4, width: `${Math.round(Math.max(progress.turnRatio, progress.tokenRatio) * 100)}%`, backgroundColor: colors.brandInk }} />
            </View>
            {mission.pauseReason ? <Text style={secondary}>{t(MISSION_PAUSE_REASON_KEYS[mission.pauseReason])}</Text> : null}
            {mission.blockedReason ? <MissionNotice tone="danger" icon="alert-circle-outline">{mission.blockedReason}</MissionNotice> : null}
            {isProcessIsolationOnly(mission) ? (
                <MissionNotice testID={`mission-tier-b-${mission.id}`} icon="shield-outline">{t('lmc.missions.tierBNotice')}</MissionNotice>
            ) : null}
            {mission.modifiedTestFiles.length > 0 && !approval ? (
                <MissionBadge
                    tone="warning"
                    label={mission.requireCrossModelReview
                        ? t('lmc.missions.testFilesReview', { count: mission.modifiedTestFiles.length })
                        : t('lmc.missions.testFilesChanged', { count: mission.modifiedTestFiles.length })}
                />
            ) : null}

            {approval ? (
                <RedGateApprovalCard
                    key={approval.approvalId}
                    mission={mission}
                    approval={approval}
                    canDecide={canControl}
                    busy={busy !== null}
                    now={Date.now()}
                    onDecide={(decision, note) => void run(decision, () => (decision === 'approve' ? approveMission : rejectMission)(mission.id, approval.approvalId, note))}
                />
            ) : null}

            {canControl && controls.needsOutcomeAck ? (
                <View style={{ gap: 6 }}>
                    <MissionNotice tone="warning" icon="warning-outline">{t('lmc.missions.unknownOutcomeWarning')}</MissionNotice>
                    <MissionCheckbox testID={`mission-ack-${mission.id}`} checked={acknowledged} label={t('lmc.missions.unknownOutcomeAck')} onToggle={() => setAcknowledged((value) => !value)} />
                </View>
            ) : null}

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                {canControl && controls.canStart ? (
                    <MissionButton testID={`mission-start-${mission.id}`} kind="primary" icon="play" label={t('lmc.missions.start')} busy={busy === 'start'} disabled={busy !== null} onPress={() => void run('start', () => startMission(mission.id))} />
                ) : null}
                {canControl && controls.canResume ? (
                    <MissionButton
                        testID={`mission-resume-${mission.id}`}
                        kind="primary"
                        icon="play"
                        label={t('lmc.missions.resume')}
                        busy={busy === 'resume'}
                        disabled={busy !== null || !canSubmitResume(controls, acknowledged)}
                        onPress={() => void run('resume', () => resumeMission(mission.id, controls.needsOutcomeAck ? { acknowledgeUnknownOutcome: true } : {}), () => setAcknowledged(false))}
                    />
                ) : null}
                {canControl && controls.canPause ? (
                    <MissionButton testID={`mission-pause-${mission.id}`} icon="pause" label={t('lmc.missions.pause')} busy={busy === 'pause'} disabled={busy !== null} onPress={() => void run('pause', () => pauseMission(mission.id, 'user_paused'))} />
                ) : null}
                {canControl && controls.canTakeover ? (
                    <MissionButton
                        testID={`mission-takeover-${mission.id}`}
                        icon="person-outline"
                        label={t('lmc.missions.takeover')}
                        busy={busy === 'takeover'}
                        disabled={busy !== null}
                        onPress={() => void run('takeover', () => pauseMission(mission.id, 'user_takeover'), () => onOpenSession(mission.sessionId!))}
                    />
                ) : null}
                {mission.sessionId ? (
                    <MissionButton testID="mission-open-session" icon="chatbubble-outline" label={t('lmc.missions.openSession')} onPress={() => onOpenSession(mission.sessionId!)} />
                ) : null}
                {canControl && controls.canEditBudget ? (
                    <MissionButton testID={`mission-budget-${mission.id}`} icon="speedometer-outline" label={t('lmc.missions.editBudget')} onPress={() => setBudget((current) => (current ? null : budgetForm(mission.budget)))} />
                ) : null}
                <MissionButton
                    testID={`mission-activity-${mission.id}`}
                    icon={expanded ? 'chevron-up' : 'chevron-down'}
                    label={t('lmc.missions.activity')}
                    onPress={onToggle}
                />
                {canControl && controls.canCancel ? (
                    <MissionButton testID={`mission-cancel-${mission.id}`} kind="danger" icon="trash-outline" label={t('lmc.missions.cancelMission')} busy={busy === 'cancel'} disabled={busy !== null} onPress={() => void confirmCancel()} />
                ) : null}
            </View>

            {budget && controls.canEditBudget ? (
                <View style={{ gap: 8 }}>
                    <BudgetFields form={budget} onChange={(patch) => setBudget((current) => (current ? { ...current, ...patch } : current))} />
                    <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
                        <MissionButton
                            testID={`mission-budget-save-${mission.id}`}
                            kind="primary"
                            label={t('common.save')}
                            busy={busy === 'budget'}
                            disabled={busy !== null || !budgetPatch}
                            onPress={() => void run('budget', () => updateMissionBudget(mission.id, budgetPatch!), () => setBudget(null))}
                        />
                    </View>
                </View>
            ) : null}

            {expanded ? <Timeline mission={mission} /> : null}
        </View>
    );
}

function MorningBriefSection() {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [enabled, setEnabled] = useLocalSettingMutable('missionMorningBriefEnabled');
    const [open, setOpen] = React.useState(true);
    const [brief, setBrief] = React.useState<MissionMorningBrief | null>(null);
    const secondary = { ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() };

    React.useEffect(() => {
        if (!enabled) {
            setBrief(null);
            return;
        }
        let cancelled = false;
        const load = () => void getMissionMorningBrief().then((next) => { if (!cancelled) setBrief(next); }).catch(() => {});
        load();
        const timer = setInterval(load, 30_000);
        return () => {
            cancelled = true;
            clearInterval(timer);
        };
    }, [enabled]);

    return (
        <View testID="mission-morning-brief" style={{ gap: 8, padding: 12, borderRadius: uiRadius.card, borderWidth: 1, borderColor: colors.border }}>
            <MissionCheckbox testID="mission-morning-brief-toggle" checked={enabled} label={t('lmc.missions.briefToggle')} onToggle={() => setEnabled(!enabled)} />
            {enabled ? (
                <>
                    <Pressable
                        testID="mission-morning-brief-header"
                        accessibilityRole="button"
                        accessibilityLabel={t('lmc.missions.briefTitle')}
                        accessibilityState={{ expanded: open }}
                        onPress={() => setOpen((value) => !value)}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 32, borderRadius: uiRadius.control }}
                    >
                        <Ionicons name={open ? 'chevron-down' : 'chevron-forward'} size={15} color={theme.colors.textSecondary} />
                        <Text style={{ flex: 1, ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{t('lmc.missions.briefTitle')}</Text>
                    </Pressable>
                    {open && !brief ? <Text style={secondary}>{t('lmc.missions.loading')}</Text> : null}
                    {open && brief ? (
                        <View style={{ gap: 6 }}>
                            <Text style={secondary}>
                                {t('lmc.missions.briefSummary', { total: brief.summary.total, count: brief.summary.completed, active: brief.summary.awaitingApproval })}
                                {' · '}
                                {t('lmc.missions.turnsValue', { value: String(brief.summary.totalTurns) })}
                                {' · '}
                                {t('lmc.missions.tokensValue', { value: formatTokenCount(brief.summary.totalTokens) })}
                            </Text>
                            {brief.items.map((item) => (
                                <View key={item.missionId} style={{ gap: 2, paddingTop: 6, borderTopWidth: 1, borderTopColor: theme.colors.divider }}>
                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                                        <Text style={{ flexShrink: 1, ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{item.title}</Text>
                                        <MissionBadge tone={missionStatusTone(item.status)} label={t(MISSION_STATUS_KEYS[item.status])} />
                                    </View>
                                    {item.lastOutput ? <Text numberOfLines={3} style={secondary}>{item.lastOutput}</Text> : null}
                                </View>
                            ))}
                        </View>
                    ) : null}
                </>
            ) : null}
        </View>
    );
}

export function MissionsDashboard({ focusMissionId, onOpenSession }: {
    focusMissionId?: string;
    onOpenSession: (sessionId: string) => void;
}) {
    const { theme } = useUnistyles();
    const { missions, loaded, failed } = useMissions();
    const [creating, setCreating] = React.useState(false);
    const [expandedId, setExpandedId] = React.useState<string | null>(focusMissionId ?? null);
    const [errorKey, setErrorKey] = React.useState<ReturnType<typeof missionErrorKey> | null>(null);
    const canControl = Platform.OS === 'web';
    const ordered = React.useMemo(() => {
        const sorted = sortMissions(missions);
        // The mission the person tapped through for stays on top.
        return focusMissionId ? sorted.sort((a, b) => Number(b.id === focusMissionId) - Number(a.id === focusMissionId)) : sorted;
    }, [missions, focusMissionId]);
    const onError = React.useCallback((error: unknown) => setErrorKey(missionErrorKey(error)), []);

    React.useEffect(() => {
        if (!errorKey) return;
        const timer = setTimeout(() => setErrorKey(null), 6000);
        return () => clearTimeout(timer);
    }, [errorKey]);

    const hint = { ...uiFont.bodySm, color: theme.colors.textSecondary, textAlign: 'center' as const, paddingVertical: 18, ...Typography.default() };

    return (
        <View testID="missions-dashboard" style={{ flex: 1, minHeight: 0 }}>
            {errorKey ? (
                <View style={{ paddingHorizontal: 16, paddingTop: 10 }}>
                    <MissionNotice testID="mission-error" tone="danger" icon="alert-circle-outline">{t(errorKey)}</MissionNotice>
                </View>
            ) : null}
            <ScrollView style={[{ flex: 1 }, Platform.OS === 'web' && uiStableGutter]} contentContainerStyle={{ padding: 16, gap: 14 }} keyboardShouldPersistTaps="handled">
                {canControl
                    ? <MissionNotice testID="mission-inchat-hint" icon="rocket-outline">{t('lmc.missions.inChatHint')}</MissionNotice>
                    : <MissionNotice>{t('lmc.missions.webOnlyNotice')}</MissionNotice>}
                {creating ? (
                    <CreateMissionForm onDone={() => setCreating(false)} onError={onError} />
                ) : (
                    <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
                        <MissionButton testID="mission-new" kind="primary" icon="add" label={t('lmc.missions.newMission')} onPress={() => setCreating(true)} />
                    </View>
                )}
                <MorningBriefSection />
                {!loaded ? <Text style={hint}>{failed ? t('lmc.missions.retrying') : t('lmc.missions.loading')}</Text> : null}
                {loaded && ordered.length === 0 && !creating ? <Text style={hint}>{t('lmc.missions.empty')}</Text> : null}
                {ordered.map((mission) => (
                    <MissionCard
                        key={mission.id}
                        mission={mission}
                        expanded={expandedId === mission.id}
                        onToggle={() => setExpandedId((current) => (current === mission.id ? null : mission.id))}
                        onOpenSession={onOpenSession}
                        onError={onError}
                        canControl={canControl}
                    />
                ))}
            </ScrollView>
        </View>
    );
}
