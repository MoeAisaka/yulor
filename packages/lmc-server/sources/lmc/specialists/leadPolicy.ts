import { createHash } from 'node:crypto';
import { AccessError } from '../access/policy';
import { isOwnerExclusiveSpecialist, type DigitalSpecialist, type SpecialistAgent, type SpecialistExecutionConfig, type SpecialistPermissionMode, type SpecialistRun } from './types';

/**
 * Monotonic child permission ceiling: a Lead Specialist's direct child worker may inherit
 * or tighten the Lead's authorized permission mode, never escalate above it.
 */
export function resolveChildPermissionMode(
    leadSnapshotMode: SpecialistPermissionMode | undefined,
    leadLiveMode: SpecialistPermissionMode | undefined,
    requestedMode: string | undefined,
): SpecialistPermissionMode | null {
    const leadAllowsYolo = leadSnapshotMode === 'yolo' && leadLiveMode === 'yolo';
    const leadIsReadOnly = leadSnapshotMode === 'read-only' || leadLiveMode === 'read-only';
    if (requestedMode !== undefined) {
        const allowed = leadAllowsYolo
            ? ['default', 'read-only', 'plan', 'yolo', 'bypassPermissions']
            : ['default', 'read-only', 'plan'];
        if (!allowed.includes(requestedMode)) return null;
    }
    if (leadIsReadOnly || requestedMode === 'read-only' || requestedMode === 'plan') return 'read-only';
    if (requestedMode === 'default') return 'default';
    if (leadAllowsYolo) return 'yolo';
    return 'default';
}

export async function isAdminExclusive(
    owner: string,
    audience: DigitalSpecialist['audience'],
    load: (id: string) => Promise<{ enabled: boolean; role: string; storedRole?: string } | null>,
): Promise<boolean> {
    if (!owner || !isOwnerExclusiveSpecialist({ ownerAccountId: owner, audience })) return false;
    const account = await load(owner).catch(() => null);
    return account?.enabled === true && (account.storedRole ?? account.role) === 'admin';
}

export function sharedLeadAudience(audience: DigitalSpecialist['audience']) {
    return audience.mode === 'all' || audience.deptIds.length > 0;
}

// A configured primary is part of the specialist grant. Fallback is strictly opt-in.
export function dispatchEngines(execution: Pick<SpecialistExecutionConfig, 'agent' | 'allowedEngines'>) {
    return [...new Set([execution.agent, ...(execution.allowedEngines ?? [])])];
}

// Called only after checking the live account and the right to dispatch this specialist.
export async function filterDispatchGrant(
    live: SpecialistAgent[], primary: SpecialistAgent, manualRequester: boolean, child: boolean,
    granted: (engines: SpecialistAgent[]) => Promise<SpecialistAgent[]>,
) {
    if (!manualRequester || child) return granted(live);
    const alternatives = live.filter(engine => engine !== primary);
    if (!alternatives.length) return live;
    const allowed = await granted(alternatives).catch((): SpecialistAgent[] => []);
    return live.filter(engine => engine === primary || allowed.includes(engine));
}

// Explicit fields keep the digest stable across a store reload and exclude webhook credentials.
export function executionDigest(spec: DigitalSpecialist) {
    const e = spec.execution;
    return createHash('sha256').update(JSON.stringify([
        spec.id, spec.ownerAccountId, spec.approverAccountIds, spec.audience.mode, spec.audience.deptIds,
        spec.audience.accountIds, spec.audience.excludeAccountIds, spec.memoryScope, spec.boundContextSessionIds ?? [],
        spec.isHrSpecialist === true, spec.slug, e.machineId, e.directory, e.useWorktree, e.agent, e.model, e.effort,
        e.permissionMode, e.allowChildWorkers === true, e.allowedMarketplaceItemIds, e.systemInstructions,
        ...(e.allowedEngines ? [[...new Set(e.allowedEngines)]] : []),
    ])).digest('hex');
}

export function matchesLeadSnapshot(current: DigitalSpecialist, run: SpecialistRun): boolean {
    const snapshot = run.executionSnapshot;
    return snapshot?.allowChildWorkers === true && snapshot.executionDigest === executionDigest(current) && current.enabled && current.execution.allowChildWorkers === true
        && current.id === run.specialistId && snapshot.leadOwnerId === current.ownerAccountId
        && snapshot.machineId === current.execution.machineId && snapshot.leadDirectory === current.execution.directory
        && snapshot.leadWorktree === current.execution.useWorktree
        && snapshot.permissionMode === current.execution.permissionMode
        && snapshot.allowedMarketplaceItemIds.length === current.execution.allowedMarketplaceItemIds.length
        && snapshot.allowedMarketplaceItemIds.every(id => current.execution.allowedMarketplaceItemIds.includes(id));
}

export function canUseChildMachine(
    host: { accountId: string; account: { enabled: boolean; role: string } } | null,
    machineId: string, ownerId: string, parentMachineId: string | undefined,
): boolean {
    return host?.account?.enabled === true && host.account.role === 'admin'
        && (host.accountId === ownerId || machineId === parentMachineId);
}

export function invalidLead() {
    return new AccessError(400, 'lead_specialist_admin_exclusive_only', '仅主管理员专属或经主管理员授权的公开、部门集群专员可调度执行节点');
}

export function childSlots(parent: string): string[] {
    return [0, 1].map(slot => `specialist-worker:${parent}:${slot}`);
}

// Called under the cross-center LmcAccessLock. The unique (accountId, tag) key
// also prevents duplicate slot allocation. A pending launch already owns a slot.
export function reserveChildSlot(parent: string, occupied: readonly string[]): string {
    const tag = childSlots(parent).find(tag => !occupied.includes(tag));
    if (!tag) throw new AccessError(429, 'child_worker_limit_reached', '当前专员已有两个执行节点');
    return tag;
}
