import { openSavedFile } from '@/components/SavedFileDialog';
import { getAdminSharingOverviewSnapshot } from '@/sync/adminSharingOverview';
import type { SpecialistDeliverable } from '@/sync/apiSpecialists';
import { storage } from '@/sync/storage';
import { t } from '@/text';
import { currentSavedFileId } from '@/utils/lmc/savedFileLink';
import { isSafeExternalUrl, openExternalUrl } from '@/utils/openExternalUrl';
import { showToast } from '../Toast';

export const deliverableIcon = (kind: SpecialistDeliverable['kind']) => (kind === 'resource_hub' ? 'cloud-done-outline' : kind === 'file' ? 'document-outline' : 'link-outline');

/** A run's chat belongs to the account that owns the machine, so not everyone who sees the run has it. */
export function openRunSession(sessionId: string, open: (sessionId: string) => void): void {
    if (storage.getState().sessions[sessionId]) open(sessionId);
    else showToast(t('lmc.specialists.sessionHidden'), 'info');
}

/** The link was written by a model: only saved files, chats of this workbench and plain web pages open. */
export function openDeliverable(item: Pick<SpecialistDeliverable, 'url' | 'kind'>, openSession: (sessionId: string) => void): void {
    const url = item.url.trim();
    const savedFileId = currentSavedFileId(url);
    if (savedFileId) { openSavedFile(savedFileId); return; }
    const sessionId = /^\/session\/([A-Za-z0-9_-]{1,191})\/?$/.exec(url)?.[1];
    if (sessionId) { openRunSession(sessionId, openSession); return; }
    if (!/^https?:/i.test(url) || !isSafeExternalUrl(url)) { showToast(t('lmc.specialists.badLink'), 'error'); return; }
    if (item.kind === 'resource_hub' && getAdminSharingOverviewSnapshot().resourceHub) {
        void import('../resourceHub/resourceHubController').then((m) => m.openHubResource(url)).catch(() => openExternalUrl(url));
        return;
    }
    void openExternalUrl(url);
}
