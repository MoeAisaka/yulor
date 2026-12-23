/**
 * Shared drawing kit for the 10 full-year holiday skins (see `utils/lmc/seasonalSkin.ts`).
 *
 * The motif files (`holidaySkinArtFirstHalf.tsx`, `holidaySkinArtSecondHalf.tsx`) describe each
 * ornament once through the element factory of `christmasSkinArt.tsx`, so the Web (`<svg>` DOM)
 * and native (`react-native-svg`) trees stay identical; native drops the Web-only `filter` and
 * `className`. Colors come only from `HOLIDAY_SKIN_PALETTES`, and every gradient/clip/filter id
 * carries the caller's `React.useId()` prefix.
 */
import * as React from 'react';
import { Platform } from 'react-native';
import type { ExtendedHolidaySkin, HolidaySkinPalette } from '@/utils/lmc/seasonalSkin';
import type { SvgFactory } from './christmasSkinArt';

export type Node = React.ReactElement | null;
type Attrs = Record<string, unknown>;

/** Logo overlay canvas: the 64×64 logo sits in the middle of 128×128. */
export const HOLIDAY_TOPPER_VIEWBOX = '-32 -32 128 128';
/** Avatar overlay canvas over the 36-unit outer avatar box. */
export const HOLIDAY_FRAME_VIEWBOX = '-9 -9 54 54';

export const r2 = (n: number) => Math.round(n * 100) / 100;
const rad = (deg: number) => (deg * Math.PI) / 180;

/* ------------------------------------------------------------------------------------------ */
/* Pure path builders                                                                          */
/* ------------------------------------------------------------------------------------------ */

export const STAR4 = 'M0 -1L.24 -.24 1 0 .24 .24 0 1-.24 .24-1 0-.24-.24Z';
export const HEART = 'M0 .95C-.42 .58-1.05 .12-1.05-.4C-1.05-.78-.78-1-.5-1C-.27-1-.09-.87 0-.66C.09-.87 .27-1 .5-1C.78-1 1.05-.78 1.05-.4C1.05 .12 .42 .58 0 .95Z';

/** Pointed leaf / grain / petal from (x, y) towards `deg`, as an absolute sub-path. */
export function leafAt(x: number, y: number, deg: number, length: number, width: number, belly = 0.5): string {
    const c = Math.cos(rad(deg));
    const s = Math.sin(rad(deg));
    const at = (u: number, v: number) => `${r2(x + u * c - v * s)} ${r2(y + u * s + v * c)}`;
    const u1 = length * (belly - 0.25);
    const u2 = length * (belly + 0.25);
    return `M${at(0, 0)}C${at(u1, -width)} ${at(u2, -width)} ${at(length, 0)}C${at(u2, width)} ${at(u1, width)} ${at(0, 0)}Z`;
}

/** Straight mid-rib of `leafAt`. */
export function ribAt(x: number, y: number, deg: number, length: number, from = 0.1, to = 0.8): string {
    const c = Math.cos(rad(deg)) * length;
    const s = Math.sin(rad(deg)) * length;
    return `M${r2(x + c * from)} ${r2(y + s * from)}L${r2(x + c * to)} ${r2(y + s * to)}`;
}

/** `count` petals growing out of a circle of radius `from`. */
export function petalRing(count: number, from: number, length: number, width: number, phase = 0, belly = 0.5): string {
    let d = '';
    for (let k = 0; k < count; k += 1) {
        const a = phase + (k * 360) / count;
        d += leafAt(Math.cos(rad(a)) * from, Math.sin(rad(a)) * from, a, length, width, belly);
    }
    return d;
}

/** Five round petals (plum blossom, osmanthus with `count` 4). */
export function roundPetals(count: number, dist: number, r: number, phase = -90): string {
    let d = '';
    for (let k = 0; k < count; k += 1) {
        const a = rad(phase + (k * 360) / count);
        const x = Math.cos(a) * dist;
        const y = Math.sin(a) * dist;
        d += `M${r2(x - r)} ${r2(y)}a${r2(r)} ${r2(r)} 0 1 0 ${r2(r * 2)} 0a${r2(r)} ${r2(r)} 0 1 0 ${r2(-r * 2)} 0Z`;
    }
    return d;
}

/** Radial hairlines between two radii (stamens, rosette pleats, medallion ticks). */
export function spokes(count: number, from: number, to: number, phase = 0): string {
    let d = '';
    for (let k = 0; k < count; k += 1) {
        const a = rad(phase + (k * 360) / count);
        d += `M${r2(Math.cos(a) * from)} ${r2(Math.sin(a) * from)}L${r2(Math.cos(a) * to)} ${r2(Math.sin(a) * to)}`;
    }
    return d;
}

/** Five-point star outline plus the shaded half of each arm, which gives it a folded-metal look. */
export function star5(R: number, inner = 0.4): { outline: string; facets: string } {
    const pt = (k: number) => {
        const a = rad(-90 + k * 36);
        const q = k % 2 ? R * inner : R;
        return `${r2(Math.cos(a) * q)} ${r2(Math.sin(a) * q)}`;
    };
    const outline = `M${Array.from({ length: 10 }, (_, k) => pt(k)).join('L')}Z`;
    let facets = '';
    for (let k = 0; k < 10; k += 2) facets += `M0 0L${pt(k)}L${pt(k + 1)}Z`;
    return { outline, facets };
}

/** Crescent of outer radius `R` around (0, 0), horns up at ±`half`, `thick` units deep at the bottom. */
export function crescentPath(R: number, half: number, thick: number): string {
    const y = -r2(Math.sqrt(Math.max(0, R * R - half * half)));
    const depth = R - thick - y;
    const r = r2((half * half + depth * depth) / (2 * depth));
    return `M${-half} ${y}A${R} ${R} 0 1 0 ${half} ${y}A${r} ${r} 0 ${depth > r ? 1 : 0} 1 ${-half} ${y}Z`;
}

/* ------------------------------------------------------------------------------------------ */
/* Paints                                                                                      */
/* ------------------------------------------------------------------------------------------ */

type Ramp = 'primary' | 'accent' | 'trim' | 'foliage';
/** `…` diagonal, `…V` vertical, `…R` radial (lit from the upper left), `glow` fades to nothing. */
export type PaintName = Ramp | `${Ramp}V` | `${Ramp}R` | 'glow';

export interface Ctx {
    h: SvgFactory;
    c: HolidaySkinPalette;
    id: (name: string) => string;
    fill: (name: PaintName | 'clip' | 'drop' | 'blur') => string;
    g: (props: Attrs | null, ...children: Node[]) => Node;
    path: (d: string, props: Attrs) => Node;
    line: (d: string, stroke: string, width: number, opacity?: number) => Node;
    circle: (cx: number, cy: number, r: number, props: Attrs) => Node;
    ellipse: (cx: number, cy: number, rx: number, ry: number, props: Attrs) => Node;
    rect: (x: number, y: number, width: number, height: number, rx: number, props: Attrs) => Node;
}

export function createCtx(h: SvgFactory, c: HolidaySkinPalette, idPrefix: string, skin: ExtendedHolidaySkin): Ctx {
    const id = (name: string) => `${idPrefix}-hol-${skin}-${name}`;
    return {
        h,
        c,
        id,
        fill: (name) => `url(#${id(name)})`,
        g: (props, ...children) => h('g', props, ...children),
        path: (d, props) => h('path', { d, ...props }),
        line: (d, stroke, width, opacity = 1) => h('path', {
            d, fill: 'none', stroke, strokeWidth: width, strokeOpacity: opacity, strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
        circle: (cx, cy, r, props) => h('circle', { cx, cy, r, ...props }),
        ellipse: (cx, cy, rx, ry, props) => h('ellipse', { cx, cy, rx, ry, ...props }),
        rect: (x, y, width, height, rx, props) => h('rect', { x, y, width, height, rx, ...props }),
    };
}

export function paintDefs(ctx: Ctx, names: readonly PaintName[]): Node[] {
    const { h, c, id } = ctx;
    const ramps: Record<Ramp, [string, string, string]> = {
        primary: [c.primaryLight, c.primaryMid, c.primaryDeep],
        accent: [c.accentLight, c.accentMid, c.accentDeep],
        trim: [c.trimBright, c.trimMid, c.trimDeep],
        foliage: [c.foliageRib, c.foliage1, c.foliage2],
    };
    return names.map((name) => {
        if (name === 'glow') {
            return h('radialGradient', { id: id(name), cx: '50%', cy: '50%', r: '50%' },
                h('stop', { offset: '0%', stopColor: c.primaryLight, stopOpacity: 0.85 }),
                h('stop', { offset: '55%', stopColor: c.primaryLight, stopOpacity: 0.3 }),
                h('stop', { offset: '100%', stopColor: c.primaryLight, stopOpacity: 0 }),
            );
        }
        const radial = name.endsWith('R');
        const vertical = name.endsWith('V');
        const [a, b, d] = ramps[(radial || vertical ? name.slice(0, -1) : name) as Ramp];
        const stops = [
            h('stop', { offset: '0%', stopColor: a }),
            h('stop', { offset: radial ? '58%' : '50%', stopColor: b }),
            h('stop', { offset: '100%', stopColor: d }),
        ];
        return radial
            ? h('radialGradient', { id: id(name), cx: '36%', cy: '30%', r: '78%' }, ...stops)
            : h('linearGradient', { id: id(name), x1: '0', y1: '0', x2: vertical ? '0' : '1', y2: '1' }, ...stops);
    });
}

/* ------------------------------------------------------------------------------------------ */
/* Logo topper scaffold                                                                        */
/* ------------------------------------------------------------------------------------------ */

export interface TopperSpec {
    paints: readonly PaintName[];
    /** Seat of the ornament on the squircle's top-right corner, in logo user space. */
    seat: { x: number; y: number; rotate: number; scale?: number };
    /** Half width of the contact shadow under the seat. */
    shadow?: number;
    /** Drawn behind the drop-shadowed body, in seat space (halos). */
    behind?: Node[];
    body: Node[];
    /** Small free-floating sparks, in logo user space. */
    floaters?: Node[];
}

export function renderTopper(ctx: Ctx, skin: ExtendedHolidaySkin, rx: number, spec: TopperSpec): Node {
    const { h, c, id, fill, g, rect } = ctx;
    const isWeb = Platform.OS === 'web';
    const { x, y, rotate, scale } = spec.seat;
    const seat = `translate(${x} ${y}) rotate(${rotate})${scale ? ` scale(${scale})` : ''}`;
    return g({ 'data-yulor-hol-topper': skin },
        h('defs', null,
            ...paintDefs(ctx, spec.paints),
            h('clipPath', { id: id('clip') }, rect(0, 0, 64, 64, rx, {})),
            isWeb && h('filter', { id: id('drop'), x: '-30%', y: '-30%', width: '160%', height: '160%' },
                h('feDropShadow', { dx: 0, dy: 0.9, stdDeviation: 0.9, floodColor: c.dropShadow }),
            ),
            isWeb && h('filter', { id: id('blur'), x: '-50%', y: '-50%', width: '200%', height: '200%' },
                h('feGaussianBlur', { stdDeviation: 2.2 }),
            ),
        ),
        g({ clipPath: fill('clip') },
            h('ellipse', {
                cx: x - 1.6, cy: y + 5.6, rx: spec.shadow ?? 17, ry: 4.6,
                transform: `rotate(${rotate} ${x} ${y + 5})`,
                fill: c.contactShadow,
                opacity: isWeb ? 0.22 : 0.12,
                filter: fill('blur'),
            }),
        ),
        spec.behind ? g({ transform: seat }, ...spec.behind) : null,
        g({ transform: seat, filter: fill('drop') }, ...spec.body),
        ...(spec.floaters ?? []),
    );
}

/** Group that swings around its own local origin (idle ×3, then a kick on every logo click). */
export function sway(ctx: Ctx, x: number, y: number, rotate: number, ...children: Node[]): Node {
    return ctx.g({ transform: `translate(${x} ${y}) rotate(${rotate})` },
        ctx.g({ className: 'yulor-hol-sway', 'data-yulor-hol-sway': 'true' }, ...children));
}

/** Group that twinkles around its own local origin; `late` starts out of phase. */
export function twinkle(ctx: Ctx, x: number, y: number, late: boolean, ...children: Node[]): Node {
    return ctx.g({ transform: `translate(${x} ${y})` },
        ctx.g({ className: late ? 'yulor-hol-twinkle yulor-hol-twinkle-late' : 'yulor-hol-twinkle', 'data-yulor-hol-twinkle': 'true' }, ...children));
}

/** Four-point spark with a bright core and a thin darker edge so it reads on white too. */
export function spark(ctx: Ctx, size: number, color: string): Node {
    return ctx.g(null,
        ctx.path(STAR4, { transform: `scale(${size})`, fill: color }),
        ctx.circle(0, 0, r2(size * 0.2), { fill: ctx.c.trimBright }),
    );
}

/* ------------------------------------------------------------------------------------------ */
/* Motifs shared by toppers and frames                                                         */
/* ------------------------------------------------------------------------------------------ */

/** Silk tassel hanging from (0, 0): cord, bead, knot and a flared skirt with strands. */
export function tassel(ctx: Ctx, opts: { cord: number; length: number; width: number; skirt: PaintName; bead?: PaintName }): Node {
    const { c, fill, path, line, circle, rect } = ctx;
    const { cord, length: L, width: w } = opts;
    const top = r2(cord + w * 1.15);
    const end = r2(top + L);
    return ctx.g(null,
        line(`M0 0V${cord}`, c.trimMid, r2(w * 0.3)),
        path(`M${r2(-w * 0.5)} ${top}H${r2(w * 0.5)}L${w} ${end}Q0 ${r2(end + w * 0.55)} ${-w} ${end}Z`, { fill: fill(opts.skirt) }),
        line(`M${r2(-w * 0.18)} ${r2(top + L * 0.25)}L${r2(-w * 0.38)} ${end}M${r2(w * 0.18)} ${r2(top + L * 0.25)}L${r2(w * 0.38)} ${end}`, c.trimBright, r2(w * 0.14), 0.45),
        rect(r2(-w * 0.62), r2(top - w * 0.12), r2(w * 1.24), r2(w * 0.5), r2(w * 0.22), { fill: fill('trim') }),
        circle(0, r2(cord + w * 0.5), r2(w * 0.62), { fill: fill(opts.bead ?? 'trimR') }),
    );
}

/** Open velvet rose: three petal layers, a rolled heart and a rim light. */
export function rose(ctx: Ctx, R: number): Node {
    const { c, fill, path, line, circle } = ctx;
    const k = R / 10;
    return ctx.g({ transform: `scale(${r2(k)})` },
        path(roundPetals(5, 5.1, 5, -90), { fill: fill('primary') , stroke: c.primaryDeep, strokeWidth: 0.7, strokeOpacity: 0.6 }),
        path(roundPetals(5, 3.3, 3.9, -54), { fill: c.primaryMid, stroke: c.primaryDeep, strokeWidth: 0.6, strokeOpacity: 0.65 }),
        circle(0, 0, 4.2, { fill: fill('primaryR') }),
        line('M-2.7 1.2C-3.6-1.4-1.2-3.6 1.2-3C3.5-2.4 3.5.8 1.6 1.8C-.1 2.6-1.8 1.2-1.3-.3C-.9-1.5.6-1.6 1-.6', c.primaryDeep, 0.85, 0.85),
        line('M-7.6-3.8C-7-6.4-5-7.6-3-7.6M-1.4-9C.4-9.7 2.6-9.3 3.8-8', c.accentLight, 0.9, 0.75),
    );
}

/** Layered sunflower with a seed core; `R` is the tip radius of the outer petals. */
export function sunflower(ctx: Ctx, R: number, detailed: boolean): Node {
    const { c, fill, path, line, circle } = ctx;
    const n = detailed ? 14 : 10;
    const core = R * 0.42;
    return ctx.g(null,
        path(petalRing(n, core * 0.7, R - core * 0.7, R * 0.19, 180 / n), { fill: c.primaryDeep }),
        path(petalRing(n, core * 0.7, R * 0.93 - core * 0.7, R * 0.17, 0), {
            fill: fill('primaryR'), stroke: c.primaryDeep, strokeWidth: r2(R * 0.03), strokeOpacity: 0.55,
        }),
        detailed ? line(spokes(n, core * 1.15, R * 0.74), c.primaryDeep, r2(R * 0.03), 0.5) : null,
        circle(0, 0, r2(core), { fill: fill('accentR'), stroke: c.accentDeep, strokeWidth: r2(R * 0.04) }),
        detailed ? path(roundPetals(10, core * 0.72, R * 0.032, 0) + roundPetals(6, core * 0.4, R * 0.032, 20) + roundPetals(1, 0, R * 0.032), { fill: c.primaryMid, opacity: 0.85 }) : null,
        line(`M${r2(-core * 0.62)} ${r2(-core * 0.42)}A${r2(core * 0.75)} ${r2(core * 0.75)} 0 0 1 ${r2(core * 0.05)} ${r2(-core * 0.75)}`, c.highlight, r2(R * 0.045), 0.35),
    );
}

/** Faceted five-point star in folded gold. */
export function goldStar(ctx: Ctx, R: number, base: PaintName, shade: string): Node {
    const s = star5(R);
    return ctx.g(null,
        ctx.path(s.outline, { fill: ctx.fill(base), stroke: shade, strokeWidth: r2(R * 0.07), strokeLinejoin: 'round' }),
        ctx.path(s.facets, { fill: shade, opacity: 0.38 }),
    );
}

/** Plum blossom with a rim, stamens and a gold heart. */
export function plumBlossom(ctx: Ctx, R: number, petal: string, edge: string): Node {
    const { fill, path, line, circle } = ctx;
    return ctx.g(null,
        path(roundPetals(5, R * 0.54, R * 0.46), { fill: petal, stroke: edge, strokeWidth: r2(R * 0.1) }),
        line(spokes(5, R * 0.15, R * 0.62, -90), edge, r2(R * 0.08), 0.7),
        circle(0, 0, r2(R * 0.26), { fill: fill('trimR') }),
    );
}

/** Wheat ear growing up from (0, 0): stem, paired grains, tip grain and fine awns. */
export function wheatEar(ctx: Ctx, length: number, pairs: number): Node {
    const { c, path, line } = ctx;
    const start = length * 0.3;
    const step = (length - start) / (pairs + 0.6);
    let left = '';
    let right = '';
    let awns = '';
    for (let i = 0; i < pairs; i += 1) {
        const y = -(start + i * step);
        const L = step * (1.75 - i * 0.06);
        left += leafAt(-0.2, y, -126, L, step * 0.52);
        right += leafAt(0.2, y, -54, L, step * 0.52);
        awns += ribAt(-0.2, y, -116, L * 1.9, 0.5, 1) + ribAt(0.2, y, -64, L * 1.9, 0.5, 1);
    }
    return ctx.g(null,
        line(`M0 0V${r2(-length * 0.9)}`, c.foliageRib, r2(step * 0.3)),
        line(awns, c.foliage1, r2(step * 0.12), 0.9),
        path(left, { fill: c.foliage1, stroke: c.foliageRib, strokeWidth: r2(step * 0.1) }),
        path(right, { fill: ctx.fill('trim'), stroke: c.foliageRib, strokeWidth: r2(step * 0.1) }),
        path(leafAt(0, -(length - step * 1.1), -90, step * 1.7, step * 0.5), { fill: ctx.fill('trim'), stroke: c.foliageRib, strokeWidth: r2(step * 0.1) }),
    );
}

/* ------------------------------------------------------------------------------------------ */
/* Avatar frame scaffold: geometry first, drawing second                                       */
/* ------------------------------------------------------------------------------------------ */

export interface FramePoint { x: number; y: number }

/** One ornament of an avatar frame. `reach` is its farthest extent from (x, y). */
export interface FrameMark extends FramePoint {
    kind: string;
    rotate: number;
    scale: number;
    reach: number;
    /** Leaf-like marks point one way: base at (x, y), tip `length` along `rotate`. */
    length?: number;
    width?: number;
    tone?: number;
}

export interface HolidayFrameGeometry {
    ringRadius: number;
    marks: FrameMark[];
    /** Curves (stems, ribbons, strings) as sampled points along the arc. */
    curves: Record<string, FramePoint[]>;
    /** Outermost points of everything except the plain ring, for the bottom-right clearance audit. */
    audit: FramePoint[];
}

export function polar(r: number, deg: number): FramePoint {
    return { x: r2(18 + r * Math.cos(rad(deg))), y: r2(18 + r * Math.sin(rad(deg))) };
}

/** Ornament on the arc, standing outwards: its local -y axis points away from the avatar. */
export function onArc(kind: string, r: number, deg: number, scale: number, reach: number, extra: Partial<FrameMark> = {}): FrameMark {
    return { kind, ...polar(r, deg), rotate: r2(deg + 90), scale, reach, ...extra };
}

/** Leaf whose stalk sits on the arc; `lean` 0 follows the arc clockwise, positive leans outwards. */
export function arcLeaf(kind: string, r: number, deg: number, lean: number, length: number, width: number, tone: number): FrameMark {
    return { kind, ...polar(r, deg), rotate: r2(deg + 90 - lean), scale: 1, reach: length, length: r2(length), width: r2(width), tone };
}

export function sampleArc(from: number, to: number, step: number, radius: (deg: number) => number): FramePoint[] {
    const points: FramePoint[] = [];
    const n = Math.max(2, Math.round(Math.abs(to - from) / step));
    for (let i = 0; i <= n; i += 1) {
        const a = from + ((to - from) * i) / n;
        points.push(polar(radius(a), a));
    }
    return points;
}

/** Smooth path through sampled points (Catmull-Rom to cubic Bézier). */
export function smoothPath(points: FramePoint[]): string {
    let d = `M${points[0].x} ${points[0].y}`;
    for (let i = 0; i < points.length - 1; i += 1) {
        const p0 = points[Math.max(0, i - 1)];
        const p1 = points[i];
        const p2 = points[i + 1];
        const p3 = points[Math.min(points.length - 1, i + 2)];
        d += `C${r2(p1.x + (p2.x - p0.x) / 6)} ${r2(p1.y + (p2.y - p0.y) / 6)} ${r2(p2.x - (p3.x - p1.x) / 6)} ${r2(p2.y - (p3.y - p1.y) / 6)} ${p2.x} ${p2.y}`;
    }
    return d;
}

export function frameGeometry(ringRadius: number, marks: FrameMark[], curves: Record<string, FramePoint[]>): HolidayFrameGeometry {
    const audit: FramePoint[] = Object.values(curves).flat();
    for (const m of marks) {
        if (m.length) {
            const c = Math.cos(rad(m.rotate)) * m.length;
            const s = Math.sin(rad(m.rotate)) * m.length;
            audit.push({ x: m.x, y: m.y }, { x: r2(m.x + c), y: r2(m.y + s) });
        } else {
            for (let k = 0; k < 8; k += 1) {
                audit.push({ x: r2(m.x + Math.cos((k * Math.PI) / 4) * m.reach), y: r2(m.y + Math.sin((k * Math.PI) / 4) * m.reach) });
            }
        }
    }
    return { ringRadius, marks, curves, audit };
}

export const frameRadius = (ringed: boolean) => (ringed ? 19.25 : 16.5);

/** All leaves of one tone as a single path. */
export function leavesPath(marks: readonly FrameMark[], kind: string, tone?: number): string {
    return marks
        .filter((m) => m.kind === kind && (tone === undefined || m.tone === tone))
        .map((m) => leafAt(m.x, m.y, m.rotate, m.length ?? 0, m.width ?? 0))
        .join('');
}

export function ribsPath(marks: readonly FrameMark[], kind: string): string {
    return marks.filter((m) => m.kind === kind).map((m) => ribAt(m.x, m.y, m.rotate, m.length ?? 0)).join('');
}

/** Places each mark of `kind` and draws it in its own local space. */
export function place(ctx: Ctx, marks: readonly FrameMark[], kind: string, draw: (mark: FrameMark, index: number) => Node): Node[] {
    return marks.filter((m) => m.kind === kind).map((m, i) => ctx.g({
        transform: `translate(${m.x} ${m.y}) rotate(${m.rotate})${m.scale === 1 ? '' : ` scale(${m.scale})`}`,
        'data-yulor-hol-mark': kind,
    }, draw(m, i)));
}

export function renderFrame(ctx: Ctx, skin: ExtendedHolidaySkin, ringed: boolean, geometry: HolidayFrameGeometry, paints: readonly PaintName[], children: Node[]): Node {
    return ctx.g({ 'data-yulor-hol-frame': skin, 'data-yulor-hol-ring': ringed ? 'ringed' : 'bare' },
        ctx.h('defs', null, ...paintDefs(ctx, paints)),
        ctx.circle(18, 18, geometry.ringRadius, { fill: 'none', stroke: ctx.c.ringStroke, strokeWidth: 0.7, opacity: 0.95 }),
        ...children,
    );
}

/** What each motif file exports per holiday. */
export interface HolidayArt {
    topper: (ctx: Ctx, rx: number) => Node;
    geometry: (ringed: boolean) => HolidayFrameGeometry;
    frame: (ctx: Ctx, ringed: boolean, geometry: HolidayFrameGeometry) => Node;
    /** 10px celebration emblem in a `-1 -1 2 2` viewBox: glyph-gradient fill plus optional cut-in detail. */
    glyph: { shape: string; detail?: string };
}
