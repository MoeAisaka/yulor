import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    View: 'View',
    ScrollView: 'ScrollView',
    Pressable: 'Pressable',
    TextInput: 'TextInput',
    ActivityIndicator: 'ActivityIndicator',
    Modal: 'RNModal',
    Platform: { OS: 'web' },
    useWindowDimensions: () => ({ width: 390, height: 800 }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: { surface: '#fff', surfaceHigh: '#f8f8f8', divider: '#eee', text: '#111', textSecondary: '#555', textLink: '#06f', textDestructive: '#f44' },
        },
    }),
}));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/Switch', () => ({ Switch: 'Switch' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('./SmoothCollapsible', () => ({
    SmoothCollapsible: ({ children, expanded }: any) => (expanded ? React.createElement('SmoothCollapsible', null, children) : null),
    SmoothChevron: 'SmoothChevron',
}));
// The shared permission controls have their own tests; here only what is handed to them matters.
vi.mock('./MemberPolicyFields', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./MemberPolicyFields')>()),
    MemberPolicyFields: (props: any) => React.createElement('PolicyFields', props),
}));
vi.mock('./cluster/ClusterAccessSection', () => ({ ClusterAccessSection: (props: any) => React.createElement('ClusterAccess', props) }));
vi.mock('@/sync/apiCluster', () => ({ fetchClusterPools: vi.fn().mockRejectedValue(new Error('no pools')) }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => ({ token: 'token', secret: 's' }) } }));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => 'https://yulor.example.com' }));
vi.mock('@/sync/adminSharingOverview', () => ({ invalidateAdminSharingOverview: vi.fn() }));
vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'en',
    isChineseLanguage: (language?: string) => String(language).startsWith('zh'),
    t: (key: string) => key,
}));

import { listRoleProfiles, type LmcAccount, type RoleProfile } from '@/sync/apiAccounts';
import { getRoleProfileCopy, formatRoleApplyResult } from '@/utils/lmc/roleProfileCopy';
import { createRoleProfileDraft, roleProfileInputFromDraft } from './roleProfileDraft';
import { RoleProfilesPanel } from './RoleProfilesPanel';
import { RoleProfileStrip } from './RoleProfileStrip';
import { PendingApprovalPanel } from './dingtalk/PendingApprovalPanel';

const profile: RoleProfile = {
    id: 'rp_research',
    name: 'Research',
    tone: 'success',
    policy: { promptReviewLevel: 'none', modelPolicy: { allowFastMode: false }, clusterAccess: { enabled: true, engines: ['codex'] } },
    machines: [{ machineId: 'm-1', actions: ['read', 'execute'] }],
    syncMachines: true,
    extensions: ['ext-ok', 'ext-gone'],
    createdAt: 1,
    updatedAt: 1,
    memberCount: 1,
    memberIds: ['u-bound'],
};
const member = (id: string, extra: Partial<LmcAccount> = {}): LmcAccount =>
    ({ id, username: id, role: 'member', enabled: true, accessVersion: 1, ...extra });

const calls: Array<{ method: string; path: string; body: any }> = [];
beforeEach(() => {
    calls.length = 0;
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const path = url.replace('https://yulor.example.com', '');
        calls.push({ method: init?.method ?? 'GET', path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        const body = path.endsWith('/apply') || path.endsWith('/sync')
            ? { profileId: profile.id, appliedAccountIds: ['u-free'], skippedAdminIds: [], missingAccountIds: [] }
            : { profile, deleted: true, unboundMembers: 1 };
        return { ok: true, status: 200, json: async () => body };
    }));
});
afterEach(() => vi.unstubAllGlobals());

const render = async (element: React.ReactElement) => {
    let tree: any;
    await act(async () => { tree = create(element); });
    return tree;
};
/** The host node, so a testID shared with the component wrapping it is not matched twice. */
const node = (tree: any, testID: string) => tree.root.find((n: any) => typeof n.type === 'string' && n.props.testID === testID);
const has = (tree: any, testID: string) => tree.root.findAll((n: any) => typeof n.type === 'string' && n.props.testID === testID).length > 0;
const press = async (tree: any, testID: string) => { await act(async () => { node(tree, testID).props.onPress(); }); };

describe('listRoleProfiles', () => {
    it('reads a server without the route as unsupported and keeps other failures as errors', async () => {
        const respond = (status: number, body: unknown) => vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: status < 400, status, json: async () => body }));
        respond(404, { error: 'not found' });
        await expect(listRoleProfiles()).resolves.toBeNull();
        respond(200, {});
        await expect(listRoleProfiles()).resolves.toBeNull();
        respond(500, { error: 'boom' });
        await expect(listRoleProfiles()).rejects.toThrow();
        respond(200, { profiles: [profile] });
        await expect(listRoleProfiles()).resolves.toEqual({ profiles: [profile], availableExtensions: [] });
    });
});

describe('role profile draft', () => {
    it('round-trips a stored role, dropping only extensions that can no longer be assigned', () => {
        const input = roleProfileInputFromDraft(createRoleProfileDraft(profile), {
            profile,
            dingtalkEnabled: false,
            availableExtensions: [{ id: 'ext-ok', title: 'OK' }],
        });
        expect(input).toMatchObject({
            name: 'Research',
            tone: 'success',
            syncMachines: true,
            machines: profile.machines,
            extensions: ['ext-ok'],
            policy: { promptReviewLevel: 'none', modelPolicy: { allowFastMode: false }, clusterAccess: { enabled: true, engines: ['codex'] } },
        });
        expect(input.policy?.dingtalkBotAccess).toBeUndefined();
    });

    it('leaves device grants alone by default for a new role', () => {
        expect(createRoleProfileDraft(null)).toMatchObject({ syncMachines: false, machineActions: {}, promptReviewLevel: 'strict' });
    });
});

describe('formatRoleApplyResult', () => {
    it('reports the sessions that had to move', () => {
        const text = formatRoleApplyResult(getRoleProfileCopy('en'), {
            profileId: 'p', appliedAccountIds: ['a', 'b'], skippedAdminIds: ['c'], missingAccountIds: [],
            drainSummary: { drained: 1, deferredBusy: 0, stranded: 0, stoppedRunners: 1, targetMachineIds: ['m'] },
        });
        expect(text).toContain('Applied to 2 members');
        expect(text).toContain('1 administrator skipped');
    });
});

describe('RoleProfilesPanel', () => {
    const members = [
        member('u-bound', { effectivePolicy: { roleProfileId: profile.id } as any }),
        member('u-free'),
        member('u-admin', { role: 'admin' }),
        member('u-waiting', { approvalPending: true }),
    ];
    const panel = (onReload = vi.fn()) => React.createElement(RoleProfilesPanel, {
        profiles: [profile], availableExtensions: [], members, machines: [], machineRoles: {}, dingtalkEnabled: false, onReload,
    });

    it('applies a role to chosen non-admin members, filtered to those without one', async () => {
        const onReload = vi.fn();
        const tree = await render(panel(onReload));
        await press(tree, `role-apply-open-${profile.id}`);
        expect(has(tree, 'role-apply-member-u-admin')).toBe(false);
        expect(has(tree, 'role-apply-member-u-waiting')).toBe(false);
        await press(tree, 'role-apply-filter-unbound');
        expect(has(tree, 'role-apply-member-u-bound')).toBe(false);
        await press(tree, 'role-apply-select-all');
        await press(tree, 'role-apply-confirm');
        expect(calls).toContainEqual({ method: 'POST', path: `/v1/lmc/access/role-profiles/${profile.id}/apply`, body: { accountIds: ['u-free'] } });
        expect(has(tree, 'role-apply-result')).toBe(true);
        expect(onReload).toHaveBeenCalled();
    });

    it('syncs the members bound to a role', async () => {
        const tree = await render(panel());
        await press(tree, `role-sync-${profile.id}`);
        expect(calls).toContainEqual({ method: 'POST', path: `/v1/lmc/access/role-profiles/${profile.id}/sync`, body: undefined });
        expect(has(tree, 'role-profiles-notice')).toBe(true);
    });

    it('asks in its own overlay before deleting', async () => {
        const tree = await render(panel());
        await press(tree, `role-delete-${profile.id}`);
        expect(calls).toEqual([]);
        await press(tree, 'role-delete-confirm-button');
        expect(calls).toEqual([{ method: 'DELETE', path: `/v1/lmc/access/role-profiles/${profile.id}`, body: undefined }]);
        expect(has(tree, 'role-profiles-notice')).toBe(true);
    });

    it('saves an edited role and syncs its bound members on request', async () => {
        const tree = await render(panel());
        await press(tree, `role-edit-${profile.id}`);
        await press(tree, 'role-editor-save-sync');
        expect(calls.at(-1)).toMatchObject({ method: 'PUT', path: `/v1/lmc/access/role-profiles/${profile.id}`, body: { name: 'Research', syncAssignedMembers: true } });
    });

    it('will not create a role without a name', async () => {
        const tree = await render(panel());
        await press(tree, 'role-create');
        expect(has(tree, 'role-editor-save-sync')).toBe(false);
        await press(tree, 'role-editor-save');
        expect(calls).toEqual([]);
        expect(has(tree, 'role-editor-error')).toBe(true);
        await act(async () => { node(tree, 'role-editor-name').props.onChangeText('QA'); });
        await press(tree, 'role-editor-save');
        expect(calls.at(-1)).toMatchObject({ method: 'POST', path: '/v1/lmc/access/role-profiles', body: { name: 'QA', syncMachines: false } });
    });
});

describe('RoleProfileStrip', () => {
    it('applies a role in one press and then asks for fresh permissions', async () => {
        const onApplied = vi.fn();
        const tree = await render(React.createElement(RoleProfileStrip, { member: member('u-free'), profiles: [profile], onApplied, onCreated: vi.fn() }));
        await press(tree, 'member-role-switch-u-free');
        await press(tree, `member-role-apply-${profile.id}`);
        expect(calls).toContainEqual({ method: 'POST', path: `/v1/lmc/access/role-profiles/${profile.id}/apply`, body: { accountIds: ['u-free'] } });
        expect(onApplied).toHaveBeenCalledTimes(1);
    });

    it('saves a member as a new role and binds them', async () => {
        const onCreated = vi.fn();
        const tree = await render(React.createElement(RoleProfileStrip, { member: member('u-free'), profiles: [], onApplied: vi.fn(), onCreated }));
        await press(tree, 'member-role-save-as-u-free');
        await act(async () => { node(tree, 'role-from-member-name').props.onChangeText('Ops'); });
        await press(tree, 'role-from-member-save');
        expect(calls).toContainEqual({ method: 'POST', path: '/v1/lmc/access/role-profiles/from-member/u-free', body: { name: 'Ops', bindSourceMember: true } });
        expect(onCreated).toHaveBeenCalled();
    });
});

describe('PendingApprovalPanel with roles', () => {
    it('approves with the chosen role and hides the manual controls', async () => {
        const onApprove = vi.fn();
        const tree = await render(React.createElement(PendingApprovalPanel, {
            member: member('u-new', { approvalPending: true }), machines: [], defaultPreset: null, roleProfiles: [profile],
            busy: false, onApprove, onReject: vi.fn(), onCancel: vi.fn(),
        }));
        await press(tree, `member-approval-role-${profile.id}`);
        expect(tree.root.findAll((n: any) => n.type === 'ClusterAccess')).toHaveLength(0);
        await press(tree, 'member-approval-confirm-u-new');
        expect(onApprove).toHaveBeenCalledWith({ roleProfileId: profile.id, adminNote: null });
    });
});
