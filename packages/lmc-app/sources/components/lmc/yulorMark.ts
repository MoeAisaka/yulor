/**
 * Geometry of the Yulor mark, in the 64×64 box every surface draws it in: two strokes that meet
 * in one stem. `public/yulor-icon.svg` and every rasterized icon are made from the same numbers.
 */
export const MARK_VIEWBOX = 64;
export const MARK_RX = 16;
/** The stroke that joins: it stops short of the stem, and the gap keeps the two apart. */
export const MARK_JOIN_PATH = 'M12.83 16.97Q11.8 15.5 13.6 15.5L20.9 15.5Q22.7 15.5 23.73 16.97L30.41 26.52Q30.7 26.93 30.41 27.34L25.77 33.98Q25.25 34.71 24.73 33.98Z';
/** The stroke that runs through: the right arm and the stem in one piece. */
export const MARK_STEM_PATH = 'M40.27 16.97Q41.3 15.5 43.1 15.5L50.4 15.5Q52.2 15.5 51.17 16.97L37.9 35.92Q37.1 37.07 37.1 38.47L37.1 47.7Q37.1 49.5 35.3 49.5L28.7 49.5Q26.9 49.5 26.9 47.7L26.9 36.97Q26.9 36.07 27.42 35.33Z';
/** Direction of the surface gradient: light from the top left, never a flat diagonal. */
export const MARK_GRADIENT = { x1: '0.15', y1: '0', x2: '0.85', y2: '1' } as const;
/** The hairline of light just inside the edge. */
export const MARK_RIM_WIDTH = 1;
export const MARK_RIM_STOPS = [
    { offset: '0%', opacity: 0.34 },
    { offset: '45%', opacity: 0.04 },
    { offset: '100%', opacity: 0.08 },
] as const;

export interface MarkPalette { start: string; end: string; dot: string }

/** The rim follows the corner of the surface, half its own width inside. */
export function markRimRect(rx: number) {
    const inset = MARK_RIM_WIDTH / 2;
    return { x: inset, y: inset, width: MARK_VIEWBOX - MARK_RIM_WIDTH, height: MARK_VIEWBOX - MARK_RIM_WIDTH, rx: Math.max(0, rx - inset) };
}

/** The mark as a standalone SVG document: the browser tab icon, and the source of every icon file. */
export function buildMarkSvg(palette: MarkPalette, options?: { activeBadge?: boolean }): string {
    const rim = markRimRect(MARK_RX);
    const mark = `<rect width="64" height="64" rx="${MARK_RX}" fill="url(#g)"/>`
        + `<rect x="${rim.x}" y="${rim.y}" width="${rim.width}" height="${rim.height}" rx="${rim.rx}" fill="none" stroke="url(#r)" stroke-width="${MARK_RIM_WIDTH}"/>`
        + `<path d="${MARK_JOIN_PATH}" fill="${palette.dot}"/>`
        + `<path d="${MARK_STEM_PATH}" fill="#FFFFFF"/>`;
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs>'
        + `<linearGradient id="g" x1="${MARK_GRADIENT.x1}" y1="${MARK_GRADIENT.y1}" x2="${MARK_GRADIENT.x2}" y2="${MARK_GRADIENT.y2}">`
        + `<stop stop-color="${palette.start}"/><stop offset="1" stop-color="${palette.end}"/></linearGradient>`
        + '<linearGradient id="r" x1="0" y1="0" x2="0" y2="1">'
        + MARK_RIM_STOPS.map((stop) => `<stop offset="${stop.offset}" stop-color="#FFFFFF" stop-opacity="${stop.opacity}"/>`).join('')
        + '</linearGradient>'
        // The badge is cut out of the mark rather than ringed in white, so it sits right on light and dark tab bars.
        + (options?.activeBadge ? '<mask id="m"><rect width="64" height="64" fill="#FFFFFF"/><circle cx="51" cy="13" r="15" fill="#000000"/></mask>' : '')
        + '</defs>'
        + (options?.activeBadge ? `<g mask="url(#m)">${mark}</g><circle cx="51" cy="13" r="11.5" fill="#FF3B30"/>` : mark)
        + '</svg>';
}
