/**
 * The chat-sized diff: what you see when an agent edits a file mid-conversation.
 *
 * Tuned for glanceability rather than completeness — tight context, no file
 * header (the tool block already draws one), a low collapse threshold so a
 * 900-line edit can't push the rest of the conversation off screen, and no
 * horizontal scroll capture unless the code actually overflows.
 *
 * When `sessionId` is supplied, tapping any diff line opens an inline review
 * annotation composer so the user can collect line-level comments right inside
 * the conversation and insert or dispatch structured rework feedback straight
 * back to the active agent.
 */

import * as React from 'react';
import { ActivityIndicator, TextInput, View, type ViewStyle } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { sync } from '@/sync/sync';
import { useSession } from '@/sync/storage';
import { useWorkspaceBus } from '@/components/lmc/workspaceBusStore';
import { showToast } from '@/components/lmc/Toast';
import { DiffFileView } from './DiffFileView';
import { useDiffPalette } from './DiffPalette';
import { useDiffDocument, type DiffSource } from './useDiffDocument';
import { formatDiffReviewFeedback, type DiffReviewComment } from './diffReview';

export interface DiffChunkProps {
    /** Unified patch. Takes precedence over the text pair. */
    patch?: string;
    /** Before/after pair, used when no patch is available. */
    oldText?: string;
    newText?: string;
    /** Drives language detection in syntax highlighting and annotation paths. */
    fileName?: string;
    /** When provided, enables clickable line-level review annotations -> Agent. */
    sessionId?: string;
    showLineNumbers?: boolean;
    wrap?: boolean;
    /** Side-by-side layout. Only makes sense on wide screens. */
    split?: boolean;
    contextLines?: number;
    /** Rows shown before the "show more" button. */
    collapseAfter?: number;
    fontSize?: number;
    style?: ViewStyle;
}

export const DiffChunk = React.memo(function DiffChunk({
    patch,
    oldText,
    newText,
    fileName,
    sessionId,
    showLineNumbers = true,
    wrap = false,
    split = false,
    contextLines = 3,
    collapseAfter = 80,
    fontSize,
    style,
}: DiffChunkProps) {
    const palette = useDiffPalette();
    const session = useSession(sessionId ?? '');
    const isReadOnlyShared = Boolean(session?.shared && !session.accessActions?.includes('send'));
    const canAnnotate = Boolean(sessionId) && !isReadOnlyShared;

    const source = React.useMemo<DiffSource | null>(() => {
        if (patch) return { kind: 'patch', patch };
        if (oldText !== undefined || newText !== undefined) {
            return { kind: 'contents', path: fileName ?? 'file.txt', oldText: oldText ?? '', newText: newText ?? '' };
        }
        return null;
    }, [patch, oldText, newText, fileName]);

    const doc = useDiffDocument(source, { contextLines });
    const [comments, setComments] = React.useState<DiffReviewComment[]>([]);
    const [draftTarget, setDraftTarget] = React.useState<{
        filePath: string;
        side: 'old' | 'new';
        lineNumber: number;
        lineText: string;
    } | null>(null);
    const [draftBody, setDraftBody] = React.useState('');
    const [sending, setSending] = React.useState(false);

    const commentedLinesByPath = React.useMemo(() => {
        const map = new Map<string, Set<string>>();
        for (const comment of comments) {
            const set = map.get(comment.filePath) ?? new Set<string>();
            set.add(`${comment.side}:${comment.lineNumber}`);
            map.set(comment.filePath, set);
        }
        return map;
    }, [comments]);

    const handleSaveDraft = React.useCallback(() => {
        if (!draftTarget) return;
        const body = draftBody.trim();
        if (!body) return;
        setComments((prev) => [
            ...prev,
            {
                id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                filePath: draftTarget.filePath,
                side: draftTarget.side,
                lineNumber: draftTarget.lineNumber,
                lineText: draftTarget.lineText,
                body,
                createdAt: Date.now(),
            },
        ]);
        setDraftBody('');
        setDraftTarget(null);
    }, [draftBody, draftTarget]);

    const handleInsertComments = React.useCallback(() => {
        if (!sessionId) return;
        const formatted = formatDiffReviewFeedback(comments);
        if (!formatted) return;
        useWorkspaceBus.getState().insertIntoComposer(sessionId, formatted);
        setComments([]);
        setDraftTarget(null);
        setDraftBody('');
    }, [comments, sessionId]);

    const handleSendCommentsDirect = React.useCallback(async () => {
        if (!sessionId || sending) return;
        const formatted = formatDiffReviewFeedback(comments);
        if (!formatted) return;
        setSending(true);
        try {
            await sync.sendMessage(sessionId, formatted);
            setComments([]);
            setDraftTarget(null);
            setDraftBody('');
            showToast(t('lmc.workspace.diffSentDirectToast'), 'info');
        } catch (err) {
            showToast(err instanceof Error ? err.message : t('common.error'), 'error');
        } finally {
            setSending(false);
        }
    }, [comments, sending, sessionId]);

    if (doc.files.length === 0) return null;

    return (
        <View style={style}>
            {doc.files.map((file, index) => {
                const resolvedPath = file.path && file.path !== 'file.txt' ? file.path : (fileName ?? file.path ?? 'file.txt');
                const commentedLines = commentedLinesByPath.get(resolvedPath);
                return (
                    <DiffFileView
                        key={`${file.path}:${index}`}
                        file={file}
                        fontSize={fontSize}
                        showLineNumbers={showLineNumbers}
                        wrap={wrap}
                        split={split}
                        collapseAfter={collapseAfter}
                        showHunkHeaders={file.rows.filter((r) => r.kind === 'hunk').length > 1}
                        commentedLines={commentedLines && commentedLines.size > 0 ? commentedLines : undefined}
                        onLineComment={canAnnotate ? (target) => setDraftTarget({ ...target, filePath: resolvedPath }) : undefined}
                    />
                );
            })}
            {canAnnotate && (draftTarget || comments.length > 0) && (
                <View
                    testID="diff-chunk-review-tray"
                    style={{
                        borderTopWidth: 1,
                        borderTopColor: palette.divider,
                        backgroundColor: palette.hunkBg,
                        paddingHorizontal: 10,
                        paddingVertical: 8,
                        gap: 6,
                    }}
                >
                    {comments.map((comment) => (
                        <View
                            key={comment.id}
                            style={{
                                borderRadius: 8,
                                borderWidth: 1,
                                borderColor: palette.divider,
                                backgroundColor: palette.surface,
                                padding: 8,
                                gap: 3,
                            }}
                        >
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <Text style={{ ...Typography.mono('semiBold'), fontSize: 11, color: '#2563EB' }}>
                                    {`${comment.filePath}:${comment.side === 'old' ? `old L${comment.lineNumber}` : `L${comment.lineNumber}`}`}
                                </Text>
                                <Text numberOfLines={1} style={{ ...Typography.mono(), fontSize: 11, color: palette.textSecondary, flex: 1 }}>
                                    {comment.lineText.trim()}
                                </Text>
                                <Pressable
                                    accessibilityRole="button"
                                    onPress={() => setComments((prev) => prev.filter((c) => c.id !== comment.id))}
                                    hitSlop={6}
                                    style={{ borderRadius: 6, width: 20, height: 20, alignItems: 'center', justifyContent: 'center' }}
                                >
                                    <Ionicons name="close-circle-outline" size={14} color={palette.textSecondary} />
                                </Pressable>
                            </View>
                            <Text style={{ ...Typography.default(), fontSize: 12.5, color: palette.text }}>
                                {comment.body}
                            </Text>
                        </View>
                    ))}
                    {draftTarget && (
                        <View
                            testID="diff-chunk-comment-composer"
                            style={{
                                borderRadius: 8,
                                borderWidth: 1,
                                borderColor: '#2563EB',
                                backgroundColor: palette.surface,
                                padding: 8,
                                gap: 6,
                            }}
                        >
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <Text style={{ ...Typography.mono('semiBold'), fontSize: 11, color: '#2563EB' }}>
                                    {draftTarget.side === 'old' ? `old L${draftTarget.lineNumber}` : `L${draftTarget.lineNumber}`}
                                </Text>
                                <Text numberOfLines={1} style={{ ...Typography.mono(), fontSize: 11, color: palette.textSecondary, flex: 1 }}>
                                    {draftTarget.lineText.trim()}
                                </Text>
                            </View>
                            <TextInput
                                testID="diff-chunk-comment-input"
                                value={draftBody}
                                onChangeText={setDraftBody}
                                placeholder={t('lmc.workspace.diffCommentPlaceholder')}
                                placeholderTextColor={palette.textSecondary}
                                multiline
                                autoFocus
                                style={{
                                    minHeight: 46,
                                    fontSize: 12.5,
                                    color: palette.text,
                                    borderWidth: 1,
                                    borderColor: palette.divider,
                                    borderRadius: 7,
                                    paddingHorizontal: 8,
                                    paddingVertical: 6,
                                    ...Typography.default(),
                                }}
                            />
                            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 6 }}>
                                <Pressable
                                    onPress={() => { setDraftTarget(null); setDraftBody(''); }}
                                    style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 7 }}
                                >
                                    <Text style={{ ...Typography.default('semiBold'), fontSize: 12, color: palette.textSecondary }}>
                                        {t('common.cancel')}
                                    </Text>
                                </Pressable>
                                <Pressable
                                    testID="diff-chunk-comment-save"
                                    disabled={!draftBody.trim()}
                                    onPress={handleSaveDraft}
                                    style={{
                                        paddingHorizontal: 10,
                                        paddingVertical: 5,
                                        borderRadius: 7,
                                        backgroundColor: draftBody.trim() ? '#2563EB' : palette.divider,
                                    }}
                                >
                                    <Text style={{ ...Typography.default('semiBold'), fontSize: 12, color: '#FFFFFF' }}>
                                        {t('common.save')}
                                    </Text>
                                </Pressable>
                            </View>
                        </View>
                    )}
                    {comments.length > 0 && (
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingTop: 2 }}>
                            <Pressable
                                onPress={() => setComments([])}
                                style={{ paddingHorizontal: 8, paddingVertical: 5, borderRadius: 7 }}
                            >
                                <Text style={{ ...Typography.default('semiBold'), fontSize: 12, color: palette.textSecondary }}>
                                    {t('lmc.workspace.diffClearComments')}
                                </Text>
                            </Pressable>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <Pressable
                                    testID="diff-chunk-insert-comments"
                                    onPress={handleInsertComments}
                                    style={{
                                        paddingHorizontal: 10,
                                        paddingVertical: 5,
                                        borderRadius: 7,
                                        borderWidth: 1,
                                        borderColor: '#2563EB',
                                        backgroundColor: 'rgba(37, 99, 235, 0.10)',
                                    }}
                                >
                                    <Text style={{ ...Typography.default('semiBold'), fontSize: 12, color: '#2563EB' }}>
                                        {t('lmc.workspace.diffInsertComposer')}
                                    </Text>
                                </Pressable>
                                <Pressable
                                    testID="diff-chunk-send-comments"
                                    disabled={sending}
                                    onPress={() => { void handleSendCommentsDirect(); }}
                                    style={{
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 4,
                                        paddingHorizontal: 10,
                                        paddingVertical: 5,
                                        borderRadius: 7,
                                        backgroundColor: '#2563EB',
                                        opacity: sending ? 0.6 : 1,
                                    }}
                                >
                                    {sending ? (
                                        <ActivityIndicator size="small" color="#FFFFFF" />
                                    ) : (
                                        <>
                                            <Ionicons name="send-outline" size={12} color="#FFFFFF" />
                                            <Text style={{ ...Typography.default('semiBold'), fontSize: 12, color: '#FFFFFF' }}>
                                                {t('lmc.workspace.diffSendDirect', { count: comments.length })}
                                            </Text>
                                        </>
                                    )}
                                </Pressable>
                            </View>
                        </View>
                    )}
                </View>
            )}
        </View>
    );
});
