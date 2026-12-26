import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { promoteMock, refreshMock, createMock } = vi.hoisted(() => ({
    promoteMock: vi.fn(),
    refreshMock: vi.fn(),
    createMock: vi.fn(),
}));

vi.mock('../SmoothCollapsible', () => ({ SmoothCollapsible: ({ expanded, children }: any) => (expanded ? children : null), SmoothChevron: () => null }));
vi.mock('../honors/MemberIdentityChip', () => ({ MemberIdentityChip: (props: { name: string }) => props.name }));
vi.mock('react-native', () => ({
    ActivityIndicator: (props: Record<string, unknown>) => React.createElement('ActivityIndicator', props),
    Modal: (props: Record<string, unknown>) => React.createElement('Modal', props, props.children as React.ReactNode),
    Platform: { OS: 'web', select: (map: Record<string, unknown>) => map.web ?? map.default },
    ScrollView: (props: Record<string, unknown>) => React.createElement('ScrollView', props, props.children as React.ReactNode),
    TextInput: (props: Record<string, unknown>) => React.createElement('TextInput', props),
    View: (props: Record<string, unknown>) => React.createElement('View', props, props.children as React.ReactNode),
    useWindowDimensions: () => ({ width: 1280, height: 800 }),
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

vi.mock('@/components/Switch', () => ({ Switch: 'Switch' }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => ({ isAdmin: true }) }));
vi.mock('@/modal', () => ({ Modal: { alert: vi.fn(), confirm: vi.fn(), prompt: vi.fn() } }));
vi.mock('./MarketplaceSquircleIcon', () => ({ MarketplaceSquircleIcon: () => null }));
vi.mock('@/utils/lmc/sessionStatusLine', () => ({ formatRelativeShort: () => '3m' }));
vi.mock('@/sync/apiMarketplace', () => ({
    fetchMarketplaceComments: vi.fn(async (itemId: string) => ({ itemId, comments: [], total: 0, canComment: true })),
    postMarketplaceComment: vi.fn(),
    deleteMarketplaceComment: vi.fn(),
    patchMarketplaceCommentSummary: vi.fn(),
    promoteCommunityMarketplaceItemToTeam: promoteMock,
    refreshMarketplaceStore: refreshMock,
    createPersonalMarketplaceItem: createMock,
    createAdminMarketplaceItem: vi.fn(),
    fetchAdminMarketplaceAudienceOptions: vi.fn(async () => ({ departments: [], members: [] })),
    patchMarketplaceStoreItem: vi.fn(),
    reviewCommunityMarketplaceItem: vi.fn(),
    sharePersonalMarketplaceItem: vi.fn(),
    toggleCommunityMarketplaceLike: vi.fn(),
    updatePersonalMarketplaceItem: vi.fn(),
    updateAdminMarketplaceItem: vi.fn(),
    estimateContextTokens: () => 0,
    MARKETPLACE_CHANGE_NOTE_MAX: 240,
}));

import { CommunityDetailSection, CommunityReviewQueue } from './MarketplaceCommunity';
import { CustomExtensionOverlay } from './MarketplaceOverlay';
import type { MarketplaceItemView } from '@/sync/apiMarketplace';

const shared = (canPromoteToTeam?: boolean) => ({
    id: 'community-db', kind: 'mcp', scope: 'community', name: '数据网关', nameEn: 'Data Gateway', fields: [],
    mcp: { serverName: 'db', transport: 'http', fields: [] }, version: 4,
    community: { sharedItemId: 'community-db', authorName: 'Ann', status: 'pending_review', promoted: false, likeCount: 0, subscriberCount: 3, invocationCount: 0, likedByMe: false, isAuthor: false, ...(canPromoteToTeam ? { canPromoteToTeam } : {}) },
}) as unknown as MarketplaceItemView;

const mounted: any[] = [];
const mount = async (element: any) => { let tree: any; await act(async () => { tree = create(element); }); mounted.push(tree); return tree; };
const all = (tree: any, id: string) => tree.root.findAll((node: any) => typeof node.type === 'string' && node.props.testID === id);
const get = (tree: any, id: string) => all(tree, id)[0];
const press = (tree: any, id: string) => act(async () => { await get(tree, id).props.onPress(); });
const type = (tree: any, id: string, value: string) => act(async () => { get(tree, id).props.onChangeText(value); });
const textOf = (node: any): string => (typeof node === 'string' ? node : node.children.map(textOf).join(''));

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    promoteMock.mockReset().mockResolvedValue({ teamItemId: 'team-mcp-db', migratedSubscribers: 3 });
    refreshMock.mockReset().mockResolvedValue(undefined);
    createMock.mockReset().mockResolvedValue({});
});
afterEach(async () => {
    for (const tree of mounted.splice(0)) await act(async () => tree.unmount());
    vi.unstubAllGlobals();
});

describe('promoting a shared item to the team', () => {
    it('shows no button without the permission the server grants', async () => {
        const queue = await mount(React.createElement(CommunityReviewQueue, { items: [shared()], zh: true }));
        expect(all(queue, 'marketplace-promote-community-db')).toHaveLength(0);
        const detail = await mount(React.createElement(CommunityDetailSection, { item: shared(), zh: true, canReview: true }));
        expect(all(detail, 'marketplace-promote-community-db')).toHaveLength(0);
    });

    it('sends the chosen policy, refreshes and closes', async () => {
        const onPromoted = vi.fn();
        const tree = await mount(React.createElement(CommunityDetailSection, { item: shared(true), zh: true, canReview: true, onPromoted }));
        await press(tree, 'marketplace-promote-community-db');
        expect(textOf(get(tree, 'marketplace-promote-summary'))).toContain('3 人订阅');
        await press(tree, 'marketplace-promote-policy-default_on');
        await press(tree, 'marketplace-promote-submit');
        expect(promoteMock).toHaveBeenCalledWith('community-db', { policy: 'default_on', expectedVersion: 4 });
        expect(refreshMock).toHaveBeenCalledWith(true);
        expect(onPromoted).toHaveBeenCalledTimes(1);
        expect(all(tree, 'marketplace-promote-modal')).toHaveLength(0);
    });

    it('stays open with the reason and the choice when the server refuses', async () => {
        promoteMock.mockRejectedValueOnce(Object.assign(new Error('状态已变化'), { status: 409 }));
        const tree = await mount(React.createElement(CommunityReviewQueue, { items: [shared(true)], zh: true }));
        await press(tree, 'marketplace-promote-community-db');
        await press(tree, 'marketplace-promote-policy-required');
        await press(tree, 'marketplace-promote-submit');
        expect(textOf(get(tree, 'marketplace-promote-error'))).toBe('状态已变化');
        expect(get(tree, 'marketplace-promote-policy-required').props.accessibilityState.checked).toBe(true);
        expect(refreshMock).toHaveBeenCalledWith(true);
    });
});

describe('creating an MCP with subscriber fields', () => {
    const open = () => mount(React.createElement(CustomExtensionOverlay, { visible: true, isAdmin: false, defaultKind: 'mcp', audienceOptions: { status: 'idle', data: null }, onLoadAudienceOptions: vi.fn(), onClose: vi.fn(), onCreated: vi.fn() }));
    const name = (tree: any) => act(async () => tree.root.findAllByType('TextInput').find((node: any) => node.props.placeholder?.startsWith('例如：周报')).props.onChangeText('网关'));

    it('needs no fixed address once subscribers bring their own', async () => {
        const tree = await open();
        await name(tree);
        await press(tree, 'marketplace-custom-fields-add-url');
        await press(tree, 'marketplace-custom-fields-add-bearer');
        expect(get(tree, 'marketplace-custom-fields-add-url').props.disabled).toBe(true);
        expect(get(tree, 'marketplace-custom-url-hint')).toBeDefined();
        await press(tree, 'marketplace-custom-submit');
        const payload = createMock.mock.calls[0][0];
        expect(payload.mcp).not.toHaveProperty('url');
        expect(payload.mcp.fields.map((field: any) => [field.key, field.target])).toEqual([['serverUrl', 'url'], ['apiToken', 'header']]);
    });

    it('derives a custom key from its label until the key is typed, and blocks an incomplete field', async () => {
        const tree = await open();
        await name(tree);
        await press(tree, 'marketplace-custom-fields-add-url');
        await press(tree, 'marketplace-custom-fields-add-custom');
        await type(tree, 'marketplace-custom-fields-field-1-label', 'Team ID');
        expect(get(tree, 'marketplace-custom-fields-field-1-key').props.value).toBe('teamId');
        await press(tree, 'marketplace-custom-submit');
        expect(createMock).not.toHaveBeenCalled();
        await type(tree, 'marketplace-custom-fields-field-1-key', 'tenant');
        await type(tree, 'marketplace-custom-fields-field-1-label', 'Workspace');
        expect(get(tree, 'marketplace-custom-fields-field-1-key').props.value).toBe('tenant');
        await type(tree, 'marketplace-custom-fields-field-1-target-name', 'X-Tenant');
        await press(tree, 'marketplace-custom-fields-field-0-remove');
        expect(get(tree, 'marketplace-custom-fields-field-0-key').props.value).toBe('tenant');
    });
});
