// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ accountRequest: vi.fn(), token: 'tok-a' as string | null }));
vi.mock('./apiAccounts', () => ({ accountRequest: mocks.accountRequest }));
vi.mock('./sync', () => ({ sync: { getCredentials: () => (mocks.token ? { token: mocks.token } : null) } }));

import {
    decideLiaison,
    fetchExecutiveIntelligence,
    fetchLiaisonDirectory,
    handleRealtimeLiaisonChanged,
    refreshLiaison,
    resetLiaisonStoreForTests,
    sendLiaisonRequest,
    updateLiaisonPrefs,
    useLiaisonPendingCount,
    useLiaisonStore,
    type LiaisonRequest,
    type LiaisonStoreState,
} from './apiLiaison';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const request = (id: string, patch: Partial<LiaisonRequest> = {}) => ({ id, status: 'awaiting_owner_approval', kind: 'coordinate', fromAccountId: 'b', toAccountId: 'a', subject: id, question: 'q', ...patch }) as LiaisonRequest;
const prefs = (patch = {}) => { const own = { enabled: true, autoReadOnlyReply: true, shareWorkDigest: true, updatedAt: 1, ...patch }; return { adminAllowed: true, prefs: own, effective: own }; };
const server = { incoming: [] as LiaisonRequest[], outgoing: [] as LiaisonRequest[], pending: 0 };
const paths = () => mocks.accountRequest.mock.calls.map(([path, init]) => `${init?.method ?? 'GET'} ${path}`);
const settle = () => act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); });

let seen: { pane: LiaisonStoreState | null; count: number | null };
async function watch(what: { pane?: boolean; count?: boolean }) {
    const root = createRoot(document.createElement('div'));
    function Watch() {
        seen.pane = useLiaisonStore(what.pane === true);
        seen.count = useLiaisonPendingCount(what.count === true);
        return null;
    }
    await act(async () => { root.render(React.createElement(Watch)); });
    await settle();
    return () => act(async () => { root.unmount(); });
}

beforeEach(() => {
    resetLiaisonStoreForTests();
    mocks.token = 'tok-a';
    seen = { pane: null, count: null };
    Object.assign(server, { incoming: [request('r1')], outgoing: [], pending: 1 });
    mocks.accountRequest.mockReset().mockImplementation(async (path: string) => {
        if (path.endsWith('/prefs')) return prefs();
        if (path.includes('direction=incoming')) return { items: server.incoming, pendingApprovalCount: server.pending };
        if (path.includes('direction=outgoing')) return { items: server.outgoing, pendingApprovalCount: server.pending };
        throw new Error(`unexpected ${path}`);
    });
});

describe('apiLiaison store', () => {
    it('asks for nothing while liaison is not available, even when an event arrives', async () => {
        await watch({});
        handleRealtimeLiaisonChanged();
        await settle();
        expect(paths()).toEqual([]);
        expect([seen.count, seen.pane!.loaded]).toEqual([0, false]);
    });

    it('asks only for the figure behind a button, and for everything in the open pane', async () => {
        await watch({ count: true });
        expect(paths()).toEqual(['GET /v1/lmc/liaison/requests?direction=incoming&limit=1']);
        expect(seen.count).toBe(1);
        await watch({ pane: true });
        expect(paths().slice(1).sort()).toEqual(['GET /v1/lmc/liaison/prefs', 'GET /v1/lmc/liaison/requests?direction=incoming&limit=100', 'GET /v1/lmc/liaison/requests?direction=outgoing&limit=100']);
        expect(seen.pane).toMatchObject({ loaded: true, loading: false, pendingApprovalCount: 1, error: null });
    });

    it('refreshes on a server event, tells the directory to ask again, and stops once nobody looks', async () => {
        const leave = await watch({ pane: true });
        server.pending = 3;
        await act(async () => { handleRealtimeLiaisonChanged(); });
        await settle();
        expect(seen.pane).toMatchObject({ pendingApprovalCount: 3, revision: 1 });
        await leave();
        mocks.accountRequest.mockClear();
        handleRealtimeLiaisonChanged();
        await settle();
        expect(paths()).toEqual([]);
    });

    it('never shows one account the requests of another', async () => {
        await watch({ pane: true });
        let answer!: (value: unknown) => void;
        mocks.accountRequest.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
        await act(async () => { void refreshLiaison({ force: true }); });
        mocks.token = null;
        await act(async () => { void refreshLiaison(); });
        expect(seen.pane).toMatchObject({ loaded: false, incoming: [], pendingApprovalCount: 0 });
        await act(async () => { answer({ items: [request('late')], pendingApprovalCount: 9 }); });
        expect(seen.pane!.pendingApprovalCount).toBe(0);
    });

    it('moves a switch at once and puts it back when the server refuses', async () => {
        await watch({ pane: true });
        mocks.accountRequest.mockImplementationOnce(async () => prefs({ autoReadOnlyReply: false }));
        await act(async () => { await updateLiaisonPrefs({ autoReadOnlyReply: false }); });
        expect(mocks.accountRequest).toHaveBeenLastCalledWith('/v1/lmc/liaison/prefs', { method: 'PATCH', body: '{"autoReadOnlyReply":false}' });
        expect(seen.pane!.prefs!.effective.autoReadOnlyReply).toBe(false);
        mocks.accountRequest.mockImplementationOnce(async () => { throw new Error('no'); });
        await act(async () => { await expect(updateLiaisonPrefs({ shareWorkDigest: false })).rejects.toThrow('no'); });
        expect(seen.pane!.prefs!.prefs.shareWorkDigest).toBe(true);
    });

    it('shows a decision at once, and how it ended when someone else was first', async () => {
        await watch({ pane: true });
        const answered = request('r1', { status: 'answered', answer: 'Done' });
        mocks.accountRequest.mockImplementationOnce(async () => { Object.assign(server, { incoming: [answered], pending: 0 }); return { request: answered }; });
        await act(async () => { await decideLiaison('r1', { decision: 'manual_reply', message: 'Done' }); });
        expect(mocks.accountRequest).toHaveBeenCalledWith('/v1/lmc/liaison/requests/r1/decision', { method: 'POST', body: '{"decision":"manual_reply","message":"Done"}' });
        await settle();
        expect(seen.pane).toMatchObject({ pendingApprovalCount: 0, incoming: [{ status: 'answered' }] });

        server.incoming = [request('r2', { status: 'declined' })];
        mocks.accountRequest.mockImplementationOnce(async () => { throw Object.assign(new Error('late'), { status: 409, code: 'already_resolved' }); });
        await act(async () => { await expect(decideLiaison('r2', { decision: 'decline' })).rejects.toThrow('late'); });
        await settle();
        expect(seen.pane!.incoming[0]).toMatchObject({ id: 'r2', status: 'declined' });
    });

    it('lists a new request under what was sent', async () => {
        await watch({ pane: true });
        const mine = request('mine', { fromAccountId: 'a', toAccountId: 'b' });
        server.outgoing = [mine];
        mocks.accountRequest.mockImplementationOnce(async () => ({ request: mine, duplicate: false, routing: 'auto_readonly_dispatched' }));
        await act(async () => { await sendLiaisonRequest({ toAccountId: 'b', kind: 'readonly_query', subject: 's', question: 'q' }); });
        await settle();
        expect(seen.pane!.outgoing.map((item) => item.id)).toEqual(['mine']);
    });
});

describe('queries', () => {
    it('names sources the way the server spells them, and leaves the filter out for all of them', async () => {
        mocks.accountRequest.mockResolvedValue({});
        await fetchExecutiveIntelligence({ q: ' road map ', sources: ['briefingsRoutines', 'openWorkDigests'], limit: 99 });
        await fetchExecutiveIntelligence({ q: 'x'.repeat(300) });
        const [first, second] = mocks.accountRequest.mock.calls.map(([path]) => new URL(path, 'http://x').searchParams);
        expect(Object.fromEntries(first)).toEqual({ q: 'road map', sources: 'briefings_routines,open_work_digests', limit: '20' });
        expect([second.get('q')!.length, second.has('sources')]).toEqual([160, false]);
        await fetchExecutiveIntelligence({ sources: ['memberSessions'], identityFilter: 'specialist' });
        await fetchExecutiveIntelligence({ sources: ['memberSessions'], identityFilter: 'all' });
        const [staff, everyone] = mocks.accountRequest.mock.calls.slice(-2).map(([path]) => new URL(path, 'http://x').searchParams);
        expect([staff.get('sources'), staff.get('identityFilter'), everyone.has('identityFilter')]).toEqual(['member_sessions', 'specialist', false]);
        await fetchLiaisonDirectory({ q: '' });
        expect(mocks.accountRequest).toHaveBeenLastCalledWith('/v1/lmc/liaison/directory', undefined);
    });
});
