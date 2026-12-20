import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ View: 'View', Platform: { OS: 'web' } }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: true, colors: { surface: '#111', text: '#fff', textSecondary: '#999', textLink: '#60a5fa' } } }) }));
vi.mock('@/sync/personalization', () => ({ accentColors: { blue: { light: '#0060f0', dark: '#60a5fa' } }, motionDuration: () => 0 }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/ProviderIcon', () => ({ ProviderIcon: 'ProviderIcon' }));
vi.mock('@/components/lmc/SmoothCollapsible', () => ({ SmoothChevron: 'SmoothChevron', SmoothCollapsible: ({ expanded, children }: any) => (expanded ? children : null) }));
vi.mock('@/sync/usageAnalytics', () => ({ compactTokens: (n: number) => `${n}t` }));
vi.mock('@/text', () => ({ t: (key: string, params?: Record<string, unknown>) => key.split('.').pop() + (params?.value !== undefined ? ` ${params.value}` : '') }));

import { TeamComputePoolUsageView } from './TeamComputePoolUsageView';

const totals = (totalTokens: number) => ({ input: totalTokens, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens, requests: 1, sessions: 1 });
const row = (poolId: string, tokens: number, accountIds: string[], departmentIds: string[] = []) => ({
    poolId, poolName: poolId.toUpperCase(), isDefault: poolId === 'default', allowFallbackToDefault: false, departmentIds, machineCount: 1,
    memberCount: accountIds.length, activeMemberCount: accountIds.length, totals: totals(tokens), engines: tokens ? { claude: { tokens, requests: 1 } } : {},
    models: tokens ? [{ model: 'm-large', engine: 'claude', tokens, requests: 1 }] : [], aiTrafficBytes: 0, sharePct: tokens, accountIds,
});
const user = (accountId: string, tokens: number) => ({ accountId, username: accountId, totals: totals(tokens), traffic: { totalBytes: 0 } });

describe('TeamComputePoolUsageView', () => {
    it('keeps idle pools, and expands one pool at a time into departments, engines and its own members', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(TeamComputePoolUsageView, {
                rows: [row('design', 75, ['u1', 'u2'], ['20', '21']), row('default', 25, ['u3']), row('idle', 0, [])],
                users: [user('u1', 15), user('u2', 60), user('u3', 25)],
                teamTokens: 100,
                departmentNames: { '20': 'Product / Design' },
                memberName: (u: any) => `@${u.username}`,
            } as any));
        });
        const ids = (prefix: string) => [...new Set(tree.root.findAll((n: any) => String(n.props.testID ?? '').startsWith(prefix)).map((n: any) => n.props.testID))];
        const texts = () => tree.root.findAllByType('Text').map((n: any) => n.children.join(''));
        expect(ids('team-pool-card-')).toEqual(['team-pool-card-design', 'team-pool-card-default', 'team-pool-card-idle']);
        expect(tree.root.findByProps({ testID: 'team-pool-share-design' }).props.style.width).toBe('75%');
        await act(async () => tree.root.findByProps({ testID: 'team-pool-toggle-design' }).props.onPress());
        expect(ids('team-pool-member-')).toEqual(['team-pool-member-u2', 'team-pool-member-u1']);
        expect(texts()).toEqual(expect.arrayContaining(['Product / Design', '21', 'Claude · m-large', '@u2', '60t · 60.0%']));
        await act(async () => tree.root.findByProps({ testID: 'team-pool-toggle-idle' }).props.onPress());
        expect(ids('team-pool-member-')).toEqual([]);
        expect(texts()).toEqual(expect.arrayContaining(['noDepartments', 'noMembers']));
        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('separates borrowed usage, per-host usage and cross-pool members from the primary ones', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const dept = (deptId: string, tokens: number, top = '1') => ({ deptId, deptName: `D${deptId}`, topDeptId: top, topDeptName: `D${top}`, tokens, requests: 3, sessions: 2, accountCount: 1 });
        const design = {
            ...row('design', 80, ['u1']), extraMemberCount: 1, extraAccountIds: ['u3'],
            borrowed: { totals: totals(20), sharePct: 25, byDepartment: [dept('30', 12), dept('1', 4), dept('__unassigned__', 4, '__unassigned__')] },
            slots: [{ machineId: 'm1', machineName: 'Host 1', slotLabel: 'Slot A', egressLabel: 'Egress A', totals: totals(60), engines: {} }],
        };
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(TeamComputePoolUsageView, {
                rows: [design, { ...row('default', 20, ['u3']), extraMemberCount: 0, extraAccountIds: [] }], users: [user('u1', 60), user('u3', 40)],
                teamTokens: 100, departmentNames: {}, memberName: (u: any) => `@${u.username}`,
            } as any));
        });
        const one = (testID: string) => tree.root.findAll((n: any) => typeof n.type === 'string' && n.props.testID === testID)[0];
        const text = (testID: string) => one(testID).findAllByType('Text').map((n: any) => n.children.join(''));
        expect(text('team-pool-borrowed-design')).toEqual(['borrowedShare 25.0%']);
        expect(one('team-pool-extra-members-design')).toBeTruthy();
        expect(one('team-pool-extra-members-default')).toBeUndefined();
        expect(one('team-pool-borrowed-default')).toBeUndefined();
        await act(async () => one('team-pool-toggle-design').props.onPress());
        expect(text('team-pool-borrowed-dept-design-30')).toEqual(['D1 / D30', 'teamColRequests 3 · sessions 2 · memberCount', '12t · 15.0%']);
        expect(text('team-pool-borrowed-dept-design-1')[0]).toBe('D1');
        expect(text('team-pool-borrowed-dept-design-__unassigned__')[0]).toBe('unassigned');
        expect(text('team-pool-slot-m1')).toEqual(['Slot A · Host 1', 'Egress A · teamColRequests 1 · sessions 1', '60t · 75.0%']);
        expect(one('team-pool-member-u1')).toBeTruthy();
        expect(one('team-pool-member-u3')).toBeUndefined();
        expect(one('team-pool-extra-member-u3')).toBeTruthy();
        expect(text('team-pool-card-design')).toContain('primaryMembers');
        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });
});
