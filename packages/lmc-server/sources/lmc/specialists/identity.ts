import { db } from '@/storage/db';
import { isSpecialistServiceUsername, specialistIdFromServiceUsername } from './serviceAccount';
import { isSpecialistVisibleToAccount, specialistStore } from './store';
import { isOwnerExclusiveSpecialist, type DigitalSpecialist } from './types';
import type { AccountRole } from '../access/policy';
import type { AccountAudienceContext } from '../marketplace/types';

export type IdentityFilter = 'all' | 'human' | 'specialist';
export type IdentityAccount = {
    id: string; username?: string | null; role?: string; firstName?: string | null; lastName?: string | null;
};

export function identityKind(account: IdentityAccount) {
    return isSpecialistServiceUsername(account.username) ? 'specialist' as const : 'human' as const;
}

export function indexIdentities(accounts: IdentityAccount[], notes: Record<string, string> = {},
    specs: DigitalSpecialist[] = accounts.some(a => identityKind(a) === 'specialist') ? specialistStore.listSpecialists() : []) {
    const owners = new Map(accounts.map(a => [a.id, a]));
    const byId = new Map(specs.map(s => [s.id, s]));
    const display = (a: IdentityAccount) => notes[a.id]?.trim() || [a.firstName, a.lastName].filter(Boolean).join(' ').trim()
        || a.username?.trim() || a.id.slice(0, 8);
    return (account: IdentityAccount) => {
        const kind = identityKind(account);
        const specialistId = specialistIdFromServiceUsername(account.username);
        const candidate = specialistId ? byId.get(specialistId) : null;
        const spec = candidate?.serviceAccountId === account.id ? candidate : null;
        const owner = kind === 'human' ? account : spec ? owners.get(spec.ownerAccountId) : null;
        return {
            spec, owner,
            fields: {
                identityKind: kind, specialistId, badgeNumber: spec?.badgeNumber ?? null,
                specialistAvatarUrl: spec?.avatarFile ? '/v1/lmc/specialists/assets/' + encodeURIComponent(spec.avatarFile) : null,
                ownerAccountId: spec?.ownerAccountId ?? owner?.id ?? null, ownerDisplayName: owner ? display(owner) : null,
            },
        };
    };
}

export function mayInspectIdentity(identity: ReturnType<ReturnType<typeof indexIdentities>>,
    viewerId: string, role: AccountRole, audience: AccountAudienceContext | null) {
    if (role === 'admin') return true;
    if (role !== 'executive' && role !== 'co_admin') return false;
    const { spec, owner, fields } = identity;
    if (fields.identityKind === 'human') return role === 'executive' && owner?.role !== 'admin';
    if (!spec || !owner || (owner.role === 'admin' && isOwnerExclusiveSpecialist(spec))) return false;
    return isSpecialistVisibleToAccount(spec, viewerId, role, audience);
}

type SessionRef = { id: string; accountId: string; tag?: string | null };

/** Check the actual order before releasing a session key or decrypting any content.
 * An audience grant on a public specialist does not confer access to admin prompts. */
export async function inspectableSpecialistSessions(
    rows: readonly SessionRef[], viewerId: string, role: string,
    snapshot = rows.length && role !== 'admin' ? specialistStore.readSnapshot() : null,
    loadPrincipals = (ids: string[]) => db.account.findMany({
        where: { id: { in: ids } }, select: { id: true, role: true },
    }) as Promise<{ id: string; role: string }[]>,
): Promise<Set<string>> {
    if (role === 'admin') return new Set(rows.map(r => r.id));
    const allowed = new Set<string>();
    if (!snapshot) return allowed;
    const runs = new Map(snapshot.runs.map(r => [r.id, r]));
    const specs = new Map(snapshot.specialists.map(s => [s.id, s]));
    const candidates = rows.flatMap(row => {
        if (!row.tag?.startsWith('specialist:')) return [];
        const run = runs.get(row.tag.slice('specialist:'.length));
        if (!run || run.sessionId !== row.id) return [];
        const spec = specs.get(run.specialistId);
        if (!spec || spec.serviceAccountId !== row.accountId) return [];
        const trigger = run.triggeredByAccountId;
        if (role === 'co_admin' && viewerId !== spec.ownerAccountId && viewerId !== trigger
            && !spec.approverAccountIds.includes(viewerId)) return [];
        return [{ id: row.id, spec, trigger }];
    });
    if (!candidates.length) return allowed;
    const ids = new Set(candidates.flatMap(({ spec, trigger }) => trigger ? [spec.ownerAccountId, trigger] : [spec.ownerAccountId]));
    const roles = new Map((await loadPrincipals([...ids])).map(a => [a.id, a.role]));
    for (const { id, spec, trigger } of candidates) {
        const ownerRole = roles.get(spec.ownerAccountId);
        if (!ownerRole || (ownerRole === 'admin' && isOwnerExclusiveSpecialist(spec))) continue;
        if (trigger !== null && trigger !== viewerId && (!roles.get(trigger) || roles.get(trigger) === 'admin')) continue;
        allowed.add(id);
    }
    return allowed;
}
