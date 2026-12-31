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
vi.mock('@/sync/orchestrationTasks', async () => await vi.importActual('@/sync/orchestrationTasks'));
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

import { EnvelopeCard, MailBlock, interSessionDotColor } from './OrchestrationCards';

const report = {
    kind: 'report' as const,
    id: 'task-1',
    attempt: 0,
    status: 'done' as const,
    fields: { summary: 'All checks pass\nsecond line', evidence: 'log' },
};

const host = (tree: any, id: string) => tree.root.findAllByType('Pressable').filter((n: any) => n.props.testID === id);
const style = (node: any) => (Array.isArray(node.props.style) ? Object.assign({}, ...node.props.style.flat(Infinity).filter(Boolean)) : node.props.style);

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

const flatStyle = (node: any) => (Array.isArray(node.props.style) ? Object.assign({}, ...node.props.style.flat(Infinity).filter(Boolean)) : node.props.style ?? {});
const SIDE_STRIPE_KEYS = ['borderLeftWidth', 'borderLeftColor', 'borderStartWidth'];

describe('inter-session letter cards', () => {
    it('marks an incoming report with a single 6px round brand dot and neutral chrome, with no left stripe', async () => {
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(EnvelopeCard, { envelope: report as any, direction: 'in', counterpartId: 'w1', counterpartLabel: 'MacMini · Claude · 【编码】Yulor' }));
        });
        const dot = tree.root.findByProps({ testID: 'inter-session-dot' });
        expect(flatStyle(dot)).toMatchObject({ width: 6, height: 6, borderRadius: 999, backgroundColor: '#06f' });
        expect(tree.root.findAllByProps({ testID: 'inter-session-pill' })).toHaveLength(1);
        expect(tree.root.findAllByProps({ testID: 'inter-session-duty' })).toHaveLength(1);
        for (const node of tree.root.findAll((n: any) => n.type === 'View')) {
            for (const key of SIDE_STRIPE_KEYS) expect(flatStyle(node)[key]).toBeUndefined();
        }
        await act(async () => tree.unmount());
    });

    it('opens incoming hub tasks collapsed too', async () => {
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(EnvelopeCard, {
                envelope: { kind: 'task', id: 't-1', attempt: 1, fields: { goal: 'Ship it' } } as any,
                direction: 'in', counterpartId: 'h1', counterpartLabel: 'Hub',
            }));
        });
        expect(host(tree, 'compact-envelope-collapsed')).toHaveLength(1);
        expect(tree.root.findAllByType('MarkdownView')).toHaveLength(0);
        await act(async () => tree.unmount());
    });

    const mailText = (head: string, body: string) => `${head}\nThis is another agent session (abc123).\n\n${body}`;

    it.each([
        ['[from your hub · MacMini · Claude · 【产品】Yulor]', '#06f', 'lmc.orchestration.fromHub'],
        ['[from your worker · MacMini · Claude · 【编码】Yulor]', '#06f', 'lmc.orchestration.fromWorker'],
        ['[agent mail from MacBook · Codex · 【总控】Box]', '#666', 'lmc.orchestration.kindAgentMail'],
    ])('draws %s as a collapsed letter card with the right dot, a from-line and a toggle', async (head, dotColor, label) => {
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(MailBlock, { text: mailText(head, 'First line of the note\nMore detail') }));
        });
        expect(tree.root.findAllByProps({ testID: 'inter-session-from-line' })).toHaveLength(1);
        expect(flatStyle(tree.root.findByProps({ testID: 'inter-session-dot' })).backgroundColor).toBe(dotColor);
        const collapsed = host(tree, 'mail-card-collapsed');
        expect(collapsed).toHaveLength(1);
        expect(collapsed[0].props.accessibilityState).toMatchObject({ expanded: false });
        expect(JSON.stringify(tree.toJSON())).toContain(label);
        expect(tree.root.findByProps({ testID: 'mail-card-preview' }).props.children).toBe('First line of the note');
        expect(tree.root.findAllByType('MarkdownView')).toHaveLength(0);
        const card = tree.root.findByProps({ testID: 'inter-session-card' });
        for (const key of SIDE_STRIPE_KEYS) expect(flatStyle(card)[key]).toBeUndefined();

        await act(async () => { collapsed[0].props.onPress(); });
        const head2 = host(tree, 'mail-card-head');
        expect(head2[0].props.accessibilityState).toMatchObject({ expanded: true });
        expect(tree.root.findAllByType('MarkdownView')).toHaveLength(1);
        await act(async () => tree.unmount());
    });

    it('colours the dot by source: brand for hub/worker, neutral for peer mail and handoffs', () => {
        const theme = { colors: { textSecondary: '#666' } };
        expect(['workerReport', 'hubTask', 'agentMail', 'handoff'].map((kind) => interSessionDotColor(kind as any, theme, '#06f')))
            .toEqual(['#06f', '#06f', '#666', '#666']);
    });
});
