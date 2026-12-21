import * as React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { touchTarget, uiFont, uiRadius, uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { useMissions } from '@/sync/missionsStore';
import { t } from '@/text';
import { countPendingApprovals } from './missionsViewModel';

/** The header is on screen all day, so it asks less often than an open dashboard does. */
const HEADER_POLL_MS = 60_000;

/**
 * Autopilot Missions in the sidebar and drawer headers, beside the routines clock. A count marks
 * missions waiting for an approval; otherwise a quiet dot says that some are running.
 */
export const MissionsHubButton = React.memo(function MissionsHubButton({ testID, onOpen, size, rowGap, style }: {
    testID: string;
    onOpen: () => void;
    /** Drawn size of the header's square buttons and the gap between them, for the touch area. */
    size: number;
    rowGap: number;
    style: StyleProp<ViewStyle>;
}) {
    const { theme } = useUnistyles();
    const tones = uiTones(theme);
    const { missions } = useMissions(HEADER_POLL_MS);
    const pending = countPendingApprovals(missions);
    const running = missions.filter((mission) => mission.status === 'running').length;
    const title = t('lmc.missions.tabMissions');
    const label = pending > 0
        ? `${title} · ${t('lmc.missions.statusAwaitingApproval')} (${pending})`
        : running > 0 ? `${title} · ${t('lmc.missions.statusRunning')} (${running})` : title;
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            tooltip={label}
            onPress={() => onOpen()}
            {...touchTarget(size, rowGap)}
            style={({ pressed }) => [style, { position: 'relative', borderRadius: uiRadius.control, opacity: pressed ? 0.6 : pending > 0 ? 1 : 0.85 }]}
        >
            <Ionicons name={pending > 0 ? 'rocket' : 'rocket-outline'} size={16} color={pending > 0 ? tones.warning.fg : theme.colors.textSecondary} />
            {pending > 0 ? (
                <View
                    testID={`${testID}-pending`}
                    pointerEvents="none"
                    style={{
                        position: 'absolute', top: -2, right: -2, minWidth: 16, height: 16, paddingHorizontal: 4, borderRadius: uiRadius.pill,
                        alignItems: 'center', justifyContent: 'center', backgroundColor: tones.danger.fg,
                    }}
                >
                    {/* The tone turns light in dark mode, so the figure takes the surface colour in both. */}
                    <Text style={{ ...uiFont.micro, ...Typography.mono('semiBold'), color: theme.colors.surface }}>{pending > 9 ? '9+' : pending}</Text>
                </View>
            ) : running > 0 ? (
                <View
                    testID={`${testID}-running`}
                    pointerEvents="none"
                    style={{ position: 'absolute', top: 3, right: 3, width: 6, height: 6, borderRadius: uiRadius.pill, backgroundColor: tones.success.fg }}
                />
            ) : null}
        </Pressable>
    );
});
