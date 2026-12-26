import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import fastify from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { allowsRuntimeHttp } from '../access/runtimeScope';
import { registerBriefingRoutes } from '../briefings/routes';
import { briefingStore } from '../briefings/store';
import { registerLiaisonAndExecutiveRoutes } from '../liaison/routes';
import { teamLiaisonStore } from '../liaison/store';
import {
    buildHtmlDownloadDisposition,
    extractReadableTextFromHtml,
    NATIVE_HTML_PREVIEW_CSP,
    prepareNativeHtmlPreview,
    resolveNativeHtmlAssetsDir,
} from './nativeHtmlAssets';
import { isNativeResourceHubEnabled } from './config';
import { nativeResourceHubStore } from './nativeStore';
import { registerResourceHubRoutes } from './routes';
import { resourceHubStore } from './store';

describe('Pure-MIT Native Resource Hub (server + briefings + executive intelligence)', () => {
    let tmpDir: string;
    let prevDataDir: string | undefined;
    let prevNativePath: string | undefined;
    let prevHtmlDir: string | undefined;
    let prevPubPath: string | undefined;
    let prevConfigJson: string | undefined;
    let prevNativeFlag: string | undefined;

    const ORIGIN = 'https://yulor.example.test';
    const members = [
        { id: 'admin1', role: 'admin' as const, enabled: true, displayName: 'Admin One', department: 'Platform', executiveBriefing: true },
        { id: 'exec1', role: 'member' as const, enabled: true, displayName: 'Boss Jane', department: 'Leadership', executiveBriefing: true },
        { id: 'alice', role: 'member' as const, enabled: true, displayName: 'Alice', department: 'Product', executiveBriefing: false },
        { id: 'bob', role: 'member' as const, enabled: true, displayName: 'Bob', department: 'Engineering', executiveBriefing: false },
        { id: 'disabled1', role: 'member' as const, enabled: false, displayName: 'Former Staff', department: 'Sales', executiveBriefing: false },
    ];
    let nowMs = 1_798_300_000_000;
    const followUps: Array<Record<string, unknown>> = [];
    const conflicts: Array<Record<string, unknown>> = [];

    function buildApp() {
        const app = fastify();
        const verifyToken = async (token: string) => {
            if (token.startsWith('web:')) return { userId: token.slice(4), kind: 'web' };
            if (token.startsWith('sess:')) {
                const [, uid, sid, mode] = token.split(':');
                return { userId: uid, kind: 'session', extras: { sessionId: sid, machineId: 'm1', ...(mode ? { botMode: mode } : {}) } };
            }
            return null;
        };
        const activeMembers = () => members
            .filter((m) => m.enabled)
            .map((m) => ({
                id: m.id,
                displayName: m.displayName,
                department: m.department,
                role: m.role,
                executiveBriefing: m.executiveBriefing,
            }));

        registerResourceHubRoutes(app, {
            origin: ORIGIN,
            verifyToken,
            loadActor: async (accountId, tokenKind, extras) => {
                const m = members.find((x) => x.id === accountId);
                if (!m) return null;
                const ex = extras as { sessionId?: string; botMode?: string } | undefined;
                return {
                    id: m.id,
                    role: m.role,
                    enabled: m.enabled,
                    displayName: m.displayName,
                    executiveBriefing: m.executiveBriefing,
                    tokenKind,
                    sessionId: ex?.sessionId ?? null,
                    isGroupBot: ex?.botMode === 'group',
                };
            },
            loadAccountIdentity: async (accountId) => ({
                accountId,
                role: 'member',
                displayName: accountId,
                provider: null,
                corpId: null,
                orgUserId: null,
                unionId: null,
                department: null,
            }),
            verifySessionOwner: async (accountId, sessionId) => sessionId.startsWith(`${accountId}-`),
            readConfig: () => null,
            nativeEnabled: () => true,
            listActiveMembers: async () => activeMembers(),
            onExecutiveFollowUp: async (payload) => {
                followUps.push(payload);
                return { inboxDelivered: true, dingtalkDelivered: payload.notifyDingtalk };
            },
            onAutoSyncConflict: async (payload) => {
                conflicts.push(payload);
            },
            now: () => nowMs,
        });

        registerBriefingRoutes(app, {
            origin: ORIGIN,
            verifyToken,
            loadAccountRole: async (uid) => {
                const m = members.find((x) => x.id === uid);
                return m ? { id: m.id, role: m.role, enabled: m.enabled } : null;
            },
            isExecutiveBriefingEnabled: (uid) => Boolean(members.find((x) => x.id === uid)?.executiveBriefing),
            getExecutiveResourceDeck: async (viewer) => nativeResourceHubStore.buildExecutiveResourceDeck(viewer),
        });

        registerLiaisonAndExecutiveRoutes(app, {
            origin: ORIGIN,
            verifyToken,
            multiAccountEnabled: () => true,
            loadActor: async (uid) => {
                const m = members.find((x) => x.id === uid);
                if (!m) return null;
                return {
                    id: m.id,
                    role: m.role,
                    enabled: m.enabled,
                    approvalPending: false,
                    displayName: m.displayName,
                    department: m.department,
                    teamLiaisonEnabled: true,
                    executiveBriefing: m.executiveBriefing,
                };
            },
            listMembers: async () => activeMembers().map((m) => ({
                accountId: m.id,
                username: m.id,
                displayName: m.displayName,
                department: m.department,
                avatarUrl: null,
                role: m.role,
                teamLiaisonEnabled: true,
                hasActiveSession: false,
            })),
            ownsSession: async () => true,
            isSessionLive: async () => false,
            listLiveSessionIds: async () => new Set(),
            listExecutiveResources: async (viewer) => nativeResourceHubStore
                .getLibraryForViewer(viewer, { includeArchived: false })
                .resources.map((r) => ({
                    id: r.id,
                    name: r.name,
                    project: r.project,
                    type: r.type,
                    description: r.description,
                    conclusion: r.conclusion ?? null,
                    ownerName: r.ownerName,
                    hosted: r.hosted,
                    url: r.url,
                    submittedToExecutive: r.submittedToExecutive,
                    pinnedGlobally: r.pinnedGlobally,
                    updatedAt: r.updatedAt,
                })),
            now: () => nowMs,
        });

        return app;
    }

    beforeAll(() => {
        prevDataDir = process.env.DATA_DIR;
        prevNativePath = process.env.LMC_NATIVE_RESOURCE_HUB_PATH;
        prevHtmlDir = process.env.LMC_RESOURCE_HUB_HTML_DIR;
        prevPubPath = process.env.LMC_RESOURCE_HUB_PATH;
        prevConfigJson = process.env.LMC_RESOURCE_HUB_CONFIG_JSON;
        prevNativeFlag = process.env.LMC_NATIVE_RESOURCE_HUB;
    });

    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yulor-native-rh-'));
        process.env.DATA_DIR = tmpDir;
        process.env.LMC_NATIVE_RESOURCE_HUB_PATH = path.join(tmpDir, 'lmc-native-resource-hub.json');
        process.env.LMC_RESOURCE_HUB_HTML_DIR = path.join(tmpDir, 'html-assets');
        process.env.LMC_RESOURCE_HUB_PATH = path.join(tmpDir, 'lmc-resource-hub.json');
        process.env.LMC_BRIEFINGS_PATH = path.join(tmpDir, 'lmc-briefings.json');
        delete process.env.LMC_RESOURCE_HUB_CONFIG_JSON;
        delete process.env.LMC_NATIVE_RESOURCE_HUB;
        nativeResourceHubStore.resetCacheForTests();
        resourceHubStore.resetCacheForTests();
        teamLiaisonStore.resetCacheForTests();
        followUps.length = 0;
        conflicts.length = 0;
        nowMs = 1_798_300_000_000;
    });

    afterAll(() => {
        if (prevDataDir !== undefined) process.env.DATA_DIR = prevDataDir;
        else delete process.env.DATA_DIR;
        if (prevNativePath !== undefined) process.env.LMC_NATIVE_RESOURCE_HUB_PATH = prevNativePath;
        else delete process.env.LMC_NATIVE_RESOURCE_HUB_PATH;
        if (prevHtmlDir !== undefined) process.env.LMC_RESOURCE_HUB_HTML_DIR = prevHtmlDir;
        else delete process.env.LMC_RESOURCE_HUB_HTML_DIR;
        if (prevPubPath !== undefined) process.env.LMC_RESOURCE_HUB_PATH = prevPubPath;
        else delete process.env.LMC_RESOURCE_HUB_PATH;
        if (prevConfigJson !== undefined) process.env.LMC_RESOURCE_HUB_CONFIG_JSON = prevConfigJson;
        else delete process.env.LMC_RESOURCE_HUB_CONFIG_JSON;
        if (prevNativeFlag !== undefined) process.env.LMC_NATIVE_RESOURCE_HUB = prevNativeFlag;
        else delete process.env.LMC_NATIVE_RESOURCE_HUB;
        delete process.env.LMC_BRIEFINGS_PATH;
    });

    it('prepares HTML preview safely without mutating stored bytes, fixes SVG height=auto, and extracts clean AI text', () => {
        const html = '<!doctype html><html><head><style>.a{color:red}</style><script>alert(1)</script></head><body><h1>Q4 Revenue</h1><svg viewBox="0 0 100 100" height="auto"></svg><p>Growth &amp; Margin: +18%</p></body></html>';
        const buf = Buffer.from(html, 'utf8');
        const prepared = prepareNativeHtmlPreview(buf);
        expect(prepared.startsWith('<!doctype html><script data-yulor-preview-helper>')).toBe(true);
        expect(prepared).not.toContain('height="auto"');
        expect(NATIVE_HTML_PREVIEW_CSP).toContain('sandbox allow-scripts');
        expect(NATIVE_HTML_PREVIEW_CSP).not.toContain('allow-same-origin');

        const extracted = extractReadableTextFromHtml(buf, 500);
        expect(extracted.text).toContain('Q4 Revenue');
        expect(extracted.text).toContain('Growth & Margin: +18%');
        expect(extracted.text).not.toContain('alert(1)');
        expect(extracted.text).not.toContain('color:red');
        expect(extracted.truncated).toBe(false);
    });

    it('enforces ACL isolation, executive read+download privilege without edit rights, HTML preview CSP, download byte-identity, and revocation cleanup', async () => {
        const app = buildApp();
        const htmlSource = '<!doctype html><html><body><h2>Board Deck</h2><p>Net retention 124%</p></body></html>';
        const htmlBuf = Buffer.from(htmlSource, 'utf8');
        const htmlBase64 = htmlBuf.toString('base64');

        // Alice creates a private report (read: selected [alice] -> wait: private read forces private download)
        const badPerm = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/resources',
            headers: { authorization: 'Bearer web:alice' },
            payload: {
                kind: 'hosted_html',
                name: 'Invalid Perm Report',
                project: 'General',
                type: 'Report',
                filename: 'bad.html',
                htmlBase64,
                inheritPermissions: false,
                permissions: { read: 'private', download: 'readers', readers: [], downloaders: [], readGroups: [], downloadGroups: [] },
            },
        });
        expect(badPerm.statusCode).toBe(400);

        // Alice creates a restricted report shared read-only (no download) with Bob, and submits to Executive
        const createRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/resources',
            headers: { authorization: 'Bearer web:alice' },
            payload: {
                kind: 'hosted_html',
                name: 'Q4 Pricing Analysis',
                project: 'General',
                type: 'Report',
                description: 'Detailed pricing study',
                conclusion: 'Recommend 8% tier lift on Pro plan starting next month.',
                filename: 'q4-pricing.html',
                htmlBase64,
                inheritPermissions: false,
                permissions: {
                    read: 'selected',
                    download: 'private',
                    readers: ['bob'],
                    downloaders: [],
                    readGroups: [],
                    downloadGroups: [],
                },
                submittedToExecutive: true,
            },
        });
        expect(createRes.statusCode).toBe(201);
        const created = createRes.json().resource;
        expect(created.restricted).toBe(true);
        expect(created.canEdit).toBe(true);
        expect(created.submittedToExecutive).toBe(true);

        // Bob can view & preview, CANNOT download (403), CANNOT see permissions list, CANNOT edit (403)
        const bobDetail = await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${created.id}`,
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(bobDetail.statusCode).toBe(200);
        expect(bobDetail.json().resource.canDownload).toBe(false);
        expect(bobDetail.json().resource.permissions).toBeUndefined();
        expect(bobDetail.json().resource.readers).toBeUndefined();

        const bobPreview = await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${created.id}/preview`,
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(bobPreview.statusCode).toBe(200);
        expect(bobPreview.headers['content-security-policy']).toBe(NATIVE_HTML_PREVIEW_CSP);
        expect(bobPreview.headers['content-security-policy']).not.toContain('allow-same-origin');
        expect(bobPreview.body).toContain('data-yulor-preview-helper');
        expect(bobPreview.body).toContain('Board Deck');

        const bobDownload = await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${created.id}/download`,
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(bobDownload.statusCode).toBe(403);

        // Executive (exec1) is NOT in readers, yet has read + download privilege, and CANNOT edit content (403)
        const execDownload = await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${created.id}/download`,
            headers: { authorization: 'Bearer web:exec1' },
        });
        expect(execDownload.statusCode).toBe(200);
        expect(createHash('sha256').update(execDownload.rawPayload).digest('hex')).toBe(
            createHash('sha256').update(htmlBuf).digest('hex'),
        );
        expect(execDownload.body).not.toContain('data-yulor-preview-helper');

        const execEdit = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/resource-hub/resources/${created.id}`,
            headers: { authorization: 'Bearer web:exec1' },
            payload: { expectedRevision: created.editRevision, name: 'Hijacked Title' },
        });
        expect(execEdit.statusCode).toBe(403);

        // Bob favorites the report, then Alice revokes Bob's access -> Bob loses list, favorite, preview, and ai-context immediately
        const bobFav = await app.inject({
            method: 'PUT',
            url: `/v1/lmc/resource-hub/favorites/${created.id}`,
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(bobFav.statusCode).toBe(200);
        expect(bobFav.json().favorites).toContain(created.id);

        nowMs += 1000;
        const revokeRes = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/resource-hub/resources/${created.id}`,
            headers: { authorization: 'Bearer web:alice' },
            payload: {
                expectedRevision: created.editRevision,
                inheritPermissions: false,
                permissions: { read: 'private', download: 'private', readers: [], downloaders: [], readGroups: [], downloadGroups: [] },
            },
        });
        expect(revokeRes.statusCode).toBe(200);

        const bobLibAfter = await app.inject({
            method: 'GET',
            url: '/v1/lmc/resource-hub/library',
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(bobLibAfter.json().resources).toHaveLength(0);
        expect(bobLibAfter.json().favorites).toHaveLength(0);

        const bobPreviewAfter = await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${created.id}/preview`,
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(bobPreviewAfter.statusCode).toBe(404);

        // Executive follow-up to Bob MUST fail closed (409 recipient_cannot_read) because Bob lost read access!
        const followFail = await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${created.id}/follow-up`,
            headers: { authorization: 'Bearer web:exec1' },
            payload: { recipientAccountId: 'bob', note: 'Please review Q4 lift' },
        });
        expect(followFail.statusCode).toBe(409);
        expect(followFail.json().error).toBe('recipient_cannot_read');

        // Executive follow-up to Alice (creator) succeeds and records delivery
        const followOk = await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${created.id}/follow-up`,
            headers: { authorization: 'Bearer web:exec1' },
            payload: { recipientAccountId: 'alice', note: 'Proceed with 8% lift rollout plan' },
        });
        expect(followOk.statusCode).toBe(200);
        expect(followUps).toHaveLength(1);
        expect(followUps[0]).toMatchObject({ toAccountId: 'alice', resourceId: created.id });

        // Symlink containment check: replace stored asset with a symlink -> preview & download refuse (404)
        const htmlDir = resolveNativeHtmlAssetsDir();
        const storedFiles = fs.readdirSync(htmlDir).filter((f) => f.endsWith('.html'));
        expect(storedFiles).toHaveLength(1);
        const secretOutside = path.join(tmpDir, 'outside-secret.txt');
        fs.writeFileSync(secretOutside, 'TOP_SECRET_LEAK');
        const assetFull = path.join(htmlDir, storedFiles[0]);
        fs.unlinkSync(assetFull);
        fs.symlinkSync(secretOutside, assetFull);
        const symlinkPreview = await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${created.id}/preview`,
            headers: { authorization: 'Bearer web:alice' },
        });
        expect(symlinkPreview.statusCode).toBe(404);
        await app.close();
    });

    it('powers Executive Reading Room deck, unread-first sorting, home-dock pins, global pin/archive, and 7th executive intelligence source', async () => {
        const app = buildApp();
        const makeLink = async (name: string, conclusion: string, submitted: boolean) => {
            nowMs += 1000;
            const res = await app.inject({
                method: 'POST',
                url: '/v1/lmc/resource-hub/resources',
                headers: { authorization: 'Bearer web:alice' },
                payload: {
                    kind: 'link',
                    name,
                    project: 'General',
                    type: 'Dashboard',
                    url: `https://bi.example.test/${encodeURIComponent(name)}`,
                    conclusion,
                    submittedToExecutive: submitted,
                },
            });
            expect(res.statusCode).toBe(201);
            return res.json().resource;
        };

        const r1 = await makeLink('Daily Revenue Cockpit', 'Revenue +14% WoW across core lines', true);
        const r2 = await makeLink('Ops Retention Pulse', 'Day-7 retention reached 48.2%', true);
        const r3 = await makeLink('Internal Draft Notes', 'Working scratchpad', false);

        // Boss pins r1 to personal dock and marks r2 read -> unread r1 floats above read r2!
        expect((await app.inject({
            method: 'PUT',
            url: `/v1/lmc/resource-hub/executive/pins/${r1.id}`,
            headers: { authorization: 'Bearer web:exec1' },
        })).statusCode).toBe(200);
        expect((await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/views/${r2.id}`,
            headers: { authorization: 'Bearer web:exec1' },
        })).statusCode).toBe(200);
        expect((await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${r1.id}/executive-action`,
            headers: { authorization: 'Bearer web:exec1' },
            payload: { action: 'pin_global' },
        })).statusCode).toBe(200);

        // Briefings overview embeds resourceDeck directly!
        const overviewRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/briefings/overview',
            headers: { authorization: 'Bearer web:exec1' },
        });
        expect(overviewRes.statusCode).toBe(200);
        const deck = overviewRes.json().resourceDeck;
        expect(deck.enabled).toBe(true);
        expect(deck.unreadSubmittedCount).toBe(1);
        expect(deck.pendingReview.map((x: any) => x.id)).toEqual([r1.id, r2.id]);
        expect(deck.pinnedDashboards.map((x: any) => x.id)).toEqual([r1.id]);
        expect(deck.globalPinned.map((x: any) => x.id)).toEqual([r1.id]);

        // 7th cross-team executive intelligence source (`resources`)
        const intelRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/executive/intelligence?sources=resources&q=Retention',
            headers: { authorization: 'Bearer web:exec1' },
        });
        expect(intelRes.statusCode).toBe(200);
        expect(intelRes.json().sources.resources.items).toHaveLength(1);
        expect(intelRes.json().sources.resources.items[0].id).toBe(r2.id);

        // Boss archives r3 cleanly
        const archRes = await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${r3.id}/executive-action`,
            headers: { authorization: 'Bearer web:exec1' },
            payload: { action: 'archive' },
        });
        expect(archRes.statusCode).toBe(200);
        expect(archRes.json().resource.archived).toBe(true);
        await app.close();
    });

    it('seamlessly serves existing chat publish/update/auto-sync & enforces topic ACL + session runtimeScope boundaries', async () => {
        const app = buildApp();
        const v1Html = Buffer.from('<!doctype html><html><body><h1>V1</h1></body></html>', 'utf8').toString('base64');
        const v2Html = Buffer.from('<!doctype html><html><body><h1>V2</h1></body></html>', 'utf8').toString('base64');

        // Chat publish in native mode
        const pubRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/publish',
            headers: { authorization: 'Bearer web:alice' },
            payload: {
                requestId: 'req-native-publish-001',
                sessionId: 'alice-s1',
                messageId: 'msg-1',
                kind: 'hosted_html',
                name: 'Weekly Pipeline Report',
                project: 'General',
                type: 'Report',
                description: 'Published from chat',
                conclusion: 'Throughput doubled after batching.',
                submittedToExecutive: true,
                filename: 'pipeline.html',
                htmlBase64: v1Html,
                autoSyncEnabled: true,
            },
        });
        expect(pubRes.statusCode).toBe(200);
        const pub = pubRes.json().publication;
        expect(pub.resourceUrl).toBe(`/resources/${encodeURIComponent(pub.resourceId)}`);

        // Bound session token can search & read ai-context & auto-sync finalized HTML
        const sessSearch = await app.inject({
            method: 'GET',
            url: '/v1/lmc/resource-hub/search?q=Pipeline',
            headers: { authorization: 'Bearer sess:alice:alice-s1' },
        });
        expect(sessSearch.statusCode).toBe(200);
        expect(sessSearch.json().resources).toHaveLength(1);

        const sessRead = await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${pub.resourceId}/ai-context`,
            headers: { authorization: 'Bearer sess:alice:alice-s1' },
        });
        expect(sessRead.statusCode).toBe(200);
        expect(sessRead.json().textExcerpt).toContain('V1');

        nowMs += 1000;
        const autoSync = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/auto-sync-report',
            headers: { authorization: 'Bearer sess:alice:alice-s1' },
            payload: {
                publicationId: pub.id,
                sessionId: 'alice-s1',
                stage: 'final',
                filename: 'pipeline.html',
                htmlBase64: v2Html,
            },
        });
        expect(autoSync.statusCode).toBe(200);
        expect(autoSync.json().skipped).toBe(false);

        // Concurrent external edit on web causes next auto-sync to fail closed (409) & pause autoSyncEnabled
        nowMs += 1000;
        const webPatch = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/resource-hub/resources/${pub.resourceId}`,
            headers: { authorization: 'Bearer web:admin1' },
            payload: {
                expectedRevision: autoSync.json().publication.lastKnownRevision,
                description: 'Admin tweaked summary',
            },
        });
        expect(webPatch.statusCode).toBe(200);

        const v3Html = Buffer.from('<!doctype html><html><body><h1>V3</h1></body></html>', 'utf8').toString('base64');
        const conflictSync = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/auto-sync-report',
            headers: { authorization: 'Bearer sess:alice:alice-s1' },
            payload: {
                publicationId: pub.id,
                sessionId: 'alice-s1',
                stage: 'final',
                filename: 'pipeline.html',
                htmlBase64: v3Html,
            },
        });
        expect(conflictSync.statusCode).toBe(409);
        expect(conflicts).toHaveLength(1);

        // Group bot & runtimeScope boundaries
        const normalScope = { sessionId: 'alice-s1', machineId: 'm1' };
        const groupScope = { sessionId: 'grp-1', machineId: 'm1', botMode: 'group' as const };
        expect(await allowsRuntimeHttp(normalScope, 'GET', '/v1/lmc/resource-hub/search')).toBe(true);
        expect(await allowsRuntimeHttp(normalScope, 'GET', `/v1/lmc/resource-hub/resources/${pub.resourceId}/ai-context`)).toBe(true);
        expect(await allowsRuntimeHttp(normalScope, 'POST', '/v1/lmc/resource-hub/resources', {})).toBe(false);
        expect(await allowsRuntimeHttp(normalScope, 'GET', `/v1/lmc/resource-hub/resources/${pub.resourceId}/preview`)).toBe(false);
        expect(await allowsRuntimeHttp(groupScope, 'GET', '/v1/lmc/resource-hub/search')).toBe(false);
        expect(await allowsRuntimeHttp(groupScope, 'GET', `/v1/lmc/resource-hub/resources/${pub.resourceId}/ai-context`)).toBe(false);

        // Topic ACL: private resource inside topic hides empty topic from Bob
        const privRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/resources',
            headers: { authorization: 'Bearer web:alice' },
            payload: {
                kind: 'link',
                name: 'Secret Strategy',
                project: 'General',
                type: 'Link',
                url: 'https://secret.example.test/doc',
                inheritPermissions: false,
                permissions: { read: 'private', download: 'private', readers: [], downloaders: [], readGroups: [], downloadGroups: [] },
            },
        });
        const privId = privRes.json().resource.id;
        const topicRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/topics',
            headers: { authorization: 'Bearer web:alice' },
            payload: { name: 'Confidential Track', note: 'Internal only', items: [{ resourceId: privId, day: '2026-12-26' }] },
        });
        expect(topicRes.statusCode).toBe(201);
        const bobLib = await app.inject({
            method: 'GET',
            url: '/v1/lmc/resource-hub/library',
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(bobLib.json().topics).toHaveLength(0);
        await app.close();
    });

    it('closes all CR Round 1 findings: O(n) ReDoS immunity, group rename isolation, control-flag revision stability, policy snapshot, and input hardening', async () => {
        // P1-1 + P3-8a: linear O(n) HTML scanning on adversarial unclosed inputs & prototype entity safety
        const t0 = Date.now();
        const unclosedComments = Buffer.from('<!--'.repeat(75_000), 'utf8');
        const unclosedAngles = Buffer.from('<'.repeat(160_000), 'utf8');
        const repeatedSvgs = Buffer.from('<svg '.repeat(40_000), 'utf8');
        const hugeSvgSpaces = Buffer.from(`<svg ${' '.repeat(320_000)}viewBox="0 0 10 10" height="auto"></svg>`, 'utf8');
        const farClosingSvg = Buffer.from(`${'<svg '.repeat(200_000)}>`, 'utf8');
        expect(extractReadableTextFromHtml(unclosedComments).text).toBe('');
        expect(extractReadableTextFromHtml(unclosedAngles).text).toBe('');
        expect(extractReadableTextFromHtml(repeatedSvgs).text).toBe('');
        const preparedSvg = prepareNativeHtmlPreview(hugeSvgSpaces);
        expect(preparedSvg).not.toContain('height="auto"');
        expect(prepareNativeHtmlPreview(farClosingSvg)).toContain('data-yulor-preview-helper');
        expect(Date.now() - t0).toBeLessThan(1500);

        // P2-5: U+0130 ('İ') must NOT shift slice offsets in preview or text extraction
        const turkishHtml = Buffer.from('<p>İİİİİ</p><svg class="k" viewBox="0 0 1 1" height="auto"><path d="M0"/></svg><script>SECRET_JS()</script><p>After</p>', 'utf8');
        const turkishPreview = prepareNativeHtmlPreview(turkishHtml);
        expect(turkishPreview).toContain('<svg class="k" viewBox="0 0 1 1"><path d="M0"/></svg>');
        const turkishText = extractReadableTextFromHtml(turkishHtml);
        expect(turkishText.text).toContain('İİİİİ');
        expect(turkishText.text).toContain('After');
        expect(turkishText.text).not.toContain('SECRET_JS');

        // P3-2 (delta): void <embed> and self-closing <svg/> do NOT swallow following text
        const voidAndSelfClose = extractReadableTextFromHtml(Buffer.from('<p>A</p><embed src="x"><svg viewBox="0 0 1 1"/><p>IMPORTANT</p>', 'utf8'));
        expect(voidAndSelfClose.text).toContain('IMPORTANT');
        expect(voidAndSelfClose.truncated).toBe(false);

        const protoEntity = extractReadableTextFromHtml(Buffer.from('<p>&constructor;&toString;&amp;</p>', 'utf8'));
        expect(protoEntity.text).toBe('&constructor;&toString;&');

        // P3-6: filename stem truncation preserves .html extension, never splits emoji surrogates
        const longName = `${'a'.repeat(148)}.html`;
        const disp = buildHtmlDownloadDisposition(longName, 'res_1');
        expect(disp).toContain('.html"');
        const emojiBoundaryDisp = buildHtmlDownloadDisposition(`${'x'.repeat(143)}🚀.html`, 'res_1');
        expect(emojiBoundaryDisp).toContain('.html"');
        const surrogateDisp = buildHtmlDownloadDisposition(`bad\uD800.html`, 'res_1');
        expect(surrogateDisp).toContain('.html"');

        // P3-2: malformed external config fails closed instead of falling back to native
        process.env.LMC_RESOURCE_HUB_CONFIG_JSON = JSON.stringify({ webUrl: 'http://192.168.1.137:18481', mcpUrl: 'https://192.168.1.137:18481/mcp', tlsPinSha256: 'bad-pin' });
        expect(isNativeResourceHubEnabled()).toBe(false);
        process.env.LMC_RESOURCE_HUB_CONFIG_JSON = JSON.stringify({ mode: 'native' });
        expect(isNativeResourceHubEnabled()).toBe(true);
        delete process.env.LMC_RESOURCE_HUB_CONFIG_JSON;

        const app = buildApp();

        // P2-2: long CJK URL (>2048 after percent-encoding) rejected with 400
        const longCjkUrl = `https://bi.example.test/${'测'.repeat(300)}`;
        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/resources',
            headers: { authorization: 'Bearer web:alice' },
            payload: { kind: 'link', name: 'Too Long CJK', project: 'General', type: 'Link', url: longCjkUrl },
        })).statusCode).toBe(400);

        // P2-4 + P3-4: group rename + old name reuse does NOT leak access; duplicate name without id -> 409
        const g1Res = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/resource-hub/admin/groups',
            headers: { authorization: 'Bearer web:admin1' },
            payload: { name: 'Finance', memberIds: ['alice'] },
        });
        expect(g1Res.statusCode).toBe(200);
        const g1Id = g1Res.json().group.id;

        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/resource-hub/admin/groups',
            headers: { authorization: 'Bearer web:admin1' },
            payload: { name: 'Finance', memberIds: ['bob'] },
        })).statusCode).toBe(409);

        const gRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/resources',
            headers: { authorization: 'Bearer web:admin1' },
            payload: {
                kind: 'link',
                name: 'Finance Only Link',
                project: 'General',
                type: 'Link',
                url: 'https://bi.example.test/fin?token=secret123&tab=1',
                inheritPermissions: false,
                permissions: { read: 'selected', download: 'readers', readers: [], downloaders: [], readGroups: ['Finance'], downloadGroups: [] },
            },
        });
        expect(gRes.statusCode).toBe(201);
        const finId = gRes.json().resource.id;
        expect(gRes.json().resource.permissions.readGroups).toEqual([g1Id]);

        // Rename g1 -> Treasury, create new Finance with Bob -> Bob MUST NOT read finId!
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/resource-hub/admin/groups',
            headers: { authorization: 'Bearer web:admin1' },
            payload: { id: g1Id, name: 'Treasury', memberIds: ['alice'] },
        })).statusCode).toBe(200);
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/resource-hub/admin/groups',
            headers: { authorization: 'Bearer web:admin1' },
            payload: { name: 'Finance', memberIds: ['bob'] },
        })).statusCode).toBe(200);
        expect((await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${finId}`,
            headers: { authorization: 'Bearer web:bob' },
        })).statusCode).toBe(404);
        expect((await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${finId}`,
            headers: { authorization: 'Bearer web:alice' },
        })).statusCode).toBe(200);

        // P3-7: executive/intelligence scrubs ?token= in resource URLs
        const intelScrub = await app.inject({
            method: 'GET',
            url: '/v1/lmc/executive/intelligence?sources=resources&q=Finance',
            headers: { authorization: 'Bearer web:exec1' },
        });
        expect(intelScrub.statusCode).toBe(200);
        expect(intelScrub.json().sources.resources.items[0].url).not.toContain('secret123');
        expect(intelScrub.json().sources.resources.items[0].url).toContain('tab=1');

        // P3-5: PATCH htmlBase64 on a link returns 400 kind_mismatch
        const htmlB64 = Buffer.from('<!doctype html><html><body>hi</body></html>', 'utf8').toString('base64');
        expect((await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/resource-hub/resources/${finId}`,
            headers: { authorization: 'Bearer web:admin1' },
            payload: { expectedRevision: gRes.json().resource.editRevision, filename: 'x.html', htmlBase64: htmlB64 },
        })).statusCode).toBe(400);

        // P3-3: inheritPermissions:false without permissions -> 400; deleting restrictive default policy snapshots permissions (fail-closed)
        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/resources',
            headers: { authorization: 'Bearer web:alice' },
            payload: { kind: 'link', name: 'Bad Inherit', project: 'General', type: 'Link', url: 'https://bi.example.test/x', inheritPermissions: false },
        })).statusCode).toBe(400);

        const polRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/resource-hub/admin/default-policies',
            headers: { authorization: 'Bearer web:admin1' },
            payload: {
                project: 'General',
                type: 'Report',
                permissions: { read: 'private', download: 'private', readers: [], downloaders: [], readGroups: [], downloadGroups: [] },
            },
        });
        expect(polRes.statusCode).toBe(200);
        const polId = polRes.json().policy.id;

        const inhRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/resources',
            headers: { authorization: 'Bearer web:alice' },
            payload: { kind: 'link', name: 'Inherited Private Report', project: 'General', type: 'Report', url: 'https://bi.example.test/priv' },
        });
        expect(inhRes.statusCode).toBe(201);
        const inhId = inhRes.json().resource.id;
        expect((await app.inject({ method: 'GET', url: `/v1/lmc/resource-hub/resources/${inhId}`, headers: { authorization: 'Bearer web:bob' } })).statusCode).toBe(404);

        expect((await app.inject({ method: 'DELETE', url: `/v1/lmc/resource-hub/admin/default-policies/${polId}`, headers: { authorization: 'Bearer web:admin1' } })).statusCode).toBe(200);
        // Bob MUST STILL get 404 after deleting the restrictive policy!
        expect((await app.inject({ method: 'GET', url: `/v1/lmc/resource-hub/resources/${inhId}`, headers: { authorization: 'Bearer web:bob' } })).statusCode).toBe(404);

        // P2-3: executive pin_global does NOT bump editRevision or break Alice's auto-sync; archived returns 409 resource_archived
        const pubRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/publish',
            headers: { authorization: 'Bearer web:alice' },
            payload: {
                sessionId: 'alice-s2',
                messageId: 'msg-p23',
                kind: 'hosted_html',
                name: 'AutoSync Stable',
                project: 'General',
                type: 'Report',
                filename: 'stable.html',
                htmlBase64: htmlB64,
                autoSyncEnabled: true,
            },
        });
        expect(pubRes.statusCode).toBe(200);
        const pub = pubRes.json().publication;
        expect((await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${pub.resourceId}/executive-action`,
            headers: { authorization: 'Bearer web:exec1' },
            payload: { action: 'pin_global' },
        })).statusCode).toBe(200);

        const htmlV2 = Buffer.from('<!doctype html><html><body>v2</body></html>', 'utf8').toString('base64');
        const syncAfterPin = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/auto-sync-report',
            headers: { authorization: 'Bearer sess:alice:alice-s2' },
            payload: { publicationId: pub.id, sessionId: 'alice-s2', stage: 'final', filename: 'stable.html', htmlBase64: htmlV2 },
        });
        expect(syncAfterPin.statusCode).toBe(200);

        expect((await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${pub.resourceId}/executive-action`,
            headers: { authorization: 'Bearer web:exec1' },
            payload: { action: 'archive' },
        })).statusCode).toBe(200);
        const syncAfterArchive = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/auto-sync-report',
            headers: { authorization: 'Bearer sess:alice:alice-s2' },
            payload: { publicationId: pub.id, sessionId: 'alice-s2', stage: 'final', filename: 'stable.html', htmlBase64: htmlB64 },
        });
        expect(syncAfterArchive.statusCode).toBe(409);
        expect(syncAfterArchive.json().error).toBe('resource_archived');

        // P3-8b: native sso-launch rejects path traversal to protocol-relative URL
        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/sso-launch',
            headers: { authorization: 'Bearer web:alice' },
            payload: { resourceUrl: '/resources/../..//evil.test' },
        })).statusCode).toBe(400);
        const goodLaunch = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/sso-launch',
            headers: { authorization: 'Bearer web:alice' },
            payload: { resourceUrl: `/resources/${pub.resourceId}` },
        });
        expect(goodLaunch.statusCode).toBe(200);
        expect(goodLaunch.json().launchUrl).toBe(`/resources/${pub.resourceId}`);
        await app.close();
    });

    it('hot-reloads externally replaced store files via stat validation without restarting', async () => {
        const app = buildApp();
        const before = await app.inject({
            method: 'GET',
            url: '/v1/lmc/resource-hub/library',
            headers: { authorization: 'Bearer web:admin1' },
        });
        expect(before.statusCode).toBe(200);
        expect(before.json().resources).toHaveLength(0);

        const storeFile = path.join(tmpDir, 'lmc-native-resource-hub.json');
        const externalDoc = {
            schemaVersion: 1,
            settings: { projects: ['General', 'Synced'], types: ['Report'], accessGroups: [], defaultPolicies: [] },
            resources: [{
                id: 'corp_ext_sync_1',
                kind: 'link',
                name: 'External Synced Brief',
                project: 'Synced',
                type: 'Report',
                description: 'Loaded without process restart',
                ownerName: 'Sync',
                audiences: [],
                url: 'https://example.test/brief',
                hosted: false,
                source: 'imported',
                createdBy: 'admin1',
                createdByName: 'Admin',
                createdAt: nowMs,
                updatedAt: nowMs,
                updatedBy: 'admin1',
                editRevision: '1-extsync',
                archived: false,
                inheritPermissions: false,
                permissions: { read: 'private', download: 'private', readers: [], downloaders: [], readGroups: [], downloadGroups: [] },
                submittedToExecutive: false,
                pinnedGlobally: false,
            }],
            topics: [],
            favoritesByAccount: {},
            executivePinsByAccount: {},
            likesByResource: {},
            viewsByResource: {},
        };
        const tmpFile = `${storeFile}.ext.tmp`;
        fs.writeFileSync(tmpFile, JSON.stringify(externalDoc, null, 2), { mode: 0o600 });
        fs.renameSync(tmpFile, storeFile);

        const afterAdmin = await app.inject({
            method: 'GET',
            url: '/v1/lmc/resource-hub/library',
            headers: { authorization: 'Bearer web:admin1' },
        });
        expect(afterAdmin.statusCode).toBe(200);
        expect(afterAdmin.json().resources.map((r: { id: string }) => r.id)).toEqual(['corp_ext_sync_1']);

        // Non-admin member cannot see owner-private synced resource
        const afterMember = await app.inject({
            method: 'GET',
            url: '/v1/lmc/resource-hub/library',
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(afterMember.statusCode).toBe(200);
        expect(afterMember.json().resources).toHaveLength(0);
        await app.close();
    });
});
