import * as React from 'react';
import { Platform, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { uiTones } from '@/components/ui/tokens';
import { Modal } from '@/modal';
import { FEEDBACK_COMMENT_MAX, addFeedbackComment, deleteFeedbackComment, type CommunityBoard, type FeedbackComment, type FeedbackItemView } from '@/sync/apiFeedback';
import { resolveHonorBadgeMeta } from '@/sync/apiHonors';
import { useMemberHonor } from '@/sync/useMemberHonors';
import { HonorBadgePill } from '../honors/HonorBadgePill';
import { honorZh } from '../honors/honorCopy';
import { HonorTitleBadge } from '../honors/HonorTitleBadge';
import { MemberFramedAvatar } from '../honors/MemberFramedAvatar';
import { openMemberMiniProfile } from '../honors/MemberIdentityChip';
import { ProfileBannerArt } from '../honors/ProfileBannerArt';
import { lmcColors } from '../lmcColors';
import { communityCopy } from './communityCopy';
import { CommunityMarkdown } from './CommunityMarkdown';
import { stripMarkdownExcerpt } from './communityMarkdownExcerpt';

const ITEM_ENTER = (Platform.OS === 'web' ? { dataSet: { yulorItemEnter: 'true' } } : {}) as object;

/** The author's organizational department. Community posts show where someone works, never their admin role. */
export function DepartmentPill({ department, testID }: { department?: string | null; testID?: string }) {
    const { theme } = useUnistyles();
    const tone = uiTones(theme).accent;
    if (!department) return null;
    return (
        <View testID={testID} style={{ flexDirection: 'row', alignItems: 'center', gap: 3, maxWidth: '100%', minWidth: 0, flexShrink: 1, height: 20, paddingHorizontal: 7, borderRadius: 999, borderWidth: 1, borderColor: tone.border, backgroundColor: tone.bg }}>
            <Ionicons name="business-outline" size={11} color={tone.fg} />
            <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: tone.fg, flexShrink: 1, ...Typography.default('semiBold') }}>{department}</Text>
        </View>
    );
}

/** Title plaque and featured badge a member chose to wear, when honors are on. */
function Cosmetics({ accountId, titleSize = 'sm', badges = 1 }: { accountId: string; titleSize?: 'sm' | 'md'; badges?: number }) {
    const { member, directory } = useMemberHonor(accountId);
    if (!member) return null;
    const zh = honorZh();
    const shown = badges > 1 ? member.showcaseBadges.slice(0, badges) : member.featuredBadge ? [member.featuredBadge] : [];
    return (
        <>
            {member.equippedTitle ? <HonorTitleBadge titleId={member.equippedTitle.id} label={zh ? member.equippedTitle.zh : member.equippedTitle.en} titleStyle={member.equippedTitle} size={titleSize} /> : null}
            {shown.map((badge) => {
                const meta = resolveHonorBadgeMeta(badge.id, directory);
                return meta ? <HonorBadgePill key={badge.id} look={meta} label={zh ? meta.nameZh : meta.nameEn} isRare={badge.isRare} testID={`community-badge-${badge.id}`} /> : null;
            })}
        </>
    );
}

/**
 * Avatar, name, department, title plaque and badge for a feed card or a comment. It is one button
 * that opens the member's profile card, so it must never sit inside another pressable.
 * `compact` keeps feed cards calm: inline muted department + time, reserving full title plaques
 * and badges for the detail hero and mini profile card so list cards never look plastered with pills.
 */
export function CommunityAuthor({ accountId, name, department, avatar = 36, meta, compact = false, testID }: {
    accountId: string;
    name: string;
    department?: string | null;
    avatar?: number;
    /** Trailing text, such as the time. */
    meta?: string;
    /** Quiet single-line layout for dense feed lists (no bordered department pill or extra badge row). */
    compact?: boolean;
    testID?: string;
}) {
    const { theme } = useUnistyles();
    const { member, communityConfig } = useMemberHonor(accountId);
    const copy = communityCopy();
    const resolvedDept = department ?? member?.department?.topDeptName;
    if (compact) {
        return (
            <Pressable
                testID={testID}
                accessibilityRole="button"
                accessibilityLabel={copy.profileOf(name)}
                onPress={(event) => { event?.stopPropagation?.(); openMemberMiniProfile(accountId); }}
                style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 9,
                    minWidth: 0,
                    flexShrink: 1,
                    paddingVertical: 4,
                    paddingLeft: 4,
                    paddingRight: 12,
                    marginLeft: -4,
                    marginVertical: -4,
                    borderRadius: 999,
                }}
            >
                <MemberFramedAvatar name={name} avatarUrl={member?.avatarUrl} level={member?.highestTierLevel ?? 1} size={avatar} frameId={member?.equippedFrameId} holidayFramesEnabled={communityConfig.holidayFramesEnabled} />
                <View style={{ flexShrink: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 5, rowGap: 2 }}>
                    <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, flexShrink: 1, ...Typography.default('semiBold') }}>{name}</Text>
                    {resolvedDept ? <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary, flexShrink: 1, ...Typography.default() }}>{resolvedDept}</Text> : null}
                    {resolvedDept && meta ? <Text style={{ fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>·</Text> : null}
                    {meta ? <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>{meta}</Text> : null}
                </View>
            </Pressable>
        );
    }
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={copy.profileOf(name)}
            onPress={(event) => { event?.stopPropagation?.(); openMemberMiniProfile(accountId); }}
            style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
                minWidth: 0,
                flexShrink: 1,
                paddingVertical: 4,
                paddingLeft: 4,
                paddingRight: 12,
                marginLeft: -4,
                marginVertical: -4,
                borderRadius: 999,
            }}
        >
            <MemberFramedAvatar name={name} avatarUrl={member?.avatarUrl} level={member?.highestTierLevel ?? 1} size={avatar} frameId={member?.equippedFrameId} holidayFramesEnabled={communityConfig.holidayFramesEnabled} />
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 6, rowGap: 3 }}>
                    <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, flexShrink: 1, ...Typography.default('semiBold') }}>{name}</Text>
                    <DepartmentPill department={resolvedDept} />
                    {meta ? <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>{meta}</Text> : null}
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                    <Cosmetics accountId={accountId} />
                </View>
            </View>
        </Pressable>
    );
}

/** The main-floor identity card of a post: banner, framed avatar, department, title plaque and showcase badges. */
export function CommunityAuthorHero({ accountId, name, department, meta }: { accountId: string; name: string; department?: string | null; meta: string }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { member, communityConfig } = useMemberHonor(accountId);
    const copy = communityCopy();
    const banner = member?.equippedBannerId ?? null;
    return (
        <Pressable
            testID="community-author-hero"
            accessibilityRole="button"
            accessibilityLabel={copy.profileOf(name)}
            onPress={() => openMemberMiniProfile(accountId)}
            style={{ borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: banner ? theme.colors.surface : colors.subtle, overflow: 'visible', zIndex: 2 }}
        >
            {banner ? (
                <View style={{ borderTopLeftRadius: 13, borderTopRightRadius: 13, overflow: 'hidden' }}>
                    <ProfileBannerArt bannerId={banner} assetUrl={member?.equippedBannerAssetUrl} responsive={{ aspectRatio: 15 / 4, minHeight: 84, maxHeight: 136 }} testID="community-author-banner" />
                </View>
            ) : null}
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12, padding: 12, marginTop: banner ? -22 : 0, overflow: 'visible' }}>
                <View style={{ borderRadius: 999, padding: 2, backgroundColor: banner ? theme.colors.surface : 'transparent', overflow: 'visible', zIndex: 2 }}>
                    <MemberFramedAvatar name={name} avatarUrl={member?.avatarUrl} level={member?.highestTierLevel ?? 1} size={44} frameId={member?.equippedFrameId} holidayFramesEnabled={communityConfig.holidayFramesEnabled} />
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: 5, paddingTop: banner ? 24 : 0 }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 4 }}>
                        <Text numberOfLines={1} style={{ fontSize: 15, lineHeight: 20, color: theme.colors.text, flexShrink: 1, ...Typography.default('semiBold') }}>{name}</Text>
                        <DepartmentPill department={department ?? member?.department?.topDeptName} testID="community-author-department" />
                        <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>{meta}</Text>
                    </View>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                        <Cosmetics accountId={accountId} titleSize="sm" badges={3} />
                    </View>
                </View>
            </View>
        </Pressable>
    );
}

function SmallAction({ testID, label, icon, onPress, danger, disabled }: { testID: string; label: string; icon: React.ComponentProps<typeof Ionicons>['name']; onPress: () => void; danger?: boolean; disabled?: boolean }) {
    const { theme } = useUnistyles();
    const ink = danger ? theme.colors.textDestructive : theme.colors.textSecondary;
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} hitSlop={6} style={{ flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 24, paddingHorizontal: 6, borderRadius: 6, opacity: disabled ? 0.5 : 1 }}>
            <Ionicons name={icon} size={12} color={ink} />
            <Text style={{ fontSize: 11, lineHeight: 16, color: ink, ...Typography.default('semiBold') }}>{label}</Text>
        </Pressable>
    );
}

/**
 * Numbered comment floors with identity, one level of quoted reply, delete with confirmation and
 * the composer. Shared by both boards; only the feedback board marks official replies.
 */
export function CommunityCommentThread({ item, board, onUpdated, timeOf, opened }: {
    item: FeedbackItemView;
    board: CommunityBoard;
    onUpdated: (item: FeedbackItemView) => void;
    timeOf: (ts: number) => string;
    /** Comment ids present when the item opened; later ones arrive with an entrance. */
    opened?: ReadonlySet<string>;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const tones = uiTones(theme);
    const copy = communityCopy();
    const [draft, setDraft] = React.useState('');
    const [sending, setSending] = React.useState(false);
    const [replyTo, setReplyTo] = React.useState<FeedbackComment | null>(null);
    const [confirming, setConfirming] = React.useState<string | null>(null);
    const [removing, setRemoving] = React.useState(false);
    const meta = { fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() };
    const fail = (error: unknown) => Modal.alert(copy.actionFailed, error instanceof Error && error.message ? error.message : undefined);

    const send = async () => {
        const body = draft.trim();
        if (!body || sending) return;
        setSending(true);
        try {
            const result = replyTo ? await addFeedbackComment(item.id, body, replyTo.id) : await addFeedbackComment(item.id, body);
            onUpdated(result.item);
            setDraft('');
            setReplyTo(null);
        } catch (error) {
            fail(error);
        } finally {
            setSending(false);
        }
    };
    const remove = async (commentId: string) => {
        setRemoving(true);
        try {
            const result = await deleteFeedbackComment(item.id, commentId);
            onUpdated(result.item);
            if (replyTo?.id === commentId) setReplyTo(null);
        } catch (error) {
            fail(error);
        } finally {
            setRemoving(false);
            setConfirming(null);
        }
    };

    return (
        <View testID="community-comment-thread" style={{ gap: 10 }}>
            {item.comments.length === 0 ? <Text style={meta}>{copy.noComments}</Text> : null}
            {item.comments.map((entry, index) => (
                <View key={entry.id} testID={`feedback-comment-${entry.id}`} {...(!opened || opened.has(entry.id) ? {} : ITEM_ENTER)} style={{ gap: 6, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: colors.border }}>
                    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
                        <CommunityAuthor accountId={entry.authorAccountId} name={entry.authorName} department={entry.authorDepartment} avatar={32} meta={timeOf(entry.createdAt)} testID={`feedback-comment-author-${entry.id}`} />
                        <View style={{ flex: 1 }} />
                        {board === 'feedback' && entry.isOfficial ? (
                            <View testID="feedback-official-badge" style={{ paddingHorizontal: 7, paddingVertical: 1, borderRadius: 999, borderWidth: 1, backgroundColor: tones.accent.bg, borderColor: tones.accent.border }}>
                                <Text style={{ fontSize: 11, lineHeight: 16, color: tones.accent.fg, ...Typography.default('semiBold') }}>{copy.official}</Text>
                            </View>
                        ) : null}
                        <Text testID={`community-floor-${entry.id}`} style={{ ...meta, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}>{copy.floor(index + 1)}</Text>
                    </View>
                    {entry.replyToCommentId && entry.replyToAuthorName ? (
                        <View testID={`community-quote-${entry.id}`} style={{ gap: 2, paddingVertical: 6, paddingHorizontal: 8, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.subtle }}>
                            <Text numberOfLines={1} style={{ ...meta, ...Typography.default('semiBold') }}>{[entry.replyToAuthorName, entry.replyToAuthorDepartment].filter(Boolean).join(' · ')}</Text>
                            {entry.replyToExcerpt ? <Text numberOfLines={2} style={meta}>{stripMarkdownExcerpt(entry.replyToExcerpt)}</Text> : null}
                        </View>
                    ) : null}
                    <CommunityMarkdown markdown={entry.body} compact testID={`feedback-comment-body-${entry.id}`} />
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 4, marginLeft: -6 }}>
                        <SmallAction testID={`community-reply-${entry.id}`} icon="arrow-undo-outline" label={copy.reply} onPress={() => setReplyTo(entry)} />
                        {entry.canDelete ? (confirming === entry.id ? (
                            <>
                                <SmallAction testID={`community-comment-delete-confirm-${entry.id}`} icon="trash-outline" danger disabled={removing} label={copy.confirmDeleteComment} onPress={() => { void remove(entry.id); }} />
                                <SmallAction testID={`community-comment-delete-cancel-${entry.id}`} icon="close-outline" disabled={removing} label={copy.cancel} onPress={() => setConfirming(null)} />
                            </>
                        ) : (
                            <SmallAction testID={`community-comment-delete-${entry.id}`} icon="trash-outline" label={copy.deleteComment} onPress={() => setConfirming(entry.id)} />
                        )) : null}
                    </View>
                </View>
            ))}
            {replyTo ? (
                <View testID="community-reply-chip" style={{ flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', maxWidth: '100%', paddingLeft: 10, paddingRight: 4, minHeight: 28, borderRadius: 999, backgroundColor: colors.subtle, borderWidth: 1, borderColor: colors.border }}>
                    <Ionicons name="arrow-undo-outline" size={12} color={theme.colors.textSecondary} />
                    <Text numberOfLines={1} style={{ ...meta, color: theme.colors.text, flexShrink: 1 }}>{copy.replyingTo(replyTo.authorName)}</Text>
                    <Pressable testID="community-reply-cancel" accessibilityRole="button" accessibilityLabel={copy.cancelReply} onPress={() => setReplyTo(null)} hitSlop={6} style={{ width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center' }}>
                        <Ionicons name="close" size={13} color={theme.colors.textSecondary} />
                    </Pressable>
                </View>
            ) : null}
            <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8 }}>
                <TextInput
                    testID="feedback-comment-input"
                    value={draft}
                    onChangeText={(value) => setDraft(value.slice(0, FEEDBACK_COMMENT_MAX))}
                    placeholder={copy.commentPlaceholder}
                    placeholderTextColor={theme.colors.textSecondary}
                    accessibilityLabel={copy.commentPlaceholder}
                    multiline
                    style={{ flex: 1, minWidth: 0, minHeight: 38, maxHeight: 120, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 10, borderWidth: 1, borderColor: colors.border, color: theme.colors.text, fontSize: 13, lineHeight: 20, ...Typography.default(), ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {}) }}
                />
                <Pressable
                    testID="feedback-comment-send"
                    accessibilityRole="button"
                    accessibilityLabel={copy.send}
                    disabled={!draft.trim() || sending}
                    onPress={send}
                    style={{ minHeight: 38, paddingHorizontal: 14, borderRadius: 10, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center', opacity: !draft.trim() || sending ? 0.5 : 1 }}
                >
                    <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>{copy.send}</Text>
                </Pressable>
            </View>
        </View>
    );
}
