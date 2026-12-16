import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./persistence', () => ({
    loadSettings: () => ({ settings: { viewInline: false }, version: null }), saveSettings: vi.fn(),
    loadLocalSettings: () => ({}), saveLocalSettings: vi.fn(),
    loadPurchases: () => ({ pro: false }), savePurchases: vi.fn(),
    loadProfile: () => ({ id: 'me', timestamp: 0, firstName: null, lastName: null, avatar: null, username: null }), saveProfile: vi.fn(),
    loadSessionDrafts: () => ({}), saveSessionDrafts: vi.fn(),
    loadSessionLastMessageSentAt: () => ({}), saveSessionLastMessageSentAt: vi.fn(),
}));
vi.mock('react-native', () => ({ Platform: { OS: 'ios', select: (choices: Record<string, unknown>) => choices.ios ?? choices.default } }));
vi.mock('@/components/tools/knownTools', () => ({ isMutableTool: () => false }));
vi.mock('./sync', () => ({ sync: {} }));

import { storage } from './storage';
import { isTimestampOnlyHeartbeat } from './sessionThinking';

const session = (id: string, patch: object = {}) => ({
    id, seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1000, thinking: true, thinkingAt: 1000,
    metadata: { path: '/p', host: 'h', flavor: 'claude' }, metadataVersion: 1, agentState: null, agentStateVersion: 1, ...patch,
}) as any;
const state = () => storage.getState();

describe('timestamp-only heartbeats', () => {
    beforeEach(() => {
        storage.setState({ sessions: {}, sessionPresence: {} });
        state().applySessions([session('a'), session('b', { thinking: false })]);
    });

    it('are told apart from a change of state', () => {
        const running = { active: true, thinking: true };
        expect(isTimestampOnlyHeartbeat(running, { active: true, thinking: true })).toBe(true);
        expect(isTimestampOnlyHeartbeat(running, { active: true, thinking: false })).toBe(false);
        expect(isTimestampOnlyHeartbeat(running, { active: false, thinking: true })).toBe(false);
        // Its timestamp is shown as "last seen", so this one does matter.
        expect(isTimestampOnlyHeartbeat({ active: false, thinking: false }, { active: false, thinking: false })).toBe(false);
    });

    it('leave every session object and list exactly as they were', () => {
        const before = state();
        for (let beat = 1; beat <= 30; beat += 1) before.applyPresence([{ id: 'a', activeAt: 1000 + beat * 2000 }], 5_000 + beat);
        const after = state();
        expect(after.sessions).toBe(before.sessions);
        expect(after.sessions.a).toBe(before.sessions.a);
        expect(after.sessionsData).toBe(before.sessionsData);
        expect(after.sessionListViewData).toBe(before.sessionListViewData);
        expect(after.sessionPresence.a).toEqual({ activeAt: 61_000, thinkingAt: 61_000, receivedAt: 5_030 });
        expect(after.sessionPresence.b).toBeUndefined();
    });

    it('still hold back an update older than the latest beat', () => {
        state().applyPresence([{ id: 'a', activeAt: 9000 }]);
        state().applySessions([{ ...state().sessions.a, thinking: false, thinkingAt: 5000 }]);
        expect(state().sessions.a.thinking).toBe(true);
        state().applySessions([{ ...state().sessions.a, thinking: false, thinkingAt: 9500 }]);
        expect(state().sessions.a.thinking).toBe(false);
    });

    it('do not block a turn event, which carries the stored time forward', () => {
        state().applyPresence([{ id: 'a', activeAt: 9000 }]);
        state().applySessions([{ ...state().sessions.a, thinking: false }]);
        expect(state().sessions.a.thinking).toBe(false);
    });

    it('are forgotten with the session', () => {
        state().applyPresence([{ id: 'a', activeAt: 9000 }]);
        state().deleteSession('a');
        expect(state().sessionPresence.a).toBeUndefined();
    });

    it('ignores delayed out-of-order heartbeats so receivedAt is never refreshed by stale activeAt', () => {
        state().applyPresence([{ id: 'a', activeAt: 9000 }], 20_000);
        const beforePresence = state().sessionPresence;
        // Older than previous presence beat -> completely ignored, receivedAt stays at 20_000.
        state().applyPresence([{ id: 'a', activeAt: 7000 }], 99_000);
        expect(state().sessionPresence).toBe(beforePresence);
        expect(state().sessionPresence.a).toEqual({ activeAt: 9000, thinkingAt: 9000, receivedAt: 20_000 });
        // Older than session.activeAt (1000) before any presence entry -> also ignored.
        state().applyPresence([{ id: 'b', activeAt: 500 }], 99_000);
        expect(state().sessionPresence.b).toBeUndefined();
    });
});
