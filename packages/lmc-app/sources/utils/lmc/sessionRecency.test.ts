import { describe, expect, it } from 'vitest';
import { getSessionRecencyCopy, localDayNumber, resolveSessionRecency } from './sessionRecency';

const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();

describe('resolveSessionRecency', () => {
    it('counts calendar days, not hours', () => {
        const now = at(25, 0, 30);
        expect(resolveSessionRecency(at(25, 0, 1), now)).toBe('today');
        // Half an hour ago, but the date has changed.
        expect(resolveSessionRecency(at(24, 23, 59), now)).toBe('yesterday');
        expect(resolveSessionRecency(at(24, 0, 0), now)).toBe('yesterday');
        expect(resolveSessionRecency(at(23, 23, 59), now)).toBe('day_before');
        expect(resolveSessionRecency(at(23, 0, 0), now)).toBe('day_before');
        expect(resolveSessionRecency(at(22, 23, 59), now)).toBeNull();
        expect(resolveSessionRecency(at(23, 0, 0), at(25, 23, 59))).toBe('day_before');
        expect(resolveSessionRecency(new Date(2026, 11, 31, 22).getTime(), new Date(2027, 0, 1, 9).getTime())).toBe('yesterday');
    });

    it('forgives a slightly fast clock and refuses a wrong one', () => {
        const now = at(25, 23, 58);
        expect(resolveSessionRecency(now + 60_000, now)).toBe('today');
        // Three minutes ahead lands on tomorrow, and is still today.
        expect(resolveSessionRecency(now + 3 * 60_000, now)).toBe('today');
        expect(resolveSessionRecency(now + 5 * 60_000, now)).toBe('today');
        expect(resolveSessionRecency(now + 5 * 60_000 + 1, now)).toBeNull();
        for (const bad of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY, 0, -1]) expect(resolveSessionRecency(bad, now)).toBeNull();
        expect(resolveSessionRecency(now, Number.NaN)).toBeNull();
    });

    it('numbers neighbouring days one apart all year, clock changes included', () => {
        for (let day = 1; day <= 366; day += 1) expect(localDayNumber(new Date(2026, 0, day + 1, 0, 5).getTime()) - localDayNumber(new Date(2026, 0, day, 23, 55).getTime())).toBe(1);
    });

    it('has short labels for every language, without Chinese in the others', () => {
        for (const code of ['zh-Hans', 'zh-SG', 'zh-TW', 'zh-HK', 'zh-MO']) expect(getSessionRecencyCopy(code)).toEqual({ today: '今天', yesterday: '昨天', day_before: '前天' });
        expect(getSessionRecencyCopy('en')).toEqual({ today: 'Today', yesterday: 'Yesterday', day_before: '2d ago' });
        expect(getSessionRecencyCopy(null)).toEqual(getSessionRecencyCopy('en'));
        expect(getSessionRecencyCopy('ja').yesterday).toBe('昨日');
        for (const code of ['en', 'de', 'es', 'fr', 'ru']) {
            const labels = Object.values(getSessionRecencyCopy(code));
            expect(new Set(labels).size).toBe(3);
            expect(labels.join('')).not.toMatch(/[\u3400-\u9fff]/);
        }
    });
});
