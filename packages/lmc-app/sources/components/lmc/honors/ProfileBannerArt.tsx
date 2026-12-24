import * as React from 'react';
import { Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { isCustomShopBannerId, isMemberCustomBannerId, type PublicBannerId, type ShopBannerId } from '@/sync/apiHonors';
import { resolveSvgFactory, type SvgFactory } from '../christmasSkinArt';
import { CustomImageBanner, type CosmeticPreviewOverride, type ResponsiveBannerBox } from './CustomCosmeticImage';
import { BANNER_PALETTES, type BannerPalette } from './honorFramePalettes';

const W = 360;
const H = 96;

type Art = React.ReactElement | null;

const block = (cells: ReadonlyArray<readonly [x: number, y: number, w: number, h: number]>) =>
    cells.map(([x, y, w, h]) => `M${x} ${y}h${w}v${h}h${-w}Z`).join('');

/** Small four-point stars shared by the night skies. */
function stars(h: SvgFactory, points: ReadonlyArray<readonly [number, number, number]>, fill: string): Art {
    return h('path', {
        key: 'stars',
        d: points.map(([x, y, r]) => `M${x} ${y - r}L${x + r * 0.28} ${y - r * 0.28}L${x + r} ${y}L${x + r * 0.28} ${y + r * 0.28}L${x} ${y + r}L${x - r * 0.28} ${y + r * 0.28}L${x - r} ${y}L${x - r * 0.28} ${y - r * 0.28}Z`).join(''),
        fill,
        opacity: 0.85,
    });
}

/** A sun cut by horizontal gaps that widen towards the horizon. */
function stripedSun(h: SvgFactory, cx: number, cy: number, r: number, fill: string, glow: string): Art[] {
    const bands: string[] = [];
    for (let y = -r, i = 0; y < r; i += 1) {
        const lit = y < -r * 0.1 ? r * 0.9 : Math.max(2.4, 7 - i * 0.8);
        const end = Math.min(r, y + lit);
        const half = (v: number) => Math.sqrt(Math.max(0, r * r - v * v));
        const steps = Array.from({ length: 25 }, (_, k) => y + ((end - y) * k) / 24);
        bands.push(`M${steps.map((v) => `${(cx + half(v)).toFixed(1)} ${(cy + v).toFixed(1)}`).join('L')}L${[...steps].reverse().map((v) => `${(cx - half(v)).toFixed(1)} ${(cy + v).toFixed(1)}`).join('L')}Z`);
        y = end + 1 + i * 0.35;
    }
    return [
        h('circle', { key: 'halo', cx, cy, r: r * 1.35, fill: glow, opacity: 0.22 }),
        h('path', { key: 'sun', d: bands.join(''), fill, opacity: 0.95 }),
    ];
}

const pine = (x: number, base: number, height: number) =>
    `M${x} ${base - height}L${x + height * 0.2} ${base - height * 0.62}H${x + height * 0.1}L${x + height * 0.28} ${base - height * 0.3}H${x + height * 0.14}L${x + height * 0.36} ${base}H${x - height * 0.36}L${x - height * 0.14} ${base - height * 0.3}H${x - height * 0.28}L${x - height * 0.1} ${base - height * 0.62}H${x - height * 0.2}Z`;

const cloud = (x: number, y: number, s: number) =>
    `M${x} ${y}c${-7 * s} 0 ${-10 * s} ${-9 * s} ${-2 * s} ${-12 * s}c${1 * s} ${-9 * s} ${14 * s} ${-12 * s} ${19 * s} ${-4 * s}c${7 * s} ${-6 * s} ${18 * s} ${-1 * s} ${16 * s} ${7 * s}c${8 * s} ${1 * s} ${8 * s} ${9 * s} ${1 * s} ${9 * s}Z`;

const bird = (x: number, y: number, s: number) => `M${x - 5 * s} ${y - 2 * s}q${3 * s} ${-2 * s} ${5 * s} ${2 * s}q${2 * s} ${-4 * s} ${5 * s} ${-2 * s}`;

const SKYLINE: ReadonlyArray<readonly [number, number, number, number]> = [
    [0, 62, 18, 34], [18, 70, 12, 26], [30, 54, 16, 42], [36, 48, 4, 6], [46, 66, 14, 30], [60, 58, 20, 38], [80, 72, 14, 24], [94, 50, 14, 46], [98, 44, 6, 6], [108, 68, 18, 28],
    [126, 60, 14, 36], [140, 74, 16, 22], [156, 64, 16, 32], [172, 78, 20, 18], [262, 76, 16, 20], [278, 62, 14, 34], [292, 70, 14, 26], [306, 52, 18, 44], [312, 46, 6, 6], [324, 66, 12, 30], [336, 58, 24, 38],
];
const WINDOWS: ReadonlyArray<readonly [number, number, number, number]> = SKYLINE.flatMap(([x, y, w, hgt], b) => (w < 12 || hgt < 20 ? [] : Array.from({ length: 6 }, (_, i): readonly [number, number, number, number] | null => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    return (b * 3 + i * 5) % 7 < 4 ? [x + 3 + col * 6, y + 5 + row * 7, 2, 3] : null;
}).filter((cell): cell is readonly [number, number, number, number] => cell !== null)));

const SCENES: Record<ShopBannerId, (h: SvgFactory, c: BannerPalette) => Art[]> = {
    'banner:shop_pixel_sunset': (h, c) => [
        h('path', { key: 'pixels', d: block([[24, 14, 3, 3], [70, 26, 2, 2], [112, 10, 3, 3], [150, 30, 2, 2], [186, 14, 2, 2], [288, 12, 3, 3], [318, 28, 2, 2], [344, 16, 3, 3]]), fill: c.light }),
        h('path', { key: 'clouds', d: block([[36, 32, 36, 4], [44, 28, 18, 4], [128, 20, 30, 4], [136, 16, 14, 4], [284, 34, 40, 4], [294, 30, 20, 4]]), fill: c.light, opacity: 0.4 }),
        ...stripedSun(h, 226, 56, 32, c.shapeB, c.shapeA),
        h('path', { key: 'far', d: block(SKYLINE.map(([x, y, w, t]) => [x + 9, y - 7, w, t + 7] as const)), fill: c.shapeA, opacity: 0.4 }),
        h('path', { key: 'city', d: block(SKYLINE), fill: c.ink }),
        h('path', { key: 'windows', d: block(WINDOWS), fill: c.shapeB }),
        h('path', { key: 'sea', d: 'M0 86H360V96H0Z', fill: c.ink }),
        h('path', { key: 'glints', d: block([[196, 87, 60, 2], [206, 91, 40, 2], [30, 89, 14, 1], [110, 92, 18, 1], [300, 90, 22, 1]]), fill: c.shapeA }),
    ],
    'banner:shop_zen_garden': (h, c) => [
        h('circle', { key: 'sun', cx: 286, cy: 26, r: 15, fill: c.light, opacity: 0.55 }),
        h('path', { key: 'hill-far', d: 'M0 70C50 46 110 50 160 66S280 44 360 62V96H0Z', fill: c.shapeB, opacity: 0.4 }),
        h('path', { key: 'cloud-far', d: cloud(52, 40, 1) + cloud(150, 28, 0.8) + cloud(306, 46, 1.1), fill: c.shapeA, opacity: 0.75 }),
        h('path', { key: 'hill', d: 'M0 84C60 62 130 74 190 78S310 64 360 78V96H0Z', fill: c.shapeB, opacity: 0.85 }),
        // A cat asleep on the big cloud: body, head with ears, tail.
        h('path', { key: 'bed', d: cloud(188, 88, 2.05), fill: c.shapeA }),
        h('path', { key: 'cat', d: 'M196 68C194 54 206 46 222 47C240 48 250 56 249 68Z', fill: c.ink }),
        h('path', { key: 'cat-head', d: 'M186 66C184 58 186 52 188 47L194 51C197 50 201 50 204 51L210 47C212 52 214 58 211 65C208 71 190 72 186 66Z', fill: c.ink }),
        h('path', { key: 'cat-tail', d: 'M247 66C257 66 260 58 254 54', fill: 'none', stroke: c.ink, strokeWidth: 4.5, strokeLinecap: 'round' }),
        h('path', { key: 'cat-face', d: 'M191 60q2 2 4 0M202 60q2 2 4 0M198 63.6h1.4', fill: 'none', stroke: c.shapeA, strokeWidth: 1, strokeLinecap: 'round' }),
        h('path', { key: 'cat-ears', d: 'M189 49.6L192.4 52L189 54.4ZM209 49.6L205.6 52L209 54.4Z', fill: c.light }),
        h('circle', { key: 'blush-a', cx: 190, cy: 63.4, r: 1.6, fill: c.light, opacity: 0.8 }),
        h('circle', { key: 'blush-b', cx: 207, cy: 63.4, r: 1.6, fill: c.light, opacity: 0.8 }),
        h('path', { key: 'zzz', d: 'M216 38h5l-5 6h5M226 27h7l-7 8h7', fill: 'none', stroke: c.line, strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' }),
        // Matcha bowl and steam.
        h('path', { key: 'bowl', d: 'M304 72H340C340 84 332 89 322 89S304 84 304 72Z', fill: c.shapeA, stroke: c.line, strokeWidth: 1.2 }),
        h('path', { key: 'tea', d: 'M307 72H337C334 76 310 76 307 72Z', fill: c.line }),
        h('path', { key: 'steam', d: 'M314 65q-4 -4 0 -8t0 -8M324 65q-4 -4 0 -8t0 -8M333 65q-3 -3 0 -6', fill: 'none', stroke: c.line, strokeWidth: 1.4, strokeLinecap: 'round', opacity: 0.6 }),
        h('path', { key: 'sprigs', d: 'M96 88q-2 -10 4 -16M100 88q4 -8 10 -10M270 92q-2 -8 3 -13', fill: 'none', stroke: c.line, strokeWidth: 1.4, strokeLinecap: 'round' }),
    ],
    'banner:shop_aurora': (h, c) => [
        stars(h, [[28, 16, 2.4], [84, 10, 1.6], [132, 22, 2], [214, 10, 2.4], [262, 26, 1.6], [326, 12, 2.6], [346, 34, 1.6]], c.light),
        h('path', { key: 'a', d: 'M0 58C60 16 120 74 190 36S300 10 360 30V70C300 50 260 60 190 74S60 60 0 84Z', fill: c.shapeA, opacity: 0.38 }),
        h('path', { key: 'b', d: 'M0 76C80 44 150 88 230 52S320 38 360 54V84C300 74 230 92 150 92S60 84 0 92Z', fill: c.shapeB, opacity: 0.36 }),
        h('path', { key: 'rays', d: [16, 46, 78, 108, 142, 176, 206, 238, 270, 302, 334].map((x, i) => `M${x} ${[46, 34, 34, 46, 50, 36, 26, 22, 18, 20, 22][i]}V${[74, 66, 70, 78, 82, 74, 68, 62, 58, 58, 60][i]}`).join(''), fill: 'none', stroke: c.line, strokeWidth: 5, strokeLinecap: 'round', opacity: 0.14 }),
        h('path', { key: 'c', d: 'M0 50C60 10 120 64 190 28S300 4 360 22', fill: 'none', stroke: c.line, strokeWidth: 1.6, opacity: 0.6 }),
        h('path', { key: 'ground', d: 'M0 88C70 78 150 90 220 86S320 80 360 86V96H0Z', fill: c.ink, opacity: 0.9 }),
        h('path', { key: 'pines', d: [[20, 90, 22], [36, 90, 15], [66, 89, 18], [236, 90, 16], [252, 90, 24], [276, 90, 18], [322, 88, 26], [342, 89, 17]].map(([x, y, t]) => pine(x, y, t)).join(''), fill: c.ink }),
    ],
    'banner:shop_cyber_grid': (h, c) => [
        stars(h, [[34, 14, 2], [92, 24, 1.6], [140, 12, 2.4], [214, 18, 1.6], [330, 16, 2.4]], c.light),
        ...stripedSun(h, 270, 40, 25, c.shapeB, c.shapeB),
        h('path', { key: 'ridge', d: 'M0 56L34 32L58 48L92 26L132 56ZM196 56L222 42L240 56ZM300 56L326 34L360 52V56Z', fill: c.ink, stroke: c.line, strokeWidth: 0.9, strokeLinejoin: 'round', opacity: 0.9 }),
        h('path', { key: 'facets', d: 'M34 32L30 56M34 32L48 56M92 26L84 56M92 26L108 56M326 34L320 56M326 34L340 56', fill: 'none', stroke: c.line, strokeWidth: 0.7, opacity: 0.55 }),
        ...[62, 69, 78, 90].map((y) => h('path', { key: `h${y}`, d: `M0 ${y}H360`, stroke: c.shapeA, strokeWidth: 1, opacity: 0.6, fill: 'none' })),
        h('path', { key: 'v', d: [-7, -6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6, 7].map((i) => `M${180 + i * 24} 56L${180 + i * 74} 96`).join(''), stroke: c.shapeA, strokeWidth: 1, opacity: 0.5, fill: 'none' }),
        h('path', { key: 'edge', d: 'M0 56H360', stroke: c.line, strokeWidth: 1.6, opacity: 0.85, fill: 'none' }),
        h('path', { key: 'trail', d: 'M150 96L176 62M212 96L186 62', stroke: c.shapeB, strokeWidth: 2, strokeLinecap: 'round', opacity: 0.8, fill: 'none' }),
    ],
    'banner:shop_ink_mountain': (h, c) => [
        h('circle', { key: 'sun', cx: 292, cy: 26, r: 12, fill: c.light, opacity: 0.8 }),
        h('path', { key: 'far', d: 'M0 74L30 52L54 38L70 50L86 58L112 34L138 22L160 42L196 68L240 46L270 60L300 76L330 58L360 52V96H0Z', fill: c.shapeA, opacity: 0.4 }),
        h('path', { key: 'strokes', d: 'M54 38L48 56M54 38L62 58M138 22L128 48M138 22L146 46M138 22L158 54M240 46L234 60M240 46L250 60', fill: 'none', stroke: c.line, strokeWidth: 1, strokeLinecap: 'round', opacity: 0.35 }),
        h('path', { key: 'mist', d: 'M-10 72C60 62 120 76 190 70S310 74 370 66V80C300 84 240 76 170 82S60 78 -10 84Z', fill: c.from, opacity: 0.6 }),
        h('path', { key: 'near', d: 'M0 90L36 72L70 64L92 74L116 82L150 68L176 58L210 74L252 88H0Z', fill: c.shapeB, opacity: 0.55 }),
        h('path', { key: 'pines', d: pine(58, 72, 18) + pine(72, 72, 13) + pine(172, 66, 15), fill: c.ink, opacity: 0.8 }),
        h('path', { key: 'birds', d: bird(214, 22, 1) + bird(230, 30, 0.7) + bird(250, 18, 0.8), fill: 'none', stroke: c.line, strokeWidth: 1.3, strokeLinecap: 'round' }),
        h('path', { key: 'boat', d: 'M292 84H322C319 89 296 89 292 84ZM303 84C303 78 313 78 313 84Z', fill: c.ink, opacity: 0.9 }),
        h('path', { key: 'water', d: 'M262 91H352M282 94H334M20 92H104', stroke: c.line, strokeWidth: 1, strokeLinecap: 'round', opacity: 0.4, fill: 'none' }),
    ],
    'banner:shop_golden_dusk': (h, c) => [
        h('circle', { key: 'halo-b', cx: 250, cy: 66, r: 58, fill: c.shapeA, opacity: 0.16 }),
        h('circle', { key: 'halo-a', cx: 250, cy: 66, r: 44, fill: c.shapeA, opacity: 0.22 }),
        h('circle', { key: 'sun', cx: 250, cy: 66, r: 30, fill: c.shapeA, opacity: 0.85 }),
        h('path', { key: 'clouds', d: 'M20 34H96C104 34 104 26 94 26C92 16 74 16 70 24C62 18 50 22 50 28H24C16 28 14 34 20 34ZM286 30H346C352 30 352 24 344 24C342 16 328 16 324 22C316 18 308 22 308 26H288C280 26 280 30 286 30ZM150 22H188C194 22 194 16 186 16C182 10 172 12 170 17H152C146 17 146 22 150 22Z', fill: c.light, opacity: 0.42 }),
        h('path', { key: 'hills', d: 'M0 72C30 58 60 56 92 66S160 74 190 72V80H0ZM300 74C320 62 344 62 360 66V80H300Z', fill: c.shapeB, opacity: 0.55 }),
        h('path', { key: 'sea', d: 'M0 74H360V96H0Z', fill: c.shapeB, opacity: 0.45 }),
        h('path', { key: 'glints', d: 'M214 79H286M224 84H276M234 89H266M20 82H60M96 88H140M312 86H346', stroke: c.light, strokeWidth: 1.6, strokeLinecap: 'round', opacity: 0.7, fill: 'none' }),
        h('path', { key: 'boat', d: 'M142 78H176C172 86 148 86 142 78ZM160 76V48C170 56 174 66 174 76ZM157 76V54C150 62 146 70 145 76Z', fill: c.ink }),
        h('path', { key: 'birds', d: bird(204, 32, 1.1) + bird(222, 24, 0.8) + bird(296, 44, 0.8), fill: 'none', stroke: c.ink, strokeWidth: 1.5, strokeLinecap: 'round' }),
    ],
};

/** Header backdrop for a shop or uploaded banner. Fills its parent's width at `height` (or responsive 15:4 box). */
export const ProfileBannerArt = React.memo(function ProfileBannerArt({ bannerId, height = H, responsive, testID = 'profile-banner', previewOverride, assetUrl }: {
    bannerId: PublicBannerId;
    height?: number;
    /** Preserves the 15:4 banner proportion across narrow phones and wide desktop modals when provided. */
    responsive?: ResponsiveBannerBox;
    testID?: string;
    /** Unsaved artwork from the admin studio. */
    previewOverride?: CosmeticPreviewOverride;
    /** Explicit authenticated picture URL (member custom banner or pending/published workshop banner). */
    assetUrl?: string | null;
}) {
    if (previewOverride || isCustomShopBannerId(bannerId) || isMemberCustomBannerId(bannerId)) {
        return (
            <CustomImageBanner
                bannerId={bannerId}
                height={height}
                responsive={responsive}
                testID={testID}
                previewOverride={previewOverride}
                assetUrl={isMemberCustomBannerId(bannerId) || isCustomShopBannerId(bannerId) ? assetUrl : null}
            />
        );
    }
    // A newer server may name a banner this build has no art for.
    return bannerId in BANNER_PALETTES ? <VectorBanner bannerId={bannerId as ShopBannerId} height={height} responsive={responsive} testID={testID} /> : null;
});

function VectorBanner({ bannerId, height, responsive, testID }: { bannerId: ShopBannerId; height: number; responsive?: ResponsiveBannerBox; testID: string }) {
    const { theme } = useUnistyles();
    const rawId = React.useId();
    const palette = BANNER_PALETTES[bannerId][theme.dark ? 'dark' : 'light'];
    const h = resolveSvgFactory();
    const gradient = `banner-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const sizeStyle = responsive
        ? {
            width: '100%' as const,
            aspectRatio: responsive.aspectRatio ?? 15 / 4,
            ...(responsive.minHeight !== undefined ? { minHeight: responsive.minHeight } : null),
            ...(responsive.maxHeight !== undefined ? { maxHeight: responsive.maxHeight } : null),
        }
        : { height, width: '100%' as const };
    return (
        <View testID={testID} style={{ ...sizeStyle, overflow: 'hidden', backgroundColor: palette.from }}>
            {h ? h(
                'svg',
                {
                    viewBox: `0 0 ${W} ${H}`,
                    width: '100%',
                    height: '100%',
                    preserveAspectRatio: 'xMidYMid slice',
                    ...(Platform.OS === 'web' ? { 'aria-hidden': true, focusable: 'false', style: { display: 'block' } } : {}),
                },
                h('defs', { key: 'defs' },
                    h('linearGradient', { id: gradient, x1: '0', y1: '0', x2: '1', y2: '1' },
                        h('stop', { offset: '0%', stopColor: palette.from }),
                        h('stop', { offset: '100%', stopColor: palette.to }),
                    ),
                ),
                h('rect', { key: 'bg', width: W, height: H, fill: `url(#${gradient})` }),
                ...SCENES[bannerId](h, palette),
            ) : null}
        </View>
    );
}
