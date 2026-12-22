import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { accountRequest, credentials } = vi.hoisted(() => ({
    accountRequest: vi.fn(),
    credentials: { current: { token: 'tok-1' } as { token: string } | null },
}));
vi.mock('./apiAccounts', () => ({ accountRequest }));
vi.mock('./sync', () => ({ sync: { getCredentials: () => credentials.current } }));
vi.mock('./serverConfig', () => ({ getServerUrl: () => 'https://yulor.example' }));
vi.mock('@/text', () => ({ t: (key: string) => key }));


import {
    FEEDBACK_CATEGORIES,
    FEEDBACK_SORTS,
    FEEDBACK_STATUSES,
    addFeedbackComment,
    applyOptimisticVote,
    buildFeedbackEnvSnapshot,
    buildFeedbackQuery,
    createFeedback,
    deleteFeedback,
    feedbackStatusTone,
    fetchFeedbackAttachmentBlobUrl,
    fetchFeedbackList,
    formatFeedbackEnv,
    isFeedbackAttachmentUrl,
    isFeedbackTitleValid,
    revokeFeedbackAttachmentBlobUrl,
    stripDataUrlPrefix,
    toggleFeedbackVote,
    triageFeedback,
    updateFeedback,
    validateFeedbackImage,
} from './apiFeedback';

describe('apiFeedback contract', () => {
    beforeEach(() => {
        accountRequest.mockReset();
        accountRequest.mockResolvedValue({});
        credentials.current = { token: 'tok-1' };
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('patches only the fields it was given, trimmed, with a long upload timeout', async () => {
        const timeout = vi.spyOn(AbortSignal, 'timeout');
        await updateFeedback('a/b', { title: '  New  ', keepAttachmentIds: [] });
        const [path, options] = accountRequest.mock.calls[0];
        expect(path).toBe('/v1/lmc/feedback/a%2Fb');
        expect(options.method).toBe('PATCH');
        expect(JSON.parse(options.body)).toEqual({ title: 'New', keepAttachmentIds: [] });
        expect(timeout).toHaveBeenCalledWith(120_000);
        timeout.mockRestore();
    });

    it('freezes the server enums', () => {
        expect(FEEDBACK_CATEGORIES).toEqual(['ux', 'bug', 'feature', 'other']);
        expect(FEEDBACK_STATUSES).toEqual(['open', 'confirmed', 'planned', 'resolved', 'wont_fix']);
        expect(FEEDBACK_SORTS).toEqual(['newest', 'votes', 'updated']);
    });

    it('builds whitelisted list queries', () => {
        expect(buildFeedbackQuery()).toBe('');
        expect(buildFeedbackQuery({ status: 'planned', category: 'bug', mine: true, q: '  crash ', sort: 'votes', limit: 999 }))
            .toBe('status=planned&category=bug&mine=1&q=crash&sort=votes&limit=200');
        expect(buildFeedbackQuery({ sort: 'newest', status: 'bogus' as any, category: 'x' as any })).toBe('');
        // Server validates q with z.string().max(120).
        expect(new URLSearchParams(buildFeedbackQuery({ q: 'x'.repeat(300) })).get('q')).toHaveLength(120);
    });

    it('routes each call to the frozen endpoints', async () => {
        await fetchFeedbackList({ status: 'open' });
        expect(accountRequest).toHaveBeenLastCalledWith('/v1/lmc/feedback?status=open', undefined);
        await fetchFeedbackList();
        expect(accountRequest).toHaveBeenLastCalledWith('/v1/lmc/feedback', undefined);
        await createFeedback({ category: 'ux', title: ' Title ', description: ' Body ', env: { platform: 'web' }, attachments: [{ mimeType: 'image/png', base64: 'AAAA' }] });
        const [createPath, createInit] = accountRequest.mock.lastCall!;
        expect(createPath).toBe('/v1/lmc/feedback');
        expect(createInit.method).toBe('POST');
        expect(JSON.parse(createInit.body)).toEqual({ category: 'ux', title: 'Title', description: 'Body', env: { platform: 'web' }, attachments: [{ mimeType: 'image/png', base64: 'AAAA' }] });
        await toggleFeedbackVote('a/b');
        expect(accountRequest.mock.lastCall![0]).toBe('/v1/lmc/feedback/a%2Fb/vote');
        await addFeedbackComment('id1', ' hi ');
        expect(accountRequest.mock.lastCall![0]).toBe('/v1/lmc/feedback/id1/comments');
        expect(JSON.parse(accountRequest.mock.lastCall![1].body)).toEqual({ body: 'hi' });
        await triageFeedback('id1', { status: 'resolved', fixedInVersion: '2.10.61', adminNote: null });
        expect(accountRequest.mock.lastCall![0]).toBe('/v1/lmc/feedback/id1/triage');
        expect(accountRequest.mock.lastCall![1].method).toBe('PATCH');
        await deleteFeedback('id1');
        expect(accountRequest).toHaveBeenLastCalledWith('/v1/lmc/feedback/id1', { method: 'DELETE' });
    });

    it('loads screenshots with the account bearer token into revocable object URLs', async () => {
        const fetchMock = vi.fn().mockResolvedValue({ ok: true, blob: async () => new Blob(['x'], { type: 'image/png' }) });
        vi.stubGlobal('fetch', fetchMock);
        const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:https://yulor.example/42');
        const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

        await expect(fetchFeedbackAttachmentBlobUrl('/v1/lmc/feedback/attachments/abcd.png')).resolves.toBe('blob:https://yulor.example/42');
        expect(fetchMock.mock.calls[0][0]).toBe('https://yulor.example/v1/lmc/feedback/attachments/abcd.png');
        expect(fetchMock.mock.calls[0][1].headers).toEqual({ Authorization: 'Bearer tok-1' });

        // Never send the token anywhere but the attachment route.
        await expect(fetchFeedbackAttachmentBlobUrl('https://evil.example/x.png')).rejects.toThrow();
        await expect(fetchFeedbackAttachmentBlobUrl('/v1/lmc/feedback/attachments/../secrets.png')).rejects.toThrow();
        expect(fetchMock).toHaveBeenCalledTimes(1);

        fetchMock.mockResolvedValueOnce({ ok: false, status: 404 });
        await expect(fetchFeedbackAttachmentBlobUrl('/v1/lmc/feedback/attachments/missing.webp')).rejects.toMatchObject({ status: 404 });

        credentials.current = null;
        await expect(fetchFeedbackAttachmentBlobUrl('/v1/lmc/feedback/attachments/abcd.png')).rejects.toThrow('lmc.sharing.signInRequired');

        revokeFeedbackAttachmentBlobUrl('blob:https://yulor.example/42');
        revokeFeedbackAttachmentBlobUrl('data:image/png;base64,AAAA');
        revokeFeedbackAttachmentBlobUrl(null);
        expect(revokeObjectURL).toHaveBeenCalledTimes(1);
        expect(isFeedbackAttachmentUrl('/v1/lmc/feedback/attachments/a_b-1.jpeg')).toBe(true);
        expect(createObjectURL).toHaveBeenCalledTimes(1);
        createObjectURL.mockRestore();
        revokeObjectURL.mockRestore();
    });

    it('mirrors server screenshot rules client-side', () => {
        expect(validateFeedbackImage({ type: 'image/png', size: 1000 }, 0)).toBeNull();
        expect(validateFeedbackImage({ type: 'image/png', size: 5 * 1024 * 1024 }, 5)).toBeNull();
        expect(validateFeedbackImage({ type: 'image/gif', size: 1000 }, 0)).toBe('type');
        expect(validateFeedbackImage({ type: 'image/webp', size: 10 * 1024 * 1024 + 1 }, 0)).toBe('size');
        expect(validateFeedbackImage({ type: 'image/jpeg', size: 10 }, 6)).toBe('count');
        expect(stripDataUrlPrefix('data:image/png;base64,QUJD')).toBe('QUJD');
        expect(stripDataUrlPrefix('QUJD')).toBe('QUJD');
    });

    it('captures only non-sensitive environment fields and formats a compact caption', () => {
        const env = buildFeedbackEnvSnapshot({ appVersion: '2.10.61', platform: 'web', dark: true, width: 1440, height: 900, language: 'zh-Hans' });
        expect(env).toEqual({ appVersion: '2.10.61', platform: 'web', theme: 'dark', viewport: '1440×900', language: 'zh-Hans' });
        expect(formatFeedbackEnv(env)).toBe('v2.10.61 · web · dark · 1440×900 · zh-Hans');
        expect(formatFeedbackEnv(null)).toBe('');
        expect(formatFeedbackEnv({ appVersion: 7, platform: '' } as any)).toBe('');
    });

    it('toggles votes optimistically and maps statuses to restrained tones', () => {
        expect(applyOptimisticVote({ votedByMe: false, voteCount: 2 })).toEqual({ votedByMe: true, voteCount: 3 });
        expect(applyOptimisticVote({ votedByMe: true, voteCount: 0 })).toEqual({ votedByMe: false, voteCount: 0 });
        expect(feedbackStatusTone('open')).toBe('neutral');
        expect(feedbackStatusTone('planned')).toBe('accent');
        expect(feedbackStatusTone('resolved')).toBe('success');
        expect(isFeedbackTitleValid(' a ')).toBe(false);
        expect(isFeedbackTitleValid('ok')).toBe(true);
    });
});

describe('open-feedback badge store', () => {
    beforeEach(() => {
        accountRequest.mockReset();
        credentials.current = { token: 'tok-1' };
    });

    it('fetches the summary, keeps admins only, dedupes concurrent refreshes, and caps badge text', async () => {
        const { fetchFeedbackSummary, formatFeedbackBadgeCount, refreshOpenFeedbackCount, setOpenFeedbackCount } = await import('./apiFeedback');
        accountRequest.mockResolvedValue({ openCount: 4, total: 9, canManage: true });
        await fetchFeedbackSummary();
        expect(accountRequest).toHaveBeenLastCalledWith('/v1/lmc/feedback/summary', undefined);
        accountRequest.mockClear();
        const [a, b] = await Promise.all([refreshOpenFeedbackCount(), refreshOpenFeedbackCount()]);
        expect([a, b]).toEqual([4, 4]);
        expect(accountRequest).toHaveBeenCalledTimes(1);

        accountRequest.mockResolvedValue({ openCount: 7, total: 9, canManage: false });
        await expect(refreshOpenFeedbackCount()).resolves.toBe(0);

        // Signed out: never calls the server.
        accountRequest.mockClear();
        credentials.current = null;
        await expect(refreshOpenFeedbackCount()).resolves.toBe(0);
        expect(accountRequest).not.toHaveBeenCalled();

        setOpenFeedbackCount(-3);
        setOpenFeedbackCount(Number.NaN);
        expect(formatFeedbackBadgeCount(5)).toBe('5');
        expect(formatFeedbackBadgeCount(100)).toBe('99+');
    });
});
