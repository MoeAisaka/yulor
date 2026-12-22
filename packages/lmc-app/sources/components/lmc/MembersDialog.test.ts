import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

const { openResourceSharingList, clipboardSetString, mockMachines } = vi.hoisted(() => ({
    openResourceSharingList: vi.fn(),
    clipboardSetString: vi.fn().mockResolvedValue(true),
    mockMachines: { current: [] as any[] },
}));

// Sign-in settings have their own tests (LoginOnboardingSection).
vi.mock('./dingtalk/LoginOnboardingSection', () => ({ LoginOnboardingSection: 'LoginOnboardingSection' }));
vi.mock('react-native', () => ({
    View: 'View',
    ScrollView: 'ScrollView',
    Pressable: 'Pressable',
    TextInput: 'TextInput',
    ActivityIndicator: 'ActivityIndicator',
    Platform: { OS: 'web' },
    useWindowDimensions: () => ({ width: 1200, height: 800 }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-safe-area-context', () => ({
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock('expo-clipboard', () => ({
    setStringAsync: clipboardSetString,
}));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                surface: '#ffffff',
                surfaceHigh: '#f8f8f8',
                surfacePressed: '#f0f0f2',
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
vi.mock('./SmoothCollapsible', () => ({
    SmoothCollapsible: ({ children, expanded }: any) => (expanded ? React.createElement('SmoothCollapsible', null, children) : null),
    SmoothChevron: 'SmoothChevron',
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
// The detail page embeds the governance editor inline: no `onClose`, so no collapse action.
vi.mock('./MemberGovernanceEditor', () => ({
    MemberGovernanceEditor: (props: any) => React.createElement('View', { testID: 'member-governance-editor', memberId: props.member.id, hasOnClose: typeof props.onClose === 'function' }),
}));
vi.mock('@/modal', () => ({ Modal: { show: vi.fn(), confirm: vi.fn().mockResolvedValue(true) } }));
vi.mock('@/sync/sync', () => ({
    sync: { getCredentials: () => ({ token: 'web-token-123', secret: 's' }) },
}));
vi.mock('@/sync/storage', () => ({
    useAllMachines: () => mockMachines.current,
}));
vi.mock('@/sync/serverConfig', () => ({
    getServerUrl: () => 'https://yulor.example.com/',
}));
vi.mock('./ResourceSharingDialog', () => ({
    openResourceSharingList,
}));
vi.mock('./ConcurrencySettingsDialog', () => ({
    formatConcurrencySummary: () => '成员 6 · 主账号 12 · 总计 30',
    openConcurrencySettingsDialog: vi.fn(),
}));
vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'zh-Hans',
    isChineseLanguage: () => true,
    getDateLocale: () => 'zh-CN',
    t: (key: string, params?: Record<string, string>) =>
        ({
            'lmc.dialogs.closeDialog': `关闭${params?.title ?? ''}`,
            'lmc.sharing.membersTitle': '成员与权限',
            'lmc.sharing.membersIntro': '成员管理自己的资源共享；管理员可设置成员共享。',
            'lmc.sharing.inviteMember': '邀请成员',
            'lmc.sharing.refresh': '刷新',
            'lmc.sharing.inviteNotice': '邀请有效期 24 小时，只能加入一次。',
            'lmc.sharing.copyInviteLink': '复制邀请链接',
            'lmc.sharing.inviteCopied': '已复制邀请链接',
            'lmc.sharing.membersSection': '成员列表',
            'lmc.sharing.meBadge': '当前账号',
            'lmc.sharing.disabledBadge': '已停用',
            'lmc.sharing.roleAdmin': '管理员',
            'lmc.sharing.roleCoAdmin': '协管员',
            'lmc.sharing.roleMember': '成员',
            'lmc.sharing.sharedResources': '共享资源',
            'lmc.sharing.makeMember': '设为成员',
            'lmc.sharing.makeCoAdmin': '设为协管员',
            'lmc.sharing.makeAdmin': '设为管理员',
            'lmc.sharing.disable': '停用',
            'lmc.sharing.enable': '恢复',
            'lmc.sharing.inviteHistory': '邀请记录',
            'lmc.sharing.inviteHistoryEmpty': '暂无邀请记录，点击上方「邀请成员」可生成一次性加入链接。',
            'lmc.sharing.invitePending': '待加入',
            'lmc.sharing.inviteUsed': '已使用',
            'lmc.sharing.inviteRevoked': '已撤销',
            'lmc.sharing.inviteExpired': '已过期',
            'lmc.sharing.revoke': '撤销',
            'lmc.sharing.updateMemberConfirmTitle': '修改成员权限',
            'lmc.sharing.updateMemberConfirmBody': '确认修改？',
            'lmc.sharing.applyChanges': '应用修改',
            'lmc.sharing.actionFailed': '操作失败，请重试',
            'lmc.sharing.signInRequired': '请先登录 LMC',
        })[key] ?? key,
}));

import { accountRequest, accountUpdate } from '@/sync/apiAccounts';
import { MembersDialog } from './MembersDialog';
import {
    applyModelAccessChange,
    buildMemberGovernancePolicyPatch,
    resolveModelAccessState,
    summarizeOnboardingPolicyBadges,
} from './MemberPolicyFields';
import { translateLmcServerMessage } from '@/utils/lmc/serverErrorText';
import { MEMBERS_DIRECTORY_COPY } from '@/utils/lmc/membersDirectoryCopy';

describe('accountRequest & MembersDialog', () => {
    it('omits Content-Type on bodyless POST/DELETE requests and includes it when a JSON body is present', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ id: 'inv-1', token: 'tok-abc' }),
        });
        vi.stubGlobal('fetch', fetchMock);

        try {
            await accountRequest('/v1/lmc/invitations', { method: 'POST' });
            const postInit = fetchMock.mock.calls[0]?.[1] as RequestInit;
            const postHeaders = postInit.headers as Record<string, string>;
            expect(postHeaders.Authorization).toBe('Bearer web-token-123');
            expect(postHeaders['Content-Type']).toBeUndefined();

            await accountRequest('/v1/lmc/invitations/inv-1', { method: 'DELETE' });
            const deleteInit = fetchMock.mock.calls[1]?.[1] as RequestInit;
            const deleteHeaders = deleteInit.headers as Record<string, string>;
            expect(deleteHeaders['Content-Type']).toBeUndefined();

            await accountUpdate(
                { id: 'u-2', username: 'bob', role: 'member', enabled: false, accessVersion: 2 },
                { role: 'member', enabled: true },
            );
            const patchInit = fetchMock.mock.calls[2]?.[1] as RequestInit;
            const patchHeaders = patchInit.headers as Record<string, string>;
            expect(patchHeaders['Content-Type']).toBe('application/json');
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('renders a one-row-per-member directory, opens a detail page for role/note changes, and creates, copies and revokes invitations', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        let invitesState: Array<{
            id: string;
            createdById: string;
            expiresAt: string;
            consumedAt: string | null;
            revokedAt: string | null;
            token?: string;
        }> = [];
        let memberNote: string | null = null;
        let memberRole: 'member' | 'co_admin' | 'admin' = 'member';

        const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
            const path = url.replace('https://yulor.example.com/', '');
            const method = init?.method ?? 'GET';
            const headers = (init?.headers ?? {}) as Record<string, string>;

            if (path === '/v1/lmc/accounts/me') {
                return {
                    ok: true,
                    json: async () => ({
                        account: { id: 'u-admin', username: 'Alice', role: 'admin', enabled: true, accessVersion: 1 },
                        capabilities: { version: 3, fileSharing: true, sessionSharing: true, sharedExecution: true },
                    }),
                };
            }
            if (path === '/v1/lmc/accounts') {
                return {
                    ok: true,
                    json: async () => ({
                        accounts: [
                            { id: 'u-admin', username: 'Alice', adminNote: null, role: 'admin', enabled: true, accessVersion: 1 },
                            { id: 'u-member', username: 'candidate-web-check', adminNote: memberNote, role: memberRole, enabled: false, accessVersion: 2 },
                        ],
                    }),
                };
            }
            if (path === '/v1/lmc/accounts/u-member' && method === 'PATCH') {
                const payload = JSON.parse(String(init?.body ?? '{}'));
                memberRole = payload.role ?? memberRole;
                return {
                    ok: true,
                    json: async () => ({
                        account: { id: 'u-member', username: 'candidate-web-check', adminNote: memberNote, role: memberRole, enabled: payload.enabled ?? false, accessVersion: 3 },
                    }),
                };
            }
            if (path === '/v1/lmc/accounts/u-member/note' && method === 'PUT') {
                const payload = JSON.parse(String(init?.body ?? '{}'));
                memberNote = payload.note ?? null;
                return { ok: true, json: async () => ({ accountId: 'u-member', adminNote: memberNote }) };
            }
            if (path === '/v1/lmc/onboarding/defaults' && method === 'GET') {
                return { ok: false, status: 404, json: async () => ({ error: 'not found' }) };
            }
            if (path === '/v1/lmc/machines/roles' && method === 'GET') {
                return { ok: true, json: async () => ({ roles: {} }) };
            }
            if (path === '/v1/lmc/invitations' && method === 'GET') {
                return { ok: true, json: async () => ({ invitations: invitesState }) };
            }
            if (path === '/v1/lmc/invitations' && method === 'POST') {
                expect(headers['Content-Type']).toBeUndefined();
                const created = {
                    id: 'inv-live-1',
                    createdById: 'u-admin',
                    expiresAt: '2099-01-01T00:00:00.000Z',
                    consumedAt: null,
                    revokedAt: null,
                    token: 'invite_secret_token_43chars',
                };
                invitesState = [created];
                return { ok: true, json: async () => created };
            }
            if (path === '/v1/lmc/invitations/inv-live-1' && method === 'DELETE') {
                expect(headers['Content-Type']).toBeUndefined();
                invitesState = [{ ...invitesState[0]!, revokedAt: '2026-11-02T08:00:00.000Z' }];
                return { ok: true, json: async () => ({ success: true }) };
            }
            throw new Error(`Unexpected request: ${method} ${path}`);
        });
        vi.stubGlobal('fetch', fetchMock);

        let tree: any;
        try {
            await act(async () => {
                tree = create(React.createElement(MembersDialog, { onClose: vi.fn() }));
            });

            const textContent = () =>
                tree.root
                    .findAllByType('Text')
                    .map((n: any) => n.children.join(''))
                    .join(' | ');
            const findButton = (label: string) =>
                tree.root.findAllByType('Pressable').find((b: any) =>
                    b.findAllByType('Text').some((tNode: any) => tNode.children.join('') === label),
                );

            // Directory: one compact row per member, quiet micro-tags, role column, no inline action buttons.
            expect(textContent()).toContain('Alice');
            expect(textContent()).toContain('当前账号');
            expect(textContent()).toContain('管理员');
            expect(textContent()).toContain('candidate-web-check');
            expect(textContent()).toContain('已停用');
            expect(tree.root.findByProps({ testID: 'member-row-u-admin' }).props.accessibilityRole).toBe('button');
            expect(tree.root.findByProps({ testID: 'member-row-u-member' })).toBeDefined();
            expect(tree.root.findAllByProps({ testID: 'member-role-u-member-co_admin' })).toHaveLength(0);
            expect(tree.root.findAllByProps({ testID: 'member-detail-view' })).toHaveLength(0);

            // Invitations live on their own tab.
            await act(async () => {
                tree.root.findByProps({ testID: 'members-tab-invites' }).props.onPress();
            });
            expect(textContent()).toContain('暂无邀请记录');
            await act(async () => {
                tree.root.findByProps({ testID: 'members-tab-members' }).props.onPress();
            });

            // The signed-in sole admin's detail page: demotions are disabled and there is no danger zone.
            await act(async () => {
                tree.root.findByProps({ testID: 'member-row-u-admin' }).props.onPress();
            });
            expect(tree.root.findByProps({ testID: 'member-detail-view' })).toBeDefined();
            expect(tree.root.findByProps({ testID: 'member-role-u-admin-member' }).props.disabled).toBe(true);
            expect(tree.root.findByProps({ testID: 'member-role-u-admin-co_admin' }).props.disabled).toBe(true);
            expect(tree.root.findAllByProps({ testID: 'member-detail-danger' })).toHaveLength(0);
            await act(async () => {
                tree.root.findByProps({ testID: 'member-detail-back' }).props.onPress();
            });

            // Member detail: governance editor embedded inline, role switch, restore action.
            await act(async () => {
                tree.root.findByProps({ testID: 'member-row-u-member' }).props.onPress();
            });
            const editor = tree.root.findByProps({ testID: 'member-governance-editor' });
            expect(editor.props.memberId).toBe('u-member');
            expect(editor.props.hasOnClose).toBe(false);
            expect(tree.root.findByProps({ testID: 'member-detail-shared-resources' })).toBeDefined();
            expect(tree.root.findByProps({ testID: 'member-role-u-member-co_admin' }).props.disabled).toBe(false);
            expect(tree.root.findByProps({ testID: 'member-role-u-member-admin' }).props.disabled).toBe(false);
            expect(tree.root.findByProps({ testID: 'member-toggle-enabled-u-member' }).props.disabled).toBe(false);
            expect(findButton('恢复')).toBeDefined();

            await act(async () => {
                tree.root.findByProps({ testID: 'member-role-u-member-co_admin' }).props.onPress();
            });
            expect(memberRole).toBe('co_admin');
            expect(textContent()).toContain('协管员');

            // Edit and save admin remark -> remark leads, username follows in parentheses
            await act(async () => {
                tree.root.findByProps({ testID: 'member-note-edit-u-member' }).props.onPress();
            });
            await act(async () => {
                tree.root.findByProps({ testID: 'member-note-input-u-member' }).props.onChangeText('林默');
            });
            await act(async () => {
                tree.root.findByProps({ testID: 'member-note-save-u-member' }).props.onPress();
            });
            expect(textContent()).toContain('林默（candidate-web-check）');

            await act(async () => {
                tree.root.findByProps({ testID: 'member-detail-back' }).props.onPress();
            });
            expect(tree.root.findAllByProps({ testID: 'member-detail-view' })).toHaveLength(0);

            // Invite from the command bar, then copy and revoke from the invitations tab.
            await act(async () => {
                tree.root.findByProps({ testID: 'members-invite-button' }).props.onPress();
            });
            expect(textContent()).toContain('https://yulor.example.com/#lmc-invite=invite_secret_token_43chars');
            expect(tree.root.findByProps({ testID: 'members-tab-count-invites' }).props.children).toBe(1);
            await act(async () => {
                findButton('复制邀请链接')!.props.onPress();
            });
            expect(clipboardSetString).toHaveBeenCalledWith(
                'https://yulor.example.com/#lmc-invite=invite_secret_token_43chars',
            );
            // Dismissing the generated link keeps the invitation record.
            await act(async () => {
                tree.root.findByProps({ testID: 'members-invite-link-dismiss' }).props.onPress();
            });
            expect(tree.root.findAllByProps({ testID: 'members-invite-link' })).toHaveLength(0);
            await act(async () => {
                tree.root.findByProps({ testID: 'members-tab-invites' }).props.onPress();
            });
            expect(textContent()).toContain('待加入');
            expect(textContent()).not.toContain('暂无邀请记录');
            await act(async () => {
                findButton('撤销')!.props.onPress();
            });
            expect(textContent()).toContain('已撤销');
        } finally {
            if (tree) await act(async () => tree.unmount());
            vi.unstubAllGlobals();
        }
    });

    it('configures and saves full new-member default governance policy (review, fast mode, efforts, models) in onboarding defaults and invitations', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        mockMachines.current = [
            {
                id: 'm-1',
                active: true,
                metadata: {
                    host: 'Workstation-A',
                    modelCatalogs: {
                        agy: {
                            models: [
                                { id: 'gemini-4-neon', name: 'Gemini 4 Neon' },
                                { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
                            ],
                        },
                    },
                },
            },
        ];
        let savedDefaults: any = {
            machines: [],
            extensions: [],
            policy: {
                promptReviewLevel: 'strict',
                modelPolicy: { allowFastMode: true },
            },
        };
        let lastInviteBody: any = null;
        let invitesState: any[] = [];

        const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
            const url = String(input);
            const path = url.replace('https://yulor.example.com/', '');
            const method = (init?.method ?? 'GET').toUpperCase();

            if (path === '/v1/lmc/accounts/me') {
                return {
                    ok: true,
                    json: async () => ({
                        account: { id: 'u-admin', username: 'Alice', role: 'admin', enabled: true, accessVersion: 1 },
                        capabilities: { version: 1, fileSharing: true, sessionSharing: true, sharedExecution: true },
                    }),
                };
            }
            if (path === '/v1/lmc/accounts' && method === 'GET') {
                return {
                    ok: true,
                    json: async () => ({
                        accounts: [{ id: 'u-admin', username: 'Alice', role: 'admin', enabled: true, accessVersion: 1 }],
                    }),
                };
            }
            if (path === '/v1/lmc/onboarding/defaults' && method === 'GET') {
                return { ok: true, json: async () => ({ preset: savedDefaults, availableExtensions: [] }) };
            }
            if (path === '/v1/lmc/machines/roles' && method === 'GET') {
                return { ok: true, json: async () => ({ roles: { 'm-1': 'work' } }) };
            }
            if (path === '/v1/lmc/onboarding/defaults' && method === 'PUT') {
                const payload = JSON.parse(String(init?.body ?? '{}'));
                savedDefaults = payload.preset;
                return { ok: true, json: async () => ({ preset: savedDefaults, availableExtensions: [] }) };
            }
            if (path === '/v1/lmc/invitations' && method === 'GET') {
                return { ok: true, json: async () => ({ invitations: invitesState }) };
            }
            if (path === '/v1/lmc/invitations' && method === 'POST') {
                lastInviteBody = JSON.parse(String(init?.body ?? '{}'));
                const created = {
                    id: 'inv-policy-1',
                    createdById: 'u-admin',
                    expiresAt: '2099-01-01T00:00:00.000Z',
                    consumedAt: null,
                    revokedAt: null,
                    token: 'invite_policy_token_43chars',
                    preset: lastInviteBody.preset,
                };
                invitesState = [created];
                return { ok: true, json: async () => created };
            }
            throw new Error(`Unexpected request: ${method} ${path}`);
        });
        vi.stubGlobal('fetch', fetchMock);

        let tree: any;
        try {
            await act(async () => {
                tree = create(React.createElement(MembersDialog, { onClose: vi.fn() }));
            });

            // The defaults editor has its own tab.
            await act(async () => {
                tree.root.findByProps({ testID: 'members-tab-defaults' }).props.onPress();
            });

            // Toggle review -> none, fast mode -> false, effort -> low + medium, and restrict 1 model
            await act(async () => {
                tree.root.findByProps({ testID: 'onboarding-policy-review-none' }).props.onPress();
            });
            await act(async () => {
                tree.root.findByProps({ testID: 'onboarding-policy-fast-mode' }).props.onPress();
            });
            await act(async () => {
                tree.root.findByProps({ testID: 'onboarding-policy-effort-low' }).props.onPress();
                tree.root.findByProps({ testID: 'onboarding-policy-effort-medium' }).props.onPress();
            });
            const byId = (testID: string) => tree.root.findAll((n: any) => n.type === 'Pressable' && n.props.testID === testID);
            // Model rows no longer render a duplicate left checkbox; the 3-state strip is the single source of truth.
            const legacyLeftCheckboxes = tree.root
                .findAllByType('Pressable')
                .filter((p: any) => typeof p.props.testID === 'string' && p.props.testID.startsWith('onboarding-policy-model-agy-'));
            expect(legacyLeftCheckboxes).toHaveLength(0);

            const modelLabels = tree.root
                .findAllByType('View')
                .filter((v: any) => typeof v.props.testID === 'string' && v.props.testID.startsWith('onboarding-policy-model-label-agy-'));
            expect(modelLabels.length).toBeGreaterThanOrEqual(2);
            const agyModelKeys = modelLabels.map((v: any) => String(v.props.testID).replace('onboarding-policy-model-label-agy-', ''));
            const firstModelKey = agyModelKeys[0]!;
            const secondModelKey = agyModelKeys[1]!;
            expect(secondModelKey).not.toBe(firstModelKey);

            // Disable every agy model except the first one via the 3-state strip.
            for (const key of agyModelKeys.slice(1)) {
                await act(async () => {
                    byId(`onboarding-policy-model-access-agy-${key}-disabled`)[0]!.props.onPress();
                });
            }

            const findButton = (label: string) =>
                tree.root.findAllByType('Pressable').find((b: any) =>
                    b.findAllByType('Text').some((tNode: any) => tNode.children.join('') === label),
                );

            await act(async () => {
                await findButton('lmc.sharing.onboardingSaveDefaults')!.props.onPress();
            });

            expect(savedDefaults.policy).toEqual({
                promptReviewLevel: 'none',
                modelPolicy: {
                    allowFastMode: false,
                    allowedEffortLevels: ['low', 'medium'],
                    allowedModels: { agy: [firstModelKey] },
                },
            });

            await act(async () => {
                await findButton('邀请成员')!.props.onPress();
            });

            expect(lastInviteBody?.preset?.policy).toEqual({
                promptReviewLevel: 'none',
                modelPolicy: {
                    allowFastMode: false,
                    allowedEffortLevels: ['low', 'medium'],
                    allowedModels: { agy: [firstModelKey] },
                },
            });

            const textContent = tree.root
                .findAllByType('Text')
                .map((n: any) => n.children.join(''))
                .join(' | ');
            expect(textContent).toContain('免审查');
            expect(textContent).toContain('禁 Fast');
            expect(textContent).toContain('思考:low/medium');
            expect(textContent).toContain('限 1 模型');

            // Worker-only governance: reserve ONLY the second agy model, and lock Codex CLI via the decoupled switch.
            // 3 states while the engine is fully available; the allowlisted model reads "full", the other "disabled".
            for (const state of ['full', 'worker', 'disabled']) {
                expect(byId(`onboarding-policy-model-access-agy-${secondModelKey}-${state}`)).toHaveLength(1);
            }
            expect(byId(`onboarding-policy-model-access-agy-${firstModelKey}-full`)[0].props.accessibilityState.selected).toBe(true);
            expect(byId(`onboarding-policy-model-access-agy-${secondModelKey}-disabled`)[0].props.accessibilityState.selected).toBe(true);
            expect(byId('onboarding-policy-engine-worker-only-agy')[0].props.accessibilityState.checked).toBe(false);
            await act(async () => {
                byId(`onboarding-policy-model-access-agy-${secondModelKey}-worker`)[0].props.onPress();
            });
            // Marking one model worker-only changes ONLY that model; the first model remains full access.
            expect(byId(`onboarding-policy-model-access-agy-${secondModelKey}-worker`)[0].props.accessibilityState.selected).toBe(true);
            expect(byId(`onboarding-policy-model-access-agy-${firstModelKey}-full`)[0].props.accessibilityState.selected).toBe(true);
            // Every strip keeps one fixed height, whatever is selected.
            const stripHeights = new Set(
                tree.root.findAll((n: any) => n.type === 'View' && n.props.accessibilityRole === 'radiogroup').map((n: any) => n.props.style.height),
            );
            expect([...stripHeights]).toEqual([24]);

            // Locking the entire CLI via the decoupled switch shows calm 2-state Allow/Disabled per model
            // and never mutates individual workerOnlyModels when toggled off again.
            await act(async () => {
                byId('onboarding-policy-model-tab-codex')[0].props.onPress();
            });
            await act(async () => {
                byId('onboarding-policy-engine-worker-only-codex')[0].props.onPress();
            });
            expect(byId('onboarding-policy-engine-worker-only-codex')[0].props.accessibilityState.checked).toBe(true);
            const codexAccess = tree.root
                .findAll((n: any) => n.type === 'Pressable' && typeof n.props.testID === 'string' && n.props.testID.startsWith('onboarding-policy-model-access-codex-'));
            expect(codexAccess.length).toBeGreaterThan(0);
            expect(codexAccess.some((n: any) => n.props.testID.endsWith('-full'))).toBe(false);
            expect(codexAccess.filter((n: any) => n.props.testID.endsWith('-worker')).every((n: any) => n.props.accessibilityState.selected && n.props.accessibilityLabel === '允许')).toBe(true);

            await act(async () => {
                await findButton('lmc.sharing.onboardingSaveDefaults')!.props.onPress();
            });
            expect(savedDefaults.policy.modelPolicy).toEqual({
                allowFastMode: false,
                allowedEffortLevels: ['low', 'medium'],
                // Reserving a model under an active allowlist allowlists it too, or no Worker could run it.
                allowedModels: { agy: [firstModelKey, secondModelKey] },
                workerOnlyEngines: ['codex'],
                workerOnlyModels: { agy: [secondModelKey] },
            });
            const badgeText = tree.root.findAllByType('Text').map((n: any) => n.children.join('')).join(' | ');
            expect(badgeText).toContain('1 引擎仅执行节点');
            expect(badgeText).toContain('1 模型仅执行节点');

            // Back to "full access": the reservation is cleared, the allowlist entry stays.
            await act(async () => {
                byId('onboarding-policy-model-tab-agy')[0].props.onPress();
            });
            await act(async () => {
                byId(`onboarding-policy-model-access-agy-${secondModelKey}-full`)[0].props.onPress();
            });
            await act(async () => {
                await findButton('lmc.sharing.onboardingSaveDefaults')!.props.onPress();
            });
            expect(savedDefaults.policy.modelPolicy.workerOnlyModels).toBeUndefined();
            expect(savedDefaults.policy.modelPolicy.allowedModels).toEqual({ agy: [firstModelKey, secondModelKey] });
            expect(savedDefaults.policy.modelPolicy.workerOnlyEngines).toEqual(['codex']);
        } finally {
            mockMachines.current = [];
            if (tree) await act(async () => tree.unmount());
            vi.unstubAllGlobals();
        }
    });

    it('floats DingTalk members awaiting approval to the top, shows the banner, and approves them in one step', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        mockMachines.current = [{ id: 'm-1', active: true, metadata: { displayName: 'Studio Mac' } }];
        let pending = true;
        const approveBodies: unknown[] = [];
        const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
            const path = url.replace('https://yulor.example.com/', '');
            const method = init?.method ?? 'GET';
            if (path === '/v1/lmc/accounts/me') {
                return { ok: true, json: async () => ({ account: { id: 'u-admin', username: 'Alice', role: 'admin', enabled: true, accessVersion: 1 }, capabilities: { version: 3 } }) };
            }
            if (path === '/v1/lmc/accounts') {
                return {
                    ok: true,
                    json: async () => ({
                        accounts: [
                            { id: 'u-admin', username: 'Alice', adminNote: null, role: 'admin', enabled: true, accessVersion: 1, approvalPending: false },
                            { id: 'u-new', username: 'dt_wangwu', adminNote: '王五', role: 'member', enabled: true, accessVersion: 1, approvalPending: pending, approvalRequestedAt: pending ? 1 : null },
                        ],
                    }),
                };
            }
            if (path === '/v1/lmc/accounts/u-new/approve' && method === 'POST') {
                approveBodies.push(JSON.parse(String(init?.body ?? '{}')));
                pending = false;
                return { ok: true, json: async () => ({ accountId: 'u-new', approvalPending: false, machines: 1, extensions: 0, policyApplied: false }) };
            }
            if (path === '/v1/lmc/onboarding/defaults') return { ok: false, status: 404, json: async () => ({}) };
            if (path === '/v1/lmc/machines/roles') return { ok: true, json: async () => ({ roles: {} }) };
            if (path === '/v1/lmc/invitations') return { ok: true, json: async () => ({ invitations: [] }) };
            throw new Error(`Unexpected request: ${method} ${path}`);
        });
        vi.stubGlobal('fetch', fetchMock);
        let tree: any;
        try {
            await act(async () => {
                tree = create(React.createElement(MembersDialog, { onClose: vi.fn() }));
            });
            const texts = () => tree.root.findAllByType('Text').map((n: any) => n.children.join(''));
            expect(texts()).toContain('dingtalk.approval.badge');
            expect(tree.root.findAll((n: any) => n.props?.testID === 'members-pending-banner').length).toBe(1);
            // Pending member card is rendered before the admin's card.
            const names = texts().filter((x: string) => x.includes('Alice') || x.includes('dt_wangwu'));
            expect(names[0]).toContain('dt_wangwu');

            const approveButton = tree.root.find((n: any) => n.props?.testID === 'member-approve-u-new' && typeof n.props?.onPress === 'function');
            await act(async () => { approveButton.props.onPress(); });
            expect(tree.root.findAll((n: any) => n.props?.testID === 'member-approval-panel-u-new').length).toBeGreaterThan(0);
            const machineToggle = tree.root.find((n: any) => n.props?.testID === 'member-approval-machine-m-1' && typeof n.props?.onPress === 'function');
            await act(async () => { machineToggle.props.onPress(); });
            const confirm = tree.root.find((n: any) => n.props?.testID === 'member-approval-confirm-u-new' && typeof n.props?.onPress === 'function');
            await act(async () => { confirm.props.onPress(); });
            await act(async () => { await Promise.resolve(); });

            expect(approveBodies).toEqual([{ grants: [{ machineId: 'm-1', actions: ['read', 'execute'] }], adminNote: '王五' }]);
            expect(texts()).not.toContain('dingtalk.approval.badge');
            expect(tree.root.findAll((n: any) => n.props?.testID === 'members-pending-banner').length).toBe(0);
        } finally {
            await act(async () => tree?.unmount());
            mockMachines.current = [];
            vi.unstubAllGlobals();
        }
    });

    it('grants dynamic cluster access from the onboarding preset and from the approval panel', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const approveBodies: unknown[] = [];
        const savedPresets: any[] = [];
        const preset = { machines: [], extensions: [], policy: { promptReviewLevel: 'strict', modelPolicy: { allowFastMode: false } } };
        const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
            const path = url.replace('https://yulor.example.com/', '');
            const method = init?.method ?? 'GET';
            if (path === '/v1/lmc/accounts/me') {
                return { ok: true, json: async () => ({ account: { id: 'u-admin', username: 'Alice', role: 'admin', enabled: true, accessVersion: 1 }, capabilities: { version: 3 } }) };
            }
            if (path === '/v1/lmc/accounts') {
                return {
                    ok: true,
                    json: async () => ({
                        accounts: [
                            { id: 'u-admin', username: 'Alice', role: 'admin', enabled: true, accessVersion: 1 },
                            { id: 'u-new', username: 'dt_wangwu', role: 'member', enabled: true, accessVersion: 1, approvalPending: true, approvalRequestedAt: 1 },
                        ],
                    }),
                };
            }
            if (path === '/v1/lmc/accounts/u-new/approve' && method === 'POST') {
                approveBodies.push(JSON.parse(String(init?.body ?? '{}')));
                return { ok: true, json: async () => ({ accountId: 'u-new', approvalPending: false, machines: 0, extensions: 0, policyApplied: true }) };
            }
            if (path === '/v1/lmc/onboarding/defaults' && method === 'PUT') {
                const saved = JSON.parse(String(init?.body ?? '{}')).preset;
                savedPresets.push(saved);
                return { ok: true, json: async () => ({ preset: saved, availableExtensions: [] }) };
            }
            if (path === '/v1/lmc/onboarding/defaults') return { ok: true, json: async () => ({ preset, availableExtensions: [] }) };
            if (path === '/v1/lmc/machines/roles') return { ok: true, json: async () => ({ roles: {} }) };
            if (path === '/v1/lmc/invitations') return { ok: true, json: async () => ({ invitations: [] }) };
            throw new Error(`Unexpected request: ${method} ${path}`);
        });
        vi.stubGlobal('fetch', fetchMock);
        let tree: any;
        const press = async (testID: string) => {
            const node = tree.root.find((n: any) => n.props?.testID === testID && typeof n.props?.onPress === 'function');
            await act(async () => { node.props.onPress(); });
        };
        const flip = async (testID: string, value: boolean) => {
            const node = tree.root.find((n: any) => n.props?.testID === testID && typeof n.props?.onValueChange === 'function');
            await act(async () => { node.props.onValueChange(value); });
        };
        try {
            await act(async () => {
                tree = create(React.createElement(MembersDialog, { onClose: vi.fn() }));
            });

            await press('member-approve-u-new');
            await flip('member-approval-cluster-u-new-toggle', true);
            await press('member-approval-cluster-u-new-engine-codex');
            await press('member-approval-confirm-u-new');
            await act(async () => { await Promise.resolve(); });

            // The changed cluster choice travels with the preset's other rules.
            expect(approveBodies).toEqual([{
                useDefaultPreset: true,
                policy: { ...preset.policy, clusterAccess: { enabled: true, engines: ['claude', 'agy'] } },
                grants: [],
                adminNote: null,
            }]);
        } finally {
            await act(async () => tree?.unmount());
            vi.unstubAllGlobals();
        }
    });

    it('approves a pending member in one click with saved defaults and re-syncs checkboxes when following defaults', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        mockMachines.current = [{ id: 'm-1', active: true, metadata: { displayName: 'Studio Mac' } }];
        const approveBodies: unknown[] = [];
        const preset = {
            machines: [{ machineId: 'm-1', actions: ['read', 'execute', 'execute:agy'] }],
            extensions: [],
            policy: { promptReviewLevel: 'strict', clusterAccess: { enabled: true, engines: ['agy'] } },
        };
        const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
            const path = url.replace('https://yulor.example.com/', '');
            const method = init?.method ?? 'GET';
            if (path === '/v1/lmc/accounts/me') {
                return { ok: true, json: async () => ({ account: { id: 'u-admin', username: 'Alice', role: 'admin', enabled: true, accessVersion: 1 }, capabilities: { version: 3 } }) };
            }
            if (path === '/v1/lmc/accounts') {
                return {
                    ok: true,
                    json: async () => ({
                        accounts: [
                            { id: 'u-admin', username: 'Alice', role: 'admin', enabled: true, accessVersion: 1 },
                            { id: 'u-new', username: 'dt_lisi', adminNote: '李四', role: 'member', enabled: true, accessVersion: 1, approvalPending: true, approvalRequestedAt: 1 },
                        ],
                    }),
                };
            }
            if (path === '/v1/lmc/accounts/u-new/approve' && method === 'POST') {
                approveBodies.push(JSON.parse(String(init?.body ?? '{}')));
                return { ok: true, json: async () => ({ accountId: 'u-new', approvalPending: false, machines: 1, extensions: 0, policyApplied: true }) };
            }
            if (path === '/v1/lmc/onboarding/defaults') return { ok: true, json: async () => ({ preset, availableExtensions: [] }) };
            if (path === '/v1/lmc/machines/roles') return { ok: true, json: async () => ({ roles: {} }) };
            if (path === '/v1/lmc/invitations') return { ok: true, json: async () => ({ invitations: [] }) };
            throw new Error(`Unexpected request: ${method} ${path}`);
        });
        vi.stubGlobal('fetch', fetchMock);
        let tree: any;
        const press = async (testID: string) => {
            const node = tree.root.find((n: any) => n.props?.testID === testID && typeof n.props?.onPress === 'function');
            await act(async () => { node.props.onPress(); });
        };
        try {
            await act(async () => {
                tree = create(React.createElement(MembersDialog, { onClose: vi.fn() }));
            });

            // 1. One-click quick approve right on the pending card
            await press('member-quick-approve-u-new');
            await act(async () => { await Promise.resolve(); });
            expect(approveBodies).toEqual([{ useDefaultPreset: true, adminNote: '李四' }]);

            // 2. Inside customize panel: untick m-1 -> sync back to defaults -> submit sends pure useDefaultPreset
            approveBodies.length = 0;
            await press('member-approve-u-new');
            await press('member-approval-machine-m-1');
            await press('member-approval-sync-defaults-u-new');
            await press('member-approval-confirm-u-new');
            await act(async () => { await Promise.resolve(); });
            expect(approveBodies).toEqual([{ useDefaultPreset: true, adminNote: '李四' }]);
        } finally {
            await act(async () => tree?.unmount());
            mockMachines.current = [];
            vi.unstubAllGlobals();
        }
    });

    it('displays each member Yulor tier badge, outdated indicator, and interactive tier summary filters for admins', async () => {
        const fetchMock = vi.fn(async (url: string) => {
            const path = new URL(url).pathname.replace(/^\/+/, '/');
            if (path === '/v1/lmc/accounts/me') {
                return { ok: true, json: async () => ({ account: { id: 'u-admin', username: 'Alice', role: 'admin', enabled: true, accessVersion: 1 }, capabilities: { version: 3 } }) };
            }
            if (path === '/v1/lmc/accounts') {
                return {
                    ok: true,
                    json: async () => ({
                        accounts: [
                            {
                                id: 'u-admin',
                                username: 'Alice',
                                role: 'admin',
                                enabled: true,
                                accessVersion: 1,
                                yulorTier: { tier: 'basic', boundDeviceCount: 0, companionDeviceCount: 0, outdatedCompanionCount: 0 },
                            },
                            {
                                id: 'u-plus',
                                username: 'bob',
                                adminNote: '张三',
                                role: 'member',
                                enabled: true,
                                accessVersion: 1,
                                yulorTier: { tier: 'plus', boundDeviceCount: 9, companionDeviceCount: 2, outdatedCompanionCount: 0 },
                            },
                            {
                                id: 'u-pro',
                                username: 'carol',
                                adminNote: '李四',
                                role: 'member',
                                enabled: true,
                                accessVersion: 1,
                                yulorTier: { tier: 'pro', boundDeviceCount: 2, companionDeviceCount: 2, outdatedCompanionCount: 1 },
                            },
                        ],
                    }),
                };
            }
            if (path === '/v1/lmc/onboarding/defaults') return { ok: true, json: async () => ({ preset: { machines: [], extensions: [] }, availableExtensions: [] }) };
            if (path === '/v1/lmc/machines/roles') return { ok: true, json: async () => ({ roles: {} }) };
            if (path === '/v1/lmc/invitations') return { ok: true, json: async () => ({ invitations: [] }) };
            throw new Error(`Unexpected request: ${path}`);
        });
        vi.stubGlobal('fetch', fetchMock);
        let tree: any;
        const collectText = (node: any): string => {
            if (node == null) return '';
            if (typeof node === 'string' || typeof node === 'number') return String(node);
            if (Array.isArray(node)) return node.map(collectText).join(' ');
            if (node.children) return node.children.map(collectText).join(' ');
            return '';
        };
        try {
            await act(async () => {
                tree = create(React.createElement(MembersDialog, { onClose: vi.fn() }));
            });

            const fullText = collectText(tree.toJSON());
            expect(fullText).toContain('专业版 1');
            expect(fullText).toContain('进阶版 1');
            expect(fullText).toContain('基础版 1');
            expect(fullText).toContain('进阶版 · 2/9');
            expect(fullText).toContain('专业版 · 2/2');
            // The directory row only carries a quiet dot; the wording lives on the detail page.
            expect(fullText).not.toContain('可升级');
            expect(tree.root.findAll((n: any) => typeof n.type === 'string' && n.props?.testID === 'member-tier-badge-u-plus')).toHaveLength(1);
            expect(tree.root.findAll((n: any) => typeof n.type === 'string' && n.props?.testID === 'member-tier-outdated-u-pro')).toHaveLength(1);

            // Clicking the Plus filter narrows the list to Plus members only; clicking again resets to all.
            const plusFilter = tree.root.find((n: any) => n.props?.testID === 'members-tier-filter-plus' && typeof n.props?.onPress === 'function');
            await act(async () => { plusFilter.props.onPress(); });
            const filteredText = collectText(tree.toJSON());
            expect(filteredText).toContain('张三');
            expect(filteredText).not.toContain('李四');

            await act(async () => { plusFilter.props.onPress(); });
            expect(collectText(tree.toJSON())).toContain('李四');

            // Detail page repeats the tier badge and spells out the available upgrade.
            await act(async () => { tree.root.findByProps({ testID: 'member-row-u-pro' }).props.onPress(); });
            const detailText = collectText(tree.toJSON());
            expect(detailText).toContain('专业版 · 2/2');
            expect(detailText).toContain('可升级');
        } finally {
            await act(async () => tree?.unmount());
            vi.unstubAllGlobals();
        }
    });

    it('shows each member\u2019s primary pool with a +N for extra ones, and leaves administrators unrestricted', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const effectivePolicy = { promptReviewLevel: 'strict', modelPolicy: { allowedModels: {}, allowedEffortLevels: [], allowFastMode: true }, clusterAccess: { enabled: true, engines: ['claude'] } };
        const account = (id: string, role: string, extra: object = {}) => ({ id, username: id, role, enabled: true, accessVersion: 1, effectivePolicy, ...extra });
        vi.stubGlobal('fetch', vi.fn(async (url: string) => {
            const path = new URL(url).pathname.replace(/^\/+/, '/');
            const json = (body: unknown) => ({ ok: true, json: async () => body });
            if (path === '/v1/lmc/accounts/me') return json({ account: account('root', 'admin'), capabilities: { version: 3 } });
            if (path === '/v1/lmc/accounts') return json({ accounts: [
                account('root', 'admin'),
                account('co', 'co_admin', { effectiveClusterPoolId: 'design', extraClusterPoolIds: ['ops', 'default'], effectiveMultiPoolMode: 'best_fit' }),
                account('bob', 'member', { effectiveClusterPoolId: 'design' }),
                account('old', 'member'),
            ] });
            if (path === '/v1/lmc/cluster/pools') return json({ pools: [{ id: 'default', name: 'x' }, { id: 'design', name: 'Design' }, { id: 'ops', name: 'Ops' }] });
            if (path === '/v1/lmc/machines/roles') return json({ roles: {} });
            if (path === '/v1/lmc/invitations') return json({ invitations: [] });
            return { ok: false, status: 404, json: async () => ({ error: 'not found' }) };
        }));
        let tree: any;
        try {
            await act(async () => { tree = create(React.createElement(MembersDialog, { onClose: vi.fn() })); });
            await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
            const text = (testID: string) => tree.root.findAll((n: any) => typeof n.type === 'string' && n.props.testID === testID)
                .map((n: any) => n.findAllByType('Text').map((item: any) => item.children.join('')).join(''));
            expect(text('member-pool-co')).toEqual(['Design']);
            expect(text('member-extra-pools-co')).toEqual(['+2']);
            expect(text('member-pool-bob')).toEqual(['Design']);
            expect(text('member-extra-pools-bob')).toEqual([]);
            expect([...text('member-pool-root'), ...text('member-pool-old')]).toEqual([]);
            await act(async () => { tree.root.findByProps({ testID: 'member-row-root' }).props.onPress(); });
            expect(text('member-pool-root')).toEqual(['orgAccess.multiPool.unrestricted']);
        } finally {
            await act(async () => tree?.unmount());
            vi.unstubAllGlobals();
        }
    });

    it('searches, filters (including needs-attention), keeps the pending inbox apart, and preserves state when returning from a detail page', async () => {
        const fetchMock = vi.fn(async (url: string) => {
            const path = new URL(url).pathname.replace(/^\/+/, '/');
            if (path === '/v1/lmc/accounts/me') {
                return { ok: true, json: async () => ({ account: { id: 'u-admin', username: 'Alice', role: 'admin', enabled: true, accessVersion: 1 }, capabilities: { version: 3 } }) };
            }
            if (path === '/v1/lmc/accounts') {
                return {
                    ok: true,
                    json: async () => ({
                        accounts: [
                            { id: 'u-admin', username: 'Alice', role: 'admin', enabled: true, accessVersion: 1 },
                            { id: 'u-bob', username: 'bob', adminNote: '张三', role: 'member', enabled: true, accessVersion: 1 },
                            { id: 'u-carol', username: 'carol', role: 'member', enabled: false, accessVersion: 1 },
                            {
                                id: 'u-frank',
                                username: 'frank',
                                role: 'co_admin',
                                enabled: true,
                                accessVersion: 1,
                                yulorTier: { tier: 'plus', boundDeviceCount: 1, companionDeviceCount: 1, outdatedCompanionCount: 1 },
                            },
                            { id: 'u-dave', username: 'dave', role: 'member', enabled: true, approvalPending: true, accessVersion: 1 },
                        ],
                    }),
                };
            }
            if (path === '/v1/lmc/onboarding/defaults') return { ok: false, status: 404, json: async () => ({ error: 'not found' }) };
            if (path === '/v1/lmc/machines/roles') return { ok: true, json: async () => ({ roles: {} }) };
            if (path === '/v1/lmc/invitations') return { ok: true, json: async () => ({ invitations: [] }) };
            throw new Error(`Unexpected request: ${path}`);
        });
        vi.stubGlobal('fetch', fetchMock);
        let tree: any;
        const rows = () =>
            tree.root
                .findAll((n: any) => typeof n.props?.testID === 'string' && n.props.testID.startsWith('member-row-') && typeof n.props.onPress === 'function')
                .map((n: any) => n.props.testID as string);
        try {
            await act(async () => {
                tree = create(React.createElement(MembersDialog, { onClose: vi.fn() }));
            });

            // Pending member sits in the inbox and is not a directory row.
            expect(rows()).toEqual(['member-row-u-admin', 'member-row-u-bob', 'member-row-u-carol', 'member-row-u-frank']);
            expect(tree.root.findByProps({ testID: 'member-pending-u-dave' })).toBeDefined();
            expect(tree.root.findByProps({ testID: 'member-approve-u-dave' })).toBeDefined();
            expect(tree.root.findAllByProps({ testID: 'member-quick-approve-u-dave' })).toHaveLength(0);
            expect(tree.root.findByProps({ testID: 'members-directory-header' })).toBeDefined();

            // Search by note; the clear button restores everyone.
            await act(async () => {
                tree.root.findByProps({ testID: 'members-search-input' }).props.onChangeText('张三');
            });
            expect(rows()).toEqual(['member-row-u-bob']);
            await act(async () => {
                tree.root.findByProps({ testID: 'members-search-clear' }).props.onPress();
            });
            expect(rows()).toHaveLength(4);

            // Needs attention: disabled or an outdated Companion.
            await act(async () => {
                tree.root.find((n: any) => n.props?.testID === 'members-filter-attention' && typeof n.props.onPress === 'function').props.onPress();
            });
            expect(rows()).toEqual(['member-row-u-carol', 'member-row-u-frank']);

            // Open a detail page and come back: search, filter and tab are exactly as left.
            await act(async () => {
                tree.root.findByProps({ testID: 'members-search-input' }).props.onChangeText('car');
            });
            expect(rows()).toEqual(['member-row-u-carol']);
            await act(async () => {
                tree.root.findByProps({ testID: 'member-row-u-carol' }).props.onPress();
            });
            expect(tree.root.findAllByProps({ testID: 'members-search-input' })).toHaveLength(0);
            await act(async () => {
                tree.root.findByProps({ testID: 'member-detail-back' }).props.onPress();
            });
            expect(tree.root.findByProps({ testID: 'members-search-input' }).props.value).toBe('car');
            expect(rows()).toEqual(['member-row-u-carol']);
            expect(
                tree.root.find((n: any) => n.props?.testID === 'members-filter-attention' && typeof n.props.onPress === 'function').props.accessibilityState,
            ).toMatchObject({ selected: true });

            // A search that matches nobody explains itself and offers a way out.
            await act(async () => {
                tree.root.findByProps({ testID: 'members-search-input' }).props.onChangeText('zzz');
            });
            expect(rows()).toEqual([]);
            expect(tree.root.findByProps({ testID: 'members-tier-filter-empty' })).toBeDefined();
            await act(async () => {
                tree.root.findByProps({ testID: 'members-search-input' }).props.onChangeText('');
            });

            // Narrow container: the column header and role column drop out, role moves into the subtitle.
            const directoryInner = tree.root.find((n: any) => n.type === 'View' && typeof n.props?.onLayout === 'function');
            await act(async () => {
                directoryInner.props.onLayout({ nativeEvent: { layout: { width: 400, height: 300 } } });
            });
            expect(tree.root.findAllByProps({ testID: 'members-directory-header' })).toHaveLength(0);
        } finally {
            await act(async () => tree?.unmount());
            vi.unstubAllGlobals();
        }
    });

    it('surfaces save errors inside MemberDetailView, keeps note editor open on failure, and excludes pending members from directory tier pill counts', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
            const path = url.replace('https://yulor.example.com/', '');
            const method = init?.method ?? 'GET';
            if (path === '/v1/lmc/accounts/me') {
                return {
                    ok: true,
                    json: async () => ({
                        account: { id: 'u-admin', username: 'Alice', role: 'admin', enabled: true, accessVersion: 1 },
                        capabilities: { version: 3, fileSharing: true, sessionSharing: true, sharedExecution: true },
                    }),
                };
            }
            if (path === '/v1/lmc/accounts') {
                return {
                    ok: true,
                    json: async () => ({
                        accounts: [
                            { id: 'u-admin', username: 'Alice', role: 'admin', enabled: true, accessVersion: 1, yulorTier: { tier: 'pro', boundDeviceCount: 1, companionDeviceCount: 1, outdatedCompanionCount: 0 } },
                            { id: 'u-pending', username: 'Newbie', role: 'member', enabled: true, approvalPending: true, accessVersion: 1, yulorTier: { tier: 'basic', boundDeviceCount: 0, companionDeviceCount: 0, outdatedCompanionCount: 0 } },
                            { id: 'u-member', username: 'Bob', adminNote: '老备注', role: 'member', enabled: true, accessVersion: 2, yulorTier: { tier: 'plus', boundDeviceCount: 1, companionDeviceCount: 0, outdatedCompanionCount: 0 } },
                        ],
                    }),
                };
            }
            if (path === '/v1/lmc/accounts/u-member/note' && method === 'PUT') {
                return { ok: false, status: 500, json: async () => ({ error: '保存备注失败' }) };
            }
            if (path === '/v1/lmc/onboarding/defaults') return { ok: false, status: 404, json: async () => ({}) };
            if (path === '/v1/lmc/machines/roles') return { ok: true, json: async () => ({ roles: {} }) };
            if (path === '/v1/lmc/invitations') return { ok: true, json: async () => ({ invitations: [] }) };
            if (path.startsWith('/v1/lmc/accounts/u-member/')) return { ok: true, json: async () => ({ grants: [], policy: null }) };
            throw new Error(`Unexpected request: ${method} ${path}`);
        });
        vi.stubGlobal('fetch', fetchMock);

        let tree: any;
        try {
            await act(async () => {
                tree = create(React.createElement(MembersDialog, { onClose: vi.fn() }));
            });

            // Pending member (basic) lives in the inbox, so the Basic directory filter pill shows 0 instead of 1.
            const basicFilter = tree.root.findByProps({ testID: 'members-tier-filter-basic' });
            expect(basicFilter.props.accessibilityLabel).toContain('0');

            // Enter Bob's detail page and trigger a failing remark save.
            await act(async () => {
                tree.root.findByProps({ testID: 'member-row-u-member' }).props.onPress();
            });
            await act(async () => {
                tree.root.findByProps({ testID: 'member-note-edit-u-member' }).props.onPress();
            });
            await act(async () => {
                tree.root.findByProps({ testID: 'member-note-input-u-member' }).props.onChangeText('新备注草稿');
            });
            await act(async () => {
                await tree.root.findByProps({ testID: 'member-note-save-u-member' }).props.onPress();
            });

            // Error banner is visible inside MemberDetailView, and the editor stays open with the draft intact.
            const detailError = tree.root.findByProps({ testID: 'member-detail-error' });
            expect(detailError.findAllByType('Text').map((n: any) => n.children.join('')).join('')).toContain('保存备注失败');
            const noteInput = tree.root.findByProps({ testID: 'member-note-input-u-member' });
            expect(noteInput.props.value).toBe('新备注草稿');

            // Returning to the directory clears the stale detail error.
            await act(async () => {
                tree.root.findByProps({ testID: 'member-detail-back' }).props.onPress();
            });
            expect(tree.root.findAllByProps({ testID: 'member-detail-error' })).toHaveLength(0);
            expect(tree.root.findAllByType('Text').map((n: any) => n.children.join('')).join('')).not.toContain('保存备注失败');
        } finally {
            await act(async () => tree?.unmount());
            vi.unstubAllGlobals();
        }
    });

    it('ships every directory string in all 11 languages, with no CJK outside Chinese/Japanese and no emoji', () => {
        const languages = ['en', 'zh-Hans', 'zh-SG', 'zh-TW', 'zh-HK', 'zh-MO', 'ja', 'fr', 'de', 'es', 'ru'] as const;
        const keys = Object.keys(MEMBERS_DIRECTORY_COPY.en);
        for (const lang of languages) {
            const copy = MEMBERS_DIRECTORY_COPY[lang] as unknown as Record<string, string>;
            expect(Object.keys(copy).sort()).toEqual([...keys].sort());
            for (const key of keys) {
                expect(copy[key]!.trim().length, `${lang}.${key}`).toBeGreaterThan(0);
                expect(copy[key], `${lang}.${key}`).not.toMatch(/\p{Extended_Pictographic}/u);
            }
        }
        for (const lang of ['en', 'fr', 'de', 'es', 'ru'] as const) {
            for (const value of Object.values(MEMBERS_DIRECTORY_COPY[lang])) {
                expect(value).not.toMatch(/[぀-ヿ㐀-鿿]/);
            }
        }
    });
});

describe('member policy worker-only helpers', () => {
    it('resolves the access state of a model row', () => {
        const base = { modelKey: 'm-1', allowedModels: [] as string[], workerOnlyModels: [] as string[], engineWorkerOnly: false };
        expect(resolveModelAccessState(base)).toBe('full');
        expect(resolveModelAccessState({ ...base, allowedModels: ['m-1'] })).toBe('full');
        expect(resolveModelAccessState({ ...base, allowedModels: ['m-2'] })).toBe('disabled');
        expect(resolveModelAccessState({ ...base, workerOnlyModels: ['m-1'] })).toBe('worker');
        expect(resolveModelAccessState({ ...base, allowedModels: ['m-2'], workerOnlyModels: ['m-1'] })).toBe('worker');
        expect(resolveModelAccessState({ ...base, engineWorkerOnly: true })).toBe('worker');
        expect(resolveModelAccessState({ ...base, engineWorkerOnly: true, allowedModels: ['m-2'] })).toBe('disabled');
    });

    it('keeps the allowlist and the worker-only list consistent across state changes', () => {
        const catalogKeys = ['m-1', 'm-2', 'm-3'];
        const change = (next: 'full' | 'worker' | 'disabled', allowedModels: string[], workerOnlyModels: string[], engineWorkerOnly = false) =>
            applyModelAccessChange({ modelKey: 'm-1', next, allowedModels, workerOnlyModels, catalogKeys, engineWorkerOnly });

        // Worker only, no allowlist: only the reservation is recorded.
        expect(change('worker', [], [])).toEqual({ allowedModels: [], workerOnlyModels: ['m-1'] });
        // Worker only under an active allowlist: allowlisted as well.
        expect(change('worker', ['m-2'], [])).toEqual({ allowedModels: ['m-2', 'm-1'], workerOnlyModels: ['m-1'] });
        // Full access clears the reservation and re-allowlists a disabled model.
        expect(change('full', ['m-2', 'm-1'], ['m-1'])).toEqual({ allowedModels: ['m-2', 'm-1'], workerOnlyModels: [] });
        expect(change('full', ['m-2'], [])).toEqual({ allowedModels: ['m-2', 'm-1'], workerOnlyModels: [] });
        // Disabled removes it from both lists.
        expect(change('disabled', ['m-2', 'm-1'], ['m-1'])).toEqual({ allowedModels: ['m-2'], workerOnlyModels: [] });
        // Disabled with no allowlist starts one from the rest of the catalog.
        expect(change('disabled', [], ['m-1'])).toEqual({ allowedModels: ['m-2', 'm-3'], workerOnlyModels: [] });
        // The last usable model cannot be disabled: an empty allowlist would mean "everything".
        expect(change('disabled', ['m-1'], ['m-1'])).toEqual({ allowedModels: ['m-1'], workerOnlyModels: ['m-1'] });
        // On a worker-only engine "worker" needs no per-model entry.
        expect(change('worker', ['m-2'], [], true)).toEqual({ allowedModels: ['m-2', 'm-1'], workerOnlyModels: [] });
    });

    it('writes worker-only rules into the policy patch and summarises them in both languages', () => {
        const patch = buildMemberGovernancePolicyPatch({
            promptReviewLevel: 'strict',
            allowFastMode: true,
            allowedEffortLevels: [],
            allowedModelsByEngine: { claude: [], codex: [], agy: [] },
            workerOnlyEngines: ['claude', 'claude', 'bogus' as any],
            workerOnlyModelsByEngine: { codex: [' m-1 ', 'm-1', ''], agy: [] },
        });
        expect(patch.modelPolicy).toEqual({
            allowFastMode: true,
            workerOnlyEngines: ['claude'],
            workerOnlyModels: { codex: ['m-1'] },
        });
        expect(summarizeOnboardingPolicyBadges(patch, true)).toEqual(['1 引擎仅执行节点', '1 模型仅执行节点']);
        const en = summarizeOnboardingPolicyBadges(patch, false);
        expect(en).toEqual(['1 worker-only CLI', '1 worker-only models']);
        expect(en.join(' ')).not.toMatch(/[\u3400-\u9fff]/);

        // Nothing reserved: the patch stays as small as before.
        const plain = buildMemberGovernancePolicyPatch({
            promptReviewLevel: 'strict',
            allowFastMode: true,
            allowedEffortLevels: [],
            allowedModelsByEngine: { claude: [], codex: [], agy: [] },
        });
        expect(plain.modelPolicy).toEqual({ allowFastMode: true });
    });

    it('localises the worker-only server errors', () => {
        expect(translateLmcServerMessage(undefined, 'engine_worker_only')).toContain('仅限执行节点');
        expect(translateLmcServerMessage(undefined, 'model_worker_only')).toContain('仅限执行节点');
        // A message from the server still wins in Chinese.
        expect(translateLmcServerMessage('服务端文案', 'model_worker_only')).toBe('服务端文案');
    });
});
