import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as React from 'react';
// @ts-expect-error react-test-renderer has no bundled types in this workspace
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutopilotMission, PendingApproval } from 'lmc-wire';

const env = vi.hoisted(() => ({ os: 'web', token: 'token-1', confirm: true, request: vi.fn() }));
vi.mock('react-native', () => ({
    ActivityIndicator: 'ActivityIndicator', ScrollView: 'ScrollView', Text: 'Text', TextInput: 'TextInput', View: 'View',
    Platform: { get OS() { return env.os; } },
    useWindowDimensions: () => ({ width: 360, height: 700 }),
}));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: { button: { secondary: {} } } } }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Icon' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/modal', () => ({ Modal: { confirm: async () => env.confirm } }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => ({ token: env.token }) } }));
vi.mock('@/sync/apiAccounts', () => ({ accountRequest: (path: string, options?: RequestInit) => env.request(path, options) }));
vi.mock('@/text', () => ({ t: (key: string, params?: object) => (params ? `${key} ${Object.values(params).join(' ')}` : key) }));

import { AgentGoalBar } from '@/components/AgentGoalBar';
import { applyMission, refreshMissions, refreshSessionMission, useRefreshMissionAfterTurn, useSessionMission } from '@/sync/missionsStore';
import { ComposerAutopilotButton } from './ComposerAutopilotButton';
import { InChatAutopilotStrip, InChatMissionPrompts, MissionInlineControls, launchInChatMission, useInChatAutopilot } from './InChatAutopilotBar';
import { missionErrorKey, missionTitleFromGoal, parseAutopilotCommand, selectSessionMission, toInChatDraftBody } from './missionsViewModel';

const h = React.createElement as any;
const BASE = '/v1/lmc/missions';
const SESSION = { sessionId: 'session-1', flavor: 'claude', machineId: 'machine-1', path: '/work/demo', model: 'some-model' };
const approval = (patch: Partial<PendingApproval> = {}): PendingApproval => ({
    approvalId: 'appr_0001', missionId: 'mis_0001', toolName: 'Bash', gateTier: 'red', reason: 'push to remote', actionDigest: 'a'.repeat(64),
    displaySummary: 'git push origin feature', displayArgs: {}, executionMode: 'tool_grant', grantState: 'pending', createdAt: 1, expiresAt: Date.now() + 60_000, ...patch,
});
const mission = (patch: Partial<AutopilotMission> = {}): AutopilotMission => ({
    id: 'mis_0001', accountId: 'acc', title: 'Ship the fix', goal: 'Make tests pass', status: 'running', autonomyLevel: 'balanced',
    isolationTier: 'tier_b_process_env', engine: 'codex', workspaceMode: 'current_session', sessionId: 'session-1', lease: null, lastLeaseEpoch: 0, pendingApproval: null,
    budget: { maxTurns: 30, maxTotalTokens: 2_000_000, maxActiveWallMinutes: 120, usedTurns: 3, usedTotalTokens: 1000, usedActiveWallMs: 0 },
    pacing: {} as AutopilotMission['pacing'], schedule: { kind: 'none', webhookEnabled: false }, journal: [], handoffSnapshots: [], modifiedTestFiles: [],
    requireCrossModelReview: false, createdByChannel: 'session', createdAt: 1, updatedAt: 1, ...patch,
});

/** Answers by path; an Error is thrown as the server's refusal. */
let answers: Record<string, unknown> = {};
const refuse = (code: string) => Object.assign(new Error(code), { code });
const calls = () => env.request.mock.calls.map(([path, options]: any) => [path.replace(BASE, ''), options?.body ? JSON.parse(options.body) : undefined]);
const settle = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });

let tree: any;
const render = (element: any) => act(() => { if (tree) tree.update(element); else tree = create(element); });
const has = (testID: string) => tree.root.findAll((node: any) => typeof node.type === 'string' && node.props.testID === testID).length > 0;
const get = (testID: string) => tree.root.find((node: any) => typeof node.type === 'string' && node.props.testID === testID);
const press = async (testID: string) => {
    if (get(testID).props.disabled) throw new Error(`${testID} is disabled`);
    act(() => { get(testID).props.onPress(); });
    await settle();
};
const texts = () => tree.root.findAllByType('Text').flatMap((node: any) => node.children).filter((child: any) => typeof child === 'string').join('\n');

let account = 0;
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    env.os = 'web';
    env.confirm = true;
    // A new account empties the shared store.
    env.token = `token-${++account}`;
    answers = {};
    env.request.mockImplementation(async (path: string) => {
        const answer = answers[path.replace(BASE, '')] ?? null;
        if (answer instanceof Error) throw answer;
        return { ok: true, mission: answer, missions: answer };
    });
});
afterEach(() => {
    act(() => tree?.unmount());
    tree = undefined;
    vi.useRealTimers();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
});

describe('which mission a chat shows', () => {
    it('includes a proposal, puts live work first and ignores finished missions', () => {
        const draft = mission({ id: 'mis_draft', status: 'draft', updatedAt: 99 });
        expect(selectSessionMission([draft], 'session-1')?.id).toBe('mis_draft');
        for (const status of ['running', 'paused', 'blocked', 'waiting_quota', 'waiting_schedule', 'awaiting_approval'] as const) {
            expect(selectSessionMission([draft, mission({ status })], 'session-1')?.status).toBe(status);
        }
        expect(selectSessionMission([mission({ status: 'completed' }), mission({ status: 'cancelled' })], 'session-1')).toBeNull();
        expect(selectSessionMission([draft], 'session-2')).toBeNull();
    });
});

describe('starting from a chat', () => {
    it('reads only the exact command', () => {
        expect(parseAutopilotCommand(' /autopilot ')).toEqual({ goal: '' });
        expect(parseAutopilotCommand('/autopilot  fix it\nthen test ')).toEqual({ goal: 'fix it\nthen test' });
        for (const text of ['/autopilots go', 'please /autopilot', 'autopilot go', '/auto']) expect(parseAutopilotCommand(text), text).toBeNull();
    });

    it('builds a draft bound to this chat', () => {
        expect(toInChatDraftBody({ goal: ' Fix the build \nand test ' }, SESSION)).toEqual({
            title: 'Fix the build', goal: 'Fix the build \nand test', workspaceMode: 'current_session', sessionId: 'session-1', machineId: 'machine-1', engine: 'claude',
            model: 'some-model', repoPath: '/work/demo', worktreePath: '/work/demo', autonomyLevel: 'balanced', budget: { maxTurns: 30, maxActiveWallMinutes: 120 },
        });
        expect(toInChatDraftBody({ goal: 'x', autonomyLevel: 'conservative', budget: 'overnight' }, { sessionId: 's', flavor: 'other', model: 'default' })).toEqual({
            title: 'x', goal: 'x', workspaceMode: 'current_session', sessionId: 's', engine: 'codex', autonomyLevel: 'conservative', budget: { maxTurns: 60, maxActiveWallMinutes: 360 },
        });
        expect(toInChatDraftBody({ goal: '  ' }, SESSION)).toBeNull();
        expect(toInChatDraftBody({ goal: 'x'.repeat(4001) }, SESSION)).toBeNull();
        expect(Array.from(missionTitleFromGoal('😀'.repeat(200)))).toHaveLength(80);
    });

    it('creates, then starts', async () => {
        answers = { '': mission({ status: 'draft' }), '/mis_0001/start': mission() };
        expect(await launchInChatMission({ goal: 'Go' }, SESSION)).toEqual({ ok: true });
        expect(calls().map(([path]) => path)).toEqual(['', '/mis_0001/start']);
        expect(calls()[0][1]).toMatchObject({ workspaceMode: 'current_session', sessionId: 'session-1', createdByChannel: 'web' });
    });

    it('never calls the server from a native build', async () => {
        env.os = 'ios';
        expect(await launchInChatMission({ goal: 'Go' }, SESSION)).toMatchObject({ ok: false, errorKey: 'lmc.missions.errorWebOnly' });
        expect(env.request).not.toHaveBeenCalled();
    });

    it('sends what was chosen in the strip', async () => {
        const onStart = vi.fn();
        render(h(InChatAutopilotStrip, { initialGoal: '', busy: false, errorKey: null, onStart, onClose: vi.fn() }));
        expect(get('inchat-autopilot-start').props.disabled).toBe(true);
        act(() => { get('inchat-autopilot-goal').props.onChangeText('Do it'); });
        await press('inchat-autopilot-start');
        await press('inchat-autonomy-conservative');
        await press('inchat-budget-short');
        act(() => { get('inchat-autopilot-goal').props.onSubmitEditing(); });
        expect(onStart.mock.calls).toEqual([
            [{ goal: 'Do it', autonomyLevel: 'balanced', budget: 'standard' }],
            [{ goal: 'Do it', autonomyLevel: 'conservative', budget: 'short' }],
        ]);
    });
});

describe('launch state in the chat', () => {
    let state!: ReturnType<typeof useInChatAutopilot>;
    let bound: AutopilotMission | null = null;
    const Probe = ({ session = SESSION }: any) => {
        state = useInChatAutopilot(session);
        bound = useSessionMission(session.sessionId, true);
        return null;
    };
    const launch = async () => { await act(async () => { await state.launch({ goal: 'Go' }); }); await settle(); };

    it('closes the strip and shows the running mission', async () => {
        answers = { '': mission({ status: 'draft' }), '/mis_0001/start': mission() };
        render(h(Probe));
        await settle();
        act(() => state.open('Go'));
        await launch();
        expect(state).toMatchObject({ draft: null, busy: false, errorKey: null });
        expect(bound?.status).toBe('running');
    });

    it('keeps the goal in the strip when nothing was created', async () => {
        answers = { '': refuse('session_already_has_mission') };
        render(h(Probe));
        await settle();
        await launch();
        expect(state.draft?.goal).toBe('Go');
        expect(state.errorKey).toBe('lmc.missions.errorSessionBusy');
        expect(missionErrorKey({ code: 'session_already_has_mission' })).toBe('lmc.missions.errorSessionBusy');
    });

    it('keeps a draft that could not start in the chat, and says why', async () => {
        answers = { '': mission({ status: 'draft' }), '/mis_0001/start': refuse('mission_concurrency_limit') };
        render(h(Probe));
        await settle();
        act(() => state.open('Go'));
        await launch();
        expect(bound?.status).toBe('draft');
        expect(state).toMatchObject({ draft: null, errorKey: 'lmc.missions.errorConcurrency' });
    });

    it('starts fresh in another chat, even while a launch is still under way', async () => {
        let finish!: () => void;
        env.request.mockImplementation((path: string) => (path === BASE ? new Promise((_done, fail) => { finish = () => fail(refuse('x')); }) : Promise.resolve({ mission: null })));
        render(h(Probe));
        act(() => { void state.launch({ goal: 'Go' }); });
        expect(state.busy).toBe(true);
        render(h(Probe, { session: { ...SESSION, sessionId: 'session-2' } }));
        finish();
        await settle();
        expect(state).toMatchObject({ draft: null, busy: false, errorKey: null });
    });
});

describe('keeping a chat up to date', () => {
    const Chat = ({ sessionId = 'session-1', running = false }: any) => {
        useRefreshMissionAfterTurn(sessionId, running);
        return h('View', { testID: useSessionMission(sessionId, true)?.status ?? 'none' });
    };
    const asked = () => env.request.mock.calls.length;

    it('asks once in an ordinary chat and polls only while a mission is bound', async () => {
        vi.useFakeTimers();
        render(h(Chat));
        await settle();
        expect(calls()).toEqual([['/by-session/session-1', undefined]]);
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(asked()).toBe(1);

        answers = { '/by-session/session-1': mission({ status: 'draft' }) };
        render(h(Chat, { running: true }));
        expect(asked()).toBe(1);
        render(h(Chat, { running: false }));
        await settle();
        expect(asked()).toBe(2);
        expect(has('draft')).toBe(true);
        await act(async () => { await vi.advanceTimersByTimeAsync(12_100); });
        expect(asked()).toBe(4);

        // Dismissed elsewhere: it leaves the chat and polling stops.
        answers = {};
        await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
        expect(has('none')).toBe(true);
        const before = asked();
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(asked()).toBe(before);
    });

    it('does not take a switch between chats for the end of a turn', async () => {
        render(h(Chat, { running: true }));
        await settle();
        const before = calls().length;
        render(h(Chat, { sessionId: 'session-2', running: false }));
        await settle();
        expect(calls().slice(before)).toEqual([['/by-session/session-2', undefined]]);
    });

    it('does not let an older answer drop or undo what was just done', async () => {
        render(h(Chat));
        await settle();
        let answerSession!: (value: unknown) => void;
        let answerList!: (value: unknown) => void;
        env.request.mockImplementation((path: string) => new Promise((done) => { if (path === BASE) answerList = done; else answerSession = done; }));
        const pending = [refreshSessionMission('session-1'), refreshMissions()];
        act(() => applyMission(mission({ updatedAt: 5 })));
        await act(async () => { answerSession({ mission: null }); answerList({ missions: [] }); await Promise.all(pending); });
        expect(has('running')).toBe(true);
        const late = refreshSessionMission('session-1');
        act(() => applyMission(mission({ status: 'cancelled', updatedAt: 9 })));
        await act(async () => { answerSession({ mission: mission({ updatedAt: 5 }) }); await late; });
        expect(has('none')).toBe(true);
    });
});

describe('the proposal card', () => {
    it('starts or dismisses the draft', async () => {
        answers = { '/mis_0001/start': mission(), '/mis_0001/cancel': mission({ status: 'cancelled' }) };
        render(h(InChatMissionPrompts, { mission: mission({ status: 'draft', goal: 'line\n'.repeat(9) }) }));
        expect(has('inchat-mission-proposal')).toBe(true);
        // The proposal names the engine that would run it.
        expect(has('mission-proposal-engine')).toBe(true);
        expect(texts()).toContain('lmc.missions.budgetSummary 30 lmc.missions.durationHours 2');
        await press('inchat-proposal-expand');
        await press('inchat-proposal-start');
        await press('inchat-proposal-dismiss');
        expect(calls().map(([path]) => path)).toEqual(['/mis_0001/start', '/mis_0001/cancel']);
    });

    it('is read-only in a native build', () => {
        env.os = 'ios';
        render(h(InChatMissionPrompts, { mission: mission({ status: 'draft' }) }));
        expect(has('inchat-proposal-start')).toBe(false);
        expect(texts()).toContain('lmc.missions.webOnlyNotice');
    });
});

describe('the live bar', () => {
    const show = (patch: Partial<AutopilotMission>) => {
        const current = mission(patch);
        render(h(AgentGoalBar, { mission: current, onOpenMission: vi.fn(), approvalInline: true, missionControls: h(MissionInlineControls, { key: current.status, mission: current, onOpenDetails: vi.fn() }) }));
        return ['pause', 'resume', 'stop', 'details'].filter((name) => has(`inchat-mission-${name}`));
    };

    it('offers what each state allows', () => {
        for (const status of ['running', 'waiting_quota', 'waiting_schedule'] as const) expect(show({ status }), status).toEqual(['pause', 'stop', 'details']);
        for (const status of ['paused', 'blocked'] as const) expect(show({ status }), status).toEqual(['resume', 'stop', 'details']);
        expect(show({ status: 'paused', pauseReason: 'unknown_remote_outcome' })).toEqual(['stop', 'details']);
        expect(show({ status: 'awaiting_approval', pendingApproval: approval() })).toEqual(['stop', 'details']);
        expect(has('goal-bar-approval')).toBe(false);
        env.os = 'ios';
        expect(show({ status: 'running' })).toEqual(['details']);
    });

    it('pauses, resumes, and stops only after a confirmation', async () => {
        answers = { '/mis_0001/pause': mission(), '/mis_0001/resume': mission(), '/mis_0001/cancel': mission() };
        show({ status: 'running' });
        await press('inchat-mission-pause');
        env.confirm = false;
        await press('inchat-mission-stop');
        env.confirm = true;
        await press('inchat-mission-stop');
        show({ status: 'paused', pauseReason: 'user_paused' });
        await press('inchat-mission-resume');
        expect(calls()).toEqual([['/mis_0001/pause', { reason: 'user_paused' }], ['/mis_0001/cancel', {}], ['/mis_0001/resume', {}]]);
    });

    it('says why it waits and why an action failed', async () => {
        answers = { '/mis_0001/pause': refuse('mission_terminal') };
        show({ status: 'waiting_schedule', pauseReason: 'natural_cooldown', schedule: { kind: 'none', webhookEnabled: false, nextRunAt: Date.now() + 60_000 } });
        expect(texts()).toMatch(/reasonCooldown · lmc\.missions\.nextRun/);
        await press('inchat-mission-pause');
        expect(has('inchat-mission-error')).toBe(true);
        expect(texts()).toContain('lmc.missions.errorTerminal');
    });
});

describe('decisions that need a person', () => {
    it('approves and rejects in the chat, with the typed note', async () => {
        const waiting = mission({ status: 'awaiting_approval', pendingApproval: approval() });
        answers = { '/mis_0001/approve': waiting, '/mis_0001/reject': waiting };
        render(h(InChatMissionPrompts, { mission: waiting }));
        expect(has('mission-redgate-mis_0001')).toBe(true);
        act(() => { get('mission-approval-note').props.onChangeText('checked'); });
        await press('mission-approve');
        await press('mission-reject');
        expect(calls()).toEqual([
            ['/mis_0001/approve', { approvalId: 'appr_0001', note: 'checked' }],
            ['/mis_0001/reject', { approvalId: 'appr_0001', note: 'checked' }],
        ]);
    });

    it('resumes after an unknown outcome only once it is acknowledged', async () => {
        answers = { '/mis_0001/resume': mission() };
        render(h(InChatMissionPrompts, { mission: mission({ status: 'paused', pauseReason: 'unknown_remote_outcome' }) }));
        expect(get('inchat-unknown-resume').props.disabled).toBe(true);
        act(() => { get('inchat-unknown-resume').props.onPress(); });
        await settle();
        expect(env.request).not.toHaveBeenCalled();
        await press('inchat-unknown-ack');
        await press('inchat-unknown-resume');
        expect(calls()).toEqual([['/mis_0001/resume', { acknowledgeUnknownOutcome: true }]]);
    });

    it('offers no decision in a native build, and nothing at all while the mission runs', () => {
        env.os = 'android';
        render(h(InChatMissionPrompts, { mission: mission({ status: 'awaiting_approval', pendingApproval: approval() }) }));
        expect([has('inchat-redgate'), has('mission-approve')]).toEqual([true, false]);
        render(h(InChatMissionPrompts, { mission: mission({ status: 'paused', pauseReason: 'unknown_remote_outcome' }) }));
        expect([has('inchat-unknown-outcome'), has('inchat-unknown-resume')]).toEqual([true, false]);
        render(h(InChatMissionPrompts, { mission: mission() }));
        expect(tree.toJSON()).toBeNull();
    });

    it('keeps voice out of the in-chat approval', () => {
        const source = readFileSync(resolve(__dirname, 'InChatAutopilotBar.tsx'), 'utf8');
        expect(source).not.toMatch(/^import[^;]*(?:Voice|voice|Dictation)[^;]*;/m);
    });
});

describe('wiring', () => {
    const read = (path: string) => readFileSync(resolve(__dirname, path), 'utf8');

    it('matches the server route, and shows the mission in every session', () => {
        expect(read('../../../../lmc-server/sources/lmc/missions/routes.ts')).toContain("scope.get('/v1/lmc/missions/by-session/:sessionId'");
        const view = read('../../-session/SessionView.tsx');
        expect(view).toContain('useSessionMission(sessionId, true)');
        expect(view).toContain("const canUseAutopilot = Platform.OS === 'web'");
        expect(view).toContain('onToggleAutopilot={canUseAutopilot ? toggleAutopilot : undefined}');
        // Both composer rows offer the button, and only when the chat passes a handler.
        expect(read('../AgentInput.tsx').match(/\{props\.onToggleAutopilot && \(\s*<ComposerAutopilotButton/g)).toHaveLength(2);
        expect(read('MissionsDashboard.tsx')).toContain('testID="mission-open-session"');
    });

    it('marks the composer button', () => {
        const button = (props: object) => render(h(ComposerAutopilotButton, { onPress: vi.fn(), style: {}, ...props }));
        button({});
        expect(has('composer-autopilot-pending')).toBe(false);
        button({ active: true, pendingApproval: true });
        expect(has('composer-autopilot-pending')).toBe(true);
        expect(get('composer-autopilot-button').props.accessibilityLabel).toContain('statusAwaitingApproval');
    });
});
