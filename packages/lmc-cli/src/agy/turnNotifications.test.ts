import { afterEach, describe, expect, it, vi } from 'vitest';
import { postSessionPushEvent } from '@/modules/yulor/pushEvent';
import {
  createAgyTurnNotificationCoordinator,
  extractAsyncWorkSettledFromSystemMessage,
} from './turnNotifications';

vi.mock('@/modules/yulor/pushEvent', () => ({
  postSessionPushEvent: vi.fn(async () => ({ success: true })),
}));

describe('createAgyTurnNotificationCoordinator', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.mocked(postSessionPushEvent).mockReset();
    vi.mocked(postSessionPushEvent).mockResolvedValue({ success: true });
  });

  const makeSession = (overrides?: Record<string, unknown>) => ({
    sessionId: 'agy-sess-1',
    getAuthToken: () => 'tok-agy',
    getMetadata: () => ({
      summary: { text: 'Agy Task' },
      ...(overrides ?? {}),
    }),
  });

  it('sends a question push after 5s when a completed turn leaves ask_question awaiting owner reply', async () => {
    vi.useFakeTimers();
    const coord = createAgyTurnNotificationCoordinator({
      getSession: () => makeSession(),
      isGroupBot: () => false,
      hasQueuedMessages: () => false,
    });

    coord.onTurnStarted();
    coord.observeToolCall('ask_question', 'call-q-1');
    coord.onTurnSettled('completed');

    // No immediate done or question notification before 5s delay
    await vi.advanceTimersByTimeAsync(4999);
    expect(postSessionPushEvent).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(postSessionPushEvent).toHaveBeenCalledTimes(1);
    expect(postSessionPushEvent).toHaveBeenCalledWith(expect.objectContaining({
      token: 'tok-agy',
      sessionId: 'agy-sess-1',
      payload: {
        kind: 'question',
        title: 'Agy Task',
        body: '此会话有问题需要您回答',
        data: { requestId: 'call-q-1' },
      },
    }));
    coord.stop();
  });

  it('cancels pending ask_question notification when owner replies before the delay', async () => {
    vi.useFakeTimers();
    const coord = createAgyTurnNotificationCoordinator({
      getSession: () => makeSession(),
      isGroupBot: () => false,
      hasQueuedMessages: () => false,
    });

    coord.onTurnStarted();
    coord.observeToolCall('ask_question', 'call-q-2');
    coord.onTurnSettled('completed');
    await vi.advanceTimersByTimeAsync(2000);
    coord.onUserMessage();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(postSessionPushEvent).not.toHaveBeenCalled();
    coord.stop();
  });

  it('emits done after 5s quiet debounce on ordinary completed turn with an idle queue, and skips when follow-up is queued', async () => {
    vi.useFakeTimers();
    let queued = true;
    const coord = createAgyTurnNotificationCoordinator({
      getSession: () => makeSession(),
      isGroupBot: () => false,
      hasQueuedMessages: () => queued,
    });

    coord.onTurnStarted();
    coord.onTurnSettled('completed');
    await vi.advanceTimersByTimeAsync(6000);
    expect(postSessionPushEvent).not.toHaveBeenCalled();

    queued = false;
    coord.onTurnStarted();
    coord.onTurnSettled('completed');
    await vi.advanceTimersByTimeAsync(4999);
    expect(postSessionPushEvent).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(postSessionPushEvent).toHaveBeenCalledTimes(1);
    expect(postSessionPushEvent).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'agy-sess-1',
      payload: expect.objectContaining({
        kind: 'done',
        title: 'Agy Task',
        data: { provider: 'agy', type: 'ready' },
      }),
    }));
    coord.stop();
  });

  it('suppresses all notifications for cancelled/failed turns, workers, and group bots', async () => {
    vi.useFakeTimers();
    const workerCoord = createAgyTurnNotificationCoordinator({
      getSession: () => makeSession({ orchestration: { role: 'worker' } }),
      isGroupBot: () => false,
      hasQueuedMessages: () => false,
    });
    workerCoord.observeToolCall('ask_question', 'q-w');
    workerCoord.onTurnSettled('completed');
    await vi.advanceTimersByTimeAsync(6000);
    expect(postSessionPushEvent).not.toHaveBeenCalled();
    workerCoord.stop();

    const groupCoord = createAgyTurnNotificationCoordinator({
      getSession: () => makeSession({ dingtalkBot: { mode: 'group' } }),
      isGroupBot: () => true,
      hasQueuedMessages: () => false,
    });
    groupCoord.observeToolCall('ask_question', 'q-g');
    groupCoord.onTurnSettled('completed');
    await vi.advanceTimersByTimeAsync(6000);
    expect(postSessionPushEvent).not.toHaveBeenCalled();
    groupCoord.stop();

    const errCoord = createAgyTurnNotificationCoordinator({
      getSession: () => makeSession(),
      isGroupBot: () => false,
      hasQueuedMessages: () => false,
    });
    errCoord.observeToolCall('ask_question', 'q-e');
    errCoord.onTurnSettled('failed');
    errCoord.observeToolCall('ask_question', 'q-c');
    errCoord.onTurnSettled('cancelled');
    await vi.advanceTimersByTimeAsync(6000);
    expect(postSessionPushEvent).not.toHaveBeenCalled();
    errCoord.stop();
  });

  it('clears pending question when a later non-question tool runs, and cancels armed timer on abort or stop', async () => {
    vi.useFakeTimers();
    const coord = createAgyTurnNotificationCoordinator({
      getSession: () => makeSession(),
      isGroupBot: () => false,
      hasQueuedMessages: () => false,
    });

    // Later non-question tool clears stale question flag -> emits done after 5s instead of question.
    coord.onTurnStarted();
    coord.observeToolCall('ask_question', 'q-early');
    coord.observeToolCall('read_file', 'rf-1');
    coord.onTurnSettled('completed');
    await vi.advanceTimersByTimeAsync(5000);
    expect(postSessionPushEvent).toHaveBeenCalledTimes(1);
    expect(postSessionPushEvent).toHaveBeenLastCalledWith(expect.objectContaining({
      payload: expect.objectContaining({ kind: 'done' }),
    }));

    // onAbort cancels an armed 5s question timer.
    vi.mocked(postSessionPushEvent).mockClear();
    coord.onTurnStarted();
    coord.observeToolCall('ask_question', 'q-abort');
    coord.onTurnSettled('completed');
    await vi.advanceTimersByTimeAsync(2000);
    coord.onAbort();
    await vi.advanceTimersByTimeAsync(6000);
    expect(postSessionPushEvent).not.toHaveBeenCalled();

    // stop cancels an armed 5s question timer.
    coord.onTurnStarted();
    coord.observeToolCall('ask_question', 'q-stop');
    coord.onTurnSettled('completed');
    await vi.advanceTimersByTimeAsync(2000);
    coord.stop();
    await vi.advanceTimersByTimeAsync(6000);
    expect(postSessionPushEvent).not.toHaveBeenCalled();
  });

  it('suppresses done when Hub has dispatched workers, async tools, active schedules, running missions, or silent routines', async () => {
    vi.useFakeTimers();
    let metaOverrides: Record<string, unknown> = {};
    let scheduled = false;
    let missionRunning = false;
    let routineTurn = false;
    const coord = createAgyTurnNotificationCoordinator({
      getSession: () => makeSession(metaOverrides),
      isGroupBot: () => false,
      hasQueuedMessages: () => false,
      hasActiveScheduledTask: () => scheduled,
      isMissionRunning: () => missionRunning,
      isRoutineTurn: () => routineTurn,
    });

    // 1. Dispatched worker on Hub board (fresh timestamp)
    metaOverrides = { orchestration: { role: 'hub', board: [{ id: 't1', state: 'dispatched', updatedAt: Date.now() }] } };
    coord.onTurnStarted();
    coord.onTurnSettled('completed');
    await vi.advanceTimersByTimeAsync(6000);
    expect(postSessionPushEvent).not.toHaveBeenCalled();
    metaOverrides = {};

    // 2. Background run_command launched and still running (including real Antigravity Status: RUNNING header with "Completed At:") -> suppresses done
    coord.onTurnStarted();
    coord.observeToolCall('run_command', 'cmd-1');
    coord.observeToolResult('cmd-1', 'Command is running as a background task with task ID sess-1/task-101');
    coord.observeToolCall('manage_task', 'mt-run', { Action: 'status', TaskId: 'sess-1/task-101' });
    coord.observeToolResult('mt-run', 'Created At: 2026-12-28T04:00:00Z\nCompleted At: 2026-12-28T04:00:00Z\nTask: sess-1/task-101\nStatus: RUNNING\nLog:\nstep 1 completed');
    coord.onTurnSettled('completed');
    await vi.advanceTimersByTimeAsync(6000);
    expect(postSessionPushEvent).not.toHaveBeenCalled();

    // 2a. Follow-up quick turn while sess-1/task-101 is STILL running keeps suppressing done (P3-A)
    coord.onTurnStarted();
    coord.onTurnSettled('completed');
    await vi.advanceTimersByTimeAsync(6000);
    expect(postSessionPushEvent).not.toHaveBeenCalled();

    // 2b. Explicit Status: DONE clears the tracked task ID and restores done
    coord.onTurnStarted();
    coord.observeToolCall('manage_task', 'mt-done', { Action: 'status', TaskId: 'sess-1/task-101' });
    coord.observeToolResult('mt-done', 'Created At: 2026-12-28T04:00:00Z\nCompleted At: 2026-12-28T04:01:00Z\nTask: sess-1/task-101\nStatus: DONE\nLog:\nok');
    coord.onTurnSettled('completed');
    await vi.advanceTimersByTimeAsync(5000);
    expect(postSessionPushEvent).toHaveBeenCalledTimes(1);
    vi.mocked(postSessionPushEvent).mockClear();

    // 2c. Background run_command that ends by itself via SYSTEM_MESSAGE (no manage_task call) -> DOES emit done!
    coord.onTurnStarted();
    coord.observeToolCall('run_command', 'cmd-1b');
    coord.observeToolResult('cmd-1b', 'Command is running as a background task with task ID sess-1/task-auto');
    const stillRunningNotice = extractAsyncWorkSettledFromSystemMessage(
      '[Message] timestamp=2026-12-28T04:00:30Z sender=sess-1/task-auto priority=MESSAGE_PRIORITY_HIGH content=Background command is still running after 30s: npm test',
    );
    expect(stillRunningNotice).toEqual({ ids: [], clearAll: false });
    coord.onAsyncWorkSettled(stillRunningNotice);
    const finishedNotice = extractAsyncWorkSettledFromSystemMessage(
      '[Message] timestamp=2026-12-28T04:00:45Z sender=sess-1/task-auto priority=MESSAGE_PRIORITY_HIGH content=Task id "sess-1/task-auto" finished with result:\nCommand exited with code 0.',
    );
    expect(finishedNotice).toEqual({ ids: ['sess-1/task-auto'], clearAll: false });
    coord.onAsyncWorkSettled(finishedNotice);
    coord.onTurnSettled('completed');
    await vi.advanceTimersByTimeAsync(5000);
    expect(postSessionPushEvent).toHaveBeenCalledTimes(1);
    vi.mocked(postSessionPushEvent).mockClear();

    // 2d. User force-cancel notice clears all tracked async work IDs
    expect(extractAsyncWorkSettledFromSystemMessage(
      '[Message] timestamp=2026-12-28T04:01:00Z sender=system priority=MESSAGE_PRIORITY_LOW content=[Notice] All your subagents and background tasks have been stopped due to user force cancellation.',
    )).toEqual({ ids: [], clearAll: true });

    // 3. Synchronous run_command that finished normally does NOT suppress done
    coord.onTurnStarted();
    coord.observeToolCall('run_command', 'cmd-2');
    coord.observeToolResult('cmd-2', 'Command exited with code 0.\nAll tests passed.');
    coord.onTurnSettled('completed');
    await vi.advanceTimersByTimeAsync(5000);
    expect(postSessionPushEvent).toHaveBeenCalledTimes(1);
    vi.mocked(postSessionPushEvent).mockClear();

    // 4. assign_task + await_report settled in same turn (board accepted) -> DOES emit done
    metaOverrides = { orchestration: { role: 'hub', board: [{ id: 'cr-1', state: 'accepted', updatedAt: Date.now() }] } };
    coord.onTurnStarted();
    coord.observeToolCall('call_mcp_tool', 'mcp-1');
    coord.observeToolResult('mcp-1', 'Task cr-1 (attempt 1) dispatched to worker-1.');
    coord.onTurnSettled('completed');
    await vi.advanceTimersByTimeAsync(5000);
    expect(postSessionPushEvent).toHaveBeenCalledTimes(1);
    vi.mocked(postSessionPushEvent).mockClear();
    metaOverrides = {};

    // 5. Active schedule / running mission / silent routine turn
    scheduled = true;
    coord.onTurnStarted();
    coord.onTurnSettled('completed');
    await vi.advanceTimersByTimeAsync(6000);
    expect(postSessionPushEvent).not.toHaveBeenCalled();
    scheduled = false;

    missionRunning = true;
    coord.onTurnStarted();
    coord.onTurnSettled('completed');
    await vi.advanceTimersByTimeAsync(6000);
    expect(postSessionPushEvent).not.toHaveBeenCalled();
    missionRunning = false;

    routineTurn = true;
    coord.onTurnStarted();
    coord.onTurnSettled('completed');
    await vi.advanceTimersByTimeAsync(6000);
    expect(postSessionPushEvent).not.toHaveBeenCalled();
    routineTurn = false;

    // 6. Autonomous wakeup starting within 5s cancels armed done
    coord.onTurnStarted();
    coord.onTurnSettled('completed');
    await vi.advanceTimersByTimeAsync(2000);
    coord.onTurnStarted();
    await vi.advanceTimersByTimeAsync(6000);
    expect(postSessionPushEvent).not.toHaveBeenCalled();

    coord.stop();
  });
});
