import { indexIdentities, inspectableSpecialistSessions } from '../specialists/identity';
import { isSpecialistServiceUsername } from '../specialists/serviceAccount';
import { specialistStore, specialistToolApprover } from '../specialists/store';
import { db } from '@/storage/db';
import { memberPolicyStore } from './memberPolicies';
import { multiAccountEnabled } from './features';
import { isConfidentialSessionTag } from './confidentialSession';

type SessionRow = { id: string; accountId: string; tag?: string | null; dataEncryptionKey: Uint8Array | null; projectId: string | null };
const allowsRead = (actions: unknown) => Array.isArray(actions) && actions.includes('read');

export type SharedSessionGrantEntry = {
    resourceId: string;
    ownerAccountId: string;
    version: number;
    key: Uint8Array;
    actions: string[];
    policyUpdatedAt: Date;
    grantCreatedAt: Date;
};

export type LoadedSharedSessionGrants = {
    sharedIds: string[];
    grantsBySessionId: Map<string, SharedSessionGrantEntry>;
};

async function grantsFor(accountId: string, authKind?: string): Promise<SharedSessionGrantEntry[]> {
    // Device sharing is separate from session viewing. A paired CLI must not
    // discover other owners' sessions or use their keys as execution authority.
    if (authKind !== 'web' || !multiAccountEnabled()) return [];
    const policies = await db.lmcResourcePolicy.findMany({
        where: { kind: 'session', grants: { some: { accountId, account: { enabled: true } } } },
        include: { grants: { where: { accountId } } },
    });
    return policies.flatMap(policy => {
        const grant = policy.grants[0];
        return grant?.keyEnvelope && allowsRead(grant.actions)
            ? [{
                resourceId: policy.resourceId,
                ownerAccountId: policy.ownerAccountId,
                version: policy.version,
                key: grant.keyEnvelope,
                actions: grant.actions as string[],
                policyUpdatedAt: policy.updatedAt,
                grantCreatedAt: grant.createdAt,
            }]
            : [];
    });
}

/**
 * Load and verify all readable shared session grants in a single pass so callers
 * can reuse both `sharedIds` and the grant lookup map without redundant queries.
 */
export async function loadSharedSessionGrants(accountId: string, authKind?: string): Promise<LoadedSharedSessionGrants> {
    const grants = await grantsFor(accountId, authKind);
    if (!grants.length) return { sharedIds: [], grantsBySessionId: new Map() };
    const candidateById = new Map<string, SharedSessionGrantEntry>();
    for (const grant of grants) {
        candidateById.set(grant.resourceId, grant);
    }
    const rows = await db.session.findMany({
        where: { id: { in: [...candidateById.keys()] }, dataEncryptionKey: { not: null } },
        select: { id: true, accountId: true, tag: true, account: { select: { username: true } } },
    });
    const protectedRows = rows.filter(row => row.tag?.startsWith('specialist:') || isSpecialistServiceUsername(row.account?.username));
    const protectedIds = new Set(protectedRows.map(row => row.id));
    const viewer = protectedRows.length ? await db.account.findUnique({
        where: { id: accountId }, select: { role: true, enabled: true },
    }) : null;
    const allowed = viewer?.enabled ? await inspectableSpecialistSessions(protectedRows, accountId, viewer.role) : new Set<string>();
    const sharedIds: string[] = [];
    const grantsBySessionId = new Map<string, SharedSessionGrantEntry>();
    for (const row of rows) {
        if (protectedIds.has(row.id) && !allowed.has(row.id)) continue;
        if (isConfidentialSessionTag(row.tag)) continue;
        const grant = candidateById.get(row.id);
        if (grant && grant.ownerAccountId === row.accountId) {
            sharedIds.push(row.id);
            grantsBySessionId.set(row.id, grant);
        }
    }
    return { sharedIds, grantsBySessionId };
}

export async function sharedSessionIds(accountId: string, authKind?: string) {
    return (await loadSharedSessionGrants(accountId, authKind)).sharedIds;
}

const humanIdentity = {
    identityKind: 'human' as const, specialistId: null, badgeNumber: null,
    specialistAvatarUrl: null, ownerDisplayName: null,
};

/** Enrich only authorized rows. The session/key owner must remain the service
 * account even when the displayed name belongs to its human operator. */
async function withSessionIdentities<T extends SessionRow & { shared: boolean }>(
    rows: T[],
    viewerAccountId: string,
    authKind?: string,
    viewerRoleHint?: string | null,
) {
    const tagged = rows.some(row => row.tag?.startsWith('specialist:'));
    // Service accounts cannot sign in through the web. Ordinary personal
    // sidebar refreshes need neither the specialist store nor a profile query.
    if (!rows.length || (!tagged && authKind === 'web' && !rows.some(row => row.shared))) {
        return rows.map(row => ({ ...row, ...humanIdentity }));
    }

    const specs = specialistStore.listSpecialists();
    const byService = new Map(specs.filter(s => s.serviceAccountId).map(s => [s.serviceAccountId, s]));
    const ids = new Set<string>();
    for (const row of rows) {
        const spec = byService.get(row.accountId);
        if (spec) ids.add(spec.ownerAccountId);
        if (spec || row.shared || row.tag?.startsWith('specialist:')) ids.add(row.accountId);
    }
    if (!ids.size) return rows.map(row => ({ ...row, ...humanIdentity }));
    if (!viewerRoleHint) ids.add(viewerAccountId);
    const accounts = await db.account.findMany({
        where: { id: { in: [...ids] } },
        select: { id: true, username: true, firstName: true, lastName: true, role: true },
    });
    const viewerRole = viewerRoleHint ?? accounts.find(account => account.id === viewerAccountId)?.role ?? null;
    const canSeeAdminNotes = viewerRole === 'admin' || viewerRole === 'co_admin' || viewerRole === 'executive';
    const notes = canSeeAdminNotes ? memberPolicyStore.listAdminNotes([...ids]) : {};
    const identify = indexIdentities(accounts, notes, specs);
    const identities = new Map(accounts.map(account => [account.id, identify(account).fields]));
    const byId = new Map(specs.map(spec => [spec.id, spec]));
    return rows.map(row => {
        const fields = identities.get(row.accountId) ?? humanIdentity;
        // Legacy orders ran as the human owner. A caller-supplied tag alone
        // must never be enough to impersonate a specialist.
        if (fields.identityKind === 'human' && row.tag?.startsWith('specialist:')) {
            const run = specialistStore.getRun(row.tag.slice('specialist:'.length));
            const spec = run?.sessionId === row.id ? byId.get(run.specialistId) : null;
            if (spec?.ownerAccountId === row.accountId) {
                return { ...row, identityKind: 'specialist' as const, specialistId: spec.id,
                    badgeNumber: spec.badgeNumber, ownerDisplayName: fields.ownerDisplayName,
                    specialistAvatarUrl: spec.avatarFile ? '/v1/lmc/specialists/assets/' + encodeURIComponent(spec.avatarFile) : null };
            }
        }
        const { identityKind, specialistId, badgeNumber, specialistAvatarUrl, ownerDisplayName } = fields;
        return { ...row, identityKind, specialistId, badgeNumber, specialistAvatarUrl, ownerDisplayName };
    });
}

/** Project linkage is private independently of a shared session. */
export async function visibleSessionRows<T extends SessionRow>(
    accountId: string,
    authKind: string | undefined,
    rows: T[],
    preloadedGrants?: ReadonlyMap<string, SharedSessionGrantEntry>,
    opts?: { includeIdentity?: boolean },
) {
    let grantLookup: ReadonlyMap<string, SharedSessionGrantEntry>;
    if (preloadedGrants) {
        grantLookup = preloadedGrants;
    } else if (rows.some(row => row.accountId !== accountId)) {
        grantLookup = (await loadSharedSessionGrants(accountId, authKind)).grantsBySessionId;
    } else {
        grantLookup = new Map();
    }
    const viewer = authKind === 'web' && rows.some(row => row.tag?.startsWith('specialist:') && grantLookup.has(row.id))
        ? await db.account.findUnique({ where: { id: accountId }, select: { enabled: true, role: true } }) : null;
    const visible = rows.flatMap(row => {
        if (row.accountId === accountId) return [{ ...row, ownerAccountId: row.accountId, shared: false, canApproveTools: true, accessVersion: 0, accessActions: ['read', 'send', 'stop', 'approve', 'configure'] }];
        if (isConfidentialSessionTag(row.tag)) return [];
        const grant = grantLookup.get(row.id);
        if (!grant || grant.ownerAccountId !== row.accountId || !row.dataEncryptionKey) return [];
        return [{ ...row, ownerAccountId: row.accountId, dataEncryptionKey: grant.key, projectId: null, shared: true,
            canApproveTools: row.tag?.startsWith('specialist:')
                ? viewer?.enabled === true && specialistToolApprover(row, accountId, viewer.role)
                : grant.actions.includes('approve'), accessVersion: grant.version, accessActions: grant.actions }];
    });
    if (opts?.includeIdentity === false) {
        return visible.map(row => ({ ...row, ...humanIdentity }));
    }
    return withSessionIdentities(visible, accountId, authKind, viewer?.enabled ? viewer.role : null);
}

export async function readableSession(
    accountId: string,
    sessionId: string,
    authKind?: string,
    opts?: { includeIdentity?: boolean },
) {
    const row = await db.session.findUnique({ where: { id: sessionId } });
    if (!row) return null;
    return (await visibleSessionRows(accountId, authKind, [row], undefined, { includeIdentity: opts?.includeIdentity === true }))[0] ?? null;
}

type VisibleSession = NonNullable<Awaited<ReturnType<typeof readableSession>>>;

export function sessionListResponse(v: VisibleSession) {
    return { id: v.id, seq: v.seq, createdAt: v.createdAt.getTime(), updatedAt: v.updatedAt.getTime(),
        active: v.active, activeAt: v.lastActiveAt.getTime(), metadata: v.metadata, metadataVersion: v.metadataVersion,
        agentState: v.agentState, agentStateVersion: v.agentStateVersion,
        dataEncryptionKey: v.dataEncryptionKey ? Buffer.from(v.dataEncryptionKey).toString('base64') : null,
        identityKind: v.identityKind, specialistId: v.specialistId, badgeNumber: v.badgeNumber,
        specialistAvatarUrl: v.specialistAvatarUrl, ownerDisplayName: v.ownerDisplayName,
        projectId: v.projectId, ownerAccountId: v.ownerAccountId, shared: v.shared, accessVersion: v.accessVersion, accessActions: v.accessActions, canApproveTools: v.canApproveTools };
}

export function sessionResponse(v: VisibleSession) {
    return { ...sessionListResponse(v), lastMessage: null };
}
