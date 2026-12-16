import * as React from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { FileIcon } from '@/components/FileIcon';
import { lmcColors } from '@/components/lmc/lmcColors';
import { t } from '@/text';
import { fileBaseName } from './fileReaderStore';
import {
    loadDefinitionPreview,
    type SymbolDefinitionPreview,
    type SymbolSearchResult,
} from './codeSymbols';
import type { RipgrepHit } from './ripgrepSearch';

interface SymbolLookupPanelProps {
    sessionId?: string;
    symbol: string;
    loading: boolean;
    result: SymbolSearchResult | null;
    onNavigate: (path: string, line: number) => void;
    onOpenSplit?: (path: string, line: number) => void;
    onAskAgent?: (symbol: string, preview: SymbolDefinitionPreview | null) => void;
    onClose: () => void;
}

type SymbolTab = 'all' | 'definitions' | 'references' | 'imports';

export const SymbolLookupPanel = React.memo(function SymbolLookupPanel({
    sessionId,
    symbol,
    loading,
    result,
    onNavigate,
    onOpenSplit,
    onAskAgent,
    onClose,
}: SymbolLookupPanelProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [tab, setTab] = React.useState<SymbolTab>('all');
    const [preview, setPreview] = React.useState<SymbolDefinitionPreview | null>(null);
    const [previewLoading, setPreviewLoading] = React.useState(false);

    const topDef = result?.definitions[0] ?? null;

    React.useEffect(() => {
        setTab('all');
    }, [symbol]);

    React.useEffect(() => {
        if (!sessionId || !topDef) {
            setPreview(null);
            setPreviewLoading(false);
            return;
        }
        let cancelled = false;
        setPreviewLoading(true);
        void loadDefinitionPreview(sessionId, topDef).then((next) => {
            if (!cancelled) {
                setPreview(next);
                setPreviewLoading(false);
            }
        });
        return () => { cancelled = true; };
    }, [sessionId, topDef?.path, topDef?.line]);

    const defCount = result?.definitions.length ?? 0;
    const refCount = result?.references.length ?? 0;
    const importCount = result?.imports.length ?? 0;
    const totalCount = defCount + refCount + importCount;

    const renderHit = (hit: RipgrepHit, idx: number, prefix: string) => (
        <View key={`${prefix}:${hit.path}:${hit.line}:${idx}`} style={styles.hitWrap}>
            <Pressable
                onPress={() => onNavigate(hit.path, hit.line)}
                style={({ pressed }) => [styles.hitRow, pressed && { backgroundColor: theme.colors.surfacePressed }]}
            >
                <View style={styles.hitTop}>
                    <FileIcon fileName={fileBaseName(hit.path)} size={14} />
                    <Text numberOfLines={1} style={[styles.hitPath, { color: theme.colors.text }]}>
                        {hit.path}
                    </Text>
                    <Text style={[styles.hitLine, { color: colors.brandInk }]}>
                        :{hit.line}
                    </Text>
                </View>
                <Text numberOfLines={1} style={[styles.hitCode, { color: theme.colors.textSecondary }]}>
                    {hit.text.trim()}
                </Text>
            </Pressable>
            {onOpenSplit && (
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('codeReader.openInSplit')}
                    onPress={() => onOpenSplit(hit.path, hit.line)}
                    style={styles.splitBtn}
                >
                    <Ionicons name="albums-outline" size={13} color={theme.colors.textSecondary} />
                </Pressable>
            )}
        </View>
    );

    return (
        <View style={[styles.drawer, { backgroundColor: theme.colors.surface, borderTopColor: theme.colors.divider }]}>
            <View style={[styles.header, { borderBottomColor: theme.colors.divider }]}>
                <Ionicons name="git-branch-outline" size={14} color={colors.brandInk} />
                <Text numberOfLines={1} style={[styles.title, { color: theme.colors.text }]}>
                    {t('codeReader.symbolLookupTitle', { symbol })}
                </Text>
                {loading && <ActivityIndicator size="small" color={theme.colors.textSecondary} />}
                <View style={{ flex: 1 }} />
                {onAskAgent && !loading && (
                    <Pressable
                        accessibilityRole="button"
                        onPress={() => onAskAgent(symbol, preview)}
                        style={[styles.askBtn, { borderColor: theme.colors.divider, backgroundColor: theme.colors.groupped.background }]}
                    >
                        <Ionicons name="sparkles-outline" size={12} color={colors.brandInk} />
                        <Text style={[styles.askBtnText, { color: colors.brandInk }]}>
                            {t('codeReader.askSymbol')}
                        </Text>
                    </Pressable>
                )}
                <Pressable accessibilityRole="button" accessibilityLabel={t('lmc.common.close')} onPress={onClose} style={styles.closeBtn}>
                    <Ionicons name="close" size={16} color={theme.colors.textSecondary} />
                </Pressable>
            </View>

            {!loading && totalCount > 0 && (
                <View style={[styles.filterBar, { borderBottomColor: theme.colors.divider }]}>
                    {([
                        { key: 'all' as const, label: `${t('codeReader.problemsAll')} (${totalCount})` },
                        { key: 'definitions' as const, label: `${t('codeReader.definitions')} (${defCount})` },
                        { key: 'references' as const, label: `${t('codeReader.references')} (${refCount})` },
                        { key: 'imports' as const, label: `${t('codeReader.imports')} (${importCount})` },
                    ]).map((pill) => {
                        const active = tab === pill.key;
                        return (
                            <Pressable
                                key={pill.key}
                                onPress={() => setTab(pill.key)}
                                style={[
                                    styles.filterPill,
                                    active && {
                                        backgroundColor: theme.dark ? 'rgba(112,167,255,0.18)' : 'rgba(0,96,240,0.10)',
                                    },
                                ]}
                            >
                                <Text
                                    style={[
                                        styles.filterPillText,
                                        { color: active ? colors.brandInk : theme.colors.textSecondary },
                                    ]}
                                >
                                    {pill.label}
                                </Text>
                            </Pressable>
                        );
                    })}
                </View>
            )}

            <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
                {loading ? (
                    <Text style={[styles.empty, { color: theme.colors.textSecondary }]}>
                        {t('codeReader.searchingSymbol')}
                    </Text>
                ) : result?.error ? (
                    <Text style={[styles.empty, { color: theme.colors.textDestructive }]}>
                        {result.error}
                    </Text>
                ) : !result || totalCount === 0 ? (
                    <Text style={[styles.empty, { color: theme.colors.textSecondary }]}>
                        {t('codeReader.noSymbolMatches')}
                    </Text>
                ) : (
                    <>
                        {/* Definition signature + docstring preview card */}
                        {(tab === 'all' || tab === 'definitions') && topDef && (preview || previewLoading) && (
                            <View style={[styles.previewCard, { borderColor: theme.colors.divider, backgroundColor: theme.colors.groupped.background }]}>
                                <View style={styles.previewHeader}>
                                    <Text numberOfLines={1} style={[styles.previewTitle, { color: theme.colors.textSecondary }]}>
                                        {t('codeReader.definitionPreview')} · {topDef.path}:{topDef.line}
                                    </Text>
                                    <View style={styles.previewActions}>
                                        <Pressable onPress={() => onNavigate(topDef.path, topDef.line)} style={styles.previewLinkBtn}>
                                            <Text style={[styles.previewLinkText, { color: colors.brandInk }]}>
                                                {t('codeReader.jumpToDef')}
                                            </Text>
                                        </Pressable>
                                        {onOpenSplit && (
                                            <Pressable onPress={() => onOpenSplit(topDef.path, topDef.line)} style={styles.previewLinkBtn}>
                                                <Text style={[styles.previewLinkText, { color: colors.brandInk }]}>
                                                    {t('codeReader.openInSplit')}
                                                </Text>
                                            </Pressable>
                                        )}
                                    </View>
                                </View>
                                {previewLoading ? (
                                    <ActivityIndicator size="small" color={theme.colors.textSecondary} style={{ alignSelf: 'flex-start', marginVertical: 4 }} />
                                ) : preview ? (
                                    <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                                        <Text selectable style={[styles.previewCode, { color: theme.colors.text }]}>
                                            {preview.snippet}
                                        </Text>
                                    </ScrollView>
                                ) : null}
                            </View>
                        )}

                        {(tab === 'all' || tab === 'definitions') && result.definitions.length > 0 && (
                            <View style={styles.section}>
                                <Text style={[styles.sectionTitle, { color: theme.colors.textSecondary }]}>
                                    {t('codeReader.definitions')} ({result.definitions.length})
                                </Text>
                                {result.definitions.map((hit, idx) => renderHit(hit, idx, 'def'))}
                            </View>
                        )}
                        {(tab === 'all' || tab === 'references') && result.references.length > 0 && (
                            <View style={styles.section}>
                                <Text style={[styles.sectionTitle, { color: theme.colors.textSecondary }]}>
                                    {t('codeReader.references')} ({result.references.length})
                                </Text>
                                {result.references.map((hit, idx) => renderHit(hit, idx, 'ref'))}
                            </View>
                        )}
                        {(tab === 'all' || tab === 'imports') && result.imports.length > 0 && (
                            <View style={styles.section}>
                                <Text style={[styles.sectionTitle, { color: theme.colors.textSecondary }]}>
                                    {t('codeReader.imports')} ({result.imports.length})
                                </Text>
                                {result.imports.map((hit, idx) => renderHit(hit, idx, 'imp'))}
                            </View>
                        )}
                    </>
                )}
            </ScrollView>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    drawer: {
        height: 270,
        minHeight: 160,
        maxHeight: '48%',
        borderTopWidth: 1,
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: 14,
        paddingVertical: 7,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    title: { fontSize: 12.5, ...Typography.mono() },
    askBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingHorizontal: 8,
        height: 24,
        borderRadius: 6,
        borderWidth: StyleSheet.hairlineWidth,
    },
    askBtnText: { fontSize: 11, ...Typography.default('semiBold') },
    closeBtn: { padding: 4, borderRadius: 6 },
    filterBar: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 4,
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    filterPill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
    filterPillText: { fontSize: 11, ...Typography.default('semiBold') },
    body: { flex: 1 },
    bodyContent: { paddingHorizontal: 10, paddingVertical: 6, gap: 8 },
    empty: { padding: 14, fontSize: 12.5, ...Typography.default() },
    previewCard: {
        borderRadius: 8,
        borderWidth: StyleSheet.hairlineWidth,
        paddingHorizontal: 10,
        paddingVertical: 7,
        gap: 6,
    },
    previewHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
    },
    previewTitle: { fontSize: 11, flexShrink: 1, ...Typography.mono() },
    previewActions: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    previewLinkBtn: { borderRadius: 6, paddingVertical: 2 },
    previewLinkText: { fontSize: 11, ...Typography.default('semiBold') },
    previewCode: { fontSize: 11.5, lineHeight: 17, ...Typography.mono() },
    section: { gap: 2 },
    sectionTitle: {
        fontSize: 11,
        textTransform: 'uppercase',
        paddingHorizontal: 6,
        paddingVertical: 4,
        ...Typography.default('semiBold'),
    },
    hitWrap: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    hitRow: { flex: 1, minWidth: 0, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 6, gap: 2 },
    hitTop: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    hitPath: { fontSize: 12, flexShrink: 1, ...Typography.default('semiBold') },
    hitLine: { fontSize: 11.5, ...Typography.mono() },
    hitCode: { fontSize: 11.5, paddingLeft: 20, ...Typography.mono() },
    splitBtn: { width: 26, height: 26, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
}));
