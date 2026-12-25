import { describe, expect, it } from 'vitest';
import type { AutopilotMission } from 'lmc-wire';
import type { StageWorker } from '@/components/lmc/HubWorkersStageTab';
import type { ScheduledRoutine } from '@/sync/settings';
import type { Session } from '@/sync/storageTypes';
import {
    buildHubOrchestration, hubPodPopoverBox, isolatedRunPrompt, isRoutineRunPending, patchRoutine, planRoutineRun, routineExecutionMode, routineModeLabel,
    routineScheduleLabel, switchModePatch, toggleRoutinePatch, usesFloatingHubPod, type HubOrchestrationInput,
} from './hubOrchestrationNodes';

const now = new Date(2026, 5, 10, 8, 0).getTime();
const session = (over: Record<string, unknown> = {}, metadata: Record<string, unknown> = {}) => ({ id: 'hub', active: true, presence: 'online', metadata, ...over }) as unknown as Session;
const worker = (sessionId: string, state: StageWorker['state'], updatedAt = 0): StageWorker => ({ sessionId, title: sessionId, duty: null, engine: 'claude', modelLabel: '', state, tone: 'idle', durationMs: null, updatedAt });
const mission = (over: Record<string, unknown> = {}) => ({
    id: 'm', sessionId: 'hub', title: 'M', goal: 'Reach  the\ngoal', status: 'running', pendingApproval: null,
    budget: { usedTurns: 12, maxTurns: 30, usedTotalTokens: 1, maxTotalTokens: 2 }, ...over,
}) as unknown as AutopilotMission;
const redGate = { status: 'awaiting_approval', pendingApproval: { approvalId: 'a', grantState: 'pending', displaySummary: 'git push' } };
const routine = (id: string, over: Partial<ScheduledRoutine> = {}): ScheduledRoutine => ({ id, title: `R ${id}`, sessionId: 'hub', prompt: 'check it', scheduleKind: 'daily', timeOfDay: '09:00', enabled: true, ...over });
const build = (over: Partial<HubOrchestrationInput> = {}) => buildHubOrchestration({ sessionId: 'hub', session: session(), workers: [], mission: null, routines: [], zh: true, ...over });

describe('buildHubOrchestration', () => {
    it('takes no space in a chat with nothing bound to it', () => {
        expect(build().visible).toBe(false);
        expect(build({ routines: undefined }).visible).toBe(false);
        expect(build({ routines: [routine('x', { sessionId: 'other' })] })).toMatchObject({ visible: false, groups: [] });
    });

    it('shows for any one group, but never embedded, in a worker, without a session or in a locked chat', () => {
        const workers = [worker('w', 'idle')];
        expect(build({ workers }).visible).toBe(true);
        expect(build({ mission: mission() }).visible).toBe(true);
        expect(build({ routines: [routine('r')] }).visible).toBe(true);
        expect(build({ workers, embedded: true }).visible).toBe(false);
        expect(build({ workers, session: null }).visible).toBe(false);
        expect(build({ workers, session: session({}, { orchestration: { role: 'worker' } }) }).visible).toBe(false);
        expect(build({ workers, lockedSessionIds: ['hub'] }).visible).toBe(false);
        expect(build({ workers, lockedSessionIds: ['hub'], lockedUnlocked: true }).visible).toBe(true);
    });

    it('hides locked workers until they are unlocked', () => {
        const input = { workers: [worker('open', 'idle'), worker('secret', 'attention')], lockedSessionIds: ['secret'] };
        expect(build(input)).toMatchObject({ severity: 'ready', workers: { total: 1, attentionCount: 0 } });
        expect(build({ ...input, lockedUnlocked: true })).toMatchObject({ severity: 'attention', workers: { total: 2, attentionCount: 1 } });
        expect(build({ workers: [worker('secret', 'working')], lockedSessionIds: ['secret'] }).visible).toBe(false);
    });

    it('splits active from archived workers and counts what they do', () => {
        const model = build({ workers: [worker('a', 'working'), worker('b', 'idle'), worker('c', 'offline'), worker('d', 'archived'), worker('e', 'attention')] });
        expect(model.workers.active.map((w) => w.sessionId)).toEqual(['e', 'a', 'b', 'c']);
        expect(model.workers.archived.map((w) => w.sessionId)).toEqual(['d']);
        expect(model.workers).toMatchObject({ total: 5, workingCount: 1, attentionCount: 1 });
    });

    it('lists workers in one fixed order whatever order they arrive in', () => {
        const workers = [worker('z', 'idle', 5), worker('b', 'idle', 5), worker('new', 'idle', 9), worker('w', 'working', 1), worker('off', 'offline', 99), worker('ask', 'attention'), worker('old', 'archived', 1), worker('older', 'archived')];
        for (const input of [workers, [...workers].reverse()]) {
            const model = build({ workers: input });
            expect(model.workers.active.map((w) => w.sessionId)).toEqual(['ask', 'w', 'new', 'b', 'z', 'off']);
            expect(model.workers.archived.map((w) => w.sessionId)).toEqual(['old', 'older']);
        }
    });

    it('ranks waiting over working over ready', () => {
        expect(build({ workers: [worker('a', 'working')], mission: mission(redGate) }).severity).toBe('attention');
        expect(build({ mission: mission({ status: 'blocked' }) }).severity).toBe('attention');
        expect(build({ mission: mission({ status: 'paused', pauseReason: 'unknown_remote_outcome' }) }).severity).toBe('attention');
        expect(build({ routines: [routine('r', { lastStatus: 'error' })] }).severity).toBe('attention');
        expect(build({ routines: [routine('r', { lastStatus: 'error', enabled: false })] }).severity).toBe('ready');
        expect(build({ workers: [worker('a', 'working')] }).severity).toBe('working');
        expect(build({ mission: mission() }).severity).toBe('working');
        expect(build({ mission: mission({ status: 'paused' }), workers: [worker('a', 'idle')] }).severity).toBe('ready');
    });

    it('reports mission progress, the red gate and a one-line excerpt', () => {
        expect(build({ mission: mission() }).mission).toMatchObject({ turns: '12/30', turnRatio: 0.4, redGate: false, needsPerson: false, excerpt: 'Reach the goal' });
        expect(build({ mission: mission(redGate) }).mission).toMatchObject({ redGate: true, needsPerson: true, excerpt: 'git push' });
        expect(build({ mission: mission({ lastOutput: 'Done step 2' }) }).mission?.excerpt).toBe('Done step 2');
    });

    it('counts only this chat\'s routines', () => {
        const routines = [routine('a', { executionMode: 'isolated_worker' }), routine('b', { enabled: false, lastStatus: 'error' }), routine('c', { lastStatus: 'error' }), routine('d', { sessionId: 'other' })];
        expect(build({ routines }).routines).toMatchObject({ enabledCount: 2, errorCount: 1, isolatedCount: 1 });
        expect(build({ routines }).routines.items.map((r) => r.id)).toEqual(['a', 'b', 'c']);
    });

    it('says the one thing that matters, and no chip repeats it', () => {
        const all = { workers: [worker('a', 'working'), worker('b', 'idle')], routines: [routine('r'), routine('s', { enabled: false })] };
        const working = build({ ...all, mission: mission() });
        expect(working.headline).toBe('1 个节点工作中');
        expect(working.chips.map((c) => [c.group, c.value, c.tone])).toEqual([['missions', '12/30', 'working'], ['routines', '1/2', 'neutral']]);
        const gate = build({ ...all, mission: mission(redGate) });
        expect(gate.headline).toBe('任务待审批');
        expect(gate.chips.map((c) => [c.group, c.value])).toEqual([['workers', '1/2'], ['routines', '1/2']]);
        const two = build({ ...all, mission: mission(redGate), workers: [worker('a', 'attention')] });
        expect(two).toMatchObject({ headline: '2 项待处理', attentionCount: 2 });
        expect(two.chips.map((c) => c.group)).toEqual(['workers', 'missions', 'routines']);
        expect(build({ workers: [worker('a', 'archived')] }).headline).toBe('1 个节点可唤醒');
        expect(build({ routines: [routine('a', { enabled: false })] }).headline).toBe('定时已停用');
    });

    it('has no Chinese in the English copy', () => {
        const inputs: Partial<HubOrchestrationInput>[] = [
            { workers: [worker('a', 'working')], mission: mission(), routines: [routine('r')] }, { workers: [worker('a', 'archived')] }, { workers: [worker('a', 'idle')] },
            { workers: [worker('a', 'attention')] }, { mission: mission(redGate), routines: [routine('r', { lastStatus: 'error' })] }, { mission: mission(redGate) },
            { mission: mission({ status: 'draft' }) }, { mission: mission({ status: 'paused' }) }, { mission: mission({ status: 'waiting_quota' }) }, { mission: mission({ status: 'blocked' }) },
            { routines: [routine('r')] }, { routines: [routine('r', { enabled: false })] }, { routines: [routine('r', { lastStatus: 'error' })] },
        ];
        for (const input of inputs) {
            const model = build({ ...input, zh: false });
            expect([model.headline, ...model.chips.map((c) => c.label)].join(' ')).not.toMatch(/[\u4e00-\u9fff]/);
        }
    });
});

describe('layout rule', () => {
    it('floats only on desktop web with room beside the chat', () => {
        expect(usesFloatingHubPod({ isTablet: true, isWeb: true, paneWidth: 760 })).toBe(true);
        expect(usesFloatingHubPod({ isTablet: true, isWeb: true, paneWidth: 759 })).toBe(false);
        expect(usesFloatingHubPod({ isTablet: true, isWeb: false, paneWidth: 1200 })).toBe(false);
        expect(usesFloatingHubPod({ isTablet: false, isWeb: true, paneWidth: 1200 })).toBe(false);
    });
});

describe('routines', () => {
    const isolated = routine('r', { executionMode: 'isolated_worker', workerSessionId: 'w' });
    const live = session({ id: 'w' });

    it('runs a direct routine in its own chat', () => {
        expect(routineExecutionMode(routine('r'))).toBe('direct');
        expect(planRoutineRun(routine('r'), null)).toEqual({ kind: 'send', sessionId: 'hub', prompt: 'check it' });
    });

    it('sends an isolated run to its live worker, and otherwise queues it instead of using the hub', () => {
        expect(planRoutineRun(isolated, live)).toMatchObject({ kind: 'send', sessionId: 'w' });
        for (const gone of [null, session({ id: 'w', active: false }), session({ id: 'w', presence: 5 }), session({ id: 'w', shared: true }), session({ id: 'w' }, { lifecycleState: 'archived' }), session({ id: 'x' })]) {
            expect(planRoutineRun(isolated, gone)).toEqual({ kind: 'queue' });
        }
    });

    it('tells the worker to report back as the routine asks', () => {
        expect(isolatedRunPrompt(isolated)).toContain('send_to_session(session_id="hub"');
        expect(isolatedRunPrompt(isolated)).toContain('check it');
        expect(isolatedRunPrompt({ ...isolated, reportToHub: 'never' })).not.toContain('send_to_session');
        expect(isolatedRunPrompt({ ...isolated, reportToHub: 'on_change_or_error' })).toContain('仅当发现异常');
    });

    it('treats a run request as pending until it starts or goes stale', () => {
        expect(isRoutineRunPending({ pendingRunAt: now - 1000 }, now)).toBe(true);
        expect(isRoutineRunPending({ pendingRunAt: now - 1000, lastRunAt: now }, now)).toBe(false);
        expect(isRoutineRunPending({ pendingRunAt: now - 11 * 60_000 }, now)).toBe(false);
        expect(isRoutineRunPending({}, now)).toBe(false);
    });

    it('switches mode both ways and restarts a used-up count when turned on', () => {
        expect(switchModePatch(routine('r'))).toEqual({ executionMode: 'isolated_worker', reportToHub: 'always' });
        expect(switchModePatch(isolated)).toEqual({ executionMode: 'direct', reportToHub: 'always' });
        expect(toggleRoutinePatch(routine('r'))).toEqual({ enabled: false });
        expect(toggleRoutinePatch(routine('r', { enabled: false, maxRuns: 2, runCount: 2 }))).toEqual({ enabled: true, runCount: 0 });
        expect(toggleRoutinePatch(routine('r', { enabled: false, maxRuns: 3, runCount: 2 }))).toEqual({ enabled: true });
    });

    it('patches one routine and says when it no longer exists', () => {
        const list = [routine('a'), routine('b')];
        const { next, changed } = patchRoutine(list, 'b', { enabled: false });
        expect(changed).toBe(true);
        expect(next[0]).toBe(list[0]);
        expect(next[1].enabled).toBe(false);
        expect(patchRoutine(list, 'z', { enabled: false }).changed).toBe(false);
    });

    it('labels schedule, next run and mode in both languages', () => {
        expect(routineScheduleLabel(routine('r'), now, true)).toBe('每天 09:00 · 下次 今天 09:00');
        expect(routineScheduleLabel(routine('r'), now, false)).toBe('Daily 09:00 · next today 09:00');
        expect(routineScheduleLabel(routine('r', { enabled: false }), now, true)).toBe('每天 09:00 · 已暂停');
        const en = [routine('a', { scheduleKind: 'interval', intervalMinutes: 30, maxRuns: 3 }), routine('b', { scheduleKind: 'weekdays', maxRuns: 1 }), routine('c', { scheduleKind: 'cron', cronExpression: 'bad' }), routine('d', { enabled: false }), routine('e', { maxRuns: 1, runCount: 1 })];
        for (const r of en) expect(routineScheduleLabel(r, now, false)).not.toMatch(/[\u4e00-\u9fff]/);
        expect(routineModeLabel(isolated, true)).toBe('独立子节点 · 每次回传');
        expect(routineModeLabel(routine('r'), true)).toBe('本会话直跑');
        expect(routineModeLabel({ ...isolated, reportToHub: 'never' }, false)).toBe('Own worker · no report');
    });
});

describe('hubPodPopoverBox', () => {
    const wide = { width: 1440, height: 900 };
    it('hangs under the capsule with their right edges in line', () => {
        expect(hubPodPopoverBox({ bottom: 44, right: 1200 }, wide, 368)).toEqual({ top: 52, right: 240, maxHeight: 540 });
    });
    it('stays inside the window on both sides and above its lower edge', () => {
        expect(hubPodPopoverBox({ bottom: 44, right: 1438 }, wide, 368).right).toBe(12);
        expect(hubPodPopoverBox({ bottom: 44, right: 300 }, { width: 800, height: 900 }, 368).right).toBe(420);
        const short = hubPodPopoverBox({ bottom: 300, right: 1200 }, { width: 1440, height: 500 }, 368);
        expect(short.top + short.maxHeight).toBe(488);
    });
});
