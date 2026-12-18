import React from 'react';
import { Platform, ScrollView } from 'react-native';
import { Modal } from '@/modal';
import { LeaderboardPanel } from '@/components/usage/LeaderboardPanel';
import { UtilityDialog } from './UtilityDialog';
import { uiDialog, uiStableGutter } from '@/components/ui/tokens';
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
            <ScrollView
                style={[{ flex: 1, minHeight: 0 }, Platform.OS === 'web' && (uiStableGutter as any)]}
                contentContainerStyle={{ padding: 20, paddingBottom: 28 }}
                showsVerticalScrollIndicator
            >
                <LeaderboardPanel />
            </ScrollView>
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
    });
}
