import { Platform, type ViewStyle } from 'react-native';

const web = Platform.OS === 'web';

/** Spread on a meter's fill, next to `progressFillStyle`: it glides to the next value (interaction.css). */
export const PROGRESS_FILL = (web ? { dataSet: { yulorProgressFill: 'true' } } : {}) as object;

/**
 * How far a meter is filled, from 0 to 1. On the web the fill is as long as its track and slides in from
 * the left, which the browser can do without laying anything out; the track has to clip. Its leading
 * corner stays round at every value, which a stretched fill's would not.
 */
export function progressFillStyle(ratio: number): ViewStyle {
    const percent = Math.round(Math.min(1, Math.max(0, ratio)) * 1000) / 10;
    return web
        ? { width: '100%', transform: `translate3d(${percent - 100}%, 0, 0)` as unknown as ViewStyle['transform'] }
        : { width: `${percent}%` };
}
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
