import type { CommunityItemStatus, CommunityReviewAction, MarketplaceItemView } from './apiMarketplace';

/** Pure helpers behind the team-shared (community) part of the capability marketplace. */

export const COMMUNITY_SORTS = ['used', 'liked', 'discussed', 'newest'] as const;
export type CommunitySort = (typeof COMMUNITY_SORTS)[number];

export function isCommunityItem(item: MarketplaceItemView): boolean {
    return item.scope === 'community' && Boolean(item.community);
}

/** Canonical item id used for discussion comments, or null when comments do not apply. */
export function canonicalCommentItemId(item: MarketplaceItemView, commentsEnabled = true): string | null {
    if (!commentsEnabled) return null;
    if (item.scope === 'local') return null;
    if (item.scope === 'personal') {
        const share = item.personal?.communityShare;
        return share ? share.sharedItemId : null;
    }
    if (item.commentable === false) return null;
    return item.id;
}

export function commentCountForItem(item: MarketplaceItemView): number {
    if (item.scope === 'personal') {
        return Math.max(0, item.personal?.communityShare?.commentCount ?? 0);
    }
    return Math.max(0, item.commentCount ?? 0);
}

export function latestCommentAtForItem(item: MarketplaceItemView): number {
    if (item.scope === 'personal') {
        return item.personal?.communityShare?.latestCommentAt ?? 0;
    }
    return item.latestCommentAt ?? 0;
}

/** Team recommendations first, then by the chosen order; ties fall back to the other signals. */
export function sortCommunityItems<T extends MarketplaceItemView>(items: readonly T[], sort: CommunitySort): T[] {
    const used = (item: T) => item.community?.invocationCount ?? 0;
    const liked = (item: T) => item.community?.likeCount ?? 0;
    const discussed = (item: T) => commentCountForItem(item);
    const published = (item: T) => item.community?.publishedAt ?? item.updatedAt ?? 0;
    const primary = sort === 'used' ? used : sort === 'liked' ? liked : sort === 'discussed' ? discussed : published;
    return [...items].sort((a, b) =>
        Number(Boolean(b.community?.promoted)) - Number(Boolean(a.community?.promoted))
        || primary(b) - primary(a)
        || liked(b) - liked(a)
        || discussed(b) - discussed(a)
        || used(b) - used(a)
        || published(b) - published(a)
        || a.id.localeCompare(b.id));
}

export interface MarketplacePlazaSections<T extends MarketplaceItemView = MarketplaceItemView> {
    /** Recommended community items + featured official team items (up to 4 for Bento showcase). */
    featured: T[];
    /** Published team-shared community capabilities sorted by chosen order. */
    community: T[];
    /** Team-visible capabilities with active discussions ordered by recent/total comments. */
    discussed: T[];
    /** Official team-curated capabilities (`scope === 'team'`). */
    teamOfficial: T[];
    /** Summary counters for the Discover header strip. */
    stats: {
        publishedCommunity: number;
        teamOfficial: number;
        totalDiscussions: number;
        contributors: number;
    };
}

/** Curates the cross-kind Marketplace Discover plaza from visible items. */
export function curateMarketplacePlaza<T extends MarketplaceItemView>(
    items: readonly T[],
    sort: CommunitySort = 'used',
    commentsEnabled = true,
): MarketplacePlazaSections<T> {
    const visible = items.filter((item) => item.policy !== 'disabled' && item.audienceMatched !== false);
    const publishedCommunity = visible.filter((item) => item.scope === 'community' && item.community?.status === 'published');
    const teamOfficial = visible.filter((item) => item.scope === 'team');
    const sortedCommunity = sortCommunityItems(publishedCommunity, sort);

    const promotedCommunity = sortedCommunity.filter((item) => item.community?.promoted);
    const featuredSeen = new Set<string>();
    const featured: T[] = [];
    for (const candidate of [...promotedCommunity, ...teamOfficial, ...sortedCommunity]) {
        if (featuredSeen.has(candidate.id)) continue;
        featuredSeen.add(candidate.id);
        featured.push(candidate);
        if (featured.length >= 4) break;
    }

    const discussed = commentsEnabled
        ? visible
            .filter((item) => item.scope !== 'personal' && item.scope !== 'local' && commentCountForItem(item) > 0)
            .sort((a, b) =>
                latestCommentAtForItem(b) - latestCommentAtForItem(a)
                || commentCountForItem(b) - commentCountForItem(a)
                || a.id.localeCompare(b.id))
            .slice(0, 6)
        : [];

    const totalDiscussions = commentsEnabled
        ? visible
            .filter((item) => item.scope !== 'personal' && item.scope !== 'local')
            .reduce((sum, item) => sum + commentCountForItem(item), 0)
        : 0;
    const contributors = new Set(publishedCommunity.map((item) => item.community?.authorAccountId).filter(Boolean)).size;

    return {
        featured,
        community: sortedCommunity,
        discussed,
        teamOfficial,
        stats: {
            publishedCommunity: publishedCommunity.length,
            teamOfficial: teamOfficial.length,
            totalDiscussions,
            contributors,
        },
    };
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
