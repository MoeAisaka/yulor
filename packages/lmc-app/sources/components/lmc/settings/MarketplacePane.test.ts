import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
    mockMarketplaceState,
    refreshMock,
    updateSubscriptionMock,
    modalConfirmMock,
    modalAlertMock,
} = vi.hoisted(() => ({
    mockMarketplaceState: {
        loaded: true,
        loading: false,
        error: null as string | null,
        data: {
            revision: 3,
            summary: {
                mcpActive: 3,
                mcpTotal: 10,
                skillActive: 2,
                skillTotal: 8,
                workflowActive: 1,
                workflowTotal: 5,
                contextActive: 1,
                contextTotal: 4,
            },
            items: [
                {
                    id: 'nowledge-mem',
                    kind: 'mcp' as const,
                    scope: 'builtin' as const,
                    name: 'Nowledge Mem (nmem)',
                    nameEn: 'Nowledge Mem (nmem)',
                    description: '默认内置个人记忆图谱',
                    descriptionEn: 'Built-in personal memory graph',
                    category: 'core' as const,
                    icon: 'library-outline',
                    enabled: true,
                    configured: true,
                    missingRequiredFields: [],
                    fields: [],
                    mcp: { serverName: 'nowledge-mem', transport: 'builtin' as const, fields: [] },
                    updatedAt: null,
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
                    enabled: false,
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
                    enabled: true,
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
                    enabled: true,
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
                    id: 'ctx-mysql-ddl-spec',
                    kind: 'context' as const,
                    scope: 'builtin' as const,
                    name: 'MySQL / DataWorks 建表 DDL 规范',
                    nameEn: 'MySQL / DataWorks DDL Spec',
                    description: 'InnoDB 极简索引与表结构评审规范',
                    descriptionEn: 'InnoDB minimal-index DDL guidelines',
                    category: 'engineering' as const,
                    icon: 'server-outline',
                    enabled: true,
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
    modalConfirmMock: vi.fn().mockResolvedValue(true),
    modalAlertMock: vi.fn(),
}));

vi.mock('react-native', () => ({
    View: 'View',
    ScrollView: 'ScrollView',
    TextInput: 'TextInput',
    Switch: 'Switch',
    ActivityIndicator: 'ActivityIndicator',
    Modal: 'RNModal',
    Platform: { OS: 'ios', select: (m: any) => m.ios ?? m.default },
    useWindowDimensions: () => ({ width: 1024, height: 800 }),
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
    storage: { getState: () => ({ currentViewingSessionId: 'sess-1' }) },
}));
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
    deletePersonalMarketplaceItem: vi.fn(),
    createPersonalMarketplaceItem: vi.fn(),
    renderMarketplaceWorkflow: vi.fn(),
}));

import { MarketplacePane } from './MarketplacePane';

describe('MarketplacePane (Personal Edition)', () => {
    beforeEach(() => {
        updateSubscriptionMock.mockClear();
        refreshMock.mockClear();
    });

    it('uses fixed 4-tab SegmentedTabs (MCP/Skills/Workflows/Contexts), removes admin policy UI, renders local discovered badges, and toggles items', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(MarketplacePane, {}));
        });

        // SegmentedTabs must expose strictly MCP / Skills / Workflows / Contexts
        const seg = tree.root.findByProps({ testID: 'marketplace-kind-tabs' });
        expect(seg.props.items.map((i: any) => i.value)).toEqual(['mcp', 'skill', 'workflow', 'context']);
        expect(seg.props.selected).toBe('mcp');

        // Personal Edition has no Admin Policy button or managed secrets strip
        expect(tree.root.findAllByProps({ testID: 'marketplace-admin-mode-toggle' })).toHaveLength(0);
        expect(tree.root.findAllByProps({ testID: 'marketplace-managed-secrets-strip' })).toHaveLength(0);

        // Built-in MCPs render toggleable Switches; local discovered items render Installed badge
        const nmemToggle = tree.root.findByProps({ testID: 'marketplace-toggle-nowledge-mem' });
        expect(nmemToggle.props.value).toBe(true);
        const fetchToggle = tree.root.findByProps({ testID: 'marketplace-toggle-fetch' });
        expect(fetchToggle.props.value).toBe(false);
        expect(tree.root.findAllByProps({ testID: 'marketplace-local-badge-local-mcp-chrome-bridge' })).toHaveLength(1);

        const allText = () => tree.root.findAllByType('Text').map((n: any) => n.children.join('')).join(' ');
        expect(allText()).toContain('Nowledge Mem (nmem)');
        expect(allText()).toContain('chrome-bridge');
        expect(allText()).toContain('本机已配好 · AGY');
        expect(allText()).toContain('本机发现');
        expect(allText()).not.toContain('策略管理');
        expect(allText()).not.toContain('需管理员授权');
        expect(allText()).not.toContain('管理员已托管');

        // Switch to Workflows tab and verify /daily-recap renders cleanly
        await act(async () => {
            seg.props.onSelect('workflow');
        });
        expect(allText()).toContain('/daily-recap');

        // Switch to Contexts tab and verify Pinned Context + token estimate renders cleanly
        await act(async () => {
            seg.props.onSelect('context');
        });
        expect(allText()).toContain('MySQL / DataWorks 建表 DDL 规范');
        expect(allText()).toContain('mysql-ddl-spec');
        expect(allText()).toContain('tokens');
        expect(tree.root.findAllByProps({ testID: 'marketplace-context-budget-strip' })).toHaveLength(1);
        expect(tree.root.findAllByProps({ testID: 'marketplace-context-tokens-ctx-mysql-ddl-spec' })).toHaveLength(1);

        // Switch back to MCP and test toggle
        await act(async () => {
            seg.props.onSelect('mcp');
        });
        const fetchToggleAgain = tree.root.findByProps({ testID: 'marketplace-toggle-fetch' });
        await act(async () => {
            await fetchToggleAgain.props.onValueChange(true);
        });
        expect(updateSubscriptionMock).toHaveBeenCalledWith('fetch', { enabled: true });

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });
});
