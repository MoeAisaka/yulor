import * as React from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { ENGINE_NAMES } from '@/sync/engineModelCatalog';
import { getV21036Copy } from '@/utils/lmc/v21036Copy';
import type { SessionAccessResolution } from '@/utils/lmc/policySessionGuard';
import { lmcColors } from './lmcColors';

/** One calm line above the composer when the member may no longer run this session where it is. */
export const SessionAccessNotice = React.memo(function SessionAccessNotice({ access, moving, onContinue }: {
    access: SessionAccessResolution;
    moving: boolean;
    onContinue: () => void;
}) {
    const { theme } = useUnistyles();
    if (access.kind === 'ok') return null;
    const colors = lmcColors(theme);
    const copy = getV21036Copy().access;
    const text = access.kind === 'relocate_device' ? copy.relocate(access.targetMachineName ?? copy.otherDevice)
        : access.kind === 'switch_engine' ? copy.switchEngine(ENGINE_NAMES[access.fallbackEngine])
            : access.kind === 'blocked_no_device' ? copy.blockedDevice : copy.blockedEngine;
    const action = access.kind === 'relocate_device' ? copy.relocateAction
        : access.kind === 'switch_engine' ? copy.switchAction : null;
    return (
        <View
            testID="session-access-notice"
            accessibilityLiveRegion="polite"
            style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 32, paddingHorizontal: 4, marginBottom: 4 }}
        >
            <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: action ? colors.brandInk : colors.idle }} />
            <Text numberOfLines={1} accessibilityLabel={text} style={{ flex: 1, minWidth: 0, fontSize: 12, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default() }}>
                {moving ? copy.moving : text}
            </Text>
            {moving ? <ActivityIndicator size="small" color={theme.colors.textSecondary} /> : action ? (
                <Pressable
                    testID="session-access-continue"
                    accessibilityRole="button"
                    accessibilityLabel={action}
                    hitSlop={8}
                    onPress={onContinue}
                    style={({ pressed }) => ({ height: 28, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 8, backgroundColor: colors.brandSoft, opacity: pressed ? 0.7 : 1 })}
                >
                    <Text style={{ fontSize: 12, lineHeight: 18, color: colors.brandInk, ...Typography.default('semiBold') }}>{action}</Text>
                </Pressable>
            ) : null}
        </View>
    );
});
