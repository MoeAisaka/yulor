import Fastify from 'fastify';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_INBOX_ITEMS_PER_ACCOUNT, notificationInboxStore } from './inboxStore';
import { registerNotificationRoutes, resetNotificationRateLimitsForTests } from './routes';
import { notifyCommunityPostFeatured, notifyFeedbackProgress, notifyWorkshopReviewed } from './service';

describe('notificationInboxStore & inbox HTTP routes', () => {
    let dir = '';
    let prevInboxPath: string | undefined;
    let prevPrefsPath: string | undefined;

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'lmc-inbox-test-'));
        prevInboxPath = process.env.LMC_INBOX_PATH;
        prevPrefsPath = process.env.LMC_NOTIFICATIONS_PATH;
        process.env.LMC_INBOX_PATH = join(dir, 'lmc-inbox.json');
        process.env.LMC_NOTIFICATIONS_PATH = join(dir, 'lmc-notifications.json');
        notificationInboxStore.resetCacheForTests();
        resetNotificationRateLimitsForTests();
    });

    afterEach(() => {
        if (prevInboxPath === undefined) delete process.env.LMC_INBOX_PATH;
        else process.env.LMC_INBOX_PATH = prevInboxPath;
        if (prevPrefsPath === undefined) delete process.env.LMC_NOTIFICATIONS_PATH;
        else process.env.LMC_NOTIFICATIONS_PATH = prevPrefsPath;
        notificationInboxStore.resetCacheForTests();
        rmSync(dir, { recursive: true, force: true });
    });

    it('records feedback progress, featured posts, and workshop reviews into recipient inbox without notifying the actor', async () => {
        const realtime: string[][] = [];
        const deps = {
            origin: 'https://yulor.example',
            deliverWebPush: vi.fn(async () => undefined),
            loadRecipient: async (accountId: string) => ({ accountId, role: 'member' as const, dingtalkUserId: null }),
            recordInbox: (inputs: Parameters<typeof notificationInboxStore.appendMany>[0], nowMs?: number) => {
                notificationInboxStore.appendMany(inputs, nowMs);
            },
            notifyInboxRealtime: (ids: string[]) => { realtime.push(ids); },
            now: () => 1_798_200_000_000,
        };

        // Self-triage must NOT write an inbox record.
        await notifyFeedbackProgress(deps, {
            actorAccountId: 'acct_alice',
            authorAccountId: 'acct_alice',
            itemId: 'fb_self',
            title: 'Self feedback',
            kind: 'status',
            status: 'confirmed',
        });
        expect(notificationInboxStore.list('acct_alice').total).toBe(0);

        await notifyFeedbackProgress(deps, {
            actorAccountId: 'acct_admin',
            authorAccountId: 'acct_alice',
            itemId: 'fb_123',
            title: '产品反馈状态提醒',
            kind: 'status',
            status: 'resolved',
            fixedInVersion: '2.10.151',
            noteOrComment: '已上线消息盒子',
        });
        await notifyCommunityPostFeatured(deps, {
            actorAccountId: 'acct_admin',
            authorAccountId: 'acct_alice',
            itemId: 'plaza_9',
            title: '实用技巧分享',
        });
        await notifyWorkshopReviewed(deps, {
            actorAccountId: 'acct_admin',
            creatorAccountId: 'acct_bob',
            itemName: '星光称号',
            decision: 'approve',
        });

        const alice = notificationInboxStore.list('acct_alice');
        expect(alice.total).toBe(2);
        expect(alice.unreadCount).toBe(2);
        expect(alice.items[0]).toMatchObject({
            kind: 'community_featured',
            target: { type: 'plaza', id: 'plaza_9' },
            statusBadge: 'featured',
        });
        expect(alice.items[1]).toMatchObject({
            kind: 'feedback_status',
            title: '产品反馈状态提醒',
            statusBadge: 'resolved',
            target: { type: 'feedback', id: 'fb_123' },
        });
        expect(alice.items[1].body).toContain('v2.10.151');
        expect(alice.items[1].body).toContain('已上线消息盒子');

        const bob = notificationInboxStore.list('acct_bob');
        expect(bob.total).toBe(1);
        expect(bob.items[0].kind).toBe('workshop_review');
        expect(realtime).toEqual([['acct_alice'], ['acct_alice'], ['acct_bob']]);
    });

    it('caps per-account inbox history at MAX_INBOX_ITEMS_PER_ACCOUNT keeping newest first', () => {
        for (let i = 0; i < MAX_INBOX_ITEMS_PER_ACCOUNT + 15; i += 1) {
            notificationInboxStore.appendMany([{
                accountId: 'acct_cap',
                kind: 'feedback_status',
                title: `Item ${i}`,
                body: `Body ${i}`,
            }], 1_000 + i);
        }
        const res = notificationInboxStore.list('acct_cap', { limit: 100 });
        expect(res.total).toBe(MAX_INBOX_ITEMS_PER_ACCOUNT);
        expect(res.items[0].title).toBe(`Item ${MAX_INBOX_ITEMS_PER_ACCOUNT + 14}`);
        expect(res.items[res.items.length - 1].title).toBe('Item 15');
    });

    it('enforces per-account isolation, web-only auth, mark-read, read-all, and delete on HTTP routes', async () => {
        const app = Fastify();
        const tokens: Record<string, { userId: string; kind: string }> = {
            tok_alice: { userId: 'acct_alice', kind: 'web' },
            tok_bob: { userId: 'acct_bob', kind: 'web' },
            tok_session: { userId: 'acct_alice', kind: 'session' },
        };
        const emitted: string[][] = [];
        registerNotificationRoutes(app, {
            origin: 'https://yulor.example',
            verifyToken: async (tok) => tokens[tok] ?? null,
            loadAccountRole: async (userId) => ({ id: userId, role: 'member', enabled: true }),
            resolveDingtalkStatus: async () => ({ botActive: false, bound: false, userId: null }),
            sendDingtalkTestDm: async () => false,
            notifyInboxRealtime: (ids) => { emitted.push(ids); },
            now: () => 1_798_200_000_000,
        });
        await app.ready();

        const [n1, n2] = notificationInboxStore.appendMany([
            { accountId: 'acct_alice', kind: 'feedback_status', title: 'A1', body: '已确认', statusBadge: 'confirmed', target: { type: 'feedback', id: 'fb_1' } },
            { accountId: 'acct_alice', kind: 'feedback_reply', title: 'A2', body: '官方回复', statusBadge: 'official_reply', target: { type: 'feedback', id: 'fb_2' } },
            { accountId: 'acct_bob', kind: 'feedback_status', title: 'B1', body: '已修复', statusBadge: 'resolved', target: { type: 'feedback', id: 'fb_3' } },
        ], 1_798_200_000_000);

        // Session tokens are rejected (403 web_required).
        const sessRes = await app.inject({ method: 'GET', url: '/v1/lmc/notifications/inbox', headers: { authorization: 'Bearer tok_session' } });
        expect(sessRes.statusCode).toBe(403);

        // Alice sees only her own 2 unread items.
        const listRes = await app.inject({ method: 'GET', url: '/v1/lmc/notifications/inbox', headers: { authorization: 'Bearer tok_alice' } });
        expect(listRes.statusCode).toBe(200);
        expect(listRes.json()).toMatchObject({ unreadCount: 2, total: 2 });

        // Bob cannot read or delete Alice's notification (404).
        const crossRead = await app.inject({ method: 'POST', url: `/v1/lmc/notifications/inbox/${n1.id}/read`, headers: { authorization: 'Bearer tok_bob' } });
        expect(crossRead.statusCode).toBe(404);
        const crossDel = await app.inject({ method: 'DELETE', url: `/v1/lmc/notifications/inbox/${n1.id}`, headers: { authorization: 'Bearer tok_bob' } });
        expect(crossDel.statusCode).toBe(404);

        // Alice marks n1 read -> unreadCount becomes 1, filter=unread returns only n2.
        const readRes = await app.inject({ method: 'POST', url: `/v1/lmc/notifications/inbox/${n1.id}/read`, headers: { authorization: 'Bearer tok_alice' } });
        expect(readRes.statusCode).toBe(200);
        expect(readRes.json()).toEqual({ ok: true, unreadCount: 1 });

        const unreadRes = await app.inject({ method: 'GET', url: '/v1/lmc/notifications/inbox?filter=unread', headers: { authorization: 'Bearer tok_alice' } });
        expect(unreadRes.json().items.map((x: any) => x.id)).toEqual([n2.id]);

        // Mark all read -> unreadCount 0.
        const allRes = await app.inject({ method: 'POST', url: '/v1/lmc/notifications/inbox/read-all', headers: { authorization: 'Bearer tok_alice' } });
        expect(allRes.statusCode).toBe(200);
        expect(allRes.json()).toEqual({ ok: true, updatedCount: 1, unreadCount: 0 });

        // Delete n1 -> total becomes 1.
        const delRes = await app.inject({ method: 'DELETE', url: `/v1/lmc/notifications/inbox/${n1.id}`, headers: { authorization: 'Bearer tok_alice' } });
        expect(delRes.statusCode).toBe(200);
        expect(notificationInboxStore.list('acct_alice').total).toBe(1);
        expect(notificationInboxStore.list('acct_bob').total).toBe(1);
        expect(emitted).toEqual([['acct_alice'], ['acct_alice'], ['acct_alice']]);

        await app.close();
    });

    it('throws on malformed byAccount on strict write so corrupt data is never silently wiped', () => {
        writeFileSync(process.env.LMC_INBOX_PATH!, JSON.stringify({ version: 1, updatedAt: 1, byAccount: ['corrupt'] }), 'utf8');
        notificationInboxStore.resetCacheForTests();
        expect(() => notificationInboxStore.appendMany([{
            accountId: 'acct_x',
            kind: 'feedback_status',
            title: 'T',
            body: 'B',
        }], 1_798_200_000_000)).toThrow(/byAccount/i);
    });
});
