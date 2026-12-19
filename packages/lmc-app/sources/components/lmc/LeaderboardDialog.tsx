import React from 'react';
import { Modal } from '@/modal';
import { LeaderboardPanel } from '@/components/usage/LeaderboardPanel';
import { UtilityDialog } from './UtilityDialog';
import { uiDialog } from '@/components/ui/tokens';
import { t } from '@/text';

let activeLeaderboardModalId: string | null = null;

export function LeaderboardDialog({ onClose }: { onClose?: () => void }) {
    const handleClose = React.useCallback(() => {
        activeLeaderboardModalId = null;
        onClose?.();
    }, [onClose]);

    React.useEffect(() => () => {
        activeLeaderboardModalId = null;
    }, []);

    return (
        <UtilityDialog
            title={t('lmc.leaderboard.tab')}
            onClose={handleClose}
            maxWidth={uiDialog.workspaceWidth}
            testID="leaderboard-dialog"
        >
            {/* The panel owns its scrolling: one pane when narrow, list and profile side by side when wide. */}
            <LeaderboardPanel layout="dialog" />
        </UtilityDialog>
    );
}

export function openLeaderboard() {
    if (activeLeaderboardModalId) {
        Modal.hide(activeLeaderboardModalId);
        activeLeaderboardModalId = null;
    }
    activeLeaderboardModalId = Modal.show({
        component: LeaderboardDialog,
        props: {},
        staticWebPresentation: true,
        animateExit: true,
    });
}
