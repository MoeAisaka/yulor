import Fastify from 'fastify';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AccountRole } from '../access/policy';
import { buildLeaderboardBoard, type LeaderboardMember } from '../leaderboard/board';
import { registerLeaderboardRoutes, resetCheerRateLimitForTests, resetLeaderboardCacheForTests } from '../leaderboard/routes';
import {
    BUILTIN_SPECIAL_MEDALS,
    ILLUSTRATED_SHOP_BUBBLE_IDS,
    ILLUSTRATED_SHOP_FRAME_IDS,
    POINTS_SHOP_ITEMS,
    STANDARD_SHOP_BUBBLE_COST,
    STANDARD_SHOP_ITEM_COST,
    cleanHonorText,
} from './catalog';
import { registerHonorRoutes, resetHonorRateLimitsForTests } from './routes';
import { evaluateEntryPermanentAchievements, honorStore, resetHonorsStoreCacheForTests } from './store';

const ORIGIN = 'https://yulor.example';
const NOW = Date.UTC(2026, 11, 23, 8, 0, 0);

const MEMBERS: LeaderboardMember[] = [
    { id: 'acct_admin', displayName: 'Alex Admin', department: { topDeptId: 'eng', topDeptName: 'Engineering' }, avatarUrl: null },
    { id: 'acct_alice', displayName: 'Alice Lin', department: { topDeptId: 'prod', topDeptName: 'Product' }, avatarUrl: 'https://yulor.example/a.png' },
    { id: 'acct_bob', displayName: 'Bob Chen', department: { topDeptId: 'eng', topDeptName: 'Engineering' }, avatarUrl: null },
    { id: 'acct_cara', displayName: 'Cara Wu', department: { topDeptId: 'ops', topDeptName: 'Operations' }, avatarUrl: null },
    { id: 'acct_dan', displayName: 'Dan Zhou', department: { topDeptId: 'ops', topDeptName: 'Operations' }, avatarUrl: null },
    { id: 'acct_eva', displayName: 'Eva Sun', department: { topDeptId: 'ops', topDeptName: 'Operations' }, avatarUrl: null },
    { id: 'acct_frank', displayName: 'Frank Li', department: { topDeptId: 'ops', topDeptName: 'Operations' }, avatarUrl: null },
];

const ROLES: Record<string, AccountRole> = {
    acct_admin: 'admin',
    acct_alice: 'member',
    acct_bob: 'co_admin',
    acct_cara: 'member',
    acct_dan: 'member',
    acct_eva: 'member',
    acct_frank: 'member',
};

describe('honors catalog, store, and routes', () => {
    let dir: string;
    const savedEnv: Record<string, string | undefined> = {};

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'yulor-honors-spec-'));
        savedEnv.LMC_MEMBER_HONORS_PATH = process.env.LMC_MEMBER_HONORS_PATH;
        savedEnv.LMC_LEADERBOARD_CHEERS_PATH = process.env.LMC_LEADERBOARD_CHEERS_PATH;
        savedEnv.LMC_HONOR_TZ_OFFSET_MINUTES = process.env.LMC_HONOR_TZ_OFFSET_MINUTES;
        process.env.LMC_MEMBER_HONORS_PATH = join(dir, 'honors.json');
        process.env.LMC_LEADERBOARD_CHEERS_PATH = join(dir, 'cheers.json');
        process.env.LMC_HONOR_TZ_OFFSET_MINUTES = '0';
        resetHonorsStoreCacheForTests();
        resetHonorRateLimitsForTests();
        resetLeaderboardCacheForTests();
        resetCheerRateLimitForTests();
    });

    afterEach(() => {
        for (const [k, v] of Object.entries(savedEnv)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
        resetHonorsStoreCacheForTests();
        rmSync(dir, { recursive: true, force: true });
    });

    function createApp(opts?: {
        withLeaderboardSync?: boolean;
        onWorkshopSubmitted?: (input: any) => void;
        onWorkshopReviewed?: (input: any) => void;
        onWorkshopRoyaltyEarned?: (input: any) => void;
    }) {
        const app = Fastify();
        const verifyToken = async (token: string) => {
            if (token === 'group-session') {
                return { userId: 'acct_alice', kind: 'session', extras: { sessionId: 's2', machineId: 'm1', botMode: 'group' } };
            }
            if (token === 'member-session') {
                return { userId: 'acct_alice', kind: 'session', extras: { sessionId: 's1', machineId: 'm1' } };
            }
            if (token === 'admin-session') {
                return { userId: 'acct_admin', kind: 'session', extras: { sessionId: 's3', machineId: 'm1' } };
            }
            if (ROLES[token]) return { userId: token, kind: 'web' };
            return null;
        };
        const loadAccountRole = async (userId: string) => {
            const role = ROLES[userId];
            return role ? { id: userId, role, enabled: true } : null;
        };
        let ensureSynced: (() => Promise<void>) | undefined;
        if (opts?.withLeaderboardSync) {
            // NOW = Wed Dec 23 2026 08:00 UTC -> previous closed calendar week is Mon Dec 14 00:00 .. Mon Dec 21 00:00 UTC.
            const closedWeekStart = Date.UTC(2026, 11, 14, 10, 0, 0);
            const lb = registerLeaderboardRoutes(app, {
                origin: ORIGIN,
                verifyToken,
                loadAccountRole,
                listMembers: async () => MEMBERS,
                loadUsageEvents: async () => [
                    // Alice was active 15 consecutive days including all 7 days of the CLOSED previous week across 3 channels
                    ...Array.from({ length: 15 }, (_, i) => ({
                        accountId: 'acct_alice',
                        timestampMs: closedWeekStart - (8 - i) * 86_400_000,
                        requests: 80,
                        tokens: 2_000_000,
                        channel: i % 3 === 0 ? 'web' : i % 3 === 1 ? 'dingtalk_dm' : 'mobile',
                    })),
                    // Bob leads ONLY the IN-PROGRESS current week (Dec 23) -> must NOT prematurely earn weeklyChampion!
                    {
                        accountId: 'acct_bob',
                        timestampMs: NOW - 60_000,
                        requests: 180,
                        tokens: 2_000_000,
                        channel: 'web',
                    },
                ],
                now: () => NOW,
            });
            ensureSynced = () => lb.warmHonors();
        }
        registerHonorRoutes(app, {
            origin: ORIGIN,
            verifyToken,
            loadAccountRole,
            listMembers: async () => MEMBERS,
            ensureSynced,
            onWorkshopSubmitted: opts?.onWorkshopSubmitted,
            onWorkshopReviewed: opts?.onWorkshopReviewed,
            onWorkshopRoyaltyEarned: opts?.onWorkshopRoyaltyEarned,
            now: () => NOW,
        });
        return app;
    }

    it('cleans control/bidi chars and truncates safely on UTF-16 boundary', () => {
        expect(cleanHonorText('  内测\u200b纪念\u202e版  ', 32)).toBe('内测 纪念 版');
        // Surrogate pair at boundary must not be split into an orphan high surrogate.
        const out = cleanHonorText('A'.repeat(31) + '🚀B', 32);
        expect(out.length).toBeLessThanOrEqual(32);
        expect(out).toBe('A'.repeat(31));
    });

    it('permanently persists leaderboard achievements, tier high-water marks, and computes Steam rarity', async () => {
        const app = createApp({ withLeaderboardSync: true });
        await app.ready();

        const meRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/honors/me?tzOffsetMinutes=0',
            headers: { authorization: 'Bearer acct_alice' },
        });
        expect(meRes.statusCode).toBe(200);
        const me = meRes.json();
        const unlockedAch = new Set(me.achievements.filter((a: { unlocked: boolean }) => a.unlocked).map((a: { id: string }) => a.id));
        expect(unlockedAch.has('ach:fullAttendance')).toBe(true);
        expect(unlockedAch.has('ach:triChannel')).toBe(true);
        expect(unlockedAch.has('ach:weeklyChampion')).toBe(true);

        // 1 out of 7 members = 14.3% <= 15% => marked as Steam rare achievement!
        const champ = me.achievements.find((a: { id: string }) => a.id === 'ach:weeklyChampion');
        expect(champ.rarityPercent).toBe(14.3);
        expect(champ.isRare).toBe(true);

        // Champion laurel frame unlocked via weeklyChampion achievement!
        const champFrame = me.honorFrames.find((f: { id: string }) => f.id === 'honor:champion_laurel');
        expect(champFrame.unlocked).toBe(true);

        // Bob leads only the IN-PROGRESS current week and tries a spoofed tzOffsetMinutes -> must NOT earn weeklyChampion!
        const bobRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/honors/me?tzOffsetMinutes=-840',
            headers: { authorization: 'Bearer acct_bob' },
        });
        expect(bobRes.statusCode).toBe(200);
        const bobChamp = bobRes.json().achievements.find((a: { id: string }) => a.id === 'ach:weeklyChampion');
        expect(bobChamp.unlocked).toBe(false);

        // Permanent persistence: syncing an empty board later NEVER erases already unlocked achievements!
        const emptyBoard = buildLeaderboardBoard({
            period: 'week',
            tzOffsetMinutes: 0,
            nowMs: NOW + 14 * 86_400_000,
            members: MEMBERS,
            usageEvents: [],
            communityItems: [],
            invocations: new Map(),
            knowledge: { updatedAt: null, accounts: {} },
        });
        expect(honorStore.syncFromLeaderboardBoard(emptyBoard)).toBe(false);
        const afterRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/honors/me?tzOffsetMinutes=0',
            headers: { authorization: 'Bearer acct_alice' },
        });
        const afterUnlocked = afterRes.json().achievements.filter((a: { unlocked: boolean }) => a.unlocked);
        expect(afterUnlocked.length).toBeGreaterThanOrEqual(3);
        await app.close();
    });

    it('enforces lock validation on cosmetics and allows equipping free seasonal + unlocked honor cosmetics', async () => {
        const app = createApp({ withLeaderboardSync: true });
        await app.ready();

        // Trigger sync first
        await app.inject({ method: 'GET', url: '/v1/lmc/honors/me', headers: { authorization: 'Bearer acct_alice' } });

        // Alice tries to equip Alpha Spark frame without Alpha Pioneer medal -> 403
        const lockedFrame = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/honors/me/cosmetics',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { frameId: 'honor:alpha_spark' },
        });
        expect(lockedFrame.statusCode).toBe(403);
        expect(lockedFrame.json().code).toBe('cosmetic_locked');

        // Alice tries to equip locked achievement as featured badge -> 403
        const lockedBadge = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/honors/me/cosmetics',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { featuredBadgeId: 'ach:hundredCrystals' },
        });
        expect(lockedBadge.statusCode).toBe(403);

        // Alice equips free public seasonal frame (visible to all!)
        const seasonalOk = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/honors/me/cosmetics',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { frameId: 'seasonal:midautumn' },
        });
        expect(seasonalOk.statusCode).toBe(200);
        expect(seasonalOk.json().cosmetics.frameId).toBe('seasonal:midautumn');

        // Alice equips her unlocked Champion Laurel frame, featured badge, showcase (up to 3), and title
        const honorOk = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/honors/me/cosmetics',
            headers: { authorization: 'Bearer acct_alice' },
            payload: {
                frameId: 'honor:champion_laurel',
                featuredBadgeId: 'ach:weeklyChampion',
                showcaseBadgeIds: ['ach:weeklyChampion', 'ach:fullAttendance', 'ach:triChannel'],
                titleId: 'title:ach_weeklyChampion',
            },
        });
        expect(honorOk.statusCode).toBe(200);
        expect(honorOk.json().cosmetics).toMatchObject({
            frameId: 'honor:champion_laurel',
            featuredBadgeId: 'ach:weeklyChampion',
            showcaseBadgeIds: ['ach:weeklyChampion', 'ach:fullAttendance', 'ach:triChannel'],
            titleId: 'title:ach_weeklyChampion',
        });

        // Bob reads public directory and sees Alice's equipped frame, featured badge, showcase, and title!
        const dirRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/honors/directory',
            headers: { authorization: 'Bearer acct_bob' },
        });
        expect(dirRes.statusCode).toBe(200);
        const alicePub = dirRes.json().members.acct_alice;
        expect(alicePub.equippedFrameId).toBe('honor:champion_laurel');
        expect(alicePub.featuredBadgeId).toBe('ach:weeklyChampion');
        expect(alicePub.featuredBadge.isRare).toBe(true);
        expect(alicePub.showcaseBadges).toHaveLength(3);
        expect(alicePub.equippedTitle).toEqual({ id: 'title:ach_weeklyChampion', zh: '本周夯爆了', en: 'Peak S-Tier' });
        await app.close();
    });

    it('supports built-in alpha/beta medals, custom anniversary medals, grant/revoke cleanup, and strict admin RBAC', async () => {
        const app = createApp();
        await app.ready();

        // Co-admin and member are forbidden from admin medal routes
        const coAdminDenied = await app.inject({
            method: 'GET',
            url: '/v1/lmc/honors/admin/medals',
            headers: { authorization: 'Bearer acct_bob' },
        });
        expect(coAdminDenied.statusCode).toBe(403);

        // Admin sees built-in Alpha & Beta Pioneer medals out of the box
        const listRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/honors/admin/medals',
            headers: { authorization: 'Bearer acct_admin' },
        });
        expect(listRes.statusCode).toBe(200);
        expect(listRes.json().medals.map((m: { id: string }) => m.id)).toEqual(
            BUILTIN_SPECIAL_MEDALS.map((m) => m.id),
        );

        // Admin grants Alpha Pioneer (encoded :medalId) to Alice & Cara with a note
        const grantRes = await app.inject({
            method: 'POST',
            url: `/v1/lmc/honors/admin/medals/${encodeURIComponent('special:alpha_pioneer')}/grants`,
            headers: { authorization: 'Bearer acct_admin' },
            payload: { accountIds: ['acct_alice', 'acct_cara'], note: '感谢参与早期内测' },
        });
        expect(grantRes.statusCode).toBe(200);

        // Alice can now equip Alpha Spark frame, Alpha Pioneer badge, and Alpha Pioneer title
        const equipRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/honors/me/cosmetics',
            headers: { authorization: 'Bearer acct_alice' },
            payload: {
                frameId: 'honor:alpha_spark',
                featuredBadgeId: 'special:alpha_pioneer',
                showcaseBadgeIds: ['special:alpha_pioneer'],
                titleId: 'title:special:alpha_pioneer',
            },
        });
        expect(equipRes.statusCode).toBe(200);

        // Built-in medal cannot be deleted or edited
        const delBuiltIn = await app.inject({
            method: 'DELETE',
            url: `/v1/lmc/honors/admin/medals/${encodeURIComponent('special:alpha_pioneer')}`,
            headers: { authorization: 'Bearer acct_admin' },
        });
        expect(delBuiltIn.statusCode).toBe(400);
        expect(delBuiltIn.json().code).toBe('builtin_medal_immutable');

        // Revoking Alpha Pioneer from Alice automatically clears her Alpha cosmetics!
        const revokeRes = await app.inject({
            method: 'DELETE',
            url: `/v1/lmc/honors/admin/medals/${encodeURIComponent('special:alpha_pioneer')}/grants/acct_alice`,
            headers: { authorization: 'Bearer acct_admin' },
        });
        expect(revokeRes.statusCode).toBe(200);
        const dirAfterRevoke = await app.inject({
            method: 'GET',
            url: '/v1/lmc/honors/directory',
            headers: { authorization: 'Bearer acct_bob' },
        });
        expect(dirAfterRevoke.json().members.acct_alice).toMatchObject({
            equippedFrameId: 'auto',
            featuredBadgeId: null,
            showcaseBadges: [],
            equippedTitle: null,
        });

        // Admin creates a custom 1st Anniversary medal with Anniversary Crown frame
        const createRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/admin/medals',
            headers: { authorization: 'Bearer acct_admin' },
            payload: {
                slug: 'anniversary_1st',
                category: 'anniversary',
                icon: 'gift',
                style: 'crimson_gold',
                nameZh: '一周年纪念',
                nameEn: '1st Anniversary',
                descriptionZh: '与 Yulor 共度第一个周年',
                descriptionEn: 'Celebrated the first anniversary with Yulor',
                grantsFrameId: 'honor:anniversary_crown',
                titleZh: '一周年同行者',
                titleEn: '1st Anniversary Companion',
            },
        });
        expect(createRes.statusCode).toBe(200);
        expect(createRes.json().medal.id).toBe('special:anniversary_1st');

        // Grant to Bob, Bob equips anniversary frame & title, then admin deletes custom medal -> cleans up cleanly
        await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/admin/medals/special:anniversary_1st/grants',
            headers: { authorization: 'Bearer acct_admin' },
            payload: { accountIds: ['acct_bob'] },
        });
        const bobEquip = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/honors/me/cosmetics',
            headers: { authorization: 'Bearer acct_bob' },
            payload: {
                frameId: 'honor:anniversary_crown',
                featuredBadgeId: 'special:anniversary_1st',
                titleId: 'title:special:anniversary_1st',
            },
        });
        expect(bobEquip.statusCode).toBe(200);

        const delCustom = await app.inject({
            method: 'DELETE',
            url: '/v1/lmc/honors/admin/medals/special:anniversary_1st',
            headers: { authorization: 'Bearer acct_admin' },
        });
        expect(delCustom.statusCode).toBe(200);

        const dirAfterDel = await app.inject({
            method: 'GET',
            url: '/v1/lmc/honors/directory',
            headers: { authorization: 'Bearer acct_alice' },
        });
        expect(dirAfterDel.json().members.acct_bob).toMatchObject({
            equippedFrameId: 'auto',
            featuredBadgeId: null,
            equippedTitle: null,
        });
        await app.close();
    });

    it('blocks group-bot sessions, invalid origins, unknown grant members, and fails closed on corrupt JSON writes', async () => {
        const app = createApp();
        await app.ready();

        const groupRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/honors/directory',
            headers: { authorization: 'Bearer group-session' },
        });
        expect(groupRes.statusCode).toBe(403);

        const sessionWriteRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/honors/me/cosmetics',
            headers: { authorization: 'Bearer member-session' },
            payload: { frameId: 'off' },
        });
        expect(sessionWriteRes.statusCode).toBe(403);

        const badOrigin = await app.inject({
            method: 'GET',
            url: '/v1/lmc/honors/directory',
            headers: { authorization: 'Bearer acct_alice', origin: 'https://evil.example' },
        });
        expect(badOrigin.statusCode).toBe(403);

        const unknownMember = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/admin/medals/special:beta_pioneer/grants',
            headers: { authorization: 'Bearer acct_admin' },
            payload: { accountIds: ['acct_nonexistent'] },
        });
        expect(unknownMember.statusCode).toBe(404);

        // Corrupt JSON on disk: communityConfig fails CLOSED (never re-enables disabled toggles), write fails closed (500).
        writeFileSync(process.env.LMC_MEMBER_HONORS_PATH!, '{not-valid-json', 'utf8');
        resetHonorsStoreCacheForTests();
        const readCorrupt = await app.inject({
            method: 'GET',
            url: '/v1/lmc/honors/directory',
            headers: { authorization: 'Bearer acct_alice' },
        });
        expect(readCorrupt.statusCode).toBe(200);
        expect(readCorrupt.json().communityConfig).toEqual({
            leaderboardEnabled: false,
            excludeAdminsFromLeaderboard: true,
            honorsEnabled: false,
            pointsShopEnabled: false,
            holidayFramesEnabled: false,
            feedbackBoardEnabled: false,
            communityPlazaEnabled: false,
            marketplaceCommentsEnabled: false,
            memberWeeklyQuotaEnabled: false,
        });
        const writeCorrupt = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/honors/me/cosmetics',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { frameId: 'off' },
        });
        expect(writeCorrupt.statusCode).toBe(403);
        expect(writeCorrupt.json().code).toBe('feature_disabled');

        // Rollback preservation: unknown future ach:* and shop_item:* IDs survive subsequent writes intact.
        writeFileSync(process.env.LMC_MEMBER_HONORS_PATH!, JSON.stringify({
            version: 1,
            updatedAt: NOW,
            communityConfig: {
                leaderboardEnabled: true,
                honorsEnabled: true,
                pointsShopEnabled: true,
                holidayFramesEnabled: true,
                feedbackBoardEnabled: true,
            },
            customMedals: {},
            members: {
                acct_alice: {
                    achievements: { 'ach:future_2027': { unlockedAt: NOW } },
                    specialGrants: {},
                    highestTierLevel: 1,
                    earnedPoints: 500,
                    spentPoints: 120,
                    redeemedItems: { 'shop_item:future_cape': { redeemedAt: NOW, cost: 120 } },
                    cosmetics: { frameId: 'auto', featuredBadgeId: null, showcaseBadgeIds: [], titleId: null, bannerId: null },
                },
            },
            auditLog: [],
        }), 'utf8');
        resetHonorsStoreCacheForTests();
        const saveRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/honors/me/cosmetics',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { frameId: 'off' },
        });
        expect(saveRes.statusCode).toBe(200);
        const persisted = JSON.parse(readFileSync(process.env.LMC_MEMBER_HONORS_PATH!, 'utf8'));
        expect(persisted.members.acct_alice.achievements['ach:future_2027']).toEqual({ unlockedAt: NOW });
        expect(persisted.members.acct_alice.redeemedItems['shop_item:future_cape']).toEqual({ redeemedAt: NOW, cost: 120 });
        await app.close();
    });

    it('redeems Points Shop items without ever reducing historical leaderboard points and enforces community feature toggles', async () => {
        const app = createApp({ withLeaderboardSync: true });
        await app.ready();

        // Check Alice's all-time leaderboard score BEFORE redemption
        const lbBefore = await app.inject({
            method: 'GET',
            url: '/v1/lmc/leaderboard?period=all&tzOffsetMinutes=0',
            headers: { authorization: 'Bearer acct_alice' },
        });
        expect(lbBefore.statusCode).toBe(200);
        const aliceAllBefore = lbBefore.json().entries.find((e: { accountId: string }) => e.accountId === 'acct_alice');
        expect(aliceAllBefore.totalPoints).toBeGreaterThanOrEqual(150);

        const meBefore = await app.inject({
            method: 'GET',
            url: '/v1/lmc/honors/me?tzOffsetMinutes=0',
            headers: { authorization: 'Bearer acct_alice' },
        });
        expect(meBefore.json().wallet.earnedPoints).toBe(aliceAllBefore.totalPoints);
        expect(meBefore.json().wallet.spentPoints).toBe(0);
        expect(meBefore.json().wallet.availablePoints).toBe(aliceAllBefore.totalPoints);

        // Redeem a 300-pt playful title with autoEquip (unified standard shop pricing)
        const redeemRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/redeem',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { itemId: 'shop_item:title_coffee_coder', autoEquip: true },
        });
        expect(redeemRes.statusCode).toBe(200);
        expect(redeemRes.json().wallet).toEqual({
            earnedPoints: aliceAllBefore.totalPoints,
            royaltyPoints: 0,
            spentPoints: STANDARD_SHOP_ITEM_COST,
            availablePoints: aliceAllBefore.totalPoints - STANDARD_SHOP_ITEM_COST,
        });
        expect(redeemRes.json().cosmetics.titleId).toBe('title:shop_coffee_coder');

        // Duplicate redeem -> 409 already_owned
        const dupRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/redeem',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { itemId: 'shop_item:title_coffee_coder' },
        });
        expect(dupRes.statusCode).toBe(409);

        // Expensive item beyond balance -> 400 insufficient_points
        const poorRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/redeem',
            headers: { authorization: 'Bearer acct_bob' },
            payload: { itemId: 'shop_item:frame_galaxy_halo' },
        });
        expect(poorRes.statusCode).toBe(400);
        expect(poorRes.json().code).toBe('insufficient_points');

        // Historical leaderboard all-time points MUST remain identical after spending!
        const lbAfter = await app.inject({
            method: 'GET',
            url: '/v1/lmc/leaderboard?period=all&tzOffsetMinutes=0',
            headers: { authorization: 'Bearer acct_alice' },
        });
        const aliceAllAfter = lbAfter.json().entries.find((e: { accountId: string }) => e.accountId === 'acct_alice');
        expect(aliceAllAfter.totalPoints).toBe(aliceAllBefore.totalPoints);

        // Non-admin cannot toggle community features
        const memberCfg = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/honors/admin/community-config',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { pointsShopEnabled: false },
        });
        expect(memberCfg.statusCode).toBe(403);

        // Admin disables pointsShop & leaderboard -> enforced immediately
        const disableRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/honors/admin/community-config',
            headers: { authorization: 'Bearer acct_admin' },
            payload: { pointsShopEnabled: false, leaderboardEnabled: false },
        });
        expect(disableRes.statusCode).toBe(200);
        expect(disableRes.json().communityConfig.pointsShopEnabled).toBe(false);
        expect(disableRes.json().communityConfig.leaderboardEnabled).toBe(false);

        const blockedShop = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/redeem',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { itemId: 'shop_item:title_night_owl' },
        });
        expect(blockedShop.statusCode).toBe(403);
        expect(blockedShop.json().code).toBe('feature_disabled');

        const blockedLb = await app.inject({
            method: 'GET',
            url: '/v1/lmc/leaderboard?period=week&tzOffsetMinutes=0',
            headers: { authorization: 'Bearer acct_alice' },
        });
        expect(blockedLb.statusCode).toBe(403);
        expect(blockedLb.json().code).toBe('feature_disabled');

        await app.close();
    });

    it('supports admin custom shop item uploads (PNG/WebP/GIF), asset security, hiding built-ins, and deletion refunds', async () => {
        const VALID_PNG = Buffer.from([
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
            0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        ]);
        const VALID_GIF = Buffer.concat([Buffer.from('GIF89a', 'ascii'), Buffer.from([0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00])]);
        const app = createApp({ withLeaderboardSync: true });
        await app.ready();

        // Warm Alice's leaderboard earnedPoints
        await app.inject({
            method: 'GET',
            url: '/v1/lmc/honors/me?tzOffsetMinutes=0',
            headers: { authorization: 'Bearer acct_alice' },
        });

        // Non-admin cannot access admin shop endpoints
        const memberAdminShop = await app.inject({
            method: 'GET',
            url: '/v1/lmc/honors/admin/shop',
            headers: { authorization: 'Bearer acct_alice' },
        });
        expect(memberAdminShop.statusCode).toBe(403);

        // Spoofed SVG disguised as PNG is rejected by magic bytes
        const spoofRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/admin/shop/items',
            headers: { authorization: 'Bearer acct_admin' },
            payload: {
                slug: 'bad_svg',
                kind: 'frame',
                cost: 100,
                nameZh: '恶意图',
                image: { mimeType: 'image/png', base64: Buffer.from('<svg onload=alert(1)>').toString('base64') },
            },
        });
        expect(spoofRes.statusCode).toBe(400);
        expect(spoofRes.json().code).toBe('invalid_asset');

        // Create custom transparent PNG avatar frame with custom alignment & badge
        const createFrame = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/admin/shop/items',
            headers: { authorization: 'Bearer acct_admin' },
            payload: {
                slug: 'mascot_cat',
                kind: 'frame',
                cost: 90,
                nameZh: '联名萌猫框',
                nameEn: 'Collab Cat Frame',
                descriptionZh: '团队人气限定装扮',
                badgeTextZh: '联名限定',
                rarityTag: 'collab',
                frameScale: 1.42,
                frameOffsetY: -0.06,
                image: { mimeType: 'image/png', base64: `data:image/png;base64,${VALID_PNG.toString('base64')}` },
            },
        });
        expect(createFrame.statusCode).toBe(200);
        const createdItem = createFrame.json().item;
        expect(createdItem.id).toBe('shop_item:custom_mascot_cat');
        expect(createdItem.cosmeticId).toBe('shop:custom_frame_mascot_cat');
        expect(createdItem.frameScale).toBe(1.42);
        expect(createdItem.frameOffsetY).toBe(-0.06);
        expect(createdItem.assetUrl).toMatch(/^\/v1\/lmc\/honors\/assets\/[a-f0-9]{32}\.png$/);

        // Serve uploaded asset: unauth -> 401, group-bot -> 403, valid member -> 200 with sandbox headers
        const unauthAsset = await app.inject({ method: 'GET', url: createdItem.assetUrl });
        expect(unauthAsset.statusCode).toBe(401);
        const groupAsset = await app.inject({
            method: 'GET',
            url: createdItem.assetUrl,
            headers: { authorization: 'Bearer group-session' },
        });
        expect(groupAsset.statusCode).toBe(403);
        const okAsset = await app.inject({
            method: 'GET',
            url: createdItem.assetUrl,
            headers: { authorization: 'Bearer acct_alice' },
        });
        expect(okAsset.statusCode).toBe(200);
        expect(okAsset.headers['content-type']).toBe('image/png');
        expect(okAsset.headers['x-content-type-options']).toBe('nosniff');
        expect(okAsset.headers['content-security-policy']).toContain('sandbox');
        expect(okAsset.rawPayload.equals(VALID_PNG)).toBe(true);

        // Alice redeems and auto-equips the custom frame
        const redeemCustom = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/redeem',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { itemId: createdItem.id, autoEquip: true },
        });
        expect(redeemCustom.statusCode).toBe(200);
        expect(redeemCustom.json().cosmetics.frameId).toBe('shop:custom_frame_mascot_cat');
        expect(redeemCustom.json().wallet.spentPoints).toBe(90);

        // Directory exposes Alice's custom equipped frame and item metadata
        const dirCustom = await app.inject({
            method: 'GET',
            url: '/v1/lmc/honors/directory',
            headers: { authorization: 'Bearer acct_bob' },
        });
        expect(dirCustom.json().members.acct_alice.equippedFrameId).toBe('shop:custom_frame_mascot_cat');
        expect(dirCustom.json().shopItems.some((s: { id: string }) => s.id === createdItem.id)).toBe(true);

        // Replace frame artwork with animated GIF -> old PNG unlinked (404), new GIF serves 200
        const patchFrame = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/honors/admin/shop/items/${encodeURIComponent(createdItem.id)}`,
            headers: { authorization: 'Bearer acct_admin' },
            payload: {
                cost: 120,
                image: { mimeType: 'image/gif', base64: VALID_GIF.toString('base64') },
            },
        });
        expect(patchFrame.statusCode).toBe(200);
        const newAssetUrl = patchFrame.json().item.assetUrl as string;
        expect(newAssetUrl).toMatch(/\.gif$/);
        const oldAssetGone = await app.inject({
            method: 'GET',
            url: createdItem.assetUrl,
            headers: { authorization: 'Bearer acct_alice' },
        });
        expect(oldAssetGone.statusCode).toBe(404);

        // Admin hides built-in shop item: Alice buys title first, admin hides it, Bob cannot buy it, Alice keeps it
        const aliceBuyBuiltin = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/redeem',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { itemId: 'shop_item:title_coffee_coder', autoEquip: true },
        });
        expect(aliceBuyBuiltin.statusCode).toBe(200);

        const hideBuiltin = await app.inject({
            method: 'PUT',
            url: `/v1/lmc/honors/admin/shop/builtin/${encodeURIComponent('shop_item:title_coffee_coder')}`,
            headers: { authorization: 'Bearer acct_admin' },
            payload: { hidden: true },
        });
        expect(hideBuiltin.statusCode).toBe(200);

        const bobBuyHidden = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/redeem',
            headers: { authorization: 'Bearer acct_bob' },
            payload: { itemId: 'shop_item:title_coffee_coder' },
        });
        expect(bobBuyHidden.statusCode).toBe(400);
        expect(bobBuyHidden.json().code).toBe('shop_item_hidden');

        const aliceMe = await app.inject({
            method: 'GET',
            url: '/v1/lmc/honors/me?tzOffsetMinutes=0',
            headers: { authorization: 'Bearer acct_alice' },
        });
        expect(aliceMe.json().shopItems.some((s: { id: string; owned: boolean }) => s.id === 'shop_item:title_coffee_coder' && s.owned)).toBe(true);

        // Delete custom item -> refunds Alice's 90 spentPoints, resets her frameId to 'auto', removes GIF asset
        const delRes = await app.inject({
            method: 'DELETE',
            url: `/v1/lmc/honors/admin/shop/items/${encodeURIComponent(createdItem.id)}`,
            headers: { authorization: 'Bearer acct_admin' },
        });
        expect(delRes.statusCode).toBe(200);
        expect(delRes.json().refundedOwners).toBe(1);

        const aliceAfterDel = await app.inject({
            method: 'GET',
            url: '/v1/lmc/honors/me?tzOffsetMinutes=0',
            headers: { authorization: 'Bearer acct_alice' },
        });
        expect(aliceAfterDel.json().cosmetics.frameId).toBe('auto');
        expect(aliceAfterDel.json().wallet.spentPoints).toBe(STANDARD_SHOP_ITEM_COST); // only coffee_coder remains!
        const gifGone = await app.inject({
            method: 'GET',
            url: newAssetUrl,
            headers: { authorization: 'Bearer acct_alice' },
        });
        expect(gifGone.statusCode).toBe(404);

        await app.close();
    });

    it('supports 1000-pt single-slot custom title and custom card background with replacement, public rendering, and admin moderation', async () => {
        const VALID_PNG = Buffer.from([
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
            0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        ]);
        const VALID_GIF = Buffer.concat([Buffer.from('GIF89a', 'ascii'), Buffer.from([0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00])]);
        const app = createApp();
        await app.ready();

        // Seed Alice with 4,500 lifetime earnedPoints and Bob with 500 earnedPoints
        writeFileSync(process.env.LMC_MEMBER_HONORS_PATH!, JSON.stringify({
            version: 1,
            updatedAt: NOW,
            communityConfig: {
                leaderboardEnabled: true,
                honorsEnabled: true,
                pointsShopEnabled: true,
                holidayFramesEnabled: true,
                feedbackBoardEnabled: true,
                marketplaceCommentsEnabled: true,
            },
            customMedals: {},
            customShopItems: {},
            hiddenBuiltinShopItemIds: [],
            members: {
                acct_alice: {
                    achievements: {},
                    specialGrants: {},
                    highestTierLevel: 4,
                    earnedPoints: 4500,
                    spentPoints: 0,
                    redeemedItems: {},
                    cosmetics: { frameId: 'auto', featuredBadgeId: null, showcaseBadgeIds: [], titleId: null, bannerId: null },
                },
                acct_bob: {
                    achievements: {},
                    specialGrants: {},
                    highestTierLevel: 2,
                    earnedPoints: 500,
                    spentPoints: 0,
                    redeemedItems: {},
                    cosmetics: { frameId: 'auto', featuredBadgeId: null, showcaseBadgeIds: [], titleId: null, bannerId: null },
                },
            },
            auditLog: [],
        }), 'utf8');
        resetHonorsStoreCacheForTests();

        // Insufficient points for Bob (500 < 1000) -> 400
        const bobPoorTitle = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/custom-title',
            headers: { authorization: 'Bearer acct_bob' },
            payload: { text: '摸鱼界天花板' },
        });
        expect(bobPoorTitle.statusCode).toBe(400);
        expect(bobPoorTitle.json().code).toBe('insufficient_points');

        // Control/bidi stripping leaves <2 chars -> 400
        const badTitle = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/custom-title',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { text: 'A\u200b\u202e' },
        });
        expect(badTitle.statusCode).toBe(400);
        expect(badTitle.json().code).toBe('invalid_custom_title');

        // Over 6 characters -> rejected 400 without charging points
        const longTitle = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/custom-title',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { text: '七个字以上的称号' },
        });
        expect(longTitle.statusCode).toBe(400);

        // Alice redeems her first custom title (1,000 pts)
        const title1 = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/custom-title',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { text: '全栈搬砖战神', autoEquip: true },
        });
        expect(title1.statusCode).toBe(200);
        expect(title1.json().replaced).toBe(false);
        expect(title1.json().cost).toBe(1000);
        expect(title1.json().wallet).toEqual({ earnedPoints: 4500, royaltyPoints: 0, spentPoints: 1000, availablePoints: 3500 });
        expect(title1.json().cosmetics.title).toEqual({ id: 'title:member_custom', zh: '全栈搬砖战神', en: '全栈搬砖战神' });

        // Accidental identical resubmit -> 409 without charging points
        const dupTitle = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/custom-title',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { text: '全栈搬砖战神' },
        });
        expect(dupTitle.statusCode).toBe(409);
        expect(dupTitle.json().code).toBe('same_custom_title');

        // Modifying custom title replaces the single slot and spends another 1,000 pts (earnedPoints untouched!)
        const title2 = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/custom-title',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { text: '需求终结者', autoEquip: true },
        });
        expect(title2.statusCode).toBe(200);
        expect(title2.json().replaced).toBe(true);
        expect(title2.json().wallet).toEqual({ earnedPoints: 4500, royaltyPoints: 0, spentPoints: 2000, availablePoints: 2500 });
        expect(title2.json().cosmetics.title).toEqual({ id: 'title:member_custom', zh: '需求终结者', en: '需求终结者' });

        // Spoofed SVG disguised as PNG for custom banner -> rejected 400 without deducting points
        const spoofBanner = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/custom-banner',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { image: { mimeType: 'image/png', base64: Buffer.from('<svg onload=alert(1)>').toString('base64') } },
        });
        expect(spoofBanner.statusCode).toBe(400);
        expect(spoofBanner.json().code).toBe('invalid_asset');

        // Alice uploads her first custom card background (1,000 pts)
        const banner1 = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/custom-banner',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { image: { mimeType: 'image/png', base64: VALID_PNG.toString('base64') }, autoEquip: true },
        });
        expect(banner1.statusCode).toBe(200);
        expect(banner1.json().replaced).toBe(false);
        expect(banner1.json().wallet).toEqual({ earnedPoints: 4500, royaltyPoints: 0, spentPoints: 3000, availablePoints: 1500 });
        expect(banner1.json().cosmetics.bannerId).toBe('banner:member_custom');
        const banner1Url = banner1.json().customBanner.assetUrl as string;
        expect(banner1Url).toMatch(/^\/v1\/lmc\/honors\/assets\/[a-f0-9]{32}\.png$/);
        expect(banner1.json().cosmetics.bannerAssetUrl).toBe(banner1Url);

        // Bob reads public directory and sees Alice's replaced custom title + custom banner URL, and can load the image
        const dir1 = await app.inject({
            method: 'GET',
            url: '/v1/lmc/honors/directory',
            headers: { authorization: 'Bearer acct_bob' },
        });
        expect(dir1.statusCode).toBe(200);
        expect(dir1.json().members.acct_alice.equippedTitle).toEqual({ id: 'title:member_custom', zh: '需求终结者', en: '需求终结者' });
        expect(dir1.json().members.acct_alice.equippedBannerId).toBe('banner:member_custom');
        expect(dir1.json().members.acct_alice.equippedBannerAssetUrl).toBe(banner1Url);
        const asset1Ok = await app.inject({
            method: 'GET',
            url: banner1Url,
            headers: { authorization: 'Bearer acct_bob' },
        });
        expect(asset1Ok.statusCode).toBe(200);
        expect(asset1Ok.headers['content-type']).toBe('image/png');

        // Replacing custom banner (1,000 pts) unlinks old PNG and serves new GIF
        const banner2 = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/custom-banner',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { image: { mimeType: 'image/gif', base64: VALID_GIF.toString('base64') }, autoEquip: true },
        });
        expect(banner2.statusCode).toBe(200);
        expect(banner2.json().replaced).toBe(true);
        expect(banner2.json().wallet).toEqual({ earnedPoints: 4500, royaltyPoints: 0, spentPoints: 4000, availablePoints: 500 });
        const banner2Url = banner2.json().customBanner.assetUrl as string;
        expect(banner2Url).toMatch(/\.gif$/);
        const oldGone = await app.inject({ method: 'GET', url: banner1Url, headers: { authorization: 'Bearer acct_bob' } });
        expect(oldGone.statusCode).toBe(404);
        const newOk = await app.inject({ method: 'GET', url: banner2Url, headers: { authorization: 'Bearer acct_bob' } });
        expect(newOk.statusCode).toBe(200);

        // Switching cosmetics freely (unequip and re-equip personal custom title & banner) costs 0 points
        const unequip = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/honors/me/cosmetics',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { titleId: null, bannerId: null },
        });
        expect(unequip.statusCode).toBe(200);
        const reequip = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/honors/me/cosmetics',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { titleId: 'title:member_custom', bannerId: 'banner:member_custom' },
        });
        expect(reequip.statusCode).toBe(200);
        expect(reequip.json().cosmetics.bannerAssetUrl).toBe(banner2Url);

        // /me exposes customSlots, custom title in titles list, and custom banner in banners list
        const meRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/honors/me',
            headers: { authorization: 'Bearer acct_alice' },
        });
        expect(meRes.statusCode).toBe(200);
        expect(meRes.json().customSlots).toMatchObject({
            titleCost: 1000,
            bannerCost: 1000,
            titleMinLen: 2,
            titleMaxLen: 6,
            customTitle: { text: '需求终结者' },
            customBanner: { assetUrl: banner2Url },
        });
        expect(meRes.json().titles[0]).toMatchObject({ id: 'title:member_custom', zh: '需求终结者', source: 'custom', unlocked: true });
        expect(meRes.json().banners[0]).toMatchObject({ id: 'banner:member_custom', assetUrl: banner2Url, unlocked: true });

        // Non-admin cannot clear another member's custom cosmetics
        const nonAdminClear = await app.inject({
            method: 'DELETE',
            url: '/v1/lmc/honors/admin/members/acct_alice/custom-cosmetics',
            headers: { authorization: 'Bearer acct_bob' },
        });
        expect(nonAdminClear.statusCode).toBe(403);

        // Admin moderation clear removes custom title + custom banner, unlinks GIF, resets equipped cosmetics
        const adminClear = await app.inject({
            method: 'DELETE',
            url: '/v1/lmc/honors/admin/members/acct_alice/custom-cosmetics',
            headers: { authorization: 'Bearer acct_admin' },
        });
        expect(adminClear.statusCode).toBe(200);
        expect(adminClear.json()).toMatchObject({ success: true, clearedTitle: true, clearedBanner: true });
        const gifCleared = await app.inject({ method: 'GET', url: banner2Url, headers: { authorization: 'Bearer acct_bob' } });
        expect(gifCleared.statusCode).toBe(404);
        const dirCleared = await app.inject({ method: 'GET', url: '/v1/lmc/honors/directory', headers: { authorization: 'Bearer acct_bob' } });
        expect(dirCleared.json().members.acct_alice.equippedTitle).toBeNull();
        expect(dirCleared.json().members.acct_alice.equippedBannerId).toBeNull();
        expect(dirCleared.json().members.acct_alice.equippedBannerAssetUrl).toBeNull();

        await app.close();
    });

    it('supports built-in shop bubbles, admin dual-asset custom bubbles, 1000-pt personal custom bubbles, shared directory sync, and moderation/refunds', async () => {
        const VALID_PNG = Buffer.from([
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
            0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        ]);
        const VALID_GIF = Buffer.concat([Buffer.from('GIF89a', 'ascii'), Buffer.from([0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00])]);
        const VALID_WEBP = Buffer.concat([Buffer.from('RIFF', 'ascii'), Buffer.from([0x10, 0, 0, 0]), Buffer.from('WEBP', 'ascii'), Buffer.from('VP8 ', 'ascii')]);
        const app = createApp();
        await app.ready();

        writeFileSync(process.env.LMC_MEMBER_HONORS_PATH!, JSON.stringify({
            version: 1,
            updatedAt: NOW,
            communityConfig: {
                leaderboardEnabled: true,
                excludeAdminsFromLeaderboard: true,
                honorsEnabled: true,
                pointsShopEnabled: true,
                holidayFramesEnabled: true,
                feedbackBoardEnabled: true,
                communityPlazaEnabled: true,
                marketplaceCommentsEnabled: true,
            },
            customMedals: {},
            customShopItems: {},
            hiddenBuiltinShopItemIds: [],
            members: {
                acct_alice: {
                    achievements: {},
                    specialGrants: {},
                    highestTierLevel: 4,
                    earnedPoints: 4000,
                    spentPoints: 0,
                    redeemedItems: {},
                    cosmetics: { frameId: 'auto', featuredBadgeId: null, showcaseBadgeIds: [], titleId: null, bannerId: null, bubbleId: null },
                },
                acct_bob: {
                    achievements: {},
                    specialGrants: {},
                    highestTierLevel: 2,
                    earnedPoints: 500,
                    spentPoints: 0,
                    redeemedItems: {},
                    cosmetics: { frameId: 'auto', featuredBadgeId: null, showcaseBadgeIds: [], titleId: null, bannerId: null, bubbleId: null },
                },
            },
            auditLog: [],
        }), 'utf8');
        resetHonorsStoreCacheForTests();

        // Equipping locked built-in bubble -> 403
        const lockedEquip = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/honors/me/cosmetics',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { bubbleId: 'bubble:shop_aurora_glass' },
        });
        expect(lockedEquip.statusCode).toBe(403);

        // Redeem built-in bubble (500 pts unified pricing, autoEquip) -> wallet deducts spentPoints only, directory exposes equippedBubbleId
        const redeemBuiltin = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/redeem',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { itemId: 'shop_item:bubble_aurora_glass', autoEquip: true },
        });
        expect(redeemBuiltin.statusCode).toBe(200);
        expect(redeemBuiltin.json().wallet).toEqual({ earnedPoints: 4000, royaltyPoints: 0, spentPoints: STANDARD_SHOP_BUBBLE_COST, availablePoints: 4000 - STANDARD_SHOP_BUBBLE_COST });
        expect(redeemBuiltin.json().cosmetics.bubbleId).toBe('bubble:shop_aurora_glass');
        expect(redeemBuiltin.json().cosmetics.bubbleAssetUrl).toBeNull();

        // Grant + revoke a special medal must NOT clear Alice's equipped bubble
        await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/admin/medals/special%3Aalpha_pioneer/grants',
            headers: { authorization: 'Bearer acct_admin' },
            payload: { accountIds: ['acct_alice'] },
        });
        await app.inject({
            method: 'DELETE',
            url: '/v1/lmc/honors/admin/medals/special%3Aalpha_pioneer/grants/acct_alice',
            headers: { authorization: 'Bearer acct_admin' },
        });
        const dirAfterRevoke = await app.inject({
            method: 'GET',
            url: '/v1/lmc/honors/directory',
            headers: { authorization: 'Bearer acct_bob' },
        });
        expect(dirAfterRevoke.json().members.acct_alice.equippedBubbleId).toBe('bubble:shop_aurora_glass');

        // Admin creating custom bubble with neither background nor sticker -> 400
        const badAdminBubble = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/admin/shop/items',
            headers: { authorization: 'Bearer acct_admin' },
            payload: { slug: 'empty_bubble', kind: 'bubble', cost: 300, nameZh: '空气泡' },
        });
        expect(badAdminBubble.statusCode).toBe(400);
        expect(badAdminBubble.json().code).toBe('asset_required');

        // Admin creates dual-asset custom shop bubble (PNG background + GIF corner sticker)
        const adminCreate = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/admin/shop/items',
            headers: { authorization: 'Bearer acct_admin' },
            payload: {
                slug: 'star_bubble',
                kind: 'bubble',
                cost: 300,
                nameZh: '星辰气泡',
                nameEn: 'Starlight Bubble',
                bubbleTint: 'purple',
                bubbleScrim: 0.78,
                image: { mimeType: 'image/png', base64: VALID_PNG.toString('base64') },
                stickerImage: { mimeType: 'image/gif', base64: VALID_GIF.toString('base64') },
            },
        });
        expect(adminCreate.statusCode).toBe(200);
        const customBubbleItem = adminCreate.json().item;
        expect(customBubbleItem.id).toBe('shop_item:custom_star_bubble');
        expect(customBubbleItem.cosmeticId).toBe('bubble:custom_star_bubble');
        expect(customBubbleItem.assetUrl).toMatch(/^\/v1\/lmc\/honors\/assets\/[a-f0-9]{32}\.png$/);
        expect(customBubbleItem.stickerAssetUrl).toMatch(/^\/v1\/lmc\/honors\/assets\/[a-f0-9]{32}\.gif$/);
        expect(customBubbleItem.bubbleTint).toBe('purple');
        expect(customBubbleItem.bubbleScrim).toBe(0.78);

        // Alice redeems admin custom bubble -> directory shows background + sticker URLs + tint/scrim for Bob
        const redeemCustomShop = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/redeem',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { itemId: customBubbleItem.id, autoEquip: true },
        });
        expect(redeemCustomShop.statusCode).toBe(200);
        expect(redeemCustomShop.json().wallet.spentPoints).toBe(STANDARD_SHOP_BUBBLE_COST + 300);
        const dirShopBubble = await app.inject({
            method: 'GET',
            url: '/v1/lmc/honors/directory',
            headers: { authorization: 'Bearer acct_bob' },
        });
        expect(dirShopBubble.json().members.acct_alice).toMatchObject({
            equippedBubbleId: 'bubble:custom_star_bubble',
            equippedBubbleAssetUrl: customBubbleItem.assetUrl,
            equippedBubbleStickerUrl: customBubbleItem.stickerAssetUrl,
            equippedBubbleTint: 'purple',
            equippedBubbleScrim: 0.78,
        });

        // Both background and sticker assets are served to Bob and blocked for group-bot sessions
        const bgRes = await app.inject({ method: 'GET', url: customBubbleItem.assetUrl, headers: { authorization: 'Bearer acct_bob' } });
        expect(bgRes.statusCode).toBe(200);
        expect(bgRes.headers['x-content-type-options']).toBe('nosniff');
        const stRes = await app.inject({ method: 'GET', url: customBubbleItem.stickerAssetUrl, headers: { authorization: 'Bearer acct_bob' } });
        expect(stRes.statusCode).toBe(200);
        expect(stRes.headers['content-type']).toBe('image/gif');

        // Admin cannot clear both assets of a custom bubble (400)
        const clearBoth = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/honors/admin/shop/items/${encodeURIComponent(customBubbleItem.id)}`,
            headers: { authorization: 'Bearer acct_admin' },
            payload: { clearImage: true, clearSticker: true },
        });
        expect(clearBoth.statusCode).toBe(400);

        // Admin deletes custom bubble -> refunds Alice's 300 pts, resets bubbleId to null, unlinks BOTH PNG & GIF
        const delCustom = await app.inject({
            method: 'DELETE',
            url: `/v1/lmc/honors/admin/shop/items/${encodeURIComponent(customBubbleItem.id)}`,
            headers: { authorization: 'Bearer acct_admin' },
        });
        expect(delCustom.statusCode).toBe(200);
        expect(delCustom.json().refundedOwners).toBe(1);
        expect((await app.inject({ method: 'GET', url: customBubbleItem.assetUrl, headers: { authorization: 'Bearer acct_bob' } })).statusCode).toBe(404);
        expect((await app.inject({ method: 'GET', url: customBubbleItem.stickerAssetUrl, headers: { authorization: 'Bearer acct_bob' } })).statusCode).toBe(404);
        const meAfterDel = await app.inject({ method: 'GET', url: '/v1/lmc/honors/me', headers: { authorization: 'Bearer acct_alice' } });
        expect(meAfterDel.json().wallet.spentPoints).toBe(STANDARD_SHOP_BUBBLE_COST);
        expect(meAfterDel.json().cosmetics.bubbleId).toBeNull();

        // Bob (500 pts) cannot afford 1,000-pt personal custom bubble
        const bobPoorBubble = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/custom-bubble',
            headers: { authorization: 'Bearer acct_bob' },
            payload: { image: { mimeType: 'image/png', base64: VALID_PNG.toString('base64') } },
        });
        expect(bobPoorBubble.statusCode).toBe(400);
        expect(bobPoorBubble.json().code).toBe('insufficient_points');

        // Alice uploads 1,000-pt personal custom bubble (PNG background + GIF sticker)
        const personal1 = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/custom-bubble',
            headers: { authorization: 'Bearer acct_alice' },
            payload: {
                image: { mimeType: 'image/png', base64: VALID_PNG.toString('base64') },
                stickerImage: { mimeType: 'image/gif', base64: VALID_GIF.toString('base64') },
                tint: 'rose',
                scrim: 0.68,
                autoEquip: true,
            },
        });
        expect(personal1.statusCode).toBe(200);
        expect(personal1.json().replaced).toBe(false);
        expect(personal1.json().cost).toBe(1000);
        expect(personal1.json().wallet).toEqual({
            earnedPoints: 4000,
            royaltyPoints: 0,
            spentPoints: STANDARD_SHOP_BUBBLE_COST + 1000,
            availablePoints: 4000 - STANDARD_SHOP_BUBBLE_COST - 1000,
        });
        const p1Bg = personal1.json().customBubble.assetUrl as string;
        const p1Sticker = personal1.json().customBubble.stickerAssetUrl as string;
        expect(personal1.json().cosmetics).toMatchObject({
            bubbleId: 'bubble:member_custom',
            bubbleAssetUrl: p1Bg,
            bubbleStickerUrl: p1Sticker,
            bubbleTint: 'rose',
            bubbleScrim: 0.68,
        });

        // Alice replaces only the sticker while keeping existing background (1,000 pts) -> old GIF unlinked, old PNG kept
        const personal2 = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/custom-bubble',
            headers: { authorization: 'Bearer acct_alice' },
            payload: {
                stickerImage: { mimeType: 'image/webp', base64: VALID_WEBP.toString('base64') },
                keepExistingBackground: true,
                tint: 'blue',
                scrim: 0.75,
            },
        });
        expect(personal2.statusCode).toBe(200);
        expect(personal2.json().replaced).toBe(true);
        expect(personal2.json().customBubble.assetUrl).toBe(p1Bg);
        const p2Sticker = personal2.json().customBubble.stickerAssetUrl as string;
        expect(p2Sticker).toMatch(/\.webp$/);
        expect((await app.inject({ method: 'GET', url: p1Bg, headers: { authorization: 'Bearer acct_bob' } })).statusCode).toBe(200);
        expect((await app.inject({ method: 'GET', url: p1Sticker, headers: { authorization: 'Bearer acct_bob' } })).statusCode).toBe(404);
        expect((await app.inject({ method: 'GET', url: p2Sticker, headers: { authorization: 'Bearer acct_bob' } })).statusCode).toBe(200);

        // /me returns customSlots.customBubble and bubbles[] list
        const mePersonal = await app.inject({ method: 'GET', url: '/v1/lmc/honors/me', headers: { authorization: 'Bearer acct_alice' } });
        expect(mePersonal.json().customSlots).toMatchObject({
            bubbleCost: 1000,
            customBubble: { assetUrl: p1Bg, stickerAssetUrl: p2Sticker, tint: 'blue', scrim: 0.75 },
        });
        expect(mePersonal.json().bubbles[0]).toMatchObject({ id: 'bubble:member_custom', unlocked: true });

        // Admin clearing only title/banner with omitted clearBubble MUST NOT touch Alice's 1000-pt custom bubble
        const clearOtherOnly = await app.inject({
            method: 'DELETE',
            url: '/v1/lmc/honors/admin/members/acct_alice/custom-cosmetics',
            headers: { authorization: 'Bearer acct_admin' },
            payload: { clearTitle: true, clearBanner: false },
        });
        expect(clearOtherOnly.statusCode).toBe(200);
        expect(clearOtherOnly.json()).toMatchObject({ success: true, clearedBubble: false });
        expect((await app.inject({ method: 'GET', url: p1Bg, headers: { authorization: 'Bearer acct_bob' } })).statusCode).toBe(200);

        // Admin moderation clears personal custom bubble -> unlinks BOTH PNG & WebP and clears equippedBubbleId
        const clearBubble = await app.inject({
            method: 'DELETE',
            url: '/v1/lmc/honors/admin/members/acct_alice/custom-cosmetics',
            headers: { authorization: 'Bearer acct_admin' },
            payload: { clearTitle: false, clearBanner: false, clearBubble: true },
        });
        expect(clearBubble.statusCode).toBe(200);
        expect(clearBubble.json()).toMatchObject({ success: true, clearedTitle: false, clearedBanner: false, clearedBubble: true });
        expect((await app.inject({ method: 'GET', url: p1Bg, headers: { authorization: 'Bearer acct_bob' } })).statusCode).toBe(404);
        expect((await app.inject({ method: 'GET', url: p2Sticker, headers: { authorization: 'Bearer acct_bob' } })).statusCode).toBe(404);
        const dirAfterClear = await app.inject({ method: 'GET', url: '/v1/lmc/honors/directory', headers: { authorization: 'Bearer acct_bob' } });
        expect(dirAfterClear.json().members.acct_alice.equippedBubbleId).toBeNull();
        expect(dirAfterClear.json().members.acct_alice.equippedBubbleAssetUrl).toBeNull();
        expect(dirAfterClear.json().members.acct_alice.equippedBubbleStickerUrl).toBeNull();

        await app.close();
    });

    it('enforces unified built-in pricing (500 pts bubbles / 300 pts others) and supports all 9 illustrated pendants + 6 illustrated bubbles', async () => {
        expect(ILLUSTRATED_SHOP_FRAME_IDS).toHaveLength(9);
        expect(ILLUSTRATED_SHOP_BUBBLE_IDS).toHaveLength(6);
        for (const item of POINTS_SHOP_ITEMS) {
            expect(item.cost, item.id).toBe(item.kind === 'bubble' ? STANDARD_SHOP_BUBBLE_COST : STANDARD_SHOP_ITEM_COST);
        }
        const shopCosmeticIds = new Set(POINTS_SHOP_ITEMS.map((item) => item.cosmeticId));
        for (const frameId of ILLUSTRATED_SHOP_FRAME_IDS) expect(shopCosmeticIds.has(frameId), frameId).toBe(true);
        for (const bubbleId of ILLUSTRATED_SHOP_BUBBLE_IDS) expect(shopCosmeticIds.has(bubbleId), bubbleId).toBe(true);

        const app = createApp({ withLeaderboardSync: false });
        await app.ready();

        writeFileSync(process.env.LMC_MEMBER_HONORS_PATH!, JSON.stringify({
            version: 1,
            communityConfig: {
                leaderboardEnabled: true,
                excludeAdminsFromLeaderboard: true,
                honorsEnabled: true,
                pointsShopEnabled: true,
                holidayFramesEnabled: true,
                feedbackBoardEnabled: true,
                communityPlazaEnabled: true,
                marketplaceCommentsEnabled: true,
            },
            customMedals: {},
            customShopItems: {},
            hiddenBuiltinShopIds: [],
            members: {
                acct_alice: {
                    achievements: {},
                    specialGrants: {},
                    highestTierLevel: 3,
                    earnedPoints: 2000,
                    spentPoints: 0,
                    redeemedItems: {},
                    cosmetics: { frameId: 'auto', featuredBadgeId: null, showcaseBadgeIds: [], titleId: null, bannerId: null, bubbleId: null },
                },
            },
            auditLog: [],
        }), 'utf8');
        resetHonorsStoreCacheForTests();

        const buyFrog = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/redeem',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { itemId: 'shop_item:frame_qq_frog_slacking', autoEquip: true },
        });
        expect(buyFrog.statusCode).toBe(200);
        expect(buyFrog.json().wallet).toEqual({ earnedPoints: 2000, royaltyPoints: 0, spentPoints: 300, availablePoints: 1700 });
        expect(buyFrog.json().cosmetics.frameId).toBe('shop:frame_qq_frog_slacking');

        const buyCat = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/redeem',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { itemId: 'shop_item:bubble_stretch_orange_cat', autoEquip: true },
        });
        expect(buyCat.statusCode).toBe(200);
        expect(buyCat.json().wallet).toEqual({ earnedPoints: 2000, royaltyPoints: 0, spentPoints: 800, availablePoints: 1200 });
        expect(buyCat.json().cosmetics.bubbleId).toBe('bubble:shop_stretch_orange_cat');

        const dir = await app.inject({ method: 'GET', url: '/v1/lmc/honors/directory', headers: { authorization: 'Bearer acct_bob' } });
        expect(dir.statusCode).toBe(200);
        expect(dir.json().members.acct_alice).toMatchObject({
            equippedFrameId: 'shop:frame_qq_frog_slacking',
            equippedBubbleId: 'bubble:shop_stretch_orange_cat',
        });

        await app.close();
    });

    it('validates both shell palettes, publishes and gates equip/reset by ownership', async () => {
        const app = createApp({ withLeaderboardSync: false });
        const request = (method: 'POST' | 'PUT' | 'GET' | 'PATCH', path: string, payload?: object, account = 'acct_alice') =>
            app.inject({ method, url: '/v1/lmc/honors/' + path, headers: { authorization: 'Bearer ' + account }, payload });
        const white = '#FFFFFF', black = '#000000';
        const light = { canvasBg: white, canvasText: black, canvasTextMuted: black, sidebarBg: white,
            sidebarActiveBg: black, sidebarActiveText: white, accent: black, accentText: white, composerBg: white,
            composerBorder: black, headerBg: white, headerTint: black };
        const dark = { ...light, canvasBg: black, canvasText: white, canvasTextMuted: white,
            sidebarBg: black, composerBg: black, headerBg: black, headerTint: white };
        const config = { light, dark, cornerStickerSize: 72, backgroundOpacity: 0.18, readabilityScrim: 0.45 };
        const submit = (over: object) => request('POST', 'workshop/items', {
            kind: 'shell_skin', nameZh: 'Paper', shellSkinConfig: { ...config, ...over },
        });
        for (const bad of [{ dark: light }, { light: dark }, { dark: { ...dark, accentText: black } }, { light: { ...light, canvasTextMuted: '#999999' } },
            { cornerStickerPosition: 'left' }, { cornerStickerSize: 23 }, { backgroundOpacity: 0.19 }, { readabilityScrim: 0.46 },
            { extra: 'css' }, { backgroundImageFile: '../file.jpg' }, { cornerStickerFile: 'a'.repeat(32) + '.png' }])
            expect((await submit(bad)).statusCode).toBe(400);
        expect((await request('POST', 'workshop/items', { kind: 'shell_skin', nameZh: 'Missing' })).statusCode).toBe(400);
        const res = await submit({});
        expect(res.statusCode, res.body).toBeLessThan(300);
        const item = res.json().item;
        expect(item).toMatchObject({ cost: 500, royaltyPerSale: 100, shellSkinConfig: config });
        const equip = (shellSkinId: string | null, actor = 'acct_alice') => request('PUT', 'me/cosmetics', { shellSkinId }, actor);
        expect((await equip(item.cosmeticId)).statusCode).toBe(403);
        const approved = await request('POST', 'admin/workshop/' + item.id + '/review',
            { decision: 'approve', expectedUpdatedAt: item.updatedAt }, 'acct_admin');
        expect(approved.statusCode, approved.body).toBe(200);
        expect((await equip(item.cosmeticId, 'acct_bob')).statusCode).toBe(403);
        expect((await equip(item.cosmeticId)).statusCode).toBe(200);
        resetHonorsStoreCacheForTests();
        expect((await request('GET', 'me')).json()).toMatchObject({ equippedShellSkinId: item.cosmeticId, equippedShellSkin: config });
        const VALID_PNG = Buffer.from([
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
            0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        ]);
        const VALID_GIF = Buffer.concat([Buffer.from('GIF89a', 'ascii'), Buffer.from([0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00])]);
        const update = await request('PATCH', 'workshop/items/' + item.id, {
            shellSkinConfig: { ...config, cornerStickerSize: 36, cornerStickerPosition: 'bottom-right' },
            image: { mimeType: 'image/png', base64: VALID_PNG.toString('base64') },
            stickerImage: { mimeType: 'image/gif', base64: VALID_GIF.toString('base64') },
        });
        expect(update.statusCode, update.body).toBe(200);
        const pending = update.json().item.pendingRevision;
        expect((await request('GET', 'me')).json().equippedShellSkin.cornerStickerSize).toBe(72);
        const review = await request('POST', 'admin/workshop/' + item.id + '/review',
            { decision: 'approve', expectedUpdatedAt: pending.updatedAt }, 'acct_admin');
        expect(review.statusCode, review.body).toBe(200);
        resetHonorsStoreCacheForTests();
        expect((await request('GET', 'me')).json().equippedShellSkin).toMatchObject({
            cornerStickerSize: 36, backgroundImageFile: expect.stringMatching(/\.png$/), cornerStickerFile: expect.stringMatching(/\.gif$/),
        });
        const rollback = await request('POST', 'workshop/items/' + item.id + '/rollback', { targetVersion: 1 });
        expect(rollback.statusCode, rollback.body).toBe(200);
        expect((await request('GET', 'me')).json().equippedShellSkin).toMatchObject({
            cornerStickerSize: 72, backgroundImageFile: null, cornerStickerFile: null,
        });
        expect((await equip(null)).statusCode).toBe(200);
        expect((await request('GET', 'me')).json().equippedShellSkin).toBeNull();
        await app.close();
    });

    it('supports Creative Workshop MCP lifecycle: submit, private pending assets, admin review, 20% spendable-only royalties, withdraw & clawback', async () => {
        const submittedEvents: any[] = [];
        const reviewedEvents: any[] = [];
        const royaltyEvents: any[] = [];
        const app = createApp({
            withLeaderboardSync: false,
            onWorkshopSubmitted: (ev) => submittedEvents.push(ev),
            onWorkshopReviewed: (ev) => reviewedEvents.push(ev),
            onWorkshopRoyaltyEarned: (ev) => royaltyEvents.push(ev),
        });
        await app.ready();

        // Seed Bob with 2000 earnedPoints (Alice has 0 earnedPoints to verify royalty spendable balance never inflates earnedPoints!)
        writeFileSync(process.env.LMC_MEMBER_HONORS_PATH!, JSON.stringify({
            version: 1,
            communityConfig: {
                leaderboardEnabled: true,
                excludeAdminsFromLeaderboard: true,
                honorsEnabled: true,
                pointsShopEnabled: true,
                holidayFramesEnabled: true,
                feedbackBoardEnabled: true,
                communityPlazaEnabled: true,
                marketplaceCommentsEnabled: true,
            },
            customMedals: {},
            customShopItems: {},
            hiddenBuiltinShopItemIds: [],
            members: {
                acct_alice: {
                    achievements: {},
                    specialGrants: {},
                    highestTierLevel: 1,
                    earnedPoints: 0,
                    royaltyPoints: 0,
                    spentPoints: 0,
                    redeemedItems: {},
                    cosmetics: { frameId: 'auto', featuredBadgeId: null, showcaseBadgeIds: [], titleId: null, bannerId: null, bubbleId: null },
                },
                acct_bob: {
                    achievements: {},
                    specialGrants: {},
                    highestTierLevel: 3,
                    earnedPoints: 2000,
                    royaltyPoints: 0,
                    spentPoints: 0,
                    redeemedItems: {},
                    cosmetics: { frameId: 'auto', featuredBadgeId: null, showcaseBadgeIds: [], titleId: null, bannerId: null, bubbleId: null },
                },
                acct_cara: {
                    achievements: {},
                    specialGrants: {},
                    highestTierLevel: 2,
                    earnedPoints: 1000,
                    royaltyPoints: 0,
                    spentPoints: 0,
                    redeemedItems: {},
                    cosmetics: { frameId: 'auto', featuredBadgeId: null, showcaseBadgeIds: [], titleId: null, bannerId: null, bubbleId: null },
                },
            },
            auditLog: [],
        }), 'utf8');
        resetHonorsStoreCacheForTests();

        const validPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]).toString('base64');

        // 1. Group-bot session is strictly blocked on all workshop routes
        const groupRes = await app.inject({ method: 'GET', url: '/v1/lmc/honors/workshop', headers: { authorization: 'Bearer group-session' } });
        expect(groupRes.statusCode).toBe(403);
        const groupPost = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/workshop/items',
            headers: { authorization: 'Bearer group-session' },
            payload: { kind: 'title', nameZh: '测试称号', titleZh: '测试称号' },
        });
        expect(groupPost.statusCode).toBe(403);

        // 2. Alice submits a frame & a bubble via MCP session token -> lands in pending with unified 300/500 pricing
        const submitFrame = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/workshop/items',
            headers: { authorization: 'Bearer member-session' },
            payload: {
                slug: 'alice_cat_frame',
                kind: 'frame',
                nameZh: '爱丽丝猫耳',
                nameEn: 'Alice Cat Ears',
                frameScale: 1.45,
                frameOffsetY: -0.08,
                image: { mimeType: 'image/png', base64: validPng },
            },
        });
        expect(submitFrame.statusCode).toBe(200);
        const frameItem = submitFrame.json().item;
        expect(frameItem).toMatchObject({
            id: 'shop_item:custom_alice_cat_frame',
            kind: 'frame',
            cost: STANDARD_SHOP_ITEM_COST,
            source: 'workshop',
            creatorAccountId: 'acct_alice',
            reviewStatus: 'pending',
            hidden: true,
            royaltyRate: 0.2,
            royaltyPerSale: 60,
        });
        expect(submittedEvents).toHaveLength(1);

        // Unapproved workshop item does NOT appear in public workshop/directory, cannot be redeemed, and asset is hidden from Bob!
        const publicBefore = await app.inject({ method: 'GET', url: '/v1/lmc/honors/workshop', headers: { authorization: 'Bearer acct_bob' } });
        expect(publicBefore.json().items).toHaveLength(0);
        const redeemPending = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/redeem',
            headers: { authorization: 'Bearer acct_bob' },
            payload: { itemId: frameItem.id },
        });
        expect(redeemPending.statusCode).toBe(400);
        expect(redeemPending.json().code).toBe('shop_item_not_published');

        const assetFile = String(frameItem.assetUrl).split('/').pop()!;
        const bobAssetBefore = await app.inject({ method: 'GET', url: `/v1/lmc/honors/assets/${assetFile}`, headers: { authorization: 'Bearer acct_bob' } });
        expect(bobAssetBefore.statusCode).toBe(404);
        const aliceAssetBefore = await app.inject({ method: 'GET', url: `/v1/lmc/honors/assets/${assetFile}`, headers: { authorization: 'Bearer member-session' } });
        expect(aliceAssetBefore.statusCode).toBe(200);
        const adminAssetBefore = await app.inject({ method: 'GET', url: `/v1/lmc/honors/assets/${assetFile}`, headers: { authorization: 'Bearer acct_admin' } });
        expect(adminAssetBefore.statusCode).toBe(200);

        // 3. Admin rejects -> Alice sees rejectionNote, edits & resubmits -> Admin approves via session token!
        const rejectRes = await app.inject({
            method: 'POST',
            url: `/v1/lmc/honors/admin/workshop/${encodeURIComponent(frameItem.id)}/review`,
            headers: { authorization: 'Bearer acct_admin' },
            payload: { decision: 'reject', note: '边缘稍微再修圆润一点' },
        });
        expect(rejectRes.statusCode).toBe(200);
        expect(rejectRes.json().item).toMatchObject({ reviewStatus: 'rejected', rejectionNote: '边缘稍微再修圆润一点' });

        // Bob cannot edit Alice's workshop item
        const bobEdit = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/honors/workshop/items/${encodeURIComponent(frameItem.id)}`,
            headers: { authorization: 'Bearer acct_bob' },
            payload: { nameZh: '偷改名字' },
        });
        expect(bobEdit.statusCode).toBe(403);

        // Alice updates & resubmits -> returns to pending
        const resubmit = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/honors/workshop/items/${encodeURIComponent(frameItem.id)}`,
            headers: { authorization: 'Bearer member-session' },
            payload: { nameZh: '爱丽丝猫耳 Pro', frameScale: 1.4 },
        });
        expect(resubmit.statusCode).toBe(200);
        expect(resubmit.json().item).toMatchObject({ nameZh: '爱丽丝猫耳 Pro', reviewStatus: 'pending', rejectionNote: null });
        expect(submittedEvents).toHaveLength(2);

        // Non-admin cannot approve
        const bobApprove = await app.inject({
            method: 'POST',
            url: `/v1/lmc/honors/admin/workshop/${encodeURIComponent(frameItem.id)}/review`,
            headers: { authorization: 'Bearer acct_bob' },
            payload: { decision: 'approve' },
        });
        expect(bobApprove.statusCode).toBe(403);

        // Agent session token CANNOT approve (blocks indirect prompt injection; must be web/device human review)
        const sessionApprove = await app.inject({
            method: 'POST',
            url: `/v1/lmc/honors/admin/workshop/${encodeURIComponent(frameItem.id)}/review`,
            headers: { authorization: 'Bearer admin-session' },
            payload: { decision: 'approve' },
        });
        expect(sessionApprove.statusCode).toBe(403);
        expect(sessionApprove.json().code).toBe('web_required');

        // Stale expectedUpdatedAt (review race protection) returns 409 workshop_item_changed
        const staleApprove = await app.inject({
            method: 'POST',
            url: `/v1/lmc/honors/admin/workshop/${encodeURIComponent(frameItem.id)}/review`,
            headers: { authorization: 'Bearer acct_admin' },
            payload: { decision: 'approve', expectedUpdatedAt: frameItem.updatedAt },
        });
        expect(staleApprove.statusCode).toBe(409);
        expect(staleApprove.json().code).toBe('workshop_item_changed');

        // Admin approves via web token with matching expectedUpdatedAt -> published & auto-granted FREE to Alice!
        const approveFrame = await app.inject({
            method: 'POST',
            url: `/v1/lmc/honors/admin/workshop/${encodeURIComponent(frameItem.id)}/review`,
            headers: { authorization: 'Bearer acct_admin' },
            payload: { decision: 'approve', expectedUpdatedAt: resubmit.json().item.updatedAt },
        });
        expect(approveFrame.statusCode).toBe(200);
        expect(approveFrame.json().item).toMatchObject({ reviewStatus: 'published', hidden: false });
        expect(reviewedEvents.at(-1)).toMatchObject({ creatorAccountId: 'acct_alice', decision: 'approve' });

        // Re-approving an already-published item returns 409 (prevents accidental re-listing of unlisted items)
        const doubleApprove = await app.inject({
            method: 'POST',
            url: `/v1/lmc/honors/admin/workshop/${encodeURIComponent(frameItem.id)}/review`,
            headers: { authorization: 'Bearer acct_admin' },
            payload: { decision: 'approve' },
        });
        expect(doubleApprove.statusCode).toBe(409);
        expect(doubleApprove.json().code).toBe('workshop_already_published');

        // Anti-bait-and-switch: updating a published item queues a pending revision and NEVER mutates the live published item before approval
        const baitSwitch = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/honors/workshop/items/${encodeURIComponent(frameItem.id)}`,
            headers: { authorization: 'Bearer member-session' },
            payload: { nameZh: '偷换素材' },
        });
        expect(baitSwitch.statusCode).toBe(200);
        expect(baitSwitch.json().item.nameZh).toBe('爱丽丝猫耳 Pro');
        expect(baitSwitch.json().item.pendingRevision).toMatchObject({ nameZh: '偷换素材', reviewStatus: 'pending' });
        const publicDuringPending = await app.inject({ method: 'GET', url: '/v1/lmc/honors/workshop', headers: { authorization: 'Bearer acct_bob' } });
        const liveFrameForBob = publicDuringPending.json().items.find((i: any) => i.id === frameItem.id);
        expect(liveFrameForBob.nameZh).toBe('爱丽丝猫耳 Pro');
        expect(liveFrameForBob.pendingRevision).toBeUndefined();
        // Admin rejects the unwanted pending revision so live item stays clean
        const rejectPendingRev = await app.inject({
            method: 'POST',
            url: `/v1/lmc/honors/admin/workshop/${encodeURIComponent(frameItem.id)}/review`,
            headers: { authorization: 'Bearer acct_admin' },
            payload: { decision: 'reject', note: '暂不更换', expectedUpdatedAt: baitSwitch.json().item.pendingRevision.updatedAt },
        });
        expect(rejectPendingRev.statusCode).toBe(200);
        expect(rejectPendingRev.json().item.nameZh).toBe('爱丽丝猫耳 Pro');
        expect(rejectPendingRev.json().item.pendingRevision.reviewStatus).toBe('rejected');

        // Alice owns her frame for free (spentPoints still 0, royaltyPoints still 0!)
        const aliceMeAfterApprove = await app.inject({ method: 'GET', url: '/v1/lmc/honors/me', headers: { authorization: 'Bearer acct_alice' } });
        expect(aliceMeAfterApprove.json().wallet).toEqual({ earnedPoints: 0, royaltyPoints: 0, spentPoints: 0, availablePoints: 0 });
        expect(aliceMeAfterApprove.json().shopItems.find((i: any) => i.id === frameItem.id)?.owned).toBe(true);

        // 4. Bob redeems Alice's 300-pt frame -> Bob spends 300, Alice receives +60 spendable royaltyPoints (earnedPoints stays 0!)
        const bobBuyFrame = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/redeem',
            headers: { authorization: 'Bearer acct_bob' },
            payload: { itemId: frameItem.id, autoEquip: true },
        });
        expect(bobBuyFrame.statusCode).toBe(200);
        expect(bobBuyFrame.json().wallet).toEqual({ earnedPoints: 2000, royaltyPoints: 0, spentPoints: 300, availablePoints: 1700 });
        expect(royaltyEvents).toHaveLength(1);
        expect(royaltyEvents[0]).toMatchObject({ buyerAccountId: 'acct_bob', creatorAccountId: 'acct_alice', royaltyPoints: 60, salesCount: 1 });

        // Alice also submits & gets approved a 500-pt workshop bubble; Bob & Cara both buy it (+100 +100 = +200)
        const submitBubble = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/workshop/items',
            headers: { authorization: 'Bearer member-session' },
            payload: {
                slug: 'alice_cloud_bubble',
                kind: 'bubble',
                nameZh: '爱丽丝云朵气泡',
                bubbleTint: 'blue',
                bubbleScrim: 0.72,
                image: { mimeType: 'image/png', base64: validPng },
            },
        });
        expect(submitBubble.statusCode).toBe(200);
        const bubbleId = submitBubble.json().item.id;
        expect(submitBubble.json().item.cost).toBe(STANDARD_SHOP_BUBBLE_COST);
        expect(submitBubble.json().item.royaltyPerSale).toBe(100);
        await app.inject({
            method: 'POST',
            url: `/v1/lmc/honors/admin/workshop/${encodeURIComponent(bubbleId)}/review`,
            headers: { authorization: 'Bearer acct_admin' },
            payload: { decision: 'approve', expectedUpdatedAt: submitBubble.json().item.updatedAt },
        });
        await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/redeem',
            headers: { authorization: 'Bearer acct_bob' },
            payload: { itemId: bubbleId },
        });
        await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/redeem',
            headers: { authorization: 'Bearer acct_cara' },
            payload: { itemId: bubbleId },
        });

        // Alice's wallet: earnedPoints STILL 0 (never inflates leaderboard!), royaltyPoints = 60 + 100 + 100 = 260, availablePoints = 260!
        const aliceMine = await app.inject({ method: 'GET', url: '/v1/lmc/honors/workshop/mine', headers: { authorization: 'Bearer member-session' } });
        expect(aliceMine.statusCode).toBe(200);
        expect(aliceMine.json().wallet).toEqual({ earnedPoints: 0, royaltyPoints: 260, spentPoints: 0, availablePoints: 260 });
        expect(aliceMine.json().stats).toMatchObject({ totalItems: 2, publishedCount: 2, totalSales: 3, totalRoyaltyFromItems: 260 });

        // 5. Creator withdraws a sold item -> unlists (hidden: true), Bob still keeps it!
        const withdrawSold = await app.inject({
            method: 'DELETE',
            url: `/v1/lmc/honors/workshop/items/${encodeURIComponent(frameItem.id)}`,
            headers: { authorization: 'Bearer member-session' },
        });
        expect(withdrawSold.statusCode).toBe(200);
        expect(withdrawSold.json().action).toBe('unlisted');
        const bobStillOwns = await app.inject({ method: 'GET', url: '/v1/lmc/honors/me', headers: { authorization: 'Bearer acct_bob' } });
        expect(bobStillOwns.json().cosmetics.frameId).toBe('shop:custom_frame_alice_cat_frame');

        // 6. Admin hard-deletes the sold bubble -> Bob & Cara refunded 500 pts each, Alice's 200 royalty clawed back (leaving 60)!
        const adminDelBubble = await app.inject({
            method: 'DELETE',
            url: `/v1/lmc/honors/admin/shop/items/${encodeURIComponent(bubbleId)}`,
            headers: { authorization: 'Bearer acct_admin' },
        });
        expect(adminDelBubble.statusCode).toBe(200);
        expect(adminDelBubble.json()).toMatchObject({ refundedOwners: 2, clawedBackRoyalty: 200 });

        const aliceAfterClawback = await app.inject({ method: 'GET', url: '/v1/lmc/honors/me', headers: { authorization: 'Bearer acct_alice' } });
        expect(aliceAfterClawback.json().wallet).toEqual({ earnedPoints: 0, royaltyPoints: 60, spentPoints: 0, availablePoints: 60 });
        const bobAfterRefund = await app.inject({ method: 'GET', url: '/v1/lmc/honors/me', headers: { authorization: 'Bearer acct_bob' } });
        expect(bobAfterRefund.json().wallet).toEqual({ earnedPoints: 2000, royaltyPoints: 0, spentPoints: 300, availablePoints: 1700 });

        await app.close();
    });

    it('supports Creative Workshop version history, published revision review, monotonic rollback, asset ACL, legacy bootstrap, and 20-version cap', async () => {
        const makePng = (byte: number) => Buffer.from([
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
            0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, byte,
        ]).toString('base64');
        const app = createApp();
        await app.ready();

        // 1. Submit v1 -> edit draft to v2 -> approve v2 -> Bob MUST see ONLY published v2 (never unapproved draft v1!)
        const sub = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/workshop/items',
            headers: { authorization: 'Bearer member-session' },
            payload: {
                slug: 'ver_frame',
                kind: 'frame',
                nameZh: '版本框初代',
                changeNote: '初稿内部备注',
                image: { mimeType: 'image/png', base64: makePng(1) },
            },
        });
        expect(sub.statusCode).toBe(200);
        const itemId = sub.json().item.id;
        const v1AssetUrl: string = sub.json().item.assetUrl;
        expect(sub.json().item).toMatchObject({ version: 1, versionCount: 1, latestChangeNote: '初稿内部备注' });

        const editV2 = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/honors/workshop/items/${encodeURIComponent(itemId)}`,
            headers: { authorization: 'Bearer member-session' },
            payload: {
                nameZh: '版本框正式版',
                changeNote: '精修边缘并定稿',
                image: { mimeType: 'image/png', base64: makePng(2) },
            },
        });
        expect(editV2.statusCode).toBe(200);
        const v2AssetUrl: string = editV2.json().item.assetUrl;
        expect(editV2.json().item).toMatchObject({ version: 2, versionCount: 2, latestChangeNote: '精修边缘并定稿' });

        // Unpublished item versions are hidden (404) from Bob
        expect((await app.inject({ method: 'GET', url: `/v1/lmc/honors/workshop/items/${encodeURIComponent(itemId)}/versions`, headers: { authorization: 'Bearer acct_bob' } })).statusCode).toBe(404);

        const approveV2 = await app.inject({
            method: 'POST',
            url: `/v1/lmc/honors/admin/workshop/${encodeURIComponent(itemId)}/review`,
            headers: { authorization: 'Bearer acct_admin' },
            payload: { decision: 'approve', expectedUpdatedAt: editV2.json().item.updatedAt },
        });
        expect(approveV2.statusCode).toBe(200);

        // Bob sees ONLY approved v2; unapproved draft v1 asset stays blocked (404) for Bob while v2 asset is public (200)
        const bobHist = await app.inject({ method: 'GET', url: `/v1/lmc/honors/workshop/items/${encodeURIComponent(itemId)}/versions`, headers: { authorization: 'Bearer acct_bob' } });
        expect(bobHist.statusCode).toBe(200);
        expect(bobHist.json().versions.map((v: any) => v.version)).toEqual([2]);
        expect(bobHist.json().canEdit).toBe(false);
        expect(bobHist.json().canRollback).toBe(false);
        expect((await app.inject({ method: 'GET', url: v1AssetUrl, headers: { authorization: 'Bearer acct_bob' } })).statusCode).toBe(404);
        expect((await app.inject({ method: 'GET', url: v2AssetUrl, headers: { authorization: 'Bearer acct_bob' } })).statusCode).toBe(200);

        // Alice (creator) sees both v2 & v1
        const aliceHist = await app.inject({ method: 'GET', url: `/v1/lmc/honors/workshop/items/${encodeURIComponent(itemId)}/versions`, headers: { authorization: 'Bearer member-session' } });
        expect(aliceHist.json().versions.map((v: any) => v.version)).toEqual([2, 1]);
        expect(aliceHist.json().canRollback).toBe(true);

        // 2. Alice submits v3 update on the published item -> live stays v2, pendingRevision asset hidden from Bob, stale expectedUpdatedAt returns 409
        const revV3 = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/honors/workshop/items/${encodeURIComponent(itemId)}`,
            headers: { authorization: 'Bearer member-session' },
            payload: {
                nameZh: '版本框三代',
                changeNote: '升级流光边框',
                image: { mimeType: 'image/png', base64: makePng(3) },
            },
        });
        expect(revV3.statusCode).toBe(200);
        expect(revV3.json().item.version).toBe(2);
        expect(revV3.json().item.nameZh).toBe('版本框正式版');
        expect(revV3.json().item.hasPendingRevision).toBe(true);
        const v3PendingAssetUrl: string = revV3.json().item.pendingRevision.assetUrl;
        expect((await app.inject({ method: 'GET', url: v3PendingAssetUrl, headers: { authorization: 'Bearer acct_bob' } })).statusCode).toBe(404);
        expect((await app.inject({ method: 'GET', url: v3PendingAssetUrl, headers: { authorization: 'Bearer acct_admin' } })).statusCode).toBe(200);

        // Missing expectedUpdatedAt on approve -> 400 expected_updated_at_required
        const missingRevApprove = await app.inject({
            method: 'POST',
            url: `/v1/lmc/honors/admin/workshop/${encodeURIComponent(itemId)}/review`,
            headers: { authorization: 'Bearer acct_admin' },
            payload: { decision: 'approve' },
        });
        expect(missingRevApprove.statusCode).toBe(400);
        expect(missingRevApprove.json().code).toBe('expected_updated_at_required');

        // Stale expectedUpdatedAt -> 409 workshop_item_changed
        const staleApprove = await app.inject({
            method: 'POST',
            url: `/v1/lmc/honors/admin/workshop/${encodeURIComponent(itemId)}/review`,
            headers: { authorization: 'Bearer acct_admin' },
            payload: { decision: 'approve', expectedUpdatedAt: 1 },
        });
        expect(staleApprove.statusCode).toBe(409);
        expect(staleApprove.json().code).toBe('workshop_item_changed');

        // Admin image edit on published workshop item MUST keep historical/pending assets intact and record version history!
        const adminEditFrame = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/honors/admin/shop/items/${encodeURIComponent(itemId)}`,
            headers: { authorization: 'Bearer acct_admin' },
            payload: { image: { mimeType: 'image/png', base64: makePng(9) } },
        });
        expect(adminEditFrame.statusCode).toBe(200);
        expect(adminEditFrame.json().item.version).toBe(3);
        // Old v2 asset is STILL readable because version v2 retains it!
        expect((await app.inject({ method: 'GET', url: v2AssetUrl, headers: { authorization: 'Bearer acct_bob' } })).statusCode).toBe(200);
        const targetAfterAdminEdit = adminEditFrame.json().item.pendingRevision.targetVersion;
        expect(targetAfterAdminEdit).toBe(4);

        // Approve pending revision with exact pendingRevision.updatedAt -> promotes live to v4!
        const approveV3 = await app.inject({
            method: 'POST',
            url: `/v1/lmc/honors/admin/workshop/${encodeURIComponent(itemId)}/review`,
            headers: { authorization: 'Bearer acct_admin' },
            payload: { decision: 'approve', expectedUpdatedAt: revV3.json().item.pendingRevision.updatedAt },
        });
        expect(approveV3.statusCode).toBe(200);
        expect(approveV3.json().item).toMatchObject({ version: 4, nameZh: '版本框三代', hasPendingRevision: false });
        expect((await app.inject({ method: 'GET', url: v3PendingAssetUrl, headers: { authorization: 'Bearer acct_bob' } })).statusCode).toBe(200);

        // 3. Rollback guards & monotonic v5 (including admin-session prompt-injection guard!)
        expect((await app.inject({ method: 'POST', url: `/v1/lmc/honors/workshop/items/${encodeURIComponent(itemId)}/rollback`, headers: { authorization: 'Bearer acct_bob' }, payload: { targetVersion: 2 } })).statusCode).toBe(403);
        expect((await app.inject({ method: 'POST', url: `/v1/lmc/honors/workshop/items/${encodeURIComponent(itemId)}/rollback`, headers: { authorization: 'Bearer admin-session' }, payload: { targetVersion: 1 } })).statusCode).toBe(403);
        expect((await app.inject({ method: 'POST', url: `/v1/lmc/honors/workshop/items/${encodeURIComponent(itemId)}/rollback`, headers: { authorization: 'Bearer member-session' }, payload: { targetVersion: 4 } })).statusCode).toBe(400);
        expect((await app.inject({ method: 'POST', url: `/v1/lmc/honors/workshop/items/${encodeURIComponent(itemId)}/rollback`, headers: { authorization: 'Bearer member-session' }, payload: { targetVersion: 99 } })).statusCode).toBe(404);

        // Creator rolling back published item to UNAPPROVED draft v1 CANNOT bypass moderation -> queues pendingRevision!
        const rbDraft = await app.inject({
            method: 'POST',
            url: `/v1/lmc/honors/workshop/items/${encodeURIComponent(itemId)}/rollback`,
            headers: { authorization: 'Bearer member-session' },
            payload: { targetVersion: 1, changeNote: '尝试回滚未过审初稿' },
        });
        expect(rbDraft.statusCode).toBe(200);
        expect(rbDraft.json()).toMatchObject({ currentVersion: 4, targetVersion: 5, rolledBackFromVersion: 1, reviewRequired: true });
        expect(rbDraft.json().item.nameZh).toBe('版本框三代');

        // Creator rolling back published item to ALREADY-APPROVED v2 applies immediately as monotonic v5!
        const rbApproved = await app.inject({
            method: 'POST',
            url: `/v1/lmc/honors/workshop/items/${encodeURIComponent(itemId)}/rollback`,
            headers: { authorization: 'Bearer member-session' },
            payload: { targetVersion: 2, changeNote: '恢复稳定二版' },
        });
        expect(rbApproved.statusCode).toBe(200);
        expect(rbApproved.json()).toMatchObject({ currentVersion: 5, rolledBackFromVersion: 2, reviewRequired: false });
        expect(rbApproved.json().item).toMatchObject({ version: 5, nameZh: '版本框正式版', hasPendingRevision: false });

        // Bob sees published versions [5, 4, 3, 2]
        const bobAfterRb = await app.inject({ method: 'GET', url: `/v1/lmc/honors/workshop/items/${encodeURIComponent(itemId)}/versions`, headers: { authorization: 'Bearer acct_bob' } });
        expect(bobAfterRb.json().versions.map((v: any) => v.version)).toEqual([5, 4, 3, 2]);
        expect(bobAfterRb.json().versions[0].rolledBackFromVersion).toBe(2);

        // 4. Legacy v1 lazy bootstrap: strip version/versions on disk -> GET /versions still yields v1
        const storePath = process.env.LMC_MEMBER_HONORS_PATH!;
        const disk = JSON.parse(readFileSync(storePath, 'utf8'));
        delete disk.customShopItems[itemId].version;
        delete disk.customShopItems[itemId].versions;
        writeFileSync(storePath, JSON.stringify(disk));
        resetHonorsStoreCacheForTests();
        const legacyHist = await app.inject({ method: 'GET', url: `/v1/lmc/honors/workshop/items/${encodeURIComponent(itemId)}/versions`, headers: { authorization: 'Bearer acct_bob' } });
        expect(legacyHist.statusCode).toBe(200);
        expect(legacyHist.json().versions).toHaveLength(1);
        expect(legacyHist.json().versions[0].version).toBe(1);

        // 5. History caps cleanly at 20 versions
        for (let i = 2; i <= 24; i++) {
            const u = await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/honors/workshop/items/${encodeURIComponent(itemId)}`,
                headers: { authorization: 'Bearer member-session' },
                payload: { nameZh: `迭代框${i}`, changeNote: `第 ${i} 次迭代` },
            });
            expect(u.statusCode).toBe(200);
            const revUpdAt = u.json().item.pendingRevision.updatedAt;
            const ap = await app.inject({
                method: 'POST',
                url: `/v1/lmc/honors/admin/workshop/${encodeURIComponent(itemId)}/review`,
                headers: { authorization: 'Bearer acct_admin' },
                payload: { decision: 'approve', expectedUpdatedAt: revUpdAt },
            });
            expect(ap.statusCode).toBe(200);
        }
        const capped = (await app.inject({ method: 'GET', url: `/v1/lmc/honors/workshop/items/${encodeURIComponent(itemId)}/versions`, headers: { authorization: 'Bearer member-session' } })).json();
        expect(capped.currentVersion).toBe(24);
        expect(capped.versions).toHaveLength(20);
        expect(capped.versions[0].version).toBe(24);
        expect(capped.versions[19].version).toBe(5);

        await app.close();
    });

    it('supports Web/Device-only points transfers with 5% deflationary tax (min 20) and admin bulk points grant without altering leaderboard earnedPoints', async () => {
        const app = createApp();
        await app.ready();

        // Session tokens CANNOT transfer points or call admin grant
        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/points/transfer',
            headers: { authorization: 'Bearer member-session' },
            payload: { recipientAccountId: 'acct_bob', amount: 100 },
        })).statusCode).toBe(403);
        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/admin/points/grant',
            headers: { authorization: 'Bearer member-session' },
            payload: { grantAllActive: true, amount: 1000 },
        })).statusCode).toBe(403);

        // Non-admin web user CANNOT bulk-grant points
        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/admin/points/grant',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { grantAllActive: true, amount: 1000 },
        })).statusCode).toBe(403);

        // Reject ambiguous grantAllActive + accountIds combination
        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/admin/points/grant',
            headers: { authorization: 'Bearer acct_admin' },
            payload: { grantAllActive: true, accountIds: ['acct_alice'], amount: 100 },
        })).statusCode).toBe(400);

        // Admin grants +1000 starter points to all active members
        const grantAll = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/admin/points/grant',
            headers: { authorization: 'Bearer acct_admin' },
            payload: { grantAllActive: true, amount: 1000, note: '初始体验积分' },
        });
        expect(grantAll.statusCode).toBe(200);
        expect(grantAll.json()).toMatchObject({ grantedCount: MEMBERS.length, amount: 1000, totalGranted: MEMBERS.length * 1000 });

        // Alice has bonusPoints: 1000, earnedPoints STILL 0 (never pollutes leaderboard!)
        const aliceMe = await app.inject({ method: 'GET', url: '/v1/lmc/honors/me', headers: { authorization: 'Bearer acct_alice' } });
        expect(aliceMe.json().wallet).toEqual({
            earnedPoints: 0,
            royaltyPoints: 0,
            bonusPoints: 1000,
            spentPoints: 0,
            availablePoints: 1000,
        });
        expect(aliceMe.json().transferRules).toEqual({ minAmount: 20, maxAmount: 50000, taxRate: 0.05 });

        // Validation guards: self-transfer, below min 20, insufficient funds, nonexistent target
        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/points/transfer',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { recipientAccountId: 'acct_alice', amount: 100 },
        })).statusCode).toBe(400);
        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/points/transfer',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { recipientAccountId: 'acct_bob', amount: 19 },
        })).statusCode).toBe(400);
        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/points/transfer',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { recipientAccountId: 'acct_bob', amount: 1500 },
        })).statusCode).toBe(400);
        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/points/transfer',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { recipientAccountId: 'acct_nobody', amount: 50 },
        })).statusCode).toBe(404);

        // Alice transfers 100 pts to Bob -> 5% tax (5 pts burned), Bob receives 95 net
        const t1 = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/points/transfer',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { recipientAccountId: 'acct_bob', amount: 100, note: '辛苦了' },
        });
        expect(t1.statusCode).toBe(200);
        expect(t1.json().entry).toMatchObject({ grossAmount: 100, taxAmount: 5, netAmount: 95, note: '辛苦了' });
        expect(t1.json().wallet).toEqual({
            earnedPoints: 0,
            royaltyPoints: 0,
            bonusPoints: 1000,
            transferOutPoints: 100,
            spentPoints: 0,
            availablePoints: 900,
        });
        // Privacy: transfer response MUST NOT expose recipient's wallet balance
        expect(t1.json().recipientAvailablePoints).toBeUndefined();

        // Minimum 20 pts transfer -> ceil(20*0.05) = 1 pt tax, 19 net
        const t2 = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/points/transfer',
            headers: { authorization: 'Bearer acct_bob' },
            payload: { recipientAccountId: 'acct_cara', amount: 20 },
        });
        expect(t2.statusCode).toBe(200);
        expect(t2.json().entry).toMatchObject({ grossAmount: 20, taxAmount: 1, netAmount: 19 });

        // Ledger shows Bob's grant + inbound + outbound entries, and NEVER leaks other grant recipients' account IDs
        const bobLedger = await app.inject({ method: 'GET', url: '/v1/lmc/honors/points/ledger', headers: { authorization: 'Bearer acct_bob' } });
        expect(bobLedger.statusCode).toBe(200);
        expect(bobLedger.json().entries).toHaveLength(3);
        for (const ev of bobLedger.json().entries) {
            expect(ev.targetAccountIds).toBeUndefined();
        }
        expect(bobLedger.json().wallet).toEqual({
            earnedPoints: 0,
            royaltyPoints: 0,
            bonusPoints: 1000,
            transferInPoints: 95,
            transferOutPoints: 20,
            spentPoints: 0,
            availablePoints: 1075,
        });

        await app.close();
    });

    it('aggregates full points statement (grants, transfers, shop redemptions, personal custom, workshop royalties, refunds and clawbacks) with strict member privacy', async () => {
        const app = createApp();
        await app.ready();
        // Grant 2,000 bonus pts to Alice and Bob
        const grant = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/admin/points/grant',
            headers: { authorization: 'Bearer acct_admin' },
            payload: { accountIds: ['acct_alice', 'acct_bob'], amount: 2000, note: '初始体验积分' },
        });
        expect(grant.statusCode).toBe(200);

        // Alice submits and gets a workshop title approved (cost 300, royalty 20% = 60)
        const submit = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/workshop/items',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { kind: 'title', nameZh: '流水测试称号', nameEn: 'Ledger Test Title', badgeTextZh: '账本达人', badgeTextEn: 'Ledger Pro' },
        });
        expect(submit.statusCode).toBe(200);
        const wsItem = submit.json().item;
        const approve = await app.inject({
            method: 'POST',
            url: `/v1/lmc/honors/admin/workshop/${encodeURIComponent(wsItem.id)}/review`,
            headers: { authorization: 'Bearer acct_admin' },
            payload: { decision: 'approve', expectedUpdatedAt: wsItem.updatedAt },
        });
        expect(approve.statusCode).toBe(200);

        // Bob redeems Alice's workshop title (-300 for Bob, +60 royalty for Alice) and buys a personal custom title (-1000)
        const redeem = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/redeem',
            headers: { authorization: 'Bearer acct_bob' },
            payload: { itemId: wsItem.id },
        });
        expect(redeem.statusCode).toBe(200);

        const customTitle = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/custom-title',
            headers: { authorization: 'Bearer acct_bob' },
            payload: { text: '财务官' },
        });
        expect(customTitle.statusCode).toBe(200);

        // Helper: verify earnedPoints + signed statement rows reconcile to wallet.availablePoints
        const signedSum = (entries: Array<{ direction: 'in' | 'out'; amount: number }>) =>
            entries.reduce((sum, e) => sum + (e.direction === 'in' ? e.amount : -e.amount), 0);

        // Check Alice's statement BEFORE delete: admin_grant (+2000) + workshop_royalty (+60 from Bob); NEVER free creator grant or Bob's personal custom
        const aliceRes = await app.inject({ method: 'GET', url: '/v1/lmc/honors/points/ledger?limit=20', headers: { authorization: 'Bearer acct_alice' } });
        expect(aliceRes.statusCode).toBe(200);
        const aliceKinds = aliceRes.json().entries.map((e: any) => `${e.kind}:${e.direction}:${e.amount}`);
        expect(aliceKinds).toContain('admin_grant:in:2000');
        expect(aliceKinds).toContain('workshop_royalty:in:60');
        expect(aliceRes.json().entries.some((e: any) => e.kind === 'shop_redeem' || e.kind === 'personal_custom')).toBe(false);
        const royaltyRow = aliceRes.json().entries.find((e: any) => e.kind === 'workshop_royalty');
        expect(royaltyRow).toMatchObject({ itemNameZh: '流水测试称号', fromName: 'Bob Chen' });
        expect(aliceRes.json().wallet.earnedPoints + signedSum(aliceRes.json().entries)).toBe(aliceRes.json().wallet.availablePoints);

        // Check Bob's statement BEFORE delete: admin_grant (+2000), shop_redeem (-300), personal_custom (-1000)
        // Personal custom rows must NOT leak internal English audit codes ('created' / 'replaced')
        const bobRes = await app.inject({ method: 'GET', url: '/v1/lmc/honors/points/ledger', headers: { authorization: 'Bearer acct_bob' } });
        expect(bobRes.statusCode).toBe(200);
        const bobKinds = bobRes.json().entries.map((e: any) => `${e.kind}:${e.direction}:${e.amount}`);
        expect(bobKinds).toContain('admin_grant:in:2000');
        expect(bobKinds).toContain('shop_redeem:out:300');
        expect(bobKinds).toContain('personal_custom:out:1000');
        const bobCustomRow = bobRes.json().entries.find((e: any) => e.kind === 'personal_custom');
        expect(bobCustomRow).toMatchObject({ customSlot: 'title' });
        expect(bobCustomRow.note).toBeUndefined();
        expect(bobRes.json().wallet.earnedPoints + signedSum(bobRes.json().entries)).toBe(bobRes.json().wallet.availablePoints);

        // Admin deletes workshop item -> original shop_redeem / workshop_royalty rows are preserved alongside shop_refund (+300) and royalty_clawback (-60)
        const del = await app.inject({
            method: 'DELETE',
            url: `/v1/lmc/honors/admin/shop/items/${encodeURIComponent(wsItem.id)}`,
            headers: { authorization: 'Bearer acct_admin' },
        });
        expect(del.statusCode).toBe(200);

        const bobAfter = await app.inject({ method: 'GET', url: '/v1/lmc/honors/points/ledger', headers: { authorization: 'Bearer acct_bob' } });
        expect(bobAfter.json().entries.some((e: any) => e.kind === 'shop_redeem' && e.direction === 'out' && e.amount === 300 && e.itemNameZh === '流水测试称号')).toBe(true);
        expect(bobAfter.json().entries.some((e: any) => e.kind === 'shop_refund' && e.direction === 'in' && e.amount === 300 && e.itemNameZh === '流水测试称号')).toBe(true);
        expect(bobAfter.json().wallet.earnedPoints + signedSum(bobAfter.json().entries)).toBe(bobAfter.json().wallet.availablePoints);

        const aliceAfter = await app.inject({ method: 'GET', url: '/v1/lmc/honors/points/ledger', headers: { authorization: 'Bearer acct_alice' } });
        expect(aliceAfter.json().entries.some((e: any) => e.kind === 'workshop_royalty' && e.direction === 'in' && e.amount === 60 && e.itemNameZh === '流水测试称号')).toBe(true);
        expect(aliceAfter.json().entries.some((e: any) => e.kind === 'royalty_clawback' && e.direction === 'out' && e.amount === 60 && e.itemNameZh === '流水测试称号')).toBe(true);
        expect(aliceAfter.json().wallet.earnedPoints + signedSum(aliceAfter.json().entries)).toBe(aliceAfter.json().wallet.availablePoints);

        // Cara (not granted) sees empty statement
        const caraRes = await app.inject({ method: 'GET', url: '/v1/lmc/honors/points/ledger', headers: { authorization: 'Bearer acct_cara' } });
        expect(caraRes.statusCode).toBe(200);
        expect(caraRes.json().entries).toHaveLength(0);

        await app.close();
    });

    it('supports custom palettes, restrained effects, and left/right mini icon stickers on workshop & personal titles with full version/rollback & asset GC safety', async () => {
        const app = await createApp();
        const tinyPng = Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
            'base64',
        ).toString('base64');
        const tinyPng2 = Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
            'base64',
        ).toString('base64');

        // 1. Grant Alice & Bob spendable points
        const grant = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/admin/points/grant',
            headers: { authorization: 'Bearer acct_admin' },
            payload: { accountIds: ['acct_alice', 'acct_bob'], amount: 5000, note: 'title style test' },
        });
        expect(grant.statusCode).toBe(200);

        // 2. Alice submits a Creative Workshop title with palette, effect, right-aligned mini icon sticker
        const wsSubmit = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/workshop/items',
            headers: { authorization: 'Bearer acct_alice' },
            payload: {
                kind: 'title',
                nameZh: '鎏金星火',
                titleZh: '鎏金星火',
                titleEn: 'Gilded Spark',
                titlePalette: 'gilded_gold',
                titleEffect: 'shimmer',
                titleIconPosition: 'right',
                stickerImage: { mimeType: 'image/png', base64: tinyPng },
                changeNote: '初版带星火小图标',
            },
        });
        expect(wsSubmit.statusCode).toBe(200);
        const wsItem = wsSubmit.json().item;
        expect(wsItem).toMatchObject({
            kind: 'title',
            titlePalette: 'gilded_gold',
            titleEffect: 'shimmer',
            titleIconPosition: 'right',
        });
        expect(wsItem.stickerAssetUrl).toMatch(/^\/v1\/lmc\/honors\/assets\/[a-z0-9_-]+\.png$/i);
        expect(wsSubmit.json().rules.limits.titlePalettes).toContain('gilded_gold');
        expect(wsSubmit.json().rules.limits.titleEffects).toContain('shimmer');
        expect(wsSubmit.json().rules.limits.titleIconPositions).toEqual(['left', 'right']);

        // Pending workshop title icon is strictly private to creator & admin before approval
        expect((await app.inject({ method: 'GET', url: wsItem.stickerAssetUrl, headers: { authorization: 'Bearer acct_bob' } })).statusCode).toBe(404);
        expect((await app.inject({ method: 'GET', url: wsItem.stickerAssetUrl, headers: { authorization: 'Bearer acct_alice' } })).statusCode).toBe(200);
        expect((await app.inject({ method: 'GET', url: wsItem.stickerAssetUrl, headers: { authorization: 'Bearer acct_admin' } })).statusCode).toBe(200);

        // Approve v1
        const approveV1 = await app.inject({
            method: 'POST',
            url: `/v1/lmc/honors/admin/workshop/${encodeURIComponent(wsItem.id)}/review`,
            headers: { authorization: 'Bearer acct_admin' },
            payload: { decision: 'approve', expectedUpdatedAt: wsItem.updatedAt },
        });
        expect(approveV1.statusCode).toBe(200);
        // Once published, teammates can load the workshop title mini icon
        expect((await app.inject({ method: 'GET', url: wsItem.stickerAssetUrl, headers: { authorization: 'Bearer acct_bob' } })).statusCode).toBe(200);

        // Alice (free creator grant) equips the workshop title -> visible in /me and /directory
        const equipAlice = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/honors/me/cosmetics',
            headers: { authorization: 'Bearer acct_alice' },
            payload: { titleId: wsItem.cosmeticId },
        });
        expect(equipAlice.statusCode).toBe(200);
        expect(equipAlice.json().cosmetics.title).toMatchObject({
            id: wsItem.cosmeticId,
            zh: '鎏金星火',
            palette: 'gilded_gold',
            effect: 'shimmer',
            iconPosition: 'right',
            iconUrl: wsItem.stickerAssetUrl,
        });

        const dir1 = await app.inject({ method: 'GET', url: '/v1/lmc/honors/directory', headers: { authorization: 'Bearer acct_bob' } });
        expect(dir1.statusCode).toBe(200);
        expect(dir1.json().members.acct_alice.equippedTitle).toMatchObject({
            id: wsItem.cosmeticId,
            palette: 'gilded_gold',
            effect: 'shimmer',
            iconPosition: 'right',
            iconUrl: wsItem.stickerAssetUrl,
        });

        // 3. Alice submits v2 clearing sticker & switching to obsidian_aurora + metallic -> approved -> rollback to v1 restores sticker!
        const wsUpdate = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/honors/workshop/items/${encodeURIComponent(wsItem.id)}`,
            headers: { authorization: 'Bearer acct_alice' },
            payload: {
                titlePalette: 'obsidian_aurora',
                titleEffect: 'metallic',
                clearSticker: true,
                changeNote: '改为暗夜极简无图标',
            },
        });
        expect(wsUpdate.statusCode).toBe(200);
        const pendingRev = wsUpdate.json().item.pendingRevision;
        expect(pendingRev).toMatchObject({
            targetVersion: 2,
            titlePalette: 'obsidian_aurora',
            titleEffect: 'metallic',
            stickerAssetUrl: null,
        });

        const approveV2 = await app.inject({
            method: 'POST',
            url: `/v1/lmc/honors/admin/workshop/${encodeURIComponent(wsItem.id)}/review`,
            headers: { authorization: 'Bearer acct_admin' },
            payload: { decision: 'approve', expectedUpdatedAt: pendingRev.updatedAt },
        });
        expect(approveV2.statusCode).toBe(200);
        expect(approveV2.json().item).toMatchObject({
            version: 2,
            titlePalette: 'obsidian_aurora',
            titleEffect: 'metallic',
            stickerAssetUrl: null,
        });

        // Rollback to v1 restores gilded_gold + shimmer + right sticker cleanly (v1 asset was preserved!)
        const rollback = await app.inject({
            method: 'POST',
            url: `/v1/lmc/honors/workshop/items/${encodeURIComponent(wsItem.id)}/rollback`,
            headers: { authorization: 'Bearer acct_alice' },
            payload: { targetVersion: 1 },
        });
        expect(rollback.statusCode).toBe(200);
        expect(rollback.json().item).toMatchObject({
            version: 3,
            titlePalette: 'gilded_gold',
            titleEffect: 'shimmer',
            titleIconPosition: 'right',
            stickerAssetUrl: wsItem.stickerAssetUrl,
        });

        // 4. Personal custom title: set with palette/effect/sticker, upgrade SAME text with new palette, reject exact duplicate, keepExistingSticker, then admin clear unlinks asset
        const bobCustom1 = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/custom-title',
            headers: { authorization: 'Bearer acct_bob' },
            payload: {
                text: '代码诗仙',
                palette: 'warm_apricot',
                effect: 'soft_glow',
                iconPosition: 'left',
                stickerImage: { mimeType: 'image/png', base64: tinyPng },
            },
        });
        expect(bobCustom1.statusCode).toBe(200);
        const iconUrl1 = bobCustom1.json().customTitle.iconUrl;
        expect(iconUrl1).toMatch(/^\/v1\/lmc\/honors\/assets\/[a-z0-9_-]+\.png$/i);
        // Both owner and teammates can read the active personal custom title icon
        expect((await app.inject({ method: 'GET', url: iconUrl1, headers: { authorization: 'Bearer acct_bob' } })).statusCode).toBe(200);
        expect((await app.inject({ method: 'GET', url: iconUrl1, headers: { authorization: 'Bearer acct_alice' } })).statusCode).toBe(200);
        expect(bobCustom1.json().cosmetics.title).toMatchObject({
            id: 'title:member_custom',
            zh: '代码诗仙',
            palette: 'warm_apricot',
            effect: 'soft_glow',
            iconPosition: 'left',
            iconUrl: iconUrl1,
        });

        // Exact same text + style + keepExistingSticker -> 409 same_custom_title
        const bobDup = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/custom-title',
            headers: { authorization: 'Bearer acct_bob' },
            payload: {
                text: '代码诗仙',
                palette: 'warm_apricot',
                effect: 'soft_glow',
                iconPosition: 'left',
                keepExistingSticker: true,
            },
        });
        expect(bobDup.statusCode).toBe(409);

        // Same text, upgraded palette + iconPosition while keeping existing sticker -> 200 OK
        const bobStyleUpgrade = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/custom-title',
            headers: { authorization: 'Bearer acct_bob' },
            payload: {
                text: '代码诗仙',
                palette: 'sakura_peach',
                effect: 'shimmer',
                iconPosition: 'right',
                keepExistingSticker: true,
            },
        });
        expect(bobStyleUpgrade.statusCode).toBe(200);
        expect(bobStyleUpgrade.json().customTitle).toMatchObject({
            text: '代码诗仙',
            palette: 'sakura_peach',
            effect: 'shimmer',
            iconPosition: 'right',
            iconUrl: iconUrl1,
        });

        // Replace icon with new PNG -> old icon unlinked if unreferenced
        const bobNewIcon = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/custom-title',
            headers: { authorization: 'Bearer acct_bob' },
            payload: {
                text: '代码诗仙',
                palette: 'sakura_peach',
                effect: 'shimmer',
                iconPosition: 'right',
                stickerImage: { mimeType: 'image/png', base64: tinyPng2 },
            },
        });
        expect(bobNewIcon.statusCode).toBe(200);
        const iconUrl2 = bobNewIcon.json().customTitle.iconUrl;
        expect(iconUrl2).toMatch(/^\/v1\/lmc\/honors\/assets\/[a-z0-9_-]+\.png$/i);
        expect(iconUrl2).not.toBe(iconUrl1);

        // /me reflects full customTitle style & icon
        const bobMe = await app.inject({ method: 'GET', url: '/v1/lmc/honors/me', headers: { authorization: 'Bearer acct_bob' } });
        expect(bobMe.statusCode).toBe(200);
        expect(bobMe.json().customSlots.customTitle).toMatchObject({
            text: '代码诗仙',
            palette: 'sakura_peach',
            effect: 'shimmer',
            iconPosition: 'right',
            iconUrl: iconUrl2,
        });
        const customTitleEntry = bobMe.json().titles.find((t: any) => t.id === 'title:member_custom');
        expect(customTitleEntry).toMatchObject({ palette: 'sakura_peach', effect: 'shimmer', iconPosition: 'right', iconUrl: iconUrl2 });

        // Admin clears Bob's custom title -> clears title and unlinks iconUrl2
        const clearRes = await app.inject({
            method: 'DELETE',
            url: '/v1/lmc/honors/admin/members/acct_bob/custom-cosmetics',
            headers: { authorization: 'Bearer acct_admin' },
            payload: { clearTitle: true },
        });
        expect(clearRes.statusCode).toBe(200);
        expect(clearRes.json().clearedTitle).toBe(true);
        const iconAfterClear = await app.inject({ method: 'GET', url: iconUrl2, headers: { authorization: 'Bearer acct_bob' } });
        expect(iconAfterClear.statusCode).toBe(404);

        // P2-1 regression: custom title without an icon ignores iconPosition in duplicate check (no wasted 1,000 points)
        const bobPlainCreate = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/custom-title',
            headers: { authorization: 'Bearer acct_bob' },
            payload: { text: '素颜诗人', palette: 'jade_mist', effect: 'none', iconPosition: 'left', keepExistingSticker: false },
        });
        expect(bobPlainCreate.statusCode).toBe(200);
        const bobWalletAfterPlain = bobPlainCreate.json().wallet.availablePoints;
        const bobNoOpIconPos = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/custom-title',
            headers: { authorization: 'Bearer acct_bob' },
            payload: { text: '素颜诗人', palette: 'jade_mist', effect: 'none', iconPosition: 'right', keepExistingSticker: false },
        });
        expect(bobNoOpIconPos.statusCode).toBe(409);
        expect(bobNoOpIconPos.json().code).toBe('same_custom_title');

        // P3-1 regression: older client sending only { text } preserves existing palette/effect/icon
        const bobLegacyTextOnly = await app.inject({
            method: 'POST',
            url: '/v1/lmc/honors/me/shop/custom-title',
            headers: { authorization: 'Bearer acct_bob' },
            payload: { text: '素颜词人' },
        });
        expect(bobLegacyTextOnly.statusCode).toBe(200);
        expect(bobLegacyTextOnly.json().customTitle).toMatchObject({
            text: '素颜词人',
            palette: 'jade_mist',
            effect: 'none',
        });
        expect(bobLegacyTextOnly.json().wallet.availablePoints).toBe(bobWalletAfterPlain - 1000);

        // P3-2 regression: unapproved revision adding a new icon to an already-published workshop title is ACL-gated
        const revWithNewIcon = await app.inject({
            method: 'PATCH',
            url: `/v1/lmc/honors/workshop/items/${encodeURIComponent(wsItem.id)}`,
            headers: { authorization: 'Bearer acct_alice' },
            payload: {
                stickerImage: { mimeType: 'image/png', base64: tinyPng2 },
                titleIconPosition: 'left',
                changeNote: 'add new icon in v4',
            },
        });
        expect(revWithNewIcon.statusCode).toBe(200);
        const pendingRevIconUrl = revWithNewIcon.json().item.pendingRevision.stickerAssetUrl;
        expect(pendingRevIconUrl).toMatch(/^\/v1\/lmc\/honors\/assets\/[a-z0-9_-]+\.png$/i);
        expect((await app.inject({ method: 'GET', url: pendingRevIconUrl, headers: { authorization: 'Bearer acct_alice' } })).statusCode).toBe(200);
        expect((await app.inject({ method: 'GET', url: pendingRevIconUrl, headers: { authorization: 'Bearer acct_admin' } })).statusCode).toBe(200);
        expect((await app.inject({ method: 'GET', url: pendingRevIconUrl, headers: { authorization: 'Bearer acct_bob' } })).statusCode).toBe(404);
        const approveRev = await app.inject({
            method: 'POST',
            url: `/v1/lmc/honors/admin/workshop/${encodeURIComponent(wsItem.id)}/review`,
            headers: { authorization: 'Bearer acct_admin' },
            payload: { decision: 'approve', expectedUpdatedAt: revWithNewIcon.json().item.pendingRevision.updatedAt },
        });
        expect(approveRev.statusCode).toBe(200);
        expect((await app.inject({ method: 'GET', url: pendingRevIconUrl, headers: { authorization: 'Bearer acct_bob' } })).statusCode).toBe(200);

        await app.close();
    });

    it('awards fullAttendance permanent achievement at 5 days/week and 20 days/month', () => {
        const mkEntry = (accountId: string, activeDays: number): any => ({
            accountId,
            displayName: accountId,
            avatarUrl: null,
            rank: 1,
            totalPoints: 1000,
            usagePoints: 1000,
            knowledgePoints: 0,
            ecosystemPoints: 0,
            tier: { level: 3, key: 'advocate', minPoints: 600, nextMinPoints: 1500 },
            parts: {
                usage: { activeDays: 100, activeHours: 100, requests: 100, tokens: 100, channels: 100 },
                knowledge: { businessMemories: 0, purityBonus: 0, sharedAll: 0 },
                ecosystem: { published: 0, promoted: 0, subscribers: 0, invocations: 0, likes: 0, feedback: 0, plaza: 0 },
            },
            inputs: {
                usage: { activeDays, netActiveHours: 10, requests: 10, totalTokens: 10, activeChannels: 1 },
                knowledge: { businessMemories: 0, purityRatio: 0, sharedAllContributions: 0, totalMemories: 0, highImportanceMemories: 0 },
                ecosystem: { publishedSharedCount: 0, promotedCount: 0, uniqueSubscribers: 0, effectiveInvocations: 0, receivedLikes: 0 },
            },
            streakDays: activeDays,
            medals: [],
        });

        expect(evaluateEntryPermanentAchievements(mkEntry('u_w4', 4), 'week', { closedPeriod: true })).not.toContain('ach:fullAttendance');
        expect(evaluateEntryPermanentAchievements(mkEntry('u_w5', 5), 'week', { closedPeriod: true })).toContain('ach:fullAttendance');
        expect(evaluateEntryPermanentAchievements(mkEntry('u_w5_open', 5), 'week', { closedPeriod: false })).not.toContain('ach:fullAttendance');
        expect(evaluateEntryPermanentAchievements(mkEntry('u_m19', 19), 'month', { closedPeriod: true })).not.toContain('ach:fullAttendance');
        expect(evaluateEntryPermanentAchievements(mkEntry('u_m20', 20), 'month', { closedPeriod: true })).toContain('ach:fullAttendance');
    });
});
