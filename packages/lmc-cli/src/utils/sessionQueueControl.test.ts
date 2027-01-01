import { describe, it, expect, vi } from 'vitest';
import { MessageQueue2 } from './MessageQueue2';
import { applyQueueModeRequest, attachQueuePublisher, bindQueuedReportConsumer, isQueuedWorkerReport, registerQueueControlHandlers, type QueueSessionClient } from './sessionQueueControl';

function fakeClient() {
    let state: any = { queue: [{ key: 'ghost', preview: 'from a dead process', createdAt: 1 }] };
    let metadata: any = {};
    const handlers = new Map<string, (data: unknown) => Promise<any> | any>();
    const client: QueueSessionClient = {
        updateAgentState: (h) => { state = h(state); },
        updateMetadata: (h) => { metadata = h(metadata); },
        sendSessionEvent: vi.fn(),
        rpcHandlerManager: { registerHandler: (method, handler) => { handlers.set(method, handler as (data: unknown) => any); } },
    };
    return { client, handlers, state: () => state, metadata: () => metadata };
}

describe('attachQueuePublisher', () => {
    it('clears a stale queue, adopts the persisted mode, and mirrors every change', async () => {
        const queue = new MessageQueue2<string>(m => m);
        const f = fakeClient();
        attachQueuePublisher(queue, f.client, 'sequential');
        expect(f.state().queue).toBeUndefined();
        expect(queue.getQueueMode()).toBe('sequential');
        queue.push('hello', 'm', undefined, { key: 'k1' });
        expect(f.state().queue).toEqual([expect.objectContaining({ key: 'k1', preview: 'hello' })]);
        await queue.waitForMessagesAndGetAsString();
        expect(f.state().queue).toBeUndefined();
        expect(f.client.sendSessionEvent).toHaveBeenCalledWith({ type: 'queue-released', keys: ['k1'], dequeued: true });
    });

    it('receipts each consumed batch and discarded key, never a temporary steer removal', async () => {
        const queue = new MessageQueue2<string>(m => m);
        const f = fakeClient();
        attachQueuePublisher(queue, f.client, 'batch');
        queue.push('a', 'm', undefined, { key: 'a' });
        queue.push('b', 'm', undefined, { key: 'b' });
        const taken = queue.takeByKey('a')!;
        expect(f.client.sendSessionEvent).not.toHaveBeenCalled();
        queue.restore(taken);
        await queue.waitForMessagesAndGetAsString();
        expect(f.client.sendSessionEvent).toHaveBeenCalledExactlyOnceWith({ type: 'queue-released', keys: ['a', 'b'], dequeued: true });
        queue.push('old', 'm', undefined, { key: 'old' });
        queue.pushIsolateAndClear('/clear', 'm', undefined, { key: 'clear' });
        expect(f.client.sendSessionEvent).toHaveBeenCalledWith({ type: 'queue-withdrawn', key: 'old' });
        await queue.waitForMessagesAndGetAsString();
        expect(f.client.sendSessionEvent).toHaveBeenCalledWith({ type: 'queue-released', keys: ['clear'], dequeued: true });
    });

    it('does not consume a prompt if its durable receipt cannot be queued', async () => {
        const queue = new MessageQueue2<string>(m => m);
        const f = fakeClient();
        attachQueuePublisher(queue, f.client, 'batch');
        queue.push('a', 'm', undefined, { key: 'a' });
        vi.mocked(f.client.sendSessionEvent).mockImplementation(() => { throw Error('receipt failed'); });
        await expect(queue.waitForMessagesAndGetAsString()).rejects.toThrow('receipt failed');
        expect(queue.snapshot().map(item => item.key)).toEqual(['a']);
    });

    it('ignores an unknown persisted mode', () => {
        const queue = new MessageQueue2<string>(m => m);
        attachQueuePublisher(queue, fakeClient().client, 'whatever');
        expect(queue.getQueueMode()).toBe('batch');
    });
});

describe('applyQueueModeRequest', () => {
    it('handles only the queueMode shape and persists it', () => {
        const queue = new MessageQueue2<string>(m => m);
        const f = fakeClient();
        expect(applyQueueModeRequest({ refreshCli: true }, queue, f.client)).toBe(false);
        expect(applyQueueModeRequest({ queueMode: 'sequential' }, queue, f.client)).toBe(true);
        expect(queue.getQueueMode()).toBe('sequential');
        expect(f.metadata().queueMode).toBe('sequential');
    });
});

describe('registerQueueControlHandlers', () => {
    it('retires a prompt a previous runner left behind, but never one this process ran', async () => {
        const queue = new MessageQueue2<string>(m => m);
        const f = fakeClient();
        attachQueuePublisher(queue, f.client, 'batch');
        registerQueueControlHandlers(f.client, queue, { isBusy: () => false, interrupt: async () => {} });
        // Without the explicit flag an unknown key keeps the old answer.
        expect(await f.handlers.get('dequeue')!({ key: 'left-behind' })).toEqual({ removed: false });
        expect(f.client.sendSessionEvent).not.toHaveBeenCalled();
        expect(await f.handlers.get('dequeue')!({ key: 'left-behind', orphan: true })).toEqual({ removed: true, orphan: true });
        expect(f.client.sendSessionEvent).toHaveBeenCalledExactlyOnceWith({ type: 'queue-withdrawn', key: 'left-behind' });
        queue.push('ran here', 'm', undefined, { key: 'ran' });
        await queue.waitForMessagesAndGetAsString();
        expect(await f.handlers.get('dequeue')!({ key: 'ran', orphan: true })).toEqual({ removed: false });
        expect(f.client.sendSessionEvent).not.toHaveBeenCalledWith({ type: 'queue-withdrawn', key: 'ran' });
        // A prompt still waiting in this queue is withdrawn the ordinary way.
        queue.push('waiting', 'm', undefined, { key: 'waiting' });
        expect(await f.handlers.get('dequeue')!({ key: 'waiting', orphan: true })).toEqual({ removed: true });
    });

    it('dequeue reports whether anything was withdrawn', async () => {
        const queue = new MessageQueue2<string>(m => m);
        const f = fakeClient();
        registerQueueControlHandlers(f.client, queue, { isBusy: () => false, interrupt: async () => {} });
        queue.push('a', 'm', undefined, { key: 'ka' });
        expect(await f.handlers.get('dequeue')!({ key: 'ka' })).toEqual({ removed: true });
        expect(await f.handlers.get('dequeue')!({ key: 'ka' })).toEqual({ removed: false });
        expect(f.client.sendSessionEvent).toHaveBeenCalledExactlyOnceWith({ type: 'queue-withdrawn', key: 'ka' });
        await expect(f.handlers.get('dequeue')!({})).rejects.toThrow();
    });

    it('keeps the queued prompt if the withdrawal receipt cannot be enqueued', async () => {
        const queue = new MessageQueue2<string>(m => m);
        const f = fakeClient();
        vi.mocked(f.client.sendSessionEvent).mockImplementation(() => { throw new Error('receipt failed'); });
        registerQueueControlHandlers(f.client, queue, { isBusy: () => true, interrupt: async () => {} });
        queue.push('a', 'm', undefined, { key: 'ka' });
        await expect(f.handlers.get('dequeue')!({ key: 'ka' })).rejects.toThrow('receipt failed');
        expect(queue.snapshot().map(item => item.key)).toEqual(['ka']);
    });

    it('promote interrupts only when the engine is busy', async () => {
        const queue = new MessageQueue2<string>(m => m);
        const f = fakeClient();
        const interrupt = vi.fn(async () => {});
        let busy = false;
        registerQueueControlHandlers(f.client, queue, { isBusy: () => busy, interrupt });
        queue.push('a', 'm', undefined, { key: 'ka' });
        queue.push('b', 'm', undefined, { key: 'kb' });
        expect(await f.handlers.get('promote')!({ key: 'kb' })).toEqual({ promoted: true, interrupted: false });
        expect(queue.snapshot()[0].key).toBe('kb');
        expect(interrupt).not.toHaveBeenCalled();
        busy = true;
        expect(await f.handlers.get('promote')!({ key: 'ka' })).toEqual({ promoted: true, interrupted: true });
        expect(interrupt).toHaveBeenCalledTimes(1);
        expect(await f.handlers.get('promote')!({ key: 'gone' })).toEqual({ promoted: false, interrupted: false });
        expect(interrupt).toHaveBeenCalledTimes(1);
    });
});

describe('steer handler', () => {
    it('releases an unresponsive key once and never restores or repeats it', async () => {
        const queue = new MessageQueue2<string>(m => m);
        const f = fakeClient();
        const steer = vi.fn(async () => ({ steered: false, reason: 'unresponsive', restore: false }));
        registerQueueControlHandlers(f.client, queue, { isBusy: () => true, interrupt: async () => {}, steer });
        queue.push('frozen', 'm', undefined, { key: 'frozen' });
        expect(await f.handlers.get('steer')!({ key: 'frozen' })).toEqual({ steered: false, reason: 'unresponsive' });
        expect(queue.size()).toBe(0);
        expect(await f.handlers.get('steer')!({ key: 'frozen' })).toEqual({ steered: false, reason: 'gone' });
        expect(steer).toHaveBeenCalledTimes(1);
        expect(vi.mocked(f.client.sendSessionEvent).mock.calls.filter(c => c[0].type === 'queue-released')).toEqual([[{ type: 'queue-released', keys: ['frozen'] }]]);
    });
    const busy = { isBusy: () => true, interrupt: async () => {} };

    it('says unsupported when the engine has no steer, without touching the queue', async () => {
        const queue = new MessageQueue2<string>(m => m);
        const f = fakeClient();
        registerQueueControlHandlers(f.client, queue, busy);
        queue.push('a', 'm', undefined, { key: 'ka' });
        expect(await f.handlers.get('steer')!({ key: 'ka' })).toEqual({ steered: false, reason: 'unsupported' });
        expect(queue.size()).toBe(1);
    });

    it('says idle when no turn is running', async () => {
        const queue = new MessageQueue2<string>(m => m);
        const f = fakeClient();
        registerQueueControlHandlers(f.client, queue, { isBusy: () => false, interrupt: async () => {}, steer: async () => ({ steered: true }) });
        queue.push('a', 'm', undefined, { key: 'ka' });
        expect(await f.handlers.get('steer')!({ key: 'ka' })).toEqual({ steered: false, reason: 'idle' });
        expect(queue.size()).toBe(1);
    });

    it('hands the item over and leaves it out of the queue on success', async () => {
        const queue = new MessageQueue2<string>(m => m);
        const f = fakeClient();
        const seen: string[] = [];
        registerQueueControlHandlers(f.client, queue, { ...busy, steer: async (item) => { seen.push(item.message); return { steered: true }; } });
        queue.push('a', 'm', undefined, { key: 'ka' });
        queue.push('b', 'm', undefined, { key: 'kb' });
        expect(await f.handlers.get('steer')!({ key: 'ka' })).toEqual({ steered: true });
        expect(seen).toEqual(['a']);
        expect(queue.snapshot().map(s => s.key)).toEqual(['kb']);
        expect(f.client.sendSessionEvent).toHaveBeenCalledWith({ type: 'queue-released', keys: ['ka'] });
    });

    it('puts a refused item back in its place, and keeps an unconfirmed one out', async () => {
        const queue = new MessageQueue2<string>(m => m);
        const f = fakeClient();
        let outcome: any = { steered: false, reason: 'settings' };
        registerQueueControlHandlers(f.client, queue, { ...busy, steer: async () => outcome });
        queue.push('a', 'm', undefined, { key: 'ka' });
        queue.push('b', 'm', undefined, { key: 'kb' });
        expect(await f.handlers.get('steer')!({ key: 'ka' })).toEqual({ steered: false, reason: 'settings' });
        expect(queue.snapshot().map(s => s.key)).toEqual(['ka', 'kb']);
        outcome = { steered: false, reason: 'unconfirmed', restore: false };
        expect(await f.handlers.get('steer')!({ key: 'ka' })).toEqual({ steered: false, reason: 'unconfirmed' });
        expect(queue.snapshot().map(s => s.key)).toEqual(['kb']);
    });

    it('restores the item when the engine callback throws', async () => {
        const queue = new MessageQueue2<string>(m => m);
        const f = fakeClient();
        registerQueueControlHandlers(f.client, queue, { ...busy, steer: async () => { throw new Error('boom'); } });
        queue.push('a', 'm', undefined, { key: 'ka' });
        expect(await f.handlers.get('steer')!({ key: 'ka' })).toEqual({ steered: false, reason: 'refused' });
        expect(queue.size()).toBe(1);
    });

    it('says gone for a key the engine already took', async () => {
        const queue = new MessageQueue2<string>(m => m);
        const f = fakeClient();
        registerQueueControlHandlers(f.client, queue, { ...busy, steer: async () => ({ steered: true }) });
        expect(await f.handlers.get('steer')!({ key: 'ka' })).toEqual({ steered: false, reason: 'gone' });
        await expect(f.handlers.get('steer')!({})).rejects.toThrow();
    });

    it('holds a queued item during editing (pausing auto-send and excluding it from batches), then re-queues updated or original text on save/cancel', async () => {
        const queue = new MessageQueue2<string>(m => m);
        const f = fakeClient();
        const wake = vi.fn();
        attachQueuePublisher(queue, f.client, 'batch');
        registerQueueControlHandlers(f.client, queue, { ...busy, wake, steer: async () => ({ steered: true }) });

        queue.push('first', 'm', undefined, { key: 'k1' });
        queue.push('second draft', 'm', undefined, { key: 'k2' });

        // Hold k2: batching k1 must NOT sweep k2 while k2 is being edited.
        expect(await f.handlers.get('queue-hold')!({ key: 'k2' })).toEqual({ held: true });
        expect(queue.snapshot()).toMatchObject([
            { key: 'k1', preview: 'first' },
            { key: 'k2', preview: 'second draft', editing: true },
        ]);
        expect(await f.handlers.get('steer')!({ key: 'k2' })).toEqual({ steered: false, reason: 'editing' });
        expect(await f.handlers.get('promote')!({ key: 'k2' })).toEqual({ promoted: false, interrupted: false });

        const firstBatch = await queue.waitForMessagesAndGetAsString();
        expect(firstBatch?.message).toBe('first');
        // k2 is now at head, still editing -> consumer must remain paused until released/saved.
        let resolved: unknown = null;
        const waiting = queue.waitForMessagesAndGetAsString().then((r) => { resolved = r; return r; });
        await new Promise((r) => setTimeout(r, 25));
        expect(resolved).toBeNull();

        // Save edited text -> emits durable queue-updated receipt and immediately delivers updated text.
        expect(await f.handlers.get('queue-edit')!({ key: 'k2', text: 'second edited' })).toEqual({ updated: true });
        expect(f.client.sendSessionEvent).toHaveBeenCalledWith({ type: 'queue-updated', key: 'k2', text: 'second edited' });
        expect(wake).toHaveBeenCalled();
        const secondBatch = await waiting;
        expect(secondBatch?.message).toBe('second edited');

        // Hold & cancel (release) without changing text -> pauses, then delivers original text on release.
        queue.push('third keep', 'm', undefined, { key: 'k3' });
        expect(await f.handlers.get('queue-hold')!({ key: 'k3' })).toEqual({ held: true });
        let resolved3: unknown = null;
        const waiting3 = queue.waitForMessagesAndGetAsString().then((r) => { resolved3 = r; return r; });
        await new Promise((r) => setTimeout(r, 25));
        expect(resolved3).toBeNull();

        expect(await f.handlers.get('queue-release')!({ key: 'k3' })).toEqual({ released: true });
        const thirdBatch = await waiting3;
        expect(thirdBatch?.message).toBe('third keep');
    });

    it('preserves inbox attachmentNote and binary attachments when editing queued prompts, strips raw paths from preview, and allows empty text on attached prompts', async () => {
        const queue = new MessageQueue2<string>(m => m);
        const f = fakeClient();
        attachQueuePublisher(queue, f.client, 'sequential');
        registerQueueControlHandlers(f.client, queue, { ...busy });

        const note = '\n\n[用户随消息发来的文件已保存到本机，可直接读取]\n- /tmp/.lmc-inbox/20261222-shot.png (128.0 KB)';
        queue.push('帮我看下这张截图', 'm', undefined, { key: 'k-agy-img', attachmentNote: note });
        // Also verify defensive split when a legacy caller passes an embedded note in message.
        queue.push('第二条带图' + note, 'm', undefined, { key: 'k-legacy-img' });
        queue.push('纯文本排队', 'm', undefined, { key: 'k-text-only' });

        // Snapshots must NEVER expose the local inbox file paths.
        expect(queue.snapshot()).toMatchObject([
            { key: 'k-agy-img', preview: '帮我看下这张截图' },
            { key: 'k-legacy-img', preview: '第二条带图' },
            { key: 'k-text-only', preview: '纯文本排队' },
        ]);

        // Editing text on k-agy-img must keep the attachmentNote intact on delivery.
        expect(await f.handlers.get('queue-hold')!({ key: 'k-agy-img' })).toEqual({ held: true });
        expect(await f.handlers.get('queue-edit')!({ key: 'k-agy-img', text: '改成看右下角圆角' })).toEqual({ updated: true });
        expect(queue.snapshot()[0]).toMatchObject({ key: 'k-agy-img', preview: '改成看右下角圆角' });
        const b1 = await queue.waitForMessagesAndGetAsString();
        expect(b1?.message).toBe('改成看右下角圆角' + note);

        // Editing text to empty string is allowed when attachmentNote exists (image-only delivery).
        expect(await f.handlers.get('queue-hold')!({ key: 'k-legacy-img' })).toEqual({ held: true });
        expect(await f.handlers.get('queue-edit')!({ key: 'k-legacy-img', text: '' })).toEqual({ updated: true });
        const b2 = await queue.waitForMessagesAndGetAsString();
        expect(b2?.message).toBe(note);

        // Text-only prompt still rejects empty text edit.
        expect(await f.handlers.get('queue-hold')!({ key: 'k-text-only' })).toEqual({ held: true });
        await expect(f.handlers.get('queue-edit')!({ key: 'k-text-only', text: '   ' })).rejects.toThrow(/non-empty/);
        expect(await f.handlers.get('queue-release')!({ key: 'k-text-only' })).toEqual({ released: true });
        const b3 = await queue.waitForMessagesAndGetAsString();
        expect(b3?.message).toBe('纯文本排队');
    });
});

describe('queue controls a runner can call itself', () => {
    it('steers by key with the same receipt and refusals as the RPC', async () => {
        const queue = new MessageQueue2<string>(m => m);
        const f = fakeClient();
        attachQueuePublisher(queue, f.client, 'batch');
        const steer = vi.fn(async () => ({ steered: true }));
        const controls = registerQueueControlHandlers(f.client, queue, { isBusy: () => true, interrupt: async () => {}, steer });
        queue.push('report text', 'm', undefined, { key: 'r1' });
        expect(await controls.steer('r1')).toEqual({ steered: true });
        expect(f.client.sendSessionEvent).toHaveBeenCalledWith({ type: 'queue-released', keys: ['r1'] });
        expect(await controls.steer('r1')).toEqual({ steered: false, reason: 'gone' });
        expect(await f.handlers.get('steer')!({ key: 'r1' })).toEqual({ steered: false, reason: 'gone' });
    });
    it('tells a worker report from ordinary prompts and from hub mail', () => {
        const queue = new MessageQueue2<string>(m => m);
        const report = ['[from your worker · MacMini · Codex · 【部署】Demo]', 'This is your worker session (W1) reporting.', '', '[report t1 · attempt 1 · done]', 'dispatch  d1', 'summary   ok'].join('\n');
        queue.push(report, 'm', undefined, { key: 'agent-mail-1' });
        queue.push('[from your worker · just a chat line, no report envelope]', 'm', undefined, { key: 'agent-mail-2' });
        queue.push('please review the report', 'm', undefined, { key: 'typed' });
        expect(queue.queue.map(item => isQueuedWorkerReport(item))).toEqual([true, false, false]);
    });
});

describe('bindQueuedReportConsumer', () => {
    const workerMail = (id: string, attempt: number, dispatch = 'd1') => [
        '[from your worker · MacMini · Codex · 【实机挂图】Demo]',
        'This is your worker session (W1) reporting.',
        '',
        `[report ${id} · attempt ${attempt} · blocked]`,
        `dispatch  ${dispatch}`,
        'summary   blocked on CUA',
    ].join('\n');

    it('releases a matching queued worker report in-turn without touching user prompts or other reports', () => {
        const queue = new MessageQueue2<string>(m => m);
        const f = fakeClient();
        attachQueuePublisher(queue, f.client, 'batch');
        const consume = bindQueuedReportConsumer(queue);

        queue.push('[report t1 · attempt 1 · blocked]\nsummary  user pasted quote', 'm', undefined, { key: 'user-msg-1' });
        queue.push(workerMail('t1', 1, 'd1'), 'm', undefined, { key: 'agent-mail-r1' });
        queue.push(workerMail('t2', 1, 'd2'), 'm', undefined, { key: 'agent-mail-r2' });

        expect(consume('t1', 1, 'd1')).toBe(1);
        expect(queue.snapshot().map(s => s.key)).toEqual(['user-msg-1', 'agent-mail-r2']);
        expect(f.client.sendSessionEvent).toHaveBeenCalledWith({ type: 'queue-released', keys: ['agent-mail-r1'] });
    });

    it('auto-releases a late-arriving echo for a report already reviewed in-turn', () => {
        const queue = new MessageQueue2<string>(m => m);
        const f = fakeClient();
        attachQueuePublisher(queue, f.client, 'batch');
        const consume = bindQueuedReportConsumer(queue);

        expect(consume('t1', 1, 'd1')).toBe(0);
        queue.push(workerMail('t1', 1, 'd1'), 'm', undefined, { key: 'agent-mail-late' });
        expect(queue.size()).toBe(0);
        expect(f.client.sendSessionEvent).toHaveBeenCalledWith({ type: 'queue-released', keys: ['agent-mail-late'] });

        // Attempt 2 is a distinct report and still queues normally.
        queue.push(workerMail('t1', 2, 'd1-retry'), 'm', undefined, { key: 'agent-mail-attempt2' });
        expect(queue.snapshot().map(s => s.key)).toEqual(['agent-mail-attempt2']);
    });

    it('takeBody returns the full queued report body losslessly while clearing the queue item, and does NOT suppress late mail on a miss (P2-2)', () => {
        const queue = new MessageQueue2<string>(m => m);
        const f = fakeClient();
        attachQueuePublisher(queue, f.client, 'batch');
        const consume = bindQueuedReportConsumer(queue);
        const fullMail = workerMail('t9', 1, 'd9');

        // Miss before mail arrives MUST NOT mark the report consumed!
        expect(consume.takeBody('t9', 1, 'd9')).toBeNull();
        queue.push(fullMail, 'm', undefined, { key: 'agent-mail-r9' });
        expect(queue.size()).toBe(1);

        // Once mail arrives, takeBody pops it losslessly and marks it consumed.
        expect(consume.takeBody('t9', 1, 'd9')).toBe(fullMail);
        expect(queue.size()).toBe(0);
        expect(consume.takeBody('t9', 1, 'd9')).toBeNull();
        // Duplicate late echo after takeBody succeeded IS suppressed.
        queue.push(fullMail, 'm', undefined, { key: 'agent-mail-r9-dup' });
        expect(queue.size()).toBe(0);
    });
});
