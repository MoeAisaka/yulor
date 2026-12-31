/** Which of the owner's conversations a specialist may draw its background from. */
import { storage } from '@/sync/storage';
import type { Session } from '@/sync/storageTypes';
import { isHiddenSpecialistSession } from '@/utils/lmc/specialistSessionVisibility';
import type { SpecialistForm } from './specialistsModel';

/** The owner's own open conversation: not shared by somebody else, confidential, locked, isolated or a machine's. */
export function mayBindSession(session: Session, lockedSessionIds: readonly string[]): boolean {
    const meta = session.metadata;
    return Boolean(meta) && !meta!.confidential && !session.shared && session.identityKind !== 'specialist' && !lockedSessionIds.includes(session.id)
        && !meta!.peerCollaborationIsolated && !meta!.peerCollaborationLocked && !meta!.isSideChat
        && meta!.orchestration?.role !== 'worker' && !isHiddenSpecialistSession(session);
}

/**
 * Newly chosen conversations that may no longer be linked. The dialog can stay open for long, so this reads what
 * holds at the moment of saving. What was linked before is left to the server, and removing links always works.
 */
export function unavailableContextIds(form: Pick<SpecialistForm, 'boundContextSessionIds' | 'ownerId' | 'shareTier'>, before: readonly string[], accountId: string | null | undefined): string[] {
    const added = form.boundContextSessionIds.filter((id) => !before.includes(id));
    if (added.length === 0 || form.ownerId !== accountId || form.shareTier !== 'exclusive') return added;
    const { sessions, settings } = storage.getState();
    return added.filter((id) => !sessions[id] || !mayBindSession(sessions[id], settings.lockedSessionIds ?? []));
}
