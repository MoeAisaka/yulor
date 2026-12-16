import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { touchTarget, uiHeight, uiRadius, uiSettingsFont } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { getMcpSyncCopy } from '@/utils/lmc/mcpSyncCopy';
import { lmcColors } from '../lmcColors';
import { YulorIcon } from '../YulorIcon';

export type ConfigChange = 'tools' | 'other';

export interface ConfigSyncState {
    text: string;
    /** Offered, never needed, unless the session's agent predates automatic syncing. */
    canSyncNow: boolean;
}

/**
 * What a saved change means for the session in view. An agent that reports
 * which tools it runs follows along by itself; one that does not is told apart
 * here, because a promise to sync "automatically" would not hold for it.
 */
export function resolveConfigSyncState({ session, localChange, revision, mcpRevision }: {
    session: { active?: boolean; shared?: boolean; metadata?: { appliedMcpRevision?: string; marketplaceSummary?: { revision?: number } } | null } | null | undefined;
    /** Changed on this screen since it opened. */
    localChange: ConfigChange | null;
    revision?: number;
    mcpRevision?: string | null;
}): ConfigSyncState | null {
    const copy = getMcpSyncCopy();
    const metadata = session?.metadata;
    const own = Boolean(metadata && !session?.shared && session?.active !== false);
    if (own && metadata?.appliedMcpRevision && mcpRevision) {
        if (metadata.appliedMcpRevision !== mcpRevision) return { text: copy.toolsBeforeNextMessage, canSyncNow: true };
        // Tools that ended up as they were need no sync at all.
        return localChange ? { text: copy.savedNextTurn, canSyncNow: false } : null;
    }
    if (own) {
        const seen = metadata?.marketplaceSummary?.revision;
        const behind = typeof seen === 'number' && typeof revision === 'number' && revision > seen;
        return localChange || behind ? { text: copy.needsSync, canSyncNow: true } : null;
    }
    if (!localChange || !mcpRevision) return null;
    return { text: localChange === 'tools' ? copy.toolsBeforeNextMessage : copy.savedNextTurn, canSyncNow: false };
}

/** One quiet line; the link beside it is a shortcut, not a chore. */
export const ConfigSyncNote = React.memo(function ConfigSyncNote({ state, syncing, onSyncNow, testID, buttonTestID }: {
    state: ConfigSyncState;
    syncing: boolean;
    onSyncNow: () => void;
    testID?: string;
    buttonTestID?: string;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const copy = getMcpSyncCopy();
    return (
        <View testID={testID} style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, minHeight: uiHeight.sm }}>
            <YulorIcon name="check" size={14} color={theme.colors.textSecondary} />
            <Text accessibilityLiveRegion="polite" style={{ ...uiSettingsFont.meta, flexShrink: 1, color: theme.colors.textSecondary, ...Typography.default() }}>{state.text}</Text>
            {state.canSyncNow ? (
                <Pressable
                    testID={buttonTestID}
                    accessibilityRole="button"
                    disabled={syncing}
                    {...touchTarget(uiHeight.xs)}
                    onPress={onSyncNow}
                    style={({ pressed }) => ({ justifyContent: 'center', height: uiHeight.xs, paddingHorizontal: 8, borderRadius: uiRadius.control, opacity: syncing ? 0.6 : pressed ? 0.7 : 1 })}
                >
                    <Text style={{ ...uiSettingsFont.meta, color: colors.brandInk, ...Typography.default('semiBold') }}>{syncing ? copy.syncingNow : copy.syncNow}</Text>
                </Pressable>
            ) : null}
        </View>
    );
});
