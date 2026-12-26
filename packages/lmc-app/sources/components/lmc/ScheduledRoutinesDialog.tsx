import * as React from 'react';
import { Platform, ScrollView, TextInput, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { storage, useAllSessions, useSetting } from '@/sync/storage';
import { sync } from '@/sync/sync';
import {
    adminDeleteRoutine,
    adminToggleRoutine,
    fetchAdminRoutinesSummary,
    mutateRoutinesInServerKv,
    readRoutinesFromServerKv,
    writeRoutinesToServerKv,
    type AdminRoutinesSummary,
} from '@/sync/scheduledRoutinesKv';
import { useAdminSharingOverview } from '@/sync/adminSharingOverview';
import { useLiaisonPendingCount } from '@/sync/apiLiaison';
import { useSpecialistsPendingCount } from '@/sync/apiSpecialists';
import { formatMemberUsernameWithNote } from '@/utils/lmc/memberDisplayName';
import type { ScheduledRoutine } from '@/sync/settings';
import { getSessionName } from '@/utils/sessionUtils';
import { useNavigateToSession } from '@/hooks/useNavigateToSession';
import { UtilityDialog } from './UtilityDialog';
import { LiaisonHubPane } from './LiaisonHubPane';
import { SpecialistsHubPane } from './specialists/SpecialistsHubPane';
import { MissionsDashboard } from './MissionsDashboard';
import { MissionSegmented } from './missionUi';
import { DigitalCrewOverviewPane } from './DigitalCrewOverviewPane';
import { CrewTagPill, CrewTagRow, CyberEmployeeTagPicker, isZh } from './CyberEmployeeTagPicker';
import { CREW_PRESETS, EMPTY_PERSONA, applyCrewPreset, personaOf, personaPatch, type CrewFilter, type CrewPersona, type CrewPresetId } from './digitalCrew';
import { updateMissionPersona } from '@/sync/apiMissions';
import { automationHubTitle, countOpenReviews, resolveAutomationHubTab, reviewsTabLabel, type AutomationHubTab } from './automationHub';
import { ReviewQueueContent } from './ReviewQueueDialog';
import { useReviewQueueStore } from '@/sync/reviewQueueKv';
import { countPendingApprovals } from './missionsViewModel';
import { applyMission, useMissions } from '@/sync/missionsStore';
import { uiDialog, uiStableGutter } from '@/components/ui/tokens';
import { lmcColors } from './lmcColors';
import {
    buildAgentSchedulePrompt,
    computeRoutineBucket,
    detectSessionSchedules,
    formatNextRunLabel,
    formatRoutineScheduleSummary,
    formatTimeOfDay,
    isValidTimeZone,
    parseCronExpression,
    parseTimeOfDay,
} from '@/utils/lmc/scheduledRoutines';

type DraftRoutine = {
    id: string | null;
    title: string;
    sessionId: string;
    kind: 'interval' | 'daily' | 'weekdays' | 'cron';
    intervalMinutes: string;
    hour: string;
    minute: string;
    cronExpression: string;
    timezone: string;
    maxRuns: string;
    executionMode: 'isolated_worker' | 'direct';
    reportToHub: 'always' | 'on_change_or_error' | 'never';
    prompt: string;
    persona: CrewPersona;
};

function makeEmptyDraft(defaultSessionId: string, supportsIsolatedWorker = true): DraftRoutine {
    return {
        id: null,
        title: '',
        sessionId: defaultSessionId,
        kind: 'daily',
        intervalMinutes: '60',
        hour: '9',
        minute: '0',
        cronExpression: '0 9 * * 1-5',
        timezone: '',
        maxRuns: '',
        executionMode: supportsIsolatedWorker ? 'isolated_worker' : 'direct',
        reportToHub: 'always',
        prompt: '',
        persona: EMPTY_PERSONA,
    };
}

export type ScheduledRoutinesTab = AutomationHubTab;

export const ScheduledRoutinesDialog = React.memo(function ScheduledRoutinesDialog({
    onClose,
    initialTab = 'mine',
    focusMissionId,
    focusLiaisonRequestId,
    focusSpecialistRunId,
    crewFilter,
    recruit,
}: {
    onClose?: () => void;
    /** `auto` opens on whatever waits for a person. */
    initialTab?: ScheduledRoutinesTab | 'auto';
    focusMissionId?: string;
    focusLiaisonRequestId?: string;
    focusSpecialistRunId?: string;
    /** What the crew tab starts out showing. */
    crewFilter?: CrewFilter;
    /** Opens on the form for a new routine, with this role filled in. */
    recruit?: CrewPresetId;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const navigateToSession = useNavigateToSession();
    const routines = useSetting('scheduledRoutines');
    const lockedSessionIds = useSetting('lockedSessionIds');
    const allSessions = useAllSessions();
    const lockedSet = React.useMemo(() => new Set(lockedSessionIds), [lockedSessionIds]);

    const eligibleSessions = React.useMemo(() => (
        allSessions
            .filter((s) => !s.shared && !lockedSet.has(s.id))
            .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
            .slice(0, 30)
    ), [allSessions, lockedSet]);

    const sessionMap = React.useMemo(() => {
        const map = new Map(allSessions.map((s) => [s.id, s]));
        return map;
    }, [allSessions]);

    const detected = React.useMemo(() => {
        const state = storage.getState();
        return detectSessionSchedules(state.sessions, state.sessionMessages, lockedSet);
    }, [allSessions, lockedSet]);

    const [draft, setDraft] = React.useState<DraftRoutine | null>(null);
    const [missionTarget, setMissionTarget] = React.useState<{ id?: string; create?: boolean }>({ id: focusMissionId });
    const [specialistRunId, setSpecialistRunId] = React.useState(focusSpecialistRunId);
    const [notice, setNotice] = React.useState<string | null>(null);
    const adminOverview = useAdminSharingOverview(allSessions.length);
    const canViewTeam = adminOverview.isAdmin || adminOverview.isCoAdmin;
    const { missions } = useMissions(30_000);
    const pendingApprovals = countPendingApprovals(missions);
    const reviewItems = useReviewQueueStore((state) => state.items);
    const openReviews = countOpenReviews(reviewItems, lockedSessionIds);
    const canUseTeamLiaison = adminOverview.canUseTeamLiaison;
    const liaisonPending = useLiaisonPendingCount(canUseTeamLiaison);
    const specialistsPending = useSpecialistsPendingCount();
    const [selectedTab, setViewMode] = React.useState<ScheduledRoutinesTab>(() => (initialTab === 'auto'
        ? resolveAutomationHubTab({ pendingApprovals, openReviews, liaisonPending, specialistsPending })
        : initialTab));
    // A link can arrive before the account is known, or after an administrator switched liaison off.
    const viewMode = selectedTab === 'liaison' && !canUseTeamLiaison && adminOverview.loaded ? 'missions' : selectedTab;
    const tabStripRef = React.useRef<ScrollView>(null);
    React.useEffect(() => {
        const strip = tabStripRef.current as unknown as { getScrollableNode?: () => HTMLElement; scrollToEnd?: (options: object) => void } | null;
        if (Platform.OS === 'web') strip?.getScrollableNode?.()?.querySelector?.(`[data-testid="routines-scope-${viewMode}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        else if (viewMode === 'liaison' || viewMode === 'team') strip?.scrollToEnd?.({ animated: false });
    }, [viewMode, canUseTeamLiaison, canViewTeam]);
    const [teamSummary, setTeamSummary] = React.useState<AdminRoutinesSummary | null>(null);
    const [teamLoading, setTeamLoading] = React.useState(false);
    const now = Date.now();

    const loadTeamSummary = React.useCallback(async () => {
        if (!canViewTeam) return;
        setTeamLoading(true);
        try {
            const summary = await fetchAdminRoutinesSummary();
            if (summary) setTeamSummary(summary);
        } finally {
            setTeamLoading(false);
        }
    }, [canViewTeam]);

    React.useEffect(() => {
        if (canViewTeam && viewMode === 'team') {
            void loadTeamSummary();
        }
    }, [canViewTeam, viewMode, loadTeamSummary]);

    React.useEffect(() => {
        let cancelled = false;
        void readRoutinesFromServerKv().then((kvState) => {
            if (cancelled || !kvState) return;
            const current = storage.getState().settings.scheduledRoutines ?? [];
            if (!kvState.exists && current.length > 0) {
                void writeRoutinesToServerKv(current);
            } else if (kvState.exists && JSON.stringify(kvState.routines) !== JSON.stringify(current)) {
                sync.applySettings({ scheduledRoutines: kvState.routines });
            }
        }).catch(() => {});
        return () => { cancelled = true; };
    }, []);

    const showNotice = React.useCallback((text: string) => {
        setNotice(text);
        setTimeout(() => setNotice((curr) => (curr === text ? null : curr)), 2600);
    }, []);

    const openCreate = (presetId?: CrewPresetId) => {
        const currentViewing = storage.getState().currentViewingSessionId;
        const defaultId = (currentViewing && !lockedSet.has(currentViewing))
            ? currentViewing
            : (eligibleSessions[0]?.id ?? '');
        const defaultSession = sessionMap.get(defaultId);
        const supportsIsolated = !defaultSession?.metadata?.sharedDevice;
        const preset = CREW_PRESETS.find((item) => item.id === presetId);
        setDraft({ ...makeEmptyDraft(defaultId, supportsIsolated), ...(preset ? { persona: applyCrewPreset(EMPTY_PERSONA, preset, isZh()) } : {}) });
    };
    const recruited = React.useRef(false);
    React.useEffect(() => {
        if (!recruit || recruited.current) return;
        recruited.current = true;
        openCreate(recruit);
    });

    const openEdit = (routine: ScheduledRoutine) => {
        const { hour, minute } = parseTimeOfDay(routine.timeOfDay);
        const targetSession = sessionMap.get(routine.sessionId);
        const supportsIsolated = !targetSession?.metadata?.sharedDevice;
        setDraft({
            id: routine.id,
            title: routine.title,
            sessionId: routine.sessionId,
            kind: routine.scheduleKind,
            intervalMinutes: String(routine.intervalMinutes ?? 60),
            hour: String(hour),
            minute: String(minute),
            cronExpression: routine.cronExpression ?? '0 9 * * 1-5',
            timezone: routine.timezone ?? '',
            maxRuns: typeof routine.maxRuns === 'number' && routine.maxRuns > 0 ? String(routine.maxRuns) : '',
            executionMode: supportsIsolated && routine.executionMode === 'isolated_worker' ? 'isolated_worker' : 'direct',
            reportToHub: routine.reportToHub ?? 'always',
            prompt: routine.prompt,
            persona: personaOf(routine),
        });
    };

    const isDraftValid = React.useMemo(() => {
        if (!draft) return false;
        if (!draft.title.trim() || !draft.prompt.trim() || !draft.sessionId) return false;
        if (draft.kind === 'cron') {
            if (!parseCronExpression(draft.cronExpression)) return false;
            if (!isValidTimeZone(draft.timezone)) return false;
        } else if (draft.kind === 'daily' || draft.kind === 'weekdays') {
            if (!isValidTimeZone(draft.timezone)) return false;
        }
        return true;
    }, [draft]);

    const applyPerItemRoutineMutation = React.useCallback(async (
        mutator: (current: ScheduledRoutine[]) => { next: ScheduledRoutine[]; changed?: boolean },
        fallbackLocal: (current: ScheduledRoutine[]) => ScheduledRoutine[],
    ): Promise<boolean> => {
        const cas = await mutateRoutinesInServerKv((current) => {
            const out = mutator(current);
            return { next: out.next, result: null, changed: out.changed };
        }).catch(() => null);
        if (cas) {
            const sanitized = cas.routines.map(({ pendingRunAt: _drop, ...rest }) => rest);
            sync.applySettings({ scheduledRoutines: sanitized });
            return true;
        }
        const localNext = fallbackLocal(storage.getState().settings.scheduledRoutines ?? []);
        sync.applySettings({ scheduledRoutines: localNext });
        showNotice(isChineseLanguage(getCurrentLanguage())
            ? '云端同步失败，改动可能被下次拉取覆盖，请稍后重试'
            : 'Sync failed; changes may revert on refresh. Please retry.');
        return false;
    }, [showNotice]);

    const saveDraft = () => {
        if (!draft || !isDraftValid) return;
        const title = draft.title.trim();
        const prompt = draft.prompt.trim();

        const intervalMinutes = Math.max(5, Math.min(1440, parseInt(draft.intervalMinutes, 10) || 60));
        const hour = Math.max(0, Math.min(23, parseInt(draft.hour, 10) || 0));
        const minute = Math.max(0, Math.min(59, parseInt(draft.minute, 10) || 0));
        const timeOfDay = formatTimeOfDay(hour, minute);
        const cronExpression = draft.kind === 'cron' ? draft.cronExpression.trim() : undefined;
        const timezone = draft.timezone.trim() || undefined;
        const parsedMaxRuns = parseInt(draft.maxRuns.trim(), 10);
        const maxRuns = Number.isInteger(parsedMaxRuns) && parsedMaxRuns >= 1 ? Math.min(10000, parsedMaxRuns) : null;
        const targetSession = sessionMap.get(draft.sessionId);
        const effectiveExecutionMode: 'isolated_worker' | 'direct' =
            targetSession?.metadata?.sharedDevice ? 'direct' : draft.executionMode;
        const nowTs = Date.now();
        const draftId = draft.id;
        const createdItem: ScheduledRoutine | null = draftId ? null : {
            id: `rt_${nowTs}_${Math.random().toString(36).slice(2, 7)}`,
            title,
            sessionId: draft.sessionId,
            scheduleKind: draft.kind,
            intervalMinutes,
            timeOfDay,
            cronExpression,
            timezone,
            maxRuns,
            runCount: 0,
            createdAt: nowTs,
            prompt,
            ...personaPatch(draft.persona),
            enabled: true,
            executionMode: effectiveExecutionMode,
            reportToHub: draft.reportToHub,
            lastRunAt: draft.kind === 'interval' ? nowTs : null,
            lastBucket: draft.kind === 'interval'
                ? computeRoutineBucket({
                    id: 'init',
                    title,
                    sessionId: draft.sessionId,
                    prompt,
                    scheduleKind: 'interval',
                    intervalMinutes,
                    enabled: true,
                }, nowTs)
                : null,
            lastStatus: null,
            lastError: null,
        };

        const applyEdit = (list: ScheduledRoutine[]): ScheduledRoutine[] => (
            draftId
                ? list.map((item) => {
                    if (item.id !== draftId) return item;
                    const sessionChanged = item.sessionId !== draft.sessionId;
                    return {
                        ...item,
                        title,
                        sessionId: draft.sessionId,
                        scheduleKind: draft.kind,
                        intervalMinutes,
                        timeOfDay,
                        cronExpression,
                        timezone,
                        maxRuns,
                        executionMode: effectiveExecutionMode,
                        reportToHub: draft.reportToHub,
                        ...(sessionChanged ? { workerSessionId: null } : {}),
                        prompt,
                        ...personaPatch(draft.persona),
                    };
                })
                : [createdItem!, ...list]
        );
        void applyPerItemRoutineMutation(
            (current) => ({ next: applyEdit(current), changed: true }),
            applyEdit,
        );
        setDraft(null);
    };

    const tagRoutine = (id: string, persona: CrewPersona) => {
        const applyTag = (list: ScheduledRoutine[]) => list.map((item) => (item.id === id ? { ...item, ...personaPatch(persona) } : item));
        return applyPerItemRoutineMutation((current) => ({ next: applyTag(current), changed: true }), applyTag);
    };
    const tagMission = async (id: string, persona: CrewPersona) => {
        applyMission(await updateMissionPersona(id, personaPatch(persona)));
        return true;
    };

    const toggleEnabled = (id: string) => {
        const applyToggle = (list: ScheduledRoutine[]): ScheduledRoutine[] => list.map((item) => {
            if (item.id !== id) return item;
            const nextEnabled = !item.enabled;
            const resetRuns = nextEnabled
                && typeof item.maxRuns === 'number'
                && item.maxRuns > 0
                && (item.runCount ?? 0) >= item.maxRuns;
            return { ...item, enabled: nextEnabled, runCount: resetRuns ? 0 : item.runCount };
        });
        void applyPerItemRoutineMutation(
            (current) => ({ next: applyToggle(current), changed: true }),
            applyToggle,
        );
    };

    const deleteRoutine = (id: string) => {
        const applyDelete = (list: ScheduledRoutine[]): ScheduledRoutine[] => list.filter((item) => item.id !== id);
        void applyPerItemRoutineMutation(
            (current) => ({ next: applyDelete(current), changed: true }),
            applyDelete,
        );
    };

    const runNow = (routine: ScheduledRoutine) => {
        const ts = Date.now();
        if (routine.executionMode === 'isolated_worker') {
            void mutateRoutinesInServerKv((current) => ({
                next: current.map((item) => item.id === routine.id ? { ...item, pendingRunAt: ts } : item),
                result: null,
            })).then((cas) => {
                if (cas) {
                    showNotice(isChineseLanguage(getCurrentLanguage())
                        ? '已派发至独立巡检子节点，稍后执行并回传中枢'
                        : 'Queued for isolated routine worker node');
                } else {
                    showNotice(isChineseLanguage(getCurrentLanguage())
                        ? '派发失败，请稍后重试'
                        : 'Could not queue isolated run. Please retry.');
                }
            }).catch(() => {
                showNotice(isChineseLanguage(getCurrentLanguage())
                    ? '派发失败，请稍后重试'
                    : 'Could not queue isolated run. Please retry.');
            });
            return;
        }
        const applyLastRun = (list: ScheduledRoutine[]): ScheduledRoutine[] =>
            list.map((item) => item.id === routine.id ? { ...item, lastRunAt: ts } : item);
        void applyPerItemRoutineMutation(
            (current) => ({ next: applyLastRun(current), changed: true }),
            applyLastRun,
        );
        void sync.sendMessage(routine.sessionId, routine.prompt, {
            source: 'chat',
            displayText: `[定时巡检 · ${routine.title}] ${routine.prompt}`,
            routineId: routine.id,
        });
        showNotice(t('lmc.workspace.routinesTriggered'));
    };

    const pushToAgent = (routine: ScheduledRoutine) => {
        const prompt = buildAgentSchedulePrompt(routine);
        void sync.sendMessage(routine.sessionId, prompt, { source: 'chat' });
        showNotice(t('lmc.workspace.routinesTriggered'));
    };

    const inputStyle = {
        borderRadius: 10,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: theme.colors.surface,
        paddingHorizontal: 10,
        paddingVertical: 8,
        fontSize: 13.5,
        color: theme.colors.text,
        ...Typography.default(),
        ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : {}),
    };

    return (
        <UtilityDialog title={automationHubTitle()} onClose={onClose} maxWidth={uiDialog.workspaceWidth} testID="scheduled-routines-dialog">
            <View style={{ paddingHorizontal: 16, paddingTop: 10, paddingBottom: viewMode === 'crew' || viewMode === 'missions' || viewMode === 'specialists' || viewMode === 'liaison' ? 10 : 0 }}>
                {/* Seven tabs are wider than a phone: labels stay whole and the strip scrolls. */}
                <ScrollView ref={tabStripRef} horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ flexGrow: 1 }}>
                    <View style={{ flexGrow: 1 }}>
                        <MissionSegmented
                            testID="routines-scope"
                            fit
                            value={viewMode}
                            onChange={setViewMode}
                            options={[
                                { value: 'crew', label: t('lmc.crew.tab') },
                                { value: 'missions', label: t('lmc.missions.tabMissions'), badge: pendingApprovals },
                                { value: 'specialists', label: t('lmc.specialists.tab'), badge: specialistsPending },
                                { value: 'mine', label: t('lmc.missions.tabRoutines', { count: routines.length }) },
                                { value: 'reviews', label: reviewsTabLabel(), badge: openReviews },
                                ...(canUseTeamLiaison ? [{ value: 'liaison' as const, label: t('lmc.liaison.tab'), badge: liaisonPending }] : []),
                                ...(canViewTeam ? [{ value: 'team' as const, label: t('lmc.missions.tabTeam') }] : []),
                            ]}
                        />
                    </View>
                </ScrollView>
            </View>
            {viewMode === 'crew' ? (
                <DigitalCrewOverviewPane
                    missions={missions}
                    routines={routines}
                    lockedSessionIds={lockedSessionIds}
                    initialFilter={crewFilter}
                    onOpenSession={(sessionId) => {
                        onClose?.();
                        navigateToSession(sessionId);
                    }}
                    onOpenMission={(id) => { setMissionTarget({ id }); setViewMode('missions'); }}
                    onOpenRoutines={() => setViewMode('mine')}
                    onOpenSpecialists={(runId) => { setSpecialistRunId(runId); setViewMode('specialists'); }}
                    onNewRoutine={(preset) => { openCreate(preset); setViewMode('mine'); }}
                    onNewMission={() => { setMissionTarget({ create: true }); setViewMode('missions'); }}
                    onTagRoutine={tagRoutine}
                    onTagMission={tagMission}
                />
            ) : viewMode === 'missions' ? (
                <MissionsDashboard
                    focusMissionId={missionTarget.id}
                    startCreating={missionTarget.create}
                    onOpenSession={(sessionId) => {
                        onClose?.();
                        navigateToSession(sessionId);
                    }}
                />
            ) : viewMode === 'specialists' ? (
                <SpecialistsHubPane
                    focusRunId={specialistRunId}
                    onOpenSession={(sessionId) => {
                        onClose?.();
                        navigateToSession(sessionId);
                    }}
                />
            ) : viewMode === 'liaison' ? (
                <LiaisonHubPane focusRequestId={focusLiaisonRequestId} />
            ) : viewMode === 'reviews' ? (
                <ReviewQueueContent onClose={onClose} />
            ) : (
                <>
            <View style={{ paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: theme.colors.divider, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                {!canViewTeam && (
                    <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary, flex: 1, ...Typography.default() }}>
                        {notice ?? `${routines.length} · ${t('lmc.workspace.routinesSaved')}`}
                    </Text>
                )}
                {canViewTeam && (
                    <Text style={{ fontSize: 12, color: theme.colors.textSecondary, flex: 1, ...Typography.default() }}>
                        {notice ?? (viewMode === 'team'
                            ? (teamSummary ? `共 ${teamSummary.totalAccounts} 个账号 · ${teamSummary.totalEnabled}/${teamSummary.totalRoutines} 条启用中` : (teamLoading ? '正在加载全员定时任务…' : '按账号汇总展示'))
                            : `${routines.filter((r) => r.enabled).length}/${routines.length} 条启用 · 服务端持久化`)}
                    </Text>
                )}
                {viewMode === 'team' && canViewTeam ? (
                    <Pressable
                        testID="routines-team-refresh"
                        onPress={() => void loadTeamSummary()}
                        style={({ pressed }) => ({
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 5,
                            paddingHorizontal: 11,
                            paddingVertical: 6,
                            borderRadius: 10,
                            borderWidth: 1,
                            borderColor: colors.border,
                            backgroundColor: theme.colors.surface,
                            opacity: pressed || teamLoading ? 0.65 : 1,
                        })}
                    >
                        <Ionicons name="refresh" size={14} color={theme.colors.textSecondary} />
                        <Text style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default('semiBold') }}>刷新</Text>
                    </Pressable>
                ) : (
                    <Pressable
                        testID="routines-new-button"
                        onPress={() => openCreate()}
                        style={({ pressed }) => ({
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 6,
                            paddingHorizontal: 12,
                            paddingVertical: 7,
                            borderRadius: 10,
                            backgroundColor: colors.brand,
                            opacity: pressed ? 0.8 : 1,
                        })}
                    >
                        <Ionicons name="add" size={16} color={colors.onBrand} />
                        <Text style={{ fontSize: 13, color: colors.onBrand, ...Typography.default('semiBold') }}>
                            {t('lmc.workspace.routinesNew')}
                        </Text>
                    </Pressable>
                )}
            </View>

            <ScrollView style={[{ flex: 1 }, Platform.OS === 'web' && uiStableGutter]} contentContainerStyle={{ padding: 16, gap: 14 }}>
                {canViewTeam && viewMode === 'team' ? (
                    <View testID="routines-team-summary-list" style={{ gap: 12 }}>
                        {teamLoading && !teamSummary ? (
                            <Text style={{ fontSize: 13, color: theme.colors.textSecondary, textAlign: 'center', paddingVertical: 20, ...Typography.default() }}>
                                正在汇总全员持久化定时任务…
                            </Text>
                        ) : !teamSummary || teamSummary.accounts.length === 0 ? (
                            <Text style={{ fontSize: 13, color: theme.colors.textSecondary, textAlign: 'center', paddingVertical: 20, ...Typography.default() }}>
                                暂无任何账号配置持久化定时任务
                            </Text>
                        ) : (
                            teamSummary.accounts.map((group) => {
                                const displayName = formatMemberUsernameWithNote(group.username, group.adminNote) || group.accountId;
                                const roleLabel = group.role === 'admin' ? '管理员' : group.role === 'co_admin' ? '协管员' : '成员';
                                return (
                                    <View
                                        key={group.accountId}
                                        testID={`routines-team-account-${group.accountId}`}
                                        style={{
                                            borderRadius: 14,
                                            borderWidth: 1,
                                            borderColor: colors.border,
                                            backgroundColor: theme.colors.surfaceHigh,
                                            padding: 14,
                                            gap: 10,
                                        }}
                                    >
                                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                            <Ionicons name="person-circle-outline" size={18} color={colors.brand} />
                                            <Text numberOfLines={1} style={{ flex: 1, fontSize: 14, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                                {displayName}
                                            </Text>
                                            <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: colors.subtle }}>
                                                <Text style={{ fontSize: 11, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                                    {group.isSelf ? `${roleLabel} · 本人` : roleLabel}
                                                </Text>
                                            </View>
                                            <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: group.enabledCount > 0 ? 'rgba(22, 163, 74, 0.14)' : colors.subtle }}>
                                                <Text style={{ fontSize: 11, color: group.enabledCount > 0 ? '#16A34A' : theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                                    {group.enabledCount}/{group.totalCount} 启用
                                                </Text>
                                            </View>
                                        </View>
                                        <View style={{ gap: 8 }}>
                                            {group.routines.map((routine) => {
                                                const sess = sessionMap.get(routine.sessionId);
                                                const sessLabel = sess ? getSessionName(sess) : routine.sessionId;
                                                return (
                                                    <View
                                                        key={`${group.accountId}:${routine.id}`}
                                                        style={{
                                                            borderRadius: 10,
                                                            borderWidth: 1,
                                                            borderColor: theme.colors.divider,
                                                            backgroundColor: theme.colors.surface,
                                                            padding: 10,
                                                            gap: 4,
                                                            opacity: routine.enabled ? 1 : 0.65,
                                                        }}
                                                    >
                                                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                                            <Text numberOfLines={1} style={{ flex: 1, fontSize: 13.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                                                {routine.title}
                                                            </Text>
                                                            <Pressable
                                                                onPress={() => {
                                                                    void adminToggleRoutine(group.accountId, routine.id, !routine.enabled).then((ok) => {
                                                                        if (ok) {
                                                                            showNotice(routine.enabled ? '已暂停该定时任务' : '已启用该定时任务');
                                                                            void loadTeamSummary();
                                                                        }
                                                                    });
                                                                }}
                                                                style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: routine.enabled ? 'rgba(22, 163, 74, 0.14)' : colors.subtle }}
                                                            >
                                                                <Text style={{ fontSize: 10.5, color: routine.enabled ? '#16A34A' : theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                                                    {routine.enabled ? 'ON' : 'OFF'}
                                                                </Text>
                                                            </Pressable>
                                                            <Pressable
                                                                onPress={() => {
                                                                    void adminDeleteRoutine(group.accountId, routine.id).then((ok) => {
                                                                        if (ok) {
                                                                            showNotice('已删除该定时任务');
                                                                            void loadTeamSummary();
                                                                        }
                                                                    });
                                                                }}
                                                                style={{ width: 24, height: 24, borderRadius: 6, alignItems: 'center', justifyContent: 'center' }}
                                                            >
                                                                <Ionicons name="trash-outline" size={14} color={theme.colors.status.error} />
                                                            </Pressable>
                                                        </View>
                                                        <CrewTagPill item={routine} testID={`routines-team-tag-${routine.id}`} compact />
                                                        <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default() }}>
                                                            {sessLabel} · {formatRoutineScheduleSummary(routine)} · {t('lmc.workspace.routinesNextRun', { time: formatNextRunLabel(routine, now) })}
                                                        </Text>
                                                        <Text numberOfLines={2} style={{ fontSize: 12, color: theme.colors.textSecondary, ...Typography.default() }}>
                                                            {routine.prompt}
                                                        </Text>
                                                        {routine.lastStatus === 'error' && !!routine.lastError && (
                                                            <Text numberOfLines={1} style={{ fontSize: 11, color: theme.colors.status.error, ...Typography.default() }}>
                                                                上次异常：{routine.lastError}
                                                            </Text>
                                                        )}
                                                    </View>
                                                );
                                            })}
                                        </View>
                                    </View>
                                );
                            })
                        )}
                    </View>
                ) : (
                    <>
                        {draft && (
                    <View
                        testID="routine-editor-form"
                        style={{
                            borderRadius: 14,
                            borderWidth: 1,
                            borderColor: colors.brand,
                            backgroundColor: theme.colors.surfaceHigh,
                            padding: 14,
                            gap: 10,
                        }}
                    >
                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                            {t('lmc.workspace.routinesTitleLabel')}
                        </Text>
                        <TextInput
                            testID="routine-title-input"
                            value={draft.title}
                            onChangeText={(title) => setDraft({ ...draft, title })}
                            placeholder={t('lmc.workspace.routinesTitleLabel')}
                            placeholderTextColor={colors.tertiary}
                            style={inputStyle}
                        />
                        <CyberEmployeeTagPicker value={draft.persona} onChange={(persona) => setDraft((current) => (current ? { ...current, persona } : current))} />

                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                            {t('lmc.workspace.routinesSessionLabel')}
                        </Text>
                        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                            {eligibleSessions.map((s) => {
                                const selected = draft.sessionId === s.id;
                                return (
                                    <Pressable
                                        key={s.id}
                                        onPress={() => setDraft({
                                            ...draft,
                                            sessionId: s.id,
                                            ...(s.metadata?.sharedDevice ? { executionMode: 'direct' } : {}),
                                        })}
                                        style={{
                                            paddingHorizontal: 10,
                                            paddingVertical: 6,
                                            borderRadius: 999,
                                            borderWidth: 1,
                                            borderColor: selected ? colors.brand : colors.border,
                                            backgroundColor: selected ? `${colors.brand}18` : theme.colors.surface,
                                        }}
                                    >
                                        <StableTabLabel
                                            label={getSessionName(s)}
                                            active={selected}
                                            color={selected ? colors.brand : theme.colors.text}
                                            style={{ fontSize: 12, maxWidth: 180 }}
                                        />
                                    </Pressable>
                                );
                            })}
                        </ScrollView>

                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                            {t('lmc.workspace.routinesScheduleLabel')}
                        </Text>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                            {(['interval', 'daily', 'weekdays', 'cron'] as const).map((kind) => {
                                const active = draft.kind === kind;
                                const label = kind === 'interval'
                                    ? t('lmc.workspace.routinesKindInterval')
                                    : kind === 'daily'
                                        ? t('lmc.workspace.routinesKindDaily')
                                        : kind === 'weekdays'
                                            ? t('lmc.workspace.routinesKindWeekdays')
                                            : 'Cron';
                                return (
                                    <Pressable
                                        key={kind}
                                        onPress={() => setDraft({ ...draft, kind })}
                                        style={{
                                            paddingHorizontal: 10,
                                            paddingVertical: 6,
                                            borderRadius: 8,
                                            borderWidth: 1,
                                            borderColor: active ? colors.brand : colors.border,
                                            backgroundColor: active ? `${colors.brand}18` : theme.colors.surface,
                                        }}
                                    >
                                        <Text style={{ fontSize: 12, color: active ? colors.brand : theme.colors.text, ...Typography.default('semiBold') }}>
                                            {label}
                                        </Text>
                                    </Pressable>
                                );
                            })}
                            {draft.kind === 'interval' ? (
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                    <TextInput
                                        value={draft.intervalMinutes}
                                        onChangeText={(v) => setDraft({ ...draft, intervalMinutes: v.replace(/[^\d]/g, '') })}
                                        keyboardType="number-pad"
                                        style={[inputStyle, { width: 72, textAlign: 'center', paddingVertical: 5 }]}
                                    />
                                    <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>min</Text>
                                </View>
                            ) : draft.kind === 'cron' ? (
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, width: '100%', marginTop: 4 }}>
                                    <TextInput
                                        testID="routine-cron-input"
                                        value={draft.cronExpression}
                                        onChangeText={(cronExpression) => setDraft({ ...draft, cronExpression })}
                                        placeholder="0 8 * * 1-5"
                                        placeholderTextColor={colors.tertiary}
                                        style={[inputStyle, { minWidth: 150, flex: 1, paddingVertical: 6, ...Typography.mono() }]}
                                    />
                                    <TextInput
                                        testID="routine-timezone-input"
                                        value={draft.timezone}
                                        onChangeText={(timezone) => setDraft({ ...draft, timezone })}
                                        placeholder="TZ (如 UTC / Asia/Shanghai)"
                                        placeholderTextColor={colors.tertiary}
                                        style={[inputStyle, { width: 170, paddingVertical: 6 }]}
                                    />
                                    <TextInput
                                        testID="routine-max-runs-input"
                                        value={draft.maxRuns}
                                        onChangeText={(v) => setDraft({ ...draft, maxRuns: v.replace(/[^\d]/g, '') })}
                                        placeholder="次数(1=一次)"
                                        placeholderTextColor={colors.tertiary}
                                        keyboardType="number-pad"
                                        style={[inputStyle, { width: 108, textAlign: 'center', paddingVertical: 6 }]}
                                    />
                                </View>
                            ) : (
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                    <TextInput
                                        value={draft.hour}
                                        onChangeText={(v) => setDraft({ ...draft, hour: v.replace(/[^\d]/g, '').slice(0, 2) })}
                                        keyboardType="number-pad"
                                        style={[inputStyle, { width: 52, textAlign: 'center', paddingVertical: 5 }]}
                                    />
                                    <Text style={{ fontSize: 13, color: theme.colors.text }}>:</Text>
                                    <TextInput
                                        value={draft.minute}
                                        onChangeText={(v) => setDraft({ ...draft, minute: v.replace(/[^\d]/g, '').slice(0, 2) })}
                                        keyboardType="number-pad"
                                        style={[inputStyle, { width: 52, textAlign: 'center', paddingVertical: 5 }]}
                                    />
                                </View>
                            )}
                        </View>

                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                            {isChineseLanguage(getCurrentLanguage()) ? '执行隔离与回传' : 'Execution & Hub Callback'}
                        </Text>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                            {([
                                { value: 'isolated_worker', label: isChineseLanguage(getCurrentLanguage()) ? '独立子节点 · 不打断主对话' : 'Isolated worker node' },
                                { value: 'direct', label: isChineseLanguage(getCurrentLanguage()) ? '本会话直接执行' : 'Direct in session' },
                            ] as const).map((opt) => {
                                const disabledOpt = opt.value === 'isolated_worker' && Boolean(sessionMap.get(draft.sessionId)?.metadata?.sharedDevice);
                                const active = draft.executionMode === opt.value && !disabledOpt;
                                return (
                                    <Pressable
                                        key={opt.value}
                                        testID={`routine-mode-${opt.value}`}
                                        disabled={disabledOpt}
                                        onPress={() => setDraft({ ...draft, executionMode: opt.value })}
                                        style={{
                                            paddingHorizontal: 10,
                                            paddingVertical: 6,
                                            borderRadius: 8,
                                            borderWidth: 1,
                                            borderColor: active ? colors.brand : colors.border,
                                            backgroundColor: active ? `${colors.brand}18` : theme.colors.surface,
                                            opacity: disabledOpt ? 0.45 : 1,
                                        }}
                                    >
                                        <Text style={{ fontSize: 12, color: active ? colors.brand : theme.colors.text, ...Typography.default('semiBold') }}>
                                            {opt.label}
                                        </Text>
                                    </Pressable>
                                );
                            })}
                        </View>
                        {draft.executionMode === 'isolated_worker' && (
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                                {([
                                    { value: 'always', label: isChineseLanguage(getCurrentLanguage()) ? '每次回传一行结论' : 'Report every run' },
                                    { value: 'on_change_or_error', label: isChineseLanguage(getCurrentLanguage()) ? '仅异常/变化时回传' : 'On anomaly only' },
                                    { value: 'never', label: isChineseLanguage(getCurrentLanguage()) ? '静默不回传' : 'Silent' },
                                ] as const).map((opt) => {
                                    const active = draft.reportToHub === opt.value;
                                    return (
                                        <Pressable
                                            key={opt.value}
                                            testID={`routine-report-${opt.value}`}
                                            onPress={() => setDraft({ ...draft, reportToHub: opt.value })}
                                            style={{
                                                paddingHorizontal: 9,
                                                paddingVertical: 5,
                                                borderRadius: 999,
                                                borderWidth: 1,
                                                borderColor: active ? colors.brand : colors.border,
                                                backgroundColor: active ? `${colors.brand}14` : theme.colors.surface,
                                            }}
                                        >
                                            <Text style={{ fontSize: 12, color: active ? colors.brand : theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                                {opt.label}
                                            </Text>
                                        </Pressable>
                                    );
                                })}
                            </View>
                        )}

                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                            {t('lmc.workspace.routinesPromptLabel')}
                        </Text>
                        <TextInput
                            testID="routine-prompt-input"
                            value={draft.prompt}
                            onChangeText={(prompt) => setDraft({ ...draft, prompt })}
                            placeholder={t('lmc.workspace.routinesPromptLabel')}
                            placeholderTextColor={colors.tertiary}
                            multiline
                            style={[inputStyle, { minHeight: 74 }]}
                        />

                        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 10 }}>
                            <Pressable
                                onPress={() => setDraft(null)}
                                style={({ pressed }) => ({
                                    flexGrow: 0,
                                    flexShrink: 0,
                                    flexBasis: 'auto',
                                    minHeight: 36,
                                    minWidth: 68,
                                    paddingHorizontal: 16,
                                    paddingVertical: 8,
                                    borderRadius: 10,
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    backgroundColor: theme.dark ? '#D9383A' : '#DC2626',
                                    opacity: pressed ? 0.84 : 1,
                                })}
                            >
                                <Text numberOfLines={1} style={{ fontSize: 13.5, lineHeight: 18, color: '#FFFFFF', ...Typography.default('semiBold'), ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}) }}>{t('common.cancel')}</Text>
                            </Pressable>
                            <Pressable
                                testID="routine-save-button"
                                disabled={!isDraftValid}
                                onPress={saveDraft}
                                style={({ pressed }) => ({
                                    flexGrow: 0,
                                    flexShrink: 0,
                                    flexBasis: 'auto',
                                    minHeight: 36,
                                    minWidth: 68,
                                    paddingHorizontal: 16,
                                    paddingVertical: 8,
                                    borderRadius: 10,
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    backgroundColor: lmcColors(theme).brand,
                                    opacity: !isDraftValid ? 0.45 : pressed ? 0.84 : 1,
                                })}
                            >
                                <Text numberOfLines={1} style={{ fontSize: 13.5, lineHeight: 18, color: lmcColors(theme).onBrand, ...Typography.default('semiBold'), ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}) }}>{t('common.save')}</Text>
                            </Pressable>
                        </View>
                    </View>
                )}

                {routines.length === 0 && !draft && (
                    <Text style={{ fontSize: 13.5, color: theme.colors.textSecondary, textAlign: 'center', paddingVertical: 18, ...Typography.default() }}>
                        {t('lmc.workspace.routinesEmpty')}
                    </Text>
                )}

                {routines.map((routine) => {
                    const session = sessionMap.get(routine.sessionId);
                    const sessionName = session ? getSessionName(session) : routine.sessionId;
                    const lastRunText = routine.lastRunAt
                        ? t('lmc.workspace.routinesLastRun', { time: new Date(routine.lastRunAt).toLocaleString() })
                        : t('lmc.workspace.routinesNeverRun');
                    return (
                        <View
                            key={routine.id}
                            testID="routine-card"
                            style={{
                                borderRadius: 14,
                                borderWidth: 1,
                                borderColor: colors.border,
                                backgroundColor: theme.colors.surfaceHigh,
                                padding: 14,
                                gap: 8,
                                opacity: routine.enabled ? 1 : 0.68,
                            }}
                        >
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                <Ionicons name="time-outline" size={17} color={routine.enabled ? colors.brand : colors.tertiary} />
                                <Text numberOfLines={1} style={{ flex: 1, fontSize: 14.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                    {routine.title}
                                </Text>
                                <Pressable
                                    onPress={() => toggleEnabled(routine.id)}
                                    style={{
                                        paddingHorizontal: 10,
                                        paddingVertical: 3,
                                        borderRadius: 999,
                                        backgroundColor: routine.enabled ? 'rgba(22, 163, 74, 0.14)' : colors.subtle,
                                    }}
                                >
                                    <Text style={{ fontSize: 11.5, color: routine.enabled ? '#16A34A' : theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                        {routine.enabled ? 'ON' : 'OFF'}
                                    </Text>
                                </Pressable>
                            </View>
                            <CrewTagRow item={routine} onSave={(persona) => tagRoutine(routine.id, persona)} testID={`routine-tag-${routine.id}`} />
                            <Text style={{ fontSize: 12, color: theme.colors.textSecondary, ...Typography.default() }}>
                                {sessionName} · {routine.executionMode === 'isolated_worker'
                                    ? (isChineseLanguage(getCurrentLanguage()) ? '独立子节点' : 'Isolated worker')
                                    : (isChineseLanguage(getCurrentLanguage()) ? '本会话' : 'Direct')} · {formatRoutineScheduleSummary(routine)} · {t('lmc.workspace.routinesNextRun', { time: formatNextRunLabel(routine, now) })}
                            </Text>
                            <Text numberOfLines={2} style={{ fontSize: 13, color: theme.colors.text, ...Typography.default() }}>
                                {routine.prompt}
                            </Text>
                            {!!routine.lastSummary && (
                                <Text numberOfLines={2} style={{ fontSize: 12, color: theme.colors.textSecondary, ...Typography.default() }}>
                                    {isChineseLanguage(getCurrentLanguage()) ? `上次结论：${routine.lastSummary}` : `Last summary: ${routine.lastSummary}`}
                                </Text>
                            )}
                            {routine.lastStatus === 'error' && !!routine.lastError && (
                                <Text numberOfLines={1} style={{ fontSize: 11.5, color: theme.colors.status.error, ...Typography.default() }}>
                                    上次触发异常：{routine.lastError}
                                </Text>
                            )}
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 2 }}>
                                <Text style={{ flex: 1, fontSize: 11.5, color: colors.tertiary, ...Typography.default() }}>{lastRunText}</Text>
                                <Pressable
                                    testID="routine-run-now"
                                    onPress={() => runNow(routine)}
                                    style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8, backgroundColor: colors.brand }}
                                >
                                    <Text style={{ fontSize: 12, color: colors.onBrand, ...Typography.default('semiBold') }}>
                                        {t('lmc.workspace.routinesRunNow')}
                                    </Text>
                                </Pressable>
                                <Pressable
                                    testID="routine-sync-agent"
                                    onPress={() => pushToAgent(routine)}
                                    style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: theme.colors.surface }}
                                >
                                    <Text style={{ fontSize: 12, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                        {t('lmc.workspace.routinesSyncToAgent')}
                                    </Text>
                                </Pressable>
                                <Pressable onPress={() => openEdit(routine)} style={{ width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' }}>
                                    <Ionicons name="pencil-outline" size={15} color={theme.colors.textSecondary} />
                                </Pressable>
                                <Pressable onPress={() => deleteRoutine(routine.id)} style={{ width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' }}>
                                    <Ionicons name="trash-outline" size={15} color={theme.colors.status.error} />
                                </Pressable>
                            </View>
                        </View>
                    );
                })}

                {detected.length > 0 && (
                    <View style={{ gap: 8, marginTop: 6 }}>
                        <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                            {t('lmc.workspace.routinesActiveInSessions')} ({detected.length} · 仅当前进程内存)
                        </Text>
                        {detected.map((item) => (
                            <Pressable
                                key={item.id}
                                onPress={() => {
                                    onClose?.();
                                    navigateToSession(item.sessionId);
                                }}
                                style={{
                                    borderRadius: 12,
                                    borderWidth: 1,
                                    borderColor: colors.border,
                                    backgroundColor: theme.colors.surface,
                                    padding: 12,
                                    gap: 4,
                                }}
                            >
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                    <Ionicons name="pulse-outline" size={15} color={colors.brand} />
                                    <Text numberOfLines={1} style={{ flex: 1, fontSize: 13.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                        {item.sessionTitle}
                                    </Text>
                                    <Text style={{ ...Typography.mono(), fontSize: 11.5, color: colors.brand }}>{item.expression}</Text>
                                </View>
                                {!!item.prompt && (
                                    <Text numberOfLines={2} style={{ fontSize: 12.5, color: theme.colors.textSecondary, ...Typography.default() }}>
                                        {item.prompt}
                                    </Text>
                                )}
                            </Pressable>
                        ))}
                    </View>
                )}
                    </>
                )}
            </ScrollView>
                </>
            )}
        </UtilityDialog>
    );
});

/** The one automation button: on the tab that needs a look, otherwise on the electronic employees. */
export function openAutomationHub() {
    Modal.show({
        component: ScheduledRoutinesDialog,
        props: { initialTab: 'auto' },
        blurBackdrop: true,
    });
}

/** Opens on the electronic employees, or on just those still without a tag. */
export function openCrewHub(filter?: CrewFilter) {
    Modal.show({
        component: ScheduledRoutinesDialog,
        props: { initialTab: 'crew', crewFilter: filter },
        blurBackdrop: true,
    });
}

/** Opens on the form for a new routine, with the role already filled in. */
export function openCrewRecruit(preset: CrewPresetId = 'patrol') {
    Modal.show({
        component: ScheduledRoutinesDialog,
        props: { initialTab: 'mine', recruit: preset },
        blurBackdrop: true,
    });
}

export function openScheduledRoutines() {
    Modal.show({
        component: ScheduledRoutinesDialog,
        props: {},
        blurBackdrop: true,
    });
}

/** The missions tab itself, for buttons: takes no argument, so a press event is never read as a mission id. */
export function openMissionsHub() {
    openMissionsDashboard();
}

/** Opens straight on colleague AI liaison, with one request brought to the top. */
export function openLiaisonHub(requestId?: string) {
    Modal.show({
        component: ScheduledRoutinesDialog,
        props: { initialTab: 'liaison', focusLiaisonRequestId: requestId },
        blurBackdrop: true,
    });
}

/** Opens straight on the digital specialists, with one run brought to the top of the ledger. */
export function openSpecialistsHub(initialRunId?: string) {
    Modal.show({
        component: ScheduledRoutinesDialog,
        props: { initialTab: 'specialists', focusSpecialistRunId: initialRunId },
        blurBackdrop: true,
    });
}

/** Opens straight on the missions tab, with one mission brought to the top. */
export function openMissionsDashboard(focusMissionId?: string) {
    Modal.show({
        component: ScheduledRoutinesDialog,
        props: { initialTab: 'missions', focusMissionId },
        blurBackdrop: true,
    });
}
