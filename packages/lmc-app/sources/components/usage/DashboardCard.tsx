import * as React from 'react';
import { Platform, View, type ViewProps, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { uiSegmented } from '@/components/ui/tokens';

/** Information stays selectable; only the real actions inside a card are buttons. */
export const DashboardCard = React.forwardRef<View, ViewProps & {
    dataSet?: Record<string, string | number | undefined>;
}>(function DashboardCard({ dataSet, ...props }, ref) {
    return <View {...props} ref={ref} {...(Platform.OS === 'web' ? {
        dataSet: { ...dataSet, 'yulor-card': 'true' },
    } : {})} />;
});

export function DashboardChevron({ expanded, direction = 'down', size = 16, color }: {
    expanded: boolean; direction?: 'down' | 'forward'; size?: number; color: string;
}) {
    return <View {...(Platform.OS === 'web' ? { dataSet: { 'yulor-disclosure': 'chevron' } } : {})}
        style={{ transform: [{ rotate: `${expanded ? direction === 'forward' ? 90 : 180 : 0}deg` }] }}>
        <Ionicons name={direction === 'forward' ? 'chevron-forward' : 'chevron-down'} size={size} color={color} />
    </View>;
}

type PillRect = { x: number; y: number; width: number; height: number };
/** One curve for every sliding selection in the app. */
const PILL_EASE = uiSegmented.motion.easing;

/**
 * One selection surface that slides between controls of differing widths (Web).
 * Positions come from the DOM's unscaled offsets and are re-read after every
 * commit and resize. Until a measurement exists (first frame, native, tests)
 * `measured` is false and the selected control paints its own surface.
 * `duration` is the caller's personalization-aware motion time; 0 disables it.
 */
export function useSlidingPill(activeKey: string | null, duration: number, pillStyle: ViewStyle) {
    const containerRef = React.useRef<any>(null);
    const nodes = React.useRef(new Map<string, any>());
    const [rect, setRect] = React.useState<PillRect | null>(null);
    const [armed, setArmed] = React.useState(false);
    const rectRef = React.useRef<PillRect | null>(null);
    const measure = React.useCallback(() => {
        const node = Platform.OS === 'web' && activeKey !== null ? nodes.current.get(activeKey) : null;
        const next: PillRect | null = node && node.offsetWidth > 0
            ? { x: node.offsetLeft, y: node.offsetTop, width: node.offsetWidth, height: node.offsetHeight }
            : null;
        const previous = rectRef.current;
        if (previous === next || (previous && next
            && previous.x === next.x && previous.y === next.y
            && previous.width === next.width && previous.height === next.height)) return;
        rectRef.current = next;
        setRect(next);
    }, [activeKey]);
    React.useLayoutEffect(() => { measure(); });
    React.useEffect(() => {
        if (Platform.OS !== 'web' || typeof ResizeObserver === 'undefined' || !(containerRef.current instanceof Element)) return;
        const observer = new ResizeObserver(measure);
        observer.observe(containerRef.current);
        nodes.current.forEach(node => observer.observe(node));
        return () => observer.disconnect();
    });
    const measured = rect !== null;
    // Arm the slide one frame after the first placement so it never flies in from the corner.
    React.useEffect(() => {
        if (!measured) { setArmed(false); return; }
        if (typeof requestAnimationFrame !== 'function') { setArmed(true); return; }
        const frame = requestAnimationFrame(() => setArmed(true));
        return () => cancelAnimationFrame(frame);
    }, [measured]);
    const itemRef = (key: string) => (node: unknown) => {
        if (node) nodes.current.set(key, node);
        else nodes.current.delete(key);
    };
    const pill = rect && <View pointerEvents="none" style={[pillStyle, {
        position: 'absolute', left: 0, top: 0, width: rect.width, height: rect.height,
        transform: [{ translateX: rect.x }, { translateY: rect.y }],
        transition: armed && duration > 0
            ? ['transform', 'width', 'height', 'background-color', 'border-color'].map(property => `${property} ${duration}ms ${PILL_EASE}`).join(', ')
            : 'none',
    } as ViewStyle]} />;
    return { containerRef, itemRef, pill, measured };
}
