import * as React from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons, Octicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { FileIcon } from '@/components/FileIcon';
import { lmcColors } from '@/components/lmc/lmcColors';
import { SmoothChevron, SmoothCollapsible } from '@/components/lmc/SmoothCollapsible';
import { useWorkspaceBus } from '@/components/lmc/workspaceBusStore';
import { showToast } from '@/components/lmc/Toast';
import { t } from '@/text';
import { fileBaseName } from './fileReaderStore';
import {
    buildFixDiagnosticPrompt,
    buildFixFileDiagnosticsPrompt,
    runWorkspaceDiagnostics,
    useDiagnosticsStore,
    useSessionDiagnostics,
    type CodeDiagnostic,
    type DiagnosticCheckerPreset,
} from './codeDiagnostics';

interface ProblemsTabProps {
    sessionId: string;
    onOpenFileAtLine?: (path: string, line: number) => void;
}

const PRESET_OPTIONS: ReadonlyArray<{ key: DiagnosticCheckerPreset; label: string }> = [
    { key: 'auto', label: 'Auto' },
    { key: 'typescript', label: 'TS' },
    { key: 'go', label: 'Go' },
    { key: 'rust', label: 'Rust' },
    { key: 'python', label: 'Py' },
    { key: 'php', label: 'PHP' },
];

type SeverityFilter = 'all' | 'error' | 'warning';

export const ProblemsTab = React.memo(function ProblemsTab({
    sessionId,
    onOpenFileAtLine,
}: ProblemsTabProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { result, loading } = useSessionDiagnostics(sessionId);
    const [preset, setPreset] = React.useState<DiagnosticCheckerPreset>('auto');
    const [severityFilter, setSeverityFilter] = React.useState<SeverityFilter>('all');
    const [collapsedFiles, setCollapsedFiles] = React.useState<Record<string, boolean>>({});
    const runIdRef = React.useRef(0);

    const runCheck = React.useCallback(async (nextPreset: DiagnosticCheckerPreset = preset) => {
        const myRunId = ++runIdRef.current;
        useDiagnosticsStore.getState().setLoading(sessionId, true);
        try {
            const next = await runWorkspaceDiagnostics(sessionId, nextPreset);
            if (myRunId !== runIdRef.current) return;
            useDiagnosticsStore.getState().setResult(sessionId, next);
        } finally {
            if (myRunId === runIdRef.current) {
                useDiagnosticsStore.getState().setLoading(sessionId, false);
            }
        }
    }, [preset, sessionId]);

    // Auto-run once when opening the Problems tab for a session with no cached result
    React.useEffect(() => {
        if (!result && !loading) {
            void runCheck('auto');
        }
    }, [sessionId]);

    const grouped = React.useMemo(() => {
        const list = result?.diagnostics ?? [];
        const filtered = severityFilter === 'all'
            ? list
            : list.filter((d) => d.severity === severityFilter);
        const map = new Map<string, CodeDiagnostic[]>();
        for (const item of filtered) {
            const bucket = map.get(item.filePath) ?? [];
            bucket.push(item);
            map.set(item.filePath, bucket);
        }
        return Array.from(map.entries()).map(([filePath, items]) => ({ filePath, items }));
    }, [result, severityFilter]);

    const sendFixPrompt = React.useCallback((prompt: string) => {
        useWorkspaceBus.getState().insertIntoComposer(sessionId, prompt);
        showToast(t('codeReader.sentFixToComposer'));
    }, [sessionId]);

    const toggleFile = React.useCallback((filePath: string) => {
        setCollapsedFiles((prev) => ({ ...prev, [filePath]: !prev[filePath] }));
    }, []);

    return (
        <View style={styles.root}>
            {/* Checker preset pills & Run button */}
            <View style={[styles.toolbar, { borderBottomColor: theme.colors.divider }]}>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.presetRow}>
                    {PRESET_OPTIONS.map((opt) => {
                        const active = preset === opt.key;
                        return (
                            <Pressable
                                key={opt.key}
                                accessibilityRole="button"
                                onPress={() => {
                                    setPreset(opt.key);
                                    void runCheck(opt.key);
                                }}
                                style={[
                                    styles.presetChip,
                                    {
                                        borderColor: active ? colors.brandInk : theme.colors.divider,
                                        backgroundColor: active
                                            ? (theme.dark ? 'rgba(112,167,255,0.18)' : 'rgba(0,96,240,0.09)')
                                            : theme.colors.surface,
                                    },
                                ]}
                            >
                                <Text style={[styles.presetText, { color: active ? colors.brandInk : theme.colors.textSecondary }]}>
                                    {opt.label}
                                </Text>
                            </Pressable>
                        );
                    })}
                </ScrollView>
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('codeReader.runDiagnostics')}
                    disabled={loading}
                    onPress={() => void runCheck(preset)}
                    style={[styles.runBtn, { borderColor: theme.colors.divider, backgroundColor: theme.colors.surface }, loading && { opacity: 0.6 }]}
                >
                    {loading ? (
                        <ActivityIndicator size="small" color={colors.brandInk} />
                    ) : (
                        <Ionicons name="refresh" size={14} color={colors.brandInk} />
                    )}
                </Pressable>
            </View>

            {/* Summary + Severity filter */}
            {result && !result.error && !result.emptyReason && (
                <View style={[styles.summaryBar, { borderBottomColor: theme.colors.divider }]}>
                    <View style={styles.filterGroup}>
                        {(['all', 'error', 'warning'] as const).map((sev) => {
                            const active = severityFilter === sev;
                            const count = sev === 'all'
                                ? result.diagnostics.length
                                : sev === 'error'
                                    ? result.errorCount
                                    : result.warningCount;
                            const label = sev === 'all'
                                ? `${t('codeReader.problemsAll')} ${count}`
                                : sev === 'error'
                                    ? `${t('codeReader.problemsErrors')} ${count}`
                                    : `${t('codeReader.problemsWarnings')} ${count}`;
                            return (
                                <Pressable
                                    key={sev}
                                    onPress={() => setSeverityFilter(sev)}
                                    style={[
                                        styles.filterPill,
                                        active && {
                                            backgroundColor: theme.dark ? 'rgba(255,255,255,0.09)' : 'rgba(15,23,42,0.07)',
                                        },
                                    ]}
                                >
                                    <Text
                                        style={[
                                            styles.filterPillText,
                                            {
                                                color: sev === 'error' && count > 0
                                                    ? theme.colors.textDestructive
                                                    : sev === 'warning' && count > 0
                                                        ? theme.colors.warning
                                                        : active
                                                            ? theme.colors.text
                                                            : theme.colors.textSecondary,
                                            },
                                        ]}
                                    >
                                        {label}
                                    </Text>
                                </Pressable>
                            );
                        })}
                    </View>
                    <Text numberOfLines={1} style={[styles.checkerBadge, { color: theme.colors.textSecondary }]}>
                        {result.checker}
                    </Text>
                </View>
            )}

            {/* Results list */}
            <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
                {loading && !result ? (
                    <View style={styles.emptyBox}>
                        <ActivityIndicator size="small" color={theme.colors.textSecondary} />
                        <Text style={[styles.emptySubtitle, { color: theme.colors.textSecondary }]}>
                            {t('codeReader.runningDiagnostics')}
                        </Text>
                    </View>
                ) : result?.error ? (
                    <View style={styles.emptyBox}>
                        <Ionicons name="alert-circle-outline" size={24} color={theme.colors.warning} />
                        <Text style={[styles.emptyTitle, { color: theme.colors.text }]}>
                            {t('codeReader.diagnosticsUnavailable')}
                        </Text>
                        <Text style={[styles.emptySubtitle, { color: theme.colors.textSecondary }]}>
                            {result.error}
                        </Text>
                    </View>
                ) : result?.emptyReason === 'no_project' ? (
                    <View style={styles.emptyBox}>
                        <Octicons name="info" size={22} color={theme.colors.textSecondary} />
                        <Text style={[styles.emptyTitle, { color: theme.colors.text }]}>
                            {t('codeReader.diagnosticsNoProject')}
                        </Text>
                        <Text style={[styles.emptySubtitle, { color: theme.colors.textSecondary }]}>
                            {t('codeReader.diagnosticsPickPresetHint')}
                        </Text>
                    </View>
                ) : grouped.length === 0 ? (
                    <View style={styles.emptyBox}>
                        <Ionicons name="checkmark-circle-outline" size={26} color={theme.colors.success} />
                        <Text style={[styles.emptyTitle, { color: theme.colors.text }]}>
                            {t('codeReader.problemsEmptyTitle')}
                        </Text>
                        <Text style={[styles.emptySubtitle, { color: theme.colors.textSecondary }]}>
                            {result ? `${result.checker} · ${t('codeReader.problemsEmptySubtitle')}` : t('codeReader.problemsEmptySubtitle')}
                        </Text>
                    </View>
                ) : (
                    grouped.map(({ filePath, items }) => {
                        const collapsed = Boolean(collapsedFiles[filePath]);
                        return (
                            <View key={filePath} style={styles.fileGroup}>
                                <View style={styles.fileHeaderRow}>
                                    <Pressable
                                        onPress={() => toggleFile(filePath)}
                                        style={styles.fileHeaderMain}
                                    >
                                        <SmoothChevron
                                            expanded={!collapsed}
                                            mode="forward-down"
                                            size={12}
                                            color={theme.colors.textSecondary}
                                        />
                                        <FileIcon fileName={fileBaseName(filePath)} size={14} />
                                        <Text numberOfLines={1} style={[styles.fileHeaderPath, { color: theme.colors.text }]}>
                                            {filePath}
                                        </Text>
                                        <View style={[styles.countPill, { backgroundColor: theme.colors.surface }]}>
                                            <Text style={[styles.countText, { color: theme.colors.textSecondary }]}>
                                                {items.length}
                                            </Text>
                                        </View>
                                    </Pressable>
                                    <Pressable
                                        accessibilityRole="button"
                                        accessibilityLabel={t('codeReader.fixWithAgent')}
                                        onPress={() => sendFixPrompt(buildFixFileDiagnosticsPrompt(filePath, items, t('codeReader.fixFilePromptPrefix')))}
                                        style={[styles.fixChip, { borderColor: theme.colors.divider, backgroundColor: theme.colors.surface }]}
                                    >
                                        <Ionicons name="sparkles-outline" size={11} color={colors.brandInk} />
                                        <Text style={[styles.fixChipText, { color: colors.brandInk }]}>
                                            {t('codeReader.fixWithAgent')}
                                        </Text>
                                    </Pressable>
                                </View>

                                <SmoothCollapsible expanded={!collapsed} unmountWhenCollapsed>
                                    {items.map((diag) => (
                                        <View key={diag.id} style={styles.diagRow}>
                                            <Pressable
                                                onPress={() => onOpenFileAtLine?.(diag.filePath, diag.line)}
                                                style={styles.diagMain}
                                            >
                                                <Ionicons
                                                    name={diag.severity === 'error' ? 'close-circle' : diag.severity === 'warning' ? 'warning' : 'information-circle'}
                                                    size={13}
                                                    color={
                                                        diag.severity === 'error'
                                                            ? theme.colors.textDestructive
                                                            : diag.severity === 'warning'
                                                                ? theme.colors.warning
                                                                : colors.brandInk
                                                    }
                                                    style={{ marginTop: 2 }}
                                                />
                                                <View style={styles.diagBody}>
                                                    <Text numberOfLines={2} style={[styles.diagMessage, { color: theme.colors.text }]}>
                                                        {diag.message}
                                                    </Text>
                                                    <View style={styles.diagMeta}>
                                                        <Text style={[styles.diagLoc, { color: colors.brandInk }]}>
                                                            L{diag.line}:{diag.column}
                                                        </Text>
                                                        {diag.code ? (
                                                            <Text style={[styles.diagCode, { color: theme.colors.textSecondary }]}>
                                                                {diag.code}
                                                            </Text>
                                                        ) : null}
                                                    </View>
                                                </View>
                                            </Pressable>
                                            <Pressable
                                                accessibilityRole="button"
                                                accessibilityLabel={t('codeReader.fixWithAgent')}
                                                onPress={() => sendFixPrompt(buildFixDiagnosticPrompt(diag, t('codeReader.fixPromptPrefix')))}
                                                style={styles.inlineFixBtn}
                                            >
                                                <Ionicons name="sparkles-outline" size={13} color={colors.brandInk} />
                                            </Pressable>
                                        </View>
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
    root: { flex: 1, minHeight: 0 },
    toolbar: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    presetRow: { alignItems: 'center', gap: 5, paddingRight: 4 },
    presetChip: {
        paddingHorizontal: 8,
        height: 24,
        borderRadius: 6,
        borderWidth: StyleSheet.hairlineWidth,
        justifyContent: 'center',
    },
    presetText: { fontSize: 11, ...Typography.mono('semiBold') },
    runBtn: {
        width: 26,
        height: 26,
        borderRadius: 7,
        borderWidth: StyleSheet.hairlineWidth,
        alignItems: 'center',
        justifyContent: 'center',
    },
    summaryBar: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 6,
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    filterGroup: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    filterPill: { paddingHorizontal: 7, paddingVertical: 3, borderRadius: 6 },
    filterPillText: { fontSize: 11, ...Typography.default('semiBold') },
    checkerBadge: { fontSize: 10.5, ...Typography.mono() },
    list: { flex: 1 },
    listContent: { paddingVertical: 6, paddingHorizontal: 8, gap: 6 },
    emptyBox: {
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 16,
        paddingVertical: 36,
        gap: 8,
    },
    emptyTitle: { fontSize: 13, textAlign: 'center', ...Typography.default('semiBold') },
    emptySubtitle: { fontSize: 12, textAlign: 'center', ...Typography.default() },
    fileGroup: { gap: 2, marginBottom: 4 },
    fileHeaderRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingVertical: 4,
        paddingHorizontal: 4,
    },
    fileHeaderMain: { borderRadius: 6,
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
    },
    fileHeaderPath: { fontSize: 12, flexShrink: 1, ...Typography.default('semiBold') },
    countPill: { paddingHorizontal: 5, paddingVertical: 1, borderRadius: 8 },
    countText: { fontSize: 10.5, ...Typography.mono() },
    fixChip: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 3,
        paddingHorizontal: 7,
        height: 22,
        borderRadius: 6,
        borderWidth: StyleSheet.hairlineWidth,
    },
    fixChipText: { fontSize: 10.5, ...Typography.default('semiBold') },
    diagRow: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 4,
        paddingLeft: 14,
        paddingRight: 4,
        paddingVertical: 4,
        borderRadius: 6,
    },
    diagMain: { borderRadius: 6, flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
    diagBody: { flex: 1, minWidth: 0, gap: 2 },
    diagMessage: { fontSize: 12, lineHeight: 16, ...Typography.default() },
    diagMeta: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    diagLoc: { fontSize: 11, ...Typography.mono() },
    diagCode: { fontSize: 10.5, ...Typography.mono() },
    inlineFixBtn: {
        width: 24,
        height: 24,
        borderRadius: 6,
        alignItems: 'center',
        justifyContent: 'center',
    },
}));
