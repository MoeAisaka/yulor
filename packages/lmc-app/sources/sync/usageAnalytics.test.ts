import { describe, it, expect, vi } from 'vitest';
vi.mock('@/sync/persistence', () => ({ loadSettings: () => ({ settings: {} }) }));
import { compactTokens, computeHourlyConcurrency, fiveHourUsageRange, resolveOverviewAiTraffic, summarizeUsage, usageCalendar, usageQueryRange, usageRange } from './usageAnalytics';
import { usageTotal, type AccountQuotaSnapshot, type UsageRecord } from 'lmc-wire';
const now = new Date(2026, 9, 5, 12).getTime();
const make = (overrides: Partial<UsageRecord> = {}): UsageRecord => ({ key: 'u2:claude:one', sessionId: 's1', machineId: 'm1', engine: 'claude', model: 'model', occurredAt: now - 60_000, tokens: { input: 10, output: 20, cacheRead: 60, cacheWrite: 10 }, ...overrides });
describe('usage dashboard measures', () => {
    it('reconciles disjoint total, buckets, engines, sessions and models', () => {
        const a = make(), b = make({ key: 'u2:codex:two', sessionId: 's2', machineId: 'm2', engine: 'codex' });
        const s = summarizeUsage([a, a, b], 'today', now);
        expect(usageTotal(s.total)).toBe(200);
        for (const values of [s.buckets, s.engines, s.sessions, s.models]) expect(values.reduce((n, g) => n + usageTotal(g.tokens), 0)).toBe(200);
        expect(s.count).toBe(2); expect(s.perMinute).toBe(20); expect(s.cacheRate).toBe(.75);
    });
    it('filters engine, device and session together and keeps both engines after a switch', () => {
        const records = [make(), make({ key: 'u2:codex:two', engine: 'codex' }), make({ key: 'u2:codex:three', engine: 'codex', machineId: 'm2', sessionId: 's2' })];
        expect(summarizeUsage(records, 'today', now).sessions[0].engines).toEqual(['claude', 'codex']);
        expect(summarizeUsage(records, 'today', now, { engine: 'codex', machineId: 'm1', sessionId: 's1' }).count).toBe(1);
    });
    it('uses calendar-day boundaries and excludes future/outside-window events', () => {
        const range = usageRange('7days', now);
        expect(new Date(range.start).getDate()).toBe(29);
        const s = summarizeUsage([make({ occurredAt: range.start }), make({ key: 'u2:claude:old', occurredAt: range.start - 1 }), make({ key: 'u2:claude:future', occurredAt: now + 100 })], '7days', now);
        expect(s.count).toBe(1); expect(s.buckets).toHaveLength(7); expect(s.perMinute).toBe(0);
    });
    it('distinguishes zero use from undefined cache rate', () => {
        const s = summarizeUsage([], 'today', now);
        expect(s.cacheRate).toBeNull(); expect(usageTotal(s.total)).toBe(0); expect(s.pulse).toHaveLength(30);
    });
});

describe('five-hour usage windows', () => {
    const at = new Date(2026, 9, 18, 2, 37, 21).getTime();
    const quota = (engine: 'codex' | 'claude' = 'codex'): AccountQuotaSnapshot => ({ providers: [{
        engine, plan: null, capturedAt: at - 60_000, refreshFailed: false, stale: false, resetCredits: null,
        windows: [{ id: 'five_hour', remaining: 60, durationMins: 300, pending: false, resetsAt: at + 2 * 3600_000 }],
    }] });
    it('spans midnight, excludes older/future records and conserves disjoint totals', () => {
        const range = usageRange('5hours', at);
        const records = [make({ occurredAt: range.start }), make({ key: 'codex', engine: 'codex', occurredAt: at }),
            make({ key: 'old', occurredAt: range.start - 1 }), make({ key: 'future', occurredAt: at + 1 })];
        const s = summarizeUsage(records, '5hours', at);
        expect(s.count).toBe(2);expect(usageTotal(s.total)).toBe(200);
        expect(s.buckets.reduce((n, b) => n + usageTotal(b.tokens), 0)).toBe(200);
        expect(s.buckets.length).toBeGreaterThanOrEqual(20);
        expect(s.buckets[0].at).toBeLessThanOrEqual(range.start);
    });
    it('aligns a single provider to its actual current reset, without changing token amounts', () => {
        for (const engine of ['claude', 'codex'] as const) {
            const window = fiveHourUsageRange(quota(engine), engine, at);
            expect(window).toEqual({ start: at - 3 * 3600_000, end: at + 1, official: true });
            const s = summarizeUsage([make({ engine, occurredAt: at - 4 * 3600_000 }), make({ engine, key: 'current', occurredAt: at })], '5hours', at, { engine, range: window });
            expect(s.count).toBe(1);expect(usageTotal(s.total)).toBe(100);
        }
    });
    it('uses a rolling window for merged providers or invalid/stale quota data', () => {
        const rolling = { ...usageRange('5hours', at), official: false };
        expect(fiveHourUsageRange(quota(), '', at)).toEqual(rolling);
        expect(fiveHourUsageRange(null, 'codex', at)).toEqual(rolling);
        for (const change of [{ stale: true }, { refreshFailed: true }, { capturedAt: at - 66 * 60_000 }, { capturedAt: at + 61_000 }]) {
            const q = quota();Object.assign(q.providers[0], change);
            expect(fiveHourUsageRange(q, 'codex', at)).toEqual(rolling);
        }
        for (const change of [{ pending: true }, { resetsAt: at }, { resetsAt: at + 6 * 3600_000 }, { durationMins: null }, { durationMins: 60 }]) {
            const q = quota();Object.assign(q.providers[0].windows[0], change);
            expect(fiveHourUsageRange(q, 'codex', at)).toEqual(rolling);
        }
    });
    it('pads the query with a stable start for incremental polls, covering official and rolling windows', () => {
        const query = usageQueryRange('5hours', at), later = usageQueryRange('5hours', at + 30_000);
        expect(query.start).toBe(later.start);
        expect(query.start).toBeLessThanOrEqual(usageRange('5hours', at).start);
        expect(query.start).toBeLessThanOrEqual(fiveHourUsageRange(quota(), 'codex', at).start);
    });
});

describe('monthly usage calendar', () => {
    it('uses real month boundaries across leap years and year navigation', () => {
        const now = new Date(2028, 2, 3, 12).getTime();
        const feb = usageRange('month', now, -1);
        expect(feb).toEqual({ start: new Date(2028, 1, 1).getTime(), end: new Date(2028, 2, 1).getTime() });
        expect(usageCalendar([], now, -1).days).toHaveLength(29);
        expect(usageCalendar([], new Date(2026, 0, 5).getTime(), -1)).toMatchObject({ year: 2025, month: 11 });
        expect(usageRange('month', now, 1)).toEqual(usageRange('month', now));
    });
    it('distinguishes missing data, dates before collection, recorded zero usage and future dates', () => {
        const now = new Date(2026, 9, 18, 12).getTime(), since = new Date(2026, 9, 5, 12).getTime();
        const s = summarizeUsage([make({ occurredAt: since, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } })], 'month', now);
        const c = usageCalendar(s.buckets, now, 0, since);
        expect(c.leading).toBe(3);expect(c.days).toHaveLength(31);
        expect(c.days[0].state).toBe('uncollected');expect(c.days[4].state).toBe('recorded');
        expect(c.days[5].state).toBe('empty');expect(c.days[18].state).toBe('future');
        expect(c.days[4].level).toBe(1);
    });
    it('reconciles monthly and selected-day totals after duplicate, engine and device filters', () => {
        const now = new Date(2026, 9, 18, 12).getTime(), day = new Date(2026, 9, 5, 12).getTime();
        const a = make({ occurredAt: day }), b = make({ key: 'two', occurredAt: day + 1000, engine: 'codex' }),
            c = make({ key: 'three', occurredAt: day + 86400_000, engine: 'codex', machineId: 'm2' });
        const s = summarizeUsage([a, a, b, c], 'month', now, { machineId: 'm1' });
        const calendar = usageCalendar(s.buckets, now);
        expect(usageTotal(s.total)).toBe(200);
        expect(calendar.days.reduce((n, d) => n + usageTotal(d.tokens), 0)).toBe(200);
        const fifth = calendar.days[4];
        const detail = s.records.filter(r => r.occurredAt >= fifth.at && r.occurredAt < fifth.end);
        expect(summarizeUsage(detail, 'month', now).sessions[0].engines).toEqual(['codex', 'claude']);
        expect(usageTotal(summarizeUsage(detail, 'month', now, { engine: 'codex' }).total)).toBe(100);
    });
    it('handles UK daylight-saving days without losing calendar totals or repeated hours', () => {
        const previous = process.env.TZ;process.env.TZ = 'Europe/London';
        try {
            const end = new Date(2026, 9, 26, 12).getTime();
            const one = new Date('2026-10-25T01:30:00+01:00').getTime();
            const two = new Date('2026-10-25T01:30:00+00:00').getTime();
            const s = summarizeUsage([make({ occurredAt: one }), make({ key: 'second', occurredAt: two })], 'month', end);
            const day = usageCalendar(s.buckets, end).days[24];
            expect(day.end - day.at).toBe(25 * 3600_000);expect(usageTotal(day.tokens)).toBe(200);
            const daily = summarizeUsage(s.records, 'today', new Date(2026, 9, 25, 23, 59).getTime());
            expect(daily.buckets.filter(b => b.count)).toHaveLength(2);
        } finally { if (previous === undefined) delete process.env.TZ;else process.env.TZ = previous; }
    });
});

describe('compactTokens unit formatting', () => {
    it('formats Chinese usage with 亿 from 0.1亿 (10M) upward and degrades smaller values to 万 or exact integers', () => {
        expect(compactTokens(0, 'zh-Hans')).toBe('0');
        expect(compactTokens(2_480, 'zh-Hans')).toBe('2,480');
        expect(compactTokens(9_999, 'zh-Hans')).toBe('9,999');
        expect(compactTokens(9_999.6, 'zh-Hans')).toBe('1.0万');
        expect(compactTokens(10_000, 'zh-Hans')).toBe('1.0万');
        expect(compactTokens(12_500, 'zh-Hans')).toBe('1.3万');
        expect(compactTokens(850_000, 'zh-Hans')).toBe('85.0万');
        expect(compactTokens(9_500_000, 'zh-Hans')).toBe('950.0万');
        expect(compactTokens(9_999_600, 'zh-Hans')).toBe('0.10亿');
        expect(compactTokens(10_000_000, 'zh-Hans')).toBe('0.10亿');
        expect(compactTokens(35_400_000, 'zh-Hans')).toBe('0.35亿');
        expect(compactTokens(152_800_000, 'zh-Hans')).toBe('1.53亿');
        expect(compactTokens(1_240_000_000, 'zh-Hans')).toBe('12.40亿');
    });
    it('keeps English K/M/B compact units when UI language is English', () => {
        expect(compactTokens(950, 'en')).toBe('950');
        expect(compactTokens(1_500, 'en')).toBe('1.5K');
        expect(compactTokens(35_400_000, 'en')).toBe('35.40M');
        expect(compactTokens(1_240_000_000, 'en')).toBe('1.24B');
    });
    it('formats Traditional Chinese (TW/HK/MO), Singapore Chinese, Japanese, and European locales natively', () => {
        expect(compactTokens(12_500, 'zh-SG')).toBe('1.3万');
        expect(compactTokens(35_400_000, 'zh-SG')).toBe('0.35亿');
        expect(compactTokens(12_500, 'zh-TW')).toBe('1.3萬');
        expect(compactTokens(35_400_000, 'zh-HK')).toBe('0.35億');
        expect(compactTokens(35_400_000, 'zh-MO')).toBe('0.35億');
        expect(compactTokens(12_500, 'ja')).toBe('1.3万');
        expect(compactTokens(35_400_000, 'ja')).toBe('0.35億');
        expect(compactTokens(1_500, 'fr')).toBe('1.5K');
        expect(compactTokens(1_500, 'de')).toBe('1.5K');
        expect(compactTokens(1_500, 'es')).toBe('1.5K');
        expect(compactTokens(1_500, 'ru')).toBe('1.5K');
    });

    it('computes hourly concurrency peak, average, and chronological bars for today vs 24h profile for multi-day', () => {
        const baseDay = new Date(2026, 11, 8, 0, 0, 0, 0).getTime();
        const h10 = baseDay + 10 * 3600_000;
        const h16 = baseDay + 16 * 3600_000;
        const now = h16 + 1800_000;
        const mk = (id: string, sid: string, at: number): UsageRecord => ({
            key: `u2:agy:${id}`,
            sessionId: sid,
            machineId: 'm1',
            engine: 'agy',
            model: 'gemini-4-neon-high',
            occurredAt: at,
            tokens: { input: 1000, output: 100, cacheRead: 9000, cacheWrite: 0 },
        });
        const recs = [
            mk('1', 's1', h10 + 1000),
            mk('2', 's2', h10 + 2000),
            mk('3', 's1', h16 + 1000),
            mk('4', 's2', h16 + 2000),
            mk('5', 's3', h16 + 3000),
            mk('6', 's3', h16 + 4000), // duplicate session in same hour -> still 3 concurrent sessions
        ];
        const today = computeHourlyConcurrency(
            recs,
            'today',
            now,
            { start: baseDay, end: now + 1 },
            { s1: 'u1', s2: 'u2', s3: 'u2' },
        );
        expect(today.peakSessions).toBe(3);
        expect(today.peakHourAt).toBe(h16);
        expect(today.peakAccounts).toBe(2);
        expect(today.avgSessions).toBe(2.5);
        expect(today.currentHourSessions).toBe(3);
        expect(today.activeHours).toBe(2);
        expect(today.bars.length).toBe(17); // 00:00 .. 16:00 inclusive
        expect(today.bars[16]).toMatchObject({ hourOfDay: 16, sessions: 3, accounts: 2, requests: 4, isChronological: true });

        const week = computeHourlyConcurrency(
            recs,
            '7days',
            now,
            { start: baseDay - 6 * 86400_000, end: now + 1 },
        );
        expect(week.bars).toHaveLength(24);
        expect(week.bars[16]).toMatchObject({ hourOfDay: 16, sessions: 3, isChronological: false });
    });

    it('merges measured AI traffic with historical estimates only for unmeasured hours', () => {
        const h1 = Math.floor(Date.now() / 3600_000) * 3600_000;
        const h0 = h1 - 3600_000;
        const recs: UsageRecord[] = [
            { key: 'u2:agy:a', sessionId: 's1', machineId: 'm1', engine: 'agy', model: 'm', occurredAt: h1 + 500, tokens: { input: 100_000, output: 10_000, cacheRead: 900_000, cacheWrite: 0 } },
            { key: 'u2:agy:b', sessionId: 's1', machineId: 'm1', engine: 'agy', model: 'm', occurredAt: h0 + 500, tokens: { input: 100_000, output: 10_000, cacheRead: 900_000, cacheWrite: 0 } },
        ];
        // Both hours measured -> purely measured, no double counting
        const measuredOnly = resolveOverviewAiTraffic(
            { aiUpBytes: 5_000_000, aiDownBytes: 500_000, aiTotalBytes: 5_500_000, measuredAiHours: [Math.floor(h1 / 3600_000), Math.floor(h0 / 3600_000)] },
            recs,
        );
        expect(measuredOnly).toMatchObject({ totalBytes: 5_500_000, measuredBytes: 5_500_000, estimatedBytes: 0, source: 'measured' });

        // Only h1 measured -> h0 estimated and combined as hybrid
        const hybrid = resolveOverviewAiTraffic(
            { aiUpBytes: 5_000_000, aiDownBytes: 500_000, aiTotalBytes: 5_500_000, measuredAiHours: [Math.floor(h1 / 3600_000)] },
            recs,
        );
        expect(hybrid.source).toBe('hybrid');
        expect(hybrid.estimatedBytes).toBeGreaterThan(3_800_000);
        expect(hybrid.totalBytes).toBe(5_500_000 + hybrid.estimatedBytes);
    });
});

describe('usage channels', () => {
    const at = (h: number) => new Date(2026, 9, 5, h, 10).getTime();
    const records = [
        make({ key: 'u2:a', occurredAt: at(9) }),
        make({ key: 'u2:b', occurredAt: at(9), channel: 'dingtalk_dm' }),
        make({ key: 'u2:c', occurredAt: at(10), channel: 'dingtalk_group', tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }),
        // Legacy or unknown channels count as the default channel.
        make({ key: 'u2:d', occurredAt: at(10), channel: 'smoke-signal' as unknown as UsageRecord['channel'] }),
    ];
    it('buckets each slot by channel and reconciles with the slot total', () => {
        const s = summarizeUsage(records, 'today', now);
        expect(s.channels).toEqual({ yulor_web: { tokens: 200, count: 2 }, dingtalk_dm: { tokens: 100, count: 1 }, dingtalk_group: { tokens: 2, count: 1 } });
        const nine = s.buckets.find(b => b.at === new Date(2026, 9, 5, 9).getTime())!;
        expect(nine.channels.yulor_web).toEqual({ tokens: 100, count: 1 });
        expect(nine.channels.dingtalk_dm).toEqual({ tokens: 100, count: 1 });
        for (const b of s.buckets) {
            expect(Object.values(b.channels).reduce((n, c) => n + c.tokens, 0)).toBe(usageTotal(b.tokens));
            expect(Object.values(b.channels).reduce((n, c) => n + c.count, 0)).toBe(b.count);
        }
        expect(s.buckets.every(b => b.channels.dingtalk_group.count >= 0)).toBe(true);
    });
    it('filters by channel, treating a missing channel as the default one, and an empty filter as all', () => {
        expect(summarizeUsage(records, 'today', now, { channel: 'dingtalk_group' }).count).toBe(1);
        const web = summarizeUsage(records, 'today', now, { channel: 'yulor_web' });
        expect(web.records.map(r => r.key).sort()).toEqual(['u2:a', 'u2:d']);
        expect(web.channels.dingtalk_dm.count).toBe(0);
        expect(summarizeUsage(records, 'today', now, { channel: '' }).count).toBe(4);
    });
    it('gives empty calendar days zeroed channels', () => {
        const days = usageCalendar([], now).days;
        expect(days[0].channels).toEqual({ yulor_web: { tokens: 0, count: 0 }, dingtalk_dm: { tokens: 0, count: 0 }, dingtalk_group: { tokens: 0, count: 0 } });
    });
});

describe('usage record coercion keeps channels', () => {
    it('preserves a valid channel and drops an unknown one', async () => {
        vi.doMock('react-native', () => ({ AppState: { addEventListener: () => ({ remove() {} }) }, Platform: { OS: 'web' } }));
        vi.doMock('./apiSocket', () => ({ apiSocket: {} }));
        vi.doMock('./storage', () => ({ storage: { getState: () => ({}) } }));
        const { coerceUsageRecord } = await import('./useUsageAnalytics');
        expect(coerceUsageRecord(make({ channel: 'dingtalk_group' }))?.channel).toBe('dingtalk_group');
        expect(coerceUsageRecord(make())?.channel).toBeUndefined();
        const unknown = coerceUsageRecord({ ...make(), channel: 'fax' });
        expect(unknown).not.toBeNull();
        expect(unknown && 'channel' in unknown).toBe(false);
        expect(coerceUsageRecord({ ...make(), engine: 'other' })).toBeNull();
    });
});
