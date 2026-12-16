import React from 'react';
import { View } from 'react-native';
import { Modal } from '@/modal';
import { AllFilesDiffView } from '@/components/AllFilesDiffView';
import { useGitStatusFiles } from '@/hooks/useGitStatusFiles';
import { UtilityDialog } from './UtilityDialog';
import { uiDialog } from '@/components/ui/tokens';
import { t } from '@/text';
export function SessionChangesDialog({ sessionId, onClose }: { sessionId: string; onClose?: () => void }) {
    useGitStatusFiles(sessionId);
    const [controls, setControls] = React.useState<React.ReactNode>(null);
    return <UtilityDialog title={t('lmc.dialogs.sessionChanges')} onClose={onClose} maxWidth={uiDialog.workspaceWidth} testID="session-changes-dialog">
        {controls ? <View style={{ padding: 12, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 6 }}>{controls}</View> : null}
        <AllFilesDiffView sessionId={sessionId} onHeaderRightSlotChange={setControls} onAfterSendComments={onClose} />
    </UtilityDialog>;
}
export function openSessionChanges(sessionId: string) { Modal.show({ component: SessionChangesDialog, props: { sessionId }, blurBackdrop: true }); }
