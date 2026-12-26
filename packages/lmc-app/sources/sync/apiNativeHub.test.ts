import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ token: 'token-a' as string | null, fetch: vi.fn() }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => (state.token ? { token: state.token } : null) } }));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => 'https://yulor.test' }));

import { findHubResource, loadHubLibrary, loadHubPreview, recordHubView, seedExecutiveDeck, sendHubFollowUp, setHubLike, useNativeHubStore } from './apiNativeHub';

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
