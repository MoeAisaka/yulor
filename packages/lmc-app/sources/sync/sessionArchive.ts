import type { Session } from './storageTypes';
import { isRigMetadata } from './rig';
import { isRefreshPending } from './sessionRefreshProgress';

/** Heartbeats and missing legacy metadata never imply an explicit archive. */
export function isSessionArchived(session: Pick<Session, 'metadata' | 'active'>): boolean {
    // A session actively restarting/refreshing must never flash into Archived
    // even if the outgoing runner transiently wrote lifecycleState='archived'.
    if (isRefreshPending(session.metadata?.sessionConfigState)) return false;
    return session.metadata?.lifecycleState === 'archived';
}

/** Keep the removed-device exception, without retiring sessions by elapsed time. */
export function listArchiveRule(machines: readonly { id: string }[]): (session: Pick<Session, 'metadata' | 'active'>) => boolean {
    const machineIds = new Set(machines.map(machine => machine.id));
    return session => {
        if (isSessionArchived(session)) return true;
        const machineId = session.metadata?.machineId;
        // An empty or unloaded machine list cannot establish device removal.
        // Active sessions, Rig sessions, refreshing sessions, and shared-device
        // sessions (whose host lives in `sharedMachines`, not own `machines`)
        // retain their active-list placement.
        if (
            session.active
            || !machineId
            || isRigMetadata(session.metadata)
            || session.metadata?.sharedDevice
            || isRefreshPending(session.metadata?.sessionConfigState)
            || machineIds.size === 0
        ) return false;
        return !machineIds.has(machineId);
    };
}
