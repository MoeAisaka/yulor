import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EngineConcurrency } from './engineConcurrency';
import {
    buildDaemonClusterPools,
    createHostConcurrencyBridge,
    daemonInstanceFileName,
    HOST_CONCURRENCY_TTL_MS,
    normalizeServerHash,
    readAggregatedHostConcurrency,
    writeHostConcurrencyRecord,
} from './hostConcurrency';

const counts = (
    claudeBusy = 0,
    claudeLive = 0,
    codexBusy = 0,
    codexLive = 0,
    agyBusy = 0,
    agyLive = 0,
): EngineConcurrency => ({
    claude: { busy: claudeBusy, live: claudeLive },
    codex: { busy: codexBusy, live: codexLive },
    agy: { busy: agyBusy, live: agyLive },
});

const tempDirs: string[] = [];
function makeDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'yulor-host-concurrency-'));
    tempDirs.push(dir);
    return dir;
}

afterEach(() => {
    while (tempDirs.length) {
        const dir = tempDirs.pop()!;
        rmSync(dir, { recursive: true, force: true });
    }
});

describe('hostConcurrency cross-center aggregation', () => {
    it('aggregates live sibling daemons targeting different centers and excludes same-center peers', () => {
        const dir = makeDir();
        const now = 1_700_000_000_000;
        const homeHash = normalizeServerHash('https://center-a.example:11455/');
        const corpHash = normalizeServerHash('https://center-b.example');

        expect(homeHash).not.toBe(corpHash);
        expect(normalizeServerHash('https://center-b.example/')).toBe(corpHash);

        // Peer A: Company center daemon (distinct center) -> MUST aggregate
        writeHostConcurrencyRecord({
            dir,
            fileName: daemonInstanceFileName('/tmp/agent-company'),
            record: {
                schemaVersion: 1,
                daemonPid: 2002,
                serverHash: corpHash,
                updatedAt: now - 5_000,
                totalLive: 6,
                counts: counts(1, 2, 0, 1, 2, 3),
            },
        });

        // Peer B: Duplicate daemon targeting SAME Home center -> MUST NOT double-count
        writeHostConcurrencyRecord({
            dir,
            fileName: daemonInstanceFileName('/tmp/agent-home-dup'),
            record: {
                schemaVersion: 1,
                daemonPid: 2003,
                serverHash: homeHash,
                updatedAt: now - 2_000,
                totalLive: 9,
                counts: counts(4, 9, 0, 0, 0, 0),
            },
        });

        const result = readAggregatedHostConcurrency({
            dir,
            selfFileName: daemonInstanceFileName('/tmp/agent-home'),
            selfPid: 1001,
            selfServerHash: homeHash,
            localCounts: counts(1, 1, 0, 0, 1, 2),
            now,
            isPidAlive: (pid) => pid === 2002 || pid === 2003,
        });

        expect(result.peerCount).toBe(1);
        expect(result.otherCentersTotalLive).toBe(6);
        expect(result.engines).toEqual(counts(2, 3, 0, 1, 3, 5));
        expect(result.externalHosts).toEqual([]);
    });

    it('ignores stale records, dead PIDs, symlinks, and malformed files while pruning old dead orphans', () => {
        const dir = makeDir();
        const now = 1_700_000_000_000;
        const homeHash = normalizeServerHash('https://center-a.example:11455');
        const corpHash = normalizeServerHash('https://center-b.example');

        writeHostConcurrencyRecord({
            dir,
            fileName: 'aaaa1111aaaa1111.json',
            record: {
                schemaVersion: 1,
                daemonPid: 3001,
                serverHash: corpHash,
                updatedAt: now - HOST_CONCURRENCY_TTL_MS - 1,
                totalLive: 5,
                counts: counts(5, 5, 0, 0, 0, 0),
            },
        });

        const deadFile = 'bbbb2222bbbb2222.json';
        writeHostConcurrencyRecord({
            dir,
            fileName: deadFile,
            record: {
                schemaVersion: 1,
                daemonPid: 3002,
                serverHash: corpHash,
                updatedAt: now - 10 * 60_000,
                totalLive: 4,
                counts: counts(0, 0, 0, 0, 4, 4),
            },
        });

        writeFileSync(join(dir, 'cccc3333cccc3333.json'), '{broken', 'utf8');

        const outsideDir = makeDir();
        const outsideTarget = join(outsideDir, 'target.json');
        writeFileSync(outsideTarget, JSON.stringify({
            schemaVersion: 1,
            daemonPid: 3003,
            serverHash: corpHash,
            updatedAt: now - 1_000,
            totalLive: 7,
            counts: counts(7, 7, 0, 0, 0, 0),
        }), 'utf8');
        symlinkSync(outsideTarget, join(dir, 'dddd4444dddd4444.json'));

        const result = readAggregatedHostConcurrency({
            dir,
            selfFileName: 'self0000self0000.json',
            selfPid: 1001,
            selfServerHash: homeHash,
            localCounts: counts(0, 1, 0, 0, 0, 1),
            now,
            isPidAlive: (pid) => pid === 3001 || pid === 3003,
        });

        expect(result.peerCount).toBe(0);
        expect(result.otherCentersTotalLive).toBe(0);
        expect(result.engines).toEqual(counts(0, 1, 0, 0, 0, 1));
        expect(existsSync(join(dir, deadFile))).toBe(false);
    });

    it('synchronizes two live bridges on the same host, bridges remote center peers without double-counting, and cleans up on stop', async () => {
        vi.useFakeTimers();
        try {
            const dir = makeDir();
            let now = 1_700_000_000_000;
            const publishedHome: unknown[] = [];
            const publishedCorp: unknown[] = [];
            const alive = new Set([4001, 4002]);
            const hostA = '1111111111111111';
            const hostB = '2222222222222222';
            const hostC = '3333333333333333';

            const homeCounts = counts(1, 2, 0, 0, 0, 1);
            const corpCounts = counts(0, 1, 0, 0, 2, 3);
            const fetchHomePeers = vi.fn(async () => ({
                presentHostKeys: [hostA, hostB, hostC],
                peers: [
                    { hostKey: hostA, counts: [{ engine: 'agy' as const, poolId: 'agy-1', busy: 9, live: 9 }] },
                    { hostKey: hostB, counts: [{ engine: 'agy' as const, poolId: 'agy-2', busy: 0, live: 1 }] },
                    { hostKey: hostC, counts: [{ engine: 'agy' as const, poolId: 'agy-1', busy: 1, live: 3 }] },
                ],
            }));
            const fetchCorpPeers = vi.fn(async () => ({
                presentHostKeys: [hostA, hostB],
                peers: [
                    { hostKey: hostB, counts: [{ engine: 'agy' as const, poolId: 'agy-2', busy: 0, live: 2 }] },
                ],
            }));

            const homeBridge = createHostConcurrencyBridge({
                lmcHomeDir: '/tmp/home-agent',
                serverUrl: 'https://center-a.example:11455',
                readLocal: () => ({ counts: homeCounts, totalLive: homeCounts.claude.live + homeCounts.codex.live + homeCounts.agy.live }),
                readSlots: () => ({ claude: { poolId: 'claude-1' }, agy: { poolId: 'agy-1' } }),
                publishClusterPools: (pools) => { publishedHome.push(pools); },
                fetchCenterPoolPeers: fetchHomePeers,
                hostKey: hostA,
                dir,
                selfPid: 4001,
                now: () => now,
                isPidAlive: (pid) => alive.has(pid),
                heartbeatMs: 20_000,
                publishDebounceMs: 500,
            });

            // Single-center host (before corpBridge exists) must NOT poll fetchCenterPoolPeers
            expect(fetchHomePeers).not.toHaveBeenCalled();

            const corpBridge = createHostConcurrencyBridge({
                lmcHomeDir: '/tmp/corp-agent',
                serverUrl: 'https://center-b.example',
                readLocal: () => ({ counts: corpCounts, totalLive: corpCounts.claude.live + corpCounts.codex.live + corpCounts.agy.live }),
                readSlots: () => ({ claude: { poolId: 'claude-1' }, agy: { poolId: 'agy-1' } }),
                publishClusterPools: (pools) => { publishedCorp.push(pools); },
                fetchCenterPoolPeers: fetchCorpPeers,
                hostKey: hostA,
                dir,
                selfPid: 4002,
                now: () => now,
                isPidAlive: (pid) => alive.has(pid),
                heartbeatMs: 20_000,
                publishDebounceMs: 500,
            });

            // Both bridges refresh center peers on heartbeat and share remote hosts
            await homeBridge.refreshCenterPeers();
            await corpBridge.refreshCenterPeers();
            now += 2_000;

            // Corp bridge sees hostC as externalHost, skips self (hostA) and skips hostB (already on center-b)
            const corpAgg = corpBridge.syncAndRead(true);
            expect(corpAgg).toEqual({
                engines: counts(1, 3, 0, 0, 2, 4),
                otherCentersTotalLive: 3,
                peerCount: 1,
                externalHosts: [{ hostKey: hostC, counts: [{ engine: 'agy', poolId: 'agy-1', busy: 1, live: 3 }] }],
            });

            // Home bridge skips hostB because hostB is already in center-a's presentHostKeys
            const homeAgg = homeBridge.syncAndRead(true);
            expect(homeAgg).toEqual({
                engines: counts(1, 3, 0, 0, 2, 4),
                otherCentersTotalLive: 4,
                peerCount: 1,
                externalHosts: [],
            });

            // Debounced clusterPools publish carries hostKey, hostActiveTotal, strictly local counts, and externalHosts
            await vi.advanceTimersByTimeAsync(600);
            expect(publishedCorp.at(-1)).toEqual(buildDaemonClusterPools(
                counts(1, 3, 0, 0, 2, 4),
                { claude: { poolId: 'claude-1' }, agy: { poolId: 'agy-1' } },
                {
                    hostKey: hostA,
                    hostActiveTotal: 7,
                    localCounts: corpCounts,
                    externalHosts: [{ hostKey: hostC, counts: [{ engine: 'agy', poolId: 'agy-1', busy: 1, live: 3 }] }],
                },
            ));
            expect(publishedHome.length).toBeGreaterThanOrEqual(1);

            // Stopping corpBridge immediately removes its record so homeBridge drops back to local counts
            corpBridge.stop();
            alive.delete(4002);
            now += 2_000;
            expect(homeBridge.syncAndRead(true)).toEqual({
                engines: counts(1, 2, 0, 0, 0, 1),
                otherCentersTotalLive: 0,
                peerCount: 0,
                externalHosts: [],
            });

            homeBridge.stop();
            expect(existsSync(join(dir, daemonInstanceFileName('/tmp/home-agent')))).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    it('refuses to write when the host-concurrency dir itself is a symlink', () => {
        const base = makeDir();
        const realTarget = join(base, 'real');
        mkdirSync(realTarget);
        const linkDir = join(base, 'link');
        symlinkSync(realTarget, linkDir);

        const ok = writeHostConcurrencyRecord({
            dir: linkDir,
            fileName: '1234567890abcdef.json',
            record: {
                schemaVersion: 1,
                daemonPid: 5001,
                serverHash: normalizeServerHash('https://center-b.example'),
                updatedAt: Date.now(),
                totalLive: 1,
                counts: counts(1, 1),
            },
        });
        expect(ok).toBe(false);
    });
});
