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
    View: ({ children, testID }: any) => React.createElement('div', { 'data-testid': testID }, children),
    ActivityIndicator: () => React.createElement('i', { 'data-testid': 'spinner' }),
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
    lmcColors: () => ({ border: '#ddd', brand: '#0060f0', brandInk: '#0060f0', onBrand: '#fff' }),
    uiFont: { caption: {}, micro: {} },
    uiRadius: { control: 8 },
    uiTones: () => ({
        danger: { bg: '#fee', border: '#f99', fg: '#c00' },
        warning: { bg: '#ffe', border: '#fc0', fg: '#960' },
    }),
}));
vi.mock('@/components/lmc/elevation', () => ({ lmcElevation: () => ({}) }));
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
});
