import Fastify, { type FastifyInstance, type InjectOptions } from 'fastify';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/storage/db';
import { lmcAuth } from '../../auth';
import { resetDingtalkConfigCacheForTest } from './config';
import { NONCE_COOKIE } from './routes';
import { CALLBACK_PATH } from './service';
import { createDingtalkSimulator, TEST_SECRETS } from './testkit';

/**
 * Real MySQL + the real center routes (lmcAuthRoutes). Opt-in only, and only against an
 * isolated loopback database whose name ends in `_dingtalk_test`:
 *   LMC_DINGTALK_INTEGRATION=1 DATABASE_URL=mysql://root@127.0.0.1:<port>/lmc_dingtalk_test npx vitest run …
 * DingTalk itself is simulated behind globalThis.fetch; nothing leaves the machine.
 */
const enabled = process.env.LMC_DINGTALK_INTEGRATION === '1';
if (enabled && !/^mysql:\/\/[^@/]+@127\.0\.0\.1:\d+\/[a-z0-9_]+_dingtalk_test$/.test(process.env.DATABASE_URL ?? '')) {
    throw new Error('Use an isolated loopback *_dingtalk_test database');
}

const ORIGIN = 'http://127.0.0.1:4193';
const CORP = 'dingITCORP0001';

describe.skipIf(!enabled)('DingTalk sign-in against a real database', () => {
    let app: FastifyInstance;
    let dataDir: string;
    const realFetch = globalThis.fetch;
    const sim = createDingtalkSimulator(CORP);
    const suffix = randomBytes(4).toString('hex');
    const users: Record<string, { id: string; username: string; password: string }> = {};
    const bodies: string[] = [];

    async function create(key: string, role: 'admin' | 'member' = 'member') {
        const username = `dt-${key}-${suffix}`;
        const password = randomBytes(18).toString('hex');
        const id = await lmcAuth.createAccount(username, password, { role });
        users[key] = { id, username, password };
        return users[key];
    }
    const inject = async (opts: InjectOptions) => {
        const res = await app.inject(opts);
        bodies.push(res.body + JSON.stringify(res.headers));
        return res;
    };
    const passwordLogin = (key: string) => inject({ method: 'POST', url: '/v1/lmc/login', headers: { origin: ORIGIN }, payload: { username: users[key].username, password: users[key].password } });
    async function webToken(key: string) {
        const res = await passwordLogin(key);
        expect(res.statusCode).toBe(200);
        return res.json().token as string;
    }
    async function dingtalkLogin(unionId: string, opts: { replay?: boolean } = {}) {
        const start = await inject({ method: 'POST', url: '/v1/lmc/dingtalk/login/start', headers: { origin: ORIGIN, 'content-type': 'application/json' }, payload: '{}' });
        expect(start.statusCode).toBe(200);
        const state = new URL(start.json().authorizeUrl).searchParams.get('state')!;
        const nonce = String(([] as string[]).concat(start.headers['set-cookie'] ?? []).find((c) => c.startsWith(NONCE_COOKIE))).split(';')[0];
        const go = () => inject({ method: 'GET', url: `${CALLBACK_PATH}?authCode=${sim.issueCode(unionId)}&state=${state}`, headers: { cookie: nonce } });
        const first = await go();
        const parse = (body: string) => new URL(/url=([^"]+)"/.exec(body)![1].replace(/&amp;/g, '&'), 'http://x.invalid').searchParams.get('dingtalk');
        const session = ([] as string[]).concat(first.headers['set-cookie'] ?? []).find((c) => c.startsWith('lmc_session='));
        return { result: parse(first.body), session, replay: opts.replay ? parse((await go()).body) : null };
    }

    beforeAll(async () => {
        dataDir = mkdtempSync(join(tmpdir(), 'lmc-dingtalk-it-'));
        process.env.DATA_DIR = dataDir;
        process.env.LMC_MASTER_KEY = 'ef'.repeat(32);
        process.env.LMC_MULTI_ACCOUNT_ENABLED = '1';
        process.env.LMC_PUBLIC_ORIGIN = ORIGIN;
        resetDingtalkConfigCacheForTest();
        globalThis.fetch = sim.fetch as unknown as typeof fetch;
        app = Fastify();
        const { lmcAuthRoutes } = await import('../../routes');
        lmcAuthRoutes(app);
        await app.ready();
        await create('admin', 'admin');
        await create('bound');
        await create('free');
        await create('leaver');
    });

    afterAll(async () => {
        globalThis.fetch = realFetch;
        await app?.close();
        const ids = Object.values(users).map((u) => u.id);
        await db.lmcDingtalkBinding.deleteMany({ where: { accountId: { in: ids } } });
        await db.lmcDingtalkLoginState.deleteMany({});
        await db.lmcAccessAudit.deleteMany({ where: { OR: [{ targetId: { in: [...ids, 'dingtalk'] } }, { actorId: { in: ids } }] } });
        await db.lmcLogin.deleteMany({ where: { accountId: { in: ids } } });
        await db.account.deleteMany({ where: { id: { in: ids } } });
        await db.$disconnect();
        rmSync(dataDir, { recursive: true, force: true });
    });

    it('is invisible while off: setup status and password login unchanged', async () => {
        const status = await inject({ method: 'GET', url: '/v1/lmc/setup/status' });
        expect(status.body).toBe('{"needsSetup":false,"tokenRequired":false}');
        expect((await passwordLogin('bound')).statusCode).toBe(200);
        const token = await webToken('bound');
        expect((await inject({ method: 'GET', url: '/v1/lmc/dingtalk/me', headers: { authorization: 'Bearer ' + token } })).statusCode).toBe(404);
        const me = await inject({ method: 'GET', url: '/v1/lmc/accounts/me', headers: { authorization: 'Bearer ' + token } });
        expect(me.statusCode).toBe(200);
        // Bot access policy exists independently of whether DingTalk sign-in is configured.
        const { capabilities } = me.json();
        expect(Object.keys(capabilities)).toEqual(expect.arrayContaining([
            'version', 'fileSharing', 'sessionSharing', 'sharedExecution', 'deviceSharing', 'modelIdentity',
        ]));
        expect(Object.keys(capabilities).filter(key => /^dingtalk/i.test(key))).toEqual([]);
        expect(me.body.replaceAll('"dingtalkBotAccess":', '')).not.toContain('dingtalk');
    });

    it('admin switches it on; secret is sealed and never echoed', async () => {
        const token = await webToken('admin');
        const res = await inject({
            method: 'PUT', url: '/v1/lmc/dingtalk/config',
            headers: { authorization: 'Bearer ' + token, origin: ORIGIN, 'content-type': 'application/json' },
            payload: JSON.stringify({ enabled: true, appKey: 'dingITAPPKEY01', corpId: CORP, appSecret: TEST_SECRETS.appSecret }),
        });
        expect(res.statusCode).toBe(200);
        expect(res.json().config).toMatchObject({ active: true, appSecret: { configured: true, source: 'stored' } });
        expect(readFileSync(join(dataDir, 'lmc-dingtalk.json'), 'utf8')).not.toContain(TEST_SECRETS.appSecret);
        expect((await inject({ method: 'GET', url: '/v1/lmc/setup/status' })).json()).toEqual({ needsSetup: false, tokenRequired: false, loginMethods: { dingtalk: true, password: true } });
        expect((await inject({ method: 'GET', url: '/v1/lmc/accounts/me', headers: { authorization: 'Bearer ' + token } })).json().capabilities.dingtalkLogin).toBe(true);
        const audit = await db.lmcAccessAudit.findFirst({ where: { action: 'dingtalk.config.update', actorId: users.admin.id } });
        expect(JSON.stringify(audit?.after)).not.toContain(TEST_SECRETS.appSecret);
    });

    it('DingTalk sign-in issues the same web login as a password sign-in; state is single use in the database', async () => {
        await db.lmcDingtalkBinding.create({ data: { accountId: users.bound.id, corpId: CORP, unionId: 'it-union-bound', userId: 'it-user-bound', boundById: users.admin.id } });
        sim.members.set('it-user-bound', { unionId: 'it-union-bound' });
        const out = await dingtalkLogin('it-union-bound', { replay: true });
        expect(out.result).toBe('signed_in');
        expect(out.replay).toBe('state_invalid');
        const cookie = out.session!.split(';')[0];
        const fromDingtalk = (await inject({ method: 'GET', url: '/v1/lmc/session', headers: { cookie } })).json();
        const fromPassword = (await passwordLogin('bound')).json();
        expect(fromDingtalk.secret).toBe(fromPassword.secret);
        const verified = await lmcAuth.verifyToken(fromDingtalk.token);
        expect(verified).toMatchObject({ userId: users.bound.id, kind: 'web' });
        const row = (await db.lmcLogin.findMany({ where: { accountId: users.bound.id, kind: 'web' }, orderBy: { createdAt: 'asc' } }))[0];
        expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeGreaterThan(29 * 86400_000);
    });

    it('password sign-in switch: bound member blocked server-side, unbound member and admin allowed', async () => {
        const adminToken = await webToken('admin');
        await db.lmcDingtalkBinding.create({ data: { accountId: users.admin.id, corpId: CORP, unionId: 'it-union-admin', userId: 'it-user-admin', boundById: users.admin.id } });
        const off = await inject({ method: 'PUT', url: '/v1/lmc/dingtalk/config', headers: { authorization: 'Bearer ' + adminToken, origin: ORIGIN, 'content-type': 'application/json' }, payload: '{"allowPasswordLogin":false}' });
        expect(off.statusCode).toBe(200);
        const blocked = await passwordLogin('bound');
        expect(blocked.statusCode).toBe(403);
        expect(blocked.json().code).toBe('password_login_disabled');
        expect(blocked.headers['set-cookie']).toBeUndefined();
        const wrong = await inject({ method: 'POST', url: '/v1/lmc/login', headers: { origin: ORIGIN }, payload: { username: users.bound.username, password: 'wrong-password-123' } });
        expect(wrong.statusCode).toBe(401); // the gate never runs before the password verifies
        expect((await passwordLogin('free')).statusCode).toBe(200);
        expect((await passwordLogin('admin')).statusCode).toBe(200);
        expect((await inject({ method: 'GET', url: '/v1/lmc/setup/status' })).json().loginMethods).toEqual({ dingtalk: true, password: false });
        await inject({ method: 'PUT', url: '/v1/lmc/dingtalk/config', headers: { authorization: 'Bearer ' + adminToken, origin: ORIGIN, 'content-type': 'application/json' }, payload: '{"allowPasswordLogin":true}' });
        expect((await passwordLogin('bound')).statusCode).toBe(200);
    });

    it('membership sync: unsure answers change nothing; a confirmed leaver is disabled, logged out and audited', async () => {
        const adminToken = await webToken('admin');
        await db.lmcDingtalkBinding.create({ data: { accountId: users.leaver.id, corpId: CORP, unionId: 'it-union-leaver', userId: 'it-user-leaver', boundById: users.admin.id } });
        sim.members.set('it-user-leaver', { unionId: 'it-union-leaver' });
        for (let i = 0; i < 12; i++) sim.members.set(`it-filler-${i}`, { unionId: `it-filler-${i}` });
        const leaverToken = await webToken('leaver');
        const sync = () => inject({ method: 'POST', url: '/v1/lmc/dingtalk/sync', headers: { authorization: 'Bearer ' + adminToken, origin: ORIGIN } });

        sim.memberMode = 'http5xx';
        expect((await sync()).json().report).toMatchObject({ gone: 0, suspended: 0 });
        sim.memberMode = 'ok';
        sim.members.delete('it-user-leaver');
        const report = (await sync()).json().report;
        expect(report).toMatchObject({ gone: 1, suspended: 1, aborted: false });
        const account = await db.account.findUniqueOrThrow({ where: { id: users.leaver.id } });
        expect(account.enabled).toBe(false);
        expect(await db.lmcLogin.count({ where: { accountId: users.leaver.id } })).toBe(0);
        expect(await lmcAuth.verifyToken(leaverToken)).toBeNull();
        expect((await db.lmcDingtalkBinding.findUniqueOrThrow({ where: { accountId: users.leaver.id } })).offboardedAt).not.toBeNull();
        expect(await db.lmcAccessAudit.count({ where: { action: 'dingtalk.offboarding.suspend', targetId: users.leaver.id } })).toBe(1);
        // The bound admin (absent from DingTalk) and the unbound member were left alone.
        expect((await db.account.findUniqueOrThrow({ where: { id: users.admin.id } })).enabled).toBe(true);
        expect((await db.account.findUniqueOrThrow({ where: { id: users.free.id } })).enabled).toBe(true);
        // Manual restore only.
        const restore = await inject({ method: 'POST', url: `/v1/lmc/dingtalk/bindings/${users.leaver.id}/restore`, headers: { authorization: 'Bearer ' + adminToken, origin: ORIGIN } });
        expect(restore.statusCode).toBe(200);
        expect((await db.account.findUniqueOrThrow({ where: { id: users.leaver.id } })).enabled).toBe(true);
    });

    it('no response carried the secret or any DingTalk token', () => {
        for (const body of bodies) {
            expect(body).not.toContain(TEST_SECRETS.appSecret);
            expect(body).not.toContain(TEST_SECRETS.appToken);
            expect(body).not.toContain(TEST_SECRETS.userTokenPrefix);
        }
    });
});
