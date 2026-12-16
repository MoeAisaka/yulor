import * as React from 'react';
import { uiTones } from '@/components/ui/tokens';
import { Platform, ScrollView, TextInput, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import type { CodeSymbol, CodeSymbolKind } from './codeSymbols';

interface CodeOutlinePanelProps {
    symbols: CodeSymbol[];
    onSelectLine: (line: number) => void;
    onClose: () => void;
}

const KIND_BADGE: Record<CodeSymbolKind, { label: string; hue: string }> = {
    class: { label: 'C', hue: '#D97706' },
    interface: { label: 'I', hue: '#2563EB' },
    type: { label: 'T', hue: '#7C3AED' },
    enum: { label: 'E', hue: '#EA580C' },
    struct: { label: 'S', hue: '#0891B2' },
    function: { label: 'F', hue: '#059669' },
    method: { label: 'M', hue: '#10B981' },
    const: { label: 'K', hue: '#6366F1' },
    heading: { label: 'H', hue: '#64748B' },
};

export const CodeOutlinePanel = React.memo(function CodeOutlinePanel({
    symbols,
    onSelectLine,
    onClose,
}: CodeOutlinePanelProps) {
    const { theme } = useUnistyles();
    const [filter, setFilter] = React.useState('');

    const filtered = React.useMemo(() => {
        const q = filter.trim().toLowerCase();
        if (!q) return symbols;
        return symbols.filter((s) => s.name.toLowerCase().includes(q));
    }, [symbols, filter]);

    return (
        <View style={[styles.panel, { backgroundColor: theme.colors.surface, borderLeftColor: theme.colors.divider }]}>
            <View style={[styles.header, { borderBottomColor: theme.colors.divider }]}>
                <Text style={[styles.title, { color: theme.colors.text }]}>
                    {t('codeReader.outline')} ({symbols.length})
                </Text>
                <Pressable accessibilityRole="button" accessibilityLabel={t('lmc.common.close')} onPress={onClose} style={styles.closeBtn}>
                    <Ionicons name="close" size={16} color={theme.colors.textSecondary} />
                </Pressable>
            </View>

            <View style={[styles.searchWrap, { borderBottomColor: theme.colors.divider }]}>
                <Ionicons name="search-outline" size={13} color={theme.colors.textSecondary} />
                <TextInput
                    value={filter}
                    onChangeText={setFilter}
                    placeholder={t('codeReader.filterSymbols')}
                    placeholderTextColor={theme.colors.input.placeholder}
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={[styles.searchInput, { color: theme.colors.text }]}
                />
            </View>

            <ScrollView style={styles.list} contentContainerStyle={styles.listContent} keyboardShouldPersistTaps="handled">
                {filtered.length === 0 ? (
                    <Text style={[styles.empty, { color: theme.colors.textSecondary }]}>
                        {symbols.length === 0 ? t('codeReader.noSymbols') : t('codeReader.noMatches')}
                    </Text>
                ) : (
                    filtered.map((sym, idx) => {
                        const badge = KIND_BADGE[sym.kind];
                        const indent = sym.kind === 'heading'
                            ? Math.max(0, (sym.level ?? 1) - 1) * 10
                            : (sym.level ?? 0) * 12;
                        return (
                            <Pressable
                                key={`${sym.kind}:${sym.name}:${sym.line}:${idx}`}
                                onPress={() => onSelectLine(sym.line)}
                                style={({ pressed }) => [
                                    styles.row,
                                    { paddingLeft: 10 + indent },
                                    pressed && { backgroundColor: theme.colors.surfacePressed },
                                ]}
                            >
                                <View style={[styles.badge, { backgroundColor: badge.hue + '1F' }]}>
                                    <Text style={[styles.badgeText, { color: badge === KIND_BADGE.class ? uiTones(theme).warning.fg : badge.hue }]}>{badge.label}</Text>
                                </View>
                                <Text numberOfLines={1} style={[styles.name, { color: theme.colors.text }]}>
                                    {sym.name}
                                </Text>
                                <Text style={[styles.line, { color: theme.colors.textSecondary }]}>
                                    {sym.line}
                                </Text>
                            </Pressable>
                        );
                    })
                )}
            </ScrollView>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    panel: {
        width: 248,
        minWidth: 200,
        maxWidth: '40%',
        borderLeftWidth: StyleSheet.hairlineWidth,
        minHeight: 0,
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    title: { fontSize: 12.5, ...Typography.default('semiBold') },
    closeBtn: { padding: 4, borderRadius: 6 },
    searchWrap: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 10,
        height: 32,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    searchInput: {
        flex: 1,
        minWidth: 0,
        fontSize: 12,
        ...Typography.default(),
        ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : {}),
    },
    list: { flex: 1 },
    listContent: { paddingVertical: 6, paddingHorizontal: 4 },
    empty: { padding: 16, fontSize: 12, textAlign: 'center', ...Typography.default() },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 7,
        paddingRight: 10,
        paddingVertical: 5,
        borderRadius: 6,
    },
    badge: {
        width: 18,
        height: 18,
        borderRadius: 4,
        alignItems: 'center',
        justifyContent: 'center',
    },
    badgeText: { fontSize: 10.5, fontWeight: '700', ...Typography.mono() },
    name: { flex: 1, minWidth: 0, fontSize: 12.5, ...Typography.mono() },
    line: { fontSize: 11, ...Typography.mono() },
}));
