import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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
    refreshSessionCliMock,
} = vi.hoisted(() => ({
    mockWindowWidth: { current: 1024 },
    mockSessionsState: { current: {} as Record<string, any> },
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
}));

vi.mock('react-native', () => ({
    View: 'View',
    ScrollView: 'ScrollView',
    TextInput: 'TextInput',
    Switch: 'Switch',
    ActivityIndicator: 'ActivityIndicator',
    Modal: 'RNModal',
    StyleSheet: { hairlineWidth: 1 },
    Platform: { OS: 'ios', select: (m: any) => m.ios ?? m.default },
    useWindowDimensions: () => ({ width: mockWindowWidth.current, height: 800 }),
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
vi.mock('@/modal', () => ({ Modal: { confirm: modalConfirmMock, alert: modalAlertMock } }));
vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'zh-Hans',
    isChineseLanguage: () => true,
    t: (k: string) => k,
}));
vi.mock('@/sync/storage', () => ({
    storage: { getState: () => ({ currentViewingSessionId: 'sess-1', sessions: mockSessionsState.current }) },
}));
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
vi.mock('@/sync/apiMarketplace', () => ({
    useMarketplaceStore: () => ({ ...mockMarketplaceState, refresh: refreshMock }),
    estimateContextTokens: (c?: string) => (c?.trim() ? Math.max(1, Math.ceil(c.trim().length / 2)) : 0),
    updateMarketplaceSubscription: updateSubscriptionMock,
    setAdminMarketplacePolicy: setAdminPolicyMock,
    deletePersonalMarketplaceItem: vi.fn(),
    deleteAdminMarketplaceItem: vi.fn(),
    createPersonalMarketplaceItem: vi.fn(),
    createAdminMarketplaceItem: vi.fn(),
    renderMarketplaceWorkflow: vi.fn(),
}));

import { MarketplacePane } from './MarketplacePane';

describe('MarketplacePane', () => {
    beforeEach(() => {
        mockWindowWidth.current = 1024;
        updateSubscriptionMock.mockClear();
        setAdminPolicyMock.mockClear();
        refreshMock.mockClear();
    });

    it('renders installed Squircle rail, 4 lightweight underline category tabs, progressive-disclosure detail & secrets overlays, and toggles optional items', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(MarketplacePane, {}));
        });

        // Installed icon rail + 4 underline category tabs (mcp / skill / workflow / context) + unified summary strip
        expect(tree.root.findAllByProps({ testID: 'marketplace-installed-rail' })).toHaveLength(1);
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

        // Progressive disclosure: tapping a row opens the unified ItemDetailOverlay with status metadata
        const dingtalkRow = tree.root.findByProps({ testID: 'marketplace-card-dingtalk-docs' }).findByType('Pressable');
        await act(async () => {
            dingtalkRow.props.onPress();
        });
        expect(tree.root.findAllByType('View').filter((n: any) => n.props.testID === 'marketplace-detail-overlay')).toHaveLength(1);
        expect(allText()).toContain('密钥已由管理员托管');

        // Clicking a local-discovered row shows host source details inside the detail overlay
        const localRow = tree.root.findByProps({ testID: 'marketplace-card-local-mcp-chrome-bridge' }).findByType('Pressable');
        await act(async () => {
            localRow.props.onPress();
        });
        expect(allText()).toContain('本机已配好 · AGY');
        expect(allText()).toContain('仅宿主机本机');

        // Clicking an admin-grant-locked item shows the admin-grant explanation
        const desktopRow = tree.root.findByProps({ testID: 'marketplace-card-yulor-desktop' }).findByType('Pressable');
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
        expect(allText()).toContain('刷新会话配置');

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
        expect(tree.root.findByProps({ testID: 'marketplace-detail-policy-default_on' })).toBeTruthy();

        const fetchPolicyBar = tree.root.findByProps({ testID: 'marketplace-policy-bar-fetch' });
        expect(fetchPolicyBar.props.style.flexWrap).toBe('nowrap');
        expect(fetchPolicyBar.props.style.height).toBe(28);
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

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('guides in-place session refresh instead of new session and invokes refreshSessionCli on one-click banner', async () => {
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
        expect(allText).toContain('刷新会话配置');
        expect(allText).toContain('会话右上角 ··· → 刷新会话配置');
        expect(allText).not.toContain('修改后点击会话右上角 ··· → 刷新会话配置 即可生效');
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
});
