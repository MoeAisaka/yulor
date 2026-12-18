import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    CHRISTMAS_SKIN_PALETTE,
    CHRISTMAS_SPARK_OFFSETS,
    MAX_TIMER_DELAY_MS,
    __resetSeasonalSkinForTests,
    christmasSkinColors,
    christmasSparkColor,
    msUntilNextSeasonalSwitch,
    NEW_YEAR_SKIN_PALETTE,
    NEW_YEAR_SPARK_OFFSETS,
    newYearSkinColors,
    newYearSparkColor,
    nextSeasonalSwitch,
    resolveNewYearGreeting,
    parseHolidayOverride,
    resolveSeasonalSkin,
    useSeasonalSkin,
} from './seasonalSkin';

const local = (y: number, m: number, d: number, h = 0, min = 0, s = 0) => new Date(y, m - 1, d, h, min, s);

describe('resolveSeasonalSkin', () => {
    it('is active exactly on local Dec 24, 25 and 26', () => {
        expect(resolveSeasonalSkin(local(2026, 12, 23, 23, 59, 59))).toBeNull();
        expect(resolveSeasonalSkin(local(2026, 12, 24, 0, 0, 0))).toBe('christmas');
        expect(resolveSeasonalSkin(local(2026, 12, 25, 12))).toBe('christmas');
        expect(resolveSeasonalSkin(local(2026, 12, 26, 23, 59, 59))).toBe('christmas');
        expect(resolveSeasonalSkin(local(2026, 12, 27, 0, 0, 0))).toBeNull();
        // Same day numbers in other months never match.
        expect(resolveSeasonalSkin(local(2027, 1, 25))).toBeNull();
        expect(resolveSeasonalSkin(local(2027, 11, 25))).toBeNull();
        expect(resolveSeasonalSkin(local(2030, 12, 24))).toBe('christmas');
    });

    it('honours ?holiday=christmas and ?holiday=off on any date', () => {
        expect(resolveSeasonalSkin(local(2026, 7, 1), '?holiday=christmas')).toBe('christmas');
        expect(resolveSeasonalSkin(local(2026, 7, 1), '?foo=1&holiday=Christmas&bar=2')).toBe('christmas');
        expect(resolveSeasonalSkin(local(2026, 12, 25), '?holiday=off')).toBeNull();
        expect(resolveSeasonalSkin(local(2026, 12, 25), '?holiday=unknown')).toBe('christmas');
        expect(resolveSeasonalSkin(local(2026, 7, 1), '?holidays=christmas')).toBeNull();
        expect(resolveSeasonalSkin(local(2026, 7, 1), null)).toBeNull();
        expect(parseHolidayOverride('?holiday=xmas')).toBe('christmas');
        expect(parseHolidayOverride('?holiday=%20OFF')).toBe('off');
        expect(parseHolidayOverride('?holiday=%E0%A4%A')).toBeUndefined();
        expect(parseHolidayOverride('')).toBeUndefined();
    });
});

describe('msUntilNextSeasonalSwitch', () => {
    it('targets the next on/off midnight and never arms a timer that would overflow 32 bits', () => {
        expect(msUntilNextSeasonalSwitch(local(2026, 12, 23, 23, 59, 0))).toBe(60_000 + 250);
        expect(nextSeasonalSwitch(local(2026, 12, 24, 0, 0, 0))).toEqual(local(2026, 12, 27));
        expect(msUntilNextSeasonalSwitch(local(2026, 12, 26, 23, 59, 59))).toBe(1_250);
        // After Christmas the next boundary is the New Year skin (Dec 31), not next Christmas.
        expect(nextSeasonalSwitch(local(2026, 12, 27, 0, 0, 0))).toEqual(local(2026, 12, 31));
        expect(nextSeasonalSwitch(local(2027, 1, 3, 0, 0, 0))).toEqual(local(2027, 12, 24));
        expect(nextSeasonalSwitch(local(2026, 6, 1))).toEqual(local(2026, 12, 24));
        // Dec 1 → Dec 24 fits in one timer; June → Dec does not, and the 32-bit range is respected.
        expect(msUntilNextSeasonalSwitch(local(2026, 12, 1))).toBeLessThanOrEqual(MAX_TIMER_DELAY_MS);
        expect(msUntilNextSeasonalSwitch(local(2026, 6, 1))).toBeNull();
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

        // One timer straight to Dec 27 00:00 reverts it; next Christmas is out of timer range.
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
        vi.setSystemTime(local(2026, 6, 1, 9));
        let tree: any;
        act(() => {
            tree = create(React.createElement(Probe, { onValue: () => undefined }));
        });
        expect(vi.getTimerCount()).toBe(0);
        act(() => tree.unmount());

        // A week out: still no timer, so fake-timer tests never jump the clock to Christmas.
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
        vi.setSystemTime(local(2026, 6, 1, 9));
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

describe('CHRISTMAS_SKIN_PALETTE', () => {
    it('defines every token for both schemes and keeps the dark pill ink distinct', () => {
        const keys = Object.keys(CHRISTMAS_SKIN_PALETTE.light).sort();
        expect(Object.keys(CHRISTMAS_SKIN_PALETTE.dark).sort()).toEqual(keys);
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
    });
});

describe('New Year auto-skin (Dec 31 – Jan 2)', () => {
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
        expect(nextSeasonalSwitch(local(2027, 1, 3, 9))).toEqual(local(2027, 12, 24));
        // Each 72h season fits inside the 73h arm window; the Dec 27 → Dec 31 gap (96h) does not.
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
