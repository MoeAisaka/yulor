/** Colleague AI liaison away from the chats, where it is handled day to day: what waits for this person, what was answered, what they asked, and who is open to questions. */
import * as React from 'react';
import { ActivityIndicator, Image, Platform, ScrollView, TextInput, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Switch } from '@/components/Switch';
import { lmcColors, uiFont, uiRadius, uiStableGutter } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import {
    LIAISON_LIMITS,
    cancelLiaison,
    isOutOfOfficeRequest,
    decideLiaison,
    fetchLiaisonDirectory,
    fetchLiaisonRequest,
    refreshLiaison,
    sendLiaisonRequest,
    updateLiaisonPrefs,
    useLiaisonStore,
    type LiaisonColleague,
    type LiaisonDecision,
    type LiaisonPrefsPatch,
    type LiaisonRequest,
    type LiaisonRequestKind,
    type LiaisonRouting,
    type OpenWorkItem,
    type OpenWorkStatus,
} from '@/sync/apiLiaison';
import { useNavigateToSession } from '@/hooks/useNavigateToSession';
import { usePaneMotion } from '@/hooks/usePaneMotion';
import { Modal } from '@/modal';
import { useAllSessions, useSetting } from '@/sync/storage';
import { t } from '@/text';
import { formatRelativeShort } from '@/utils/lmc/sessionStatusLine';
import { getSessionName } from '@/utils/sessionUtils';
import { LiaisonProxyCard } from './LiaisonProxyCard';
import { FoldedText, LiaisonReportButtons, isLiaisonOpen, liaisonAnswerLabel, liaisonErrorText, liaisonStatusView } from './liaisonUi';
import { extractLiaisonResourceIds } from './liaisonLinks';
import { MissionBadge, MissionButton, MissionField, MissionNotice } from './missionUi';
import { SettingsSegmentedControl } from './settings/settingsPrimitives';
import { showToast } from './Toast';

export { FoldedText, liaisonErrorText };

export type LiaisonView = 'pending' | 'received' | 'sent' | 'directory';
const VIEWS: readonly LiaisonView[] = ['pending', 'received', 'sent', 'directory'];
type PickableSession = {
    id: string;
    active?: boolean;
    shared?: unknown;
    updatedAt?: number;
    metadata?: {
        peerCollaborationIsolated?: boolean;
        peerCollaborationLocked?: boolean;
        isSideChat?: boolean;
        orchestration?: { role?: string } | null;
    } | null;
};

/** Incoming requests split into those that wait for the person and the record of the rest. */
export function splitLiaisonRequests(incoming: readonly LiaisonRequest[]): { pending: LiaisonRequest[]; received: LiaisonRequest[] } {
    return {
        pending: incoming.filter((item) => item.status === 'awaiting_owner_approval'),
        received: incoming.filter((item) => item.status !== 'awaiting_owner_approval'),
    };
}

/** The list a request belongs to, for a link that names only the request. */
export function liaisonViewFor(request: Pick<LiaisonRequest, 'fromAccountId' | 'status'>, accountId: string | null): LiaisonView {
    if (request.fromAccountId === accountId) return 'sent';
    return request.status === 'awaiting_owner_approval' ? 'pending' : 'received';
}

/** Running open chats of one's own that may answer; locked, isolated, worker, and sidechat sessions are never offered. */
export function liaisonSessionChoices<T extends PickableSession>(sessions: readonly T[], lockedIds: readonly string[], preferredId: string | null): T[] {
    const locked = new Set(lockedIds);
    return sessions
        .filter((session) =>
            session.active === true
            && !session.shared
            && !locked.has(session.id)
            && session.metadata?.peerCollaborationIsolated !== true
            && session.metadata?.peerCollaborationLocked !== true
            && session.metadata?.isSideChat !== true
            && session.metadata?.orchestration?.role !== 'worker',
        )
        .sort((a, b) => Number(b.id === preferredId) - Number(a.id === preferredId) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

function routingText(routing: LiaisonRouting): string {
    switch (routing) {
        case 'ai_ooo_readonly': return t('lmc.liaison.sentOoo');
        case 'auto_readonly_dispatched': return t('lmc.liaison.sentAuto');
        case 'awaiting_owner_confirmation': return t('lmc.liaison.sentWaiting');
        case 'target_offline_or_manual_approval': return t('lmc.liaison.sentOffline');
    }
}

const workStatus = (status: OpenWorkStatus) => (status === 'working' ? t('lmc.liaison.workWorking') : status === 'idle' ? t('lmc.liaison.workIdle') : t('lmc.liaison.offline'));

function PersonMark({ name, avatarUrl, online }: { name: string; avatarUrl?: string | null; online?: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [failed, setFailed] = React.useState(false);
    return (
        <View style={{ width: 32, height: 32, flexShrink: 0 }}>
            {avatarUrl && !failed
                ? <Image source={{ uri: avatarUrl }} onError={() => setFailed(true)} style={{ width: 32, height: 32, borderRadius: 16 }} />
                : (
                    <View style={{ width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.brandSoft }}>
                        <Text style={{ ...uiFont.bodySm, color: colors.brandInk, ...Typography.default('semiBold') }}>{Array.from(name.trim())[0]?.toUpperCase() ?? '?'}</Text>
                    </View>
                )}
            {online ? <View style={{ position: 'absolute', right: -1, bottom: -1, width: 10, height: 10, borderRadius: 5, borderWidth: 2, borderColor: theme.colors.surface, backgroundColor: theme.colors.status.connected }} /> : null}
        </View>
    );
}

/** A quiet block for text that came from elsewhere: background, the work summary, or the answer. */
function Quoted({ label, children, lines = 3, testID }: { label: string; children: string; lines?: number; testID?: string }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <View testID={testID} style={{ gap: 3, paddingHorizontal: 12, paddingVertical: 9, borderRadius: uiRadius.control, backgroundColor: colors.subtle }}>
            <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{label}</Text>
            <FoldedText lines={lines} color={theme.colors.text}>{children}</FoldedText>
        </View>
    );
}

/** One's own chat that a request belongs to: the one that asked, or the one that answers. */
export function liaisonSessionId(request: LiaisonRequest, outgoing: boolean): string | null {
    return outgoing ? request.fromSessionId ?? null : request.answeredBySessionId ?? request.approvedTargetSessionId ?? request.targetSessionId ?? null;
}

/** The three answers to a waiting request; each opens its own small form below the buttons. */
function DecisionBar({ request }: { request: LiaisonRequest }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const sessions = useAllSessions();
    const lockedSessionIds = useSetting('lockedSessionIds');
    const choices = React.useMemo(() => liaisonSessionChoices(sessions, lockedSessionIds, request.targetSessionId), [sessions, lockedSessionIds, request.targetSessionId]);
    const [mode, setMode] = React.useState<LiaisonDecision | null>(null);
    const [picked, setPicked] = React.useState<string | null>(null);
    const [message, setMessage] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    // A chat that went offline while the form was open is not kept as the choice.
    const sessionId = choices.find((session) => session.id === picked)?.id ?? choices[0]?.id ?? null;
    const ready = mode === 'approve_ai' ? sessionId !== null : mode === 'manual_reply' ? message.trim().length > 0 : mode === 'decline';

    const open = (next: LiaisonDecision) => { setMode(next); setMessage(''); setError(null); };
    const submit = async () => {
        if (!mode || !ready || busy) return;
        setBusy(true);
        setError(null);
        try {
            const text = message.trim();
            await decideLiaison(request.id, {
                decision: mode,
                ...(mode === 'approve_ai' ? { targetSessionId: sessionId! } : text ? { message: text } : {}),
            });
            showToast(mode === 'approve_ai' ? t('lmc.liaison.doneApproved') : mode === 'decline' ? t('lmc.liaison.doneDeclined') : t('lmc.liaison.doneReplied'), 'success');
        } catch (failure) {
            setError(liaisonErrorText(failure));
        } finally {
            setBusy(false);
        }
    };

    return (
        <View style={{ gap: 10 }}>
            {mode === null ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    <MissionButton testID={`liaison-approve-${request.id}`} kind="primary" icon="sparkles-outline" label={t('lmc.liaison.approve')} onPress={() => open('approve_ai')} />
                    <MissionButton testID={`liaison-reply-${request.id}`} label={t('lmc.liaison.reply')} onPress={() => open('manual_reply')} />
                    <MissionButton testID={`liaison-decline-${request.id}`} label={t('lmc.liaison.decline')} onPress={() => open('decline')} />
                </View>
            ) : (
                <View testID={`liaison-form-${request.id}`} style={{ gap: 10 }}>
                    {mode === 'approve_ai' ? (
                        choices.length === 0 ? <MissionNotice testID="liaison-no-session">{t('lmc.liaison.noSession')}</MissionNotice> : (
                            <View style={{ gap: 4 }}>
                                <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{t('lmc.liaison.chooseSession')}</Text>
                                <ScrollView nestedScrollEnabled style={{ maxHeight: 184 }} accessibilityRole="radiogroup" accessibilityLabel={t('lmc.liaison.chooseSession')}>
                                    {choices.slice(0, 30).map((session) => {
                                        const active = session.id === sessionId;
                                        return (
                                            <Pressable
                                                key={session.id}
                                                testID={`liaison-session-${session.id}`}
                                                accessibilityRole="radio"
                                                accessibilityLabel={getSessionName(session)}
                                                accessibilityState={{ checked: active }}
                                                aria-checked={active}
                                                onPress={() => setPicked(session.id)}
                                                style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36, paddingHorizontal: 8, borderRadius: uiRadius.control, backgroundColor: active ? colors.brandSoft : 'transparent' }}
                                            >
                                                <Ionicons name={active ? 'radio-button-on' : 'radio-button-off'} size={16} color={active ? colors.brandInk : theme.colors.textSecondary} />
                                                <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, ...uiFont.bodySm, color: theme.colors.text, ...Typography.default() }}>{getSessionName(session)}</Text>
                                                {session.id === request.targetSessionId ? <MissionBadge label={t('lmc.liaison.askedSession')} tone="neutral" /> : null}
                                            </Pressable>
                                        );
                                    })}
                                </ScrollView>
                            </View>
                        )
                    ) : (
                        <MissionField
                            testID={`liaison-message-${request.id}`}
                            label={mode === 'manual_reply' ? t('lmc.liaison.reply') : t('lmc.liaison.decline')}
                            placeholder={mode === 'manual_reply' ? t('lmc.liaison.replyPlaceholder', { name: request.fromDisplayName }) : t('lmc.liaison.declinePlaceholder')}
                            value={message}
                            onChangeText={setMessage}
                            maxLength={LIAISON_LIMITS.message}
                            multiline
                            autoFocus
                            editable={!busy}
                            style={{ minHeight: mode === 'manual_reply' ? 88 : 56, lineHeight: 20, textAlignVertical: 'top' }}
                        />
                    )}
                    {error ? <MissionNotice testID="liaison-decision-error" tone="danger" icon="alert-circle-outline">{error}</MissionNotice> : null}
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        <MissionButton
                            testID={`liaison-confirm-${request.id}`}
                            kind={mode === 'decline' ? 'danger' : 'primary'}
                            label={mode === 'approve_ai' ? t('lmc.liaison.confirmApprove') : mode === 'decline' ? t('lmc.liaison.confirmDecline') : t('lmc.liaison.send')}
                            disabled={!ready}
                            busy={busy}
                            onPress={() => void submit()}
                        />
                        <MissionButton testID={`liaison-cancel-${request.id}`} label={t('common.cancel')} disabled={busy} onPress={() => setMode(null)} />
                    </View>
                </View>
            )}
        </View>
    );
}

function RequestCard({ request, outgoing, focused, onOpenSession }: { request: LiaisonRequest; outgoing: boolean; focused: boolean; onOpenSession?: () => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [cancelling, setCancelling] = React.useState(false);
    const status = liaisonStatusView(request.status);
    const name = outgoing ? request.toDisplayName : request.fromDisplayName;
    const avatarUrl = outgoing ? request.toAvatarUrl : request.fromAvatarUrl;
    const department = outgoing ? request.toDepartment : request.fromDepartment;
    const waiting = !outgoing && request.status === 'awaiting_owner_approval';
    const canCancel = outgoing && isLiaisonOpen(request.status);
    const reportFields = React.useMemo(
        () => [request.subject, request.question, request.contextSnippet, request.answer, request.fallbackDigest],
        [request.subject, request.question, request.contextSnippet, request.answer, request.fallbackDigest],
    );
    const hasReports = React.useMemo(() => extractLiaisonResourceIds(reportFields, 1).length > 0, [reportFields]);
    const handleCancel = async () => {
        if (cancelling) return;
        setCancelling(true);
        try {
            await cancelLiaison(request.id);
        } catch (failure) {
            showToast(liaisonErrorText(failure), 'error');
        } finally {
            setCancelling(false);
        }
    };
    return (
        <View testID={`liaison-request-${request.id}`} style={{ gap: 10, padding: 14, borderRadius: uiRadius.card, borderWidth: 1, borderColor: focused ? colors.brandInk : colors.border, backgroundColor: theme.colors.surface }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <PersonMark name={name} avatarUrl={avatarUrl} />
                <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{outgoing ? t('lmc.liaison.to', { name }) : name}</Text>
                    <Text numberOfLines={2} style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>
                        {[department, request.kind === 'coordinate' ? t('lmc.liaison.kindCoordinate') : t('lmc.liaison.kindReadonly'), formatRelativeShort(request.createdAt, Date.now())].filter(Boolean).join(' · ')}
                    </Text>
                </View>
                <View style={{ alignItems: 'flex-end', gap: 4, flexShrink: 0 }}>
                    <MissionBadge label={status.label} tone={status.tone} />
                    {request.outOfOfficeEscalated ? <MissionBadge testID={`liaison-ooo-escalated-${request.id}`} label={t('lmc.liaison.oooEscalated')} tone="warning" />
                        : isOutOfOfficeRequest(request) ? <MissionBadge testID={`liaison-ooo-badge-${request.id}`} label={t('lmc.liaison.oooBadge')} tone="accent" /> : null}
                </View>
            </View>
            <View style={{ gap: 3 }}>
                <Text style={{ ...uiFont.body, color: theme.colors.text, ...Typography.default('semiBold') }}>{request.subject}</Text>
                {request.question.trim() !== request.subject.trim() ? <FoldedText lines={waiting ? 6 : 3} color={theme.colors.text}>{request.question}</FoldedText> : null}
            </View>
            {request.contextSnippet ? <Quoted label={t('lmc.liaison.context')}>{request.contextSnippet}</Quoted> : null}
            {waiting && request.escalatedReason ? <MissionNotice>{request.escalatedReason}</MissionNotice> : null}
            {request.answer
                ? <Quoted testID={`liaison-answer-${request.id}`} label={liaisonAnswerLabel(request.answerSource)} lines={6}>{request.answer}</Quoted>
                : request.fallbackDigest ? <Quoted label={t('lmc.liaison.digest')}>{request.fallbackDigest}</Quoted> : null}
            {waiting ? <DecisionBar request={request} /> : null}
            {canCancel || onOpenSession || hasReports ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                    {onOpenSession ? (
                        <Pressable
                            testID={`liaison-open-session-${request.id}`}
                            accessibilityRole="link"
                            onPress={onOpenSession}
                            hitSlop={{ top: 6, bottom: 6 }}
                            style={({ pressed }) => ({ marginLeft: -6, paddingHorizontal: 6, minHeight: 32, borderRadius: uiRadius.control, flexDirection: 'row', alignItems: 'center', gap: 4, opacity: pressed ? 0.7 : 1 })}
                        >
                            <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{t('lmc.sharing.openSession')}</Text>
                            <Ionicons name="arrow-forward" size={13} color={theme.colors.textSecondary} />
                        </Pressable>
                    ) : null}
                    {hasReports ? <LiaisonReportButtons fields={reportFields} testIDPrefix={`liaison-open-${request.id}`} /> : null}
                    <View style={{ flex: 1 }} />
                    {canCancel ? <MissionButton testID={`liaison-cancel-outgoing-${request.id}`} label={t('common.cancel')} busy={cancelling} onPress={() => void handleCancel()} /> : null}
                </View>
            ) : null}
        </View>
    );
}

function ComposeForm({ colleague, work, onDone, onCancel }: { colleague: LiaisonColleague; work: OpenWorkItem | null; onDone: () => void; onCancel: () => void }) {
    const { theme } = useUnistyles();
    const [kind, setKind] = React.useState<LiaisonRequestKind>('readonly_query');
    const [subject, setSubject] = React.useState(work ? work.title.slice(0, LIAISON_LIMITS.subject) : '');
    const [question, setQuestion] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    // Kept across retries, so a send that timed out is not delivered twice.
    const requestId = React.useRef(`web-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
    const sentAs = React.useRef<string | null>(null);
    const ready = subject.trim().length > 0 && question.trim().length > 0;
    const submit = async () => {
        if (!ready || busy) return;
        const body = { toAccountId: colleague.accountId, ...(work ? { targetSessionId: work.sessionId } : {}), kind, subject: subject.trim(), question: question.trim() };
        const signature = JSON.stringify(body);
        if (sentAs.current !== null && sentAs.current !== signature) requestId.current = `web-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        sentAs.current = signature;
        setBusy(true);
        setError(null);
        try {
            const { routing } = await sendLiaisonRequest({ clientRequestId: requestId.current, ...body });
            showToast(routingText(routing), 'success');
            onDone();
        } catch (failure) {
            setError(liaisonErrorText(failure));
            setBusy(false);
        }
    };
    return (
        <View testID="liaison-compose" style={{ gap: 10, paddingTop: 4 }}>
            <SettingsSegmentedControl testID="liaison-compose-kind" testIDPrefix="liaison-kind" size="sm" value={kind} onChange={setKind} options={[{ value: 'readonly_query', label: t('lmc.liaison.kindReadonly') }, { value: 'coordinate', label: t('lmc.liaison.kindCoordinate') }]} />
            <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>
                {kind === 'coordinate' ? t('lmc.liaison.kindCoordinateHint') : colleague.autoReadOnlyReply && colleague.hasActiveSession ? t('lmc.liaison.kindReadonlyHint') : t('lmc.liaison.kindReadonlyConfirmHint')}
            </Text>
            <MissionField testID="liaison-compose-subject" label={t('lmc.liaison.subject')} value={subject} onChangeText={setSubject} maxLength={LIAISON_LIMITS.subject} editable={!busy} autoFocus={!work} />
            <MissionField testID="liaison-compose-question" label={t('lmc.liaison.question')} placeholder={t('lmc.liaison.questionPlaceholder')} value={question} onChangeText={setQuestion} maxLength={LIAISON_LIMITS.question} multiline editable={!busy} autoFocus={Boolean(work)} style={{ minHeight: 80, lineHeight: 20, textAlignVertical: 'top' }} />
            {error ? <MissionNotice testID="liaison-compose-error" tone="danger" icon="alert-circle-outline">{error}</MissionNotice> : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <MissionButton testID="liaison-compose-send" kind="primary" label={t('lmc.liaison.send')} disabled={!ready} busy={busy} onPress={() => void submit()} />
                <MissionButton label={t('common.cancel')} disabled={busy} onPress={onCancel} />
            </View>
        </View>
    );
}

function Directory({ revision, onSent }: { revision: number; onSent: () => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [query, setQuery] = React.useState('');
    const [colleagues, setColleagues] = React.useState<LiaisonColleague[] | null>(null);
    const [error, setError] = React.useState<string | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    const [composing, setComposing] = React.useState<string | null>(null);
    const search = query.trim();
    React.useEffect(() => {
        const request = new AbortController();
        const timer = setTimeout(() => {
            fetchLiaisonDirectory({ q: search }, request.signal).then(
                (result) => { if (!request.signal.aborted) { setColleagues(Array.isArray(result?.colleagues) ? result.colleagues : []); setError(null); } },
                (failure) => { if (!request.signal.aborted) setError(liaisonErrorText(failure)); },
            );
        }, search ? 250 : 0);
        return () => { clearTimeout(timer); request.abort(); };
    }, [search, revision, attempt]);

    return (
        <View style={{ gap: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: 40, paddingHorizontal: 12, borderRadius: uiRadius.control, backgroundColor: colors.subtle }}>
                <Ionicons name="search-outline" size={16} color={theme.colors.textSecondary} />
                <TextInput
                    testID="liaison-directory-search"
                    accessibilityLabel={t('lmc.liaison.searchPlaceholder')}
                    placeholder={t('lmc.liaison.searchPlaceholder')}
                    placeholderTextColor={theme.colors.textSecondary}
                    value={query}
                    onChangeText={setQuery}
                    maxLength={LIAISON_LIMITS.search}
                    style={{ flex: 1, minWidth: 0, height: 40, fontSize: 14, color: theme.colors.text, ...Typography.default(), ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {}) }}
                />
            </View>
            {error ? <LoadFailed text={error} onRetry={() => setAttempt(attempt + 1)} /> : null}
            {colleagues === null ? (error ? null : <ActivityIndicator style={{ paddingVertical: 32 }} color={theme.colors.textSecondary} />)
                : colleagues.length === 0 ? <Empty icon="people-outline" text={search ? t('lmc.liaison.noMatch') : t('lmc.liaison.emptyDirectory')} />
                    : colleagues.map((colleague) => {
                        const composeKey = (work: OpenWorkItem | null) => `${colleague.accountId}|${work?.sessionId ?? ''}`;
                        const openKey = composing?.startsWith(`${colleague.accountId}|`) ? composing : null;
                        const form = (work: OpenWorkItem | null) => (openKey === composeKey(work)
                            ? <ComposeForm key={openKey} colleague={colleague} work={work} onCancel={() => setComposing(null)} onDone={() => { setComposing(null); onSent(); }} /> : null);
                        return (
                            <View key={colleague.accountId} testID={`liaison-colleague-${colleague.accountId}`} style={{ gap: 10, padding: 14, borderRadius: uiRadius.card, borderWidth: 1, borderColor: colors.border, backgroundColor: theme.colors.surface }}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                                    <PersonMark name={colleague.displayName} avatarUrl={colleague.avatarUrl} online={colleague.hasActiveSession} />
                                    <View style={{ flex: 1, minWidth: 0 }}>
                                        <Text numberOfLines={1} style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{colleague.displayName}</Text>
                                        <Text numberOfLines={2} style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>
                                            {[colleague.department, colleague.hasActiveSession ? t('lmc.liaison.online') : t('lmc.liaison.offline'), colleague.autoReadOnlyReply ? t('lmc.liaison.autoOn') : t('lmc.liaison.needsOk')].filter(Boolean).join(' · ')}
                                        </Text>
                                    </View>
                                    <MissionButton testID={`liaison-ask-${colleague.accountId}`} label={t('lmc.liaison.ask')} onPress={() => setComposing(composeKey(null))} />
                                </View>
                                {form(null)}
                                {colleague.openWork.length === 0 ? <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{t('lmc.liaison.noOpenWork')}</Text>
                                    : colleague.openWork.map((work) => (
                                        <View key={work.sessionId} testID={`liaison-work-${work.sessionId}`} style={{ gap: 6, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border }}>
                                            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
                                                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                                    <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{work.title}</Text>
                                                    <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>
                                                        {[workStatus(work.status), work.project, ...work.tags.slice(0, 3), formatRelativeShort(work.updatedAt, Date.now())].filter(Boolean).join(' · ')}
                                                    </Text>
                                                </View>
                                                <Pressable
                                                    testID={`liaison-ask-work-${work.sessionId}`}
                                                    accessibilityRole="button"
                                                    accessibilityLabel={t('lmc.liaison.askAbout', { title: work.title })}
                                                    tooltip={t('lmc.liaison.askAbout', { title: work.title })}
                                                    onPress={() => setComposing(composeKey(work))}
                                                    hitSlop={6}
                                                    style={{ width: 32, height: 32, borderRadius: uiRadius.control, alignItems: 'center', justifyContent: 'center' }}
                                                >
                                                    <Ionicons name="chatbubble-ellipses-outline" size={17} color={colors.brandInk} />
                                                </Pressable>
                                            </View>
                                            {work.summary ? <FoldedText lines={3} color={theme.colors.textSecondary}>{work.summary}</FoldedText> : null}
                                            {form(work)}
                                        </View>
                                    ))}
                            </View>
                        );
                    })}
        </View>
    );
}

function Empty({ icon, text }: { icon: keyof typeof Ionicons.glyphMap; text: string }) {
    const { theme } = useUnistyles();
    return (
        <View testID="liaison-empty" style={{ alignItems: 'center', gap: 10, paddingVertical: 44, paddingHorizontal: 20 }}>
            <Ionicons name={icon} size={26} color={theme.colors.textSecondary} />
            <Text style={{ ...uiFont.bodySm, color: theme.colors.textSecondary, textAlign: 'center', ...Typography.default() }}>{text}</Text>
        </View>
    );
}

function LoadFailed({ text, onRetry }: { text: string; onRetry: () => void }) {
    return (
        <View testID="liaison-error" style={{ gap: 8, alignItems: 'flex-start' }}>
            <MissionNotice tone="danger" icon="alert-circle-outline">{text}</MissionNotice>
            <MissionButton label={t('common.retry')} onPress={onRetry} />
        </View>
    );
}

function PrefSwitch({ title, hint, value, disabled, onChange, testID, wide }: { title: string; hint: string; value: boolean; disabled: boolean; onChange: (value: boolean) => void; testID: string; wide: boolean }) {
    const { theme } = useUnistyles();
    return (
        <View style={{ ...(wide ? { flex: 1 } : {}), minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{title}</Text>
                <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{hint}</Text>
            </View>
            <Switch testID={testID} accessibilityLabel={title} value={value} disabled={disabled} onValueChange={onChange} />
        </View>
    );
}

export const LiaisonHubPane = React.memo(function LiaisonHubPane({ focusRequestId }: { focusRequestId?: string }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const wide = useWindowDimensions().width >= 760;
    const { accountId, canUseTeamLiaison } = useCurrentLmcAccount();
    const { prefs, incoming, outgoing, pendingApprovalCount, loaded, error, revision } = useLiaisonStore(canUseTeamLiaison);
    // The buttons keep this figure current, so the pane opens on the right list and never jumps to another.
    const [view, setView] = React.useState<LiaisonView>(() => (focusRequestId || pendingApprovalCount > 0 ? 'pending' : 'received'));
    const [awayOnly, setAwayOnly] = React.useState(false);
    const paneMotion = usePaneMotion(view, VIEWS);
    const sessions = useAllSessions();
    const navigateToSession = useNavigateToSession();
    const openSession = (request: LiaisonRequest) => {
        const id = liaisonSessionId(request, view === 'sent');
        if (!id || !sessions.some((session) => session.id === id)) return undefined;
        // The dialog this pane stands in would cover the chat.
        return () => { Modal.hideAll(); navigateToSession(id); };
    };
    /** A linked request older than the lists the server sends. */
    const [linked, setLinked] = React.useState<LiaisonRequest | null>(null);
    const lists = React.useMemo(() => {
        const mine = (items: LiaisonRequest[], outgoingList: boolean) => {
            const missing = linked && !items.some((item) => item.id === linked.id) && (linked.fromAccountId === accountId) === outgoingList;
            const all = missing ? [linked, ...items] : items;
            // The linked one leads its list; the rest keep the server's order.
            return focusRequestId ? [...all].sort((a, b) => Number(b.id === focusRequestId) - Number(a.id === focusRequestId)) : all;
        };
        return { ...splitLiaisonRequests(mine(incoming, false)), sent: mine(outgoing, true) };
    }, [incoming, outgoing, linked, accountId, focusRequestId]);

    const placedForId = React.useRef<string | null>(null);
    React.useEffect(() => {
        if (!focusRequestId || !loaded || placedForId.current === focusRequestId) return;
        placedForId.current = focusRequestId;
        const known = [...incoming, ...outgoing].find((item) => item.id === focusRequestId);
        if (known) { setView(liaisonViewFor(known, accountId)); return; }
        void fetchLiaisonRequest(focusRequestId).then(
            ({ request }) => { setLinked(request); setView(liaisonViewFor(request, accountId)); },
            () => showToast(t('lmc.liaison.linkGone'), 'error'),
        );
    }, [focusRequestId, loaded, incoming, outgoing, accountId]);

    if (!canUseTeamLiaison) return null;
    const change = (patch: LiaisonPrefsPatch) => { void updateLiaisonPrefs(patch).catch((failure) => showToast(liaisonErrorText(failure), 'error')); };
    const off = prefs !== null && !prefs.effective.enabled;
    const all = view === 'directory' ? [] : lists[view];
    const away = view === 'received' || view === 'pending' ? all.filter(isOutOfOfficeRequest) : [];
    // A filter with nothing left to show would hide the list for no reason.
    const cards = awayOnly && away.length > 0 ? away : all;
    return (
        <View testID="liaison-hub" style={{ flex: 1, minHeight: 0 }}>
            <ScrollView style={[{ flex: 1 }, Platform.OS === 'web' && uiStableGutter]} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingTop: 6, gap: 14 }}>
                {prefs && !prefs.adminAllowed ? <MissionNotice testID="liaison-admin-off" tone="warning">{t('lmc.liaison.adminOff')}</MissionNotice>
                    : off ? (
                        <View testID="liaison-self-off" style={{ gap: 8, alignItems: 'flex-start' }}>
                            <MissionNotice>{t('lmc.liaison.selfOff')}</MissionNotice>
                            <MissionButton testID="liaison-enable" kind="primary" label={t('lmc.liaison.enable')} onPress={() => change({ enabled: true })} />
                        </View>
                    ) : (
                        <View style={{ flexDirection: wide ? 'row' : 'column', gap: wide ? 32 : 12 }}>
                            <PrefSwitch wide={wide} testID="liaison-pref-auto" title={t('lmc.liaison.autoReply')} hint={t('lmc.liaison.autoReplyHint')} value={prefs?.prefs.autoReadOnlyReply === true} disabled={!prefs} onChange={(autoReadOnlyReply) => change({ autoReadOnlyReply })} />
                            <PrefSwitch wide={wide} testID="liaison-pref-share" title={t('lmc.liaison.shareWork')} hint={t('lmc.liaison.shareWorkHint')} value={prefs?.prefs.shareWorkDigest === true} disabled={!prefs} onChange={(shareWorkDigest) => change({ shareWorkDigest })} />
                        </View>
                    )}
                {prefs?.adminAllowed && !off ? <LiaisonProxyCard summariesOn={prefs.effective.autoReadOnlyReply && prefs.effective.shareWorkDigest} /> : null}
                <View style={{ gap: 10, paddingTop: 14, borderTopWidth: 1, borderTopColor: colors.border }}>
                    <Text testID="liaison-hub-note" style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{t('lmc.liaison.hubNote')}</Text>
                    <SettingsSegmentedControl
                        testID="liaison-tabs"
                        testIDPrefix="liaison-tab"
                        role="tab"
                        scrollable
                        size={wide ? 'md' : 'sm'}
                        value={view}
                        onChange={setView}
                        options={[
                            { value: 'pending', label: t('lmc.liaison.pending'), ...(pendingApprovalCount > 0 ? { count: pendingApprovalCount } : {}) },
                            { value: 'received', label: t('lmc.liaison.received') },
                            { value: 'sent', label: t('lmc.liaison.sent') },
                            { value: 'directory', label: t('lmc.liaison.directory') },
                        ]}
                    />
                </View>
                <View key={view} testID={`liaison-pane-${view}`} {...paneMotion} style={{ gap: 14 }}>
                {error && view !== 'directory' ? <LoadFailed text={error} onRetry={() => void refreshLiaison({ force: true })} /> : null}
                {away.length > 0 ? (
                    <Pressable testID="liaison-ooo-filter" accessibilityRole="checkbox" accessibilityLabel={t('lmc.liaison.oooFilter')} accessibilityState={{ checked: awayOnly }} aria-checked={awayOnly} onPress={() => setAwayOnly(!awayOnly)}
                        style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 32, paddingHorizontal: 12, borderRadius: uiRadius.pill, borderWidth: 1, borderColor: awayOnly ? colors.brandInk : colors.border, backgroundColor: awayOnly ? colors.brandSoft : 'transparent' }}>
                        <Ionicons name="airplane-outline" size={13} color={awayOnly ? colors.brandInk : theme.colors.textSecondary} />
                        <Text style={{ ...uiFont.caption, color: awayOnly ? colors.brandInk : theme.colors.text, ...Typography.default('semiBold') }}>{`${t('lmc.liaison.oooFilter')} ${away.length}`}</Text>
                    </Pressable>
                ) : null}
                {view === 'directory' ? (off ? null : <Directory revision={revision} onSent={() => setView('sent')} />)
                    : !loaded ? (error ? null : <ActivityIndicator style={{ paddingVertical: 32 }} color={theme.colors.textSecondary} />)
                        : cards.length === 0 ? <Empty icon={view === 'pending' ? 'checkmark-done-outline' : 'chatbubbles-outline'} text={view === 'pending' ? t('lmc.liaison.emptyPending') : view === 'received' ? t('lmc.liaison.emptyReceived') : t('lmc.liaison.emptySent')} />
                            : cards.map((request) => <RequestCard key={request.id} request={request} outgoing={view === 'sent'} focused={request.id === focusRequestId} onOpenSession={openSession(request)} />)}
                </View>
            </ScrollView>
        </View>
    );
});
