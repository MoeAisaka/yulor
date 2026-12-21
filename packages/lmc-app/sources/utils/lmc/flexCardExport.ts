import { FLEX_CARD_PALETTE as P, leaderboardV3Palette, crestForLevel, metalForPlace } from './leaderboardV3Tokens';

/**
 * The shareable leaderboard flex card as a self-contained 720×1120 SVG, and (web only) its
 * PNG copy to the clipboard with a download fallback. Every string is XML-escaped.
 */

export const FLEX_CARD_WIDTH = 720;
export const FLEX_CARD_HEIGHT = 1120;

export interface FlexCardInput {
    name: string;
    rankLabel: string;
    totalPoints: string;
    pointsUnit: string;
    tierLevel: number;
    tierLabel: string;
    /** Already localized, e.g. "🔥 12天"; null hides the flame. */
    streakLabel: string | null;
    /** 0..1 crystal purity. */
    purity: number;
    purityLabel: string;
    /** Six axis scores 0..100 with their labels, in radar order. */
    axes: Array<{ label: string; score: number }>;
    /** Up to three medals: localized axis label + place. */
    medals: Array<{ label: string; place: 1 | 2 | 3 }>;
    archetype: string;
    footer: string;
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

function crestPath(cx: number, top: number, w: number, h: number): string {
    const l = cx - w / 2;
    const r = cx + w / 2;
    return `M${l},${top} L${r},${top} L${r},${top + h * 0.55} Q${r},${top + h * 0.85} ${cx},${top + h} Q${l},${top + h * 0.85} ${l},${top + h * 0.55} Z`;
}

/** Nothing but the frame is drawn closer to the card's edge than this. */
const SAFE = 40;
/** Rank and streak, purity ring, total points: three equal columns between the name and the radar. */
const STAT_COLUMNS = [160, 360, 560] as const;
const STAT_WIDTH = 184;
const RING = { cy: 444, r: 44, stroke: 8 } as const;
const RADAR = { cy: 716, r: 128, labelGap: 16 } as const;

export function buildFlexCardSvg(input: FlexCardInput): string {
    const W = FLEX_CARD_WIDTH;
    const H = FLEX_CARD_HEIGHT;
    const crest = crestForLevel(leaderboardV3Palette({ dark: true }), input.tierLevel);
    const metals = leaderboardV3Palette({ dark: true }).metals;
    const axes = input.axes.slice(0, 6);
    const count = Math.max(3, axes.length);
    const cx = W / 2;
    const { cy, r: rr } = RADAR;
    const rings = [0.25, 0.5, 0.75, 1].map((ratio) => `<polygon points="${axes.map((_, i) => radarPoint(i, count, ratio, cx, cy, rr)).join(' ')}" fill="none" stroke="${P.grid}" stroke-width="1"/>`).join('');
    const spokes = axes.map((_, i) => `<line x1="${cx}" y1="${cy}" x2="${radarPoint(i, count, 1, cx, cy, rr).split(',')[0]}" y2="${radarPoint(i, count, 1, cx, cy, rr).split(',')[1]}" stroke="${P.grid}" stroke-width="1"/>`).join('');
    const shape = axes.map((axis, i) => radarPoint(i, count, clampScore(axis.score) / 100, cx, cy, rr)).join(' ');
    // A side label starts at its vertex and runs outwards, so its length never reaches back into the radar.
    const labels = axes.map((axis, i) => {
        const angle = (Math.PI * 2 * i) / count - Math.PI / 2;
        const side = Math.abs(Math.cos(angle)) < 0.01 ? 0 : Math.sign(Math.cos(angle));
        const x = cx + Math.cos(angle) * rr + side * RADAR.labelGap;
        const y = cy + Math.sin(angle) * rr + (side === 0 ? Math.sign(Math.sin(angle)) * 20 : 0) + 7;
        return line(axis.label, {
            x, y, size: 20, min: 14, fill: P.muted,
            anchor: side === 0 ? 'middle' : side > 0 ? 'start' : 'end',
            max: side === 0 ? 400 : side > 0 ? W - SAFE - x : x - SAFE,
        });
    }).join('');
    const purityPct = Math.round(Math.max(0, Math.min(1, Number.isFinite(input.purity) ? input.purity : 0)) * 100);
    const ringLength = 2 * Math.PI * RING.r;
    const [rankX, ringX, pointsX] = STAT_COLUMNS;
    const medals = input.medals.slice(0, 3).map((medal, i) => {
        const metal = metals[metalForPlace(medal.place)];
        const x = cx + (i - (Math.min(3, input.medals.length) - 1) / 2) * 180;
        return `<g><circle cx="${x}" cy="932" r="34" fill="url(#m${medal.place})" stroke="${metal.rim}" stroke-width="3"/>`
            + `<circle cx="${x}" cy="932" r="25" fill="none" stroke="${metal.lo}" stroke-width="1.5" stroke-dasharray="2 4"/>`
            + `<text x="${x}" y="939" font-size="22" font-weight="700" fill="${P.bgBottom}" text-anchor="middle">${medal.place}</text>`
            + `${line(medal.label, { x, y: 992, size: 20, min: 14, max: 168, fill: P.text })}</g>`;
    }).join('');
    const metalDefs = ([1, 2, 3] as const).map((place) => {
        const metal = metals[metalForPlace(place)];
        return `<linearGradient id="m${place}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${metal.hi}"/><stop offset="0.55" stop-color="${metal.mid}"/><stop offset="1" stop-color="${metal.lo}"/></linearGradient>`;
    }).join('');

    return [
        `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="-apple-system, 'Segoe UI', 'PingFang SC', 'Noto Sans', sans-serif">`,
        '<defs>',
        `<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${P.bgTop}"/><stop offset="1" stop-color="${P.bgBottom}"/></linearGradient>`,
        `<linearGradient id="crest" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${crest.hi}"/><stop offset="1" stop-color="${crest.lo}"/></linearGradient>`,
        `<radialGradient id="wash" cx="0.5" cy="0.2" r="0.6"><stop offset="0" stop-color="${P.gold}" stop-opacity="0.22"/><stop offset="1" stop-color="${P.gold}" stop-opacity="0"/></radialGradient>`,
        metalDefs,
        '</defs>',
        `<rect width="${W}" height="${H}" rx="40" fill="url(#bg)"/>`,
        `<rect width="${W}" height="${H}" rx="40" fill="url(#wash)"/>`,
        `<rect x="18" y="18" width="${W - 36}" height="${H - 36}" rx="28" fill="none" stroke="${P.frame}" stroke-width="2"/>`,
        `<path d="${crestPath(cx, 70, 120, 140)}" fill="url(#crest)" stroke="${crest.rim}" stroke-width="4"/>`,
        `<path d="${crestPath(cx, 86, 88, 104)}" fill="none" stroke="${crest.emblem}" stroke-width="2" stroke-opacity="0.55"/>`,
        `<text x="${cx}" y="152" font-size="30" font-weight="700" fill="${crest.emblem}" text-anchor="middle">${escapeXml(`LV.${Math.round(input.tierLevel)}`)}</text>`,
        line(input.tierLabel, { x: cx, y: 262, size: 26, min: 18, max: 540, fill: P.gold, attrs: ' letter-spacing="2"' }),
        line(input.name, { x: cx, y: 322, size: 44, min: 28, max: W - 2 * SAFE - 20, fill: P.text, bold: true }),
        line(input.archetype, { x: cx, y: 364, size: 24, min: 16, max: W - 2 * SAFE - 20, fill: P.muted }),
        ...[(rankX + ringX) / 2, (ringX + pointsX) / 2].map((x) => `<line x1="${x}" y1="404" x2="${x}" y2="514" stroke="${P.grid}" stroke-width="1"/>`),
        line(input.rankLabel, { x: rankX, y: input.streakLabel ? 462 : 480, size: 56, min: 28, max: STAT_WIDTH, fill: P.goldHi, bold: true }),
        input.streakLabel ? line(input.streakLabel, { x: rankX, y: 508, size: 24, min: 16, max: STAT_WIDTH, fill: P.flame }) : '',
        `<circle cx="${ringX}" cy="${RING.cy}" r="${RING.r}" fill="none" stroke="${P.grid}" stroke-width="${RING.stroke}"/>`,
        `<circle cx="${ringX}" cy="${RING.cy}" r="${RING.r}" fill="none" stroke="${P.gold}" stroke-width="${RING.stroke}" stroke-linecap="round" stroke-dasharray="${((ringLength * purityPct) / 100).toFixed(1)} ${ringLength.toFixed(1)}" transform="rotate(-90 ${ringX} ${RING.cy})"/>`,
        line(`${purityPct}%`, { x: ringX, y: RING.cy + 8, size: 24, min: 18, max: 2 * RING.r - RING.stroke - 6, fill: P.text, bold: true }),
        line(input.purityLabel, { x: ringX, y: 520, size: 18, min: 13, max: STAT_WIDTH, fill: P.muted }),
        line(input.totalPoints, { x: pointsX, y: 462, size: 48, min: 24, max: STAT_WIDTH, fill: P.text, bold: true }),
        line(input.pointsUnit, { x: pointsX, y: 508, size: 22, min: 14, max: STAT_WIDTH, fill: P.muted }),
        rings,
        spokes,
        `<polygon points="${shape}" fill="${P.radarFill}" fill-opacity="0.28" stroke="${P.gold}" stroke-width="3" stroke-linejoin="round"/>`,
        labels,
        medals,
        `<line x1="96" y1="1036" x2="${W - 96}" y2="1036" stroke="${P.frame}" stroke-width="1"/>`,
        line(input.footer, { x: cx, y: 1076, size: 20, min: 14, max: W - 192, fill: P.muted }),
        '</svg>',
    ].join('');
}

export type FlexCardCopyOutcome = 'copied' | 'downloaded' | 'failed';

/** Rasterizes the SVG to a PNG blob at 1× (web only). */
export async function rasterizeFlexCardSvg(svg: string, scale = 1): Promise<Blob> {
    if (typeof document === 'undefined' || typeof Image === 'undefined') throw new Error('rasterize: no DOM');
    const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error('rasterize: image load failed'));
        image.src = url;
    });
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
