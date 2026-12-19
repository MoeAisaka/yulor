import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

const theme = vi.hoisted(() => ({ dark: true, colors: { surface: '#111', text: '#fff', textSecondary: '#999', textLink: '#60a5fa' } }));
const fleet = vi.hoisted(() => ['a', 'b', 'c'].map((id) => ({ id, active: id !== 'c', metadata: { platform: 'linux' } })));
vi.mock('react-native', () => ({ ActivityIndicator: 'ActivityIndicator', View: 'View', Platform: { OS: 'web' } }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme }), StyleSheet: { create: (make: any) => make(theme) } }));
vi.mock('@/sync/personalization', () => ({ accentColors: { blue: { light: '#0060f0', dark: '#60a5fa' } }, motionDuration: () => 0 }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/components/usage/DashboardCard', () => ({ DashboardCard: 'DashboardCard' }));
vi.mock('@/components/usage/MachineDispatchSection', () => ({ MachineDispatchSection: 'MachineDispatchSection' }));
vi.mock('@/sync/useDeviceMetrics', () => ({ useDeviceMetrics: () => ({ machines: fleet, byMachine: {}, refreshing: false, refresh: vi.fn() }) }));
vi.mock('@/sync/useTrafficEgresses', () => ({ useTrafficEgresses: () => ({ egressByMachine: {} }) }));
vi.mock('@/sync/storage', () => ({ useAllSessions: () => [] }));
vi.mock('@/sync/quotaDisplay', () => ({ summarizeMachineCliAccounts: () => null }));
vi.mock('@/utils/lmc/deviceEngineGroups', () => ({ machineDisplayName: (m: any) => m.id }));
vi.mock('@/text', () => ({ t: (key: string) => key, isChineseLanguage: () => false }));

import { DeviceStatusPanel } from './DeviceStatusPanel';

describe('DeviceStatusPanel compute pools', () => {
    const mount = async (props: Record<string, unknown>) => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        let tree: any;
        await act(async () => { tree = create(React.createElement(DeviceStatusPanel, { enabled: true, width: 900, ...props } as any)); });
        const ids = (prefix: string) => [...new Set(tree.root.findAll((n: any) => String(n.props.testID ?? '').startsWith(prefix)).map((n: any) => n.props.testID))];
        return { tree, ids };
    };

    it('groups device cards by pool and filters cards and dispatch with one shared bar', async () => {
        const { tree, ids } = await mount({
            pools: [{ id: 'default', name: 'x', isDefault: true }, { id: 'design', name: 'Design', isDefault: false }],
            machinePools: { a: { poolId: 'design', poolName: 'Design' }, b: { poolId: 'default', poolName: 'x' } },
        });
        expect(ids('device-status-card-')).toEqual(['device-status-card-b', 'device-status-card-c', 'device-status-card-a']);
        expect(ids('device-pool-header-')).toEqual(['device-pool-header-default', 'device-pool-header-design']);
        await act(async () => tree.root.findByProps({ testID: 'device-pool-filter-design' }).props.onPress());
        expect(ids('device-status-card-')).toEqual(['device-status-card-a']);
        expect(ids('device-pool-header-')).toEqual([]);
        expect(tree.root.findByType('MachineDispatchSection').props.poolId).toBe('design');
        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('is unchanged without pools', async () => {
        const { tree, ids } = await mount({});
        expect(ids('device-status-card-')).toEqual(['device-status-card-a', 'device-status-card-b', 'device-status-card-c']);
        expect(ids('device-pool-')).toEqual([]);
        expect(tree.root.findByType('MachineDispatchSection').props.poolId).toBeUndefined();
        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });
});
