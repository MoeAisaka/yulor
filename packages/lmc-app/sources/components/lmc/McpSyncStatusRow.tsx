import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { touchTarget, uiFont, uiHeight, uiRadius } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { useSyncingMcpConfig } from '@/sync/autoMcpReloadState';
import { getMcpSyncCopy } from '@/utils/lmc/mcpSyncCopy';
import { SessionStatusRing } from './SessionStatusRing';

/**
 * One quiet line above the composer while a message waits for its tools. It
 * lasts fifteen seconds at most; `onCancel` takes the message back.
 */
export const McpSyncStatusRow = React.memo(function McpSyncStatusRow({ sessionId, maxWidth, onCancel }: {
    sessionId: string;
    maxWidth?: number | string;
    onCancel?: () => void;
}) {
    const { theme } = useUnistyles();
    const syncing = useSyncingMcpConfig(sessionId);
    if (!syncing) return null;
    const copy = getMcpSyncCopy();
    return (
        <View testID="mcp-sync-status" style={{ alignSelf: 'center', width: '100%', maxWidth: maxWidth as number | undefined, minHeight: uiHeight.sm, paddingHorizontal: 20, marginBottom: 4, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <SessionStatusRing tone="working" size={12} />
            <View accessibilityLiveRegion="polite" style={{ flexShrink: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{copy.syncing}</Text>
            </View>
            {onCancel ? (
                <Pressable
                    testID="mcp-sync-cancel"
                    accessibilityRole="button"
                    accessibilityLabel={copy.cancel}
                    {...touchTarget(uiHeight.xs)}
                    onPress={onCancel}
                    style={({ pressed }) => ({ height: uiHeight.xs, justifyContent: 'center', paddingHorizontal: 8, borderRadius: uiRadius.control, opacity: pressed ? 0.7 : 1 })}
                >
                    <Text numberOfLines={1} style={{ ...uiFont.caption, color: theme.colors.text, ...Typography.default('semiBold') }}>{copy.cancel}</Text>
                </Pressable>
            ) : null}
        </View>
    );
});
