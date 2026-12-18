/**
 * Seasonal auto-skins, each three days in local time: Christmas (Dec 24–26) and
 * New Year's Day (Dec 31 – Jan 2).
 *
 * - `resolveSeasonalSkin` is pure: it reads only the given local date and an optional
 *   Web query string (`?holiday=christmas` / `?holiday=newyear` previews a skin any day,
 *   `?holiday=off` hides it).
 * - `useSeasonalSkin` shares one timer aimed at the next switch (Dec 24 on, Dec 27 off,
 *   Dec 31 on, Jan 3 off, all at local midnight) across every subscriber, so open sessions change without a reload. The timer is armed
 *   only when that switch is under 73 hours away (re-checked whenever a subscriber mounts and on
 *   Web focus / visibility return); every render also reads the live date. A far-off timer
 *   would otherwise let fake-timer tests (`runAllTimers`) jump the clock by weeks.
 * - `CHRISTMAS_SKIN_PALETTE` / `NEW_YEAR_SKIN_PALETTE` hold every festive color, so components
 *   never add raw hex.
 */
import * as React from 'react';

export type SeasonalSkin = 'christmas' | 'newyear';

const HOLIDAY_PARAM = /(?:^|[?&])holiday=([^&#]*)/i;

/** Reads the `holiday` query override: a skin, `'off'`, or `undefined` when absent/unknown. */
export function parseHolidayOverride(webSearch?: string | null): SeasonalSkin | 'off' | undefined {
    if (!webSearch) return undefined;
    const match = HOLIDAY_PARAM.exec(webSearch);
    if (!match) return undefined;
    let value = match[1] ?? '';
    try {
        value = decodeURIComponent(value);
    } catch {
        // keep the raw value
    }
    value = value.trim().toLowerCase();
    if (value === 'christmas' || value === 'xmas') return 'christmas';
    if (value === 'newyear' || value === 'new-year' || value === 'ny') return 'newyear';
    if (value === 'off' || value === 'none' || value === '0') return 'off';
    return undefined;
}

export function resolveSeasonalSkin(now: Date = new Date(), webSearch?: string | null): SeasonalSkin | null {
    const override = parseHolidayOverride(webSearch);
    if (override === 'off') return null;
    if (override) return override;
    const month = now.getMonth();
    const day = now.getDate();
    if (month === 11 && day >= 24 && day <= 26) return 'christmas';
    if ((month === 11 && day === 31) || (month === 0 && day >= 1 && day <= 2)) return 'newyear';
    return null;
}

/** "Happy 2027!" from Dec 2026 through Jan 10 2027: the year being welcomed. */
export function resolveNewYearGreeting(now: Date = new Date()): string {
    const year = now.getFullYear();
    const welcomed = now.getMonth() === 0 && now.getDate() <= 10 ? year : year + 1;
    return `Happy ${welcomed}!`;
}

/** Largest delay `setTimeout` accepts before it overflows a signed 32-bit int and fires at once. */
export const MAX_TIMER_DELAY_MS = 2_147_483_647;

/** Local-midnight season boundaries as [month, day]: Christmas on/off, then New Year on/off (Jan 3). */
const SEASON_BOUNDARIES: ReadonlyArray<readonly [number, number]> = [[11, 24], [11, 27], [11, 31], [0, 3]];

/**
 * Next local midnight at which a calendar skin turns on or off: Dec 24 (Christmas on),
 * Dec 27 (off), Dec 31 (New Year on) or Jan 3 of the following year (off).
 */
export function nextSeasonalSwitch(now: Date = new Date()): Date | null {
    const t = now.getTime();
    if (!Number.isFinite(t)) return null;
    const year = now.getFullYear();
    let next: Date | null = null;
    for (const y of [year, year + 1]) {
        for (const [month, day] of SEASON_BOUNDARIES) {
            const at = new Date(y, month, day, 0, 0, 0, 0);
            if (at.getTime() > t && (!next || at.getTime() < next.getTime())) next = at;
        }
    }
    return next;
}

/**
 * Delay until just after the next seasonal switch, or `null` when it is further away than a
 * `setTimeout` can safely wait (the delay would overflow and fire immediately).
 */
export function msUntilNextSeasonalSwitch(now: Date = new Date()): number | null {
    const next = nextSeasonalSwitch(now);
    if (!next) return null;
    const delay = Math.max(1_000, Math.round(next.getTime() - now.getTime() + 250));
    return delay <= MAX_TIMER_DELAY_MS ? delay : null;
}

/**
 * Web query override that survives in-app navigation: once a page was opened with
 * `?holiday=…`, later route changes that drop the query keep the same preview.
 */
let stickyHolidaySearch: string | null = null;

function readWebSearch(): string | null {
    const loc = (globalThis as { location?: { search?: unknown } }).location;
    const search = typeof loc?.search === 'string' ? loc.search : null;
    if (search && parseHolidayOverride(search) !== undefined) {
        stickyHolidaySearch = search;
        return search;
    }
    return stickyHolidaySearch;
}

/** Arm the switch timer only this close to a season boundary (covers each whole 72h season). */
export const SEASONAL_TIMER_ARM_WINDOW_MS = 73 * 3600_000;

const listeners = new Set<() => void>();
let switchTimer: ReturnType<typeof setTimeout> | null = null;
let detachWake: (() => void) | null = null;

function notifyAll() {
    for (const listener of Array.from(listeners)) listener();
}

function clearSwitchTimer() {
    if (switchTimer != null) {
        clearTimeout(switchTimer);
        switchTimer = null;
    }
}

function scheduleSwitch() {
    clearSwitchTimer();
    const delay = msUntilNextSeasonalSwitch(new Date());
    if (delay == null || delay > SEASONAL_TIMER_ARM_WINDOW_MS) return;
    switchTimer = setTimeout(() => {
        switchTimer = null;
        notifyAll();
        if (listeners.size > 0) scheduleSwitch();
    }, delay);
}

/** Web: a tab woken from sleep or brought back to the front re-checks the date at once. */
function attachWake(): (() => void) | null {
    const win = globalThis as {
        addEventListener?: (type: string, fn: () => void) => void;
        removeEventListener?: (type: string, fn: () => void) => void;
        document?: {
            visibilityState?: string;
            addEventListener?: (type: string, fn: () => void) => void;
            removeEventListener?: (type: string, fn: () => void) => void;
        };
    };
    if (typeof win.addEventListener !== 'function' || typeof win.removeEventListener !== 'function' || !win.document) return null;
    const doc = win.document;
    const onWake = () => {
        if (doc.visibilityState === 'hidden') return;
        notifyAll();
        scheduleSwitch();
    };
    win.addEventListener('focus', onWake);
    doc.addEventListener?.('visibilitychange', onWake);
    return () => {
        win.removeEventListener?.('focus', onWake);
        doc.removeEventListener?.('visibilitychange', onWake);
    };
}

function subscribe(listener: () => void) {
    listeners.add(listener);
    if (listeners.size === 1) detachWake = attachWake();
    if (switchTimer == null) scheduleSwitch();
    return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
            clearSwitchTimer();
            detachWake?.();
            detachWake = null;
        }
    };
}

function getSnapshot(): SeasonalSkin | null {
    return resolveSeasonalSkin(new Date(), readWebSearch());
}

/** Test-only: forget a remembered `?holiday=` override. */
export function __resetSeasonalSkinForTests() {
    stickyHolidaySearch = null;
}

const noopSubscribe = () => () => undefined;
const nullSnapshot = () => null;

/** Current seasonal skin; pass `enabled = false` to opt out without subscribing (no timer, no listeners). */
export function useSeasonalSkin(enabled: boolean = true): SeasonalSkin | null {
    return React.useSyncExternalStore(
        enabled ? subscribe : noopSubscribe,
        enabled ? getSnapshot : nullSnapshot,
        enabled ? getSnapshot : nullSnapshot,
    );
}

export interface ChristmasSkinColors {
    /** Santa hat body gradient (top-left highlight → crimson → deep shadow). */
    hatRedStart: string;
    hatRedMid: string;
    hatRedEnd: string;
    hatFold: string;
    hatCrease: string;
    hatHighlight: string;
    /** Soft contact shadow under the brim, clipped to the logo squircle. */
    hatContactShadow: string;
    /** Drop shadow behind the whole hat (Web only). */
    hatDropShadow: string;
    snowTop: string;
    snowBottom: string;
    pomCenter: string;
    pomMid: string;
    pomEdge: string;
    snowFleck: string;
    goldHairline: string;
    /** Holly wreath on the avatar. */
    pine1: string;
    pine2: string;
    hollyVein: string;
    berryHighlight: string;
    berryMid: string;
    berryShade: string;
    berryGlint: string;
    goldRing: string;
    /** "Merry Xmas!" opaque pill and the 10-click sparkles. */
    pillText: string;
    pillBorder: string;
    starLight: string;
    starMid: string;
    starDeep: string;
    sparkCrimson: string;
    sparkGold: string;
    sparkFrost: string;
}

const SHARED = {
    hatRedStart: '#F25A5F',
    hatRedMid: '#C8202D',
    hatRedEnd: '#8C0E1A',
    hatFold: '#5A0710',
    hatCrease: '#4A0610',
    hatHighlight: '#FFFFFF',
    hatContactShadow: '#000000',
    snowTop: '#FFFFFF',
    snowBottom: '#E3E8EF',
    pomCenter: '#FFFFFF',
    pomMid: '#F1F4F8',
    pomEdge: '#D9DFE8',
    snowFleck: '#94A3B8',
    hollyVein: '#FFFFFF',
    berryHighlight: '#FF8484',
    berryMid: '#D2202E',
    berryShade: '#8E0E19',
    berryGlint: '#FFFFFF',
    starLight: '#FBE8AE',
    starMid: '#D8A94C',
    starDeep: '#A57824',
    sparkCrimson: '#E5484D',
    sparkGold: '#E8B64C',
} as const;

export const CHRISTMAS_SKIN_PALETTE: Record<'light' | 'dark', ChristmasSkinColors> = {
    light: {
        ...SHARED,
        hatDropShadow: 'rgba(15, 23, 42, 0.30)',
        goldHairline: '#B4862F',
        pine1: '#2C7A50',
        pine2: '#1B5A3A',
        goldRing: '#B4862F',
        pillText: '#B91C2C',
        pillBorder: 'rgba(180, 134, 47, 0.45)',
        sparkFrost: '#86AED3',
    },
    dark: {
        ...SHARED,
        hatDropShadow: 'rgba(0, 0, 0, 0.55)',
        goldHairline: '#E2C17A',
        pine1: '#3E9A68',
        pine2: '#2A7650',
        goldRing: '#E2C17A',
        pillText: '#FF8A80',
        pillBorder: 'rgba(226, 193, 122, 0.40)',
        sparkFrost: '#E4F0FB',
    },
};

export function christmasSkinColors(dark: boolean): ChristmasSkinColors {
    return dark ? CHRISTMAS_SKIN_PALETTE.dark : CHRISTMAS_SKIN_PALETTE.light;
}

/** Festive 10-click sparkle burst: the 5 standard offsets plus 4 more, cycling crimson / gold / frost. */
export const CHRISTMAS_SPARK_OFFSETS: ReadonlyArray<{ x: number; y: number; scale: number }> = [
    { x: -16, y: -16, scale: 1 },
    { x: 18, y: -18, scale: 1.1 },
    { x: 24, y: 2, scale: 0.9 },
    { x: -18, y: 8, scale: 0.85 },
    { x: 6, y: -22, scale: 1.05 },
    { x: -24, y: -4, scale: 0.9 },
    { x: 12, y: 16, scale: 0.8 },
    { x: -6, y: -27, scale: 1 },
    { x: 28, y: -12, scale: 0.95 },
];

export function christmasSparkColor(colors: ChristmasSkinColors, index: number): string {
    const cycle = [colors.sparkCrimson, colors.sparkGold, colors.sparkFrost];
    return cycle[index % cycle.length];
}

export interface NewYearSkinColors {
    /** Crown body gradient (top highlight → champagne → deep gold) and its outline / right-hand shade. */
    crownLight: string;
    crownMid: string;
    crownDeep: string;
    crownStroke: string;
    crownShade: string;
    crownHighlight: string;
    /** Rich gold for rivets, lozenge, star tip and the avatar charm (diagonal gradient). */
    goldBright: string;
    goldLight: string;
    goldMid: string;
    goldDeep: string;
    /** Garnet velvet band. */
    garnetTop: string;
    garnetMid: string;
    garnetBottom: string;
    bandSheen: string;
    /** Ruby jewel / charm (radial). */
    rubyHighlight: string;
    rubyMid: string;
    rubyShade: string;
    /** Pearl crown tips (radial). */
    pearlCenter: string;
    pearlMid: string;
    pearlEdge: string;
    starCore: string;
    starletCore: string;
    /** Soft contact shadow under the crown, clipped to the logo squircle. */
    contactShadow: string;
    /** Drop shadow behind the whole crown (Web only). */
    dropShadow: string;
    /** Gold hairlines on the band and firework rays. */
    goldHairline: string;
    /** Laurel frame on the avatar. */
    goldRing: string;
    leaf1: string;
    leaf2: string;
    leafRib: string;
    champ1: string;
    champ2: string;
    champ3: string;
    /** "Happy 2027!" opaque pill and the 10-click sparkles. */
    pillText: string;
    pillBorder: string;
    starLight: string;
    starMid: string;
    starDeep: string;
    sparkChampagne: string;
    sparkGold: string;
    sparkCoral: string;
}

const NEW_YEAR_SHARED = {
    crownLight: '#FFF3D1',
    crownMid: '#DDB463',
    crownDeep: '#9F7224',
    crownStroke: '#8E6420',
    crownShade: '#6E4A10',
    crownHighlight: '#FFFFFF',
    goldBright: '#FFF1C9',
    goldLight: '#E6C27A',
    goldMid: '#B8862E',
    goldDeep: '#8E6420',
    garnetTop: '#B42840',
    garnetMid: '#7E1229',
    garnetBottom: '#4E0818',
    bandSheen: '#FFFFFF',
    rubyHighlight: '#FF9AA8',
    rubyMid: '#D3203F',
    rubyShade: '#7C0A20',
    pearlCenter: '#FFFFFF',
    pearlMid: '#F6EEDD',
    pearlEdge: '#CDBB98',
    starCore: '#FFF6DA',
    starletCore: '#FFF1C9',
    contactShadow: '#000000',
    starLight: '#FFF1C9',
    starMid: '#E6C27A',
    starDeep: '#A57824',
    sparkChampagne: '#F4D58D',
    sparkGold: '#D9A441',
    sparkCoral: '#FF8A72',
} as const;

export const NEW_YEAR_SKIN_PALETTE: Record<'light' | 'dark', NewYearSkinColors> = {
    light: {
        ...NEW_YEAR_SHARED,
        dropShadow: 'rgba(15, 23, 42, 0.30)',
        goldHairline: '#B4862F',
        goldRing: '#B4862F',
        leaf1: '#C99A45',
        leaf2: '#A97A2C',
        leafRib: '#7A5718',
        champ1: '#E6CC96',
        champ2: '#A47A3E',
        champ3: '#DDBE85',
        pillText: '#9A5B12',
        pillBorder: 'rgba(180, 134, 47, 0.45)',
    },
    dark: {
        ...NEW_YEAR_SHARED,
        dropShadow: 'rgba(0, 0, 0, 0.55)',
        goldHairline: '#E2C17A',
        goldRing: '#E2C17A',
        leaf1: '#ECCB86',
        leaf2: '#C9A05A',
        leafRib: '#8E6A2A',
        champ1: '#F4E6C6',
        champ2: '#C29A5E',
        champ3: '#EED9AE',
        pillText: '#F4D58D',
        pillBorder: 'rgba(226, 193, 122, 0.40)',
    },
};

export function newYearSkinColors(dark: boolean): NewYearSkinColors {
    return dark ? NEW_YEAR_SKIN_PALETTE.dark : NEW_YEAR_SKIN_PALETTE.light;
}

/** New Year 10-click burst reuses the 9 festive offsets, cycling champagne / gold / coral. */
export const NEW_YEAR_SPARK_OFFSETS: ReadonlyArray<{ x: number; y: number; scale: number }> = CHRISTMAS_SPARK_OFFSETS;

export function newYearSparkColor(colors: NewYearSkinColors, index: number): string {
    const cycle = [colors.sparkChampagne, colors.sparkGold, colors.sparkCoral];
    return cycle[index % cycle.length];
}
