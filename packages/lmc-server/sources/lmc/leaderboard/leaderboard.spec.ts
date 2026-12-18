import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { invocationStore } from '../marketplace/invocations';
import { marketplaceStore } from '../marketplace/store';
import { communityItemIdFor } from '../marketplace/communityShare';
import { buildLeaderboardBoard, presentLeaderboard, resolveLeaderboardWindow, type LeaderboardUsageEvent } from './board';
import { knowledgeSnapshotStore } from './knowledgeStore';
import { externalUsageStore } from './externalUsageStore';
import { registerLeaderboardRoutes, resetLeaderboardCacheForTests } from './routes';
import {
    computeActivity,
    computeEcosystemPoints,
    computeKnowledgePoints,
    computeUsagePoints,
    resolveLeaderboardTier,
    scoreMember,
} from './scoring';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

describe('leaderboard scoring', () => {
    it('merges bursts into segments, gives a lone request half a minute, and caps a day at 8 hours', () => {
        const t0 = Date.UTC(2026, 5, 15, 9);
        expect(computeActivity([])).toEqual({ activeDays: 0, netActiveHours: 0 });
        expect(computeActivity([t0])).toEqual({ activeDays: 1, netActiveHours: 0.5 / 60 });
        // 0, 4, 9 min are one segment (gaps <= 5 min) = 9 min; 30 min is a new lone segment = 0.5 min.
        expect(computeActivity([t0 + 9 * MIN, t0, t0 + 4 * MIN, t0 + 30 * MIN]).netActiveHours).toBeCloseTo(9.5 / 60, 10);
        // A gap of exactly 5 minutes still merges; one millisecond more does not.
        expect(computeActivity([t0, t0 + 5 * MIN]).netActiveHours).toBeCloseTo(5 / 60, 10);
        expect(computeActivity([t0, t0 + 5 * MIN + 1]).netActiveHours).toBeCloseTo(1 / 60, 10);
        // A request every 4 minutes for 12 hours is capped at 8 hours for that day.
        const marathon = Array.from({ length: 181 }, (_, i) => Date.UTC(2026, 5, 16, 6) + i * 4 * MIN);
        expect(computeActivity(marathon)).toEqual({ activeDays: 1, netActiveHours: 8 });
        // Days follow the viewer's time zone: 23:58 and 00:02 UTC are one local day at UTC+8, two at UTC.
        const late = Date.UTC(2026, 5, 15, 23, 58);
        expect(computeActivity([late, late + 4 * MIN], 0).activeDays).toBe(2);
        expect(computeActivity([late, late + 4 * MIN], -480)).toEqual({ activeDays: 1, netActiveHours: 4 / 60 });
    });

    it('applies the published usage, knowledge and ecosystem formulas exactly', () => {
        expect(computeUsagePoints({ activeDays: 5, netActiveHours: 12.34, requests: 1500, totalTokens: 12_345_678, activeChannels: 3 })).toEqual({
            // 5*12, round(123.4), round(min(1500, 1000)*0.15), round(log10(1 + 123.45678)*18), (3-1)*15
            points: 60 + 123 + 150 + 38 + 30,
            parts: { activeDays: 60, activeHours: 123, requests: 150, tokens: 38, channels: 30 },
        });
        expect(computeUsagePoints({ activeDays: 0, netActiveHours: 0, requests: 0, totalTokens: 0, activeChannels: 0 }).points).toBe(0);
        // Requests cannot outrun active days; one channel earns no channel bonus.
        expect(computeUsagePoints({ activeDays: 1, netActiveHours: 0, requests: 100_000, totalTokens: 0, activeChannels: 1 }).parts)
            .toEqual({ activeDays: 12, activeHours: 0, requests: 30, tokens: 0, channels: 0 });
        // Tokens grow on a log scale: 1000x the tokens is nowhere near 1000x the points.
        expect(computeUsagePoints({ activeDays: 1, netActiveHours: 0, requests: 0, totalTokens: 100_000, activeChannels: 1 }).parts.tokens).toBe(5);
        expect(computeUsagePoints({ activeDays: 1, netActiveHours: 0, requests: 0, totalTokens: 100_000_000, activeChannels: 1 }).parts.tokens).toBe(54);

        expect(computeKnowledgePoints({ businessMemories: 10, purityRatio: 0.8, sharedAllContributions: 2 })).toEqual({
            points: 80 + 32 + 80,
            parts: { businessMemories: 80, purityBonus: 32, sharedAll: 80 },
        });
        expect(computeKnowledgePoints({ businessMemories: 2, purityRatio: 1, sharedAllContributions: 0 }).parts.purityBonus).toBe(0);
        expect(computeKnowledgePoints({ businessMemories: 10, purityRatio: 0.69, sharedAllContributions: 0 }).parts.purityBonus).toBe(0);
        expect(computeKnowledgePoints({ businessMemories: 3, purityRatio: 0.7, sharedAllContributions: 0 }).parts.purityBonus).toBe(8);

        expect(computeEcosystemPoints({ publishedSharedCount: 20, promotedCount: 2, uniqueSubscribers: 4, effectiveInvocations: 9, receivedLikes: 3 })).toEqual({
            points: 300 + 100 + 60 + 36 + 36,
            parts: { published: 300, promoted: 100, subscribers: 60, invocations: 36, likes: 36 },
        });
        expect(computeEcosystemPoints({ publishedSharedCount: -3, promotedCount: Number.NaN, uniqueSubscribers: 0, effectiveInvocations: 0, receivedLikes: 0 }).points).toBe(0);
    });

    it('maps total points to the five tiers at their exact thresholds', () => {
        const tierOf = (points: number) => [resolveLeaderboardTier(points).level, resolveLeaderboardTier(points).key];
        expect(tierOf(0)).toEqual([1, 'explorer']);
        expect(tierOf(99)).toEqual([1, 'explorer']);
        expect(tierOf(100)).toEqual([2, 'practitioner']);
        expect(tierOf(299)).toEqual([2, 'practitioner']);
        expect(tierOf(300)).toEqual([3, 'builder']);
        expect(tierOf(699)).toEqual([3, 'builder']);
        expect(tierOf(700)).toEqual([4, 'architect']);
        expect(tierOf(1499)).toEqual([4, 'architect']);
        expect(tierOf(1500)).toEqual([5, 'evangelist']);
        expect(resolveLeaderboardTier(100)).toEqual({ level: 2, key: 'practitioner', minPoints: 100, nextMinPoints: 300 });
        expect(resolveLeaderboardTier(99_999).nextMinPoints).toBeNull();
        const scored = scoreMember({
            usage: { activeDays: 5, netActiveHours: 12.34, requests: 1500, totalTokens: 12_345_678, activeChannels: 3 },
            knowledge: { businessMemories: 10, purityRatio: 0.8, sharedAllContributions: 2 },
            ecosystem: { publishedSharedCount: 20, promotedCount: 2, uniqueSubscribers: 4, effectiveInvocations: 9, receivedLikes: 3 },
        });
        expect(scored).toMatchObject({ usagePoints: 401, knowledgePoints: 192, ecosystemPoints: 532, totalPoints: 1125 });
        expect(scored.tier.key).toBe('architect');
    });
});

describe('leaderboard board, knowledge snapshots and routes', () => {
    const prevDataDir = process.env.DATA_DIR;
    const prevMasterKey = process.env.LMC_MASTER_KEY;
    let tempDir = '';
    let nowMs = Date.UTC(2026, 5, 15, 12);
    let usageEvents: LeaderboardUsageEvent[] = [];
    let usageLoads = 0;

    const ORIGIN = 'https://yulor.example.test';
    const TOKENS: Record<string, { userId: string; kind: string; extras?: unknown }> = {
        'admin-web': { userId: 'acct_admin', kind: 'web' },
        'admin-device': { userId: 'acct_admin', kind: 'device' },
        'coadmin-web': { userId: 'acct_coadmin', kind: 'web' },
        'alice-web': { userId: 'acct_alice', kind: 'web' },
        'alice-session': { userId: 'acct_alice', kind: 'session', extras: { sessionId: 's1', machineId: 'm1' } },
        'alice-group-session': { userId: 'acct_alice', kind: 'session', extras: { sessionId: 's2', machineId: 'm1', botMode: 'group' } },
        'bob-web': { userId: 'acct_bob', kind: 'web' },
        'gone-web': { userId: 'acct_gone', kind: 'web' },
    };
    const ACCOUNTS: Record<string, { id: string; role: 'admin' | 'co_admin' | 'member'; enabled: boolean }> = {
        acct_admin: { id: 'acct_admin', role: 'admin', enabled: true },
        acct_coadmin: { id: 'acct_coadmin', role: 'co_admin', enabled: true },
        acct_alice: { id: 'acct_alice', role: 'member', enabled: true },
        acct_bob: { id: 'acct_bob', role: 'member', enabled: true },
        acct_gone: { id: 'acct_gone', role: 'member', enabled: false },
    };
    const ENG = { topDeptId: 'dept-eng', topDeptName: 'Engineering' };
    const MEMBERS = [
        { id: 'acct_admin', displayName: 'Owner', department: null },
        { id: 'acct_coadmin', displayName: 'Lead', department: ENG },
        { id: 'acct_alice', displayName: 'Alice', department: ENG },
        { id: 'acct_bob', displayName: 'Bob', department: { topDeptId: 'dept-ops', topDeptName: 'Operations' } },
    ];

    beforeEach(() => {
        tempDir = mkdtempSync(join(tmpdir(), 'lmc-leaderboard-test-'));
        process.env.DATA_DIR = tempDir;
        process.env.LMC_MASTER_KEY = 'a'.repeat(64);
        nowMs = Date.UTC(2026, 5, 15, 12);
        usageEvents = [];
        usageLoads = 0;
        resetLeaderboardCacheForTests();
        externalUsageStore.resetCacheForTests();
        invocationStore.resetMemoForTests();
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        if (prevMasterKey === undefined) delete process.env.LMC_MASTER_KEY;
        else process.env.LMC_MASTER_KEY = prevMasterKey;
        if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    });

    function buildApp() {
        const app = Fastify();
        registerLeaderboardRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (token) => TOKENS[token] ?? null,
            loadAccountRole: async (userId) => ACCOUNTS[userId] ?? null,
            listMembers: async () => MEMBERS,
            loadUsageEvents: async (window) => {
                usageLoads += 1;
                return usageEvents.filter((e) => window.sinceMs === null || e.timestampMs >= window.sinceMs);
            },
            now: () => nowMs,
        });
        return app;
    }
    const get = (app: ReturnType<typeof buildApp>, url: string, token: string) =>
        app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });

    it('resolves week, month and all windows from the viewer\'s local day', () => {
        const now = Date.UTC(2026, 5, 15, 12);
        expect(resolveLeaderboardWindow('all', now, 0)).toEqual({ sinceMs: null, untilMs: now + 1 });
        expect(resolveLeaderboardWindow('week', now, 0).sinceMs).toBe(Date.UTC(2026, 5, 9));
        expect(resolveLeaderboardWindow('month', now, 0).sinceMs).toBe(Date.UTC(2026, 4, 17));
        // UTC+8: 20:00 UTC on the 15th is already the 16th locally, whose day starts 16:00 UTC on the 15th.
        expect(resolveLeaderboardWindow('week', Date.UTC(2026, 5, 15, 20), -480).sinceMs).toBe(Date.UTC(2026, 5, 9, 16));
    });

    it('builds the board from usage, shared capabilities and knowledge counts, ignoring non-members and the author\'s own activity', () => {
        const day = Date.UTC(2026, 5, 15, 9);
        const board = buildLeaderboardBoard({
            period: 'week',
            tzOffsetMinutes: 0,
            nowMs,
            members: MEMBERS,
            usageEvents: [
                { accountId: 'acct_alice', timestampMs: day, tokens: 60_000, channel: 'yulor_web' },
                { accountId: 'acct_alice', timestampMs: day + 4 * MIN, tokens: 40_000, channel: 'dingtalk_dm' },
                { accountId: 'acct_alice', timestampMs: day - DAY, tokens: 0, channel: 'yulor_web' },
                // Outside the week, and from an account that is not on the team: both ignored.
                { accountId: 'acct_alice', timestampMs: day - 30 * DAY, tokens: 9_000_000, channel: 'dingtalk_group' },
                { accountId: 'acct_stranger', timestampMs: day, tokens: 9_000_000, channel: 'yulor_web' },
            ],
            communityItems: [
                {
                    id: 'community-a', authorAccountId: 'acct_alice', status: 'published', publishedAt: day, promoted: true, promotedAt: day,
                    likes: { acct_bob: day, acct_alice: day, acct_stranger: day, acct_coadmin: day - 30 * DAY },
                    subscribers: [{ accountId: 'acct_bob', updatedAt: day }, { accountId: 'acct_alice', updatedAt: day }, { accountId: 'acct_stranger', updatedAt: day }],
                },
                { id: 'community-b', authorAccountId: 'acct_alice', status: 'published', publishedAt: day - 30 * DAY, promoted: false, promotedAt: null, likes: {}, subscribers: [{ accountId: 'acct_bob', updatedAt: day }] },
                { id: 'community-c', authorAccountId: 'acct_alice', status: 'pending_review', publishedAt: null, promoted: false, promotedAt: null, likes: { acct_bob: day }, subscribers: [] },
            ],
            invocations: new Map([
                ['community-a', { total: 9, effective: 3, uniqueCallers: 1 }],
                ['community-c', { total: 50, effective: 50, uniqueCallers: 9 }],
            ]),
            knowledge: { updatedAt: 123, accounts: { acct_bob: { businessMemories: 4, totalMemories: 5, purityRatio: 0.8, sharedAllContributions: 1, updatedAt: 123 } } },
        });

        const alice = board.entries.find((e) => e.accountId === 'acct_alice')!;
        expect(alice.inputs).toEqual({
            usage: { activeDays: 2, netActiveHours: 0.08, requests: 3, totalTokens: 100_000, activeChannels: 2 },
            knowledge: { businessMemories: 0, purityRatio: 0, sharedAllContributions: 0 },
            ecosystem: { publishedSharedCount: 1, promotedCount: 1, uniqueSubscribers: 1, effectiveInvocations: 3, receivedLikes: 1 },
        });
        // usage: 24 + round(0.075*10)=1 + round(3*0.15)=0 + round(log10(2)*18)=5 + 15; ecosystem: 20 + 50 + 15 + 12 + 12
        expect(alice).toMatchObject({ usagePoints: 45, knowledgePoints: 0, ecosystemPoints: 109, totalPoints: 154, rank: 1 });
        expect(alice.tier).toEqual({ level: 2, key: 'practitioner', minPoints: 100, nextMinPoints: 300 });
        const bob = board.entries.find((e) => e.accountId === 'acct_bob')!;
        // knowledge: 4*8 + round(4*0.8*4)=13 + 40
        expect(bob).toMatchObject({ usagePoints: 0, knowledgePoints: 85, ecosystemPoints: 0, totalPoints: 85, rank: 2 });
        // Members without any activity are still on the board and share the last rank.
        expect(board.entries.slice(2).map((e) => [e.displayName, e.totalPoints, e.rank])).toEqual([['Lead', 0, 3], ['Owner', 0, 3]]);
        expect(board.knowledgeSnapshotAt).toBe(123);

        const forBob = presentLeaderboard(board, { accountId: 'acct_bob', canSeeAllInputs: false }, 'dept-eng');
        expect(forBob.entries.map((e) => [e.displayName, e.rank, e.isMe, 'inputs' in e])).toEqual([['Alice', 1, false, false], ['Lead', 2, false, false]]);
        expect(forBob.entries[0].parts.ecosystem).toEqual({ published: 20, promoted: 50, subscribers: 15, invocations: 12, likes: 12 });
        expect(forBob.me).toMatchObject({ accountId: 'acct_bob', rank: 2, isMe: true, inputs: { knowledge: { businessMemories: 4 } } });
        expect(forBob.departments).toEqual([
            { topDeptId: 'dept-eng', topDeptName: 'Engineering', memberCount: 2 },
            { topDeptId: '__unassigned__', topDeptName: null, memberCount: 1 },
            { topDeptId: 'dept-ops', topDeptName: 'Operations', memberCount: 1 },
        ]);
        expect(presentLeaderboard(board, { accountId: 'acct_bob', canSeeAllInputs: false }, '__unassigned__').entries.map((e) => e.displayName)).toEqual(['Owner']);
        expect(presentLeaderboard(board, { accountId: 'acct_admin', canSeeAllInputs: true }, null).entries.every((e) => e.inputs !== undefined)).toBe(true);
        expect(presentLeaderboard(board, { accountId: 'acct_stranger', canSeeAllInputs: false }, null).me).toBeNull();
    });

    it('stores knowledge snapshots atomically with mode 0600, replacing by default and merging on request', () => {
        expect(knowledgeSnapshotStore.read()).toEqual({ updatedAt: null, accounts: {} });
        knowledgeSnapshotStore.put('acct_admin', { snapshots: [
            { accountId: 'acct_alice', businessMemories: 8, totalMemories: 10, sharedAllContributions: 2 },
            { accountId: 'acct_bob', businessMemories: 3 },
        ] }, 1000);
        const file = join(tempDir, 'lmc-knowledge-snapshots.json');
        expect(statSync(file).mode & 0o777).toBe(0o600);
        expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ schemaVersion: 1, updatedAt: 1000, updatedBy: 'acct_admin' });
        expect(knowledgeSnapshotStore.read().accounts).toEqual({
            acct_alice: { businessMemories: 8, totalMemories: 10, purityRatio: 0.8, sharedAllContributions: 2, updatedAt: 1000 },
            acct_bob: { businessMemories: 3, totalMemories: 3, purityRatio: 1, sharedAllContributions: 0, updatedAt: 1000 },
        });
        knowledgeSnapshotStore.put('acct_admin', { replace: false, snapshots: [{ accountId: 'acct_bob', businessMemories: 5, purityRatio: 0.5 }] }, 2000);
        expect(Object.keys(knowledgeSnapshotStore.read().accounts)).toEqual(['acct_alice', 'acct_bob']);
        expect(knowledgeSnapshotStore.read().accounts.acct_bob).toMatchObject({ businessMemories: 5, purityRatio: 0.5, updatedAt: 2000 });
        knowledgeSnapshotStore.put('acct_admin', { snapshots: [{ accountId: 'acct_bob', businessMemories: 1 }] }, 3000);
        expect(Object.keys(knowledgeSnapshotStore.read().accounts)).toEqual(['acct_bob']);
    });

    it('serves the board to every enabled account, hides other members\' raw numbers from members, and caches for 30 seconds', async () => {
        const app = buildApp();
        // The marketplace store stamps shares, likes and invocations with the real clock.
        nowMs = Date.now() + 60_000;
        const day = nowMs - HOUR;
        usageEvents = [
            { accountId: 'acct_alice', timestampMs: day, tokens: 100_000, channel: 'yulor_web' },
            { accountId: 'acct_bob', timestampMs: day - 20 * DAY, tokens: 100_000, channel: 'yulor_web' },
        ];
        // A real shared skill by Alice, subscribed, liked and invoked by Bob.
        marketplaceStore.createPersonalItem('acct_alice', { kind: 'skill', id: 'my-skill', name: 'Skill', description: '', category: 'custom', skill: { slug: 'shared-skill', content: 'Do the thing.' } });
        marketplaceStore.shareCustomItem('acct_alice', 'member', 'my-skill', true, { name: 'Alice' });
        const sharedId = communityItemIdFor('acct_alice', 'my-skill');
        marketplaceStore.updateSubscription('acct_bob', 'member', sharedId, { enabled: true });
        marketplaceStore.likeCommunityItem('acct_bob', sharedId, true);
        for (let i = 0; i < 5; i += 1) marketplaceStore.recordItemInvocation('acct_bob', sharedId);
        marketplaceStore.recordItemInvocation('acct_alice', sharedId);

        expect((await get(app, '/v1/lmc/leaderboard', 'nope')).statusCode).toBe(401);
        expect((await get(app, '/v1/lmc/leaderboard', 'gone-web')).statusCode).toBe(401);
        expect((await get(app, '/v1/lmc/leaderboard', 'alice-group-session')).statusCode).toBe(403);
        expect((await get(app, '/v1/lmc/leaderboard?period=year', 'alice-web')).statusCode).toBe(400);
        expect((await get(app, '/v1/lmc/leaderboard?tzOffsetMinutes=9999', 'alice-web')).statusCode).toBe(400);
        expect((await get(app, '/v1/lmc/leaderboard?extra=1', 'alice-web')).statusCode).toBe(400);
        const crossOrigin = await app.inject({ method: 'GET', url: '/v1/lmc/leaderboard', headers: { authorization: 'Bearer alice-web', origin: 'https://elsewhere.example.test' } });
        expect(crossOrigin.statusCode).toBe(403);

        const res = await get(app, '/v1/lmc/leaderboard', 'alice-web');
        expect(res.statusCode).toBe(200);
        expect(res.headers['cache-control']).toBe('no-store');
        const body = res.json();
        expect(Object.keys(body).sort()).toEqual([
            'departments', 'entries', 'generatedAt', 'knowledgeSnapshotAt', 'me', 'period', 'tiers', 'topDeptId', 'totalMembers', 'tzOffsetMinutes', 'window',
        ]);
        expect(body).toMatchObject({ period: 'week', tzOffsetMinutes: 0, topDeptId: null, totalMembers: 4, knowledgeSnapshotAt: null, generatedAt: nowMs });
        expect(body.tiers).toEqual([
            { level: 1, key: 'explorer', minPoints: 0 },
            { level: 2, key: 'practitioner', minPoints: 100 },
            { level: 3, key: 'builder', minPoints: 300 },
            { level: 4, key: 'architect', minPoints: 700 },
            { level: 5, key: 'evangelist', minPoints: 1500 },
        ]);
        const alice = body.entries[0];
        expect(Object.keys(alice).sort()).toEqual([
            'accountId', 'department', 'displayName', 'ecosystemPoints', 'inputs', 'isMe', 'knowledgePoints', 'parts', 'rank', 'tier', 'totalPoints', 'usagePoints',
        ]);
        // usage: 12 + 0 + 0 + 5 + 0; ecosystem: 20 published + 15 subscriber + 3 effective invocations*4 + 12 like
        expect(alice).toMatchObject({ accountId: 'acct_alice', displayName: 'Alice', isMe: true, rank: 1, usagePoints: 17, ecosystemPoints: 59, totalPoints: 76 });
        expect(alice.inputs.ecosystem).toEqual({ publishedSharedCount: 1, promotedCount: 0, uniqueSubscribers: 1, effectiveInvocations: 3, receivedLikes: 1 });
        expect(body.me).toEqual(alice);
        expect(body.entries.slice(1).every((e: any) => e.inputs !== undefined && e.isMe === false)).toBe(true);

        // Session credentials (non-group) may read it; managers see everyone's raw numbers.
        expect((await get(app, '/v1/lmc/leaderboard', 'alice-session')).statusCode).toBe(200);
        const managerBody = (await get(app, '/v1/lmc/leaderboard?topDeptId=dept-ops', 'coadmin-web')).json();
        expect(managerBody.entries.map((e: any) => e.accountId)).toEqual(['acct_bob']);
        expect(managerBody.entries[0].inputs.usage.requests).toBe(0);
        expect(managerBody.me).toMatchObject({ accountId: 'acct_coadmin', isMe: true });
        // All of the above came from one computation.
        expect(usageLoads).toBe(1);

        // Another period is its own computation: Bob's older usage shows up in the month view.
        const month = (await get(app, '/v1/lmc/leaderboard?period=month&tzOffsetMinutes=-480', 'bob-web')).json();
        expect(month.me).toMatchObject({ accountId: 'acct_bob', usagePoints: 17 });
        expect(usageLoads).toBe(2);

        // Within 30 seconds new usage is not visible yet; after that it is.
        usageEvents.push({ accountId: 'acct_bob', timestampMs: day, tokens: 100_000, channel: 'yulor_web' });
        nowMs += 29_000;
        expect((await get(app, '/v1/lmc/leaderboard', 'bob-web')).json().me.usagePoints).toBe(0);
        nowMs += 2_000;
        expect((await get(app, '/v1/lmc/leaderboard', 'bob-web')).json().me.usagePoints).toBe(17);
    });

    it('accepts knowledge snapshots from a full administrator on web or device only, and applies them at once', async () => {
        const app = buildApp();
        const put = (token: string, payload: unknown) => app.inject({
            method: 'PUT', url: '/v1/lmc/leaderboard/knowledge-snapshot', headers: { authorization: `Bearer ${token}` }, payload: payload as object,
        });
        const snapshot = { snapshots: [{ accountId: 'acct_bob', businessMemories: 10, totalMemories: 10, sharedAllContributions: 1 }] };
        expect((await get(app, '/v1/lmc/leaderboard', 'bob-web')).json().me.knowledgePoints).toBe(0);
        expect((await put('alice-web', snapshot)).statusCode).toBe(403);
        expect((await put('coadmin-web', snapshot)).statusCode).toBe(403);
        expect((await put('alice-session', snapshot)).statusCode).toBe(403);
        expect((await put('admin-web', { snapshots: [{ accountId: 'acct_bob', businessMemories: -1 }] })).statusCode).toBe(400);
        expect((await put('admin-web', { snapshots: [{ accountId: 'acct_bob', businessMemories: 1, note: 'x' }] })).statusCode).toBe(400);
        expect(knowledgeSnapshotStore.read().accounts).toEqual({});

        const ok = await put('admin-device', snapshot);
        expect(ok.statusCode).toBe(200);
        expect(ok.json()).toEqual({ success: true, accounts: 1, updatedAt: nowMs });
        // The cache is dropped on write: 80 + round(10*1*4) + 40.
        const after = (await get(app, '/v1/lmc/leaderboard', 'bob-web')).json();
        expect(after.me).toMatchObject({ knowledgePoints: 160, totalPoints: 160, rank: 1 });
        expect(after.me.tier.key).toBe('practitioner');
        expect(after.knowledgeSnapshotAt).toBe(nowMs);
        // Sending the same snapshot again changes nothing.
        expect((await put('admin-web', snapshot)).statusCode).toBe(200);
        expect((await get(app, '/v1/lmc/leaderboard', 'bob-web')).json().me.knowledgePoints).toBe(160);
    });

    it('merges admin-pushed external usage buckets seamlessly across windows without double-counting overlapping time or days', async () => {
        const app = buildApp();
        const putExt = (token: string, payload: unknown) => app.inject({
            method: 'PUT',
            url: '/v1/lmc/leaderboard/external-usage',
            headers: { authorization: `Bearer ${token}` },
            payload: payload as object,
        });
        const delExt = (token: string, sourceKey: string) => app.inject({
            method: 'DELETE',
            url: `/v1/lmc/leaderboard/external-usage/${sourceKey}`,
            headers: { authorization: `Bearer ${token}` },
        });

        // Only full administrators via web/device tokens may write or delete external usage.
        const sampleBody = {
            sourceKey: 'ext-node-a',
            buckets: [{ accountId: 'acct_admin', startMs: nowMs - 2 * HOUR, endMs: nowMs - 2 * HOUR + 90_000, requests: 12, tokens: 500_000, channel: 'yulor_web' }],
        };
        expect((await putExt('alice-web', sampleBody)).statusCode).toBe(403);
        expect((await putExt('coadmin-web', sampleBody)).statusCode).toBe(403);
        expect((await putExt('alice-session', sampleBody)).statusCode).toBe(403);
        expect((await putExt('admin-web', { sourceKey: 'bad key!', buckets: [] })).statusCode).toBe(400);
        expect((await putExt('admin-web', { sourceKey: 'ext-node-a', buckets: [{ accountId: 'acct_admin', startMs: 2000, endMs: 1000, requests: 1, tokens: 0 }] })).statusCode).toBe(400);
        expect((await putExt('admin-web', { sourceKey: 'ext-node-a', buckets: [{ accountId: 'acct_admin', startMs: 1000, endMs: 1000 + 25 * HOUR, requests: 1, tokens: 0 }] })).statusCode).toBe(400);

        // Long buckets (> 5 min) and midnight-crossing buckets preserve full active hours and active days.
        const sixtyMinStart = Date.UTC(2026, 5, 14, 23, 30);
        const sameDayStart = Date.UTC(2026, 5, 15, 10, 0);
        const longBoard = buildLeaderboardBoard({
            period: 'week',
            tzOffsetMinutes: 0,
            nowMs: Date.UTC(2026, 5, 15, 12),
            members: MEMBERS,
            usageEvents: [
                { accountId: 'acct_bob', timestampMs: sixtyMinStart, endTimestampMs: sixtyMinStart + HOUR, requests: 10, tokens: 100_000, channel: 'yulor_web' },
                { accountId: 'acct_alice', timestampMs: sameDayStart, endTimestampMs: sameDayStart + HOUR, requests: 8, tokens: 100_000, channel: 'yulor_web' },
            ],
            communityItems: [],
            invocations: new Map(),
            knowledge: { updatedAt: null, accounts: {} },
        });
        expect(longBoard.entries.find((e) => e.accountId === 'acct_bob')!.inputs.usage).toMatchObject({ activeDays: 2, netActiveHours: 1, requests: 10 });
        expect(longBoard.entries.find((e) => e.accountId === 'acct_alice')!.inputs.usage).toMatchObject({ activeDays: 1, netActiveHours: 1, requests: 8 });

        // Local event overlaps the same 5-minute window and same day as the external bucket.
        const base = nowMs - 2 * HOUR;
        usageEvents = [
            { accountId: 'acct_admin', timestampMs: base + 3 * MIN, tokens: 200_000, channel: 'dingtalk_dm' },
        ];

        const pushRes = await putExt('admin-device', {
            sourceKey: 'ext-node-a',
            buckets: [
                { accountId: 'acct_admin', startMs: base, endMs: base + 90_000, requests: 12, tokens: 500_000, channel: 'yulor_web' },
                { accountId: 'acct_admin', startMs: nowMs - 20 * DAY, endMs: nowMs - 20 * DAY + 60_000, requests: 5, tokens: 300_000, channel: 'yulor_web' },
            ],
        });
        expect(pushRes.statusCode).toBe(200);
        expect(pushRes.json()).toEqual({ success: true, sourceKey: 'ext-node-a', buckets: 2, updatedAt: nowMs });
        expect(statSync(join(tempDir, 'lmc-leaderboard-external-usage.json')).mode & 0o777).toBe(0o600);

        // Week view merges overlapping local + external events into 1 day, 1 segment of exactly 3 min (0.05 h), 13 requests, 700k tokens, 2 channels.
        const week = (await get(app, '/v1/lmc/leaderboard?period=week', 'admin-web')).json();
        expect(week.me.inputs.usage).toEqual({
            activeDays: 1,
            netActiveHours: 0.05,
            requests: 13,
            totalTokens: 700_000,
            activeChannels: 2,
        });

        // Month view includes the 20-day-old external bucket as well (2 days, 18 requests, 1M tokens).
        const month = (await get(app, '/v1/lmc/leaderboard?period=month', 'admin-web')).json();
        expect(month.me.inputs.usage).toMatchObject({
            activeDays: 2,
            requests: 18,
            totalTokens: 1_000_000,
            activeChannels: 2,
        });

        // Incremental upsert (replace: false) overwrites matching slot without duplicating requests/tokens.
        const upsertRes = await putExt('admin-device', {
            sourceKey: 'ext-node-a',
            replace: false,
            buckets: [
                { accountId: 'acct_admin', startMs: base, endMs: base + 100_000, requests: 15, tokens: 600_000, channel: 'yulor_web' },
            ],
        });
        expect(upsertRes.statusCode).toBe(200);
        expect(upsertRes.json().buckets).toBe(2);
        const weekAfterUpsert = (await get(app, '/v1/lmc/leaderboard?period=week', 'admin-web')).json();
        expect(weekAfterUpsert.me.inputs.usage.requests).toBe(16);
        expect(weekAfterUpsert.me.inputs.usage.totalTokens).toBe(800_000);

        // Deleting the source reverts immediately back to local-only usage.
        expect((await delExt('alice-web', 'ext-node-a')).statusCode).toBe(403);
        const delRes = await delExt('admin-device', 'ext-node-a');
        expect(delRes.statusCode).toBe(200);
        expect(delRes.json()).toMatchObject({ success: true, sourceKey: 'ext-node-a', removed: true });
        const weekAfterDelete = (await get(app, '/v1/lmc/leaderboard?period=week', 'admin-web')).json();
        expect(weekAfterDelete.me.inputs.usage).toMatchObject({ activeDays: 1, requests: 1, totalTokens: 200_000, activeChannels: 1 });
    });
});
