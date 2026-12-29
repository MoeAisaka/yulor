import type { Session } from '@/sync/storageTypes';
import { isSessionArchived } from '@/sync/sessionArchive';
import { resolveSessionState } from '@/sync/sessionState';
import { getSessionActivityAt } from '@/utils/sessionActivity';
import { isSessionLocked } from './lockedChats';
import { isHiddenPrewarmedQuickAskSession } from './quickAskVisibility';
import { isHiddenSpecialistSession } from './specialistSessionVisibility';
import { resolveLmcSessionTone, type LmcSessionTone } from './sessionStatusLine';

/** The most windows the stage shows; the rest stay in the full session list. */
export const STAGE_MANAGER_SLOTS = 6;

export interface StageManagerItem {
    session: Session;
    /** Same marks as the session list: `done` is finished and not opened yet. */
    tone: LmcSessionTone;
    unread: boolean;
    active: boolean;
}

export interface StageManagerSelection {
    items: StageManagerItem[];
    /** Eligible sessions that did not get a slot. */
    overflowCount: number;
}

export interface StageManagerInput {
    sessions: readonly Session[];
    activeSessionId?: string | null;
    currentAccountId?: string | null;
    lockedSessionIds?: readonly string[];
    unreadIds?: ReadonlySet<string>;
    /** Hubs with a worker running right now: they count as working, like in the list. */
    workingHubIds?: ReadonlySet<string>;
    isArchived?: (session: Session) => boolean;
    limit?: number;
    /**
     * Ids already on screen. While the deck is open they keep their places, so a
     * status change never moves a card out from under the pointer.
     */
    keepOrder?: readonly string[] | null;
}

const EMPTY_SET: ReadonlySet<string> = new Set();

export function isStageManagerEligible(
    session: Session,
    {
        lockedSessionIds = [],
        isArchived = isSessionArchived,
        currentAccountId,
    }: Pick<StageManagerInput, 'lockedSessionIds' | 'isArchived' | 'currentAccountId'> = {},
): boolean {
    const ownerId = session.ownerAccountId?.trim();
    const currentId = currentAccountId?.trim();
    if (session.shared || (ownerId && currentId && ownerId !== currentId)) {
        return false;
    }
    return !isArchived(session)
        && !isSessionLocked(session.id, lockedSessionIds)
        && session.metadata?.orchestration?.role !== 'worker'
        && session.metadata?.isSideChat !== true
        && !isHiddenPrewarmedQuickAskSession(session)
        && !isHiddenSpecialistSession(session);
}

function toneOf(session: Session, unread: boolean, hubWorking: boolean): LmcSessionTone {
    const tone = resolveLmcSessionTone(resolveSessionState({
        agentState: session.agentState,
        thinking: session.thinking,
        isOnline: session.presence === 'online',
    }));
    if (tone === 'attention') return tone;
    if (hubWorking) return 'working';
    return tone === 'idle' && unread ? 'done' : tone;
}

function rank({ tone, unread }: StageManagerItem): number {
    if (tone === 'attention') return 0;
    if (tone === 'working') return 1;
    return unread ? 2 : 3;
}

function compareItems(a: StageManagerItem, b: StageManagerItem): number {
    return rank(a) - rank(b)
        || getSessionActivityAt(b.session) - getSessionActivityAt(a.session)
        || (a.session.id < b.session.id ? -1 : 1);
}

/**
 * Picks the sessions for the collapsed-sidebar stage: waiting for a person,
 * then working, then unread, then most recent. The open session always has a
 * slot, taking the last one when it would not have earned its own.
 */
export function selectStageManagerSessions(input: StageManagerInput): StageManagerSelection {
    const limit = Math.max(0, Math.min(STAGE_MANAGER_SLOTS, Math.floor(input.limit ?? STAGE_MANAGER_SLOTS)));
    const unreadIds = input.unreadIds ?? EMPTY_SET;
    const hubs = input.workingHubIds ?? EMPTY_SET;
    const ranked = input.sessions
        .filter((session) => isStageManagerEligible(session, input))
        .map((session): StageManagerItem => {
            const unread = unreadIds.has(session.id);
            return { session, unread, tone: toneOf(session, unread, hubs.has(session.id)), active: session.id === input.activeSessionId };
        })
        .sort(compareItems);

    const keep = input.keepOrder ?? [];
    const kept = keep.flatMap((id) => ranked.find((item) => item.session.id === id) ?? []);
    const keptIds = new Set(kept.map((item) => item.session.id));
    const ordered = kept.length > 0 ? [...kept, ...ranked.filter((item) => !keptIds.has(item.session.id))] : ranked;

    const items = ordered.slice(0, limit);
    const active = ordered.find((item) => item.active);
    if (active && limit > 0 && !items.includes(active)) items[limit - 1] = active;
    return { items, overflowCount: ranked.length - items.length };
}
