import { describe, expect, it } from 'vitest';
import { de } from '@/text/translations/de';
import { en } from '@/text/translations/en';
import { es } from '@/text/translations/es';
import { fr } from '@/text/translations/fr';
import { ja } from '@/text/translations/ja';
import { ru } from '@/text/translations/ru';
import { zhHans } from '@/text/translations/zh-Hans';
import { zhHK } from '@/text/translations/zh-HK';
import { zhMO } from '@/text/translations/zh-MO';
import { zhSG } from '@/text/translations/zh-SG';
import { zhTW } from '@/text/translations/zh-TW';
import { buildFlexCardSvg, escapeXml, estimateTextWidth, fitText, FLEX_CARD_HEIGHT, FLEX_CARD_WIDTH, FLEX_IMAGE_MAX_CHARS, flexPhotoSources, safeFlexImage, type FlexCardInput } from './flexCardExport';
import { CUSTOM_TITLE_PALETTES } from './honorFramePalettes';
import { FLEX_CARD_PALETTE, flexCardAccent } from './leaderboardV3Tokens';

const CATALOGS = { en, de, fr, es, ru, ja, 'zh-Hans': zhHans, 'zh-SG': zhSG, 'zh-TW': zhTW, 'zh-HK': zhHK, 'zh-MO': zhMO };

function cardFor(catalog: (typeof CATALOGS)[keyof typeof CATALOGS], patch: Partial<FlexCardInput> = {}): FlexCardInput {
    const c = catalog.lmc.leaderboard;
    const axes = [c.axisFocus, c.axisThroughput, c.axisReach, c.axisCrystals, c.axisPurity, c.axisInfluence];
    const longest = [...axes].sort((a, b) => b.length - a.length);
    return {
        name: 'Ada Lovelace', rankLabel: '#128', totalPoints: '1,234,567', pointsUnit: c.pointsUnit, pointsCaption: c.totalPoints, rankCaption: c.boardTotal, tierLevel: 5, tierLabel: `LV.5 ${c.tierPractitioner}`,
        streakValue: c.streakDays({ n: 365 }), streakCaption: c.streakTitle, streakActive: true, purity: 1, purityLabel: c.purityGaugeTitle, axes: axes.map((label) => ({ label, score: 100 })),
        medals: ([1, 2, 3] as const).map((place) => ({ label: longest[place - 1], place })),
        split: [
            { key: 'usage', label: c.boardUsage, points: 700_000, value: '700,000' },
            { key: 'knowledge', label: c.boardKnowledge, points: 534_000, value: '534,000' },
            { key: 'ecosystem', label: c.boardEcosystem, points: 567, value: '567' },
        ],
        archetype: c.archetypeEcosystemEvangelist, footer: c.flexFooter({ period: '2026-12-15 – 2026-12-21' }),
        department: 'Platform Engineering', title: 'Keeper of the Archive', monogram: 'A', ...patch,
    };
}

type Box = { id: string; left: number; right: number; top: number; bottom: number };
const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? '';
const unescape = (text: string) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

function textBoxes(svg: string): Box[] {
    return [...svg.matchAll(/(<text[^>]*>)([^<]*)<\/text>/g)].map(([, tag, raw]) => {
        const size = Number(attr(tag, 'font-size'));
        const x = Number(attr(tag, 'x'));
        const y = Number(attr(tag, 'y'));
        const width = estimateTextWidth(unescape(raw), size);
        const left = attr(tag, 'text-anchor') === 'middle' ? x - width / 2 : attr(tag, 'text-anchor') === 'end' ? x - width : x;
        return { id: unescape(raw), left, right: left + width, top: y - size * 0.86, bottom: y + size * 0.24 };
    });
}

/** The points bar, the whole radar and each medal, as the boxes no other element may enter. */
function shapeBoxes(svg: string): { bar: Box; parts: Box[]; radar: Box; medals: Box[] } {
    const parts = [...svg.matchAll(/<rect data-split="(\w+)"[^>]*>/g)].map(([tag, key]) => {
        const left = Number(attr(tag, 'x'));
        const top = Number(attr(tag, 'y'));
        return { id: key, left, right: left + Number(attr(tag, 'width')), top, bottom: top + Number(attr(tag, 'height')) };
    });
    const points = [...svg.matchAll(/<polygon points="([^"]*)"/g)].flatMap(([, list]) => list.split(' ').map((pair) => pair.split(',').map(Number)));
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    return {
        bar: { ...parts[0], id: 'bar', right: parts.at(-1)!.right },
        parts,
        radar: { id: 'radar', left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) },
        medals: [...svg.matchAll(/<g data-medal="\d" transform="translate\(([\d.]+) ([\d.]+)\) scale\(([\d.]+)\)">/g)].map(([, x, y, k], i) =>
            ({ id: `medal ${i + 1}`, left: Number(x), right: Number(x) + 32 * Number(k), top: Number(y), bottom: Number(y) + 32 * Number(k) })),
    };
}

const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** Every pair that collides; a place number on its own medal is meant to. */
function collisions(svg: string): string[] {
    const texts = textBoxes(svg);
    const { bar, radar, medals } = shapeBoxes(svg);
    const all = [...texts, bar, radar, ...medals];
    return all.flatMap((a, i) => all.slice(i + 1).filter((b) => overlaps(a, b)
        && !(medals.includes(b as never) && /^#[123]$/.test(a.id))).map((b) => `${a.id} × ${b.id}`));
}

const BADGE = 'data:image/png;base64,iVBORw0KGgo=';

describe('flex card geometry', () => {
    it.each(Object.entries(CATALOGS))('keeps every element apart and inside the frame in %s', (_code, catalog) => {
        for (const patch of [{}, { streakValue: '7', streakActive: false }, { medals: cardFor(catalog).medals.map((medal) => ({ ...medal, image: BADGE })), bannerImage: BADGE }, { name: 'Maximiliane Oberschwarzwälder-Wolkenstein von und zu Hohenlohe' }, { name: '欧阳'.repeat(20), rankLabel: '#1234567' }, { title: null, department: null }, { medals: [], title: null },
            { title: 'W'.repeat(60), department: '部门'.repeat(30) }]) {
            const svg = buildFlexCardSvg(cardFor(catalog, patch));
            expect(collisions(svg)).toEqual([]);
            expect(shapeBoxes(svg).medals).toHaveLength((patch as { medals?: unknown[] }).medals?.length ?? 3);
            for (const box of textBoxes(svg)) {
                expect(box.left, box.id).toBeGreaterThanOrEqual(24);
                expect(box.right, box.id).toBeLessThanOrEqual(FLEX_CARD_WIDTH - 24);
                expect(box.bottom, box.id).toBeLessThan(FLEX_CARD_HEIGHT - 24);
            }
        }
    });

    it('notices the collision this layout replaced', () => {
        const svg = buildFlexCardSvg(cardFor(zhHans));
        const { bar } = shapeBoxes(svg);
        const label = textBoxes(svg).find((box) => box.id === '交互效能')!;
        const moved = svg.split(`y="${bar.top}"`).join(`y="${label.top}"`);
        expect(collisions(moved).some((pair) => pair.includes('交互效能'))).toBe(true);
    });

    it('centres four equal columns above the radar and turns side labels outwards', () => {
        const svg = buildFlexCardSvg(cardFor(de));
        const { bar, radar } = shapeBoxes(svg);
        const tagOf = (text: string) => [...svg.matchAll(/(<text[^>]*>)([^<]*)<\/text>/g)].find((match) => match[2] === text)![1];
        const centre = FLEX_CARD_WIDTH / 2;
        expect((bar.left + bar.right) / 2).toBeCloseTo(centre, 0);
        expect((radar.left + radar.right) / 2).toBeCloseTo(centre, 0);
        const c = de.lmc.leaderboard;
        const xs = ['#128', '1,234,567', '100%', c.streakDays({ n: 365 })].map((text) => Number(attr(tagOf(text), 'x')));
        expect(xs[0] + xs[3]).toBe(2 * centre);
        expect(xs.slice(1).map((x, i) => x - xs[i])).toEqual([158, 158, 158]);
        expect(bar.bottom).toBeLessThan(radar.top);
        // Radar labels come before the medals, which may repeat an axis name.
        expect([c.axisFocus, c.axisThroughput, c.axisReach, c.axisCrystals, c.axisPurity, c.axisInfluence].map((label) =>
            attr([...svg.matchAll(/(<text[^>]*>)([^<]*)<\/text>/g)].filter((match) => match[2] === label && attr(match[1], 'fill') === FLEX_CARD_PALETTE.muted).at(-1)![1], 'text-anchor')))
            .toEqual(['middle', 'start', 'start', 'middle', 'end', 'end']);
    });

    it('draws each share of the points in proportion and keeps a tiny one visible', () => {
        const [usage, knowledge, ecosystem] = shapeBoxes(buildFlexCardSvg(cardFor(en))).parts;
        const width = (box: Box) => box.right - box.left;
        expect(width(usage)).toBeGreaterThan(width(knowledge));
        expect(width(ecosystem)).toBeGreaterThanOrEqual(12);
        expect(usage.left).toBe(44);
        expect(ecosystem.right).toBeCloseTo(FLEX_CARD_WIDTH - 44, 0);
        // Nothing earned yet is an empty track, never NaN.
        const none = buildFlexCardSvg(cardFor(en, { split: cardFor(en).split.map((part) => ({ ...part, points: Number.NaN })) }));
        expect(none).not.toMatch(/data-split|NaN/);
    });

    it('sets the title between two laurel sprays and leaves both out without one', () => {
        const svg = buildFlexCardSvg(cardFor(en));
        expect([...svg.matchAll(/data-laurel="(-?1)"/g)].map((match) => match[1])).toEqual(['-1', '1']);
        expect(buildFlexCardSvg(cardFor(en, { title: null }))).not.toContain('data-laurel');
    });

    it('writes a styled title in its own colors, with its icon beside the words', () => {
        const plain = buildFlexCardSvg(cardFor(en));
        const titleOf = (svg: string) => [...svg.matchAll(/<text[^>]*data-title="1"[^>]*>/g)][0][0];
        const iconOf = (svg: string) => [...svg.matchAll(/<image data-title-icon="(\w+)"[^>]*>/g)].map(([tag, side]) => ({ side, left: Number(attr(tag, 'x')), right: Number(attr(tag, 'x')) + Number(attr(tag, 'width')) }));
        const sprays = (svg: string) => [...svg.matchAll(/data-laurel="-?1" transform="translate\(([\d.]+)/g)].map((match) => Number(match[1]));
        for (const { dark } of Object.values(CUSTOM_TITLE_PALETTES)) {
            const svg = buildFlexCardSvg(cardFor(en, { titleInk: dark }));
            expect(attr(titleOf(svg), 'fill')).toBe(dark.ink);
            // Two sprays and the halo's two stops.
            expect(svg.split(dark.accent).length - 1).toBe(6);
            expect(attr(titleOf(svg), 'x')).toBe(attr(titleOf(plain), 'x'));
        }
        for (const title of ['Bard', 'Keeper of the Archive', 'W'.repeat(60)]) for (const side of ['left', 'right'] as const) {
            const svg = buildFlexCardSvg(cardFor(en, { title, titleIcon: BADGE, titleIconPosition: side }));
            expect(collisions(svg)).toEqual([]);
            const [icon] = iconOf(svg);
            const words = textBoxes(svg).find((box) => box.id.startsWith(title.slice(0, 4)))!;
            expect(icon.side).toBe(side);
            if (side === 'left') expect(icon.right).toBeLessThan(words.left); else expect(icon.left).toBeGreaterThan(words.right);
            // Words and icon are centred as one, and clear of the sprays.
            const [a, b] = side === 'left' ? [icon.left, words.right] : [words.left, icon.right];
            expect((a + b) / 2).toBeCloseTo(FLEX_CARD_WIDTH / 2, 0);
            const [l, r] = sprays(svg);
            expect([l < a, r > b]).toEqual([true, true]);
            expect(l).toBeGreaterThan(24);
        }
        // Without words there is nothing to put an icon beside, and only clean values get in.
        expect(iconOf(buildFlexCardSvg(cardFor(en, { title: null, titleIcon: BADGE })))).toEqual([]);
        expect(buildFlexCardSvg(cardFor(en, { titleIcon: '/v1/lmc/honors/assets/a.png', titleInk: { ink: 'red" onload="x', accent: 'blue' } }))).toBe(plain);
    });

    it('shrinks first and only then shortens', () => {
        expect(fitText('Reach', 20, 200, 14)).toEqual({ text: 'Reach', size: 20 });
        const shrunk = fitText('Производительность', 20, 190, 14);
        expect(shrunk.text).toBe('Производительность');
        expect(shrunk.size).toBeLessThan(20);
        const cut = fitText('W'.repeat(80), 44, 300, 28);
        expect(cut).toMatchObject({ size: 28 });
        expect(cut.text.endsWith('…')).toBe(true);
        expect(estimateTextWidth(cut.text, cut.size)).toBeLessThanOrEqual(300);
        // Never half an emoji.
        expect(() => encodeURIComponent(fitText('🔥'.repeat(40), 24, 100, 16).text)).not.toThrow();
    });

    it('uses one Chinese name for purity', () => {
        for (const catalog of [zhHans, zhSG, zhTW, zhHK, zhMO]) expect(catalog.lmc.leaderboard.purityGaugeTitle).toBe(catalog.lmc.leaderboard.axisPurity);
    });
});

describe('flex card markup', () => {
    const PNG = 'data:image/png;base64,iVBORw0KGgo=';

    it('takes pictures only as plain base64 rasters of a sane size', () => {
        for (const good of [PNG, 'data:image/jpeg;base64,/9j/4AA=', 'data:image/webp;base64,UklGRg==']) expect(safeFlexImage(good)).toBe(good);
        for (const bad of [
            null, undefined, '', 'https://example.com/a.png', '/v1/a.png', 'blob:abc', 'javascript:alert(1)',
            'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/gif;base64,R0lG', 'data:text/html;base64,PGI+', 'data:image/png,abc',
            `${PNG}"/><script>`, `${PNG}\n`, ` ${PNG}`, PNG.toUpperCase(), 'data:image/png;base64,', 'data:image/png;charset=x;base64,AAAA',
            `data:image/png;base64,${'A'.repeat(FLEX_IMAGE_MAX_CHARS)}`,
        ]) expect(safeFlexImage(bad), String(bad).slice(0, 60)).toBeNull();
        const card = (patch: Partial<FlexCardInput>) => buildFlexCardSvg(cardFor(en, patch));
        const images = (svg: string) => [...svg.matchAll(/<image href="([^"]*)"/g)].map((match) => match[1]);
        // Banner first, so it lies under the rest; a medal with its picture keeps its place number on a pip.
        const decorated = card({ bannerImage: PNG, medals: [{ label: 'x', place: 2, image: PNG }] });
        expect(images(decorated)).toEqual([PNG, PNG]);
        expect(decorated.indexOf('mask="url(#band)"')).toBeLessThan(decorated.indexOf('data-monogram'));
        expect(decorated).toContain('>#2</text>');
        expect(images(card({ bannerImage: '/v1/a.png', medals: [{ label: 'x', place: 2, image: 'https://example.com/a.png' }] }))).toEqual([]);
        // A photo replaces the monogram; a bad one leaves no trace and brings the monogram back.
        expect(images(card({ avatarImage: PNG, frameImage: PNG }))).toEqual([PNG, PNG]);
        expect(card({ avatarImage: PNG })).not.toContain('data-monogram');
        for (const avatarImage of [null, 'https://example.com/a.png', `${PNG}" onload="x`]) {
            const svg = card({ avatarImage, frameImage: avatarImage });
            expect(images(svg)).toEqual([]);
            expect(svg).toContain('data-monogram');
            expect(svg).not.toMatch(/example\.com|onload/);
        }
    });

    it('reads a photo through this page’s own address before the server’s public one', () => {
        const url = 'https://team.example/files/public/users/a/avatar.webp?v=2';
        expect(flexPhotoSources(url, 'https://team.example:8443')).toEqual(['https://team.example:8443/files/public/users/a/avatar.webp?v=2', url]);
        expect(flexPhotoSources(url, 'https://team.example')).toEqual([url]);
        // Someone else's picture is never looked for here.
        expect(flexPhotoSources('https://cdn.example/a.png', 'https://team.example')).toEqual(['https://cdn.example/a.png']);
        expect(flexPhotoSources('/files/a.png', 'https://team.example')).toEqual(['/files/a.png']);
        expect(flexPhotoSources('data:image/png;base64,AAAA', 'https://team.example')).toEqual(['data:image/png;base64,AAAA']);
        expect(flexPhotoSources('/files/a.png', null)).toEqual(['/files/a.png']);
    });

    it('keeps the tier ring unless a frame brings its own', () => {
        const ring = /<circle[^>]*r="62"/;
        expect(buildFlexCardSvg(cardFor(en))).toMatch(ring);
        expect(buildFlexCardSvg(cardFor(en, { frameImage: PNG }))).not.toMatch(ring);
        expect(buildFlexCardSvg(cardFor(en, { frameImage: PNG, tierRing: true }))).toMatch(ring);
    });

    it('names the purity figure in full and accents each tier in its own readable color', () => {
        for (const catalog of Object.values(CATALOGS)) {
            const svg = buildFlexCardSvg(cardFor(catalog));
            expect(textBoxes(svg).map((box) => box.id)).toContain(catalog.lmc.leaderboard.purityGaugeTitle);
            expect(svg).not.toContain('>CP<');
        }
        const lum = (hex: string) => {
            const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const ratio = (a: string, b: string) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
        const levels = [1, 2, 3, 4, 5];
        for (const ink of [FLEX_CARD_PALETTE.text, FLEX_CARD_PALETTE.muted, FLEX_CARD_PALETTE.flame, ...levels.flatMap((lv) => [flexCardAccent(lv).main, flexCardAccent(lv).hi])]) {
            for (const surface of [FLEX_CARD_PALETTE.bgTop, FLEX_CARD_PALETTE.bgBottom, FLEX_CARD_PALETTE.panel]) expect(ratio(ink, surface), `${ink} on ${surface}`).toBeGreaterThanOrEqual(4.5);
        }
        expect(new Set(levels.map((lv) => flexCardAccent(lv).main)).size).toBe(5);
        expect(flexCardAccent(Number.NaN)).toBe(flexCardAccent(1));
        expect(flexCardAccent(99)).toBe(flexCardAccent(5));
    });

    it('lets no field add markup or break the document', () => {
        const evil = `</text><script>alert('x')</script><image href="//e" onload="x"/>&\u0000\u0008\uD83D`;
        const svg = buildFlexCardSvg({
            name: evil, rankLabel: evil, totalPoints: evil, pointsUnit: evil, pointsCaption: evil, rankCaption: evil, tierLevel: 3, tierLabel: evil, streakValue: evil, streakCaption: evil, streakActive: true,
            split: cardFor(en).split.map((part) => ({ ...part, label: evil, value: evil })), purity: Number.NaN, purityLabel: evil,
            axes: Array.from({ length: 6 }, () => ({ label: evil, score: Number.POSITIVE_INFINITY })), medals: [{ label: evil, place: 1, image: evil }], archetype: evil, footer: evil,
            department: evil, title: evil, titleInk: { ink: evil, accent: evil }, titleIcon: evil, titleIconPosition: evil as 'left', monogram: evil, avatarImage: evil, frameImage: evil, bannerImage: evil,
        });
        const clean = buildFlexCardSvg({ ...cardFor(en), medals: [{ label: 'x', place: 1 }] });
        const tags = (markup: string) => [...markup.matchAll(/<\/?([a-zA-Z]+)/g)].map((match) => match[1]);
        expect(tags(svg)).toEqual(tags(clean));
        expect(svg).not.toMatch(/<(script|image)|\sonload="|NaN|Infinity|&(?!(amp|lt|gt|quot|apos);)/);
        expect(() => encodeURIComponent(svg)).not.toThrow();
        expect(escapeXml('a\u0000b\uDC00c<')).toBe('abc&lt;');
        expect(escapeXml('🔥 "&\'')).toBe('🔥 &quot;&amp;&apos;');
    });
});
