import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { EdgePressable } from '@/components/EdgePressable';
import { SmoothChevron, SmoothCollapsible } from '@/components/lmc/SmoothCollapsible';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import type { Message } from '@/sync/typesMessage';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { thinkingCollapsedStatus, thinkingText } from '@/utils/lmc/thinkingSegments';
import { PROCESS_CONTENT_INSET, PROCESS_SURFACE_FRAME } from './processSurface';
import { ThinkingStatusLine } from './ThinkingStatusLine';

/** Everything the agent thought during one turn, oldest first, folded into one quiet row. */
export const ThinkingCard = React.memo(function ThinkingCard({ messages, active = false }: {
    messages: readonly Message[];
    /** The turn this belongs to is still running. */
    active?: boolean;
}) {
    const { theme } = useUnistyles();
    const [expanded, setExpanded] = React.useState(false);
    const segments = React.useMemo(() => messages.map(thinkingText).filter(Boolean), [messages]);
    const language = getCurrentLanguage();
    const status = React.useMemo(() => thinkingCollapsedStatus(segments, {
        active,
        isZh: isChineseLanguage(language),
        traditional: /^zh-(TW|HK|MO|Hant)/i.test(language),
    }), [segments, active, language]);
    if (segments.length === 0) return null;
    const label = segments.length > 1
        ? `${t('lmc.specialists.thoughtStream')} · ${segments.length}`
        : t('lmc.specialists.thoughtStream');
    return (
        <View testID="thinking-card" style={styles.card}>
            <EdgePressable
                testID="thinking-card-toggle"
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityState={{ expanded }}
                aria-expanded={expanded}
                onPress={() => setExpanded((value) => !value)}
                style={[styles.header, expanded && styles.headerOpen]}
            >
                <View style={styles.icon}>
                    <Ionicons name="bulb-outline" size={14} color={theme.colors.textSecondary} />
                </View>
                <Text style={styles.label} numberOfLines={1}>{label}</Text>
                <View style={styles.status}>
                    {!expanded && <ThinkingStatusLine text={status} active={active} />}
                </View>
                <SmoothChevron expanded={expanded} mode="forward-down" size={13} color={theme.colors.textSecondary} />
            </EdgePressable>
            <SmoothCollapsible expanded={expanded} unmountWhenCollapsed>
                <View style={styles.body}>
                    {segments.map((segment, index) => (
                        <View key={index} testID="thinking-card-segment" style={index > 0 && styles.divided}>
                            <Text selectable style={styles.text}>{segment}</Text>
                        </View>
                    ))}
                </View>
            </SmoothCollapsible>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    card: { ...PROCESS_SURFACE_FRAME, paddingHorizontal: 0, overflow: 'hidden', backgroundColor: theme.colors.processSurface },
    header: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36, paddingVertical: 8, paddingHorizontal: PROCESS_CONTENT_INSET, borderRadius: PROCESS_SURFACE_FRAME.borderRadius },
    // The thoughts continue straight below, so the lit row ends in a flat line there.
    headerOpen: { borderBottomLeftRadius: 0, borderBottomRightRadius: 0 },
    icon: { width: 14, height: 20, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
    label: { flexShrink: 0, fontSize: 13, lineHeight: 20, color: theme.colors.textSecondary, ...Typography.default() },
    // Fixed height, so a line that changes or goes away never resizes the row.
    status: { flex: 1, minWidth: 0, height: 20 },
    body: { gap: 10, paddingHorizontal: PROCESS_CONTENT_INSET, paddingTop: 2, paddingBottom: 12 },
    divided: { paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.divider },
    text: { fontSize: 13, lineHeight: 20, color: theme.colors.textSecondary, ...Typography.default() },
}));
