import React from 'react';
import { useWindowDimensions, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Modal } from '@/modal';
import { LeaderboardPanel } from '@/components/usage/LeaderboardPanel';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { UtilityDialog } from './UtilityDialog';
import { honorCopy } from './honors/honorCopy';
import { LazyCommunityFeaturesPane } from './settings/lazySettingsPanes';
import { refreshMyHonors } from '@/sync/useMemberHonors';
import { uiDialog } from '@/components/ui/tokens';
import { t } from '@/text';

let activeLeaderboardModalId: string | null = null;

/** The community pane, member side only: admin settings stay under Settings. */
const CommunityPane = LazyCommunityFeaturesPane as React.ComponentType<{ initialTab: 'shop' | 'wardrobe'; showAdminTab: boolean }>;

export function LeaderboardDialog({ onClose }: { onClose?: () => void }) {
    const { theme } = useUnistyles();
    const [view, setView] = React.useState<'leaderboard' | 'shop' | 'wardrobe'>('leaderboard');
    const handleClose = React.useCallback(() => {
        activeLeaderboardModalId = null;
        onClose?.();
    }, [onClose]);

    React.useEffect(() => () => {
        activeLeaderboardModalId = null;
    }, []);

    // The balance on the ladder's shop entry must not go stale, so each switch reads it again.
    React.useEffect(() => { void refreshMyHonors(); }, [view]);

    const inShop = view !== 'leaderboard';
    // A phone header cannot hold the title beside the long label.
    const compact = useWindowDimensions().width < 520;
    const copy = honorCopy();

    return (
        <UtilityDialog
            title={inShop ? copy.shopDialogTitle : t('lmc.leaderboard.tab')}
            onClose={handleClose}
            maxWidth={uiDialog.workspaceWidth}
            testID="leaderboard-dialog"
            headerRight={inShop ? (
                <Pressable
                    testID="leaderboard-back"
                    accessibilityRole="button"
                    accessibilityLabel={copy.backToLeaderboard}
                    onPress={() => setView('leaderboard')}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 4, height: 32, paddingLeft: 8, paddingRight: 12, borderRadius: 16, borderWidth: 1, borderColor: theme.colors.divider }}
                >
                    <Ionicons name="chevron-back" size={14} color={theme.colors.textSecondary} />
                    <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>{compact ? copy.backShort : copy.backToLeaderboard}</Text>
                </Pressable>
            ) : null}
        >
            {/* The panel owns its scrolling and stays mounted behind the shop, so period, board and position survive. */}
            <View style={{ flex: 1, minHeight: 0, display: inShop ? 'none' : 'flex' }}>
                <LeaderboardPanel layout="dialog" onOpenCommunity={setView} />
            </View>
            {view !== 'leaderboard' ? <CommunityPane initialTab={view} showAdminTab={false} /> : null}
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
