import { AccessError } from '../access/policy';
import { isSpecialistServiceUsername } from './serviceAccount';
import type { SpecialistRouteDeps } from './routes';

import { isOwnerExclusiveSpecialist, SPECIALIST_SLUG_RE, type DigitalSpecialist } from './types';

export function requiresSpecialistWorkspace(
    spec: Pick<DigitalSpecialist, 'ownerAccountId' | 'audience'>,
    machineAccountId: string, requesterId: string | null = null,
) {
    return !spec.ownerAccountId || machineAccountId !== spec.ownerAccountId || !isOwnerExclusiveSpecialist(spec)
        || (requesterId !== null && requesterId !== spec.ownerAccountId);
}

// Recompute on every launch and resume. Device ownership alone never authorizes host access.
export async function specialistWorkspacePolicy(
    deps: Pick<SpecialistRouteDeps, 'loadAccount' | 'listCreatorOptions'>,
    spec: Pick<DigitalSpecialist, 'ownerAccountId' | 'audience' | 'slug' | 'execution'>,
    machine: { accountId: string; id: string }, requesterId: string | null,
) {
    const { ownerAccountId: ownerId, execution: { agent: engine, directory } } = spec;
    const owner = await deps.loadAccount(ownerId);
    if (!owner?.enabled || isSpecialistServiceUsername(owner.username)) {
        throw new AccessError(403, 'specialist_owner_disabled', '数字员工负责人不可用');
    }
    const role = owner.storedRole ?? owner.role;
    if (!requiresSpecialistWorkspace(spec, machine.accountId, requesterId)) {
        // A personal device can also belong to a regular member. Only the
        // enabled, exclusive admin owner may reuse host-native Claude login.
        return { isolated: false, managedDirectory: undefined, adminExclusive: role === 'admin' };
    }
    if (role === 'admin') {
        // Only keep a preconfigured, dedicated per-specialist directory. Never reuse a repo root.
        const managedDirectory = SPECIALIST_SLUG_RE.test(spec.slug)
            && /^\/(?:[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\/)*specialists\/[a-z0-9_-]+$/.test(directory)
            && directory.endsWith('/specialists/' + spec.slug) ? directory : undefined;
        return { isolated: true, managedDirectory };
    }
    if (ownerId === machine.accountId && isOwnerExclusiveSpecialist(spec)) {
        return { isolated: true, managedDirectory: undefined };
    }
    const options = await deps.listCreatorOptions?.({ id: ownerId, role });
    if (!options?.machines.some(m => m.id === machine.id && m.ownership === 'cluster'
        && m.lockDirectory && m.agents.some(a => a === engine))) {
        throw new AccessError(403, 'specialist_machine_forbidden', '数字员工执行授权已失效');
    }
    return { isolated: true, managedDirectory: undefined };
}
