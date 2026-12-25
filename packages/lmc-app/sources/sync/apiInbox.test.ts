import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    accountRequest: vi.fn(),
    getCredentials: vi.fn(),
    showToast: vi.fn(),
}));

vi.mock('./apiAccounts', () => ({
    accountRequest: mocks.accountRequest,
}));

vi.mock('./sync', () => ({
    sync: {
        getCredentials: mocks.getCredentials,
    },
}));

vi.mock('@/components/lmc/Toast', () => ({
    showToast: mocks.showToast,
}));

import {
    deleteInboxItemOptimistic,
    formatInboxBadgeCount,
    handleRealtimeInboxChanged,
    markAllInboxReadOptimistic,
    markInboxItemReadOptimistic,
    refreshInbox,
    resetInboxStoreForTests,
    type InboxNotificationItem,
} from './apiInbox';

function makeItem(id: string, patch: Partial<InboxNotificationItem> = {}): InboxNotificationItem {
    return {
        id,
        accountId: 'acc-1',
        kind: 'feedback_status',
        title: `Feedback ${id}`,
        body: `Body ${id}`,
        statusBadge: 'resolved',
        target: { type: 'feedback', id: `fb_${id}` },
        createdAt: 1798200000000,
        readAt: null,
        ...patch,
    };
}

describe('apiInbox store', () => {
    beforeEach(() => {
        resetInboxStoreForTests();
        mocks.accountRequest.mockReset();
        mocks.getCredentials.mockReset();
        mocks.showToast.mockReset();
        mocks.getCredentials.mockReturnValue({ token: 'tok-a' });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('loads inbox items, respects 10s cache, and announces only newly arrived unread items on realtime refresh', async () => {
        mocks.accountRequest.mockResolvedValueOnce({
            items: [makeItem('1')],
            unreadCount: 1,
            total: 1,
        });

        const first = await refreshInbox();
        expect(first.loaded).toBe(true);
        expect(first.unreadCount).toBe(1);
        expect(first.items).toHaveLength(1);
        expect(mocks.showToast).not.toHaveBeenCalled();

        // Cached within 10s when not forced.
        await refreshInbox();
        expect(mocks.accountRequest).toHaveBeenCalledTimes(1);

        // Realtime update arrives with a new unread item -> forces fetch & shows subtle toast.
        mocks.accountRequest.mockResolvedValueOnce({
            items: [makeItem('2', { title: '反馈已修复', body: '消息盒子上线' }), makeItem('1')],
            unreadCount: 2,
            total: 2,
        });
        handleRealtimeInboxChanged();
        await vi.waitFor(() => {
            expect(mocks.accountRequest).toHaveBeenCalledTimes(2);
            expect(mocks.showToast).toHaveBeenCalledTimes(1);
        });
        expect(mocks.showToast).toHaveBeenCalledWith('反馈已修复 · 消息盒子上线', 'info');
    });

    it('clears store on sign-out and isolates across account token switches', async () => {
        mocks.accountRequest.mockResolvedValueOnce({
            items: [makeItem('1')],
            unreadCount: 1,
            total: 1,
        });
        await refreshInbox();

        mocks.getCredentials.mockReturnValue(null);
        const signedOut = await refreshInbox();
        expect(signedOut.items).toEqual([]);
        expect(signedOut.unreadCount).toBe(0);
        expect(signedOut.loaded).toBe(false);

        mocks.getCredentials.mockReturnValue({ token: 'tok-b' });
        mocks.accountRequest.mockResolvedValueOnce({
            items: [makeItem('b1', { accountId: 'acc-2' })],
            unreadCount: 1,
            total: 1,
        });
        const nextAcc = await refreshInbox();
        expect(nextAcc.items.map((x) => x.id)).toEqual(['b1']);
    });

    it('marks single item read optimistically and rolls back on failure', async () => {
        mocks.accountRequest.mockResolvedValueOnce({
            items: [makeItem('1'), makeItem('2')],
            unreadCount: 2,
            total: 2,
        });
        await refreshInbox();

        mocks.accountRequest.mockRejectedValueOnce(new Error('network down'));
        await markInboxItemReadOptimistic('1');
        // Rolled back cleanly.
        const afterFail = await refreshInbox();
        expect(afterFail.unreadCount).toBe(2);
        expect(afterFail.items[0].readAt).toBeNull();

        mocks.accountRequest.mockResolvedValueOnce({ ok: true, unreadCount: 1 });
        await markInboxItemReadOptimistic('1');
        const afterOk = await refreshInbox();
        expect(afterOk.unreadCount).toBe(1);
        expect(afterOk.items[0].readAt).not.toBeNull();
    });

    it('marks all read and deletes items optimistically with rollback on error', async () => {
        mocks.accountRequest.mockResolvedValueOnce({
            items: [makeItem('1'), makeItem('2', { readAt: 1798100000000 })],
            unreadCount: 1,
            total: 2,
        });
        await refreshInbox();

        mocks.accountRequest.mockResolvedValueOnce({ ok: true, updatedCount: 1, unreadCount: 0 });
        expect(await markAllInboxReadOptimistic()).toBe(true);
        expect((await refreshInbox()).unreadCount).toBe(0);

        mocks.accountRequest.mockRejectedValueOnce(new Error('delete failed'));
        expect(await deleteInboxItemOptimistic('1')).toBe(false);
        expect((await refreshInbox()).items.map((x) => x.id)).toEqual(['1', '2']);

        mocks.accountRequest.mockResolvedValueOnce({ ok: true, unreadCount: 0 });
        expect(await deleteInboxItemOptimistic('1')).toBe(true);
        expect((await refreshInbox()).items.map((x) => x.id)).toEqual(['2']);
    });

    it('formats badge count cleanly up to 99+', () => {
        expect(formatInboxBadgeCount(0)).toBe('0');
        expect(formatInboxBadgeCount(5)).toBe('5');
        expect(formatInboxBadgeCount(99)).toBe('99');
        expect(formatInboxBadgeCount(100)).toBe('99+');
    });

    it('discards an older in-flight GET that overlaps an optimistic mutation and resyncs afterward', async () => {
        // Initial load populates 2 unread items.
        mocks.accountRequest.mockResolvedValueOnce({
            items: [makeItem('1'), makeItem('2')],
            unreadCount: 2,
            total: 2,
        });
        await refreshInbox();

        // Start a forced refresh (e.g. dialog opens) with a deferred GET.
        let resolveStaleGet!: (v: any) => void;
        mocks.accountRequest.mockImplementationOnce(() => new Promise((r) => { resolveStaleGet = r; }));
        const staleRefresh = refreshInbox({ force: true });

        // User marks item 1 read before the GET resolves.
        let resolveMarkRead!: (v: any) => void;
        mocks.accountRequest.mockImplementationOnce(() => new Promise((r) => { resolveMarkRead = r; }));
        const markPromise = markInboxItemReadOptimistic('1');

        // Stale GET lands first with item 1 still unread -> must NOT revert optimistic state!
        resolveStaleGet({
            items: [makeItem('1'), makeItem('2')],
            unreadCount: 2,
            total: 2,
        });
        await staleRefresh;

        // Follow-up resync GET queued once mutation settles.
        mocks.accountRequest.mockResolvedValueOnce({
            items: [makeItem('1', { readAt: 1798200001000 }), makeItem('2')],
            unreadCount: 1,
            total: 2,
        });

        resolveMarkRead({ ok: true, unreadCount: 1 });
        await markPromise;
        await vi.waitFor(() => {
            expect(mocks.accountRequest).toHaveBeenCalledTimes(4);
        });
        const settled = await refreshInbox();
        expect(settled.unreadCount).toBe(1);
        expect(settled.items.find((x) => x.id === '1')?.readAt).not.toBeNull();
    });

    it('ignores late mutation responses after an account token switch', async () => {
        mocks.accountRequest.mockResolvedValueOnce({
            items: [makeItem('a1', { accountId: 'acc-a' })],
            unreadCount: 1,
            total: 1,
        });
        await refreshInbox();

        let rejectOldDelete!: (err: Error) => void;
        mocks.accountRequest.mockImplementationOnce(() => new Promise((_res, rej) => { rejectOldDelete = rej; }));
        const oldDelete = deleteInboxItemOptimistic('a1');

        // Switch account before the old mutation settles.
        mocks.getCredentials.mockReturnValue({ token: 'tok-b' });
        mocks.accountRequest.mockResolvedValueOnce({
            items: [makeItem('b1', { accountId: 'acc-b' })],
            unreadCount: 1,
            total: 1,
        });
        await refreshInbox();

        // Old account's delete fails late -> must NOT reinsert a1 into account B's state!
        rejectOldDelete(new Error('old failure'));
        expect(await oldDelete).toBe(false);
        const current = await refreshInbox();
        expect(current.items.map((x) => x.id)).toEqual(['b1']);
        expect(current.unreadCount).toBe(1);
    });
});
