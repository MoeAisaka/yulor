/**
 * Pure geometry for the built-in honor and shop avatar frames.
 *
 * The avatar fills the 0..36 square (centre 18,18); the canvas reaches 10 units past it on every
 * side, which leaves room for ears, fins and flames. Nothing is drawn in the `x > 26 && y > 26` corner, which belongs to the companion dot.
 */
import type { BuiltinCustomAvatarFrameId } from '@/sync/apiHonors';
import type { FramePalette } from './honorFramePalettes';

export const HONOR_FRAME_VIEWBOX = '-10 -10 56 56';
/** Canvas size relative to the avatar box. */
export const HONOR_FRAME_SCALE = 56 / 36;
const C = 18;

/** `metal` is the ringB to ringA gradient across the avatar. */
export type FrameInk = keyof FramePalette | 'metal';
type Ink = FrameInk;

export type FrameShape =
    | { kind: 'arc'; d: string; ink: Ink; width: number; dash?: string; opacity?: number }
    | { kind: 'fill'; d: string; ink: Ink; opacity?: number }
    /** Free outline. `d` uses absolute M, L, C, Q and Z only, so it can be mirrored and sampled. */
    | { kind: 'path'; d: string; fill?: Ink; stroke?: Ink; width?: number; opacity?: number }
    | { kind: 'dot'; cx: number; cy: number; r: number; ink: Ink; opacity?: number };

const round = (n: number) => Math.round(n * 100) / 100;

/** Angles are degrees clockwise from three o'clock, matching SVG's y-down axis. */
function at(angle: number, radius: number): [number, number] {
    const rad = (angle * Math.PI) / 180;
    return [round(C + radius * Math.cos(rad)), round(C + radius * Math.sin(rad))];
}

function arc(from: number, to: number, radius: number, ink: Ink, width: number, extra: { dash?: string; opacity?: number } = {}): FrameShape {
    const [x1, y1] = at(from, radius);
    const [x2, y2] = at(to, radius);
    const sweep = (((to - from) % 360) + 360) % 360;
    return { kind: 'arc', d: `M${x1} ${y1}A${radius} ${radius} 0 ${sweep > 180 ? 1 : 0} 1 ${x2} ${y2}`, ink, width, ...extra };
}

/** The full ring with its bottom-right quarter left open. */
const openRing = (radius: number, ink: Ink, width: number, extra?: { dash?: string; opacity?: number }) =>
    arc(72, 18, radius, ink, width, extra);

function poly(points: Array<[number, number]>, ink: Ink, opacity?: number): FrameShape {
    return { kind: 'fill', d: `M${points.map(([x, y]) => `${x} ${y}`).join('L')}Z`, ink, opacity };
}

/** A pointed piece standing on the ring at `angle`. */
function spike(angle: number, base: number, tip: number, spread: number, ink: Ink, opacity?: number) {
    return poly([at(angle - spread, base), at(angle, tip), at(angle + spread, base)], ink, opacity);
}

/** A faceted gem centred on the ring. */
function gem(angle: number, radius: number, size: number, ink: Ink) {
    const [x, y] = at(angle, radius);
    return poly([[x, round(y - size)], [round(x + size * 0.72), y], [x, round(y + size)], [round(x - size * 0.72), y]], ink);
}

function sparkle(angle: number, radius: number, size: number, ink: Ink) {
    const [x, y] = at(angle, radius);
    const k = size * 0.28;
    return poly([
        [x, round(y - size)], [round(x + k), round(y - k)], [round(x + size), y], [round(x + k), round(y + k)],
        [x, round(y + size)], [round(x - k), round(y + k)], [round(x - size), y], [round(x - k), round(y - k)],
    ], ink);
}

const dot = (angle: number, radius: number, r: number, ink: Ink, opacity?: number): FrameShape => {
    const [cx, cy] = at(angle, radius);
    return { kind: 'dot', cx, cy, r, ink, opacity };
};

const leaf = (angle: number, radius: number, ink: Ink) =>
    poly([at(angle - 7, radius), at(angle, radius + 3.6), at(angle + 7, radius + 0.6), at(angle, radius - 0.4)], ink);

type PathStyle = { fill?: Ink; stroke?: Ink; width?: number; opacity?: number };
const path = (d: string, style: PathStyle): FrameShape => ({ kind: 'path', d, ...style });
/** The same outline reflected across the avatar's vertical axis. */
const mirror = (d: string) => d.replace(/(-?[\d.]+) (-?[\d.]+)/g, (_, x: string, y: string) => `${round(2 * C - Number(x))} ${y}`);
const pair = (d: string, style: PathStyle): FrameShape[] => [path(d, style), path(mirror(d), style)];

/** A shaded edge, the metal band and a highlight: the body every shop ring is built on. */
const bevel = (radius: number, width: number, from = 72, to = 18): FrameShape[] => [
    arc(from, to, radius, 'line', round(width + 1.1), { opacity: 0.5 }),
    arc(from, to, radius, 'metal', width),
    arc(Math.max(from, 176), 318, round(radius + width * 0.22), 'glow', round(width * 0.24), { opacity: 0.75 }),
];

/** Axis-aligned squares joined into one path. */
const pixels = (cells: Array<[number, number]>, size: number, ink: Ink, opacity?: number): FrameShape =>
    path(cells.map(([x, y]) => `M${round(x)} ${round(y)}L${round(x + size)} ${round(y)}L${round(x + size)} ${round(y + size)}L${round(x)} ${round(y + size)}Z`).join(''), { fill: ink, opacity });

/** Reads a small bitmap; every character other than a space is a lit pixel. */
const sprite = (rows: string[], left: number, top: number, size: number, ink: Ink): FrameShape =>
    pixels(rows.flatMap((row, y) => [...row].flatMap((c, x): Array<[number, number]> => (c === ' ' ? [] : [[left + x * size, top + y * size]]))), size, ink);

/** Grid cells of a stepped circle, with the companion corner left out. */
function pixelRing(inner: number, outer: number, size: number): Array<[number, number]> {
    const cells: Array<[number, number]> = [];
    for (let x = -8; x < 44; x += size) {
        for (let y = -8; y < 44; y += size) {
            const distance = Math.hypot(x + size / 2 - C, y + size / 2 - C);
            if (distance >= inner && distance < outer && !(x + size > 26 && y + size > 26)) cells.push([x, y]);
        }
    }
    return cells;
}

/** One notched blossom petal pointing along `angle` from (cx, cy). */
function petal(cx: number, cy: number, angle: number, size: number, style: PathStyle): FrameShape {
    const rad = (angle * Math.PI) / 180;
    const p = (along: number, across: number) =>
        `${round(cx + size * (along * Math.cos(rad) - across * Math.sin(rad)))} ${round(cy + size * (along * Math.sin(rad) + across * Math.cos(rad)))}`;
    return path(`M${p(0.12, 0)}C${p(0.3, -0.62)} ${p(0.85, -0.55)} ${p(1.02, -0.2)}L${p(0.84, 0)}L${p(1.02, 0.2)}C${p(0.85, 0.55)} ${p(0.3, 0.62)} ${p(0.12, 0)}Z`, style);
}

function blossom(angle: number, radius: number, size: number, turn = 0): FrameShape[] {
    const [x, y] = at(angle, radius);
    return [
        ...[0, 72, 144, 216, 288].map((a) => petal(x, y, a + turn, size, { fill: 'base', stroke: 'ringA', width: 0.35 })),
        ...[0, 72, 144, 216, 288].map((a): FrameShape => {
            const rad = ((a + turn) * Math.PI) / 180;
            return { kind: 'dot', cx: round(x + size * 0.38 * Math.cos(rad)), cy: round(y + size * 0.38 * Math.sin(rad)), r: round(size * 0.09), ink: 'accent' };
        }),
        { kind: 'dot', cx: x, cy: y, r: round(size * 0.2), ink: 'spark' },
    ];
}

/** A flame tongue that leans along the ring. */
function flame(angle: number, height: number, spread: number, lean: number, ink: Ink, opacity?: number): FrameShape {
    const p = (a: number, r: number) => at(a, r).join(' ');
    return path(
        `M${p(angle - spread, 18.2)}C${p(angle - spread * 0.7, 18.4 + height * 0.55)} ${p(angle + lean * 0.3, 18.4 + height * 0.5)} ${p(angle + lean, 18.4 + height)}C${p(angle + spread * 0.7 + lean * 0.4, 18.4 + height * 0.62)} ${p(angle + spread, 18.4 + height * 0.35)} ${p(angle + spread, 18.2)}Z`,
        { fill: ink, opacity },
    );
}

/** A two-tone crystal standing on the ring. */
const crystal = (angle: number, tip: number, spread: number): FrameShape[] => [
    poly([at(angle - spread, 18.4), at(angle - spread * 0.7, tip - 2.4), at(angle, tip), at(angle + spread * 0.7, tip - 2.4), at(angle + spread, 18.4)], 'line'),
    poly([at(angle - spread * 0.72, 18.6), at(angle - spread * 0.5, tip - 2.5), at(angle, tip - 0.8), at(angle, 18.6)], 'ringB'),
    poly([at(angle, 18.6), at(angle, tip - 0.8), at(angle + spread * 0.5, tip - 2.5), at(angle + spread * 0.72, 18.6)], 'accent', 0.85),
];

const CAT_EAR = 'M1.6 11C0 5.4 -0.8 -1 0.2 -5.8C0.6 -7.6 2.2 -8 3.6 -6.8C7.2 -4 10.8 -1.4 13 0.8Q6.2 3.6 1.6 11Z';
const CAT_EAR_INNER = 'M3.2 6.6C2.2 2.8 1.7 -1.2 2.2 -4C4.8 -2.2 7.6 -0.1 9.6 1.6Q5.8 3.4 3.2 6.6Z';
const EAR_CUP = 'M0.6 11.6C-3.4 11.6 -5 13.6 -5 18C-5 22.4 -3.4 24.4 0.6 24.4Q-0.4 18 0.6 11.6Z';
const CAPY_EAR = 'M3 9C-0.4 6.6 -0.8 2 2 0.2C4.8 -1.6 8.4 0 9.4 3.2Q5.8 5.4 3 9Z';
const CAPY_EAR_INNER = 'M3.4 6.6C1.6 5 1.6 2.6 3 1.8C4.6 0.9 6.4 1.7 7 3.4Q5 4.7 3.4 6.6Z';
const STEAM_LEFT = 'M4.4 -1.6C2.2 -3.4 6.2 -5 4.2 -7.4M-0.6 2C-2.8 0.4 0.8 -1.4 -1 -3.6';
const FIN_BACK = 'M1.2 9L-4.6 -1.4L-4.2 6.4L-8.6 4.2L-6.4 11.6L-1.2 17.6Z';
const FIN_FRONT = 'M0.4 11.6L-6.6 7.6L-5 14.4L-8 15.6L-3.8 21.4L0 23.6Z';
const V_ANTENNA = 'M17.2 0.8L4.8 -8.6L9.6 -1.6L14.6 2.4Z';

const BUILDERS: Record<BuiltinCustomAvatarFrameId, () => FrameShape[]> = {
    'honor:builder_steel': () => [
        openRing(18.6, 'ringA', 2.2),
        openRing(16.9, 'ringB', 0.7),
        ...[135, 180, 225, 270, 315].map((a) => dot(a, 18.6, 1.15, 'accent')),
        dot(270, 21.6, 0.9, 'spark'),
    ],
    'honor:architect_prism': () => [
        openRing(18.4, 'ringA', 1.6),
        arc(120, 330, 20.6, 'ringB', 0.8, { dash: '5 3' }),
        gem(270, 19.8, 3.4, 'accent'),
        gem(180, 19.4, 2.4, 'ringB'),
        gem(0, 19.4, 2.4, 'ringB'),
        sparkle(315, 22, 1.4, 'spark'),
    ],
    'honor:evangelist_aurora': () => [
        openRing(18.2, 'ringA', 1.5),
        arc(150, 300, 20.4, 'ringB', 1.6, { opacity: 0.85 }),
        arc(200, 345, 22.2, 'accent', 0.9, { opacity: 0.6 }),
        ...[245, 270, 295].map((a, i) => spike(a, 19, i === 1 ? 23.6 : 22.2, 6, 'spark')),
    ],
    'honor:champion_laurel': () => [
        openRing(18.4, 'ringA', 1.4),
        ...[105, 132, 159, 186, 213].map((a) => leaf(a, 18.6, 'ringB')),
        ...[327, 354].map((a) => leaf(a, 18.6, 'ringB')),
        sparkle(270, 21.4, 2.6, 'spark'),
        dot(245, 20.8, 0.8, 'accent'),
        dot(295, 20.8, 0.8, 'accent'),
    ],
    'honor:crystal_halo': () => [
        openRing(18.4, 'ringB', 2),
        openRing(20.6, 'ringA', 0.6, { opacity: 0.7 }),
        ...[150, 210, 270, 330].map((a) => spike(a, 19, a === 270 ? 23.6 : 22.4, 5, 'accent', 0.9)),
        dot(180, 21.2, 0.8, 'spark'),
        dot(0, 21.2, 0.8, 'spark'),
    ],
    'honor:cocreator_nebula': () => [
        openRing(18.2, 'ringA', 1.8),
        arc(100, 250, 20.8, 'ringB', 1.1, { dash: '1 2.4' }),
        arc(280, 12, 20.8, 'accent', 1.1, { dash: '1 2.4' }),
        dot(225, 21.4, 1.7, 'accent'),
        dot(315, 22, 1.1, 'ringB'),
        sparkle(130, 21.6, 1.8, 'spark'),
    ],
    'honor:alpha_spark': () => [
        openRing(18.4, 'ringA', 1.7),
        sparkle(225, 20.2, 3.4, 'ringB'),
        sparkle(300, 21.4, 2, 'accent'),
        sparkle(160, 21.6, 1.5, 'spark'),
        dot(255, 22.2, 0.7, 'spark'),
    ],
    'honor:beta_voyager': () => [
        openRing(18.4, 'ringA', 1.5),
        openRing(20.6, 'ringB', 0.8, { dash: '0.8 2.6' }),
        ...[180, 270, 0].map((a) => spike(a, 19.2, 23.4, 4.5, 'accent')),
        sparkle(225, 21.6, 1.6, 'spark'),
    ],
    'honor:anniversary_crown': () => [
        openRing(18.4, 'ringA', 2),
        poly([at(240, 19), at(244, 23.4), at(258, 20.8), at(270, 23.8), at(282, 20.8), at(296, 23.4), at(300, 19)], 'accent'),
        dot(270, 19.6, 1.1, 'ringB'),
        dot(180, 20.4, 1, 'spark'),
        dot(0, 20.4, 1, 'spark'),
        ...[120, 145].map((a) => leaf(a, 18.6, 'ringB')),
    ],
    'honor:special_emblem': () => [
        openRing(18.4, 'ringA', 1.8),
        openRing(16.8, 'ringB', 0.6),
        poly([at(128, 16), at(122, 21), at(135, 23.6), at(148, 21), at(142, 16)], 'ringB'),
        sparkle(135, 19.6, 1.6, 'accent'),
        sparkle(315, 21.4, 2, 'spark'),
    ],
    'shop:frame_neko_ears': () => [
        ...pair(CAT_EAR, { fill: 'base', stroke: 'line', width: 0.7 }),
        ...pair(CAT_EAR_INNER, { fill: 'accent' }),
        ...pair('M2.4 -3.8C2.2 -1 2.6 2.6 3.4 5.4', { stroke: 'glow', width: 0.6, opacity: 0.85 }),
        ...bevel(18.7, 2.4),
        arc(150, 30 - 14, 21.2, 'accent', 0.5, { opacity: 0.45 }),
        ...pair(EAR_CUP, { fill: 'metal', stroke: 'line', width: 0.6 }),
        ...pair('M-3.2 14.4C-3.9 16.4 -3.9 19.6 -3.2 21.6', { stroke: 'glow', width: 0.8 }),
        sparkle(180, 20, 1.7, 'spark'),
        sparkle(0, 20, 1.7, 'spark'),
        { kind: 'dot', cx: 18, cy: 38.6, r: 3.2, ink: 'line' },
        { kind: 'dot', cx: 18, cy: 38.6, r: 2.7, ink: 'spark' },
        path('M15.6 38.2L20.4 38.2M18 39.4L18 41', { stroke: 'line', width: 0.6 }),
        { kind: 'dot', cx: 18, cy: 39.4, r: 0.6, ink: 'line' },
    ],
    'shop:frame_capy_chill': () => [
        ...pair(CAPY_EAR, { fill: 'ringA', stroke: 'line', width: 0.5 }),
        ...pair(CAPY_EAR_INNER, { fill: 'ringB' }),
        ...bevel(18.6, 2.6),
        arc(214, 326, 19.4, 'base', 4.4),
        ...[226, 240, 300, 314].map((a) => path(`M${at(a, 18.6).join(' ')}L${at(a + 2, 20.8).join(' ')}`, { stroke: 'line', width: 0.5, opacity: 0.6 })),
        path('M12.4 -0.6C14 -2 22 -2 23.6 -0.6L24.2 1.4C21 0.2 15 0.2 11.8 1.4Z', { fill: 'glow', stroke: 'line', width: 0.35 }),
        { kind: 'dot', cx: 18, cy: -4.6, r: 4.1, ink: 'line' },
        { kind: 'dot', cx: 18, cy: -4.6, r: 3.6, ink: 'accent' },
        path('M15.8 -5.4C16.2 -6.6 17 -7.2 18 -7.3', { stroke: 'ringB', width: 0.8, opacity: 0.9 }),
        path('M18 -8C19 -10 21.6 -10.2 23 -8.8C21.8 -7 19.6 -6.8 18 -8Z', { fill: 'spark', stroke: 'line', width: 0.3 }),
        ...pair(STEAM_LEFT, { stroke: 'glow', width: 1, opacity: 0.9 }),
        arc(96, 176, 21.4, 'glow', 1.7, { opacity: 0.85 }),
        arc(108, 164, 23.8, 'glow', 0.9, { dash: '3.4 2.2', opacity: 0.7 }),
        dot(136, 25.8, 0.8, 'glow', 0.8),
    ],
    'shop:frame_pixel_arcade': () => {
        const ring = pixelRing(17.6, 20.4, 2);
        const shade = pixelRing(20.4, 22.2, 2);
        return [
            pixels(shade, 2, 'line', 0.3),
            pixels(ring, 2, 'ringA'),
            pixels(ring.filter(([x, y]) => (x + y) % 8 === 0 || y < 2), 2, 'ringB'),
            pixels(ring.filter(([x, y]) => y < 4 && x > 4 && x < 16), 1, 'base'),
            sprite([' ## ## ', '#######', '#######', ' ##### ', '  ###  ', '   #   '], 11.6, -8.4, 1.8, 'line'),
            sprite([' # # ', '#####', ' ### ', '  #  '], 13.4, -6.9, 1.8, 'accent'),
            sprite(['#'], 15.2, -6.9, 1.2, 'base'),
            sprite(['  ##  ', '  ##  ', '######', '######', '  ##  ', '  ##  '], -4.8, 25.2, 1.7, 'line'),
            sprite([' ## ', '####', '####', ' ## '], -3.1, 26.9, 1.7, 'base'),
            { kind: 'dot', cx: 37.4, cy: 6.4, r: 2.6, ink: 'line' },
            { kind: 'dot', cx: 37.4, cy: 6.4, r: 2, ink: 'accent' },
            { kind: 'dot', cx: 40.6, cy: 11.8, r: 2.6, ink: 'line' },
            { kind: 'dot', cx: 40.6, cy: 11.8, r: 2, ink: 'glow' },
            sprite([' # ', '###', ' # '], -5.4, 4, 1.4, 'spark'),
            sprite([' # ', '###', ' # '], 2.4, -4.6, 1, 'glow'),
            sprite(['#'], 31.6, -3.4, 1.6, 'spark'),
        ];
    },
    'shop:frame_mecha_visor': () => [
        ...pair(FIN_BACK, { fill: 'ringA', stroke: 'line', width: 0.5 }),
        ...pair(FIN_FRONT, { fill: 'base', stroke: 'line', width: 0.5 }),
        ...pair('M-5 9.2L-2 15.2M-6 16.2L-2.6 20', { stroke: 'accent', width: 0.9 }),
        ...bevel(18.8, 2.8),
        arc(100, 150, 20.6, 'base', 2.6),
        ...[108, 125, 142].map((a) => path(`M${at(a, 19.4).join(' ')}L${at(a, 21.8).join(' ')}`, { stroke: 'line', width: 0.6 })),
        ...pair(V_ANTENNA, { fill: 'spark', stroke: 'line', width: 0.45 }),
        path('M18 -3.4L21.4 0L20 3.6L16 3.6L14.6 0Z', { fill: 'line' }),
        path('M18 -2.2L20.2 0.2L19.2 2.6L16.8 2.6L15.8 0.2Z', { fill: 'accent' }),
        path('M16.8 0.2L18 -1.2L18.6 0.2Z', { fill: 'base', opacity: 0.85 }),
        arc(206, 250, 23.2, 'glow', 0.8),
        arc(290, 334, 23.2, 'glow', 0.8),
        arc(208, 248, 25, 'glow', 0.6, { dash: '0.6 1.8', opacity: 0.8 }),
        arc(292, 332, 25, 'glow', 0.6, { dash: '0.6 1.8', opacity: 0.8 }),
        path('M15 38.4L13 38.4L13 40.4M21 38.4L23 38.4L23 40.4', { stroke: 'glow', width: 0.7 }),
        dot(90, 21.6, 0.8, 'accent'),
    ],
    'shop:frame_cyber_neon': () => [
        arc(92, 176, 19, 'ringA', 5.4, { opacity: 0.2 }),
        arc(188, 266, 19, 'ringB', 5.4, { opacity: 0.2 }),
        arc(278, 14, 19, 'ringA', 5.4, { opacity: 0.2 }),
        openRing(18.8, 'line', 3.2, { opacity: 0.75 }),
        arc(95, 174, 18.8, 'ringA', 2.2),
        arc(190, 265, 18.8, 'ringB', 2.2),
        arc(280, 14, 18.8, 'ringA', 2.2),
        arc(97, 172, 18.9, 'glow', 0.5),
        arc(192, 263, 18.9, 'glow', 0.5),
        arc(282, 12, 18.9, 'glow', 0.5),
        ...pair('M0.4 7.4L-3.2 4.4L-3.2 0.4L-0.4 -2.4', { stroke: 'ringB', width: 0.8 }),
        ...pair('M3.4 3.6L1.4 1.2L4.6 -3.4', { stroke: 'accent', width: 0.7 }),
        { kind: 'dot', cx: -0.4, cy: -2.4, r: 1, ink: 'spark' },
        { kind: 'dot', cx: 36.4, cy: -2.4, r: 1, ink: 'spark' },
        ...[-4.4, -2.2, 0].map((shift, i) => path(`M${round(15.4)} ${round(shift - 2)}L18 ${round(shift - 4)}L20.6 ${round(shift - 2)}`, { stroke: i === 1 ? 'ringB' : 'accent', width: 0.9, opacity: round(0.5 + i * 0.25) })),
        arc(118, 160, 22, 'ringB', 0.9),
        ...[118, 139, 160].map((a) => dot(a, 22, 0.9, 'spark')),
        gem(182, 21.4, 2.2, 'spark'),
    ],
    'shop:frame_sakura_drift': () => [
        ...bevel(18.5, 2),
        path(`M${at(112, 20.4).join(' ')}C${at(140, 23.4).join(' ')} ${at(166, 18.8).join(' ')} ${at(190, 21.8).join(' ')}C${at(206, 23.4).join(' ')} ${at(222, 19.6).join(' ')} ${at(240, 22.4).join(' ')}`, { stroke: 'line', width: 1.1 }),
        path(`M${at(160, 20.6).join(' ')}Q${at(166, 24).join(' ')} ${at(158, 26).join(' ')}`, { stroke: 'line', width: 0.8 }),
        ...blossom(214, 20.6, 5.6, 10),
        ...blossom(180, 21, 3.8, 40),
        ...blossom(244, 21.4, 3.4, 0),
        dot(158, 26, 1.1, 'accent'),
        dot(140, 21.6, 1.2, 'ringB'),
        ...blossom(334, 20.6, 3.8, 24),
        petal(24.4, -3.4, 20, 3, { fill: 'base', stroke: 'ringA', width: 0.3 }),
        petal(38.4, 1.6, 70, 2.6, { fill: 'ringB', stroke: 'ringA', width: 0.3 }),
        petal(9.6, 38.6, 200, 2.8, { fill: 'base', stroke: 'ringA', width: 0.3 }),
        petal(17.8, 39.6, 150, 2.2, { fill: 'ringB', stroke: 'ringA', width: 0.3 }),
    ],
    'shop:frame_jade_orbit': () => [
        ...bevel(18.6, 3),
        ...[96, 128, 160, 192, 224, 256, 288, 320, 352].map((a) => arc(a - 5, a + 5, 18.6, 'base', 1.1, { opacity: 0.8 })),
        arc(104, 6, 22.6, 'spark', 0.7),
        arc(150, 250, 25, 'ringB', 0.6, { dash: '2.6 1.8', opacity: 0.85 }),
        path('M13.4 0.2C12.6 -3.4 15.4 -5.8 18 -3.6C20.6 -5.8 23.4 -3.4 22.6 0.2C20.4 1.4 15.6 1.4 13.4 0.2Z', { fill: 'metal', stroke: 'line', width: 0.5 }),
        path('M15.2 -1.4C15.4 -3 17 -3.2 18 -1.8C19 -3.2 20.6 -3 20.8 -1.4', { stroke: 'glow', width: 0.7 }),
        ...([[150, 2.9], [226, 2.1], [338, 2.5]] as const).flatMap(([a, r]): FrameShape[] => {
            const [x, y] = at(a, 22.6);
            return [
                { kind: 'dot', cx: x, cy: y, r: round(r + 0.5), ink: 'line' },
                { kind: 'dot', cx: x, cy: y, r, ink: 'accent' },
                { kind: 'dot', cx: round(x - r * 0.3), cy: round(y - r * 0.35), r: round(r * 0.34), ink: 'glow' },
            ];
        }),
        sparkle(192, 23.6, 2, 'spark'),
        sparkle(304, 23.8, 2.2, 'spark'),
        path('M18 37.6L18 40.4M16.6 40.4L19.4 40.4M16.8 40.4L16.4 44M18 40.4L18 44.8M19.2 40.4L19.6 44', { stroke: 'spark', width: 0.7 }),
    ],
    'shop:frame_solar_flare': () => [
        openRing(20, 'accent', 5, { opacity: 0.18 }),
        ...[92, 116, 140, 164, 188, 212, 236, 260, 284, 308, 332, 356].map((a, i) => flame(a, i % 2 ? 5.2 : 8, 11, 9, 'ringA')),
        ...[98, 122, 146, 170, 194, 218, 242, 266, 290, 314, 338].map((a, i) => flame(a, i % 2 ? 5.6 : 3.6, 8, 7, 'ringB')),
        ...[118, 166, 214, 262, 310].map((a) => flame(a, 2.8, 5, 4, 'glow', 0.9)),
        ...bevel(18.4, 2.2),
        dot(228, 27, 0.8, 'spark'),
        dot(300, 27.4, 1, 'spark'),
        dot(152, 26.6, 0.7, 'spark'),
    ],
    'shop:frame_obsidian_pulse': () => [
        openRing(20.6, 'accent', 3.8, { opacity: 0.2 }),
        ...crystal(236, 25.6, 9),
        ...crystal(304, 25.6, 9),
        ...crystal(214, 23, 7),
        ...crystal(326, 23, 7),
        ...crystal(270, 28, 11),
        ...bevel(18.6, 3.2),
        ...[100, 122, 144, 166].map((a) => poly([at(a - 9, 17.4), at(a - 4, 21.2), at(a + 7, 20.6), at(a + 9, 17.6)], 'base')),
        ...[100, 122, 144, 166].map((a) => path(`M${at(a - 4, 21.2).join(' ')}L${at(a, 17.8).join(' ')}L${at(a + 7, 20.6).join(' ')}`, { stroke: 'spark', width: 0.45, opacity: 0.8 })),
        path(`M${at(206, 18.8).join(' ')}L${at(196, 18.8).join(' ')}L${at(191, 20.4).join(' ')}L${at(185, 17.2).join(' ')}L${at(180, 20.2).join(' ')}L${at(176, 18.8).join(' ')}`, { stroke: 'glow', width: 0.7 }),
        dot(0, 18.8, 1.5, 'spark'),
        dot(0, 18.8, 0.7, 'glow'),
    ],
    'shop:frame_galaxy_halo': () => [
        arc(150, 300, 21.4, 'ringB', 4.6, { opacity: 0.2 }),
        arc(280, 14, 21, 'accent', 4, { opacity: 0.2 }),
        ...bevel(18.6, 2.2),
        arc(100, 206, 21.8, 'ringB', 0.9),
        arc(244, 8, 21.8, 'spark', 0.7, { dash: '4 1.6 0.6 1.6' }),
        { kind: 'dot', cx: 1.8, cy: 1.4, r: 4.7, ink: 'line' },
        { kind: 'dot', cx: 1.8, cy: 1.4, r: 4.2, ink: 'metal' },
        path('M-1.6 -0.4C0.4 0.6 3.4 0.6 5.2 -0.8M-2 2.6C0.4 3.8 3.6 3.6 5.8 2.2', { stroke: 'glow', width: 0.6, opacity: 0.7 }),
        path('M-2 3.6C-6 6.2 -7.6 6.6 -7 5C-6.4 3.6 -3.6 1.4 1 -0.8C6 -3.2 10.2 -4.2 10.6 -3.2C11 -2.2 8.6 -0.4 5.6 1.2', { stroke: 'spark', width: 1 }),
        path('M36.8 7.6C33 4.4 29.4 0.4 25.4 -2.4', { stroke: 'glow', width: 0.9, opacity: 0.6 }),
        sparkle(326, 23.8, 3, 'spark'),
        sparkle(278, 24.6, 1.9, 'glow'),
        sparkle(138, 23.4, 2.3, 'spark'),
        { kind: 'dot', cx: 14.4, cy: -5.4, r: 0.8, ink: 'ringB' },
        dot(192, 24.6, 0.9, 'glow'),
        dot(108, 24, 1, 'ringB'),
        dot(352, 24.4, 1.3, 'accent'),
    ],
};

export function honorFrameShapes(id: BuiltinCustomAvatarFrameId): FrameShape[] {
    return BUILDERS[id]?.() ?? [];
}
