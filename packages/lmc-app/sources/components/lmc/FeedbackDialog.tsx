import React from 'react';
import { Modal } from '@/modal';
import { FeedbackPanel } from './FeedbackPanel';
import { UtilityDialog } from './UtilityDialog';
import { uiDialog } from '@/components/ui/tokens';
import { t } from '@/text';

let activeFeedbackModalId: string | null = null;

export function FeedbackDialog({ onClose }: { onClose?: () => void }) {
    const handleClose = React.useCallback(() => {
        activeFeedbackModalId = null;
        onClose?.();
    }, [onClose]);

    React.useEffect(() => () => {
        activeFeedbackModalId = null;
    }, []);

    return (
        <UtilityDialog
            title={t('lmc.feedback.dialogTitle')}
            onClose={handleClose}
            maxWidth={uiDialog.workspaceWidth}
            testID="feedback-dialog"
        >
            {/* The panel owns its scrolling: list, detail and composer stack when narrow, split when wide. */}
            <FeedbackPanel />
        </UtilityDialog>
    );
}

export function openFeedback() {
    if (activeFeedbackModalId) {
        Modal.hide(activeFeedbackModalId);
        activeFeedbackModalId = null;
    }
    activeFeedbackModalId = Modal.show({
        component: FeedbackDialog,
        props: {},
        staticWebPresentation: true,
        animateExit: true,
    });
}
