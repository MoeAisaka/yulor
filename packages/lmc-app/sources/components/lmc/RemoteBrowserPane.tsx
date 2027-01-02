import * as React from 'react';
import { ActivityIndicator, Image, Platform, ScrollView, TextInput, View, useWindowDimensions } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { BusySlot } from '@/components/ui/BusySlot';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { isTauri } from '@/utils/isTauri';
import { openExternalUrl } from '@/utils/openExternalUrl';
import { canOpenInNewTab } from '@/utils/lmc/openInNewTab';
import { copyTextToClipboard } from '@/utils/lmc/sessionFileUrl';
import { useLocalSettingMutable, useSession } from '@/sync/storage';
import {
    closeBrowserHandoff,
    completeBrowserHandoff,
    fetchBrowserHandoffFrame,
    inspectBrowserHandoffElement,
    sendBrowserHandoffInput,
    startBrowserHandoff,
    type BrowserHandoffTab,
    type InspectedBrowserElement,
} from '@/sync/workspaceFeatures';
import { sync } from '@/sync/sync';
import { useWorkspaceBus } from './workspaceBusStore';
import {
    computeOverlayRectPercent,
    extractStyleSummaryChips,
    formatDesignModePrompt,
} from './browserDesignMode';
import { lmcColors } from './lmcColors';
import {
    createRemoteBrowserPointerController,
    normalizeRemoteWheelDelta,
    resolveRemoteViewportPoint,
} from './remoteBrowserPoint';
import { PANE_CONTROL_GAP, PANE_CONTROL_SIZE, PANE_TOOLBAR_HEIGHT, PaneIconButton, PaneToolbarRow, paneControlFrame, paneControlText, paneControlTouch } from './PaneToolbar';
import { touchTarget, uiFont, uiTones } from '@/components/ui/tokens';
import { showToast } from './Toast';
import { Modal } from '@/modal';
import { UtilityDialog } from './UtilityDialog';

/** An 18px glyph inside a tab: full height, and only its own share of the width. */
const CLOSE_TAB_TOUCH = touchTarget(18, 4);

/**
 * Interactive Remote Browser Handoff pane bound strictly to the session's
 * isolated persistent Chrome instance. Streams live viewport frames and
 * forwards mouse/keyboard events directly over the encrypted session RPC so
 * users (or admins) can scan QR codes, enter passwords, or finish 2FA without
 * credentials ever touching chat history or LLM context.
 */
export const RemoteBrowserPane = React.memo(function RemoteBrowserPane({
    sessionId,
    onClose,
    hideToolbarClose = false,
}: {
    sessionId: string;
    onClose?: () => void;
    hideToolbarClose?: boolean;
}) {
    const { theme } = useUnistyles();
    const { width: windowWidth } = useWindowDimensions();
    const colors = lmcColors(theme);
    const session = useSession(sessionId);
    const handoffMeta = session?.metadata?.activeBrowserHandoff;
    const isReadOnlyShared = Boolean(session?.shared && !session.accessActions?.includes('send'));

    const [frameDataUri, setFrameDataUri] = React.useState<string>('');
    const [viewport, setViewport] = React.useState<{ width: number; height: number }>({ width: 1280, height: 900 });
    const [urlDraft, setUrlDraft] = React.useState<string>(handoffMeta?.url ?? '');
    const [pageTitle, setPageTitle] = React.useState<string>(handoffMeta?.title ?? '');
    const [tabs, setTabs] = React.useState<BrowserHandoffTab[]>([]);
    const [privacySeen, setPrivacySeen] = useLocalSettingMutable('browserPrivacyHintSeen');
    const [privacyOpen, setPrivacyOpen] = React.useState<boolean>(!privacySeen);
    React.useEffect(() => { if (!privacySeen) setPrivacySeen(true); }, [privacySeen, setPrivacySeen]);
    const [loading, setLoading] = React.useState<boolean>(true);
    const [error, setError] = React.useState<string>('');
    const [handoffNote, setHandoffNote] = React.useState<string>('');
    const [completing, setCompleting] = React.useState<boolean>(false);
    const [typeInput, setTypeInput] = React.useState<string>('');
    const [maskTypeInput, setMaskTypeInput] = React.useState<boolean>(true);
    const [canvasSize, setCanvasSize] = React.useState<{ width: number; height: number }>({ width: 0, height: 0 });
    const [paneWidth, setPaneWidth] = React.useState<number>(0);
    const [designMode, setDesignMode] = React.useState<boolean>(false);
    const [inspecting, setInspecting] = React.useState<boolean>(false);
    const [inspectedElement, setInspectedElement] = React.useState<InspectedBrowserElement | null>(null);
    const [designInstruction, setDesignInstruction] = React.useState<string>('');
    const [sendingDesignPrompt, setSendingDesignPrompt] = React.useState<boolean>(false);
    const urlEditingRef = React.useRef<boolean>(false);
    const mountedRef = React.useRef<boolean>(true);
    const activeSessionIdRef = React.useRef<string>(sessionId);
    const sessionEpochRef = React.useRef<number>(0);
    const inFlightFrameReqRef = React.useRef<number | null>(null);
    const nextFrameReqIdRef = React.useRef<number>(0);
    const lastFrameHashRef = React.useRef<string>('');
    const unchangedStreakRef = React.useRef<number>(0);
    const activeUntilRef = React.useRef<number>(Date.now() + 3500);
    const scheduleNextRef = React.useRef<((delayMs?: number) => void) | null>(null);
    const canvasRef = React.useRef<any>(null);
    const preferredFormat: 'webp' | 'jpeg' = Platform.OS === 'web' ? 'webp' : 'jpeg';
    const preferredQuality = Platform.OS === 'web' ? 64 : 68;

    React.useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    const refreshFrame = React.useCallback(async (silent = true, opts?: { forceRefreshTabs?: boolean }): Promise<boolean> => {
        const targetSid = sessionId;
        const epoch = sessionEpochRef.current;
        if (inFlightFrameReqRef.current !== null) return false;
        const reqId = ++nextFrameReqIdRef.current;
        inFlightFrameReqRef.current = reqId;
        if (!silent) setLoading(true);
        try {
            const res = await fetchBrowserHandoffFrame(targetSid, {
                format: preferredFormat,
                quality: preferredQuality,
                ...(lastFrameHashRef.current ? { ifNoneMatch: lastFrameHashRef.current } : {}),
                ...(opts?.forceRefreshTabs ? { forceRefreshTabs: true } : {}),
            });
            if (!mountedRef.current || activeSessionIdRef.current !== targetSid || sessionEpochRef.current !== epoch) {
                return false;
            }
            if (!res.ok) {
                setError(res.error || t('lmc.workspace.browserFrameFailed'));
                return false;
            }
            setError('');
            let changed = false;
            if (res.unchanged) {
                unchangedStreakRef.current += 1;
            } else if (res.imageBase64) {
                unchangedStreakRef.current = 0;
                changed = true;
                if (res.frameHash) lastFrameHashRef.current = res.frameHash;
                setFrameDataUri(`data:${res.mimeType || (preferredFormat === 'webp' ? 'image/webp' : 'image/jpeg')};base64,${res.imageBase64}`);
            }
            if (res.width && res.height) {
                setViewport((prev) => (prev.width === res.width && prev.height === res.height ? prev : { width: res.width!, height: res.height! }));
            }
            if (typeof res.url === 'string' && !urlEditingRef.current) setUrlDraft(res.url);
            if (typeof res.title === 'string') setPageTitle(res.title);
            if (Array.isArray(res.tabs)) setTabs(res.tabs);
            return changed;
        } finally {
            if (inFlightFrameReqRef.current === reqId) {
                inFlightFrameReqRef.current = null;
            }
            if (mountedRef.current && activeSessionIdRef.current === targetSid && sessionEpochRef.current === epoch) {
                setLoading(false);
            }
        }
    }, [sessionId, preferredFormat, preferredQuality]);

    // Ensure the isolated browser is started on mount (returning the first frame in the
    // same RPC round-trip), then adaptively stream frames (fast during interaction, calm when static).
    React.useEffect(() => {
        let active = true;
        let timer: ReturnType<typeof setTimeout> | null = null;
        activeSessionIdRef.current = sessionId;
        sessionEpochRef.current += 1;
        const myEpoch = sessionEpochRef.current;
        inFlightFrameReqRef.current = null;
        lastFrameHashRef.current = '';
        unchangedStreakRef.current = 0;
        activeUntilRef.current = Date.now() + 3500;
        setFrameDataUri('');
        setError('');
        setLoading(true);
        setInspectedElement(null);
        setDesignInstruction('');

        const scheduleNext = (overrideMs?: number) => {
            if (!active || sessionEpochRef.current !== myEpoch) return;
            if (timer) clearTimeout(timer);
            const now = Date.now();
            const isInteracting = now < activeUntilRef.current;
            const delay = typeof overrideMs === 'number'
                ? overrideMs
                : isInteracting
                    ? 220
                    : unchangedStreakRef.current >= 3
                        ? 850
                        : 380;
            timer = setTimeout(() => {
                void tick();
            }, delay);
        };

        const tick = async () => {
            if (!active || sessionEpochRef.current !== myEpoch) return;
            const changed = await refreshFrame(true);
            if (!active || sessionEpochRef.current !== myEpoch) return;
            if (changed) {
                activeUntilRef.current = Math.max(activeUntilRef.current, Date.now() + 1800);
            }
            scheduleNext();
        };

        scheduleNextRef.current = scheduleNext;

        void (async () => {
            let gotInitialFrame = false;
            if (!isReadOnlyShared) {
                const started = await startBrowserHandoff(sessionId, {
                    includeInitialFrame: true,
                    format: preferredFormat,
                    quality: preferredQuality,
                });
                if (!active || sessionEpochRef.current !== myEpoch) return;
                if (!started.ok) {
                    setError(started.error || t('lmc.workspace.browserStartFailed'));
                    setLoading(false);
                    return;
                }
                if (started.tabs) setTabs(started.tabs);
                if (started.meta?.url && !urlEditingRef.current) setUrlDraft(started.meta.url);
                if (started.meta?.title) setPageTitle(started.meta.title);
                if (started.frame?.imageBase64) {
                    gotInitialFrame = true;
                    lastFrameHashRef.current = started.frame.frameHash || '';
                    setFrameDataUri(`data:${started.frame.mimeType || 'image/webp'};base64,${started.frame.imageBase64}`);
                    if (started.frame.width && started.frame.height) {
                        setViewport({ width: started.frame.width, height: started.frame.height });
                    }
                    setLoading(false);
                }
            }
            if (!gotInitialFrame) {
                await refreshFrame(false);
            }
            if (!active || sessionEpochRef.current !== myEpoch) return;
            scheduleNext(260);
        })();

        return () => {
            active = false;
            scheduleNextRef.current = null;
            if (timer) clearTimeout(timer);
        };
    }, [sessionId, isReadOnlyShared, refreshFrame, preferredFormat, preferredQuality]);

    const sendInput = React.useCallback(async (action: Parameters<typeof sendBrowserHandoffInput>[1]) => {
        if (isReadOnlyShared) return;
        const targetSid = sessionId;
        const epoch = sessionEpochRef.current;
        activeUntilRef.current = Date.now() + 3500;
        unchangedStreakRef.current = 0;
        if (action.type === 'switchTab' || action.type === 'closeTab' || action.type === 'newTab') {
            lastFrameHashRef.current = '';
        }
        const res = await sendBrowserHandoffInput(targetSid, action);
        if (!mountedRef.current || activeSessionIdRef.current !== targetSid || sessionEpochRef.current !== epoch) {
            return;
        }
        if (!res.ok) {
            setError(res.error || t('lmc.workspace.browserInputFailed'));
            return;
        }
        if (typeof res.url === 'string' && !urlEditingRef.current) setUrlDraft(res.url);
        if (typeof res.title === 'string') setPageTitle(res.title);
        if (Array.isArray(res.tabs)) setTabs(res.tabs);
        const fastDelay = action.type === 'navigate' || action.type === 'reload' ? 160 : 50;
        scheduleNextRef.current?.(fastDelay);
    }, [isReadOnlyShared, sessionId]);

    const handleNavigate = React.useCallback(() => {
        const target = urlDraft.trim();
        if (!target) return;
        urlEditingRef.current = false;
        void sendInput({ type: 'navigate', url: target });
    }, [urlDraft, sendInput]);

    const resolveViewportPoint = React.useCallback((nativeEvent: any): { x: number; y: number } | null => {
        const el = Platform.OS === 'web' ? canvasRef.current : null;
        return resolveRemoteViewportPoint({
            nativeEvent,
            canvasSize,
            viewport,
            getBoundingClientRect: el && typeof el.getBoundingClientRect === 'function'
                ? () => el.getBoundingClientRect()
                : null,
        });
    }, [canvasSize, viewport]);

    const suppressNextPressRef = React.useRef(false);
    const suppressResetTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

    // Web direct pointer drag (scrollbars/sliders/selection) + wheel + keyboard forwarding.
    React.useEffect(() => {
        if (Platform.OS !== 'web' || isReadOnlyShared) return;
        const el = canvasRef.current as HTMLElement | null;
        if (!el || typeof el.addEventListener !== 'function') return;

        let wheelTimer: ReturnType<typeof setTimeout> | null = null;
        let wheelAcc = { x: 0, y: 0, deltaX: 0, deltaY: 0 };
        const flushWheel = () => {
            wheelTimer = null;
            if (wheelAcc.deltaX === 0 && wheelAcc.deltaY === 0) return;
            const payload = { type: 'wheel' as const, ...wheelAcc };
            wheelAcc = { x: 0, y: 0, deltaX: 0, deltaY: 0 };
            void sendInput(payload);
        };

        const pointerCtrl = createRemoteBrowserPointerController({
            send: (action) => sendInput(action),
            moveThrottleMs: 45,
        });

        const clearSuppressSoon = () => {
            if (suppressResetTimerRef.current) clearTimeout(suppressResetTimerRef.current);
            suppressResetTimerRef.current = setTimeout(() => {
                suppressResetTimerRef.current = null;
                suppressNextPressRef.current = false;
            }, 0);
        };

        const mapPointerEvent = (e: PointerEvent): { x: number; y: number } | null => {
            return resolveRemoteViewportPoint({
                nativeEvent: e,
                canvasSize: { width: 0, height: 0 },
                viewport,
                getBoundingClientRect: () => el.getBoundingClientRect(),
            });
        };

        const onDragStart = (e: DragEvent) => {
            e.preventDefault();
        };

        const onPointerDown = (e: PointerEvent) => {
            // Keep Design Mode click-to-inspect and mobile touch scrolling untouched;
            // forward desktop mouse/pen primary drag gestures directly as CDP mousedown/move/up.
            if (designMode || e.pointerType === 'touch' || e.button !== 0) return;
            const pt = mapPointerEvent(e);
            if (!pt) return;
            e.preventDefault();
            if (typeof el.focus === 'function') el.focus();
            try {
                if (typeof el.setPointerCapture === 'function') {
                    el.setPointerCapture(e.pointerId);
                }
            } catch {}
            if (suppressResetTimerRef.current) {
                clearTimeout(suppressResetTimerRef.current);
                suppressResetTimerRef.current = null;
            }
            suppressNextPressRef.current = true;
            pointerCtrl.onPointerDown(e.pointerId, pt, {
                button: 'left',
                clickCount: e.detail >= 2 ? 2 : 1,
            });
        };

        const onPointerMove = (e: PointerEvent) => {
            if (!pointerCtrl.isActive(e.pointerId)) return;
            const pt = mapPointerEvent(e);
            if (!pt) return;
            e.preventDefault();
            pointerCtrl.onPointerMove(e.pointerId, pt);
        };

        const finishPointer = (e: PointerEvent, withEventPoint: boolean) => {
            if (!pointerCtrl.isActive(e.pointerId)) return;
            try {
                if (typeof el.hasPointerCapture === 'function' && el.hasPointerCapture(e.pointerId)) {
                    el.releasePointerCapture(e.pointerId);
                }
            } catch {}
            const pt = withEventPoint ? mapPointerEvent(e) : null;
            pointerCtrl.onPointerUp(e.pointerId, pt);
            clearSuppressSoon();
        };

        const onPointerUp = (e: PointerEvent) => finishPointer(e, true);
        const onPointerCancel = (e: PointerEvent) => finishPointer(e, false);

        const onWheel = (e: WheelEvent) => {
            e.preventDefault();
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return;
            const { deltaX, deltaY } = normalizeRemoteWheelDelta({
                deltaX: e.deltaX,
                deltaY: e.deltaY,
                shiftKey: e.shiftKey,
            });
            wheelAcc.x = Math.round(((e.clientX - rect.left) / rect.width) * viewport.width);
            wheelAcc.y = Math.round(((e.clientY - rect.top) / rect.height) * viewport.height);
            wheelAcc.deltaX += deltaX;
            wheelAcc.deltaY += deltaY;
            if (!wheelTimer) {
                wheelTimer = setTimeout(flushWheel, 75);
            }
        };

        const onKeyDown = (e: KeyboardEvent) => {
            if (document.activeElement !== el) return;
            const modifiers = (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
                // Allow browser paste event to handle clipboard text securely.
                return;
            }
            if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
                e.preventDefault();
                void sendInput({ type: 'text', text: e.key });
                return;
            }
            if (['Enter', 'Backspace', 'Tab', 'Escape', 'Delete', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key) || modifiers !== 0) {
                e.preventDefault();
                void sendInput({ type: 'key', key: e.key, code: e.code, keyCode: e.keyCode, modifiers });
            }
        };

        const onPaste = (e: ClipboardEvent) => {
            if (document.activeElement !== el) return;
            const pasted = e.clipboardData?.getData('text/plain');
            if (pasted) {
                e.preventDefault();
                void sendInput({ type: 'text', text: pasted });
            }
        };

        el.addEventListener('dragstart', onDragStart);
        el.addEventListener('pointerdown', onPointerDown);
        el.addEventListener('pointermove', onPointerMove);
        el.addEventListener('pointerup', onPointerUp);
        el.addEventListener('pointercancel', onPointerCancel);
        el.addEventListener('lostpointercapture', onPointerCancel);
        el.addEventListener('wheel', onWheel, { passive: false });
        el.addEventListener('keydown', onKeyDown);
        el.addEventListener('paste', onPaste);
        return () => {
            if (wheelTimer) clearTimeout(wheelTimer);
            if (suppressResetTimerRef.current) {
                clearTimeout(suppressResetTimerRef.current);
                suppressResetTimerRef.current = null;
            }
            suppressNextPressRef.current = false;
            pointerCtrl.cancel();
            el.removeEventListener('dragstart', onDragStart);
            el.removeEventListener('pointerdown', onPointerDown);
            el.removeEventListener('pointermove', onPointerMove);
            el.removeEventListener('pointerup', onPointerUp);
            el.removeEventListener('pointercancel', onPointerCancel);
            el.removeEventListener('lostpointercapture', onPointerCancel);
            el.removeEventListener('wheel', onWheel);
            el.removeEventListener('keydown', onKeyDown);
            el.removeEventListener('paste', onPaste);
        };
    }, [designMode, isReadOnlyShared, sendInput, viewport.height, viewport.width]);

    const handleCanvasPress = React.useCallback((event: any) => {
        if (!designMode && suppressNextPressRef.current) {
            suppressNextPressRef.current = false;
            return;
        }
        if (Platform.OS === 'web' && canvasRef.current && typeof canvasRef.current.focus === 'function') {
            canvasRef.current.focus();
        }
        const pt = resolveViewportPoint(event?.nativeEvent);
        if (!pt) return;
        if (designMode) {
            const targetSid = sessionId;
            const epoch = sessionEpochRef.current;
            setInspecting(true);
            setError('');
            void (async () => {
                try {
                    const res = await inspectBrowserHandoffElement(targetSid, pt);
                    if (!mountedRef.current || activeSessionIdRef.current !== targetSid || sessionEpochRef.current !== epoch) return;
                    if (!res.ok) {
                        setError(res.error || t('lmc.workspace.browserInputFailed'));
                        return;
                    }
                    if (!res.element) {
                        setInspectedElement(null);
                        showToast(t('lmc.workspace.browserDesignModeEmpty'), 'info');
                        return;
                    }
                    setInspectedElement(res.element);
                    if (res.viewport?.width && res.viewport?.height) {
                        setViewport(res.viewport);
                    }
                } finally {
                    if (mountedRef.current && activeSessionIdRef.current === targetSid && sessionEpochRef.current === epoch) {
                        setInspecting(false);
                    }
                }
            })();
            return;
        }
        if (isReadOnlyShared) return;
        void sendInput({ type: 'click', x: pt.x, y: pt.y, button: 'left' });
    }, [designMode, isReadOnlyShared, resolveViewportPoint, sendInput, sessionId]);

    const handleInsertDesignPrompt = React.useCallback(() => {
        if (!inspectedElement || isReadOnlyShared) return;
        const prompt = formatDesignModePrompt({
            element: inspectedElement,
            pageUrl: urlDraft || handoffMeta?.url,
            instruction: designInstruction,
        });
        useWorkspaceBus.getState().insertIntoComposer(sessionId, prompt);
        setDesignInstruction('');
        showToast(t('lmc.workspace.browserDesignModeInsertedToast'), 'info');
    }, [designInstruction, handoffMeta?.url, inspectedElement, isReadOnlyShared, sessionId, urlDraft]);

    const handleSendDesignPrompt = React.useCallback(async () => {
        if (!inspectedElement || isReadOnlyShared || sendingDesignPrompt) return;
        setSendingDesignPrompt(true);
        try {
            const prompt = formatDesignModePrompt({
                element: inspectedElement,
                pageUrl: urlDraft || handoffMeta?.url,
                instruction: designInstruction,
            });
            const outcome = await sync.sendMessage(sessionId, prompt);
            if (outcome === 'rejected' || outcome === 'cancelled') return;
            setDesignInstruction('');
            setInspectedElement(null);
            showToast(t('lmc.workspace.browserDesignModeSentToast'), 'info');
        } catch (err) {
            showToast(err instanceof Error ? err.message : t('common.error'), 'error');
        } finally {
            if (mountedRef.current) setSendingDesignPrompt(false);
        }
    }, [designInstruction, handoffMeta?.url, inspectedElement, isReadOnlyShared, sendingDesignPrompt, sessionId, urlDraft]);

    const handleSendDirectText = React.useCallback(async () => {
        if (!typeInput || isReadOnlyShared) return;
        const textToSend = typeInput;
        setTypeInput('');
        await sendInput({ type: 'text', text: textToSend });
    }, [typeInput, isReadOnlyShared, sendInput]);

    const handleCompleteHandoff = React.useCallback(async () => {
        if (completing || isReadOnlyShared) return;
        setCompleting(true);
        try {
            const res = await completeBrowserHandoff(sessionId, handoffNote);
            if (!res.ok) {
                showToast(res.error || t('common.error'), 'error');
                return;
            }
            setHandoffNote('');
            showToast(t('lmc.workspace.browserHandoffDoneToast'), 'info');
            onClose?.();
        } finally {
            if (mountedRef.current) setCompleting(false);
        }
    }, [completing, isReadOnlyShared, sessionId, handoffNote, onClose]);

    const handleClosePane = React.useCallback(() => {
        if (!isReadOnlyShared && handoffMeta?.status !== 'awaiting_handoff') {
            void closeBrowserHandoff(sessionId);
        }
        onClose?.();
    }, [isReadOnlyShared, handoffMeta?.status, sessionId, onClose]);

    const aspectRatio = viewport.width / Math.max(1, viewport.height);
    const isCompactToolbar = (paneWidth > 0 ? paneWidth : windowWidth) < 520;
    const showToolbarClose = Boolean(onClose && !hideToolbarClose);

    const navButtons = (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: PANE_CONTROL_GAP }}>
            <PaneIconButton icon="arrow-back" label={t('lmc.workspace.browserBack')} disabled={isReadOnlyShared} onPress={() => { void sendInput({ type: 'back' }); }} />
            <PaneIconButton icon="arrow-forward" label={t('lmc.workspace.browserForward')} disabled={isReadOnlyShared} onPress={() => { void sendInput({ type: 'forward' }); }} />
            <PaneIconButton icon="refresh" label={t('lmc.workspace.browserReload')} disabled={isReadOnlyShared} onPress={() => { void sendInput({ type: 'reload' }); }} />
        </View>
    );

    const scrollButton = (direction: 'up' | 'down') => (
        <PaneIconButton
            testID={`remote-browser-scroll-${direction}`}
            icon={direction === 'up' ? 'caret-up' : 'caret-down'}
            size={14}
            label={t(direction === 'up' ? 'lmc.workspace.browserScrollUp' : 'lmc.workspace.browserScrollDown')}
            disabled={isReadOnlyShared}
            onPress={() => {
                void sendInput({
                    type: 'wheel',
                    x: Math.round(viewport.width / 2),
                    y: Math.round(viewport.height / 2),
                    deltaX: 0,
                    deltaY: direction === 'up' ? -360 : 360,
                });
            }}
        />
    );
    // Touch devices have no mouse wheel: give the compact toolbar explicit page scroll.
    const scrollButtons = isCompactToolbar ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: PANE_CONTROL_GAP }}>
            {scrollButton('up')}
            {scrollButton('down')}
        </View>
    ) : null;

    const urlInputEl = (
        <TextInput
            value={urlDraft}
            onChangeText={setUrlDraft}
            onFocus={() => { urlEditingRef.current = true; }}
            onBlur={() => { urlEditingRef.current = false; }}
            onSubmitEditing={handleNavigate}
            placeholder={t('lmc.workspace.browserUrlPlaceholder')}
            placeholderTextColor={theme.colors.textSecondary}
            editable={!isReadOnlyShared}
            autoComplete="off"
            autoCorrect={false}
            autoCapitalize="none"
            textContentType="none"
            {...(Platform.OS === 'web'
                ? ({
                    name: 'yulor-remote-browser-url',
                    'data-lpignore': 'true',
                    'data-1p-ignore': 'true',
                    'data-form-type': 'other',
                  } as any)
                : {})}
            style={{
                flex: 1,
                minWidth: 0,
                height: PANE_CONTROL_SIZE,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: theme.colors.divider,
                backgroundColor: theme.colors.surface,
                color: theme.colors.text,
                paddingHorizontal: 9,
                fontSize: 12,
                ...Typography.mono(),
            }}
        />
    );

    const goButtonEl = (
        <Pressable
            accessibilityRole="button"
            disabled={isReadOnlyShared}
            {...paneControlTouch}
            onPress={handleNavigate}
            style={({ pressed }) => ({
                ...paneControlFrame,
                backgroundColor: colors.brand,
                opacity: isReadOnlyShared ? 0.45 : pressed ? 0.8 : 1,
            })}
        >
            <Text numberOfLines={1} style={{ ...Typography.default('semiBold'), fontSize: 12, color: colors.onBrand }}>
                {t('lmc.workspace.browserGo')}
            </Text>
        </Pressable>
    );

    const activeTabUrl = tabs.find((tab) => tab.active)?.url ?? '';
    const loadedBrowserUrl = activeTabUrl || handoffMeta?.url || urlDraft;
    const cleanShareableUrl = /^https?:\/\//i.test(loadedBrowserUrl.trim()) ? loadedBrowserUrl.trim() : null;
    const copyUrlButtonEl = cleanShareableUrl ? (
        <PaneIconButton
            testID="remote-browser-copy-url"
            icon="copy-outline"
            size={15}
            label={t('lmc.savedFiles.copyLink')}
            onPress={() => {
                void copyTextToClipboard(cleanShareableUrl).then((ok) => {
                    if (ok) showToast(t('lmc.savedFiles.linkCopiedNotice'));
                });
            }}
        />
    ) : null;

    const openExternalTabButtonEl = cleanShareableUrl && (canOpenInNewTab() || isTauri()) ? (
        <PaneIconButton
            testID="remote-browser-open-tab"
            icon="open-outline"
            size={15}
            label={t('lmc.workspace.openInNewTab')}
            onPress={() => {
                void openExternalUrl(cleanShareableUrl);
            }}
        />
    ) : null;

    const designModeButtonEl = (
        <Pressable
            testID="remote-browser-design-mode-toggle"
            accessibilityRole="button"
            accessibilityState={{ selected: designMode }}
            {...paneControlTouch}
            onPress={() => {
                setDesignMode((prev) => {
                    const next = !prev;
                    if (!next) setInspectedElement(null);
                    return next;
                });
            }}
            style={({ pressed }) => ({
                ...paneControlFrame,
                borderWidth: 1,
                borderColor: designMode ? colors.brand : theme.colors.divider,
                backgroundColor: designMode ? `${colors.brand}1C` : theme.colors.surface,
                opacity: pressed ? 0.78 : 1,
            })}
        >
            <Ionicons
                name="color-wand-outline"
                size={14}
                color={designMode ? colors.brand : theme.colors.textSecondary}
            />
            <Text
                numberOfLines={1}
                style={{
                    ...Typography.default('semiBold'),
                    ...paneControlText,
                    color: designMode ? colors.brand : theme.colors.textSecondary,
                }}
            >
                {t('lmc.workspace.browserDesignMode')}
            </Text>
        </Pressable>
    );

    const awaitingHandoff = handoffMeta?.status === 'awaiting_handoff';
    const privacyButtonEl = (
        <PaneIconButton
            testID="remote-browser-privacy-toggle"
            icon="shield-checkmark-outline"
            label={t('lmc.workspace.browserPrivacyToggle')}
            expanded={awaitingHandoff || privacyOpen}
            color={awaitingHandoff ? uiTones(theme).warning.fg : undefined}
            onPress={() => {
                if (!awaitingHandoff) {
                    setPrivacyOpen((open) => !open);
                }
            }}
        />
    );
    const infoTone = uiTones(theme)[designMode ? 'accent' : awaitingHandoff ? 'warning' : 'neutral'];
    // With a single page there is nothing to switch between, so its strip gives way to one button.
    const showTabStrip = tabs.length > 1;
    const newTabButtonEl = isReadOnlyShared ? null : (
        <PaneIconButton
            testID="remote-browser-new-tab"
            icon="add"
            size={16}
            label={t('lmc.workspace.browserNewTab')}
            onPress={() => { void sendInput({ type: 'newTab' }); }}
        />
    );

    const closeButtonEl = showToolbarClose ? (
        <PaneIconButton icon="close-outline" size={18} label={t('lmc.common.close')} onPress={handleClosePane} />
    ) : null;

    return (
        <View
            testID="remote-browser-pane"
            onLayout={(e) => {
                const nextWidth = e.nativeEvent.layout.width;
                if (nextWidth > 0) setPaneWidth((prev) => (Math.abs(prev - nextWidth) > 1 ? nextWidth : prev));
            }}
            style={{ flex: 1, minHeight: 0, backgroundColor: theme.colors.surface }}
        >
            {/* Top navigation bar */}
            <View
                style={{
                    paddingHorizontal: 10,
                    borderBottomWidth: 1,
                    borderBottomColor: theme.colors.divider,
                    backgroundColor: theme.colors.surfaceHigh,
                }}
            >
                {isCompactToolbar ? (
                    <>
                        <PaneToolbarRow>
                            {urlInputEl}
                            {goButtonEl}
                            {copyUrlButtonEl}
                            {openExternalTabButtonEl}
                            {closeButtonEl}
                        </PaneToolbarRow>
                        <PaneToolbarRow style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                                {navButtons}
                                {scrollButtons}
                            </View>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: PANE_CONTROL_GAP }}>
                                {!showTabStrip && newTabButtonEl}
                                {privacyButtonEl}
                                {designModeButtonEl}
                            </View>
                        </PaneToolbarRow>
                    </>
                ) : (
                    <PaneToolbarRow>
                        {navButtons}
                        {urlInputEl}
                        {goButtonEl}
                        {copyUrlButtonEl}
                        {openExternalTabButtonEl}
                        {!showTabStrip && newTabButtonEl}
                        {privacyButtonEl}
                        {designModeButtonEl}
                        {closeButtonEl}
                    </PaneToolbarRow>
                )}

                {/* Tab strip */}
                {showTabStrip && (
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, minHeight: isCompactToolbar ? PANE_TOOLBAR_HEIGHT : 36, alignItems: 'center' }}>
                        {tabs.map((tab) => (
                            <View
                                key={tab.id}
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 4,
                                    height: PANE_CONTROL_SIZE,
                                    paddingLeft: 8,
                                    paddingRight: !isReadOnlyShared ? 4 : 8,
                                    borderRadius: 8,
                                    borderWidth: 1,
                                    borderColor: tab.active ? colors.brand : theme.colors.divider,
                                    backgroundColor: tab.active ? `${colors.brand}16` : theme.colors.surface,
                                    maxWidth: 180,
                                }}
                            >
                                <Pressable
                                    accessibilityRole="tab"
                                    accessibilityState={{ selected: tab.active }}
                                    accessibilityLabel={tab.title || tab.url || t('lmc.workspace.browserNewTab')}
                                    {...paneControlTouch}
                                    onPress={() => { void sendInput({ type: 'switchTab', targetId: tab.id }); }}
                                    style={{ borderRadius: 6, flexShrink: 1 }}
                                >
                                    <Text numberOfLines={1} style={{ ...paneControlText, color: tab.active ? colors.brandInk : theme.colors.text, ...Typography.default('semiBold') }}>
                                        {tab.title || tab.url || t('lmc.workspace.browserNewTab')}
                                    </Text>
                                </Pressable>
                                {!isReadOnlyShared && (
                                    <Pressable
                                        testID={`remote-browser-close-tab-${tab.id}`}
                                        accessibilityRole="button"
                                        accessibilityLabel={t('lmc.workspace.browserCloseTab', { title: tab.title || tab.url || t('lmc.workspace.browserNewTab') })}
                                        {...CLOSE_TAB_TOUCH}
                                        onPress={() => { void sendInput({ type: 'closeTab', targetId: tab.id }); }}
                                        style={{ borderRadius: 6, width: 18, height: 18, alignItems: 'center', justifyContent: 'center' }}
                                    >
                                        <Ionicons name="close" size={12} color={theme.colors.textSecondary} />
                                    </Pressable>
                                )}
                            </View>
                        ))}
                        {newTabButtonEl}
                    </ScrollView>
                )}
            </View>

            {/* Says where typed credentials go: the first time, whenever the agent hands over, and on request. */}
            {(awaitingHandoff || designMode || privacyOpen) && (
                <View
                    testID="remote-browser-info-bar"
                    accessibilityLiveRegion="polite"
                    style={{
                        flexDirection: 'row',
                        alignItems: 'flex-start',
                        gap: 8,
                        paddingHorizontal: 12,
                        paddingVertical: 8,
                        borderBottomWidth: 1,
                        borderBottomColor: infoTone.border,
                        backgroundColor: infoTone.bg,
                    }}
                >
                    <Ionicons
                        name={designMode ? 'color-wand-outline' : 'shield-checkmark-outline'}
                        size={15}
                        color={infoTone.fg}
                        style={{ marginTop: 1 }}
                    />
                    <Text style={{ flex: 1, ...uiFont.caption, color: theme.colors.text }}>
                        {designMode
                            ? t('lmc.workspace.browserDesignModeHint')
                            : awaitingHandoff && handoffMeta?.reason
                                ? `${handoffMeta.reason} · ${t('lmc.workspace.browserPrivacyHint')}`
                                : t('lmc.workspace.browserPrivacyHint')}
                    </Text>
                </View>
            )}

            {/* Interactive viewport canvas */}
            <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 10, gap: 10 }}>
                {!!error && (
                    <View style={{ padding: 10, borderRadius: 10, backgroundColor: 'rgba(239,68,68,0.12)', borderWidth: 1, borderColor: 'rgba(239,68,68,0.35)' }}>
                        <Text style={{ fontSize: 12, color: theme.colors.textDestructive }}>{error}</Text>
                    </View>
                )}

                <Pressable
                    ref={canvasRef}
                    {...(Platform.OS === 'web' ? { tabIndex: 0 } as any : {})}
                    onPress={handleCanvasPress}
                    onLayout={(e) => {
                        const { width, height } = e.nativeEvent.layout;
                        if (width > 0 && height > 0) setCanvasSize({ width, height });
                    }}
                    style={{
                        width: '100%',
                        aspectRatio,
                        borderRadius: 10,
                        overflow: 'hidden',
                        borderWidth: designMode ? 2 : 1,
                        borderColor: designMode ? colors.brand : theme.colors.divider,
                        backgroundColor: theme.dark ? '#0B0D12' : '#F3F5F8',
                        alignItems: 'center',
                        justifyContent: 'center',
                        position: 'relative',
                        ...(Platform.OS === 'web'
                            ? ({ userSelect: 'none', ...(designMode ? { cursor: 'crosshair' } : {}) } as any)
                            : {}),
                    }}
                >
                    {frameDataUri ? (
                        <Image
                            source={{ uri: frameDataUri }}
                            resizeMode="contain"
                            {...(Platform.OS === 'web' ? ({ draggable: false } as any) : {})}
                            style={{
                                width: '100%',
                                height: '100%',
                                ...(Platform.OS === 'web' ? ({ userSelect: 'none', WebkitUserDrag: 'none' } as any) : {}),
                            }}
                        />
                    ) : loading ? (
                        <ActivityIndicator />
                    ) : (
                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                            {pageTitle || t('lmc.workspace.browserEmptyHint')}
                        </Text>
                    )}
                    {designMode && inspectedElement && (() => {
                        const box = computeOverlayRectPercent(inspectedElement.rect, viewport);
                        return (
                            <View
                                pointerEvents="none"
                                testID="remote-browser-element-highlight"
                                style={{
                                    position: 'absolute',
                                    left: `${box.leftPct}%`,
                                    top: `${box.topPct}%`,
                                    width: `${box.widthPct}%`,
                                    height: `${box.heightPct}%`,
                                    borderWidth: 2,
                                    borderColor: colors.brand,
                                    backgroundColor: `${colors.brand}24`,
                                    borderRadius: 3,
                                }}
                            >
                                <View
                                    style={{
                                        position: 'absolute',
                                        top: box.topPct > 8 ? -20 : 2,
                                        left: 0,
                                        backgroundColor: colors.brand,
                                        paddingHorizontal: 5,
                                        paddingVertical: 1,
                                        borderRadius: 4,
                                        maxWidth: 220,
                                    }}
                                >
                                    <Text numberOfLines={1} style={{ ...Typography.mono('semiBold'), fontSize: 11, color: colors.onBrand }}>
                                        {`${inspectedElement.tagName}${inspectedElement.id ? `#${inspectedElement.id}` : ''} · ${inspectedElement.rect.width}×${inspectedElement.rect.height}`}
                                    </Text>
                                </View>
                            </View>
                        );
                    })()}
                    {inspecting && (
                        <View
                            pointerEvents="none"
                            style={{
                                position: 'absolute',
                                right: 8,
                                top: 8,
                                paddingHorizontal: 8,
                                paddingVertical: 4,
                                borderRadius: 999,
                                backgroundColor: 'rgba(15, 23, 42, 0.78)',
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 6,
                            }}
                        >
                            <ActivityIndicator size="small" color="#FFFFFF" />
                        </View>
                    )}
                </Pressable>

                {/* Design Mode Inspector Card */}
                {designMode && inspectedElement && (
                    <View
                        testID="remote-browser-inspector-card"
                        style={{
                            borderRadius: 10,
                            borderWidth: 1,
                            borderColor: colors.brand,
                            backgroundColor: theme.colors.surfaceHigh,
                            padding: 10,
                            gap: 8,
                        }}
                    >
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <Ionicons name="code-slash-outline" size={14} color={colors.brand} />
                            <Text numberOfLines={1} selectable style={{ ...Typography.mono('semiBold'), fontSize: 12, color: theme.colors.text, flex: 1 }}>
                                {inspectedElement.selector}
                            </Text>
                            {inspectedElement.componentName && (
                                <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: `${colors.brand}1C` }}>
                                    <Text numberOfLines={1} style={{ ...Typography.mono('semiBold'), fontSize: 11, color: colors.brand }}>
                                        {inspectedElement.componentName}
                                    </Text>
                                </View>
                            )}
                            <Pressable
                                accessibilityRole="button"
                                onPress={() => setInspectedElement(null)}
                                style={{ borderRadius: 6, width: 22, height: 22, alignItems: 'center', justifyContent: 'center' }}
                            >
                                <Ionicons name="close" size={14} color={theme.colors.textSecondary} />
                            </Pressable>
                        </View>

                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                            <View style={{ paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6, backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.divider }}>
                                <Text style={{ ...Typography.mono(), fontSize: 11, color: theme.colors.textSecondary }}>
                                    {`<${inspectedElement.tagName}> ${inspectedElement.rect.width}×${inspectedElement.rect.height}`}
                                </Text>
                            </View>
                            {extractStyleSummaryChips(inspectedElement.styles).map((chip) => (
                                <View
                                    key={`${chip.label}:${chip.value}`}
                                    style={{ paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6, backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.divider }}
                                >
                                    <Text numberOfLines={1} style={{ ...Typography.mono(), fontSize: 11, color: theme.colors.textSecondary }}>
                                        {`${chip.label}: ${chip.value}`}
                                    </Text>
                                </View>
                            ))}
                        </View>

                        {!isReadOnlyShared && (
                            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                                <TextInput
                                    testID="remote-browser-design-instruction"
                                    value={designInstruction}
                                    onChangeText={setDesignInstruction}
                                    onSubmitEditing={handleInsertDesignPrompt}
                                    placeholder={t('lmc.workspace.browserDesignModePromptPlaceholder')}
                                    placeholderTextColor={theme.colors.textSecondary}
                                    style={{
                                        flex: 1,
                                        minWidth: 0,
                                        height: 32,
                                        borderRadius: 8,
                                        borderWidth: 1,
                                        borderColor: theme.colors.divider,
                                        backgroundColor: theme.colors.surface,
                                        color: theme.colors.text,
                                        paddingHorizontal: 9,
                                        fontSize: 12,
                                        ...Typography.default(),
                                    }}
                                />
                                <Pressable
                                    testID="remote-browser-design-insert"
                                    accessibilityRole="button"
                                    onPress={handleInsertDesignPrompt}
                                    style={({ pressed }) => ({
                                        height: 32,
                                        paddingHorizontal: 10,
                                        borderRadius: 8,
                                        borderWidth: 1,
                                        borderColor: colors.brand,
                                        backgroundColor: `${colors.brand}16`,
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        opacity: pressed ? 0.78 : 1,
                                    })}
                                >
                                    <Text numberOfLines={1} style={{ ...Typography.default('semiBold'), fontSize: 12, color: colors.brand }}>
                                        {t('lmc.workspace.browserDesignModeInsert')}
                                    </Text>
                                </Pressable>
                                <Pressable
                                    testID="remote-browser-design-send"
                                    accessibilityRole="button"
                                    disabled={sendingDesignPrompt}
                                    onPress={() => { void handleSendDesignPrompt(); }}
                                    style={({ pressed }) => ({
                                        height: 32,
                                        paddingHorizontal: 11,
                                        borderRadius: 8,
                                        backgroundColor: colors.brand,
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 4,
                                        opacity: sendingDesignPrompt ? 0.55 : pressed ? 0.82 : 1,
                                    })}
                                >
                                    <BusySlot busy={sendingDesignPrompt} color={colors.onBrand} gap={4}>
                                        <Ionicons name="send-outline" size={12} color={colors.onBrand} />
                                        <Text numberOfLines={1} style={{ ...Typography.default('semiBold'), fontSize: 12, color: colors.onBrand }}>
                                            {t('lmc.workspace.browserDesignModeSend')}
                                        </Text>
                                    </BusySlot>
                                </Pressable>
                            </View>
                        )}
                    </View>
                )}

                {/* Direct secret-safe text/IME/password sender (never goes into chat or logs) */}
                {!isReadOnlyShared && (
                    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                        <TextInput
                            value={typeInput}
                            onChangeText={setTypeInput}
                            onSubmitEditing={() => { void handleSendDirectText(); }}
                            secureTextEntry={Platform.OS !== 'web' && maskTypeInput}
                            autoComplete="off"
                            autoCorrect={false}
                            autoCapitalize="none"
                            textContentType="none"
                            placeholder={t('lmc.workspace.browserDirectInputPlaceholder')}
                            placeholderTextColor={theme.colors.textSecondary}
                            {...(Platform.OS === 'web'
                                ? ({
                                    name: 'yulor-remote-browser-direct-input',
                                    'data-lpignore': 'true',
                                    'data-1p-ignore': 'true',
                                    'data-form-type': 'other',
                                  } as any)
                                : {})}
                            style={{
                                flex: 1,
                                minWidth: 0,
                                height: 34,
                                borderRadius: 8,
                                borderWidth: 1,
                                borderColor: theme.colors.divider,
                                backgroundColor: theme.colors.surfaceHigh,
                                color: theme.colors.text,
                                paddingHorizontal: 10,
                                fontSize: 13,
                                ...(Platform.OS === 'web' && maskTypeInput
                                    ? ({ WebkitTextSecurity: 'disc' } as any)
                                    : {}),
                            }}
                        />
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="Toggle mask"
                            onPress={() => setMaskTypeInput((v) => !v)}
                            style={{ width: 32, height: 34, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.divider, alignItems: 'center', justifyContent: 'center' }}
                        >
                            <Ionicons name={maskTypeInput ? 'eye-off-outline' : 'eye-outline'} size={15} color={theme.colors.textSecondary} />
                        </Pressable>
                        <Pressable
                            accessibilityRole="button"
                            disabled={!typeInput}
                            onPress={() => { void handleSendDirectText(); }}
                            style={{
                                height: 34,
                                paddingHorizontal: 11,
                                borderRadius: 8,
                                backgroundColor: colors.brand,
                                alignItems: 'center',
                                justifyContent: 'center',
                                opacity: !typeInput ? 0.45 : 1,
                            }}
                        >
                            <Text style={{ fontSize: 12, color: colors.onBrand, ...Typography.default('semiBold') }}>
                                {t('lmc.workspace.browserSendInput')}
                            </Text>
                        </Pressable>
                        <Pressable
                            accessibilityRole="button"
                            onPress={() => { void sendInput({ type: 'key', key: 'Enter' }); }}
                            style={{
                                height: 34,
                                paddingHorizontal: 9,
                                borderRadius: 8,
                                borderWidth: 1,
                                borderColor: theme.colors.divider,
                                backgroundColor: theme.colors.surfaceHigh,
                                alignItems: 'center',
                                justifyContent: 'center',
                            }}
                        >
                            <Text style={{ fontSize: 12, color: theme.colors.text, ...Typography.default('semiBold') }}>↵</Text>
                        </Pressable>
                    </View>
                )}
            </ScrollView>

            {/* Hand back to Agent footer */}
            {!isReadOnlyShared && (
                <View
                    style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 8,
                        paddingHorizontal: 10,
                        paddingVertical: 8,
                        borderTopWidth: 1,
                        borderTopColor: theme.colors.divider,
                        backgroundColor: theme.colors.surfaceHigh,
                    }}
                >
                    <TextInput
                        value={handoffNote}
                        onChangeText={setHandoffNote}
                        autoComplete="off"
                        textContentType="none"
                        placeholder={t('lmc.workspace.browserHandoffNotePlaceholder')}
                        placeholderTextColor={theme.colors.textSecondary}
                        style={{
                            flex: 1,
                            minWidth: 0,
                            height: 34,
                            borderRadius: 8,
                            borderWidth: 1,
                            borderColor: theme.colors.divider,
                            backgroundColor: theme.colors.surface,
                            color: theme.colors.text,
                            paddingHorizontal: 10,
                            fontSize: 12,
                        }}
                    />
                    <Pressable
                        testID="remote-browser-handback-button"
                        accessibilityRole="button"
                        disabled={completing}
                        onPress={() => { void handleCompleteHandoff(); }}
                        style={({ pressed }) => ({
                            height: 34,
                            paddingHorizontal: 12,
                            borderRadius: 8,
                            backgroundColor: handoffMeta?.status === 'awaiting_handoff' ? '#B45309' : colors.brand,
                            alignItems: 'center',
                            justifyContent: 'center',
                            opacity: completing ? 0.5 : pressed ? 0.85 : 1,
                        })}
                    >
                        <BusySlot busy={completing} color={handoffMeta?.status === 'awaiting_handoff' ? '#FFFFFF' : colors.onBrand}><Text numberOfLines={1} style={{ fontSize: 12, color: handoffMeta?.status === 'awaiting_handoff' ? '#FFFFFF' : colors.onBrand, ...Typography.default('semiBold') }}>
                                {t('lmc.workspace.browserHandbackButton')}
                            </Text></BusySlot>
                    </Pressable>
                </View>
            )}
        </View>
    );
});

export function openRemoteBrowserDialog(sessionId: string): void {
    Modal.show({
        component: function RemoteBrowserDialog({ onClose }: { onClose?: () => void }) {
            return (
                <UtilityDialog title={t('lmc.workspace.browserPaneTitle')} onClose={onClose} maxWidth={960}>
                    <View style={{ flex: 1, minHeight: 0 }}>
                        <RemoteBrowserPane sessionId={sessionId} onClose={onClose} hideToolbarClose />
                    </View>
                </UtilityDialog>
            );
        },
        props: {},
        blurBackdrop: true,
    });
}
