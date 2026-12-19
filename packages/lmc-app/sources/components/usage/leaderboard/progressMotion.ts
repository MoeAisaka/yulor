import { Platform } from 'react-native';

const web = Platform.OS === 'web';

/** Spread on a meter's fill: its width glides to the next value (interaction.css). */
export const PROGRESS_FILL = (web ? { dataSet: { yulorProgressFill: 'true' } } : {}) as object;
/** Spread on an SVG stroke whose length is set by `strokeDashoffset`. SVG nodes take raw attributes. */
export const PROGRESS_ARC = (web ? { 'data-yulor-progress-arc': 'true' } : {}) as object;

/**
 * Dash props that draw `ratio` of a stroke. Only the offset changes with the value, so it can
 * be transitioned; the gap is twice the length so a round cap never shows at the far end.
 */
export function arcDash(length: number, ratio: number) {
    return {
        strokeDasharray: `${length.toFixed(2)} ${(length * 2).toFixed(2)}`,
        strokeDashoffset: Number((length * (1 - ratio)).toFixed(2)),
    };
}
