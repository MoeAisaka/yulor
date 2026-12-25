import Fastify from 'fastify';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { memberPolicyStore, resolveEffectiveMemberPolicy } from '../access/memberPolicies';
import { resolveBriefingAssetPath, resolveBriefingAssetsDir } from './assets';
import { registerBriefingRoutes } from './routes';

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
});
