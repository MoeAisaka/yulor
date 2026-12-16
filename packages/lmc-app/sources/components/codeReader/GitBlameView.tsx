import * as React from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { DiffChunk } from '@/components/diff/DiffChunk';
import { lmcColors } from '@/components/lmc/lmcColors';
import { t } from '@/text';
import {
    fetchCommitFileDiff,
    fetchFileBlame,
    formatRelativeUnixTime,
    type BlameLine,
} from './codeGitHistory';

interface GitBlameViewProps {
    sessionId: string;
    filePath: string;
    onJumpToLine?: (line: number) => void;
}

export const GitBlameView = React.memo(function GitBlameView({
    sessionId,
    filePath,
    onJumpToLine,
}: GitBlameViewProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [lines, setLines] = React.useState<BlameLine[]>([]);
    const [loading, setLoading] = React.useState(true);
    const [error, setError] = React.useState<string | null>(null);
    const [selectedCommit, setSelectedCommit] = React.useState<BlameLine | null>(null);
    const [commitDiff, setCommitDiff] = React.useState<{ sha: string; patch: string; loading: boolean; error?: string } | null>(null);

    React.useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        setSelectedCommit(null);
        setCommitDiff(null);
        void fetchFileBlame(sessionId, filePath).then((res) => {
            if (cancelled) return;
            setLoading(false);
            if (res.error) {
                setError(res.error);
                setLines([]);
            } else {
                setLines(res.lines);
            }
        });
        return () => { cancelled = true; };
    }, [sessionId, filePath]);

    const openCommitDiff = React.useCallback((entry: BlameLine) => {
        if (entry.isUncommitted) return;
        setCommitDiff({ sha: entry.sha, patch: '', loading: true });
        void fetchCommitFileDiff(sessionId, entry.sha, filePath).then((res) => {
            setCommitDiff({
                sha: entry.sha,
                patch: res.patch,
                loading: false,
                error: res.error,
            });
        });
    }, [sessionId, filePath]);

    if (loading) {
        return (
            <View style={styles.centered}>
                <ActivityIndicator size="small" color={theme.colors.textSecondary} />
            </View>
        );
    }

    if (error || lines.length === 0) {
        return (
            <View style={styles.centered}>
                <Ionicons name="git-commit-outline" size={28} color={theme.colors.textSecondary} />
                <Text style={[styles.emptyText, { color: theme.colors.textSecondary }]}>
                    {error || t('codeReader.noBlameData')}
                </Text>
            </View>
        );
    }

    return (
        <View style={styles.outer}>
            {selectedCommit && (
                <View style={[styles.detailBar, { backgroundColor: theme.colors.surfaceHigh, borderBottomColor: theme.colors.divider }]}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                        <Text numberOfLines={1} style={[styles.detailTitle, { color: theme.colors.text }]}>
                            {selectedCommit.shortSha} · {selectedCommit.author} · {formatRelativeUnixTime(selectedCommit.authorTime)}
                        </Text>
                        {selectedCommit.summary ? (
                            <Text numberOfLines={1} style={[styles.detailSub, { color: theme.colors.textSecondary }]}>
                                {selectedCommit.summary}
                            </Text>
                        ) : null}
                    </View>
                    {!selectedCommit.isUncommitted && (
                        <Pressable
                            accessibilityRole="button"
                            onPress={() => openCommitDiff(selectedCommit)}
                            style={[styles.diffBtn, { backgroundColor: `${colors.brand}1F` }]}
                        >
                            <Text style={[styles.diffBtnText, { color: colors.brandInk }]}>
                                {t('codeReader.viewCommitDiff')}
                            </Text>
                        </Pressable>
                    )}
                    <Pressable accessibilityRole="button" onPress={() => { setSelectedCommit(null); setCommitDiff(null); }} style={styles.closeBtn}>
                        <Ionicons name="close" size={16} color={theme.colors.textSecondary} />
                    </Pressable>
                </View>
            )}

            {commitDiff && (
                <View style={[styles.diffDrawer, { borderBottomColor: theme.colors.divider }]}>
                    {commitDiff.loading ? (
                        <View style={{ padding: 16, alignItems: 'center' }}>
                            <ActivityIndicator size="small" color={theme.colors.textSecondary} />
                        </View>
                    ) : commitDiff.error || !commitDiff.patch.trim() ? (
                        <Text style={[styles.emptyText, { padding: 14, color: theme.colors.textSecondary }]}>
                            {commitDiff.error || t('codeReader.noCommitDiff')}
                        </Text>
                    ) : (
                        <ScrollView style={{ maxHeight: 260 }}>
                            <DiffChunk fileName={filePath} patch={commitDiff.patch} collapseAfter={500} />
                        </ScrollView>
                    )}
                </View>
            )}

            <ScrollView style={styles.scroller}>
                <ScrollView horizontal contentContainerStyle={{ minWidth: '100%' }}>
                    <View style={{ flex: 1, paddingVertical: 6 }}>
                        {lines.map((entry, idx) => {
                            const prev = idx > 0 ? lines[idx - 1] : null;
                            const sameCommitAsPrev = prev?.sha === entry.sha;
                            const isSelected = selectedCommit?.sha === entry.sha;
                            return (
                                <View
                                    key={entry.line}
                                    style={[
                                        styles.blameRow,
                                        !sameCommitAsPrev && idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.divider },
                                        isSelected && { backgroundColor: `${colors.brand}1F` },
                                    ]}
                                >
                                    <Pressable dataSet={{ yulorHover: 'inset' }}
                                        onPress={() => setSelectedCommit(entry)}
                                        style={[styles.gutter, { borderRightColor: theme.colors.divider }]}
                                    >
                                        {!sameCommitAsPrev ? (
                                            <>
                                                <Text numberOfLines={1} style={[styles.sha, { color: entry.isUncommitted ? theme.colors.textSecondary : colors.brandInk }]}>
                                                    {entry.shortSha}
                                                </Text>
                                                <Text numberOfLines={1} style={[styles.author, { color: theme.colors.textSecondary }]}>
                                                    {entry.author}
                                                </Text>
                                                <Text numberOfLines={1} style={[styles.time, { color: theme.colors.textSecondary }]}>
                                                    {formatRelativeUnixTime(entry.authorTime)}
                                                </Text>
                                            </>
                                        ) : null}
                                    </Pressable>
                                    <Pressable dataSet={{ yulorHover: 'inset' }}
                                        onPress={() => onJumpToLine?.(entry.line)}
                                        style={styles.lineNumWrap}
                                    >
                                        <Text style={[styles.lineNum, { color: theme.colors.textSecondary }]}>
                                            {entry.line}
                                        </Text>
                                    </Pressable>
                                    <Text selectable style={[styles.code, { color: theme.colors.text }]}>
                                        {entry.content || ' '}
                                    </Text>
                                </View>
                            );
                        })}
                    </View>
                </ScrollView>
            </ScrollView>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    outer: { flex: 1, minHeight: 0 },
    centered: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 10, padding: 24 },
    emptyText: { fontSize: 13, textAlign: 'center', ...Typography.default() },
    detailBar: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 14,
        paddingVertical: 8,
        borderBottomWidth: 1,
    },
    detailTitle: { fontSize: 12.5, ...Typography.mono() },
    detailSub: { fontSize: 12, marginTop: 2, ...Typography.default() },
    diffBtn: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 7 },
    diffBtnText: { fontSize: 12, ...Typography.default('semiBold') },
    closeBtn: { padding: 4, borderRadius: 6 },
    diffDrawer: { borderBottomWidth: 1 },
    scroller: { flex: 1 },
    blameRow: { flexDirection: 'row', alignItems: 'stretch', minHeight: 22 },
    gutter: {
        width: 215,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 10,
        borderRightWidth: StyleSheet.hairlineWidth,
    },
    sha: { width: 54, fontSize: 11, ...Typography.mono() },
    author: { flex: 1, minWidth: 0, fontSize: 11.5, ...Typography.default() },
    time: { width: 34, fontSize: 11, textAlign: 'right', ...Typography.mono() },
    lineNumWrap: { width: 44, paddingRight: 10, alignItems: 'flex-end', justifyContent: 'center' },
    lineNum: { fontSize: 11.5, ...Typography.mono() },
    code: { fontSize: 13, lineHeight: 21, paddingRight: 20, ...Typography.mono() },
}));
