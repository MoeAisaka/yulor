import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => ({ token: 't', secret: 's' }) } }));
vi.mock('./sync', () => ({ sync: { getCredentials: () => ({ token: 't', secret: 's' }) } }));
vi.mock('./serverConfig', () => ({ getServerUrl: () => 'https://yulor.example.com' }));
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('@/utils/lmc/serverErrorText', () => ({ translateLmcServerMessage: () => null }));

import {
    createClusterSession,
    fetchClusterOverview,
    rebalanceClusterSession,
    resetClusterBreakers,
    updateClusterMachineTags,
    updateClusterSettings,
    updateMachineClusterMode,
} from './apiCluster';

afterEach(() => vi.unstubAllGlobals());

describe('cluster API client', () => {
    it('uses the contract paths, methods and bodies', async () => {
        const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
        vi.stubGlobal('fetch', fetchMock);

        await fetchClusterOverview();
        await updateMachineClusterMode('m/1', 'cluster');
        await updateClusterSettings({ rebalanceIdleSessions: false });
        await resetClusterBreakers();
        await resetClusterBreakers('machine:m1');
        await createClusterSession({ requestId: 'r', engine: 'codex', project: 'default' });
        await rebalanceClusterSession('s 1');

        const calls = fetchMock.mock.calls.map(([url, init]) => [
            init.method ?? 'GET',
            String(url).replace('https://yulor.example.com', ''),
            init.body ? JSON.parse(init.body) : undefined,
        ]);
        expect(calls).toEqual([
            ['GET', '/v1/lmc/cluster/overview', undefined],
            ['PUT', '/v1/lmc/machines/m%2F1/cluster-mode', { mode: 'cluster' }],
            ['PATCH', '/v1/lmc/cluster/settings', { rebalanceIdleSessions: false }],
            ['POST', '/v1/lmc/cluster/breakers/reset', {}],
            ['POST', '/v1/lmc/cluster/breakers/reset', { key: 'machine:m1' }],
            ['POST', '/v1/lmc/cluster/runs', { requestId: 'r', engine: 'codex', project: 'default' }],
            ['POST', '/v1/lmc/runtime/s%201/rebalance', {}],
        ]);
    });

    it('replaces a host\u2019s affinity tags and forwards tag constraints on runs', async () => {
        const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ machineId: 'm/1', tags: ['gpu'], mode: 'cluster' }) });
        vi.stubGlobal('fetch', fetchMock);

        const saved = await updateClusterMachineTags('m/1', ['gpu']);
        await updateClusterMachineTags('m1', []);
        await createClusterSession({
            requestId: 'r',
            engine: 'codex',
            requiredTags: ['intranet-db'],
            preferredTags: ['gpu'],
        });

        expect(saved).toEqual({ machineId: 'm/1', tags: ['gpu'], mode: 'cluster' });
        const calls = fetchMock.mock.calls.map(([url, init]) => [
            init.method,
            String(url).replace('https://yulor.example.com', ''),
            JSON.parse(init.body),
        ]);
        expect(calls).toEqual([
            ['PUT', '/v1/lmc/cluster/machines/m%2F1/tags', { tags: ['gpu'] }],
            ['PUT', '/v1/lmc/cluster/machines/m1/tags', { tags: [] }],
            ['POST', '/v1/lmc/cluster/runs', { requestId: 'r', engine: 'codex', requiredTags: ['intranet-db'], preferredTags: ['gpu'] }],
        ]);
    });

    it('surfaces the server status and code', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 403, json: async () => ({ code: 'engine_forbidden' }) }));
        await expect(createClusterSession({ requestId: 'r', engine: 'agy' })).rejects.toMatchObject({ status: 403, code: 'engine_forbidden' });
    });
});
