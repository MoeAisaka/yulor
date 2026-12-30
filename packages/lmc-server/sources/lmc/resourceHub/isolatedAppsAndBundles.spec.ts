import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { allowsRuntimeHttp } from '../access/runtimeScope';
import {
    appSubdomainForResourceId,
    checkInternalAppTargetAuthorization,
    isBlockedProxyIp,
    isIsolatedAppsAllowedPath,
    parseInternalAppAllowedHosts,
    parseIsolatedAppsHost,
    resolveIsolatedAppsOrigin,
    validateInternalAppUpstreamUrl,
} from './isolatedAppsOrigin';
import {
    createStandardZip,
    NativeBundleError,
    readNativeBundleResponseFile,
    saveNativeBundleZip,
} from './nativeBundleAssets';
import { createPendingBundleUploadStore } from './nativeRoutes';
import { nativeResourceHubStore } from './nativeStore';
import { registerResourceHubRoutes, type ResourceHubActor } from './routes';
import { resourceHubStore } from './store';

const MAIN_ORIGIN = 'https://yulor.example.test';
const APPS_ORIGIN = 'https://*.apps.yulor.example.test';
const APPS_BASE_HOST = 'apps.yulor.example.test';
const MAIN_HOST = 'yulor.example.test';

const appHostFor = (resourceId: string) => `${appSubdomainForResourceId(resourceId)}.${APPS_BASE_HOST}`;
const appOriginFor = (resourceId: string) => `https://${appHostFor(resourceId)}`;

const BOB_COOKIE_TOKEN = 'B'.repeat(43);

const ACTORS: Record<string, ResourceHubActor> = {
    alice: { id: 'acct_alice', role: 'member', enabled: true, displayName: 'Alice', tokenKind: 'web' },
    bob: { id: 'acct_bob', role: 'member', enabled: true, displayName: 'Bob', tokenKind: 'web' },
    carol: { id: 'acct_carol', role: 'member', enabled: true, displayName: 'Carol', tokenKind: 'web' },
    admin: { id: 'acct_admin', role: 'admin', enabled: true, displayName: 'Admin', tokenKind: 'web', resourceHubAdmin: true },
};

describe('Resource Hub isolated apps origin, static bundles, internal app proxy & comments', () => {
    let tmpDir: string;
    let prevEnv: Record<string, string | undefined>;
    let commentEvents: Array<{
        resourceId: string;
        mentionAccountIds: string[];
        recipientAccountIds: string[];
        body: string;
    }>;
    let failMembersLookup = false;
    let app: ReturnType<typeof fastify>;
    let upstreamServer: http.Server | null = null;
    let upstreamUrl = '';
    let lastUpstreamRequest: { method?: string; url?: string; headers: http.IncomingHttpHeaders; body: string } | null = null;

    beforeEach(async () => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yulor-apps-hub-test-'));
        prevEnv = {
            DATA_DIR: process.env.DATA_DIR,
            LMC_NATIVE_RESOURCE_HUB_PATH: process.env.LMC_NATIVE_RESOURCE_HUB_PATH,
            LMC_RESOURCE_HUB_HTML_DIR: process.env.LMC_RESOURCE_HUB_HTML_DIR,
            LMC_RESOURCE_HUB_BUNDLES_DIR: process.env.LMC_RESOURCE_HUB_BUNDLES_DIR,
            LMC_RESOURCE_HUB_PATH: process.env.LMC_RESOURCE_HUB_PATH,
            LMC_RESOURCE_HUB_CONFIG_JSON: process.env.LMC_RESOURCE_HUB_CONFIG_JSON,
            LMC_RESOURCE_APPS_ORIGIN: process.env.LMC_RESOURCE_APPS_ORIGIN,
            LMC_INTERNAL_APP_ALLOWED_HOSTS: process.env.LMC_INTERNAL_APP_ALLOWED_HOSTS,
        };
        process.env.DATA_DIR = tmpDir;
        process.env.LMC_NATIVE_RESOURCE_HUB_PATH = path.join(tmpDir, 'native-hub.json');
        process.env.LMC_RESOURCE_HUB_HTML_DIR = path.join(tmpDir, 'html');
        process.env.LMC_RESOURCE_HUB_BUNDLES_DIR = path.join(tmpDir, 'bundles');
        process.env.LMC_RESOURCE_HUB_PATH = path.join(tmpDir, 'pubs.json');
        delete process.env.LMC_RESOURCE_HUB_CONFIG_JSON;
        delete process.env.LMC_INTERNAL_APP_ALLOWED_HOSTS;
        process.env.LMC_RESOURCE_APPS_ORIGIN = APPS_ORIGIN;
        nativeResourceHubStore.resetCacheForTests();
        resourceHubStore.resetCacheForTests();
        commentEvents = [];
        failMembersLookup = false;
        lastUpstreamRequest = null;

        app = fastify({ logger: false });
        const resolvedApps = resolveIsolatedAppsOrigin(MAIN_ORIGIN, APPS_ORIGIN);
        app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
            const parsedApps = parseIsolatedAppsHost(req, resolvedApps);
            if (parsedApps) {
                if (!isIsolatedAppsAllowedPath(req.raw.url, parsedApps.kind)) {
                    return reply.code(404).send({ error: 'not_found' });
                }
                return;
            }
            const p = (req.raw.url || '/').split('?', 1)[0];
            if (p === '/_apps-health' || p === '/apps' || p.startsWith('/apps/')) {
                return reply.code(404).send({ error: 'not_found' });
            }
        });
        registerResourceHubRoutes(app, {
            origin: MAIN_ORIGIN,
            appsOrigin: APPS_ORIGIN,
            allowLoopbackUpstream: true,
            verifyToken: async (token) => {
                if (token === BOB_COOKIE_TOKEN) return { userId: ACTORS.bob.id, kind: 'web' };
                const match = Object.entries(ACTORS).find(([k]) => token === `tok_${k}`);
                return match ? { userId: match[1].id, kind: 'web' } : null;
            },
            loadActor: async (accountId, tokenKind) => {
                const found = Object.values(ACTORS).find((a) => a.id === accountId);
                return found ? { ...found, tokenKind } : null;
            },
            loadAccountIdentity: async () => null,
            verifySessionOwner: async () => true,
            listActiveMembers: async () => {
                if (failMembersLookup) throw new Error('db_down');
                return Object.values(ACTORS).map((a) => ({
                    id: a.id,
                    displayName: a.displayName,
                    department: 'R&D',
                    role: a.role,
                    resourceHubAdmin: a.resourceHubAdmin,
                }));
            },
            onResourceComment: async (ev) => {
                commentEvents.push({
                    resourceId: ev.resourceId,
                    mentionAccountIds: ev.mentionAccountIds,
                    recipientAccountIds: ev.recipientAccountIds,
                    body: ev.body,
                });
            },
        });
        await app.ready();
    });

    afterEach(async () => {
        if (upstreamServer) {
            await new Promise<void>((r) => upstreamServer!.close(() => r()));
            upstreamServer = null;
        }
        await app.close();
        for (const [k, v] of Object.entries(prevEnv)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
        nativeResourceHubStore.resetCacheForTests();
        resourceHubStore.resetCacheForTests();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('requires wildcard per-app origin and enforces strict host-path isolation', async () => {
        // Non-wildcard single host is rejected fail-closed (cannot isolate cross-app JS/cookies)
        expect(resolveIsolatedAppsOrigin(MAIN_ORIGIN, 'https://apps.yulor.example.test')).toBeNull();
        expect(resolveIsolatedAppsOrigin(MAIN_ORIGIN, 'https://yulor.example.test')).toBeNull();
        expect(resolveIsolatedAppsOrigin(MAIN_ORIGIN, 'https://*.yulor.example.test')).toBeNull();
        expect(resolveIsolatedAppsOrigin('https://sub.apps.yulor.example.test', 'https://*.apps.yulor.example.test')).toBeNull();
        const resolved = resolveIsolatedAppsOrigin(MAIN_ORIGIN, APPS_ORIGIN);
        expect(resolved?.baseHost).toBe(APPS_BASE_HOST);
        expect(resolved?.originForResource('res_alpha')).not.toBe(resolved?.originForResource('res_beta'));

        // Apex and app subdomains cannot touch Yulor API routes
        const apiOnApex = await app.inject({
            method: 'GET',
            url: '/v1/lmc/resource-hub/library',
            headers: { host: APPS_BASE_HOST, authorization: 'Bearer tok_alice' },
        });
        expect(apiOnApex.statusCode).toBe(404);
        const apiOnSub = await app.inject({
            method: 'GET',
            url: '/v1/lmc/resource-hub/library',
            headers: { host: appHostFor('res_fake'), authorization: 'Bearer tok_alice' },
        });
        expect(apiOnSub.statusCode).toBe(404);

        // Apex serves /_apps-health only; main host blocks /_apps-health and /apps/*
        const healthOnApex = await app.inject({ method: 'GET', url: '/_apps-health', headers: { host: APPS_BASE_HOST } });
        expect(healthOnApex.statusCode).toBe(200);
        expect(healthOnApex.json()).toEqual({ ok: true, mode: 'isolated_apps_wildcard' });
        const rootOnApex = await app.inject({ method: 'GET', url: '/', headers: { host: APPS_BASE_HOST } });
        expect(rootOnApex.statusCode).toBe(404);

        const healthOnMain = await app.inject({ method: 'GET', url: '/_apps-health', headers: { host: MAIN_HOST } });
        expect(healthOnMain.statusCode).toBe(404);
        const appOnMain = await app.inject({ method: 'GET', url: '/apps/res_fake/', headers: { host: MAIN_HOST } });
        expect(appOnMain.statusCode).toBe(404);
    });

    it('rejects unsafe ZIP bundles and rewrites HTML safely without touching SVG data URLs or bundle /apps/ folders', () => {
        const makeBad = (name: string, data = 'hi') => createStandardZip([
            { name: 'index.html', data: '<h1>ok</h1>' },
            { name, data },
        ]);
        expect(() => saveNativeBundleZip(makeBad('../evil.txt'))).toThrow(NativeBundleError);
        expect(() => saveNativeBundleZip(makeBad('/etc/passwd'))).toThrow(NativeBundleError);
        expect(() => saveNativeBundleZip(makeBad('C:evil.txt'))).toThrow(NativeBundleError);
        expect(() => saveNativeBundleZip(makeBad('.env', 'SECRET=1'))).toThrow(NativeBundleError);
        expect(() => saveNativeBundleZip(makeBad('shell.php', '<?php echo 1;'))).toThrow(NativeBundleError);
        expect(() => saveNativeBundleZip(makeBad('run.sh', '#!/bin/sh'))).toThrow(NativeBundleError);
        expect(() => saveNativeBundleZip(createStandardZip([{ name: 'app.js', data: 'console.log(1)' }]))).toThrow(/index\.html/);

        // Forge symlink UNIX external attributes on a zip entry
        const symZip = createStandardZip([
            { name: 'index.html', data: '<h1>ok</h1>' },
            { name: 'link.txt', data: '/etc/passwd' },
        ]);
        const cdSig = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
        const firstCd = symZip.indexOf(cdSig);
        const secondCd = symZip.indexOf(cdSig, firstCd + 4);
        symZip.writeUInt32LE((0o120777 << 16) >>> 0, secondCd + 38);
        expect(() => saveNativeBundleZip(symZip)).toThrow(/符号链接/);

        // Corrupt CRC32
        const badCrc = createStandardZip([{ name: 'index.html', data: '<h1>hello</h1>' }]);
        const cdPos = badCrc.indexOf(cdSig);
        badCrc.writeUInt32LE(0xdeadbeef, cdPos + 16);
        expect(() => saveNativeBundleZip(badCrc)).toThrow(/CRC32/);

        // Valid dist/ wrapper zip with SVG data URL referencing an EXISTING bundle file (/logo.svg) + real /apps/ dir + Chinese/space asset
        const svgDataUri = "data:image/svg+xml;utf8,<svg><a href='/logo.svg'></a></svg>";
        const goodZip = createStandardZip([
            {
                name: 'dist/index.html',
                data: `<!doctype html><link rel="stylesheet" href="/assets/app.css"><script src="/apps/widget.js"></script><script src="/apps/res_123/already.js"></script><img src="${svgDataUri}"><img src="/logo.svg"><script src="https://cdn.example.com/lib.js"></script>`,
            },
            { name: 'dist/logo.svg', data: '<svg/>' },
            { name: 'dist/apps/widget.js', data: 'console.log("widget")' },
            { name: 'dist/assets/app.css', data: 'body{background:url(/assets/bg.svg)}' },
            { name: 'dist/assets/bg.svg', data: '<svg/>' },
            { name: 'dist/中文 报表.txt', data: 'cn-ok' },
            { name: '__MACOSX/dist/._index.html', data: 'junk' },
            { name: 'dist/.DS_Store', data: 'junk' },
        ]);
        const saved = saveNativeBundleZip(goodZip);
        expect(saved.entryFile).toBe('index.html');
        expect(saved.fileCount).toBe(6);

        // On per-app subdomain (appPrefix === ''), HTML is returned untouched
        const rootServed = readNativeBundleResponseFile(saved.bundleId, '', { appPrefix: '', allowSpaFallback: true });
        expect(rootServed?.bytes.toString('utf8')).toContain('src="/apps/widget.js"');
        expect(rootServed?.bytes.toString('utf8')).toContain(`src="${svgDataUri}"`);

        // When prefixed, real /apps/widget.js & /logo.svg are rewritten, already-prefixed path stays once,
        // and SVG data URL containing href='/logo.svg' (matching a real bundle file!) stays 100% untouched!
        const htmlFile = readNativeBundleResponseFile(saved.bundleId, '', { appPrefix: '/apps/res_123', allowSpaFallback: true });
        const htmlOut = htmlFile?.bytes.toString('utf8') ?? '';
        expect(htmlOut).toContain('href="/apps/res_123/assets/app.css"');
        expect(htmlOut).toContain('src="/apps/res_123/apps/widget.js"');
        expect(htmlOut).toContain('src="/apps/res_123/already.js"');
        expect(htmlOut).toContain('src="/apps/res_123/logo.svg"');
        expect(htmlOut).toContain(`src="${svgDataUri}"`);
        expect(htmlOut).toContain('src="https://cdn.example.com/lib.js"');
        const cssFile = readNativeBundleResponseFile(saved.bundleId, 'assets/app.css', { appPrefix: '/apps/res_123' });
        expect(cssFile?.bytes.toString('utf8')).toContain('url(/apps/res_123/assets/bg.svg)');
    });

    it('runs full hosted_bundle lifecycle with per-app Origin isolation, cross-app cookie isolation, no-store headers, and V2/restore', async () => {
        const zipV1 = createStandardZip([
            { name: 'dist/index.html', data: '<!doctype html><h1>Bundle V1</h1><script src="/assets/main.js"></script>' },
            { name: 'dist/assets/main.js', data: 'window.__V="1";' },
            { name: 'dist/assets/中文 数据.txt', data: 'utf8-asset-ok' },
        ]);
        const upRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/bundles/upload',
            headers: {
                host: MAIN_HOST,
                origin: MAIN_ORIGIN,
                authorization: 'Bearer tok_alice',
                'content-type': 'application/octet-stream',
                'x-filename': encodeURIComponent('demo-v1.zip'),
            },
            payload: zipV1,
        });
        expect(upRes.statusCode).toBe(201);
        const { bundleToken } = upRes.json();
        expect(bundleToken).toMatch(/^bnd_/);

        // Bob cannot hijack Alice's pending bundleToken
        const hijack = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/resources',
            headers: { host: MAIN_HOST, origin: MAIN_ORIGIN, authorization: 'Bearer tok_bob' },
            payload: { kind: 'hosted_bundle', name: 'Hijack', project: 'General', type: 'Tool', bundleToken },
        });
        expect(hijack.statusCode).toBe(400);

        // Alice creates selected-readers bundle A (only Bob can read, not Carol)
        const createRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/resources',
            headers: { host: MAIN_HOST, origin: MAIN_ORIGIN, authorization: 'Bearer tok_alice' },
            payload: {
                kind: 'hosted_bundle',
                name: 'Internal Demo App',
                project: 'General',
                type: 'Tool',
                bundleToken,
                repoUrl: 'https://git.example.com/team/demo',
                inheritPermissions: false,
                permissions: {
                    read: 'selected',
                    download: 'readers',
                    readers: [ACTORS.bob.id],
                    downloaders: [],
                    readGroups: [],
                    downloadGroups: [],
                },
            },
        });
        expect(createRes.statusCode).toBe(201);
        const created = createRes.json().resource;
        const hostA = appHostFor(created.id);
        const originA = appOriginFor(created.id);
        expect(created.kind).toBe('hosted_bundle');
        expect(created.bundleFileCount).toBe(3);
        expect(created.repoUrl).toBe('https://git.example.com/team/demo');
        expect(created.appDirectUrl).toBe(`${originA}/`);

        // Create a second bundle B to verify strict cross-app Origin & cookie isolation
        const upB = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/bundles/upload',
            headers: { host: MAIN_HOST, origin: MAIN_ORIGIN, authorization: 'Bearer tok_alice', 'content-type': 'application/octet-stream' },
            payload: createStandardZip([{ name: 'index.html', data: '<h1>App B</h1>' }]),
        });
        const createB = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/resources',
            headers: { host: MAIN_HOST, origin: MAIN_ORIGIN, authorization: 'Bearer tok_alice' },
            payload: { kind: 'hosted_bundle', name: 'Second App B', project: 'General', type: 'Tool', bundleToken: upB.json().bundleToken },
        });
        const appB = createB.json().resource;
        const hostB = appHostFor(appB.id);
        expect(hostB).not.toBe(hostA);

        // Carol denied launch ticket on A; Bob succeeds
        const carolTicket = await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${created.id}/app-ticket`,
            headers: { host: MAIN_HOST, origin: MAIN_ORIGIN, authorization: 'Bearer tok_carol' },
        });
        expect(carolTicket.statusCode).toBe(404);

        const bobTicketRes = await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${created.id}/app-ticket`,
            headers: { host: MAIN_HOST, origin: MAIN_ORIGIN, authorization: 'Bearer tok_bob' },
        });
        expect(bobTicketRes.statusCode).toBe(200);
        const launchUrl = new URL(bobTicketRes.json().launchUrl);
        expect(launchUrl.origin).toBe(originA);
        expect(launchUrl.pathname).toBe('/');

        // First hit with ticket sets host-only HttpOnly Path=/ cookie & strips query param
        const exchange = await app.inject({
            method: 'GET',
            url: `${launchUrl.pathname}${launchUrl.search}`,
            headers: { host: hostA },
        });
        expect(exchange.statusCode).toBe(302);
        expect(exchange.headers.location).toBe('/');
        const setCookie = String(exchange.headers['set-cookie'] ?? '');
        expect(setCookie).toContain('__yulor_app_sid=');
        expect(setCookie).toContain('Path=/');
        expect(setCookie).not.toContain('Domain=');
        expect(setCookie).toContain('HttpOnly');
        expect(setCookie).toContain('Secure');
        const appCookiePair = setCookie.split(';')[0];

        // Cookie minted for App A is rejected on App B's subdomain
        const crossAppReplay = await app.inject({
            method: 'GET',
            url: '/',
            headers: { host: hostB, cookie: appCookiePair, accept: 'application/json' },
        });
        expect(crossAppReplay.statusCode).toBe(401);

        // Ticket replay is rejected
        const replay = await app.inject({
            method: 'GET',
            url: `${launchUrl.pathname}${launchUrl.search}`,
            headers: { host: hostA },
        });
        expect(replay.statusCode).toBe(401);

        // Bob loads index, JS asset (natively at /assets/main.js with private, no-store!), and SPA route
        const page = await app.inject({
            method: 'GET',
            url: '/',
            headers: { host: hostA, cookie: appCookiePair, accept: 'text/html' },
        });
        expect(page.statusCode).toBe(200);
        expect(page.body).toContain('Bundle V1');
        expect(page.body).toContain('src="/assets/main.js"');
        expect(page.headers['cache-control']).toBe('private, no-store');
        expect(page.headers['content-security-policy']).toContain(`frame-ancestors 'self' ${MAIN_ORIGIN}`);

        const asset = await app.inject({
            method: 'GET',
            url: '/assets/main.js',
            headers: { host: hostA, cookie: appCookiePair },
        });
        expect(asset.statusCode).toBe(200);
        expect(asset.body).toContain('window.__V="1"');
        expect(asset.headers['cache-control']).toBe('private, no-store');

        // Percent-encoded UTF-8 & space asset paths decode safely; encoded traversal is rejected
        const cnAsset = await app.inject({
            method: 'GET',
            url: `/assets/${encodeURIComponent('中文 数据.txt')}`,
            headers: { host: hostA, cookie: appCookiePair },
        });
        expect(cnAsset.statusCode).toBe(200);
        expect(cnAsset.body).toBe('utf8-asset-ok');
        const badTraversal = await app.inject({
            method: 'GET',
            url: '/assets/%2e%2e%2findex.html',
            headers: { host: hostA, cookie: appCookiePair },
        });
        expect(badTraversal.statusCode).toBe(400);
        const badEncoding = await app.inject({
            method: 'GET',
            url: '/assets/%ZZbad',
            headers: { host: hostA, cookie: appCookiePair },
        });
        expect(badEncoding.statusCode).toBe(400);

        const spa = await app.inject({
            method: 'GET',
            url: '/reports/detail',
            headers: { host: hostA, cookie: appCookiePair, accept: 'text/html' },
        });
        expect(spa.statusCode).toBe(200);
        expect(spa.body).toContain('Bundle V1');

        // Direct visit without cookie bounces cleanly to main-origin SSO launch bridge
        const directNoCookie = await app.inject({
            method: 'GET',
            url: '/sub?tab=2',
            headers: { host: hostA, accept: 'text/html' },
        });
        expect(directNoCookie.statusCode).toBe(302);
        expect(directNoCookie.headers.location).toBe(
            `${MAIN_ORIGIN}/v1/lmc/resource-hub/apps/${created.id}/launch?next=${encodeURIComponent('/sub?tab=2')}`,
        );

        // Browser SSO bridge with Bob's main lmc_session cookie mints ticket automatically to App A's subdomain
        const ssoBridge = await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/apps/${created.id}/launch?next=${encodeURIComponent('/sub?tab=2')}`,
            headers: { host: MAIN_HOST, cookie: `lmc_session=${BOB_COOKIE_TOKEN}` },
        });
        expect(ssoBridge.statusCode).toBe(302);
        expect(ssoBridge.headers.location).toContain(`${originA}/sub?tab=2&__yulor_ticket=`);

        // ZIP download returns exact bytes for Bob
        const dl = await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${created.id}/download`,
            headers: { host: MAIN_HOST, authorization: 'Bearer tok_bob' },
        });
        expect(dl.statusCode).toBe(200);
        expect(Buffer.compare(dl.rawPayload, zipV1)).toBe(0);

        // V2 bundle upload & update, then restore V1
        const zipV2 = createStandardZip([{ name: 'index.html', data: '<!doctype html><h1>Bundle V2</h1>' }]);
        const up2 = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/bundles/upload',
            headers: { host: MAIN_HOST, origin: MAIN_ORIGIN, authorization: 'Bearer tok_alice', 'content-type': 'application/octet-stream' },
            payload: zipV2,
        });
        expect(up2.statusCode).toBe(201);
        const patch2 = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/resource-hub/resources/${created.id}`,
            headers: { host: MAIN_HOST, origin: MAIN_ORIGIN, authorization: 'Bearer tok_alice' },
            payload: { expectedRevision: created.editRevision, bundleToken: up2.json().bundleToken, versionLabel: 'V2' },
        });
        expect(patch2.statusCode).toBe(200);
        const pageV2 = await app.inject({
            method: 'GET',
            url: '/',
            headers: { host: hostA, cookie: appCookiePair, accept: 'text/html' },
        });
        expect(pageV2.body).toContain('Bundle V2');

        const restoreRes = await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${created.id}/revisions/${created.editRevision}/restore`,
            headers: { host: MAIN_HOST, origin: MAIN_ORIGIN, authorization: 'Bearer tok_alice' },
            payload: { expectedRevision: patch2.json().resource.editRevision },
        });
        expect(restoreRes.statusCode).toBe(200);
        const bobBlockedAfterRestore = await app.inject({
            method: 'GET',
            url: '/',
            headers: { host: hostA, cookie: appCookiePair, accept: 'text/html' },
        });
        expect(bobBlockedAfterRestore.statusCode).toBe(403);
    });

    it('enforces internal_app admin/allowlist authorization, redacts history revision URLs for viewers, and proxies safely', async () => {
        expect(isBlockedProxyIp('169.254.169.254')).not.toBeNull();
        expect(isBlockedProxyIp('::ffff:169.254.169.254')).not.toBeNull();
        expect(isBlockedProxyIp('127.0.0.1')).not.toBeNull();
        expect(isBlockedProxyIp('0.0.0.0')).not.toBeNull();
        expect(validateInternalAppUpstreamUrl('http://192.168.1.137:3306/').ok).toBe(false);
        expect(validateInternalAppUpstreamUrl('http://192.168.1.137:14242/').ok).toBe(false);
        for (const proxyPort of [1080, 7890, 7897, 9090, 10808]) {
            expect(validateInternalAppUpstreamUrl(`http://192.168.20.15:${proxyPort}/`).ok).toBe(false);
        }
        expect(validateInternalAppUpstreamUrl('http://169.254.169.254/latest/meta-data/').ok).toBe(false);
        expect(validateInternalAppUpstreamUrl('http://localhost:8080/', { allowLoopback: false }).ok).toBe(false);

        upstreamServer = http.createServer((req, res) => {
            const chunks: Buffer[] = [];
            req.on('data', (c) => chunks.push(c));
            req.on('end', () => {
                lastUpstreamRequest = {
                    method: req.method,
                    url: req.url,
                    headers: req.headers,
                    body: Buffer.concat(chunks).toString('utf8'),
                };
                if (req.url === '/sub/redir') {
                    // Relative Location must resolve against /sub/redir -> /sub/next?ok=1
                    res.writeHead(302, { Location: 'next?ok=1', 'Set-Cookie': 'evil=1; Path=/' });
                    res.end();
                    return;
                }
                res.writeHead(200, {
                    'Content-Type': 'application/json',
                    'Set-Cookie': 'upstream_sid=dropme',
                    'Cache-Control': 'public, max-age=3600',
                    ETag: '"should-strip"',
                });
                res.end(JSON.stringify({ ok: true, echo: lastUpstreamRequest.body, user: req.headers['x-yulor-user-id'] }));
            });
        });
        await new Promise<void>((r) => upstreamServer!.listen(0, '127.0.0.1', () => r()));
        const addr = upstreamServer.address() as { port: number };
        upstreamUrl = `http://127.0.0.1:${addr.port}`;

        // Non-admin Alice is blocked fail-closed when LMC_INTERNAL_APP_ALLOWED_HOSTS is empty
        const aliceDenied = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/resources',
            headers: { host: MAIN_HOST, origin: MAIN_ORIGIN, authorization: 'Bearer tok_alice' },
            payload: { kind: 'internal_app', name: 'Unauthorized App', project: 'General', type: 'Tool', url: upstreamUrl },
        });
        expect(aliceDenied.statusCode).toBe(403);
        expect(aliceDenied.json().error).toBe('internal_app_admin_only');

        // Allowlist unit check: explicit default ports (:443, :80) are preserved and never widen to other ports
        expect(parseInternalAppAllowedHosts('https://docs.example:443, docs.example:80, plain.example')).toEqual([
            { protocol: 'https:', hostname: 'docs.example', port: 443 },
            { hostname: 'docs.example', port: 80 },
            { hostname: 'plain.example' },
        ]);
        expect(checkInternalAppTargetAuthorization(new URL('https://docs.example:8443/'), 8443, { isAdmin: false, allowedHostsRaw: 'https://docs.example:443' }).ok).toBe(false);
        expect(checkInternalAppTargetAuthorization(new URL('https://docs.example/'), 443, { isAdmin: false, allowedHostsRaw: 'https://docs.example:443' }).ok).toBe(true);
        expect(checkInternalAppTargetAuthorization(new URL('http://docs.example:8080/'), 8080, { isAdmin: false, allowedHostsRaw: 'docs.example:80' }).ok).toBe(false);
        const parsedU = new URL(upstreamUrl);
        expect(checkInternalAppTargetAuthorization(parsedU, addr.port, { isAdmin: false, allowedHostsRaw: `127.0.0.1:${addr.port}` }).ok).toBe(true);
        expect(checkInternalAppTargetAuthorization(parsedU, addr.port, { isAdmin: false, allowedHostsRaw: '127.0.0.1:9999' }).ok).toBe(false);

        // Admin registers internal_app and updates it to produce a historical revision
        const createApp = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/resources',
            headers: { host: MAIN_HOST, origin: MAIN_ORIGIN, authorization: 'Bearer tok_admin' },
            payload: {
                kind: 'internal_app',
                name: 'Team Tool API',
                project: 'General',
                type: 'Tool',
                url: upstreamUrl,
            },
        });
        expect(createApp.statusCode).toBe(201);
        const created = createApp.json().resource;
        expect(created.upstreamUrl).toBe(`${upstreamUrl}/`);

        const patchApp = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/resource-hub/resources/${created.id}`,
            headers: { host: MAIN_HOST, origin: MAIN_ORIGIN, authorization: 'Bearer tok_admin' },
            payload: { expectedRevision: created.editRevision, name: 'Team Tool API v2', url: upstreamUrl },
        });
        expect(patchApp.statusCode).toBe(200);

        // Bob (viewer, non-editor) must NOT receive raw upstreamUrl in detail OR in /revisions snapshots!
        const bobView = await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${created.id}`,
            headers: { host: MAIN_HOST, authorization: 'Bearer tok_bob' },
        });
        expect(bobView.statusCode).toBe(200);
        expect(bobView.json().resource.upstreamUrl).toBeUndefined();

        const bobRevs = await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${created.id}/revisions`,
            headers: { host: MAIN_HOST, authorization: 'Bearer tok_bob' },
        });
        expect(bobRevs.statusCode).toBe(200);
        expect(bobRevs.json().current.url).toBe('');
        expect(bobRevs.json().revisions).toHaveLength(1);
        expect(bobRevs.json().revisions[0].url).toBe('');

        const adminRevs = await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${created.id}/revisions`,
            headers: { host: MAIN_HOST, authorization: 'Bearer tok_admin' },
        });
        expect(adminRevs.statusCode).toBe(200);
        expect(adminRevs.json().current.url).toBe(`${upstreamUrl}/`);

        // Issue ticket -> exchange cookie on app subdomain -> POST payload through proxy
        const appHost = appHostFor(created.id);
        const appOrigin = appOriginFor(created.id);
        const tk = await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${created.id}/app-ticket`,
            headers: { host: MAIN_HOST, origin: MAIN_ORIGIN, authorization: 'Bearer tok_bob' },
        });
        const lUrl = new URL(tk.json().launchUrl);
        const ex = await app.inject({ method: 'GET', url: `${lUrl.pathname}${lUrl.search}`, headers: { host: appHost } });
        const appCookie = String(ex.headers['set-cookie']).split(';')[0];

        const proxied = await app.inject({
            method: 'POST',
            url: '/api/run?k=1',
            headers: {
                host: appHost,
                origin: appOrigin,
                cookie: `${appCookie}; lmc_session=secret_should_strip; app_pref=dark`,
                'content-type': 'text/plain',
            },
            payload: 'hello-service',
        });
        expect(proxied.statusCode).toBe(200);
        expect(proxied.json()).toEqual({ ok: true, echo: 'hello-service', user: ACTORS.bob.id });
        expect(lastUpstreamRequest?.url).toBe('/api/run?k=1');
        expect(lastUpstreamRequest?.headers.cookie).toBe('app_pref=dark');
        expect(proxied.headers['set-cookie']).toBeUndefined();
        // Upstream caching headers are stripped and forced to private, no-store
        expect(proxied.headers['cache-control']).toBe('private, no-store');
        expect(proxied.headers.etag).toBeUndefined();

        // Relative upstream redirect resolves against actual request path /sub/redir -> /sub/next?ok=1
        const redir = await app.inject({
            method: 'GET',
            url: '/sub/redir',
            headers: { host: appHost, cookie: appCookie },
        });
        expect(redir.statusCode).toBe(302);
        expect(redir.headers.location).toBe(`${appOrigin}/sub/next?ok=1`);
        expect(redir.headers['set-cookie']).toBeUndefined();
    });

    it('keeps shared content-addressed bundles alive across overlapping and expired-then-reuploaded pending tokens, and gates session bundle upload scope', async () => {
        const cleaned: string[] = [];
        const pending = createPendingBundleUploadStore((bid) => cleaned.push(bid));
        const meta = { bundleId: 'b_same_sha', sha256: 'abc', size: 100, entryFile: 'index.html', fileCount: 1, filename: 'a.zip' };
        const t1 = pending.register('acct_alice', meta, 1_000);
        const t2 = pending.register('acct_bob', meta, 100_000);
        // Expire t1 (1_000 + 15min = 901_000) while t2 (1_000_000) is still live
        expect(pending.consume(t1.token, 'acct_alice', 950_000)).toBeNull();
        expect(cleaned).toEqual([]);
        // Now re-upload the SAME bundleId AFTER t2 has also expired (t=1_200_000): register must NOT delete the newly saved bundle!
        const t3 = pending.register('acct_alice', meta, 1_200_000);
        expect(cleaned).toEqual([]);
        expect(pending.consume(t3.token, 'acct_alice', 1_205_000)?.bundleId).toBe('b_same_sha');
        // After t3 is consumed, expiring another bundleId cleans it up
        const meta2 = { ...meta, bundleId: 'b_other_sha' };
        const t4 = pending.register('acct_alice', meta2, 2_000_000);
        expect(pending.consume(t4.token, 'acct_alice', 3_000_000)).toBeNull();
        expect(cleaned).toEqual(['b_other_sha']);

        // RuntimeScope session token allows POST /bundles/upload strictly for its own sessionId (and rejects group/quick-ask/mismatch)
        const ownScope = { sessionId: 'sess_1', machineId: 'mach_1' };
        expect(await allowsRuntimeHttp(ownScope, 'POST', '/v1/lmc/resource-hub/bundles/upload', undefined, new URLSearchParams('sessionId=sess_1'))).toBe(true);
        expect(await allowsRuntimeHttp(ownScope, 'POST', '/v1/lmc/resource-hub/bundles/upload', undefined, new URLSearchParams('sessionId=sess_other'))).toBe(false);
        expect(await allowsRuntimeHttp(ownScope, 'POST', '/v1/lmc/resource-hub/bundles/upload', undefined, new URLSearchParams())).toBe(false);
        expect(await allowsRuntimeHttp({ ...ownScope, botMode: 'group' }, 'POST', '/v1/lmc/resource-hub/bundles/upload', undefined, new URLSearchParams('sessionId=sess_1'))).toBe(false);
        expect(await allowsRuntimeHttp({ ...ownScope, quickAsk: true }, 'POST', '/v1/lmc/resource-hub/bundles/upload', undefined, new URLSearchParams('sessionId=sess_1'))).toBe(false);
    });

    it('supports resource comments with ACL-filtered @mentions and fails closed when member lookup errors', async () => {
        const createRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/resource-hub/resources',
            headers: { host: MAIN_HOST, origin: MAIN_ORIGIN, authorization: 'Bearer tok_alice' },
            payload: {
                kind: 'link',
                name: 'Private Spec',
                project: 'General',
                type: 'Link',
                url: 'https://docs.example.com/spec',
                inheritPermissions: false,
                permissions: {
                    read: 'selected',
                    download: 'readers',
                    readers: [ACTORS.bob.id],
                    downloaders: [],
                    readGroups: [],
                    downloadGroups: [],
                },
            },
        });
        expect(createRes.statusCode).toBe(201);
        const rid = createRes.json().resource.id;

        // Carol (no read ACL) cannot list or comment
        const carolList = await app.inject({
            method: 'GET',
            url: `/v1/lmc/resource-hub/resources/${rid}/comments`,
            headers: { host: MAIN_HOST, authorization: 'Bearer tok_carol' },
        });
        expect(carolList.statusCode).toBe(404);

        // Bob comments mentioning Alice AND unauthorized Carol -> Carol is stripped fail-closed!
        const postCmt = await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${rid}/comments`,
            headers: { host: MAIN_HOST, origin: MAIN_ORIGIN, authorization: 'Bearer tok_bob' },
            payload: {
                body: 'Looks good @Alice',
                mentionAccountIds: [ACTORS.alice.id, ACTORS.carol.id],
            },
        });
        expect(postCmt.statusCode).toBe(201);
        const cmt = postCmt.json().comment;
        expect(cmt.mentions).toEqual([{ id: ACTORS.alice.id, displayName: 'Alice' }]);
        expect(commentEvents).toHaveLength(1);
        expect(commentEvents[0].recipientAccountIds).toEqual([ACTORS.alice.id]);

        // When member lookup throws, comment fails closed: zero mentions and zero notifications!
        failMembersLookup = true;
        const postDuringOutage = await app.inject({
            method: 'POST',
            url: `/v1/lmc/resource-hub/resources/${rid}/comments`,
            headers: { host: MAIN_HOST, origin: MAIN_ORIGIN, authorization: 'Bearer tok_bob' },
            payload: {
                body: 'Outage comment @Carol',
                mentionAccountIds: [ACTORS.carol.id, ACTORS.alice.id],
            },
        });
        expect(postDuringOutage.statusCode).toBe(201);
        expect(postDuringOutage.json().comment.mentions).toEqual([]);
        expect(commentEvents).toHaveLength(1);
        failMembersLookup = false;

        // Alice (resource creator) can delete Bob's comment
        const del = await app.inject({
            method: 'DELETE',
            url: `/v1/lmc/resource-hub/resources/${rid}/comments/${cmt.id}`,
            headers: { host: MAIN_HOST, origin: MAIN_ORIGIN, authorization: 'Bearer tok_alice' },
        });
        expect(del.statusCode).toBe(200);
    });

    it('authorizes single-label Docker sandbox prefix wildcards while rejecting dots, wrong ports, and broad wildcards', async () => {
        const { parseInternalAppAllowedHosts, checkInternalAppTargetAuthorization } = await import('./isolatedAppsOrigin');
        const rules = parseInternalAppAllowedHosts('http://yulor-app-*:8080, *, a*, bad.host-*');
        expect(rules).toEqual([{ protocol: 'http:', hostnamePrefix: 'yulor-app-', port: 8080 }]);

        const allow = checkInternalAppTargetAuthorization(new URL('http://yulor-app-demo-1:8080'), 8080, {
            isAdmin: false,
            allowedHostsRaw: 'http://yulor-app-*:8080',
        });
        expect(allow.ok).toBe(true);

        const wrongPort = checkInternalAppTargetAuthorization(new URL('http://yulor-app-demo-1:9090'), 9090, {
            isAdmin: false,
            allowedHostsRaw: 'http://yulor-app-*:8080',
        });
        expect(wrongPort.ok).toBe(false);

        const dotted = checkInternalAppTargetAuthorization(new URL('http://yulor-app-demo.evil.com:8080'), 8080, {
            isAdmin: false,
            allowedHostsRaw: 'http://yulor-app-*:8080',
        });
        expect(dotted.ok).toBe(false);

        const emptySuffix = checkInternalAppTargetAuthorization(new URL('http://yulor-app-:8080'), 8080, {
            isAdmin: false,
            allowedHostsRaw: 'http://yulor-app-*:8080',
        });
        expect(emptySuffix.ok).toBe(false);
    });

    it('blocks public IPv4, public IPv6, and IPv4-mapped public addresses by default while permitting RFC1918/CGNAT/ULA intranet ranges', () => {
        for (const pubIp of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '172.32.0.1', '100.128.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8', '::ffff:0808:0808']) {
            expect(isBlockedProxyIp(pubIp)).toBe('public_ip_blocked');
        }
        expect(validateInternalAppUpstreamUrl('http://8.8.8.8:8080/').ok).toBe(false);
        expect(validateInternalAppUpstreamUrl('https://[2606:4700:4700::1111]:8443/').ok).toBe(false);

        for (const privateIp of ['10.0.0.5', '172.16.0.2', '172.24.10.3', '172.31.255.1', '192.168.20.15', '100.64.0.1', '100.64.20.10', 'fd00::1', 'fc12::abcd']) {
            expect(isBlockedProxyIp(privateIp)).toBeNull();
        }
        expect(validateInternalAppUpstreamUrl('http://192.168.20.15:8080/').ok).toBe(true);
        expect(validateInternalAppUpstreamUrl('http://100.64.20.10:8080/').ok).toBe(true);

        // Explicit opt-in allows public IPs while still blocking loopback and metadata endpoints
        expect(isBlockedProxyIp('8.8.8.8', { allowPublicIps: true })).toBeNull();
        expect(isBlockedProxyIp('127.0.0.1', { allowPublicIps: true })).toBe('loopback_blocked');
        expect(isBlockedProxyIp('169.254.169.254', { allowPublicIps: true })).toBe('link_local_metadata');
        expect(isBlockedProxyIp('::1', { allowPublicIps: true })).toBe('loopback_blocked');
    });
});
