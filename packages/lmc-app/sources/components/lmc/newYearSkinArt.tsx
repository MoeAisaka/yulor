/**
 * Vector art for the three-day New Year's Day auto-skin (Dec 31 – Jan 2, see `utils/lmc/seasonalSkin.ts`).
 *
 * Shares the element factory of `christmasSkinArt.tsx`, so the Web (`<svg>` DOM) and native
 * (`react-native-svg`) trees stay identical and native drops the Web-only `filter` / `className`.
 * Colors come only from `NEW_YEAR_SKIN_PALETTE`; every gradient/clip/filter id is scoped by the
 * caller's `React.useId()` prefix so several logos or avatars never collide.
 */
import * as React from 'react';
import { Platform } from 'react-native';
import type { NewYearSkinColors } from '@/utils/lmc/seasonalSkin';
import { resolveSvgFactory, type SvgFactory } from './christmasSkinArt';

const r2 = (n: number) => Math.round(n * 100) / 100;
const STAR4 = 'M0 -1L.24 -.24 1 0 .24 .24 0 1-.24 .24-1 0-.24-.24Z';

/** Overlay viewBox: the 64×64 logo sits in the middle of a 128×128 canvas (same as the Santa hat). */
export const NEW_YEAR_CROWN_VIEWBOX = '-32 -32 128 128';
/** Overlay viewBox over the 36-unit outer avatar box: a quarter box of room on every side. */
export const NEW_YEAR_LAUREL_VIEWBOX = '-9 -9 54 54';

/** Firework rays: `n` spokes alternating full and 62% length, starting 34% out from the center. */
export function fireworkBurstPath(r: number, n: number): string {
    let d = '';
    for (let k = 0; k < n; k += 1) {
        const a = (k * 2 * Math.PI) / n;
        const len = k % 2 ? r * 0.62 : r;
        const c = Math.cos(a);
        const s = Math.sin(a);
        d += `M${r2(c * r * 0.34)} ${r2(s * r * 0.34)}L${r2(c * len)} ${r2(s * len)}`;
    }
    return d;
}

/* ------------------------------------------------------------------------------------------ */
/* Logo Style A: gilded 3-point gala crown tilted on the top-right corner of the 64×64 squircle  */
/* ------------------------------------------------------------------------------------------ */

const CROWN_BODY = 'M-12.6-3.6L-14.2-16.4-6.9-9.7 0-21 6.9-9.7 14.2-16.4 12.6-3.6Z';
const CROWN_SHADE = 'M0-21 6.9-9.7 14.2-16.4 12.6-3.6H0Z';
const CROWN_SHEEN = 'M-11.7-5.6-12.8-13.6M-1.2-17.6-1.4-6';
const BAND_HAIRLINES = 'M-13.6-5.2H13.6M-13.6 1.2H13.6';
const BAND_SHEEN = 'M-12-3.6C-6-4.6 6-4.6 12-3.6';
const LOZENGE = 'M0-4.9 2.4-2 0 .9-2.4-2Z';
const PEARLS: ReadonlyArray<[number, number]> = [[-14.2, -16.8], [14.2, -16.8]];
const RIVETS: ReadonlyArray<[number, number]> = [[-8.2, -2], [8.2, -2]];

/**
 * Crown layers in logo user space (draw them over the squircle).
 * `idPrefix` must be unique per rendered logo (`React.useId()`).
 */
export function renderNewYearCrown(h: SvgFactory, colors: NewYearSkinColors, idPrefix: string, rx: number): React.ReactElement | null {
    const id = (name: string) => `${idPrefix}-ny-${name}`;
    const url = (name: string) => `url(#${id(name)})`;
    const isWeb = Platform.OS === 'web';
    const starlet = (key: string, r: number) => [
        h('path', { key: `${key}r`, d: fireworkBurstPath(r, 8), stroke: colors.goldHairline, strokeWidth: 0.6, strokeLinecap: 'round', fill: 'none' }),
        h('path', { key: `${key}c`, d: STAR4, transform: `scale(${r2(r * 0.42)})`, fill: colors.starletCore }),
    ];
    return h('g', { 'data-yulor-ny-crown': 'A' } as Record<string, unknown>,
        h('defs', null,
            h('linearGradient', { id: id('crown'), x1: '0', y1: '0', x2: '0', y2: '1' },
                h('stop', { offset: '0%', stopColor: colors.crownLight }),
                h('stop', { offset: '50%', stopColor: colors.crownMid }),
                h('stop', { offset: '100%', stopColor: colors.crownDeep }),
            ),
            h('linearGradient', { id: id('gold'), x1: '0', y1: '0', x2: '1', y2: '1' },
                h('stop', { offset: '0%', stopColor: colors.goldBright }),
                h('stop', { offset: '42%', stopColor: colors.goldLight }),
                h('stop', { offset: '78%', stopColor: colors.goldMid }),
                h('stop', { offset: '100%', stopColor: colors.goldDeep }),
            ),
            h('linearGradient', { id: id('garnet'), x1: '0', y1: '0', x2: '0', y2: '1' },
                h('stop', { offset: '0%', stopColor: colors.garnetTop }),
                h('stop', { offset: '55%', stopColor: colors.garnetMid }),
                h('stop', { offset: '100%', stopColor: colors.garnetBottom }),
            ),
            h('radialGradient', { id: id('pearl'), cx: '36%', cy: '32%', r: '75%' },
                h('stop', { offset: '0%', stopColor: colors.pearlCenter }),
                h('stop', { offset: '60%', stopColor: colors.pearlMid }),
                h('stop', { offset: '100%', stopColor: colors.pearlEdge }),
            ),
            h('radialGradient', { id: id('ruby'), cx: '35%', cy: '30%', r: '80%' },
                h('stop', { offset: '0%', stopColor: colors.rubyHighlight }),
                h('stop', { offset: '50%', stopColor: colors.rubyMid }),
                h('stop', { offset: '100%', stopColor: colors.rubyShade }),
            ),
            h('clipPath', { id: id('clip') },
                h('rect', { width: 64, height: 64, rx }),
            ),
            isWeb && h('filter', { id: id('drop'), x: '-30%', y: '-30%', width: '160%', height: '160%' },
                h('feDropShadow', { dx: 0, dy: 0.9, stdDeviation: 0.9, floodColor: colors.dropShadow }),
            ),
            isWeb && h('filter', { id: id('blur'), x: '-50%', y: '-50%', width: '200%', height: '200%' },
                h('feGaussianBlur', { stdDeviation: 2.2 }),
            ),
        ),
        // Soft contact shadow under the band, clipped to the squircle.
        h('g', { clipPath: url('clip') },
            h('ellipse', {
                cx: 45.4, cy: 8.6, rx: 16, ry: 4.4,
                transform: 'rotate(18 46 8)',
                fill: colors.contactShadow,
                opacity: isWeb ? 0.2 : 0.12,
                filter: url('blur'),
            }),
        ),
        h('g', { transform: 'translate(47 3.5) rotate(18)', filter: url('drop') },
            h('path', { d: CROWN_BODY, fill: url('crown'), stroke: colors.crownStroke, strokeOpacity: 0.55, strokeWidth: 0.5, strokeLinejoin: 'round' }),
            h('path', { d: CROWN_SHADE, fill: colors.crownShade, opacity: 0.2 }),
            h('path', { d: CROWN_SHEEN, stroke: colors.crownHighlight, strokeOpacity: 0.5, strokeWidth: 0.9, strokeLinecap: 'round', fill: 'none' }),
            h('rect', { x: -14.4, y: -5.8, width: 28.8, height: 7.6, rx: 2.1, fill: url('garnet') }),
            h('path', { d: BAND_HAIRLINES, stroke: colors.goldHairline, strokeWidth: 0.6, strokeLinecap: 'round', fill: 'none' }),
            h('path', { d: BAND_SHEEN, stroke: colors.bandSheen, strokeOpacity: 0.16, strokeWidth: 0.9, strokeLinecap: 'round', fill: 'none' }),
            ...RIVETS.map(([cx, cy]) => h('circle', { key: `rv${cx}`, cx, cy, r: 0.95, fill: url('gold') })),
            h('path', { d: LOZENGE, fill: url('gold') }),
            h('circle', { cx: 0, cy: -2, r: 0.85, fill: url('ruby'), 'data-yulor-ny-jewel': 'true' } as Record<string, unknown>),
            ...PEARLS.map(([cx, cy]) => h('circle', { key: `pl${cx}`, cx, cy, r: 2.15, fill: url('pearl') })),
            // Star tip pivots on its own center (local 0,0) so the twinkle / kick spins in place.
            h('g', { transform: 'translate(0 -22)' },
                h('g', { className: 'yulor-ny-star', 'data-yulor-ny-star': 'true' } as Record<string, unknown>,
                    h('path', { d: STAR4, transform: 'scale(3.7)', fill: url('gold') }),
                    h('circle', { r: 0.75, fill: colors.starCore }),
                ),
            ),
        ),
        h('g', { transform: 'translate(72 -9)' },
            h('g', { className: 'yulor-ny-fw', 'data-yulor-ny-fw': '1' } as Record<string, unknown>, ...starlet('a', 4.2)),
        ),
        h('g', { transform: 'translate(79 6)' },
            h('g', { className: 'yulor-ny-fw-2', 'data-yulor-ny-fw': '2' } as Record<string, unknown>, ...starlet('b', 2.8)),
        ),
    );
}

/* ------------------------------------------------------------------------------------------ */
/* Avatar Style A: champagne-gold laurel on the lower-left arc, satin ring, gold + ruby charm     */
/* ------------------------------------------------------------------------------------------ */

const LAUREL_START = 94;
const LAUREL_END = 210;
const CHARM_ANGLE = 226;

export interface LaurelLeaf { x: number; y: number; rotate: number; d: string; rib: string; tone: 'leaf1' | 'leaf2' }
export interface LaurelGeometry {
    ringRadius: number;
    stem: string;
    leaves: LaurelLeaf[];
    base: { x: number; y: number };
    charm: { x: number; y: number };
}

function arcPoint(r: number, deg: number): [number, number] {
    const t = (deg * Math.PI) / 180;
    return [r2(18 + r * Math.cos(t)), r2(18 + r * Math.sin(t))];
}

function laurelLeaf(x: number, y: number, rotate: number, L: number, W: number, tone: LaurelLeaf['tone']): LaurelLeaf {
    const l = r2(L);
    const w = r2(W);
    return {
        x,
        y,
        rotate: r2(rotate),
        d: `M0 0C${r2(l * 0.25)} ${-w} ${r2(l * 0.7)} ${-w} ${l} 0C${r2(l * 0.7)} ${w} ${r2(l * 0.25)} ${w} 0 0Z`,
        rib: `M${r2(l * 0.12)} 0H${r2(l * 0.78)}`,
        tone,
    };
}

const laurelCache = new Map<boolean, LaurelGeometry>();

/**
 * Pure laurel geometry in the 36-unit avatar box (center 18,18). The branch grows from 94°
 * (bottom) to 210° (upper-left) and the charm sits at 226°, so the bottom-right companion
 * update dot stays clear.
 */
export function laurelFrameGeometry(ringed: boolean): LaurelGeometry {
    const cached = laurelCache.get(ringed);
    if (cached) return cached;
    const ringRadius = ringed ? 19.25 : 16.5;
    const R = ringRadius + 0.75;
    const [sx, sy] = arcPoint(R, LAUREL_START);
    const [ex, ey] = arcPoint(R, LAUREL_END);
    const leaves: LaurelLeaf[] = [];
    let i = 0;
    for (let a = LAUREL_START + 4; a <= LAUREL_END - 6; a += 9, i += 1) {
        const taper = 1 - (0.42 * (a - LAUREL_START)) / (LAUREL_END - LAUREL_START);
        const tangent = a + 90;
        const [ox, oy] = arcPoint(R, a);
        leaves.push(laurelLeaf(ox, oy, tangent - 40, 5.2 * taper, 1.3 * taper, i % 2 ? 'leaf1' : 'leaf2'));
        const [ix, iy] = arcPoint(R, a + 4);
        leaves.push(laurelLeaf(ix, iy, tangent + 46, 3.9 * taper, 1.05 * taper, i % 2 ? 'leaf2' : 'leaf1'));
    }
    leaves.push(laurelLeaf(ex, ey, LAUREL_END + 90, 3, 0.85, 'leaf1'));
    const [cx, cy] = arcPoint(ringRadius + 0.2, CHARM_ANGLE);
    const geometry: LaurelGeometry = {
        ringRadius,
        stem: `M${sx} ${sy}A${r2(R)} ${r2(R)} 0 0 1 ${ex} ${ey}`,
        leaves,
        base: { x: sx, y: sy },
        charm: { x: cx, y: cy },
    };
    laurelCache.set(ringed, geometry);
    return geometry;
}

export function renderLaurelFrame(h: SvgFactory, colors: NewYearSkinColors, idPrefix: string, ringed: boolean): React.ReactElement | null {
    const g = laurelFrameGeometry(ringed);
    const goldId = `${idPrefix}-ny-gold`;
    const rubyId = `${idPrefix}-ny-ruby`;
    const champId = `${idPrefix}-ny-champ`;
    return h('g', { 'data-yulor-ny-laurel': ringed ? 'ringed' : 'bare' } as Record<string, unknown>,
        h('defs', null,
            h('linearGradient', { id: goldId, x1: '0', y1: '0', x2: '1', y2: '1' },
                h('stop', { offset: '0%', stopColor: colors.goldBright }),
                h('stop', { offset: '42%', stopColor: colors.goldLight }),
                h('stop', { offset: '78%', stopColor: colors.goldMid }),
                h('stop', { offset: '100%', stopColor: colors.goldDeep }),
            ),
            h('radialGradient', { id: rubyId, cx: '35%', cy: '30%', r: '80%' },
                h('stop', { offset: '0%', stopColor: colors.rubyHighlight }),
                h('stop', { offset: '50%', stopColor: colors.rubyMid }),
                h('stop', { offset: '100%', stopColor: colors.rubyShade }),
            ),
            h('linearGradient', { id: champId, x1: '0', y1: '0', x2: '1', y2: '1' },
                h('stop', { offset: '0%', stopColor: colors.champ1 }),
                h('stop', { offset: '50%', stopColor: colors.champ2 }),
                h('stop', { offset: '100%', stopColor: colors.champ3 }),
            ),
        ),
        h('circle', { cx: 18, cy: 18, r: g.ringRadius, fill: 'none', stroke: colors.goldRing, strokeWidth: 0.7, opacity: 0.95 }),
        h('path', { d: g.stem, fill: 'none', stroke: colors.leafRib, strokeWidth: 0.55, strokeLinecap: 'round' }),
        ...g.leaves.map((leaf, idx) => h('g', { key: `l${idx}`, transform: `translate(${leaf.x} ${leaf.y}) rotate(${leaf.rotate})` },
            h('path', { d: leaf.d, fill: leaf.tone === 'leaf1' ? colors.leaf1 : colors.leaf2 }),
            h('path', { d: leaf.rib, stroke: colors.leafRib, strokeOpacity: 0.45, strokeWidth: 0.22, fill: 'none' }),
        )),
        h('circle', { cx: g.base.x, cy: g.base.y, r: 0.9, fill: `url(#${champId})` }),
        h('g', { transform: `translate(${g.charm.x} ${g.charm.y})`, 'data-yulor-ny-charm': 'true' } as Record<string, unknown>,
            h('path', { d: STAR4, transform: 'rotate(45) scale(1.75)', fill: `url(#${rubyId})` }),
            h('path', { d: STAR4, transform: 'scale(3)', fill: `url(#${goldId})` }),
            h('circle', { r: 0.6, fill: colors.starCore }),
        ),
    );
}

/* ------------------------------------------------------------------------------------------ */
/* Tiny champagne-gold 4-point star for the "Happy 2027!" pill                                   */
/* ------------------------------------------------------------------------------------------ */

export const NewYearStarGlyph = React.memo(function NewYearStarGlyph({ size = 10, colors }: { size?: number; colors: NewYearSkinColors }) {
    const rawId = React.useId();
    const h = resolveSvgFactory();
    if (!h) return null;
    const gradId = `ny-star-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
    return h('svg', {
        viewBox: '-1 -1 2 2',
        width: size,
        height: size,
        'aria-hidden': Platform.OS === 'web' ? true : undefined,
        'data-yulor-ny-star-glyph': 'true',
        style: Platform.OS === 'web' ? { display: 'block', flexShrink: 0 } : undefined,
    },
        h('defs', null,
            h('linearGradient', { id: gradId, x1: '0', y1: '0', x2: '1', y2: '1' },
                h('stop', { offset: '0%', stopColor: colors.starLight }),
                h('stop', { offset: '50%', stopColor: colors.starMid }),
                h('stop', { offset: '100%', stopColor: colors.starDeep }),
            ),
        ),
        h('path', { d: STAR4, fill: `url(#${gradId})` }),
    );
});
