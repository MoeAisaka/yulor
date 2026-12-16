import * as React from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { DiffChunk } from '@/components/diff/DiffChunk';
import { lmcColors } from '@/components/lmc/lmcColors';
import { SmoothChevron, SmoothCollapsible } from '@/components/lmc/SmoothCollapsible';
import { t } from '@/text';
import {
    fetchCommitFileDiff,
    fetchFileHistory,
    formatRelativeUnixTime,
    type GitFileCommit,
} from './codeGitHistory';

interface GitHistoryViewProps {
    sessionId: string;
    filePath: string;
}

export const GitHistoryView = React.memo(function GitHistoryView({
    sessionId,
    filePath,
}: GitHistoryViewProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [commits, setCommits] = React.useState<GitFileCommit[]>([]);
    const [loading, setLoading] = React.useState(true);
    const [error, setError] = React.useState<string | null>(null);
    const [expandedSha, setExpandedSha] = React.useState<string | null>(null);
    const [diffs, setDiffs] = React.useState<Record<string, { loading: boolean; patch?: string; error?: string }>>({});

    React.useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        setExpandedSha(null);
        setDiffs({});
        void fetchFileHistory(sessionId, filePath).then((res) => {
            if (cancelled) return;
            setLoading(false);
            if (res.error) {
                setError(res.error);
                setCommits([]);
            } else {
                setCommits(res.commits);
            }
        });
        return () => { cancelled = true; };
    }, [sessionId, filePath]);

    const toggleCommit = React.useCallback((commit: GitFileCommit) => {
        setExpandedSha((prev) => {
            const next = prev === commit.sha ? null : commit.sha;
            if (next && !diffs[commit.sha]) {
                setDiffs((d) => ({ ...d, [commit.sha]: { loading: true } }));
                void fetchCommitFileDiff(sessionId, commit.sha, filePath).then((res) => {
                    setDiffs((d) => ({
                        ...d,
                        [commit.sha]: { loading: false, patch: res.patch, error: res.error },
                    }));
                });
            }
            return next;
        });
    }, [diffs, sessionId, filePath]);

    if (loading) {
        return (
            <View style={styles.centered}>
                <ActivityIndicator size="small" color={theme.colors.textSecondary} />
            </View>
        );
    }

    if (error || commits.length === 0) {
        return (
            <View style={styles.centered}>
                <Ionicons name="time-outline" size={28} color={theme.colors.textSecondary} />
                <Text style={[styles.emptyText, { color: theme.colors.textSecondary }]}>
                    {error || t('codeReader.noHistoryData')}
                </Text>
            </View>
        );
    }

    return (
        <ScrollView style={styles.scroller} contentContainerStyle={styles.content}>
            {commits.map((commit) => {
                const isExpanded = expandedSha === commit.sha;
                const diffState = diffs[commit.sha];
                return (
                    <View key={commit.sha} style={[styles.card, { borderColor: theme.colors.divider, backgroundColor: theme.colors.surface }]}>
                        <Pressable dataSet={{ yulorHover: 'inset' }}
                            onPress={() => toggleCommit(commit)}
                            style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.colors.surfacePressed }]}
                        >
                            <View style={[styles.shaPill, { backgroundColor: `${colors.brand}1F` }]}>
                                <Text style={[styles.shaText, { color: colors.brandInk }]}>{commit.shortSha}</Text>
                            </View>
                            <View style={{ flex: 1, minWidth: 0 }}>
                                <Text numberOfLines={2} style={[styles.subject, { color: theme.colors.text }]}>
                                    {commit.subject}
                                </Text>
                                <Text numberOfLines={1} style={[styles.meta, { color: theme.colors.textSecondary }]}>
                                    {commit.author} · {formatRelativeUnixTime(commit.timestamp)}
                                </Text>
                            </View>
                            <SmoothChevron
                                expanded={isExpanded}
                                mode="down-up"
                                size={16}
                                color={theme.colors.textSecondary}
                            />
                        </Pressable>

                        <SmoothCollapsible expanded={isExpanded} unmountWhenCollapsed>
                            <View style={[styles.diffBody, { borderTopColor: theme.colors.divider }]}>
                                {diffState?.loading ? (
                                    <View style={{ padding: 16, alignItems: 'center' }}>
                                        <ActivityIndicator size="small" color={theme.colors.textSecondary} />
                                    </View>
                                ) : diffState?.error || !diffState?.patch?.trim() ? (
                                    <Text style={[styles.emptyText, { padding: 14, color: theme.colors.textSecondary }]}>
                                        {diffState?.error || t('codeReader.noCommitDiff')}
                                    </Text>
                                ) : (
                                    <DiffChunk fileName={filePath} patch={diffState.patch} collapseAfter={500} />
                                )}
                            </View>
                        </SmoothCollapsible>
                    </View>
                );
            })}
        </ScrollView>
    );
});

const styles = StyleSheet.create((theme) => ({
    scroller: { flex: 1 },
    content: { padding: 14, gap: 10 },
    centered: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 10, padding: 24 },
    emptyText: { fontSize: 13, textAlign: 'center', ...Typography.default() },
    card: { borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
    row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 10 },
    shaPill: { paddingHorizontal: 7, paddingVertical: 3, borderRadius: 6 },
    shaText: { fontSize: 11.5, ...Typography.mono() },
    subject: { fontSize: 13, ...Typography.default('semiBold') },
    meta: { fontSize: 11.5, marginTop: 2, ...Typography.default() },
    diffBody: { borderTopWidth: StyleSheet.hairlineWidth },
}));
