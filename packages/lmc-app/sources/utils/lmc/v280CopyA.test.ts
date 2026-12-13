import { describe, it, expect } from 'vitest';
import { V280_COPY_A, formatCompactDuration, getV280CopyA, type V280CopyA } from './v280CopyA';

const LOCALES = ['zh-Hans', 'zh-TW', 'zh-HK', 'zh-MO', 'zh-SG', 'en', 'ja', 'de', 'es', 'fr', 'ru'] as const;
const LATIN = ['en', 'de', 'es', 'fr', 'ru'] as const;
const CJK = /[぀-ヿ㐀-鿿豈-﫿＀-￯]/;
const EMOJI = /\p{Extended_Pictographic}/u;

function strings(copy: V280CopyA): string[] {
    const out: string[] = [];
    const walk = (value: unknown) => {
        if (typeof value === 'string') out.push(value);
        else if (typeof value === 'function') {
            out.push(String((value as (...args: unknown[]) => unknown)(1)), String((value as (...args: unknown[]) => unknown)(3)));
        } else if (value && typeof value === 'object') Object.values(value).forEach(walk);
    };
    walk(copy);
    return out;
}

describe('v280CopyA', () => {
    it('covers all 11 locales with non-empty strings and no emojis', () => {
        expect(Object.keys(V280_COPY_A).sort()).toEqual([...LOCALES].sort());
        for (const locale of LOCALES) {
            const list = strings(getV280CopyA(locale));
            expect(list.length).toBeGreaterThan(40);
            for (const value of list) {
                expect(value.trim().length, `${locale}: empty`).toBeGreaterThan(0);
                expect(EMOJI.test(value), `${locale}: ${value}`).toBe(false);
            }
        }
    });

    it('keeps Latin and Cyrillic locales free of CJK characters', () => {
        for (const locale of LATIN) {
            for (const value of strings(getV280CopyA(locale))) expect(CJK.test(value), `${locale}: ${value}`).toBe(false);
        }
    });

    it('uses Chinese copy for Chinese locales', () => {
        for (const locale of ['zh-Hans', 'zh-SG', 'zh-TW', 'zh-HK', 'zh-MO'] as const) {
            expect(CJK.test(getV280CopyA(locale).welcome.title)).toBe(true);
        }
        expect(getV280CopyA('zh-TW').miniApps.save).not.toBe(getV280CopyA('zh-Hans').miniApps.save);
    });

    it('formats compact durations', () => {
        expect(formatCompactDuration(4_400)).toBe('4s');
        expect(formatCompactDuration(192_000)).toBe('3m 12s');
        expect(formatCompactDuration(3_840_000)).toBe('1h 4m');
        expect(formatCompactDuration(-5)).toBe('0s');
    });
});
