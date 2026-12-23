import { describe, expect, it } from 'vitest';
import {
    MAX_STARRED_SESSIONS,
    getStarredSessionCopy,
    isSessionStarred,
    normalizeStarredSessionIds,
    removeStarredSessionId,
    toggleStarredSessionId,
} from './starredSessions';

describe('starredSessions helpers', () => {
    it('normalizes invalid entries, deduplicates preserving recency, and caps length', () => {
        expect(normalizeStarredSessionIds(null)).toEqual([]);
        expect(normalizeStarredSessionIds(['a', '', '  ', 123, 'b', 'a'])).toEqual(['b', 'a']);

        const over = Array.from({ length: MAX_STARRED_SESSIONS + 10 }, (_, idx) => `s-${idx}`);
        const normalized = normalizeStarredSessionIds(over);
        expect(normalized).toHaveLength(MAX_STARRED_SESSIONS);
        expect(normalized[0]).toBe('s-10');
        expect(normalized[normalized.length - 1]).toBe(`s-${MAX_STARRED_SESSIONS + 9}`);
    });

    it('toggles star state cleanly and respects cap', () => {
        const added = toggleStarredSessionId([], 's1');
        expect(added).toEqual({ next: ['s1'], starred: true });
        expect(isSessionStarred('s1', added.next)).toBe(true);

        const removed = toggleStarredSessionId(added.next, 's1');
        expect(removed).toEqual({ next: [], starred: false });
        expect(isSessionStarred('s1', removed.next)).toBe(false);

        const full = Array.from({ length: MAX_STARRED_SESSIONS }, (_, idx) => `s-${idx}`);
        const capped = toggleStarredSessionId(full, 's-new');
        expect(capped.starred).toBe(true);
        expect(capped.next).toHaveLength(MAX_STARRED_SESSIONS);
        expect(capped.next[0]).toBe('s-1');
        expect(capped.next[capped.next.length - 1]).toBe('s-new');
    });

    it('removes a deleted session id only when present', () => {
        expect(removeStarredSessionId(['a', 'b'], 'c')).toBeNull();
        expect(removeStarredSessionId(['a', 'b'], 'a')).toEqual(['b']);
    });

    it('covers all 11 locales with zero CJK leakage in Western locales', () => {
        const all = ['zh-Hans', 'zh-SG', 'zh-TW', 'zh-HK', 'zh-MO', 'en', 'ja', 'de', 'es', 'fr', 'ru'] as const;
        const western = ['en', 'de', 'es', 'fr', 'ru'] as const;
        for (const loc of all) {
            const copy = getStarredSessionCopy(loc);
            expect(copy.starAction.length).toBeGreaterThan(0);
            expect(copy.unstarAction.length).toBeGreaterThan(0);
            expect(copy.starredToast.length).toBeGreaterThan(0);
            expect(copy.unstarredToast.length).toBeGreaterThan(0);
            expect(copy.starredBadge.length).toBeGreaterThan(0);
        }
        for (const loc of western) {
            const copy = getStarredSessionCopy(loc);
            const joined = Object.values(copy).join(' ');
            expect(/[\u4e00-\u9fff]/.test(joined)).toBe(false);
        }
    });
});
