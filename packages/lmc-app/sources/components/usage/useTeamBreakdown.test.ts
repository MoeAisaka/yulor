import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchRows = vi.hoisted(() => vi.fn());
vi.mock('@/sync/apiUsage', () => ({ fetchTeamUsageBreakdown: fetchRows }));
vi.mock('@/text', () => ({ t: (key: string) => key }));

import type { IdentityFilter } from '@/utils/lmc/accountIdentity';
import { recordsOfIdentity, useTeamBreakdown, type TeamBreakdownState } from './useTeamBreakdown';

const row = (accountId: string, identityKind?: 'human' | 'specialist') => ({ accountId, identityKind, totals: { totalTokens: 100, requests: 1, sessions: 1 } });
let range = { start: 1, end: 2 };
let seen: TeamBreakdownState;
let tree: any;
const Probe = ({ filter }: { filter: IdentityFilter }) => { seen = useTeamBreakdown(range, 0, true, 'me', filter); return null; };
const show = (filter: IdentityFilter) => act(async () => {
    const node = React.createElement(Probe, { filter });
    if (tree) tree.update(node); else tree = create(node);
});
const ids = () => seen.users!.map((user) => user.accountId);

beforeEach(() => { range = { start: 1, end: 2 }; vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); fetchRows.mockReset(); });
afterEach(async () => { await act(async () => tree.unmount()); tree = null; vi.unstubAllGlobals(); });

describe('useTeamBreakdown by identity', () => {
    it('filters the rows even on a server that ignores the filter, and keeps the split of everyone', async () => {
        const departments = [{ department: 'Design' }];
        fetchRows.mockImplementation(async () => ({ users: [row('ada', 'human'), row('bot', 'specialist')], departments }));
        await show('all');
        expect(fetchRows).toHaveBeenLastCalledWith(1, 2);
        expect([ids(), seen.departments]).toEqual([['ada', 'bot'], departments]);

        await show('human');
        expect(fetchRows).toHaveBeenLastCalledWith(1, 2, 'human');
        // The departments cover everyone, so they do not describe the filtered list.
        expect([ids(), seen.departments]).toEqual([['ada'], null]);
        await show('specialist');
        expect(ids()).toEqual(['bot']);
        expect(seen.identityBreakdown).toMatchObject({ human: { active: 1 }, specialist: { active: 1 } });
        expect([...seen.identityByAccount]).toEqual([['ada', 'human'], ['bot', 'specialist']]);
    });

    it('learns who is who in a new range while only people are shown, and renews the split', async () => {
        const inRange: Record<number, any[]> = {
            1: [row('ada', 'human'), row('bot', 'specialist')],
            3: [row('ada', 'human'), row('bot', 'specialist'), row('late-bot', 'specialist'), row('stranger')],
        };
        // This server does filter, so the filtered answer never mentions the staff.
        fetchRows.mockImplementation(async (start: number, _end: number, filter?: string) => ({ users: inRange[start].filter((user) => !filter || user.identityKind === filter) }));
        await show('human');
        expect(seen.identityBreakdown).toMatchObject({ human: { active: 1 }, specialist: { active: 1 } });
        range = { start: 3, end: 4 };
        await show('human');
        expect(ids()).toEqual(['ada']);
        expect(seen.identityByAccount.get('late-bot')).toBe('specialist');
        expect(seen.identityByAccount.has('stranger')).toBe(false);
        const records = ['ada', 'late-bot', 'stranger', 'unlisted'].map((sessionId) => ({ sessionId }));
        const owners = { ada: 'ada', 'late-bot': 'late-bot', stranger: 'stranger' };
        const of = (filter: IdentityFilter) => recordsOfIdentity(records, filter, owners, seen.identityByAccount).map((record) => record.sessionId);
        expect([of('human'), of('specialist'), of('all').length]).toEqual([['ada'], ['late-bot'], 4]);
        expect(seen.identityBreakdown).toMatchObject({ human: { active: 1, tokens: 100 }, specialist: { active: 2, tokens: 200 } });
        // Back in the first range its figures are asked for again, not kept from before.
        inRange[1] = [row('ada', 'human'), row('bot', 'specialist'), row('new-bot', 'specialist')];
        range = { start: 1, end: 2 };
        await show('human');
        expect(seen.identityBreakdown).toMatchObject({ specialist: { active: 2 } });
    });

    it('takes an account without an identity for neither, also where the server ignores the filter', async () => {
        fetchRows.mockResolvedValue({ users: [row('ada', 'human'), row('stranger'), row('bot', 'specialist')] });
        await show('human');
        expect(ids()).toEqual(['ada']);
        await show('specialist');
        expect(ids()).toEqual(['bot']);
        expect(seen.identityBreakdown).toMatchObject({ human: { active: 1 }, specialist: { active: 1 } });
    });

    it('drops stale identity when an account appears without identityKind in a new range', async () => {
        const inRange: Record<number, any[]> = {
            1: [row('ada', 'human'), row('bot', 'specialist')],
            3: [row('ada'), row('bot', 'specialist')],
        };
        fetchRows.mockImplementation(async (start: number, _end: number, filter?: string) => ({
            users: inRange[start].filter((user) => !filter || user.identityKind === filter),
        }));
        await show('human');
        expect(seen.identityByAccount.get('ada')).toBe('human');
        range = { start: 3, end: 4 };
        await show('human');
        expect(seen.identityByAccount.has('ada')).toBe(false);
        expect(seen.identityByAccount.get('bot')).toBe('specialist');
        const records = [{ sessionId: 's-ada' }, { sessionId: 's-bot' }];
        const owners = { 's-ada': 'ada', 's-bot': 'bot' };
        expect(recordsOfIdentity(records, 'human', owners, seen.identityByAccount)).toEqual([]);
        expect(recordsOfIdentity(records, 'specialist', owners, seen.identityByAccount).map((r) => r.sessionId)).toEqual(['s-bot']);
    });

    it('shows everyone as before when the server says nothing about identity', async () => {
        fetchRows.mockResolvedValue({ users: [row('ada'), row('bo')] });
        await show('all');
        expect([ids(), seen.identityBreakdown, seen.identityByAccount.size, seen.error]).toEqual([['ada', 'bo'], null, 0, '']);
    });
});
