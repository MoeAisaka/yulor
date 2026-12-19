import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));

vi.mock('react-native', () => ({
    View: 'View',
    ScrollView: 'ScrollView',
    Platform: { OS: 'web' },
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: { dark: false, colors: { surface: '#fff', text: '#111', textSecondary: '#666' } } }),
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/components/ProviderIcon', () => ({ ProviderIcon: 'ProviderIcon' }));
vi.mock('@/sync/personalization', () => ({ accentColors: { blue: { light: '#0060f0', dark: '#60a5fa' } }, motionDuration: () => 0 }));
vi.mock('@/components/lmc/SmoothCollapsible', () => ({
    SmoothChevron: 'SmoothChevron',
    SmoothCollapsible: ({ expanded, children }: any) => (expanded ? children : null),
}));
vi.mock('@/sync/usageAnalytics', () => ({ compactTokens: (n: number) => `${n}t` }));
vi.mock('@/sync/apiUsage', () => ({ fetchMachineDispatchMetrics: fetchMock }));
vi.mock('@/text', () => ({ isChineseLanguage: () => true, t: (key: string) => key }));

import { MachineDispatchSection, heatColor } from './MachineDispatchSection';

const response = {
    range: { start: 1, end: 2 },
    granularity: 'hour' as const,
    slotLabels: Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0')),
    machines: [
        {
            machineId: 'm1', machineName: 'Studio', online: true, platform: 'darwin', deviceRole: 'shared' as const, clusterMode: 'cluster' as const,
            concurrency: { activeTotal: 3, activeOwner: 1, activeShared: 2, running: 1, maxMachineTotal: 6, maxSharedAccount: 2, maxOwner: 4 },
            sessions: [
                { sessionId: 's1', accountId: 'a1', username: 'bob', adminNote: '张三', engine: 'claude', model: 'opus', active: true, thinking: true, shared: true, dispatchMode: 'cluster' as const, startedAt: Date.now() - 5 * 60000, lastActivityAt: Date.now(), liveMemoryBytes: 200 * 1024 * 1024 },
                { sessionId: 's2', accountId: 'a2', username: 'carol', engine: 'codex', active: true, thinking: false, shared: false, dispatchMode: 'owner' as const, startedAt: Date.now() - 3600000, lastActivityAt: Date.now(), liveMemoryBytes: 0 },
            ],
            heatmap: Array.from({ length: 24 }, (_, slot) => ({ slot, label: String(slot).padStart(2, '0'), sessions: slot === 9 ? 4 : slot === 10 ? 1 : 0, requests: slot === 9 ? 20 : 0, tokens: slot === 9 ? 1200 : 0 })),
            totals: { sessions: 5, requests: 20, tokens: 1200 },
        },
        {
            machineId: 'm2', machineName: 'Box', online: false, platform: 'linux', deviceRole: 'work' as const,
            concurrency: { activeTotal: 2, activeOwner: 2, activeShared: 0, running: 0, maxMachineTotal: 0, maxSharedAccount: 0, maxOwner: 0 },
            sessions: [], heatmap: [], totals: { sessions: 0, requests: 0, tokens: 0 },
        },
    ],
    generatedAt: 3,
};

describe('MachineDispatchSection', () => {
    beforeEach(() => { vi.clearAllMocks(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });

    const render = async (props: Record<string, unknown> = {}) => {
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(MachineDispatchSection, { range: { start: 1, end: 2 }, refreshTick: 1, enabled: true, ...props } as any));
            await Promise.resolve();
        });
        return tree;
    };
    const texts = (tree: any) => tree.root.findAllByType('Text').map((n: any) => n.children.join(''));

    it('draws a machine x slot heatmap with 5 intensity levels and tooltip text, and a gauge with limit badges', async () => {
        fetchMock.mockResolvedValueOnce(response);
        const tree = await render();
        expect(fetchMock).toHaveBeenCalledWith(1, 2);
        expect(texts(tree)).toContain('3/6');
        expect(texts(tree)).toContain('2 · 不限');
        const peak = tree.root.findByProps({ testID: 'dispatch-cell-m1-9' });
        const low = tree.root.findByProps({ testID: 'dispatch-cell-m1-10' });
        const empty = tree.root.findByProps({ testID: 'dispatch-cell-m1-0' });
        expect(peak.props.style.backgroundColor).toBe(heatColor(4, false));
        expect(low.props.style.backgroundColor).toBe(heatColor(1, false));
        expect(empty.props.style.backgroundColor).toBe(heatColor(0, false));
        expect(peak.props.accessibilityLabel).toBe('Studio · 09 · 4 个会话 · 20 次请求 · 1200t tokens');
        expect(peak.props.title).toBe(peak.props.accessibilityLabel);
        expect(new Set([0, 1, 2, 3, 4].map((l) => heatColor(l, true))).size).toBe(5);
        await act(async () => tree.unmount());
    });

    it('expands a machine to list live sessions with member naming, mode, thinking dot and memory', async () => {
        fetchMock.mockResolvedValueOnce(response);
        const tree = await render();
        expect(tree.root.findAllByProps({ testID: 'dispatch-session-s1' })).toHaveLength(0);
        await act(async () => { tree.root.findByProps({ testID: 'dispatch-machine-m1' }).props.onPress(); });
        expect(texts(tree)).toContain('张三（bob）');
        expect(texts(tree)).toContain('均衡');
        expect(texts(tree)).toContain('机主');
        expect(texts(tree)).toContain('200 MB');
        expect(tree.root.findByProps({ testID: 'dispatch-session-dot-s1' }).props.accessibilityLabel).toBe('思考中');
        expect(tree.root.findByProps({ testID: 'dispatch-session-dot-s2' }).props.accessibilityLabel).toBe('空闲');
        await act(async () => tree.unmount());
    });

    const pooled = {
        ...response,
        pools: [{ id: 'default', name: 'server name', isDefault: true }, { id: 'design', name: 'Design', isDefault: false }, { id: 'idle', name: 'Idle', isDefault: false }],
        machines: [{ ...response.machines[0], poolId: 'design', poolName: 'Design' }, { ...response.machines[1], poolId: 'default', poolName: 'server name' }],
    };

    it('groups the heatmap by pool in pool order, badges hosts and filters with its own chip bar', async () => {
        fetchMock.mockResolvedValueOnce(pooled);
        const tree = await render();
        const ids = (prefix: string) => [...new Set(tree.root.findAll((n: any) => String(n.props.testID ?? '').startsWith(prefix)).map((n: any) => n.props.testID))];
        expect(ids('dispatch-heatmap-pool-')).toEqual(['dispatch-heatmap-pool-default', 'dispatch-heatmap-pool-design']);
        expect(ids('dispatch-machine-pool-')).toEqual(['dispatch-machine-pool-m2', 'dispatch-machine-pool-m1']);
        await act(async () => { tree.root.findByProps({ testID: 'dispatch-pool-filter-design' }).props.onPress(); });
        expect(ids('dispatch-gauge-label-')).toEqual(['dispatch-gauge-label-m1']);
        await act(async () => { tree.root.findByProps({ testID: 'dispatch-pool-filter-idle' }).props.onPress(); });
        expect(ids('dispatch-gauge-label-')).toEqual([]);
        expect(ids('dispatch-pool-empty')).toHaveLength(1);
        await act(async () => { tree.root.findByProps({ testID: 'dispatch-pool-filter-all' }).props.onPress(); });
        expect(ids('dispatch-gauge-label-')).toHaveLength(2);
        await act(async () => tree.unmount());
    });

    it('follows a parent pool choice without a second bar, and stays ungrouped on servers without pools', async () => {
        fetchMock.mockResolvedValueOnce(pooled);
        const tree = await render({ poolId: 'default' });
        expect(tree.root.findAllByProps({ testID: 'dispatch-pool-filter' })).toHaveLength(0);
        expect(tree.root.findAllByProps({ testID: 'dispatch-machine-m1' })).toHaveLength(0);
        expect(tree.root.findAllByProps({ testID: 'dispatch-machine-m2' })).toHaveLength(1);
        await act(async () => tree.unmount());
        fetchMock.mockResolvedValueOnce(response);
        const old = await render();
        expect(old.root.findAllByProps({ testID: 'dispatch-pool-filter' })).toHaveLength(0);
        expect(old.root.findAllByProps({ testID: 'dispatch-machine-pool-m1' })).toHaveLength(0);
        await act(async () => old.unmount());
    });

    it('keeps the previous snapshot while refreshing, and vanishes quietly on 403/404 from older servers', async () => {
        fetchMock.mockResolvedValueOnce(response);
        const tree = await render();
        let reject!: (e: unknown) => void;
        fetchMock.mockImplementationOnce(() => new Promise((_, r) => { reject = r; }));
        await act(async () => { tree.update(React.createElement(MachineDispatchSection, { range: { start: 1, end: 2 }, refreshTick: 2, enabled: true } as any)); });
        expect(tree.root.findAllByProps({ testID: 'machine-dispatch-section' })).toHaveLength(1);
        expect(tree.root.findByProps({ testID: 'machine-dispatch-section' }).props.accessibilityState).toMatchObject({ busy: true });
        await act(async () => { reject(Object.assign(new Error('nope'), { status: 404 })); await Promise.resolve(); });
        expect(tree.root.findAllByProps({ testID: 'machine-dispatch-section' })).toHaveLength(0);
        await act(async () => tree.unmount());
    });

    it('renders nothing without a range (members) and does not call the server', async () => {
        const tree = await render({ range: undefined, enabled: false });
        expect(tree.toJSON()).toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
        await act(async () => tree.unmount());
    });

    it('drops cached machines immediately when accountScope switches (no cross-account bleed)', async () => {
        fetchMock.mockResolvedValueOnce(response);
        const tree = await render({ accountScope: 'admin-a' });
        expect(tree.root.findAllByProps({ testID: 'machine-dispatch-section' })).toHaveLength(1);
        fetchMock.mockImplementationOnce(() => new Promise(() => {}));
        await act(async () => {
            tree.update(React.createElement(MachineDispatchSection, {
                range: { start: 1, end: 2 },
                refreshTick: 1,
                enabled: true,
                accountScope: 'admin-b',
            } as any));
        });
        expect(tree.root.findAllByProps({ testID: 'machine-dispatch-section' })).toHaveLength(0);
        await act(async () => tree.unmount());
    });
});
