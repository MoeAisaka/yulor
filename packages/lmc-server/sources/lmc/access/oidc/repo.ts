import { randomBytes } from 'node:crypto';
import { db } from '@/storage/db';
import type { Prisma } from '@/generated/client';
import { lmcAuth, prepareLmcAccount } from '../../auth';
import { memberPolicyStore } from '../memberPolicies';
import { AccessError, type AccountRole } from '../policy';
import { assertUsernameAvailableForAccount } from '../usernameAvailability';
import { accessTransaction } from '../transaction';
import type { OidcRepo, OidcStateRow } from './service';

const accountSelect = { id: true, role: true, enabled: true } as const;
const IDENTITY_TAKEN = Symbol('identity_taken');

function uniqueTarget(error: unknown): string | null {
    const e = error as { code?: string; meta?: { target?: unknown } } | null;
    if (e?.code !== 'P2002') return null;
    const target = e.meta?.target;
    return Array.isArray(target) ? target.join(',') : typeof target === 'string' ? target : '';
}

export const prismaOidcRepo: OidcRepo = {
    async getAccount(id) {
        const row = await db.account.findUnique({ where: { id }, select: accountSelect });
        return row ? { id: row.id, role: row.role as AccountRole, enabled: row.enabled } : null;
    },
    findBindingByAccount: (accountId) => db.lmcOidcBinding.findUnique({ where: { accountId } }),
    findBindingBySubject: (issuer, subject) => db.lmcOidcBinding.findUnique({ where: { issuer_subject: { issuer, subject } } }),
    async listBindings() {
        const rows = await db.lmcOidcBinding.findMany({
            include: { account: { select: accountSelect } },
            orderBy: { createdAt: 'asc' },
            take: 5000,
        });
        return rows.map((row) => ({
            ...row,
            account: { id: row.account.id, role: row.account.role as AccountRole, enabled: row.account.enabled },
        }));
    },
    async createBinding(row) {
        try {
            await db.lmcOidcBinding.create({ data: row });
            return 'ok';
        } catch (error) {
            const target = uniqueTarget(error);
            if (target === null) throw error;
            return /issuer|subject/i.test(target) ? 'identity_taken' : 'account_taken';
        }
    },
    async touchLogin(accountId, meta) {
        await db.lmcOidcBinding.updateMany({
            where: { accountId },
            data: {
                lastLoginAt: meta.at,
                ...(meta.preferredUsername !== null ? { preferredUsername: meta.preferredUsername } : {}),
                ...(meta.displayName !== null ? { displayName: meta.displayName } : {}),
            },
        });
    },
    async deleteBinding(accountId) {
        return (await db.lmcOidcBinding.deleteMany({ where: { accountId } })).count > 0;
    },
    async createState(row) {
        await db.lmcOidcLoginState.create({ data: row });
    },
    async consumeState(stateHash, nonceHash, now) {
        const claimed = await db.lmcOidcLoginState.updateMany({
            where: { stateHash, nonceHash, consumedAt: null, expiresAt: { gt: now } },
            data: { consumedAt: now },
        });
        if (claimed.count !== 1) return null;
        const row = await db.lmcOidcLoginState.findUnique({ where: { stateHash } });
        if (!row || (row.purpose !== 'login' && row.purpose !== 'bind')) return null;
        return { ...row, purpose: row.purpose } as OidcStateRow;
    },
    async purgeStates(before) {
        await db.lmcOidcLoginState.deleteMany({ where: { expiresAt: { lt: before } } });
    },
    async isWebLoginValid(loginHash, accountId, now) {
        const login = await db.lmcLogin.findUnique({
            where: { hash: loginHash },
            select: { accountId: true, kind: true, expiresAt: true, account: { select: { enabled: true } } },
        });
        return Boolean(login && login.kind === 'web' && login.accountId === accountId && login.expiresAt > now && login.account.enabled);
    },
    issueWebLogin: (accountId, extras) => lmcAuth.createToken(accountId, extras as unknown as Prisma.InputJsonValue, 'web'),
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
        const password = randomBytes(32).toString('base64url');
        for (const username of input.usernames) {
            const create = await prepareLmcAccount(username, password);
            let markedPendingId: string | null = null;
            try {
                const accountId = await accessTransaction(async (tx) => {
                    if (await tx.lmcOidcBinding.findUnique({ where: { issuer_subject: { issuer: input.issuer, subject: input.subject } }, select: { accountId: true } })) {
                        throw IDENTITY_TAKEN;
                    }
                    await assertUsernameAvailableForAccount(tx, null, username);
                    const id = await create(tx);
                    const cleanDisplayName = (input.displayName ?? input.adminNote)?.trim().slice(0, 64) || null;
                    if (cleanDisplayName) {
                        await tx.account.update({
                            where: { id },
                            data: { firstName: cleanDisplayName },
                        });
                    }
                    await tx.lmcOidcBinding.create({
                        data: {
                            accountId: id,
                            issuer: input.issuer,
                            subject: input.subject,
                            preferredUsername: input.preferredUsername,
                            displayName: input.displayName,
                            boundById: 'system',
                        },
                    });
                    if (input.dingtalkBinding) {
                        const existingDt = await tx.lmcDingtalkBinding.findUnique({
                            where: { unionId: input.dingtalkBinding.unionId },
                            select: { accountId: true },
                        });
                        if (!existingDt) {
                            await tx.lmcDingtalkBinding.create({
                                data: {
                                    accountId: id,
                                    corpId: input.dingtalkBinding.corpId,
                                    unionId: input.dingtalkBinding.unionId,
                                    userId: input.dingtalkBinding.userId,
                                    boundById: 'system',
                                },
                            });
                        }
                    }
                    memberPolicyStore.setApprovalPending(id, true, 'system', {
                        adminNote: input.adminNote ?? undefined,
                        requestedAt: input.requestedAt,
                    });
                    markedPendingId = id;
                    return id;
                });
                return { kind: 'created' as const, accountId, username };
            } catch (error) {
                if (markedPendingId) {
                    try {
                        const persisted = await db.account.findUnique({ where: { id: markedPendingId }, select: { id: true } });
                        if (!persisted) memberPolicyStore.setApprovalPending(markedPendingId, false, 'system');
                    } catch { /* fail closed: keep pending flag on ambiguous DB state */ }
                }
                if (error === IDENTITY_TAKEN) return { kind: 'identity_taken' as const };
                if (error instanceof AccessError && error.code === 'username_taken') continue;
                const target = uniqueTarget(error);
                if (target === null) throw error;
                if (/issuer|subject|Oidc/i.test(target)) return { kind: 'identity_taken' as const };
                if (/username/i.test(target)) continue;
                if (await db.lmcOidcBinding.findUnique({ where: { issuer_subject: { issuer: input.issuer, subject: input.subject } }, select: { accountId: true } })) {
                    return { kind: 'identity_taken' as const };
                }
            }
        }
        return { kind: 'unavailable' as const };
    },
};
