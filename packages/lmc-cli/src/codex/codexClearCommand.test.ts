import { describe, expect, it, vi } from 'vitest';

import { codexMessageRouting, enqueueCodexUserText } from './codexClearCommand';

describe('enqueueCodexUserText', () => {
    it('queues group prompts even during an active handoff or with a legacy sender', () => {
        for (const intent of [undefined, 'steer', 'interrupt', 'queue']) {
            expect(codexMessageRouting(false, 'report', { sentFrom: 'dingtalk-group', intent }).intent).toBe('queue');
        }
        expect(codexMessageRouting(false, 'report', { sentFrom: 'dingtalk-dm' }).intent).toBeUndefined();
    });

    it('isolates a new assignment even when a busy worker would normally steer', () => {
        const text = '<happy-system>header</happy-system>\n[from your hub · team]\norigin\n\n[task next · attempt 1]\ndispatch  b\ngoal  test\nacceptance  ok';
        const route = codexMessageRouting(true, text, { intent: 'steer' });
        expect(route).toEqual({ intent: 'queue', taskMail: true });
        const queue = { push: vi.fn(), pushIsolated: vi.fn(), pushIsolateAndClear: vi.fn() };
        enqueueCodexUserText({ text, mode: {}, queue, isolate: route.taskMail });
        expect(queue.pushIsolated).toHaveBeenCalledOnce();
        expect(codexMessageRouting(true, 'clarification', { intent: 'steer' }).intent).toBe('steer');
        expect(codexMessageRouting(false, text, { intent: 'interrupt' }).intent).toBe('interrupt');
    });

    it('queues /clear in isolation instead of batching it into a model prompt', () => {
        const mode = { permissionMode: 'default' as const };
        const queue = {
            push: vi.fn(),
            pushIsolateAndClear: vi.fn(),
        };

        const result = enqueueCodexUserText({
            text: '  /clear  ',
            mode,
            queue,
        });

        expect(result).toBe('clear');
        expect(queue.pushIsolateAndClear).toHaveBeenCalledWith('  /clear  ', mode, undefined, { key: undefined });
        expect(queue.push).not.toHaveBeenCalled();
    });

    it('passes attachments to normal queued messages', () => {
        const mode = { permissionMode: 'default' as const };
        const attachments = [{
            data: new Uint8Array([1, 2, 3]),
            mimeType: 'image/png',
            name: 'screen.png',
        }];
        const queue = {
            push: vi.fn(),
            pushIsolateAndClear: vi.fn(),
        };

        const result = enqueueCodexUserText({
            text: 'inspect this image',
            mode,
            queue,
            attachments,
        });

        expect(result).toBe('queued');
        expect(queue.push).toHaveBeenCalledWith('inspect this image', mode, attachments, { key: undefined });
        expect(queue.pushIsolateAndClear).not.toHaveBeenCalled();
    });

    it('passes attachments to isolated clear messages', () => {
        const mode = { permissionMode: 'default' as const };
        const attachments = [{
            data: new Uint8Array([4, 5, 6]),
            mimeType: 'image/jpeg',
            name: 'photo.jpg',
        }];
        const queue = {
            push: vi.fn(),
            pushIsolateAndClear: vi.fn(),
        };

        const result = enqueueCodexUserText({
            text: '/clear',
            mode,
            queue,
            attachments,
        });

        expect(result).toBe('clear');
        expect(queue.pushIsolateAndClear).toHaveBeenCalledWith('/clear', mode, attachments, { key: undefined });
        expect(queue.push).not.toHaveBeenCalled();
    });
});

describe('enqueueCodexUserText key', () => {
    it('hands the app localKey to the queue as the entry key', () => {
        const queue = { push: vi.fn(), pushIsolateAndClear: vi.fn() };
        enqueueCodexUserText({ text: 'hi', mode: 'm', queue, key: 'local-1' });
        expect(queue.push).toHaveBeenCalledWith('hi', 'm', undefined, { key: 'local-1' });
    });
});
