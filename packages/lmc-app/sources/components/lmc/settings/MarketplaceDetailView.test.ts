import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { copyMock, shareMock, refreshMock, confirmMock, accountMock } = vi.hoisted(() => ({ accountMock: { isAdmin: false }, copyMock: vi.fn(async () => true), shareMock: vi.fn(async () => ({})), refreshMock: vi.fn(async () => undefined), confirmMock: vi.fn(async () => true) }));

vi.mock('react-native', () => ({ ActivityIndicator: 'ActivityIndicator', Platform: { OS: 'ios', select: (m: any) => m.ios ?? m.default }, ScrollView: 'ScrollView', TextInput: 'TextInput', View: 'View', useWindowDimensions: () => ({ width: 1280, height: 800 }) }));
vi.mock('react-native-svg', () => ({ default: 'Svg', Circle: 'Circle', Path: 'Path', Rect: 'Rect' }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: { surface: 'rgb(255,255,255)', surfaceHigh: 'white', text: 'black', textSecondary: 'gray', textDestructive: 'red', divider: 'silver' } } }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('expo-clipboard', () => ({ setStringAsync: copyMock }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/markdown/MarkdownView', () => ({ MarkdownView: 'MarkdownView' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/components/Switch', () => ({ Switch: 'Switch' }));
vi.mock('@/modal', () => ({ Modal: { confirm: confirmMock, alert: vi.fn() } }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'zh-Hans', isChineseLanguage: () => true, t: (key: string) => key }));
vi.mock('@/sync/apiMarketplace', () => ({
    estimateContextTokens: (text?: string) => Math.ceil((text ?? '').length / 2),
    refreshMarketplaceStore: refreshMock,
    sharePersonalMarketplaceItem: shareMock,
    patchMarketplaceStoreItem: vi.fn(),
    reviewCommunityMarketplaceItem: vi.fn(),
    toggleCommunityMarketplaceLike: vi.fn(),
}));
vi.mock('../honors/MemberIdentityChip', () => ({ MemberIdentityChip: 'MemberIdentityChip' }));
vi.mock('../SmoothCollapsible', () => ({ SmoothChevron: () => null, SmoothCollapsible: ({ expanded, children }: any) => (expanded ? children : null) }));
vi.mock('../YulorIcon', () => ({ YulorIcon: 'YulorIcon' }));
vi.mock('./MarketplaceSquircleIcon', () => ({ MarketplaceSquircleIcon: 'MarketplaceSquircleIcon' }));
vi.mock('./MarketplaceCommentsPanel', () => ({ MarketplaceCommentsPanel: 'MarketplaceCommentsPanel' }));
vi.mock('./MarketplacePromoteModal', () => ({ MarketplacePromoteModal: 'MarketplacePromoteModal' }));
vi.mock('./McpOAuth', () => ({ McpOAuthSection: 'McpOAuthSection' }));
vi.mock('./McpRelayPolicySection', () => ({ McpRelayPolicySection: 'McpRelayPolicySection' }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => accountMock }));
vi.mock('./MarketplaceEditOverlay', () => ({ DialogButton: 'DialogButton', VersionPill: 'VersionPill' }));

import { MarketplaceDetailView, previewMarkdown } from './MarketplaceDetailView';

const base = { id: 'a', kind: 'skill', scope: 'builtin', name: '能力', nameEn: 'Skill', description: '说明', descriptionEn: 'About', category: 'docs', icon: 'cube', policy: 'optional', coreLocked: false, enabled: false, locked: false, lockReason: null, managedByAdmin: false, configured: true, missingRequiredFields: [], fields: [], updatedAt: 1, commentable: true, commentCount: 3, skill: { slug: 'a', content: '# 标题\n\n正文' } };
const shared = { scope: 'community', community: { status: 'published', authorAccountId: 'u', authorName: '甲', authorDepartment: null, isAuthor: false, sharedAt: 1, subscriberCount: 12, invocationCount: 34, likeCount: 5, likedByMe: false, promoted: true, sharedItemId: 's' } };

describe('MarketplaceDetailView', () => {
    const mounted: any[] = [];
    const handlers = { onBack: vi.fn(), onToggle: vi.fn(), onConfigure: vi.fn(), onPreview: vi.fn(), onRun: vi.fn(), onDelete: vi.fn(), onPolicyChange: vi.fn(), onEdit: vi.fn(), onOffload: vi.fn(), onShowVersions: vi.fn(), onAudience: vi.fn() };
    beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.clearAllMocks(); accountMock.isAdmin = false; });
    afterEach(async () => { for (const tree of mounted.splice(0)) await act(async () => tree.unmount()); vi.unstubAllGlobals(); });
    const mount = async (patch: object = {}, props: object = {}) => {
        let tree: any;
        await act(async () => { tree = create(React.createElement(MarketplaceDetailView, { item: { ...base, ...patch } as any, zh: true, compact: false, isAdmin: false, busy: false, commentsEnabled: true, ...handlers, ...props })); });
        mounted.push(tree);
        return tree;
    };
    const all = (tree: any, id: string) => tree.root.findAll((node: any) => typeof node.type === 'string' && node.props.testID === id);
    const one = (tree: any, id: string) => { expect(all(tree, id), id).toHaveLength(1); return all(tree, id)[0]; };
    const press = (tree: any, id: string) => act(async () => one(tree, id).props.onPress());
    const text = (node: any): string => (node.children ?? []).map((child: any) => (typeof child === 'string' ? child : text(child))).join('');

    it('shows relay governance under the connection of a relayed team MCP only: to everyone once it is on, to a full administrator before that', async () => {
        const relayed = (patch: object = {}, mcp: object = {}) => ({ kind: 'mcp', scope: 'team', content: undefined, mcp: { transport: 'http', url: 'https://mcp.example/mcp', fields: [], serverRelay: true, relayPolicy: { enabled: true }, ...mcp }, ...patch });
        const shown = async (patch: object, props: object = {}) => (await mount(patch, props)).root.findAll((node: any) => node.type === 'McpRelayPolicySection');
        const section = await shown(relayed());
        expect(section).toHaveLength(1);
        expect(section[0].props).toMatchObject({ item: expect.objectContaining({ id: 'a' }), zh: true, compact: false });
        expect(await shown(relayed({}, { relayPolicy: { enabled: false } }))).toHaveLength(0);
        expect(await shown(relayed({}, { relayPolicy: undefined }))).toHaveLength(0);
        // A co-administrator governs the marketplace, yet is not a full administrator.
        expect(await shown(relayed({}, { relayPolicy: undefined }), { isAdmin: true })).toHaveLength(0);
        accountMock.isAdmin = true;
        expect(await shown(relayed({}, { relayPolicy: undefined }))).toHaveLength(1);
        expect(await shown(relayed({}, { serverRelay: false }))).toHaveLength(0);
        expect(await shown(relayed({ scope: 'personal' }))).toHaveLength(0);
        expect(await shown(relayed({ kind: 'skill', content: '# x' }))).toHaveLength(0);
    });

    it('goes back, copies, and enables from the hero', async () => {
        const tree = await mount();
        await press(tree, 'marketplace-detail-back');
        expect(handlers.onBack).toHaveBeenCalledTimes(1);
        await press(tree, 'marketplace-detail-copy');
        expect(copyMock).toHaveBeenLastCalledWith('能力 · 技能\n说明');
        await press(tree, 'marketplace-detail-content-copy');
        expect(copyMock).toHaveBeenLastCalledWith('# 标题\n\n正文');
        await press(tree, 'marketplace-detail-toggle-a');
        expect(handlers.onToggle).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }), true);
        for (const id of ['marketplace-detail-governance-toggle', 'marketplace-detail-edit', 'marketplace-detail-share', 'marketplace-detail-delete']) expect(all(tree, id), id).toHaveLength(0);
    });

    it.each([
        ['marketplace-detail-outside-audience', '对你未生效', { locked: true, audienceMatched: false, audience: { mode: 'targeted', deptIds: ['d'], accountIds: [], excludeAccountIds: [] } }],
        ['marketplace-detail-by-grant', '需管理员授权', { locked: true, lockReason: 'admin_grant_required' }],
        ['marketplace-detail-locked', '已锁定开启', { locked: true, enabled: true, lockReason: 'required' }],
        ['marketplace-detail-on-host', '本机已安装', { scope: 'local' }],
        ['marketplace-detail-enabled', '已开启', { enabled: true }],
        ['marketplace-detail-setup', '补全配置', { enabled: true, missingRequiredFields: ['token'] }],
        ['marketplace-detail-run', '运行', { kind: 'workflow', enabled: true, skill: undefined, workflow: { slashCommand: 'go', content: 'x' } }],
    ])('says %s in the hero', async (id, label, patch) => {
        const tree = await mount(patch);
        expect(text(one(tree, id))).toBe(label);
        // Only what the member controls comes with a way to switch it off.
        expect(all(tree, 'marketplace-detail-toggle-a')).toHaveLength('locked' in patch || 'scope' in patch ? 0 : 1);
    });

    it('folds a long text at 280px, opens it, and leaves a short one alone', async () => {
        const tree = await mount();
        expect(all(tree, 'marketplace-detail-preview-toggle')).toHaveLength(0);
        const inner = tree.root.findByType('MarkdownView').parent;
        await act(async () => inner.props.onLayout({ nativeEvent: { layout: { height: 900 } } }));
        expect(one(tree, 'marketplace-detail-preview').props.style.maxHeight).toBe(280);
        await press(tree, 'marketplace-detail-preview-toggle');
        expect(one(tree, 'marketplace-detail-preview').props.style.maxHeight).toBeUndefined();
        await press(tree, 'marketplace-detail-content-inspect');
        expect(handlers.onPreview).toHaveBeenCalledTimes(1);
    });

    it('never runs an interactive block in a preview, and leaves front matter to the full view', () => {
        const out = previewMarkdown('---\nname: x\n---\n正文\n```lmc-ui title="t"\n<script></script>\n```\n');
        expect(out.startsWith('正文\n```html\n')).toBe(true);
        expect(out).not.toMatch(/```\s*lmc-ui/);
        expect(previewMarkdown('段落\n\n---\n\n段落')).toBe('段落\n\n---\n\n段落');
    });

    it('shows workflow inputs, context cost and MCP connection in place of a popup', async () => {
        const flow = await mount({ kind: 'workflow', skill: undefined, workflow: { slashCommand: 'weekly', content: '整理 {{topic}}' } });
        expect(text(one(flow, 'marketplace-detail-workflow-strip'))).toContain('/weekly');
        const context = await mount({ kind: 'context', skill: undefined, context: { slug: 'c', content: '规则' }, estimatedTokens: 120 });
        expect(text(one(context, 'marketplace-detail-context-strip'))).toContain('120 tokens');
        const mcp = await mount({ kind: 'mcp', skill: undefined, mcp: { serverName: 'sheet', transport: 'http', url: 'https://example.com/mcp', fields: [{ key: 'token', label: '令牌', labelEn: 'Token', secret: true }] }, missingRequiredFields: ['token'] }, { probe: React.createElement('Probe') });
        const card = one(mcp, 'marketplace-detail-connection');
        expect(text(card)).toContain('sheet');
        expect(text(card)).toContain('HTTP');
        expect(text(card)).toContain('待填写：令牌');
        expect(mcp.root.findAllByType('Probe')).toHaveLength(1);
        await press(mcp, 'marketplace-detail-configure-a');
        expect(handlers.onConfigure).toHaveBeenCalledTimes(1);
    });

    it('keeps governance folded for administrators, opens it for a review, and hides it from everyone else', async () => {
        const team = await mount({ scope: 'team' }, { isAdmin: true, audienceLabel: '全员' });
        expect(all(team, 'marketplace-detail-governance')).toHaveLength(0);
        await press(team, 'marketplace-detail-governance-toggle');
        await press(team, 'marketplace-detail-policy-required');
        expect(handlers.onPolicyChange).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }), 'required');
        await press(team, 'marketplace-detail-audience');
        await press(team, 'marketplace-detail-delete');
        expect(handlers.onAudience).toHaveBeenCalledTimes(1);
        expect(handlers.onDelete).toHaveBeenCalledTimes(1);
        const pending = { ...shared, community: { ...shared.community, status: 'pending_review', promoted: false } };
        const review = await mount(pending, { isAdmin: true });
        one(review, 'marketplace-detail-governance');
        one(review, 'marketplace-review-approve-a');
        expect(all(review, 'marketplace-detail-audience')).toHaveLength(0);
        const member = await mount(pending);
        expect(all(member, 'marketplace-detail-governance')).toHaveLength(0);
        const core = await mount({ coreLocked: true, locked: true, enabled: true, lockReason: 'core' }, { isAdmin: true });
        await press(core, 'marketplace-detail-governance-toggle');
        one(core, 'marketplace-detail-policy-readonly');
    });

    it('shows who made it and how it is used, and offers the author sharing and deletion', async () => {
        const tree = await mount(shared);
        expect(one(tree, 'marketplace-detail-author').props.name).toBe('甲');
        expect(['subscribers', 'uses', 'likes'].map((key) => text(one(tree, `marketplace-detail-kpi-${key}`)))).toEqual(['12人订阅', '34次使用', '5获赞']);
        one(tree, 'marketplace-detail-like-a');
        const mine = await mount({ scope: 'personal', personal: { communityShare: null } });
        await press(mine, 'marketplace-detail-share');
        expect(shareMock).toHaveBeenCalledWith('a', true);
        await press(mine, 'marketplace-detail-delete');
        expect(handlers.onDelete).toHaveBeenCalledTimes(1);
    });

    it('lands on the discussion ready to write on a computer, without the keyboard on a phone, and drops it when switched off', async () => {
        const props = (tree: any) => tree.root.findByType('MarketplaceCommentsPanel').props;
        expect(props(await mount({}, { initialSection: 'comments' }))).toMatchObject({ embedded: true, autoFocus: true });
        expect(props(await mount({}, { initialSection: 'comments', compact: true })).autoFocus).toBe(false);
        expect(props(await mount()).autoFocus).toBe(false);
        const off = await mount({}, { commentsEnabled: false, initialSection: 'comments' });
        for (const id of ['marketplace-detail-discussion', 'marketplace-detail-comments-jump']) expect(all(off, id), id).toHaveLength(0);
    });
});
