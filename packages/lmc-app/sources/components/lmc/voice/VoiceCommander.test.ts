// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeRmsFromTimeDomain, startVadVoiceRecording } from './voiceVad';
import { sanitizeSpokenText, speakShortConfirmation } from './voiceSpeech';

const mocks = vi.hoisted(() => ({
    pathname: '/session/sess-1',
    push: vi.fn(),
    config: { enabled: true, configured: true, maxAudioBytes: 10_485_760, commanderEnabled: true, directorConfigured: false, ttsConfigured: false } as any,
    sessions: {} as Record<string, any>,
    transcribe: vi.fn(async () => ({ ok: true, text: '批准' })),
    routeCommand: vi.fn(),
    fetchTts: vi.fn(async () => null as Blob | null),
    sessionAbort: vi.fn(async () => {}),
    sessionAllow: vi.fn(async () => {}),
    sessionDeny: vi.fn(async () => {}),
    sendMessage: vi.fn(async () => {}),
    dispatchSpecialist: vi.fn(async () => {}),
    vadStop: vi.fn(),
    vadCancel: vi.fn(),
    vadResolve: null as ((res: any) => void) | null,
}));

vi.mock('react-native', () => ({
    Platform: { OS: 'web', select: (o: any) => o.web ?? o.default },
    View: React.forwardRef(({ children, testID, style }: any, ref: any) => {
        const flat = Array.isArray(style)
            ? Object.assign({}, ...style.filter(Boolean))
            : (style ?? undefined);
        return React.createElement('div', { ref, 'data-testid': testID, style: flat }, children);
    }),
}));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: { dark: false, colors: { text: '#111', textSecondary: '#666', surface: '#fff', surfaceHigh: '#f8f8f8' } } }),
}));
vi.mock('expo-router', () => ({
    usePathname: () => mocks.pathname,
    useRouter: () => ({ push: mocks.push, replace: mocks.push }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: ({ name }: any) => React.createElement('i', { 'data-icon': name }) }));
vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: ({ children, testID, onPress, accessibilityLabel }: any) =>
        React.createElement('button', { 'data-testid': testID, onClick: onPress, 'aria-label': accessibilityLabel }, children),
}));
vi.mock('@/components/StyledText', () => ({ Text: ({ children, testID }: any) => React.createElement('span', { 'data-testid': testID }, children) }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/components/ui/tokens', () => ({
    lmcColors: () => ({ border: '#ddd', brand: '#0060f0', brandInk: '#0060f0', onBrand: '#fff', inverse: '#0d0d0d', onInverse: '#fff', subtle: '#f3f3f3' }),
    withAlpha: (color: string) => color,
    touchTarget: () => ({}),
    uiFont: { caption: {}, body: {}, bodySm: {} },
    uiHeight: { sm: 28, md: 32, touch: 44 },
    uiRadius: { card: 12, pill: 999 },
    uiSegmented: { trackHeight: 32, trackPadding: 3, thumbHeight: 26, textSm: {} },
    uiSegmentedColors: () => ({ track: '#eee', thumb: '#fff', thumbShadow: 'none' }),
    uiTones: () => ({
        danger: { bg: '#fee', border: '#f99', fg: '#c00' },
        warning: { bg: '#ffe', border: '#fc0', fg: '#960' },
    }),
}));
vi.mock('@/components/lmc/elevation', () => ({ lmcPopoverSurface: () => ({ backgroundColor: '#fff' }) }));
vi.mock('@/text', () => ({ getDateLocale: () => 'zh-CN', isChineseLanguage: () => true }));
vi.mock('@/sync/storage', () => ({
    useLocalSetting: () => true,
    storage: { getState: () => ({ sessions: mocks.sessions }) },
}));
vi.mock('@/sync/sync', () => ({
    sync: {
        getCredentials: () => ({ token: 'tok-test' }),
        sendMessage: mocks.sendMessage,
    },
}));
vi.mock('@/sync/ops', () => ({
    sessionAbort: mocks.sessionAbort,
    sessionAllow: mocks.sessionAllow,
    sessionDeny: mocks.sessionDeny,
}));
vi.mock('@/sync/apiVoiceProxy', () => ({
    getVoiceConfig: async () => ({ ok: true, config: mocks.config }),
    transcribeVoiceAudio: mocks.transcribe,
    routeVoiceCommandApi: mocks.routeCommand,
    fetchVoiceTtsAudio: mocks.fetchTts,
    VoiceAudioTooLargeError: class extends Error {},
}));
vi.mock('@/sync/apiSpecialists', () => ({
    useSpecialistsRoster: () => [{ id: 'sp-blue', name: '分析专员小蓝', role: '数据分析' }],
    dispatchSpecialist: mocks.dispatchSpecialist,
}));
vi.mock('../briefings/briefingsStore', () => ({
    useBriefingsStore: { getState: () => ({ overview: null }) },
}));
vi.mock('@/hooks/useNavigateToSession', () => ({
    navigateToSession: (_r: any, id: string) => mocks.push(`/session/${id}`),
}));
vi.mock('../useVoiceDictation', () => ({
    recorderEnv: () => ({ getUserMedia: vi.fn(), Recorder: {} }),
    browserSpeechRecognition: () => null,
    subscribeVoiceConfigInvalidation: () => () => {},
}));
vi.mock('./voiceVad', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./voiceVad')>();
    return {
        ...actual,
        startVadVoiceRecording: () => {
            const result = new Promise((resolve) => { mocks.vadResolve = resolve; });
            return { result, stop: mocks.vadStop, cancel: mocks.vadCancel };
        },
    };
});

import { VoiceCommanderDock } from './VoiceCommanderDock';
import { resetVoiceCommanderCacheForTests } from './useVoiceCommander';
import { placeAboveComposer, placeFloatingHud } from './voiceHudPlacement';
import { useVoiceCommanderBridge } from './voiceCommanderBridge';

describe('Voice Commander Phase 1 (VAD + TTS + Dock safety & race guards)', () => {
    let host: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        resetVoiceCommanderCacheForTests();
        useVoiceCommanderBridge.getState().resetForTests();
        vi.clearAllMocks();
        mocks.pathname = '/session/sess-1';
        mocks.vadResolve = null;
        mocks.sessions = {
            'sess-1': {
                id: 'sess-1',
                thinking: true,
                active: true,
                updatedAt: 2000,
                metadata: { name: '发布验收会话' },
                agentState: { requests: { 'perm-1': { tool: 'Bash' } } },
            },
            'sess-2': {
                id: 'sess-2',
                thinking: false,
                active: true,
                updatedAt: 1500,
                metadata: { name: '需求评审会话' },
                agentState: { requests: {} },
            },
        };
        mocks.routeCommand.mockResolvedValue({
            ok: true,
            source: 'fast_path',
            action: { type: 'approve_permission', permissionId: 'perm-1', sessionId: 'sess-1' },
            spokenReply: '待确认批准 Bash，请点确认。',
            requiresConfirm: true,
            confidence: 0.96,
        });
    });

    afterEach(async () => {
        await act(async () => { root.unmount(); });
        host.remove();
    });

    it('computes normalized RMS accurately and strips code/URLs from spoken confirmations', () => {
        expect(computeRmsFromTimeDomain(new Uint8Array(64).fill(128))).toBe(0);
        expect(computeRmsFromTimeDomain(new Uint8Array(64).fill(255))).toBeGreaterThan(0.95);

        const spoken = sanitizeSpokenText('已完成 `git push` ```ts\nconst x = 1;\n``` 详情见 https://example.com/a/b');
        expect(spoken).not.toContain('const x');
        expect(spoken).not.toContain('https://');
        expect(spoken).toContain('已完成');
    });

    it('releases microphone tracks immediately if cancelled before delayed getUserMedia permission resolves', async () => {
        let resolveStream!: (s: MediaStream) => void;
        const trackStop = vi.fn();
        const fakeEnv = {
            getUserMedia: () => new Promise<MediaStream>((resolve) => { resolveStream = resolve; }),
            Recorder: class {
                static isTypeSupported() { return true; }
                state = 'inactive';
                start() {}
                stop() {}
            } as any,
        };
        const { startVadVoiceRecording: realStartVad } = await vi.importActual<typeof import('./voiceVad')>('./voiceVad');
        const rec = realStartVad(fakeEnv);
        rec.cancel();
        resolveStream({ getTracks: () => [{ stop: trackStop }] } as any);
        const res = await rec.result;
        expect(res).toEqual({ kind: 'cancelled' });
        await Promise.resolve();
        expect(trackStop).toHaveBeenCalledTimes(1);
    });

    it('revokes blob objectURL and stops playback immediately on barge-in cancel', async () => {
        const revokeSpy = vi.fn();
        const pauseSpy = vi.fn();
        const origCreate = URL.createObjectURL;
        const origRevoke = URL.revokeObjectURL;
        const origAudio = (globalThis as any).Audio;
        URL.createObjectURL = vi.fn(() => 'blob:mock-tts');
        URL.revokeObjectURL = revokeSpy;
        (globalThis as any).Audio = class {
            src = '';
            pause = pauseSpy;
            play = vi.fn(() => new Promise(() => {}));
        };
        mocks.fetchTts.mockResolvedValueOnce(new Blob(['mp3'], { type: 'audio/mpeg' }));
        try {
            const handle = speakShortConfirmation('已切换会话', { useServerTts: true });
            await Promise.resolve();
            await Promise.resolve();
            handle.cancel();
            await handle.done;
            expect(pauseSpy).toHaveBeenCalled();
            expect(revokeSpy).toHaveBeenCalledWith('blob:mock-tts');
        } finally {
            URL.createObjectURL = origCreate;
            URL.revokeObjectURL = origRevoke;
            (globalThis as any).Audio = origAudio;
        }
    });

    it('hides floating FAB on session pages (single composer entry) and displays session title & tool name on approval confirmation', async () => {
        await act(async () => { root.render(React.createElement(VoiceCommanderDock)); });
        await act(async () => { await Promise.resolve(); });

        expect(host.querySelector('[data-testid="voice-commander-fab"]')).toBeNull();
        expect(useVoiceCommanderBridge.getState().available).toBe(true);
        await act(async () => { useVoiceCommanderBridge.getState().toggle?.(); });
        await act(async () => {
            mocks.vadResolve?.({ kind: 'audio', blob: new Blob(['audio'], { type: 'audio/webm' }) });
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(mocks.sessionAllow).not.toHaveBeenCalled();
        const targetCard = host.querySelector('[data-testid="voice-commander-confirm-target"]')!;
        expect(targetCard.textContent).toContain('批准工具执行');
        expect(targetCard.textContent).toContain('Bash');
        expect(targetCard.textContent).toContain('发布验收会话');

        // Confirm executes sessionAllow while request is still live
        const confirmBtn = host.querySelector('[data-testid="voice-commander-confirm-ok"]') as HTMLButtonElement;
        await act(async () => { confirmBtn.click(); });
        expect(mocks.sessionAllow).toHaveBeenCalledWith('sess-1', 'perm-1');
    });

    it('supports dictate-only mode via session composer bridge without calling routeCommand', async () => {
        const fillComposer = vi.fn(() => true);
        useVoiceCommanderBridge.getState().registerComposerFiller('sess-1', fillComposer);
        mocks.transcribe.mockResolvedValueOnce({ ok: true, text: '帮我检查一下接口性能' });

        await act(async () => { root.render(React.createElement(VoiceCommanderDock)); });
        await act(async () => { await Promise.resolve(); });
        await act(async () => { useVoiceCommanderBridge.getState().toggle?.(); });
        const modeBtn = host.querySelector('[data-testid="voice-commander-mode-toggle"]') as HTMLButtonElement;
        expect(modeBtn).toBeTruthy();
        await act(async () => { modeBtn.click(); });
        await act(async () => {
            mocks.vadResolve?.({ kind: 'audio', blob: new Blob(['audio'], { type: 'audio/webm' }) });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(fillComposer).toHaveBeenCalledWith('帮我检查一下接口性能');
        expect(mocks.routeCommand).not.toHaveBeenCalled();
    });

    it('scopes dictate-only mode to matching session composer and resets cleanly on non-session routes', async () => {
        // Case 1: unregistered composer on session page -> refuses command fallthrough and keeps transcript
        useVoiceCommanderBridge.getState().setInputMode('dictate');
        mocks.transcribe.mockResolvedValueOnce({ ok: true, text: '只填输入框不要执行' });
        await act(async () => { root.render(React.createElement(VoiceCommanderDock)); });
        await act(async () => { await Promise.resolve(); });
        await act(async () => { useVoiceCommanderBridge.getState().toggle?.(); });
        await act(async () => {
            mocks.vadResolve?.({ kind: 'audio', blob: new Blob(['audio'], { type: 'audio/webm' }) });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(mocks.routeCommand).not.toHaveBeenCalled();
        expect(host.querySelector('[data-testid="voice-commander-transcript"]')?.textContent).toContain('只填输入框不要执行');
        expect(host.textContent).toContain('未就绪');

        // Case 2: composer ref returns false -> refuses command fallthrough
        const failedFill = vi.fn(() => false);
        useVoiceCommanderBridge.getState().registerComposerFiller('sess-1', failedFill);
        mocks.transcribe.mockResolvedValueOnce({ ok: true, text: '输入框空引用测试' });
        await act(async () => { useVoiceCommanderBridge.getState().toggle?.(); });
        await act(async () => {
            mocks.vadResolve?.({ kind: 'audio', blob: new Blob(['audio'], { type: 'audio/webm' }) });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(failedFill).toHaveBeenCalledWith('输入框空引用测试');
        expect(mocks.routeCommand).not.toHaveBeenCalled();
        expect(host.textContent).toContain('未就绪');

        // Case 3: mismatched sessionId filler -> does not call wrong session's filler and never routes as command
        const otherSessionFill = vi.fn(() => true);
        useVoiceCommanderBridge.getState().registerComposerFiller('sess-other', otherSessionFill);
        mocks.transcribe.mockResolvedValueOnce({ ok: true, text: '跨会话不能误填' });
        await act(async () => { useVoiceCommanderBridge.getState().toggle?.(); });
        await act(async () => {
            mocks.vadResolve?.({ kind: 'audio', blob: new Blob(['audio'], { type: 'audio/webm' }) });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(otherSessionFill).not.toHaveBeenCalled();
        expect(mocks.routeCommand).not.toHaveBeenCalled();
        expect(host.querySelector('[data-testid="voice-commander-transcript"]')?.textContent).toContain('跨会话不能误填');

        // Case 4: navigating to a non-session page resets dictate mode so voice commands work normally again
        mocks.pathname = '/briefings';
        mocks.transcribe.mockResolvedValueOnce({ ok: true, text: '打开资源中心' });
        mocks.routeCommand.mockResolvedValueOnce({
            ok: true,
            source: 'fast_path',
            action: { type: 'open_route', route: 'resources' },
            spokenReply: '已打开资源中心。',
            requiresConfirm: false,
            confidence: 0.99,
        });
        await act(async () => { root.render(React.createElement(VoiceCommanderDock)); });
        await act(async () => { await Promise.resolve(); });
        expect(useVoiceCommanderBridge.getState().inputMode).toBe('command');
        const fab = host.querySelector('[data-testid="voice-commander-fab"]') as HTMLButtonElement;
        expect(fab).toBeTruthy();
        await act(async () => { fab.click(); });
        await act(async () => {
            mocks.vadResolve?.({ kind: 'audio', blob: new Blob(['audio'], { type: 'audio/webm' }) });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(mocks.routeCommand).toHaveBeenCalledTimes(1);
        expect(mocks.push).toHaveBeenCalledWith('/resources');
    });

    it('refuses stale permission approval if the pending request disappeared before user tapped confirm', async () => {
        await act(async () => { root.render(React.createElement(VoiceCommanderDock)); });
        await act(async () => { await Promise.resolve(); });

        await act(async () => { useVoiceCommanderBridge.getState().toggle?.(); });
        await act(async () => {
            mocks.vadResolve?.({ kind: 'audio', blob: new Blob(['audio'], { type: 'audio/webm' }) });
            await Promise.resolve();
            await Promise.resolve();
        });

        // Request disappears externally before user taps confirm
        mocks.sessions['sess-1'].agentState.requests = {};
        const confirmBtn = host.querySelector('[data-testid="voice-commander-confirm-ok"]') as HTMLButtonElement;
        await act(async () => { confirmBtn.click(); });
        expect(mocks.sessionAllow).not.toHaveBeenCalled();
        expect(host.textContent).toContain('已失效');
    });

    it('cancels in-flight barge-in steering when active session changes mid-abort (prevents cross-session send)', async () => {
        let resolveAbort!: () => void;
        mocks.sessionAbort.mockImplementationOnce(() => new Promise<void>((r) => { resolveAbort = r; }));
        mocks.transcribe.mockResolvedValueOnce({ ok: true, text: '打断一下，改用方案 B' });
        mocks.routeCommand.mockResolvedValueOnce({
            ok: true,
            source: 'fast_path',
            action: { type: 'interrupt_and_steer', text: '改用方案 B' },
            spokenReply: '已打断并改向。',
            requiresConfirm: false,
            confidence: 0.95,
        });

        await act(async () => { root.render(React.createElement(VoiceCommanderDock)); });
        await act(async () => { await Promise.resolve(); });
        await act(async () => { useVoiceCommanderBridge.getState().toggle?.(); });
        await act(async () => {
            mocks.vadResolve?.({ kind: 'audio', blob: new Blob(['audio'], { type: 'audio/webm' }) });
            await Promise.resolve();
            await Promise.resolve();
        });

        // User switches session while abort is in-flight
        mocks.pathname = '/session/sess-2';
        await act(async () => { root.render(React.createElement(VoiceCommanderDock)); });
        await act(async () => { resolveAbort(); await Promise.resolve(); });

        expect(mocks.sessionAbort).toHaveBeenCalledWith('sess-1');
        expect(mocks.sendMessage).not.toHaveBeenCalled();
    });

    it('blocks explicit send_to_session when active session changed before routing resolved', async () => {
        let resolveRoute!: (val: any) => void;
        mocks.transcribe.mockResolvedValueOnce({ ok: true, text: '帮我跑单测' });
        mocks.routeCommand.mockImplementationOnce(() => new Promise((r) => { resolveRoute = r; }));

        await act(async () => { root.render(React.createElement(VoiceCommanderDock)); });
        await act(async () => { await Promise.resolve(); });
        await act(async () => { useVoiceCommanderBridge.getState().toggle?.(); });
        await act(async () => {
            mocks.vadResolve?.({ kind: 'audio', blob: new Blob(['audio'], { type: 'audio/webm' }) });
            await Promise.resolve();
            await Promise.resolve();
        });

        // Commit route switch to sess-2 before routeCommand resolves (even with explicit action.sessionId='sess-1')
        mocks.pathname = '/session/sess-2';
        await act(async () => {
            root.render(React.createElement(VoiceCommanderDock));
        });
        await act(async () => {
            resolveRoute({
                ok: true,
                source: 'director_llm',
                action: { type: 'send_to_session', sessionId: 'sess-1', text: '帮我跑单测' },
                spokenReply: '已发送。',
                requiresConfirm: false,
                confidence: 0.9,
            });
            await Promise.resolve();
        });
        expect(mocks.sendMessage).not.toHaveBeenCalled();
    });

    it('keeps floating FAB on non-session routes, executes dispatch_specialist, and handles routing errors gracefully', async () => {
        mocks.pathname = '/briefings';
        mocks.transcribe.mockResolvedValueOnce({ ok: true, text: '让分析专员小蓝查数据' });
        mocks.routeCommand.mockResolvedValueOnce({
            ok: true,
            source: 'fast_path',
            action: { type: 'dispatch_specialist', specialistId: 'sp-blue', specialistName: '分析专员小蓝', prompt: '查数据' },
            spokenReply: '已交给分析专员小蓝处理。',
            requiresConfirm: false,
            confidence: 0.95,
        });

        await act(async () => { root.render(React.createElement(VoiceCommanderDock)); });
        await act(async () => { await Promise.resolve(); });
        const fab = host.querySelector('[data-testid="voice-commander-fab"]') as HTMLButtonElement;
        expect(fab).toBeTruthy();
        await act(async () => { fab.click(); });
        await act(async () => {
            mocks.vadResolve?.({ kind: 'audio', blob: new Blob(['audio'], { type: 'audio/webm' }) });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(mocks.dispatchSpecialist).toHaveBeenCalledWith('sp-blue', { title: '查数据', prompt: '查数据' });

        // Routing network error shows graceful error banner without crashing
        mocks.transcribe.mockResolvedValueOnce({ ok: true, text: '打开决策台' });
        mocks.routeCommand.mockRejectedValueOnce(new Error('network_down'));
        await act(async () => { fab.click(); });
        await act(async () => {
            mocks.vadResolve?.({ kind: 'audio', blob: new Blob(['audio'], { type: 'audio/webm' }) });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(host.textContent).toContain('解析失败');
    });

    it('stands clear above the composer, caps maxHeight in tight/keyboard viewports, and never overlaps', () => {
        const desktop = placeAboveComposer({ left: 400, top: 760, width: 800 }, { width: 1440, height: 900 });
        expect(desktop).toEqual({ left: 620, width: 360, bottom: 154, maxHeight: 730 });
        const phone = placeAboveComposer({ left: 8, top: 700, width: 374 }, { width: 390, height: 844 });
        expect(phone).toEqual({ left: 16, width: 358, bottom: 158, maxHeight: 670 });

        // Tight vertical space above a tall composer: HUD stays strictly above composer and caps maxHeight for scrolling
        const tight = placeAboveComposer({ left: 8, top: 150, width: 374 }, { width: 390, height: 844 }, 220);
        expect(tight).toEqual({ left: 16, width: 358, bottom: 708, maxHeight: 120 });
        expect(844 - (tight.bottom ?? 0)).toBe(136); // 14px gap above composer.top=150

        // Compact measured HUD (66px) still fits above composer.top=100 (70px available) without jumping
        const compactTight = placeAboveComposer({ left: 8, top: 100, width: 374 }, { width: 390, height: 844 }, 66);
        expect(compactTight).toEqual({ left: 16, width: 358, bottom: 758, maxHeight: 70 });

        // Tight headroom (top=60 -> 48px available with 6px tight margins): enters compact single-row HUD strictly above composer (ZERO overlap!)
        const tightHeadroom = placeAboveComposer({ left: 8, top: 60, width: 374 }, { width: 390, height: 844 }, 112);
        expect(tightHeadroom).toEqual({ left: 16, width: 358, bottom: 790, maxHeight: 48, compact: true });
        const renderedHeight = Math.min(112, tightHeadroom.maxHeight!);
        const hudBottomY = 844 - tightHeadroom.bottom!;
        const hudTopY = hudBottomY - renderedHeight;
        expect(hudBottomY).toBeLessThanOrEqual(60 - 6);
        expect(hudTopY).toBeGreaterThanOrEqual(6);

        // Truly zero-space extreme (top=20 -> <36px above composer): falls back to top safe edge in compact mode
        const zeroHeadroom = placeAboveComposer({ left: 8, top: 20, width: 374 }, { width: 390, height: 844 }, 112);
        expect(zeroHeadroom).toEqual({ left: 16, width: 358, top: 6, maxHeight: 832, compact: true });
        expect(zeroHeadroom.bottom).toBeUndefined();

        // Mobile soft keyboard via visualViewport: keeps HUD inside visualViewport and above composer
        const keyboardSession = placeAboveComposer(
            { left: 8, top: 380, width: 374 },
            { width: 390, height: 844, visualWidth: 390, visualHeight: 460, visualOffsetLeft: 0, visualOffsetTop: 0 },
            140,
        );
        expect(keyboardSession).toEqual({ left: 16, width: 358, bottom: 478, maxHeight: 350 });

        // Missing composer falls back safely inside desktop and mobile keyboard viewports
        expect(placeAboveComposer(null, { width: 1440, height: 900 })).toEqual({ left: 540, width: 360, bottom: 176, maxHeight: 708 });
        const keyboardFloating = placeFloatingHud(
            true,
            { width: 390, height: 844, visualWidth: 390, visualHeight: 420, visualOffsetLeft: 0, visualOffsetTop: 0 },
        );
        expect(keyboardFloating).toEqual({ right: 16, bottom: 440, width: 336, maxHeight: 334 });
    });

    it('re-binds dynamically when composer mounts late, remounts, or focus moves across split views, and responds to visualViewport', async () => {
        const observed = new Set<Element>();
        const unobserveSpy = vi.fn((el: Element) => { observed.delete(el); });
        const observeSpy = vi.fn((el: Element) => { observed.add(el); });
        const disconnectSpy = vi.fn(() => { observed.clear(); });
        const origRO = (globalThis as any).ResizeObserver;
        const origVV = (window as any).visualViewport;
        const vvListeners: Record<string, Set<EventListener>> = { resize: new Set(), scroll: new Set() };
        const fakeVV = {
            width: 1440,
            height: 900,
            offsetLeft: 0,
            offsetTop: 0,
            addEventListener: vi.fn((type: string, fn: EventListener) => { vvListeners[type]?.add(fn); }),
            removeEventListener: vi.fn((type: string, fn: EventListener) => { vvListeners[type]?.delete(fn); }),
        };
        (globalThis as any).ResizeObserver = class {
            observe = observeSpy;
            unobserve = unobserveSpy;
            disconnect = disconnectSpy;
        };
        Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
        Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
        Object.defineProperty(window, 'visualViewport', { value: fakeVV, configurable: true });

        const makeComposer = (rect: { left: number; top: number; width: number; height: number }) => {
            const el = document.createElement('div');
            el.setAttribute('data-yulor-focus-within', 'composer');
            const input = document.createElement('textarea');
            el.appendChild(input);
            el.getBoundingClientRect = () => ({ ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height, x: rect.left, y: rect.top, toJSON: () => ({}) } as DOMRect);
            return { el, input };
        };

        try {
            await act(async () => { root.render(React.createElement(VoiceCommanderDock)); });
            await act(async () => { await Promise.resolve(); });
            // Expand HUD before any composer exists
            await act(async () => { useVoiceCommanderBridge.getState().toggle?.(); });
            const getWrapper = () => host.firstElementChild as HTMLElement;
            const getPanel = () => host.querySelector('[data-testid="voice-commander-panel"]') as HTMLElement;
            expect(getWrapper().style.bottom).toBe('176px');
            expect(getPanel().style.overflowY).toBe('auto');

            // 1) Late-mounted composer triggers MutationObserver and re-binds HUD above composer 1
            const c1 = makeComposer({ left: 100, top: 720, width: 500, height: 120 });
            await act(async () => {
                document.body.appendChild(c1.el);
                await Promise.resolve();
            });
            expect(observed.has(c1.el)).toBe(true);
            expect(getWrapper().style.bottom).toBe('194px'); // 900 - (720 - 14)

            // 2) Split view adds composer 2 and moves focus there -> unobserves c1, observes c2, shifts horizontally
            const c2 = makeComposer({ left: 780, top: 680, width: 500, height: 120 });
            await act(async () => {
                document.body.appendChild(c2.el);
                c2.input.focus();
                c2.input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
                await Promise.resolve();
            });
            expect(unobserveSpy).toHaveBeenCalledWith(c1.el);
            expect(observed.has(c2.el)).toBe(true);
            expect(getWrapper().style.bottom).toBe('234px'); // 900 - (680 - 14)
            expect(getWrapper().style.left).toBe('850px'); // middle 1030 - 180

            // 3) Soft keyboard shrinks visualViewport -> panel maxHeight clamps and stays inside visualViewport
            await act(async () => {
                fakeVV.height = 500;
                vvListeners.resize.forEach((fn) => fn(new Event('resize')));
                await Promise.resolve();
            });
            expect(getWrapper().style.bottom).toBe('416px'); // 900 - (500 - 16)
            expect(getPanel().style.maxHeight).toBe('468px');

            // 4) Composer 2 unmounts -> unobserves c2 and falls back cleanly to remaining connected composer 1
            await act(async () => {
                c2.el.remove();
                await Promise.resolve();
            });
            expect(unobserveSpy).toHaveBeenCalledWith(c2.el);
            expect(observed.has(c1.el)).toBe(true);

            // 5) Composer grows tall (top=60) -> HUD switches to compact mode, caps maxHeight=48, and stays strictly above composer (zero overlap)
            const cTall = makeComposer({ left: 100, top: 60, width: 500, height: 780 });
            await act(async () => {
                c1.el.remove();
                fakeVV.height = 900;
                document.body.appendChild(cTall.el);
                await Promise.resolve();
            });
            expect(getWrapper().style.bottom).toBe('846px'); // 900 - (60 - 6) => hudBottomY = 54 < 60
            expect(getPanel().style.maxHeight).toBe('48px'); // hudTopY >= 54 - 48 = 6 >= 0
            expect(getPanel().style.overflowY).toBe('auto');
            // Compact mode keeps the primary stop/send CTA reachable on row 1 (no duplicate stop button)
            expect(host.querySelectorAll('[data-testid="voice-commander-stop"]').length).toBe(1);

            // Cleanup on close disconnects observers and removes visualViewport listeners
            await act(async () => {
                (host.querySelector('[data-testid="voice-commander-close"]') as HTMLButtonElement).click();
                await Promise.resolve();
            });
            expect(disconnectSpy).toHaveBeenCalled();
            expect(vvListeners.resize.size).toBe(0);
            expect(vvListeners.scroll.size).toBe(0);
            cTall.el.remove();
        } finally {
            (globalThis as any).ResizeObserver = origRO;
            Object.defineProperty(window, 'visualViewport', { value: origVV, configurable: true });
        }
    });

    it('says plainly what each mode does, and both Close and Escape dismiss a finished/error HUD', async () => {
        const $ = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
        await act(async () => { root.render(React.createElement(VoiceCommanderDock)); });
        await act(async () => { await Promise.resolve(); });
        await act(async () => { useVoiceCommanderBridge.getState().toggle?.(); });
        expect($('voice-commander-panel')!.textContent).toContain('正在聆听说完自动发送');
        expect($('voice-commander-stop')!.textContent).toBe('发送');
        await act(async () => { $('voice-commander-mode-toggle')!.click(); });
        expect($('voice-commander-panel')!.textContent).toContain('正在聆听说完填入输入框');
        expect($('voice-commander-stop')!.textContent).toBe('填入');

        await act(async () => {
            mocks.vadResolve?.({ kind: 'error', reason: 'empty' });
            await Promise.resolve();
        });
        expect($('voice-commander-panel')!.textContent).toContain('未检测到说话声');
        await act(async () => { $('voice-commander-close')!.click(); });
        expect($('voice-commander-panel')).toBeNull();

        // Trigger another idle error banner and verify Escape dismisses it even though phase === 'idle'
        await act(async () => { useVoiceCommanderBridge.getState().toggle?.(); });
        await act(async () => {
            mocks.vadResolve?.({ kind: 'error', reason: 'empty' });
            await Promise.resolve();
        });
        expect($('voice-commander-panel')!.textContent).toContain('未检测到说话声');
        const escOpen = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
        await act(async () => { window.dispatchEvent(escOpen); });
        expect(escOpen.defaultPrevented).toBe(true);
        expect($('voice-commander-panel')).toBeNull();

        // Once collapsed, Escape should not be intercepted
        const escClosed = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
        await act(async () => { window.dispatchEvent(escClosed); });
        expect(escClosed.defaultPrevented).toBe(false);
    });
});
