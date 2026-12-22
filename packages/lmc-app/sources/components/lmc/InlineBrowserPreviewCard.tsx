import * as React from 'react';
import { AppState, Dimensions, Image, Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useUnistyles } from 'react-native-unistyles';
import { openImagePreview } from '@/components/ImagePreviewModal';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { uiFont, uiHeight, uiRadius, uiSpace, uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { storage } from '@/sync/storage';
import { fetchBrowserHandoffFrame } from '@/sync/workspaceFeatures';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import {
    EMPTY_BROWSER_RUN_INDEX,
    cleanBrowserHost,
    describeBrowserStep,
    safeRasterDataUri,
    type BrowserActivityRun,
    type BrowserRunIndex,
    type BrowserRunStep,
} from '@/utils/lmc/browserToolRuns';
import { lmcElevation, lmcSurfaceBorder } from './elevation';
import { lmcColors } from './lmcColors';
import { SessionStatusRing } from './SessionStatusRing';
import { SmoothChevron, SmoothCollapsible } from './SmoothCollapsible';
import { openToolDetail } from './toolOverlayStore';
import { useWorkspaceBus } from './workspaceBusStore';
import { YulorIcon } from './YulorIcon';

interface BrowserRuns { index: BrowserRunIndex; turnRunning: boolean }
const BrowserRunIndexContext = React.createContext<BrowserRuns>({ index: EMPTY_BROWSER_RUN_INDEX, turnRunning: false });
export const BrowserRunIndexProvider = BrowserRunIndexContext.Provider;

/** The run drawn at this message, and whether the agent is still in it. */
export function useBrowserRun(messageId: string): { run: BrowserActivityRun; live: boolean } | null {
    const { index, turnRunning } = React.useContext(BrowserRunIndexContext);
    const run = index.byAnchorId.get(messageId);
    if (!run) return null;
    // Between two calls nothing is running, yet the agent has not left the browser.
    return { run, live: turnRunning && (run.isLatest || (run.inCurrentTurn && run.steps.some((step) => step.status === 'running'))) };
}

interface BrowserFrame { uri: string; hash: string; host: string | null; title: string; at: number }

/** The last picture of each recent run, so its card keeps it after the turn and across remounts. */
const FRAME_CACHE_LIMIT = 12;
const frameCache = new Map<string, BrowserFrame>();
function rememberFrame(key: string, frame: BrowserFrame) {
    frameCache.delete(key);
    frameCache.set(key, frame);
    for (const oldest of frameCache.keys()) {
        if (frameCache.size <= FRAME_CACHE_LIMIT) break;
        frameCache.delete(oldest);
    }
}
export function clearBrowserFrameCache() { frameCache.clear(); }

const FRAME_INTERVAL_MS = 1500;

function usePageVisible(): boolean {
    const web = Platform.OS === 'web' && typeof document !== 'undefined';
    const [visible, setVisible] = React.useState(() => (web ? document.visibilityState !== 'hidden' : true));
    React.useEffect(() => {
        if (web) {
            const update = () => setVisible(document.visibilityState !== 'hidden');
            document.addEventListener('visibilitychange', update);
            return () => document.removeEventListener('visibilitychange', update);
        }
        const subscription = AppState.addEventListener('change', (state) => setVisible(state === 'active'));
        return () => subscription.remove();
    }, [web]);
    return visible;
}

/** Web: whether the element is on screen. A session kept in the background has cards nobody sees. */
function useOnScreen(ref: React.RefObject<View | null>): boolean {
    const [onScreen, setOnScreen] = React.useState(true);
    React.useEffect(() => {
        const node = ref.current as unknown;
        if (Platform.OS !== 'web' || typeof IntersectionObserver === 'undefined' || !(node instanceof Element)) return;
        const observer = new IntersectionObserver((entries) => setOnScreen(entries[entries.length - 1].isIntersecting));
        observer.observe(node);
        return () => observer.disconnect();
    }, [ref]);
    return onScreen;
}

/** The newest picture of the session's browser while `watching`, and the last one kept after that. */
function useBrowserFrame(
    sessionId: string,
    anchorId: string,
    watching: boolean,
    browserReady: boolean,
    canFetchFinalSnapshot: boolean,
): BrowserFrame | null {
    const key = `${sessionId}:${anchorId}`;
    const [frame, setFrame] = React.useState<BrowserFrame | null>(() => frameCache.get(key) ?? null);
    const wasWatchingRef = React.useRef(false);

    React.useEffect(() => {
        setFrame(frameCache.get(key) ?? null);
        wasWatchingRef.current = false;
    }, [key]);

    React.useEffect(() => {
        if (!watching) {
            const shouldGrabFinal = wasWatchingRef.current && canFetchFinalSnapshot && browserReady && !frameCache.has(key);
            wasWatchingRef.current = false;
            if (!shouldGrabFinal) return;
            let stopped = false;
            void fetchBrowserHandoffFrame(sessionId, {
                format: Platform.OS === 'web' ? 'webp' : 'jpeg',
                quality: 52,
            }).then((answer) => {
                if (stopped) return;
                const uri = answer?.ok && !answer.unchanged ? safeRasterDataUri(answer.imageBase64, answer.mimeType) : null;
                if (!uri) return;
                const next: BrowserFrame = { uri, hash: answer?.frameHash ?? '', host: cleanBrowserHost(answer?.url), title: answer?.title?.trim() ?? '', at: Date.now() };
                rememberFrame(key, next);
                setFrame(next);
            }).catch(() => {});
            return () => { stopped = true; };
        }
        wasWatchingRef.current = true;
        let stopped = false;
        let failures = 0;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const tick = async () => {
            const known = frameCache.get(key);
            const answer = await fetchBrowserHandoffFrame(sessionId, {
                format: Platform.OS === 'web' ? 'webp' : 'jpeg',
                quality: 52,
                ...(known?.hash ? { ifNoneMatch: known.hash } : {}),
            }).catch(() => null);
            if (stopped) return;
            const uri = answer?.ok && !answer.unchanged ? safeRasterDataUri(answer.imageBase64, answer.mimeType) : null;
            if (uri) {
                const next: BrowserFrame = { uri, hash: answer?.frameHash ?? '', host: cleanBrowserHost(answer?.url), title: answer?.title?.trim() ?? '', at: Date.now() };
                rememberFrame(key, next);
                setFrame(next);
            }
            // An older host, or a browser that is not up yet: ask less often instead of giving up.
            failures = answer?.ok ? 0 : Math.min(failures + 1, 3);
            timer = setTimeout(() => void tick(), FRAME_INTERVAL_MS * 2 ** failures);
        };
        const known = frameCache.get(key);
        const elapsed = known ? Date.now() - known.at : Infinity;
        // Wait 1.5s while the first call starts the browser; once any step completes, capture immediately unless just fetched.
        const initialDelay = !browserReady ? FRAME_INTERVAL_MS : elapsed >= FRAME_INTERVAL_MS ? 0 : Math.max(0, FRAME_INTERVAL_MS - elapsed);
        timer = setTimeout(() => void tick(), initialDelay);
        return () => { stopped = true; clearTimeout(timer); };
    }, [key, sessionId, watching, browserReady, canFetchFinalSnapshot]);
    return frame;
}

function StepIcon({ step, live }: { step: BrowserRunStep; live: boolean }) {
    const { theme } = useUnistyles();
    const tones = uiTones(theme);
    if (step.status === 'running' && live) return <SessionStatusRing tone={step.call.tool === 'request_browser_handoff' ? 'attention' : 'working'} size={12} />;
    // A call that never reported back is not still running days later.
    if (step.status === 'running') return <Ionicons name="help-circle-outline" size={14} color={theme.colors.textSecondary} />;
    if (step.status === 'error') return <Ionicons name="alert-circle-outline" size={14} color={tones.danger.fg} />;
    if (step.status === 'stopped') return <Ionicons name="remove-circle-outline" size={14} color={theme.colors.textSecondary} />;
    return <Ionicons name="checkmark" size={14} color={tones.success.fg} />;
}

/** One uninterrupted stretch of browser work: what the agent is doing, what it sees, and a way in. */
export const InlineBrowserPreviewCard = React.memo(function InlineBrowserPreviewCard({ run, live, sessionId }: {
    run: BrowserActivityRun;
    live: boolean;
    sessionId: string;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = isChineseLanguage(getCurrentLanguage());
    const router = useRouter();
    const cardRef = React.useRef<View>(null);
    const [stepsOpen, setStepsOpen] = React.useState(false);
    // Only the session's own browser can be watched, and not by someone who may only read along.
    // Read as one boolean, so the session's heartbeat does not redraw the transcript.
    const readOnly = storage((state) => Boolean(state.sessions[sessionId]?.shared && !state.sessions[sessionId]?.accessActions?.includes('send')));
    const canOpen = run.browser === 'yulor' && !readOnly;
    const pageVisible = usePageVisible();
    const onScreen = useOnScreen(cardRef);
    const browserReady = run.steps.some((step) => step.status !== 'running');
    const frame = useBrowserFrame(
        sessionId,
        run.anchorId,
        canOpen && live && pageVisible && onScreen,
        browserReady,
        canOpen && !live && pageVisible && !run.screenshot,
    );

    const latest = run.steps[run.steps.length - 1];
    const count = run.steps.length;
    const waitingForYou = live && latest.status === 'running' && latest.call.tool === 'request_browser_handoff';
    const title = describeBrowserStep(latest.call, !live && latest.status === 'running' ? 'unknown' : latest.status, zh);
    const browserName = run.browser === 'yulor' ? (zh ? 'Yulor 浏览器' : 'Yulor Browser') : 'Chrome';
    const subtitle = live
        ? (zh ? `正在使用 ${browserName}` : `Using ${browserName}`)
        : (zh ? `已使用 ${browserName} · ${count} 步` : `Used ${browserName} · ${count} ${count === 1 ? 'step' : 'steps'}`);
    const openLabel = waitingForYou ? (zh ? '接管浏览器' : 'Take over') : (zh ? '打开浏览器' : 'Open browser');
    const openBrowser = () => {
        if (Platform.OS === 'web' && Dimensions.get('window').width >= 960) {
            useWorkspaceBus.getState().openBrowserPane(sessionId);
        } else {
            void import('./RemoteBrowserPane').then((m) => m.openRemoteBrowserDialog(sessionId));
        }
    };

    // A picture the agent took itself wins once it is the more recent one.
    const shot = frame && (live || !run.screenshot || frame.at >= run.screenshot.at) ? frame.uri : run.screenshot?.uri ?? frame?.uri ?? null;
    const host = (shot && shot === frame?.uri ? frame.host : null) ?? run.host;
    const pageTitle = shot && shot === frame?.uri ? frame.title : '';
    const address = [host, pageTitle].filter(Boolean).join(' · ') || (zh ? '新标签页' : 'New tab');
    const secondary = { ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() };
    const browserIcon = (size: number) => (run.browser === 'yulor'
        ? <YulorIcon name="globe" size={size} color={colors.brandInk} />
        : <Ionicons name="logo-chrome" size={size} color={theme.colors.text} />);
    const stepsLabel = zh ? `此前进展 · ${count} 步` : `Prior steps · ${count}`;
    const toggleSteps = () => setStepsOpen((open) => !open);
    const openButton = (show: boolean) => (show ? (
        <Pressable
            testID="browser-card-open"
            accessibilityRole="button"
            accessibilityLabel={openLabel}
            onPress={openBrowser}
            hitSlop={8}
            style={({ pressed }) => ({
                flexShrink: 0, height: uiHeight.xs, justifyContent: 'center', paddingHorizontal: 8, borderRadius: uiRadius.control,
                backgroundColor: waitingForYou ? colors.brand : colors.subtle, opacity: pressed ? 0.75 : 1,
            })}
        >
            <Text numberOfLines={1} style={{ ...uiFont.caption, color: waitingForYou ? colors.onBrand : theme.colors.text, ...Typography.default('semiBold') }}>{openLabel}</Text>
        </Pressable>
    ) : null);
    const statusMark = live ? <SessionStatusRing tone={waitingForYou ? 'attention' : 'working'} size={11} /> : <StepIcon step={latest} live={live} />;

    // A title that already names the site needs no second mention of it.
    const hostPill = host && !title.includes(host) ? host : null;

    // Without a picture there is nothing to frame, so the run is one line like any other tool call.
    const row = (
        <View testID="browser-card-compact" style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.xs, minHeight: 32 }}>
            <Pressable
                testID="browser-card-steps-toggle"
                accessibilityRole="button"
                accessibilityLabel={`${title} · ${stepsLabel}`}
                accessibilityState={{ expanded: stepsOpen }}
                aria-expanded={stepsOpen}
                onPress={toggleSteps}
                style={({ pressed }) => ({ flexShrink: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm, minHeight: 32, paddingHorizontal: uiSpace.sm, borderRadius: uiRadius.control, opacity: pressed ? 0.6 : 1 })}
            >
                <View style={{ width: 18, flexShrink: 0, alignItems: 'center' }}>{browserIcon(15)}</View>
                <Text testID="browser-card-title" numberOfLines={1} style={{ flexShrink: hostPill ? 0 : 1, minWidth: 0, maxWidth: hostPill ? '75%' : '100%', ...uiFont.bodySm, color: theme.colors.textSecondary, ...Typography.default() }}>{title}</Text>
                {hostPill ? (
                    <Text testID="browser-card-host" numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, ...uiFont.micro, color: theme.colors.textSecondary, paddingHorizontal: 6, borderRadius: uiRadius.control, backgroundColor: colors.subtle, ...Typography.default() }}>{hostPill}</Text>
                ) : null}
                <View style={{ flexShrink: 0 }}>{statusMark}</View>
                <SmoothChevron expanded={stepsOpen} mode="forward-down" size={12} color={theme.colors.textSecondary} />
            </Pressable>
            {openButton(canOpen && (waitingForYou || live))}
        </View>
    );

    return (
        // One root for both forms, so the on-screen observer stays attached when a picture arrives.
        <View ref={cardRef} testID="browser-card" style={{ width: '100%', maxWidth: shot ? 280 : 420, gap: uiSpace.xs, paddingVertical: shot ? uiSpace.xs : 0 }}>
            {shot ? (
                <>
                    <View testID="browser-card-preview" style={{ gap: 6, padding: 8, borderRadius: uiRadius.dialog, backgroundColor: theme.colors.surface, ...lmcSurfaceBorder(theme), ...lmcElevation(theme, 1) }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm, minHeight: 28 }}>
                            <View style={{ width: 24, height: 24, flexShrink: 0, borderRadius: uiRadius.control, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.subtle }}>
                                {browserIcon(14)}
                            </View>
                            <View style={{ flex: 1, minWidth: 0 }}>
                                <Text testID="browser-card-title" numberOfLines={1} style={{ ...uiFont.caption, color: theme.colors.text, ...Typography.default('semiBold') }}>{title}</Text>
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                                    <Text testID="browser-card-subtitle" numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, ...uiFont.micro, color: theme.colors.textSecondary, ...Typography.default() }}>{subtitle}</Text>
                                    {live ? <SessionStatusRing tone={waitingForYou ? 'attention' : 'working'} size={10} /> : null}
                                </View>
                            </View>
                            {openButton(canOpen)}
                        </View>
                        <View style={{ borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.subtle }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 22, paddingHorizontal: uiSpace.sm, borderBottomWidth: 1, borderBottomColor: colors.border }}>
                                <Ionicons name="globe-outline" size={10} color={theme.colors.textSecondary} />
                                <Text testID="browser-card-address" numberOfLines={1} style={{ flex: 1, minWidth: 0, ...uiFont.micro, color: theme.colors.textSecondary, ...Typography.default() }}>{address}</Text>
                            </View>
                            <Pressable
                                testID="browser-card-viewport"
                                accessibilityRole="imagebutton"
                                accessibilityLabel={zh ? '放大页面预览' : 'Enlarge the preview'}
                                onPress={() => openImagePreview(shot, pageTitle || host || browserName)}
                                style={{ width: '100%', aspectRatio: 16 / 10, overflow: 'hidden', borderBottomLeftRadius: 7, borderBottomRightRadius: 7 }}
                            >
                                <Image testID="browser-card-image" source={{ uri: shot }} resizeMode="cover" accessibilityIgnoresInvertColors style={{ width: '100%', height: '100%' }} />
                            </Pressable>
                        </View>
                    </View>

                    <Pressable
                        testID="browser-card-steps-toggle"
                        accessibilityRole="button"
                        accessibilityState={{ expanded: stepsOpen }}
                        aria-expanded={stepsOpen}
                        onPress={toggleSteps}
                        style={({ pressed }) => ({ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, height: uiHeight.xs, paddingHorizontal: uiSpace.sm, borderRadius: uiRadius.control, opacity: pressed ? 0.6 : 1 })}
                    >
                        <Text style={secondary}>{stepsLabel}</Text>
                        <SmoothChevron expanded={stepsOpen} mode="forward-down" size={12} color={theme.colors.textSecondary} />
                    </Pressable>
                </>
            ) : row}
            <SmoothCollapsible expanded={stepsOpen} unmountWhenCollapsed>
                <View testID="browser-card-steps">
                    {run.steps.map((step) => (
                        <Pressable
                            key={step.messageId}
                            testID={`browser-card-step-${step.messageId}`}
                            accessibilityRole="button"
                            onPress={() => { if (!openToolDetail(step.messageId)) router.push(`/session/${sessionId}/message/${step.messageId}`); }}
                            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm, minHeight: uiHeight.sm, paddingHorizontal: 10, borderRadius: uiRadius.control, opacity: pressed ? 0.6 : 1 })}
                        >
                            <View style={{ width: 14, alignItems: 'center' }}><StepIcon step={step} live={live} /></View>
                            <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, ...uiFont.bodySm, color: theme.colors.textSecondary, ...Typography.default() }}>
                                {describeBrowserStep(step.call, step.status === 'running' && !live ? 'unknown' : step.status, zh)}
                            </Text>
                        </Pressable>
                    ))}
                </View>
            </SmoothCollapsible>
        </View>
    );
});
