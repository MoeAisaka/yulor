/**
 * Pure viewport-clamped geometry helpers for desktop Web hover tooltips.
 */

export type HoverTooltipPlacement = 'bottom' | 'top' | 'right';

export interface TooltipRect {
    left: number;
    top: number;
    width: number;
    height: number;
}

export interface TooltipSize {
    width: number;
    height: number;
}

export interface TooltipPosition {
    left: number;
    top: number;
    placement: HoverTooltipPlacement;
}

export const HOVER_TOOLTIP_OPEN_DELAY_MS = 180;
export const HOVER_TOOLTIP_WARM_WINDOW_MS = 400;
export const HOVER_TOOLTIP_GAP_PX = 7;
export const HOVER_TOOLTIP_EDGE_PADDING_PX = 8;

function clamp(value: number, min: number, max: number): number {
    if (!Number.isFinite(value)) return min;
    return Math.min(Math.max(value, min), max);
}

/**
 * Computes fixed viewport coordinates for a floating tooltip pill anchored to `anchor`:
 * - Centers horizontally on the anchor, then clamps within `[edgePadding, viewport.width - tip.width - edgePadding]`
 *   so right-edge or left-edge toolbar icons never clip off screen.
 * - Prefers `preferredPlacement` (`bottom` for top headers), automatically flipping to the opposite side
 *   when there is insufficient space on the preferred side and more room on the opposite side.
 * - `right` sits beside the anchor, for a column of icons whose neighbours are above and below.
 */
export function computeHoverTooltipPosition(input: {
    anchor: TooltipRect;
    tip: TooltipSize;
    viewport: TooltipSize;
    preferredPlacement?: HoverTooltipPlacement;
    gap?: number;
    edgePadding?: number;
}): TooltipPosition {
    const gap = input.gap ?? HOVER_TOOLTIP_GAP_PX;
    const edgePadding = input.edgePadding ?? HOVER_TOOLTIP_EDGE_PADDING_PX;
    const preferred = input.preferredPlacement ?? 'bottom';

    const tipWidth = Math.max(0, input.tip.width);
    const tipHeight = Math.max(0, input.tip.height);
    const viewportWidth = Math.max(0, input.viewport.width);
    const viewportHeight = Math.max(0, input.viewport.height);

    if (preferred === 'right') {
        const rightLeft = input.anchor.left + input.anchor.width + gap;
        if (rightLeft + tipWidth + edgePadding <= viewportWidth) {
            const middle = input.anchor.top + input.anchor.height / 2 - tipHeight / 2;
            return {
                left: Math.round(rightLeft),
                top: Math.round(clamp(middle, edgePadding, Math.max(edgePadding, viewportHeight - tipHeight - edgePadding))),
                placement: 'right',
            };
        }
    }

    const idealLeft = input.anchor.left + input.anchor.width / 2 - tipWidth / 2;
    const maxLeft = Math.max(edgePadding, viewportWidth - tipWidth - edgePadding);
    const left = Math.round(clamp(idealLeft, edgePadding, maxLeft));

    const bottomTop = input.anchor.top + input.anchor.height + gap;
    const topTop = input.anchor.top - gap - tipHeight;
    const fitsBottom = bottomTop + tipHeight + edgePadding <= viewportHeight;
    const fitsTop = topTop >= edgePadding;

    let placement: HoverTooltipPlacement = preferred === 'right' ? 'bottom' : preferred;
    if (placement === 'bottom' && !fitsBottom && fitsTop) {
        placement = 'top';
    } else if (placement === 'top' && !fitsTop && fitsBottom) {
        placement = 'bottom';
    }

    const rawTop = placement === 'bottom' ? bottomTop : topTop;
    const maxTop = Math.max(edgePadding, viewportHeight - tipHeight - edgePadding);
    const top = Math.round(clamp(rawTop, edgePadding, maxTop));

    return { left, top, placement };
}
