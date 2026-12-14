import { describe, expect, it } from 'vitest';
import { mergeMachineQuotaSnapshots, type AccountQuotaProvider } from 'lmc-wire';
import { createMachineCountsStore, MACHINE_COUNTS_TTL_MS } from './machineConcurrencyCounts';

const now = Date.UTC(2026, 11, 12, 10, 0);
const claude = (overrides: Partial<AccountQuotaProvider> = {}): AccountQuotaProvider => ({
    engine: 'claude', poolId: 'max', plan: 'max', capturedAt: now - 60_000, refreshFailed: false, stale: false,
    windows: [{ id: 'seven_day', remaining: 70, resetsAt: now + 86_400_000, durationMins: 10080, pending: false }], resetCredits: null, ...overrides,
});
const counts = (busy: number, live: number, poolId?: string) =>
    [{ engine: 'claude' as const, ...(poolId ? { poolId } : {}), busy, live }, { engine: 'codex' as const, busy: 0, live: 0 }, { engine: 'agy' as const, busy: 0, live: 0 }];

describe('per-machine counts beside the quota reading', () => {
    it('keeps a failed reading failed while its machine still counts toward the pool', () => {
        let t = now;
        const store = createMachineCountsStore(() => t);
        // m-1 reads Claude; m-2 has no Claude provider and its reading failed, but runs Claude sessions on the same pool.
        const reading = store.accept('m-1', { snapshot: { providers: [claude()] }, machineConcurrency: counts(1, 2, 'max') });
        expect(() => store.accept('m-2', { error: 'unavailable', machineConcurrency: counts(2, 3, 'max') } as any)).toThrow();
        const merged = mergeMachineQuotaSnapshots([{ machineId: 'm-1', snapshot: reading }], store.sources(['m-1', 'm-2']));
        expect(merged.providers).toHaveLength(1);
        expect(merged.providers[0].concurrency).toEqual({ busy: 3, live: 5 });
        // Availability is still the one reading's: same sample time, not stale, not failed, one machine.
        const { concurrency: _c, ...rest } = merged.providers[0];
        expect(rest).toEqual({ ...claude(), machineId: 'm-1', machineIds: ['m-1'] });
    });

    it('forgets the counts of an agent that sends none, ignores malformed ones and lets old ones expire', () => {
        let t = now;
        const store = createMachineCountsStore(() => t);
        store.accept('m-1', { snapshot: { providers: [] }, machineConcurrency: counts(1, 1) });
        expect(store.sources(['m-1'])).toHaveLength(1);
        store.accept('m-1', { snapshot: { providers: [] } });
        expect(store.sources(['m-1'])).toEqual([]);
        store.accept('m-1', { snapshot: { providers: [] }, machineConcurrency: [{ engine: 'claude', busy: -1, live: 0 }] });
        expect(store.sources(['m-1'])).toEqual([]);
        store.accept('m-2', { snapshot: { providers: [] }, machineConcurrency: counts(1, 1) });
        t += MACHINE_COUNTS_TTL_MS;
        expect(store.sources(['m-2'])).toHaveLength(1);
        t += 1;
        expect(store.sources(['m-2'])).toEqual([]);
        // Only the machines asked for.
        store.accept('m-3', { snapshot: { providers: [] }, machineConcurrency: counts(1, 1) });
        expect(store.sources(['m-4']).map(s => s.machineId)).toEqual([]);
    });

    it('shows the sum of the machines that report in a mixed fleet, and nothing where none do', () => {
        const store = createMachineCountsStore(() => now);
        const oldReading = store.accept('m-old', { snapshot: { providers: [claude(), claude({ engine: 'codex', poolId: undefined })] } });
        const newReading = store.accept('m-new', { snapshot: { providers: [claude()] }, machineConcurrency: counts(2, 2, 'max') });
        const merged = mergeMachineQuotaSnapshots([
            { machineId: 'm-old', snapshot: oldReading }, { machineId: 'm-new', snapshot: newReading },
        ], store.sources(['m-old', 'm-new']));
        expect(merged.providers.find(p => p.engine === 'claude')!.concurrency).toEqual({ busy: 2, live: 2 });
        expect(merged.providers.find(p => p.engine === 'codex')).not.toHaveProperty('concurrency');
    });

    it('preserves hostKey and externalHostConcurrency so sibling-center hosts merge without double-counting', () => {
        const store = createMachineCountsStore(() => now);
        const reading = store.accept('m-work1', {
            snapshot: { providers: [claude()] },
            hostKey: '1111111111111111',
            machineConcurrency: counts(1, 2, 'max'),
            externalHostConcurrency: [
                { hostKey: '2222222222222222', counts: [{ engine: 'claude', poolId: 'max', busy: 1, live: 3 }] },
                { hostKey: '1111111111111111', counts: [{ engine: 'claude', poolId: 'max', busy: 9, live: 9 }] },
            ],
        });
        const merged = mergeMachineQuotaSnapshots([{ machineId: 'm-work1', snapshot: reading }], store.sources(['m-work1']));
        expect(merged.providers[0].concurrency).toEqual({ busy: 2, live: 5 });
    });
});
