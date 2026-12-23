import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { connect as netConnect } from 'node:net';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AccountRole } from '../access/policy';
import { registerFeedbackRoutes, resetFeedbackRateLimitsForTests } from './routes';
import { formatFeedbackAdminNotification, notifyAdminsOfNewFeedback } from './notify';
import { feedbackStore, SAFE_ATTACHMENT_NAME_RE } from './store';

const VALID_PNG = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const VALID_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const VALID_WEBP = Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00', 'binary');

describe('feedback board store and Fastify routes', () => {
    const prevDataDir = process.env.DATA_DIR;
    let tempDir = '';
    let clock = 1_797_600_000_000;

    const ORIGIN = 'https://yulor.example.test';
    const TOKENS: Record<string, { userId: string; kind: string; extras?: unknown }> = {
        'admin-web': { userId: 'acct_admin', kind: 'web' },
        'coadmin-web': { userId: 'acct_coadmin', kind: 'web' },
        'member-a-web': { userId: 'acct_a', kind: 'web' },
        'member-b-web': { userId: 'acct_b', kind: 'web' },
        'member-a-session': { userId: 'acct_a', kind: 'session' },
        'group-bot-session': { userId: 'acct_admin', kind: 'session', extras: { sessionId: 'sess_grp', machineId: 'mach_1', botMode: 'group' } },
    };
    const ACCOUNTS: Record<string, { id: string; role: AccountRole; enabled: boolean }> = {
        acct_admin: { id: 'acct_admin', role: 'admin', enabled: true },
        acct_coadmin: { id: 'acct_coadmin', role: 'co_admin', enabled: true },
        acct_a: { id: 'acct_a', role: 'member', enabled: true },
        acct_b: { id: 'acct_b', role: 'member', enabled: true },
    };
    const MEMBERS = [
        { id: 'acct_admin', displayName: 'Admin User', department: { topDeptName: 'Platform' } },
        { id: 'acct_coadmin', displayName: 'CoAdmin User', department: { topDeptName: 'Platform' } },
        { id: 'acct_a', displayName: 'Alice', department: { topDeptName: 'Product' } },
        { id: 'acct_b', displayName: 'Bob', department: { topDeptName: 'Design' } },
    ];

    beforeEach(() => {
        tempDir = mkdtempSync(join(tmpdir(), 'lmc-feedback-test-'));
        process.env.DATA_DIR = tempDir;
        clock = 1_797_600_000_000;
        resetFeedbackRateLimitsForTests();
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    });

    function buildApp() {
        const app = Fastify();
        registerFeedbackRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (token) => TOKENS[token] ?? null,
            loadAccountRole: async (userId) => ACCOUNTS[userId] ?? null,
            listMembers: async () => MEMBERS,
            now: () => clock,
        });
        return app;
    }

    it('supports full lifecycle: create with screenshots, list/filter/sort/counts, vote toggle, comments, triage, and delete with attachment cleanup', async () => {
        const app = buildApp();
        try {
            // 1. Create feedback with valid PNG + WEBP screenshots
            const createRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/feedback',
                headers: { authorization: 'Bearer member-a-web', origin: ORIGIN },
                payload: {
                    category: 'bug',
                    title: 'Mermaid diagram fails to zoom',
                    description: 'Clicking a rendered diagram does not open fullscreen preview.',
                    env: { appVersion: '2.10.60', platform: 'web', theme: 'dark', viewport: '1440x900', language: 'zh-Hans' },
                    attachments: [
                        { mimeType: 'image/png', base64: VALID_PNG.toString('base64') },
                        { mimeType: 'image/webp', base64: `data:image/webp;base64,${VALID_WEBP.toString('base64')}` },
                    ],
                },
            });
            expect(createRes.statusCode).toBe(201);
            const created = createRes.json().item;
            expect(created.id).toMatch(/^fb_[a-f0-9]{12}$/);
            expect(created.authorName).toBe('Alice');
            expect(created.authorDepartment).toBe('Product');
            expect(created.status).toBe('open');
            expect(created.voteCount).toBe(1);
            expect(created.votedByMe).toBe(true);
            expect(created.canDelete).toBe(true);
            expect(typeof created.createdAt).toBe('number');
            expect(created.statusUpdatedAt).toBeNull();
            expect(created.voterIds).toBeUndefined();
            expect(created.attachments).toHaveLength(2);
            expect(SAFE_ATTACHMENT_NAME_RE.test(created.attachments[0].fileName)).toBe(true);

            // Verify 0600 permissions on stored JSON and image files
            const jsonMode = statSync(join(tempDir, 'lmc-feedback.json')).mode & 0o777;
            expect(jsonMode).toBe(0o600);
            const attPath = join(tempDir, 'lmc-feedback-attachments', created.attachments[0].fileName);
            expect(existsSync(attPath)).toBe(true);
            expect(statSync(attPath).mode & 0o777).toBe(0o600);

            // 2. Fetch stored screenshot with security headers
            const imgRes = await app.inject({
                method: 'GET',
                url: created.attachments[0].url,
                headers: { authorization: 'Bearer member-b-web' },
            });
            expect(imgRes.statusCode).toBe(200);
            expect(imgRes.headers['content-type']).toBe('image/png');
            expect(imgRes.headers['x-content-type-options']).toBe('nosniff');
            expect(imgRes.headers['content-security-policy']).toBe('sandbox');
            expect(imgRes.rawPayload.equals(VALID_PNG)).toBe(true);

            // 3. Create a second feedback by Bob to test filters, search, counts & vote sorting
            clock += 5_000;
            const createBRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/feedback',
                headers: { authorization: 'Bearer member-b-web' },
                payload: { category: 'feature', title: 'Export sidebar list', description: 'Nice to have' },
            });
            expect(createBRes.statusCode).toBe(201);
            const itemB = createBRes.json().item;

            // Bob upvotes Alice's bug (Alice's bug now has 2 votes; Bob's feature has 1)
            const voteRes = await app.inject({
                method: 'POST',
                url: `/v1/lmc/feedback/${created.id}/vote`,
                headers: { authorization: 'Bearer member-b-web' },
            });
            expect(voteRes.statusCode).toBe(200);
            expect(voteRes.json()).toEqual({ id: created.id, votedByMe: true, voteCount: 2 });

            // List sorted by votes vs newest, plus full counts preserved under filters
            const byVotes = await app.inject({
                method: 'GET',
                url: '/v1/lmc/feedback?sort=votes&category=bug',
                headers: { authorization: 'Bearer member-a-session' },
            });
            expect(byVotes.statusCode).toBe(200);
            expect(byVotes.json().items.map((x: any) => x.id)).toEqual([created.id]);
            expect(byVotes.json().counts).toEqual({
                open: 2,
                confirmed: 0,
                planned: 0,
                resolved: 0,
                wont_fix: 0,
                total: 2,
                mine: 1,
                plazaTotal: 0,
                plazaFeatured: 0,
                plazaMine: 0,
                byTopic: { share: 0, playbook: 0, showcase: 0, lounge: 0 },
            });
            expect(byVotes.json().viewer).toEqual({ accountId: 'acct_a', canManage: false });

            // Toggle vote off
            const unvoteRes = await app.inject({
                method: 'POST',
                url: `/v1/lmc/feedback/${created.id}/vote`,
                headers: { authorization: 'Bearer member-b-web' },
            });
            expect(unvoteRes.json()).toEqual({ id: created.id, votedByMe: false, voteCount: 1 });

            // 4. Co-admin adds an official comment -> Alice can no longer self-delete once another user replied
            clock += 5_000;
            const commentRes = await app.inject({
                method: 'POST',
                url: `/v1/lmc/feedback/${created.id}/comments`,
                headers: { authorization: 'Bearer coadmin-web' },
                payload: { body: 'Reproduced and scheduled for v2.10.61.' },
            });
            expect(commentRes.statusCode).toBe(201);
            expect(commentRes.json().comment.isOfficial).toBe(true);
            expect(commentRes.json().comment.authorName).toBe('CoAdmin User');

            const aliceDeleteBlocked = await app.inject({
                method: 'DELETE',
                url: `/v1/lmc/feedback/${created.id}`,
                headers: { authorization: 'Bearer member-a-web' },
            });
            expect(aliceDeleteBlocked.statusCode).toBe(403);

            // 5. Member triage is 403; admin triage updates status, fixedInVersion & adminNote
            const memberTriage = await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/feedback/${created.id}/triage`,
                headers: { authorization: 'Bearer member-a-web' },
                payload: { status: 'resolved' },
            });
            expect(memberTriage.statusCode).toBe(403);

            clock += 5_000;
            const adminTriage = await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/feedback/${created.id}/triage`,
                headers: { authorization: 'Bearer admin-web' },
                payload: { status: 'resolved', fixedInVersion: '2.10.61', adminNote: 'Fixed ID collision and added zoom viewer.' },
            });
            expect(adminTriage.statusCode).toBe(200);
            const triaged = adminTriage.json().item;
            expect(triaged.status).toBe('resolved');
            expect(triaged.fixedInVersion).toBe('2.10.61');
            expect(triaged.adminNote).toBe('Fixed ID collision and added zoom viewer.');
            expect(triaged.statusUpdatedAt).toBe(clock);
            expect(triaged.statusUpdatedByName).toBe('Admin User');

            // 6. Author deletes untouched open item (Bob's feature) -> 200
            const bobDelete = await app.inject({
                method: 'DELETE',
                url: `/v1/lmc/feedback/${itemB.id}`,
                headers: { authorization: 'Bearer member-b-web' },
            });
            expect(bobDelete.statusCode).toBe(200);

            // 7. Admin deletes Alice's item -> unlinks attachment files from disk
            const adminDelete = await app.inject({
                method: 'DELETE',
                url: `/v1/lmc/feedback/${created.id}`,
                headers: { authorization: 'Bearer admin-web' },
            });
            expect(adminDelete.statusCode).toBe(200);
            expect(existsSync(attPath)).toBe(false);
        } finally {
            await app.close();
        }
    });

    it('enforces attachment magic-byte checks, zero orphan files on partial failure, traversal/symlink containment, origin check, group-bot block, and rate limit', async () => {
        const app = buildApp();
        try {
            // Origin mismatch -> 403
            const badOrigin = await app.inject({
                method: 'GET',
                url: '/v1/lmc/feedback',
                headers: { authorization: 'Bearer member-a-web', origin: 'https://evil.example' },
            });
            expect(badOrigin.statusCode).toBe(403);

            // Group bot session blocked on list & attachment read -> 403
            const groupList = await app.inject({
                method: 'GET',
                url: '/v1/lmc/feedback',
                headers: { authorization: 'Bearer group-bot-session' },
            });
            expect(groupList.statusCode).toBe(403);

            // Spoofed SVG/HTML disguised as image/png fails magic bytes AND leaves zero orphan files from earlier valid item
            const dir = feedbackStore.ensureAttachmentDir();
            const spoofedRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/feedback',
                headers: { authorization: 'Bearer member-a-web' },
                payload: {
                    category: 'bug',
                    title: 'Spoofed upload test',
                    attachments: [
                        { mimeType: 'image/jpeg', base64: VALID_JPEG.toString('base64') },
                        { mimeType: 'image/png', base64: Buffer.from('<svg onload=alert(1)>').toString('base64') },
                    ],
                },
            });
            expect(spoofedRes.statusCode).toBe(400);
            expect(spoofedRes.json().code).toBe('invalid_attachment');
            // Neither attachment should have been written to disk
            expect(feedbackStore.list()).toHaveLength(0);

            // Path traversal & outside symlink escape are rejected
            const outsideFile = join(tempDir, 'secret.txt');
            writeFileSync(outsideFile, 'top-secret');
            const escapedLink = join(dir, 'aaaaaaaaaaaaaaaa.png');
            symlinkSync(outsideFile, escapedLink);
            expect(feedbackStore.readAttachmentFile('aaaaaaaaaaaaaaaa.png')).toBeNull();
            expect(feedbackStore.readAttachmentFile('../lmc-feedback.json')).toBeNull();

            // Non-group session token can POST/vote/comment via manage_feedback, while group-bot session & DELETE stay 403 blocked
            const sessionPost = await app.inject({
                method: 'POST',
                url: '/v1/lmc/feedback',
                headers: { authorization: 'Bearer member-a-session' },
                payload: { category: 'ux', title: 'Session feedback submission allowed' },
            });
            expect(sessionPost.statusCode).toBe(201);
            const sessionItemId = sessionPost.json().item.id;
            const sessionDelete = await app.inject({
                method: 'DELETE',
                url: `/v1/lmc/feedback/${sessionItemId}`,
                headers: { authorization: 'Bearer member-a-session' },
            });
            expect(sessionDelete.statusCode).toBe(403);
            const sessionTriage = await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/feedback/${sessionItemId}/triage`,
                headers: { authorization: 'Bearer member-a-session' },
                payload: { status: 'resolved' },
            });
            expect(sessionTriage.statusCode).toBe(403);
            const groupPost = await app.inject({
                method: 'POST',
                url: '/v1/lmc/feedback',
                headers: { authorization: 'Bearer group-bot-session' },
                payload: { category: 'ux', title: 'Group bot blocked' },
            });
            expect(groupPost.statusCode).toBe(403);
            const groupVote = await app.inject({
                method: 'POST',
                url: `/v1/lmc/feedback/${sessionItemId}/vote`,
                headers: { authorization: 'Bearer group-bot-session' },
                payload: {},
            });
            expect(groupVote.statusCode).toBe(403);
            const groupComment = await app.inject({
                method: 'POST',
                url: `/v1/lmc/feedback/${sessionItemId}/comments`,
                headers: { authorization: 'Bearer group-bot-session' },
                payload: { body: 'Group bot blocked' },
            });
            expect(groupComment.statusCode).toBe(403);

            // Rate limit: 20 creates/hour succeed, 21st returns 429
            for (let i = 0; i < 20; i++) {
                const res = await app.inject({
                    method: 'POST',
                    url: '/v1/lmc/feedback',
                    headers: { authorization: 'Bearer member-b-web' },
                    payload: { category: 'other', title: `Rate item ${i + 1}` },
                });
                expect(res.statusCode).toBe(201);
            }
            const throttled = await app.inject({
                method: 'POST',
                url: '/v1/lmc/feedback',
                headers: { authorization: 'Bearer member-b-web' },
                payload: { category: 'other', title: 'Rate item 21' },
            });
            expect(throttled.statusCode).toBe(429);

            // Invalid payload at rate limit still returns 400 (validation precedes rate limit)
            const invalidAtLimit = await app.inject({
                method: 'POST',
                url: '/v1/lmc/feedback',
                headers: { authorization: 'Bearer member-b-web' },
                payload: { category: 'other', title: 'x' },
            });
            expect(invalidAtLimit.statusCode).toBe(400);

            // Missing token returns 401; >6 attachments & >10MiB attachment return 400
            const unauth = await app.inject({ method: 'GET', url: '/v1/lmc/feedback' });
            expect(unauth.statusCode).toBe(401);
            const tooManyAtts = await app.inject({
                method: 'POST',
                url: '/v1/lmc/feedback',
                headers: { authorization: 'Bearer member-a-web' },
                payload: {
                    category: 'bug',
                    title: 'Seven attachments rejected',
                    attachments: [1, 2, 3, 4, 5, 6, 7].map(() => ({ mimeType: 'image/png', base64: VALID_PNG.toString('base64') })),
                },
            });
            expect(tooManyAtts.statusCode).toBe(400);
            const bigPng = Buffer.concat([VALID_PNG, Buffer.alloc(10 * 1024 * 1024 + 64, 1)]);
            const tooLargeAtt = await app.inject({
                method: 'POST',
                url: '/v1/lmc/feedback',
                headers: { authorization: 'Bearer member-a-web' },
                payload: {
                    category: 'bug',
                    title: 'Oversized attachment rejected',
                    attachments: [{ mimeType: 'image/png', base64: bigPng.toString('base64') }],
                },
            });
            expect(tooLargeAtt.statusCode).toBe(400);
            expect(readdirSync(dir).filter((f) => f !== 'aaaaaaaaaaaaaaaa.png')).toEqual([]);

            // Unauthenticated malformed JSON must be rejected with 401 in onRequest BEFORE body parsing
            const unauthCreate = await app.inject({
                method: 'POST',
                url: '/v1/lmc/feedback',
                headers: { 'content-type': 'application/json' },
                payload: '{"broken":',
            });
            expect(unauthCreate.statusCode).toBe(401);

            // Hi-res 3 MiB screenshot + up to 6 screenshots succeed under relaxed 10 MiB / 6-image limit
            const hiResPng = Buffer.concat([VALID_PNG, Buffer.alloc(3 * 1024 * 1024, 2)]);
            const okHiRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/feedback',
                headers: { authorization: 'Bearer member-a-web' },
                payload: {
                    category: 'ux',
                    title: 'Hi-res Retina screenshot accepted',
                    attachments: [{ mimeType: 'image/png', base64: hiResPng.toString('base64') }],
                },
            });
            expect(okHiRes.statusCode).toBe(201);
            expect(feedbackStore.totalAttachmentBytes()).toBeGreaterThanOrEqual(hiResPng.length);

            // Group-bot attachment GET is 403
            const groupAtt = await app.inject({
                method: 'GET',
                url: '/v1/lmc/feedback/attachments/abcdef1234567890.png',
                headers: { authorization: 'Bearer group-bot-session' },
            });
            expect(groupAtt.statusCode).toBe(403);
        } finally {
            await app.close();
        }
    });

    it('prevents lost updates during concurrent comment + create/delete and fails closed on corrupt store JSON', async () => {
        let releaseSlowMembers!: () => void;
        let slowNextListMembers = false;
        const app = Fastify();
        registerFeedbackRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (token) => TOKENS[token] ?? null,
            loadAccountRole: async (userId) => ACCOUNTS[userId] ?? null,
            listMembers: async () => {
                if (slowNextListMembers) {
                    slowNextListMembers = false;
                    await new Promise<void>((resolve) => { releaseSlowMembers = resolve; });
                }
                return MEMBERS;
            },
            now: () => clock,
        });
        try {
            const first = (await app.inject({
                method: 'POST',
                url: '/v1/lmc/feedback',
                headers: { authorization: 'Bearer member-a-web' },
                payload: { category: 'ux', title: 'Initial item for concurrency check' },
            })).json().item;

            // Start a slow comment on `first`, then concurrently create `second` before the comment finishes.
            slowNextListMembers = true;
            const pendingComment = app.inject({
                method: 'POST',
                url: `/v1/lmc/feedback/${first.id}/comments`,
                headers: { authorization: 'Bearer member-b-web' },
                payload: { body: 'Concurrent reply' },
            });
            await new Promise((resolve) => setTimeout(resolve, 15));

            clock += 1_000;
            const secondRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/feedback',
                headers: { authorization: 'Bearer member-b-web' },
                payload: { category: 'feature', title: 'Created while comment awaits listMembers' },
            });
            expect(secondRes.statusCode).toBe(201);
            const second = secondRes.json().item;

            releaseSlowMembers();
            const commentRes = await pendingComment;
            expect(commentRes.statusCode).toBe(201);

            // Both the concurrent item AND the comment survive!
            const after = (await app.inject({
                method: 'GET',
                url: '/v1/lmc/feedback?sort=updated',
                headers: { authorization: 'Bearer admin-web' },
            })).json();
            expect(after.items.map((x: any) => x.id).sort()).toEqual([first.id, second.id].sort());
            expect(after.items.find((x: any) => x.id === first.id).commentCount).toBe(1);

            // Member A cannot delete Member B's item; co-admin can delete it
            expect((await app.inject({
                method: 'DELETE',
                url: `/v1/lmc/feedback/${second.id}`,
                headers: { authorization: 'Bearer member-a-web' },
            })).statusCode).toBe(403);
            expect((await app.inject({
                method: 'DELETE',
                url: `/v1/lmc/feedback/${second.id}`,
                headers: { authorization: 'Bearer coadmin-web' },
            })).statusCode).toBe(200);

            // Corrupt JSON fails closed (500) and never wipes the store on subsequent write
            const jsonPath = join(tempDir, 'lmc-feedback.json');
            writeFileSync(jsonPath, '{corrupt json!!!', { mode: 0o600 });
            const corruptWrite = await app.inject({
                method: 'POST',
                url: '/v1/lmc/feedback',
                headers: { authorization: 'Bearer member-a-web' },
                payload: { category: 'bug', title: 'Should not wipe corrupt board' },
            });
            expect(corruptWrite.statusCode).toBe(500);
            expect(corruptWrite.json().code).toBe('feedback_store_corrupt');
        } finally {
            await app.close();
        }
    });

    it('exposes /v1/lmc/feedback/summary for admins only, fires onCreated/onMutated hooks safely, and delivers triple admin notifications', async () => {
        const createdEvents: string[] = [];
        let mutatedCount = 0;
        const app = Fastify();
        registerFeedbackRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (token) => TOKENS[token] ?? null,
            loadAccountRole: async (userId) => ACCOUNTS[userId] ?? null,
            listMembers: async () => MEMBERS,
            onCreated: async (item) => {
                createdEvents.push(item.id);
                throw new Error('simulated notification failure must not break creation');
            },
            onMutated: () => {
                mutatedCount += 1;
            },
            now: () => clock,
        });
        try {
            const createRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/feedback',
                headers: { authorization: 'Bearer member-a-web' },
                payload: { category: 'bug', title: 'Queue rail misaligned', description: 'Line sits slightly left' },
            });
            expect(createRes.statusCode).toBe(201);
            const item = createRes.json().item;
            expect(createdEvents).toEqual([item.id]);

            // Admin and co-admin see openCount=1; regular member sees 0; group bot gets 403.
            expect((await app.inject({ method: 'GET', url: '/v1/lmc/feedback/summary', headers: { authorization: 'Bearer admin-web' } })).json())
                .toEqual({ openCount: 1, total: 1, plazaTotal: 0, canManage: true });
            expect((await app.inject({ method: 'GET', url: '/v1/lmc/feedback/summary', headers: { authorization: 'Bearer coadmin-web' } })).json())
                .toEqual({ openCount: 1, total: 1, plazaTotal: 0, canManage: true });
            expect((await app.inject({ method: 'GET', url: '/v1/lmc/feedback/summary', headers: { authorization: 'Bearer member-a-web' } })).json())
                .toEqual({ openCount: 0, total: 0, plazaTotal: 0, canManage: false });
            expect((await app.inject({ method: 'GET', url: '/v1/lmc/feedback/summary', headers: { authorization: 'Bearer group-bot-session' } })).statusCode)
                .toBe(403);

            // Triaging away from open drops openCount to 0 and triggers onMutated.
            const triageRes = await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/feedback/${item.id}/triage`,
                headers: { authorization: 'Bearer admin-web' },
                payload: { status: 'planned' },
            });
            expect(triageRes.statusCode).toBe(200);
            expect(mutatedCount).toBe(1);
            expect((await app.inject({ method: 'GET', url: '/v1/lmc/feedback/summary', headers: { authorization: 'Bearer admin-web' } })).json())
                .toEqual({ openCount: 0, total: 1, plazaTotal: 0, canManage: true });

            // Format & triple notification helper tests.
            const formatted = formatFeedbackAdminNotification(
                {
                    id: item.id,
                    category: 'bug',
                    title: 'Fix [bold] *line*\nbreak',
                    description: 'Line\t1\nLine 2 with #tag',
                    authorName: 'Alice',
                    authorDepartment: 'Product',
                    attachments: [{ id: 'a1', fileName: 'x.png', mimeType: 'image/png', size: 10, createdAt: clock, url: '/v1/lmc/feedback/attachments/x.png' }],
                },
                ORIGIN,
            );
            expect(formatted.pushTitle).toBe('新产品反馈 · Bug');
            expect(formatted.pushBody).toContain('Fix [bold] *line* break');
            expect(formatted.dingtalkMarkdown).toContain('- **标题**：');
            expect(formatted.dingtalkMarkdown).toContain('- **提交人**：');
            expect(formatted.dingtalkMarkdown).toContain('- **描述**：');
            expect(formatted.dingtalkMarkdown).toContain('- **截图**：附带 1 张截图');
            expect(formatted.dingtalkMarkdown).toContain('\\[bold\\]');
            expect(formatted.dingtalkMarkdown).toContain(ORIGIN);

            const realtimeIds: string[][] = [];
            const webPushes: Array<{ accountId: string; title: string }> = [];
            const dingtalkDms: Array<{ userId: string; title: string }> = [];
            const result = await notifyAdminsOfNewFeedback(
                {
                    origin: ORIGIN,
                    listAdminRecipients: async () => [
                        { accountId: item.authorAccountId, dingtalkUserId: 'dt-self' }, // author excluded
                        { accountId: 'acc-admin', dingtalkUserId: 'dt-admin' },
                        { accountId: 'acc-coadmin', dingtalkUserId: 'dt-admin' }, // duplicate DingTalk userId deduped
                        { accountId: 'acc-coadmin-2', dingtalkUserId: null },
                    ],
                    notifyRealtime: (ids) => realtimeIds.push(ids),
                    deliverWebPush: async (accountId, msg) => {
                        webPushes.push({ accountId, title: msg.title });
                        if (accountId === 'acc-coadmin') throw new Error('push gone');
                    },
                    deliverDingtalkDm: async ({ userId, title }) => {
                        dingtalkDms.push({ userId, title });
                        return true;
                    },
                },
                item,
            );
            expect(result).toEqual({ recipientCount: 3, webPushAttempted: 3, dingtalkAttempted: 1 });
            expect(realtimeIds).toEqual([['acc-admin', 'acc-coadmin', 'acc-coadmin-2']]);
            expect(webPushes.map((p) => p.accountId)).toEqual(['acc-admin', 'acc-coadmin', 'acc-coadmin-2']);
            expect(dingtalkDms).toEqual([{ userId: 'dt-admin', title: '新产品反馈 · Bug' }]);
        } finally {
            await app.close();
        }
    });

    it('does not leak admission slots when clients disconnect during async onRequest auth on a real TCP socket', async () => {
        const app = Fastify();
        registerFeedbackRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (token) => {
                await new Promise((resolve) => setTimeout(resolve, 35));
                return TOKENS[token] ?? null;
            },
            loadAccountRole: async (userId) => ACCOUNTS[userId] ?? null,
            listMembers: async () => MEMBERS,
            now: () => clock,
        });
        await app.listen({ port: 0, host: '127.0.0.1' });
        try {
            const addr = app.server.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            expect(port).toBeGreaterThan(0);

            // Disconnect 6 times (> 4 max slots) while verifyToken is still awaiting.
            for (let i = 0; i < 6; i++) {
                await new Promise<void>((resolve, reject) => {
                    const sock = netConnect({ host: '127.0.0.1', port }, () => {
                        sock.write(
                            'POST /v1/lmc/feedback HTTP/1.1\r\n'
                            + `Host: 127.0.0.1:${port}\r\n`
                            + 'Authorization: Bearer member-a-web\r\n'
                            + 'Content-Type: application/json\r\n'
                            + 'Content-Length: 4096\r\n'
                            + '\r\n{"category":"bug","title":"aborted',
                        );
                        setTimeout(() => {
                            sock.destroy();
                            resolve();
                        }, 10);
                    });
                    sock.on('error', reject);
                });
            }
            // Wait for every in-flight auth promise to resolve after socket teardown.
            await new Promise((resolve) => setTimeout(resolve, 90));

            const ok = await fetch(`http://127.0.0.1:${port}/v1/lmc/feedback`, {
                method: 'POST',
                headers: {
                    Authorization: 'Bearer member-a-web',
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ category: 'bug', title: 'Slot still free after disconnects' }),
            });
            expect(ok.status).toBe(201);
        } finally {
            await app.close();
        }
    });

    it('lets the reporter edit and withdraw an unclaimed feedback item (including screenshots), and locks both once claimed or replied to', async () => {
        const app = buildApp();
        try {
            const createRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/feedback',
                headers: { authorization: 'Bearer member-a-web', origin: ORIGIN },
                payload: {
                    category: 'ux',
                    title: 'Initial feedback title',
                    description: 'Initial details',
                    attachments: [
                        { mimeType: 'image/png', base64: VALID_PNG.toString('base64') },
                        { mimeType: 'image/webp', base64: VALID_WEBP.toString('base64') },
                    ],
                },
            });
            expect(createRes.statusCode).toBe(201);
            const created = createRes.json().item;
            expect(created.canEdit).toBe(true);
            expect(created.canDelete).toBe(true);
            const [att1, att2] = created.attachments;

            // Other member and even admin cannot edit someone else's feedback via reporter PATCH /:id.
            for (const token of ['member-b-web', 'admin-web', 'coadmin-web', 'member-a-session']) {
                const denied = await app.inject({
                    method: 'PATCH',
                    url: `/v1/lmc/feedback/${created.id}`,
                    headers: { authorization: `Bearer ${token}`, origin: ORIGIN },
                    payload: { title: 'Hijacked title' },
                });
                expect(denied.statusCode, token).toBe(403);
            }

            // Reporter edits category, title, description, drops att1, keeps att2, and appends a JPEG.
            clock += 5_000;
            const editRes = await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/feedback/${created.id}`,
                headers: { authorization: 'Bearer member-a-web', origin: ORIGIN },
                payload: {
                    category: 'bug',
                    title: 'Updated feedback title',
                    description: 'Updated details with repro steps',
                    keepAttachmentIds: [att2.id],
                    attachments: [{ mimeType: 'image/jpeg', base64: VALID_JPEG.toString('base64') }],
                },
            });
            expect(editRes.statusCode).toBe(200);
            const edited = editRes.json().item;
            expect(edited.category).toBe('bug');
            expect(edited.title).toBe('Updated feedback title');
            expect(edited.description).toBe('Updated details with repro steps');
            expect(edited.canEdit).toBe(true);
            expect(edited.attachments).toHaveLength(2);
            expect(edited.attachments[0].id).toBe(att2.id);
            expect(edited.attachments[1].mimeType).toBe('image/jpeg');
            // Removed attachment file is cleaned from disk; kept and newly added files exist.
            const filesDir = join(tempDir, 'lmc-feedback-attachments');
            expect(existsSync(join(filesDir, att1.fileName))).toBe(false);
            expect(existsSync(join(filesDir, att2.fileName))).toBe(true);
            expect(existsSync(join(filesDir, edited.attachments[1].fileName))).toBe(true);

            // Unknown attachment ID or exceeding max 6 attachments is rejected with 400.
            expect((await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/feedback/${created.id}`,
                headers: { authorization: 'Bearer member-a-web', origin: ORIGIN },
                payload: { keepAttachmentIds: ['nonexistent-att-id'] },
            })).statusCode).toBe(400);
            expect((await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/feedback/${created.id}`,
                headers: { authorization: 'Bearer member-a-web', origin: ORIGIN },
                payload: {
                    attachments: Array.from({ length: 5 }, () => ({ mimeType: 'image/png', base64: VALID_PNG.toString('base64') })),
                },
            })).statusCode).toBe(400);

            // Reporter's own follow-up comment still keeps it unclaimed (canEdit & canDelete stay true).
            const selfComment = await app.inject({
                method: 'POST',
                url: `/v1/lmc/feedback/${created.id}/comments`,
                headers: { authorization: 'Bearer member-a-web', origin: ORIGIN },
                payload: { body: 'Adding one more note' },
            });
            expect(selfComment.statusCode).toBe(201);
            expect(selfComment.json().item.canEdit).toBe(true);
            expect(selfComment.json().item.canDelete).toBe(true);

            // Once triaged (admin sets note or claims status), both edit and reporter withdraw lock immediately.
            const triageRes = await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/feedback/${created.id}/triage`,
                headers: { authorization: 'Bearer coadmin-web', origin: ORIGIN },
                payload: { status: 'confirmed', adminNote: '已认领处理' },
            });
            expect(triageRes.statusCode).toBe(200);

            const listAsReporter = await app.inject({
                method: 'GET',
                url: '/v1/lmc/feedback?mine=1',
                headers: { authorization: 'Bearer member-a-web' },
            });
            expect(listAsReporter.json().items[0]).toMatchObject({ id: created.id, canEdit: false, canDelete: false });

            expect((await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/feedback/${created.id}`,
                headers: { authorization: 'Bearer member-a-web', origin: ORIGIN },
                payload: { title: 'Too late edit' },
            })).statusCode).toBe(403);
            expect((await app.inject({
                method: 'DELETE',
                url: `/v1/lmc/feedback/${created.id}`,
                headers: { authorization: 'Bearer member-a-web', origin: ORIGIN },
            })).statusCode).toBe(403);

            // Second fresh item: admin adds only adminNote while keeping status open -> still treated as claimed & locked.
            const secondRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/feedback',
                headers: { authorization: 'Bearer member-a-web', origin: ORIGIN },
                payload: { category: 'feature', title: 'Second unclaimed item' },
            });
            const secondId = secondRes.json().item.id as string;
            await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/feedback/${secondId}/triage`,
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
                payload: { adminNote: '正在看' },
            });
            expect((await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/feedback/${secondId}`,
                headers: { authorization: 'Bearer member-a-web', origin: ORIGIN },
                payload: { title: 'Blocked by adminNote' },
            })).statusCode).toBe(403);
            expect((await app.inject({
                method: 'DELETE',
                url: `/v1/lmc/feedback/${secondId}`,
                headers: { authorization: 'Bearer member-a-web', origin: ORIGIN },
            })).statusCode).toBe(403);
        } finally {
            await app.close();
        }
    });

    it('supports Yulor Community Plaza BBS: topics, department search, threaded replies with delete, pin/feature curation, legacy compat, and per-board toggle isolation', async () => {
        const { honorStore, resetHonorsStoreCacheForTests } = await import('../honors/store');
        const prevHonorsPath = process.env.LMC_MEMBER_HONORS_PATH;
        process.env.LMC_MEMBER_HONORS_PATH = join(tempDir, 'lmc-honors-plaza.json');
        resetHonorsStoreCacheForTests();
        const createdIds: string[] = [];
        const replyEvents: Array<{ actorAccountId: string; replyToAuthorAccountId: string | null }> = [];
        const featuredIds: string[] = [];
        const app = Fastify();
        registerFeedbackRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (token) => TOKENS[token] ?? null,
            loadAccountRole: async (userId) => ACCOUNTS[userId] ?? null,
            listMembers: async () => MEMBERS,
            onCreated: async (item) => { createdIds.push(item.id); },
            onCommentReply: async (evt) => {
                replyEvents.push({ actorAccountId: evt.actorAccountId, replyToAuthorAccountId: evt.replyToAuthorAccountId });
            },
            onFeatured: async (evt) => { featuredIds.push(evt.item.id); },
            now: () => clock,
        });
        try {
            // 1. Legacy record without `board` defaults cleanly to 'feedback'
            writeFileSync(join(tempDir, 'lmc-feedback.json'), JSON.stringify({
                version: 1,
                items: [{
                    id: 'fb_legacy000001',
                    authorAccountId: 'acct_b',
                    authorName: 'Bob',
                    authorDepartment: 'Design',
                    category: 'ux',
                    status: 'open',
                    title: 'Legacy feedback record',
                    description: 'Stored before v2.10.122',
                    env: null,
                    attachments: [],
                    voterIds: ['acct_b'],
                    comments: [],
                    fixedInVersion: null,
                    adminNote: null,
                    createdAt: clock - 10_000,
                    updatedAt: clock - 10_000,
                    statusUpdatedAt: null,
                    statusUpdatedBy: null,
                }],
            }), { mode: 0o600 });

            // 2. Create Plaza post (rejects feedback category on plaza, accepts plaza topic)
            const badCategory = await app.inject({
                method: 'POST',
                url: '/v1/lmc/feedback',
                headers: { authorization: 'Bearer member-a-web', origin: ORIGIN },
                payload: { board: 'plaza', category: 'bug', title: 'Wrong topic on plaza' },
            });
            expect(badCategory.statusCode).toBe(400);

            const createPlaza = await app.inject({
                method: 'POST',
                url: '/v1/lmc/feedback',
                headers: { authorization: 'Bearer member-a-web', origin: ORIGIN },
                payload: {
                    board: 'plaza',
                    category: 'playbook',
                    title: '多会话协同排查线上接口的实战套路',
                    description: '通过拆分数据查询与代码复核两个平行会话，再结合自定义提示词模板，把一次排查耗时从半小时降到五分钟以内。',
                    attachments: [{ mimeType: 'image/png', base64: VALID_PNG.toString('base64') }],
                },
            });
            expect(createPlaza.statusCode).toBe(201);
            const post = createPlaza.json().item;
            expect(post.id).toMatch(/^pz_[a-f0-9]{12}$/);
            expect(post.board).toBe('plaza');
            expect(post.authorDepartment).toBe('Product');
            expect(post.env).toBeNull();
            // Plaza post does NOT fire admin feedback alert or inflate openCount
            expect(createdIds).toEqual([]);
            const summary = (await app.inject({
                method: 'GET',
                url: '/v1/lmc/feedback/summary',
                headers: { authorization: 'Bearer admin-web' },
            })).json();
            expect(summary).toEqual({ openCount: 1, total: 1, plazaTotal: 1, canManage: true });

            // 3. Threaded comments on Plaza: includes authorDepartment, never marks isOfficial on plaza, supports 1-level reply & delete
            clock += 1_000;
            const c1Res = await app.inject({
                method: 'POST',
                url: `/v1/lmc/feedback/${post.id}/comments`,
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
                payload: { body: '这个分会话拆法很清晰，我们团队也在复用类似流程' },
            });
            expect(c1Res.statusCode).toBe(201);
            const c1 = c1Res.json().comment;
            expect(c1.isOfficial).toBe(false);
            expect(c1.authorDepartment).toBe('Platform');
            expect(c1.canDelete).toBe(true);

            clock += 1_000;
            const c2Res = await app.inject({
                method: 'POST',
                url: `/v1/lmc/feedback/${post.id}/comments`,
                headers: { authorization: 'Bearer member-b-web', origin: ORIGIN },
                payload: { body: '收到，准备把模板也放到能力市场', replyToCommentId: c1.id },
            });
            expect(c2Res.statusCode).toBe(201);
            const c2 = c2Res.json().comment;
            expect(c2.authorDepartment).toBe('Design');
            expect(c2.replyToCommentId).toBe(c1.id);
            expect(c2.replyToAuthorName).toBe('Admin User');
            expect(c2.replyToAuthorDepartment).toBe('Platform');
            expect(c2.replyToExcerpt).toContain('这个分会话拆法很清晰');
            expect(replyEvents).toHaveLength(2);
            expect(replyEvents[1]).toEqual({ actorAccountId: 'acct_b', replyToAuthorAccountId: 'acct_admin' });

            // Author can still edit their own Plaza post even after others commented
            const editPlaza = await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/feedback/${post.id}`,
                headers: { authorization: 'Bearer member-a-web', origin: ORIGIN },
                payload: { title: '多会话协同排查线上接口的实战套路（附模板）' },
            });
            expect(editPlaza.statusCode).toBe(200);
            expect(editPlaza.json().item.canEdit).toBe(true);
            expect(editPlaza.json().item.canDelete).toBe(true);

            // Member A cannot delete Bob's comment; Bob can delete his own; admin can delete any
            expect((await app.inject({
                method: 'DELETE',
                url: `/v1/lmc/feedback/${post.id}/comments/${c2.id}`,
                headers: { authorization: 'Bearer member-a-web', origin: ORIGIN },
            })).statusCode).toBe(403);
            expect((await app.inject({
                method: 'DELETE',
                url: `/v1/lmc/feedback/${post.id}/comments/${c2.id}`,
                headers: { authorization: 'Bearer member-b-web', origin: ORIGIN },
            })).statusCode).toBe(200);

            // 4. Triage rejects Plaza posts; Curate (pin + feature) is manager-only and caps pins at 5
            expect((await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/feedback/${post.id}/triage`,
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
                payload: { status: 'resolved' },
            })).statusCode).toBe(400);
            expect((await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/feedback/${post.id}/curate`,
                headers: { authorization: 'Bearer member-a-web', origin: ORIGIN },
                payload: { featured: true },
            })).statusCode).toBe(403);

            clock += 2_000;
            const curated = await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/feedback/${post.id}/curate`,
                headers: { authorization: 'Bearer coadmin-web', origin: ORIGIN },
                payload: { pinned: true, featured: true },
            });
            expect(curated.statusCode).toBe(200);
            expect(curated.json().item).toMatchObject({ pinned: true, featured: true, featuredByName: 'CoAdmin User' });
            expect(featuredIds).toEqual([post.id]);

            // Create 5 more Plaza posts to verify pinned-first sorting and max-5 pin cap
            const extraIds: string[] = [];
            for (let i = 0; i < 5; i += 1) {
                clock += 1_000;
                const res = await app.inject({
                    method: 'POST',
                    url: '/v1/lmc/feedback',
                    headers: { authorization: 'Bearer member-b-web', origin: ORIGIN },
                    payload: { board: 'plaza', category: 'share', title: `广场分享帖 ${i + 1}` },
                });
                extraIds.push(res.json().item.id);
            }
            for (let i = 0; i < 4; i += 1) {
                const pinOk = await app.inject({
                    method: 'PATCH',
                    url: `/v1/lmc/feedback/${extraIds[i]}/curate`,
                    headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
                    payload: { pinned: true },
                });
                expect(pinOk.statusCode).toBe(200);
            }
            const pinSixth = await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/feedback/${extraIds[4]}/curate`,
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
                payload: { pinned: true },
            });
            expect(pinSixth.statusCode).toBe(400);
            expect(pinSixth.json().code).toBe('pin_limit');

            // Search by department name finds Alice's Product post, and featured=1 filters cleanly
            const deptSearch = (await app.inject({
                method: 'GET',
                url: '/v1/lmc/feedback?board=plaza&q=Product&featured=1',
                headers: { authorization: 'Bearer member-b-web' },
            })).json();
            expect(deptSearch.items.map((x: any) => x.id)).toEqual([post.id]);
            expect(deptSearch.counts.plazaTotal).toBe(6);
            expect(deptSearch.counts.plazaFeatured).toBe(1);
            expect(deptSearch.counts.byTopic).toEqual({ share: 5, playbook: 1, showcase: 0, lounge: 0 });

            // Unified board=all merges both plaza and feedback with pinned plaza posts first
            const unified = (await app.inject({
                method: 'GET',
                url: '/v1/lmc/feedback?board=all',
                headers: { authorization: 'Bearer member-b-web' },
            })).json();
            expect(unified.board).toBe('all');
            expect(unified.items).toHaveLength(7);
            expect(unified.items[0].pinned).toBe(true);
            expect(unified.items.some((x: any) => x.board === 'feedback')).toBe(true);
            expect(unified.items.some((x: any) => x.board === 'plaza')).toBe(true);

            // 5. Disabling communityPlazaEnabled blocks plaza list/write/attachments while keeping feedback open & zeroing plaza counts
            honorStore.updateCommunityConfig({ actorId: 'acct_admin', patch: { communityPlazaEnabled: false }, nowMs: clock });
            expect((await app.inject({
                method: 'GET',
                url: '/v1/lmc/feedback?board=plaza',
                headers: { authorization: 'Bearer member-a-web' },
            })).statusCode).toBe(403);
            expect((await app.inject({
                method: 'GET',
                url: post.attachments[0].url,
                headers: { authorization: 'Bearer member-a-web' },
            })).statusCode).toBe(403);
            // Unified board=all automatically excludes disabled plaza and keeps only feedback
            const unifiedPlazaOff = (await app.inject({
                method: 'GET',
                url: '/v1/lmc/feedback?board=all',
                headers: { authorization: 'Bearer member-a-web' },
            })).json();
            expect(unifiedPlazaOff.items).toHaveLength(1);
            expect(unifiedPlazaOff.items[0].board).toBe('feedback');
            expect(unifiedPlazaOff.counts.plazaTotal).toBe(0);
            const fbWhilePlazaOff = (await app.inject({
                method: 'GET',
                url: '/v1/lmc/feedback?board=feedback',
                headers: { authorization: 'Bearer member-a-web' },
            })).json();
            expect(fbWhilePlazaOff.items).toHaveLength(1);
            expect(fbWhilePlazaOff.counts.plazaTotal).toBe(0);
            expect(fbWhilePlazaOff.counts.plazaFeatured).toBe(0);

            // Disabling both boards blocks board=all with 403
            honorStore.updateCommunityConfig({ actorId: 'acct_admin', patch: { feedbackBoardEnabled: false }, nowMs: clock });
            expect((await app.inject({
                method: 'GET',
                url: '/v1/lmc/feedback?board=all',
                headers: { authorization: 'Bearer member-a-web' },
            })).statusCode).toBe(403);
        } finally {
            await app.close();
            if (prevHonorsPath === undefined) delete process.env.LMC_MEMBER_HONORS_PATH;
            else process.env.LMC_MEMBER_HONORS_PATH = prevHonorsPath;
            resetHonorsStoreCacheForTests();
        }
    });
});
