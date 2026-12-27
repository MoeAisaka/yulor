import React from 'react';
import { Platform } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { openChangelog } from './ChangelogDialog';
import { CommunityPanel, type CommunitySegment } from './community/CommunityPanel';
import { StandalonePage, StandaloneRedirect, useStandaloneRequest } from './StandalonePage';
import { openStandalonePage } from './standaloneNavigation';
import { lmcColors } from './lmcColors';
import { Typography } from '@/constants/Typography';
import { useCommunityFeatures } from '@/sync/useMemberHonors';
import { t } from '@/text';
import { idParam, knownParam } from '@/utils/lmc/standalonePages';

export interface OpenFeedbackOptions {
    initialSegment?: CommunitySegment;
    initialItemId?: string;
}

const SEGMENTS: readonly CommunitySegment[] = ['all', 'plaza', 'feedback', 'featured', 'mine'];

/** The community plaza with product feedback, at `/community?segment=…&item=…`. */
export const CommunityPage = React.memo(function CommunityPage() {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const params = useLocalSearchParams<{ segment?: string; item?: string }>();
    const segment = knownParam(params.segment, SEGMENTS);
    const item = idParam(params.item);
    const request = useStandaloneRequest('/community');
    const { communityPlazaEnabled, feedbackBoardEnabled } = useCommunityFeatures();
    if (!communityPlazaEnabled && !feedbackBoardEnabled) return <StandaloneRedirect />;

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
        <StandalonePage title={t('lmc.feedback.dialogTitle')} headerRight={changelogButton} testID="community-page">
            {/* Each board owns its scrolling: list, detail and composer stack when narrow, split when wide. */}
            <CommunityPanel key={`${request}:${segment ?? ''}:${item ?? ''}`} initialSegment={segment} initialItemId={item} />
        </StandalonePage>
    );
});

export function openFeedback(options?: OpenFeedbackOptions) {
    openStandalonePage('/community', { segment: options?.initialSegment, item: options?.initialItemId });
}
