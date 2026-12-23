/** Spring Festival, Lantern Festival, Valentine's Day, Labor Day and Children's Day vector art. */
import {
    arcLeaf, frameGeometry, frameRadius, HEART, leafAt, leavesPath, onArc, petalRing, place, plumBlossom, r2, renderFrame,
    renderTopper, ribsPath, rose, sampleArc, smoothPath, spark, sunflower, sway, tassel, twinkle, wheatEar,
    type Ctx, type FrameMark, type HolidayArt, type Node,
} from './holidaySkinArtKit';

/* ------------------------------------------------------------------------------------------ */
/* 春节 — vermilion lantern on a gold auspicious-cloud brim                                     */
/* ------------------------------------------------------------------------------------------ */

const CLOUD_BRIM = 'M-16.6 4.2C-20.2 4.2-20.8-.6-17.2-1.3C-17.4-5.2-12.4-6.6-10-3.5C-8.2-7-2.4-7-.4-3.4C1.8-7 7.8-6.8 9.4-3.3C12-6.4 17.2-4.8 16.8-1.1C20.6-.6 20.2 4.2 16.6 4.2Z';
const CLOUD_CURLS = 'M-15.4 1.6C-13-1.4-15.6-3.2-16.6-1.4M-7.2 1.4C-3.6 1-3.9-4-6.7-3.6C-8.4-3.2-7.8-1-6.4-1.3M3 1.4C6.8 1.2 6.6-4 3.7-3.7C2-3.4 2.4-1.1 3.9-1.4M12.6 1.6C15.6 1.2 15-2.6 12.9-2.2';
const CLOUD_PUFF = 'M-4.4 1C-5.9 .8-5.8-1.3-4.3-1.5C-4.3-3.2-2.3-3.7-1.5-2.5C-1-4.5 1.7-4.5 2.1-2.4C3-3.4 4.7-2.7 4.5-1.3C5.8-1 5.7 1 4.4 1Z';
const CLOUD_PUFF_CURL = 'M-3.2 0C-2-.1-2-1.6-3.1-1.6M-.2-.1C1.2 0 1.4-2.4 0-2.5C-.9-2.5-1-1.3-.2-1.3M3-.1C3.9-.3 3.8-1.6 3-1.5';

const springArt: HolidayArt = {
    topper: (ctx, rx) => {
        const { c, fill, g, path, line, circle, ellipse, rect } = ctx;
        return renderTopper(ctx, 'spring', rx, {
            paints: ['primaryR', 'primaryV', 'trim', 'trimV', 'trimR'],
            seat: { x: 46.2, y: 2.6, rotate: 18 },
            body: [
                circle(0, -28, 1.9, { fill: 'none', stroke: c.trimMid, strokeWidth: 1.1 }),
                ellipse(0, -14.6, 14, 10.6, { fill: fill('primaryR') }),
                path('M4.6-24.6C14.6-22 16.4-8.6 5.6-4.8C10.4-10 10.2-19.4 4.6-24.6Z', { fill: c.primaryDeep, opacity: 0.3 }),
                line('M-4.4-24.7C-11.2-19.6-11.2-9.6-4.4-4.5M4.4-24.7C11.2-19.6 11.2-9.6 4.4-4.5', c.trimMid, 0.75, 0.85),
                line('M-1.6-25V-4.2M1.6-25V-4.2', c.trimMid, 0.6, 0.45),
                line('M-11.6-17.6C-10.6-20.6-8.8-22.4-6.8-23.2', c.highlight, 1.5, 0.45),
                // Gold lozenge plaque with a four-petal fret.
                path('M0-20.4L5.6-14.8 0-9.2-5.6-14.8Z', { fill: fill('trim'), stroke: c.trimDeep, strokeWidth: 0.4, strokeLinejoin: 'round' }),
                path('M0-18.5L3.7-14.8 0-11.1-3.7-14.8Z', { fill: c.primaryMid }),
                g({ transform: 'translate(0 -14.8)' }, path(petalRing(4, 0.2, 2.9, 1.1, 45), { fill: c.trimBright })),
                // Scalloped gold caps.
                path('M-7.4-23C-7.4-25.6-6-26.6-4.4-26.6H4.4C6-26.6 7.4-25.6 7.4-23C6.2-21.8 4.8-21.8 3.7-23C2.6-21.7 1.1-21.7 0-23C-1.1-21.7-2.6-21.7-3.7-23C-4.8-21.8-6.2-21.8-7.4-23Z', { fill: fill('trimV'), stroke: c.trimDeep, strokeWidth: 0.35 }),
                rect(-7.8, -6.6, 15.6, 3.6, 1.5, { fill: fill('trimV'), stroke: c.trimDeep, strokeWidth: 0.35 }),
                sway(ctx, 16.6, 1.6, -18, tassel(ctx, { cord: 1.6, length: 8.6, width: 2.5, skirt: 'primaryV' })),
                path(CLOUD_BRIM, { fill: fill('trimV'), stroke: c.trimDeep, strokeWidth: 0.6, strokeLinejoin: 'round' }),
                line(CLOUD_CURLS, c.primaryMid, 0.95, 0.9),
                line('M-9.2-4.2C-7.6-6-4-6-2.2-4.3M1-4.6C3-6 6.6-5.8 8-4.2', c.highlight, 0.7, 0.7),
            ],
            floaters: [twinkle(ctx, 24.5, -14.5, true, spark(ctx, 2.7, c.trimMid))],
        });
    },
    geometry: (ringed) => {
        const R = frameRadius(ringed) + 0.8;
        return frameGeometry(frameRadius(ringed), [
            onArc('cloud', R + 0.3, 103, 0.82, 4.4),
            onArc('plum', R + 0.3, 123, 1, 2.8),
            onArc('cloud', R + 0.4, 144, 1, 5.2),
            onArc('plum', R + 0.3, 165, 0.86, 2.4),
            onArc('cloud', R + 0.2, 183, 0.72, 4),
            { ...onArc('charm', R + 1.6, 217, 1, 7.6), rotate: 0 },
        ], { ribbon: sampleArc(92, 203, 8, () => R) });
    },
    frame: (ctx, ringed, geometry) => {
        const { c, fill, g, path, line, ellipse, rect, circle } = ctx;
        const ribbon = smoothPath(geometry.curves.ribbon);
        return renderFrame(ctx, 'spring', ringed, geometry, ['primaryR', 'primaryV', 'trim', 'trimV', 'trimR'], [
            line(ribbon, c.foliage2, 2),
            line(ribbon, c.foliage1, 1.3),
            line(ribbon, c.foliageRib, 0.35),
            ...place(ctx, geometry.marks, 'cloud', () => g(null,
                path(CLOUD_PUFF, { fill: fill('trimV'), stroke: c.trimDeep, strokeWidth: 0.35 }),
                line(CLOUD_PUFF_CURL, c.primaryMid, 0.45),
            )),
            ...place(ctx, geometry.marks, 'plum', () => plumBlossom(ctx, 2.7, c.primaryLight, c.primaryDeep)),
            ...place(ctx, geometry.marks, 'charm', () => g(null,
                circle(0, -4.1, 0.75, { fill: 'none', stroke: c.trimMid, strokeWidth: 0.45 }),
                g({ transform: 'translate(0 2.6)' }, tassel(ctx, { cord: 0.5, length: 3, width: 0.95, skirt: 'primaryV' })),
                ellipse(0, 0, 3.9, 3.1, { fill: fill('primaryR'), stroke: c.primaryDeep, strokeWidth: 0.25 }),
                line('M-1.4-2.8C-3-1.4-3 1.4-1.4 2.8M1.4-2.8C3-1.4 3 1.4 1.4 2.8M0-3V3', c.trimMid, 0.35, 0.9),
                rect(-1.9, -3.6, 3.8, 1.1, 0.45, { fill: fill('trimV') }),
                rect(-1.9, 2.4, 3.8, 1.1, 0.45, { fill: fill('trimV') }),
                line('M-2.8-1C-2.6-1.6-2.3-1.9-2-2.1', c.highlight, 0.45, 0.6),
            )),
        ]);
    },
    glyph: {
        // Plum blossom.
        shape: 'M0-.98A.42 .42 0 0 1 .38-.36A.42 .42 0 0 1 .84.2A.42 .42 0 0 1 .3.52A.42 .42 0 0 1-.3.52A.42 .42 0 0 1-.84.2A.42 .42 0 0 1-.38-.36A.42 .42 0 0 1 0-.98Z',
        detail: 'M-.2 0a.2 .2 0 1 0 .4 0a.2 .2 0 1 0-.4 0Z',
    },
};

/* ------------------------------------------------------------------------------------------ */
/* 元宵节 — hexagonal palace lantern with upturned eaves, glowing from inside                     */
/* ------------------------------------------------------------------------------------------ */

const EAVES = 'M-17.4-24.6C-13-22.6-8-24.4-5-28.6H5C8-24.4 13-22.6 17.4-24.6C16.8-20.6 12.6-19.4 7-19.2H-7C-12.6-19.4-16.8-20.6-17.4-24.6Z';

function lotusPetals(ctx: Ctx, k: number): Node {
    const { c, fill, path } = ctx;
    return ctx.g({ transform: `scale(${k})` },
        path(leafAt(-1.2, 0, -158, 5.4, 1.7) + leafAt(1.2, 0, -22, 5.4, 1.7), { fill: c.accentMid }),
        path(leafAt(-0.7, 0.2, -124, 5.2, 1.7) + leafAt(0.7, 0.2, -56, 5.2, 1.7), { fill: c.accentLight, stroke: c.accentMid, strokeWidth: 0.3 }),
        path(leafAt(0, 0.4, -90, 5.4, 1.8), { fill: fill('accentV'), stroke: c.accentLight, strokeWidth: 0.35 }),
    );
}

const lanternArt: HolidayArt = {
    topper: (ctx, rx) => {
        const { c, fill, g, path, line, circle, rect } = ctx;
        return renderTopper(ctx, 'lantern', rx, {
            paints: ['primary', 'primaryV', 'primaryR', 'accent', 'accentV', 'trim', 'trimV', 'trimR', 'glow'],
            seat: { x: 46.4, y: 2.6, rotate: 15, scale: 0.93 },
            behind: [circle(0, -12, 23, { fill: fill('glow') })],
            body: [
                // Three lit panels of the hexagonal body.
                path('M-6-20L-10.6-20L-13.2-11.8L-10.2-3.6H-5.4L-7.2-11.8Z', { fill: fill('primaryV') }),
                path('M6-20L10.6-20L13.2-11.8L10.2-3.6H5.4L7.2-11.8Z', { fill: fill('primary') }),
                path('M-6-20H6L7.2-11.8L5.4-3.6H-5.4L-7.2-11.8Z', { fill: fill('primaryR') }),
                path('M10.6-20L13.2-11.8L10.2-3.6H5.4L7.2-11.8L6-20Z', { fill: c.primaryDeep, opacity: 0.22 }),
                line('M-10.6-20L-13.2-11.8L-10.2-3.6M10.6-20L13.2-11.8L10.2-3.6M-6-20L-7.2-11.8L-5.4-3.6M6-20L7.2-11.8L5.4-3.6M-13.2-11.8H-7.2M7.2-11.8H13.2', c.accentDeep, 0.85),
                g({ transform: 'translate(0 -11.8)' },
                    circle(0, 0, 5, { fill: c.trimBright, opacity: 0.75 }),
                    plumBlossom(ctx, 4, c.accentMid, c.accentDeep)),
                // Lotus eaves, gold beam and bud finial.
                path(EAVES, { fill: fill('accentV'), stroke: c.trimMid, strokeWidth: 0.9, strokeLinejoin: 'round' }),
                line('M-3.4-27.2C-4.6-24.4-6.4-22.4-8.6-21.2M0-27.2V-20.8M3.4-27.2C4.6-24.4 6.4-22.4 8.6-21.2', c.trimMid, 0.6, 0.7),
                line('M-14-22.9C-11-22-8.4-23-6.4-25', c.highlight, 0.8, 0.4),
                rect(-5.6, -29.6, 11.2, 2, 1, { fill: fill('trimV') }),
                path('M0-34.2C2.6-32.6 2.7-30.4 0-29.4C-2.7-30.4-2.6-32.6 0-34.2Z', { fill: fill('trimR'), stroke: c.trimDeep, strokeWidth: 0.35 }),
                sway(ctx, 16.6, -22.6, -15, tassel(ctx, { cord: 1.4, length: 6.4, width: 1.9, skirt: 'accentV' })),
                // Lotus throne under the lamp.
                rect(-7, -4.4, 14, 4.4, 1.2, { fill: fill('accentV'), stroke: c.trimMid, strokeWidth: 0.6 }),
                g({ transform: 'translate(-8.4 2.6)' }, lotusPetals(ctx, 1.05)),
                g({ transform: 'translate(8.4 2.6)' }, lotusPetals(ctx, 1.05)),
                g({ transform: 'translate(0 3)' }, lotusPetals(ctx, 1.3)),
                rect(-12.4, 1.4, 24.8, 2.8, 1.4, { fill: fill('trimV'), stroke: c.trimDeep, strokeWidth: 0.4 }),
            ],
            floaters: [
                twinkle(ctx, 78, 3, false, spark(ctx, 3, c.primaryMid)),
                twinkle(ctx, 23, -14, true, spark(ctx, 2.4, c.primaryMid)),
            ],
        });
    },
    geometry: (ringed) => {
        const R = frameRadius(ringed) + 0.6;
        const marks: FrameMark[] = [];
        [100, 126, 152, 178].forEach((deg, i) => marks.push(onArc('bead', R + 1, deg, r2(0.86 + i * 0.05), 3)));
        [113, 139, 165, 190].forEach((deg) => marks.push(onArc('lotus', R - 0.1, deg, 0.56, 3.2)));
        marks.push({ ...onArc('charm', R + 1.4, 217, 1, 7.4), rotate: 0 });
        return frameGeometry(frameRadius(ringed), marks, { cord: sampleArc(92, 204, 8, () => R) });
    },
    frame: (ctx, ringed, geometry) => {
        const { c, fill, g, path, line, circle, ellipse, rect } = ctx;
        const cord = smoothPath(geometry.curves.cord);
        return renderFrame(ctx, 'lantern', ringed, geometry, ['primaryR', 'accentV', 'trim', 'trimV', 'trimR', 'glow'], [
            line(cord, c.trimDeep, 1.2),
            line(cord, c.trimMid, 0.7),
            ...place(ctx, geometry.marks, 'lotus', () => lotusPetals(ctx, 1)),
            ...place(ctx, geometry.marks, 'bead', () => g(null,
                circle(0, 0, 4.4, { fill: fill('glow') }),
                ellipse(0, 0, 2.7, 2.3, { fill: fill('primaryR'), stroke: c.primaryDeep, strokeWidth: 0.3 }),
                line('M-1-2C-1.8-1-1.8 1-1 2M1-2C1.8-1 1.8 1 1 2', c.primaryDeep, 0.28, 0.7),
                rect(-1.2, -2.8, 2.4, 0.85, 0.35, { fill: c.accentMid }),
                rect(-1.2, 1.95, 2.4, 0.85, 0.35, { fill: c.accentMid }),
            )),
            ...place(ctx, geometry.marks, 'charm', () => g(null,
                circle(0, 0, 6, { fill: fill('glow') }),
                g({ transform: 'translate(0 2.7)' }, tassel(ctx, { cord: 0.4, length: 3, width: 0.95, skirt: 'accentV' })),
                path('M-2.4-2.4H2.4L3.3 .2 2.2 2.8H-2.2L-3.3 .2Z', { fill: fill('primaryR'), stroke: c.accentDeep, strokeWidth: 0.35, strokeLinejoin: 'round' }),
                line('M-1-2.4L-1.3 .2-.9 2.8M1-2.4L1.3 .2 .9 2.8', c.accentDeep, 0.3, 0.8),
                path('M-4.5-3.7C-3.2-3.2-2-3.7-1.3-4.9H1.3C2-3.7 3.2-3.2 4.5-3.7C4.3-2.5 3.2-2.2 2-2.2H-2C-3.2-2.2-4.3-2.5-4.5-3.7Z', { fill: fill('accentV'), stroke: c.trimMid, strokeWidth: 0.35 }),
                circle(0, -5.4, 0.7, { fill: fill('trimR') }),
            )),
        ]);
    },
    glyph: {
        // Lantern with eaves and tassel.
        shape: 'M-.95-.62C-.6-.52-.4-.66-.26-.98H.26C.4-.66 .6-.52 .95-.62C.9-.4 .72-.34 .56-.32L.72.12 .5.52H.14V.98H-.14V.52H-.5L-.72.12-.56-.32C-.72-.34-.9-.4-.95-.62Z',
        detail: 'M-.2-.22H.2L.26.12 .18.38H-.18L-.26.12Z',
    },
};

/* ------------------------------------------------------------------------------------------ */
/* 情人节 — velvet rose tied into a rose-gold satin bow, ruby heart charm                          */
/* ------------------------------------------------------------------------------------------ */

const BOW_LOOP = 'M0-1.6C4.4-9.6 15.6-13.4 19.2-7.6C21.8-3 19.6 4 14.6 5C9.4 5.8 3.8 3.2 0 1.8Z';
const BOW_FOLD = 'M3.4-.4C7.6-4.6 13.6-7.2 16.4-4.6C17.8-2.2 16 1.6 13 2C9.6 2.4 6 1 3.4-.4Z';
const BOW_TAIL = 'M1.2 0C5.4 3.4 8.8 6.8 10.8 11.6L6.8 10.2 4.6 13.4C3.4 8.6 1.6 5-1.4 1.6Z';

function heart(ctx: Ctx, R: number, facets: boolean): Node {
    const { c, fill, path, line } = ctx;
    return ctx.g({ transform: `scale(${R})` },
        path(HEART, { fill: fill('primaryR'), stroke: c.primaryDeep, strokeWidth: 0.12 }),
        facets ? path('M0 .95L-.5-.18 0-.62 .5-.18ZM-1.03-.36L-.5-.18-.5-.98ZM1.03-.36L.5-.18 .5-.98Z', { fill: c.accentLight, opacity: 0.32 }) : null,
        line('M-.78-.42C-.76-.62-.64-.74-.46-.75', c.highlight, 0.14, 0.8),
    );
}

const valentineArt: HolidayArt = {
    topper: (ctx, rx) => {
        const { c, fill, g, path, line, circle } = ctx;
        const loop = (mirror: boolean) => g(mirror ? { transform: 'scale(-1 1)' } : null,
            path(BOW_LOOP, { fill: fill('trim'), stroke: c.trimDeep, strokeWidth: 0.6, strokeLinejoin: 'round' }),
            path(BOW_FOLD, { fill: c.trimDeep, opacity: 0.5 }),
            line('M3-4.6C7-9 13.4-11.4 16.6-8.6', c.highlight, 1.1, 0.7),
            line('M2.4 .6C5.4 2.4 9 3.6 12.6 3.6', c.trimDeep, 0.55, 0.6),
        );
        return renderTopper(ctx, 'valentine', rx, {
            paints: ['primary', 'primaryR', 'trim'],
            seat: { x: 47.4, y: 1, rotate: 17, scale: 0.94 },
            shadow: 18,
            body: [
                g({ transform: 'translate(2 1)' }, path(BOW_TAIL, { fill: fill('trim'), stroke: c.trimDeep, strokeWidth: 0.5, strokeLinejoin: 'round' })),
                g({ transform: 'translate(-2 1) scale(-1 1)' }, path(BOW_TAIL, { fill: fill('trim'), stroke: c.trimDeep, strokeWidth: 0.5, strokeLinejoin: 'round' })),
                loop(true),
                loop(false),
                path(leafAt(-5, -9, -168, 11, 3.2) + leafAt(5, -10, -24, 11, 3.2), { fill: c.foliage2 }),
                line('M-6.5-9.2L-13-10.6M6.5-10.6L12.6-13.4', c.foliageRib, 0.5, 0.6),
                g({ transform: 'translate(0 -10.6)' }, rose(ctx, 10.4)),
                circle(0, 1.6, 2.5, { fill: fill('trim'), stroke: c.trimDeep, strokeWidth: 0.5 }),
                sway(ctx, 0, 3.6, -17, line('M0 0V2.4', c.trimDeep, 0.7), g({ transform: 'translate(0 5.8)' }, heart(ctx, 3.6, true))),
            ],
            floaters: [
                twinkle(ctx, 76, -11, false, g({ transform: 'rotate(16)' }, heart(ctx, 3.7, false))),
                twinkle(ctx, 27, -19, true, g({ transform: 'rotate(-14)' }, heart(ctx, 2.5, false))),
            ],
        });
    },
    geometry: (ringed) => {
        const R = frameRadius(ringed) + 0.7;
        const marks: FrameMark[] = [];
        for (let deg = 98, i = 0; deg <= 208; deg += 9, i += 1) {
            if (Math.abs(deg - 122) < 8 || Math.abs(deg - 150) < 7) continue;
            const taper = 1 - (0.35 * (deg - 98)) / 110;
            marks.push(arcLeaf('leaf', R, deg, i % 2 ? 42 : -38, (i % 2 ? 4.8 : 3.4) * taper, 1.35 * taper, i % 2));
        }
        marks.push(onArc('rose', R + 0.5, 122, 1, 4), onArc('rose', R + 0.3, 150, 0.78, 3.2), onArc('bud', R + 0.4, 176, 1, 2.6));
        marks.push({ ...onArc('charm', R + 0.8, 225, 1, 3.8), rotate: -12 });
        return frameGeometry(frameRadius(ringed), marks, { vine: sampleArc(94, 210, 5, (a) => R + Math.sin(a / 5.4) * 0.55) });
    },
    frame: (ctx, ringed, geometry) => {
        const { c, fill, g, path, line } = ctx;
        const vine = smoothPath(geometry.curves.vine);
        return renderFrame(ctx, 'valentine', ringed, geometry, ['primary', 'primaryR', 'trimR'], [
            line(vine, c.trimDeep, 0.9),
            line(vine, c.trimMid, 0.5),
            path(leavesPath(geometry.marks, 'leaf', 0), { fill: c.foliage2 }),
            path(leavesPath(geometry.marks, 'leaf', 1), { fill: c.foliage1 }),
            line(ribsPath(geometry.marks, 'leaf'), c.foliageRib, 0.22, 0.7),
            ...place(ctx, geometry.marks, 'rose', () => rose(ctx, 4)),
            ...place(ctx, geometry.marks, 'bud', () => g(null,
                path('M0 .8C-1.9 .4-1.8-2 0-2.8C1.8-2 1.9 .4 0 .8Z', { fill: fill('primary') }),
                line('M0-2.4C-1-1.4-.6-.2 .6 .2', c.accentLight, 0.35, 0.8),
                path('M-1.7 0L0 1.4 1.7 0 .7 1.2H-.7Z', { fill: c.trimDeep }),
            )),
            ...place(ctx, geometry.marks, 'charm', () => g(null,
                heart(ctx, 3.5, true),
                g({ transform: 'translate(2.7 -2.9)' }, spark(ctx, 1.5, c.trimMid)),
            )),
        ]);
    },
    glyph: { shape: 'M0 .92C-.4 .56-1 .12-1-.38C-1-.75-.75-.95-.48-.95C-.26-.95-.09-.83 0-.62C.09-.83 .26-.95 .48-.95C.75-.95 1-.75 1-.38C1 .12 .4 .56 0 .92Z' },
};

/* ------------------------------------------------------------------------------------------ */
/* 劳动节 — sunflower over crossed harvest wheat                                                */
/* ------------------------------------------------------------------------------------------ */

const laborArt: HolidayArt = {
    topper: (ctx, rx) => {
        const { c, g, path, line } = ctx;
        return renderTopper(ctx, 'labor', rx, {
            paints: ['primaryR', 'accentR', 'trim'],
            seat: { x: 46.4, y: 2.2, rotate: 16 },
            shadow: 18,
            body: [
                // Crossed ears: each stem starts under the bloom and leans outwards.
                g({ transform: 'translate(5 5) rotate(-66)' }, wheatEar(ctx, 27, 5)),
                sway(ctx, -5, 5, 66, wheatEar(ctx, 27, 5)),
                path(leafAt(-3, 1.4, 172, 14, 3) + leafAt(3, 1.4, 8, 14, 3), { fill: c.foliage2 }),
                line('M-5 1.6L-13.6 2.8M5 1.6L13.6 2.8', c.trimBright, 0.5, 0.55),
                g({ transform: 'translate(0 -11.4)' }, sunflower(ctx, 14.6, true)),
            ],
            floaters: [twinkle(ctx, 75, -16, false, spark(ctx, 3, c.primaryMid))],
        });
    },
    geometry: (ringed) => {
        const R = frameRadius(ringed) + 0.7;
        const marks: FrameMark[] = [arcLeaf('leaf', R, 101, 158, 5.2, 1.5, 0), arcLeaf('leaf', R, 104, 200, 4.2, 1.3, 0), arcLeaf('leaf', R, 136, 34, 5.6, 1.6, 0), arcLeaf('leaf', R, 135, -30, 4.2, 1.3, 0)];
        for (let deg = 150, i = 0; deg <= 218; deg += 8.4, i += 1) {
            const taper = 1 - (0.28 * i) / 8;
            marks.push(arcLeaf('grain', R + 0.2, deg, 32, 4.7 * taper, 1.25 * taper, 1), arcLeaf('grain', R - 0.2, deg + 3, -30, 3.7 * taper, 1.05 * taper, 0));
        }
        marks.push(arcLeaf('grain', R, 222, 4, 3.8, 0.95, 1));
        marks.push(onArc('sun', R + 0.4, 118, 1, 5.3));
        return frameGeometry(frameRadius(ringed), marks, { stem: sampleArc(96, 223, 8, () => R) });
    },
    frame: (ctx, ringed, geometry) => {
        const { c, path, line } = ctx;
        const { marks } = geometry;
        return renderFrame(ctx, 'labor', ringed, geometry, ['primaryR', 'accentR'], [
            line(smoothPath(geometry.curves.stem), c.foliageRib, 0.6),
            path(leavesPath(marks, 'leaf'), { fill: c.foliage2 }),
            line(ribsPath(marks, 'leaf'), c.trimBright, 0.25, 0.6),
            path(leavesPath(marks, 'grain', 0), { fill: c.primaryDeep }),
            path(leavesPath(marks, 'grain', 1), { fill: c.foliage1, stroke: c.foliageRib, strokeWidth: 0.2 }),
            line(ribsPath(marks, 'grain'), c.trimBright, 0.28, 0.7),
            ...place(ctx, marks, 'sun', () => sunflower(ctx, 5.3, false)),
        ]);
    },
    glyph: {
        shape: petalRing(8, 0.2, 0.78, 0.3, 0),
        detail: 'M-.36 0a.36 .36 0 1 0 .72 0a.36 .36 0 1 0-.72 0Z',
    },
};

/* ------------------------------------------------------------------------------------------ */
/* 儿童节 — origami paper boat flying a tri-color pennant                                         */
/* ------------------------------------------------------------------------------------------ */

const childrenArt: HolidayArt = {
    topper: (ctx, rx) => {
        const { c, fill, g, path, line, circle } = ctx;
        const crease = (d: string) => line(d, c.primaryDeep, 0.45, 0.55);
        return renderTopper(ctx, 'children', rx, {
            paints: ['primary', 'primaryV'],
            seat: { x: 46, y: 2.4, rotate: 13 },
            shadow: 17,
            body: [
                line('M0-7V-31', c.trimDeep, 1.1),
                sway(ctx, 0.4, -30.4, 0,
                    path('M0 0C5-2.4 8 1.8 13-.6L11.6 3.2C7.6 4.8 5 1.2 0 3.4Z', { fill: c.accentMid }),
                    path('M0 3.4C5 1.2 7.6 4.8 11.6 3.2L10.4 6.4C7 7.6 4.8 4.8 0 6.8Z', { fill: c.accentLight }),
                    path('M0 6.8C4.8 4.8 7 7.6 10.4 6.4L9 9.4C6.2 10.2 4.4 8.2 0 10Z', { fill: c.accentDeep }),
                ),
                circle(0, -31, 1.3, { fill: c.trimMid, stroke: c.trimDeep, strokeWidth: 0.4 }),
                // Folded sail: lit face, shaded face.
                path('M0-20.5L10.4-5H-10.4Z', { fill: c.accentLight, stroke: c.trimDeep, strokeWidth: 0.5, strokeLinejoin: 'round' }),
                path('M0-20.5L10.4-5H0Z', { fill: c.trimMid, opacity: 0.85 }),
                // Hull: two outer folds in front of the sail.
                path('M-19.4-9.6L0-4.4 19.4-9.6 11.4 4.6H-11.4Z', { fill: c.trimBright, stroke: c.primaryMid, strokeWidth: 0.7, strokeLinejoin: 'round' }),
                path('M-19.4-9.6L0-4.4-11.4 4.6Z', { fill: c.primaryLight, opacity: 0.55 }),
                path('M19.4-9.6L0-4.4 11.4 4.6Z', { fill: fill('primary'), opacity: 0.85 }),
                path('M0-4.4L11.4 4.6H-11.4Z', { fill: c.trimBright }),
                path('M-9.4 3L-11.4 4.6H11.4L9.4 3Z', { fill: c.accentMid }),
                crease('M0-4.4L-11.4 4.6M0-4.4L11.4 4.6'),
                line('M-16.8-8.2L-3-4.6', c.highlight, 0.9, 0.9),
                // Curling paper wave under the keel.
                path('M-17.5 6.6C-15.5 2.8-11.5 3-10 5.4C-8 2.8-3.8 2.8-2.2 5.4C-.2 2.8 4 2.8 5.8 5.4C7.8 2.8 12 2.8 13.4 5.2C15 3.6 17.4 4.4 17.8 6.6C12 8.8-12 8.8-17.5 6.6Z', { fill: fill('primaryV'), stroke: c.trimBright, strokeWidth: 0.6 }),
            ],
            floaters: [
                twinkle(ctx, 75, 6, false, g({ transform: 'rotate(12)' }, path('M0-3.2L.95-1.1 3.2-.9 1.5.6 2 2.8 0 1.7-2 2.8-1.5.6-3.2-.9-.95-1.1Z', { fill: c.accentMid, stroke: c.accentMid, strokeWidth: 0.7, strokeLinejoin: 'round' }))),
                twinkle(ctx, 25, -12, true, path('M0-2.6L.8-.9 2.6-.7 1.2.5 1.6 2.3 0 1.4-1.6 2.3-1.2.5-2.6-.7-.8-.9Z', { fill: c.trimMid, stroke: c.trimMid, strokeWidth: 0.7, strokeLinejoin: 'round' })),
            ],
        });
    },
    geometry: (ringed) => {
        const R = frameRadius(ringed) + 0.6;
        const marks: FrameMark[] = [];
        for (let deg = 100, i = 0; deg <= 196; deg += 16, i += 1) {
            marks.push(onArc('flag', R, deg, r2(1 - i * 0.03), 5, { tone: i % 3 }));
            if (deg < 196) marks.push(onArc('candy', R + 0.2, deg + 8, 1, 1, { tone: (i + 1) % 3 }));
        }
        marks.push({ ...onArc('charm', R + 2.4, 222, 1, 5), rotate: -45 });
        return frameGeometry(frameRadius(ringed), marks, { cord: sampleArc(92, 206, 8, () => R) });
    },
    frame: (ctx, ringed, geometry) => {
        const { c, g, path, line, circle } = ctx;
        const tones = [c.foliage2, c.trimMid, c.accentDeep];
        return renderFrame(ctx, 'children', ringed, geometry, [], [
            ...place(ctx, geometry.marks, 'flag', (m) => g(null,
                path('M-2.6 0H2.6L.5-4.1Q0-4.7-.5-4.1Z', { fill: tones[m.tone ?? 0], stroke: tones[m.tone ?? 0], strokeWidth: 0.4, strokeLinejoin: 'round' }),
                path('M0 0H2.6L.5-4.1Q.2-4.5 0-4.5Z', { fill: c.primaryDeep, opacity: 0.16 }),
                circle(0, -1.6, 0.55, { fill: c.trimBright, opacity: 0.9 }),
            )),
            line(smoothPath(geometry.curves.cord), c.foliage1, 0.85),
            ...place(ctx, geometry.marks, 'candy', (m) => g(null,
                circle(0, 0, 1.05, { fill: tones[m.tone ?? 0], stroke: c.trimBright, strokeWidth: 0.35 }),
                circle(-0.3, -0.3, 0.28, { fill: c.highlight, opacity: 0.9 }),
            )),
            // Kite: four folded faces, spine and a bow tail.
            ...place(ctx, geometry.marks, 'charm', () => g(null,
                line('M0 4.2C-1.2 5.4 1 6.2 0 7.6', c.foliageRib, 0.45),
                path('M0 6.2L-1.3 5.5V6.9ZM0 6.2L1.3 5.5V6.9Z', { fill: c.foliage2 }),
                path('M0-4.6L-3.4-.6H0Z', { fill: c.primaryLight }),
                path('M0-4.6L3.4-.6H0Z', { fill: c.primaryMid }),
                path('M0 4.4L-3.4-.6H0Z', { fill: c.accentLight }),
                path('M0 4.4L3.4-.6H0Z', { fill: c.accentMid }),
                line('M0-4.6L3.4-.6 0 4.4-3.4-.6ZM0-4.6V4.4M-3.4-.6H3.4', c.trimBright, 0.35),
            )),
        ]);
    },
    glyph: {
        // Paper boat.
        shape: 'M0-.92L.5-.06 1-.2 .58.7H-.58L-1-.2-.5-.06Z',
        detail: 'M-.42 .06L0 .2 .42 .06 0 .56Z',
    },
};

export const FIRST_HALF_ART = {
    spring: springArt,
    lantern: lanternArt,
    valentine: valentineArt,
    labor: laborArt,
    children: childrenArt,
} as const;
