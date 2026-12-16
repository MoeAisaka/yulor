import { t } from '@/text';

/**
 * Openers for heavy dialogs reached from light screens. Importing the dialog
 * itself would pull its whole bundle into first load for a button most people
 * press rarely. If the bundle cannot be fetched the press is answered, not lost.
 */
function open(load: () => Promise<unknown>) {
    load().catch(() => {
        void import('./Toast').then((m) => m.showToast(t('lmc.menu.retryHint'), 'error')).catch(() => {});
    });
}

export const openMembers = () =>
    open(() => import('./MembersDialog').then((m) => m.openMembers()));

export const openResourceSharing = (...args: Parameters<typeof import('./ResourceSharingDialog').openResourceSharing>) =>
    open(() => import('./ResourceSharingDialog').then((m) => m.openResourceSharing(...args)));

export const openResourceSharingList = (ownerId?: string) =>
    open(() => import('./ResourceSharingDialog').then((m) => m.openResourceSharingList(ownerId)));

export const openLanSshGuide = (options?: Parameters<typeof import('./LanSshGuideDialog').openLanSshGuide>[0]) =>
    open(() => import('./LanSshGuideDialog').then((m) => m.openLanSshGuide(options)));
