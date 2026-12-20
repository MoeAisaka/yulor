import { describe, expect, it } from 'vitest';
import {
    AccountQuotaSnapshotSchema,
    AccountQuotaMachineConcurrencyListSchema,
    CliAccountSlotSchema,
    fableWeeklyShare,
    mergeMachineQuotaSnapshots,
    quotaDailyPace,
    type AccountQuotaProvider,
    type AccountQuotaWindow,
} from './accountQuota';

const start = 1_790_000_000_000;
const week: AccountQuotaWindow = { id: 'seven_day', remaining: 72, resetsAt: start + 7 * 86400_000, durationMins: 10080, pending: false };
describe('dashboard dynamic 24h pace with 12h rolling buffer', () => {
    it('gives 12h burst headroom upfront, glides continuously per hour, and tapers smoothly over the final 24h', () => {
        // Fresh reset (168h left): 12h buffer => (168 - 12) / 168 * 100 = 92.857%
        expect(quotaDailyPace(week, start)?.floor).toBeCloseTo((156 / 168) * 100);
        // 2h into Day 1 (166h left): floor is 91.67%, so 92% remaining is not flagged as overspent
        expect(quotaDailyPace(week, start + 2 * 3_600_000)?.floor).toBeCloseTo((154 / 168) * 100);
        // 12h into Day 1 (156h left): matches full first-day share (85.71%)
        expect(quotaDailyPace(week, start + 12 * 3_600_000)?.floor).toBeCloseTo(600 / 7);
        // 24h into week (144h left): glides smoothly instead of jumping a full day
        const d2 = quotaDailyPace(week, start + 86_400_000)!;
        expect(d2.day).toBe(2);
        expect(d2.days).toBe(7);
        expect(d2.floor).toBeCloseTo((132 / 168) * 100);
        // Continuous across the 24h-remaining boundary (no cliff to 0%)
        const beforeLast24h = quotaDailyPace(week, week.resetsAt! - 86_400_000 - 1000)!.floor;
        const afterLast24h = quotaDailyPace(week, week.resetsAt! - 86_400_000 + 1000)!.floor;
        expect(Math.abs(beforeLast24h - afterLast24h)).toBeLessThan(0.01);
        expect(afterLast24h).toBeCloseTo((12 / 168) * 100, 1);
        // 23h08m remaining: stays visibly non-zero (~6.88%) and tapers down to 0 at reset
        const left23h08m = (23 * 60 + 8) * 60_000;
        expect(quotaDailyPace(week, week.resetsAt! - left23h08m)?.floor).toBeCloseTo(((23 * 60 + 8) * 0.5 / 10080) * 100);
        expect(quotaDailyPace(week, week.resetsAt! - 12 * 3_600_000)?.floor).toBeCloseTo((6 / 168) * 100);
    });
    it('does not invent markers for unopened, expired, future or short windows', () => {
        expect(quotaDailyPace({ ...week, pending: true }, start)).toBeNull();
        expect(quotaDailyPace(week, week.resetsAt!)).toBeNull();
        expect(quotaDailyPace(week, start - 1)).toBeNull();
        expect(quotaDailyPace({ ...week, durationMins: 300 }, week.resetsAt! - 1000)).toBeNull();
    });
});
describe('Fable share of the same weekly quota', () => {
    it('shows covered reservation, spending and shortfall in weekly points', () => {
        expect(fableWeeklyShare(20, 60)).toEqual({ need: 30, spent: 20, covered: 20, overflow: 10, reachPoolPercent: 40 });
        expect(fableWeeklyShare(80, 60)?.overflow).toBe(0);
        expect(fableWeeklyShare(21, 0)?.need).toBe(0);
    });
    it('does not turn absent or invalid measurements into zero', () => {
        expect(fableWeeklyShare(20, null)).toBeNull();
        expect(fableWeeklyShare(NaN, 50)).toBeNull();
        expect(AccountQuotaSnapshotSchema.safeParse({ providers: [{ engine: 'codex', windows: [{ remaining: 101 }] }] }).success).toBe(false);
    });
});

describe('multi-machine quota pool merging', () => {
    const makeAgy = (overrides: Partial<AccountQuotaProvider>): AccountQuotaProvider => ({
        engine: 'agy',
        status: 'ready',
        plan: null,
        capturedAt: start,
        refreshFailed: false,
        stale: false,
        windows: [],
        resetCredits: null,
        groups: [{ id: 'gemini', windows: [{ ...week, remaining: 80 }] }],
        ...overrides,
    });

    it('merges devices sharing the same poolId using the freshest ready sample and keeps distinct pools separate', () => {
        const merged = mergeMachineQuotaSnapshots([
            {
                machineId: 'm-mini',
                machineName: 'MacMini',
                snapshot: {
                    providers: [makeAgy({ poolId: 'gemini-main', accountLabel: 'Gemini #1', egressLabel: 'UK', capturedAt: start - 60_000 })],
                },
            },
            {
                machineId: 'm-book',
                machineName: 'MacBook',
                snapshot: {
                    providers: [makeAgy({
                        poolId: 'gemini-main',
                        capturedAt: start,
                        groups: [{ id: 'gemini', windows: [{ ...week, remaining: 92 }] }],
                    })],
                },
            },
            {
                machineId: 'm-work',
                machineName: 'workstation-win',
                snapshot: {
                    providers: [makeAgy({
                        poolId: 'gemini-work',
                        accountLabel: 'Gemini #2',
                        egressLabel: 'JP',
                        groups: [{ id: 'gemini', windows: [{ ...week, remaining: 99 }] }],
                    })],
                },
            },
        ]);

        expect(merged.providers).toHaveLength(2);
        expect(merged.providers[0]).toMatchObject({
            engine: 'agy',
            poolId: 'gemini-main',
            accountLabel: 'Gemini #1',
            egressLabel: 'UK',
            machineId: 'm-book',
            machineIds: ['m-mini', 'm-book'],
            machineNames: ['MacMini', 'MacBook'],
        });
        expect(merged.providers[0].groups?.[0].windows[0].remaining).toBe(92);
        expect(merged.providers[1]).toMatchObject({
            engine: 'agy',
            poolId: 'gemini-work',
            accountLabel: 'Gemini #2',
            egressLabel: 'JP',
            machineIds: ['m-work'],
            machineNames: ['workstation-win'],
        });
    });

    it('never conflates unlabelled machines that omit poolId', () => {
        const merged = mergeMachineQuotaSnapshots([
            { machineId: 'm-1', machineName: 'HostA', snapshot: { providers: [makeAgy({ capturedAt: start })] } },
            { machineId: 'm-2', machineName: 'HostB', snapshot: { providers: [makeAgy({ capturedAt: start })] } },
        ]);
        expect(merged.providers).toHaveLength(2);
        expect(merged.providers.map((p) => p.machineId)).toEqual(['m-1', 'm-2']);
    });

    it('never lets an empty-window credits-only Codex snapshot overwrite valid windows from another machine on the same pool', () => {
        const merged = mergeMachineQuotaSnapshots([
            {
                machineId: 'm-mini',
                machineName: 'MacMini',
                snapshot: {
                    providers: [{
                        engine: 'codex',
                        poolId: 'codex-main',
                        accountLabel: 'Main #1',
                        egressLabel: 'UK-1',
                        plan: 'pro',
                        capturedAt: start - 60_000,
                        refreshFailed: false,
                        stale: true,
                        windows: [
                            { id: 'five_hour', remaining: 91, resetsAt: start + 180 * 60_000, durationMins: 300, pending: false },
                            { id: 'seven_day', remaining: 76, resetsAt: start + 5 * 86_400_000, durationMins: 10080, pending: false },
                        ],
                        supplemental: { remaining: 88, capturedAt: start - 60_000, resetsAt: start + 5 * 86_400_000, pending: false, stale: false },
                        resetCredits: { count: 1, expiresAt: start + 86_400_000 },
                    }],
                },
            },
            {
                machineId: 'm-book',
                machineName: 'MacBook',
                snapshot: {
                    providers: [{
                        engine: 'codex',
                        poolId: 'codex-main',
                        plan: null,
                        capturedAt: start,
                        refreshFailed: false,
                        stale: false,
                        windows: [],
                        usageCredits: { balance: 553.39, unlimited: false, capturedAt: start, stale: false },
                        supplemental: null,
                        resetCredits: null,
                    }],
                },
            },
        ]);

        expect(merged.providers).toHaveLength(1);
        const codex = merged.providers[0];
        expect(codex.windows.map(w => [w.id, w.remaining])).toEqual([['five_hour', 91], ['seven_day', 76]]);
        expect(codex.usageCredits).toEqual({ balance: 553.39, unlimited: false, capturedAt: start, stale: false });
        expect(codex.supplemental?.remaining).toBe(88);
        expect(codex.resetCredits?.count).toBe(1);
        expect(codex.machineIds).toEqual(['m-mini', 'm-book']);
    });

    it('accepts egress_unreachable status on AccountQuotaSnapshotSchema and favors healthy sibling pool sample over egress_unreachable', () => {
        const parsed = AccountQuotaSnapshotSchema.parse({
            providers: [makeAgy({ status: 'egress_unreachable', capturedAt: null, checkedAt: start, stale: true, refreshFailed: true, groups: [] })],
        });
        expect(parsed.providers[0].status).toBe('egress_unreachable');

        const merged = mergeMachineQuotaSnapshots([
            { machineId: 'm-down', snapshot: { providers: [makeAgy({ poolId: 'agy-main', status: 'egress_unreachable', capturedAt: null, checkedAt: start + 5000, stale: true, refreshFailed: true, groups: [] })] } },
            { machineId: 'm-ok', snapshot: { providers: [makeAgy({ poolId: 'agy-main', status: 'ready', capturedAt: start })] } },
        ]);
        expect(merged.providers[0].status).toBe('ready');
        expect(merged.providers[0].groups?.[0].windows[0].remaining).toBe(80);
    });
});

describe('pool concurrency from per-machine counts', () => {
    const base = (overrides: Partial<AccountQuotaProvider>): AccountQuotaProvider => ({
        engine: 'claude', plan: null, capturedAt: start, refreshFailed: false, stale: false,
        windows: [], resetCredits: null, ...overrides,
    });
    const count = (engine: AccountQuotaProvider['engine'], busy: number, live: number, poolId?: string) =>
        ({ engine, busy, live, ...(poolId ? { poolId } : {}) });

    it('sums a machine that has no provider for the engine into the pool its slot names', () => {
        // Claude is read on m-1 only; m-2 reads Codex but runs Claude sessions on the same subscription.
        const merged = mergeMachineQuotaSnapshots([
            { machineId: 'm-1', snapshot: { providers: [base({ poolId: 'max', concurrencyLimit: 6 })] } },
            { machineId: 'm-2', snapshot: { providers: [base({ engine: 'codex', poolId: 'pro' })] } },
        ], [
            { machineId: 'm-1', counts: [count('claude', 1, 2, 'max'), count('codex', 0, 0), count('agy', 0, 0)] },
            { machineId: 'm-2', counts: [count('claude', 2, 3, 'max'), count('codex', 1, 1, 'pro'), count('agy', 0, 0)] },
        ]);
        const claude = merged.providers.find((p) => p.engine === 'claude')!;
        expect(claude.concurrency).toEqual({ busy: 3, live: 5 });
        expect(claude.concurrencyLimit).toBe(6);
        expect(claude.machineIds).toEqual(['m-1']);
        expect(merged.providers.find((p) => p.engine === 'codex')!.concurrency).toEqual({ busy: 1, live: 1 });
    });

    it('counts a machine with no quota reading at all, which adds no card', () => {
        const merged = mergeMachineQuotaSnapshots(
            [{ machineId: 'm-1', snapshot: { providers: [base({ poolId: 'max' })] } }],
            [{ machineId: 'm-1', counts: [count('claude', 0, 1, 'max')] }, { machineId: 'm-offline-reading', counts: [count('claude', 2, 2, 'max')] }],
        );
        expect(merged.providers).toHaveLength(1);
        expect(merged.providers[0]).toMatchObject({ concurrency: { busy: 2, live: 3 }, machineIds: ['m-1'], stale: false, refreshFailed: false });
    });

    it('joins a count without a slot pool id to that engine on that machine, and drops counts that match no card', () => {
        const merged = mergeMachineQuotaSnapshots([
            { machineId: 'm-1', snapshot: { providers: [base({ engine: 'agy' })] } },
        ], [
            { machineId: 'm-1', counts: [count('agy', 1, 2), count('claude', 4, 4), count('codex', 1, 1, 'nowhere')] },
            { machineId: 'm-2', counts: [count('agy', 3, 3)] },
        ]);
        expect(merged.providers).toHaveLength(1);
        expect(merged.providers[0].concurrency).toEqual({ busy: 1, live: 2 });
    });

    it('counts each machine once per pool', () => {
        const merged = mergeMachineQuotaSnapshots(
            [{ machineId: 'm-1', snapshot: { providers: [base({ poolId: 'max' })] } }],
            [
                { machineId: 'm-1', counts: [count('claude', 2, 2, 'max'), count('claude', 5, 5, 'max')] },
                { machineId: 'm-1', counts: [count('claude', 2, 2, 'max')] },
            ],
        );
        expect(merged.providers[0].concurrency).toEqual({ busy: 2, live: 2 });
    });

    it('in a mixed fleet shows the sum of the machines that report, and nothing where none do', () => {
        const merged = mergeMachineQuotaSnapshots([
            { machineId: 'm-new', snapshot: { providers: [base({ poolId: 'max' })] } },
            { machineId: 'm-old', snapshot: { providers: [base({ poolId: 'max' }), base({ engine: 'codex' })] } },
        ], [{ machineId: 'm-new', counts: [count('claude', 1, 1, 'max'), count('codex', 0, 0)] }]);
        expect(merged.providers.find((p) => p.engine === 'claude')!.concurrency).toEqual({ busy: 1, live: 1 });
        expect(merged.providers.find((p) => p.engine === 'codex')).not.toHaveProperty('concurrency');
        // Without any counts the merge is what it was.
        const old = mergeMachineQuotaSnapshots([{ machineId: 'm-old', snapshot: { providers: [base({ poolId: 'max', concurrency: { busy: 9, live: 9 } })] } }]);
        expect(old.providers[0]).not.toHaveProperty('concurrency');
    });

    it('takes the smallest positive limit when machines disagree', () => {
        const merged = mergeMachineQuotaSnapshots([
            { machineId: 'm-1', snapshot: { providers: [base({ poolId: 'max', concurrencyLimit: 6 })] } },
            { machineId: 'm-2', snapshot: { providers: [base({ poolId: 'max', concurrencyLimit: 4 })] } },
            { machineId: 'm-3', snapshot: { providers: [base({ poolId: 'max' })] } },
        ]);
        expect(merged.providers[0].concurrencyLimit).toBe(4);
    });

    it('parses old snapshots unchanged and validates counts', () => {
        const old = { providers: [base({})] };
        expect(AccountQuotaSnapshotSchema.parse(old)).toEqual(old);
        expect(AccountQuotaSnapshotSchema.safeParse({ providers: [base({ concurrencyLimit: 0 })] }).success).toBe(false);
        expect(AccountQuotaSnapshotSchema.safeParse({ providers: [base({ concurrencyLimit: 100 })] }).success).toBe(false);
        expect(CliAccountSlotSchema.safeParse({ concurrencyLimit: 5 }).success).toBe(true);
        expect(CliAccountSlotSchema.safeParse({ concurrencyLimit: 100 }).success).toBe(false);
        expect(AccountQuotaMachineConcurrencyListSchema.safeParse([count('claude', 1, 2, 'max'), count('codex', 0, 0)]).success).toBe(true);
        for (const bad of [
            [{ engine: 'gemini', busy: 0, live: 0 }],
            [{ engine: 'claude', busy: -1, live: 0 }],
            [{ engine: 'claude', busy: 1.5, live: 2 }],
            [{ engine: 'claude', poolId: 'bad pool', busy: 0, live: 0 }],
            [count('claude', 0, 0), count('codex', 0, 0), count('agy', 0, 0), count('claude', 0, 0)],
        ]) expect(AccountQuotaMachineConcurrencyListSchema.safeParse(bad).success).toBe(false);
    });

    it('merges cross-center externalHosts once per hostKey while skipping hosts directly connected to this center', () => {
        const hostA = 'aaaaaaaaaaaaaaaa';
        const hostB = 'bbbbbbbbbbbbbbbb';
        const hostC = 'cccccccccccccccc';
        const merged = mergeMachineQuotaSnapshots(
            [
                { machineId: 'm-a', snapshot: { providers: [base({ engine: 'agy', poolId: 'agy-main' })] } },
                { machineId: 'm-b', snapshot: { providers: [base({ engine: 'agy', poolId: 'agy-secondary' })] } },
            ],
            [
                {
                    machineId: 'm-a',
                    hostKey: hostA,
                    counts: [count('agy', 0, 4, 'agy-main')],
                    externalHosts: [
                        // hostC only on sibling center -> should be added once
                        { hostKey: hostC, counts: [count('agy', 1, 3, 'agy-main'), count('agy', 5, 5)] },
                        // hostB is directly connected here -> must be skipped
                        { hostKey: hostB, counts: [count('agy', 2, 2, 'agy-secondary')] },
                    ],
                },
                {
                    machineId: 'm-b',
                    hostKey: hostB,
                    counts: [count('agy', 0, 1, 'agy-secondary')],
                    externalHosts: [
                        // Duplicate report of hostC from a second bridge host -> must NOT double-count
                        { hostKey: hostC, counts: [count('agy', 1, 3, 'agy-main')] },
                    ],
                },
            ],
        );
        const agyMain = merged.providers.find(p => p.poolId === 'agy-main');
        const agySecondary = merged.providers.find(p => p.poolId === 'agy-secondary');
        expect(agyMain?.concurrency).toEqual({ busy: 1, live: 7 });
        expect(agySecondary?.concurrency).toEqual({ busy: 0, live: 1 });
    });
});
