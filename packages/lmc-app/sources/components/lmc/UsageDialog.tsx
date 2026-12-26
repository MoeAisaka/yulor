import React from 'react';
import { Modal } from '@/modal';
import { UsageAnalyticsPanel } from '@/components/usage/UsageAnalyticsPanel';
import { getAdminSharingOverviewSnapshot } from '@/sync/adminSharingOverview';
import { UtilityDialog } from './UtilityDialog';
import { uiDialog } from '@/components/ui/tokens';
import { t } from '@/text';

let activeUsageModalId: string | null = null;

export function UsageDialog({ onClose }: { onClose?: () => void }) {
    const handleClose = React.useCallback(() => { onClose?.(); }, [onClose]);

    if (getAdminSharingOverviewSnapshot().accountRole === 'member') {
        return null;
    }

    return (
        <UtilityDialog title={t('lmc.dialogs.usage')} onClose={handleClose} maxWidth={uiDialog.workspaceWidth} testID="usage-dialog">
            <UsageAnalyticsPanel onClose={handleClose} />
        </UtilityDialog>
    );
}

export function openUsage() {
    if (getAdminSharingOverviewSnapshot().accountRole === 'member') {
        return;
    }
    // Hiding one that is already closed does nothing. The id is never cleared by the dialog itself:
    // the old one unmounts after the new one has its id.
    if (activeUsageModalId) Modal.hide(activeUsageModalId);
    activeUsageModalId = Modal.show({
        component: UsageDialog,
        props: {},
        staticWebPresentation: true,
    });
}
