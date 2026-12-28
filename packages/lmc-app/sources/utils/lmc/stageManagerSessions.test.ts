import { describe, expect, it, vi } from 'vitest';
vi.mock('@/sync/persistence', () => ({ loadSettings: () => ({ settings: {} }) }));
import type { Session } from '@/sync/storageTypes';
import { isStageManagerEligible, selectStageManagerSessions, STAGE_MANAGER_SLOTS } from './stageManagerSessions';

const now = 1_700_000_000_000;
const make = (id: string, minutesAgo = 1, over: Record<string, unknown> = {}, metadata: Record<string, unknown> = {}): Session => ({
    id, seq: 1, createdAt: now - 86_400_000, updatedAt: now, active: true, activeAt: now, metadataVersion: 1, agentStateVersion: 1,
    thinking: false, thinkingAt: 0, presence: 'online', agentState: null,
    metadata: { machineId: 'm', flavor: 'claude', lastMeaningfulMessageAt: now - minutesAgo * 60_000, ...metadata } as any, ...over,
} as Session);
const asking = { agentState: { requests: { r: { tool: 'Bash', arguments: {} } } } };
const ids = (result: ReturnType<typeof selectStageManagerSessions>) => result.items.map((item) => item.session.id);

describe('selectStageManagerSessions', () => {
    it('leaves out archived, locked, worker and side-chat sessions, even when one of them is open', () => {
        const sessions = [
            make('plain'),
            make('archived', 1, {}, { lifecycleState: 'archived' }),
            make('locked'),
            make('worker', 1, {}, { orchestration: { role: 'worker' } }),
            make('side', 1, {}, { isSideChat: true }),
            make('hub', 2, {}, { orchestration: { role: 'hub' } }),
        ];
        for (const activeSessionId of [undefined, 'archived', 'locked', 'worker', 'side']) {
            const result = selectStageManagerSessions({ sessions, lockedSessionIds: ['locked'], activeSessionId });
            expect(ids(result)).toEqual(['plain', 'hub']);
            expect(result.overflowCount).toBe(0);
        }
    });

    it('follows the list rule for sessions whose device was removed', () => {
        const sessions = [make('a'), make('gone')];
        expect(ids(selectStageManagerSessions({ sessions, isArchived: (s) => s.id === 'gone' }))).toEqual(['a']);
        expect(isStageManagerEligible(sessions[1])).toBe(true);
    });

    it('orders waiting, working, unread, then recent, newest first inside each', () => {
        const result = selectStageManagerSessions({
            sessions: [
                make('recent', 1),
                make('unread', 40),
                make('working-old', 30, { thinking: true }),
                make('working-new', 20, { thinking: true }),
                make('asking', 90, asking),
                make('older', 5),
            ],
            unreadIds: new Set(['unread']),
        });
        expect(ids(result)).toEqual(['asking', 'working-new', 'working-old', 'unread', 'recent', 'older']);
        expect(result.items.map((item) => item.tone)).toEqual(['attention', 'working', 'working', 'done', 'idle', 'idle']);
    });

    it('ignores a stale request on a disconnected session', () => {
        const result = selectStageManagerSessions({ sessions: [make('off', 9, { ...asking, presence: now - 1 }), make('live', 10)] });
        expect(result.items.find((item) => item.session.id === 'off')?.tone).toBe('offline');
    });

    it('counts a hub with a running worker as working, but its own question comes first', () => {
        const sessions = [make('a', 1), make('hub', 9), make('hub-asking', 9, asking)];
        const result = selectStageManagerSessions({ sessions, workingHubIds: new Set(['hub', 'hub-asking']) });
        expect(result.items.map((item) => [item.session.id, item.tone])).toEqual([['hub-asking', 'attention'], ['hub', 'working'], ['a', 'idle']]);
    });

    it('leaves out other members\' shared sessions even when they are waiting, working, unread, or open', () => {
        const sessions = [
            make('shared-asking', 1, { ...asking, shared: true, ownerAccountId: 'member-1' }),
            make('shared-working', 1, { thinking: true, shared: true, ownerAccountId: 'member-2' }),
            make('shared-unread', 2, { shared: true, ownerAccountId: 'member-3' }),
            make('shared-recent', 1, { shared: true, ownerAccountId: 'member-4' }),
            make('foreign-owner', 1, { ownerAccountId: 'member-5' }),
            make('own-1', 9, { ownerAccountId: 'me' }),
            make('own-2', 12),
        ];
        const result = selectStageManagerSessions({
            sessions,
            currentAccountId: 'me',
            activeSessionId: 'shared-working',
            unreadIds: new Set(['shared-unread']),
        });
        expect(ids(result)).toEqual(['own-1', 'own-2']);
        expect(result.overflowCount).toBe(0);
        expect(isStageManagerEligible(sessions[0], { currentAccountId: 'me' })).toBe(false);
        expect(isStageManagerEligible(sessions[4], { currentAccountId: 'me' })).toBe(false);
        expect(isStageManagerEligible(sessions[5], { currentAccountId: 'me' })).toBe(true);
        expect(isStageManagerEligible(sessions[6], { currentAccountId: null })).toBe(true);
    });

    it('caps at six and reports the rest', () => {
        const sessions = Array.from({ length: 9 }, (_, i) => make(`s${i}`, i));
        const result = selectStageManagerSessions({ sessions, limit: 50 });
        expect(STAGE_MANAGER_SLOTS).toBe(6);
        expect(ids(result)).toEqual(['s0', 's1', 's2', 's3', 's4', 's5']);
        expect(result.overflowCount).toBe(3);
    });

    it('gives the open session the last slot when it would have missed the cut', () => {
        const sessions = Array.from({ length: 9 }, (_, i) => make(`s${i}`, i));
        const result = selectStageManagerSessions({ sessions, activeSessionId: 's8' });
        expect(ids(result)).toEqual(['s0', 's1', 's2', 's3', 's4', 's8']);
        expect(result.items.filter((item) => item.active).map((item) => item.session.id)).toEqual(['s8']);
        expect(result.overflowCount).toBe(3);
        expect(ids(selectStageManagerSessions({ sessions, activeSessionId: 's1' }))[1]).toBe('s1');
    });

    it('uses fewer slots on a short window', () => {
        const sessions = Array.from({ length: 5 }, (_, i) => make(`s${i}`, i));
        expect(ids(selectStageManagerSessions({ sessions, limit: 2, activeSessionId: 's4' }))).toEqual(['s0', 's4']);
        expect(selectStageManagerSessions({ sessions, limit: 0, activeSessionId: 's4' })).toEqual({ items: [], overflowCount: 5 });
    });

    it('keeps cards in place while the deck is open and drops the ones that left', () => {
        const sessions = [make('a', 1), make('b', 2), make('c', 3, asking), make('d', 4)];
        expect(ids(selectStageManagerSessions({ sessions, keepOrder: ['a', 'b', 'gone'] }))).toEqual(['a', 'b', 'c', 'd']);
        expect(ids(selectStageManagerSessions({ sessions, keepOrder: null }))).toEqual(['c', 'a', 'b', 'd']);
        expect(selectStageManagerSessions({ sessions, keepOrder: ['a', 'b'] }).items[0].tone).toBe('idle');
    });

    it('hides pre-warmed empty Quick Ask sessions until a message is sent', () => {
        const sessions = [
            make('plain', 2),
            make('qa-empty', 1, { seq: 0 }, { loungeQuickAsk: { mode: 'quick_ask' } }),
            make('qa-used', 1, { seq: 3 }, { loungeQuickAsk: { mode: 'quick_ask' } }),
        ];
        const result = selectStageManagerSessions({ sessions });
        expect(ids(result)).toEqual(['qa-used', 'plain']);
        expect(isStageManagerEligible(sessions[1])).toBe(false);
        expect(isStageManagerEligible(sessions[2])).toBe(true);
    });

    it('returns nothing for an empty account and never changes its input', () => {
        expect(selectStageManagerSessions({ sessions: [] })).toEqual({ items: [], overflowCount: 0 });
        const sessions = Object.freeze([make('b', 5), make('a', 1)]);
        selectStageManagerSessions({ sessions });
        expect(sessions.map((s) => s.id)).toEqual(['b', 'a']);
    });
});
