/**
 * Pure geometry for the 16 honor and shop avatar frames.
 *
 * The avatar fills the 0..36 square (centre 18,18); the canvas reaches 6 units past it on every
 * side. Nothing is drawn in the `x > 26 && y > 26` corner, which belongs to the companion dot.
 */
import type { CustomAvatarFrameId } from '@/sync/apiHonors';
import type { FramePalette } from './honorFramePalettes';

export const HONOR_FRAME_VIEWBOX = '-6 -6 48 48';
/** Canvas size relative to the avatar box. */
export const HONOR_FRAME_SCALE = 48 / 36;
const C = 18;

type Ink = keyof FramePalette;

export type FrameShape =
    | { kind: 'arc'; d: string; ink: Ink; width: number; dash?: string; opacity?: number }
    | { kind: 'fill'; d: string; ink: Ink; opacity?: number }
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

const BUILDERS: Record<CustomAvatarFrameId, () => FrameShape[]> = {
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
    'shop:frame_cyber_neon': () => [
        arc(95, 175, 18.8, 'ringA', 2.2),
        arc(190, 265, 18.8, 'ringB', 2.2),
        arc(280, 14, 18.8, 'ringA', 2.2),
        arc(130, 230, 21.4, 'ringB', 0.8),
        dot(182, 21.4, 0.9, 'spark'),
        dot(272, 18.8, 1.1, 'accent'),
    ],
    'shop:frame_sakura_drift': () => [
        openRing(18.3, 'ringB', 1.6),
        ...[0, 72, 144, 216, 288].map((a) => {
            const [x, y] = at(215, 19.4);
            const rad = (a * Math.PI) / 180;
            return { kind: 'dot', cx: round(x + 2 * Math.cos(rad)), cy: round(y + 2 * Math.sin(rad)), r: 1.5, ink: 'ringA' } as FrameShape;
        }),
        dot(215, 19.4, 1, 'spark'),
        leaf(300, 19.4, 'accent'),
        dot(150, 21.6, 1.1, 'accent'),
        dot(340, 21.4, 0.8, 'ringA'),
    ],
    'shop:frame_jade_orbit': () => [
        openRing(18.3, 'ringA', 1.7),
        arc(110, 340, 21.2, 'ringB', 0.9),
        dot(160, 21.2, 1.8, 'accent'),
        dot(250, 21.2, 1.2, 'ringB'),
        dot(330, 21.2, 1.5, 'spark'),
    ],
    'shop:frame_solar_flare': () => [
        openRing(18.2, 'ringA', 1.8),
        ...[105, 135, 165, 195, 225, 255, 285, 315, 345].map((a, i) => spike(a, 18.8, i % 2 ? 21.6 : 23.4, 6, i % 2 ? 'accent' : 'ringB')),
    ],
    'shop:frame_obsidian_pulse': () => [
        openRing(18.6, 'ringA', 2.6),
        openRing(21.4, 'ringB', 0.8, { dash: '6 2 1 2' }),
        ...[180, 270, 0].map((a) => spike(a, 17.6, 22.8, 3, 'ringB')),
        dot(225, 18.6, 0.9, 'spark'),
    ],
    'shop:frame_galaxy_halo': () => [
        openRing(18.3, 'ringA', 1.6),
        arc(160, 30 - 14, 20.8, 'ringB', 1.3, { opacity: 0.75 }),
        sparkle(245, 22, 1.9, 'spark'),
        sparkle(140, 21.4, 1.3, 'spark'),
        dot(200, 22.6, 0.7, 'accent'),
        dot(285, 22.6, 0.9, 'accent'),
        dot(350, 22.2, 0.7, 'spark'),
    ],
};

export function honorFrameShapes(id: CustomAvatarFrameId): FrameShape[] {
    return BUILDERS[id]();
}
