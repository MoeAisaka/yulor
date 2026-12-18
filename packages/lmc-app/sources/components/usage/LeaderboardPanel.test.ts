import React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import TestRenderer, { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ accountRequest: vi.fn(), modalShow: vi.fn() }));

vi.mock('react-native', () => {
    const ReactLib = require('react');
    const el = (name: string) => ({ children, ...props }: any) => ReactLib.createElement(name, props, children);
    return { Platform: { OS: 'web' }, View: el('View'), ScrollView: el('ScrollView'), ActivityIndicator: el('ActivityIndicator') };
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
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key}:${Object.values(params).join(',')}` : key),
}));
vi.mock('@/components/lmc/lmcColors', () => ({
    lmcColors: () => ({ brand: '#111', onBrand: '#fff', brandInk: '#2563eb', brandSoft: '#eef', brandBorder: '#99f', subtle: '#f3f3f3', tertiary: '#999' }),
}));
vi.mock('@/components/ui/tokens', () => ({ uiTones: () => ({ success: { fg: '#0a0' }, warning: { fg: '#a60' } }) }));
vi.mock('@/components/lmc/UtilityDialog', () => {
    const ReactLib = require('react');
    return { UtilityDialog: ({ children, ...props }: any) => ReactLib.createElement('UtilityDialog', props, children) };
});
vi.mock('@/sync/apiAccounts', () => ({ accountRequest: (...args: any[]) => mocks.accountRequest(...args) }));

import { LeaderboardPanel } from './LeaderboardPanel';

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

    it('loads this week for the whole team and shows the viewer summary, podium and every member', async () => {
        const tree = await render();
        expect(mocks.accountRequest.mock.calls[0][0]).toMatch(/^\/v1\/lmc\/leaderboard\?period=week&tzOffsetMinutes=-?\d+$/);
        expect(textOf(tree.root.findByProps({ testID: 'leaderboard-my-summary' }))).toContain('lmc.leaderboard.myRank:2,4');
        expect(textOf(tree.root.findByProps({ testID: 'leaderboard-my-summary' }))).toContain('LV.2 lmc.leaderboard.tierPractitioner');
        expect(textOf(tree.root.findByProps({ testID: 'leaderboard-my-summary' }))).toContain('lmc.leaderboard.nextTier:180,LV.3 lmc.leaderboard.tierBuilder');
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
        expect(inputs).toContain('80%');
        expect(inputs).toContain('lmc.leaderboard.inLikes');
    });

    it('re-sorts on a sub-board without another request', async () => {
        const tree = await render();
        await act(async () => tree.root.findByProps({ testID: 'leaderboard-board-ecosystem' }).props.onPress());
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
    });
});
