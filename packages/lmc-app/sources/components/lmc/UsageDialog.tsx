import * as React from 'react';
import { UsageAnalyticsPanel } from '@/components/usage/UsageAnalyticsPanel';
import { getAdminSharingOverviewSnapshot, useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { t } from '@/text';
import { StandalonePage, StandaloneRedirect } from './StandalonePage';
import { openStandalonePage } from './standaloneNavigation';

/** The dashboard at `/usage`. Members have none. */
export const UsagePage = React.memo(function UsagePage() {
    const account = useCurrentLmcAccount();
    if (account.loaded && account.role === 'member') return <StandaloneRedirect />;
    return (
        <StandalonePage title={t('lmc.dialogs.usage')} testID="usage-page">
            {account.loaded ? <UsageAnalyticsPanel /> : null}
        </StandalonePage>
    );
});

export function openUsage() {
    if (getAdminSharingOverviewSnapshot().accountRole === 'member') return;
    openStandalonePage('/usage');
}
