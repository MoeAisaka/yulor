import * as React from 'react';
import { View, ActivityIndicator, Platform, ScrollView, useWindowDimensions } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { BusySlot } from '@/components/ui/BusySlot';
import { Ionicons } from '@expo/vector-icons';
import { Text } from '@/components/StyledText';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { Typography } from '@/constants/Typography';
import { DiffFilesList, type DiffFileItem } from '@/components/diff/DiffFilesList';
import { GitCommitBar } from '@/components/diff/GitCommitBar';
import { CrossModelReviewBar } from '@/components/diff/CrossModelReviewBar';
import {
    computeDiffScopeCounts,
    extractLastTurnTouchedPaths,
    filterDiffFilesByScope,
    formatDiffReviewFeedback,
    type CrossModelReviewFinding,
    type DiffReviewComment,
    type DiffReviewScope,
} from '@/components/diff/diffReview';
import { countPatchStats } from '@/components/diff/engine/stats';
import { buildGitDiffCommand, buildGitShowBase64Command, FULL_FILE_CONTEXT } from '@/utils/gitDiffCommand';
import { imageDataUri, isImagePath } from '@/utils/imageFiles';
import { completeDiffOutput } from './completeDiffOutput';
import { sessionBash, sessionReadFile } from '@/sync/ops';
import { sync } from '@/sync/sync';
import { showToast } from '@/components/lmc/Toast';
import { getGitStatusFiles } from '@/sync/gitStatusFiles';
import { storage, useSessionGitStatusFiles, useSessionMessages, useSettingMutable } from '@/sync/storage';
import { extractSingleHunkPatch, revertSessionGitFile, revertSessionGitHunk, stageSessionGitFile, unstageSessionGitFile } from '@/sync/workspaceFeatures';
import { useWorkspaceBus } from '@/components/lmc/workspaceBusStore';
import { openCheckpointsDialog } from '@/components/lmc/CheckpointsDialog';
import { lmcColors } from '@/components/lmc/lmcColors';
import { Modal } from '@/modal';
import { resolveSessionFilePath } from '@/utils/sessionFileLinks';
import { GitFileStatus } from '@/sync/gitStatusFiles';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { t } from '@/text';

interface AllFilesDiffViewProps {
    sessionId: string;
    /** When set, auto-scroll to this file */
    scrollToFile?: string | null;
    /** Publishes the right-side controls (file count + diff style toggle) into the chat header. */
    onHeaderRightSlotChange: (slot: React.ReactNode) => void;
    /** Optional hook invoked after formatted line-review comments are inserted into the composer. */
    onAfterSendComments?: () => void;
}

type DiffContent =
    | { kind: 'patch'; patch: string }
    | { kind: 'newFile'; contents: string }
    | { kind: 'image'; before: string | null; after: string | null };

/** Lines in a blob, not counting the terminator after the last one. */
function countLines(text: string): number {
    if (text === '') return 0;
    return text.endsWith('\n') ? text.split('\n').length - 1 : text.split('\n').length;
}

type FileDiffResult = {
    file: GitFileStatus;
    content: DiffContent | null;
    error: string | null;
};

/**
 * Loads all diffs in parallel, then renders them in a single ScrollView.
 * Shows a global loading spinner until all diffs are fetched to prevent layout jumps.
 */
export const AllFilesDiffView = React.memo(function AllFilesDiffView({
    sessionId,
    scrollToFile,
    onHeaderRightSlotChange,
    onAfterSendComments,
}: AllFilesDiffViewProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { width: windowWidth } = useWindowDimensions();
    const status = useSessionGitStatusFiles(sessionId);
    const gitStatusFiles = status?.truncated ? null : status;
    const { messages } = useSessionMessages(sessionId);
    const [diffStyle, setDiffStyle] = useSettingMutable('diffStyle');
    // Files the reader asked to see in full, and whether whitespace-only
    // changes are folded away. Both change the git command, so both take part
    // in the fetch signature below.
    const [expandedPaths, setExpandedPaths] = React.useState<Set<string>>(() => new Set());
    const [ignoreWhitespace, setIgnoreWhitespace] = React.useState(false);
    const [scope, setScope] = React.useState<DiffReviewScope>('all');
    const [viewedPaths, setViewedPaths] = React.useState<Set<string>>(() => new Set());
    const [comments, setComments] = React.useState<DiffReviewComment[]>([]);
    const [sendingComments, setSendingComments] = React.useState(false);
    const [reviewFindings, setReviewFindings] = React.useState<CrossModelReviewFinding[]>([]);
    const [selectedReviewFindingIds, setSelectedReviewFindingIds] = React.useState<Set<string>>(() => new Set());

    const handleReviewFindingsChange = React.useCallback((next: CrossModelReviewFinding[]) => {
        setReviewFindings(next);
        setSelectedReviewFindingIds(new Set(next.map(f => f.id)));
    }, []);

    const handleToggleReviewFinding = React.useCallback((id: string) => {
        setSelectedReviewFindingIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    }, []);

    const expandContext = React.useCallback((path: string) => {
        setExpandedPaths((prev) => {
            if (prev.has(path)) return prev;
            const next = new Set(prev);
            next.add(path);
            return next;
        });
    }, []);

    const toggleViewed = React.useCallback((path: string) => {
        setViewedPaths((prev) => {
            const next = new Set(prev);
            if (next.has(path)) next.delete(path);
            else next.add(path);
            return next;
        });
    }, []);

    const addComment = React.useCallback((draft: Omit<DiffReviewComment, 'id' | 'createdAt'>) => {
        setComments((prev) => [
            ...prev,
            {
                ...draft,
                id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                createdAt: Date.now(),
            },
        ]);
    }, []);

    const deleteComment = React.useCallback((commentId: string) => {
        setComments((prev) => prev.filter((c) => c.id !== commentId));
    }, []);

    const sendCommentsToChat = React.useCallback(() => {
        const formatted = formatDiffReviewFeedback(comments);
        if (!formatted) return;
        useWorkspaceBus.getState().insertIntoComposer(sessionId, formatted);
        setComments([]);
        onAfterSendComments?.();
    }, [comments, sessionId, onAfterSendComments]);

    const sendCommentsDirectToAgent = React.useCallback(async () => {
        if (sendingComments) return;
        const formatted = formatDiffReviewFeedback(comments);
        if (!formatted) return;
        setSendingComments(true);
        try {
            const outcome = await sync.sendMessage(sessionId, formatted);
            if (outcome === 'rejected' || outcome === 'cancelled') return;
            setComments([]);
            showToast(t('lmc.workspace.diffSentDirectToast'), 'info');
            onAfterSendComments?.();
        } catch (err) {
            showToast(err instanceof Error ? err.message : t('common.error'), 'error');
        } finally {
            setSendingComments(false);
        }
    }, [comments, onAfterSendComments, sendingComments, sessionId]);

    const sessionPathForScope = storage.getState().sessions[sessionId]?.metadata?.path ?? null;
    const lastTurnPaths = React.useMemo(
        () => extractLastTurnTouchedPaths(messages, sessionPathForScope),
        [messages, sessionPathForScope],
    );
    const scopeCounts = React.useMemo(
        () => computeDiffScopeCounts(gitStatusFiles, lastTurnPaths, sessionPathForScope),
        [gitStatusFiles, lastTurnPaths, sessionPathForScope],
    );
    const allFiles = React.useMemo(
        () => filterDiffFilesByScope(gitStatusFiles, 'all', lastTurnPaths, sessionPathForScope),
        [gitStatusFiles, lastTurnPaths, sessionPathForScope],
    );
    const files = React.useMemo(
        () => filterDiffFilesByScope(gitStatusFiles, scope, lastTurnPaths, sessionPathForScope),
        [gitStatusFiles, scope, lastTurnPaths, sessionPathForScope],
    );
    const viewedInScope = React.useMemo(
        () => files.reduce((count, file) => count + (viewedPaths.has(file.fullPath) ? 1 : 0), 0),
        [files, viewedPaths],
    );

    // Per-file diff cache keyed by fullPath. Reconciled incrementally as the
    // file set changes so the rendered ScrollView keeps its scroll position and
    // existing diff sections stay on screen while updated files refresh in the
    // background.
    const [resultsMap, setResultsMap] = React.useState<Map<string, FileDiffResult>>(() => new Map());
    // Signature of the last fetched version per fullPath. If the signature
    // (status + linesAdded + linesRemoved + isStaged) hasn't changed, the diff
    // for that file doesn't need to be re-fetched.
    const fetchedSignatures = React.useRef<Map<string, string>>(new Map());
    const inFlight = React.useRef<Set<string>>(new Set());
    // Track whether we've ever populated results — only show the global spinner
    // on the very first load, not on subsequent file-set changes.
    const [hasLoadedOnce, setHasLoadedOnce] = React.useState(false);

    const fileSignature = (f: GitFileStatus) =>
        `${f.status}|${f.isStaged ? 1 : 0}|${f.linesAdded}|${f.linesRemoved}`
        + `|${expandedPaths.has(f.fullPath) ? 'full' : 'near'}|${ignoreWhitespace ? 'w' : ''}`;

    React.useEffect(() => {
        if (allFiles.length === 0) {
            // Drop everything; nothing to fetch.
            if (resultsMap.size > 0) setResultsMap(new Map());
            fetchedSignatures.current.clear();
            inFlight.current.clear();
            setHasLoadedOnce(true);
            return;
        }

        const session = storage.getState().sessions[sessionId];
        const sessionPath = session?.metadata?.path ?? null;

        // Reconcile keyed cache: drop files no longer present.
        const nextKeys = new Set(allFiles.map((f) => f.fullPath));
        let mapChanged = false;
        const reconciled = new Map(resultsMap);
        for (const key of reconciled.keys()) {
            if (!nextKeys.has(key)) {
                reconciled.delete(key);
                fetchedSignatures.current.delete(key);
                inFlight.current.delete(key);
                mapChanged = true;
            }
        }
        if (mapChanged) setResultsMap(reconciled);

        // Identify which files need a (re-)fetch.
        const toFetch = allFiles.filter((f) => {
            if (inFlight.current.has(f.fullPath)) return false;
            const prev = fetchedSignatures.current.get(f.fullPath);
            return prev !== fileSignature(f);
        });

        if (toFetch.length === 0) {
            if (!hasLoadedOnce) setHasLoadedOnce(true);
            return;
        }

        let cancelled = false;

        for (const file of toFetch) {
            inFlight.current.add(file.fullPath);
            fetchedSignatures.current.set(file.fullPath, fileSignature(file));
        }

        (async () => {
            const fetched = await Promise.all(
                toFetch.map(async (file): Promise<FileDiffResult> => {
                    if (!sessionPath) {
                        return { file, content: null, error: 'No session path' };
                    }
                    const resolved = resolveSessionFilePath(file.fullPath, sessionPath);
                    const gitDiffPath = resolved?.withinSessionRoot ? resolved.relativePath : null;
                    if (!gitDiffPath || !resolved) {
                        return { file, content: null, error: 'File is outside the session root.' };
                    }

                    try {
                        // Images diff as pictures, not as text — read both sides
                        // rather than asking git for a patch it can't produce.
                        if (isImagePath(file.fullPath)) {
                            const [head, working] = await Promise.all([
                                file.status === 'untracked'
                                    ? Promise.resolve(null)
                                    : sessionBash(sessionId, {
                                        command: buildGitShowBase64Command(gitDiffPath),
                                        cwd: sessionPath,
                                        timeout: 8000,
                                    }).catch(() => null).then(completeDiffOutput),
                                file.status === 'deleted'
                                    ? Promise.resolve(null)
                                    : sessionReadFile(sessionId, resolved.absolutePath)
                                        .then((r) => (r.success ? r.content ?? null : null))
                                        .catch(() => null),
                            ]);
                            return {
                                file,
                                content: {
                                    kind: 'image',
                                    before: head ? imageDataUri(file.fullPath, head) : null,
                                    after: working ? imageDataUri(file.fullPath, working) : null,
                                },
                                error: null,
                            };
                        }

                        if (file.status === 'untracked') {
                            // Use the native sessionReadFile RPC instead of `cat`
                            // — `cat` doesn't behave the same on Windows
                            // (PowerShell aliases it to Get-Content which
                            // doesn't accept `--`), and shelling out for a
                            // plain read is slower anyway.
                            const res = await sessionReadFile(sessionId, resolved.absolutePath);
                            if (!res.success || !res.content) {
                                return { file, content: null, error: res.error || 'Failed to read file' };
                            }
                            let contents: string;
                            try {
                                const binary = atob(res.content);
                                const bytes = new Uint8Array(binary.length);
                                for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
                                contents = new TextDecoder().decode(bytes);
                            } catch {
                                return { file, content: null, error: 'Failed to decode file' };
                            }
                            return { file, content: { kind: 'newFile', contents }, error: null };
                        }

                        const res = await sessionBash(sessionId, {
                            command: buildGitDiffCommand(gitDiffPath, {
                                contextLines: expandedPaths.has(file.fullPath) ? FULL_FILE_CONTEXT : undefined,
                                ignoreWhitespace,
                            }),
                            cwd: sessionPath,
                            timeout: 5000,
                        });
                        if (!res.success) {
                            return { file, content: null, error: res.error || 'Failed to fetch diff' };
                        }
                        return { file, content: { kind: 'patch', patch: completeDiffOutput(res) ?? '' }, error: null };
                    } catch (err) {
                        return { file, content: null, error: err instanceof Error ? err.message : 'Failed to fetch diff' };
                    }
                })
            );

            if (cancelled) return;

            setResultsMap((prev) => {
                const next = new Map(prev);
                for (const r of fetched) {
                    next.set(r.file.fullPath, r);
                }
                return next;
            });
            for (const r of fetched) {
                inFlight.current.delete(r.file.fullPath);
            }
            setHasLoadedOnce(true);
        })();

        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [sessionId, allFiles, expandedPaths, ignoreWhitespace]);

    // Initial-mount spinner: only show until results have ever been populated.
    const loading = !hasLoadedOnce && resultsMap.size === 0 && allFiles.length > 0;

    // Items for the unified renderer. Stats start from git status so a file that
    // hasn't been fetched (or is collapsed) still shows a header, then get
    // recounted from the content once it arrives: `git status` reports no line
    // counts at all for untracked files, which left every new file claiming
    // zero changed lines.
    const diffItems = React.useMemo<DiffFileItem[]>(() => files.map((file) => {
        const result = resultsMap.get(file.fullPath);
        const content = result?.content ?? null;
        const stats = !content || content.kind === 'image'
            ? { additions: file.linesAdded, deletions: file.linesRemoved }
            : content.kind === 'patch'
                ? countPatchStats(content.patch)
                : { additions: countLines(content.contents), deletions: 0 };
        return {
            path: file.fullPath,
            isStaged: file.isStaged,
            kind: file.status === 'untracked' ? 'added' : file.status === 'deleted' ? 'deleted' : 'modified',
            additions: stats.additions,
            deletions: stats.deletions,
            error: result?.error ?? null,
            image: content?.kind === 'image'
                ? { before: content.before, after: content.after }
                : undefined,
            source: !content || content.kind === 'image' ? null
                : content.kind === 'patch'
                    ? { kind: 'patch', patch: content.patch }
                    : { kind: 'contents', path: file.fullPath, oldText: '', newText: content.contents },
        };
    }), [files, resultsMap]);

    const sessionObj = storage.getState().sessions[sessionId];
    const isSharedRestricted = Boolean(sessionObj?.shared && !sessionObj.accessActions?.includes('send'));

    const refreshGitStatus = React.useCallback(async () => {
        const pathKey = storage.getState().getSessionPathKey(sessionId);
        if (!pathKey) return;
        try {
            const next = await getGitStatusFiles(sessionId);
            fetchedSignatures.current.clear();
            storage.getState().applyGitStatusFiles(pathKey, next);
        } catch {}
    }, [sessionId]);

    const handleRevertFile = React.useCallback(async (filePath: string) => {
        if (isSharedRestricted) return;
        const ok = await Modal.confirm(
            t('lmc.workspace.diffRevertFileTitle'),
            t('lmc.workspace.diffRevertFileBody', { path: filePath }),
            {
                confirmText: t('lmc.workspace.diffRevertFile'),
                cancelText: t('common.cancel'),
                destructive: true,
            },
        );
        if (!ok) return;
        const res = await revertSessionGitFile(sessionId, filePath);
        if (!res.ok) {
            Modal.alert(t('common.error'), res.error || 'Failed to revert file');
            return;
        }
        fetchedSignatures.current.delete(filePath);
        await refreshGitStatus();
    }, [isSharedRestricted, refreshGitStatus, sessionId]);

    const handleRevertHunk = React.useCallback(async (filePath: string, hunkIndex: number) => {
        if (isSharedRestricted) return;
        const entry = resultsMap.get(filePath);
        if (!entry?.content || entry.content.kind !== 'patch') return;
        const patch = extractSingleHunkPatch(entry.content.patch, hunkIndex);
        if (!patch) return;
        const ok = await Modal.confirm(
            t('lmc.workspace.diffRevertHunkTitle'),
            t('lmc.workspace.diffRevertHunkBody'),
            {
                confirmText: t('lmc.workspace.diffRevertHunk'),
                cancelText: t('common.cancel'),
                destructive: true,
            },
        );
        if (!ok) return;
        const res = await revertSessionGitHunk(sessionId, filePath, patch);
        if (!res.ok) {
            Modal.alert(t('common.error'), res.error || 'Failed to revert hunk');
            return;
        }
        fetchedSignatures.current.delete(filePath);
        await refreshGitStatus();
    }, [isSharedRestricted, refreshGitStatus, resultsMap, sessionId]);

    const handleStageFile = React.useCallback(async (filePath: string, staged: boolean) => {
        const res = staged ? await unstageSessionGitFile(sessionId, filePath) : await stageSessionGitFile(sessionId, filePath);
        if (!res.ok) Modal.alert(t('common.error'), res.error || 'Git action failed');
        else await refreshGitStatus();
    }, [refreshGitStatus, sessionId]);

    // Publish header right-slot controls (checkpoints + file count + diff style toggle) into the chat header.
    React.useEffect(() => {
        onHeaderRightSlotChange(status?.truncated ? null :
            <DiffHeaderRight
                fileCount={files.length}
                diffStyle={diffStyle}
                onDiffStyleChange={setDiffStyle}
                ignoreWhitespace={ignoreWhitespace}
                onIgnoreWhitespaceChange={setIgnoreWhitespace}
                onOpenCheckpoints={isSharedRestricted ? undefined : () => openCheckpointsDialog(sessionId, refreshGitStatus)}
            />
        );
        return () => onHeaderRightSlotChange(null);
    }, [status?.truncated, files.length, diffStyle, setDiffStyle, ignoreWhitespace, isSharedRestricted, sessionId, refreshGitStatus, onHeaderRightSlotChange]);

    if (status?.truncated || (allFiles.length === 0 && !loading)) {
        return (
            <View style={[styles.outer, { backgroundColor: theme.colors.surface }]}>
                <View style={styles.centered}>
                    <Text style={{ color: theme.colors.textSecondary, ...Typography.default() }}>
                        {status?.truncated ? t('codeReader.resultsTruncated') : t('files.noChanges')}
                    </Text>
                </View>
            </View>
        );
    }

    const scopeTabs: Array<{ id: DiffReviewScope; label: string; count: number }> = [
        { id: 'all', label: t('lmc.workspace.diffScopeAll'), count: scopeCounts.all },
        { id: 'lastTurn', label: t('lmc.workspace.diffScopeLastTurn'), count: scopeCounts.lastTurn },
        { id: 'unstaged', label: t('lmc.workspace.diffScopeUnstaged'), count: scopeCounts.unstaged },
        { id: 'staged', label: t('lmc.workspace.diffScopeStaged'), count: scopeCounts.staged },
    ];

    return (
        <View style={[styles.outer, { backgroundColor: theme.colors.surface }]}>
            <View
                testID="diff-review-toolbar"
                style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    borderBottomWidth: 1,
                    borderBottomColor: theme.colors.divider,
                    backgroundColor: theme.colors.surfaceHigh,
                }}
            >
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    {scopeTabs.map((tab) => {
                        const active = scope === tab.id;
                        return (
                            <Pressable
                                key={tab.id}
                                testID={`diff-scope-${tab.id}`}
                                accessibilityRole="tab"
                                accessibilityState={{ selected: active }}
                                onPress={() => setScope(tab.id)}
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 5,
                                    paddingHorizontal: 10,
                                    paddingVertical: 5,
                                    borderRadius: 999,
                                    borderWidth: 1,
                                    borderColor: active ? colors.brand : theme.colors.divider,
                                    backgroundColor: active ? `${colors.brand}1A` : theme.colors.surface,
                                }}
                            >
                                <StableTabLabel
                                    label={tab.label}
                                    active={active}
                                    color={active ? colors.brand : theme.colors.text}
                                    style={{ fontSize: 12 }}
                                />
                                <Text style={{ ...Typography.mono(), fontSize: 11, color: active ? colors.brand : theme.colors.textSecondary }}>
                                    {tab.count}
                                </Text>
                            </Pressable>
                        );
                    })}
                </ScrollView>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <Text testID="diff-viewed-progress" style={{ ...Typography.default('semiBold'), fontSize: 12, color: theme.colors.textSecondary }}>
                        {t('lmc.workspace.diffViewedProgress', { viewed: viewedInScope, total: files.length })}
                    </Text>
                </View>
            </View>
            <GitCommitBar sessionId={sessionId} branch={gitStatusFiles?.branch} stagedCount={gitStatusFiles?.totalStaged ?? 0} shared={Boolean(sessionObj?.shared)} onRefresh={() => void refreshGitStatus()} />
            <CrossModelReviewBar
                sessionId={sessionId}
                branch={gitStatusFiles?.branch}
                findings={reviewFindings}
                selectedIds={selectedReviewFindingIds}
                onFindingsChange={handleReviewFindingsChange}
                onToggleFinding={handleToggleReviewFinding}
                onSend={(text) => useWorkspaceBus.getState().insertIntoComposer(sessionId, text)}
            />
            {loading ? (
                <View style={styles.centered}>
                    <ActivityIndicator size="small" color={theme.colors.textSecondary} />
                </View>
            ) : (
                <DiffFilesList
                    items={diffItems}
                    scrollToPath={scrollToFile ?? null}
                    split={Platform.OS === 'web' && diffStyle === 'split' && windowWidth >= 768}
                    emptyText={t('files.noChanges')}
                    onExpandContext={expandContext}
                    defaultCollapsed
                    viewedPaths={viewedPaths}
                    onToggleViewed={toggleViewed}
                    comments={comments}
                    onAddComment={addComment}
                    onDeleteComment={deleteComment}
                    onRevertFile={isSharedRestricted ? undefined : handleRevertFile}
                    onRevertHunk={isSharedRestricted ? undefined : handleRevertHunk}
                    onStageFile={isSharedRestricted ? undefined : handleStageFile}
                    reviewFindings={reviewFindings}
                    selectedReviewFindingIds={selectedReviewFindingIds}
                    onToggleReviewFinding={handleToggleReviewFinding}
                />
            )}
            {comments.length > 0 && (
                <View
                    testID="diff-comments-submit-bar"
                    style={{
                        flexDirection: 'row',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        paddingHorizontal: 14,
                        paddingVertical: 10,
                        borderTopWidth: 1,
                        borderTopColor: theme.colors.divider,
                        backgroundColor: theme.colors.surfaceHigh,
                    }}
                >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Ionicons name="chatbubbles-outline" size={16} color={colors.brand} />
                        <Text style={{ ...Typography.default('semiBold'), fontSize: 13, color: theme.colors.text }}>
                            {t('lmc.workspace.diffAddComment')} · {comments.length}
                        </Text>
                    </View>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                        <Pressable
                            onPress={() => setComments([])}
                            style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 }}
                        >
                            <Text style={{ ...Typography.default('semiBold'), fontSize: 12.5, color: theme.colors.textSecondary }}>
                                {t('lmc.workspace.diffClearComments')}
                            </Text>
                        </Pressable>
                        <Pressable
                            testID="diff-insert-comments-button"
                            onPress={sendCommentsToChat}
                            style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 5,
                                paddingHorizontal: 11,
                                paddingVertical: 8,
                                borderRadius: 10,
                                borderWidth: 1,
                                borderColor: colors.brand,
                                backgroundColor: `${colors.brand}16`,
                            }}
                        >
                            <Text style={{ ...Typography.default('semiBold'), fontSize: 12.5, color: colors.brand }}>
                                {t('lmc.workspace.diffInsertComposer')}
                            </Text>
                        </Pressable>
                        <Pressable
                            testID="diff-send-comments-button"
                            disabled={sendingComments}
                            onPress={() => { void sendCommentsDirectToAgent(); }}
                            style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 6,
                                paddingHorizontal: 14,
                                paddingVertical: 8,
                                borderRadius: 10,
                                backgroundColor: colors.brand,
                                opacity: sendingComments ? 0.6 : 1,
                            }}
                        >
                            <BusySlot busy={sendingComments} color={colors.onBrand} gap={6}>
                                <Ionicons name="send-outline" size={14} color={colors.onBrand} />
                                <Text style={{ ...Typography.default('semiBold'), fontSize: 13, color: colors.onBrand }}>
                                    {t('lmc.workspace.diffSendDirect', { count: comments.length })}
                                </Text>
                            </BusySlot>
                        </Pressable>
                    </View>
                </View>
            )}
        </View>
    );
});

/** Right-side header controls for the diff overlay: file count + (web-only) Unified | Split toggle. */
const DiffHeaderRight = React.memo(function DiffHeaderRight({
    fileCount,
    diffStyle,
    onDiffStyleChange,
    ignoreWhitespace,
    onIgnoreWhitespaceChange,
    onOpenCheckpoints,
}: {
    fileCount: number;
    diffStyle: 'unified' | 'split';
    onDiffStyleChange: (v: 'unified' | 'split') => void;
    ignoreWhitespace: boolean;
    onIgnoreWhitespaceChange: (v: boolean) => void;
    onOpenCheckpoints?: () => void;
}) {
    const { theme } = useUnistyles();
    const { width: windowWidth } = useWindowDimensions();
    const compactCount = windowWidth < 520;
    const showDiffStyleToggle = Platform.OS === 'web' && windowWidth >= 768;
    return (
        <>
            {onOpenCheckpoints ? (
                <Pressable
                    testID="diff-open-checkpoints-button"
                    onPress={onOpenCheckpoints}
                    hitSlop={6}
                    accessibilityLabel={t('lmc.workspace.checkpointsTitle')}
                    style={({ pressed }) => [
                        styles.whitespaceToggle,
                        {
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 4,
                            backgroundColor: theme.colors.surfaceHigh,
                            borderColor: theme.colors.divider,
                            opacity: pressed ? 0.65 : 1,
                        },
                    ]}
                >
                    <Ionicons name="time-outline" size={13} color={theme.colors.text} />
                    <Text numberOfLines={1} style={{ ...Typography.default('semiBold'), fontSize: 12, color: theme.colors.text }}>
                        {t('lmc.workspace.checkpointsButton')}
                    </Text>
                </Pressable>
            ) : null}
            <Pressable
                onPress={() => onIgnoreWhitespaceChange(!ignoreWhitespace)}
                hitSlop={8}
                accessibilityLabel={t('diff.ignoreWhitespace')}
                style={({ pressed }) => [
                    styles.whitespaceToggle,
                    {
                        backgroundColor: ignoreWhitespace ? theme.colors.surfaceHigh : 'transparent',
                        borderColor: theme.colors.divider,
                        opacity: pressed ? 0.6 : 1,
                    },
                ]}
            >
                <Text style={[
                    styles.whitespaceToggleText,
                    { color: ignoreWhitespace ? theme.colors.text : theme.colors.textSecondary },
                ]}>
                    {'\u00B7\u2192'}
                </Text>
            </Pressable>
            <Text
                numberOfLines={1}
                accessibilityLabel={t('files.changedFiles', { count: fileCount })}
                style={[styles.headerRightCount, { color: theme.colors.textSecondary }]}
            >
                {compactCount ? `${fileCount}` : t('files.changedFiles', { count: fileCount })}
            </Text>
            {showDiffStyleToggle && (
                <DiffStyleToggle value={diffStyle} onChange={onDiffStyleChange} />
            )}
        </>
    );
});

const DiffStyleToggle = React.memo<{ value: 'unified' | 'split'; onChange: (v: 'unified' | 'split') => void }>(({ value, onChange }) => {
    const { theme } = useUnistyles();
    const buttonStyle = (active: boolean) => ({
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 6,
        backgroundColor: active ? theme.colors.surface : 'transparent',
    });
    return (
        <View style={[toggleStyles.container, { backgroundColor: theme.colors.groupped.background, borderColor: theme.colors.divider }]}>
            <Pressable onPress={() => onChange('unified')} style={buttonStyle(value === 'unified')}>
                <StableTabLabel label="Unified" active={value === 'unified'} color={value === 'unified' ? theme.colors.text : theme.colors.textSecondary} style={{ fontSize: 12 }} />
            </Pressable>
            <Pressable onPress={() => onChange('split')} style={buttonStyle(value === 'split')}>
                <StableTabLabel label="Split" active={value === 'split'} color={value === 'split' ? theme.colors.text : theme.colors.textSecondary} style={{ fontSize: 12 }} />
            </Pressable>
        </View>
    );
});

const toggleStyles = StyleSheet.create({
    container: {
        flexDirection: 'row',
        gap: 2,
        padding: 2,
        borderRadius: 8,
        borderWidth: StyleSheet.hairlineWidth,
    },
});

const styles = StyleSheet.create({
    outer: {
        flex: 1,
    },
    headerRightCount: {
        fontSize: 13,
        ...Typography.default(),
    },
    whitespaceToggle: {
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 6,
        borderWidth: StyleSheet.hairlineWidth,
    },
    whitespaceToggleText: {
        fontSize: 13,
        ...Typography.mono(),
    },
    centered: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
        padding: 20,
    },
});
