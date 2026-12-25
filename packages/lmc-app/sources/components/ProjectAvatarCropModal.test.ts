import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import renderer, { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    Platform: { OS: 'web', select: (spec: Record<string, unknown>) => spec.web ?? spec.default },
    useWindowDimensions: () => ({ width: 800, height: 800 }),
    View: (props: Record<string, unknown>) => React.createElement('View', props, props.children as React.ReactNode),
    StyleSheet: {
        absoluteFillObject: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
        hairlineWidth: 1,
    },
}));

vi.mock('expo-image', () => ({
    Image: (props: Record<string, unknown>) => React.createElement('Image', props),
}));

vi.mock('react-native-gesture-handler', () => ({
    GestureDetector: ({ children }: { children?: React.ReactNode }) => React.createElement('GestureDetector', null, children),
    Gesture: {
        Pan: () => ({ maxPointers: () => ({ onStart: () => ({ onUpdate: () => ({}) }) }) }),
        Pinch: () => ({ onStart: () => ({ onUpdate: () => ({}) }) }),
        Simultaneous: () => ({}),
    },
}));

vi.mock('react-native-reanimated', () => ({
    default: {
        View: (props: Record<string, unknown>) => React.createElement('AnimatedView', props, props.children as React.ReactNode),
    },
    useSharedValue: (initial: number) => React.useRef({ value: initial }).current,
    useAnimatedStyle: (fn: () => unknown) => fn(),
}));

vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                surface: '#FFFFFF',
                text: '#111111',
                textSecondary: '#666666',
                textDestructive: '#DC2626',
                shadow: { color: '#000000' },
            },
        },
    }),
    StyleSheet: {
        create: (factory: (theme: any) => Record<string, unknown>) => factory({
            dark: false,
            colors: {
                surface: '#FFFFFF',
                text: '#111111',
                textSecondary: '#666666',
                textDestructive: '#DC2626',
                shadow: { color: '#000000' },
            },
        }),
        absoluteFillObject: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
    },
}));

vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: ({ children, style, ...rest }: any) => React.createElement(
        'Pressable',
        { ...rest, style: typeof style === 'function' ? style({ pressed: false }) : style },
        children,
    ),
}));

vi.mock('@/components/ui/BusySlot', () => ({
    BusySlot: ({ children }: { children?: React.ReactNode }) => React.createElement('BusySlot', null, children),
}));

vi.mock('@/components/StyledText', () => ({
    Text: (props: Record<string, unknown>) => React.createElement('Text', props, props.children as React.ReactNode),
}));

vi.mock('@/constants/Typography', () => ({
    Typography: { default: () => ({}) },
}));

vi.mock('@/text', () => ({
    t: (key: string) => key,
}));

vi.mock('@/utils/projectAvatarImage', () => ({
    createAvatarBlobUrlReleaser: () => vi.fn(),
}));

import { ProjectAvatarCropModal } from './ProjectAvatarCropModal';

describe('ProjectAvatarCropModal web pointer panning', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('pans with mouse pointer drag, uses pointer capture, ignores right click, and computes shifted CropRect on save', async () => {
        const onSave = vi.fn().mockResolvedValue(undefined);
        const onClose = vi.fn();
        let tree: any;
        await act(async () => {
            tree = renderer.create(React.createElement(ProjectAvatarCropModal, {
                asset: { uri: 'blob:avatar-wide', width: 720, height: 360 },
                onSave,
                onClose,
            }));
        });

        const frame = () => tree.root.find((n: any) => n.props?.testID === 'project-avatar-crop-frame');
        const setPointerCapture = vi.fn();
        const releasePointerCapture = vi.fn();
        const preventDefault = vi.fn();

        // Image layer must be pointerEvents="none" on web so native <img> drag never hijacks mouse panning
        const imageViews = tree.root.findAll((n: any) => n.type === 'View' && n.props?.pointerEvents === 'none');
        expect(imageViews.length).toBeGreaterThanOrEqual(3);

        // Native HTML5 dragstart is cancelled
        const dragPrevent = vi.fn();
        act(() => { frame().props.onDragStart({ preventDefault: dragPrevent }); });
        expect(dragPrevent).toHaveBeenCalledTimes(1);

        // Right-click does not start dragging
        act(() => {
            frame().props.onPointerDown({
                pointerType: 'mouse',
                button: 2,
                pointerId: 9,
                clientX: 100,
                clientY: 100,
                preventDefault,
                currentTarget: { setPointerCapture },
            });
        });
        expect(setPointerCapture).not.toHaveBeenCalled();

        // Left-button drag shifts horizontally on a wide 720x360 image (frameSize = 360 -> baseWidth = 720, max shift = 180)
        act(() => {
            frame().props.onPointerDown({
                pointerType: 'mouse',
                button: 0,
                pointerId: 1,
                clientX: 200,
                clientY: 150,
                preventDefault,
                currentTarget: { setPointerCapture },
            });
        });
        expect(preventDefault).toHaveBeenCalledTimes(1);
        expect(setPointerCapture).toHaveBeenCalledWith(1);

        act(() => {
            frame().props.onPointerMove({
                pointerType: 'mouse',
                pointerId: 1,
                clientX: 110,
                clientY: 150,
            });
        });

        act(() => {
            frame().props.onPointerUp({
                pointerType: 'mouse',
                pointerId: 1,
                currentTarget: { releasePointerCapture },
            });
        });
        expect(releasePointerCapture).toHaveBeenCalledWith(1);

        // Save button is the second Pressable (cancel, save)
        const buttons = tree.root.findAll((n: any) => n.type === 'Pressable');
        expect(buttons).toHaveLength(2);
        await act(async () => {
            await buttons[1].props.onPress();
        });

        expect(onSave).toHaveBeenCalledTimes(1);
        const crop = onSave.mock.calls[0][0];
        // Centered originX would be 180; dragging left by 90px moves crop window right by 90px -> originX = 270
        expect(crop.originX).toBe(270);
        expect(crop.originY).toBe(0);
        expect(crop.width).toBe(360);
        expect(crop.height).toBe(360);
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
