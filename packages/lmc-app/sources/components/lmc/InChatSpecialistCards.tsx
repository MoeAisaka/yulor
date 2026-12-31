import * as React from 'react';
import { View } from 'react-native';
import { create } from 'zustand';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { EdgePressable } from '@/components/EdgePressable';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { PROCESS_CONTENT_INSET, PROCESS_SURFACE_FRAME } from '@/components/processSurface';
import { Text } from '@/components/StyledText';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { useNavigateToSession } from '@/hooks/useNavigateToSession';
import { awaitsMe, decideSpecialistRun, fetchSpecialistRun, useSpecialistsRoster, type SpecialistRun } from '@/sync/apiSpecialists';
import { t } from '@/text';
import type { SpecialistCard } from '@/utils/lmc/specialistMessage';
import { quietPillTones } from './quietPill';
import { MissionBadge, MissionButton } from './missionUi';
import { showToast } from './Toast';
import { badgeOfSpecialist, type CyberBadge } from './specialists/cyberBadgeModel';
import { CyberEmployeeAvatarWithBadge, openCyberEmployeeBadge } from './specialists/CyberEmployeeBadgeCard';
import { activeTriggers, runStatusView, specialistErrorText } from './specialists/specialistsModel';
import { openDeliverable, openRunSession } from './specialists/openDeliverable';

/**
 * Answers on their way or already given, plus a failure revision per run and approval. Kept outside the card,
 * which forgets everything when it is folded or scrolled away, so one approval is never answered twice and a
 * failed submit invalidates every mounted copy's pre-failure snapshot until it refetches.
 */
type AnswerState = { status?: 'sending' | 'given'; epoch: number };
const useAnswers = create<Record<string, AnswerState | undefined>>(() => ({}));

/** `run` must be fresh from the server. `onSettled` hears of every answer, taken or refused, so the caller can drop it. */
function Approval({ item, run, onSettled }: { item: SpecialistCard; run: SpecialistRun; onSettled: (decided: boolean) => void }) {
    const approval = run.pendingApproval;
    const key = `${run.id}:${approval?.id}`;
    const answer = useAnswers((state) => state[key]?.status);
    // A receipt that does not say which approval it is about cannot be answered from here, only from the run itself.
    if (!approval || !item.approvalId || item.approvalId !== approval.id || run.id !== item.runId || !awaitsMe(run) || answer === 'given') return null;
    const busy = answer === 'sending';
    const decide = async (decision: 'approve' | 'reject') => {
        if (useAnswers.getState()[key]?.status) return;
        useAnswers.setState((state) => ({ [key]: { status: 'sending', epoch: state[key]?.epoch ?? 0 } }));
        try {
            const { deliveryWarning } = await decideSpecialistRun(run.id, { approvalId: approval.id, decision });
            useAnswers.setState((state) => ({ [key]: { status: 'given', epoch: state[key]?.epoch ?? 0 } }));
            if (deliveryWarning) showToast(t('lmc.specialists.approvedNotDelivered'), 'info');
            else showToast(decision === 'approve' ? t('lmc.specialists.approvedToast') : t('lmc.specialists.rejectedToast'), 'success');
            onSettled(true);
        } catch (e) {
            // Bump the failure epoch so any remounted card holding a pre-failure snapshot drops its buttons and refetches.
            useAnswers.setState((state) => ({ [key]: { status: undefined, epoch: (state[key]?.epoch ?? 0) + 1 } }));
            showToast(specialistErrorText(e), 'error');
            onSettled(false);
        }
    };
    return <View style={{ gap: 8 }}>
        <Text selectable>{approval.reason}{'\n'}{approval.proposedAction}</Text>
        <View style={{ flexDirection: 'row', gap: 8 }}>
            <MissionButton label={t('lmc.specialists.approve')} disabled={busy} onPress={() => void decide('approve')} />
            <MissionButton label={t('lmc.specialists.reject')} disabled={busy} onPress={() => void decide('reject')} />
        </View>
    </View>;
}

const AVATAR = 42;
/** Inside the 1 px border, so the avatar and the chevron keep the distances of the other process cards. */
const AVATAR_LEFT = PROCESS_SURFACE_FRAME.paddingHorizontal - 1;
const INSET_RIGHT = PROCESS_CONTENT_INSET - 1;
const INNER_RADIUS = PROCESS_SURFACE_FRAME.borderRadius - 1;

export const InChatSpecialistCard = React.memo(function InChatSpecialistCard({ item }: { item: SpecialistCard }) {
    const { theme } = useUnistyles();
    const tones = quietPillTones(theme);
    const navigate = useNavigateToSession();
    const [expanded, toggle] = React.useReducer(v => !v, false);
    const [run, setRun] = React.useState<SpecialistRun | null>(null);
    const approvalKey = item.runId && item.approvalId ? `${item.runId}:${item.approvalId}` : '';
    const failEpoch = useAnswers((state) => (approvalKey ? state[approvalKey]?.epoch ?? 0 : 0));
    /** The run an answer may be given on: only while this opening's own post-failure refresh has succeeded. */
    const [fresh, setFresh] = React.useState<{ run: SpecialistRun; epoch: number } | null>(null);
    const roster = useSpecialistsRoster();
    React.useEffect(() => {
        if (!expanded || !item.runId || (item.sessionId && item.status !== 'needs_approval')) return;
        let alive = true;
        const fetchEpoch = failEpoch;
        setFresh(null);
        void fetchSpecialistRun(item.runId).then(({ run }) => {
            const currentEpoch = approvalKey ? (useAnswers.getState()[approvalKey]?.epoch ?? 0) : 0;
            if (alive && currentEpoch === fetchEpoch) {
                setRun(run);
                setFresh({ run, epoch: fetchEpoch });
            }
        }).catch(() => { if (alive) setFresh(null); });
        return () => { alive = false; setFresh(null); };
    }, [item.runId, item.sessionId, item.status, expanded, approvalKey, failEpoch]);
    const settled = () => { setFresh(null); };
    const freshRun = fresh && fresh.epoch === failEpoch ? fresh.run : null;
    const spec = roster.find(s => s.id === (item.specialistId || run?.specialistId));
    const name = spec?.name || item.specialistName || item.specialistId || t('lmc.staffBadge.title');
    const status = runStatusView(item.status);
    const state: CyberBadge['status'] = { tone: item.status === 'failed' || item.status === 'needs_approval' ? 'attention' : 'active', label: status.label };
    const badge: CyberBadge = spec ? badgeOfSpecialist(spec, state, activeTriggers(spec)) : {
        id: item.specialistId || item.runId, name, avatarUrl: item.avatarUrl, badgeNumber: item.badgeNumber,
        subtitle: t('lmc.staffBadge.title'), role: item.title, status: state, facts: [],
    };
    const session = item.sessionId || run?.sessionId;
    const reports = run?.deliverables.length ? run.deliverables : item.deliverables;
    const preview = item.summary.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*#`>]+/g, '').replace(/\s+/g, ' ').trim();
    const link = { color: theme.colors.text, fontSize: 13, lineHeight: 24 };
    return <View testID="specialist-card" style={{ ...PROCESS_SURFACE_FRAME, paddingHorizontal: 0, minWidth: 0, overflow: 'hidden', backgroundColor: tones.fill, borderColor: tones.line, borderWidth: 1 }}>
        <View>
            <EdgePressable testID="specialist-card-toggle" tint={tones.hover} accessibilityRole="button" accessibilityState={{ expanded }} aria-expanded={expanded} onPress={toggle}
                style={{
                    minHeight: AVATAR + 28, justifyContent: 'center', gap: 4, paddingVertical: 12,
                    paddingLeft: AVATAR_LEFT + AVATAR + 17, paddingRight: INSET_RIGHT,
                    borderTopLeftRadius: INNER_RADIUS, borderTopRightRadius: INNER_RADIUS,
                    borderBottomLeftRadius: expanded ? 0 : INNER_RADIUS, borderBottomRightRadius: expanded ? 0 : INNER_RADIUS,
                }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                    <Text numberOfLines={1} style={{ maxWidth: '35%', color: tones.ink, fontWeight: '600', fontSize: 14 }}>{name}</Text>
                    <MissionBadge tone={status.tone} label={item.dispatch && item.status === 'queued' ? t('lmc.specialists.sentTask') : status.label} />
                    <Text numberOfLines={1} style={{ flex: 1, color: tones.ink, fontSize: 13 }}>{item.title}</Text>
                    <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={14} color={tones.mute} />
                </View>
                {!expanded && <Text numberOfLines={1} style={{ fontSize: 13, color: tones.mute }}>{preview || reports[0]?.label || status.label}</Text>}
            </EdgePressable>
            {/* Lies over the row rather than in it: a press on the portrait opens the badge and never reaches the toggle. */}
            <View testID="specialist-card-avatar" pointerEvents="box-none" style={{ position: 'absolute', left: AVATAR_LEFT, top: 0, bottom: 0, justifyContent: 'center' }}>
                <CyberEmployeeAvatarWithBadge id={badge.id} name={name} avatarUrl={badge.avatarUrl} size={AVATAR}
                    onOpen={() => openCyberEmployeeBadge({ ...badge, flipPortrait: true })} />
            </View>
        </View>
        {expanded && <View testID="specialist-card-body" style={{ gap: 8, borderTopWidth: 1, borderColor: tones.line, paddingTop: 10, paddingBottom: 12, paddingHorizontal: AVATAR_LEFT }}>
            <Text selectable style={{ color: tones.ink, fontWeight: '600' }}>{item.title}</Text>
            <MarkdownView markdown={item.summary} allowInteractive={false} allowRecommendations={false} allowHtmlImg={false} />
            {reports.map((report, i) => <Pressable key={i} accessibilityRole="link" style={{ borderRadius: 8, alignSelf: 'flex-start' }} onPress={() => openDeliverable(report, navigate)}>
                <Text style={link}>{t('lmc.specialists.openReport')} ↗　{report.label}</Text>
            </Pressable>)}
            {session && <Pressable accessibilityRole="link" style={{ borderRadius: 8, alignSelf: 'flex-start' }} onPress={() => openRunSession(session, navigate)}>
                <Text style={link}>{t('lmc.specialists.viewStaffSession')} ↗</Text>
            </Pressable>}
            {item.status === 'needs_approval' && freshRun && <Approval item={item} run={freshRun} onSettled={settled} />}
        </View>}
    </View>;
});
