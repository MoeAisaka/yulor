import { Text } from '@/components/StyledText';
/**
 * The pull-request view: every changed file, one after another.
 *
 * Files are the virtualization unit. That keeps each file's horizontal scroll
 * and pinned gutter intact (they'd break if rows were list items), while still
 * meaning a 60-file changeset only ever mounts the handful of sections near the
 * viewport.
 *
 * Sections take a *source*, not a built document, so parsing and highlighting
 * happen as a section scrolls into view rather than all at once up front — the
 * difference between a 300ms stall and no stall at all on a large changeset.
 * Header stats come from the caller (git already knows them), so a collapsed
 * file costs nothing.
 */

import * as React from 'react';
import { ActivityIndicator, Platform, TextInput, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { FlashList, type FlashListRef } from '@shopify/flash-list';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { layout } from '@/components/layout';
import { DiffFileHeader, type DiffFileSummary } from './DiffFileHeader';
import { DiffFileView } from './DiffFileView';
import { SmoothCollapsible } from '@/components/lmc/SmoothCollapsible';
import { useDiffPalette } from './DiffPalette';
import { useDiffDocument, type DiffSource } from './useDiffDocument';
import { DiffImageView } from './DiffImageView';
import type { CrossModelReviewFinding, DiffReviewComment } from './diffReview';

export interface DiffFileItem extends DiffFileSummary {
    isStaged?: boolean;
    /** Stable identity; defaults to `path` when omitted. */
    key?: string;
    /** Null while the patch is still being fetched. */
    source: DiffSource | null;
    /** Set instead of `source` for files that are pictures rather than text. */
    image?: { before: string | null; after: string | null };
    error?: string | null;
}

export interface DiffFilesListProps {
    items: DiffFileItem[];
    /** Scrolls to this path once the list has it. */
    scrollToPath?: string | null;
    showLineNumbers?: boolean;
    wrap?: boolean;
    /** Side-by-side layout. Only makes sense on wide screens. */
    split?: boolean;
    fontSize?: number;
    header?: React.ReactNode;
    /** Files with more changed lines than this start collapsed. */
    autoCollapseAbove?: number;
    /**
     * Start every file collapsed, so the screen opens as a list of what
     * changed rather than a wall of code to scroll past.
     */
    defaultCollapsed?: boolean;
    /** Overrides the default "no changes" copy. */
    emptyText?: string;
    /**
     * Called when the reader taps an "N unchanged lines" separator, with the
     * file it belongs to. Callers that can re-fetch a wider diff pass this.
     */
    onExpandContext?: (path: string) => void;
    /** Files marked as reviewed ("已阅"). */
    viewedPaths?: ReadonlySet<string>;
    onToggleViewed?: (path: string) => void;
    /** Inline review comments across files. */
    comments?: readonly DiffReviewComment[];
    onAddComment?: (comment: Omit<DiffReviewComment, 'id' | 'createdAt'>) => void;
    onDeleteComment?: (commentId: string) => void;
    /** Optional per-file discard/revert handler. */
    onRevertFile?: (path: string) => void;
    /** Optional per-hunk revert handler (receives file path and 0-based hunk index). */
    onRevertHunk?: (path: string, hunkIndex: number) => void;
    onStageFile?: (path: string, staged: boolean) => void;
    /** Inline cross-model review findings matched to files in this diff list. */
    reviewFindings?: readonly CrossModelReviewFinding[];
    selectedReviewFindingIds?: ReadonlySet<string>;
    onToggleReviewFinding?: (id: string) => void;
}

export const DiffFilesList = React.memo(function DiffFilesList({
    items,
    scrollToPath,
    showLineNumbers = true,
    wrap = false,
    split = false,
    fontSize,
    header,
    autoCollapseAbove = 2000,
    defaultCollapsed = false,
    emptyText,
    onExpandContext,
    viewedPaths,
    onToggleViewed,
    comments,
    onAddComment,
    onDeleteComment,
    onRevertFile,
    onRevertHunk,
    onStageFile,
    reviewFindings,
    selectedReviewFindingIds,
    onToggleReviewFinding,
}: DiffFilesListProps) {
    const palette = useDiffPalette();
    const listRef = React.useRef<FlashListRef<DiffFileItem>>(null);
    const [overrides, setOverrides] = React.useState<Record<string, boolean>>({});

    const toggle = React.useCallback((path: string, current: boolean) => {
        setOverrides((prev) => ({ ...prev, [path]: !current }));
    }, []);

    const handleToggleViewed = React.useCallback((path: string) => {
        if (!onToggleViewed) return;
        const wasViewed = viewedPaths?.has(path) ?? false;
        onToggleViewed(path);
        if (!wasViewed) {
            setOverrides((prev) => ({ ...prev, [path]: true }));
        }
    }, [onToggleViewed, viewedPaths]);

    const commentsByPath = React.useMemo(() => {
        const map = new Map<string, DiffReviewComment[]>();
        if (!comments) return map;
        for (const comment of comments) {
            const list = map.get(comment.filePath) ?? [];
            list.push(comment);
            map.set(comment.filePath, list);
        }
        return map;
    }, [comments]);

    const reviewFindingsByPath = React.useMemo(() => {
        const map = new Map<string, CrossModelReviewFinding[]>();
        if (!reviewFindings) return map;
        for (const finding of reviewFindings) {
            const key = finding.file.replace(/\\/g, '/').replace(/^\.\//, '');
            const list = map.get(key) ?? [];
            list.push(finding);
            map.set(key, list);
        }
        return map;
    }, [reviewFindings]);

    React.useEffect(() => {
        if (!scrollToPath) return;
        const index = items.findIndex((f) => f.path === scrollToPath);
        if (index < 0) return;
        const id = requestAnimationFrame(() => {
            listRef.current?.scrollToIndex({ index, animated: true });
        });
        return () => cancelAnimationFrame(id);
    }, [scrollToPath, items]);

    const renderItem = React.useCallback(({ item }: { item: DiffFileItem }) => {
        const tooBig = item.additions + item.deletions > autoCollapseAbove;
        const collapsed = overrides[item.path] ?? (defaultCollapsed || tooBig);
        const fileComments = commentsByPath.get(item.path) ?? [];
        const normalizedPath = item.path.replace(/\\/g, '/').replace(/^\.\//, '');
        const fileFindings = reviewFindingsByPath.get(normalizedPath) ?? [];
        const isViewed = viewedPaths?.has(item.path) ?? false;
        return (
            <FileSection
                item={item}
                collapsed={collapsed}
                // The "N changed lines" line explains why a file is closed when
                // its size forced it. When everything starts closed it explains
                // nothing and doubles the height of the list, so it is dropped.
                showSizeHint={collapsed && tooBig}
                onToggle={() => toggle(item.path, collapsed)}
                showLineNumbers={showLineNumbers}
                wrap={wrap}
                split={split}
                fontSize={fontSize}
                highlighted={scrollToPath === item.path}
                onExpandContext={onExpandContext}
                viewed={isViewed}
                onToggleViewed={onToggleViewed ? () => handleToggleViewed(item.path) : undefined}
                comments={fileComments}
                onAddComment={onAddComment}
                onDeleteComment={onDeleteComment}
                onRevertFile={onRevertFile ? () => onRevertFile(item.path) : undefined}
                onRevertHunk={onRevertHunk ? (hunkIndex) => onRevertHunk(item.path, hunkIndex) : undefined}
                onStageFile={onStageFile ? () => onStageFile(item.path, item.isStaged === true) : undefined}
                reviewFindings={fileFindings}
                selectedReviewFindingIds={selectedReviewFindingIds}
                onToggleReviewFinding={onToggleReviewFinding}
            />
        );
    }, [
        overrides,
        autoCollapseAbove,
        defaultCollapsed,
        toggle,
        showLineNumbers,
        wrap,
        split,
        fontSize,
        scrollToPath,
        onExpandContext,
        viewedPaths,
        onToggleViewed,
        handleToggleViewed,
        commentsByPath,
        onAddComment,
        onDeleteComment,
        onRevertFile,
        onRevertHunk,
        onStageFile,
        reviewFindingsByPath,
        selectedReviewFindingIds,
        onToggleReviewFinding,
    ]);

    return (
        <View style={{ flex: 1, backgroundColor: palette.surface }}>
            <FlashList
                ref={listRef}
                data={items}
                renderItem={renderItem}
                keyExtractor={(item) => item.key ?? item.path}
                ListHeaderComponent={header ? <>{header}</> : undefined}
                ListEmptyComponent={
                    <View style={{ padding: 32, alignItems: 'center' }}>
                        <Text style={{ ...Typography.default(), color: palette.textSecondary }}>{emptyText ?? t('diff.noChanges')}</Text>
                    </View>
                }
                contentContainerStyle={{ paddingBottom: 32 }}
                drawDistance={Platform.OS === 'web' ? 2000 : 800}
            />
        </View>
    );
});

const FileSection = React.memo(function FileSection({
    item,
    collapsed,
    showSizeHint,
    onToggle,
    showLineNumbers,
    wrap,
    split,
    fontSize,
    highlighted,
    onExpandContext,
    viewed,
    onToggleViewed,
    comments,
    onAddComment,
    onDeleteComment,
    onRevertFile,
    onRevertHunk,
    onStageFile,
    reviewFindings,
    selectedReviewFindingIds,
    onToggleReviewFinding,
}: {
    item: DiffFileItem;
    collapsed: boolean;
    showSizeHint: boolean;
    onToggle: () => void;
    showLineNumbers: boolean;
    wrap: boolean;
    split: boolean;
    fontSize?: number;
    highlighted: boolean;
    onExpandContext?: (path: string) => void;
    viewed?: boolean;
    onToggleViewed?: () => void;
    comments: readonly DiffReviewComment[];
    onAddComment?: (comment: Omit<DiffReviewComment, 'id' | 'createdAt'>) => void;
    onDeleteComment?: (commentId: string) => void;
    onRevertFile?: () => void;
    onRevertHunk?: (hunkIndex: number) => void;
    onStageFile?: () => void;
    reviewFindings: readonly CrossModelReviewFinding[];
    selectedReviewFindingIds?: ReadonlySet<string>;
    onToggleReviewFinding?: (id: string) => void;
}) {
    const palette = useDiffPalette();
    // Building only happens for expanded sections FlashList decided to mount.
    const doc = useDiffDocument(collapsed ? null : item.source);
    const [draftTarget, setDraftTarget] = React.useState<{ side: 'old' | 'new'; lineNumber: number; lineText: string } | null>(null);
    const [draftBody, setDraftBody] = React.useState('');

    const commentedLines = React.useMemo(() => {
        const set = new Set<string>();
        for (const comment of comments) {
            set.add(`${comment.side}:${comment.lineNumber}`);
        }
        return set;
    }, [comments]);

    const handleSaveDraft = React.useCallback(() => {
        if (!draftTarget || !onAddComment) return;
        const trimmed = draftBody.trim();
        if (!trimmed) return;
        onAddComment({
            filePath: item.path,
            side: draftTarget.side,
            lineNumber: draftTarget.lineNumber,
            lineText: draftTarget.lineText,
            body: trimmed,
        });
        setDraftBody('');
        setDraftTarget(null);
    }, [draftTarget, draftBody, onAddComment, item.path]);

    const headerRight = (comments.length > 0 || reviewFindings.length > 0 || onToggleViewed || onRevertFile || onStageFile) ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            {reviewFindings.length > 0 && (
                <View
                    testID="diff-file-findings-badge"
                    style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 3,
                        paddingHorizontal: 6,
                        paddingVertical: 2,
                        borderRadius: 999,
                        backgroundColor: 'rgba(234, 88, 12, 0.14)',
                    }}
                >
                    <Ionicons name="shield-checkmark-outline" size={11} color="#EA580C" />
                    <Text style={{ ...Typography.mono('semiBold'), fontSize: 11, color: '#EA580C' }}>{reviewFindings.length}</Text>
                </View>
            )}
            {onStageFile && <Pressable accessibilityRole="button" testID="diff-file-stage-button" onPress={(e: any) => { e?.stopPropagation?.(); onStageFile(); }} style={{ paddingHorizontal: 7, paddingVertical: 3, borderRadius: 999, borderWidth: 1, borderColor: palette.divider }}><Text style={{ ...Typography.default('semiBold'), fontSize: 11, color: palette.text }}>{item.isStaged ? t('lmc.workspace.gitUnstage') : t('lmc.workspace.gitStage')}</Text></Pressable>}
            {onRevertFile && (
                <Pressable
                    accessibilityRole="button"
                    testID="diff-file-revert-button"
                    onPress={(e: any) => {
                        e?.stopPropagation?.();
                        onRevertFile();
                    }}
                    style={({ pressed }) => ({
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 3,
                        paddingHorizontal: 7,
                        paddingVertical: 3,
                        borderRadius: 999,
                        borderWidth: 1,
                        borderColor: 'rgba(220, 38, 38, 0.38)',
                        backgroundColor: 'rgba(220, 38, 38, 0.08)',
                        opacity: pressed ? 0.7 : 1,
                    })}
                >
                    <Ionicons name="arrow-undo-outline" size={12} color="#DC2626" />
                    <Text numberOfLines={1} style={{ ...Typography.default('semiBold'), fontSize: 11, color: '#DC2626' }}>
                        {t('lmc.workspace.diffRevertFile')}
                    </Text>
                </Pressable>
            )}
            {comments.length > 0 && (
                <View
                    style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 3,
                        paddingHorizontal: 6,
                        paddingVertical: 2,
                        borderRadius: 999,
                        backgroundColor: 'rgba(37, 99, 235, 0.14)',
                    }}
                >
                    <Ionicons name="chatbubble-outline" size={11} color="#2563EB" />
                    <Text style={{ ...Typography.mono('semiBold'), fontSize: 11, color: '#2563EB' }}>{comments.length}</Text>
                </View>
            )}
            {onToggleViewed && (
                <Pressable
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: Boolean(viewed) }}
                    testID="diff-file-viewed-toggle"
                    onPress={(e: any) => {
                        e?.stopPropagation?.();
                        onToggleViewed();
                    }}
                    style={({ pressed }) => ({
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 4,
                        paddingHorizontal: 8,
                        paddingVertical: 3,
                        borderRadius: 999,
                        borderWidth: 1,
                        borderColor: viewed ? '#16A34A' : palette.divider,
                        backgroundColor: viewed ? 'rgba(22, 163, 74, 0.12)' : 'transparent',
                        opacity: pressed ? 0.7 : 1,
                    })}
                >
                    <Ionicons
                        name={viewed ? 'checkmark-circle' : 'ellipse-outline'}
                        size={13}
                        color={viewed ? '#16A34A' : palette.textSecondary}
                    />
                    <Text style={{ ...Typography.default('semiBold'), fontSize: 11, color: viewed ? '#16A34A' : palette.textSecondary }}>
                        {t('lmc.workspace.diffViewed')}
                    </Text>
                </Pressable>
            )}
        </View>
    ) : undefined;

    return (
        <View
            style={{
                width: '100%',
                maxWidth: layout.maxWidth,
                alignSelf: 'center',
                borderBottomWidth: 1,
                borderBottomColor: palette.divider,
                backgroundColor: highlighted ? palette.hunkBg : undefined,
            }}
        >
            <DiffFileHeader file={item} collapsed={collapsed} onToggle={onToggle} right={headerRight} />
            {showSizeHint && (
                <SmoothCollapsible expanded={collapsed}>
                    <Pressable onPress={onToggle} style={{ marginHorizontal: 8, paddingHorizontal: 12, paddingVertical: 12, borderRadius: 8, alignItems: 'center' }}>
                        <Text style={{ ...Typography.default(), fontSize: 13, color: palette.textSecondary }}>
                            {t('diff.tapToExpand', { count: item.additions + item.deletions })}
                        </Text>
                    </Pressable>
                </SmoothCollapsible>
            )}
            <SmoothCollapsible expanded={!collapsed} unmountWhenCollapsed>
                {item.error ? (
                    <Message text={item.error} />
                ) : item.image ? (
                    <DiffImageView before={item.image.before} after={item.image.after} />
                ) : !item.source ? (
                    <View style={{ paddingVertical: 16, alignItems: 'center' }}>
                        <ActivityIndicator size="small" color={palette.textSecondary} />
                    </View>
                ) : doc.files.length === 0 ? (
                    <Message text={t('diff.noChanges')} />
                ) : (
                    <>
                        {doc.files.map((file, i) => (
                            <DiffFileView
                                key={`${file.path}:${i}`}
                                file={file}
                                showLineNumbers={showLineNumbers}
                                wrap={wrap}
                                split={split}
                                fontSize={fontSize}
                                collapseAfter={600}
                                selectable={Platform.OS !== 'android'}
                                onExpandContext={onExpandContext ? () => onExpandContext(item.path) : undefined}
                                commentedLines={commentedLines.size > 0 ? commentedLines : undefined}
                                onLineComment={onAddComment ? (target) => setDraftTarget(target) : undefined}
                                onRevertHunk={item.source?.kind === 'patch' ? onRevertHunk : undefined}
                            />
                        ))}
                        {(draftTarget || comments.length > 0 || reviewFindings.length > 0) && (
                        <View
                            style={{
                                borderTopWidth: 1,
                                borderTopColor: palette.divider,
                                backgroundColor: palette.hunkBg,
                                paddingHorizontal: 12,
                                paddingVertical: 10,
                                gap: 8,
                            }}
                        >
                            {reviewFindings.map((finding) => {
                                const checked = selectedReviewFindingIds?.has(finding.id) ?? false;
                                const sevColor = finding.severity === 'P0' ? '#DC2626' : finding.severity === 'P1' ? '#EA580C' : finding.severity === 'P2' ? '#D97706' : '#2563EB';
                                return (
                                    <Pressable
                                        key={finding.id}
                                        testID="diff-inline-review-finding"
                                        accessibilityRole="checkbox"
                                        accessibilityState={{ checked }}
                                        onPress={() => onToggleReviewFinding?.(finding.id)}
                                        style={{
                                            borderRadius: 10,
                                            borderWidth: 1,
                                            borderColor: checked ? sevColor : palette.divider,
                                            backgroundColor: palette.surface,
                                            padding: 10,
                                            gap: 4,
                                        }}
                                    >
                                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                            <Ionicons
                                                name={checked ? 'checkbox' : 'square-outline'}
                                                size={14}
                                                color={checked ? sevColor : palette.textSecondary}
                                            />
                                            <Text style={{ ...Typography.mono('semiBold'), fontSize: 11, color: sevColor }}>
                                                {finding.severity}
                                            </Text>
                                            {finding.line !== null && (
                                                <Text style={{ ...Typography.mono(), fontSize: 11, color: palette.textSecondary }}>
                                                    L{finding.line}
                                                </Text>
                                            )}
                                            <Text numberOfLines={1} style={{ ...Typography.default('semiBold'), fontSize: 13, color: palette.text, flex: 1 }}>
                                                {finding.title}
                                            </Text>
                                        </View>
                                        <Text style={{ ...Typography.default(), fontSize: 12, color: palette.textSecondary }}>
                                            {finding.detail}
                                        </Text>
                                    </Pressable>
                                );
                            })}
                            {comments.map((comment) => (
                                <View
                                    key={comment.id}
                                    testID="diff-line-comment-card"
                                    style={{
                                        borderRadius: 10,
                                        borderWidth: 1,
                                        borderColor: palette.divider,
                                        backgroundColor: palette.surface,
                                        padding: 10,
                                        gap: 4,
                                    }}
                                >
                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                        <Text style={{ ...Typography.mono('semiBold'), fontSize: 11.5, color: '#2563EB' }}>
                                            {comment.side === 'old' ? `old L${comment.lineNumber}` : `L${comment.lineNumber}`}
                                        </Text>
                                        <Text numberOfLines={1} style={{ ...Typography.mono(), fontSize: 11.5, color: palette.textSecondary, flex: 1 }}>
                                            {comment.lineText.trim()}
                                        </Text>
                                        {onDeleteComment && (
                                            <Pressable
                                                accessibilityRole="button"
                                                accessibilityLabel={t('common.delete')}
                                                onPress={() => onDeleteComment(comment.id)}
                                                hitSlop={6}
                                                style={{ width: 24, height: 24, borderRadius: 8, alignItems: 'center', justifyContent: 'center' }}
                                            >
                                                <Ionicons name="close-circle-outline" size={16} color={palette.textSecondary} />
                                            </Pressable>
                                        )}
                                    </View>
                                    <Text style={{ ...Typography.default(), fontSize: 13, color: palette.text }}>{comment.body}</Text>
                                </View>
                            ))}
                            {draftTarget && onAddComment && (
                                <View
                                    testID="diff-line-comment-composer"
                                    style={{
                                        borderRadius: 10,
                                        borderWidth: 1,
                                        borderColor: '#2563EB',
                                        backgroundColor: palette.surface,
                                        padding: 10,
                                        gap: 8,
                                    }}
                                >
                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                        <Text style={{ ...Typography.mono('semiBold'), fontSize: 11.5, color: '#2563EB' }}>
                                            {draftTarget.side === 'old' ? `old L${draftTarget.lineNumber}` : `L${draftTarget.lineNumber}`}
                                        </Text>
                                        <Text numberOfLines={1} style={{ ...Typography.mono(), fontSize: 11.5, color: palette.textSecondary, flex: 1 }}>
                                            {draftTarget.lineText.trim()}
                                        </Text>
                                    </View>
                                    <TextInput
                                        testID="diff-line-comment-input"
                                        value={draftBody}
                                        onChangeText={setDraftBody}
                                        placeholder={t('lmc.workspace.diffCommentPlaceholder')}
                                        placeholderTextColor={palette.textSecondary}
                                        multiline
                                        autoFocus
                                        style={{
                                            minHeight: 54,
                                            fontSize: 13,
                                            color: palette.text,
                                            borderWidth: 1,
                                            borderColor: palette.divider,
                                            borderRadius: 8,
                                            paddingHorizontal: 10,
                                            paddingVertical: 8,
                                            ...Typography.default(),
                                        }}
                                    />
                                    <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                                        <Pressable
                                            onPress={() => { setDraftTarget(null); setDraftBody(''); }}
                                            style={{ paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8 }}
                                        >
                                            <Text style={{ ...Typography.default('semiBold'), fontSize: 12.5, color: palette.textSecondary }}>
                                                {t('common.cancel')}
                                            </Text>
                                        </Pressable>
                                        <Pressable
                                            testID="diff-line-comment-save"
                                            disabled={!draftBody.trim()}
                                            onPress={handleSaveDraft}
                                            style={{
                                                paddingHorizontal: 12,
                                                paddingVertical: 6,
                                                borderRadius: 8,
                                                backgroundColor: draftBody.trim() ? '#2563EB' : palette.divider,
                                            }}
                                        >
                                            <Text style={{ ...Typography.default('semiBold'), fontSize: 12.5, color: '#FFFFFF' }}>
                                                {t('common.save')}
                                            </Text>
                                        </Pressable>
                                    </View>
                                </View>
                            )}
                        </View>
                    )}
                    </>
                )}
            </SmoothCollapsible>
        </View>
    );
});

const Message = React.memo(function Message({ text }: { text: string }) {
    const palette = useDiffPalette();
    return (
        <View style={{ paddingVertical: 16, alignItems: 'center' }}>
            <Text style={{ ...Typography.default(), fontSize: 13, color: palette.textSecondary }}>{text}</Text>
        </View>
    );
});
