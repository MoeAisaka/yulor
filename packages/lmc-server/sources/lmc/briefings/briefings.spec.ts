import Fastify from 'fastify';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { memberPolicyStore, resolveEffectiveMemberPolicy } from '../access/memberPolicies';
import { resolveBriefingAssetPath, resolveBriefingAssetsDir } from './assets';
import { registerBriefingRoutes, type BriefingDmTarget } from './routes';
import { toDingtalkExternalLinkUrl } from '../access/dingtalk/forwardFormat';
import type { ClientNativeResource } from '../resourceHub/nativeStore';

const PNG_1X1_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const PNG_ALT_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAQAAAD415+qAAAAEklEQVR42mP8z8AARAwMjDAGAAtWAQEXY/2sAAAAAElFTkSuQmCC';

describe('lmc briefings executive lounge & magazine shelf API', () => {
    let tempDir: string;
    let prevDataDir: string | undefined;
    let prevStoreEnv: string | undefined;
    let prevAssetsEnv: string | undefined;

    const accounts: Record<string, { id: string; role: 'admin' | 'co_admin' | 'member'; enabled: boolean; name: string }> = {
        admin1: { id: 'admin1', role: 'admin', enabled: true, name: '管理员' },
        coadmin1: { id: 'coadmin1', role: 'co_admin', enabled: true, name: '协管' },
        exec1: { id: 'exec1', role: 'member', enabled: true, name: '高管一号' },
        member1: { id: 'member1', role: 'member', enabled: true, name: '普通成员' },
    };

    const buildApp = () => {
        const app = Fastify({ logger: false });
        registerBriefingRoutes(app, {
            verifyToken: async (token) => {
                if (token.startsWith('session:')) {
                    const userId = token.slice('session:'.length);
                    return { userId, kind: 'session', extras: { runtimeScope: 'session', sessionId: 'sess-1', machineId: 'm-1' } };
                }
                if (accounts[token]) return { userId: token, kind: 'web' };
                return null;
            },
            loadAccountRole: async (userId) => accounts[userId] ?? null,
            isExecutiveBriefingEnabled: (accountId) => memberPolicyStore.getExecutiveBriefing(accountId),
            listMemberNames: async () => Object.fromEntries(Object.values(accounts).map((a) => [a.id, a.name])),
        });
        return app;
    };

    beforeEach(() => {
        tempDir = mkdtempSync(join(tmpdir(), 'lmc-briefings-test-'));
        prevDataDir = process.env.DATA_DIR;
        prevStoreEnv = process.env.LMC_BRIEFINGS_STORE_FILE;
        prevAssetsEnv = process.env.LMC_BRIEFINGS_ASSETS_DIR;
        process.env.DATA_DIR = tempDir;
        delete process.env.LMC_BRIEFINGS_STORE_FILE;
        delete process.env.LMC_BRIEFINGS_ASSETS_DIR;
        memberPolicyStore.set('exec1', { executiveBriefing: true }, 'admin1');
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        if (prevStoreEnv === undefined) delete process.env.LMC_BRIEFINGS_STORE_FILE;
        else process.env.LMC_BRIEFINGS_STORE_FILE = prevStoreEnv;
        if (prevAssetsEnv === undefined) delete process.env.LMC_BRIEFINGS_ASSETS_DIR;
        else process.env.LMC_BRIEFINGS_ASSETS_DIR = prevAssetsEnv;
        rmSync(tempDir, { recursive: true, force: true });
    });

    it('propagates executiveBriefing in resolveEffectiveMemberPolicy defaulting to false', () => {
        expect(resolveEffectiveMemberPolicy('member1', 'member').executiveBriefing).toBe(false);
        expect(resolveEffectiveMemberPolicy('admin1', 'admin').executiveBriefing).toBe(false);
        expect(resolveEffectiveMemberPolicy('exec1', 'member').executiveBriefing).toBe(true);
    });

    it('blocks regular members, ungranted co-admins, and session tokens from all briefing routes', async () => {
        const app = buildApp();
        const r1 = await app.inject({ method: 'GET', url: '/v1/lmc/briefings/overview', headers: { authorization: 'Bearer member1' } });
        expect(r1.statusCode).toBe(403);

        const rCo = await app.inject({ method: 'GET', url: '/v1/lmc/briefings/overview', headers: { authorization: 'Bearer coadmin1' } });
        expect(rCo.statusCode).toBe(403);

        const r2 = await app.inject({ method: 'GET', url: '/v1/lmc/briefings/overview', headers: { authorization: 'Bearer session:admin1' } });
        expect(r2.statusCode).toBe(403);
        expect(r2.json().code).toBe('session_token_forbidden');

        const r3 = await app.inject({ method: 'GET', url: '/v1/lmc/briefings/overview', headers: { authorization: 'Bearer session:exec1' } });
        expect(r3.statusCode).toBe(403);

        // Once explicitly granted executiveBriefing, a co-admin may view (read-only) but still cannot manage
        memberPolicyStore.set('coadmin1', { executiveBriefing: true }, 'admin1');
        const rCoGranted = await app.inject({ method: 'GET', url: '/v1/lmc/briefings/overview', headers: { authorization: 'Bearer coadmin1' } });
        expect(rCoGranted.statusCode).toBe(200);
        expect(rCoGranted.json()).toMatchObject({ canView: true, canManage: false, isExecutiveDefault: true });
    });

    it('supports admin asset upload, draft/published isolation, read receipts privacy, and ref-counted GC', async () => {
        const app = buildApp();

        // Reject invalid non-image upload
        const badUpload = await app.inject({
            method: 'POST',
            url: '/v1/lmc/briefings/admin/assets',
            headers: { authorization: 'Bearer admin1' },
            payload: { dataUrl: `data:image/png;base64,${Buffer.from('<svg></svg>not-a-png-payload').toString('base64')}` },
        });
        expect(badUpload.statusCode).toBe(400);

        // Co-admin cannot upload or publish
        const coUpload = await app.inject({
            method: 'POST',
            url: '/v1/lmc/briefings/admin/assets',
            headers: { authorization: 'Bearer coadmin1' },
            payload: { dataUrl: `data:image/png;base64,${PNG_1X1_BASE64}` },
        });
        expect(coUpload.statusCode).toBe(403);

        // Admin uploads 2 images
        const up1 = await app.inject({
            method: 'POST',
            url: '/v1/lmc/briefings/admin/assets',
            headers: { authorization: 'Bearer admin1' },
            payload: { dataUrl: `data:image/png;base64,${PNG_1X1_BASE64}` },
        });
        expect(up1.statusCode).toBe(200);
        const filePub = up1.json().filename as string;

        const up2 = await app.inject({
            method: 'POST',
            url: '/v1/lmc/briefings/admin/assets',
            headers: { authorization: 'Bearer admin1' },
            payload: { dataUrl: `data:image/png;base64,${PNG_ALT_BASE64}` },
        });
        expect(up2.statusCode).toBe(200);
        const fileDraft = up2.json().filename as string;

        // Publish issue 52 + save draft 53
        const createPub = await app.inject({
            method: 'POST',
            url: '/v1/lmc/briefings/admin/issues',
            headers: { authorization: 'Bearer admin1' },
            payload: {
                id: 'issue-52-20261225',
                issueNumber: 'NO. 52',
                periodLabel: '2026.12.25',
                title: 'AI 幕后值守，产线千万级',
                status: 'published',
                fullImageFile: filePub,
                kpis: [{ label: '85 中台自动打标', value: '8.8', unit: '万/天' }],
                digitalStaff: [{ id: 's1', name: '小仁', role: '缺陷值守', duty: '每小时巡检', metricValue: '47', metricUnit: '次', status: 'active', avatarFile: filePub }],
                highlights: [{ id: 'h1', title: '取数技能复用', summary: '业务同事自查准数', impactTag: '零排队取数' }],
                askPrompts: ['本周核心提效亮点是什么？'],
            },
        });
        expect(createPub.statusCode).toBe(201);

        const createDraft = await app.inject({
            method: 'POST',
            url: '/v1/lmc/briefings/admin/issues',
            headers: { authorization: 'Bearer admin1' },
            payload: {
                id: 'issue-53-draft',
                issueNumber: 'NO. 53',
                periodLabel: '2027.01.01',
                title: '下周草稿',
                status: 'draft',
                fullImageFile: fileDraft,
            },
        });
        expect(createDraft.statusCode).toBe(201);

        // Executive sees ONLY published issue, unreadCount = 1, and NO readers list
        const execOverview = await app.inject({
            method: 'GET',
            url: '/v1/lmc/briefings/overview',
            headers: { authorization: 'Bearer exec1' },
        });
        expect(execOverview.statusCode).toBe(200);
        const ov = execOverview.json();
        expect(ov.canView).toBe(true);
        expect(ov.canManage).toBe(false);
        expect(ov.isExecutiveDefault).toBe(true);
        expect(ov.unreadCount).toBe(1);
        expect(ov.issues).toHaveLength(1);
        expect(ov.issues[0].id).toBe('issue-52-20261225');
        expect(ov.issues[0].isRead).toBe(false);
        expect(ov.issues[0].readers).toBeUndefined();
        expect(ov.issues[0].readCount).toBeUndefined();

        // Executive CANNOT read draft detail or draft-only asset
        const draftDetail = await app.inject({
            method: 'GET',
            url: '/v1/lmc/briefings/issues/issue-53-draft',
            headers: { authorization: 'Bearer exec1' },
        });
        expect(draftDetail.statusCode).toBe(404);

        const draftAsset = await app.inject({
            method: 'GET',
            url: `/v1/lmc/briefings/assets/${fileDraft}`,
            headers: { authorization: 'Bearer exec1' },
        });
        expect(draftAsset.statusCode).toBe(404);

        // Executive CAN fetch published asset (with nosniff) and mark issue read
        const pubAsset = await app.inject({
            method: 'GET',
            url: `/v1/lmc/briefings/assets/${filePub}`,
            headers: { authorization: 'Bearer exec1' },
        });
        expect(pubAsset.statusCode).toBe(200);
        expect(pubAsset.headers['content-type']).toBe('image/png');
        expect(pubAsset.headers['x-content-type-options']).toBe('nosniff');

        // PATCH title without status keeps draft as draft (guards against Zod 4 partial default)
        const patchDraft = await app.inject({
            method: 'PATCH',
            url: '/v1/lmc/briefings/admin/issues/issue-53-draft',
            headers: { authorization: 'Bearer admin1' },
            payload: { title: '下周草稿修订版' },
        });
        expect(patchDraft.statusCode).toBe(200);
        expect(patchDraft.json().issue.status).toBe('draft');
        expect(patchDraft.json().issue.title).toBe('下周草稿修订版');

        // Symlink placed inside assets dir pointing outside MUST be refused with 404
        const outsideSecret = join(tempDir, 'outside.png');
        writeFileSync(outsideSecret, Buffer.from(PNG_1X1_BASE64, 'base64'));
        mkdirSync(resolveBriefingAssetsDir(), { recursive: true });
        const linkName = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png';
        symlinkSync(outsideSecret, join(resolveBriefingAssetsDir(), linkName));
        const symlinkRes = await app.inject({
            method: 'GET',
            url: `/v1/lmc/briefings/assets/${linkName}`,
            headers: { authorization: 'Bearer admin1' },
        });
        expect(symlinkRes.statusCode).toBe(404);

        const markRead = await app.inject({
            method: 'POST',
            url: '/v1/lmc/briefings/issues/issue-52-20261225/read',
            headers: { authorization: 'Bearer exec1' },
        });
        expect(markRead.statusCode).toBe(200);
        expect(markRead.json().unreadCount).toBe(0);

        // Admin sees BOTH issues + executive read receipt with display name
        const adminOverview = await app.inject({
            method: 'GET',
            url: '/v1/lmc/briefings/overview',
            headers: { authorization: 'Bearer admin1' },
        });
        expect(adminOverview.statusCode).toBe(200);
        const adminIssues = adminOverview.json().issues;
        expect(adminIssues).toHaveLength(2);
        const pubFromAdmin = adminIssues.find((x: { id: string }) => x.id === 'issue-52-20261225');
        expect(pubFromAdmin.readCount).toBe(1);
        expect(pubFromAdmin.readers[0]).toMatchObject({ accountId: 'exec1', displayName: '高管一号', openCount: 1 });

        // Delete draft -> unlinks fileDraft, keeps filePub intact
        const delDraft = await app.inject({
            method: 'DELETE',
            url: '/v1/lmc/briefings/admin/issues/issue-53-draft',
            headers: { authorization: 'Bearer admin1' },
        });
        expect(delDraft.statusCode).toBe(200);
        expect(existsSync(resolveBriefingAssetPath(fileDraft)!)).toBe(false);
        expect(existsSync(resolveBriefingAssetPath(filePub)!)).toBe(true);
    });

    it('refuses to overwrite corrupt store JSON on mutation', async () => {
        const app = buildApp();
        writeFileSync(join(tempDir, 'lmc-briefings.json'), '{broken json', 'utf8');
        const res = await app.inject({
            method: 'POST',
            url: '/v1/lmc/briefings/admin/issues',
            headers: { authorization: 'Bearer admin1' },
            payload: {
                issueNumber: 'NO. 99',
                periodLabel: '2026.12.26',
                title: '测试',
                status: 'published',
            },
        });
        expect(res.statusCode).toBe(500);
        expect(res.json().code).toBe('briefing_store_corrupt');
    });

    it('supports all-member issue landing pages, executive-only audience isolation, ACL-filtered linkedResources, and DM-only briefing push', async () => {
        const sentDms: Array<{ userId: string; title: string; text: string }> = [];
        const uploadedImages: Array<{ fileName: string; mimeType: string; byteLength: number }> = [];
        const audits: Array<{ actorId: string; targetId: string; action: string; after?: Record<string, unknown> }> = [];
        const targets: BriefingDmTarget[] = [
            { accountId: 'admin1', displayName: '管理员', department: '产研', dingtalkUserId: 'staff-admin1', isExecutive: true },
            { accountId: 'exec1', displayName: '高管一号', department: '管理层', dingtalkUserId: 'staff-exec1', isExecutive: true },
            { accountId: 'member1', displayName: '普通成员', department: '运营部', dingtalkUserId: 'staff-member1', isExecutive: false },
        ];
        const fakeResource = (id: string, name: string): ClientNativeResource => ({
            id,
            kind: 'hosted_html',
            name,
            project: '周报',
            type: '分析报告',
            description: '原件摘要',
            background: '',
            conclusion: '核心结论一句话',
            provenance: '',
            ownerName: '管理员',
            audiences: [],
            url: `/resources/${id}`,
            previewPath: `/v1/lmc/resource-hub/native/resources/${id}/preview`,
            hosted: true,
            filename: `${id}.html`,
            size: 1024,
            source: 'native',
            createdBy: 'admin1',
            createdByName: '管理员',
            createdAt: 1,
            updatedAt: 2,
            editRevision: 'rev-1',
            archived: false,
            submittedToExecutive: false,
            pinnedGlobally: false,
            restricted: false,
            canDownload: true,
            canEdit: false,
            canDelete: false,
            canExecutiveControl: false,
            favorite: false,
            executivePinned: false,
            likedByMe: false,
            likeCount: 0,
            readByMe: false,
            lastReadAt: null,
            viewCount: 0,
            topicIds: [],
        });

        const app = Fastify({ logger: false });
        registerBriefingRoutes(app, {
            origin: 'https://yulor.example.test',
            verifyToken: async (token) => {
                if (token.startsWith('session:')) return { userId: token.slice(8), kind: 'session', extras: { runtimeScope: 'session' } };
                if (accounts[token]) return { userId: token, kind: 'web' };
                return null;
            },
            loadAccountRole: async (userId) => accounts[userId] ?? null,
            isExecutiveBriefingEnabled: (accountId) => memberPolicyStore.getExecutiveBriefing(accountId),
            listMemberNames: async () => Object.fromEntries(Object.values(accounts).map((a) => [a.id, a.name])),
            resolveLinkedResources: async (ids, viewer) => {
                const out: ClientNativeResource[] = [];
                for (const rid of ids) {
                    if (rid === 'res-public') out.push(fakeResource('res-public', '全员原件'));
                    if (rid === 'res-exec-secret' && viewer.isExecutive) out.push(fakeResource('res-exec-secret', '高管密件'));
                }
                return out;
            },
            dingtalkDm: {
                isAvailable: () => true,
                listTargets: async () => targets,
                uploadImage: async (img) => {
                    uploadedImages.push({ fileName: img.fileName, mimeType: img.mimeType, byteLength: img.bytes.byteLength });
                    return { ok: true, mediaId: '@lALP_BRF_COVER' };
                },
                sendMarkdown: async (msg) => {
                    // Simulate sendProactiveDmMessage wrapping links with pc_slide=false
                    const wrappedText = msg.text.replace(
                        /\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g,
                        (_m, label: string, url: string) => `[${label}](${toDingtalkExternalLinkUrl(url)})`,
                    );
                    sentDms.push({ ...msg, text: wrappedText });
                    return { ok: true };
                },
            },
            audit: async (entry) => { audits.push(entry); },
        });

        const upAll = await app.inject({
            method: 'POST',
            url: '/v1/lmc/briefings/admin/assets',
            headers: { authorization: 'Bearer admin1' },
            payload: { dataUrl: `data:image/png;base64,${PNG_1X1_BASE64}` },
        });
        const fileAll = upAll.json().filename as string;

        const upExec = await app.inject({
            method: 'POST',
            url: '/v1/lmc/briefings/admin/assets',
            headers: { authorization: 'Bearer admin1' },
            payload: { dataUrl: `data:image/png;base64,${PNG_ALT_BASE64}` },
        });
        const fileExec = upExec.json().filename as string;

        // 1. Create an all-member issue (default audience='all') with linkedResourceIds
        const cAll = await app.inject({
            method: 'POST',
            url: '/v1/lmc/briefings/admin/issues',
            headers: { authorization: 'Bearer admin1' },
            payload: {
                id: 'issue-all-1',
                issueNumber: 'NO. 60',
                periodLabel: '2026.12.26',
                title: '全员周报测试',
                status: 'published',
                fullImageFile: fileAll,
                kpis: [{ label: '效率提升', value: '35', unit: '%' }],
                linkedResourceIds: ['res-public', 'res-exec-secret', 'res-public'],
            },
        });
        expect(cAll.statusCode).toBe(201);
        expect(cAll.json().issue.audience).toBe('all');
        expect(cAll.json().issue.linkedResourceIds).toEqual(['res-public', 'res-exec-secret']);

        // 2. Create an executive-only published issue
        const cExec = await app.inject({
            method: 'POST',
            url: '/v1/lmc/briefings/admin/issues',
            headers: { authorization: 'Bearer admin1' },
            payload: {
                id: 'issue-exec-1',
                issueNumber: 'NO. 61',
                periodLabel: '2026.12.26',
                title: '高管内参',
                status: 'published',
                audience: 'executives',
                fullImageFile: fileExec,
            },
        });
        expect(cExec.statusCode).toBe(201);
        expect(cExec.json().issue.audience).toBe('executives');

        // PATCH title without audience preserves audience='executives'
        const pExec = await app.inject({
            method: 'PATCH',
            url: '/v1/lmc/briefings/admin/issues/issue-exec-1',
            headers: { authorization: 'Bearer admin1' },
            payload: { title: '高管内参修订' },
        });
        expect(pExec.statusCode).toBe(200);
        expect(pExec.json().issue.audience).toBe('executives');

        // 3. Regular member CAN open /issues/issue-all-1, fetch its asset, mark read, and ONLY sees res-public (P2-2: linkedResourceIds filtered too!)
        const memberReadAll = await app.inject({
            method: 'GET',
            url: '/v1/lmc/briefings/issues/issue-all-1',
            headers: { authorization: 'Bearer member1' },
        });
        expect(memberReadAll.statusCode).toBe(200);
        expect(memberReadAll.json().canViewLounge).toBe(false);
        expect(memberReadAll.json().issue.readers).toBeUndefined();
        expect(memberReadAll.json().issue.linkedResourceIds).toEqual(['res-public']);
        expect(memberReadAll.json().issue.linkedResources.map((r: ClientNativeResource) => r.id)).toEqual(['res-public']);

        // P2-1: Legacy pre-v2.10.172 stored issue without `audience` stays executive-only on upgrade
        writeFileSync(
            join(tempDir, 'lmc-briefings.json'),
            JSON.stringify({
                version: 1,
                issues: [
                    {
                        id: 'issue-legacy-52',
                        issueNumber: 'NO. 52',
                        periodLabel: '2026.12.25',
                        title: '历史高管简报',
                        status: 'published',
                        fullImageFile: fileExec,
                        kpis: [],
                        digitalStaff: [],
                        highlights: [],
                        askPrompts: [],
                        publishedAt: 1000,
                        createdAt: 1000,
                        updatedAt: 1000,
                        createdBy: 'admin1',
                        readBy: {},
                    },
                ],
            }),
            'utf8',
        );
        expect((await app.inject({ method: 'GET', url: '/v1/lmc/briefings/issues/issue-legacy-52', headers: { authorization: 'Bearer member1' } })).statusCode).toBe(404);
        expect((await app.inject({ method: 'GET', url: `/v1/lmc/briefings/assets/${fileExec}`, headers: { authorization: 'Bearer member1' } })).statusCode).toBe(404);
        expect((await app.inject({ method: 'GET', url: '/v1/lmc/briefings/issues/issue-legacy-52', headers: { authorization: 'Bearer exec1' } })).statusCode).toBe(200);

        // Restore issue-all-1 & issue-exec-1 for remaining assertions
        await app.inject({
            method: 'POST',
            url: '/v1/lmc/briefings/admin/issues',
            headers: { authorization: 'Bearer admin1' },
            payload: {
                id: 'issue-all-1',
                issueNumber: 'NO. 60',
                periodLabel: '2026.12.26',
                title: '全员周报测试',
                status: 'published',
                fullImageFile: fileAll,
                kpis: [{ label: '效率**提升', value: '35', unit: '%' }],
                linkedResourceIds: ['res-public', 'res-exec-secret'],
            },
        });
        await app.inject({
            method: 'POST',
            url: '/v1/lmc/briefings/admin/issues',
            headers: { authorization: 'Bearer admin1' },
            payload: {
                id: 'issue-exec-1',
                issueNumber: 'NO. 61',
                periodLabel: '2026.12.26',
                title: '高管内参修订',
                status: 'published',
                audience: 'executives',
                fullImageFile: fileExec,
            },
        });

        expect((await app.inject({
            method: 'GET',
            url: `/v1/lmc/briefings/assets/${fileAll}`,
            headers: { authorization: 'Bearer member1' },
        })).statusCode).toBe(200);

        const memberMarkRead = await app.inject({
            method: 'POST',
            url: '/v1/lmc/briefings/issues/issue-all-1/read',
            headers: { authorization: 'Bearer member1' },
        });
        expect(memberMarkRead.statusCode).toBe(200);
        expect(memberMarkRead.json().unreadCount).toBe(0);

        // 4. Regular member CANNOT access /overview, /issues/issue-exec-1, or exec-only asset; session token rejected 403
        //    Regular member CAN list published `audience === 'all'` issues via /public-issues for Resource Center
        const publicList = await app.inject({ method: 'GET', url: '/v1/lmc/briefings/public-issues', headers: { authorization: 'Bearer member1' } });
        expect(publicList.statusCode).toBe(200);
        expect(publicList.json().canViewLounge).toBe(false);
        expect(publicList.json().issues.map((x: { id: string }) => x.id)).toEqual(['issue-all-1']);
        expect(publicList.json().issues[0].readers).toBeUndefined();
        expect(publicList.json().issues[0].linkedResourceIds).toEqual([]);
        expect((await app.inject({ method: 'GET', url: '/v1/lmc/briefings/public-issues', headers: { authorization: 'Bearer session:member1' } })).statusCode).toBe(403);

        expect((await app.inject({ method: 'GET', url: '/v1/lmc/briefings/overview', headers: { authorization: 'Bearer member1' } })).statusCode).toBe(403);
        expect((await app.inject({ method: 'GET', url: '/v1/lmc/briefings/issues/issue-exec-1', headers: { authorization: 'Bearer member1' } })).statusCode).toBe(404);
        expect((await app.inject({ method: 'GET', url: `/v1/lmc/briefings/assets/${fileExec}`, headers: { authorization: 'Bearer member1' } })).statusCode).toBe(404);
        expect((await app.inject({ method: 'GET', url: '/v1/lmc/briefings/issues/issue-all-1', headers: { authorization: 'Bearer session:member1' } })).statusCode).toBe(403);

        // Executive sees BOTH linkedResources on issue-all-1 and can read issue-exec-1
        const execReadAll = await app.inject({
            method: 'GET',
            url: '/v1/lmc/briefings/issues/issue-all-1',
            headers: { authorization: 'Bearer exec1' },
        });
        expect(execReadAll.json().issue.linkedResources.map((r: ClientNativeResource) => r.id)).toEqual(['res-public', 'res-exec-secret']);
        expect((await app.inject({ method: 'GET', url: '/v1/lmc/briefings/issues/issue-exec-1', headers: { authorization: 'Bearer exec1' } })).statusCode).toBe(200);

        // 5. Admin DM targets never leak raw dingtalkUserId; non-admin gets 403
        expect((await app.inject({ method: 'GET', url: '/v1/lmc/briefings/admin/dm-targets', headers: { authorization: 'Bearer exec1' } })).statusCode).toBe(403);
        const dmTargetsRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/briefings/admin/dm-targets',
            headers: { authorization: 'Bearer admin1' },
        });
        expect(dmTargetsRes.statusCode).toBe(200);
        expect(JSON.stringify(dmTargetsRes.json())).not.toContain('staff-');
        expect(dmTargetsRes.json().colleagues).toHaveLength(3);

        // 6. Send all-member issue via private DM -> uploads cover ONCE, delivers 1 single combined图文 card per recipient with pc_slide=false link
        const dmAllRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/briefings/admin/issues/issue-all-1/send-dm',
            headers: { authorization: 'Bearer admin1' },
            payload: { recipientAccountIds: ['exec1', 'member1', 'member1'], note: '本周周报请查收' },
        });
        expect(dmAllRes.statusCode).toBe(200);
        expect(dmAllRes.json()).toMatchObject({ ok: true, coverEmbedded: true, sentCount: 2, failedCount: 0 });
        expect(uploadedImages).toHaveLength(1);
        expect(sentDms).toHaveLength(2);
        expect(sentDms[0].text).toContain('![全员周报测试](@lALP_BRF_COVER)');
        expect(sentDms[0].text).toContain('本周周报请查收');
        expect(sentDms[0].text).toContain(toDingtalkExternalLinkUrl('https://yulor.example.test/briefings/issue-all-1'));
        expect(audits.at(-1)).toMatchObject({ action: 'briefing.send_dm', targetId: 'issue-all-1' });

        // 7. Sending executive-only issue blocks non-executive recipient while delivering to executive
        const dmExecRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/briefings/admin/issues/issue-exec-1/send-dm',
            headers: { authorization: 'Bearer admin1' },
            payload: { recipientAccountIds: ['exec1', 'member1'], includeCover: false },
        });
        expect(dmExecRes.statusCode).toBe(200);
        expect(dmExecRes.json()).toMatchObject({ sentCount: 1, failedCount: 1, coverEmbedded: false });
        const failedRow = dmExecRes.json().results.find((r: { accountId: string }) => r.accountId === 'member1');
        expect(failedRow.errorCode).toBe('recipient_not_executive');

        // P3-4: When all recipients are ineligible, do NOT waste a DingTalk cover upload
        const uploadsBeforeBlocked = uploadedImages.length;
        const allBlockedRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/briefings/admin/issues/issue-exec-1/send-dm',
            headers: { authorization: 'Bearer admin1' },
            payload: { recipientAccountIds: ['member1'], includeCover: true },
        });
        expect(allBlockedRes.statusCode).toBe(200);
        expect(allBlockedRes.json()).toMatchObject({ sentCount: 0, failedCount: 1, coverEmbedded: false });
        expect(uploadedImages.length).toBe(uploadsBeforeBlocked);

        // 8. Admin ambient backdrop setting: executive & admin can load, regular member gets 404, GC cleans old unused file
        const upBackdrop = await app.inject({
            method: 'POST',
            url: '/v1/lmc/briefings/admin/assets',
            headers: { authorization: 'Bearer admin1' },
            payload: { dataUrl: `data:image/png;base64,${Buffer.concat([Buffer.from(PNG_1X1_BASE64, 'base64'), Buffer.from('bg1')]).toString('base64')}` },
        });
        expect(upBackdrop.statusCode).toBe(200);
        const bgFile = upBackdrop.json().filename as string;

        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/briefings/admin/settings',
            headers: { authorization: 'Bearer exec1' },
            payload: { backdrop: { imageFile: bgFile, opacity: 0.14, blurPx: 20 } },
        })).statusCode).toBe(403);

        const setBg = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/briefings/admin/settings',
            headers: { authorization: 'Bearer admin1' },
            payload: { backdrop: { imageFile: bgFile, opacity: 0.14, blurPx: 20 } },
        });
        expect(setBg.statusCode).toBe(200);
        expect(setBg.json().backdrop).toMatchObject({ imageFile: bgFile, opacity: 0.14, blurPx: 20 });

        const execOvWithBg = await app.inject({ method: 'GET', url: '/v1/lmc/briefings/overview', headers: { authorization: 'Bearer exec1' } });
        expect(execOvWithBg.json().backdrop?.imageFile).toBe(bgFile);
        expect((await app.inject({ method: 'GET', url: `/v1/lmc/briefings/assets/${bgFile}`, headers: { authorization: 'Bearer exec1' } })).statusCode).toBe(200);
        expect((await app.inject({ method: 'GET', url: `/v1/lmc/briefings/assets/${bgFile}`, headers: { authorization: 'Bearer member1' } })).statusCode).toBe(404);

        const clearBg = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/briefings/admin/settings',
            headers: { authorization: 'Bearer admin1' },
            payload: { backdrop: null },
        });
        expect(clearBg.statusCode).toBe(200);
        expect(clearBg.json().backdrop).toBeNull();
        expect(existsSync(resolveBriefingAssetPath(bgFile)!)).toBe(false);
    });
});
