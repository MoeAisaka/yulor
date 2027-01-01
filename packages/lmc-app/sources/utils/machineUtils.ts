import type { Machine } from '@/sync/storageTypes';

export function isMachineOnline(machine: Machine): boolean {
    // Use the active flag directly, no timeout checks
    return machine.active;
}

export function machineCliStatus(metadata: NonNullable<Machine['metadata']>, engine: 'agy' | 'claude' | 'codex') {
    if (metadata.disabledCliProviders?.includes(engine)) return 'disabled';
    const installed = metadata.cliAvailability?.[engine];
    if (installed === undefined) return undefined;
    return installed ? 'installed' : 'missing';
}
