import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { MessageCopyButton } from '@/components/MessageCopyButton';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { turnErrorCopy, type TurnErrorNotice } from '@/utils/lmc/parseTurnErrorNotice';
import { SmoothChevron, SmoothCollapsible } from './SmoothCollapsible';

/**
 * Quiet muted-grey inline turn-failure notice matching the transcript's
 * native event-line tone: clear human copy up front, with the raw technical
 * diagnostic tucked behind an unobtrusive expandable toggle.
 */
export const TurnErrorCallout = React.memo(function TurnErrorCallout(props: {
    notice: TurnErrorNotice;
    timestamp?: React.ReactNode;
}) {
    const { notice } = props;
    const { theme } = useUnistyles();
    const [expanded, setExpanded] = React.useState(false);
    const zh = isChineseLanguage(getCurrentLanguage());
    const copy = turnErrorCopy(notice.kind, zh);

    return (
        <View testID="turn-error-callout" style={styles.container}>
            <Text testID="turn-error-title" selectable style={styles.message}>
                {copy.summary}
            </Text>
            <View
                testID="turn-error-actions"
                {...(Platform.OS === 'web' ? { dataSet: { lmcCopyIgnore: 'true', imageExportIgnore: 'true' } } : {})}
                style={styles.metaRow}
            >
                <Text numberOfLines={1} style={styles.meta}>
                    {notice.engine}
                </Text>
                {props.timestamp}
                {notice.detail ? (
                    <Pressable
                        testID="turn-error-detail-toggle"
                        accessibilityRole="button"
                        accessibilityLabel={zh ? '查看诊断详情' : 'Show diagnostic detail'}
                        accessibilityState={{ expanded }}
                        hitSlop={6}
                        onPress={() => setExpanded((current) => !current)}
                        style={({ pressed }) => [styles.detailToggle, pressed && styles.pressed]}
                    >
                        <Text numberOfLines={1} style={styles.detailToggleLabel}>
                            {zh ? '详情' : 'Details'}
                        </Text>
                        <SmoothChevron expanded={expanded} mode="down-up" size={11} color={theme.colors.textSecondary} />
                    </Pressable>
                ) : null}
                <MessageCopyButton compact text={notice.raw} style={styles.copy} />
            </View>
            {notice.detail ? (
                <SmoothCollapsible expanded={expanded} unmountWhenCollapsed style={{ marginTop: -4 }}>
                    <View style={{ paddingTop: 4 }}>
                        <Text testID="turn-error-detail" selectable style={styles.detail}>
                            {notice.detail}
                        </Text>
                    </View>
                </SmoothCollapsible>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    container: {
        maxWidth: '100%',
        minWidth: 0,
        gap: 4,
    },
    message: {
        color: theme.colors.agentEventText,
        fontSize: 14,
        lineHeight: 21,
        maxWidth: '100%',
        minWidth: 0,
        ...Platform.select({ web: { overflowWrap: 'anywhere' } as any }),
    },
    metaRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 8,
        minHeight: 22,
    },
    meta: {
        color: theme.colors.textSecondary,
        fontSize: 11.5,
        lineHeight: 16,
        opacity: 0.8,
        flexShrink: 0,
    },
    detailToggle: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 3,
        paddingVertical: 1,
        paddingHorizontal: 2,
        borderRadius: 4,
        opacity: 0.85,
    },
    detailToggleLabel: {
        color: theme.colors.textSecondary,
        fontSize: 11.5,
        lineHeight: 16,
    },
    detail: {
        color: theme.colors.textSecondary,
        fontSize: 12,
        lineHeight: 18,
        opacity: 0.85,
        ...Typography.mono(),
        ...Platform.select({ web: { overflowWrap: 'anywhere' } as any }),
    },
    pressed: {
        opacity: 0.55,
    },
    copy: {
        opacity: 0.8,
    },
}));
