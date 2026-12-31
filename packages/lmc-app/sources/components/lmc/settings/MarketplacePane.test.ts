import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
    mockMarketplaceState,
    refreshMock,
    updateSubscriptionMock,
    setAdminPolicyMock,
    modalConfirmMock,
    modalAlertMock,
    toastMock,
    formatNoticeMock,
    mockWindowWidth,
    mockSessionsState,
    mockProfileState,
    notifyProfileListeners,
    subscribeProfileListeners,
    refreshSessionCliMock,
    probeMock,
    fetchAudienceOptionsMock,
    setAudienceMock,
} = vi.hoisted(() => {
    const listeners = new Set<() => void>();
    return {
        probeMock: vi.fn(),
        fetchAudienceOptionsMock: vi.fn(),
        setAudienceMock: vi.fn(),
        mockWindowWidth: { current: 1024 },
        mockSessionsState: { current: {} as Record<string, any> },
        mockProfileState: { current: { id: 'acct-a' } as { id?: string } | null },
        notifyProfileListeners: () => {
            for (const fn of listeners) fn();
        },
        subscribeProfileListeners: (fn: () => void) => {
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
    refreshSessionCliMock: vi.fn().mockResolvedValue(undefined),
    mockMarketplaceState: {
        loaded: true,
        loading: false,
        error: null as string | null,
        data: {
            revision: 3,
            isAdmin: true,
            summary: {
                mcpActive: 4,
                mcpTotal: 12,
                skillActive: 2,
                skillTotal: 8,
                workflowActive: 1,
                workflowTotal: 5,
                contextActive: 1,
                contextTotal: 4,
                managedSecretCount: 1,
            },
            managedSecrets: [
                {
                    key: 'PROD_SSH',
                    secretType: 'ssh' as const,
                    description: 'Prod jumpbox',
                    injectAsEnv: false,
                    metadata: { alias: 'prod-jump', host: '10.0.1.8', port: '22', username: 'deploy', authMethod: 'private_key' as const },
                    configuredFields: ['privateKey'],
                    configured: true as const,
                    updatedAt: 1,
                    updatedBy: 'admin',
                },
            ],
            items: [
                {
                    id: 'nowledge-mem',
                    kind: 'mcp' as const,
                    scope: 'builtin' as const,
                    name: 'Nowledge Mem (nmem)',
                    nameEn: 'Nowledge Mem (nmem)',
                    description: '默认开启（可自行关闭）：个人记忆图谱',
                    descriptionEn: 'Default on personal memory graph',
                    category: 'core' as const,
                    icon: 'library-outline',
                    policy: 'default_on' as const,
                    coreLocked: false,
                    enabled: true,
                    locked: false,
                    lockReason: null,
                    managedByAdmin: false,
                    configured: true,
                    missingRequiredFields: [],
                    fields: [],
                    mcp: { serverName: 'nowledge-mem', transport: 'builtin' as const, fields: [] },
                    updatedAt: null,
                },
                {
                    id: 'dingtalk-docs',
                    kind: 'mcp' as const,
                    scope: 'builtin' as const,
                    name: '钉钉文档',
                    nameEn: 'DingTalk Docs',
                    description: '读写钉钉云文档',
                    descriptionEn: 'Read and edit DingTalk Docs',
                    category: 'collaboration' as const,
                    icon: 'document-text-outline',
                    policy: 'optional' as const,
                    coreLocked: false,
                    enabled: true,
                    locked: true,
                    lockReason: 'admin_managed' as const,
                    managedByAdmin: true,
                    configured: true,
                    missingRequiredFields: [],
                    fields: [{ key: 'url', configured: true, source: 'admin' as const, locked: true }],
                    mcp: {
                        serverName: 'dingtalk-docs',
                        transport: 'http' as const,
                        fields: [{ key: 'url', label: 'MCP 服务地址', secret: true, required: true, target: 'url' as const }],
                    },
                    updatedAt: 100,
                },
                {
                    id: 'fetch',
                    kind: 'mcp' as const,
                    scope: 'builtin' as const,
                    name: 'Fetch 网页抓取',
                    nameEn: 'Web Fetch',
                    description: '轻量网页抓取',
                    descriptionEn: 'Web fetch',
                    category: 'docs' as const,
                    icon: 'cloud-download-outline',
                    policy: 'optional' as const,
                    coreLocked: false,
                    enabled: false,
                    locked: false,
                    lockReason: null,
                    managedByAdmin: false,
                    configured: true,
                    missingRequiredFields: [],
                    fields: [],
                    mcp: { serverName: 'fetch', transport: 'stdio' as const, command: 'npx', args: [], fields: [] },
                    updatedAt: null,
                },
                {
                    id: 'local-mcp-chrome-bridge',
                    kind: 'mcp' as const,
                    scope: 'local' as const,
                    name: 'chrome-bridge',
                    nameEn: 'chrome-bridge',
                    description: '本机已配置的本地 Stdio MCP 服务',
                    descriptionEn: 'Local Stdio MCP server',
                    category: 'custom' as const,
                    icon: 'terminal-outline',
                    policy: 'optional' as const,
                    coreLocked: false,
                    enabled: true,
                    locked: false,
                    lockReason: null,
                    managedByAdmin: false,
                    installedLocally: true,
                    localSources: ['agy' as const],
                    localMachines: ['MacMini'],
                    configured: true,
                    missingRequiredFields: [],
                    fields: [],
                    mcp: { serverName: 'chrome-bridge', transport: 'stdio' as const, fields: [] },
                    updatedAt: 200,
                },
                {
                    id: 'wf-daily-recap',
                    kind: 'workflow' as const,
                    scope: 'builtin' as const,
                    name: '工作复盘日报',
                    nameEn: 'Daily Work Recap',
                    description: '汇总过去 24 小时进展',
                    descriptionEn: 'Daily recap',
                    category: 'productivity' as const,
                    icon: 'today-outline',
                    policy: 'required' as const,
                    coreLocked: false,
                    enabled: true,
                    locked: true,
                    lockReason: 'required' as const,
                    managedByAdmin: false,
                    configured: true,
                    missingRequiredFields: [],
                    fields: [],
                    workflow: {
                        slug: 'daily-recap',
                        slashCommand: 'daily-recap',
                        content: 'Run recap',
                        inputs: [],
                        requiredMcps: ['lmc'],
                        requiredSkills: [],
                    },
                    updatedAt: null,
                },
                {
                    id: 'yulor-desktop',
                    kind: 'mcp' as const,
                    scope: 'builtin' as const,
                    name: 'Yulor 桌面操作 (Computer Use)',
                    nameEn: 'Yulor Computer Use (Desktop)',
                    description: '跨平台桌面操作能力',
                    descriptionEn: 'Desktop automation',
                    category: 'core' as const,
                    icon: 'desktop-outline',
                    policy: 'optional' as const,
                    coreLocked: false,
                    requiresAdminGrant: true,
                    enabled: false,
                    locked: true,
                    lockReason: 'admin_grant_required' as const,
                    managedByAdmin: false,
                    configured: true,
                    missingRequiredFields: [],
                    fields: [],
                    mcp: { serverName: 'yulor-desktop', transport: 'builtin' as const, fields: [] },
                    updatedAt: null,
                },
                {
                    id: 'ctx-mysql-ddl-spec',
                    kind: 'context' as const,
                    scope: 'builtin' as const,
                    name: 'MySQL / ETL 建表 DDL 规范',
                    nameEn: 'MySQL / ETL DDL Spec',
                    description: 'InnoDB 极简索引与表结构评审规范',
                    descriptionEn: 'InnoDB minimal-index DDL guidelines',
                    category: 'engineering' as const,
                    icon: 'server-outline',
                    policy: 'optional' as const,
                    coreLocked: false,
                    enabled: true,
                    locked: false,
                    lockReason: null,
                    managedByAdmin: false,
                    configured: true,
                    missingRequiredFields: [],
                    fields: [],
                    context: {
                        slug: 'mysql-ddl-spec',
                        content: '# MySQL DDL Spec\n- Never append redundant trailing `, id`.',
                    },
                    updatedAt: null,
                },
            ],
        },
    },
    refreshMock: vi.fn().mockResolvedValue(undefined),
    updateSubscriptionMock: vi.fn().mockResolvedValue({ item: {} }),
    setAdminPolicyMock: vi.fn().mockResolvedValue({ itemId: 'fetch', policy: 'required', revision: 4 }),
    modalConfirmMock: vi.fn().mockResolvedValue(true),
    modalAlertMock: vi.fn(),
    toastMock: vi.fn(),
    formatNoticeMock: vi.fn(),
    };
});

const openEditorMock = vi.hoisted(() => vi.fn());
const commentsFlag = vi.hoisted(() => ({ current: true }));
const mockPlatform = vi.hoisted(() => ({ OS: 'ios' }));
vi.mock('../honors/MemberIdentityChip', () => ({ MemberIdentityChip: (props: { name: string }) => props.name }));
vi.mock('react-native', () => ({
    View: 'View',
    ScrollView: 'ScrollView',
    TextInput: 'TextInput',
    Switch: 'Switch',
    ActivityIndicator: 'ActivityIndicator',
    Modal: 'RNModal',
    StyleSheet: { hairlineWidth: 1 },
    Platform: { get OS() { return mockPlatform.OS; }, select: (m: any) => m.ios ?? m.default },
    useWindowDimensions: () => ({ width: mockWindowWidth.current, height: 800 }),
}));
vi.mock('react-native-reanimated', () => ({
    default: { View: 'AnimatedView' },
    Easing: { out: (fn: unknown) => fn, cubic: (value: number) => value },
    useSharedValue: (value: unknown) => ({ value }),
    useAnimatedStyle: (fn: () => unknown) => fn(),
    withTiming: (value: unknown) => value,
}));
vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Circle: 'Circle',
    Defs: 'Defs',
    Ellipse: 'Ellipse',
    LinearGradient: 'LinearGradient',
    Path: 'Path',
    Rect: 'Rect',
    Stop: 'Stop',
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/Switch', () => ({ Switch: 'Switch' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({
    Typography: { default: () => ({}), mono: () => ({}) },
}));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                surface: '#fff',
                surfaceHigh: '#f8fafc',
                divider: '#e5e7eb',
                text: '#111827',
                textSecondary: '#6b7280',
                textLink: '#0060F0',
                status: { connected: '#16A34A', connecting: '#0060F0', disconnected: '#9ca3af' },
            },
        },
    }),
}));
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn(async () => true) }));
vi.mock('@/components/markdown/MarkdownView', () => ({ MarkdownView: 'MarkdownView' }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => ({ isAdmin: true }) }));
vi.mock('expo-router', () => ({ router: { navigate: vi.fn() } }));
vi.mock('@/modal', () => ({ Modal: { confirm: modalConfirmMock, alert: modalAlertMock } }));
vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'zh-Hans',
    isChineseLanguage: () => true,
    t: (k: string) => k,
}));
vi.mock('@/sync/storage', () => {
    const getState = () => ({
        currentViewingSessionId: 'sess-1',
        sessions: mockSessionsState.current,
        profile: mockProfileState.current,
    });
    const storageFn = Object.assign(
        (selector: (s: any) => any) => React.useSyncExternalStore(subscribeProfileListeners, () => selector(getState())),
        { getState },
    );
    return { storage: storageFn };
});
vi.mock('@/sync/sessionConfiguration', () => ({
    refreshSessionCli: refreshSessionCliMock,
    formatSessionRefreshNotice: (...args: unknown[]) => { formatNoticeMock(...args); return 'refreshed'; },
    sessionRefreshNoticeTone: () => 'success',
}));
vi.mock('@/components/lmc/Toast', () => ({ showToast: toastMock }));
vi.mock('../workspaceBusStore', () => ({
    useWorkspaceBus: { getState: () => ({ insertIntoComposer: vi.fn() }) },
}));
vi.mock('../SegmentedTabs', () => ({
    SegmentedTabs: (props: any) =>
        React.createElement(
            'SegmentedTabs',
            props,
            (props.items ?? []).map((it: any) =>
                React.createElement('Pressable', { key: it.value, testID: `seg-tab-${it.value}`, onPress: () => props.onSelect(it.value) },
                    React.createElement('Text', {}, it.label)),
            ),
        ),
}));
vi.mock('@/utils/lmc/sessionStatusLine', () => ({ formatRelativeShort: () => '3m' }));
vi.mock('@/sync/useMemberHonors', () => ({ useCommunityFeatures: () => ({ marketplaceCommentsEnabled: commentsFlag.current }) }));
vi.mock('@/sync/apiSpecialists', () => ({ useSpecialistsRoster: () => [], useSpecialistHrGate: () => ({ gated: false, ready: true, canCreate: true }) }));
vi.mock('../specialists/SpecialistEditorDialog', () => ({ openSpecialistEditor: openEditorMock }));
vi.mock('./MarketplaceSpecialistsTab', () => ({ MarketplaceSpecialistsTab: 'MarketplaceSpecialistsTab' }));
vi.mock('./MarketplaceCommentsPanel', () => ({ MarketplaceCommentsPanel: 'MarketplaceCommentsPanel' }));
vi.mock('@/sync/apiMarketplace', () => ({
    fetchMarketplaceComments: vi.fn(async (itemId: string) => ({ itemId, comments: [], total: 0, canComment: true })),
    postMarketplaceComment: vi.fn(),
    deleteMarketplaceComment: vi.fn(),
    patchMarketplaceCommentSummary: vi.fn(),
    toggleMarketplaceCommentLike: vi.fn(),
    useMarketplaceStore: () => ({ ...mockMarketplaceState, refresh: refreshMock }),
    estimateContextTokens: (c?: string) => (c?.trim() ? Math.max(1, Math.ceil(c.trim().length / 2)) : 0),
    updateMarketplaceSubscription: updateSubscriptionMock,
    setAdminMarketplacePolicy: setAdminPolicyMock,
    deletePersonalMarketplaceItem: vi.fn(),
    deleteAdminMarketplaceItem: vi.fn(),
    createPersonalMarketplaceItem: vi.fn(),
    createAdminMarketplaceItem: vi.fn(),
    renderMarketplaceWorkflow: vi.fn(),
    probeMarketplaceMcp: probeMock,
    fetchAdminMarketplaceAudienceOptions: fetchAudienceOptionsMock,
    setAdminMarketplaceAudience: setAudienceMock,
    MARKETPLACE_CHANGE_NOTE_MAX: 240,
    startMarketplaceItemOAuth: vi.fn(),
    completeMarketplaceItemOAuth: vi.fn(),
    fetchMarketplaceItemOAuthStatus: vi.fn(),
    disconnectMarketplaceItemOAuth: vi.fn(),
}));

import { MarketplacePane } from './MarketplacePane';
import { startMarketplaceItemOAuth } from '@/sync/apiMarketplace';
import { ItemConfigOverlay } from './MarketplaceOverlay';
import { MarketplaceDetailView } from './MarketplaceDetailView';

function textOf(node: any): string {
    return (node.children ?? []).map((child: any) => (typeof child === 'string' ? child : textOf(child))).join('');
}
function byTestId(tree: any, testID: string) {
    return tree.root.findAll((n: any) => n.props?.testID === testID && typeof n.type === 'string');
}
function probeResult(over: Record<string, unknown>) {
    return {
        itemId: 'dingtalk-docs',
        serverName: 'dingtalk-docs',
        transport: 'http',
        ok: true,
        status: 'healthy',
        latencyMs: 42,
        hint: '',
        checkedAt: 1,
        ...over,
    };
}

describe('MarketplacePane', () => {
    beforeEach(() => {
        mockWindowWidth.current = 1024;
        updateSubscriptionMock.mockClear();
        setAdminPolicyMock.mockClear();
        refreshMock.mockClear();
    });

    it('renders the summary bar under the tabs, a full detail page, the secrets overlay, and toggles optional items', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(MarketplacePane, {}));
        });

        // Nothing above the tabs, and one summary bar below them with the way to what is enabled
        expect(tree.root.findAllByProps({ testID: 'marketplace-installed-rail' })).toHaveLength(0);
        expect(tree.root.findByProps({ testID: 'marketplace-summary-bar' }).findAllByProps({ testID: 'marketplace-installed-trigger' })).toHaveLength(1);
        expect(tree.root.findAllByProps({ testID: 'marketplace-kind-tabs' })).toHaveLength(1);
        expect(tree.root.findAllByProps({ testID: 'marketplace-kind-summary-strip' })).toHaveLength(1);
        expect(tree.root.findAllByProps({ testID: 'marketplace-tab-mcp' })).toHaveLength(1);
        expect(tree.root.findAllByProps({ testID: 'marketplace-tab-skill' })).toHaveLength(1);
        expect(tree.root.findAllByProps({ testID: 'marketplace-tab-workflow' })).toHaveLength(1);
        expect(tree.root.findAllByProps({ testID: 'marketplace-tab-context' })).toHaveLength(1);

        // Built-in nowledge-mem is hidden from regular Marketplace view (managed in Personalization)
        expect(tree.root.findAllByProps({ testID: 'marketplace-card-nowledge-mem' })).toHaveLength(0);
        expect(tree.root.findAllByProps({ testID: 'marketplace-toggle-nowledge-mem' })).toHaveLength(0);
        // Locked items (dingtalk-docs, ungranted yulor-desktop) must NOT render an interactive toggle
        expect(tree.root.findAllByProps({ testID: 'marketplace-toggle-dingtalk-docs' })).toHaveLength(0);
        expect(tree.root.findAllByProps({ testID: 'marketplace-toggle-yulor-desktop' })).toHaveLength(0);
        expect(tree.root.findAllByProps({ testID: 'marketplace-lock-yulor-desktop' })).toHaveLength(1);
        expect(tree.root.findAllByProps({ testID: 'marketplace-local-badge-local-mcp-chrome-bridge' })).toHaveLength(1);

        // Optional unlocked item (fetch) renders a clean toggle button
        const fetchToggle = tree.root.findByProps({ testID: 'marketplace-toggle-fetch' });
        expect(fetchToggle.props.accessibilityState).toEqual({ checked: false });

        const allText = () => tree.root.findAllByType('Text').map((n: any) => n.children.join('')).join(' ');
        expect(allText()).not.toContain('Nowledge Mem (nmem)');
        expect(allText()).toContain('chrome-bridge');

        // Progressive disclosure: tapping a row opens the detail page with status metadata
        const dingtalkRow = tree.root.findByProps({ testID: 'marketplace-card-dingtalk-docs' }).findAllByType('Pressable')[0];
        await act(async () => {
            dingtalkRow.props.onPress();
        });
        expect(tree.root.findAllByType('View').filter((n: any) => n.props.testID === 'marketplace-detail-view')).toHaveLength(1);
        expect(allText()).toContain('密钥已由管理员托管');

        // Clicking a local-discovered row shows host source details inside the detail overlay
        const localRow = tree.root.findByProps({ testID: 'marketplace-card-local-mcp-chrome-bridge' }).findAllByType('Pressable')[0];
        await act(async () => {
            localRow.props.onPress();
        });
        expect(allText()).toContain('本机已配好 · AGY');
        expect(allText()).toContain('仅宿主机本机');

        // Clicking an admin-grant-locked item shows the admin-grant explanation
        const desktopRow = tree.root.findByProps({ testID: 'marketplace-card-yulor-desktop' }).findAllByType('Pressable')[0];
        await act(async () => {
            desktopRow.props.onPress();
        });
        expect(allText()).toContain('需管理员授权');

        // Clicking the compact Managed Secrets pill opens ManagedSecretsOverlay with slot details
        const secretsPill = tree.root.findByProps({ testID: 'marketplace-managed-secrets-pill' });
        await act(async () => {
            secretsPill.props.onPress();
        });
        expect(tree.root.findAllByType('View').filter((n: any) => n.props.testID === 'marketplace-managed-secrets-overlay')).toHaveLength(1);
        expect(allText()).toContain('PROD_SSH');
        expect(allText()).toContain('ssh prod-jump');

        // Digital staff bring their own list, and adding there means creating one of them
        await act(async () => { tree.root.findByProps({ testID: 'marketplace-tab-specialists' }).props.onPress(); });
        expect(tree.root.findAllByType('MarketplaceSpecialistsTab')).toHaveLength(1);
        expect(tree.root.findAllByProps({ testID: 'marketplace-kind-summary-strip' })).toHaveLength(1);
        await act(async () => { tree.root.findAllByProps({ testID: 'marketplace-add-custom-button' })[0].props.onPress(); });
        expect(openEditorMock).toHaveBeenCalledWith(null);

        // Switch to Skills tab and verify unified Skills summary strip renders cleanly
        await act(async () => {
            tree.root.findByProps({ testID: 'marketplace-tab-skill' }).props.onPress();
        });
        expect(tree.root.findAllByProps({ testID: 'marketplace-kind-summary-strip' })).toHaveLength(1);
        expect(allText()).toContain('Skills 技能');

        // Switch to Workflows tab and verify /daily-recap + unified Workflows summary strip renders cleanly
        await act(async () => {
            tree.root.findByProps({ testID: 'marketplace-tab-workflow' }).props.onPress();
        });
        expect(tree.root.findAllByProps({ testID: 'marketplace-kind-summary-strip' })).toHaveLength(1);
        expect(allText()).toContain('/daily-recap');
        expect(allText()).toContain('项工作流');
        expect(allText()).toContain('下一轮对话自动生效');
        expect(allText()).not.toContain('刷新会话配置');

        // Switch to Contexts tab and verify Pinned Context + token estimate renders cleanly
        await act(async () => {
            tree.root.findByProps({ testID: 'marketplace-tab-context' }).props.onPress();
        });
        expect(allText()).toContain('MySQL / ETL 建表 DDL 规范');
        expect(allText()).toContain('tok');
        expect(tree.root.findAllByProps({ testID: 'marketplace-context-budget-strip' })).toHaveLength(1);
        expect(tree.root.findAllByProps({ testID: 'marketplace-context-tokens-ctx-mysql-ddl-spec' })).toHaveLength(1);

        // Switch back to MCP and test direct 1-click toggle for optional item
        await act(async () => {
            tree.root.findByProps({ testID: 'marketplace-tab-mcp' }).props.onPress();
        });

        const fetchToggleAgain = tree.root.findByProps({ testID: 'marketplace-toggle-fetch' });
        await act(async () => {
            await fetchToggleAgain.props.onPress();
        });
        expect(updateSubscriptionMock).toHaveBeenCalledWith('fetch', { enabled: true });

        // Admin inline policy selector exposes nowledge-mem + default_on and dispatches setAdminMarketplacePolicy,
        // while local-only cards render a matching uniform-height read-only footer slot so 2-col rows stay aligned
        const adminToggle = tree.root.findByProps({ testID: 'marketplace-admin-mode-toggle' });
        await act(async () => {
            adminToggle.props.onPress();
        });
        // Nowledge Mem becomes visible exclusively in Admin Policy mode for team policy management
        expect(tree.root.findAllByProps({ testID: 'marketplace-card-nowledge-mem' })).toHaveLength(1);
        const nmemRow = tree.root.findByProps({ testID: 'marketplace-card-nowledge-mem' }).findAllByType('Pressable')[0];
        await act(async () => {
            nmemRow.props.onPress();
        });
        expect(allText()).toContain('Nowledge Mem (nmem)');
        expect(allText()).toContain('默认开启 · 成员可自行关闭或重新开启');
        // Governance stays folded until asked for.
        expect(tree.root.findAllByProps({ testID: 'marketplace-detail-policy-default_on' })).toHaveLength(0);
        await act(async () => { tree.root.findByProps({ testID: 'marketplace-detail-governance-toggle' }).props.onPress(); });
        expect(tree.root.findByProps({ testID: 'marketplace-detail-policy-default_on' })).toBeTruthy();

        const fetchPolicyBar = tree.root.findByProps({ testID: 'marketplace-policy-bar-fetch' });
        // One slim row; the audience button may wrap below it instead of being cut off.
        expect(fetchPolicyBar.props.style.flexWrap).toBe('wrap');
        expect(fetchPolicyBar.props.style.minHeight).toBe(28);
        const localReadonlyBar = tree.root.findByProps({ testID: 'marketplace-policy-readonly-local-mcp-chrome-bridge' });
        expect(localReadonlyBar.props.style.height).toBe(28);
        const fetchDefaultOnPill = tree.root.findByProps({ testID: 'marketplace-policy-fetch-default_on' });
        await act(async () => {
            await fetchDefaultOnPill.props.onPress();
        });
        expect(setAdminPolicyMock).toHaveBeenCalledWith('fetch', 'default_on');

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('renders floating bottom search capsule and scroll controls on mobile widths without desktop sticky bar', async () => {
        mockWindowWidth.current = 390;
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(MarketplacePane, {}));
        });

        expect(tree.root.findAllByProps({ testID: 'marketplace-sticky-controls' })).toHaveLength(0);
        expect(tree.root.findAllByProps({ testID: 'marketplace-mobile-floating-search' })).toHaveLength(1);
        const scrollBody = tree.root.findByProps({ testID: 'marketplace-scroll-body' });
        expect(scrollBody.findAllByProps({ testID: 'marketplace-scroll-controls' })).toHaveLength(1);

        // Phone policy buttons wrap into a grid of real buttons instead of a cramped row of four.
        await act(async () => {
            tree.root.findByProps({ testID: 'marketplace-admin-mode-toggle' }).props.onPress();
        });
        expect(tree.root.findByProps({ testID: 'marketplace-policy-bar-fetch' }).props.style.flexWrap).toBe('wrap');
        for (const policy of ['required', 'default_on', 'optional', 'disabled']) {
            const button = tree.root.findByProps({ testID: `marketplace-policy-fetch-${policy}` });
            expect(button.props.style.height).toBeGreaterThanOrEqual(32);
            const label = button.findAll((n: any) => n.type === 'Text')[0].props.style;
            expect(label.fontSize).toBeGreaterThanOrEqual(12);
            expect(Number.isInteger(label.fontSize)).toBe(true);
        }

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('offers one quiet sync to a session whose agent cannot follow by itself', async () => {
        mockWindowWidth.current = 1024;
        mockSessionsState.current = {
            'sess-1': {
                id: 'sess-1',
                active: true,
                metadata: {
                    marketplaceSummary: { revision: 2 },
                },
            },
        };
        refreshSessionCliMock.mockClear();
        const onCloseSettings = vi.fn();
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(MarketplacePane, { onCloseSettings }));
        });

        const allText = tree.root
            .findAllByType('Text')
            .map((n: any) => (Array.isArray(n.props.children) ? n.props.children.join('') : String(n.props.children ?? '')))
            .join('\n');
        expect(allText).toContain('当前会话的 Agent 需同步一次');
        expect(allText).toContain('立即同步');
        expect(allText).not.toContain('刷新会话配置');
        expect(allText).not.toContain('原地刷新');
        expect(allText).not.toContain('新会话自动挂载');
        expect(allText).not.toContain('新会话自动生效');

        const refreshBtn = tree.root.findByProps({ testID: 'marketplace-refresh-current-session-button' });
        await act(async () => {
            await refreshBtn.props.onPress();
        });
        expect(refreshSessionCliMock).toHaveBeenCalledWith('sess-1');
        // Success is a non-blocking toast (not a modal), worded for the session's busy state.
        expect(toastMock).toHaveBeenCalledWith('refreshed', 'success');
        expect(formatNoticeMock).toHaveBeenCalledWith(undefined, { isBusy: false });
        expect(modalAlertMock).not.toHaveBeenCalledWith('localFeatures.refreshConfiguration', expect.anything());
        expect(onCloseSettings).toHaveBeenCalledTimes(1);

        mockSessionsState.current = {};
        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('force-refreshes catalog on open and pins team-scoped capabilities first with a team badge', async () => {
        mockWindowWidth.current = 1024;
        refreshMock.mockClear();
        const prevItems = mockMarketplaceState.data.items;
        mockMarketplaceState.data.items = [
            ...prevItems,
            {
                id: 'team-sql-mcp',
                kind: 'mcp' as const,
                scope: 'team' as const,
                name: '团队 SQL 数据查询',
                nameEn: 'Team SQL Data Query',
                description: '团队共享只读 SQL MCP',
                descriptionEn: 'Shared team read-only SQL MCP',
                category: 'engineering' as const,
                icon: 'server-outline',
                policy: 'default_on' as const,
                coreLocked: false,
                enabled: true,
                locked: false,
                lockReason: null,
                managedByAdmin: false,
                configured: true,
                missingRequiredFields: [],
                fields: [],
                mcp: { serverName: 'team-sql-mcp', transport: 'http' as const, url: 'http://10.0.0.10:8080/mcp', fields: [] },
                updatedAt: 200,
            } as any,
        ];
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        let tree: any;
        try {
            await act(async () => {
                tree = create(React.createElement(MarketplacePane, {}));
            });

            expect(refreshMock).toHaveBeenCalledWith(true);
            expect(tree.root.findAllByProps({ testID: 'marketplace-team-badge-team-sql-mcp' })).toHaveLength(1);
            const mcpCards = tree.root
                .findAll((node: any) => typeof node.props?.testID === 'string' && node.props.testID.startsWith('marketplace-card-'))
                .map((node: any) => node.props.testID);
            expect(mcpCards).toContain('marketplace-card-team-sql-mcp');
            expect(mcpCards.indexOf('marketplace-card-team-sql-mcp')).toBeLessThan(
                mcpCards.indexOf('marketplace-card-dingtalk-docs'),
            );

            refreshMock.mockClear();
            const manualRefreshBtn = tree.root.findByProps({ testID: 'marketplace-refresh-button' });
            await act(async () => {
                await manualRefreshBtn.props.onPress();
            });
            expect(refreshMock).toHaveBeenCalledWith(true);
        } finally {
            mockMarketplaceState.data.items = prevItems;
            if (tree) {
                await act(async () => tree.unmount());
            }
            vi.unstubAllGlobals();
        }
    });

    describe('live MCP probe', () => {
        beforeEach(() => {
            probeMock.mockReset();
            mockProfileState.current = { id: 'acct-a' };
        });

        async function mount() {
            vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
            let tree: any;
            await act(async () => {
                tree = create(React.createElement(MarketplacePane, {}));
            });
            return tree;
        }

        it('offers a Test button only on server-probable enabled MCP cards (excludes local/disabled/ungranted)', async () => {
            const tree = await mount();
            try {
                expect(byTestId(tree, 'marketplace-probe-dingtalk-docs')).toHaveLength(1);
                // Host-local discovered MCPs (scope: 'local') must NOT be probed via server API (would 404).
                expect(byTestId(tree, 'marketplace-probe-local-mcp-chrome-bridge')).toHaveLength(0);
                // Disabled MCP and non-MCP kinds never get one.
                expect(byTestId(tree, 'marketplace-probe-fetch')).toHaveLength(0);
                expect(byTestId(tree, 'marketplace-probe-wf-daily-recap')).toHaveLength(0);
                expect(byTestId(tree, 'marketplace-probe-all-mcps')).toHaveLength(1);
            } finally {
                await act(async () => tree.unmount());
                vi.unstubAllGlobals();
            }
        });

        it('shows a healthy pill with tool count and latency and no hint', async () => {
            probeMock.mockResolvedValue(probeResult({ toolsCount: 7 }));
            const tree = await mount();
            try {
                await act(async () => { byTestId(tree, 'marketplace-probe-dingtalk-docs')[0].props.onPress({}); });
                expect(probeMock).toHaveBeenCalledWith('dingtalk-docs');
                expect(textOf(byTestId(tree, 'marketplace-probe-pill-dingtalk-docs')[0])).toBe('已连通 · 7 工具 · 42ms');
                expect(byTestId(tree, 'marketplace-probe-hint-dingtalk-docs')).toHaveLength(0);

                probeMock.mockResolvedValue(probeResult({ toolsCount: undefined }));
                await act(async () => { byTestId(tree, 'marketplace-probe-dingtalk-docs')[0].props.onPress({}); });
                expect(textOf(byTestId(tree, 'marketplace-probe-pill-dingtalk-docs')[0])).toBe('已连通 · 42ms');
            } finally {
                await act(async () => tree.unmount());
                vi.unstubAllGlobals();
            }
        });

        it('shows danger pill with HTTP status and an actionable hint for auth_failed 401', async () => {
            probeMock.mockResolvedValue(probeResult({
                ok: false, status: 'auth_failed', httpStatus: 401, hint: 'Token rejected. Re-enter the access token.',
            }));
            const tree = await mount();
            try {
                await act(async () => { byTestId(tree, 'marketplace-probe-dingtalk-docs')[0].props.onPress({}); });
                expect(textOf(byTestId(tree, 'marketplace-probe-pill-dingtalk-docs')[0])).toBe('鉴权失败 401');
                const hint = byTestId(tree, 'marketplace-probe-hint-dingtalk-docs');
                expect(hint).toHaveLength(1);
                expect(textOf(hint[0])).toBe('Token rejected. Re-enter the access token.');
                expect(hint[0].props.style.color).toBe('#BE123C');
            } finally {
                await act(async () => tree.unmount());
                vi.unstubAllGlobals();
            }
        });

        it('maps every non-healthy status and request errors to the right pill', async () => {
            const cases: Array<[Record<string, unknown>, string]> = [
                [{ ok: false, status: 'bad_request', httpStatus: 400, hint: 'h' }, '握手异常 400'],
                [{ ok: false, status: 'bad_request', hint: 'h' }, '握手异常'],
                [{ ok: false, status: 'timeout', hint: 'h' }, '连接超时'],
                [{ ok: false, status: 'unreachable', hint: 'h' }, '无法连接'],
                [{ ok: false, status: 'not_configured', missingFields: ['url'], hint: 'Fill in url' }, '待配置'],
                [{ ok: true, status: 'configured_local', hint: 'Runs on the host' }, '宿主机就绪'],
            ];
            const tree = await mount();
            try {
                for (const [over, label] of cases) {
                    probeMock.mockResolvedValue(probeResult(over));
                    await act(async () => { byTestId(tree, 'marketplace-probe-dingtalk-docs')[0].props.onPress({}); });
                    expect(textOf(byTestId(tree, 'marketplace-probe-pill-dingtalk-docs')[0])).toBe(label);
                    // Any non-healthy outcome carries a diagnostic hint.
                    expect(byTestId(tree, 'marketplace-probe-hint-dingtalk-docs')).toHaveLength(1);
                }
                probeMock.mockRejectedValue(new Error('network down'));
                await act(async () => { byTestId(tree, 'marketplace-probe-dingtalk-docs')[0].props.onPress({}); });
                expect(textOf(byTestId(tree, 'marketplace-probe-pill-dingtalk-docs')[0])).toBe('无法连接');
                expect(textOf(byTestId(tree, 'marketplace-probe-hint-dingtalk-docs')[0])).toBe('network down');
            } finally {
                await act(async () => tree.unmount());
                vi.unstubAllGlobals();
            }
        });

        it('offers one-click authorization when a probe says OAuth is required', async () => {
            probeMock.mockResolvedValue(probeResult({ ok: false, status: 'oauth_required', httpStatus: 401, hint: '需要授权' }));
            const start = vi.mocked(startMarketplaceItemOAuth);
            start.mockReset().mockRejectedValue(Object.assign(new Error('need client'), { status: 400, code: 'oauth_client_id_required' }));
            const tree = await mount();
            try {
                expect(byTestId(tree, 'marketplace-oauth-badge-dingtalk-docs')).toHaveLength(0);
                await act(async () => { byTestId(tree, 'marketplace-probe-dingtalk-docs')[0].props.onPress({}); });
                expect(textOf(byTestId(tree, 'marketplace-oauth-badge-dingtalk-docs')[0])).toBe('OAuth 待授权');
                // Said once: the badge stands in for the probe pill.
                expect(byTestId(tree, 'marketplace-probe-pill-dingtalk-docs')).toHaveLength(0);
                await act(async () => { byTestId(tree, 'marketplace-oauth-authorize-dingtalk-docs')[0].props.onPress({ stopPropagation() {} }); });
                expect(start).toHaveBeenCalledWith('dingtalk-docs', {});
                // A server without automatic registration asks for a client in the details.
                expect(byTestId(tree, 'marketplace-oauth-client-form')).toHaveLength(1);
            } finally {
                await act(async () => tree.unmount());
                vi.unstubAllGlobals();
            }
        });

        it('badges OAuth MCPs that are connected or declared, and leaves plain ones alone', async () => {
            const prevItems = mockMarketplaceState.data.items;
            const base: any = prevItems.find((i: any) => i.id === 'dingtalk-docs');
            const make = (id: string, over: object) => ({ ...base, id, name: id, nameEn: id, locked: false, lockReason: null, mcp: { serverName: id, transport: 'http', fields: [] }, ...over });
            const grant = (status: string, connected: boolean) => ({ supported: true, mode: 'auto', status, connected, hasRefreshToken: true });
            mockMarketplaceState.data.items = [...prevItems,
                make('oauth-on', { oauthStatus: grant('connected', true) }),
                make('oauth-declared', { oauthStatus: { ...grant('disconnected', false), mode: 'oauth2' } }),
                make('oauth-plain', { oauthStatus: grant('none', false) }),
            ] as any;
            const tree = await mount();
            try {
                expect(textOf(byTestId(tree, 'marketplace-oauth-badge-oauth-on')[0])).toBe('OAuth 已连接');
                expect(textOf(byTestId(tree, 'marketplace-oauth-badge-oauth-declared')[0])).toBe('OAuth 待授权');
                expect(byTestId(tree, 'marketplace-oauth-badge-oauth-plain')).toHaveLength(0);
                expect(byTestId(tree, 'marketplace-oauth-authorize-oauth-declared')).toHaveLength(0);
            } finally {
                mockMarketplaceState.data.items = prevItems;
                await act(async () => tree.unmount());
                vi.unstubAllGlobals();
            }
        });

        it('tests all enabled MCPs with at most 3 probes in flight', async () => {
            const prevItems = mockMarketplaceState.data.items;
            const extra = ['a', 'b', 'c', 'd'].map((k) => ({
                ...prevItems.find((i: any) => i.id === 'dingtalk-docs'),
                id: `extra-${k}`, name: `Extra ${k}`, nameEn: `Extra ${k}`, locked: false, lockReason: null,
                mcp: { serverName: `extra-${k}`, transport: 'http', fields: [] },
            }));
            mockMarketplaceState.data.items = [...prevItems, ...extra] as any;
            let inFlight = 0;
            let maxInFlight = 0;
            const resolvers: Array<() => void> = [];
            probeMock.mockImplementation((id: string) => new Promise((resolve) => {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                resolvers.push(() => { inFlight -= 1; resolve(probeResult({ itemId: id, toolsCount: 1 })); });
            }));
            const tree = await mount();
            try {
                await act(async () => { byTestId(tree, 'marketplace-probe-all-mcps')[0].props.onPress(); });
                expect(probeMock).toHaveBeenCalledTimes(3);
                expect(maxInFlight).toBe(3);
                // Drain: every release lets the next queued probe start.
                while (resolvers.length > 0) {
                    await act(async () => { resolvers.shift()!(); await Promise.resolve(); await Promise.resolve(); });
                }
                // 1 base server-probable enabled MCP (dingtalk-docs; local-mcp-chrome-bridge excluded) + 4 extras = 5.
                expect(probeMock).toHaveBeenCalledTimes(5);
                expect(maxInFlight).toBe(3);
                expect(new Set(probeMock.mock.calls.map((c) => c[0])).size).toBe(5);
                expect(probeMock.mock.calls.map((c) => c[0])).not.toContain('local-mcp-chrome-bridge');
                expect(textOf(byTestId(tree, 'marketplace-probe-pill-extra-d')[0])).toContain('已连通');
            } finally {
                mockMarketplaceState.data.items = prevItems;
                await act(async () => tree.unmount());
                vi.unstubAllGlobals();
            }
        });

        it('clears a stale probe result when that item\'s config is saved, and ignores a late response', async () => {
            probeMock.mockResolvedValue(probeResult({ ok: false, status: 'auth_failed', httpStatus: 401, hint: 'Expired token' }));
            const tree = await mount();
            try {
                await act(async () => { byTestId(tree, 'marketplace-probe-dingtalk-docs')[0].props.onPress({}); });
                expect(byTestId(tree, 'marketplace-probe-pill-dingtalk-docs')).toHaveLength(1);

                const item = mockMarketplaceState.data.items.find((i: any) => i.id === 'dingtalk-docs');
                await act(async () => { byTestId(tree, 'marketplace-card-dingtalk-docs')[0].findAllByType('Pressable')[0].props.onPress(); });
                await act(async () => { tree.root.findByType(MarketplaceDetailView).props.onConfigure(item); });
                await act(async () => { await tree.root.findByType(ItemConfigOverlay).props.onSaved(); });
                expect(byTestId(tree, 'marketplace-probe-pill-dingtalk-docs')).toHaveLength(0);
                expect(byTestId(tree, 'marketplace-probe-hint-dingtalk-docs')).toHaveLength(0);

                // A probe still in flight when the config is saved must not resurrect the old result.
                let release: (v: unknown) => void = () => {};
                probeMock.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
                await act(async () => { byTestId(tree, 'marketplace-probe-dingtalk-docs')[0].props.onPress({}); });
                await act(async () => { await tree.root.findByType(ItemConfigOverlay).props.onSaved(); });
                await act(async () => { release(probeResult({ ok: false, status: 'unreachable', hint: 'late' })); await Promise.resolve(); });
                expect(byTestId(tree, 'marketplace-probe-pill-dingtalk-docs')).toHaveLength(0);
            } finally {
                await act(async () => tree.unmount());
                vi.unstubAllGlobals();
            }
        });

        it('clears probe badges synchronously and discards late responses across account switches', async () => {
            let release: (v: unknown) => void = () => {};
            probeMock
                .mockResolvedValueOnce(probeResult({ toolsCount: 4 }))
                .mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
            const tree = await mount();
            try {
                await act(async () => { byTestId(tree, 'marketplace-probe-dingtalk-docs')[0].props.onPress({}); });
                expect(byTestId(tree, 'marketplace-probe-pill-dingtalk-docs')).toHaveLength(1);

                // Start a second probe under acct-a, then switch to acct-b via reactive store notification before it resolves.
                await act(async () => { byTestId(tree, 'marketplace-probe-dingtalk-docs')[0].props.onPress({}); });
                await act(async () => {
                    mockProfileState.current = { id: 'acct-b' };
                    notifyProfileListeners();
                });
                expect(byTestId(tree, 'marketplace-probe-pill-dingtalk-docs')).toHaveLength(0);

                // Late settlement from acct-a must NOT leak into acct-b.
                await act(async () => { release(probeResult({ ok: false, status: 'auth_failed', httpStatus: 401, hint: 'acct-a secret' })); await Promise.resolve(); });
                expect(byTestId(tree, 'marketplace-probe-pill-dingtalk-docs')).toHaveLength(0);
                expect(byTestId(tree, 'marketplace-probe-hint-dingtalk-docs')).toHaveLength(0);
            } finally {
                await act(async () => tree.unmount());
                vi.unstubAllGlobals();
            }
        });

        it('does not update state after unmount', async () => {
            let release: (v: unknown) => void = () => {};
            probeMock.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
            const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
            const tree = await mount();
            await act(async () => { byTestId(tree, 'marketplace-probe-dingtalk-docs')[0].props.onPress({}); });
            await act(async () => tree.unmount());
            await act(async () => { release(probeResult({})); await Promise.resolve(); });
            // Ignore the renderer's own deprecation notice; anything else (e.g. a state update on an unmounted component) is a failure.
            const relevant = errors.mock.calls.filter((c) => !String(c[0]).includes('react-test-renderer is deprecated'));
            expect(relevant).toEqual([]);
            errors.mockRestore();
            vi.unstubAllGlobals();
        });
    });
});

describe('MarketplacePane audience targeting', () => {
    const originalItems = mockMarketplaceState.data.items;
    const OPTIONS = {
        departments: [
            { corpId: 'c', deptId: 'root', name: 'Product', parentId: null, memberCount: 2 },
            { corpId: 'c', deptId: 'web', name: 'Web', parentId: 'root', memberCount: 1 },
        ],
        members: [
            { id: 'ann', username: 'ann', displayName: 'Ann', role: 'member', enabled: true, deptIds: ['root', 'web'], deptPath: 'Product / Web', topDeptName: 'Product' },
            { id: 'ben', username: 'ben', displayName: 'Ben', role: 'member', enabled: true, deptIds: ['root'], deptPath: 'Product', topDeptName: 'Product' },
            { id: 'cat', username: 'cat', displayName: 'Cat', role: 'member', enabled: true, deptIds: [], deptPath: null, topDeptName: null },
        ],
    };
    let tree: any;
    const one = (testID: string) => byTestId(tree, testID)[0];
    const press = (testID: string) => act(async () => { await one(testID).props.onPress(); });
    const open = async (patch: Record<string, unknown> = {}) => {
        mockMarketplaceState.data.items = originalItems.map((item: any) => (item.id === 'fetch' ? { ...item, ...patch } : item)) as any;
        await act(async () => { tree = create(React.createElement(MarketplacePane, {})); });
        await press('marketplace-admin-mode-toggle');
    };
    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        mockWindowWidth.current = 1024;
        mockProfileState.current = { id: 'acct-a' };
        for (const mock of [fetchAudienceOptionsMock, setAudienceMock, refreshMock]) mock.mockReset();
        fetchAudienceOptionsMock.mockResolvedValue(OPTIONS);
        setAudienceMock.mockResolvedValue({ revision: 5 });
        refreshMock.mockResolvedValue(undefined);
    });
    afterEach(async () => {
        await act(async () => tree.unmount());
        mockMarketplaceState.data.items = originalItems;
        vi.unstubAllGlobals();
    });

    it('labels the button from the stored audience, only where policy can be set', async () => {
        await open();
        // Servers without audiences send none: that is everyone.
        expect(textOf(one('marketplace-audience-fetch'))).toBe('全员');
        expect(one('marketplace-audience-local-mcp-chrome-bridge')).toBeUndefined();
        expect(fetchAudienceOptionsMock).not.toHaveBeenCalled();
        await act(async () => tree.unmount());
        await open({ audience: { mode: 'targeted', deptIds: ['web'], accountIds: ['ann', 'ben'], excludeAccountIds: [] } });
        expect(textOf(one('marketplace-audience-fetch'))).toBe('1 部门 · 2 人');
        await act(async () => tree.unmount());
        for (const patch of [{ coreLocked: true }, { scope: 'community' }]) {
            await open(patch);
            expect(one('marketplace-audience-fetch')).toBeUndefined();
            if (patch.coreLocked) await act(async () => tree.unmount());
        }
    });

    it('counts live, saves the chosen audience and asks for the options once', async () => {
        await open();
        await press('marketplace-audience-fetch');
        await press('marketplace-audience-mode-targeted');
        expect(textOf(one('marketplace-audience-preview'))).toBe('未选择任何部门或成员，当前不会对任何人自动生效');
        await press('marketplace-audience-dept-root');
        expect(textOf(one('marketplace-audience-preview'))).toBe('预计命中 2 位成员');
        // The department below is covered and cannot be switched off on its own.
        expect(one('marketplace-audience-dept-web').props).toMatchObject({ disabled: true, accessibilityState: { checked: true, disabled: true } });
        await press('marketplace-audience-include-cat');
        await press('marketplace-audience-exclude-ben');
        expect(textOf(one('marketplace-audience-preview'))).toBe('预计命中 2 位成员');
        await press('marketplace-audience-exclude-cat');
        expect(one('marketplace-audience-chips-accountIds')).toBeUndefined();
        expect(textOf(one('marketplace-audience-preview'))).toBe('预计命中 1 位成员');
        await press('marketplace-audience-save');
        expect(setAudienceMock).toHaveBeenCalledWith('fetch', { mode: 'targeted', deptIds: ['root'], accountIds: [], excludeAccountIds: ['ben', 'cat'] });
        expect(refreshMock).toHaveBeenLastCalledWith(true);
        expect(one('marketplace-audience-modal')).toBeUndefined();
        await press('marketplace-audience-fetch');
        expect(fetchAudienceOptionsMock).toHaveBeenCalledTimes(1);
        // The abandoned draft is not carried into the next opening.
        expect(one('marketplace-audience-mode-all').props.accessibilityState.checked).toBe(true);
    });

    it('filters departments and members together', async () => {
        await open({ audience: { mode: 'targeted', deptIds: [], accountIds: [], excludeAccountIds: [] } });
        await press('marketplace-audience-fetch');
        await act(async () => one('marketplace-audience-search').props.onChangeText('web'));
        expect([one('marketplace-audience-dept-root'), one('marketplace-audience-dept-web'), one('marketplace-audience-member-ann')].every(Boolean)).toBe(true);
        expect(one('marketplace-audience-member-cat')).toBeUndefined();
    });

    it('keeps the dialog and the choice when saving fails', async () => {
        setAudienceMock.mockRejectedValue(new Error('revision conflict'));
        await open();
        await press('marketplace-audience-fetch');
        await press('marketplace-audience-mode-targeted');
        await press('marketplace-audience-include-ann');
        await press('marketplace-audience-save');
        expect(textOf(one('marketplace-audience-error'))).toBe('revision conflict');
        expect(one('marketplace-audience-chip-ann')).toBeDefined();
    });

    it('explains a server without audiences, and offers a retry for other failures', async () => {
        fetchAudienceOptionsMock.mockRejectedValue(Object.assign(new Error('x'), { status: 404 }));
        await open();
        await press('marketplace-audience-fetch');
        expect(one('marketplace-audience-unsupported')).toBeDefined();
        expect(one('marketplace-audience-save').props.disabled).toBe(true);
        await press('marketplace-audience-cancel');
        fetchAudienceOptionsMock.mockRejectedValue(new Error('offline'));
        await press('marketplace-audience-fetch');
        await press('marketplace-audience-mode-targeted');
        expect(one('marketplace-audience-save').props.disabled).toBe(true);
        fetchAudienceOptionsMock.mockResolvedValue({ departments: [], members: [] });
        await press('marketplace-audience-retry');
        expect(one('marketplace-audience-no-departments')).toBeDefined();
    });

    it('does not show one account the directory another one loaded', async () => {
        await open({ audience: { mode: 'targeted', deptIds: [], accountIds: ['ann'], excludeAccountIds: [] } });
        await press('marketplace-audience-fetch');
        expect(textOf(one('marketplace-audience-chip-ann'))).toBe('Ann');
        await act(async () => { mockProfileState.current = { id: 'acct-b' }; notifyProfileListeners(); });
        expect(one('marketplace-audience-chip-ann')).toBeUndefined();
    });

    it('tells an admin why a targeted item is not active for them', async () => {
        const audience = { mode: 'targeted', deptIds: ['web'], accountIds: [], excludeAccountIds: [] };
        // As the server sends it: locked, because this account cannot switch it on.
        await open({ audience, audienceMatched: false, policy: 'required', locked: true, lockReason: null });
        expect(textOf(one('marketplace-audience-missed-fetch'))).toBe('按人群定向 · 当前账号未命中');
        // Never the tick or the wording of something that is locked on.
        expect(one('marketplace-locked-fetch')).toBeUndefined();
        await press('marketplace-lock-fetch');
        const detail = textOf(one('marketplace-detail-view'));
        expect(detail).toContain('对你未生效');
        expect(detail).not.toMatch(/已锁定开启|管理员统一启用/);
        await act(async () => tree.unmount());
        await open({ audience, audienceMatched: true });
        expect(one('marketplace-audience-missed-fetch')).toBeUndefined();
    });
});

describe('MarketplacePane pinned-context budget', () => {
    it('shows the usage caption from 75% and the warning banner once contexts exceed the limit', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        mockWindowWidth.current = 1024;
        const summary = mockMarketplaceState.data.summary as Record<string, unknown>;
        const original = { ...summary };
        const renderContextTab = async () => {
            let tree: any;
            await act(async () => {
                tree = create(React.createElement(MarketplacePane, {}));
            });
            await act(async () => {
                tree.root.findByProps({ testID: 'marketplace-tab-context' }).props.onPress();
            });
            return tree;
        };
        try {
            // Older servers: no budget fields, nothing new is drawn.
            let tree = await renderContextTab();
            expect(tree.root.findAllByProps({ testID: 'marketplace-context-budget-usage' })).toHaveLength(0);
            expect(tree.root.findAllByProps({ testID: 'marketplace-context-truncated-banner' })).toHaveLength(0);
            await act(async () => tree.unmount());

            Object.assign(summary, { contextCharsTotal: 50_000, contextCharsLimit: 64_000 });
            tree = await renderContextTab();
            expect(tree.root.findAllByProps({ testID: 'marketplace-context-budget-usage' })).toHaveLength(1);
            expect(tree.root.findAllByProps({ testID: 'marketplace-context-truncated-banner' })).toHaveLength(0);
            await act(async () => tree.unmount());

            Object.assign(summary, { contextCharsTotal: 70_000, contextCharsLimit: 64_000 });
            tree = await renderContextTab();
            expect(tree.root.findAllByProps({ testID: 'marketplace-context-truncated-banner' })).toHaveLength(1);
            expect(JSON.stringify(tree.toJSON())).toContain('lmc.contextBudget.truncatedTitle');
            await act(async () => tree.unmount());

            // Web: both reveals are grid collapsibles and the meter fill glides between values.
            mockPlatform.OS = 'web';
            tree = await renderContextTab();
            const reveals = tree.root.findAll((n: any) => n.type === 'View' && n.props.dataSet?.yulorCollapsible === 'true');
            expect(reveals.filter((n: any) => n.findAllByProps({ testID: 'marketplace-context-budget-usage' }).length > 0)).toHaveLength(1);
            expect(reveals.filter((n: any) => n.findAllByProps({ testID: 'marketplace-context-truncated-banner' }).length > 0)).toHaveLength(1);
            const fill = tree.root.findAll((n: any) => n.type === 'View' && n.props.dataSet?.yulorChecklistFill === 'true');
            expect(fill).toHaveLength(1);
            expect(fill[0].props.style.width).toBe('100%');
            await act(async () => tree.unmount());
        } finally {
            mockPlatform.OS = 'ios';
            for (const key of Object.keys(summary)) delete summary[key];
            Object.assign(summary, original);
        }
    });
});

describe('MarketplacePane skill-index contexts', () => {
    it('badges offloaded cards and offers the longest full one from the budget area', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        mockWindowWidth.current = 1024;
        const previous = mockMarketplaceState.data.items;
        const summary = mockMarketplaceState.data.summary as Record<string, unknown>;
        const original = { ...summary };
        const base: any = previous.find((i: any) => i.id === 'ctx-mysql-ddl-spec');
        const make = (id: string, patch: object, spec: object) => ({ ...base, id, name: id, nameEn: id, scope: 'personal', canEdit: true, editableItemId: id, editableScope: 'personal', context: { ...base.context, slug: id, ...spec }, ...patch });
        mockMarketplaceState.data.items = [
            ...previous,
            make('ctx-indexed', { estimatedTokens: 60, fullEstimatedTokens: 6000 }, { injectionMode: 'skill_index' }),
            make('ctx-long', { estimatedTokens: 5000 }, { content: 'x'.repeat(9000) }),
        ] as any;
        let tree: any;
        try {
            await act(async () => { tree = create(React.createElement(MarketplacePane, {})); });
            await act(async () => { tree.root.findByProps({ testID: 'marketplace-tab-context' }).props.onPress(); });
            expect(textOf(byTestId(tree, 'marketplace-context-offload-badge-ctx-indexed')[0])).toBe('索引外置 -99%');
            expect(byTestId(tree, 'marketplace-context-tokens-ctx-indexed')).toHaveLength(0);
            expect(byTestId(tree, 'marketplace-context-tokens-ctx-mysql-ddl-spec')).toHaveLength(1);
            expect(textOf(byTestId(tree, 'marketplace-budget-offload')[0])).toContain('ctx-long');
            await act(async () => { byTestId(tree, 'marketplace-budget-offload-action')[0].props.onPress({}); });
            expect(byTestId(tree, 'marketplace-edit-injection-trigger')).toHaveLength(1);
        } finally {
            await act(async () => tree.unmount());
            mockMarketplaceState.data.items = previous;
            for (const key of Object.keys(summary)) delete summary[key];
            Object.assign(summary, original);
            vi.unstubAllGlobals();
        }
    });
});

describe('MarketplacePane front page', () => {
    const base = { locked: false, lockReason: null, managedByAdmin: false, configured: true, missingRequiredFields: [], fields: [], coreLocked: false, category: 'engineering', icon: 'cube-outline', policy: 'optional', enabled: false, version: 1, updatedAt: 1 };
    const community = (id: string, patch: object = {}, meta: object = {}) => ({
        ...base, id, kind: 'skill', scope: 'community', name: `能力 ${id}`, nameEn: `Skill ${id}`, description: '说明', descriptionEn: 'About', skill: { slug: id }, commentable: true, commentCount: 0, latestCommentAt: null, ...patch,
        community: { status: 'published', authorAccountId: `a-${id}`, authorName: `作者 ${id}`, authorDepartment: null, isAuthor: false, sharedAt: 1, subscriberCount: 1, invocationCount: 1, likeCount: 0, likedByMe: false, promoted: false, ...meta },
    });
    const mount = async (props: object) => {
        let tree: any;
        await act(async () => { tree = create(React.createElement(MarketplacePane, props as any)); });
        return tree;
    };
    const has = (tree: any, testID: string) => tree.root.findAll((node: any) => typeof node.type === 'string' && node.props.testID === testID).length;

    it('opens on the plaza, sorts by discussion, and jumps from a card straight into its comments', async () => {
        const before = mockMarketplaceState.data.items;
        mockWindowWidth.current = 1024;
        mockMarketplaceState.data.items = [...before, community('quiet', {}, { invocationCount: 9 }), community('busy', { commentCount: 7, latestCommentAt: 9 })] as any;
        const tree = await mount({ initialTab: 'discover', layout: 'dialog' });
        for (const id of ['marketplace-discover', 'marketplace-vitality-discussions', 'marketplace-featured', 'marketplace-discussed-busy', 'marketplace-community-sort-discussed']) expect(has(tree, id), id).toBe(1);
        expect(has(tree, 'marketplace-installed-trigger')).toBe(1);
        const press = (testID: string) => act(async () => { tree.root.findAll((node: any) => node.type === 'Pressable' && node.props.testID === testID).at(-1).props.onPress(); });
        await press('marketplace-community-sort-discussed');
        const feed = tree.root.findByProps({ testID: 'marketplace-community-feed' }).findAll((node: any) => typeof node.type === 'string' && /^marketplace-card-(?!footer)/.test(node.props.testID ?? ''));
        expect(feed.map((node: any) => node.props.testID)).toEqual(['marketplace-card-busy', 'marketplace-card-quiet']);
        await press('marketplace-comments-btn-busy');
        expect(tree.root.findByType(MarketplaceDetailView).props).toMatchObject({ initialSection: 'comments', commentsEnabled: true });
        expect(tree.root.findAllByType('MarketplaceCommentsPanel')).toHaveLength(1);
        await act(async () => tree.unmount());
        mockMarketplaceState.data.items = before;
    });

    it.each([1024, 390])('keeps the same rows above and below the tabs on all five tabs at %ipx', async (width) => {
        mockWindowWidth.current = width;
        const tree = await mount({ initialTab: 'discover', layout: 'dialog' });
        const rows = () => {
            const controls = tree.root.findAll((node: any) => node.type === 'View' && node.props.testID === 'marketplace-scroll-controls')[0];
            const order = ['marketplace-compact-actions', 'marketplace-kind-tabs', 'marketplace-summary-bar', 'marketplace-installed-trigger'];
            const bar = controls.findAll((node: any) => node.type === 'View' && node.props.testID === 'marketplace-summary-bar')[0];
            return [controls.findAll((node: any) => typeof node.type === 'string' && order.includes(node.props.testID)).map((node: any) => node.props.testID), bar.props.style];
        };
        const first = rows();
        expect(first[0]).toEqual(width < 720
            ? ['marketplace-compact-actions', 'marketplace-installed-trigger', 'marketplace-kind-tabs', 'marketplace-summary-bar']
            : ['marketplace-kind-tabs', 'marketplace-summary-bar', 'marketplace-installed-trigger']);
        for (const kind of ['mcp', 'skill', 'workflow', 'context']) {
            await act(async () => { tree.root.findByProps({ testID: `marketplace-tab-${kind}` }).props.onPress(); });
            expect(rows(), kind).toEqual(first);
        }
        await act(async () => tree.unmount());
        mockWindowWidth.current = 1024;
    });

    it('keeps the list in place under the details, and goes back to it', async () => {
        const tree = await mount({});
        const list = () => tree.root.findAll((node: any) => node.type === 'View' && node.props.testID === 'marketplace-list')[0].props;
        await act(async () => { tree.root.findByProps({ testID: 'marketplace-card-fetch' }).findAllByType('Pressable')[0].props.onPress(); });
        expect(list()).toMatchObject({ pointerEvents: 'none', 'aria-hidden': true });
        expect(has(tree, 'marketplace-scroll-body')).toBe(1);
        await act(async () => { tree.root.findByProps({ testID: 'marketplace-detail-back' }).props.onPress(); });
        expect(has(tree, 'marketplace-detail-view')).toBe(0);
        expect(list().pointerEvents).toBe('auto');
        await act(async () => tree.unmount());
    });

    it('leaves every trace of discussion out when the switch is off, and still opens on MCPs by default', async () => {
        const before = mockMarketplaceState.data.items;
        mockMarketplaceState.data.items = [...before, community('busy', { commentCount: 7, latestCommentAt: 9 })] as any;
        commentsFlag.current = false;
        const tree = await mount({ initialTab: 'discover', initialItemId: 'busy' });
        for (const id of ['marketplace-vitality-discussions', 'marketplace-discussed', 'marketplace-comments-btn-busy', 'marketplace-community-sort-discussed', 'marketplace-detail-discussion']) expect(has(tree, id), id).toBe(0);
        expect(has(tree, 'marketplace-detail-view')).toBe(1);
        await act(async () => tree.unmount());
        commentsFlag.current = true;
        const plain = await mount({});
        expect(has(plain, 'marketplace-discover')).toBe(0);
        expect(has(plain, 'marketplace-kind-summary-strip')).toBe(1);
        await act(async () => plain.unmount());
        mockMarketplaceState.data.items = before;
    });
});
