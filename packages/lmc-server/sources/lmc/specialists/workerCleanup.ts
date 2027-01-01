import { db } from '@/storage/db';
import { lmcAuth } from '../auth';
import { accessTransaction } from '../access/transaction';
import { hasLiveWorkerRunner, hasOnlineMachineRpc, sharedMachineTarget } from '../access/execution';
import { isSessionCurrentlyThinking } from '../access/userTelemetry';
import { multiAccountEnabled } from '../access/features';
import { decryptResourceJson, encryptResourceJson } from '../access/resourceCrypto';
import { parseRuntimeScope } from '../access/runtimeScope';
import { childSlots } from './leadPolicy';
import { specialistStore } from './store';
import type { SpecialistRun } from './types';

export function stopSpecialistSession({ machineId, sessionId }: { machineId: string; sessionId: string }) {
    return requestHostCleanup(machineId, sessionId, false);
}

export async function cleanupMemberRunWorkspace(run: SpecialistRun) {
    if (!(run.executionSnapshot?.inheritMember || run.executionSnapshot?.allowChildWorkers) || !['completed', 'failed', 'cancelled'].includes(run.status)) return;
    return requestHostCleanup(run.executionSnapshot.machineId || run.machineId, run.sessionId, false,
        { specialistId: run.specialistId, runId: run.id });
}

async function requestHostCleanup(machineId: string, sessionId: string | null, boundChild: boolean,
    storage?: { specialistId: string; runId: string }) {
    const machine = await db.machine.findUnique({
        where: { id: machineId },
        include: { account: { select: { role: true, enabled: true } } },
    });
    if (!machine || !machine.dataEncryptionKey) return { ok: false, error: '目标宿主机不可用' };
    // Native owner-only launches have no run sandbox to remove.
    if (storage && !await hasOnlineMachineRpc(machine.accountId, machineId, 'specialist-run-cleanup')) return { ok: true };
    if (multiAccountEnabled() && !machine.account?.enabled) {
        return { ok: false, error: '目标宿主机所属账号已停用' };
    }
    if (!boundChild && multiAccountEnabled() && machine.account.role !== 'admin') {
        const owningRun = storage ? specialistStore.getRun(storage.runId)
            : specialistStore.listRuns({ limit: 300 }).find((r) => r.sessionId === sessionId);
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
            (key) => encryptResourceJson(key, storage ?? { sessionId }),
        ),
    );
    try {
        const raw = await target.timeout(15_000).emitWithAck('rpc-request', {
            method: machineId + (storage ? ':specialist-run-cleanup' : ':specialist-stop'),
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
        machineId ? requestHostCleanup(machineId, sessionId, true) : undefined,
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

type TaskRow = { worker?: string; counterpart?: string; state?: string };
type ParentMetadata = { delegationLedger?: Record<string, TaskRow>; orchestration?: {
    board?: TaskRow[]; workers?: Array<{ sessionId: string }>;
} };

// A fresh reservation without a binding may still be launching. A bound but
// unused worker has no review obligation. Never drop an evicted ledger task.
export function childReviewState(meta: ParentMetadata | null, slots: readonly string[], launching = slots) {
    if (!meta) return 'unknown';
    const bound = new Set(meta.orchestration?.workers?.map(row => row.sessionId));
    let unreviewed = false;
    for (const row of [...Object.values(meta.delegationLedger ?? {}), ...(meta.orchestration?.board ?? [])]) {
        const id = row.worker ?? row.counterpart;
        if (!id) continue;
        bound.add(id);
        if (row.state === 'accepted' || row.state === 'rejected') continue;
        if (row.state === 'dispatched' && slots.includes(id)) return 'working';
        unreviewed = true;
    }
    if (launching.some(id => !bound.has(id))) return 'working';
    return unreviewed ? 'unreviewed' : 'ready';
}

export function pendingChildReview(meta: ParentMetadata | null, slots: readonly string[]) {
    return childReviewState(meta, slots) !== 'ready';
}

export type ChildCompletionOptions<T> = { sequence?: number; onWorking?: () => void; failUnreviewed?: () => T };

// Serialize the terminal transition with reservation and final live-run validation at launch.
export async function guardChildCompletion<T>(
    sessionId: string, finish: () => T, options?: ChildCompletionOptions<T>,
): Promise<T | null> {
    return accessTransaction(async tx => {
        const parent = await tx.session.findUnique({ where: { id: sessionId },
            select: { accountId: true, metadata: true, dataEncryptionKey: true } });
        if (!parent?.dataEncryptionKey) return null;
        const children = await tx.session.findMany({
            where: { accountId: parent.accountId, tag: { in: childSlots(sessionId) } }, select: { id: true, createdAt: true },
        });
        const meta = await lmcAuth.withResourceKey(tx, {
            accountId: parent.accountId, ownerKey: parent.dataEncryptionKey, keyMode: 'sealed',
        }, key => decryptResourceJson(key, parent.metadata) as ParentMetadata | null);
        const state = childReviewState(meta, children.map(row => row.id),
            children.filter(row => row.createdAt.getTime() > Date.now() - 120_000).map(row => row.id));
        if (state === 'working' || (options?.sequence !== undefined && isSessionCurrentlyThinking(sessionId))) {
            options?.onWorking?.();
            return null;
        }
        if (options?.sequence !== undefined) {
            const latest = await tx.sessionMessage.findFirst({ where: { sessionId }, orderBy: { seq: 'desc' }, select: { seq: true } });
            if (latest?.seq !== options.sequence || isSessionCurrentlyThinking(sessionId)) return null;
        }
        if (state === 'unreviewed') return options?.failUnreviewed?.() ?? null;
        return state === 'ready' ? finish() : null;
    });
}

// Persisted slot tags are the retry queue. A failed presence probe or revocation leaves the tag intact.
export async function reconcileChildSlots(parentId?: string) {
    const cutoff = Date.now() - 120_000; // daemon registration can take 100 seconds
    const rows = await db.session.findMany({
        where: { tag: parentId ? { in: childSlots(parentId) } : { startsWith: 'specialist-worker:' },
            createdAt: { lt: new Date(cutoff) } },
        select: { id: true, tag: true, lastActiveAt: true, accountId: true },
    });
    for (const row of rows) {
        const parent = /^specialist-worker:([\w-]+):[01]$/.exec(row.tag)?.[1];
        if (!parent) continue;
        try {
            const owner = await db.session.findUnique({ where: { id: parent }, select: { tag: true, accountId: true } });
            if (owner?.accountId !== row.accountId || !owner.tag.startsWith('specialist:')) continue;
            const run = specialistStore.getRun(owner.tag.slice('specialist:'.length));
            const terminal = !!run && run.sessionId === parent && ['completed', 'cancelled', 'failed'].includes(run.status);
            if (!terminal && (row.lastActiveAt.getTime() > cutoff || await hasLiveWorkerRunner(row.accountId, row.id))) continue;
            const tokens = await db.lmcLogin.findMany({ where: { accountId: row.accountId, kind: 'session' }, select: { extras: true } });
            const binding = tokens.map(t => parseRuntimeScope(t.extras)).find(scope =>
                scope?.specialistChildWorker && scope.sessionId === row.id && scope.parentSessionId === parent);
            if (!terminal && await hasLiveWorkerRunner(row.accountId, row.id)) continue;
            await retireChildWorker(row.accountId, parent, row.id, binding?.machineId);
        } catch {
            console.warn('[specialists] child slot reconciliation deferred');
        }
    }
}
