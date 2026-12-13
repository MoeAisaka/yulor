import { describe, it, expect } from 'vitest';
import { V290_COPY, getV290Copy, type V290Copy } from './v290Copy';

const LOCALES = ['zh-Hans', 'zh-TW', 'zh-HK', 'zh-MO', 'zh-SG', 'en', 'ja', 'de', 'es', 'fr', 'ru'] as const;
const LATIN = ['en', 'de', 'es', 'fr', 'ru'] as const;
const CJK = /[぀-ヿ㐀-鿿豈-﫿＀-￯　-〿]/;
const EMOJI = /\p{Extended_Pictographic}/u;

function strings(copy: V290Copy): string[] {
    const out: string[] = [];
    const walk = (value: unknown) => {
        if (typeof value === 'string') out.push(value);
        else if (typeof value === 'function') {
            const fn = value as (...args: unknown[]) => unknown;
            out.push(String(fn(1, 2)), String(fn(3, 4)));
        } else if (value && typeof value === 'object') Object.values(value).forEach(walk);
    };
    walk(copy);
    return out;
}

function keys(value: unknown, prefix = ''): string[] {
    if (!value || typeof value !== 'object') return [prefix];
    return Object.entries(value).flatMap(([key, child]) => keys(child, `${prefix}.${key}`));
}

describe('v290Copy', () => {
    it('covers all 11 locales with the same non-empty strings and no emojis', () => {
        expect(Object.keys(V290_COPY).sort()).toEqual([...LOCALES].sort());
        const expected = keys(V290_COPY.en).sort();
        for (const locale of LOCALES) {
            const copy = getV290Copy(locale);
            expect(keys(copy).sort(), locale).toEqual(expected);
            const list = strings(copy);
            expect(list.length).toBeGreaterThan(50);
            for (const value of list) {
                expect(value.trim().length, `${locale}: empty`).toBeGreaterThan(0);
                expect(EMOJI.test(value), `${locale}: ${value}`).toBe(false);
            }
        }
    });

    it('keeps Latin and Cyrillic locales free of CJK characters', () => {
        for (const locale of LATIN) {
            for (const value of strings(getV290Copy(locale))) expect(CJK.test(value), `${locale}: ${value}`).toBe(false);
        }
    });

    it('uses the agreed labels and resolves aliases', () => {
        expect(getV290Copy('zh-Hans').picker.title).toBe('动态算力集群 · 自动均衡');
        expect(getV290Copy('en').picker.title).toBe('Compute Cluster · Auto');
        expect(getV290Copy('zh-Hans').mode).toMatchObject({ pinned: '固定机器', cluster: '动态集群', badge: '动态集群' });
        expect(getV290Copy('en').mode.badge).toBe('Cluster');
        expect(getV290Copy('zh-Hant')).toBe(getV290Copy('zh-TW'));
        expect(getV290Copy('xx')).toBe(getV290Copy('en'));
    });
});
