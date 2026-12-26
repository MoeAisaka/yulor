import * as React from 'react';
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

/**
 * The moving part: transform and width only, driven by `[data-yulor-segment-thumb]`
 * in interaction.css. Render it before the segments so their labels stay on top.
 * `inset` trims both ends, e.g. for an underline that follows the label.
 */
export function SlidingThumb({ state, style, inset = 0, testID }: {
    state: SlidingThumbState;
    style: StyleProp<ViewStyle>;
    inset?: number;
    testID?: string;
}) {
    const { box, armed } = state;
    if (!box) return null;
    const web = Platform.OS === 'web';
    const x = box.x + inset;
    return (
        <View
            testID={testID}
            pointerEvents="none"
            {...(web ? ({ dataSet: { yulorSegmentThumb: 'true', armed: armed ? 'true' : 'false' } } as object) : {})}
            style={[
                { position: 'absolute', left: 0, width: Math.max(0, box.width - inset * 2) },
                style,
                { transform: web ? (`translate3d(${x}px, 0, 0)` as unknown as ViewStyle['transform']) : [{ translateX: x }] },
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
