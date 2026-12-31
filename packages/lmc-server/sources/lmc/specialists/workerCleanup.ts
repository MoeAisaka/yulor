import { db } from '@/storage/db';
import { lmcAuth } from '../auth';
import { sharedMachineTarget } from '../access/execution';
import { multiAccountEnabled } from '../access/features';
import { decryptResourceJson, encryptResourceJson } from '../access/resourceCrypto';
import { parseRuntimeScope } from '../access/runtimeScope';
import { childSlots } from './leadPolicy';
import { specialistStore } from './store';

export function stopSpecialistSession({ machineId, sessionId }: { machineId: string; sessionId: string }) {
    return stopOnHost(machineId, sessionId, false);
}

async function stopOnHost(machineId: string, sessionId: string, boundChild: boolean) {
    const machine = await db.machine.findUnique({
        where: { id: machineId },
        include: { account: { select: { role: true, enabled: true } } },
    });
    if (!machine || !machine.dataEncryptionKey) return { ok: false, error: '目标宿主机不可用' };
    if (multiAccountEnabled() && !machine.account?.enabled) {
        return { ok: false, error: '目标宿主机所属账号已停用' };
    }
    if (!boundChild && multiAccountEnabled() && machine.account.role !== 'admin') {
        const owningRun = specialistStore.listRuns({ limit: 300 }).find((r) => r.sessionId === sessionId);
        const owningSpec = owningRun ? specialistStore.getSpecialist(owningRun.specialistId) : null;
        const allowedOwnerMachine = Boolean(owningSpec && owningSpec.ownerAccountId === machine.accountId);
        if (!allowedOwnerMachine) {
            return { ok: false, error: '目标宿主机不在允许的停止范围内' };
        }
    }
    let target;
    try {
        target = await sharedMachineTarget(machine.accountId, machineId);
    } catch {
        return { ok: false, error: '目标执行宿主机当前离线' };
    }
    const encryptedParams = await db.$transaction((tx) =>
        lmcAuth.withResourceKey(
            tx,
            { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
            (key) => encryptResourceJson(key, { sessionId }),
        ),
    );
    try {
        const raw = await target.timeout(15_000).emitWithAck('rpc-request', {
            method: `${machineId}:specialist-stop`,
            params: encryptedParams,
        });
        if (typeof raw !== 'string') return { ok: false, error: '宿主机未响应停止指令' };
        const decoded = (await db.$transaction((tx) =>
            lmcAuth.withResourceKey(
                tx,
                { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
                (key) => decryptResourceJson(key, raw),
            ),
        )) as { ok?: boolean; error?: string } | null;
        return decoded?.ok === true ? { ok: true } : { ok: false, error: decoded?.error || '停止会话失败' };
    } catch {
        return { ok: false, error: '停止会话指令超时' };
    }
}

// machineId comes only from a server-minted runtime binding or the original launch.
// A child is not itself a SpecialistRun. Validate its slot instead of requiring a
// still-authorized lead (the parent may already have terminated or lost its role).
export async function retireChildWorker(
    accountId: string, parentSessionId: string, sessionId: string, machineId?: string,
) {
    const where = { id: sessionId, accountId, tag: { in: childSlots(parentSessionId) } };
    const child = await db.session.findFirst({ where, select: { id: true } });
    if (!child) return { count: 0 };

    // A crashed/offline host may not acknowledge stop. Never reuse the slot if
    // revocation failed, and never match a replacement that took the same tag.
    const [revoked] = await Promise.allSettled([
        lmcAuth.revokeSpecialistSessionTokens(accountId, sessionId),
        machineId ? stopOnHost(machineId, sessionId, true) : undefined,
    ]);
    if (revoked.status === 'rejected') throw revoked.reason;
    return db.session.updateMany({
        where,
        data: { active: false, lastActiveAt: new Date(), tag: 'closed-worker:' + parentSessionId + ':' + sessionId },
    });
}

export async function cleanupChildWorkers(parentSessionId: string) {
    const parent = await db.session.findUnique({ where: { id: parentSessionId }, select: { accountId: true } });
    if (!parent) return;
    // Slots survive an expired/revoked login and a failed launch that wrote messages.
    const { accountId } = parent;
    const children = await db.session.findMany({
        where: { accountId, tag: { in: childSlots(parentSessionId) } }, select: { id: true },
    });
    if (!children.length) return;
    const tokens = await db.lmcLogin.findMany({ where: { accountId, kind: 'session' }, select: { extras: true } });
    const machines = new Map<string, string>();
    for (const token of tokens) {
        const scope = parseRuntimeScope(token.extras);
        if (scope?.specialistChildWorker && scope.parentSessionId === parentSessionId) {
            machines.set(scope.sessionId, scope.machineId);
        }
    }
    await Promise.all(children.map(({ id }) => retireChildWorker(accountId, parentSessionId, id, machines.get(id))));
}
