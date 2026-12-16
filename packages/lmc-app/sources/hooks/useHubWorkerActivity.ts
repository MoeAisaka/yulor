import { storage } from '@/sync/storage';
import { useDeepEqual } from '@/sync/storeSelectors';
import { findWorkingHubWorkers } from '@/utils/lmc/hubWorkerActivity';
import { evaluateMachineConcurrency } from '@/utils/lmc/sessionConcurrency';

export type WorkingWorker = { sessionId: string; startedAt: number | null };
const NONE: WorkingWorker[] = [];

function workingWorkers(state: ReturnType<typeof storage.getState>, sessionId: string): WorkingWorker[] {
    const session = state.sessions[sessionId];
    const orchestration = session?.metadata?.orchestration;
    if (orchestration?.role !== 'hub' || orchestration.workers.length === 0) return NONE;
    // Only the hub's own workers matter, not every session on the account.
    const bound = new Map(orchestration.workers.flatMap(({ sessionId: id }) => state.sessions[id] ? [[id, state.sessions[id]] as const] : []));
    return findWorkingHubWorkers(session, bound).map((worker) => ({ sessionId: worker.sessionId, startedAt: worker.startedAt }));
}

/** The hub's workers that are busy now; changes only when who or since-when does. */
export function useWorkingHubWorkers(sessionId: string): WorkingWorker[] {
    return storage(useDeepEqual((state) => workingWorkers(state, sessionId)));
}

export function useHasWorkingHubWorkers(sessionId: string): boolean {
    return storage((state) => workingWorkers(state, sessionId).length > 0);
}

export type ResumeConcurrency = { atLimit: boolean; activeCount: number; limit: number };

/**
 * Whether the session's device is already at its session limit. Asked only
 * while a Resume button is on screen; `enabled: false` costs nothing.
 */
export function useResumeConcurrency(sessionId: string, enabled: boolean): ResumeConcurrency | null {
    return storage(useDeepEqual((state): ResumeConcurrency | null => {
        const metadata = enabled ? state.sessions[sessionId]?.metadata : null;
        const machineId = metadata?.machineId;
        if (!machineId) return null;
        const isSharedMachine = Boolean(metadata.sharedDevice);
        const { atLimit, activeCount, limit } = evaluateMachineConcurrency({
            machineId,
            sessions: Object.values(state.sessions),
            isSharedMachine,
            machineMetadata: isSharedMachine ? null : state.machines[machineId]?.metadata ?? null,
            sharedMachine: isSharedMachine ? state.sharedMachines.find((machine) => machine.id === machineId) ?? null : null,
        });
        return { atLimit, activeCount, limit };
    }));
}
