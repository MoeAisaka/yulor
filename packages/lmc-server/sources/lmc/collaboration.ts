import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DigitalSpecialist, SpecialistIcon, SpecialistRun, SpecialistRunStatus } from './specialists/types';
import type { LiaisonRequestKind, LiaisonRequestRecord, LiaisonRequestStatus } from './liaison/store';
import { SAFE_BRIEFING_ASSET_NAME_RE } from './briefings/assets';
import { childSlots } from './specialists/leadPolicy';
import type { AccountRole } from './access/policy';

interface ChildWorkerRow {
    id: string;
    accountId: string;
    tag: string;
    active: boolean;
    updatedAt: Date;
}

export interface SessionCollaborationSpecialistItem {
    childWorkers?: Array<{
        sessionId: string;
        slot: number;
        active: boolean;
        updatedAt: number;
        canOpenSession: boolean;
    }>;
    specialistId: string;
    name: string;
    role: string;
    icon: SpecialistIcon;
    avatarUrl: string | null;
    serviceAccountId: string | null;
    status: SpecialistRunStatus;
    activeCount: number;
    totalRuns: number;
    latestRunId: string;
    latestTitle: string;
    progressNote: string | null;
    summary: string | null;
    error: string | null;
    specialistSessionId: string | null;
    canOpenSession: boolean;
    canApprove: boolean;
    pendingApproval: {
        id: string;
        reason: string;
        proposedAction: string;
        requestedAt: number;
    } | null;
    updatedAt: number;
}

export type SessionCollaborationColleagueStatus =
    | 'needs_approval'
    | 'active'
    | 'answered'
    | 'declined'
    | 'expired';

export interface SessionCollaborationColleagueItem {
    accountId: string;
    displayName: string;
    department: string | null;
    avatarUrl: string | null;
    direction: 'outbound' | 'inbound' | 'both';
    status: SessionCollaborationColleagueStatus;
    activeCount: number;
    requestCount: number;
    latestRequestId: string;
    latestSubject: string;
    latestKind: LiaisonRequestKind;
    updatedAt: number;
}

export interface SessionCollaborationResponse {
    sessionId: string;
    summary: {
        totalParticipants: number;
        activeCount: number;
        needsAttentionCount: number;
        specialistCount: number;
        colleagueCount: number;
    };
    specialists: SessionCollaborationSpecialistItem[];
    colleagues: SessionCollaborationColleagueItem[];
    updatedAt: number;
}

const SESSION_ID_PARAMS_SCHEMA = z.object({
    sessionId: z.string().regex(/^[\w-]{1,191}$/),
});

function specialistStatusRank(status: SpecialistRunStatus): number {
    switch (status) {
        case 'needs_approval': return 0;
        case 'running': return 1;
        case 'queued': return 2;
        case 'failed': return 3;
        case 'completed': return 4;
        case 'cancelled': return 5;
    }
}

/** Terminal outcomes share equal priority when picking one specialist's primary run so a newer completion replaces an older failure. */
function specialistPrimaryRunRank(status: SpecialistRunStatus): number {
    switch (status) {
        case 'needs_approval': return 0;
        case 'running': return 1;
        case 'queued': return 2;
        case 'failed':
        case 'completed':
        case 'cancelled':
            return 3;
    }
}

function isSpecialistStatusActive(status: SpecialistRunStatus): boolean {
    return status === 'running' || status === 'queued' || status === 'needs_approval';
}

function mapLiaisonStatus(status: LiaisonRequestStatus): SessionCollaborationColleagueStatus {
    switch (status) {
        case 'awaiting_owner_approval': return 'needs_approval';
        case 'pending_auto':
        case 'approved_for_ai':
            return 'active';
        case 'answered': return 'answered';
        case 'declined': return 'declined';
        case 'expired': return 'expired';
    }
}

function colleagueStatusRank(status: SessionCollaborationColleagueStatus): number {
    switch (status) {
        case 'needs_approval': return 0;
        case 'active': return 1;
        case 'answered': return 2;
        case 'declined': return 3;
        case 'expired': return 4;
    }
}

function colleaguePrimaryRank(status: SessionCollaborationColleagueStatus): number {
    switch (status) {
        case 'needs_approval': return 0;
        case 'active': return 1;
        case 'answered':
        case 'declined':
        case 'expired':
            return 2;
    }
}

function resolveSpecialistAvatarUrl(
    specialist: DigitalSpecialist | undefined,
    run: SpecialistRun,
): string | null {
    if (specialist?.avatarFile && SAFE_BRIEFING_ASSET_NAME_RE.test(specialist.avatarFile)) {
        return `/v1/lmc/specialists/assets/${encodeURIComponent(specialist.avatarFile)}`;
    }
    if (typeof run.specialistAvatarUrl === 'string' && run.specialistAvatarUrl.startsWith('/v1/lmc/specialists/assets/')) {
        return run.specialistAvatarUrl;
    }
    return null;
}

function clipText(raw: string | null | undefined, maxLen: number): string | null {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed) return null;
    return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 1)}…` : trimmed;
}

export interface BuildSessionCollaborationInput {
    sessionId: string;
    viewerAccountId: string;
    viewerRole: AccountRole;
    specialistsById: ReadonlyMap<string, DigitalSpecialist>;
    runsForSession: readonly SpecialistRun[];
    liaisonRequestsForSession: readonly LiaisonRequestRecord[];
    avatarUrlsByAccountId?: ReadonlyMap<string, string | null>;
    displayNamesByAccountId?: ReadonlyMap<string, string>;
    readableSpecialistSessionIds?: ReadonlySet<string>;
    childWorkersByTag?: ReadonlyMap<string, ChildWorkerRow>;
    nowMs?: number;
}

/**
 * Pure aggregation builder for the session top-bar group collaboration view.
 * Combines:
 * 1. Digital Specialists dispatched from `sessionId` (grouped by specialistId)
 * 2. Colleague AI Liaison peers exchanging messages with `sessionId` (grouped by counterparty accountId)
 */
export function buildSessionCollaborationView(
    input: BuildSessionCollaborationInput,
): SessionCollaborationResponse {
    const nowMs = input.nowMs ?? Date.now();
    const isAdmin = input.viewerRole === 'admin';

    // 1. Group specialist runs linked to this session
    const specGroups = new Map<string, SpecialistRun[]>();
    for (const run of input.runsForSession) {
        if (run.sourceSessionId !== input.sessionId) continue;
        const arr = specGroups.get(run.specialistId);
        if (arr) arr.push(run);
        else specGroups.set(run.specialistId, [run]);
    }

    const specialists: SessionCollaborationSpecialistItem[] = [];
    for (const [specialistId, runs] of specGroups.entries()) {
        // Pick the highest-priority run (needs_approval > running > queued > most recent terminal outcome)
        const sorted = [...runs].sort((a, b) => {
            const ra = specialistPrimaryRunRank(a.status);
            const rb = specialistPrimaryRunRank(b.status);
            if (ra !== rb) return ra - rb;
            return b.updatedAt - a.updatedAt;
        });
        const primary = sorted[0];
        const spec = input.specialistsById.get(specialistId);
        // Deleted roles remain in the audit ledger only.
        if (!spec) continue;
        const activeCount = runs.filter((r) => isSpecialistStatusActive(r.status)).length;
        const managesRole = isAdmin || spec.ownerAccountId === input.viewerAccountId
            || spec.approverAccountIds.includes(input.viewerAccountId);
        const canApprove = primary.status === 'needs_approval' && managesRole;
        const canViewDetails = (run: SpecialistRun) => managesRole || run.triggeredByAccountId === input.viewerAccountId
            || Boolean(run.sessionId && input.readableSpecialistSessionIds?.has(run.sessionId));
        // A grant for an older order must not reveal the primary order or its workers.
        const rawSpecSessionId = primary.sessionId ?? null;
        const canViewRunDetails = canViewDetails(primary);
        const canOpenSession = Boolean(rawSpecSessionId
            && (input.readableSpecialistSessionIds?.has(rawSpecSessionId) ?? canViewRunDetails));
        const childWorkers: NonNullable<SessionCollaborationSpecialistItem['childWorkers']> = [];
        if (canViewRunDetails && spec.serviceAccountId && input.childWorkersByTag) {
            for (const run of sorted) {
                if (!run.sessionId || !canViewDetails(run)) continue;
                for (const [slot, tag] of childSlots(run.sessionId).entries()) {
                    const child = input.childWorkersByTag.get(tag);
                    if (!child || child.accountId !== spec.serviceAccountId || child.tag !== tag) continue;
                    childWorkers.push({
                        sessionId: child.id, slot, active: child.active, updatedAt: child.updatedAt.getTime(),
                        canOpenSession: input.readableSpecialistSessionIds?.has(child.id) === true,
                    });
                }
            }
        }
        specialists.push({
            specialistId,
            ...(childWorkers.length ? { childWorkers } : {}),
            name: spec.name,
            role: spec.role,
            icon: spec.icon,
            avatarUrl: resolveSpecialistAvatarUrl(spec, primary),
            serviceAccountId: spec.serviceAccountId ?? null,
            status: primary.status,
            activeCount,
            totalRuns: runs.length,
            latestRunId: canViewRunDetails ? primary.id : '',
            latestTitle: canViewRunDetails ? (clipText(primary.inputTitle, 100) ?? primary.specialistName) : '',
            progressNote: canViewRunDetails ? clipText(primary.progressNote, 180) : null,
            summary: canViewRunDetails ? clipText(primary.summary, 220) : null,
            error: canViewRunDetails ? clipText(primary.error, 180) : null,
            specialistSessionId: canOpenSession ? rawSpecSessionId : null,
            canOpenSession,
            canApprove,
            pendingApproval: canViewRunDetails && primary.status === 'needs_approval' && primary.pendingApproval
                ? {
                    id: primary.pendingApproval.id,
                    reason: clipText(primary.pendingApproval.reason, 220) ?? '',
                    proposedAction: clipText(primary.pendingApproval.proposedAction, 220) ?? '',
                    requestedAt: primary.pendingApproval.requestedAt,
                }
                : null,
            updatedAt: Math.max(...runs.map((r) => r.updatedAt)),
        });
    }
    specialists.sort((a, b) => {
        const ra = specialistStatusRank(a.status);
        const rb = specialistStatusRank(b.status);
        if (ra !== rb) return ra - rb;
        return b.updatedAt - a.updatedAt;
    });

    // 2. Group colleague AI liaison requests touching this session
    type ColleagueAcc = {
        accountId: string;
        displayName: string;
        department: string | null;
        hasOutbound: boolean;
        hasInbound: boolean;
        requests: LiaisonRequestRecord[];
    };
    const colleagueMap = new Map<string, ColleagueAcc>();
    for (const rec of input.liaisonRequestsForSession) {
        const isOutbound = rec.fromSessionId === input.sessionId;
        const isInbound =
            rec.targetSessionId === input.sessionId
            || rec.approvedTargetSessionId === input.sessionId
            || rec.inboundClaimedBySessionId === input.sessionId
            || rec.answeredBySessionId === input.sessionId;
        if (!isOutbound && !isInbound) continue;

        if (isOutbound && rec.toAccountId !== input.viewerAccountId) {
            const existing = colleagueMap.get(rec.toAccountId);
            if (existing) {
                existing.hasOutbound = true;
                existing.requests.push(rec);
                if (!existing.department && rec.toDepartment) existing.department = rec.toDepartment;
            } else {
                colleagueMap.set(rec.toAccountId, {
                    accountId: rec.toAccountId,
                    displayName: rec.toDisplayName || rec.toAccountId.slice(0, 8),
                    department: rec.toDepartment ?? null,
                    hasOutbound: true,
                    hasInbound: false,
                    requests: [rec],
                });
            }
        }
        if (isInbound && rec.fromAccountId !== input.viewerAccountId) {
            const existing = colleagueMap.get(rec.fromAccountId);
            if (existing) {
                existing.hasInbound = true;
                if (!existing.requests.includes(rec)) existing.requests.push(rec);
                if (!existing.department && rec.fromDepartment) existing.department = rec.fromDepartment;
            } else {
                colleagueMap.set(rec.fromAccountId, {
                    accountId: rec.fromAccountId,
                    displayName: rec.fromDisplayName || rec.fromAccountId.slice(0, 8),
                    department: rec.fromDepartment ?? null,
                    hasOutbound: false,
                    hasInbound: true,
                    requests: [rec],
                });
            }
        }
    }

    const colleagues: SessionCollaborationColleagueItem[] = [];
    for (const acc of colleagueMap.values()) {
        const sorted = [...acc.requests].sort((a, b) => {
            const ra = colleaguePrimaryRank(mapLiaisonStatus(a.status));
            const rb = colleaguePrimaryRank(mapLiaisonStatus(b.status));
            if (ra !== rb) return ra - rb;
            return b.updatedAt - a.updatedAt;
        });
        const primary = sorted[0];
        const status = mapLiaisonStatus(primary.status);
        const activeCount = acc.requests.filter((r) => {
            const mapped = mapLiaisonStatus(r.status);
            return mapped === 'active' || mapped === 'needs_approval';
        }).length;
        const direction: 'outbound' | 'inbound' | 'both' =
            acc.hasOutbound && acc.hasInbound ? 'both' : acc.hasOutbound ? 'outbound' : 'inbound';
        const canViewLiaisonDetails =
            isAdmin
            || primary.fromAccountId === input.viewerAccountId
            || primary.toAccountId === input.viewerAccountId;
        colleagues.push({
            accountId: acc.accountId,
            displayName: input.displayNamesByAccountId?.get(acc.accountId)?.trim() || acc.displayName,
            department: acc.department,
            avatarUrl: input.avatarUrlsByAccountId?.get(acc.accountId) ?? null,
            direction,
            status,
            activeCount,
            requestCount: acc.requests.length,
            latestRequestId: canViewLiaisonDetails ? primary.id : '',
            latestSubject: canViewLiaisonDetails ? (clipText(primary.subject, 100) ?? '') : '',
            latestKind: primary.kind,
            updatedAt: Math.max(...acc.requests.map((r) => r.updatedAt)),
        });
    }
    colleagues.sort((a, b) => {
        const ra = colleagueStatusRank(a.status);
        const rb = colleagueStatusRank(b.status);
        if (ra !== rb) return ra - rb;
        return b.updatedAt - a.updatedAt;
    });

    const specialistActive = specialists.filter((s) => isSpecialistStatusActive(s.status)).length;
    const colleagueActive = colleagues.filter((c) => c.status === 'active' || c.status === 'needs_approval').length;
    const needsAttentionCount =
        specialists.filter((s) => s.status === 'needs_approval').length
        + colleagues.filter((c) => c.status === 'needs_approval').length;

    return {
        sessionId: input.sessionId,
        summary: {
            totalParticipants: specialists.length + colleagues.length,
            activeCount: specialistActive + colleagueActive,
            needsAttentionCount,
            specialistCount: specialists.length,
            colleagueCount: colleagues.length,
        },
        specialists,
        colleagues,
        updatedAt: nowMs,
    };
}

export interface SessionCollaborationRouteDeps {
    authenticate: (authHeader: string | undefined) => Promise<{
        accountId: string;
        role: AccountRole;
        kind: string;
        isConfidentialOrBot?: boolean;
    } | null>;
    canReadSession: (accountId: string, sessionId: string, authKind: string) => Promise<boolean>;
    listSpecialists: () => DigitalSpecialist[];
    listSpecialistRunsForSession: (sessionId: string) => SpecialistRun[];
    listLiaisonRequestsForSession: (sessionId: string) => LiaisonRequestRecord[];
    resolveAccountAvatarUrls?: (accountIds: string[]) => Promise<Map<string, string | null>>;
    resolveAccountDisplayNames?: (accountIds: string[]) => Promise<Map<string, string>>;
    listChildWorkers?: (bindings: Array<{ accountId: string; tags: string[] }>) => Promise<ChildWorkerRow[]>;
    resolveReadableSessionIds?: (accountId: string, authKind: string, sessionIds: string[]) => Promise<Set<string>>;
}

export function registerSessionCollaborationRoutes(
    app: FastifyInstance,
    deps: SessionCollaborationRouteDeps,
): void {
    app.get('/v1/lmc/sessions/:sessionId/collaboration', async (req, reply) => {
        const actor = await deps.authenticate(req.headers.authorization);
        if (!actor) {
            return reply.code(401).send({ error: 'unauthorized' });
        }
        const parsed = SESSION_ID_PARAMS_SCHEMA.safeParse(req.params ?? {});
        if (!parsed.success) {
            return reply.code(400).send({ error: 'invalid_session_id' });
        }
        const { sessionId } = parsed.data;
        const readable = await deps.canReadSession(actor.accountId, sessionId, actor.kind);
        if (!readable) {
            return reply.code(404).send({ error: 'session_not_found' });
        }
        if (actor.isConfidentialOrBot) {
            return reply.send({
                sessionId,
                summary: { totalParticipants: 0, activeCount: 0, needsAttentionCount: 0, specialistCount: 0, colleagueCount: 0 },
                specialists: [],
                colleagues: [],
                updatedAt: Date.now(),
            } satisfies SessionCollaborationResponse);
        }

        const specialistsById = new Map(deps.listSpecialists().map((s) => [s.id, s]));
        const runsForSession = deps.listSpecialistRunsForSession(sessionId)
            .filter(run => run.sourceSessionId === sessionId && specialistsById.has(run.specialistId));
        const liaisonRequestsForSession = deps.listLiaisonRequestsForSession(sessionId);

        const colleagueAccountIds = new Set<string>();
        for (const rec of liaisonRequestsForSession) {
            if (rec.fromAccountId && rec.fromAccountId !== actor.accountId) colleagueAccountIds.add(rec.fromAccountId);
            if (rec.toAccountId && rec.toAccountId !== actor.accountId) colleagueAccountIds.add(rec.toAccountId);
        }
        // Group the two exact slots for each parent under its service account.
        // A tag prefix alone is not authoritative across accounts.
        const candidateIds = new Set<string>();
        const tagsByAccount = new Map<string, string[]>();
        for (const run of runsForSession) {
            if (!run.sessionId || !/^[\w-]{1,191}$/.test(run.sessionId)) continue;
            candidateIds.add(run.sessionId);
            const accountId = specialistsById.get(run.specialistId)?.serviceAccountId;
            if (!accountId) continue;
            const tags = tagsByAccount.get(accountId) ?? [];
            tags.push(...childSlots(run.sessionId));
            tagsByAccount.set(accountId, tags);
        }
        const childWorkersByTag = new Map<string, ChildWorkerRow>();
        if (deps.listChildWorkers && tagsByAccount.size) {
            const bindings = Array.from(tagsByAccount, ([accountId, tags]) => ({ accountId, tags }));
            const children = await deps.listChildWorkers(bindings).catch(() => []);
            for (const child of children) {
                if (!tagsByAccount.get(child.accountId)?.includes(child.tag)) continue;
                childWorkersByTag.set(child.tag, child);
                candidateIds.add(child.id);
            }
        }

        const [avatarUrlsByAccountId, displayNamesByAccountId, readableSpecialistSessionIds] = await Promise.all([
            deps.resolveAccountAvatarUrls && colleagueAccountIds.size > 0
                ? deps.resolveAccountAvatarUrls(Array.from(colleagueAccountIds)).catch(() => new Map<string, string | null>())
                : Promise.resolve(new Map<string, string | null>()),
            deps.resolveAccountDisplayNames && colleagueAccountIds.size > 0
                ? deps.resolveAccountDisplayNames(Array.from(colleagueAccountIds)).catch(() => new Map<string, string>())
                : Promise.resolve(new Map<string, string>()),
            deps.resolveReadableSessionIds && candidateIds.size > 0
                ? deps.resolveReadableSessionIds(actor.accountId, actor.kind, [...candidateIds]).catch(() => new Set<string>())
                : Promise.resolve(undefined),
        ]);

        const view = buildSessionCollaborationView({
            sessionId,
            viewerAccountId: actor.accountId,
            viewerRole: actor.role,
            specialistsById,
            runsForSession,
            liaisonRequestsForSession,
            avatarUrlsByAccountId,
            displayNamesByAccountId,
            readableSpecialistSessionIds,
            childWorkersByTag,
        });
        return reply.send(view);
    });
}
