import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@/ui/logger';
import { postSessionPushEvent } from '@/modules/yulor/pushEvent';
import {
  AttentionNotifier,
  createDebouncedDoneNotifier,
  createSessionAttentionNotifier,
  hasActiveDispatchedWorker,
  notifySessionTurnDone,
} from './attentionEvents';

vi.mock('@/modules/yulor/pushEvent', () => ({
  postSessionPushEvent: vi.fn(async () => ({ success: true })),
}));

describe('AttentionNotifier', () => {
  afterEach(() => vi.useRealTimers());
  it('notifies once for every pending item after the delay', async () => {
    vi.useFakeTimers(); const send = vi.fn(async () => {});
    const n = new AttentionNotifier({ title: () => 'Title', send });
    n.pending('a', { kind: 'permission', what: 'tool_permission' });
    n.pending('b', { kind: 'question', what: 'owner_question' });
    await vi.advanceTimersByTimeAsync(4999); expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1); expect(send).toHaveBeenCalledTimes(2); n.stop();
  });
  it('does not notify when settled before the delay', async () => {
    vi.useFakeTimers(); const send = vi.fn(); const n = new AttentionNotifier({ title: () => '', send });
    n.pending('a', { kind: 'permission', what: 'tool_permission' }); n.settled('a');
    await vi.advanceTimersByTimeAsync(5000); expect(send).not.toHaveBeenCalled(); n.stop();
  });
  it('does not duplicate while a key remains pending and notifies again after settling', async () => {
    vi.useFakeTimers(); const send = vi.fn(async () => {});
    const n = new AttentionNotifier({ title: () => 'Session title', send });
    n.pending('a', { kind: 'permission', what: 'tool_permission', name: 'Bash' }); n.pending('a', { kind: 'permission', what: 'tool_permission' });
    await vi.advanceTimersByTimeAsync(5000); expect(send).toHaveBeenCalledTimes(1); expect(send).toHaveBeenCalledWith(expect.objectContaining({ title: 'Session title', body: expect.stringContaining('Bash') }));
    n.pending('a', { kind: 'permission', what: 'tool_permission' }); await vi.advanceTimersByTimeAsync(5000); expect(send).toHaveBeenCalledTimes(1);
    n.settled('a'); n.pending('a', { kind: 'permission', what: 'tool_permission' }); await vi.advanceTimersByTimeAsync(5000); expect(send).toHaveBeenCalledTimes(2); n.stop();
  });
  it('cancels early and stop cancels all timers', async () => {
    vi.useFakeTimers(); const send = vi.fn(); const n = new AttentionNotifier({ title: () => '', send });
    n.pending('a', { kind: 'question', what: 'owner_question' }); n.settled('a'); n.pending('b', { kind: 'question', what: 'owner_question' }); n.stop(); await vi.runAllTimersAsync(); expect(send).not.toHaveBeenCalled();
  });
  it('never propagates synchronous or asynchronous sender failures', async () => {
    vi.useFakeTimers(); const sync = vi.fn(() => { throw Error('offline'); }); const asyncSend = vi.fn(async () => { throw Error('offline'); });
    const n = new AttentionNotifier({ title: () => undefined, send: sync });
    n.pending('a', { kind: 'permission', what: 'desktop_approval' }); await vi.advanceTimersByTimeAsync(5000);
    expect(() => n.pending('b', { kind: 'permission', what: 'desktop_approval' })).not.toThrow();
    const n2 = new AttentionNotifier({ title: () => 'Session', send: asyncSend });
    n2.pending('c', { kind: 'permission', what: 'tool_permission' }); await vi.advanceTimersByTimeAsync(5000);
    expect(sync).toHaveBeenCalledTimes(2); expect(asyncSend).toHaveBeenCalledTimes(1); n.stop(); n2.stop();
  });
  it('drops unsafe names and includes no supplied content beyond a safe name', async () => {
    vi.useFakeTimers(); const send = vi.fn(); const n = new AttentionNotifier({ title: () => 'Title', send });
    n.pending('a', { kind: 'permission', what: 'tool_permission', name: '../secret' });
    n.pending('b', { kind: 'permission', what: 'tool_permission', name: 'x'.repeat(61) });
    n.pending('c', { kind: 'permission', what: 'tool_permission', name: 'Safe_App-1.2' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls.map(([e]) => e.body)).toEqual(['此会话正在等待工具授权', '此会话正在等待工具授权', '此会话正在等待工具授权: Safe_App-1.2']); n.stop();
  });
  it('settles all pending timers on settleAll while still accepting later turns', async () => {
    vi.useFakeTimers(); const send = vi.fn(async () => {});
    const n = new AttentionNotifier({ title: () => 'Title', send });
    n.pending('a', { kind: 'permission', what: 'tool_permission' });
    n.pending('b', { kind: 'question', what: 'owner_question' });
    n.settleAll();
    await vi.advanceTimersByTimeAsync(5000);
    expect(send).not.toHaveBeenCalled();
    n.pending('a', { kind: 'permission', what: 'tool_permission' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(send).toHaveBeenCalledTimes(1);
    n.stop();
  });
});

describe('createSessionAttentionNotifier', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.mocked(postSessionPushEvent).mockReset();
    vi.mocked(postSessionPushEvent).mockResolvedValue({ success: true });
    vi.restoreAllMocks();
  });
  it('posts via the shared push helper with session title and skips when auth token is absent', async () => {
    vi.useFakeTimers();
    let client: any = { sessionId: 'sess-1', getMetadata: () => ({ summary: { text: 'My Session' } }) };
    const n = createSessionAttentionNotifier(() => client);
    n.pending('p1', { kind: 'permission', what: 'tool_permission', name: 'Bash' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(postSessionPushEvent).not.toHaveBeenCalled();

    client = { sessionId: 'sess-1', getAuthToken: () => 'tok-secret', getMetadata: () => ({ summary: { text: 'My Session' } }) };
    n.settled('p1');
    n.pending('p1', { kind: 'permission', what: 'tool_permission', name: 'Bash' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(postSessionPushEvent).toHaveBeenCalledTimes(1);
    expect(postSessionPushEvent).toHaveBeenCalledWith(expect.objectContaining({
      token: 'tok-secret',
      sessionId: 'sess-1',
      payload: { kind: 'permission', title: 'My Session', body: '此会话正在等待工具授权: Bash' },
    }));
    n.stop();
  });
  it('logs send failures at debug level without body or secrets', async () => {
    vi.useFakeTimers();
    const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => {});
    vi.mocked(postSessionPushEvent).mockRejectedValueOnce(new Error('network down'));
    const n = createSessionAttentionNotifier(() => ({
      sessionId: 'sess-2',
      getAuthToken: () => 'super-secret-token',
      getMetadata: () => ({ name: 'Private Title' }),
    }));
    n.pending('q1', { kind: 'question', what: 'owner_question' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(debugSpy).toHaveBeenCalledTimes(1);
    const logged = String(debugSpy.mock.calls[0][0]);
    expect(logged).toContain('question');
    expect(logged).not.toContain('Private Title');
    expect(logged).not.toContain('此会话');
    expect(logged).not.toContain('super-secret-token');
    n.stop();
  });
});

describe('attention notifier: confirmation and coalescing', () => {
  it('asks the caller when the delay is over and stays silent when the wait is no longer real', async () => {
    vi.useFakeTimers();
    const send = vi.fn(async () => undefined);
    const n = new AttentionNotifier({ title: () => 'T', send });
    let showing = false;
    n.pending('a', { kind: 'permission', what: 'desktop_approval', confirm: () => showing });
    await vi.advanceTimersByTimeAsync(5000);
    expect(send).not.toHaveBeenCalled();
    showing = true;
    n.pending('a', { kind: 'permission', what: 'desktop_approval', confirm: () => showing });
    await vi.advanceTimersByTimeAsync(5000);
    expect(send).toHaveBeenCalledTimes(1);
    n.pending('b', { kind: 'permission', what: 'desktop_approval', confirm: () => { throw new Error('screen gone'); } });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(send).toHaveBeenCalledTimes(1);
    n.stop();
  });
  it('sends one notice when two paths report the same kind of wait at once', async () => {
    vi.useFakeTimers();
    let now = 1_000_000;
    const send = vi.fn(async (_event: { kind: string }) => undefined);
    const n = new AttentionNotifier({ title: () => 'T', send, now: () => now });
    n.pending('hook-1', { kind: 'question', what: 'owner_question', coalesce: 'question' });
    n.pending('request-1', { kind: 'question', what: 'owner_question', coalesce: 'question' });
    n.pending('tool-1', { kind: 'permission', what: 'tool_permission', name: 'Bash' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(send.mock.calls.map(call => call[0].kind)).toEqual(['question', 'permission']);
    now += 11_000;
    n.settled('hook-1');
    n.pending('hook-2', { kind: 'question', what: 'owner_question', coalesce: 'question' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(send).toHaveBeenCalledTimes(3);
    n.stop();
  });
});

describe('notifySessionTurnDone', () => {
  afterEach(() => {
    vi.mocked(postSessionPushEvent).mockReset();
    vi.mocked(postSessionPushEvent).mockResolvedValue({ success: true });
    vi.restoreAllMocks();
  });

  it('posts a done push event with session title and optional data', async () => {
    const sent = await notifySessionTurnDone(
      {
        sessionId: 'sess-done-1',
        getAuthToken: () => 'tok-1',
        getMetadata: () => ({ summary: { text: 'Daily Ops' } }),
      },
      { data: { provider: 'agy', type: 'ready' } },
    );
    expect(sent).toBe(true);
    expect(postSessionPushEvent).toHaveBeenCalledTimes(1);
    expect(postSessionPushEvent).toHaveBeenCalledWith(expect.objectContaining({
      token: 'tok-1',
      sessionId: 'sess-done-1',
      payload: {
        kind: 'done',
        title: 'Daily Ops',
        body: '此会话已完成本轮回复',
        data: { provider: 'agy', type: 'ready' },
      },
    }));
  });

  it('skips workers, group bots, and sessions without auth token', async () => {
    expect(await notifySessionTurnDone({
      sessionId: 'sess-worker',
      getAuthToken: () => 'tok-w',
      getMetadata: () => ({ name: 'Worker', orchestration: { role: 'worker' } }),
    })).toBe(false);
    expect(await notifySessionTurnDone({
      sessionId: 'sess-group',
      getAuthToken: () => 'tok-g',
      getMetadata: () => ({ name: 'Group' }),
    }, { isGroupBot: true })).toBe(false);
    expect(await notifySessionTurnDone({
      sessionId: 'sess-no-tok',
      getMetadata: () => ({ name: 'NoTok' }),
    })).toBe(false);
    expect(postSessionPushEvent).not.toHaveBeenCalled();
  });

  it('swallows network errors without leaking secrets', async () => {
    const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => {});
    vi.mocked(postSessionPushEvent).mockRejectedValueOnce(new Error('timeout'));
    const sent = await notifySessionTurnDone({
      sessionId: 'sess-err',
      getAuthToken: () => 'secret-tok',
      getMetadata: () => ({ name: 'Secret Title' }),
    });
    expect(sent).toBe(false);
    expect(debugSpy).toHaveBeenCalledTimes(1);
    expect(String(debugSpy.mock.calls[0][0])).not.toContain('secret-tok');
    expect(String(debugSpy.mock.calls[0][0])).not.toContain('Secret Title');
  });

  it('truncates titles over 200 chars and skips group-bot metadata', async () => {
    const longTitle = 'A'.repeat(240);
    expect(await notifySessionTurnDone({
      sessionId: 'sess-long',
      getAuthToken: () => 'tok-l',
      getMetadata: () => ({ summary: { text: longTitle } }),
    })).toBe(true);
    expect(postSessionPushEvent).toHaveBeenLastCalledWith(expect.objectContaining({
      payload: expect.objectContaining({ title: 'A'.repeat(200) }),
    }));

    vi.mocked(postSessionPushEvent).mockClear();
    expect(await notifySessionTurnDone({
      sessionId: 'sess-dt-group',
      getAuthToken: () => 'tok-g',
      getMetadata: () => ({ name: 'Group', dingtalkBot: { mode: 'group' } }),
    })).toBe(false);
    expect(postSessionPushEvent).not.toHaveBeenCalled();
  });

  it('skips Hub sessions with recent dispatched workers, and resumes once accepted or stale (>24h)', async () => {
    const now = Date.now();
    const busyMeta = {
      name: 'Hub',
      orchestration: {
        role: 'hub',
        board: [{ id: 'task-1', state: 'dispatched', updatedAt: now - 5_000 }],
      },
    };
    expect(hasActiveDispatchedWorker(busyMeta, now)).toBe(true);
    expect(await notifySessionTurnDone({
      sessionId: 'sess-hub-busy',
      getAuthToken: () => 'tok-h',
      getMetadata: () => busyMeta,
    })).toBe(false);
    expect(postSessionPushEvent).not.toHaveBeenCalled();

    // A stale >24h dispatched entry must NOT mute done indefinitely
    const staleMeta = {
      name: 'Hub',
      orchestration: {
        role: 'hub',
        board: [{ id: 'task-stale', state: 'dispatched', updatedAt: now - 25 * 3600_000 }],
      },
    };
    expect(hasActiveDispatchedWorker(staleMeta, now)).toBe(false);
    expect(await notifySessionTurnDone({
      sessionId: 'sess-hub-stale',
      getAuthToken: () => 'tok-h',
      getMetadata: () => staleMeta,
    })).toBe(true);
    expect(postSessionPushEvent).toHaveBeenCalledTimes(1);
    vi.mocked(postSessionPushEvent).mockClear();

    const idleMeta = {
      name: 'Hub',
      orchestration: {
        role: 'hub',
        board: [{ id: 'task-1', state: 'accepted', updatedAt: now }],
      },
    };
    expect(hasActiveDispatchedWorker(idleMeta, now)).toBe(false);
    expect(await notifySessionTurnDone({
      sessionId: 'sess-hub-idle',
      getAuthToken: () => 'tok-h',
      getMetadata: () => idleMeta,
    })).toBe(true);
    expect(postSessionPushEvent).toHaveBeenCalledTimes(1);
  });
});

describe('createDebouncedDoneNotifier', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.mocked(postSessionPushEvent).mockReset();
    vi.mocked(postSessionPushEvent).mockResolvedValue({ success: true });
  });

  it('debounces done by 5s, cancels on resume, and re-checks suppression at fire time', async () => {
    vi.useFakeTimers();
    let busy = false;
    let meta: Record<string, unknown> = { summary: { text: 'Work' } };
    const notifier = createDebouncedDoneNotifier({
      getClient: () => ({
        sessionId: 'sess-db-1',
        getAuthToken: () => 'tok-db',
        getMetadata: () => meta,
      }),
      shouldSuppress: () => busy,
    });

    // Fires after 5s quiet window
    notifier.schedule({ data: { provider: 'claude' } });
    await vi.advanceTimersByTimeAsync(4999);
    expect(postSessionPushEvent).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(postSessionPushEvent).toHaveBeenCalledTimes(1);

    // Cancelled before 5s -> never fires
    vi.mocked(postSessionPushEvent).mockClear();
    notifier.schedule();
    await vi.advanceTimersByTimeAsync(2000);
    notifier.cancel();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(postSessionPushEvent).not.toHaveBeenCalled();

    // Becomes suppressed mid-window (e.g., worker dispatched or queue populated) -> skipped at fire time
    notifier.schedule();
    await vi.advanceTimersByTimeAsync(2500);
    busy = true;
    await vi.advanceTimersByTimeAsync(5000);
    expect(postSessionPushEvent).not.toHaveBeenCalled();

    // Hub dispatched worker detected at fire time -> skipped
    busy = false;
    notifier.schedule();
    await vi.advanceTimersByTimeAsync(2500);
    meta = { summary: { text: 'Work' }, orchestration: { role: 'hub', board: [{ id: 't1', state: 'dispatched', updatedAt: Date.now() }] } };
    await vi.advanceTimersByTimeAsync(5000);
    expect(postSessionPushEvent).not.toHaveBeenCalled();

    notifier.stop();
  });
});
