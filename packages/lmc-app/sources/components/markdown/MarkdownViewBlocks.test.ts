import * as React from 'react';
// @ts-expect-error react-test-renderer has no declarations in this workspace.
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ theme: { dark: false, colors: {}, personalization: { textScale: 1, lineScale: 1 } } as any, openUrl: vi.fn(), exported: null as null | (() => any), quote: { items: [] as any[], shown: false, touch: false } }));
vi.mock('react-native', () => ({ ActivityIndicator: 'ActivityIndicator', Image: 'Image', View: 'View', Text: 'RNText', Platform: { OS: 'web' } }));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: { create: () => new Proxy({}, { get: (_target, name) => ({ styleName: name }) }) },
    useUnistyles: () => ({ theme: env.theme }),
}));
vi.mock('react-native-gesture-handler', () => ({ Gesture: {}, GestureDetector: 'GestureDetector' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('expo-router', () => ({ useRouter: () => ({}) }));
vi.mock('expo-clipboard', () => ({}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('../StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { mono: () => ({ fontFamily: 'mono' }), default: () => ({}) } }));
vi.mock('../HorizontalScrollView', () => ({ HorizontalScrollView: 'HorizontalScrollView' }));
vi.mock('@/components/lmc/SmoothCollapsible', () => ({ SmoothChevron: 'SmoothChevron', SmoothCollapsible: 'SmoothCollapsible' }));
vi.mock('@/modal', () => ({ Modal: {} }));
vi.mock('@/sync/storage', () => ({ useSetting: () => false }));
vi.mock('@/sync/persistence', () => ({ storeTempText: vi.fn() }));
vi.mock('./MermaidRenderer', () => ({ MermaidRenderer: 'Mermaid' }));
vi.mock('./MathRenderer', () => ({ MathBlock: 'MathBlock', MathInline: 'MathInline' }));
vi.mock('./InteractiveBlock', () => ({ InteractiveBlock: 'InteractiveBlock' }));
vi.mock('./MarketplaceRecommendCard', () => ({ MarketplaceRecommendCard: 'MarketplaceRecommendCard' }));
const language = vi.hoisted(() => ({ zh: false }));
vi.mock('@/text', () => ({ t: (key: string) => key, getCurrentLanguage: () => 'en', isChineseLanguage: () => language.zh }));
vi.mock('@/utils/lmc/sessionFileActions', () => ({ chooseSessionFile: vi.fn() }));
vi.mock('@/utils/lmc/openFileReference', () => ({ openFileReference: vi.fn() }));
vi.mock('@/utils/openExternalUrl', () => ({ openExternalUrl: env.openUrl }));
vi.mock('@/utils/readSessionResource', () => ({ readSessionResource: vi.fn() }));
vi.mock('@/hooks/useMarkdownImage', () => ({ useMarkdownImage: () => ({ status: 'ready' }) }));
vi.mock('../ImagePreviewModal', () => ({ openImagePreview: vi.fn() }));
vi.mock('./tableCopy', () => ({ canCopyImage: () => true }));
vi.mock('./MarkdownViewTableOverlay', () => ({
    tableOverlayCopy: () => ({ expand: 'Expand' }),
    MarkdownViewTableOverlay: (props: any) => require('react').createElement('TableOverlay', props, props.children(900)),
}));
vi.mock('./useQuoteActions', () => ({ useQuoteActions: (_source: unknown, _enabled: boolean, renderCard: () => any) => { env.exported = renderCard; return env.quote; } }));
vi.mock('../lmc/Toast', () => ({ showToast: vi.fn() }));
vi.mock('@/utils/lmc/savedFileLink', () => ({ currentSavedFileId: () => null }));
vi.mock('@/components/SavedFileDialog', () => ({ openSavedFile: vi.fn() }));
vi.mock('@/components/SavedFileCard', () => ({ SavedFileCard: 'SavedFileCard' }));

import { MarkdownView } from './MarkdownView';

let tree: any;
const render = (markdown: string) => act(() => { tree = create(React.createElement(MarkdownView as any, { markdown })); });
const host = (testID: string) => tree.root.findAll((n: any) => n.props?.testID === testID && typeof n.type === 'string');
const textOf = (node: any): string => (typeof node === 'string' ? node : node.children.map(textOf).join(''));
const press = (node: any) => act(() => { node.props.onPress(); });

beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); language.zh = false; });
afterEach(() => { act(() => tree?.unmount()); tree = undefined; vi.unstubAllGlobals(); });

describe('code blocks', () => {
    it('labels a block without a language as plain text, in both languages', () => {
        render('```\nhello\n```');
        expect(textOf(tree.root)).toContain('Plain text');
        expect(tree.root.findAll((n: any) => n.type === 'Ionicons' && n.props.name === 'code-slash-outline')).toHaveLength(1);
        act(() => tree.unmount());
        language.zh = true;
        render('```\nhello\n```');
        expect(textOf(tree.root)).toContain('纯文本');
    });

    it('keeps the language name when there is one', () => {
        render('```ts\nconst a = 1;\n```');
        expect(textOf(tree.root)).toContain('ts');
        expect(textOf(tree.root)).not.toContain('Plain text');
    });

    it('scrolls sideways until wrapping is turned on', () => {
        render('```\nhello\n```');
        expect(host('markdown-code-wrapped')).toHaveLength(0);
        expect(tree.root.findAll((n: any) => n.type === 'HorizontalScrollView')).toHaveLength(1);
        press(host('markdown-code-wrap')[0]);
        expect(host('markdown-code-wrapped')).toHaveLength(1);
        expect(tree.root.findAll((n: any) => n.type === 'HorizontalScrollView')).toHaveLength(0);
        expect(host('markdown-code-wrap')[0].props.accessibilityState).toEqual({ selected: true });
    });
});

describe('quote copy bar', () => {
    const items = ['Copy plain text', 'Copy rich text', 'Copy Markdown', 'Copy as image'].map((label) => ({ key: label, label, state: null, run: () => {} }));
    const resize = (width: number) => act(() => {
        tree.root.findAll((n: any) => n.type === 'View' && n.props.onLayout && n.props.dataSet?.lmcQuoteWrap)[0].props.onLayout({ nativeEvent: { layout: { width } } });
    });
    afterEach(() => { env.quote = { items: [], shown: false, touch: false }; });

    it('lays four actions out as a flush two by two grid on touch', () => {
        env.quote = { items, shown: true, touch: true };
        render('> quoted');
        expect(host('copy-action-grid')).toHaveLength(1);
        expect(host('copy-action-grid')[0].props.style.styleName).toBe('tableActionsGrid');
    });

    it('keeps one row on a wide pointer screen and turns into the grid in a narrow column', () => {
        env.quote = { items, shown: true, touch: false };
        render('> quoted');
        resize(720);
        expect(host('copy-action-bar')).toHaveLength(1);
        resize(360);
        expect(host('copy-action-grid')).toHaveLength(1);
    });

    it('renders AI draft meta-caption as a non-selectable header on screen and omits it from exported card image', () => {
        render('> **可直接发给同事的钉钉文案**\n>\n> 看来信息没对齐上。');
        const caption = host('quote-meta-caption');
        expect(caption).toHaveLength(1);
        expect(textOf(caption[0])).toBe('可直接发给同事的钉钉文案');
        expect(caption[0].findByType('Text').props.selectable).toBe(false);
        expect(textOf(tree.root)).toContain('看来信息没对齐上。');

        // Image export renders only the clean body without the meta-caption.
        expect(env.exported).toBeTruthy();
        let exportedTree: any;
        act(() => { exportedTree = create(env.exported!()); });
        expect(textOf(exportedTree.root)).toContain('看来信息没对齐上。');
        expect(textOf(exportedTree.root)).not.toContain('可直接发给同事的钉钉文案');
        act(() => exportedTree.unmount());
    });
});

describe('marketplace recommendations and community safety boundaries', () => {
    const renderProps = (props: Record<string, unknown>) => act(() => { tree = create(React.createElement(MarkdownView as any, props)); });

    it('defaults allowRecommendations to false, renders when explicitly enabled, and blocks nested blocks when disabled', () => {
        const md = [
            '```yulor-recommend',
            '{"items":[{"id":"datawork-agent","reason":"离线数仓查数"}]}',
            '```',
        ].join('\n');
        // Default off: non-chat previews (Skill details, shared files, community posts) never render cards.
        renderProps({ markdown: md });
        expect(tree.root.findAll((n: any) => n.type === 'MarketplaceRecommendCard')).toHaveLength(0);
        act(() => tree.unmount());

        // Assistant chat opts in explicitly.
        renderProps({ markdown: md, allowRecommendations: true });
        const cards = tree.root.findAll((n: any) => n.type === 'MarketplaceRecommendCard');
        expect(cards).toHaveLength(1);
        expect(cards[0].props.items).toEqual([{ id: 'datawork-agent', reason: '离线数仓查数' }]);
        act(() => tree.unmount());

        const nestedMd = [
            '> ```yulor-recommend',
            '> {"items":[{"id":"datawork-agent"}]}',
            '> ```',
            '',
            '<details><summary>More</summary>',
            '',
            '```lmc-ui',
            '<div>panel</div>',
            '```',
            '',
            '```yulor-recommend',
            '{"items":[{"id":"datawork-agent"}]}',
            '```',
            '</details>',
        ].join('\n');
        // Positive control: nested blocks render when explicitly allowed.
        renderProps({ markdown: nestedMd, allowRecommendations: true, allowInteractive: true });
        expect(tree.root.findAll((n: any) => n.type === 'MarketplaceRecommendCard')).toHaveLength(2);
        expect(tree.root.findAll((n: any) => n.type === 'InteractiveBlock')).toHaveLength(1);
        act(() => tree.unmount());

        // Negative control: disabling blocks them recursively inside quotes and details.
        renderProps({ markdown: nestedMd, allowRecommendations: false, allowInteractive: false });
        expect(tree.root.findAll((n: any) => n.type === 'MarketplaceRecommendCard')).toHaveLength(0);
        expect(tree.root.findAll((n: any) => n.type === 'InteractiveBlock')).toHaveLength(0);
    });
});
