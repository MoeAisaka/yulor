/**
 * Full-year seasonal skins covering 12 curated solar & lunar holidays, with
 * account-synced user preference (`auto` | `off` | any specific `SeasonalSkin`)
 * and Web query override (`?holiday=<skin|off|auto>`).
 *
 * - `resolveCalendarSeasonalSkin` and `resolveSeasonalSkin` are pure: they read only
 *   the provided local date, optional query string, and preference.
 * - `useSeasonalSkin` shares one midnight-switch timer across every subscriber when
 *   running in `'auto'` calendar mode. When pinned to a specific holiday or `'off'`,
 *   no timer is armed at all. In `'auto'` mode outside an active holiday, the timer is
 *   armed only when the next boundary is under 73 hours away (so fake-timer tests using
 *   `runAllTimers` never jump weeks); during an active holiday (max 8 days), one finite
 *   timer targets its exact end midnight.
 * - All festive colors live in `CHRISTMAS_SKIN_PALETTE`, `NEW_YEAR_SKIN_PALETTE`, and
 *   `HOLIDAY_SKIN_PALETTES` (`seasonalSkinPalettes.ts`), so components never hardcode hex.
 */
import * as React from 'react';
export {
    HOLIDAY_SKIN_PALETTES,
    holidaySkinColors,
    holidaySparkColor,
    type ExtendedHolidaySkin,
    type HolidaySkinPalette,
} from './seasonalSkinPalettes';

/** Chronological full-year catalog of all 12 festive themes. */
export const SEASONAL_SKINS = [
    'newyear',
    'spring',
    'lantern',
    'valentine',
    'labor',
    'children',
    'dragonboat',
    'qixi',
    'midautumn',
    'national',
    'halloween',
    'christmas',
] as const;

export type SeasonalSkin = (typeof SEASONAL_SKINS)[number];
export type SeasonalSkinPreference = 'auto' | 'off' | SeasonalSkin;

const SEASONAL_SKIN_SET = new Set<string>(SEASONAL_SKINS);

export function isSeasonalSkin(value: unknown): value is SeasonalSkin {
    return typeof value === 'string' && SEASONAL_SKIN_SET.has(value);
}

/** Normalizes any persisted or remote value; unknown values fall back safely to `'auto'`. */
export function normalizeSeasonalSkinPreference(value: unknown): SeasonalSkinPreference {
    if (value === 'auto' || value === 'off') return value;
    if (isSeasonalSkin(value)) return value;
    return 'auto';
}

export interface SeasonalSkinWindow {
    skin: SeasonalSkin;
    /** Local midnight when the window begins (inclusive). */
    start: Date;
    /** Local midnight of the final active calendar day (inclusive). */
    endInclusive: Date;
    /** Local midnight immediately after the final active day (exclusive). */
    endExclusive: Date;
}

export interface SeasonalSkinMeta {
    id: SeasonalSkin;
    calendar: 'solar' | 'lunar';
    nameZh: string;
    nameEn: string;
    frameTitleZh: string;
    frameTitleEn: string;
    topperTitleZh: string;
    topperTitleEn: string;
    dateLabelZh: string;
    dateLabelEn: string;
}

export const SEASONAL_SKIN_CATALOG: ReadonlyArray<SeasonalSkinMeta> = [
    {
        id: 'newyear',
        calendar: 'solar',
        nameZh: '元旦',
        nameEn: "New Year's Day",
        frameTitleZh: '鎏金月桂星环',
        frameTitleEn: 'Champagne Laurel',
        topperTitleZh: '鎏金跨年礼冠',
        topperTitleEn: 'Gala Crown',
        dateLabelZh: '12/31 – 1/2',
        dateLabelEn: 'Dec 31 – Jan 2',
    },
    {
        id: 'spring',
        calendar: 'lunar',
        nameZh: '春节',
        nameEn: 'Spring Festival',
        frameTitleZh: '绯金祥云流苏环',
        frameTitleEn: 'Crimson Cloud Wreath',
        topperTitleZh: '朱红瑞灯福冠',
        topperTitleEn: 'Festive Lantern Crest',
        dateLabelZh: '除夕 – 正月初七',
        dateLabelEn: 'Lunar Eve – Day 7',
    },
    {
        id: 'lantern',
        calendar: 'lunar',
        nameZh: '元宵节',
        nameEn: 'Lantern Festival',
        frameTitleZh: '暖灯花穗锦环',
        frameTitleEn: 'Glowing Tassel Halo',
        topperTitleZh: '暖金八角宫灯',
        topperTitleEn: 'Palace Lantern',
        dateLabelZh: '正月十四 – 十六',
        dateLabelEn: 'Lunar Jan 14 – 16',
    },
    {
        id: 'valentine',
        calendar: 'solar',
        nameZh: '情人节',
        nameEn: "Valentine's Day",
        frameTitleZh: '玫瑰花藤心芒环',
        frameTitleEn: 'Velvet Rose Garland',
        topperTitleZh: '玫瑰金心礼结',
        topperTitleEn: 'Rose Heart Bow',
        dateLabelZh: '2/13 – 2/15',
        dateLabelEn: 'Feb 13 – 15',
    },
    {
        id: 'labor',
        calendar: 'solar',
        nameZh: '劳动节',
        nameEn: 'Labor Day',
        frameTitleZh: '向日葵麦穗金环',
        frameTitleEn: 'Sunlit Wheat Ring',
        topperTitleZh: '金阳向日葵徽',
        topperTitleEn: 'Sunflower Crest',
        dateLabelZh: '5/1 – 5/5',
        dateLabelEn: 'May 1 – 5',
    },
    {
        id: 'children',
        calendar: 'solar',
        nameZh: '儿童节',
        nameEn: "Children's Day",
        frameTitleZh: '星彩纸鸢糖果环',
        frameTitleEn: 'Confetti Kite Ring',
        topperTitleZh: '折纸小船彩旗',
        topperTitleEn: 'Origami Paper Boat',
        dateLabelZh: '5/31 – 6/1',
        dateLabelEn: 'May 31 – Jun 1',
    },
    {
        id: 'dragonboat',
        calendar: 'lunar',
        nameZh: '端午节',
        nameEn: 'Dragon Boat',
        frameTitleZh: '青艾菖蒲翠玉环',
        frameTitleEn: 'Bamboo & Jade Ring',
        topperTitleZh: '翠竹青粽箬叶冠',
        topperTitleEn: 'Bamboo Zongzi Crest',
        dateLabelZh: '五月初四 – 初六',
        dateLabelEn: 'Lunar May 4 – 6',
    },
    {
        id: 'qixi',
        calendar: 'lunar',
        nameZh: '七夕节',
        nameEn: 'Qixi Festival',
        frameTitleZh: '鹊桥星河织光环',
        frameTitleEn: 'Starlight Magpie Arc',
        topperTitleZh: '银汉新月喜鹊羽',
        topperTitleEn: 'Crescent Magpie Plume',
        dateLabelZh: '七月初六 – 初七',
        dateLabelEn: 'Lunar Jul 6 – 7',
    },
    {
        id: 'midautumn',
        calendar: 'lunar',
        nameZh: '中秋节',
        nameEn: 'Mid-Autumn',
        frameTitleZh: '金桂明月玉盘环',
        frameTitleEn: 'Osmanthus Moon Ring',
        topperTitleZh: '玉盘明月玉兔冠',
        topperTitleEn: 'Full Moon & Rabbit',
        dateLabelZh: '八月十四 – 十六',
        dateLabelEn: 'Lunar Aug 14 – 16',
    },
    {
        id: 'national',
        calendar: 'solar',
        nameZh: '国庆节',
        nameEn: 'National Day',
        frameTitleZh: '华红金穗盛典环',
        frameTitleEn: 'Crimson & Gold Gala',
        topperTitleZh: '华红金穗礼星冠',
        topperTitleEn: 'Ceremonial Star Crest',
        dateLabelZh: '10/1 – 10/7',
        dateLabelEn: 'Oct 1 – 7',
    },
    {
        id: 'halloween',
        calendar: 'solar',
        nameZh: '万圣节',
        nameEn: 'Halloween',
        frameTitleZh: '暗金南瓜星月环',
        frameTitleEn: 'Pumpkin Vine Halo',
        topperTitleZh: '星夜巫师小尖帽',
        topperTitleEn: 'Starlight Witch Hat',
        dateLabelZh: '10/30 – 11/1',
        dateLabelEn: 'Oct 30 – Nov 1',
    },
    {
        id: 'christmas',
        calendar: 'solar',
        nameZh: '圣诞节',
        nameEn: 'Christmas',
        frameTitleZh: '冬青松枝浆果环',
        frameTitleEn: 'Classic Holly Wreath',
        topperTitleZh: '经典暖红圣诞帽',
        topperTitleEn: 'Classic Santa Hat',
        dateLabelZh: '12/24 – 12/26',
        dateLabelEn: 'Dec 24 – 26',
    },
];

export function getSeasonalSkinMeta(skin: SeasonalSkin): SeasonalSkinMeta {
    return SEASONAL_SKIN_CATALOG.find((item) => item.id === skin)!;
}

/**
 * Astronomical solar dates [month (1-12), day (1-31)] for lunar anchor days
 * (Spring Festival Day 1, Dragon Boat 5/5, Qixi 7/7, Mid-Autumn 8/15; Lantern is always Spring Day 1 + 14 days).
 * Verified against China Standard Time (UTC+8) Chinese lunisolar calendar for 2025–2036.
 */
interface LunarAnchors {
    springDay1: readonly [number, number];
    dragonboat: readonly [number, number];
    qixi: readonly [number, number];
    midautumn: readonly [number, number];
}

const LUNAR_ANCHORS_BY_YEAR: Readonly<Record<number, LunarAnchors>> = {
    2025: { springDay1: [1, 29], dragonboat: [5, 31], qixi: [8, 29], midautumn: [10, 6] },
    2026: { springDay1: [2, 17], dragonboat: [6, 19], qixi: [8, 19], midautumn: [9, 25] },
    2027: { springDay1: [2, 7], dragonboat: [6, 9], qixi: [8, 8], midautumn: [9, 15] },
    2028: { springDay1: [1, 26], dragonboat: [5, 28], qixi: [8, 26], midautumn: [10, 3] },
    2029: { springDay1: [2, 13], dragonboat: [6, 16], qixi: [8, 16], midautumn: [9, 22] },
    2030: { springDay1: [2, 2], dragonboat: [6, 5], qixi: [8, 5], midautumn: [9, 12] },
    2031: { springDay1: [1, 23], dragonboat: [6, 24], qixi: [8, 24], midautumn: [10, 1] },
    2032: { springDay1: [2, 11], dragonboat: [6, 12], qixi: [8, 12], midautumn: [9, 19] },
    2033: { springDay1: [1, 31], dragonboat: [6, 1], qixi: [8, 1], midautumn: [9, 8] },
    2034: { springDay1: [2, 19], dragonboat: [6, 20], qixi: [8, 20], midautumn: [9, 27] },
    2035: { springDay1: [2, 8], dragonboat: [6, 10], qixi: [8, 10], midautumn: [9, 16] },
    2036: { springDay1: [1, 28], dragonboat: [5, 30], qixi: [8, 28], midautumn: [10, 4] },
};

const dynamicLunarCache = new Map<number, LunarAnchors | null>();

function computeDynamicLunarAnchors(year: number): LunarAnchors | null {
    if (dynamicLunarCache.has(year)) return dynamicLunarCache.get(year) ?? null;
    try {
        const fmt = new Intl.DateTimeFormat('en-US-u-ca-chinese', {
            year: 'numeric',
            month: 'numeric',
            day: 'numeric',
            timeZone: 'Asia/Shanghai',
        });
        let springDay1: [number, number] | null = null;
        let dragonboat: [number, number] | null = null;
        let qixi: [number, number] | null = null;
        let midautumn: [number, number] | null = null;
        for (let m = 1; m <= 12; m += 1) {
            const days = new Date(year, m, 0).getDate();
            for (let d = 1; d <= days; d += 1) {
                const parts = fmt.formatToParts(new Date(Date.UTC(year, m - 1, d, 4, 0, 0)));
                let lm = '';
                let ld = 0;
                for (const p of parts) {
                    if (p.type === 'month') lm = p.value;
                    else if (p.type === 'day') ld = Number(p.value);
                }
                if (!springDay1 && lm === '1' && ld === 1) springDay1 = [m, d];
                if (!dragonboat && lm === '5' && ld === 5) dragonboat = [m, d];
                if (!qixi && lm === '7' && ld === 7) qixi = [m, d];
                if (!midautumn && lm === '8' && ld === 15) midautumn = [m, d];
            }
        }
        const anchors = springDay1 && dragonboat && qixi && midautumn
            ? { springDay1, dragonboat, qixi, midautumn }
            : null;
        dynamicLunarCache.set(year, anchors);
        return anchors;
    } catch {
        dynamicLunarCache.set(year, null);
        return null;
    }
}

function getLunarAnchors(year: number): LunarAnchors | null {
    return LUNAR_ANCHORS_BY_YEAR[year] ?? computeDynamicLunarAnchors(year);
}

function localDay(year: number, month1: number, day: number): Date {
    return new Date(year, month1 - 1, day, 0, 0, 0, 0);
}

function shiftLocalDays(base: Date, deltaDays: number): Date {
    return new Date(base.getFullYear(), base.getMonth(), base.getDate() + deltaDays, 0, 0, 0, 0);
}

function makeWindow(skin: SeasonalSkin, start: Date, endInclusive: Date): SeasonalSkinWindow {
    return {
        skin,
        start,
        endInclusive,
        endExclusive: shiftLocalDays(endInclusive, 1),
    };
}

/**
 * Calendar precedence when a lunar holiday overlaps a solar window
 * (e.g. Mid-Autumn falling inside National Day, or Spring/Lantern covering Valentine's Day).
 */
const SEASONAL_SKIN_PRIORITY: ReadonlyArray<SeasonalSkin> = [
    'spring',
    'midautumn',
    'lantern',
    'dragonboat',
    'christmas',
    'newyear',
    'national',
    'labor',
    'qixi',
    'halloween',
    'valentine',
    'children',
];

const PRIORITY_RANK: Record<SeasonalSkin, number> = Object.fromEntries(
    SEASONAL_SKIN_PRIORITY.map((skin, idx) => [skin, idx]),
) as Record<SeasonalSkin, number>;

/** Returns the active local-time window for a given holiday in `year` (for New Year, Dec 31 of `year - 1` through Jan 2 of `year`). */
export function getSeasonalSkinWindow(skin: SeasonalSkin, year: number): SeasonalSkinWindow | null {
    switch (skin) {
        case 'newyear':
            return makeWindow('newyear', localDay(year - 1, 12, 31), localDay(year, 1, 2));
        case 'valentine':
            return makeWindow('valentine', localDay(year, 2, 13), localDay(year, 2, 15));
        case 'labor':
            return makeWindow('labor', localDay(year, 5, 1), localDay(year, 5, 5));
        case 'children':
            return makeWindow('children', localDay(year, 5, 31), localDay(year, 6, 1));
        case 'national':
            return makeWindow('national', localDay(year, 10, 1), localDay(year, 10, 7));
        case 'halloween':
            return makeWindow('halloween', localDay(year, 10, 30), localDay(year, 11, 1));
        case 'christmas':
            return makeWindow('christmas', localDay(year, 12, 24), localDay(year, 12, 26));
        case 'spring':
        case 'lantern':
        case 'dragonboat':
        case 'qixi':
        case 'midautumn': {
            const anchors = getLunarAnchors(year);
            if (!anchors) return null;
            if (skin === 'spring') {
                const day1 = localDay(year, anchors.springDay1[0], anchors.springDay1[1]);
                return makeWindow('spring', shiftLocalDays(day1, -1), shiftLocalDays(day1, 6));
            }
            if (skin === 'lantern') {
                const day1 = localDay(year, anchors.springDay1[0], anchors.springDay1[1]);
                const lanternDay = shiftLocalDays(day1, 14);
                return makeWindow('lantern', shiftLocalDays(lanternDay, -1), shiftLocalDays(lanternDay, 1));
            }
            if (skin === 'dragonboat') {
                const db = localDay(year, anchors.dragonboat[0], anchors.dragonboat[1]);
                return makeWindow('dragonboat', shiftLocalDays(db, -1), shiftLocalDays(db, 1));
            }
            if (skin === 'qixi') {
                const qx = localDay(year, anchors.qixi[0], anchors.qixi[1]);
                return makeWindow('qixi', shiftLocalDays(qx, -1), qx);
            }
            const ma = localDay(year, anchors.midautumn[0], anchors.midautumn[1]);
            return makeWindow('midautumn', shiftLocalDays(ma, -1), shiftLocalDays(ma, 1));
        }
    }
}

function windowsAroundYear(year: number): SeasonalSkinWindow[] {
    const out: SeasonalSkinWindow[] = [];
    for (const y of [year, year + 1]) {
        for (const skin of SEASONAL_SKINS) {
            const w = getSeasonalSkinWindow(skin, y);
            if (w) out.push(w);
        }
    }
    return out;
}

const HOLIDAY_PARAM = /(?:^|[?&])holiday=([^&#]*)/i;

const HOLIDAY_QUERY_ALIASES: Readonly<Record<string, SeasonalSkin | 'off' | 'auto'>> = {
    newyear: 'newyear',
    'new-year': 'newyear',
    ny: 'newyear',
    spring: 'spring',
    cny: 'spring',
    chunjie: 'spring',
    'spring-festival': 'spring',
    lantern: 'lantern',
    yuanxiao: 'lantern',
    'lantern-festival': 'lantern',
    valentine: 'valentine',
    valentines: 'valentine',
    labor: 'labor',
    labour: 'labor',
    mayday: 'labor',
    'may-day': 'labor',
    children: 'children',
    childrens: 'children',
    kids: 'children',
    dragonboat: 'dragonboat',
    'dragon-boat': 'dragonboat',
    duanwu: 'dragonboat',
    qixi: 'qixi',
    midautumn: 'midautumn',
    'mid-autumn': 'midautumn',
    zhongqiu: 'midautumn',
    moon: 'midautumn',
    national: 'national',
    'national-day': 'national',
    guoqing: 'national',
    halloween: 'halloween',
    spooky: 'halloween',
    christmas: 'christmas',
    xmas: 'christmas',
    off: 'off',
    none: 'off',
    '0': 'off',
    auto: 'auto',
};

/** Reads the `holiday` query override: a skin, `'off'`, `'auto'`, or `undefined` when absent/unknown. */
export function parseHolidayOverride(webSearch?: string | null): SeasonalSkin | 'off' | 'auto' | undefined {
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
    return HOLIDAY_QUERY_ALIASES[value];
}

/** Pure calendar resolution (ignores user preference and query overrides). */
export function resolveCalendarSeasonalSkin(now: Date = new Date()): SeasonalSkin | null {
    const t = now.getTime();
    if (!Number.isFinite(t)) return null;
    const year = now.getFullYear();
    let best: SeasonalSkin | null = null;
    for (const w of windowsAroundYear(year)) {
        if (t >= w.start.getTime() && t < w.endExclusive.getTime()) {
            if (best === null || PRIORITY_RANK[w.skin] < PRIORITY_RANK[best]) {
                best = w.skin;
            }
        }
    }
    return best;
}

/**
 * Resolves the effective seasonal skin:
 * 1. Explicit Web query `?holiday=...` (highest priority for previews/QA)
 * 2. User `preference` (`'off'` -> `null`, specific skin -> pinned skin, `'auto'` -> calendar)
 */
export function resolveSeasonalSkin(
    now: Date = new Date(),
    webSearch?: string | null,
    preference: SeasonalSkinPreference = 'auto',
): SeasonalSkin | null {
    const override = parseHolidayOverride(webSearch);
    if (override === 'off') return null;
    if (override === 'auto') return resolveCalendarSeasonalSkin(now);
    if (override) return override;
    if (preference === 'off') return null;
    if (preference !== 'auto') return isSeasonalSkin(preference) ? preference : resolveCalendarSeasonalSkin(now);
    return resolveCalendarSeasonalSkin(now);
}

/** "Happy 2027!" from Dec 2026 through Jan 10 2027: the year being welcomed. */
export function resolveNewYearGreeting(now: Date = new Date()): string {
    const year = now.getFullYear();
    const welcomed = now.getMonth() === 0 && now.getDate() <= 10 ? year : year + 1;
    return `Happy ${welcomed}!`;
}

/** Localized 10-click celebratory greeting for every holiday skin. */
export function resolveSeasonalGreeting(
    skin: SeasonalSkin,
    now: Date = new Date(),
    zh: boolean = false,
): string {
    switch (skin) {
        case 'christmas': return 'Merry Xmas!';
        case 'newyear': return resolveNewYearGreeting(now);
        case 'spring': return zh ? '新春大吉!' : 'Happy CNY!';
        case 'lantern': return zh ? '元宵喜乐!' : 'Happy Lanterns!';
        case 'valentine': return zh ? '情人节快乐!' : "Happy Valentine's!";
        case 'labor': return zh ? '劳动光荣!' : 'Happy May Day!';
        case 'children': return zh ? '童心未泯!' : 'Stay Playful!';
        case 'dragonboat': return zh ? '端午安康!' : 'Happy Dragon Boat!';
        case 'qixi': return zh ? '七夕今宵!' : 'Happy Qixi!';
        case 'midautumn': return zh ? '中秋团圆!' : 'Happy Mid-Autumn!';
        case 'national': return zh ? '盛世华诞!' : 'Happy National Day!';
        case 'halloween': return 'Trick or Treat!';
    }
}

/** Formats a window's solar date span for the given year (e.g. `2/16 – 2/23` or `Feb 16 – 23`). */
export function formatSeasonalWindowSpan(skin: SeasonalSkin, year: number, zh: boolean): string {
    const w = getSeasonalSkinWindow(skin, year);
    if (!w) {
        const meta = getSeasonalSkinMeta(skin);
        return zh ? meta.dateLabelZh : meta.dateLabelEn;
    }
    const sm = w.start.getMonth() + 1;
    const sd = w.start.getDate();
    const em = w.endInclusive.getMonth() + 1;
    const ed = w.endInclusive.getDate();
    if (zh) {
        return sm === em && sd === ed ? `${sm}月${sd}日` : `${sm}/${sd} – ${em}/${ed}`;
    }
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    if (sm === em && sd === ed) return `${months[sm - 1]} ${sd}`;
    if (sm === em) return `${months[sm - 1]} ${sd} – ${ed}`;
    return `${months[sm - 1]} ${sd} – ${months[em - 1]} ${ed}`;
}

/** Largest delay `setTimeout` accepts before it overflows a signed 32-bit int and fires at once. */
export const MAX_TIMER_DELAY_MS = 2_147_483_647;

/**
 * Next local midnight at which the calendar skin actually changes (turns on, switches to
 * an overlapping higher/lower priority holiday, or turns off).
 */
export function nextSeasonalSwitch(now: Date = new Date()): Date | null {
    const t = now.getTime();
    if (!Number.isFinite(t)) return null;
    const year = now.getFullYear();
    const candidateMs = new Set<number>();
    for (const w of windowsAroundYear(year)) {
        const s = w.start.getTime();
        const e = w.endExclusive.getTime();
        if (s > t) candidateMs.add(s);
        if (e > t) candidateMs.add(e);
    }
    const sorted = Array.from(candidateMs).sort((a, b) => a - b);
    for (const ms of sorted) {
        const before = resolveCalendarSeasonalSkin(new Date(ms - 1));
        const at = resolveCalendarSeasonalSkin(new Date(ms));
        if (before !== at) return new Date(ms);
    }
    return null;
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
let activeSeasonalSkinPreference: SeasonalSkinPreference = 'auto';

function readWebSearch(): string | null {
    const loc = (globalThis as { location?: { search?: unknown } }).location;
    const search = typeof loc?.search === 'string' ? loc.search : null;
    if (search && parseHolidayOverride(search) !== undefined) {
        stickyHolidaySearch = search;
        return search;
    }
    return stickyHolidaySearch;
}

/** Arm the switch timer outside a season only when a boundary is within 73 hours. */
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

function needsCalendarTimer(): boolean {
    const override = parseHolidayOverride(readWebSearch());
    if (override === 'auto') return true;
    if (override !== undefined) return false;
    return activeSeasonalSkinPreference === 'auto';
}

function scheduleSwitch() {
    clearSwitchTimer();
    if (!needsCalendarTimer()) return;
    const now = new Date();
    const delay = msUntilNextSeasonalSwitch(now);
    if (delay == null) return;
    const activeNow = resolveCalendarSeasonalSkin(now);
    if (activeNow === null && delay > SEASONAL_TIMER_ARM_WINDOW_MS) return;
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
    return resolveSeasonalSkin(new Date(), readWebSearch(), activeSeasonalSkinPreference);
}

/** Syncs the account's saved `seasonalSkinPreference` setting into the live skin store. */
export function setSeasonalSkinPreference(next: unknown): void {
    const normalized = normalizeSeasonalSkinPreference(next);
    if (normalized === activeSeasonalSkinPreference) return;
    activeSeasonalSkinPreference = normalized;
    if (listeners.size > 0) {
        scheduleSwitch();
        notifyAll();
    } else {
        clearSwitchTimer();
    }
}

export function getSeasonalSkinPreference(): SeasonalSkinPreference {
    return activeSeasonalSkinPreference;
}

/** Test-only: reset sticky `?holiday=` override and preference back to `'auto'`. */
export function __resetSeasonalSkinForTests() {
    stickyHolidaySearch = null;
    activeSeasonalSkinPreference = 'auto';
    clearSwitchTimer();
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
    /** Santa hat body gradient (top-left highlight -> crimson -> deep shadow). */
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
    /** Crown body gradient (top highlight -> champagne -> deep gold) and its outline / right-hand shade. */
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
