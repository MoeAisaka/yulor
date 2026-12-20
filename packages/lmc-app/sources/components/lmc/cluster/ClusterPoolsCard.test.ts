import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ update: vi.fn(), departments: vi.fn(), sync: vi.fn(), toast: vi.fn() }));

vi.mock('react-native', () => ({ TextInput: 'TextInput', View: 'View' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/Switch', () => ({ Switch: 'Switch' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/modal', () => ({ Modal: { confirm: vi.fn() } }));
vi.mock('@/sync/apiCluster', () => ({ createClusterPool: vi.fn(), deleteClusterPool: vi.fn(), updateClusterPool: api.update }));
vi.mock('@/sync/apiDingtalk', () => ({ dingtalkDepartments: api.departments, syncDingtalkDepartments: api.sync }));
vi.mock('../Toast', () => ({ showToast: api.toast }));
vi.mock('../settings/flatSettings', () => ({ usePaneInset: () => 0 }));
vi.mock('../settings/settingsPrimitives', () => {
    const tone = { fg: '', bg: '', border: '' };
    const tokens = { theme: { colors: {} }, radius: {}, tones: { accent: tone, danger: tone } };
    return { SettingsBadge: 'SettingsBadge', SettingsButton: 'SettingsButton', SettingsCard: 'SettingsCard', useSettingsTokens: () => tokens };
});
vi.mock('@/text', () => ({ t: (key: string, params?: Record<string, unknown>) => key.split('.').pop() + (params ? ` ${Object.values(params).join('/')}` : '') }));

import { normalizeClusterPools } from '@/utils/lmc/clusterPools';
import { ClusterPoolsCard, MemberClusterPoolCard } from './ClusterPoolsCard';

const engine = (slots: number) => ({ distinctSubscriptionPools: slots });
const LIVE = normalizeClusterPools([
    { id: 'default', name: 'x', allowFallbackToDefault: false, clusterMachineCount: 2, onlineNodeCount: 2, memberCount: 5 },
    { id: 'design', name: 'Design', allowFallbackToDefault: false, clusterMachineCount: 3, onlineNodeCount: 1, memberCount: 4, engines: { claude: engine(2), codex: engine(1) }, departmentIds: ['20'], departmentNames: [{ deptId: '20', name: 'Design', path: 'Product / Design' }] },
    { id: 'ops', name: 'Ops', allowFallbackToDefault: true, clusterMachineCount: 0, onlineNodeCount: 0 },
]);
const dept = (deptId: string) => ({ deptId, name: `D${deptId}`, parentId: null, path: `Root / D${deptId}`, topDeptId: '1', topDeptName: 'Root', memberCount: 1 });

describe('ClusterPoolsCard', () => {
    beforeEach(() => { vi.clearAllMocks(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });

    const render = async (props: Record<string, unknown> = {}) => {
        const onChanged = vi.fn().mockResolvedValue(undefined);
        let tree: any;
        await act(async () => { tree = create(React.createElement(ClusterPoolsCard, { pools: LIVE, nodes: [], canEdit: true, onChanged, ...props } as any)); });
        const all = (testID: string) => tree.root.findAllByProps({ testID });
        return { tree, onChanged, all, one: (testID: string) => all(testID)[0] };
    };

    it('shows concise capacity badges and the overflow state of each pool', async () => {
        const { one, all } = await render();
        expect(one('cluster-pool-hosts-design').props.label).toBe('hostsOnline 1/3');
        expect(one('cluster-pool-members-design').props.label).toBe('memberCount 4');
        expect(one('cluster-pool-slots-design').props.label).toBe('slots 3');
        expect(one('cluster-pool-overflow-badge-ops').props.label).toBe('overflowOn');
        expect(all('cluster-pool-overflow-badge-design')).toHaveLength(0);
        expect(one('cluster-pool-overflow-design').props.value).toBe(false);
        expect(all('cluster-pool-overflow-default')).toHaveLength(0);
    });

    it('keeps cross-pool members apart from the headcount and flags drifted slots', async () => {
        const { one, all } = await render({ pools: normalizeClusterPools([
            { id: 'default', name: 'x', memberCount: 5, extraMemberCount: 0, driftCount: 0 },
            { id: 'design', name: 'Design', memberCount: 4, extraMemberCount: 2, driftCount: 1 },
        ]) });
        expect(one('cluster-pool-members-design').props.label).toBe('memberCount 4');
        expect(one('cluster-pool-extra-members-design').props.label).toBe('extraMembers 2');
        expect(one('cluster-pool-drift-design').props).toMatchObject({ label: 'drift 1', tone: 'warning' });
        expect(all('cluster-pool-extra-members-default')).toHaveLength(0);
        expect(all('cluster-pool-drift-default')).toHaveLength(0);
    });

    it('shows a member the primary pool, the extra ones and how they are used', async () => {
        const card = async (props: Record<string, unknown>) => {
            let tree: any;
            await act(async () => { tree = create(React.createElement(MemberClusterPoolCard, props as any)); });
            return { tree, text: tree.root.findAllByType('Text').map((n: any) => n.children.join('')), badges: tree.root.findAllByType('SettingsBadge').map((n: any) => n.props.label) };
        };
        const old = await card({ pool: { id: 'design', name: 'Design' } });
        expect(old.badges).toEqual(['Design']);
        expect(old.text).toContain('yourPoolHint');
        const multi = await card({ pool: null, multiPoolMode: 'best_fit', authorizedPools: [{ id: 'design', name: 'Design', isPrimary: true }, { id: 'default', name: 'x', isPrimary: false }] });
        expect(multi.badges).toEqual(['Design', 'defaultPool']);
        expect(multi.text).toContain('bestFitHint');
        expect((await card({ pool: null })).tree.toJSON()).toBeNull();
    });

    it('saves the overflow switch, and falls back to the stored value when that fails', async () => {
        api.update.mockResolvedValueOnce({});
        const { one, onChanged } = await render();
        await act(async () => { one('cluster-pool-overflow-design').props.onValueChange(true); });
        expect(api.update).toHaveBeenCalledWith('design', { allowFallbackToDefault: true });
        expect(onChanged).toHaveBeenCalledTimes(1);
        api.update.mockRejectedValueOnce(new Error('denied'));
        await act(async () => { one('cluster-pool-overflow-design').props.onValueChange(true); });
        expect(one('cluster-pool-overflow-design').props.value).toBe(false);
        expect(one('cluster-pool-error').children).toEqual(['denied']);
    });

    it('is read-only for co-administrators', async () => {
        const { tree, one } = await render({ canEdit: false });
        expect(tree.root.findAllByType('Switch')).toHaveLength(0);
        expect(tree.root.findAllByType('SettingsButton')).toHaveLength(0);
        expect(one('cluster-pool-overflow-badge-design').props.label).toBe('strict');
        expect(one('cluster-pool-overflow-badge-ops').props.label).toBe('overflowOn');
    });

    it('syncs departments into the open picker, keeping the draft, and reports the count', async () => {
        api.departments.mockResolvedValue({ departments: [dept('20')] });
        api.sync.mockResolvedValueOnce({ syncedCount: 2, complete: true, truncated: false, departments: [dept('20'), dept('30')] });
        const { one, all } = await render();
        await act(async () => { one('cluster-pool-bind-btn-design').props.onPress(); });
        expect(all('cluster-pool-dept-design-30')).toHaveLength(0);
        await act(async () => { one('cluster-pool-sync-departments-design').props.onPress(); });
        expect(one('cluster-pool-dept-design-30')).toBeTruthy();
        expect(one('cluster-pool-dept-design-20').props.accessibilityState.checked).toBe(true);
        await vi.waitFor(() => expect(api.toast).toHaveBeenCalledWith('syncDone 2', 'info'));
        api.sync.mockResolvedValueOnce({ syncedCount: 0, complete: false, truncated: false, departments: [dept('20')] });
        await act(async () => { one('cluster-pool-sync-departments-design').props.onPress(); });
        expect(one('cluster-pool-error').children).toEqual(['syncFailed']);
    });

    it('hides everything an older server does not report', async () => {
        const { tree, one } = await render({ pools: normalizeClusterPools([{ id: 'default', name: 'x' }, { id: 'design', name: 'Design', machineCount: 2 }]) });
        expect(one('cluster-pool-hosts-design').props.label).toBe('machines 2');
        expect(tree.root.findAllByType('Switch')).toHaveLength(0);
        expect(tree.root.findAllByType('SettingsBadge')).toHaveLength(2);
    });
});
