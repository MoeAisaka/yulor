import { describe, expect, it, vi } from 'vitest';
import type { Server, Socket } from 'socket.io';
import { MIGRATION_TRANSFER_RPC_TIMEOUT_MS, SESSION_START_RPC_TIMEOUT_MS } from 'lmc-wire';
import { createRpcCallBucket, RPC_CALL_BUCKET_CAPACITY, rpcHandler, selectRpcTarget } from './rpcHandler';

/**
 * Minimal in-memory stand-ins for Socket.IO: one fake socket per connection
 * and an io whose fetchSockets() returns "remote" views of the current room
 * members (sharing `data`, as the cluster adapter serializes it at fetch time).
 */
type Handler = (...args: any[]) => unknown;

interface FakeSocket {
    id: string;
    data: Record<string, any>;
    rooms: Set<string>;
    handlers: Map<string, Handler>;
    emitted: Array<[string, unknown]>;
    ack: ReturnType<typeof vi.fn>;
}

function createWorld() {
    const sockets = new Map<string, FakeSocket>();
    const remoteLeaves: Array<{ id: string; room: string }> = [];
    const observedTimeouts: Array<{ id: string; timeoutMs: number }> = [];
    const remoteView = (s: FakeSocket) => ({
        id: s.id,
        data: s.data,
        leave: (room: string) => { remoteLeaves.push({ id: s.id, room }); s.rooms.delete(room); },
        timeout: (timeoutMs: number) => {
            observedTimeouts.push({ id: s.id, timeoutMs });
            return { emitWithAck: s.ack };
        },
    });
    const io = {
        in: (room: string) => ({
            timeout: () => ({
                fetchSockets: async () => [...sockets.values()].filter((s) => s.rooms.has(room)).map(remoteView),
            }),
        }),
    } as unknown as Server;

    const connect = (id: string, userId = 'user-1'): FakeSocket => {
        const fake: FakeSocket = {
            id,
            data: {},
            rooms: new Set(),
            handlers: new Map(),
            emitted: [],
            ack: vi.fn(async () => `handled-by-${id}`),
        };
        const socket = {
            id,
            data: fake.data,
            on: (event: string, handler: Handler) => { fake.handlers.set(event, handler); },
            join: (room: string) => { fake.rooms.add(room); },
            leave: (room: string) => { fake.rooms.delete(room); },
            emit: (event: string, payload: unknown) => { fake.emitted.push([event, payload]); },
        } as unknown as Socket;
        sockets.set(id, fake);
        rpcHandler(userId, socket, io);
        return fake;
    };

    return { connect, remoteLeaves, observedTimeouts };
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

describe('rpc-register stale socket eviction', () => {
    const method = 'machine-1:spawn-happy-session';
    const room = `rpc:user-1:${method}`;

    it('evicts the older socket when the same method is re-registered by a reconnected daemon', async () => {
        const { connect, remoteLeaves } = createWorld();
        const stale = connect('stale');
        const fresh = connect('fresh');

        stale.handlers.get('rpc-register')!({ method });
        await flush();
        expect(stale.rooms.has(room)).toBe(true);

        fresh.handlers.get('rpc-register')!({ method });
        await flush();

        expect(fresh.data.rpcRegisteredAt[method]).toBeGreaterThan(stale.data.rpcRegisteredAt[method]);
        expect(remoteLeaves).toEqual([{ id: 'stale', room }]);
        expect(stale.rooms.has(room)).toBe(false);
        expect(fresh.rooms.has(room)).toBe(true);
        expect(fresh.emitted).toContainEqual(['rpc-registered', { method }]);
    });

    it('never evicts a socket that registered after us', async () => {
        const { connect, remoteLeaves } = createWorld();
        const older = connect('older');
        const newer = connect('newer');

        // Both registrations land before either async eviction runs, so the
        // older socket's eviction pass sees the newer one in the room.
        older.handlers.get('rpc-register')!({ method });
        newer.handlers.get('rpc-register')!({ method });
        await flush();

        expect(newer.rooms.has(room)).toBe(true);
        expect(remoteLeaves).toEqual([{ id: 'older', room }]);
    });

    it('leaves other methods and the registering socket untouched', async () => {
        const { connect, remoteLeaves } = createWorld();
        const a = connect('a');
        const b = connect('b');
        a.handlers.get('rpc-register')!({ method: 'machine-1:bash' });
        b.handlers.get('rpc-register')!({ method: 'machine-2:bash' });
        a.handlers.get('rpc-register')!({ method: 'machine-1:bash' });
        await flush();

        expect(remoteLeaves).toEqual([]);
        expect(a.rooms.has('rpc:user-1:machine-1:bash')).toBe(true);
        expect(b.rooms.has('rpc:user-1:machine-2:bash')).toBe(true);
    });

    it('forgets the registration order on unregister', async () => {
        const { connect } = createWorld();
        const a = connect('a');
        a.handlers.get('rpc-register')!({ method });
        a.handlers.get('rpc-unregister')!({ method });
        expect(a.data.rpcRegisteredAt[method]).toBeUndefined();
        expect(a.rooms.has(room)).toBe(false);
    });
});

describe('rpc-call target selection', () => {
    const method = 'machine-1:bash';

    it('dispatches to the newest registered socket when several share the room', async () => {
        const { connect } = createWorld();
        const stale = connect('stale');
        const fresh = connect('fresh');
        const caller = connect('caller');
        stale.handlers.get('rpc-register')!({ method });
        fresh.handlers.get('rpc-register')!({ method });
        // Put the stale socket back into the room, as if its eviction had not
        // propagated yet, and list it last so `targets[0]`-style routing would
        // be wrong in either order.
        stale.rooms.add(`rpc:user-1:${method}`);

        const callback = vi.fn();
        await caller.handlers.get('rpc-call')!({ method, params: 'p' }, callback);

        expect(fresh.ack).toHaveBeenCalledWith('rpc-request', { method, params: 'p' });
        expect(stale.ack).not.toHaveBeenCalled();
        expect(callback).toHaveBeenCalledWith({ ok: true, result: 'handled-by-fresh' });
    });

    it('still rejects a call whose only target is the caller itself', async () => {
        const { connect } = createWorld();
        const self = connect('self');
        self.handlers.get('rpc-register')!({ method });

        const callback = vi.fn();
        await self.handlers.get('rpc-call')!({ method, params: null }, callback);

        expect(self.ack).not.toHaveBeenCalled();
        expect(callback).toHaveBeenCalledWith({ ok: false, error: 'Cannot call RPC on the same socket' });
    });

    it('applies dedicated timeout budgets for migration transfer, session startup, and ordinary RPCs', async () => {
        const { connect, observedTimeouts } = createWorld();
        const daemon = connect('daemon');
        const caller = connect('caller');
        const methods = [
            'machine-1:export-migration-session',
            'machine-1:adopt-session',
            'machine-1:spawn-lmc-session',
            'machine-1:bash',
        ];
        for (const m of methods) daemon.handlers.get('rpc-register')!({ method: m });
        await flush();

        for (const m of methods) {
            const cb = vi.fn();
            await caller.handlers.get('rpc-call')!({ method: m, params: {} }, cb);
            expect(cb).toHaveBeenCalledWith({ ok: true, result: 'handled-by-daemon' });
        }

        expect(observedTimeouts.map((entry) => entry.timeoutMs)).toEqual([
            MIGRATION_TRANSFER_RPC_TIMEOUT_MS,
            MIGRATION_TRANSFER_RPC_TIMEOUT_MS,
            SESSION_START_RPC_TIMEOUT_MS,
            30_000,
        ]);
    });
});

describe('selectRpcTarget', () => {
    const method = 'm';
    const at = (id: string, seq?: number) => ({ id, data: seq === undefined ? {} : { rpcRegisteredAt: { [method]: seq } } });

    it('picks the highest registration sequence', () => {
        expect(selectRpcTarget([at('a', 5), at('b', 9), at('c', 7)], method, 'x')?.id).toBe('b');
    });

    it('breaks ties toward the last element and treats unstamped sockets as oldest', () => {
        expect(selectRpcTarget([at('a', 3), at('b', 3)], method, 'x')?.id).toBe('b');
        expect(selectRpcTarget([at('a'), at('b')], method, 'x')?.id).toBe('b');
        expect(selectRpcTarget([at('a', 1), at('b')], method, 'x')?.id).toBe('a');
    });

    it('prefers other sockets over the caller even when the caller is newest', () => {
        expect(selectRpcTarget([at('a', 1), at('caller', 99)], method, 'caller')?.id).toBe('a');
        expect(selectRpcTarget([at('caller', 99)], method, 'caller')?.id).toBe('caller');
    });

    it('returns undefined for an empty room', () => {
        expect(selectRpcTarget([], method, 'x')).toBeUndefined();
    });
});

describe('rpc-call per-socket token bucket', () => {
    it('allows 600 calls per 10s burst, refills over time, and never throws on exhaustion', () => {
        let now = 1_000_000;
        const bucket = createRpcCallBucket(RPC_CALL_BUCKET_CAPACITY, 10_000, () => now);
        for (let i = 0; i < RPC_CALL_BUCKET_CAPACITY; i += 1) expect(bucket.take()).toBe(true);
        expect(bucket.take()).toBe(false);
        now += 1_000; // 1s refills 60 calls.
        for (let i = 0; i < 60; i += 1) expect(bucket.take()).toBe(true);
        expect(bucket.take()).toBe(false);
        now += 60_000; // Never refills above capacity.
        for (let i = 0; i < RPC_CALL_BUCKET_CAPACITY; i += 1) expect(bucket.take()).toBe(true);
        expect(bucket.take()).toBe(false);
    });

    it('answers a flooding socket with a clean error callback, per socket only', async () => {
        const { connect } = createWorld();
        const daemon = connect('daemon');
        daemon.handlers.get('rpc-register')!({ method: 'machine-1:bash' });
        await flush();
        const flooder = connect('flooder');
        const results: any[] = [];
        for (let i = 0; i < RPC_CALL_BUCKET_CAPACITY + 5; i += 1) {
            await flooder.handlers.get('rpc-call')!({ method: 'machine-1:bash', params: {} }, (r: any) => results.push(r));
        }
        const limited = results.filter((r) => r.ok === false && /too many rpc calls/i.test(r.error));
        // Wall-clock refill during the loop may return a token or two on a slow machine.
        expect(limited.length).toBeGreaterThanOrEqual(1);
        expect(limited.length).toBeLessThanOrEqual(5);
        expect(results.slice(0, RPC_CALL_BUCKET_CAPACITY).every((r) => r.ok === true)).toBe(true);
        // A different socket of the same user keeps its own budget.
        const other = connect('other');
        const res = await new Promise<any>((resolve) => { void other.handlers.get('rpc-call')!({ method: 'machine-1:bash', params: {} }, resolve); });
        expect(res.ok).toBe(true);
    });
});
