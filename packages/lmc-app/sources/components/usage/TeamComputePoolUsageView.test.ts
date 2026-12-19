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
vi.mock('@/text', () => ({ t: (key: string) => key.split('.').pop() }));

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
});
