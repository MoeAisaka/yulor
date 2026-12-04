import { describe, expect, it } from 'vitest';
import { DELEGATION_LEDGER_LIMIT, DelegationLedgerSchema, mergeDelegationLedgers } from './delegationLedger';

const rows = (start: number, end: number) => Object.fromEntries(Array.from({length: end-start}, (_, n) => [
    `task-${start+n}`, {worker:'W', attempt:2, deadline:100, budgetMinutes:1, dispatch:`d-${start+n}`, state:'rejected'},
]));
describe('approved persistent ledger capacity', () => {
    it('accepts all 1024 records and rejects 1025 without dropping history', () => {
        expect(DELEGATION_LEDGER_LIMIT).toBe(1024);
        expect(DelegationLedgerSchema.parse(rows(0,1024))).toEqual(rows(0,1024));
        expect(DelegationLedgerSchema.safeParse(rows(0,1025)).success).toBe(false);
    });
    it('merges the expanded ledger without changing ownership or limits', () => {
        const left=rows(0,600),right=rows(600,1024);
        expect(mergeDelegationLedgers(left,right)).toEqual({...left,...right});
        expect(left).toEqual(rows(0,600)); expect(right).toEqual(rows(600,1024));
        expect(()=>mergeDelegationLedgers(left,rows(600,1025))).toThrow(/1024/);
    });
    it('retains strictest attempts, deadline, budget and conflict at expanded size', () => {
        const left=rows(0,1024);
        const right={'task-0':{worker:'other',attempt:2,deadline:50,budgetMinutes:1,dispatch:'different',state:'blocked'}};
        const result=mergeDelegationLedgers(left,right);
        expect(Object.keys(result)).toHaveLength(1024);
        expect(result['task-0']).toMatchObject({attempt:2,deadline:50,budgetMinutes:1,conflicted:true});
        expect(left['task-0'].deadline).toBe(100);
    });
});
