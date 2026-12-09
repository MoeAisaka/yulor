import { Modal } from '@/modal';
import { sync } from './sync';
import { sessionRenameMetadata } from './ops';
import type { Session } from './storageTypes';
import { getSessionName } from '@/utils/sessionUtils';
import { t } from '@/text';

const syncedRenameSignatures = new Map<string, string>();
let backfillRunning = false;
const MAX_BACKFILL_PER_PASS = 25;

export interface OwnedRenameBackfillItem {
    sessionId: string;
    name: string | null;
}

/**
 * Compute owned sessions whose local `sessionNameOverrides` differ from
 * `metadata.customName` (e.g. legacy renames before metadata sync or offline renames).
 */
export function collectOwnedSessionNameBackfills(
    sessions: Readonly<Record<string, Session | undefined>>,
    overrides: Readonly<Record<string, string | null | undefined>> | null | undefined,
): OwnedRenameBackfillItem[] {
    if (!overrides) return [];
    const items: OwnedRenameBackfillItem[] = [];
    for (const [sessionId, rawOverride] of Object.entries(overrides)) {
        const session = sessions[sessionId];
        if (!session || session.shared || !session.metadata) continue;
        const currentMetaCustom = typeof session.metadata.customName === 'string' && session.metadata.customName.trim()
            ? session.metadata.customName.trim()
            : null;
        if (typeof rawOverride === 'string') {
            const trimmed = rawOverride.trim();
            if (!trimmed || trimmed.length > 200) continue;
            if (currentMetaCustom !== trimmed) {
                items.push({ sessionId, name: trimmed });
            }
        } else if (rawOverride === null && currentMetaCustom !== null) {
            items.push({ sessionId, name: null });
        }
    }
    return items;
}

/**
 * Quietly backfill owned sessions' custom names into encrypted `session.metadata.customName`
 * so admins and collaborators viewing shared sessions see both legacy and offline renames.
 */
export async function syncOwnedSessionNameOverrides(
    sessions: Readonly<Record<string, Session | undefined>>,
    overrides: Readonly<Record<string, string | null | undefined>> | null | undefined,
): Promise<number> {
    if (backfillRunning) return 0;
    const pending = collectOwnedSessionNameBackfills(sessions, overrides).filter((item) => {
        const sig = item.name === null ? '__CLEAR__' : item.name;
        return syncedRenameSignatures.get(item.sessionId) !== sig;
    });
    if (pending.length === 0) return 0;
    backfillRunning = true;
    let syncedCount = 0;
    try {
        for (const item of pending.slice(0, MAX_BACKFILL_PER_PASS)) {
            const sig = item.name === null ? '__CLEAR__' : item.name;
            try {
                await sessionRenameMetadata(item.sessionId, item.name);
                syncedRenameSignatures.set(item.sessionId, sig);
                syncedCount += 1;
            } catch {
                // Best-effort; retry automatically on the next settings/session sync pass.
            }
        }
    } finally {
        backfillRunning = false;
    }
    return syncedCount;
}

export function resetOwnedSessionNameBackfillStateForTesting(): void {
    syncedRenameSignatures.clear();
    backfillRunning = false;
}

export async function promptSessionRename(session: Session): Promise<void> {
    const value = await Modal.prompt(t('localFeatures.renameSession'), t('localFeatures.renameHint'), {
        defaultValue: getSessionName(session), placeholder: t('localFeatures.namePlaceholder'), confirmText: t('common.save'),
    });
    if (value === null || value === undefined) return;
    const name = value.trim();
    if (!name || name.length > 200) {
        Modal.alert(t('common.error'), t('localFeatures.invalidName'));
        return;
    }
    sync.applySettings({ sessionNameOverrides: { [session.id]: name } });
    // Sync the canonical title into session metadata for owned sessions so
    // admins and collaborators viewing this shared session see the rename in real time.
    if (!session.shared) {
        try {
            await sessionRenameMetadata(session.id, name);
            syncedRenameSignatures.set(session.id, name);
        } catch {
            // Best-effort sync; local override is already persisted and will backfill on reconnect.
        }
    }
}

export async function resetSessionCustomName(session: Session): Promise<void> {
    sync.applySettings({ sessionNameOverrides: { [session.id]: null } });
    if (!session.shared) {
        try {
            await sessionRenameMetadata(session.id, null);
            syncedRenameSignatures.set(session.id, '__CLEAR__');
        } catch {
            // Best-effort sync; local override reset is already persisted.
        }
    }
}
