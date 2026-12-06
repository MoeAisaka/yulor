import { getCurrentLanguage } from '@/text';
import { ChangelogData, ChangelogEntry } from './types';

const EMPTY_CHANGELOG: ChangelogData = { entries: [], latestTitle: '' };

let changelogDataZh: ChangelogData | null = null;
let changelogDataEn: ChangelogData | null = null;
let loadingZh: Promise<ChangelogData> | null = null;
let loadingEn: Promise<ChangelogData> | null = null;

function isZhActive(): boolean {
    return getCurrentLanguage().startsWith('zh');
}

function unwrapJsonModule(mod: unknown): ChangelogData {
    const candidate = (mod && typeof mod === 'object' && 'default' in mod ? (mod as { default: unknown }).default : mod) as Partial<ChangelogData> | null | undefined;
    if (candidate && Array.isArray(candidate.entries) && typeof candidate.latestTitle === 'string') {
        return { entries: candidate.entries, latestTitle: candidate.latestTitle };
    }
    return EMPTY_CHANGELOG;
}

/**
 * Lazily load the active locale's changelog JSON chunk (~140–260KB) so the
 * full release history stays out of the initial web entry bundle.
 */
export async function loadChangelogData(): Promise<ChangelogData> {
    if (isZhActive()) {
        if (changelogDataZh) return changelogDataZh;
        if (!loadingZh) {
            loadingZh = import('./changelog.json')
                .then((mod) => {
                    changelogDataZh = unwrapJsonModule(mod);
                    return changelogDataZh;
                })
                .catch((error) => {
                    console.warn('Changelog (zh) failed to load, returning empty changelog', error);
                    loadingZh = null;
                    return EMPTY_CHANGELOG;
                });
        }
        return loadingZh;
    }

    if (changelogDataEn) return changelogDataEn;
    if (!loadingEn) {
        loadingEn = import('./changelog.en.json')
            .then((mod) => {
                changelogDataEn = unwrapJsonModule(mod);
                return changelogDataEn;
            })
            .catch((error) => {
                console.warn('Changelog (en) failed to load, returning empty changelog', error);
                loadingEn = null;
                return EMPTY_CHANGELOG;
            });
    }
    return loadingEn;
}

export async function loadChangelogEntries(): Promise<ChangelogEntry[]> {
    return (await loadChangelogData()).entries;
}

export async function loadLatestTitle(): Promise<string> {
    return (await loadChangelogData()).latestTitle;
}

/** Synchronous cache accessor (returns empty until `loadChangelogData` resolves). */
export function getChangelogData(): ChangelogData {
    return (isZhActive() ? changelogDataZh : changelogDataEn) ?? EMPTY_CHANGELOG;
}

export function getChangelogEntries(): ChangelogEntry[] {
    return getChangelogData().entries;
}

export function getLatestTitle(): string {
    return getChangelogData().latestTitle;
}
