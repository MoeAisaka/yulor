import { describe, expect, it } from 'vitest';
import { getV280CopyB, V280_COPY_B } from './v280CopyB';

const ALL_LOCALES = ['zh-Hans', 'zh-SG', 'zh-TW', 'zh-HK', 'zh-MO', 'en', 'ja', 'de', 'es', 'fr', 'ru'] as const;
const NON_CJK_LOCALES = ['en', 'de', 'es', 'fr', 'ru'] as const;
const CJK = /[⺀-⿿　-〿぀-ヿ㐀-䶿一-鿿豈-﫿＀-￯]/;
const EMOJI = /\p{Extended_Pictographic}/u;

/** Every string the copy can produce, keyed by dotted path. */
function flatten(value: unknown, prefix = '', out: Record<string, string> = {}): Record<string, string> {
    if (typeof value === 'string') {
        out[prefix] = value;
    } else if (typeof value === 'function') {
        const fn = value as (...args: unknown[]) => string;
        out[`${prefix}:one`] = fn(1, 1);
        out[`${prefix}:many`] = fn(7, 7);
    } else if (value && typeof value === 'object') {
        for (const [key, child] of Object.entries(value)) flatten(child, prefix ? `${prefix}.${key}` : key, out);
    }
    return out;
}

describe('v280CopyB', () => {
    it('ships all 11 app locales with the same keys and no blank strings', () => {
        expect(Object.keys(V280_COPY_B).sort()).toEqual([...ALL_LOCALES].sort());
        const expected = Object.keys(flatten(V280_COPY_B.en)).sort();
        for (const locale of ALL_LOCALES) {
            const strings = flatten(V280_COPY_B[locale]);
            expect(Object.keys(strings).sort(), locale).toEqual(expected);
            for (const [key, text] of Object.entries(strings)) {
                expect(text.trim(), `${locale} ${key}`).not.toBe('');
                expect(EMOJI.test(text), `${locale} ${key}`).toBe(false);
            }
        }
    });

    it('keeps CJK characters out of the Latin and Cyrillic locales', () => {
        for (const locale of NON_CJK_LOCALES) {
            for (const [key, text] of Object.entries(flatten(V280_COPY_B[locale]))) {
                expect(CJK.test(text), `${locale} ${key}: ${text}`).toBe(false);
            }
        }
    });

    it('maps zh-Hant to Traditional Chinese and unknown languages to English', () => {
        expect(getV280CopyB('zh-Hant')).toBe(V280_COPY_B['zh-TW']);
        expect(getV280CopyB('xx')).toBe(V280_COPY_B.en);
        expect(getV280CopyB('ja').stage.tabFiles).toBe('ファイル');
    });
});
