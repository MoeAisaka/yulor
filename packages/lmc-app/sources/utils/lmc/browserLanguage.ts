import type { SupportedLanguage } from '@/text/_all';

const BASE_LANGUAGES: ReadonlySet<string> = new Set(['ja', 'fr', 'de', 'es', 'ru']);

function mapTag(raw: string): SupportedLanguage | 'en' | null {
    const tag = raw.trim().toLowerCase().replace(/_/g, '-');
    if (!tag) return null;
    const [base, ...rest] = tag.split('-');
    if (base === 'en') return 'en';
    if (base === 'zh') {
        if (rest.includes('hk')) return 'zh-HK';
        if (rest.includes('mo')) return 'zh-MO';
        if (rest.includes('tw') || rest.includes('hant')) return 'zh-TW';
        if (rest.includes('sg')) return 'zh-SG';
        return 'zh-Hans';
    }
    return BASE_LANGUAGES.has(base) ? (base as SupportedLanguage) : null;
}

/**
 * Picks a supported non-English UI language from the browser's ordered language list.
 * The first recognised entry decides: an English-first list keeps the default (returns null),
 * and unsupported entries are skipped.
 */
export function detectBrowserLanguage(languages: readonly string[] | null | undefined): SupportedLanguage | null {
    if (!languages) return null;
    for (const raw of languages) {
        if (typeof raw !== 'string') continue;
        const mapped = mapTag(raw);
        if (mapped === null) continue;
        return mapped === 'en' ? null : mapped;
    }
    return null;
}

/** Reads `navigator.languages` / `navigator.language` when a browser-like navigator exists. */
export function readNavigatorLanguages(): string[] {
    if (typeof navigator === 'undefined' || !navigator) return [];
    const list = Array.isArray(navigator.languages) ? [...navigator.languages] : [];
    if (typeof navigator.language === 'string' && navigator.language) list.push(navigator.language);
    return list;
}
