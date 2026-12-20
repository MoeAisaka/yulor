import { describe, expect, it, vi } from 'vitest';
vi.mock('@/configuration', () => ({ configuration: { lmcHomeDir: '/tmp/lmc-quota-unit-no-source' } }));
import { createAccountQuotaHandler, createDashboardQuotaReader, projectAccountQuota, readDashboardQuota } from './accountQuota';

const now = 1_790_000_000_000;
const source = () => ({ sources: {
    codex_spark: { ok: true, last_success_ts: now / 1000, data: { mtime: (now - 120_000) / 1000, codex: {
        remainingWeeklyPercent: 72, resetsWeeklyAt: (now + 6 * 86400_000) / 1000, windowWeeklyMins: 10080,
        resetCredits: { availableCount: 1, credits: [{ status: 'available', expiresAt: (now + 1000) / 1000 }, { status: 'used', expiresAt: now / 1000 }] },
    } } },
    claude_usage: { ok: true, last_success_ts: now / 1000, data: { subscriptionType: 'max', windows: [
        { kind: 'weekly_all', remainingPercent: 21, resetsAt: (now + 1000) / 1000 },
        { kind: 'weekly_scoped', scopeModel: 'Fable', remainingPercent: 0, resetsAt: (now + 1000) / 1000 },
    ] } },
    unrelated_private_source: { secret: 'NEVER_EXPOSE' },
} });
describe('sanitized dashboard projection', () => {
    it('uses actual provider sampling time, preserves null and zero, and never copies unrelated data', () => {
        const result = projectAccountQuota(source(), now);
        expect(result.providers[0].capturedAt).toBe(now - 120_000);
        expect(result.providers[0].windows[0].remaining).toBeNull();
        expect(result.providers[0].resetCredits).toEqual({ count: 1, expiresAt: now + 1000 });
        expect(result.providers[1].windows[2].remaining).toBe(0);
        expect(JSON.stringify(result)).not.toContain('NEVER_EXPOSE');
    });
    it('preserves last successful readings on source error and marks old data stale', () => {
        const raw = source(); raw.sources.claude_usage.ok = false;
        const result = projectAccountQuota(raw, now + 66 * 60_000);
        expect(result.providers.every(p => p.stale)).toBe(true);
        expect(result.providers[1].refreshFailed).toBe(true);
        expect(result.providers[1].windows[1].remaining).toBe(21);
    });
    it('fails missing sources closed, rejects malformed percentages and does not leak raw errors', () => {
        const raw = source(); raw.sources.claude_usage.data.windows[0].remainingPercent = 200;
        expect(projectAccountQuota(raw, now).providers[1].windows[1].remaining).toBeNull();
        expect(projectAccountQuota(null, now).providers.every(p => p.capturedAt === null && p.stale)).toBe(true);
    });
    it('projects the distinct reserve pool without treating reset vouchers as supplementary quota', () => {
        const raw = source() as any;
        expect(projectAccountQuota(raw, now).providers[0].supplemental).toBeNull();
        raw.sources.codex_spark.data.reserve = { present: true, remainingWeeklyPercent: 100, pendingWeekly: true };
        expect(projectAccountQuota(raw, now).providers[0].supplemental).toMatchObject({ remaining: 100, pending: true, capturedAt: now - 120_000, stale: false });
        raw.sources.codex_spark.data.reserve.remainingWeeklyPercent = 0;
        expect(projectAccountQuota(raw, now).providers[0].supplemental?.remaining).toBe(0);
        raw.sources.codex_spark.data.reserve.remainingWeeklyPercent = 101;
        expect(projectAccountQuota(raw, now).providers[0].supplemental?.remaining).toBeNull();
        expect(projectAccountQuota(raw, now + 70 * 60_000).providers[0].supplemental?.stale).toBe(true);
    });
    it('coalesces concurrent reads and enforces a 15-second cache, including failure', async () => {
        const read = vi.fn().mockResolvedValue(projectAccountQuota(source(), now));
        const handler = createAccountQuotaHandler(read);
        await Promise.all([handler(), handler(), handler()]);
        await handler(); expect(read).toHaveBeenCalledTimes(1);
        const fail = createAccountQuotaHandler(async () => { throw new Error('PRIVATE_TOKEN'); });
        expect(await fail()).toEqual({ error: 'unavailable' });
    });
    it('never probes providers or the network when the local connector is not configured', async () => {
        const prev = process.env.LMC_QUOTA_AUTO_DISCOVER;
        process.env.LMC_QUOTA_AUTO_DISCOVER = '0';
        const fetch = vi.spyOn(globalThis, 'fetch');
        try {
            await expect(readDashboardQuota()).rejects.toThrow();
            expect(fetch).not.toHaveBeenCalled();
        } finally {
            fetch.mockRestore();
            if (prev === undefined) delete process.env.LMC_QUOTA_AUTO_DISCOVER;
            else process.env.LMC_QUOTA_AUTO_DISCOVER = prev;
        }
    });
});


it('propagates explicit refresh through the RPC cache while coalescing concurrent requests', async () => {
    const read = vi.fn().mockResolvedValue(projectAccountQuota(null));
    const handler = createAccountQuotaHandler(read);
    await handler();
    await Promise.all([(handler as any)({ force: true }), (handler as any)({ force: true })]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenLastCalledWith(true);
});

it('supports standalone agy-only quota reporting without a local dashboard configPath and attaches slot metadata', async () => {
    const readDashboard = vi.fn();
    const readCredits = vi.fn();
    const readAgy = vi.fn(async () => ({
        engine: 'agy' as const,
        status: 'ready' as const,
        plan: null,
        capturedAt: now,
        checkedAt: now,
        refreshFailed: false,
        stale: false,
        windows: [],
        resetCredits: null,
        groups: [{ id: 'gemini' as const, windows: [{ id: 'seven_day' as const, remaining: 94, resetsAt: now + 86_400_000, durationMins: 10080, pending: false }] }],
    }));
    const reader = createDashboardQuotaReader(
        async () => ({
            providers: {
                agy: { enabled: true, poolId: 'gemini-work', label: 'Gemini #2', egress: 'JP-Proxy' },
            },
        }),
        readDashboard,
        readCredits,
        readAgy,
    );
    const snapshot = await reader(true);
    expect(readDashboard).not.toHaveBeenCalled();
    expect(readCredits).not.toHaveBeenCalled();
    expect(snapshot.providers).toHaveLength(1);
    expect(snapshot.providers[0]).toMatchObject({
        engine: 'agy',
        poolId: 'gemini-work',
        accountLabel: 'Gemini #2',
        egressLabel: 'JP-Proxy',
    });
});

it('supports standalone native Claude quota reporting without a local dashboard configPath and avoids double polling when dashboard exists', async () => {
    const readDashboard = vi.fn(async () => projectAccountQuota(source(), now));
    const readCredits = vi.fn(async () => null);
    const readAgy = vi.fn();
    const readClaude = vi.fn(async () => ({
        engine: 'claude' as const,
        plan: 'max',
        capturedAt: now,
        refreshFailed: false,
        stale: false,
        windows: [
            { id: 'five_hour' as const, remaining: 95, resetsAt: now + 3_600_000, durationMins: 300, pending: false },
            { id: 'seven_day' as const, remaining: 74, resetsAt: now + 86_400_000, durationMins: 10080, pending: false },
            { id: 'fable_week' as const, remaining: 56, resetsAt: now + 86_400_000, durationMins: 10080, pending: false },
        ],
        resetCredits: null,
    }));

    const standaloneReader = createDashboardQuotaReader(
        async () => ({
            providers: {
                claude: { enabled: true, poolId: 'claude-main', label: '主号 #1', egress: 'EU-Line1' },
            },
        }),
        readDashboard,
        readCredits,
        readAgy,
        readClaude,
    );
    const snap = await standaloneReader(true);
    expect(readDashboard).not.toHaveBeenCalled();
    expect(readClaude).toHaveBeenCalledTimes(1);
    expect(snap.providers).toHaveLength(1);
    expect(snap.providers[0]).toMatchObject({
        engine: 'claude',
        plan: 'max',
        poolId: 'claude-main',
        accountLabel: '主号 #1',
        egressLabel: 'EU-Line1',
    });

    // When a local dashboard connector IS configured, keep using it without calling readClaude.
    readClaude.mockClear();
    const dashboardReader = createDashboardQuotaReader(
        async () => ({
            configPath: '/tmp/status-dashboard.json',
            providers: {
                claude: { enabled: true, poolId: 'claude-main' },
            },
        }),
        readDashboard,
        readCredits,
        readAgy,
        readClaude,
    );
    await dashboardReader(true);
    expect(readDashboard).toHaveBeenCalledTimes(1);
    expect(readClaude).not.toHaveBeenCalled();
});

it('marks standalone credits-only Codex snapshots without 5h/7d windows as stale window readings while preserving fresh usageCredits and plan', async () => {
    const readCredits = vi.fn(async () => ({
        balance: 553.39,
        unlimited: false,
        capturedAt: now,
        stale: false,
        plan: 'free',
    }));
    const reader = createDashboardQuotaReader(
        async () => ({
            providers: {
                codex: { enabled: true, poolId: 'codex-main', label: 'Main #1' },
            },
        }),
        vi.fn(),
        readCredits,
        vi.fn(),
        vi.fn(),
    );
    const snap = await reader(true);
    expect(snap.providers).toHaveLength(1);
    expect(snap.providers[0]).toMatchObject({
        engine: 'codex',
        plan: 'free',
        capturedAt: null,
        stale: true,
        refreshFailed: false,
        windows: [],
        usageCredits: { balance: 553.39, unlimited: false, capturedAt: now, stale: false },
    });
});
