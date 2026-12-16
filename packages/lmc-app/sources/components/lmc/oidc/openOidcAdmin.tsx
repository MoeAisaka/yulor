import * as React from 'react';
import { UtilityDialog } from '@/components/lmc/UtilityDialog';
import { Modal } from '@/modal';
import { currentOidcCopy } from '@/sync/apiOidc';
import { OidcAdminPanel } from './OidcAdminPanel';

/** Standalone dialog for the admin panel when settings are not embedded (phone/legacy routes). */
function OidcAdminDialog({ onClose }: { onClose?: () => void }) {
    return (
        <UtilityDialog title={currentOidcCopy().admin.title} onClose={onClose} maxWidth={640} testID="oidc-admin-dialog">
            <OidcAdminPanel />
        </UtilityDialog>
    );
}

export const openOidcAdmin = () => Modal.show({ component: OidcAdminDialog, props: {}, blurBackdrop: true });
