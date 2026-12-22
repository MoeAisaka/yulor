import { describe, it, expect } from 'vitest';
import { MessageQueue2 } from './MessageQueue2';
import { hashObject } from './deterministicJson';

describe('MessageQueue2', () => {
    it('should create a queue', () => {
        const queue = new MessageQueue2<string>(mode => mode);
        expect(queue.size()).toBe(0);
        expect(queue.isClosed()).toBe(false);
    });

    it('should push and retrieve messages with same mode', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        
        queue.push('message1', 'local');
        queue.push('message2', 'local');
        queue.push('message3', 'local');
        
        const result = await queue.waitForMessagesAndGetAsString();
        expect(result).not.toBeNull();
        expect(result?.message).toBe('message1\nmessage2\nmessage3');
        expect(result?.mode).toBe('local');
        expect(queue.size()).toBe(0);
    });

    it('should return only messages with same mode and keep others', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        
        queue.push('local1', 'local');
        queue.push('local2', 'local');
        queue.push('remote1', 'remote');
        queue.push('remote2', 'remote');
        
        // First call should return local messages
        const result1 = await queue.waitForMessagesAndGetAsString();
        expect(result1).not.toBeNull();
        expect(result1?.message).toBe('local1\nlocal2');
        expect(result1?.mode).toBe('local');
        expect(queue.size()).toBe(2); // remote messages still in queue
        
        // Second call should return remote messages
        const result2 = await queue.waitForMessagesAndGetAsString();
        expect(result2).not.toBeNull();
        expect(result2?.message).toBe('remote1\nremote2');
        expect(result2?.mode).toBe('remote');
        expect(queue.size()).toBe(0);
    });

    it('should handle complex mode objects', async () => {
        interface Mode {
            type: string;
            context?: string;
        }
        
        const queue = new MessageQueue2<Mode>(
            mode => `${mode.type}-${mode.context || 'default'}`
        );
        
        queue.push('message1', { type: 'local' });
        queue.push('message2', { type: 'local' });
        queue.push('message3', { type: 'local', context: 'test' });
        
        // First batch - same mode hash
        const result1 = await queue.waitForMessagesAndGetAsString();
        expect(result1).not.toBeNull();
        expect(result1?.message).toBe('message1\nmessage2');
        expect(result1?.mode).toEqual({ type: 'local' });
        
        // Second batch - different context
        const result2 = await queue.waitForMessagesAndGetAsString();
        expect(result2).not.toBeNull();
        expect(result2?.message).toBe('message3');
        expect(result2?.mode).toEqual({ type: 'local', context: 'test' });
    });

    it('should wait for messages when queue is empty', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        
        // Start waiting
        const waitPromise = queue.waitForMessagesAndGetAsString();
        
        // Push messages while waiting
        setTimeout(() => {
            queue.push('delayed1', 'local');
            queue.push('delayed2', 'local');
        }, 10);
        
        const result = await waitPromise;
        expect(result).not.toBeNull();
        expect(result?.message).toBe('delayed1\ndelayed2');
        expect(result?.mode).toBe('local');
    });

    it('should return null when waiting and queue closes', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        
        // Start waiting
        const waitPromise = queue.waitForMessagesAndGetAsString();
        
        // Close queue
        setTimeout(() => {
            queue.close();
        }, 10);
        
        const result = await waitPromise;
        expect(result).toBeNull();
    });

    it('should handle abort signal', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        const abortController = new AbortController();
        
        // Start waiting
        const waitPromise = queue.waitForMessagesAndGetAsString(abortController.signal);
        
        // Abort
        setTimeout(() => {
            abortController.abort();
        }, 10);
        
        const result = await waitPromise;
        expect(result).toBeNull();
    });

    it('should return null immediately if abort signal is already aborted', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        const abortController = new AbortController();
        
        // Abort before calling
        abortController.abort();
        
        const result = await queue.waitForMessagesAndGetAsString(abortController.signal);
        expect(result).toBeNull();
    });

    it('should handle abort signal with existing messages', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        const abortController = new AbortController();
        
        // Add messages
        queue.push('message1', 'local');
        
        // Should return messages even with abort signal
        const result = await queue.waitForMessagesAndGetAsString(abortController.signal);
        expect(result).not.toBeNull();
        expect(result?.message).toBe('message1');
    });

    it('should throw when pushing to closed queue', () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.close();
        
        expect(() => queue.push('message', 'local')).toThrow('Cannot push to closed queue');
    });

    it('should handle multiple waiting and pushing cycles', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        
        // First cycle
        queue.push('cycle1', 'mode1');
        const result1 = await queue.waitForMessagesAndGetAsString();
        expect(result1?.message).toBe('cycle1');
        expect(result1?.mode).toBe('mode1');
        
        // Second cycle with waiting
        const waitPromise = queue.waitForMessagesAndGetAsString();
        queue.push('cycle2', 'mode2');
        const result2 = await waitPromise;
        expect(result2?.message).toBe('cycle2');
        expect(result2?.mode).toBe('mode2');
        
        // Third cycle
        queue.push('cycle3-1', 'mode3');
        queue.push('cycle3-2', 'mode3');
        const result3 = await queue.waitForMessagesAndGetAsString();
        expect(result3?.message).toBe('cycle3-1\ncycle3-2');
        expect(result3?.mode).toBe('mode3');
    });

    it('should batch messages with enhanced mode hashing', async () => {
        
        interface EnhancedMode {
            permissionMode: string;
            model?: string;
            fallbackModel?: string;
            customSystemPrompt?: string;
            appendSystemPrompt?: string;
            allowedTools?: string[];
            disallowedTools?: string[];
        }
        
        const queue = new MessageQueue2<EnhancedMode>(mode => hashObject(mode));
        
        // Push messages with different enhanced mode combinations
        queue.push('message1', { permissionMode: 'default', model: 'sonnet' });
        queue.push('message2', { permissionMode: 'default', model: 'sonnet' }); // Same as message1
        queue.push('message3', { permissionMode: 'default', model: 'haiku' }); // Different model
        queue.push('message4', { permissionMode: 'default', fallbackModel: 'opus' }); // Different fallback model
        queue.push('message5', { permissionMode: 'default', customSystemPrompt: 'You are a helpful assistant' }); // Different system prompt
        queue.push('message6', { permissionMode: 'default', appendSystemPrompt: 'Be concise' }); // Different append prompt
        queue.push('message7', { permissionMode: 'default', allowedTools: ['Read', 'Write'] }); // Different allowed tools
        queue.push('message8', { permissionMode: 'default', disallowedTools: ['Bash'] }); // Different disallowed tools
        
        // First batch - same permission mode and model
        const result1 = await queue.waitForMessagesAndGetAsString();
        expect(result1).not.toBeNull();
        expect(result1?.message).toBe('message1\nmessage2');
        expect(result1?.mode).toEqual({ permissionMode: 'default', model: 'sonnet' });
        expect(queue.size()).toBe(6); // remaining messages in queue
        
        // Second batch - same permission mode, different model
        const result2 = await queue.waitForMessagesAndGetAsString();
        expect(result2).not.toBeNull();
        expect(result2?.message).toBe('message3');
        expect(result2?.mode).toEqual({ permissionMode: 'default', model: 'haiku' });
        expect(queue.size()).toBe(5); // remaining messages
        
        // Third batch - same permission mode, fallback model
        const result3 = await queue.waitForMessagesAndGetAsString();
        expect(result3).not.toBeNull();
        expect(result3?.message).toBe('message4');
        expect(result3?.mode).toEqual({ permissionMode: 'default', fallbackModel: 'opus' });
        expect(queue.size()).toBe(4); // remaining messages
        
        // Fourth batch - same permission mode, custom system prompt
        const result4 = await queue.waitForMessagesAndGetAsString();
        expect(result4).not.toBeNull();
        expect(result4?.message).toBe('message5');
        expect(result4?.mode).toEqual({ permissionMode: 'default', customSystemPrompt: 'You are a helpful assistant' });
        expect(queue.size()).toBe(3); // remaining messages
        
        // Fifth batch - same permission mode, append system prompt
        const result5 = await queue.waitForMessagesAndGetAsString();
        expect(result5).not.toBeNull();
        expect(result5?.message).toBe('message6');
        expect(result5?.mode).toEqual({ permissionMode: 'default', appendSystemPrompt: 'Be concise' });
        expect(queue.size()).toBe(2); // remaining messages
        
        // Sixth batch - same permission mode, allowed tools
        const result6 = await queue.waitForMessagesAndGetAsString();
        expect(result6).not.toBeNull();
        expect(result6?.message).toBe('message7');
        expect(result6?.mode).toEqual({ permissionMode: 'default', allowedTools: ['Read', 'Write'] });
        expect(queue.size()).toBe(1); // one message left
        
        // Seventh batch - same permission mode, disallowed tools
        const result7 = await queue.waitForMessagesAndGetAsString();
        expect(result7).not.toBeNull();
        expect(result7?.message).toBe('message8');
        expect(result7?.mode).toEqual({ permissionMode: 'default', disallowedTools: ['Bash'] });
        expect(queue.size()).toBe(0);
    });

    it('should handle null reset values properly', async () => {
        
        interface EnhancedMode {
            permissionMode: string;
            model?: string;
            customSystemPrompt?: string;
            allowedTools?: string[];
            disallowedTools?: string[];
        }
        
        const queue = new MessageQueue2<EnhancedMode>(mode => hashObject(mode));
        
        // Push messages with null reset behavior
        queue.push('message1', { permissionMode: 'default', model: 'sonnet' });
        queue.push('message2', { permissionMode: 'default', model: undefined }); // Reset
        queue.push('message3', { permissionMode: 'default', customSystemPrompt: 'You are helpful' });
        queue.push('message4', { permissionMode: 'default', customSystemPrompt: undefined }); // Reset
        queue.push('message5', { permissionMode: 'default', allowedTools: ['Read', 'Write'] });
        queue.push('message6', { permissionMode: 'default', allowedTools: undefined }); // Reset
        queue.push('message7', { permissionMode: 'default', disallowedTools: ['Bash'] });
        queue.push('message8', { permissionMode: 'default', disallowedTools: undefined }); // Reset
        
        // First batch - model set
        const result1 = await queue.waitForMessagesAndGetAsString();
        expect(result1).not.toBeNull();
        expect(result1?.message).toBe('message1');
        expect(result1?.mode).toEqual({ permissionMode: 'default', model: 'sonnet' });
        
        // Second batch - model reset (undefined)
        const result2 = await queue.waitForMessagesAndGetAsString();
        expect(result2).not.toBeNull();
        expect(result2?.message).toBe('message2');
        expect(result2?.mode).toEqual({ permissionMode: 'default' }); // No model field
        
        // Third batch - custom system prompt set
        const result3 = await queue.waitForMessagesAndGetAsString();
        expect(result3).not.toBeNull();
        expect(result3?.message).toBe('message3');
        expect(result3?.mode).toEqual({ permissionMode: 'default', customSystemPrompt: 'You are helpful' });
        
        // Fourth batch - custom system prompt reset (undefined)
        const result4 = await queue.waitForMessagesAndGetAsString();
        expect(result4).not.toBeNull();
        expect(result4?.message).toBe('message4');
        expect(result4?.mode).toEqual({ permissionMode: 'default' }); // No customSystemPrompt field
        
        // Fifth batch - allowed tools set
        const result5 = await queue.waitForMessagesAndGetAsString();
        expect(result5).not.toBeNull();
        expect(result5?.message).toBe('message5');
        expect(result5?.mode).toEqual({ permissionMode: 'default', allowedTools: ['Read', 'Write'] });
        
        // Sixth batch - allowed tools reset (undefined)
        const result6 = await queue.waitForMessagesAndGetAsString();
        expect(result6).not.toBeNull();
        expect(result6?.message).toBe('message6');
        expect(result6?.mode).toEqual({ permissionMode: 'default' }); // No allowedTools field
        
        // Seventh batch - disallowed tools set
        const result7 = await queue.waitForMessagesAndGetAsString();
        expect(result7).not.toBeNull();
        expect(result7?.message).toBe('message7');
        expect(result7?.mode).toEqual({ permissionMode: 'default', disallowedTools: ['Bash'] });
        
        // Eighth batch - disallowed tools reset (undefined)
        const result8 = await queue.waitForMessagesAndGetAsString();
        expect(result8).not.toBeNull();
        expect(result8?.message).toBe('message8');
        expect(result8?.mode).toEqual({ permissionMode: 'default' }); // No disallowedTools field
        
        expect(queue.size()).toBe(0);
    });

    it('should notify waiter immediately when message is pushed', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        
        let resolved = false;
        const waitPromise = queue.waitForMessagesAndGetAsString().then(result => {
            resolved = true;
            return result;
        });
        
        // Should not be resolved yet
        expect(resolved).toBe(false);
        
        // Push message
        queue.push('immediate', 'local');
        
        // Give a tiny bit of time for promise to resolve
        await new Promise(resolve => setTimeout(resolve, 0));
        
        expect(resolved).toBe(true);
        const result = await waitPromise;
        expect(result?.message).toBe('immediate');
    });

    it('should batch messages pushed with pushImmediate normally', async () => {
        const queue = new MessageQueue2<{ type: string }>((mode) => mode.type);
        
        // Add some regular messages
        queue.push('message1', { type: 'A' });
        queue.push('message2', { type: 'A' });
        
        // Add an immediate message (does not clear or isolate)
        queue.pushImmediate('immediate', { type: 'A' });
        
        // Add more messages after
        queue.push('message3', { type: 'A' });
        queue.push('message4', { type: 'A' });
        
        // All messages should be batched together since they have the same mode
        const batch1 = await queue.waitForMessagesAndGetAsString();
        expect(batch1?.message).toBe('message1\nmessage2\nimmediate\nmessage3\nmessage4');
        expect(batch1?.mode.type).toBe('A');
    });

    it('should isolate messages pushed with pushIsolateAndClear', async () => {
        const queue = new MessageQueue2<{ type: string }>((mode) => mode.type);
        
        // Add some regular messages
        queue.push('message1', { type: 'A' });
        queue.push('message2', { type: 'A' });
        
        // Add an isolated message that clears the queue
        queue.pushIsolateAndClear('isolated', { type: 'A' });
        
        // Add more messages after
        queue.push('message3', { type: 'A' });
        queue.push('message4', { type: 'A' });
        
        // First batch should only contain the isolated message
        const batch1 = await queue.waitForMessagesAndGetAsString();
        expect(batch1?.message).toBe('isolated');
        expect(batch1?.mode.type).toBe('A');
        
        // Second batch should contain the messages added after
        const batch2 = await queue.waitForMessagesAndGetAsString();
        expect(batch2?.message).toBe('message3\nmessage4');
        expect(batch2?.mode.type).toBe('A');
    });

    it('pushIsolated does not clear pending messages and prevents batching', async () => {
        const queue = new MessageQueue2<{ type: string }>((mode) => mode.type);

        queue.push('first prompt', { type: 'A' });
        queue.pushIsolated('isolated command', { type: 'A' });
        queue.push('next prompt', { type: 'A' });

        expect(await queue.waitForMessagesAndGetAsString()).toMatchObject({
            message: 'first prompt',
            isolate: false,
        });

        expect(await queue.waitForMessagesAndGetAsString()).toMatchObject({
            message: 'isolated command',
            isolate: true,
        });

        expect(await queue.waitForMessagesAndGetAsString()).toMatchObject({
            message: 'next prompt',
            isolate: false,
        });
    });

    it('pushIsolated notifies waiters', async () => {
        const queue = new MessageQueue2<{ type: string }>((mode) => mode.type);
        const pending = queue.waitForMessagesAndGetAsString();

        queue.pushIsolated('/goal clear', { type: 'A' });

        await expect(pending).resolves.toMatchObject({
            message: '/goal clear',
            isolate: true,
        });
    });

    it('pushIsolated keeps attachments with the isolated message', async () => {
        const queue = new MessageQueue2<{ type: string }>((mode) => mode.type);
        const attachments = [
            {
                data: new Uint8Array([1, 2, 3]),
                mimeType: 'image/png',
                name: 'screenshot.png',
            },
        ];

        queue.push('first prompt', { type: 'A' });
        queue.pushIsolated('isolated command', { type: 'A' }, attachments);
        queue.push('next prompt', { type: 'A' });

        await queue.waitForMessagesAndGetAsString();

        expect(await queue.waitForMessagesAndGetAsString()).toMatchObject({
            message: 'isolated command',
            isolate: true,
            attachments,
        });
    });

    it('should stop batching when hitting isolated message', async () => {
        const queue = new MessageQueue2<{ type: string }>((mode) => mode.type);
        
        // Add regular messages
        queue.push('message1', { type: 'A' });
        queue.push('message2', { type: 'A' });
        
        // Manually add an isolated message without clearing (simulating edge case)
        queue.queue.push({
            key: 'manual',
            createdAt: Date.now(),
            message: 'isolated',
            mode: { type: 'A' },
            modeHash: 'A',
            isolate: true
        });
        
        // Add more regular messages
        queue.push('message3', { type: 'A' });
        
        // First batch should contain regular messages until the isolated one
        const batch1 = await queue.waitForMessagesAndGetAsString();
        expect(batch1?.message).toBe('message1\nmessage2');
        expect(batch1?.mode.type).toBe('A');
        
        // Second batch should only contain the isolated message
        const batch2 = await queue.waitForMessagesAndGetAsString();
        expect(batch2?.message).toBe('isolated');
        expect(batch2?.mode.type).toBe('A');
        
        // Third batch should contain messages after the isolated one
        const batch3 = await queue.waitForMessagesAndGetAsString();
        expect(batch3?.message).toBe('message3');
        expect(batch3?.mode.type).toBe('A');
    });

    it('should differentiate between pushImmediate and pushIsolateAndClear behavior', async () => {
        const queue = new MessageQueue2<{ type: string }>((mode) => mode.type);
        
        // Test pushImmediate behavior - does NOT clear queue
        queue.push('before1', { type: 'A' });
        queue.push('before2', { type: 'A' });
        queue.pushImmediate('immediate', { type: 'A' });
        queue.push('after', { type: 'A' });
        
        // All should be batched together
        const batch1 = await queue.waitForMessagesAndGetAsString();
        expect(batch1?.message).toBe('before1\nbefore2\nimmediate\nafter');
        expect(batch1?.mode.type).toBe('A');
        
        // Test pushIsolateAndClear behavior - DOES clear queue and isolate
        queue.push('will-be-cleared1', { type: 'B' });
        queue.push('will-be-cleared2', { type: 'B' });
        queue.pushIsolateAndClear('isolated', { type: 'B' });
        queue.push('after-isolated', { type: 'B' });
        
        // First batch should only be the isolated message
        const batch2 = await queue.waitForMessagesAndGetAsString();
        expect(batch2?.message).toBe('isolated');
        expect(batch2?.mode.type).toBe('B');
        
        // Second batch should be the message added after
        const batch3 = await queue.waitForMessagesAndGetAsString();
        expect(batch3?.message).toBe('after-isolated');
        expect(batch3?.mode.type).toBe('B');
    });
});

describe('MessageQueue2 queue control', () => {
    it('keeps the caller key and mints one otherwise', () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.push('a', 'm', undefined, { key: 'app-1' });
        queue.push('b', 'm');
        const snap = queue.snapshot();
        expect(snap[0].key).toBe('app-1');
        expect(snap[1].key).toMatch(/[0-9a-f-]{36}/);
        expect(snap.map(s => s.preview)).toEqual(['a', 'b']);
    });

    it('previews are one line and capped', () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.push('first line\n\n  second   line ' + 'x'.repeat(200), 'm');
        const [item] = queue.snapshot();
        expect(item.preview).not.toContain('\n');
        expect(item.preview.startsWith('first line second line')).toBe(true);
        expect(item.preview.length).toBe(120);
        expect(item.preview.endsWith('…')).toBe(true);
    });

    it('removeByKey drops only that message', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.push('a', 'm', undefined, { key: 'ka' });
        queue.push('b', 'm', undefined, { key: 'kb' });
        queue.push('c', 'm', undefined, { key: 'kc' });
        expect(queue.removeByKey('kb')).toBe(true);
        expect(queue.removeByKey('kb')).toBe(false);
        const result = await queue.waitForMessagesAndGetAsString();
        expect(result?.message).toBe('a\nc');
    });

    it('promote moves a message to the front', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.push('a', 'm', undefined, { key: 'ka' });
        queue.push('b', 'm', undefined, { key: 'kb' });
        queue.push('c', 'm', undefined, { key: 'kc' });
        expect(queue.promote('kc')).toBe(true);
        expect(queue.promote('missing')).toBe(false);
        expect(queue.snapshot().map(s => s.key)).toEqual(['kc', 'ka', 'kb']);
    });

    it('unshift carries attachments and a key', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.push('a', 'm');
        const att = { data: new Uint8Array([1]), mimeType: 'image/png', name: 'x.png' };
        queue.unshift('urgent', 'm', [att], { key: 'ku' });
        expect(queue.snapshot()[0].key).toBe('ku');
        const result = await queue.waitForMessagesAndGetAsString();
        expect(result?.message).toBe('urgent\na');
        expect(result?.attachments).toEqual([att]);
    });

    it('sequential mode hands out one message per batch', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.setQueueMode('sequential');
        queue.push('a', 'm');
        queue.push('b', 'm');
        expect((await queue.waitForMessagesAndGetAsString())?.message).toBe('a');
        expect(queue.size()).toBe(1);
        expect((await queue.waitForMessagesAndGetAsString())?.message).toBe('b');
        queue.setQueueMode('batch');
        queue.push('c', 'm');
        queue.push('d', 'm');
        expect((await queue.waitForMessagesAndGetAsString())?.message).toBe('c\nd');
    });

    it('onChange fires on every mutation with the current snapshot', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        const seen: string[][] = [];
        queue.setOnChange(snap => seen.push(snap.map(s => s.key)));
        queue.push('a', 'm', undefined, { key: 'ka' });
        queue.push('b', 'm', undefined, { key: 'kb' });
        queue.promote('kb');
        queue.removeByKey('ka');
        await queue.waitForMessagesAndGetAsString();
        queue.reset(); // empty: no extra event
        expect(seen).toEqual([['ka'], ['ka', 'kb'], ['kb', 'ka'], ['kb'], []]);
    });
});

describe('MessageQueue2 takeByKey / restore', () => {
    it('lifts a message out and puts it back where it was', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.push('a', 'm', undefined, { key: 'ka' });
        queue.push('b', 'm', undefined, { key: 'kb' });
        queue.push('c', 'm', undefined, { key: 'kc' });
        const taken = queue.takeByKey('kb');
        expect(taken?.index).toBe(1);
        expect(taken?.message).toBe('b');
        expect(queue.snapshot().map(s => s.key)).toEqual(['ka', 'kc']);
        queue.restore(taken!);
        expect(queue.snapshot().map(s => s.key)).toEqual(['ka', 'kb', 'kc']);
        const result = await queue.waitForMessagesAndGetAsString();
        expect(result?.message).toBe('a\nb\nc');
    });

    it('restores at the end when the queue shrank meanwhile', () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.push('a', 'm', undefined, { key: 'ka' });
        queue.push('b', 'm', undefined, { key: 'kb' });
        const taken = queue.takeByKey('kb')!;
        queue.removeByKey('ka');
        queue.restore(taken);
        expect(queue.snapshot().map(s => s.key)).toEqual(['kb']);
    });

    it('returns null for a key that is not waiting', () => {
        const queue = new MessageQueue2<string>(mode => mode);
        expect(queue.takeByKey('nope')).toBeNull();
    });
});


describe('native turn consumption pause', () => {
    it('retains arrivals and emits no release until the native turn is idle', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        const released: string[][] = [];
        queue.setLifecycleHandlers(keys => released.push(keys), () => {});
        let resolved = false;
        const next = queue.waitForMessagesAndGetAsString().then(batch => { resolved = true; return batch; });
        queue.setConsumptionPaused(true);
        queue.push('next user reply', 'same', undefined, { key: 'q-native' });
        await new Promise(resolve => setImmediate(resolve));
        expect(resolved).toBe(false);
        expect(queue.snapshot().map(item => item.key)).toEqual(['q-native']);
        expect(released).toEqual([]);
        queue.setConsumptionPaused(false);
        expect((await next)?.message).toBe('next user reply');
        expect(released).toEqual([['q-native']]);
    });

    it('rechecks native readiness after asynchronous admission', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        let admit!: (value: boolean) => void;
        queue.setExecutionGuard(() => new Promise(resolve => { admit = resolve; }));
        const released: string[][] = [];
        queue.setLifecycleHandlers(keys => released.push(keys), () => {});
        queue.push('next', 'same', undefined, { key: 'q-race' });
        const next = queue.waitForMessagesAndGetAsString();
        queue.setConsumptionPaused(true);
        admit(true);
        await new Promise(resolve => setImmediate(resolve));
        expect(queue.snapshot().map(item => item.key)).toEqual(['q-race']);
        expect(released).toEqual([]);
        queue.setExecutionGuard(async () => true);
        queue.setConsumptionPaused(false);
        expect((await next)?.message).toBe('next');
        expect(released).toEqual([['q-race']]);
    });

    it.each(['abort', 'close'])('unblocks a paused consumer on %s without consuming input', async action => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.setConsumptionPaused(true);
        queue.push('retained', 'same', undefined, { key: 'q-retained' });
        const controller = new AbortController();
        const next = queue.waitForMessagesAndGetAsString(controller.signal);
        if (action === 'abort') controller.abort(); else queue.close();
        expect(await next).toBeNull();
        expect(queue.snapshot().map(item => item.key)).toEqual(['q-retained']);
    });
});

describe('coalesceKey deduplication for repeated automated reminders', () => {
    it('replaces an existing waiting entry in place and emits discard for the superseded key', () => {
        const queue = new MessageQueue2<string>(mode => mode);
        const discarded: string[][] = [];
        queue.setLifecycleHandlers(() => {}, keys => discarded.push(keys));

        queue.push('human first', 'same', undefined, { key: 'h-1' });
        queue.push('routine run 1', 'same', undefined, { key: 'r-1', coalesceKey: 'routine:rt-1' });
        queue.push('human second', 'same', undefined, { key: 'h-2' });
        queue.push('routine run 2', 'same', undefined, { key: 'r-2', coalesceKey: 'routine:rt-1' });
        queue.push('routine run 3', 'same', undefined, { key: 'r-3', coalesceKey: 'routine:rt-1' });

        expect(queue.snapshot().map(item => ({ key: item.key, preview: item.preview, coalesceKey: item.coalesceKey }))).toEqual([
            { key: 'h-1', preview: 'human first', coalesceKey: undefined },
            { key: 'r-3', preview: 'routine run 3', coalesceKey: 'routine:rt-1' },
            { key: 'h-2', preview: 'human second', coalesceKey: undefined },
        ]);
        expect(discarded).toEqual([['r-1'], ['r-2']]);
    });

    it('preserves an entry held for editing and discards the redundant incoming reminder', () => {
        const queue = new MessageQueue2<string>(mode => mode);
        const discarded: string[][] = [];
        queue.setLifecycleHandlers(() => {}, keys => discarded.push(keys));

        queue.push('routine run 1', 'same', undefined, { key: 'r-1', coalesceKey: 'routine:rt-edit' });
        expect(queue.holdForEdit('r-1')).toBe(true);
        queue.push('routine run 2', 'same', undefined, { key: 'r-2', coalesceKey: 'routine:rt-edit' });

        expect(queue.snapshot().map(item => ({ key: item.key, preview: item.preview, editing: item.editing }))).toEqual([
            { key: 'r-1', preview: 'routine run 1', editing: true },
        ]);
        expect(discarded).toEqual([['r-2']]);
    });

    it('never coalesces ordinary human prompts or distinct routine keys', () => {
        const queue = new MessageQueue2<string>(mode => mode);
        const discarded: string[][] = [];
        queue.setLifecycleHandlers(() => {}, keys => discarded.push(keys));

        queue.push('continue', 'same', undefined, { key: 'u-1' });
        queue.push('continue', 'same', undefined, { key: 'u-2' });
        queue.push('patrol A', 'same', undefined, { key: 'ra-1', coalesceKey: 'routine:a' });
        queue.push('patrol B', 'same', undefined, { key: 'rb-1', coalesceKey: 'routine:b' });

        expect(queue.snapshot().map(item => item.key)).toEqual(['u-1', 'u-2', 'ra-1', 'rb-1']);
        expect(discarded).toEqual([]);
    });
});
