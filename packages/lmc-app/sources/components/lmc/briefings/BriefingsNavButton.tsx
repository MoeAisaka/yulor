import * as React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { lmcColors, touchTarget } from '@/components/ui/tokens';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { useBriefings } from './briefingsStore';
import { isZh } from './loungeTheme';

/** The way back to the lounge. Draws nothing, and asks the server nothing, for anyone without access. */
export const BriefingsNavButton = React.memo(function BriefingsNavButton({ testID, size, rowGap, style, onOpen }: { testID: string; size: number; rowGap: number; style: StyleProp<ViewStyle>; onOpen?: () => void }) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const { canViewBriefings } = useCurrentLmcAccount();
    const { overview } = useBriefings(canViewBriefings);
    if (!canViewBriefings) return null;
    const unread = (overview?.unreadCount ?? 0) > 0;
    const label = isZh() ? 'Yulor 决策台' : 'Yulor Executive Desk';
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={unread ? `${label}${isZh() ? '，有未读期刊' : ', unread issue'}` : label} tooltip={label}
            onPress={() => { onOpen?.(); router.navigate('/briefings'); }} {...touchTarget(size, rowGap)}
            style={({ pressed }) => [style, { borderRadius: 8, opacity: pressed ? 0.6 : 0.85 }]}>
            <Ionicons name="newspaper-outline" size={16} color={theme.colors.textSecondary} />
            {unread ? <View testID={`${testID}-unread`} pointerEvents="none" style={{ position: 'absolute', top: 4, right: 3, width: 7, height: 7, borderRadius: 4, backgroundColor: lmcColors(theme).brand }} /> : null}
        </Pressable>
    );
});
