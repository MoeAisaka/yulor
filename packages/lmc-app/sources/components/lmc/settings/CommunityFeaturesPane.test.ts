import * as React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ store: null as any }));
const spies = vi.hoisted(() => ({ save: vi.fn(), buy: vi.fn(), select: vi.fn() }));

vi.mock('react-native', () => ({ View: 'View', ScrollView: 'ScrollView', Platform: { OS: 'web' } }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'en' }));
vi.mock('@/components/ui/tokens', () => ({ uiSettingsFont: {}, uiSpace: {}, uiStableGutter: {} }));
vi.mock('@/sync/useMemberHonors', () => ({
    useHonorDirectory: () => state.store,
    refreshMyHonors: vi.fn(),
    saveMyHonorCosmetics: spies.save,
    purchasePointsShopItem: spies.buy,
}));
vi.mock('@/sync/apiHonors', () => ({
    isCustomAvatarFrameId: (id: string) => /^(honor|shop):/.test(id ?? ''),
    isHonorFrameId: (id: string) => id.startsWith('honor:'),
    isShopFrameId: (id: string) => id.startsWith('shop:frame_'),
    isShopBannerId: (id: string) => id.startsWith('banner:'),
    resolveHonorBadgeMeta: () => null,
    seasonalPreferenceToPublicFrameId: (value: string) => (value === 'auto' || value === 'off' ? value : `seasonal:${value}`),
}));
vi.mock('./flatSettings', () => ({ usePaneInset: () => 16 }));
vi.mock('./holidayFrameState', () => ({
    useHolidayFrames: () => ({ preference: 'auto', live: null, select: spies.select }),
    useOwnTierAvatar: () => ({ avatarUrl: null, fallbackInitial: 'A', fallbackBg: 'blue', tier: null }),
}));
vi.mock('./settingsPrimitives', () => ({
    SettingsBadge: 'SettingsBadge', SettingsBanner: 'SettingsBanner', SettingsButton: 'SettingsButton', SettingsCard: 'SettingsCard', SettingsSegmentedControl: 'Segmented',
    useSettingsTokens: () => ({ theme: { colors: {} }, tones: { accent: {} }, radius: {} }),
}));
vi.mock('./AdminSpecialMedalsSection', () => ({ AdminSpecialMedalsSection: 'AdminSection' }));
vi.mock('../honors/HonorBadgePill', () => ({ HonorBadgePill: 'HonorBadgePill', HonorBadgeTile: 'HonorBadgeTile' }));
vi.mock('../honors/MemberFramedAvatar', () => ({ MemberFramedAvatar: 'MemberFramedAvatar' }));
vi.mock('../honors/ProfileBannerArt', () => ({ ProfileBannerArt: 'ProfileBannerArt' }));

import { CommunityFeaturesPane } from './CommunityFeaturesPane';

const config = { leaderboardEnabled: true, honorsEnabled: true, pointsShopEnabled: true, holidayFramesEnabled: true, feedbackBoardEnabled: true };
const frameItem = (id: string, cost: number, owned = false) => ({
    id: `shop_item:${id}`, kind: 'frame', cost, owned, cosmeticId: `shop:frame_${id}`, nameZh: id, nameEn: id, descriptionZh: '', descriptionEn: '',
});
const honors = (canManage = false) => ({
    accountId: 'a', canManage, highestTierLevel: 2,
    wallet: { availablePoints: 200, earnedPoints: 500, spentPoints: 300 },
    cosmetics: { frameId: 'auto', featuredBadgeId: null, showcaseBadgeIds: ['x', 'y', 'z'], titleId: null, title: null, bannerId: null },
    achievements: ['x', 'y', 'z', 'w'].map((id) => ({ id, nameZh: id, nameEn: id, unlocked: true, rarityPercent: 50, isRare: false })),
    specialMedals: [], titles: [], banners: [],
    honorFrames: [{ id: 'honor:builder_steel', nameZh: 's', nameEn: 'Steel', unlocked: false, unlockHintZh: 'h', unlockHintEn: 'h' }],
    shopItems: [frameItem('cheap', 100), frameItem('dear', 900), frameItem('held', 10, true)],
});

function render(initialTab?: 'wardrobe' | 'badges' | 'shop' | 'admin') {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let tree: any;
    act(() => { tree = create(React.createElement(CommunityFeaturesPane, { initialTab })); });
    return tree;
}
const byId = (tree: any, testID: string) => tree.root.findAll((n: any) => n.props.testID === testID && typeof n.type === 'string');
const tabs = (tree: any) => tree.root.findAll((n: any) => n.type === 'Segmented' && n.props.testID === 'community-tabs')[0]?.props.options.map((o: any) => o.value);

beforeEach(() => {
    vi.clearAllMocks();
    spies.save.mockResolvedValue({});
    spies.buy.mockResolvedValue({});
    state.store = { myHonors: honors(), directory: null, communityConfig: { ...config }, supported: true };
});

describe('CommunityFeaturesPane', () => {
    it('follows the feature switches and keeps management to admins', () => {
        expect(tabs(render())).toEqual(['wardrobe', 'badges', 'shop']);
        state.store = { ...state.store, communityConfig: { ...config, pointsShopEnabled: false }, myHonors: honors(true) };
        expect(tabs(render('shop'))).toEqual(['wardrobe', 'badges', 'admin']);
        state.store = { ...state.store, communityConfig: { ...config, honorsEnabled: false, holidayFramesEnabled: false }, myHonors: honors() };
        const off = render();
        expect(tabs(off)).toBeUndefined();
        expect(byId(off, 'community-honor-frames')).toHaveLength(0);
        expect(byId(off, 'community-holiday-frames')).toHaveLength(0);
    });

    it('saves a picked holiday frame locally and on the server, and locks unearned frames', async () => {
        const tree = render();
        expect(byId(tree, 'community-frame-honor:builder_steel')[0].props.disabled).toBe(true);
        await act(async () => byId(tree, 'community-frame-seasonal:christmas')[0].props.onPress());
        expect(spies.select).toHaveBeenCalledWith('christmas');
        expect(spies.save).toHaveBeenCalledWith({ frameId: 'seasonal:christmas' });
    });

    it('keeps the showcase at three badges', async () => {
        const tree = render('badges');
        await act(async () => byId(tree, 'community-showcase-w')[0].props.onPress());
        expect(spies.save).not.toHaveBeenCalled();
        await act(async () => byId(tree, 'community-showcase-y')[0].props.onPress());
        expect(spies.save).toHaveBeenCalledWith({ showcaseBadgeIds: ['x', 'z'] });
    });

    it('redeems only what is affordable and not yet owned', async () => {
        const tree = render('shop');
        const button = (id: string) => byId(tree, `community-redeem-shop_item:${id}`)[0];
        expect(button('dear').props.disabled).toBe(true);
        expect(button('held').props.disabled).toBe(true);
        await act(async () => button('cheap').props.onPress());
        expect(spies.buy).toHaveBeenCalledWith('shop_item:cheap');
    });

    it('drops the admin tab when embedded and follows a new initial tab', () => {
        state.store = { ...state.store, myHonors: honors(true) };
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        let tree: any;
        act(() => { tree = create(React.createElement(CommunityFeaturesPane, { initialTab: 'wardrobe', showAdminTab: false })); });
        expect(tabs(tree)).toEqual(['wardrobe', 'badges', 'shop']);
        act(() => { tree.update(React.createElement(CommunityFeaturesPane, { initialTab: 'shop', showAdminTab: false })); });
        expect(tree.root.findAll((n: any) => n.type === 'Segmented' && n.props.testID === 'community-tabs')[0].props.value).toBe('shop');
    });
});
