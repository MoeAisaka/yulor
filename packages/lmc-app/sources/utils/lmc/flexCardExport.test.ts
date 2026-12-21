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
import { buildFlexCardSvg, escapeXml, estimateTextWidth, fitText, FLEX_CARD_HEIGHT, FLEX_CARD_WIDTH, type FlexCardInput } from './flexCardExport';

const CATALOGS = { en, de, fr, es, ru, ja, 'zh-Hans': zhHans, 'zh-SG': zhSG, 'zh-TW': zhTW, 'zh-HK': zhHK, 'zh-MO': zhMO };

function cardFor(catalog: (typeof CATALOGS)[keyof typeof CATALOGS], patch: Partial<FlexCardInput> = {}): FlexCardInput {
    const c = catalog.lmc.leaderboard;
    const axes = [c.axisFocus, c.axisThroughput, c.axisReach, c.axisCrystals, c.axisPurity, c.axisInfluence];
    const longest = [...axes].sort((a, b) => b.length - a.length);
    return {
        name: 'Ada Lovelace', rankLabel: '#128', totalPoints: '1,234,567', pointsUnit: c.pointsUnit, tierLevel: 5, tierLabel: `LV.5 ${c.tierPractitioner}`,
        streakLabel: c.streakDays({ n: 365 }), purity: 1, purityLabel: c.purityGaugeTitle, axes: axes.map((label) => ({ label, score: 100 })),
        medals: ([1, 2, 3] as const).map((place) => ({ label: longest[place - 1], place })),
        archetype: c.archetypeEcosystemEvangelist, footer: c.flexFooter({ period: '2026-12-15 – 2026-12-21' }), ...patch,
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

/** The purity ring, the whole radar and each medal, as the boxes no other element may enter. */
function shapeBoxes(svg: string): { ring: Box; radar: Box; medals: Box[] } {
    const circles = [...svg.matchAll(/<circle[^>]*>/g)].map(([tag]) => {
        const r = Number(attr(tag, 'r')) + Number(attr(tag, 'stroke-width')) / 2;
        return { tag, id: 'circle', left: Number(attr(tag, 'cx')) - r, right: Number(attr(tag, 'cx')) + r, top: Number(attr(tag, 'cy')) - r, bottom: Number(attr(tag, 'cy')) + r };
    });
    const points = [...svg.matchAll(/<polygon points="([^"]*)"/g)].flatMap(([, list]) => list.split(' ').map((pair) => pair.split(',').map(Number)));
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    return {
        ring: { ...circles.find((c) => c.tag.includes('rotate(-90'))!, id: 'ring' },
        radar: { id: 'radar', left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) },
        medals: circles.filter((c) => /url\(#m[123]\)/.test(c.tag)).map((c, i) => ({ ...c, id: `medal ${i + 1}` })),
    };
}

const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** Every pair that collides; a figure inside its own ring or medal is meant to. */
function collisions(svg: string): string[] {
    const texts = textBoxes(svg).filter((box) => !/^LV\.\d+$/.test(box.id));
    const { ring, radar, medals } = shapeBoxes(svg);
    const all = [...texts, ring, radar, ...medals];
    return all.flatMap((a, i) => all.slice(i + 1).filter((b) => overlaps(a, b)
        && !(b === ring && /^\d+%$/.test(a.id)) && !(medals.includes(b as never) && /^[123]$/.test(a.id))).map((b) => `${a.id} × ${b.id}`));
}

describe('flex card geometry', () => {
    it.each(Object.entries(CATALOGS))('keeps every element apart and inside the frame in %s', (_code, catalog) => {
        for (const patch of [{}, { streakLabel: null }, { name: 'Maximiliane Oberschwarzwälder-Wolkenstein von und zu Hohenlohe' }, { name: '欧阳'.repeat(20), rankLabel: '#1234567' }]) {
            const svg = buildFlexCardSvg(cardFor(catalog, patch));
            expect(collisions(svg)).toEqual([]);
            for (const box of textBoxes(svg)) {
                expect(box.left, box.id).toBeGreaterThanOrEqual(24);
                expect(box.right, box.id).toBeLessThanOrEqual(FLEX_CARD_WIDTH - 24);
                expect(box.bottom, box.id).toBeLessThan(FLEX_CARD_HEIGHT - 24);
            }
        }
    });

    it('notices the collision this layout replaced', () => {
        const svg = buildFlexCardSvg(cardFor(zhHans));
        const { ring } = shapeBoxes(svg);
        const moved = svg.split(`cx="${(ring.left + ring.right) / 2}" cy="${(ring.top + ring.bottom) / 2}"`).join('cx="600" cy="620"');
        expect(collisions(moved).some((pair) => pair.includes('交互效能'))).toBe(true);
    });

    it('centres three equal columns above the radar and turns side labels outwards', () => {
        const svg = buildFlexCardSvg(cardFor(de));
        const { ring, radar } = shapeBoxes(svg);
        const tagOf = (text: string) => [...svg.matchAll(/(<text[^>]*>)([^<]*)<\/text>/g)].find((match) => match[2] === text)![1];
        const centre = FLEX_CARD_WIDTH / 2;
        expect((ring.left + ring.right) / 2).toBe(centre);
        expect((radar.left + radar.right) / 2).toBeCloseTo(centre, 0);
        expect(Number(attr(tagOf('#128'), 'x')) + Number(attr(tagOf('1,234,567'), 'x'))).toBe(2 * centre);
        expect(ring.bottom).toBeLessThan(radar.top);
        const c = de.lmc.leaderboard;
        // Radar labels come before the medals, which may repeat an axis name.
        expect([c.axisFocus, c.axisThroughput, c.axisReach, c.axisCrystals, c.axisPurity, c.axisInfluence].map((label) =>
            attr([...svg.matchAll(/(<text[^>]*>)([^<]*)<\/text>/g)].filter((match) => match[2] === label && attr(match[1], 'fill') === '#B9B2A0').at(-1)![1], 'text-anchor')))
            .toEqual(['middle', 'start', 'start', 'middle', 'end', 'end']);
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
    it('lets no field add markup or break the document', () => {
        const evil = `</text><script>alert('x')</script><image href="//e" onload="x"/>&\u0000\u0008\uD83D`;
        const svg = buildFlexCardSvg({
            name: evil, rankLabel: evil, totalPoints: evil, pointsUnit: evil, tierLevel: 3, tierLabel: evil, streakLabel: evil, purity: Number.NaN, purityLabel: evil,
            axes: Array.from({ length: 6 }, () => ({ label: evil, score: Number.POSITIVE_INFINITY })), medals: [{ label: evil, place: 1 }], archetype: evil, footer: evil,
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
