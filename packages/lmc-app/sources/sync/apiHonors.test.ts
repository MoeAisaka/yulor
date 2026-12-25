import { beforeEach, describe, expect, it, vi } from 'vitest';

let scopeKey: string | null = 'serverA|acct_alice';
const requestMock = vi.fn();
const setSeasonalMock = vi.fn();

vi.mock('./apiAccounts', () => ({
    accountRequest: (...args: unknown[]) => requestMock(...args),
    getAccountRequestScopeKey: () => scopeKey,
}));
vi.mock('@/utils/lmc/seasonalSkin', () => ({
    isSeasonalSkin: (s: string) => ['newyear', 'spring', 'christmas', 'midautumn'].includes(s),
    setSeasonalSkinPreference: (...args: unknown[]) => setSeasonalMock(...args),
}));

import { isCustomAvatarFrameId, isHonorFrameId, parseSeasonalFrameId, redeemCustomTitle, resolveHonorBadgeMeta, seasonalPreferenceToPublicFrameId } from './apiHonors';
import {
    getHonorStoreSnapshot,
    patchHonorDirectoryCheer,
    purchasePointsShopItem,
    refreshHonorDirectory,
    resetMemberHonorsStoreForTests,
    saveAdminCommunityConfig,
    saveMyHonorCosmetics,
} from './useMemberHonors';

describe('apiHonors & useMemberHonors store', () => {
    beforeEach(() => {
        scopeKey = 'serverA|acct_alice';
        requestMock.mockReset();
        setSeasonalMock.mockReset();
        resetMemberHonorsStoreForTests();
    });

    it('parses frame IDs and resolves achievement/special badge metadata', () => {
        expect(isHonorFrameId('honor:alpha_spark')).toBe(true);
        expect(isCustomAvatarFrameId('shop:frame_cyber_neon')).toBe(true);
        expect(isHonorFrameId('seasonal:spring')).toBe(false);
        expect(parseSeasonalFrameId('seasonal:midautumn')).toBe('midautumn');
        expect(parseSeasonalFrameId('honor:alpha_spark')).toBeNull();
        expect(seasonalPreferenceToPublicFrameId('auto')).toBe('auto');
        expect(seasonalPreferenceToPublicFrameId('spring')).toBe('seasonal:spring');
        expect(seasonalPreferenceToPublicFrameId('honor:alpha_spark')).toBe('honor:alpha_spark');

        const dir = {
            achievements: [{
                id: 'ach:weeklyChampion',
                key: 'weeklyChampion',
                category: 'prestige' as const,
                metal: 'gold' as const,
                icon: 'trophy' as const,
                nameZh: '周榜冠军',
                nameEn: 'Weekly Champion',
                descriptionZh: 'desc',
                descriptionEn: 'desc',
            }],
            specialMedals: [{
                id: 'special:alpha_pioneer',
                slug: 'alpha_pioneer',
                builtIn: true,
                category: 'commemorative' as const,
                icon: 'flame' as const,
                style: 'obsidian_gold' as const,
                nameZh: '内测纪念',
                nameEn: 'Alpha Pioneer',
                descriptionZh: 'desc',
                descriptionEn: 'desc',
                grantsFrameId: 'honor:alpha_spark' as const,
                titleZh: '内测拓荒者',
                titleEn: 'Alpha Pioneer',
                createdAt: 0,
                createdBy: null,
            }],
        };
        expect(resolveHonorBadgeMeta('ach:weeklyChampion', dir)?.nameZh).toBe('周榜冠军');
        expect(resolveHonorBadgeMeta('special:alpha_pioneer', dir)?.style).toBe('obsidian_gold');
        expect(resolveHonorBadgeMeta('special:unknown', dir)).toBeNull();
    });

    it('loads directory, syncs own frame, patches cheers, and isolates scope changes', async () => {
        requestMock.mockResolvedValueOnce({
            generatedAt: 1000,
            totalMembers: 3,
            communityConfig: {
                leaderboardEnabled: true,
                honorsEnabled: true,
                pointsShopEnabled: true,
                holidayFramesEnabled: true,
                feedbackBoardEnabled: true,
            },
            achievements: [],
            specialMedals: [],
            honorFrames: [],
            shopItems: [],
            seasonalFrameSkins: ['spring'],
            rarity: {},
            members: {
                acct_alice: {
                    accountId: 'acct_alice',
                    displayName: 'Alice',
                    avatarUrl: null,
                    department: null,
                    highestTierLevel: 3,
                    equippedFrameId: 'honor:alpha_spark',
                    featuredBadgeId: null,
                    featuredBadge: null,
                    showcaseBadges: [],
                    equippedTitle: null,
                    equippedBannerId: null,
                    totalUnlockedCount: 2,
                    cheerCount: 1,
                    cheeredByMe: false,
                },
                acct_bob: {
                    accountId: 'acct_bob',
                    displayName: 'Bob',
                    avatarUrl: null,
                    department: null,
                    highestTierLevel: 1,
                    equippedFrameId: 'auto',
                    featuredBadgeId: null,
                    featuredBadge: null,
                    showcaseBadges: [],
                    equippedTitle: null,
                    equippedBannerId: null,
                    totalUnlockedCount: 0,
                    cheerCount: 0,
                    cheeredByMe: false,
                },
            },
            viewer: { accountId: 'acct_alice', canManage: true },
        });

        await refreshHonorDirectory(true);
        expect(getHonorStoreSnapshot().ownCustomFrameId).toBe('honor:alpha_spark');

        patchHonorDirectoryCheer('acct_bob', true, 1);
        expect(getHonorStoreSnapshot().directory?.members.acct_bob.cheeredByMe).toBe(true);
        expect(getHonorStoreSnapshot().directory?.members.acct_bob.cheerCount).toBe(1);

        // Save seasonal frame syncs local seasonal store & clears ownCustomFrameId
        requestMock.mockResolvedValueOnce({
            success: true,
            cosmetics: {
                frameId: 'seasonal:spring',
                featuredBadgeId: null,
                showcaseBadgeIds: [],
                titleId: null,
                title: null,
                bannerId: null,
            },
        });
        requestMock.mockResolvedValueOnce({
            generatedAt: 2000,
            totalMembers: 3,
            communityConfig: {
                leaderboardEnabled: true,
                honorsEnabled: true,
                pointsShopEnabled: true,
                holidayFramesEnabled: true,
                feedbackBoardEnabled: true,
            },
            achievements: [],
            specialMedals: [],
            honorFrames: [],
            shopItems: [],
            seasonalFrameSkins: ['spring'],
            rarity: {},
            members: {},
            viewer: { accountId: 'acct_alice', canManage: true },
        });
        await saveMyHonorCosmetics({ frameId: 'seasonal:spring' });
        expect(setSeasonalMock).toHaveBeenCalledWith('spring');
        expect(getHonorStoreSnapshot().ownCustomFrameId).toBeNull();

        // Purchase shop frame updates ownCustomFrameId immediately
        requestMock.mockResolvedValueOnce({
            success: true,
            item: { id: 'shop_item:frame_cyber_neon', kind: 'frame', cost: 180, nameZh: '霓虹赛博环', nameEn: 'Cyber Neon', descriptionZh: '', descriptionEn: '', cosmeticId: 'shop:frame_cyber_neon' },
            wallet: { earnedPoints: 400, spentPoints: 180, availablePoints: 220 },
            cosmetics: { frameId: 'shop:frame_cyber_neon', featuredBadgeId: null, showcaseBadgeIds: [], titleId: null, title: null, bannerId: null },
        });
        requestMock.mockRejectedValueOnce(new Error('bg refresh ignored'));
        requestMock.mockRejectedValueOnce(new Error('bg refresh ignored'));
        await purchasePointsShopItem('shop_item:frame_cyber_neon', true);
        expect(getHonorStoreSnapshot().ownCustomFrameId).toBe('shop:frame_cyber_neon');
        await Promise.resolve();

        // Admin disables honors -> communityConfig updates immediately
        requestMock.mockReset();
        requestMock.mockResolvedValueOnce({
            success: true,
            communityConfig: {
                leaderboardEnabled: true,
                honorsEnabled: false,
                pointsShopEnabled: false,
                holidayFramesEnabled: false,
                feedbackBoardEnabled: true,
            },
        });
        requestMock.mockRejectedValueOnce(new Error('bg refresh ignored'));
        await saveAdminCommunityConfig({ honorsEnabled: false, pointsShopEnabled: false, holidayFramesEnabled: false });
        expect(getHonorStoreSnapshot().communityConfig.honorsEnabled).toBe(false);
        expect(getHonorStoreSnapshot().ownCustomFrameId).toBeNull();

        // Scope change clears cached directory immediately
        scopeKey = 'serverB|acct_bob';
        expect(getHonorStoreSnapshot().directory).toBeNull();
    });

    it('sends a styled custom title as the server takes it, leaving out what was not set', async () => {
        requestMock.mockResolvedValue({ success: true });
        await redeemCustomTitle({ text: 'Bard' });
        await redeemCustomTitle({ text: 'Bard', palette: 'jade_mist', effect: 'shimmer', iconPosition: 'right', stickerImage: { mimeType: 'image/png', base64: 'AAAA' }, keepExistingSticker: false, autoEquip: false });
        expect(requestMock.mock.calls.map(([path, init]) => [path, init.method, JSON.parse(init.body)])).toEqual([
            ['/v1/lmc/honors/me/shop/custom-title', 'POST', { text: 'Bard', autoEquip: true }],
            ['/v1/lmc/honors/me/shop/custom-title', 'POST', { text: 'Bard', palette: 'jade_mist', effect: 'shimmer', iconPosition: 'right', stickerImage: { mimeType: 'image/png', base64: 'AAAA' }, keepExistingSticker: false, autoEquip: false }],
        ]);
    });

    it('gracefully marks unsupported on legacy 404 servers', async () => {
        requestMock.mockRejectedValueOnce(Object.assign(new Error('Not Found'), { status: 404 }));
        const out = await refreshHonorDirectory(true);
        expect(out).toBeNull();
        expect(getHonorStoreSnapshot().supported).toBe(false);
    });
});
