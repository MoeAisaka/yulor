import { afterEach, describe, expect, it, vi } from 'vitest';
import { AttentionNotifier } from './attentionEvents';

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
});
