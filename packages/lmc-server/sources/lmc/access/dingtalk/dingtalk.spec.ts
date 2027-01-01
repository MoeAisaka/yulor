import Fastify, { type FastifyInstance, type LightMyRequestResponse } from 'fastify';
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDingtalkClient, sanitizeDingtalkDisplayName } from './client';
import { dingtalkConfigView, isDingtalkBotActive, rememberDingtalkAllowedGroupName, resetDingtalkConfigCacheForTest, resolveDingtalkRuntime, updateDingtalkConfig } from './config';
import { NONCE_COOKIE, dingtalkLoginOptions, registerDingtalkRoutes, type DingtalkBotControl, type DingtalkBotStatus } from './routes';
import { CALLBACK_PATH, createDingtalkService, massOffboardingThreshold, pendingUsernameCandidates, sanitizeReturnPath, STATE_TTL_MS } from './service';
import { createDingtalkSimulator, createMemoryRepo, TEST_SECRETS } from './testkit';

const ORIGIN = 'http://192.0.2.10:4193'; // non-loopback http origin (RFC 5737 doc range) on purpose: no HTTPS requirement in this module
const CORP = 'dingTESTCORP01';
const APP_KEY = 'dingTESTAPPKEY01';
const OTHER_CORP = 'dingOTHERCORP9';

let dataDir: string;
const savedEnv = { ...process.env };

beforeAll(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'lmc-dingtalk-spec-'));
});
afterAll(() => {
    rmSync(dataDir, { recursive: true, force: true });
    process.env = savedEnv;
});
beforeEach(() => {
    process.env.DATA_DIR = dataDir;
    process.env.LMC_MASTER_KEY = 'ab'.repeat(32);
    process.env.LMC_MULTI_ACCOUNT_ENABLED = '1';
    delete process.env.DINGTALK_APP_KEY;
    delete process.env.DINGTALK_APP_SECRET;
    delete process.env.DINGTALK_CORP_ID;
    rmSync(join(dataDir, 'lmc-dingtalk.json'), { force: true });
    resetDingtalkConfigCacheForTest();
});

type Harness = Awaited<ReturnType<typeof harness>>;
const apps: FastifyInstance[] = [];
afterEach(async () => {
    while (apps.length) await apps.pop()!.close();
});

async function harness(opts: {
    enable?: boolean;
    allowPasswordLogin?: boolean;
    autoProvisionPending?: boolean;
    autoApproveByDepartment?: boolean;
    tryAutoApproveByDepartment?: (input: { accountId: string; corpId: string; userId: string; displayName: string | null }) => Promise<{ approved: boolean; roleProfileId?: string; roleProfileName?: string; matchedDeptId?: string; reason?: string }>;
    bot?: DingtalkBotControl;
} = {}) {
    const mem = createMemoryRepo();
    const sim = createDingtalkSimulator(CORP);
    const logs: string[] = [];
    const revoked: string[] = [];
    const provisioned: string[] = [];
    const service = createDingtalkService({
        repo: mem.repo,
        runtime: resolveDingtalkRuntime,
        clientFor: (credentials) => createDingtalkClient({ credentials, fetch: sim.fetch, timeoutMs: 1000 }),
        origin: ORIGIN,
        log: (m) => logs.push(m),
        onSuspended: (id) => revoked.push(id),
        isApprovalPending: (id) => mem.pending.has(id),
        onPendingProvisioned: (id) => provisioned.push(id),
        ...(opts.tryAutoApproveByDepartment ? { tryAutoApproveByDepartment: opts.tryAutoApproveByDepartment } : {}),
    });
    const app = Fastify();
    apps.push(app);
    registerDingtalkRoutes(app, {
        origin: ORIGIN,
        verifyToken: async (token) => {
            const login = mem.logins.get(mem.hash(token));
            return login && mem.accounts.get(login.accountId)?.enabled ? { userId: login.accountId, kind: login.kind } : null;
        },
        service,
        multiAccountEnabled: () => process.env.LMC_MULTI_ACCOUNT_ENABLED === '1',
        isTopDepartment: async (corp, dept) => corp === CORP && dept === '42',
        config: { view: dingtalkConfigView, update: updateDingtalkConfig },
        audit: async (e) => { mem.audits.push(e); },
        sessionCookie: (token) => `lmc_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`,
        ...(opts.bot ? { bot: opts.bot } : {}),
    });
    await app.ready();
    const responses: LightMyRequestResponse[] = [];
    const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, o: { token?: string; body?: unknown; origin?: string | null; cookie?: string } = {}) => {
        const headers: Record<string, string> = {};
        if (o.token) headers.authorization = 'Bearer ' + o.token;
        if (o.origin !== null) headers.origin = o.origin ?? ORIGIN;
        if (o.cookie) headers.cookie = o.cookie;
        if (o.body !== undefined) headers['content-type'] = 'application/json';
        const res = await app.inject({ method, url, headers, ...(o.body !== undefined ? { payload: JSON.stringify(o.body) } : {}) });
        responses.push(res);
        return res;
    };
    const admin = mem.addAccount('acct-admin', 'admin');
    const adminToken = mem.login(admin);
    if (opts.enable) {
        updateDingtalkConfig({ enabled: true, appKey: APP_KEY, corpId: CORP, appSecret: TEST_SECRETS.appSecret, ...(opts.allowPasswordLogin === false ? { allowPasswordLogin: false } : {}), ...(opts.autoProvisionPending ? { autoProvisionPending: true } : {}), ...(opts.autoApproveByDepartment ? { autoApproveByDepartment: true } : {}) }, admin);
    }
    const startLogin = async (returnPath?: string) => {
        const res = await call('POST', '/v1/lmc/dingtalk/login/start', { body: returnPath ? { returnPath } : {} });
        expect(res.statusCode).toBe(200);
        return parseStart(res);
    };
    const startBind = async (token: string, returnPath?: string) => {
        const res = await call('POST', '/v1/lmc/dingtalk/bind/start', { token, body: returnPath ? { returnPath } : {} });
        expect(res.statusCode).toBe(200);
        return parseStart(res);
    };
    const callback = async (params: Record<string, string | undefined>, nonce?: string | null) => {
        const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined) as Array<[string, string]>);
        const res = await call('GET', `${CALLBACK_PATH}?${qs}`, { origin: null, ...(nonce ? { cookie: `${NONCE_COOKIE}=${nonce}` } : {}) });
        expect(res.statusCode).toBe(200);
        const target = /url=([^"]+)"/.exec(res.body)?.[1]?.replace(/&amp;/g, '&') ?? '';
        const url = new URL(target, 'http://x.invalid');
        return { res, target, result: url.searchParams.get('dingtalk'), path: url.pathname, cookies: ([] as string[]).concat(res.headers['set-cookie'] ?? []) };
    };
    return { mem, sim, logs, revoked, provisioned, service, app, call, responses, admin, adminToken, startLogin, startBind, callback };
}

function parseStart(res: LightMyRequestResponse) {
    const authorizeUrl = new URL(res.json().authorizeUrl as string);
    const cookie = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith(NONCE_COOKIE + '='))!;
    const nonce = cookie.split(';')[0].slice(NONCE_COOKIE.length + 1);
    return { authorizeUrl, state: authorizeUrl.searchParams.get('state')!, nonce, cookie };
}

function bindMember(h: Harness, id: string, unionId: string, userId: string, corpId = CORP) {
    h.mem.addAccount(id);
    h.mem.bind(id, unionId, userId, corpId);
    h.sim.members.set(userId, { unionId });
}

function assertNoSecretLeak(h: Harness, extra: string[] = []) {
    const secretValues = [TEST_SECRETS.appSecret, TEST_SECRETS.appToken, TEST_SECRETS.userTokenPrefix, ...extra];
    const haystacks = [
        ...h.responses.map((r) => r.body + JSON.stringify(r.headers)),
        ...h.logs,
        JSON.stringify(h.mem.audits),
    ];
    for (const value of secretValues) {
        for (const text of haystacks) expect(text.includes(value), `leaked ${value.slice(0, 12)}…`).toBe(false);
    }
}

describe('feature off: zero impact', () => {
    it('every member/login endpoint answers not_enabled and the login page gets no DingTalk option', async () => {
        const h = await harness();
        const member = h.mem.addAccount('acct-m');
        const memberToken = h.mem.login(member);
        const checks: Array<[Parameters<Harness['call']>[0], string, string | undefined, unknown]> = [
            ['POST', '/v1/lmc/dingtalk/login/start', undefined, {}],
            ['GET', `${CALLBACK_PATH}?state=x&authCode=y`, undefined, undefined],
            ['GET', '/v1/lmc/dingtalk/me', memberToken, undefined],
            ['POST', '/v1/lmc/dingtalk/bind/start', memberToken, {}],
            ['DELETE', '/v1/lmc/dingtalk/me/binding', memberToken, undefined],
            ['GET', '/v1/lmc/dingtalk/bindings', h.adminToken, undefined],
            ['PUT', '/v1/lmc/dingtalk/bindings/acct-m', h.adminToken, { userId: 'u1' }],
            ['DELETE', '/v1/lmc/dingtalk/bindings/acct-m', h.adminToken, undefined],
            ['POST', '/v1/lmc/dingtalk/bindings/acct-m/restore', h.adminToken, undefined],
            ['POST', '/v1/lmc/dingtalk/sync', h.adminToken, undefined],
        ];
        for (const [method, url, token, body] of checks) {
            const res = await h.call(method, url, { token, body });
            expect(res.statusCode, `${method} ${url}`).toBe(404);
            expect(res.json().code).toBe('not_enabled');
        }
        expect(dingtalkLoginOptions(h.service, () => true)).toBeNull();
        expect(h.service.schedulerMinutes()).toBe(0);
        expect(await h.service.passwordLoginAllowed({ id: member, role: 'member' })).toBe(true);
        expect(await h.service.runMembershipSync()).toMatchObject({ skipped: true, checked: 0 });
        expect(h.sim.calls).toEqual([]);
        expect(existsSync(join(dataDir, 'lmc-dingtalk.json'))).toBe(false);
    });

    it('stays off with env presets alone, incomplete credentials, or multi-account disabled', async () => {
        process.env.DINGTALK_APP_KEY = APP_KEY;
        process.env.DINGTALK_APP_SECRET = TEST_SECRETS.appSecret;
        process.env.DINGTALK_CORP_ID = CORP;
        const h = await harness();
        expect(h.service.active()).toBe(false);
        const view = (await h.call('GET', '/v1/lmc/dingtalk/config', { token: h.adminToken })).json().config;
        expect(view).toMatchObject({ enabled: false, active: false, appKeySource: 'env', corpIdSource: 'env', appSecret: { configured: true, source: 'env' } });
        // Presets let the admin switch it on without retyping…
        expect((await h.call('PUT', '/v1/lmc/dingtalk/config', { token: h.adminToken, body: { enabled: true } })).statusCode).toBe(200);
        expect(h.service.active()).toBe(true);
        // …but without multi-account mode the whole feature fails closed.
        process.env.LMC_MULTI_ACCOUNT_ENABLED = '0';
        expect(h.service.active()).toBe(false);
        expect((await h.call('GET', '/v1/lmc/dingtalk/config', { token: h.adminToken })).statusCode).toBe(404);
    });

    it('refuses to switch on with incomplete credentials', async () => {
        const h = await harness();
        const res = await h.call('PUT', '/v1/lmc/dingtalk/config', { token: h.adminToken, body: { enabled: true, appKey: APP_KEY } });
        expect(res.statusCode).toBe(400);
        expect(res.json().code).toBe('incomplete_config');
        expect(h.service.active()).toBe(false);
    });
});

describe('admin settings: authorization and write-only secret', () => {
    it('members and anonymous callers can neither read nor write; secret is never echoed or stored in plaintext', async () => {
        const h = await harness();
        const member = h.mem.addAccount('acct-m');
        const memberToken = h.mem.login(member);
        const coAdmin = h.mem.addAccount('acct-co', 'co_admin');
        const coToken = h.mem.login(coAdmin);
        for (const token of [memberToken, coToken]) {
            expect((await h.call('GET', '/v1/lmc/dingtalk/config', { token })).statusCode).toBe(403);
            expect((await h.call('PUT', '/v1/lmc/dingtalk/config', { token, body: { enabled: false } })).statusCode).toBe(403);
        }
        expect((await h.call('GET', '/v1/lmc/dingtalk/config', {})).statusCode).toBe(401);
        expect((await h.call('PUT', '/v1/lmc/dingtalk/config', { body: { enabled: false } })).statusCode).toBe(401);
        // Strict schema: unknown fields rejected.
        expect((await h.call('PUT', '/v1/lmc/dingtalk/config', { token: h.adminToken, body: { enabled: true, appSecretPlain: 'x' } })).statusCode).toBe(400);
        // Cross-origin writes rejected.
        expect((await h.call('PUT', '/v1/lmc/dingtalk/config', { token: h.adminToken, origin: 'https://evil.example', body: { enabled: false } })).statusCode).toBe(403);

        const put = await h.call('PUT', '/v1/lmc/dingtalk/config', {
            token: h.adminToken,
            body: { enabled: true, appKey: APP_KEY, corpId: CORP, appSecret: TEST_SECRETS.appSecret, allowPasswordLogin: false, syncIntervalMinutes: 15 },
        });
        expect(put.statusCode).toBe(200);
        expect(put.json()).toMatchObject({
            callbackUrl: ORIGIN + CALLBACK_PATH,
            config: { enabled: true, active: true, allowPasswordLogin: false, appKey: APP_KEY, corpId: CORP, appSecret: { configured: true, source: 'stored' }, syncIntervalMinutes: 15 },
        });
        expect(h.service.schedulerMinutes()).toBe(15);
        const get = await h.call('GET', '/v1/lmc/dingtalk/config', { token: h.adminToken });
        expect(get.json().config.appSecret).toEqual({ configured: true, source: 'stored', updatedAt: expect.any(Number) });
        const onDisk = readFileSync(join(dataDir, 'lmc-dingtalk.json'), 'utf8');
        expect(onDisk.includes(TEST_SECRETS.appSecret)).toBe(false);
        expect(JSON.parse(onDisk).appSecretSealed).toMatch(/^[A-Za-z0-9+/=]+$/);
        const audit = h.mem.audits.find((a) => a.action === 'dingtalk.config.update')!;
        expect(audit.after).toMatchObject({ appSecret: 'replaced', enabled: true });
        // A wrong master key cannot open it: feature fails closed instead of using garbage.
        process.env.LMC_MASTER_KEY = 'cd'.repeat(32);
        expect(resolveDingtalkRuntime().active).toBe(false);
        process.env.LMC_MASTER_KEY = 'ab'.repeat(32);
        // Switching off stops the scheduler.
        await h.call('PUT', '/v1/lmc/dingtalk/config', { token: h.adminToken, body: { enabled: false } });
        expect(h.service.schedulerMinutes()).toBe(0);
        assertNoSecretLeak(h);
    });
});

describe('sign-in with DingTalk', () => {
    it('signs a bound member in with the same web login the password flow issues', async () => {
        const h = await harness({ enable: true });
        bindMember(h, 'acct-a', 'union-a', 'user-a');
        const { state, nonce, authorizeUrl, cookie } = await h.startLogin('/settings/account?tab=1');
        expect(authorizeUrl.origin + authorizeUrl.pathname).toBe('https://login.dingtalk.com/oauth2/auth');
        expect(Object.fromEntries(authorizeUrl.searchParams)).toMatchObject({
            redirect_uri: ORIGIN + CALLBACK_PATH, response_type: 'code', client_id: APP_KEY, scope: 'openid corpid', prompt: 'consent', corpId: CORP,
        });
        expect(cookie).toContain('HttpOnly');
        expect(cookie).toContain('SameSite=Lax');
        expect(cookie).not.toContain('Secure'); // http LAN origin: Secure follows the scheme
        const out = await h.callback({ authCode: h.sim.issueCode('union-a'), state }, nonce);
        expect(out.result).toBe('signed_in');
        expect(out.path).toBe('/settings/account');
        expect(out.res.headers['referrer-policy']).toBe('no-referrer');
        const session = out.cookies.find((c) => c.startsWith('lmc_session='))!;
        expect(session).toMatch(/^lmc_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000$/);
        const token = session.split(';')[0].slice('lmc_session='.length);
        expect(h.mem.logins.get(h.mem.hash(token))).toMatchObject({ accountId: 'acct-a', kind: 'web' });
        expect(h.mem.audits.some((a) => a.action === 'dingtalk.login' && a.targetId === 'acct-a')).toBe(true);
        expect(h.mem.bindings.get('acct-a')!.lastCheckedAt).not.toBeNull();
        assertNoSecretLeak(h);
    });

    it('rejects missing, forged, expired, replayed and cross-browser state', async () => {
        const h = await harness({ enable: true });
        bindMember(h, 'acct-a', 'union-a', 'user-a');
        // missing state
        expect((await h.callback({ authCode: h.sim.issueCode('union-a') }, 'n'.repeat(43))).result).toBe('state_invalid');
        // missing nonce cookie (state started in another browser)
        const s1 = await h.startLogin();
        expect((await h.callback({ authCode: h.sim.issueCode('union-a'), state: s1.state }, null)).result).toBe('state_invalid');
        // nonce from a different start
        const s2 = await h.startLogin();
        const s3 = await h.startLogin();
        expect((await h.callback({ authCode: h.sim.issueCode('union-a'), state: s2.state }, s3.nonce)).result).toBe('state_invalid');
        // forged state
        expect((await h.callback({ authCode: h.sim.issueCode('union-a'), state: 'f'.repeat(43) }, s3.nonce)).result).toBe('state_invalid');
        // replay: first use succeeds, second is refused
        const s4 = await h.startLogin();
        expect((await h.callback({ authCode: h.sim.issueCode('union-a'), state: s4.state }, s4.nonce)).result).toBe('signed_in');
        expect((await h.callback({ authCode: h.sim.issueCode('union-a'), state: s4.state }, s4.nonce)).result).toBe('state_invalid');
        // expired (TTL is 10 minutes)
        expect(STATE_TTL_MS).toBe(600_000);
        const s5 = await h.startLogin();
        for (const row of h.mem.states.values()) row.expiresAt = new Date(Date.now() - 1);
        expect((await h.callback({ authCode: h.sim.issueCode('union-a'), state: s5.state }, s5.nonce)).result).toBe('state_invalid');
        // the user pressed "deny" on DingTalk
        const s6 = await h.startLogin();
        expect((await h.callback({ error: 'access_denied', state: s6.state }, s6.nonce)).result).toBe('cancelled');
        expect([...h.mem.logins.values()].filter((l) => l.accountId === 'acct-a')).toHaveLength(1);
    });

    it('rejects another organisation and a missing corpId', async () => {
        const h = await harness({ enable: true });
        bindMember(h, 'acct-a', 'union-a', 'user-a');
        const s1 = await h.startLogin();
        expect((await h.callback({ authCode: h.sim.issueCode('union-a', OTHER_CORP), state: s1.state }, s1.nonce)).result).toBe('corp_mismatch');
        const s2 = await h.startLogin();
        expect((await h.callback({ authCode: h.sim.issueCode('union-a', null), state: s2.state }, s2.nonce)).result).toBe('corp_mismatch');
        expect([...h.mem.logins.values()].some((l) => l.accountId === 'acct-a')).toBe(false);
    });

    it('tells an unbound identity to bind first without revealing whether any account exists', async () => {
        const h = await harness({ enable: true });
        h.mem.addAccount('acct-x');
        h.sim.members.set('user-x', { unionId: 'union-x' });
        const s = await h.startLogin();
        const out = await h.callback({ authCode: h.sim.issueCode('union-x'), state: s.state }, s.nonce);
        expect(out.result).toBe('not_bound');
        expect(out.target).not.toContain('acct-x');
        expect(out.cookies.some((c) => c.startsWith('lmc_session='))).toBe(false);
    });

    it('suspends at sign-in when DingTalk confirms the member left; refuses but changes nothing when unsure', async () => {
        const h = await harness({ enable: true });
        bindMember(h, 'acct-a', 'union-a', 'user-a');
        const existing = h.mem.login('acct-a');
        // Unsure: rate limited → no sign-in, no change.
        h.sim.memberMode = 'ratelimit';
        let s = await h.startLogin();
        expect((await h.callback({ authCode: h.sim.issueCode('union-a'), state: s.state }, s.nonce)).result).toBe('status_unknown');
        expect(h.mem.accounts.get('acct-a')!.enabled).toBe(true);
        expect(h.mem.logins.has(h.mem.hash(existing))).toBe(true);
        // Confirmed gone.
        h.sim.memberMode = 'ok';
        h.sim.members.delete('user-a');
        s = await h.startLogin();
        expect((await h.callback({ authCode: h.sim.issueCode('union-a'), state: s.state }, s.nonce)).result).toBe('account_unavailable');
        expect(h.mem.accounts.get('acct-a')!.enabled).toBe(false);
        expect(h.mem.logins.has(h.mem.hash(existing))).toBe(false);
        expect(h.revoked).toEqual(['acct-a']);
        expect(h.mem.audits.some((a) => a.action === 'dingtalk.offboarding.suspend' && a.targetId === 'acct-a')).toBe(true);
    });

    it('never redirects off-origin', () => {
        for (const bad of ['https://evil.example/', '//evil.example', '/\\evil', '/v1/lmc/session', 'javascript:alert(1)', ' /x', '/a b']) {
            expect(sanitizeReturnPath(bad)).toBe('/');
        }
        expect(sanitizeReturnPath('/settings/account?x=1&dingtalk=old#h')).toBe('/settings/account?x=1#h');
    });
});

describe('binding', () => {
    it('self-service binding through one OAuth round trip, then guidance flips to bound', async () => {
        const h = await harness({ enable: true });
        const m = h.mem.addAccount('acct-m');
        const token = h.mem.login(m);
        h.sim.members.set('user-m', { unionId: 'union-m' });
        expect((await h.call('GET', '/v1/lmc/dingtalk/me', { token })).json()).toEqual({
            enabled: true, bound: false, boundAt: null, allowPasswordLogin: true, passwordLoginBlocked: false, canSelfUnbind: false,
            // The company robot is on by default; a personal robot waits for an admin grant.
            botAccess: { companyBot: true, personalBot: false },
        });
        const s = await h.startBind(token, '/session/abc');
        const out = await h.callback({ authCode: h.sim.issueCode('union-m'), state: s.state }, s.nonce);
        expect(out.result).toBe('bound');
        expect(out.path).toBe('/session/abc');
        expect(h.mem.bindings.get('acct-m')).toMatchObject({ unionId: 'union-m', userId: 'user-m', corpId: CORP, boundById: 'acct-m' });
        expect((await h.call('GET', '/v1/lmc/dingtalk/me', { token })).json()).toMatchObject({ bound: true, canSelfUnbind: true });
        // Binding start is refused once bound (one account ↔ one identity).
        expect((await h.call('POST', '/v1/lmc/dingtalk/bind/start', { token, body: {} })).json().code).toBe('already_bound');
        assertNoSecretLeak(h, [token]);
    });

    it('refuses an identity already bound to someone else, and a binding whose starting login was revoked', async () => {
        const h = await harness({ enable: true });
        bindMember(h, 'acct-a', 'union-a', 'user-a');
        const m = h.mem.addAccount('acct-m');
        const token = h.mem.login(m);
        let s = await h.startBind(token);
        expect((await h.callback({ authCode: h.sim.issueCode('union-a'), state: s.state }, s.nonce)).result).toBe('identity_taken');
        expect(h.mem.bindings.has('acct-m')).toBe(false);
        h.sim.members.set('user-m', { unionId: 'union-m' });
        s = await h.startBind(token);
        h.mem.logins.delete(h.mem.hash(token)); // signed out elsewhere meanwhile
        expect((await h.callback({ authCode: h.sim.issueCode('union-m'), state: s.state }, s.nonce)).result).toBe('session_expired');
        expect(h.mem.bindings.has('acct-m')).toBe(false);
    });

    it('refuses identities outside the organisation and stays put when DingTalk is unsure', async () => {
        const h = await harness({ enable: true });
        const token = h.mem.login(h.mem.addAccount('acct-m'));
        let s = await h.startBind(token);
        expect((await h.callback({ authCode: h.sim.issueCode('union-stranger'), state: s.state }, s.nonce)).result).toBe('not_member');
        h.sim.members.set('user-m', { unionId: 'union-m' });
        h.sim.memberMode = 'timeout';
        s = await h.startBind(token);
        expect((await h.callback({ authCode: h.sim.issueCode('union-m'), state: s.state }, s.nonce)).result).toBe('status_unknown');
        expect(h.mem.bindings.size).toBe(0);
    });

    it('admin binds and unbinds by DingTalk userId; conflicts both ways are refused; members cannot do it for others', async () => {
        const h = await harness({ enable: true });
        const m = h.mem.addAccount('acct-m');
        const mToken = h.mem.login(m);
        const n = h.mem.addAccount('acct-n');
        h.sim.members.set('user-m', { unionId: 'union-m' });
        h.sim.members.set('user-m2', { unionId: 'union-m2' });
        // member → admin endpoints: refused
        expect((await h.call('PUT', '/v1/lmc/dingtalk/bindings/acct-n', { token: mToken, body: { userId: 'user-m' } })).statusCode).toBe(403);
        expect((await h.call('DELETE', '/v1/lmc/dingtalk/bindings/acct-n', { token: mToken })).statusCode).toBe(403);
        expect((await h.call('GET', '/v1/lmc/dingtalk/bindings', { token: mToken })).statusCode).toBe(403);
        expect((await h.call('POST', '/v1/lmc/dingtalk/sync', { token: mToken })).statusCode).toBe(403);
        // anonymous: refused
        expect((await h.call('PUT', '/v1/lmc/dingtalk/bindings/acct-n', { body: { userId: 'user-m' } })).statusCode).toBe(401);
        expect((await h.call('GET', '/v1/lmc/dingtalk/me', {})).statusCode).toBe(401);
        expect((await h.call('POST', '/v1/lmc/dingtalk/bind/start', { body: {} })).statusCode).toBe(401);
        // strict input
        expect((await h.call('PUT', '/v1/lmc/dingtalk/bindings/acct-n', { token: h.adminToken, body: { userId: 'user-m', accountId: 'acct-m' } })).statusCode).toBe(400);
        expect((await h.call('PUT', '/v1/lmc/dingtalk/bindings/acct-n', { token: h.adminToken, body: { userId: 'bad id!' } })).statusCode).toBe(400);
        // admin binds
        const ok = await h.call('PUT', '/v1/lmc/dingtalk/bindings/acct-n', { token: h.adminToken, body: { userId: 'user-m' } });
        expect(ok.statusCode).toBe(200);
        expect(h.mem.bindings.get('acct-n')).toMatchObject({ unionId: 'union-m', boundById: 'acct-admin' });
        // one identity, two accounts
        expect((await h.call('PUT', '/v1/lmc/dingtalk/bindings/acct-m', { token: h.adminToken, body: { userId: 'user-m' } })).json().code).toBe('identity_taken');
        // one account, two identities
        expect((await h.call('PUT', '/v1/lmc/dingtalk/bindings/acct-n', { token: h.adminToken, body: { userId: 'user-m2' } })).json().code).toBe('already_bound');
        // unknown status: nothing written
        h.sim.memberMode = 'http5xx';
        expect((await h.call('PUT', '/v1/lmc/dingtalk/bindings/acct-m', { token: h.adminToken, body: { userId: 'user-m2' } })).statusCode).toBe(503);
        expect(h.mem.bindings.has('acct-m')).toBe(false);
        h.sim.memberMode = 'ok';
        const list = (await h.call('GET', '/v1/lmc/dingtalk/bindings', { token: h.adminToken })).json().bindings;
        expect(list).toEqual([expect.objectContaining({ accountId: 'acct-n', userId: 'user-m', offboarded: false })]);
        expect(JSON.stringify(list)).not.toContain('union-m'); // unionId is not exposed
        expect((await h.call('DELETE', '/v1/lmc/dingtalk/bindings/acct-n', { token: h.adminToken })).statusCode).toBe(200);
        expect(h.mem.bindings.has('acct-n')).toBe(false);
        expect(h.mem.audits.map((a) => a.action)).toEqual(expect.arrayContaining(['dingtalk.bind.admin', 'dingtalk.unbind.admin']));
    });
});

describe('password sign-in switch', () => {
    it('with password sign-in off: bound members blocked, unbound members and admins allowed', async () => {
        const h = await harness({ enable: true, allowPasswordLogin: false });
        bindMember(h, 'acct-bound', 'union-b', 'user-b');
        h.mem.addAccount('acct-free');
        h.mem.addAccount('acct-co', 'co_admin');
        h.mem.bind('acct-co', 'union-co', 'user-co', CORP);
        h.mem.bind('acct-admin', 'union-admin', 'user-admin', CORP);
        expect(await h.service.passwordLoginAllowed({ id: 'acct-bound', role: 'member' })).toBe(false);
        expect(await h.service.passwordLoginAllowed({ id: 'acct-co', role: 'co_admin' })).toBe(false);
        expect(await h.service.passwordLoginAllowed({ id: 'acct-free', role: 'member' })).toBe(true);
        expect(await h.service.passwordLoginAllowed({ id: 'acct-admin', role: 'admin' })).toBe(true);
        expect(dingtalkLoginOptions(h.service, () => resolveDingtalkRuntime().allowPasswordLogin)).toEqual({ dingtalk: true, password: false });
        // Guidance tells the bound member why, and self-unbind is reserved to admins.
        const t = h.mem.login('acct-bound');
        expect((await h.call('GET', '/v1/lmc/dingtalk/me', { token: t })).json()).toMatchObject({ bound: true, passwordLoginBlocked: true, canSelfUnbind: false });
        const res = await h.call('DELETE', '/v1/lmc/dingtalk/me/binding', { token: t });
        expect(res.statusCode).toBe(403);
        expect(res.json().code).toBe('unbind_requires_admin');
        expect(h.mem.bindings.has('acct-bound')).toBe(true);
        // Turning the switch back on restores password sign-in for everyone.
        updateDingtalkConfig({ allowPasswordLogin: true }, 'acct-admin');
        expect(await h.service.passwordLoginAllowed({ id: 'acct-bound', role: 'member' })).toBe(true);
    });
});

describe('membership sync', () => {
    it('suspends confirmed leavers, revokes their logins, audits, and leaves admins and unbound accounts alone', async () => {
        const h = await harness({ enable: true });
        for (let i = 0; i < 20; i++) bindMember(h, `acct-${i}`, `union-${i}`, `user-${i}`);
        const leaverToken = h.mem.login('acct-3');
        h.mem.bind('acct-admin', 'union-admin', 'user-admin', CORP); // admin bound but absent from DingTalk
        h.mem.addAccount('acct-unbound');
        h.sim.members.delete('user-3');
        const report = await h.service.runMembershipSync();
        expect(report).toMatchObject({ checked: 20, active: 19, gone: 1, unknown: 0, suspended: 1, aborted: false });
        expect(h.mem.accounts.get('acct-3')!.enabled).toBe(false);
        expect(h.mem.logins.has(h.mem.hash(leaverToken))).toBe(false);
        expect(h.mem.bindings.get('acct-3')!.offboardedAt).not.toBeNull();
        expect(h.revoked).toEqual(['acct-3']);
        expect(h.mem.audits.filter((a) => a.action === 'dingtalk.offboarding.suspend').map((a) => a.targetId)).toEqual(['acct-3']);
        expect(h.mem.accounts.get('acct-admin')!.enabled).toBe(true);
        expect(h.mem.accounts.get('acct-unbound')!.enabled).toBe(true);
        // Admin sees the marker and restores manually; nothing restores automatically.
        h.sim.members.set('user-3', { unionId: 'union-3' });
        await h.service.runMembershipSync();
        expect(h.mem.accounts.get('acct-3')!.enabled).toBe(false);
        const list = (await h.call('GET', '/v1/lmc/dingtalk/bindings', { token: h.adminToken })).json().bindings;
        expect(list.find((b: { accountId: string }) => b.accountId === 'acct-3')).toMatchObject({ offboarded: true });
        expect((await h.call('POST', '/v1/lmc/dingtalk/bindings/acct-3/restore', { token: h.adminToken })).statusCode).toBe(200);
        expect(h.mem.accounts.get('acct-3')!.enabled).toBe(true);
        expect((await h.call('POST', '/v1/lmc/dingtalk/bindings/acct-3/restore', { token: h.adminToken })).json().code).toBe('not_offboarded');
    });

    it.each([
        ['timeout'], ['network'], ['http5xx'], ['http429'], ['ratelimit'], ['missing'], ['malformed'], ['unauthorized'], ['bad_unionid'],
    ] as const)('changes nothing when DingTalk answers %s', async (mode) => {
        const h = await harness({ enable: true });
        bindMember(h, 'acct-a', 'union-a', 'user-a');
        const token = h.mem.login('acct-a');
        h.sim.memberMode = mode;
        const report = await h.service.runMembershipSync();
        expect(report).toMatchObject({ checked: 1, gone: 0, suspended: 0 });
        expect(h.mem.accounts.get('acct-a')!.enabled).toBe(true);
        expect(h.mem.logins.has(h.mem.hash(token))).toBe(true);
        expect(h.mem.audits.some((a) => a.action.startsWith('dingtalk.offboarding'))).toBe(false);
        assertNoSecretLeak(h);
    });

    it('skips bindings from another organisation and aborts a run that would suspend too many at once', async () => {
        const h = await harness({ enable: true });
        bindMember(h, 'acct-old', 'union-old', 'user-old', OTHER_CORP);
        h.sim.members.delete('user-old');
        for (let i = 0; i < 10; i++) bindMember(h, `acct-${i}`, `union-${i}`, `user-${i}`);
        for (let i = 0; i < 4; i++) h.sim.members.delete(`user-${i}`);
        expect(massOffboardingThreshold(10)).toBe(3);
        const report = await h.service.runMembershipSync();
        expect(report).toMatchObject({ checked: 10, gone: 4, suspended: 0, aborted: true });
        expect([...h.mem.accounts.values()].every((a) => a.enabled)).toBe(true);
        expect(h.mem.audits.some((a) => a.action === 'dingtalk.sync.aborted')).toBe(true);
    });
});

describe('zero-permission pending self-onboarding (autoProvisionPending)', () => {
    it('is off by default: unbound scans still answer not_bound and create nothing', async () => {
        const h = await harness({ enable: true });
        expect(dingtalkConfigView().autoProvisionPending).toBe(false);
        expect(resolveDingtalkRuntime().autoProvisionPending).toBe(false);
        h.sim.members.set('user-new', { unionId: 'union-new', name: '新同事' });
        const s = await h.startLogin();
        const out = await h.callback({ authCode: h.sim.issueCode('union-new'), state: s.state }, s.nonce);
        expect(out.result).toBe('not_bound');
        expect(out.cookies.some((c) => c.startsWith('lmc_session='))).toBe(false);
        expect(h.mem.accounts.size).toBe(1); // only the admin
        expect(h.mem.pending.size).toBe(0);
        expect(h.provisioned).toEqual([]);
    });

    it('only admins can switch it on; the switch is audited and echoed without secrets', async () => {
        const h = await harness({ enable: true });
        h.mem.addAccount('acct-m');
        const memberToken = h.mem.login('acct-m');
        expect((await h.call('PUT', '/v1/lmc/dingtalk/config', { token: memberToken, body: { autoProvisionPending: true } })).statusCode).toBe(403);
        expect((await h.call('PUT', '/v1/lmc/dingtalk/config', { body: { autoProvisionPending: true } })).statusCode).toBe(401);
        expect((await h.call('PUT', '/v1/lmc/dingtalk/config', { token: h.adminToken, body: { autoProvisionPending: 'yes' } })).statusCode).toBe(400);
        const res = await h.call('PUT', '/v1/lmc/dingtalk/config', { token: h.adminToken, body: { autoProvisionPending: true } });
        expect(res.statusCode).toBe(200);
        expect(res.json().config.autoProvisionPending).toBe(true);
        expect(resolveDingtalkRuntime().autoProvisionPending).toBe(true);
        expect(h.mem.audits.find((a) => a.action === 'dingtalk.config.update')?.after).toEqual({ autoProvisionPending: true });
        assertNoSecretLeak(h);
    });

    it('creates a pending member with a DingTalk binding, zero grants and a pre-filled note, then signs it in', async () => {
        const h = await harness({ enable: true, autoProvisionPending: true });
        h.sim.members.set('manager.42', { unionId: 'union-new', name: ' 王\u202e五\n ' });
        const s = await h.startLogin('/settings');
        const out = await h.callback({ authCode: h.sim.issueCode('union-new'), state: s.state }, s.nonce);
        expect(out.result).toBe('pending_approval');
        expect(out.path).toBe('/settings');
        const session = out.cookies.find((c) => c.startsWith('lmc_session='))!;
        expect(session).toMatch(/^lmc_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000$/);
        const [accountId] = [...h.mem.pending.keys()];
        expect(h.mem.accounts.get(accountId)).toEqual({ id: accountId, role: 'member', enabled: true });
        expect(h.mem.bindings.get(accountId)).toMatchObject({ unionId: 'union-new', userId: 'manager.42', corpId: CORP, boundById: 'system' });
        expect(h.mem.pending.get(accountId)).toMatchObject({ adminNote: '王 五', username: 'dt_manager_42' });
        expect(h.provisioned).toEqual([accountId]);
        expect(h.mem.audits.some((a) => a.action === 'dingtalk.provision.pending' && a.targetId === accountId)).toBe(true);
        const token = session.split(';')[0].slice('lmc_session='.length);
        expect(h.mem.logins.get(h.mem.hash(token))).toMatchObject({ accountId, kind: 'web' });
        // Scanning again signs the same pending account in, still flagged pending.
        const s2 = await h.startLogin();
        const again = await h.callback({ authCode: h.sim.issueCode('union-new'), state: s2.state }, s2.nonce);
        expect(again.result).toBe('pending_approval');
        expect(h.mem.pending.size).toBe(1);
        expect(h.mem.accounts.size).toBe(2);
        // Once approved, the same scan is an ordinary sign-in.
        h.mem.pending.delete(accountId);
        const s3 = await h.startLogin();
        expect((await h.callback({ authCode: h.sim.issueCode('union-new'), state: s3.state }, s3.nonce)).result).toBe('signed_in');
        assertNoSecretLeak(h);
    });

    it('falls back to the DingTalk nick when the directory has no name', async () => {
        const h = await harness({ enable: true, autoProvisionPending: true });
        h.sim.members.set('u1', { unionId: 'union-nick' });
        const s = await h.startLogin();
        expect((await h.callback({ authCode: h.sim.issueCode('union-nick'), state: s.state }, s.nonce)).result).toBe('pending_approval');
        expect([...h.mem.pending.values()][0].adminNote).toBe('Test User');
    });

    it('refuses identities outside the organisation and changes nothing when DingTalk is unsure', async () => {
        const h = await harness({ enable: true, autoProvisionPending: true });
        let s = await h.startLogin();
        expect((await h.callback({ authCode: h.sim.issueCode('union-stranger'), state: s.state }, s.nonce)).result).toBe('not_member');
        s = await h.startLogin();
        expect((await h.callback({ authCode: h.sim.issueCode('union-stranger', OTHER_CORP), state: s.state }, s.nonce)).result).toBe('corp_mismatch');
        h.sim.members.set('user-x', { unionId: 'union-x' });
        for (const mode of ['ratelimit', 'timeout', 'bad_unionid'] as const) {
            h.sim.memberMode = mode;
            s = await h.startLogin();
            expect((await h.callback({ authCode: h.sim.issueCode('union-x'), state: s.state }, s.nonce)).result).toBe('status_unknown');
        }
        expect(h.mem.accounts.size).toBe(1);
        expect(h.mem.bindings.size).toBe(0);
        expect(h.mem.pending.size).toBe(0);
    });

    it('a concurrent scan that already bound the identity continues as a bound sign-in', async () => {
        const h = await harness({ enable: true, autoProvisionPending: true });
        h.sim.members.set('user-r', { unionId: 'union-r' });
        const original = h.mem.repo.provisionPendingMember;
        h.mem.repo.provisionPendingMember = async (input) => {
            bindMember(h, 'acct-race', 'union-r', 'user-r');
            h.mem.pending.set('acct-race', { adminNote: null, requestedAt: 1, username: 'dt_user-r' });
            return original({ ...input });
        };
        const s = await h.startLogin();
        const out = await h.callback({ authCode: h.sim.issueCode('union-r'), state: s.state }, s.nonce);
        expect(out.result).toBe('pending_approval');
        expect(h.mem.accounts.size).toBe(2);
        expect([...h.mem.logins.values()].some((l) => l.accountId === 'acct-race')).toBe(true);
    });

    it('still offboards pending members: at sign-in and in the periodic sync', async () => {
        const h = await harness({ enable: true, autoProvisionPending: true });
        h.sim.members.set('user-p1', { unionId: 'union-p1' });
        h.sim.members.set('user-p2', { unionId: 'union-p2' });
        for (const u of ['union-p1', 'union-p2']) {
            const s = await h.startLogin();
            expect((await h.callback({ authCode: h.sim.issueCode(u), state: s.state }, s.nonce)).result).toBe('pending_approval');
        }
        for (let i = 0; i < 10; i++) bindMember(h, `acct-${i}`, `union-${i}`, `user-${i}`);
        const [p1, p2] = [...h.mem.pending.keys()];
        // Left the company (errcode 60121) → sync suspends the not-yet-approved account.
        h.sim.members.delete('user-p1');
        const report = await h.service.runMembershipSync();
        expect(report).toMatchObject({ checked: 12, gone: 1, suspended: 1, aborted: false });
        expect(h.mem.accounts.get(p1)!.enabled).toBe(false);
        expect(h.revoked).toContain(p1);
        // Left → next scan is refused and suspends.
        h.sim.members.delete('user-p2');
        const s = await h.startLogin();
        expect((await h.callback({ authCode: h.sim.issueCode('union-p2'), state: s.state }, s.nonce)).result).toBe('account_unavailable');
        expect(h.mem.accounts.get(p2)!.enabled).toBe(false);
        expect([...h.mem.logins.values()].some((l) => l.accountId === p1 || l.accountId === p2)).toBe(false);
    });

    it('derives safe usernames and display names', () => {
        const re = /^[\p{L}\p{N}_-]{3,64}$/u;
        expect(pendingUsernameCandidates('manager4521', 'u')[0]).toBe('dt_manager4521');
        expect(pendingUsernameCandidates('a.b@c', 'u')[0]).toBe('dt_a_b_c');
        expect(pendingUsernameCandidates('...', 'u')[0]).toMatch(/^dt_[a-f0-9]{10}$/);
        for (const id of ['x'.repeat(128), '@@@', '0123', 'a-b_c']) {
            const list = pendingUsernameCandidates(id, 'union-' + id);
            expect(list.length).toBeGreaterThanOrEqual(2);
            for (const name of list) expect(name).toMatch(re);
        }
        expect(sanitizeDingtalkDisplayName('  Alice\u0000  Bob\u202e ')).toBe('Alice Bob');
        expect(sanitizeDingtalkDisplayName('名'.repeat(100))).toBe('名'.repeat(64));
        expect(sanitizeDingtalkDisplayName('\n\t')).toBeNull();
        expect(sanitizeDingtalkDisplayName(42)).toBeNull();
    });
});

describe('robot settings and status contract', () => {
    const BOT_VIEW_DEFAULTS = {
        botGroupDepartments: {},
        botEnabled: false,
        botActive: false,
        botAllowGroup: false,
        botAllowedGroups: [],
        botAllowedGroupNames: {},
        botCardTemplateId: null,
        botControlCardTemplateId: null,
        botCardContentKey: 'content',
        botDefaultEngine: 'agy',
        botDefaultModel: null,
        botDefaultEffort: 'medium',
        botMaxConcurrent: 3,
        botUserCooldownSec: 5,
        botGroupRateLimitPerMin: 6,
    };
    const STATUS_KEYS = ['active', 'activeTurns', 'connectedAt', 'enabled', 'lastError', 'lastHeartbeatAt', 'lastMessageAt', 'maxConcurrent', 'recentBlockedGroups', 'state'];

    function fakeBot(): DingtalkBotControl & { calls: string[]; state: DingtalkBotStatus } {
        const calls: string[] = [];
        const state: DingtalkBotStatus = {
            enabled: true, active: true, state: 'connected',
            connectedAt: '2026-01-02T03:04:05.000Z', lastHeartbeatAt: '2026-01-02T03:04:35.000Z', lastMessageAt: null, lastError: null,
            activeTurns: 1, maxConcurrent: 3,
            recentBlockedGroups: [{ conversationId: 'cidGROUP0001', title: 'Product Team', lastSeenAt: '2026-01-02T03:00:00.000Z', lastSenderName: 'Alice', hitCount: 2 }],
        };
        return { calls, state, status: () => state, reconcile: () => { calls.push('reconcile'); }, reconnect: () => { calls.push('reconnect'); } };
    }

    it('binds only explicitly allowlisted groups to existing top departments and drops the grant on removal', async () => {
        const h = await harness({ enable: true });
        const save = (body: Record<string, unknown>) => h.call('PUT', '/v1/lmc/dingtalk/config', { token: h.adminToken, body });
        const group = 'cidTEAM01';
        const grant = { botGroupDepartments: { [group]: '42' } };
        expect((await save(grant)).statusCode).toBe(400);
        for (const id of ['1', '*', 'unknown', '42/other']) {
            expect((await save({ botAllowedGroups: [group], botGroupDepartments: { [group]: id } })).statusCode).toBe(400);
        }
        expect((await save({ botAllowGroup: true, botAllowedGroups: [group], ...grant })).statusCode).toBe(200);
        expect(resolveDingtalkRuntime().botGroupDepartments).toEqual(grant.botGroupDepartments);
        await save({ botAllowedGroups: [] });
        await save({ botAllowedGroups: [group] });
        expect(resolveDingtalkRuntime().botGroupDepartments?.[group]).toBeUndefined();
    });

    it('returns all robot fields with defaults, also for a settings file written before the robot existed', async () => {
        const h = await harness();
        const fresh = (await h.call('GET', '/v1/lmc/dingtalk/config', { token: h.adminToken })).json().config;
        expect(fresh).toMatchObject(BOT_VIEW_DEFAULTS);
        expect(Object.keys(fresh).filter((key) => key.startsWith('bot')).sort()).toEqual(Object.keys(BOT_VIEW_DEFAULTS).sort());

        writeFileSync(join(dataDir, 'lmc-dingtalk.json'), JSON.stringify({
            schemaVersion: 1, enabled: false, allowPasswordLogin: true, appKey: APP_KEY, corpId: CORP,
            appSecretSealed: null, secretUpdatedAt: null, syncIntervalMinutes: 45, updatedAt: 1, updatedBy: 'acct-admin',
        }), { mode: 0o600 });
        resetDingtalkConfigCacheForTest();
        const legacy = (await h.call('GET', '/v1/lmc/dingtalk/config', { token: h.adminToken })).json().config;
        expect(legacy).toMatchObject({ ...BOT_VIEW_DEFAULTS, appKey: APP_KEY, syncIntervalMinutes: 45 });
        expect(resolveDingtalkRuntime()).toMatchObject({ ...BOT_VIEW_DEFAULTS, active: false });
        expect(isDingtalkBotActive()).toBe(false);
    });

    it('switches the robot on only with sign-in enabled and complete credentials; botActive follows sign-in', async () => {
        const h = await harness();
        const refused = await h.call('PUT', '/v1/lmc/dingtalk/config', { token: h.adminToken, body: { botEnabled: true } });
        expect(refused.statusCode).toBe(400);
        expect(refused.json().code).toBe('incomplete_config');
        expect(dingtalkConfigView().botEnabled).toBe(false);
        // Credentials without the sign-in switch are not enough either.
        const half = await h.call('PUT', '/v1/lmc/dingtalk/config', { token: h.adminToken, body: { appKey: APP_KEY, corpId: CORP, appSecret: TEST_SECRETS.appSecret, botEnabled: true } });
        expect(half.json().code).toBe('incomplete_config');

        const on = await h.call('PUT', '/v1/lmc/dingtalk/config', { token: h.adminToken, body: { enabled: true, appKey: APP_KEY, corpId: CORP, appSecret: TEST_SECRETS.appSecret, botEnabled: true } });
        expect(on.statusCode).toBe(200);
        expect(on.json().config).toMatchObject({ enabled: true, active: true, botEnabled: true, botActive: true });
        expect(isDingtalkBotActive()).toBe(true);
        expect(resolveDingtalkRuntime()).toMatchObject({ botEnabled: true, botActive: true });
        expect(h.mem.audits.at(-1)).toMatchObject({ action: 'dingtalk.config.update', after: { botEnabled: true } });

        // Turning sign-in off leaves the robot switch stored but inactive.
        const off = await h.call('PUT', '/v1/lmc/dingtalk/config', { token: h.adminToken, body: { enabled: false } });
        expect(off.statusCode).toBe(200);
        expect(off.json().config).toMatchObject({ enabled: false, active: false, botEnabled: true, botActive: false });
        expect(isDingtalkBotActive()).toBe(false);
        // With multi-account off the robot is inactive as well.
        await h.call('PUT', '/v1/lmc/dingtalk/config', { token: h.adminToken, body: { enabled: true } });
        process.env.LMC_MULTI_ACCOUNT_ENABLED = '0';
        expect(resolveDingtalkRuntime().botActive).toBe(false);
        assertNoSecretLeak(h);
    });

    it('validates, trims and de-duplicates robot settings, and accepts 100 allowlisted groups in one request', async () => {
        const h = await harness({ enable: true });
        const put = (body: unknown) => h.call('PUT', '/v1/lmc/dingtalk/config', { token: h.adminToken, body });
        const saved = await put({
            botAllowGroup: true,
            botAllowedGroups: [' cidGROUP0001 ', 'cidGROUP0002', 'cidGROUP0001', 'cid+/=.-_AZaz09'],
            botCardTemplateId: ' 6f1e2d3c-0001.schema ',
            botControlCardTemplateId: ' tpl-ctrl-1.schema ',
            botCardContentKey: ' answer ',
            botDefaultEngine: 'claude',
            botDefaultModel: '  claude-sonnet-5-5  ',
            botDefaultEffort: 'medium',
            botMaxConcurrent: 20,
            botUserCooldownSec: 0,
            botGroupRateLimitPerMin: 60,
        });
        expect(saved.statusCode).toBe(200);
        expect(saved.json().config).toMatchObject({
            botAllowGroup: true,
            botAllowedGroups: ['cidGROUP0001', 'cidGROUP0002', 'cid+/=.-_AZaz09'],
            botCardTemplateId: '6f1e2d3c-0001.schema',
            botControlCardTemplateId: 'tpl-ctrl-1.schema',
            botCardContentKey: 'answer',
            botDefaultEngine: 'claude',
            botDefaultModel: 'claude-sonnet-5-5',
            botDefaultEffort: 'medium',
            botMaxConcurrent: 20,
            botUserCooldownSec: 0,
            botGroupRateLimitPerMin: 60,
        });
        // Explicit nulls: automatic engine, automatic model, default effort.
        const cleared = await put({ botDefaultEngine: null, botDefaultModel: '', botDefaultEffort: null, botCardTemplateId: null, botControlCardTemplateId: null });
        expect(cleared.json().config).toMatchObject({ botDefaultEngine: null, botDefaultModel: null, botDefaultEffort: null, botCardTemplateId: null, botControlCardTemplateId: null });

        for (const bad of [
            { botAllowedGroups: Array.from({ length: 101 }, (_, i) => `cidGROUP${String(i).padStart(4, '0')}`) },
            { botAllowedGroups: ['abc'] },
            { botAllowedGroups: ['has space inside'] },
            { botAllowedGroups: 'cidGROUP0001' },
            { botCardTemplateId: 'bad template' },
            { botCardTemplateId: 'abc' },
            { botControlCardTemplateId: 'bad template' },
            { botControlCardTemplateId: 'abc' },
            { botControlCardTemplateId: 'x'.repeat(129) },
            { botCardContentKey: '' },
            { botCardContentKey: 'bad key!' },
            { botDefaultEngine: 'gemini' },
            { botDefaultEffort: 'ultra' },
            { botDefaultModel: 'm'.repeat(129) },
            { botMaxConcurrent: 0 },
            { botMaxConcurrent: 21 },
            { botMaxConcurrent: 1.5 },
            { botUserCooldownSec: -1 },
            { botUserCooldownSec: 301 },
            { botGroupRateLimitPerMin: 0 },
            { botGroupRateLimitPerMin: 61 },
            { botEnabled: 'yes' },
            { botActive: true },
            { botUnknown: 1 },
        ]) {
            const res = await put(bad);
            expect(res.statusCode, JSON.stringify(bad).slice(0, 60)).toBe(400);
            expect(res.json().code).toBe('invalid_input');
        }
        expect(dingtalkConfigView().botAllowedGroups).toEqual(['cidGROUP0001', 'cidGROUP0002', 'cid+/=.-_AZaz09']);

        const xhighRes = await put({ botDefaultEffort: 'xhigh' });
        expect(xhighRes.statusCode).toBe(200);
        expect(xhighRes.json().config.botDefaultEffort).toBe('xhigh');

        // 100 ids of the maximum length are about 13 KiB: over the old 4 KiB limit, inside the new 32 KiB one.
        const hundred = Array.from({ length: 100 }, (_, i) => `cid${String(i).padStart(3, '0')}${'x'.repeat(122)}`);
        expect(JSON.stringify({ botAllowedGroups: hundred }).length).toBeGreaterThan(4096);
        const big = await put({ botAllowedGroups: hundred });
        expect(big.statusCode).toBe(200);
        expect(big.json().config.botAllowedGroups).toEqual(hundred);
        expect(h.mem.audits.at(-1)).toMatchObject({ after: { botAllowedGroups: 100 } });
        const tooBig = await put({ botDefaultModel: 'm'.repeat(70_000) });
        expect(tooBig.statusCode).toBe(413);
    });

    it('stores, prunes and passively learns botAllowedGroupNames without leaking secrets', async () => {
        const h = await harness({ enable: true });
        const put = (body: unknown) => h.call('PUT', '/v1/lmc/dingtalk/config', { token: h.adminToken, body });

        const saved = await put({
            botAllowGroup: true,
            botAllowedGroups: ['cidGROUP0001', 'cidGROUP0002'],
            botAllowedGroupNames: {
                cidGROUP0001: '  产品\u202e研发群\n ',
                cidGROUP0002: '运营沟通群',
                cidNOTALLOWED: '应被忽略',
            },
        });
        expect(saved.statusCode).toBe(200);
        expect(saved.json().config.botAllowedGroupNames).toEqual({
            cidGROUP0001: '产品 研发群',
            cidGROUP0002: '运营沟通群',
        });

        // Clearing one name with null / blank removes only that label; removing a group prunes its label
        const pruned = await put({
            botAllowedGroups: ['cidGROUP0001'],
            botAllowedGroupNames: { cidGROUP0001: null },
        });
        expect(pruned.statusCode).toBe(200);
        expect(pruned.json().config.botAllowedGroupNames).toEqual({});

        // Passive live capture records title for allowlisted groups and ignores unlisted or unchanged titles
        expect(rememberDingtalkAllowedGroupName('cidGROUP0002', '被移除的群')).toBe(false);
        expect(rememberDingtalkAllowedGroupName('cidGROUP0001', '实时学到的群名')).toBe(true);
        expect(rememberDingtalkAllowedGroupName('cidGROUP0001', '实时学到的群名')).toBe(false);
        expect(dingtalkConfigView().botAllowedGroupNames).toEqual({ cidGROUP0001: '实时学到的群名' });

        // Astral emoji + 80 ASCII chars must stay <= 64 UTF-16 code units and survive reload without invalidating config
        const longEmojiTitle = '🚀' + 'a'.repeat(80);
        expect(rememberDingtalkAllowedGroupName('cidGROUP0001', longEmojiTitle)).toBe(true);
        resetDingtalkConfigCacheForTest();
        const reloaded = resolveDingtalkRuntime();
        expect(reloaded.active).toBe(true);
        expect(reloaded.botAllowedGroupNames.cidGROUP0001?.length).toBeLessThanOrEqual(64);
        expect(reloaded.botAllowedGroupNames.cidGROUP0001?.startsWith('🚀')).toBe(true);
        assertNoSecretLeak(h);
    });

    it('auto-approves verified DingTalk sign-ins by department when autoApproveByDepartment is enabled, and fails closed otherwise', async () => {
        let shouldApprove = true;
        let shouldThrow = false;
        const h = await harness({
            enable: true,
            autoProvisionPending: true,
            autoApproveByDepartment: true,
            tryAutoApproveByDepartment: async ({ accountId }) => {
                if (shouldThrow) throw new Error('boom');
                if (!shouldApprove) return { approved: false, reason: 'no_matching_role' };
                h.mem.pending.delete(accountId);
                return { approved: true, roleProfileId: 'rp_dev01', roleProfileName: '标准研发', matchedDeptId: '100' };
            },
        });
        expect(dingtalkConfigView().autoApproveByDepartment).toBe(true);
        expect(resolveDingtalkRuntime().autoApproveByDepartment).toBe(true);

        // Matched department -> signed_in immediately, not pending, onPendingProvisioned NOT fired
        h.sim.members.set('user-auto1', { unionId: 'union-auto1', name: '自动通过同学', deptIds: [100] });
        const s1 = await h.startLogin('/home');
        const out1 = await h.callback({ authCode: h.sim.issueCode('union-auto1'), state: s1.state }, s1.nonce);
        expect(out1.result).toBe('signed_in');
        expect(out1.path).toBe('/home');
        expect(h.provisioned).toEqual([]);
        expect(h.mem.audits.some((a) => a.action === 'dingtalk.provision.auto_approved' && a.after?.roleProfileId === 'rp_dev01')).toBe(true);

        // Unmapped department -> fails closed to pending_approval
        shouldApprove = false;
        h.sim.members.set('user-auto2', { unionId: 'union-auto2', name: '未映射同学', deptIds: [999] });
        const s2 = await h.startLogin();
        const out2 = await h.callback({ authCode: h.sim.issueCode('union-auto2'), state: s2.state }, s2.nonce);
        expect(out2.result).toBe('pending_approval');
        expect(h.provisioned).toHaveLength(1);

        // Exception inside resolver -> fails closed to pending_approval
        shouldThrow = true;
        h.sim.members.set('user-auto3', { unionId: 'union-auto3', name: '异常回退同学', deptIds: [100] });
        const s3 = await h.startLogin();
        const out3 = await h.callback({ authCode: h.sim.issueCode('union-auto3'), state: s3.state }, s3.nonce);
        expect(out3.result).toBe('pending_approval');
        expect(h.provisioned).toHaveLength(2);

        // Admin-only config toggle validation
        const m = h.mem.addAccount('acct-member-check');
        const mToken = h.mem.login(m);
        expect((await h.call('PUT', '/v1/lmc/dingtalk/config', { token: mToken, body: { autoApproveByDepartment: false } })).statusCode).toBe(403);
        const toggleOff = await h.call('PUT', '/v1/lmc/dingtalk/config', { token: h.adminToken, body: { autoApproveByDepartment: false } });
        expect(toggleOff.statusCode).toBe(200);
        expect(toggleOff.json().config.autoApproveByDepartment).toBe(false);
        assertNoSecretLeak(h);
    });

    it('status is admin-only and always carries every field, also without a running robot', async () => {
        const h = await harness();
        const member = h.mem.login(h.mem.addAccount('acct-m'));
        const coAdmin = h.mem.login(h.mem.addAccount('acct-co', 'co_admin'));
        for (const path of ['/v1/lmc/dingtalk/bot/status', '/v1/lmc/dingtalk/bot/reconnect']) {
            const method = path.endsWith('status') ? 'GET' : 'POST';
            expect((await h.call(method, path)).statusCode).toBe(401);
            expect((await h.call(method, path, { token: member })).statusCode).toBe(403);
            expect((await h.call(method, path, { token: coAdmin })).statusCode).toBe(403);
            expect((await h.call(method, path, { token: h.adminToken, origin: 'https://evil.example.test' })).statusCode).toBe(403);
        }
        const res = await h.call('GET', '/v1/lmc/dingtalk/bot/status', { token: h.adminToken });
        expect(res.statusCode).toBe(200);
        expect(Object.keys(res.json())).toEqual(['status']);
        expect(Object.keys(res.json().status).sort()).toEqual(STATUS_KEYS);
        expect(res.json().status).toEqual({ enabled: false, active: false, state: 'stopped', connectedAt: null, lastHeartbeatAt: null, lastMessageAt: null, lastError: null, activeTurns: 0, maxConcurrent: 3, recentBlockedGroups: [] });
        // Off or unavailable: reconnect is refused with a stable code.
        const refused = await h.call('POST', '/v1/lmc/dingtalk/bot/reconnect', { token: h.adminToken });
        expect(refused.statusCode).toBe(409);
        expect(refused.json().code).toBe('bot_not_enabled');

        process.env.LMC_MULTI_ACCOUNT_ENABLED = '0';
        expect((await h.call('GET', '/v1/lmc/dingtalk/bot/status', { token: h.adminToken })).statusCode).toBe(404);
        expect((await h.call('POST', '/v1/lmc/dingtalk/bot/reconnect', { token: h.adminToken })).statusCode).toBe(404);
    });

    it('reports the running robot, reconciles it after every settings change and audits a reconnect', async () => {
        const bot = fakeBot();
        const h = await harness({ enable: true, bot });
        const status = await h.call('GET', '/v1/lmc/dingtalk/bot/status', { token: h.adminToken });
        expect(status.json()).toEqual({ status: bot.state });
        expect(Object.keys(status.json().status).sort()).toEqual(STATUS_KEYS);
        expect(Object.keys(status.json().status.recentBlockedGroups[0]).sort()).toEqual(['conversationId', 'hitCount', 'lastSeenAt', 'lastSenderName', 'title']);

        // Sign-in on, robot switch still off: no reconnect.
        const early = await h.call('POST', '/v1/lmc/dingtalk/bot/reconnect', { token: h.adminToken });
        expect(early.statusCode).toBe(409);
        expect(early.json().code).toBe('bot_not_enabled');
        expect(bot.calls).toEqual([]);

        expect((await h.call('PUT', '/v1/lmc/dingtalk/config', { token: h.adminToken, body: { botEnabled: true } })).statusCode).toBe(200);
        expect(bot.calls).toEqual(['reconcile']);
        const done = await h.call('POST', '/v1/lmc/dingtalk/bot/reconnect', { token: h.adminToken });
        expect(done.statusCode).toBe(200);
        expect(done.json()).toEqual({ status: bot.state });
        expect(bot.calls).toEqual(['reconcile', 'reconnect']);
        expect(h.mem.audits.at(-1)).toMatchObject({ actorId: h.admin, targetId: 'dingtalk', action: 'dingtalk.bot.reconnect' });
        // A refused settings change does not touch the robot.
        expect((await h.call('PUT', '/v1/lmc/dingtalk/config', { token: h.adminToken, body: { botMaxConcurrent: 99 } })).statusCode).toBe(400);
        expect(bot.calls).toEqual(['reconcile', 'reconnect']);
        assertNoSecretLeak(h);
    });
});
