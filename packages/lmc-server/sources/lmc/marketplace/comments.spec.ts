import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountRole } from '../access/policy';
import { honorStore, resetHonorsStoreCacheForTests } from '../honors/store';
import { marketplaceCommentStore } from './comments';
import { registerMarketplaceRoutes } from './routes';

const tempDir = mkdtempSync(join(tmpdir(), 'yulor-mp-comments-'));
const prevMpPath = process.env.LMC_MARKETPLACE_PATH;
const prevCommentsPath = process.env.LMC_MARKETPLACE_COMMENTS_PATH;
const prevHonorsPath = process.env.LMC_MEMBER_HONORS_PATH;
const prevInvocationsPath = process.env.LMC_MARKETPLACE_INVOCATIONS_PATH;

interface TestUser {
    id: string;
    role: AccountRole;
    name: string;
    department?: string;
    deptIds?: string[];
}

const USERS: Record<string, TestUser> = {
    'admin-1': { id: 'admin-1', role: 'admin', name: 'Admin', department: 'Platform', deptIds: ['dept-platform'] },
    'coadmin-1': { id: 'coadmin-1', role: 'co_admin', name: 'CoAdmin', department: 'Platform', deptIds: ['dept-platform'] },
    'author-1': { id: 'author-1', role: 'member', name: 'Alice', department: 'Product', deptIds: ['dept-product'] },
    'member-2': { id: 'member-2', role: 'member', name: 'Bob', department: 'Design', deptIds: ['dept-design'] },
    'member-3': { id: 'member-3', role: 'member', name: 'Carol', department: 'Sales', deptIds: ['dept-sales'] },
};

async function buildApp(onCommentCreated = vi.fn()) {
    const app = Fastify();
    registerMarketplaceRoutes(app, {
        origin: 'https://yulor.example.com',
        verifyToken: async (token) => {
            const [userId, kind = 'web', extra] = token.split(':');
            if (!USERS[userId]) return null;
            return {
                userId,
                kind,
                extras: extra === 'group' ? { sessionId: 's1', machineId: 'm1', botMode: 'group' } : undefined,
            };
        },
        loadAccountRole: async (userId) => {
            const u = USERS[userId];
            return u ? { id: u.id, role: u.role, enabled: true } : null;
        },
        loadAuthorProfile: async (userId) => {
            const u = USERS[userId];
            return u ? { name: u.name, ...(u.department ? { department: u.department } : {}) } : null;
        },
        loadAccountAudienceContext: async (userId) => {
            const u = USERS[userId];
            return u ? { deptIds: u.deptIds ?? [] } : null;
        },
        onCommentCreated,
    });
    await app.ready();
    return { app, onCommentCreated };
}

function call(app: Awaited<ReturnType<typeof buildApp>>['app'], method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, token: string, payload?: unknown) {
    return app.inject({
        method,
        url,
        headers: {
            authorization: `Bearer ${token}`,
            ...(payload !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        payload: payload !== undefined ? JSON.stringify(payload) : undefined,
    });
}

describe('marketplace discussion comments', () => {
    let caseSeq = 0;

    beforeEach(() => {
        caseSeq += 1;
        const caseDir = join(tempDir, `case-${caseSeq}`);
        process.env.LMC_MARKETPLACE_PATH = join(caseDir, 'marketplace.json');
        process.env.LMC_MARKETPLACE_COMMENTS_PATH = join(caseDir, 'comments.json');
        process.env.LMC_MEMBER_HONORS_PATH = join(caseDir, 'honors.json');
        process.env.LMC_MARKETPLACE_INVOCATIONS_PATH = join(caseDir, 'invocations.json');
        marketplaceCommentStore.resetForTests();
        resetHonorsStoreCacheForTests();
    });

    afterAll(() => {
        if (prevMpPath === undefined) delete process.env.LMC_MARKETPLACE_PATH; else process.env.LMC_MARKETPLACE_PATH = prevMpPath;
        if (prevCommentsPath === undefined) delete process.env.LMC_MARKETPLACE_COMMENTS_PATH; else process.env.LMC_MARKETPLACE_COMMENTS_PATH = prevCommentsPath;
        if (prevHonorsPath === undefined) delete process.env.LMC_MEMBER_HONORS_PATH; else process.env.LMC_MEMBER_HONORS_PATH = prevHonorsPath;
        if (prevInvocationsPath === undefined) delete process.env.LMC_MARKETPLACE_INVOCATIONS_PATH; else process.env.LMC_MARKETPLACE_INVOCATIONS_PATH = prevInvocationsPath;
        marketplaceCommentStore.resetForTests();
        resetHonorsStoreCacheForTests();
        rmSync(tempDir, { recursive: true, force: true });
    });

    it('supports commenting on builtin, team, and published community items, notifies the author, enforces delete RBAC, and cleans up on delete/promote', async () => {
        const { app, onCommentCreated } = await buildApp();
        try {
            // 1. Built-in item allows comments from any signed-in member.
            const listInitial = await call(app, 'GET', '/v1/lmc/marketplace', 'member-2:web');
            const builtin = listInitial.json().items.find((i: any) => i.scope === 'builtin');
            expect(builtin.commentable).toBe(true);
            expect(builtin.commentCount).toBe(0);

            const postBuiltin = await call(app, 'POST', `/v1/lmc/marketplace/items/${builtin.id}/comments`, 'member-2:web', {
                body: '  很好用\r\n\r\n推荐开启  ',
            });
            expect(postBuiltin.statusCode).toBe(201);
            expect(postBuiltin.json().comment).toMatchObject({
                authorAccountId: 'member-2',
                authorName: 'Bob',
                authorDepartment: 'Design',
                body: '很好用\n\n推荐开启',
                isAuthor: false,
                isOfficial: false,
                canDelete: true,
            });
            expect(onCommentCreated).not.toHaveBeenCalled();

            // 2. Author creates a personal skill, cannot comment privately, then shares & gets approved.
            const created = await call(app, 'POST', '/v1/lmc/marketplace/custom', 'author-1:web', {
                kind: 'skill',
                name: 'SQL 校验助手',
                description: '自动检查 SQL 规范',
                skill: { slug: 'sql-guard', content: '# SQL Guard\nCheck SELECT only.' },
            });
            expect(created.statusCode).toBe(200);
            const personalId = created.json().item.id;

            const privateComment = await call(app, 'POST', `/v1/lmc/marketplace/items/${personalId}/comments`, 'author-1:web', { body: 'note' });
            expect(privateComment.statusCode).toBe(400);
            expect(privateComment.json().code).toBe('comments_unsupported');

            const shared = await call(app, 'POST', `/v1/lmc/marketplace/custom/${personalId}/share`, 'author-1:web', { shared: true });
            const sharedId = shared.json().item.personal.communityShare.sharedItemId;

            // Pending review: non-author cannot see (404); author can read (200) but cannot post (409).
            expect((await call(app, 'GET', `/v1/lmc/marketplace/items/${sharedId}/comments`, 'member-2:web')).statusCode).toBe(404);
            expect((await call(app, 'GET', `/v1/lmc/marketplace/items/${sharedId}/comments`, 'author-1:web')).statusCode).toBe(200);
            expect((await call(app, 'POST', `/v1/lmc/marketplace/items/${sharedId}/comments`, 'author-1:web', { body: 'hi' })).statusCode).toBe(409);

            // Manager approves -> published.
            expect((await call(app, 'POST', `/v1/lmc/marketplace/admin/community/${sharedId}/review`, 'admin-1:web', { action: 'approve' })).statusCode).toBe(200);

            // Teammate comments -> notifies author.
            const c1 = await call(app, 'POST', `/v1/lmc/marketplace/items/${sharedId}/comments`, 'member-2:web', { body: '帮大忙了！' });
            expect(c1.statusCode).toBe(201);
            const c1Id = c1.json().comment.id;
            await new Promise((r) => setTimeout(r, 10));
            expect(onCommentCreated).toHaveBeenCalledTimes(1);
            expect(onCommentCreated).toHaveBeenCalledWith(expect.objectContaining({
                actorAccountId: 'member-2',
                authorAccountId: 'author-1',
                itemName: 'SQL 校验助手',
                body: '帮大忙了！',
            }));

            // Author replies -> marked isAuthor=true, does NOT self-notify.
            const c2 = await call(app, 'POST', `/v1/lmc/marketplace/items/${sharedId}/comments`, 'author-1:web', { body: '感谢反馈，欢迎提改进建议' });
            expect(c2.statusCode).toBe(201);
            expect(c2.json().comment.isAuthor).toBe(true);
            expect(c2.json().comment.isOfficial).toBe(false);
            await new Promise((r) => setTimeout(r, 10));
            expect(onCommentCreated).toHaveBeenCalledTimes(1);

            // Co-admin replies -> marked isOfficial=true.
            const c3 = await call(app, 'POST', `/v1/lmc/marketplace/items/${sharedId}/comments`, 'coadmin-1:web', { body: '官方推荐' });
            expect(c3.statusCode).toBe(201);
            expect(c3.json().comment.isOfficial).toBe(true);

            // List view reflects commentCount on both community item AND author's personal.communityShare.
            const authorList = await call(app, 'GET', '/v1/lmc/marketplace', 'author-1:web');
            const personalView = authorList.json().items.find((i: any) => i.id === personalId);
            const communityView = authorList.json().items.find((i: any) => i.id === sharedId);
            expect(personalView.personal.communityShare.commentCount).toBe(3);
            expect(communityView.commentCount).toBe(3);
            expect(communityView.latestCommentAt).toBeGreaterThan(0);

            // Another member cannot delete Bob's comment; co-admin can delete; Bob could delete own.
            expect((await call(app, 'DELETE', `/v1/lmc/marketplace/items/${sharedId}/comments/${c1Id}`, 'member-3:web')).statusCode).toBe(403);
            const delByCoAdmin = await call(app, 'DELETE', `/v1/lmc/marketplace/items/${sharedId}/comments/${c1Id}`, 'coadmin-1:web');
            expect(delByCoAdmin.statusCode).toBe(200);
            expect(delByCoAdmin.json().commentCount).toBe(2);

            // Promote to official Team item -> comments migrate seamlessly to new teamItemId!
            const promoted = await call(app, 'POST', `/v1/lmc/marketplace/admin/community/${sharedId}/promote-to-team`, 'admin-1:web', {
                policy: 'optional',
            });
            expect(promoted.statusCode).toBe(200);
            const teamItemId = promoted.json().teamItemId;
            const migrated = await call(app, 'GET', `/v1/lmc/marketplace/items/${teamItemId}/comments`, 'member-2:web');
            expect(migrated.statusCode).toBe(200);
            expect(migrated.json().total).toBe(2);
            expect(migrated.json().comments[0].itemId).toBe(teamItemId);

            // Deleting the team item cleans up its comments.
            expect((await call(app, 'DELETE', `/v1/lmc/marketplace/admin/items/${teamItemId}`, 'admin-1:web')).statusCode).toBe(200);
            expect(marketplaceCommentStore.list(teamItemId)).toHaveLength(0);
        } finally {
            await app.close();
        }
    });

    it('enforces audience isolation, token kinds, group-bot block, rate limiting, and community toggle', async () => {
        const { app } = await buildApp();
        try {
            // Create a targeted team item visible only to Product dept (author-1).
            const createdTeam = await call(app, 'POST', '/v1/lmc/marketplace/admin/items', 'admin-1:web', {
                kind: 'context',
                name: '产品内部规范',
                description: '仅产品部可见',
                policy: 'optional',
                audience: { mode: 'targeted', deptIds: ['dept-product'], accountIds: [] },
                context: { slug: 'product-internal', content: 'Internal guide' },
            });
            expect(createdTeam.statusCode).toBe(200);
            const teamId = createdTeam.json().item.id;

            // Outside audience member gets 404 on GET and POST.
            expect((await call(app, 'GET', `/v1/lmc/marketplace/items/${teamId}/comments`, 'member-3:web')).statusCode).toBe(404);
            expect((await call(app, 'POST', `/v1/lmc/marketplace/items/${teamId}/comments`, 'member-3:web', { body: 'probe' })).statusCode).toBe(404);

            // Inside audience member can read and post; session token can read (canComment=false) but not post; group bot blocked on read.
            const readSession = await call(app, 'GET', `/v1/lmc/marketplace/items/${teamId}/comments`, 'author-1:session');
            expect(readSession.statusCode).toBe(200);
            expect(readSession.json().canComment).toBe(false);
            expect((await call(app, 'POST', `/v1/lmc/marketplace/items/${teamId}/comments`, 'author-1:session', { body: 'nope' })).statusCode).toBe(403);
            expect((await call(app, 'GET', `/v1/lmc/marketplace/items/${teamId}/comments`, 'author-1:session:group')).statusCode).toBe(403);

            // Rate limit: 6 posts allowed per minute, 7th returns 429.
            for (let i = 1; i <= 6; i += 1) {
                const res = await call(app, 'POST', `/v1/lmc/marketplace/items/${teamId}/comments`, 'author-1:web', { body: `comment ${i}` });
                expect(res.statusCode).toBe(201);
            }
            const limited = await call(app, 'POST', `/v1/lmc/marketplace/items/${teamId}/comments`, 'author-1:web', { body: 'comment 7' });
            expect(limited.statusCode).toBe(429);
            expect(limited.json().code).toBe('rate_limited');

            // Disabling marketplaceCommentsEnabled blocks all comment endpoints and strips commentable from list.
            honorStore.updateCommunityConfig({ actorId: 'admin-1', patch: { marketplaceCommentsEnabled: false }, nowMs: Date.now() });
            expect((await call(app, 'GET', `/v1/lmc/marketplace/items/${teamId}/comments`, 'author-1:web')).statusCode).toBe(403);
            expect((await call(app, 'POST', `/v1/lmc/marketplace/items/${teamId}/comments`, 'admin-1:web', { body: 'off' })).statusCode).toBe(403);
            const listDisabled = await call(app, 'GET', '/v1/lmc/marketplace', 'author-1:web');
            const disabledView = listDisabled.json().items.find((i: any) => i.id === teamId);
            expect(disabledView.commentable).toBeUndefined();
        } finally {
            await app.close();
        }
    });

    it('supports comment tags, same-item reply threading with deletion snapshots, and helpful upvote toggles without leaking voterIds', async () => {
        const notifications: Array<{
            actorAccountId: string;
            authorAccountId?: string | null;
            replyToAuthorAccountId?: string | null;
            tag?: string | null;
            body: string;
        }> = [];
        const app = Fastify();
        const roleMap: Record<string, AccountRole> = {
            admin_1: 'admin',
            alice: 'member',
            bob: 'member',
        };
        registerMarketplaceRoutes(app, {
            origin: 'https://yulor.example',
            verifyToken: async (token) => (token && roleMap[token] ? { userId: token, kind: 'web' } : null),
            loadAccountRole: async (id) => (roleMap[id] ? { id, role: roleMap[id], enabled: true } : null),
            loadAuthorProfile: async (id) => ({ name: id === 'alice' ? 'Alice' : id === 'bob' ? 'Bob' : 'Admin', department: 'Eng' }),
            onCommentCreated: (input) => { notifications.push(input); },
        });
        await app.ready();
        try {
            // Post tagged top-level comment on built-in `lmc`
            const c1 = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/items/lmc/comments',
                headers: { authorization: 'Bearer alice' },
                payload: { body: '配合快捷命令用非常顺手', tag: 'tip' },
            });
            expect(c1.statusCode).toBe(201);
            const first = c1.json().comment;
            expect(first.tag).toBe('tip');
            expect(first.likeCount).toBe(0);
            expect(first.likedByMe).toBe(false);
            expect(first.voterIds).toBeUndefined();

            // Bob replies to Alice's comment -> notifies Alice even on a built-in item
            const c2 = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/items/lmc/comments',
                headers: { authorization: 'Bearer bob' },
                payload: { body: '同意，建议补充一下参数说明', tag: 'idea', replyToCommentId: first.id },
            });
            expect(c2.statusCode).toBe(201);
            const reply = c2.json().comment;
            expect(reply.tag).toBe('idea');
            expect(reply.replyToCommentId).toBe(first.id);
            expect(reply.replyToAuthorName).toBe('Alice');
            expect(reply.replyToExcerpt).toBe('配合快捷命令用非常顺手');
            expect(notifications).toHaveLength(1);
            expect(notifications[0].replyToAuthorAccountId).toBe('alice');

            // Invalid/missing replyToCommentId rejected with 400
            const badReply = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/items/lmc/comments',
                headers: { authorization: 'Bearer bob' },
                payload: { body: 'Bad ref', replyToCommentId: 'mpc_nonexistent' },
            });
            expect(badReply.statusCode).toBe(400);
            expect(badReply.json().code).toBe('invalid_reply_target');

            // Toggle helpful like on reply (on then off)
            const likeOn = await app.inject({
                method: 'POST',
                url: `/v1/lmc/marketplace/items/lmc/comments/${encodeURIComponent(reply.id)}/like`,
                headers: { authorization: 'Bearer alice' },
                payload: {},
            });
            expect(likeOn.statusCode).toBe(200);
            expect(likeOn.json()).toMatchObject({ commentId: reply.id, liked: true, likeCount: 1 });

            // Alice deletes her parent comment -> Bob's reply retains snapshotted quote & Alice's like
            const delParent = await app.inject({
                method: 'DELETE',
                url: `/v1/lmc/marketplace/items/lmc/comments/${encodeURIComponent(first.id)}`,
                headers: { authorization: 'Bearer alice' },
            });
            expect(delParent.statusCode).toBe(200);

            const listAfter = await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/items/lmc/comments',
                headers: { authorization: 'Bearer alice' },
            });
            expect(listAfter.statusCode).toBe(200);
            const remaining = listAfter.json().comments;
            expect(remaining).toHaveLength(1);
            expect(remaining[0]).toMatchObject({
                id: reply.id,
                replyToAuthorName: 'Alice',
                replyToExcerpt: '配合快捷命令用非常顺手',
                likeCount: 1,
                likedByMe: true,
            });
            expect(remaining[0].voterIds).toBeUndefined();

            // Unlike explicitly
            const likeOff = await app.inject({
                method: 'POST',
                url: `/v1/lmc/marketplace/items/lmc/comments/${encodeURIComponent(reply.id)}/like`,
                headers: { authorization: 'Bearer alice' },
                payload: { liked: false },
            });
            expect(likeOff.statusCode).toBe(200);
            expect(likeOff.json()).toMatchObject({ liked: false, likeCount: 0 });
        } finally {
            await app.close();
        }
    });
});
