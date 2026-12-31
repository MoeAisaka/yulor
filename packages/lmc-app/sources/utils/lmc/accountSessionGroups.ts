import type { Session } from '@/sync/storageTypes';
import { isSpecialistIdentity, matchesIdentity, specialistTag, type AccountIdentityFields, type IdentityFilter } from './accountIdentity';
import { compareSessionCreation, compareStableIds } from '@/sync/sessionOrder';
import { collectArchivedSessions, isArchivedForList, sessionNeedsReply } from './deviceEngineGroups';
import { splitHubGroups, type LmcHubGroup } from './hubGroups';
import { isHiddenPrewarmedQuickAskSession } from './quickAskVisibility';
import { isSpecialistSessionOutOfView } from './specialistSessionVisibility';

export interface SessionShareGrant {
    accountId: string;
    actions: string[];
}

export type SessionShareLabel =
    | { kind: 'outbound-collab' }
    | { kind: 'outbound-readonly' }
    | { kind: 'outbound-flat'; targetName: string; collaborative: boolean }
    | { kind: 'outbound-multi'; count: number; grouped: boolean }
    | { kind: 'member-device-readonly' }
    | { kind: 'member-device-collab' }
    | { kind: 'inbound-collab' }
    | { kind: 'inbound-readonly' }
    | { kind: 'inbound-from'; ownerName: string; collaborative: boolean };

export interface LmcAccountSessionGroup extends AccountIdentityFields {
    accountId: string;
    accountName: string;
    hubs: LmcHubGroup[];
    sessions: Session[];
    archived: Session[];
    totalCount: number;
    attentionCount: number;
}

export interface LmcMultiSharedGroup {
    hubs: LmcHubGroup[];
    sessions: Session[];
    archived: Session[];
    totalCount: number;
    attentionCount: number;
}

export interface PartitionSessionsByAccountInput {
    sessions: Session[];
    isAdmin: boolean;
    groupByAccount: boolean;
    currentAccountId: string | null;
    outboundGrantsBySessionId: Record<string, SessionShareGrant[] | undefined>;
    memberNameById: Record<string, string | undefined>;
    unknownAccountLabel: string;
    /** Administrators and executives see the digital staff's sessions beside people's; for everyone else they stay out of the way. */
    showSpecialists?: boolean;
    /** Names of the digital staff by specialist id. */
    specialistNameById?: Record<string, string | undefined>;
    hubOrder?: readonly string[] | null;
    isArchived?: (session: Session) => boolean;
    /** When false, all sessions stay in their Device/Engine groups and bound workers are hidden instead of splitting out a separate Hub section. */
    splitHubs?: boolean;
    /** Optional comparator for ordering active sessions within each bucket (defaults to oldest-first creation order). */
    compareSessions?: (a: Session, b: Session) => number;
}

export interface PartitionSessionsByAccountResult {
    ownHubs: LmcHubGroup[];
    ownRest: Session[];
    ownArchived: Session[];
    multiShared: LmcMultiSharedGroup | null;
    accountGroups: LmcAccountSessionGroup[];
    shareLabelBySessionId: Record<string, SessionShareLabel>;
}

const UNKNOWN_ACCOUNT_ID = '__lmc_unknown_account__';

function resolveMemberName(
    accountId: string | null | undefined,
    memberNameById: Record<string, string | undefined>,
    unknownLabel: string,
): string {
    if (!accountId || accountId === UNKNOWN_ACCOUNT_ID) return unknownLabel;
    const found = memberNameById[accountId]?.trim();
    if (found) return found;
    return accountId.length > 14 ? `${accountId.slice(0, 6)}…${accountId.slice(-4)}` : accountId;
}

/** Apart from the account it runs under, which may still be a person's on older hosts. */
const specialistGroupId = (session: Session) => `specialist:${session.specialistId || session.ownerAccountId || UNKNOWN_ACCOUNT_ID}`;

/** What the server said about whose sessions these are, from the first one that says it. */
function groupIdentity(sessions: Session[]): AccountIdentityFields {
    const said = <K extends keyof AccountIdentityFields>(key: K) => sessions.find((session) => session[key] !== undefined && session[key] !== null)?.[key] as AccountIdentityFields[K];
    if (!sessions.some(isSpecialistIdentity)) return {};
    return { identityKind: 'specialist', specialistId: said('specialistId') ?? null, badgeNumber: said('badgeNumber') ?? null, specialistAvatarUrl: said('specialistAvatarUrl') ?? null, ownerDisplayName: said('ownerDisplayName') ?? null };
}

function groupName(accountId: string, identity: AccountIdentityFields, sessions: Session[], input: PartitionSessionsByAccountInput): string {
    const accountIds = sessions.map((session) => session.ownerAccountId);
    if (isSpecialistIdentity(identity)) {
        const known = input.specialistNameById?.[identity.specialistId ?? '']?.trim();
        const account = accountIds.find((id) => id && id !== input.currentAccountId && input.memberNameById[id]?.trim());
        return known || (account && input.memberNameById[account]!.trim()) || specialistTag(identity, accountId);
    }
    if (accountId !== UNKNOWN_ACCOUNT_ID && !input.memberNameById[accountId]?.trim()) {
        const said = sessions.find((session) => session.ownerAccountId === accountId && session.identityKind === 'human' && session.ownerDisplayName?.trim());
        if (said) return said.ownerDisplayName!.trim();
    }
    return resolveMemberName(accountId, input.memberNameById, input.unknownAccountLabel);
}

type BucketTarget =
    | { kind: 'own' }
    | { kind: 'multi' }
    | { kind: 'account'; accountId: string };

function classifySession(
    session: Session,
    input: PartitionSessionsByAccountInput,
): { target: BucketTarget; label?: SessionShareLabel } {
    const grouped = input.groupByAccount;

    if (grouped && isSpecialistIdentity(session)) {
        const collaborative = !session.shared || Boolean(session.accessActions?.includes('send'));
        return { target: { kind: 'account', accountId: specialistGroupId(session) }, label: collaborative ? { kind: 'inbound-collab' } : { kind: 'inbound-readonly' } };
    }

    if (session.shared) {
        const collaborative = Boolean(session.accessActions?.includes('send'));
        const ownerId = session.ownerAccountId?.trim() || UNKNOWN_ACCOUNT_ID;
        const ownerName = resolveMemberName(ownerId, input.memberNameById, input.unknownAccountLabel);
        const isSharedDeviceRun = Boolean(session.metadata?.sharedDevice);

        if (grouped) {
            return {
                target: { kind: 'account', accountId: ownerId },
                label: isSharedDeviceRun
                    ? (collaborative ? { kind: 'member-device-collab' } : { kind: 'member-device-readonly' })
                    : (collaborative ? { kind: 'inbound-collab' } : { kind: 'inbound-readonly' }),
            };
        }

        return {
            target: { kind: 'own' },
            label: { kind: 'inbound-from', ownerName, collaborative },
        };
    }

    const rawGrants = input.outboundGrantsBySessionId[session.id] ?? [];
    const recipientGrants = rawGrants.filter((g) => g.accountId && g.accountId !== input.currentAccountId);

    if (recipientGrants.length === 0) {
        return { target: { kind: 'own' } };
    }

    if (recipientGrants.length === 1) {
        const single = recipientGrants[0];
        const collaborative = single.actions.includes('send');
        if (grouped) {
            return {
                target: { kind: 'account', accountId: single.accountId },
                label: collaborative ? { kind: 'outbound-collab' } : { kind: 'outbound-readonly' },
            };
        }
        return {
            target: { kind: 'own' },
            label: {
                kind: 'outbound-flat',
                targetName: resolveMemberName(single.accountId, input.memberNameById, input.unknownAccountLabel),
                collaborative,
            },
        };
    }

    if (grouped) {
        return {
            target: { kind: 'multi' },
            label: { kind: 'outbound-multi', count: recipientGrants.length, grouped: true },
        };
    }

    return {
        target: { kind: 'own' },
        label: { kind: 'outbound-multi', count: recipientGrants.length, grouped: false },
    };
}

function countGroupSessions(hubs: LmcHubGroup[], sessions: Session[]): { totalCount: number; attentionCount: number } {
    let totalCount = sessions.length;
    let attentionCount = sessions.filter(sessionNeedsReply).length;
    for (const group of hubs) {
        totalCount += 1 + group.workers.length;
        if (sessionNeedsReply(group.hub)) attentionCount += 1;
        attentionCount += group.workers.filter(sessionNeedsReply).length;
    }
    return { totalCount, attentionCount };
}

/**
 * Partitions visible sessions across personal Hubs/Devices, an optional
 * Multi-Shared group (admin-owned sessions shared with >=2 members), and
 * per-account collapsible sections while preserving Hub-worker integrity and
 * guaranteeing zero duplicate rows.
 */
export function partitionSessionsByAccount(
    input: PartitionSessionsByAccountInput,
): PartitionSessionsByAccountResult {
    const visibleSessions = input.sessions.filter(
        (session) => !isHiddenPrewarmedQuickAskSession(session) && !isSpecialistSessionOutOfView(session, input.showSpecialists === true && input.groupByAccount),
    );
    const isArchived = input.isArchived ?? isArchivedForList;
    const compareSessions = input.compareSessions ?? compareSessionCreation;
    const shareLabelBySessionId: Record<string, SessionShareLabel> = {};
    const targetBySessionId = new Map<string, BucketTarget>();

    for (const session of visibleSessions) {
        const classified = classifySession(session, input);
        targetBySessionId.set(session.id, classified.target);
        if (classified.label) {
            shareLabelBySessionId[session.id] = classified.label;
        }
    }

    const { hubs, rest } = input.splitHubs === false
        ? { hubs: [] as LmcHubGroup[], rest: visibleSessions.filter((s) => s.metadata?.orchestration?.role !== 'worker') }
        : splitHubGroups(visibleSessions, input.hubOrder, isArchived);

    if (!input.groupByAccount) {
        return {
            ownHubs: hubs,
            ownRest: input.compareSessions ? [...rest].sort(input.compareSessions) : rest,
            ownArchived: collectArchivedSessions(visibleSessions, isArchived),
            multiShared: null,
            accountGroups: [],
            shareLabelBySessionId,
        };
    }

    const ownHubs: LmcHubGroup[] = [];
    const ownRest: Session[] = [];
    const ownArchivedRaw: Session[] = [];
    const multiHubs: LmcHubGroup[] = [];
    const multiSessions: Session[] = [];
    const multiArchivedRaw: Session[] = [];
    const accountBuckets = new Map<string, { hubs: LmcHubGroup[]; sessions: Session[]; archived: Session[] }>();

    const getBucket = (accountId: string) => {
        let bucket = accountBuckets.get(accountId);
        if (!bucket) {
            bucket = { hubs: [], sessions: [], archived: [] };
            accountBuckets.set(accountId, bucket);
        }
        return bucket;
    };

    for (const hubGroup of hubs) {
        const target = targetBySessionId.get(hubGroup.hub.id) ?? { kind: 'own' };
        if (target.kind === 'own') {
            ownHubs.push(hubGroup);
        } else if (target.kind === 'multi') {
            multiHubs.push(hubGroup);
        } else {
            getBucket(target.accountId).hubs.push(hubGroup);
        }
    }

    for (const session of rest) {
        if (session.metadata?.isSideChat && !session.shared) {
            ownRest.push(session);
            continue;
        }
        const target = targetBySessionId.get(session.id) ?? { kind: 'own' };
        if (isArchived(session)) {
            if (!session.metadata?.isSideChat) {
                if (target.kind === 'own') {
                    ownArchivedRaw.push(session);
                } else if (target.kind === 'multi') {
                    multiArchivedRaw.push(session);
                } else {
                    getBucket(target.accountId).archived.push(session);
                }
            }
            continue;
        }
        if (target.kind === 'own') {
            ownRest.push(session);
        } else if (target.kind === 'multi') {
            multiSessions.push(session);
        } else {
            getBucket(target.accountId).sessions.push(session);
        }
    }

    ownRest.sort(compareSessions);
    const ownArchived = collectArchivedSessions(ownArchivedRaw, isArchived);
    const multiArchived = collectArchivedSessions(multiArchivedRaw, isArchived);
    multiSessions.sort(compareSessions);
    const multiCounts = countGroupSessions(multiHubs, multiSessions);
    const multiShared: LmcMultiSharedGroup | null =
        (multiCounts.totalCount > 0 || multiArchived.length > 0)
            ? { hubs: multiHubs, sessions: multiSessions, archived: multiArchived, ...multiCounts }
            : null;

    const accountGroups: LmcAccountSessionGroup[] = [];
    for (const [accountId, bucket] of accountBuckets) {
        bucket.sessions.sort(compareSessions);
        const archived = collectArchivedSessions(bucket.archived, isArchived);
        const counts = countGroupSessions(bucket.hubs, bucket.sessions);
        if (counts.totalCount === 0 && archived.length === 0) continue;
        const everySession = [...bucket.hubs.map((group) => group.hub), ...bucket.sessions, ...archived];
        const identity = groupIdentity(everySession);
        accountGroups.push({
            ...identity,
            accountId,
            accountName: groupName(accountId, identity, everySession, input),
            hubs: bucket.hubs,
            sessions: bucket.sessions,
            archived,
            ...counts,
        });
    }

    accountGroups.sort((a, b) => {
        if (a.accountId === UNKNOWN_ACCOUNT_ID && b.accountId !== UNKNOWN_ACCOUNT_ID) return 1;
        if (b.accountId === UNKNOWN_ACCOUNT_ID && a.accountId !== UNKNOWN_ACCOUNT_ID) return -1;
        // People first; the staff follow as a block.
        if (isSpecialistIdentity(a) !== isSpecialistIdentity(b)) return isSpecialistIdentity(a) ? 1 : -1;
        return a.accountName.localeCompare(b.accountName, 'en') || compareStableIds(a.accountId, b.accountId);
    });

    return {
        ownHubs,
        ownRest,
        ownArchived,
        multiShared,
        accountGroups,
        shareLabelBySessionId,
    };
}

export interface LmcAccountSessionGroupsSummary {
    memberCount: number;
    humanCount: number;
    specialistCount: number;
    activeCount: number;
    archivedCount: number;
    attentionCount: number;
}

export function summarizeAccountSessionGroups(groups: readonly LmcAccountSessionGroup[]): LmcAccountSessionGroupsSummary {
    let activeCount = 0;
    let archivedCount = 0;
    let attentionCount = 0;
    for (const group of groups) {
        activeCount += group.totalCount;
        archivedCount += group.archived.length;
        attentionCount += group.attentionCount;
    }
    const specialistCount = groups.filter(isSpecialistIdentity).length;
    return {
        memberCount: groups.length,
        humanCount: groups.length - specialistCount,
        specialistCount,
        activeCount,
        archivedCount,
        attentionCount,
    };
}

export function shouldUseMemberSessionsFolder(
    isAdmin: boolean,
    groups: readonly LmcAccountSessionGroup[],
): boolean {
    // Executives get the folder once there is digital staff to tell from people.
    return groups.length > 0 && (isAdmin || groups.some(isSpecialistIdentity));
}

export function filterAccountGroupsByIdentity(groups: readonly LmcAccountSessionGroup[], filter: IdentityFilter): LmcAccountSessionGroup[] {
    return groups.filter((group) => matchesIdentity(group, filter));
}
