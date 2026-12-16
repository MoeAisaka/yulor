import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const mocks = vi.hoisted(() => ({
    accountFindUnique: vi.fn(),
    auditCreate: vi.fn(async () => ({})),
    broadcastUserScopedEphemeral: vi.fn(),
}));

vi.mock('@/storage/db', () => ({
    db: {
        account: { findUnique: mocks.accountFindUnique },
        lmcAccessAudit: { create: mocks.auditCreate },
    },
}));

vi.mock('@/app/events/eventRouter', () => ({
    eventRouter: {
        broadcastUserScopedEphemeral: mocks.broadcastUserScopedEphemeral,
    },
}));

import {
    clearPlatformNotice,
    completeRestartingPlatformNoticeOnStartup,
    computeRecommendedExpectedMs,
    getPublicPlatformNotice,
    markPlatformNoticeRestartingBeforeShutdown,
    registerPlatformNoticeRoutes,
    setPlatformNotice,
} from './platformNotice';

describe('platformNotice lifecycle & routes', () => {
    let tempDir = '';
    let statePath = '';

    beforeEach(() => {
        tempDir = mkdtempSync(join(tmpdir(), 'lmc-platform-notice-'));
        statePath = join(tempDir, 'platform-notice.json');
        mocks.accountFindUnique.mockReset();
        mocks.auditCreate.mockClear();
        mocks.broadcastUserScopedEphemeral.mockClear();
    });

    afterEach(() => {
        rmSync(tempDir, { recursive: true, force: true });
    });

    it('computes recommended P80 expectedMs only once >= 3 valid restart samples exist', () => {
        expect(computeRecommendedExpectedMs([])).toBeNull();
        expect(computeRecommendedExpectedMs([12_000, 18_000])).toBeNull();
        expect(computeRecommendedExpectedMs([12_100, 18_400, 24_200])).toBe(25_000);
        expect(computeRecommendedExpectedMs([10_000, 15_000, 20_000, 25_000, 42_300])).toBe(25_000);
        expect(computeRecommendedExpectedMs([100, 999_999_999, 12_000, 15_000])).toBeNull();
    });

    it('transitions scheduled -> restarting before shutdown -> completed on startup and records duration samples', async () => {
        const broadcasts: Array<{ type: 'platform-notice'; notice: unknown; serverNow: number }> = [];
        let clock = 1_700_000_000_000;
        const deps = {
            statePath,
            now: () => clock,
            broadcast: (payload: { type: 'platform-notice'; notice: unknown; serverNow: number }) => broadcasts.push(payload),
            flushDelayMs: 0,
        };

        const scheduled = setPlatformNotice({
            kind: 'update',
            phase: 'scheduled',
            note: { zh: '常规升级', en: 'Routine update' },
        }, deps);
        expect(scheduled.notice?.phase).toBe('scheduled');
        expect(scheduled.notice?.startsAt).toBe(clock + 120_000);
        expect(scheduled.notice?.expectedMs).toBeNull();
        expect(broadcasts).toHaveLength(1);

        clock += 120_000;
        const restarting = await markPlatformNoticeRestartingBeforeShutdown(deps);
        expect(restarting.id).toBe(scheduled.notice?.id);
        expect(restarting.phase).toBe('restarting');
        expect(restarting.revision).toBe(2);
        expect(broadcasts).toHaveLength(2);

        clock += 22_500;
        const completed = completeRestartingPlatformNoticeOnStartup(deps);
        expect(completed?.phase).toBe('completed');
        expect(completed?.actualMs).toBe(22_500);
        expect(completed?.revision).toBe(3);

        // Completed notice remains readable within 5m, then expires cleanly.
        expect(getPublicPlatformNotice(deps).notice?.phase).toBe('completed');
        clock += 5 * 60_000 + 1;
        expect(getPublicPlatformNotice(deps).notice).toBeNull();

        // Two more automatic restarts populate P80 estimate (>= 3 samples).
        for (const dur of [18_200, 31_400]) {
            await markPlatformNoticeRestartingBeforeShutdown(deps);
            clock += dur;
            completeRestartingPlatformNoticeOnStartup(deps);
        }
        expect(getPublicPlatformNotice(deps).recommendedExpectedMs).toBe(32_000);
    });

    it('enforces public GET without auth and full-admin-only PUT/DELETE (rejecting member, co_admin, runtimeScope)', async () => {
        const app = Fastify();
        const roleByToken: Record<string, { userId: string; role: 'admin' | 'co_admin' | 'member'; runtimeScope?: string }> = {
            admin: { userId: 'u-admin', role: 'admin' },
            coadmin: { userId: 'u-coadmin', role: 'co_admin' },
            member: { userId: 'u-member', role: 'member' },
            session: { userId: 'u-admin', role: 'admin', runtimeScope: 'session-only' },
        };
        (app as any).authenticate = async (request: any, reply: any) => {
            const auth = String(request.headers.authorization || '').replace(/^Bearer\s+/i, '');
            const info = roleByToken[auth];
            if (!info) return reply.code(401).send({ error: 'unauthorized' });
            request.userId = info.userId;
            if (info.runtimeScope) request.runtimeScope = info.runtimeScope;
        };
        mocks.accountFindUnique.mockImplementation(async ({ where }: any) => {
            const found = Object.values(roleByToken).find((v) => v.userId === where.id);
            return found ? { id: found.userId, role: found.role, enabled: true } : null;
        });

        registerPlatformNoticeRoutes(app, { statePath, flushDelayMs: 0 });
        await app.ready();

        // Public GET works with zero Authorization header
        const pubRes = await app.inject({ method: 'GET', url: '/v1/lmc/platform-notice' });
        expect(pubRes.statusCode).toBe(200);
        expect(pubRes.json().notice).toBeNull();

        // Member, co_admin, and session runtimeScope are all rejected fail-closed
        for (const token of ['member', 'coadmin', 'session']) {
            const res = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/admin/maintenance/notice',
                headers: { authorization: `Bearer ${token}` },
                payload: { kind: 'update', phase: 'scheduled' },
            });
            expect(res.statusCode).toBe(403);
        }

        // Strict schema rejects unknown properties
        const badRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/admin/maintenance/notice',
            headers: { authorization: 'Bearer admin' },
            payload: { kind: 'update', phase: 'scheduled', extra: true },
        });
        expect(badRes.statusCode).toBe(400);

        // Full admin PUT succeeds and broadcasts to user-scoped sockets
        const okPut = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/admin/maintenance/notice',
            headers: { authorization: 'Bearer admin' },
            payload: {
                kind: 'maintenance',
                scope: 'server-and-agents',
                phase: 'scheduled',
                expectedMs: 60_000,
                note: { zh: '维护升级', en: 'Maintenance update' },
            },
        });
        expect(okPut.statusCode).toBe(200);
        expect(okPut.json().notice.kind).toBe('maintenance');
        expect(okPut.json().notice.scope).toBe('server-and-agents');
        expect(mocks.broadcastUserScopedEphemeral).toHaveBeenCalledWith(expect.objectContaining({
            type: 'platform-notice',
        }));

        // DELETE clears notice for full admin
        const okDel = await app.inject({
            method: 'DELETE',
            url: '/v1/lmc/admin/maintenance/notice',
            headers: { authorization: 'Bearer admin' },
        });
        expect(okDel.statusCode).toBe(200);
        expect(okDel.json().notice).toBeNull();

        clearPlatformNotice({ statePath });
        await app.close();
    });
});
