import { randomBytes } from 'node:crypto';
import { db } from '@/storage/db';
import type { Prisma } from '@/generated/client';
import { lmcAuth, prepareLmcAccount } from '../../auth';
import { memberPolicyStore } from '../memberPolicies';
import { AccessError } from '../policy';
import { assertUsernameAvailableForAccount } from '../usernameAvailability';
import { accessTransaction } from '../transaction';
import type { AccountRole } from '../policy';
import type { DingtalkRepo, DingtalkStateRow } from './service';

const accountSelect = { id: true, role: true, enabled: true } as const;
const IDENTITY_TAKEN = Symbol('identity_taken');

function uniqueTarget(error: unknown): string | null {
    const e = error as { code?: string; meta?: { target?: unknown } } | null;
    if (e?.code !== 'P2002') return null;
    const target = e.meta?.target;
    return Array.isArray(target) ? target.join(',') : typeof target === 'string' ? target : '';
}

/** Prisma implementation; account disable mirrors accountsService.update (same tables, same transaction lock). */
export const prismaDingtalkRepo: DingtalkRepo = {
    async getAccount(id) {
        const row = await db.account.findUnique({ where: { id }, select: accountSelect });
        return row ? { id: row.id, role: row.role as AccountRole, enabled: row.enabled } : null;
    },
    findBindingByAccount: (accountId) => db.lmcDingtalkBinding.findUnique({ where: { accountId } }),
    findBindingByUnionId: (unionId) => db.lmcDingtalkBinding.findUnique({ where: { unionId } }),
    async listBindings() {
        const rows = await db.lmcDingtalkBinding.findMany({ include: { account: { select: accountSelect } }, orderBy: { createdAt: 'asc' }, take: 5000 });
        return rows.map((row) => ({ ...row, account: { id: row.account.id, role: row.account.role as AccountRole, enabled: row.account.enabled } }));
    },
    async createBinding(row) {
        try {
            await db.lmcDingtalkBinding.create({ data: row });
            return 'ok';
        } catch (error) {
            const target = uniqueTarget(error);
            if (target === null) throw error;
            return /unionId|userId/i.test(target) ? 'identity_taken' : 'account_taken';
        }
    },
    async deleteBinding(accountId) {
        return (await db.lmcDingtalkBinding.deleteMany({ where: { accountId } })).count > 0;
    },
    async touchChecked(accountIds, at) {
        if (accountIds.length) await db.lmcDingtalkBinding.updateMany({ where: { accountId: { in: accountIds } }, data: { lastCheckedAt: at } });
    },
    async createState(row) {
        await db.lmcDingtalkLoginState.create({ data: row });
    },
    async consumeState(stateHash, nonceHash, now) {
        const claimed = await db.lmcDingtalkLoginState.updateMany({
            where: { stateHash, nonceHash, consumedAt: null, expiresAt: { gt: now } },
            data: { consumedAt: now },
        });
        if (claimed.count !== 1) return null;
        const row = await db.lmcDingtalkLoginState.findUnique({ where: { stateHash } });
        if (!row || (row.purpose !== 'login' && row.purpose !== 'bind')) return null;
        return { ...row, purpose: row.purpose } as DingtalkStateRow;
    },
    async purgeStates(before) {
        await db.lmcDingtalkLoginState.deleteMany({ where: { expiresAt: { lt: before } } });
    },
    async isWebLoginValid(loginHash, accountId, now) {
        const login = await db.lmcLogin.findUnique({ where: { hash: loginHash }, select: { accountId: true, kind: true, expiresAt: true, account: { select: { enabled: true } } } });
        return Boolean(login && login.kind === 'web' && login.accountId === accountId && login.expiresAt > now && login.account.enabled);
    },
    issueWebLogin: (accountId) => lmcAuth.createToken(accountId, undefined, 'web'),
    async suspendForOffboarding(accountId, detail) {
        return accessTransaction(async (tx) => {
            const account = await tx.account.findUnique({ where: { id: accountId }, select: accountSelect });
            // Admins and unbound accounts are never touched by the membership link.
            if (!account?.enabled || account.role === 'admin') return false;
            const binding = await tx.lmcDingtalkBinding.findUnique({ where: { accountId } });
            if (!binding) return false;
            const at = new Date();
            await tx.account.update({ where: { id: accountId }, data: { enabled: false, accessVersion: { increment: 1 } } });
            await tx.lmcLogin.deleteMany({ where: { accountId } });
            await tx.terminalAuthRequest.updateMany({ where: { responseAccountId: accountId, consumedAt: null }, data: { consumedAt: at, response: null } });
            await tx.lmcDingtalkBinding.update({ where: { accountId }, data: { offboardedAt: at } });
            await tx.lmcAccessAudit.create({
                data: {
                    actorId: 'system',
                    targetId: accountId,
                    kind: 'account',
                    action: 'dingtalk.offboarding.suspend',
                    before: { enabled: true },
                    after: { enabled: false, trigger: detail.trigger, userId: binding.userId },
                },
            });
            return true;
        });
    },
    async restoreOffboarded(actorId, accountId) {
        return accessTransaction(async (tx) => {
            const binding = await tx.lmcDingtalkBinding.findUnique({ where: { accountId }, include: { account: { select: accountSelect } } });
            if (!binding?.offboardedAt || binding.account.enabled) return false;
            await tx.account.update({ where: { id: accountId }, data: { enabled: true, accessVersion: { increment: 1 } } });
            await tx.lmcDingtalkBinding.update({ where: { accountId }, data: { offboardedAt: null } });
            await tx.lmcAccessAudit.create({
                data: { actorId, targetId: accountId, kind: 'account', action: 'dingtalk.offboarding.restore', before: { enabled: false }, after: { enabled: true } },
            });
            return true;
        });
    },
    async audit(entry) {
        await db.lmcAccessAudit.create({
            data: {
                actorId: entry.actorId,
                targetId: entry.targetId,
                kind: 'account',
                action: entry.action,
                ...(entry.after ? { after: entry.after as Prisma.InputJsonValue } : {}),
            },
        });
    },
    async provisionPendingMember(input) {
        // Unguessable and never shown: pending members sign in through DingTalk only.
        const password = randomBytes(32).toString('base64url');
        for (const username of input.usernames) {
            const create = await prepareLmcAccount(username, password);
            let markedPendingId: string | null = null;
            try {
                const accountId = await accessTransaction(async (tx) => {
                    if (await tx.lmcDingtalkBinding.findUnique({ where: { unionId: input.unionId }, select: { accountId: true } })) throw IDENTITY_TAKEN;
                    await assertUsernameAvailableForAccount(tx, null, username);
                    const id = await create(tx); // role defaults to member; zero machine or extension grants
                    const cleanDisplayName = input.adminNote?.trim().slice(0, 64) || null;
                    if (cleanDisplayName) {
                        await tx.account.update({
                            where: { id },
                            data: { firstName: cleanDisplayName },
                        });
                    }
                    await tx.lmcDingtalkBinding.create({
                        data: { accountId: id, corpId: input.corpId, unionId: input.unionId, userId: input.userId, boundById: 'system' },
                    });
                    // Written before commit: the account is never visible without its pending gate.
                    memberPolicyStore.setApprovalPending(id, true, 'system', { adminNote: input.adminNote ?? undefined, requestedAt: input.requestedAt });
                    markedPendingId = id;
                    return id;
                });
                return { kind: 'created' as const, accountId, username };
            } catch (error) {
                if (markedPendingId) {
                    try {
                        // Fail closed: only remove the pending flag if the account row definitely does not exist.
                        const persisted = await db.account.findUnique({ where: { id: markedPendingId }, select: { id: true } });
                        if (!persisted) memberPolicyStore.setApprovalPending(markedPendingId, false, 'system');
                    } catch { /* ambiguous DB state: keep pending flag fail-closed */ }
                }
                if (error === IDENTITY_TAKEN) return { kind: 'identity_taken' as const };
                if (error instanceof AccessError && error.code === 'username_taken') continue;
                const target = uniqueTarget(error);
                if (target === null) throw error;
                if (/unionId|userId|corpId|Dingtalk/i.test(target)) return { kind: 'identity_taken' as const };
                if (/username/i.test(target)) continue;
                if (await db.lmcDingtalkBinding.findUnique({ where: { unionId: input.unionId }, select: { accountId: true } })) {
                    return { kind: 'identity_taken' as const };
                }
            }
        }
        return { kind: 'unavailable' as const };
    },
};
