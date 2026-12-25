import * as React from 'react';
// @ts-expect-error react-test-renderer has no declarations in this workspace.
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({
    theme: { dark: false, colors: { divider: 'silver', surface: 'white', text: 'black', textSecondary: 'gray' }, personalization: { textScale: 1, lineScale: 1 } } as any,
    chooseFile: vi.fn(),
    openRef: vi.fn(),
    openUrl: vi.fn(),
    toast: vi.fn(),
    clipboardWrite: vi.fn(async () => {}),
    windowOpen: vi.fn(),
    openSaved: vi.fn(),
}));

vi.mock('react-native', () => ({ ActivityIndicator: 'ActivityIndicator', Image: 'Image', View: 'View', Text: 'RNText', Platform: { OS: 'web' } }));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: { create: () => new Proxy({}, { get: (_target, name) => ({ styleName: name }) }) },
    useUnistyles: () => ({ theme: env.theme }),
}));
vi.mock('react-native-gesture-handler', () => ({ Gesture: {}, GestureDetector: 'GestureDetector' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('expo-router', () => ({ useRouter: () => ({}) }));
vi.mock('expo-clipboard', () => ({ setStringAsync: env.clipboardWrite }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('../StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { mono: () => ({ fontFamily: 'mono' }), default: () => ({}) } }));
vi.mock('../HorizontalScrollView', () => ({ HorizontalScrollView: 'HorizontalScrollView' }));
vi.mock('@/components/lmc/SmoothCollapsible', () => ({ SmoothChevron: 'SmoothChevron', SmoothCollapsible: 'SmoothCollapsible' }));
vi.mock('@/modal', () => ({ Modal: {} }));
vi.mock('@/sync/storage', () => ({
    useSetting: () => false,
    storage: { getState: () => ({ sessions: { s1: { metadata: { path: '/repo' } } } }) },
}));
vi.mock('@/sync/persistence', () => ({ storeTempText: vi.fn() }));
vi.mock('./MermaidRenderer', () => ({ MermaidRenderer: 'Mermaid' }));
vi.mock('./MathRenderer', () => ({ MathBlock: 'MathBlock', MathInline: 'MathInline' }));
vi.mock('./InteractiveBlock', () => ({ InteractiveBlock: 'InteractiveBlock' }));
vi.mock('./MarketplaceRecommendCard', () => ({ MarketplaceRecommendCard: 'MarketplaceRecommendCard' }));
vi.mock('@/text', () => ({ t: (key: string) => key, getCurrentLanguage: () => 'zh-Hans', isChineseLanguage: () => true }));
vi.mock('@/utils/lmc/sessionFileActions', () => ({ chooseSessionFile: env.chooseFile }));
vi.mock('@/utils/lmc/openFileReference', () => ({ openFileReference: env.openRef }));
vi.mock('@/utils/openExternalUrl', () => ({ openExternalUrl: env.openUrl }));
vi.mock('@/utils/readSessionResource', () => ({ readSessionResource: vi.fn() }));
vi.mock('@/hooks/useMarkdownImage', () => ({ useMarkdownImage: () => ({ status: 'ready' }) }));
vi.mock('../ImagePreviewModal', () => ({ openImagePreview: vi.fn() }));
vi.mock('./tableCopy', () => ({ canCopyImage: () => true }));
vi.mock('./MarkdownViewTableOverlay', () => ({
    tableOverlayCopy: () => ({ expand: 'Expand' }),
    MarkdownViewTableOverlay: (props: any) => require('react').createElement('TableOverlay', props, props.children(900)),
}));
vi.mock('./useQuoteActions', () => ({ useQuoteActions: () => ({ items: [], shown: false }) }));
vi.mock('../lmc/Toast', () => ({ showToast: env.toast }));
vi.mock('@/components/SavedFileDialog', () => ({ openSavedFile: env.openSaved }));
vi.mock('@/components/SavedFileCard', () => ({ SavedFileCard: 'SavedFileCard' }));
vi.mock('@/utils/isTauri', () => ({ isTauri: () => false }));

import { MarkdownView } from './MarkdownView';
import type { SavedFileMeta } from '@/utils/lmc/turnSavedFiles';

const PDF = '11111111-1111-4111-8111-111111111111';
const PNG = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';
const files = new Map<string, SavedFileMeta>([
    [PDF, { id: PDF, name: 'report.pdf', size: 2048, messageId: 'tool-1' }],
    [PNG, { id: PNG, name: 'shot.png', size: 4096, messageId: 'tool-2' }],
]);

let tree: any;
const render = (markdown: string, savedFiles: ReadonlyMap<string, SavedFileMeta> | null = files) => act(() => {
    tree = create(React.createElement(MarkdownView as any, { markdown, sessionId: 's1', savedFiles }));
});
const cards = () => tree.root.findAllByType('SavedFileCard');
const quietRefs = () => tree.root.findAll((n: any) => n.props?.dataSet?.lmcSavedFileRef === 'true');
const loudLinks = () => tree.root.findAll((n: any) => n.props?.dataSet?.lmcLink === 'true');
const paragraphs = () => tree.root.findAll((n: any) => n.props?.dataSet?.lmcBlock === 'paragraph');

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 800, location: { origin: 'https://yulor.test' }, open: env.windowOpen, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('navigator', { platform: 'MacIntel', clipboard: { writeText: env.clipboardWrite } });
});

afterEach(() => {
    act(() => tree?.unmount());
    tree = undefined;
    vi.unstubAllGlobals();
});

describe('MarkdownView published files (one card, in place)', () => {
    it('turns a line that is only a link to a published file into that file\'s card', () => {
        render(`Here it is:\n\n[report.pdf](/saved-files/${PDF})\n\nDone.`);
        expect(cards()).toHaveLength(1);
        expect(cards()[0].props).toMatchObject({ inline: true, id: PDF, name: 'report.pdf', size: 2048 });
        // The bare link line is gone: the card stands in for it.
        expect(paragraphs()).toHaveLength(2);
        expect(quietRefs()).toHaveLength(0);
        expect(loudLinks()).toHaveLength(0);
    });

    it('keeps a file named inside a sentence as a quiet reference and draws its card once below', () => {
        render(`I saved [the report](/saved-files/${PDF}) for you.`);
        expect(cards().map((n: any) => n.props.id)).toEqual([PDF]);
        expect(quietRefs()).toHaveLength(1);
        expect(loudLinks()).toHaveLength(0);
        expect(quietRefs()[0].props.style).toContainEqual({ styleName: 'savedFileRef' });
        expect(quietRefs()[0].props.style).not.toContainEqual({ styleName: 'link' });
        act(() => { quietRefs()[0].props.onClick({ button: 0 }); });
        expect(env.openSaved).toHaveBeenCalledWith(PDF);
    });

    it('shows one card for a file named three times in one message', () => {
        render([
            `See [report.pdf](/saved-files/${PDF}) first.`,
            '',
            `- [report.pdf](/saved-files/${PDF})`,
            `- again: [report.pdf](/saved-files/${PDF})`,
            '',
            `[report.pdf](/saved-files/${PDF})`,
        ].join('\n'));
        expect(cards()).toHaveLength(1);
        // Later mentions stay readable as quiet references; none is a loud link.
        expect(quietRefs().length).toBeGreaterThanOrEqual(2);
        expect(loudLinks()).toHaveLength(0);
    });

    it('draws an image file as its card, never as a second picture', () => {
        render(`![shot](/saved-files/${PNG})\n\n- [shot.png](/saved-files/${PNG})\n\n[shot.png](/saved-files/${PNG})`);
        expect(cards().map((n: any) => n.props.id)).toEqual([PNG]);
        expect(tree.root.findAllByType('Image')).toHaveLength(0);
    });

    it('replaces a bare link in a list row with the card and keeps the other rows', () => {
        render(`- [report.pdf](/saved-files/${PDF})\n- [shot.png](/saved-files/${PNG})\n- plain row`);
        expect(cards().map((n: any) => n.props.id)).toEqual([PDF, PNG]);
        expect(quietRefs()).toHaveLength(0);
        expect(tree.root.findAll((n: any) => n.props?.dataSet?.lmcListItem === 'true')).toHaveLength(3);
    });

    it('shares one ledger with quotes nested in the same message', () => {
        render(`[report.pdf](/saved-files/${PDF})\n\n> As noted in [report.pdf](/saved-files/${PDF}).`);
        expect(cards()).toHaveLength(1);
    });

    it('leaves links alone when the message has no published files, and for files it does not own', () => {
        render(`I saved [the report](/saved-files/${PDF}) for you.`, null);
        expect(cards()).toHaveLength(0);
        expect(quietRefs()).toHaveLength(0);
        expect(loudLinks()).toHaveLength(1);
        act(() => tree.unmount());
        render(`An older file: [notes](/saved-files/${OTHER}).`);
        expect(cards()).toHaveLength(0);
        expect(loudLinks()).toHaveLength(1);
    });

    it('keeps the card on the same block across re-renders', () => {
        render(`I saved [the report](/saved-files/${PDF}) for you.\n\n[report.pdf](/saved-files/${PDF})`);
        expect(cards()).toHaveLength(1);
        act(() => { tree.update(React.createElement(MarkdownView as any, { markdown: `I saved [the report](/saved-files/${PDF}) for you.\n\n[report.pdf](/saved-files/${PDF})`, sessionId: 's1', savedFiles: files })); });
        expect(cards()).toHaveLength(1);
    });
});
