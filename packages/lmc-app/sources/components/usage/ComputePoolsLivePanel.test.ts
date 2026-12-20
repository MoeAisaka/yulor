import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ rebalance: vi.fn(), reset: vi.fn(), move: vi.fn(), bind: vi.fn(), unbind: vi.fn(), confirm: vi.fn(), alert: vi.fn(), toast: vi.fn() }));

vi.mock('react-native', () => ({ ActivityIndicator: 'ActivityIndicator', View: 'View', ScrollView: 'ScrollView', Platform: { OS: 'web' } }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: { dark: false, colors: { surface: '#fff', text: '#111', textSecondary: '#666', textLink: '#0060f0' } } }),
}));
vi.mock('@/sync/personalization', () => ({ accentColors: { blue: { light: '#0060f0', dark: '#60a5fa' } }, motionDuration: () => 0 }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/ProviderIcon', () => ({ ProviderIcon: 'ProviderIcon' }));
vi.mock('@/components/lmc/SmoothCollapsible', () => ({
    SmoothChevron: 'SmoothChevron',
    SmoothCollapsible: ({ expanded, children }: any) => (expanded ? children : null),
}));
vi.mock('@/components/lmc/settings/settingsPrimitives', () => ({ SettingsButton: 'SettingsButton' }));
vi.mock('@/components/lmc/Toast', () => ({ showToast: api.toast }));
vi.mock('@/modal', () => ({ Modal: { alert: api.alert, confirm: api.confirm } }));
vi.mock('@/sync/apiCluster', () => ({ rebalanceClusterPool: api.rebalance, resetClusterBreakers: api.reset, updateClusterMachinePool: api.move, updateClusterMachineBinding: api.bind, clearClusterMachineBinding: api.unbind }));
vi.mock('@/components/Switch', () => ({ Switch: 'Switch' }));
vi.mock('@/text', () => ({
    t: (key: string, params?: Record<string, unknown>) => key.split('.').pop() + (params ? ` ${Object.values(params).join('/')}` : ''),
    getCurrentLanguage: () => 'en',
}));

import { normalizeClusterOverview } from '@/utils/lmc/clusterOverview';
import { ComputePoolsLivePanel } from './ComputePoolsLivePanel';

const metrics = (five: number | null, seven: number | null, min = five) => ({
    readyNodes: 1, distinctSubscriptionPools: 1, egressLabels: ['Egress A'], avgFiveHourRemainingPct: five, avgSevenDayRemainingPct: seven,
    minFiveHourRemainingPct: min, minSevenDayRemainingPct: seven, trippedNodes: 0,
});
const RAW = {
    role: 'admin' as const,
    pools: [
        { id: 'default', name: 'server default', isDefault: true, departmentIds: [], machineIds: ['m1'], onlineNodeCount: 1, activeRuns: 1, memberCount: 3, health: 'healthy', engines: { claude: metrics(80, 30) } },
        {
            id: 'design', name: 'Design', departmentIds: ['20'], departmentNames: [{ deptId: '20', name: 'Design', path: 'Product / Design' }], allowFallbackToDefault: true,
            machineIds: ['m2', 'm3'], onlineNodeCount: 1, activeRuns: 4, memberCount: 7, health: 'degraded', activeBreakerCount: 2,
            engines: { claude: { ...metrics(50, 12, 10), trippedNodes: 1 } }, hardware: { tightNodes: 1 },
        },
        { id: 'labs', name: 'Labs', departmentIds: [], machineIds: [], onlineNodeCount: 0, activeRuns: 0, memberCount: 0, health: 'empty', allowFallbackToDefault: false },
    ],
    nodes: [
        { machineId: 'm1', name: 'Host 1', clusterMode: 'cluster', poolId: 'default', active: true, activeRuns: 1, cliAvailability: { claude: true }, pools: { claude: { poolId: 's1' } } },
        { machineId: 'm2', name: 'Host 2', clusterMode: 'cluster', poolId: 'design', active: true, activeRuns: 4, platform: 'linux', concurrencyLimits: { machineTotalLimit: 6 }, cpu: { usagePct: 90 }, memory: { totalBytes: 100, availableBytes: 60 }, cliAvailability: { claude: true, codex: true }, pools: { claude: { poolId: 's2' } }, egress: { overall: 'ok', label: 'Egress A', engines: { claude: { status: 'ok', latencyMs: 40 } } } },
        { machineId: 'm3', name: 'Host 3', clusterMode: 'cluster', poolId: 'design', active: false, cliAvailability: {}, cpu: { usagePct: 20 }, egress: { overall: 'ok', engines: {} } },
    ],
    breakers: [{ key: 'engine:m2:claude', reason: 'rate_limited' }, { key: 'machine:m3', reason: 'host_unreachable' }],
};

describe('ComputePoolsLivePanel', () => {
    beforeEach(() => { vi.clearAllMocks(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });

    const render = async (raw: any = RAW, canEdit = true, state: Record<string, unknown> = {}) => {
        const refresh = vi.fn().mockResolvedValue(undefined);
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(ComputePoolsLivePanel, {
                overview: { view: raw ? normalizeClusterOverview(raw) : null, settled: true, failed: false, unavailable: false, refresh, ...state },
                canEdit,
                machineName: () => undefined,
            } as any));
        });
        const all = (testID: string) => tree.root.findAllByProps({ testID });
        const one = (testID: string) => tree.root.findAll((n: any) => typeof n.type === 'string' && n.props.testID === testID)[0];
        const text = (node: any): string => node.findAllByType('Text').map((n: any) => n.children.filter((c: any) => typeof c === 'string').join('')).join('|');
        const press = async (testID: string) => act(async () => { await one(testID).props.onPress(); await Promise.resolve(); });
        return { tree, refresh, all, one, text, press };
    };

    it('shows fleet totals and one card per pool with health, isolation, members and departments', async () => {
        const { one, all, text } = await render();
        const kpi = (key: string) => one(`compute-pools-kpi-${key}`).children.join('');
        expect(['pools', 'nodes', 'slots', 'runs', 'breakers'].map(kpi)).toEqual(['3', '2/3', '3', '5', '2']);
        expect(text(one('compute-pool-card-default'))).toContain('defaultPool');
        expect(all('compute-pool-isolation-default')).toHaveLength(0);
        expect(text(one('compute-pool-health-design'))).toBe('degraded');
        expect(text(one('compute-pool-isolation-design'))).toBe('overflowOn');
        expect(text(one('compute-pool-isolation-labs'))).toBe('strict');
        expect(text(one('compute-pool-departments-design'))).toBe('Product / Design');
        expect(text(one('compute-pool-card-design'))).toContain('hostsOnline 1/2 · runs 4 · memberCount 7');
        expect(text(one('compute-pool-card-labs'))).toContain('noHosts');
        expect(all('compute-pool-rebalance-labs')).toHaveLength(0);
    });

    it('draws quota bars with the 45/20 thresholds and names the lowest subscription', async () => {
        const { one, text, all } = await render();
        const bar = (id: string) => one(`compute-pool-quota-${id}`).props.style;
        expect(bar('default-claude-5h')).toMatchObject({ width: '80%', backgroundColor: '#15803D' });
        expect(bar('default-claude-7d')).toMatchObject({ width: '30%', backgroundColor: '#B45309' });
        expect(bar('design-claude-7d')).toMatchObject({ width: '12%', backgroundColor: '#B91C1C' });
        expect(text(one('compute-pool-engine-design-claude'))).toContain('lowest 10%');
        expect(text(one('compute-pool-engine-default-claude'))).not.toContain('lowest');
        expect(one('compute-pool-tripped-design-claude')).toBeTruthy();
        expect(all('compute-pool-quota-default-codex-5h')).toHaveLength(0);
    });

    it('expands hosts with load, caps, readiness and breakers, and resets just the one breaker', async () => {
        api.reset.mockResolvedValue({});
        const { one, all, text, press, refresh } = await render();
        expect(all('compute-pool-nodes-design')).toHaveLength(0);
        await press('compute-pool-nodes-toggle-design');
        const host = one('compute-pool-node-m2');
        expect(text(host)).toContain('Linux · runs 4/6');
        expect(one('compute-pool-cpu-m2').props.style).toMatchObject({ width: '90%', backgroundColor: '#B91C1C' });
        expect(one('compute-pool-memory-m2').props.style).toMatchObject({ width: '40%' });
        expect(text(one('compute-pool-egress-m2'))).toContain('Egress A');
        // The offline host keeps no stale readings on screen.
        expect(all('compute-pool-cpu-m3')).toHaveLength(0);
        expect(all('compute-pool-egress-m3')).toHaveLength(0);
        expect(text(one('compute-pool-node-m3'))).toContain('offline');
        const engineColor = (engine: string) => one(`compute-pool-node-engine-m2-${engine}`).props.style.backgroundColor;
        expect(engineColor('claude')).not.toBe(engineColor('codex'));
        await press('compute-pool-breaker-reset-m2-engine:m2:claude');
        expect(api.reset.mock.calls).toEqual([['engine:m2:claude']]);
        expect(refresh).toHaveBeenCalledTimes(1);
    });

    it('rebalances idle sessions, clears only this pool\u2019s breakers and moves a host', async () => {
        api.rebalance.mockResolvedValue({ poolId: 'design', checked: 5, rebalanced: 2, skipped: 3, failed: 0 });
        api.reset.mockResolvedValue({});
        api.move.mockResolvedValue({});
        const { press, refresh, all, one } = await render();
        await press('compute-pool-rebalance-design');
        expect(api.rebalance).toHaveBeenCalledWith('design');
        await vi.waitFor(() => expect(api.toast).toHaveBeenCalledWith('rebalanceDone 2/5', 'info'));
        expect(all('compute-pool-reset-default')).toHaveLength(0);
        await press('compute-pool-reset-design');
        expect(api.reset.mock.calls.map(([key]) => key)).toEqual(['engine:m2:claude', 'machine:m3']);
        await press('compute-pool-nodes-toggle-design');
        await press('compute-pool-move-m2');
        expect(one('compute-pool-move-m2-design').props.disabled).toBe(true);
        await press('compute-pool-move-m2-labs');
        expect(api.move).toHaveBeenCalledWith('m2', 'labs');
        expect(refresh).toHaveBeenCalledTimes(3);
    });

    it('reports a failed operation, still refreshes, and unlocks the buttons', async () => {
        api.rebalance.mockRejectedValue(new Error('nope'));
        const { press, refresh, one } = await render();
        await press('compute-pool-rebalance-design');
        expect(api.alert).toHaveBeenCalledWith('error', 'nope');
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(one('compute-pool-rebalance-design').props.disabled).toBe(false);
    });

    it('gives co-administrators the same figures without any operation', async () => {
        const { tree, press } = await render(RAW, false);
        await press('compute-pool-nodes-toggle-design');
        const ids = tree.root.findAll((n: any) => /^compute-pool-(rebalance|reset|move|breaker-reset)-/.test(n.props.testID ?? ''));
        expect(ids).toHaveLength(0);
    });

    describe('subscription slots', () => {
        const binding = (extra: Record<string, unknown> = {}) => ({
            locked: false, enforceDriftGuard: false, currentEgressId: 'eg1', currentEgressName: 'Egress A', lockedEgressId: null, lockedEgressName: null, egressDrift: 'unlocked',
            engineDrifts: { claude: { actualPoolId: 's2', accountLabel: 'Main', status: 'unlocked' } }, crossEgressCollisions: [], driftStatus: 'unlocked', driftReasons: [], blockedEngines: [], ...extra,
        });
        const drifted = binding({
            locked: true, enforceDriftGuard: true, lockedEgressId: 'eg9', lockedEgressName: 'Egress Z', egressDrift: 'mismatch', driftStatus: 'blocked', blockedEngines: ['claude', 'codex', 'agy'],
            engineDrifts: { claude: { expectedPoolId: 's1', actualPoolId: 's2', accountLabel: 'Main', status: 'mismatch', crossEgressCollision: true, collisionHosts: ['Host 9'] } },
        });
        const raw = (slotBinding: unknown, extra: Record<string, unknown> = {}) => ({
            ...RAW, breakers: [], canEdit: true, actualRole: 'admin' as const, ...extra,
            pools: RAW.pools.map((pool) => (pool.id === 'design' ? {
                ...pool, extraMemberCount: 2, driftCount: 1,
                subscriptionSlots: [{ machineId: 'm2', machineName: 'Host 2', active: true, engines: { claude: { poolId: 's2', fiveHourRemainingPct: 80, sevenDayRemainingPct: 30, status: 'ok' } } }],
            } : { ...pool, extraMemberCount: 0, driftCount: 0 })),
            nodes: RAW.nodes.map((node) => (node.poolId === 'design' ? { ...node, slotBinding } : node)),
        });
        const open = async (...args: Parameters<typeof render>) => {
            const view = await render(...args);
            await view.press('compute-pool-nodes-toggle-design');
            return view;
        };

        it('shows cross-pool members and drift beside the unchanged headcount', async () => {
            const { one, all, text } = await render(raw(binding()));
            expect(text(one('compute-pool-card-design'))).toContain('memberCount 7');
            expect(text(one('compute-pool-extra-members-design'))).toBe('extraMembers 2');
            expect(text(one('compute-pool-drift-design'))).toBe('drift 1');
            expect(all('compute-pool-extra-members-default')).toHaveLength(0);
            expect(all('compute-pool-drift-default')).toHaveLength(0);
        });

        it('locks what an online host runs, and says when there was nothing to lock', async () => {
            api.bind.mockResolvedValueOnce({ machineId: 'm2', slotBinding: { lockedEgressId: 'eg1' } });
            const { one, all, text, press, refresh } = await open(raw(binding()));
            expect(text(one('compute-pool-slot-lock-m2'))).toBe('unlocked');
            expect(text(one('compute-pool-slot-current-egress-m2'))).toBe('currentEgress Egress A');
            expect(text(one('compute-pool-slot-account-m2-claude'))).toBe('Claude Code · Main (s2) · window5h 80% · window7d 30%');
            expect(all('compute-pool-slot-guard-m2')).toHaveLength(0);
            expect(all('compute-pool-slot-unlock-m2')).toHaveLength(0);
            expect(one('compute-pool-slot-save-m2').props.label).toBe('lock');
            expect(one('compute-pool-slot-save-m3').props.disabled).toBe(true);
            await press('compute-pool-slot-save-m2');
            expect(api.bind).toHaveBeenCalledWith('m2', { captureCurrent: true });
            expect(refresh).toHaveBeenCalledTimes(1);
            api.bind.mockResolvedValueOnce({ machineId: 'm2', slotBinding: null });
            await press('compute-pool-slot-save-m2');
            expect(api.alert).toHaveBeenCalledWith('error', 'nothingToLock');
        });

        it('explains drift, and re-locks, switches the guard or unlocks after a confirmation', async () => {
            api.bind.mockResolvedValue({ machineId: 'm2', slotBinding: { lockedEgressId: 'eg1' } });
            api.unbind.mockResolvedValue({ machineId: 'm2', cleared: true });
            const { one, text, press } = await open(raw(drifted));
            // Only the engines the host has are named as stopped.
            expect(text(one('compute-pool-slot-drift-m2'))).toBe('blocked Claude Code, Codex');
            expect(text(one('compute-pool-slot-issues-m2'))).toBe('egressMismatch Egress Z/Egress A|accountMismatch Claude Code/s1/s2|collisionOn Claude Code/Host 9');
            expect(one('compute-pool-slot-save-m2').props.label).toBe('update');
            await press('compute-pool-slot-save-m2');
            await act(async () => { one('compute-pool-slot-guard-m2').props.onValueChange(false); });
            expect(api.bind.mock.calls).toEqual([['m2', { captureCurrent: true }], ['m2', { enforceDriftGuard: false }]]);
            api.confirm.mockResolvedValueOnce(false);
            await press('compute-pool-slot-unlock-m2');
            expect(api.unbind).not.toHaveBeenCalled();
            api.confirm.mockResolvedValueOnce(true);
            await press('compute-pool-slot-unlock-m2');
            await vi.waitFor(() => expect(api.unbind).toHaveBeenCalledWith('m2'));
        });

        it.each([['the account is a co-administrator', false, true], ['the server says read-only', true, false]])('is read-only when %s', async (_name, isAdmin, canEdit) => {
            const { one, all, tree, text } = await open(raw(drifted, { canEdit }), isAdmin);
            expect(text(one('compute-pool-slot-lock-m2'))).toBe('locked');
            expect(one('compute-pool-slot-issues-m2')).toBeTruthy();
            expect(one('compute-pool-slot-guard-on-m2')).toBeTruthy();
            for (const id of ['save', 'unlock', 'guard']) expect(all(`compute-pool-slot-${id}-m2`)).toHaveLength(0);
            expect(tree.root.findAllByType('Switch')).toHaveLength(0);
            expect(all('compute-pool-rebalance-design')).toHaveLength(0);
        });

        it('draws nothing for hosts of a server without slot bindings', async () => {
            const { all } = await open(RAW);
            expect(all('compute-pool-slot-m2')).toHaveLength(0);
        });
    });

    it('degrades on an older server and keeps the last state visible after a failed refresh', async () => {
        const old = await render({ pools: [{ id: 'default', name: 'x' }], nodes: [RAW.nodes[0]] });
        expect(old.text(old.one('compute-pool-health-default'))).toBe('healthy');
        expect(old.text(old.one('compute-pool-card-default'))).toContain('noCapacity');
        const failed = await render(RAW, true, { failed: true });
        expect(failed.one('compute-pools-error')).toBeTruthy();
        expect(failed.one('compute-pool-card-design')).toBeTruthy();
        const none = await render({ pools: [], nodes: [] });
        expect(none.text(none.one('compute-pools-live-panel'))).toContain('none');
    });
});
