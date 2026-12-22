import type { CommunityItemStatus, CommunityReviewAction, MarketplaceItemView } from './apiMarketplace';

/** Pure helpers behind the team-shared (community) part of the capability marketplace. */

export const COMMUNITY_SORTS = ['used', 'liked', 'newest'] as const;
export type CommunitySort = (typeof COMMUNITY_SORTS)[number];

export function isCommunityItem(item: MarketplaceItemView): boolean {
    return item.scope === 'community' && Boolean(item.community);
}

/** Team recommendations first, then by the chosen order; ties fall back to the other signals. */
export function sortCommunityItems<T extends MarketplaceItemView>(items: readonly T[], sort: CommunitySort): T[] {
    const used = (item: T) => item.community?.invocationCount ?? 0;
    const liked = (item: T) => item.community?.likeCount ?? 0;
    const published = (item: T) => item.community?.publishedAt ?? item.updatedAt ?? 0;
    const primary = sort === 'used' ? used : sort === 'liked' ? liked : published;
    return [...items].sort((a, b) =>
        Number(Boolean(b.community?.promoted)) - Number(Boolean(a.community?.promoted))
        || primary(b) - primary(a)
        || liked(b) - liked(a)
        || used(b) - used(a)
        || published(b) - published(a)
        || a.id.localeCompare(b.id));
}

/** The server decides who may: absent for co-admins, members and older servers. */
export function canPromoteCommunityToTeam(item: MarketplaceItemView): boolean {
    return isCommunityItem(item) && item.community?.canPromoteToTeam === true;
}

/** The author can never like their own item, and only published items take likes. */
export function canLikeCommunityItem(item: MarketplaceItemView): boolean {
    return Boolean(item.community && !item.community.isAuthor && item.community.status === 'published');
}

/** The item as it looks right after the viewer's like is set to `liked`. */
export function applyCommunityLike(item: MarketplaceItemView, liked: boolean, likeCount?: number): MarketplaceItemView {
    const meta = item.community;
    if (!meta) return item;
    const nextCount = likeCount ?? Math.max(0, meta.likeCount + (liked === meta.likedByMe ? 0 : liked ? 1 : -1));
    if (meta.likedByMe === liked && meta.likeCount === nextCount) return item;
    return { ...item, community: { ...meta, likedByMe: liked, likeCount: nextCount } };
}

/** A pending or rejected item cannot be switched on by anyone but is still listed for its author and managers. */
export function canSubscribeCommunityItem(item: MarketplaceItemView): boolean {
    return Boolean(item.community && item.community.status === 'published' && !item.community.isAuthor);
}

export function pendingCommunityItems<T extends MarketplaceItemView>(items: readonly T[]): T[] {
    return items.filter((item) => item.scope === 'community' && item.community?.status === 'pending_review');
}

/** Review actions the server accepts for an item in `status`. */
export function reviewActionsFor(status: CommunityItemStatus, promoted: boolean): CommunityReviewAction[] {
    if (status === 'pending_review') return ['approve', 'reject', 'promote'];
    if (status === 'published') return promoted ? ['takedown'] : ['promote', 'takedown'];
    return ['approve'];
}

export function communityStatusLabel(status: CommunityItemStatus, zh: boolean): string {
    if (status === 'published') return zh ? '已公开共享' : 'Shared with team';
    if (status === 'pending_review') return zh ? 'MCP待审核' : 'MCP in review';
    if (status === 'rejected') return zh ? '已驳回' : 'Rejected';
    return zh ? '已下架' : 'Taken down';
}

export type CommunityStatusTone = 'success' | 'warning' | 'danger' | 'neutral';

export function communityStatusTone(status: CommunityItemStatus): CommunityStatusTone {
    if (status === 'published') return 'success';
    if (status === 'pending_review') return 'warning';
    if (status === 'rejected') return 'danger';
    return 'neutral';
}

export function formatCommunityCount(value: number): string {
    if (!Number.isFinite(value) || value <= 0) return '0';
    if (value >= 10_000) return `${(value / 1_000).toFixed(0)}K`;
    if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
    return String(Math.floor(value));
}
