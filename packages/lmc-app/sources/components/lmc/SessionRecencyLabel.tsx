import * as React from 'react';
import { Platform, View } from 'react-native';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { getCurrentLanguage } from '@/text';
import { getSessionRecencyCopy, type SessionRecency } from '@/utils/lmc/sessionRecency';
import { lmcColors } from './lmcColors';
import { shellListColors, useMainShellSkin, useShellTheme } from './shellSkinContext';

/**
 * Quiet inline recency word ("Today", "Yesterday", "2d ago") without a pill box or row wash,
 * so recent sessions stay easy to scan without competing with the selected row.
 * Under a skin a selected row has a ground of its own, so the word and its dot take that ground's ink.
 */
export function SessionRecencyLabel({ bucket, selected, trailingDot = false }: { bucket: SessionRecency; selected: boolean; trailingDot?: boolean }) {
    const theme = useShellTheme('sidebar');
    const skin = useMainShellSkin();
    const colors = shellListColors(lmcColors(theme), skin, selected);
    const today = bucket === 'today';
    const activeInk = selected && skin ? skin.tokens.sidebarActiveText : null;
    const color = activeInk ?? (today ? colors.brandInk : bucket === 'yesterday' ? theme.colors.textSecondary : colors.tertiary);
    return (
        <View
            testID="session-row-recency-badge"
            {...(Platform.OS === 'web' ? { dataSet: { recency: bucket } } : {})}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 0 }}
        >
            <Text testID="session-row-recency-word" numberOfLines={1} style={{ fontSize: 11, lineHeight: 15, flexShrink: 0, ...Typography.default(today ? 'semiBold' : undefined), color }}>
                {getSessionRecencyCopy(getCurrentLanguage())[bucket]}
            </Text>
            {trailingDot ? <Text testID="session-row-recency-dot" style={{ fontSize: 11, lineHeight: 15, ...Typography.default(), color: activeInk ?? colors.tertiary }}>·</Text> : null}
        </View>
    );
}
