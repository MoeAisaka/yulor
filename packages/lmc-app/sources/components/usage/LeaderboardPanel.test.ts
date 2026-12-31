import '@/components/lmc/honors/bundledImageTestSetup';
import React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import TestRenderer, { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ accountRequest: vi.fn(), modalShow: vi.fn(), width: 1000 }));

vi.mock('react-native', () => {
    const ReactLib = require('react');
    const el = (name: string) => ({ children, ...props }: any) => ReactLib.createElement(name, props, children);
    return {
        Platform: { OS: 'web' },
        View: el('View'),
        ScrollView: el('ScrollView'),
        ActivityIndicator: el('ActivityIndicator'),
        Image: el('Image'),
        useWindowDimensions: () => ({ width: mocks.width, height: 800 }),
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
vi.mock('@/sync/apiAccounts', () => ({ accountRequest: (...args: any[]) => mocks.accountRequest(...args) }));

import { LeaderboardPanel } from './LeaderboardPanel';
import { arcDash } from './leaderboard/progressMotion';

function member(id: string, name: string, usage: number, knowledge: number, ecosystem: number, rank: number, isMe = false) {
    return {
        accountId: id, displayName: name, department: { topDeptId: 'd1', topDeptName: 'Design' }, isMe, rank,
        totalPoints: usage + knowledge + ecosystem, usagePoints: usage, knowledgePoints: knowledge, ecosystemPoints: ecosystem,
        tier: { level: 2, key: 'practitioner', minPoints: 100, nextMinPoints: 300 },
        parts: {
            usage: { activeDays: 24, activeHours: 30, requests: 6, tokens: 9, channels: 15 },
            knowledge: { businessMemories: 16, purityBonus: 6, sharedAll: 40 },
            ecosystem: { published: 20, promoted: 0, subscribers: 15, invocations: 8, likes: 12 },
        },
        inputs: {
            usage: { activeDays: 2, netActiveHours: 3, requests: 40, totalTokens: 250_000, activeChannels: 2 },
            knowledge: { businessMemories: 2, purityRatio: 0.8, sharedAllContributions: 1 },
            ecosystem: { publishedSharedCount: 1, promotedCount: 0, uniqueSubscribers: 1, effectiveInvocations: 2, receivedLikes: 1 },
        },
    };
}

function board() {
    const entries = [member('a', 'Ada', 120, 10, 0, 1), member('b', 'Bo', 60, 50, 10, 2, true), member('c', 'Cy', 10, 0, 90, 3), member('d', 'Di', 5, 0, 0, 4)];
    return {
        period: 'week', tzOffsetMinutes: 0, generatedAt: 1, window: { sinceMs: 0, untilMs: 2 }, topDeptId: null, knowledgeSnapshotAt: null,
        tiers: [{ level: 1, key: 'explorer', minPoints: 0 }, { level: 2, key: 'practitioner', minPoints: 100 }, { level: 3, key: 'builder', minPoints: 300 }],
        departments: [{ topDeptId: 'd1', topDeptName: 'Design', memberCount: 3 }, { topDeptId: '__unassigned__', topDeptName: null, memberCount: 1 }],
        totalMembers: 4, entries, me: entries[1],
    };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const textOf = (node: any): string => node.children.map((child: any) => (typeof child === 'string' ? child : textOf(child))).join('');

describe('LeaderboardPanel', () => {
    beforeEach(() => {
        mocks.width = 1000;
        mocks.accountRequest.mockReset();
        mocks.modalShow.mockReset();
        mocks.accountRequest.mockImplementation(async () => board());
    });

    async function render() {
        let tree: any;
        await act(async () => {
            tree = TestRenderer.create(React.createElement(LeaderboardPanel));
            await flush();
        });
        return tree as any;
    }

    it('offers the shop beside the formula button and switches in place', async () => {
        const onOpenCommunity = vi.fn();
        let tree: any;
        await act(async () => {
            tree = TestRenderer.create(React.createElement(LeaderboardPanel, { onOpenCommunity }));
            await flush();
        });
        const entry = tree.root.findByProps({ testID: 'leaderboard-shop-entry' });
        expect(textOf(entry)).toBe('Shop');
        act(() => entry.props.onPress());
        expect(onOpenCommunity).toHaveBeenCalledWith('shop');
        await act(async () => tree.unmount());
    });

    it('loads this week for the whole team and shows the self anchor, podium and every member', async () => {
        const tree = await render();
        expect(mocks.accountRequest.mock.calls[0][0]).toMatch(/^\/v1\/lmc\/leaderboard\?period=week&tzOffsetMinutes=-?\d+$/);
        const anchor = textOf(tree.root.findByProps({ testID: 'leaderboard-self-anchor' }));
        expect(anchor).toContain('lmc.leaderboard.anchorRank:2');
        expect(anchor).toContain('lmc.leaderboard.anchorChase:1,Ada,lmc.leaderboard.chaseUnitPoints:10');
        // The old top ChaseBar summary is gone; the arena (tabs + podium + tier gallery) leads instead.
        expect(tree.root.findAllByProps({ testID: 'leaderboard-my-summary' })).toHaveLength(0);
        const arena = tree.root.findByProps({ testID: 'leaderboard-arena' });
        expect(arena.findAllByProps({ testID: 'leaderboard-board' }).length).toBeGreaterThan(0);
        expect(arena.findAllByProps({ testID: 'leaderboard-tier-gallery' }).length).toBeGreaterThan(0);
        expect(tree.root.findAllByProps({ testID: 'leaderboard-countdown' }).length).toBeGreaterThan(0);
        const podium = textOf(tree.root.findByProps({ testID: 'leaderboard-podium' }));
        expect(podium).toContain('Ada');
        expect(podium).not.toContain('Di');
        for (const id of ['a', 'b', 'c', 'd']) {
            expect(tree.root.findAllByProps({ testID: `leaderboard-row-${id}` }).length).toBeGreaterThan(0);
        }
    });

    it('expands the raw inputs of any member, not only the viewer', async () => {
        const tree = await render();
        expect(tree.root.findAllByProps({ testID: 'leaderboard-inputs-a' })).toHaveLength(0);
        await act(async () => tree.root.findAllByProps({ testID: 'leaderboard-row-a' })[0].props.onPress());
        const inputs = textOf(tree.root.findAllByProps({ testID: 'leaderboard-inputs-a' })[0]);
        expect(inputs).toContain('lmc.leaderboard.inActiveDays');
        expect(inputs).toContain('250.0K');
        // Crystal purity of 2 work memories out of ~3: (2+1)/(3+2) + 0.05 * 1/3 ≈ 62%.
        expect(inputs).toContain('62%');
        expect(textOf(tree.root.findByProps({ testID: 'leaderboard-profile' }))).toContain('Ada');
        expect(inputs).toContain('lmc.leaderboard.inLikes');
    });

    it('re-sorts on a sub-board without another request', async () => {
        const tree = await render();
        await act(async () => tree.root.findByProps({ testID: 'leaderboard-board-influence' }).props.onPress());
        const rows = tree.root.findAll((node: any) => typeof node.props.testID === 'string' && node.type === 'Pressable' && node.props.testID.startsWith('leaderboard-row-'));
        expect(rows.map((row: any) => row.props.testID)).toEqual(['leaderboard-row-c', 'leaderboard-row-b', 'leaderboard-row-a', 'leaderboard-row-d']);
        expect(mocks.accountRequest).toHaveBeenCalledTimes(1);
    });

    it('asks the server again for another period or department, with the unassigned id', async () => {
        const tree = await render();
        await act(async () => { tree.root.findByProps({ testID: 'leaderboard-period-month' }).props.onPress(); await flush(); });
        expect(mocks.accountRequest.mock.calls[1][0]).toContain('period=month');
        const chips = tree.root.findByProps({ testID: 'leaderboard-departments' }).findAll((node: any) => node.type === 'Pressable');
        expect(chips).toHaveLength(3);
        await act(async () => { chips[2].props.onPress(); await flush(); });
        expect(mocks.accountRequest.mock.calls[2][0]).toContain('topDeptId=__unassigned__');
    });

    it('opens the scoring rules', async () => {
        const tree = await render();
        await act(async () => tree.root.findByProps({ testID: 'leaderboard-formula-button' }).props.onPress());
        expect(mocks.modalShow).toHaveBeenCalledTimes(1);
        expect(mocks.modalShow.mock.calls[0][0].props.tiers).toHaveLength(3);
        expect(mocks.modalShow.mock.calls[0][0].props.parallelWork).toBeUndefined();
    });

    it('explains and itemizes parallel work, and says nothing of it for an older server', async () => {
        const rules = { windowMinutes: 15, pointsPerSlot: 4, dailyCap: 3, periodCap: 15 };
        const data = board() as any;
        data.rules = { parallelWork: rules };
        data.entries[0].inputs.usage = { ...data.entries[0].inputs.usage, parallelWorkDays: 2, parallelSlots: 5 };
        data.entries[0].parts.usage = { ...data.entries[0].parts.usage, parallelPoints: 20 };
        mocks.accountRequest.mockImplementation(async () => data);
        const tree = await render();
        const inputsOf = async (id: string) => {
            await act(async () => tree.root.findAllByProps({ testID: `leaderboard-row-${id}` })[0].props.onPress());
            return textOf(tree.root.findAllByProps({ testID: `leaderboard-inputs-${id}` })[0]);
        };
        const counted = await inputsOf('a');
        expect(counted).toContain('lmc.leaderboard.inParallelValue');
        expect(counted).toContain('+20');
        expect(await inputsOf('b')).not.toContain('inParallel');
        await act(async () => tree.root.findByProps({ testID: 'leaderboard-formula-button' }).props.onPress());
        const { component, props } = mocks.modalShow.mock.calls[0][0];
        expect(props.parallelWork).toEqual(rules);
        const dialog = async (change = {}) => {
            let view: any;
            await act(async () => { view = TestRenderer.create(React.createElement(component, { ...props, ...change })); });
            return view.root.findAllByProps({ testID: 'leaderboard-formula-parallel' }).length;
        };
        expect(await dialog()).toBeGreaterThan(0);
        expect(await dialog({ parallelWork: undefined })).toBe(0);
    });

    it('makes the self anchor dimension-aware on axis boards and scopes board tab leaders to the active department filter', async () => {
        const tree = await render();
        // On the Influence board Bo (10) chases Cy (90) by 80.
        await act(async () => tree.root.findByProps({ testID: 'leaderboard-board-influence' }).props.onPress());
        const anchor = textOf(tree.root.findByProps({ testID: 'leaderboard-self-anchor' }));
        expect(anchor).toContain('lmc.leaderboard.anchorChase:1,Cy,lmc.leaderboard.chaseUnitPoints:80');

        // Filtering to a department where viewer (Ben, acct b) is absent keeps Ben's own influence value (10)
        // and updates axis dimension cards to reflect the department's own leader/count rather than whole-team totals.
        const baseBoard = board();
        const deptEntries = baseBoard.entries.filter((e) => e.accountId === 'c');
        mocks.accountRequest.mockResolvedValueOnce({
            ...baseBoard,
            topDeptId: 'd1',
            entries: deptEntries,
            axisLeaders: {
                focus: { accountId: 'a', displayName: 'Ada', raw: 200, score: 100 },
                throughput: { accountId: 'a', displayName: 'Ada', raw: 100, score: 100 },
                reach: { accountId: 'a', displayName: 'Ada', raw: 2, score: 67 },
                crystals: { accountId: 'a', displayName: 'Ada', raw: 40, score: 100 },
                purity: { accountId: 'a', displayName: 'Ada', raw: 0.9, score: 90 },
                influence: { accountId: 'a', displayName: 'Ada', raw: 500, score: 100 },
            },
            axisCounts: { focus: 4, throughput: 4, reach: 4, crystals: 4, purity: 4, influence: 4 },
        });
        const chips = tree.root.findByProps({ testID: 'leaderboard-departments' }).findAll((node: any) => node.type === 'Pressable');
        await act(async () => { chips[1].props.onPress(); await flush(); });
        const influenceTab = tree.root.findByProps({ testID: 'leaderboard-board-influence' }).props.accessibilityLabel as string;
        expect(influenceTab).toContain('Cy');
        expect(influenceTab).not.toContain('Ada');
        expect(influenceTab).toContain('lmc.leaderboard.axisCount:1');
    });

    it('cheers optimistically, keeps the server count, rolls back on failure and never cheers yourself', async () => {
        const tree = await render();
        const cheer = (id: string) => tree.root.findAll((n: any) => n.type === 'Pressable' && n.props.testID === `leaderboard-cheer-${id}`)[0];
        expect(cheer('b').props.disabled).toBe(true);
        expect(cheer('b').props.accessibilityLabel).toBe('lmc.leaderboard.cheerSelf');

        let resolveCheer!: (value: unknown) => void;
        mocks.accountRequest.mockImplementationOnce(() => new Promise((resolve) => { resolveCheer = resolve; }));
        await act(async () => cheer('a').props.onPress({ stopPropagation: () => {} }));
        const [path, init] = mocks.accountRequest.mock.calls.at(-1)!;
        expect(path).toBe('/v1/lmc/leaderboard/cheer');
        expect(init.method).toBe('POST');
        expect(JSON.parse(init.body)).toMatchObject({ targetAccountId: 'a', period: 'week' });
        expect(textOf(cheer('a'))).toContain('1');
        expect(cheer('a').props.accessibilityState).toMatchObject({ selected: true, busy: true });
        await act(async () => { resolveCheer({ targetAccountId: 'a', cheeredByMe: true, cheerCount: 7 }); await flush(); });
        expect(textOf(cheer('a'))).toContain('7');

        mocks.accountRequest.mockImplementationOnce(async () => { throw new Error('offline'); });
        await act(async () => { cheer('c').props.onPress({ stopPropagation: () => {} }); await flush(); });
        expect(cheer('c').props.accessibilityState).toMatchObject({ selected: false, busy: false });
        expect(textOf(cheer('c'))).toContain('0');
    });

    it('shows rank deltas, streak flames, zone dividers and the 14-day heatmap on wide lists', async () => {
        const base = board();
        (base.entries[0] as any).rankDelta = { kind: 'streak', value: 3 };
        (base.entries[1] as any).rankDelta = { kind: 'up', value: 2 };
        (base.entries[2] as any).rankDelta = { kind: 'new', value: 0 };
        (base.entries[3] as any).rankDelta = { kind: 'down', value: 1 };
        (base.entries[0] as any).streakDays = 5;
        (base.entries[3] as any).streakDays = 1;
        (base.entries[0] as any).dailyHeat = [0, 1, 2, 3, 4, 4, 4, 0, 1, 2, 3, 4, 2, 1];
        mocks.accountRequest.mockImplementation(async () => base);
        const tree = await render();
        const text = (id: string) => textOf(tree.root.findAllByProps({ testID: id })[0]);
        expect(text('leaderboard-delta-a')).toBe('lmc.leaderboard.deltaStreak:3');
        expect(text('leaderboard-delta-b')).toBe('▲ +2');
        expect(text('leaderboard-delta-c')).toBe('lmc.leaderboard.deltaNew');
        expect(text('leaderboard-delta-d')).toBe('▼ -1');
        expect(text('leaderboard-streak-a')).toBe('lmc.leaderboard.streakDays:5');
        expect(tree.root.findAll((n: any) => n.type === 'Text' && n.props.testID === 'leaderboard-streak-d')).toHaveLength(0);
        expect(tree.root.findAllByProps({ testID: 'leaderboard-zone-podium' }).length).toBeGreaterThan(0);
        expect(tree.root.findAllByProps({ testID: 'leaderboard-zone-sprint' }).length).toBeGreaterThan(0);
        // 1000px panel → split → 600px list: below the 720px heatmap width, so no heat strip.
        expect(tree.root.findAll((n: any) => n.type === 'View' && n.props.testID === 'leaderboard-heat-a')).toHaveLength(0);
    });

    it('builds a sculpted podium with bottom-aligned metal pedestals and opens the flex card from the profile', async () => {
        const tree = await render();
        const podium = tree.root.findByProps({ testID: 'leaderboard-podium' });
        expect(podium.findAllByProps({ testID: 'leaderboard-podium-crown' }).length).toBeGreaterThan(0);
        const pedestal = (place: number) => podium.findAll((n: any) => n.props.testID === `leaderboard-pedestal-${place}` && n.type === 'View')[0];
        const height = (node: any) => Object.assign({}, ...[].concat(node.props.style)).height;
        expect([height(pedestal(1)), height(pedestal(2)), height(pedestal(3))]).toEqual([112, 80, 62]);
        await act(async () => tree.root.findAll((n: any) => n.type === 'Pressable' && n.props.testID === 'leaderboard-profile-flex')[0].props.onPress());
        const call = mocks.modalShow.mock.calls.at(-1)![0];
        expect(call.component.name).toBe('FlexCardModal');
        expect(call.props.entry.accountId).toBe('b');
        expect(call.props.periodLabel).toBe('lmc.leaderboard.periodWeek');
    });

    it('slides the period thumb and the board underline, and only a given cheer pops', async () => {
        const tree = await render();
        const host = (type: string, id: string) => tree.root.findAll((n: any) => n.type === type && n.props.testID === id)[0];
        const style = (id: string) => Object.assign({}, ...host('View', id).props.style.flat());
        const measure = (id: string, x: number, width: number) => act(async () => host('Pressable', id).props.onLayout({ nativeEvent: { layout: { x, width } } }));
        await measure('leaderboard-period-week', 2, 80);
        expect(host('View', 'leaderboard-period-thumb').props.dataSet.yulorSegmentThumb).toBe('true');
        expect(style('leaderboard-period-thumb')).toMatchObject({ width: 80, transform: 'translate3d(2px, 0, 0)' });
        await measure('leaderboard-board-total', 0, 90);
        await measure('leaderboard-board-influence', 300, 100);
        expect(style('leaderboard-board-underline')).toMatchObject({ width: 66, height: 2, transform: 'translate3d(12px, 0, 0)' });
        await act(async () => host('Pressable', 'leaderboard-board-influence').props.onPress());
        expect(style('leaderboard-board-underline')).toMatchObject({ width: 76, transform: 'translate3d(312px, 0, 0)' });

        const cheer = () => host('Pressable', 'leaderboard-cheer-a').props;
        const beats: unknown[] = [cheer().dataSet.yulorCheerPop];
        for (const [cheeredByMe, cheerCount] of [[true, 1], [false, 0], [true, 1]] as const) {
            mocks.accountRequest.mockImplementationOnce(async () => ({ targetAccountId: 'a', cheeredByMe, cheerCount }));
            await act(async () => { cheer().onPress({ stopPropagation: () => {} }); await flush(); });
            beats.push(cheer().dataSet.yulorCheerPop);
        }
        expect(beats).toEqual([undefined, 'a', undefined, 'b']);
    });

    it('glides the narrow profile drawer open and keeps it drawn until it has folded shut', async () => {
        mocks.width = 500;
        const tree = await render();
        const reveal = (id: string) => tree.root.findAll((n: any) => n.type === 'View' && n.props.testID === `leaderboard-drawer-reveal-${id}`);
        const tap = () => act(async () => tree.root.findAll((n: any) => n.type === 'Pressable' && n.props.testID === 'leaderboard-row-a')[0].props.onPress());
        expect(reveal('a')).toHaveLength(0);
        await tap();
        expect(reveal('a')[0].props.dataSet).toEqual({ yulorCollapsible: 'true', collapsed: 'false' });
        expect(tree.root.findAllByProps({ testID: 'leaderboard-drawer-a' }).length).toBeGreaterThan(0);
        await tap();
        expect(reveal('a')[0].props.dataSet.collapsed).toBe('true');
        expect(tree.root.findAllByProps({ testID: 'leaderboard-drawer-a' }).length).toBeGreaterThan(0);
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 260)); });
        expect(reveal('a')).toHaveLength(0);
    });

    it('draws rings and gauges by dash offset and marks every meter fill, so values glide between members', async () => {
        const tree = await render();
        const arcs = () => tree.root.findAll((n: any) => ['Circle', 'Path'].includes(n.type) && n.props['data-yulor-progress-arc'] === 'true');
        expect(arcs()).toHaveLength(2);
        const before = arcs().map((n: any) => ({ dash: n.props.strokeDasharray, offset: n.props.strokeDashoffset }));
        await act(async () => tree.root.findAll((n: any) => n.type === 'Pressable' && n.props.testID === 'leaderboard-row-a')[0].props.onPress());
        const after = arcs().map((n: any) => ({ dash: n.props.strokeDasharray, offset: n.props.strokeDashoffset }));
        expect(after.map((arc: any) => arc.dash)).toEqual(before.map((arc: any) => arc.dash));
        expect(arcDash(100, 0.25)).toEqual({ strokeDasharray: '100.00 200.00', strokeDashoffset: 75 });
        expect(tree.root.findAll((n: any) => n.type === 'View' && n.props.dataSet?.yulorProgressFill === 'true').length).toBeGreaterThan(6);
    });

    it('shows the newly selected period when a prior-period cheer settles mid-switch', async () => {
        const tree = await render();
        const cheerBtn = () => tree.root.findAll((n: any) => n.type === 'Pressable' && n.props.testID === 'leaderboard-cheer-a')[0];

        let resolveCheer!: (v: unknown) => void;
        let resolveMonthGet!: (v: unknown) => void;
        mocks.accountRequest
            .mockImplementationOnce(() => new Promise((r) => { resolveCheer = r; }))
            .mockImplementationOnce(() => new Promise((r) => { resolveMonthGet = r; }));

        // 1) User cheers on week, then switches to month before the cheer POST returns.
        await act(async () => { cheerBtn().props.onPress({ stopPropagation: () => {} }); });
        await act(async () => { tree.root.findByProps({ testID: 'leaderboard-period-month' }).props.onPress(); });

        // 2) Cheer POST settles while month GET is still in flight.
        await act(async () => {
            resolveCheer({ targetAccountId: 'a', cheeredByMe: true, cheerCount: 5 });
            await flush();
        });

        // 3) Month GET lands with distinct month rankings — panel MUST display month, never stale week.
        const monthEntries = [
            member('m1', 'MonthLeader', 900, 0, 0, 1),
            member('b', 'Bo', 60, 50, 10, 2, true),
        ];
        await act(async () => {
            resolveMonthGet({ ...board(), period: 'month', entries: monthEntries, totalMembers: 2, me: monthEntries[1] });
            await flush();
        });

        expect(tree.root.findAllByProps({ testID: 'leaderboard-row-m1' }).length).toBeGreaterThan(0);
        expect(tree.root.findAllByProps({ testID: 'leaderboard-row-a' })).toHaveLength(0);
    });
});
