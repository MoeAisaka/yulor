import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
    clearSessionTelemetrySample,
    flushUserTrafficLedger,
    flushUserTrafficLedgerAsync,
    getFleetLiveConcurrencySnapshot,
    getUserTelemetrySnapshot,
    queryAccountRollingTrafficRange,
    queryAccountTrafficRange,
    queryFleetTrafficRange,
    recordAccountAiTraffic,
    recordAccountTraffic,
    recordSessionActivitySample,
    recordSessionMemorySample,
    resetUserTelemetryForTests,
} from './userTelemetry';

afterEach(() => {
    delete process.env.DATA_DIR;
    resetUserTelemetryForTests();
});

describe('userTelemetry', () => {
    it('tracks live & peak RSS memory and rx/tx request frequency per account', () => {
        const accountId = `acct_tel_${Date.now()}`;
        const now = Date.now();

        recordSessionMemorySample({ accountId, sessionId: 'sess_a', rssBytes: 120 * 1024 * 1024, now });
        recordSessionMemorySample({ accountId, sessionId: 'sess_b', rssBytes: 80 * 1024 * 1024, now });
        recordAccountTraffic({ accountId, rxBytes: 4096, txBytes: 1024, countRequest: true, now });
        recordAccountTraffic({ accountId, rxBytes: 2048, countRequest: true, now: now + 500 });

        const snap = getUserTelemetrySnapshot(accountId, now + 1000);
        expect(snap.activeSessionCount).toBe(2);
        expect(snap.liveMemoryBytes).toBe(200 * 1024 * 1024);
        expect(snap.peakMemoryBytes).toBe(200 * 1024 * 1024);
        expect(snap.rxBytes).toBe(6144);
        expect(snap.txBytes).toBe(1024);
        expect(snap.liveRequestCount).toBe(2);
        expect(snap.requestsLastHour).toBe(2);
        expect(snap.peakRequestsPerHour).toBeGreaterThanOrEqual(2);

        // After sessions expire, live memory drops to 0 while peak is preserved
        const expiredSnap = getUserTelemetrySnapshot(accountId, now + 10 * 60_000);
        expect(expiredSnap.activeSessionCount).toBe(0);
        expect(expiredSnap.liveMemoryBytes).toBe(0);
        expect(expiredSnap.peakMemoryBytes).toBe(200 * 1024 * 1024);
    });

    it('tracks live running concurrency and clears ended sessions cleanly', () => {
        const now = Date.now();
        recordSessionActivitySample({ accountId: 'acct_m1', sessionId: 's1', thinking: true, now });
        recordSessionActivitySample({ accountId: 'acct_m1', sessionId: 's2', thinking: false, now });
        recordSessionActivitySample({ accountId: 'acct_m2', sessionId: 's3', thinking: true, now });
        recordSessionMemorySample({ accountId: 'acct_m1', sessionId: 's1', rssBytes: 150 * 1024 * 1024, now });

        const snap1 = getUserTelemetrySnapshot('acct_m1', now + 1000);
        expect(snap1.runningConcurrency).toBe(1);
        expect(snap1.onlineSessionCount).toBe(2);
        expect(snap1.liveMemoryBytes).toBe(150 * 1024 * 1024);

        // Ending s1 drops both running concurrency and live memory immediately while keeping s2 online
        clearSessionTelemetrySample('s1');
        const snapAfterEnd = getUserTelemetrySnapshot('acct_m1', now + 2000);
        expect(snapAfterEnd.runningConcurrency).toBe(0);
        expect(snapAfterEnd.onlineSessionCount).toBe(1);
        expect(snapAfterEnd.liveMemoryBytes).toBe(0);
        expect(snapAfterEnd.peakMemoryBytes).toBe(150 * 1024 * 1024);

        // Other account remains isolated
        expect(getUserTelemetrySnapshot('acct_m2', now + 2000).runningConcurrency).toBe(1);
    });

    it('persists hourly AI outbound & sync traffic to disk across restarts and filters strictly by time range', () => {
        const dir = mkdtempSync(join(tmpdir(), 'lmc-traffic-ledger-'));
        try {
            process.env.DATA_DIR = dir;
            resetUserTelemetryForTests();
            const hourMs = 3600_000;
            const now = Math.floor(Date.now() / hourMs) * hourMs + 1000;
            const threeDaysAgo = now - 3 * 24 * hourMs;

            recordAccountAiTraffic({ accountId: 'acct_a', provider: 'antigravity', upBytes: 12_000_000, downBytes: 400_000, occurredAt: now });
            recordAccountAiTraffic({ accountId: 'acct_a', provider: 'claude', upBytes: 5_000_000, downBytes: 200_000, occurredAt: threeDaysAgo });
            recordAccountTraffic({ accountId: 'acct_a', rxBytes: 8192, txBytes: 16384, countRequest: true, now });
            flushUserTrafficLedger(now);

            // Simulate server restart by resetting in-memory caches while keeping DATA_DIR
            resetUserTelemetryForTests();

            const last24h = queryAccountTrafficRange('acct_a', now - 24 * hourMs, now + hourMs);
            expect(last24h.aiUpBytes).toBe(12_000_000);
            expect(last24h.aiDownBytes).toBe(400_000);
            expect(last24h.aiTotalBytes).toBe(12_400_000);
            expect(last24h.aiByProvider).toEqual({ antigravity: { up: 12_000_000, down: 400_000 } });
            expect(last24h.syncRxBytes).toBe(8192);
            expect(last24h.syncTxBytes).toBe(16384);
            expect(last24h.measuredAiHours.size).toBe(1);

            const last7d = queryAccountTrafficRange('acct_a', now - 7 * 24 * hourMs, now + hourMs);
            expect(last7d.aiUpBytes).toBe(17_000_000);
            expect(last7d.aiDownBytes).toBe(600_000);
            expect(last7d.aiTotalBytes).toBe(17_600_000);
            expect(last7d.aiByProvider).toEqual({
                antigravity: { up: 12_000_000, down: 400_000 },
                claude: { up: 5_000_000, down: 200_000 },
            });
            expect(last7d.measuredAiHours.size).toBe(2);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('tracks per-machine AI traffic across restarts and computes rolling 1h/24h fleet throughput & concurrency', () => {
        const dir = mkdtempSync(join(tmpdir(), 'lmc-fleet-traffic-'));
        try {
            process.env.DATA_DIR = dir;
            resetUserTelemetryForTests();
            const now = Date.now();
            recordSessionMemorySample({ accountId: 'u1', sessionId: 's1', machineId: 'm-1', rssBytes: 100 * 1024 * 1024, now });
            recordSessionActivitySample({ accountId: 'u1', sessionId: 's1', machineId: 'm-1', thinking: true, now });
            recordSessionActivitySample({ accountId: 'u2', sessionId: 's2', machineId: 'm-2', thinking: false, now });

            const conc = getFleetLiveConcurrencySnapshot(now + 1000);
            expect(conc.runningConcurrency).toBe(1);
            expect(conc.activeSessions).toBe(2);
            expect(conc.thinkingSessionIds).toEqual(['s1']);
            expect(conc.byMachine['m-1']).toEqual({ running: 1, active: 1 });
            expect(conc.byMachine['m-2']).toEqual({ running: 0, active: 1 });

            recordAccountAiTraffic({ accountId: 'u1', provider: 'antigravity', machineId: 'm-1', upBytes: 5_000_000, downBytes: 1_000_000, occurredAt: now });
            recordAccountAiTraffic({ accountId: 'u2', provider: 'openai', machineId: 'm-2', upBytes: 2_000_000, downBytes: 500_000, occurredAt: now });
            recordAccountTraffic({ accountId: 'u1', rxBytes: 100_000, txBytes: 50_000, countRequest: true, now });
            flushUserTrafficLedger(now);

            const beforeRestart1h = queryFleetTrafficRange(now - 3600_000, now + 1000, now + 1000);
            expect(beforeRestart1h.aiTotalBytes).toBe(8_500_000);
            expect(beforeRestart1h.totalBytes).toBe(8_650_000);
            expect(beforeRestart1h.byMachine['m-1'].aiTotalBytes).toBe(6_000_000);
            expect(beforeRestart1h.byMachine['m-2'].aiTotalBytes).toBe(2_500_000);

            // Simulate container restart: persisted minute buckets seamlessly keep 1h & 24h traffic accurate
            resetUserTelemetryForTests();
            const afterRestart1h = queryFleetTrafficRange(now - 3600_000, now + 1000, now + 1000);
            expect(afterRestart1h.aiTotalBytes).toBe(8_500_000);
            expect(afterRestart1h.byMachine['m-1'].aiTotalBytes).toBe(6_000_000);
            const afterRestart24h = queryFleetTrafficRange(now - 24 * 3600_000, now + 1000, now + 1000);
            expect(afterRestart24h.totalBytes).toBe(8_650_000);
            expect(afterRestart24h.byMachine['m-2'].aiTotalBytes).toBe(2_500_000);

            // Cross-hour rolling 1h precision & 24h boundary exclusion after restart (P2-1 regression)
            const hourMs = 3_600_000;
            const boundaryNow = Math.floor(now / hourMs) * hourMs + 10 * 60_000; // HH:10
            const oldPrevHourTs = boundaryNow - 65 * 60_000; // HH-1:05 (outside last 60m)
            const recentPrevHourTs = boundaryNow - 20 * 60_000; // HH-1:50 (inside last 60m)
            const dayAgoOutsideTs = boundaryNow - 24 * hourMs - 15 * 60_000; // 24h15m ago (25th hour)
            resetUserTelemetryForTests();
            rmSync(dir, { recursive: true, force: true });
            const dir2 = mkdtempSync(join(tmpdir(), 'lmc-fleet-boundary-'));
            try {
                process.env.DATA_DIR = dir2;
                resetUserTelemetryForTests();
                recordAccountAiTraffic({ accountId: 'u1', provider: 'openai', machineId: 'm-1', upBytes: 1_000, downBytes: 0, occurredAt: dayAgoOutsideTs });
                recordAccountAiTraffic({ accountId: 'u1', provider: 'openai', machineId: 'm-1', upBytes: 2_000, downBytes: 0, occurredAt: oldPrevHourTs });
                recordAccountAiTraffic({ accountId: 'u1', provider: 'openai', machineId: 'm-1', upBytes: 4_000, downBytes: 0, occurredAt: recentPrevHourTs });
                recordAccountAiTraffic({ accountId: 'u1', provider: 'openai', machineId: 'm-1', upBytes: 8_000, downBytes: 0, occurredAt: boundaryNow - 60_000 });
                flushUserTrafficLedger(boundaryNow);
                resetUserTelemetryForTests();

                const rolling1h = queryFleetTrafficRange(boundaryNow - hourMs, boundaryNow, boundaryNow);
                expect(rolling1h.aiTotalBytes).toBe(12_000); // 4_000 + 8_000 only; excludes oldPrevHourTs!
                expect(rolling1h.byMachine['m-1'].aiTotalBytes).toBe(12_000);

                const rolling24h = queryFleetTrafficRange(boundaryNow - 24 * hourMs, boundaryNow, boundaryNow);
                // Strictly at most 24 hourly buckets (excludes the 25th hour bucket dayAgoOutsideTs)
                expect(rolling24h.aiTotalBytes).toBe(14_000); // 2_000 + 4_000 + 8_000, NOT +1_000

                // P2-01 regression: non-integer minute & non-integer hour rolling 1h/24h precision before & after restart
                const dir3 = mkdtempSync(join(tmpdir(), 'lmc-fleet-submin-'));
                try {
                    process.env.DATA_DIR = dir3;
                    resetUserTelemetryForTests();
                    const probeNow = Math.floor(now / hourMs) * hourMs + 10 * 60_000 + 30_000; // HH:10:30
                    recordAccountAiTraffic({ accountId: 'u1', provider: 'openai', machineId: 'm-1', upBytes: 4_000, downBytes: 0, occurredAt: probeNow - (23 * 60 + 40) * 60_000 }); // -23h40m
                    recordAccountAiTraffic({ accountId: 'u1', provider: 'openai', machineId: 'm-1', upBytes: 2_000, downBytes: 0, occurredAt: probeNow - (3600_000 + 10_000) }); // -1h10s
                    recordAccountAiTraffic({ accountId: 'u1', provider: 'openai', machineId: 'm-1', upBytes: 1_000, downBytes: 0, occurredAt: probeNow - 30_000 }); // -30s

                    const live1h = queryFleetTrafficRange(probeNow - hourMs, probeNow, probeNow);
                    const live24h = queryFleetTrafficRange(probeNow - 24 * hourMs, probeNow, probeNow);
                    expect(live1h.aiTotalBytes).toBe(1_000);
                    expect(live1h.byMachine['m-1'].aiTotalBytes).toBe(1_000);
                    expect(live24h.aiTotalBytes).toBe(7_000);
                    expect(live24h.byMachine['m-1'].aiTotalBytes).toBe(7_000);

                    flushUserTrafficLedger(probeNow);
                    resetUserTelemetryForTests();
                    const restart1h = queryFleetTrafficRange(probeNow - hourMs, probeNow, probeNow);
                    const restart24h = queryFleetTrafficRange(probeNow - 24 * hourMs, probeNow, probeNow);
                    expect(restart1h.aiTotalBytes).toBe(1_000);
                    expect(restart1h.byMachine['m-1'].aiTotalBytes).toBe(1_000);
                    expect(restart24h.aiTotalBytes).toBe(7_000);
                    expect(restart24h.byMachine['m-1'].aiTotalBytes).toBe(7_000);

                    // P2-01b: exact 24h+1s exclusion at HH:10:30 before & after restart
                    const dir4 = mkdtempSync(join(tmpdir(), 'lmc-fleet-24h1s-'));
                    try {
                        process.env.DATA_DIR = dir4;
                        resetUserTelemetryForTests();
                        recordAccountAiTraffic({ accountId: 'u1', provider: 'openai', machineId: 'm-1', upBytes: 6_000, downBytes: 0, occurredAt: probeNow - (24 * hourMs + 1_000) });
                        expect(queryFleetTrafficRange(probeNow - 24 * hourMs, probeNow, probeNow).aiTotalBytes).toBe(0);
                        flushUserTrafficLedger(probeNow);
                        resetUserTelemetryForTests();
                        expect(queryFleetTrafficRange(probeNow - 24 * hourMs, probeNow, probeNow).aiTotalBytes).toBe(0);
                    } finally {
                        rmSync(dir4, { recursive: true, force: true });
                    }

                    // P2-02b: legacy hourly-only ledger seamless bridge (8000B -> +100B = 8100B, zero cliff)
                    const dir5 = mkdtempSync(join(tmpdir(), 'lmc-fleet-legacy-bridge-'));
                    try {
                        process.env.DATA_DIR = dir5;
                        resetUserTelemetryForTests();
                        const legacyHour = Math.floor((probeNow - 2 * hourMs) / hourMs);
                        writeFileSync(join(dir5, 'lmc-account-traffic.json'), JSON.stringify({
                            schemaVersion: 1,
                            accounts: {
                                u1: {
                                    [String(legacyHour)]: { aiUpBytes: 8_000, aiDownBytes: 0, aiByProvider: { openai: { up: 8_000, down: 0 } }, syncRxBytes: 0, syncTxBytes: 0, requests: 1 },
                                },
                            },
                            machines: {
                                'm-1': { [String(legacyHour)]: { aiUpBytes: 8_000, aiDownBytes: 0 } },
                            },
                        }), 'utf8');
                        expect(queryFleetTrafficRange(probeNow - 24 * hourMs, probeNow, probeNow).aiTotalBytes).toBe(8_000);
                        recordAccountAiTraffic({ accountId: 'u1', provider: 'openai', machineId: 'm-1', upBytes: 100, downBytes: 0, occurredAt: probeNow });
                        const bridged = queryFleetTrafficRange(probeNow - 24 * hourMs, probeNow, probeNow);
                        expect(bridged.aiTotalBytes).toBe(8_100);
                        expect(bridged.byMachine['m-1'].aiTotalBytes).toBe(8_100);
                        flushUserTrafficLedger(probeNow);
                        resetUserTelemetryForTests();
                        const bridgedAfterRestart = queryFleetTrafficRange(probeNow - 24 * hourMs, probeNow, probeNow);
                        expect(bridgedAfterRestart.aiTotalBytes).toBe(8_100);
                        expect(bridgedAfterRestart.byMachine['m-1'].aiTotalBytes).toBe(8_100);
                    } finally {
                        rmSync(dir5, { recursive: true, force: true });
                    }
                } finally {
                    rmSync(dir3, { recursive: true, force: true });
                }
            } finally {
                rmSync(dir2, { recursive: true, force: true });
            }
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('preserves pre-upgrade per-account hourly traffic when upgrading from a ledger with fleetSeconds but no accountSeconds', () => {
        const dir = mkdtempSync(join(tmpdir(), 'lmc-acct-rolling-upgrade-'));
        try {
            process.env.DATA_DIR = dir;
            resetUserTelemetryForTests();
            const hourMs = 3_600_000;
            const probeNow = Math.floor(Date.now() / hourMs) * hourMs + 10 * 60_000 + 30_000;
            const legacyHour = Math.floor((probeNow - 2 * hourMs) / hourMs);
            // Pre-upgrade ledger: global fineRingStartedAtMs & fleetSeconds exist, accountSeconds does not yet exist
            writeFileSync(join(dir, 'lmc-account-traffic.json'), JSON.stringify({
                schemaVersion: 1,
                fineRingStartedAtMs: probeNow - 12 * hourMs,
                fleetSeconds: {
                    [String(Math.floor((probeNow - 2 * hourMs) / 1000))]: {
                        aiUpBytes: 8_000, aiDownBytes: 0, syncRxBytes: 0, syncTxBytes: 0, requests: 1,
                    },
                },
                accounts: {
                    u1: {
                        [String(legacyHour)]: { aiUpBytes: 8_000, aiDownBytes: 0, aiByProvider: { openai: { up: 8_000, down: 0 } }, syncRxBytes: 0, syncTxBytes: 0, requests: 1 },
                    },
                },
            }), 'utf8');

            // Must NOT drop pre-upgrade 8000B to 0B
            expect(queryAccountRollingTrafficRange('u1', probeNow - 24 * hourMs, probeNow, probeNow).totalBytes).toBe(8_000);
            expect(queryAccountRollingTrafficRange('u1', probeNow - hourMs, probeNow, probeNow).totalBytes).toBe(0);

            // Adding new traffic bridges cleanly to 8100B without losing pre-upgrade history, and persists across restart
            recordAccountAiTraffic({ accountId: 'u1', provider: 'openai', upBytes: 100, downBytes: 0, occurredAt: probeNow });
            expect(queryAccountRollingTrafficRange('u1', probeNow - 24 * hourMs, probeNow, probeNow).totalBytes).toBe(8_100);
            expect(queryAccountRollingTrafficRange('u1', probeNow - hourMs, probeNow, probeNow).totalBytes).toBe(100);

            flushUserTrafficLedger(probeNow);
            resetUserTelemetryForTests();
            expect(queryAccountRollingTrafficRange('u1', probeNow - 24 * hourMs, probeNow, probeNow).totalBytes).toBe(8_100);
            expect(queryAccountRollingTrafficRange('u1', probeNow - hourMs, probeNow, probeNow).totalBytes).toBe(100);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('persists compact numeric tuples asynchronously without losing legacy compatibility or dirty writes', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'lmc-async-compact-'));
        try {
            process.env.DATA_DIR = dir;
            resetUserTelemetryForTests();
            const now = Date.now();

            recordAccountAiTraffic({ accountId: 'u_async', provider: 'openai', machineId: 'm_async', upBytes: 4096, downBytes: 1024, occurredAt: now });
            recordAccountTraffic({ accountId: 'u_async', rxBytes: 256, txBytes: 512, countRequest: true, now });

            await flushUserTrafficLedgerAsync(now);

            const onDisk = JSON.parse(readFileSync(join(dir, 'lmc-account-traffic.json'), 'utf8'));
            const secKey = String(Math.floor(now / 1000));
            expect(Array.isArray(onDisk.fleetSeconds[secKey])).toBe(true);
            expect(onDisk.fleetSeconds[secKey]).toEqual([4096, 1024, 256, 512, 1]);
            expect(onDisk.machineSeconds.m_async[secKey]).toEqual([4096, 1024]);
            expect(onDisk.accountSeconds.u_async[secKey]).toEqual([4096, 1024, 256, 512, 1]);

            // Reload from compact tuple file and verify exact rolling queries
            resetUserTelemetryForTests();
            const fleet = queryFleetTrafficRange(now - 60_000, now + 1_000, now + 1_000);
            expect(fleet.aiUpBytes).toBe(4096);
            expect(fleet.aiDownBytes).toBe(1024);
            expect(fleet.syncRxBytes).toBe(256);
            expect(fleet.syncTxBytes).toBe(512);
            expect(fleet.requests).toBe(1);
            expect(fleet.byMachine.m_async.aiTotalBytes).toBe(5120);

            const acct = queryAccountRollingTrafficRange('u_async', now - 60_000, now + 1_000, now + 1_000);
            expect(acct.totalBytes).toBe(5888);

            // Recording more traffic while an async flush is in flight keeps dirty state and persists cleanly
            recordAccountAiTraffic({ accountId: 'u_async', provider: 'openai', machineId: 'm_async', upBytes: 100, downBytes: 0, occurredAt: now + 1_000 });
            const inflight = flushUserTrafficLedgerAsync(now + 1_000);
            recordAccountAiTraffic({ accountId: 'u_async', provider: 'openai', machineId: 'm_async', upBytes: 200, downBytes: 0, occurredAt: now + 2_000 });
            await inflight;
            await flushUserTrafficLedgerAsync(now + 2_000);

            resetUserTelemetryForTests();
            expect(queryFleetTrafficRange(now - 60_000, now + 5_000, now + 5_000).aiUpBytes).toBe(4396);

            // An interleaved synchronous shutdown flush must NEVER be overwritten by an older in-flight async flush.
            recordAccountAiTraffic({ accountId: 'u_async', provider: 'openai', machineId: 'm_async', upBytes: 300, downBytes: 0, occurredAt: now + 3_000 });
            const staleAsync = flushUserTrafficLedgerAsync(now + 3_000);
            recordAccountAiTraffic({ accountId: 'u_async', provider: 'openai', machineId: 'm_async', upBytes: 400, downBytes: 0, occurredAt: now + 4_000 });
            flushUserTrafficLedger(now + 4_000);
            await staleAsync;

            resetUserTelemetryForTests();
            expect(queryFleetTrafficRange(now - 60_000, now + 10_000, now + 10_000).aiUpBytes).toBe(5096);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('fails closed on corrupt or unreadable existing ledger file instead of overwriting it with empty data', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'lmc-corrupt-ledger-'));
        try {
            process.env.DATA_DIR = dir;
            const ledgerPath = join(dir, 'lmc-account-traffic.json');
            const sentinel = '{"corrupt_but_must_not_be_clobbered": true';
            writeFileSync(ledgerPath, sentinel, { mode: 0o600 });
            resetUserTelemetryForTests();
            const now = Date.now();

            recordAccountAiTraffic({ accountId: 'u_guard', provider: 'openai', upBytes: 1024, downBytes: 512, occurredAt: now });
            recordAccountTraffic({ accountId: 'u_guard', rxBytes: 64, txBytes: 128, countRequest: true, now });

            // Both sync and async flush must refuse to overwrite the existing unreadable/corrupt file
            flushUserTrafficLedger(now);
            await flushUserTrafficLedgerAsync(now);
            expect(readFileSync(ledgerPath, 'utf8')).toBe(sentinel);

            // Once the corrupt file is explicitly removed, consecutive sync & async flushes recover and persist cumulatively.
            rmSync(ledgerPath, { force: true });
            flushUserTrafficLedger(now + 1_000);
            recordAccountAiTraffic({ accountId: 'u_guard', provider: 'openai', upBytes: 2048, downBytes: 1024, occurredAt: now + 2_000 });
            await flushUserTrafficLedgerAsync(now + 2_000);
            resetUserTelemetryForTests();
            const recovered = queryAccountTrafficRange('u_guard', now - 3_600_000, now + 3_600_000);
            expect(recovered.aiUpBytes).toBe(3072);
            expect(recovered.aiDownBytes).toBe(1536);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
