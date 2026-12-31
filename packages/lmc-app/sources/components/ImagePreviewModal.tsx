import { downloadImage, galleryIndex, type PreviewImage } from '@/utils/lmc/imageGallery';
import * as React from 'react';
import { Image, Platform, View, useWindowDimensions } from 'react-native';
import { create } from 'zustand';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet } from 'react-native-unistyles';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BaseModal } from '@/modal/components/BaseModal';
import { renderOnboardingOverlayPortal } from '@/components/lmc/onboardingPortal';
import { showToast } from '@/components/lmc/Toast';
import { canCopyImageToClipboard, copyImageUriToClipboard, useWebCopyableImageUri } from '@/utils/lmc/webImageClipboard';
import { Text } from './StyledText';
import { t } from '@/text';

type ImagePreviewEntry = PreviewImage & { images: PreviewImage[]; index: number };

const useImagePreviewStore = create<{
    current: ImagePreviewEntry | null;
    open: (entry: ImagePreviewEntry) => void;
    close: () => void;
}>((set) => ({
    current: null,
    open: (current) => set({ current }),
    close: () => set({ current: null }),
}));

/**
 * Reuse the already resolved/decrypted image in a floating lightbox layer that
 * sits above any open dialog without unmounting it (preserving scroll position
 * and form state underneath). `at` is the picture's own place in the gallery: the
 * same picture may stand there more than once.
 */
export function openImagePreview(uri: string, label: string, gallery: PreviewImage[] = [], at = gallery.findIndex(i => i.uri === uri)) {
    const inGallery = gallery[at]?.uri === uri;
    useImagePreviewStore.getState().open({ uri, label, images: inGallery ? gallery : [{ uri, label }], index: inGallery ? at : 0 });
}

function stepImage(delta: number) {
    const { current, open } = useImagePreviewStore.getState();
    if (!current || current.images.length < 2) return;
    const index = galleryIndex(current.index, delta, current.images.length);
    open({ ...current.images[index], index, images: current.images });
}

export function closeImagePreview() {
    useImagePreviewStore.getState().close();
}

export function isImagePreviewOpen(): boolean {
    return useImagePreviewStore.getState().current !== null;
}

const stopWebEvent = (event: { stopPropagation: () => void }) => event.stopPropagation();
const webStopHandlers = Platform.OS === 'web'
    ? { onClick: stopWebEvent, onPointerDown: stopWebEvent, onTouchStart: stopWebEvent }
    : {};

export const ImagePreviewLayer = React.memo(function ImagePreviewLayer() {
    const current = useImagePreviewStore((state) => state.current);
    const close = useImagePreviewStore((state) => state.close);

    if (!current) return null;

    if (Platform.OS === 'web') {
        return renderOnboardingOverlayPortal(
            <View
                testID="image-preview-layer"
                {...webStopHandlers}
                style={styles.webOverlay}
            >
                <Pressable
                    testID="image-preview-backdrop"
                    interaction="none"
                    accessible={false}
                    focusable={false}
                    importantForAccessibility="no"
                    onPress={close}
                    style={styles.webBackdrop}
                />
                <View style={styles.webContent} {...webStopHandlers}>
                    <ImagePreviewModal key={current.index} uri={current.uri} label={current.label} onClose={close} />
                </View>
            </View>,
        );
    }

    return (
        <BaseModal
            visible
            transparent
            closeOnBackdrop
            closeOnRequestClose
            onClose={close}
        >
            <ImagePreviewModal key={current.index} uri={current.uri} label={current.label} onClose={close} />
        </BaseModal>
    );
});

const NARROW_WIDTH = 480;

type Pose = { scale: number; x: number; y: number };
const initialPose: Pose = { scale: 1, x: 0, y: 0 };

export function ImagePreviewModal({ uri, label, onClose }: { uri: string; label: string; onClose: () => void }) {
    const window = useWindowDimensions();
    const insets = useSafeAreaInsets();
    const width = Math.max(1, Math.min(1400, window.width - insets.left - insets.right - 24));
    const height = Math.max(1, Math.min(1000, window.height - insets.top - insets.bottom - 32));
    const frameHeight = Math.max(1, height - 100);
    const [size, setSize] = React.useState({ width: 1, height: 1 });
    const [pose, setPose] = React.useState(initialPose);
    const [isWebDragging, setIsWebDragging] = React.useState(false);
    const displayUri = useWebCopyableImageUri(uri);
    const showCopyButton = Platform.OS === 'web' && canCopyImageToClipboard();
    const [copied, setCopied] = React.useState(false);
    const gallery = useImagePreviewStore(state => state.current);
    const several = gallery !== null && gallery.images.length > 1;
    // Every button must fit a 320px screen, Close above all: the words go first, then the title moves below.
    const narrow = window.width < NARROW_WIDTH;
    const button = [{ borderRadius: 12 }, styles.button, narrow && styles.buttonNarrow];
    const [downloading, setDownloading] = React.useState(false);
    const handleDownload = () => {
        if (downloading) return;
        setDownloading(true);
        void downloadImage({ uri, label }).catch(() => showToast(t('lmc.specialists.downloadError'), 'error')).finally(() => setDownloading(false));
    };
    const copyResetRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    React.useEffect(() => () => {
        if (copyResetRef.current) clearTimeout(copyResetRef.current);
    }, []);
    React.useEffect(() => {
        setCopied(false);
    }, [uri]);
    const handleCopyImage = React.useCallback(() => {
        void copyImageUriToClipboard(uri).then(
            () => {
                setCopied(true);
                showToast(t('markdown.tableImageCopied'));
                if (copyResetRef.current) clearTimeout(copyResetRef.current);
                copyResetRef.current = setTimeout(() => setCopied(false), 1800);
            },
            () => {
                showToast(t('markdown.copyFailed'), 'error');
            },
        );
    }, [uri]);
    const current = React.useRef(initialPose);
    const panOrigin = React.useRef(initialPose);
    const pinchOrigin = React.useRef(1);
    const webDrag = React.useRef<{
        pointerId: number;
        startX: number;
        startY: number;
        originX: number;
        originY: number;
        moved: boolean;
    } | null>(null);
    const lastWebDragEndAt = React.useRef(0);
    const webFrameRef = React.useRef<any>(null);
    const fit = Math.min(width / size.width, frameHeight / size.height);
    const imageWidth = size.width * fit;
    const imageHeight = size.height * fit;

    React.useEffect(() => {
        let active = true;
        Image.getSize(uri, (w, h) => { if (active && w > 0 && h > 0) setSize({ width: w, height: h }); }, () => {});
        return () => { active = false; };
    }, [uri]);

    React.useEffect(() => {
        const win = typeof globalThis !== 'undefined' ? (globalThis as unknown as { window?: Window }).window : undefined;
        if (Platform.OS !== 'web' || !win || typeof win.addEventListener !== 'function') return;
        const swallow = (event: KeyboardEvent) => {
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation?.();
        };
        const swallowNextEscapeKeyUp = () => {
            let cleared = false;
            const cleanup = () => {
                if (cleared) return;
                cleared = true;
                clearTimeout(timer);
                win.removeEventListener('keyup', onPendingKeyUp, true);
            };
            const onPendingKeyUp = (event: KeyboardEvent) => {
                if (event.key !== 'Escape') return;
                swallow(event);
                cleanup();
            };
            // Clean up if window loses focus before keyup fires so a later Escape still works.
            const timer = setTimeout(cleanup, 1500);
            win.addEventListener('keyup', onPendingKeyUp, true);
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                swallow(event);
                stepImage(event.key === 'ArrowLeft' ? -1 : 1);
                return;
            }
            if (event.key !== 'Escape') return;
            swallow(event);
            // react-native-web ModalContent closes the underlying dialog on Escape keyup;
            // swallow the matching keyup after this preview unmounts so the dialog stays open.
            swallowNextEscapeKeyUp();
            onClose();
        };
        const onKeyUp = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            swallow(event);
            onClose();
        };
        win.addEventListener('keydown', onKeyDown, true);
        win.addEventListener('keyup', onKeyUp, true);
        return () => {
            win.removeEventListener('keydown', onKeyDown, true);
            win.removeEventListener('keyup', onKeyUp, true);
        };
    }, [onClose]);

    const update = React.useCallback((next: Pose) => {
        const scale = Math.max(1, Math.min(5, next.scale));
        const limitX = Math.max(0, (imageWidth * scale - width) / 2);
        const limitY = Math.max(0, (imageHeight * scale - frameHeight) / 2);
        const value = { scale, x: Math.max(-limitX, Math.min(limitX, next.x)), y: Math.max(-limitY, Math.min(limitY, next.y)) };
        current.current = value;
        setPose(value);
    }, [imageWidth, imageHeight, width, frameHeight]);

    // Only reset zoom & pan when opening a different image URI.
    React.useEffect(() => {
        current.current = initialPose;
        setPose(initialPose);
    }, [uri]);

    // Re-clamp existing zoom & pan if image natural size or viewport dimensions change,
    // without wiping the user's current zoom level back to 100%.
    React.useEffect(() => {
        update(current.current);
    }, [update]);

    const gesture = React.useMemo(() => {
        const pan = Gesture.Pan().maxPointers(1).minDistance(6).runOnJS(true)
            .onStart(() => { panOrigin.current = current.current; })
            .onUpdate(event => update({ ...current.current, x: panOrigin.current.x + event.translationX, y: panOrigin.current.y + event.translationY }));
        const pinch = Gesture.Pinch().runOnJS(true)
            .onStart(() => { pinchOrigin.current = current.current.scale; })
            .onUpdate(event => update({ ...current.current, scale: pinchOrigin.current * event.scale }));
        const doubleTap = Gesture.Tap().numberOfTaps(2).maxDistance(10).runOnJS(true)
            .onEnd((_event, success) => { if (success) update({ ...initialPose, scale: current.current.scale > 1 ? 1 : 2 }); });
        // Keep drag/pinch mutually exclusive with double-tap so quick consecutive drags never trigger a zoom reset.
        return Gesture.Exclusive(Gesture.Simultaneous(pan, pinch), doubleTap);
    }, [update]);

    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        const node = webFrameRef.current as HTMLElement | null;
        if (!node || typeof node.addEventListener !== 'function') return;
        const handleWheel = (event: WheelEvent) => {
            event.preventDefault();
            event.stopPropagation();
            update({
                ...current.current,
                scale: current.current.scale * Math.exp(-Math.max(-500, Math.min(500, event.deltaY)) * 0.002),
            });
        };
        node.addEventListener('wheel', handleWheel, { passive: false });
        return () => node.removeEventListener('wheel', handleWheel);
    }, [update]);

    const webFrameProps = React.useMemo(() => {
        if (Platform.OS !== 'web') return {};
        return {
            onPointerDown: (event: any) => {
                if (event.button !== undefined && event.button !== 0) return;
                event.preventDefault?.();
                webDrag.current = {
                    pointerId: event.pointerId,
                    startX: event.clientX,
                    startY: event.clientY,
                    originX: current.current.x,
                    originY: current.current.y,
                    moved: false,
                };
                try {
                    event.currentTarget?.setPointerCapture?.(event.pointerId);
                } catch {}
                if (current.current.scale > 1) setIsWebDragging(true);
            },
            onPointerMove: (event: any) => {
                const drag = webDrag.current;
                if (!drag || drag.pointerId !== event.pointerId) return;
                const dx = event.clientX - drag.startX;
                const dy = event.clientY - drag.startY;
                if (!drag.moved && Math.hypot(dx, dy) > 4) {
                    drag.moved = true;
                }
                if (drag.moved) {
                    update({ ...current.current, x: drag.originX + dx, y: drag.originY + dy });
                }
            },
            onPointerUp: (event: any) => {
                const drag = webDrag.current;
                if (!drag || drag.pointerId !== event.pointerId) return;
                if (drag.moved) {
                    lastWebDragEndAt.current = Date.now();
                }
                webDrag.current = null;
                setIsWebDragging(false);
                try {
                    event.currentTarget?.releasePointerCapture?.(event.pointerId);
                } catch {}
            },
            onPointerCancel: (event: any) => {
                const drag = webDrag.current;
                if (!drag || drag.pointerId !== event.pointerId) return;
                if (drag.moved) {
                    lastWebDragEndAt.current = Date.now();
                }
                webDrag.current = null;
                setIsWebDragging(false);
            },
            onDoubleClick: (event: any) => {
                event.preventDefault?.();
                if (webDrag.current?.moved || Date.now() - lastWebDragEndAt.current < 400) {
                    return;
                }
                update({ ...initialPose, scale: current.current.scale > 1 ? 1 : 2 });
            },
            onDragStart: (event: any) => {
                event.preventDefault?.();
            },
        };
    }, [update]);

    const frameContent = (
        <View
            ref={Platform.OS === 'web' ? webFrameRef : undefined}
            style={[
                styles.frame,
                { height: frameHeight },
                Platform.OS === 'web'
                    ? ({
                        touchAction: 'none',
                        userSelect: 'none',
                        cursor: pose.scale > 1 ? (isWebDragging ? 'grabbing' : 'grab') : 'zoom-in',
                    } as any)
                    : null,
            ]}
            {...(webFrameProps as any)}
        >
            {Platform.OS === 'web' ? (
                <img
                    src={displayUri ?? uri}
                    alt={label}
                    referrerPolicy="no-referrer"
                    draggable={false}
                    style={{
                        width: imageWidth,
                        height: imageHeight,
                        objectFit: 'contain',
                        transform: `translate(${pose.x}px, ${pose.y}px) scale(${pose.scale})`,
                        userSelect: 'none',
                        WebkitUserDrag: 'none',
                    } as React.CSSProperties}
                />
            ) : (
                <Image
                    source={{ uri }}
                    accessibilityLabel={label}
                    resizeMode="contain"
                    style={{ width: imageWidth, height: imageHeight, transform: [{ translateX: pose.x }, { translateY: pose.y }, { scale: pose.scale }] }}
                />
            )}
        </View>
    );

    return (
        <View testID="image-preview" style={[styles.container, { width, height }]}>
          <GestureHandlerRootView style={{ flex: 1 }}>
            <View testID="image-preview-toolbar" style={[styles.toolbar, narrow && styles.toolbarNarrow]}>
                {narrow && several ? <View style={{ flex: 1 }} /> : <Text numberOfLines={1} style={styles.title}>{label}</Text>}
                {several && <>
                    <Pressable accessibilityRole="button" accessibilityLabel={t('lmc.specialists.prevPicture')} onPress={() => stepImage(-1)} style={button}>
                        <Ionicons name="chevron-back" size={18} color="white" />
                    </Pressable>
                    <Text testID="image-preview-counter" numberOfLines={1} style={[styles.copyActionText, { flexShrink: 0 }]}>{gallery.index + 1}/{gallery.images.length}</Text>
                    <Pressable accessibilityRole="button" accessibilityLabel={t('lmc.specialists.nextPicture')} onPress={() => stepImage(1)} style={button}>
                        <Ionicons name="chevron-forward" size={18} color="white" />
                    </Pressable>
                </>}
                <Pressable accessibilityRole="button" testID="image-preview-download" accessibilityLabel={t('lmc.specialists.downloadPicture')}
                    accessibilityState={{ busy: downloading, disabled: downloading }} disabled={downloading} onPress={handleDownload} style={[...button, downloading && { opacity: 0.5 }]}>
                    <Ionicons name="download-outline" size={18} color="white" />
                </Pressable>
                {showCopyButton ? (
                    <Pressable
                        testID="image-preview-copy"
                        accessibilityRole="button"
                        accessibilityLabel={copied ? t('markdown.tableImageCopied') : t('markdown.copyImage')}
                        onPress={handleCopyImage}
                        style={({ pressed }) => [narrow ? button : styles.copyAction, pressed && { opacity: 0.72 }]}
                    >
                        <Ionicons name={copied ? 'checkmark-outline' : 'copy-outline'} size={narrow ? 18 : 16} color="white" />
                        {narrow ? null : <Text style={styles.copyActionText}>{copied ? t('markdown.tableImageCopied') : t('markdown.copyImage')}</Text>}
                    </Pressable>
                ) : null}
                <Pressable testID="image-preview-close" accessibilityRole="button" accessibilityLabel={t('lmc.common.close')} onPress={onClose} style={button}>
                    <Ionicons name="close" size={24} color="white" />
                </Pressable>
            </View>
            {Platform.OS === 'web' ? frameContent : (
                <GestureDetector gesture={gesture}>
                    {frameContent}
                </GestureDetector>
            )}
            <View style={styles.controls}>
                <Text numberOfLines={2} style={styles.hint}>{narrow && several ? label : t('projectAvatar.cropInstructions')}</Text>
                <Pressable testID="image-preview-zoom-out" accessibilityRole="button" accessibilityLabel="−" onPress={() => update({ ...current.current, scale: current.current.scale - 0.5 })} style={[{ borderRadius: 12 }, styles.button]}>
                    <Text style={styles.controlText}>−</Text>
                </Pressable>
                <Pressable testID="image-preview-reset" accessibilityRole="button" accessibilityLabel={t('common.reset')} onPress={() => update(initialPose)} style={[{ borderRadius: 12 }, styles.button]}>
                    <Text style={styles.controlText}>{Math.round(pose.scale * 100)}%</Text>
                </Pressable>
                <Pressable testID="image-preview-zoom-in" accessibilityRole="button" accessibilityLabel="+" onPress={() => update({ ...current.current, scale: current.current.scale + 0.5 })} style={[{ borderRadius: 12 }, styles.button]}>
                    <Text style={styles.controlText}>+</Text>
                </Pressable>
            </View>
          </GestureHandlerRootView>
        </View>
    );
}

const styles = StyleSheet.create({
    webOverlay: {
        position: 'fixed' as any,
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: 10600,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: 'rgba(0, 0, 0, 0.62)',
        backdropFilter: 'blur(6px)',
        WebkitBackdropFilter: 'blur(6px)',
        pointerEvents: 'auto' as any,
    } as any,
    webBackdrop: {
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
    },
    webContent: {
        zIndex: 1,
    },
    container: {
        backgroundColor: '#141414',
        borderRadius: 16,
        borderWidth: 1,
        borderColor: 'rgba(255, 255, 255, 0.14)',
        overflow: 'hidden',
        ...Platform.select({
            web: { boxShadow: '0 24px 64px rgba(0, 0, 0, 0.48)' } as any,
            default: {},
        }),
    },
    toolbar: { height: 50, flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 16, paddingRight: 4 },
    toolbarNarrow: { gap: 2, paddingLeft: 10, paddingRight: 2 },
    title: { color: 'white', flex: 1, minWidth: 0, fontSize: 14 },
    copyAction: {
        height: 32,
        paddingHorizontal: 10,
        borderRadius: 999,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        backgroundColor: 'rgba(255, 255, 255, 0.12)',
        borderWidth: 1,
        borderColor: 'rgba(255, 255, 255, 0.18)',
        ...(Platform.OS === 'web' ? ({ cursor: 'pointer' } as any) : {}),
    },
    copyActionText: { color: 'white', fontSize: 12, fontWeight: '500' },
    button: { minWidth: 44, height: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8, flexShrink: 0 },
    buttonNarrow: { minWidth: 40, width: 40, paddingHorizontal: 0 },
    frame: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
    controls: { height: 50, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8 },
    hint: { color: '#bdbdbd', fontSize: 11, flex: 1, paddingHorizontal: 8 },
    controlText: { color: 'white', fontSize: 15 },
});
