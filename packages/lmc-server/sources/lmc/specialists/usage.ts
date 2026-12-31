import { identityKind, type IdentityAccount, type IdentityFilter } from './identity';

export function identityUsage(accounts: IdentityAccount[], filter: IdentityFilter = 'all') {
    const rows = new Map(accounts.map(a => [a.id, { kind: identityKind(a), tokens: 0, requests: 0, cost: 0 }]));
    const matches = (id: string) => rows.has(id) && (filter === 'all' || rows.get(id)?.kind === filter);
    function record(id: string, tokens: number, requests: number, cost?: unknown) {
        const row = rows.get(id);
        if (!row) return;
        row.tokens += tokens;
        row.requests += requests;
        if (typeof cost === 'number' && Number.isFinite(cost) && cost > 0) row.cost += cost;
    }
    function summary() {
        const empty = () => ({ accounts: 0, activeAccounts: 0, totalTokens: 0, totalCost: 0, requests: 0 });
        const identityBreakdown = { human: empty(), specialist: empty(), combined: empty() };
        for (const row of rows.values()) {
            for (const bucket of [identityBreakdown[row.kind], identityBreakdown.combined]) {
                bucket.accounts++;
                if (row.tokens || row.requests) bucket.activeAccounts++;
                bucket.totalTokens += row.tokens;
                bucket.totalCost += row.cost;
                bucket.requests += row.requests;
            }
        }
        const selected = identityBreakdown[filter === 'all' ? 'combined' : filter];
        const denominator = identityBreakdown.human.activeAccounts;
        return { identityFilter: filter, identityBreakdown,
            tokensPerActiveHuman: denominator ? selected.totalTokens / denominator : 0,
            costPerActiveHuman: denominator ? selected.totalCost / denominator : 0 };
    }
    return { record, matches, summary, cost: (id: string) => rows.get(id)?.cost ?? 0 };
}
