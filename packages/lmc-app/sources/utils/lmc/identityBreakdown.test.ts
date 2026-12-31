import { describe, expect, it } from 'vitest';
import { breakdownOfRows, readIdentityBreakdown, staffLeverage, tokensPerPerson } from './identityBreakdown';

const row = (identityKind: 'human' | 'specialist' | undefined, totalTokens: number, requests = 1) => ({ identityKind, totals: { totalTokens, requests, sessions: 1 } });

describe('identity breakdown', () => {
    it('reads what the server sends', () => {
        const split = readIdentityBreakdown({
            human: { accounts: 9, activeAccounts: 4, totalTokens: 800, totalCost: 2, requests: 40 },
            specialist: { accounts: 3, activeAccounts: 2, totalTokens: 1600, totalCost: 1, requests: 20 },
            tokensPerActiveHuman: 200,
        })!;
        expect(split.human).toEqual({ active: 4, tokens: 800, requests: 40, sessions: null, cost: 2 });
        expect(split.combined).toMatchObject({ active: 6, tokens: 2400, requests: 60, cost: 3 });
        // Six accounts were active, but only the four people divide the people's own tokens.
        expect(tokensPerPerson(split)).toBe(200);
        expect(staffLeverage(split)).toBe(2);
    });

    it('is absent, not zero, when the server does not tell them apart', () => {
        for (const raw of [undefined, null, 'x', {}, { human: { totalTokens: 1 } }, { human: {}, specialist: {} }]) expect(readIdentityBreakdown(raw)).toBeNull();
        expect(breakdownOfRows([row(undefined, 10)])).toBeNull();
    });

    it('adds up the rows, leaving idle accounts out of the active count', () => {
        const split = breakdownOfRows([row('human', 100), row('human', 0, 0), row('specialist', 50)])!;
        expect([split.human.active, split.specialist.active, split.human.tokens]).toEqual([1, 1, 100]);
        expect(tokensPerPerson(split)).toBe(100);
        const staffOnly = breakdownOfRows([row('specialist', 50)])!;
        expect([tokensPerPerson(staffOnly), staffLeverage(staffOnly)]).toEqual([null, null]);
    });
});
