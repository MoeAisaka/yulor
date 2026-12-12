import {
    AccountQuotaMachineConcurrencyListSchema,
    AccountQuotaSnapshotSchema,
    type AccountQuotaMachineConcurrency,
    type AccountQuotaSnapshot,
    type MachineConcurrencySource,
} from 'lmc-wire';

/** Counts older than this (a machine that stopped answering) no longer add to a pool. */
export const MACHINE_COUNTS_TTL_MS = 120_000;

/**
 * Each machine's sessions per engine, as its last `account-quota` reply gave them. Kept apart
 * from the quota snapshot: a machine whose reading failed still counts toward its pools, while
 * the reading (and with it the cards' available, failed and stale states) stays exactly what
 * the reply said.
 */
export function createMachineCountsStore(now: () => number = Date.now) {
    const byMachine = new Map<string, { at: number; counts: AccountQuotaMachineConcurrency[] }>();
    return {
        /** Takes one reply: records its counts (or forgets them for an agent that sends none),
         * then returns the reading or throws when there is none, as before. */
        accept(machineId: string, reply: { snapshot?: unknown; machineConcurrency?: unknown } | null | undefined): AccountQuotaSnapshot {
            const counts = AccountQuotaMachineConcurrencyListSchema.safeParse(reply?.machineConcurrency);
            if (counts.success) byMachine.set(machineId, { at: now(), counts: counts.data });
            else byMachine.delete(machineId);
            return AccountQuotaSnapshotSchema.parse(reply?.snapshot);
        },
        /** Fresh counts of the given machines, for mergeMachineQuotaSnapshots. */
        sources(machineIds: readonly string[]): MachineConcurrencySource[] {
            const at = now();
            return machineIds.flatMap(machineId => {
                const entry = byMachine.get(machineId);
                return entry && at - entry.at <= MACHINE_COUNTS_TTL_MS ? [{ machineId, counts: entry.counts }] : [];
            });
        },
    };
}
