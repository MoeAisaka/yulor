import * as React from 'react';
import { Platform, ScrollView, TextInput, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { buildQuotePreview, type ComposerQuoteAnnotation } from '@/utils/lmc/quoteReply';
import { SmoothCollapsible } from './SmoothCollapsible';
import { lmcColors } from './lmcColors';

export interface AgentInputQuoteStripProps {
    quotes?: readonly ComposerQuoteAnnotation[];
    onUpdateComment?: (quoteId: string, comment: string) => void;
    onRemoveQuote?: (quoteId: string) => void;
    onClearAll?: () => void;
}

/**
 * Codex-inspired compact quote/annotation chip docked at the top of the composer.
 * Keeps the main textarea clean while letting users inspect, annotate, or remove
 * individual quoted snippets before sending.
 */
export const AgentInputQuoteStrip = React.memo(function AgentInputQuoteStrip({
    quotes = [],
    onUpdateComment,
    onRemoveQuote,
    onClearAll,
}: AgentInputQuoteStripProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [expanded, setExpanded] = React.useState(false);

    React.useEffect(() => {
        if (quotes.length === 0 && expanded) {
            setExpanded(false);
        }
    }, [quotes.length, expanded]);

    if (quotes.length === 0) return null;

    const hasAnyComment = quotes.some((item) => Boolean(item.comment?.trim()));
    const chipLabel = hasAnyComment
        ? t('lmc.workspace.annotationChipCount', { count: quotes.length })
        : t('lmc.workspace.quoteChipCount', { count: quotes.length });

    return (
        <View style={styles.root} testID="agent-input-quote-strip">
            <View style={styles.chipRow}>
                <View style={styles.chipShell}>
                    <Pressable
                        testID="composer-quote-chip"
                        accessibilityRole="button"
                        accessibilityState={{ expanded }}
                        accessibilityLabel={chipLabel}
                        onPress={() => setExpanded((prev) => !prev)}
                        style={({ pressed }) => [styles.chipMain, { opacity: pressed ? 0.7 : 1 }]}
                    >
                        <Ionicons
                            name="chatbox-ellipses-outline"
                            size={14}
                            color={theme.colors.textSecondary}
                        />
                        <Text numberOfLines={1} style={styles.chipLabel}>
                            {chipLabel}
                        </Text>
                    </Pressable>
                    {onClearAll && (
                        <Pressable
                            testID="composer-quote-clear-all"
                            interaction="control"
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.workspace.quoteClearAll')}
                            onPress={(e: any) => {
                                e?.stopPropagation?.();
                                onClearAll();
                            }}
                            hitSlop={4}
                            {...(Platform.OS === 'web' ? ({ title: t('lmc.workspace.quoteClearAll') } as any) : {})}
                            style={({ pressed }) => [styles.chipClose, { opacity: pressed ? 0.5 : 1 }]}
                        >
                            <Ionicons name="close" size={13} color={theme.colors.textSecondary} />
                        </Pressable>
                    )}
                </View>
            </View>

            <SmoothCollapsible expanded={expanded} unmountWhenCollapsed>
                <ScrollView
                    style={styles.trayScroll}
                    contentContainerStyle={styles.trayContent}
                    keyboardShouldPersistTaps="handled"
                    nestedScrollEnabled
                    showsVerticalScrollIndicator={false}
                >
                    {quotes.map((item) => (
                        <View key={item.id} style={styles.card} testID={`composer-quote-card-${item.id}`}>
                            <View style={styles.cardTop}>
                                <View style={[styles.quoteAccent, { backgroundColor: colors.brandInk }]} />
                                <View style={styles.quoteBody}>
                                    {Boolean(item.sourceLabel) && (
                                        <Text numberOfLines={1} style={styles.sourceLabel}>
                                            {item.sourceLabel}
                                        </Text>
                                    )}
                                    <Text numberOfLines={2} style={styles.quoteExcerpt}>
                                        {buildQuotePreview(item.quote, 180)}
                                    </Text>
                                </View>
                                {onRemoveQuote && (
                                    <Pressable
                                        testID={`composer-quote-remove-${item.id}`}
                                        interaction="control"
                                        accessibilityRole="button"
                                        accessibilityLabel={t('lmc.workspace.quoteRemoveOne')}
                                        onPress={() => onRemoveQuote(item.id)}
                                        hitSlop={4}
                                        style={({ pressed }) => [styles.cardRemove, { opacity: pressed ? 0.5 : 1 }]}
                                    >
                                        <Ionicons name="close" size={13} color={theme.colors.textSecondary} />
                                    </Pressable>
                                )}
                            </View>
                            {onUpdateComment && (
                                <TextInput
                                    value={item.comment ?? ''}
                                    onChangeText={(text) => onUpdateComment(item.id, text)}
                                    placeholder={t('lmc.workspace.quoteNotePlaceholder')}
                                    placeholderTextColor={colors.placeholder}
                                    style={styles.noteInput}
                                />
                            )}
                        </View>
                    ))}
                </ScrollView>
            </SmoothCollapsible>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: {
        paddingHorizontal: 12,
        paddingTop: 10,
        paddingBottom: 2,
    },
    chipRow: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 6,
    },
    chipShell: {
        flexDirection: 'row',
        alignItems: 'center',
        alignSelf: 'flex-start',
        maxWidth: '100%',
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.dark ? 'rgba(255,255,255,0.14)' : 'rgba(15,23,42,0.12)',
        backgroundColor: theme.dark ? 'rgba(255,255,255,0.06)' : '#FFFFFF',
        paddingLeft: 10,
        paddingRight: 4,
        paddingVertical: 4,
        gap: 4,
    },
    chipMain: { borderRadius: 6,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        flexShrink: 1,
        paddingVertical: 1,
    },
    chipLabel: {
        fontSize: 12.5,
        lineHeight: 17,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    chipClose: {
        width: 22,
        height: 22,
        borderRadius: 6,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
    },
    trayScroll: {
        maxHeight: 184,
        marginTop: 6,
    },
    trayContent: {
        gap: 6,
        paddingBottom: 2,
    },
    card: {
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.dark ? 'rgba(255,255,255,0.10)' : 'rgba(15,23,42,0.08)',
        backgroundColor: theme.dark ? 'rgba(255,255,255,0.04)' : '#F8FAFC',
        paddingHorizontal: 10,
        paddingVertical: 7,
        gap: 6,
    },
    cardTop: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 8,
    },
    quoteAccent: {
        width: 2.5,
        alignSelf: 'stretch',
        borderRadius: 2,
        marginVertical: 2,
        opacity: 0.72,
    },
    quoteBody: {
        flex: 1,
        minWidth: 0,
        gap: 2,
    },
    sourceLabel: {
        fontSize: 11,
        lineHeight: 15,
        color: theme.colors.textSecondary,
        ...Typography.default('semiBold'),
    },
    quoteExcerpt: {
        fontSize: 12,
        lineHeight: 17,
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    cardRemove: {
        width: 22,
        height: 22,
        borderRadius: 6,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
    },
    noteInput: {
        fontSize: 12.5,
        lineHeight: 17,
        color: theme.colors.text,
        backgroundColor: theme.dark ? 'rgba(255,255,255,0.05)' : '#FFFFFF',
        borderWidth: 1,
        borderColor: theme.dark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.10)',
        borderRadius: 8,
        paddingHorizontal: 8,
        paddingVertical: 5,
        ...Typography.default(),
        ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : {}),
    },
}));
