/**
 * Seasonal auto-skins (currently only the three-day Christmas skin, Dec 24–26 local time).
 *
 * - `resolveSeasonalSkin` is pure: it reads only the given local date and an optional
 *   Web query string (`?holiday=christmas` previews the skin any day, `?holiday=off` hides it).
 * - `useSeasonalSkin` shares one timer aimed at the next switch (Dec 24 00:00 on, Dec 27 00:00
 *   off) across every subscriber, so open sessions change without a reload. The timer is armed
 *   only when that switch is under 73 hours away (re-checked whenever a subscriber mounts and on
 *   Web focus / visibility return); every render also reads the live date. A far-off timer
 *   would otherwise let fake-timer tests (`runAllTimers`) jump the clock by weeks.
 * - `CHRISTMAS_SKIN_PALETTE` holds every festive color, so components never add raw hex.
 */
import * as React from 'react';

export type SeasonalSkin = 'christmas';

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
    if (value === 'off' || value === 'none' || value === '0') return 'off';
    return undefined;
}

export function resolveSeasonalSkin(now: Date = new Date(), webSearch?: string | null): SeasonalSkin | null {
    const override = parseHolidayOverride(webSearch);
    if (override === 'christmas') return 'christmas';
    if (override === 'off') return null;
    const month = now.getMonth();
    const day = now.getDate();
    return month === 11 && day >= 24 && day <= 26 ? 'christmas' : null;
}

/** Largest delay `setTimeout` accepts before it overflows a signed 32-bit int and fires at once. */
export const MAX_TIMER_DELAY_MS = 2_147_483_647;

/** Local midnight at which the calendar Christmas skin next turns on (Dec 24) or off (Dec 27). */
export function nextSeasonalSwitch(now: Date = new Date()): Date | null {
    if (!Number.isFinite(now.getTime())) return null;
    const year = now.getFullYear();
    if (resolveSeasonalSkin(now) === 'christmas') return new Date(year, 11, 27, 0, 0, 0, 0);
    const start = new Date(year, 11, 24, 0, 0, 0, 0);
    return now.getTime() < start.getTime() ? start : new Date(year + 1, 11, 24, 0, 0, 0, 0);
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

/** Arm the switch timer only this close to Dec 24 / Dec 27 midnight (covers the whole 72h season). */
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
