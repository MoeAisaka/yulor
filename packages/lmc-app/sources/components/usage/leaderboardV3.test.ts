import '@/components/lmc/honors/bundledImageTestSetup';
import React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import TestRenderer, { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ accountRequest: vi.fn(), modalShow: vi.fn(), copy: vi.fn() }));

vi.mock('react-native', () => {
    const ReactLib = require('react');
    const el = (name: string) => ({ children, ...props }: any) => ReactLib.createElement(name, props, children);
    return {
        Platform: { OS: 'web' },
        View: el('View'),
        ScrollView: el('ScrollView'),
        ActivityIndicator: el('ActivityIndicator'),
        Image: el('Image'),
        useWindowDimensions: () => ({ width: 1000, height: 800 }),
    };
});
vi.mock('react-native-unistyles', () => ({
    StyleSheet: { create: (styles: any) => (typeof styles === 'function' ? styles({ colors: {} }, {}) : styles), hairlineWidth: 1 },
    useUnistyles: () => ({ theme: { dark: false, colors: { text: '#111', textSecondary: '#666', divider: '#eee', surface: '#fff' } } }),
}));
vi.mock('@expo/vector-icons', () => {
    const ReactLib = require('react');
    return { Ionicons: (props: any) => ReactLib.createElement('Ionicons', props) };
});
vi.mock('@/components/InteractionPressable', () => {
    const ReactLib = require('react');
    return {
        InteractionPressable: ({ children, style, ...props }: any) =>
            ReactLib.createElement('Pressable', { ...props, style: typeof style === 'function' ? style({ pressed: false }) : style }, children),
    };
});
vi.mock('@/components/StyledText', () => {
    const ReactLib = require('react');
    return { Text: ({ children, ...props }: any) => ReactLib.createElement('Text', props, children) };
});
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/modal', () => ({ Modal: { show: (...args: any[]) => mocks.modalShow(...args) } }));
vi.mock('@/text', () => ({
    getDateLocale: () => 'en-US',
    getCurrentLanguage: () => 'en',
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key}:${Object.values(params).join(',')}` : key),
}));
vi.mock('@/components/lmc/lmcColors', () => ({
    withAlpha: (color: string) => color,
    lmcColors: () => ({ brand: '#111', onBrand: '#fff', brandInk: '#2563eb', brandSoft: '#eef', brandBorder: '#99f', subtle: '#f3f3f3', tertiary: '#999' }),
}));
vi.mock('@/components/ui/tokens', () => ({ uiStableGutter: {}, uiTones: () => ({ success: { fg: '#0a0' }, warning: { fg: '#a60' } }) }));
vi.mock('react-native-reanimated', () => {
    const ReactLib = require('react');
    const el = (name: string) => ({ children, ...props }: any) => ReactLib.createElement(name, props, children);
    const builder: any = { duration: () => builder, delay: () => builder, withInitialValues: () => builder };
    return {
        default: { View: el('AnimatedView'), createAnimatedComponent: (C: any) => C },
        Easing: { bezier: () => (x: number) => x },
        FadeInDown: builder,
        useReducedMotion: () => true,
        useSharedValue: (v: any) => ({ value: v }),
        useAnimatedProps: (fn: () => any) => fn(),
        useAnimatedStyle: (fn: () => any) => fn(),
        withDelay: (_d: number, v: any) => v,
        withTiming: (v: any) => v,
    };
});
vi.mock('react-native-svg', () => {
    const ReactLib = require('react');
    const el = (name: string) => ({ children, ...props }: any) => ReactLib.createElement(name, props, children);
    return {
        default: el('Svg'), Circle: el('Circle'), G: el('G'), Line: el('Line'), Polygon: el('Polygon'), Text: el('SvgText'),
        Defs: el('Defs'), LinearGradient: el('LinearGradient'), RadialGradient: el('RadialGradient'), Stop: el('Stop'),
        Path: el('Path'), Rect: el('Rect'), Ellipse: el('Ellipse'),
    };
});
vi.mock('@/components/lmc/UtilityDialog', () => {
    const ReactLib = require('react');
    return { UtilityDialog: ({ children, ...props }: any) => ReactLib.createElement('UtilityDialog', props, children) };
});
vi.mock('@/utils/lmc/flexCardExport', async (importOriginal) => ({ ...(await importOriginal<any>()), copyFlexCardPng: (...args: any[]) => mocks.copy(...args) }));
vi.mock('@/sync/apiAccounts', () => ({ accountRequest: (...args: any[]) => mocks.accountRequest(...args) }));

import { TierCrest } from './leaderboard/TierCrest';
import { AxisMedal } from './leaderboard/AxisMedal';
import { MemberAvatar, safeAvatarUrl } from './leaderboard/MemberAvatar';
import { Podium } from './leaderboard/Podium';
import { FlexCardModal, flexCardInputFor } from './leaderboard/FlexCardModal';
import { InputsGrid, ProfileCard } from './leaderboard/ProfileCard';
import { PurityGauge } from './leaderboard/AchievementBadge';
import { BoardTabRail, formatCountdown, leaderboardZoneOf, TierGallery } from './leaderboard/ArenaParts';
import { buildFlexCardSvg, escapeXml, FLEX_CARD_HEIGHT, FLEX_CARD_WIDTH } from '@/utils/lmc/flexCardExport';
import { AXIS_MEDAL_ART, leaderboardV3Palette } from '@/utils/lmc/leaderboardV3Tokens';

const textOf = (node: any): string => node.children.map((child: any) => (typeof child === 'string' ? child : textOf(child))).join('');

function member(overrides: Record<string, unknown> = {}) {
    return {
        accountId: 'a', displayName: 'Ada', department: null, isMe: false, rank: 2,
        totalPoints: 150, usagePoints: 100, knowledgePoints: 30, ecosystemPoints: 20,
        tier: { level: 2, key: 'practitioner', minPoints: 100, nextMinPoints: 300 },
        parts: {
            usage: { activeDays: 1, activeHours: 1, requests: 1, tokens: 1, channels: 1 },
            knowledge: { businessMemories: 1, purityBonus: 1, sharedAll: 1 },
            ecosystem: { published: 1, promoted: 0, subscribers: 1, invocations: 1, likes: 1 },
        },
        inputs: {
            usage: { activeDays: 3, netActiveHours: 3, requests: 40, totalTokens: 1000, activeChannels: 3 },
            knowledge: { businessMemories: 12, purityRatio: 0.9, sharedAllContributions: 1, totalMemories: 13, highImportanceMemories: 10 },
            ecosystem: { publishedSharedCount: 1, promotedCount: 0, uniqueSubscribers: 1, effectiveInvocations: 2, receivedLikes: 1 },
        },
        medals: [{ axis: 'purity', place: 1 }, { axis: 'reach', place: 2 }, { axis: 'focus', place: 3 }, { axis: 'crystals', place: 3 }],
        streakDays: 6,
        ...overrides,
    } as any;
}

async function mount(element: React.ReactElement) {
    let tree: any;
    await act(async () => { tree = TestRenderer.create(element); });
    return tree;
}

describe('leaderboard v3 craft components', () => {
    beforeEach(() => { mocks.copy.mockReset(); });

    it('draws five distinct crests with per-instance gradient ids that never collide', async () => {
        const tree = await mount(React.createElement('View', null,
            ...[1, 2, 3, 4, 5].map((level) => React.createElement(TierCrest, { key: level, level })),
            React.createElement(TierCrest, { key: 'dup', level: 5, testID: 'dup' })));
        for (const level of [1, 2, 3, 4, 5]) expect(tree.root.findAllByProps({ testID: `leaderboard-crest-${level}` }).length).toBeGreaterThan(0);
        const ids = tree.root.findAll((n: any) => n.type === 'LinearGradient').map((n: any) => n.props.id);
        expect(ids.length).toBe(12);
        expect(new Set(ids).size).toBe(ids.length);
        // Each level carries its own emblem geometry.
        const signature = (level: number) => tree.root.findAllByProps({ testID: `leaderboard-crest-${level}` })[0].findAll((n: any) => ['Path', 'Polygon', 'Circle'].includes(n.type)).length;
        expect(new Set([1, 2, 3, 4, 5].map(signature)).size).toBeGreaterThan(3);
        // Out-of-range levels clamp.
        const clamped = await mount(React.createElement(TierCrest, { level: 99 }));
        expect(clamped.root.findAllByProps({ testID: 'leaderboard-crest-5' }).length).toBeGreaterThan(0);
    });

    it('gives each podium place its own heraldic shape for cards without the badge picture', () => {
        expect(new Set([1, 2, 3].map((place) => AXIS_MEDAL_ART[place].body)).size).toBe(3);
        // Rosette: 24 alternating points. Octagon: 8. Shield: curves down to a point.
        expect(AXIS_MEDAL_ART[1].body.split('L')).toHaveLength(24);
        expect(AXIS_MEDAL_ART[2].body.split('L')).toHaveLength(8);
        expect(AXIS_MEDAL_ART[3].body).toMatch(/C.*16 30\.8/);
        expect(AXIS_MEDAL_ART[2].crown).toBeUndefined();
        expect(AXIS_MEDAL_ART[3].behind).toBeUndefined();
    });

    it('stamps axis medals in metal with the existing testID and tooltip contract', async () => {
        const tree = await mount(React.createElement(AxisMedal, { medal: { axis: 'purity', place: 1 }, size: 28 }));
        const button = tree.root.findAll((n: any) => n.type === 'Pressable' && n.props.testID === 'leaderboard-medal-purity-1')[0];
        expect(button.props.accessibilityLabel).toBe('lmc.leaderboard.medalTooltip:lmc.leaderboard.axisPurity,1');
        // The axis' own enamel badge, with the place on a pip in that place's metal.
        const pip = (root: any, id: string) => root.findAll((n: any) => n.type === 'View' && n.props.testID === `leaderboard-medal-pip-${id}`)[0];
        const flat = (style: any) => Object.assign({}, ...[style].flat(3).filter(Boolean));
        expect(String(button.findByType('Image').props.source)).toContain('badge-axis-purity.webp');
        const { gold, silver, bronze } = leaderboardV3Palette({ dark: false }).metals;
        expect(textOf(pip(tree.root, 'purity-1'))).toBe('#1');
        for (const [place, metal] of [[1, gold], [2, silver], [3, bronze]] as const) {
            const small = await mount(React.createElement(AxisMedal, { medal: { axis: 'reach', place }, size: 18 }));
            expect(flat(pip(small.root, `reach-${place}`).props.style)).toMatchObject({ backgroundColor: metal.mid, borderColor: metal.rim });
            // Too small for a number; the label still says it.
            expect(textOf(pip(small.root, `reach-${place}`))).toBe('');
        }
        await act(async () => button.props.onPress({ stopPropagation: () => {} }));
        expect(textOf(tree.root)).toContain('lmc.leaderboard.medalTooltip');
    });

    it('shows the real avatar inside the tier ring and falls back to a monogram on missing or failed images', async () => {
        const tree = await mount(React.createElement(MemberAvatar, { name: 'ada', avatarUrl: 'https://img.example/a.png', level: 4, size: 48, testID: 'av' }));
        const image = tree.root.findAll((n: any) => n.type === 'Image')[0];
        expect(image.props.source).toEqual({ uri: 'https://img.example/a.png' });
        await act(async () => image.props.onError());
        expect(tree.root.findAll((n: any) => n.type === 'Image')).toHaveLength(0);
        expect(textOf(tree.root.findAll((n: any) => n.props.testID === 'av-monogram' && n.type === 'Text')[0])).toBe('A');
        const none = await mount(React.createElement(MemberAvatar, { name: '', avatarUrl: 'javascript:alert(1)', level: 1 }));
        expect(none.root.findAll((n: any) => n.type === 'Image')).toHaveLength(0);
        expect(textOf(none.root)).toBe('?');
        expect(safeAvatarUrl(' data:image/png;base64,AA ')).toBe('data:image/png;base64,AA');
        expect(safeAvatarUrl('/files/avatars/a.png')).toBe('/files/avatars/a.png');
        expect(safeAvatarUrl('//evil.example/a.png')).toBeNull();
        expect(safeAvatarUrl('data:image/svg+xml;base64,AA')).toBeNull();
        expect(safeAvatarUrl('file:///etc/passwd')).toBeNull();
    });

    it('reserves the width of both weights in every board tab, selected or not', async () => {
        const tabs = (['focus', 'purity'] as const).map((board) => ({ board, leader: null, count: 1 })) as any;
        const shapes: string[][] = [];
        for (const value of ['focus', 'purity'] as const) {
            const tree = await mount(React.createElement(BoardTabRail, { tabs, value, onChange: () => {}, showHints: false }));
            const ghosts = tree.root.findAll((n: any) => n.type === 'Text' && n.props['aria-hidden']);
            expect(ghosts).toHaveLength(4);
            for (const ghost of ghosts) expect(Object.assign({}, ...[ghost.props.style].flat(3).filter(Boolean))).toMatchObject({ height: 0, opacity: 0 });
            shapes.push(ghosts.map((n: any) => JSON.stringify(n.props.style)));
        }
        expect(shapes[0]).toEqual(shapes[1]);
    });

    it('opens a floating zero-layout-shift board guide popover on tap for touch devices', async () => {
        const tabs = (['total', 'focus'] as const).map((board) => ({ board, leader: null, count: 1 })) as any;
        const tree = await mount(React.createElement(BoardTabRail, { tabs, value: 'focus', onChange: () => {}, showHints: false, narrow: true }));
        expect(tree.root.findAll((n: any) => n.props.testID === 'leaderboard-board-guide-popover')).toHaveLength(0);
        const trigger = tree.root.findAll((n: any) => n.props.testID === 'leaderboard-board-guide-trigger')[0];
        expect(trigger).toBeTruthy();
        await act(async () => trigger.props.onPress());
        const popover = tree.root.findAll((n: any) => n.props.testID === 'leaderboard-board-guide-popover')[0];
        expect(popover).toBeTruthy();
        const flatStyle = Object.assign({}, ...[popover.props.style].flat(3).filter(Boolean));
        expect(flatStyle.position).toBe('absolute');
    });

    it('draws the purity arc flat-ended, without a centre dot, and only once there is purity', async () => {
        const gauge = async (purity: number) => {
            const tree = await mount(React.createElement(PurityGauge, { purity, breakdown: null }));
            expect(tree.root.findAll((n: any) => n.type === 'Circle')).toHaveLength(0);
            const paths = tree.root.findAll((n: any) => n.type === 'Path');
            expect(new Set(paths.map((n: any) => `${n.props.d}|${n.props.strokeWidth}|${n.props.strokeLinecap}`)).size).toBe(1);
            expect(paths[0].props.strokeLinecap).toBe('butt');
            return paths.slice(1).map((n: any) => n.props.strokeDashoffset);
        };
        const length = Math.PI * 42;
        expect(await gauge(0)).toEqual([]);
        expect(await gauge(Number.NaN)).toEqual([]);
        expect((await gauge(0.96))[0]).toBeCloseTo(length * 0.04, 1);
        expect(await gauge(1)).toEqual([0]);
    });

    it('builds a self-contained, escaped 720x1120 flex card SVG', () => {
        const input = flexCardInputFor(member({ displayName: 'A<b>&"c' }), null, 'This week');
        const svg = buildFlexCardSvg(input);
        expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
        expect(svg).toContain(`width="${FLEX_CARD_WIDTH}" height="${FLEX_CARD_HEIGHT}"`);
        expect(svg).toContain('A&lt;b&gt;&amp;&quot;c');
        expect(svg).not.toContain('A<b>');
        expect(svg).toContain('#2');
        // The mocked translator returns a long key, which the card shortens; the wiring and a real label are checked apart.
        expect(input).toMatchObject({ streakValue: 'lmc.leaderboard.streakDays:6', streakCaption: 'lmc.leaderboard.streakTitle', streakActive: true });
        expect(buildFlexCardSvg({ ...input, streakValue: '🔥 6d' })).toContain('🔥 6d');
        expect(input.split.map((part) => part.key)).toEqual(['usage', 'knowledge', 'ecosystem']);
        expect(svg).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
        expect((svg.match(/<g data-medal="[123]"/g) ?? []).length).toBe(3);
        expect(escapeXml(`'`)).toBe('&apos;');
        // No streak: the period's active days take the column.
        expect(flexCardInputFor(member({ streakDays: 0 }), null, 'This week')).toMatchObject({ streakCaption: 'lmc.leaderboard.inActiveDays', streakActive: false });
    });

    it('puts the member’s department and equipped title on the card', () => {
        const input = flexCardInputFor(member({ department: { topDeptId: 'd', topDeptName: 'Design' } }), null, 'This week', { equippedTitle: { id: 't', zh: '称号', en: 'Archivist' }, department: null } as any);
        expect(input).toMatchObject({ department: 'Design', title: 'Archivist', monogram: 'A' });
        const svg = buildFlexCardSvg(input);
        expect(svg).toContain('Archivist');
        expect(svg).toContain('Design · ');
        expect(flexCardInputFor(member(), null, 'This week')).toMatchObject({ department: null, title: null });
    });

    it('copies the flex card image on web and reports the outcome', async () => {
        mocks.copy.mockResolvedValueOnce('copied').mockResolvedValueOnce('downloaded');
        const onClose = vi.fn();
        const tree = await mount(React.createElement(FlexCardModal, { entry: member(), axes: null, periodLabel: 'This week', onClose }));
        // The dialog shows the exported SVG itself, with its words as one label.
        const label = tree.root.findAllByProps({ testID: 'leaderboard-flex-card' })[0].props.accessibilityLabel;
        for (const part of ['Ada', '#2', 'lmc.leaderboard.purityGaugeTitle', 'lmc.leaderboard.axisInfluence', 'lmc.leaderboard.axisPurity #1']) expect(label).toContain(part);
        const shown = decodeURIComponent(tree.root.findAll((n: any) => n.type === 'Image' && n.props.testID === 'leaderboard-flex-art')[0].props.source.uri.split(',').slice(1).join(','));
        expect(shown.startsWith('<svg')).toBe(true);
        expect(shown).toContain('data-monogram');
        expect(shown).not.toContain('>CP<');
        const copy = () => tree.root.findAll((n: any) => n.type === 'Pressable' && n.props.testID === 'leaderboard-flex-copy')[0];
        await act(async () => { copy().props.onPress(); await Promise.resolve(); });
        expect(mocks.copy).toHaveBeenCalledTimes(1);
        // What you see is what you copy.
        expect(mocks.copy.mock.calls[0][0]).toBe(shown);
        expect(textOf(tree.root.findAll((n: any) => n.props.testID === 'leaderboard-flex-status' && n.type === 'Text')[0])).toBe('lmc.leaderboard.flexCopied');
        await act(async () => { copy().props.onPress(); await Promise.resolve(); });
        expect(textOf(tree.root.findAll((n: any) => n.props.testID === 'leaderboard-flex-status' && n.type === 'Text')[0])).toBe('lmc.leaderboard.flexDownloaded');
        await act(async () => tree.root.findAll((n: any) => n.type === 'Pressable' && n.props.testID === 'leaderboard-flex-close')[0].props.onPress());
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('fills the profile with a crest progress ring, purity gauge, eight-slot cabinet and dual CTA', async () => {
        const onFlex = vi.fn();
        const onLocate = vi.fn();
        const tree = await mount(React.createElement(ProfileCard, {
            entry: member(), axes: null, myAxes: null, period: 'week', mode: 'member', variant: 'side', hasMe: true, hasLeader: true, onFlex, onLocate,
        }));
        expect(tree.root.findAllByProps({ testID: 'leaderboard-profile-crest' }).length).toBeGreaterThan(0);
        expect(textOf(tree.root.findAllByProps({ testID: 'leaderboard-purity-gauge' })[0])).toMatch(/CP \d+%/);
        const tiles = tree.root.findAll((n: any) => n.type === 'View' && /^leaderboard-trophy-[a-zA-Z]+$/.test(n.props.testID ?? '') && n.props.testID !== 'leaderboard-trophy-cabinet');
        expect(tiles).toHaveLength(8);
        const tri = tiles.find((n: any) => n.props.testID === 'leaderboard-trophy-triChannel');
        const flame = tiles.find((n: any) => n.props.testID === 'leaderboard-trophy-streakFlame');
        expect(tri.props.accessibilityState).toEqual({ disabled: false });
        expect(flame.props.accessibilityState).toEqual({ disabled: true });
        expect(flame.props.accessibilityLabel).toBe('lmc.leaderboard.achStreakFlame · lmc.leaderboard.achMissingStreakFlame:8');
        // Earned or not, each slot shows its enamel badge; a missing one is engraved, not padlocked.
        expect(tiles.every((tile: any) => tile.findAll((n: any) => n.type === 'Image').length === 1)).toBe(true);
        expect(flame.findAll((n: any) => n.type === 'Ionicons')).toHaveLength(0);
        const metric = (key: string) => textOf(tree.root.findAll((n: any) => n.type === 'View' && n.props.testID === `leaderboard-metric-${key}`)[0]);
        expect(metric('rank')).toContain('#2');
        expect(metric('purity')).toMatch(/\d+%/);
        expect(metric('streak')).toContain('lmc.leaderboard.streakTitle');
        expect(tree.root.findAll((n: any) => n.type === 'View' && n.props.testID === 'leaderboard-points-split')).toHaveLength(1);
        expect(tree.root.findAll((n: any) => n.type === 'View' && n.props.testID === 'leaderboard-trophy-progress-streakFlame')).toHaveLength(1);
        await act(async () => tree.root.findAll((n: any) => n.type === 'Pressable' && n.props.testID === 'leaderboard-profile-flex')[0].props.onPress());
        await act(async () => tree.root.findAll((n: any) => n.type === 'Pressable' && n.props.testID === 'leaderboard-profile-locate')[0].props.onPress());
        expect(onFlex).toHaveBeenCalledTimes(1);
        expect(onLocate).toHaveBeenCalledTimes(1);
        // Inline mobile drawer still exposes the primary Flex Card CTA and uses 2-column trophy tiles.
        const inlineTree = await mount(React.createElement(ProfileCard, {
            entry: member(), axes: null, myAxes: null, period: 'week', mode: 'mine', variant: 'inline', hasMe: true, hasLeader: true, onFlex, onLocate,
        }));
        expect(inlineTree.root.findAll((n: any) => n.type === 'Pressable' && n.props.testID === 'leaderboard-profile-flex')).toHaveLength(1);
        expect(inlineTree.root.findAll((n: any) => n.type === 'Pressable' && n.props.testID === 'leaderboard-profile-locate')).toHaveLength(0);
        const cabinet = inlineTree.root.findAll((n: any) => n.type === 'View' && n.props.testID === 'leaderboard-trophy-cabinet')[0];
        const firstSlotStyle = cabinet.children[0].props.style;
        const slotWidth = Array.isArray(firstSlotStyle)
            ? firstSlotStyle.find((s: any) => s && typeof s === 'object' && 'width' in s)?.width
            : firstSlotStyle?.width;
        expect(slotWidth).toBe('50%');
    });

    it('marks the current tier in the gallery and zones the ledger', async () => {
        const tiers = [1, 2, 3, 4, 5].map((level) => ({ level, key: ['explorer', 'practitioner', 'builder', 'architect', 'evangelist'][level - 1], minPoints: (level - 1) * 100 }));
        const tree = await mount(React.createElement(TierGallery, { tiers, currentLevel: 3, narrow: false }));
        const item = tree.root.findAll((n: any) => n.type === 'View' && n.props.testID === 'leaderboard-tier-gallery-3')[0];
        expect(item.props.accessibilityLabel).toBe('lmc.leaderboard.currentTier LV.3');
        expect(textOf(item)).toContain('lmc.leaderboard.currentTier');
        expect(textOf(tree.root)).toContain('≥ 400');
        expect(leaderboardZoneOf(3, 20)).toBe('podium');
        expect(leaderboardZoneOf(6, 20)).toBe('sprint');
        expect(leaderboardZoneOf(7, 20)).toBe('steady');
        const now = Date.UTC(2026, 0, 1);
        expect(formatCountdown(now + 2 * 86_400_000 + 3 * 3_600_000 + 4 * 60_000, now)).toBe('lmc.leaderboard.settleDays:2,03:04');
        expect(formatCountdown(now + 3_661_000, now)).toBe('01:01:01');
        expect(formatCountdown(now - 1, now)).toBe('lmc.leaderboard.settleSoon');
    });

    it('drops the metallic tier rim on MemberAvatar when wearing a custom or workshop frame while keeping it for bare or seasonal frames', async () => {
        const findAvatarView = (tree: any, testID: string) =>
            tree.root.find((n: any) => n.type === 'View' && n.props?.testID === testID);

        const bare = await mount(React.createElement(MemberAvatar, { name: 'Ada', level: 4, size: 48, testID: 'av-bare' }));
        const bareNode = findAvatarView(bare, 'av-bare');
        expect(bareNode.props.style.borderWidth).toBe(2);

        const seasonal = await mount(React.createElement(MemberAvatar, { name: 'Ada', level: 4, size: 48, frameId: 'seasonal:christmas', holidayFramesEnabled: true, testID: 'av-xmas' }));
        const seasonalNode = findAvatarView(seasonal, 'av-xmas');
        expect(seasonalNode.props.style.borderWidth).toBe(2);

        const custom = await mount(React.createElement(MemberAvatar, { name: 'Ada', level: 4, size: 48, frameId: 'shop:custom_frame_ak_theresa_crown_frame', honorsEnabled: true, testID: 'av-custom' }));
        const customNode = findAvatarView(custom, 'av-custom');
        expect(customNode.props.style.borderWidth).toBeUndefined();
        expect(customNode.props.style.backgroundColor).toBe('transparent');
        expect(customNode.props.style.padding).toBe(3);

        const honorsOff = await mount(React.createElement(MemberAvatar, { name: 'Ada', level: 4, size: 48, frameId: 'shop:custom_frame_ak_theresa_crown_frame', honorsEnabled: false, testID: 'av-off' }));
        const offNode = findAvatarView(honorsOff, 'av-off');
        expect(offNode.props.style.borderWidth).toBe(2);
    });

    it('highlights selected Podium slot on its outer figure card border without an avatar ring and shows crown when unframed', async () => {
        const makeRow = (id: string, name: string, rank: number, points: number) => ({
            entry: {
                accountId: id,
                username: id,
                displayName: name,
                avatarUrl: null,
                department: null,
                tier: { level: 3, key: 'builder', minPoints: 200 },
            },
            rank,
            points,
        });
        const top = [makeRow('a1', 'Alice', 1, 900), makeRow('a2', 'Bob', 2, 700), makeRow('a3', 'Cara', 3, 500)];
        const tree = await mount(React.createElement(Podium, {
            top: top as any,
            board: 'total',
            narrow: false,
            selectedId: 'a2',
            onSelect: vi.fn(),
        }));
        const selectedCard = tree.root.find((n: any) => n.type === 'Pressable' && n.props?.testID === 'leaderboard-podium-a2');
        const unselectedCard = tree.root.find((n: any) => n.type === 'Pressable' && n.props?.testID === 'leaderboard-podium-a1');
        const flatStyle = (s: any) => Object.assign({}, ...(Array.isArray(s) ? s : [s]).filter(Boolean));
        expect(flatStyle(selectedCard.props.style).borderWidth).toBe(1);
        expect(flatStyle(selectedCard.props.style).borderColor).not.toBe('transparent');
        expect(flatStyle(selectedCard.props.style).backgroundColor).toBeTruthy();
        expect(flatStyle(unselectedCard.props.style).borderWidth).toBe(1);
        expect(flatStyle(unselectedCard.props.style).borderColor).toBe('transparent');
        expect(tree.root.findAll((n: any) => n.type === 'View' && n.props?.testID === 'leaderboard-podium-crown')).toHaveLength(1);
    });

    it('drops flex: 1 on InputsGrid groups in narrow column mode so tall ecosystem cards do not overflow', async () => {
        const flatStyle = (s: any) => Object.assign({}, ...(Array.isArray(s) ? s : [s]).filter(Boolean));
        const narrowTree = await mount(React.createElement(InputsGrid, { entry: member(), narrow: true }));
        for (const key of ['usage', 'knowledge', 'ecosystem']) {
            const node = narrowTree.root.find((n: any) => n.type === 'View' && n.props?.testID === `leaderboard-inputs-group-${key}`);
            const st = flatStyle(node.props.style);
            expect(st.flexGrow).toBe(0);
            expect(st.flexShrink).toBe(0);
            expect(st.flexBasis).toBe('auto');
        }
        const wideTree = await mount(React.createElement(InputsGrid, { entry: member(), narrow: false }));
        const wideNode = wideTree.root.find((n: any) => n.type === 'View' && n.props?.testID === 'leaderboard-inputs-group-ecosystem');
        expect(flatStyle(wideNode.props.style).flex).toBe(1);
    });
});
