import * as React from 'react';
import { Platform, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Modal } from '@/modal';
import { t } from '@/text';
import { sanitizeMermaidSvg } from './sanitizeMermaidSvg';
import { clampMermaidZoom } from './mermaidQueue';

/** Open a rendered Mermaid diagram in a fullscreen zoomable viewer (Web). */
export function openMermaidPreview(svg: string, source: string, dark: boolean) {
    Modal.show({ component: MermaidPreviewModal, props: { svg, source, dark }, animateExit: true });
}

type Pose = { scale: number; x: number; y: number };
const initialPose: Pose = { scale: 1, x: 0, y: 0 };
const ZOOM_STEP = 0.25;

export function MermaidPreviewModal({ svg, source, dark, onClose }: { svg: string; source: string; dark?: boolean; onClose: () => void }) {
    const { theme } = useUnistyles();
    const window = useWindowDimensions();
    const insets = useSafeAreaInsets();
    const width = Math.max(1, Math.min(1400, window.width - insets.left - insets.right - 24));
    const height = Math.max(1, Math.min(1000, window.height - insets.top - insets.bottom - 32));
    const frameHeight = Math.max(1, height - 100);
    const safeSvg = React.useMemo(() => sanitizeMermaidSvg(svg), [svg]);
    const [pose, setPose] = React.useState(initialPose);
    const [copied, setCopied] = React.useState(false);
    const [dragging, setDragging] = React.useState(false);
    /** Buttons and double-click glide to their target; drag and wheel track the pointer 1:1. */
    const [glide, setGlide] = React.useState(false);
    const current = React.useRef(initialPose);
    const frameRef = React.useRef<any>(null);
    const drag = React.useRef<{ pointerId: number; startX: number; startY: number; originX: number; originY: number; moved: boolean } | null>(null);
    const lastDragEndAt = React.useRef(0);
    const copiedTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

    const update = React.useCallback((next: Pose, smooth = false) => {
        const value = { scale: clampMermaidZoom(next.scale), x: next.x, y: next.y };
        current.current = value;
        setGlide(smooth);
        setPose(value);
    }, []);

    React.useEffect(() => () => {
        if (copiedTimer.current) clearTimeout(copiedTimer.current);
    }, []);

    React.useEffect(() => {
        if (Platform.OS !== 'web' || typeof document === 'undefined') return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            onClose();
        };
        document.addEventListener('keydown', onKeyDown, true);
        return () => document.removeEventListener('keydown', onKeyDown, true);
    }, [onClose]);

    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        const node = frameRef.current as HTMLElement | null;
        if (!node || typeof node.addEventListener !== 'function') return;
        const handleWheel = (event: WheelEvent) => {
            event.preventDefault();
            event.stopPropagation();
            update({ ...current.current, scale: current.current.scale * Math.exp(-Math.max(-500, Math.min(500, event.deltaY)) * 0.002) });
        };
        node.addEventListener('wheel', handleWheel, { passive: false });
        return () => node.removeEventListener('wheel', handleWheel);
    }, [update]);

    const copySource = React.useCallback(async () => {
        try {
            await Clipboard.setStringAsync(source);
            setCopied(true);
            if (copiedTimer.current) clearTimeout(copiedTimer.current);
            copiedTimer.current = setTimeout(() => setCopied(false), 1600);
        } catch {
            Modal.alert(t('common.error'), t('markdown.copyFailed'));
        }
    }, [source]);

    const frameProps = Platform.OS === 'web' ? {
        onPointerDown: (event: any) => {
            if (event.button !== undefined && event.button !== 0) return;
            event.preventDefault?.();
            drag.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, originX: current.current.x, originY: current.current.y, moved: false };
            try { event.currentTarget?.setPointerCapture?.(event.pointerId); } catch {}
            setDragging(true);
        },
        onPointerMove: (event: any) => {
            const active = drag.current;
            if (!active || active.pointerId !== event.pointerId) return;
            const dx = event.clientX - active.startX;
            const dy = event.clientY - active.startY;
            if (!active.moved && Math.hypot(dx, dy) > 4) active.moved = true;
            if (active.moved) update({ ...current.current, x: active.originX + dx, y: active.originY + dy });
        },
        onPointerUp: (event: any) => {
            const active = drag.current;
            if (!active || active.pointerId !== event.pointerId) return;
            if (active.moved) lastDragEndAt.current = Date.now();
            drag.current = null;
            setDragging(false);
            try { event.currentTarget?.releasePointerCapture?.(event.pointerId); } catch {}
        },
        onPointerCancel: () => {
            drag.current = null;
            setDragging(false);
        },
        onDoubleClick: (event: any) => {
            event.preventDefault?.();
            if (Date.now() - lastDragEndAt.current < 400) return;
            update({ ...initialPose, scale: current.current.scale > 1 ? 1 : 2 }, true);
        },
    } : {};

    const buttonStyle = ({ pressed }: { pressed: boolean }) => [styles.button, { backgroundColor: pressed ? theme.colors.surfacePressed : 'transparent' }];

    return (
        <View testID="mermaid-preview" style={[styles.container, { width, height }]}>
            <View style={styles.toolbar}>
                <Text numberOfLines={1} style={styles.title}>{t('markdown.mermaidPreviewTitle')}</Text>
                <Pressable testID="mermaid-preview-copy" accessibilityRole="button" accessibilityLabel={t('markdown.mermaidCopySource')} onPress={copySource} style={buttonStyle}>
                    <Ionicons name={copied ? 'checkmark' : 'copy-outline'} size={16} color={theme.colors.textSecondary} />
                    <Text style={styles.buttonText}>{copied ? t('markdown.mermaidSourceCopied') : t('markdown.mermaidCopySource')}</Text>
                </Pressable>
                <Pressable testID="mermaid-preview-close" accessibilityRole="button" accessibilityLabel={t('lmc.common.close')} onPress={onClose} style={buttonStyle}>
                    <Ionicons name="close" size={22} color={theme.colors.text} />
                </Pressable>
            </View>
            <View
                ref={frameRef}
                testID="mermaid-preview-frame"
                style={[
                    styles.frame,
                    { height: frameHeight, backgroundColor: theme.colors.surfaceHighest },
                    Platform.OS === 'web' ? ({ touchAction: 'none', userSelect: 'none', cursor: dragging ? 'grabbing' : 'grab' } as any) : null,
                ]}
                {...(frameProps as any)}
            >
                {Platform.OS === 'web' ? (
                    <div
                        data-mermaid-dark={dark ? 'true' : 'false'}
                        data-yulor-mermaid-zoom={glide && !dragging ? 'smooth' : 'instant'}
                        style={{
                            maxWidth: '100%',
                            maxHeight: '100%',
                            padding: 24,
                            boxSizing: 'border-box',
                            transform: `translate(${pose.x}px, ${pose.y}px) scale(${pose.scale})`,
                            transformOrigin: 'center center',
                            pointerEvents: 'none',
                        }}
                        dangerouslySetInnerHTML={{ __html: safeSvg }}
                    />
                ) : (
                    <Text style={styles.hint}>{source}</Text>
                )}
            </View>
            <View style={styles.controls}>
                <Text numberOfLines={2} style={styles.hint}>{t('markdown.mermaidPreviewHint')}</Text>
                <Pressable testID="mermaid-preview-zoom-out" accessibilityRole="button" accessibilityLabel="−" onPress={() => update({ ...current.current, scale: current.current.scale - ZOOM_STEP }, true)} style={buttonStyle}>
                    <Text style={styles.controlText}>−</Text>
                </Pressable>
                <Pressable testID="mermaid-preview-reset" accessibilityRole="button" accessibilityLabel={t('common.reset')} onPress={() => update(initialPose, true)} style={buttonStyle}>
                    <Text style={styles.controlText}>{Math.round(pose.scale * 100)}%</Text>
                </Pressable>
                <Pressable testID="mermaid-preview-zoom-in" accessibilityRole="button" accessibilityLabel="+" onPress={() => update({ ...current.current, scale: current.current.scale + ZOOM_STEP }, true)} style={buttonStyle}>
                    <Text style={styles.controlText}>+</Text>
                </Pressable>
            </View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    container: { backgroundColor: theme.colors.surface, borderRadius: 16, overflow: 'hidden', borderWidth: 1, borderColor: theme.colors.divider },
    toolbar: { height: 50, flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: 16, paddingRight: 4, borderBottomWidth: 1, borderBottomColor: theme.colors.divider },
    title: { color: theme.colors.text, flex: 1, fontSize: 14, fontWeight: '600' },
    button: { minWidth: 44, height: 40, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10, borderRadius: 10 },
    buttonText: { color: theme.colors.textSecondary, fontSize: 13 },
    frame: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
    controls: { height: 50, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, borderTopWidth: 1, borderTopColor: theme.colors.divider },
    hint: { color: theme.colors.textSecondary, fontSize: 12, flex: 1, paddingHorizontal: 8 },
    controlText: { color: theme.colors.text, fontSize: 15 },
}));
