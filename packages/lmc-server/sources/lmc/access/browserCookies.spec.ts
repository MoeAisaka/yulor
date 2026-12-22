import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    browserCookieKey,
    browserCookieStore,
    isBlockedCookie,
    isBlockedCookieDomain,
    SESSION_COOKIE_TTL_SEC,
    TOMBSTONE_TTL_MS,
} from './browserCookies';
import { registerBrowserCookieRoutes } from './browserCookieRoutes';
import { allowsRuntimeHttp } from './runtimeScope';
import type { AccountRole } from './policy';

const TEST_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const ORIGIN = 'https://yulor.example.com';

let dataDir = '';
const prevDataDir = process.env.DATA_DIR;
const prevMasterKey = process.env.LMC_MASTER_KEY;

beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'lmc-browser-cookies-'));
    process.env.DATA_DIR = dataDir;
    process.env.LMC_MASTER_KEY = TEST_MASTER_KEY;
});

afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    if (prevMasterKey === undefined) delete process.env.LMC_MASTER_KEY;
    else process.env.LMC_MASTER_KEY = prevMasterKey;
});

describe('browserCookieStore', () => {
    it('seals cookies with per-account AES-256-GCM AAD, 0600 permissions, and refuses cross-account decryption', () => {
        const nowMs = 1_800_000_000_000;
        const nowSec = Math.floor(nowMs / 1000);
        const put = browserCookieStore.putBrowserCookies('acct_alice', {
            sourceMachineId: 'mach_node_a',
            cookies: [
                {
                    name: 'sid',
                    value: 'super-secret-cookie-value',
                    domain: '.erp.example.com',
                    path: '/',
                    expires: nowSec + 3600,
                    httpOnly: true,
                    secure: true,
                    session: false,
                    sameSite: 'Lax',
                },
                {
                    name: '__Host-token',
                    value: 'host-only-session-secret',
                    domain: 'portal.internal.test',
                    path: '/',
                    httpOnly: true,
                    secure: true,
                    session: true,
                },
            ],
        }, { blockedHostnames: ['yulor.example.com'], nowMs });

        expect(put.revision).toBe(1);
        expect(put.unchanged).toBe(false);
        expect(put.cookieCount).toBe(2);
        expect(put.domainCount).toBe(2);

        const vaultPath = join(dataDir, 'lmc-browser-cookies', 'acct_alice.json');
        expect(existsSync(vaultPath)).toBe(true);
        if (process.platform !== 'win32') {
            expect(statSync(vaultPath).mode & 0o777).toBe(0o600);
        }
        const rawDisk = readFileSync(vaultPath, 'utf8');
        expect(rawDisk).not.toContain('super-secret-cookie-value');
        expect(rawDisk).not.toContain('host-only-session-secret');

        // Tampering ciphertext onto another account must fail AAD verification (returns empty, never leaks).
        const parsed = JSON.parse(rawDisk);
        writeFileSync(
            join(dataDir, 'lmc-browser-cookies', 'acct_bob.json'),
            JSON.stringify({ ...parsed, accountId: 'acct_bob' }),
            'utf8',
        );
        const bobRead = browserCookieStore.getBrowserCookies('acct_bob', { nowMs });
        expect(bobRead.cookies).toEqual([]);

        // Legitimate owner read returns both persistent and session cookies.
        const aliceRead = browserCookieStore.getBrowserCookies('acct_alice', { nowMs });
        expect(aliceRead.unchanged).toBe(false);
        expect(aliceRead.revision).toBe(1);
        expect(aliceRead.cookies).toHaveLength(2);
        expect(aliceRead.cookies?.find((c) => c.name === '__Host-token')?.session).toBe(true);

        // Exact matching sinceRevision returns unchanged without payload.
        const unchanged = browserCookieStore.getBrowserCookies('acct_alice', { sinceRevision: 1, nowMs });
        expect(unchanged.unchanged).toBe(true);
        expect(unchanged.cookies).toBeUndefined();

        // Higher sinceRevision (e.g. after vault wipe/recreate) returns full payload to resync.
        const higherRev = browserCookieStore.getBrowserCookies('acct_alice', { sinceRevision: 5, nowMs });
        expect(higherRev.unchanged).toBe(false);
        expect(higherRev.cookies).toHaveLength(2);
    });

    it('blocks Yulor origin, reserved Yulor cookie names, loopback, IPv4-mapped loopback, and metadata domains while allowing corporate sibling/parent business cookies', () => {
        const blocked = ['yulor.corp.test'];
        expect(isBlockedCookieDomain('yulor.corp.test', blocked)).toBe(true);
        expect(isBlockedCookieDomain('.yulor.corp.test', blocked)).toBe(true);
        expect(isBlockedCookieDomain('sub.yulor.corp.test', blocked)).toBe(true);
        expect(isBlockedCookieDomain('localhost', blocked)).toBe(true);
        expect(isBlockedCookieDomain('app.localhost', blocked)).toBe(true);
        expect(isBlockedCookieDomain('127.0.0.1', blocked)).toBe(true);
        expect(isBlockedCookieDomain('127.10.0.1', blocked)).toBe(true);
        expect(isBlockedCookieDomain('::1', blocked)).toBe(true);
        expect(isBlockedCookieDomain('::ffff:127.0.0.1', blocked)).toBe(true);
        expect(isBlockedCookieDomain('169.254.169.254', blocked)).toBe(true);
        expect(isBlockedCookieDomain('metadata.google.internal', blocked)).toBe(true);

        // Yulor auth cookie names are blocked everywhere (including corporate parent domain).
        expect(isBlockedCookie('.corp.test', 'lmc_session', blocked)).toBe(true);
        expect(isBlockedCookie('.corp.test', 'lmc_dingtalk_nonce', blocked)).toBe(true);
        expect(isBlockedCookie('.corp.test', 'lmc_custom', blocked)).toBe(true);
        expect(isBlockedCookie('.corp.test', '__Host-yulor_token', blocked)).toBe(true);

        // Corporate business SSO cookies on `.corp.test` and internal LAN portals remain allowed!
        expect(isBlockedCookie('.corp.test', 'PHPSESSID', blocked)).toBe(false);
        expect(isBlockedCookie('10.20.30.40', 'portal_token', blocked)).toBe(false);

        const nowMs = 1_800_000_000_000;
        const nowSec = Math.floor(nowMs / 1000);
        const put = browserCookieStore.putBrowserCookies('acct_filter', {
            sourceMachineId: 'mach_1',
            cookies: [
                { name: 'lmc_session', value: 'x', domain: 'yulor.corp.test', path: '/', expires: nowSec + 3600, httpOnly: true, secure: true, session: false },
                { name: 'lmc_session', value: 'x', domain: '.corp.test', path: '/', expires: nowSec + 3600, httpOnly: true, secure: true, session: false },
                { name: 'local', value: 'x', domain: '127.0.0.1', path: '/', expires: nowSec + 3600, httpOnly: false, secure: false, session: false },
                { name: 'meta', value: 'x', domain: '169.254.169.254', path: '/', expires: nowSec + 3600, httpOnly: false, secure: false, session: false },
                { name: 'expired', value: 'x', domain: '.corp.test', path: '/', expires: nowSec - 10, httpOnly: false, secure: false, session: false },
                { name: 'erp_sso', value: 'ok', domain: '.corp.test', path: '/', expires: nowSec + 3600, httpOnly: true, secure: true, session: false },
                { name: 'portal_sid', value: 'lan-ok', domain: '10.20.30.40', path: '/', expires: nowSec + 3600, httpOnly: true, secure: false, session: false },
            ],
        }, { blockedHostnames: blocked, nowMs });
        expect(put.cookieCount).toBe(2);
        const got = browserCookieStore.getBrowserCookies('acct_filter', { blockedHostnames: blocked, nowMs });
        expect(got.cookies?.map((c) => c.name).sort()).toEqual(['erp_sso', 'portal_sid']);
    });

    it('enforces 24h TTL on session cookies, merges concurrent stale-base pushes, and propagates logout tombstones', () => {
        const t0 = 1_800_000_000_000;
        const t0Sec = Math.floor(t0 / 1000);

        // Node A pushes persistent cookie A + session cookie S.
        const r1 = browserCookieStore.putBrowserCookies('acct_merge', {
            sourceMachineId: 'mach_A',
            cookies: [
                { name: 'site_a', value: 'va1', domain: '.a.test', path: '/', expires: t0Sec + 86400 * 7, httpOnly: true, secure: true, session: false },
                { name: 'sess_s', value: 'vs1', domain: 's.test', path: '/', httpOnly: true, secure: true, session: true },
            ],
        }, { nowMs: t0 });
        expect(r1.revision).toBe(1);

        // Dedup: identical push does not bump revision.
        const r1Dup = browserCookieStore.putBrowserCookies('acct_merge', {
            baseRevision: 1,
            sourceMachineId: 'mach_A',
            cookies: [
                { name: 'site_a', value: 'va1', domain: '.a.test', path: '/', expires: t0Sec + 86400 * 7, httpOnly: true, secure: true, session: false },
                { name: 'sess_s', value: 'vs1', domain: 's.test', path: '/', httpOnly: true, secure: true, session: true },
            ],
        }, { nowMs: t0 + 1000 });
        expect(r1Dup.unchanged).toBe(true);
        expect(r1Dup.revision).toBe(1);

        // Node B (never synced, baseRevision omitted / 0) pushes cookie B -> must MERGE with A + S instead of wiping!
        const r2 = browserCookieStore.putBrowserCookies('acct_merge', {
            baseRevision: 0,
            sourceMachineId: 'mach_B',
            cookies: [
                { name: 'site_b', value: 'vb1', domain: '.b.test', path: '/', expires: t0Sec + 86400 * 7, httpOnly: true, secure: true, session: false },
            ],
        }, { nowMs: t0 + 2000 });
        expect(r2.revision).toBe(2);
        expect(r2.cookieCount).toBe(3);

        // Node A (synced at rev 2) logs out of site_a -> sends deletedKeys.
        const keyA = browserCookieKey({ domain: '.a.test', path: '/', name: 'site_a' });
        const r3 = browserCookieStore.putBrowserCookies('acct_merge', {
            baseRevision: 2,
            sourceMachineId: 'mach_A',
            cookies: [
                { name: 'site_b', value: 'vb1', domain: '.b.test', path: '/', expires: t0Sec + 86400 * 7, httpOnly: true, secure: true, session: false },
                { name: 'sess_s', value: 'vs1', domain: 's.test', path: '/', httpOnly: true, secure: true, session: true },
            ],
            deletedKeys: [keyA],
        }, { nowMs: t0 + 3000 });
        expect(r3.revision).toBe(3);
        const afterLogout = browserCookieStore.getBrowserCookies('acct_merge', { nowMs: t0 + 4000 });
        expect(afterLogout.cookies?.map((c) => c.name).sort()).toEqual(['sess_s', 'site_b']);
        expect(afterLogout.removedKeys).toEqual([keyA]);

        // After 25 hours, session cookie S expires while persistent site_b stays live.
        const after25h = browserCookieStore.getBrowserCookies('acct_merge', {
            nowMs: t0 + (SESSION_COOKIE_TTL_SEC + 3600) * 1000,
        });
        expect(after25h.cookies?.map((c) => c.name)).toEqual(['site_b']);

        // After 15 days, tombstone expires cleanly.
        const after15d = browserCookieStore.getBrowserCookies('acct_merge', {
            nowMs: t0 + TOMBSTONE_TTL_MS + 86_400_000,
        });
        expect(after15d.removedKeys).toEqual([]);
    });

    it('prevents stale nodes from overriding newer logins or resurrecting logouts, refreshes active session TTL, keeps DELETE monotonic, and fails closed on corrupt vault PUT', () => {
        const t0 = 1_800_000_000_000;
        const t0Sec = Math.floor(t0 / 1000);

        // Rev 1: Node A logs in to site_a and site_b, plus active session cookie.
        const r1 = browserCookieStore.putBrowserCookies('acct_stale', {
            sourceMachineId: 'mach_node_a',
            cookies: [
                { name: 'site_a', value: 'old_a', domain: '.a.test', path: '/', expires: t0Sec + 86400 * 7, httpOnly: true, secure: true, session: false },
                { name: 'site_b', value: 'old_b', domain: '.b.test', path: '/', expires: t0Sec + 86400 * 7, httpOnly: true, secure: true, session: false },
                { name: 'sess_live', value: 's1', domain: 'app.test', path: '/', httpOnly: true, secure: true, session: true },
            ],
        }, { nowMs: t0 });
        expect(r1.revision).toBe(1);

        // Rev 2: Node B (synced at rev 1) renews site_a -> new_a, logs out of site_b.
        const keyB = browserCookieKey({ domain: '.b.test', path: '/', name: 'site_b' });
        const r2 = browserCookieStore.putBrowserCookies('acct_stale', {
            baseRevision: 1,
            sourceMachineId: 'mach_node_b',
            cookies: [
                { name: 'site_a', value: 'new_a', domain: '.a.test', path: '/', expires: t0Sec + 86400 * 7, httpOnly: true, secure: true, session: false },
                { name: 'sess_live', value: 's1', domain: 'app.test', path: '/', httpOnly: true, secure: true, session: true },
            ],
            deletedKeys: [keyB],
        }, { nowMs: t0 + 1000 });
        expect(r2.revision).toBe(2);

        // Stale Node A (still at baseRevision 1) pushes old_a + old_b + new site_c.
        // MUST NOT overwrite new_a, MUST NOT resurrect site_b, MUST keep site_c and return merged: true!
        const r3 = browserCookieStore.putBrowserCookies('acct_stale', {
            baseRevision: 1,
            sourceMachineId: 'mach_node_a',
            cookies: [
                { name: 'site_a', value: 'old_a', domain: '.a.test', path: '/', expires: t0Sec + 86400 * 7, httpOnly: true, secure: true, session: false },
                { name: 'site_b', value: 'old_b', domain: '.b.test', path: '/', expires: t0Sec + 86400 * 7, httpOnly: true, secure: true, session: false },
                { name: 'site_c', value: 'vc1', domain: '.c.test', path: '/', expires: t0Sec + 86400 * 7, httpOnly: true, secure: true, session: false },
                { name: 'sess_live', value: 's1', domain: 'app.test', path: '/', httpOnly: true, secure: true, session: true },
            ],
        }, { nowMs: t0 + 2000 });
        expect(r3.merged).toBe(true);
        expect(r3.revision).toBe(3);

        const afterStale = browserCookieStore.getBrowserCookies('acct_stale', { nowMs: t0 + 3000 });
        expect(afterStale.cookies?.find((c) => c.name === 'site_a')?.value).toBe('new_a');
        expect(afterStale.cookies?.find((c) => c.name === 'site_b')).toBeUndefined();
        expect(afterStale.cookies?.find((c) => c.name === 'site_c')?.value).toBe('vc1');
        expect(afterStale.removedKeys).toEqual([keyB]);

        // Active session cookie re-pushed at +12h without capturedAt (matching real Agent) refreshes TTL in place (survives at +30h!) without bumping revision.
        const refreshPush = browserCookieStore.putBrowserCookies('acct_stale', {
            baseRevision: 3,
            sourceMachineId: 'mach_node_b',
            cookies: afterStale.cookies!.map(({ changedRev: _cr, capturedAt: _ca, ...rest }) => rest),
        }, { nowMs: t0 + 12 * 3600 * 1000 });
        expect(refreshPush.unchanged).toBe(true);
        expect(refreshPush.revision).toBe(3);
        const at30h = browserCookieStore.getBrowserCookies('acct_stale', { nowMs: t0 + 30 * 3600 * 1000 });
        expect(at30h.cookies?.some((c) => c.name === 'sess_live')).toBe(true);

        // DELETE wipe bumps revision monotonically (rev 4) and tombstones all previously stored cookies.
        const wiped = browserCookieStore.deleteBrowserCookies('acct_stale', { nowMs: t0 + 31 * 3600 * 1000 });
        expect(wiped).toEqual({ deleted: true, revision: 4 });
        const afterWipe = browserCookieStore.getBrowserCookies('acct_stale', { nowMs: t0 + 31 * 3600 * 1000 });
        expect(afterWipe.revision).toBe(4);
        expect(afterWipe.cookies).toEqual([]);
        expect(afterWipe.removedKeys?.length).toBeGreaterThanOrEqual(3);

        // A stale node (baseRevision 3) pushing after DELETE wipe cannot undo the wipe!
        const postWipeStale = browserCookieStore.putBrowserCookies('acct_stale', {
            baseRevision: 3,
            sourceMachineId: 'mach_node_a',
            cookies: [
                { name: 'site_a', value: 'new_a', domain: '.a.test', path: '/', expires: t0Sec + 86400 * 7, httpOnly: true, secure: true, session: false },
            ],
        }, { nowMs: t0 + 31 * 3600 * 1000 + 5000 });
        expect(postWipeStale.merged).toBe(true);
        expect(browserCookieStore.getBrowserCookies('acct_stale', { nowMs: t0 + 31 * 3600 * 1000 + 6000 }).cookies).toEqual([]);

        // Corrupt vault file fails closed on PUT (500 cookie_vault_corrupt) while explicit DELETE resets cleanly.
        const vaultPath = join(dataDir, 'lmc-browser-cookies', 'acct_stale.json');
        const raw = JSON.parse(readFileSync(vaultPath, 'utf8'));
        writeFileSync(vaultPath, JSON.stringify({ ...raw, sealedPayload: 'AAAA_CORRUPT_PAYLOAD_BBBBBBBBBBBBBBBBBBBBBBBB' }));
        expect(() => browserCookieStore.putBrowserCookies('acct_stale', {
            sourceMachineId: 'mach_node_a',
            cookies: [],
        })).toThrowError(expect.objectContaining({ status: 500, code: 'cookie_vault_corrupt' }));
        expect(browserCookieStore.deleteBrowserCookies('acct_stale').deleted).toBe(true);
    });
});

describe('browserCookieRoutes RBAC and isolation', () => {
    const buildApp = async () => {
        const tokens = new Map<string, { userId: string; kind: string; extras?: unknown }>([
            ['tok_member_session', { userId: 'acct_member', kind: 'session', extras: { sessionId: 's_mem', machineId: 'mach_node_a' } }],
            ['tok_member_web', { userId: 'acct_member', kind: 'web' }],
            ['tok_member_device', { userId: 'acct_member', kind: 'device' }],
            ['tok_group_bot', { userId: 'acct_admin', kind: 'session', extras: { sessionId: 's_grp', machineId: 'mach_node_a', botMode: 'group' } }],
            ['tok_coadmin_device', { userId: 'acct_coadmin', kind: 'device' }],
            ['tok_admin_device', { userId: 'acct_admin', kind: 'device' }],
            ['tok_admin_web', { userId: 'acct_admin', kind: 'web' }],
        ]);
        const accounts = new Map<string, { id: string; role: AccountRole; enabled: boolean }>([
            ['acct_member', { id: 'acct_member', role: 'member', enabled: true }],
            ['acct_other', { id: 'acct_other', role: 'member', enabled: true }],
            ['acct_disabled', { id: 'acct_disabled', role: 'member', enabled: false }],
            ['acct_coadmin', { id: 'acct_coadmin', role: 'co_admin', enabled: true }],
            ['acct_admin', { id: 'acct_admin', role: 'admin', enabled: true }],
        ]);
        const ownedMachines = new Set(['acct_admin:mach_node_a', 'acct_member:mach_personal']);

        const app = Fastify();
        registerBrowserCookieRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (tok) => tokens.get(tok) ?? null,
            loadAccount: async (id) => accounts.get(id) ?? null,
            verifyHostMachineOwnedBy: async (machineId, ownerId) => ownedMachines.has(`${ownerId}:${machineId}`),
        });
        await app.ready();
        return app;
    };

    const sampleCookie = {
        name: 'sid',
        value: 'v123',
        domain: '.erp.test',
        path: '/',
        expires: Math.floor(Date.now() / 1000) + 3600,
        httpOnly: true,
        secure: true,
        session: false,
    };

    it('rejects unauthenticated, web tokens on GET/PUT, group-bot sessions, and cross-account member/co-admin attempts', async () => {
        const app = await buildApp();
        try {
            expect((await app.inject({ method: 'GET', url: '/v1/lmc/browser-cookies/sync' })).statusCode).toBe(401);

            // Web token can NEVER read or write cookie vaults.
            expect((await app.inject({
                method: 'GET',
                url: '/v1/lmc/browser-cookies/sync',
                headers: { authorization: 'Bearer tok_member_web' },
            })).statusCode).toBe(403);
            expect((await app.inject({
                method: 'PUT',
                url: '/v1/lmc/browser-cookies/sync',
                headers: { authorization: 'Bearer tok_member_web' },
                payload: { sourceMachineId: 'm1', cookies: [sampleCookie] },
            })).statusCode).toBe(403);

            // Group-bot session is strictly denied.
            expect((await app.inject({
                method: 'GET',
                url: '/v1/lmc/browser-cookies/sync',
                headers: { authorization: 'Bearer tok_group_bot' },
            })).statusCode).toBe(403);

            // Member session cannot access another member.
            expect((await app.inject({
                method: 'GET',
                url: '/v1/lmc/browser-cookies/sync?accountId=acct_other',
                headers: { authorization: 'Bearer tok_member_session' },
            })).statusCode).toBe(403);

            // Member device or co-admin device cannot proxy another member.
            expect((await app.inject({
                method: 'GET',
                url: '/v1/lmc/browser-cookies/sync?accountId=acct_other&machineId=mach_personal',
                headers: { authorization: 'Bearer tok_member_device' },
            })).statusCode).toBe(403);
            expect((await app.inject({
                method: 'GET',
                url: '/v1/lmc/browser-cookies/sync?accountId=acct_member&machineId=mach_node_a',
                headers: { authorization: 'Bearer tok_coadmin_device' },
            })).statusCode).toBe(403);

            // Admin device requires owned machineId and enabled target account.
            expect((await app.inject({
                method: 'GET',
                url: '/v1/lmc/browser-cookies/sync?accountId=acct_member',
                headers: { authorization: 'Bearer tok_admin_device' },
            })).statusCode).toBe(400);
            expect((await app.inject({
                method: 'GET',
                url: '/v1/lmc/browser-cookies/sync?accountId=acct_member&machineId=mach_not_owned',
                headers: { authorization: 'Bearer tok_admin_device' },
            })).statusCode).toBe(403);
            expect((await app.inject({
                method: 'GET',
                url: '/v1/lmc/browser-cookies/sync?accountId=acct_disabled&machineId=mach_node_a',
                headers: { authorization: 'Bearer tok_admin_device' },
            })).statusCode).toBe(404);
        } finally {
            await app.close();
        }
    });

    it('allows member session own sync, admin host daemon cross-node sync, and web DELETE wipe', async () => {
        const app = await buildApp();
        try {
            // Member session pushes own cookies.
            const put = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/browser-cookies/sync',
                headers: { authorization: 'Bearer tok_member_session' },
                payload: { sourceMachineId: 'mach_node_a', cookies: [sampleCookie] },
            });
            expect(put.statusCode).toBe(200);
            expect(put.json().revision).toBe(1);

            // Admin host daemon on owned machine can pull & push on behalf of hosted enabled member.
            const adminGet = await app.inject({
                method: 'GET',
                url: '/v1/lmc/browser-cookies/sync?accountId=acct_member&machineId=mach_node_a',
                headers: { authorization: 'Bearer tok_admin_device' },
            });
            expect(adminGet.statusCode).toBe(200);
            expect(adminGet.json().cookies).toHaveLength(1);
            expect(adminGet.headers['cache-control']).toBe('no-store');

            // Member web token can wipe their own synced cookies, but NOT another member's.
            const deniedDel = await app.inject({
                method: 'DELETE',
                url: '/v1/lmc/browser-cookies/sync?accountId=acct_other',
                headers: { authorization: 'Bearer tok_member_web', origin: ORIGIN },
            });
            expect(deniedDel.statusCode).toBe(403);

            const ownDel = await app.inject({
                method: 'DELETE',
                url: '/v1/lmc/browser-cookies/sync',
                headers: { authorization: 'Bearer tok_member_web', origin: ORIGIN },
            });
            expect(ownDel.statusCode).toBe(200);
            expect(ownDel.json().deleted).toBe(true);

            // Admin device can wipe with owned machineId.
            const adminDel = await app.inject({
                method: 'DELETE',
                url: '/v1/lmc/browser-cookies/sync?accountId=acct_member&machineId=mach_node_a',
                headers: { authorization: 'Bearer tok_admin_device' },
            });
            expect(adminDel.statusCode).toBe(200);
            expect(adminDel.json().deleted).toBe(false);

            // Global runtimeScope gate allows personal sessions (and dm bots) but blocks group-bot sessions.
            expect(await allowsRuntimeHttp({ sessionId: 's1', machineId: 'm1' }, 'GET', '/v1/lmc/browser-cookies/sync')).toBe(true);
            expect(await allowsRuntimeHttp({ sessionId: 's1', machineId: 'm1', botMode: 'dm' }, 'PUT', '/v1/lmc/browser-cookies/sync')).toBe(true);
            expect(await allowsRuntimeHttp({ sessionId: 's1', machineId: 'm1', botMode: 'group' }, 'GET', '/v1/lmc/browser-cookies/sync')).toBe(false);
            expect(await allowsRuntimeHttp({ sessionId: 's1', machineId: 'm1', botMode: 'group' }, 'PUT', '/v1/lmc/browser-cookies/sync')).toBe(false);
        } finally {
            await app.close();
        }
    });
});
