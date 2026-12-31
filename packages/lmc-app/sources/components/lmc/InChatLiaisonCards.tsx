/** Colleague AI liaison inside the chat it belongs to: what came in, what was asked, and what waits for this person. */
import * as React from 'react';
import { Image, Platform, StyleSheet, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { EdgePressable } from '@/components/EdgePressable';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { PROCESS_SURFACE_FRAME } from '@/components/processSurface';
import { MessageCopyButton } from '@/components/MessageCopyButton';
import { Text } from '@/components/StyledText';
import { BusySlot } from '@/components/ui/BusySlot';
import { uiFont } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import {
    LIAISON_LIMITS,
    cancelLiaison,
    decideLiaison,
    useLiaisonPendingCount,
    useLiaisonRequest,
    useLiaisonStore,
    type LiaisonRequest,
} from '@/sync/apiLiaison';
import { getColleagueNameDirectory, prefetchCollaborationMentions, resolveColleagueDisplayName, subscribeCollaborationMentions } from '@/sync/collaborationMentionStore';
import { useAllSessions, useSession, useSetting } from '@/sync/storage';
import { getDateLocale, t } from '@/text';
import {
    isEligibleLiaisonSession,
    selectPendingLiaisonsForSession,
    type LiaisonToolCallView,
    type LiaisonTranscriptItem,
    type SessionPendingLiaison,
} from '@/utils/lmc/liaisonMessage';
import { FoldedText, LiaisonLinkText, LiaisonReportButtons, isLiaisonOpen, liaisonAnswerLabel, liaisonErrorText, liaisonStatusView } from './liaisonUi';
import { extractLiaisonResourceIds } from './liaisonLinks';
import { MissionBadge, MissionButton } from './missionUi';
import { quietPillTones } from './quietPill';
import { SmoothChevron, SmoothCollapsible } from './SmoothCollapsible';
import { showToast } from './Toast';

const HAIRLINE = Platform.OS === 'web' ? 1 : StyleSheet.hairlineWidth;
const NO_IDS: readonly string[] = [];
/** What the runner writes when there was no answer to pass on; the line itself already says so. */
const STOCK_BODY = /^(?:Colleague declined this request\.|This liaison request expired without a reply\.|\(empty reply\))$/;

const caption = (color: string, strong = false) => ({ ...uiFont.caption, color, ...Typography.default(strong ? 'semiBold' : undefined) });

function InlinePersonAvatar({ name, avatarUrl, size = 18 }: { name: string; avatarUrl?: string | null; size?: number }) {
    const [failed, setFailed] = React.useState(false);
    const { theme } = useUnistyles();
    const tones = quietPillTones(theme);
    const radius = Math.round(size / 2);
    if (avatarUrl && !failed) {
        return (
            <Image
                source={{ uri: avatarUrl }}
                onError={() => setFailed(true)}
                accessibilityIgnoresInvertColors
                style={{ width: size, height: size, borderRadius: radius, flexShrink: 0, backgroundColor: tones.line }}
            />
        );
    }
    return (
        <View style={{ width: size, height: size, borderRadius: radius, flexShrink: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: tones.line }}>
            <Text style={{ fontSize: Math.max(9, Math.round(size * 0.54)), lineHeight: size, color: tones.ink, ...Typography.default('semiBold') }}>
                {Array.from((name || '?').trim())[0]?.toUpperCase() ?? '?'}
            </Text>
        </View>
    );
}

/** The colleague's own name, also in chats that were written with a sign-in name. */
function useColleagueName(raw: string): string {
    const colleagues = React.useSyncExternalStore(subscribeCollaborationMentions, getColleagueNameDirectory, getColleagueNameDirectory);
    const unknown = colleagues.length === 0;
    React.useEffect(() => { if (raw && unknown) prefetchCollaborationMentions(); }, [raw, unknown]);
    return React.useMemo(() => resolveColleagueDisplayName(raw, colleagues), [raw, colleagues]);
}

function dividerView(item: LiaisonTranscriptItem, colleague: string): { label: string; body: string; context: string | null; source: string | null } {
    // The department waits inside, so that on a phone the line still says whether this is a question or a reply.
    const name = colleague.replace(/\s+\([^()]*\)$/, '') || t('lmc.liaison.policyTitle');
    if (item.kind === 'inbound') {
        return {
            label: t(item.mode === 'readonly_query' ? 'lmc.liaison.questionFrom' : 'lmc.liaison.requestFrom', { name }),
            body: item.question || item.subject,
            context: item.context,
            source: null,
        };
    }
    const body = STOCK_BODY.test(item.body) ? '' : item.body;
    if (item.outcome === 'declined') return { label: t('lmc.liaison.declinedBy', { name }), body, context: null, source: null };
    if (item.outcome === 'expired') return { label: t('lmc.liaison.noReplyFrom', { name }), body, context: null, source: null };
    const source = item.sourceLabel === 'out-of-office read-only proxy reply' ? liaisonAnswerLabel('ai_ooo_readonly')
        : item.sourceLabel === 'auto read-only AI reply' ? liaisonAnswerLabel('ai_auto_readonly')
        : item.sourceLabel === 'owner-approved AI reply' ? liaisonAnswerLabel('ai_owner_approved')
            : item.sourceLabel === 'direct human reply' ? liaisonAnswerLabel('owner_manual') : null;
    return { label: t('lmc.liaison.replyFrom', { name }), body, context: null, source };
}

/** Where a colleague's question or answer reached the chat. It opens to their words, never to the runner's framing. */
export const InChatLiaisonDivider = React.memo(function InChatLiaisonDivider({ item, createdAt }: { item: LiaisonTranscriptItem; createdAt: number }) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const tones = quietPillTones(theme);
    const colleague = useColleagueName(item.colleague);
    const { label, body, context, source } = dividerView(item, colleague);
    const date = new Date(createdAt);
    const time = Number.isFinite(date.getTime()) ? date.toLocaleTimeString(getDateLocale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : null;
    const ink = caption(tones.mute);
    const rule = <View style={{ flex: 1, minWidth: 12, height: StyleSheet.hairlineWidth, backgroundColor: tones.line }} />;
    const copy = [body, context ? `${t('lmc.liaison.context')}\n${context}` : null].filter(Boolean).join('\n\n');
    return (
        <View testID="liaison-divider" style={{ marginHorizontal: 16, paddingVertical: 10, gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                {rule}
                <Pressable
                    testID="liaison-divider-toggle"
                    accessibilityRole="button"
                    accessibilityState={{ expanded: open }}
                    aria-expanded={open}
                    accessibilityLabel={[label, item.subject, time].filter(Boolean).join(' · ')}
                    disabled={!body}
                    hitSlop={{ top: 8, bottom: 8 }}
                    onPress={() => setOpen((current) => !current)}
                    style={({ pressed }) => ({ flexShrink: 1, minWidth: 0, maxWidth: '86%', minHeight: 28, paddingHorizontal: 11, borderRadius: 14, borderWidth: HAIRLINE, borderColor: tones.line, backgroundColor: tones.fill, flexDirection: 'row', alignItems: 'center', gap: 5, opacity: pressed ? 0.75 : 1 })}
                >
                    <Ionicons name={item.kind === 'inbound' ? 'people-outline' : 'return-down-back-outline'} size={14} color={tones.mute} />
                    <Text testID="liaison-divider-label" numberOfLines={1} style={{ ...ink, flexShrink: 1, minWidth: 0 }}>{label}</Text>
                    {item.subject ? <Text testID="liaison-divider-subject" numberOfLines={1} style={{ ...ink, flexShrink: 2, minWidth: 0, color: tones.ink }}>{`· ${item.subject}`}</Text> : null}
                    {time ? <Text numberOfLines={1} style={{ ...ink, flexShrink: 0, fontVariant: ['tabular-nums'] }}>{`· ${time}`}</Text> : null}
                    {body ? <SmoothChevron expanded={open} mode="down-up" size={12} color={tones.mute} /> : null}
                </Pressable>
                {rule}
            </View>
            <SmoothCollapsible expanded={open} unmountWhenCollapsed>
                <View testID="liaison-divider-body" style={{ borderWidth: HAIRLINE, borderColor: tones.line, backgroundColor: tones.fill, borderRadius: 12, paddingVertical: 10, paddingLeft: 14, paddingRight: 8, flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
                    <View style={{ flex: 1, minWidth: 0, gap: 8 }}>
                        <LiaisonLinkText color={tones.ink}>{body}</LiaisonLinkText>
                        {context ? (
                            <View style={{ gap: 2 }}>
                                <Text style={caption(tones.mute, true)}>{t('lmc.liaison.context')}</Text>
                                <LiaisonLinkText color={tones.ink}>{context}</LiaisonLinkText>
                            </View>
                        ) : null}
                        {extractLiaisonResourceIds([body, context], 1).length > 0 ? (
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                <LiaisonReportButtons fields={[body, context]} testIDPrefix="liaison-divider" />
                            </View>
                        ) : null}
                        {colleague || source ? <Text testID="liaison-divider-source" style={ink}>{[colleague, source].filter(Boolean).join(' · ')}</Text> : null}
                    </View>
                    <MessageCopyButton compact text={copy} style={{ alignSelf: 'flex-start' }} />
                </View>
            </SmoothCollapsible>
        </View>
    );
});

/** Requests seen to their end need no more watching. The account is part of the key. */
const settled = new Map<string, LiaisonRequest>();
const SETTLED_LIMIT = 200;

/** One question this chat sent to a colleague, from sending to the answer. */
export const InChatLiaisonCallCard = React.memo(function InChatLiaisonCallCard({ call, running, sessionId }: { call: LiaisonToolCallView; running: boolean; sessionId: string }) {
    const { theme } = useUnistyles();
    const tones = quietPillTones(theme);
    const { accountId, canUseTeamLiaison } = useCurrentLmcAccount();
    // Someone else's chat holds someone else's request, which this account cannot look up or cancel.
    const own = !useSession(sessionId)?.shared && canUseTeamLiaison;
    const key = call.requestId ? `${accountId ?? ''}:${call.requestId}` : null;
    const done = key ? settled.get(key) ?? null : null;
    const live = useLiaisonRequest(call.requestId, own && !done);
    const request = done ?? live;
    const [open, setOpen] = React.useState(false);
    const [cancelling, setCancelling] = React.useState(false);
    React.useEffect(() => {
        if (!key || !live || isLiaisonOpen(live.status)) return;
        if (settled.size >= SETTLED_LIMIT) settled.delete(settled.keys().next().value!);
        settled.set(key, live);
    }, [key, live]);

    const status = request?.status ?? call.status;
    const failed = !status && !running && Boolean(call.errorText);
    const waiting = isLiaisonOpen(status);
    const resolvedTo = useColleagueName(request?.toDisplayName ?? call.toDisplayName ?? '');
    const deptMatch = resolvedTo.match(/\s+\(([^()]+)\)$/);
    const name = (deptMatch ? resolvedTo.slice(0, deptMatch.index) : resolvedTo) || null;
    const department = request?.toDepartment ?? call.toDepartment ?? deptMatch?.[1] ?? null;
    const answer = request?.answer ?? call.answer;
    const subject = call.subject || request?.subject || '';
    const question = call.question || request?.question || '';
    const digest = waiting ? request?.fallbackDigest : null;
    const kind = t(call.kind === 'coordinate' ? 'lmc.liaison.kindCoordinate' : 'lmc.liaison.kindReadonly');
    const title = [kind, name ? t('lmc.liaison.to', { name }) : null, department].filter(Boolean).join(' · ');
    const state = status ? liaisonStatusView(status).label : running ? t('lmc.liaison.sending') : failed ? t('lmc.liaison.sendFailed') : null;
    const icon = failed ? 'alert-circle-outline' : status === 'answered' ? 'checkmark-circle-outline' : status && !waiting ? 'remove-circle-outline' : 'time-outline';
    // While it waits, the question is what there is to read; afterwards the answer is.
    const folds = !waiting && !running && Boolean(question) && question !== subject;
    const cancel = async () => {
        if (!call.requestId || cancelling) return;
        setCancelling(true);
        try {
            await cancelLiaison(call.requestId);
        } catch (failure) {
            showToast(liaisonErrorText(failure), 'error');
        } finally {
            setCancelling(false);
        }
    };
    const asked = question && question !== subject ? <FoldedText testID="liaison-call-question" lines={2} color={tones.mute} actionColor={tones.ink}>{question}</FoldedText> : null;
    const hasReports = extractLiaisonResourceIds([subject, question, answer, digest], 1).length > 0;
    const cancellable = waiting && own && Boolean(call.requestId);
    const hasBody = Boolean((folds ? open : asked) || failed || answer || digest || hasReports || cancellable);
    return (
        <View testID="liaison-call" style={{ marginVertical: 6, borderRadius: PROCESS_SURFACE_FRAME.borderRadius, overflow: 'hidden', borderWidth: HAIRLINE, borderColor: tones.line, backgroundColor: tones.fill }}>
            <EdgePressable
                testID="liaison-call-toggle"
                tint={tones.hover}
                accessibilityRole={folds ? 'button' : undefined}
                accessibilityState={folds ? { expanded: open } : undefined}
                aria-expanded={folds ? open : undefined}
                accessibilityLabel={[title, subject, state].filter(Boolean).join(', ')}
                disabled={!folds}
                onPress={() => setOpen((current) => !current)}
                style={{ gap: 2, paddingHorizontal: PROCESS_SURFACE_FRAME.paddingHorizontal, paddingTop: 11, paddingBottom: hasBody ? 6 : 11 }}
            >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    {name ? <InlinePersonAvatar name={name} avatarUrl={request?.toAvatarUrl} size={18} /> : null}
                    <Text testID="liaison-call-title" numberOfLines={1} style={{ ...caption(tones.mute), flex: 1, minWidth: 0 }}>{title}</Text>
                    {state ? (
                        <View accessibilityLiveRegion="polite" style={{ flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                            <Ionicons name={icon} size={14} color={tones.mute} />
                            <Text testID="liaison-call-status" numberOfLines={1} style={caption(tones.mute, true)}>{state}</Text>
                        </View>
                    ) : null}
                    {folds ? <SmoothChevron expanded={open} mode="down-up" size={12} color={tones.mute} /> : null}
                </View>
                {subject ? <Text testID="liaison-call-subject" numberOfLines={2} style={{ ...uiFont.body, color: tones.ink, ...Typography.default('semiBold') }}>{subject}</Text> : null}
            </EdgePressable>
            <View style={{ gap: 6, paddingHorizontal: PROCESS_SURFACE_FRAME.paddingHorizontal, paddingBottom: hasBody ? 11 : 0 }}>
                {folds ? <SmoothCollapsible expanded={open} unmountWhenCollapsed>{asked}</SmoothCollapsible> : asked}
                {failed ? <FoldedText testID="liaison-call-error" lines={2} color={tones.ink} actionColor={tones.ink}>{call.errorText!}</FoldedText> : null}
                {answer ? (
                    <View style={{ gap: 2 }}>
                        <Text style={caption(tones.mute)}>{liaisonAnswerLabel(request?.answerSource ?? call.answerSource)}</Text>
                        <FoldedText testID="liaison-call-answer" lines={3} color={tones.ink} actionColor={tones.ink}>{answer}</FoldedText>
                    </View>
                ) : digest ? (
                    <View style={{ gap: 2 }}>
                        <Text style={caption(tones.mute)}>{t('lmc.liaison.digest')}</Text>
                        <FoldedText lines={2} color={tones.ink} actionColor={tones.ink}>{digest}</FoldedText>
                    </View>
                ) : null}
                {hasReports ? (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, paddingTop: 2 }}>
                        <LiaisonReportButtons fields={[subject, question, answer, digest]} testIDPrefix="liaison-call" />
                    </View>
                ) : null}
                {cancellable ? (
                    <Pressable
                        testID="liaison-call-cancel"
                        accessibilityRole="button"
                        accessibilityState={{ disabled: cancelling, busy: cancelling }}
                        disabled={cancelling}
                        onPress={() => void cancel()}
                        hitSlop={{ top: 6, bottom: 8 }}
                        style={({ pressed }) => ({ alignSelf: 'flex-start', marginLeft: -6, paddingHorizontal: 6, minHeight: 28, borderRadius: 8, flexDirection: 'row', alignItems: 'center', gap: 6, opacity: pressed ? 0.7 : 1 })}
                    >
                        <BusySlot busy={cancelling} color={tones.ink}><Text style={caption(tones.ink, true)}>{t('lmc.liaison.cancelRequest')}</Text></BusySlot>
                    </Pressable>
                ) : null}
            </View>
        </View>
    );
});

/** Words not yet sent, by request: they outlast a chat switch, a lost connection and a refusal. */
const drafts = new Map<string, string>();

/**
 * Colleague requests that wait for this person, answered from the chat on screen. Until one waits, it
 * only reads the figure that the automation button already keeps.
 */
export const SessionLiaisonApprovalBar = React.memo(function SessionLiaisonApprovalBar({ sessionId, maxWidth }: { sessionId: string; maxWidth?: number | string }) {
    const { canUseTeamLiaison } = useCurrentLmcAccount();
    const session = useSession(sessionId);
    const lockedSessionIds = useSetting('lockedSessionIds') ?? NO_IDS;
    const eligible = canUseTeamLiaison && isEligibleLiaisonSession(session, lockedSessionIds);
    const count = useLiaisonPendingCount(eligible);
    /** One that ended elsewhere while a reply was being written here. It stays until it is put away. */
    const [held, setHeld] = React.useState<SessionPendingLiaison | null>(null);
    if (!eligible || (count === 0 && !held)) return null;
    return <WaitingRequests key={sessionId} sessionId={sessionId} maxWidth={maxWidth} held={held} onHold={setHeld} />;
});

function WaitingRequests({ sessionId, maxWidth, held, onHold }: { sessionId: string; maxWidth?: number | string; held: SessionPendingLiaison | null; onHold: (item: SessionPendingLiaison | null) => void }) {
    const { incoming } = useLiaisonStore(true);
    const session = useSession(sessionId);
    const allSessions = useAllSessions();
    const lockedSessionIds = useSetting('lockedSessionIds') ?? NO_IDS;
    const waiting = React.useMemo(
        () => selectPendingLiaisonsForSession({ incoming, session, allSessions, lockedSessionIds }),
        [incoming, session, allSessions, lockedSessionIds],
    );
    // A newer request never takes the place of the one being read or answered.
    const shownId = React.useRef<string | null>(null);
    const current = waiting.find((item) => item.request.id === shownId.current) ?? held ?? waiting[0] ?? null;
    const currentId = current?.request.id ?? null;
    React.useEffect(() => { shownId.current = currentId; }, [currentId]);
    if (!current) return null;
    const more = waiting.filter((item) => item !== current).length;
    return <ApprovalCard key={current.request.id} item={current} more={more} sessionId={sessionId} maxWidth={maxWidth} onHold={onHold} />;
}

function ApprovalCard({ item, more, sessionId, maxWidth, onHold }: { item: SessionPendingLiaison; more: number; sessionId: string; maxWidth?: number | string; onHold: (item: SessionPendingLiaison | null) => void }) {
    const { theme } = useUnistyles();
    const tones = quietPillTones(theme);
    const { request } = item;
    const [message, setMessage] = React.useState(() => drafts.get(request.id) ?? '');
    const [replying, setReplying] = React.useState(() => message.length > 0);
    const [busy, setBusy] = React.useState<'approve_ai' | 'manual_reply' | 'decline' | null>(null);
    const [error, setError] = React.useState<string | null>(null);
    const [ended, setEnded] = React.useState(false);
    const text = message.trim();
    const write = (next: string) => {
        setMessage(next);
        if (next) drafts.set(request.id, next);
        else drafts.delete(request.id);
    };
    const leave = () => { drafts.delete(request.id); onHold(null); };
    const decide = async (decision: 'approve_ai' | 'manual_reply' | 'decline') => {
        if (busy || (decision === 'manual_reply' && !text)) return;
        setBusy(decision);
        setError(null);
        // Kept in place while the lists refresh, which may take the request out of them.
        if (text) onHold(item);
        try {
            await decideLiaison(request.id, {
                decision,
                ...(decision === 'approve_ai' ? { targetSessionId: sessionId } : decision === 'manual_reply' ? { message: text } : {}),
            });
            showToast(t(decision === 'approve_ai' ? 'lmc.liaison.doneApproved' : decision === 'decline' ? 'lmc.liaison.doneDeclined' : 'lmc.liaison.doneReplied'), 'success');
            leave();
        } catch (failure) {
            const reason = liaisonErrorText(failure);
            const over = (failure as { code?: string } | null)?.code === 'already_resolved';
            setError(reason);
            setBusy(null);
            if (over && text) setEnded(true);
            else onHold(null);
            // Nothing written means nothing to keep: the card goes with the next refresh.
            if (over && !text) showToast(reason, 'info');
        }
    };
    const name = request.fromDisplayName;
    const from = t(request.kind === 'coordinate' ? 'lmc.liaison.requestFrom' : 'lmc.liaison.questionFrom', { name: request.fromDepartment ? `${name} (${request.fromDepartment})` : name });
    const elsewhere = item.match === 'fallback' && Boolean(request.targetSessionId);
    const openHub = () => { void import('./ScheduledRoutinesDialog').then((hub) => hub.openLiaisonHub()); };
    return (
        <View testID="liaison-approval" style={{ alignSelf: 'center', width: '100%', maxWidth: maxWidth as number | undefined, paddingHorizontal: 16, marginTop: 4, marginBottom: 10 }}>
            <View style={{ paddingHorizontal: 14, paddingVertical: 12, gap: 10, borderRadius: 14, borderWidth: HAIRLINE, borderColor: tones.line, backgroundColor: tones.fill }}>
                <View style={{ gap: 2 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <InlinePersonAvatar name={name} avatarUrl={request.fromAvatarUrl} size={20} />
                        <Text testID="liaison-approval-from" numberOfLines={1} style={{ ...caption(tones.mute), flex: 1, minWidth: 0 }}>{from}</Text>
                        {more > 0 ? (
                            <Pressable testID="liaison-approval-more" accessibilityRole="link" onPress={openHub} hitSlop={8} style={{ flexShrink: 0, borderRadius: 6 }}>
                                <Text style={caption(tones.mute, true)}>{t('lmc.liaison.moreWaiting', { count: more })}</Text>
                            </Pressable>
                        ) : null}
                    </View>
                    <Text testID="liaison-approval-subject" style={{ ...uiFont.body, color: tones.ink, ...Typography.default('semiBold') }}>{request.subject}</Text>
                    {request.question.trim() !== request.subject.trim() ? <FoldedText testID="liaison-approval-question" lines={3} color={tones.ink} actionColor={tones.ink}>{request.question}</FoldedText> : null}
                </View>
                {request.contextSnippet ? (
                    <View style={{ gap: 2 }}>
                        <Text style={caption(tones.mute, true)}>{t('lmc.liaison.context')}</Text>
                        <FoldedText lines={2} color={tones.mute} actionColor={tones.ink}>{request.contextSnippet}</FoldedText>
                    </View>
                ) : null}
                {request.outOfOfficeEscalated ? <View style={{ flexDirection: 'row' }}><MissionBadge testID="liaison-approval-ooo" label={t('lmc.liaison.oooEscalated')} tone="warning" /></View> : null}
                {request.escalatedReason ? <FoldedText lines={2} color={tones.mute} actionColor={tones.ink}>{request.escalatedReason}</FoldedText> : null}
                {elsewhere && !ended ? <Text testID="liaison-approval-elsewhere" style={caption(tones.mute)}>{t('lmc.liaison.askedElsewhere')}</Text> : null}
                {replying ? (
                    <TextInput
                        testID="liaison-approval-message"
                        accessibilityLabel={t('lmc.liaison.reply')}
                        placeholder={t('lmc.liaison.replyPlaceholder', { name })}
                        placeholderTextColor={tones.mute}
                        value={message}
                        onChangeText={write}
                        maxLength={LIAISON_LIMITS.message}
                        multiline
                        autoFocus={!message}
                        editable={!busy && !ended}
                        style={{ minHeight: 72, maxHeight: 200, paddingHorizontal: 11, paddingVertical: 9, borderRadius: 10, borderWidth: HAIRLINE, borderColor: tones.line, backgroundColor: theme.colors.surface, fontSize: Platform.OS === 'web' ? uiFont.bodySm.fontSize : uiFont.body.fontSize, lineHeight: 20, color: tones.ink, textAlignVertical: 'top', ...Typography.default(), ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {}) }}
                    />
                ) : null}
                {error ? (
                    <View accessibilityRole="alert" style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Ionicons name="alert-circle-outline" size={15} color={tones.ink} />
                        <Text testID="liaison-approval-error" style={{ ...caption(tones.ink), flex: 1, minWidth: 0 }}>{error}</Text>
                        {ended && text ? <MessageCopyButton compact text={message} /> : null}
                    </View>
                ) : null}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {ended ? <MissionButton testID="liaison-approval-close" label={t('common.ok')} onPress={leave} />
                        : replying ? (
                            <>
                                <MissionButton testID="liaison-approval-send" kind="primary" label={t('lmc.liaison.send')} disabled={!text || busy !== null} busy={busy === 'manual_reply'} onPress={() => void decide('manual_reply')} />
                                <MissionButton testID="liaison-approval-back" label={t('common.cancel')} disabled={busy !== null} onPress={() => { setReplying(false); setError(null); }} />
                            </>
                        ) : (
                            <>
                                <MissionButton testID="liaison-approval-approve" kind="primary" icon="sparkles-outline" label={t('lmc.liaison.approveHere')} disabled={busy !== null} busy={busy === 'approve_ai'} onPress={() => void decide('approve_ai')} />
                                <MissionButton testID="liaison-approval-reply" label={t('lmc.liaison.reply')} disabled={busy !== null} onPress={() => { setReplying(true); setError(null); }} />
                                <MissionButton testID="liaison-approval-decline" label={t('lmc.liaison.decline')} disabled={busy !== null} busy={busy === 'decline'} onPress={() => void decide('decline')} />
                            </>
                        )}
                </View>
            </View>
        </View>
    );
}
