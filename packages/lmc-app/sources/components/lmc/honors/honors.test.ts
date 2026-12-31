import './bundledImageTestSetup';
import * as React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    member: null as any,
    viewerId: 'me',
    shop: {} as Record<string, any>,
    config: { leaderboardEnabled: true, honorsEnabled: true, pointsShopEnabled: true, holidayFramesEnabled: true, feedbackBoardEnabled: true, communityPlazaEnabled: true },
}));
const workshop = vi.hoisted(() => ({ withdraw: vi.fn(), review: vi.fn(), refresh: vi.fn() }));
const points = vi.hoisted(() => ({ toast: vi.fn(), versions: vi.fn(), rollback: vi.fn(), transfer: vi.fn(), ledger: vi.fn(), refreshDirectory: vi.fn(), store: { myHonors: null, directory: null } as any }));
const spies = vi.hoisted(() => ({ show: vi.fn(), cheer: vi.fn(), patch: vi.fn(), buyTitle: vi.fn(), buyBanner: vi.fn(), buyBubble: vi.fn(), zoomImage: vi.fn(), picked: null as any }));

vi.mock('react-native', () => ({
    ActivityIndicator: 'ActivityIndicator',
    Animated: { Value: class { setValue() {} interpolate() { return '100%'; } }, View: 'AnimatedView', timing: () => ({ start: () => {}, stop: () => {} }) },
    Easing: { linear: (v: number) => v },
    Image: 'Image', TextInput: 'TextInput', View: 'View', ScrollView: 'ScrollView', Platform: { OS: 'web' }, useWindowDimensions: () => ({ width: 390, height: 800 }),
}));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: { dark: false, colors: { surface: 'white', surfaceHigh: 'gainsboro', divider: 'silver', text: 'black', textSecondary: 'gray', textDestructive: 'red' } } }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/ImagePreviewModal', () => ({ openImagePreview: spies.zoomImage }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'en', t: (key: string, params?: object) => key.split('.').pop() + (params ? `:${Object.values(params).join()}` : '') }));
vi.mock('./ShellSkinCreatorDialog', () => ({ openShellSkinCreator: vi.fn() }));
vi.mock('@/modal', () => ({ Modal: { show: spies.show } }));
vi.mock('@/components/ui/tokens', () => ({
    lmcElevation: () => ({}),
    touchSlop: () => 0,
    uiHeight: { sm: 28, md: 32, lg: 44 },
    uiSettingsFont: { meta: { fontSize: 12, lineHeight: 16 } },
    uiDangerSolid: () => ({ bg: 'crimson', fg: 'white', track: 'black', fill: 'white' }),
}));
vi.mock('@/components/ui/BusySlot', () => ({ BusySlot: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../lmcColors', () => ({ lmcColors: () => ({ brand: 'blue', brandInk: 'navy', subtle: 'whitesmoke' }) }));
vi.mock('@/sync/apiLeaderboard', () => ({ toggleLeaderboardCheer: spies.cheer }));
vi.mock('@/sync/apiHonors', async (load) => ({
    ...(await load<typeof import('@/sync/apiHonors')>()),
    resolveHonorBadgeMeta: (id: string) => ({ id, nameZh: id, nameEn: id, icon: 'ribbon', metal: 'gold' }),
    withdrawMyWorkshopItem: workshop.withdraw,
    adminReviewWorkshopItem: workshop.review,
    fetchWorkshopItemVersions: points.versions,
    rollbackWorkshopItem: points.rollback,
    transferHonorPoints: points.transfer,
    fetchHonorPointsLedger: points.ledger,
}));
vi.mock('../settings/settingsPrimitives', () => ({
    SettingsBadge: 'SettingsBadge', SettingsButton: 'SettingsButton', SettingsCard: 'SettingsCard', SettingsSegmentedControl: 'SettingsSegmentedControl',
    useSettingsTokens: () => ({ theme: { colors: { text: 'black', textSecondary: 'gray' } }, tones: { danger: { fg: 'crimson' }, accent: { fg: 'navy', bg: 'aliceblue' }, success: { fg: 'green' } }, radius: { card: 12, control: 8, pill: 999 }, cardBg: 'whitesmoke', border: 'silver', inputBg: 'white' }),
}));
vi.mock('@/sync/apiAccounts', () => ({ accountRequest: vi.fn() }));
vi.mock('../christmasSkinArt', () => ({ resolveSvgFactory: () => (tag: string, props: any, ...children: any[]) => React.createElement(tag, props, ...children) }));
vi.mock('@/sync/useMemberHonors', () => ({
    useCustomShopCosmetic: (id: string | null) => (id ? state.shop[id] ?? null : null),
    useHonorAssetUrl: (url: string | null | undefined) => (url ? `blob:${url}` : null),
    purchaseCustomTitle: spies.buyTitle,
    purchaseCustomBanner: spies.buyBanner,
    purchaseCustomBubble: spies.buyBubble,
    useMemberHonor: () => ({ member: state.member, directory: { viewer: { accountId: state.viewerId } }, communityConfig: state.config }),
    patchHonorDirectoryCheer: spies.patch,
    refreshMyHonors: workshop.refresh,
    refreshHonorDirectory: points.refreshDirectory,
    useHonorDirectory: () => points.store,
}));
vi.mock('../UtilityDialog', () => ({ UtilityDialog: 'UtilityDialog' }));
vi.mock('../Toast', () => ({ showToast: points.toast }));
vi.mock('./shopImagePicker', () => ({ pickShopImage: async (done: (result: unknown) => void) => done(spies.picked) }));
vi.mock('./MemberFramedAvatar', () => ({ MemberFramedAvatar: 'MemberFramedAvatar' }));
vi.mock('../ChristmasAvatarFrame', () => ({ ChristmasAvatarFrame: 'ChristmasAvatarFrame' }));
vi.mock('../NewYearAvatarFrame', () => ({ NewYearAvatarFrame: 'NewYearAvatarFrame' }));
vi.mock('../HolidayAvatarFrame', () => ({ HolidayAvatarFrame: 'HolidayAvatarFrame' }));
vi.mock('../holidaySkinArt', () => ({ isExtendedHolidaySkin: () => false }));
vi.mock('@/components/usage/leaderboard/MemberAvatar', () => ({ MemberAvatar: 'MemberAvatar' }));

import { AVATAR_FRAME_PALETTES, BADGE_CASE_TOKENS, RARE_BADGE_TOKENS } from '@/utils/lmc/honorFramePalettes';
import { HONOR_FRAME_IDS, ILLUSTRATED_SHOP_BUBBLE_IDS, ILLUSTRATED_SHOP_FRAME_IDS, SHOP_BANNER_IDS, SHOP_FRAME_IDS, VECTOR_SHOP_BUBBLE_IDS, VECTOR_SHOP_FRAME_IDS, type VectorShopFrameId } from '@/sync/apiHonors';
import { ILLUSTRATED_BUBBLE_PALETTES } from '@/utils/lmc/honorFramePalettes';
import { AXIS_BADGE_ASSETS, HONOR_BADGE_ASSETS, ILLUSTRATED_BUBBLE_SPECS, ILLUSTRATED_PENDANT_SPECS, illustratedPendantBox, nineSliceWidths, resolveAxisBadgeAsset, resolveHonorBadgeAsset } from './honorIllustratedAssets';
import { illustratedPreviewFit, ShopItemPreview } from './ShopItemPreview';
import { AvatarFrameOverlay } from './AvatarFrameOverlay';
import { HonorAvatarFrame } from './HonorAvatarFrame';
import { honorFrameShapes } from './honorFrameGeometry';
import { HonorBadgePill, HonorBadgeTile } from './HonorBadgePill';
import { HonorMedalArt, medalOutline, medalSilhouette } from './HonorMedalArt';
import { HonorTitleBadge, TITLE_PLAQUE_MOTIFS, titlePlaqueKey } from './HonorTitleBadge';
import { bubbleDraftArt, bubbleDraftFrom } from './BubbleStudio';
import { PersonalCustomShop } from './PersonalCustomShop';
import { UserMessageBubbleShell, bubbleMode, clampBubbleScrim, BUBBLE_INK_CSS } from './UserMessageBubbleShell';
import { BUBBLE_THEME_PALETTES, BUBBLE_TINT_PALETTES, CUSTOM_TITLE_PALETTES, customTitleInk } from '@/utils/lmc/honorFramePalettes';
import { BUBBLE_ACCENT_TINTS, SHOP_BUBBLE_IDS, TITLE_EFFECTS, TITLE_PALETTES } from '@/sync/apiHonors';
import { ProfileBannerArt } from './ProfileBannerArt';
import { ShopRarityPill } from './ShopRarityPill';
import { MemberIdentityChip } from './MemberIdentityChip';
import { MyWorkshopPanel, WorkshopReviewQueue, workshopRoyaltyTerms, workshopTotals } from './WorkshopPanels';
import { honorCopy } from './honorCopy';
import { MemberMiniProfileCard } from './MemberMiniProfileCard';
import { HonorNameBadge, profileFrameRoom, ProfileHero, ProfileHonorBlock } from './LeaderboardHonors';
import { GIFT_CONFIRM_TIMEOUT_MS, giftProblem, parsePoints, PointsLedgerDialog, pointsText, PointsTransferDialog, resolveLedgerRow, wasRefused } from './PointsTransfer';
import { awaitsWorkshopReview, revisionInReview, VersionChip, withWorkshopSnapshot, WorkshopVersionsDialog } from './WorkshopVersions';
import { computePointsTransferTax, DEFAULT_POINTS_TRANSFER_RULES } from '@/sync/apiHonors';

const badge = (id: string, isRare = false) => ({ id, rarityPercent: isRare ? 8 : 60, isRare, note: undefined });
const member = () => ({
    accountId: 'a', displayName: 'Ann', avatarUrl: null, department: null, highestTierLevel: 3, equippedFrameId: 'auto',
    featuredBadge: badge('ach:one', true), showcaseBadges: [badge('ach:one', true), badge('ach:two')],
    equippedTitle: null, equippedBannerId: null, totalUnlockedCount: 4, cheerCount: 2, cheeredByMe: false,
});

function render(element: React.ReactElement) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let tree: any;
    act(() => { tree = create(element); });
    return tree;
}
const byId = (tree: any, testID: string) => tree.root.findAll((n: any) => n.props.testID === testID && typeof n.type === 'string');

beforeEach(() => {
    state.member = member();
    state.viewerId = 'me';
    state.config = { ...state.config, honorsEnabled: true, leaderboardEnabled: true };
    vi.clearAllMocks();
});

describe('honor frame art', () => {
    it('draws every built-in frame and keeps the companion-dot corner clear', () => {
        const ids = Object.keys(AVATAR_FRAME_PALETTES) as Array<keyof typeof AVATAR_FRAME_PALETTES>;
        expect([...ids].sort()).toEqual([...HONOR_FRAME_IDS, ...VECTOR_SHOP_FRAME_IDS].sort());
        expect([...SHOP_FRAME_IDS].sort()).toEqual([...ILLUSTRATED_SHOP_FRAME_IDS, ...VECTOR_SHOP_FRAME_IDS].sort());
        for (const id of ids) {
            const shapes = honorFrameShapes(id);
            expect(shapes.length, id).toBeGreaterThan(1);
            for (const shape of shapes) {
                const points: Array<[number, number]> = shape.kind === 'dot'
                    ? [[shape.cx, shape.cy], [shape.cx + shape.r * 0.7, shape.cy + shape.r * 0.7]]
                    : shape.kind === 'arc' ? arcPoints(shape.d) : pathPoints(shape.d);
                expect(points.flat().every(Number.isFinite), id).toBe(true);
                expect(points.filter(([x, y]) => x > 26 && y > 26), id).toEqual([]);
            }
        }
    });

    it.each(['neko_ears', 'capy_chill', 'pixel_arcade', 'mecha_visor'])('lets %s reach past the avatar circle without leaving the canvas', (name) => {
        const points = honorFrameShapes(`shop:frame_${name}` as VectorShopFrameId).flatMap((shape): Array<[number, number]> =>
            shape.kind === 'dot' ? [[shape.cx, shape.cy]] : shape.kind === 'arc' ? arcPoints(shape.d) : pathPoints(shape.d));
        expect(Math.max(...points.map(([x, y]) => Math.hypot(x - 18, y - 18)))).toBeGreaterThan(24);
        for (const [x, y] of points) for (const value of [x, y]) {
            expect(value).toBeGreaterThanOrEqual(-10);
            expect(value).toBeLessThanOrEqual(46);
        }
    });
});

/** Points along M, L, C, Q and Z commands, so a curve is checked and not only its ends. */
function pathPoints(d: string): Array<[number, number]> {
    const points: Array<[number, number]> = [];
    let from: [number, number] = [0, 0];
    for (const [, command, body] of d.matchAll(/([MLCQZ])([^MLCQZ]*)/g)) {
        const n = (body.match(/-?[\d.]+/g) ?? []).map(Number);
        const size = command === 'C' ? 6 : command === 'Q' ? 4 : 2;
        expect(n.length % size, d).toBe(0);
        for (let i = 0; i < n.length; i += size) {
            const nodes: Array<[number, number]> = [from];
            for (let k = 0; k < size; k += 2) nodes.push([n[i + k], n[i + k + 1]]);
            if (command === 'M') points.push(nodes[1]);
            else for (let t = 0; t <= 1; t += 0.05) {
                let row = nodes;
                while (row.length > 1) row = row.slice(1).map(([x, y], k) => [row[k][0] + (x - row[k][0]) * t, row[k][1] + (y - row[k][1]) * t]);
                points.push(row[0]);
            }
            from = nodes[nodes.length - 1];
        }
    }
    return points;
}

/** Points along an arc path, so the whole stroke is checked and not only its ends. */
function arcPoints(d: string): Array<[number, number]> {
    const [x1, y1, radius, , , large, , x2, y2] = d.slice(1).replace('A', ' ').split(' ').map(Number);
    const from = Math.atan2(y1 - 18, x1 - 18);
    let sweep = (Math.atan2(y2 - 18, x2 - 18) - from + Math.PI * 2) % (Math.PI * 2);
    if (large && sweep < Math.PI) sweep += Math.PI * 2;
    return Array.from({ length: 73 }, (_, i) => {
        const a = from + (sweep * i) / 72;
        return [18 + radius * Math.cos(a), 18 + radius * Math.sin(a)];
    });
}

describe('uploaded cosmetics', () => {
    beforeEach(() => {
        state.shop = {
            'shop:custom_frame_mascot': { assetUrl: '/frame.png', frameScale: 1.5, frameOffsetY: -0.1 },
            'banner:custom_sky': { assetUrl: '/banner.png' },
        };
    });

    it('lays an uploaded frame over the avatar at its saved alignment, out of the way of touches', () => {
        const tree = render(React.createElement(AvatarFrameOverlay, { frameId: 'shop:custom_frame_mascot', outerSize: 40 }));
        const box = byId(tree, 'avatar-frame')[0];
        expect(box.props.pointerEvents).toBe('none');
        expect(box.props.style).toMatchObject({ position: 'absolute', width: 60, height: 60, left: -10, top: -14 });
        expect(tree.root.findByType('Image').props.source).toEqual({ uri: 'blob:/frame.png' });
        act(() => tree.root.findByType('Image').props.onError());
        expect(tree.toJSON()).toBeNull();
    });

    it('prefers unsaved artwork and alignment, and clamps what is out of range', () => {
        const tree = render(React.createElement(AvatarFrameOverlay, {
            frameId: 'shop:custom_frame_mascot', outerSize: 40, previewOverride: { assetSrc: 'data:image/png;base64,AA', frameScale: 9, frameOffsetY: 0.05 },
        }));
        expect(byId(tree, 'avatar-frame')[0].props.style).toMatchObject({ width: 70, left: -15, top: -13 });
        expect(tree.root.findByType('Image').props.source).toEqual({ uri: 'data:image/png;base64,AA' });
    });

    it('covers a banner with the uploaded picture and draws nothing for art it does not know', () => {
        const tree = render(React.createElement(ProfileBannerArt, { bannerId: 'banner:custom_sky', height: 88 }));
        expect(tree.root.findByType('Image').props).toMatchObject({ resizeMode: 'cover', source: { uri: 'blob:/banner.png' } });
        expect(render(React.createElement(AvatarFrameOverlay, { frameId: 'shop:custom_frame_gone', outerSize: 40 })).toJSON()).toBeNull();
        expect(render(React.createElement(ProfileBannerArt, { bannerId: 'banner:shop_future' as any })).toJSON()).toBeNull();
        expect(render(React.createElement(HonorAvatarFrame, { frameId: 'shop:frame_future' as any, outerSize: 40 })).toJSON()).toBeNull();
    });

    it('draws a scene for every built-in banner', () => {
        for (const bannerId of SHOP_BANNER_IDS) {
            const tree = render(React.createElement(ProfileBannerArt, { bannerId }));
            expect(tree.root.findAllByType('path').length, bannerId).toBeGreaterThan(4);
            expect(JSON.stringify(tree.toJSON()), bannerId).not.toMatch(/NaN|undefined/);
        }
    });

    it('tags a card with the admin wording first, then its rarity', () => {
        const label = (item: object, zh = true) => {
            const tree = render(React.createElement(ShopRarityPill, { item, zh }));
            return tree.toJSON() ? tree.root.findByType('Text').props.children : null;
        };
        expect(label({ rarityTag: 'collab', badgeTextZh: '萌宠系列' })).toBe('萌宠系列');
        expect(label({ rarityTag: 'collab', badgeTextZh: null })).toBe('联名限定');
        expect(label({ rarityTag: 'limited' }, false)).toBe('Limited');
        expect(label({})).toBeNull();
    });
});

describe('per-member custom banner', () => {
    it('draws banner:member_custom from the asset URL it is given, on the card and in the ladder', () => {
        const art = render(React.createElement(ProfileBannerArt, { bannerId: 'banner:member_custom', assetUrl: '/mine.png' }));
        expect(art.root.findByType('Image').props).toMatchObject({ resizeMode: 'cover', source: { uri: 'blob:/mine.png' } });
        expect(render(React.createElement(ProfileBannerArt, { bannerId: 'banner:member_custom' })).root.findAllByType('Image')).toHaveLength(0);
        // A stray URL never replaces built-in art.
        expect(render(React.createElement(ProfileBannerArt, { bannerId: 'banner:shop_aurora', assetUrl: '/mine.png' })).root.findAllByType('Image')).toHaveLength(0);
        state.member = { ...member(), equippedBannerId: 'banner:member_custom', equippedBannerAssetUrl: '/mine.png' };
        const card = render(React.createElement(MemberMiniProfileCard, { accountId: 'a', onClose: vi.fn() }));
        expect(card.root.findByType('Image').props.source).toEqual({ uri: 'blob:/mine.png' });
        const ladder = render(React.createElement(ProfileHero, { accountId: 'a', name: 'Ann', level: 2, compact: true, bleed: 12, offset: 4 }));
        expect(ladder.root.findByType('Image').props.source).toEqual({ uri: 'blob:/mine.png' });
    });
});

describe('15:4 banner sizing', () => {
    const sizeOf = (tree: any, testID = 'profile-banner') => {
        const [box] = byId(tree, testID);
        const { width, aspectRatio, height, minHeight, maxHeight } = box.props.style;
        return { width, aspectRatio, height, minHeight, maxHeight };
    };
    // No fixed or clamped height: any of them would slice the picture at some width.
    const whole = { width: '100%', aspectRatio: 15 / 4, height: undefined, minHeight: undefined, maxHeight: undefined };
    const shopBanner = (cosmeticId: string) => ({ kind: 'banner', cosmeticId, assetUrl: '/b.png', nameZh: 'b', nameEn: 'B' }) as any;

    it('keeps the whole picture on the mini card, shop cards and the custom banner preview', () => {
        for (const bannerId of ['banner:member_custom', 'banner:shop_aurora']) {
            state.member = { ...member(), equippedBannerId: bannerId, equippedBannerAssetUrl: '/mine.png' };
            expect(sizeOf(render(React.createElement(MemberMiniProfileCard, { accountId: 'a', onClose: vi.fn() }))), bannerId).toEqual(whole);
        }
        for (const id of ['banner:custom_sky', 'banner:shop_aurora']) {
            expect(sizeOf(render(React.createElement(ShopItemPreview, { item: shopBanner(id), zh: false, name: 'A' }))), id).toEqual(whole);
        }
        const myHonors = { highestTierLevel: 2, wallet: { availablePoints: 0 }, cosmetics: { frameId: 'auto', titleId: null, bannerId: null }, customSlots: { titleCost: 1, bannerCost: 1, titleMinLen: 2, titleMaxLen: 6, customTitle: null, customBanner: { assetUrl: '/mine.png', updatedAt: 1 } } };
        const shop = render(React.createElement(PersonalCustomShop, { kinds: ['banner'], myHonors, zh: false, run: vi.fn(), save: vi.fn(), avatar: { name: 'A' } } as any));
        expect(sizeOf(shop, 'community-custom-banner-art')).toEqual(whole);
    });

    it('keeps list thumbnails a fixed strip', () => {
        const row = render(React.createElement(ShopItemPreview, { item: shopBanner('banner:custom_sky'), zh: false, name: 'A', compact: true }));
        expect(sizeOf(row)).toEqual({ width: '100%', height: 48, aspectRatio: undefined, minHeight: undefined, maxHeight: undefined });
    });

    it('states the size and the safe area in both languages', () => {
        for (const zh of [true, false]) {
            const hint = honorCopy(zh).imageHintBanner;
            for (const part of ['1080×288', '15:4', '4 MB', '65%']) expect(hint).toContain(part);
        }
        expect(honorCopy(true).imageHintBanner).toContain('安全区');
        expect(honorCopy(false).imageHintBanner).toContain('middle 65%');
    });
});

describe('PersonalCustomShop', () => {
    const honors = (points: number, slots: object = {}, cosmetics: object = {}) => ({
        highestTierLevel: 2,
        wallet: { availablePoints: points, earnedPoints: points, spentPoints: 0 },
        cosmetics: { frameId: 'auto', titleId: null, bannerId: null, ...cosmetics },
        customSlots: { titleCost: 1000, bannerCost: 1000, titleMinLen: 2, titleMaxLen: 6, customTitle: null, customBanner: null, ...slots },
    });
    const run = async (action: () => Promise<unknown>) => { try { await action(); } catch { /* the pane shows the error */ } };
    const shop = (myHonors: object, extra: object = {}) => {
        const save = vi.fn().mockResolvedValue(undefined);
        const tree = render(React.createElement(PersonalCustomShop, { kinds: ['title', 'banner'], myHonors, zh: false, run, save, avatar: { name: 'A' }, ...extra } as any));
        return {
            tree,
            save,
            node: (id: string) => byId(tree, id)[0],
            press: (id: string) => act(async () => { await byId(tree, id)[0].props.onPress(); }),
            type: (value: string) => act(async () => byId(tree, 'community-custom-title-input')[0].props.onChangeText(value)),
        };
    };

    beforeEach(() => {
        spies.buyTitle.mockResolvedValue({});
        spies.buyBanner.mockResolvedValue({});
        spies.picked = { mimeType: 'image/png', base64: 'AAAA', src: 'data:image/png;base64,AAAA' };
    });

    it('prices both cards at 1,000 points and asks twice before buying a title', async () => {
        const ui = shop(honors(1500));
        expect(ui.node('community-custom-title-buy').props).toMatchObject({ accessibilityLabel: 'Customize · 1000 pts', disabled: true });
        await ui.type(' N ');
        expect(ui.node('community-custom-title-buy').props.disabled).toBe(true);
        await ui.type('  Hi   yo ');
        expect(ui.node('community-custom-title-preview').props.children).toBe('Hi yo');
        await ui.press('community-custom-title-buy');
        expect(spies.buyTitle).not.toHaveBeenCalled();
        await ui.press('community-custom-title-confirm-cancel');
        expect(byId(ui.tree, 'community-custom-title-confirm')).toHaveLength(0);
        await ui.press('community-custom-title-buy');
        await ui.press('community-custom-title-confirm-buy');
        expect(spies.buyTitle).toHaveBeenCalledWith({ text: 'Hi yo', palette: 'auto', effect: 'none', iconPosition: 'left', keepExistingSticker: false });
        expect(ui.node('community-custom-title-input').props.value).toBe('');
    });

    it('rejects a title that is too long or unchanged', async () => {
        const ui = shop(honors(1500, { customTitle: { text: 'Pilot', updatedAt: 1 } }));
        await ui.type('x'.repeat(7));
        expect(ui.node('community-custom-title-buy').props.disabled).toBe(true);
        await ui.type('Pilot');
        expect(ui.node('community-custom-title-buy').props.disabled).toBe(true);
        expect(ui.node('community-custom-title-count').props.children).toBe('Same as your current custom title');
    });

    it('warns that the single slot is replaced, and keeps the draft when the purchase fails', async () => {
        spies.buyTitle.mockRejectedValue(new Error('refused'));
        const ui = shop(honors(1000, { customTitle: { text: 'Old', updatedAt: 1 } }));
        await ui.type('Fresh');
        expect(ui.node('community-custom-title-buy').props.accessibilityLabel).toBe('Replace · 1000 pts');
        await ui.press('community-custom-title-buy');
        expect(ui.node('community-custom-title-confirm').findByProps({ accessibilityRole: 'alert' }).props.children).toContain('replaces your current one');
        await ui.press('community-custom-title-confirm-buy');
        expect(spies.buyTitle).toHaveBeenCalledTimes(1);
        expect(ui.node('community-custom-title-input').props.value).toBe('Fresh');
    });

    it('restyles the current title without retyping it, and carries its icon over', async () => {
        const customTitle = { text: 'Pilot', palette: 'jade_mist', effect: 'metallic', iconPosition: 'left', iconUrl: '/icon.png', updatedAt: 1 };
        const ui = shop(honors(5000, { customTitle }));
        const ready = () => !ui.node('community-custom-title-buy').props.disabled;
        const buy = async () => { await ui.press('community-custom-title-buy'); await ui.press('community-custom-title-confirm-buy'); };
        expect(ready()).toBe(false);
        expect(ui.node('community-custom-title-count').props.children).toBe('Same as your current custom title');
        // Every part of the look counts as a change, and undoing it counts as none.
        for (const [change, undo] of [['palette-gilded_gold', 'palette-jade_mist'], ['effect-shimmer', 'effect-metallic'], ['icon-right', 'icon-left'], ['icon-clear', 'icon-restore'], ['icon-pick', 'icon-clear']]) {
            await ui.press(`community-custom-title-${change}`);
            expect(ready(), change).toBe(true);
            await ui.press(`community-custom-title-${undo}`);
            expect(ready(), undo).toBe(false);
        }
        await ui.press('community-custom-title-palette-gilded_gold');
        await ui.press('community-custom-title-icon-right');
        await buy();
        expect(spies.buyTitle).toHaveBeenLastCalledWith({ text: 'Pilot', palette: 'gilded_gold', effect: 'metallic', iconPosition: 'right', keepExistingSticker: true });
        await ui.press('community-custom-title-icon-clear');
        await buy();
        expect(spies.buyTitle).toHaveBeenLastCalledWith(expect.objectContaining({ keepExistingSticker: false }));
        expect(spies.buyTitle.mock.lastCall![0]).not.toHaveProperty('stickerImage');
    });

    it('uploads a mini icon with a new title, and previews it before buying', async () => {
        const ui = shop(honors(5000));
        expect(byId(ui.tree, 'community-custom-title-icon-left')).toHaveLength(0);
        spies.picked = 'size';
        await ui.press('community-custom-title-icon-pick');
        expect(ui.node('community-custom-title-icon-error').props.children).toContain('4 MB');
        spies.picked = { mimeType: 'image/webp', base64: 'BBBB', src: 'data:image/webp;base64,BBBB' };
        await ui.press('community-custom-title-icon-pick');
        expect(byId(ui.tree, 'community-custom-title-icon-error')).toHaveLength(0);
        // An icon alone is not a title.
        expect(ui.node('community-custom-title-buy').props.disabled).toBe(true);
        await ui.type('Bard');
        expect(ui.node('community-custom-title-preview-icon').findByType('Image' as any).props.source).toEqual({ uri: 'data:image/webp;base64,BBBB' });
        await ui.press('community-custom-title-buy');
        await ui.press('community-custom-title-confirm-buy');
        expect(spies.buyTitle).toHaveBeenLastCalledWith({ text: 'Bard', palette: 'auto', effect: 'none', iconPosition: 'left', stickerImage: { mimeType: 'image/webp', base64: 'BBBB' }, keepExistingSticker: false });
    });

    it('blocks both purchases when points are short, but still lets an owned slot be equipped for free', async () => {
        const ui = shop(honors(999, { customTitle: { text: 'Old', updatedAt: 1 }, customBanner: { assetUrl: '/mine.png', updatedAt: 1 } }, { titleId: 'title:member_custom' }));
        await ui.type('Fresh');
        await ui.press('community-custom-banner-pick');
        for (const id of ['community-custom-title-buy', 'community-custom-banner-buy']) {
            expect(ui.node(id).props).toMatchObject({ accessibilityLabel: '1 pts short', disabled: true });
        }
        await ui.press('community-custom-title-equip');
        await ui.press('community-custom-banner-equip');
        expect(ui.save.mock.calls).toEqual([[{ titleId: null }], [{ bannerId: 'banner:member_custom' }]]);
        expect(spies.buyTitle).not.toHaveBeenCalled();
        expect(spies.buyBanner).not.toHaveBeenCalled();
    });

    it('previews a picked banner in full, then buys it after a second confirmation', async () => {
        const ui = shop(honors(1000));
        expect(ui.node('community-custom-banner-buy').props.disabled).toBe(true);
        spies.picked = 'size';
        await ui.press('community-custom-banner-pick');
        expect(ui.node('community-custom-banner-error').props.children).toContain('4 MB');
        expect(ui.node('community-custom-banner-buy').props.disabled).toBe(true);
        spies.picked = { mimeType: 'image/png', base64: 'AAAA', src: 'data:image/png;base64,AAAA' };
        await ui.press('community-custom-banner-pick');
        expect(byId(ui.tree, 'community-custom-banner-error')).toHaveLength(0);
        const art = ui.node('community-custom-banner-art');
        expect(art.props.style).toMatchObject({ width: '100%', aspectRatio: 15 / 4 });
        expect(art.findByType('Image').props.source).toEqual({ uri: 'data:image/png;base64,AAAA' });
        await ui.press('community-custom-banner-buy');
        expect(spies.buyBanner).not.toHaveBeenCalled();
        await ui.press('community-custom-banner-confirm-buy');
        expect(spies.buyBanner).toHaveBeenCalledWith({ mimeType: 'image/png', base64: 'AAAA' });
    });

    it('shows only the cards its filter asks for, and nothing on a server without custom slots', () => {
        const titles = shop(honors(1000), { kinds: ['title'] });
        expect(byId(titles.tree, 'community-custom-title')).toHaveLength(1);
        expect(byId(titles.tree, 'community-custom-banner')).toHaveLength(0);
        expect(shop(honors(1000), { kinds: [] }).tree.toJSON()).toBeNull();
        expect(shop({ ...honors(1000), customSlots: undefined }).tree.toJSON()).toBeNull();
    });
});

describe('HonorTitleBadge', () => {
    const MEME_TITLES = [
        'title:shop_meme_banned', 'title:shop_meme_big_fish', 'title:shop_meme_bay_bun', 'title:shop_meme_no_heartburn', 'title:shop_meme_apologies',
        'title:shop_prompt_wizard', 'title:shop_meme_soon', 'title:shop_meme_deepthink', 'title:shop_meme_quota_reset', 'title:shop_coffee_coder',
        'title:shop_night_owl', 'title:shop_pixel_artisan', 'title:shop_bug_hunter', 'title:shop_star_voyager',
    ];

    it('gives every built-in shop title its own plaque and motif', () => {
        const keys = MEME_TITLES.map(titlePlaqueKey);
        expect(keys).not.toContain('plain');
        expect(new Set(keys).size).toBe(MEME_TITLES.length);
        expect(new Set(keys.map((key) => JSON.stringify(TITLE_PLAQUE_MOTIFS[key]))).size).toBe(MEME_TITLES.length);
        expect(keys.slice(0, 9)).toEqual(['banned', 'bigFish', 'bayBun', 'mint', 'apologies', 'correct', 'soon', 'deepThink', 'quota']);
    });

    it('maps custom, achievement, special and tier titles, and falls back to a plain ribbon', () => {
        expect(titlePlaqueKey('title:member_custom')).toBe('custom');
        expect(titlePlaqueKey('title:ach_weeklyChampion')).toBe('achievement');
        expect(titlePlaqueKey('title:special:alpha_pioneer')).toBe('special');
        expect(titlePlaqueKey('title:tier_explorer')).toBe('tier');
        expect(titlePlaqueKey('title:shop_custom_anything')).toBe('plain');
        expect(titlePlaqueKey(null)).toBe('plain');
    });

    it('draws the motif twice around the label and keeps the test id on the text', () => {
        const tree = render(React.createElement(HonorTitleBadge, { titleId: 'title:shop_meme_soon', label: 'Shipping next week', testID: 't' }));
        expect(byId(tree, 't')[0].props.children).toBe('Shipping next week');
        expect(byId(tree, 't-plaque')[0].props.style.borderStyle).toBe('dashed');
        expect(tree.root.findAllByType('svg')).toHaveLength(2);
        expect(tree.root.findAllByType('path')).toHaveLength(TITLE_PLAQUE_MOTIFS.soon.length * 2);
        expect(JSON.stringify(tree.toJSON())).not.toMatch(/NaN|undefined/);
    });

    it('has eight curated palettes whose ink reads at 4.5:1 on both ends, in both themes', () => {
        const lum = (hex: string) => {
            const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const ratio = (a: string, b: string) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
        expect(['auto', ...Object.keys(CUSTOM_TITLE_PALETTES)]).toEqual([...TITLE_PALETTES]);
        for (const [id, schemes] of Object.entries(CUSTOM_TITLE_PALETTES)) for (const scheme of ['light', 'dark'] as const) {
            const ink = schemes[scheme];
            for (const stop of [ink.from, ink.to]) {
                expect(ratio(ink.ink, stop), `${id} ${scheme} ink on ${stop}`).toBeGreaterThanOrEqual(4.5);
                // The rim and the motif stay visible against the plaque.
                expect(ratio(ink.border, stop), `${id} ${scheme} rim on ${stop}`).toBeGreaterThanOrEqual(1.7);
            }
        }
        for (const none of ['auto', null, undefined, 'neon', 'constructor']) expect(customTitleInk(none, 'light')).toBeNull();
    });

    it('wears a picked palette as a plaque and between laurels, and keeps its own colors on auto', () => {
        const style = (props: object, id = 't-plaque') => byId(render(React.createElement(HonorTitleBadge, { titleId: 'title:member_custom', label: 'Bard', testID: 't', ...props } as any)), id)[0].props.style;
        for (const scheme of ['light', 'dark'] as const) {
            const ink = CUSTOM_TITLE_PALETTES.jade_mist[scheme];
            const plaque = style({ titleStyle: { palette: 'jade_mist' }, forceScheme: scheme });
            expect(plaque).toMatchObject({ backgroundColor: ink.from, borderColor: ink.border, minHeight: 22 });
            expect(plaque.backgroundImage).toContain(ink.to);
            const laurel = render(React.createElement(HonorTitleBadge, { titleId: 'title:member_custom', label: 'Bard', testID: 't', variant: 'laurel', titleStyle: { palette: 'jade_mist' }, forceScheme: scheme }));
            expect(byId(laurel, 't')[0].props.style.color).toBe(ink.ink);
            expect(byId(laurel, 't')[0].props.style.textShadow).toContain(ink.accent);
            expect(laurel.root.findAllByType('path').filter((n: any) => n.props.fill === ink.accent)).toHaveLength(2);
        }
        expect(style({ titleStyle: { palette: 'auto' } })).toEqual(style({}));
        expect(style({ titleStyle: { palette: 'from-the-future' } })).toEqual(style({}));
    });

    it('adds a restrained finish without growing the 22px plaque', () => {
        const mount = (effect: string, extra: object = {}) => render(React.createElement(HonorTitleBadge, { titleId: 'title:shop_custom_a', label: 'Bard', testID: 't', titleStyle: { palette: 'gilded_gold', effect }, ...extra } as any));
        const box = (tree: any) => byId(tree, 't-plaque')[0].props;
        const gleams = (tree: any) => tree.root.findAll((n: any) => n.type === 'View' && n.props.dataSet?.yulorTitleGleam !== undefined);
        for (const effect of TITLE_EFFECTS) {
            const tree = mount(effect);
            expect(box(tree).style).toMatchObject({ minHeight: 22, borderWidth: 1, paddingVertical: 0 });
            expect(box(tree).dataSet.yulorTitleEffect).toBe(effect);
            expect(gleams(tree)).toHaveLength(effect === 'shimmer' ? 1 : 0);
        }
        expect(box(mount('none')).style.boxShadow).toBeUndefined();
        expect(box(mount('metallic')).style.boxShadow).toMatch(/^inset 0 1px 0 .*inset 0 -1px 0/);
        expect(box(mount('soft_glow')).style.boxShadow).toMatch(/^0 0 7px color-mix/);
        // Between laurels the gleam runs through the letters instead of over a box.
        const laurel = mount('shimmer', { variant: 'laurel' });
        expect(byId(laurel, 't')[0].props.dataSet).toHaveProperty('yulorTitleInk');
        expect(gleams(laurel)).toHaveLength(0);
    });

    it('stops the shimmer for reduced motion and adds its keyframes once', () => {
        const added: any[] = [];
        vi.stubGlobal('document', { getElementById: (id: string) => added.find((node) => node.id === id) ?? null, createElement: () => ({}), head: { appendChild: (node: any) => added.push(node) } });
        try {
            for (const effect of ['none', 'shimmer', 'shimmer']) render(React.createElement(HonorTitleBadge, { titleId: null, label: 'x', titleStyle: { effect } } as any));
        } finally {
            vi.unstubAllGlobals();
        }
        expect(added).toHaveLength(1);
        const [moving, still] = added[0].textContent.split('@media (prefers-reduced-motion: reduce)');
        expect(moving).toContain('[data-yulor-title-gleam]{animation:yulorTitleGleam');
        expect(still.match(/animation:none/g)).toHaveLength(2);
        expect(still).not.toContain('infinite');
    });

    it('puts a mini icon on the picked side, with the motif in its place until it loads or when it fails', () => {
        for (const [variant, size, edge] of [['plaque', 'sm', 14], ['plaque', 'md', 18], ['laurel', 'md', 20]] as const) for (const side of ['left', 'right'] as const) {
            const tree = render(React.createElement(HonorTitleBadge, { titleId: 'title:member_custom', label: 'Bard', testID: 't', variant, size, titleStyle: { iconUrl: '/v1/lmc/honors/assets/i.png', iconPosition: side } }));
            const box = byId(tree, `t-${variant}`)[0];
            const slot = () => byId(tree, 't-icon')[0];
            const order = box.children.filter((n: any) => ['t', 't-icon'].includes(n.props.testID)).map((n: any) => n.props.testID);
            expect(order).toEqual(side === 'left' ? ['t-icon', 't'] : ['t', 't-icon']);
            expect(slot().props.style).toMatchObject({ width: edge, height: edge });
            const image = () => slot().findAllByType('Image');
            expect(image()[0].props.source).toEqual({ uri: 'blob:/v1/lmc/honors/assets/i.png' });
            expect([slot().findAllByType('svg').length, image()[0].props.style.opacity]).toEqual([1, 0]);
            // The web Image reloads when a handler changes, so a new one per render would loop forever.
            const { onLoad, onError } = image()[0].props;
            act(() => onLoad());
            expect([image()[0].props.onLoad === onLoad, image()[0].props.onError === onError]).toEqual([true, true]);
            expect([slot().findAllByType('svg').length, image()[0].props.style.opacity]).toEqual([0, 1]);
            act(() => image()[0].props.onError());
            expect([slot().findAllByType('svg').length, image().length]).toEqual([1, 0]);
            if (size === 'sm') expect(box.props.style.minHeight).toBe(22);
        }
        // An unsaved picture is shown as it is; anything else must be an asset of this server.
        const src = (iconUrl: string) => byId(render(React.createElement(HonorTitleBadge, { titleId: null, label: 'x', testID: 't', titleStyle: { iconUrl } })), 't-icon')[0].findByType('Image').props.source.uri;
        expect(src('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
        expect(src('blob:here/1')).toBe('blob:here/1');
        expect(src('data:image/svg+xml;base64,AAAA')).toBe('blob:data:image/svg+xml;base64,AAAA');
    });

    it('carries a title’s look to the mini card, the ladder hero, the shop shelf and old versions', () => {
        const look = { palette: 'crimson_ember', effect: 'soft_glow', iconUrl: '/i.png', iconPosition: 'right' } as const;
        state.member = { ...member(), equippedTitle: { id: 'title:member_custom', zh: 'z', en: 'Bard', ...look } };
        const item = { kind: 'title', cosmeticId: 'title:custom_x', nameZh: 'x', nameEn: 'Bard', titlePalette: look.palette, titleEffect: look.effect, stickerAssetUrl: look.iconUrl, titleIconPosition: look.iconPosition } as any;
        const old = withWorkshopSnapshot({ ...item, titlePalette: 'auto', titleEffect: 'none', stickerAssetUrl: null, titleIconPosition: 'left' }, item);
        for (const element of [
            React.createElement(MemberMiniProfileCard, { accountId: 'a', onClose: vi.fn() }),
            React.createElement(ProfileHero, { accountId: 'a', name: 'Ann', level: 3, compact: false, bleed: 20, offset: 72 }),
            React.createElement(ShopItemPreview, { item, zh: false, name: 'A' }),
            React.createElement(ShopItemPreview, { item: old, zh: false, name: 'A', compact: true }),
        ]) {
            const tree = render(element);
            const box = tree.root.findAll((n: any) => n.type === 'View' && n.props.dataSet?.yulorTitleEffect)[0];
            expect(box.props.dataSet.yulorTitleEffect).toBe('soft_glow');
            const slot = tree.root.findAll((n: any) => n.type === 'View' && n.props.dataSet?.yulorTitleIcon);
            expect(slot.map((n: any) => n.props.dataSet.yulorTitleIcon)).toEqual(['right']);
            expect(JSON.stringify(tree.toJSON())).toContain(CUSTOM_TITLE_PALETTES.crimson_ember.light.ink);
        }
    });

    it('shows the equipped title as a plaque on the mini card and between laurels on the ladder profile', () => {
        state.member = { ...member(), equippedTitle: { id: 'title:member_custom', zh: 'z', en: 'Keyboard bard' } };
        const mini = render(React.createElement(MemberMiniProfileCard, { accountId: 'a', onClose: vi.fn() }));
        expect(byId(mini, 'member-mini-title')[0].props.children).toBe('Keyboard bard');
        expect(byId(mini, 'member-mini-title-plaque')).toHaveLength(1);
        const hero = render(React.createElement(ProfileHero, { accountId: 'a', name: 'Ann', level: 3, compact: false, bleed: 20, offset: 72 }));
        expect(byId(hero, 'leaderboard-honor-title')[0].props.children).toBe('Keyboard bard');
        expect(byId(hero, 'leaderboard-honor-title-plaque')).toHaveLength(0);
        // One spray on each side, and no box around the words.
        const wreath = byId(hero, 'leaderboard-honor-title-laurel')[0];
        expect(wreath.findAllByType('svg').map((node: any) => node.props['data-yulor-laurel'])).toEqual(['left', 'right']);
        expect(wreath.props.style).not.toHaveProperty('borderWidth');
        expect(wreath.props.style).not.toHaveProperty('backgroundColor');
        expect(JSON.stringify(hero.toJSON())).not.toMatch(/NaN/);
        state.member = { ...member(), equippedTitle: null };
        expect(byId(render(React.createElement(ProfileHero, { accountId: 'a', name: 'Ann', level: 3, compact: true, bleed: 12, offset: 4 })), 'leaderboard-honor-title')).toHaveLength(0);
    });
});

describe('HonorMedalArt', () => {
    it('gives each category and each special style a different silhouette', () => {
        const shapes = [
            ...['usage', 'knowledge', 'ecosystem', 'prestige'].map((category) => medalSilhouette({ category })),
            ...(['obsidian_gold', 'azure_gold', 'crimson_gold', 'emerald_jade', 'amethyst_prism', 'champagne_gold'] as const).map((style) => medalSilhouette({ style })),
        ];
        expect(new Set(shapes).size).toBe(10);
        // The winged shield shares the shield outline and adds wings; every other outline is unique.
        const outlines = shapes.filter((shape) => shape !== 'wingShield').map((shape) => medalOutline(shape));
        expect(new Set(outlines).size).toBe(9);
        expect(outlines.join(' ')).not.toMatch(/NaN|undefined/);
        expect(medalSilhouette({ category: 'unknown' })).toBe('disc');
    });

    it('sculpts a large medal in layers and keeps a small one to its body', () => {
        const keys = (props: object) => render(React.createElement(HonorMedalArt, props as any)).root.findAllByType('path').map((n: any) => n.props['data-part']);
        const large = keys({ look: { icon: 'trophy', style: 'azure_gold' }, size: 44, isRare: true });
        expect(large).toEqual(['ribbon-a', 'ribbon-b', 'wings', 'body', 'face', 'specular', 'glint']);
        const small = keys({ look: { icon: 'trophy', metal: 'gold', category: 'usage' }, size: 16 });
        expect(small).toEqual(['body', 'face', 'specular']);
        expect(keys({ look: { icon: 'trophy', metal: 'gold' }, size: 44, isRare: true, locked: true })).not.toContain('glint');
    });

    it('shows a lock on a locked custom medal, and puts the medal inside the name pill and the tile', () => {
        const locked = render(React.createElement(HonorMedalArt, { look: { icon: 'trophy', metal: 'gold' }, locked: true }));
        expect(locked.root.findByType('Ionicons' as any).props.name).toBe('lock-closed');
        const pill = render(React.createElement(HonorBadgePill, { look: { icon: 'flame', metal: 'silver', category: 'knowledge' }, label: 'Streak' }));
        expect(pill.root.findByType('svg').props['data-yulor-medal']).toBe('shield');
        const tile = render(React.createElement(HonorBadgeTile, { look: { icon: 'flame', style: 'crimson_gold' }, name: 'Year one', rarityPercent: 5, isRare: true, testID: 'tile' }));
        expect(tile.root.findByType('svg').props['data-yulor-medal']).toBe('rosette');
        expect(tile.root.findAllByType('path').map((n: any) => n.props['data-part'])).toContain('glint');
    });
});

describe('enamel badges', () => {
    const picture = (tree: any) => tree.root.findAllByType('Image').map((node: any) => String(node.props.source));

    it('has artwork for every permanent achievement, both pioneer medals and all six axes', () => {
        expect(Object.keys(HONOR_BADGE_ASSETS)).toHaveLength(14);
        expect(new Set([...Object.values(HONOR_BADGE_ASSETS), ...Object.values(AXIS_BADGE_ASSETS)].map(String)).size).toBe(20);
        expect(String(resolveHonorBadgeAsset('ach:streakFlame'))).toContain('badge-ach-streak-flame.webp');
        expect(String(resolveAxisBadgeAsset('purity'))).toContain('badge-axis-purity.webp');
        for (const id of [null, undefined, '', 'special:custom', 'toString', '__proto__']) {
            expect(resolveHonorBadgeAsset(id)).toBeNull();
            expect(resolveAxisBadgeAsset(id)).toBeNull();
        }
    });

    it('draws a bundled badge from its artwork, and a custom medal or a broken picture as sculpted metal', () => {
        const look = { id: 'ach:breakout', icon: 'rocket', metal: 'gold' } as const;
        const tree = render(React.createElement(HonorMedalArt, { look, size: 44 }));
        expect(picture(tree)).toEqual([expect.stringContaining('badge-ach-breakout.webp')]);
        expect(tree.root.findAllByType('path')).toHaveLength(0);
        act(() => tree.root.findByType('Image').props.onError());
        expect(tree.root.findAllByType('Image')).toHaveLength(0);
        expect(tree.root.findAllByType('path').length).toBeGreaterThan(0);
        expect(render(React.createElement(HonorMedalArt, { look: { ...look, id: 'special:custom' } })).root.findAllByType('Image')).toHaveLength(0);
        expect(picture(render(React.createElement(HonorBadgePill, { look, label: 'Breakout' })))).toHaveLength(1);
    });

    it('engraves a locked badge in grey, without a padlock, in every place that shows one', () => {
        const look = { id: 'ach:breakout', icon: 'rocket', metal: 'gold' } as const;
        for (const element of [
            React.createElement(HonorMedalArt, { look, size: 72, locked: true }),
            React.createElement(HonorBadgeTile, { look, name: 'Breakout', rarityPercent: 3, isRare: true, locked: true }),
            React.createElement(HonorBadgeTile, { look, name: 'Breakout', rarityPercent: 3, locked: true, variant: 'row' }),
        ]) {
            const tree = render(element);
            expect(picture(tree)).toHaveLength(1);
            expect(tree.root.findAllByType('Ionicons' as any)).toHaveLength(0);
            const style = Object.assign({}, ...[tree.root.findByType('Image').parent.props.style].flat(3).filter(Boolean));
            expect(style).toMatchObject({ opacity: 0.45, filter: expect.stringContaining('grayscale(1)') });
        }
    });

    it('stands the badge in a square case with its tag on the rim, lit gold only when rare and earned', () => {
        const look = { id: 'ach:breakout', icon: 'rocket', metal: 'gold' } as const;
        const well = (props: object) => byId(render(React.createElement(HonorBadgeTile, { look, name: 'Breakout', rarityPercent: 3, testID: 'tile', ...props } as any)), 'case-tile')[0];
        const rare = well({ isRare: true });
        expect(rare.props.style).toMatchObject({ aspectRatio: 1, borderColor: RARE_BADGE_TOKENS.light.rim });
        expect(rare.findAllByType('Text').map((node: any) => node.props.children)).toEqual(['3%']);
        expect(rare.findByType('Image').props.style).toEqual({ width: 72, height: 72 });
        expect(well({ isRare: true, locked: true }).props.style.borderColor).toBe(BADGE_CASE_TOKENS.light.rim);
        expect(byId(render(React.createElement(HonorBadgeTile, { look, name: 'Breakout', rarityPercent: 3, testID: 'tile', variant: 'row' })), 'case-tile')).toHaveLength(0);
    });
});

describe('illustrated avatar pendants', () => {
    it.each([...ILLUSTRATED_SHOP_FRAME_IDS])('draws %s whole, at its own scale, without taking touches', (frameId) => {
        expect(Object.keys(ILLUSTRATED_PENDANT_SPECS).sort()).toEqual([...ILLUSTRATED_SHOP_FRAME_IDS].sort());
        for (const outerSize of [26, 32, 72]) {
            const tree = render(React.createElement(HonorAvatarFrame, { frameId, outerSize, testID: 'pendant' }));
            const box = illustratedPendantBox(frameId, outerSize);
            const node = byId(tree, 'pendant')[0];
            expect(node.props.pointerEvents).toBe('none');
            expect(node.props.style).toEqual({ position: 'absolute', left: box.left, top: box.top, width: box.size, height: box.size, zIndex: 2 });
            expect(node.props.style.overflow).toBeUndefined();
            const image = tree.root.findByType('Image');
            // The picture fills its own box and is contained in it: nothing is cropped.
            expect(image.props.resizeMode).toBe('contain');
            expect(image.props.style).toEqual({ width: box.size, height: box.size });
            expect(image.props.source).toBe(ILLUSTRATED_PENDANT_SPECS[frameId].source);
        }
    });

    it('hides a pendant whose picture fails to load', () => {
        const tree = render(React.createElement(HonorAvatarFrame, { frameId: 'shop:frame_qq_frog_slacking', outerSize: 32 }));
        act(() => { tree.root.findByType('Image').props.onError(); });
        expect(tree.toJSON()).toBeNull();
    });

    it.each([...ILLUSTRATED_SHOP_FRAME_IDS])('fits %s inside a shop tile and a list thumbnail', (frameId) => {
        for (const [height, preferred] of [[136, 72], [60, 32], [72, 48]]) {
            const fit = illustratedPreviewFit(frameId, height, preferred);
            const box = illustratedPendantBox(frameId, fit.size);
            // The avatar is centred in the tile, then moved by `shift`.
            const top = (height - fit.size) / 2 + fit.shift + box.top;
            expect(fit.size).toBeGreaterThanOrEqual(12);
            expect(top, `${frameId} top in ${height}`).toBeGreaterThanOrEqual(0);
            expect(top + box.size, `${frameId} bottom in ${height}`).toBeLessThanOrEqual(height);
        }
    });
});

describe('UserMessageBubbleShell', () => {
    const shell = (props: object) => render(React.createElement(UserMessageBubbleShell, { testID: 'b', ...props } as any, React.createElement('Text', null, 'hi')));
    const flat = (tree: any) => Object.assign({}, ...[byId(tree, 'b')[0].props.style].flat(3).filter(Boolean));

    it('has a readable palette for every shop skin and every tint, in both themes', () => {
        // WCAG AA for body text: 4.5:1 between the prose color and the surface it sits on.
        const lum = (hex: string) => {
            const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const ratio = (a: string, b: string) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
        const rgbHex = (rgb: string) => `#${rgb.split(',').map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`;
        expect(Object.keys(BUBBLE_THEME_PALETTES).sort()).toEqual([...VECTOR_SHOP_BUBBLE_IDS].sort());
        expect(Object.keys(ILLUSTRATED_BUBBLE_PALETTES).sort()).toEqual([...ILLUSTRATED_SHOP_BUBBLE_IDS].sort());
        expect([...SHOP_BUBBLE_IDS].sort()).toEqual([...ILLUSTRATED_SHOP_BUBBLE_IDS, ...VECTOR_SHOP_BUBBLE_IDS].sort());
        for (const [id, schemes] of Object.entries(ILLUSTRATED_BUBBLE_PALETTES)) for (const scheme of ['light', 'dark'] as const) {
            expect(ratio(schemes[scheme].proseText, schemes[scheme].bg), `${id} ${scheme} text`).toBeGreaterThanOrEqual(4.5);
            expect(ratio(schemes[scheme].proseAccent, schemes[scheme].bg), `${id} ${scheme} link`).toBeGreaterThanOrEqual(4.5);
        }
        for (const [id, schemes] of Object.entries(BUBBLE_THEME_PALETTES)) for (const scheme of ['light', 'dark'] as const) {
            expect(ratio(schemes[scheme].proseText, schemes[scheme].bg), `${id} ${scheme} text`).toBeGreaterThanOrEqual(4.5);
            expect(ratio(schemes[scheme].proseAccent, schemes[scheme].bg), `${id} ${scheme} link`).toBeGreaterThanOrEqual(4.5);
        }
        for (const [id, schemes] of Object.entries(BUBBLE_TINT_PALETTES)) for (const scheme of ['light', 'dark'] as const) {
            expect(ratio(schemes[scheme].proseText, rgbHex(schemes[scheme].scrimRgb)), `${id} ${scheme} text`).toBeGreaterThanOrEqual(4.5);
            expect(ratio(schemes[scheme].proseAccent, rgbHex(schemes[scheme].scrimRgb)), `${id} ${scheme} link`).toBeGreaterThanOrEqual(4.5);
        }
    });

    it.each([
        'bubble:shop_stretch_orange_cat',
        'bubble:shop_stretch_siamese_cat',
        'bubble:shop_stretch_grey_tabby_cat',
        'bubble:shop_stretch_cream_orange_cat',
        'bubble:shop_stretch_tuxedo_cat',
    ] as const)('stretches %s as a seam-free nine-slice canvas around the text', (bubbleId) => {
        const spec = ILLUSTRATED_BUBBLE_SPECS[bubbleId];
        if (spec.kind !== 'nine-slice') throw new Error('expected a nine-slice bubble');
        for (const compact of [false, true]) {
            // The caller's outline must lose: a radius, border or clip would cut the cat.
            const tree = shell({ bubble: { bubbleId }, compact, style: { borderRadius: 16, borderWidth: 1, overflow: 'hidden', paddingHorizontal: 14, paddingVertical: 9 } });
            const style = flat(tree);
            const w = nineSliceWidths(spec, compact);
            expect(style).toMatchObject({
                position: 'relative',
                paddingTop: w.top, paddingRight: w.right, paddingBottom: w.bottom, paddingLeft: w.left,
                backgroundColor: 'transparent', borderRadius: 0, overflow: 'visible',
                minWidth: compact ? spec.compactMinWidth : spec.minWidth,
            });
            expect(style.borderImageSource).toBeUndefined();
            const canvas = tree.root.findByType('canvas');
            expect(canvas.props['data-yulor-nine-slice']).toBe('true');
            expect(canvas.props['data-yulor-nine-slice-uri']).toBeTruthy();
            const margin = compact ? spec.compactTextMargin : spec.textMargin;
            const inner = byId(tree, 'b')[0].children[1];
            expect(inner.props.style).toMatchObject({ position: 'relative', zIndex: 1, marginTop: margin.top, marginRight: margin.right, marginBottom: margin.bottom, marginLeft: margin.left });
            expect(byId(tree, 'b')[0].props.dataSet.yulorBubble).toBe(bubbleId);
        }
        // The dark theme has its own artwork.
        const dark = shell({ bubble: { bubbleId }, forceScheme: 'dark' }).root.findByType('canvas').props['data-yulor-nine-slice-uri'];
        expect(dark).not.toBe(shell({ bubble: { bubbleId }, forceScheme: 'light' }).root.findByType('canvas').props['data-yulor-nine-slice-uri']);
    });

    it('frames the rival cats bubble with four corner stickers that sit outside the card and take no touches', () => {
        const bubbleId = 'bubble:shop_rival_cats';
        const spec = ILLUSTRATED_BUBBLE_SPECS[bubbleId];
        if (spec.kind !== 'four-corner') throw new Error('expected a four-corner bubble');
        for (const compact of [false, true]) {
            const tree = shell({ bubble: { bubbleId }, compact, style: { borderRadius: 16, overflow: 'hidden' } });
            const colors = ILLUSTRATED_BUBBLE_PALETTES[bubbleId].light;
            expect(flat(tree)).toMatchObject({ backgroundColor: colors.bg, borderColor: colors.border, overflow: 'visible', borderRadius: compact ? spec.compactBorderRadius : spec.borderRadius });
            const margin = compact ? spec.compactOuterMargin : spec.outerMargin;
            expect(Object.assign({}, ...byId(tree, 'b-outer')[0].props.style)).toMatchObject({ overflow: 'visible', marginTop: margin.top, marginRight: margin.right, marginBottom: margin.bottom, marginLeft: margin.left });
            const stickers = tree.root.findAllByType('Image');
            expect(stickers).toHaveLength(4);
            for (const sticker of stickers) {
                expect(sticker.props.style).toMatchObject({ position: 'absolute', zIndex: 4, pointerEvents: 'none' });
                expect(sticker.props.resizeMode).toBe('contain');
            }
            expect(stickers.map((n: any) => n.props.style.width)).toEqual((['tl', 'tr', 'bl', 'br'] as const).map((key) => (compact ? spec.corners[key].compactSize : spec.corners[key].size)));
        }
        // A sticker that fails to load disappears and leaves the card.
        const tree = shell({ bubble: { bubbleId } });
        act(() => { tree.root.findAllByType('Image')[0].props.onError(); });
        expect(tree.root.findAllByType('Image')).toHaveLength(3);
    });

    it('gives illustrated bubbles their own ink, since the artwork is light in both themes', () => {
        for (const bubbleId of ILLUSTRATED_SHOP_BUBBLE_IDS) for (const forceScheme of ['light', 'dark'] as const) {
            expect(byId(shell({ bubble: { bubbleId }, forceScheme }), 'b')[0].props.dataSet).toMatchObject({ yulorBubble: bubbleId, yulorBubbleInk: 'true' });
        }
        expect(byId(shell({ bubble: { bubbleId: 'bubble:shop_aurora_glass' } }), 'b')[0].props.dataSet.yulorBubbleInk).toBeUndefined();
        expect(byId(shell({ baseTheme: 'blue' }), 'b')[0].props.dataSet.yulorBubbleInk).toBeUndefined();
        // Body text takes the bubble's text color and links its accent; a link is never swept up as body text.
        expect(BUBBLE_INK_CSS).toContain('color: var(--lmc-prose-text) !important');
        expect(BUBBLE_INK_CSS).toContain('color: var(--lmc-prose-accent) !important');
        expect(BUBBLE_INK_CSS).toContain(':not([data-lmc-link="true"])');
    });

    it('draws a built-in skin with its gradient and a corner ornament that takes no touches', () => {
        for (const bubbleId of VECTOR_SHOP_BUBBLE_IDS) {
            const tree = shell({ bubble: { bubbleId } });
            const colors = BUBBLE_THEME_PALETTES[bubbleId].light;
            expect(flat(tree), bubbleId).toMatchObject({ backgroundColor: colors.bg, borderColor: colors.border, backgroundImage: colors.gradient });
            expect(tree.root.findByType('svg').parent.props.pointerEvents, bubbleId).toBe('none');
            expect(byId(tree, 'b')[0].props.dataSet.yulorBubble).toBe(bubbleId);
        }
        expect(flat(shell({ bubble: { bubbleId: 'bubble:shop_cyber_grid' }, forceScheme: 'dark' })).backgroundColor).toBe(BUBBLE_THEME_PALETTES['bubble:shop_cyber_grid'].dark.bg);
    });

    it('covers uploaded artwork with a clamped scrim and hides a sticker that fails', () => {
        const tree = shell({ bubble: { bubbleId: 'bubble:member_custom', assetUrl: '/bg.png', stickerAssetUrl: '/st.png', tint: 'rose', scrim: 0.2 } });
        const images = () => tree.root.findAllByType('Image');
        expect(images().map((n: any) => [n.props.source.uri, n.props.resizeMode])).toEqual([['blob:/bg.png', 'cover'], ['blob:/st.png', 'contain']]);
        expect(byId(tree, 'b-scrim')[0].props.style.backgroundColor).toBe(`rgba(${BUBBLE_TINT_PALETTES.rose.light.scrimRgb}, 0.45)`);
        expect(flat(tree).borderColor).toBe(BUBBLE_TINT_PALETTES.rose.light.border);
        act(() => images()[1].props.onError());
        expect(images()).toHaveLength(1);
        expect([clampBubbleScrim(2), clampBubbleScrim(null), clampBubbleScrim(0.6)]).toEqual([0.92, 0.72, 0.6]);
    });

    it('previews unsaved artwork, and reads a shop upload from its shop item', () => {
        const preview = shell({ previewOverride: { assetUrl: 'data:bg', stickerUrl: null, tint: 'blue', scrim: 0.8 } });
        expect(preview.root.findAllByType('Image').map((n: any) => n.props.source.uri)).toEqual(['data:bg']);
        expect(bubbleMode(null, { tint: 'blue' })).toBe('image');
        state.shop = { 'bubble:custom_glow': { assetUrl: '/glow.png', bubbleTint: 'amber', bubbleScrim: 0.9 } };
        const item = shell({ bubble: { bubbleId: 'bubble:custom_glow' } });
        expect(item.root.findByType('Image').props.source.uri).toBe('blob:/glow.png');
        expect(byId(item, 'b-scrim')[0].props.style.backgroundColor).toContain(', 0.9)');
        state.shop = {};
    });

    it('draws all ten free base themes, with even borders and blur for glass', () => {
        for (const id of ['gray', 'blue', 'green', 'purple', 'rose', 'sand', 'accent', 'glass', 'terminal', 'paper']) {
            const tree = shell({ baseTheme: id, accent: 'green' });
            expect(byId(tree, 'b')[0].props.dataSet.yulorBubble, id).toBe(id);
            expect(flat(tree).backgroundColor, id).toBeTruthy();
        }
        const terminal = flat(shell({ baseTheme: 'terminal' }));
        expect(terminal.borderRadius).toBe(10);
        expect(terminal).not.toHaveProperty('borderLeftWidth');
        expect(terminal).not.toHaveProperty('borderLeftColor');
        expect(flat(shell({ baseTheme: 'glass' })).backdropFilter).toBe('blur(14px)');
        expect(bubbleMode(null)).toBe('base');
        expect(bubbleMode({ bubbleId: 'bubble:shop_sakura_ink' })).toBe('skin');
        // Caller data and style survive, and compact drops the shadow.
        const kept = render(React.createElement(UserMessageBubbleShell, { testID: 'b', baseTheme: 'accent', compact: true, dataSet: { lmcPromptBubble: 'true' }, style: { marginBottom: 4 } } as any));
        expect(byId(kept, 'b')[0].props.dataSet).toMatchObject({ lmcPromptBubble: 'true', yulorBubble: 'accent' });
        expect(flat(kept).marginBottom).toBe(4);
        expect(flat(kept).boxShadow).toBeUndefined();
    });
});

describe('custom bubble drafts', () => {
    const picked = { mimeType: 'image/png' as const, base64: 'AAAA', src: 'data:image/png;base64,AAAA' };

    it('needs a background or a sticker, new or kept', () => {
        const fresh = bubbleDraftFrom(null);
        expect(fresh).toMatchObject({ tint: 'auto', scrim: 0.72, keepBackground: true, keepSticker: true });
        expect(bubbleDraftArt(fresh, null)).toMatchObject({ any: false, changed: false });
        expect(bubbleDraftArt({ ...fresh, sticker: picked }, null)).toMatchObject({ background: false, sticker: true, any: true, changed: true });
        const existing = { assetUrl: '/bg.png', stickerAssetUrl: null, tint: 'rose' as const, scrim: 0.6 };
        const saved = bubbleDraftFrom(existing);
        expect(bubbleDraftArt(saved, existing)).toMatchObject({ any: true, changed: false });
        expect(bubbleDraftArt({ ...saved, keepBackground: false }, existing)).toMatchObject({ any: false, changed: true });
        expect(bubbleDraftArt({ ...saved, scrim: 0.7 }, existing).changed).toBe(true);
    });
});

describe('the personal custom bubble card', () => {
    const honors = (points: number, customBubble: object | null = null, cosmetics: object = {}) => ({
        highestTierLevel: 2,
        wallet: { availablePoints: points, earnedPoints: points, spentPoints: 0 },
        cosmetics: { frameId: 'auto', titleId: null, bannerId: null, bubbleId: null, ...cosmetics },
        customSlots: { titleCost: 1000, bannerCost: 1000, bubbleCost: 1000, titleMinLen: 2, titleMaxLen: 16, customTitle: null, customBanner: null, customBubble },
    });
    const card = (myHonors: object) => {
        const save = vi.fn().mockResolvedValue(undefined);
        const run = async (action: () => Promise<unknown>) => { try { await action(); } catch { /* shown by the pane */ } };
        const tree = render(React.createElement(PersonalCustomShop, { kinds: ['bubble'], myHonors, zh: false, run, save, avatar: { name: 'A' } } as any));
        return { tree, save, node: (id: string) => byId(tree, id)[0], press: (id: string) => act(async () => { await byId(tree, id)[0].props.onPress(); }) };
    };
    const sticker = { mimeType: 'image/png', base64: 'AAAA', src: 'data:image/png;base64,AAAA' };

    beforeEach(() => { spies.buyBubble.mockReset().mockResolvedValue({}); });

    it('buys a sticker-only bubble for 1,000 points after a second confirmation', async () => {
        spies.picked = sticker;
        const ui = card(honors(1000));
        expect(ui.node('personal-custom-bubble-buy').props).toMatchObject({ accessibilityLabel: 'Customize · 1000 pts', disabled: true });
        await ui.press('personal-custom-bubble-sticker-pick');
        await ui.press('personal-custom-bubble-tint-rose');
        await ui.press('personal-custom-bubble-scrim-less');
        expect(ui.node('personal-custom-bubble-scrim-value').props.children).toBe('67%');
        await ui.press('personal-custom-bubble-buy');
        expect(spies.buyBubble).not.toHaveBeenCalled();
        await ui.press('personal-custom-bubble-confirm-buy');
        expect(spies.buyBubble).toHaveBeenCalledWith({ stickerImage: { mimeType: 'image/png', base64: 'AAAA' }, keepExistingBackground: true, keepExistingSticker: false, tint: 'rose', scrim: 0.67 });
    });

    it('keeps or drops saved artwork on replace, and equips for free', async () => {
        const current = { assetUrl: '/bg.png', stickerAssetUrl: '/st.png', tint: 'blue', scrim: 0.8, updatedAt: 1 };
        const ui = card(honors(999, current));
        expect(ui.node('personal-custom-bubble-buy').props).toMatchObject({ accessibilityLabel: '1 pts short', disabled: true });
        await ui.press('personal-custom-bubble-equip');
        expect(ui.save).toHaveBeenCalledWith({ bubbleId: 'bubble:member_custom' });
        const rich = card(honors(2000, current, { bubbleId: 'bubble:member_custom' }));
        await rich.press('personal-custom-bubble-sticker-keep');
        expect(rich.node('personal-custom-bubble-buy').props.accessibilityLabel).toBe('Replace · 1000 pts');
        await rich.press('personal-custom-bubble-buy');
        await rich.press('personal-custom-bubble-confirm-buy');
        expect(spies.buyBubble).toHaveBeenCalledWith({ keepExistingBackground: true, keepExistingSticker: false, tint: 'blue', scrim: 0.8 });
        await rich.press('personal-custom-bubble-equip');
        expect(rich.save).toHaveBeenCalledWith({ bubbleId: null });
    });
});

describe('MemberIdentityChip', () => {
    it('shows one featured badge and opens the profile card', () => {
        const tree = render(React.createElement(MemberIdentityChip, { accountId: 'a', name: 'Ann' }));
        expect(byId(tree, 'honor-badge-pill')).toHaveLength(1);
        const chip = byId(tree, 'member-identity-chip')[0];
        const stopPropagation = vi.fn();
        act(() => chip.props.onPress({ stopPropagation }));
        expect(stopPropagation).toHaveBeenCalled();
        expect(spies.show).toHaveBeenCalledWith(expect.objectContaining({ props: { accountId: 'a' } }));
    });

    it('degrades to plain avatar and name with honors off', () => {
        state.member = null;
        state.config = { ...state.config, honorsEnabled: false };
        const tree = render(React.createElement(MemberIdentityChip, { accountId: 'a', name: 'Ann' }));
        expect(byId(tree, 'honor-badge-pill')).toHaveLength(0);
        expect(byId(tree, 'member-identity-chip')[0].type).toBe('View');
    });
});

describe('MemberMiniProfileCard', () => {
    it('cheers once for the week and patches the directory', async () => {
        spies.cheer.mockResolvedValue({ cheeredByMe: true, cheerCount: 3 });
        const tree = render(React.createElement(MemberMiniProfileCard, { accountId: 'a', onClose: vi.fn() }));
        await act(async () => byId(tree, 'member-mini-cheer')[0].props.onPress());
        expect(spies.cheer).toHaveBeenCalledWith({ targetAccountId: 'a', period: 'all' });
        expect(spies.patch).toHaveBeenCalledWith('a', true, 3);
    });

    it('cannot cheer yourself, and hides ladder actions without a leaderboard', () => {
        state.viewerId = 'a';
        const own = render(React.createElement(MemberMiniProfileCard, { accountId: 'a', onClose: vi.fn() }));
        expect(byId(own, 'member-mini-cheer')[0].props.disabled).toBe(true);
        state.config = { ...state.config, leaderboardEnabled: false };
        const off = render(React.createElement(MemberMiniProfileCard, { accountId: 'a', onClose: vi.fn() }));
        expect(byId(off, 'member-mini-cheer')).toHaveLength(0);
        expect(byId(off, 'member-mini-ladder')).toHaveLength(0);
    });
});

describe('ProfileHonorBlock', () => {
    it('opens the shop or wardrobe in place on your own profile only', () => {
        const open = vi.fn();
        const mine = render(React.createElement(ProfileHonorBlock, { accountId: 'a', isMe: true, onOpenCommunity: open }));
        act(() => byId(mine, 'leaderboard-honor-shop')[0].props.onPress());
        act(() => byId(mine, 'leaderboard-honor-customize')[0].props.onPress());
        expect(open.mock.calls).toEqual([['shop'], ['wardrobe']]);
        const other = render(React.createElement(ProfileHonorBlock, { accountId: 'a', isMe: false, onOpenCommunity: open }));
        expect(byId(other, 'leaderboard-honor-shop')).toHaveLength(0);
        expect(byId(other, 'leaderboard-honor-customize')).toHaveLength(0);
        state.config = { ...state.config, pointsShopEnabled: false };
        const noShop = render(React.createElement(ProfileHonorBlock, { accountId: 'a', isMe: true, onOpenCommunity: open }));
        expect(byId(noShop, 'leaderboard-honor-shop')).toHaveLength(0);
        expect(byId(noShop, 'leaderboard-honor-customize')).toHaveLength(1);
        state.config = { ...state.config, pointsShopEnabled: true };
    });
});

describe('Creative Workshop panels', () => {
    const made = (id: string, extra: Record<string, unknown> = {}) => ({
        id: `shop_item:ws_${id}`, kind: 'frame', cost: 300, nameZh: id, nameEn: id, descriptionZh: '', descriptionEn: '', cosmeticId: `shop:custom_frame_ws_${id}`,
        custom: true, source: 'workshop', reviewStatus: 'published', royaltyRate: 0.2, royaltyPerSale: 60, salesCount: 0, totalRoyaltyPaid: 0, ...extra,
    });
    const rules = { royaltyRate: 0.2, pricing: { frame: { cost: 300, royaltyPerSale: 60 }, banner: { cost: 300, royaltyPerSale: 60 }, title: { cost: 300, royaltyPerSale: 60 }, bubble: { cost: 500, royaltyPerSale: 100 } } };
    const copy = honorCopy(false);
    const text = (node: any) => [node.props.children].flat().join('');

    beforeEach(() => {
        workshop.withdraw.mockResolvedValue({ success: true });
        workshop.review.mockResolvedValue({ success: true });
        workshop.refresh.mockResolvedValue(null);
    });

    it('reads the royalty terms from the server rules, and falls back to 20% of 300 and 500', () => {
        expect(workshopRoyaltyTerms(null)).toEqual({ percent: 20, royalties: [60, 100] });
        expect(workshopRoyaltyTerms(rules as any)).toEqual({ percent: 20, royalties: [60, 100] });
        expect(workshopRoyaltyTerms({ ...rules, royaltyRate: 0.25, pricing: { ...rules.pricing, bubble: { cost: 800, royaltyPerSale: 200 } } } as any)).toEqual({ percent: 25, royalties: [60, 200] });
        expect(workshopTotals([made('a', { salesCount: 3, totalRoyaltyPaid: 180 }), made('b', { salesCount: 1, totalRoyaltyPaid: 100 }), made('c')] as any)).toEqual({ sales: 4, royalty: 280 });
    });

    describe('My Workshop', () => {
        const mount = (items: unknown[], extra: Record<string, unknown> = {}) => {
            const run = vi.fn(async (action: () => Promise<unknown>) => { await action(); });
            const myHonors = { highestTierLevel: 2, wallet: { earnedPoints: 500, spentPoints: 0, availablePoints: 500, royaltyPoints: 220 }, myWorkshopItems: items, workshopRules: rules, ...extra };
            const tree = render(React.createElement(MyWorkshopPanel, { myHonors, copy, zh: false, run, avatar: { name: 'A' } } as any));
            return { tree, run };
        };

        it('explains how to submit, and totals royalties and sales', () => {
            const { tree } = mount([made('fox', { salesCount: 3, totalRoyaltyPaid: 180 }), made('owl', { salesCount: 1, totalRoyaltyPaid: 60 })]);
            const guide = text(byId(tree, 'community-my-workshop-guide')[0]);
            expect(guide).toContain('Ask Yulor in chat');
            expect(guide).toContain('20%');
            expect(guide).toContain('60 / 100 pts');
            expect(guide).toContain('no effect on leaderboard rank');
            // The wallet is the ledger for royalties; sales are summed from the items.
            expect(text(byId(tree, 'community-my-workshop-royalty')[0])).toBe('220');
            expect(text(byId(tree, 'community-my-workshop-sales')[0])).toBe('4');
            expect(tree.root.findAllByType('MemberFramedAvatar').length).toBeGreaterThan(0);
        });

        it('shows each submission with its review state, the rejection reason, and sales once published', () => {
            const { tree } = mount([
                made('fox', { salesCount: 3, totalRoyaltyPaid: 180 }),
                made('owl', { reviewStatus: 'pending' }),
                made('bat', { reviewStatus: 'rejected', rejectionNote: 'Too close to a brand logo' }),
            ]);
            const status = (id: string) => byId(tree, `community-my-workshop-status-shop_item:ws_${id}`)[0].props;
            expect(status('fox')).toMatchObject({ tone: 'success', label: 'Published' });
            expect(status('owl')).toMatchObject({ tone: 'warning', label: 'In review' });
            expect(status('bat')).toMatchObject({ tone: 'danger', label: 'Rejected' });
            expect(text(byId(tree, 'community-my-workshop-note-shop_item:ws_bat')[0])).toBe('Reason: Too close to a brand logo');
            expect(byId(tree, 'community-my-workshop-note-shop_item:ws_fox')).toHaveLength(0);
            const row = (id: string) => byId(tree, `community-my-workshop-shop_item:ws_${id}`)[0].findAllByType('Text').map(text).join(' | ');
            expect(row('fox')).toContain('3 sold · +180 royalties');
            expect(row('owl')).not.toContain('sold');
            expect(byId(tree, 'community-my-workshop-empty')).toHaveLength(0);
            expect(text(byId(mount([]).tree, 'community-my-workshop-empty')[0])).toBe('No submissions yet.');
        });

        it('asks twice before withdrawing, then withdraws and refreshes', async () => {
            const { tree, run } = mount([made('fox'), made('owl', { reviewStatus: 'pending' })]);
            const button = (id: string) => byId(tree, `community-my-workshop-withdraw-shop_item:ws_${id}`)[0];
            expect(button('fox').props.label).toBe('Unlist');
            expect(button('owl').props.label).toBe('Withdraw');
            await act(async () => button('owl').props.onPress());
            expect(button('owl').props).toMatchObject({ label: 'Confirm withdraw', variant: 'danger' });
            expect(workshop.withdraw).not.toHaveBeenCalled();
            // Backing out leaves the submission alone.
            act(() => byId(tree, 'community-my-workshop-keep-shop_item:ws_owl')[0].props.onPress());
            expect(button('owl').props.label).toBe('Withdraw');
            await act(async () => button('fox').props.onPress());
            expect(button('fox').props.label).toBe('Confirm unlist');
            await act(async () => button('fox').props.onPress());
            expect(run).toHaveBeenCalledTimes(1);
            expect(workshop.withdraw).toHaveBeenCalledWith('shop_item:ws_fox');
            expect(workshop.refresh).toHaveBeenCalledTimes(1);
            expect(workshop.withdraw.mock.invocationCallOrder[0]).toBeLessThan(workshop.refresh.mock.invocationCallOrder[0]);
        });
    });

    describe('admin review queue', () => {
        const mount = (items: unknown[], busy = false) => {
            const run = vi.fn(async (action: () => Promise<unknown>) => { await action(); return true; });
            const tree = render(React.createElement(WorkshopReviewQueue, { items, busy, run, copy, zh: false, avatar: { name: 'A' } } as any));
            return { tree, run };
        };
        const pending = [
            made('fox', { reviewStatus: 'pending', creatorName: 'Mika', creatorDepartment: 'Design' }),
            made('glow', { reviewStatus: 'pending', kind: 'bubble', cost: 500, royaltyPerSale: 100, cosmeticId: 'bubble:custom_ws_glow', creatorName: null }),
        ];

        it('counts what is waiting, and stays calm when nothing is', () => {
            const empty = mount([]).tree;
            expect(empty.root.findAllByType('Text').map(text)).toEqual(['Workshop review queue (0)', 'No submissions are waiting for review.']);
            const { tree } = mount(pending);
            expect(tree.root.findAllByType('Text').map(text)[0]).toBe('Workshop review queue (2)');
            expect(byId(tree, 'workshop-review-empty')).toHaveLength(0);
        });

        it('shows the author, the fixed price and the creator royalty beside a live preview', () => {
            const { tree } = mount([
                made('fox', { reviewStatus: 'pending', creatorName: 'Mika', creatorDepartment: 'Design', descriptionEn: 'Pixel ears frame', assetUrl: '/v1/lmc/honors/assets/a1.png', frameScale: 1.42, frameOffsetY: -0.04 }),
                made('glow', { reviewStatus: 'pending', kind: 'bubble', cost: 500, royaltyPerSale: 100, cosmeticId: 'bubble:custom_ws_glow', creatorName: null, assetUrl: '/v1/lmc/honors/assets/bg.png', stickerAssetUrl: '/v1/lmc/honors/assets/st.png', bubbleTint: 'blue', bubbleScrim: 0.7 }),
                made('sky', { reviewStatus: 'pending', kind: 'banner', cost: 300, royaltyPerSale: 60, cosmeticId: 'banner:custom_ws_sky', creatorName: 'Lin', assetUrl: '/v1/lmc/honors/assets/bn.png' }),
            ]);
            expect(text(byId(tree, 'workshop-review-author-shop_item:ws_fox')[0])).toBe('Mika · Design');
            expect(text(byId(tree, 'workshop-review-pricing-shop_item:ws_fox')[0])).toBe('Avatar frame · 300 pts · creator royalty +60');
            expect(text(byId(tree, 'workshop-review-desc-shop_item:ws_fox')[0])).toBe('Pixel ears frame');
            expect(text(byId(tree, 'workshop-review-params-shop_item:ws_fox')[0])).toBe('Scale 1.42× · Offset -0.04');
            expect(text(byId(tree, 'workshop-review-author-shop_item:ws_glow')[0])).toBe('Member submission');
            expect(text(byId(tree, 'workshop-review-pricing-shop_item:ws_glow')[0])).toBe('Chat bubble · 500 pts · creator royalty +100');
            expect(text(byId(tree, 'workshop-review-params-shop_item:ws_glow')[0])).toBe('Tint blue · Scrim 70%');
            // Frame renders 3 worn sizes + raw zoom tile; bubble renders Light + Dark + raw bg & sticker zoom tiles; banner renders full-width 15:4 + zoom.
            const foxAvatars = byId(tree, 'workshop-review-shop_item:ws_fox')[0].findAllByType('MemberFramedAvatar');
            expect(foxAvatars).toHaveLength(3);
            expect(foxAvatars[0].props.frameId).toBe('shop:custom_frame_ws_fox');
            expect(byId(tree, 'shop-bubble-preview')).toHaveLength(1);
            expect(byId(tree, 'workshop-review-bubble-dark-shop_item:ws_glow')).toHaveLength(1);
            expect(byId(tree, 'workshop-review-raw-bg-shop_item:ws_glow')).toHaveLength(1);
            expect(byId(tree, 'workshop-review-raw-sticker-shop_item:ws_glow')).toHaveLength(1);
            expect(byId(tree, 'workshop-review-banner-shop_item:ws_sky')).toHaveLength(1);
            const reviewed = byId(tree, 'workshop-review-banner-shop_item:ws_sky')[0].props.style;
            expect([reviewed.aspectRatio, reviewed.minHeight, reviewed.maxHeight]).toEqual([15 / 4, undefined, undefined]);
            // Tapping raw banner opens full-resolution lightbox with resolved blob URL.
            act(() => byId(tree, 'workshop-review-zoom-banner-shop_item:ws_sky')[0].props.onPress());
            expect(spies.zoomImage).toHaveBeenCalledWith('blob:/v1/lmc/honors/assets/bn.png', 'sky');
        });

        it('previews a styled title on both themes and opens its raw icon', () => {
            const { tree } = mount([made('sage', { reviewStatus: 'pending', kind: 'title', cosmeticId: 'title:custom_ws_sage', titleZh: '智者', titleEn: 'Sage', titlePalette: 'cyber_violet', titleEffect: 'metallic', titleIconPosition: 'right', stickerAssetUrl: '/v1/lmc/honors/assets/ic.png' }), made('plain', { reviewStatus: 'pending', kind: 'title', cosmeticId: 'title:custom_ws_plain', titleEn: 'Plain' })]);
            for (const scheme of ['light', 'dark'] as const) for (const size of ['md', 'sm']) {
                const plaque = byId(tree, `workshop-review-title-shop_item:ws_sage-${scheme}-${size}-plaque`)[0];
                expect(plaque.props.style).toMatchObject({ backgroundColor: CUSTOM_TITLE_PALETTES.cyber_violet[scheme].from, minHeight: size === 'sm' ? 22 : 34 });
            }
            expect(text(byId(tree, 'workshop-review-style-shop_item:ws_sage')[0])).toBe('Palette Night violet · Finish Fine metal · Icon right');
            expect(text(byId(tree, 'workshop-review-style-shop_item:ws_plain')[0])).toBe('Palette Default · Finish Plain · No icon');
            expect(byId(tree, 'workshop-review-raw-sticker-shop_item:ws_plain')).toHaveLength(0);
            act(() => byId(tree, 'workshop-review-raw-sticker-shop_item:ws_sage')[0].props.onPress());
            expect(spies.zoomImage).toHaveBeenCalledWith('blob:/v1/lmc/honors/assets/ic.png', 'Raw mini icon');
        });

        it('approves in one press', async () => {
            const { tree, run } = mount(pending);
            await act(async () => byId(tree, 'workshop-approve-shop_item:ws_fox')[0].props.onPress());
            expect(run).toHaveBeenCalledTimes(1);
            expect(workshop.review).toHaveBeenCalledWith('shop_item:ws_fox', { decision: 'approve' });
        });

        it('rejects in two steps, with a reason when one is given', async () => {
            const { tree } = mount(pending);
            const reject = (id: string) => byId(tree, `workshop-reject-shop_item:ws_${id}`)[0];
            act(() => reject('fox').props.onPress());
            expect(workshop.review).not.toHaveBeenCalled();
            expect(reject('fox').props).toMatchObject({ label: 'Confirm reject', variant: 'danger' });
            // While deciding on a rejection the approve button steps aside.
            expect(byId(tree, 'workshop-approve-shop_item:ws_fox')).toHaveLength(0);
            const note = tree.root.findAll((n: any) => n.type === 'TextInput' && n.props.testID === 'workshop-review-note-shop_item:ws_fox')[0];
            expect(note.props.placeholder).toBe('Reason (optional)');
            act(() => note.props.onChangeText('  Too close to a brand logo  '));
            await act(async () => reject('fox').props.onPress());
            expect(workshop.review).toHaveBeenCalledWith('shop_item:ws_fox', { decision: 'reject', note: 'Too close to a brand logo' });

            // No reason is fine, and cancelling sends nothing.
            act(() => reject('glow').props.onPress());
            act(() => byId(tree, 'workshop-reject-cancel-shop_item:ws_glow')[0].props.onPress());
            expect(workshop.review).toHaveBeenCalledTimes(1);
            act(() => reject('glow').props.onPress());
            await act(async () => reject('glow').props.onPress());
            expect(workshop.review).toHaveBeenLastCalledWith('shop_item:ws_glow', { decision: 'reject' });
        });

        it('locks every decision while another admin action runs', () => {
            const { tree } = mount(pending, true);
            expect(byId(tree, 'workshop-approve-shop_item:ws_fox')[0].props.disabled).toBe(true);
            expect(byId(tree, 'workshop-reject-shop_item:ws_fox')[0].props.disabled).toBe(true);
        });
    });
});

describe('ladder profile header and badges', () => {
    const badge = (id: string) => ({ id, kind: 'special', unlockedAt: 1, rarityPercent: 10, isRare: true, note: `note ${id}` });
    const pill = (props: object = {}) => byId(render(React.createElement(HonorNameBadge, { accountId: 'a', ...props })), 'leaderboard-featured-a');
    const tiles = () => render(React.createElement(ProfileHonorBlock, { accountId: 'a', isMe: false })).root.findAll((n: any) => typeof n.type !== 'string' && /^leaderboard-showcase-/.test(n.props.testID ?? '')).map((n: any) => n.props.testID);

    it('shows a badge once: as a showcase tile when it is there, otherwise beside the name', () => {
        state.member = { ...member(), featuredBadge: badge('hot'), showcaseBadges: [badge('hot'), badge('early'), badge('hot')] };
        expect(pill({ unlessShowcased: true })).toHaveLength(0);
        // The tile keeps its rarity and note, a repeat is dropped, and distinct badges all stay.
        expect([...new Set(tiles())]).toEqual(['leaderboard-showcase-hot', 'leaderboard-showcase-early']);
        expect(tiles()).toHaveLength(2);
        // List rows and the podium have no showcase below them, so they keep the pill.
        expect(pill().length).toBeGreaterThan(0);
        state.member = { ...member(), featuredBadge: badge('hot'), showcaseBadges: [badge('early')] };
        expect(pill({ unlessShowcased: true }).length).toBeGreaterThan(0);
        // A fourth showcase badge is not drawn, so it cannot stand in for the pill.
        state.member = { ...member(), featuredBadge: badge('d'), showcaseBadges: ['a', 'b', 'c', 'd'].map(badge) };
        expect(pill({ unlessShowcased: true }).length).toBeGreaterThan(0);
    });

    it('centres the framed avatar over a banner that melts into the card, outside its clip', () => {
        const hero = (props: object = {}) => render(React.createElement(ProfileHero, { accountId: 'a', name: 'Ann', avatarUrl: '/a.png', level: 3, compact: false, bleed: 20, offset: 72, children: React.createElement('Pill'), ...props } as any));
        state.member = { ...member(), equippedBannerId: 'banner:shop_aurora', equippedFrameId: 'shop:frame_neko_ears' };
        const tree = hero();
        const avatar = tree.root.findByType('MemberAvatar');
        expect(avatar.props).toMatchObject({ name: 'Ann', avatarUrl: '/a.png', frameId: 'shop:frame_neko_ears', size: 72 });
        for (let node = avatar.parent; node; node = node.parent) expect(Object.assign({}, ...[node.props.style].flat(3).filter(Boolean)).overflow).not.toBe('hidden');
        expect(tree.root.findAllByType('Pill')).toHaveLength(1);
        const band = byId(tree, 'leaderboard-banner-a')[0].props.style;
        expect(band).toMatchObject({ top: -72, left: -20, right: -20, overflow: 'hidden', maskImage: expect.stringContaining('transparent') });
        expect(hero({ compact: true }).root.findByType('MemberAvatar').props.size).toBe(56);
        // A tall pendant gets its reach as room: inside the card above, clear of the name below.
        for (const size of [56, 72]) {
            const pendant = illustratedPendantBox('shop:frame_qq_frog_slacking', size);
            const room = profileFrameRoom('shop:frame_qq_frog_slacking', size);
            expect(room.above).toBeGreaterThanOrEqual(-pendant.top);
            expect(room.below).toBeGreaterThanOrEqual(pendant.top + pendant.size - size);
            expect(room.above).toBeGreaterThan(profileFrameRoom('off', size).above);
        }
        state.member = { ...state.member, equippedFrameId: 'shop:frame_qq_frog_slacking' };
        expect(byId(hero(), 'leaderboard-hero')[0].props.style.paddingTop).toBe(profileFrameRoom('shop:frame_qq_frog_slacking', 72).above);
        // The honors below repeat neither the banner nor the title.
        expect(render(React.createElement(ProfileHonorBlock, { accountId: 'a', isMe: true })).root.findAllByType(ProfileBannerArt)).toHaveLength(0);
        // Without a banner the header is a wash of the tier's color.
        state.member = { ...member(), equippedBannerId: null };
        const plain = hero();
        expect(byId(plain, 'leaderboard-banner-a')).toHaveLength(0);
        expect(byId(plain, 'leaderboard-hero-wash')).toHaveLength(1);
    });
});

describe('PersonalCustomShop layout', () => {
    const myHonors = { highestTierLevel: 2, wallet: { availablePoints: 9000, earnedPoints: 9000, spentPoints: 0 }, cosmetics: { frameId: 'auto', titleId: null, bannerId: null, bubbleId: null }, customSlots: { titleCost: 1000, bannerCost: 1000, bubbleCost: 1000, titleMinLen: 2, titleMaxLen: 6, customTitle: null, customBanner: null, customBubble: null } };
    const layout = (width: number) => {
        const tree = render(React.createElement(PersonalCustomShop, { kinds: ['title', 'banner', 'bubble'], width, myHonors, zh: false, run: vi.fn(), save: vi.fn(), avatar: { name: 'A' } } as any));
        const style = (id: string) => Object.assign({}, ...[byId(tree, id)[0].props.style].flat(3).filter(Boolean));
        return { tree, style, inside: (outer: string, inner: string) => byId(tree, outer)[0].findAll((n: any) => n.props.testID === inner && typeof n.type === 'string').length };
    };

    it('pairs title and banner in equal columns, and gives the bubble studio its own split row', () => {
        const wide = layout(832);
        expect(wide.style('community-personal-pair')).toMatchObject({ flexDirection: 'row', alignItems: 'stretch' });
        for (const id of ['community-custom-title', 'community-custom-banner']) {
            expect(wide.inside('community-personal-pair', id)).toBe(1);
            expect(wide.style(id)).toMatchObject({ flexGrow: 1, flexBasis: 0 });
        }
        expect(wide.inside('community-personal-pair', 'personal-custom-bubble')).toBe(0);
        const studio = byId(wide.tree, 'personal-custom-bubble-studio')[0];
        expect(wide.style('personal-custom-bubble-studio').flexDirection).toBe('row');
        const [controls, result] = studio.children;
        const has = (node: any, id: string) => node.findAll((n: any) => n.props.testID === id && typeof n.type === 'string').length > 0;
        expect([has(controls, 'personal-custom-bubble-tint-auto'), has(result, 'personal-custom-bubble-tint-auto')]).toEqual([true, false]);
        for (const id of ['personal-custom-bubble-preview', 'personal-custom-bubble-buy']) expect([has(controls, id), has(result, id)]).toEqual([false, true]);
    });

    it('stacks everything below 720', () => {
        for (const width of [0, 358, 719]) {
            const narrow = layout(width);
            expect(narrow.style('community-personal-pair').flexDirection).toBe('column');
            expect(narrow.style('personal-custom-bubble-studio').flexDirection).toBeUndefined();
        }
        expect(layout(720).style('community-personal-pair').flexDirection).toBe('row');
    });
});

describe('workshop versions', () => {
    const snapshot = (id: string, extra: object = {}) => ({ nameZh: id, nameEn: id, descriptionZh: '', descriptionEn: '', badgeTextZh: null, badgeTextEn: null, rarityTag: 'common', assetUrl: `/${id}.png`, stickerAssetUrl: null, frameScale: 1.3, frameOffsetY: 0, ...extra });
    const live = (extra: object = {}) => ({
        id: 'shop_item:custom_fox', kind: 'frame', cost: 300, cosmeticId: 'shop:custom_frame_fox', source: 'workshop', reviewStatus: 'published', creatorName: 'Mika', updatedAt: 50, version: 2, versionCount: 2, ...snapshot('fox-live'), ...extra,
    }) as any;
    const revision = (extra: object = {}) => ({ ...snapshot('fox-new', { frameScale: 1.6 }), targetVersion: 3, submittedAt: 90, updatedAt: 99, changeNote: 'Softer ears', rolledBackFromVersion: null, reviewStatus: 'pending', rejectionNote: null, reviewedBy: null, reviewedAt: null, ...extra });
    const entry = (version: number, extra: object = {}) => ({ version, createdAt: 1_766_000_000_000, actorId: 'maker', actorName: 'Mika', changeNote: null, rolledBackFromVersion: null, published: true, snapshot: snapshot(`fox-v${version}`), ...extra });
    const history = (extra: object = {}) => ({ itemId: 'shop_item:custom_fox', currentVersion: 3, versionCount: 3, canEdit: true, canRollback: true, pendingRevision: null, versions: [entry(3, { rolledBackFromVersion: 1, changeNote: 'Back to the first' }), entry(2, { published: false }), entry(1)], ...extra });
    const copy = honorCopy(false);
    const text = (node: any) => [node.props.children].flat().join('');
    const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const label = (tree: any, id: string) => byId(tree, id)[0].props.label;

    beforeEach(() => {
        points.store = { myHonors: { accountId: 'maker', canManage: false }, directory: null };
        points.versions.mockResolvedValue(history());
        points.rollback.mockResolvedValue({ success: true, currentVersion: 4, rolledBackFromVersion: 1, reviewRequired: false });
        workshop.refresh.mockResolvedValue(null);
        workshop.review.mockResolvedValue({ success: true });
    });
    const open = async (item = live(), onChanged = vi.fn()) => {
        const tree = render(React.createElement(WorkshopVersionsDialog, { item, onChanged, onClose: vi.fn() }));
        await settle();
        return { tree, onChanged, press: (id: string) => act(async () => { await byId(tree, id)[0].props.onPress(); }) };
    };

    it('lists every version with its own artwork, author and note, newest first', async () => {
        const { tree } = await open();
        expect(points.versions).toHaveBeenCalledWith('shop_item:custom_fox');
        const order = tree.root.findAll((n: any) => typeof n.type === 'string' && /^workshop-version-\d+$/.test(n.props.testID ?? '')).map((n: any) => n.props.testID);
        expect(order).toEqual(['workshop-version-3', 'workshop-version-2', 'workshop-version-1']);
        // Each row previews its snapshot, not what is live now.
        expect(tree.root.findAllByType('MemberFramedAvatar').map((n: any) => n.props.previewOverride.assetUrl)).toEqual(['/fox-v3.png', '/fox-v2.png', '/fox-v1.png']);
        expect(label(tree, 'workshop-version-label-3')).toBe('v3');
        expect(label(tree, 'workshop-version-rolled-3')).toBe('Rolled back from v1');
        expect(text(byId(tree, 'workshop-version-note-3')[0])).toBe('Back to the first');
        expect(text(byId(tree, 'workshop-version-by-1')[0])).toMatch(/^Mika · .*2025/);
        expect(byId(tree, 'workshop-version-draft-2')).toHaveLength(1);
        expect(byId(tree, 'workshop-version-rollback-3')).toHaveLength(0);
        expect(byId(tree, 'workshop-version-rollback-1')).toHaveLength(1);
    });

    it('rolls back in two steps, then refreshes everything that shows the item', async () => {
        const { tree, press, onChanged } = await open();
        await press('workshop-version-rollback-1');
        expect(points.rollback).not.toHaveBeenCalled();
        expect(label(tree, 'workshop-version-rollback-1')).toBe('Confirm roll back to v1');
        await press('workshop-version-cancel-1');
        expect(label(tree, 'workshop-version-rollback-1')).toBe('Roll back');
        await press('workshop-version-rollback-1');
        await press('workshop-version-rollback-1');
        expect(points.rollback).toHaveBeenCalledWith('shop_item:custom_fox', { targetVersion: 1 });
        expect(points.toast).toHaveBeenCalledWith('Rolled back. Now at v4', 'success');
        expect(workshop.refresh).toHaveBeenCalled();
        expect(points.refreshDirectory).toHaveBeenCalledWith(true);
        expect(onChanged).toHaveBeenCalledTimes(1);
        expect(points.versions).toHaveBeenCalledTimes(2);
    });

    it('says when a rollback needs review, and what it withdraws', async () => {
        points.versions.mockResolvedValue(history({ pendingRevision: revision({ targetVersion: 4 }) }));
        const mine = await open();
        await mine.press('workshop-version-rollback-2');
        const hint = text(byId(mine.tree, 'workshop-version-hint-2')[0]);
        expect(hint).toContain('never approved');
        expect(hint).toContain('v4, now in review, will be withdrawn');
        points.rollback.mockResolvedValue({ success: true, currentVersion: 3, targetVersion: 4, rolledBackFromVersion: 2, reviewRequired: true });
        await mine.press('workshop-version-rollback-2');
        expect(points.toast).toHaveBeenCalledWith('Sent for review. It goes live once approved', 'success');
        // An admin's rollback needs no review.
        points.store = { myHonors: { accountId: 'boss', canManage: true }, directory: null };
        const admin = await open();
        await admin.press('workshop-version-rollback-2');
        expect(text(byId(admin.tree, 'workshop-version-hint-2')[0])).not.toContain('never approved');
    });

    it('offers shoppers no rollback, and a retry when the list fails', async () => {
        points.versions.mockResolvedValue(history({ canRollback: false }));
        expect(byId((await open()).tree, 'workshop-version-rollback-1')).toHaveLength(0);
        points.versions.mockRejectedValueOnce(new Error('offline'));
        const failed = await open();
        expect(text(byId(failed.tree, 'workshop-versions-error')[0])).toBe('offline');
        await failed.press('workshop-versions-retry');
        expect(byId(failed.tree, 'workshop-version-1')).toHaveLength(1);
    });

    it('knows what awaits review', () => {
        expect(awaitsWorkshopReview(live())).toBe(false);
        expect(awaitsWorkshopReview(live({ reviewStatus: 'pending' }))).toBe(true);
        expect(awaitsWorkshopReview(live({ pendingRevision: revision() }))).toBe(true);
        expect(awaitsWorkshopReview(live({ pendingRevision: revision({ reviewStatus: 'rejected' }) }))).toBe(false);
        expect(awaitsWorkshopReview(live({ source: 'admin', reviewStatus: 'pending' }))).toBe(false);
        expect(revisionInReview(live({ reviewStatus: 'rejected', pendingRevision: revision() }))).toBeNull();
        // Nothing of the live artwork survives under a snapshot that has none.
        const bare = withWorkshopSnapshot(live({ stickerAssetUrl: '/old.png', bubbleTint: 'rose' }), revision({ assetUrl: null }) as any);
        expect(bare).toMatchObject({ id: 'shop_item:custom_fox', cost: 300, nameEn: 'fox-new', assetUrl: null, stickerAssetUrl: null, bubbleTint: null });
    });

    it('reviews an update by its new artwork and signs the decision with the revision time', async () => {
        const run = vi.fn(async (action: () => Promise<unknown>) => { await action(); return true; });
        const items = [live({ pendingRevision: revision() }), live({ id: 'shop_item:custom_owl', reviewStatus: 'pending', updatedAt: 70 })];
        const tree = render(React.createElement(WorkshopReviewQueue, { items, busy: false, run, copy, zh: false, avatar: { name: 'A' } } as any));
        const press = (id: string) => act(async () => { await byId(tree, id)[0].props.onPress(); });
        expect(label(tree, 'workshop-review-update-shop_item:custom_fox')).toBe('Update v2 → v3');
        expect(text(byId(tree, 'workshop-review-change-shop_item:custom_fox')[0])).toBe('What changed: Softer ears');
        const card = byId(tree, 'workshop-review-shop_item:custom_fox')[0];
        const previews = card.findAllByType('MemberFramedAvatar').map((n: any) => n.props.previewOverride);
        expect(previews.length).toBeGreaterThan(0);
        for (const preview of previews) expect(preview).toEqual({ assetUrl: '/fox-new.png', frameScale: 1.6, frameOffsetY: 0 });
        expect(JSON.stringify(card.findAllByType('Text').map(text))).not.toContain('fox-live');
        expect(byId(tree, 'workshop-review-update-shop_item:custom_owl')).toHaveLength(0);
        await press('workshop-approve-shop_item:custom_fox');
        expect(workshop.review).toHaveBeenLastCalledWith('shop_item:custom_fox', { decision: 'approve', expectedUpdatedAt: 99 });
        await press('workshop-reject-shop_item:custom_fox');
        await press('workshop-reject-shop_item:custom_fox');
        expect(workshop.review).toHaveBeenLastCalledWith('shop_item:custom_fox', { decision: 'reject', expectedUpdatedAt: 99 });
        await press('workshop-approve-shop_item:custom_owl');
        expect(workshop.review).toHaveBeenLastCalledWith('shop_item:custom_owl', { decision: 'approve', expectedUpdatedAt: 70 });
    });

    it('keeps the live state clear in My Workshop while a new version waits or was rejected', () => {
        const mount = (items: unknown[]) => render(React.createElement(MyWorkshopPanel, { myHonors: { highestTierLevel: 1, wallet: {}, myWorkshopItems: items }, copy, zh: false, run: vi.fn(), avatar: { name: 'A' } } as any));
        const waiting = mount([live({ pendingRevision: revision() })]);
        const id = 'shop_item:custom_fox';
        expect(label(waiting, `community-my-workshop-status-${id}`)).toBe('Published');
        expect(label(waiting, `community-my-workshop-version-${id}`)).toBe('v2');
        expect(byId(waiting, `community-my-workshop-revision-${id}`)[0].props).toMatchObject({ tone: 'warning', label: 'v3 in review' });
        act(() => byId(waiting, `community-my-workshop-versions-${id}`)[0].props.onPress());
        expect(spies.show.mock.lastCall![0]).toMatchObject({ component: WorkshopVersionsDialog, props: { item: { id } } });
        const refused = mount([live({ pendingRevision: revision({ reviewStatus: 'rejected', rejectionNote: 'Too dark' }) })]);
        expect(byId(refused, `community-my-workshop-revision-${id}`)[0].props).toMatchObject({ tone: 'danger', label: 'v3 rejected' });
        expect(text(byId(refused, `community-my-workshop-revision-note-${id}`)[0])).toBe('Reason: Too dark');
        expect(label(refused, `community-my-workshop-status-${id}`)).toBe('Published');
        const legacy = mount([live({ version: undefined })]);
        expect(byId(legacy, `community-my-workshop-version-${id}`)).toHaveLength(0);
        expect(byId(legacy, `community-my-workshop-versions-${id}`)).toHaveLength(0);
    });

    it('opens the history from the chip on a shop card', () => {
        const chip = render(React.createElement(VersionChip, { item: live(), copy, zh: false, testID: 'chip' }));
        expect(chip.root.findAllByType('Text').map(text)).toEqual(['v2 · Versions']);
        act(() => byId(chip, 'chip')[0].props.onPress());
        expect(spies.show.mock.lastCall![0].component).toBe(WorkshopVersionsDialog);
        expect(render(React.createElement(VersionChip, { item: live({ version: 0 }), copy, zh: false, testID: 'chip' })).toJSON()).toBeNull();
    });
});

describe('points transfer', () => {
    const copy = honorCopy(false);
    const text = (node: any) => [node.props.children].flat().join('');
    const person = (accountId: string, displayName: string, dept: string) => ({ accountId, displayName, avatarUrl: null, department: { topDeptId: dept, topDeptName: dept }, highestTierLevel: 2, equippedFrameId: 'off' });
    const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

    beforeEach(() => {
        points.store = {
            myHonors: { accountId: 'me', wallet: { availablePoints: 450 }, transferRules: DEFAULT_POINTS_TRANSFER_RULES },
            directory: { viewer: { accountId: 'me' }, members: { me: person('me', 'Me', 'Ops'), bo: person('bo', 'Bo', 'Design'), al: person('al', 'Al', 'Research') } },
        };
        points.ledger.mockResolvedValue({ wallet: {}, transferRules: DEFAULT_POINTS_TRANSFER_RULES, entries: [] });
        points.transfer.mockResolvedValue({ success: true, recipientName: 'Bo', entry: { netAmount: 285 } });
        workshop.refresh.mockResolvedValue(null);
    });
    const open = async () => {
        const tree = render(React.createElement(PointsTransferDialog, { onClose: vi.fn() }));
        await settle();
        const node = (id: string) => byId(tree, id)[0];
        return {
            tree, node, maybe: node,
            press: (id: string) => act(async () => { await node(id).props.onPress(); }),
            type: (id: string, value: string) => act(async () => { node(id).props.onChangeText(value); }),
            members: () => tree.root.findAll((n: any) => typeof n.type === 'string' && /^points-transfer-member-/.test(n.props.testID ?? '')).map((n: any) => n.props.testID.slice(23)),
        };
    };

    it('takes the fee the way the server does', () => {
        for (const [amount, tax] of [[20, 1], [21, 2], [100, 5], [101, 6], [300, 15], [50_000, 2500], [1, 1], [0, 0], [-5, 0], [Number.NaN, 0]]) expect(computePointsTransferTax(amount), String(amount)).toBe(tax);
        expect([pointsText('1,000 pts', 6), pointsText('007', 6), pointsText('-12.5', 6), pointsText('99999999', 6), pointsText('', 6)]).toEqual(['1000', '7', '125', '999999', '']);
        expect([parsePoints('300'), parsePoints(''), parsePoints('1e3')]).toEqual([300, 0, 0]);
        const problem = (amount: number, available = 450) => giftProblem(amount, available, DEFAULT_POINTS_TRANSFER_RULES, copy);
        expect([problem(0), problem(19), problem(20), problem(450), problem(451), problem(50_001, 99_999)]).toEqual([null, 'At least 20 points each time', null, null, '1 points short', 'At most 50000 points each time']);
        expect([wasRefused({ status: 400 }), wasRefused({ status: 403 }), wasRefused({ status: 502 }), wasRefused({ status: 408 }), wasRefused(new Error('timeout')), wasRefused(null)]).toEqual([true, true, false, false, false, false]);
    });

    it('lists teammates without yourself, and finds them by name or department', async () => {
        const ui = await open();
        expect(ui.members()).toEqual(['al', 'bo']);
        await ui.type('points-transfer-search', 'design');
        expect(ui.members()).toEqual(['bo']);
        await ui.type('points-transfer-search', 'zzz');
        expect(ui.members()).toEqual([]);
    });

    it('previews the fee live and only sends a valid gift, after asking twice', async () => {
        const ui = await open();
        const send = () => ui.node('points-transfer-send').props;
        expect(send().disabled).toBe(true);
        await ui.type('points-transfer-amount', '300');
        expect(text(ui.node('points-transfer-breakdown'))).toBe('You send 300 · 5% fee 15 · They get 285');
        expect(send().disabled).toBe(true);
        await ui.press('points-transfer-member-bo');
        expect(send().disabled).toBe(false);
        for (const bad of ['19', '451']) {
            await ui.type('points-transfer-amount', bad);
            expect(send().disabled).toBe(true);
            expect(ui.node('points-transfer-problem')).toBeDefined();
        }
        expect(ui.node('points-transfer-quick-500').props.disabled).toBe(true);
        await ui.press('points-transfer-quick-300');
        await ui.type('points-transfer-note', '  Thanks!  ');
        await ui.press('points-transfer-send');
        expect(points.transfer).not.toHaveBeenCalled();
        expect(send().accessibilityLabel).toBe('Confirm gift');
        expect(text(ui.node('points-transfer-confirm-hint'))).toBe('Send 300 pts to Bo. A gift cannot be taken back.');
        expect(ui.node('points-transfer-confirm-progress')).toBeDefined();
        // Changing the draft asks again.
        await ui.type('points-transfer-amount', '100');
        expect(send().accessibilityLabel).toBe('Gift');
        expect(ui.maybe('points-transfer-confirm-progress')).toBeUndefined();
        await ui.press('points-transfer-quick-300');
        await ui.press('points-transfer-send');
        await ui.press('points-transfer-send');
        expect(points.transfer.mock.calls).toEqual([[{ recipientAccountId: 'bo', amount: 300, note: 'Thanks!' }]]);
        expect(points.toast).toHaveBeenCalledWith('Sent. Bo received 285 pts', 'success');
        expect(workshop.refresh).toHaveBeenCalledTimes(2);
        expect(points.ledger).toHaveBeenCalledTimes(2);
        expect(ui.node('points-transfer-amount').props.value).toBe('');
    });

    it('auto-cancels gift confirmation after the 5-second countdown expires', async () => {
        vi.useFakeTimers();
        try {
            const ui = await open();
            await ui.press('points-transfer-member-bo');
            await ui.press('points-transfer-quick-100');
            await ui.press('points-transfer-send');
            expect(ui.node('points-transfer-send').props.accessibilityLabel).toBe('Confirm gift');
            expect(ui.node('points-transfer-confirm-progress')).toBeDefined();
            await act(async () => { vi.advanceTimersByTime(GIFT_CONFIRM_TIMEOUT_MS - 1); });
            expect(ui.node('points-transfer-send').props.accessibilityLabel).toBe('Confirm gift');
            await act(async () => { vi.advanceTimersByTime(1); });
            expect(ui.node('points-transfer-send').props.accessibilityLabel).toBe('Gift');
            expect(ui.maybe('points-transfer-confirm-progress')).toBeUndefined();
            expect(points.transfer).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('repeats a refusal, but never calls a lost answer a failure', async () => {
        const attempt = async (cause: unknown) => {
            points.transfer.mockRejectedValueOnce(cause);
            const ui = await open();
            await ui.press('points-transfer-member-bo');
            await ui.type('points-transfer-amount', '100');
            await ui.press('points-transfer-send');
            await ui.press('points-transfer-send');
            return text(ui.node('points-transfer-error'));
        };
        expect(await attempt(Object.assign(new Error('Not enough points'), { status: 400 }))).toBe('Not enough points');
        expect(await attempt(new Error('timeout'))).toContain('may already have been sent');
        expect(await attempt(Object.assign(new Error('Bad gateway'), { status: 502 }))).toContain('may already have been sent');
    });

    it('shows gifts both ways and grants in the recent activity', async () => {
        const row = (id: string, extra: object) => ({ id, at: 1_766_000_000_000, actorId: 'x', grossAmount: 100, taxAmount: 5, netAmount: 95, ...extra });
        points.ledger.mockResolvedValue({ entries: [
            row('out', { kind: 'transfer', fromAccountId: 'me', toAccountId: 'bo', toName: 'Bo', note: 'Thanks' }),
            row('in', { kind: 'transfer', fromAccountId: 'al', toAccountId: 'me', fromName: 'Al' }),
            row('grant', { kind: 'admin_grant', grossAmount: 500, taxAmount: 0, netAmount: 500 }),
        ] });
        const ui = await open();
        const line = (id: string) => ui.node(`points-ledger-${id}`).findAllByType('Text').map(text).join(' | ');
        expect(line('out')).toMatch(/^To Bo \| .*5 fee included · Thanks \| −100$/);
        expect(line('in')).toMatch(/^From Al \| .* \| \+95$/);
        expect(line('in')).not.toContain('fee');
        expect(line('grant')).toMatch(/^Granted by admins \| .* \| \+500$/);
        await ui.press('points-transfer-open-ledger');
        expect(spies.show.mock.lastCall![0].component).toBe(PointsLedgerDialog);
    });

    it('resolves all seven statement kinds in both English and Chinese', () => {
        const en = honorCopy(false);
        const zh = honorCopy(true);
        const base = { id: 'e', at: 1_766_000_000_000, actorId: 'x', grossAmount: 300, taxAmount: 0, netAmount: 300 };
        expect(resolveLedgerRow({ ...base, kind: 'admin_grant', amount: 1000, direction: 'in' }, 'me', en, false)).toMatchObject({ direction: 'in', amount: 1000, title: 'Granted by admins' });
        expect(resolveLedgerRow({ ...base, kind: 'shop_redeem', direction: 'out', amount: 300, itemNameZh: '小狐狸', itemNameEn: 'Little Fox' }, 'me', zh, true)).toMatchObject({ direction: 'out', amount: 300, title: '兑换「小狐狸」' });
        expect(resolveLedgerRow({ ...base, kind: 'shop_redeem', direction: 'out', amount: 300, itemNameZh: '小狐狸', itemNameEn: 'Little Fox' }, 'me', en, false)).toMatchObject({ direction: 'out', amount: 300, title: 'Redeemed "Little Fox"' });
        expect(resolveLedgerRow({ ...base, kind: 'personal_custom', direction: 'out', amount: 1000, customSlot: 'title' }, 'me', zh, true)).toMatchObject({ direction: 'out', amount: 1000, title: '个人定制 · 专属称号' });
        expect(resolveLedgerRow({ ...base, kind: 'personal_custom', direction: 'out', amount: 1000, customSlot: 'banner' }, 'me', en, false)).toMatchObject({ direction: 'out', amount: 1000, title: 'Personal custom · Banner' });
        expect(resolveLedgerRow({ ...base, kind: 'personal_custom', direction: 'out', amount: 1000, customSlot: 'bubble' }, 'me', zh, true)).toMatchObject({ direction: 'out', amount: 1000, title: '个人定制 · 消息气泡' });
        expect(resolveLedgerRow({ ...base, kind: 'workshop_royalty', direction: 'in', amount: 60, itemNameZh: '猫耳框', itemNameEn: 'Cat Frame', fromName: 'Bo' }, 'me', en, false)).toMatchObject({ direction: 'in', amount: 60, title: 'Workshop royalty · "Cat Frame"', detail: 'Redeemed by Bo' });
        expect(resolveLedgerRow({ ...base, kind: 'shop_refund', direction: 'in', amount: 300, itemNameZh: '旧框', itemNameEn: 'Old Frame' }, 'me', zh, true)).toMatchObject({ direction: 'in', amount: 300, title: '下架退款 · 「旧框」' });
        expect(resolveLedgerRow({ ...base, kind: 'royalty_clawback', direction: 'out', amount: 60, itemNameZh: '旧框', itemNameEn: 'Old Frame' }, 'me', en, false)).toMatchObject({ direction: 'out', amount: 60, title: 'Royalty clawback · "Old Frame"' });
        expect(resolveLedgerRow({ ...base, kind: 'transfer', fromAccountId: 'me', toAccountId: 'bo', toName: 'Bo', grossAmount: 200, taxAmount: 10, netAmount: 190 }, 'me', en, false)).toMatchObject({ direction: 'out', amount: 200, detail: '10 fee included' });
    });

    it('renders the full PointsLedgerDialog with wallet chips, All/Income/Spent filters, and error retry', async () => {
        const entry = (id: string, extra: object) => ({ id, at: 1_766_000_000_000, actorId: 'x', grossAmount: 100, taxAmount: 0, netAmount: 100, ...extra });
        const wallet = { earnedPoints: 2000, bonusPoints: 1000, royaltyPoints: 60, transferInPoints: 95, spentPoints: 300, transferOutPoints: 100, availablePoints: 2755 };
        points.ledger.mockResolvedValue({
            wallet,
            entries: [
                entry('grant', { kind: 'admin_grant', direction: 'in', amount: 1000 }),
                entry('royalty', { kind: 'workshop_royalty', direction: 'in', amount: 60, itemNameEn: 'Fox Frame', fromName: 'Bo' }),
                entry('buy', { kind: 'shop_redeem', direction: 'out', amount: 300, itemNameEn: 'Star Frame' }),
                entry('custom', { kind: 'personal_custom', direction: 'out', amount: 1000, customSlot: 'title', note: 'Skywalker' }),
            ],
        });
        const tree = render(React.createElement(PointsLedgerDialog, { onClose: vi.fn() }));
        await settle();
        expect(points.ledger).toHaveBeenCalledWith(100);
        expect(text(byId(tree, 'points-ledger-available')[0])).toBe('2755');
        for (const chip of ['earned', 'bonus', 'royalty', 'received', 'spent', 'sent']) {
            expect(byId(tree, `points-ledger-chip-${chip}`)).toHaveLength(1);
        }
        const rowIds = () => tree.root.findAll((n: any) => typeof n.type === 'string' && /^points-ledger-(grant|royalty|buy|custom)$/.test(n.props.testID ?? '')).map((n: any) => n.props.testID);
        expect(rowIds()).toEqual(['points-ledger-grant', 'points-ledger-royalty', 'points-ledger-buy', 'points-ledger-custom']);
        const filter = byId(tree, 'points-ledger-filter')[0];
        act(() => filter.props.onChange('in'));
        expect(rowIds()).toEqual(['points-ledger-grant', 'points-ledger-royalty']);
        act(() => filter.props.onChange('out'));
        expect(rowIds()).toEqual(['points-ledger-buy', 'points-ledger-custom']);

        // Failure shows retry and recovers cleanly.
        points.ledger.mockRejectedValueOnce(new Error('offline'));
        const failed = render(React.createElement(PointsLedgerDialog, { onClose: vi.fn() }));
        await settle();
        expect(byId(failed, 'points-ledger-retry')).toHaveLength(1);
        await act(async () => { await byId(failed, 'points-ledger-retry')[0].props.onPress(); });
        expect(byId(failed, 'points-ledger-retry')).toHaveLength(0);
        expect(byId(failed, 'points-ledger-buy')).toHaveLength(1);
    });

    it('aligns inline HonorTitleBadge sm and HonorBadgePill on the exact 22px height scale', () => {
        const smTitle = render(React.createElement(HonorTitleBadge, { titleId: 'title:member_custom', label: 'Oracle', size: 'sm' }));
        const smStyle = smTitle.root.findByType('View').props.style;
        expect(smStyle).toMatchObject({ minHeight: 22, borderRadius: 6 });
        expect(smStyle.boxShadow).toBeUndefined();
        const smText = smTitle.root.findByType('Text').props.style;
        expect(smText).toMatchObject({ fontSize: 11, lineHeight: 16 });

        const mdTitle = render(React.createElement(HonorTitleBadge, { titleId: 'title:member_custom', label: 'Oracle', size: 'md' }));
        const mdStyle = mdTitle.root.findByType('View').props.style;
        expect(mdStyle).toMatchObject({ minHeight: 34, borderRadius: 11 });
        expect(mdStyle.boxShadow).toContain('inset');

        const pill = render(React.createElement(HonorBadgePill, { look: { id: 'p', icon: 'ribbon', metal: 'gold' } as any, label: 'MVP' }));
        const pillStyle = pill.root.findByType('View').props.style;
        expect(pillStyle).toMatchObject({ height: 22, paddingLeft: 3, paddingRight: 8 });
    });
});
