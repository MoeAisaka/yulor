import { describe, expect, it } from 'vitest';
import { buildSharedMachineQuotaHeadroom } from './deviceRuns';

describe('buildSharedMachineQuotaHeadroom', () => {
    it('returns rounded 5h/7d remaining percentages and status strictly for allowedEngines with zero private fields', () => {
        const result = buildSharedMachineQuotaHeadroom({
            daemonState: {
                clusterPools: {
                    agy: {
                        poolId: 'secret-pool-agy',
                        fiveHourRemainingPct: 84.6,
                        sevenDayRemainingPct: 62.2,
                        activeSessions: 2,
                    },
                    codex: {
                        poolId: 'secret-pool-codex',
                        fiveHourRemainingPct: 18.4,
                        sevenDayRemainingPct: 75,
                    },
                    claude: {
                        poolId: 'secret-pool-claude',
                        fiveHourRemainingPct: 3.2,
                        sevenDayRemainingPct: 40,
                    },
                },
            },
            metadata: {
                cliAccounts: {
                    claude: { poolId: 'secret-pool-claude', email: 'owner@example.com' },
                },
            },
            liveQuotaSnapshot: null,
            allowedEngines: ['agy', 'codex'],
        });

        expect(result).toEqual({
            agy: { fiveHourRemainingPct: 85, sevenDayRemainingPct: 62, status: 'ok' },
            codex: { fiveHourRemainingPct: 18, sevenDayRemainingPct: 75, status: 'low' },
        });
        expect(result.claude).toBeUndefined();
        const serialized = JSON.stringify(result);
        expect(serialized).not.toContain('secret-pool');
        expect(serialized).not.toContain('owner@example.com');
    });

    it('classifies <=5% as exhausted, 6..20% as low, >20% as ok, and clamps out-of-range values', () => {
        const result = buildSharedMachineQuotaHeadroom({
            daemonState: {
                clusterPools: {
                    claude: { fiveHourRemainingPct: 4.9, sevenDayRemainingPct: 90 },
                    codex: { fiveHourRemainingPct: 112, sevenDayRemainingPct: 20 },
                    agy: { fiveHourRemainingPct: -3 },
                },
            },
            metadata: {},
            liveQuotaSnapshot: null,
            allowedEngines: ['claude', 'codex', 'agy'],
        });

        expect(result).toEqual({
            claude: { fiveHourRemainingPct: 5, sevenDayRemainingPct: 90, status: 'exhausted' },
            codex: { fiveHourRemainingPct: 100, sevenDayRemainingPct: 20, status: 'low' },
            agy: { fiveHourRemainingPct: 0, status: 'exhausted' },
        });
    });

    it('omits engines that lack both 5h and 7d percentages', () => {
        const result = buildSharedMachineQuotaHeadroom({
            daemonState: {
                clusterPools: {
                    agy: { poolId: 'only-pool-id', activeSessions: 1 },
                },
            },
            metadata: {},
            liveQuotaSnapshot: null,
            allowedEngines: ['agy', 'claude'],
        });

        expect(result).toEqual({});
    });

    it('maps credit-based providers without 5h/7d windows to discrete status without exposing balances', () => {
        const result = buildSharedMachineQuotaHeadroom({
            daemonState: {},
            metadata: {},
            liveQuotaSnapshot: {
                providers: [
                    {
                        engine: 'codex',
                        plan: 'team',
                        capturedAt: Date.now(),
                        refreshFailed: false,
                        stale: false,
                        windows: [],
                        resetCredits: null,
                        usageCredits: { balance: 833.25, unlimited: false, capturedAt: Date.now(), stale: false },
                    },
                    {
                        engine: 'claude',
                        plan: 'max',
                        capturedAt: Date.now(),
                        refreshFailed: false,
                        stale: false,
                        windows: [],
                        resetCredits: null,
                        usageCredits: { balance: 0, unlimited: false, capturedAt: Date.now(), stale: false },
                    },
                ],
            },
            allowedEngines: ['codex', 'claude'],
        });

        expect(result).toEqual({
            codex: { status: 'ok' },
            claude: { status: 'exhausted' },
        });
        expect(JSON.stringify(result)).not.toContain('833');
        expect(JSON.stringify(result)).not.toContain('team');
    });
});
