/** What the buttons do, each with an answer the person can see. */
import * as React from 'react';
import * as Clipboard from 'expo-clipboard';
import { Platform } from 'react-native';
import { Modal } from '@/modal';
import {
    createHubAppTicket, deleteHubResource, downloadHubOriginal, getHubAiContext, recordHubView, runExecutiveAction, setExecutivePin, setHubFavorite, setHubLike,
    type ExecutiveAction, type HubResource,
} from '@/sync/apiNativeHub';
import { ResourceHubError } from '@/sync/apiResourceHub';
import { getServerUrl } from '@/sync/serverConfig';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { isTauri } from '@/utils/isTauri';
import { isSafeExternalUrl, openExternalUrl } from '@/utils/openExternalUrl';
import type { ExecutiveAsk } from '../../briefings/useExecutiveAsk';
import { showToast } from '../../Toast';
import { hubFailure } from '../resourceHubModel';
import { composeHubAsk, isHubApp } from './hubModel';
import { hubEntryUrl, openHubPathInNewTab } from './hubNewTab';

export { hubEntryUrl, openHubPathInNewTab };

/** What the server says about bundles, apps and comments, for those who do not read its own words. */
const SAID: Record<string, readonly [zh: string, en: string]> = {
    apps_origin_not_configured: ['站点尚未配置独立应用域名，请联系管理员', 'This server has no separate address for apps yet. Ask an administrator to set one.'],
    invalid_bundle_token: ['项目包已过期，请重新选择 .zip 文件', 'The uploaded bundle has expired. Choose the .zip again.'],
    invalid_repo_url: ['代码仓库地址须为有效的 HTTP(S) 链接', 'The repository must be a valid http(s) address.'],
    upstream_host_blocked: ['该主机不允许作为内网应用地址', 'This host cannot be used for an internal app.'],
    upstream_port_blocked: ['该端口不允许作为内网应用地址', 'This port cannot be used for an internal app.'],
    internal_app_admin_only: ['登记或修改内网应用地址需由资源中心管理员操作', 'Registering or changing internal apps requires a Resource Hub administrator.'],
    upstream_host_not_allowed: ['该内网应用目标地址不在管理员白名单内，请联系管理员登记', 'This internal app host is not on the administrator allowlist.'],
    comments_limit_reached: ['这条资源的评论已达上限', 'This entry has reached its limit of comments.'],
};

export function hubActionFailure(error: unknown): string {
    if (error instanceof ResourceHubError) {
        const zh = isChineseLanguage(getCurrentLanguage());
        if (Object.prototype.hasOwnProperty.call(SAID, error.code)) return SAID[error.code][zh ? 0 : 1];
        if (/bundle|zip/.test(error.code)) return (zh && error.message) || (zh ? '项目包无法使用，请检查 .zip 文件' : 'This bundle cannot be used. Check the .zip file.');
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

export const hubAddress = (resource: Pick<HubResource, 'id' | 'kind' | 'hosted' | 'url'>): string => {
    if (!resource.hosted && !isHubApp(resource)) return resource.url;
    return hubEntryUrl(resource.id, { fallbackOrigin: getServerUrl() });
};

/**
 * Unified resource opener:
 * - external links -> new tab via `openExternalUrl` + view receipt
 * - hosted bundles / internal apps -> isolated origin ticket launch in a new tab
 * - hosted HTML reports -> `/resources/<id>` in a new browser tab on Web (returns `false` on native/Tauri to fall back to in-app reader)
 */
export function openHubEntryInNewTab(item: HubResource, options?: { revision?: string | null }): boolean {
    if (!item.hosted) {
        void openHubLink(item);
        return true;
    }
    return openHubPathInNewTab(hubEntryUrl(item.id, options));
}

export const toggleFavorite = (item: HubResource) => attempt(() => setHubFavorite(item.id, !item.favorite));
export const toggleLike = (item: HubResource) => attempt(() => setHubLike(item.id, !item.likedByMe));
export const toggleDeskPin = (item: HubResource) => attempt(() => setExecutivePin(item.id, !item.executivePinned), item.executivePinned ? t('lmc.hub.deskUnpinned') : t('lmc.hub.deskPinned'));
export const downloadOriginal = (item: HubResource) => attempt(() => downloadHubOriginal(item));

/** A tab opened within the press itself, since browsers block one that comes after waiting. It cannot reach back to this page. */
function waitingTab(): Window | null {
    if (Platform.OS !== 'web' || isTauri() || typeof window === 'undefined') return null;
    const tab = window.open('about:blank', '_blank');
    if (tab) tab.opener = null;
    return tab;
}

const launching = new Set<string>();
/** Enters a bundle or an intranet app on its own origin. The ticket works once, so every press asks for a new one. */
export async function launchHubApp(item: HubResource): Promise<boolean> {
    if (launching.has(item.id)) return false;
    launching.add(item.id);
    const tab = waitingTab();
    const opened = await attempt(async () => {
        const { launchUrl } = await createHubAppTicket(item.id);
        if (!isSafeExternalUrl(launchUrl) || !/^https?:/i.test(launchUrl.trim())) throw new ResourceHubError(502, 'invalid_launch_url', '');
        if (tab) tab.location.replace(launchUrl);
        else await openExternalUrl(launchUrl);
    });
    launching.delete(item.id);
    if (!opened) tab?.close();
    else void recordHubView(item.id).catch(() => {});
    return opened;
}

/** Whatever has no page of its own here: a link goes straight there, an app through its ticket. */
export const openHubLink = async (item: HubResource): Promise<void> => {
    if (isHubApp(item)) {
        await launchHubApp(item);
    } else {
        await openExternalUrl(item.url);
        if (isSafeExternalUrl(item.url)) void recordHubView(item.id).catch(() => {});
    }
};
export const openHubRepo = async (item: HubResource): Promise<void> => { if (item.repoUrl && /^https?:/i.test(item.repoUrl)) await openExternalUrl(item.repoUrl); };
/** The app's own address. It carries no ticket, so it is safe to pass on: whoever opens it signs in first. */
export async function copyHubDirectLink(item: HubResource): Promise<void> {
    const address = item.appDirectUrl;
    if (address) await attempt(() => Clipboard.setStringAsync(address), t('common.copied'));
}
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
