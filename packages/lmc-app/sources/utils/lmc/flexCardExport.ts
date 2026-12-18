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

export function escapeXml(value: string): string {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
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

export function buildFlexCardSvg(input: FlexCardInput): string {
    const W = FLEX_CARD_WIDTH;
    const H = FLEX_CARD_HEIGHT;
    const crest = crestForLevel(leaderboardV3Palette({ dark: true }), input.tierLevel);
    const metals = leaderboardV3Palette({ dark: true }).metals;
    const axes = input.axes.slice(0, 6);
    const count = Math.max(3, axes.length);
    const cx = W / 2;
    const cy = 640;
    const rr = 150;
    const rings = [0.25, 0.5, 0.75, 1].map((ratio) => `<polygon points="${axes.map((_, i) => radarPoint(i, count, ratio, cx, cy, rr)).join(' ')}" fill="none" stroke="${P.grid}" stroke-width="1"/>`).join('');
    const spokes = axes.map((_, i) => `<line x1="${cx}" y1="${cy}" x2="${radarPoint(i, count, 1, cx, cy, rr).split(',')[0]}" y2="${radarPoint(i, count, 1, cx, cy, rr).split(',')[1]}" stroke="${P.grid}" stroke-width="1"/>`).join('');
    const shape = axes.map((axis, i) => radarPoint(i, count, clampScore(axis.score) / 100, cx, cy, rr)).join(' ');
    const labels = axes.map((axis, i) => {
        const [x, y] = radarPoint(i, count, 1.22, cx, cy, rr).split(',');
        return `<text x="${x}" y="${y}" font-size="20" fill="${P.muted}" text-anchor="middle" dominant-baseline="middle">${escapeXml(axis.label)}</text>`;
    }).join('');
    const purityPct = Math.round(Math.max(0, Math.min(1, Number.isFinite(input.purity) ? input.purity : 0)) * 100);
    const sealR = 54;
    const sealLen = 2 * Math.PI * sealR;
    const medals = input.medals.slice(0, 3).map((medal, i) => {
        const metal = metals[metalForPlace(medal.place)];
        const x = cx + (i - (Math.min(3, input.medals.length) - 1) / 2) * 180;
        return `<g><circle cx="${x}" cy="900" r="34" fill="url(#m${medal.place})" stroke="${metal.rim}" stroke-width="3"/>`
            + `<circle cx="${x}" cy="900" r="25" fill="none" stroke="${metal.lo}" stroke-width="1.5" stroke-dasharray="2 4"/>`
            + `<text x="${x}" y="907" font-size="22" font-weight="700" fill="${P.bgBottom}" text-anchor="middle">${medal.place}</text>`
            + `<text x="${x}" y="958" font-size="20" fill="${P.text}" text-anchor="middle">${escapeXml(medal.label)}</text></g>`;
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
        `<text x="${cx}" y="262" font-size="26" fill="${P.gold}" text-anchor="middle" letter-spacing="2">${escapeXml(input.tierLabel)}</text>`,
        `<text x="${cx}" y="322" font-size="44" font-weight="700" fill="${P.text}" text-anchor="middle">${escapeXml(input.name)}</text>`,
        `<text x="${cx}" y="364" font-size="24" fill="${P.muted}" text-anchor="middle">${escapeXml(input.archetype)}</text>`,
        `<text x="96" y="446" font-size="64" font-weight="700" fill="${P.goldHi}">${escapeXml(input.rankLabel)}</text>`,
        `<text x="${W - 96}" y="430" font-size="52" font-weight="700" fill="${P.text}" text-anchor="end">${escapeXml(input.totalPoints)}</text>`,
        `<text x="${W - 96}" y="462" font-size="22" fill="${P.muted}" text-anchor="end">${escapeXml(input.pointsUnit)}</text>`,
        input.streakLabel ? `<text x="96" y="484" font-size="24" fill="${P.flame}">${escapeXml(input.streakLabel)}</text>` : '',
        rings,
        spokes,
        `<polygon points="${shape}" fill="${P.radarFill}" fill-opacity="0.28" stroke="${P.gold}" stroke-width="3" stroke-linejoin="round"/>`,
        labels,
        `<g><circle cx="${W - 120}" cy="560" r="${sealR}" fill="none" stroke="${P.grid}" stroke-width="8"/>`,
        `<circle cx="${W - 120}" cy="560" r="${sealR}" fill="none" stroke="${P.gold}" stroke-width="8" stroke-linecap="round" stroke-dasharray="${((sealLen * purityPct) / 100).toFixed(1)} ${sealLen.toFixed(1)}" transform="rotate(-90 ${W - 120} 560)"/>`,
        `<text x="${W - 120}" y="568" font-size="24" font-weight="700" fill="${P.text}" text-anchor="middle">${purityPct}%</text>`,
        `<text x="${W - 120}" y="640" font-size="18" fill="${P.muted}" text-anchor="middle">${escapeXml(input.purityLabel)}</text></g>`,
        medals,
        `<line x1="96" y1="1030" x2="${W - 96}" y2="1030" stroke="${P.frame}" stroke-width="1"/>`,
        `<text x="${cx}" y="1072" font-size="20" fill="${P.muted}" text-anchor="middle">${escapeXml(input.footer)}</text>`,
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
