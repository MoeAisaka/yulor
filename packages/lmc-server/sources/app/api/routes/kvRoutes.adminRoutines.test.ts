import { describe, expect, it, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';

const mocks = vi.hoisted(() => ({
    accountFindUnique: vi.fn(),
    accountFindMany: vi.fn(),
    kvFindMany: vi.fn(),
    policyList: vi.fn(),
}));

vi.mock('@/app/kv/kvGet', () => ({ kvGet: vi.fn(async () => null) }));
vi.mock('@/storage/db', () => ({
    db: {
        account: {
            findUnique: mocks.accountFindUnique,
            findMany: mocks.accountFindMany,
        },
        userKVStore: {
            findMany: mocks.kvFindMany,
        },
    },
}));

vi.mock('@/lmc/access/memberPolicies', () => ({
    memberPolicyStore: {
        list: mocks.policyList,
    },
}));

vi.mock('@/utils/log', () => ({
    log: vi.fn(),
}));

import { kvRoutes, parseStoredRoutinesBuffer } from './kvRoutes';

function buildApp(auth: { userId: string; runtimeScope?: { sessionId: string; machineId: string } }) {
    const app = Fastify();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    app.decorate('authenticate', async (request: any) => {
        request.userId = auth.userId;
        if (auth.runtimeScope) request.runtimeScope = auth.runtimeScope;
    });
    kvRoutes(app as any);
    return app;
}

describe('GET /v1/lmc/admin/routines', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('rejects regular member accounts with 403', async () => {
        mocks.accountFindUnique.mockResolvedValue({ id: 'member-1', role: 'member', enabled: true });
        const app = buildApp({ userId: 'member-1' });
        const res = await app.inject({ method: 'GET', url: '/v1/lmc/admin/routines' });
        expect(res.statusCode).toBe(403);
        expect(mocks.kvFindMany).not.toHaveBeenCalled();
    });

    it('rejects session runtimeScope tokens with 403 even for admin accounts', async () => {
        const app = buildApp({ userId: 'admin-1', runtimeScope: { sessionId: 's1', machineId: 'm1' } });
        const res = await app.inject({ method: 'GET', url: '/v1/lmc/admin/routines' });
        expect(res.statusCode).toBe(403);
        expect(mocks.accountFindUnique).not.toHaveBeenCalled();
    });

    it('returns per-account grouped routines summary for admin with Cron/TZ/maxRuns intact', async () => {
        mocks.accountFindUnique.mockResolvedValue({ id: 'admin-1', role: 'admin', enabled: true });
        mocks.kvFindMany.mockResolvedValue([
            {
                accountId: 'member-2',
                version: 3,
                updatedAt: new Date('2026-12-08T10:00:00Z'),
                value: Buffer.from(JSON.stringify({
                    version: 1,
                    routines: [
                        {
                            id: 'rt-m1',
                            title: 'Member Daily',
                            sessionId: 'sess-m1',
                            prompt: 'Run daily check',
                            scheduleKind: 'daily',
                            timeOfDay: '09:00',
                            enabled: true,
                        },
                    ],
                }), 'utf8'),
            },
            {
                accountId: 'admin-1',
                version: 5,
                updatedAt: new Date('2026-12-08T14:00:00Z'),
                value: Buffer.from(JSON.stringify({
                    version: 1,
                    routines: [
                        {
                            id: 'rt-a1',
                            title: 'FOMC Alert',
                            sessionId: 'sess-quant',
                            prompt: 'Run pre-FOMC check',
                            scheduleKind: 'cron',
                            cronExpression: '0 18 9 12 *',
                            timezone: 'UTC',
                            maxRuns: 1,
                            runCount: 0,
                            enabled: true,
                        },
                        {
                            id: 'rt-a2',
                            title: 'Paused Job',
                            sessionId: 'sess-quant',
                            prompt: 'Old check',
                            scheduleKind: 'weekdays',
                            timeOfDay: '08:00',
                            enabled: false,
                        },
                    ],
                }), 'utf8'),
            },
        ]);
        mocks.accountFindMany.mockResolvedValue([
            { id: 'admin-1', username: 'owner', role: 'admin', enabled: true },
            { id: 'member-2', username: 'alice', role: 'member', enabled: true },
        ]);
        mocks.policyList.mockReturnValue({
            'member-2': { adminNote: '研发-小爱' },
        });

        const app = buildApp({ userId: 'admin-1' });
        const res = await app.inject({ method: 'GET', url: '/v1/lmc/admin/routines' });
        expect(res.statusCode).toBe(200);
        const body = res.json();
        expect(body.totalAccounts).toBe(2);
        expect(body.totalRoutines).toBe(3);
        expect(body.totalEnabled).toBe(2);
        expect(body.accounts[0].accountId).toBe('admin-1');
        expect(body.accounts[0].isSelf).toBe(true);
        expect(body.accounts[0].routines[0]).toMatchObject({
            scheduleKind: 'cron',
            cronExpression: '0 18 9 12 *',
            timezone: 'UTC',
            maxRuns: 1,
        });
        expect(body.accounts[1]).toMatchObject({
            accountId: 'member-2',
            username: 'alice',
            adminNote: '研发-小爱',
            totalCount: 1,
            enabledCount: 1,
        });
    });

    it('parses both raw UTF-8 and base64-encoded routine KV payloads safely', () => {
        const rawJson = JSON.stringify({
            version: 1,
            routines: [{
                id: 'rt-1',
                title: 'Cron Job',
                sessionId: 's1',
                prompt: 'ping',
                scheduleKind: 'cron',
                cronExpression: '0 8 * * 1-5',
                enabled: true,
            }],
        });
        expect(parseStoredRoutinesBuffer(Buffer.from(rawJson, 'utf8'))).toHaveLength(1);
        expect(parseStoredRoutinesBuffer(Buffer.from(Buffer.from(rawJson, 'utf8').toString('base64'), 'utf8'))).toHaveLength(1);
        expect(parseStoredRoutinesBuffer(Buffer.from('not-json', 'utf8'))).toEqual([]);
    });

    it('preserves isolated_worker, reportToHub, workerSessionId, lastSummary, and pendingRunAt across admin round-trip parsing', () => {
        const rawJson = JSON.stringify({
            version: 1,
            routines: [{
                id: 'rt-iso',
                title: 'Isolated Routine',
                sessionId: 'hub-1',
                prompt: 'check',
                scheduleKind: 'daily',
                timeOfDay: '09:00',
                enabled: true,
                executionMode: 'isolated_worker',
                reportToHub: 'always',
                workerSessionId: 'worker-42',
                lastSummary: 'All healthy',
                pendingRunAt: 1798200000000,
            }],
        });
        const parsed = parseStoredRoutinesBuffer(Buffer.from(rawJson, 'utf8'));
        expect(parsed).toHaveLength(1);
        expect(parsed[0]).toMatchObject({
            id: 'rt-iso',
            executionMode: 'isolated_worker',
            reportToHub: 'always',
            workerSessionId: 'worker-42',
            lastSummary: 'All healthy',
            pendingRunAt: 1798200000000,
        });
    });

    it('preserves cyber-employee persona fields and ignores unrecognized future agentIcon values without dropping the routine', () => {
        const rawJson = JSON.stringify({
            version: 1,
            routines: [
                {
                    id: 'rt-persona',
                    title: 'Morning Patrol',
                    sessionId: 'hub-1',
                    prompt: 'check',
                    scheduleKind: 'daily',
                    timeOfDay: '08:30',
                    enabled: true,
                    agentName: '晨间巡检官',
                    agentRole: '巡检专员',
                    agentIcon: 'radar',
                },
                {
                    id: 'rt-future-icon',
                    title: 'Future Icon Routine',
                    sessionId: 'hub-1',
                    prompt: 'check',
                    scheduleKind: 'daily',
                    timeOfDay: '09:00',
                    enabled: true,
                    agentName: '未来专员',
                    agentRole: '数据哨兵',
                    agentIcon: 'future_v9_icon',
                },
            ],
        });
        const parsed = parseStoredRoutinesBuffer(Buffer.from(rawJson, 'utf8'));
        expect(parsed).toHaveLength(2);
        expect(parsed[0]).toMatchObject({
            id: 'rt-persona',
            agentName: '晨间巡检官',
            agentRole: '巡检专员',
            agentIcon: 'radar',
        });
        expect(parsed[1]).toMatchObject({
            id: 'rt-future-icon',
            agentName: '未来专员',
            agentRole: '数据哨兵',
        });
        expect(parsed[1].agentIcon).toBeUndefined();
    });
});

it('supports empty routine polls without changing legacy missing-key or runtime access behavior', async () => {
    const app = buildApp({ userId: 'member' });
    const url = '/v1/kv/lmc%3Aroutines%3Av1';
    expect((await app.inject({ url })).statusCode).toBe(404);
    const result = await app.inject({ url: url + '?missing=empty' });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toBeNull();
    expect(result.headers['cache-control']).toBe('no-store');
    expect((await app.inject({ url: '/v1/kv/other?missing=empty' })).statusCode).toBe(404);
    const scoped = buildApp({ userId: 'member', runtimeScope: { sessionId: 's', machineId: 'm' } });
    expect((await scoped.inject({ url: '/v1/kv/other?missing=empty' })).statusCode).toBe(403);
    await app.close();
    await scoped.close();
});
