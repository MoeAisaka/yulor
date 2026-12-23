import * as React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    member: null as any,
    viewerId: 'me',
    shop: {} as Record<string, any>,
    config: { leaderboardEnabled: true, honorsEnabled: true, pointsShopEnabled: true, holidayFramesEnabled: true, feedbackBoardEnabled: true },
}));
const spies = vi.hoisted(() => ({ show: vi.fn(), cheer: vi.fn(), patch: vi.fn() }));

vi.mock('react-native', () => ({
    Image: 'Image', View: 'View', ScrollView: 'ScrollView', Platform: { OS: 'web' }, useWindowDimensions: () => ({ width: 390, height: 800 }),
}));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: { dark: false, colors: { surface: 'white', surfaceHigh: 'gainsboro', divider: 'silver', text: 'black', textSecondary: 'gray', textDestructive: 'red' } } }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'en' }));
vi.mock('@/modal', () => ({ Modal: { show: spies.show } }));
vi.mock('@/components/ui/tokens', () => ({ lmcElevation: () => ({}) }));
vi.mock('../lmcColors', () => ({ lmcColors: () => ({ brand: 'blue', brandInk: 'navy', subtle: 'whitesmoke' }) }));
vi.mock('@/sync/apiLeaderboard', () => ({ toggleLeaderboardCheer: spies.cheer }));
vi.mock('@/sync/apiHonors', async (load) => ({
    ...(await load<typeof import('@/sync/apiHonors')>()),
    resolveHonorBadgeMeta: (id: string) => ({ id, nameZh: id, nameEn: id, icon: 'ribbon', metal: 'gold' }),
}));
vi.mock('@/sync/apiAccounts', () => ({ accountRequest: vi.fn() }));
vi.mock('../christmasSkinArt', () => ({ resolveSvgFactory: () => (tag: string, props: any, ...children: any[]) => React.createElement(tag, props, ...children) }));
vi.mock('@/sync/useMemberHonors', () => ({
    useCustomShopCosmetic: (id: string | null) => (id ? state.shop[id] ?? null : null),
    useHonorAssetUrl: (url: string | null | undefined) => (url ? `blob:${url}` : null),
    useMemberHonor: () => ({ member: state.member, directory: { viewer: { accountId: state.viewerId } }, communityConfig: state.config }),
    patchHonorDirectoryCheer: spies.patch,
}));
vi.mock('./MemberFramedAvatar', () => ({ MemberFramedAvatar: 'MemberFramedAvatar' }));
vi.mock('../ChristmasAvatarFrame', () => ({ ChristmasAvatarFrame: 'ChristmasAvatarFrame' }));
vi.mock('../NewYearAvatarFrame', () => ({ NewYearAvatarFrame: 'NewYearAvatarFrame' }));
vi.mock('../HolidayAvatarFrame', () => ({ HolidayAvatarFrame: 'HolidayAvatarFrame' }));
vi.mock('../holidaySkinArt', () => ({ isExtendedHolidaySkin: () => false }));
vi.mock('@/components/usage/leaderboard/MemberAvatar', () => ({ MemberAvatar: 'MemberAvatar' }));

import { AVATAR_FRAME_PALETTES } from '@/utils/lmc/honorFramePalettes';
import { HONOR_FRAME_IDS, SHOP_BANNER_IDS, SHOP_FRAME_IDS, type ShopFrameId } from '@/sync/apiHonors';
import { AvatarFrameOverlay } from './AvatarFrameOverlay';
import { HonorAvatarFrame } from './HonorAvatarFrame';
import { honorFrameShapes } from './honorFrameGeometry';
import { ProfileBannerArt } from './ProfileBannerArt';
import { ShopRarityPill } from './ShopRarityPill';
import { MemberIdentityChip } from './MemberIdentityChip';
import { MemberMiniProfileCard } from './MemberMiniProfileCard';
import { ProfileHonorBlock } from './LeaderboardHonors';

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
        expect([...ids].sort()).toEqual([...HONOR_FRAME_IDS, ...SHOP_FRAME_IDS].sort());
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
        const points = honorFrameShapes(`shop:frame_${name}` as ShopFrameId).flatMap((shape): Array<[number, number]> =>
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
        const mine = render(React.createElement(ProfileHonorBlock, { accountId: 'a', isMe: true, compact: false, onOpenCommunity: open }));
        act(() => byId(mine, 'leaderboard-honor-shop')[0].props.onPress());
        act(() => byId(mine, 'leaderboard-honor-customize')[0].props.onPress());
        expect(open.mock.calls).toEqual([['shop'], ['wardrobe']]);
        const other = render(React.createElement(ProfileHonorBlock, { accountId: 'a', isMe: false, compact: false, onOpenCommunity: open }));
        expect(byId(other, 'leaderboard-honor-shop')).toHaveLength(0);
        expect(byId(other, 'leaderboard-honor-customize')).toHaveLength(0);
        state.config = { ...state.config, pointsShopEnabled: false };
        const noShop = render(React.createElement(ProfileHonorBlock, { accountId: 'a', isMe: true, compact: false, onOpenCommunity: open }));
        expect(byId(noShop, 'leaderboard-honor-shop')).toHaveLength(0);
        expect(byId(noShop, 'leaderboard-honor-customize')).toHaveLength(1);
        state.config = { ...state.config, pointsShopEnabled: true };
    });
});
