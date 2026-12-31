import { useFileResourceHubPublication } from '@/sync/apiResourceHub';
import { t } from '@/text';
import { copyHubResourceUrl, openHubResourceInNewTab, openResourceHubForFile, useResourceHubEnabled } from './resourceHubController';
import { isHubHtmlFile } from './resourceHubExtract';
import type { SavedFileHubAction } from './useSavedFileHubAction';

/** Null for anything but a page of one of the person's own chats. */
export function useSavedFileHubAction(file: { id: string; name: string; size: number; sessionId?: string; messageId?: string }): SavedFileHubAction | null {
    const { id, name, size, sessionId, messageId } = file;
    const connected = useResourceHubEnabled(sessionId);
    const offered = connected && isHubHtmlFile(name, size);
    const publication = useFileResourceHubPublication(sessionId, id, name, offered);
    const published = publication !== null;
    if (!offered || !sessionId) return null;
    const resourceUrl = publication?.resourceUrl || undefined;
    return {
        published,
        label: published ? t('lmc.resourceHub.actionUpdate') : t('lmc.resourceHub.action'),
        open: () => openResourceHubForFile({ sessionId, messageId, id, name, size }),
        ...(resourceUrl ? {
            resourceUrl,
            openInHub: () => { void openHubResourceInNewTab(resourceUrl); },
            copyHubLink: () => { void copyHubResourceUrl(resourceUrl); },
        } : {}),
    };
}
