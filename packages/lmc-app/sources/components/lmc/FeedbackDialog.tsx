import React from 'react';
import { Platform } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Modal } from '@/modal';
import { openChangelog } from './ChangelogDialog';
import { CommunityPanel } from './community/CommunityPanel';
import { UtilityDialog } from './UtilityDialog';
import { lmcColors } from './lmcColors';
import { uiDialog } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

let activeFeedbackModalId: string | null = null;

export function FeedbackDialog({ onClose }: { onClose?: () => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const handleClose = React.useCallback(() => {
        activeFeedbackModalId = null;
        onClose?.();
    }, [onClose]);

    React.useEffect(() => () => {
        activeFeedbackModalId = null;
    }, []);

    const changelogButton = (
        <Pressable
            testID="feedback-open-changelog"
            accessibilityRole="button"
            accessibilityLabel={t('lmc.about.changelog')}
            tooltip={t('lmc.about.changelog')}
            onPress={() => openChangelog()}
            style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: 5,
                height: 30,
                paddingHorizontal: 10,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: pressed ? colors.rowSelected : colors.subtle,
                ...(Platform.OS === 'web' ? ({ cursor: 'pointer' } as any) : null),
            })}
        >
            <Ionicons name="newspaper-outline" size={14} color={theme.colors.textSecondary} />
            <Text
                numberOfLines={1}
                style={{
                    fontSize: 12,
                    lineHeight: 16,
                    color: theme.colors.text,
                    ...Typography.default('semiBold'),
                    ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : null),
                }}
            >
                {t('lmc.about.changelog')}
            </Text>
        </Pressable>
    );

    return (
        <UtilityDialog
            title={t('lmc.feedback.dialogTitle')}
            onClose={handleClose}
            headerRight={changelogButton}
            maxWidth={uiDialog.workspaceWidth}
            testID="feedback-dialog"
        >
            {/* Each board owns its scrolling: list, detail and composer stack when narrow, split when wide. */}
            <CommunityPanel />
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
