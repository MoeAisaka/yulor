/** What people and digital staff each used. Averages per person are always over people alone. */
import type { AccountIdentityFields, IdentityKind } from './accountIdentity';

export interface IdentityUsage {
    /** Accounts that used anything in the range. */
    active: number;
    tokens: number;
    requests: number;
    /** Null where the server does not count them this way. */
    sessions: number | null;
    cost: number | null;
}
export interface IdentityBreakdown { human: IdentityUsage; specialist: IdentityUsage; combined: IdentityUsage }

/** The first of these keys that holds a usable number. */
export function readNumber(source: unknown, keys: readonly string[]): number | null {
    if (!source || typeof source !== 'object') return null;
    for (const key of keys) {
        const value = (source as Record<string, unknown>)[key];
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
    }
    return null;
}

function readUsage(raw: unknown): IdentityUsage | null {
    if (!raw || typeof raw !== 'object') return null;
    const totals = (raw as { totals?: unknown }).totals;
    const read = (...keys: string[]) => readNumber(raw, keys) ?? readNumber(totals, keys);
    const tokens = read('totalTokens', 'tokens');
    const requests = read('requests', 'totalRequests');
    if (tokens === null && requests === null) return null;
    return {
        active: read('activeAccounts', 'activeMembers', 'activeUsers', 'activeCount', 'active', 'accounts', 'members', 'count') ?? 0,
        tokens: tokens ?? 0,
        requests: requests ?? 0,
        sessions: read('sessions', 'totalSessions', 'activeSessions'),
        cost: read('totalCost', 'cost', 'costUsd'),
    };
}

const plus = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);
const add = (a: IdentityUsage, b: IdentityUsage): IdentityUsage => ({ active: a.active + b.active, tokens: a.tokens + b.tokens, requests: a.requests + b.requests, sessions: plus(a.sessions, b.sessions), cost: plus(a.cost, b.cost) });

/** Null when the server does not split its figures, which hides everything built on them. */
export function readIdentityBreakdown(raw: unknown): IdentityBreakdown | null {
    if (!raw || typeof raw !== 'object') return null;
    const { human, specialist, combined } = raw as Record<string, unknown>;
    const people = readUsage(human);
    const staff = readUsage(specialist);
    if (!people || !staff) return null;
    return { human: people, specialist: staff, combined: readUsage(combined) ?? add(people, staff) };
}

type UsageRow = AccountIdentityFields & { totals: { totalTokens: number; requests: number; sessions: number } };

/** The same from the rows themselves, once the server tells whose they are. */
export function breakdownOfRows(rows: readonly UsageRow[]): IdentityBreakdown | null {
    if (!rows.some((row) => row.identityKind)) return null;
    const sum = (kind: IdentityKind) => rows.filter((row) => row.identityKind === kind).reduce<IdentityUsage>((total, { totals }) => add(total, {
        active: totals.totalTokens > 0 || totals.requests > 0 ? 1 : 0, tokens: totals.totalTokens, requests: totals.requests, sessions: totals.sessions, cost: null,
    }), { active: 0, tokens: 0, requests: 0, sessions: 0, cost: null });
    const human = sum('human');
    const specialist = sum('specialist');
    return { human, specialist, combined: add(human, specialist) };
}

/** People's tokens over people who were active; digital staff is in neither number. */
export const tokensPerPerson = ({ human }: IdentityBreakdown): number | null => (human.active > 0 ? human.tokens / human.active : null);
/** Tokens the staff worked through for each one a person did. */
export const staffLeverage = ({ human, specialist }: IdentityBreakdown): number | null => (human.tokens > 0 ? specialist.tokens / human.tokens : null);
