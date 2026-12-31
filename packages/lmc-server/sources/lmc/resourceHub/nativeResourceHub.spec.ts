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
        { id: 'admin1', role: 'admin' as const, enabled: true, displayName: 'Admin One', department: 'Platform', executiveBriefing: true, resourceHubAdmin: false },
        { id: 'hubadmin1', role: 'member' as const, enabled: true, displayName: 'Hub Admin', department: 'Product', executiveBriefing: false, resourceHubAdmin: true },
        { id: 'exec1', role: 'member' as const, enabled: true, displayName: 'Boss Jane', department: 'Leadership', executiveBriefing: true, resourceHubAdmin: false },
        { id: 'alice', role: 'member' as const, enabled: true, displayName: 'Alice', department: 'Product', executiveBriefing: false, resourceHubAdmin: false },
        { id: 'bob', role: 'member' as const, enabled: true, displayName: 'Bob', department: 'Engineering', executiveBriefing: false, resourceHubAdmin: false },
        { id: 'disabled1', role: 'member' as const, enabled: false, displayName: 'Former Staff', department: 'Sales', executiveBriefing: false, resourceHubAdmin: false },
    ];
    let nowMs = 1_798_300_000_000;
    const followUps: Array<Record<string, unknown>> = [];
    const conflicts: Array<Record<string, unknown>> = [];
    const topicAlerts: Array<Record<string, unknown>> = [];
    const pendingReviewEvents: Array<Record<string, unknown>> = [];
    const reviewedEvents: Array<Record<string, unknown>> = [];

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
                resourceHubAdmin: m.resourceHubAdmin,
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
                    resourceHubAdmin: m.resourceHubAdmin,
                    tokenKind,
                    sessionId: ex?.sessionId ?? null,
                    isGroupBot: ex?.botMode === 'group',
                    isQuickAsk: ex?.botMode === 'quick_ask',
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
            onTopicItemAdded: async (payload) => {
                topicAlerts.push(payload);
            },
            onResourcePendingReview: async (payload) => {
                pendingReviewEvents.push(payload);
            },
            onResourceReviewed: async (payload) => {
                reviewedEvents.push(payload);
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
        pendingReviewEvents.length = 0;
        reviewedEvents.length = 0;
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
        expect(created.reviewStatus).toBe('approved');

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
            const item = res.json().resource;
            if (item.reviewStatus === 'pending') {
                const rev = await app.inject({
                    method: 'POST',
                    url: `/v1/lmc/resource-hub/resources/${item.id}/review`,
                    headers: { authorization: 'Bearer web:hubadmin1' },
                    payload: { decision: 'approve', expectedEditRevision: item.editRevision },
                });
                expect(rev.statusCode).toBe(200);
                return rev.json().resource;
            }
            return item;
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
        expect(await allowsRuntimeHttp(groupScope, 'GET', '/v1/lmc/resource-hub/search')).toBe(true);
        expect(await allowsRuntimeHttp(groupScope, 'GET', `/v1/lmc/resource-hub/resources/${pub.resourceId}/ai-context`)).toBe(true);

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
        process.env.LMC_RESOURCE_HUB_CONFIG_JSON = JSON.stringify({ webUrl: 'http://198.51.100.10:18481', mcpUrl: 'https://198.51.100.10:18481/mcp', tlsPinSha256: 'bad-pin' });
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
            url: `/v1/lmc/resource-hub/resources/${pub.resourceId}/review`,
            headers: { authorization: 'Bearer web:hubadmin1' },
            payload: { decision: 'approve', expectedEditRevision: pub.lastKnownRevision },
        })).statusCode).toBe(200);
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
        // Auto-sync enters owner self-approval (P1-2); owner approves before exec archives
        const syncAfterPinRev = syncAfterPin.json().publication.lastKnownRevision;
        expect((await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${pub.resourceId}/review`,
            headers: { authorization: 'Bearer web:alice' },
            payload: { decision: 'approve', expectedEditRevision: syncAfterPinRev },
        })).statusCode).toBe(200);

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

    it('limits group search and AI context to explicitly approved current public resources even for the admin creator', async () => {
        const app = buildApp();
        const headers = { authorization: 'Bearer sess:admin1:grp-1:group' };
        const root = '/v1/lmc/resource-hub';
        const get = (suffix: string) => app.inject({ method: 'GET', url: root + suffix, headers });
        const record = (id: string, patch: Record<string, unknown> = {}) => ({
            id, name: id, kind: 'link', project: 'General', type: 'Report', url: 'https://example.test/' + id,
            hosted: false, createdBy: 'admin1', createdByName: 'Admin One', createdAt: nowMs, updatedAt: nowMs,
            updatedBy: 'admin1', editRevision: 'current', reviewStatus: 'approved', inheritPermissions: false,
            permissions: { read: 'all', download: 'readers' }, ...patch,
        });
        const blocked = [
            record('private', { permissions: { read: 'private', download: 'private' } }),
            record('selected', { permissions: { read: 'selected', readers: ['admin1'], download: 'private' } }),
            record('inherited', { project: 'Internal', inheritPermissions: true }),
            record('archived', { archived: true }), record('pending', { reviewStatus: 'pending' }),
            record('rejected', { reviewStatus: 'rejected' }), record('legacy', { reviewStatus: undefined }),
            record('catalog', { source: 'catalog', permissions: undefined }),
        ];
        const old = { revision: 'old-version', savedBy: 'admin1', savedAt: nowMs - 1, name: 'old-report',
            project: 'General', type: 'Report', description: 'historical-secret', restricted: false };
        const visible = record('public', { description: 'verified-summary', updatedAt: nowMs - 1, revisions: [old] });
        fs.writeFileSync(path.join(tmpDir, 'lmc-native-resource-hub.json'), JSON.stringify({
            schemaVersion: 1, resources: [...blocked, visible], favoritesByAccount: { admin1: ['public'] },
            settings: { projects: ['General', 'Internal'], types: ['Report'], defaultPolicies: [{
                id: 'policy-internal', project: 'Internal', permissions: { read: 'private', download: 'private' },
                updatedAt: nowMs, updatedBy: 'admin1',
            }] },
        }));
        try {
            for (const query of ['?includeArchived=1', '?limit=1&includeArchived=true']) {
                const result = await get('/search' + query);
                expect(result.statusCode).toBe(200);
                expect(result.json().resources).toMatchObject([{ id: 'public', description: 'verified-summary' }]);
                expect(result.body).not.toMatch(/admin1|Admin One|favorite|permissions|canEdit|reviewNote|executivePinned/);
            }
            for (const { id } of blocked) {
                expect((await get('/resources/' + id + '/ai-context')).statusCode, id).toBe(404);
                expect(nativeResourceHubStore.isPublicGroupResource(id)).toBe(false);
            }
            expect(nativeResourceHubStore.isPublicGroupResource('public')).toBe(true);
            const current = await get('/resources/public/ai-context?revision=current');
            expect(current.json()).toMatchObject({ id: 'public', description: 'verified-summary', canDownload: false });
            expect(current.body).not.toMatch(/admin1|Admin One|historical-secret/);
            const historical = '/resources/public/ai-context?revision=old-version';
            expect((await get(historical)).statusCode).toBe(404);
            const human = await app.inject({ method: 'GET', url: root + historical, headers: { authorization: 'Bearer web:admin1' } });
            expect(human.json().description).toBe('historical-secret');
            for (const suffix of ['/library', '/taxonomy', '/resources/public', '/resources/public/download',
                '/resources/public/preview', '/publications?sessionId=grp-1']) {
                expect((await get(suffix)).statusCode, suffix).toBe(403);
            }
            expect((await app.inject({ method: 'POST', url: root + '/agent/create', headers, payload: { sessionId: 'grp-1' } })).statusCode).toBe(403);
        } finally {
            await app.close();
        }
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

    it('persists followed audiences per account and enforces batch-update & batch-group-access with preview and 10-min conflict-checked undo', async () => {
        const app = buildApp();

        // Setup taxonomy + groups
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/resource-hub/admin/taxonomy',
            headers: { authorization: 'Bearer web:admin1' },
            payload: { projects: ['General', 'Growth', 'Ops'], types: ['Report', 'Dashboard', 'Link'] },
        })).statusCode).toBe(200);

        const grpOps = (await app.inject({
            method: 'PUT',
            url: '/v1/lmc/resource-hub/admin/groups',
            headers: { authorization: 'Bearer web:admin1' },
            payload: { name: '运营', memberIds: ['bob'] },
        })).json().group;
        const grpRd = (await app.inject({
            method: 'PUT',
            url: '/v1/lmc/resource-hub/admin/groups',
            headers: { authorization: 'Bearer web:admin1' },
            payload: { name: '研发', memberIds: ['alice'] },
        })).json().group;

        // 1. Followed audiences (per-account persistence, dedupe, session token denied)
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/resource-hub/following',
            headers: { authorization: 'Bearer sess:bob:s1' },
            payload: { audiences: ['运营'] },
        })).statusCode).toBe(403);

        const followBob = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/resource-hub/following',
            headers: { authorization: 'Bearer web:bob' },
            payload: { audiences: ['运营', '运营', '管理层'] },
        });
        expect(followBob.statusCode).toBe(200);
        expect(followBob.json().following).toEqual(['运营', '管理层']);

        const libBob = await app.inject({
            method: 'GET',
            url: '/v1/lmc/resource-hub/library',
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(libBob.json().following).toEqual(['运营', '管理层']);
        const libAlice = await app.inject({
            method: 'GET',
            url: '/v1/lmc/resource-hub/library',
            headers: { authorization: 'Bearer web:alice' },
        });
        expect(libAlice.json().following).toEqual([]);

        // 2. Seed resources for batch operations
        const htmlB64 = Buffer.from('<!doctype html><html><body><h1>Weekly</h1></body></html>', 'utf8').toString('base64');
        const makeHosted = async (auth: string, payload: Record<string, unknown>) => {
            const res = await app.inject({
                method: 'POST',
                url: '/v1/lmc/resource-hub/resources',
                headers: { authorization: auth },
                payload: {
                    kind: 'hosted_html',
                    project: 'General',
                    type: 'Report',
                    filename: 'r.html',
                    htmlBase64: htmlB64,
                    ...payload,
                },
            });
            expect(res.statusCode).toBe(201);
            const item = res.json().resource;
            if (item.reviewStatus === 'pending') {
                const rev = await app.inject({
                    method: 'POST',
                    url: `/v1/lmc/resource-hub/resources/${item.id}/review`,
                    headers: { authorization: 'Bearer web:hubadmin1' },
                    payload: { decision: 'approve', expectedEditRevision: item.editRevision },
                });
                expect(rev.statusCode).toBe(200);
                return rev.json().resource;
            }
            return item;
        };

        const rPrivateOps = await makeHosted('Bearer web:alice', {
            name: 'Private Ops Report',
            audiences: ['运营'],
            inheritPermissions: false,
            permissions: { read: 'private', download: 'private', readers: [], downloaders: [], readGroups: [], downloadGroups: [] },
        });
        const rSelectedReadersDl = await makeHosted('Bearer web:alice', {
            name: 'Selected Readers Download Report',
            audiences: ['运营'],
            inheritPermissions: false,
            permissions: { read: 'selected', download: 'readers', readers: [], downloaders: [], readGroups: [grpRd.id], downloadGroups: [] },
        });
        const rOpenAll = await makeHosted('Bearer web:admin1', {
            name: 'Open Report',
            audiences: ['运营'],
            inheritPermissions: false,
            permissions: { read: 'all', download: 'readers', readers: [], downloaders: [], readGroups: [], downloadGroups: [] },
        });
        const rLinkOnly = (await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/resources',
            headers: { authorization: 'Bearer web:alice' },
            payload: {
                kind: 'link',
                name: 'Ops Link',
                project: 'General',
                type: 'Link',
                url: 'https://ops.example.test',
                audiences: ['运营'],
                inheritPermissions: false,
                permissions: { read: 'private', download: 'private', readers: [], downloaders: [], readGroups: [], downloadGroups: [] },
            },
        })).json().resource;

        // 3. Batch-update ACLs: Alice can edit her own, cannot edit Admin's; Executive can archive-only but not edit metadata
        const aliceBatch = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/batch-update',
            headers: { authorization: 'Bearer web:alice' },
            payload: { ids: [rPrivateOps.id, rOpenAll.id, 'res_missing_123'], project: 'Growth' },
        });
        expect(aliceBatch.statusCode).toBe(200);
        expect(aliceBatch.json().updatedIds).toEqual([rPrivateOps.id]);
        expect(aliceBatch.json().skipped).toEqual([
            { id: rOpenAll.id, reason: 'forbidden' },
            { id: 'res_missing_123', reason: 'not_found' },
        ]);

        // Executive metadata edit on Alice's resource -> forbidden; archive-only -> allowed & preserves editRevision
        const execMeta = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/batch-update',
            headers: { authorization: 'Bearer web:exec1' },
            payload: { ids: [rPrivateOps.id], project: 'Ops' },
        });
        expect(execMeta.statusCode).toBe(200);
        expect(execMeta.json().updatedIds).toEqual([]);
        expect(execMeta.json().skipped).toEqual([{ id: rPrivateOps.id, reason: 'forbidden' }]);

        const revBeforeArchive = aliceBatch.json().resources[0].editRevision;
        const execArchive = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/batch-update',
            headers: { authorization: 'Bearer web:exec1' },
            payload: { ids: [rPrivateOps.id], archived: true },
        });
        expect(execArchive.statusCode).toBe(200);
        expect(execArchive.json().updatedIds).toEqual([rPrivateOps.id]);
        expect(execArchive.json().resources[0].editRevision).toBe(revBeforeArchive);
        // Unarchive so it participates in batch-group-access tests
        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/batch-update',
            headers: { authorization: 'Bearer web:exec1' },
            payload: { ids: [rPrivateOps.id], archived: false },
        })).statusCode).toBe(200);

        // 4. Batch-group-access: non-admin rejected
        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/batch-group-access',
            headers: { authorization: 'Bearer web:alice' },
            payload: { ids: [rPrivateOps.id], groupIds: [grpOps.id], mode: 'read' },
        })).statusCode).toBe(403);

        // Dry-run preview for mode='read' with matchAudienceTags=true
        const dryRun = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/batch-group-access',
            headers: { authorization: 'Bearer web:admin1' },
            payload: {
                ids: [rPrivateOps.id, rSelectedReadersDl.id, rOpenAll.id, rLinkOnly.id],
                groupIds: [grpOps.id, grpRd.id],
                mode: 'read',
                matchAudienceTags: true,
                dryRun: true,
            },
        });
        expect(dryRun.statusCode).toBe(200);
        expect(dryRun.json().dryRun).toBe(true);
        expect(dryRun.json().batchId).toBeUndefined();
        expect(dryRun.json().planned.map((p: { id: string }) => p.id)).toEqual([rPrivateOps.id, rLinkOnly.id]);
        expect(dryRun.json().planned[0].matchedGroupIds).toEqual([grpOps.id]);
        expect(dryRun.json().skipped).toEqual([
            { id: rSelectedReadersDl.id, name: rSelectedReadersDl.name, reason: 'download_follows_readers' },
            { id: rOpenAll.id, name: rOpenAll.name, reason: 'already_open_to_all' },
        ]);
        // Bob still cannot read after dryRun
        expect((await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${rPrivateOps.id}`,
            headers: { authorization: 'Bearer web:bob' },
        })).statusCode).toBe(404);

        // Apply mode='read_download' -> skips rLinkOnly (not_hosted) & rOpenAll (already_open_to_all), grants rPrivateOps & rSelectedReadersDl
        const applied = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/batch-group-access',
            headers: { authorization: 'Bearer web:admin1' },
            payload: {
                ids: [rPrivateOps.id, rSelectedReadersDl.id, rOpenAll.id, rLinkOnly.id],
                groupIds: [grpOps.id],
                mode: 'read_download',
                matchAudienceTags: true,
            },
        });
        expect(applied.statusCode).toBe(200);
        expect(applied.json().updatedIds).toEqual([rPrivateOps.id, rSelectedReadersDl.id]);
        expect(applied.json().batchId).toMatch(/^bga_/);
        expect(applied.json().skipped).toEqual([
            { id: rOpenAll.id, name: rOpenAll.name, reason: 'already_open_to_all' },
            { id: rLinkOnly.id, name: rLinkOnly.name, reason: 'not_hosted' },
        ]);
        const bobRead = await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${rPrivateOps.id}`,
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(bobRead.statusCode).toBe(200);
        expect(bobRead.json().resource.canDownload).toBe(true);

        // Modify rSelectedReadersDl after batch so undo detects conflict on it while restoring rPrivateOps
        const currentSelected = (await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${rSelectedReadersDl.id}`,
            headers: { authorization: 'Bearer web:admin1' },
        })).json().resource;
        expect((await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/resource-hub/resources/${rSelectedReadersDl.id}`,
            headers: { authorization: 'Bearer web:admin1' },
            payload: { expectedRevision: currentSelected.editRevision, description: 'Edited after batch' },
        })).statusCode).toBe(200);

        const undone = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/batch-group-access/undo',
            headers: { authorization: 'Bearer web:admin1' },
            payload: { batchId: applied.json().batchId },
        });
        expect(undone.statusCode).toBe(200);
        expect(undone.json().restoredIds).toEqual([rPrivateOps.id]);
        expect(undone.json().conflicts).toEqual([
            { id: rSelectedReadersDl.id, name: rSelectedReadersDl.name, reason: 'modified_since_batch' },
        ]);
        // Bob loses access again on restored rPrivateOps
        expect((await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${rPrivateOps.id}`,
            headers: { authorization: 'Bearer web:bob' },
        })).statusCode).toBe(404);
        // Single-use undo rejects replay
        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/batch-group-access/undo',
            headers: { authorization: 'Bearer web:admin1' },
            payload: { batchId: applied.json().batchId },
        })).statusCode).toBe(404);

        // Revoke last group fails closed back to private; TTL expiry after 10 min rejects undo
        const grantAgain = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/batch-group-access',
            headers: { authorization: 'Bearer web:admin1' },
            payload: { ids: [rPrivateOps.id], groupIds: [grpOps.id], mode: 'read', matchAudienceTags: false },
        });
        expect(grantAgain.statusCode).toBe(200);
        const revokeRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/batch-group-access',
            headers: { authorization: 'Bearer web:admin1' },
            payload: { ids: [rPrivateOps.id], groupIds: [grpOps.id], mode: 'revoke', matchAudienceTags: false },
        });
        expect(revokeRes.statusCode).toBe(200);
        expect(revokeRes.json().updatedIds).toEqual([rPrivateOps.id]);
        const afterRevoke = (await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${rPrivateOps.id}`,
            headers: { authorization: 'Bearer web:admin1' },
        })).json().resource;
        expect(afterRevoke.permissions.read).toBe('private');
        expect(afterRevoke.permissions.download).toBe('private');

        // Advance time beyond 10 minutes -> undo expires
        nowMs += 10 * 60 * 1000 + 1;
        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/batch-group-access/undo',
            headers: { authorization: 'Bearer web:admin1' },
            payload: { batchId: revokeRes.json().batchId },
        })).statusCode).toBe(404);

        // CR P2-1 & P3-1: archived resources still allow revoke, and revoke defaults matchAudienceTags=false
        const rArchivedOps = await makeHosted('Bearer web:admin1', {
            name: 'Archived Ops Report',
            audiences: [],
            inheritPermissions: false,
            permissions: { read: 'selected', download: 'private', readers: [], downloaders: [], readGroups: [grpOps.id], downloadGroups: [] },
        });
        expect((await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${rArchivedOps.id}/executive-action`,
            headers: { authorization: 'Bearer web:admin1' },
            payload: { action: 'archive' },
        })).statusCode).toBe(200);
        // Bob still has read on archived item before revoke
        expect((await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${rArchivedOps.id}`,
            headers: { authorization: 'Bearer web:bob' },
        })).statusCode).toBe(200);
        // Revoke without matchAudienceTags succeeds on archived untagged resource
        const revokeArchived = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/batch-group-access',
            headers: { authorization: 'Bearer web:admin1' },
            payload: { ids: [rArchivedOps.id], groupIds: [grpOps.id], mode: 'revoke' },
        });
        expect(revokeArchived.statusCode).toBe(200);
        expect(revokeArchived.json().updatedIds).toEqual([rArchivedOps.id]);
        expect((await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${rArchivedOps.id}`,
            headers: { authorization: 'Bearer web:bob' },
        })).statusCode).toBe(404);

        // CR P2-2: batch-update moving a resource out of a restrictive default policy snapshots permissions (fail-closed)
        const polOps = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/resource-hub/admin/default-policies',
            headers: { authorization: 'Bearer web:admin1' },
            payload: {
                project: 'Ops',
                permissions: { read: 'selected', download: 'private', readers: [], downloaders: [], readGroups: [grpRd.id], downloadGroups: [] },
            },
        });
        expect(polOps.statusCode).toBe(200);
        const rRestrictedOps = await makeHosted('Bearer web:admin1', {
            name: 'Inherited Ops Restricted',
            project: 'Ops',
        });
        expect((await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${rRestrictedOps.id}`,
            headers: { authorization: 'Bearer web:bob' },
        })).statusCode).toBe(404);
        const moveToGeneral = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/batch-update',
            headers: { authorization: 'Bearer web:admin1' },
            payload: { ids: [rRestrictedOps.id], project: 'General' },
        });
        expect(moveToGeneral.statusCode).toBe(200);
        expect(moveToGeneral.json().updatedIds).toEqual([rRestrictedOps.id]);
        expect(moveToGeneral.json().resources[0].inheritPermissions).toBe(false);
        expect(moveToGeneral.json().resources[0].permissions.read).toBe('selected');
        // Bob STILL cannot read after moving to General!
        expect((await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${rRestrictedOps.id}`,
            headers: { authorization: 'Bearer web:bob' },
        })).statusCode).toBe(404);

        // CR P3-7: policy deletion before undo yields policy_changed_since_batch conflict and does not widen access
        const rPolUndo = await makeHosted('Bearer web:admin1', {
            name: 'Policy Undo Guard',
            project: 'Ops',
            audiences: ['运营'],
        });
        const grantPolUndo = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/batch-group-access',
            headers: { authorization: 'Bearer web:admin1' },
            payload: { ids: [rPolUndo.id], groupIds: [grpOps.id], mode: 'read' },
        });
        expect(grantPolUndo.statusCode).toBe(200);
        expect((await app.inject({
            method: 'DELETE',
            url: `/v1/lmc/resource-hub/admin/default-policies/${polOps.json().policy.id}`,
            headers: { authorization: 'Bearer web:admin1' },
        })).statusCode).toBe(200);
        const undoAfterPolicyDelete = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/batch-group-access/undo',
            headers: { authorization: 'Bearer web:admin1' },
            payload: { batchId: grantPolUndo.json().batchId },
        });
        expect(undoAfterPolicyDelete.statusCode).toBe(200);
        expect(undoAfterPolicyDelete.json().restoredIds).toEqual([]);
        expect(undoAfterPolicyDelete.json().conflicts).toEqual([
            { id: rPolUndo.id, name: rPolUndo.name, reason: 'policy_changed_since_batch' },
        ]);
        await app.close();
    });

    it('grants full Resource Hub management to members with resourceHubAdmin without system admin role', async () => {
        const app = buildApp();
        const htmlB64 = Buffer.from('<!doctype html><html><body><h1>Private</h1></body></html>', 'utf8').toString('base64');
        const created = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/resources',
            headers: { authorization: 'Bearer web:alice' },
            payload: {
                kind: 'hosted_html',
                name: 'Alice Private Doc',
                project: 'General',
                type: 'Report',
                filename: 'doc.html',
                htmlBase64: htmlB64,
                inheritPermissions: false,
                permissions: { read: 'private', download: 'private', readers: [], downloaders: [], readGroups: [], downloadGroups: [] },
            },
        });
        expect(created.statusCode).toBe(201);
        const rid = created.json().resource.id;

        // hubadmin1 (role=member, resourceHubAdmin=true) sees canManage=true & admin groups/policies and can see/edit Alice's private doc
        const lib = await app.inject({
            method: 'GET',
            url: '/v1/lmc/resource-hub/library',
            headers: { authorization: 'Bearer web:hubadmin1' },
        });
        expect(lib.statusCode).toBe(200);
        expect(lib.json().canManage).toBe(true);
        expect(lib.json().resources.some((r: { id: string }) => r.id === rid)).toBe(true);

        // hubadmin1 can manage taxonomy, groups, default policies, and batch-group-access
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/resource-hub/admin/taxonomy',
            headers: { authorization: 'Bearer web:hubadmin1' },
            payload: { projects: ['General', 'Design'], types: ['Report', 'Deck'] },
        })).statusCode).toBe(200);

        const grpRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/resource-hub/admin/groups',
            headers: { authorization: 'Bearer web:hubadmin1' },
            payload: { name: '设计组', memberIds: ['bob'] },
        });
        expect(grpRes.statusCode).toBe(200);
        const groupId = grpRes.json().group.id;

        const batchRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/batch-group-access',
            headers: { authorization: 'Bearer web:hubadmin1' },
            payload: { ids: [rid], groupIds: [groupId], mode: 'read', matchAudienceTags: false },
        });
        expect(batchRes.statusCode).toBe(200);
        expect(batchRes.json().updatedIds).toEqual([rid]);

        // Bob still cannot perform any Resource Hub admin operations
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/resource-hub/admin/taxonomy',
            headers: { authorization: 'Bearer web:bob' },
            payload: { projects: ['General'], types: ['Report'] },
        })).statusCode).toBe(403);
        const bobLib = await app.inject({
            method: 'GET',
            url: '/v1/lmc/resource-hub/library',
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(bobLib.json().canManage).toBe(false);
        await app.close();
    });

    it('supports session-scoped agent taxonomy, create_link, create_hosted_html, and update_resource while blocking quick-ask and group bots', async () => {
        const app = buildApp();
        const aliceSession = 'alice-sess1';

        // 1. Taxonomy readable by session token
        const taxRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/resource-hub/taxonomy',
            headers: { authorization: `Bearer sess:alice:${aliceSession}` },
        });
        expect(taxRes.statusCode).toBe(200);
        expect(taxRes.json().projects).toContain('General');
        expect(taxRes.json().types).toContain('Report');

        // 2. Session agent creates a link + duplicate URL rejected with 409
        const linkRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/agent/create',
            headers: { authorization: `Bearer sess:alice:${aliceSession}` },
            payload: {
                sessionId: aliceSession,
                kind: 'link',
                name: 'Analytics Portal',
                project: 'General',
                type: 'Report',
                url: 'https://portal.example.test/dash',
                description: 'Team dashboard link',
            },
        });
        expect(linkRes.statusCode).toBe(201);
        expect(linkRes.json().resource.url).toBe('https://portal.example.test/dash');

        const dupLink = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/agent/create',
            headers: { authorization: `Bearer sess:alice:${aliceSession}` },
            payload: {
                sessionId: aliceSession,
                kind: 'link',
                name: 'Duplicate Portal',
                project: 'General',
                type: 'Report',
                url: 'https://portal.example.test/dash',
            },
        });
        expect(dupLink.statusCode).toBe(409);
        expect(dupLink.json().error).toBe('duplicate_resource');

        // 3. Session agent creates hosted HTML + updates metadata & replaces HTML in-place preserving ID & URL
        const html1 = Buffer.from('<!doctype html><html><body><h1>V1</h1></body></html>', 'utf8').toString('base64');
        const html2 = Buffer.from('<!doctype html><html><body><h1>V2 Updated</h1></body></html>', 'utf8').toString('base64');
        const htmlCreate = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/agent/create',
            headers: { authorization: `Bearer sess:alice:${aliceSession}` },
            payload: {
                sessionId: aliceSession,
                kind: 'hosted_html',
                name: 'Weekly Diagnostics',
                project: 'General',
                type: 'Report',
                filename: 'weekly.html',
                htmlBase64: html1,
                conclusion: 'V1 summary',
            },
        });
        expect(htmlCreate.statusCode).toBe(201);
        const createdHtml = htmlCreate.json().resource;
        expect(createdHtml.hosted).toBe(true);
        expect(htmlCreate.json().publication.resourceId).toBe(createdHtml.id);

        // S2 regression: empty update with no mutable fields returns 400 and never advances publication revision
        const emptyUpdate = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/agent/update',
            headers: { authorization: `Bearer sess:alice:${aliceSession}` },
            payload: {
                sessionId: aliceSession,
                resourceId: createdHtml.id,
                expectedRevision: 'rev-stale',
            },
        });
        expect(emptyUpdate.statusCode).toBe(400);
        expect(emptyUpdate.json().error).toBe('empty_update');

        // Stale revision rejected with 409
        const staleUpdate = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/agent/update',
            headers: { authorization: `Bearer sess:alice:${aliceSession}` },
            payload: {
                sessionId: aliceSession,
                resourceId: createdHtml.id,
                expectedRevision: 'rev-stale',
                name: 'Should Fail',
            },
        });
        expect(staleUpdate.statusCode).toBe(409);

        // Valid revision updates title & HTML in-place preserving ID & URL
        const okUpdate = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/agent/update',
            headers: { authorization: `Bearer sess:alice:${aliceSession}` },
            payload: {
                sessionId: aliceSession,
                resourceId: createdHtml.id,
                expectedRevision: createdHtml.editRevision,
                name: 'Weekly Diagnostics V2',
                filename: 'weekly.html',
                htmlBase64: html2,
            },
        });
        expect(okUpdate.statusCode).toBe(200);
        expect(okUpdate.json().resource.id).toBe(createdHtml.id);
        expect(okUpdate.json().resource.url).toBe(createdHtml.url);
        expect(okUpdate.json().resource.name).toBe('Weekly Diagnostics V2');

        // 4. Bob cannot update Alice's resource (hidden while pending -> 404, read-only after approval -> 403); Quick Ask and Group Bot cannot create or update
        expect((await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${createdHtml.id}/review`,
            headers: { authorization: 'Bearer web:hubadmin1' },
            payload: { decision: 'approve', expectedEditRevision: okUpdate.json().resource.editRevision },
        })).statusCode).toBe(200);
        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/agent/update',
            headers: { authorization: 'Bearer sess:bob:bob-sess1' },
            payload: {
                sessionId: 'bob-sess1',
                resourceId: createdHtml.id,
                expectedRevision: okUpdate.json().resource.editRevision,
                name: 'Hijack',
            },
        })).statusCode).toBe(403);

        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/agent/create',
            headers: { authorization: `Bearer sess:alice:${aliceSession}:quick_ask` },
            payload: {
                sessionId: aliceSession,
                kind: 'link',
                name: 'QA Blocked',
                project: 'General',
                type: 'Report',
                url: 'https://qa.example.test',
            },
        })).statusCode).toBe(403);

        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/agent/create',
            headers: { authorization: `Bearer sess:alice:${aliceSession}:group` },
            payload: {
                sessionId: aliceSession,
                kind: 'link',
                name: 'Group Blocked',
                project: 'General',
                type: 'Report',
                url: 'https://group.example.test',
            },
        })).statusCode).toBe(403);
        await app.close();
    });

    it('records capped revision history with ACL enforcement and supports server-persisted topic subscriptions', async () => {
        topicAlerts.length = 0;
        const app = buildApp();
        await app.ready();

        // 1. Create a public report and make substantive updates vs ACL-only updates
        const createdRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/resources',
            headers: { authorization: 'Bearer web:alice' },
            payload: {
                kind: 'link',
                name: 'Q4 Retention Analysis v1',
                project: 'General',
                type: 'Report',
                conclusion: 'Initial v1 conclusion',
                description: 'First draft',
                url: 'https://reports.example.test/q4-v1',
            },
        });
        expect(createdRes.statusCode).toBe(201);
        let resObj = createdRes.json().resource;
        expect(resObj.revisionCount).toBe(0);
        expect((await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${resObj.id}/review`,
            headers: { authorization: 'Bearer web:hubadmin1' },
            payload: { decision: 'approve', expectedEditRevision: resObj.editRevision },
        })).statusCode).toBe(200);

        // Pure ACL change should NOT create a content revision
        const aclOnly = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/resource-hub/resources/${resObj.id}`,
            headers: { authorization: 'Bearer web:alice' },
            payload: {
                expectedRevision: resObj.editRevision,
                inheritPermissions: false,
                permissions: { read: 'all', download: 'readers', readers: [], downloaders: [], readGroups: [], downloadGroups: [] },
            },
        });
        expect(aclOnly.statusCode).toBe(200);
        resObj = aclOnly.json().resource;
        expect(resObj.revisionCount).toBe(0);

        // 22 substantive updates while public -> capped at 20 historical revisions
        for (let i = 2; i <= 23; i += 1) {
            nowMs += 60_000;
            const upd = await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/resource-hub/resources/${resObj.id}`,
                headers: { authorization: 'Bearer web:alice' },
                payload: {
                    expectedRevision: resObj.editRevision,
                    name: `Q4 Retention Analysis v${i}`,
                    conclusion: `Updated v${i} conclusion`,
                },
            });
            expect(upd.statusCode).toBe(200);
            resObj = upd.json().resource;
        }
        expect(resObj.revisionCount).toBe(20);

        // Bob (allowed reader) can read public revision history; Private resource blocks Bob with 404
        const bobHist = await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${resObj.id}/revisions`,
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(bobHist.statusCode).toBe(200);
        const histBody = bobHist.json();
        expect(histBody.current.name).toBe('Q4 Retention Analysis v23');
        expect(histBody.revisions).toHaveLength(20);
        expect(histBody.revisions[0].name).toBe('Q4 Retention Analysis v22');
        expect(histBody.revisions[19].name).toBe('Q4 Retention Analysis v3');

        // P2-3 regression: private-era edits scrubbed before opening to `all` MUST NOT leak via /revisions
        const privToPub = (await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/resources',
            headers: { authorization: 'Bearer web:alice' },
            payload: {
                kind: 'link',
                name: 'Sensitive Draft',
                project: 'General',
                type: 'Report',
                conclusion: 'TOP SECRET SALARY DATA',
                url: 'https://internal.example.test/secret-draft',
                inheritPermissions: false,
                permissions: { read: 'private', download: 'private', readers: [], downloaders: [], readGroups: [], downloadGroups: [] },
            },
        })).json().resource;
        const scrubbed = (await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/resource-hub/resources/${privToPub.id}`,
            headers: { authorization: 'Bearer web:alice' },
            payload: {
                expectedRevision: privToPub.editRevision,
                name: 'Sanitized Public Summary',
                conclusion: 'Public-safe conclusion',
                url: 'https://reports.example.test/public-summary',
                inheritPermissions: false,
                permissions: { read: 'all', download: 'readers', readers: [], downloaders: [], readGroups: [], downloadGroups: [] },
            },
        })).json().resource;
        // Creator Alice still sees the restricted snapshot, Bob sees 0 restricted snapshots and revisionCount=0
        const alicePrivHist = (await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${scrubbed.id}/revisions`,
            headers: { authorization: 'Bearer web:alice' },
        })).json();
        expect(alicePrivHist.revisions).toHaveLength(1);
        expect(alicePrivHist.revisions[0].restricted).toBe(true);

        // Owner explicitly widening private -> public on Web is immediately approved, while private-era snapshot stays hidden from Bob
        expect(scrubbed.reviewStatus).toBe('approved');

        const bobPubHist = (await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${scrubbed.id}/revisions`,
            headers: { authorization: 'Bearer web:bob' },
        })).json();
        expect(bobPubHist.revisions).toHaveLength(0);
        const bobLibCheck = (await app.inject({
            method: 'GET',
            url: '/v1/lmc/resource-hub/library',
            headers: { authorization: 'Bearer web:bob' },
        })).json();
        expect(bobLibCheck.resources.find((r: { id: string }) => r.id === scrubbed.id)?.revisionCount).toBe(0);

        // P3-1: batch metadata change creates a public revision visible to Bob
        await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/batch-update',
            headers: { authorization: 'Bearer web:alice' },
            payload: { ids: [scrubbed.id], type: 'Dashboard' },
        });
        const bobAfterBatch = (await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${scrubbed.id}/revisions`,
            headers: { authorization: 'Bearer web:bob' },
        })).json();
        expect(bobAfterBatch.revisions).toHaveLength(1);
        expect(bobAfterBatch.revisions[0].type).toBe('Report');
        expect(bobAfterBatch.revisions[0].conclusion).toBe('Public-safe conclusion');

        const privateRes = (await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/resources',
            headers: { authorization: 'Bearer web:alice' },
            payload: {
                kind: 'link',
                name: 'Secret Draft',
                project: 'General',
                type: 'Report',
                url: 'https://reports.example.test/secret',
                inheritPermissions: false,
                permissions: { read: 'private', download: 'private', readers: [], downloaders: [], readGroups: [], downloadGroups: [] },
            },
        })).json().resource;
        expect((await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${privateRes.id}/revisions`,
            headers: { authorization: 'Bearer web:bob' },
        })).statusCode).toBe(404);

        // 2. Topic subscription persistence, visibility filtering, ACL-safe alerts, and delete cleanup
        const topic = (await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/topics',
            headers: { authorization: 'Bearer web:alice' },
            payload: { name: 'Retention Series', note: 'Weekly tracking', items: [{ resourceId: resObj.id, day: '2026-12-20' }] },
        })).json().topic;

        // Bob subscribes to the visible topic
        const subOn = await app.inject({
            method: 'PUT',
            url: `/v1/lmc/resource-hub/topics/${topic.id}/subscription`,
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(subOn.statusCode).toBe(200);
        expect(subOn.json().subscribedTopics).toEqual([topic.id]);

        const bobLib = (await app.inject({
            method: 'GET',
            url: '/v1/lmc/resource-hub/library',
            headers: { authorization: 'Bearer web:bob' },
        })).json();
        expect(bobLib.subscribedTopics).toEqual([topic.id]);
        expect(bobLib.topics.find((t: { id: string }) => t.id === topic.id)?.subscribed).toBe(true);

        // Adding a PRIVATE resource to the topic MUST NOT alert Bob
        const addPriv = await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/topics/${topic.id}/items`,
            headers: { authorization: 'Bearer web:alice' },
            payload: { resourceId: privateRes.id, day: '2026-12-21' },
        });
        expect(addPriv.statusCode).toBe(200);
        expect(topicAlerts).toHaveLength(0);

        // Adding a PUBLIC resource via AI: silent while awaiting owner self-approval, then alerts Bob once owner confirms!
        const pubRes = (await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/agent/create',
            headers: { authorization: 'Bearer sess:alice:alice-t1' },
            payload: {
                sessionId: 'alice-t1',
                kind: 'link',
                name: 'Public Follow-up',
                project: 'General',
                type: 'Report',
                url: 'https://reports.example.test/pub',
                topicId: topic.id,
            },
        })).json().resource;
        expect(pubRes.topicIds).toContain(topic.id);
        expect(pubRes.reviewStatus).toBe('pending');
        expect(topicAlerts).toHaveLength(0);
        expect((await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${pubRes.id}/review`,
            headers: { authorization: 'Bearer web:alice' },
            payload: { decision: 'approve', expectedEditRevision: pubRes.editRevision },
        })).statusCode).toBe(200);
        expect(topicAlerts).toHaveLength(1);
        expect(topicAlerts[0]).toMatchObject({
            topicId: topic.id,
            resourceId: pubRes.id,
            subscriberAccountIds: ['bob'],
        });

        // Unsubscribe removes from subscribedTopics
        const subOff = await app.inject({
            method: 'DELETE',
            url: `/v1/lmc/resource-hub/topics/${topic.id}/subscription`,
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(subOff.statusCode).toBe(200);
        expect(subOff.json().subscribedTopics).toEqual([]);

        // Re-subscribe then delete topic -> cleans up subscription list
        await app.inject({
            method: 'PUT',
            url: `/v1/lmc/resource-hub/topics/${topic.id}/subscription`,
            headers: { authorization: 'Bearer web:bob' },
        });
        expect((await app.inject({
            method: 'DELETE',
            url: `/v1/lmc/resource-hub/topics/${topic.id}`,
            headers: { authorization: 'Bearer web:alice' },
        })).statusCode).toBe(200);
        const bobLibAfter = (await app.inject({
            method: 'GET',
            url: '/v1/lmc/resource-hub/library',
            headers: { authorization: 'Bearer web:bob' },
        })).json();
        expect(bobLibAfter.subscribedTopics).toEqual([]);

        await app.close();
    });

    it('enforces owner self-approval for AI submissions without flooding admins, and supports multi-version HTML retention, preview, download, and restore', async () => {
        const app = buildApp();
        await app.ready();

        // 1. Regular member manual Web submission is directly approved (owner already confirmed in Web UI)
        const webDirect = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/resources',
            headers: { authorization: 'Bearer web:alice' },
            payload: {
                kind: 'link',
                name: 'Alice Direct Web Release',
                project: 'General',
                type: 'Report',
                url: 'https://reports.example.test/alice-direct',
            },
        });
        expect(webDirect.statusCode).toBe(201);
        expect(webDirect.json().resource.reviewStatus).toBe('approved');
        expect(webDirect.json().resource.versionNumber).toBe(1);
        expect(webDirect.json().resource.versionLabel).toBe('V1');
        expect(pendingReviewEvents).toHaveLength(0);

        // 2. Autonomous AI private submission stays approved (no self-review nag)
        const aiPriv = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/agent/create',
            headers: { authorization: 'Bearer sess:alice:alice-s1' },
            payload: {
                sessionId: 'alice-s1',
                kind: 'link',
                name: 'Alice AI Private Note',
                project: 'General',
                type: 'Report',
                url: 'https://reports.example.test/ai-priv',
                readScope: 'private',
                downloadScope: 'private',
            },
        });
        expect(aiPriv.statusCode).toBe(201);
        expect(aiPriv.json().resource.reviewStatus).toBe('approved');
        expect(pendingReviewEvents).toHaveLength(0);

        // 3. Autonomous AI non-private submission enters owner self-approval (`pending`):
        //    hidden from Bob & Exec, notifies ONLY owner (Alice), NOT Resource Hub Admin!
        const htmlV1 = Buffer.from('<!doctype html><html><body><h1>Report Version 1</h1></body></html>', 'utf8').toString('base64');
        const aiCreate = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/agent/create',
            headers: { authorization: 'Bearer sess:alice:alice-s1' },
            payload: {
                sessionId: 'alice-s1',
                kind: 'hosted_html',
                name: 'Alice Growth Analysis',
                project: 'General',
                type: 'Report',
                conclusion: 'Q1 conversion up 3.2%',
                filename: 'growth.html',
                htmlBase64: htmlV1,
                versionLabel: 'V1',
                changeNote: '初版诊断',
                submittedToExecutive: true,
            },
        });
        expect(aiCreate.statusCode).toBe(201);
        const resV1 = aiCreate.json().resource;
        expect(resV1.reviewStatus).toBe('pending');
        expect(resV1.versionNumber).toBe(1);
        expect(resV1.versionLabel).toBe('V1');
        expect(resV1.changeNote).toBe('初版诊断');
        expect(pendingReviewEvents).toHaveLength(1);
        expect(pendingReviewEvents[0].reviewerAccountIds).toEqual(['alice']);
        expect(pendingReviewEvents[0].versionLabel).toBe('V1');

        const bobLib1 = (await app.inject({ method: 'GET', url: '/v1/lmc/resource-hub/library', headers: { authorization: 'Bearer web:bob' } })).json();
        expect(bobLib1.resources.some((r: { id: string }) => r.id === resV1.id)).toBe(false);
        const execDeck1 = (await app.inject({ method: 'GET', url: '/v1/lmc/resource-hub/executive-overview', headers: { authorization: 'Bearer web:exec1' } })).json();
        expect(execDeck1.pendingReview.some((r: { id: string }) => r.id === resV1.id)).toBe(false);
        // Hub Admin is NOT spammed with Alice's pendingApprovalCount; Alice sees her own pending count = 1
        const hubAdminLib = (await app.inject({ method: 'GET', url: '/v1/lmc/resource-hub/library', headers: { authorization: 'Bearer web:hubadmin1' } })).json();
        expect(hubAdminLib.pendingApprovalCount).toBe(0);
        const aliceLib = (await app.inject({ method: 'GET', url: '/v1/lmc/resource-hub/library', headers: { authorization: 'Bearer web:alice' } })).json();
        expect(aliceLib.pendingApprovalCount).toBe(1);

        // Colleague (Bob) cannot approve; missing expectedEditRevision returns 400
        expect((await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${resV1.id}/review`,
            headers: { authorization: 'Bearer web:bob' },
            payload: { decision: 'approve', expectedEditRevision: resV1.editRevision },
        })).statusCode).toBe(403);
        expect((await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${resV1.id}/review`,
            headers: { authorization: 'Bearer web:alice' },
            payload: { decision: 'approve' },
        })).statusCode).toBe(400);

        // 4. Owner (Alice) chooses "保持仅本人" (reject) -> becomes private; then owner publishes via submit-review -> self-approved directly
        const keepPriv = await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${resV1.id}/review`,
            headers: { authorization: 'Bearer web:alice' },
            payload: { decision: 'reject', note: '先自己留存', expectedEditRevision: resV1.editRevision },
        });
        expect(keepPriv.statusCode).toBe(200);
        expect(keepPriv.json().alreadyDecided).toBe(false);
        expect(keepPriv.json().resource.reviewStatus).toBe('rejected');
        expect(keepPriv.json().resource.permissions.read).toBe('private');

        const selfPub = await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${resV1.id}/submit-review`,
            headers: { authorization: 'Bearer web:alice' },
            payload: { expectedEditRevision: keepPriv.json().resource.editRevision },
        });
        expect(selfPub.statusCode).toBe(200);
        expect(selfPub.json().enteredPending).toBe(false);
        expect(selfPub.json().resource.reviewStatus).toBe('approved');
        expect(selfPub.json().resource.permissions.read).toBe('all');

        // Bob & Exec now see V1
        const bobLib2 = (await app.inject({ method: 'GET', url: '/v1/lmc/resource-hub/library', headers: { authorization: 'Bearer web:bob' } })).json();
        expect(bobLib2.resources.some((r: { id: string }) => r.id === resV1.id)).toBe(true);

        // 5. Autonomous AI pushes V2 via agent/update on an ALREADY-CONFIRMED public resource ->
        // bumps versionNumber=2, retains V1 HTML asset, and STAYS approved (no redundant owner re-confirmation!)
        nowMs += 5_000;
        const htmlV2 = Buffer.from('<!doctype html><html><body><h1>Report Version 2</h1></body></html>', 'utf8').toString('base64');
        const aiUpdate = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/agent/update',
            headers: { authorization: 'Bearer sess:alice:alice-s1' },
            payload: {
                sessionId: 'alice-s1',
                resourceId: resV1.id,
                expectedRevision: selfPub.json().resource.editRevision,
                filename: 'growth.html',
                htmlBase64: htmlV2,
                versionLabel: 'V2',
                changeNote: '补充留存漏斗图',
            },
        });
        expect(aiUpdate.statusCode).toBe(200);
        const resV2 = aiUpdate.json().resource;
        expect(resV2.reviewStatus).toBe('approved');
        expect(resV2.versionNumber).toBe(2);
        expect(resV2.versionLabel).toBe('V2');
        expect(resV2.changeNote).toBe('补充留存漏斗图');
        expect(pendingReviewEvents).toHaveLength(1);

        // Bob continues to read V2 immediately without interruption
        const bobV2Preview = await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${resV1.id}/preview`,
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(bobV2Preview.statusCode).toBe(200);
        expect(bobV2Preview.body).toContain('Report Version 2');

        // Review endpoint remains idempotent on already-approved revisions
        const dupApproveV2 = await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${resV1.id}/review`,
            headers: { authorization: 'Bearer web:hubadmin1' },
            payload: { decision: 'approve', expectedEditRevision: resV2.editRevision },
        });
        expect(dupApproveV2.statusCode).toBe(200);
        expect(dupApproveV2.json().alreadyDecided).toBe(true);

        // 6. Multi-version inspection: GET /revisions lists V2 (current) + V1 (history with hasAsset=true & NO raw assetFile)
        const revRes = await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${resV1.id}/revisions`,
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(revRes.statusCode).toBe(200);
        const revBody = revRes.json();
        expect(revBody.current.versionNumber).toBe(2);
        expect(revBody.current.versionLabel).toBe('V2');
        expect(revBody.current.hasAsset).toBe(true);
        expect(revBody.current.assetFile).toBeUndefined();
        expect(revBody.revisions).toHaveLength(1);
        const v1Rev = revBody.revisions[0];
        expect(v1Rev.versionNumber).toBe(1);
        expect(v1Rev.versionLabel).toBe('V1');
        expect(v1Rev.hasAsset).toBe(true);
        expect(v1Rev.assetFile).toBeUndefined();
        expect(v1Rev.previewPath).toContain(`/revisions/${encodeURIComponent(v1Rev.revision)}/preview`);
        expect(v1Rev.downloadPath).toContain(`/revisions/${encodeURIComponent(v1Rev.revision)}/download`);

        // Historical V1 HTML preview & download work with strict CSP and byte-identical body
        const v1Preview = await app.inject({
            method: 'GET',
            url: v1Rev.previewPath,
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(v1Preview.statusCode).toBe(200);
        expect(v1Preview.headers['content-security-policy']).toBe(NATIVE_HTML_PREVIEW_CSP);
        expect(v1Preview.body).toContain('Report Version 1');

        const v1Download = await app.inject({
            method: 'GET',
            url: v1Rev.downloadPath,
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(v1Download.statusCode).toBe(200);
        expect(v1Download.body).toBe('<!doctype html><html><body><h1>Report Version 1</h1></body></html>');

        // 7. Non-destructive restore of V1: Bob gets 403; Alice creates V3 restoring V1 content while V2 stays in history
        expect((await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${resV1.id}/revisions/${encodeURIComponent(v1Rev.revision)}/restore`,
            headers: { authorization: 'Bearer web:bob' },
        })).statusCode).toBe(403);

        nowMs += 5_000;
        const restoreRes = await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${resV1.id}/revisions/${encodeURIComponent(v1Rev.revision)}/restore`,
            headers: { authorization: 'Bearer web:alice' },
        });
        expect(restoreRes.statusCode).toBe(200);
        const resV3 = restoreRes.json().resource;
        expect(resV3.versionNumber).toBe(3);
        expect(resV3.versionLabel).toBe('V3');
        expect(resV3.changeNote).toBe('恢复自 V1');

        const curPreview = await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${resV1.id}/preview`,
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(curPreview.statusCode).toBe(200);
        expect(curPreview.body).toContain('Report Version 1');

        // V2 is still preserved and previewable in revision history
        const revAfterRestore = (await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${resV1.id}/revisions`,
            headers: { authorization: 'Bearer web:bob' },
        })).json();
        expect(revAfterRestore.current.versionNumber).toBe(3);
        expect(revAfterRestore.revisions.map((r: { versionLabel: string }) => r.versionLabel)).toEqual(['V2', 'V1']);
        const v2Preview = await app.inject({
            method: 'GET',
            url: revAfterRestore.revisions[0].previewPath,
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(v2Preview.statusCode).toBe(200);
        expect(v2Preview.body).toContain('Report Version 2');

        // 8. Deleting the resource cleans up ALL version HTML assets from disk
        const assetsDir = resolveNativeHtmlAssetsDir();
        expect(fs.readdirSync(assetsDir).length).toBeGreaterThanOrEqual(2);
        const delRes = await app.inject({
            method: 'DELETE',
            url: `/v1/lmc/resource-hub/resources/${resV1.id}`,
            headers: { authorization: 'Bearer web:alice' },
        });
        expect(delRes.statusCode).toBe(200);
        expect(fs.readdirSync(assetsDir)).toEqual([]);

        await app.close();
    });

    it('enforces CR security & consistency invariants (versionLabel ACL/lock, autoSync gate, submit-review revision/ACL, restricted restore, batch asset eviction/supersede, historical ai-context, agent/auto-sync version metadata)', async () => {
        const app = buildApp();
        await app.ready();

        const htmlV1 = Buffer.from('<!doctype html><html><body><h1>Alpha V1 Content</h1></body></html>', 'utf8').toString('base64');
        const htmlV2 = Buffer.from('<!doctype html><html><body><h1>Secret Pending V2 Content</h1></body></html>', 'utf8').toString('base64');
        const htmlV3 = Buffer.from('<!doctype html><html><body><h1>Approved V3 Content</h1></body></html>', 'utf8').toString('base64');

        // P1-2: agent/create with autoSyncEnabled: true MUST force autoSyncEnabled: false
        const aiCreate = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/agent/create',
            headers: { authorization: 'Bearer sess:alice:alice-s9' },
            payload: {
                sessionId: 'alice-s9',
                kind: 'hosted_html',
                name: 'Security Gate Report',
                project: 'General',
                type: 'Report',
                filename: 'gate.html',
                htmlBase64: htmlV1,
                autoSyncEnabled: true,
                versionLabel: 'V1',
                changeNote: 'initial',
            },
        });
        expect(aiCreate.statusCode).toBe(201);
        expect(aiCreate.json().publication.autoSyncEnabled).toBe(false);
        const resId = aiCreate.json().resource.id;
        const v1Rev = aiCreate.json().resource.editRevision;

        // P1-3: submit-review rejects empty body (400), stale rev (409), and pending state (409 use_review_endpoint)
        expect((await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${resId}/submit-review`,
            headers: { authorization: 'Bearer web:alice' },
            payload: {},
        })).statusCode).toBe(400);
        const pendingSubmit = await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${resId}/submit-review`,
            headers: { authorization: 'Bearer web:alice' },
            payload: { expectedEditRevision: v1Rev },
        });
        expect(pendingSubmit.statusCode).toBe(409);
        expect(pendingSubmit.json().error).toBe('use_review_endpoint');

        // Owner approves V1
        const approveV1 = await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${resId}/review`,
            headers: { authorization: 'Bearer web:alice' },
            payload: { decision: 'approve', expectedEditRevision: v1Rev },
        });
        expect(approveV1.statusCode).toBe(200);
        const revAfterV1Approve = approveV1.json().resource.editRevision;

        // P1-1: Bob (read-only) cannot PATCH versionLabel/changeNote (403); Alice without expectedRevision gets 409
        expect((await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/resource-hub/resources/${resId}`,
            headers: { authorization: 'Bearer web:bob' },
            payload: { versionLabel: 'V99', changeNote: 'hijack' },
        })).statusCode).toBe(403);
        expect((await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/resource-hub/resources/${resId}`,
            headers: { authorization: 'Bearer web:alice' },
            payload: { versionLabel: 'V1.1' },
        })).statusCode).toBe(409);
        const aliceRelabel = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/resource-hub/resources/${resId}`,
            headers: { authorization: 'Bearer web:alice' },
            payload: { expectedRevision: revAfterV1Approve, versionLabel: 'V1.1', changeNote: 'renamed' },
        });
        expect(aliceRelabel.statusCode).toBe(200);
        expect(aliceRelabel.json().resource.versionLabel).toBe('V1.1');
        expect(aliceRelabel.json().resource.editRevision).not.toBe(revAfterV1Approve);

        // P2-7: agent/update with ONLY versionLabel/changeNote succeeds on already-approved resource and stays approved
        nowMs += 1_000;
        const metaOnlyUpdate = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/agent/update',
            headers: { authorization: 'Bearer sess:alice:alice-s9' },
            payload: {
                sessionId: 'alice-s9',
                resourceId: resId,
                expectedRevision: aliceRelabel.json().resource.editRevision,
                versionLabel: 'V1.2',
                changeNote: 'metadata note only',
            },
        });
        expect(metaOnlyUpdate.statusCode).toBe(200);
        expect(metaOnlyUpdate.json().resource.versionLabel).toBe('V1.2');
        expect(metaOnlyUpdate.json().resource.changeNote).toBe('metadata note only');
        expect(metaOnlyUpdate.json().resource.reviewStatus).toBe('approved');
        const v12Rev = metaOnlyUpdate.json().resource.editRevision;

        // P1-4: Alice saves a private restricted V2 draft, then replaces with public V3 on Web -> V2 becomes restricted history!
        nowMs += 1_000;
        const pushRestrictedV2 = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/resource-hub/resources/${resId}`,
            headers: { authorization: 'Bearer web:alice' },
            payload: {
                expectedRevision: v12Rev,
                filename: 'gate.html',
                htmlBase64: htmlV2,
                versionLabel: 'V2-draft',
                changeNote: 'private restricted draft',
                inheritPermissions: false,
                permissions: { read: 'private', download: 'private', readers: [], downloaders: [], readGroups: [], downloadGroups: [] },
            },
        });
        expect(pushRestrictedV2.statusCode).toBe(200);
        const pendingV2Rev = pushRestrictedV2.json().resource.editRevision;

        nowMs += 1_000;
        const webV3 = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/resource-hub/resources/${resId}`,
            headers: { authorization: 'Bearer web:alice' },
            payload: {
                expectedRevision: pendingV2Rev,
                filename: 'gate.html',
                htmlBase64: htmlV3,
                versionLabel: 'V3-clean',
                inheritPermissions: true,
            },
        });
        expect(webV3.statusCode).toBe(200);
        expect(webV3.json().resource.reviewStatus).toBe('approved');
        const v3Rev = webV3.json().resource.editRevision;

        // Bob cannot read restricted pendingV2Rev preview OR ai-context, BUT CAN read approved V1 ai-context!
        expect((await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${resId}/revisions/${encodeURIComponent(pendingV2Rev)}/preview`,
            headers: { authorization: 'Bearer web:bob' },
        })).statusCode).toBe(404);
        expect((await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${resId}/ai-context?revision=${encodeURIComponent(pendingV2Rev)}`,
            headers: { authorization: 'Bearer web:bob' },
        })).statusCode).toBe(404);

        // P2-5: Historical ai-context returns V1 (relabeled V1.2)'s exact body, not V3's
        const bobV1Ctx = await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${resId}/ai-context?revision=${encodeURIComponent(v12Rev)}`,
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(bobV1Ctx.statusCode).toBe(200);
        expect(bobV1Ctx.json().versionLabel).toBe('V1.2');
        expect(bobV1Ctx.json().textExcerpt).toContain('Alpha V1 Content');
        expect(bobV1Ctx.json().textExcerpt).not.toContain('Approved V3 Content');

        // P1-4: Stale expectedRevision on restore -> 409; restoring restricted pendingV2Rev enters 'pending' so Bob gets 404 until owner approves!
        expect((await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${resId}/revisions/${encodeURIComponent(pendingV2Rev)}/restore`,
            headers: { authorization: 'Bearer web:alice' },
            payload: { expectedRevision: v1Rev },
        })).statusCode).toBe(409);

        const pendingEventsBeforeRestore = pendingReviewEvents.length;
        nowMs += 1_000;
        const restoreRestricted = await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${resId}/revisions/${encodeURIComponent(pendingV2Rev)}/restore`,
            headers: { authorization: 'Bearer web:alice' },
            payload: { expectedRevision: v3Rev },
        });
        expect(restoreRestricted.statusCode).toBe(200);
        expect(restoreRestricted.json().resource.reviewStatus).toBe('pending');
        expect(pendingReviewEvents.length).toBe(pendingEventsBeforeRestore + 1);
        expect((await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${resId}/preview`,
            headers: { authorization: 'Bearer web:bob' },
        })).statusCode).toBe(404);

        // P2-3: batch-update on a pending resource bumps versionNumber & supersedes pending review notification
        const pendingBeforeBatch = pendingReviewEvents.length;
        nowMs += 1_000;
        const batchPending = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/batch-update',
            headers: { authorization: 'Bearer web:alice' },
            payload: { ids: [resId], audiences: ['研发'] },
        });
        expect(batchPending.statusCode).toBe(200);
        expect(batchPending.json().resources[0].versionNumber).toBe(restoreRestricted.json().resource.versionNumber + 1);
        expect(pendingReviewEvents.length).toBe(pendingBeforeBatch + 1);
        expect(pendingReviewEvents[pendingReviewEvents.length - 1].superseded).toBe(true);

        // P1-2 + P2-7: User-enabled autoSync publication triggers requireOwnerReview on non-private auto-sync-report & forwards versionLabel/changeNote
        const manualAutoSync = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/publish',
            headers: { authorization: 'Bearer web:alice' },
            payload: {
                sessionId: 'alice-s10',
                messageId: 'msg-as10',
                kind: 'hosted_html',
                name: 'AutoSync Guarded',
                project: 'General',
                type: 'Report',
                filename: 'as.html',
                htmlBase64: htmlV1,
                autoSyncEnabled: true,
            },
        });
        expect(manualAutoSync.statusCode).toBe(200);
        const asPub = manualAutoSync.json().publication;
        // Bob can read V1 immediately (manual web publish is approved)
        expect((await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${asPub.resourceId}/preview`,
            headers: { authorization: 'Bearer web:bob' },
        })).statusCode).toBe(200);

        const beforeAutoSyncEvents = pendingReviewEvents.length;
        const autoSyncPush = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/auto-sync-report',
            headers: { authorization: 'Bearer sess:alice:alice-s10' },
            payload: {
                publicationId: asPub.id,
                sessionId: 'alice-s10',
                stage: 'final',
                filename: 'as.html',
                htmlBase64: htmlV2,
                versionLabel: 'V2-auto',
                changeNote: 'auto sync update',
            },
        });
        expect(autoSyncPush.statusCode).toBe(200);
        const autoSyncLive = (await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${asPub.resourceId}`,
            headers: { authorization: 'Bearer web:alice' },
        })).json().resource;
        expect(autoSyncLive.reviewStatus).toBe('approved');
        expect(autoSyncLive.versionLabel).toBe('V2-auto');
        expect(autoSyncLive.changeNote).toBe('auto sync update');
        expect(pendingReviewEvents.length).toBe(beforeAutoSyncEvents);
        // Bob sees updated auto-synced content seamlessly because V1 was already confirmed public
        const bobAutoSyncV2 = await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${asPub.resourceId}/preview`,
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(bobAutoSyncV2.statusCode).toBe(200);
        expect(bobAutoSyncV2.body).toContain('Secret Pending V2 Content');

        // P1-3: submit-review preserves 'selected' ACL (does not widen to 'all')
        const selCreate = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/resources',
            headers: { authorization: 'Bearer web:alice' },
            payload: {
                kind: 'link',
                name: 'Selected ACL Draft',
                project: 'General',
                type: 'Report',
                url: 'https://reports.example.test/selected',
                inheritPermissions: false,
                permissions: { read: 'selected', download: 'private', readers: ['exec1'], downloaders: [], readGroups: [], downloadGroups: [] },
            },
        });
        expect(selCreate.statusCode).toBe(201);
        const selSubmit = await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${selCreate.json().resource.id}/submit-review`,
            headers: { authorization: 'Bearer web:alice' },
            payload: { expectedEditRevision: selCreate.json().resource.editRevision },
        });
        expect(selSubmit.statusCode).toBe(200);
        expect(selSubmit.json().resource.permissions.read).toBe('selected');
        expect(selSubmit.json().resource.permissions.readers).toEqual(['exec1']);
        expect((await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${selCreate.json().resource.id}`,
            headers: { authorization: 'Bearer web:bob' },
        })).statusCode).toBe(404);

        // P1-4 cross-project restore regression: restoring a restricted General V2 from an Ops-inherited private V3
        // MUST evaluate effective ACL AFTER restoring target project/type and enter 'pending' so Bob gets 404!
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/resource-hub/admin/taxonomy',
            headers: { authorization: 'Bearer web:admin1' },
            payload: { projects: ['General', 'Ops'], types: ['Report', 'Dashboard', 'Link'] },
        })).statusCode).toBe(200);
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/resource-hub/admin/default-policies',
            headers: { authorization: 'Bearer web:admin1' },
            payload: {
                project: 'Ops',
                type: 'Report',
                permissions: { read: 'private', download: 'private', readers: [], downloaders: [], readGroups: [], downloadGroups: [] },
            },
        })).statusCode).toBe(200);
        const xpCreate = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/agent/create',
            headers: { authorization: 'Bearer sess:alice:alice-s9' },
            payload: {
                sessionId: 'alice-s9',
                kind: 'hosted_html',
                name: 'Cross Project Report',
                project: 'General',
                type: 'Report',
                filename: 'xp.html',
                htmlBase64: htmlV1,
            },
        });
        expect(xpCreate.statusCode).toBe(201);
        const xpId = xpCreate.json().resource.id;
        nowMs += 1_000;
        const xpPendingV2 = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/agent/update',
            headers: { authorization: 'Bearer sess:alice:alice-s9' },
            payload: {
                sessionId: 'alice-s9',
                resourceId: xpId,
                expectedRevision: xpCreate.json().resource.editRevision,
                filename: 'xp.html',
                htmlBase64: htmlV2,
                versionLabel: 'V2-unapproved',
            },
        });
        expect(xpPendingV2.statusCode).toBe(200);
        const xpV2Rev = xpPendingV2.json().resource.editRevision;
        // Move to Ops (inherited private) with clean V3; Bob cannot read Ops private V3
        nowMs += 1_000;
        const xpOpsV3 = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/resource-hub/resources/${xpId}`,
            headers: { authorization: 'Bearer web:alice' },
            payload: {
                expectedRevision: xpV2Rev,
                project: 'Ops',
                filename: 'xp.html',
                htmlBase64: htmlV3,
                versionLabel: 'V3-ops',
            },
        });
        expect(xpOpsV3.statusCode).toBe(200);
        expect(xpOpsV3.json().resource.reviewStatus).toBe('approved');
        expect((await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${xpId}/preview`,
            headers: { authorization: 'Bearer web:bob' },
        })).statusCode).toBe(404);
        // Restore restricted V2 (which restores project back to General -> inherited read: 'all')
        nowMs += 1_000;
        const xpRestore = await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${xpId}/revisions/${encodeURIComponent(xpV2Rev)}/restore`,
            headers: { authorization: 'Bearer web:alice' },
            payload: { expectedRevision: xpOpsV3.json().resource.editRevision },
        });
        expect(xpRestore.statusCode).toBe(200);
        expect(xpRestore.json().resource.project).toBe('General');
        expect(xpRestore.json().resource.reviewStatus).toBe('pending');
        expect((await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${xpId}/preview`,
            headers: { authorization: 'Bearer web:bob' },
        })).statusCode).toBe(404);

        // P2-4 regression: getResourceRevisionState reports effectiveRead='private' when pending is changed to private
        const makePriv = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/resource-hub/resources/${xpId}`,
            headers: { authorization: 'Bearer web:alice' },
            payload: {
                expectedRevision: xpRestore.json().resource.editRevision,
                inheritPermissions: false,
                permissions: { read: 'private', download: 'private', readers: [], downloaders: [], readGroups: [], downloadGroups: [] },
            },
        });
        expect(makePriv.statusCode).toBe(200);
        expect(nativeResourceHubStore.getResourceRevisionState(xpId)).toMatchObject({
            reviewStatus: 'approved',
            effectiveRead: 'private',
            archived: false,
        });

        await app.close();
    });

    it('persists per-account topic drag order via PUT /topics/order without leaking hidden topics', async () => {
        const app = buildApp();
        const r1 = (await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/resources',
            headers: { authorization: 'Bearer web:alice' },
            payload: { kind: 'link', name: 'Public Item', project: 'General', type: 'Report', url: 'https://example.com/1' },
        })).json().resource;

        const t1 = (await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/topics',
            headers: { authorization: 'Bearer web:alice' },
            payload: { name: 'Topic One', note: '', items: [{ resourceId: r1.id, day: '2026-12-28' }] },
        })).json().topic;
        nowMs += 1_000;
        const t2 = (await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/topics',
            headers: { authorization: 'Bearer web:alice' },
            payload: { name: 'Topic Two', note: '', items: [{ resourceId: r1.id, day: '2026-12-28' }] },
        })).json().topic;
        nowMs += 1_000;
        const t3 = (await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/topics',
            headers: { authorization: 'Bearer web:alice' },
            payload: { name: 'Topic Three', note: '', items: [{ resourceId: r1.id, day: '2026-12-28' }] },
        })).json().topic;

        // Private resource + topic visible ONLY to Alice (must never leak to Bob via /topics/order)
        const rPriv = (await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/resources',
            headers: { authorization: 'Bearer web:alice' },
            payload: {
                kind: 'link',
                name: 'Alice Secret Item',
                project: 'General',
                type: 'Report',
                url: 'https://example.com/secret',
                inheritPermissions: false,
                permissions: { read: 'private', download: 'private', readers: [], downloaders: [], readGroups: [], downloadGroups: [] },
            },
        })).json().resource;
        nowMs += 1_000;
        const tPrivate = (await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/topics',
            headers: { authorization: 'Bearer web:alice' },
            payload: { name: 'Alice Private Topic', note: '', items: [{ resourceId: rPriv.id, day: '2026-12-28' }] },
        })).json().topic;

        // Default order is updatedAt desc: t3, t2, t1 (Bob never sees tPrivate)
        const beforeLib = (await app.inject({
            method: 'GET',
            url: '/v1/lmc/resource-hub/library',
            headers: { authorization: 'Bearer web:bob' },
        })).json();
        expect(beforeLib.topics.map((t: any) => t.id)).toEqual([t3.id, t2.id, t1.id]);

        // Bob reorders with duplicate IDs, nonexistent ID, and Alice's private topic ID -> all filtered cleanly
        const orderRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/resource-hub/topics/order',
            headers: { authorization: 'Bearer web:bob' },
            payload: { topicIds: [t1.id, tPrivate.id, t1.id, 'top_missing_id', t3.id] },
        });
        expect(orderRes.statusCode).toBe(200);
        expect(orderRes.json().topicIds).toEqual([t1.id, t3.id, t2.id]);
        expect(orderRes.json().topicIds).not.toContain(tPrivate.id);

        // Bob sees his custom order; Alice keeps default order including her private topic (per-account isolation)
        const bobLib = (await app.inject({
            method: 'GET',
            url: '/v1/lmc/resource-hub/library',
            headers: { authorization: 'Bearer web:bob' },
        })).json();
        expect(bobLib.topics.map((t: any) => t.id)).toEqual([t1.id, t3.id, t2.id]);
        const aliceLib = (await app.inject({
            method: 'GET',
            url: '/v1/lmc/resource-hub/library',
            headers: { authorization: 'Bearer web:alice' },
        })).json();
        expect(aliceLib.topics.map((t: any) => t.id)).toEqual([tPrivate.id, t3.id, t2.id, t1.id]);

        // Deleting t3 cleanly prunes Bob's stored order
        expect((await app.inject({
            method: 'DELETE',
            url: `/v1/lmc/resource-hub/topics/${t3.id}`,
            headers: { authorization: 'Bearer web:alice' },
        })).statusCode).toBe(200);
        const bobAfterDelete = (await app.inject({
            method: 'GET',
            url: '/v1/lmc/resource-hub/library',
            headers: { authorization: 'Bearer web:bob' },
        })).json();
        expect(bobAfterDelete.topics.map((t: any) => t.id)).toEqual([t1.id, t2.id]);

        await app.close();
    });

    it('keeps already-confirmed public resources approved on subsequent AI overwrites while failing closed on unapproved/rejected entries and visibility widening', async () => {
        const app = buildApp();
        await app.ready();

        // Configure taxonomy + access groups + project default policies covering all widening branches
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/resource-hub/admin/taxonomy',
            headers: { authorization: 'Bearer web:admin1' },
            payload: {
                projects: [
                    'General',
                    'PrivateProj',
                    'SelectedProj',
                    'SelectedProjPlusBob',
                    'SelectedGroupA',
                    'SelectedGroupAB',
                    'NoDownloadProj',
                    'DlSelectedExec',
                    'DlSelectedExecBob',
                    'DlGroupA',
                    'DlGroupAB',
                ],
                types: ['Report', 'Dashboard', 'Tool', 'Link'],
            },
        })).statusCode).toBe(200);
        const grpA = (await app.inject({
            method: 'PUT',
            url: '/v1/lmc/resource-hub/admin/groups',
            headers: { authorization: 'Bearer web:admin1' },
            payload: { name: 'Group A', memberIds: ['exec1'] },
        })).json().group.id as string;
        const grpB = (await app.inject({
            method: 'PUT',
            url: '/v1/lmc/resource-hub/admin/groups',
            headers: { authorization: 'Bearer web:admin1' },
            payload: { name: 'Group B', memberIds: ['bob'] },
        })).json().group.id as string;
        for (const pol of [
            {
                id: 'pol_priv',
                project: 'PrivateProj',
                permissions: { read: 'private', download: 'private', readers: [], downloaders: [], readGroups: [], downloadGroups: [] },
            },
            {
                id: 'pol_sel',
                project: 'SelectedProj',
                permissions: { read: 'selected', download: 'private', readers: ['exec1'], downloaders: [], readGroups: [], downloadGroups: [] },
            },
            {
                id: 'pol_sel_bob',
                project: 'SelectedProjPlusBob',
                permissions: { read: 'selected', download: 'private', readers: ['exec1', 'bob'], downloaders: [], readGroups: [], downloadGroups: [] },
            },
            {
                id: 'pol_sel_ga',
                project: 'SelectedGroupA',
                permissions: { read: 'selected', download: 'private', readers: [], downloaders: [], readGroups: [grpA], downloadGroups: [] },
            },
            {
                id: 'pol_sel_gab',
                project: 'SelectedGroupAB',
                permissions: { read: 'selected', download: 'private', readers: [], downloaders: [], readGroups: [grpA, grpB], downloadGroups: [] },
            },
            {
                id: 'pol_nodl',
                project: 'NoDownloadProj',
                permissions: { read: 'all', download: 'private', readers: [], downloaders: [], readGroups: [], downloadGroups: [] },
            },
            {
                id: 'pol_dl_exec',
                project: 'DlSelectedExec',
                permissions: { read: 'all', download: 'selected', readers: [], downloaders: ['exec1'], readGroups: [], downloadGroups: [] },
            },
            {
                id: 'pol_dl_exec_bob',
                project: 'DlSelectedExecBob',
                permissions: { read: 'all', download: 'selected', readers: [], downloaders: ['exec1', 'bob'], readGroups: [], downloadGroups: [] },
            },
            {
                id: 'pol_dl_ga',
                project: 'DlGroupA',
                permissions: { read: 'all', download: 'selected', readers: [], downloaders: [], readGroups: [], downloadGroups: [grpA] },
            },
            {
                id: 'pol_dl_gab',
                project: 'DlGroupAB',
                permissions: { read: 'all', download: 'selected', readers: [], downloaders: [], readGroups: [], downloadGroups: [grpA, grpB] },
            },
        ]) {
            expect((await app.inject({
                method: 'PUT',
                url: '/v1/lmc/resource-hub/admin/default-policies',
                headers: { authorization: 'Bearer web:admin1' },
                payload: pol,
            })).statusCode).toBe(200);
        }

        const htmlV1 = Buffer.from('<!doctype html><html><body><h1>Draft V1</h1></body></html>', 'utf8').toString('base64');
        const htmlV2 = Buffer.from('<!doctype html><html><body><h1>Iterated V2</h1></body></html>', 'utf8').toString('base64');
        const htmlV3 = Buffer.from('<!doctype html><html><body><h1>Public V3</h1></body></html>', 'utf8').toString('base64');

        // 1. First-time AI create enters pending; updating while STILL pending stays pending & supersedes review
        const created = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/agent/create',
            headers: { authorization: 'Bearer sess:alice:alice-s20' },
            payload: {
                sessionId: 'alice-s20',
                kind: 'hosted_html',
                name: 'Iterative Board',
                project: 'General',
                type: 'Report',
                filename: 'board.html',
                htmlBase64: htmlV1,
                versionLabel: 'V1',
            },
        });
        expect(created.statusCode).toBe(201);
        const rid = created.json().resource.id;
        expect(created.json().resource.reviewStatus).toBe('pending');
        expect(pendingReviewEvents).toHaveLength(1);

        nowMs += 1_000;
        const stillPendingUpdate = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/agent/update',
            headers: { authorization: 'Bearer sess:alice:alice-s20' },
            payload: {
                sessionId: 'alice-s20',
                resourceId: rid,
                expectedRevision: created.json().resource.editRevision,
                filename: 'board.html',
                htmlBase64: htmlV2,
                versionLabel: 'V1.1',
            },
        });
        expect(stillPendingUpdate.statusCode).toBe(200);
        expect(stillPendingUpdate.json().resource.reviewStatus).toBe('pending');
        expect(pendingReviewEvents).toHaveLength(2);
        expect(pendingReviewEvents[1].superseded).toBe(true);
        expect((await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${rid}/preview`,
            headers: { authorization: 'Bearer web:bob' },
        })).statusCode).toBe(404);

        // Stale revision approval rejected with 409; approving latest succeeds
        expect((await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${rid}/review`,
            headers: { authorization: 'Bearer web:alice' },
            payload: { decision: 'approve', expectedEditRevision: created.json().resource.editRevision },
        })).statusCode).toBe(409);

        const approvedOnce = await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${rid}/review`,
            headers: { authorization: 'Bearer web:alice' },
            payload: { decision: 'approve', expectedEditRevision: stillPendingUpdate.json().resource.editRevision },
        });
        expect(approvedOnce.statusCode).toBe(200);
        expect(approvedOnce.json().resource.reviewStatus).toBe('approved');

        // 2. Once confirmed public, subsequent AI overwrite stays approved with ZERO extra pending events
        nowMs += 1_000;
        const overwritePublic = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/agent/update',
            headers: { authorization: 'Bearer sess:alice:alice-s20' },
            payload: {
                sessionId: 'alice-s20',
                resourceId: rid,
                expectedRevision: approvedOnce.json().resource.editRevision,
                filename: 'board.html',
                htmlBase64: htmlV3,
                versionLabel: 'V2',
                changeNote: '覆盖最新数据',
            },
        });
        expect(overwritePublic.statusCode).toBe(200);
        expect(overwritePublic.json().resource.reviewStatus).toBe('approved');
        expect(pendingReviewEvents).toHaveLength(2);
        const bobSeesV3 = await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${rid}/preview`,
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(bobSeesV3.statusCode).toBe(200);
        expect(bobSeesV3.body).toContain('Public V3');

        // 3. Rejected ("keep private") resource overwritten by AI stays rejected/private (never silently flips back public)
        const rejCreate = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/agent/create',
            headers: { authorization: 'Bearer sess:alice:alice-s20' },
            payload: {
                sessionId: 'alice-s20',
                kind: 'hosted_html',
                name: 'Rejected Draft',
                project: 'General',
                type: 'Report',
                filename: 'rej.html',
                htmlBase64: htmlV1,
            },
        });
        const rejId = rejCreate.json().resource.id;
        expect((await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${rejId}/review`,
            headers: { authorization: 'Bearer web:alice' },
            payload: { decision: 'reject', expectedEditRevision: rejCreate.json().resource.editRevision },
        })).statusCode).toBe(200);
        nowMs += 1_000;
        const rejReRead = (await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${rejId}`,
            headers: { authorization: 'Bearer web:alice' },
        })).json().resource;
        const rejAiUpdate = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/agent/update',
            headers: { authorization: 'Bearer sess:alice:alice-s20' },
            payload: {
                sessionId: 'alice-s20',
                resourceId: rejId,
                expectedRevision: rejReRead.editRevision,
                filename: 'rej.html',
                htmlBase64: htmlV2,
            },
        });
        expect(rejAiUpdate.statusCode).toBe(200);
        expect(rejAiUpdate.json().resource.reviewStatus).toBe('rejected');
        expect((await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${rejId}/preview`,
            headers: { authorization: 'Bearer web:bob' },
        })).statusCode).toBe(404);

        // 4. Parameterized access widening across ALL branches MUST re-enter pending, hide from newly added audience,
        //    and notify ONLY original owner ('alice')
        const wideningCases: Array<{ label: string; from: string; to: string }> = [
            { label: 'private -> all', from: 'PrivateProj', to: 'General' },
            { label: 'selected -> all', from: 'SelectedProj', to: 'General' },
            { label: 'selected add reader', from: 'SelectedProj', to: 'SelectedProjPlusBob' },
            { label: 'selected add readGroup', from: 'SelectedGroupA', to: 'SelectedGroupAB' },
            { label: 'download private -> readers', from: 'NoDownloadProj', to: 'General' },
            { label: 'download selected -> readers', from: 'DlSelectedExec', to: 'General' },
            { label: 'download selected add downloader', from: 'DlSelectedExec', to: 'DlSelectedExecBob' },
            { label: 'download selected add downloadGroup', from: 'DlGroupA', to: 'DlGroupAB' },
        ];
        for (const wc of wideningCases) {
            const wRes = (await app.inject({
                method: 'POST',
                url: '/v1/lmc/resource-hub/resources',
                headers: { authorization: 'Bearer web:alice' },
                payload: {
                    kind: 'hosted_html',
                    name: `Widen ${wc.label}`,
                    project: wc.from,
                    type: 'Report',
                    filename: `${wc.from}.html`,
                    htmlBase64: htmlV1,
                    inheritPermissions: true,
                },
            })).json().resource;
            expect(wRes.reviewStatus).toBe('approved');
            const evBefore = pendingReviewEvents.length;
            nowMs += 1_000;
            const widened = await app.inject({
                method: 'POST',
                url: '/v1/lmc/resource-hub/agent/update',
                headers: { authorization: 'Bearer sess:alice:alice-s20' },
                payload: {
                    sessionId: 'alice-s20',
                    resourceId: wRes.id,
                    expectedRevision: wRes.editRevision,
                    project: wc.to,
                    htmlBase64: htmlV2,
                    filename: `${wc.from}.html`,
                },
            });
            expect(widened.statusCode).toBe(200);
            expect(widened.json().resource.reviewStatus).toBe('pending');
            expect(pendingReviewEvents.length).toBe(evBefore + 1);
            expect(pendingReviewEvents[pendingReviewEvents.length - 1].reviewerAccountIds).toEqual(['alice']);
            expect((await app.inject({
                method: 'GET',
                url: `/v1/lmc/resource-hub/resources/${wRes.id}/preview`,
                headers: { authorization: 'Bearer web:bob' },
            })).statusCode).toBe(404);
        }

        // 5. Narrowing (SelectedProjPlusBob -> SelectedProj) on an already-approved resource stays approved
        const narrowRes = (await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/resources',
            headers: { authorization: 'Bearer web:alice' },
            payload: {
                kind: 'hosted_html',
                name: 'Narrow OK',
                project: 'SelectedProjPlusBob',
                type: 'Report',
                filename: 'narrow.html',
                htmlBase64: htmlV1,
                inheritPermissions: true,
            },
        })).json().resource;
        const evBeforeNarrow = pendingReviewEvents.length;
        nowMs += 1_000;
        const narrowed = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/agent/update',
            headers: { authorization: 'Bearer sess:alice:alice-s20' },
            payload: {
                sessionId: 'alice-s20',
                resourceId: narrowRes.id,
                expectedRevision: narrowRes.editRevision,
                project: 'SelectedProj',
                htmlBase64: htmlV2,
                filename: 'narrow.html',
            },
        });
        expect(narrowed.statusCode).toBe(200);
        expect(narrowed.json().resource.reviewStatus).toBe('approved');
        expect(pendingReviewEvents.length).toBe(evBeforeNarrow);

        // 6. Admin overwriting another author's ('alice') pending resource via AI keeps it pending,
        //    blocks Bob, and routes the superseded review notification strictly to original author 'alice'
        const alicePend = (await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/agent/create',
            headers: { authorization: 'Bearer sess:alice:alice-s20' },
            payload: {
                sessionId: 'alice-s20',
                kind: 'hosted_html',
                name: 'Alice Pending Edited By Admin',
                project: 'General',
                type: 'Report',
                filename: 'ap.html',
                htmlBase64: htmlV1,
            },
        })).json().resource;
        expect(alicePend.reviewStatus).toBe('pending');
        const evBeforeAdminOverwrite = pendingReviewEvents.length;
        nowMs += 1_000;
        const adminOverwrite = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/agent/update',
            headers: { authorization: 'Bearer sess:admin1:admin1-s1' },
            payload: {
                sessionId: 'admin1-s1',
                resourceId: alicePend.id,
                expectedRevision: alicePend.editRevision,
                htmlBase64: htmlV2,
                filename: 'ap.html',
                changeNote: 'admin tweak before owner confirms',
            },
        });
        expect(adminOverwrite.statusCode).toBe(200);
        expect(adminOverwrite.json().resource.reviewStatus).toBe('pending');
        expect(pendingReviewEvents.length).toBe(evBeforeAdminOverwrite + 1);
        expect(pendingReviewEvents[pendingReviewEvents.length - 1].reviewerAccountIds).toEqual(['alice']);
        expect(pendingReviewEvents[pendingReviewEvents.length - 1].superseded).toBe(true);
        expect((await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${alicePend.id}/preview`,
            headers: { authorization: 'Bearer web:bob' },
        })).statusCode).toBe(404);

        await app.close();
    });

    it('supports explicit and inferred topic projects and strips equals signs from audience labels', async () => {
        const app = buildApp();
        await app.inject({
            method: 'PUT',
            url: '/v1/lmc/resource-hub/admin/taxonomy',
            headers: { authorization: 'Bearer web:admin1' },
            payload: { projects: ['General', 'Overseas', 'Domestic'], types: ['Report', 'Dashboard', 'Tool', 'Link'] },
        });
        const htmlBase64 = Buffer.from('<!doctype html><html><body><h1>Demo</h1></body></html>').toString('base64');
        const created = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/resources',
            headers: { authorization: 'Bearer web:alice' },
            payload: {
                kind: 'hosted_html',
                name: 'Overseas Audit',
                project: 'Overseas',
                type: 'Report',
                audiences: ['team=growth', '=SEO=', 'Product'],
                filename: 'overseas.html',
                htmlBase64,
            },
        });
        expect(created.statusCode).toBe(201);
        const resObj = created.json().resource;
        expect(resObj.audiences).toEqual(['team · growth', 'SEO', 'Product']);
        expect(resObj.audiences.every((a: string) => !a.includes('='))).toBe(true);

        // Topic without explicit project infers project from its visible items.
        const topicInferred = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/topics',
            headers: { authorization: 'Bearer web:alice' },
            payload: {
                name: 'Overseas Series',
                note: 'Auto-inferred project',
                items: [{ resourceId: resObj.id, day: '2026-12-31' }],
            },
        });
        expect(topicInferred.statusCode).toBe(201);
        expect(topicInferred.json().topic.project).toBe('Overseas');

        // Explicit project update persists and can be updated cleanly.
        const topicUpdated = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/resource-hub/topics/${topicInferred.json().topic.id}`,
            headers: { authorization: 'Bearer web:alice' },
            payload: { project: 'Domestic' },
        });
        expect(topicUpdated.statusCode).toBe(200);
        expect(topicUpdated.json().topic.project).toBe('Domestic');

        await app.close();
    });
});
