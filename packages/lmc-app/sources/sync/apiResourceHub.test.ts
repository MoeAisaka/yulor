// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ token: 'tok-a' as string | null }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => (auth.token ? { token: auth.token } : null) } }));
vi.mock('./sync', () => ({ sync: { getCredentials: () => (auth.token ? { token: auth.token } : null) } }));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => 'https://yulor.test' }));
vi.mock('./serverConfig', () => ({ getServerUrl: () => 'https://yulor.test' }));

import {
    ResourceHubError, checkResourceHubDuplicates, isRevisionConflict, launchResourceHubSso, loadResourceHubConfig, loadSessionResourceHubPublications, publishToResourceHub,
    readSessionResourceHubPublications, resetResourceHubStoreForTests, setResourceHubAutoSync, updateInResourceHub, useFileResourceHubPublication, useMessageResourceHubPublications, useSessionResourceHubPublications,
} from './apiResourceHub';

const pub = (over: any = {}): any => ({
    id: 'p1', sessionId: 's1', messageId: 'm1', kind: 'hosted_html', targetKey: 'file:report.html', filename: 'report.html', sourceAssetId: 'f1', resourceId: 'r1', resourceUrl: 'https://hub.test/r1',
    name: 'Report', project: 'Core', type: 'Report', description: '', autoSyncEnabled: false, lastSyncStatus: 'synced', lastKnownRevision: 'rev-1', lastSyncedAt: 1, updatedAt: 1, ...over,
});
const request = { sessionId: 's1', messageId: 'm1', kind: 'hosted_html' as const, name: 'Report', project: 'Core', type: 'Report', requestId: 'hubreq_1' };
let answers: Array<{ status?: number; body: unknown } | Error>;
const calls = () => (fetch as any).mock.calls.map(([url, init]: any) => [init.method, url.replace('https://yulor.test/v1/lmc/resource-hub', ''), init.body ? JSON.parse(init.body) : undefined]);

beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    auth.token = 'tok-a';
    answers = [];
    resetResourceHubStoreForTests();
    vi.stubGlobal('fetch', vi.fn(async () => {
        const next = answers.shift() ?? { body: { publications: [] } };
        if (next instanceof Error) throw next;
        return new Response(JSON.stringify(next.body), { status: next.status ?? 200 });
    }));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('requests', () => {
    it('asks for duplicates, publishes, updates, toggles and signs in on the documented routes', async () => {
        answers = [{ body: { matches: [{ resourceId: 'r1' }] } }, { body: { publication: pub(), created: true } }, { body: { publication: pub({ name: 'Report 2' }) } }, { body: { publication: pub({ autoSyncEnabled: true }) } }, { body: { url: 'https://hub.test/sso', ssoApplied: true } }];
        expect((await checkResourceHubDuplicates({ sessionId: 's1', name: 'Report' })).matches).toHaveLength(1);
        await publishToResourceHub(request);
        await updateInResourceHub({ ...request, resourceId: 'r1', publicationId: 'p1', expectedRevision: 'rev-1' });
        await setResourceHubAutoSync('p1', true);
        expect(await launchResourceHubSso('https://hub.test/r1')).toEqual({ url: 'https://hub.test/sso', ssoApplied: true });
        expect(calls().map(([method, path]: any) => `${method} ${path}`)).toEqual(['POST /check-duplicates', 'POST /publish', 'POST /update', 'PATCH /publications/p1/auto-sync', 'POST /sso-launch']);
        expect(calls()[2][2]).toMatchObject({ resourceId: 'r1', expectedRevision: 'rev-1' });
        expect(calls()[3][2]).toEqual({ enabled: true });
    });

    it('tells a changed online version from other conflicts, with what is online', async () => {
        answers = [{ status: 409, body: { error: 'revision_conflict', message: 'x', liveRevision: 'rev-9', liveResource: { id: 'r1', name: 'Newer', owner: 'Ann' } } }, { status: 409, body: { error: 'idempotency_conflict', message: 'x' } }];
        const conflict = await updateInResourceHub({ ...request, resourceId: 'r1' }).catch((e) => e);
        expect(isRevisionConflict(conflict)).toBe(true);
        expect(conflict).toMatchObject({ status: 409, liveRevision: 'rev-9', liveResource: { name: 'Newer', owner: 'Ann' } });
        expect(isRevisionConflict(await updateInResourceHub({ ...request, resourceId: 'r1' }).catch((e) => e))).toBe(false);
    });

    it('reports a lost answer as unknown rather than failed', async () => {
        answers = [new Error('offline')];
        const error = await publishToResourceHub(request).catch((e) => e);
        expect(error).toBeInstanceOf(ResourceHubError);
        expect(error).toMatchObject({ status: 0, code: 'network' });
    });

    it('shares the hub settings for a while, and asks again after a failure', async () => {
        answers = [{ status: 502, body: { error: 'upstream_timeout' } }, { body: { name: 'Hub' } }];
        await expect(loadResourceHubConfig()).rejects.toMatchObject({ code: 'upstream_timeout' });
        expect(await loadResourceHubConfig()).toEqual({ name: 'Hub' });
        await loadResourceHubConfig();
        expect(fetch).toHaveBeenCalledTimes(2);
    });
});

describe('what a chat has published', () => {
    const seen: any = {};
    function Probe({ enabled }: { enabled: boolean }) {
        seen.session = useSessionResourceHubPublications('s1', enabled);
        seen.message = useMessageResourceHubPublications('s1', 'm1', enabled);
        seen.file = useFileResourceHubPublication('s1', 'f1', 'report.html', enabled);
        return null;
    }
    const mount = async (enabled: boolean) => {
        const root = createRoot(document.createElement('div'));
        await act(async () => { root.render(React.createElement(Probe, { enabled })); });
        return root;
    };

    it('issues no request at all while no hub is connected', async () => {
        const root = await mount(false);
        expect(fetch).not.toHaveBeenCalled();
        expect(seen).toEqual({ session: [], message: [], file: null });
        act(() => root.unmount());
    });

    it('loads once however many ask, and shows a publish and a toggle at once', async () => {
        answers = [{ body: { publications: [] } }, { body: { publication: pub(), created: true } }, { body: { publication: pub({ autoSyncEnabled: true, updatedAt: 2 }) } }];
        const root = await mount(true);
        expect(calls()).toEqual([['GET', '/publications?sessionId=s1', undefined]]);
        await act(async () => { await publishToResourceHub(request); });
        expect(seen.message).toHaveLength(1);
        expect(seen.file.id).toBe('p1');
        await act(async () => { await setResourceHubAutoSync('p1', true); });
        expect(seen.file.autoSyncEnabled).toBe(true);
        expect(fetch).toHaveBeenCalledTimes(3);
        act(() => root.unmount());
    });

    it('never shows one account what another one published', async () => {
        answers = [{ body: { publications: [pub()] } }];
        await loadSessionResourceHubPublications('s1');
        expect(readSessionResourceHubPublications('s1')).toHaveLength(1);
        auth.token = 'tok-b';
        expect(readSessionResourceHubPublications('s1')).toHaveLength(0);
    });
});
