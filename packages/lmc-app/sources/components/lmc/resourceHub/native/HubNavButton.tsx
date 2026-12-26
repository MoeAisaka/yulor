import * as React from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { touchTarget } from '@/components/ui/tokens';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { t } from '@/text';
import { openResourceCenter } from '../resourceHubController';

/** The way to the resource center from the phone's drawer. Draws nothing where no hub is connected. */
export const HubNavButton = React.memo(function HubNavButton({ testID, size, rowGap, style, onOpen }: { testID: string; size: number; rowGap: number; style: StyleProp<ViewStyle>; onOpen?: () => void }) {
    const { theme } = useUnistyles();
    const { resourceHub, nativeResourceHub } = useCurrentLmcAccount();
    if (!resourceHub) return null;
    const label = t('lmc.hub.title');
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} tooltip={label} onPress={() => { onOpen?.(); void openResourceCenter(nativeResourceHub); }} {...touchTarget(size, rowGap)}
            style={({ pressed }) => [style, { borderRadius: 8, opacity: pressed ? 0.6 : 0.85 }]}>
            <Ionicons name="library-outline" size={16} color={theme.colors.textSecondary} />
        </Pressable>
    );
});
