/** Dragon Boat, Qixi, Mid-Autumn, National Day and Halloween vector art. */
import {
    arcLeaf, crescentPath, frameGeometry, frameRadius, goldStar, leafAt, leavesPath, onArc, petalRing, place, r2, renderFrame,
    renderTopper, ribAt, ribsPath, roundPetals, sampleArc, smoothPath, spark, spokes, STAR4, star5, sway, tassel, twinkle, wheatEar,
    type Ctx, type FrameMark, type HolidayArt, type Node,
} from './holidaySkinArtKit';

/* ------------------------------------------------------------------------------------------ */
/* 端午节 — bamboo-leaf zongzi bound with cinnabar and gold cord                                  */
/* ------------------------------------------------------------------------------------------ */

const ZONGZI = 'M-3.4-23.4C-1.6-25.8 2-25.8 3.8-23.4C8.6-17.6 14-10 17-3.6C18.9 .7 16.8 4.9 12.4 5.2C4 5.9-4 5.9-12.4 5.2C-16.8 4.9-18.9 .7-17-3.6C-13.8-10-8.2-17.6-3.4-23.4Z';
/** The leaf folded across the front, from the apex to the lower right. */
const ZONGZI_WRAP = 'M-3.4-23.4C-1.6-25.8 2-25.8 3.8-23.4C5-14.6 8.6-4 14.6 4.8C9.6 5.6-4 5.9-12.4 5.2C-16.8 4.9-18.9 .7-17-3.6C-13.8-10-8.2-17.6-3.4-23.4Z';
const ZONGZI_CORD = 'M-12.6-11.2C-8.6-8.8-4.4-7.4 0-7.2C4.6-7.4 9-8.8 12.8-11.2M0-7.2C-3.4-3-6.6 1-9 5.4M0-7.2C3.4-3 6.6 1 9 5.4';

const dragonboatArt: HolidayArt = {
    topper: (ctx, rx) => {
        const { c, fill, g, path, line, circle } = ctx;
        return renderTopper(ctx, 'dragonboat', rx, {
            paints: ['primary', 'primaryR', 'accent', 'accentV', 'trim', 'trimR', 'foliage'],
            seat: { x: 46.2, y: 2, rotate: 16 },
            shadow: 18,
            body: [
                // Slender bamboo leaves fanned out behind the dumpling.
                path(leafAt(-6, 1, -164, 19, 2.7) + leafAt(6, 0, -30, 20, 2.7), { fill: c.foliage2 }),
                path(leafAt(-6, 2, 176, 18, 2.6) + leafAt(6, 1.6, -8, 18, 2.6) + leafAt(5, -6, -52, 19, 2.4), { fill: c.primaryMid }),
                line(ribAt(-6, 1, -164, 19) + ribAt(6, 0, -30, 20) + ribAt(-6, 2, 176, 18) + ribAt(6, 1.6, -8, 18) + ribAt(5, -6, -52, 19), c.foliageRib, 0.45, 0.7),
                path(ZONGZI, { fill: fill('primaryR'), stroke: c.primaryDeep, strokeWidth: 0.7, strokeLinejoin: 'round' }),
                // Overlapping leaf wraps.
                path(ZONGZI, { fill: c.primaryDeep, opacity: 0.45 }),
                path(ZONGZI_WRAP, { fill: fill('primaryR') }),
                line('M3.8-23.2C5-14.6 8.6-4 14.4 4.6', c.primaryDeep, 0.8, 0.8),
                line('M2-22.6C2.6-13.6 5.4-3.6 9.6 5M.2-22.6C-.2-13.6 1-3.6 3.4 5.4M-1.6-22.4C-3.6-13.6-4-4-3.6 5.4M-3.4-21.6C-7.4-13-9.6-4-10.6 5', c.trimBright, 0.45, 0.42),
                line('M-8-15.4C-10.4-12-12.8-8-14.6-4', c.highlight, 1.5, 0.5),
                // Silk cord: two turns, a gold thread and a tied bow.
                line(ZONGZI_CORD, c.accentDeep, 2.4),
                line(ZONGZI_CORD, c.accentMid, 1.6),
                line(ZONGZI_CORD, c.trimMid, 0.5),
                path('M0-7.2C-3-13.4-9.6-14-9-10C-8.4-7-4-5.8 0-7.2ZM0-7.2C3-13.4 9.6-14 9-10C8.4-7 4-5.8 0-7.2Z', { fill: fill('accent'), stroke: c.accentDeep, strokeWidth: 0.5, strokeLinejoin: 'round' }),
                circle(0, -7.4, 2, { fill: fill('trimR'), stroke: c.trimDeep, strokeWidth: 0.35 }),
                sway(ctx, 0, -5.8, -16, tassel(ctx, { cord: 1.4, length: 6.4, width: 1.9, skirt: 'accentV' })),
            ],
            floaters: [twinkle(ctx, 24.5, -14, true, spark(ctx, 2.6, c.trimMid))],
        });
    },
    geometry: (ringed) => {
        const R = frameRadius(ringed) + 0.6;
        const marks: FrameMark[] = [];
        for (let deg = 97, i = 0; deg <= 198; deg += 9.2, i += 1) {
            const taper = 1 - (0.3 * i) / 11;
            marks.push(arcLeaf('blade', R, deg, i % 2 ? 30 : 12, (i % 2 ? 8.2 : 7.4) * taper, 1.05 * taper, i % 2));
            if (i % 2 === 0) marks.push(arcLeaf('blade', R - 0.2, deg + 3, -20, 5 * taper, 0.8 * taper, 1));
        }
        marks.push({ ...onArc('charm', R + 1.7, 216, 1, 7.4), rotate: 0 });
        return frameGeometry(frameRadius(ringed), marks, { stem: sampleArc(93, 204, 8, () => R) });
    },
    frame: (ctx, ringed, geometry) => {
        const { c, fill, g, path, line, circle } = ctx;
        const { marks } = geometry;
        return renderFrame(ctx, 'dragonboat', ringed, geometry, ['primaryR', 'accentV', 'trim', 'trimR'], [
            line(smoothPath(geometry.curves.stem), c.foliage2, 0.8),
            path(leavesPath(marks, 'blade', 1), { fill: c.foliage2 }),
            path(leavesPath(marks, 'blade', 0), { fill: c.foliage1 }),
            line(ribsPath(marks, 'blade'), c.foliageRib, 0.26, 0.75),
            // Jade sachet: a gathered pouch under a cinnabar tie.
            ...place(ctx, marks, 'charm', () => g(null,
                line('M0-5.4V-3', c.accentMid, 0.5),
                g({ transform: 'translate(0 2.9)' }, tassel(ctx, { cord: 0.4, length: 2.8, width: 0.95, skirt: 'accentV' })),
                path('M-1.5-2.4C-4.8-.8-4.5 3.4 0 3.4C4.5 3.4 4.8-.8 1.5-2.4Z', { fill: fill('primaryR'), stroke: c.primaryDeep, strokeWidth: 0.35 }),
                path('M-1.4-2.5L-2.4-4.3C-1.4-4.8-.8-4-0-4.5C.8-4 1.4-4.8 2.4-4.3L1.4-2.5Z', { fill: c.primaryMid, stroke: c.primaryDeep, strokeWidth: 0.3, strokeLinejoin: 'round' }),
                g({ transform: 'translate(0 .7)' }, path(petalRing(4, 0.25, 1.5, 0.6, 45), { fill: c.trimBright, opacity: 0.9 })),
                line('M-1.7-2.4H1.7', c.accentMid, 1),
                circle(0, -2.4, 0.65, { fill: fill('trimR') }),
                line('M-2.9 .4C-2.9-.5-2.5-1-2-1.3', c.highlight, 0.4, 0.65),
            )),
        ]);
    },
    glyph: {
        // Zongzi with a tied cord.
        shape: 'M-.12-.86C-.05-.96 .05-.96 .12-.86L.9.52C.98.7 .88.86 .68.86H-.68C-.88.86-.98.7-.9.52Z',
        detail: 'M-.6.04C-.2.26 .2.26 .6.04L.7.22C.24.48-.24.48-.7.22Z',
    },
};

/* ------------------------------------------------------------------------------------------ */
/* 七夕节 — silver crescent cradling a magpie plume, twin weaver stars                            */
/* ------------------------------------------------------------------------------------------ */

/** Magpie tail feather sweeping from the quill at (0, 0) up to a rounded tip at (17, -29). */
const PLUME = 'M0 0C-3.4-6.6-3.4-14.6 1.2-21C5-26.2 10.8-29.6 17-29.8C18.8-24.6 17.8-18.2 14-12.8C10.2-7.4 5.2-3 0 0Z';
const PLUME_SHADE = 'M0 0C2-10 7.4-20.6 17-29.8C18.8-24.6 17.8-18.2 14-12.8C10.2-7.4 5.2-3 0 0Z';
const PLUME_TIP = 'M7-26.6C10-28.6 13.4-29.7 17-29.8C18.2-26.2 18.1-22.2 16.6-18.2C14.8-20.4 13.4-20.4 12.4-22.4C10.6-22.8 9.6-24.6 7-26.6Z';
const PLUME_BARBS = 'M1.1-5L-1.6-9.4M2.6-9.6L-1.2-14.6M4.8-14.2L1-19.6M7.4-18.4L4-23.4M2-7.4L6.6-6.6M4-12L10-10.8M6.4-16.4L13-14.6M9.4-20.6L15.4-18.4';
/** Splits in the vane, which make it read as a feather rather than a leaf. */
const PLUME_SPLITS = 'M-2.5-10.6L-.2-9.4-2.7-8.6ZM-.6-18L1.6-16-1.3-16.4ZM11.8-9.9L8.8-10 10.6-8.4ZM15.6-15.6L12.4-15.4 14.6-13.8Z';

function plume(ctx: Ctx, light: string, shade: string, moon: string): Node {
    const { c, path, line } = ctx;
    return ctx.g(null,
        path(PLUME, { fill: light, stroke: c.primaryDeep, strokeWidth: 0.6, strokeLinejoin: 'round' }),
        path(PLUME_SHADE, { fill: shade, opacity: 0.62 }),
        path(PLUME_TIP, { fill: moon, opacity: 0.95 }),
        line(PLUME_BARBS, c.trimBright, 0.42, 0.5),
        path(PLUME_SPLITS, { fill: c.primaryDeep, opacity: 0.8 }),
        line('M-.8 1.6C1.6-9.4 6.8-19.4 15.6-28', c.trimBright, 0.75, 0.95),
    );
}

const qixiArt: HolidayArt = {
    topper: (ctx, rx) => {
        const { c, fill, g, path, line, circle } = ctx;
        return renderTopper(ctx, 'qixi', rx, {
            paints: ['primary', 'primaryR', 'accent', 'accentR', 'trim', 'trimR', 'glow'],
            seat: { x: 46.2, y: 1.8, rotate: 15 },
            shadow: 15,
            behind: [circle(0, -12, 21, { fill: fill('glow'), opacity: 0.55 })],
            body: [
                // Two plume feathers rise out of the crescent; the front one sways.
                g({ transform: 'translate(-1.6 1) rotate(30) scale(.86)' }, plume(ctx, c.accentMid, c.accentDeep, c.accentLight)),
                sway(ctx, -3.4, 0.6, -3, plume(ctx, fill('primary'), c.primaryDeep, c.trimBright)),
                // Silver crescent leaning back on the corner.
                g({ transform: 'translate(-3.2-9.6) rotate(24)' },
                    path(crescentPath(14.6, 12.4, 8.4), { fill: fill('trim'), stroke: c.trimDeep, strokeWidth: 0.7, strokeLinejoin: 'round' }),
                    line('M-13-1.6C-13 5-8.4 11.4-1.4 12.7', c.highlight, 1.5, 0.95),
                    circle(-7.4, 6.4, 1.2, { fill: c.trimDeep, opacity: 0.3 }),
                    circle(-1.6, 10.2, 0.8, { fill: c.trimDeep, opacity: 0.3 }),
                    circle(6, 9.4, 1.4, { fill: c.trimDeep, opacity: 0.28 }),
                ),
                g({ transform: 'translate(-6.6-14.6)' },
                    path(STAR4, { transform: 'scale(4.4)', fill: fill('accentR'), stroke: c.accentDeep, strokeWidth: 0.09 }),
                    circle(0, 0, 0.95, { fill: c.trimBright }),
                ),
            ],
            floaters: [
                twinkle(ctx, 77, -8, false, spark(ctx, 3.8, c.primaryMid)),
                twinkle(ctx, 72, 4, true, spark(ctx, 2.8, c.accentMid)),
            ],
        });
    },
    geometry: (ringed) => {
        const R = frameRadius(ringed) + 0.9;
        const width = (deg: number) => 1.7 * Math.sin(((deg - 92) / 114) * Math.PI);
        const marks: FrameMark[] = [];
        [[104, 1.05, 1.6], [119, 0.7, -0.2], [131, 1.45, 0.9], [147, 0.75, 1.9], [160, 1.2, 0], [175, 0.7, 1.7], [188, 1, 0.5]]
            .forEach(([deg, scale, off], i) => marks.push({ ...onArc('star', R + off, deg, r2(scale), r2(2 * scale), { tone: i % 3 }), rotate: 0 }));
        [98, 112, 125, 139, 153, 168, 182, 195].forEach((deg, i) => marks.push(onArc('dust', R + (i % 2 ? 2.4 : -0.9), deg, 1, 0.45, { tone: i % 2 })));
        marks.push({ ...onArc('charm', R + 0.6, 222, 1, 5.6), rotate: 0 });
        return frameGeometry(frameRadius(ringed), marks, {
            bridgeA: sampleArc(92, 206, 5, (a) => R + Math.sin((a - 92) / 12) * width(a)),
            bridgeB: sampleArc(92, 206, 5, (a) => R - Math.sin((a - 92) / 12) * width(a)),
        });
    },
    frame: (ctx, ringed, geometry) => {
        const { c, fill, g, path, line, circle } = ctx;
        const { marks } = geometry;
        const tones = [c.foliage1, c.accentMid, c.foliage2];
        return renderFrame(ctx, 'qixi', ringed, geometry, ['trim'], [
            line(smoothPath(geometry.curves.bridgeB), c.foliage2, 0.7, 0.8),
            line(smoothPath(geometry.curves.bridgeA), c.foliage1, 1.15),
            line(smoothPath(geometry.curves.bridgeA), c.foliageRib, 0.35, 0.9),
            ...place(ctx, marks, 'dust', (m) => circle(0, 0, 0.42, { fill: m.tone ? c.accentMid : c.foliage1 })),
            ...place(ctx, marks, 'star', (m) => g(null,
                path(STAR4, { transform: 'scale(2.1)', fill: tones[m.tone ?? 0], stroke: tones[m.tone ?? 0], strokeWidth: 0.16, strokeLinejoin: 'round' }),
                path(STAR4, { transform: 'scale(1.05)', fill: c.trimBright }),
            )),
            ...place(ctx, marks, 'charm', () => g(null,
                g({ transform: 'rotate(-38)' },
                    path(crescentPath(4.2, 3.7, 2.7), { fill: fill('trim'), stroke: c.trimDeep, strokeWidth: 0.45, strokeLinejoin: 'round' }),
                ),
                g({ transform: 'translate(.7-1)' }, path(STAR4, { transform: 'scale(2.1)', fill: c.accentMid }), circle(0, 0, 0.4, { fill: c.trimBright })),
                g({ transform: 'translate(3.6-3.6)' }, path(STAR4, { transform: 'scale(1.7)', fill: c.foliage1 }), circle(0, 0, 0.32, { fill: c.trimBright })),
            )),
        ]);
    },
    glyph: { shape: 'M.1-.94A.95 .95 0 1 0 .94.36A.82 .82 0 0 1 .1-.94ZM.6-.8L.69-.53 .96-.44 .69-.35 .6-.08 .51-.35 .24-.44 .51-.53Z' },
};

/* ------------------------------------------------------------------------------------------ */
/* 中秋节 — harvest moon, jade rabbit and osmanthus                                               */
/* ------------------------------------------------------------------------------------------ */

/** Seated rabbit facing right, about 15 wide and 21 tall, feet on y = 0. */
const RABBIT_BODY = 'M-5.8 0C-8.6-1.2-9-5.6-6.6-8.4C-4.8-10.6-2-11-.2-11.6C-1.2-14-.2-16.4 2.4-16.9C5.4-17.4 7.8-15.2 7.5-12.6C7.3-10.8 5.8-9.8 4.4-9.4C5-7.4 5-5.4 4.6-3.6C5.8-3 6.4-1.4 5.8 0Z';
const RABBIT_EARS = 'M1.2-16.2C-1.8-18.4-4.6-22.6-3.6-24.8C-2-26.2 1.8-21.6 3-16.8ZM3-16.8C2.4-20.4 3-25.2 5.2-25.8C7.2-25.4 6.6-20.2 5-16.2Z';

function rabbit(ctx: Ctx, detail: boolean): Node {
    const { c, path, line, circle } = ctx;
    const edge = detail ? 0.65 : 1;
    return ctx.g(null,
        path(RABBIT_EARS, { fill: c.trimBright, stroke: c.accentDeep, strokeWidth: edge, strokeLinejoin: 'round' }),
        path(RABBIT_BODY, { fill: c.trimBright, stroke: c.accentDeep, strokeWidth: edge, strokeLinejoin: 'round' }),
        detail ? circle(-7.6, -2.6, 1.9, { fill: c.trimBright, stroke: c.accentDeep, strokeWidth: 0.55 }) : null,
        detail ? line('M-2.6 0C-.4-1.6-.2-4.6-2.4-6.2M4.2-3.4C3.2-3.4 2.4-2.8 2.2-1.8', c.accentDeep, 0.5, 0.65) : null,
        detail ? path(leafAt(1.8, -17.4, -125, 6, 0.7) + leafAt(4.4, -17.6, -83, 6.6, 0.7), { fill: c.accentMid, opacity: 0.75 }) : null,
        circle(4.7, -13.6, detail ? 0.75 : 1, { fill: c.accentDeep }),
        detail ? circle(3, -11.4, 1, { fill: c.accentMid, opacity: 0.4 }) : null,
    );
}

function osmanthus(ctx: Ctx, R: number): Node {
    const { c, path, circle } = ctx;
    return ctx.g(null,
        path(roundPetals(4, R * 0.5, R * 0.5, 45), { fill: c.primaryMid, stroke: c.accentDeep, strokeWidth: r2(R * 0.13) }),
        circle(0, 0, r2(R * 0.24), { fill: c.accentMid }),
    );
}

const midautumnArt: HolidayArt = {
    topper: (ctx, rx) => {
        const { c, fill, g, path, line, circle } = ctx;
        return renderTopper(ctx, 'midautumn', rx, {
            paints: ['primaryR', 'trim', 'glow'],
            seat: { x: 46.4, y: 2.2, rotate: 13 },
            shadow: 17,
            behind: [circle(1, -13, 23, { fill: fill('glow') })],
            body: [
                circle(1, -13.4, 15.4, { fill: fill('primaryR'), stroke: c.trimMid, strokeWidth: 1 }),
                circle(1, -13.4, 14.1, { fill: 'none', stroke: c.highlight, strokeWidth: 0.6, strokeOpacity: 0.6 }),
                g({ fill: c.primaryDeep, opacity: 0.26 },
                    circle(9.6, -20.2, 2.5, {}), circle(12, -13.6, 1.6, {}), circle(-8.8, -15.6, 1.9, {}), circle(-4.6, -23.6, 1.3, {}), circle(10, -7.6, 1.9, {}),
                ),
                line('M-10.4-20.2C-8.6-23.4-5.8-25.4-2.6-26.2', c.highlight, 1.4, 0.85),
                g({ transform: 'translate(-.4 .8) scale(.88)' }, rabbit(ctx, true)),
                // Osmanthus sprig laid along the seat.
                path(leafAt(-3, 3, -170, 15, 2.9) + leafAt(6, 3, -16, 14, 2.9), { fill: c.foliage1 }),
                path(leafAt(-4, 3.6, 168, 12.4, 2.6) + leafAt(5, 3.6, 10, 13, 2.6), { fill: c.foliage2 }),
                line(ribAt(-3, 3, -170, 15) + ribAt(6, 3, -16, 14) + ribAt(-4, 3.6, 168, 12.4) + ribAt(5, 3.6, 10, 13), c.foliageRib, 0.45, 0.7),
                g({ transform: 'translate(-7.2 2.6)' }, osmanthus(ctx, 2.7)),
                g({ transform: 'translate(-2.2 4)' }, osmanthus(ctx, 2.3)),
                g({ transform: 'translate(8.2 2.4)' }, osmanthus(ctx, 2.7)),
                sway(ctx, 3, 3, 0,
                    osmanthus(ctx, 2.9),
                    line('M.4 2.4C1.2 4 1 5.2 1.6 6.6', c.foliage1, 0.7),
                    g({ transform: 'translate(1.8 7.6)' }, osmanthus(ctx, 1.9)),
                ),
            ],
            floaters: [
                twinkle(ctx, 78, 0, false, spark(ctx, 3, c.accentMid)),
                twinkle(ctx, 22.6, -15, true, spark(ctx, 2.4, c.accentMid)),
            ],
        });
    },
    geometry: (ringed) => {
        const R = frameRadius(ringed) + 0.6;
        const marks: FrameMark[] = [];
        for (let deg = 97, i = 0; deg <= 202; deg += 10.4, i += 1) {
            const taper = 1 - (0.3 * i) / 10;
            marks.push(arcLeaf('leaf', R, deg, i % 2 ? 40 : 28, 5.6 * taper, 1.6 * taper, i % 2));
            marks.push(arcLeaf('leaf', R, deg + 4, -34, 3.7 * taper, 1.15 * taper, (i + 1) % 2));
        }
        [[104, 0.5, 1.25], [110, 2.3, 1], [134, 0.7, 1.25], [140, 2.4, 0.95], [163, 0.6, 1.15], [169, 2.1, 0.9], [191, 0.6, 1]]
            .forEach(([deg, off, scale]) => marks.push(onArc('floret', R + off, deg, scale, r2(1.4 * scale))));
        marks.push({ ...onArc('charm', R + 0.9, 224, 1, 4.7), rotate: 0 });
        return frameGeometry(frameRadius(ringed), marks, { stem: sampleArc(94, 208, 8, () => R) });
    },
    frame: (ctx, ringed, geometry) => {
        const { c, fill, g, path, line, circle } = ctx;
        const { marks } = geometry;
        return renderFrame(ctx, 'midautumn', ringed, geometry, ['primaryR', 'glow'], [
            line(smoothPath(geometry.curves.stem), c.foliage2, 0.7),
            path(leavesPath(marks, 'leaf', 1), { fill: c.foliage2 }),
            path(leavesPath(marks, 'leaf', 0), { fill: c.foliage1 }),
            line(ribsPath(marks, 'leaf'), c.foliageRib, 0.22, 0.6),
            ...place(ctx, marks, 'floret', () => osmanthus(ctx, 1.4)),
            ...place(ctx, marks, 'charm', () => g(null,
                circle(0, 0, 6.4, { fill: fill('glow') }),
                circle(0, 0, 4.5, { fill: fill('primaryR'), stroke: c.primaryDeep, strokeWidth: 0.45 }),
                circle(-2.4, -1.5, 0.6, { fill: c.primaryDeep, opacity: 0.3 }),
                circle(2.8, 1.2, 0.5, { fill: c.primaryDeep, opacity: 0.3 }),
                g({ transform: 'translate(0 3.2) scale(.25)' }, rabbit(ctx, false)),
            )),
        ]);
    },
    glyph: {
        // Moon with a rabbit-eared notch.
        shape: 'M0-.94A.94 .94 0 1 0 0 .94A.94 .94 0 1 0 0-.94Z',
        detail: 'M-.44.66C-.66.3-.42-.02-.1-.08C-.3-.34-.4-.62-.24-.72C-.06-.7 .06-.44 .12-.2C.14-.46 .24-.72 .4-.7C.54-.58 .46-.3 .34-.12C.56 0 .54.24 .36.32C.46.44 .44.58 .36.66Z',
    },
};

/* ------------------------------------------------------------------------------------------ */
/* 国庆节 — pleated satin rosette, faceted gold star and harvest wheat                             */
/* ------------------------------------------------------------------------------------------ */

const ROSETTE_TAIL = 'M-3.6 0H3.6L5 12.6 1.2 10 -2.4 13.4Z';

const nationalArt: HolidayArt = {
    topper: (ctx, rx) => {
        const { c, fill, g, path, line, circle } = ctx;
        return renderTopper(ctx, 'national', rx, {
            paints: ['primary', 'primaryR', 'primaryV', 'accent', 'trim', 'trimV'],
            seat: { x: 46.4, y: 1.8, rotate: 15 },
            shadow: 17,
            body: [
                g({ transform: 'translate(5 1.6) rotate(58)' }, wheatEar(ctx, 23, 5)),
                g({ transform: 'translate(-5 1.6) rotate(-58)' }, wheatEar(ctx, 23, 5)),
                sway(ctx, 4.4, -1, -30,
                    path(ROSETTE_TAIL, { fill: fill('primaryV'), stroke: c.primaryDeep, strokeWidth: 0.5, strokeLinejoin: 'round' }),
                    line('M2.4 2L3.6 10.6', c.trimMid, 0.8, 0.95),
                ),
                g({ transform: 'translate(-4.4 -1) rotate(24) scale(-1 1)' },
                    path(ROSETTE_TAIL, { fill: fill('primaryV'), stroke: c.primaryDeep, strokeWidth: 0.5, strokeLinejoin: 'round' }),
                    line('M2.4 2L3.6 10.6', c.trimMid, 0.8, 0.95),
                ),
                g({ transform: 'translate(0 -11.6)' },
                    // Pleated satin: scalloped edge, folds, gold piping.
                    path(roundPetals(16, 11.6, 2.75, 0), { fill: c.primaryDeep }),
                    path(roundPetals(16, 11.1, 2.45, 0), { fill: c.primaryMid }),
                    circle(0, 0, 11.6, { fill: fill('primaryR') }),
                    line(spokes(16, 8.4, 13, 11.25), c.primaryDeep, 0.7, 0.75),
                    line(spokes(16, 9, 12.6, 0), c.primaryLight, 0.6, 0.6),
                    circle(0, 0, 8.9, { fill: fill('primary'), stroke: c.trimMid, strokeWidth: 1 }),
                    circle(0, 0, 9.9, { fill: 'none', stroke: c.trimBright, strokeWidth: 0.35, strokeOpacity: 0.8 }),
                    g({ transform: 'translate(0 .5)' }, goldStar(ctx, 7.7, 'accent', c.accentDeep)),
                    line('M-10.6-5.6C-9.4-8-7.4-10-5-11', c.highlight, 1.1, 0.5),
                ),
            ],
            floaters: [
                twinkle(ctx, 73, -18, false, spark(ctx, 3.2, c.accentMid)),
                twinkle(ctx, 27.4, -20, true, spark(ctx, 2.5, c.accentMid)),
            ],
        });
    },
    geometry: (ringed) => {
        const R = frameRadius(ringed) + 0.7;
        const marks: FrameMark[] = [];
        for (let deg = 101, i = 0; deg <= 208; deg += 8.6, i += 1) {
            const taper = 1 - (0.3 * i) / 12;
            marks.push(arcLeaf('grain', R + 0.7, deg, 38, 5.3 * taper, 1.35 * taper, i % 2));
        }
        marks.push(arcLeaf('grain', R + 0.4, 212, 8, 3.6, 0.95, 0));
        marks.push(onArc('knot', R + 0.3, 98, 1, 4.6));
        marks.push({ ...onArc('charm', R + 0.9, 226, 1, 4.6), rotate: -10 });
        return frameGeometry(frameRadius(ringed), marks, {
            stem: sampleArc(96, 212, 8, () => R + 0.5),
            silk: sampleArc(98, 206, 4, (a) => R - 0.1 + Math.sin((a - 98) / 6.2) * 1.05),
        });
    },
    frame: (ctx, ringed, geometry) => {
        const { c, fill, g, path, line, circle } = ctx;
        const { marks } = geometry;
        const silk = smoothPath(geometry.curves.silk);
        const loop = 'M0 0C-1.4-2.6-4.6-3.2-4.8-1C-4.9 1-2 1.4 0 0Z';
        return renderFrame(ctx, 'national', ringed, geometry, ['primaryR', 'primaryV', 'accent', 'trimR'], [
            line(smoothPath(geometry.curves.stem), c.foliageRib, 0.55),
            path(leavesPath(marks, 'grain', 0), { fill: c.foliage1, stroke: c.foliageRib, strokeWidth: 0.2 }),
            path(leavesPath(marks, 'grain', 1), { fill: c.trimMid, stroke: c.foliageRib, strokeWidth: 0.2 }),
            line(ribsPath(marks, 'grain'), c.trimBright, 0.3, 0.75),
            line(silk, c.primaryDeep, 1.7),
            line(silk, c.foliage2, 1.25),
            line(silk, c.primaryLight, 0.3, 0.8),
            ...place(ctx, marks, 'knot', () => g(null,
                path('M-.6 .2L-3.4 3.2-1.9 3.1-1.5 4.4 .6 .8ZM.6 .2L3.2 2.8 1.8 2.9 1.5 4.2-.4 .8Z', { fill: c.primaryMid }),
                path(loop, { fill: fill('primaryR'), stroke: c.primaryDeep, strokeWidth: 0.25 }),
                g({ transform: 'scale(-1 1)' }, path(loop, { fill: fill('primaryR'), stroke: c.primaryDeep, strokeWidth: 0.25 })),
                circle(0, 0, 0.95, { fill: fill('trimR') }),
            )),
            ...place(ctx, marks, 'charm', () => goldStar(ctx, 4.5, 'accent', c.accentDeep)),
        ]);
    },
    glyph: { shape: star5(1, 0.42).outline },
};

/* ------------------------------------------------------------------------------------------ */
/* 万圣节 — plum velvet witch hat, amber buckle, jack-o'-lantern pip                              */
/* ------------------------------------------------------------------------------------------ */

const HAT_CONE = 'M-11.8-2.4C-9.4-8.8-7-15-3.4-20.6C-.8-25-.2-29.8 6-31.4C10.6-32.4 15.6-30 18-25.8C14.6-26.8 11.6-26 9.6-23.4C8.8-16 10-8.4 12.2-2.4Z';
const HAT_CONE_SHADE = 'M4-24.6C6.8-27.8 12.6-28.4 18-25.8C14.6-26.8 11.6-26 9.6-23.4C8.8-16 10-8.4 12.2-2.4H4.4C6-9.6 6-17.6 4-24.6Z';
const HAT_BRIM = 'M-20.6 1.6C-21.6-2-14.6-5.4 0-5.4C14.6-5.4 21.6-2 20.6 1.6C19.4 5.4 10.6 6.6 0 6.6C-10.6 6.6-19.4 5.4-20.6 1.6Z';

function pumpkin(ctx: Ctx, detail: boolean): Node {
    const { c, fill, path, line, ellipse } = ctx;
    return ctx.g(null,
        path('M-.5-3.4C-.7-4.8-.2-5.6 1.2-6L1.7-5C.9-4.8 .7-4.2 .8-3.4Z', { fill: c.foliage2, stroke: c.foliage1, strokeWidth: 0.25 }),
        ellipse(-2.7, 0.2, 2.6, 3.5, { fill: c.primaryDeep }),
        ellipse(2.7, 0.2, 2.6, 3.5, { fill: c.primaryDeep }),
        ellipse(-1.7, 0.2, 2.5, 3.75, { fill: c.primaryMid }),
        ellipse(1.7, 0.2, 2.5, 3.75, { fill: c.primaryMid }),
        ellipse(0, 0.2, 2.2, 3.9, { fill: fill('primaryR') }),
        path('M-3.1-.4L-1.9-1.9-.8-.4ZM3.1-.4L1.9-1.9 .8-.4ZM-3.2 1C-1.4 1.7 1.4 1.7 3.2 1C2.6 2.9 1.4 3.4 .8 3.4L.5 2.6H-.5L-.8 3.4C-1.4 3.4-2.6 2.9-3.2 1Z', {
            fill: c.trimBright, stroke: c.accentDeep, strokeWidth: 0.35, strokeLinejoin: 'round',
        }),
        detail ? line('M-3.6-1.6C-3.3-2.3-2.8-2.7-2.3-2.9', c.highlight, 0.5, 0.6) : null,
    );
}

const halloweenArt: HolidayArt = {
    topper: (ctx, rx) => {
        const { c, fill, g, path, line, rect, circle } = ctx;
        return renderTopper(ctx, 'halloween', rx, {
            paints: ['primary', 'primaryR', 'accent', 'accentR', 'accentV', 'trim', 'glow'],
            seat: { x: 45.8, y: 1.8, rotate: 17, scale: 0.95 },
            shadow: 19,
            body: [
                path(HAT_BRIM, { fill: fill('accentV'), stroke: c.accentDeep, strokeWidth: 0.6 }),
                path('M-13.4-.6C-9 1.8 9 1.8 13.6-.6L12.2-3H-11.8Z', { fill: c.accentDeep, opacity: 0.75 }),
                path(HAT_CONE, { fill: fill('accent'), stroke: c.accentDeep, strokeWidth: 0.6, strokeLinejoin: 'round' }),
                path(HAT_CONE_SHADE, { fill: c.accentDeep, opacity: 0.5 }),
                line('M-5.6-13C-4-17-1.8-20-.4-23.6C.4-26 1.6-28 4-29.2', c.highlight, 1.3, 0.3),
                line('M3-20.6C5-19.6 7-19.8 9-21M3.6-17.4C5.4-16.8 7.2-17 8.8-17.8', c.accentLight, 0.6, 0.6),
                // Amber band and buckle.
                path('M-13-1.6C-8 1.2 8.6 1.2 13-1.6L10.8-7.6C6.6-5.4-6.6-5.4-10.4-7.4Z', { fill: fill('primary') }),
                line('M-10.6-7.2C-6.6-5.2 6.6-5.2 10.8-7.4M-12.8-1.8C-8 .9 8.6 .9 12.8-1.8', c.primaryDeep, 0.5, 0.8),
                rect(-3.6, -7.4, 7.2, 7.4, 1.3, { fill: fill('trim'), stroke: c.trimDeep, strokeWidth: 0.5 }),
                rect(-1.9, -5.6, 3.8, 3.8, 0.7, { fill: c.accentDeep }),
                line('M-19 .6C-17.6-1.8-13.8-3.2-9.6-4', c.accentLight, 0.9, 0.7),
                // Star charm swinging from the bent tip.
                sway(ctx, 17.6, -25.6, -17, line('M0 0V3.4', c.trimMid, 0.7), g({ transform: 'translate(0 6.6)' }, goldStar(ctx, 3.6, 'trim', c.trimDeep))),
                g({ transform: 'translate(15.6 1.6) rotate(-9) scale(1.22)' },
                    circle(0, 0, 7, { fill: fill('glow'), opacity: 0.8 }),
                    pumpkin(ctx, true)),
            ],
            floaters: [twinkle(ctx, 27, -17, true, spark(ctx, 2.9, c.primaryMid))],
        });
    },
    geometry: (ringed) => {
        const R = frameRadius(ringed) + 0.7;
        const marks: FrameMark[] = [{ ...onArc('pumpkin', R + 0.6, 119, 0.98, 5.9), rotate: 8 }];
        for (let deg = 138, i = 0; deg <= 206; deg += 11.4, i += 1) {
            const taper = 1 - (0.25 * i) / 6;
            marks.push(onArc('ivy', R + 0.2, deg, r2((i % 2 ? 0.82 : 1) * taper), 4.2, { tone: i % 2 }));
        }
        marks.push(onArc('tendril', R, 100, 1, 3.4), onArc('tendril', R, 149.4, 0.9, 3.4), onArc('tendril', R, 184, 0.8, 3));
        marks.push({ ...onArc('spark', R + 3.2, 161, 1, 1.3), rotate: 0 }, { ...onArc('spark', R + 2.9, 138, 0.8, 1.1), rotate: 0 }, { ...onArc('spark', R + 2.6, 197, 0.9, 1.2), rotate: 0 });
        marks.push({ ...onArc('charm', R + 0.7, 225, 1, 4.8), rotate: 0 });
        return frameGeometry(frameRadius(ringed), marks, { vine: sampleArc(94, 212, 5, (a) => R + Math.sin(a / 5) * 0.65) });
    },
    frame: (ctx, ringed, geometry) => {
        const { c, fill, g, path, line } = ctx;
        const { marks } = geometry;
        const vine = smoothPath(geometry.curves.vine);
        return renderFrame(ctx, 'halloween', ringed, geometry, ['primaryR', 'trim'], [
            line(vine, c.foliage2, 1),
            line(vine, c.foliage1, 0.45),
            ...place(ctx, marks, 'tendril', () => line('M0 0C.2-1.6 1.6-2.6 2.6-1.8C3.3-1.1 2.6-.1 1.9-.6', c.foliage1, 0.5)),
            ...place(ctx, marks, 'ivy', (m) => g(null,
                path('M0 .4C-1.1-.2-2.6-.1-3.3-1.2C-2.4-1.5-2.2-2.1-2.5-3C-1.6-2.9-1.1-3.2-.9-4.2C-.4-3.7 .4-3.7 .9-4.2C1.1-3.2 1.6-2.9 2.5-3C2.2-2.1 2.4-1.5 3.3-1.2C2.6-.1 1.1-.2 0 .4Z', {
                    fill: m.tone ? c.foliage2 : c.foliage1, stroke: c.accentDeep, strokeWidth: 0.2, strokeLinejoin: 'round',
                }),
                line('M0 .2V-2.9M0-.8L-1.7-1.5M0-.8L1.7-1.5', c.foliageRib, 0.3, 0.75),
            )),
            ...place(ctx, marks, 'spark', () => path(STAR4, { transform: 'scale(1.35)', fill: c.foliageRib })),
            ...place(ctx, marks, 'pumpkin', () => pumpkin(ctx, true)),
            ...place(ctx, marks, 'charm', () => g(null,
                g({ transform: 'rotate(-52)' },
                    path(crescentPath(4.4, 3.9, 2.7), { fill: fill('trim'), stroke: c.trimDeep, strokeWidth: 0.45, strokeLinejoin: 'round' }),
                ),
                g({ transform: 'translate(1.9-1)' }, goldStar(ctx, 1.9, 'trim', c.trimDeep)),
            )),
        ]);
    },
    glyph: {
        // Jack-o'-lantern.
        shape: 'M-.08-.62C-.14-.84-.02-.98 .22-1L.26-.8C.14-.78 .12-.7 .14-.62C.36-.72 1-.62 1 .14C1 .78 .5.98 .2.86C.06.92-.06.92-.2.86C-.5.98-1 .78-1 .14C-1-.62-.36-.72-.08-.62Z',
        detail: 'M-.6.06L-.36-.28-.12.06ZM.6.06L.36-.28 .12.06ZM-.6.28C-.2.42 .2.42 .6.28C.46.66-.46.66-.6.28Z',
    },
};

export const SECOND_HALF_ART = {
    dragonboat: dragonboatArt,
    qixi: qixiArt,
    midautumn: midautumnArt,
    national: nationalArt,
    halloween: halloweenArt,
} as const;
