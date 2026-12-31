import { AccessError } from '../access/policy';
import type { DigitalSpecialist, SpecialistRun } from './types';

export async function isAdminExclusive(
    owner: string,
    audience: DigitalSpecialist['audience'],
    load: (id: string) => Promise<{ enabled: boolean; role: string; storedRole?: string } | null>,
): Promise<boolean> {
    if (!owner || audience.mode !== 'targeted' || audience.deptIds.length !== 0) return false;
    const ids = [...new Set([owner, ...audience.accountIds])];
    const accounts = await Promise.all(ids.map(id => load(id).catch(() => null)));
    return accounts.every(a => a?.enabled === true && (a.storedRole ?? a.role) === 'admin');
}

export function matchesLeadSnapshot(current: DigitalSpecialist, run: SpecialistRun): boolean {
    const snapshot = run.executionSnapshot;
    return snapshot?.allowChildWorkers === true && current.enabled && current.execution.allowChildWorkers === true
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
    return new AccessError(400, 'lead_specialist_admin_exclusive_only', '仅启用中的主管理员拥有且仅对主管理员开放的专员可调度执行节点');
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
