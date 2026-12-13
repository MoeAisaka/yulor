import * as React from 'react';
import { Platform, useWindowDimensions } from 'react-native';

export type PopoverPhase = 'entering' | 'open' | 'closing';
export type PopoverOrigin =
    | 'top-left'
    | 'top-right'
    | 'top-center'
    | 'bottom-left'
    | 'bottom-right'
    | 'bottom-center';
export type PopoverDirection = 'up' | 'down';

export interface AnchorRect {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface UntransformedElementRect {
    x: number;
    y: number;
    width: number;
}

/**
 * Read a Web element's settled viewport rect ignoring its own CSS transform
 * (for example FloatingSessionDrawer's slide-in translateX), so popovers
 * anchored to an animating drawer still align flush with its resting edges.
 */
export function measureUntransformedElementRect(node: unknown): UntransformedElementRect | null {
    if (!node || typeof node !== 'object') return null;
    const el = node as Partial<HTMLElement>;
    if (
        typeof el.offsetLeft !== 'number'
        || typeof el.offsetTop !== 'number'
        || typeof el.offsetWidth !== 'number'
        || el.offsetWidth <= 0
    ) {
        return null;
    }
    const offsetParent = el.offsetParent as HTMLElement | null | undefined;
    if (offsetParent && typeof offsetParent.getBoundingClientRect === 'function') {
        const parentRect = offsetParent.getBoundingClientRect();
        const isDocRoot = typeof document !== 'undefined'
            && (offsetParent === document.body || offsetParent === document.documentElement);
        const scrollLeft = isDocRoot ? 0 : (offsetParent.scrollLeft || 0);
        const scrollTop = isDocRoot ? 0 : (offsetParent.scrollTop || 0);
        return {
            x: parentRect.left + (offsetParent.clientLeft || 0) - scrollLeft + el.offsetLeft,
            y: parentRect.top + (offsetParent.clientTop || 0) - scrollTop + el.offsetTop,
            width: el.offsetWidth,
        };
    }
    return {
        x: el.offsetLeft,
        y: el.offsetTop,
        width: el.offsetWidth,
    };
}

export interface VisualViewportBounds {
    width: number;
    height: number;
    offsetLeft: number;
    offsetTop: number;
    layoutWidth: number;
    layoutHeight: number;
}

function prefersReducedMotionWeb(): boolean {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof document === 'undefined') {
        return false;
    }
    if (document.documentElement?.getAttribute('data-lmc-motion') === 'off') {
        return true;
    }
    try {
        return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    } catch {
        return false;
    }
}

/**
 * Keeps a popover mounted briefly during its close transition so secondary menus
 * animate smoothly both when opening and when closing on Web and Native.
 */
export function usePopoverPresence(
    open: boolean,
    exitMs = 155,
): { mounted: boolean; phase: PopoverPhase } {
    const [mounted, setMounted] = React.useState(open);
    const [phase, setPhase] = React.useState<PopoverPhase>(open ? 'open' : 'closing');
    const mountedRef = React.useRef(mounted);
    mountedRef.current = mounted;
    const exitTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const enterRafRef = React.useRef<number | null>(null);
    const enterRaf2Ref = React.useRef<number | null>(null);

    React.useEffect(() => {
        const clearPending = () => {
            if (exitTimerRef.current !== null) {
                clearTimeout(exitTimerRef.current);
                exitTimerRef.current = null;
            }
            if (typeof cancelAnimationFrame === 'function') {
                if (enterRafRef.current !== null) cancelAnimationFrame(enterRafRef.current);
                if (enterRaf2Ref.current !== null) cancelAnimationFrame(enterRaf2Ref.current);
            }
            enterRafRef.current = null;
            enterRaf2Ref.current = null;
        };

        clearPending();

        if (open) {
            mountedRef.current = true;
            setMounted(true);
            if (Platform.OS !== 'web' || prefersReducedMotionWeb() || typeof requestAnimationFrame !== 'function') {
                setPhase('open');
            } else {
                setPhase('entering');
                enterRafRef.current = requestAnimationFrame(() => {
                    enterRaf2Ref.current = requestAnimationFrame(() => {
                        setPhase('open');
                    });
                });
            }
            return clearPending;
        }

        if (!mountedRef.current) {
            setPhase('closing');
            return clearPending;
        }

        const effectiveExitMs = (Platform.OS !== 'web' || prefersReducedMotionWeb() || exitMs <= 0) ? 0 : exitMs;
        if (effectiveExitMs === 0) {
            setPhase('closing');
            mountedRef.current = false;
            setMounted(false);
            return clearPending;
        }

        setPhase('closing');
        exitTimerRef.current = setTimeout(() => {
            exitTimerRef.current = null;
            mountedRef.current = false;
            setMounted(false);
        }, effectiveExitMs);

        return clearPending;
    }, [open, exitMs]);

    return { mounted, phase };
}

/**
 * Web `dataSet` props consumed by `sources/interaction.css` for smooth directional
 * scale+translate+opacity open & close animations on secondary menus/popovers.
 */
export function popoverMotionDataSet(
    phase: PopoverPhase,
    origin: PopoverOrigin = 'bottom-right',
    dir: PopoverDirection = origin.startsWith('top') ? 'down' : 'up',
): Record<string, any> {
    if (Platform.OS !== 'web') return {};
    return {
        dataSet: {
            yulorPopover: 'true',
            state: phase,
            origin,
            dir,
        },
    };
}

export function popoverBackdropDataSet(phase: PopoverPhase): Record<string, any> {
    if (Platform.OS !== 'web') return {};
    return {
        dataSet: {
            yulorPopoverBackdrop: 'true',
            state: phase,
        },
    };
}

function readVisualViewport(fallbackWidth: number, fallbackHeight: number): VisualViewportBounds {
    if (Platform.OS !== 'web' || typeof window === 'undefined') {
        return {
            width: fallbackWidth,
            height: fallbackHeight,
            offsetLeft: 0,
            offsetTop: 0,
            layoutWidth: fallbackWidth,
            layoutHeight: fallbackHeight,
        };
    }
    const vv = window.visualViewport;
    const layoutWidth = window.innerWidth || fallbackWidth;
    const layoutHeight = window.innerHeight || fallbackHeight;
    return {
        width: vv?.width ?? layoutWidth,
        height: vv?.height ?? layoutHeight,
        offsetLeft: vv?.offsetLeft ?? 0,
        offsetTop: vv?.offsetTop ?? 0,
        layoutWidth,
        layoutHeight,
    };
}

/**
 * Tracks iOS Safari / mobile Web `visualViewport` bounds while a popover is open
 * so anchored menus never overlap the composer or hide behind the soft keyboard.
 */
export function useVisualViewportBounds(active: boolean): VisualViewportBounds {
    const { width, height } = useWindowDimensions();
    const [bounds, setBounds] = React.useState<VisualViewportBounds>(() => readVisualViewport(width, height));

    React.useEffect(() => {
        setBounds(readVisualViewport(width, height));
        if (!active || Platform.OS !== 'web' || typeof window === 'undefined') {
            return;
        }
        const update = () => setBounds(readVisualViewport(window.innerWidth || width, window.innerHeight || height));
        update();
        window.addEventListener('resize', update);
        window.visualViewport?.addEventListener('resize', update);
        window.visualViewport?.addEventListener('scroll', update);
        return () => {
            window.removeEventListener('resize', update);
            window.visualViewport?.removeEventListener('resize', update);
            window.visualViewport?.removeEventListener('scroll', update);
        };
    }, [active, width, height]);

    return bounds;
}

export interface AnchoredPopoverBox {
    left: number;
    top?: number;
    bottom?: number;
    width: number;
    maxHeight: number;
    direction: PopoverDirection;
}

/**
 * Computes fixed-position coordinates strictly within the current visual viewport
 * (accounting for iOS soft keyboard occlusion and visualViewport scroll offsets).
 */
export function computeAnchoredPopoverBox(
    anchorRect: AnchorRect | null,
    viewport: VisualViewportBounds,
    options: {
        preferredWidth: number;
        preferredMaxHeight: number;
        align?: 'left' | 'right' | 'center';
        preferredDirection?: PopoverDirection;
        margin?: number;
        gap?: number;
        fallbackBottom?: number;
    },
): AnchoredPopoverBox {
    const margin = options.margin ?? 12;
    const gap = options.gap ?? 8;
    const align = options.align ?? 'right';
    const preferredDirection = options.preferredDirection ?? 'up';

    const visLeft = viewport.offsetLeft;
    const visTop = viewport.offsetTop;
    const visRight = visLeft + viewport.width;
    const visBottom = visTop + viewport.height;

    const width = Math.max(200, Math.min(options.preferredWidth, viewport.width - margin * 2));

    if (!anchorRect) {
        const left = Math.max(visLeft + margin, visLeft + (viewport.width - width) / 2);
        const keyboardInset = Math.max(0, viewport.layoutHeight - visBottom);
        const bottom = Math.max(margin, keyboardInset + (options.fallbackBottom ?? 84));
        const maxHeight = Math.max(140, Math.min(options.preferredMaxHeight, viewport.height - (options.fallbackBottom ?? 84) - margin * 2));
        return { left, bottom, width, maxHeight, direction: 'up' };
    }

    const rawLeft = align === 'right'
        ? anchorRect.x + anchorRect.width - width
        : align === 'center'
            ? anchorRect.x + (anchorRect.width - width) / 2
            : anchorRect.x;
    const left = Math.max(visLeft + margin, Math.min(rawLeft, visRight - width - margin));

    const spaceAbove = anchorRect.y - visTop - gap - margin;
    const spaceBelow = visBottom - (anchorRect.y + anchorRect.height) - gap - margin;

    const openUp = preferredDirection === 'up'
        ? (spaceAbove >= 140 || spaceAbove >= spaceBelow)
        : !(spaceBelow >= 140 || spaceBelow >= spaceAbove);

    if (openUp) {
        const bottom = Math.max(margin, viewport.layoutHeight - anchorRect.y + gap);
        const maxHeight = Math.max(120, Math.min(options.preferredMaxHeight, Math.max(120, spaceAbove)));
        return { left, bottom, width, maxHeight, direction: 'up' };
    }

    const top = Math.max(visTop + margin, anchorRect.y + anchorRect.height + gap);
    const maxHeight = Math.max(120, Math.min(options.preferredMaxHeight, Math.max(120, spaceBelow)));
    return { left, top, width, maxHeight, direction: 'down' };
}
