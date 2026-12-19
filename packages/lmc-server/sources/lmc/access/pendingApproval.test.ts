import Fastify, { type FastifyInstance } from 'fastify';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({
    middleware: null as any,
    connection: null as any,
    verify: vi.fn(),
    role: vi.fn(),
    session: vi.fn(),
    machine: vi.fn(),
}));
vi.mock('socket.io', () => ({ Server: class {
    use(callback: any) { mock.middleware = callback; }
    on(_event: string, callback: any) { mock.connection = callback; }
} }));
vi.mock('@/storage/db', () => ({ db: {
    account: { findUnique: mock.role },
    session: { findFirst: mock.session },
    machine: { findFirst: mock.machine },
} }));
vi.mock('@/app/auth/auth', () => ({ auth: { verifyToken: mock.verify } }));
vi.mock('@/lmc/auth', () => ({ authRevocations: { on: vi.fn(), off: vi.fn() } }));
vi.mock('@/app/events/eventRouter', () => ({ eventRouter: { init: vi.fn(), addConnection: vi.fn(), removeConnection: vi.fn(), emitEphemeral: vi.fn() }, buildMachineActivityEphemeral: vi.fn() }));
vi.mock('@/lmc/access/sessionNotifications', () => ({ initSessionNotifications: vi.fn() }));
vi.mock('@/lmc/access/execution', () => ({ initSharedExecution: vi.fn() }));
vi.mock('@/utils/log', () => ({ log: vi.fn(), debug: vi.fn() }));
vi.mock('@/app/monitoring/metrics2', () => ({
    getMetricsLabelsFromSocket: () => ({ client: 'test' }),
    redisStreamLagMsGauge: { set: vi.fn() },
    websocketConnectionsGauge: { inc: vi.fn(), dec: vi.fn() },
    websocketEventsCounter: { inc: vi.fn() },
}));
vi.mock('@/app/api/socket/usageHandler', () => ({ usageHandler: vi.fn() }));
vi.mock('@/app/api/usageAnalytics', () => ({ usageAnalyticsHandler: vi.fn() }));
vi.mock('@/app/api/socket/rpcHandler', () => ({ rpcHandler: vi.fn() }));
vi.mock('@/app/api/socket/pingHandler', () => ({ pingHandler: vi.fn() }));
vi.mock('@/app/api/socket/sessionUpdateHandler', () => ({ sessionUpdateHandler: vi.fn() }));
vi.mock('@/app/api/socket/machineUpdateHandler', () => ({ machineUpdateHandler: vi.fn() }));
vi.mock('@/app/api/socket/artifactUpdateHandler', () => ({ artifactUpdateHandler: vi.fn() }));
vi.mock('@/app/api/socket/accessKeyHandler', () => ({ accessKeyHandler: vi.fn() }));

import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { startSocket, SOCKET_TOKEN_CACHE_TTL_MS } from '@/app/api/socket';
import { authRevocations } from '@/lmc/auth';
import { memberPolicyStore } from './memberPolicies';
import { isPendingApprovalAllowedRoute, isPendingApprovalBlocked, PENDING_APPROVAL_CODE } from './pendingApproval';

const PENDING = 'acct-pending';
const MEMBER = 'acct-member';
const ADMIN = 'acct-admin';
const tokenFor = (id: string) => (id + '_').padEnd(43, 'x');
const TOKENS = new Map([PENDING, MEMBER, ADMIN].map((id) => [tokenFor(id), id]));
const ROLES: Record<string, string> = { [PENDING]: 'member', [MEMBER]: 'member', [ADMIN]: 'admin' };

let dataDir = '';
const prevEnv = { DATA_DIR: process.env.DATA_DIR, MULTI: process.env.LMC_MULTI_ACCOUNT_ENABLED };

beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'lmc-pending-'));
    process.env.DATA_DIR = dataDir;
    process.env.LMC_MULTI_ACCOUNT_ENABLED = '1';
    vi.clearAllMocks();
    mock.verify.mockImplementation(async (token: string) => (TOKENS.has(token) ? { userId: TOKENS.get(token)!, kind: 'web' } : null));
    mock.role.mockImplementation(async ({ where }: { where: { id: string } }) => (ROLES[where.id] ? { role: ROLES[where.id] } : null));
    mock.session.mockResolvedValue({ id: 'session' });
    mock.machine.mockResolvedValue({ id: 'machine' });
    memberPolicyStore.setApprovalPending(PENDING, true, 'system', { adminNote: '张三', requestedAt: 1_700_000_000_000 });
});

afterEach(() => {
    for (const [key, value] of [['DATA_DIR', prevEnv.DATA_DIR], ['LMC_MULTI_ACCOUNT_ENABLED', prevEnv.MULTI]] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
    rmSync(dataDir, { recursive: true, force: true });
});

describe('isPendingApprovalAllowedRoute', () => {
    it('allows only the waiting-screen routes and identity-free public routes', () => {
        for (const [method, path] of [
            ['GET', '/v1/lmc/session'], ['POST', '/v1/lmc/logout'], ['GET', '/v1/lmc/accounts/me'],
            ['GET', '/v1/lmc/dingtalk/me'], ['GET', '/v1/account/profile'], ['HEAD', '/v1/lmc/accounts/me'],
            ['GET', '/v1/lmc/setup/status'], ['GET', '/v1/lmc/dingtalk/callback'], ['post', '/v1/lmc/dingtalk/login/start'],
        ]) expect(isPendingApprovalAllowedRoute(method, path), `${method} ${path}`).toBe(true);
        for (const [method, path] of [
            ['POST', '/v1/lmc/session'], ['GET', '/v1/lmc/logout'], ['GET', '/v1/sessions'], ['GET', '/v1/machines'],
            ['GET', '/v1/kv'], ['GET', '/v1/lmc/marketplace'], ['GET', '/v1/lmc/shared-machines'], ['POST', '/v1/lmc/terminal'],
            ['GET', '/v1/lmc/accounts/me/'], ['GET', '//v1/lmc/accounts/me'], ['GET', '/v1/lmc/accounts/%6De'],
            ['GET', '/v1/lmc/accounts'], ['DELETE', '/v1/lmc/dingtalk/me/binding'], ['POST', '/v1/lmc/dingtalk/bind/start'],
            ['POST', '/v1/auth/response'], ['GET', '/v1/lmc/identity'],
        ]) expect(isPendingApprovalAllowedRoute(method, path), `${method} ${path}`).toBe(false);
    });
});

describe('memberPolicyStore approval state', () => {
    it('caches, survives other fields, invalidates on write and follows DATA_DIR', () => {
        expect(memberPolicyStore.isApprovalPending(PENDING)).toBe(true);
        expect(memberPolicyStore.getApprovalState(PENDING)).toEqual({ pending: true, requestedAt: 1_700_000_000_000 });
        expect(memberPolicyStore.getAdminNote(PENDING)).toBe('张三');
        memberPolicyStore.set(PENDING, { promptReviewLevel: 'strict' }, ADMIN);
        expect(memberPolicyStore.isApprovalPending(PENDING)).toBe(true);
        memberPolicyStore.setApprovalPending(PENDING, false, ADMIN);
        expect(memberPolicyStore.isApprovalPending(PENDING)).toBe(false);
        expect(memberPolicyStore.hasAnyApprovalPending()).toBe(false);
        expect(memberPolicyStore.getAdminNote(PENDING)).toBe('张三');
        // External write (another process) is picked up through mtime/size.
        writeFileSync(join(dataDir, 'lmc-member-policies.json'), JSON.stringify({ schemaVersion: 1, accounts: { other: { approvalPending: true, approvalRequestedAt: 5 } } }));
        expect(memberPolicyStore.getApprovalState('other')).toEqual({ pending: true, requestedAt: 5 });
        const otherDir = mkdtempSync(join(tmpdir(), 'lmc-pending-other-'));
        try {
            process.env.DATA_DIR = otherDir;
            expect(memberPolicyStore.hasAnyApprovalPending()).toBe(false);
        } finally {
            process.env.DATA_DIR = dataDir;
            rmSync(otherDir, { recursive: true, force: true });
        }
    });

    it('truncates an over-long DingTalk name into the 64-char admin note', () => {
        memberPolicyStore.setApprovalPending('acct-long', true, 'system', { adminNote: '名'.repeat(80) });
        expect(memberPolicyStore.getAdminNote('acct-long')).toBe('名'.repeat(64));
    });
});

describe('isPendingApprovalBlocked', () => {
    it('never blocks admins, blocks pending members, fails closed when the role lookup fails', async () => {
        expect(await isPendingApprovalBlocked(PENDING, async () => 'member')).toBe(true);
        expect(await isPendingApprovalBlocked(MEMBER, async () => 'member')).toBe(false);
        memberPolicyStore.setApprovalPending(ADMIN, true, 'system'); // tampered JSON
        expect(await isPendingApprovalBlocked(ADMIN, async () => 'admin')).toBe(false);
        expect(await isPendingApprovalBlocked(PENDING, async () => { throw new Error('db down'); })).toBe(true);
        process.env.LMC_MULTI_ACCOUNT_ENABLED = '0';
        expect(await isPendingApprovalBlocked(PENDING, async () => 'member')).toBe(false);
    });
});

describe('HTTP guard (enableAuthentication preHandler)', () => {
    const apps: FastifyInstance[] = [];
    afterEach(async () => { while (apps.length) await apps.pop()!.close(); });

    async function buildApp() {
        const app = Fastify();
        apps.push(app);
        enableAuthentication(app as any);
        const ok = async () => ({ ok: true });
        for (const path of ['/v1/sessions', '/v1/machines', '/v1/kv', '/v1/lmc/marketplace', '/v1/lmc/shared-machines', '/v1/lmc/accounts/me', '/v1/lmc/dingtalk/me', '/v1/account/profile', '/v1/lmc/session', '/v1/lmc/identity', '/index.html']) {
            app.get(path, ok);
        }
        for (const path of ['/v1/lmc/terminal', '/v1/lmc/logout', '/v1/lmc/accounts/x/approve', '/v1/auth/response', '/v1/lmc/cluster/runs']) app.post(path, ok);
        await app.ready();
        return app;
    }
    const bearer = (id: string) => ({ authorization: 'Bearer ' + tokenFor(id) });
    const cookie = (id: string) => ({ cookie: 'theme=dark; lmc_session=' + tokenFor(id) });

    it('refuses a pending account on every non-allowlisted API with 403 pending_approval', async () => {
        const app = await buildApp();
        for (const [method, url] of [
            ['GET', '/v1/sessions'], ['GET', '/v1/machines'], ['GET', '/v1/kv?x=1'], ['GET', '/v1/lmc/marketplace'],
            ['GET', '/v1/lmc/shared-machines'], ['POST', '/v1/lmc/terminal'], ['POST', '/v1/lmc/accounts/x/approve'],
        ] as const) {
            const res = await app.inject({ method, url, headers: bearer(PENDING) });
            expect(res.statusCode, `${method} ${url}`).toBe(403);
            expect(res.json()).toEqual({ error: '账号待管理员分配权限，暂不可用', code: PENDING_APPROVAL_CODE });
        }
    });

    it('lets a pending account reach the waiting-screen routes', async () => {
        const app = await buildApp();
        for (const [method, url] of [
            ['GET', '/v1/lmc/accounts/me'], ['GET', '/v1/lmc/dingtalk/me'], ['POST', '/v1/lmc/logout'],
            ['GET', '/v1/lmc/session'], ['GET', '/v1/account/profile'],
        ] as const) {
            const res = await app.inject({ method, url, headers: { ...bearer(PENDING), ...cookie(PENDING) } });
            expect(res.statusCode, `${method} ${url}`).toBe(200);
        }
    });

    it('refuses cookie-only API calls of a pending account but keeps static assets reachable', async () => {
        const app = await buildApp();
        const identity = await app.inject({ method: 'GET', url: '/v1/lmc/identity', headers: cookie(PENDING) });
        expect(identity.statusCode).toBe(403);
        expect(identity.json().code).toBe(PENDING_APPROVAL_CODE);
        // Shadowing with an unknown parent-domain cookie or >8 malformed cookies cannot bypass the gate.
        const shadowed = await app.inject({
            method: 'GET',
            url: '/v1/lmc/identity',
            headers: { cookie: `lmc_session=${'z'.repeat(43)}; lmc_session=${tokenFor(PENDING)}` },
        });
        expect(shadowed.statusCode).toBe(403);
        expect(shadowed.json().code).toBe(PENDING_APPROVAL_CODE);
        const junkPrefix = Array.from({ length: 10 }, (_, i) => `lmc_session=bad${i}`).join('; ');
        const junkPadded = await app.inject({
            method: 'GET',
            url: '/v1/lmc/identity',
            headers: { cookie: `${junkPrefix}; lmc_session=${tokenFor(PENDING)}` },
        });
        expect(junkPadded.statusCode).toBe(403);
        expect(junkPadded.json().code).toBe(PENDING_APPROVAL_CODE);
        expect((await app.inject({ method: 'GET', url: '/index.html', headers: cookie(PENDING) })).statusCode).toBe(200);
        expect((await app.inject({ method: 'GET', url: '/v1/lmc/session', headers: cookie(PENDING) })).statusCode).toBe(200);
    });

    it('leaves approved members, admins (even if tampered pending), unknown tokens and single-account mode untouched', async () => {
        const app = await buildApp();
        expect((await app.inject({ method: 'GET', url: '/v1/sessions', headers: bearer(MEMBER) })).statusCode).toBe(200);
        memberPolicyStore.setApprovalPending(ADMIN, true, 'system');
        expect((await app.inject({ method: 'GET', url: '/v1/sessions', headers: bearer(ADMIN) })).statusCode).toBe(200);
        expect((await app.inject({ method: 'GET', url: '/v1/sessions', headers: { authorization: 'Bearer ' + 'z'.repeat(43) } })).statusCode).toBe(200);
        process.env.LMC_MULTI_ACCOUNT_ENABLED = '0';
        expect((await app.inject({ method: 'GET', url: '/v1/sessions', headers: bearer(PENDING) })).statusCode).toBe(200);
    });

    it('refuses bare Authorization tokens (without Bearer prefix) on custom-auth routes', async () => {
        const app = await buildApp();
        for (const [method, url] of [
            ['POST', '/v1/auth/response'],
            ['GET', '/v1/lmc/shared-machines'],
            ['GET', '/v1/sessions'],
        ] as const) {
            const res = await app.inject({ method, url, headers: { authorization: tokenFor(PENDING) } });
            expect(res.statusCode, `bare ${method} ${url}`).toBe(403);
            expect(res.json()).toEqual({ error: '账号待管理员分配权限，暂不可用', code: PENDING_APPROVAL_CODE });
        }
        // Approved member with bare token is still unaffected.
        expect((await app.inject({ method: 'GET', url: '/v1/lmc/shared-machines', headers: { authorization: tokenFor(MEMBER) } })).statusCode).toBe(200);
    });

    it('retains pending gate and refuses destructive overwrite if lmc-member-policies.json is corrupt', async () => {
        const { writeFileSync } = await import('node:fs');
        const { join } = await import('node:path');
        const app = await buildApp();
        // Prime the in-memory pending cache cleanly.
        expect(memberPolicyStore.isApprovalPending(PENDING)).toBe(true);
        writeFileSync(join(process.env.DATA_DIR!, 'lmc-member-policies.json'), '{corrupt json', 'utf8');
        // Gate stays active rather than failing open.
        expect(memberPolicyStore.isApprovalPending(PENDING)).toBe(true);
        expect((await app.inject({ method: 'GET', url: '/v1/sessions', headers: bearer(PENDING) })).statusCode).toBe(403);
        // Mutations refuse to overwrite corrupt state as empty.
        expect(() => memberPolicyStore.setAdminNote(MEMBER, 'note', ADMIN)).toThrow(/损坏|corrupt/i);
    });

    it('unblocks immediately once approved', async () => {
        const app = await buildApp();
        expect((await app.inject({ method: 'GET', url: '/v1/machines', headers: bearer(PENDING) })).statusCode).toBe(403);
        memberPolicyStore.setApprovalPending(PENDING, false, ADMIN);
        expect((await app.inject({ method: 'GET', url: '/v1/machines', headers: bearer(PENDING) })).statusCode).toBe(200);
    });

    it('enforces pending-approval and group-bot runtimeScope gates even with lowercase or tab-separated Bearer headers', async () => {
        const app = await buildApp();

        // Pending account cannot bypass via lowercase "bearer" or tab separator
        for (const header of [`bearer ${tokenFor(PENDING)}`, `BEARER\t${tokenFor(PENDING)}`]) {
            const res = await app.inject({ method: 'GET', url: '/v1/sessions', headers: { authorization: header } });
            expect(res.statusCode, header).toBe(403);
            expect(res.json()).toEqual({ error: '账号待管理员分配权限，暂不可用', code: PENDING_APPROVAL_CODE });
        }

        // Group-bot session token cannot bypass global runtimeScope via lowercase "bearer" or tab separator
        const groupTok = 'group_session_token_'.padEnd(43, 'g');
        mock.verify.mockImplementation(async (token: string) => {
            if (token === groupTok) {
                return { userId: MEMBER, kind: 'session', extras: { sessionId: 's-grp', machineId: 'm-1', botMode: 'group' } };
            }
            return TOKENS.has(token) ? { userId: TOKENS.get(token)!, kind: 'web' } : null;
        });
        for (const header of [`Bearer ${groupTok}`, `bearer ${groupTok}`, `BEARER\t${groupTok}`]) {
            const res = await app.inject({
                method: 'POST',
                url: '/v1/lmc/cluster/runs',
                headers: { authorization: header },
                payload: { engine: 'claude', hubSessionId: 's-grp' },
            });
            expect(res.statusCode, header).toBe(403);
        }
    });
});

describe('Socket.IO guard', () => {
    beforeEach(() => {
        vi.stubEnv('REDIS_URL', '');
        startSocket({ server: {}, addHook: vi.fn() } as any);
    });
    const handshake = (id: string) => ({ handshake: { headers: {}, auth: { token: tokenFor(id) } }, data: {} as Record<string, unknown> });

    it('rejects the handshake of a pending account fail-closed', async () => {
        const socket = handshake(PENDING), next = vi.fn();
        await mock.middleware(socket, next);
        expect(next).toHaveBeenCalledExactlyOnceWith(new Error('Account pending approval'));
        expect(socket.data.userId).toBeUndefined();
        // Role lookup failure also refuses.
        mock.role.mockRejectedValueOnce(new Error('db down'));
        const again = handshake(PENDING), denied = vi.fn();
        await mock.middleware(again, denied);
        expect(denied).toHaveBeenCalledExactlyOnceWith(new Error('Account pending approval'));
    });

    it('admits approved members and admins', async () => {
        for (const id of [MEMBER, ADMIN]) {
            const socket = handshake(id), next = vi.fn();
            await mock.middleware(socket, next);
            expect(next).toHaveBeenCalledExactlyOnceWith();
            expect(socket.data.userId).toBe(id);
        }
    });

    it('drops packets and disconnects a live socket whose account is pending', async () => {
        const socket = handshake(MEMBER), next = vi.fn();
        await mock.middleware(socket, next);
        const packetMiddlewares: any[] = [];
        const live = Object.assign(socket, {
            id: 's1',
            use: (fn: any) => packetMiddlewares.push(fn),
            on: vi.fn(), once: vi.fn(), join: vi.fn(),
            disconnect: vi.fn(),
        });
        mock.connection(live);
        memberPolicyStore.setApprovalPending(MEMBER, true, 'system');
        const packetNext = vi.fn();
        await packetMiddlewares[0](['rpc-call', {}], packetNext);
        expect(live.disconnect).toHaveBeenCalledWith(true);
        expect(packetNext).not.toHaveBeenCalled();
    });

    const connectLive = async (id: string) => {
        const socket = handshake(id), next = vi.fn();
        await mock.middleware(socket, next);
        const packetMiddlewares: any[] = [];
        const live = Object.assign(socket, {
            id: `live-${id}`,
            use: (fn: any) => packetMiddlewares.push(fn),
            on: vi.fn(), once: vi.fn(), join: vi.fn(),
            disconnect: vi.fn(),
        });
        mock.connection(live);
        return { live, packet: (event = 'rpc-call') => { const n = vi.fn(); return packetMiddlewares[0]([event, {}], n).then(() => n); } };
    };

    it('reuses a positive token check for 5 seconds but still checks pending approval on every packet', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            const { live, packet } = await connectLive(MEMBER);
            mock.verify.mockClear();
            expect(await packet()).toHaveBeenCalledExactlyOnceWith();
            expect(await packet()).toHaveBeenCalledExactlyOnceWith();
            expect(mock.verify).toHaveBeenCalledTimes(1);
            // Pending approval is not cached: the very next packet within the TTL is refused.
            memberPolicyStore.setApprovalPending(MEMBER, true, 'system');
            expect(await packet()).not.toHaveBeenCalled();
            expect(live.disconnect).toHaveBeenCalledWith(true);
            expect(mock.verify).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('re-verifies after the TTL and immediately after any revocation event', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            const { live, packet } = await connectLive(ADMIN);
            mock.verify.mockClear();
            await packet();
            vi.setSystemTime(Date.now() + SOCKET_TOKEN_CACHE_TTL_MS + 1);
            await packet();
            expect(mock.verify).toHaveBeenCalledTimes(2);
            // A revocation (even one naming another account) clears the cache at once.
            const userHandler = (authRevocations.on as any).mock.calls.filter(([event]: [string]) => event === 'user').at(-1)[1];
            mock.verify.mockResolvedValue(null);
            userHandler('someone-else');
            expect(live.disconnect).not.toHaveBeenCalled();
            expect(await packet()).not.toHaveBeenCalled();
            expect(mock.verify).toHaveBeenCalledTimes(3);
            expect(live.disconnect).toHaveBeenCalledWith(true);
        } finally {
            vi.useRealTimers();
        }
    });
});
