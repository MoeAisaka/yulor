import * as React from 'react';
// @ts-expect-error react-test-renderer has no declarations in this workspace.
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const clipboardMocks = vi.hoisted(() => ({
    copyImage: vi.fn(async (_uri: string) => {}),
    showToast: vi.fn((_msg: string, _tone?: string) => {}),
    canCopy: true,
    width: 1280,
}));

vi.mock('react-native', () => {
    const ReactLib = require('react');
    const host = (name: string) => ReactLib.forwardRef(({ children, style, ...props }: any, _ref: unknown) =>
        ReactLib.createElement(name, { ...props, style: typeof style === 'function' ? style({ pressed: false }) : style }, children));
    const Image = Object.assign(host('Image'), { getSize: vi.fn((_uri: string, ok: (w: number, h: number) => void) => ok(800, 500)) });
    return {
        Animated: { Value: class { interpolate() { return 1; } }, View: host('AnimatedView'), timing: () => ({ start: () => {}, stop: () => {} }) },
        Image,
        KeyboardAvoidingView: host('KeyboardAvoidingView'),
        Modal: host('Modal'),
        Pressable: host('Pressable'),
        Text: host('RNText'),
        TouchableOpacity: host('TouchableOpacity'),
        TouchableWithoutFeedback: host('TouchableWithoutFeedback'),
        View: host('View'),
        Platform: { OS: 'web', select: (values: any) => values.web ?? values.default },
        useWindowDimensions: () => ({ width: clipboardMocks.width, height: 800 }),
        StyleSheet: { absoluteFillObject: {}, hairlineWidth: 1, create: (styles: unknown) => styles },
    };
});
vi.mock('react-native-gesture-handler', () => {
    const ReactLib = require('react');
    const chain = () => {
        const api: any = {};
        for (const fn of ['maxPointers', 'minDistance', 'numberOfTaps', 'maxDistance', 'runOnJS', 'onStart', 'onUpdate', 'onEnd']) {
            api[fn] = () => api;
        }
        return api;
    };
    return {
        Gesture: { Pan: chain, Pinch: chain, Tap: chain, Simultaneous: () => ({}), Exclusive: () => ({}) },
        GestureDetector: ({ children }: any) => ReactLib.createElement(ReactLib.Fragment, null, children),
        GestureHandlerRootView: ({ children, ...props }: any) => ReactLib.createElement('GestureHandlerRootView', props, children),
    };
});
vi.mock('react-native-unistyles', () => {
    const theme = { dark: false, colors: { text: '#111', textSecondary: '#666', surface: '#fff', divider: '#ddd' } };
    return {
        StyleSheet: { create: (styles: unknown) => (typeof styles === 'function' ? styles(theme) : styles) },
        useUnistyles: () => ({ theme }),
    };
});
vi.mock('react-native-safe-area-context', () => ({
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock('expo-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('expo-blur', () => ({ BlurView: 'BlurView' }));
vi.mock('expo-glass-effect', () => ({ GlassView: 'GlassView', isLiquidGlassAvailable: () => false }));
vi.mock('@/components/CommandPalette', () => ({ CommandPalette: () => null }));
vi.mock('@/components/CommandPalette/CommandPaletteModal', () => ({ CommandPaletteModal: ({ children }: any) => children }));
vi.mock('@/modal/components/WebAlertModal', () => ({ WebAlertModal: 'WebAlertModal' }));
vi.mock('@/modal/components/WebPromptModal', () => ({ WebPromptModal: 'WebPromptModal' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({ fontFamily: 'mono' }) } }));
vi.mock('@/hooks/usePersonalizationMotion', () => ({ usePersonalizationMotion: () => 'off' }));
vi.mock('@/sync/personalization', () => ({ motionDuration: () => 0 }));
vi.mock('@/components/AnimatedOverlay', () => ({ AnimatedBlurBackdrop: 'Backdrop' }));
vi.mock('@/components/lmc/HoverTooltip', () => ({ hideHoverTooltip: () => {}, showHoverTooltip: () => {}, updateHoverTooltipText: () => {} }));
vi.mock('@/components/lmc/onboardingPortal', () => ({ renderOnboardingOverlayPortal: (children: React.ReactNode) => children }));
vi.mock('@/components/lmc/Toast', () => ({ showToast: clipboardMocks.showToast }));
vi.mock('@/utils/lmc/webImageClipboard', () => ({
    useWebCopyableImageUri: (uri: string | null | undefined) => (uri?.startsWith('data:image/') ? 'blob:https://yulor.local/lightbox-1' : uri ?? null),
    canCopyImageToClipboard: () => clipboardMocks.canCopy,
    copyImageUriToClipboard: (uri: string) => clipboardMocks.copyImage(uri),
}));
vi.mock('@/text', () => ({ t: (key: string) => key }));

import { Modal } from '@/modal/ModalManager';
import { ModalProvider, useModal } from '@/modal/ModalProvider';
import { closeImagePreview, isImagePreviewOpen, openImagePreview } from './ImagePreviewModal';

let tree: any;
let modalCtx: ReturnType<typeof useModal> | null = null;

function ModalProbe() {
    modalCtx = useModal();
    return null;
}

const findHost = (testID: string) =>
    tree.root.findAll((node: any) => typeof node.type === 'string' && node.props?.testID === testID);

describe('ImagePreviewLayer stacking above ModalProvider', () => {
    beforeEach(() => {
        Modal.resetForTest();
        closeImagePreview();
        modalCtx = null;
    });

    afterEach(() => {
        act(() => { tree?.unmount(); });
        tree = null;
        closeImagePreview();
        Modal.resetForTest();
    });

    it('keeps an open dialog mounted underneath when opening and closing an image preview', () => {
        let mounts = 0;
        let unmounts = 0;
        function UnderlyingDialog({ onClose }: { onClose?: () => void }) {
            React.useEffect(() => {
                mounts += 1;
                return () => { unmounts += 1; };
            }, []);
            return React.createElement('View', { testID: 'underlying-dialog', onClose });
        }

        act(() => {
            tree = create(React.createElement(ModalProvider, null, React.createElement(ModalProbe)));
        });

        act(() => {
            Modal.show({ component: UnderlyingDialog, staticWebPresentation: true });
        });
        expect(mounts).toBe(1);
        expect(unmounts).toBe(0);
        expect(findHost('underlying-dialog')).toHaveLength(1);

        // Open image preview: must float on top without unmounting UnderlyingDialog.
        act(() => {
            openImagePreview('https://example.invalid/shot.png', 'Guide shot');
        });
        expect(isImagePreviewOpen()).toBe(true);
        expect(mounts).toBe(1);
        expect(unmounts).toBe(0);
        expect(findHost('underlying-dialog')).toHaveLength(1);
        expect(findHost('image-preview-layer')).toHaveLength(1);
        expect(findHost('image-preview')).toHaveLength(1);

        // Closing via backdrop dismisses only the image preview, keeping the underlying dialog untouched.
        const [backdrop] = findHost('image-preview-backdrop');
        act(() => {
            backdrop.props.onPress();
        });
        expect(isImagePreviewOpen()).toBe(false);
        expect(mounts).toBe(1);
        expect(unmounts).toBe(0);
        expect(findHost('underlying-dialog')).toHaveLength(1);
        expect(findHost('image-preview-layer')).toHaveLength(0);
    });

    it('dismissTopModal closes the floating image preview first before touching the dialog below', () => {
        function UnderlyingDialog() {
            return React.createElement('View', { testID: 'underlying-dialog' });
        }

        act(() => {
            tree = create(React.createElement(ModalProvider, null, React.createElement(ModalProbe)));
        });
        act(() => {
            Modal.show({ component: UnderlyingDialog });
            openImagePreview('https://example.invalid/a.png', 'Shot');
        });

        let dismissed = false;
        act(() => {
            dismissed = modalCtx!.dismissTopModal();
        });
        expect(dismissed).toBe(true);
        expect(isImagePreviewOpen()).toBe(false);
        expect(tree.root.findAllByProps({ testID: 'underlying-dialog' })).toHaveLength(1);

        // Second dismiss closes the underlying modal.
        act(() => {
            dismissed = modalCtx!.dismissTopModal();
        });
        expect(dismissed).toBe(true);
        expect(tree.root.findAllByProps({ testID: 'underlying-dialog' })).toHaveLength(0);
    });

    it('Modal.hideAll closes both the floating image preview and the dialog below', () => {
        function UnderlyingDialog() {
            return React.createElement('View', { testID: 'underlying-dialog' });
        }

        act(() => {
            tree = create(React.createElement(ModalProvider, null, React.createElement(ModalProbe)));
        });
        act(() => {
            Modal.show({ component: UnderlyingDialog });
            openImagePreview('https://example.invalid/b.png', 'Shot');
        });

        act(() => {
            Modal.hideAll();
        });
        expect(isImagePreviewOpen()).toBe(false);
        expect(tree.root.findAllByProps({ testID: 'underlying-dialog' })).toHaveLength(0);
    });

    it('Escape keydown + keyup closes only the floating preview and never triggers the underlying Modal keyup handler', () => {
        const listeners: Record<string, Array<{ fn: (e: any) => void; capture: boolean }>> = { keydown: [], keyup: [] };
        const prevWindow = (globalThis as any).window;
        const fakeWin = {
            addEventListener: (type: string, fn: (e: any) => void, capture = false) => {
                (listeners[type] ??= []).push({ fn, capture: Boolean(capture) });
            },
            removeEventListener: (type: string, fn: (e: any) => void, capture = false) => {
                listeners[type] = (listeners[type] ?? []).filter((l) => !(l.fn === fn && l.capture === Boolean(capture)));
            },
        };
        const dispatch = (type: 'keydown' | 'keyup', key: string) => {
            let stoppedImmediate = false;
            let stopped = false;
            const event = {
                key,
                preventDefault: vi.fn(),
                stopPropagation: () => { stopped = true; },
                stopImmediatePropagation: () => { stopped = true; stoppedImmediate = true; },
            };
            // Capture phase runs first on window, then bubble phase (simulating react-native-web ModalContent on document).
            for (const entry of [...(listeners[type] ?? [])].filter((l) => l.capture)) {
                entry.fn(event);
                if (stoppedImmediate) return event;
            }
            if (stopped) return event;
            for (const entry of [...(listeners[type] ?? [])].filter((l) => !l.capture)) {
                entry.fn(event);
                if (stoppedImmediate) return event;
            }
            return event;
        };

        (globalThis as any).window = fakeWin;
        try {
            const underlyingModalKeyUp = vi.fn();
            fakeWin.addEventListener('keyup', (e: any) => {
                if (e.key === 'Escape') underlyingModalKeyUp();
            }, false);

            function UnderlyingDialog() {
                return React.createElement('View', { testID: 'underlying-dialog' });
            }

            act(() => {
                tree = create(React.createElement(ModalProvider, null, React.createElement(ModalProbe)));
            });
            act(() => {
                Modal.show({ component: UnderlyingDialog, staticWebPresentation: true });
                openImagePreview('data:image/png;base64,AAAA', 'First', [
                    { uri: 'data:image/png;base64,AAAA', label: 'First' },
                    { uri: 'data:image/png;base64,BBBB', label: 'Second' },
                ]);
            });
            expect(isImagePreviewOpen()).toBe(true);

            act(() => { dispatch('keydown', 'ArrowRight'); });
            expect(JSON.stringify(tree.toJSON())).toContain('Second');
            act(() => { dispatch('keydown', 'ArrowLeft'); });
            expect(JSON.stringify(tree.toJSON())).toContain('First');
            // Press Escape: keydown closes preview, subsequent keyup is swallowed so underlying dialog stays open.
            act(() => { dispatch('keydown', 'Escape'); });
            expect(isImagePreviewOpen()).toBe(false);
            expect(findHost('underlying-dialog')).toHaveLength(1);

            act(() => { dispatch('keyup', 'Escape'); });
            expect(underlyingModalKeyUp).not.toHaveBeenCalled();
            expect(findHost('underlying-dialog')).toHaveLength(1);

            // Next Escape press after preview is gone MUST reach the underlying dialog normally.
            act(() => { dispatch('keydown', 'Escape'); });
            act(() => { dispatch('keyup', 'Escape'); });
            expect(underlyingModalKeyUp).toHaveBeenCalledTimes(1);
        } finally {
            (globalThis as any).window = prevWindow;
        }
    });

    it('renders a right-clickable blob img without pointerEvents:none and exposes a toolbar copy button', async () => {
        clipboardMocks.copyImage.mockClear();
        clipboardMocks.showToast.mockClear();
        act(() => {
            tree = create(React.createElement(ModalProvider, null, React.createElement(ModalProbe)));
        });
        act(() => {
            openImagePreview('data:image/png;base64,AAAA', 'Chart shot');
        });
        const imgs = tree.root.findAll((node: any) => node.type === 'img');
        expect(imgs).toHaveLength(1);
        expect(imgs[0].props.src).toBe('blob:https://yulor.local/lightbox-1');
        expect(imgs[0].props.style?.pointerEvents).toBeUndefined();

        const [copyBtn] = findHost('image-preview-copy');
        expect(copyBtn).toBeDefined();
        await act(async () => {
            copyBtn.props.onPress();
        });
        expect(clipboardMocks.copyImage).toHaveBeenCalledWith('data:image/png;base64,AAAA');
        expect(clipboardMocks.showToast).toHaveBeenCalledWith('markdown.tableImageCopied');
    });

    it.each([[320, 2], [360, 2], [320, 120], [390, 12]])('fits every button on a %ipx screen with %i pictures', (width, count) => {
        clipboardMocks.width = width;
        try {
            act(() => { tree = create(React.createElement(ModalProvider, null, React.createElement(ModalProbe))); });
            const pictures = Array.from({ length: count }, (_, i) => ({ uri: `https://example.invalid/${i}.png`, label: `Picture ${i}` }));
            act(() => { openImagePreview(pictures[count - 1].uri, pictures[count - 1].label, pictures); });
            const flat = (style: any): any => (Array.isArray(style) ? Object.assign({}, ...style.map(flat)) : style || {});
            const [toolbar] = findHost('image-preview-toolbar');
            const box = flat(toolbar.props.style);
            const buttons = toolbar.findAll((node: any) => node.type === 'Pressable');
            expect(buttons).toHaveLength(5);
            const [counter] = toolbar.findAll((node: any) => typeof node.type === 'string' && node.props.testID === 'image-preview-counter');
            const used = buttons.reduce((sum: number, node: any) => sum + flat(node.props.style).width, 0)
                + [counter.props.children].flat().join('').length * 8 + box.gap * 6 + box.paddingLeft + box.paddingRight;
            const [frame] = findHost('image-preview');
            expect(used).toBeLessThanOrEqual(flat(frame.props.style).width - 2);
            // Words are gone from the button but not for a screen reader.
            const [copy] = findHost('image-preview-copy');
            expect([copy.props.accessibilityLabel, copy.findAll((node: any) => node.type === 'RNText').length]).toEqual(['markdown.copyImage', 0]);
            act(() => { findHost('image-preview-close')[0].props.onPress(); });
            expect(isImagePreviewOpen()).toBe(false);
        } finally { clipboardMocks.width = 1280; }
    });

    it('keeps the words on the copy button where there is room', () => {
        act(() => { tree = create(React.createElement(ModalProvider, null, React.createElement(ModalProbe))); });
        act(() => { openImagePreview('https://example.invalid/a.png', 'A'); });
        expect(findHost('image-preview-copy')[0].findAll((node: any) => node.type === 'RNText')).toHaveLength(1);
    });

    it('opens the pressed copy when a picture stands in the gallery twice', () => {
        act(() => { tree = create(React.createElement(ModalProvider, null, React.createElement(ModalProbe))); });
        const same = { uri: 'https://example.invalid/same.png', label: 'Same' };
        const gallery = [same, { uri: 'https://example.invalid/b.png', label: 'B' }, same];
        const counter = () => [findHost('image-preview-counter')[0].props.children].flat().join('');
        act(() => { openImagePreview(same.uri, same.label, gallery, 2); });
        expect(counter()).toBe('3/3');
        act(() => { openImagePreview(same.uri, same.label, gallery, 0); });
        expect(counter()).toBe('1/3');
        act(() => { openImagePreview(same.uri, same.label, gallery, -1); });
        expect(findHost('image-preview-counter')).toHaveLength(0);
    });
});
