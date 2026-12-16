import { afterEach, describe, expect, it, vi } from 'vitest';
import { PENDING_APPROVAL_COPY } from './pendingApprovalCopy';
import { detectBrowserLanguage, readNavigatorLanguages } from './browserLanguage';

afterEach(() => vi.unstubAllGlobals());

describe('detectBrowserLanguage', () => {
    it.each([
        [['zh'], 'zh-Hans'],
        [['zh-CN'], 'zh-Hans'],
        [['zh-Hans-CN'], 'zh-Hans'],
        [['zh-Hant'], 'zh-TW'],
        [['zh-Hant-TW'], 'zh-TW'],
        [['zh_TW'], 'zh-TW'],
        [['zh-HK'], 'zh-HK'],
        [['zh-Hant-HK'], 'zh-HK'],
        [['zh-MO'], 'zh-MO'],
        [['zh-SG'], 'zh-SG'],
        [['ja'], 'ja'],
        [['FR-ca'], 'fr'],
        [['it', 'de-AT'], 'de'],
    ])('%j -> %s', (languages, expected) => {
        expect(detectBrowserLanguage(languages)).toBe(expected);
    });

    it('keeps the default when English comes first, nothing matches, or the list is empty', () => {
        expect(detectBrowserLanguage(['en-US', 'zh-CN'])).toBeNull();
        expect(detectBrowserLanguage(['it', 'pt-BR'])).toBeNull();
        expect(detectBrowserLanguage([])).toBeNull();
        expect(detectBrowserLanguage(null)).toBeNull();
        expect(detectBrowserLanguage(['', '   '])).toBeNull();
    });
});

describe('readNavigatorLanguages', () => {
    it('merges the language list with the primary language and tolerates a missing navigator', () => {
        vi.stubGlobal('navigator', { languages: ['zh-CN', 'en'], language: 'zh-CN' });
        expect(readNavigatorLanguages()).toEqual(['zh-CN', 'en', 'zh-CN']);
        vi.stubGlobal('navigator', { language: 'ja' });
        expect(readNavigatorLanguages()).toEqual(['ja']);
        vi.stubGlobal('navigator', undefined);
        expect(readNavigatorLanguages()).toEqual([]);
    });
});

describe('PENDING_APPROVAL_COPY', () => {
    it('fills every field for every supported language', () => {
        for (const [code, copy] of Object.entries(PENDING_APPROVAL_COPY)) {
            for (const [key, value] of Object.entries(copy)) {
                expect(value.trim().length, `${code}.${key}`).toBeGreaterThan(0);
            }
        }
    });

    it('keeps the English copy free of CJK characters', () => {
        for (const value of Object.values(PENDING_APPROVAL_COPY.en)) {
            expect(value).not.toMatch(/[㐀-鿿぀-ヿ]/);
        }
    });
});
