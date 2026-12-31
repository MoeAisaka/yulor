import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as React from 'react';
// @ts-expect-error react-test-renderer has no bundled types in this workspace
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutopilotMission, PendingApproval } from 'lmc-wire';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const accountRequest = vi.fn();
const uploadedText = vi.fn();

vi.mock('@/sync/apiAccounts', () => ({ accountRequest: (...args: unknown[]) => accountRequest(...args) }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => ({ token: 'test-token' }) } }));
vi.mock('@/sync/storage', () => ({ useLocalSetting: () => false }));
vi.mock('@/text', () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${Object.values(params).join(' ')}` : key),
    getDateLocale: () => 'en-US',
}));
vi.mock('react-native-mmkv', () => ({ MMKV: class { getString() { return undefined; } } }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: (props: Record<string, unknown>) => React.createElement('Icon', props) }));
vi.mock('react-native', () => ({
    ActivityIndicator: (props: Record<string, unknown>) => React.createElement('ActivityIndicator', props),
    Pressable: ({ children, ...props }: Record<string, any>) => React.createElement('Pressable', props, children),
    Text: ({ children, ...props }: Record<string, any>) => React.createElement('Text', props, children),
    View: ({ children, ...props }: Record<string, any>) => React.createElement('View', props, children),
    Platform: { OS: 'web', select: (map: Record<string, unknown>) => map.web ?? map.default },
}));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: true,
            colors: {
                surface: '#1c1c1c',
                surfaceHigh: '#242424',
                surfacePressed: '#303030',
                text: '#ffffff',
                textSecondary: '#a0a0a0',
                divider: '#444444',
                button: { secondary: { tint: '#c0c0c0' } },
            },
        },
    }),
}));

import * as api from '@/sync/apiMissions';
import { getVoiceConfig, transcribeVoiceAudio, updateVoiceConfig, VoiceAudioTooLargeError } from '@/sync/apiVoiceProxy';
import { localSettingsDefaults, localSettingsParse } from '@/sync/localSettings';
import { AgentGoalBar } from '@/components/AgentGoalBar';
import {
    canSubmitResume,
    emptyMissionDraft,
    formatDisplayArgs,
    formatTokenCount,
    isProcessIsolationOnly,
    missionControls,
    missionErrorKey,
    missionProgress,
    parseBudgetForm,
    pendingRedGate,
    selectSessionMission,
    sortMissions,
    toDraftBody,
    hubTargetOf,
    missionEngineFromFlavor,
    selectEligibleHubSessions,
} from './missionsViewModel';
import { isDesktopBrowser, pickRecorderMimeType, startSpeechDictation, startVoiceRecording } from './voiceRecorder';
import { useVoiceDictation } from './useVoiceDictation';

const approval: PendingApproval = {
    approvalId: 'appr_0001',
    missionId: 'mis_0001',
    toolName: 'Bash',
    gateTier: 'red',
    reason: 'push to remote',
    actionDigest: 'a'.repeat(64),
    displaySummary: 'git push origin feature',
    displayArgs: { command: 'git push origin feature' },
    executionMode: 'tool_grant',
    grantState: 'pending',
    createdAt: 1,
    expiresAt: 10_000,
};

function mission(patch: Partial<AutopilotMission> = {}): AutopilotMission {
    return {
        id: 'mis_0001',
        accountId: 'acc',
        title: 'Ship the fix',
        goal: 'Make tests pass',
        status: 'running',
        autonomyLevel: 'balanced',
        isolationTier: 'tier_b_process_env',
        engine: 'codex',
        workspaceMode: 'isolated_worktree',
        sessionId: 'session-1',
        lease: null,
        lastLeaseEpoch: 0,
        pendingApproval: null,
        budget: { maxTurns: 40, maxTotalTokens: 2_000_000, maxActiveWallMinutes: 180, usedTurns: 10, usedTotalTokens: 500_000, usedActiveWallMs: 0 },
        pacing: {} as AutopilotMission['pacing'],
        schedule: { kind: 'none', webhookEnabled: false },
        journal: [],
        handoffSnapshots: [],
        modifiedTestFiles: [],
        requireCrossModelReview: false,
        createdByChannel: 'web',
        createdAt: 1,
        updatedAt: 1,
        ...patch,
    };
}

describe('mission view model', () => {
    it('offers only the controls the server accepts in each state', () => {
        expect(missionControls(mission({ status: 'draft' }))).toMatchObject({ canStart: true, canPause: false, canResume: false, canCancel: true });
        expect(missionControls(mission({ status: 'running' }))).toMatchObject({ canStart: false, canPause: true, canTakeover: true, canResume: false });
        expect(missionControls(mission({ status: 'blocked' }))).toMatchObject({ canResume: true, canPause: false });
        expect(missionControls(mission({ status: 'cancelled' }))).toMatchObject({ canCancel: false, canEditBudget: false, canResume: false });
    });

    it('requires an explicit acknowledgement only after an unknown remote outcome', () => {
        const unknown = missionControls(mission({ status: 'paused', pauseReason: 'unknown_remote_outcome' }));
        expect(unknown.needsOutcomeAck).toBe(true);
        expect(canSubmitResume(unknown, false)).toBe(false);
        expect(canSubmitResume(unknown, true)).toBe(true);
        expect(canSubmitResume(missionControls(mission({ status: 'paused', pauseReason: 'user_paused' })), false)).toBe(true);
    });

    it('shows a red gate only while a decision is actually open', () => {
        expect(pendingRedGate(mission({ status: 'awaiting_approval', pendingApproval: approval }))).toBe(approval);
        expect(pendingRedGate(mission({ status: 'paused', pendingApproval: approval }))).toBeNull();
        expect(pendingRedGate(mission({ status: 'awaiting_approval', pendingApproval: { ...approval, grantState: 'approved' } }))).toBeNull();
    });

    it('formats arguments, progress and isolation', () => {
        expect(formatDisplayArgs({ command: 'ls', opts: { a: 1 } })).toEqual([
            { key: 'command', value: 'ls' },
            { key: 'opts', value: '{\n  "a": 1\n}' },
        ]);
        expect(formatTokenCount(1_250_000)).toBe('1.3M');
        expect(missionProgress(mission().budget)).toMatchObject({ turns: '10/40', tokens: '500K/2M', turnRatio: 0.25 });
        expect(isProcessIsolationOnly(mission())).toBe(true);
        expect(isProcessIsolationOnly(mission({ hostAttestedIsolationTier: 'tier_a_linux_bwrap' }))).toBe(false);
    });

    it('validates the draft and derives title from goal when omitted', () => {
        expect(toDraftBody(emptyMissionDraft())).toBeNull();
        const body = toDraftBody({ ...emptyMissionDraft(), title: ' T ', goal: ' G ', repoPath: ' /repo ' });
        expect(body).toMatchObject({ title: 'T', goal: 'G', repoPath: '/repo', engine: 'codex', autonomyLevel: 'balanced' });
        expect(body).not.toHaveProperty('branch');
        const goalOnly = toDraftBody({ ...emptyMissionDraft(), goal: '  Optimize latency\nwith benchmarks ' });
        expect(goalOnly).toMatchObject({ title: 'Optimize latency', goal: 'Optimize latency\nwith benchmarks' });
        expect(parseBudgetForm({ maxTurns: '0', maxTotalTokens: '10000', maxActiveWallMinutes: '5' })).toBeNull();
        expect(parseBudgetForm({ maxTurns: '500', maxTotalTokens: '10000', maxActiveWallMinutes: '1440' })).toEqual({ maxTurns: 500, maxTotalTokens: 10_000, maxActiveWallMinutes: 1440 });
    });

    it('orders what needs a person first and picks the session mission', () => {
        const waiting = mission({ id: 'mis_wait', status: 'awaiting_approval', updatedAt: 1 });
        const running = mission({ id: 'mis_run', updatedAt: 50 });
        const done = mission({ id: 'mis_done', status: 'completed', updatedAt: 99 });
        expect(sortMissions([done, running, waiting]).map((m) => m.id)).toEqual(['mis_wait', 'mis_run', 'mis_done']);
        expect(selectSessionMission([done, running, waiting], 'session-1')?.id).toBe('mis_wait');
        expect(selectSessionMission([done], 'session-1')).toBeNull();
        expect(selectSessionMission([running], 'other')).toBeNull();
    });

    it('maps server error codes without echoing server text', () => {
        expect(missionErrorKey({ code: 'mission_concurrency_limit' })).toBe('lmc.missions.errorConcurrency');
        expect(missionErrorKey({ code: 'constructor' })).toBe('lmc.missions.errorGeneric');
        expect(missionErrorKey(new Error('x'))).toBe('lmc.missions.errorGeneric');
    });
});

describe('mission and voice API contracts', () => {
    beforeEach(() => {
        accountRequest.mockReset();
        accountRequest.mockResolvedValue({ ok: true, mission: mission(), missions: [], brief: {}, webhookSecret: 's' });
    });

    const lastCall = () => {
        const [path, options] = accountRequest.mock.calls.at(-1) as [string, RequestInit | undefined];
        return { path, method: options?.method ?? 'GET', body: typeof options?.body === 'string' ? JSON.parse(options.body) : options?.body };
    };

    it('uses the server routes, methods and bodies', async () => {
        const base = '/v1/lmc/missions';
        const cases: Array<[() => Promise<unknown>, string, string, unknown]> = [
            [() => api.listMissions(), base, 'GET', undefined],
            [() => api.getMission('mis_0001'), `${base}/mis_0001`, 'GET', undefined],
            [() => api.createMissionDraft({ title: 'T', goal: 'G' }), base, 'POST', { title: 'T', goal: 'G', createdByChannel: 'web' }],
            [() => api.startMission('mis_0001'), `${base}/mis_0001/start`, 'POST', {}],
            [() => api.approveMission('mis_0001', 'appr_0001', ' ok '), `${base}/mis_0001/approve`, 'POST', { approvalId: 'appr_0001', note: 'ok' }],
            [() => api.rejectMission('mis_0001', 'appr_0001', ''), `${base}/mis_0001/reject`, 'POST', { approvalId: 'appr_0001' }],
            [() => api.pauseMission('mis_0001', 'user_takeover'), `${base}/mis_0001/pause`, 'POST', { reason: 'user_takeover' }],
            [() => api.resumeMission('mis_0001', { acknowledgeUnknownOutcome: true }), `${base}/mis_0001/resume`, 'POST', { acknowledgeUnknownOutcome: true }],
            [() => api.updateMissionBudget('mis_0001', { maxTurns: 9 }), `${base}/mis_0001/budget`, 'PATCH', { maxTurns: 9 }],
            [() => api.updateMissionGatePolicy('mis_0001', { autonomyLevel: 'conservative' }), `${base}/mis_0001/gate-policy`, 'PATCH', { autonomyLevel: 'conservative' }],
            [() => api.cancelMission('mis_0001'), `${base}/mis_0001/cancel`, 'POST', {}],
            [() => api.rotateMissionWebhookSecret('mis_0001'), `${base}/mis_0001/webhook-secret`, 'POST', {}],
            [() => api.getMissionMorningBrief(), `${base}/morning-brief?windowHours=24`, 'GET', undefined],
            [() => api.getMissionHooks(), `${base}/hooks`, 'GET', undefined],
            [() => api.getMissionHookCoverage(), `${base}/hooks/coverage`, 'GET', undefined],
            [() => api.replaceMissionHooks([]), `${base}/hooks`, 'PUT', { hooks: [] }],
        ];
        for (const [call, path, method, body] of cases) {
            await call();
            expect(lastCall()).toEqual({ path, method, body });
        }
    });

    it('matches route declarations in the server source', () => {
        const server = readFileSync(resolve(__dirname, '../../../../lmc-server/sources/lmc/missions/routes.ts'), 'utf8');
        for (const action of ['start', 'approve', 'reject', 'pause', 'resume', 'cancel', 'webhook-secret']) {
            expect(server).toContain(`scope.post('/v1/lmc/missions/:id/${action}'`);
        }
        for (const action of ['budget', 'gate-policy']) expect(server).toContain(`scope.patch('/v1/lmc/missions/:id/${action}'`);
        for (const path of ['', '/:id', '/hooks', '/hooks/coverage', '/morning-brief']) {
            expect(server).toContain(`scope.get('/v1/lmc/missions${path}'`);
        }
    });

    it('uploads raw audio and refuses more than 10 MiB before the network', async () => {
        await getVoiceConfig();
        expect(lastCall()).toMatchObject({ path: '/v1/lmc/voice/config', method: 'GET' });
        await updateVoiceConfig({ apiKey: null });
        expect(lastCall()).toEqual({ path: '/v1/lmc/voice/config', method: 'PUT', body: { apiKey: null } });

        const audio = new Blob([new Uint8Array(8)], { type: 'audio/mp4' });
        await transcribeVoiceAudio(audio);
        const [path, options] = accountRequest.mock.calls.at(-1) as [string, RequestInit];
        expect(path).toBe('/v1/lmc/voice/transcribe');
        expect(options.method).toBe('POST');
        expect(options.headers).toEqual({ 'Content-Type': 'audio/mp4' });
        expect(options.body).toBe(audio);

        accountRequest.mockClear();
        await expect(transcribeVoiceAudio({ size: 10 * 1024 * 1024 + 1, type: 'audio/webm' } as Blob)).rejects.toBeInstanceOf(VoiceAudioTooLargeError);
        expect(accountRequest).not.toHaveBeenCalled();
    });
});

describe('AgentGoalBar mission mode', () => {
    const find = (node: React.ReactNode, testID: string): any => {
        if (!React.isValidElement<Record<string, any>>(node)) return null;
        if (node.props.testID === testID) return node;
        for (const child of React.Children.toArray(node.props.children)) {
            const found = find(child, testID);
            if (found) return found;
        }
        return null;
    };
    const text = (node: React.ReactNode): string => {
        if (typeof node === 'string' || typeof node === 'number') return String(node);
        if (!React.isValidElement<Record<string, any>>(node)) return '';
        return React.Children.toArray(node.props.children).map(text).join('');
    };

    it('shows status and a one-tap approval shortcut without turns or token clutter', () => {
        const onOpenMission = vi.fn();
        const element = AgentGoalBar({ mission: mission({ status: 'awaiting_approval', pendingApproval: approval }), onOpenMission })!;
        expect(text(element)).toContain('lmc.missions.statusAwaitingApproval');
        expect(text(element)).not.toContain('lmc.missions.turnsValue');
        expect(text(element)).not.toContain('lmc.missions.tokensValue');
        find(element, 'goal-bar-approval').props.onPress();
        expect(onOpenMission).toHaveBeenCalledWith('mis_0001');
    });

    it('hides the shortcut without a pending gate and renders nothing without goal or mission', () => {
        expect(find(AgentGoalBar({ mission: mission(), onOpenMission: vi.fn() }), 'goal-bar-approval')).toBeNull();
        expect(AgentGoalBar({})).toBeNull();
    });
});

class FakeRecorder {
    static supported = (type: string) => type.startsWith('audio/webm');
    static isTypeSupported = (type: string) => FakeRecorder.supported(type);
    static last: FakeRecorder;
    state: 'inactive' | 'recording' = 'inactive';
    mimeType: string;
    ondataavailable: ((event: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(_stream: unknown, options?: { mimeType?: string }) {
        this.mimeType = options?.mimeType ?? '';
        FakeRecorder.last = this;
    }
    start() {
        this.state = 'recording';
    }
    stop() {
        this.state = 'inactive';
        queueMicrotask(() => {
            this.ondataavailable?.({ data: new Blob(['audio']) });
            this.onstop?.();
        });
    }
}

function fakeMic() {
    const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }];
    const stream = { getTracks: () => tracks } as unknown as MediaStream;
    const released = () => tracks.every((track) => track.stop.mock.calls.length > 0);
    return { tracks, stream, released, env: { getUserMedia: async () => stream, Recorder: FakeRecorder as any } };
}

const opened = () => new Promise((done) => setTimeout(done, 0));

describe('voice capture releases the microphone', () => {
    afterEach(() => vi.useRealTimers());

    it('releases tracks synchronously on stop and keeps the audio', async () => {
        const mic = fakeMic();
        const recording = startVoiceRecording(mic.env);
        await opened();
        expect(mic.released()).toBe(false);
        recording.stop();
        expect(mic.released()).toBe(true);
        await expect(recording.result).resolves.toMatchObject({ kind: 'audio' });
    });

    it('releases tracks on recorder error, cancel and size limit', async () => {
        const failed = fakeMic();
        const first = startVoiceRecording(failed.env);
        await opened();
        FakeRecorder.last.onerror!();
        expect(failed.released()).toBe(true);
        await expect(first.result).resolves.toEqual({ kind: 'error', reason: 'failed' });

        const cancelled = fakeMic();
        const second = startVoiceRecording(cancelled.env);
        await opened();
        second.cancel();
        expect(cancelled.released()).toBe(true);
        await expect(second.result).resolves.toEqual({ kind: 'cancelled' });

        const large = fakeMic();
        const third = startVoiceRecording(large.env, { maxBytes: 3 });
        await opened();
        FakeRecorder.last.ondataavailable!({ data: new Blob(['too big']) });
        expect(large.released()).toBe(true);
        await expect(third.result).resolves.toEqual({ kind: 'error', reason: 'too_large' });
    });

    it('releases a stream granted after the caller already left', async () => {
        const mic = fakeMic();
        const recording = startVoiceRecording(mic.env);
        recording.cancel();
        await opened();
        expect(mic.released()).toBe(true);
    });

    it('releases tracks when the recorder cannot be built', async () => {
        const mic = fakeMic();
        class Broken {
            static isTypeSupported = () => false;
            constructor() {
                throw new Error('unsupported');
            }
        }
        const recording = startVoiceRecording({ ...mic.env, Recorder: Broken as any });
        await expect(recording.result).resolves.toEqual({ kind: 'error', reason: 'failed' });
        expect(mic.released()).toBe(true);
    });

    it('stops at the time limit and reports a denied permission', async () => {
        vi.useFakeTimers();
        const mic = fakeMic();
        const recording = startVoiceRecording(mic.env);
        await vi.advanceTimersByTimeAsync(120_000);
        expect(mic.released()).toBe(true);
        await expect(recording.result).resolves.toMatchObject({ kind: 'audio' });

        const denied = startVoiceRecording({ ...mic.env, getUserMedia: async () => { throw Object.assign(new Error('no'), { name: 'NotAllowedError' }); } });
        await expect(denied.result).resolves.toEqual({ kind: 'error', reason: 'permission' });
    });

    it('prefers Opus and falls back to MP4 for iOS Safari', () => {
        expect(pickRecorderMimeType(() => true)).toBe('audio/webm;codecs=opus');
        expect(pickRecorderMimeType((type) => type === 'audio/mp4')).toBe('audio/mp4');
    });

    it('releases the microphone when the composer unmounts mid-recording', async () => {
        const mic = fakeMic();
        vi.stubGlobal('MediaRecorder', FakeRecorder);
        vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: mic.env.getUserMedia }, userAgent: 'Desktop', maxTouchPoints: 0 });
        accountRequest.mockReset();
        accountRequest.mockResolvedValue({ ok: true, config: { enabled: true, configured: true, maxAudioBytes: 1 } });
        let dictation!: ReturnType<typeof useVoiceDictation>;
        const Probe = () => {
            dictation = useVoiceDictation({ scopeKey: 'session-1', onText: uploadedText });
            return null;
        };
        let renderer!: { unmount(): void };
        await act(async () => {
            renderer = create(React.createElement(Probe));
        });
        expect(dictation.engine).toBe('server');
        await act(async () => {
            dictation.toggle();
            await opened();
        });
        expect(dictation.phase).toBe('recording');
        expect(mic.released()).toBe(false);
        await act(async () => {
            renderer.unmount();
            await opened();
        });
        expect(mic.released()).toBe(true);
        expect(uploadedText).not.toHaveBeenCalled();
        expect(accountRequest).toHaveBeenCalledTimes(1);
        vi.unstubAllGlobals();
    });
});

describe('browser speech fallback and device preference defaults', () => {
    it('keeps morning brief opt-in off while enabling browser speech by default', () => {
        expect(localSettingsDefaults.missionMorningBriefEnabled).toBe(false);
        expect(localSettingsDefaults.voiceBrowserSpeechEnabled).toBe(true);
        expect(localSettingsParse({ zenMode: true })).toMatchObject({ missionMorningBriefEnabled: false, voiceBrowserSpeechEnabled: true });
    });

    it('is offered to desktop browsers only', () => {
        expect(isDesktopBrowser({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)', maxTouchPoints: 0 })).toBe(true);
        expect(isDesktopBrowser({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)', maxTouchPoints: 5 })).toBe(false);
        expect(isDesktopBrowser({ userAgent: 'Mozilla/5.0 (iPhone)' })).toBe(false);
    });

    it('returns the final transcripts when recognition ends', async () => {
        let instance: any;
        class Recognition {
            lang = '';
            continuous = false;
            interimResults = true;
            onresult: any = null;
            onerror: any = null;
            onend: any = null;
            constructor() {
                instance = this;
            }
            start() {}
            stop() {
                this.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: ' hello ' }], { isFinal: true })] });
                this.onend();
            }
            abort() {}
        }
        const dictation = startSpeechDictation(Recognition as any, { lang: 'en-US' });
        dictation.stop();
        await expect(dictation.result).resolves.toEqual({ kind: 'text', text: 'hello' });
        expect(instance.lang).toBe('en-US');
    });
});

describe('red-gate approval stays voice free', () => {
    it('imports no voice control on the approval surfaces', () => {
        for (const file of ['RedGateApprovalCard.tsx', 'MissionsDashboard.tsx', 'missionUi.tsx']) {
            const source = readFileSync(resolve(__dirname, file), 'utf8');
            expect(source, file).not.toMatch(/^import[^;]*(?:Voice|voice|Dictation)[^;]*;/m);
        }
    });
});

describe('mounting a mission on a hub session', () => {
    const session = (id: string, extra: Record<string, unknown> = {}, metadata: Record<string, unknown> = {}) => ({ id, active: false, updatedAt: 1, metadata: { flavor: 'codex', machineId: 'm1', path: `/repo/${id}`, ...metadata }, ...extra });
    const mission = (sessionId: string, status: string) => ({ sessionId, status }) as any;

    it('maps agent flavors to mission engines', () => {
        expect(['agy', 'antigravity', 'Gemini', 'claude', 'codex', 'other', null].map((flavor) => missionEngineFromFlavor(flavor))).toEqual(['agy', 'agy', 'agy', 'claude', 'codex', 'codex', 'codex']);
    });

    it('leaves out worker, side-chat and group-bot sessions', () => {
        const picked = selectEligibleHubSessions([
            session('hub'),
            session('worker', {}, { orchestration: { role: 'worker' } }),
            session('controller', {}, { orchestration: { role: 'controller' } }),
            session('side', {}, { isSideChat: true }),
            session('group', {}, { dingtalkBot: { mode: 'group' } }),
            session('dm', {}, { dingtalkBot: { mode: 'dm' } }),
        ], []);
        expect(picked.map((choice) => choice.session.id).sort()).toEqual(['controller', 'dm', 'hub']);
    });

    it('lists active sessions first, then the most recently updated', () => {
        const picked = selectEligibleHubSessions([session('old', { updatedAt: 5 }), session('live-old', { active: true, updatedAt: 2 }), session('new', { updatedAt: 9 }), session('live-new', { active: true, updatedAt: 7 })], []);
        expect(picked.map((choice) => choice.session.id)).toEqual(['live-new', 'live-old', 'new', 'old']);
    });

    it('marks a session busy only while its mission is open', () => {
        const picked = selectEligibleHubSessions([session('a'), session('b'), session('c')], [mission('a', 'running'), mission('b', 'completed'), mission('c', 'draft'), mission('gone', 'paused')]);
        expect(Object.fromEntries(picked.map((choice) => [choice.session.id, choice.busy]))).toEqual({ a: true, b: false, c: true });
    });

    it('inherits engine, machine, model and path from the picked session', () => {
        const [choice] = selectEligibleHubSessions([session('hub', { modelMode: 'opus' }, { flavor: 'gemini' })], []);
        expect(choice.engine).toBe('agy');
        expect(hubTargetOf(choice)).toEqual({ sessionId: 'hub', engine: 'agy', machineId: 'm1', model: 'opus', path: '/repo/hub' });
    });

    it('builds a hub-bound draft, and keeps the isolated draft as it was', () => {
        const base = { ...emptyMissionDraft(), title: ' T ', goal: ' G ', repoPath: '/typed', branch: 'typed' };
        expect(toDraftBody({ ...base, workspaceMode: 'current_session' })).toBeNull();
        const body = toDraftBody({ ...base, workspaceMode: 'current_session', hub: { sessionId: 'hub', engine: 'claude', machineId: 'm1', model: 'default', path: '/repo/hub' } });
        expect(body).toMatchObject({ title: 'T', goal: 'G', workspaceMode: 'current_session', sessionId: 'hub', engine: 'claude', machineId: 'm1', repoPath: '/repo/hub', worktreePath: '/repo/hub' });
        // The typed repo and branch belong to the worktree mode, and a default model is not pinned.
        expect(body).not.toHaveProperty('branch');
        expect(body).not.toHaveProperty('model');
        expect(toDraftBody({ ...base, workspaceMode: 'current_session', hub: { sessionId: 'hub', engine: 'codex', path: 'x'.repeat(600) } })).not.toHaveProperty('repoPath');
        const isolated = toDraftBody(base)!;
        expect(isolated).toMatchObject({ engine: 'codex', repoPath: '/typed', branch: 'typed' });
        expect(isolated).not.toHaveProperty('workspaceMode');
        expect(isolated).not.toHaveProperty('sessionId');
    });

    it('explains a worker session refusal', () => {
        expect(missionErrorKey({ code: 'worker_session_not_supported' })).toBe('lmc.missions.errorWorkerSession');
    });
});
