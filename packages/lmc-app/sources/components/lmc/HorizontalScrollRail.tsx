import * as React from 'react';
import { Platform, ScrollView, View, type ScrollViewProps, type StyleProp, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { getCurrentLanguage } from '@/text';

/** The part of a DOM scroll container the rail reads and writes. */
export interface RailNode {
    scrollLeft: number;
    scrollWidth: number;
    clientWidth: number;
}

export interface RailWheelEvent {
    deltaX: number;
    deltaY: number;
    deltaMode: number;
    ctrlKey?: boolean;
    preventDefault: () => void;
    stopPropagation: () => void;
}

const LINE_PX = 16;
/** Sub-pixel layout leaves a fraction of a pixel of "overflow" that nobody can scroll. */
const SLACK = 1;
/** Room a selected item keeps from each edge so a chevron does not cover it. */
const REVEAL_MARGIN = 36;

export function normalizeWheelDelta(delta: number, deltaMode: number, pageWidth: number): number {
    if (deltaMode === 1) return delta * LINE_PX;
    if (deltaMode === 2) return delta * pageWidth;
    return delta;
}

export function computeRailOverflow(node: RailNode): { canScrollLeft: boolean; canScrollRight: boolean } {
    const max = node.scrollWidth - node.clientWidth;
    return {
        canScrollLeft: max > SLACK && node.scrollLeft > SLACK,
        canScrollRight: max > SLACK && max - node.scrollLeft > SLACK,
    };
}

export function railStep(clientWidth: number): number {
    return Math.max(160, Math.round(clientWidth * 0.65));
}

/**
 * Turns a wheel or trackpad movement into horizontal scroll. The event is taken
 * only while the rail can still move that way, so the page scrolls on at either end.
 */
export function handleRailWheel(node: RailNode, event: RailWheelEvent): boolean {
    // Ctrl+wheel is pinch zoom.
    if (event.ctrlKey) return false;
    const max = node.scrollWidth - node.clientWidth;
    if (max <= SLACK) return false;
    const x = normalizeWheelDelta(event.deltaX, event.deltaMode, node.clientWidth);
    const y = normalizeWheelDelta(event.deltaY, event.deltaMode, node.clientWidth);
    const delta = Math.abs(x) > Math.abs(y) ? x : y;
    const room = delta > 0 ? max - node.scrollLeft : node.scrollLeft;
    if (delta === 0 || room <= SLACK) return false;
    event.preventDefault();
    event.stopPropagation();
    node.scrollLeft = Math.min(max, Math.max(0, node.scrollLeft + delta));
    return true;
}

function smooth(): ScrollBehavior {
    return typeof document !== 'undefined' && document.documentElement?.dataset?.lmcMotion === 'off' ? 'auto' : 'smooth';
}

export interface HorizontalScrollRailProps extends Omit<ScrollViewProps, 'horizontal'> {
    /** Layout of the box that holds the strip and its arrows. */
    containerStyle?: StyleProp<ViewStyle>;
    /** The background behind the rail, so the edges fade into it. */
    fadeColor?: string;
    /** `testID` of the selected item; it is brought fully into view when it changes. */
    activeTestID?: string;
}

/**
 * A single-row horizontal strip that stays reachable with a mouse: the wheel
 * scrolls it, and fading edges with arrows show up on the sides that hide more.
 */
export const HorizontalScrollRail = React.forwardRef<ScrollView, HorizontalScrollRailProps>(function HorizontalScrollRail({
    containerStyle, fadeColor, activeTestID, children, onScroll, onLayout, onContentSizeChange, ...props
}, forwardedRef) {
    const { theme } = useUnistyles();
    const [node, setNode] = React.useState<HTMLElement | null>(null);
    const [edges, setEdges] = React.useState({ canScrollLeft: false, canScrollRight: false });

    const setRef = React.useCallback((instance: ScrollView | null) => {
        if (typeof forwardedRef === 'function') forwardedRef(instance);
        else if (forwardedRef) forwardedRef.current = instance;
        if (Platform.OS !== 'web') return;
        const target = (instance as unknown as { getScrollableNode?: () => unknown } | null)?.getScrollableNode?.() ?? instance;
        setNode(typeof (target as HTMLElement | null)?.addEventListener === 'function' ? target as HTMLElement : null);
    }, [forwardedRef]);

    const measure = React.useCallback(() => {
        if (!node) return;
        const next = computeRailOverflow(node);
        setEdges((prev) => prev.canScrollLeft === next.canScrollLeft && prev.canScrollRight === next.canScrollRight ? prev : next);
    }, [node]);

    React.useEffect(() => {
        if (!node) return;
        const onWheel = (event: WheelEvent) => { if (handleRailWheel(node, event)) measure(); };
        node.addEventListener('wheel', onWheel, { passive: false });
        node.addEventListener('scroll', measure, { passive: true });
        const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
        const watch = () => {
            resize?.observe(node);
            Array.from(node.children ?? []).forEach((child) => resize?.observe(child));
        };
        const mutation = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => { watch(); measure(); });
        mutation?.observe(node, { childList: true, subtree: true, characterData: true });
        watch();
        measure();
        return () => {
            node.removeEventListener('wheel', onWheel);
            node.removeEventListener('scroll', measure);
            resize?.disconnect();
            mutation?.disconnect();
        };
    }, [node, measure]);

    React.useEffect(() => {
        if (!node || !activeTestID || typeof requestAnimationFrame !== 'function') return;
        // After layout: the selected label may have just changed width.
        const frame = requestAnimationFrame(() => {
            const item = Array.from(node.querySelectorAll?.('[data-testid]') ?? [])
                .find((candidate) => candidate.getAttribute('data-testid') === activeTestID);
            if (!item) return;
            const rail = node.getBoundingClientRect();
            const box = item.getBoundingClientRect();
            const before = box.left - (rail.left + REVEAL_MARGIN);
            const after = box.right - (rail.right - REVEAL_MARGIN);
            const by = before < 0 ? before : after > 0 ? Math.min(after, before) : 0;
            if (by) node.scrollBy({ left: by, behavior: smooth() });
        });
        return () => cancelAnimationFrame(frame);
    }, [node, activeTestID]);

    const step = (direction: -1 | 1) => node?.scrollBy({ left: direction * railStep(node.clientWidth), behavior: smooth() });
    const fade = fadeColor ?? theme.colors.surface;

    return (
        <View style={[{ flexDirection: 'row', position: 'relative', minWidth: 0 }, containerStyle]}>
            <ScrollView
                {...props}
                ref={setRef}
                horizontal
                showsHorizontalScrollIndicator={false}
                scrollEventThrottle={16}
                onScroll={onScroll}
                onLayout={(event) => { onLayout?.(event); measure(); }}
                onContentSizeChange={(width, height) => { onContentSizeChange?.(width, height); measure(); }}
            >
                {children}
            </ScrollView>
            {edges.canScrollLeft ? <RailEdge side="left" fade={fade} onPress={() => step(-1)} /> : null}
            {edges.canScrollRight ? <RailEdge side="right" fade={fade} onPress={() => step(1)} /> : null}
        </View>
    );
});

function RailEdge({ side, fade, onPress }: { side: 'left' | 'right'; fade: string; onPress: () => void }) {
    const { theme } = useUnistyles();
    const left = side === 'left';
    const zh = getCurrentLanguage().startsWith('zh');
    return (
        <View
            pointerEvents="box-none"
            style={{
                position: 'absolute',
                top: 0,
                bottom: 1,
                width: 44,
                justifyContent: 'center',
                alignItems: left ? 'flex-start' : 'flex-end',
                ...(left ? { left: 0 } : { right: 0 }),
                ...({ backgroundImage: `linear-gradient(to ${left ? 'right' : 'left'}, ${fade} 55%, transparent)` } as object),
            }}
        >
            <Pressable
                testID={`rail-scroll-${side}`}
                accessibilityRole="button"
                accessibilityLabel={zh ? (left ? '向左滚动' : '向右滚动') : (left ? 'Scroll left' : 'Scroll right')}
                onPress={onPress}
                style={({ pressed }) => ({
                    width: 24,
                    height: 24,
                    borderRadius: 12,
                    alignItems: 'center',
                    justifyContent: 'center',
                    borderWidth: 1,
                    borderColor: theme.colors.divider,
                    backgroundColor: theme.colors.surface,
                    opacity: pressed ? 0.7 : 1,
                })}
            >
                <Ionicons name={left ? 'chevron-back' : 'chevron-forward'} size={14} color={theme.colors.textSecondary} />
            </Pressable>
        </View>
    );
}
