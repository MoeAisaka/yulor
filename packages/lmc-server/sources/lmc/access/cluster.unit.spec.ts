import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clusterStore, clusterStorePath, DEFAULT_CLUSTER_SETTINGS } from './clusterStore';
import {
    createClusterBreakerRegistry,
    dynamicMemoryFloorBytes,
    hardwareScoreOf,
    resetUrgencyScoreOf,
    sanitizeHardwareHeadroom,
    selectClusterHost,
    shouldRebalanceClusterSession,
    summarizeHardwareHeadroom,
    type ClusterCandidate,
} from './clusterScheduler';
import {
    advanceClusterLease,
    cleanupStaleClusterVaults,
    pullClusterSyncChunks,
    pushClusterSyncChunk,
    readVaultMeta,
    type ClusterSyncPushBody,
} from './clusterSessionSync';
import { memberPolicyStore, normalizeClusterAccess, resolveEffectiveMemberPolicy, MemberGovernancePolicyPatchSchema } from './memberPolicies';
import { hasCustomOnboardingPolicy, normalizeOnboardingPreset } from './onboarding';
import { allowsRuntimeHttp } from './runtimeScope';
import { parseClusterEgress, parseClusterPools } from './clusterRuntime';

let dataDir = '';
const prevDataDir = process.env.DATA_DIR;
beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'lmc-cluster-'));
    process.env.DATA_DIR = dataDir;
});
afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
});

describe('clusterStore', () => {
    it('defaults every machine to pinned and persists cluster mode atomically with 0600', () => {
        expect(clusterStore.getMachineMode('m1')).toBe('pinned');
        clusterStore.setMachineMode('m1', 'cluster', 'admin1');
        expect(clusterStore.getMachineMode('m1')).toBe('cluster');
        expect(clusterStore.listClusterMachineIds()).toEqual(['m1']);
        if (process.platform !== 'win32') expect(statSync(clusterStorePath()).mode & 0o777).toBe(0o600);
        clusterStore.setMachineMode('m1', 'pinned', 'admin1');
        expect(clusterStore.getMachineMode('m1')).toBe('pinned');
        expect(clusterStore.getSettings()).toEqual(DEFAULT_CLUSTER_SETTINGS);
    });

    it('refuses to overwrite a corrupt store (500 cluster_store_corrupt) and reads fail-safe as pinned', () => {
        writeFileSync(clusterStorePath(), '{not json', 'utf8');
        expect(clusterStore.getMachineMode('m1')).toBe('pinned');
        expect(() => clusterStore.setMachineMode('m1', 'cluster', 'a')).toThrowError(expect.objectContaining({ status: 500, code: 'cluster_store_corrupt' }));
        expect(() => clusterStore.updateSettings({ lowQuotaFloorPct: 10 })).toThrowError(expect.objectContaining({ code: 'cluster_store_corrupt' }));
        expect(readFileSync(clusterStorePath(), 'utf8')).toBe('{not json');
    });

    it('rejects schema-invalid stores and invalid inputs', () => {
        writeFileSync(clusterStorePath(), JSON.stringify({ machines: { m1: { mode: 'bogus', updatedAt: 'x' } } }));
        expect(clusterStore.getMachineMode('m1')).toBe('pinned');
        expect(() => clusterStore.setMachineMode('m2', 'cluster', 'a')).toThrowError(expect.objectContaining({ code: 'cluster_store_corrupt' }));
        rmSync(clusterStorePath());
        expect(() => clusterStore.setMachineMode('../x', 'cluster', 'a')).toThrowError(expect.objectContaining({ status: 400 }));
        expect(() => clusterStore.updateSettings({ lowQuotaFloorPct: 101 } as never)).toThrow();
        expect(clusterStore.updateSettings({ rebalanceScoreDelta: 25 }).rebalanceScoreDelta).toBe(25);
    });
});

describe('3D circuit breaker', () => {
    it('caps a single session reporter, ignores repeats, and escalates after a second account', () => {
        let now = 10_000;
        const reg = createClusterBreakerRegistry(() => now);
        const signal = { kind: 'region_restricted' as const, machineId: 'm1', engine: 'claude' as const };
        const first = reg.record(signal, { kind: 'session', accountId: 'acct-a' });
        expect(first?.until).toBeLessThanOrEqual(now + 30_000);
        now += 5_000;
        expect(reg.record(signal, { kind: 'session', accountId: 'acct-a' })?.until).toBe(first?.until);
        const escalated = reg.record(signal, { kind: 'session', accountId: 'acct-b' });
        expect(escalated?.until).toBeGreaterThan(now + 30_000);
        const device = reg.record({ kind: 'cli_unavailable', machineId: 'm2', engine: 'claude' }, { kind: 'device' });
        expect(device?.until).toBeGreaterThan(now + 30_000);
    });
    it('isolates machine, engine and pool scopes with cooldowns and recovery', () => {
        let now = 1_000_000;
        const reg = createClusterBreakerRegistry(() => now);
        reg.record({ kind: 'quota_exhausted', machineId: 'm1', engine: 'claude', poolId: 'poolA' });
        expect(reg.isTripped('pool:claude:poolA')).toBe(true);
        expect(reg.isTripped('machine:m1')).toBe(false);
        expect(reg.isTripped('engine:m1:claude')).toBe(false);
        expect(reg.isTripped('engine:m1:codex')).toBe(false);
        reg.record({ kind: 'cli_unavailable', machineId: 'm1', engine: 'agy' });
        expect(reg.isTripped('engine:m1:agy')).toBe(true);
        expect(reg.isTripped('engine:m1:codex')).toBe(false);
        reg.record({ kind: 'host_unreachable', machineId: 'm2' });
        expect(reg.isTripped('machine:m2')).toBe(true);
        // missing pool id cannot trip a pool breaker
        expect(reg.record({ kind: 'auth_failed', machineId: 'm1', engine: 'codex' })).toBeNull();
        reg.record({ kind: 'recovered', machineId: 'm1', engine: 'agy', scope: 'engine' });
        expect(reg.isTripped('engine:m1:agy')).toBe(false);
        now += 61_000;
        expect(reg.isTripped('machine:m2')).toBe(false);
        expect(reg.isTripped('pool:claude:poolA')).toBe(true);
        now += 600_000;
        expect(reg.list()).toEqual([]);
        reg.record({ kind: 'rate_limited', machineId: 'm1', engine: 'claude', poolId: 'p' });
        expect(reg.reset()).toBe(1);
    });
});

const settings = { ...DEFAULT_CLUSTER_SETTINGS };
function cand(id: string, over: Partial<ClusterCandidate> = {}): ClusterCandidate {
    return {
        machineId: id,
        mode: 'cluster',
        active: true,
        cliAvailability: { claude: true, codex: true, agy: true },
        quota: { sevenDayRemainingPct: 60, fiveHourRemainingPct: 60 },
        memory: { totalBytes: 16e9, availableBytes: 8e9 },
        ...over,
    };
}

describe('selectClusterHost', () => {
    it('applies hard filters and prefers quota headroom deterministically', () => {
        const res = selectClusterHost({
            engine: 'claude',
            candidates: [
                cand('a', { quota: { sevenDayRemainingPct: 20, fiveHourRemainingPct: 20 } }),
                cand('b', { quota: { sevenDayRemainingPct: 90, fiveHourRemainingPct: 80 } }),
                cand('c', { active: false }),
                cand('d', { cliAvailability: { claude: false } }),
                cand('e', { mode: 'pinned' }),
                cand('f', { maxMachineTotal: 2, activeMachineTotal: 2 }),
                cand('g', { poolId: 'p1' }),
            ],
            activeBreakers: new Set(['pool:claude:p1']),
            settings,
        });
        expect(res.best?.machineId).toBe('b');
        expect(res.excluded).toMatchObject({ c: 'offline', d: 'cli_missing', e: 'not_cluster', f: 'machine_full', g: 'pool_breaker' });
        const again = selectClusterHost({ engine: 'claude', candidates: [cand('z'), cand('y')], activeBreakers: new Set(), settings });
        expect(again.ranked.map((r) => r.machineId)).toEqual(['y', 'z']);
    });

    it('enforces memory floor and model compatibility only when an alternative exists', () => {
        const low = cand('low', { memory: { totalBytes: 16e9, availableBytes: 100 * 1024 * 1024 }, quota: { sevenDayRemainingPct: 100 } });
        expect(selectClusterHost({ engine: 'codex', candidates: [low, cand('ok')], activeBreakers: new Set(), settings }).best?.machineId).toBe('ok');
        expect(selectClusterHost({ engine: 'codex', candidates: [low], activeBreakers: new Set(), settings }).best?.machineId).toBe('low');
        const res = selectClusterHost({
            engine: 'codex',
            modelMode: 'gpt-x',
            candidates: [cand('a', { modelCatalog: ['gpt-y'], quota: { sevenDayRemainingPct: 100 } }), cand('b', { modelCatalog: ['gpt-x'] })],
            activeBreakers: new Set(),
            settings,
        });
        expect(res.best?.machineId).toBe('b');
    });
});

describe('shouldRebalanceClusterSession', () => {
    it('rebalances hardware pressure at CPU 90% but not 89%, and honors the idle rebalance toggle', () => {
        const input = (usagePct: number, rebalanceIdleSessions = true) => shouldRebalanceClusterSession({
            engine: 'claude', currentMachineId: 'cur', activeBreakers: new Set(), settings: { ...settings, rebalanceIdleSessions },
            candidates: [cand('cur', { cpu: { cores: 8, usagePct } }), cand('peer')],
        });
        expect(input(89).rebalance).toBe(false);
        expect(input(90)).toMatchObject({ rebalance: true, reason: 'hardware_pressure', currentFailure: 'cpu_saturated' });
        expect(input(90, false).rebalance).toBe(false);
        const mem = shouldRebalanceClusterSession({ engine: 'claude', currentMachineId: 'cur', activeBreakers: new Set(), settings,
            candidates: [cand('cur', { memory: { totalBytes: 16e9, availableBytes: 512e6 } }), cand('peer')] });
        expect(mem).toMatchObject({ rebalance: true, reason: 'hardware_pressure', currentFailure: 'memory_pressure' });
    });
    it('always moves off an unhealthy current host', () => {
        const d = shouldRebalanceClusterSession({ engine: 'claude', candidates: [cand('cur'), cand('peer')], activeBreakers: new Set(['machine:cur']), settings, currentMachineId: 'cur' });
        expect(d).toMatchObject({ rebalance: true, reason: 'current_unhealthy', currentFailure: 'machine_breaker' });
        expect(d.target?.machineId).toBe('peer');
    });

    it('keeps a healthy session in place via hysteresis and moves on quota pressure', () => {
        const stay = shouldRebalanceClusterSession({
            engine: 'claude',
            candidates: [cand('cur', { quota: { sevenDayRemainingPct: 55 } }), cand('peer', { quota: { sevenDayRemainingPct: 70 } })],
            activeBreakers: new Set(), settings, currentMachineId: 'cur',
        });
        expect(stay.rebalance).toBe(false);
        const move = shouldRebalanceClusterSession({
            engine: 'claude',
            candidates: [cand('cur', { quota: { sevenDayRemainingPct: 5, fiveHourRemainingPct: 5 } }), cand('peer', { quota: { sevenDayRemainingPct: 80 } })],
            activeBreakers: new Set(), settings, currentMachineId: 'cur',
        });
        expect(move).toMatchObject({ rebalance: true, reason: 'quota_pressure' });
        const disabled = shouldRebalanceClusterSession({
            engine: 'claude',
            candidates: [cand('cur', { quota: { sevenDayRemainingPct: 5 } }), cand('peer', { quota: { sevenDayRemainingPct: 80 } })],
            activeBreakers: new Set(), settings: { ...settings, rebalanceIdleSessions: false }, currentMachineId: 'cur',
        });
        expect(disabled.rebalance).toBe(false);
        const delta = shouldRebalanceClusterSession({
            engine: 'claude',
            candidates: [cand('cur', { quota: { sevenDayRemainingPct: 25 }, poolActiveSessions: 10, machineActiveSessions: 10 }), cand('peer', { quota: { sevenDayRemainingPct: 100 } })],
            activeBreakers: new Set(), settings, currentMachineId: 'cur',
        });
        expect(delta).toMatchObject({ rebalance: true, reason: 'score_delta' });
    });

    it('rebalances heavy Windows-vs-Linux session and quota skew without double-counting affinity hysteresis', () => {
        const now = Date.UTC(2026, 11, 26, 3, 55, 0);
        const companySettings = { ...settings, lowQuotaFloorPct: 38, rebalancePeerMinQuotaPct: 42, rebalanceScoreDelta: 10 };
        const work1 = cand('work1-win', {
            poolId: 'agy-main',
            quota: { sevenDayRemainingPct: 80, sevenDayResetsAt: now + 22 * 3600_000, fiveHourRemainingPct: 96 },
            poolActiveSessions: 3,
            poolBusyRequests: 0,
            machineActiveSessions: 4,
            memory: { totalBytes: 34.2e9, availableBytes: 15.9e9 },
            cpu: { cores: 12, usagePct: 25 },
            egress: { status: 'ok', latencyMs: 902 },
        });
        const work2 = cand('work2-linux', {
            poolId: 'agy-work2',
            quota: { sevenDayRemainingPct: 76, sevenDayResetsAt: now + 6 * 86400_000, fiveHourRemainingPct: 60 },
            poolActiveSessions: 17,
            poolBusyRequests: 2,
            machineActiveSessions: 17,
            memory: { totalBytes: 33.4e9, availableBytes: 26.0e9 },
            cpu: { cores: 12, usagePct: 1 },
            egress: { status: 'ok', latencyMs: 889 },
        });

        // New sessions clearly prefer less-loaded, higher-quota work1 despite Linux having higher raw free RAM.
        const selected = selectClusterHost({ engine: 'agy', candidates: [work1, work2], activeBreakers: new Set(), settings: companySettings, now });
        expect(selected.best?.machineId).toBe('work1-win');

        // Idle sessions resuming on overloaded work2 rebalance over to work1 cleanly.
        const decision = shouldRebalanceClusterSession({
            engine: 'agy',
            candidates: [work1, work2],
            activeBreakers: new Set(),
            settings: companySettings,
            currentMachineId: 'work2-linux',
            now,
        });
        expect(decision).toMatchObject({ rebalance: true, reason: 'score_delta', target: { machineId: 'work1-win' } });

        // Once balanced (e.g. 9 vs 8 sessions, similar quota), hysteresis keeps sessions steady without thrashing.
        const balancedW1 = { ...work1, poolActiveSessions: 9, machineActiveSessions: 9, quota: { sevenDayRemainingPct: 78, sevenDayResetsAt: now + 4 * 86400_000, fiveHourRemainingPct: 80 } };
        const balancedW2 = { ...work2, poolActiveSessions: 8, poolBusyRequests: 0, machineActiveSessions: 8, quota: { sevenDayRemainingPct: 76, sevenDayResetsAt: now + 4 * 86400_000, fiveHourRemainingPct: 78 } };
        const steady = shouldRebalanceClusterSession({
            engine: 'agy',
            candidates: [balancedW1, balancedW2],
            activeBreakers: new Set(),
            settings: companySettings,
            currentMachineId: 'work2-linux',
            now,
        });
        expect(steady.rebalance).toBe(false);
    });
});

function body(over: Partial<ClusterSyncPushBody> = {}): ClusterSyncPushBody {
    return {
        leaseEpoch: 1,
        engine: 'claude',
        nativeSessionId: 'native-1',
        kind: 'full',
        byteOffset: 0,
        byteLength: 10,
        ivBase64: Buffer.alloc(12, 1).toString('base64'),
        authTagBase64: Buffer.alloc(16, 2).toString('base64'),
        sha256: 'a'.repeat(64),
        ciphertextBase64: Buffer.from('cipher-full').toString('base64'),
        ...over,
    };
}

describe('cluster session vault', () => {
    it('pushes full + append chunks and pulls incrementally with ?sinceSeq', () => {
        expect(() => pushClusterSyncChunk({ sessionId: 's1', accountId: 'u1', machineId: 'm1', body: body({ kind: 'append' }) })).toThrowError(expect.objectContaining({ code: 'needs_full' }));
        expect(pushClusterSyncChunk({ sessionId: 's1', accountId: 'u1', machineId: 'm1', body: body() }).seq).toBe(1);
        expect(() => pushClusterSyncChunk({ sessionId: 's1', accountId: 'u1', machineId: 'm1', body: body({ kind: 'append', byteOffset: 3 }) })).toThrowError(expect.objectContaining({ code: 'offset_mismatch' }));
        expect(pushClusterSyncChunk({ sessionId: 's1', accountId: 'u1', machineId: 'm1', body: body({ kind: 'append', byteOffset: 10, byteLength: 5, ciphertextBase64: Buffer.from('delta').toString('base64') }) }).seq).toBe(2);
        const all = pullClusterSyncChunks('s1', 0)!;
        expect(all.chunks.map((c) => c.seq)).toEqual([1, 2]);
        expect(all.meta.headByteOffset).toBe(15);
        const inc = pullClusterSyncChunks('s1', 1)!;
        expect(inc.chunks.map((c) => c.seq)).toEqual([2]);
        expect(Buffer.from(inc.chunks[0].ciphertextBase64, 'base64').toString()).toBe('delta');
        expect(pullClusterSyncChunks('missing')).toBeNull();
        // compaction: a new full replaces chunks
        pushClusterSyncChunk({ sessionId: 's1', accountId: 'u1', machineId: 'm1', body: body({ byteLength: 15 }) });
        expect(readVaultMeta('s1')!.chunks.map((c) => c.seq)).toEqual([3]);
        expect(existsSync(join(dataDir, 'cluster-sync', 's1', '1.bin'))).toBe(false);
    });

    it('fences stale writers with 409 stale_lease after advanceLease', () => {
        pushClusterSyncChunk({ sessionId: 's2', accountId: 'u1', machineId: 'm1', body: body() });
        expect(advanceClusterLease('s2', 'm2')).toBe(2);
        expect(() => pushClusterSyncChunk({ sessionId: 's2', accountId: 'u1', machineId: 'm1', body: body({ kind: 'append', byteOffset: 10 }) }))
            .toThrowError(expect.objectContaining({ status: 409, code: 'stale_lease', currentLeaseEpoch: 2 }));
        expect(pushClusterSyncChunk({ sessionId: 's2', accountId: 'u1', machineId: 'm2', body: body({ leaseEpoch: 2, kind: 'append', byteOffset: 10, byteLength: 1 }) }).leaseEpoch).toBe(2);
    });

    it('rejects path traversal, cross-account writes, oversize payloads and unsafe codex paths', () => {
        expect(() => pushClusterSyncChunk({ sessionId: '../etc', accountId: 'u1', machineId: 'm1', body: body() })).toThrowError(expect.objectContaining({ status: 400 }));
        expect(() => pullClusterSyncChunks('a/b')).toThrowError(expect.objectContaining({ status: 400 }));
        pushClusterSyncChunk({ sessionId: 's3', accountId: 'u1', machineId: 'm1', body: body() });
        expect(() => pushClusterSyncChunk({ sessionId: 's3', accountId: 'u2', machineId: 'm1', body: body() })).toThrowError(expect.objectContaining({ status: 403 }));
        const big = Buffer.alloc(16 * 1024 * 1024 + 1).toString('base64');
        expect(() => pushClusterSyncChunk({ sessionId: 's3', accountId: 'u1', machineId: 'm1', body: body({ kind: 'append', byteOffset: 10, ciphertextBase64: big }) })).toThrowError(expect.objectContaining({ status: 413 }));
        expect(() => pushClusterSyncChunk({ sessionId: 's4', accountId: 'u1', machineId: 'm1', body: body({ codexRelPath: '../../x.jsonl' }) })).toThrow();
    });

    it('cleans up stale vaults', () => {
        pushClusterSyncChunk({ sessionId: 's5', accountId: 'u1', machineId: 'm1', body: body() });
        const old = (Date.now() - 40 * 86400_000) / 1000;
        utimesSync(join(dataDir, 'cluster-sync', 's5', 'meta.json'), old, old);
        mkdirSync(join(dataDir, 'cluster-sync', 'fresh'), { recursive: true });
        expect(cleanupStaleClusterVaults()).toBe(1);
        expect(existsSync(join(dataDir, 'cluster-sync', 's5'))).toBe(false);
    });
});

describe('member clusterAccess policy', () => {
    it('is fail-closed by default and normalizes engines', () => {
        expect(resolveEffectiveMemberPolicy('m1', 'member').clusterAccess).toEqual({ enabled: false, engines: [] });
        expect(normalizeClusterAccess({ enabled: false, engines: ['claude'] })).toEqual({ enabled: false, engines: [] });
        expect(normalizeClusterAccess({ enabled: true, engines: ['agy', 'claude', 'claude'] })).toEqual({ enabled: true, engines: ['claude', 'agy'] });
        memberPolicyStore.set('m1', { clusterAccess: { enabled: true, engines: ['codex'] } }, 'admin1');
        expect(resolveEffectiveMemberPolicy('m1', 'member').clusterAccess).toEqual({ enabled: true, engines: ['codex'] });
        expect(MemberGovernancePolicyPatchSchema.safeParse({ clusterAccess: { enabled: true, engines: ['gpt'] } }).success).toBe(false);
        expect(MemberGovernancePolicyPatchSchema.safeParse({ clusterAccess: { enabled: true, engines: [], extra: 1 } }).success).toBe(false);
    });

    it('flows through onboarding presets', () => {
        const preset = normalizeOnboardingPreset({ machines: [], extensions: [], policy: { clusterAccess: { enabled: true, engines: ['claude'] } } });
        expect(preset.policy?.clusterAccess).toEqual({ enabled: true, engines: ['claude'] });
        expect(hasCustomOnboardingPolicy(preset.policy)).toBe(true);
        expect(hasCustomOnboardingPolicy({ clusterAccess: { enabled: false, engines: [] } })).toBe(false);
    });
});

describe('runtime scope allowlist for cluster routes', () => {
    const scope = { sessionId: 's1', machineId: 'm1' };
    it('only allows own-session sync and same-host health signals', async () => {
        expect(await allowsRuntimeHttp(scope as never, 'POST', '/v1/lmc/cluster/sync/s1/push')).toBe(true);
        expect(await allowsRuntimeHttp(scope as never, 'GET', '/v1/lmc/cluster/sync/s1/pull')).toBe(true);
        expect(await allowsRuntimeHttp(scope as never, 'POST', '/v1/lmc/cluster/sync/s2/push')).toBe(false);
        expect(await allowsRuntimeHttp(scope as never, 'POST', '/v1/lmc/cluster/health-signal', { machineId: 'm1' })).toBe(true);
        expect(await allowsRuntimeHttp(scope as never, 'POST', '/v1/lmc/cluster/health-signal', { machineId: 'm2' })).toBe(false);
        expect(await allowsRuntimeHttp(scope as never, 'PATCH', '/v1/lmc/cluster/settings', {})).toBe(false);
    });
});

describe('parseClusterPools live metadata & quota snapshot integration', () => {
    it('merges metadata.cliAccounts poolId with live AccountQuotaSnapshot remaining percentages', () => {
        const pools = parseClusterPools(
            null,
            {
                cliAccounts: {
                    claude: { poolId: 'claude-sub-1', label: 'Sub #1' },
                    agy: { poolId: 'agy-sub-1', label: 'Agy #1' },
                },
            },
            {
                providers: [
                    {
                        engine: 'claude',
                        windows: [
                            { id: 'seven_day', remaining: 82, resetsAt: null, durationMins: 10080, pending: false },
                            { id: 'five_hour', remaining: 91, resetsAt: null, durationMins: 300, pending: false },
                        ],
                    },
                    {
                        engine: 'agy',
                        windows: [],
                        groups: [
                            {
                                id: 'gemini',
                                windows: [
                                    { id: 'seven_day', remaining: 64, resetsAt: null, durationMins: 10080, pending: false },
                                    { id: 'five_hour', remaining: 75, resetsAt: null, durationMins: 300, pending: false },
                                ],
                            },
                        ],
                    },
                ],
            } as never,
        );
        expect(pools.claude).toMatchObject({ poolId: 'claude-sub-1', sevenDayRemainingPct: 82, fiveHourRemainingPct: 91 });
        expect(pools.agy).toMatchObject({ poolId: 'agy-sub-1', sevenDayRemainingPct: 64, fiveHourRemainingPct: 75 });
    });
});

describe('egress-aware cluster scheduling, breakers, and signal fusion', () => {
    it('isolates egress_unreachable and region_restricted per engine and supports machine-wide egress outage', () => {
        let now = 2_000_000;
        const reg = createClusterBreakerRegistry(() => now);
        reg.record({ kind: 'egress_unreachable', machineId: 'm1', engine: 'agy' });
        expect(reg.isTripped('engine:m1:agy')).toBe(true);
        expect(reg.isTripped('engine:m1:claude')).toBe(false);
        expect(reg.isTripped('machine:m1')).toBe(false);

        reg.record({ kind: 'region_restricted', machineId: 'm2', engine: 'agy' });
        expect(reg.isTripped('engine:m2:agy')).toBe(true);

        // Machine-wide egress_unreachable when engine is omitted
        reg.record({ kind: 'egress_unreachable', machineId: 'm3' });
        expect(reg.isTripped('machine:m3')).toBe(true);

        now += 91_000;
        expect(reg.isTripped('engine:m1:agy')).toBe(false);
        expect(reg.isTripped('machine:m3')).toBe(false);
        expect(reg.isTripped('engine:m2:agy')).toBe(true); // 300s cooldown

        // Newer healthy probe auto-heals an earlier egress_unreachable breaker, but not region_restricted
        reg.record({ kind: 'egress_unreachable', machineId: 'm4', engine: 'claude' });
        expect(reg.clearIfOlderThan('engine:m4:claude', now - 10, ['egress_unreachable'])).toBe(false);
        expect(reg.clearIfOlderThan('engine:m4:claude', now + 50, ['egress_unreachable'])).toBe(true);
        expect(reg.isTripped('engine:m4:claude')).toBe(false);
        expect(reg.clearIfOlderThan('engine:m2:agy', now + 50, ['egress_unreachable'])).toBe(false);
        expect(reg.isTripped('engine:m2:agy')).toBe(true);
    });

    it('hard-excludes unreachable/region_restricted egress and ranks ok > unknown > degraded', () => {
        const res = selectClusterHost({
            engine: 'agy',
            candidates: [
                cand('bad', { quota: { sevenDayRemainingPct: 100 }, egress: { status: 'unreachable', error: 'proxy_refused' } }),
                cand('geo', { quota: { sevenDayRemainingPct: 100 }, egress: { status: 'region_restricted', error: 'quota_region_restricted' } }),
                cand('deg', { quota: { sevenDayRemainingPct: 65 }, egress: { status: 'degraded', latencyMs: 3200 } }),
                cand('legacy', { quota: { sevenDayRemainingPct: 65 }, egress: { status: 'unknown' } }),
                cand('good', { quota: { sevenDayRemainingPct: 65 }, egress: { status: 'ok', latencyMs: 220 } }),
            ],
            activeBreakers: new Set(),
            settings,
        });
        expect(res.excluded).toMatchObject({ bad: 'egress_unreachable', geo: 'egress_region_restricted' });
        expect(res.ranked.map((r) => r.machineId)).toEqual(['good', 'legacy', 'deg']);
        expect(res.best?.components.egress).toBe(100);
    });

    it('immediately fails over off unreachable/region_restricted egress even with rebalanceIdleSessions=false, and moves off degraded when enabled', () => {
        const noAuto = { ...settings, rebalanceIdleSessions: false };
        const hardMove = shouldRebalanceClusterSession({
            engine: 'agy',
            candidates: [
                cand('cur', { egress: { status: 'region_restricted' } }),
                cand('peer', { egress: { status: 'ok', latencyMs: 400 } }),
            ],
            activeBreakers: new Set(),
            settings: noAuto,
            currentMachineId: 'cur',
        });
        expect(hardMove).toMatchObject({ rebalance: true, reason: 'current_unhealthy', currentFailure: 'egress_region_restricted' });
        expect(hardMove.target?.machineId).toBe('peer');

        const degradedMove = shouldRebalanceClusterSession({
            engine: 'claude',
            candidates: [
                cand('cur', { quota: { sevenDayRemainingPct: 70 }, egress: { status: 'degraded', latencyMs: 3500 } }),
                cand('peer', { quota: { sevenDayRemainingPct: 70 }, egress: { status: 'ok', latencyMs: 250 } }),
            ],
            activeBreakers: new Set(),
            settings: { ...settings, rebalanceIdleSessions: true },
            currentMachineId: 'cur',
        });
        expect(degradedMove).toMatchObject({ rebalance: true, reason: 'egress_degraded' });
        expect(degradedMove.target?.machineId).toBe('peer');
    });

    it('fuses daemonState.egressHealth, live quota region_restricted, and traffic egress apply failures cleanly', () => {
        const now = 10_000_000;
        const fused = parseClusterEgress({
            daemonState: {
                egressHealth: {
                    checkedAt: now - 30_000,
                    overall: 'ok',
                    proxyConfigured: true,
                    engines: {
                        claude: { status: 'ok', latencyMs: 420 },
                        codex: { status: 'degraded', latencyMs: 3100, error: 'high_latency' },
                        agy: { status: 'ok', latencyMs: 510 },
                    },
                },
            },
            metadata: { cliAccounts: { claude: { egress: 'UK-1' } } },
            liveQuotaSnapshot: {
                providers: [
                    { engine: 'agy', status: 'region_restricted', capturedAt: now - 60_000, windows: [] },
                ],
            } as never,
            trafficProfile: { id: 'eg1', name: 'EU-Line2', mode: 'proxy', createdAt: '', updatedAt: '' },
            cliAvailability: { claude: true, codex: true, agy: true },
            now,
        });
        expect(fused.label).toBe('EU-Line2');
        expect(fused.overall).toBe('degraded');
        expect(fused.engines.claude).toMatchObject({ status: 'ok', latencyMs: 420, label: 'EU-Line2' });
        expect(fused.engines.codex).toMatchObject({ status: 'degraded', error: 'high_latency' });
        expect(fused.engines.agy).toMatchObject({ status: 'region_restricted', error: 'quota_region_restricted' });

        // Stale daemon probe (>180s) falls back to binding failed -> degraded or unknown
        const stale = parseClusterEgress({
            daemonState: { egressHealth: { checkedAt: now - 300_000, overall: 'unreachable', proxyConfigured: true, engines: { claude: { status: 'unreachable' } } } },
            trafficBinding: { egressId: 'eg1', updatedAt: '', lastApplyStatus: 'failed' },
            cliAvailability: { claude: true },
            now,
        });
        expect(stale.engines.claude?.status).toBe('degraded');
        expect(stale.engines.claude?.error).toBe('egress_apply_failed');
        expect(stale.checkedAt).toBeUndefined();
    });
});

describe('weekly quota reset-horizon scheduling (resetUrgencyScoreOf)', () => {
    const NOW = Date.parse('2026-12-14T08:00:00Z');
    const DAY = 86_400_000;

    it('prefers burning healthy weekly quota that resets sooner over moderately higher long-horizon quota', () => {
        const soon = cand('soon', {
            quota: { sevenDayRemainingPct: 60, fiveHourRemainingPct: 80, sevenDayResetsAt: NOW + 18 * 3600_000 },
        });
        const later = cand('later', {
            quota: { sevenDayRemainingPct: 80, fiveHourRemainingPct: 80, sevenDayResetsAt: NOW + 6 * DAY },
        });
        expect(resetUrgencyScoreOf(soon, NOW)).toBeGreaterThan(resetUrgencyScoreOf(later, NOW) + 30);
        const res = selectClusterHost({
            engine: 'agy',
            candidates: [later, soon],
            activeBreakers: new Set(),
            settings,
            now: NOW,
        });
        expect(res.best?.machineId).toBe('soon');
        expect(res.best?.components.resetUrgency).toBeGreaterThan(80);
    });

    it('gives 20% reset-urgency weight enough pull to separate imminent vs fresh pools and incorporate 5h resets', () => {
        const HOUR = 3_600_000;
        const companySettings = { ...settings, rebalanceScoreDelta: 10 };
        const expiring = cand('expiring', {
            quota: {
                sevenDayRemainingPct: 70,
                sevenDayResetsAt: NOW + 12 * HOUR,
                fiveHourRemainingPct: 85,
                fiveHourResetsAt: NOW + 0.5 * HOUR,
            },
        });
        const fresh = cand('fresh', {
            quota: {
                sevenDayRemainingPct: 70,
                sevenDayResetsAt: NOW + 6.5 * DAY,
                fiveHourRemainingPct: 75,
                fiveHourResetsAt: NOW + 4.5 * HOUR,
            },
        });
        const ranked = selectClusterHost({
            engine: 'agy',
            candidates: [fresh, expiring],
            activeBreakers: new Set(),
            settings: companySettings,
            now: NOW,
        }).ranked;
        expect(ranked[0]?.machineId).toBe('expiring');
        expect((ranked[0]?.score ?? 0) - (ranked[1]?.score ?? 0)).toBeGreaterThanOrEqual(10);

        // Idle sessions on the fresh pool rebalance cleanly toward the expiring pool when delta >= 10,
        // and once moved onto the expiring pool they stay put (no oscillation).
        const move = shouldRebalanceClusterSession({
            engine: 'agy',
            candidates: [fresh, expiring],
            activeBreakers: new Set(),
            settings: companySettings,
            currentMachineId: 'fresh',
            now: NOW,
        });
        expect(move).toMatchObject({ rebalance: true, reason: 'score_delta', target: { machineId: 'expiring' } });
        const stayAfterMove = shouldRebalanceClusterSession({
            engine: 'agy',
            candidates: [fresh, expiring],
            activeBreakers: new Set(),
            settings: companySettings,
            currentMachineId: 'expiring',
            now: NOW,
        });
        expect(stayAfterMove.rebalance).toBe(false);

        // Reporting a fresh 5h window does not penalize urgency compared with omitting 5h reset timing,
        // while an imminent healthy 5h window gives an upward boost.
        const noFiveReset = cand('no-5h', { quota: { sevenDayRemainingPct: 70, sevenDayResetsAt: NOW + DAY, fiveHourRemainingPct: 80 } });
        const freshFiveReset = cand('fresh-5h', { quota: { sevenDayRemainingPct: 70, sevenDayResetsAt: NOW + DAY, fiveHourRemainingPct: 80, fiveHourResetsAt: NOW + 4.9 * HOUR } });
        const imminentFiveReset = cand('imminent-5h', { quota: { sevenDayRemainingPct: 70, sevenDayResetsAt: NOW + DAY, fiveHourRemainingPct: 85, fiveHourResetsAt: NOW + 0.5 * HOUR } });
        expect(resetUrgencyScoreOf(freshFiveReset, NOW)).toBe(resetUrgencyScoreOf(noFiveReset, NOW));
        expect(resetUrgencyScoreOf(imminentFiveReset, NOW)).toBeGreaterThan(resetUrgencyScoreOf(noFiveReset, NOW) + 5);

        // Exhausted untimed pools taper down safely instead of keeping neutral 50 urgency.
        const untimedEmpty = cand('untimed-empty', { quota: { sevenDayRemainingPct: 0, fiveHourRemainingPct: 100 } });
        expect(resetUrgencyScoreOf(untimedEmpty, NOW)).toBe(0);

        // 5-hour-only reset fallback boosts imminent healthy 5h quota gently and ignores stale/far (>12h) timestamps.
        const fiveSoon = cand('five-soon', { quota: { fiveHourRemainingPct: 80, fiveHourResetsAt: NOW + 0.5 * HOUR } });
        const fiveLater = cand('five-later', { quota: { fiveHourRemainingPct: 80, fiveHourResetsAt: NOW + 4.5 * HOUR } });
        const fiveStale = cand('five-stale', { quota: { fiveHourRemainingPct: 80, fiveHourResetsAt: NOW + 24 * HOUR } });
        expect(resetUrgencyScoreOf(fiveSoon, NOW)).toBeGreaterThan(resetUrgencyScoreOf(fiveLater, NOW) + 15);
        expect(resetUrgencyScoreOf(fiveStale, NOW)).toBe(50);
    });

    it('never lets reset urgency block degraded-egress failover or bypass healthy quota-pressure rescue peers', () => {
        const HOUR = 3_600_000;
        // Degraded host with sooner 7d & 5h resets still fails over to healthy ok peer (900ms) and loses new sessions.
        const degraded = cand('degraded', {
            quota: { sevenDayRemainingPct: 70, sevenDayResetsAt: NOW + 96 * HOUR, fiveHourRemainingPct: 80, fiveHourResetsAt: NOW + 1.5 * HOUR },
            egress: { status: 'degraded', latencyMs: 2500 },
        });
        const healthyPeer = cand('healthy-peer', {
            quota: { sevenDayRemainingPct: 70, sevenDayResetsAt: NOW + 108 * HOUR, fiveHourRemainingPct: 80, fiveHourResetsAt: NOW + 3 * HOUR },
            egress: { status: 'ok', latencyMs: 900 },
        });
        expect(selectClusterHost({
            engine: 'claude',
            candidates: [degraded, healthyPeer],
            activeBreakers: new Set(),
            settings,
            now: NOW,
        }).best?.machineId).toBe('healthy-peer');
        expect(shouldRebalanceClusterSession({
            engine: 'claude',
            candidates: [degraded, healthyPeer],
            activeBreakers: new Set(),
            settings,
            currentMachineId: 'degraded',
            now: NOW,
        })).toMatchObject({ rebalance: true, reason: 'egress_degraded', target: { machineId: 'healthy-peer' } });

        // Quota-pressure rescue targets the healthy peer meeting rebalancePeerMinQuotaPct rather than a weak soon-resetting peer.
        const starved = cand('starved', { quota: { sevenDayRemainingPct: 5, fiveHourRemainingPct: 20 } });
        const weakSoon = cand('weak-soon', {
            quota: { sevenDayRemainingPct: 35, sevenDayResetsAt: NOW + 6 * HOUR, fiveHourRemainingPct: 60, fiveHourResetsAt: NOW + 0.5 * HOUR },
        });
        const strongLater = cand('strong-later', {
            quota: { sevenDayRemainingPct: 75, sevenDayResetsAt: NOW + 150 * HOUR, fiveHourRemainingPct: 80 },
        });
        expect(shouldRebalanceClusterSession({
            engine: 'agy',
            candidates: [starved, weakSoon, strongLater],
            activeBreakers: new Set(),
            settings,
            currentMachineId: 'starved',
            now: NOW,
        })).toMatchObject({ rebalance: true, reason: 'quota_pressure', target: { machineId: 'strong-later' } });

        // Anti-ping-pong between quota_pressure and score_delta at high floor settings (38/42/10):
        // Host A below floor evacuates to Host B, and Host B never score-migrates back onto below-floor Host A.
        const highFloorSettings = { ...settings, lowQuotaFloorPct: 38, rebalancePeerMinQuotaPct: 42, rebalanceScoreDelta: 10 };
        const hostA = cand('host-a', {
            quota: { sevenDayRemainingPct: 36, sevenDayResetsAt: NOW + 6 * HOUR, fiveHourRemainingPct: 40, fiveHourResetsAt: NOW + 0.5 * HOUR },
            poolActiveSessions: 3,
            machineActiveSessions: 3,
            egress: { status: 'ok', latencyMs: 900 },
        });
        const hostB = cand('host-b', {
            quota: { sevenDayRemainingPct: 46, sevenDayResetsAt: NOW + 150 * HOUR, fiveHourRemainingPct: 50, fiveHourResetsAt: NOW + 4.5 * HOUR },
            poolActiveSessions: 3,
            machineActiveSessions: 3,
            egress: { status: 'ok', latencyMs: 900 },
        });
        expect(shouldRebalanceClusterSession({
            engine: 'agy',
            candidates: [hostA, hostB],
            activeBreakers: new Set(),
            settings: highFloorSettings,
            currentMachineId: 'host-a',
            now: NOW,
        })).toMatchObject({ rebalance: true, reason: 'quota_pressure', target: { machineId: 'host-b' } });
        expect(shouldRebalanceClusterSession({
            engine: 'agy',
            candidates: [hostA, hostB],
            activeBreakers: new Set(),
            settings: highFloorSettings,
            currentMachineId: 'host-b',
            now: NOW,
        }).rebalance).toBe(false);

        // When every host is below lowQuotaFloorPct, an idle session on a near-empty host (2%)
        // can still score-migrate to a substantially healthier peer (37%).
        const almostEmpty = cand('almost-empty', { quota: { sevenDayRemainingPct: 2, fiveHourRemainingPct: 2 } });
        const underFloorBetter = cand('under-floor-better', { quota: { sevenDayRemainingPct: 37, fiveHourRemainingPct: 37 } });
        expect(shouldRebalanceClusterSession({
            engine: 'agy',
            candidates: [almostEmpty, underFloorBetter],
            activeBreakers: new Set(),
            settings: highFloorSettings,
            currentMachineId: 'almost-empty',
            now: NOW,
        })).toMatchObject({ rebalance: true, reason: 'score_delta', target: { machineId: 'under-floor-better' } });
    });

    it('protects near-empty weekly or 5h pools even when reset is imminent, and stays neutral without resetsAt', () => {
        const nearEmpty7d = cand('empty7d', {
            quota: { sevenDayRemainingPct: 8, fiveHourRemainingPct: 90, sevenDayResetsAt: NOW + 0.5 * DAY },
        });
        const tight5h = cand('tight5h', {
            quota: { sevenDayRemainingPct: 60, fiveHourRemainingPct: 10, sevenDayResetsAt: NOW + 0.5 * DAY },
        });
        const healthyLater = cand('healthy', {
            quota: { sevenDayRemainingPct: 80, fiveHourRemainingPct: 80, sevenDayResetsAt: NOW + 6 * DAY },
        });
        const unknown = cand('unknown', {
            quota: { sevenDayRemainingPct: 60, fiveHourRemainingPct: 60 },
        });
        expect(resetUrgencyScoreOf(nearEmpty7d, NOW)).toBeLessThan(25);
        expect(resetUrgencyScoreOf(tight5h, NOW)).toBeLessThan(40);
        expect(resetUrgencyScoreOf(unknown, NOW)).toBe(50);
        expect(resetUrgencyScoreOf(cand('past', { quota: { sevenDayRemainingPct: 60, sevenDayResetsAt: NOW - 1000 } }), NOW)).toBe(50);

        const res = selectClusterHost({
            engine: 'claude',
            candidates: [nearEmpty7d, tight5h, healthyLater],
            activeBreakers: new Set(),
            settings,
            now: NOW,
        });
        expect(res.best?.machineId).toBe('healthy');
    });

    it('parses sevenDayResetsAt and fiveHourResetsAt from numeric ms, seconds, and ISO strings in parseClusterPools', () => {
        const iso = '2026-12-18T07:42:00.000Z';
        const expectedMs = Date.parse(iso);
        const fiveIso = '2026-12-14T11:30:00.000Z';
        const expectedFiveMs = Date.parse(fiveIso);
        const pools = parseClusterPools(
            {},
            {},
            {
                providers: [
                    {
                        engine: 'claude',
                        poolId: 'claude-1',
                        windows: [
                            { id: 'seven_day', remaining: 70, resetsAt: iso, durationMins: 10080, pending: false },
                            { id: 'five_hour', remaining: 85, resetsAt: fiveIso, durationMins: 300, pending: false },
                        ],
                    },
                    {
                        engine: 'agy',
                        poolId: 'agy-1',
                        groups: [
                            {
                                id: 'gemini',
                                windows: [
                                    { id: 'seven_day', remaining: 84, resetsAt: expectedMs, durationMins: 10080, pending: false },
                                    { id: 'five_hour', remaining: 80, resetsAt: Math.floor(expectedFiveMs / 1000), durationMins: 300, pending: false },
                                ],
                            },
                        ],
                    },
                ],
            } as never,
        );
        expect(pools.claude?.sevenDayResetsAt).toBe(expectedMs);
        expect(pools.claude?.fiveHourResetsAt).toBe(expectedFiveMs);
        expect(pools.agy?.sevenDayResetsAt).toBe(expectedMs);
        expect(pools.agy?.fiveHourResetsAt).toBe(expectedFiveMs);
    });

    it('enforces requiredTags hard filtering and preferredTags soft affinity scoring in selectClusterHost', () => {
        const hostPlain = {
            machineId: 'm-plain',
            mode: 'cluster' as const,
            active: true,
            cliAvailability: { agy: true },
            quota: { sevenDayRemainingPct: 80, fiveHourRemainingPct: 80 },
            tags: ['linux'],
        };
        const hostDb = {
            machineId: 'm-db',
            mode: 'cluster' as const,
            active: true,
            cliAvailability: { agy: true },
            quota: { sevenDayRemainingPct: 75, fiveHourRemainingPct: 75 },
            tags: ['intranet-db', 'windows'],
        };
        // Hard filter excludes nodes missing requiredTags
        const hard = selectClusterHost({
            engine: 'agy',
            candidates: [hostPlain, hostDb],
            activeBreakers: new Set(),
            settings: DEFAULT_CLUSTER_SETTINGS,
            requiredTags: ['intranet-db'],
        });
        expect(hard.best?.machineId).toBe('m-db');
        expect(hard.excluded['m-plain']).toBe('missing_required_tags');

        // Soft preference promotes matching tagged host without blocking fallback when none match
        const soft = selectClusterHost({
            engine: 'agy',
            candidates: [hostPlain, hostDb],
            activeBreakers: new Set(),
            settings: DEFAULT_CLUSTER_SETTINGS,
            preferredTags: ['intranet-db'],
        });
        expect(soft.best?.machineId).toBe('m-db');

        const fallback = selectClusterHost({
            engine: 'agy',
            candidates: [hostPlain],
            activeBreakers: new Set(),
            settings: DEFAULT_CLUSTER_SETTINGS,
            preferredTags: ['intranet-db'],
        });
        expect(fallback.best?.machineId).toBe('m-plain');
    });

    it('computes dynamic memory floor, hardware headroom summaries, sanitized views, and CPU/RAM aware host scoring', () => {
        const GIB = 1024 ** 3;
        const MIB = 1024 ** 2;
        expect(dynamicMemoryFloorBytes(2 * GIB)).toBe(512 * MIB);
        expect(dynamicMemoryFloorBytes(16 * GIB)).toBe(1.5 * GIB);
        expect(dynamicMemoryFloorBytes(32 * GIB)).toBe(Math.round(32 * GIB * 0.08));

        const healthySummary = summarizeHardwareHeadroom({
            memory: { totalBytes: 32 * GIB, availableBytes: 20 * GIB },
            cpu: { cores: 12, usagePct: 18.4, load1m: 1.8 },
        });
        expect(healthySummary).toMatchObject({
            status: 'ok',
            memoryTotalGb: 32,
            memoryAvailableGb: 20,
            cpuCores: 12,
            cpuUsagePct: 18.4,
            load1m: 1.8,
        });
        const sanitized = sanitizeHardwareHeadroom(healthySummary);
        expect(sanitized).toEqual({
            status: 'ok',
            memoryAvailablePct: Math.round(healthySummary!.memoryAvailablePct!),
            cpuIdlePct: Math.round(healthySummary!.cpuIdlePct!),
        });
        expect((sanitized as unknown as Record<string, unknown>).memoryTotalGb).toBeUndefined();
        expect((sanitized as unknown as Record<string, unknown>).cpuCores).toBeUndefined();

        const tightCpuSummary = summarizeHardwareHeadroom({
            memory: { totalBytes: 32 * GIB, availableBytes: 20 * GIB },
            cpu: { cores: 8, usagePct: 93 },
        });
        expect(tightCpuSummary?.status).toBe('tight');

        const tightMem = cand('m-tight-mem', {
            quota: { sevenDayRemainingPct: 90, fiveHourRemainingPct: 90 },
            memory: { totalBytes: 32 * GIB, availableBytes: 1.5 * GIB },
            cpu: { cores: 8, usagePct: 20 },
        });
        const tightCpu = cand('m-tight-cpu', {
            quota: { sevenDayRemainingPct: 90, fiveHourRemainingPct: 90 },
            memory: { totalBytes: 32 * GIB, availableBytes: 20 * GIB },
            cpu: { cores: 8, usagePct: 94 },
        });
        const healthy = cand('m-healthy', {
            quota: { sevenDayRemainingPct: 80, fiveHourRemainingPct: 80 },
            memory: { totalBytes: 32 * GIB, availableBytes: 22 * GIB },
            cpu: { cores: 12, usagePct: 15 },
        });
        expect(hardwareScoreOf(healthy)).toBeGreaterThan(hardwareScoreOf(tightCpu));
        const selected = selectClusterHost({
            engine: 'agy',
            candidates: [tightMem, tightCpu, healthy],
            activeBreakers: new Set(),
            settings: DEFAULT_CLUSTER_SETTINGS,
        });
        expect(selected.best?.machineId).toBe('m-healthy');
        expect(selected.excluded['m-tight-mem']).toBe('memory_pressure');
        expect(selected.excluded['m-tight-cpu']).toBe('cpu_saturated');

        // Soft fallback: if EVERY online node is under CPU/RAM pressure, still pick the best available rather than failing closed
        const allTight = selectClusterHost({
            engine: 'agy',
            candidates: [tightMem, tightCpu],
            activeBreakers: new Set(),
            settings: DEFAULT_CLUSTER_SETTINGS,
        });
        expect(allTight.best).toBeDefined();

        // Do not migrate an overloaded host onto a peer below lowQuotaFloorPct (e.g. 0% quota)
        const zeroQuotaPeer = cand('m-zero-quota', {
            quota: { sevenDayRemainingPct: 0, fiveHourRemainingPct: 0 },
            memory: { totalBytes: 32 * GIB, availableBytes: 24 * GIB },
            cpu: { cores: 12, usagePct: 10 },
        });
        const blockedByQuota = shouldRebalanceClusterSession({
            engine: 'agy',
            candidates: [tightCpu, zeroQuotaPeer],
            activeBreakers: new Set(),
            settings: { ...DEFAULT_CLUSTER_SETTINGS, rebalanceIdleSessions: true },
            currentMachineId: 'm-tight-cpu',
        });
        expect(blockedByQuota.rebalance).toBe(false);
    });

    it('does not ping-pong when both current host and peer share preferredTags or when rebalanceScoreDelta is 0', () => {
        const hostA = cand('host-a', {
            poolId: 'pool-a',
            quota: { sevenDayRemainingPct: 80, fiveHourRemainingPct: 80 },
            poolActiveSessions: 5,
            machineActiveSessions: 5,
            tags: ['intranet-db'],
        });
        const hostB = cand('host-b', {
            poolId: 'pool-b',
            quota: { sevenDayRemainingPct: 80, fiveHourRemainingPct: 80 },
            poolActiveSessions: 5,
            machineActiveSessions: 5,
            tags: ['intranet-db'],
        });
        const delta10 = { ...DEFAULT_CLUSTER_SETTINGS, rebalanceIdleSessions: true, rebalanceScoreDelta: 10 };
        const aToB = shouldRebalanceClusterSession({
            engine: 'agy',
            candidates: [hostA, hostB],
            activeBreakers: new Set(),
            settings: delta10,
            currentMachineId: 'host-a',
            preferredTags: ['intranet-db'],
        });
        const bToA = shouldRebalanceClusterSession({
            engine: 'agy',
            candidates: [hostA, hostB],
            activeBreakers: new Set(),
            settings: delta10,
            currentMachineId: 'host-b',
            preferredTags: ['intranet-db'],
        });
        expect(aToB.rebalance).toBe(false);
        expect(bToA.rebalance).toBe(false);

        // Even with rebalanceScoreDelta=0, the minimum hysteresis floor prevents single-session untagged ping-pong
        const zeroDelta = { ...DEFAULT_CLUSTER_SETTINGS, rebalanceIdleSessions: true, rebalanceScoreDelta: 0 };
        const untaggedOne = cand('u-1', { poolId: 'p1', quota: { sevenDayRemainingPct: 80, fiveHourRemainingPct: 80 }, poolActiveSessions: 1, machineActiveSessions: 1 });
        const untaggedZero = cand('u-0', { poolId: 'p2', quota: { sevenDayRemainingPct: 80, fiveHourRemainingPct: 80 }, poolActiveSessions: 0, machineActiveSessions: 0 });
        const noPingPong = shouldRebalanceClusterSession({
            engine: 'agy',
            candidates: [untaggedOne, untaggedZero],
            activeBreakers: new Set(),
            settings: zeroDelta,
            currentMachineId: 'u-1',
        });
        expect(noPingPong.rebalance).toBe(false);
    });

    it('does not inherit stale trippedAt from an expired unpruned breaker on subsequent session report', () => {
        let now = 1_000_000;
        const reg = createClusterBreakerRegistry(() => now);
        const first = reg.record({ kind: 'region_restricted', machineId: 'm1', engine: 'claude' }, { kind: 'session', accountId: 'u1', admin: false });
        expect(first?.trippedAt).toBe(1_000_000);
        // Advance past both the 30s cooldown and the 120s dedup window without calling list()/prune()
        now += 150_000;
        const second = reg.record({ kind: 'region_restricted', machineId: 'm1', engine: 'claude' }, { kind: 'session', accountId: 'u1', admin: false });
        expect(second?.trippedAt).toBe(1_150_000);
        expect(second?.until).toBe(1_180_000);
    });

    it('hard-filters engineForbidden nodes before cpu_saturated eviction so auto-balance routes Codex to the authorized node', () => {
        const authorizedHot = cand('node-alpha', {
            cliAvailability: { agy: true, claude: true, codex: true },
            cpu: { cores: 16, usagePct: 98 },
            memory: { totalBytes: 32e9, availableBytes: 10e9 },
        });
        const unauthorizedCool = cand('node-beta', {
            cliAvailability: { agy: true, claude: true, codex: true },
            cpu: { cores: 16, usagePct: 2 },
            memory: { totalBytes: 32e9, availableBytes: 20e9 },
            engineForbidden: true,
        });
        const sel = selectClusterHost({
            engine: 'codex',
            candidates: [unauthorizedCool, authorizedHot],
            activeBreakers: new Set(),
            settings: DEFAULT_CLUSTER_SETTINGS,
        });
        expect(sel.excluded['node-beta']).toBe('engine_forbidden');
        expect(sel.best?.machineId).toBe('node-alpha');
        expect(sel.ranked.map((r) => r.machineId)).toEqual(['node-alpha']);
    });
});
