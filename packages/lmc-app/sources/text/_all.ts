/**
 * Centralized language configuration for the Yulor app
 * This file contains all supported languages, their metadata, and configuration
 *
 * When adding a new language:
 * 1. Add the language code to the SupportedLanguage type
 * 2. Add the language metadata to SUPPORTED_LANGUAGES
 * 3. Create a new translation file in translations/[code].ts
 * 4. Import and add the translation to the translations object in index.ts
 */

/**
 * Supported language codes
 */
export type SupportedLanguage =
    | 'en'
    | 'zh-Hans'
    | 'zh-SG'
    | 'zh-TW'
    | 'zh-HK'
    | 'zh-MO'
    | 'ja'
    | 'fr'
    | 'de'
    | 'es'
    | 'ru';

/**
 * Language metadata interface
 */
export interface LanguageInfo {
    code: SupportedLanguage;
    nativeName: string;
    englishName: string;
    htmlLang: string;
    dateLocale: string;
}

/**
 * All supported languages with their native and English names
 */
export const SUPPORTED_LANGUAGES: Record<SupportedLanguage, LanguageInfo> = {
    en: {
        code: 'en',
        nativeName: 'English',
        englishName: 'English',
        htmlLang: 'en',
        dateLocale: 'en-US',
    },
    'zh-Hans': {
        code: 'zh-Hans',
        nativeName: '简体中文',
        englishName: 'Chinese (Simplified)',
        htmlLang: 'zh-CN',
        dateLocale: 'zh-CN',
    },
    'zh-SG': {
        code: 'zh-SG',
        nativeName: '简体中文（新加坡）',
        englishName: 'Chinese (Singapore)',
        htmlLang: 'zh-SG',
        dateLocale: 'zh-SG',
    },
    'zh-TW': {
        code: 'zh-TW',
        nativeName: '繁體中文（台灣）',
        englishName: 'Chinese (Taiwan)',
        htmlLang: 'zh-TW',
        dateLocale: 'zh-TW',
    },
    'zh-HK': {
        code: 'zh-HK',
        nativeName: '繁體中文（香港）',
        englishName: 'Chinese (Hong Kong)',
        htmlLang: 'zh-HK',
        dateLocale: 'zh-HK',
    },
    'zh-MO': {
        code: 'zh-MO',
        nativeName: '繁體中文（澳門）',
        englishName: 'Chinese (Macau)',
        htmlLang: 'zh-MO',
        dateLocale: 'zh-MO',
    },
    ja: {
        code: 'ja',
        nativeName: '日本語',
        englishName: 'Japanese',
        htmlLang: 'ja',
        dateLocale: 'ja-JP',
    },
    fr: {
        code: 'fr',
        nativeName: 'Français',
        englishName: 'French',
        htmlLang: 'fr',
        dateLocale: 'fr-FR',
    },
    de: {
        code: 'de',
        nativeName: 'Deutsch',
        englishName: 'German',
        htmlLang: 'de',
        dateLocale: 'de-DE',
    },
    es: {
        code: 'es',
        nativeName: 'Español',
        englishName: 'Spanish',
        htmlLang: 'es',
        dateLocale: 'es-ES',
    },
    ru: {
        code: 'ru',
        nativeName: 'Русский',
        englishName: 'Russian',
        htmlLang: 'ru',
        dateLocale: 'ru-RU',
    },
} as const;

/**
 * Helper to get language native name by code
 */
export function getLanguageNativeName(code: SupportedLanguage): string {
    return SUPPORTED_LANGUAGES[code].nativeName;
}

/**
 * Helper to get language English name by code
 */
export function getLanguageEnglishName(code: SupportedLanguage): string {
    return SUPPORTED_LANGUAGES[code].englishName;
}

/**
 * Array of all supported language codes
 */
export const SUPPORTED_LANGUAGE_CODES: SupportedLanguage[] = Object.keys(SUPPORTED_LANGUAGES) as SupportedLanguage[];

/**
 * Default language code
 */
export const DEFAULT_LANGUAGE: SupportedLanguage = 'en';
