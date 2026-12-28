/** What the buttons do, each with an answer the person can see. */
import * as React from 'react';
import * as Clipboard from 'expo-clipboard';
import { Modal } from '@/modal';
import {
    deleteHubResource, downloadHubOriginal, getHubAiContext, runExecutiveAction, setExecutivePin, setHubFavorite, setHubLike,
    type ExecutiveAction, type HubResource,
} from '@/sync/apiNativeHub';
import { ResourceHubError } from '@/sync/apiResourceHub';
import { getServerUrl } from '@/sync/serverConfig';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { openExternalUrl } from '@/utils/openExternalUrl';
import type { ExecutiveAsk } from '../../briefings/useExecutiveAsk';
import { showToast } from '../../Toast';
import { hubFailure } from '../resourceHubModel';
import { composeHubAsk } from './hubModel';

export function hubActionFailure(error: unknown): string {
    if (error instanceof ResourceHubError) {
        if (error.code === 'recipient_cannot_read') return t('lmc.hub.cannotRead');
        if (error.code === 'recipient_not_found') return t('lmc.hub.recipientGone');
        if (error.code === 'download_forbidden') return t('lmc.hub.downloadClosed');
        if (error.code === 'undo_batch_expired') return t('lmc.hub.undoExpired');
        if (error.status === 404) return t('lmc.hub.gone');
        if (error.status === 403) return t('lmc.hub.notAllowed');
    }
    return hubFailure(error);
}

async function attempt(call: () => Promise<unknown>, done?: string): Promise<boolean> {
    try {
        await call();
        if (done) showToast(done, 'success');
        return true;
    } catch (error) {
        showToast(hubActionFailure(error), 'error');
        return false;
    }
}

export const hubAddress = (resource: Pick<HubResource, 'id' | 'hosted' | 'url'>): string => {
    if (!resource.hosted) return resource.url;
    const origin = typeof window !== 'undefined' && window.location?.origin?.startsWith('http') ? window.location.origin : getServerUrl();
    return `${origin}/resources/${encodeURIComponent(resource.id)}`;
};

export const toggleFavorite = (item: HubResource) => attempt(() => setHubFavorite(item.id, !item.favorite));
export const toggleLike = (item: HubResource) => attempt(() => setHubLike(item.id, !item.likedByMe));
export const toggleDeskPin = (item: HubResource) => attempt(() => setExecutivePin(item.id, !item.executivePinned), item.executivePinned ? t('lmc.hub.deskUnpinned') : t('lmc.hub.deskPinned'));
export const downloadOriginal = (item: HubResource) => attempt(() => downloadHubOriginal(item));
export const openHubLink = (item: HubResource) => openExternalUrl(item.url);
export async function copyHubAddress(item: HubResource): Promise<void> {
    await attempt(() => Clipboard.setStringAsync(hubAddress(item)), t('common.copied'));
}

const DONE: Record<ExecutiveAction, () => string> = {
    submit: () => t('lmc.hub.submitted'),
    unsubmit: () => t('lmc.hub.unsubmitted'),
    pin_global: () => t('lmc.hub.pinnedForAll'),
    unpin_global: () => t('lmc.hub.unpinnedForAll'),
    archive: () => t('lmc.hub.archivedDone'),
    unarchive: () => t('lmc.hub.restored'),
};
export const executiveAction = (item: HubResource, action: ExecutiveAction) => attempt(() => runExecutiveAction(item.id, action), DONE[action]());

export async function removeHubResource(item: HubResource): Promise<boolean> {
    const sure = await Modal.confirm(t('lmc.hub.deleteTitle', { name: item.name }), t('lmc.hub.deleteBody'), { confirmText: t('common.delete'), destructive: true });
    return sure ? attempt(() => deleteHubResource(item.id), t('lmc.hub.deleted')) : false;
}

/** Starts a private chat with what the server says about the entry. `busy` holds the entry being asked about. */
export function useHubAsk(ask: ExecutiveAsk['ask'], /** The issue it is linked from, which lets every reader of that issue ask. */ issueId?: string): { busy: string | null; askAbout: (item: HubResource, revision?: string | null) => Promise<boolean> } {
    const [busy, setBusy] = React.useState<string | null>(null);
    const running = React.useRef(false);
    const askAbout = React.useCallback(async (item: HubResource, revision?: string | null) => {
        if (running.current) return false;
        running.current = true;
        setBusy(item.id);
        try {
            const targetRev = revision?.trim() || undefined;
            const isHistoricalRev = Boolean(targetRev && targetRev !== item.editRevision);
            const context = await getHubAiContext(item.id, targetRev);
            const revKey = isHistoricalRev ? `-${targetRev!.slice(0, 12)}` : '';
            return await ask(
                composeHubAsk(context, isChineseLanguage(getCurrentLanguage()), hubAddress(item)),
                `hub-${item.id}${revKey}`,
                {
                    displayQuestion: t('lmc.quickAsk.aboutResource', { name: context.name }),
                    resourceId: item.id,
                    ...(isHistoricalRev ? { complete: true } : {}),
                    ...(issueId ? { issueId } : {}),
                },
            );
        } catch (error) {
            showToast(hubActionFailure(error), 'error');
            return false;
        } finally {
            running.current = false;
            setBusy(null);
        }
    }, [ask, issueId]);
    return { busy, askAbout };
}
