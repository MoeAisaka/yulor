import * as React from 'react';
// @ts-expect-error react-test-renderer has no declarations in this workspace.
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ theme: { dark: false, colors: {}, personalization: { textScale: 1, lineScale: 1 } } as any, openUrl: vi.fn(), exported: null as null | (() => any) }));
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
vi.mock('@/text', () => ({ t: (key: string) => key, getCurrentLanguage: () => 'en', isChineseLanguage: () => false }));
vi.mock('@/utils/lmc/sessionFileActions', () => ({ chooseSessionFile: vi.fn() }));
vi.mock('@/utils/lmc/openFileReference', () => ({ openFileReference: vi.fn() }));
vi.mock('@/utils/openExternalUrl', () => ({ openExternalUrl: env.openUrl }));
vi.mock('@/utils/readSessionResource', () => ({ readSessionResource: vi.fn() }));
vi.mock('@/hooks/useMarkdownImage', () => ({ useMarkdownImage: () => ({ status: 'ready' }) }));
vi.mock('../ImagePreviewModal', () => ({ openImagePreview: vi.fn() }));
vi.mock('./tableCopy', () => ({ canCopyImage: () => true }));
vi.mock('./useQuoteActions', () => ({ useQuoteActions: (_source: unknown, _enabled: boolean, renderCard: () => any) => { env.exported = renderCard; return { items: [], shown: false }; } }));
vi.mock('../lmc/Toast', () => ({ showToast: vi.fn() }));
vi.mock('@/utils/lmc/savedFileLink', () => ({ currentSavedFileId: () => null }));
vi.mock('@/components/SavedFileDialog', () => ({ openSavedFile: vi.fn() }));
vi.mock('@/components/SavedFileCard', () => ({ SavedFileCard: 'SavedFileCard' }));

import { ChatSearchActiveRowContext, ChatSearchQueryContext } from '../ChatSearchHighlightContext';
import { MarkdownView } from './MarkdownView';

const h = React.createElement as any;
let tree: any;
const inSearch = (query: string, active: boolean, child: any) => h(ChatSearchQueryContext.Provider, { value: query }, h(ChatSearchActiveRowContext.Provider, { value: active }, child));
const render = (markdown: string, query: string, { active = false, ...props }: any = {}) => {
    const element = inSearch(query, active, h(MarkdownView, { markdown, ...props }));
    act(() => { if (tree) tree.update(element); else tree = create(element); });
};
const isHit = (node: any) => node.type === 'RNText' && Boolean(node.props.dataSet?.lmcSearchHit);
const hits = () => tree.root.findAll(isHit).map((node: any) => node.children.join(''));
const textOf = (node: any): string => (typeof node === 'string' ? node : node.children.map(textOf).join(''));

beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); env.theme.dark = false; });
afterEach(() => { act(() => tree?.unmount()); tree = undefined; vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe('search matches in a message', () => {
    it.each([
        ['paragraph', 'find key here', ['key']],
        ['heading', '## The Key', ['Key']],
        ['list', '- key one\n- two key', ['key', 'key']],
        ['numbered list', '1. key one\n2. two', ['key']],
        ['table', '| key | b |\n|---|---|\n| a | KEY |', ['key', 'KEY']],
        ['quote', '> key', ['key']],
        ['callout', '> [!NOTE] Key title\n> the key', ['Key', 'key']],
        ['inline code', 'use `my.key` now', ['key']],
        ['code block', '```ts\nconst key = 1;\n```', ['key']],
        ['options', '<options>\n<option>Pick key</option>\n</options>', ['key']],
        ['image caption', '![key art](https://example.com/a.png)', ['key']],
    ])('marks a %s', (_name, markdown, expected) => {
        render(markdown, 'key');
        expect(hits()).toEqual(expected);
        const marked = textOf(tree.root);
        render(markdown, '');
        expect(hits()).toEqual([]);
        // Marks add and drop no text, so copying is unchanged.
        expect(marked).toBe(textOf(tree.root));
    });

    it('follows a match across formatting and syntax tokens', () => {
        render('run **npm** `install`', 'npm install');
        expect(hits().join('')).toBe('npm install');
        render('```ts\nfoo.bar(1)\n```', 'foo.bar');
        expect(hits().join('')).toBe('foo.bar');
    });

    it('sets the active row apart in both themes', () => {
        const look = (active: boolean, dark: boolean) => {
            env.theme.dark = dark;
            act(() => { tree?.unmount(); }); tree = undefined;
            render('key', 'key', { active });
            const { dataSet, style, selectable } = tree.root.find(isHit).props;
            expect(selectable).toBe(true);
            return [dataSet.lmcSearchHit, style.backgroundColor, style.color];
        };
        expect(look(false, false)).toEqual(['match', 'rgba(250, 204, 21, 0.38)', undefined]);
        expect(look(false, true)).toEqual(['match', 'rgba(250, 204, 21, 0.28)', undefined]);
        expect(look(true, false)).toEqual(['active', '#FBBF24', '#111827']);
        expect(look(true, true)).toEqual(['active', '#F59E0B', '#111827']);
    });

    it('keeps links, tones and formulas working', () => {
        render('[the key](https://example.com) and <span data-tone="danger">key</span> $key$', 'key');
        const link = tree.root.find((node: any) => node.type === 'Text' && node.props.accessibilityRole === 'link');
        expect(link.findAll(isHit)).toHaveLength(1);
        act(() => link.props.onClick());
        expect(env.openUrl).toHaveBeenCalledWith('https://example.com');
        const toned = tree.root.find((node: any) => node.type === 'Text' && JSON.stringify(node.props.style ?? null).includes('toneDanger'));
        expect(toned.findAll(isHit)).toHaveLength(1);
        expect(tree.root.findByType('MathInline').props.content).toBe('key');
        expect(hits()).toEqual(['key', 'key']);
    });

    it('never marks an exported picture', () => {
        const markdown = 'key\n\n> [!NOTE] key\n> key\n\n```ts\nkey\n```';
        render(markdown, 'key', { active: true });
        expect(hits()).toHaveLength(4);
        // The quote card is drawn a second time, inside the transcript, for its own picture.
        const card = env.exported!();
        render(markdown, 'key', { active: true, imageExport: true });
        expect(hits()).toEqual([]);
        act(() => tree.update(inSearch('key', true, card)));
        expect(textOf(tree.root)).toContain('key');
        expect(hits()).toEqual([]);
    });
});
