import { describe, expect, it, vi } from 'vitest';
vi.mock('@/utils/engineLoginContext', () => ({ engineLoginContext: () => ({ supported: true }) }));
vi.mock('@/ui/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
import { CodexAppServerClient } from './codexAppServerClient';

describe('Codex turn model routing', () => {
    it('does not issue turn/start for a ChatGPT model absent from the current account catalog', async () => {
        const client = new CodexAppServerClient();
        (client as any)._threadId = 'original';
        const request = vi.fn(async (method: string) => method === 'account/read' ? { account: { type: 'chatgpt' } }
            : method === 'model/list' ? { data: [{ model: 'gpt-6.1-sol' }] } : { turn: { id: 'turn' } });
        (client as any).request = request;
        await expect(client.sendTurn('work', { model: 'gpt-6.1', effort: 'medium' })).rejects.toThrow('gpt-6.1-sol');
        expect(request.mock.calls.map(call => call[0])).toEqual(['account/read', 'model/list']);
        await client.sendTurn('work', { model: 'gpt-6.1-sol', effort: 'medium' });
        expect(request).toHaveBeenLastCalledWith('turn/start', expect.objectContaining({ model: 'gpt-6.1-sol', effort: 'medium', threadId: 'original' }));
    });
});

describe('cold-start catalog timeouts', () => {
    function setup() {
        const client = new CodexAppServerClient();
        const calls: { method: string; id: number; params: unknown }[] = [];
        (client as any)._threadId = 'original';
        (client as any).process = { stdin: { writable: true, write: (line: string) => calls.push(JSON.parse(line)) } };
        const reply = (index: number, result: unknown) =>
            (client as any).handleLine(JSON.stringify({ id: calls[index].id, result }));
        return { calls, client, reply };
    }

    it('waits 30s and backs off 2s for each read, ignoring late replies and starting exactly once', async () => {
        vi.useFakeTimers();
        try {
            const { calls, client, reply } = setup();
            const sent = client.sendTurn('work', { model: 'gpt-6.1-sol' });
            for (const [i, method, result] of [
                [0, 'account/read', { account: { type: 'chatgpt' } }],
                [2, 'model/list', { data: [{ model: 'gpt-6.1-sol' }] }],
            ] as const) {
                await vi.advanceTimersByTimeAsync(29_999);
                expect(calls).toHaveLength(i + 1);
                expect(calls[i].method).toBe(method);
                await vi.advanceTimersByTimeAsync(1);
                reply(i, {});
                await vi.advanceTimersByTimeAsync(1_999);
                expect(calls).toHaveLength(i + 1);
                await vi.advanceTimersByTimeAsync(1);
                expect(calls[i + 1]).toMatchObject({ method, params: calls[i].params });
                reply(i + 1, result);
            }
            await vi.advanceTimersByTimeAsync(0);
            expect(calls.map(c => c.method)).toEqual(['account/read', 'account/read', 'model/list', 'model/list', 'turn/start']);
            reply(4, { turn: { id: 'one' } });
            await sent;
        } finally { vi.useRealTimers(); }
    });

    it('fails closed after the second deadline without a third read or a turn', async () => {
        vi.useFakeTimers();
        try {
            const { calls, client } = setup();
            const failed = expect(client.sendTurn('work', { model: 'gpt-6.1-sol' })).rejects.toThrow('账号模型目录');
            await vi.advanceTimersByTimeAsync(62_000);
            await failed;
            expect(calls.map(c => c.method)).toEqual(['account/read', 'account/read']);
        } finally { vi.useRealTimers(); }
    });

    it('does not retry explicit rejections', async () => {
        const { calls, client } = setup();
        const sent = client.sendTurn('work', { model: 'gpt-6.1-sol' });
        (client as any).handleLine(JSON.stringify({ id: calls[0].id, error: { message: 'unauthorized', code: 401 } }));
        await expect(sent).rejects.toThrow('账号模型目录');
        expect(calls).toHaveLength(1);
    });
});
