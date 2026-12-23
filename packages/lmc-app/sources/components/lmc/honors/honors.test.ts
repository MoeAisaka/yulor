import * as React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    member: null as any,
    viewerId: 'me',
    config: { leaderboardEnabled: true, honorsEnabled: true, pointsShopEnabled: true, holidayFramesEnabled: true, feedbackBoardEnabled: true },
}));
const spies = vi.hoisted(() => ({ show: vi.fn(), cheer: vi.fn(), patch: vi.fn() }));

vi.mock('react-native', () => ({
    View: 'View', ScrollView: 'ScrollView', Platform: { OS: 'web' }, useWindowDimensions: () => ({ width: 390, height: 800 }),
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
vi.mock('@/sync/apiHonors', () => ({
    resolveHonorBadgeMeta: (id: string) => ({ id, nameZh: id, nameEn: id, icon: 'ribbon', metal: 'gold' }),
}));
vi.mock('@/sync/useMemberHonors', () => ({
    useMemberHonor: () => ({ member: state.member, directory: { viewer: { accountId: state.viewerId } }, communityConfig: state.config }),
    patchHonorDirectoryCheer: spies.patch,
}));
vi.mock('./MemberFramedAvatar', () => ({ MemberFramedAvatar: 'MemberFramedAvatar' }));
vi.mock('./ProfileBannerArt', () => ({ ProfileBannerArt: 'ProfileBannerArt' }));
vi.mock('@/components/usage/leaderboard/MemberAvatar', () => ({ MemberAvatar: 'MemberAvatar' }));

import { AVATAR_FRAME_PALETTES } from '@/utils/lmc/honorFramePalettes';
import { honorFrameShapes } from './honorFrameGeometry';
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
    it('draws all sixteen frames and keeps the companion-dot corner clear', () => {
        const ids = Object.keys(AVATAR_FRAME_PALETTES) as Array<keyof typeof AVATAR_FRAME_PALETTES>;
        expect(ids).toHaveLength(16);
        for (const id of ids) {
            const shapes = honorFrameShapes(id);
            expect(shapes.length, id).toBeGreaterThan(1);
            for (const shape of shapes) {
                const points: Array<[number, number]> = shape.kind === 'dot'
                    ? [[shape.cx, shape.cy]]
                    : shape.kind === 'fill'
                        ? shape.d.slice(1, -1).split('L').map((pair) => pair.split(' ').map(Number) as [number, number])
                        : arcPoints(shape.d);
                expect(points.filter(([x, y]) => x > 26 && y > 26), id).toEqual([]);
            }
        }
    });
});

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
