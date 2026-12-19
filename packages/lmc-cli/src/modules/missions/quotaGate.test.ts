import { describe, expect, it } from 'vitest';
import type { AccountQuotaSnapshot } from 'lmc-wire';
import { computeJitteredWakeAt, evaluateMissionQuotaGate } from './quotaGate';

const BASE_PACING = { resumeJitterMinMinutes: 2, resumeJitterMaxMinutes: 8 };

describe('Mission 3-engine Quota Gate (Phase B1)', () => {
    const now = Date.parse('2026-12-19T10:00:00Z');

    it('maps Antigravity groups (gemini vs claude_gpt), handles transient stale grace, and rejects hard sign_in_required', () => {
        const snap: AccountQuotaSnapshot = {
            providers: [
                {
                    engine: 'agy',
                    poolId: 'agy-1',
                    machineId: 'host-a',
                    status: 'ready',
                    plan: null,
                    capturedAt: now - 60_000,
                    stale: false,
                    refreshFailed: false,
                    windows: [],
                    groups: [
                        {
                            id: 'gemini',
                            windows: [
                                { id: 'five_hour', remaining: 80, resetsAt: now + 3600_000, durationMins: 300, pending: false },
                                { id: 'seven_day', remaining: 14, resetsAt: now + 7200_000, durationMins: 10080, pending: false },
                            ],
                        },
                        {
                            id: 'claude_gpt',
                            windows: [
                                { id: 'seven_day', remaining: 95, resetsAt: null, durationMins: 10080, pending: false },
                            ],
                        },
                    ],
                    resetCredits: null,
                },
            ],
        };

        // Gemini model sees 14% < 20% floor -> wait_quota with non-clock-aligned wake after resetsAt
        const geminiRes = evaluateMissionQuotaGate({
            engine: 'agy',
            model: 'gemini-4-neon',
            snapshot: snap,
            localMachineId: 'host-a',
            effectiveReserveFloorPct: 20,
            pacing: BASE_PACING,
            nowMs: now,
            rng: () => 0.4,
        });
        expect(geminiRes.decision).toBe('wait_quota');
        expect(geminiRes.minRemainingPct).toBe(14);
        expect(geminiRes.nextWakeAt).toBeGreaterThan(now + 7200_000);

        // Claude/GPT model on agy checks claude_gpt group (95%) -> allow
        const claudeGptRes = evaluateMissionQuotaGate({
            engine: 'agy',
            model: 'claude-opus-5-5',
            snapshot: snap,
            localMachineId: 'host-a',
            effectiveReserveFloorPct: 20,
            pacing: BASE_PACING,
            nowMs: now,
        });
        expect(claudeGptRes.decision).toBe('allow');
        expect(claudeGptRes.minRemainingPct).toBe(95);

        // Transient stale with retained sample within 15m grace still uses retained metrics
        const staleSnap: AccountQuotaSnapshot = {
            providers: [{ ...snap.providers[0], stale: true, refreshFailed: true, capturedAt: now - 5 * 60_000 }],
        };
        const staleOk = evaluateMissionQuotaGate({
            engine: 'agy',
            model: 'claude-opus-5-5',
            snapshot: staleSnap,
            localMachineId: 'host-a',
            effectiveReserveFloorPct: 20,
            pacing: BASE_PACING,
            nowMs: now,
        });
        expect(staleOk.decision).toBe('allow');
        expect(staleOk.mode).toBe('stale_grace');

        // Hard sign_in_required NEVER uses budget-only fallback
        const authFailSnap: AccountQuotaSnapshot = {
            providers: [{ ...snap.providers[0], status: 'sign_in_required' }],
        };
        const hardFail = evaluateMissionQuotaGate({
            engine: 'agy',
            snapshot: authFailSnap,
            localMachineId: 'host-a',
            effectiveReserveFloorPct: 20,
            pacing: BASE_PACING,
            allowBudgetOnlyFallbackWhenQuotaUnavailable: true,
            nowMs: now,
        });
        expect(hardFail.decision).toBe('unavailable');
    });

    it('enforces +10% hysteresis on resume, exponential backoff for resetsAt=null, and strict same-host sticky slot affinity', () => {
        const snap: AccountQuotaSnapshot = {
            providers: [
                {
                    engine: 'claude',
                    poolId: 'claude-local',
                    machineId: 'host-a',
                    plan: 'max',
                    capturedAt: now - 10_000,
                    stale: false,
                    refreshFailed: false,
                    windows: [
                        { id: 'five_hour', remaining: null, resetsAt: null, durationMins: 300, pending: false },
                        { id: 'seven_day', remaining: 26, resetsAt: null, durationMins: 10080, pending: false },
                        { id: 'fable_week', remaining: 50, resetsAt: null, durationMins: 10080, pending: false },
                    ],
                    resetCredits: null,
                },
                {
                    engine: 'claude',
                    poolId: 'claude-remote',
                    machineId: 'host-b',
                    plan: 'max',
                    capturedAt: now - 10_000,
                    stale: false,
                    refreshFailed: false,
                    windows: [
                        { id: 'seven_day', remaining: 99, resetsAt: null, durationMins: 10080, pending: false },
                    ],
                    resetCredits: null,
                },
            ],
        };

        // Active run with 26% >= 20% floor -> allow (ignores host-b remote 99%!)
        const activeRes = evaluateMissionQuotaGate({
            engine: 'claude',
            snapshot: snap,
            localMachineId: 'host-a',
            effectiveReserveFloorPct: 20,
            pacing: BASE_PACING,
            wasWaitingQuota: false,
            nowMs: now,
        });
        expect(activeRes.decision).toBe('allow');
        expect(activeRes.selectedSubscriptionFingerprint).toBe('claude:claude-local');

        // Waiting mission requires floor + 10% = 30% -> 26% stays waiting with 5m -> 15m -> 30m backoff!
        const wait0 = evaluateMissionQuotaGate({
            engine: 'claude',
            snapshot: snap,
            localMachineId: 'host-a',
            effectiveReserveFloorPct: 20,
            pacing: BASE_PACING,
            wasWaitingQuota: true,
            consecutiveNoResetChecks: 0,
            nowMs: now,
            rng: () => 0.1,
        });
        const wait1 = evaluateMissionQuotaGate({
            engine: 'claude',
            snapshot: snap,
            localMachineId: 'host-a',
            effectiveReserveFloorPct: 20,
            pacing: BASE_PACING,
            wasWaitingQuota: true,
            consecutiveNoResetChecks: 1,
            nowMs: now,
            rng: () => 0.1,
        });
        const wait2 = evaluateMissionQuotaGate({
            engine: 'claude',
            snapshot: snap,
            localMachineId: 'host-a',
            effectiveReserveFloorPct: 20,
            pacing: BASE_PACING,
            wasWaitingQuota: true,
            consecutiveNoResetChecks: 2,
            nowMs: now,
            rng: () => 0.1,
        });
        expect(wait0.decision).toBe('wait_quota');
        expect(wait0.effectiveThresholdPct).toBe(30);
        expect(wait1.nextWakeAt!).toBeGreaterThan(wait0.nextWakeAt!);
        expect(wait2.nextWakeAt!).toBeGreaterThan(wait1.nextWakeAt!);
    });

    it('supports Codex usageCredits-backed pools and avoids :00/:15/:30/:45 clock alignment', () => {
        const snap: AccountQuotaSnapshot = {
            providers: [
                {
                    engine: 'codex',
                    poolId: 'codex-main',
                    machineId: 'host-a',
                    plan: null,
                    capturedAt: now - 10_000,
                    stale: false,
                    refreshFailed: false,
                    windows: [],
                    usageCredits: { balance: 420.5, unlimited: false, capturedAt: now - 10_000, stale: false },
                    supplemental: null,
                    resetCredits: null,
                },
            ],
        };
        const res = evaluateMissionQuotaGate({
            engine: 'codex',
            snapshot: snap,
            localMachineId: 'host-a',
            effectiveReserveFloorPct: 20,
            pacing: BASE_PACING,
            nowMs: now,
        });
        expect(res.decision).toBe('allow');
        expect(res.selectedSubscriptionFingerprint).toBe('codex:codex-main');

        for (let i = 0; i < 150; i++) {
            const w = computeJitteredWakeAt(now + i * 9_000, BASE_PACING, () => (i % 100) / 100);
            const sec = Math.floor(w / 1000) % 900;
            expect(sec).toBeGreaterThan(45);
            expect(sec).toBeLessThan(855);
        }
    });
});
