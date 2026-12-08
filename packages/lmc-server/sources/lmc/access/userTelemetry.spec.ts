import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
    clearSessionTelemetrySample,
    flushUserTrafficLedger,
    getUserTelemetrySnapshot,
    queryAccountTrafficRange,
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
});
