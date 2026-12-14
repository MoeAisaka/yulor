import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    aggregateFleetLiveConcurrency,
    computeHostKey,
    extractMachineLocalPoolPeer,
    mergeLocalPeersByHostKey,
    registerHostPoolPeersRoute,
} from './hostPoolPeers';
import { aggregateClusterPoolLoad, parseClusterHostLoad, type ClusterNode } from './access/clusterRuntime';

describe('hostPoolPeers', () => {
    const apps: ReturnType<typeof Fastify>[] = [];
    afterEach(async () => {
        while (apps.length) await apps.pop()!.close();
    });

    it('extracts strictly local counts and ignores already-aggregated activeSessions to prevent echo loops', () => {
        const legacy = extractMachineLocalPoolPeer({
            metadata: { platform: 'darwin', host: 'node-c', cliAccounts: { agy: { poolId: 'agy-main' } } },
            daemonState: { clusterPools: { agy: { poolId: 'agy-main', activeSessions: 9, busyRequests: 2 } } },
        });
        expect(legacy.hostKey).toBe(computeHostKey('darwin', 'node-c'));
        expect(legacy.peer).toBeNull();

        const modern = extractMachineLocalPoolPeer({
            metadata: { platform: 'darwin', host: 'node-c', cliAccounts: { agy: { poolId: 'agy-main' }, codex: { poolId: 'codex-main' } } },
            daemonState: {
                clusterPools: {
                    hostKey: '1111222233334444',
                    agy: { poolId: 'agy-main', activeSessions: 7, busyRequests: 2, localActiveSessions: 3, localBusyRequests: 1 },
                    codex: { activeSessions: 2, busyRequests: 0, localActiveSessions: 2, localBusyRequests: 0 },
                },
            },
        });
        expect(modern.hostKey).toBe('1111222233334444');
        expect(modern.peer).toEqual({
            hostKey: '1111222233334444',
            counts: [
                { engine: 'codex', poolId: 'codex-main', busy: 0, live: 2 },
                { engine: 'agy', poolId: 'agy-main', busy: 1, live: 3 },
            ],
        });
    });

    it('merges peers by hostKey and serves GET /v1/lmc/host-pool-peers only to device tokens', async () => {
        const merged = mergeLocalPeersByHostKey([
            extractMachineLocalPoolPeer({
                metadata: { platform: 'darwin', host: 'node-c', cliAccounts: { agy: { poolId: 'agy-main' } } },
                daemonState: { clusterPools: { hostKey: 'aaaaaaaaaaaaaaaa', agy: { poolId: 'agy-main', localActiveSessions: 3, localBusyRequests: 1 } } },
            }),
            extractMachineLocalPoolPeer({
                metadata: { platform: 'win32', host: 'node-a' },
                daemonState: { clusterPools: { hostKey: 'bbbbbbbbbbbbbbbb', agy: { activeSessions: 4 } } },
            }),
        ]);
        expect(merged).toEqual({
            presentHostKeys: ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb'],
            peers: [{ hostKey: 'aaaaaaaaaaaaaaaa', counts: [{ engine: 'agy', poolId: 'agy-main', busy: 1, live: 3 }] }],
        });

        const app = Fastify();
        apps.push(app);
        const verifyToken = vi.fn(async (token: string) => {
            if (token === 'device-tok') return { userId: 'acct-owner', kind: 'device' };
            if (token === 'web-tok') return { userId: 'acct-owner', kind: 'web' };
            return null;
        });
        const loadAccountMachines = vi.fn(async (accountId: string) => {
            expect(accountId).toBe('acct-owner');
            return [{
                metadata: { platform: 'darwin', host: 'node-c', cliAccounts: { agy: { poolId: 'agy-main' } } },
                daemonState: { clusterPools: { hostKey: 'aaaaaaaaaaaaaaaa', agy: { poolId: 'agy-main', localActiveSessions: 3, localBusyRequests: 1 } } },
            }];
        });
        registerHostPoolPeersRoute(app, { verifyToken, loadAccountMachines });
        await app.ready();

        expect((await app.inject({ method: 'GET', url: '/v1/lmc/host-pool-peers' })).statusCode).toBe(401);
        expect((await app.inject({ method: 'GET', url: '/v1/lmc/host-pool-peers', headers: { authorization: 'Bearer web-tok' } })).statusCode).toBe(401);

        const ok = await app.inject({ method: 'GET', url: '/v1/lmc/host-pool-peers', headers: { authorization: 'Bearer device-tok' } });
        expect(ok.statusCode).toBe(200);
        expect(ok.headers['cache-control']).toBe('no-store');
        expect(ok.json()).toEqual({
            presentHostKeys: ['aaaaaaaaaaaaaaaa'],
            peers: [{ hostKey: 'aaaaaaaaaaaaaaaa', counts: [{ engine: 'agy', poolId: 'agy-main', busy: 1, live: 3 }] }],
        });
    });

    it('aggregates direct cluster nodes and deduplicated externalHosts in clusterRuntime', () => {
        const load = parseClusterHostLoad(
            {
                clusterPools: {
                    hostKey: 'aaaaaaaaaaaaaaaa',
                    hostActiveTotal: 7,
                    externalHosts: [{ hostKey: 'cccccccccccccccc', counts: [{ engine: 'agy', poolId: 'agy-main', busy: 1, live: 3 }] }],
                },
            },
            { platform: 'win32', host: 'node-a' },
        );
        expect(load).toEqual({
            hostKey: 'aaaaaaaaaaaaaaaa',
            hostActiveTotal: 7,
            externalHosts: [{ hostKey: 'cccccccccccccccc', counts: [{ engine: 'agy', poolId: 'agy-main', busy: 1, live: 3 }] }],
        });

        const nodes: ClusterNode[] = [
            {
                machineId: 'm1',
                ownerId: 'owner',
                name: 'NodeA',
                hostKey: 'aaaaaaaaaaaaaaaa',
                platform: 'win32',
                active: true,
                lastActiveAt: Date.now(),
                cliAvailability: { agy: true },
                modelCatalogs: {},
                pools: { agy: { poolId: 'agy-main', activeSessions: 4, busyRequests: 0 } },
                externalHosts: [
                    { hostKey: 'cccccccccccccccc', counts: [{ engine: 'agy', poolId: 'agy-main', busy: 1, live: 3 }] },
                    { hostKey: 'bbbbbbbbbbbbbbbb', counts: [{ engine: 'agy', poolId: 'agy-main', busy: 9, live: 9 }] },
                ],
                activeRuns: 7,
            },
            {
                machineId: 'm2',
                ownerId: 'owner',
                name: 'NodeB',
                hostKey: 'bbbbbbbbbbbbbbbb',
                platform: 'linux',
                active: true,
                lastActiveAt: Date.now(),
                cliAvailability: { agy: true },
                modelCatalogs: {},
                pools: { agy: { poolId: 'agy-main', activeSessions: 1, busyRequests: 0 } },
                externalHosts: [
                    { hostKey: 'cccccccccccccccc', counts: [{ engine: 'agy', poolId: 'agy-main', busy: 1, live: 3 }] },
                ],
                activeRuns: 1,
            },
            {
                machineId: 'm-offline',
                ownerId: 'owner',
                name: 'Offline',
                hostKey: 'dddddddddddddddd',
                platform: 'linux',
                active: false,
                lastActiveAt: 0,
                cliAvailability: { agy: true },
                modelCatalogs: {},
                pools: { agy: { poolId: 'agy-main', activeSessions: 99, busyRequests: 99 } },
                activeRuns: 99,
            },
        ];

        const agg = aggregateClusterPoolLoad(nodes, 'agy');
        // Direct active nodes: 4 + 1 = 5; external node-c counted once: +3 live, +1 busy; node-b skipped as direct; offline ignored.
        expect(agg.get('agy-main')).toEqual({ activeSessions: 8, busyRequests: 1 });
    });

    it('aggregates cross-center fleet running & activeSessions without double-counting direct or bridged hosts', () => {
        const res = aggregateFleetLiveConcurrency([
            {
                id: 'm-work1',
                metadata: { platform: 'win32', host: 'Yukina-work' },
                daemonState: {
                    clusterPools: {
                        hostKey: '1111111111111111',
                        hostActiveTotal: 5,
                        agy: { poolId: 'agy-main', activeSessions: 4, busyRequests: 0 },
                        claude: { poolId: 'claude-main', activeSessions: 1, busyRequests: 1 },
                        externalHosts: [
                            { hostKey: '3333333333333333', counts: [{ engine: 'agy', poolId: 'agy-main', busy: 1, live: 3 }] },
                            // Already directly connected below: must be skipped
                            { hostKey: '2222222222222222', counts: [{ engine: 'agy', poolId: 'agy-work2', busy: 99, live: 99 }] },
                        ],
                    },
                },
            },
            {
                id: 'm-work2',
                metadata: { platform: 'linux', host: 'yukina-work2-ubuntu' },
                daemonState: {
                    clusterPools: {
                        hostKey: '2222222222222222',
                        hostActiveTotal: 13,
                        agy: { poolId: 'agy-work2', activeSessions: 13, busyRequests: 4 },
                        // Duplicate bridge report for same external host must only be counted once
                        externalHosts: [
                            { hostKey: '3333333333333333', counts: [{ engine: 'agy', poolId: 'agy-main', busy: 1, live: 3 }] },
                        ],
                    },
                },
            },
            // Duplicate machine row sharing same hostKey takes max instead of doubling
            {
                id: 'm-work2-dup',
                metadata: { platform: 'linux', host: 'yukina-work2-ubuntu' },
                daemonState: {
                    clusterPools: {
                        hostKey: '2222222222222222',
                        hostActiveTotal: 12,
                        agy: { poolId: 'agy-work2', activeSessions: 12, busyRequests: 3 },
                    },
                },
            },
        ]);
        // Direct: work1 (live=5, busy=1) + work2 (live=13, busy=4); External: host 3333 (live=3, busy=1)
        expect(res).toEqual({ running: 6, activeSessions: 21 });
    });
});
