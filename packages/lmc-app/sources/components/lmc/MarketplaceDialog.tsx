import React from 'react';
import { Modal } from '@/modal';
import { uiDialog } from '@/components/ui/tokens';
import { t } from '@/text';
import { UtilityDialog } from './UtilityDialog';
import { LazyMarketplacePane } from './settings/lazySettingsPanes';

export interface OpenMarketplaceOptions {
    initialTab?: 'discover' | 'mcp' | 'skill' | 'workflow' | 'context';
    /** Opens this capability's details right away. */
    initialItemId?: string;
}

let activeMarketplaceModalId: string | null = null;
let activeInstance = 0;

export function MarketplaceDialog({ onClose, initialTab = 'discover', initialItemId, instance = 0 }: OpenMarketplaceOptions & {
    onClose?: () => void;
    /** Which opening this is: an old window leaving must not forget the one that replaced it. */
    instance?: number;
}) {
    const release = React.useCallback(() => {
        if (activeInstance === instance) activeMarketplaceModalId = null;
    }, [instance]);
    const handleClose = React.useCallback(() => {
        release();
        onClose?.();
    }, [onClose, release]);
    React.useEffect(() => release, [release]);

    return (
        <UtilityDialog title={t('lmc.settings.marketplace')} onClose={handleClose} maxWidth={uiDialog.workspaceWidth} testID="marketplace-dialog">
            <LazyMarketplacePane layout="dialog" initialTab={initialTab} initialItemId={initialItemId} onCloseSettings={handleClose} />
        </UtilityDialog>
    );
}

/** The store in its own wide window. Settings keeps the same pane for administration. */
export function openMarketplace(options?: OpenMarketplaceOptions) {
    if (activeMarketplaceModalId) Modal.hide(activeMarketplaceModalId);
    activeInstance += 1;
    activeMarketplaceModalId = Modal.show({
        component: MarketplaceDialog,
        props: { initialTab: options?.initialTab, initialItemId: options?.initialItemId, instance: activeInstance },
        staticWebPresentation: true,
        animateExit: true,
    });
}
