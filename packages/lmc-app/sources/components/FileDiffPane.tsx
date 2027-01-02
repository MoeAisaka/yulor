/**
 * The uncommitted changes of one file, shown in place inside the file reader.
 * Same git command and diff engine as the all-files diff; only the scope differs.
 */
import * as React from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { DiffFileView } from '@/components/diff/DiffFileView';
import { useDiffDocument, type DiffSource } from '@/components/diff/useDiffDocument';
import { storage, useSession, useSessionGitStatusFiles } from '@/sync/storage';
import { sessionBash, sessionReadFile } from '@/sync/ops';
import { getGitStatusFiles, type GitFileStatus } from '@/sync/gitStatusFiles';
import { buildGitDiffCommand } from '@/utils/gitDiffCommand';
import { resolveSessionFilePath } from '@/utils/sessionFileLinks';
import { decodeBase64ToBytes } from '@/utils/lmc/fileKinds';
import { toSessionRelativePath } from '@/utils/lmc/sessionRelativePath';
import { t } from '@/text';

/**
 * The git entry for this file, whichever way its path is spelled; null when it is unchanged.
 * Status is re-read when the file or its saved `revision` changes. No focus hook here:
 * the reader also lives in dialogs outside the navigator.
 */
export function useFileGitChange(
    sessionId: string,
    filePath: string,
    sessionRoot: string | null | undefined,
    { enabled, revision }: { enabled: boolean; revision: string | null },
): GitFileStatus | null {
    const status = useSessionGitStatusFiles(sessionId);
    React.useEffect(() => {
        if (!enabled) return;
        const pathKey = storage.getState().getSessionPathKey(sessionId);
        if (!pathKey) return;
        let cancelled = false;
        getGitStatusFiles(sessionId)
            .then((next) => { if (!cancelled) storage.getState().applyGitStatusFiles(pathKey, next); })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [sessionId, filePath, enabled, revision]);
    return React.useMemo(() => {
        const wanted = toSessionRelativePath(filePath, sessionRoot);
        const matches = [...(status?.unstagedFiles ?? []), ...(status?.stagedFiles ?? [])]
            .filter((file) => toSessionRelativePath(file.fullPath, sessionRoot) === wanted);
        // A deleted file has no reader to switch from.
        return matches.find((file) => file.status !== 'deleted') ?? null;
    }, [status, filePath, sessionRoot]);
}

type Loaded = { source: DiffSource } | { error: string } | null;

export const FileDiffPane = React.memo(function FileDiffPane({ sessionId, change }: { sessionId: string; change: GitFileStatus }) {
    const { theme } = useUnistyles();
    const sessionRoot = useSession(sessionId)?.metadata?.path ?? null;
    const truncated = useSessionGitStatusFiles(sessionId)?.truncated;
    const [loaded, setLoaded] = React.useState<Loaded>(null);
    const signature = `${change.fullPath}|${change.status}|${change.isStaged ? 1 : 0}|${change.linesAdded}|${change.linesRemoved}`;

    React.useEffect(() => {
        let cancelled = false;
        const load = async (): Promise<Loaded> => {
            const resolved = sessionRoot ? resolveSessionFilePath(change.fullPath, sessionRoot) : null;
            if (!sessionRoot || !resolved?.withinSessionRoot || !resolved.relativePath) return { error: t('files.failedToRead') };
            if (change.status === 'untracked') {
                const res = await sessionReadFile(sessionId, resolved.absolutePath);
                if (!res.success || res.content === undefined) return { error: res.error || t('files.failedToRead') };
                const contents = new TextDecoder().decode(decodeBase64ToBytes(res.content));
                return { source: { kind: 'contents', path: change.fullPath, oldText: '', newText: contents } };
            }
            const res = await sessionBash(sessionId, { command: buildGitDiffCommand(resolved.relativePath), cwd: sessionRoot, timeout: 5000 });
            if (res.truncated) return { error: t('codeReader.resultsTruncated') };
            if (!res.success) return { error: res.error || t('files.failedToRead') };
            return { source: { kind: 'patch', patch: res.stdout ?? '' } };
        };
        load()
            .catch((error): Loaded => ({ error: error instanceof Error ? error.message : t('files.failedToRead') }))
            .then((next) => { if (!cancelled) setLoaded(next); });
        return () => { cancelled = true; };
    }, [sessionId, sessionRoot, signature]);

    const doc = useDiffDocument(loaded && 'source' in loaded ? loaded.source : null);

    if (!loaded) {
        return <View style={styles.centered}><ActivityIndicator size="small" color={theme.colors.textSecondary} /></View>;
    }
    if ('error' in loaded) {
        return <View style={styles.centered}><Text style={styles.message}>{loaded.error}</Text></View>;
    }
    if (doc.files.length === 0) {
        return <View style={styles.centered}><Text style={styles.message}>{truncated ? t('codeReader.resultsTruncated') : t('diff.noChanges')}</Text></View>;
    }
    return (
        <ScrollView style={styles.scroll} testID="file-diff-pane">
            {doc.files.map((file, index) => (
                <DiffFileView key={`${file.path}:${index}`} file={file} wrap collapseAfter={600} selectable />
            ))}
        </ScrollView>
    );
});

const styles = StyleSheet.create((theme) => ({
    scroll: { flex: 1, minHeight: 0 },
    centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 20 },
    message: { fontSize: 13, textAlign: 'center', color: theme.colors.textSecondary, ...Typography.default() },
}));
