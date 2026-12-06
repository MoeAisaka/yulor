import * as React from 'react';
import { ActivityIndicator, Platform, ScrollView, TextInput, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons, Octicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { FileIcon } from '@/components/FileIcon';
import { lmcColors } from '@/components/lmc/lmcColors';
import { SmoothChevron, SmoothCollapsible } from '@/components/lmc/SmoothCollapsible';
import { t } from '@/text';
import {
    searchRepoContent,
    splitHighlightParts,
    type RipgrepFileGroup,
} from './ripgrepSearch';

interface RepoSearchTabProps {
    sessionId: string;
    onOpenFileAtLine?: (path: string, line: number) => void;
    autoFocusSeq?: number;
}

export const RepoSearchTab = React.memo(function RepoSearchTab({
    sessionId,
    onOpenFileAtLine,
    autoFocusSeq,
}: RepoSearchTabProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const inputRef = React.useRef<TextInput | null>(null);
    const [query, setQuery] = React.useState('');
    const [includeGlob, setIncludeGlob] = React.useState('');
    const [showGlob, setShowGlob] = React.useState(false);
    const [caseSensitive, setCaseSensitive] = React.useState(false);
    const [regex, setRegex] = React.useState(false);
    const [groups, setGroups] = React.useState<RipgrepFileGroup[]>([]);
    const [totalHits, setTotalHits] = React.useState(0);
    const [truncated, setTruncated] = React.useState(false);
    const [loading, setLoading] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    const [collapsedFiles, setCollapsedFiles] = React.useState<Set<string>>(() => new Set());
    const seqRef = React.useRef(0);

    React.useEffect(() => {
        if (!autoFocusSeq) return;
        const timer = setTimeout(() => inputRef.current?.focus(), 60);
        return () => clearTimeout(timer);
    }, [autoFocusSeq]);

    const runSearch = React.useCallback(async (
        q: string,
        opts: { caseSensitive: boolean; regex: boolean; includeGlob: string },
    ) => {
        const trimmed = q.trim();
        const seq = ++seqRef.current;
        if (!trimmed) {
            setGroups([]);
            setTotalHits(0);
            setTruncated(false);
            setError(null);
            setLoading(false);
            return;
        }
        setLoading(true);
        setError(null);
        const result = await searchRepoContent(sessionId, {
            query: trimmed,
            caseSensitive: opts.caseSensitive,
            regex: opts.regex,
            includeGlob: opts.includeGlob,
        });
        if (seq !== seqRef.current) return;
        setLoading(false);
        setGroups(result.groups);
        setTotalHits(result.totalHits);
        setTruncated(result.truncated);
        setError(result.error ?? null);
    }, [sessionId]);

    React.useEffect(() => {
        const timer = setTimeout(() => {
            void runSearch(query, { caseSensitive, regex, includeGlob });
        }, 260);
        return () => clearTimeout(timer);
    }, [query, caseSensitive, regex, includeGlob, runSearch]);

    const toggleFile = React.useCallback((path: string) => {
        setCollapsedFiles((prev) => {
            const next = new Set(prev);
            if (next.has(path)) next.delete(path);
            else next.add(path);
            return next;
        });
    }, []);

    return (
        <View style={styles.container}>
            <View style={styles.controls}>
                <View style={[styles.inputBox, { backgroundColor: theme.colors.surfaceHigh, borderColor: theme.colors.divider }]}>
                    <Octicons name="search" size={13} color={theme.colors.textSecondary} />
                    <TextInput
                        ref={inputRef}
                        value={query}
                        onChangeText={setQuery}
                        onSubmitEditing={() => void runSearch(query, { caseSensitive, regex, includeGlob })}
                        placeholder={t('codeReader.repoSearchPlaceholder')}
                        placeholderTextColor={theme.colors.input.placeholder}
                        autoCapitalize="none"
                        autoCorrect={false}
                        style={[styles.input, { color: theme.colors.text }]}
                    />
                    {query.length > 0 && (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.resources.clearSearch')}
                            onPress={() => setQuery('')}
                            style={styles.clearBtn}
                        >
                            <Ionicons name="close-circle" size={15} color={theme.colors.textSecondary} />
                        </Pressable>
                    )}
                </View>

                <View style={styles.optionsRow}>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ selected: caseSensitive }}
                        onPress={() => setCaseSensitive((v) => !v)}
                        style={[
                            styles.toggleChip,
                            { borderColor: theme.colors.divider },
                            caseSensitive && { backgroundColor: `${colors.brand}1F`, borderColor: colors.brandInk },
                        ]}
                    >
                        <Text style={[styles.toggleChipText, { color: caseSensitive ? colors.brandInk : theme.colors.textSecondary }]}>Aa</Text>
                    </Pressable>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ selected: regex }}
                        onPress={() => setRegex((v) => !v)}
                        style={[
                            styles.toggleChip,
                            { borderColor: theme.colors.divider },
                            regex && { backgroundColor: `${colors.brand}1F`, borderColor: colors.brandInk },
                        ]}
                    >
                        <Text style={[styles.toggleChipText, { color: regex ? colors.brandInk : theme.colors.textSecondary }]}>.*</Text>
                    </Pressable>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ expanded: showGlob }}
                        onPress={() => setShowGlob((v) => !v)}
                        style={[
                            styles.toggleChip,
                            { borderColor: theme.colors.divider },
                            (showGlob || includeGlob.trim().length > 0) && { backgroundColor: `${colors.brand}1F`, borderColor: colors.brandInk },
                        ]}
                    >
                        <Text style={[styles.toggleChipText, { color: (showGlob || includeGlob.trim().length > 0) ? colors.brandInk : theme.colors.textSecondary }]}>
                            {t('codeReader.pathFilter')}
                        </Text>
                    </Pressable>
                    <View style={{ flex: 1 }} />
                    {loading && <ActivityIndicator size="small" color={theme.colors.textSecondary} />}
                </View>

                {showGlob && (
                    <View style={[styles.inputBox, styles.globBox, { backgroundColor: theme.colors.surfaceHigh, borderColor: theme.colors.divider }]}>
                        <Ionicons name="funnel-outline" size={12} color={theme.colors.textSecondary} />
                        <TextInput
                            value={includeGlob}
                            onChangeText={setIncludeGlob}
                            placeholder={t('codeReader.pathFilterPlaceholder')}
                            placeholderTextColor={theme.colors.input.placeholder}
                            autoCapitalize="none"
                            autoCorrect={false}
                            style={[styles.input, { fontSize: 12, color: theme.colors.text }]}
                        />
                    </View>
                )}

                {query.trim().length > 0 && !loading && !error && (
                    <Text style={[styles.summary, { color: theme.colors.textSecondary }]}>
                        {t('codeReader.searchSummary', { hits: totalHits, files: groups.length })}
                        {truncated ? ` · ${t('codeReader.resultsTruncated')}` : ''}
                    </Text>
                )}
                {error && (
                    <Text style={[styles.summary, { color: theme.colors.textDestructive }]} numberOfLines={2}>
                        {error}
                    </Text>
                )}
            </View>

            <ScrollView style={styles.list} contentContainerStyle={styles.listContent} keyboardShouldPersistTaps="handled">
                {!query.trim() ? (
                    <View style={styles.emptyState}>
                        <Octicons name="search" size={24} color={theme.colors.textSecondary} />
                        <Text style={[styles.emptyTitle, { color: theme.colors.textSecondary }]}>
                            {t('codeReader.repoSearchHint')}
                        </Text>
                    </View>
                ) : !loading && groups.length === 0 && !error ? (
                    <View style={styles.emptyState}>
                        <Text style={[styles.emptyTitle, { color: theme.colors.textSecondary }]}>
                            {t('codeReader.noMatches')}
                        </Text>
                    </View>
                ) : (
                    groups.map((group) => {
                        const isCollapsed = collapsedFiles.has(group.path);
                        return (
                            <View key={group.path} style={styles.group}>
                                <Pressable
                                    onPress={() => toggleFile(group.path)}
                                    style={({ pressed }) => [styles.fileRow, pressed && { backgroundColor: theme.colors.surfacePressed }]}
                                >
                                    <SmoothChevron
                                        expanded={!isCollapsed}
                                        mode="forward-down"
                                        size={12}
                                        color={theme.colors.textSecondary}
                                    />
                                    <FileIcon fileName={group.fileName} size={15} />
                                    <View style={{ flex: 1, minWidth: 0 }}>
                                        <Text numberOfLines={1} style={[styles.fileName, { color: theme.colors.text }]}>
                                            {group.fileName}
                                        </Text>
                                        {group.dirPath ? (
                                            <Text numberOfLines={1} style={[styles.dirPath, { color: theme.colors.textSecondary }]}>
                                                {group.dirPath}
                                            </Text>
                                        ) : null}
                                    </View>
                                    <View style={[styles.countPill, { backgroundColor: theme.colors.surfaceHigh }]}>
                                        <Text style={[styles.countText, { color: theme.colors.textSecondary }]}>
                                            {group.hits.length}
                                        </Text>
                                    </View>
                                </Pressable>

                                <SmoothCollapsible expanded={!isCollapsed} unmountWhenCollapsed>
                                    {group.hits.map((hit, idx) => (
                                        <Pressable
                                            key={`${hit.path}:${hit.line}:${hit.column}:${idx}`}
                                            onPress={() => onOpenFileAtLine?.(hit.path, hit.line)}
                                            style={({ pressed }) => [styles.hitRow, pressed && { backgroundColor: theme.colors.surfacePressed }]}
                                        >
                                            <Text style={[styles.lineNum, { color: theme.colors.textSecondary }]}>
                                                {hit.line}
                                            </Text>
                                            <Text numberOfLines={1} style={[styles.hitText, { color: theme.colors.text }]}>
                                                {splitHighlightParts(hit.text.trim(), query, { caseSensitive, regex }).map((part, i) => (
                                                    <Text
                                                        key={i}
                                                        style={part.match ? { backgroundColor: `${colors.brand}1F`, color: colors.brandInk, fontWeight: '600' } : undefined}
                                                    >
                                                        {part.text}
                                                    </Text>
                                                ))}
                                            </Text>
                                        </Pressable>
                                    ))}
                                </SmoothCollapsible>
                            </View>
                        );
                    })
                )}
            </ScrollView>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    container: { flex: 1, minHeight: 0 },
    controls: { paddingHorizontal: 10, paddingTop: 8, paddingBottom: 6, gap: 6 },
    inputBox: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 10,
        height: 34,
        borderRadius: 9,
        borderWidth: StyleSheet.hairlineWidth,
    },
    globBox: { height: 30 },
    input: {
        flex: 1,
        minWidth: 0,
        fontSize: 13,
        ...Typography.default(),
        ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : {}),
    },
    clearBtn: { padding: 2, borderRadius: 999 },
    optionsRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    toggleChip: {
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 6,
        borderWidth: StyleSheet.hairlineWidth,
    },
    toggleChipText: {
        fontSize: 11.5,
        ...Typography.mono(),
    },
    summary: { fontSize: 11.5, paddingHorizontal: 2, ...Typography.default() },
    list: { flex: 1 },
    listContent: { paddingHorizontal: 6, paddingBottom: 16 },
    emptyState: { paddingVertical: 40, paddingHorizontal: 16, alignItems: 'center', gap: 10 },
    emptyTitle: { fontSize: 13, textAlign: 'center', lineHeight: 19, ...Typography.default() },
    group: { marginBottom: 4 },
    fileRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 8,
        paddingVertical: 6,
        borderRadius: 8,
    },
    fileName: { fontSize: 12.5, ...Typography.default('semiBold') },
    dirPath: { fontSize: 11, ...Typography.default() },
    countPill: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: 999 },
    countText: { fontSize: 10.5, ...Typography.mono() },
    hitRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingLeft: 24,
        paddingRight: 8,
        paddingVertical: 4,
        borderRadius: 6,
    },
    lineNum: { width: 34, fontSize: 11, textAlign: 'right', ...Typography.mono() },
    hitText: { flex: 1, minWidth: 0, fontSize: 12, ...Typography.mono() },
}));
