import * as React from 'react';
import { ActivityIndicator, Platform, ScrollView, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { BusySlot } from '@/components/ui/BusySlot';
import { Text } from '@/components/StyledText';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { touchTarget, uiRadius, uiSpace, uiTones, type UiTone } from '@/components/ui/tokens';
import {
    deleteMarketplaceComment,
    fetchMarketplaceComments,
    patchMarketplaceCommentSummary,
    postMarketplaceComment,
    toggleMarketplaceCommentLike,
    type MarketplaceCommentTag,
    type MarketplaceCommentView,
    type MarketplaceItemView,
} from '@/sync/apiMarketplace';
import { canonicalCommentItemId } from '@/sync/marketplaceCommunity';
import { formatRelativeShort } from '@/utils/lmc/sessionStatusLine';
import { MemberIdentityChip } from '../honors/MemberIdentityChip';
import { lmcColors } from '../lmcColors';

export const MARKETPLACE_COMMENT_MAX = 1000;
const COUNTER_FROM = 750;
const EXCERPT_MAX = 60;

type CommentFilter = 'all' | MarketplaceCommentTag;
type CommentSort = 'newest' | 'oldest' | 'helpful';
type Thread = { targetId: string; comments: MarketplaceCommentView[]; canComment: boolean };
type Failure = { targetId: string; unsupported: boolean; message: string };

const TAGS: ReadonlyArray<{ key: MarketplaceCommentTag; emoji: string; zh: string; en: string; tone: UiTone }> = [
    { key: 'tip', emoji: '✨', zh: '心得', en: 'Tip', tone: 'success' },
    { key: 'idea', emoji: '💡', zh: '建议', en: 'Idea', tone: 'accent' },
    { key: 'issue', emoji: '🐛', zh: '反馈', en: 'Issue', tone: 'danger' },
    { key: 'question', emoji: '💬', zh: '提问', en: 'Question', tone: 'warning' },
];
const SORTS: ReadonlyArray<{ key: CommentSort; zh: string; en: string }> = [
    { key: 'newest', zh: '最新', en: 'Newest' },
    { key: 'oldest', zh: '最早', en: 'Oldest' },
    { key: 'helpful', zh: '最有用', en: 'Most helpful' },
];
const STARTERS: ReadonlyArray<{ key: MarketplaceCommentTag; emoji: string; zh: string; en: string }> = [
    { key: 'tip', emoji: '✨', zh: '分享使用效果', en: 'Share your result' },
    { key: 'idea', emoji: '💡', zh: '提个改进建议', en: 'Suggest an improvement' },
    { key: 'question', emoji: '💬', zh: '向作者提问', en: 'Ask the author' },
];

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));
const latestOf = (comments: readonly MarketplaceCommentView[]): number | null =>
    comments.reduce<number | null>((latest, comment) => (latest === null || comment.createdAt > latest ? comment.createdAt : latest), null);
const excerptOf = (body: string) => {
    const line = body.replace(/\s+/g, ' ').trim();
    return line.length > EXCERPT_MAX ? `${line.slice(0, EXCERPT_MAX)}…` : line;
};

export function arrangeComments(comments: readonly MarketplaceCommentView[], filter: CommentFilter, sort: CommentSort): MarketplaceCommentView[] {
    return comments.filter((comment) => filter === 'all' || comment.tag === filter).sort((a, b) => (
        sort === 'oldest' ? a.createdAt - b.createdAt
            : (sort === 'helpful' ? (b.likeCount ?? 0) - (a.likeCount ?? 0) : 0) || b.createdAt - a.createdAt
    ));
}

/**
 * Discussion of one team-visible capability: the composer on top, then the thread. It scrolls by
 * itself, or with `embedded` is simply part of the page around it.
 */
export function MarketplaceCommentsPanel({ item, zh, commentsEnabled, compact = false, autoFocus = false, embedded = false, onReady }: {
    item: MarketplaceItemView;
    zh: boolean;
    commentsEnabled: boolean;
    compact?: boolean;
    autoFocus?: boolean;
    embedded?: boolean;
    /** The thread is on screen, so the page has its final height. */
    onReady?: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const tones = uiTones(theme);
    const targetId = canonicalCommentItemId(item, commentsEnabled);
    const [thread, setThread] = React.useState<Thread | null>(null);
    const [failure, setFailure] = React.useState<Failure | null>(null);
    const [draft, setDraft] = React.useState('');
    const [tag, setTag] = React.useState<MarketplaceCommentTag | null>(null);
    const [replyTo, setReplyTo] = React.useState<MarketplaceCommentView | null>(null);
    const [filter, setFilter] = React.useState<CommentFilter>('all');
    const [sort, setSort] = React.useState<CommentSort>('newest');
    const [sending, setSending] = React.useState(false);
    const [deletingId, setDeletingId] = React.useState<string | null>(null);
    const [actionError, setActionError] = React.useState<string | null>(null);
    const inputRef = React.useRef<TextInput | null>(null);
    /** Rises with every load and every change of item, so a late answer finds itself outdated. */
    const seqRef = React.useRef(0);
    const sendingRef = React.useRef(false);
    const likingRef = React.useRef(new Set<string>());

    const load = React.useCallback(async (id: string) => {
        const seq = ++seqRef.current;
        setFailure(null);
        try {
            const res = await fetchMarketplaceComments(id);
            if (seqRef.current !== seq) return;
            setThread({ targetId: id, comments: res.comments, canComment: res.canComment });
            patchMarketplaceCommentSummary(id, res.total, latestOf(res.comments));
        } catch (err) {
            if (seqRef.current !== seq) return;
            const status = (err as { status?: number } | null)?.status;
            setFailure({ targetId: id, unsupported: status === 404 || status === 501, message: messageOf(err) });
        }
    }, []);

    React.useEffect(() => {
        setThread(null);
        setFailure(null);
        setDraft('');
        setTag(null);
        setReplyTo(null);
        setFilter('all');
        setSort('newest');
        setActionError(null);
        setSending(false);
        setDeletingId(null);
        sendingRef.current = false;
        likingRef.current.clear();
        if (targetId) void load(targetId);
        return () => { seqRef.current += 1; };
    }, [load, targetId]);

    // Between a change of item and its effect, the state still belongs to the previous one.
    const current = thread && thread.targetId === targetId ? thread : null;
    const failed = failure && failure.targetId === targetId ? failure : null;
    const body = draft.trim();
    const ready = Boolean(current || failed);
    const onReadyRef = React.useRef(onReady);
    onReadyRef.current = onReady;

    const focusComposer = (stay = false) => {
        const input = inputRef.current as unknown as { focus?: (options?: { preventScroll?: boolean }) => void } | null;
        if (Platform.OS === 'web' && stay) input?.focus?.({ preventScroll: true });
        else input?.focus?.();
    };
    React.useEffect(() => {
        if (!ready) return;
        // The page scrolls here smoothly; the browser's own jump to the field would cut that short.
        if (autoFocus) focusComposer(true);
        onReadyRef.current?.();
    }, [ready, autoFocus]);

    const patchComment = (id: string, patch: Partial<MarketplaceCommentView>) =>
        setThread((prev) => (prev ? { ...prev, comments: prev.comments.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)) } : prev));

    const send = async () => {
        if (!targetId || !body || sendingRef.current) return;
        const seq = seqRef.current;
        sendingRef.current = true;
        setSending(true);
        setActionError(null);
        try {
            const res = await postMarketplaceComment(targetId, body, { tag, replyToCommentId: replyTo?.id ?? null });
            patchMarketplaceCommentSummary(targetId, res.commentCount, res.comment.createdAt);
            if (seqRef.current !== seq) return;
            setDraft('');
            setTag(null);
            setReplyTo(null);
            // Your own comment is always the first thing you see after sending it.
            setSort('newest');
            setFilter((prev) => (prev === 'all' || prev === res.comment.tag ? prev : 'all'));
            setThread((prev) => (prev && prev.targetId === targetId ? { ...prev, comments: [...prev.comments, res.comment] } : prev));
        } catch (err) {
            if (seqRef.current === seq) setActionError(messageOf(err));
        } finally {
            if (seqRef.current === seq) {
                sendingRef.current = false;
                setSending(false);
            }
        }
    };

    const like = async (comment: MarketplaceCommentView) => {
        if (!targetId || likingRef.current.has(comment.id)) return;
        const seq = seqRef.current;
        const before = { likedByMe: comment.likedByMe === true, likeCount: comment.likeCount ?? 0 };
        const next = !before.likedByMe;
        likingRef.current.add(comment.id);
        setActionError(null);
        patchComment(comment.id, { likedByMe: next, likeCount: Math.max(0, before.likeCount + (next ? 1 : -1)) });
        try {
            const res = await toggleMarketplaceCommentLike(targetId, comment.id, next);
            if (seqRef.current === seq) patchComment(comment.id, { likedByMe: res.liked, likeCount: res.likeCount });
        } catch (err) {
            if (seqRef.current !== seq) return;
            patchComment(comment.id, before);
            setActionError(messageOf(err));
        } finally {
            if (seqRef.current === seq) likingRef.current.delete(comment.id);
        }
    };

    const remove = async (comment: MarketplaceCommentView) => {
        if (!targetId || deletingId) return;
        const seq = seqRef.current;
        const confirmed = await Modal.confirm(
            zh ? '删除这条评论？' : 'Delete this comment?',
            zh ? '删除后无法恢复。' : 'This cannot be undone.',
            { cancelText: zh ? '取消' : 'Cancel', confirmText: zh ? '删除' : 'Delete', destructive: true },
        );
        if (!confirmed || seqRef.current !== seq) return;
        setDeletingId(comment.id);
        setActionError(null);
        try {
            const res = await deleteMarketplaceComment(targetId, comment.id);
            const left = (current?.comments ?? []).filter((entry) => entry.id !== comment.id);
            patchMarketplaceCommentSummary(targetId, res.commentCount, latestOf(left));
            if (seqRef.current !== seq) return;
            setReplyTo((prev) => (prev?.id === comment.id ? null : prev));
            setThread((prev) => (prev && prev.targetId === targetId ? { ...prev, comments: prev.comments.filter((entry) => entry.id !== comment.id) } : prev));
        } catch (err) {
            if (seqRef.current === seq) setActionError(messageOf(err));
        } finally {
            if (seqRef.current === seq) setDeletingId(null);
        }
    };

    const nameOf = (name: string | null | undefined) => name || (zh ? '团队成员' : 'Teammate');
    const tagLabel = (entry: { emoji: string; zh: string; en: string }) => `${entry.emoji} ${zh ? entry.zh : entry.en}`;
    const inset = embedded ? 0 : compact ? uiSpace.lg : 18;

    const pill = (testID: string, label: string, active: boolean, onPress: () => void, tone: UiTone = 'accent', role: 'radio' | 'checkbox' = 'radio') => (
        <Pressable
            key={testID}
            testID={testID}
            interaction="none"
            accessibilityRole={role}
            accessibilityLabel={label}
            accessibilityState={{ checked: active }}
            aria-checked={active}
            {...touchTarget(28, 6)}
            onPress={onPress}
            style={{ height: 28, paddingHorizontal: 10, borderRadius: 14, flexShrink: 0, justifyContent: 'center', borderWidth: 1, borderColor: active ? tones[tone].border : 'transparent', backgroundColor: active ? tones[tone].bg : colors.subtle }}
        >
            <StableTabLabel label={label} active={active} color={active ? tones[tone].fg : theme.colors.textSecondary} style={{ fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'] }} />
        </Pressable>
    );

    const note = (testID: string, icon: React.ComponentProps<typeof Ionicons>['name'], title: string, hint?: string, action?: React.ReactNode) => (
        <View testID={testID} style={{ alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: uiSpace.lg, paddingVertical: 28 }}>
            <View style={{ width: 40, height: 40, borderRadius: 20, marginBottom: 4, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.subtle }}>
                <Ionicons name={icon} size={18} color={theme.colors.textSecondary} />
            </View>
            <Text style={{ fontSize: 14, lineHeight: 20, textAlign: 'center', color: theme.colors.text, ...Typography.default('semiBold') }}>{title}</Text>
            {hint ? <Text style={{ fontSize: 13, lineHeight: 18, textAlign: 'center', maxWidth: 360, color: theme.colors.textSecondary, ...Typography.default() }}>{hint}</Text> : null}
            {action}
        </View>
    );

    const sendDisabled = sending || body.length === 0;
    const composer = (
        <View testID="marketplace-comment-composer" style={{ borderWidth: 1, borderColor: theme.colors.divider, borderRadius: uiRadius.card, padding: 10, gap: 8, backgroundColor: theme.colors.surface }}>
            {replyTo ? (
                <View testID="marketplace-comment-reply-banner" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 10, paddingRight: 4, minHeight: 32, borderRadius: uiRadius.control, backgroundColor: colors.brandSoft }}>
                    <Ionicons name="return-down-forward-outline" size={14} color={colors.brandInk} />
                    <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 12, lineHeight: 16, color: colors.brandInk, ...Typography.default() }}>
                        {zh ? `回复 @${nameOf(replyTo.authorName)}：${excerptOf(replyTo.body)}` : `Replying to @${nameOf(replyTo.authorName)}: ${excerptOf(replyTo.body)}`}
                    </Text>
                    <Pressable
                        testID="marketplace-comment-reply-cancel"
                        accessibilityRole="button"
                        accessibilityLabel={zh ? '取消回复' : 'Cancel reply'}
                        {...touchTarget(24)}
                        onPress={() => setReplyTo(null)}
                        style={{ width: 24, height: 24, borderRadius: 12, flexShrink: 0, alignItems: 'center', justifyContent: 'center' }}
                    >
                        <Ionicons name="close" size={14} color={colors.brandInk} />
                    </Pressable>
                </View>
            ) : null}
            <TextInput
                ref={inputRef}
                testID="marketplace-comment-input"
                accessibilityLabel={zh ? '写评论' : 'Write a comment'}
                value={draft}
                onChangeText={(value) => setDraft(value.slice(0, MARKETPLACE_COMMENT_MAX))}
                maxLength={MARKETPLACE_COMMENT_MAX}
                multiline
                numberOfLines={3}
                placeholder={replyTo ? (zh ? '写下你的回复…' : 'Write your reply…') : (zh ? '分享用法、效果或问题…' : 'Share a tip, a result or a question…')}
                placeholderTextColor={colors.tertiary}
                onKeyPress={(event: any) => {
                    const native = event?.nativeEvent;
                    if (Platform.OS !== 'web' || native?.key !== 'Enter' || !(native.metaKey || native.ctrlKey) || native.isComposing) return;
                    event.preventDefault?.();
                    void send();
                }}
                style={{
                    minHeight: 64, maxHeight: 180, paddingHorizontal: 4, paddingVertical: 2, textAlignVertical: 'top',
                    // Below 16px iOS zooms the page in on focus.
                    ...(compact ? { fontSize: 16, lineHeight: 24 } : { fontSize: 14, lineHeight: 20 }), color: theme.colors.text, ...Typography.default(),
                    ...(Platform.OS === 'web' ? ({ outlineStyle: 'none', resize: 'none' } as object) : null),
                }}
            />
            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <View testID="marketplace-comment-tags" style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                    {TAGS.map((entry) => pill(`marketplace-comment-tag-${entry.key}`, tagLabel(entry), tag === entry.key, () => setTag((prev) => (prev === entry.key ? null : entry.key)), entry.tone, 'checkbox'))}
                </View>
                <View style={{ flexGrow: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 10 }}>
                    {draft.length > COUNTER_FROM ? (
                        <Text testID="marketplace-comment-counter" style={{ fontSize: 11, lineHeight: 16, fontVariant: ['tabular-nums'], color: draft.length >= MARKETPLACE_COMMENT_MAX ? tones.danger.fg : theme.colors.textSecondary, ...Typography.default() }}>
                            {`${draft.length} / ${MARKETPLACE_COMMENT_MAX}`}
                        </Text>
                    ) : null}
                    {compact || Platform.OS !== 'web' ? null : (
                        <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>{zh ? '⌘ / Ctrl + Enter 发送' : '⌘ / Ctrl + Enter to send'}</Text>
                    )}
                    <Pressable
                        testID="marketplace-comment-send"
                        accessibilityRole="button"
                        accessibilityState={{ disabled: sendDisabled, busy: sending }}
                        disabled={sendDisabled}
                        onPress={() => void send()}
                        style={{ height: compact ? 36 : 32, paddingHorizontal: 16, borderRadius: uiRadius.control, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.brand, opacity: body.length === 0 ? 0.4 : 1 }}
                    >
                        <BusySlot busy={sending} size={14} color={colors.onBrand}>
                            <Text style={{ fontSize: 13, lineHeight: 18, color: colors.onBrand, ...Typography.default('semiBold') }}>{replyTo ? (zh ? '回复' : 'Reply') : (zh ? '发送' : 'Send')}</Text>
                        </BusySlot>
                    </Pressable>
                </View>
            </View>
        </View>
    );

    const renderComment = (comment: MarketplaceCommentView) => {
        const category = TAGS.find((entry) => entry.key === comment.tag);
        const liked = comment.likedByMe === true;
        const likes = comment.likeCount ?? 0;
        return (
            <View key={comment.id} testID={`marketplace-comment-${comment.id}`} style={{ gap: 8, padding: 14, borderRadius: uiRadius.card, borderWidth: 1, borderColor: theme.colors.divider, backgroundColor: theme.colors.surface }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <MemberIdentityChip
                            testID={`marketplace-comment-author-${comment.id}`}
                            accountId={comment.authorAccountId}
                            name={nameOf(comment.authorName)}
                            department={comment.authorDepartment}
                            size={24}
                            nameSize={13}
                        />
                        {comment.isAuthor ? <CommentPill testID={`marketplace-comment-role-author-${comment.id}`} label={zh ? '作者' : 'Author'} tone={tones.accent} /> : null}
                        {comment.isOfficial ? <CommentPill testID={`marketplace-comment-role-official-${comment.id}`} label={zh ? '官方' : 'Official'} tone={tones.neutral} /> : null}
                    </View>
                    {category ? <CommentPill testID={`marketplace-comment-category-${comment.id}`} label={tagLabel(category)} tone={tones[category.tone]} /> : null}
                </View>
                {comment.replyToCommentId ? (
                    <View testID={`marketplace-comment-quote-${comment.id}`} style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: uiRadius.tag, backgroundColor: colors.subtle }}>
                        <Text numberOfLines={2} style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>
                            {`${zh ? '回复' : 'Reply to'} @${nameOf(comment.replyToAuthorName)}${zh ? '：' : ': '}${comment.replyToExcerpt || (zh ? '原评论已删除' : 'the original was deleted')}`}
                        </Text>
                    </View>
                ) : null}
                <Text
                    selectable
                    style={{ fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default(), ...(Platform.OS === 'web' ? ({ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' } as object) : null) }}
                >
                    {comment.body}
                </Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 28 }}>
                    <Pressable
                        testID={`marketplace-comment-like-${comment.id}`}
                        accessibilityRole="button"
                        accessibilityLabel={zh ? `有用，${likes} 人` : `Helpful, ${likes}`}
                        accessibilityState={{ selected: liked }}
                        {...touchTarget(28, 6)}
                        onPress={() => void like(comment)}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 4, height: 28, paddingHorizontal: 10, borderRadius: 14, borderWidth: 1, borderColor: liked ? colors.brandBorder : theme.colors.divider, backgroundColor: liked ? colors.brandSoft : 'transparent' }}
                    >
                        <Ionicons name={liked ? 'thumbs-up' : 'thumbs-up-outline'} size={13} color={liked ? colors.brandInk : theme.colors.textSecondary} />
                        <StableTabLabel label={`${zh ? '有用' : 'Helpful'}${likes > 0 ? ` ${likes}` : ''}`} active={liked} color={liked ? colors.brandInk : theme.colors.textSecondary} style={{ fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'] }} />
                    </Pressable>
                    {current?.canComment ? (
                        <Pressable
                            testID={`marketplace-comment-reply-${comment.id}`}
                            accessibilityRole="button"
                            accessibilityLabel={zh ? `回复 ${nameOf(comment.authorName)}` : `Reply to ${nameOf(comment.authorName)}`}
                            {...touchTarget(28, 6)}
                            onPress={() => { setReplyTo(comment); focusComposer(); }}
                            style={{ height: 28, paddingHorizontal: 10, borderRadius: 14, justifyContent: 'center' }}
                        >
                            <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{zh ? '回复' : 'Reply'}</Text>
                        </Pressable>
                    ) : null}
                    <View style={{ flex: 1 }} />
                    <Text style={{ fontSize: 11, lineHeight: 16, fontVariant: ['tabular-nums'], color: theme.colors.textSecondary, ...Typography.default() }}>{formatRelativeShort(comment.createdAt, Date.now())}</Text>
                    {comment.canDelete ? (
                        <Pressable
                            testID={`marketplace-comment-delete-${comment.id}`}
                            accessibilityRole="button"
                            accessibilityLabel={zh ? '删除评论' : 'Delete comment'}
                            disabled={deletingId !== null}
                            {...touchTarget(28, 6)}
                            onPress={() => void remove(comment)}
                            style={{ width: 28, height: 28, borderRadius: 14, flexShrink: 0, alignItems: 'center', justifyContent: 'center' }}
                        >
                            <BusySlot busy={deletingId === comment.id} size={13} color={theme.colors.textSecondary}>
                                <Ionicons name="trash-outline" size={14} color={theme.colors.textSecondary} />
                            </BusySlot>
                        </Pressable>
                    ) : null}
                </View>
            </View>
        );
    };

    let content: React.ReactNode;
    if (!targetId) {
        content = item.scope === 'personal'
            ? note('marketplace-comments-private', 'lock-closed-outline', zh ? '只有你能看到这项能力' : 'Only you can see this capability', zh ? '共享给团队后，就可以在这里一起讨论。' : 'Share with team to start discussions.')
            : note('marketplace-comments-private', 'chatbubbles-outline', zh ? '这项能力不开放讨论' : 'Discussion is not available here');
    } else if (failed) {
        content = failed.unsupported
            ? note('marketplace-comments-unsupported', 'cloud-offline-outline', zh ? '讨论暂不可用' : 'Discussion is not available', zh ? '服务端可能还没升级到支持评论的版本，或这项能力已不可见。' : 'The server may need an update to support comments, or this capability is no longer visible.')
            : note('marketplace-comments-error', 'alert-circle-outline', zh ? '评论没能加载' : 'Comments could not be loaded', failed.message, (
                <Pressable
                    testID="marketplace-comments-retry"
                    accessibilityRole="button"
                    onPress={() => void load(targetId)}
                    style={{ marginTop: 6, minHeight: 32, justifyContent: 'center', paddingHorizontal: 14, borderRadius: uiRadius.control, borderWidth: 1, borderColor: theme.colors.divider }}
                >
                    <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>{zh ? '重试' : 'Retry'}</Text>
                </Pressable>
            ));
    } else if (!current) {
        content = (
            <View testID="marketplace-comments-loading" accessibilityLabel={zh ? '正在加载评论' : 'Loading comments'} style={{ alignItems: 'center', justifyContent: 'center', minHeight: 160 }}>
                <ActivityIndicator size="small" color={theme.colors.textSecondary} />
            </View>
        );
    } else {
        const shown = arrangeComments(current.comments, filter, sort);
        content = (
            <>
                {current.canComment ? composer : (
                    <View testID="marketplace-comments-closed" style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 10, borderRadius: uiRadius.card, backgroundColor: colors.subtle }}>
                        <Ionicons name="lock-closed-outline" size={13} color={theme.colors.textSecondary} />
                        <Text style={{ flex: 1, fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>
                            {item.community?.status === 'pending_review' || item.personal?.communityShare?.status === 'pending_review'
                                ? (zh ? '审核通过并公开后即可评论。' : 'Comments open once this is approved and published.')
                                : (zh ? '当前不能在这里发表评论。' : 'You cannot comment here right now.')}
                        </Text>
                    </View>
                )}
                {actionError ? (
                    <View testID="marketplace-comments-send-error" accessibilityRole="alert" style={{ paddingHorizontal: 10, paddingVertical: 7, borderRadius: uiRadius.control, backgroundColor: tones.danger.bg }}>
                        <Text style={{ fontSize: 12, lineHeight: 16, color: tones.danger.fg, ...Typography.default() }}>{actionError}</Text>
                    </View>
                ) : null}
                {current.comments.length === 0 ? note(
                    'marketplace-comments-empty', 'chatbubbles-outline', zh ? '还没有人评论' : 'No comments yet',
                    current.canComment ? (zh ? '来开个头吧，选一个话题就能开始写。' : 'Be the first. Pick a topic to start writing.') : undefined,
                    current.canComment ? (
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginTop: 8 }}>
                            {STARTERS.map((entry) => (
                                <Pressable
                                    key={entry.key}
                                    testID={`marketplace-comment-starter-${entry.key}`}
                                    accessibilityRole="button"
                                    accessibilityLabel={zh ? entry.zh : entry.en}
                                    {...touchTarget(34, 8)}
                                    onPress={() => { setTag(entry.key); focusComposer(); }}
                                    style={{ height: 34, paddingHorizontal: 14, borderRadius: 17, justifyContent: 'center', borderWidth: 1, borderColor: theme.colors.divider, backgroundColor: theme.colors.surface }}
                                >
                                    <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>{tagLabel(entry)}</Text>
                                </Pressable>
                            ))}
                        </View>
                    ) : null,
                ) : (
                    <>
                        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 16, rowGap: 8 }}>
                            <View testID="marketplace-comments-filter" accessibilityRole="radiogroup" style={{ flexGrow: 1, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                                {pill('marketplace-comments-filter-all', `${zh ? '全部' : 'All'} ${current.comments.length}`, filter === 'all', () => setFilter('all'))}
                                {TAGS.map((entry) => {
                                    const count = current.comments.filter((comment) => comment.tag === entry.key).length;
                                    return pill(`marketplace-comments-filter-${entry.key}`, `${zh ? entry.zh : entry.en}${count > 0 ? ` ${count}` : ''}`, filter === entry.key, () => setFilter(entry.key));
                                })}
                            </View>
                            <View testID="marketplace-comments-sort" accessibilityRole="radiogroup" style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 2 }}>
                                {SORTS.map((entry) => (
                                    <Pressable
                                        key={entry.key}
                                        testID={`marketplace-comments-sort-${entry.key}`}
                                        interaction="none"
                                        accessibilityRole="radio"
                                        accessibilityState={{ checked: sort === entry.key }}
                                        aria-checked={sort === entry.key}
                                        {...touchTarget(28, 14)}
                                        onPress={() => setSort(entry.key)}
                                        style={{ height: 28, justifyContent: 'center' }}
                                    >
                                        <StableTabLabel label={zh ? entry.zh : entry.en} active={sort === entry.key} color={sort === entry.key ? theme.colors.text : theme.colors.textSecondary} style={{ fontSize: 12, lineHeight: 16 }} />
                                    </Pressable>
                                ))}
                            </View>
                        </View>
                        {shown.length > 0 ? (
                            <View testID="marketplace-comments-list" style={{ gap: 10 }}>{shown.map(renderComment)}</View>
                        ) : note('marketplace-comments-filter-empty', 'funnel-outline', zh ? '这个分类下还没有评论' : 'Nothing in this category yet')}
                    </>
                )}
            </>
        );
    }

    const stack = { gap: 12, paddingHorizontal: inset, paddingVertical: embedded ? 0 : 14 };
    return embedded ? <View testID="marketplace-comments-panel" style={stack}>{content}</View> : (
        <View testID="marketplace-comments-panel" style={{ flex: 1, minHeight: 0 }}>
            <ScrollView style={{ flex: 1, minHeight: 0 }} contentContainerStyle={stack} keyboardShouldPersistTaps="handled">{content}</ScrollView>
        </View>
    );
}

function CommentPill({ label, tone, testID }: { label: string; tone: { fg: string; bg: string }; testID: string }) {
    return (
        <View testID={testID} style={{ flexShrink: 0, paddingHorizontal: 6, paddingVertical: 1, borderRadius: uiRadius.tag, backgroundColor: tone.bg }}>
            <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: tone.fg, ...Typography.default('semiBold') }}>{label}</Text>
        </View>
    );
}
