import { Modal } from '@/modal';
import { sync } from './sync';
import { sessionRenameMetadata } from './ops';
import type { Session } from './storageTypes';
import { getSessionName } from '@/utils/sessionUtils';
import { t } from '@/text';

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
        } catch {
            // Best-effort sync; local override is already persisted.
        }
    }
}
