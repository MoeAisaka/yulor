/** Digital specialists: who is on duty and takes orders, and the open ledger of everything they did. */
import * as React from 'react';
import { ActivityIndicator, Platform, ScrollView, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { lmcColors, uiFont, uiRadius, uiStableGutter, uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import {
    SPECIALIST_LIMITS, awaitsMe, cancelSpecialistRun, decideSpecialistRun, fetchSpecialistRun, isActiveRun, refreshSpecialists, runSpecialistScheduleNow, saveSpecialist, useSpecialistsStore,
    type DigitalSpecialist, type SpecialistApprovalRecord, type SpecialistRun, type SpecialistTriggerKind,
} from '@/sync/apiSpecialists';
import { usePaneMotion } from '@/hooks/usePaneMotion';
import { t } from '@/text';
import { formatRelativeShort } from '@/utils/lmc/sessionStatusLine';
import { FoldedText } from '../LiaisonHubPane';
import { MissionBadge, MissionButton, MissionField, MissionNotice } from '../missionUi';
import { SettingsSegmentedControl } from '../settings/settingsPrimitives';
import { SmoothChevron, SmoothCollapsible } from '../SmoothCollapsible';
import { showToast } from '../Toast';
import { CyberEmployeeAvatarWithBadge, openCyberEmployeeBadge } from './CyberEmployeeBadgeCard';
import { badgeOfSpecialist, type BadgeTone } from './cyberBadgeModel';
import { deliverableIcon, openDeliverable, openRunSession } from './openDeliverable';
import { openSpecialistDispatch } from './SpecialistDispatchDialog';
import { openSpecialistEditor } from './SpecialistEditorDialog';
import { staffNumber } from '@/utils/lmc/cyberBadge';
import { activeTriggers, arrangeRuns, exclusiveScopeSummary, matchesRunFilter, runStatusView, specialistAccessScope, specialistErrorText, triggerIcon, triggerLabel, type RosterScopeFilter, type RunFilter } from './specialistsModel';

type OpenSession = (sessionId: string) => void;
type View_ = 'roster' | 'ledger';
const VIEWS: readonly View_[] = ['roster', 'ledger'];

/** A quiet action in a card's foot: words and an icon, no frame. */
function TextAction({ icon, expanded, label, onPress, busy, testID }: { icon?: keyof typeof Ionicons.glyphMap; /** For one that opens a fold: a chevron that turns with it. */ expanded?: boolean; label: string; onPress: () => void; busy?: boolean; testID: string }) {
    const { theme } = useUnistyles();
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: busy, busy, expanded }} disabled={busy} onPress={onPress} hitSlop={{ top: 4, bottom: 4 }}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 32, paddingHorizontal: 8, borderRadius: uiRadius.control, opacity: busy ? 0.45 : pressed ? 0.75 : 1 })}>
            {expanded === undefined ? <Ionicons name={icon} size={14} color={theme.colors.textSecondary} /> : <SmoothChevron expanded={expanded} mode="down-up" size={14} color={theme.colors.textSecondary} />}
            <Text numberOfLines={1} style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{label}</Text>
        </Pressable>
    );
}

function Fact({ icon, children }: { icon: keyof typeof Ionicons.glyphMap; children: string }) {
    const { theme } = useUnistyles();
    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, minWidth: 0, maxWidth: '100%' }}>
            <Ionicons name={icon} size={13} color={theme.colors.textSecondary} />
            <Text numberOfLines={1} style={{ flexShrink: 1, ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{children}</Text>
        </View>
    );
}

function TriggerChip({ kind, labelOverride }: { kind: SpecialistTriggerKind; labelOverride?: string | null }) {
    const { theme } = useUnistyles();
    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 0, paddingHorizontal: 8, paddingVertical: 3, borderRadius: uiRadius.pill, backgroundColor: lmcColors(theme).subtle }}>
            <Ionicons name={triggerIcon(kind)} size={12} color={theme.colors.textSecondary} />
            <Text style={{ ...uiFont.micro, color: theme.colors.text, ...Typography.default() }}>{labelOverride || triggerLabel(kind)}</Text>
        </View>
    );
}

function RosterCard({ specialist, half, defaultTemplate, onRun, onLedger }: { specialist: DigitalSpecialist; half: boolean; defaultTemplate: string; onRun: (run: SpecialistRun) => void; onLedger: (specialistId: string) => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const tones = uiTones(theme);
    const [busy, setBusy] = React.useState<'schedule' | 'enabled' | null>(null);
    const { stats, execution } = specialist;
    const waiting = stats.pendingApprovals > 0;
    const working = stats.activeRuns > stats.pendingApprovals;
    const state: { label: string; color: string; tone: BadgeTone } = !specialist.enabled ? { tone: 'idle', label: t('lmc.specialists.paused'), color: theme.colors.status.disconnected }
        : waiting ? { tone: 'attention', label: t('lmc.specialists.waitingCount', { count: stats.pendingApprovals }), color: tones.warning.fg }
            : working ? { tone: 'active', label: t('lmc.specialists.workingCount', { count: stats.activeRuns }), color: colors.brandInk }
                : { tone: 'scheduled', label: t('lmc.specialists.standby'), color: theme.colors.status.connected };
    const triggers = activeTriggers(specialist);
    const scope = specialistAccessScope(specialist);
    const isExclusive = scope === 'exclusive';
    const canOrder = specialist.triggers.manualEnabled && specialist.canDispatch;
    const showBadge = () => openCyberEmployeeBadge(badgeOfSpecialist(specialist, { tone: state.tone, label: state.label }, triggers), canOrder ? { label: t('lmc.specialists.dispatch'), icon: 'paper-plane-outline', onPress: () => openSpecialistDispatch(specialist, onRun) } : null);

    const runNow = async () => {
        if (busy) return;
        setBusy('schedule');
        try { onRun(await runSpecialistScheduleNow(specialist.id)); } catch (failure) { showToast(specialistErrorText(failure), 'error'); }
        setBusy(null);
    };
    const setEnabled = async () => {
        if (busy) return;
        setBusy('enabled');
        try {
            await saveSpecialist(specialist.id, { enabled: !specialist.enabled });
            showToast(specialist.enabled ? t('lmc.specialists.pausedToast', { name: specialist.name }) : t('lmc.specialists.resumedToast', { name: specialist.name }), 'success');
        } catch (failure) { showToast(specialistErrorText(failure), 'error'); }
        setBusy(null);
    };

    return (
        <View testID={`specialist-card-${specialist.id}`} style={{ ...(half ? { flexBasis: '48%', flexGrow: 1, maxWidth: '49.4%' } : { width: '100%' }), minWidth: 0, gap: 12, padding: 16, borderRadius: uiRadius.card, borderWidth: 1, borderColor: colors.border, backgroundColor: theme.colors.surface }}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
                <CyberEmployeeAvatarWithBadge
                    testID={`specialist-badge-${specialist.id}`}
                    id={specialist.id}
                    name={specialist.name}
                    avatarUrl={specialist.avatarUrl}
                    tone={state.tone}
                    size={48}
                    muted={!specialist.enabled}
                    onOpen={showBadge}
                />
                <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <Text style={{ ...uiFont.body, color: theme.colors.text, ...Typography.default('semiBold') }}>{specialist.name}</Text>
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.staffBadge.open', { name: specialist.name })}
                            tooltip={t('lmc.staffBadge.title')}
                            onPress={showBadge}
                            style={({ pressed }) => ({
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 3,
                                paddingHorizontal: 6,
                                paddingVertical: 1.5,
                                borderRadius: uiRadius.pill,
                                borderWidth: 1,
                                borderColor: colors.border,
                                backgroundColor: colors.subtle,
                                opacity: pressed ? 0.72 : 1,
                            })}
                        >
                            <Ionicons name="id-card-outline" size={11} color={colors.brandInk} />
                            <Text style={{ fontSize: 10, lineHeight: 14, color: theme.colors.textSecondary, ...Typography.mono('semiBold') }}>{`NO.${staffNumber(specialist.id, specialist.badgeNumber)}`}</Text>
                        </Pressable>
                    </View>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        <MissionBadge label={specialist.role} tone="neutral" />
                        <MissionBadge
                            testID={`specialist-scope-${specialist.id}`}
                            label={isExclusive ? t('lmc.specialists.scopeExclusive') : t('lmc.specialists.scopePublic')}
                            tone={isExclusive ? 'warning' : 'accent'}
                        />
                    </View>
                </View>
                <View testID={`specialist-state-${specialist.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0, minHeight: 22 }}>
                    <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: state.color }} />
                    <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{state.label}</Text>
                </View>
            </View>
            <Text style={{ ...uiFont.bodySm, lineHeight: 21, color: theme.colors.text, ...Typography.default() }}>{specialist.duty}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 6 }}>
                <Fact icon="person-circle-outline">{t('lmc.specialists.ownedBy', { name: specialist.ownerName })}</Fact>
                {isExclusive ? <Fact icon="lock-closed-outline">{exclusiveScopeSummary(specialist)}</Fact> : null}
                <Fact icon="desktop-outline">{`${execution.machineName} · ${execution.agent}`}</Fact>
                <Fact icon={execution.permissionMode === 'read-only' ? 'eye-outline' : 'create-outline'}>{execution.permissionMode === 'read-only' ? t('lmc.specialists.permissionReadOnly') : `${t('lmc.specialists.permission')} · ${t('lmc.specialists.permissionDefault')}`}</Fact>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {triggers.map((kind) => (
                    <TriggerChip
                        key={kind}
                        kind={kind}
                        labelOverride={kind === 'schedule' && !specialist.triggers.schedule?.enabled ? specialist.triggers.externalScheduleLabel : null}
                    />
                ))}
            </View>
            {/* Cards in one row are equally tall; their feet line up. */}
            <View style={{ flexGrow: 1, justifyContent: 'flex-end' }}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.border }}>
                    <Pressable testID={`specialist-ledger-${specialist.id}`} accessibilityRole="button" accessibilityLabel={t('lmc.specialists.weekStats', { runs: stats.runs7d, done: stats.completed7d })} tooltip={t('lmc.specialists.openLedger')} onPress={() => onLedger(specialist.id)} hitSlop={{ top: 6, bottom: 6 }} style={{ flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 32, borderRadius: uiRadius.control }}>
                        <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{t('lmc.specialists.weekStats', { runs: stats.runs7d, done: stats.completed7d })}</Text>
                        <Ionicons name="chevron-forward" size={12} color={theme.colors.textSecondary} />
                    </Pressable>
                    {specialist.triggers.manualEnabled ? <MissionButton testID={`specialist-dispatch-${specialist.id}`} kind="primary" icon="paper-plane-outline" label={t('lmc.specialists.dispatch')} disabled={!specialist.canDispatch} onPress={() => openSpecialistDispatch(specialist, onRun)} /> : null}
                </View>
                {specialist.canManage ? (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -8, marginTop: 6 }}>
                        <TextAction testID={`specialist-edit-${specialist.id}`} icon="create-outline" label={t('lmc.specialists.edit')} onPress={() => openSpecialistEditor(specialist, defaultTemplate)} />
                        {specialist.triggers.schedule && specialist.enabled ? <TextAction testID={`specialist-run-now-${specialist.id}`} icon="play-outline" label={t('lmc.specialists.runScheduleNow')} busy={busy === 'schedule'} onPress={() => void runNow()} /> : null}
                        <TextAction testID={`specialist-toggle-${specialist.id}`} icon={specialist.enabled ? 'pause-outline' : 'power-outline'} label={specialist.enabled ? t('lmc.specialists.pause') : t('lmc.specialists.resume')} busy={busy === 'enabled'} onPress={() => void setEnabled()} />
                    </View>
                ) : null}
            </View>
        </View>
    );
}

/** What the specialist wants to do and why, with the decision right there. */
function ApprovalCard({ run, approval }: { run: SpecialistRun; approval: SpecialistApprovalRecord }) {
    const { theme } = useUnistyles();
    const warning = uiTones(theme).warning;
    const [note, setNote] = React.useState('');
    const [busy, setBusy] = React.useState<'approve' | 'reject' | null>(null);
    const [error, setError] = React.useState<string | null>(null);
    const decide = async (decision: 'approve' | 'reject') => {
        if (busy) return;
        setBusy(decision);
        setError(null);
        try {
            const text = note.trim();
            const { deliveryWarning } = await decideSpecialistRun(run.id, { approvalId: approval.id, decision, ...(text ? { note: text } : {}) });
            // The decision stands either way; the warning says the chat has not heard of it yet.
            if (deliveryWarning) showToast(t('lmc.specialists.approvedNotDelivered'), 'info');
            else showToast(decision === 'approve' ? t('lmc.specialists.approvedToast') : t('lmc.specialists.rejectedToast'), 'success');
        } catch (failure) {
            setError(specialistErrorText(failure));
        }
        setBusy(null);
    };
    const line = (label: string, text: string) => (
        <View style={{ gap: 2 }}>
            <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{label}</Text>
            <Text selectable style={{ ...uiFont.bodySm, lineHeight: 21, color: theme.colors.text, ...Typography.default() }}>{text}</Text>
        </View>
    );
    return (
        <View testID={`specialist-approval-${run.id}`} style={{ gap: 12, padding: 14, borderRadius: uiRadius.control, borderWidth: 1, borderColor: warning.border, backgroundColor: warning.bg }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                <Ionicons name="shield-checkmark-outline" size={16} color={warning.fg} />
                <Text style={{ ...uiFont.bodySm, color: warning.fg, ...Typography.default('semiBold') }}>{t('lmc.specialists.approvalTitle')}</Text>
            </View>
            {line(t('lmc.specialists.approvalReason'), approval.reason)}
            {line(t('lmc.specialists.approvalAction'), approval.proposedAction)}
            <MissionField testID={`specialist-note-${run.id}`} label={t('lmc.specialists.approvalNote')} placeholder={t('lmc.specialists.approvalNotePlaceholder')} value={note} onChangeText={setNote} maxLength={SPECIALIST_LIMITS.note} editable={busy === null} />
            {error ? <MissionNotice testID={`specialist-approval-error-${run.id}`} tone="danger" icon="alert-circle-outline">{error}</MissionNotice> : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <MissionButton testID={`specialist-approve-${run.id}`} kind="primary" icon="checkmark" label={t('lmc.specialists.approve')} busy={busy === 'approve'} disabled={busy !== null} onPress={() => void decide('approve')} />
                <MissionButton testID={`specialist-reject-${run.id}`} kind="danger" icon="close" label={t('lmc.specialists.reject')} busy={busy === 'reject'} disabled={busy !== null} onPress={() => void decide('reject')} />
            </View>
        </View>
    );
}

function RunCard({ run, specialist, focused, onOpenSession, onRun }: { run: SpecialistRun; specialist?: DigitalSpecialist; focused: boolean; onOpenSession: OpenSession; onRun: (run: SpecialistRun) => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [asking, setAsking] = React.useState(false);
    const [cancelling, setCancelling] = React.useState(false);
    const [details, setDetails] = React.useState(false);
    const status = runStatusView(run.status);
    const ago = (at: number) => formatRelativeShort(at, Date.now());
    const outcome = run.status === 'completed' ? run.summary : isActiveRun(run) ? run.progressNote : null;
    const decided = run.approvalHistory.filter((record) => record.decision !== null);
    const hasDetails = Boolean(run.inputPrompt || run.contextSummary || decided.length > 0);
    const openRunBadge = specialist
        ? () => {
            const triggers = activeTriggers(specialist);
            const canOrder = specialist.triggers.manualEnabled && specialist.canDispatch;
            openCyberEmployeeBadge(
                badgeOfSpecialist(specialist, { tone: isActiveRun(run) ? 'active' : 'scheduled', label: status.label }, triggers),
                canOrder ? { label: t('lmc.specialists.dispatch'), icon: 'paper-plane-outline', onPress: () => openSpecialistDispatch(specialist, onRun) } : null,
            );
        }
        : undefined;
    const cancel = async () => {
        if (cancelling) return;
        setCancelling(true);
        try { await cancelSpecialistRun(run.id); setAsking(false); } catch (failure) { showToast(specialistErrorText(failure), 'error'); }
        setCancelling(false);
    };
    return (
        <View testID={`specialist-run-${run.id}`} style={{ gap: 12, padding: 16, borderRadius: uiRadius.card, borderWidth: 1, borderColor: focused ? colors.brandInk : colors.border, backgroundColor: theme.colors.surface }}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
                <CyberEmployeeAvatarWithBadge
                    id={run.specialistId}
                    name={run.specialistName}
                    avatarUrl={run.specialistAvatarUrl ?? specialist?.avatarUrl}
                    tone={isActiveRun(run) ? 'active' : 'idle'}
                    size={42}
                    muted={!isActiveRun(run)}
                    onOpen={openRunBadge}
                />
                <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
                    <Text style={{ ...uiFont.body, color: theme.colors.text, ...Typography.default('semiBold') }}>{run.inputTitle}</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 4 }}>
                        <TriggerChip kind={run.triggerKind} />
                        <Text style={{ flexShrink: 1, ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{[run.specialistName, run.triggeredByName === triggerLabel(run.triggerKind) ? null : run.triggeredByName, ago(run.createdAt)].filter(Boolean).join(' · ')}</Text>
                    </View>
                </View>
                <MissionBadge testID={`specialist-status-${run.id}`} label={status.label} tone={status.tone} />
            </View>
            {awaitsMe(run) && run.pendingApproval ? <ApprovalCard key={run.pendingApproval.id} run={run} approval={run.pendingApproval} />
                : run.pendingApproval ? <MissionNotice icon="hourglass-outline">{t('lmc.specialists.waitingFor', { reason: run.pendingApproval.reason })}</MissionNotice> : null}
            {outcome ? <FoldedText lines={4} color={theme.colors.text}>{outcome}</FoldedText> : null}
            {run.error ? <MissionNotice tone={run.status === 'failed' ? 'danger' : 'neutral'} icon="alert-circle-outline">{run.error}</MissionNotice> : null}
            {run.deliverables.length > 0 ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {run.deliverables.map((item, index) => (
                        <Pressable key={`${index}-${item.url}`} testID={`specialist-deliverable-${run.id}-${index}`} accessibilityRole="link" accessibilityLabel={item.label} onPress={() => openDeliverable(item, onOpenSession)}
                            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 34, maxWidth: '100%', paddingHorizontal: 11, borderRadius: uiRadius.control, borderWidth: 1, borderColor: colors.border, opacity: pressed ? 0.75 : 1 })}>
                            <Ionicons name={deliverableIcon(item.kind)} size={15} color={colors.brandInk} />
                            <Text numberOfLines={1} style={{ flexShrink: 1, ...uiFont.caption, color: theme.colors.text, ...Typography.default('semiBold') }}>{item.label}</Text>
                        </Pressable>
                    ))}
                </View>
            ) : null}
            {/* The card's gap moves inside the fold, so closing ends exactly where the closed card is. */}
            {hasDetails ? (
                <SmoothCollapsible expanded={details} unmountWhenCollapsed style={{ marginTop: -12 }}>
                    <View style={{ paddingTop: 12 }}>
                    <View testID={`specialist-details-${run.id}`} style={{ gap: 10, padding: 12, borderRadius: uiRadius.control, backgroundColor: colors.subtle }}>
                        {run.inputPrompt ? <FoldedText lines={8} color={theme.colors.text}>{run.inputPrompt}</FoldedText> : null}
                        {run.contextSummary ? <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{run.contextSummary}</Text> : null}
                        {decided.map((record) => (
                            <View key={record.id} style={{ gap: 2, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border }}>
                                <Text style={{ ...uiFont.caption, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                    {[record.decision === 'approved' ? t('lmc.specialists.approvedBy', { name: record.resolvedByName ?? '—' }) : t('lmc.specialists.rejectedBy', { name: record.resolvedByName ?? '—' }), record.resolvedAt ? ago(record.resolvedAt) : null].filter(Boolean).join(' · ')}
                                </Text>
                                <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{[record.proposedAction, record.note].filter(Boolean).join(' — ')}</Text>
                            </View>
                        ))}
                    </View>
                    </View>
                </SmoothCollapsible>
            ) : null}
            {asking ? (
                <View style={{ gap: 8 }}>
                    <MissionNotice tone="warning" icon="warning-outline">{t('lmc.specialists.cancelWarning')}</MissionNotice>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        <MissionButton testID={`specialist-cancel-confirm-${run.id}`} kind="danger" label={t('lmc.specialists.cancelConfirm')} busy={cancelling} onPress={() => void cancel()} />
                        <MissionButton label={t('lmc.specialists.keepRunning')} disabled={cancelling} onPress={() => setAsking(false)} />
                    </View>
                </View>
            ) : (hasDetails || run.sessionId || run.canCancel) ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -8, marginVertical: -4 }}>
                    {hasDetails ? <TextAction testID={`specialist-details-toggle-${run.id}`} expanded={details} label={details ? t('lmc.liaison.showLess') : t('lmc.specialists.details')} onPress={() => setDetails(!details)} /> : null}
                    {run.sessionId ? <TextAction testID={`specialist-session-${run.id}`} icon="chatbubble-outline" label={t('lmc.specialists.openSession')} onPress={() => openRunSession(run.sessionId!, onOpenSession)} /> : null}
                    {run.canCancel ? <TextAction testID={`specialist-cancel-${run.id}`} icon="stop-circle-outline" label={t('lmc.specialists.cancelRun')} onPress={() => setAsking(true)} /> : null}
                </View>
            ) : null}
        </View>
    );
}

function Empty({ icon, title, body, action }: { icon: keyof typeof Ionicons.glyphMap; title: string; body?: string; action?: React.ReactNode }) {
    const { theme } = useUnistyles();
    return (
        <View testID="specialists-empty" style={{ alignItems: 'center', gap: 8, paddingVertical: 48, paddingHorizontal: 20 }}>
            <Ionicons name={icon} size={26} color={theme.colors.textSecondary} />
            <Text style={{ ...uiFont.body, color: theme.colors.text, textAlign: 'center', ...Typography.default('semiBold') }}>{title}</Text>
            {body ? <Text style={{ maxWidth: 420, ...uiFont.bodySm, color: theme.colors.textSecondary, textAlign: 'center', ...Typography.default() }}>{body}</Text> : null}
            {action ? <View style={{ marginTop: 8 }}>{action}</View> : null}
        </View>
    );
}

export const SpecialistsHubPane = React.memo(function SpecialistsHubPane({ focusRunId, onOpenSession }: { focusRunId?: string; onOpenSession: OpenSession }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const wide = useWindowDimensions().width >= 860;
    const { specialists, runs, canManage, defaultWebhookTemplate, pendingApprovalsCount, loaded, error } = useSpecialistsStore();
    const [chosen, setView] = React.useState<View_ | null>(focusRunId ? 'ledger' : null);
    const view = chosen ?? (pendingApprovalsCount > 0 ? 'ledger' : 'roster');
    // Opens on what waits, and stays there: an approval given later does not turn the page.
    React.useEffect(() => { if (loaded && chosen === null) setView(view); }, [loaded, chosen, view]);
    const paneMotion = usePaneMotion(view, VIEWS);
    const [filter, setFilter] = React.useState<RunFilter>('all');
    const [scopeFilter, setScopeFilter] = React.useState<RosterScopeFilter>('all');
    const [specialistId, setSpecialistId] = React.useState<string | null>(null);
    const [focusId, setFocusId] = React.useState<string | null>(focusRunId ?? null);
    /** A linked run older than the ledger the server sends. */
    const [linked, setLinked] = React.useState<SpecialistRun | null>(null);
    const scrollRef = React.useRef<ScrollView>(null);
    const asked = React.useRef<string | null>(null);

    React.useEffect(() => {
        if (!focusRunId || !loaded || asked.current === focusRunId) return;
        asked.current = focusRunId;
        setFocusId(focusRunId);
        setView('ledger');
        if (runs.some((run) => run.id === focusRunId)) return;
        fetchSpecialistRun(focusRunId).then(({ run }) => setLinked(run), () => showToast(t('lmc.specialists.errGone'), 'error'));
    }, [focusRunId, loaded, runs]);

    const ledger = React.useMemo(() => (linked && !runs.some((run) => run.id === linked.id) ? [linked, ...runs] : runs), [runs, linked]);
    const scoped = React.useMemo(() => (specialistId === null ? ledger : ledger.filter((run) => run.specialistId === specialistId)), [ledger, specialistId]);
    const shown = React.useMemo(() => arrangeRuns(ledger, filter, specialistId, focusId), [ledger, filter, specialistId, focusId]);
    const count = (key: RunFilter) => scoped.filter((run) => matchesRunFilter(run, key)).length;
    const publicCount = React.useMemo(() => specialists.filter((item) => specialistAccessScope(item) === 'public').length, [specialists]);
    const exclusiveCount = specialists.length - publicCount;
    const visibleRoster = React.useMemo(
        () => (scopeFilter === 'all' ? specialists : specialists.filter((item) => specialistAccessScope(item) === scopeFilter)),
        [specialists, scopeFilter],
    );
    const scopeName = specialistId === null ? null : specialists.find((item) => item.id === specialistId)?.name ?? ledger.find((run) => run.specialistId === specialistId)?.specialistName ?? specialistId;

    const show = (next: View_) => { setView(next); scrollRef.current?.scrollTo({ y: 0, animated: false }); };
    const showRun = (run: SpecialistRun) => {
        setFilter('all');
        setSpecialistId(null);
        setFocusId(run.id);
        show('ledger');
        if (run.status === 'failed') { showToast(t('lmc.specialists.startFailed'), 'error'); return; }
        const sessionId = run.sessionId;
        showToast(t('lmc.specialists.dispatchedToast', { name: run.specialistName }), 'success', sessionId ? { label: t('lmc.specialists.openRunSession'), onPress: () => openRunSession(sessionId, onOpenSession) } : undefined);
    };
    const create = (testID: string) => <MissionButton testID={testID} kind="primary" icon="add" label={t('lmc.specialists.create')} onPress={() => openSpecialistEditor(null, defaultWebhookTemplate)} />;

    return (
        <View testID="specialists-hub" style={{ flex: 1, minHeight: 0 }}>
            <ScrollView ref={scrollRef} style={[{ flex: 1 }, Platform.OS === 'web' && uiStableGutter]} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingTop: 6, gap: 14 }}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <SettingsSegmentedControl
                        testID="specialists-view"
                        testIDPrefix="specialists-view"
                        role="tab"
                        size={wide ? 'md' : 'sm'}
                        value={view}
                        onChange={show}
                        options={[
                            { value: 'roster', label: t('lmc.specialists.roster') },
                            { value: 'ledger', label: t('lmc.specialists.ledger'), ...(pendingApprovalsCount > 0 ? { count: pendingApprovalsCount } : {}) },
                        ]}
                    />
                    {view === 'roster' && canManage && specialists.length > 0 ? create('specialist-create') : null}
                </View>
                <View key={view} testID={`specialists-pane-${view}`} {...paneMotion} style={{ gap: 14 }}>
                {view === 'ledger' ? (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                        {([['all', t('lmc.specialists.filterAll')], ['mine', t('lmc.specialists.filterMine')], ['running', t('lmc.specialists.statusRunning')], ['done', t('lmc.specialists.statusDone')]] as const).map(([key, label]) => {
                            const active = filter === key;
                            const total = count(key);
                            return (
                                <Pressable key={key} testID={`specialists-filter-${key}`} accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{ checked: active }} aria-checked={active} onPress={() => setFilter(key)}
                                    style={{ flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 32, paddingHorizontal: 12, borderRadius: uiRadius.pill, borderWidth: 1, borderColor: active ? colors.brandInk : colors.border, backgroundColor: active ? colors.brandSoft : 'transparent' }}>
                                    <Text style={{ ...uiFont.caption, color: active ? colors.brandInk : theme.colors.text, ...Typography.default('semiBold') }}>{label}</Text>
                                    {key !== 'all' && total > 0 ? <Text style={{ ...uiFont.caption, color: active ? colors.brandInk : theme.colors.textSecondary, ...Typography.default() }}>{total}</Text> : null}
                                </Pressable>
                            );
                        })}
                        {scopeName ? (
                            <Pressable testID="specialists-scope-clear" accessibilityRole="button" accessibilityLabel={t('lmc.specialists.clearScope', { name: scopeName })} onPress={() => setSpecialistId(null)} style={{ flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 32, maxWidth: '100%', paddingLeft: 12, paddingRight: 9, borderRadius: uiRadius.pill, backgroundColor: colors.subtle }}>
                                <Text numberOfLines={1} style={{ flexShrink: 1, ...uiFont.caption, color: theme.colors.text, ...Typography.default() }}>{scopeName}</Text>
                                <Ionicons name="close" size={13} color={theme.colors.textSecondary} />
                            </Pressable>
                        ) : null}
                    </View>
                ) : null}
                {error ? (
                    <View testID="specialists-error" style={{ gap: 8, alignItems: 'flex-start' }}>
                        <MissionNotice tone="danger" icon="alert-circle-outline">{error}</MissionNotice>
                        <MissionButton label={t('common.retry')} onPress={() => void refreshSpecialists({ force: true })} />
                    </View>
                ) : null}
                {!loaded ? (error ? null : <ActivityIndicator style={{ paddingVertical: 40 }} color={theme.colors.textSecondary} />)
                    : view === 'roster' ? (
                        specialists.length === 0 ? <Empty icon="sparkles-outline" title={t('lmc.specialists.emptyRoster')} body={canManage ? t('lmc.specialists.emptyRosterAdmin') : t('lmc.specialists.emptyRosterMember')} action={canManage ? create('specialist-create-first') : undefined} /> : (
                            <View style={{ gap: 12 }}>
                                <View testID="specialists-scope-filters" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                                    {([
                                        ['all', t('lmc.specialists.filterAll'), specialists.length],
                                        ['public', t('lmc.specialists.scopePublic'), publicCount],
                                        ['exclusive', t('lmc.specialists.scopeExclusive'), exclusiveCount],
                                    ] as const).map(([key, label, total]) => {
                                        const active = scopeFilter === key;
                                        return (
                                            <Pressable
                                                key={key}
                                                testID={`specialists-scope-filter-${key}`}
                                                accessibilityRole="radio"
                                                accessibilityLabel={label}
                                                accessibilityState={{ checked: active }}
                                                aria-checked={active}
                                                onPress={() => setScopeFilter(key)}
                                                style={{ flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 32, paddingHorizontal: 12, borderRadius: uiRadius.pill, borderWidth: 1, borderColor: active ? colors.brandInk : colors.border, backgroundColor: active ? colors.brandSoft : 'transparent' }}
                                            >
                                                <Text style={{ ...uiFont.caption, color: active ? colors.brandInk : theme.colors.text, ...Typography.default('semiBold') }}>{label}</Text>
                                                <Text style={{ ...uiFont.caption, color: active ? colors.brandInk : theme.colors.textSecondary, ...Typography.default() }}>{total}</Text>
                                            </Pressable>
                                        );
                                    })}
                                </View>
                                {visibleRoster.length === 0 ? (
                                    <Empty
                                        icon={scopeFilter === 'exclusive' ? 'lock-closed-outline' : 'people-outline'}
                                        title={scopeFilter === 'exclusive' ? t('lmc.specialists.emptyExclusiveRoster') : t('lmc.specialists.emptyPublicRoster')}
                                        body={scopeFilter === 'exclusive' ? t('lmc.specialists.emptyExclusiveRosterHint') : undefined}
                                    />
                                ) : (
                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                                        {visibleRoster.map((specialist) => <RosterCard key={specialist.id} specialist={specialist} half={wide} defaultTemplate={defaultWebhookTemplate} onRun={showRun} onLedger={(id) => { setSpecialistId(id); setFilter('all'); show('ledger'); }} />)}
                                    </View>
                                )}
                            </View>
                        )
                    ) : shown.length === 0 ? <Empty icon={filter === 'mine' ? 'checkmark-done-outline' : 'receipt-outline'} title={filter === 'mine' ? t('lmc.specialists.emptyMine') : filter === 'all' && specialistId === null ? t('lmc.specialists.emptyLedger') : t('lmc.specialists.emptyFilter')} />
                        : shown.map((run) => <RunCard key={run.id} run={run} specialist={specialists.find((item) => item.id === run.specialistId)} focused={run.id === focusId} onOpenSession={onOpenSession} onRun={showRun} />)}
                </View>
            </ScrollView>
        </View>
    );
});
