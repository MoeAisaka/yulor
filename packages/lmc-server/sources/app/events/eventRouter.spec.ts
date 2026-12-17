import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Server } from 'socket.io';

const notifySharedSessionMock = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lmc/access/sessionNotifications', () => ({
    notifySharedSession: notifySharedSessionMock,
}));

import { eventRouter, buildSessionActivityEphemeral } from './eventRouter';

// hasActiveUiClient only touches `io.in(room).timeout(ms).fetchSockets()`, so a
// tiny stub is enough — it ignores the room and returns the provided sockets.
function stubIo(sockets: Array<{ data: Record<string, unknown> }>): Server {
    const room = { timeout: () => room, fetchSockets: async () => sockets };
    const emit = vi.fn();
    return {
        in: () => room,
        to: () => ({ emit }),
    } as unknown as Server;
}

function socket(clientType: string | undefined, appState?: string): { data: Record<string, unknown> } {
    const data: Record<string, unknown> = {};
    if (clientType !== undefined) data.clientType = clientType;
    if (appState !== undefined) data.appState = appState;
    return { data };
}

describe('EventRouter.hasActiveUiClient', () => {
    it('counts a foreground UI client as present', async () => {
        eventRouter.init(stubIo([socket('user-scoped', 'active')]));
        expect(await eventRouter.hasActiveUiClient('u1')).toBe(true);
    });

    it('does not count a backgrounded UI client', async () => {
        eventRouter.init(stubIo([socket('user-scoped', 'background')]));
        expect(await eventRouter.hasActiveUiClient('u1')).toBe(false);
    });

    it('ignores coding-session sockets, which never report app-state', async () => {
        // A running coding session is connected for the whole session and is the
        // agent, not the user. Counting it meant a session suppressed its own push.
        eventRouter.init(stubIo([socket('session-scoped'), socket('session-scoped')]));
        expect(await eventRouter.hasActiveUiClient('u1')).toBe(false);
    });

    it('ignores the daemon socket', async () => {
        eventRouter.init(stubIo([socket('machine-scoped')]));
        expect(await eventRouter.hasActiveUiClient('u1')).toBe(false);
    });

    it('treats a UI client that never reported app-state as unknown, not present', async () => {
        // Presence must be proven. Assuming it here is what silenced old clients.
        eventRouter.init(stubIo([socket('user-scoped')]));
        expect(await eventRouter.hasActiveUiClient('u1')).toBe(false);
    });

    it('treats a socket without a clientType as unknown, not present', async () => {
        eventRouter.init(stubIo([socket(undefined, 'active')]));
        expect(await eventRouter.hasActiveUiClient('u1')).toBe(false);
    });

    it('sends when the phone is backgrounded while coding sessions are live', async () => {
        // The exact regression: phone backgrounded, sessions still connected.
        // This is precisely when the user wants the push.
        eventRouter.init(stubIo([
            socket('session-scoped'),
            socket('session-scoped'),
            socket('machine-scoped'),
            socket('user-scoped', 'background'),
        ]));
        expect(await eventRouter.hasActiveUiClient('u1')).toBe(false);
    });

    it('suppresses when any UI client is foreground, even alongside sessions', async () => {
        eventRouter.init(stubIo([
            socket('session-scoped'),
            socket('user-scoped', 'background'),
            socket('user-scoped', 'active'),
        ]));
        expect(await eventRouter.hasActiveUiClient('u1')).toBe(true);
    });

    it('sends when nothing is connected', async () => {
        eventRouter.init(stubIo([]));
        expect(await eventRouter.hasActiveUiClient('u1')).toBe(false);
    });
});

describe('EventRouter.emitEphemeral shared-session heartbeat deduplication', () => {
    beforeEach(() => {
        notifySharedSessionMock.mockClear();
        eventRouter.init(stubIo([]));
    });

    it('suppresses repeated identical activity keep-alives and notifies only on state transitions', () => {
        const now = Date.now();
        // Initial active heartbeat notifies shared listeners once.
        eventRouter.emitEphemeral({
            userId: 'member-1',
            payload: buildSessionActivityEphemeral('sess-1', true, now, false),
        });
        expect(notifySharedSessionMock).toHaveBeenCalledTimes(1);

        // Steady-state keep-alive heartbeats with unchanged { active, thinking } are suppressed.
        eventRouter.emitEphemeral({
            userId: 'member-1',
            payload: buildSessionActivityEphemeral('sess-1', true, now + 2000, false),
        });
        eventRouter.emitEphemeral({
            userId: 'member-1',
            payload: buildSessionActivityEphemeral('sess-1', true, now + 4000, false),
        });
        expect(notifySharedSessionMock).toHaveBeenCalledTimes(1);

        // Transitioning into thinking triggers a notification; repeated thinking keep-alives do not.
        eventRouter.emitEphemeral({
            userId: 'member-1',
            payload: buildSessionActivityEphemeral('sess-1', true, now + 6000, true),
        });
        eventRouter.emitEphemeral({
            userId: 'member-1',
            payload: buildSessionActivityEphemeral('sess-1', true, now + 8000, true),
        });
        expect(notifySharedSessionMock).toHaveBeenCalledTimes(2);

        // Transitioning back to idle and then offline each trigger one notification.
        eventRouter.emitEphemeral({
            userId: 'member-1',
            payload: buildSessionActivityEphemeral('sess-1', true, now + 10000, false),
        });
        eventRouter.emitEphemeral({
            userId: 'member-1',
            payload: buildSessionActivityEphemeral('sess-1', false, now + 12000, false),
        });
        eventRouter.emitEphemeral({
            userId: 'member-1',
            payload: buildSessionActivityEphemeral('sess-1', false, now + 14000, false),
        });
        expect(notifySharedSessionMock).toHaveBeenCalledTimes(4);
    });
});

describe('EventRouter.subscribeSessionObserver', () => {
    const message = { id: 'm1', seq: 7, localId: null, content: { t: 'encrypted', c: 'cipher' }, createdAt: 1, updatedAt: 1 };
    const newMessage = (sid: string) => ({ id: 'u1', seq: 1, createdAt: 1, body: { t: 'new-message' as const, sid, message } });

    beforeEach(() => {
        eventRouter.init(stubIo([]));
    });

    it('delivers new messages and activity of the subscribed session only, and stops after unsubscribe', () => {
        const seen: unknown[] = [];
        const unsubscribe = eventRouter.subscribeSessionObserver('sess-a', (event) => seen.push(event));
        eventRouter.emitUpdate({ userId: 'owner', payload: newMessage('sess-a') });
        eventRouter.emitUpdate({ userId: 'owner', payload: newMessage('sess-b') });
        eventRouter.emitUpdate({ userId: 'owner', payload: { id: 'u2', seq: 2, createdAt: 1, body: { t: 'update-session', id: 'sess-a' } } });
        eventRouter.emitEphemeral({ userId: 'owner', payload: buildSessionActivityEphemeral('sess-a', true, 123, true) });
        eventRouter.emitEphemeral({ userId: 'owner', payload: buildSessionActivityEphemeral('sess-b', true, 124, true) });
        eventRouter.emitEphemeral({ userId: 'owner', payload: { type: 'usage', id: 'sess-a', key: 'k', tokens: {}, cost: {}, timestamp: 1 } });
        expect(seen).toEqual([
            { type: 'new-message', userId: 'owner', sessionId: 'sess-a', message },
            { type: 'activity', userId: 'owner', sessionId: 'sess-a', active: true, thinking: true, activeAt: 123 },
        ]);
        unsubscribe();
        unsubscribe();
        eventRouter.emitUpdate({ userId: 'owner', payload: newMessage('sess-a') });
        expect(seen).toHaveLength(2);
        expect((eventRouter as unknown as { sessionObservers: Map<string, unknown> }).sessionObservers.size).toBe(0);
    });

    it('isolates a throwing listener from other listeners and from client delivery', () => {
        const seen: string[] = [];
        const off1 = eventRouter.subscribeSessionObserver('sess-a', () => { throw new Error('observer failed'); });
        const off2 = eventRouter.subscribeSessionObserver('sess-a', (event) => seen.push(event.type));
        expect(() => eventRouter.emitUpdate({ userId: 'owner', payload: newMessage('sess-a') })).not.toThrow();
        expect(seen).toEqual(['new-message']);
        off1();
        expect((eventRouter as unknown as { sessionObservers: Map<string, Set<unknown>> }).sessionObservers.get('sess-a')?.size).toBe(1);
        off2();
        expect((eventRouter as unknown as { sessionObservers: Map<string, unknown> }).sessionObservers.has('sess-a')).toBe(false);
    });
});
