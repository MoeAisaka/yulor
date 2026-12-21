import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { updateSubscriptionMock, createAdminItemMock } = vi.hoisted(() => ({
    createAdminItemMock: vi.fn().mockResolvedValue({}),
    updateSubscriptionMock: vi.fn().mockResolvedValue({ ok: true }),
}));

vi.mock('react-native', () => ({
    ActivityIndicator: (props: Record<string, unknown>) => React.createElement('ActivityIndicator', props),
    Modal: (props: Record<string, unknown>) => React.createElement('Modal', props, props.children as React.ReactNode),
    Platform: { OS: 'web', select: (map: Record<string, unknown>) => map.web ?? map.default },
    ScrollView: (props: Record<string, unknown>) => React.createElement('ScrollView', props, props.children as React.ReactNode),
    TextInput: (props: Record<string, unknown>) => React.createElement('TextInput', props),
    View: (props: Record<string, unknown>) => React.createElement('View', props, props.children as React.ReactNode),
    useWindowDimensions: () => ({ width: 1280, height: 800 }),
}));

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

vi.mock('@/modal', () => ({ Modal: { alert: vi.fn(), confirm: vi.fn(), prompt: vi.fn() } }));
vi.mock('@/sync/apiMarketplace', () => ({
    createAdminMarketplaceItem: createAdminItemMock,
    fetchAdminMarketplaceAudienceOptions: vi.fn(),
    createPersonalMarketplaceItem: vi.fn(),
    estimateContextTokens: () => 0,
    renderMarketplaceWorkflow: vi.fn(),
    updateMarketplaceSubscription: updateSubscriptionMock,
}));

import { CustomExtensionOverlay, ItemConfigOverlay } from './MarketplaceOverlay';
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
