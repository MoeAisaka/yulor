import { afterEach, describe, expect, it, vi } from 'vitest';
import { AttentionNotifier } from './attentionEvents';

describe('AttentionNotifier', () => {
  afterEach(() => vi.useRealTimers());
  it('notifies once after delay, deduplicates, then allows a later pending item', async () => {
    vi.useFakeTimers(); const send = vi.fn(async () => {});
    const n = new AttentionNotifier({ title: () => 'Session title', send });
    n.pending('a', { kind: 'permission', what: 'tool_permission', name: 'Bash' }); n.pending('a', { kind: 'permission', what: 'tool_permission' });
    await vi.advanceTimersByTimeAsync(5000); expect(send).toHaveBeenCalledTimes(1); expect(send).toHaveBeenCalledWith(expect.objectContaining({ title: 'Session title', body: expect.stringContaining('Bash') }));
    n.settled('a'); n.pending('a', { kind: 'permission', what: 'tool_permission' }); await vi.advanceTimersByTimeAsync(5000); expect(send).toHaveBeenCalledTimes(2); n.stop();
  });
  it('cancels early and stop cancels all timers', async () => {
    vi.useFakeTimers(); const send = vi.fn(); const n = new AttentionNotifier({ title: () => '', send });
    n.pending('a', { kind: 'question', what: 'owner_question' }); n.settled('a'); n.pending('b', { kind: 'question', what: 'owner_question' }); n.stop(); await vi.runAllTimersAsync(); expect(send).not.toHaveBeenCalled();
  });
  it('never propagates sender failures and filters unsafe names', async () => {
    vi.useFakeTimers(); const send = vi.fn(() => { throw Error('offline'); }); const n = new AttentionNotifier({ title: () => undefined, send });
    n.pending('a', { kind: 'permission', what: 'desktop_approval', name: '../secret' }); await vi.advanceTimersByTimeAsync(5000);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ title: 'Session', body: expect.not.stringContaining('secret') })); n.stop();
  });
});
