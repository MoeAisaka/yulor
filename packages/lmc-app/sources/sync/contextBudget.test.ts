import { describe, expect, it } from 'vitest';
import { formatContextChars, resolveContextBudget } from './contextBudget';

describe('resolveContextBudget', () => {
    it('returns null for older servers that report no budget', () => {
        expect(resolveContextBudget(undefined)).toBeNull();
        expect(resolveContextBudget({})).toBeNull();
        expect(resolveContextBudget({ contextCharsTotal: 10 })).toBeNull();
        expect(resolveContextBudget({ contextCharsTotal: 10, contextCharsLimit: 0 })).toBeNull();
    });

    it('stays quiet below 75% and flags near-limit usage from 75%', () => {
        expect(resolveContextBudget({ contextCharsTotal: 20_000, contextCharsLimit: 64_000 })).toMatchObject({ nearLimit: false, truncated: false });
        expect(resolveContextBudget({ contextCharsTotal: 48_000, contextCharsLimit: 64_000 })).toMatchObject({ nearLimit: true, truncated: false, ratio: 0.75 });
    });

    it('marks truncation when over the cap or when the server says so', () => {
        expect(resolveContextBudget({ contextCharsTotal: 70_000, contextCharsLimit: 64_000 })).toMatchObject({ truncated: true, nearLimit: true });
        expect(resolveContextBudget({ contextCharsTotal: 1_000, contextCharsLimit: 64_000, contextsTruncated: true })).toMatchObject({ truncated: true });
        expect(resolveContextBudget({ contextsTruncated: true })).toMatchObject({ truncated: true, limit: 0 });
    });
});

describe('formatContextChars', () => {
    it('uses compact thousands', () => {
        expect(formatContextChars(900)).toBe('900');
        expect(formatContextChars(48_210)).toBe('48.2K');
        expect(formatContextChars(64_000)).toBe('64K');
    });
});
