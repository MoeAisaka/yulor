import { randomBytes } from 'node:crypto';
import { db } from '@/storage/db';
import { lmcAuth } from '../auth';
import { SPECIALIST_ID_RE } from './types';

/**
 * Reserved username prefix for dedicated non-human Digital Specialist service accounts.
 * Human account creation, password login, OIDC/DingTalk login, member listings,
 * team leaderboards, and seat/quota counts strictly exclude accounts matching this prefix.
 */
export const SPECIALIST_SERVICE_USERNAME_PREFIX = '__specialist__';

export function isSpecialistServiceUsername(username: string | null | undefined): boolean {
    return typeof username === 'string' && username.startsWith(SPECIALIST_SERVICE_USERNAME_PREFIX);
}

export function specialistServiceUsername(specialistId: string): string {
    const clean = specialistId.trim();
    if (!SPECIALIST_ID_RE.test(clean)) {
        throw new Error(`Invalid specialistId for service account: ${specialistId}`);
    }
    return `${SPECIALIST_SERVICE_USERNAME_PREFIX}${clean}`;
}

export function specialistIdFromServiceUsername(username: string | null | undefined): string | null {
    if (!isSpecialistServiceUsername(username)) return null;
    const candidate = username!.slice(SPECIALIST_SERVICE_USERNAME_PREFIX.length);
    return SPECIALIST_ID_RE.test(candidate) ? candidate : null;
}

/**
 * MySQL-NULL-safe Prisma filter that includes human accounts (including legacy accounts
 * with `username: null`) while strictly excluding `__specialist__*` service accounts.
 */
export const HUMAN_ACCOUNT_WHERE = {
    OR: [
        { username: null },
        { NOT: { username: { startsWith: SPECIALIST_SERVICE_USERNAME_PREFIX } } },
    ],
} as const;

export function withHumanAccountWhere<T extends Record<string, unknown>>(where?: T): Record<string, unknown> {
    if (!where || Object.keys(where).length === 0) {
        return { ...HUMAN_ACCOUNT_WHERE };
    }
    return { AND: [where, HUMAN_ACCOUNT_WHERE] };
}

export interface SpecialistServiceAccountInfo {
    accountId: string;
    username: string;
    created: boolean;
}

function normalizeDisplayPart(raw: string | null | undefined, maxLen: number): string | null {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    return trimmed ? trimmed.slice(0, maxLen) : null;
}

/**
 * Idempotently provisions (or reconciles) a dedicated non-human service Account
 * for a Digital Specialist. Service accounts have:
 * - `username = "__specialist__<specialistId>"`
 * - `role = "member"` (least privilege, never admin/co_admin/executive)
 * - `lmcPasswordHash = null` (cannot log in via password, Web, DingTalk, or OIDC)
 * - sealed per-account `lmcSecret` + unique `publicKey` for E2EE session storage
 */
export async function ensureSpecialistServiceAccount(specialist: {
    id: string;
    name: string;
    role: string;
}): Promise<SpecialistServiceAccountInfo> {
    const username = specialistServiceUsername(specialist.id);
    const firstName = normalizeDisplayPart(specialist.name, 64) ?? '数字专员';
    const lastName = normalizeDisplayPart(specialist.role, 64);

    const existing = await db.account.findUnique({
        where: { username },
        select: { id: true, role: true, enabled: true, firstName: true, lastName: true, lmcPasswordHash: true, lmcSecret: true },
    });
    if (existing) {
        const needsPatch =
            existing.role !== 'member'
            || !existing.enabled
            || existing.lmcPasswordHash !== null
            || existing.firstName !== firstName
            || existing.lastName !== lastName;
        if (needsPatch) {
            await db.account.update({
                where: { id: existing.id },
                data: {
                    role: 'member',
                    enabled: true,
                    lmcPasswordHash: null,
                    firstName,
                    lastName,
                },
            });
        }
        if (!existing.lmcSecret) {
            await lmcAuth.ensureServiceAccountSecret(existing.id, randomBytes(32));
        }
        return { accountId: existing.id, username, created: false };
    }

    try {
        const accountId = await lmcAuth.createServiceAccount({
            username,
            firstName,
            lastName,
        });
        return { accountId, username, created: true };
    } catch (err: unknown) {
        const code = (err as { code?: unknown } | null)?.code;
        if (code === 'P2002') {
            const raced = await db.account.findUnique({
                where: { username },
                select: { id: true },
            });
            if (raced) {
                return { accountId: raced.id, username, created: false };
            }
        }
        throw err;
    }
}

export async function syncSpecialistServiceAccountProfile(specialist: {
    id: string;
    name: string;
    role: string;
}): Promise<void> {
    const username = specialistServiceUsername(specialist.id);
    const firstName = normalizeDisplayPart(specialist.name, 64) ?? '数字专员';
    const lastName = normalizeDisplayPart(specialist.role, 64);
    await db.account.updateMany({
        where: { username },
        data: { firstName, lastName, role: 'member', lmcPasswordHash: null },
    });
}
