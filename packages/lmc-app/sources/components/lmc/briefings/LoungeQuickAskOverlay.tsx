/**
 * An answer without leaving the page: a card in the corner on a desktop, a sheet on a phone, and a
 * pill while it is put aside. It shows questions and answers only; everything else is one tap away
 * in the full chat.
 */
import * as React from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, View, useWindowDimensions, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useIsFocused } from '@react-navigation/native';
import { usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { MarkdownView, type Option } from '@/components/markdown/MarkdownView';
import { MultiTextInput, type KeyPressEvent, type MultiTextInputHandle } from '@/components/MultiTextInput';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { useNavigateToSession } from '@/hooks/useNavigateToSession';
import { smoothScroll } from '@/hooks/usePaneMotion';
import { sessionAbort } from '@/sync/ops';
import { rigCanAbort } from '@/sync/rig';
import { storage, useSession, useSessionMessages, useSessionPendingCommunications, useSocketStatus } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { parseTurnErrorNotice } from '@/utils/lmc/parseTurnErrorNotice';
import { useDesktopPane } from '../desktopShell';
import { usePopoverPresence, useVisualViewportBounds } from '../PopoverPresence';
import { showToast } from '../Toast';
import { TurnErrorCallout } from '../TurnErrorCallout';
import { useVoiceDictation } from '../useVoiceDictation';
import { useBriefingsStore } from './briefingsStore';
import { LoungeButton } from './loungeControls';
import { installLoungeStyle } from './loungeMotion';
import { Dot } from './LoungeSections';
import { isWeb, serif, useLoungePalette, webData, webStyle } from './loungeTheme';
import { closeLoungeQuickAsk, detachQuickAskWarmCache, markLoungeQuickAskUnsent, minimizeLoungeQuickAsk, releaseQuickAskWarmSession, restoreLoungeQuickAsk, useLoungeQuickAskStore } from './loungeQuickAskStore';
import { upgradeQuickAskSessionToDeep } from './quickAskModel';
import { QUICK_ASK_SLOW_MS, quickAskRows, quickAskStatus, resolveRunningToolWait, turnMessages, unansweredSince, type QuickAskRow, type QuickAskStatus, type RunningToolWait } from './quickAskView';

const DESKTOP = 768;
const EXIT_MS = 200;
/** This close to the end counts as reading along. */
const NEAR_END = 56;
const ABOVE = 40;
/** Browser bars come and go within this; a keyboard is taller. */
const KEYBOARD_MIN = 80;
/** Seconds after which a wait is counted, and after which it is explained. */
const COUNT_EXTERNAL = 5;
const COUNT_OWN = 8;
const EXPLAIN = 10;

let holders = 0;
/**
 * An open card is the chat on screen: it stays in sync after a lost connection, and its answer is
 * neither announced nor marked unread. Two stacked Reading Room pages hold it together, and a chat
 * page that took over keeps it.
 */
function useViewedSession(sessionId: string | null, pathname: string) {
    const path = React.useRef(pathname);
    path.current = pathname;
    React.useLayoutEffect(() => {
        if (!sessionId) return;
        holders += 1;
        storage.getState().setCurrentViewingSession(sessionId);
        return () => {
            holders -= 1;
            const { currentViewingSessionId, setCurrentViewingSession } = storage.getState();
            if (holders === 0 && currentViewingSessionId === sessionId && path.current !== `/session/${encodeURIComponent(sessionId)}`) setCurrentViewingSession(null);
        };
    }, [sessionId]);
}

/** Goes last inside a Reading Room page. `lift` raises the pill above something docked at the bottom. */
export const LoungeQuickAskOverlay = React.memo(function LoungeQuickAskOverlay({ lift = 0 }: { lift?: number }) {
    const focused = useIsFocused();
    const pathname = usePathname();
    const { sessionId, open, minimized, turnId } = useLoungeQuickAskStore();
    useViewedSession(open && !minimized && /^\/(?:briefings|resources)(?:\/|$)/.test(pathname) ? sessionId : null, pathname);
    React.useLayoutEffect(installLoungeStyle, []);
    // What is on its way out still needs its chat.
    const last = React.useRef(sessionId);
    if (sessionId) last.current = sessionId;
    const { mounted } = usePopoverPresence(open, EXIT_MS);
    const shown = sessionId ?? (mounted ? last.current : null);
    // A page under another one draws nothing: the one on top has its own.
    if (!focused || !shown) return null;
    // A new question in the same chat starts with a card of its own.
    return <QuickAsk key={`${shown}:${turnId}`} sessionId={shown} open={open} minimized={minimized} lift={lift} />;
});

function QuickAsk({ sessionId, open, minimized, lift }: { sessionId: string; open: boolean; minimized: boolean; lift: number }) {
    const insets = useSafeAreaInsets();
    const { width } = useDesktopPane();
    const { height } = useWindowDimensions();
    const navigateToSession = useNavigateToSession();
    const session = useSession(sessionId);
    const { messages, hasMoreOlder } = useSessionMessages(sessionId);
    const questions = useSessionPendingCommunications(sessionId);
    const { status: socket } = useSocketStatus();
    const store = useLoungeQuickAskStore();
    const asked = React.useRef(store);
    if (store.sessionId === sessionId) asked.current = store;
    const { displayQuestion, askedAt, unsent, turn } = asked.current;
    const [draft, setDraft] = React.useState('');
    const card = usePopoverPresence(open && !minimized, EXIT_MS);
    const pill = usePopoverPresence(open && minimized, EXIT_MS);
    const [restored, setRestored] = React.useState(false);

    const thinking = session?.thinking === true;
    const known = session !== null;
    // Again when a turn ends or the line comes back, so an answer never stops short.
    React.useEffect(() => { if (open) sync.onSessionVisible(sessionId); }, [sessionId, open, known, thinking, socket]);

    const { messages: own, whole } = React.useMemo(() => turnMessages(messages, turn), [messages, turn]);
    const rows = React.useMemo(() => quickAskRows(own, displayQuestion, whole && hasMoreOlder), [own, displayQuestion, whole, hasMoreOlder]);
    const unanswered = unansweredSince(own, askedAt);
    const hints = useBriefingsStore((state) => state.overview?.quickAskMcpHints);
    const running = React.useMemo(() => resolveRunningToolWait(own, hints), [own, hints]);
    // A chat that is gone finishes nothing.
    const wait = session?.active === false ? null : running;
    const [, recheck] = React.useState(0);
    React.useEffect(() => {
        if (unanswered === null || thinking) return;
        const left = unanswered + QUICK_ASK_SLOW_MS - Date.now();
        if (left <= 0) return;
        const timer = setTimeout(() => recheck((count) => count + 1), left + 50);
        return () => clearTimeout(timer);
    }, [unanswered, thinking]);
    const status = quickAskStatus({
        waitingForPerson: Object.keys(session?.agentState?.requests ?? {}).length > 0 || questions.length > 0,
        thinking, toolRunning: wait !== null, unsent: unsent !== null, unanswered, answered: rows.at(-1)?.kind === 'answer', now: Date.now(),
    });
    const waitLabel = status === 'thinking' ? wait?.waitLabel ?? null : null;

    const deep = () => {
        const upgraded = upgradeQuickAskSessionToDeep(sessionId);
        if (upgraded) releaseQuickAskWarmSession(sessionId);
        else detachQuickAskWarmCache(sessionId);
        closeLoungeQuickAsk();
        navigateToSession(sessionId);
    };
    const restore = () => { setRestored(true); restoreLoungeQuickAsk(); };
    const send = async (raw: string) => {
        const text = raw.trim();
        if (!text) return;
        setDraft((current) => (current.trim() === text ? '' : current));
        try {
            await sync.sendMessage(sessionId, text);
        } catch {
            setDraft((current) => current || text);
            showToast(t('lmc.quickAsk.sendFailed'), 'error');
        }
    };
    const resend = async () => {
        if (unsent === null) return;
        markLoungeQuickAskUnsent(sessionId, null);
        try {
            // Under the same id, so a message that did arrive is not there twice.
            if (turn) await sync.sendMessage(sessionId, unsent, { clientMessageId: turn.anchorId, displayText: displayQuestion });
            else await sync.sendMessage(sessionId, unsent);
        } catch {
            markLoungeQuickAskUnsent(sessionId, unsent);
        }
    };
    const stop = () => { void sessionAbort(sessionId).catch(() => showToast(t('lmc.quickAsk.stopFailed'), 'error')); };

    React.useEffect(() => {
        if (!isWeb || !open || minimized) return;
        const onKeyDown = (event: KeyboardEvent) => {
            // A dialog or the full-screen reader above answers for itself.
            if (event.key !== 'Escape' || event.isComposing || document.querySelector('[data-lmc-dialog],[aria-modal="true"],[data-testid="hub-reader"]')) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            minimizeLoungeQuickAsk();
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [open, minimized]);

    const desktop = width >= DESKTOP;
    const edge = desktop ? 24 : 16;
    // The field takes focus without letting the browser scroll to it, so on a phone the sheet itself stands on the keyboard.
    const view = useVisualViewportBounds(!desktop && card.mounted);
    const hidden = desktop ? 0 : view.layoutHeight - view.height - view.offsetTop;
    const keyboard = hidden > KEYBOARD_MIN ? Math.round(hidden) : 0;
    return (
        <>
            {card.mounted ? (
                <Card desktop={desktop} leaving={!open || minimized} width={desktop ? Math.min(460, width - 48) : undefined}
                    maxHeight={desktop ? Math.min(Math.round(height * 0.74), 640) : Math.round(Math.min(height * 0.82, keyboard ? view.height - 12 : height))}
                    bottomInset={desktop || keyboard ? 0 : insets.bottom} keyboard={keyboard}>
                    <Header status={status} waitLabel={waitLabel} onDeep={deep} />
                    <Stream rows={rows} sessionId={sessionId} status={status} wait={wait} askedAt={askedAt} unsent={unsent !== null} onDeep={deep} onResend={() => void resend()} onOption={(option) => void send(option.prompt ?? option.title)} />
                    <Composer value={draft} onChange={setDraft} onSend={() => void send(draft)} onStop={thinking && rigCanAbort(session?.metadata) ? stop : null} autoFocus={restored && desktop} />
                </Card>
            ) : null}
            {pill.mounted ? <Pill status={status} waitLabel={waitLabel} leaving={!open || !minimized} maxWidth={width - edge * 2} right={edge} bottom={Math.max(edge, insets.bottom + 8) + lift} onPress={restore} /> : null}
        </>
    );
}

function Card({ desktop, leaving, width, maxHeight, bottomInset, keyboard, children }: { desktop: boolean; leaving: boolean; width?: number; maxHeight: number; bottomInset: number; keyboard: number; children: React.ReactNode }) {
    const c = useLoungePalette();
    const look = {
        maxHeight, backgroundColor: c.paper, borderColor: c.line, overflow: 'hidden' as const,
        ...webStyle({ boxShadow: c.dark ? '0 24px 64px rgba(0,0,0,.55)' : '0 2px 6px rgba(24,24,27,.06), 0 24px 64px rgba(24,24,27,.18)' }),
    };
    const motion = (name: string) => webData({ lmcLoungeQuick: leaving ? `${name}-leaving` : name });
    if (desktop) {
        return (
            <View testID="lounge-quick-ask" role="dialog" aria-label={t('lmc.quickAsk.title')} pointerEvents={leaving ? 'none' : 'auto'} {...motion('card')}
                style={[{ position: 'absolute', right: 24, bottom: 24, width, borderRadius: 20, borderWidth: 1, zIndex: ABOVE }, look]}>
                {children}
            </View>
        );
    }
    return (
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} pointerEvents={leaving ? 'none' : 'box-none'} style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, justifyContent: 'flex-end', zIndex: ABOVE }}>
            <View {...motion('veil')} style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }}>
                <Pressable testID="lounge-quick-ask-backdrop" interaction="none" accessibilityRole="button" accessibilityLabel={t('lmc.quickAsk.minimize')} onPress={minimizeLoungeQuickAsk} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.42)' }} />
            </View>
            <View testID="lounge-quick-ask" role="dialog" aria-label={t('lmc.quickAsk.title')} {...motion('sheet')}
                style={[{ borderTopLeftRadius: 20, borderTopRightRadius: 20, borderTopWidth: 1, paddingBottom: bottomInset, marginBottom: keyboard }, look]}>
                {children}
            </View>
        </KeyboardAvoidingView>
    );
}

const STATUS_LABEL: Record<QuickAskStatus, 'lmc.quickAsk.thinking' | 'lmc.quickAsk.answered' | 'lmc.quickAsk.needsYou' | 'lmc.quickAsk.noReply'> = {
    thinking: 'lmc.quickAsk.thinking', done: 'lmc.quickAsk.answered', attention: 'lmc.quickAsk.needsYou', stuck: 'lmc.quickAsk.noReply',
};

const statusText = (status: QuickAskStatus, waitLabel: string | null) => (waitLabel ? t('lmc.quickAsk.waitingFor', { name: waitLabel }) : t(STATUS_LABEL[status]));

function StatusMark({ status }: { status: QuickAskStatus }) {
    const c = useLoungePalette();
    return <Dot color={status === 'attention' ? amber(c.dark) : status === 'stuck' ? c.mute : status === 'thinking' ? c.accent : c.live} breathing={status === 'thinking'} />;
}
const amber = (dark: boolean) => (dark ? '#FBBF24' : '#B45309');

function Header({ status, waitLabel, onDeep }: { status: QuickAskStatus; waitLabel: string | null; onDeep: () => void }) {
    const c = useLoungePalette();
    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: 20, paddingRight: 10, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: c.line }}>
            <View style={{ flex: 1, minWidth: 0 }}>
                <Text accessibilityRole="header" numberOfLines={1} style={{ fontSize: 17, lineHeight: 24, color: c.ink, ...serif }}>{t('lmc.quickAsk.title')}</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <StatusMark status={status} />
                    <Text testID="lounge-quick-ask-status" accessibilityLiveRegion="polite" numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, lineHeight: 18, color: c.mute }}>{statusText(status, waitLabel)}</Text>
                </View>
            </View>
            <LoungeButton testID="lounge-quick-ask-deep" kind="primary" size={36} trail label={t('lmc.quickAsk.deep')} onPress={onDeep} style={{ paddingHorizontal: 14, marginRight: 4 }} />
            <IconButton testID="lounge-quick-ask-minimize" icon="remove" label={t('lmc.quickAsk.minimize')} onPress={minimizeLoungeQuickAsk} />
            <IconButton testID="lounge-quick-ask-close" icon="close" label={t('lmc.common.close')} onPress={closeLoungeQuickAsk} />
        </View>
    );
}

function IconButton({ icon, label, testID, onPress }: { icon: keyof typeof Ionicons.glyphMap; label: string; testID: string; onPress: () => void }) {
    const c = useLoungePalette();
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} tooltip={label} onPress={onPress} hitSlop={4}
            style={({ pressed }) => ({ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}>
            <Ionicons name={icon} size={19} color={c.sub} />
        </Pressable>
    );
}

/** Counts by itself, so the answers above are not drawn again every second. */
function Activity({ wait, askedAt }: { wait: RunningToolWait | null; askedAt: number }) {
    const c = useLoungePalette();
    const [, tick] = React.useState(0);
    // Nothing ran before the question was asked, whatever the other computer's clock says.
    const since = wait ? Math.max(wait.startedAt, askedAt) : null;
    React.useEffect(() => {
        if (since === null) return;
        const timer = setInterval(() => tick((count) => count + 1), 1000);
        return () => clearInterval(timer);
    }, [since]);
    const seconds = since === null ? 0 : Math.max(0, Math.floor((Date.now() - since) / 1000));
    const name = wait?.waitLabel;
    const label = !wait ? t('lmc.quickAsk.thinking')
        : name ? (seconds >= COUNT_EXTERNAL ? t('lmc.quickAsk.waitingForSeconds', { name, seconds }) : t('lmc.quickAsk.waitingFor', { name }))
            : seconds >= COUNT_OWN ? t('lmc.quickAsk.workingSeconds', { seconds }) : t('lmc.quickAsk.working');
    return (
        <View style={{ gap: 2 }}>
            <View testID="lounge-quick-ask-activity" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Dot color={c.accent} breathing />
                <Text style={{ flexShrink: 1, fontSize: 13, lineHeight: 20, color: c.mute, fontVariant: ['tabular-nums'] }}>{label}</Text>
            </View>
            {name && seconds >= EXPLAIN ? <Text testID="lounge-quick-ask-slow" style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>{t('lmc.quickAsk.waitingLong')}</Text> : null}
        </View>
    );
}

function Stream({ rows, sessionId, status, wait, askedAt, unsent, onDeep, onResend, onOption }: {
    rows: QuickAskRow[]; sessionId: string; status: QuickAskStatus; wait: RunningToolWait | null; askedAt: number; unsent: boolean; onDeep: () => void; onResend: () => void; onOption: (option: Option) => void;
}) {
    const c = useLoungePalette();
    const scroll = React.useRef<ScrollView>(null);
    const following = React.useRef(true);
    const lastY = React.useRef(0);
    const placed = React.useRef(false);
    // The answers keep their parsed Markdown while the card around them changes.
    const pick = React.useRef(onOption);
    pick.current = onOption;
    const choose = React.useCallback((option: Option) => pick.current(option), []);
    const asked = rows.filter((row) => row.kind === 'user').at(-1)?.id;
    // Whoever asks again wants to see that question, wherever they had scrolled to.
    React.useLayoutEffect(() => { following.current = true; }, [asked]);
    const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
        const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
        // A smooth scroll to the end passes through the middle, but only a person goes up.
        if (contentSize.height - layoutMeasurement.height - contentOffset.y < NEAR_END) following.current = true;
        else if (contentOffset.y < lastY.current - 2) following.current = false;
        lastY.current = contentOffset.y;
    };
    const follow = () => {
        if (following.current) scroll.current?.scrollToEnd({ animated: placed.current && smoothScroll() });
        placed.current = true;
    };
    return (
        <ScrollView ref={scroll} testID="lounge-quick-ask-stream" onScroll={onScroll} scrollEventThrottle={32} onContentSizeChange={follow} keyboardShouldPersistTaps="handled"
            style={[{ flexGrow: 0, flexShrink: 1, minHeight: 0 }, webStyle({ overscrollBehavior: 'contain' })]} contentContainerStyle={{ paddingHorizontal: 20, paddingVertical: 18, gap: 14, minHeight: 132 }}>
            {rows.map((row) => <Row key={row.id} row={row} sessionId={sessionId} onOption={choose} />)}
            {status === 'thinking' ? <Activity wait={wait} askedAt={askedAt} /> : null}
            {status === 'attention' ? (
                <View testID="lounge-quick-ask-handoff" role="alert" style={{ borderRadius: 14, borderWidth: 1, borderColor: c.dark ? 'rgba(251,191,36,0.34)' : 'rgba(180,83,9,0.28)', backgroundColor: c.dark ? 'rgba(251,191,36,0.10)' : 'rgba(245,158,11,0.10)', padding: 14, gap: 12, alignItems: 'flex-start' }}>
                    <Text style={{ fontSize: 14, lineHeight: 22, color: amber(c.dark), ...Typography.default('semiBold') }}>{t('lmc.quickAsk.handoff')}</Text>
                    <LoungeButton testID="lounge-quick-ask-handoff-deep" kind="primary" size={36} trail label={t('lmc.quickAsk.deep')} onPress={onDeep} />
                </View>
            ) : null}
            {status === 'stuck' ? (
                <View testID="lounge-quick-ask-stuck" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
                    <Text style={{ flexShrink: 1, fontSize: 13, lineHeight: 20, color: c.mute }}>{t(unsent ? 'lmc.quickAsk.unsent' : 'lmc.quickAsk.noReplyHint')}</Text>
                    {unsent ? <LoungeButton testID="lounge-quick-ask-resend" kind="outline" size={34} label={t('common.retry')} onPress={onResend} /> : null}
                </View>
            ) : null}
        </ScrollView>
    );
}

const Row = React.memo(function Row({ row, sessionId, onOption }: { row: QuickAskRow; sessionId: string; onOption: (option: Option) => void }) {
    const c = useLoungePalette();
    const failure = React.useMemo(() => (row.kind === 'answer' ? parseTurnErrorNotice(row.text) : null), [row.kind, row.text]);
    if (row.kind === 'user') {
        return (
            <View testID="lounge-quick-ask-question" style={{ alignSelf: 'flex-end', maxWidth: '86%', borderRadius: 16, paddingHorizontal: 14, paddingVertical: 9, backgroundColor: c.dark ? 'rgba(255,255,255,0.09)' : 'rgba(24,24,27,0.06)' }}>
                <Text selectable style={{ fontSize: 14, lineHeight: 22, color: c.ink }}>{row.text}</Text>
            </View>
        );
    }
    return (
        <View testID="lounge-quick-ask-answer" style={{ minWidth: 0 }}>
            {failure ? <TurnErrorCallout notice={failure} /> : <MarkdownView markdown={row.text} sessionId={sessionId} messageId={row.id} inferOptions onOptionPress={onOption} />}
        </View>
    );
}, (before, after) => before.row.id === after.row.id && before.row.text === after.row.text && before.sessionId === after.sessionId && before.onOption === after.onOption);

function Composer({ value, onChange, onSend, onStop, autoFocus }: { value: string; onChange: (text: string) => void; onSend: () => void; onStop: (() => void) | null; autoFocus: boolean }) {
    const c = useLoungePalette();
    const input = React.useRef<MultiTextInputHandle>(null);
    const valueRef = React.useRef(value);
    valueRef.current = value;
    React.useEffect(() => { if (autoFocus) input.current?.focus(); }, []);
    const dictation = useVoiceDictation({
        scopeKey: 'lounge-quick-ask',
        enabled: true,
        onText: (spoken) => {
            const cur = valueRef.current.trim();
            onChange(cur ? `${cur} ${spoken}` : spoken);
        },
    });
    const ready = value.trim().length > 0;
    const micRecording = dictation.phase === 'recording';
    const micTranscribing = dictation.phase === 'transcribing';
    const micLabel = micRecording
        ? t('lmc.voice.stop')
        : micTranscribing
            ? t('lmc.voice.transcribing')
            : t('lmc.voice.start');
    const onKeyPress = (event: KeyPressEvent) => {
        if (!isWeb || event.key !== 'Enter' || event.shiftKey) return false;
        if (ready && !event.repeat) {
            if (dictation.phase !== 'idle') dictation.cancel();
            onSend();
        }
        return true;
    };
    return (
        <View style={{ gap: 4 }}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 6, margin: 12, marginTop: 4, marginBottom: dictation.errorKey ? 2 : 12, paddingLeft: 16, paddingRight: 5, paddingVertical: 5, borderRadius: 24, borderWidth: 1, borderColor: c.line, backgroundColor: c.soft }}>
                <View testID="lounge-quick-ask-input" style={{ flex: 1, minWidth: 0 }}>
                    <MultiTextInput ref={input} value={value} onChangeText={onChange} onKeyPress={onKeyPress} placeholder={micRecording ? t('lmc.voice.recording') : micTranscribing ? t('lmc.voice.transcribing') : t('lmc.quickAsk.placeholder')} lineHeight={24} maxHeight={96} paddingTop={6} paddingBottom={6} />
                </View>
                {dictation.available ? (
                    <Pressable
                        testID="lounge-quick-ask-mic"
                        accessibilityRole="button"
                        accessibilityLabel={micLabel}
                        accessibilityState={{ selected: micRecording, busy: micTranscribing }}
                        tooltip={micLabel}
                        onPress={dictation.toggle}
                        {...webData({ lmcLoungePress: 'true' })}
                        style={({ pressed }) => ({
                            width: 36,
                            height: 36,
                            borderRadius: 18,
                            alignItems: 'center',
                            justifyContent: 'center',
                            backgroundColor: micRecording ? c.danger : 'transparent',
                            opacity: pressed ? 0.75 : 1,
                        })}
                    >
                        {micTranscribing ? (
                            <ActivityIndicator size="small" color={c.ink} />
                        ) : (
                            <Ionicons name={micRecording ? 'stop' : 'mic-outline'} size={micRecording ? 14 : 18} color={micRecording ? '#ffffff' : c.sub} />
                        )}
                    </Pressable>
                ) : null}
                {onStop ? <RoundAction testID="lounge-quick-ask-stop" icon="stop" label={t('lmc.quickAsk.stop')} onPress={onStop} /> : null}
                {/* While an answer is coming, Stop is enough until something is typed. */}
                {onStop && !ready ? null : <RoundAction testID="lounge-quick-ask-send" icon="arrow-up" label={t('lmc.quickAsk.send')} filled={ready} disabled={!ready} onPress={() => { if (dictation.phase !== 'idle') dictation.cancel(); onSend(); }} />}
            </View>
            {dictation.errorKey ? (
                <Text testID="lounge-quick-ask-mic-error" style={{ fontSize: 12, lineHeight: 16, paddingHorizontal: 22, paddingBottom: 8, color: c.danger }}>
                    {t(dictation.errorKey)}
                </Text>
            ) : null}
        </View>
    );
}

function RoundAction({ icon, label, testID, onPress, filled = false, disabled = false }: { icon: keyof typeof Ionicons.glyphMap; label: string; testID: string; onPress: () => void; filled?: boolean; disabled?: boolean }) {
    const c = useLoungePalette();
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} tooltip={label} onPress={onPress} {...webData({ lmcLoungePress: 'true' })}
            style={({ pressed }) => ({ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: filled ? c.ink : c.soft, opacity: pressed ? 0.75 : 1 })}>
            <Ionicons name={icon} size={icon === 'stop' ? 14 : 18} color={filled ? c.canvas : disabled ? c.mute : c.ink} />
        </Pressable>
    );
}

function Pill({ status, waitLabel, leaving, maxWidth, right, bottom, onPress }: { status: QuickAskStatus; waitLabel: string | null; leaving: boolean; maxWidth: number; right: number; bottom: number; onPress: () => void }) {
    const c = useLoungePalette();
    const label = `${t('lmc.quickAsk.title')} · ${status === 'done' ? t('lmc.quickAsk.viewAnswer') : statusText(status, waitLabel)}`;
    return (
        <View pointerEvents={leaving ? 'none' : 'box-none'} {...webData({ lmcLoungeQuick: leaving ? 'pill-leaving' : 'pill' })} style={{ position: 'absolute', right, bottom, maxWidth, zIndex: ABOVE }}>
            <Pressable testID="lounge-quick-ask-pill" accessibilityRole="button" accessibilityLabel={`${t('lmc.quickAsk.restore')}, ${label}`} onPress={onPress} {...webData({ lmcLoungePress: 'true' })}
                style={({ pressed }) => [
                    { height: 44, borderRadius: 22, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', gap: 9, borderWidth: 1, borderColor: c.line, backgroundColor: c.paper, opacity: pressed ? 0.8 : 1 },
                    webStyle({ boxShadow: c.dark ? '0 12px 32px rgba(0,0,0,.45)' : '0 1px 3px rgba(24,24,27,.08), 0 12px 32px rgba(24,24,27,.16)' }),
                ]}>
                <StatusMark status={status} />
                <Text accessibilityLiveRegion="polite" numberOfLines={1} style={{ flexShrink: 1, fontSize: 14, lineHeight: 20, color: c.ink, ...Typography.default('semiBold') }}>{label}</Text>
            </Pressable>
        </View>
    );
}
