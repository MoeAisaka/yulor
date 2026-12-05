import { describe, expect, it } from 'vitest';
import {
    getUserTelemetrySnapshot,
    recordAccountTraffic,
    recordSessionMemorySample,
} from './userTelemetry';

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
});
