import React from 'react';
import { Platform, useWindowDimensions, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { BusySlot } from '@/components/ui/BusySlot';
import { Image } from 'expo-image';
import type { ImagePickerAsset } from 'expo-image-picker';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import {
    clampCropScale,
    clampTranslation,
    computeBaseScale,
    computeCropRect,
    scaleFromWheel,
    type CropRect,
} from '@/utils/avatarCrop';
import { createAvatarBlobUrlReleaser } from '@/utils/projectAvatarImage';

interface ProjectAvatarCropModalProps {
    asset: Pick<ImagePickerAsset, 'uri' | 'width' | 'height'>;
    title?: string;
    onSave: (crop: CropRect) => Promise<void>;
    onClose: () => void;
}

export function ProjectAvatarCropModal({ asset, title, onSave, onClose }: ProjectAvatarCropModalProps) {
    const { theme } = useUnistyles();
    const window = useWindowDimensions();
    const styles = stylesheet;
    const frameSize = Math.floor(Math.max(
        140,
        Math.min(360, window.width - 56, window.height - 220),
    ));
    const modalWidth = Math.min(440, window.width - 32);
    const baseScale = computeBaseScale(asset.width, asset.height, frameSize);
    const baseWidth = asset.width * baseScale;
    const baseHeight = asset.height * baseScale;

    const scale = useSharedValue(1);
    const translateX = useSharedValue(0);
    const translateY = useSharedValue(0);
    const panOriginX = useSharedValue(0);
    const panOriginY = useSharedValue(0);
    const pinchOriginScale = useSharedValue(1);
    const poseRef = React.useRef({ scale: 1, x: 0, y: 0 });
    const [webPose, setWebPose] = React.useState({ scale: 1, x: 0, y: 0 });
    const [webDragging, setWebDragging] = React.useState(false);
    const frameRef = React.useRef<View>(null);
    const activePointersRef = React.useRef(new Map<number, { x: number; y: number }>());
    const webDragRef = React.useRef<{ pointerId: number; startX: number; startY: number; originX: number; originY: number } | null>(null);
    const webPinchRef = React.useRef<{ startDist: number; originScale: number } | null>(null);
    const [saving, setSaving] = React.useState(false);
    const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
    const releaseSourceUrl = React.useMemo(
        () => createAvatarBlobUrlReleaser(asset.uri),
        [asset.uri],
    );
    const closeAndRelease = React.useCallback(() => {
        releaseSourceUrl();
        onClose();
    }, [onClose, releaseSourceUrl]);

    const applyWebPose = React.useCallback((nextScale: number, nextX: number, nextY: number) => {
        const clampedScale = clampCropScale(nextScale);
        const clampedX = clampTranslation(nextX, baseWidth * clampedScale, frameSize);
        const clampedY = clampTranslation(nextY, baseHeight * clampedScale, frameSize);
        poseRef.current = { scale: clampedScale, x: clampedX, y: clampedY };
        scale.value = clampedScale;
        translateX.value = clampedX;
        translateY.value = clampedY;
        if (Platform.OS === 'web') {
            setWebPose({ scale: clampedScale, x: clampedX, y: clampedY });
        }
    }, [baseHeight, baseWidth, frameSize, scale, translateX, translateY]);

    React.useEffect(() => {
        poseRef.current = { scale: 1, x: 0, y: 0 };
        scale.value = 1;
        translateX.value = 0;
        translateY.value = 0;
        activePointersRef.current.clear();
        webDragRef.current = null;
        webPinchRef.current = null;
        if (Platform.OS === 'web') {
            setWebPose((prev) => (prev.scale === 1 && prev.x === 0 && prev.y === 0 ? prev : { scale: 1, x: 0, y: 0 }));
            setWebDragging((prev) => (prev ? false : prev));
        }
    }, [asset.uri, frameSize]);

    const gesture = React.useMemo(() => {
        const pan = Gesture.Pan()
            .maxPointers(1)
            .onStart(() => {
                panOriginX.value = translateX.value;
                panOriginY.value = translateY.value;
            })
            .onUpdate((event) => {
                translateX.value = clampTranslation(
                    panOriginX.value + event.translationX,
                    baseWidth * scale.value,
                    frameSize,
                );
                translateY.value = clampTranslation(
                    panOriginY.value + event.translationY,
                    baseHeight * scale.value,
                    frameSize,
                );
            });
        const pinch = Gesture.Pinch()
            .onStart(() => {
                pinchOriginScale.value = scale.value;
            })
            .onUpdate((event) => {
                const nextScale = clampCropScale(pinchOriginScale.value * event.scale);
                scale.value = nextScale;
                translateX.value = clampTranslation(
                    translateX.value,
                    baseWidth * nextScale,
                    frameSize,
                );
                translateY.value = clampTranslation(
                    translateY.value,
                    baseHeight * nextScale,
                    frameSize,
                );
            });
        return Gesture.Simultaneous(pan, pinch);
    }, [
        baseHeight,
        baseWidth,
        frameSize,
        panOriginX,
        panOriginY,
        pinchOriginScale,
        scale,
        translateX,
        translateY,
    ]);

    const translationStyle = useAnimatedStyle(() => ({
        transform: [
            { translateX: translateX.value },
            { translateY: translateY.value },
        ],
    }));
    const scaleStyle = useAnimatedStyle(() => ({
        transform: [{ scale: scale.value }],
    }));

    const handleWheel = React.useCallback((event: any) => {
        event.preventDefault?.();
        event.stopPropagation?.();
        const deltaY = event.nativeEvent?.deltaY ?? event.deltaY ?? 0;
        const nextScale = scaleFromWheel(poseRef.current.scale, deltaY);
        applyWebPose(nextScale, poseRef.current.x, poseRef.current.y);
    }, [applyWebPose]);

    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        const node = frameRef.current as unknown as HTMLElement | null;
        if (!node || typeof node.addEventListener !== 'function') return;
        const preventDrag = (event: Event) => { event.preventDefault(); };
        node.addEventListener('wheel', handleWheel, { passive: false });
        node.addEventListener('dragstart', preventDrag);
        return () => {
            node.removeEventListener('wheel', handleWheel);
            node.removeEventListener('dragstart', preventDrag);
        };
    }, [handleWheel]);

    const endWebPointer = React.useCallback((event: any) => {
        const pointerId = event?.pointerId;
        if (pointerId !== undefined) {
            activePointersRef.current.delete(pointerId);
            try { event.currentTarget?.releasePointerCapture?.(pointerId); } catch {}
        }
        const remaining = Array.from(activePointersRef.current.entries());
        if (remaining.length === 1) {
            const [remainingId, point] = remaining[0];
            webPinchRef.current = null;
            webDragRef.current = {
                pointerId: remainingId,
                startX: point.x,
                startY: point.y,
                originX: poseRef.current.x,
                originY: poseRef.current.y,
            };
            setWebDragging(true);
            return;
        }
        if (remaining.length >= 2) {
            const [, a] = remaining[0];
            const [, b] = remaining[1];
            const startDist = Math.hypot(b.x - a.x, b.y - a.y);
            webDragRef.current = null;
            webPinchRef.current = startDist > 0 ? { startDist, originScale: poseRef.current.scale } : null;
            setWebDragging(false);
            return;
        }
        webDragRef.current = null;
        webPinchRef.current = null;
        setWebDragging(false);
    }, []);

    const webFrameProps = React.useMemo(() => {
        if (Platform.OS !== 'web') return {};
        return {
            onDragStart: (event: any) => {
                event.preventDefault?.();
            },
            onPointerDown: (event: any) => {
                if (event.pointerType === 'mouse' && event.button !== undefined && event.button !== 0) return;
                if (event.pointerType === undefined && event.button !== undefined && event.button !== 0) return;
                event.preventDefault?.();
                const pointerId = event.pointerId ?? 0;
                const x = event.clientX ?? 0;
                const y = event.clientY ?? 0;
                activePointersRef.current.set(pointerId, { x, y });
                try { event.currentTarget?.setPointerCapture?.(pointerId); } catch {}
                if (activePointersRef.current.size === 1) {
                    webPinchRef.current = null;
                    webDragRef.current = {
                        pointerId,
                        startX: x,
                        startY: y,
                        originX: poseRef.current.x,
                        originY: poseRef.current.y,
                    };
                    setWebDragging(true);
                } else if (activePointersRef.current.size >= 2) {
                    const [a, b] = Array.from(activePointersRef.current.values());
                    const startDist = Math.hypot(b.x - a.x, b.y - a.y);
                    webDragRef.current = null;
                    webPinchRef.current = startDist > 0 ? { startDist, originScale: poseRef.current.scale } : null;
                    setWebDragging(false);
                }
            },
            onPointerMove: (event: any) => {
                const pointerId = event.pointerId ?? 0;
                if (!activePointersRef.current.has(pointerId)) return;
                const x = event.clientX ?? 0;
                const y = event.clientY ?? 0;
                activePointersRef.current.set(pointerId, { x, y });
                if (activePointersRef.current.size >= 2 && webPinchRef.current) {
                    const [a, b] = Array.from(activePointersRef.current.values());
                    const dist = Math.hypot(b.x - a.x, b.y - a.y);
                    if (dist > 0) {
                        applyWebPose(
                            webPinchRef.current.originScale * (dist / webPinchRef.current.startDist),
                            poseRef.current.x,
                            poseRef.current.y,
                        );
                    }
                    return;
                }
                const drag = webDragRef.current;
                if (!drag || drag.pointerId !== pointerId) return;
                applyWebPose(
                    poseRef.current.scale,
                    drag.originX + (x - drag.startX),
                    drag.originY + (y - drag.startY),
                );
            },
            onPointerUp: endWebPointer,
            onPointerCancel: endWebPointer,
            onLostPointerCapture: endWebPointer,
        };
    }, [applyWebPose, endWebPointer]);

    const handleSave = React.useCallback(async () => {
        if (saving) return;
        setSaving(true);
        setErrorMessage(null);
        const currentScale = Platform.OS === 'web' ? poseRef.current.scale : scale.value;
        const currentX = Platform.OS === 'web' ? poseRef.current.x : translateX.value;
        const currentY = Platform.OS === 'web' ? poseRef.current.y : translateY.value;
        const crop = computeCropRect({
            imageWidth: asset.width,
            imageHeight: asset.height,
            frame: frameSize,
            scale: currentScale,
            translateX: currentX,
            translateY: currentY,
        });
        try {
            await onSave(crop);
            closeAndRelease();
        } catch {
            setSaving(false);
            setErrorMessage(t('projectAvatar.saveFailedMessage'));
        }
    }, [asset.height, asset.width, closeAndRelease, frameSize, onSave, saving, scale, translateX, translateY]);

    const isWeb = Platform.OS === 'web';
    const imageContent = isWeb ? (
        <View style={styles.gestureSurface} pointerEvents="none">
            <View
                pointerEvents="none"
                style={[
                    styles.imagePosition,
                    {
                        left: (frameSize - baseWidth) / 2,
                        top: (frameSize - baseHeight) / 2,
                        width: baseWidth,
                        height: baseHeight,
                        transform: [{ translateX: webPose.x }, { translateY: webPose.y }],
                    },
                ]}
            >
                <View pointerEvents="none" style={[styles.imageScale, { transform: [{ scale: webPose.scale }] }]}>
                    <Image
                        source={{ uri: asset.uri }}
                        style={{ width: baseWidth, height: baseHeight }}
                        contentFit="fill"
                        transition={100}
                    />
                </View>
            </View>
        </View>
    ) : (
        <GestureDetector gesture={gesture}>
            <Animated.View style={styles.gestureSurface}>
                <Animated.View
                    style={[
                        styles.imagePosition,
                        {
                            left: (frameSize - baseWidth) / 2,
                            top: (frameSize - baseHeight) / 2,
                            width: baseWidth,
                            height: baseHeight,
                        },
                        translationStyle,
                    ]}
                >
                    <Animated.View style={[styles.imageScale, scaleStyle]}>
                        <Image
                            source={{ uri: asset.uri }}
                            style={{ width: baseWidth, height: baseHeight }}
                            contentFit="fill"
                            transition={100}
                        />
                    </Animated.View>
                </Animated.View>
            </Animated.View>
        </GestureDetector>
    );

    return (
        <View style={[styles.modal, { width: modalWidth }]}>
            <Text style={styles.title}>{title ?? t('projectAvatar.cropTitle')}</Text>
            <Text style={styles.instructions}>{t('projectAvatar.cropInstructions')}</Text>

            <View
                ref={frameRef}
                testID="project-avatar-crop-frame"
                style={[
                    styles.cropFrame,
                    { width: frameSize, height: frameSize },
                    isWeb ? ({ cursor: webDragging ? 'grabbing' : 'grab' } as any) : null,
                ]}
                {...(webFrameProps as any)}
            >
                {imageContent}
                <View pointerEvents="none" style={styles.squareGuide} />
                <View
                    pointerEvents="none"
                    style={[
                        styles.circleGuide,
                        { borderRadius: frameSize / 2 },
                    ]}
                />
            </View>

            {errorMessage && (
                <Text accessibilityRole="alert" style={styles.errorText}>
                    {errorMessage}
                </Text>
            )}

            <View style={styles.actions}>
                <Pressable
                    accessibilityRole="button"
                    disabled={saving}
                    onPress={closeAndRelease}
                    style={({ pressed }) => [
                        styles.button,
                        styles.cancelButton,
                        pressed && styles.buttonPressed,
                        saving && styles.buttonDisabled,
                    ]}
                >
                    <Text numberOfLines={1} style={styles.cancelText}>{t('common.cancel')}</Text>
                </Pressable>
                <Pressable
                    accessibilityRole="button"
                    disabled={saving}
                    onPress={handleSave}
                    style={({ pressed }) => [
                        styles.button,
                        styles.saveButton,
                        pressed && styles.buttonPressed,
                        saving && styles.buttonDisabled,
                    ]}
                >
                    <BusySlot busy={saving} color="#FFFFFF"><Text numberOfLines={1} style={styles.saveText}>{t('common.save')}</Text></BusySlot>
                </Pressable>
            </View>
        </View>
    );
}

const stylesheet = StyleSheet.create((theme) => ({
    modal: {
        backgroundColor: theme.colors.surface,
        borderRadius: 20,
        padding: 16,
        alignItems: 'center',
        shadowColor: theme.colors.shadow.color,
        shadowOffset: { width: 0, height: 8 },
        shadowOpacity: 0.28,
        shadowRadius: 24,
        elevation: 8,
    },
    title: {
        color: theme.colors.text,
        fontSize: 18,
        lineHeight: 24,
        fontWeight: '600',
        ...Typography.default('semiBold'),
    },
    instructions: {
        color: theme.colors.textSecondary,
        fontSize: 13,
        lineHeight: 18,
        marginTop: 4,
        marginBottom: 14,
        textAlign: 'center',
        ...Typography.default('regular'),
    },
    cropFrame: {
        position: 'relative',
        overflow: 'hidden',
        backgroundColor: '#111111',
        borderRadius: 14,
        ...Platform.select({
            web: {
                cursor: 'grab',
                touchAction: 'none',
                userSelect: 'none',
            } as any,
        }),
    },
    gestureSurface: {
        ...StyleSheet.absoluteFillObject,
    },
    imagePosition: {
        position: 'absolute',
    },
    imageScale: {
        width: '100%',
        height: '100%',
    },
    squareGuide: {
        ...StyleSheet.absoluteFillObject,
        borderWidth: 2,
        borderRadius: 14,
        borderColor: 'rgba(255, 255, 255, 0.78)',
    },
    circleGuide: {
        ...StyleSheet.absoluteFillObject,
        borderWidth: 1,
        borderColor: 'rgba(255, 255, 255, 0.45)',
    },
    errorText: {
        color: theme.colors.textDestructive,
        fontSize: 12,
        lineHeight: 17,
        marginTop: 10,
        textAlign: 'center',
        ...Typography.default('regular'),
    },
    actions: {
        flexDirection: 'row',
        justifyContent: 'flex-end',
        alignItems: 'center',
        width: '100%',
        gap: 10,
        marginTop: 14,
    },
    button: {
        flexGrow: 0,
        flexShrink: 0,
        flexBasis: 'auto',
        minHeight: 36,
        minWidth: 68,
        borderRadius: 10,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 16,
        paddingVertical: 8,
    },
    cancelButton: {
        backgroundColor: theme.dark ? '#D9383A' : '#DC2626',
    },
    saveButton: {
        backgroundColor: '#0060F0',
    },
    buttonPressed: {
        opacity: 0.84,
    },
    buttonDisabled: {
        opacity: 0.5,
    },
    cancelText: {
        color: '#FFFFFF',
        fontSize: 13.5,
        lineHeight: 18,
        ...Typography.default('semiBold'),
        ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}),
    },
    saveText: {
        color: '#FFFFFF',
        fontSize: 13.5,
        lineHeight: 18,
        ...Typography.default('semiBold'),
        ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}),
    },
}));
