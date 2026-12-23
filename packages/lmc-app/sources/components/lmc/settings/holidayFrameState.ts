import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { useProfile, useSettingMutable } from '@/sync/storage';
import { getAvatarUrl, getDisplayName } from '@/sync/profile';
import { useYulorTier } from '@/sync/useYulorTier';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import {
    getSeasonalSkinPreference,
    normalizeSeasonalSkinPreference,
    parseHolidayOverride,
    resolveSeasonalSkin,
    setSeasonalSkinPreference,
    useSeasonalSkin,
    type SeasonalSkin,
    type SeasonalSkinPreference,
} from '@/utils/lmc/seasonalSkin';
import { lmcColors } from '../lmcColors';
import type { HolidayOverride } from './holidayFrameCopy';

/**
 * Whether the address, not the setting, decides what this page shows. The skin
 * store keeps a `?holiday=` it was opened with after navigation drops the query,
 * so a live skin the setting cannot explain counts as well.
 */
export function detectHolidayOverride(live: SeasonalSkin | null, now: Date): HolidayOverride {
    const search = (globalThis as { location?: { search?: unknown } }).location?.search;
    const inAddress = parseHolidayOverride(typeof search === 'string' ? search : null) !== undefined;
    return inAddress || live !== resolveSeasonalSkin(now, null, getSeasonalSkinPreference()) ? { skin: live } : null;
}

/** The saved choice, what is on screen right now, and a setter that updates both in the same frame. */
export function useHolidayFrames() {
    const [saved, save] = useSettingMutable('seasonalSkinPreference');
    const live = useSeasonalSkin();
    const preference = normalizeSeasonalSkinPreference(saved);
    const select = React.useCallback((next: SeasonalSkinPreference) => {
        save(next);
        // The sidebar avatar and logo follow this store; do not wait for the settings round trip.
        setSeasonalSkinPreference(next);
    }, [save]);
    return { preference, live, select };
}

/** The signed-in person's avatar as the sidebar draws it. */
export function useOwnTierAvatar() {
    const { theme } = useUnistyles();
    const profile = useProfile();
    const account = useCurrentLmcAccount();
    const tier = useYulorTier();
    const name = getDisplayName(profile) || account.username || 'Yulor';
    return {
        avatarUrl: getAvatarUrl(profile),
        fallbackInitial: name.trim().charAt(0).toUpperCase(),
        fallbackBg: lmcColors(theme).brand,
        tier: tier.loaded ? tier.summary.tier : null,
    };
}
