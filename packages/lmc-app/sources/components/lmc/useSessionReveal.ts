import * as React from 'react';

/**
 * Session pane dataset marker kept for layout/test selectors.
 *
 * Historically this hook deep-cloned the entire outgoing chat DOM (`cloneNode(true)`)
 * on every sidebar `pointerdown` and appended a full-pane `will-change: transform, opacity`
 * GPU snapshot layer on top of the incoming session. On 4K 2x HiDPI displays that doubled
 * all decoded textures during every switch (+~400 MB VRAM and 80%+ CPU spikes) and could
 * retain detached DOM snapshots when a pointerdown did not navigate.
 *
 * Session switches now rely on `SessionContentEnter`'s lightweight CSS fade-in with zero
 * DOM cloning and zero duplicate GPU backing layers.
 */
export const SESSION_SWITCH_STYLE: 'rise' | 'circle' = 'rise';

export const SESSION_REVEAL = {
    durationMs: 140,
    easing: [0.2, 0.8, 0.2, 1] as const,
    freshMs: 0,
    maxWaitMs: 0,
    dimTo: 1,
    blurPx: 0,
    rowStaggerMs: 0,
    rowDelayMs: 0,
    rowMax: 0,
    rowRisePx: 0,
    liftPx: 0,
    liftMs: 0,
    riseWaitMs: 0,
    blurFrom: 0,
    blurFull: 0,
    edgeColor: { light: '#F1F1F3', dark: 'rgba(255,255,255,0.07)' },
    edgeLinePx: 0,
    edgeGlowPx: 0,
} as const;

export const SESSION_PANE_DATASET = { lmcSessionPane: 'true' } as const;

/** Always false so SessionContentEnter plays its lightweight CSS fade cleanly. */
export function revealJustPlayed(): boolean {
    return false;
}

export function useSessionReveal(_ref: React.RefObject<unknown>, _sessionId: string): void {
    // Intentionally a zero-allocation no-op; see file header.
}
