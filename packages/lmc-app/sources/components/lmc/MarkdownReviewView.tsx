/**
 * Paragraph-level review of a Markdown / PRD file: comment on any block, then
 * send every pending comment to the agent as one prompt.
 */
import * as React from 'react';
import { Platform, ScrollView, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { create } from 'zustand';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { Typography } from '@/constants/Typography';
import { getCurrentLanguage } from '@/text';
import {
    anchorMarkdownComments,
    formatMarkdownLineRange,
    formatMarkdownReviewFeedback,
    parseMarkdownReviewBlocks,
    type AnchoredMarkdownComment,
    type MarkdownReviewBlock,
    type MarkdownReviewComment,
} from '@/utils/lmc/markdownReview';
import { getV280CopyB, type V280CopyB } from '@/utils/lmc/v280CopyB';
import { showToast } from './Toast';
import { useWorkspaceBus } from './workspaceBusStore';
import { lmcColors } from './lmcColors';

/**
 * Pending comments per file. Kept outside the component so they survive
 * switching tabs, files and display modes until sent or cleared.
 */
export const useMarkdownReviewStore = create<{
    comments: Record<string, MarkdownReviewComment[]>;
    update: (key: string, next: (list: MarkdownReviewComment[]) => MarkdownReviewComment[]) => void;
}>((set) => ({
    comments: {},
    update: (key, next) => set((state) => ({ comments: { ...state.comments, [key]: next(state.comments[key] ?? []) } })),
}));

const NO_COMMENTS: MarkdownReviewComment[] = [];

type Draft = { blockId: string; commentId: string | null; text: string };

export const MarkdownReviewView = React.memo(function MarkdownReviewView({
    sessionId,
    filePath,
    source,
    onAfterSend,
}: {
    sessionId: string;
    filePath: string;
    source: string;
    onAfterSend?: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const copy = getV280CopyB(getCurrentLanguage()).review;
    const storeKey = `${sessionId}:${filePath}`;
    const comments = useMarkdownReviewStore((state) => state.comments[storeKey] ?? NO_COMMENTS);
    const update = useMarkdownReviewStore((state) => state.update);
    const [draft, setDraft] = React.useState<Draft | null>(null);

    const blocks = React.useMemo(() => parseMarkdownReviewBlocks(source), [source]);
    const anchored = React.useMemo(() => anchorMarkdownComments(blocks, comments), [blocks, comments]);
    const outdated = anchored.filter((comment) => comment.blockId === null);

    const saveDraft = (block: MarkdownReviewBlock | null) => {
        if (!draft) return;
        const body = draft.text.trim();
        if (!body) return;
        update(storeKey, (list) => {
            if (draft.commentId) {
                return list.map((item) => (item.id === draft.commentId ? { ...item, body } : item));
            }
            if (!block) return list;
            return [...list, {
                id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                startLine: block.startLine,
                endLine: block.endLine,
                blockSource: block.source,
                heading: block.headingPath[block.headingPath.length - 1] ?? null,
                body,
                createdAt: Date.now(),
            }];
        });
        setDraft(null);
    };

    const remove = (commentId: string) => {
        update(storeKey, (list) => list.filter((item) => item.id !== commentId));
        setDraft((current) => (current?.commentId === commentId ? null : current));
    };

    const send = () => {
        const prompt = formatMarkdownReviewFeedback(filePath, anchored, copy);
        if (!prompt) return;
        const bus = useWorkspaceBus.getState();
        bus.insertIntoComposer(sessionId, prompt);
        bus.requestFocusComposer(sessionId);
        update(storeKey, () => []);
        setDraft(null);
        showToast(copy.sent, 'info');
        onAfterSend?.();
    };

    const renderInput = (block: MarkdownReviewBlock | null) => (
        <CommentInput
            copy={copy}
            value={draft?.text ?? ''}
            onChange={(text) => setDraft((current) => (current ? { ...current, text } : current))}
            onCancel={() => setDraft(null)}
            onSave={() => saveDraft(block)}
        />
    );

    const renderComment = (comment: AnchoredMarkdownComment) => (
        draft?.commentId === comment.id ? (
            <View key={comment.id}>{renderInput(null)}</View>
        ) : (
            <View
                key={comment.id}
                testID={`markdown-review-comment-${comment.id}`}
                style={[styles.card, { borderColor: colors.brandBorder, backgroundColor: theme.colors.surfaceHigh }]}
            >
                <Text style={[styles.cardBody, { color: theme.colors.text }]}>{comment.body}</Text>
                <View style={styles.cardActions}>
                    <Text style={[styles.cardMeta, { color: colors.tertiary }]}>
                        {`L${formatMarkdownLineRange(comment.startLine, comment.endLine)}`}
                    </Text>
                    <Pressable
                        testID={`markdown-review-edit-${comment.id}`}
                        accessibilityRole="button"
                        onPress={() => setDraft({ blockId: comment.blockId ?? '', commentId: comment.id, text: comment.body })}
                        style={styles.textButton}
                    >
                        <Text style={[styles.textButtonLabel, { color: theme.colors.textSecondary }]}>{copy.edit}</Text>
                    </Pressable>
                    <Pressable
                        testID={`markdown-review-delete-${comment.id}`}
                        accessibilityRole="button"
                        onPress={() => remove(comment.id)}
                        style={styles.textButton}
                    >
                        <Text style={[styles.textButtonLabel, { color: theme.colors.textDestructive }]}>{copy.remove}</Text>
                    </Pressable>
                </View>
            </View>
        )
    );

    return (
        <View style={styles.container} testID="markdown-review-view">
            <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
                {outdated.length > 0 && (
                    <View style={styles.outdated} testID="markdown-review-outdated">
                        <Text style={[styles.cardMeta, { color: theme.colors.warning }]}>{copy.outdated}</Text>
                        {outdated.map(renderComment)}
                    </View>
                )}
                {blocks.length === 0 && (
                    <Text style={[styles.cardBody, { color: theme.colors.textSecondary }]}>{copy.empty}</Text>
                )}
                {blocks.map((block) => (
                    <ReviewBlock
                        key={block.id}
                        block={block}
                        sessionId={sessionId}
                        triggerLabel={copy.addComment(formatMarkdownLineRange(block.startLine, block.endLine))}
                        highlighted={draft?.blockId === block.id || anchored.some((c) => c.blockId === block.id)}
                        onAdd={() => setDraft({ blockId: block.id, commentId: null, text: '' })}
                    >
                        {anchored.filter((comment) => comment.blockId === block.id).map(renderComment)}
                        {draft && !draft.commentId && draft.blockId === block.id ? renderInput(block) : null}
                    </ReviewBlock>
                ))}
            </ScrollView>
            {anchored.length > 0 && (
                <View style={[styles.bar, { borderTopColor: theme.colors.divider, backgroundColor: theme.colors.surfaceHigh }]}>
                    <Text numberOfLines={1} style={[styles.barCount, { color: theme.colors.text }]}>
                        {copy.pending(anchored.length)}
                    </Text>
                    <Pressable
                        testID="markdown-review-clear"
                        accessibilityRole="button"
                        onPress={() => { update(storeKey, () => []); setDraft(null); }}
                        style={styles.textButton}
                    >
                        <Text style={[styles.textButtonLabel, { color: theme.colors.textSecondary }]}>{copy.clear}</Text>
                    </Pressable>
                    <Pressable
                        testID="markdown-review-send"
                        accessibilityRole="button"
                        onPress={send}
                        style={({ pressed }) => [styles.primary, { backgroundColor: colors.brand, opacity: pressed ? 0.8 : 1 }]}
                    >
                        <Ionicons name="paper-plane-outline" size={13} color={colors.onBrand} />
                        <Text style={[styles.primaryLabel, { color: colors.onBrand }]}>{copy.send(anchored.length)}</Text>
                    </Pressable>
                </View>
            )}
        </View>
    );
});

function ReviewBlock({ block, sessionId, triggerLabel, highlighted, onAdd, children }: {
    block: MarkdownReviewBlock;
    sessionId: string;
    triggerLabel: string;
    highlighted: boolean;
    onAdd: () => void;
    children: React.ReactNode;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [hovered, setHovered] = React.useState(false);
    const hoverProps = Platform.OS === 'web'
        ? ({ onPointerEnter: () => setHovered(true), onPointerLeave: () => setHovered(false) } as object)
        : {};

    return (
        <View testID={`markdown-review-block-${block.id}`} {...hoverProps}>
            <View style={[styles.block, (highlighted || hovered) && { backgroundColor: colors.subtle }]}>
                <View style={styles.blockBody}>
                    <MarkdownView markdown={block.source} sessionId={sessionId} presentation="prose" inferOptions={false} />
                </View>
                <Pressable
                    testID={`markdown-review-add-${block.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={triggerLabel}
                    onPress={onAdd}
                    hitSlop={8}
                    // Faint rather than hidden at rest: touch screens have no hover.
                    style={[styles.trigger, { opacity: hovered || highlighted ? 1 : 0.3 }]}
                >
                    <Ionicons name="chatbox-ellipses-outline" size={15} color={highlighted ? colors.brandInk : theme.colors.textSecondary} />
                </Pressable>
            </View>
            {children}
        </View>
    );
}

function CommentInput({ copy, value, onChange, onCancel, onSave }: {
    copy: V280CopyB['review'];
    value: string;
    onChange: (text: string) => void;
    onCancel: () => void;
    onSave: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const empty = !value.trim();

    return (
        <View style={[styles.card, { borderColor: colors.brandBorder, backgroundColor: theme.colors.surfaceHigh }]}>
            <TextInput
                testID="markdown-review-input"
                accessibilityLabel={copy.placeholder}
                autoFocus
                multiline
                value={value}
                onChangeText={onChange}
                placeholder={copy.placeholder}
                placeholderTextColor={colors.placeholder}
                onKeyPress={(event) => {
                    const native = event.nativeEvent as { key: string; metaKey?: boolean; ctrlKey?: boolean; isComposing?: boolean };
                    if (native.isComposing) return;
                    if (native.key === 'Escape') {
                        // Keep Escape from also closing a hosting dialog.
                        (event as { stopPropagation?: () => void }).stopPropagation?.();
                        event.preventDefault?.();
                        onCancel();
                    } else if (native.key === 'Enter' && (native.metaKey || native.ctrlKey)) {
                        event.preventDefault?.();
                        onSave();
                    }
                }}
                style={[styles.input, { color: theme.colors.text, borderColor: colors.border, backgroundColor: theme.colors.surface }]}
            />
            <View style={styles.cardActions}>
                <Pressable testID="markdown-review-cancel" accessibilityRole="button" onPress={onCancel} style={styles.textButton}>
                    <Text style={[styles.textButtonLabel, { color: theme.colors.textSecondary }]}>{copy.cancel}</Text>
                </Pressable>
                <Pressable
                    testID="markdown-review-save"
                    accessibilityRole="button"
                    accessibilityState={{ disabled: empty }}
                    disabled={empty}
                    onPress={onSave}
                    style={[styles.primary, { backgroundColor: colors.brand, opacity: empty ? 0.4 : 1 }]}
                >
                    <Text style={[styles.primaryLabel, { color: colors.onBrand }]}>{copy.save}</Text>
                </Pressable>
            </View>
        </View>
    );
}

const styles = StyleSheet.create(() => ({
    container: {
        flex: 1,
        minWidth: 0,
        minHeight: 0,
    },
    content: {
        paddingHorizontal: 16,
        paddingVertical: 12,
        maxWidth: 960,
        width: '100%',
        alignSelf: 'center',
    },
    block: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 6,
        borderRadius: 8,
        paddingHorizontal: 6,
    },
    blockBody: {
        flex: 1,
        minWidth: 0,
    },
    trigger: {
        width: 28,
        height: 28,
        marginTop: 4,
        borderRadius: 8,
        alignItems: 'center',
        justifyContent: 'center',
    },
    outdated: {
        marginBottom: 12,
    },
    card: {
        borderWidth: 1,
        borderRadius: 10,
        padding: 10,
        marginHorizontal: 6,
        marginVertical: 4,
        gap: 8,
    },
    cardBody: {
        fontSize: 13,
        lineHeight: 19,
        ...Typography.default(),
    },
    cardActions: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: 8,
    },
    cardMeta: {
        marginRight: 'auto',
        fontSize: 11.5,
        ...Typography.default(),
    },
    input: {
        minHeight: 68,
        borderWidth: 1,
        borderRadius: 8,
        padding: 8,
        fontSize: 13,
        textAlignVertical: 'top',
        ...Typography.default(),
    },
    textButton: { borderRadius: 6,
        minHeight: 30,
        paddingHorizontal: 8,
        justifyContent: 'center',
    },
    textButtonLabel: {
        fontSize: 12,
        ...Typography.default('semiBold'),
    },
    primary: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        minHeight: 32,
        paddingHorizontal: 12,
        borderRadius: 8,
    },
    primaryLabel: {
        fontSize: 12.5,
        ...Typography.default('semiBold'),
    },
    bar: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderTopWidth: 1,
    },
    barCount: {
        marginRight: 'auto',
        fontSize: 12.5,
        ...Typography.default('semiBold'),
    },
}));
