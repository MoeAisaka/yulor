/**
 * The frame every "work" block in the transcript shares: the process timeline
 * and the thinking card. One source, so their outer edges and first glyphs line up.
 */
export const PROCESS_SURFACE_FRAME = { marginHorizontal: 16, marginVertical: 4, paddingHorizontal: 14, borderRadius: 10 } as const;
/** Inset of a row inside that frame. */
export const PROCESS_ROW_INSET = 8;
/** Where a row's first glyph falls when the row itself runs to the frame's edges. */
export const PROCESS_CONTENT_INSET = PROCESS_SURFACE_FRAME.paddingHorizontal + PROCESS_ROW_INSET;
