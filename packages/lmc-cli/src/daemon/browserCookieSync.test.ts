import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import {
    browserCookieKey,
    buildCdpDeleteCookieParam,
    buildCdpSetCookieParam,
    cdpApplyBrowserCookies,
    cdpGetBrowserCookies,
    cookieSyncStatePathFor,
    isBlockedLocalCookie,
    markBrowserFreshLaunchPendingPull,
    pullBrowserCookiesFromServer,
    pushBrowserCookiesToServer,
    type SyncedBrowserCookie,
} from './browserCookieSync';

describe('browserCookieSync', () => {
    const tempDirs: string[] = [];
    const makeTempDir = (prefix: string) => {
        const dir = mkdtempSync(join(tmpdir(), prefix));
        tempDirs.push(dir);
        return dir;
    };

    afterEach(() => {
        while (tempDirs.length > 0) {
            rmSync(tempDirs.pop()!, { recursive: true, force: true });
        }
    });

    it('formats host-only __Host-* cookies via url without domain and dot-domain cookies via domain+path', () => {
        const hostOnly = buildCdpSetCookieParam({
            name: '__Host-session',
            value: 'tok_host_only',
            domain: 'portal.corp.test',
            path: '/',
            httpOnly: true,
            secure: true,
            session: true,
        }, ['yulor.corp.test']);
        expect(hostOnly).toEqual({
            name: '__Host-session',
            value: 'tok_host_only',
            httpOnly: true,
            secure: true,
            url: 'https://portal.corp.test/',
            path: '/',
        });
        expect(hostOnly).not.toHaveProperty('domain');
        expect(hostOnly).not.toHaveProperty('expires');

        // Host-only cookie at non-root `/app` preserves explicit `path` on both set and delete (no default-path `/` drift).
        const subPathHost = buildCdpSetCookieParam({
            name: 'sub_sid',
            value: 'tok_sub',
            domain: 'portal.corp.test',
            path: '/app',
            httpOnly: true,
            secure: false,
            session: true,
        }, ['yulor.corp.test']);
        expect(subPathHost).toEqual({
            name: 'sub_sid',
            value: 'tok_sub',
            httpOnly: true,
            secure: false,
            url: 'http://portal.corp.test/app',
            path: '/app',
        });
        expect(buildCdpDeleteCookieParam(browserCookieKey({ domain: 'portal.corp.test', path: '/app', name: 'sub_sid' }), ['yulor.corp.test'])).toEqual({
            name: 'sub_sid',
            value: '',
            url: 'https://portal.corp.test/app',
            path: '/app',
            secure: true,
            expires: 1,
        });

        // Invalid __Host- cookie (dot domain or non-root path or insecure) is safely dropped.
        expect(buildCdpSetCookieParam({
            name: '__Host-bad',
            value: 'x',
            domain: '.corp.test',
            path: '/',
            httpOnly: true,
            secure: true,
            session: true,
        })).toBeNull();

        const dotDomain = buildCdpSetCookieParam({
            name: 'erp_sso',
            value: 'tok_sso',
            domain: '.corp.test',
            path: '/',
            expires: 1_900_000_000,
            httpOnly: true,
            secure: true,
            session: false,
            sameSite: 'Lax',
        }, ['yulor.corp.test']);
        expect(dotDomain).toEqual({
            name: 'erp_sso',
            value: 'tok_sso',
            domain: '.corp.test',
            path: '/',
            expires: 1_900_000_000,
            httpOnly: true,
            secure: true,
            sameSite: 'Lax',
        });

        // Blocked Yulor origin & auth cookie names are refused on both set and delete.
        expect(isBlockedLocalCookie('yulor.corp.test', 'any', ['yulor.corp.test'])).toBe(true);
        expect(isBlockedLocalCookie('.corp.test', 'lmc_session', ['yulor.corp.test'])).toBe(true);
        expect(isBlockedLocalCookie('127.0.0.1', 'dev', ['yulor.corp.test'])).toBe(true);
        expect(isBlockedLocalCookie('169.254.169.254', 'meta', ['yulor.corp.test'])).toBe(true);
        expect(isBlockedLocalCookie('.corp.test', 'erp_sso', ['yulor.corp.test'])).toBe(false);

        const delHost = buildCdpDeleteCookieParam(browserCookieKey({ domain: 'portal.corp.test', path: '/', name: '__Host-session' }), ['yulor.corp.test']);
        expect(delHost).toEqual({
            name: '__Host-session',
            value: '',
            url: 'https://portal.corp.test/',
            path: '/',
            secure: true,
            expires: 1,
        });
        expect(buildCdpDeleteCookieParam(browserCookieKey({ domain: 'yulor.corp.test', path: '/', name: 'lmc_session' }), ['yulor.corp.test'])).toBeNull();
    });

    it('syncs cookies end-to-end across loopback CDP WS and HTTP vault, restores session cookies on fresh launch, propagates logouts, and never writes cookie values to sync state', async () => {
        const dir = makeTempDir('lmc-cookie-sync-');
        const statePath = join(dir, 'browser-instance.json');
        mkdirSync(dir, { recursive: true });

        // Fake loopback Chrome browser-level CDP WebSocket server.
        const nowSec = Math.floor(Date.now() / 1000);
        let chromeCookies: Array<Record<string, unknown>> = [
            {
                name: 'lmc_session',
                value: 'SECRET_YULOR_COOKIE_MUST_NOT_SYNC',
                domain: 'yulor.corp.test',
                path: '/',
                expires: nowSec + 3600,
                httpOnly: true,
                secure: true,
                session: false,
            },
            {
                name: 'erp_sso',
                value: 'SECRET_ERP_SSO_TOKEN_123',
                domain: '.corp.test',
                path: '/',
                expires: nowSec + 86400,
                httpOnly: true,
                secure: true,
                session: false,
                sameSite: 'Lax',
            },
            {
                name: '__Host-sess',
                value: 'SECRET_SESSION_COOKIE_456',
                domain: 'admin.corp.test',
                path: '/',
                expires: -1,
                httpOnly: true,
                secure: true,
                session: true,
            },
        ];
        const setCookieCalls: Array<Array<Record<string, unknown>>> = [];
        const httpSrv = createServer();
        const wss = new WebSocketServer({ server: httpSrv, path: '/devtools/browser/test-id' });
        wss.on('connection', (ws) => {
            ws.on('message', (raw) => {
                const msg = JSON.parse(String(raw)) as { id: number; method: string; params?: { cookies?: Array<Record<string, unknown>> } };
                if (msg.method === 'Storage.getCookies') {
                    ws.send(JSON.stringify({ id: msg.id, result: { cookies: chromeCookies } }));
                } else if (msg.method === 'Storage.setCookies') {
                    const batch = msg.params?.cookies ?? [];
                    setCookieCalls.push(batch);
                    for (const c of batch) {
                        const urlObj = typeof c.url === 'string' ? new URL(c.url) : null;
                        const domain = typeof c.domain === 'string' ? c.domain : (urlObj?.hostname ?? '');
                        const path = typeof c.path === 'string' ? c.path : (urlObj?.pathname || '/');
                        chromeCookies = chromeCookies.filter((ex) => !(ex.domain === domain && ex.path === path && ex.name === c.name));
                        if (typeof c.expires === 'number' && c.expires <= 1) continue;
                        chromeCookies.push({
                            name: c.name,
                            value: c.value,
                            domain,
                            path,
                            expires: typeof c.expires === 'number' ? c.expires : -1,
                            httpOnly: Boolean(c.httpOnly),
                            secure: Boolean(c.secure),
                            session: typeof c.expires !== 'number' || c.expires <= 0,
                            ...(c.sameSite ? { sameSite: c.sameSite } : {}),
                        });
                    }
                    ws.send(JSON.stringify({ id: msg.id, result: {} }));
                }
            });
        });
        await new Promise<void>((r) => httpSrv.listen(0, '127.0.0.1', () => r()));

        try {
            const port = (httpSrv.address() as AddressInfo).port;
            const wsEndpoint = `ws://127.0.0.1:${port}/devtools/browser/test-id`;

            // Non-loopback CDP endpoints are strictly rejected.
            await expect(cdpGetBrowserCookies('ws://10.0.0.5:9222/devtools/browser/x')).rejects.toThrow(/non-loopback/i);

            // In-memory mock sync server.
            let vaultRevision = 0;
            let vaultCookies: SyncedBrowserCookie[] = [];
            let vaultRemoved: string[] = [];
            const requests: Array<{ method: string; url: string; body?: any }> = [];

            const mockFetch = vi.fn(async (url: string, init?: RequestInit) => {
                const method = init?.method ?? 'GET';
                const parsedBody = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
                requests.push({ method, url, body: parsedBody });
                if (method === 'PUT') {
                    vaultRevision += 1;
                    vaultCookies = parsedBody.cookies ?? [];
                    vaultRemoved = parsedBody.deletedKeys ?? [];
                    return new Response(JSON.stringify({ revision: vaultRevision, unchanged: false, cookieCount: vaultCookies.length }), { status: 200 });
                }
                const since = new URL(url).searchParams.get('sinceRevision');
                if (since !== null && Number(since) === vaultRevision) {
                    return new Response(JSON.stringify({ unchanged: true, revision: vaultRevision }), { status: 200 });
                }
                return new Response(JSON.stringify({
                    unchanged: false,
                    revision: vaultRevision,
                    cookies: vaultCookies,
                    removedKeys: vaultRemoved,
                }), { status: 200 });
            });

            const auth = {
                authToken: 'tok_session_1',
                serverUrl: 'https://yulor.corp.test',
                machineId: 'mach_node_a',
                tokenKind: 'session' as const,
            };

            // 1. Push captures ERP + __Host- session cookie and strips Yulor's own lmc_session.
            const push1 = await pushBrowserCookiesToServer({
                accountId: 'acct_member',
                wsEndpoint,
                statePath,
                auth,
                fetchFn: mockFetch,
            });
            expect(push1).toMatchObject({ ok: true, revision: 1, cookieCount: 2 });
            expect(vaultCookies.map((c) => c.name).sort()).toEqual(['__Host-sess', 'erp_sso']);

            // Local sync state file exists with 0600 permissions and ZERO cookie values!
            const syncPath = cookieSyncStatePathFor(statePath);
            expect(existsSync(syncPath)).toBe(true);
            if (process.platform !== 'win32') {
                expect(statSync(syncPath).mode & 0o777).toBe(0o600);
            }
            const syncDisk = readFileSync(syncPath, 'utf8');
            expect(syncDisk).not.toContain('SECRET_ERP_SSO_TOKEN_123');
            expect(syncDisk).not.toContain('SECRET_SESSION_COOKIE_456');
            expect(syncDisk).not.toContain('SECRET_YULOR_COOKIE_MUST_NOT_SYNC');

            // 2. Hash dedup skips redundant push when nothing changed.
            const callsBeforeDup = mockFetch.mock.calls.length;
            const push2 = await pushBrowserCookiesToServer({
                accountId: 'acct_member',
                wsEndpoint,
                statePath,
                auth,
                fetchFn: mockFetch,
            });
            expect(push2).toMatchObject({ ok: true, skipped: true, unchanged: true });
            expect(mockFetch.mock.calls.length).toBe(callsBeforeDup);

            // 3. Simulate Chrome idle exit dropping session-only `__Host-sess` -> fresh launch pull restores ONLY the missing session cookie!
            chromeCookies = chromeCookies.filter((c) => c.name !== '__Host-sess');
            setCookieCalls.length = 0;
            const pullFresh = await pullBrowserCookiesFromServer({
                accountId: 'acct_member',
                wsEndpoint,
                statePath,
                auth,
                isFreshLaunch: true,
                fetchFn: mockFetch,
            });
            expect(pullFresh).toMatchObject({ ok: true, unchanged: false, revision: 1, appliedCount: 1, removedCount: 0 });
            expect(chromeCookies.some((c) => c.name === '__Host-sess' && c.value === 'SECRET_SESSION_COOKIE_456')).toBe(true);

            // 4. Logout on Node A deletes `erp_sso` -> push sends deletedKeys -> Node B pull deletes `erp_sso` via CDP!
            chromeCookies = chromeCookies.filter((c) => c.name !== 'erp_sso');
            const pushLogout = await pushBrowserCookiesToServer({
                accountId: 'acct_member',
                wsEndpoint,
                statePath,
                auth,
                fetchFn: mockFetch,
            });
            expect(pushLogout).toMatchObject({ ok: true, revision: 2 });
            expect(vaultRemoved).toEqual([browserCookieKey({ domain: '.corp.test', path: '/', name: 'erp_sso' })]);

            // Node B still has `erp_sso` locally with fresh statePath (never synced).
            const nodeBState = join(makeTempDir('lmc-cookie-nodeb-'), 'browser-instance.json');
            chromeCookies.push({
                name: 'erp_sso',
                value: 'OLD_ERP_TOKEN',
                domain: '.corp.test',
                path: '/',
                expires: nowSec + 86400,
                httpOnly: true,
                secure: true,
                session: false,
            });
            const pullNodeB = await pullBrowserCookiesFromServer({
                accountId: 'acct_member',
                wsEndpoint,
                statePath: nodeBState,
                auth: { ...auth, machineId: 'mach_win' },
                isFreshLaunch: true,
                fetchFn: mockFetch,
            });
            expect(pullNodeB).toMatchObject({ ok: true, revision: 2, removedCount: 1 });
            expect(chromeCookies.some((c) => c.name === 'erp_sso')).toBe(false);

            // 5. Graceful degradation when older server returns 404.
            const res404 = await pullBrowserCookiesFromServer({
                accountId: 'acct_member',
                wsEndpoint,
                statePath: join(makeTempDir('lmc-cookie-404-'), 'browser-instance.json'),
                auth,
                isFreshLaunch: true,
                fetchFn: async () => new Response('Not Found', { status: 404 }),
            });
            expect(res404).toMatchObject({ ok: false, unsupported: true });

            // 6. Direct cdpApplyBrowserCookies sanity.
            const directApply = await cdpApplyBrowserCookies(wsEndpoint, {
                cookies: [{
                    name: 'extra',
                    value: 'ok',
                    domain: 'app.corp.test',
                    path: '/',
                    httpOnly: false,
                    secure: true,
                    session: true,
                }],
                blockedHostnames: ['yulor.corp.test'],
            });
            expect(directApply).toEqual({ appliedCount: 1, removedCount: 0 });
        } finally {
            wss.close();
            await new Promise<void>((r) => httpSrv.close(() => r()));
        }
    });

    it('blocks pushes after failed fresh-launch pull, triggers forced pull on stale merged push, and ignores naturally expired cookies for tombstones', async () => {
        const dir = makeTempDir('lmc-cookie-guards-');
        const statePath = join(dir, 'browser-instance.json');
        mkdirSync(dir, { recursive: true });
        const wsEndpoint = 'ws://127.0.0.1:49999/devtools/browser/fake';
        const auth = { authToken: 'tok_s', serverUrl: 'https://yulor.corp.test', machineId: 'mach_node_a', tokenKind: 'session' as const };
        const t0 = 1_800_000_000_000;
        const t0Sec = Math.floor(t0 / 1000);

        // 1. Seed initial synced state (rev 1) with persistent cookie expiring at t0Sec+60 and session cookie.
        let localCookies: SyncedBrowserCookie[] = [
            { name: 'short_exp', value: 'v1', domain: '.exp.test', path: '/', expires: t0Sec + 60, httpOnly: true, secure: true, session: false },
            { name: 'sess_1', value: 's1', domain: 'app.test', path: '/app', httpOnly: true, secure: true, session: true },
        ];
        const putBodies: any[] = [];
        const initPush = await pushBrowserCookiesToServer({
            accountId: 'acct_1',
            wsEndpoint,
            statePath,
            auth,
            nowMs: t0,
            cdpGetCookies: async () => localCookies,
            fetchFn: async (_url, init) => {
                putBodies.push(JSON.parse(String(init?.body)));
                return new Response(JSON.stringify({ revision: 1, unchanged: false, cookieCount: 2 }), { status: 200 });
            },
        });
        expect(initPush).toMatchObject({ ok: true, revision: 1 });

        // 2. Simulate fresh launch where Chrome lost `sess_1`, and initial pull FAILS (503).
        // Subsequent push MUST retry pull and ABORT without sending any PUT tombstones!
        markBrowserFreshLaunchPendingPull(statePath);
        localCookies = localCookies.filter((c) => c.name !== 'sess_1');
        let putCalledWhileUnpulled = false;
        const blockedPush = await pushBrowserCookiesToServer({
            accountId: 'acct_1',
            wsEndpoint,
            statePath,
            auth,
            nowMs: t0 + 1000,
            cdpGetCookies: async () => localCookies,
            fetchFn: async (_url, init) => {
                if (init?.method === 'PUT') putCalledWhileUnpulled = true;
                return new Response('Service Unavailable', { status: 503 });
            },
        });
        expect(blockedPush).toMatchObject({ ok: false, skipped: true });
        expect(putCalledWhileUnpulled).toBe(false);

        // Once pull succeeds, `needsInitialPull` clears cleanly.
        const appliedBatches: Array<{ cookies: readonly SyncedBrowserCookie[]; removedKeys?: readonly string[] }> = [];
        const recoveredPull = await pullBrowserCookiesFromServer({
            accountId: 'acct_1',
            wsEndpoint,
            statePath,
            auth,
            isFreshLaunch: true,
            nowMs: t0 + 2000,
            cdpGetCookies: async () => localCookies,
            cdpApplyCookies: async (_ws, o) => {
                appliedBatches.push({ cookies: o.cookies, removedKeys: o.removedKeys });
                localCookies = [...localCookies, ...o.cookies];
                return { appliedCount: o.cookies.length, removedCount: o.removedKeys?.length ?? 0 };
            },
            fetchFn: async () => new Response(JSON.stringify({
                unchanged: false,
                revision: 1,
                cookies: [
                    { name: 'short_exp', value: 'v1', domain: '.exp.test', path: '/', expires: t0Sec + 60, httpOnly: true, secure: true, session: false },
                    { name: 'sess_1', value: 's1', domain: 'app.test', path: '/app', httpOnly: true, secure: true, session: true },
                ],
                removedKeys: [],
            }), { status: 200 }),
        });
        expect(recoveredPull).toMatchObject({ ok: true, appliedCount: 1 });

        // 3. Natural expiry at t0Sec+120: `short_exp` disappears from Chrome -> push MUST NOT include it in deletedKeys!
        // Also simulate server returning `merged: true, revision: 3` -> client MUST immediately force-pull (bypassing 60s throttle)
        // and apply remote logout tombstone for `sess_1`!
        localCookies = localCookies.filter((c) => c.name !== 'short_exp');
        localCookies.push({ name: 'new_local', value: 'nl1', domain: '.new.test', path: '/', expires: t0Sec + 3600, httpOnly: true, secure: true, session: false });
        let forcedPullCount = 0;
        let lastPutPayload: any = null;
        const mergedPush = await pushBrowserCookiesToServer({
            accountId: 'acct_1',
            wsEndpoint,
            statePath,
            auth,
            nowMs: t0 + 120_000,
            cdpGetCookies: async () => localCookies,
            cdpApplyCookies: async (_ws, o) => {
                const rem = new Set(o.removedKeys ?? []);
                localCookies = localCookies.filter((c) => !rem.has(browserCookieKey(c)));
                return { appliedCount: o.cookies.length, removedCount: rem.size };
            },
            fetchFn: async (_url, init) => {
                if (init?.method === 'PUT') {
                    lastPutPayload = JSON.parse(String(init.body));
                    return new Response(JSON.stringify({ revision: 3, unchanged: false, merged: true, cookieCount: 1 }), { status: 200 });
                }
                forcedPullCount += 1;
                return new Response(JSON.stringify({
                    unchanged: false,
                    revision: 3,
                    cookies: [
                        { name: 'new_local', value: 'nl1', domain: '.new.test', path: '/', expires: t0Sec + 3600, httpOnly: true, secure: true, session: false },
                    ],
                    removedKeys: [browserCookieKey({ domain: 'app.test', path: '/app', name: 'sess_1' })],
                }), { status: 200 });
            },
        });
        expect(mergedPush).toMatchObject({ ok: true, revision: 3 });
        expect(lastPutPayload.deletedKeys).toBeUndefined();
        expect(forcedPullCount).toBe(1);
        expect(localCookies.some((c) => c.name === 'sess_1')).toBe(false);
        const finalSyncState = JSON.parse(readFileSync(cookieSyncStatePathFor(statePath), 'utf8'));
        expect(finalSyncState.lastSyncedRevision).toBe(3);
        expect(finalSyncState.needsInitialPull).toBe(false);
    });
});
