import { useFileResourceHubPublication } from '@/sync/apiResourceHub';
import { t } from '@/text';
import { openResourceHubForFile, useResourceHubEnabled } from './resourceHubController';
import { isHubHtmlFile } from './resourceHubExtract';
import type { SavedFileHubAction } from './useSavedFileHubAction';

/** Null for anything but a page of one of the person's own chats. */
export function useSavedFileHubAction(file: { id: string; name: string; size: number; sessionId?: string; messageId?: string }): SavedFileHubAction | null {
    const { id, name, size, sessionId, messageId } = file;
    const connected = useResourceHubEnabled(sessionId);
    const offered = connected && isHubHtmlFile(name, size);
    const published = useFileResourceHubPublication(sessionId, id, name, offered) !== null;
    if (!offered || !sessionId) return null;
    return {
        published,
        label: published ? t('lmc.resourceHub.actionUpdate') : t('lmc.resourceHub.action'),
        open: () => openResourceHubForFile({ sessionId, messageId, id, name, size }),
    };
}
