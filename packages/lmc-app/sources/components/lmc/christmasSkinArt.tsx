/**
 * Vector art for the three-day Christmas auto-skin (see `utils/lmc/seasonalSkin.ts`).
 *
 * Every piece is described once and rendered through a small element factory, so the
 * Web (`<svg>` DOM) and native (`react-native-svg`) trees stay identical. Colors come
 * only from `CHRISTMAS_SKIN_PALETTE`; every gradient/clip/filter id is scoped by the
 * caller's `React.useId()` prefix so several logos or avatars never collide.
 */
import * as React from 'react';
import { Platform } from 'react-native';
import type { ChristmasSkinColors } from '@/utils/lmc/seasonalSkin';

type SvgTag =
    | 'svg' | 'g' | 'path' | 'circle' | 'rect' | 'ellipse' | 'defs'
    | 'linearGradient' | 'radialGradient' | 'stop' | 'clipPath'
    | 'filter' | 'feDropShadow' | 'feGaussianBlur';

type Child = React.ReactElement | null | false | undefined;
export type SvgFactory = (tag: SvgTag, props: Record<string, unknown> | null, ...children: Child[]) => React.ReactElement | null;

type NativeSvgLib = typeof import('react-native-svg');
let cachedNativeSvg: NativeSvgLib | null | undefined;
export function getNativeSvgLib(): NativeSvgLib | null {
    if (cachedNativeSvg !== undefined) return cachedNativeSvg;
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        cachedNativeSvg = require('react-native-svg') as NativeSvgLib;
    } catch {
        cachedNativeSvg = null;
    }
    return cachedNativeSvg;
}

const webFactory: SvgFactory = (tag, props, ...children) => React.createElement(tag, props, ...children);

/** Filters (blur, drop shadow) and CSS class names are Web-only; native draws the same art without them. */
function nativeFactory(lib: NativeSvgLib): SvgFactory {
    const map: Partial<Record<SvgTag, React.ComponentType<any>>> = {
        svg: (lib.default ?? (lib as unknown as { Svg: React.ComponentType<any> }).Svg) as React.ComponentType<any>,
        g: lib.G,
        path: lib.Path,
        circle: lib.Circle,
        rect: lib.Rect,
        ellipse: lib.Ellipse,
        defs: lib.Defs,
        linearGradient: lib.LinearGradient,
        radialGradient: lib.RadialGradient,
        stop: lib.Stop,
        clipPath: lib.ClipPath,
    };
    return (tag, props, ...children) => {
        const Comp = map[tag];
        if (!Comp) return null;
        let next = props;
        if (props && ('filter' in props || 'className' in props)) {
            const { filter: _filter, className: _className, ...rest } = props;
            next = rest;
        }
        return React.createElement(Comp, next, ...children);
    };
}

export function resolveSvgFactory(): SvgFactory | null {
    if (Platform.OS === 'web') return webFactory;
    const lib = getNativeSvgLib();
    return lib ? nativeFactory(lib) : null;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/* ------------------------------------------------------------------------------------------ */
/* Logo Style A: classic warm-red tilted Santa hat on the top-right corner of the 64×64 squircle */
/* ------------------------------------------------------------------------------------------ */

const HAT_BODY = 'M-15 -1.5C-14 -13-6.5-25 4.5-27.5C11.5-29 18.5-25.5 22.5-18.5C17.5-20.5 13-19.5 11-15.5C12.2-10.5 13.8-5.5 15-1.5Z';
const HAT_FOLD = 'M11-15.5C13-19.5 17.5-20.5 22.5-18.5C18.5-18.3 15-16.9 13.1-13.7Z';
const HAT_CREASE = 'M8-14C10-9 11.5-5.5 12.6-2';
const HAT_SHEEN = 'M-10.5-5C-8.5-13-3.5-20 2.5-23.6';
const BRIM_BUMPS_X = [-13.5, -9, -4.5, 0, 4.5, 9, 13.5];
const BRIM_FLECKS: ReadonlyArray<[number, number, number]> = [[-11, 1.6, 0.7], [-4, 2.4, 0.6], [3, 1.4, 0.7], [10, 2.2, 0.6]];

/** Overlay viewBox: the 64×64 logo sits in the middle of a 128×128 canvas (half a logo of room on every side). */
export const CHRISTMAS_HAT_VIEWBOX = '-32 -32 128 128';

/**
 * Santa hat layers in logo user space (draw them over the squircle).
 * `idPrefix` must be unique per rendered logo (`React.useId()`).
 */
export function renderChristmasHat(h: SvgFactory, colors: ChristmasSkinColors, idPrefix: string, rx: number): React.ReactElement | null {
    const id = (name: string) => `${idPrefix}-xmas-${name}`;
    const url = (name: string) => `url(#${id(name)})`;
    const isWeb = Platform.OS === 'web';
    return h('g', { 'data-yulor-xmas-hat': 'A' } as Record<string, unknown>,
        h('defs', null,
            h('linearGradient', { id: id('red'), x1: '0', y1: '0', x2: '1', y2: '1' },
                h('stop', { offset: '0%', stopColor: colors.hatRedStart }),
                h('stop', { offset: '55%', stopColor: colors.hatRedMid }),
                h('stop', { offset: '100%', stopColor: colors.hatRedEnd }),
            ),
            h('linearGradient', { id: id('snow'), x1: '0', y1: '0', x2: '0', y2: '1' },
                h('stop', { offset: '0%', stopColor: colors.snowTop }),
                h('stop', { offset: '100%', stopColor: colors.snowBottom }),
            ),
            h('radialGradient', { id: id('pom'), cx: '38%', cy: '34%', r: '70%' },
                h('stop', { offset: '0%', stopColor: colors.pomCenter }),
                h('stop', { offset: '70%', stopColor: colors.pomMid }),
                h('stop', { offset: '100%', stopColor: colors.pomEdge }),
            ),
            h('clipPath', { id: id('clip') },
                h('rect', { width: 64, height: 64, rx }),
            ),
            isWeb && h('filter', { id: id('drop'), x: '-30%', y: '-30%', width: '160%', height: '160%' },
                h('feDropShadow', { dx: 0, dy: 0.9, stdDeviation: 0.9, floodColor: colors.hatDropShadow }),
            ),
            isWeb && h('filter', { id: id('blur'), x: '-50%', y: '-50%', width: '200%', height: '200%' },
                h('feGaussianBlur', { stdDeviation: 2.2 }),
            ),
        ),
        // Soft contact shadow under the brim, clipped to the squircle.
        h('g', { clipPath: url('clip') },
            h('ellipse', {
                cx: 44.6, cy: 8.4, rx: 17, ry: 4.6,
                transform: 'rotate(21 46 8)',
                fill: colors.hatContactShadow,
                opacity: isWeb ? 0.2 : 0.12,
                filter: url('blur'),
            }),
        ),
        h('g', { transform: 'translate(46.5 3) rotate(21)', filter: url('drop') },
            h('path', { d: HAT_BODY, fill: url('red') }),
            h('path', { d: HAT_FOLD, fill: colors.hatFold, opacity: 0.35 }),
            h('path', { d: HAT_CREASE, stroke: colors.hatCrease, strokeOpacity: 0.28, strokeWidth: 1.6, strokeLinecap: 'round', fill: 'none' }),
            h('path', { d: HAT_SHEEN, stroke: colors.hatHighlight, strokeOpacity: 0.3, strokeWidth: 2.2, strokeLinecap: 'round', fill: 'none' }),
            // Pom-pom pivots at the hat tip (local 0,0) so its sway reads as hanging.
            h('g', { transform: 'translate(21.6 -18.8)' },
                h('g', { className: 'yulor-xmas-pom', 'data-yulor-xmas-pom': 'true' } as Record<string, unknown>,
                    h('circle', { cx: 1.8, cy: 2.2, r: 5.1, fill: url('pom') }),
                    h('circle', { cx: 0.4, cy: 0.6, r: 1.4, fill: colors.pomCenter, opacity: 0.9 }),
                ),
            ),
            h('rect', { x: -18, y: -4.3, width: 36, height: 9.3, rx: 4.65, fill: url('snow') }),
            h('rect', { x: -18, y: -4.3, width: 36, height: 9.3, rx: 4.65, fill: 'none', stroke: colors.goldHairline, strokeWidth: 0.7 }),
            h('g', { fill: url('snow') },
                ...BRIM_BUMPS_X.map((cx) => h('circle', { key: `b${cx}`, cx, cy: -3.6, r: 2.3 })),
            ),
            h('g', { fill: colors.snowFleck, opacity: 0.28 },
                ...BRIM_FLECKS.map(([cx, cy, r]) => h('circle', { key: `f${cx}`, cx, cy, r })),
            ),
        ),
    );
}

/* ------------------------------------------------------------------------------------------ */
/* Avatar Style A: classic holly wreath on the lower-left arc, twin berries, satin gold ring     */
/* ------------------------------------------------------------------------------------------ */

/** Overlay viewBox over the 36-unit outer avatar box: a quarter box of room on every side. */
export const CHRISTMAS_WREATH_VIEWBOX = '-9 -9 54 54';

const HOLLY = 'M0 0L1.4-1.6 2.6-1 3.6-2.3 4.8-1.3 6.1-2 7.2 0 6.1 2 4.8 1.3 3.6 2.3 2.6 1 1.4 1.6Z';
const WREATH_START = 66;
const WREATH_END = 196;
const WREATH_CLUSTER = 102;

export interface WreathLeaf { x: number; y: number; rotate: number; d: string; tone: 'pine1' | 'pine2' }
export interface WreathGeometry {
    ringRadius: number;
    leaves: WreathLeaf[];
    cluster: { x: number; y: number; leafRotations: [number, number]; berries: Array<{ x: number; y: number }>; glint: { x: number; y: number } };
}

function arcPoint(r: number, deg: number): [number, number] {
    const t = (deg * Math.PI) / 180;
    return [r2(18 + r * Math.cos(t)), r2(18 + r * Math.sin(t))];
}

const geometryCache = new Map<boolean, WreathGeometry>();

/**
 * Pure wreath geometry in the 36-unit avatar box (center 18,18). The foliage runs from
 * 66° to 196° (bottom → left), so the bottom-right companion update dot stays clear.
 */
export function hollyWreathGeometry(ringed: boolean): WreathGeometry {
    const cached = geometryCache.get(ringed);
    if (cached) return cached;
    const R = ringed ? 19.9 : 17.7;
    const ringRadius = ringed ? 19.25 : 16.5;
    const leaves: WreathLeaf[] = [];
    let i = 0;
    for (let a = WREATH_START; a <= WREATH_END; a += 8.5, i += 1) {
        if (Math.abs(a - WREATH_CLUSTER) < 7) continue;
        const away = a > WREATH_CLUSTER ? 1 : -1;
        const span = a > WREATH_CLUSTER ? WREATH_END - WREATH_CLUSTER : WREATH_CLUSTER - WREATH_START;
        const taper = 1 - (0.42 * Math.abs(a - WREATH_CLUSTER)) / span;
        const out = i % 2 ? 1 : -1;
        const [x, y] = arcPoint(R + out * 0.85, a);
        const L = r2(5.2 * taper);
        const W = r2(1.35 * taper);
        leaves.push({
            x,
            y,
            rotate: r2(a + away * 90 + out * away * 30),
            d: `M0 0C${r2(L * 0.25)} ${-W} ${r2(L * 0.7)} ${-W} ${L} 0C${r2(L * 0.7)} ${W} ${r2(L * 0.25)} ${W} 0 0Z`,
            tone: i % 2 ? 'pine1' : 'pine2',
        });
    }
    const [cx, cy] = arcPoint(R + 0.5, WREATH_CLUSTER);
    const rad = (deg: number) => (deg * Math.PI) / 180;
    const tx = Math.cos(rad(WREATH_CLUSTER + 90));
    const ty = Math.sin(rad(WREATH_CLUSTER + 90));
    const nx = Math.cos(rad(WREATH_CLUSTER));
    const ny = Math.sin(rad(WREATH_CLUSTER));
    const b1 = { x: r2(tx * 1.45 + nx * 0.9), y: r2(ty * 1.45 + ny * 0.9) };
    const b2 = { x: r2(-b1.x + nx * 1.8), y: r2(-b1.y + ny * 1.8) };
    const geometry: WreathGeometry = {
        ringRadius,
        leaves,
        cluster: {
            x: cx,
            y: cy,
            leafRotations: [WREATH_CLUSTER + 90 + 24, WREATH_CLUSTER - 90 - 24],
            berries: [b1, b2],
            glint: { x: r2(b1.x - 0.5), y: r2(b1.y - 0.55) },
        },
    };
    geometryCache.set(ringed, geometry);
    return geometry;
}

export function renderHollyWreath(h: SvgFactory, colors: ChristmasSkinColors, idPrefix: string, ringed: boolean): React.ReactElement | null {
    const g = hollyWreathGeometry(ringed);
    const berryId = `${idPrefix}-xmas-berry`;
    const [rotA, rotB] = g.cluster.leafRotations;
    return h('g', { 'data-yulor-xmas-wreath': ringed ? 'ringed' : 'bare' } as Record<string, unknown>,
        h('defs', null,
            h('radialGradient', { id: berryId, cx: '35%', cy: '32%', r: '75%' },
                h('stop', { offset: '0%', stopColor: colors.berryHighlight }),
                h('stop', { offset: '55%', stopColor: colors.berryMid }),
                h('stop', { offset: '100%', stopColor: colors.berryShade }),
            ),
        ),
        h('circle', { cx: 18, cy: 18, r: g.ringRadius, fill: 'none', stroke: colors.goldRing, strokeWidth: 0.7, opacity: 0.95 }),
        ...g.leaves.map((leaf, idx) => h('path', {
            key: `l${idx}`,
            d: leaf.d,
            fill: leaf.tone === 'pine1' ? colors.pine1 : colors.pine2,
            transform: `translate(${leaf.x} ${leaf.y}) rotate(${leaf.rotate})`,
        })),
        h('g', { transform: `translate(${g.cluster.x} ${g.cluster.y})` },
            h('path', { d: HOLLY, fill: colors.pine2, transform: `rotate(${rotA})` }),
            h('path', { d: HOLLY, fill: colors.pine1, transform: `rotate(${rotB})` }),
            h('path', { d: 'M.6 0H6.4', stroke: colors.hollyVein, strokeOpacity: 0.25, strokeWidth: 0.35, transform: `rotate(${rotA})` }),
            h('path', { d: 'M.6 0H6.4', stroke: colors.hollyVein, strokeOpacity: 0.25, strokeWidth: 0.35, transform: `rotate(${rotB})` }),
            ...g.cluster.berries.map((b, idx) => h('circle', { key: `berry${idx}`, cx: b.x, cy: b.y, r: 1.7, fill: `url(#${berryId})` })),
            h('circle', { cx: g.cluster.glint.x, cy: g.cluster.glint.y, r: 0.45, fill: colors.berryGlint, opacity: 0.85 }),
        ),
    );
}

/* ------------------------------------------------------------------------------------------ */
/* Tiny gold 4-point star for the "Merry Xmas!" pill                                            */
/* ------------------------------------------------------------------------------------------ */

const STAR4 = 'M0 -1L.24 -.24 1 0 .24 .24 0 1-.24 .24-1 0-.24-.24Z';

export const ChristmasStarGlyph = React.memo(function ChristmasStarGlyph({ size = 10, colors }: { size?: number; colors: ChristmasSkinColors }) {
    const rawId = React.useId();
    const h = resolveSvgFactory();
    if (!h) return null;
    const gradId = `xmas-star-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
    return h('svg', {
        viewBox: '-1 -1 2 2',
        width: size,
        height: size,
        'aria-hidden': Platform.OS === 'web' ? true : undefined,
        'data-yulor-xmas-star': 'true',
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
