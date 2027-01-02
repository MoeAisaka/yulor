import * as React from 'react';
import { currentMotion } from '@/hooks/usePaneMotion';
import { motionDuration } from '@/sync/personalization';
import { watchMotionOff } from '@/utils/lmc/sessionListMotion';
import { Platform, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';

type Box = { x: number; width: number };
type SegmentNode = { offsetLeft: number; offsetWidth: number };
const isSegmentNode = (node: unknown): node is SegmentNode => typeof (node as SegmentNode | null)?.offsetLeft === 'number';

export interface SlidingThumbState {
    /** Where the thumb sits; null until the active segment has been measured. */
    box: Box | null;
    /** Off for the first placement, so the thumb never flies in from the corner. */
    armed: boolean;
    /** Spread on each segment, with the same key that is passed as `activeKey`. */
    segmentProps: (key: string) => { ref: (node: unknown) => void; onLayout: (event: LayoutChangeEvent) => void };
}

/**
 * Places one shared thumb under the active segment of a hand-drawn strip, the same
 * way `SettingsSegmentedControl` does: on Web it is read from the DOM in the layout
 * phase, elsewhere from `onLayout`. Until `box` is known the strip paints the active
 * segment itself, so a selection is always visible. `activeKey` null means none.
 */
export function useSlidingThumb(activeKey: string | null, layoutKey: string): SlidingThumbState {
    const web = Platform.OS === 'web';
    const nodes = React.useRef(new Map<string, unknown>());
    const handlers = React.useRef(new Map<string, ReturnType<SlidingThumbState['segmentProps']>>());
    const [placed, setPlaced] = React.useState<Box | null>(null);
    const [layouts, setLayouts] = React.useState<Partial<Record<string, Box>>>({});
    const [armed, setArmed] = React.useState(false);

    const place = React.useCallback(() => {
        const node = web && activeKey !== null ? nodes.current.get(activeKey) : null;
        if (!isSegmentNode(node) || node.offsetWidth <= 0) { setPlaced(null); return; }
        const next = { x: node.offsetLeft, width: node.offsetWidth };
        setPlaced((prev) => (prev && prev.x === next.x && prev.width === next.width ? prev : next));
    }, [activeKey, web]);
    const isPlaced = placed !== null;
    // After every commit: a relabelled or recounted sibling moves the thumb too.
    React.useLayoutEffect(() => { if (web) place(); });
    React.useEffect(() => {
        if (!web || typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(place);
        nodes.current.forEach((node) => { if (node instanceof Element) observer.observe(node); });
        return () => observer.disconnect();
    }, [place, web, layoutKey, isPlaced]);

    React.useEffect(() => {
        if (!isPlaced) { setArmed(false); return; }
        if (typeof requestAnimationFrame !== 'function') { setArmed(true); return; }
        const frame = requestAnimationFrame(() => setArmed(true));
        return () => cancelAnimationFrame(frame);
    }, [isPlaced]);

    const segmentProps = React.useCallback((key: string) => {
        const known = handlers.current.get(key);
        if (known) return known;
        const created = {
            ref: (node: unknown) => { if (node) nodes.current.set(key, node); else nodes.current.delete(key); },
            onLayout: (event: LayoutChangeEvent) => {
                const { x, width } = event.nativeEvent.layout;
                setLayouts((prev) => (prev[key]?.x === x && prev[key]?.width === width ? prev : { ...prev, [key]: { x, width } }));
            },
        };
        handlers.current.set(key, created);
        return created;
    }, []);

    const box = placed ?? (activeKey !== null ? layouts[activeKey] ?? null : null);
    return { box, armed: !placed || armed, segmentProps };
}

const THUMB_MS = 200;
const THUMB_EASE = 'cubic-bezier(.16, 1, .3, 1)';

/** Where a moving thumb is right now. */
function currentX(node: HTMLElement, fallback: number): number {
    const values = /^matrix(3d)?\((.+)\)$/.exec(getComputedStyle(node).transform);
    const x = values ? Number(values[2].split(',')[values[1] ? 12 : 4]) : NaN;
    return Number.isFinite(x) ? x : fallback;
}

/**
 * The moving part. On the web one script animation of its transform carries every move, so there is never a
 * second one underneath to fall back to. A new choice takes over from wherever the thumb is at that moment.
 * The width is the next segment's from the start and is not animated: stretching would bend the round ends.
 * Render it before the segments so their labels stay on top.
 * `inset` trims both ends, e.g. for an underline that follows the label.
 */
export function SlidingThumb({ state, style, inset = 0, testID }: {
    state: SlidingThumbState;
    style: StyleProp<ViewStyle>;
    inset?: number;
    testID?: string;
}) {
    const { box, armed } = state;
    const web = Platform.OS === 'web';
    const nodeRef = React.useRef<View>(null);
    const lastRef = React.useRef<Box | null>(null);
    const movingRef = React.useRef<Animation | null>(null);
    const unwatchRef = React.useRef<(() => void) | null>(null);
    const halt = React.useCallback(() => {
        unwatchRef.current?.();
        unwatchRef.current = null;
        movingRef.current?.cancel();
        movingRef.current = null;
    }, []);
    const placed = box !== null;
    const x = box ? box.x + inset : 0;
    const width = box ? Math.max(0, box.width - inset * 2) : 0;
    React.useLayoutEffect(() => {
        if (!web) return;
        const node = nodeRef.current as unknown as HTMLElement | null;
        const last = lastRef.current;
        const moving = movingRef.current;
        lastRef.current = placed ? { x, width } : null;
        // Read before the old animation goes: with it goes the place it had reached.
        const at = last && moving?.playState === 'running' && node ? currentX(node, last.x) : last?.x;
        halt();
        const duration = motionDuration(currentMotion(), THUMB_MS);
        if (!placed || !armed || !last || at === undefined || duration <= 0 || typeof node?.animate !== 'function') return;
        // Growing towards the left it keeps its right end, so it never reaches past the strip on that side.
        const from = x < at && width > last.width ? Math.max(x, at + last.width - width) : at;
        if (Math.abs(from - x) < 0.5) return;
        const next = node.animate(
            [{ transform: `translate3d(${from}px, 0, 0)` }, { transform: `translate3d(${x}px, 0, 0)` }],
            { duration, easing: THUMB_EASE },
        );
        movingRef.current = next;
        next.onfinish = () => { if (movingRef.current === next) halt(); };
        // Motion can be switched off while it is under way, with no new place to render.
        unwatchRef.current = watchMotionOff(halt);
    }, [armed, halt, placed, web, width, x]);
    React.useEffect(() => halt, [halt]);
    if (!box) return null;
    return (
        <View
            ref={nodeRef}
            testID={testID}
            pointerEvents="none"
            {...(web ? ({ dataSet: { yulorSegmentThumb: 'true', armed: armed ? 'true' : 'false' } } as object) : {})}
            style={[
                { position: 'absolute', left: 0, width },
                style,
                { transform: web ? (`translate3d(${x}px, 0, 0)` as unknown as ViewStyle['transform']) : [{ translateX: x }] },
                // The stylesheet's transition is for thumbs without a script; here it would run under the animation.
                web ? ({ transition: 'none' } as object) : null,
            ]}
        />
    );
}

type RowSpot = { y: number; height: number };
type RowNode = { offsetTop?: number; offsetHeight?: number } | null;

export interface SlidingRowThumbState {
    /** Null until the active row has been measured, and always on native: the list then paints the row itself. */
    spot: RowSpot | null;
    armed: boolean;
    /** The `ref` of each row, with the same key that is passed as `activeKey`. */
    rowRef: (key: string) => (node: unknown) => void;
}

/** `useSlidingThumb` for a column: one shared thumb behind the active row of a vertical list. */
export function useSlidingRowThumb(activeKey: string | null): SlidingRowThumbState {
    const nodes = React.useRef(new Map<string, RowNode>());
    const refs = React.useRef(new Map<string, (node: unknown) => void>());
    const [spot, setSpot] = React.useState<RowSpot | null>(null);
    const [armed, setArmed] = React.useState(false);
    // After every commit, because a row that turns up later moves the ones under it.
    React.useLayoutEffect(() => {
        const node = Platform.OS === 'web' && activeKey !== null ? nodes.current.get(activeKey) : null;
        const next = node && typeof node.offsetTop === 'number' && node.offsetHeight ? { y: node.offsetTop, height: node.offsetHeight } : null;
        setSpot((prev) => (prev?.y === next?.y && prev?.height === next?.height ? prev : next));
    });
    const placed = spot !== null;
    React.useEffect(() => {
        if (!placed) { setArmed(false); return; }
        if (typeof requestAnimationFrame !== 'function') { setArmed(true); return; }
        const frame = requestAnimationFrame(() => setArmed(true));
        return () => cancelAnimationFrame(frame);
    }, [placed]);
    const rowRef = React.useCallback((key: string) => {
        const known = refs.current.get(key);
        if (known) return known;
        const created = (node: unknown) => { nodes.current.set(key, node as RowNode); };
        refs.current.set(key, created);
        return created;
    }, []);
    return { spot, armed, rowRef };
}

/** The moving part of `useSlidingRowThumb`. Render it before the rows, which need `zIndex: 1`. */
export function SlidingRowThumb({ state: { spot, armed }, style, testID }: { state: SlidingRowThumbState; style: StyleProp<ViewStyle>; testID?: string }) {
    if (!spot) return null;
    return (
        <View
            testID={testID}
            pointerEvents="none"
            {...({ dataSet: { yulorSegmentThumb: 'true', armed: String(armed) } } as object)}
            style={[{ position: 'absolute', left: 0, right: 0, top: 0, height: spot.height, transform: [{ translateY: spot.y }] }, style]}
        />
    );
}
