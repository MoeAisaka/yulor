import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    token: 'tok-alice' as string | null,
    fetchMock: vi.fn(),
}));

vi.mock('./sync', () => ({
    sync: { getCredentials: () => (state.token ? { token: state.token } : null) },
}));
vi.mock('./serverConfig', () => ({
    getServerUrl: () => 'https://yulor.example.test',
}));

import { reorderHubTopics, useNativeHubStore, type HubLibrary, type HubTopic } from './apiNativeHub';

function topic(id: string): HubTopic {
    return {
        id,
        name: id,
        note: '',
        items: [],
        createdBy: 'u1',
        createdByName: 'U',
        createdAt: 1,
        updatedAt: 1,
        canManage: true,
        subscribed: false,
    };
}

function lib(ids: string[]): HubLibrary {
    return {
        canManage: false,
        isExecutive: false,
        projects: [],
        types: [],
        resources: [],
        topics: ids.map(topic),
        favorites: [],
        executivePins: [],
        accessGroups: [],
        members: [],
    };
}

beforeEach(() => {
    state.token = 'tok-alice';
    state.fetchMock.mockReset();
    vi.stubGlobal('fetch', state.fetchMock);
    useNativeHubStore.setState({ token: 'tok-alice', library: lib(['a1', 'a2']), deck: null, members: [], error: null, fetchedAt: 1, accessUndo: null });
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('reorderHubTopics cross-account & concurrent race protection (P1-1)', () => {
    it('does not overwrite Account B topics when Account A reorder fails after account switch', async () => {
        let rejectFetch!: (err: Error) => void;
        state.fetchMock.mockReturnValueOnce(new Promise((_res, rej) => { rejectFetch = rej; }));

        const pending = reorderHubTopics(['a2', 'a1']);
        // Optimistic reorder applied for Alice
        expect(useNativeHubStore.getState().library?.topics.map((t) => t.id)).toEqual(['a2', 'a1']);
        await vi.waitFor(() => expect(state.fetchMock).toHaveBeenCalledTimes(1));

        // Switch account to Bob while Alice's PUT is still in flight
        state.token = 'tok-bob';
        useNativeHubStore.setState({ token: 'tok-bob', library: lib(['b1', 'b2']), deck: null, members: [], error: null, fetchedAt: 2, accessUndo: null });

        rejectFetch(new Error('network down'));
        await expect(pending).rejects.toThrow();

        // Bob's store MUST remain completely untouched!
        expect(useNativeHubStore.getState().token).toBe('tok-bob');
        expect(useNativeHubStore.getState().library?.topics.map((t) => t.id)).toEqual(['b1', 'b2']);
    });

    it('keeps newer reorder intact and serializes wire PUTs when two consecutive reorders race (P1-1 & P2-03)', async () => {
        const resolvers: Array<(val: any) => void> = [];
        state.fetchMock.mockImplementation(() => new Promise((res) => { resolvers.push(res); }));

        useNativeHubStore.setState({ token: 'tok-alice', library: lib(['t1', 't2', 't3']), deck: null, members: [], error: null, fetchedAt: 1, accessUndo: null });
        const p1 = reorderHubTopics(['t2', 't1', 't3']);
        const p2 = reorderHubTopics(['t3', 't2', 't1']);

        // Serialized: second PUT does not hit the wire until the first settles
        await vi.waitFor(() => expect(state.fetchMock).toHaveBeenCalledTimes(1));

        // First fails -> second runs next and succeeds
        resolvers[0]({ ok: false, status: 500, text: async () => JSON.stringify({ error: 'boom', message: 'boom' }) });
        await expect(p1).rejects.toThrow();
        await vi.waitFor(() => expect(state.fetchMock).toHaveBeenCalledTimes(2));
        resolvers[1]({ ok: true, status: 200, text: async () => JSON.stringify({ topicIds: ['t3', 't2', 't1'] }) });
        await p2;
        expect(useNativeHubStore.getState().library?.topics.map((t) => t.id)).toEqual(['t3', 't2', 't1']);
    });

    it('restores original confirmed order [A, B, C] when two consecutive reorders both fail (P2-03)', async () => {
        const resolvers: Array<(val: any) => void> = [];
        state.fetchMock.mockImplementation(() => new Promise((res) => { resolvers.push(res); }));

        useNativeHubStore.setState({ token: 'tok-alice', library: lib(['A', 'B', 'C']), deck: null, members: [], error: null, fetchedAt: 1, accessUndo: null });
        const p1 = reorderHubTopics(['B', 'A', 'C']);
        const p2 = reorderHubTopics(['C', 'B', 'A']);
        expect(useNativeHubStore.getState().library?.topics.map((t) => t.id)).toEqual(['C', 'B', 'A']);

        await vi.waitFor(() => expect(state.fetchMock).toHaveBeenCalledTimes(1));
        resolvers[0]({ ok: false, status: 500, text: async () => JSON.stringify({ error: 'err1', message: 'err1' }) });
        await expect(p1).rejects.toThrow();
        await vi.waitFor(() => expect(state.fetchMock).toHaveBeenCalledTimes(2));
        resolvers[1]({ ok: false, status: 500, text: async () => JSON.stringify({ error: 'err2', message: 'err2' }) });
        await expect(p2).rejects.toThrow();

        // Must roll back all the way to authoritative ['A', 'B', 'C'], NOT stale optimistic ['B', 'A', 'C']
        expect(useNativeHubStore.getState().library?.topics.map((t) => t.id)).toEqual(['A', 'B', 'C']);
    });
});
