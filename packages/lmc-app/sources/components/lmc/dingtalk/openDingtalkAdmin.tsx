import * as React from 'react';
import { UtilityDialog } from '@/components/lmc/UtilityDialog';
import { Modal } from '@/modal';
import { t } from '@/text';
import { DingtalkAdminPanel } from './DingtalkAdminPanel';

/** Standalone dialog for the admin panel when settings are not embedded (phone/legacy routes). */
function DingtalkAdminDialog({ onClose }: { onClose?: () => void }) {
    return (
        <UtilityDialog title={t('dingtalk.admin.title')} onClose={onClose} maxWidth={640} testID="dingtalk-admin-dialog">
            <DingtalkAdminPanel />
        </UtilityDialog>
    );
}

export const openDingtalkAdmin = () => Modal.show({ component: DingtalkAdminDialog, props: {}, blurBackdrop: true });
