/**
 * Geometry of the Yulor mark, in the 64×64 box every surface draws it in: two strokes that meet
 * in one stem. `brand/yulor-mark.svg`, from which `brand/render-icons.cjs` makes every icon file, has the same numbers.
 */
export const MARK_VIEWBOX = 64;
export const MARK_RX = 18.5;
/** Both strokes are round-capped lines of one width, so no end and no corner of the mark is ever sharp. */
export const MARK_STROKE_WIDTH = 10.2;
/** The stroke that joins: it stops short of the stem, and the gap keeps the two apart. */
export const MARK_JOIN_PATH = 'M17.2 19.2 24 27.1';
/** The stroke that runs through: the right arm bends into the stem in one piece. */
export const MARK_STEM_PATH = 'M47 19.2 38 29.7Q33 35.6 33 41.2V46.4';
/** The same mark for a 16px tab: longer, wider strokes on the pixel grid, the joining one nearly white, or it fades to a dash. */
export const MARK_FITTED = { join: 'M14 16 23 26.6', stem: 'M50 16 39.6 28.4Q34 35 34 41V48', width: 11, tint: 0.6 } as const;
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

const stroke = (d: string, color: string, width: number) => `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;

const towardWhite = (hex: string, share: number) => `#${[1, 3, 5].map((at) => {
    const value = parseInt(hex.slice(at, at + 2), 16);
    return Math.round(value + (255 - value) * share).toString(16).padStart(2, '0').toUpperCase();
}).join('')}`;

/** The mark as a standalone SVG document: the browser tab icon, and the source of every icon file. */
export function buildMarkSvg(palette: MarkPalette, options?: { activeBadge?: boolean; fitted?: boolean }): string {
    const rim = markRimRect(MARK_RX);
    const mark = `<rect width="64" height="64" rx="${MARK_RX}" fill="url(#g)"/>`
        + (options?.fitted
            ? stroke(MARK_FITTED.join, towardWhite(palette.dot, MARK_FITTED.tint), MARK_FITTED.width) + stroke(MARK_FITTED.stem, '#FFFFFF', MARK_FITTED.width)
            : `<rect x="${rim.x}" y="${rim.y}" width="${rim.width}" height="${rim.height}" rx="${rim.rx}" fill="none" stroke="url(#r)" stroke-width="${MARK_RIM_WIDTH}"/>`
                + stroke(MARK_JOIN_PATH, palette.dot, MARK_STROKE_WIDTH) + stroke(MARK_STEM_PATH, '#FFFFFF', MARK_STROKE_WIDTH));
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
