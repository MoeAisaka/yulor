import { describe, expect, it, vi } from 'vitest';
import {
    canToggleSessionPeerIsolation,
    isSessionPeerIsolated,
    resolveOutboundPeerMeta,
    setSessionPeerCollaborationIsolated,
    setSessionPeerCollaborationLocked,
    syncLockedSessionPeerIsolation,
} from './peerCollaboration';

const mocks = vi.hoisted(() => ({
    sessionUpdateMetadata: vi.fn(),
}));

vi.mock('./ops', () => ({
    sessionUpdateMetadata: mocks.sessionUpdateMetadata,
}));

describe('peerCollaboration helpers', () => {
    it('treats explicit metadata isolation, locked metadata flag, and PIN-locked chats as isolated', () => {
        expect(isSessionPeerIsolated({ id: 's1', metadata: { path: '/a', host: 'h' } }, [])).toBe(false);
        expect(isSessionPeerIsolated({ id: 's1', metadata: { path: '/a', host: 'h', peerCollaborationIsolated: true } }, [])).toBe(true);
        expect(isSessionPeerIsolated({ id: 's1', metadata: { path: '/a', host: 'h', peerCollaborationLocked: true } }, [])).toBe(true);
        expect(isSessionPeerIsolated({ id: 's1', metadata: { path: '/a', host: 'h' } }, ['s1'])).toBe(true);
    });

    it('restricts per-session isolation toggle to own non-worker non-side-chat sessions', () => {
        expect(canToggleSessionPeerIsolation({ shared: false, metadata: { path: '/a', host: 'h' } })).toBe(true);
        expect(canToggleSessionPeerIsolation({ shared: true, metadata: { path: '/a', host: 'h' } })).toBe(false);
        expect(canToggleSessionPeerIsolation({ shared: false, metadata: { path: '/a', host: 'h', isSideChat: true } })).toBe(false);
        expect(canToggleSessionPeerIsolation({
            shared: false,
            metadata: { path: '/a', host: 'h', orchestration: { role: 'worker', hub: { sessionId: 'h1', boundAt: 1, by: 'auto' } } },
        })).toBe(false);
    });

    it('computes outbound peer meta with bidirectional isolation and locked-chat exclusions', () => {
        const normal = { id: 's1', shared: false, metadata: { path: '/a', host: 'h' } };
        expect(resolveOutboundPeerMeta(normal, { peerSessionAwareness: true, lockedSessionIds: [] })).toEqual({
            peerAwareness: true,
        });
        expect(resolveOutboundPeerMeta(normal, { peerSessionAwareness: false, lockedSessionIds: [] })).toEqual({
            peerAwareness: false,
        });
        expect(resolveOutboundPeerMeta(normal, { peerSessionAwareness: true, lockedSessionIds: ['s1', 's2', 's2', ' s3 '] })).toEqual({
            peerAwareness: false,
        });
        expect(resolveOutboundPeerMeta(normal, { peerSessionAwareness: true, lockedSessionIds: ['s2', 's2', ' s3 '] })).toEqual({
            peerAwareness: true,
            peerExcludedSessionIds: ['s2', 's3'],
        });
        expect(resolveOutboundPeerMeta(
            { id: 's1', shared: false, metadata: { path: '/a', host: 'h', peerCollaborationIsolated: true } },
            { peerSessionAwareness: true, lockedSessionIds: ['s2'] },
        )).toEqual({ peerAwareness: false });
        expect(resolveOutboundPeerMeta(
            { id: 's1', shared: true, metadata: { path: '/a', host: 'h' } },
            { peerSessionAwareness: true, lockedSessionIds: [] },
        )).toEqual({ peerAwareness: false });
    });

    it('writes and deletes metadata.peerCollaborationIsolated cleanly', async () => {
        mocks.sessionUpdateMetadata.mockImplementationOnce(async (_id, updater) => updater({ path: '/a', host: 'h' }));
        await setSessionPeerCollaborationIsolated('s1', true);
        expect(mocks.sessionUpdateMetadata).toHaveBeenLastCalledWith('s1', expect.any(Function));
        const setResult = await mocks.sessionUpdateMetadata.mock.results[0]!.value;
        expect(setResult).toEqual({ path: '/a', host: 'h', peerCollaborationIsolated: true });

        mocks.sessionUpdateMetadata.mockImplementationOnce(async (_id, updater) => updater({ path: '/a', host: 'h', peerCollaborationIsolated: true }));
        await setSessionPeerCollaborationIsolated('s1', false);
        const clearResult = await mocks.sessionUpdateMetadata.mock.results[1]!.value;
        expect(clearResult).toEqual({ path: '/a', host: 'h' });
        expect('peerCollaborationIsolated' in clearResult).toBe(false);

        // Locking / unlocking updates peerCollaborationLocked without clobbering explicit peerCollaborationIsolated.
        mocks.sessionUpdateMetadata.mockImplementationOnce(async (_id, updater) => updater({ path: '/a', host: 'h', peerCollaborationIsolated: true }));
        await setSessionPeerCollaborationLocked('s1', true);
        const lockedResult = await mocks.sessionUpdateMetadata.mock.results[2]!.value;
        expect(lockedResult).toEqual({ path: '/a', host: 'h', peerCollaborationIsolated: true, peerCollaborationLocked: true });

        mocks.sessionUpdateMetadata.mockImplementationOnce(async (_id, updater) => updater({ path: '/a', host: 'h', peerCollaborationIsolated: true, peerCollaborationLocked: true }));
        await setSessionPeerCollaborationLocked('s1', false);
        const unlockedResult = await mocks.sessionUpdateMetadata.mock.results[3]!.value;
        expect(unlockedResult).toEqual({ path: '/a', host: 'h', peerCollaborationIsolated: true });
        expect('peerCollaborationLocked' in unlockedResult).toBe(false);
    });

    it('backfills legacy locked chats and clears stale lock flags idempotently', async () => {
        const applied: Array<{ id: string; next: any }> = [];
        mocks.sessionUpdateMetadata.mockImplementation(async (id, updater) => {
            const existing = id === 'legacy-locked'
                ? { path: '/a', host: 'h' }
                : { path: '/b', host: 'h', peerCollaborationLocked: true, peerCollaborationIsolated: true };
            const next = updater(existing);
            applied.push({ id, next });
            return next;
        });
        const sessions = {
            'legacy-locked': { id: 'legacy-locked', shared: false, metadata: { path: '/a', host: 'h' } },
            'already-synced': { id: 'already-synced', shared: false, metadata: { path: '/a', host: 'h', peerCollaborationLocked: true } },
            'stale-unlocked': { id: 'stale-unlocked', shared: false, metadata: { path: '/b', host: 'h', peerCollaborationLocked: true, peerCollaborationIsolated: true } },
            'shared-chat': { id: 'shared-chat', shared: true, metadata: { path: '/c', host: 'h' } },
        };
        const opsSet = new Set<string>();
        const count1 = await syncLockedSessionPeerIsolation(sessions, ['legacy-locked', 'already-synced', 'shared-chat'], opsSet);
        expect(count1).toBe(2);
        expect(applied).toEqual([
            { id: 'legacy-locked', next: { path: '/a', host: 'h', peerCollaborationLocked: true } },
            { id: 'stale-unlocked', next: { path: '/b', host: 'h', peerCollaborationIsolated: true } },
        ]);
        // Second sweep with same state is a no-op.
        const count2 = await syncLockedSessionPeerIsolation(sessions, ['legacy-locked', 'already-synced', 'shared-chat'], opsSet);
        expect(count2).toBe(0);
    });
});
