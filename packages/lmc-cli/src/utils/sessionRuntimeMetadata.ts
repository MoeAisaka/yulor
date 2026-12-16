import type { Metadata } from '@/api/types';

// Reconnect starts with synthetic launch metadata, not an authoritative server snapshot.
// Force a version mismatch before any write so ApiSessionClient fetches and merges the
// current server fields; even revision zero must not accept the synthetic snapshot.
export const UNKNOWN_RECONNECT_REVISION = -1;

export const SESSION_STATE_REVISION = 'session-state-20260906-v3';

/** Reapply process-owned fields on every metadata conflict retry, preserving user fields. */
export function refreshSessionRuntimeMetadata(metadata: Metadata, launch: Metadata): Metadata {
    // The engine that is running is the engine the session is on. This used to
    // go without saying, because a session never changed engines and the stored
    // flavor could only agree. A switch reconnects the other engine's runner to
    // the same session, so whoever booted says which one it is — and the thread
    // id belonging to the engine left behind is now a pointer to a conversation
    // this session is no longer having.
    const switched = launch.flavor !== undefined && launch.flavor !== metadata.flavor;
    const migrated = Boolean(
        (launch.machineId && metadata.machineId && launch.machineId !== metadata.machineId)
        || process.env.HAPPY_MIGRATION_TARGET === '1',
    );
    const nativeResumed = migrated && !switched && process.env.HAPPY_MIGRATION_NATIVE_RESUMED === '1';
    const resetNativeThread = switched || (migrated && !nativeResumed);

    const isManagedMigratedPath = (p?: string): boolean =>
        typeof p === 'string' && /[\\/]migrated-workspaces[\\/]/i.test(p);

    const nextMachineOrigins = (() => {
        if (!migrated) return undefined;
        const existing = metadata.machineOrigins ? { ...metadata.machineOrigins } : {};
        if (metadata.machineId && metadata.path) {
            const prevForSource = existing[metadata.machineId];
            // Never overwrite a real origin directory with a synthetic migrated-workspaces path.
            if (!prevForSource || !isManagedMigratedPath(metadata.path)) {
                existing[metadata.machineId] = {
                    path: metadata.path,
                    ...(metadata.host ? { host: metadata.host } : {}),
                    at: Date.now(),
                };
            }
        }
        if (launch.machineId && launch.path && !isManagedMigratedPath(launch.path)) {
            existing[launch.machineId] = {
                path: launch.path,
                ...(launch.host ? { host: launch.host } : {}),
                at: Date.now(),
            };
        }
        // Keep at most 8 most recent machines to keep session metadata compact.
        const entries = Object.entries(existing).sort((a, b) => (b[1]?.at ?? 0) - (a[1]?.at ?? 0)).slice(0, 8);
        return entries.length > 0 ? Object.fromEntries(entries) : undefined;
    })();

    return {
        ...metadata,
        hostPid: launch.hostPid,
        startedBy: launch.startedBy,
        startedFromDaemon: launch.startedFromDaemon,
        version: launch.version,
        modelCatalogs: launch.modelCatalogs,
        ...(launch.appliedMcpRevision ? { appliedMcpRevision: launch.appliedMcpRevision } : {}),
        sessionStateRevision: SESSION_STATE_REVISION,
        ...(launch.flavor !== undefined ? { flavor: launch.flavor } : {}),
        ...(migrated ? {
            ...(launch.machineId ? { machineId: launch.machineId } : {}),
            ...(launch.host ? { host: launch.host } : {}),
            ...(launch.path ? { path: launch.path } : {}),
            ...(launch.homeDir ? { homeDir: launch.homeDir } : {}),
            ...(launch.os ? { os: launch.os } : {}),
            ...(launch.happyHomeDir ? { happyHomeDir: launch.happyHomeDir } : {}),
            ...(launch.lmcHomeDir ? { lmcHomeDir: launch.lmcHomeDir } : {}),
            migrationEpoch: (metadata.migrationEpoch ?? 0) + 1,
            migratedFrom: {
                ...(metadata.machineId ? { machineId: metadata.machineId } : {}),
                ...(metadata.host ? { host: metadata.host } : {}),
                ...(metadata.path ? { path: metadata.path } : {}),
                at: Date.now(),
            },
            ...(nextMachineOrigins ? { machineOrigins: nextMachineOrigins } : {}),
        } : {}),
        // Clear old local thread IDs whenever switching engines OR migrating without native resume.
        // Conversely, on same-engine reconnects where server metadata lost its native thread ID,
        // backfill the resumed thread ID carried in launch metadata so idle-detach remains resumable.
        ...(resetNativeThread ? {
            claudeSessionId: undefined,
            codexThreadId: undefined,
            agyConversationId: undefined,
        } : {
            ...(!metadata.claudeSessionId && launch.claudeSessionId ? { claudeSessionId: launch.claudeSessionId } : {}),
            ...(!metadata.codexThreadId && launch.codexThreadId ? { codexThreadId: launch.codexThreadId } : {}),
            ...(!metadata.agyConversationId && launch.agyConversationId ? { agyConversationId: launch.agyConversationId } : {}),
        }),
        // Model and effort are each engine's own vocabulary, and the stored pair
        // names what the engine that just left was running. Carrying it over is
        // not merely stale text under a new icon: the app reads these fields back
        // as the next turn's meta.model, so the engine that just arrived would be
        // asked to run under a name it has never heard of. Whoever booted says
        // what is running; no value means the new engine's own default governs.
        ...(switched ? {
            modelMode: launch.modelMode,
            effortLevel: launch.effortLevel,
            fastMode: launch.fastMode,
        } : {}),
    };
}
