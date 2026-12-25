/**
 * Pure view model behind the in-session orchestration pod: the workers, the
 * autopilot mission and the scheduled routines that belong to one chat, read as
 * a single status. No React, no store access and no network, so every rule the
 * capsule and its panel rely on can be unit tested.
 */
import type { AutopilotMission } from 'lmc-wire';
import type { StageWorker } from '@/components/lmc/HubWorkersStageTab';
import { missionControls, missionProgress, pendingRedGate } from '@/components/lmc/missionsViewModel';
import type { ScheduledRoutine } from '@/sync/settings';
import type { Session } from '@/sync/storageTypes';
import { isSessionArchived } from '@/sync/sessionArchive';
import { isSessionLocked } from './lockedChats';
import { formatNextRunLabel, formatRoutineScheduleSummary } from './scheduledRoutines';

/** Below this the header has no room for the full capsule; the small pill takes over. */
export const HUB_POD_MIN_PANE_WIDTH = 760;
/** Below this the capsule keeps its headline and leaves the figures to its panel, so the header's other tools keep their room. */
export const HUB_POD_CHIPS_MIN_PANE_WIDTH = 920;
/** The daemon drops a requested run it could not pick up within this time. */
export const PENDING_RUN_FRESH_MS = 10 * 60_000;

export type HubPodSeverity = 'attention' | 'working' | 'ready';
export type HubPodGroup = 'workers' | 'missions' | 'routines';
export type RoutineExecutionMode = 'direct' | 'isolated_worker';

export interface HubPodChip {
    group: HubPodGroup;
    /** Short figure beside the group's icon. */
    value: string;
    /** What the figure means, for screen readers and the tooltip. */
    label: string;
    tone: 'attention' | 'working' | 'neutral';
}

export interface HubOrchestration {
    visible: boolean;
    severity: HubPodSeverity;
    /** Things waiting for a person, across all groups. */
    attentionCount: number;
    groups: HubPodGroup[];
    workers: { active: StageWorker[]; archived: StageWorker[]; total: number; workingCount: number; attentionCount: number };
    mission: { record: AutopilotMission; turns: string; turnRatio: number; redGate: boolean; needsPerson: boolean; excerpt: string } | null;
    routines: { items: ScheduledRoutine[]; enabledCount: number; errorCount: number; isolatedCount: number };
    headline: string;
    /** Every group the headline does not already speak for. */
    chips: HubPodChip[];
}

export interface HubOrchestrationInput {
    sessionId: string;
    session: Session | null | undefined;
    embedded?: boolean;
    /** From `collectStageWorkers`. */
    workers: readonly StageWorker[];
    mission: AutopilotMission | null;
    routines: readonly ScheduledRoutine[] | null | undefined;
    lockedSessionIds?: readonly string[];
    lockedUnlocked?: boolean;
    zh: boolean;
}

export function usesFloatingHubPod({ isTablet, isWeb, paneWidth }: { isTablet: boolean; isWeb: boolean; paneWidth: number }): boolean {
    return isTablet && isWeb && paneWidth >= HUB_POD_MIN_PANE_WIDTH;
}

const WORKER_RANK: Record<StageWorker['state'], number> = { attention: 0, working: 1, idle: 2, offline: 3, archived: 4 };

/** One fixed order wherever workers are listed: who needs someone first, then the latest, then by id so equals never trade places. */
export function compareStageWorkers(a: StageWorker, b: StageWorker): number {
    return WORKER_RANK[a.state] - WORKER_RANK[b.state]
        || b.updatedAt - a.updatedAt
        || (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0);
}

export interface HubPodPopoverBox { top: number; right: number; maxHeight: number }

/** The panel hangs under the capsule with their right edges in line, kept inside the window. */
export function hubPodPopoverBox(anchor: { bottom: number; right: number }, viewport: { width: number; height: number }, width: number): HubPodPopoverBox {
    const gap = 8;
    const margin = 12;
    const top = Math.round(anchor.bottom + gap);
    const right = Math.max(margin, Math.min(Math.round(viewport.width - anchor.right), viewport.width - width - margin));
    return { top, right, maxHeight: Math.max(120, Math.floor(Math.min(540, viewport.height * 0.68, viewport.height - top - margin))) };
}

/** A routine without a stored mode runs in this chat, which is what the runner does with it. */
export function routineExecutionMode(routine: Pick<ScheduledRoutine, 'executionMode'>): RoutineExecutionMode {
    return routine.executionMode ?? 'direct';
}

/** Only a routine that is still on can need someone; a paused one keeps its last error as history. */
export function isRoutineFailing(routine: Pick<ScheduledRoutine, 'enabled' | 'lastStatus'>): boolean {
    return routine.enabled && routine.lastStatus === 'error';
}

function missionNeedsPerson(mission: AutopilotMission): boolean {
    return pendingRedGate(mission) !== null || mission.status === 'blocked' || missionControls(mission).needsOutcomeAck;
}

function missionExcerpt(mission: AutopilotMission): string {
    const text = pendingRedGate(mission)?.displaySummary || mission.blockedReason || mission.lastOutput || mission.goal;
    return text.replace(/\s+/g, ' ').trim();
}

export function buildHubOrchestration(input: HubOrchestrationInput): HubOrchestration {
    const { session, sessionId, zh, lockedSessionIds = [], lockedUnlocked = false } = input;
    const hidden = (id: string) => !lockedUnlocked && isSessionLocked(id, lockedSessionIds);

    // Locked chats stay hidden here too, so their titles do not leak.
    const workers = input.workers.filter((worker) => !hidden(worker.sessionId)).sort(compareStageWorkers);
    const active = workers.filter((worker) => worker.state !== 'archived');
    const archived = workers.filter((worker) => worker.state === 'archived');
    const workingCount = active.filter((worker) => worker.state === 'working').length;
    const workerAttention = active.filter((worker) => worker.state === 'attention').length;

    const record = input.mission;
    const progress = record ? missionProgress(record.budget) : null;
    const mission = record && progress ? {
        record,
        turns: progress.turns,
        turnRatio: progress.turnRatio,
        redGate: pendingRedGate(record) !== null,
        needsPerson: missionNeedsPerson(record),
        excerpt: missionExcerpt(record),
    } : null;

    const items = (input.routines ?? []).filter((routine) => routine.sessionId === sessionId);
    const enabledCount = items.filter((routine) => routine.enabled).length;
    const errorCount = items.filter(isRoutineFailing).length;
    const isolatedCount = items.filter((routine) => routineExecutionMode(routine) === 'isolated_worker').length;

    const groups: HubPodGroup[] = [
        ...(workers.length > 0 ? ['workers' as const] : []),
        ...(mission ? ['missions' as const] : []),
        ...(items.length > 0 ? ['routines' as const] : []),
    ];
    const visible = Boolean(session) && !input.embedded && !hidden(sessionId)
        && session?.metadata?.orchestration?.role !== 'worker'
        && groups.length > 0;

    const attentionCount = workerAttention + (mission?.needsPerson ? 1 : 0) + errorCount;
    const missionRunning = record?.status === 'running';
    const severity: HubPodSeverity = attentionCount > 0 ? 'attention'
        : workingCount > 0 || missionRunning ? 'working' : 'ready';

    const { headline, spokenFor } = describeHeadline();
    const chips = groups.filter((group) => group !== spokenFor).map(describeChip);

    return {
        visible,
        severity,
        attentionCount,
        groups,
        workers: { active, archived, total: workers.length, workingCount, attentionCount: workerAttention },
        mission,
        routines: { items, enabledCount, errorCount, isolatedCount },
        headline,
        chips,
    };

    /** One short line. `spokenFor` is the group it already covers, so no chip repeats the figure. */
    function describeHeadline(): { headline: string; spokenFor: HubPodGroup | null } {
        if (attentionCount > 0) {
            if (attentionCount > 1) return { headline: zh ? `${attentionCount} 项待处理` : `${attentionCount} need you`, spokenFor: null };
            if (mission?.redGate) return { headline: zh ? '任务待审批' : 'Mission needs approval', spokenFor: 'missions' };
            if (mission?.needsPerson) return { headline: zh ? '任务待处理' : 'Mission needs you', spokenFor: 'missions' };
            // The other workers still count, so the workers chip stays.
            if (workerAttention > 0) return { headline: zh ? '节点待回复' : 'Worker needs you', spokenFor: active.length > 1 ? null : 'workers' };
            return { headline: zh ? '定时任务出错' : 'Routine failed', spokenFor: items.length > 1 ? null : 'routines' };
        }
        if (workingCount > 0) return { headline: zh ? `${workingCount} 个节点工作中` : `${workingCount} working`, spokenFor: 'workers' };
        if (missionRunning) return { headline: zh ? `自主推进 ${mission!.turns}` : `Mission ${mission!.turns}`, spokenFor: 'missions' };
        if (active.length > 0) return { headline: zh ? `${active.length} 个节点待命` : `${active.length} ready`, spokenFor: 'workers' };
        if (record) {
            const waiting = record.status === 'draft' ? (zh ? '任务待启动' : 'Mission draft')
                : record.status === 'paused' ? (zh ? '任务已暂停' : 'Mission paused') : (zh ? '任务等待中' : 'Mission waiting');
            return { headline: waiting, spokenFor: 'missions' };
        }
        if (items.length > 0) {
            return enabledCount > 0
                ? { headline: zh ? `${enabledCount} 项定时` : `${enabledCount} scheduled`, spokenFor: 'routines' }
                : { headline: zh ? '定时已停用' : 'Routines off', spokenFor: 'routines' };
        }
        return { headline: zh ? `${archived.length} 个节点可唤醒` : `${archived.length} archived`, spokenFor: 'workers' };
    }

    function describeChip(group: HubPodGroup): HubPodChip {
        if (group === 'workers') {
            const busy = workingCount + workerAttention;
            return {
                group,
                value: active.length === 0 ? String(archived.length) : busy > 0 ? `${busy}/${active.length}` : String(active.length),
                label: active.length === 0
                    ? (zh ? `${archived.length} 个执行节点已归档` : `${archived.length} archived workers`)
                    : (zh ? `${active.length} 个执行节点，${busy} 个进行中` : `${active.length} workers, ${busy} active`),
                tone: workerAttention > 0 ? 'attention' : workingCount > 0 ? 'working' : 'neutral',
            };
        }
        if (group === 'missions') {
            return {
                group,
                value: mission!.turns,
                label: zh ? `自主任务已用 ${mission!.turns} 轮` : `Mission, ${mission!.turns} turns used`,
                tone: mission!.needsPerson ? 'attention' : missionRunning ? 'working' : 'neutral',
            };
        }
        return {
            group,
            value: enabledCount === items.length ? String(items.length) : `${enabledCount}/${items.length}`,
            label: zh ? `${items.length} 项定时任务，${enabledCount} 项启用` : `${items.length} routines, ${enabledCount} on`,
            tone: errorCount > 0 ? 'attention' : 'neutral',
        };
    }
}

/** Asked to run now and not picked up yet. An old request is no longer honoured, so it does not count. */
export function isRoutineRunPending(routine: Pick<ScheduledRoutine, 'pendingRunAt' | 'lastRunAt'>, now: number): boolean {
    const asked = routine.pendingRunAt ?? 0;
    return asked > 0 && now - asked < PENDING_RUN_FRESH_MS && asked > (routine.lastRunAt ?? 0);
}

export type RoutineRunPlan =
    | { kind: 'send'; sessionId: string; prompt: string }
    /** No worker is up: ask the host to wake one. */
    | { kind: 'queue' };

/** Where "Run now" goes. An isolated routine never falls back to the hub's own chat. */
export function planRoutineRun(routine: ScheduledRoutine, worker: Session | null | undefined): RoutineRunPlan {
    if (routineExecutionMode(routine) === 'direct') return { kind: 'send', sessionId: routine.sessionId, prompt: routine.prompt };
    const live = worker && worker.id === routine.workerSessionId && worker.active && worker.presence === 'online' && !worker.shared && !isSessionArchived(worker);
    return live ? { kind: 'send', sessionId: worker.id, prompt: isolatedRunPrompt(routine) } : { kind: 'queue' };
}

/** The same instructions the host gives a scheduled isolated run, so a manual one reports back too. */
export function isolatedRunPrompt(routine: ScheduledRoutine): string {
    const report = `send_to_session(session_id="${routine.sessionId}", message="[巡检汇报 · ${routine.title}] <正常/异常>：<不超过120字的一行结论>")`;
    const summary = `manage_routines(action="upsert", id="${routine.id}", last_summary="<不超过100字的一行结论>")`;
    const policy = routine.reportToHub ?? 'always';
    return [
        `[中枢定时巡检独立执行节点 · ${routine.title}]`,
        '本次由用户手动触发。所有工具调用与排障都在当前节点内完成，不打断中枢主对话。',
        policy === 'never' ? '- 静默模式：不要向中枢会话发送消息。'
            : policy === 'on_change_or_error' ? `- 仅当发现异常、失败或关键指标变化时，调用 \`${report}\` 回传中枢。`
                : `- 完成后无论正常或异常，都调用 \`${report}\` 回传中枢，不要粘贴过程日志。`,
        `- 若可调用 \`manage_routines\`，同步执行 \`${summary}\` 更新摘要。`,
        '',
        '--- 巡检任务正文 ---',
        routine.prompt.trim(),
    ].join('\n');
}

export type RoutinePatch = Partial<Pick<ScheduledRoutine, 'enabled' | 'runCount' | 'executionMode' | 'reportToHub' | 'pendingRunAt' | 'lastRunAt'>>;

/** Turning a used-up routine back on starts its count again; otherwise it would stay finished. */
export function toggleRoutinePatch(routine: ScheduledRoutine): RoutinePatch {
    const enabled = !routine.enabled;
    const usedUp = typeof routine.maxRuns === 'number' && routine.maxRuns > 0 && (routine.runCount ?? 0) >= routine.maxRuns;
    return enabled && usedUp ? { enabled, runCount: 0 } : { enabled };
}

export function switchModePatch(routine: ScheduledRoutine): RoutinePatch {
    return { executionMode: routineExecutionMode(routine) === 'direct' ? 'isolated_worker' : 'direct', reportToHub: 'always' };
}

/** Changes one routine and leaves every other as it is; `changed` is false when it is gone. */
export function patchRoutine(routines: readonly ScheduledRoutine[], id: string, patch: RoutinePatch): { next: ScheduledRoutine[]; changed: boolean } {
    const changed = routines.some((routine) => routine.id === id);
    return { next: routines.map((routine) => (routine.id === id ? { ...routine, ...patch } : routine)), changed };
}

export function routineModeLabel(routine: ScheduledRoutine, zh: boolean): string {
    if (routineExecutionMode(routine) === 'direct') return zh ? '本会话直跑' : 'Runs in this chat';
    const node = zh ? '独立子节点' : 'Own worker';
    switch (routine.reportToHub ?? 'always') {
        case 'never': return `${node} · ${zh ? '不回传' : 'no report'}`;
        case 'on_change_or_error': return `${node} · ${zh ? '仅异常回传' : 'reports changes'}`;
        default: return `${node} · ${zh ? '每次回传' : 'always reports'}`;
    }
}

// The shared schedule formatter writes Chinese only.
const EN_SCHEDULE: ReadonlyArray<readonly [RegExp, string]> = [
    [/每 (\d+) 分钟/, 'Every $1 min'], [/工作日/, 'Weekdays'], [/每天/, 'Daily'], [/一次性/, 'once'], [/(\d+\/\d+)次/, '$1 runs'],
    [/今天/, 'today'], [/明天/, 'tomorrow'], [/已暂停/, 'Off'], [/已完成/, 'Finished'], [/表达式无效/, 'Invalid schedule'], [/时区无效/, 'Invalid time zone'],
];
const toEnglish = (text: string) => EN_SCHEDULE.reduce((value, [from, to]) => value.replace(from, to), text);

export function routineScheduleLabel(routine: ScheduledRoutine, now: number, zh: boolean): string {
    const schedule = formatRoutineScheduleSummary(routine);
    const next = formatNextRunLabel(routine, now);
    // Only a time reads well after "next"; "off" and "finished" stand on their own.
    const timed = /\d/.test(next);
    if (zh) return `${schedule} · ${timed ? `下次 ${next}` : next}`;
    return `${toEnglish(schedule)} · ${timed ? 'next ' : ''}${toEnglish(next)}`;
}
