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
    nextSeasonalSwitch,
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
        expect(nextSeasonalSwitch(local(2026, 12, 27, 0, 0, 0))).toEqual(local(2027, 12, 24));
        expect(nextSeasonalSwitch(local(2026, 6, 1))).toEqual(local(2026, 12, 24));
        // Dec 1 → Dec 24 fits in one timer; June → Dec does not, and the 32-bit range is respected.
        expect(msUntilNextSeasonalSwitch(local(2026, 12, 1))).toBeLessThanOrEqual(MAX_TIMER_DELAY_MS);
        expect(msUntilNextSeasonalSwitch(local(2026, 6, 1))).toBeNull();
        expect(msUntilNextSeasonalSwitch(local(2026, 12, 27))).toBeNull();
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
