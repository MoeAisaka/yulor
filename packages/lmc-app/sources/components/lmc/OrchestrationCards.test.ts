import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    View: 'View',
    ActivityIndicator: 'ActivityIndicator',
    Platform: { OS: 'web', select: (m: Record<string, unknown>) => m.web ?? m.default },
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => {
    const theme = { dark: false, colors: { surface: '#fff', divider: '#ddd', text: '#111', textSecondary: '#666', groupped: { background: '#f5f5f5' } } };
    return {
        StyleSheet: { hairlineWidth: 1, create: (f: any) => (typeof f === 'function' ? f(theme) : f) },
        useUnistyles: () => ({ theme }),
    };
});
vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: ({ children, style, ...rest }: any) =>
        React.createElement('Pressable', { ...rest, style: typeof style === 'function' ? style({ pressed: false }) : style }, children),
}));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/constants/PersonalizationStyles', () => ({ conversationFontSize: () => 14, conversationLineHeight: () => 20 }));
vi.mock('@/components/markdown/MarkdownView', () => ({ MarkdownView: 'MarkdownView' }));
vi.mock('@/components/ProviderIcon', () => ({ ProviderIcon: 'ProviderIcon' }));
vi.mock('./SmoothCollapsible', () => ({
    SmoothChevron: 'SmoothChevron',
    SmoothCollapsible: ({ expanded, children, unmountWhenCollapsed }: any) => (expanded || !unmountWhenCollapsed ? React.createElement('Collapsible', { expanded }, children) : null),
}));
vi.mock('@/sync/storage', () => ({ useSession: () => null, useSessionMessages: () => ({ messages: [] }) }));
vi.mock('@/sync/sync', () => ({ sync: {} }));
vi.mock('@/sync/sessionArchive', () => ({ isSessionArchived: () => false }));
vi.mock('@/sync/ops', () => ({ sessionAbort: vi.fn() }));
vi.mock('@/sync/orchestrationTasks', () => ({ parseMail: () => null }));
vi.mock('@/utils/sessionUtils', () => ({ getSessionName: () => 'x' }));
vi.mock('@/utils/lmc/deviceEngineGroups', () => ({ engineKeyForSession: () => 'claude' }));
vi.mock('./inlineWorkerActivity', () => ({
    formatWorkerCompactToolCount: () => '', formatWorkerElapsed: () => '', formatWorkerLiveVoice: () => '',
    formatWorkerToolSummary: () => '', resolveWorkerDeskIdentity: () => ({}), sliceWorkerMessagesForTask: () => [],
}));
vi.mock('./hubWorkerCardIndex', () => ({ useWorkerCardInteractions: () => ({}) }));
vi.mock('@/utils/lmcRainbow', () => ({ installLmcRainbow: vi.fn() }));
vi.mock('./Toast', () => ({ showToast: vi.fn() }));
vi.mock('./StopCircleSquareIcon', () => ({ resolveStopButtonRed: () => '#f00', StopSquareGlyph: 'StopSquareGlyph' }));
vi.mock('./lmcColors', () => ({ lmcColors: () => ({ brand: '#06f', brandInk: '#06f', border: '#ddd' }) }));
vi.mock('./orchestrationTone', () => ({ orchestrationTone: () => ({ fg: '#080', bg: '#efe' }) }));
vi.mock('@/text', () => ({ t: (k: string) => k, isChineseLanguage: () => true }));

import { EnvelopeCard } from './OrchestrationCards';

const report = {
    kind: 'report' as const,
    id: 'task-1',
    attempt: 0,
    status: 'done' as const,
    fields: { summary: 'All checks pass\nsecond line', evidence: 'log' },
};

const host = (tree: any, id: string) => tree.root.findAllByType('Pressable').filter((n: any) => n.props.testID === id);
const style = (node: any) => (Array.isArray(node.props.style) ? Object.assign({}, ...node.props.style.filter(Boolean)) : node.props.style);

describe('CompactEnvelopeCard collapsed layout', () => {
    const mount = async () => {
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(EnvelopeCard, { envelope: report as any, direction: 'in', counterpartId: 'w1', counterpartLabel: 'Worker' }));
        });
        return tree;
    };

    it('wraps header and one-line summary in a single full-card Pressable with symmetric padding', async () => {
        const tree = await mount();
        const pressables = tree.root.findAllByType('Pressable');
        expect(pressables).toHaveLength(1);
        const card = host(tree, 'compact-envelope-collapsed')[0];
        expect(card.findAllByProps({ testID: 'compact-envelope-preview' }).length).toBeGreaterThan(0);
        const s = style(card);
        expect(s.paddingHorizontal).toBe(14);
        expect(s.paddingVertical).toBe(10);
        expect(s.gap).toBe(5);
        expect(card.props.accessibilityState).toMatchObject({ expanded: false });
        const preview = tree.root.findByProps({ testID: 'compact-envelope-preview' });
        expect(preview.props.children).toBe('All checks pass');
        expect(preview.props.numberOfLines).toBe(1);
        await act(async () => tree.unmount());
    });

    it('toggles open from anywhere on the card and keeps a header-only Pressable above the body when expanded', async () => {
        const tree = await mount();
        await act(async () => { host(tree, 'compact-envelope-collapsed')[0].props.onPress(); });
        expect(host(tree, 'compact-envelope-collapsed')).toHaveLength(0);
        expect(tree.root.findAllByProps({ testID: 'compact-envelope-preview' })).toHaveLength(0);
        const head = host(tree, 'compact-envelope-head')[0];
        expect(head.props.accessibilityState).toMatchObject({ expanded: true });
        expect(tree.root.findAllByType('MarkdownView').length).toBeGreaterThan(0);
        await act(async () => { head.props.onPress(); });
        expect(host(tree, 'compact-envelope-collapsed')).toHaveLength(1);
        await act(async () => tree.unmount());
    });
});
