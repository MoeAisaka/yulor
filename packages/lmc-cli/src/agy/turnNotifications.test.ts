import { afterEach, describe, expect, it, vi } from 'vitest';
import { postSessionPushEvent } from '@/modules/yulor/pushEvent';
import { createAgyTurnNotificationCoordinator } from './turnNotifications';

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

  it('emits done on ordinary completed turn with an idle queue, and skips when follow-up is queued', async () => {
    let queued = true;
    const coord = createAgyTurnNotificationCoordinator({
      getSession: () => makeSession(),
      isGroupBot: () => false,
      hasQueuedMessages: () => queued,
    });

    coord.onTurnStarted();
    coord.onTurnSettled('completed');
    expect(postSessionPushEvent).not.toHaveBeenCalled();

    queued = false;
    coord.onTurnStarted();
    coord.onTurnSettled('completed');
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

    // Later non-question tool clears stale question flag -> emits done instead of question.
    coord.onTurnStarted();
    coord.observeToolCall('ask_question', 'q-early');
    coord.observeToolCall('read_file', 'rf-1');
    coord.onTurnSettled('completed');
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
});
