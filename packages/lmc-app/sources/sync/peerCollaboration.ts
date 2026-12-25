import { sessionUpdateMetadata } from './ops';
import type { Session } from './storageTypes';
import type { Settings } from './settings';

const MAX_EXCLUDED_SESSION_IDS = 64;

export type OutboundPeerMeta = {
    peerAwareness: boolean;
    peerExcludedSessionIds?: string[];
};

/**
 * True when a session must stay bidirectionally invisible to cross-session peer awareness:
 * either explicitly marked isolated in encrypted session metadata, or hidden behind the locked-chats PIN gate.
 */
export function isSessionPeerIsolated(
    session: Pick<Session, 'id' | 'metadata'> | null | undefined,
    lockedSessionIds: readonly string[] = [],
): boolean {
    if (!session) return false;
    if (session.metadata?.peerCollaborationIsolated === true) return true;
    if (session.metadata?.peerCollaborationLocked === true) return true;
    return lockedSessionIds.includes(session.id);
}

/** True when a session is eligible for the per-session private isolation toggle in session menus. */
export function canToggleSessionPeerIsolation(
    session: Pick<Session, 'shared' | 'metadata'> | null | undefined,
): boolean {
    if (!session || session.shared) return false;
    if (session.metadata?.orchestration?.role === 'worker') return false;
    if (session.metadata?.isSideChat === true) return false;
    return true;
}

/** Persists or clears `metadata.peerCollaborationIsolated` in encrypted session metadata. */
export async function setSessionPeerCollaborationIsolated(
    sessionId: string,
    isolated: boolean,
): Promise<void> {
    await sessionUpdateMetadata(sessionId, (metadata) => {
        const next = { ...metadata };
        if (isolated) {
            next.peerCollaborationIsolated = true;
        } else {
            delete next.peerCollaborationIsolated;
        }
        return next;
    });
    if (isolated) {
        void import('./apiLiaison').then((m) => m.revokeLiaisonDigest(sessionId)).catch(() => {});
    }
}

/**
 * Mirrors PIN-lock state into encrypted session metadata so the running CLI agent publishes
 * `isolated: true` to the directory immediately without disturbing explicit `peerCollaborationIsolated`.
 */
export async function setSessionPeerCollaborationLocked(
    sessionId: string,
    locked: boolean,
): Promise<void> {
    await sessionUpdateMetadata(sessionId, (metadata) => {
        const next = { ...metadata };
        if (locked) {
            next.peerCollaborationLocked = true;
        } else {
            delete next.peerCollaborationLocked;
        }
        return next;
    });
    if (locked) {
        void import('./apiLiaison').then((m) => m.revokeLiaisonDigest(sessionId)).catch(() => {});
    }
}

const mirroredLockOps = new Set<string>();

/**
 * Reconciles `settings.lockedSessionIds` into `metadata.peerCollaborationLocked` for loaded own
 * sessions (including chats locked before this feature shipped) without touching explicit isolation.
 * Only invoke after server settings have hydrated so empty initial defaults never clear lock flags.
 */
export async function syncLockedSessionPeerIsolation(
    sessions: Readonly<Record<string, Pick<Session, 'id' | 'shared' | 'metadata'>>>,
    lockedSessionIds: readonly string[] | undefined,
    opsSet: Set<string> = mirroredLockOps,
): Promise<number> {
    const lockedSet = new Set(
        Array.isArray(lockedSessionIds)
            ? lockedSessionIds.map((id) => (typeof id === 'string' ? id.trim() : '')).filter(Boolean)
            : [],
    );
    const pending: Array<{ sessionId: string; locked: boolean; opKey: string }> = [];
    for (const session of Object.values(sessions)) {
        if (!session || session.shared || !session.metadata) continue;
        const shouldLock = lockedSet.has(session.id);
        const currentlyLocked = session.metadata.peerCollaborationLocked === true;
        if (shouldLock === currentlyLocked) continue;
        const opKey = `${shouldLock ? 'lock' : 'unlock'}:${session.id}`;
        if (opsSet.has(opKey)) continue;
        opsSet.add(opKey);
        opsSet.delete(`${shouldLock ? 'unlock' : 'lock'}:${session.id}`);
        pending.push({ sessionId: session.id, locked: shouldLock, opKey });
    }
    let updated = 0;
    for (const item of pending) {
        try {
            await setSessionPeerCollaborationLocked(item.sessionId, item.locked);
            updated += 1;
        } catch {
            opsSet.delete(item.opKey);
        }
    }
    return updated;
}

/**
 * Computes outbound per-message peer awareness hints for the Agent CLI without touching `appendSystemPrompt`
 * (keeping Claude/Codex/Antigravity prompt caches and running processes intact).
 */
export function resolveOutboundPeerMeta(
    session: Pick<Session, 'id' | 'shared' | 'metadata'> | null | undefined,
    settings: Pick<Settings, 'peerSessionAwareness' | 'lockedSessionIds'>,
): OutboundPeerMeta {
    const locked = Array.isArray(settings.lockedSessionIds) ? settings.lockedSessionIds : [];
    if (
        settings.peerSessionAwareness === false
        || !session
        || session.shared === true
        || session.metadata?.isSideChat === true
        || session.metadata?.orchestration?.role === 'worker'
        || isSessionPeerIsolated(session, locked)
    ) {
        return { peerAwareness: false };
    }
    const excluded: string[] = [];
    const seen = new Set<string>([session.id]);
    for (const rawId of locked) {
        const id = typeof rawId === 'string' ? rawId.trim() : '';
        if (!id || seen.has(id)) continue;
        seen.add(id);
        excluded.push(id);
        if (excluded.length >= MAX_EXCLUDED_SESSION_IDS) break;
    }
    return excluded.length > 0
        ? { peerAwareness: true, peerExcludedSessionIds: excluded }
        : { peerAwareness: true };
}
