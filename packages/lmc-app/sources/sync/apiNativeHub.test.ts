import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ token: 'token-a' as string | null, fetch: vi.fn() }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => (state.token ? { token: state.token } : null) } }));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => 'https://yulor.test' }));

import {
    HUB_BATCH_LIMIT, applyHubGroupAccess, batchUpdateHub, findHubResource, handleRealtimeResourceHubChanged, loadHubLibrary, loadHubPreview, previewHubGroupAccess, recordHubView, seedExecutiveDeck, sendHubFollowUp, setHubFollowing, setHubLike,
    undoHubGroupAccess, useNativeHubStore, watchExecutiveDeck,
} from './apiNativeHub';

const entry = (over: object = {}): any => ({ id: 'r/1', name: 'Review', editRevision: 'v1', likedByMe: false, likeCount: 2, readByMe: false, viewCount: 0, ...over });
const library = (over: object = {}): any => ({ resources: [entry()], topics: [], members: [{ id: 'm1', displayName: 'Ann', department: null }], ...over });
const deck = (): any => ({ enabled: true, pendingReview: [entry()], pinnedDashboards: [], globalPinned: [], recentHighlights: [], unreadSubmittedCount: 1, totalVisibleCount: 1 });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const shown = () => findHubResource(useNativeHubStore.getState(), 'r/1');

beforeEach(async () => {
    vi.stubGlobal('fetch', state.fetch);
    state.token = `token-${Math.random()}`;
    state.fetch.mockReset().mockImplementation(async () => json(library()));
    await loadHubLibrary(true);
    state.fetch.mockReset();
});

describe('what is on screen', () => {
    it('counts a like at once, and takes it back when the server says no', async () => {
        let answer!: (response: Response) => void;
        state.fetch.mockReturnValueOnce(new Promise((done) => { answer = done; }));
        const asked = setHubLike('r/1', true);
        expect(shown()).toMatchObject({ likedByMe: true, likeCount: 3 });
        answer(json({ error: 'forbidden' }, 403));
        await expect(asked).rejects.toMatchObject({ status: 403 });
        expect(shown()).toMatchObject({ likedByMe: false, likeCount: 2 });
    });

    it('marks an opened entry as read in every list, and counts what is left', async () => {
        seedExecutiveDeck(deck());
        state.fetch.mockResolvedValueOnce(json({ ok: true, lastReadAt: 9, openCount: 1, viewCount: 4 }));
        await recordHubView('r/1');
        expect(state.fetch.mock.calls[0]).toEqual(['https://yulor.test/v1/lmc/resource-hub/views/r%2F1', expect.objectContaining({ method: 'POST' })]);
        expect(shown()).toMatchObject({ readByMe: true, viewCount: 4 });
        expect(useNativeHubStore.getState().deck).toMatchObject({ unreadSubmittedCount: 0, pendingReview: [{ readByMe: true, lastReadAt: 9 }] });
    });

    it('shows nothing of one account to the next, even when its answer comes late', async () => {
        let answer!: (response: Response) => void;
        state.fetch.mockReturnValueOnce(new Promise((done) => { answer = done; })).mockResolvedValueOnce(json(library({ resources: [] })));
        const late = loadHubLibrary(true);
        state.token = 'someone-else';
        const next = loadHubLibrary();
        expect(useNativeHubStore.getState().library).toBeNull();
        answer(json(library()));
        await Promise.all([late, next]);
        expect(useNativeHubStore.getState().library!.resources).toEqual([]);
    });

    it('says why a follow-up could not be handed over', async () => {
        state.fetch.mockResolvedValueOnce(json({ error: 'recipient_cannot_read' }, 409));
        await expect(sendHubFollowUp('r/1', { recipientAccountId: 'm1', note: 'Please check' })).rejects.toMatchObject({ status: 409, code: 'recipient_cannot_read' });
    });
});

describe('the pages', () => {
    it('sends the sign-in in a header only, and asks once per version', async () => {
        state.fetch.mockImplementation(async () => new Response('<p>Hi</p>'));
        expect(await loadHubPreview(entry())).toBe('<p>Hi</p>');
        await loadHubPreview(entry());
        expect(state.fetch).toHaveBeenCalledTimes(1);
        const [url, init] = state.fetch.mock.calls[0];
        expect(url).toBe('https://yulor.test/v1/lmc/resource-hub/resources/r%2F1/preview');
        expect(init.headers.Authorization).toBe(`Bearer ${state.token}`);
        await loadHubPreview(entry({ editRevision: 'v2' }));
        expect(state.fetch).toHaveBeenCalledTimes(2);
    });

    it('tries again after a failure', async () => {
        state.fetch.mockResolvedValueOnce(json({ error: 'gone' }, 404)).mockResolvedValueOnce(new Response('ok'));
        await expect(loadHubPreview(entry({ id: 'x' }))).rejects.toMatchObject({ status: 404 });
        expect(await loadHubPreview(entry({ id: 'x' }))).toBe('ok');
    });
});

describe('many entries at once', () => {
    const sent = (call = 0) => { const [url, init] = state.fetch.mock.calls[call]; return [init.method, url.replace('https://yulor.test/v1/lmc/resource-hub', ''), JSON.parse(init.body)]; };
    const resources = () => useNativeHubStore.getState().library!.resources;

    it('follows an audience at once, keeps what the server kept, and takes a refusal back', async () => {
        state.fetch.mockResolvedValueOnce(json({ ok: true, following: ['Product'] }));
        const asked = setHubFollowing(['Product', ' ']);
        expect(useNativeHubStore.getState().library!.following).toEqual(['Product', ' ']);
        await asked;
        expect(sent()).toEqual(['PUT', '/following', { audiences: ['Product', ' '] }]);
        expect(useNativeHubStore.getState().library!.following).toEqual(['Product']);
        state.fetch.mockResolvedValueOnce(json({ error: 'forbidden' }, 403));
        await expect(setHubFollowing([])).rejects.toMatchObject({ status: 403 });
        expect(useNativeHubStore.getState().library!.following).toEqual(['Product']);
    });

    it('changes many entries in parts the server takes, and says which were left', async () => {
        const ids = ['r/1', ...Array.from({ length: HUB_BATCH_LIMIT }, (_, index) => `x${index}`)];
        state.fetch.mockResolvedValueOnce(json({ updatedIds: ['r/1'], skipped: [], resources: [entry({ project: 'App', editRevision: 'v2' })] }))
            .mockResolvedValueOnce(json({ updatedIds: [], skipped: [{ id: 'x199', reason: 'forbidden' }], resources: [] }));
        const answer = await batchUpdateHub(ids, { project: 'App' });
        expect(sent(0)).toEqual(['POST', '/batch-update', { ids: ids.slice(0, HUB_BATCH_LIMIT), project: 'App' }]);
        expect(sent(1)[2].ids).toEqual(['x199']);
        expect(answer).toEqual({ updatedIds: ['r/1'], skipped: [{ id: 'x199', reason: 'forbidden' }] });
        expect(resources()).toEqual([entry({ project: 'App', editRevision: 'v2' })]);
    });

    it('previews group access without changing it, and holds on to the way back until it is used or gone', async () => {
        const input = { ids: ['r/1'], groupIds: ['g1'], mode: 'read' as const, matchAudienceTags: true };
        state.fetch.mockResolvedValueOnce(json({ dryRun: true, planned: [], updatedIds: [], skipped: [] }));
        await previewHubGroupAccess(input);
        expect(sent()).toEqual(['POST', '/batch-group-access', { ...input, dryRun: true }]);
        expect(useNativeHubStore.getState().accessUndo).toBeNull();
        state.fetch.mockReset().mockResolvedValueOnce(json({ dryRun: false, batchId: 'b1', undoExpiresAt: 99, planned: [], updatedIds: ['r/1'], skipped: [] })).mockResolvedValue(json(library()));
        await applyHubGroupAccess(input);
        expect(sent()[2].dryRun).toBe(false);
        expect(useNativeHubStore.getState().accessUndo).toEqual({ batchId: 'b1', expiresAt: 99, count: 1 });
        // A failure on the way leaves it to be pressed again; past its time there is nothing to press.
        state.fetch.mockReset().mockResolvedValueOnce(json({ error: 'unavailable' }, 503));
        await expect(undoHubGroupAccess('b1')).rejects.toMatchObject({ status: 503 });
        expect(useNativeHubStore.getState().accessUndo).not.toBeNull();
        state.fetch.mockResolvedValueOnce(json({ error: 'undo_batch_expired' }, 404));
        await expect(undoHubGroupAccess('b1')).rejects.toMatchObject({ code: 'undo_batch_expired' });
        expect(useNativeHubStore.getState().accessUndo).toBeNull();
        useNativeHubStore.setState({ accessUndo: { batchId: 'b2', expiresAt: 99, count: 1 } });
        state.fetch.mockReset().mockResolvedValueOnce(json({ restoredIds: ['r/1'], conflicts: [] })).mockResolvedValue(json(library()));
        await expect(undoHubGroupAccess('b2')).resolves.toMatchObject({ restoredIds: ['r/1'] });
        expect([sent().slice(0, 3), useNativeHubStore.getState().accessUndo]).toEqual([['POST', '/batch-group-access/undo', { batchId: 'b2' }], null]);
    });

    it('refreshes watched executive deck on realtime resource-hub change events and stays silent once unwatched', async () => {
        seedExecutiveDeck(deck());
        state.fetch.mockReset();
        // Unwatched deck must not keep refetching after the user leaves the Reading Room.
        handleRealtimeResourceHubChanged();
        await Promise.resolve();
        expect(state.fetch).toHaveBeenCalledTimes(0);

        const unwatch = watchExecutiveDeck();
        try {
            state.fetch.mockResolvedValueOnce(json({ ...deck(), totalVisibleCount: 7 }));
            handleRealtimeResourceHubChanged();
            await Promise.resolve();
            await new Promise((resolve) => setTimeout(resolve, 10));
            expect(state.fetch).toHaveBeenCalledTimes(1);
            expect(state.fetch.mock.calls[0]?.[0]).toBe('https://yulor.test/v1/lmc/resource-hub/executive-overview');
            expect(useNativeHubStore.getState().deck?.totalVisibleCount).toBe(7);
        } finally {
            unwatch();
        }
        state.fetch.mockReset();
        handleRealtimeResourceHubChanged();
        await Promise.resolve();
        expect(state.fetch).toHaveBeenCalledTimes(0);
    });
});
