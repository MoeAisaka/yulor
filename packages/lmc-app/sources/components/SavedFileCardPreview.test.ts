import * as React from 'react';
// @ts-expect-error react-test-renderer has no declarations in this workspace.
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({
    hub: vi.fn((_file: any): any => null),
    load: vi.fn(),
    lightbox: vi.fn(),
    open: vi.fn(),
    copyImage: vi.fn(async (_uri: string) => {}),
    canCopyImage: true,
    size: null as null | [number, number],
}));

vi.mock('react-native', () => ({
    Image: Object.assign(() => null, {
        getSize: (_uri: string, done: (width: number, height: number) => void, fail: () => void) => (env.size ? done(...env.size) : fail()),
    }),
    Modal: 'Modal',
    View: 'View',
    Platform: { OS: 'web' },
    StyleSheet: { absoluteFill: {} },
    useWindowDimensions: () => ({ width: 1280, height: 800 }),
}));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: { dark: false, colors: { divider: 'silver', surface: 'white', surfaceHigh: 'gainsboro', text: 'black', textSecondary: 'gray' } } }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/ui/BusySlot', () => ({ BusySlot: 'BusySlot' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/SavedFileDialog', () => ({ openSavedFile: env.open }));
vi.mock('@/components/lmc/DownloadToMachineDialog', () => ({ openDownloadToMachineDialog: vi.fn() }));
vi.mock('@/components/lmc/Toast', () => ({ showToast: vi.fn() }));
vi.mock('@/utils/lmc/openSavedFileQuickActions', () => ({
    copySavedFileLink: vi.fn(), downloadSavedFileDirect: vi.fn(), isSafeBrowserTabFile: () => false, openSavedFileInBrowserTab: vi.fn(),
}));
vi.mock('@/components/FileIcon', () => ({ FileIcon: 'FileIcon' }));
vi.mock('@/components/lmc/elevation', () => ({ lmcElevation: () => ({}), lmcSurfaceBorder: () => ({}) }));
vi.mock('@/components/lmc/PopoverPresence', () => ({ popoverMotionDataSet: () => ({}), usePopoverPresence: () => ({ mounted: false, phase: 'closed' }) }));
vi.mock('@/text', () => ({ t: (key: string, params?: { name?: string }) => (params?.name ? `${key}:${params.name}` : key), isChineseLanguage: () => false }));
vi.mock('@/components/lmc/resourceHub/useSavedFileHubAction', () => ({ useSavedFileHubAction: env.hub }));
vi.mock('@/utils/markdownImage', () => ({ loadSavedFileImage: env.load }));
vi.mock('@/components/ImagePreviewModal', () => ({ openImagePreview: env.lightbox }));
vi.mock('@/utils/lmc/webImageClipboard', () => ({
    useWebCopyableImageUri: (uri: string | null | undefined) => (uri?.startsWith('data:image/') ? 'blob:https://yulor.local/mock-1' : uri ?? null),
    canCopyImageToClipboard: () => env.canCopyImage,
    copyImageUriToClipboard: (uri: string) => env.copyImage(uri),
}));

import { SavedFileCard } from './SavedFileCard';

let tree: any;
const mount = async (props: Record<string, unknown>) => {
    await act(async () => { tree = create(React.createElement(SavedFileCard as any, { id: 'f1', size: 2048, ...props })); });
};
const preview = () => tree.root.findAll((n: any) => n.type === 'Pressable' && n.props.testID === 'saved-file-preview-f1');
const picture = () => preview()[0].findAll((n: any) => n.type === 'img')[0];
const copyButton = () => tree.root.findAll((n: any) => n.type === 'Pressable' && n.props.testID === 'saved-file-copy-image-f1');

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    env.size = [1600, 900];
    env.load.mockResolvedValue('data:image/png;base64,AAAA');
});
afterEach(() => {
    act(() => tree?.unmount());
    tree = undefined;
    vi.unstubAllGlobals();
});

describe('SavedFileCard image preview', () => {
    it('shows the whole picture above the file row as a web blob img with a sibling copy button', async () => {
        await mount({ name: 'shot.png' });
        expect(env.load).toHaveBeenCalledWith('f1');
        expect(preview()).toHaveLength(1);
        // Contained at its own shape via native <img> + blob: URI so right-click Copy Image works natively.
        expect(picture().props.style).toMatchObject({ width: '100%', aspectRatio: String(1600 / 900), maxHeight: 340, objectFit: 'contain' });
        expect(picture().props.src).toBe('blob:https://yulor.local/mock-1');
        // One bordered card holds the picture, sibling hover copy button, and the file row with its split open pill.
        const card = preview()[0].parent;
        expect(card.props.style).toMatchObject({ borderWidth: 1, borderRadius: 12, overflow: 'hidden' });
        for (const id of ['saved-file-main-f1', 'saved-file-open-f1', 'saved-file-menu-toggle-f1']) {
            expect(card.findAll((n: any) => n.type === 'Pressable' && n.props.testID === id)).toHaveLength(1);
        }
        // Sibling hover copy button sits outside the preview Pressable (never nested inside another Pressable).
        expect(preview()[0].findAll((n: any) => n.type === 'Pressable')).toHaveLength(1);
        expect(copyButton()).toHaveLength(1);
        await act(async () => { copyButton()[0].props.onPress(); });
        expect(env.copyImage).toHaveBeenCalledWith('data:image/png;base64,AAAA');
    });

    it('keeps the picture shorter inside a reply and opens the lightbox on press', async () => {
        await mount({ name: 'shot.png', inline: true });
        expect(picture().props.style.maxHeight).toBe(280);
        act(() => preview()[0].props.onPress());
        expect(env.lightbox).toHaveBeenCalledWith('data:image/png;base64,AAAA', 'shot.png');
        expect(env.open).not.toHaveBeenCalled();
    });

    it('stays a compact file card for other files, while loading, and when the picture cannot be read', async () => {
        await mount({ name: 'report.pdf' });
        expect(env.load).not.toHaveBeenCalled();
        expect(preview()).toHaveLength(0);
        act(() => tree.unmount());

        env.load.mockReturnValue(new Promise(() => {}));
        await mount({ name: 'shot.png' });
        expect(preview()).toHaveLength(0);
        expect(tree.root.findAll((n: any) => n.type === 'Pressable' && n.props.testID === 'saved-file-main-f1')).toHaveLength(1);
        act(() => tree.unmount());

        env.load.mockRejectedValue(new Error('gone'));
        await mount({ name: 'shot.png' });
        expect(preview()).toHaveLength(0);
        act(() => tree.unmount());

        // A picture that decodes badly in the browser falls back the same way.
        env.load.mockResolvedValue('data:image/png;base64,BBBB');
        await mount({ name: 'shot.png' });
        expect(preview()).toHaveLength(1);
        act(() => picture().props.onError());
        expect(preview()).toHaveLength(0);
    });

    it('uses a neutral shape until the picture reports its size', async () => {
        env.size = null;
        await mount({ name: 'shot.png' });
        expect(picture().props.style.aspectRatio).toBe(String(16 / 9));
    });
});

describe('SavedFileCard resource hub action', () => {
    const button = () => tree.root.findAll((n: any) => n.type === 'Pressable' && n.props.testID === 'saved-file-resource-hub-f1');

    it('shows nothing unless the page can be published from this chat', async () => {
        await mount({ name: 'report.html', sessionId: 's1', messageId: 'm1' });
        expect(env.hub).toHaveBeenCalledWith({ id: 'f1', name: 'report.html', size: 2048, sessionId: 's1', messageId: 'm1' });
        expect(button()).toHaveLength(0);
    });

    it('publishes, or updates what is published, from a button beside the open pill', async () => {
        const open = vi.fn();
        env.hub.mockReturnValue({ published: false, label: 'publish', open });
        await mount({ name: 'report.html', sessionId: 's1' });
        expect(button()[0].props.accessibilityLabel).toBe('publish');
        expect(button()[0].findAll((n: any) => n.type === 'Ionicons')[0].props.name).toBe('cloud-upload-outline');
        act(() => button()[0].props.onPress());
        expect(open).toHaveBeenCalledTimes(1);
        expect(env.open).not.toHaveBeenCalled();
        act(() => tree.unmount());
        env.hub.mockReturnValue({ published: true, label: 'update', open });
        await mount({ name: 'report.html', sessionId: 's1' });
        expect(button()[0].findAll((n: any) => n.type === 'Ionicons')[0].props.name).toBe('cloud-done-outline');
        env.hub.mockReturnValue(null);
    });
});
