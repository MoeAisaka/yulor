import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { store, sessionAbort } = vi.hoisted(() => ({
    store: { session: null as any, sessions: {} as Record<string, any>, messages: [] as any[], communications: [] as any[], workers: [] as any[], presence: {} as Record<string, { receivedAt: number }>, messageReads: 0 },
    sessionAbort: vi.fn(async () => {}),
}));

vi.mock('react-native', () => ({ View: 'View', Platform: { OS: 'web' } }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: { dark: false, colors: { text: '#111', textSecondary: '#666', textLink: '#0060F0', textDestructive: '#c00' } } }),
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'zh-Hans', t: (key: string) => key }));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => 'https://center.test' }));
vi.mock('@/sync/ops', () => ({ sessionAbort }));
vi.mock('@/sync/rig', () => ({ rigCanAbort: () => true }));
vi.mock('@/sync/storage', () => ({
    storage: { getState: () => ({ sessionPresence: store.presence, sessions: store.sessions }) },
    useSession: () => store.session,
    useSessionMessages: () => { store.messageReads += 1; return { messages: store.messages }; },
    useSessionPendingCommunications: () => store.communications,
}));
vi.mock('@/hooks/useHubWorkerActivity', () => ({ useWorkingHubWorkers: () => store.workers }));
vi.mock('./PlatformNoticePill', () => ({
    formatPillClock: (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`,
}));
vi.mock('./SessionStatusRing', () => ({ SessionStatusRing: 'SessionStatusRing' }));
vi.mock('./Toast', () => ({ showToast: vi.fn() }));

import { __resetPlatformStatusForTest, usePlatformStatus } from '@/sync/platformNotice';
import { visibleTranscriptMessages } from '@/sync/queuedMessageVisibility';
import { resolveTurnLiveness } from '@/sync/turnLiveness';
import { V21036_COPY } from '@/utils/lmc/v21036Copy';
import { TurnLivenessRow, turnLivenessText } from './TurnLivenessRow';

const NOW = 1_800_000_000_000;
const MIN = 60_000;
let nextId = 0;
const tool = (name: string, at: number, state = 'running') => ({ kind: 'tool-call', id: `t${++nextId}`, localId: null, createdAt: at, children: [], tool: { name, state, startedAt: at, createdAt: at, completedAt: null, input: {}, description: null } }) as any;
const says = (at: number, text = '正在等待测试完成') => ({ kind: 'agent-text', id: `a${++nextId}`, localId: null, createdAt: at, text }) as any;
const prompt = (at: number) => ({ kind: 'user-text', id: `u${++nextId}`, localId: null, createdAt: at, text: 'go' }) as any;
const event = (at: number, message: string) => ({ kind: 'agent-event', id: `e${++nextId}`, createdAt: at, event: { type: 'message', message } }) as any;
const quietFor = (minutes: number, status: 'alive' | 'none' | 'unknown', extra: object = {}) => ({
    since: NOW - minutes * MIN, observedAt: NOW, thresholdMs: 5 * MIN, systemPrompt: { status: 'none', checkedAt: NOW },
    toolProcesses: { status, checkedAt: NOW, ...(status === 'alive' ? { liveCount: 2 } : {}) }, ...extra,
}) as any;
const running = (startedAt: number, startSeq: number | null = null) => ({ seq: 9, thinking: true, timing: { startedAt, endedAt: null, startSeq, approximate: false, status: 'running' as const } });
const liveness = (patch: Partial<Parameters<typeof resolveTurnLiveness>[0]> = {}) => resolveTurnLiveness({
    session: { thinking: true, active: true }, messages: [], workers: [], waitingForUser: false, connected: true, now: NOW, ...patch,
});
const say = (patch: Parameters<typeof liveness>[0]) => turnLivenessText(liveness(patch)!, V21036_COPY['zh-Hans'].liveness);

describe('resolveTurnLiveness', () => {
    it('is gone the moment the turn stops thinking', () => {
        expect(liveness({ session: { thinking: false, active: true }, messages: [tool('Bash', NOW)], noProgress: quietFor(9, 'none') })).toBeNull();
    });

    it('keeps naming a command the engine has talked over', () => {
        const messages = [says(NOW - 5 * MIN), tool('Bash', NOW - 7 * MIN), prompt(NOW - 8 * MIN)];
        expect(liveness({ messages, noProgress: quietFor(6, 'none') })).toMatchObject({ stage: 'tool', detail: 'Bash', since: NOW - 7 * MIN, canStop: false, animate: true });
        expect(say({ messages, noProgress: quietFor(6, 'none') })).toBe('正在运行 Bash');
    });

    it('counts parallel tools from the first one started', () => {
        const messages = [tool('Read', NOW - 1_000), tool('Bash', NOW - 3 * MIN), tool('Grep', NOW - 2 * MIN), tool('Read', NOW - 9_000, 'completed'), prompt(NOW - 4 * MIN)];
        expect(liveness({ messages })).toMatchObject({ stage: 'tools', count: 3, since: NOW - 3 * MIN });
        expect(say({ messages })).toBe('正在运行 3 个工具');
    });

    it('ignores a call an earlier turn left running', () => {
        expect(liveness({ messages: [prompt(NOW - MIN), tool('Bash', NOW - 60 * MIN)] })).toMatchObject({ stage: 'thinking' });
        const withStart = { thinking: true, active: true, turnLifecycle: running(NOW - MIN) };
        expect(liveness({ session: withStart, messages: [tool('Bash', NOW - 60 * MIN)] })).toMatchObject({ stage: 'thinking', since: NOW - MIN });
        // A message sent into the running turn does not end it.
        const steered = { thinking: true, active: true, turnLifecycle: running(NOW - 10 * MIN) };
        expect(liveness({ session: steered, messages: [prompt(NOW - MIN), tool('Bash', NOW - 5 * MIN)] })).toMatchObject({ stage: 'tool', detail: 'Bash' });
    });

    it('follows an autonomous turn, which has no prompt of its own', () => {
        const ended = { seq: 5, thinking: false, timing: { startedAt: NOW - 30 * MIN, endedAt: NOW - 10 * MIN, startSeq: null, approximate: false, status: 'completed' as const } };
        const messages = [tool('Bash', NOW - 2 * MIN), tool('Read', NOW - 20 * MIN)];
        expect(liveness({ session: { thinking: true, active: true, turnLifecycle: ended }, messages })).toMatchObject({ stage: 'tool', detail: 'Bash' });
        expect(liveness({ session: { thinking: true, active: true, turnLifecycle: running(NOW - 3 * MIN) }, messages })).toMatchObject({ stage: 'tool', detail: 'Bash' });
    });

    it('never calls a turn quiet while workers or helper processes are busy', () => {
        const workers = [{ startedAt: NOW - 4 * MIN }, { startedAt: NOW - 6 * MIN }];
        const waiting = [tool('mcp__happy__await_report', NOW - 6 * MIN)];
        expect(liveness({ workers, messages: waiting, noProgress: quietFor(6, 'none') })).toMatchObject({ stage: 'workers', count: 2, since: NOW - 6 * MIN, canStop: false });
        expect(liveness({ messages: waiting })).toMatchObject({ stage: 'waiting-result', detail: 'await_report' });
        expect(liveness({ noProgress: quietFor(6, 'alive') })).toMatchObject({ stage: 'helpers', count: 2, canStop: false });
    });

    it('says only that nothing new has come, and offers to stop, after a long silence', () => {
        for (const status of ['none', 'unknown'] as const) {
            expect(liveness({ noProgress: quietFor(6, status) })).toMatchObject({ stage: 'quiet', since: NOW - 6 * MIN, canStop: true });
        }
        for (const copy of Object.values(V21036_COPY)) {
            expect(Object.values(copy.liveness).map((value) => typeof value === 'function' ? (value as (arg: never) => string)(1 as never) : value).join(' ')).not.toMatch(/stuck|卡住|挂起/i);
        }
    });

    it('shows an upstream retry and drops it on recovery', () => {
        const noProgress = quietFor(6, 'none', { upstreamRetrySummary: '503 overloaded' });
        expect(say({ noProgress })).toBe('服务繁忙，正在重试 · 503 overloaded');
        expect(liveness({ noProgress })).toMatchObject({ stage: 'retrying', canStop: false });
        expect(liveness({ messages: [says(NOW - 1_000)] })).toMatchObject({ stage: 'thinking', since: NOW - 1_000 });
    });

    it('stops moving without evidence, except where silence is expected', () => {
        expect(liveness({ lastHeartbeatAt: NOW - 10_000 })).toMatchObject({ animate: true });
        expect(liveness({ lastHeartbeatAt: NOW - 40_000 })).toMatchObject({ stage: 'thinking', animate: false });
        // Heartbeats of a shared session reach its viewers only when its state changes.
        expect(liveness({ session: { thinking: true, active: true, shared: true }, lastHeartbeatAt: NOW - 10 * MIN })).toMatchObject({ stage: 'thinking', animate: true });
        expect(liveness({ connected: false, messages: [tool('Bash', NOW)] })).toMatchObject({ stage: 'disconnected', animate: false });
    });

    it('puts waiting for the reader ahead of the tool that asked', () => {
        expect(liveness({ waitingForUser: true, messages: [tool('AskUserQuestion', NOW - MIN)] })).toMatchObject({ stage: 'waiting-you' });
        expect(liveness({ messages: [tool('mcp__computer-use__request_access', NOW - MIN)] })).toMatchObject({ stage: 'waiting-you' });
    });
});

describe('legacy Antigravity stall prose', () => {
    it('is left out of the transcript, and only that', () => {
        const stall = event(NOW, '当前回合已连续 6 分钟无新输出（可能有后台命令、网络波动或远程 SSH 挂起）；如确认卡住，可点击红色停止按钮。');
        const queued = event(NOW - 1, '当前回合已连续约 7 分钟无新输出（上游接口近期异常重试中：503），新消息已排队。');
        const other = event(NOW - 2, '模型已切换');
        const quoted = says(NOW - 3, '当前回合已连续 6 分钟无新输出');
        const messages = [stall, queued, other, quoted];
        expect(visibleTranscriptMessages(messages)).toEqual([other, quoted]);
        expect(messages).toHaveLength(4);
    });
});

describe('TurnLivenessRow', () => {
    const render = () => { let tree: any; act(() => { tree = create(React.createElement(TurnLivenessRow, { sessionId: 's1' })); }); return tree; };
    const find = (tree: any, testID: string) => tree.root.findAllByProps({ testID });

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        __resetPlatformStatusForTest();
        sessionAbort.mockClear();
        Object.assign(store, { session: { id: 's1', thinking: true, active: true, agentState: null, metadata: {} }, sessions: {}, messages: [], communications: [], workers: [], presence: {}, messageReads: 0 });
    });
    afterEach(() => { vi.useRealTimers(); });

    it('is one fixed-height row that ticks without rendering itself', () => {
        store.messages = [says(NOW - 7_000)];
        const tree = render();
        expect(find(tree, 'turn-liveness-row')).toHaveLength(1);
        expect(find(tree, 'turn-liveness-text')[0].props.children).toBe('正在思考');
        // Short waits show no digits.
        expect(find(tree, 'turn-liveness-elapsed')).toHaveLength(0);
        const reads = store.messageReads;
        act(() => { vi.advanceTimersByTime(3_000); });
        expect(find(tree, 'turn-liveness-elapsed')[0].props.children).toBe('0:10');
        expect(store.messageReads).toBe(reads);
        act(() => tree.unmount());
    });

    it('leaves running tools to the timeline row that already shows them', () => {
        for (const messages of [
            [tool('Bash', NOW - 30_000)],
            [tool('Read', NOW - 20_000), tool('Bash', NOW - 30_000)],
            [tool('mcp__happy__await_report', NOW - 6 * MIN)],
        ]) {
            store.messages = messages;
            const tree = render();
            expect(tree.toJSON()).toBeNull();
            act(() => tree.unmount());
        }
        // Still the place that names busy workers, and the reader's own turn.
        store.workers = [{ startedAt: NOW - 4 * MIN }];
        let tree = render();
        expect(find(tree, 'turn-liveness-row')).toHaveLength(1);
        act(() => tree.unmount());
        store.workers = [];
        store.messages = [tool('AskUserQuestion', NOW - MIN)];
        store.communications = [{}];
        tree = render();
        expect(find(tree, 'turn-liveness-row')).toHaveLength(1);
        act(() => tree.unmount());
    });

    it('disappears with the turn', () => {
        store.session = { ...store.session, thinking: false };
        expect(render().toJSON()).toBeNull();
    });

    it('says the connection is lost instead of spinning on', () => {
        usePlatformStatus.setState({ outageSince: NOW - 3_000 });
        const tree = render();
        expect(find(tree, 'turn-liveness-text')[0].props.children).toBe('连接中断，正在重连');
        expect(tree.root.findByType('SessionStatusRing').props.tone).toBe('offline');
        act(() => tree.unmount());
    });

    it('asks once before stopping, and forgets the question after three seconds', () => {
        store.session = { ...store.session, agentState: { engineDiagnostics: { noProgress: quietFor(6, 'none') } } };
        const tree = render();
        const stop = () => find(tree, 'turn-liveness-stop')[0].props;
        act(() => stop().onPress());
        expect(stop().accessibilityLabel).toBe('确认停止');
        act(() => { vi.advanceTimersByTime(3_000); });
        expect(stop().accessibilityLabel).toBe('停止');
        expect(sessionAbort).not.toHaveBeenCalled();
        act(() => stop().onPress());
        act(() => stop().onPress());
        expect(sessionAbort).toHaveBeenCalledExactlyOnceWith('s1');
        act(() => tree.unmount());
    });

    it('offers no stop to a viewer who may not', () => {
        store.session = { ...store.session, shared: true, accessActions: ['view'], agentState: { engineDiagnostics: { noProgress: quietFor(6, 'none') } } };
        const tree = render();
        expect(find(tree, 'turn-liveness-text')[0].props.children).toBe('暂无新进展');
        expect(find(tree, 'turn-liveness-stop')).toHaveLength(0);
        act(() => tree.unmount());
    });

    it('cascades stop to active bound workers when confirmed on a Hub session', () => {
        store.session = {
            ...store.session,
            metadata: { orchestration: { role: 'hub', workers: [{ sessionId: 'w1' }, { sessionId: 'w-unshared' }] } },
            agentState: { engineDiagnostics: { noProgress: quietFor(6, 'none') } },
        };
        store.sessions = { s1: store.session, w1: { id: 'w1', active: true, thinking: true } };
        const tree = render();
        const stop = () => find(tree, 'turn-liveness-stop')[0].props;
        act(() => stop().onPress());
        act(() => stop().onPress());
        expect(sessionAbort).toHaveBeenCalledTimes(2);
        expect(sessionAbort).toHaveBeenNthCalledWith(1, 's1');
        expect(sessionAbort).toHaveBeenNthCalledWith(2, 'w1');
        act(() => tree.unmount());
    });
});
