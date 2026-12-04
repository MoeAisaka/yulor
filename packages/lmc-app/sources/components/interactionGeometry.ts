import type { ViewStyle } from 'react-native';

/**
 * Shared hotspot overlay geometry so hover/press layers (`interaction.css ::after`)
 * never paint flush against text edges or fall back to square corners.
 */
export const HOTSPOT_ROW_RADIUS = 10;
export const HOTSPOT_ROW_PADDING_X = 12;
export const HOTSPOT_MENU_PADDING_X = 10;
export const HOTSPOT_INLINE_RADIUS = 8;
export const HOTSPOT_INLINE_PADDING_X = 8;

/** A glyph needs space around it for its feedback to remain visible. */
export const iconActionFrame = {
    width: 28, height: 28, borderRadius: HOTSPOT_INLINE_RADIUS,
    flexGrow: 0, flexShrink: 0, flexBasis: 'auto',
    alignItems: 'center', justifyContent: 'center', padding: 0,
} satisfies ViewStyle;

/** Removal actions inside a compact chip must fit within the chip's own height. */
export const smallIconActionFrame = {
    ...iconActionFrame, width: 20, height: 20, borderRadius: 6,
} satisfies ViewStyle;

export const textActionFrame = {
    minHeight: 28, borderRadius: HOTSPOT_INLINE_RADIUS, paddingHorizontal: HOTSPOT_INLINE_PADDING_X, paddingVertical: 4,
    justifyContent: 'center',
} satisfies ViewStyle;
