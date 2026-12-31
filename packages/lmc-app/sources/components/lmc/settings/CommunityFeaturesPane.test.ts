import '@/components/lmc/honors/bundledImageTestSetup';
import * as React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ store: null as any }));
const spies = vi.hoisted(() => ({ save: vi.fn(), buy: vi.fn(), select: vi.fn(), profile: vi.fn(), pickAvatar: vi.fn(), gift: vi.fn(), ledger: vi.fn() }));
const upload = vi.hoisted(() => ({ busy: false }));
vi.mock('./useAccountAvatarUpload', () => ({ useAccountAvatarUpload: () => ({ busy: upload.busy, pickAvatar: spies.pickAvatar, removeAvatar: vi.fn(), save: vi.fn() }) }));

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
    isCustomShopFrameId: (id: string) => id.startsWith('shop:custom_frame_'),
    isIllustratedShopFrameId: (id: string) => (id ?? '').startsWith('shop:frame_qq_'),
    isIllustratedShopBubbleId: (id: string) => [
        'bubble:shop_stretch_orange_cat',
        'bubble:shop_stretch_siamese_cat',
        'bubble:shop_stretch_grey_tabby_cat',
        'bubble:shop_stretch_cream_orange_cat',
        'bubble:shop_stretch_tuxedo_cat',
        'bubble:shop_rival_cats',
    ].includes(id),
    isPublicBannerId: (id: string) => id.startsWith('banner:'),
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
vi.mock('./AdminCustomShopSection', () => ({ AdminCustomShopSection: 'AdminShop' }));
vi.mock('../honors/HonorTitleBadge', () => ({ HonorTitleBadge: 'HonorTitleBadge' }));
vi.mock('../honors/UserMessageBubbleShell', () => ({ UserMessageBubbleShell: 'BubbleShell' }));
vi.mock('../honors/PersonalCustomShop', () => ({ PersonalCustomShop: 'PersonalCustomShop' }));
vi.mock('../honors/MemberIdentityChip', () => ({ openMemberMiniProfile: spies.profile }));
vi.mock('../honors/PointsTransfer', () => ({ openPointsTransfer: spies.gift, openPointsLedger: spies.ledger }));
vi.mock('../honors/WorkshopVersions', () => ({ VersionChip: 'VersionChip' }));
vi.mock('../honors/WorkshopPanels', () => ({ MyWorkshopPanel: 'MyWorkshopPanel' }));
vi.mock('../honors/ShopItemPreview', () => ({ ShopItemPreview: 'ShopItemPreview', illustratedPreviewFit: (_id: string, height: number, preferred: number) => ({ size: Math.min(preferred, Math.floor(height / 2.3)), shift: 4 }) }));
vi.mock('../honors/ShellSkinResetBar', () => ({ ShellSkinResetBar: 'ShellSkinResetBar' }));
vi.mock('../honors/ShopRarityPill', () => ({ ShopRarityPill: 'ShopRarityPill' }));
vi.mock('../honors/HonorBadgePill', () => ({ HonorBadgePill: 'HonorBadgePill', HonorBadgeTile: 'HonorBadgeTile' }));
vi.mock('../honors/MemberFramedAvatar', () => ({ MemberFramedAvatar: 'MemberFramedAvatar' }));
vi.mock('../honors/ProfileBannerArt', () => ({ ProfileBannerArt: 'ProfileBannerArt' }));

import { CommunityFeaturesPane } from './CommunityFeaturesPane';

const config = { leaderboardEnabled: true, honorsEnabled: true, pointsShopEnabled: true, holidayFramesEnabled: true, feedbackBoardEnabled: true, communityPlazaEnabled: true };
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

    it('changes the avatar straight from the hero card, by the photo or by the labelled button', () => {
        const tree = render();
        const button = byId(tree, 'community-hero-change-avatar')[0];
        expect(button.props.label).toBe('Change avatar');
        act(() => button.props.onPress());
        const photo = byId(tree, 'community-hero-avatar-change')[0];
        expect(photo.props.accessibilityLabel).toBe('Change avatar');
        expect(photo.findAllByType('Ionicons').map((n: any) => n.props.name)).toContain('camera');
        // The camera badge sits above frame art, and nothing around the avatar clips a tall pendant.
        for (let node = photo; node; node = node.parent) {
            if (node.props.testID === 'community-hero') break;
            const style = Object.assign({}, ...[node.props.style].flat(3).filter(Boolean));
            expect(style.overflow ?? 'visible').toBe('visible');
        }
        act(() => photo.props.onPress());
        expect(spies.pickAvatar).toHaveBeenCalledTimes(2);
        upload.busy = true;
        const saving = render();
        upload.busy = false;
        expect(byId(saving, 'community-hero-change-avatar')[0].props).toMatchObject({ loading: true, disabled: true });
        expect(byId(saving, 'community-hero-avatar-change')[0].props.disabled).toBe(true);
    });

    it('keeps the showcase at three badges', async () => {
        const tree = render('badges');
        await act(async () => byId(tree, 'community-showcase-w')[0].props.onPress());
        expect(spies.save).not.toHaveBeenCalled();
        await act(async () => byId(tree, 'community-showcase-y')[0].props.onPress());
        expect(spies.save).toHaveBeenCalledWith({ showcaseBadgeIds: ['x', 'z'] });
    });

    it('redeems only what is affordable and not yet owned, and hides item description blurbs on shop cards', async () => {
        const data = honors();
        data.shopItems = [
            { ...frameItem('cheap', 100), descriptionZh: '不应该显示的灰字说明', descriptionEn: 'Hidden gray blurb' },
            frameItem('dear', 900),
            frameItem('held', 10, true),
        ];
        state.store = { ...state.store, myHonors: data };
        const tree = render('shop');
        const button = (id: string) => byId(tree, `community-redeem-shop_item:${id}`)[0];
        expect(button('dear').props.disabled).toBe(true);
        expect(button('held')).toBeUndefined();
        expect(tree.root.findAll((n: any) => n.type === 'ShopRarityPill')).toHaveLength(0);
        const cardTexts = byId(tree, 'community-shop-shop_item:cheap')[0]
            .findAll((n: any) => n.type === 'Text')
            .map((n: any) => n.props.children);
        expect(cardTexts).not.toContain('Hidden gray blurb');
        expect(cardTexts).not.toContain('不应该显示的灰字说明');
        await act(async () => button('cheap').props.onPress());
        expect(spies.buy).toHaveBeenCalledWith('shop_item:cheap');
    });

    it('tells owned from equipped, and equips by kind', async () => {
        const data = honors();
        data.shopItems = [
            frameItem('held', 10, true),
            { ...frameItem('worn', 10, true) },
            { ...frameItem('sky', 10, true), id: 'shop_item:custom_sky', kind: 'banner', cosmeticId: 'banner:custom_sky' },
            { ...frameItem('nick', 10, true), id: 'shop_item:nick', kind: 'title', cosmeticId: 'title:shop_nick' },
        ];
        data.cosmetics.frameId = 'shop:frame_worn';
        state.store = { ...state.store, myHonors: data };
        const tree = render('shop');
        expect(byId(tree, 'community-shop-state-shop_item:worn')[0].props.label).toBe('Equipped');
        expect(byId(tree, 'community-equip-shop_item:worn')).toHaveLength(0);
        expect(byId(tree, 'community-shop-state-shop_item:held')[0].props.label).toBe('Owned');
        for (const id of ['held', 'custom_sky', 'nick']) await act(async () => byId(tree, `community-equip-shop_item:${id}`)[0].props.onPress());
        expect(spies.save.mock.calls).toEqual([[{ frameId: 'shop:frame_held' }], [{ bannerId: 'banner:custom_sky' }], [{ titleId: 'title:shop_nick' }]]);
    });

    it('filters shelves, hides items off the shelf, and keeps redeemed uploads in the wardrobe', () => {
        const upload = (id: string, extra = {}) => ({ ...frameItem(id, 10, true), id: `shop_item:custom_${id}`, cosmeticId: `shop:custom_frame_${id}`, custom: true, ...extra });
        const data = honors();
        data.shopItems = [upload('mascot'), upload('kept', { hidden: true }), upload('gone', { hidden: true, owned: false }), { ...frameItem('nick', 10), id: 'shop_item:nick', kind: 'title', cosmeticId: 'title:shop_nick' }];
        state.store = { ...state.store, myHonors: data };
        const shop = render('shop');
        expect(byId(shop, 'community-shop-shop_item:custom_kept')).toHaveLength(1);
        expect(byId(shop, 'community-shop-shop_item:custom_gone')).toHaveLength(0);
        const filter = shop.root.findAll((n: any) => n.type === 'Segmented' && n.props.testID === 'community-shop-filter')[0];
        expect(filter.props.options.map((o: any) => o.value)).toEqual(['all', 'frame', 'banner', 'bubble', 'title', 'shell_skin', 'workshop']);
        // What the shell wears is told, with the way back, where skins are and where they are made.
        expect(shop.root.findAllByType('ShellSkinResetBar' as any)).toHaveLength(0);
        for (const view of ['shell_skin', 'workshop']) {
            act(() => filter.props.onChange(view));
            expect(shop.root.findAllByType('ShellSkinResetBar' as any)).toHaveLength(1);
        }
        act(() => filter.props.onChange('title'));
        expect(byId(shop, 'community-shelf-frame')).toHaveLength(0);
        expect(byId(shop, 'community-shop-shop_item:nick')).toHaveLength(1);
        const wardrobe = render();
        expect(byId(wardrobe, 'community-frame-shop:custom_frame_mascot')).toHaveLength(1);
        expect(byId(wardrobe, 'community-frame-shop:custom_frame_gone')).toHaveLength(0);
    });

    describe('Creative Workshop', () => {
        const made = (id: string, extra = {}) => ({
            ...frameItem(id, 300), id: `shop_item:ws_${id}`, cosmeticId: `shop:custom_frame_ws_${id}`, custom: true, source: 'workshop', reviewStatus: 'published',
            creatorAccountId: 'maker', creatorName: 'Mika', creatorAvatarUrl: 'mika.png', descriptionEn: 'A long blurb about this frame', descriptionZh: 'blurb', ...extra,
        });
        const withWorkshop = (wallet = {}) => {
            const data: any = honors();
            data.wallet = { ...data.wallet, ...wallet };
            data.shopItems = [
                frameItem('cheap', 100),
                made('fox', { salesCount: 4 }),
                made('owl', { creatorAccountId: null, creatorName: null, salesCount: 0 }),
                made('gone', { hidden: true }),
                { ...made('motto'), id: 'shop_item:ws_motto', kind: 'title', cosmeticId: 'title:custom_ws_motto' },
            ];
            data.myWorkshopItems = [made('fox')];
            state.store = { ...state.store, myHonors: data };
            return render('shop');
        };
        const filterOf = (tree: any) => tree.root.findAll((n: any) => n.type === 'Segmented' && n.props.testID === 'community-shop-filter')[0];
        const texts = (node: any) => node.findAllByType('Text').map((n: any) => [n.props.children].flat().join(''));

        it('keeps the Workshop filter to member-made items of every kind, with My Workshop on top', () => {
            const tree = withWorkshop();
            expect(filterOf(tree).props.options.at(-1)).toEqual({ value: 'workshop', label: 'Workshop' });
            // Under All the member-made items sit with the rest and the panel stays out of the way.
            expect(byId(tree, 'community-shop-shop_item:cheap')).toHaveLength(1);
            expect(byId(tree, 'community-shop-shop_item:ws_fox')).toHaveLength(1);
            expect(tree.root.findAllByType('MyWorkshopPanel')).toHaveLength(0);
            act(() => filterOf(tree).props.onChange('workshop'));
            expect(byId(tree, 'community-shop-shop_item:cheap')).toHaveLength(0);
            expect(byId(tree, 'community-shop-shop_item:ws_fox')).toHaveLength(1);
            expect(byId(tree, 'community-shop-shop_item:ws_motto')).toHaveLength(1);
            expect(byId(tree, 'community-shop-shop_item:ws_gone')).toHaveLength(0);
            expect(byId(tree, 'community-shelf-frame')).toHaveLength(1);
            expect(byId(tree, 'community-shelf-title')).toHaveLength(1);
            // The one-off personal cards are not workshop items.
            expect(tree.root.findAllByType('PersonalCustomShop')[0].props.kinds).toEqual([]);
            const panel = tree.root.findAllByType('MyWorkshopPanel');
            expect(panel).toHaveLength(1);
            expect(panel[0].props.myHonors.myWorkshopItems).toHaveLength(1);
        });

        it('credits the creator on a workshop card, opens their profile card, and shows sales only once there are some', () => {
            const tree = withWorkshop();
            const fox = byId(tree, 'community-shop-shop_item:ws_fox')[0];
            const author = byId(tree, 'community-shop-author-shop_item:ws_fox')[0];
            expect(author.type).toBe('Pressable');
            expect(author.findByType('MemberFramedAvatar').props).toMatchObject({ name: 'Mika', avatarUrl: 'mika.png' });
            expect(texts(author)).toEqual(['Mika']);
            act(() => author.props.onPress());
            expect(spies.profile).toHaveBeenCalledWith('maker');
            expect(byId(tree, 'community-shop-workshop-pill-shop_item:ws_fox')[0].props.label).toBe('Workshop');
            expect(texts(byId(tree, 'community-shop-sold-shop_item:ws_fox')[0].parent)).toContain('4 sold');
            // The card stays crisp: no description blurb.
            expect(texts(fox).join(' ')).not.toContain('blurb');
            // Without a known creator there is nothing to press, and no sales line at zero.
            const anonymous = byId(tree, 'community-shop-author-shop_item:ws_owl')[0];
            expect(anonymous.type).toBe('View');
            expect(texts(anonymous)).toEqual(['Member submission']);
            expect(byId(tree, 'community-shop-sold-shop_item:ws_owl')).toHaveLength(0);
            // A built-in item carries none of this.
            expect(byId(tree, 'community-shop-workshop-shop_item:cheap')).toHaveLength(0);
            // The author button never sits inside another button.
            for (let node = author.parent; node; node = node.parent) expect(node.type).not.toBe('Pressable');
        });

        it('breaks the wallet down by source only where there is something, and opens the gift dialog', () => {
            const pills = (wallet: object) => { const tree = withWorkshop(wallet); return ['royalty', 'bonus', 'received', 'sent'].flatMap((key) => byId(tree, `community-wallet-${key}`).map((n: any) => n.props.label)); };
            expect(pills({})).toEqual([]);
            expect(pills({ bonusPoints: 0, transferInPoints: 0, transferOutPoints: 0 })).toEqual([]);
            expect(pills({ bonusPoints: 500, transferInPoints: 95, transferOutPoints: 100 })).toEqual(['Granted by admins +500', 'Gifts received +95', 'Gifts sent −100']);
            // Points history is always available beside the wallet, even without transfers.
            const plain = withWorkshop();
            expect(byId(plain, 'community-wallet-gift')).toHaveLength(0);
            act(() => byId(plain, 'community-wallet-ledger')[0].props.onPress());
            expect(spies.ledger).toHaveBeenCalledTimes(1);
            state.store = { ...state.store, myHonors: { ...honors(), transferRules: { minAmount: 20, maxAmount: 50000, taxRate: 0.05 } } };
            const gifting = render('shop');
            act(() => byId(gifting, 'community-wallet-gift')[0].props.onPress());
            expect(spies.gift).toHaveBeenCalledTimes(1);
            expect(byId(gifting, 'community-wallet-ledger')).toHaveLength(1);
        });

        it('puts the version chip on workshop cards only', () => {
            const tree = withWorkshop();
            const chips = (id: string) => byId(tree, `community-shop-${id}`)[0].findAllByType('VersionChip');
            expect(chips('shop_item:ws_fox')).toHaveLength(1);
            expect(chips('shop_item:cheap')).toHaveLength(0);
        });

        it('shows creator royalties in the wallet only when there are some', () => {
            expect(byId(withWorkshop(), 'community-wallet-royalty')).toHaveLength(0);
            expect(byId(withWorkshop({ royaltyPoints: 0 }), 'community-wallet-royalty')).toHaveLength(0);
            const pill = byId(withWorkshop({ royaltyPoints: 160 }), 'community-wallet-royalty');
            expect(pill).toHaveLength(1);
            expect(pill[0].props.label).toBe('Creator royalties +160');
        });
    });

    it('offers the personal custom cards under All, Titles, Banners and Bubbles only', () => {
        const tree = render('shop');
        const kinds = () => tree.root.findAll((n: any) => n.type === 'PersonalCustomShop')[0].props.kinds;
        const filter = tree.root.findAll((n: any) => n.type === 'Segmented' && n.props.testID === 'community-shop-filter')[0];
        expect(kinds()).toEqual(['title', 'banner', 'bubble']);
        act(() => filter.props.onChange('bubble'));
        expect(kinds()).toEqual(['bubble']);
        act(() => filter.props.onChange('title'));
        expect(kinds()).toEqual(['title']);
        act(() => filter.props.onChange('banner'));
        expect(kinds()).toEqual(['banner']);
        act(() => filter.props.onChange('frame'));
        expect(kinds()).toEqual([]);
    });

    it('hands the member custom banner its picture in the hero and the banner picker', () => {
        const data: any = honors();
        data.cosmetics = { ...data.cosmetics, bannerId: 'banner:member_custom', bannerAssetUrl: '/mine.png' };
        data.banners = [{ id: 'banner:member_custom', nameZh: 'm', nameEn: 'Mine', unlocked: true, assetUrl: null }];
        data.customSlots = { customBanner: { assetUrl: '/mine.png', updatedAt: 1 }, customTitle: null };
        state.store = { ...state.store, myHonors: data };
        const banners = (tree: any) => tree.root.findAll((n: any) => n.type === 'ProfileBannerArt').map((n: any) => [n.props.bannerId, n.props.assetUrl]);
        expect(banners(render())).toEqual([['banner:member_custom', '/mine.png']]);
        const [hero] = render().root.findAll((n: any) => n.type === 'ProfileBannerArt' && n.props.testID === 'community-hero-banner');
        expect(hero.props.responsive).toEqual({ aspectRatio: 15 / 4 });
        expect(banners(render('badges'))).toEqual([['banner:member_custom', '/mine.png'], ['banner:member_custom', '/mine.png']]);
    });

    it('shows the equipped title in the hero as a plaque, never as bare text', () => {
        const data: any = honors();
        data.cosmetics = { ...data.cosmetics, titleId: 'title:member_custom', title: { id: 'title:member_custom', zh: 'z', en: 'Keyboard bard' } };
        state.store = { ...state.store, myHonors: data };
        const plaque = render().root.findAll((n: any) => n.type === 'HonorTitleBadge');
        expect(plaque.map((n: any) => [n.props.titleId, n.props.label])).toEqual([['title:member_custom', 'Keyboard bard']]);
    });

    it('picks a title by the plaque it will be worn as', async () => {
        const data: any = honors();
        const styled = { id: 'title:custom_sage', zh: 's', en: 'Sage', unlocked: true, palette: 'jade_mist', iconUrl: '/i.png' };
        data.cosmetics = { ...data.cosmetics, titleId: null, title: null };
        data.titles = [styled, { id: 'title:custom_locked', zh: 'l', en: 'Locked', unlocked: false }];
        state.store = { ...state.store, myHonors: data };
        const tree = render('badges');
        const plaques = tree.root.findAll((n: any) => n.type === 'HonorTitleBadge');
        expect(plaques.map((n: any) => [n.props.label, n.props.titleStyle])).toEqual([['Sage', styled]]);
        const choice = tree.root.findAll((n: any) => n.props.testID === 'community-title-title:custom_sage' && typeof n.type === 'string')[0];
        expect(choice.props).toMatchObject({ accessibilityLabel: 'Sage', accessibilityState: { selected: false } });
    });

    it('picks a chat bubble by its sample, or goes back to the base theme', async () => {
        const data: any = honors();
        data.cosmetics = { ...data.cosmetics, bubbleId: 'bubble:shop_aurora_glass' };
        data.bubbles = [
            { id: 'bubble:shop_aurora_glass', nameZh: 'a', nameEn: 'Aurora', unlocked: true },
            { id: 'bubble:member_custom', nameZh: 'm', nameEn: 'Mine', unlocked: true, assetUrl: '/bg.png', stickerAssetUrl: '/st.png', bubbleTint: 'rose', bubbleScrim: 0.6 },
            { id: 'bubble:shop_sakura_ink', nameZh: 's', nameEn: 'Sakura', unlocked: false },
        ];
        state.store = { ...state.store, myHonors: data };
        const tree = render('badges');
        expect(byId(tree, 'community-bubble-picker')).toHaveLength(1);
        expect(byId(tree, 'community-bubble-bubble:shop_sakura_ink')).toHaveLength(0);
        expect(byId(tree, 'community-bubble-bubble:shop_aurora_glass')[0].props.accessibilityState).toEqual({ selected: true });
        expect(byId(tree, 'community-bubble-bubble:member_custom')[0].findByType('BubbleShell' as any).props.bubble).toEqual({ bubbleId: 'bubble:member_custom', assetUrl: '/bg.png', stickerAssetUrl: '/st.png', tint: 'rose', scrim: 0.6 });
        await act(async () => byId(tree, 'community-bubble-bubble:member_custom')[0].props.onPress());
        await act(async () => byId(tree, 'community-bubble-none')[0].props.onPress());
        expect(spies.save.mock.calls).toEqual([[{ bubbleId: 'bubble:member_custom' }], [{ bubbleId: null }]]);
    });

    it('shelves bubbles in the shop and equips one by its bubble id', async () => {
        const data: any = honors();
        data.shopItems = [{ ...frameItem('glass', 10, true), id: 'shop_item:bubble_glass', kind: 'bubble', cosmeticId: 'bubble:shop_aurora_glass' }];
        state.store = { ...state.store, myHonors: data };
        const tree = render('shop');
        expect(byId(tree, 'community-shelf-bubble')).toHaveLength(1);
        await act(async () => byId(tree, 'community-equip-shop_item:bubble_glass')[0].props.onPress());
        expect(spies.save).toHaveBeenCalledWith({ bubbleId: 'bubble:shop_aurora_glass' });
    });

    it('puts the shop studio in the admin tab', () => {
        state.store = { ...state.store, myHonors: honors(true) };
        expect(render('admin').root.findAll((n: any) => n.type === 'AdminSection')[0].findAll((n: any) => n.type === 'AdminShop')).toHaveLength(1);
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
