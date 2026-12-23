import * as React from 'react';
import { MemberIdentityChip } from '../honors/MemberIdentityChip';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { BusySlot } from '@/components/ui/BusySlot';
import { Text } from '@/components/StyledText';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { uiTones } from '@/components/ui/tokens';
import {
    patchMarketplaceStoreItem,
    refreshMarketplaceStore,
    reviewCommunityMarketplaceItem,
    sharePersonalMarketplaceItem,
    toggleCommunityMarketplaceLike,
    type CommunityItemStatus,
    type CommunityReviewAction,
    type MarketplaceItemView,
} from '@/sync/apiMarketplace';
import {
    applyCommunityLike,
    canLikeCommunityItem,
    canPromoteCommunityToTeam,
    COMMUNITY_SORTS,
    communityStatusLabel,
    communityStatusTone,
    formatCommunityCount,
    reviewActionsFor,
    type CommunitySort,
} from '@/sync/marketplaceCommunity';
import { lmcColors } from '../lmcColors';
import { DialogButton } from './MarketplaceEditOverlay';
import { MarketplacePromoteModal } from './MarketplacePromoteModal';

/** Team-shared (community) pieces of the capability marketplace: card meta, likes, sharing and review. */

function useTone(tone: ReturnType<typeof communityStatusTone>) {
    const { theme } = useUnistyles();
    const tones = uiTones(theme);
    if (tone === 'success') return tones.success;
    if (tone === 'warning') return tones.warning;
    if (tone === 'danger') return { fg: theme.colors.textDestructive, bg: theme.dark ? 'rgba(248,113,113,0.14)' : 'rgba(220,38,38,0.08)' };
    return { fg: theme.colors.textSecondary, bg: lmcColors(theme).subtle };
}

export function CommunityStatusBadge({ status, zh, testID }: { status: CommunityItemStatus; zh: boolean; testID?: string }) {
    const tone = useTone(communityStatusTone(status));
    return (
        <View testID={testID} style={{ paddingHorizontal: 5.5, paddingVertical: 1, borderRadius: 5, flexShrink: 0, backgroundColor: (tone as { bg?: string }).bg }}>
            <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: tone.fg, ...Typography.default('semiBold') }}>
                {communityStatusLabel(status, zh)}
            </Text>
        </View>
    );
}

/** Small tag after a card title: shared-by-team marker, or the author's own share state. */
export function CommunityTitleBadge({ item, zh }: { item: MarketplaceItemView; zh: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    if (item.scope === 'community' && item.community) {
        if (item.community.status !== 'published') {
            return <CommunityStatusBadge status={item.community.status} zh={zh} testID={`marketplace-community-status-${item.id}`} />;
        }
        return (
            <View testID={`marketplace-community-badge-${item.id}`} style={{ paddingHorizontal: 5.5, paddingVertical: 1, borderRadius: 5, flexShrink: 0, backgroundColor: colors.brandSoft }}>
                <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: colors.brandInk, ...Typography.default('semiBold') }}>
                    {item.community.promoted ? (zh ? '团队推荐' : 'Recommended') : (zh ? '共创' : 'Community')}
                </Text>
            </View>
        );
    }
    const share = item.scope === 'personal' ? item.personal?.communityShare : null;
    return share ? <CommunityStatusBadge status={share.status} zh={zh} testID={`marketplace-share-status-${item.id}`} /> : null;
}

export function CommunityStat({ icon, value, label }: { icon: React.ComponentProps<typeof Ionicons>['name']; value: number; label: string }) {
    const { theme } = useUnistyles();
    return (
        <View accessible accessibilityLabel={`${label} ${value}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
            <Ionicons name={icon} size={12} color={theme.colors.textSecondary} />
            <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, fontVariant: ['tabular-nums'], ...Typography.default() }}>
                {formatCommunityCount(value)}
            </Text>
        </View>
    );
}

/** Like button with an optimistic count; the server's answer replaces it, a failure puts the old state back. */
export function CommunityLikeButton({ item, zh, prominent = false }: { item: MarketplaceItemView; zh: boolean; prominent?: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const pendingRef = React.useRef(false);
    const meta = item.community;
    if (!meta) return null;
    const enabled = canLikeCommunityItem(item);
    const liked = meta.likedByMe;
    const onPress = async (event?: { stopPropagation?: () => void }) => {
        event?.stopPropagation?.();
        if (!enabled || pendingRef.current) return;
        pendingRef.current = true;
        const next = !liked;
        patchMarketplaceStoreItem(item.id, (current) => applyCommunityLike(current, next));
        try {
            const res = await toggleCommunityMarketplaceLike(meta.sharedItemId, next);
            patchMarketplaceStoreItem(item.id, (current) => applyCommunityLike(current, res.liked, res.likeCount));
        } catch {
            patchMarketplaceStoreItem(item.id, (current) => applyCommunityLike(current, liked, meta.likeCount));
        } finally {
            pendingRef.current = false;
        }
    };
    return (
        <Pressable
            testID={`marketplace-${prominent ? 'detail-like' : 'like'}-${item.id}`}
            interaction="none"
            accessibilityRole="button"
            accessibilityState={{ selected: liked, disabled: !enabled }}
            accessibilityLabel={meta.isAuthor ? (zh ? '不能给自己的能力点赞' : 'You cannot like your own item') : liked ? (zh ? '取消点赞' : 'Remove like') : (zh ? '点赞' : 'Like')}
            disabled={!enabled}
            hitSlop={8}
            onPress={(event: any) => { void onPress(event); }}
            style={({ pressed }) => ({
                flexDirection: 'row', alignItems: 'center', gap: 3, minHeight: 24, paddingHorizontal: 7, borderRadius: 12,
                backgroundColor: liked ? colors.brandSoft : 'transparent', opacity: !enabled ? 0.5 : pressed ? 0.65 : 1,
                ...(prominent ? { height: 40, gap: 6, paddingHorizontal: 14, borderWidth: 1, borderColor: liked ? colors.brandBorder : theme.colors.divider } : null),
            })}
        >
            <Ionicons name={liked ? 'heart' : 'heart-outline'} size={prominent ? 16 : 13} color={liked ? colors.brandInk : theme.colors.textSecondary} />
            <StableTabLabel
                label={prominent ? `${zh ? '点赞' : 'Like'} ${formatCommunityCount(meta.likeCount)}` : formatCommunityCount(meta.likeCount)}
                active={liked}
                color={liked ? colors.brandInk : theme.colors.textSecondary}
                style={{ fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'] }}
            />
        </Pressable>
    );
}

/** Second line of a card: who shared it and how much it is used, or the author's share stats. */
export function CommunityCardMeta({ item, zh, indent = 56 }: { item: MarketplaceItemView; zh: boolean; indent?: number }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const share = item.scope === 'personal' ? item.personal?.communityShare : null;
    const meta = item.scope === 'community' ? item.community : null;
    if (!meta && !share) return null;
    const stats = meta ?? share!;
    return (
        <View
            testID={`marketplace-community-meta-${item.id}`}
            style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 10, rowGap: 4, paddingLeft: indent, paddingRight: 8, paddingBottom: 8 }}
        >
            {meta ? (
                <MemberIdentityChip
                    testID={`marketplace-author-${item.id}`}
                    accountId={meta.authorAccountId}
                    name={meta.authorName || (zh ? '团队成员' : 'Teammate')}
                    department={meta.authorDepartment}
                />
            ) : null}
            <CommunityStat icon="people-outline" value={stats.subscriberCount} label={zh ? '订阅人数' : 'Subscribers'} />
            <CommunityStat icon="flash-outline" value={stats.invocationCount} label={zh ? '调用次数' : 'Uses'} />
            {meta ? <CommunityLikeButton item={item} zh={zh} /> : <CommunityStat icon="heart-outline" value={stats.likeCount} label={zh ? '获赞' : 'Likes'} />}
        </View>
    );
}

export function communitySortLabel(sort: CommunitySort, zh: boolean): string {
    if (sort === 'used') return zh ? '最多使用' : 'Most used';
    if (sort === 'liked') return zh ? '最多点赞' : 'Most liked';
    if (sort === 'discussed') return zh ? '最多讨论' : 'Most discussed';
    return zh ? '最新发布' : 'Newest';
}

export function CommunitySortRow({ value, onChange, zh, commentsEnabled = true }: { value: CommunitySort; onChange: (next: CommunitySort) => void; zh: boolean; commentsEnabled?: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <View testID="marketplace-community-sort" accessibilityRole="radiogroup" style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap', flexShrink: 1, maxWidth: '100%' }}>
            {COMMUNITY_SORTS.filter((sort) => commentsEnabled || sort !== 'discussed').map((sort) => {
                const active = sort === value;
                return (
                    <Pressable
                        key={sort}
                        testID={`marketplace-community-sort-${sort}`}
                        interaction="none"
                        accessibilityRole="radio"
                        accessibilityState={{ checked: active }}
                        onPress={() => onChange(sort)}
                        style={{ minHeight: 28, paddingHorizontal: 10, borderRadius: 14, justifyContent: 'center', backgroundColor: active ? colors.brandSoft : colors.subtle }}
                    >
                        <StableTabLabel
                            label={communitySortLabel(sort, zh)}
                            active={active}
                            color={active ? colors.brandInk : theme.colors.textSecondary}
                            style={{ fontSize: 12, lineHeight: 16 }}
                        />
                    </Pressable>
                );
            })}
        </View>
    );
}

function reviewActionLabel(action: CommunityReviewAction, zh: boolean, status?: CommunityItemStatus): string {
    if (action === 'approve') return status === 'taken_down' ? (zh ? '恢复公开' : 'Restore') : (zh ? '通过' : 'Approve');
    if (action === 'reject') return zh ? '驳回' : 'Reject';
    if (action === 'takedown') return zh ? '下架' : 'Take down';
    return zh ? '设为推荐' : 'Recommend';
}

/** Runs one review action; reject and takedown ask for an optional reason first. Returns false when cancelled or failed. */
export async function runCommunityReview(item: MarketplaceItemView, action: CommunityReviewAction, zh: boolean): Promise<boolean> {
    const sharedItemId = item.community?.sharedItemId;
    if (!sharedItemId) return false;
    let reason: string | undefined;
    if (action === 'reject' || action === 'takedown') {
        const answer = await Modal.prompt(
            action === 'reject' ? (zh ? '驳回共享申请' : 'Reject this share') : (zh ? '下架共享能力' : 'Take down this item'),
            zh ? '可填写原因（选填，作者可见，最多 240 字）' : 'Optional reason, shown to the author (up to 240 characters)',
            { placeholder: zh ? '原因' : 'Reason', confirmText: reviewActionLabel(action, zh), cancelText: zh ? '取消' : 'Cancel' },
        );
        if (answer === null) return false;
        reason = answer.trim().slice(0, 240) || undefined;
    }
    try {
        await reviewCommunityMarketplaceItem(sharedItemId, { action, ...(reason ? { reason } : {}) });
        await refreshMarketplaceStore(true);
        return true;
    } catch (err) {
        Modal.alert(zh ? '审核操作失败' : 'Review failed', err instanceof Error ? err.message : String(err));
        return false;
    }
}

export function CommunityReviewActions({ item, zh }: { item: MarketplaceItemView; zh: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [busy, setBusy] = React.useState<CommunityReviewAction | null>(null);
    const meta = item.community;
    if (!meta) return null;
    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {reviewActionsFor(meta.status, meta.promoted).map((action) => {
                const destructive = action === 'reject' || action === 'takedown';
                const primary = action === 'approve';
                return (
                    <Pressable
                        key={action}
                        testID={`marketplace-review-${action}-${item.id}`}
                        interaction="none"
                        accessibilityRole="button"
                        accessibilityLabel={reviewActionLabel(action, zh, meta.status)}
                        disabled={busy !== null}
                        onPress={async () => {
                            setBusy(action);
                            try {
                                await runCommunityReview(item, action, zh);
                            } finally {
                                setBusy(null);
                            }
                        }}
                        style={{
                            minHeight: 30, paddingHorizontal: 11, borderRadius: 9, alignItems: 'center', justifyContent: 'center',
                            borderWidth: primary ? 0 : 1, borderColor: theme.colors.divider,
                            backgroundColor: primary ? colors.brand : 'transparent', opacity: busy !== null && busy !== action ? 0.5 : 1,
                        }}
                    >
                        <BusySlot busy={busy === action} color={primary ? colors.onBrand : theme.colors.textSecondary}><Text style={{ fontSize: 12, lineHeight: 16, color: primary ? colors.onBrand : destructive ? theme.colors.textDestructive : theme.colors.text, ...Typography.default('semiBold') }}>
                                {reviewActionLabel(action, zh, meta.status)}
                            </Text></BusySlot>
                    </Pressable>
                );
            })}
        </View>
    );
}

/** The full administrator's one-click way from a shared item to a team capability. */
export function CommunityPromoteButton({ item, zh, onPromoted }: { item: MarketplaceItemView; zh: boolean; onPromoted?: () => void }) {
    const [open, setOpen] = React.useState(false);
    if (!canPromoteCommunityToTeam(item)) return null;
    return (
        <>
            <DialogButton testID={`marketplace-promote-${item.id}`} label={zh ? '转为团队能力' : 'Promote to Team'} icon="arrow-up-circle-outline" onPress={() => setOpen(true)} />
            {open ? <MarketplacePromoteModal item={item} zh={zh} onClose={() => setOpen(false)} onPromoted={onPromoted} /> : null}
        </>
    );
}

/** Compact queue of shared MCPs waiting for a manager's review. */
export function CommunityReviewQueue({ items, zh, onOpen }: { items: MarketplaceItemView[]; zh: boolean; onOpen?: (item: MarketplaceItemView) => void }) {
    const { theme } = useUnistyles();
    const tones = uiTones(theme);
    if (items.length === 0) return null;
    return (
        <View testID="marketplace-community-review-queue" style={{ borderWidth: 1, borderColor: theme.colors.divider, borderRadius: 12, padding: 12, gap: 10 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Ionicons name="shield-checkmark-outline" size={14} color={tones.warning.fg} />
                <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                    {zh ? `待审核的共享 MCP · ${items.length}` : `Shared MCPs awaiting review · ${items.length}`}
                </Text>
            </View>
            {items.map((item) => (
                <View key={item.id} testID={`marketplace-review-row-${item.id}`} style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <Pressable
                        interaction="none"
                        accessibilityRole="button"
                        accessibilityLabel={zh ? item.name : item.nameEn}
                        onPress={() => onOpen?.(item)}
                        style={{ flex: 1, minWidth: 140, gap: 1 }}
                    >
                        <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                            {zh ? item.name : item.nameEn}
                        </Text>
                        <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>
                            {[item.community?.authorName, item.community?.authorDepartment, item.mcp?.transport].filter(Boolean).join(' · ')}
                        </Text>
                    </Pressable>
                    <CommunityReviewActions item={item} zh={zh} />
                    <CommunityPromoteButton item={item} zh={zh} />
                </View>
            ))}
        </View>
    );
}

export interface CommunityShareController {
    busy: boolean;
    share: NonNullable<MarketplaceItemView['personal']>['communityShare'];
    shared: boolean;
    lockedByAdmin: boolean;
    toggle: () => Promise<void>;
}

/** Sharing a personal item with the team; an MCP is confirmed first, as it goes to review. */
export function useCommunityShare(item: MarketplaceItemView, zh: boolean): CommunityShareController {
    const [busy, setBusy] = React.useState(false);
    const share = item.scope === 'personal' ? item.personal?.communityShare ?? null : null;
    const lockedByAdmin = share?.status === 'taken_down';
    const shared = Boolean(share) && !lockedByAdmin;
    const toggle = async () => {
        if (lockedByAdmin || busy || item.scope !== 'personal') return;
        const next = !share;
        if (next && item.kind === 'mcp') {
            const ok = await Modal.confirm(
                zh ? '共享给团队' : 'Share with team',
                zh
                    ? '共享的是不含密钥的副本，订阅成员需自行填写凭据；MCP 需管理员审核通过后才会公开。'
                    : 'A copy without secrets is shared and each subscriber supplies their own credentials. A manager reviews an MCP before it is published.',
                { confirmText: zh ? '共享' : 'Share', cancelText: zh ? '取消' : 'Cancel' },
            );
            if (!ok) return;
        }
        setBusy(true);
        try {
            await sharePersonalMarketplaceItem(item.id, next);
            await refreshMarketplaceStore(true);
        } catch (err) {
            Modal.alert(zh ? '共享设置失败' : 'Sharing failed', err instanceof Error ? err.message : String(err));
        } finally {
            setBusy(false);
        }
    };
    return { busy, share, shared, lockedByAdmin, toggle };
}

/** Detail-overlay section: the author's share switch and state, or a shared item's meta and review actions. */
export function CommunityDetailSection({ item, zh, canReview, onPromoted }: { item: MarketplaceItemView; zh: boolean; canReview: boolean; onPromoted?: () => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    if (item.scope === 'community' && item.community) {
        const meta = item.community;
        return (
            <View testID={`marketplace-community-detail-${item.id}`} style={{ gap: 8 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <CommunityStatusBadge status={meta.status} zh={zh} />
                    {meta.promoted ? (
                        <Text style={{ fontSize: 12, lineHeight: 16, color: colors.brandInk, ...Typography.default('semiBold') }}>{zh ? '团队推荐' : 'Recommended'}</Text>
                    ) : null}
                </View>
                <CommunityCardMeta item={item} zh={zh} indent={0} />
                {meta.rejectReason ? (
                    <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>
                        {(zh ? '原因：' : 'Reason: ') + meta.rejectReason}
                    </Text>
                ) : null}
                {canReview ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                        <CommunityReviewActions item={item} zh={zh} />
                        <CommunityPromoteButton item={item} zh={zh} onPromoted={onPromoted} />
                    </View>
                ) : null}
            </View>
        );
    }
    if (item.scope !== 'personal' || !item.personal) return null;
    return <CommunityShareSection item={item} zh={zh} />;
}

/** The author's switch for sharing a personal item, and where that share stands. */
export function CommunityShareSection({ item, zh, controller }: { item: MarketplaceItemView; zh: boolean; controller?: CommunityShareController }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const own = useCommunityShare(item, zh);
    const { busy, share, shared, lockedByAdmin, toggle } = controller ?? own;
    if (item.scope !== 'personal' || !item.personal) return null;
    return (
        <View testID={`marketplace-share-section-${item.id}`} style={{ borderWidth: 1, borderColor: theme.colors.divider, borderRadius: 12, padding: 12, gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                            {zh ? '开放共享给团队' : 'Share with team'}
                        </Text>
                        {share ? <CommunityStatusBadge status={share.status} zh={zh} testID={`marketplace-share-badge-${item.id}`} /> : null}
                    </View>
                    <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>
                        {lockedByAdmin
                            ? (zh ? '该共享能力已被管理员下架锁定，如需恢复请联系管理员。' : 'Taken down and locked by an administrator. Contact an admin to restore.')
                            : (zh ? '团队成员可一键订阅；密钥不会随共享外传。' : 'Teammates can subscribe in one click. Secrets are never shared.')}
                    </Text>
                </View>
                <Pressable
                    testID={`marketplace-share-toggle-${item.id}`}
                    interaction="none"
                    accessibilityRole="switch"
                    accessibilityState={{ checked: shared, disabled: busy || lockedByAdmin }}
                    accessibilityLabel={zh ? '开放共享给团队' : 'Share with team'}
                    disabled={busy || lockedByAdmin}
                    onPress={() => { void toggle(); }}
                    style={{
                        minHeight: 32, minWidth: 76, paddingHorizontal: 12, borderRadius: 10, alignItems: 'center', justifyContent: 'center',
                        borderWidth: share ? 1 : 0, borderColor: theme.colors.divider, backgroundColor: share ? 'transparent' : colors.brand,
                        opacity: lockedByAdmin ? 0.5 : 1,
                    }}
                >
                    <BusySlot busy={busy} color={share ? theme.colors.textSecondary : colors.onBrand}><Text style={{ fontSize: 13, lineHeight: 18, color: share ? theme.colors.text : colors.onBrand, ...Typography.default('semiBold') }}>
                            {lockedByAdmin
                                ? (zh ? '已下架锁定' : 'Locked')
                                : share
                                    ? (zh ? '取消共享' : 'Stop sharing')
                                    : (zh ? '共享' : 'Share')}
                        </Text></BusySlot>
                </Pressable>
            </View>
            {share?.rejectReason ? (
                <Text testID={`marketplace-share-reason-${item.id}`} style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>
                    {(zh ? '原因：' : 'Reason: ') + share.rejectReason}
                </Text>
            ) : null}
            {share && shared ? <CommunityCardMeta item={item} zh={zh} indent={0} /> : null}
        </View>
    );
}
