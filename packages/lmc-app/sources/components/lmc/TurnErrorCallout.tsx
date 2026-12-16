import * as React from 'react';
import { Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { MessageCopyButton } from '@/components/MessageCopyButton';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { turnErrorCopy, type TurnErrorNotice } from '@/utils/lmc/parseTurnErrorNotice';
import { SmoothChevron } from './SmoothCollapsible';
import { useSettingsTokens } from './settings/settingsPrimitives';

/**
 * An engine's turn failure, drawn as a status card: what happened, what to do,
 * and the engine's own words one line deep for whoever has to debug it.
 */
export const TurnErrorCallout = React.memo(function TurnErrorCallout(props: {
    notice: TurnErrorNotice;
    timestamp?: React.ReactNode;
}) {
    const { notice } = props;
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    const [expanded, setExpanded] = React.useState(false);
    const zh = isChineseLanguage(getCurrentLanguage());
    const copy = turnErrorCopy(notice.kind, zh);
    const tone = tokens.tones[notice.kind === 'generic' ? 'danger' : 'warning'];

    return (
        <View testID="turn-error-callout" style={[styles.card, { backgroundColor: tone.bg }]}>
            <View style={[styles.accent, { backgroundColor: tone.fg }]} />
            <View style={styles.body}>
                <View style={styles.titleRow}>
                    <Ionicons name="alert-circle-outline" size={15} color={tone.fg} style={styles.icon} />
                    <Text testID="turn-error-title" accessibilityRole="header" style={styles.title}>{copy.title}</Text>
                </View>
                <Text testID="turn-error-hint" style={styles.hint}>{copy.hint}</Text>
                {notice.detail ? (
                    <Pressable
                        testID="turn-error-detail-toggle"
                        accessibilityRole="button"
                        accessibilityLabel={zh ? '诊断详情' : 'Diagnostic detail'}
                        accessibilityState={{ expanded }}
                        hitSlop={6}
                        onPress={() => setExpanded((current) => !current)}
                        style={({ pressed }) => [styles.detailRow, pressed && styles.pressed]}
                    >
                        <Text testID="turn-error-detail" numberOfLines={expanded ? undefined : 1} style={styles.detail}>
                            {notice.detail}
                        </Text>
                        <SmoothChevron expanded={expanded} mode="down-up" size={12} color={theme.colors.textSecondary} />
                    </Pressable>
                ) : null}
                <View
                    testID="turn-error-actions"
                    {...(Platform.OS === 'web' ? { dataSet: { lmcCopyIgnore: 'true', imageExportIgnore: 'true' } } : {})}
                    style={styles.footer}
                >
                    <Text style={styles.meta}>{notice.engine}</Text>
                    {props.timestamp}
                    <MessageCopyButton compact text={notice.raw} style={styles.copy} />
                </View>
            </View>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    card: {
        flexDirection: 'row',
        maxWidth: '100%',
        borderRadius: 10,
        overflow: 'hidden',
    },
    accent: {
        width: 2.5,
        flexShrink: 0,
    },
    body: {
        flex: 1,
        minWidth: 0,
        gap: 4,
        paddingLeft: 12,
        paddingRight: 10,
        paddingTop: 10,
        paddingBottom: 6,
    },
    titleRow: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 6,
    },
    icon: {
        marginTop: 2,
        flexShrink: 0,
    },
    title: {
        flex: 1,
        minWidth: 0,
        color: theme.colors.text,
        fontSize: 14,
        lineHeight: 19,
        ...Typography.default('semiBold'),
    },
    hint: {
        color: theme.colors.textSecondary,
        fontSize: 13,
        lineHeight: 19,
    },
    detailRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        borderRadius: 6,
        paddingVertical: 2,
    },
    detail: {
        flexShrink: 1,
        minWidth: 0,
        color: theme.colors.textSecondary,
        fontSize: 12,
        lineHeight: 17,
        ...Typography.mono(),
        ...Platform.select({ web: { overflowWrap: 'anywhere' } as any }),
    },
    pressed: {
        opacity: 0.7,
    },
    footer: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        minHeight: 26,
    },
    meta: {
        color: theme.colors.textSecondary,
        fontSize: 11,
        lineHeight: 16,
        flexShrink: 0,
    },
    copy: {
        marginLeft: 'auto',
    },
}));
