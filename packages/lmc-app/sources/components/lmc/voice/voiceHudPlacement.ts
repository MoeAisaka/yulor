/** Where the voice HUD stands, so that it never covers the composer or its focus ring. */
import * as React from 'react';

/** The composer card in AgentInput; its focus ring is drawn just outside this box. */
const COMPOSER = '[data-yulor-focus-within="composer"]';
const EDGE = 16;
const GAP = 14;
const TIGHT_EDGE = 6;
const TIGHT_GAP = 6;
const SESSION_WIDTH = 360;
const FLOATING_WIDTH = 336;
const FALLBACK_BOTTOM = 176;
const FLOATING_BOTTOM = 84;
const FAB_STACK = 54;
const DEFAULT_HUD_HEIGHT = 136;
const MIN_PANEL_HEIGHT = 80;
const MIN_COMPACT_HEIGHT = 36;

export interface VoiceHudPlacement {
    left?: number;
    right?: number;
    top?: number;
    bottom?: number;
    width?: number;
    maxHeight?: number;
    compact?: boolean;
}

export interface ViewportMetrics {
    width: number;
    height: number;
    visualWidth?: number;
    visualHeight?: number;
    visualOffsetLeft?: number;
    visualOffsetTop?: number;
}

type Box = { left: number; top: number; width: number };

function samePlacement(a: VoiceHudPlacement | null, b: VoiceHudPlacement): boolean {
    return Boolean(
        a
        && a.left === b.left
        && a.right === b.right
        && a.top === b.top
        && a.bottom === b.bottom
        && a.width === b.width
        && a.maxHeight === b.maxHeight
        && Boolean(a.compact) === Boolean(b.compact),
    );
}

function readViewport(): ViewportMetrics {
    const vv = window.visualViewport;
    return {
        width: window.innerWidth,
        height: window.innerHeight,
        ...(vv ? {
            visualWidth: vv.width,
            visualHeight: vv.height,
            visualOffsetLeft: vv.offsetLeft,
            visualOffsetTop: vv.offsetTop,
        } : {}),
    };
}

/** Centred over the composer inside the visible viewport; caps maxHeight when vertical room is tight. */
export function placeAboveComposer(
    composer: Box | null,
    view: ViewportMetrics,
    panelHeight?: number | null,
): VoiceHudPlacement {
    const visWidth = view.visualWidth ?? view.width;
    const visHeight = view.visualHeight ?? view.height;
    const visLeft = view.visualOffsetLeft ?? 0;
    const visTop = view.visualOffsetTop ?? 0;
    const visBottom = visTop + visHeight;

    const width = Math.max(0, Math.min(SESSION_WIDTH, Math.floor(visWidth - EDGE * 2)));
    const middle = composer ? composer.left + composer.width / 2 : visLeft + visWidth / 2;
    const left = Math.round(Math.max(visLeft + EDGE, Math.min(visLeft + visWidth - EDGE - width, middle - width / 2)));
    const fullVisibleHeight = Math.max(0, Math.floor(visHeight - EDGE * 2));

    if (!composer) {
        const measured = panelHeight && panelHeight > 0 ? Math.ceil(panelHeight) : DEFAULT_HUD_HEIGHT;
        const needed = Math.min(measured, fullVisibleHeight);
        const clearance = Math.min(FALLBACK_BOTTOM, Math.max(EDGE, Math.floor(visHeight - needed - EDGE)));
        const targetBottomY = visBottom - clearance;
        const maxHeight = Math.max(0, Math.min(fullVisibleHeight, Math.floor(targetBottomY - (visTop + EDGE))));
        return { left, width, bottom: Math.round(Math.max(EDGE, view.height - targetBottomY)), maxHeight };
    }

    const targetBottomY = Math.min(composer.top - GAP, visBottom - EDGE);
    const availableAbove = targetBottomY - (visTop + EDGE);
    const minClearance = panelHeight && panelHeight > 0
        ? Math.min(MIN_PANEL_HEIGHT, Math.ceil(panelHeight))
        : MIN_PANEL_HEIGHT;
    if (availableAbove >= minClearance) {
        return {
            left,
            width,
            bottom: Math.round(view.height - targetBottomY),
            maxHeight: Math.floor(availableAbove),
        };
    }

    // Tight headroom above a tall composer: tighten safe insets, switch to compact single-row HUD,
    // and strictly cap maxHeight above the composer so the panel never overlaps the composer box.
    const tightBottomY = Math.min(composer.top - TIGHT_GAP, visBottom - TIGHT_EDGE);
    const tightAvailable = tightBottomY - (visTop + TIGHT_EDGE);
    if (tightAvailable >= MIN_COMPACT_HEIGHT) {
        return {
            left,
            width,
            bottom: Math.round(view.height - tightBottomY),
            maxHeight: Math.floor(tightAvailable),
            compact: true,
        };
    }

    // Literally < 36px exists above the composer (composer reaches the top edge or is offscreen above):
    // pin compact HUD at the top safe inset with viewport-clamped scrollable height.
    return {
        left,
        width,
        top: Math.round(visTop + TIGHT_EDGE),
        maxHeight: Math.max(MIN_COMPACT_HEIGHT, Math.floor(visHeight - TIGHT_EDGE * 2)),
        compact: true,
    };
}

/** Positions the non-session floating FAB and panel within the visible viewport (including mobile keyboards). */
export function placeFloatingHud(open: boolean, view: ViewportMetrics): VoiceHudPlacement {
    const visWidth = view.visualWidth ?? view.width;
    const visHeight = view.visualHeight ?? view.height;
    const visLeft = view.visualOffsetLeft ?? 0;
    const visTop = view.visualOffsetTop ?? 0;
    const visBottom = visTop + visHeight;
    const right = Math.round(Math.max(EDGE, view.width - (visLeft + visWidth) + EDGE));
    const keyboardInset = Math.max(0, view.height - visBottom);
    const bottom = Math.round(Math.max(FLOATING_BOTTOM, keyboardInset + EDGE));
    if (!open) return { right, bottom };
    const width = Math.max(0, Math.min(FLOATING_WIDTH, Math.floor(visWidth - EDGE * 2)));
    const fullVisibleHeight = Math.max(0, Math.floor(visHeight - EDGE * 2));
    const clearanceFromVisBottom = bottom - keyboardInset;
    const roomAboveFab = Math.floor(visHeight - clearanceFromVisBottom - FAB_STACK - EDGE);
    const maxHeight = roomAboveFab >= MIN_PANEL_HEIGHT
        ? roomAboveFab
        : Math.max(0, Math.min(fullVisibleHeight, Math.max(roomAboveFab, 0)));
    return { right, bottom, width, maxHeight };
}

function findComposer(preferred: HTMLElement | null): HTMLElement | null {
    // Screens further down the stack stay mounted without a size; a split view can show two.
    const shown = [...document.querySelectorAll<HTMLElement>(COMPOSER)].filter((node) => node.getBoundingClientRect().width > 0);
    const active = shown.find((node) => node.contains(document.activeElement));
    if (active) return active;
    if (preferred && preferred.isConnected && shown.includes(preferred)) return preferred;
    return shown[0] ?? null;
}

export function useVoiceHudPlacement(
    open: boolean,
    onSessionPage: boolean,
    active = true,
): { placement: VoiceHudPlacement; panelRef: React.RefCallback<unknown> } {
    const [placed, setPlaced] = React.useState<VoiceHudPlacement | null>(null);
    const panelNodeRef = React.useRef<HTMLElement | null>(null);
    const panelHeightRef = React.useRef<number | null>(null);
    const bindPanelRef = React.useRef<((node: HTMLElement | null) => void) | null>(null);

    const panelRef = React.useCallback((node: unknown) => {
        const el = node && typeof (node as HTMLElement).getBoundingClientRect === 'function'
            ? (node as HTMLElement)
            : null;
        panelNodeRef.current = el;
        panelHeightRef.current = el ? Math.ceil(el.getBoundingClientRect().height) || null : null;
        bindPanelRef.current?.(el);
    }, []);

    React.useLayoutEffect(() => {
        if (!active || (!open && onSessionPage) || typeof window === 'undefined') {
            bindPanelRef.current = null;
            return;
        }
        let observedComposer: HTMLElement | null = null;
        let preferredComposer: HTMLElement | null = null;
        let observedPanel: HTMLElement | null = null;

        const measurePanelHeight = (): number | null => {
            const el = panelNodeRef.current;
            if (!el || !el.isConnected) return null;
            const h = Math.max(el.scrollHeight || 0, Math.ceil(el.getBoundingClientRect().height));
            panelHeightRef.current = h > 0 ? h : panelHeightRef.current;
            return panelHeightRef.current;
        };

        const syncComposer = (): HTMLElement | null => {
            if (!onSessionPage || !open) return null;
            const next = findComposer(preferredComposer);
            if (next) preferredComposer = next;
            else if (preferredComposer && !preferredComposer.isConnected) preferredComposer = null;
            if (next !== observedComposer) {
                if (observedComposer) composerObserver?.unobserve(observedComposer);
                observedComposer = next;
                if (observedComposer) composerObserver?.observe(observedComposer);
            }
            return observedComposer;
        };

        const place = () => {
            const view = readViewport();
            const next = onSessionPage
                ? (() => {
                    const composer = syncComposer();
                    const box = composer && composer.isConnected ? composer.getBoundingClientRect() : null;
                    return placeAboveComposer(box && box.width > 0 ? box : null, view, measurePanelHeight());
                })()
                : placeFloatingHud(open, view);
            setPlaced((prev) => (samePlacement(prev, next) ? prev : next));
        };

        const composerObserver = onSessionPage && open && typeof ResizeObserver !== 'undefined'
            ? new ResizeObserver(place)
            : null;
        const panelObserver = open && typeof ResizeObserver !== 'undefined'
            ? new ResizeObserver(place)
            : null;

        const syncPanel = (el: HTMLElement | null) => {
            if (el === observedPanel) return;
            if (observedPanel) panelObserver?.unobserve(observedPanel);
            observedPanel = el;
            if (observedPanel) panelObserver?.observe(observedPanel);
            place();
        };

        bindPanelRef.current = syncPanel;
        syncPanel(panelNodeRef.current);
        place();

        window.addEventListener('resize', place);
        const vv = window.visualViewport;
        vv?.addEventListener('resize', place);
        vv?.addEventListener('scroll', place);

        const onFocusIn = () => place();
        let mutationObserver: MutationObserver | null = null;
        if (onSessionPage && open) {
            document.addEventListener('focusin', onFocusIn);
            if (typeof MutationObserver !== 'undefined' && document.body) {
                mutationObserver = new MutationObserver(() => place());
                mutationObserver.observe(document.body, { childList: true, subtree: true });
            }
        }

        return () => {
            bindPanelRef.current = null;
            window.removeEventListener('resize', place);
            vv?.removeEventListener('resize', place);
            vv?.removeEventListener('scroll', place);
            if (onSessionPage && open) {
                document.removeEventListener('focusin', onFocusIn);
            }
            composerObserver?.disconnect();
            panelObserver?.disconnect();
            mutationObserver?.disconnect();
        };
    }, [active, open, onSessionPage]);

    const fallback = onSessionPage
        ? { left: EDGE, bottom: FALLBACK_BOTTOM, width: SESSION_WIDTH }
        : { right: EDGE, bottom: FLOATING_BOTTOM, ...(open ? { width: FLOATING_WIDTH } : {}) };
    return { placement: placed ?? fallback, panelRef };
}
