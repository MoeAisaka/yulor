import type { z } from 'zod';
import type { specialistRuntimeSchema } from './sharedRuntime';

/** Gate both first launch and continuation. Public leads and children share the
 * run-scoped project only. Native delegation needs explicit owner attestation. */
export function validSpecialistDelegation(
    runtime: z.infer<typeof specialistRuntimeSchema> | null, child: boolean, isolated: boolean,
): boolean {
    if (child !== Boolean(runtime?.specialistChildWorker)) return false;
    if (!runtime?.allowChildWorkers && !child) return !runtime?.parentSessionId;
    if (!runtime?.specialistService || !runtime.specialistId || !runtime.specialistRunId
        || runtime.accountUsername !== '__specialist__' + runtime.specialistId
        || runtime.managedDirectory !== undefined) return false;
    if (child) {
        if (!runtime.parentSessionId || runtime.parentSessionId === runtime.sessionId || runtime.allowChildWorkers
            || runtime.isHrSpecialist || runtime.specialistMemberRun || runtime.resume) return false;
        const binding = runtime.metadata.orchestration as { role?: string; hub?: { sessionId?: string; autonomy?: boolean; by?: string } } | undefined;
        const specialist = runtime.metadata.specialist as { specialistId?: string; runId?: string } | undefined;
        if (binding?.role !== 'worker' || binding.hub?.sessionId !== runtime.parentSessionId || binding.hub?.autonomy
            || binding.hub?.by !== 'auto' || specialist?.specialistId !== runtime.specialistId
            || specialist?.runId !== runtime.specialistRunId) return false;
    } else if (runtime.parentSessionId) return false;
    if (isolated) return runtime.project === runtime.specialistId && !runtime.specialistAdminExclusive && !runtime.specialistAdminToolchain;
    return runtime.specialistAdminExclusive === true && runtime.project === undefined && !runtime.clusterManaged && !runtime.transferProvenance;
}
