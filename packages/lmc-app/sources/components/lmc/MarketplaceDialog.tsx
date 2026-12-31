import * as React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { t } from '@/text';
import { idParam, knownParam } from '@/utils/lmc/standalonePages';
import { LazyMarketplacePane } from './settings/lazySettingsPanes';
import { StandalonePage, useLeaveStandalone, useStandaloneRequest } from './StandalonePage';
import { openStandalonePage } from './standaloneNavigation';

const TABS = ['discover', 'specialists', 'mcp', 'skill', 'workflow', 'context'] as const;

export interface OpenMarketplaceOptions {
    initialTab?: (typeof TABS)[number];
    /** Opens this capability's details right away. */
    initialItemId?: string;
}

/** The store at `/marketplace?tab=…&item=…`. Settings keeps the same pane for administration. */
export const MarketplacePage = React.memo(function MarketplacePage() {
    const params = useLocalSearchParams<{ tab?: string; item?: string }>();
    const tab = knownParam(params.tab, TABS) ?? 'discover';
    const item = idParam(params.item);
    const request = useStandaloneRequest('/marketplace');
    const leave = useLeaveStandalone();
    return (
        <StandalonePage title={t('lmc.settings.marketplace')} testID="marketplace-page">
            <LazyMarketplacePane key={`${request}:${tab}:${item ?? ''}`} layout="dialog" initialTab={tab} initialItemId={item} onCloseSettings={leave} />
        </StandalonePage>
    );
});

export function openMarketplace(options?: OpenMarketplaceOptions) {
    openStandalonePage('/marketplace', { tab: options?.initialTab, item: options?.initialItemId });
}
