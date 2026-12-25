import { AXIS_MEDAL_ART, AXIS_PIP_INK, FLEX_CARD_PALETTE as P, FLEX_CARD_SPLIT, LAUREL_SPRAY, crestForLevel, flexCardAccent, leaderboardV3Palette, metalForPlace } from './leaderboardV3Tokens';

/**
 * The shareable leaderboard flex card as a self-contained 720×1120 SVG, and (web only) its
 * PNG copy to the clipboard with a download fallback. The dialog shows this very SVG, so what a
 * member sees is what they send. Every string is XML-escaped, and pictures come in only as
 * strictly checked raster data URIs.
 */

export const FLEX_CARD_WIDTH = 720;
export const FLEX_CARD_HEIGHT = 1120;

export interface FlexCardInput {
    name: string;
    rankLabel: string;
    totalPoints: string;
    pointsUnit: string;
    pointsCaption: string;
    tierLevel: number;
    tierLabel: string;
    rankCaption: string;
    /** The running streak, already localized ("🔥 12d"), or plain active days. */
    streakValue: string;
    streakCaption: string;
    /** Whether the streak is alive and takes the flame's color. */
    streakActive: boolean;
    /** Usage, knowledge and ecosystem shares of the points. */
    split: Array<{ key: keyof typeof FLEX_CARD_SPLIT; label: string; points: number; value: string }>;
    /** 0..1 crystal purity. */
    purity: number;
    purityLabel: string;
    /** Six axis scores 0..100 with their labels, in radar order. */
    axes: Array<{ label: string; score: number }>;
    /** Up to three medals: localized axis label + place. */
    medals: Array<{ label: string; place: 1 | 2 | 3; /** The axis badge as a raster data URI; without it the medal is drawn. */ image?: string | null }>;
    archetype: string;
    footer: string;
    department?: string | null;
    /** The equipped honor title; null leaves its line out. */
    title?: string | null;
    /** A styled title's own `#rrggbb` colors; anything else keeps the tier's. */
    titleInk?: { ink: string; accent: string } | null;
    /** The title's mini icon as a raster data URI, and the side of the words it sits on. */
    titleIcon?: string | null;
    titleIconPosition?: 'left' | 'right' | null;
    /** Letter shown when there is no photo. */
    monogram?: string;
    /** Square photo as a raster data URI; anything else is left out for the monogram. */
    avatarImage?: string | null;
    /** The worn frame on a transparent square `FLEX_FRAME_SPAN` avatars wide, centred on the avatar. */
    frameImage?: string | null;
    /** The member's banner as a raster data URI, washed out behind the avatar. */
    bannerImage?: string | null;
    /** Keeps the tier ring under a frame that only decorates it, as holiday frames do. */
    tierRing?: boolean;
}

/** How many avatar widths the frame picture spans: enough for the tallest pendant. */
export const FLEX_FRAME_SPAN = 2.6;
/** Longest picture the card embeds, in characters of its data URI (about 1.5 MB decoded). */
export const FLEX_IMAGE_MAX_CHARS = 2_000_000;

/** The data URI itself when it is a plain base64 raster of a sane size, otherwise null. */
export function safeFlexImage(value: string | null | undefined): string | null {
    if (typeof value !== 'string' || value.length > FLEX_IMAGE_MAX_CHARS) return null;
    return /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value) ? value : null;
}

/** Characters XML 1.0 cannot carry, lone surrogates included: one of them would void the whole image. */
function isXmlChar(char: string): boolean {
    const code = char.codePointAt(0)!;
    return code === 0x9 || code === 0xa || code === 0xd || (code >= 0x20 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) || code >= 0x10000;
}

export function escapeXml(value: string): string {
    return Array.from(String(value)).filter(isXmlChar).join('')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

/** Advance of one character in em, on the wide side of the system fonts the card falls back to. */
function charEm(char: string): number {
    const code = char.codePointAt(0)!;
    if (code >= 0x1f000) return 1.4;
    if (code >= 0x2e80) return 1.02;
    if (/[ilIjtfr.,:;'|!()\s·]/.test(char)) return 0.4;
    if (/[MWmwШЩЖЮФЫМшщжюфым@%]/.test(char)) return 0.95;
    if (/\p{Lu}/u.test(char)) return 0.74;
    return 0.62;
}

/** SVG text has no layout of its own, so its width is estimated, never underestimated on purpose. */
export function estimateTextWidth(value: string, fontSize: number): number {
    return Array.from(value).reduce((sum, char) => sum + charEm(char), 0) * fontSize;
}

/** Shrinks a line to `maxWidth`, down to `minSize`; what still does not fit ends in an ellipsis. */
export function fitText(value: string, fontSize: number, maxWidth: number, minSize: number): { text: string; size: number } {
    const text = value.trim();
    const width = estimateTextWidth(text, fontSize);
    if (width <= maxWidth) return { text, size: fontSize };
    const size = Math.max(minSize, Math.floor((fontSize * maxWidth) / width));
    if (estimateTextWidth(text, size) <= maxWidth) return { text, size };
    const chars = Array.from(text);
    while (chars.length > 0 && estimateTextWidth(`${chars.join('').trimEnd()}…`, size) > maxWidth) chars.pop();
    return { text: `${chars.join('').trimEnd()}…`, size };
}

type LineOptions = { x: number; y: number; size: number; min: number; max: number; fill: string; anchor?: 'start' | 'middle' | 'end'; bold?: boolean; attrs?: string };

/** One fitted, escaped line; `y` is the baseline. */
function line(value: string, { x, y, size, min, max, fill, anchor = 'middle', bold, attrs = '' }: LineOptions): string {
    const fitted = fitText(value, size, max, min);
    return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${fitted.size}"${bold ? ' font-weight="700"' : ''} fill="${fill}" text-anchor="${anchor}"${attrs}>${escapeXml(fitted.text)}</text>`;
}

function clampScore(value: number): number {
    return Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));
}

function radarPoint(index: number, count: number, ratio: number, cx: number, cy: number, r: number): string {
    const angle = (Math.PI * 2 * index) / count - Math.PI / 2;
    return `${(cx + Math.cos(angle) * r * ratio).toFixed(1)},${(cy + Math.sin(angle) * r * ratio).toFixed(1)}`;
}

const SHIELD = 'M8,6 L56,6 L56,34 Q56,52 32,62 Q8,52 8,34 Z';
const SHIELD_INNER = 'M14,12 L50,12 L50,33 Q50,47 32,55 Q14,47 14,33 Z';

/** The tier's crest on a 64×64 grid, the same five shapes as `TierCrest`. */
function crestMarkup(level: number, x: number, y: number, size: number): string {
    const crest = crestForLevel(leaderboardV3Palette({ dark: true }), level);
    const lv = Math.max(1, Math.min(5, Math.round(Number.isFinite(level) ? level : 1)));
    const fill = (d: string, color: string, extra = '') => `<path d="${d}" fill="${color}"${extra}/>`;
    const stroke = (d: string, color: string, width: number, extra = '') => `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"${extra}/>`;
    const sides = lv === 3
        ? fill('M10,22 Q0,20 2,10 Q8,18 14,16 Z M54,22 Q64,20 62,10 Q56,18 50,16 Z', crest.accent)
        : lv >= 4 ? stroke('M10,50 Q2,36 8,18 M54,50 Q62,36 56,18', crest.accent, 2.5) : '';
    const emblem = [
        stroke('M20,26 L32,36 L44,26 M20,36 L32,46 L44,36', crest.emblem, 3),
        `${stroke('M21,32 A11,11 0 1 1 43,32 A11,11 0 1 1 21,32', crest.emblem, 1.5)}${fill('M32,20 L35,32 L32,44 L29,32 Z M20,32 L32,29 L44,32 L32,35 Z', crest.emblem)}`,
        `${stroke('M22,26 L32,20 L42,26 L42,36 L32,44 L22,36 Z', crest.emblem, 2)}${fill('M28.5,32 A3.5,3.5 0 1 1 35.5,32 A3.5,3.5 0 1 1 28.5,32', crest.emblem)}`,
        fill('M32,18 L35.5,27 L45,27 L37.5,33 L40.5,43 L32,37 L23.5,43 L26.5,33 L19,27 L28.5,27 Z', crest.emblem),
        `${fill('M32,16 L44,28 L32,48 L20,28 Z', 'url(#prism)', ` stroke="${crest.rim}" stroke-width="1.5"`)}${stroke('M20,28 L44,28 M32,16 L28,28 L32,48 L36,28 Z', crest.emblem, 1, ' stroke-opacity="0.45"')}`,
    ][lv - 1];
    return `<g transform="translate(${x} ${y}) scale(${(size / 64).toFixed(3)})">${sides}`
        + `${fill(SHIELD, 'url(#crest)', ` stroke="${crest.rim}" stroke-width="2.5" stroke-linejoin="round"`)}${stroke(SHIELD_INNER, crest.emblem, 1, ' stroke-opacity="0.35"')}${emblem}</g>`;
}

/** One podium medal, centred on `x`, with its axis named underneath. */
function medalMarkup(medal: FlexCardInput['medals'][number], x: number, top: number, size: number, labelY: number, max: number): string {
    const metal = leaderboardV3Palette({ dark: true }).metals[metalForPlace(medal.place)];
    const art = AXIS_MEDAL_ART[medal.place] ?? AXIS_MEDAL_ART[3];
    const body = `url(#m${medal.place})`;
    const scale = size / 32;
    const image = safeFlexImage(medal.image);
    if (image) {
        const pip = { x: x + size / 2 - 32, y: top + size - 24 };
        return `<g data-medal="${medal.place}" transform="translate(${(x - size / 2).toFixed(1)} ${top}) scale(${scale})"><image href="${image}" x="0" y="0" width="32" height="32"/></g>`
            + `<rect x="${pip.x.toFixed(1)}" y="${pip.y}" width="38" height="24" rx="12" fill="${body}" stroke="${metal.rim}" stroke-width="1.5"/>`
            + `<text x="${(pip.x + 19).toFixed(1)}" y="${pip.y + 18}" font-size="17" font-weight="700" fill="${AXIS_PIP_INK}" text-anchor="middle">#${medal.place}</text>`
            + line(medal.label, { x, y: labelY, size: 23, min: 16, max, fill: P.text });
    }
    return `<g data-medal="${medal.place}" transform="translate(${(x - size / 2).toFixed(1)} ${top}) scale(${scale})">`
        + (art.behind ? `<path d="${art.behind}" fill="${art.behindStroke ? 'none' : body}" stroke="${art.behindStroke ? metal.mid : metal.rim}" stroke-width="${art.behindStroke ? 1.6 : 0.7}" stroke-linecap="round" stroke-linejoin="round"/>` : '')
        + `<path d="${art.body}" fill="${body}" stroke="${metal.rim}" stroke-width="1" stroke-linejoin="round"/>`
        + (art.crown ? `<path d="${art.crown}" fill="${metal.hi}" stroke="${metal.rim}" stroke-width="0.8" stroke-linejoin="round"/>` : '')
        + (art.facets ? `<path d="${art.facets}" fill="none" stroke="${metal.hi}" stroke-opacity="0.75" stroke-width="0.7"/>` : '')
        + `<circle cx="16" cy="${art.cy}" r="${art.face}" fill="${P.bgMid}" stroke="${metal.lo}" stroke-width="0.75"/>`
        + `<path d="${art.specular}" fill="none" stroke="${metal.hi}" stroke-opacity="0.9" stroke-width="1.4" stroke-linecap="round"/></g>`
        + `<text x="${x.toFixed(1)}" y="${(top + art.cy * scale + 8).toFixed(1)}" font-size="23" font-weight="700" fill="${metal.ink}" text-anchor="middle">#${medal.place}</text>`
        + line(medal.label, { x, y: labelY, size: 23, min: 16, max, fill: P.text });
}

/** Text keeps this far from the card's edge. */
const SAFE = 44;
/** Rank, points, purity and streak: four equal columns on one strip, their shares on a bar below. */
const STRIP = { height: 92, columns: 4 } as const;
const AVATAR = { cy: 176, size: 128 } as const;
const MEDAL = { size: 88, top: 898, labelY: 1013 } as const;
/** The banner's band at the top of the card; it fades out before the name. */
const BANNER = { inset: 12, height: 292 } as const;
export const FLEX_BANNER_SIZE = { width: FLEX_CARD_WIDTH - 2 * BANNER.inset, height: BANNER.height } as const;

/** The mini icon beside the title words. */
const TITLE_ICON = { size: 30, gap: 9 } as const;

/** A styled title's colors when both are plain hex; markup never gets in through them. */
function titleDye(value: FlexCardInput['titleInk']): { ink: string; accent: string } | null {
    const hex = (color: unknown): color is string => typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color);
    return value && hex(value.ink) && hex(value.accent) ? { ink: value.ink, accent: value.accent } : null;
}

export function buildFlexCardSvg(input: FlexCardInput): string {
    const W = FLEX_CARD_WIDTH;
    const H = FLEX_CARD_HEIGHT;
    const cx = W / 2;
    const dark = leaderboardV3Palette({ dark: true });
    const crest = crestForLevel(dark, input.tierLevel);
    const accent = flexCardAccent(input.tierLevel);

    // The avatar: a photo or a monogram inside the tier's ring, then whatever frame is worn over it.
    const photo = safeFlexImage(input.avatarImage);
    const frame = safeFlexImage(input.frameImage);
    const r = AVATAR.size / 2;
    const inner = r - 6;
    const span = AVATAR.size * FLEX_FRAME_SPAN;
    const avatar = [
        `<circle cx="${cx}" cy="${AVATAR.cy}" r="${inner}" fill="${dark.monogramBg}"/>`,
        photo
            ? `<image href="${photo}" x="${cx - inner}" y="${AVATAR.cy - inner}" width="${inner * 2}" height="${inner * 2}" preserveAspectRatio="xMidYMid slice" clip-path="url(#face)"/>`
            : line(Array.from((input.monogram ?? input.name).trim())[0]?.toUpperCase() ?? '?', { x: cx, y: AVATAR.cy + 20, size: 56, min: 40, max: inner * 1.6, fill: dark.monogramInk, bold: true, attrs: ' data-monogram="1"' }),
        !frame || input.tierRing ? `<circle cx="${cx}" cy="${AVATAR.cy}" r="${r - 2}" fill="none" stroke="${crest.rim}" stroke-width="4"/>` : '',
        frame
            ? `<image href="${frame}" x="${(cx - span / 2).toFixed(1)}" y="${(AVATAR.cy - span / 2).toFixed(1)}" width="${span.toFixed(1)}" height="${span.toFixed(1)}"/>`
            : '',
    ].join('');

    // Tier pill: crest and level name, centred as one unit.
    const tier = fitText(input.tierLabel, 25, 400, 18);
    const tierWidth = estimateTextWidth(tier.text, tier.size);
    const pillWidth = Math.min(W - 2 * SAFE, tierWidth + 82);
    const pillLeft = cx - pillWidth / 2;

    // Everything below flows, so a missing title or medal row gives its room to the radar.
    const title = input.title?.trim() || null;
    const about = [input.department, input.archetype].map((part) => part?.trim()).filter(Boolean).join(' · ');
    const railTop = title ? 454 : 416;
    const barTop = railTop + STRIP.height + 14;
    const legendY = barTop + 38;
    const radarTop = legendY + 10;
    const hasMedals = input.medals.length > 0;
    const radarBottom = hasMedals ? MEDAL.top - 8 : 1016;
    const radarR = Math.min(150, (radarBottom - radarTop - 72) / 2);
    const radarY = (radarTop + radarBottom) / 2 + 2;

    const axes = input.axes.slice(0, 6);
    const count = Math.max(3, axes.length);
    const ringShapes = [1, 0.75, 0.5, 0.25].map((ratio) => `<polygon points="${axes.map((_, i) => radarPoint(i, count, ratio, cx, radarY, radarR)).join(' ')}" fill="${ratio === 1 ? P.panel : 'none'}"${ratio === 1 ? ' fill-opacity="0.7"' : ''} stroke="${P.grid}" stroke-width="${ratio === 1 ? 2 : 1}"/>`).join('');
    const spokes = axes.map((_, i) => {
        const [x, y] = radarPoint(i, count, 1, cx, radarY, radarR).split(',');
        return `<line x1="${cx}" y1="${radarY.toFixed(1)}" x2="${x}" y2="${y}" stroke="${P.grid}" stroke-width="1"/>`;
    }).join('');
    const shapePoints = axes.map((axis, i) => radarPoint(i, count, clampScore(axis.score) / 100, cx, radarY, radarR));
    const dots = shapePoints.map((point) => `<circle cx="${point.split(',')[0]}" cy="${point.split(',')[1]}" r="4.5" fill="${accent.hi}"/>`).join('');
    // A side label starts at its vertex and runs outwards, so its length never reaches back into the radar.
    const labels = axes.map((axis, i) => {
        const angle = (Math.PI * 2 * i) / count - Math.PI / 2;
        const side = Math.abs(Math.cos(angle)) < 0.01 ? 0 : Math.sign(Math.cos(angle));
        const x = cx + Math.cos(angle) * radarR + side * 16;
        const y = radarY + Math.sin(angle) * radarR + (side === 0 ? (Math.sin(angle) < 0 ? -12 : 28) : 8);
        return line(axis.label, {
            x, y, size: 23, min: 16, fill: P.muted,
            anchor: side === 0 ? 'middle' : side > 0 ? 'start' : 'end',
            max: side === 0 ? 420 : side > 0 ? W - SAFE - x : x - SAFE,
        });
    }).join('');

    const purityPct = Math.round(Math.max(0, Math.min(1, Number.isFinite(input.purity) ? input.purity : 0)) * 100);
    const stripWidth = W - 2 * SAFE;
    const column = stripWidth / STRIP.columns;
    const metrics = [
        { value: input.rankLabel, caption: input.rankCaption, fill: accent.hi },
        { value: input.totalPoints, caption: input.pointsCaption, fill: P.text },
        { value: `${purityPct}%`, caption: input.purityLabel, fill: P.text },
        { value: input.streakValue, caption: input.streakCaption, fill: input.streakActive ? P.flame : P.text },
    ].map((metric, i) => {
        const x = SAFE + column * (i + 0.5);
        return (i > 0 ? `<line x1="${SAFE + column * i}" y1="${railTop + 20}" x2="${SAFE + column * i}" y2="${railTop + STRIP.height - 20}" stroke="${P.panelEdge}" stroke-width="1"/>` : '')
            + line(metric.value, { x, y: railTop + 47, size: 38, min: 20, max: column - 14, fill: metric.fill, bold: true })
            + line(metric.caption, { x, y: railTop + 77, size: 20, min: 12, max: column - 8, fill: P.muted });
    }).join('');

    // Shares of the total. A small but real share keeps a visible sliver, taken from the larger ones.
    const split = input.split.map((part) => ({ ...part, points: Number.isFinite(part.points) && part.points > 0 ? part.points : 0 }));
    const parts = split.filter((part) => part.points > 0);
    const total = parts.reduce((sum, part) => sum + part.points, 0);
    const usable = stripWidth - 4 * Math.max(0, parts.length - 1);
    let barX: number = SAFE;
    const bar = parts.length === 0
        ? `<rect x="${SAFE}" y="${barTop}" width="${stripWidth}" height="12" rx="6" fill="${P.grid}"/>`
        : parts.map((part) => {
            const width = 12 + ((usable - 12 * parts.length) * part.points) / total;
            const rect = `<rect data-split="${part.key}" x="${barX.toFixed(1)}" y="${barTop}" width="${width.toFixed(1)}" height="12" rx="6" fill="${FLEX_CARD_SPLIT[part.key]}"/>`;
            barX += width + 4;
            return rect;
        }).join('');
    const legend = split.map((part, i) => {
        const x = SAFE + (stripWidth / split.length) * i;
        return `<circle cx="${(x + 6).toFixed(1)}" cy="${legendY - 6}" r="5" fill="${FLEX_CARD_SPLIT[part.key]}"/>`
            + line(`${part.label} ${part.value}`, { x: x + 18, y: legendY, size: 19, min: 14, max: stripWidth / split.length - 28, fill: P.muted, anchor: 'start' });
    }).join('');

    // The title glows between two olive sprays, which close in on a short one.
    const icon = title ? safeFlexImage(input.titleIcon) : null;
    const iconRoom = icon ? TITLE_ICON.size + TITLE_ICON.gap : 0;
    const honor = title ? fitText(title, 27, stripWidth - 130 - iconRoom, 17) : null;
    // The words and their icon are centred as one unit.
    const honorHalf = honor ? (estimateTextWidth(honor.text, honor.size) + iconRoom) / 2 : 0;
    const iconSide = input.titleIconPosition === 'right' ? 1 : -1;
    const iconX = iconSide === 1 ? cx + honorHalf - TITLE_ICON.size : cx - honorHalf;
    const dye = titleDye(input.titleInk);
    const honorInk = dye?.ink ?? accent.hi;
    const honorLeaf = dye?.accent ?? accent.hi;
    const honorGlow = dye?.accent ?? accent.main;
    const spray = (side: 1 | -1) => `<g data-laurel="${side}" transform="translate(${(cx + side * (honorHalf + 38)).toFixed(1)} 398) scale(${side === 1 ? -1 : 1} 1)"><path d="${LAUREL_SPRAY.stem}" fill="none" stroke="${honorLeaf}" stroke-width="1.2" stroke-linecap="round"/><path d="${LAUREL_SPRAY.leaves}" fill="${honorLeaf}"/></g>`;
    const laurels = honor
        ? `<ellipse cx="${cx}" cy="422" rx="${(honorHalf + 70).toFixed(1)}" ry="34" fill="url(#halo)"/>${spray(-1)}${spray(1)}${icon ? `<image data-title-icon="${iconSide === 1 ? 'right' : 'left'}" href="${icon}" x="${iconX.toFixed(1)}" y="${422 - TITLE_ICON.size / 2}" width="${TITLE_ICON.size}" height="${TITLE_ICON.size}"/>` : ''}${line(honor.text, { x: cx - (iconSide * iconRoom) / 2, y: 431, size: honor.size, min: honor.size, max: stripWidth, fill: honorInk, bold: true, attrs: ' data-title="1"' })}`
        : '';
    const banner = safeFlexImage(input.bannerImage);

    const shown = input.medals.slice(0, 3);
    const medals = shown.map((medal, i) => medalMarkup(medal, cx + (i - (shown.length - 1) / 2) * 208, MEDAL.top, MEDAL.size, MEDAL.labelY, 192)).join('');
    const metalDefs = ([1, 2, 3] as const).map((place) => {
        const metal = dark.metals[metalForPlace(place)];
        return `<linearGradient id="m${place}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${metal.hi}"/><stop offset="0.55" stop-color="${metal.mid}"/><stop offset="1" stop-color="${metal.lo}"/></linearGradient>`;
    }).join('');

    return [
        `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="-apple-system, 'Segoe UI', 'PingFang SC', 'Noto Sans', sans-serif">`,
        '<defs>',
        `<linearGradient id="bg" x1="0" y1="0" x2="0.35" y2="1"><stop offset="0" stop-color="${P.bgTop}"/><stop offset="0.5" stop-color="${P.bgMid}"/><stop offset="1" stop-color="${P.bgBottom}"/></linearGradient>`,
        `<linearGradient id="edge" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${accent.hi}"/><stop offset="0.3" stop-color="${accent.main}"/><stop offset="0.65" stop-color="${accent.lo}"/><stop offset="1" stop-color="${accent.main}"/></linearGradient>`,
        `<radialGradient id="wash" cx="0.5" cy="0.12" r="0.62"><stop offset="0" stop-color="${accent.glow}" stop-opacity="0.42"/><stop offset="0.55" stop-color="${accent.glow}" stop-opacity="0.1"/><stop offset="1" stop-color="${accent.glow}" stop-opacity="0"/></radialGradient>`,
        `<linearGradient id="sheen" x1="0" y1="0" x2="1" y2="0.6"><stop offset="0.28" stop-color="${P.sheen}" stop-opacity="0"/><stop offset="0.4" stop-color="${P.sheen}" stop-opacity="0.055"/><stop offset="0.52" stop-color="${P.sheen}" stop-opacity="0"/></linearGradient>`,
        `<linearGradient id="crest" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${crest.hi}"/><stop offset="1" stop-color="${crest.lo}"/></linearGradient>`,
        `<linearGradient id="prism" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${dark.prism[0]}"/><stop offset="0.5" stop-color="${dark.prism[1]}"/><stop offset="1" stop-color="${dark.prism[2]}"/></linearGradient>`,
        `<clipPath id="face"><circle cx="${cx}" cy="${AVATAR.cy}" r="${inner}"/></clipPath>`,
        `<radialGradient id="halo"><stop offset="0" stop-color="${honorGlow}" stop-opacity="0.34"/><stop offset="1" stop-color="${honorGlow}" stop-opacity="0"/></radialGradient>`,
        `<linearGradient id="melt" x1="0" y1="0" x2="0" y2="1"><stop offset="0.35" stop-color="white" stop-opacity="0.72"/><stop offset="1" stop-color="white" stop-opacity="0"/></linearGradient>`,
        `<mask id="band" maskUnits="userSpaceOnUse" x="0" y="0" width="${W}" height="${H}"><path d="M${BANNER.inset},${BANNER.inset + BANNER.height} V42 A30,30 0 0 1 42,${BANNER.inset} H${W - 42} A30,30 0 0 1 ${W - BANNER.inset},42 V${BANNER.inset + BANNER.height} Z" fill="url(#melt)"/></mask>`,
        metalDefs,
        '</defs>',
        `<rect width="${W}" height="${H}" rx="40" fill="url(#bg)"/>`,
        `<rect width="${W}" height="${H}" rx="40" fill="url(#wash)"/>`,
        banner ? `<image href="${banner}" x="${BANNER.inset}" y="${BANNER.inset}" width="${FLEX_BANNER_SIZE.width}" height="${FLEX_BANNER_SIZE.height}" preserveAspectRatio="xMidYMid slice" mask="url(#band)"/>` : '',
        `<rect width="${W}" height="${H}" rx="40" fill="url(#sheen)"/>`,
        `<rect x="10" y="10" width="${W - 20}" height="${H - 20}" rx="32" fill="none" stroke="url(#edge)" stroke-width="3"/>`,
        `<rect x="20" y="20" width="${W - 40}" height="${H - 40}" rx="24" fill="none" stroke="${accent.main}" stroke-opacity="0.22" stroke-width="1"/>`,
        avatar,
        `<rect x="${pillLeft.toFixed(1)}" y="262" width="${pillWidth.toFixed(1)}" height="44" rx="22" fill="${P.panel}" stroke="${accent.main}" stroke-opacity="0.6" stroke-width="1.5"/>`,
        crestMarkup(input.tierLevel, Number((pillLeft + 14).toFixed(1)), 265, 38),
        `<text x="${(pillLeft + 62).toFixed(1)}" y="293" font-size="${tier.size}" font-weight="700" fill="${accent.main}" text-anchor="start">${escapeXml(tier.text)}</text>`,
        line(input.name, { x: cx, y: 354, size: 44, min: 28, max: W - 2 * SAFE - 20, fill: P.text, bold: true }),
        line(about, { x: cx, y: 389, size: 22, min: 17, max: W - 2 * SAFE - 20, fill: P.muted }),
        laurels,
        `<rect x="${SAFE}" y="${railTop}" width="${stripWidth}" height="${STRIP.height}" rx="22" fill="${P.panel}" fill-opacity="0.72" stroke="${P.panelEdge}" stroke-width="1"/>`,
        `<path d="M${SAFE + 22},${railTop + 1} H${W - SAFE - 22}" stroke="${P.sheen}" stroke-opacity="0.16" stroke-width="1"/>`,
        metrics,
        bar,
        legend,
        ringShapes,
        spokes,
        `<polygon points="${shapePoints.join(' ')}" fill="${accent.main}" fill-opacity="0.32" stroke="${accent.main}" stroke-width="3.5" stroke-linejoin="round"/>`,
        dots,
        labels,
        medals,
        `<line x1="96" y1="1036" x2="${W - 96}" y2="1036" stroke="${accent.main}" stroke-opacity="0.35" stroke-width="1"/>`,
        line(input.footer, { x: cx, y: 1072, size: 22, min: 16, max: W - 140, fill: P.muted }),
        '</svg>',
    ].join('');
}

export function flexCardDataUri(svg: string): string {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export type FlexCardCopyOutcome = 'copied' | 'downloaded' | 'failed';

/** Rasterizes the SVG to a PNG blob at `scale`× (web only). */
export async function rasterizeFlexCardSvg(svg: string, scale = 1): Promise<Blob> {
    if (typeof document === 'undefined' || typeof Image === 'undefined') throw new Error('rasterize: no DOM');
    const url = flexCardDataUri(svg);
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error('rasterize: image load failed'));
        image.src = url;
    });
    // Some engines report load before the pictures inside the SVG are decoded; give them a moment.
    if (svg.includes('<image ')) {
        await image.decode?.().catch(() => undefined);
        await new Promise((resolve) => setTimeout(resolve, 60));
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(FLEX_CARD_WIDTH * scale);
    canvas.height = Math.round(FLEX_CARD_HEIGHT * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('rasterize: no 2d context');
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('rasterize: empty blob'))), 'image/png');
    });
}

function loadPicture(src: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const image = new Image();
        // Without this a picture from another origin would taint the canvas and block the export.
        if (/^https?:/i.test(src)) image.crossOrigin = 'anonymous';
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('picture load failed'));
        image.src = src;
    });
}

/**
 * Where to read a photo from, best first. The server names its files by its public address, so on
 * any other address of the same server (another port, a LAN name) the photo counts as foreign and
 * a canvas may not read it; the same path on this page's own origin is tried before that.
 */
export function flexPhotoSources(url: string, origin: string | null | undefined): string[] {
    try {
        const safeOrigin = origin && /^https?:\/\//i.test(origin) ? origin : null;
        const parsed = new URL(url, safeOrigin ?? undefined);
        if (safeOrigin && /^https?:$/.test(parsed.protocol) && parsed.origin !== safeOrigin && parsed.pathname.startsWith('/files/')) {
            return [`${safeOrigin}${parsed.pathname}${parsed.search}`, url];
        }
    } catch { /* Not a URL this page can resolve: try it as it is. */ }
    return [url];
}

/** The member's photo, cropped square and inlined; null when it cannot be read, so the monogram stays. */
export async function inlineFlexPhoto(url: string | null, size = 256): Promise<string | null> {
    if (!url || typeof document === 'undefined' || typeof Image === 'undefined') return null;
    for (const source of flexPhotoSources(url, typeof window !== 'undefined' ? window.location?.origin : null)) {
        const photo = await readSquarePhoto(source, size);
        if (photo) return photo;
    }
    return null;
}

async function readSquarePhoto(url: string, size: number): Promise<string | null> {
    try {
        const image = await loadPicture(url);
        const side = Math.min(image.naturalWidth, image.naturalHeight);
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx || !side) return null;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, size, size);
        return safeFlexImage(canvas.toDataURL('image/png'));
    } catch {
        return null;
    }
}

/** A title's mini icon, whole and centred on a transparent square; null when it cannot be read. */
export async function inlineFlexIcon(url: string | null, size = 96): Promise<string | null> {
    if (!url || typeof document === 'undefined' || typeof Image === 'undefined') return null;
    try {
        const image = await loadPicture(url);
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        const longest = Math.max(image.naturalWidth, image.naturalHeight);
        if (!ctx || !longest) return null;
        const width = (image.naturalWidth / longest) * size;
        const height = (image.naturalHeight / longest) * size;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(image, (size - width) / 2, (size - height) / 2, width, height);
        return safeFlexImage(canvas.toDataURL('image/png'));
    } catch {
        return null;
    }
}

/**
 * Whatever frame is drawn inside `host` (vector art, a bundled pendant or an uploaded picture),
 * flattened onto a transparent square `FLEX_FRAME_SPAN` avatars wide. `host` is the avatar's own
 * box. Waits for pictures still loading, and gives up quietly after `timeoutMs`.
 */
export function inlineFlexFrame(host: HTMLElement | null, timeoutMs = 5_000): Promise<string | null> {
    return flattenHost(host, { width: 640, height: 640, span: FLEX_FRAME_SPAN, cover: false }, timeoutMs);
}

/** The banner drawn inside `host`, cropped to fill it, as a JPEG at 1.5 times the card's size. */
export function inlineFlexBanner(host: HTMLElement | null, timeoutMs = 5_000): Promise<string | null> {
    return flattenHost(host, { width: Math.round(FLEX_BANNER_SIZE.width * 1.5), height: Math.round(FLEX_BANNER_SIZE.height * 1.5), span: 1, cover: true }, timeoutMs);
}

async function flattenHost(host: HTMLElement | null, target: { width: number; height: number; span: number; cover: boolean }, timeoutMs: number): Promise<string | null> {
    if (!host || typeof document === 'undefined' || typeof host.querySelectorAll !== 'function') return null;
    const until = Date.now() + timeoutMs;
    let parts: Element[] = [];
    for (;;) {
        const hostBox = host.getBoundingClientRect();
        parts = Array.from(host.querySelectorAll('svg, img')).filter((part) => !part.parentElement?.closest('svg'));
        if (
            hostBox.width > 0
            && parts.length > 0
            && parts.every((part) => {
                const rect = part.getBoundingClientRect();
                if (rect.width <= 0 || rect.height <= 0) return false;
                return !(part instanceof HTMLImageElement) || (part.complete && part.naturalWidth > 0);
            })
        ) break;
        if (Date.now() > until || !host.isConnected) return null;
        await new Promise((resolve) => setTimeout(resolve, 80));
    }
    try {
        const box = host.getBoundingClientRect();
        const canvas = document.createElement('canvas');
        canvas.width = target.width;
        canvas.height = target.height;
        const ctx = canvas.getContext('2d');
        if (!ctx || !box.width) return null;
        ctx.imageSmoothingQuality = 'high';
        // Measured against the host, so a dialog still scaling in does not shift the frame.
        const k = target.width / (box.width * target.span);
        for (const part of parts) {
            const rect = part.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return null;
            let image: HTMLImageElement;
            if (part instanceof HTMLImageElement) {
                image = await loadPicture(part.currentSrc || part.src);
            } else {
                const copy = part.cloneNode(true) as Element;
                copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
                copy.setAttribute('width', String(Math.round(rect.width * k)));
                copy.setAttribute('height', String(Math.round(rect.height * k)));
                copy.removeAttribute('style');
                image = await loadPicture(flexCardDataUri(new XMLSerializer().serializeToString(copy)));
            }
            if (!image.naturalWidth || !image.naturalHeight) return null;
            const fit = (target.cover ? Math.max : Math.min)(rect.width / image.naturalWidth, rect.height / image.naturalHeight);
            const width = image.naturalWidth * fit;
            const height = image.naturalHeight * fit;
            const x = rect.left + (rect.width - width) / 2 - (box.left + box.width / 2);
            const y = rect.top + (rect.height - height) / 2 - (box.top + box.height / 2);
            ctx.drawImage(image, target.width / 2 + x * k, target.height / 2 + y * k, width * k, height * k);
        }
        return safeFlexImage(target.cover ? canvas.toDataURL('image/jpeg', 0.88) : canvas.toDataURL('image/png'));
    } catch {
        return null;
    }
}

/** Copies the card as a PNG image; falls back to downloading `fileName` when clipboard images are unsupported. */
export async function copyFlexCardPng(svg: string, fileName: string): Promise<FlexCardCopyOutcome> {
    let blob: Blob;
    try {
        blob = await rasterizeFlexCardSvg(svg, 2);
    } catch {
        return 'failed';
    }
    const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { clipboard?: Clipboard }) : undefined;
    const ClipboardItemCtor = typeof globalThis !== 'undefined' ? (globalThis as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem : undefined;
    if (nav?.clipboard && typeof nav.clipboard.write === 'function' && ClipboardItemCtor) {
        try {
            await nav.clipboard.write([new ClipboardItemCtor({ 'image/png': blob })]);
            return 'copied';
        } catch {
            // Fall through to download.
        }
    }
    try {
        const href = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = href;
        link.download = fileName.endsWith('.png') ? fileName : `${fileName}.png`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(href), 1_000);
        return 'downloaded';
    } catch {
        return 'failed';
    }
}
