import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mockDb = vi.hoisted(() => ({
    account: {
        findUnique: vi.fn(),
        findFirst: vi.fn(),
        findMany: vi.fn(),
    },
    lmcAccessAudit: {
        create: vi.fn().mockResolvedValue({}),
    },
}));

vi.mock('@/storage/db', () => ({ db: mockDb }));

import {
    evaluateStaleRefreshWindow,
    executeStaleSessionAutoRefresh,
    formatWindowLabel,
    getStaleRefreshStatus,
    registerStaleRefreshMaintenanceRoutes,
    tickStaleSessionAutoRefreshScheduler,
    updateStaleRefreshConfig,
} from './staleSessionAutoRefresh';

const tempDirs: string[] = [];

function makeStatePath(): string {
    const dir = mkdtempSync(join(tmpdir(), 'yulor-stale-refresh-'));
    tempDirs.push(dir);
    return join(dir, 'stale-refresh.json');
}

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir) rmSync(dir, { recursive: true, force: true });
    }
    vi.clearAllMocks();
});

describe('staleSessionAutoRefresh', () => {
    it('evaluates Asia/Shanghai 01:15-01:20 daily window accurately including midnight wrap', () => {
        const cfg = {
            timezone: 'Asia/Shanghai',
            windowStartHour: 1,
            windowStartMinute: 15,
            windowDurationMinutes: 5,
        };
        expect(formatWindowLabel(cfg)).toBe('01:15–01:20 (Asia/Shanghai)');

        // 2026-12-10 01:14+08:00 -> outside
        expect(evaluateStaleRefreshWindow(Date.parse('2026-12-10T01:14:00+08:00'), cfg).inWindow).toBe(false);
        // 2026-12-10 01:15+08:00 -> inside
        const atStart = evaluateStaleRefreshWindow(Date.parse('2026-12-10T01:15:00+08:00'), cfg);
        expect(atStart.inWindow).toBe(true);
        expect(atStart.windowDate).toBe('2026-12-10');
        // 2026-12-10 01:20+08:00 -> inside
        expect(evaluateStaleRefreshWindow(Date.parse('2026-12-10T01:20:00+08:00'), cfg).inWindow).toBe(true);
        // 2026-12-10 01:21+08:00 -> outside
        expect(evaluateStaleRefreshWindow(Date.parse('2026-12-10T01:21:00+08:00'), cfg).inWindow).toBe(false);

        // Midnight wrap: 23:58 + 5min -> at 00:02 on Dec 11 belongs to logical windowDate Dec 10
        const wrapCfg = {
            timezone: 'Asia/Shanghai',
            windowStartHour: 23,
            windowStartMinute: 58,
            windowDurationMinutes: 5,
        };
        const wrapped = evaluateStaleRefreshWindow(Date.parse('2026-12-11T00:02:00+08:00'), wrapCfg);
        expect(wrapped.inWindow).toBe(true);
        expect(wrapped.windowDate).toBe('2026-12-10');
    });

    it('runs once per local day, refreshes only idle stale sessions with forceIfBusy=false, skips busy/current sessions, and sends optional admin summary push', async () => {
        const statePath = makeStatePath();
        const refreshedIds: Array<{ id: string; forceIfBusy?: boolean }> = [];
        const pushes: Array<{ userId: string; title: string; body: string }> = [];

        const deps = {
            statePath,
            staggerMs: 0,
            now: () => Date.parse('2026-12-10T01:17:00+08:00'),
            findPrimaryAdminId: async () => 'admin-1',
            listAdminNotifyIds: async () => ['admin-1'],
            listOnlineMachineIds: async () => ['m-work'],
            loadMachineSnapshot: async () => ({
                machineId: 'm-work',
                machineName: 'win-workstation',
                machineVersion: '1.2.237',
                online: true,
                totalActive: 4,
                staleCount: 3,
                busyCount: 1,
                ownerActive: 2,
                sharedActive: 2,
                sessions: [
                    { sessionId: 's-stale-idle-owner', accountId: 'admin-1', username: 'owner', adminNote: null, role: 'admin', title: 'Owner Idle', isCustomTitle: false, isOwnerSession: true, isSelf: true, engine: 'antigravity', version: '1.2.236', stale: true, busy: false, online: true, rssBytes: 100, lastActiveAt: 1, createdAt: 1 },
                    { sessionId: 's-stale-idle-member', accountId: 'm-1', username: 'alice', adminNote: null, role: 'member', title: 'Member Idle', isCustomTitle: false, isOwnerSession: false, isSelf: false, engine: 'antigravity', version: '1.2.235', stale: true, busy: false, online: true, rssBytes: 100, lastActiveAt: 1, createdAt: 1 },
                    { sessionId: 's-stale-busy', accountId: 'm-2', username: 'bob', adminNote: null, role: 'member', title: 'Member Busy', isCustomTitle: false, isOwnerSession: false, isSelf: false, engine: 'antigravity', version: '1.2.235', stale: true, busy: true, online: true, rssBytes: 100, lastActiveAt: 1, createdAt: 1 },
                    { sessionId: 's-current', accountId: 'admin-1', username: 'owner', adminNote: null, role: 'admin', title: 'Current', isCustomTitle: false, isOwnerSession: true, isSelf: true, engine: 'antigravity', version: '1.2.237', stale: false, busy: false, online: true, rssBytes: 100, lastActiveAt: 1, createdAt: 1 },
                ],
            }),
            refreshSession: async (_actorId: string, sessionId: string, opts?: { forceIfBusy?: boolean }) => {
                refreshedIds.push({ id: sessionId, forceIfBusy: opts?.forceIfBusy });
                return { status: 'refreshed' as const, kind: 'shared' as const };
            },
            notifyAdminPush: async (params: any) => {
                pushes.push({ userId: params.userId, title: params.title, body: params.body });
                return { result: 'sent' as const, tokens: 1 };
            },
        };

        // Outside window (01:10) -> does NOT trigger
        const early = await tickStaleSessionAutoRefreshScheduler({
            ...deps,
            now: () => Date.parse('2026-12-10T01:10:00+08:00'),
        });
        expect(early.triggered).toBe(false);

        // Inside window (01:17) -> triggers once
        const first = await tickStaleSessionAutoRefreshScheduler(deps);
        expect(first.triggered).toBe(true);
        expect(first.summary?.refreshed).toBe(2);
        expect(first.summary?.skippedBusy).toBe(1);
        expect(first.summary?.skippedCurrent).toBe(1);
        expect(first.summary?.failed).toBe(0);
        expect(refreshedIds).toEqual([
            { id: 's-stale-idle-owner', forceIfBusy: false },
            { id: 's-stale-idle-member', forceIfBusy: false },
        ]);
        expect(pushes).toHaveLength(1);
        expect(pushes[0].body).toContain('刷新 2 个');
        expect(pushes[0].body).toContain('跳过运行中 1 个');

        // Second tick on same calendar day (01:19) -> deduplicated (persisted on disk across restarts)
        const second = await tickStaleSessionAutoRefreshScheduler({
            ...deps,
            now: () => Date.parse('2026-12-10T01:19:00+08:00'),
        });
        expect(second.triggered).toBe(false);

        // Next day inside window (2026-12-11 01:16) -> triggers again!
        const nextDay = await tickStaleSessionAutoRefreshScheduler({
            ...deps,
            now: () => Date.parse('2026-12-11T01:16:00+08:00'),
        });
        expect(nextDay.triggered).toBe(true);
        expect(nextDay.summary?.localDate).toBe('2026-12-11');
        expect(getStaleRefreshStatus(statePath).lastRunDate).toBe('2026-12-11');
    });

    it('restricts maintenance routes strictly to full admin (blocks member, co_admin, and runtimeScope)', async () => {
        const statePath = makeStatePath();
        const app = fastify();
        let currentUserId = 'admin-1';
        let currentRuntimeScope: any = undefined;
        app.decorate('authenticate', async (request: any) => {
            request.userId = currentUserId;
            request.runtimeScope = currentRuntimeScope;
        });

        registerStaleRefreshMaintenanceRoutes(app, {
            statePath,
            staggerMs: 0,
            listOnlineMachineIds: async () => [],
        });
        await app.ready();

        // Full admin GET -> 200 with default 01:15-01:20 Asia/Shanghai enabled
        mockDb.account.findUnique.mockResolvedValue({ id: 'admin-1', role: 'admin', enabled: true });
        const getRes = await app.inject({ method: 'GET', url: '/v1/lmc/admin/maintenance/stale-refresh' });
        expect(getRes.statusCode).toBe(200);
        const body = getRes.json() as any;
        expect(body.config.enabled).toBe(true);
        expect(body.config.timezone).toBe('Asia/Shanghai');
        expect(body.config.windowStartHour).toBe(1);
        expect(body.config.windowStartMinute).toBe(15);
        expect(body.config.windowDurationMinutes).toBe(5);

        // Full admin PUT -> updates schedule
        const putRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/admin/maintenance/stale-refresh',
            payload: { windowStartHour: 3, windowStartMinute: 0, scope: 'shared', notifyAdmin: false },
        });
        expect(putRes.statusCode).toBe(200);
        expect((putRes.json() as any).config.windowStartHour).toBe(3);
        expect((putRes.json() as any).config.scope).toBe('shared');

        // Invalid timezone -> 400
        const badTz = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/admin/maintenance/stale-refresh',
            payload: { timezone: 'Mars/Olympus_Mons' },
        });
        expect(badTz.statusCode).toBe(400);

        // Full admin manual run-now -> 200
        const runRes = await app.inject({ method: 'POST', url: '/v1/lmc/admin/maintenance/stale-refresh/run-now' });
        expect(runRes.statusCode).toBe(200);
        expect((runRes.json() as any).summary.trigger).toBe('manual');

        // co_admin -> 403
        currentUserId = 'coadmin-1';
        mockDb.account.findUnique.mockResolvedValue({ id: 'coadmin-1', role: 'co_admin', enabled: true });
        expect((await app.inject({ method: 'GET', url: '/v1/lmc/admin/maintenance/stale-refresh' })).statusCode).toBe(403);
        expect((await app.inject({ method: 'POST', url: '/v1/lmc/admin/maintenance/stale-refresh/run-now' })).statusCode).toBe(403);

        // member -> 403
        currentUserId = 'member-1';
        mockDb.account.findUnique.mockResolvedValue({ id: 'member-1', role: 'member', enabled: true });
        expect((await app.inject({ method: 'PUT', url: '/v1/lmc/admin/maintenance/stale-refresh', payload: { enabled: false } })).statusCode).toBe(403);

        // runtimeScope -> 403 even for admin userId
        currentUserId = 'admin-1';
        currentRuntimeScope = { sessionId: 's-1' };
        mockDb.account.findUnique.mockResolvedValue({ id: 'admin-1', role: 'admin', enabled: true });
        expect((await app.inject({ method: 'GET', url: '/v1/lmc/admin/maintenance/stale-refresh' })).statusCode).toBe(403);

        await app.close();
    });

    it('respects scope filter when configured to owner-only', async () => {
        const statePath = makeStatePath();
        updateStaleRefreshConfig({ scope: 'owner', notifyAdmin: false }, 'admin-1', statePath);
        const refreshed: string[] = [];
        const summary = await executeStaleSessionAutoRefresh({
            trigger: 'manual',
            triggeredBy: 'admin-1',
            deps: {
                statePath,
                staggerMs: 0,
                listOnlineMachineIds: async () => ['m1'],
                loadMachineSnapshot: async () => ({
                    machineId: 'm1',
                    machineName: 'MacMini',
                    machineVersion: '1.2.237',
                    online: true,
                    totalActive: 2,
                    staleCount: 2,
                    busyCount: 0,
                    ownerActive: 1,
                    sharedActive: 1,
                    sessions: [
                        { sessionId: 's-owner', accountId: 'admin-1', username: 'owner', adminNote: null, role: 'admin', title: 'Owner', isCustomTitle: false, isOwnerSession: true, isSelf: true, engine: 'antigravity', version: '1.2.236', stale: true, busy: false, online: true, rssBytes: 0, lastActiveAt: 1, createdAt: 1 },
                        { sessionId: 's-shared', accountId: 'm1', username: 'alice', adminNote: null, role: 'member', title: 'Shared', isCustomTitle: false, isOwnerSession: false, isSelf: false, engine: 'antigravity', version: '1.2.236', stale: true, busy: false, online: true, rssBytes: 0, lastActiveAt: 1, createdAt: 1 },
                    ],
                }),
                refreshSession: async (_a, sid) => {
                    refreshed.push(sid);
                    return { status: 'refreshed', kind: 'owner' };
                },
            },
        });
        expect(refreshed).toEqual(['s-owner']);
        expect(summary.refreshed).toBe(1);
    });

    it('skips sessions that already have a pending refresh or are unstarted native Claude sessions', async () => {
        const statePath = makeStatePath();
        const refreshed: string[] = [];
        const summary = await executeStaleSessionAutoRefresh({
            trigger: 'manual',
            triggeredBy: 'admin-1',
            deps: {
                statePath,
                staggerMs: 0,
                listOnlineMachineIds: async () => ['m1'],
                loadMachineSnapshot: async () => ({
                    machineId: 'm1',
                    machineName: 'MacMini',
                    machineVersion: '1.2.266',
                    online: true,
                    totalActive: 3,
                    staleCount: 3,
                    busyCount: 0,
                    ownerActive: 3,
                    sharedActive: 0,
                    sessions: [
                        { sessionId: 's-eligible', accountId: 'admin-1', username: 'owner', adminNote: null, role: 'admin', title: 'Eligible', isCustomTitle: false, isOwnerSession: true, isSelf: true, engine: 'claude', version: '1.2.260', stale: true, busy: false, refreshPending: false, unstartedNative: false, online: true, rssBytes: 0, lastActiveAt: 1, createdAt: 1 },
                        { sessionId: 's-pending', accountId: 'admin-1', username: 'owner', adminNote: null, role: 'admin', title: 'Already Queued', isCustomTitle: false, isOwnerSession: true, isSelf: true, engine: 'claude', version: '1.2.260', stale: true, busy: false, refreshPending: true, unstartedNative: false, online: true, rssBytes: 0, lastActiveAt: 1, createdAt: 1 },
                        { sessionId: 's-unstarted-native', accountId: 'admin-1', username: 'owner', adminNote: null, role: 'admin', title: 'Unstarted Native', isCustomTitle: false, isOwnerSession: true, isSelf: true, engine: 'claude', version: '1.2.260', stale: true, busy: false, refreshPending: false, unstartedNative: true, online: true, rssBytes: 0, lastActiveAt: 1, createdAt: 1 },
                    ],
                }),
                refreshSession: async (_actorId: string, sessionId: string) => {
                    refreshed.push(sessionId);
                    return { status: 'refreshed' as const, kind: 'owner' as const };
                },
            },
        });
        expect(refreshed).toEqual(['s-eligible']);
        expect(summary.refreshed).toBe(1);
        expect(summary.skippedBusy).toBe(2);
    });
});
