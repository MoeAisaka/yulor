import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => ({ token: 't', secret: 's' }) } }));
vi.mock('./sync', () => ({ sync: { getCredentials: () => ({ token: 't', secret: 's' }) } }));
vi.mock('./serverConfig', () => ({ getServerUrl: () => 'https://yulor.example.com' }));
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('@/utils/lmc/serverErrorText', () => ({ translateLmcServerMessage: () => null }));

import {
    clearClusterMachineBinding,
    createClusterPool,
    createClusterSession,
    deleteClusterPool,
    fetchClusterOverview,
    fetchClusterPools,
    updateClusterMachineBinding,
    updateClusterMachinePool,
    updateClusterPool,
    rebalanceClusterPool,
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

    it('manages compute pools and host pool assignment on the contract paths', async () => {
        const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
        vi.stubGlobal('fetch', fetchMock);

        await fetchClusterPools();
        await createClusterPool({ name: 'Design' });
        await createClusterPool({ id: 'eng', name: 'Engineering', departmentIds: ['30'] });
        await updateClusterPool('design/1', { name: 'Design 2' });
        await updateClusterPool('design', { departmentIds: ['20', '21'] });
        await createClusterPool({ name: 'Ops', allowFallbackToDefault: true });
        await updateClusterPool('design', { allowFallbackToDefault: false });
        await rebalanceClusterPool('design/1');
        await deleteClusterPool('design');
        await updateClusterMachinePool('m/1', 'design');
        await updateClusterMachinePool('m1', 'default');

        const calls = fetchMock.mock.calls.map(([url, init]) => [
            init.method ?? 'GET',
            String(url).replace('https://yulor.example.com', ''),
            init.body ? JSON.parse(init.body) : undefined,
        ]);
        expect(calls).toEqual([
            ['GET', '/v1/lmc/cluster/pools', undefined],
            ['POST', '/v1/lmc/cluster/pools', { name: 'Design' }],
            ['POST', '/v1/lmc/cluster/pools', { id: 'eng', name: 'Engineering', departmentIds: ['30'] }],
            ['PUT', '/v1/lmc/cluster/pools/design%2F1', { name: 'Design 2' }],
            ['PUT', '/v1/lmc/cluster/pools/design', { departmentIds: ['20', '21'] }],
            ['POST', '/v1/lmc/cluster/pools', { name: 'Ops', allowFallbackToDefault: true }],
            ['PUT', '/v1/lmc/cluster/pools/design', { allowFallbackToDefault: false }],
            ['POST', '/v1/lmc/cluster/pools/design%2F1/rebalance', {}],
            ['DELETE', '/v1/lmc/cluster/pools/design', undefined],
            ['PUT', '/v1/lmc/cluster/machines/m%2F1/pool', { poolId: 'design' }],
            ['PUT', '/v1/lmc/cluster/machines/m1/pool', { poolId: 'default' }],
        ]);
    });

    it('locks, guards and clears a host\u2019s subscription slot, and sets the routing default', async () => {
        const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ machineId: 'm/1', slotBinding: null }) });
        vi.stubGlobal('fetch', fetchMock);
        expect(await updateClusterMachineBinding('m/1', { captureCurrent: true })).toEqual({ machineId: 'm/1', slotBinding: null });
        await updateClusterMachineBinding('m1', { enforceDriftGuard: false });
        await clearClusterMachineBinding('m/1');
        await updateClusterSettings({ multiPoolRoutingMode: 'best_fit' });
        expect(fetchMock.mock.calls.map(([url, init]) => [
            init.method,
            String(url).replace('https://yulor.example.com', ''),
            init.body ? JSON.parse(init.body) : undefined,
        ])).toEqual([
            ['PUT', '/v1/lmc/cluster/machines/m%2F1/binding', { captureCurrent: true }],
            ['PUT', '/v1/lmc/cluster/machines/m1/binding', { enforceDriftGuard: false }],
            ['DELETE', '/v1/lmc/cluster/machines/m%2F1/binding', undefined],
            ['PATCH', '/v1/lmc/cluster/settings', { multiPoolRoutingMode: 'best_fit' }],
        ]);
    });

    it('surfaces the server status and code', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 403, json: async () => ({ code: 'engine_forbidden' }) }));
        await expect(createClusterSession({ requestId: 'r', engine: 'agy' })).rejects.toMatchObject({ status: 403, code: 'engine_forbidden' });
    });
});
