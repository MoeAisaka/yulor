// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ accountRequest: vi.fn(), token: 'tok-a' as string | null }));
vi.mock('./apiAccounts', () => ({ accountRequest: mocks.accountRequest }));
vi.mock('./sync', () => ({ sync: { getCredentials: () => (mocks.token ? { token: mocks.token } : null) } }));

import {
    cancelSpecialistRun, decideSpecialistRun, fetchSpecialistCreatorOptions, removeMemberSpecialist, reviewSpecialistPublish, saveMemberSpecialist, uploadSpecialistAvatar, dispatchSpecialist, fetchSpecialistRuns, handleRealtimeSpecialistsChanged, patchSpecialist, refreshSpecialists,
    removeSpecialist, resetSpecialistsStoreForTests, isSpecialistCreationGated, runSpecialistScheduleNow, saveSpecialist, useSpecialistHrGate, useSpecialistsPendingCount, useSpecialistsRoster, useSpecialistsStore,
    type DigitalSpecialist, type SpecialistRun, type SpecialistsState,
} from './apiSpecialists';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const run = (id: string, patch: Partial<SpecialistRun> = {}) => ({ id, specialistId: 'sp_a', status: 'completed', triggerKind: 'manual', inputTitle: id, canApprove: true, canCancel: false, pendingApproval: null, deliverables: [], approvalHistory: [], ...patch }) as unknown as SpecialistRun;
const waiting = (id: string) => run(id, { status: 'needs_approval', pendingApproval: { id: `ap-${id}` } as SpecialistRun['pendingApproval'] });
const specialist = (id: string, patch: Partial<DigitalSpecialist> = {}) => ({ id, name: id, enabled: true, ...patch }) as DigitalSpecialist;
const server = { specialists: [] as DigitalSpecialist[], runs: [] as SpecialistRun[], pending: 0 };
const paths = () => mocks.accountRequest.mock.calls.map(([path, init]) => `${init?.method ?? 'GET'} ${path}`);
const settle = () => act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); });
const FULL = ['GET /v1/lmc/specialists', 'GET /v1/lmc/specialists/runs?limit=150'];
const COUNT = 'GET /v1/lmc/specialists/runs?pendingApproval=1&limit=1';

let seen: { pane: SpecialistsState | null; count: number | null };
const roots: Array<() => Promise<void>> = [];
async function watch(what: { pane?: boolean; count?: boolean }) {
    const root = createRoot(document.createElement('div'));
    function Pane() { seen.pane = useSpecialistsStore(); return null; }
    function Count() { seen.count = useSpecialistsPendingCount(what.count === true); return null; }
    await act(async () => { root.render(React.createElement(React.Fragment, null, what.pane ? React.createElement(Pane) : null, React.createElement(Count))); });
    await settle();
    const leave = async () => { await act(async () => { root.unmount(); }); };
    roots.push(leave);
    return leave;
}

beforeEach(() => {
    resetSpecialistsStoreForTests();
    mocks.token = 'tok-a';
    seen = { pane: null, count: null };
    Object.assign(server, { specialists: [specialist('sp_a')], runs: [waiting('sr_1')], pending: 1 });
    mocks.accountRequest.mockReset().mockImplementation(async (path: string) => {
        if (path === '/v1/lmc/specialists') return { canManage: true, pendingApprovalsCount: server.pending, defaultWebhookTemplate: 'T', specialists: server.specialists };
        if (path.startsWith('/v1/lmc/specialists/runs?')) return { runs: server.runs, pendingApprovalsCount: server.pending };
        throw new Error(`unexpected ${path}`);
    });
});
afterEach(async () => { for (const leave of roots.splice(0)) await leave(); vi.useRealTimers(); });

describe('apiSpecialists store', () => {
    it('answers the automation button with one request that brings the roster and the figure together', async () => {
        let roster: DigitalSpecialist[] = [];
        function Button() { roster = useSpecialistsRoster(); seen.count = useSpecialistsPendingCount(); return null; }
        const root = createRoot(document.createElement('div'));
        roots.push(async () => { await act(async () => { root.unmount(); }); });
        await act(async () => { root.render(React.createElement(Button)); });
        await settle();
        expect([paths(), roster.map((item) => item.id), seen.count]).toEqual([['GET /v1/lmc/specialists'], ['sp_a'], 1]);
        // The open pane still needs the ledger, however fresh the roster is.
        await watch({ pane: true });
        expect(paths().slice(1)).toEqual(FULL);
        expect(seen.pane?.loaded).toBe(true);
    });

    it('still brings the roster when a plain figure was asked for first', async () => {
        await watch({ count: true });
        const root = createRoot(document.createElement('div'));
        roots.push(async () => { await act(async () => { root.unmount(); }); });
        await act(async () => { root.render(React.createElement(() => { useSpecialistsRoster(); return null; })); });
        await settle();
        expect(paths()).toEqual([COUNT, 'GET /v1/lmc/specialists']);
    });

    it('asks for nothing when nobody looks, even when an event arrives', async () => {
        await watch({});
        handleRealtimeSpecialistsChanged();
        await settle();
        expect([paths(), seen.count]).toEqual([[], 0]);
    });

    it('asks only for the figure behind a button, follows the socket, and never polls', async () => {
        vi.useFakeTimers();
        await watch({ count: true });
        expect([paths(), seen.count]).toEqual([[COUNT], 1]);
        server.pending = 4;
        await act(async () => { handleRealtimeSpecialistsChanged(); });
        await settle();
        expect([paths(), seen.count]).toEqual([[COUNT, COUNT], 4]);
        await act(async () => { vi.advanceTimersByTime(300_000); });
        expect(paths()).toHaveLength(2);
    });

    it('loads the roster and the ledger in the open pane, and looks again only while a run is under way', async () => {
        vi.useFakeTimers();
        const leave = await watch({ pane: true });
        expect(paths().sort()).toEqual(FULL);
        expect(seen.pane).toMatchObject({ loaded: true, loading: false, canManage: true, defaultWebhookTemplate: 'T', pendingApprovalsCount: 1, error: null });
        server.runs = [run('sr_1')];
        await act(async () => { vi.advanceTimersByTime(20_000); });
        await settle();
        expect(paths()).toHaveLength(4);
        await act(async () => { vi.advanceTimersByTime(200_000); });
        expect(paths()).toHaveLength(4);
        await leave();
        handleRealtimeSpecialistsChanged();
        expect(paths()).toHaveLength(4);
    });

    it('never shows one account the runs of another', async () => {
        await watch({ pane: true });
        mocks.accountRequest.mockImplementation(async (path: string) => path === '/v1/lmc/specialists'
            ? { specialists: [], reliabilityOverview: { totalRuns7d: 13 } } : { runs: [] });
        await act(async () => { await refreshSpecialists({ force: true }); });
        expect(seen.pane?.reliabilityOverview?.totalRuns7d).toBe(13);
        let answer!: (value: unknown) => void;
        mocks.accountRequest.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
        await act(async () => { void refreshSpecialists({ force: true }); });
        mocks.token = null;
        await act(async () => { void refreshSpecialists(); });
        expect(seen.pane).toMatchObject({ loaded: false, specialists: [], runs: [], pendingApprovalsCount: 0 });
        expect(seen.pane?.reliabilityOverview).toBeUndefined();
        await act(async () => { answer({ runs: [run('late')], pendingApprovalsCount: 9 }); });
        expect(seen.pane!.pendingApprovalsCount).toBe(0);
    });

    it('settles an approval at once, and shows how it ended when someone else was first', async () => {
        await watch({ pane: true, count: true });
        mocks.accountRequest.mockImplementationOnce(async () => { Object.assign(server, { runs: [run('sr_1', { status: 'running' })], pending: 0 }); return { ok: true, run: server.runs[0] }; });
        await act(async () => { await decideSpecialistRun('sr_1', { approvalId: 'ap-sr_1', decision: 'approve', note: 'ok' }); });
        const [path, init] = mocks.accountRequest.mock.calls.find(([, options]) => options?.method === 'POST')!;
        expect([path, init.body]).toEqual(['/v1/lmc/specialists/runs/sr_1/decision', '{"approvalId":"ap-sr_1","decision":"approve","note":"ok"}']);
        await settle();
        expect([seen.pane!.runs[0].status, seen.count]).toEqual(['running', 0]);

        server.runs = [run('sr_1', { status: 'cancelled' })];
        mocks.accountRequest.mockImplementationOnce(async () => { throw Object.assign(new Error('late'), { status: 409, code: 'specialist_run_terminal' }); });
        await act(async () => { await expect(cancelSpecialistRun('sr_1')).rejects.toThrow('late'); });
        await settle();
        expect(seen.pane!.runs[0].status).toBe('cancelled');
    });

    it('puts a new run on top, and finds the ledger entry of one that could not start', async () => {
        await watch({ pane: true });
        const started = run('sr_2', { status: 'running', sessionId: 's1' });
        mocks.accountRequest.mockImplementationOnce(async () => { server.runs = [started, ...server.runs]; return { ok: true, run: started }; });
        await act(async () => { expect((await dispatchSpecialist('sp_a', { title: 'Check', prompt: 'Do it' })).id).toBe('sr_2'); });
        await settle();
        expect(seen.pane!.runs.map((item) => item.id)).toEqual(['sr_2', 'sr_1']);

        const failed = run('sr_3', { status: 'failed', inputTitle: 'Again', error: 'offline' });
        mocks.accountRequest.mockImplementationOnce(async () => { server.runs = [failed, run('sr_0', { status: 'failed', inputTitle: 'Other' })]; throw Object.assign(new Error('bad gateway'), { status: 502 }); });
        await act(async () => { expect(await dispatchSpecialist('sp_a', { title: 'Again', prompt: 'Do it' })).toMatchObject({ id: 'sr_3', error: 'offline' }); });
        expect(paths()).toContain('GET /v1/lmc/specialists/runs?specialistId=sp_a&status=failed&limit=5');

        // A bad gateway that left nothing on the ledger stays an error.
        mocks.accountRequest.mockImplementationOnce(async () => { server.runs = []; throw Object.assign(new Error('proxy'), { status: 502 }); });
        await act(async () => { await expect(runSpecialistScheduleNow('sp_a')).rejects.toThrow('proxy'); });
    });

    it('hands the one-time secret to the caller and keeps no copy', async () => {
        await watch({ pane: true });
        server.specialists = [specialist('sp_a', { name: 'Renamed' })];
        mocks.accountRequest.mockImplementationOnce(async () => ({ specialist: server.specialists[0], webhookSecret: 'once-only' }));
        await act(async () => { expect((await saveSpecialist('sp_a', { rotateWebhookSecret: true })).webhookSecret).toBe('once-only'); });
        await settle();
        expect(mocks.accountRequest).toHaveBeenCalledWith('/v1/lmc/specialists/admin/sp_a', { method: 'PATCH', body: '{"rotateWebhookSecret":true}' });
        expect(seen.pane!.specialists[0].name).toBe('Renamed');
        expect(JSON.stringify(seen.pane)).not.toContain('once-only');

        server.specialists = [];
        mocks.accountRequest.mockImplementationOnce(async () => ({ ok: true }));
        await act(async () => { await removeSpecialist('sp_a'); });
        await settle();
        expect(seen.pane!.specialists).toEqual([]);
    });
});

describe('self-service', () => {
    it('knows who may create and what waits for a reviewer, also from an older server', async () => {
        await watch({ pane: true });
        expect(seen.pane).toMatchObject({ canCreateSpecialist: true, canReviewPublish: false, pendingPublishReviewCount: 0 });
        mocks.accountRequest.mockImplementation(async (path: string) => (path === '/v1/lmc/specialists'
            ? { canManage: false, canCreateSpecialist: true, canReviewPublish: true, pendingPublishReviewCount: 2, pendingApprovalsCount: 0, specialists: [] }
            : { runs: [], pendingApprovalsCount: 0 }));
        await act(async () => { await refreshSpecialists({ force: true }); });
        expect(seen.pane).toMatchObject({ canManage: false, canCreateSpecialist: true, canReviewPublish: true, pendingPublishReviewCount: 2 });
    });

    it('sends members, and only members, through Cyber HR while one is on duty', async () => {
        const gates: any[] = [];
        // Fail-closed before the roster arrives from the server.
        expect(isSpecialistCreationGated()).toBe(true);
        await watch({ pane: true });
        expect(seen.pane).toMatchObject({ hrGateEnforced: false, hrSpecialistId: null, hrSpecialistName: null });
        expect(isSpecialistCreationGated()).toBe(false);
        const extra = document.createElement('div');
        const probe = createRoot(extra);
        await act(async () => { probe.render(React.createElement(() => { gates.push(useSpecialistHrGate()); return null; })); });
        const answer = async (roster: object) => {
            mocks.accountRequest.mockImplementation(async (path: string) => (path === '/v1/lmc/specialists' ? { pendingApprovalsCount: 0, specialists: [{ ...specialist('sp_hr'), name: 'Hana' }], ...roster } : { runs: [], pendingApprovalsCount: 0 }));
            await act(async () => { await refreshSpecialists({ force: true }); });
            return gates[gates.length - 1];
        };
        const hr = { hrGateEnforced: true, hrSpecialistId: 'sp_hr', hrSpecialistName: 'Hana HR' };
        expect(await answer({ canManage: false, canCreateSpecialist: false, ...hr })).toMatchObject({ enforced: true, gated: true, ready: true, canCreate: false, id: 'sp_hr', name: 'Hana HR', specialist: { id: 'sp_hr' } });
        expect(isSpecialistCreationGated()).toBe(true);
        expect(await answer({ canManage: false, canCreateSpecialist: false, ...hr, hrSpecialistName: null })).toMatchObject({ name: 'Hana' });
        expect(await answer({ canManage: false, canCreateSpecialist: false, ...hr, hrSpecialistId: 'sp_x' })).toMatchObject({ gated: true, specialist: null });
        expect(await answer({ canManage: true, canCreateSpecialist: true, ...hr })).toMatchObject({ enforced: true, gated: false, ready: true, canCreate: true });
        expect(isSpecialistCreationGated()).toBe(false);

        // Authorized -> in-flight refresh -> failure must fail closed until a fresh roster succeeds.
        let failRoster!: (err: Error) => void;
        mocks.accountRequest.mockImplementation((path: string) => (
            path === '/v1/lmc/specialists'
                ? new Promise((_resolve, reject) => { failRoster = reject; })
                : Promise.resolve({ runs: [], pendingApprovalsCount: 0 })
        ));
        let pendingRefresh!: Promise<void>;
        await act(async () => { pendingRefresh = refreshSpecialists({ force: true }); });
        expect(isSpecialistCreationGated()).toBe(true);
        expect(gates[gates.length - 1]).toMatchObject({ ready: false, canCreate: false });
        await act(async () => { failRoster(new Error('offline')); await pendingRefresh; });
        expect(isSpecialistCreationGated()).toBe(true);
        expect(gates[gates.length - 1]).toMatchObject({ ready: false, canCreate: false });
        expect(await answer({ canManage: true, canCreateSpecialist: true, ...hr })).toMatchObject({ ready: true, canCreate: true });
        expect(isSpecialistCreationGated()).toBe(false);
        await act(async () => { probe.unmount(); });
    });

    it('does not restore stale permissions when an older roster refresh resolves after a newer full refresh fails', async () => {
        let resolveStaleRoster!: (value: unknown) => void;
        let rejectNewerFull!: (err: Error) => void;
        let rosterCalls = 0;
        mocks.accountRequest.mockImplementation((path: string) => {
            if (path === '/v1/lmc/specialists') {
                rosterCalls += 1;
                if (rosterCalls === 1) return new Promise((resolve) => { resolveStaleRoster = resolve; });
                return new Promise((_resolve, reject) => { rejectNewerFull = reject; });
            }
            return Promise.resolve({ runs: [], pendingApprovalsCount: 0 });
        });
        const rosterRoot = createRoot(document.createElement('div'));
        roots.push(async () => { await act(async () => { rosterRoot.unmount(); }); });
        await act(async () => { rosterRoot.render(React.createElement(() => { useSpecialistsRoster(); return null; })); });
        // Roster-only request #1 is in flight; upgrading to a full pane launches request #2.
        await watch({ pane: true });
        expect(rosterCalls).toBe(2);
        await act(async () => { rejectNewerFull(new Error('newer-failed')); await settle(); });
        expect(isSpecialistCreationGated()).toBe(true);
        await act(async () => {
            resolveStaleRoster({ canManage: true, canCreateSpecialist: true, pendingApprovalsCount: 0, specialists: [] });
            await settle();
        });
        expect(isSpecialistCreationGated()).toBe(true);
    });

    it('sends an owner’s changes to their own endpoints and a decision to the review', async () => {
        mocks.accountRequest.mockImplementation(async (path: string) => (path.endsWith('/avatar') ? { avatarFile: 'a.png', avatarUrl: '/a.png' } : { ok: true, specialist: specialist('sp_a') }));
        const sent = () => { const [path, init] = mocks.accountRequest.mock.calls.find(([, options]) => options?.method)!; mocks.accountRequest.mockClear(); return [init.method, path, init.body]; };
        await saveMemberSpecialist(null, { name: 'A' } as any);
        expect(sent()).toEqual(['POST', '/v1/lmc/specialists/mine', '{"name":"A"}']);
        await saveMemberSpecialist('sp_a', { enabled: false });
        expect(sent()).toEqual(['PATCH', '/v1/lmc/specialists/mine/sp_a', '{"enabled":false}']);
        await removeMemberSpecialist('sp_a');
        expect(sent()).toEqual(['DELETE', '/v1/lmc/specialists/mine/sp_a', undefined]);
        await reviewSpecialistPublish('sp_a', { decision: 'reject', note: 'Too broad' });
        expect(sent()).toEqual(['POST', '/v1/lmc/specialists/admin/sp_a/publish-review', '{"decision":"reject","note":"Too broad"}']);
        await uploadSpecialistAvatar('data:image/png;base64,AA==');
        expect(sent()).toEqual(['POST', '/v1/lmc/specialists/avatar', '{"dataUrl":"data:image/png;base64,AA=="}']);
        await fetchSpecialistCreatorOptions();
        expect(paths()).toContain('GET /v1/lmc/specialists/creator-options');
    });
});

describe('requests', () => {
    it('keeps ids and limits inside what the server takes', async () => {
        mocks.accountRequest.mockResolvedValue({});
        await fetchSpecialistRuns({ specialistId: 'sp_a', status: 'failed', mine: true, limit: 999 });
        expect(mocks.accountRequest).toHaveBeenLastCalledWith('/v1/lmc/specialists/runs?specialistId=sp_a&status=failed&mine=1&limit=150');
        await patchSpecialist('a/b', { enabled: false });
        expect(mocks.accountRequest).toHaveBeenLastCalledWith('/v1/lmc/specialists/admin/a%2Fb', { method: 'PATCH', body: '{"enabled":false}' });
    });
});
