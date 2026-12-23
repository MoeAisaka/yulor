export interface VisibleBottomDockInput {
    /** Total measured height of the composer block (status rows + AgentInput). */
    composerHeight: number;
    /** Measured height of always-visible status rows directly above AgentInput (MCP sync / dictation). */
    composerTopStatusHeight: number;
    /** Top container padding inside AgentInput (CONTAINER_TOP_PADDING). */
    composerTopPadding: number;
    /** Measured height of the scroll-faded AgentInputContextChips wrapper inside AgentInput. */
    composerContextChipsHeight: number;
    /** Measured height of always-visible floating overlays stacked directly above composer. */
    pinnedOverlaysHeight: number;
    /** Measured height of scroll-faded floating overlays stacked above pinned overlays. */
    fadedOverlaysHeight: number;
    /** Whether scroll-faded overlays and AgentInputContextChips are currently visible (opacity 1). */
    showBottomDockDetails: boolean;
}

/**
 * Computes the visual height of the floating bottom dock from pure self-height
 * measurements (never relying on sibling `layout.y`, which react-native-web's
 * ResizeObserver does not update when overlays above mount or resize).
 *
 * - Invisible faded overlays (`showBottomDockDetails === false`) are excluded so
 *   the scroll-to-bottom button and bottom veil never float over empty space.
 * - Any visible floating overlay (pinned always-visible strips, or faded overlays
 *   while visible) lifts the anchor cleanly to its top edge.
 */
export function computeVisibleBottomDockHeight(input: VisibleBottomDockInput): number {
    const composerHeight = Math.max(0, Math.ceil(input.composerHeight));
    const composerTopStatusHeight = Math.max(0, Math.ceil(input.composerTopStatusHeight));
    const composerTopPadding = Math.max(0, Math.ceil(input.composerTopPadding));
    const composerContextChipsHeight = Math.max(0, Math.ceil(input.composerContextChipsHeight));
    const pinnedOverlaysHeight = Math.max(0, Math.ceil(input.pinnedOverlaysHeight));
    const fadedOverlaysHeight = Math.max(0, Math.ceil(input.fadedOverlaysHeight));

    const visibleAboveComposer = pinnedOverlaysHeight
        + (input.showBottomDockDetails ? fadedOverlaysHeight : 0);

    if (visibleAboveComposer > 0) {
        return composerHeight + visibleAboveComposer;
    }
    if (composerHeight <= 0) {
        return 0;
    }
    if (composerTopStatusHeight > 0) {
        return composerHeight;
    }
    const skippedTop = input.showBottomDockDetails
        ? composerTopPadding
        : composerTopPadding + composerContextChipsHeight;
    return Math.max(0, composerHeight - skippedTop);
}
