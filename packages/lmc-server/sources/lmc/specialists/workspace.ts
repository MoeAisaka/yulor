import { AccessError } from '../access/policy';
import { isSpecialistServiceUsername, specialistServiceUsername } from './serviceAccount';
import type { SpecialistRouteDeps } from './routes';

import { isOwnerExclusiveSpecialist, SPECIALIST_SLUG_RE, type SpecialistRun, type DigitalSpecialist } from './types';

type DispatchBoundary = Pick<SpecialistRun, 'dingtalkGroupReplyTarget' | 'groupPublicAtDispatch' | 'executionSnapshot'>;

function isGroupDispatch(run?: DispatchBoundary) {
    return !!(run?.dingtalkGroupReplyTarget || run?.groupPublicAtDispatch || run?.executionSnapshot?.groupPublicAtDispatch);
}

export function requiresSpecialistWorkspace(
    spec: Pick<DigitalSpecialist, 'ownerAccountId' | 'audience'>,
    machineAccountId: string, requesterId: string | null = null, run?: DispatchBoundary,
) {
    return isGroupDispatch(run) || !spec.ownerAccountId || machineAccountId !== spec.ownerAccountId || !isOwnerExclusiveSpecialist(spec)
        || (requesterId !== null && requesterId !== spec.ownerAccountId);
}

// Recompute on every launch and resume. Device ownership alone never authorizes host access.
export async function specialistWorkspacePolicy(
    deps: Pick<SpecialistRouteDeps, 'loadAccount' | 'listCreatorOptions'>,
    spec: Pick<DigitalSpecialist, 'ownerAccountId' | 'audience' | 'slug' | 'execution'>,
    machine: { accountId: string; id: string }, requesterId: string | null, run?: DispatchBoundary,
) {
    const { ownerAccountId: ownerId, execution: { agent: engine, directory } } = spec;
    const owner = await deps.loadAccount(ownerId);
    if (!owner?.enabled || isSpecialistServiceUsername(owner.username)) {
        throw new AccessError(403, 'specialist_owner_disabled', '数字员工负责人不可用');
    }
    const role = owner.storedRole ?? owner.role;
    if (!requiresSpecialistWorkspace(spec, machine.accountId, requesterId, run)) {
        // A personal device can also belong to a regular member. Only the
        // enabled, exclusive admin owner may reuse host-native Claude login.
        return { isolated: false, managedDirectory: undefined, adminExclusive: role === 'admin' };
    }
    // Leads and their children always use run storage when isolated, including
    // owner-only schedules on another admin's device. A child loses the live
    // delegation flag, so consult the parent snapshot as well.
    if (role === 'admin' && (run?.executionSnapshot?.inheritMember || run?.executionSnapshot?.allowChildWorkers || spec.execution.allowChildWorkers)) {
        return { isolated: true, adminExclusive: false, managedDirectory: undefined };
    }
    if (role === 'admin') {
        // Only keep a preconfigured, dedicated per-specialist directory. Never reuse a repo root.
        const managedDirectory = SPECIALIST_SLUG_RE.test(spec.slug)
            && /^\/(?:[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\/)*specialists\/[a-z0-9_-]+$/.test(directory)
            && directory.endsWith('/specialists/' + spec.slug) ? directory : undefined;
        return { isolated: true, adminExclusive: false, managedDirectory };
    }
    if (ownerId === machine.accountId && isOwnerExclusiveSpecialist(spec)) {
        return { isolated: true, adminExclusive: false, managedDirectory: undefined };
    }
    const options = await deps.listCreatorOptions?.({ id: ownerId, role });
    if (!options?.machines.some(m => m.id === machine.id && m.ownership === 'cluster'
        && m.lockDirectory && m.agents.some(a => a === engine))) {
        throw new AccessError(403, 'specialist_machine_forbidden', '数字员工执行授权已失效');
    }
    return { isolated: true, adminExclusive: false, managedDirectory: undefined };
}

// Shared by initial launches, direct children and resumes. Never infer authority from engine or session metadata.
export function specialistToolchainGrant(
    policy: { isolated: boolean; adminExclusive?: boolean },
    run: DispatchBoundary & Pick<SpecialistRun, 'specialistId' | 'triggerKind'>,
    username: string | null | undefined,
) {
    if (!policy.adminExclusive || policy.isolated || isGroupDispatch(run)
        || username !== specialistServiceUsername(run.specialistId)) return {};
    // Webhooks may reuse the native login but never inherit the host toolchain.
    return {
        specialistAdminExclusive: true as const,
        ...(run.triggerKind === 'manual' || run.triggerKind === 'schedule'
            ? { specialistAdminToolchain: true as const } : {}),
    };
}
