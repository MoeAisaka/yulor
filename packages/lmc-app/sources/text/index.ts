import { en, type Translations, type TranslationStructure } from './_default';
import { zhHans } from './translations/zh-Hans';
import { loadSettings } from '@/sync/persistence';
import { type SupportedLanguage, SUPPORTED_LANGUAGES, SUPPORTED_LANGUAGE_CODES, DEFAULT_LANGUAGE } from './_all';

/**
 * Extract all possible dot-notation keys from the nested translation object
 * E.g., 'common.cancel', 'settings.title', 'time.minutesAgo'
 */
type NestedKeys<T, Path extends string = ''> = T extends object
    ? {
        [K in keyof T]: K extends string
        ? T[K] extends string | ((...args: any[]) => string)
        ? Path extends ''
        ? K
        : `${Path}.${K}`
        : NestedKeys<T[K], Path extends '' ? K : `${Path}.${K}`>
        : never
    }[keyof T]
    : never;

/**
 * Get the value type at a specific dot-notation path
 */
type GetValue<T, Path> = Path extends `${infer Key}.${infer Rest}`
    ? Key extends keyof T
    ? GetValue<T[Key], Rest>
    : never
    : Path extends keyof T
    ? T[Path]
    : never;

/**
 * Extract parameter type from a translation value
 * - If it's a function: extract the first parameter type
 * - If it's a string: return void (no parameters needed)
 */
type GetParams<V> =
    V extends (params: infer P) => string
    ? P
    : V extends string
    ? void
    : never;

/**
 * All valid translation keys
 */
export type TranslationKey = NestedKeys<Translations>;

/**
 * Get the parameter type for a specific translation key
 */
export type TranslationParams<K extends TranslationKey> = GetParams<GetValue<Translations, K>>;

/**
 * Re-export language types and configuration
 */
export type { SupportedLanguage } from './_all';
export { SUPPORTED_LANGUAGES, SUPPORTED_LANGUAGE_CODES, DEFAULT_LANGUAGE, getLanguageNativeName, getLanguageEnglishName } from './_all';

/**
 * Keep default English and Simplified Chinese eager in the initial bundle so
 * primary visits render synchronously with zero flash, and lazy-load the other
 * 9 locale bundles on demand to cut ~1.7MB raw JS from the initial web bundle.
 */
const loadedTranslations: Partial<Record<SupportedLanguage, TranslationStructure>> = {
    en,
    'zh-Hans': zhHans,
};

const lazyLocaleLoaders: Partial<Record<SupportedLanguage, () => Promise<TranslationStructure>>> = {
    'zh-SG': () => import('./translations/zh-SG').then((m) => m.zhSG),
    'zh-TW': () => import('./translations/zh-TW').then((m) => m.zhTW),
    'zh-HK': () => import('./translations/zh-HK').then((m) => m.zhHK),
    'zh-MO': () => import('./translations/zh-MO').then((m) => m.zhMO),
    ja: () => import('./translations/ja').then((m) => m.ja),
    fr: () => import('./translations/fr').then((m) => m.fr),
    de: () => import('./translations/de').then((m) => m.de),
    es: () => import('./translations/es').then((m) => m.es),
    ru: () => import('./translations/ru').then((m) => m.ru),
};

const pendingLocaleLoads = new Map<SupportedLanguage, Promise<TranslationStructure>>();
const localeListeners = new Set<() => void>();

function notifyLocaleLoaded(): void {
    for (const listener of localeListeners) {
        try {
            listener();
        } catch {
            // Keep sibling listeners isolated.
        }
    }
}

export function subscribeLanguageLoaded(listener: () => void): () => void {
    localeListeners.add(listener);
    return () => {
        localeListeners.delete(listener);
    };
}

function resolveFallbackTranslations(lang: SupportedLanguage): TranslationStructure {
    if (lang.startsWith('zh')) {
        return zhHans;
    }
    return en;
}

export async function ensureLanguageLoaded(language?: string | null): Promise<SupportedLanguage> {
    const target: SupportedLanguage = (
        typeof language === 'string' && language in SUPPORTED_LANGUAGES
            ? (language as SupportedLanguage)
            : syncCurrentLanguage()
    );
    if (loadedTranslations[target]) {
        return target;
    }
    const loader = lazyLocaleLoaders[target];
    if (!loader) {
        return target;
    }
    let pending = pendingLocaleLoads.get(target);
    if (!pending) {
        pending = loader()
            .then((bundle) => {
                loadedTranslations[target] = bundle;
                pendingLocaleLoads.delete(target);
                notifyLocaleLoaded();
                return bundle;
            })
            .catch((error) => {
                pendingLocaleLoads.delete(target);
                console.warn(`[i18n] Failed to lazy-load locale ${target}:`, error);
                return resolveFallbackTranslations(target);
            });
        pendingLocaleLoads.set(target, pending);
    }
    await pending;
    return target;
}

//
// Resolve language (re-synced automatically when account persistence switches or settings save)
//

let currentLanguage: SupportedLanguage = DEFAULT_LANGUAGE;
let syncedSettingsRevision = -1;

function syncCurrentLanguage(logBoot = false): SupportedLanguage {
    const rev = (loadSettings as { revision?: number }).revision ?? 0;
    if (!logBoot && rev === syncedSettingsRevision) {
        return currentLanguage;
    }
    syncedSettingsRevision = rev;
    const settings = loadSettings();
    const pref = settings?.settings?.preferredLanguage;
    // Deliberately no device-locale detection: a freshly deployed center serves
    // English until someone chooses otherwise, so an operator setting it up sees
    // the same screens as the documentation.
    const next: SupportedLanguage = pref && pref in SUPPORTED_LANGUAGES
        ? (pref as SupportedLanguage)
        : DEFAULT_LANGUAGE;
    const changed = next !== currentLanguage;
    currentLanguage = next;
    if (!loadedTranslations[next] && lazyLocaleLoaders[next]) {
        void ensureLanguageLoaded(next);
    }
    if (logBoot) {
        if (pref && pref in SUPPORTED_LANGUAGES) {
            console.log(`[i18n] Using preferred language: ${currentLanguage}`);
        } else {
            console.log(`[i18n] No preference stored; using ${DEFAULT_LANGUAGE}`);
        }
        console.log(`[i18n] Final language: ${currentLanguage}`);
    }
    if ((logBoot || changed) && typeof document !== 'undefined' && document.documentElement) {
        document.documentElement.lang = SUPPORTED_LANGUAGES[currentLanguage].htmlLang;
    }
    return currentLanguage;
}

syncCurrentLanguage(true);

/**
 * Main translation function with strict typing
 * 
 * @param key - Dot-notation key for the translation (e.g., 'common.cancel', 'time.minutesAgo')
 * @param params - Object parameters required by the translation function (if any)
 * @returns Translated string
 * 
 * @example
 * // Simple constants (no parameters)
 * t('common.cancel')                    // "Cancel" or "Отмена"
 * t('settings.title')                   // "Settings" or "Настройки"
 * 
 * // Functions with required object parameters
 * t('common.welcome', { name: 'Steve' })           // "Welcome, Steve!" or "Добро пожаловать, Steve!"
 * t('errors.fieldError', { field: 'Email', reason: 'Invalid' })
 * 
 * // Complex parameters
 * t('sessionInfo.agentState')           // "Agent State" or "Состояние агента"
 */
export function t<K extends TranslationKey>(
    key: K,
    ...args: GetParams<GetValue<Translations, K>> extends void
        ? []
        : [GetParams<GetValue<Translations, K>>]
): string {
    try {
        // Get current language translations (falling back gracefully during ~30ms lazy chunk load)
        const activeLanguage = syncCurrentLanguage();
        const currentTranslations = loadedTranslations[activeLanguage] ?? resolveFallbackTranslations(activeLanguage);

        // Navigate to the value using dot notation
        const keys = key.split('.');
        let value: any = currentTranslations;

        for (const k of keys) {
            value = value[k];
            if (value === undefined) {
                console.warn(`Translation missing: ${key}`);
                return key;
            }
        }

        // If it's a function, call it with the provided parameters
        if (typeof value === 'function') {
            const params = args[0];
            return value(params);
        }

        // If it's a string constant, return it directly
        if (typeof value === 'string') {
            return value;
        }

        // Fallback for unexpected types
        console.warn(`Invalid translation value type for key: ${key}`);
        return key;
    } catch (error) {
        console.error(`Translation error for key: ${key}`, error);
        return key;
    }
}

/**
 * Get the currently active language
 * Useful for debugging and language-aware components
 */
export function getCurrentLanguage(): SupportedLanguage {
    return syncCurrentLanguage();
}

/**
 * BCP 47 locale tag matching the active UI language for Date/Intl formatting
 */
export function getDateLocale(): string {
    return SUPPORTED_LANGUAGES[syncCurrentLanguage()].dateLocale;
}

/**
 * True when the language code is Simplified or Traditional Chinese
 * (`zh-Hans`, `zh-SG`, `zh-TW`, `zh-HK`, `zh-MO`, or any `zh-*` variant).
 */
export function isChineseLanguage(language: string | null | undefined = getCurrentLanguage()): boolean {
    return typeof language === 'string' && /^zh(?:[-_]|$)/i.test(language.trim());
}
