/**
 * Seamless Voice Commander hook (Skydive-style hands-free control loop):
 * - Captures speech with Web Audio RMS VAD (auto-commits on trailing silence) or browser SpeechRecognition
 * - Routes intent via `/v1/lmc/voice/command` (sub-2ms deterministic fast-path + optional Director LLM)
 * - Supports true barge-in (interrupts active TTS immediately, aborts & steers busy turns)
 * - Safety-gates permission approvals with an explicit confirmation chip showing session/tool/action
 *   and re-verifying live pending request state before calling `sessionAllow`
 * - Enforces run-generation and session-switch guards across all async boundaries
 */
import * as React from 'react';
import { Platform } from 'react-native';
import { usePathname, useRouter } from 'expo-router';
import type { VoiceCommandAction, VoiceCommandContext, VoicePublicConfig } from 'lmc-wire';
import {
    getVoiceConfig,
    routeVoiceCommandApi,
    transcribeVoiceAudio,
    VoiceAudioTooLargeError,
} from '@/sync/apiVoiceProxy';
import { dispatchSpecialist, useSpecialistsRoster } from '@/sync/apiSpecialists';
import { sessionAbort, sessionAllow, sessionDeny } from '@/sync/ops';
import { storage, useLocalSetting } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { navigateToSession } from '@/hooks/useNavigateToSession';
import { getDateLocale, isChineseLanguage } from '@/text';
import { useBriefingsStore } from '../briefings/briefingsStore';
import {
    browserSpeechRecognition,
    recorderEnv,
    subscribeVoiceConfigInvalidation,
    type VoiceEngine,
} from '../useVoiceDictation';
import { startSpeechDictation, type VoiceFailure } from '../voiceRecorder';
import { startVadVoiceRecording } from './voiceVad';
import { speakShortConfirmation, type SpeechHandle } from './voiceSpeech';
import { useVoiceCommanderBridge } from './voiceCommanderBridge';
import { isHiddenSpecialistSession } from '@/utils/lmc/specialistSessionVisibility';

export type VoiceCommanderPhase =
    | 'idle'
    | 'listening'
    | 'transcribing'
    | 'routing'
    | 'confirming'
    | 'speaking';

export interface PendingVoiceConfirmation {
    action: VoiceCommandAction;
    transcript: string;
    spokenReply: string;
    summary: string;
    targetSessionId?: string;
    targetSessionTitle?: string;
    targetToolName?: string;
    operationLabel: string;
}

const CONFIG_STALE_MS = 60_000;
let commanderConfigCache: { token: string; at: number; promise: Promise<VoicePublicConfig | null> } | null = null;

function loadCommanderConfig(token: string): Promise<VoicePublicConfig | null> {
    if (!commanderConfigCache || commanderConfigCache.token !== token || Date.now() - commanderConfigCache.at > CONFIG_STALE_MS) {
        commanderConfigCache = {
            token,
            at: Date.now(),
            promise: getVoiceConfig().then((r) => r.config).catch(() => null),
        };
    }
    return commanderConfigCache.promise;
}

export function resetVoiceCommanderCacheForTests(): void {
    commanderConfigCache = null;
}

function activeSessionIdFromPath(pathname: string): string | undefined {
    const m = /^\/session\/([^/?#]+)/.exec(pathname || '');
    return m?.[1] ? decodeURIComponent(m[1]) : undefined;
}

function sessionTitleOf(session: any): string {
    const raw = session?.metadata?.summary?.text
        || session?.metadata?.name
        || session?.metadata?.title
        || session?.metadata?.path?.split(/[\\/]/).filter(Boolean).pop()
        || session?.id
        || '';
    return String(raw).trim().slice(0, 120);
}

function getLivePendingRequest(sessionId: string, permissionId: string): { toolName: string; sessionTitle: string } | null {
    const sess = storage.getState().sessions?.[sessionId];
    const req = sess?.agentState?.requests?.[permissionId] as { tool?: unknown } | undefined;
    if (!sess || !req) return null;
    const toolName = typeof req.tool === 'string' && req.tool.trim() ? req.tool.trim().slice(0, 120) : 'Tool';
    return { toolName, sessionTitle: sessionTitleOf(sess) || sessionId };
}

export function buildVoiceCommandContext(pathname: string, specialistsRoster: ReadonlyArray<{ id: string; name: string; role?: string }>): VoiceCommandContext {
    const state = storage.getState();
    const sessionsMap = state.sessions ?? {};
    const activeSessionId = activeSessionIdFromPath(pathname);
    const activeSession = activeSessionId ? sessionsMap[activeSessionId] : undefined;
    const inReadingRoom = /^\/briefings\b/.test(pathname || '');

    const pendingPermissions: NonNullable<VoiceCommandContext['pendingPermissions']> = [];
    const reqs = activeSession?.agentState?.requests;
    if (activeSessionId && reqs && typeof reqs === 'object') {
        for (const [reqId, reqVal] of Object.entries(reqs)) {
            if (pendingPermissions.length >= 12) break;
            const rec = reqVal as { tool?: unknown } | null;
            pendingPermissions.push({
                id: reqId,
                sessionId: activeSessionId,
                toolName: typeof rec?.tool === 'string' && rec.tool.trim() ? rec.tool.trim().slice(0, 120) : 'Tool',
            });
        }
    }

    const recentSessions = Object.values(sessionsMap)
        .filter((s: any) => s && typeof s.id === 'string' && s.id !== activeSessionId && !isHiddenSpecialistSession(s))
        .sort((a: any, b: any) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
        .slice(0, 18)
        .map((s: any) => ({
            id: String(s.id),
            title: sessionTitleOf(s) || String(s.id),
            active: Boolean(s.active),
        }));

    const specById = new Map<string, { id: string; name: string; role?: string }>();
    for (const sp of specialistsRoster) {
        if (sp?.id && sp?.name) specById.set(sp.id, { id: sp.id, name: sp.name, ...(sp.role ? { role: sp.role } : {}) });
    }
    const loungeSpecs = useBriefingsStore.getState().overview?.liveSpecialists ?? [];
    for (const sp of loungeSpecs) {
        if (sp?.id && sp?.name && !specById.has(sp.id)) {
            specById.set(sp.id, { id: sp.id, name: sp.name, ...(sp.role ? { role: sp.role } : {}) });
        }
    }

    return {
        ...(activeSessionId ? { activeSessionId } : {}),
        ...(activeSession ? { activeSessionTitle: sessionTitleOf(activeSession) } : {}),
        ...(activeSession ? { activeSessionBusy: Boolean(activeSession.thinking) } : {}),
        ...(inReadingRoom ? { inReadingRoom: true } : {}),
        ...(pendingPermissions.length > 0 ? { pendingPermissions } : {}),
        ...(recentSessions.length > 0 ? { recentSessions } : {}),
        ...(specById.size > 0 ? { specialists: [...specById.values()].slice(0, 24) } : {}),
    };
}

export function useVoiceCommander(enabled = true) {
    const pathname = usePathname();
    const router = useRouter();
    const browserOptIn = useLocalSetting('voiceBrowserSpeechEnabled');
    const specialistsRoster = useSpecialistsRoster();

    const [config, setConfig] = React.useState<VoicePublicConfig | null>(null);
    const [phase, setPhase] = React.useState<VoiceCommanderPhase>('idle');
    const [level, setLevel] = React.useState(0);
    const [transcript, setTranscript] = React.useState('');
    const [statusLine, setStatusLine] = React.useState('');
    const [errorText, setErrorText] = React.useState<string | null>(null);
    const [muted, setMuted] = React.useState(false);
    const [pendingConfirm, setPendingConfirm] = React.useState<PendingVoiceConfirmation | null>(null);

    const runRef = React.useRef(0);
    const recRef = React.useRef<{ stop(): void; cancel(): void } | null>(null);
    const netAbortRef = React.useRef<AbortController | null>(null);
    const speechRef = React.useRef<SpeechHandle | null>(null);
    const autoClearTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const mutedRef = React.useRef(muted);
    mutedRef.current = muted;
    const pathnameRef = React.useRef(pathname);
    pathnameRef.current = pathname;
    const specialistsRef = React.useRef(specialistsRoster);
    specialistsRef.current = specialistsRoster;
    const prevSessionIdRef = React.useRef<string | undefined>(activeSessionIdFromPath(pathname));

    React.useEffect(() => {
        if (Platform.OS !== 'web' || !enabled) return;
        let alive = true;
        let loadSeq = 0;
        const load = (force = false) => {
            const token = sync.getCredentials()?.token;
            if (!token) return;
            const mySeq = ++loadSeq;
            if (force) commanderConfigCache = null;
            void loadCommanderConfig(token).then((next) => {
                if (alive && mySeq === loadSeq && sync.getCredentials()?.token === token) {
                    setConfig(next);
                }
            });
        };
        load();
        const unsub = subscribeVoiceConfigInvalidation(() => load(true));
        return () => {
            alive = false;
            unsub();
        };
    }, [enabled]);

    const commanderAllowed = config?.commanderEnabled !== false;
    const engine: VoiceEngine | null = !enabled || !commanderAllowed ? null
        : config?.enabled && recorderEnv() ? 'server'
            : browserOptIn && browserSpeechRecognition() ? 'browser'
                : null;
    const onSessionPage = Boolean(activeSessionIdFromPath(pathname));
    const inputMode = useVoiceCommanderBridge((s) => s.inputMode);
    const setInputMode = useVoiceCommanderBridge((s) => s.setInputMode);

    const clearAutoReset = React.useCallback(() => {
        if (autoClearTimerRef.current !== null) {
            clearTimeout(autoClearTimerRef.current);
            autoClearTimerRef.current = null;
        }
    }, []);

    const stopSpeech = React.useCallback(() => {
        speechRef.current?.cancel();
        speechRef.current = null;
    }, []);

    const cancel = React.useCallback(() => {
        runRef.current += 1;
        clearAutoReset();
        stopSpeech();
        recRef.current?.cancel();
        recRef.current = null;
        netAbortRef.current?.abort();
        netAbortRef.current = null;
        setLevel(0);
        setPendingConfirm(null);
        // The collapse timer is gone by now, so a leftover line would keep the HUD open for good.
        setStatusLine('');
        setTranscript('');
        setErrorText(null);
        setPhase('idle');
    }, [clearAutoReset, stopSpeech]);

    React.useEffect(() => cancel, [cancel]);

    // If the user switches away from the active session mid-flow, invalidate pending confirmations or in-flight capture/routing.
    React.useEffect(() => {
        const currentSid = activeSessionIdFromPath(pathname);
        if (prevSessionIdRef.current !== currentSid) {
            prevSessionIdRef.current = currentSid;
            if (phase === 'listening' || phase === 'transcribing' || phase === 'routing' || phase === 'confirming') {
                cancel();
            }
        }
    }, [cancel, pathname, phase]);

    const scheduleAutoCollapse = React.useCallback((delayMs = 5_500) => {
        clearAutoReset();
        autoClearTimerRef.current = setTimeout(() => {
            setStatusLine('');
            setTranscript('');
            setErrorText(null);
        }, delayMs);
    }, [clearAutoReset]);

    const speakFeedback = React.useCallback((run: number, replyText: string) => {
        if (run !== runRef.current) return;
        setStatusLine(replyText);
        if (mutedRef.current || !replyText.trim()) {
            setPhase('idle');
            scheduleAutoCollapse();
            return;
        }
        setPhase('speaking');
        const handle = speakShortConfirmation(replyText, {
            lang: getDateLocale(),
            useServerTts: config?.ttsConfigured === true,
            muted: mutedRef.current,
        });
        speechRef.current = handle;
        void handle.done.then(() => {
            if (run !== runRef.current) return;
            speechRef.current = null;
            setPhase('idle');
            scheduleAutoCollapse();
        });
    }, [config?.ttsConfigured, scheduleAutoCollapse]);

    const executeAction = React.useCallback(async (
        run: number,
        action: VoiceCommandAction,
        replyText: string,
        capturedSessionId: string | undefined,
    ) => {
        if (run !== runRef.current) return;
        const zh = isChineseLanguage();
        const liveSessions = storage.getState().sessions ?? {};
        const currentSessionId = activeSessionIdFromPath(pathnameRef.current);

        const assertSameSessionContext = () =>
            run === runRef.current && activeSessionIdFromPath(pathnameRef.current) === capturedSessionId;

        try {
            switch (action.type) {
                case 'abort_turn': {
                    if (!capturedSessionId || !assertSameSessionContext()) return;
                    await sessionAbort(capturedSessionId);
                    break;
                }
                case 'interrupt_and_steer': {
                    if (!capturedSessionId || !assertSameSessionContext() || !liveSessions[capturedSessionId]) {
                        setErrorText(zh ? '当前会话已切换，已取消插话改向' : 'Session changed; steering cancelled.');
                        setPhase('idle');
                        scheduleAutoCollapse();
                        return;
                    }
                    await sessionAbort(capturedSessionId).catch(() => {});
                    if (!assertSameSessionContext()) {
                        return;
                    }
                    await sync.sendMessage(capturedSessionId, action.text);
                    break;
                }
                case 'approve_permission': {
                    if (!assertSameSessionContext()) return;
                    const liveReq = getLivePendingRequest(action.sessionId, action.permissionId);
                    if (!liveReq) {
                        setErrorText(zh ? '该待审批请求已失效或已被处理' : 'Pending approval request is no longer active.');
                        setPhase('idle');
                        scheduleAutoCollapse();
                        return;
                    }
                    await sessionAllow(action.sessionId, action.permissionId);
                    break;
                }
                case 'reject_permission': {
                    if (!assertSameSessionContext()) return;
                    const liveReq = getLivePendingRequest(action.sessionId, action.permissionId);
                    if (!liveReq) {
                        setErrorText(zh ? '该待审批请求已失效或已被处理' : 'Pending approval request is no longer active.');
                        setPhase('idle');
                        scheduleAutoCollapse();
                        return;
                    }
                    await sessionDeny(action.sessionId, action.permissionId, undefined, undefined, undefined, action.reason);
                    break;
                }
                case 'switch_session':
                    if (!assertSameSessionContext()) return;
                    if (!liveSessions[action.sessionId]) {
                        setErrorText(zh ? '目标会话已不可用' : 'Target session is no longer available.');
                        setPhase('idle');
                        scheduleAutoCollapse();
                        return;
                    }
                    navigateToSession(router as any, action.sessionId);
                    break;
                case 'open_route':
                    if (!assertSameSessionContext()) return;
                    if (action.route === 'reading_room') router.push('/briefings' as any);
                    else if (action.route === 'resources') router.push('/resources' as any);
                    else if (action.route === 'inbox') router.push('/inbox' as any);
                    else router.push('/new' as any);
                    break;
                case 'dispatch_specialist':
                    if (!assertSameSessionContext()) return;
                    await dispatchSpecialist(action.specialistId, {
                        title: action.prompt.slice(0, 48),
                        prompt: action.prompt,
                    });
                    break;
                case 'reading_room_ask':
                    if (!assertSameSessionContext()) return;
                    router.push({ pathname: '/briefings', params: { ask: action.question } } as any);
                    break;
                case 'send_to_session': {
                    // Enforce unified run-generation AND captured session snapshot guard even when action.sessionId is explicit.
                    if (!assertSameSessionContext()) {
                        return;
                    }
                    const targetId = action.sessionId || capturedSessionId;
                    if (!targetId || !liveSessions[targetId]) {
                        setErrorText(zh ? '请先进入有效会话再发送语音指令' : 'Open an active session first to send voice instructions.');
                        setPhase('idle');
                        scheduleAutoCollapse();
                        return;
                    }
                    await sync.sendMessage(targetId, action.text);
                    break;
                }
                case 'noop':
                    break;
            }
            const navigatesAway = action.type === 'switch_session'
                || action.type === 'open_route'
                || action.type === 'reading_room_ask';
            if (run !== runRef.current || (!navigatesAway && !assertSameSessionContext())) return;
            speakFeedback(run, replyText);
        } catch {
            if (!assertSameSessionContext()) return;
            setErrorText(zh ? '语音指令执行失败，请稍后重试' : 'Voice command failed. Please retry.');
            setPhase('idle');
            scheduleAutoCollapse();
        }
    }, [router, scheduleAutoCollapse, speakFeedback]);

    const handleTranscript = React.useCallback(async (run: number, heard: string, capturedSessionId: string | undefined) => {
        if (run !== runRef.current) return;
        const clean = heard.trim();
        const zh = isChineseLanguage();
        if (!clean) {
            setErrorText(zh ? '未听到有效语音' : 'No speech detected.');
            setPhase('idle');
            scheduleAutoCollapse();
            return;
        }
        setTranscript(clean);
        if (capturedSessionId && useVoiceCommanderBridge.getState().inputMode === 'dictate') {
            const currentSessionId = activeSessionIdFromPath(pathnameRef.current);
            const registered = useVoiceCommanderBridge.getState().fillComposer;
            const inserted = Boolean(
                currentSessionId === capturedSessionId
                && registered
                && registered.sessionId === capturedSessionId
                && registered.fill(clean),
            );
            if (inserted) {
                setStatusLine(zh ? '已填入输入框' : 'Inserted into composer');
                setPhase('idle');
                scheduleAutoCollapse(2_400);
            } else {
                // Strictly terminate in dictate-only mode; never fall through to voice command execution.
                setErrorText(zh ? '当前会话输入框未就绪，已保留识别内容，请重试' : 'Composer not ready; transcript preserved—please retry.');
                setPhase('idle');
                scheduleAutoCollapse(6_000);
            }
            return;
        }
        setPhase('routing');
        const ctrl = new AbortController();
        netAbortRef.current = ctrl;
        try {
            const ctx = buildVoiceCommandContext(pathnameRef.current, specialistsRef.current);
            const routed = await routeVoiceCommandApi({
                transcript: clean,
                locale: getDateLocale(),
                context: ctx,
            }, ctrl.signal);
            if (run !== runRef.current) return;
            netAbortRef.current = null;
            if (routed.requiresConfirm || routed.action.type === 'approve_permission') {
                if (routed.action.type === 'approve_permission') {
                    const liveReq = getLivePendingRequest(routed.action.sessionId, routed.action.permissionId);
                    if (!liveReq) {
                        setErrorText(zh ? '该待审批请求已失效或已被处理' : 'Pending approval request is no longer active.');
                        setPhase('idle');
                        scheduleAutoCollapse();
                        return;
                    }
                    // Only skip the confirm chip if server explicitly marked requiresConfirm=false (e.g. verbal "确认批准")
                    if (!routed.requiresConfirm) {
                        await executeAction(run, routed.action, routed.spokenReply, capturedSessionId);
                        return;
                    }
                    setPendingConfirm({
                        action: routed.action,
                        transcript: clean,
                        spokenReply: routed.spokenReply,
                        summary: routed.spokenReply,
                        targetSessionId: routed.action.sessionId,
                        targetSessionTitle: liveReq.sessionTitle,
                        targetToolName: liveReq.toolName,
                        operationLabel: zh ? '批准工具执行' : 'Approve tool execution',
                    });
                } else {
                    setPendingConfirm({
                        action: routed.action,
                        transcript: clean,
                        spokenReply: routed.spokenReply,
                        summary: routed.spokenReply,
                        targetSessionId: capturedSessionId,
                        operationLabel: zh ? '确认语音操作' : 'Confirm voice action',
                    });
                }
                setPhase('confirming');
                if (!mutedRef.current && routed.spokenReply) {
                    const h = speakShortConfirmation(routed.spokenReply, {
                        lang: getDateLocale(),
                        useServerTts: config?.ttsConfigured === true,
                        muted: false,
                    });
                    speechRef.current = h;
                }
                return;
            }
            await executeAction(run, routed.action, routed.spokenReply, capturedSessionId);
        } catch {
            if (run !== runRef.current) return;
            setErrorText(zh ? '语音意图解析失败' : 'Failed to route voice command.');
            setPhase('idle');
            scheduleAutoCollapse();
        }
    }, [config?.ttsConfigured, executeAction, scheduleAutoCollapse]);

    const handleVoiceFailure = React.useCallback((run: number, reason: VoiceFailure) => {
        if (run !== runRef.current) return;
        const zh = isChineseLanguage();
        const msg = reason === 'permission'
            ? (zh ? '请允许浏览器麦克风权限' : 'Microphone permission denied.')
            : reason === 'empty'
                ? (zh ? '未检测到说话声' : 'No speech detected.')
                : reason === 'too_large'
                    ? (zh ? '语音片段过长，请简短下达指令' : 'Audio clip too large.')
                    : (zh ? '语音识别暂不可用' : 'Voice capture failed.');
        setErrorText(msg);
        setLevel(0);
        setPhase('idle');
        scheduleAutoCollapse();
    }, [scheduleAutoCollapse]);

    const start = React.useCallback(() => {
        if (!engine) return;
        clearAutoReset();
        stopSpeech();
        netAbortRef.current?.abort();
        netAbortRef.current = null;
        recRef.current?.cancel();
        recRef.current = null;
        setPendingConfirm(null);
        setErrorText(null);
        setStatusLine('');
        setTranscript('');

        const run = ++runRef.current;
        const capturedSessionId = activeSessionIdFromPath(pathnameRef.current);
        const env = recorderEnv();
        const Recognition = browserSpeechRecognition();

        if (engine === 'server' && env) {
            setPhase('listening');
            const rec = startVadVoiceRecording(env, {
                onLevel: (lvl) => { if (run === runRef.current) setLevel(lvl); },
                autoStopOnSilence: true,
                silenceMs: 1_350,
            });
            recRef.current = rec;
            void rec.result.then(async (res) => {
                if (run !== runRef.current) return;
                recRef.current = null;
                setLevel(0);
                if (res.kind === 'cancelled') {
                    setPhase('idle');
                    return;
                }
                if (res.kind === 'error') {
                    handleVoiceFailure(run, res.reason);
                    return;
                }
                setPhase('transcribing');
                const ctrl = new AbortController();
                netAbortRef.current = ctrl;
                try {
                    const { text } = await transcribeVoiceAudio(res.blob, ctrl.signal);
                    if (run !== runRef.current) return;
                    netAbortRef.current = null;
                    await handleTranscript(run, text, capturedSessionId);
                } catch (err) {
                    if (run !== runRef.current) return;
                    netAbortRef.current = null;
                    handleVoiceFailure(run, err instanceof VoiceAudioTooLargeError ? 'too_large' : 'failed');
                }
            });
        } else if (engine === 'browser' && Recognition) {
            setPhase('listening');
            const dict = startSpeechDictation(Recognition, { lang: getDateLocale(), maxMs: 30_000 });
            recRef.current = dict;
            void dict.result.then(async (res) => {
                if (run !== runRef.current) return;
                recRef.current = null;
                if (res.kind === 'cancelled') {
                    setPhase('idle');
                    return;
                }
                if (res.kind === 'error') {
                    handleVoiceFailure(run, res.reason);
                    return;
                }
                await handleTranscript(run, res.text, capturedSessionId);
            });
        }
    }, [clearAutoReset, engine, handleTranscript, handleVoiceFailure, stopSpeech]);

    const stopListening = React.useCallback(() => {
        recRef.current?.stop();
    }, []);

    const confirmPending = React.useCallback(() => {
        if (!pendingConfirm) return;
        const target = pendingConfirm;
        setPendingConfirm(null);
        stopSpeech();
        const run = ++runRef.current;
        const zh = isChineseLanguage();
        void executeAction(run, target.action, zh ? '已确认执行。' : 'Confirmed and executed.', target.targetSessionId);
    }, [executeAction, pendingConfirm, stopSpeech]);

    const dismissPending = React.useCallback(() => {
        setPendingConfirm(null);
        stopSpeech();
        setPhase('idle');
        setStatusLine('');
    }, [stopSpeech]);

    const toggle = React.useCallback(() => {
        if (phase === 'listening') {
            stopListening();
        } else if (phase === 'speaking') {
            start();
        } else if (phase === 'idle') {
            start();
        } else {
            cancel();
        }
    }, [cancel, phase, start, stopListening]);

    const toggleMute = React.useCallback(() => {
        setMuted((prev) => {
            const next = !prev;
            if (next) stopSpeech();
            return next;
        });
    }, [stopSpeech]);

    React.useEffect(() => {
        if (!onSessionPage && useVoiceCommanderBridge.getState().inputMode !== 'command') {
            useVoiceCommanderBridge.getState().setInputMode('command');
        }
    }, [onSessionPage]);

    React.useEffect(() => {
        const available = engine !== null;
        useVoiceCommanderBridge.getState().setCommanderState({
            available,
            phase,
            toggle: available ? toggle : null,
        });
        return () => {
            const cur = useVoiceCommanderBridge.getState();
            if (cur.toggle === toggle) {
                cur.setCommanderState({ available: false, phase: 'idle', toggle: null });
            }
        };
    }, [engine, phase, toggle]);

    return {
        available: engine !== null,
        engine,
        phase,
        level,
        transcript,
        statusLine,
        errorText,
        muted,
        pendingConfirm,
        onSessionPage,
        inputMode,
        setInputMode,
        toggle,
        start,
        stopListening,
        cancel,
        confirmPending,
        dismissPending,
        toggleMute,
    };
}
