import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

const { openResourceSharingList, clipboardSetString, mockMachines } = vi.hoisted(() => ({
    openResourceSharingList: vi.fn(),
    clipboardSetString: vi.fn().mockResolvedValue(true),
    mockMachines: { current: [] as any[] },
}));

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

    it('renders structured member cards, empty invite state, creates invite links, and revokes active invitations', async () => {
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

            expect(textContent()).toContain('Alice');
            expect(textContent()).toContain('当前账号');
            expect(textContent()).toContain('管理员');
            expect(textContent()).toContain('candidate-web-check');
            expect(textContent()).toContain('已停用');
            expect(textContent()).toContain('暂无邀请记录');

            // Sole enabled admin's role demotions are disabled to prevent self-lockout,
            // while member's 3-way selector allows promoting to co_admin or admin.
            const buttons = () => tree.root.findAllByType('Pressable');
            const findButton = (label: string) =>
                buttons().find((b: any) =>
                    b.findAllByType('Text').some((tNode: any) => tNode.children.join('') === label),
                );

            expect(tree.root.findByProps({ testID: 'member-role-u-admin-member' }).props.disabled).toBe(true);
            expect(tree.root.findByProps({ testID: 'member-role-u-admin-co_admin' }).props.disabled).toBe(true);
            expect(tree.root.findByProps({ testID: 'member-role-u-member-co_admin' }).props.disabled).toBe(false);
            expect(tree.root.findByProps({ testID: 'member-role-u-member-admin' }).props.disabled).toBe(false);
            expect(findButton('恢复')?.props.disabled).toBe(false);

            // Promote member to co_admin via the 3-way inline selector
            await act(async () => {
                tree.root.findByProps({ testID: 'member-role-u-member-co_admin' }).props.onPress();
            });
            expect(memberRole).toBe('co_admin');
            expect(textContent()).toContain('协管员');

            // Click "邀请成员"
            await act(async () => {
                findButton('邀请成员')!.props.onPress();
            });

            expect(textContent()).toContain('https://yulor.example.com/#lmc-invite=invite_secret_token_43chars');
            expect(textContent()).toContain('待加入');
            expect(textContent()).not.toContain('暂无邀请记录');

            // Copy link
            await act(async () => {
                findButton('复制邀请链接')!.props.onPress();
            });
            expect(clipboardSetString).toHaveBeenCalledWith(
                'https://yulor.example.com/#lmc-invite=invite_secret_token_43chars',
            );

            // Revoke active invite
            await act(async () => {
                findButton('撤销')!.props.onPress();
            });
            expect(textContent()).toContain('已撤销');

            // Edit and save admin remark on member -> remark leads, username follows in parentheses
            const noteButtons = buttons().filter((b: any) =>
                b.findAllByType('Text').some((tNode: any) => tNode.children.join('') === '备注'),
            );
            expect(noteButtons.length).toBeGreaterThanOrEqual(2);
            await act(async () => {
                noteButtons[1]!.props.onPress();
            });
            const noteInput = tree.root.findByProps({ testID: 'member-note-input-u-member' });
            await act(async () => {
                noteInput.props.onChangeText('小铁');
            });
            await act(async () => {
                findButton('保存')!.props.onPress();
            });
            expect(textContent()).toContain('小铁（candidate-web-check）');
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

            // Expand onboarding defaults panel first (collapsed by default for cleaner layout)
            await act(async () => {
                tree.root.findByProps({ testID: 'onboarding-defaults-toggle' }).props.onPress();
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
            const modelButtons = tree.root
                .findAllByType('Pressable')
                .filter((p: any) => typeof p.props.testID === 'string' && p.props.testID.startsWith('onboarding-policy-model-agy-'));
            expect(modelButtons.length).toBeGreaterThan(0);
            const firstModelKey = String(modelButtons[0]!.props.testID).replace('onboarding-policy-model-agy-', '');
            await act(async () => {
                modelButtons[0]!.props.onPress();
            });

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
            expect(fullText).toContain('可升级');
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
        } finally {
            await act(async () => tree?.unmount());
            vi.unstubAllGlobals();
        }
    });
});
