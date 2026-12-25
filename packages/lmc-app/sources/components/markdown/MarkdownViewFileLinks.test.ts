import * as React from 'react';
// @ts-expect-error react-test-renderer has no declarations in this workspace.
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({
    theme: { dark: false, colors: { divider: '#eee', surface: '#fff', text: '#111', textSecondary: '#666' }, personalization: { textScale: 1, lineScale: 1 } } as any,
    chooseFile: vi.fn(),
    openRef: vi.fn(),
    openUrl: vi.fn(),
    toast: vi.fn(),
    clipboardWrite: vi.fn(async () => {}),
    windowOpen: vi.fn(),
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
vi.mock('@/utils/lmc/savedFileLink', () => ({ currentSavedFileId: () => null }));
vi.mock('@/components/SavedFileDialog', () => ({ openSavedFile: vi.fn() }));
vi.mock('@/components/SavedFileCard', () => ({ SavedFileCard: 'SavedFileCard' }));
vi.mock('@/utils/isTauri', () => ({ isTauri: () => false }));

import { MarkdownView } from './MarkdownView';
import { setStageOpenerBridge } from '@/components/lmc/stageOpenerBridge';

let tree: any;
const render = (markdown: string, sessionId = 's1') => act(() => {
    tree = create(React.createElement(MarkdownView as any, { markdown, sessionId }));
});
const findLink = () => tree.root.findAll((n: any) => n.props?.dataSet?.lmcLink === 'true')[0];

beforeEach(() => {
    vi.clearAllMocks();
    setStageOpenerBridge(null);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', {
        innerWidth: 1280,
        innerHeight: 800,
        location: { origin: 'https://yulor.test' },
        open: env.windowOpen,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
    });
    vi.stubGlobal('navigator', { platform: 'MacIntel', clipboard: { writeText: env.clipboardWrite } });
});

afterEach(() => {
    setStageOpenerBridge(null);
    act(() => tree?.unmount());
    tree = undefined;
    vi.unstubAllGlobals();
});

describe('MarkdownView HTML & workspace file links', () => {
    it('opens HTML file links straight into the active right-side stage on desktop left-click', () => {
        const opened: string[] = [];
        setStageOpenerBridge((p) => opened.push(p), 's1');
        render('浏览器打开：[index.html](file:///repo/workbench-v2/index.html)');

        const link = findLink();
        act(() => { link.props.onClick({ button: 0 }); });

        expect(opened).toEqual(['workbench-v2/index.html']);
        expect(env.chooseFile).not.toHaveBeenCalled();
    });

    it('opens a new preview tab on Cmd+click or middle-click', () => {
        render('浏览器打开：[index.html](file:///repo/workbench-v2/index.html)');
        const link = findLink();
        act(() => { link.props.onClick({ button: 0, metaKey: true, preventDefault: vi.fn(), stopPropagation: vi.fn() }); });

        expect(env.windowOpen).toHaveBeenCalledTimes(1);
        const [url, target, features] = env.windowOpen.mock.calls[0];
        expect(url).toMatch(/^https:\/\/yulor\.test\/session\/s1\/file\?path=.+&mode=preview&standalone=1$/);
        expect(target).toBe('_blank');
        expect(features).toBe('noopener,noreferrer');
    });

    it('opens the right-click context menu with stage preview, new tab, and copy preview link', async () => {
        const opened: string[] = [];
        setStageOpenerBridge((p) => opened.push(p), 's1');
        render('浏览器打开：[index.html](file:///repo/workbench-v2/index.html)');
        const link = findLink();

        act(() => {
            link.props.onContextMenu({ clientX: 240, clientY: 180, preventDefault: vi.fn(), stopPropagation: vi.fn() });
        });

        const menu = tree.root.findByProps({ testID: 'file-link-context-menu' });
        expect(menu).toBeTruthy();

        const newTabBtn = tree.root.findByProps({ testID: 'file-link-menu-new-tab' });
        act(() => { newTabBtn.props.onPress(); });
        expect(env.windowOpen).toHaveBeenCalledTimes(1);

        // Re-open menu and trigger copy preview link
        act(() => {
            link.props.onContextMenu({ clientX: 240, clientY: 180, preventDefault: vi.fn(), stopPropagation: vi.fn() });
        });
        const copyBtn = tree.root.findByProps({ testID: 'file-link-menu-copy-preview-link' });
        await act(async () => { copyBtn.props.onPress(); });
        expect(env.clipboardWrite).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/yulor\.test\/session\/s1\/file\?path=.+&mode=preview&standalone=1$/));
    });
});
