import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import renderer, { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    storeItems: [] as any[],
    updateSub: vi.fn(),
    refreshStore: vi.fn(),
    openMarketplace: vi.fn(),
}));

vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
    View: 'View',
    StyleSheet: { hairlineWidth: 1 },
}));

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));

vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                surface: '#FFFFFF',
                surfaceHigh: '#F5F5F5',
                text: '#111111',
                textSecondary: '#666666',
                textDestructive: '#DC2626',
                divider: '#E5E5E5',
            },
        },
    }),
    StyleSheet: {
        create: (factory: any) => factory({ colors: {} }),
        hairlineWidth: 1,
    },
}));

vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: ({ children, style, ...rest }: any) => React.createElement(
        'Pressable',
        { ...rest, style: typeof style === 'function' ? style({ pressed: false }) : style },
        children,
    ),
}));

vi.mock('@/components/StyledText', () => ({
    Text: 'Text',
}));

vi.mock('@/components/ui/BusySlot', () => ({
    BusySlot: 'BusySlot',
}));

vi.mock('@/components/ui/tokens', () => ({
    uiTones: () => ({
        success: { bg: '#eef', border: '#99f', fg: '#0a0' },
        neutral: { bg: '#f3f3f3', border: '#ddd', fg: '#555' },
    }),
}));

vi.mock('@/constants/Typography', () => ({
    Typography: { default: () => ({}) },
}));

vi.mock('@/components/lmc/lmcColors', () => ({
    lmcColors: () => ({
        brand: '#0060F0',
        onBrand: '#FFFFFF',
        brandSoft: '#EEF4FF',
        brandInk: '#0060F0',
        border: '#E5E5E5',
        subtle: '#F5F5F5',
    }),
}));

vi.mock('@/components/lmc/MarketplaceDialog', () => ({
    openMarketplace: (...args: any[]) => mocks.openMarketplace(...args),
}));

vi.mock('@/sync/apiMarketplace', () => ({
    useMarketplaceStore: () => ({ loaded: true, loading: false, error: null, data: { items: mocks.storeItems } }),
    updateMarketplaceSubscription: (...args: any[]) => mocks.updateSub(...args),
    refreshMarketplaceStore: (...args: any[]) => mocks.refreshStore(...args),
}));

vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'zh-Hans',
    isChineseLanguage: () => true,
}));

import { MarketplaceRecommendCard, resolveRecommendedMarketplaceItems } from './MarketplaceRecommendCard';

const mkItem = (overrides: Record<string, any>) => ({
    id: 'item-1',
    kind: 'skill',
    scope: 'community',
    community: { status: 'published', isAuthor: false },
    name: '数仓助手',
    nameEn: 'Warehouse Helper',
    description: '离线数仓查询技能',
    descriptionEn: 'Offline warehouse helper',
    category: 'engineering',
    icon: 'sparkles',
    policy: 'optional',
    audienceMatched: true,
    coreLocked: false,
    enabled: false,
    locked: false,
    lockReason: null,
    managedByAdmin: false,
    configured: true,
    missingRequiredFields: [],
    fields: [],
    skill: { slug: 'warehouse-helper', content: '' },
    updatedAt: null,
    ...overrides,
});

describe('MarketplaceRecommendCard', () => {
    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.clearAllMocks();
        mocks.storeItems = [
            mkItem({ id: 'skill-ready', name: '数仓技能', skill: { slug: 'dw-skill', content: '' } }),
            mkItem({ id: 'mcp-secret', kind: 'mcp', name: '个人密钥 MCP', missingRequiredFields: ['api_token'], skill: undefined, mcp: { serverName: 'secret-mcp', transport: 'http', fields: [] } }),
            mkItem({ id: 'mcp-grant', kind: 'mcp', name: '桌面控制', requiresAdminGrant: true, locked: true, lockReason: 'admin_grant_required', skill: undefined }),
            mkItem({ id: 'skill-admin-locked', name: '受限技能', enabled: false, locked: true, lockReason: 'admin_managed', skill: { slug: 'locked-skill', content: '' } }),
            mkItem({ id: 'skill-own-community', name: '我的共享技能', scope: 'community', enabled: false, community: { status: 'published', isAuthor: true }, skill: { slug: 'own-shared', content: '' } }),
            mkItem({ id: 'skill-disabled', policy: 'disabled' }),
            mkItem({ id: 'skill-out-of-audience', audienceMatched: false }),
        ];
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('resolves by id or slug and drops disabled, out-of-audience, and unknown items', () => {
        const resolved = resolveRecommendedMarketplaceItems([
            { id: 'dw-skill', reason: '快速取数' },
            { id: 'skill-disabled' },
            { id: 'skill-out-of-audience' },
            { id: 'does-not-exist' },
        ], mocks.storeItems as any);
        expect(resolved.map((r) => r.item.id)).toEqual(['skill-ready']);
    });

    it('opens detail dialog on info press, enables ready items inline, and routes missing-credential items to Marketplace', async () => {
        mocks.updateSub.mockResolvedValueOnce({ item: { ...mocks.storeItems[0], enabled: true } });
        mocks.refreshStore.mockResolvedValueOnce(undefined);

        let tree: any;
        await act(async () => {
            tree = renderer.create(React.createElement(MarketplaceRecommendCard, {
                items: [
                    { id: 'dw-skill', reason: '适合离线数仓统计' },
                    { id: 'mcp-secret', reason: '需要填写个人 Token' },
                    { id: 'mcp-grant', reason: '需管理员放行' },
                ],
            }));
        });

        // Clicking info opens full capability detail in MarketplaceDialog
        const detailBtn = tree.root.find((n: any) => typeof n.type === 'string' && n.props?.testID === 'marketplace-recommend-detail-skill-ready');
        await act(async () => { detailBtn.props.onPress(); await Promise.resolve(); });
        expect(mocks.openMarketplace).toHaveBeenCalledWith({ initialTab: 'skill', initialItemId: 'skill-ready' });

        // Clicking Enable calls updateMarketplaceSubscription and switches badge to enabled
        const enableBtn = tree.root.find((n: any) => typeof n.type === 'string' && n.props?.testID === 'marketplace-recommend-enable-skill-ready');
        await act(async () => { await enableBtn.props.onPress(); });
        expect(mocks.updateSub).toHaveBeenCalledWith('skill-ready', { enabled: true });
        expect(mocks.refreshStore).toHaveBeenCalledWith(true);
        expect(tree.root.findAll((n: any) => typeof n.type === 'string' && n.props?.testID === 'marketplace-recommend-enabled-skill-ready')).toHaveLength(1);

        // Missing-credential item shows Configure and opens Marketplace directly on that item
        const cfgBtn = tree.root.find((n: any) => typeof n.type === 'string' && n.props?.testID === 'marketplace-recommend-config-mcp-secret');
        await act(async () => { cfgBtn.props.onPress(); await Promise.resolve(); });
        expect(mocks.openMarketplace).toHaveBeenCalledWith({ initialTab: 'mcp', initialItemId: 'mcp-secret' });

        // Admin-grant item renders grant pill (never direct Enable)
        expect(tree.root.findAll((n: any) => typeof n.type === 'string' && n.props?.testID === 'marketplace-recommend-grant-mcp-grant')).toHaveLength(1);
        act(() => { tree.unmount(); });
    });

    it('blocks admin_managed locked items and non-subscribable community items from self-enabling', async () => {
        let tree: any;
        await act(async () => {
            tree = renderer.create(React.createElement(MarketplaceRecommendCard, {
                items: [
                    { id: 'skill-admin-locked', reason: '管理员锁定关闭' },
                    { id: 'skill-own-community', reason: '作者本人不可订阅' },
                ],
            }));
        });
        expect(tree.root.findAll((n: any) => typeof n.type === 'string' && n.props?.testID === 'marketplace-recommend-enable-skill-admin-locked')).toHaveLength(0);
        expect(tree.root.findAll((n: any) => typeof n.type === 'string' && n.props?.testID === 'marketplace-recommend-grant-skill-admin-locked')).toHaveLength(1);
        expect(tree.root.findAll((n: any) => typeof n.type === 'string' && n.props?.testID === 'marketplace-recommend-enable-skill-own-community')).toHaveLength(0);
        expect(tree.root.findAll((n: any) => typeof n.type === 'string' && n.props?.testID === 'marketplace-recommend-grant-skill-own-community')).toHaveLength(1);
        act(() => { tree.unmount(); });
    });

    it('surfaces enable failures, prevents double-tap while busy, and falls back to plain card on imageExport', async () => {
        let resolveCall!: (v: any) => void;
        mocks.updateSub.mockReturnValueOnce(new Promise((resolve) => { resolveCall = resolve; }));

        let tree: any;
        await act(async () => {
            tree = renderer.create(React.createElement(MarketplaceRecommendCard, {
                items: [{ id: 'skill-ready', reason: '数仓查数' }],
            }));
        });
        const enableBtn = tree.root.find((n: any) => typeof n.type === 'string' && n.props?.testID === 'marketplace-recommend-enable-skill-ready');
        await act(async () => {
            void enableBtn.props.onPress();
            void enableBtn.props.onPress();
        });
        expect(mocks.updateSub).toHaveBeenCalledTimes(1);

        // Server returns item still disabled -> must NOT show false Enabled badge, shows error instead.
        await act(async () => { resolveCall({ item: { ...mocks.storeItems[0], enabled: false } }); });
        expect(tree.root.findAll((n: any) => typeof n.type === 'string' && n.props?.testID === 'marketplace-recommend-enabled-skill-ready')).toHaveLength(0);
        expect(tree.root.findAll((n: any) => typeof n.type === 'string' && n.props?.testID === 'marketplace-recommend-error-skill-ready')).toHaveLength(1);

        // Rejected subscription shows server error text.
        mocks.updateSub.mockRejectedValueOnce(new Error('forbidden'));
        await act(async () => { await tree.root.find((n: any) => typeof n.type === 'string' && n.props?.testID === 'marketplace-recommend-enable-skill-ready').props.onPress(); });
        expect(tree.root.find((n: any) => typeof n.type === 'string' && n.props?.testID === 'marketplace-recommend-error-skill-ready').children.join('')).toBe('forbidden');
        act(() => { tree.unmount(); });

        // imageExport renders compact static summary card without buttons.
        await act(async () => {
            tree = renderer.create(React.createElement(MarketplaceRecommendCard, {
                items: [{ id: 'skill-ready', reason: '数仓查数' }],
                imageExport: true,
            }));
        });
        expect(tree.root.findAll((n: any) => typeof n.type === 'string' && n.props?.testID === 'marketplace-recommend-export')).toHaveLength(1);
        expect(tree.root.findAll((n: any) => typeof n.type === 'string' && n.props?.testID === 'marketplace-recommend-enable-skill-ready')).toHaveLength(0);
        act(() => { tree.unmount(); });
    });
});
