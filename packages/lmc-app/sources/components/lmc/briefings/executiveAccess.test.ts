import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    View: 'View',
    ScrollView: 'ScrollView',
    Pressable: 'Pressable',
    ActivityIndicator: 'ActivityIndicator',
    Platform: { OS: 'web' },
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                surface: '#ffffff',
                surfaceHigh: '#f8f8f8',
                divider: '#eaeaea',
                text: '#111827',
                textSecondary: '#49454F',
                textLink: '#0060F0',
                textDestructive: '#F44336',
            },
        },
    }),
}));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/Switch', () => ({ Switch: 'Switch' }));
vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: ({ style, ...rest }: any) =>
        React.createElement('Pressable', { ...rest, style: typeof style === 'function' ? style({ pressed: false }) : style }),
}));
vi.mock('../MemberManagedSecretsSection', () => ({
    MemberManagedSecretsSection: () => React.createElement('View', { testID: 'managed-secrets-stub' }),
}));
vi.mock('../ClusterAccessSection', () => ({
    ClusterAccessSection: () => React.createElement('View', { testID: 'cluster-access-stub' }),
}));
vi.mock('../SmoothCollapsible', () => ({
    SmoothCollapsible: ({ children, expanded }: any) => (expanded ? React.createElement('SmoothCollapsible', null, children) : null),
    SmoothChevron: 'SmoothChevron',
}));
vi.mock('@/modal', () => ({
    Modal: { show: vi.fn(), confirm: vi.fn().mockResolvedValue(true) },
}));
vi.mock('@/constants/Typography', () => ({
    Typography: { default: () => ({}) },
}));
const viewer = vi.hoisted(() => ({ canUseTeamLiaison: false }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => viewer }));
vi.mock('@/sync/sync', () => ({
    sync: { getCredentials: () => ({ token: 'web-token-123', secret: 's' }) },
}));
vi.mock('@/sync/serverConfig', () => ({
    getServerUrl: () => 'https://yulor.example.com/',
}));
vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'zh-Hans',
    isChineseLanguage: () => true,
    t: (key: string) => key,
}));

import { MemberGovernanceEditor } from '../MemberGovernanceEditor';

const POLICY = {
    promptReviewLevel: 'strict',
    modelPolicy: { allowFastMode: true, allowedEffortLevels: [], allowedModels: { claude: [], codex: [], agy: [] }, modelEffortLevels: { claude: {}, codex: {}, agy: {} }, workerOnlyEngines: [], workerOnlyModels: { claude: [], codex: [], agy: [] } },
    clusterAccess: { enabled: false, engines: [] },
};

describe('executive lounge permission', () => {
    it('is off by default, saved only when changed, and not offered for administrators', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const saved: any[] = [];
        vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
            if (init?.method === 'PUT') saved.push(JSON.parse(String(init.body)));
            return { ok: true, json: async () => ({ policy: POLICY, grants: [] }) };
        }));
        const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); });
        const open = async (role: string) => {
            let tree: any;
            await act(async () => {
                tree = create(React.createElement(MemberGovernanceEditor, { member: { id: 'u-member', username: 'MemberC', role, enabled: true, accessVersion: 1 } as any, isSelf: false, machines: [], machineRoles: {}, onSaved: vi.fn() }));
            });
            await settle();
            return tree;
        };
        const find = (tree: any) => tree.root.findAll((node: any) => node.props.testID === 'member-policy-executive-briefing' && typeof node.props.onPress === 'function');
        const save = async (tree: any) => {
            await act(async () => { tree.root.findAll((node: any) => node.props.label === 'lmc.sharing.saveMemberPolicy' && typeof node.props.onPress === 'function')[0].props.onPress(); });
            await settle();
        };
        try {
            const member = await open('member');
            expect(find(member)[0].props.accessibilityState).toEqual({ checked: false });
            await save(member);
            expect('executiveBriefing' in saved.at(-1)).toBe(false);
            await act(async () => { find(member)[0].props.onPress(); });
            await save(member);
            expect(saved.at(-1).executiveBriefing).toBe(true);
            expect(member.root.findAll((node: any) => node.props.testID === 'member-policy-team-liaison')).toHaveLength(0);

            // Each module on its own, for members and co-admins alike, and saved only when changed.
            const toggle = (tree: any, id: string) => tree.root.findAll((node: any) => node.props.testID === `member-policy-${id}` && typeof node.props.onPress === 'function');
            for (const field of ['briefingsAdmin', 'resourceHubAdmin']) expect(field in saved.at(-1)).toBe(false);
            await act(async () => { toggle(member, 'resource-hub-admin')[0].props.onPress(); });
            await save(member);
            expect(saved.at(-1)).toMatchObject({ resourceHubAdmin: true });
            expect('briefingsAdmin' in saved.at(-1)).toBe(false);
            await save(member);
            expect('resourceHubAdmin' in saved.at(-1)).toBe(false);
            await act(async () => { member.unmount(); });
            const deputy = await open('co_admin');
            for (const id of ['briefings-admin', 'resource-hub-admin']) {
                expect(toggle(deputy, id)[0].props.accessibilityState).toEqual({ checked: false });
                await act(async () => { toggle(deputy, id)[0].props.onPress(); });
            }
            await save(deputy);
            expect(saved.at(-1)).toMatchObject({ briefingsAdmin: true, resourceHubAdmin: true });
            // Running the Reading Room does not make it the page after sign-in.
            expect('executiveBriefing' in saved.at(-1)).toBe(false);
            await act(async () => { toggle(deputy, 'briefings-admin')[0].props.onPress(); });
            await save(deputy);
            expect(saved.at(-1).briefingsAdmin).toBe(false);
            await act(async () => { deputy.unmount(); });

            // Team liaison: on by default, offered only where the server has it, saved only when changed.
            const liaison = (tree: any) => tree.root.findAll((node: any) => node.props.testID === 'member-policy-team-liaison' && typeof node.props.onPress === 'function');
            viewer.canUseTeamLiaison = true;
            const colleague = await open('member');
            expect(liaison(colleague)[0].props.accessibilityState).toEqual({ checked: true });
            await save(colleague);
            expect('teamLiaison' in saved.at(-1)).toBe(false);
            await act(async () => { liaison(colleague)[0].props.onPress(); });
            await save(colleague);
            expect(saved.at(-1).teamLiaison).toEqual({ enabled: false });
            await act(async () => { colleague.unmount(); });
            const admin = await open('admin');
            expect([find(admin), toggle(admin, 'briefings-admin'), toggle(admin, 'resource-hub-admin')].map((found) => found.length)).toEqual([0, 0, 0]);
            await act(async () => { admin.unmount(); });
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
