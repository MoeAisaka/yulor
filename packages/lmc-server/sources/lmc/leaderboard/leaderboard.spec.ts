import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadParallelEvents } from './parallelEvents';
import Fastify from 'fastify';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerFeedbackRoutes, resetFeedbackRateLimitsForTests } from '../feedback/routes';
import { invocationStore } from '../marketplace/invocations';
import { marketplaceStore } from '../marketplace/store';
import { communityItemIdFor } from '../marketplace/communityShare';
import {
    buildLeaderboardBoard,
    presentLeaderboard,
    resolveLeaderboardWindow,
    resolveNextWeeklySettlementMs,
    type LeaderboardUsageEvent,
    type LeaderboardParallelEvent,
} from './board';
import { resetCheerStoreForTests, resolveCheerWeekKey } from './cheerStore';
import { knowledgeSnapshotStore } from './knowledgeStore';
import { externalUsageStore } from './externalUsageStore';
import { registerLeaderboardRoutes, resetCheerRateLimitForTests, resetLeaderboardCacheForTests } from './routes';
import {
    computeActivity,
    computeCrystalPurity,
    computeEcosystemPoints,
    computeKnowledgePoints,
    computeUsagePoints,
    LEADERBOARD_AXES,
    MEDAL_MIN_PURITY_SAMPLE,
    resolveLeaderboardTier,
    scoreMember,
    softCapVolume,
} from './scoring';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

describe('parallel work database reads', () => {
    it('uses leading member indexes, deduplicates batches and bounds the all-time window on both tables', async () => {
        const mail = vi.fn().mockResolvedValue([]);
        const audit = vi.fn().mockResolvedValue([]);
        const db = { agentMail: { findMany: mail }, lmcAccessAudit: { findMany: audit } } as unknown as Parameters<typeof loadParallelEvents>[0];
        const untilMs = Date.UTC(2026, 11, 1);
        const ids = Array.from({ length: 501 }, (_, i) => 'member_' + i);
        const range = { gte: new Date(untilMs - 365 * DAY), lt: new Date(untilMs) };
        await loadParallelEvents(db, { sinceMs: null, untilMs }, []);
        expect(mail).not.toHaveBeenCalled();
        expect(audit).not.toHaveBeenCalled();
        await loadParallelEvents(db, { sinceMs: null, untilMs }, [...ids, ids[0]]);
        expect(mail).toHaveBeenCalledTimes(2);
        expect(audit).toHaveBeenCalledTimes(2);
        for (const [index, batch] of [ids.slice(0, 500), ids.slice(500)].entries()) {
            expect(mail.mock.calls[index][0].where).toEqual({ accountId: { in: batch },
                id: { startsWith: 'mail-' }, deliveredAt: range });
            expect(audit.mock.calls[index][0].where).toEqual({ actorId: { in: batch },
                action: 'specialist.dispatch', createdAt: range });
        }
    });

    it('keeps explicit history windows and emits only effective mail and running dispatches', async () => {
        const sinceMs = Date.UTC(2026, 4, 1);
        const untilMs = sinceMs + DAY;
        const range = { gte: new Date(sinceMs), lt: new Date(untilMs) };
        const delivered = { accountId: 'member', fromSessionId: 'hub', toSessionId: 'worker', deliveredAt: new Date(sinceMs) };
        const mail = vi.fn().mockResolvedValue([delivered, { ...delivered, toSessionId: 'hub' }, { ...delivered, deliveredAt: null }]);
        const audit = vi.fn().mockResolvedValue(['running', 'failed'].map(status => ({ actorId: 'member', createdAt: new Date(sinceMs),
            after: { sessionId: 'specialist', runId: 'run', status } })));
        const db = { agentMail: { findMany: mail }, lmcAccessAudit: { findMany: audit } } as unknown as Parameters<typeof loadParallelEvents>[0];
        expect(await loadParallelEvents(db, { sinceMs, untilMs }, ['member'])).toEqual([
            { kind: 'coordination', accountId: 'member', timestampMs: sinceMs, fromSessionId: 'hub', toSessionId: 'worker' },
            { kind: 'specialist', accountId: 'member', timestampMs: sinceMs, sessionId: 'specialist' },
        ]);
        expect(mail.mock.calls[0][0].where.deliveredAt).toEqual(range);
        expect(audit.mock.calls[0][0].where.createdAt).toEqual(range);
    });
});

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
            parts: { activeDays: 60, activeHours: 123, requests: 150, tokens: 38, channels: 30, parallelPoints: 0 },
        });
        expect(computeUsagePoints({ activeDays: 0, netActiveHours: 0, requests: 0, totalTokens: 0, activeChannels: 0 }).points).toBe(0);
        // Requests cannot outrun active days; one channel earns no channel bonus.
        expect(computeUsagePoints({ activeDays: 1, netActiveHours: 0, requests: 100_000, totalTokens: 0, activeChannels: 1 }).parts)
            .toEqual({ activeDays: 12, activeHours: 0, requests: 30, tokens: 0, channels: 0, parallelPoints: 0 });
        // Tokens grow on a log scale: 1000x the tokens is nowhere near 1000x the points.
        expect(computeUsagePoints({ activeDays: 1, netActiveHours: 0, requests: 0, totalTokens: 100_000, activeChannels: 1 }).parts.tokens).toBe(5);
        expect(computeUsagePoints({ activeDays: 1, netActiveHours: 0, requests: 0, totalTokens: 100_000_000, activeChannels: 1 }).parts.tokens).toBe(54);

        // 10 memories with purityRatio 0.8 (inferred T=12.5), S=2: CP=0.792, 4*10=40, round(80*0.792)=63, 2*40=80.
        expect(computeKnowledgePoints({ businessMemories: 10, purityRatio: 0.8, sharedAllContributions: 2 })).toEqual({
            points: 40 + 63 + 80,
            parts: { businessMemories: 40, purityBonus: 63, sharedAll: 80 },
            crystalPurity: 0.792,
        });
        expect(computeKnowledgePoints({ businessMemories: 0, totalMemories: 0, purityRatio: 0, sharedAllContributions: 0 })).toEqual({
            points: 0,
            parts: { businessMemories: 0, purityBonus: 0, sharedAll: 0 },
            crystalPurity: 0,
        });
        // Worked A2 examples for Crystal Purity & 4V + 8V*CP + 40S:
        expect(computeKnowledgePoints({ businessMemories: 19, totalMemories: 20, purityRatio: 0.95, sharedAllContributions: 0 })).toEqual({
            points: 214,
            parts: { businessMemories: 76, purityBonus: 138, sharedAll: 0 },
            crystalPurity: 0.9091,
        });
        expect(computeKnowledgePoints({ businessMemories: 19, totalMemories: 20, purityRatio: 0.95, highImportanceMemories: 15, sharedAllContributions: 0 }).points).toBe(222);
        expect(computeKnowledgePoints({ businessMemories: 19, totalMemories: 20, purityRatio: 0.95, sharedAllContributions: 1 }).points).toBe(257);
        expect(computeKnowledgePoints({ businessMemories: 12, totalMemories: 41, purityRatio: 12 / 41, sharedAllContributions: 0 }).points).toBe(77);
        expect(computeKnowledgePoints({ businessMemories: 1, totalMemories: 1, purityRatio: 1, sharedAllContributions: 0 }).points).toBe(9);
        expect(computeKnowledgePoints({ businessMemories: 20, totalMemories: 28, purityRatio: 20 / 28, sharedAllContributions: 0 }).points).toBe(192);
        expect(computeKnowledgePoints({ businessMemories: 20, totalMemories: 29, purityRatio: 20 / 29, sharedAllContributions: 0 }).points).toBe(188);
        expect(computeKnowledgePoints({ businessMemories: 41, totalMemories: 140, purityRatio: 41 / 140, sharedAllContributions: 0 }).points).toBe(244);
        expect(computeKnowledgePoints({ businessMemories: 30, totalMemories: 31, purityRatio: 30 / 31, sharedAllContributions: 0 }).points).toBe(345);
        expect(softCapVolume(30)).toBe(30);
        expect(softCapVolume(45)).toBeCloseTo(30 + 15 * Math.log(2), 10);

        expect(computeEcosystemPoints({ publishedSharedCount: 20, promotedCount: 2, uniqueSubscribers: 4, effectiveInvocations: 9, receivedLikes: 3 })).toEqual({
            points: 300 + 100 + 60 + 36 + 36,
            parts: { published: 300, promoted: 100, subscribers: 60, invocations: 36, likes: 36, feedback: 0, plaza: 0, collaboration: 0 },
        });
        expect(computeEcosystemPoints({
            publishedSharedCount: 0,
            promotedCount: 0,
            uniqueSubscribers: 0,
            effectiveInvocations: 0,
            receivedLikes: 0,
            feedbackResolvedCount: 4,
            feedbackAdoptedCount: 2,
            feedbackSupporters: 3,
        })).toEqual({
            points: 4 * 15 + 2 * 8 + 3 * 2,
            parts: { published: 0, promoted: 0, subscribers: 0, invocations: 0, likes: 0, feedback: 82, plaza: 0, collaboration: 0 },
        });
        expect(computeEcosystemPoints({
            publishedSharedCount: 0,
            promotedCount: 0,
            uniqueSubscribers: 0,
            effectiveInvocations: 0,
            receivedLikes: 0,
            liaisonCount: 20,
            dingtalkShareCount: 20,
            dingtalkActiveMsgCount: 30,
        })).toEqual({
            points: 15 * 6 + 15 * 5 + 25 * 3,
            parts: { published: 0, promoted: 0, subscribers: 0, invocations: 0, likes: 0, feedback: 0, plaza: 0, collaboration: 240 },
        });
        // Collaboration anti-gaming caps in board scoring:
        // - Liaison: max 2 per peer/day, max 3/day, ignores declined/expired/self
        // - DingTalk share: max 3/day
        // - Human-initiated DingTalk active messages (dingtalk_dm/dingtalk_group/active_dm): max 5/day, ignores yulor_web
        const collabNow = Date.UTC(2026, 11, 31, 12, 0, 0);
        const collabBoard = buildLeaderboardBoard({
            period: 'week',
            tzOffsetMinutes: 0,
            nowMs: collabNow,
            members: [
                { id: 'acct_a', displayName: 'A', department: null },
                { id: 'acct_b', displayName: 'B', department: null },
                { id: 'acct_c', displayName: 'C', department: null },
            ],
            usageEvents: [
                // 6 dingtalk_dm events same day -> capped at 5
                ...Array.from({ length: 6 }, (_, i) => ({
                    accountId: 'acct_a',
                    timestampMs: collabNow - (i + 1) * 60_000,
                    tokens: 1000,
                    channel: 'dingtalk_dm',
                })),
                // yulor_web never counts toward dingtalkActiveMsgCount
                { accountId: 'acct_b', timestampMs: collabNow - 60_000, tokens: 1000, channel: 'yulor_web' },
            ],
            communityItems: [],
            liaisonItems: [
                // 3 requests from A -> B same day (peer cap = 2)
                { fromAccountId: 'acct_a', toAccountId: 'acct_b', status: 'answered', answerSource: 'ai_auto_readonly', createdAt: collabNow - 300_000, updatedAt: collabNow - 290_000, resolvedAt: collabNow - 290_000 },
                { fromAccountId: 'acct_a', toAccountId: 'acct_b', status: 'answered', answerSource: 'ai_auto_readonly', createdAt: collabNow - 200_000, updatedAt: collabNow - 190_000, resolvedAt: collabNow - 190_000 },
                { fromAccountId: 'acct_a', toAccountId: 'acct_b', status: 'answered', answerSource: 'ai_auto_readonly', createdAt: collabNow - 100_000, updatedAt: collabNow - 90_000, resolvedAt: collabNow - 90_000 },
                // 1 request from A -> C same day (reaches daily cap = 3)
                { fromAccountId: 'acct_a', toAccountId: 'acct_c', status: 'pending_auto', answerSource: null, createdAt: collabNow - 50_000, updatedAt: collabNow - 50_000, resolvedAt: null },
                // declined / self ignored
                { fromAccountId: 'acct_c', toAccountId: 'acct_b', status: 'declined', answerSource: 'owner_declined', createdAt: collabNow - 40_000, updatedAt: collabNow - 30_000, resolvedAt: collabNow - 30_000 },
                { fromAccountId: 'acct_c', toAccountId: 'acct_c', status: 'answered', answerSource: 'owner_manual', createdAt: collabNow - 20_000, updatedAt: collabNow - 10_000, resolvedAt: collabNow - 10_000 },
            ],
            dingtalkAuditEvents: [
                // 4 shares by A same day -> capped at 3
                ...Array.from({ length: 4 }, (_, i) => ({ accountId: 'acct_a', kind: 'share' as const, timestampMs: collabNow - (i + 1) * 10_000 })),
                // 1 manual briefing DM by B
                { accountId: 'acct_b', kind: 'active_dm' as const, timestampMs: collabNow - 15_000 },
            ],
            invocations: new Map(),
            knowledge: { updatedAt: null, accounts: {} },
        });
        const entryA = collabBoard.entries.find((e) => e.accountId === 'acct_a')!;
        const entryB = collabBoard.entries.find((e) => e.accountId === 'acct_b')!;
        const entryC = collabBoard.entries.find((e) => e.accountId === 'acct_c')!;
        expect(entryA.inputs.ecosystem.liaisonCount).toBe(3);
        expect(entryA.inputs.ecosystem.dingtalkShareCount).toBe(3);
        expect(entryA.inputs.ecosystem.dingtalkActiveMsgCount).toBe(5);
        expect(entryA.parts.ecosystem.collaboration).toBe(3 * 6 + 3 * 5 + 5 * 3);
        expect(entryB.inputs.ecosystem.liaisonCount).toBe(2); // answered 2 from A (peer cap = 2)
        expect(entryB.inputs.ecosystem.dingtalkActiveMsgCount).toBe(1);
        expect(entryC.inputs.ecosystem.liaisonCount).toBe(0); // declined & self ignored
        // Plaza BBS scoring: quality posts (+15, cap 12), featured (+40, cap 10), peer likes (+6, cap 15/post)
        expect(computeEcosystemPoints({
            publishedSharedCount: 0,
            promotedCount: 0,
            uniqueSubscribers: 0,
            effectiveInvocations: 0,
            receivedLikes: 0,
            plazaPostsCount: 2,
            plazaFeaturedCount: 1,
            plazaLikes: 5,
        })).toEqual({
            points: 2 * 15 + 1 * 40 + 5 * 6,
            parts: { published: 0, promoted: 0, subscribers: 0, invocations: 0, likes: 0, feedback: 0, plaza: 100, collaboration: 0 },
        });
        // Period feedback cap (10 items) prioritizes resolved (+15) before adopted (+8)
        expect(computeEcosystemPoints({
            publishedSharedCount: 0,
            promotedCount: 0,
            uniqueSubscribers: 0,
            effectiveInvocations: 0,
            receivedLikes: 0,
            feedbackResolvedCount: 7,
            feedbackAdoptedCount: 6,
            feedbackSupporters: 0,
        }).parts.feedback).toBe(7 * 15 + 3 * 8);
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
        expect(scored).toMatchObject({ usagePoints: 401, knowledgePoints: 183, ecosystemPoints: 532, totalPoints: 1116 });
        expect(scored.tier.key).toBe('architect');
    });

    it('keeps knowledge scoring monotonic without cliffs across purity bands', () => {
        // Adding a business memory (with constant noise count) never decreases K; adding noise strictly decreases K.
        for (let b = 1; b <= 50; b += 1) {
            const base = computeKnowledgePoints({ businessMemories: b, totalMemories: b + 5, purityRatio: b / (b + 5), sharedAllContributions: 0 });
            const plusBiz = computeKnowledgePoints({ businessMemories: b + 1, totalMemories: b + 6, purityRatio: (b + 1) / (b + 6), sharedAllContributions: 0 });
            const plusNoise = computeKnowledgePoints({ businessMemories: b, totalMemories: b + 10, purityRatio: b / (b + 10), sharedAllContributions: 0 });
            expect(plusBiz.points).toBeGreaterThanOrEqual(base.points);
            expect(plusNoise.points).toBeLessThan(base.points);
        }
        // Cliff scan: B=20, P from 0.60 to 0.80 step 0.01 -> adjacent |ΔK| <= 6.
        let prevPoints: number | null = null;
        for (let step = 60; step <= 80; step += 1) {
            const p = step / 100;
            const cur = computeKnowledgePoints({ businessMemories: 20, purityRatio: p, sharedAllContributions: 0 }).points;
            if (prevPoints !== null) {
                expect(Math.abs(cur - prevPoints)).toBeLessThanOrEqual(6);
            }
            prevPoints = cur;
        }
        // Zero business memories always yields CP = 0 regardless of other inputs.
        expect(computeCrystalPurity({ businessMemories: 0, totalMemories: 10, purityRatio: 0, sharedAllContributions: 2 })).toBe(0);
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
        resetCheerRateLimitForTests();
        resetCheerStoreForTests();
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

    function buildApp(parallelEvents: LeaderboardParallelEvent[] = []) {
        const app = Fastify();
        registerLeaderboardRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (token) => TOKENS[token] ?? null,
            loadAccountRole: async (userId) => ACCOUNTS[userId] ?? null,
            listMembers: async () => MEMBERS,
            loadParallelEvents: async () => parallelEvents,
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

    const turn = (timestampMs: number, ...sessionIds: string[]): LeaderboardUsageEvent => ({
        accountId: 'acct_alice', timestampMs, tokens: 100, requests: sessionIds.length || 1, channel: 'yulor_web', sessionIds,
    });
    const parallelBoard = (events: LeaderboardUsageEvent[], tzOffsetMinutes = 0) => buildLeaderboardBoard({
        period: 'all', nowMs, tzOffsetMinutes, members: MEMBERS, usageEvents: events,
        communityItems: [], invocations: new Map(), knowledge: { updatedAt: null, accounts: {} },
    }).entries.find(e => e.accountId === 'acct_alice')!;

    it('counts distinct active turns once per slot and excludes idle, unrelated and ambiguous usage', () => {
        const t = nowMs - 120 * MIN;
        const noise = [
            turn(t, 'one'), turn(t + MIN, 'one'), { ...turn(t, 'idle'), tokens: 0 },
            { ...turn(t, 'foreign'), accountId: 'acct_bob' }, { ...turn(t, 'unconfirmed'), requests: 0 },
            turn(t + 15 * MIN, 'next'), turn(t + 14 * MIN, 'one'),
            { ...turn(t, 'a', 'b'), endTimestampMs: t + 16 * MIN },
            { ...turn(t), requests: 10000 }, { ...turn(t, 'a', 'b'), requests: 1 },
        ];
        expect(parallelBoard(noise).parts.usage.parallelPoints).toBe(0);
        const active = [...noise, turn(t + 2 * MIN, 'routine'), turn(t + 5 * MIN, 'mission'),
            turn(t + 20 * MIN, 'another'), turn(t + 30 * MIN, 'worker', 'hub')];
        const scored = parallelBoard(active);
        const baseline = parallelBoard(active.map(event => ({ ...event, sessionIds: undefined })));
        expect(scored.inputs.usage).toMatchObject({ parallelWorkDays: 1, parallelSlots: 3 });
        expect(scored.parts.usage.parallelPoints).toBe(12);
        expect(scored.totalPoints).toBe(baseline.totalPoints + 12);
        expect(scored.usagePoints).toBe(baseline.usagePoints + 12);
    });

    it('caps credited slots by local day and period even for sustained high concurrency', () => {
        const start = Date.UTC(2026, 5, 1, 15);
        const burst = (t: number) => Array.from({ length: 8 }, (_, i) => turn(t + i * 15 * MIN, 'hub', 'worker', 'routine'));
        expect(parallelBoard(burst(start)).inputs.usage.parallelSlots).toBe(3);
        expect(parallelBoard(burst(start), -480).inputs.usage).toMatchObject({ parallelSlots: 6, parallelWorkDays: 2 });
        const capped = parallelBoard(Array.from({ length: 8 }, (_, i) => burst(start + i * 86400000)).flat());
        expect(capped.inputs.usage).toMatchObject({ parallelSlots: 15, parallelWorkDays: 8 });
        expect(capped.parts.usage.parallelPoints).toBe(60);
    });

    it('does not credit an idle dispatch, a non-worker recipient or a specialist alongside a lone worker', async () => {
        const timestampMs = nowMs - MIN;
        const accountId = 'acct_alice';
        usageEvents = [turn(timestampMs, 'regular'), { ...turn(timestampMs - 15 * MIN, 'bound'), workerActive: true }];
        const app = buildApp([
            { kind: 'coordination', accountId, timestampMs, fromSessionId: 'sender', toSessionId: 'regular' },
            { kind: 'coordination', accountId, timestampMs, fromSessionId: 'sender', toSessionId: 'bound' },
            { kind: 'specialist', accountId, timestampMs: timestampMs - 15 * MIN, sessionId: 'service' },
            { kind: 'specialist', accountId, timestampMs: timestampMs - 30 * MIN, sessionId: 'service' },
            { kind: 'specialist', accountId: 'acct_bob', timestampMs, sessionId: 'service' },
        ]);
        try {
            const body = (await get(app, '/v1/lmc/leaderboard', 'alice-web')).json();
            expect(body.me.parts.usage.parallelPoints).toBe(0);
        } finally { await app.close(); }
    });

    it('requires working recipients or foreground activity, merges federation tags, and keeps witnesses private', async () => {
        const time = (n: number) => nowMs - (n * 15 + 1) * MIN;
        const accountId = 'acct_alice';
        usageEvents = [{ ...turn(time(1), 'worker'), workerActive: true }, turn(time(2), 'foreground'), turn(time(3), 'other'), turn(time(4), 'one')];
        const app = buildApp([
            { kind: 'coordination', accountId, timestampMs: time(1), fromSessionId: 'hub', toSessionId: 'worker' },
            { kind: 'specialist', accountId, timestampMs: time(2), sessionId: 'service' },
            { kind: 'coordination', accountId, timestampMs: time(3), fromSessionId: 'hub', toSessionId: 'idle' },
            { kind: 'coordination', accountId, timestampMs: time(4), fromSessionId: 'one', toSessionId: 'one' },
            { kind: 'specialist', accountId, timestampMs: time(5), sessionId: 'idle' },
        ]);
        externalUsageStore.put('acct_admin', { sourceKey: 'region', replace: true, buckets: [
            { accountId, startMs: time(6), requests: 2, tokens: 300, channel: 'yulor_web', sessionTags: ['secretTagA', 'secretTagB'] },
            { accountId, startMs: time(7), requests: 200, tokens: 2000, channel: 'yulor_web' },
        ] }, nowMs);
        try {
            const response = await get(app, '/v1/lmc/leaderboard?period=week&tzOffsetMinutes=0', 'alice-web');
            expect(response.statusCode).toBe(200);
            const body = response.json();
            expect(body.rules.parallelWork).toEqual({ windowMinutes: 15, pointsPerSlot: 4, dailyCap: 3, periodCap: 15 });
            expect(body.me.inputs.usage).toMatchObject({ parallelWorkDays: 1, parallelSlots: 3, requests: 206 });
            expect(body.me.parts.usage.parallelPoints).toBe(12);
            expect(response.body).not.toContain('secretTag');
            expect(response.body).not.toContain('sessionIds');
            expect(response.body).not.toContain('foreground');
        } finally { await app.close(); }
    });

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
            knowledge: { updatedAt: 123, accounts: { acct_bob: { businessMemories: 4, totalMemories: 5, purityRatio: 0.8, sharedAllContributions: 1, highImportanceMemories: null, updatedAt: 123 } } },
        });

        const alice = board.entries.find((e) => e.accountId === 'acct_alice')!;
        expect(alice.inputs).toEqual({
            usage: { parallelWorkDays: 0, parallelSlots: 0, activeDays: 2, netActiveHours: 0.08, requests: 3, totalTokens: 100_000, activeChannels: 2 },
            knowledge: { businessMemories: 0, purityRatio: 0, sharedAllContributions: 0, totalMemories: 0, highImportanceMemories: null, crystalPurity: 0 },
            ecosystem: {
                publishedSharedCount: 1,
                promotedCount: 1,
                uniqueSubscribers: 1,
                effectiveInvocations: 3,
                receivedLikes: 1,
                feedbackAdoptedCount: 0,
                feedbackResolvedCount: 0,
                feedbackSupporters: 0,
                plazaPostsCount: 0,
                plazaFeaturedCount: 0,
                plazaLikes: 0,
                liaisonCount: 0,
                dingtalkShareCount: 0,
                dingtalkActiveMsgCount: 1,
            },
        });
        // usage: 24 + round(0.075*10)=1 + round(3*0.15)=0 + round(log10(2)*18)=5 + 15; ecosystem: 20 + 50 + 15 + 12 + 12 + 3 (1 dingtalk_dm active msg)
        expect(alice).toMatchObject({ usagePoints: 45, knowledgePoints: 0, ecosystemPoints: 112, totalPoints: 157, rank: 1 });
        expect(alice.tier).toEqual({ level: 2, key: 'practitioner', minPoints: 100, nextMinPoints: 300 });
        const bob = board.entries.find((e) => e.accountId === 'acct_bob')!;
        // knowledge score uses smoothed purity and the volume cap
        expect(bob).toMatchObject({ usagePoints: 0, knowledgePoints: 79, ecosystemPoints: 0, totalPoints: 79, rank: 2 });
        // Members without any activity are still on the board and share the last rank.
        expect(board.entries.slice(2).map((e) => [e.displayName, e.totalPoints, e.rank])).toEqual([['Lead', 0, 3], ['Owner', 0, 3]]);
        expect(board.knowledgeSnapshotAt).toBe(123);

        const forBob = presentLeaderboard(board, { accountId: 'acct_bob', canSeeAllInputs: false }, 'dept-eng');
        expect(forBob.entries.map((e) => [e.displayName, e.rank, e.isMe, 'inputs' in e])).toEqual([['Alice', 1, false, false], ['Lead', 2, false, false]]);
        expect(forBob.entries[0].parts.ecosystem).toEqual({ published: 20, promoted: 50, subscribers: 15, invocations: 12, likes: 12, feedback: 0, plaza: 0, collaboration: 3 });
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
            acct_alice: { businessMemories: 8, totalMemories: 10, purityRatio: 0.8, sharedAllContributions: 2, highImportanceMemories: null, updatedAt: 1000 },
            acct_bob: { businessMemories: 3, totalMemories: 3, purityRatio: 1, sharedAllContributions: 0, highImportanceMemories: null, updatedAt: 1000 },
        });
        knowledgeSnapshotStore.put('acct_admin', {
            replace: false,
            collectorVersion: 'v2.1',
            snapshots: [{ accountId: 'acct_bob', businessMemories: 5, purityRatio: 0.5, highImportanceMemories: 9 }],
        }, 2000);
        expect(Object.keys(knowledgeSnapshotStore.read().accounts)).toEqual(['acct_alice', 'acct_bob']);
        // highImportanceMemories is clamped to <= businessMemories, and ratio-only push infers totalMemories = round(B / ratio).
        expect(knowledgeSnapshotStore.read().accounts.acct_bob).toMatchObject({
            businessMemories: 5,
            totalMemories: 10,
            purityRatio: 0.5,
            highImportanceMemories: 5,
            updatedAt: 2000,
        });
        expect(JSON.parse(readFileSync(file, 'utf8')).collectorVersion).toBe('v2.1');
        // Legacy snapshot files without highImportanceMemories or collectorVersion (including ratio-only T==B rows) load cleanly without inflating purity.
        writeFileSync(file, JSON.stringify({
            schemaVersion: 1,
            updatedAt: 500,
            updatedBy: 'acct_admin',
            accounts: {
                acct_legacy: { businessMemories: 6, totalMemories: 4, purityRatio: 0.9, sharedAllContributions: 1, updatedAt: 500 },
                acct_ratio_only: { businessMemories: 10, totalMemories: 10, purityRatio: 0.5, sharedAllContributions: 0, updatedAt: 500 },
            },
        }), { mode: 0o600 });
        expect(knowledgeSnapshotStore.read().accounts.acct_legacy).toEqual({
            businessMemories: 6,
            totalMemories: 7,
            purityRatio: 0.9,
            sharedAllContributions: 1,
            highImportanceMemories: null,
            updatedAt: 500,
        });
        expect(knowledgeSnapshotStore.read().accounts.acct_ratio_only).toEqual({
            businessMemories: 10,
            totalMemories: 20,
            purityRatio: 0.5,
            sharedAllContributions: 0,
            highImportanceMemories: null,
            updatedAt: 500,
        });
        // Full replace without collectorVersion clears stale collectorVersion.
        knowledgeSnapshotStore.put('acct_admin', { snapshots: [{ accountId: 'acct_bob', businessMemories: 1 }] }, 3000);
        expect(Object.keys(knowledgeSnapshotStore.read().accounts)).toEqual(['acct_bob']);
        expect(JSON.parse(readFileSync(file, 'utf8')).collectorVersion).toBeNull();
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
        // A member's share waits for a manager's approval before others can subscribe.
        marketplaceStore.reviewCommunityItem('acct_admin', sharedId, 'approve');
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
            'axisCounts', 'axisLeaders', 'departments', 'entries', 'generatedAt', 'knowledgeSnapshotAt', 'me', 'nextSettlementAt', 'period', 'rules', 'tiers', 'topDeptId', 'totalMembers', 'tzOffsetMinutes', 'viewerExcludedAsAdmin', 'window',
        ]);
        expect(body).toMatchObject({ period: 'week', tzOffsetMinutes: 0, topDeptId: null, totalMembers: 4, knowledgeSnapshotAt: null, generatedAt: nowMs });
        expect(body.nextSettlementAt).toBe(resolveNextWeeklySettlementMs(nowMs, 0));
        expect(body.tiers).toEqual([
            { level: 1, key: 'explorer', minPoints: 0 },
            { level: 2, key: 'practitioner', minPoints: 100 },
            { level: 3, key: 'builder', minPoints: 300 },
            { level: 4, key: 'architect', minPoints: 700 },
            { level: 5, key: 'evangelist', minPoints: 1500 },
        ]);
        const alice = body.entries[0];
        expect(Object.keys(alice).sort()).toEqual([
            'accountId', 'avatarUrl', 'axes', 'cheerCount', 'cheeredByMe', 'dailyHeat', 'department', 'displayName', 'ecosystemPoints', 'inputs', 'isMe', 'knowledgePoints', 'medals', 'parts', 'rank', 'rankDelta', 'streakDays', 'tier', 'totalPoints', 'usagePoints',
        ]);
        // usage: 12 + 0 + 0 + 5 + 0; ecosystem: 20 published + 15 subscriber + 3 effective invocations*4 + 12 like
        expect(alice).toMatchObject({ accountId: 'acct_alice', displayName: 'Alice', isMe: true, rank: 1, usagePoints: 17, ecosystemPoints: 59, totalPoints: 76 });
        expect(alice.inputs.ecosystem).toEqual({
            publishedSharedCount: 1,
            promotedCount: 0,
            uniqueSubscribers: 1,
            effectiveInvocations: 3,
            receivedLikes: 1,
            feedbackAdoptedCount: 0,
            feedbackResolvedCount: 0,
            feedbackSupporters: 0,
            plazaPostsCount: 0,
            plazaFeaturedCount: 0,
            plazaLikes: 0,
            liaisonCount: 0,
            dingtalkShareCount: 0,
            dingtalkActiveMsgCount: 0,
        });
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
        // The cache is dropped on write: 4*10 + round(8*10*0.9333) + 40 = 40 + 75 + 40 = 155.
        const after = (await get(app, '/v1/lmc/leaderboard', 'bob-web')).json();
        expect(after.me).toMatchObject({ knowledgePoints: 155, totalPoints: 155, rank: 1 });
        expect(after.me.tier.key).toBe('practitioner');
        expect(after.knowledgeSnapshotAt).toBe(nowMs);
        // Sending the same snapshot again changes nothing.
        expect((await put('admin-web', snapshot)).statusCode).toBe(200);
        expect((await get(app, '/v1/lmc/leaderboard', 'bob-web')).json().me.knowledgePoints).toBe(155);
        // Optional highImportanceMemories & collectorVersion are accepted and applied.
        const richRes = await put('admin-web', {
            collectorVersion: 'v2.1',
            snapshots: [{ accountId: 'acct_bob', businessMemories: 10, totalMemories: 10, highImportanceMemories: 10, sharedAllContributions: 1 }],
        });
        expect(richRes.statusCode).toBe(200);
        const afterRich = (await get(app, '/v1/lmc/leaderboard', 'bob-web')).json();
        expect(afterRich.me.inputs.knowledge.highImportanceMemories).toBe(10);
        expect(afterRich.me.inputs.knowledge.crystalPurity).toBeGreaterThan(after.me.inputs.knowledge.crystalPurity);
        // Ratio-only push (omitted totalMemories, purityRatio=0.5) must infer T=20 and never inflate CP to 11/12.
        const ratioRes = await put('admin-web', {
            snapshots: [{ accountId: 'acct_bob', businessMemories: 10, purityRatio: 0.5 }],
        });
        expect(ratioRes.statusCode).toBe(200);
        const afterRatio = (await get(app, '/v1/lmc/leaderboard', 'bob-web')).json();
        expect(afterRatio.me.inputs.knowledge).toMatchObject({ businessMemories: 10, totalMemories: 20, purityRatio: 0.5, crystalPurity: 0.5 });
        expect(afterRatio.me.knowledgePoints).toBe(80);

        // Large external-usage PUT must reject unauthenticated / non-admin callers in onRequest BEFORE JSON parsing
        const unauthExt = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/leaderboard/external-usage',
            headers: { 'content-type': 'application/json' },
            payload: '{"broken":',
        });
        expect(unauthExt.statusCode).toBe(401);
        const memberExt = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/leaderboard/external-usage',
            headers: { authorization: 'Bearer alice-web', 'content-type': 'application/json' },
            payload: '{"broken":',
        });
        expect(memberExt.statusCode).toBe(403);
    });

    it('computes whole-team 6-axis normalization, unique top-3 medals, purity sample guard, and department invariance', () => {
        const day = Date.UTC(2026, 5, 15, 9);
        const fiveMembers = [
            ...MEMBERS,
            { id: 'acct_charlie', displayName: 'Charlie', department: { topDeptId: 'dept-ops', topDeptName: 'Operations' } },
        ];
        const board = buildLeaderboardBoard({
            period: 'week',
            tzOffsetMinutes: 0,
            nowMs,
            members: fiveMembers,
            usageEvents: [
                // Owner & Lead tie on focus/throughput raw; Owner has extra knowledge totalPoints to break tie cleanly.
                { accountId: 'acct_admin', timestampMs: day, tokens: 100_000, channel: 'yulor_web' },
                { accountId: 'acct_coadmin', timestampMs: day, tokens: 100_000, channel: 'yulor_web' },
                { accountId: 'acct_alice', timestampMs: day, tokens: 100_000, channel: 'yulor_web' },
                { accountId: 'acct_alice', timestampMs: day + 2 * MIN, tokens: 100_000, channel: 'dingtalk_dm' },
                { accountId: 'acct_alice', timestampMs: day + 3 * MIN, tokens: 100_000, channel: 'dingtalk_group' },
            ],
            communityItems: [],
            invocations: new Map(),
            knowledge: {
                updatedAt: nowMs,
                accounts: {
                    // Charlie has 1/1 (B < 5): counts in axisCounts.purity (raw > 0) but MUST NOT qualify for purity medal.
                    acct_charlie: { businessMemories: 1, totalMemories: 1, purityRatio: 1, sharedAllContributions: 0, highImportanceMemories: 1, updatedAt: nowMs },
                    // Owner, Lead, Alice, Bob all have B >= 5 with distinct purity scores.
                    acct_admin: { businessMemories: 20, totalMemories: 20, purityRatio: 1, sharedAllContributions: 1, highImportanceMemories: 20, updatedAt: nowMs },
                    acct_coadmin: { businessMemories: 10, totalMemories: 12, purityRatio: 10 / 12, sharedAllContributions: 0, highImportanceMemories: 5, updatedAt: nowMs },
                    acct_alice: { businessMemories: 10, totalMemories: 15, purityRatio: 10 / 15, sharedAllContributions: 0, highImportanceMemories: 5, updatedAt: nowMs },
                    acct_bob: { businessMemories: 5, totalMemories: 20, purityRatio: 0.25, sharedAllContributions: 0, highImportanceMemories: 0, updatedAt: nowMs },
                },
            },
        });

        const charlie = board.entries.find((e) => e.accountId === 'acct_charlie')!;
        expect(MEDAL_MIN_PURITY_SAMPLE).toBe(5);
        expect(charlie.axes.purity.raw).toBeGreaterThan(0);
        expect(charlie.axes.purity.qualified).toBe(false);
        expect(charlie.axes.purity.topPercent).toBeNull();
        expect(charlie.medals.some((m) => m.axis === 'purity')).toBe(false);

        // Unique 1/2/3 medal places on every axis, and purity top-3 excludes 1/1 Charlie.
        for (const axis of LEADERBOARD_AXES) {
            const winners = board.entries
                .flatMap((e) => e.medals.filter((m) => m.axis === axis).map((m) => ({ id: e.accountId, place: m.place })))
                .sort((a, b) => a.place - b.place);
            expect(winners.map((w) => w.place)).toEqual(winners.map((_, idx) => idx + 1));
            expect(winners.length).toBeLessThanOrEqual(3);
        }
        // Focus tiebreak: Alice (3ch/extra active time? actually 1d + 3min=1 -> 12+1=13) vs Owner (12, higher totalPoints) vs Lead (12, lower totalPoints).
        const focusWinners = board.entries
            .flatMap((e) => e.medals.filter((m) => m.axis === 'focus').map((m) => ({ id: e.accountId, place: m.place })))
            .sort((a, b) => a.place - b.place);
        expect(focusWinners).toEqual([
            { id: 'acct_alice', place: 1 },
            { id: 'acct_admin', place: 2 },
            { id: 'acct_coadmin', place: 3 },
        ]);
        // Purity leader matches gold medalist; axisCounts.purity includes Charlie (raw > 0) = 5.
        expect(board.axisCounts.purity).toBe(5);
        expect(board.axisLeaders.purity?.accountId).toBe('acct_admin');
        // Reach absolute scale: 3 channels -> 100.
        const alice = board.entries.find((e) => e.accountId === 'acct_alice')!;
        expect(alice.axes.reach).toMatchObject({ raw: 3, score: 100, qualified: true });

        // Filtering by topDeptId MUST keep axes, medals, axisCounts, and axisLeaders identical to the whole-team board.
        const wholeView = presentLeaderboard(board, { accountId: 'acct_alice', canSeeAllInputs: false }, null);
        const deptView = presentLeaderboard(board, { accountId: 'acct_alice', canSeeAllInputs: false }, 'dept-eng');
        expect(deptView.axisCounts).toEqual(wholeView.axisCounts);
        expect(deptView.axisLeaders).toEqual(wholeView.axisLeaders);
        for (const entry of deptView.entries) {
            const wholeEntry = wholeView.entries.find((e) => e.accountId === entry.accountId)!;
            expect(entry.axes).toEqual(wholeEntry.axes);
            expect(entry.medals).toEqual(wholeEntry.medals);
        }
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
            parallelWorkDays: 0,
            parallelSlots: 0,
        });

        // Month view includes the 20-day-old external bucket as well (2 days, 18 requests, 1M tokens).
        const month = (await get(app, '/v1/lmc/leaderboard?period=month', 'admin-web')).json();
        expect(month.me.inputs.usage).toMatchObject({
            activeDays: 2,
            requests: 18,
            totalTokens: 1_000_000,
            activeChannels: 2,
            parallelWorkDays: 0,
            parallelSlots: 0,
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

        // P2-04 regression: 24h external bucket straddling window start scales tokens proportionally (12h/24h -> 1200 of 2400)
        const sevenDaysAgo = nowMs - 7 * DAY;
        await putExt('admin-device', {
            sourceKey: 'ext-straddle',
            buckets: [
                { accountId: 'acct_bob', startMs: sevenDaysAgo - 12 * HOUR, endMs: sevenDaysAgo + 12 * HOUR, requests: 10, tokens: 2400, channel: 'yulor_web' },
            ],
        });
        const straddleEvents = externalUsageStore.listEvents({ sinceMs: sevenDaysAgo, untilMs: nowMs });
        expect(straddleEvents).toHaveLength(1);
        expect(straddleEvents[0].tokens).toBe(1200);
        expect(straddleEvents[0].requests).toBe(5);
        await delExt('admin-device', 'ext-straddle');
    });

    it('computes v3 settlement timestamps, avatarUrl, >14d streaks, 14-day dailyHeat, and previous-window rankDelta', () => {
        // 2026-06-15 is a Monday; next local Monday is 2026-06-22 00:00 local.
        const mondayNoonUtc = Date.UTC(2026, 5, 15, 12);
        expect(resolveNextWeeklySettlementMs(mondayNoonUtc, 0)).toBe(Date.UTC(2026, 5, 22, 0));
        // Sunday 2026-06-14 23:00 UTC -> next Monday is 1 hour later (2026-06-15 00:00 UTC).
        expect(resolveNextWeeklySettlementMs(Date.UTC(2026, 5, 14, 23), 0)).toBe(Date.UTC(2026, 5, 15, 0));
        // UTC+8 (-480): Sunday 2026-06-14 17:00 UTC is already Monday 01:00 local -> next Monday is 2026-06-21 16:00 UTC.
        expect(resolveNextWeeklySettlementMs(Date.UTC(2026, 5, 14, 17), -480)).toBe(Date.UTC(2026, 5, 21, 16));
        // UTC-5 (+300): Monday 2026-06-15 02:00 UTC is still Sunday 21:00 local -> next Monday is 2026-06-15 05:00 UTC.
        expect(resolveNextWeeklySettlementMs(Date.UTC(2026, 5, 15, 2), 300)).toBe(Date.UTC(2026, 5, 15, 5));
        expect(resolveCheerWeekKey(Date.UTC(2026, 5, 14, 17), -480)).toBe('2026-06-15');

        const membersWithAvatars = [
            { id: 'acct_admin', displayName: 'Owner', department: null, avatarUrl: 'https://cdn.example.test/owner.png' },
            { id: 'acct_coadmin', displayName: 'Lead', department: ENG, avatarUrl: '   ' },
            { id: 'acct_alice', displayName: 'Alice', department: ENG },
            { id: 'acct_bob', displayName: 'Bob', department: { topDeptId: 'dept-ops', topDeptName: 'Operations' }, avatarUrl: null },
        ];
        const today = Date.UTC(2026, 5, 15, 10);
        const events: LeaderboardUsageEvent[] = [];
        // Owner: active every day for 20 consecutive days (ending today) with heavy activity -> #1 for 3 weeks straight (streak: 3), streakDays: 20.
        for (let d = 0; d < 20; d += 1) {
            events.push({ accountId: 'acct_admin', timestampMs: today - d * DAY, requests: d === 0 ? 40 : 12, tokens: 500_000, channel: 'yulor_web' });
        }
        // Lead: active yesterday & 2 days ago only (grace period keeps streakDays=2), strong current week, weak previous week -> rank moves up.
        events.push({ accountId: 'acct_coadmin', timestampMs: today - DAY, requests: 20, tokens: 400_000, channel: 'yulor_web' });
        events.push({ accountId: 'acct_coadmin', timestampMs: today - 2 * DAY, requests: 20, tokens: 400_000, channel: 'dingtalk_dm' });
        events.push({ accountId: 'acct_coadmin', timestampMs: today - 9 * DAY, requests: 1, tokens: 10_000, channel: 'yulor_web' });
        // Alice: active 2 days ago only (inactive today & yesterday -> streak broken -> 0), weaker this week than last week -> rank moves down.
        events.push({ accountId: 'acct_alice', timestampMs: today - 2 * DAY, requests: 1, tokens: 10_000, channel: 'yulor_web' });
        events.push({ accountId: 'acct_alice', timestampMs: today - 8 * DAY, requests: 30, tokens: 500_000, channel: 'yulor_web' });
        events.push({ accountId: 'acct_alice', timestampMs: today - 9 * DAY, requests: 30, tokens: 500_000, channel: 'dingtalk_dm' });
        // Bob: only active today (new this week, zero previous week) -> rankDelta { kind: 'new', value: 0 }, streakDays: 1.
        events.push({ accountId: 'acct_bob', timestampMs: today, requests: 1, tokens: 1000, channel: 'yulor_web' });

        const weekBoard = buildLeaderboardBoard({
            period: 'week',
            tzOffsetMinutes: 0,
            nowMs: mondayNoonUtc,
            members: membersWithAvatars,
            usageEvents: events,
            communityItems: [],
            invocations: new Map(),
            knowledge: { updatedAt: null, accounts: {} },
        });
        const owner = weekBoard.entries.find((e) => e.accountId === 'acct_admin')!;
        const lead = weekBoard.entries.find((e) => e.accountId === 'acct_coadmin')!;
        const alice = weekBoard.entries.find((e) => e.accountId === 'acct_alice')!;
        const bob = weekBoard.entries.find((e) => e.accountId === 'acct_bob')!;

        expect(owner.avatarUrl).toBe('https://cdn.example.test/owner.png');
        expect(lead.avatarUrl).toBeNull();
        expect(alice.avatarUrl).toBeNull();
        expect(owner.streakDays).toBe(20);
        expect(lead.streakDays).toBe(2);
        expect(alice.streakDays).toBe(0);
        expect(bob.streakDays).toBe(1);
        expect(owner.dailyHeat).toHaveLength(14);
        expect(owner.dailyHeat.every((level) => level >= 1 && level <= 4)).toBe(true);
        expect(owner.dailyHeat[13]).toBe(4);
        expect(bob.dailyHeat.slice(0, 13)).toEqual(new Array(13).fill(0));
        expect(bob.dailyHeat[13]).toBe(1);

        expect(owner.rank).toBe(1);
        expect(owner.rankDelta).toEqual({ kind: 'streak', value: 3 });
        expect(lead.rank).toBe(2);
        expect(lead.rankDelta).toEqual({ kind: 'up', value: 1 });
        expect(alice.rank).toBe(3);
        expect(alice.rankDelta).toEqual({ kind: 'down', value: 1 });
        expect(bob.rankDelta).toEqual({ kind: 'new', value: 0 });

        // `all` period has no previous-window comparison, so rankDelta is always null.
        const allBoard = buildLeaderboardBoard({
            period: 'all',
            tzOffsetMinutes: 0,
            nowMs: mondayNoonUtc,
            members: membersWithAvatars,
            usageEvents: events,
            communityItems: [],
            invocations: new Map(),
            knowledge: { updatedAt: null, accounts: {} },
        });
        expect(allBoard.entries.every((e) => e.rankDelta === null)).toBe(true);
    });

    it('enforces auth, self-cheer guard, rate limits, per-viewer isolation, and corrupt-store safety on POST /v1/lmc/leaderboard/cheer', async () => {
        const app = buildApp();
        const postCheer = (token: string, payload: unknown, headers: Record<string, string> = {}) => app.inject({
            method: 'POST',
            url: '/v1/lmc/leaderboard/cheer',
            headers: { authorization: `Bearer ${token}`, ...headers },
            payload: payload as object,
        });

        // Auth, credential kind, origin, input validation, self-cheer and unknown target guards.
        expect((await postCheer('nope', { targetAccountId: 'acct_bob' })).statusCode).toBe(401);
        expect((await postCheer('gone-web', { targetAccountId: 'acct_bob' })).statusCode).toBe(401);
        expect((await postCheer('alice-session', { targetAccountId: 'acct_bob' })).statusCode).toBe(403);
        expect((await postCheer('alice-group-session', { targetAccountId: 'acct_bob' })).statusCode).toBe(403);
        expect((await postCheer('alice-web', { targetAccountId: 'acct_bob' }, { origin: 'https://evil.example.test' })).statusCode).toBe(403);
        const selfRes = await postCheer('alice-web', { targetAccountId: 'acct_alice' });
        expect(selfRes.statusCode).toBe(400);
        expect(selfRes.json().code).toBe('self_cheer_forbidden');
        expect((await postCheer('alice-web', { targetAccountId: '' })).statusCode).toBe(400);
        expect((await postCheer('alice-web', { targetAccountId: 'acct_bob', extra: true })).statusCode).toBe(400);
        const missingRes = await postCheer('alice-web', { targetAccountId: 'acct_missing' });
        expect(missingRes.statusCode).toBe(404);
        expect(missingRes.json().code).toBe('member_not_found');

        // Toggle ON writes atomic 0600 JSON and reflects per-viewer `cheeredByMe` across one shared board cache load.
        const onRes = await postCheer('alice-web', { targetAccountId: 'acct_bob', period: 'week', tzOffsetMinutes: 0 });
        expect(onRes.statusCode).toBe(200);
        expect(onRes.json()).toEqual({ targetAccountId: 'acct_bob', cheeredByMe: true, cheerCount: 1 });
        const cheerFile = join(tempDir, 'lmc-leaderboard-cheers.json');
        expect(statSync(cheerFile).mode & 0o777).toBe(0o600);

        usageLoads = 0;
        const aliceBoard = (await get(app, '/v1/lmc/leaderboard?period=week', 'alice-web')).json();
        const leadBoard = (await get(app, '/v1/lmc/leaderboard?period=week', 'coadmin-web')).json();
        const bobBoard = (await get(app, '/v1/lmc/leaderboard?period=week', 'bob-web')).json();
        expect(usageLoads).toBe(1);
        expect(aliceBoard.entries.find((e: any) => e.accountId === 'acct_bob')).toMatchObject({ cheerCount: 1, cheeredByMe: true });
        expect(leadBoard.entries.find((e: any) => e.accountId === 'acct_bob')).toMatchObject({ cheerCount: 1, cheeredByMe: false });
        expect(bobBoard.me).toMatchObject({ accountId: 'acct_bob', cheerCount: 1, cheeredByMe: false });

        // Toggle OFF clears board cache immediately and decrements back to 0.
        const offRes = await postCheer('alice-web', { targetAccountId: 'acct_bob', period: 'week', tzOffsetMinutes: 0 });
        expect(offRes.statusCode).toBe(200);
        expect(offRes.json()).toEqual({ targetAccountId: 'acct_bob', cheeredByMe: false, cheerCount: 0 });
        const afterOff = (await get(app, '/v1/lmc/leaderboard?period=week', 'alice-web')).json();
        expect(afterOff.entries.find((e: any) => e.accountId === 'acct_bob')).toMatchObject({ cheerCount: 0, cheeredByMe: false });

        // Rate limit: 30 toggles per 60s window for the same actor -> 31st returns 429; advancing clock >60s recovers.
        resetCheerRateLimitForTests();
        for (let i = 0; i < 30; i += 1) {
            expect((await postCheer('coadmin-web', { targetAccountId: 'acct_bob' })).statusCode).toBe(200);
        }
        const limited = await postCheer('coadmin-web', { targetAccountId: 'acct_bob' });
        expect(limited.statusCode).toBe(429);
        expect(limited.json().code).toBe('rate_limited');
        nowMs += 61_000;
        expect((await postCheer('coadmin-web', { targetAccountId: 'acct_bob' })).statusCode).toBe(200);

        // Corrupt JSON on disk: writes fail closed without wiping the file, while read-only GET still succeeds.
        writeFileSync(cheerFile, '{corrupt-json', { mode: 0o600 });
        resetLeaderboardCacheForTests();
        const corruptWrite = await postCheer('admin-device', { targetAccountId: 'acct_bob' });
        expect(corruptWrite.statusCode).toBe(500);
        expect(readFileSync(cheerFile, 'utf8')).toBe('{corrupt-json');
        const corruptRead = await get(app, '/v1/lmc/leaderboard?period=week', 'alice-web');
        expect(corruptRead.statusCode).toBe(200);
        expect(corruptRead.json().entries.find((e: any) => e.accountId === 'acct_bob')).toMatchObject({ cheerCount: 0, cheeredByMe: false });
    });

    it('scores confirmed/planned (+8) and resolved (+15) product feedback plus peer supporters (+2) with anti-gaming caps', () => {
        const nowMs = Date.UTC(2026, 11, 22, 10, 0, 0);
        const members = [
            { id: 'acct_alice', displayName: 'Alice', department: null },
            { id: 'acct_bob', displayName: 'Bob', department: null },
            ...Array.from({ length: 12 }, (_, idx) => ({ id: `acct_p${idx}`, displayName: `Peer${idx}`, department: null })),
        ];
        const feedbackItems = [
            // Open and wont_fix must score 0 (even with votes)
            { id: 'fb_open', authorAccountId: 'acct_alice', status: 'open', createdAt: nowMs - 1000, updatedAt: nowMs - 1000, statusUpdatedAt: null, voterIds: ['acct_alice', 'acct_bob'] },
            { id: 'fb_wont', authorAccountId: 'acct_alice', status: 'wont_fix', createdAt: nowMs - 1000, updatedAt: nowMs - 500, statusUpdatedAt: nowMs - 500, voterIds: ['acct_bob'] },
            // Planned (+8) + 1 valid peer supporter (+2); self-vote and unknown voter excluded
            { id: 'fb_plan', authorAccountId: 'acct_alice', status: 'planned', createdAt: nowMs - 10 * 86_400_000, updatedAt: nowMs - 1000, statusUpdatedAt: nowMs - 1000, voterIds: ['acct_alice', 'acct_bob', 'acct_ghost'] },
            // Resolved (+15) + 12 peer supporters capped at 5 (+10)
            { id: 'fb_res', authorAccountId: 'acct_alice', status: 'resolved', createdAt: nowMs - 1000, updatedAt: nowMs - 500, statusUpdatedAt: nowMs - 500, voterIds: ['acct_alice', ...Array.from({ length: 12 }, (_, i) => `acct_p${i}`)] },
            // Outside weekly window (20 days ago) -> excluded on week, included on month
            { id: 'fb_old', authorAccountId: 'acct_alice', status: 'resolved', createdAt: nowMs - 20 * 86_400_000, updatedAt: nowMs - 20 * 86_400_000, statusUpdatedAt: nowMs - 20 * 86_400_000, voterIds: ['acct_bob'] },
            // Period cap check for Bob: 25 confirmed items with 1 supporter each -> capped at 10 items & 10 supporters
            ...Array.from({ length: 25 }, (_, i) => ({
                id: `fb_bob_${i}`,
                authorAccountId: 'acct_bob',
                status: 'confirmed',
                createdAt: nowMs - 2000,
                updatedAt: nowMs - 1000 + i,
                statusUpdatedAt: nowMs - 1000 + i,
                voterIds: ['acct_bob', 'acct_alice'],
            })),
        ];

        const weekBoard = buildLeaderboardBoard({
            period: 'week',
            tzOffsetMinutes: 0,
            nowMs,
            members,
            usageEvents: [],
            communityItems: [],
            feedbackItems,
            invocations: new Map(),
            knowledge: { updatedAt: null, accounts: {} },
        });
        const aliceWeek = weekBoard.entries.find((e) => e.accountId === 'acct_alice')!;
        // planned(8) + resolved(15) + supporters(1 + 5 = 6)*2 = 35
        expect(aliceWeek.ecosystemPoints).toBe(35);
        expect(aliceWeek.parts.ecosystem.feedback).toBe(35);
        expect(aliceWeek.inputs.ecosystem).toMatchObject({
            feedbackAdoptedCount: 1,
            feedbackResolvedCount: 1,
            feedbackSupporters: 6,
        });
        expect(aliceWeek.axes.influence.raw).toBe(35);

        const bobWeek = weekBoard.entries.find((e) => e.accountId === 'acct_bob')!;
        // Capped at 10 confirmed items (80) + 10 supporters (20) = 100
        expect(bobWeek.parts.ecosystem.feedback).toBe(100);
        expect(bobWeek.inputs.ecosystem).toMatchObject({
            feedbackAdoptedCount: 10,
            feedbackResolvedCount: 0,
            feedbackSupporters: 10,
        });

        const monthBoard = buildLeaderboardBoard({
            period: 'month',
            tzOffsetMinutes: 0,
            nowMs,
            members,
            usageEvents: [],
            communityItems: [],
            feedbackItems,
            invocations: new Map(),
            knowledge: { updatedAt: null, accounts: {} },
        });
        const aliceMonth = monthBoard.entries.find((e) => e.accountId === 'acct_alice')!;
        // Adds fb_old: +15 + 2 = +17 -> 52
        expect(aliceMonth.parts.ecosystem.feedback).toBe(52);
        expect(aliceMonth.inputs.ecosystem).toMatchObject({
            feedbackAdoptedCount: 1,
            feedbackResolvedCount: 2,
            feedbackSupporters: 7,
        });
    });

    it('invalidates leaderboard cache immediately when feedback triage, vote, or deletion changes points', async () => {
        resetFeedbackRateLimitsForTests();
        const app = buildApp();
        registerFeedbackRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (token) => TOKENS[token] ?? null,
            loadAccountRole: async (userId) => ACCOUNTS[userId] ?? null,
            listMembers: async () => MEMBERS,
            now: () => nowMs,
        });

        // 1. Create open feedback by Alice -> scores 0
        const created = await app.inject({
            method: 'POST',
            url: '/v1/lmc/feedback',
            headers: { authorization: 'Bearer alice-web', origin: ORIGIN },
            payload: { category: 'ux', title: 'Add new tab action', description: 'Open sessions in new tab' },
        });
        expect(created.statusCode).toBe(201);
        const fbId = created.json().item.id as string;

        let board = (await get(app, '/v1/lmc/leaderboard?period=week', 'alice-web')).json();
        expect(board.entries.find((e: any) => e.accountId === 'acct_alice').parts.ecosystem.feedback).toBe(0);

        // 2. Admin triages to planned -> immediately +8 without waiting for 30s cache expiry
        const triagePlan = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/feedback/${fbId}/triage`,
            headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
            payload: { status: 'planned' },
        });
        expect(triagePlan.statusCode).toBe(200);
        board = (await get(app, '/v1/lmc/leaderboard?period=week', 'alice-web')).json();
        expect(board.entries.find((e: any) => e.accountId === 'acct_alice').parts.ecosystem.feedback).toBe(8);

        // 3. Peer Bob upvotes -> immediately +10 (+8 planned + 2 peer supporter)
        const vote = await app.inject({
            method: 'POST',
            url: `/v1/lmc/feedback/${fbId}/vote`,
            headers: { authorization: 'Bearer bob-web', origin: ORIGIN },
            payload: {},
        });
        expect(vote.statusCode).toBe(200);
        board = (await get(app, '/v1/lmc/leaderboard?period=week', 'alice-web')).json();
        expect(board.entries.find((e: any) => e.accountId === 'acct_alice').parts.ecosystem.feedback).toBe(10);

        // 4. Admin marks resolved -> upgrades to +17 (+15 resolved + 2 peer supporter)
        const triageRes = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/feedback/${fbId}/triage`,
            headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
            payload: { status: 'resolved', fixedInVersion: '2.10.108' },
        });
        expect(triageRes.statusCode).toBe(200);
        board = (await get(app, '/v1/lmc/leaderboard?period=week', 'alice-web')).json();
        expect(board.entries.find((e: any) => e.accountId === 'acct_alice').parts.ecosystem.feedback).toBe(17);

        // 5. Reversing to wont_fix drops back to 0 immediately
        const triageWont = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/feedback/${fbId}/triage`,
            headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
            payload: { status: 'wont_fix' },
        });
        expect(triageWont.statusCode).toBe(200);
        board = (await get(app, '/v1/lmc/leaderboard?period=week', 'alice-web')).json();
        expect(board.entries.find((e: any) => e.accountId === 'acct_alice').parts.ecosystem.feedback).toBe(0);

        // 6. Corrupt feedback JSON on disk fails safe on read-only leaderboard GET
        writeFileSync(join(tempDir, 'lmc-feedback.json'), '{broken', { mode: 0o600 });
        resetLeaderboardCacheForTests();
        const corruptBoardRes = await get(app, '/v1/lmc/leaderboard?period=week', 'alice-web');
        expect(corruptBoardRes.statusCode).toBe(200);
        expect(corruptBoardRes.json().entries.find((e: any) => e.accountId === 'acct_alice').parts.ecosystem.feedback).toBe(0);
    });

    it('excludes full admins from leaderboard rankings and weeklyChampion by default while preserving admin shop points and toggle', async () => {
        const { registerHonorRoutes, resetHonorRateLimitsForTests } = await import('../honors/routes');
        const { resetHonorsStoreCacheForTests } = await import('../honors/store');
        const prevHonorsPath = process.env.LMC_MEMBER_HONORS_PATH;
        process.env.LMC_MEMBER_HONORS_PATH = join(tempDir, 'lmc-honors-admin-excl.json');
        resetHonorsStoreCacheForTests();
        resetHonorRateLimitsForTests();
        try {
            const app = Fastify();
            const closedWeekStart = Date.UTC(2026, 5, 8, 10, 0, 0); // Mon June 8 2026 (closed week before Mon June 15)
            const testNow = Date.UTC(2026, 5, 17, 10, 0, 0); // Wed June 17 2026
            const membersWithRoles = [
                { id: 'acct_admin', displayName: 'Boss Admin', department: { topDeptId: 'eng', topDeptName: 'Engineering' }, role: 'admin' as const },
                { id: 'acct_alice', displayName: 'Alice Lin', department: { topDeptId: 'prod', topDeptName: 'Product' }, role: 'member' as const },
                { id: 'acct_bob', displayName: 'Bob Chen', department: { topDeptId: 'eng', topDeptName: 'Engineering' }, role: 'co_admin' as const },
            ];
            const lb = registerLeaderboardRoutes(app, {
                origin: ORIGIN,
                verifyToken: async (token) => TOKENS[token] ?? null,
                loadAccountRole: async (userId) => ACCOUNTS[userId] ?? null,
                listMembers: async () => membersWithRoles,
                loadUsageEvents: async () => [
                    // Admin has massive usage in closed week & current week — should NOT appear on board or steal weeklyChampion!
                    ...Array.from({ length: 7 }, (_, i) => ({
                        accountId: 'acct_admin',
                        timestampMs: closedWeekStart + i * DAY,
                        requests: 300,
                        tokens: 5_000_000,
                        channel: 'web',
                    })),
                    { accountId: 'acct_admin', timestampMs: testNow - HOUR, requests: 200, tokens: 3_000_000, channel: 'web' },
                    // Alice is #1 among non-admin members
                    ...Array.from({ length: 5 }, (_, i) => ({
                        accountId: 'acct_alice',
                        timestampMs: closedWeekStart + i * DAY,
                        requests: 50,
                        tokens: 500_000,
                        channel: 'web',
                    })),
                    { accountId: 'acct_alice', timestampMs: testNow - HOUR, requests: 20, tokens: 100_000, channel: 'web' },
                ],
                now: () => testNow,
            });
            registerHonorRoutes(app, {
                origin: ORIGIN,
                verifyToken: async (token) => TOKENS[token] ?? null,
                loadAccountRole: async (userId) => ACCOUNTS[userId] ?? null,
                listMembers: async () => membersWithRoles,
                ensureSynced: () => lb.warmHonors(),
                now: () => testNow,
            });
            await app.ready();

            // 1. Default excludeAdminsFromLeaderboard=true hides full admin (keeps member & co_admin)
            const adminBoardRes = await app.inject({
                method: 'GET',
                url: '/v1/lmc/leaderboard?period=week',
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
            });
            expect(adminBoardRes.statusCode).toBe(200);
            const adminBoard = adminBoardRes.json();
            expect(adminBoard.viewerExcludedAsAdmin).toBe(true);
            expect(adminBoard.me).toBeNull();
            expect(adminBoard.entries.map((e: any) => e.accountId)).not.toContain('acct_admin');
            expect(adminBoard.entries.map((e: any) => e.accountId)).toContain('acct_alice');
            expect(adminBoard.entries.map((e: any) => e.accountId)).toContain('acct_bob');
            expect(adminBoard.entries[0].accountId).toBe('acct_alice');
            expect(adminBoard.entries[0].rank).toBe(1);

            // 2. Cheering an excluded admin is rejected (404), while admin can still cheer Alice (200)
            const cheerAdmin = await app.inject({
                method: 'POST',
                url: '/v1/lmc/leaderboard/cheer',
                headers: { authorization: 'Bearer alice-web', origin: ORIGIN },
                payload: { targetAccountId: 'acct_admin', period: 'week' },
            });
            expect(cheerAdmin.statusCode).toBe(404);
            const cheerAlice = await app.inject({
                method: 'POST',
                url: '/v1/lmc/leaderboard/cheer',
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
                payload: { targetAccountId: 'acct_alice', period: 'week' },
            });
            expect(cheerAlice.statusCode).toBe(200);

            // 3. weeklyChampion goes to Alice (#1 non-admin), NOT admin; yet admin still retains spendable shop earnedPoints!
            const aliceHonors = (await app.inject({
                method: 'GET',
                url: '/v1/lmc/honors/me',
                headers: { authorization: 'Bearer alice-web', origin: ORIGIN },
            })).json();
            expect(aliceHonors.achievements.find((a: any) => a.id === 'ach:weeklyChampion').unlocked).toBe(true);

            const adminHonors = (await app.inject({
                method: 'GET',
                url: '/v1/lmc/honors/me',
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
            })).json();
            expect(adminHonors.achievements.find((a: any) => a.id === 'ach:weeklyChampion').unlocked).toBe(false);
            expect(adminHonors.wallet.earnedPoints).toBeGreaterThan(100);

            // 4. Toggling excludeAdminsFromLeaderboard=false includes admin back on the board immediately
            const toggleRes = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/honors/admin/community-config',
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
                payload: { excludeAdminsFromLeaderboard: false },
            });
            expect(toggleRes.statusCode).toBe(200);
            const includedBoard = (await app.inject({
                method: 'GET',
                url: '/v1/lmc/leaderboard?period=week',
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
            })).json();
            expect(includedBoard.viewerExcludedAsAdmin).toBe(false);
            expect(includedBoard.entries[0].accountId).toBe('acct_admin');
            expect(includedBoard.me?.accountId).toBe('acct_admin');

            await app.close();

            // 5. Single-account / admin-only install never renders an empty board even with excludeAdminsFromLeaderboard=true
            resetLeaderboardCacheForTests();
            const soloApp = Fastify();
            registerLeaderboardRoutes(soloApp, {
                origin: ORIGIN,
                verifyToken: async (token) => TOKENS[token] ?? null,
                loadAccountRole: async (userId) => ACCOUNTS[userId] ?? null,
                listMembers: async () => [
                    { id: 'acct_admin', displayName: 'Solo Owner', department: null, role: 'admin' as const },
                ],
                loadUsageEvents: async () => [
                    { accountId: 'acct_admin', timestampMs: testNow - HOUR, requests: 25, tokens: 120_000, channel: 'web' },
                ],
                now: () => testNow,
            });
            await soloApp.ready();
            const soloBoard = (await soloApp.inject({
                method: 'GET',
                url: '/v1/lmc/leaderboard?period=week',
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
            })).json();
            expect(soloBoard.viewerExcludedAsAdmin).toBe(false);
            expect(soloBoard.entries).toHaveLength(1);
            expect(soloBoard.entries[0].accountId).toBe('acct_admin');
            expect(soloBoard.me?.accountId).toBe('acct_admin');
            await soloApp.close();
        } finally {
            if (prevHonorsPath === undefined) delete process.env.LMC_MEMBER_HONORS_PATH;
            else process.env.LMC_MEMBER_HONORS_PATH = prevHonorsPath;
            resetHonorsStoreCacheForTests();
        }
    });

    it('scores quality Plaza posts, featured essence, and peer likes into ecosystemPoints and Points Shop balance with anti-gaming caps', async () => {
        const { registerHonorRoutes, resetHonorRateLimitsForTests } = await import('../honors/routes');
        const { resetHonorsStoreCacheForTests } = await import('../honors/store');
        const prevHonorsPath = process.env.LMC_MEMBER_HONORS_PATH;
        process.env.LMC_MEMBER_HONORS_PATH = join(tempDir, 'lmc-honors-plaza-score.json');
        resetHonorsStoreCacheForTests();
        resetHonorRateLimitsForTests();
        resetFeedbackRateLimitsForTests();
        try {
            const app = Fastify();
            const lb = registerLeaderboardRoutes(app, {
                origin: ORIGIN,
                verifyToken: async (token) => TOKENS[token] ?? null,
                loadAccountRole: async (userId) => ACCOUNTS[userId] ?? null,
                listMembers: async () => MEMBERS,
                loadUsageEvents: async () => [],
                now: () => nowMs,
            });
            registerFeedbackRoutes(app, {
                origin: ORIGIN,
                verifyToken: async (token) => TOKENS[token] ?? null,
                loadAccountRole: async (userId) => ACCOUNTS[userId] ?? null,
                listMembers: async () => MEMBERS,
                now: () => nowMs,
            });
            registerHonorRoutes(app, {
                origin: ORIGIN,
                verifyToken: async (token) => TOKENS[token] ?? null,
                loadAccountRole: async (userId) => ACCOUNTS[userId] ?? null,
                listMembers: async () => MEMBERS,
                ensureSynced: () => lb.warmHonors(),
                now: () => nowMs,
            });
            await app.ready();

            // 1. Short low-effort Plaza post (<30 chars, no attachment, 0 peer likes) scores 0
            const spamPost = await app.inject({
                method: 'POST',
                url: '/v1/lmc/feedback',
                headers: { authorization: 'Bearer alice-web', origin: ORIGIN },
                payload: { board: 'plaza', category: 'lounge', title: '打卡水一贴', description: '太短了' },
            });
            expect(spamPost.statusCode).toBe(201);
            let board = (await get(app, '/v1/lmc/leaderboard?period=week', 'alice-web')).json();
            expect(board.entries.find((e: any) => e.accountId === 'acct_alice').parts.ecosystem.plaza).toBe(0);

            // 2. Quality Plaza post (>=30 chars) immediately invalidates cache & awards +15
            const qualityPost = await app.inject({
                method: 'POST',
                url: '/v1/lmc/feedback',
                headers: { authorization: 'Bearer alice-web', origin: ORIGIN },
                payload: {
                    board: 'plaza',
                    category: 'playbook',
                    title: '如何把常规需求拆给多个并行会话',
                    description: '详细拆解前置约束、文件边界与最终验收清单，帮助团队稳定提效，避免重复返工与上下文污染。',
                },
            });
            expect(qualityPost.statusCode).toBe(201);
            const postId = qualityPost.json().item.id as string;
            board = (await get(app, '/v1/lmc/leaderboard?period=week', 'alice-web')).json();
            expect(board.entries.find((e: any) => e.accountId === 'acct_alice').parts.ecosystem.plaza).toBe(15);

            // 3. Teammate Bob likes -> +6 (total 21); Co-admin curates as featured -> +40 (total 61)
            await app.inject({
                method: 'POST',
                url: `/v1/lmc/feedback/${postId}/vote`,
                headers: { authorization: 'Bearer bob-web', origin: ORIGIN },
                payload: {},
            });
            board = (await get(app, '/v1/lmc/leaderboard?period=week', 'alice-web')).json();
            expect(board.entries.find((e: any) => e.accountId === 'acct_alice').parts.ecosystem.plaza).toBe(21);

            await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/feedback/${postId}/curate`,
                headers: { authorization: 'Bearer coadmin-web', origin: ORIGIN },
                payload: { featured: true },
            });
            board = (await get(app, '/v1/lmc/leaderboard?period=week', 'alice-web')).json();
            const aliceEntry = board.entries.find((e: any) => e.accountId === 'acct_alice');
            expect(aliceEntry.parts.ecosystem.plaza).toBe(61);
            expect(aliceEntry.inputs.ecosystem).toMatchObject({
                plazaPostsCount: 1,
                plazaFeaturedCount: 1,
                plazaLikes: 1,
            });

            // 4. Syncs straight into Alice's spendable Points Shop wallet!
            const honors = (await app.inject({
                method: 'GET',
                url: '/v1/lmc/honors/me',
                headers: { authorization: 'Bearer alice-web', origin: ORIGIN },
            })).json();
            expect(honors.wallet.earnedPoints).toBe(61);
            expect(honors.wallet.availablePoints).toBe(61);

            // 5. Anti-gaming unit check: >12 quality posts capped at 12, >10 featured capped at 10, >15 peer likes per post capped at 15, author self-like excluded
            const manyPeers = Array.from({ length: 20 }, (_, i) => ({
                id: `acct_p${i}`,
                displayName: `Peer ${i}`,
                department: null,
            }));
            const cappedBoard = buildLeaderboardBoard({
                period: 'week',
                tzOffsetMinutes: 0,
                nowMs,
                members: [...MEMBERS, ...manyPeers],
                usageEvents: [],
                communityItems: [],
                feedbackItems: Array.from({ length: 15 }, (_, idx) => ({
                    id: `pz_cap_${idx}`,
                    board: 'plaza' as const,
                    authorAccountId: 'acct_bob',
                    authorName: 'Bob',
                    authorDepartment: null,
                    category: 'share' as const,
                    status: 'open' as const,
                    title: `Cap post ${idx}`,
                    description: 'x'.repeat(40),
                    env: null,
                    attachments: [],
                    voterIds: ['acct_bob', ...manyPeers.map((m) => m.id)],
                    comments: [],
                    fixedInVersion: null,
                    adminNote: null,
                    pinned: false,
                    pinnedAt: null,
                    featured: true,
                    featuredAt: nowMs - HOUR,
                    featuredBy: 'acct_admin',
                    createdAt: nowMs - HOUR,
                    updatedAt: nowMs - HOUR,
                    statusUpdatedAt: null,
                    statusUpdatedBy: null,
                })),
                invocations: new Map(),
                knowledge: { updatedAt: null, accounts: {} },
            });
            const bobCapped = cappedBoard.entries.find((e) => e.accountId === 'acct_bob')!;
            // 12 posts * 15 + 10 featured * 40 + (12 posts * 15 likes) * 6 = 180 + 400 + 1080 = 1660
            expect(bobCapped.parts.ecosystem.plaza).toBe(1660);
            expect(bobCapped.inputs.ecosystem).toMatchObject({
                plazaPostsCount: 12,
                plazaFeaturedCount: 10,
                plazaLikes: 180,
            });
            await app.close();
        } finally {
            if (prevHonorsPath === undefined) delete process.env.LMC_MEMBER_HONORS_PATH;
            else process.env.LMC_MEMBER_HONORS_PATH = prevHonorsPath;
            resetHonorsStoreCacheForTests();
        }
    });

    it('merges fresh external liveTelemetry snapshots and drops stale or future-skewed entries', () => {
        const nowMs = Date.now();
        externalUsageStore.resetCacheForTests();
        externalUsageStore.put('acct_admin', {
            sourceKey: 'owner-live-test',
            replace: true,
            buckets: [],
            liveTelemetry: {
                capturedAt: nowMs - 60_000,
                runningConcurrency: 3,
                activeSessions: 12,
                traffic1hBytes: 42_000_000,
                traffic24hBytes: 310_000_000,
                byAccount: { acct_owner: { running: 3, active: 12 } },
            },
        }, nowMs);
        const fresh = externalUsageStore.getFreshLiveTelemetry(nowMs, 10 * 60_000);
        expect(fresh.runningConcurrency).toBe(3);
        expect(fresh.activeSessions).toBe(12);
        expect(fresh.traffic1hBytes).toBe(42_000_000);
        expect(fresh.traffic24hBytes).toBe(310_000_000);
        expect(fresh.byAccount.acct_owner).toEqual({ running: 3, active: 12 });

        // Stale out-of-order snapshot with older capturedAt must NOT overwrite newer liveTelemetry
        externalUsageStore.put('acct_admin', {
            sourceKey: 'owner-live-test',
            replace: true,
            buckets: [],
            liveTelemetry: {
                capturedAt: nowMs - 180_000,
                runningConcurrency: 0,
                activeSessions: 0,
                traffic1hBytes: 0,
                traffic24hBytes: 0,
                byAccount: {},
            },
        }, nowMs);
        expect(externalUsageStore.getFreshLiveTelemetry(nowMs, 10 * 60_000).runningConcurrency).toBe(3);

        // Over-capacity byAccount (> 256) rejected explicitly instead of silent truncation
        const tooManyAccounts: Record<string, { running: number; active: number }> = {};
        for (let i = 0; i < 257; i += 1) tooManyAccounts[`acct_${i}`] = { running: 1, active: 1 };
        expect(() => externalUsageStore.put('acct_admin', {
            sourceKey: 'owner-live-test',
            replace: true,
            buckets: [],
            liveTelemetry: {
                capturedAt: nowMs - 10_000,
                runningConcurrency: 257,
                activeSessions: 257,
                traffic1hBytes: 0,
                traffic24hBytes: 0,
                byAccount: tooManyAccounts,
            },
        }, nowMs)).toThrow(/256/);

        // Stale after maxAgeMs -> ignored
        const stale = externalUsageStore.getFreshLiveTelemetry(nowMs + 12 * 60_000, 10 * 60_000);
        expect(stale.runningConcurrency).toBe(0);
        expect(stale.traffic1hBytes).toBe(0);
        expect(stale.byAccount).toEqual({});

        // Future timestamp beyond 60s skew -> ignored
        externalUsageStore.put('acct_admin', {
            sourceKey: 'owner-live-test',
            replace: true,
            buckets: [],
            liveTelemetry: {
                capturedAt: nowMs + 180_000,
                runningConcurrency: 9,
                activeSessions: 9,
                traffic1hBytes: 99,
                traffic24hBytes: 99,
            },
        }, nowMs);
        expect(externalUsageStore.getFreshLiveTelemetry(nowMs, 10 * 60_000).runningConcurrency).toBe(0);
        externalUsageStore.deleteSource('owner-live-test', nowMs);
    });

    it('returns personal-only traffic and concurrency when GET /v1/lmc/leaderboard/live-telemetry uses scope=mine', async () => {
        const {
            recordAccountAiTraffic,
            recordSessionActivitySample,
            resetUserTelemetryForTests,
        } = await import('../access/userTelemetry');
        resetUserTelemetryForTests();
        const app = buildApp();
        await app.ready();
        try {
            // Traffic 1s before 1h window (inside 24h) and 1s before 24h window (outside both) must respect exact rolling boundaries
            recordAccountAiTraffic({ accountId: 'acct_admin', provider: 'claude', upBytes: 3_000, downBytes: 3_000, occurredAt: nowMs - 86_400_000 - 1_000 });
            recordAccountAiTraffic({ accountId: 'acct_admin', provider: 'claude', upBytes: 2_000, downBytes: 4_000, occurredAt: nowMs - 3_600_000 - 1_000 });
            recordAccountAiTraffic({ accountId: 'acct_admin', provider: 'claude', upBytes: 1_000, downBytes: 2_000, occurredAt: nowMs - 60_000 });
            recordAccountAiTraffic({ accountId: 'acct_bob', provider: 'claude', upBytes: 50_000, downBytes: 50_000, occurredAt: nowMs - 60_000 });
            recordSessionActivitySample({ sessionId: 's-admin', accountId: 'acct_admin', thinking: true, now: nowMs });
            recordSessionActivitySample({ sessionId: 's-bob', accountId: 'acct_bob', thinking: true, now: nowMs });

            const mineRes = await app.inject({
                method: 'GET',
                url: '/v1/lmc/leaderboard/live-telemetry?scope=mine',
                headers: { authorization: 'Bearer admin-web' },
            });
            expect(mineRes.statusCode).toBe(200);
            expect(mineRes.json()).toMatchObject({
                runningConcurrency: 1,
                activeSessions: 1,
                traffic1hBytes: 3_000,
                traffic24hBytes: 9_000,
                byAccount: { acct_admin: { running: 1, active: 1 } },
            });

            const allRes = await app.inject({
                method: 'GET',
                url: '/v1/lmc/leaderboard/live-telemetry',
                headers: { authorization: 'Bearer admin-web' },
            });
            expect(allRes.statusCode).toBe(200);
            expect(allRes.json().runningConcurrency).toBe(2);
            expect(allRes.json().traffic1hBytes).toBe(103_000);
        } finally {
            resetUserTelemetryForTests();
            await app.close();
        }
    });
});
