import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
    account: { isAdmin: false, accountId: 'me' as string | null },
    copy: vi.fn(async () => true),
    openUrl: vi.fn(async () => undefined),
    confirm: vi.fn(async () => true),
    resources: vi.fn(),
    update: vi.fn(),
    claim: vi.fn(),
    release: vi.fn(),
    mintPersonal: vi.fn(),
    mintAdmin: vi.fn(),
    channels: vi.fn(),
    download: vi.fn(),
    audit: vi.fn(),
    refreshStore: vi.fn(async () => undefined),
}));

vi.mock('react-native', () => ({ Linking: { openURL: api.openUrl }, Platform: { OS: 'ios' }, TextInput: 'TextInput', View: 'View' }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: { surface: 'surface', text: 'text', textSecondary: 'secondary', divider: 'divider' } } }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('expo-clipboard', () => ({ setStringAsync: api.copy }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/Switch', () => ({ Switch: 'Switch' }));
vi.mock('@/components/ui/tokens', async (original) => ({ ...await original<typeof import('@/components/ui/tokens')>(), uiRadius: { control: 8, card: 12 }, uiSpace: { sm: 8, md: 12, lg: 16 }, uiTones: () => Object.fromEntries(['neutral', 'accent', 'success', 'warning', 'danger'].map((tone) => [tone, { fg: `${tone}-fg`, bg: `${tone}-bg`, border: `${tone}-border` }])) }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/modal', () => ({ Modal: { confirm: api.confirm } }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => api.account }));
vi.mock('@/sync/apiMarketplace', () => ({
    listMcpRelayResources: api.resources, updateAdminMcpRelayPolicy: api.update, claimMcpRelayPersonalResource: api.claim, releaseMcpRelayPersonalResource: api.release,
    mintPersonalFigmaBridgeToken: api.mintPersonal, mintAdminFigmaBridgeToken: api.mintAdmin, listFigmaBridgeChannels: api.channels, downloadFigmaBridgePluginZip: api.download, fetchMcpRelayAuditLog: api.audit, refreshMarketplaceStore: api.refreshStore,
}));
vi.mock('../lmcColors', () => ({ lmcColors: () => ({ brandInk: 'brand', brandSoft: 'brand-soft', tertiary: 'tertiary' }) }));
vi.mock('../SmoothCollapsible', () => ({ SmoothChevron: () => null, SmoothCollapsible: ({ expanded, children }: any) => (expanded ? children : null) }));
vi.mock('./MarketplaceCapabilityCard', () => ({ MarketplaceSectionHead: ({ title, hint, trailing }: any) => React.createElement('View', { testID: 'head', title, hint }, trailing), StoreTag: ({ label, tagID }: any) => React.createElement('Text', { testID: tagID }, label) }));
vi.mock('./MarketplaceEditOverlay', () => ({ DialogButton: 'DialogButton' }));

import { buildRelayPolicy, McpRelayPolicySection, relayDraftOf, relayDraftProblem } from './McpRelayPolicySection';

const card = { padding: 16, gap: 12, borderRadius: 12, borderWidth: 1, borderColor: 'divider', backgroundColor: 'surface' };
const item = (id = 'mcp1', relayPolicy?: object) => ({ id, kind: 'mcp', scope: 'team', mcp: { serverRelay: true, relayPolicy } }) as any;
const rule = (resourceKey: string, patch: object = {}) => ({ resourceKey, label: `Label ${resourceKey}`, mode: 'read_only', ...patch });
const claimOf = (resourceKey: string, ownerAccountId = 'me') => ({ resourceKey, label: `Mine ${resourceKey}`, ownerAccountId, ownerName: ownerAccountId === 'me' ? 'Me' : 'Other', createdAt: 1 });
const answer = (patch: object = {}) => ({ ok: true, itemId: 'mcp1', serverName: 'bridge', policyEnabled: true, preset: 'figma_bridge', allowMemberPersonalResources: true, wsPublicUrl: 'wss://bridge.example/ws', protectedRules: [rule('main', { mode: 'restricted_write', allowedDepartments: ['Design'] })], personalClaims: [claimOf('p-me'), claimOf('p-other', 'you')], ...patch });
const channel = (id: string, patch: object = {}) => ({ id, kind: 'protected', label: id, documentName: '', connected: true, writable: true, primaryCount: 1, replicaCount: 2, totalClients: 3, inFlight: 0, writeQueueDepth: 0, readCount: 40, writeCount: 5, cacheHits: 7, lastActiveAt: null, ...patch });
const token = (patch: object = {}) => ({ ok: true, channel: 'p-new', kind: 'personal', readReplica: false, token: 'yfb1.test-token', wsPublicUrl: 'wss://bridge.example/ws', expiresAt: null, ...patch });

describe('McpRelayPolicySection', () => {
    const mounted: any[] = [];
    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.clearAllMocks();
        Object.assign(api.account, { isAdmin: false, accountId: 'me' });
        api.resources.mockResolvedValue(answer());
        api.channels.mockResolvedValue({ ok: true, bridgeOnline: true, wsPublicUrl: 'wss://bridge.example/ws', channels: [channel('main'), channel('p-me', { kind: 'personal' }), channel('p-other', { kind: 'personal', connected: false })] });
        api.confirm.mockResolvedValue(true);
        api.audit.mockResolvedValue({ ok: true, entries: [] });
    });
    afterEach(async () => { for (const tree of mounted.splice(0)) await act(async () => tree.unmount()); vi.unstubAllGlobals(); });
    const mount = async (it: any = item(), zh = true) => {
        let tree: any;
        await act(async () => { tree = create(React.createElement(McpRelayPolicySection, { item: it, zh, card })); });
        mounted.push(tree);
        return tree;
    };
    const all = (tree: any, id: string) => tree.root.findAll((node: any) => typeof node.type === 'string' && node.props.testID === id);
    const one = (tree: any, id: string) => { expect(all(tree, id), id).toHaveLength(1); return all(tree, id)[0]; };
    const press = (tree: any, id: string) => act(async () => { await one(tree, id).props.onPress(); });
    const type = (tree: any, id: string, value: string) => act(async () => one(tree, id).props.onChangeText(value));
    const text = (node: any): string => (node.children ?? []).map((child: any) => (typeof child === 'string' ? child : text(child))).join('');
    const has = (tree: any, id: string) => all(tree, id).length > 0;

    it('shows the bridge live, the plugin download and the three steps', async () => {
        const tree = await mount();
        expect(one(tree, 'head').props).toMatchObject({ title: '团队协作与权限治理', hint: '已启用' });
        expect(text(one(tree, 'mcp-relay-bridge-status'))).toBe('桥接在线 · 2 个频道');
        expect(has(tree, 'mcp-relay-guide')).toBe(false);
        await press(tree, 'mcp-relay-guide-toggle');
        expect(text(one(tree, 'mcp-relay-guide'))).toMatch(/figma\.new[\s\S]*manifest\.json[\s\S]*yfb1[\s\S]*create_page[\s\S]*wss:\/\/bridge\.example\/ws/);
        await press(tree, 'mcp-relay-open-figma-new');
        expect(api.openUrl.mock.calls).toEqual([['https://figma.new']]);
        await press(tree, 'mcp-relay-download-plugin');
        expect(api.download.mock.calls).toEqual([['mcp1']]);
        await press(tree, 'mcp-relay-refresh');
        expect([api.resources.mock.calls.length, api.channels.mock.calls.length]).toEqual([2, 2]);
    });

    it('says so when the bridge is down, and offers no download without an address', async () => {
        api.resources.mockResolvedValue(answer({ wsPublicUrl: null }));
        api.channels.mockRejectedValue(new Error('down'));
        const tree = await mount(item(), false);
        expect(one(tree, 'head').props.title).toBe('Relay governance & access');
        expect(text(one(tree, 'mcp-relay-bridge-status'))).toBe('Bridge offline');
        expect([has(tree, 'mcp-relay-download-plugin'), has(tree, 'mcp-relay-error')]).toEqual([false, false]);
    });

    it('lists protected rules with their mode and live figures, and keeps signing and editing to full administrators', async () => {
        const tree = await mount();
        expect(text(one(tree, 'mcp-relay-rule-mode-main'))).toBe('指定白名单可写');
        expect(text(one(tree, 'mcp-relay-rule-main'))).toContain('Design');
        expect(text(one(tree, 'mcp-relay-rule-metrics-main'))).toBe('主连接 1 · 只读副本 2 · 读取 40 · 缓存命中 7');
        expect(one(tree, 'mcp-relay-rule-online-main').props.style.backgroundColor).toBe('success-fg');
        for (const id of ['mcp-relay-admin-editor-toggle', 'mcp-relay-mint-primary-main', 'mcp-relay-mint-replica-main', 'mcp-relay-audit-toggle']) expect(has(tree, id), id).toBe(false);
        api.resources.mockResolvedValue(answer({ preset: 'figma', protectedRules: [rule('a'), rule('b', { mode: 'team_write' })] }));
        const plain = await mount(item('mcp2'));
        expect(['a', 'b'].map((key) => text(one(plain, `mcp-relay-rule-mode-${key}`)))).toEqual(['只读保护', '全员可写']);
        expect([has(plain, 'mcp-relay-bridge-status'), has(plain, 'mcp-relay-rule-online-a'), api.channels.mock.calls.length]).toEqual([false, false, 1]);
    });

    it('signs primary and read-replica tokens for an administrator and shows each once, to copy or dismiss', async () => {
        api.account.isAdmin = true;
        const tree = await mount();
        api.mintAdmin.mockResolvedValueOnce(token({ channel: 'main', kind: 'protected', expiresAt: 1_800_000_000_000 })).mockResolvedValueOnce(token({ channel: 'main', kind: 'protected', readReplica: true, token: 'yfb1.replica' }));
        await press(tree, 'mcp-relay-mint-primary-main');
        expect(api.mintAdmin.mock.calls[0]).toEqual(['mcp1', { channel: 'main', readReplica: false, label: 'Label main' }]);
        expect([text(one(tree, 'mcp-relay-token-value')), text(one(tree, 'mcp-relay-token-kind'))]).toEqual(['yfb1.test-token', '主通道']);
        expect(text(one(tree, 'mcp-relay-token-meta'))).toMatch(/^频道 main · 有效期至 .+ · wss:\/\/bridge\.example\/ws$/);
        await press(tree, 'mcp-relay-token-copy');
        expect([api.copy.mock.calls, one(tree, 'mcp-relay-token-copy').props.label]).toEqual([[['yfb1.test-token']], '已复制']);
        await press(tree, 'mcp-relay-mint-replica-main');
        expect(api.mintAdmin.mock.calls[1][1]).toMatchObject({ readReplica: true });
        expect([text(one(tree, 'mcp-relay-token-value')), text(one(tree, 'mcp-relay-token-kind')), one(tree, 'mcp-relay-token-copy').props.label]).toEqual(['yfb1.replica', '只读副本', '复制口令']);
        await press(tree, 'mcp-relay-token-dismiss');
        expect(has(tree, 'mcp-relay-token-banner')).toBe(false);
    });

    it('lets a member sign a personal channel, sign again and release only their own', async () => {
        const tree = await mount();
        await type(tree, 'mcp-relay-personal-label', ' Landing ');
        await type(tree, 'mcp-relay-personal-channel', ' land-1 ');
        api.mintPersonal.mockResolvedValue(token());
        await press(tree, 'mcp-relay-mint-personal-token');
        expect(api.mintPersonal.mock.calls[0]).toEqual(['mcp1', { channel: 'land-1', label: 'Landing' }]);
        expect([text(one(tree, 'mcp-relay-token-kind')), text(one(tree, 'mcp-relay-token-meta')), one(tree, 'mcp-relay-personal-label').props.value]).toEqual(['个人频道', '频道 p-new · 长期有效 · wss://bridge.example/ws', '']);
        expect(api.resources).toHaveBeenCalledTimes(2);
        expect(['mcp-relay-remint-p-me', 'mcp-relay-release-p-me', 'mcp-relay-remint-p-other', 'mcp-relay-release-p-other'].map((id) => has(tree, id))).toEqual([true, true, false, false]);
        expect([one(tree, 'mcp-relay-claim-online-p-me').props.style.backgroundColor, one(tree, 'mcp-relay-claim-online-p-other').props.style.backgroundColor]).toEqual(['success-fg', 'neutral-border']);
        await press(tree, 'mcp-relay-remint-p-me');
        expect(api.mintPersonal.mock.calls[1]).toEqual(['mcp1', { channel: 'p-me', label: 'Mine p-me' }]);
        api.confirm.mockResolvedValueOnce(false);
        await press(tree, 'mcp-relay-release-p-me');
        expect(api.release).not.toHaveBeenCalled();
        await press(tree, 'mcp-relay-release-p-me');
        expect(api.release.mock.calls).toEqual([['mcp1', 'p-me']]);
    });

    it('signs with no input at all, and hides the personal area from members when it is switched off', async () => {
        const tree = await mount();
        api.mintPersonal.mockResolvedValue(token());
        await press(tree, 'mcp-relay-mint-personal-token');
        expect(api.mintPersonal.mock.calls[0]).toEqual(['mcp1', {}]);
        api.resources.mockResolvedValue(answer({ allowMemberPersonalResources: false }));
        expect(has(await mount(item('mcp2')), 'mcp-relay-personal')).toBe(false);
        api.account.isAdmin = true;
        const admin = await mount(item('mcp3'));
        expect([has(admin, 'mcp-relay-personal'), has(admin, 'mcp-relay-personal-off'), has(admin, 'mcp-relay-release-p-other')]).toEqual([true, true, true]);
    });

    it('claims and releases a personal sub-project where there is no bridge', async () => {
        api.resources.mockResolvedValue(answer({ preset: 'figma', personalClaims: [claimOf('fileA')] }));
        const tree = await mount();
        expect([has(tree, 'mcp-relay-mint-personal-token'), has(tree, 'mcp-relay-remint-fileA'), one(tree, 'mcp-relay-claim-personal').props.disabled]).toEqual([false, false, true]);
        await type(tree, 'mcp-relay-personal-key', ' https://www.figma.com/design/abc/Board ');
        await type(tree, 'mcp-relay-personal-label', 'Board');
        api.claim.mockResolvedValue({ ok: true, claim: claimOf('abc') });
        await press(tree, 'mcp-relay-claim-personal');
        expect(api.claim.mock.calls).toEqual([['mcp1', 'https://www.figma.com/design/abc/Board', 'Board']]);
        await press(tree, 'mcp-relay-release-fileA');
        expect(api.release.mock.calls).toEqual([['mcp1', 'fileA']]);
    });

    it('edits the policy as an administrator: switches, preset, address, rules, and refuses a half-written one', async () => {
        api.account.isAdmin = true;
        const stored = { enabled: true, preset: 'figma_bridge', defaultWritePolicy: 'allow_admin_only', failClosedUnknownTools: true, requireResourceKeyForWrite: true, allowMemberPersonalResources: true, blockedTools: ['delete_all'], resourceRules: [{ resourceKey: 'main', mode: 'restricted_write', allowedRoles: ['admin'], ownerAccountId: 'owner1' }], bridgeConfig: { wsPublicUrl: 'wss://old.example/ws' } };
        const tree = await mount(item('mcp1', stored));
        await press(tree, 'mcp-relay-admin-editor-toggle');
        expect(one(tree, 'mcp-relay-edit-rule-departments-0').props.value).toBe('Design');
        await act(async () => one(tree, 'mcp-relay-edit-allow-personal').props.onValueChange(false));
        await type(tree, 'mcp-relay-edit-ws-url', 'https://wrong.example');
        await press(tree, 'mcp-relay-edit-save');
        expect([api.update.mock.calls.length, text(one(tree, 'mcp-relay-error'))]).toEqual([0, '插件连接地址需以 ws:// 或 wss:// 开头']);
        await type(tree, 'mcp-relay-edit-ws-url', 'wss://new.example/ws');
        await type(tree, 'mcp-relay-edit-rule-accounts-0', 'u1, u2，u1');
        await press(tree, 'mcp-relay-edit-add-rule');
        await press(tree, 'mcp-relay-edit-save');
        expect([api.update.mock.calls.length, text(one(tree, 'mcp-relay-error'))]).toEqual([0, '每条保护规则都需要资源标识']);
        await type(tree, 'mcp-relay-edit-rule-key-1', 'draft');
        await press(tree, 'mcp-relay-edit-rule-mode-1-team_write');
        api.update.mockResolvedValue({ ...answer({ allowMemberPersonalResources: false }), evictedPersonalKeys: [] });
        await press(tree, 'mcp-relay-edit-save');
        expect(api.update.mock.calls[0]).toEqual(['mcp1', {
            ...stored, allowMemberPersonalResources: false,
            resourceRules: [{ resourceKey: 'main', label: 'Label main', mode: 'restricted_write', allowedAccountIds: ['u1', 'u2'], allowedDepartments: ['Design'], allowedRoles: ['admin'], ownerAccountId: 'owner1' }, { resourceKey: 'draft', mode: 'team_write' }],
            bridgeConfig: { wsPublicUrl: 'wss://new.example/ws' },
        }]);
        expect([has(tree, 'mcp-relay-admin-editor'), has(tree, 'mcp-relay-error')]).toEqual([false, false]);
        await press(tree, 'mcp-relay-admin-editor-toggle');
        await press(tree, 'mcp-relay-edit-rule-remove-0');
        await press(tree, 'mcp-relay-edit-preset-custom');
        expect([has(tree, 'mcp-relay-edit-rule-0'), has(tree, 'mcp-relay-edit-ws-url')]).toEqual([false, false]);
    });

    it('builds a closed policy when nothing was stored, and catches duplicate keys', () => {
        const resources = answer({ preset: 'custom', wsPublicUrl: null, protectedRules: [] }) as any;
        const draft = { ...relayDraftOf(resources), rules: [{ resourceKey: ' a ', label: '', mode: 'read_only' as const, departments: '', accounts: '' }] };
        expect(buildRelayPolicy(draft, resources)).toEqual({ enabled: true, preset: 'custom', defaultWritePolicy: 'deny', failClosedUnknownTools: true, requireResourceKeyForWrite: true, allowMemberPersonalResources: true, resourceRules: [{ resourceKey: 'a', mode: 'read_only' }] });
        expect(relayDraftProblem({ ...draft, rules: [...draft.rules, { ...draft.rules[0], resourceKey: 'a' }] }, false)).toBe('Resource keys must be unique');
        expect(relayDraftProblem(draft, false)).toBeNull();
    });

    it('asks for the audit only once it is opened, filters to denials and refreshes', async () => {
        api.account.isAdmin = true;
        const tree = await mount();
        expect(api.audit).not.toHaveBeenCalled();
        api.audit.mockResolvedValue({ ok: true, entries: [
            { id: 'e1', ts: 1_800_000_000_000, itemId: 'mcp1', serverName: 'bridge', accountId: 'u9', displayName: null, department: 'Design', role: 'member', sessionId: null, toolName: 'set_fill', category: 'write', resourceKeys: ['main'], decision: 'deny', reason: 'not on the allow-list' },
            { id: 'e2', ts: 1_800_000_000_000, itemId: 'mcp1', serverName: 'bridge', accountId: 'u1', displayName: 'Ann', department: null, role: 'admin', sessionId: null, toolName: 'get_node', category: 'read', resourceKeys: [], decision: 'allow', reason: '' },
        ] });
        await press(tree, 'mcp-relay-audit-toggle');
        expect(api.audit.mock.calls).toEqual([[{ itemId: 'mcp1', limit: 30 }]]);
        expect(text(one(tree, 'mcp-relay-audit-row-e1'))).toMatch(/已拦截u9Design[\s\S]*set_fill · main[\s\S]*not on the allow-list/);
        expect([one(tree, 'mcp-relay-audit-decision-e1').props.style.backgroundColor, one(tree, 'mcp-relay-audit-decision-e2').props.style.backgroundColor, text(one(tree, 'mcp-relay-audit-row-e2'))]).toEqual(['danger-bg', 'success-bg', expect.stringContaining('已放行Ann')]);
        await press(tree, 'mcp-relay-audit-filter-deny');
        expect(api.audit.mock.lastCall).toEqual([{ itemId: 'mcp1', limit: 30, decision: 'deny' }]);
        await press(tree, 'mcp-relay-audit-refresh');
        expect(api.audit).toHaveBeenCalledTimes(3);
    });

    it('says what failed, and never shows one item what another one answered', async () => {
        api.resources.mockRejectedValueOnce(new Error('relay unreachable'));
        const failed = await mount();
        expect([text(one(failed, 'mcp-relay-error')), has(failed, 'mcp-relay-personal')]).toEqual(['relay unreachable', false]);

        let late!: (value: object) => void;
        api.resources.mockReturnValueOnce(new Promise((resolve) => { late = resolve; })).mockResolvedValueOnce(answer({ itemId: 'second', protectedRules: [rule('second-rule')] }));
        const tree = await mount(item('first'));
        await act(async () => { tree.update(React.createElement(McpRelayPolicySection, { item: item('second'), zh: true, card })); });
        await act(async () => { late(answer({ itemId: 'first', protectedRules: [rule('first-rule')] })); });
        expect([has(tree, 'mcp-relay-rule-second-rule'), has(tree, 'mcp-relay-rule-first-rule')]).toEqual([true, false]);

        // A token signed for one item is gone as soon as another is shown.
        api.mintPersonal.mockResolvedValue(token());
        await press(tree, 'mcp-relay-mint-personal-token');
        expect(has(tree, 'mcp-relay-token-banner')).toBe(true);
        await act(async () => { tree.update(React.createElement(McpRelayPolicySection, { item: item('third'), zh: true, card })); });
        expect(has(tree, 'mcp-relay-token-banner')).toBe(false);
        api.mintPersonal.mockRejectedValueOnce(new Error('quota reached'));
        await press(tree, 'mcp-relay-mint-personal-token');
        expect([text(one(tree, 'mcp-relay-error')), has(tree, 'mcp-relay-token-banner')]).toEqual(['quota reached', false]);

        // Switching items while a personal token mint is in-flight must NEVER clear the new item's form!
        let resolveLateMint!: (value: object) => void;
        api.mintPersonal.mockReturnValueOnce(new Promise((resolve) => { resolveLateMint = resolve; }));
        await type(tree, 'mcp-relay-personal-label', 'Old Item Draft');
        await act(async () => { void one(tree, 'mcp-relay-mint-personal-token').props.onPress(); });
        await act(async () => { tree.update(React.createElement(McpRelayPolicySection, { item: item('fourth'), zh: true, card })); });
        await type(tree, 'mcp-relay-personal-label', 'New Item Draft');
        await act(async () => { resolveLateMint(token({ channel: 'old-ch' })); });
        expect(one(tree, 'mcp-relay-personal-label').props.value).toBe('New Item Draft');
        expect(has(tree, 'mcp-relay-token-banner')).toBe(false);
    });
});
