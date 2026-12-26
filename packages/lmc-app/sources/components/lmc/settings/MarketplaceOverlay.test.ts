import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { updateSubscriptionMock, createAdminItemMock, updatePersonalMock, updateAdminMock, versionsMock, rollbackMock } = vi.hoisted(() => ({
    updatePersonalMock: vi.fn(),
    updateAdminMock: vi.fn(),
    versionsMock: vi.fn(),
    rollbackMock: vi.fn(),
    createAdminItemMock: vi.fn().mockResolvedValue({}),
    updateSubscriptionMock: vi.fn().mockResolvedValue({ ok: true }),
}));

const viewport = vi.hoisted(() => ({ width: 1280 }));
vi.mock('../SmoothCollapsible', () => ({ SmoothCollapsible: ({ expanded, children }: any) => (expanded ? children : null), SmoothChevron: () => null }));
vi.mock('../honors/MemberIdentityChip', () => ({ MemberIdentityChip: (props: { name: string }) => props.name }));
vi.mock('react-native', () => ({
    ActivityIndicator: (props: Record<string, unknown>) => React.createElement('ActivityIndicator', props),
    Modal: (props: Record<string, unknown>) => React.createElement('Modal', props, props.children as React.ReactNode),
    Platform: { OS: 'web', select: (map: Record<string, unknown>) => map.web ?? map.default },
    ScrollView: (props: Record<string, unknown>) => React.createElement('ScrollView', props, props.children as React.ReactNode),
    TextInput: (props: Record<string, unknown>) => React.createElement('TextInput', props),
    View: (props: Record<string, unknown>) => React.createElement('View', props, props.children as React.ReactNode),
    useWindowDimensions: () => ({ width: viewport.width, height: 800 }),
}));

vi.mock('react-native-svg', () => ({ default: 'Svg', Circle: 'Circle', Path: 'Path', Rect: 'Rect' }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                surface: '#FFFFFF',
                surfaceHigh: '#F5F5F7',
                text: '#111827',
                textSecondary: '#6B7280',
                divider: '#E5E7EB',
            },
        },
    }),
}));

vi.mock('@expo/vector-icons', () => ({
    Ionicons: (props: Record<string, unknown>) => React.createElement('Ionicons', props),
}));

vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: (props: Record<string, unknown>) =>
        React.createElement('InteractionPressable', props, props.children as React.ReactNode),
}));

vi.mock('@/components/StyledText', () => ({
    Text: (props: Record<string, unknown>) => React.createElement('Text', props, props.children as React.ReactNode),
}));

vi.mock('@/constants/Typography', () => ({
    Typography: {
        default: () => ({}),
        mono: () => ({}),
    },
}));

vi.mock('@/text', () => ({
    t: (key: string) => key,
    getCurrentLanguage: () => 'zh-Hans',
    isChineseLanguage: () => true,
}));

vi.mock('../lmcColors', () => ({
    withAlpha: (color: string) => color,
    lmcColors: () => ({
        brand: '#6D28D9',
        brandInk: '#6D28D9',
        tertiary: '#9CA3AF',
        rowSelected: '#F3F4F6',
    }),
}));

vi.mock('../elevation', () => ({
    lmcElevation: () => ({}),
    lmcSurfaceBorder: () => ({}),
}));

vi.mock('./MarketplaceSquircleIcon', () => ({
    MarketplaceSquircleIcon: (props: Record<string, unknown>) => React.createElement('MarketplaceSquircleIcon', props),
}));

vi.mock('@/components/Switch', () => ({ Switch: 'Switch' }));
const account = vi.hoisted(() => ({ isAdmin: true }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => account }));
vi.mock('@/modal', () => ({ Modal: { alert: vi.fn(), confirm: vi.fn(), prompt: vi.fn() } }));
vi.mock('@/utils/lmc/sessionStatusLine', () => ({ formatRelativeShort: () => '3m' }));
vi.mock('@/sync/apiMarketplace', () => ({
    fetchMarketplaceComments: vi.fn(async (itemId: string) => ({ itemId, comments: [], total: 0, canComment: true })),
    postMarketplaceComment: vi.fn(),
    deleteMarketplaceComment: vi.fn(),
    patchMarketplaceCommentSummary: vi.fn(),
    createAdminMarketplaceItem: createAdminItemMock,
    fetchAdminMarketplaceAudienceOptions: vi.fn(),
    createPersonalMarketplaceItem: vi.fn(),
    startMarketplaceItemOAuth: vi.fn(),
    completeMarketplaceItemOAuth: vi.fn(),
    fetchMarketplaceItemOAuthStatus: vi.fn(),
    disconnectMarketplaceItemOAuth: vi.fn(),
    MARKETPLACE_CHANGE_NOTE_MAX: 240,
    updatePersonalMarketplaceItem: updatePersonalMock,
    updateAdminMarketplaceItem: updateAdminMock,
    fetchMarketplaceItemVersions: versionsMock,
    rollbackMarketplaceItem: rollbackMock,
    estimateContextTokens: (content?: string | null) => Math.ceil((content ?? '').trim().length / 4),
    renderMarketplaceWorkflow: vi.fn(),
    updateMarketplaceSubscription: updateSubscriptionMock,
}));

import { CustomExtensionOverlay, ItemConfigOverlay, ItemDetailOverlay } from './MarketplaceOverlay';
import { MarketplaceVersionHistoryModal } from './MarketplaceVersionHistoryModal';
import type { MarketplaceItemView } from '@/sync/apiMarketplace';

function makeDingTalkDocsItem(): MarketplaceItemView {
    return {
        id: 'dingtalk-docs',
        kind: 'mcp',
        scope: 'builtin',
        name: '钉钉文档',
        nameEn: 'DingTalk Docs',
        description: '读写钉钉云文档',
        descriptionEn: 'Read and edit DingTalk Docs',
        category: 'collaboration',
        icon: 'document-text-outline',
        policy: 'optional',
        coreLocked: false,
        enabled: false,
        locked: false,
        lockReason: null,
        managedByAdmin: false,
        configured: false,
        missingRequiredFields: ['url'],
        fields: [
            { key: 'url', configured: false, source: 'none', locked: false },
            { key: 'authHeader', configured: false, source: 'none', locked: false },
        ],
        mcp: {
            serverName: 'dingtalk-docs',
            transport: 'http',
            fields: [
                {
                    key: 'url',
                    label: 'MCP 服务地址',
                    labelEn: 'MCP Server URL',
                    placeholder: 'https://mcp-gw.dingtalk.com/server/...',
                    secret: true,
                    required: true,
                    target: 'url',
                },
                {
                    key: 'authHeader',
                    label: '访问令牌（可选）',
                    labelEn: 'Authorization Token (Optional)',
                    placeholder: '留空或填写 Bearer Token',
                    secret: true,
                    required: false,
                    target: 'header',
                    targetName: 'Authorization',
                    valuePrefix: 'Bearer ',
                },
            ],
        },
        updatedAt: null,
    };
}

describe('MarketplaceOverlay Web modal focus-trap compatibility', () => {
    beforeEach(() => {
        updateSubscriptionMock.mockClear();
    });

    it('renders ItemConfigOverlay via RN Modal (animationType=none on Web) so parent BaseModal ModalFocusTrap yields focus to TextInputs', () => {
        const onClose = vi.fn();
        let tree: ReturnType<typeof create> | undefined;
        act(() => {
            tree = create(
                React.createElement(ItemConfigOverlay, {
                    item: makeDingTalkDocsItem(),
                    managedSecrets: [],
                    onClose,
                    onSaved: vi.fn(),
                }),
            );
        });

        const modals = tree!.root.findAllByType('Modal');
        expect(modals).toHaveLength(1);
        expect(modals[0].props.visible).toBe(true);
        expect(modals[0].props.transparent).toBe(true);
        expect(modals[0].props.animationType).toBe('none');
        expect(modals[0].props.onRequestClose).toBe(onClose);

        // Backdrop dismiss pressable stays non-focusable so ModalFocusTrap focuses dialog controls instead
        const dismissBackdrop = tree!.root.findAllByType('InteractionPressable').find(
            (node: any) => node.props.interaction === 'none',
        );
        expect(dismissBackdrop).toBeDefined();
        expect(dismissBackdrop!.props.accessible).toBe(false);
        expect(dismissBackdrop!.props.focusable).toBe(false);
        expect(dismissBackdrop!.props.tabIndex).toBe(-1);

        act(() => {
            tree!.unmount();
        });
    });

    it('accepts MCP Server URL input and submits secrets when saving DingTalk Docs configuration', async () => {
        const onClose = vi.fn();
        const onSaved = vi.fn();
        let tree: ReturnType<typeof create> | undefined;
        act(() => {
            tree = create(
                React.createElement(ItemConfigOverlay, {
                    item: makeDingTalkDocsItem(),
                    managedSecrets: [],
                    onClose,
                    onSaved,
                }),
            );
        });

        const inputs = tree!.root.findAllByType('TextInput');
        expect(inputs).toHaveLength(2);
        expect(inputs[0].props.editable).toBe(true);

        const endpoint = 'https://mcp-gw.dingtalk.com/server/personal-token-123';
        act(() => {
            inputs[0].props.onChangeText(endpoint);
        });

        const updatedInputs = tree!.root.findAllByType('TextInput');
        expect(updatedInputs[0].props.value).toBe(endpoint);

        const saveBtn = tree!.root.findByProps({ testID: 'marketplace-config-save' });
        await act(async () => {
            await saveBtn.props.onPress();
        });

        expect(updateSubscriptionMock).toHaveBeenCalledWith('dingtalk-docs', {
            enabled: true,
            secrets: { url: endpoint },
        });
        expect(onSaved).toHaveBeenCalledTimes(1);
        expect(onClose).toHaveBeenCalledTimes(1);

        act(() => {
            tree!.unmount();
        });
    });

    it('accepts direct mysql:// and postgresql:// DSNs when configuring sql-readonly', async () => {
        const onClose = vi.fn();
        const onSaved = vi.fn();
        const sqlItem: MarketplaceItemView = {
            ...makeDingTalkDocsItem(),
            id: 'sql-readonly',
            name: '只读 SQL 数据查询',
            nameEn: 'Read-Only SQL (MySQL / PostgreSQL)',
            mcp: {
                serverName: 'sql-readonly',
                transport: 'http',
                fields: [
                    {
                        key: 'url',
                        label: '数据库连接串或 SQL MCP 地址',
                        labelEn: 'Database DSN or SQL MCP URL',
                        placeholder: 'mysql://ro:pass@host:3306/db',
                        secret: true,
                        required: true,
                        target: 'url',
                    },
                ],
            },
            fields: [
                { key: 'url', configured: false, source: 'none', locked: false },
            ],
            missingRequiredFields: ['url'],
        };

        let tree: ReturnType<typeof create> | undefined;
        act(() => {
            tree = create(
                React.createElement(ItemConfigOverlay, {
                    item: sqlItem,
                    managedSecrets: [],
                    onClose,
                    onSaved,
                }),
            );
        });

        const inputs = tree!.root.findAllByType('TextInput');
        expect(inputs).toHaveLength(1);
        const pgDsn = 'postgresql://bi_ro:secret123@10.10.0.25:5432/warehouse';
        act(() => {
            inputs[0].props.onChangeText(pgDsn);
        });

        const saveBtn = tree!.root.findByProps({ testID: 'marketplace-config-save' });
        await act(async () => {
            await saveBtn.props.onPress();
        });

        expect(updateSubscriptionMock).toHaveBeenCalledWith('sql-readonly', {
            enabled: true,
            secrets: { url: pgDsn },
        });
        expect(onSaved).toHaveBeenCalledTimes(1);
        expect(onClose).toHaveBeenCalledTimes(1);

        act(() => {
            tree!.unmount();
        });
    });
});

describe('creating a team item', () => {
    const options = {
        status: 'ready' as const,
        data: {
            departments: [{ corpId: 'c', deptId: 'design', name: 'Design', parentId: null, memberCount: 1 }],
            members: [{ id: 'ann', username: 'ann', displayName: 'Ann', role: 'member' as const, enabled: true, deptIds: ['design'], deptPath: 'Design', topDeptName: 'Design' }],
        },
    };
    let tree: any;
    const find = (testID: string) => tree.root.findAll((node: any) => typeof node.type === 'string' && node.props.testID === testID)[0];
    const textOf = (node: any): string => (typeof node === 'string' ? node : node.children.map(textOf).join(''));
    const press = (node: any) => act(async () => { await node.props.onPress(); });
    const button = (label: string) => tree.root.findAllByType('InteractionPressable').find((node: any) => textOf(node) === label);
    const fill = async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        createAdminItemMock.mockClear();
        await act(async () => {
            tree = create(React.createElement(CustomExtensionOverlay, { visible: true, isAdmin: true, defaultKind: 'context', audienceOptions: options, onLoadAudienceOptions: vi.fn(), onClose: vi.fn(), onCreated: vi.fn() }));
        });
        expect(find('marketplace-custom-audience-row')).toBeUndefined();
        await press(button('发布到全员市场'));
        const inputs = () => tree.root.findAllByType('TextInput');
        await act(async () => inputs().find((node: any) => !node.props.multiline).props.onChangeText('House style'));
        await act(async () => inputs().filter((node: any) => node.props.multiline).at(-1).props.onChangeText('Be brief.'));
    };
    const submit = () => press(tree.root.findAll((node: any) => typeof node.type === 'string' && node.props.testID === 'marketplace-custom-submit')[0]);

    it('aims it at the chosen departments', async () => {
        await fill();
        expect(textOf(find('marketplace-custom-audience'))).toBe('全员');
        await press(find('marketplace-custom-audience'));
        await press(find('marketplace-audience-mode-targeted'));
        await press(find('marketplace-audience-dept-design'));
        await press(find('marketplace-audience-save'));
        expect(find('marketplace-audience-modal')).toBeUndefined();
        expect(textOf(find('marketplace-custom-audience'))).toBe('按部门与成员定向 · Design');
        await submit();
        expect(createAdminItemMock.mock.calls[0][0]).toMatchObject({ kind: 'context', policy: 'optional', audience: { mode: 'targeted', deptIds: ['design'], accountIds: [], excludeAccountIds: [] } });
        await act(async () => tree.unmount());
    });

    it('sends no audience for everyone, which older servers would refuse', async () => {
        await fill();
        await submit();
        expect(createAdminItemMock).toHaveBeenCalledTimes(1);
        expect(createAdminItemMock.mock.calls[0][0]).not.toHaveProperty('audience');
        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });
});

describe('how the server reaches a team MCP', () => {
    const PIN = 'AB'.repeat(32);
    const find = (tree: any, id: string) => tree.root.findAll((node: any) => typeof node.type === 'string' && node.props.testID === id)[0];
    const textOf = (node: any): string => (typeof node === 'string' ? node : node.children.map(textOf).join(''));
    const mount = async (props: object) => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        let tree: any;
        await act(async () => { tree = create(React.createElement(CustomExtensionOverlay, { visible: true, isAdmin: true, defaultKind: 'mcp', audienceOptions: { status: 'idle', data: null }, onLoadAudienceOptions: vi.fn(), onClose: vi.fn(), onCreated: vi.fn(), ...props } as any)); });
        return tree;
    };
    const pressLabel = (tree: any, label: string) => act(async () => { await tree.root.findAllByType('InteractionPressable').find((node: any) => textOf(node) === label).props.onPress(); });
    const submit = (tree: any, id: string) => act(async () => { await find(tree, id).props.onPress(); });
    const teamItem = (mcp: object = {}) => ({
        ...makeDingTalkDocsItem(), id: 'tickets', scope: 'team', name: 'Tickets', nameEn: '', descriptionEn: '', fields: [], version: 2, canEdit: true, editableItemId: 'tickets', editableScope: 'team',
        mcp: { serverName: 'tickets', transport: 'http', url: 'https://example.com/mcp', fields: [], ...mcp },
    }) as unknown as MarketplaceItemView;
    afterEach(() => { account.isAdmin = true; vi.unstubAllGlobals(); });

    it('lets a full administrator relay a new team server and pin its certificate', async () => {
        createAdminItemMock.mockClear();
        const tree = await mount({});
        expect(find(tree, 'marketplace-custom-relay')).toBeUndefined();
        await pressLabel(tree, '发布到全员市场');
        await act(async () => {
            const inputs = tree.root.findAllByType('TextInput');
            inputs.find((node: any) => String(node.props.placeholder).includes('周报整理助手')).props.onChangeText('Tickets');
            inputs.find((node: any) => String(node.props.placeholder).includes('https://example.com/mcp')).props.onChangeText('https://example.com/mcp');
        });
        await act(async () => { find(tree, 'marketplace-custom-relay-relay').props.onValueChange(true); find(tree, 'marketplace-custom-relay-tls-pin').props.onChangeText('zz'); });
        await submit(tree, 'marketplace-custom-submit');
        expect(createAdminItemMock).not.toHaveBeenCalled();
        await act(async () => { find(tree, 'marketplace-custom-relay-tls-pin').props.onChangeText(PIN.match(/../g)!.join(':')); });
        await submit(tree, 'marketplace-custom-submit');
        expect(createAdminItemMock.mock.calls[0][0].mcp).toMatchObject({ serverRelay: true, tlsPinSha256: PIN.toLowerCase() });
        await act(async () => tree.unmount());
    });

    it('lets Quick Ask call a new team server, with the name it waits under', async () => {
        createAdminItemMock.mockClear();
        const tree = await mount({});
        expect(find(tree, 'marketplace-custom-quick-ask')).toBeUndefined();
        await pressLabel(tree, '发布到全员市场');
        await act(async () => {
            const inputs = tree.root.findAllByType('TextInput');
            inputs.find((node: any) => String(node.props.placeholder).includes('周报整理助手')).props.onChangeText('Tickets');
            inputs.find((node: any) => String(node.props.placeholder).includes('https://example.com/mcp')).props.onChangeText('https://example.com/mcp');
        });
        expect(find(tree, 'marketplace-custom-quick-ask-label')).toBeUndefined();
        await act(async () => { find(tree, 'marketplace-custom-quick-ask-allow').props.onValueChange(true); });
        expect(find(tree, 'marketplace-custom-quick-ask-label').props.maxLength).toBe(32);
        await act(async () => { find(tree, 'marketplace-custom-quick-ask-label').props.onChangeText('  BI   Engine '); });
        await submit(tree, 'marketplace-custom-submit');
        expect(createAdminItemMock.mock.calls[0][0].mcp).toMatchObject({ quickAskAllowed: true, quickAskWaitLabel: 'BI Engine' });
        await act(async () => tree.unmount());
    });

    it('switches Quick Ask off again, and leaves it alone when something else changes', async () => {
        updateAdminMock.mockReset().mockResolvedValue({});
        const item = teamItem({ quickAskAllowed: true, quickAskWaitLabel: 'BI Engine' });
        const save = async (change: (tree: any) => void) => {
            const tree = await mount({ visible: false, editingItem: item });
            await act(async () => { change(tree); });
            await submit(tree, 'marketplace-edit-submit');
            await act(async () => tree.unmount());
            return updateAdminMock.mock.lastCall?.[1].mcp;
        };
        await save(() => {});
        expect(updateAdminMock).not.toHaveBeenCalled();
        expect(await save((tree) => { find(tree, 'marketplace-edit-relay-relay').props.onValueChange(true); })).toMatchObject({ serverRelay: true, quickAskAllowed: true, quickAskWaitLabel: 'BI Engine' });
        const off = await save((tree) => { find(tree, 'marketplace-edit-quick-ask-allow').props.onValueChange(false); });
        expect(['quickAskAllowed' in off, 'quickAskWaitLabel' in off]).toEqual([false, false]);
    });

    it('keeps both away from co-admins, local commands and personal items', async () => {
        account.isAdmin = false;
        let tree = await mount({});
        await pressLabel(tree, '发布到全员市场');
        expect(find(tree, 'marketplace-custom-relay')).toBeUndefined();
        await act(async () => tree.unmount());
        tree = await mount({ visible: false, editingItem: teamItem({ serverRelay: true }) });
        expect(find(tree, 'marketplace-edit-relay')).toBeUndefined();
        expect(find(tree, 'marketplace-edit-quick-ask')).toBeUndefined();
        await act(async () => tree.unmount());
        account.isAdmin = true;
        tree = await mount({});
        await pressLabel(tree, '发布到全员市场');
        await pressLabel(tree, 'Local Stdio');
        expect(find(tree, 'marketplace-custom-relay')).toBeUndefined();
        expect(find(tree, 'marketplace-custom-quick-ask')).toBeUndefined();
        await act(async () => tree.unmount());
    });

    it('edits what is stored, and carries it over when something else changes', async () => {
        updateAdminMock.mockReset().mockResolvedValue({});
        const item = teamItem({ serverRelay: true, tlsPinSha256: PIN });
        let tree = await mount({ visible: false, editingItem: item });
        expect(find(tree, 'marketplace-edit-relay-relay').props.value).toBe(true);
        expect(find(tree, 'marketplace-edit-relay-tls-pin').props.value).toBe(PIN);
        await act(async () => { find(tree, 'marketplace-edit-relay-relay').props.onValueChange(false); });
        await submit(tree, 'marketplace-edit-submit');
        expect(updateAdminMock.mock.calls[0][1].mcp).not.toHaveProperty('serverRelay');
        expect(updateAdminMock.mock.calls[0][1].mcp.tlsPinSha256).toBe(PIN.toLowerCase());
        await act(async () => tree.unmount());
        tree = await mount({ visible: false, editingItem: item });
        await submit(tree, 'marketplace-edit-submit');
        expect(updateAdminMock).toHaveBeenCalledTimes(1);
        await act(async () => tree.unmount());
    });

    it('says that a required item cannot be turned off', async () => {
        const tree = await mount({});
        await pressLabel(tree, '发布到全员市场');
        expect(find(tree, 'marketplace-custom-policy-hint')).toBeUndefined();
        await pressLabel(tree, '全员必用');
        expect(textOf(find(tree, 'marketplace-custom-policy-hint'))).toContain('全员必用 · 不可关闭');
        await act(async () => tree.unmount());
    });
});

describe('editing and version history', () => {
    const skill = (patch: object = {}) => ({
        ...makeDingTalkDocsItem(), id: 'review', kind: 'skill', scope: 'personal', name: '代码审查', nameEn: '代码审查', description: '旧简介', descriptionEn: '旧简介', mcp: undefined, fields: [], missingRequiredFields: [],
        skill: { slug: 'review', content: '# 旧' }, personal: { communityShare: null }, version: 3, latestChangeNote: '补充清单', canEdit: true, editableItemId: 'review', editableScope: 'personal', ...patch,
    }) as unknown as MarketplaceItemView;
    const remote = (patch: object = {}) => skill({ id: 'tickets', kind: 'mcp', skill: undefined, editableItemId: 'tickets', mcp: { serverName: 'tickets', transport: 'http', url: 'https://example.com/mcp', headers: { Authorization: '' }, fields: [] }, ...patch });
    const mounted: any[] = [];
    const mount = async (element: any) => { let tree: any; await act(async () => { tree = create(element); }); mounted.push(tree); return tree; };
    const get = (tree: any, id: string) => tree.root.findAll((node: any) => node.props.testID === id && typeof node.type === 'string')[0];
    const press = (tree: any, id: string) => act(async () => { await get(tree, id).props.onPress(); });
    const type = (tree: any, id: string, value: string) => act(async () => { get(tree, id).props.onChangeText(value); });
    const words = (node: any): string => (node.children ?? []).map((child: any) => (typeof child === 'string' ? child : words(child))).join('');
    const editor = (item: MarketplaceItemView, over: object = {}) => mount(React.createElement(CustomExtensionOverlay, {
        visible: false, isAdmin: false, editingItem: item, audienceOptions: { status: 'idle', data: null }, onLoadAudienceOptions: vi.fn(), onClose: vi.fn(), onCreated: vi.fn(), ...over,
    }));

    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        for (const mock of [updatePersonalMock, updateAdminMock, versionsMock, rollbackMock]) mock.mockReset().mockResolvedValue({});
    });
    afterEach(async () => { await act(async () => { mounted.splice(0).forEach((tree) => tree.unmount()); }); });

    it('starts from the stored content and publishes only what changed', async () => {
        const [onClose, onCreated] = [vi.fn(), vi.fn()];
        const tree = await editor(skill(), { onClose, onCreated });
        expect(get(tree, 'marketplace-edit-content').props.value).toBe('# 旧');
        expect(words(get(tree, 'marketplace-edit-identifier'))).toContain('review');
        expect(get(tree, 'marketplace-custom-quickstart')).toBeUndefined();
        await press(tree, 'marketplace-edit-submit');
        expect(updatePersonalMock).not.toHaveBeenCalled();
        expect(words(get(tree, 'marketplace-edit-error'))).toContain('没有改动');
        await type(tree, 'marketplace-edit-content', '# 新');
        await type(tree, 'marketplace-edit-note', ' 重写 ');
        await press(tree, 'marketplace-edit-submit');
        expect(updatePersonalMock.mock.calls).toEqual([['review', { skill: { slug: 'review', content: '# 新' }, changeNote: '重写' }]]);
        expect([onCreated.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 1]);
    });

    it('keeps an encrypted header unless a new value is typed', async () => {
        const tree = await editor(remote());
        const secret = get(tree, 'marketplace-edit-secret-Authorization');
        expect([secret.props.value, secret.props.placeholder]).toEqual(['', '留空保留已加密凭据']);
        await type(tree, 'marketplace-edit-url', 'https://example.com/v2');
        await press(tree, 'marketplace-edit-submit');
        expect(updatePersonalMock.mock.calls[0][1].mcp).toMatchObject({ serverName: 'tickets', url: 'https://example.com/v2', headers: { Authorization: '' } });
        expect(updatePersonalMock.mock.calls[0][1]).not.toHaveProperty('changeNote');
    });

    it('saves team items through the admin route and keeps the form after a failure', async () => {
        updateAdminMock.mockRejectedValueOnce(new Error('denied'));
        const onClose = vi.fn();
        const tree = await editor(skill({ scope: 'team', editableScope: 'team', personal: undefined }), { isAdmin: true, onClose });
        await type(tree, 'marketplace-edit-name', '新名字');
        await press(tree, 'marketplace-edit-submit');
        expect(updateAdminMock).toHaveBeenCalledWith('review', { name: '新名字', nameEn: '新名字' });
        expect(words(get(tree, 'marketplace-edit-error'))).toBe('denied');
        expect(get(tree, 'marketplace-edit-name').props.value).toBe('新名字');
        expect(onClose).not.toHaveBeenCalled();
    });

    it('mentions the review only to those it concerns', async () => {
        const shared = { personal: { communityShare: { status: 'published' } } };
        expect(get(await editor(skill(shared)), 'marketplace-edit-review-note')).toBeDefined();
        expect(get(await editor(skill(shared), { isAdmin: true }), 'marketplace-edit-review-note')).toBeUndefined();
        expect(get(await editor(skill()), 'marketplace-edit-review-note')).toBeUndefined();
    });

    it('offers editing and history in the details, by permission and server', async () => {
        const [onEdit, onShowVersions] = [vi.fn(), vi.fn()];
        const detail = (item: MarketplaceItemView) => mount(React.createElement(ItemDetailOverlay, { item, isAdmin: false, adminMode: false, busy: false, onClose: vi.fn(), onToggle: vi.fn(), onConfigure: vi.fn(), onPreview: vi.fn(), onRun: vi.fn(), onDelete: vi.fn(), onPolicyChange: vi.fn(), onEdit, onShowVersions } as any));
        const own = await detail(skill());
        expect(words(get(own, 'marketplace-detail-version'))).toContain('v3补充清单');
        await press(own, 'marketplace-detail-edit');
        await press(own, 'marketplace-detail-versions');
        expect([onEdit.mock.calls.length, onShowVersions.mock.calls.length]).toEqual([1, 1]);
        const reader = await detail(skill({ scope: 'team', canEdit: undefined, editableItemId: undefined, editableScope: undefined }));
        expect([get(reader, 'marketplace-detail-edit'), Boolean(get(reader, 'marketplace-detail-versions'))]).toEqual([undefined, true]);
        expect(get(await detail(skill({ version: undefined, canEdit: undefined })), 'marketplace-detail-version')).toBeUndefined();
    });

    const snapshot = (content: string) => ({ name: '代码审查', description: '旧简介', category: 'custom', skill: { slug: 'review', content } });
    const history = (over: object = {}) => ({
        itemId: 'review', scope: 'personal', kind: 'skill', currentVersion: 3, canEdit: true, editableItemId: 'review', editableScope: 'personal',
        versions: [
            { version: 3, createdAt: 3, actorId: 'a', actorName: '林一', changeNote: '回滚至 v1', rolledBackFromVersion: 1, snapshot: snapshot('# 一') },
            { version: 2, createdAt: 2, actorId: 'a', actorName: '林一', changeNote: '补充清单', snapshot: snapshot('# 一\n二') },
            { version: 1, createdAt: 1, actorId: 'a', snapshot: snapshot('# 一') },
        ], ...over,
    });
    const versions = (item: MarketplaceItemView, over: object = {}) => mount(React.createElement(MarketplaceVersionHistoryModal, { item, isManager: false, onClose: vi.fn(), onRestored: vi.fn(), ...over }));

    it('lists the versions, their notes and what restoring would change', async () => {
        versionsMock.mockResolvedValue(history());
        const tree = await versions(skill());
        expect(versionsMock).toHaveBeenCalledWith('review', 'personal');
        expect(words(get(tree, 'marketplace-version-3'))).toContain('当前版本回滚自 v1');
        // The server's own note only repeats the badge.
        expect(words(get(tree, 'marketplace-version-3'))).not.toContain('回滚至');
        expect(words(get(tree, 'marketplace-version-2'))).toContain('补充清单');
        expect(words(get(tree, 'marketplace-version-changes-2'))).toBe('恢复后会改变：正文 +1 −0 行');
        expect(words(get(tree, 'marketplace-version-changes-1'))).toBe('内容与当前版本相同');
        expect([3, 2, 1].map((version) => Boolean(get(tree, `marketplace-version-restore-${version}`)))).toEqual([false, true, false]);
        expect(get(tree, 'marketplace-version-content-2')).toBeUndefined();
        await press(tree, 'marketplace-version-toggle-2');
        expect(words(get(tree, 'marketplace-version-content-2'))).toContain('# 一\n二');
    });

    it('restores after a confirmation and reads everything again', async () => {
        versionsMock.mockResolvedValueOnce(history()).mockResolvedValue(history({ currentVersion: 4 }));
        let finish: any;
        rollbackMock.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
        const onRestored = vi.fn().mockRejectedValue(new Error('offline'));
        const tree = await versions(skill(), { onRestored });
        await press(tree, 'marketplace-version-restore-2');
        expect(rollbackMock).not.toHaveBeenCalled();
        expect(words(get(tree, 'marketplace-version-confirm-2'))).toContain('v4');
        await type(tree, 'marketplace-version-note', '更清楚');
        await act(async () => { void get(tree, 'marketplace-version-confirm-restore').props.onPress(); });
        await act(async () => { void get(tree, 'marketplace-version-confirm-restore').props.onPress(); });
        expect(get(tree, 'marketplace-version-confirm-restore').props.disabled).toBe(true);
        await act(async () => { finish({ currentVersion: 4, rolledBackFromVersion: 2 }); });
        expect(rollbackMock.mock.calls).toEqual([['review', 'personal', 2, '更清楚']]);
        expect([onRestored.mock.calls.length, versionsMock.mock.calls.length]).toEqual([1, 2]);
        expect(words(get(tree, 'marketplace-versions-restored'))).toContain('当前为 v4');
        expect(get(tree, 'marketplace-version-confirm-2')).toBeUndefined();
    });

    it('restores an author’s shared copy through the item behind it, and says why a restore failed', async () => {
        versionsMock.mockResolvedValue(history({ scope: 'community' }));
        rollbackMock.mockRejectedValue(new Error('secret found'));
        const tree = await versions(skill({ id: 'community-1', scope: 'community' }));
        expect(versionsMock).toHaveBeenCalledWith('community-1', 'community');
        await press(tree, 'marketplace-version-restore-2');
        expect(words(get(tree, 'marketplace-version-confirm-2'))).toContain('重新审核');
        await press(tree, 'marketplace-version-confirm-restore');
        expect(rollbackMock).toHaveBeenCalledWith('review', 'personal', 2, '');
        expect(words(get(tree, 'marketplace-version-error'))).toBe('secret found');
    });

    it('is read-only for readers, and calm without a history', async () => {
        versionsMock.mockResolvedValue(history({ canEdit: false, editableItemId: undefined, editableScope: undefined }));
        const reader = await versions(skill({ canEdit: undefined }), { onEdit: vi.fn() });
        expect(['marketplace-version-restore-2', 'marketplace-versions-edit'].map((id) => get(reader, id))).toEqual([undefined, undefined]);
        expect(get(reader, 'marketplace-version-toggle-2')).toBeDefined();
        expect(words(get(reader, 'marketplace-version-changes-2'))).toBe('与当前版本不同：正文 +1 −0 行');
        versionsMock.mockRejectedValue(Object.assign(new Error('x'), { status: 404 }));
        expect(get(await versions(skill()), 'marketplace-versions-missing')).toBeDefined();
        versionsMock.mockRejectedValue(new Error('offline'));
        const failed = await versions(skill());
        versionsMock.mockResolvedValue(history());
        await press(failed, 'marketplace-versions-retry');
        expect(get(failed, 'marketplace-versions-list')).toBeDefined();
    });
});

describe('pinned context injection modes', () => {
    const long = 'Step.\n'.repeat(900);
    const context = (patch: object = {}, spec: object = {}) => ({
        ...makeDingTalkDocsItem(), id: 'ctx-release', kind: 'context', scope: 'personal', name: '发布规范', nameEn: '发布规范', description: '发布前阅读', descriptionEn: '发布前阅读',
        mcp: undefined, fields: [], missingRequiredFields: [], canEdit: true, editableItemId: 'ctx-release', editableScope: 'personal', version: 1,
        context: { slug: 'release', content: long, ...spec }, ...patch,
    }) as unknown as MarketplaceItemView;
    const mounted: any[] = [];
    const mount = async (element: any) => { let tree: any; await act(async () => { tree = create(element); }); mounted.push(tree); return tree; };
    const get = (tree: any, id: string) => tree.root.findAll((node: any) => node.props.testID === id && typeof node.type === 'string')[0];
    const press = (tree: any, id: string) => act(async () => { await get(tree, id).props.onPress(); });
    const words = (node: any): string => (node.children ?? []).map((child: any) => (typeof child === 'string' ? child : words(child))).join('');
    const editor = (item: MarketplaceItemView, over: object = {}) => mount(React.createElement(CustomExtensionOverlay, {
        visible: false, isAdmin: false, editingItem: item, audienceOptions: { status: 'idle', data: null }, onLoadAudienceOptions: vi.fn(), onClose: vi.fn(), onCreated: vi.fn(), ...over,
    }));
    const detail = (item: MarketplaceItemView, onOffload = vi.fn(), onClose = vi.fn()) => mount(React.createElement(ItemDetailOverlay, { item, isAdmin: false, adminMode: false, busy: false, onClose, onToggle: vi.fn(), onConfigure: vi.fn(), onPreview: vi.fn(), onRun: vi.fn(), onDelete: vi.fn(), onPolicyChange: vi.fn(), onOffload } as any));

    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        updatePersonalMock.mockReset().mockResolvedValue({});
    });
    afterEach(async () => { await act(async () => { mounted.splice(0).forEach((tree) => tree.unmount()); }); });

    it('suggests the index for a long text and switches in one press', async () => {
        const tree = await editor(context());
        expect(get(tree, 'marketplace-edit-injection-trigger')).toBeUndefined();
        await press(tree, 'marketplace-edit-injection-suggest-action');
        expect(get(tree, 'marketplace-edit-injection-trigger').props.value).toBe('发布前阅读');
        expect(get(tree, 'marketplace-edit-injection-suggest')).toBeUndefined();
        expect(words(get(tree, 'marketplace-edit-injection-tokens'))).toMatch(/省约 \d+%/);
        await press(tree, 'marketplace-edit-submit');
        expect(updatePersonalMock.mock.calls[0][1].context).toMatchObject({ slug: 'release', injectionMode: 'skill_index', triggerHint: '发布前阅读' });
    });

    it('does not nag about a short text', async () => {
        const tree = await editor(context({}, { content: '短规则' }));
        expect(get(tree, 'marketplace-edit-injection')).toBeDefined();
        expect(get(tree, 'marketplace-edit-injection-suggest')).toBeUndefined();
    });

    it('opens already switched, ready to save with a note', async () => {
        const tree = await editor(context(), { editOffload: true });
        expect(get(tree, 'marketplace-edit-injection-trigger').props.value).toBe('发布前阅读');
        expect(get(tree, 'marketplace-edit-note').props.value).toBe('改为索引外置');
        await press(tree, 'marketplace-edit-submit');
        expect(updatePersonalMock.mock.calls[0][1]).toMatchObject({ changeNote: '改为索引外置', context: { injectionMode: 'skill_index' } });
    });

    it('refuses the reserved marker in the trigger and the core rule too', async () => {
        const tree = await editor(context({}, { injectionMode: 'skill_index' }));
        await act(async () => get(tree, 'marketplace-edit-injection-core').props.onChangeText('<!-- YULOR-SHARED-X'));
        await press(tree, 'marketplace-edit-submit');
        expect(words(get(tree, 'marketplace-edit-error'))).toContain('系统保留标记');
        expect(updatePersonalMock).not.toHaveBeenCalled();
    });

    it('shows the cost, the Skill and the trigger of an offloaded context', async () => {
        const tree = await detail(context({ estimatedTokens: 60, fullEstimatedTokens: 6000, offloadSkillSlug: 'ctx-release' }, { injectionMode: 'skill_index', triggerHint: '发布时', coreRule: '先备份' }));
        expect(words(get(tree, 'marketplace-context-offload-tokens'))).toBe('每轮 ~60 tokens · 全文 ~6,000 · 省约 99%');
        expect(words(get(tree, 'marketplace-context-offload-skill'))).toContain('ctx-release');
        expect(words(get(tree, 'marketplace-context-offload-trigger'))).toContain('发布时');
        expect(words(get(tree, 'marketplace-context-offload-core'))).toContain('先备份');
        expect(get(tree, 'marketplace-detail-offload')).toBeUndefined();
    });

    it('offers the move from the details only to someone who can edit', async () => {
        const [onOffload, onClose] = [vi.fn(), vi.fn()];
        const own = await detail(context(), onOffload, onClose);
        await press(own, 'marketplace-detail-offload-action');
        expect([onClose.mock.calls.length, onOffload.mock.calls.length]).toEqual([1, 1]);
        expect(get(await detail(context({ canEdit: undefined })), 'marketplace-detail-offload')).toBeUndefined();
    });
});

describe('details with a discussion beside them', () => {
    const item = { ...makeDingTalkDocsItem(), scope: 'team', commentable: true, commentCount: 4, latestCommentAt: 1 } as MarketplaceItemView;
    const open = async (props: object) => {
        let tree: any;
        await act(async () => { tree = create(React.createElement(ItemDetailOverlay, { item, isAdmin: false, adminMode: false, busy: false, onClose: vi.fn(), onToggle: vi.fn(), onConfigure: vi.fn(), onPreview: vi.fn(), onRun: vi.fn(), onDelete: vi.fn(), onPolicyChange: vi.fn(), commentsEnabled: true, ...props } as any)); });
        return tree;
    };
    const host = (tree: any, id: string) => tree.root.findAll((node: any) => typeof node.type === 'string' && node.props.testID === id);
    const shown = (tree: any, id: string) => host(tree, id).length === 1 && host(tree, id)[0].props.style.display !== 'none';

    it('splits a wide window, and switches between the two on a phone without losing either', async () => {
        const wide = await open({});
        expect([shown(wide, 'marketplace-detail-info'), shown(wide, 'marketplace-detail-discussion')]).toEqual([true, true]);
        expect(host(wide, 'marketplace-detail-overlay')[0].props.style).toMatchObject({ width: 860, height: 680 });
        expect(host(wide, 'marketplace-detail-sections')).toHaveLength(0);
        await act(async () => wide.unmount());

        viewport.width = 390;
        const phone = await open({ initialSection: 'comments' });
        expect([shown(phone, 'marketplace-detail-info'), shown(phone, 'marketplace-detail-discussion')]).toEqual([false, true]);
        const tab = phone.root.findAll((node: any) => node.props.testIDPrefix === 'marketplace-detail-section')[0];
        await act(async () => tab.props.onChange('details'));
        expect([shown(phone, 'marketplace-detail-info'), shown(phone, 'marketplace-detail-discussion')]).toEqual([true, false]);
        await act(async () => phone.unmount());
        viewport.width = 1280;
    });

    it('keeps the plain dialog when comments are off', async () => {
        const tree = await open({ commentsEnabled: false });
        expect(host(tree, 'marketplace-detail-discussion')).toHaveLength(0);
        expect(host(tree, 'marketplace-detail-overlay')[0].props.style).toMatchObject({ width: 540, maxHeight: 680 });
        await act(async () => tree.unmount());
    });
});
