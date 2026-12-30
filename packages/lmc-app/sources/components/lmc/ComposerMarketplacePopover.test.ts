import React from 'react';
// @ts-expect-error react-test-renderer has no bundled types in this workspace
import { create, act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
    Pressable: 'Pressable',
    ScrollView: 'ScrollView',
    View: 'View',
    useWindowDimensions: () => ({ width: 1280, height: 800 }),
}));

vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: 'Pressable',
}));

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));

vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: true,
            colors: {
                text: '#fff',
                textSecondary: '#aaa',
                surface: '#111',
                divider: '#222',
            },
        },
    }),
}));

vi.mock('@/components/StyledText', () => ({
    Text: (props: any) => React.createElement('Text', props, props.children),
}));

vi.mock('@/constants/Typography', () => ({
    Typography: { default: () => ({}) },
}));

vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'zh-Hans',
    isChineseLanguage: () => true,
    t: (key: string) => (key === 'lmc.settings.marketplace' ? '能力市场' : key),
}));

vi.mock('./lmcColors', () => ({
    lmcColors: () => ({ brand: '#3b82f6', brandInk: '#3b82f6', subtle: '#222', rowSelected: '#333' }),
}));

vi.mock('./elevation', () => ({
    lmcElevation: () => ({}),
    lmcSurfaceBorder: () => ({}),
}));

const openMarketplaceMock = vi.hoisted(() => vi.fn());
vi.mock('./MarketplaceDialog', () => ({
    openMarketplace: openMarketplaceMock,
}));

vi.mock('./PersonalPcWorkspaceSkillsSection', () => ({ PersonalPcWorkspaceSkillsSection: () => null }));
vi.mock('./settings/MarketplaceOverlay', () => ({
    WorkflowRunOverlay: () => null,
}));

const market = vi.hoisted(() => ({ mcpRevision: null as string | null }));
vi.mock('@/sync/apiMarketplace', () => ({
    useMarketplaceStore: () => ({
        mcpRevision: market.mcpRevision,
        data: {
            revision: 5,
            isAdmin: true,
            items: [],
            managedSecrets: [],
            summary: { mcpActive: 13, mcpTotal: 16, skillActive: 37, skillTotal: 37, workflowActive: 1, workflowTotal: 5, contextActive: 2, contextTotal: 4, managedSecretCount: 0 },
        },
        refresh: vi.fn(),
    }),
    renderMarketplaceWorkflow: vi.fn(),
}));

import { ComposerMarketplacePill } from './ComposerMarketplacePopover';

describe('ComposerMarketplacePill', () => {
    it('renders icon-only button without count text and preserves tooltip + pending indicator dot', () => {
        let tree: any;
        act(() => {
            tree = create(React.createElement(ComposerMarketplacePill, {
                sessionSummary: {
                    revision: 3,
                    mcpCount: 13,
                    skillCount: 37,
                    workflowCount: 1,
                    contextCount: 2,
                    activeMcps: [],
                    activeSkills: [],
                    activeWorkflows: [],
                    activeContexts: [],
                },
                chipStyle: { width: 30, height: 30 },
            }));
        });
        const pill = tree.root.findByProps({ testID: 'composer-marketplace-pill' });
        expect(pill.props.accessibilityLabel).toContain('能力市场');
        expect(pill.props.accessibilityLabel).toContain('53');
        // This session's agent does not sync by itself, so nothing is promised.
        expect(pill.props.accessibilityLabel).toContain('有更新可同步');
        expect(pill.props.accessibilityLabel).not.toContain('刷新会话配置');
        expect(pill.props.accessibilityLabel).not.toContain('原地刷新');
        expect(pill.props.accessibilityLabel).not.toContain('，新会话生效');
        // No Text labels inside the button (icon-only!)
        expect(pill.findAllByType('Text')).toHaveLength(0);
        // Puzzle icon present
        expect(pill.findAllByType('Ionicons')).toHaveLength(1);
        expect(pill.findByType('Ionicons').props.name).toBe('extension-puzzle-outline');
        // Pending revision dot shown when server revision (5) > session revision (3)
        expect(pill.findAllByProps({ testID: 'composer-marketplace-pending-dot' })).toHaveLength(1);
    });

    it('marks only tool changes as pending once the agent follows along by itself', () => {
        const render = (appliedMcpRevision: string) => {
            let tree: any;
            act(() => {
                tree = create(React.createElement(ComposerMarketplacePill, {
                    // Behind on the overall revision: contexts or skills changed.
                    sessionSummary: { revision: 3, mcpCount: 1, skillCount: 0, workflowCount: 0, activeMcps: [], activeSkills: [], activeWorkflows: [] },
                    appliedMcpRevision,
                }));
            });
            const pill = tree.root.findByProps({ testID: 'composer-marketplace-pill' });
            const seen = { label: pill.props.accessibilityLabel as string, dots: pill.findAllByProps({ testID: 'composer-marketplace-pending-dot' }).length };
            act(() => tree.unmount());
            return seen;
        };
        market.mcpRevision = 'm2';
        expect(render('m2')).toMatchObject({ dots: 0 });
        expect(render('m1').dots).toBe(1);
        expect(render('m1').label).toContain('下一条消息前自动同步');
        market.mcpRevision = null;
    });
});
