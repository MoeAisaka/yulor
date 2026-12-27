import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountQuotaProvider, MachineQuotaSourceEntry } from 'lmc-wire';

const mocks = vi.hoisted(() => ({
    accountFindUnique: vi.fn(),
    policyFindMany: vi.fn(),
    getLiveTeamQuotaMachinesCached: vi.fn(),
    memberWeeklyQuotaEnabled: true,
    approvalPending: false,
    effectivePolicy: {
        clusterAccess: { enabled: false, engines: [] as string[], poolId: null, extraPoolIds: [], multiPoolMode: null },
        modelPolicy: { workerOnlyEngines: [] as string[] },
    },
    machineModes: new Map<string, 'cluster' | 'pinned'>(),
    machinePoolIds: new Map<string, string>(),
    pools: [{ id: 'default', name: 'Default', isDefault: true, departmentIds: [], allowFallbackToDefault: false, updatedAt: null }] as any[],
    deptMap: new Map<string, any>(),
    deptThrows: false,
    allowedPoolIds: ['default'] as string[] | null,
}));

vi.mock('@/storage/db', () => ({
    db: {
        account: { findUnique: (...a: any[]) => mocks.accountFindUnique(...a) },
        lmcResourcePolicy: { findMany: (...a: any[]) => mocks.policyFindMany(...a) },
    },
}));
vi.mock('@/app/api/quotaHistory', () => ({
    getLiveTeamQuotaMachinesCached: (...a: any[]) => mocks.getLiveTeamQuotaMachinesCached(...a),
}));
vi.mock('@/lmc/honors/store', () => ({
    honorStore: {
        getCommunityConfig: () => ({ memberWeeklyQuotaEnabled: mocks.memberWeeklyQuotaEnabled }),
    },
}));
vi.mock('@/lmc/access/memberPolicies', () => ({
    memberPolicyStore: {
        isApprovalPending: () => mocks.approvalPending,
    },
    resolveEffectiveMemberPolicy: () => mocks.effectivePolicy,
}));
vi.mock('@/lmc/access/clusterStore', () => ({
    clusterStore: {
        getMachineMode: (id: string) => mocks.machineModes.get(id) ?? 'pinned',
        getMachinePoolId: (id: string) => mocks.machinePoolIds.get(id) ?? 'default',
        listPools: () => mocks.pools,
        departmentPoolIndex: () => new Map(),
    },
}));
vi.mock('@/lmc/access/clusterPools', () => ({
    resolvePoolAccessFromDepartment: () => ({
        unrestricted: mocks.allowedPoolIds === null,
        primaryPoolId: mocks.allowedPoolIds?.[0] ?? null,
        extraPoolIds: [],
        allowedPoolIds: mocks.allowedPoolIds,
        routingMode: 'best_fit',
        routingModeSource: 'cluster_default',
    }),
}));
vi.mock('@/lmc/access/dingtalk/departments', () => ({
    resolveAccountDepartments: async () => {
        if (mocks.deptThrows) throw new Error('department store unavailable');
        return mocks.deptMap;
    },
}));

import {
    buildMemberWeeklyQuotaSummary,
    classifyWeeklyQuotaStatus,
    isUnsubscribedFreePlan,
    resolveMemberWeeklyQuotaForAccount,
} from './memberWeeklyQuota';

const NOW = Date.UTC(2026, 11, 25, 0, 0, 0);

function agyProvider(overrides: Partial<AccountQuotaProvider> & {
    sevenDayRemaining: number | null;
    sevenDayResetsAt?: number | null;
}): AccountQuotaProvider {
    const { sevenDayRemaining, sevenDayResetsAt = NOW + 3600_000, ...rest } = overrides;
    return {
        engine: 'agy',
        status: 'ready',
        plan: 'pro',
        capturedAt: NOW - 60_000,
        checkedAt: NOW - 60_000,
        refreshFailed: false,
        stale: false,
        windows: [],
        groups: [
            {
                id: 'gemini',
                windows: [
                    { id: 'five_hour', remaining: 95, resetsAt: NOW + 1800_000, durationMins: 300, pending: false },
                    { id: 'seven_day', remaining: sevenDayRemaining, resetsAt: sevenDayResetsAt, durationMins: 10080, pending: false },
                ],
            },
            {
                id: 'claude_gpt',
                windows: [
                    { id: 'seven_day', remaining: 100, resetsAt: null, durationMins: 10080, pending: false },
                ],
            },
        ],
        resetCredits: null,
        ...rest,
    };
}

function nativeProvider(
    engine: 'claude' | 'codex',
    sevenDayRemaining: number | null,
    overrides: Partial<AccountQuotaProvider> = {},
    resetsAt: number | null = NOW + 86_400_000,
): AccountQuotaProvider {
    return {
        engine,
        plan: 'max',
        capturedAt: NOW - 30_000,
        refreshFailed: false,
        stale: false,
        windows: [
            { id: 'five_hour', remaining: 100, resetsAt: NOW + 3600_000, durationMins: 300, pending: false },
            { id: 'seven_day', remaining: sevenDayRemaining, resetsAt, durationMins: 10080, pending: false },
        ],
        resetCredits: null,
        ...overrides,
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    mocks.memberWeeklyQuotaEnabled = true;
    mocks.approvalPending = false;
    mocks.effectivePolicy = {
        clusterAccess: { enabled: false, engines: [], poolId: null, extraPoolIds: [], multiPoolMode: null },
        modelPolicy: { workerOnlyEngines: [] },
    };
    mocks.machineModes.clear();
    mocks.machinePoolIds.clear();
    mocks.pools = [{ id: 'default', name: 'Default', isDefault: true, departmentIds: [], allowFallbackToDefault: false, updatedAt: null }];
    mocks.deptMap.clear();
    mocks.deptThrows = false;
    mocks.allowedPoolIds = ['default'];
    mocks.accountFindUnique.mockResolvedValue({ enabled: true, role: 'member' });
    mocks.policyFindMany.mockResolvedValue([]);
    mocks.getLiveTeamQuotaMachinesCached.mockResolvedValue({ machines: [], timedOut: false });
});

describe('buildMemberWeeklyQuotaSummary', () => {
    it('classifies plenty (>=50), steady (20..49), and tight (<20)', () => {
        expect(classifyWeeklyQuotaStatus(100)).toBe('plenty');
        expect(classifyWeeklyQuotaStatus(50)).toBe('plenty');
        expect(classifyWeeklyQuotaStatus(49)).toBe('steady');
        expect(classifyWeeklyQuotaStatus(20)).toBe('steady');
        expect(classifyWeeklyQuotaStatus(19)).toBe('tight');
        expect(classifyWeeklyQuotaStatus(0)).toBe('tight');
    });

    it('deduplicates hosts sharing the same poolId before averaging across distinct pools, keeps earliest reset, and reports real sample timestamp', () => {
        const earlyReset = NOW + 8 * 3600_000;
        const lateReset = NOW + 50 * 3600_000;
        const entries: MachineQuotaSourceEntry[] = [
            {
                machineId: 'm-mini',
                machineName: 'MacMini',
                snapshot: {
                    providers: [
                        agyProvider({
                            poolId: 'agy-main',
                            accountLabel: 'Main #1',
                            egressLabel: 'UK-1',
                            sevenDayRemaining: 44.5,
                            sevenDayResetsAt: lateReset,
                        }),
                        nativeProvider('claude', 100, { poolId: 'claude-main', accountLabel: 'Max #1', egressLabel: 'UK-1' }),
                    ],
                },
            },
            {
                machineId: 'm-book',
                machineName: 'MacBook',
                snapshot: {
                    providers: [
                        agyProvider({
                            poolId: 'agy-main',
                            accountLabel: 'Main #1',
                            egressLabel: 'UK-1',
                            sevenDayRemaining: 44.5,
                            sevenDayResetsAt: lateReset,
                        }),
                    ],
                },
            },
            {
                machineId: 'm-work1',
                machineName: 'Work-1',
                snapshot: {
                    providers: [
                        agyProvider({
                            poolId: 'agy-main',
                            accountLabel: 'Main #1',
                            egressLabel: 'UK-1',
                            sevenDayRemaining: 44.5,
                            sevenDayResetsAt: lateReset,
                        }),
                    ],
                },
            },
            {
                machineId: 'm-work2',
                machineName: 'Work-2',
                snapshot: {
                    providers: [
                        agyProvider({
                            poolId: 'agy-work2',
                            accountLabel: 'Corp #2',
                            egressLabel: 'UK-2',
                            sevenDayRemaining: 9.7,
                            sevenDayResetsAt: earlyReset,
                        }),
                    ],
                },
            },
        ];

        const summary = buildMemberWeeklyQuotaSummary({
            entries,
            allowedEngines: ['agy', 'claude'],
            now: NOW,
        });

        expect(summary).toEqual({
            overallStatus: 'steady',
            updatedAt: NOW - 30_000,
            engines: [
                { engine: 'gemini', remainingPct: 27, status: 'steady', nextResetAt: earlyReset },
                { engine: 'claude', remainingPct: 100, status: 'plenty', nextResetAt: NOW + 86_400_000 },
            ],
        });

        const serialized = JSON.stringify(summary);
        for (const forbidden of ['agy-main', 'agy-work2', 'Main #1', 'Corp #2', 'UK-1', 'UK-2', 'MacMini', 'Work-2', 'pool', 'plan']) {
            expect(serialized).not.toContain(forbidden);
        }
    });

    it('drops ancient stale pools and stale samples whose reset boundary has already passed', () => {
        const entries: MachineQuotaSourceEntry[] = [
            {
                machineId: 'm-1',
                snapshot: {
                    providers: [
                        agyProvider({ poolId: 'agy-1', sevenDayRemaining: 14, sevenDayResetsAt: NOW + 7200_000 }),
                        // Stale reading whose reset time passed 1 hour ago must be dropped
                        nativeProvider('claude', 5, {
                            poolId: 'claude-expired',
                            stale: true,
                            capturedAt: NOW - 2 * 3600_000,
                        }, NOW - 3600_000),
                        nativeProvider('codex', 0, {
                            poolId: 'codex-dead',
                            plan: 'free',
                            stale: true,
                            capturedAt: NOW - 15 * 86_400_000,
                        }),
                    ],
                },
            },
        ];

        const summary = buildMemberWeeklyQuotaSummary({
            entries,
            allowedEngines: ['agy', 'claude', 'codex'],
            now: NOW,
        });
        expect(summary).toEqual({
            overallStatus: 'tight',
            updatedAt: NOW - 60_000,
            engines: [
                { engine: 'gemini', remainingPct: 14, status: 'tight', nextResetAt: NOW + 7200_000 },
            ],
        });
    });

    it('excludes explicit free/unsubscribed plans without dropping Antigravity plan: null or diluting paid pools', () => {
        expect(isUnsubscribedFreePlan('free')).toBe(true);
        expect(isUnsubscribedFreePlan('FREE_TIER')).toBe(true);
        expect(isUnsubscribedFreePlan('free-plan')).toBe(true);
        expect(isUnsubscribedFreePlan('chatgpt_free')).toBe(true);
        expect(isUnsubscribedFreePlan('none')).toBe(true);
        expect(isUnsubscribedFreePlan('unsubscribed')).toBe(true);
        expect(isUnsubscribedFreePlan('no_subscription')).toBe(true);
        expect(isUnsubscribedFreePlan(null)).toBe(false);
        expect(isUnsubscribedFreePlan(undefined)).toBe(false);
        expect(isUnsubscribedFreePlan('')).toBe(false);
        expect(isUnsubscribedFreePlan('pro')).toBe(false);
        expect(isUnsubscribedFreePlan('max')).toBe(false);
        expect(isUnsubscribedFreePlan('plus')).toBe(false);
        expect(isUnsubscribedFreePlan('team')).toBe(false);

        const entries: MachineQuotaSourceEntry[] = [
            {
                machineId: 'm-1',
                snapshot: {
                    providers: [
                        // Antigravity legitimately reports plan: null on paid ready accounts
                        agyProvider({ poolId: 'agy-1', plan: null, sevenDayRemaining: 96.35 }),
                        // Paid Claude max pool
                        nativeProvider('claude', 84, { poolId: 'claude-paid', plan: 'max' }),
                        // Unsubscribed free Claude pool on another slot must NOT dilute paid Claude
                        nativeProvider('claude', 0, { poolId: 'claude-free', plan: 'free_tier' }),
                        // Fresh unsubscribed free Codex must be completely hidden
                        nativeProvider('codex', 100, { poolId: 'codex-free', plan: 'free' }),
                    ],
                },
            },
            {
                machineId: 'm-2',
                snapshot: {
                    providers: [
                        agyProvider({ poolId: 'agy-2', plan: null, sevenDayRemaining: 68.11 }),
                    ],
                },
            },
        ];

        const summary = buildMemberWeeklyQuotaSummary({
            entries,
            allowedEngines: ['agy', 'claude', 'codex'],
            now: NOW,
        });
        expect(summary).toEqual({
            overallStatus: 'plenty',
            updatedAt: NOW - 30_000,
            engines: [
                { engine: 'gemini', remainingPct: 82, status: 'plenty', nextResetAt: NOW + 3600_000 },
                { engine: 'claude', remainingPct: 84, status: 'plenty', nextResetAt: NOW + 86_400_000 },
            ],
        });

        // When a paid Codex pool IS subscribed, all three display in Gemini -> Claude -> Codex order
        const withPaidCodex = buildMemberWeeklyQuotaSummary({
            entries: [
                ...entries,
                {
                    machineId: 'm-3',
                    snapshot: {
                        providers: [
                            nativeProvider('codex', 52, { poolId: 'codex-pro', plan: 'pro' }),
                        ],
                    },
                },
            ],
            allowedEngines: ['agy', 'claude', 'codex'],
            now: NOW,
        });
        expect(withPaidCodex?.engines.map((e) => [e.engine, e.remainingPct])).toEqual([
            ['gemini', 82],
            ['claude', 84],
            ['codex', 52],
        ]);

        // If every authorized pool is free, returns null cleanly
        const onlyFree = buildMemberWeeklyQuotaSummary({
            entries: [{
                machineId: 'm-free',
                snapshot: {
                    providers: [
                        nativeProvider('codex', 100, { poolId: 'codex-free', plan: 'free' }),
                        nativeProvider('claude', 50, { poolId: 'claude-free', plan: 'free' }),
                    ],
                },
            }],
            allowedEngines: ['claude', 'codex'],
            now: NOW,
        });
        expect(onlyFree).toBeNull();
    });

    it('retains a weekend-idle stale reading up to 72h when resetsAt is still ahead, but drops unknown-reset >24h or >72h samples', () => {
        const futureReset = NOW + 48 * 3600_000;
        const entries: MachineQuotaSourceEntry[] = [
            {
                machineId: 'm-1',
                snapshot: {
                    providers: [
                        // 36h stale paid Claude whose weekly reset is still 48h in the future -> kept
                        nativeProvider('claude', 83, {
                            poolId: 'claude-weekend',
                            plan: 'max',
                            stale: true,
                            capturedAt: NOW - 36 * 3600_000,
                        }, futureReset),
                        // 30h stale with unknown reset (null) -> dropped (>24h without reset)
                        nativeProvider('codex', 40, {
                            poolId: 'codex-unknown-reset',
                            plan: 'pro',
                            stale: true,
                            capturedAt: NOW - 30 * 3600_000,
                        }, null),
                        // 80h stale even with future reset -> dropped (>72h)
                        agyProvider({
                            poolId: 'agy-ancient',
                            plan: null,
                            stale: true,
                            capturedAt: NOW - 80 * 3600_000,
                            sevenDayRemaining: 20,
                            sevenDayResetsAt: futureReset,
                        }),
                    ],
                },
            },
        ];

        const summary = buildMemberWeeklyQuotaSummary({
            entries,
            allowedEngines: ['agy', 'claude', 'codex'],
            now: NOW,
        });
        expect(summary).toEqual({
            overallStatus: 'plenty',
            updatedAt: NOW - 36 * 3600_000,
            engines: [
                { engine: 'claude', remainingPct: 83, status: 'plenty', nextResetAt: futureReset },
            ],
        });
    });

    it('returns null when no authorized engine has a usable weekly reading', () => {
        const entries: MachineQuotaSourceEntry[] = [
            {
                machineId: 'm-1',
                snapshot: {
                    providers: [
                        agyProvider({ poolId: 'agy-1', status: 'unavailable', sevenDayRemaining: 50 }),
                    ],
                },
            },
        ];
        expect(buildMemberWeeklyQuotaSummary({ entries, allowedEngines: ['agy'], now: NOW })).toBeNull();
        expect(buildMemberWeeklyQuotaSummary({ entries, allowedEngines: [], now: NOW })).toBeNull();
    });
});

describe('resolveMemberWeeklyQuotaForAccount authorization & fail-closed scoping', () => {
    it('enforces authoritative resolveAllowedMachineEngines on mixed direct grants (execute + execute:claude -> claude only) and isolates granted host', async () => {
        mocks.getLiveTeamQuotaMachinesCached.mockResolvedValueOnce({
            machines: [
                {
                    id: 'm-granted',
                    name: 'Granted',
                    snapshot: {
                        providers: [
                            agyProvider({ poolId: 'agy-1', sevenDayRemaining: 10 }),
                            nativeProvider('claude', 76, { poolId: 'claude-1' }),
                            nativeProvider('codex', 55, { poolId: 'codex-1' }),
                        ],
                    },
                },
                {
                    id: 'm-ungranted',
                    name: 'AdminPersonal',
                    snapshot: {
                        providers: [
                            nativeProvider('claude', 12, { poolId: 'claude-private' }),
                        ],
                    },
                },
            ],
            timedOut: false,
        });
        mocks.policyFindMany.mockResolvedValueOnce([
            {
                resourceId: 'm-granted',
                grants: [{ accountId: 'member-1', actions: ['read', 'execute', 'execute:claude'] }],
            },
        ]);

        const res = await resolveMemberWeeklyQuotaForAccount('member-1', { now: NOW });
        expect(res.timedOut).toBe(false);
        expect(res.summary).toEqual({
            overallStatus: 'plenty',
            updatedAt: NOW - 30_000,
            engines: [
                { engine: 'claude', remainingPct: 76, status: 'plenty', nextResetAt: NOW + 86_400_000 },
            ],
        });
    });

    it('excludes pinned non-cluster admin hosts while keeping workerOnlyEngines that are authorized in clusterAccess.engines and hiding free plans', async () => {
        mocks.effectivePolicy = {
            clusterAccess: { enabled: true, engines: ['agy', 'claude', 'codex'], poolId: null, extraPoolIds: [], multiPoolMode: null },
            modelPolicy: { workerOnlyEngines: ['claude'] },
        };
        mocks.machineModes.set('m-cluster', 'cluster');
        mocks.machineModes.set('m-pinned', 'pinned');
        mocks.getLiveTeamQuotaMachinesCached.mockResolvedValueOnce({
            machines: [
                {
                    id: 'm-cluster',
                    name: 'ClusterNode',
                    snapshot: {
                        providers: [
                            agyProvider({ poolId: 'agy-cluster', plan: null, sevenDayRemaining: 62 }),
                            nativeProvider('claude', 83, { poolId: 'claude-cluster', plan: 'max' }),
                            nativeProvider('codex', 90, { poolId: 'codex-cluster', plan: 'free' }),
                        ],
                    },
                },
                {
                    id: 'm-pinned',
                    name: 'PersonalPinned',
                    snapshot: {
                        providers: [
                            agyProvider({ poolId: 'agy-personal', sevenDayRemaining: 4 }),
                        ],
                    },
                },
            ],
            timedOut: false,
        });

        const res = await resolveMemberWeeklyQuotaForAccount('member-1', { now: NOW });
        expect(res.summary?.engines).toEqual([
            { engine: 'gemini', remainingPct: 62, status: 'plenty', nextResetAt: NOW + 3600_000 },
            { engine: 'claude', remainingPct: 83, status: 'plenty', nextResetAt: NOW + 86_400_000 },
        ]);
    });

    it('fails closed on multi-pool department lookup failure or empty allowed department pool', async () => {
        mocks.effectivePolicy = {
            clusterAccess: { enabled: true, engines: ['agy'], poolId: null, extraPoolIds: [], multiPoolMode: null },
            modelPolicy: { workerOnlyEngines: [] },
        };
        mocks.pools = [
            { id: 'default', name: 'Default', isDefault: true, departmentIds: [], allowFallbackToDefault: false, updatedAt: null },
            { id: 'pool-ops', name: 'Ops', isDefault: false, departmentIds: ['d-ops'], allowFallbackToDefault: false, updatedAt: null },
        ];
        mocks.machineModes.set('m-default', 'cluster');
        mocks.machinePoolIds.set('m-default', 'default');
        const machines = [
            {
                id: 'm-default',
                name: 'DefaultNode',
                snapshot: { providers: [agyProvider({ poolId: 'agy-def', sevenDayRemaining: 80 })] },
            },
        ];

        // Case 1: member belongs to pool-ops which currently has no live node -> must return null, NEVER leak default pool
        mocks.allowedPoolIds = ['pool-ops'];
        mocks.getLiveTeamQuotaMachinesCached.mockResolvedValueOnce({ machines, timedOut: false });
        const emptyPoolRes = await resolveMemberWeeklyQuotaForAccount('member-ops', { now: NOW });
        expect(emptyPoolRes.summary).toBeNull();

        // Case 2: department lookup throws -> must fail closed (null), NEVER spill into default pool
        mocks.deptThrows = true;
        mocks.getLiveTeamQuotaMachinesCached.mockResolvedValueOnce({ machines, timedOut: false });
        const lookupErrRes = await resolveMemberWeeklyQuotaForAccount('member-ops', { now: NOW });
        expect(lookupErrRes.summary).toBeNull();
    });

    it('returns null when toggle is off or member approval is pending, and propagates timedOut on cold cache miss', async () => {
        mocks.memberWeeklyQuotaEnabled = false;
        expect((await resolveMemberWeeklyQuotaForAccount('member-1', { now: NOW })).summary).toBeNull();
        expect(mocks.getLiveTeamQuotaMachinesCached).not.toHaveBeenCalled();

        mocks.memberWeeklyQuotaEnabled = true;
        mocks.approvalPending = true;
        expect((await resolveMemberWeeklyQuotaForAccount('member-1', { now: NOW })).summary).toBeNull();
        expect(mocks.getLiveTeamQuotaMachinesCached).not.toHaveBeenCalled();

        mocks.approvalPending = false;
        mocks.getLiveTeamQuotaMachinesCached.mockResolvedValueOnce({ machines: [], timedOut: true });
        expect(await resolveMemberWeeklyQuotaForAccount('member-1', { now: NOW })).toEqual({
            summary: null,
            timedOut: true,
        });
    });
});
