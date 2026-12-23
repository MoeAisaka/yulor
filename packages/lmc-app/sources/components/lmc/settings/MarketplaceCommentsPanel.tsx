import * as React from 'react';
import { ActivityIndicator, Platform, ScrollView, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { BusySlot } from '@/components/ui/BusySlot';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { touchTarget, uiRadius, uiSpace, uiTones } from '@/components/ui/tokens';
import {
    deleteMarketplaceComment,
    fetchMarketplaceComments,
    patchMarketplaceCommentSummary,
    postMarketplaceComment,
    type MarketplaceCommentView,
    type MarketplaceItemView,
} from '@/sync/apiMarketplace';
import { canonicalCommentItemId } from '@/sync/marketplaceCommunity';
import { formatRelativeShort } from '@/utils/lmc/sessionStatusLine';
import { MemberIdentityChip } from '../honors/MemberIdentityChip';
import { lmcColors } from '../lmcColors';

export const MARKETPLACE_COMMENT_MAX = 1000;
const COUNTER_FROM = 750;

type Thread = { targetId: string; comments: MarketplaceCommentView[]; canComment: boolean };
type Failure = { targetId: string; unsupported: boolean; message: string };

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));
const latestOf = (comments: readonly MarketplaceCommentView[]): number | null =>
    comments.reduce<number | null>((latest, comment) => (latest === null || comment.createdAt > latest ? comment.createdAt : latest), null);

/** Discussion of one team-visible capability: oldest first, with the composer held at the bottom. */
export function MarketplaceCommentsPanel({ item, zh, commentsEnabled, compact = false, autoFocus = false }: {
    item: MarketplaceItemView;
    zh: boolean;
    commentsEnabled: boolean;
    compact?: boolean;
    autoFocus?: boolean;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const tones = uiTones(theme);
    const targetId = canonicalCommentItemId(item, commentsEnabled);
    const [thread, setThread] = React.useState<Thread | null>(null);
    const [failure, setFailure] = React.useState<Failure | null>(null);
    const [draft, setDraft] = React.useState('');
    const [sending, setSending] = React.useState(false);
    const [deletingId, setDeletingId] = React.useState<string | null>(null);
    const [sendError, setSendError] = React.useState<string | null>(null);
    const scrollRef = React.useRef<ScrollView | null>(null);
    const followRef = React.useRef(false);
    /** Rises with every load and every change of item, so a late answer finds itself outdated. */
    const seqRef = React.useRef(0);
    const sendingRef = React.useRef(false);

    const load = React.useCallback(async (id: string) => {
        const seq = ++seqRef.current;
        setFailure(null);
        try {
            const res = await fetchMarketplaceComments(id);
            if (seqRef.current !== seq) return;
            const comments = [...res.comments].sort((a, b) => a.createdAt - b.createdAt);
            setThread({ targetId: id, comments, canComment: res.canComment });
            patchMarketplaceCommentSummary(id, res.total, latestOf(comments));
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
        setSendError(null);
        setSending(false);
        setDeletingId(null);
        sendingRef.current = false;
        if (targetId) void load(targetId);
        return () => { seqRef.current += 1; };
    }, [load, targetId]);

    // Between a change of item and its effect, the state still belongs to the previous one.
    const current = thread && thread.targetId === targetId ? thread : null;
    const failed = failure && failure.targetId === targetId ? failure : null;
    const body = draft.trim();

    const send = async () => {
        if (!targetId || !body || sendingRef.current) return;
        const seq = seqRef.current;
        sendingRef.current = true;
        setSending(true);
        setSendError(null);
        try {
            const res = await postMarketplaceComment(targetId, body);
            patchMarketplaceCommentSummary(targetId, res.commentCount, res.comment.createdAt);
            if (seqRef.current !== seq) return;
            followRef.current = true;
            setDraft('');
            setThread((prev) => (prev && prev.targetId === targetId ? { ...prev, comments: [...prev.comments, res.comment] } : prev));
        } catch (err) {
            if (seqRef.current === seq) setSendError(messageOf(err));
        } finally {
            if (seqRef.current === seq) {
                sendingRef.current = false;
                setSending(false);
            }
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
        setSendError(null);
        try {
            const res = await deleteMarketplaceComment(targetId, comment.id);
            const left = (current?.comments ?? []).filter((entry) => entry.id !== comment.id);
            patchMarketplaceCommentSummary(targetId, res.commentCount, latestOf(left));
            if (seqRef.current !== seq) return;
            setThread((prev) => (prev && prev.targetId === targetId ? { ...prev, comments: prev.comments.filter((entry) => entry.id !== comment.id) } : prev));
        } catch (err) {
            if (seqRef.current === seq) setSendError(messageOf(err));
        } finally {
            if (seqRef.current === seq) setDeletingId(null);
        }
    };

    const inset = compact ? uiSpace.lg : 18;
    const note = (testID: string, icon: React.ComponentProps<typeof Ionicons>['name'], title: string, hint?: string, action?: React.ReactNode) => (
        <View testID={testID} style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 6, padding: uiSpace.xl }}>
            <View style={{ width: 40, height: 40, borderRadius: 20, marginBottom: 4, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.subtle }}>
                <Ionicons name={icon} size={18} color={theme.colors.textSecondary} />
            </View>
            <Text style={{ fontSize: 14, lineHeight: 20, textAlign: 'center', color: theme.colors.text, ...Typography.default('semiBold') }}>{title}</Text>
            {hint ? <Text style={{ fontSize: 13, lineHeight: 18, textAlign: 'center', maxWidth: 280, color: theme.colors.textSecondary, ...Typography.default() }}>{hint}</Text> : null}
            {action}
        </View>
    );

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
            <View testID="marketplace-comments-loading" accessibilityLabel={zh ? '正在加载评论' : 'Loading comments'} style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: uiSpace.xl }}>
                <ActivityIndicator size="small" color={theme.colors.textSecondary} />
            </View>
        );
    } else if (current.comments.length === 0) {
        content = note('marketplace-comments-empty', 'chatbubbles-outline', zh ? '还没有人评论' : 'No comments yet', current.canComment ? (zh ? '用过之后，说说效果、技巧或遇到的问题。' : 'Tried it? Share how it went, a tip or a question.') : undefined);
    } else {
        content = (
            <ScrollView
                ref={scrollRef}
                testID="marketplace-comments-list"
                style={{ flex: 1, minHeight: 0 }}
                contentContainerStyle={{ paddingHorizontal: inset, paddingVertical: 6 }}
                keyboardShouldPersistTaps="handled"
                onContentSizeChange={() => {
                    // Only your own new comment moves the list.
                    if (!followRef.current) return;
                    followRef.current = false;
                    scrollRef.current?.scrollToEnd?.({ animated: true });
                }}
            >
                {current.comments.map((comment, index) => (
                    <View
                        key={comment.id}
                        testID={`marketplace-comment-${comment.id}`}
                        style={{ gap: 4, paddingVertical: 12, borderTopWidth: index > 0 ? 1 : 0, borderTopColor: theme.colors.divider }}
                    >
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <MemberIdentityChip
                                    testID={`marketplace-comment-author-${comment.id}`}
                                    accountId={comment.authorAccountId}
                                    name={comment.authorName || (zh ? '团队成员' : 'Teammate')}
                                    department={comment.authorDepartment}
                                    size={24}
                                    nameSize={13}
                                />
                                {comment.isAuthor ? <RolePill testID={`marketplace-comment-role-author-${comment.id}`} label={zh ? '作者' : 'Author'} tone={tones.accent} /> : null}
                                {comment.isOfficial ? <RolePill testID={`marketplace-comment-role-official-${comment.id}`} label={zh ? '官方' : 'Official'} tone={tones.neutral} /> : null}
                            </View>
                            {comment.canDelete ? (
                                <Pressable
                                    testID={`marketplace-comment-delete-${comment.id}`}
                                    accessibilityRole="button"
                                    accessibilityLabel={zh ? '删除评论' : 'Delete comment'}
                                    disabled={deletingId !== null}
                                    {...touchTarget(26, 6)}
                                    onPress={() => void remove(comment)}
                                    style={{ width: 26, height: 26, borderRadius: 13, flexShrink: 0, alignItems: 'center', justifyContent: 'center' }}
                                >
                                    <BusySlot busy={deletingId === comment.id} size={13} color={theme.colors.textSecondary}>
                                        <Ionicons name="trash-outline" size={14} color={theme.colors.textSecondary} />
                                    </BusySlot>
                                </Pressable>
                            ) : null}
                        </View>
                        <Text
                            selectable
                            style={{ fontSize: 14, lineHeight: 20, paddingLeft: 33, color: theme.colors.text, ...Typography.default(), ...(Platform.OS === 'web' ? ({ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' } as object) : null) }}
                        >
                            {comment.body}
                        </Text>
                        <Text style={{ paddingLeft: 33, fontSize: 11, lineHeight: 16, fontVariant: ['tabular-nums'], color: theme.colors.textSecondary, ...Typography.default() }}>
                            {formatRelativeShort(comment.createdAt, Date.now())}
                        </Text>
                    </View>
                ))}
            </ScrollView>
        );
    }

    const sendDisabled = sending || body.length === 0;
    return (
        <View testID="marketplace-comments-panel" style={{ flex: 1, minHeight: 0 }}>
            {content}
            {current && !current.canComment ? (
                <View testID="marketplace-comments-closed" style={{ flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: inset, paddingVertical: 12, borderTopWidth: 1, borderTopColor: theme.colors.divider }}>
                    <Ionicons name="lock-closed-outline" size={13} color={theme.colors.textSecondary} />
                    <Text style={{ flex: 1, fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>
                        {item.community?.status === 'pending_review' || item.personal?.communityShare?.status === 'pending_review'
                            ? (zh ? '审核通过并公开后即可评论。' : 'Comments open once this is approved and published.')
                            : (zh ? '当前不能在这里发表评论。' : 'You cannot comment here right now.')}
                    </Text>
                </View>
            ) : null}
            {current?.canComment ? (
                <View style={{ flexShrink: 0, gap: 8, paddingHorizontal: inset, paddingVertical: 12, borderTopWidth: 1, borderTopColor: theme.colors.divider }}>
                    {sendError ? (
                        <View testID="marketplace-comments-send-error" accessibilityRole="alert" style={{ paddingHorizontal: 10, paddingVertical: 7, borderRadius: uiRadius.control, backgroundColor: tones.danger.bg }}>
                            <Text style={{ fontSize: 12, lineHeight: 16, color: tones.danger.fg, ...Typography.default() }}>{sendError}</Text>
                        </View>
                    ) : null}
                    <View style={{ borderWidth: 1, borderColor: theme.colors.divider, borderRadius: uiRadius.card, padding: 6, gap: 4, backgroundColor: colors.subtle }}>
                        <TextInput
                            testID="marketplace-comment-input"
                            accessibilityLabel={zh ? '写评论' : 'Write a comment'}
                            value={draft}
                            onChangeText={(value) => setDraft(value.slice(0, MARKETPLACE_COMMENT_MAX))}
                            maxLength={MARKETPLACE_COMMENT_MAX}
                            multiline
                            numberOfLines={2}
                            autoFocus={autoFocus}
                            placeholder={zh ? '分享用法、效果或问题…' : 'Share a tip, a result or a question…'}
                            placeholderTextColor={colors.tertiary}
                            onKeyPress={(event: any) => {
                                const native = event?.nativeEvent;
                                if (Platform.OS !== 'web' || native?.key !== 'Enter' || !(native.metaKey || native.ctrlKey) || native.isComposing) return;
                                event.preventDefault?.();
                                void send();
                            }}
                            style={{
                                minHeight: 44, maxHeight: 132, paddingHorizontal: 6, paddingVertical: 4, textAlignVertical: 'top',
                                // Below 16px iOS zooms the page in on focus.
                                ...(compact ? { fontSize: 16, lineHeight: 24 } : { fontSize: 14, lineHeight: 20 }), color: theme.colors.text, ...Typography.default(),
                                ...(Platform.OS === 'web' ? ({ outlineStyle: 'none', resize: 'none' } as object) : null),
                            }}
                        />
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 6 }}>
                            <Text numberOfLines={1} style={{ flex: 1, fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>
                                {compact || Platform.OS !== 'web' ? '' : (zh ? '⌘ / Ctrl + Enter 发送' : '⌘ / Ctrl + Enter to send')}
                            </Text>
                            {draft.length > COUNTER_FROM ? (
                                <Text testID="marketplace-comment-counter" style={{ fontSize: 11, lineHeight: 16, fontVariant: ['tabular-nums'], color: draft.length >= MARKETPLACE_COMMENT_MAX ? tones.danger.fg : theme.colors.textSecondary, ...Typography.default() }}>
                                    {`${draft.length} / ${MARKETPLACE_COMMENT_MAX}`}
                                </Text>
                            ) : null}
                            <Pressable
                                testID="marketplace-comment-send"
                                accessibilityRole="button"
                                accessibilityState={{ disabled: sendDisabled, busy: sending }}
                                disabled={sendDisabled}
                                onPress={() => void send()}
                                style={{ height: compact ? 36 : 30, paddingHorizontal: 14, borderRadius: uiRadius.control, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.brand, opacity: body.length === 0 ? 0.4 : 1 }}
                            >
                                <BusySlot busy={sending} size={14} color={colors.onBrand}>
                                    <Text style={{ fontSize: 13, lineHeight: 18, color: colors.onBrand, ...Typography.default('semiBold') }}>{zh ? '发送' : 'Send'}</Text>
                                </BusySlot>
                            </Pressable>
                        </View>
                    </View>
                </View>
            ) : null}
        </View>
    );
}

function RolePill({ label, tone, testID }: { label: string; tone: { fg: string; bg: string }; testID: string }) {
    return (
        <View testID={testID} style={{ flexShrink: 0, paddingHorizontal: 6, borderRadius: uiRadius.tag, backgroundColor: tone.bg }}>
            <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: tone.fg, ...Typography.default('semiBold') }}>{label}</Text>
        </View>
    );
}
