import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    CHRISTMAS_SKIN_PALETTE,
    CHRISTMAS_SPARK_OFFSETS,
    HOLIDAY_SKIN_PALETTES,
    MAX_TIMER_DELAY_MS,
    NEW_YEAR_SKIN_PALETTE,
    NEW_YEAR_SPARK_OFFSETS,
    SEASONAL_SKINS,
    SEASONAL_SKIN_CATALOG,
    __resetSeasonalSkinForTests,
    christmasSkinColors,
    christmasSparkColor,
    formatSeasonalWindowSpan,
    getSeasonalSkinMeta,
    getSeasonalSkinPreference,
    getSeasonalSkinWindow,
    holidaySkinColors,
    holidaySparkColor,
    isSeasonalSkin,
    msUntilNextSeasonalSwitch,
    newYearSkinColors,
    newYearSparkColor,
    nextSeasonalSwitch,
    normalizeSeasonalSkinPreference,
    parseHolidayOverride,
    resolveCalendarSeasonalSkin,
    resolveNewYearGreeting,
    resolveSeasonalGreeting,
    resolveSeasonalSkin,
    setSeasonalSkinPreference,
    useSeasonalSkin,
    type ExtendedHolidaySkin,
} from './seasonalSkin';

const local = (y: number, m: number, d: number, h = 0, min = 0, s = 0) => new Date(y, m - 1, d, h, min, s);

describe('resolveSeasonalSkin', () => {
    it('is active exactly on local Dec 24, 25 and 26 for Christmas', () => {
        expect(resolveSeasonalSkin(local(2026, 12, 23, 23, 59, 59))).toBeNull();
        expect(resolveSeasonalSkin(local(2026, 12, 24, 0, 0, 0))).toBe('christmas');
        expect(resolveSeasonalSkin(local(2026, 12, 25, 12))).toBe('christmas');
        expect(resolveSeasonalSkin(local(2026, 12, 26, 23, 59, 59))).toBe('christmas');
        expect(resolveSeasonalSkin(local(2026, 12, 27, 0, 0, 0))).toBeNull();
        // Same day numbers in other months never match Christmas.
        expect(resolveSeasonalSkin(local(2027, 1, 25))).toBeNull();
        expect(resolveSeasonalSkin(local(2027, 11, 25))).toBeNull();
        expect(resolveSeasonalSkin(local(2030, 12, 24))).toBe('christmas');
    });

    it('resolves all 12 full-year solar and lunar festivals accurately in 2026', () => {
        const expected: Array<[Date, string | null]> = [
            [local(2026, 1, 1, 12), 'newyear'],
            [local(2026, 1, 3, 0), null],
            [local(2026, 2, 13, 0), 'valentine'],
            [local(2026, 2, 14, 12), 'valentine'],
            [local(2026, 2, 15, 23, 59, 59), 'valentine'],
            [local(2026, 2, 16, 0), 'spring'], // 2026 Lunar Eve
            [local(2026, 2, 17, 12), 'spring'], // 2026 Lunar Day 1
            [local(2026, 2, 23, 23, 59, 59), 'spring'], // Day 7
            [local(2026, 2, 24, 0), null],
            [local(2026, 3, 2, 0), 'lantern'], // Lunar Jan 14
            [local(2026, 3, 3, 12), 'lantern'], // Lunar Jan 15
            [local(2026, 3, 4, 23, 59, 59), 'lantern'], // Lunar Jan 16
            [local(2026, 3, 5, 0), null],
            [local(2026, 5, 1, 0), 'labor'],
            [local(2026, 5, 5, 23, 59, 59), 'labor'],
            [local(2026, 5, 6, 0), null],
            [local(2026, 5, 31, 0), 'children'],
            [local(2026, 6, 1, 12), 'children'],
            [local(2026, 6, 2, 0), null],
            [local(2026, 6, 18, 0), 'dragonboat'],
            [local(2026, 6, 19, 12), 'dragonboat'],
            [local(2026, 6, 20, 23, 59, 59), 'dragonboat'],
            [local(2026, 6, 21, 0), null],
            [local(2026, 8, 18, 0), 'qixi'],
            [local(2026, 8, 19, 23, 59, 59), 'qixi'],
            [local(2026, 8, 20, 0), null],
            [local(2026, 9, 24, 0), 'midautumn'],
            [local(2026, 9, 25, 12), 'midautumn'],
            [local(2026, 9, 26, 23, 59, 59), 'midautumn'],
            [local(2026, 9, 27, 0), null],
            [local(2026, 10, 1, 0), 'national'],
            [local(2026, 10, 7, 23, 59, 59), 'national'],
            [local(2026, 10, 8, 0), null],
            [local(2026, 10, 30, 0), 'halloween'],
            [local(2026, 10, 31, 20), 'halloween'],
            [local(2026, 11, 1, 23, 59, 59), 'halloween'],
            [local(2026, 11, 2, 0), null],
            [local(2026, 12, 24, 0), 'christmas'],
            [local(2026, 12, 26, 23, 59, 59), 'christmas'],
            [local(2026, 12, 31, 0), 'newyear'],
        ];
        for (const [date, skin] of expected) {
            expect(resolveSeasonalSkin(date), date.toISOString()).toBe(skin);
            expect(resolveCalendarSeasonalSkin(date), date.toISOString()).toBe(skin);
        }
    });

    it('applies deterministic priority when lunar and solar windows overlap', () => {
        // 2028: Mid-Autumn (Oct 2-4) falls inside National Day (Oct 1-7).
        expect(resolveCalendarSeasonalSkin(local(2028, 10, 1, 12))).toBe('national');
        expect(resolveCalendarSeasonalSkin(local(2028, 10, 2, 0))).toBe('midautumn');
        expect(resolveCalendarSeasonalSkin(local(2028, 10, 4, 23, 59))).toBe('midautumn');
        expect(resolveCalendarSeasonalSkin(local(2028, 10, 5, 0))).toBe('national');
        expect(resolveCalendarSeasonalSkin(local(2028, 10, 8, 0))).toBeNull();
        // nextSeasonalSwitch steps cleanly across every real state transition.
        expect(nextSeasonalSwitch(local(2028, 10, 1, 12))).toEqual(local(2028, 10, 2));
        expect(nextSeasonalSwitch(local(2028, 10, 2, 12))).toEqual(local(2028, 10, 5));
        expect(nextSeasonalSwitch(local(2028, 10, 5, 12))).toEqual(local(2028, 10, 8));

        // 2029: Spring Festival (Feb 12-19) covers Valentine's Day (Feb 13-15); no spurious Feb 13 switch.
        expect(resolveCalendarSeasonalSkin(local(2029, 2, 14, 12))).toBe('spring');
        expect(nextSeasonalSwitch(local(2029, 2, 12, 12))).toEqual(local(2029, 2, 20));

        // 2025: Dragon Boat (May 30-Jun 1) beats Children's Day (May 31-Jun 1).
        expect(resolveCalendarSeasonalSkin(local(2025, 6, 1, 12))).toBe('dragonboat');
    });

    it('honours ?holiday= overrides for all 12 skins, off, auto, and user preference priority', () => {
        expect(resolveSeasonalSkin(local(2026, 7, 1), '?holiday=christmas')).toBe('christmas');
        expect(resolveSeasonalSkin(local(2026, 7, 1), '?foo=1&holiday=Christmas&bar=2')).toBe('christmas');
        expect(resolveSeasonalSkin(local(2026, 12, 25), '?holiday=off')).toBeNull();
        expect(resolveSeasonalSkin(local(2026, 12, 25), '?holiday=unknown')).toBe('christmas');
        expect(resolveSeasonalSkin(local(2026, 7, 1), '?holidays=christmas')).toBeNull();
        expect(resolveSeasonalSkin(local(2026, 7, 1), null)).toBeNull();
        expect(parseHolidayOverride('?holiday=xmas')).toBe('christmas');
        expect(parseHolidayOverride('?holiday=cny')).toBe('spring');
        expect(parseHolidayOverride('?holiday=yuanxiao')).toBe('lantern');
        expect(parseHolidayOverride('?holiday=valentine')).toBe('valentine');
        expect(parseHolidayOverride('?holiday=may-day')).toBe('labor');
        expect(parseHolidayOverride('?holiday=kids')).toBe('children');
        expect(parseHolidayOverride('?holiday=duanwu')).toBe('dragonboat');
        expect(parseHolidayOverride('?holiday=qixi')).toBe('qixi');
        expect(parseHolidayOverride('?holiday=zhongqiu')).toBe('midautumn');
        expect(parseHolidayOverride('?holiday=guoqing')).toBe('national');
        expect(parseHolidayOverride('?holiday=halloween')).toBe('halloween');
        expect(parseHolidayOverride('?holiday=%20OFF')).toBe('off');
        expect(parseHolidayOverride('?holiday=auto')).toBe('auto');
        expect(parseHolidayOverride('?holiday=%E0%A4%A')).toBeUndefined();
        expect(parseHolidayOverride('')).toBeUndefined();

        // User preference: pinned overrides calendar; off disables; query override beats user preference.
        expect(resolveSeasonalSkin(local(2026, 7, 15), null, 'midautumn')).toBe('midautumn');
        expect(resolveSeasonalSkin(local(2026, 12, 25), null, 'off')).toBeNull();
        expect(resolveSeasonalSkin(local(2026, 12, 25), null, 'halloween')).toBe('halloween');
        expect(resolveSeasonalSkin(local(2026, 7, 15), '?holiday=spring', 'off')).toBe('spring');
        expect(resolveSeasonalSkin(local(2026, 12, 25), '?holiday=auto', 'off')).toBe('christmas');
        expect(resolveSeasonalSkin(local(2026, 7, 15), '?holiday=off', 'spring')).toBeNull();
    });

    it('normalizes persisted preference values safely', () => {
        expect(normalizeSeasonalSkinPreference('auto')).toBe('auto');
        expect(normalizeSeasonalSkinPreference('off')).toBe('off');
        for (const skin of SEASONAL_SKINS) {
            expect(isSeasonalSkin(skin)).toBe(true);
            expect(normalizeSeasonalSkinPreference(skin)).toBe(skin);
        }
        expect(isSeasonalSkin('unknown')).toBe(false);
        expect(normalizeSeasonalSkinPreference('future-holiday-2030')).toBe('auto');
        expect(normalizeSeasonalSkinPreference(null)).toBe('auto');
        expect(normalizeSeasonalSkinPreference(42)).toBe('auto');
    });
});

describe('msUntilNextSeasonalSwitch', () => {
    it('targets the next on/off midnight and never arms a timer that would overflow 32 bits', () => {
        expect(msUntilNextSeasonalSwitch(local(2026, 12, 23, 23, 59, 0))).toBe(60_000 + 250);
        expect(nextSeasonalSwitch(local(2026, 12, 24, 0, 0, 0))).toEqual(local(2026, 12, 27));
        expect(msUntilNextSeasonalSwitch(local(2026, 12, 26, 23, 59, 59))).toBe(1_250);
        // After Christmas the next boundary is the New Year skin (Dec 31).
        expect(nextSeasonalSwitch(local(2026, 12, 27, 0, 0, 0))).toEqual(local(2026, 12, 31));
        // After New Year 2027 (Jan 3), the next holiday is 2027 Spring Festival Eve (Feb 6).
        expect(nextSeasonalSwitch(local(2027, 1, 3, 0, 0, 0))).toEqual(local(2027, 2, 6));
        // Mid-summer gap (Jul 1 -> Aug 18 Qixi) exceeds 32-bit timer cap and returns null.
        expect(nextSeasonalSwitch(local(2026, 7, 1))).toEqual(local(2026, 8, 18));
        expect(msUntilNextSeasonalSwitch(local(2026, 7, 1))).toBeNull();
        // Dec 1 -> Dec 24 fits in one timer; Jan 3 -> Feb 6 (34 days) exceeds 24.85d 32-bit cap.
        expect(msUntilNextSeasonalSwitch(local(2026, 12, 1))).toBeLessThanOrEqual(MAX_TIMER_DELAY_MS);
        expect(msUntilNextSeasonalSwitch(local(2027, 1, 3))).toBeNull();
        expect(msUntilNextSeasonalSwitch(new Date(Number.NaN))).toBeNull();
        expect(MAX_TIMER_DELAY_MS).toBe(2 ** 31 - 1);
    });
});

describe('useSeasonalSkin', () => {
    afterEach(() => {
        vi.useRealTimers();
        __resetSeasonalSkinForTests();
        delete (globalThis as { location?: unknown }).location;
    });

    function Probe({ onValue }: { onValue: (v: string | null) => void }) {
        const skin = useSeasonalSkin();
        onValue(skin);
        return null;
    }

    it('switches on at Dec 24 00:00 and back off at Dec 27 00:00 with one midnight timer', () => {
        vi.useFakeTimers();
        vi.setSystemTime(local(2026, 12, 23, 23, 59, 0));
        const seen: Array<string | null> = [];
        let tree: any;
        act(() => {
            tree = create(React.createElement(React.Fragment, null,
                React.createElement(Probe, { onValue: (v) => seen.push(v) }),
                React.createElement(Probe, { onValue: () => undefined }),
            ));
        });
        expect(seen.at(-1)).toBeNull();
        expect(vi.getTimerCount()).toBe(1);

        act(() => {
            vi.advanceTimersByTime(61_000);
        });
        expect(seen.at(-1)).toBe('christmas');
        expect(vi.getTimerCount()).toBe(1);

        // One timer straight to Dec 27 00:00 reverts it; Dec 31 is 96h away (> 73h arm window).
        act(() => {
            vi.advanceTimersToNextTimer();
        });
        expect(seen.at(-1)).toBeNull();
        expect(new Date().getDate()).toBe(27);
        expect(vi.getTimerCount()).toBe(0);

        act(() => {
            tree.unmount();
        });
        expect(vi.getTimerCount()).toBe(0);
    });

    it('arms no timer outside the season and settles after a finite run of all timers', () => {
        vi.useFakeTimers();
        vi.setSystemTime(local(2026, 7, 15, 9));
        let tree: any;
        act(() => {
            tree = create(React.createElement(Probe, { onValue: () => undefined }));
        });
        expect(vi.getTimerCount()).toBe(0);
        act(() => tree.unmount());

        // A week out from Christmas: still no timer, so fake-timer tests never jump the clock.
        vi.setSystemTime(local(2026, 12, 18, 9));
        act(() => {
            tree = create(React.createElement(Probe, { onValue: () => undefined }));
        });
        expect(vi.getTimerCount()).toBe(0);
        act(() => tree.unmount());

        vi.setSystemTime(local(2026, 12, 23, 9));
        const seen: Array<string | null> = [];
        act(() => {
            tree = create(React.createElement(Probe, { onValue: (v) => seen.push(v) }));
        });
        expect(vi.getTimerCount()).toBe(1);
        act(() => {
            vi.advanceTimersToNextTimer();
        });
        expect(seen.at(-1)).toBe('christmas');
        act(() => {
            vi.runAllTimers();
        });
        expect(seen.at(-1)).toBeNull();
        expect(vi.getTimerCount()).toBe(0);
        act(() => tree.unmount());
    });

    it('reacts immediately to setSeasonalSkinPreference and disarms calendar timers when pinned or off', () => {
        vi.useFakeTimers();
        vi.setSystemTime(local(2026, 12, 23, 23, 59, 0));
        const seen: Array<string | null> = [];
        let tree: any;
        act(() => {
            tree = create(React.createElement(Probe, { onValue: (v) => seen.push(v) }));
        });
        expect(seen.at(-1)).toBeNull();
        expect(vi.getTimerCount()).toBe(1);

        act(() => {
            setSeasonalSkinPreference('midautumn');
        });
        expect(getSeasonalSkinPreference()).toBe('midautumn');
        expect(seen.at(-1)).toBe('midautumn');
        expect(vi.getTimerCount()).toBe(0);

        act(() => {
            setSeasonalSkinPreference('off');
        });
        expect(seen.at(-1)).toBeNull();
        expect(vi.getTimerCount()).toBe(0);

        act(() => {
            setSeasonalSkinPreference('auto');
        });
        expect(seen.at(-1)).toBeNull();
        expect(vi.getTimerCount()).toBe(1);

        act(() => tree.unmount());
    });

    it('returns null without subscribing when disabled', () => {
        vi.useFakeTimers();
        vi.setSystemTime(local(2026, 12, 24, 23, 0));
        const seen: Array<string | null> = [];
        function Off() {
            seen.push(useSeasonalSkin(false));
            return null;
        }
        let tree: any;
        act(() => {
            tree = create(React.createElement(Off));
        });
        expect(seen.at(-1)).toBeNull();
        expect(vi.getTimerCount()).toBe(0);
        act(() => tree.unmount());
    });

    it('keeps a Web ?holiday= preview across in-app navigation that drops the query', () => {
        vi.useFakeTimers();
        vi.setSystemTime(local(2026, 7, 1, 9));
        const seen: Array<string | null> = [];
        (globalThis as { location?: unknown }).location = { search: '?holiday=christmas' };
        let tree: any;
        act(() => {
            tree = create(React.createElement(Probe, { onValue: (v) => seen.push(v) }));
        });
        expect(seen.at(-1)).toBe('christmas');

        (globalThis as { location?: unknown }).location = { search: '' };
        act(() => {
            tree.update(React.createElement(Probe, { onValue: (v) => seen.push(v) }));
        });
        expect(seen.at(-1)).toBe('christmas');

        (globalThis as { location?: unknown }).location = { search: '?holiday=off' };
        act(() => {
            tree.update(React.createElement(Probe, { onValue: (v) => seen.push(v) }));
        });
        expect(seen.at(-1)).toBeNull();
        tree.unmount();
    });
});

describe('Palettes, catalog and greetings across all 12 holidays', () => {
    it('defines every token for light and dark schemes on Christmas, New Year, and all 10 extended skins', () => {
        const xmasKeys = Object.keys(CHRISTMAS_SKIN_PALETTE.light).sort();
        expect(Object.keys(CHRISTMAS_SKIN_PALETTE.dark).sort()).toEqual(xmasKeys);
        for (const scheme of ['light', 'dark'] as const) {
            for (const value of Object.values(CHRISTMAS_SKIN_PALETTE[scheme])) {
                expect(value).toMatch(/^(#[0-9A-F]{6}|rgba\(.+\))$/);
            }
        }
        expect(christmasSkinColors(true).pillText).not.toBe(christmasSkinColors(false).pillText);
        expect(CHRISTMAS_SPARK_OFFSETS).toHaveLength(9);
        const colors = christmasSkinColors(false);
        expect(CHRISTMAS_SPARK_OFFSETS.map((_, i) => christmasSparkColor(colors, i)).slice(0, 3))
            .toEqual([colors.sparkCrimson, colors.sparkGold, colors.sparkFrost]);

        const extendedSkins = Object.keys(HOLIDAY_SKIN_PALETTES) as ExtendedHolidaySkin[];
        expect(extendedSkins).toHaveLength(10);
        for (const skin of extendedSkins) {
            const lightKeys = Object.keys(HOLIDAY_SKIN_PALETTES[skin].light).sort();
            expect(Object.keys(HOLIDAY_SKIN_PALETTES[skin].dark).sort()).toEqual(lightKeys);
            for (const scheme of ['light', 'dark'] as const) {
                for (const value of Object.values(HOLIDAY_SKIN_PALETTES[skin][scheme])) {
                    expect(value, `${skin}.${scheme}`).toMatch(/^(#[0-9A-F]{6}|rgba\(.+\))$/);
                }
            }
            const light = holidaySkinColors(skin, false);
            const dark = holidaySkinColors(skin, true);
            expect(dark.pillText, skin).not.toBe(light.pillText);
            expect(holidaySparkColor(light, 0)).toBe(light.spark1);
            expect(holidaySparkColor(light, 1)).toBe(light.spark2);
            expect(holidaySparkColor(light, 2)).toBe(light.spark3);
        }
    });

    it('provides complete catalog metadata, date windows and localized greetings for all 12 skins', () => {
        expect(SEASONAL_SKINS).toHaveLength(12);
        expect(SEASONAL_SKIN_CATALOG.map((c) => c.id)).toEqual([...SEASONAL_SKINS]);
        for (const skin of SEASONAL_SKINS) {
            const meta = getSeasonalSkinMeta(skin);
            expect(meta.nameZh.length).toBeGreaterThan(0);
            expect(meta.nameEn.length).toBeGreaterThan(0);
            expect(meta.frameTitleZh.length).toBeGreaterThan(0);
            expect(meta.topperTitleZh.length).toBeGreaterThan(0);
            const win = getSeasonalSkinWindow(skin, 2026);
            expect(win, skin).not.toBeNull();
            expect(win!.endExclusive.getTime()).toBeGreaterThan(win!.start.getTime());
            expect(formatSeasonalWindowSpan(skin, 2026, true).length).toBeGreaterThan(0);
            expect(formatSeasonalWindowSpan(skin, 2026, false).length).toBeGreaterThan(0);
            expect(resolveSeasonalGreeting(skin, local(2026, 12, 25), true).length).toBeGreaterThan(0);
            expect(resolveSeasonalGreeting(skin, local(2026, 12, 25), false).length).toBeGreaterThan(0);
        }
    });
});

describe('New Year auto-skin (Dec 31 - Jan 2)', () => {
    afterEach(() => {
        vi.useRealTimers();
        __resetSeasonalSkinForTests();
        delete (globalThis as { location?: unknown }).location;
    });

    it('is active exactly on local Dec 31, Jan 1 and Jan 2, and Christmas is untouched', () => {
        expect(resolveSeasonalSkin(local(2026, 12, 30, 23, 59, 59))).toBeNull();
        expect(resolveSeasonalSkin(local(2026, 12, 31, 0, 0, 0))).toBe('newyear');
        expect(resolveSeasonalSkin(local(2027, 1, 1, 12))).toBe('newyear');
        expect(resolveSeasonalSkin(local(2027, 1, 2, 23, 59, 59))).toBe('newyear');
        expect(resolveSeasonalSkin(local(2027, 1, 3, 0, 0, 0))).toBeNull();
        expect(resolveSeasonalSkin(local(2027, 2, 1))).toBeNull();
        expect(resolveSeasonalSkin(local(2027, 3, 31))).toBeNull();
        for (const day of [24, 25, 26]) expect(resolveSeasonalSkin(local(2026, 12, day, 9))).toBe('christmas');
        for (const day of [27, 28, 29, 30]) expect(resolveSeasonalSkin(local(2026, 12, day, 9))).toBeNull();
    });

    it('honours ?holiday=newyear / new-year / ny and lets ?holiday=off hide it', () => {
        expect(parseHolidayOverride('?holiday=newyear')).toBe('newyear');
        expect(parseHolidayOverride('?holiday=New-Year')).toBe('newyear');
        expect(parseHolidayOverride('?a=1&holiday=NY')).toBe('newyear');
        expect(parseHolidayOverride('?holiday=christmas')).toBe('christmas');
        expect(resolveSeasonalSkin(local(2026, 7, 1), '?holiday=newyear')).toBe('newyear');
        expect(resolveSeasonalSkin(local(2026, 12, 25), '?holiday=ny')).toBe('newyear');
        expect(resolveSeasonalSkin(local(2027, 1, 1), '?holiday=christmas')).toBe('christmas');
        expect(resolveSeasonalSkin(local(2026, 12, 31), '?holiday=off')).toBeNull();
        expect(resolveSeasonalSkin(local(2027, 1, 1), '?holiday=off')).toBeNull();
    });

    it('nextSeasonalSwitch crosses every boundary, including the year rollover', () => {
        expect(nextSeasonalSwitch(local(2026, 12, 23, 9))).toEqual(local(2026, 12, 24));
        expect(nextSeasonalSwitch(local(2026, 12, 25, 9))).toEqual(local(2026, 12, 27));
        expect(nextSeasonalSwitch(local(2026, 12, 28, 9))).toEqual(local(2026, 12, 31));
        expect(nextSeasonalSwitch(local(2026, 12, 31, 0, 0, 0))).toEqual(local(2027, 1, 3));
        expect(nextSeasonalSwitch(local(2026, 12, 31, 23, 59, 59))).toEqual(local(2027, 1, 3));
        expect(nextSeasonalSwitch(local(2027, 1, 1, 9))).toEqual(local(2027, 1, 3));
        expect(nextSeasonalSwitch(local(2027, 1, 2, 23))).toEqual(local(2027, 1, 3));
        expect(nextSeasonalSwitch(local(2027, 1, 3, 9))).toEqual(local(2027, 2, 6));
        expect(msUntilNextSeasonalSwitch(local(2026, 12, 31, 0, 0, 0))).toBe(72 * 3600_000 + 250);
        expect(msUntilNextSeasonalSwitch(local(2027, 1, 2, 23, 59, 59))).toBe(1_250);
    });

    it('switches on at Dec 31 00:00 and off at Jan 3 00:00 with one timer, then settles', () => {
        vi.useFakeTimers();
        vi.setSystemTime(local(2026, 12, 30, 23, 59, 0));
        const seen: Array<string | null> = [];
        function Probe() {
            seen.push(useSeasonalSkin());
            return null;
        }
        let tree: any;
        act(() => {
            tree = create(React.createElement(Probe));
        });
        expect(seen.at(-1)).toBeNull();
        expect(vi.getTimerCount()).toBe(1);
        act(() => {
            vi.advanceTimersByTime(61_000);
        });
        expect(seen.at(-1)).toBe('newyear');
        expect(vi.getTimerCount()).toBe(1);
        act(() => {
            vi.runAllTimers();
        });
        expect(seen.at(-1)).toBeNull();
        expect(new Date().getFullYear()).toBe(2027);
        expect(new Date().getMonth()).toBe(0);
        expect(new Date().getDate()).toBe(3);
        expect(vi.getTimerCount()).toBe(0);
        act(() => tree.unmount());
    });

    it('keeps a ?holiday=newyear preview sticky across route changes; ?holiday=off hides it in season', () => {
        vi.useFakeTimers();
        vi.setSystemTime(local(2026, 12, 18, 9));
        const seen: Array<string | null> = [];
        function Probe() {
            seen.push(useSeasonalSkin());
            return null;
        }
        (globalThis as { location?: unknown }).location = { search: '?holiday=newyear' };
        let tree: any;
        act(() => {
            tree = create(React.createElement(Probe));
        });
        expect(seen.at(-1)).toBe('newyear');
        (globalThis as { location?: unknown }).location = { search: '' };
        act(() => tree.update(React.createElement(Probe)));
        expect(seen.at(-1)).toBe('newyear');
        act(() => tree.unmount());

        __resetSeasonalSkinForTests();
        vi.setSystemTime(local(2027, 1, 1, 9));
        (globalThis as { location?: unknown }).location = { search: '?holiday=off' };
        act(() => {
            tree = create(React.createElement(Probe));
        });
        expect(seen.at(-1)).toBeNull();
        (globalThis as { location?: unknown }).location = { search: '' };
        act(() => tree.update(React.createElement(Probe)));
        expect(seen.at(-1)).toBeNull();
        act(() => tree.unmount());
    });

    it('resolveNewYearGreeting names the year being welcomed', () => {
        expect(resolveNewYearGreeting(local(2026, 12, 18))).toBe('Happy 2027!');
        expect(resolveNewYearGreeting(local(2026, 12, 31, 23, 59))).toBe('Happy 2027!');
        expect(resolveNewYearGreeting(local(2027, 1, 1))).toBe('Happy 2027!');
        expect(resolveNewYearGreeting(local(2027, 1, 2, 23))).toBe('Happy 2027!');
        expect(resolveNewYearGreeting(local(2027, 12, 31))).toBe('Happy 2028!');
    });

    it('NEW_YEAR_SKIN_PALETTE defines every token for both schemes and cycles champagne / gold / coral sparks', () => {
        const keys = Object.keys(NEW_YEAR_SKIN_PALETTE.light).sort();
        expect(Object.keys(NEW_YEAR_SKIN_PALETTE.dark).sort()).toEqual(keys);
        for (const scheme of ['light', 'dark'] as const) {
            for (const value of Object.values(NEW_YEAR_SKIN_PALETTE[scheme])) {
                expect(value).toMatch(/^(#[0-9A-F]{6}|rgba\(.+\))$/);
            }
        }
        expect(newYearSkinColors(true).pillText).not.toBe(newYearSkinColors(false).pillText);
        expect(NEW_YEAR_SPARK_OFFSETS).toHaveLength(9);
        const colors = newYearSkinColors(false);
        expect(NEW_YEAR_SPARK_OFFSETS.map((_, i) => newYearSparkColor(colors, i)).slice(0, 4))
            .toEqual([colors.sparkChampagne, colors.sparkGold, colors.sparkCoral, colors.sparkChampagne]);
    });
});
