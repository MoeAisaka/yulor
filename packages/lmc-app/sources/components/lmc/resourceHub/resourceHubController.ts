import { Platform } from 'react-native';
import { router } from 'expo-router';
import { Modal } from '@/modal';
import { storage } from '@/sync/storage';
import { launchResourceHubSso, loadResourceHubConfig, readSessionResourceHubPublications, setResourceHubAutoSync, type ResourceHubPublication } from '@/sync/apiResourceHub';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { t } from '@/text';
import { stripInlineComposerPrediction } from 'lmc-wire';
import { buildAgentTurnCopyTextByMessageId } from '@/utils/agentTurnCopy';
import { isTauri } from '@/utils/isTauri';
import { openExternalUrl } from '@/utils/openExternalUrl';
import { openDingtalkForwardForMessage } from '../dingtalk/dingtalkForwardController';
import { showToast } from '../Toast';
import { ResourceHubPublishDialog } from './ResourceHubPublishDialog';
import { hubResourceIdOf } from './native/hubModel';
import { extractHubTargets, htmlTarget, newestSameNameFile, replyIdFor, savedFilesForReply, type HubTarget } from './resourceHubExtract';
import { forwardTextOf, hubFailure, publicationForTarget, targetOfPublication, type HubDialogRequest } from './resourceHubModel';

/** The server lets people publish from their own chats only, so a shared one offers nothing. */
export function useResourceHubEnabled(sessionId: string | undefined): boolean {
    const connected = useCurrentLmcAccount().resourceHub === true;
    const own = storage((state) => Boolean(sessionId) && !state.sessions[sessionId!]?.shared);
    return Platform.OS === 'web' && connected && own;
}

let openId: string | null = null;

/** One dialog for the whole app; a second request replaces the first. */
export function openResourceHubDialog(request: HubDialogRequest): void {
    if (Platform.OS !== 'web') return;
    if (openId) Modal.hide(openId);
    openId = Modal.show({ component: ResourceHubPublishDialog, props: { request }, blurBackdrop: true, animateExit: true });
}

const messagesOf = (sessionId: string) => storage.getState().sessionMessages[sessionId]?.messages ?? [];
const titleOf = (sessionId: string) => {
    const session = storage.getState().sessions[sessionId];
    return session?.customName ?? session?.metadata?.summary?.text ?? undefined;
};

export function hubTargetsOf(sessionId: string, messageId: string, text: string): HubTarget[] {
    return extractHubTargets(text, savedFilesForReply(messagesOf(sessionId), messageId, text));
}

function replyText(sessionId: string, messageId: string): string {
    const messages = messagesOf(sessionId);
    const message = messages.find((item) => item.id === messageId);
    return buildAgentTurnCopyTextByMessageId(messages, { currentTurnComplete: true }).get(messageId)
        ?? (message?.kind === 'agent-text' ? stripInlineComposerPrediction(message.text) : '');
}

export function openResourceHubForMessage(sessionId: string, messageId: string, text?: string): void {
    const markdown = text || replyText(sessionId, messageId);
    const targets = hubTargetsOf(sessionId, messageId, markdown);
    const publications = readSessionResourceHubPublications(sessionId);
    const published = targets.find((target) => publicationForTarget(target, publications));
    // Taken over from an entry with another name or address: the reply itself remembers it.
    const own = published ? undefined : publications.find((pub) => pub.messageId === messageId);
    if (own) return openResourceHubUpdate(own);
    openResourceHubDialog({ sessionId, messageId, markdown, targets, chatTitle: titleOf(sessionId), ...(published ? { initialKey: published.key } : {}) });
}

/** From a file card. A card on its own belongs to the reply that closes its turn. */
export function openResourceHubForFile(input: { sessionId: string; messageId?: string; id: string; name: string; size: number }): void {
    const { sessionId } = input;
    const messageId = replyIdFor(messagesOf(sessionId), input.messageId ?? '') || input.id;
    const markdown = replyText(sessionId, messageId);
    const file = htmlTarget(input);
    const target = hubTargetsOf(sessionId, messageId, markdown).find((item) => item.key === file.key) ?? file;
    openResourceHubDialog({ sessionId, messageId, markdown, targets: [target], chatTitle: titleOf(sessionId) });
}

/** From a receipt: this entry, with the newest page of the same name that the chat has made. */
export function openResourceHubUpdate(publication: ResourceHubPublication): void {
    const { sessionId, messageId } = publication;
    const markdown = replyText(sessionId, messageId);
    const newest = publication.kind === 'hosted_html' && publication.filename ? newestSameNameFile(messagesOf(sessionId), publication.filename) : null;
    const targets = new Map<string, HubTarget>();
    if (newest && newest.id !== publication.sourceAssetId) targets.set(`file:${newest.id.toLowerCase()}`, { ...htmlTarget(newest), newer: true });
    const inReply = hubTargetsOf(sessionId, messageId, markdown).filter((target) => target.kind === publication.kind);
    const own = targetOfPublication(publication);
    // The reply knows the file's size and the link's label; the publication may not.
    if (own) targets.set(own.key, inReply.find((target) => target.key === own.key) ?? own);
    for (const target of inReply) if (!targets.has(target.key)) targets.set(target.key, target);
    openResourceHubDialog({ sessionId, messageId, markdown, targets: [...targets.values()], publication, chatTitle: titleOf(sessionId) });
}

const isWebUrl = (value: unknown): value is string => typeof value === 'string' && /^https?:\/\//i.test(value);

/** The hub's own front page: this app's, or the one the team already runs elsewhere. */
export async function openResourceCenter(native: boolean): Promise<void> {
    if (native) { router.navigate('/resources'); return; }
    await loadResourceHubConfig().then((config) => openHubResource(config.webUrl), () => showToast(t('lmc.resourceHub.openFailed'), 'error'));
}

/** Canonical shareable URL for a resource hub entry (resolves app-relative `/resources/<id>` against current origin). */
export function canonicalHubResourceUrl(resourceUrl: string): string {
    const raw = resourceUrl.trim();
    if (!raw) return '';
    if (/^https?:\/\//i.test(raw)) return raw;
    if (raw.startsWith('/') && typeof window !== 'undefined' && window.location?.origin) {
        return `${window.location.origin}${raw}`;
    }
    return raw;
}

/** Always opens a resource hub entry in a new browser tab on Web (falling back gracefully elsewhere). */
export async function openHubResourceInNewTab(resourceUrl: string): Promise<void> {
    const own = hubResourceIdOf(resourceUrl, typeof window !== 'undefined' ? window.location?.origin : undefined);
    if (own) {
        const absolute = canonicalHubResourceUrl(`/resources/${own}`);
        if (Platform.OS === 'web' && !isTauri() && typeof window !== 'undefined') {
            // Note: with `noopener,noreferrer`, modern browsers intentionally return `null` even when the new tab opens.
            // Never fall back to `router.push` on a null return value, or one click would trigger two navigations.
            window.open(absolute, '_blank', 'noopener,noreferrer');
            return;
        }
        router.push({ pathname: '/resources/[id]', params: { id: own } });
        return;
    }
    await openHubResource(resourceUrl);
}

/** Copies the canonical shareable resource URL to the clipboard with toast confirmation. */
export async function copyHubResourceUrl(resourceUrl: string): Promise<boolean> {
    const url = canonicalHubResourceUrl(resourceUrl);
    if (!url) {
        showToast(t('lmc.resourceHub.openFailed'), 'error');
        return false;
    }
    try {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(url);
            showToast(t('lmc.resourceHub.linkCopied'), 'success');
            return true;
        }
    } catch {
        // Fall through to execCommand fallback on Web
    }
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
        try {
            const area = document.createElement('textarea');
            area.value = url;
            area.setAttribute('readonly', 'true');
            area.style.position = 'fixed';
            area.style.opacity = '0';
            document.body.appendChild(area);
            area.select();
            const ok = document.execCommand('copy');
            document.body.removeChild(area);
            if (ok) {
                showToast(t('lmc.resourceHub.linkCopied'), 'success');
                return true;
            }
        } catch {
            // ignore
        }
    }
    showToast(t('lmc.resourceHub.copyLinkFailed'), 'error');
    return false;
}

/** Opens an entry signed in. The tab opens during the press itself, or browsers would block it. */
export async function openHubResource(resourceUrl: string): Promise<void> {
    const own = hubResourceIdOf(resourceUrl, typeof window !== 'undefined' ? window.location?.origin : undefined);
    if (own) {
        router.push({ pathname: '/resources/[id]', params: { id: own } });
        return;
    }
    const tab = Platform.OS === 'web' && !isTauri() && typeof window !== 'undefined' ? window.open('about:blank', '_blank') : null;
    if (tab) tab.opener = null;
    let url = isWebUrl(resourceUrl) ? resourceUrl : '';
    try {
        const launch = await launchResourceHubSso(resourceUrl);
        if (isWebUrl(launch.url)) url = launch.url;
    } catch {
        // Entries that link elsewhere have no sign-in, and the page can still ask for one itself.
    }
    if (!url) {
        tab?.close();
        showToast(t('lmc.resourceHub.openFailed'), 'error');
        return;
    }
    if (tab && !tab.closed) tab.location.replace(url);
    else await openExternalUrl(url);
}

export async function toggleHubAutoSync(publication: ResourceHubPublication): Promise<void> {
    const enabled = !publication.autoSyncEnabled;
    try {
        await setResourceHubAutoSync(publication.id, enabled);
        showToast(enabled ? t('lmc.resourceHub.autoSyncOn') : t('lmc.resourceHub.autoSyncOff'), 'success');
    } catch (error) {
        showToast(hubFailure(error), 'error');
    }
}

export function forwardHubResource(publication: ResourceHubPublication): void {
    openDingtalkForwardForMessage(publication.sessionId, publication.messageId, { excerpt: forwardTextOf(publication) });
}
