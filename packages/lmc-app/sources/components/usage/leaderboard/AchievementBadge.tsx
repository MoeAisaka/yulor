import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { lmcColors } from '@/components/lmc/lmcColors';
import type { LeaderboardAchievementKey } from '@/sync/apiLeaderboard';
import { leaderboardAchievementLabel } from './leaderboardTheme';

const ICONS: Record<LeaderboardAchievementKey, 'calendar-outline' | 'phone-portrait-outline' | 'sparkles-outline' | 'megaphone-outline' | 'rocket-outline' | 'diamond-outline'> = {
    fullAttendance: 'calendar-outline',
    triChannel: 'phone-portrait-outline',
    highPurity: 'sparkles-outline',
    firstPromoted: 'megaphone-outline',
    breakout: 'rocket-outline',
    hundredCrystals: 'diamond-outline',
};

/** A small pill for one earned fun achievement. */
export const AchievementBadge = React.memo(function AchievementBadge({ achievement }: { achievement: LeaderboardAchievementKey }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const label = leaderboardAchievementLabel(achievement);
    return (
        <View
            testID={`leaderboard-achievement-${achievement}`}
            accessibilityRole="text"
            accessibilityLabel={label}
            style={[styles.pill, { backgroundColor: colors.brandSoft, borderColor: colors.brandBorder }]}
        >
            <Ionicons name={ICONS[achievement]} size={12} color={colors.brandInk} />
            <Text numberOfLines={1} style={[styles.text, { color: colors.brandInk }]}>{label}</Text>
        </View>
    );
});

export function AchievementList({ achievements }: { achievements: readonly LeaderboardAchievementKey[] }) {
    if (achievements.length === 0) return null;
    return (
        <View style={styles.list}>
            {achievements.map((key) => <AchievementBadge key={key} achievement={key} />)}
        </View>
    );
}

const styles = StyleSheet.create(() => ({
    list: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    pill: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 22, paddingHorizontal: 8, borderRadius: 11, borderWidth: 1, flexShrink: 0 },
    text: { fontSize: 11, lineHeight: 15, ...Typography.default('semiBold') },
}));
