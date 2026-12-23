import { describe, expect, it } from 'vitest';
import type { CommunityItemMetaView, MarketplaceItemView } from './apiMarketplace';
import {
    applyCommunityLike,
    canLikeCommunityItem,
    canSubscribeCommunityItem,
    canonicalCommentItemId,
    commentCountForItem,
    communityStatusLabel,
    communityStatusTone,
    curateMarketplacePlaza,
    formatCommunityCount,
    pendingCommunityItems,
    reviewActionsFor,
    sortCommunityItems,
} from './marketplaceCommunity';

function shared(id: string, meta: Partial<CommunityItemMetaView> = {}): MarketplaceItemView {
    return {
        id,
        kind: 'skill',
        scope: 'community',
        name: id,
        nameEn: id,
        description: '',
        descriptionEn: '',
        category: 'custom' as MarketplaceItemView['category'],
        icon: '',
        policy: 'optional',
        coreLocked: false,
        enabled: false,
        locked: false,
        lockReason: null,
        managedByAdmin: false,
        configured: true,
        missingRequiredFields: [],
        fields: [],
        updatedAt: null,
        community: {
            sharedItemId: id,
            authorAccountId: 'author',
            authorName: 'Author',
            status: 'published',
            promoted: false,
            likeCount: 0,
            likedByMe: false,
            subscriberCount: 0,
            invocationCount: 0,
            isAuthor: false,
            publishedAt: 1,
            ...meta,
        },
    };
}

describe('community marketplace helpers', () => {
    it('sorts by use, likes or recency with recommendations first', () => {
        const items = [
            shared('a', { invocationCount: 5, likeCount: 1, publishedAt: 30 }),
            shared('b', { invocationCount: 9, likeCount: 0, publishedAt: 10 }),
            shared('c', { invocationCount: 1, likeCount: 7, publishedAt: 20 }),
            shared('p', { invocationCount: 0, likeCount: 0, publishedAt: 5, promoted: true }),
        ];
        expect(sortCommunityItems(items, 'used').map((i) => i.id)).toEqual(['p', 'b', 'a', 'c']);
        expect(sortCommunityItems(items, 'liked').map((i) => i.id)).toEqual(['p', 'c', 'a', 'b']);
        expect(sortCommunityItems(items, 'newest').map((i) => i.id)).toEqual(['p', 'a', 'c', 'b']);
        expect(items.map((i) => i.id)).toEqual(['a', 'b', 'c', 'p']);
    });

    it('never lets the author like or subscribe to their own item', () => {
        expect(canLikeCommunityItem(shared('a'))).toBe(true);
        expect(canLikeCommunityItem(shared('a', { isAuthor: true }))).toBe(false);
        expect(canLikeCommunityItem(shared('a', { status: 'pending_review' }))).toBe(false);
        expect(canSubscribeCommunityItem(shared('a'))).toBe(true);
        expect(canSubscribeCommunityItem(shared('a', { isAuthor: true }))).toBe(false);
        expect(canSubscribeCommunityItem(shared('a', { status: 'rejected' }))).toBe(false);
    });

    it('applies an optimistic like and then the server count', () => {
        const item = shared('a', { likeCount: 3 });
        const liked = applyCommunityLike(item, true);
        expect(liked.community).toMatchObject({ likedByMe: true, likeCount: 4 });
        expect(applyCommunityLike(liked, true)).toBe(liked);
        expect(applyCommunityLike(liked, false).community).toMatchObject({ likedByMe: false, likeCount: 3 });
        expect(applyCommunityLike(liked, true, 9).community).toMatchObject({ likedByMe: true, likeCount: 9 });
        expect(applyCommunityLike(shared('z', { likeCount: 0, likedByMe: true }), false).community?.likeCount).toBe(0);
        expect(item.community).toMatchObject({ likedByMe: false, likeCount: 3 });
    });

    it('lists pending items and the review actions each state accepts', () => {
        const items = [shared('a'), shared('b', { status: 'pending_review' }), { ...shared('c'), scope: 'personal' as const }];
        expect(pendingCommunityItems(items).map((i) => i.id)).toEqual(['b']);
        expect(reviewActionsFor('pending_review', false)).toEqual(['approve', 'reject', 'promote']);
        expect(reviewActionsFor('published', false)).toEqual(['promote', 'takedown']);
        expect(reviewActionsFor('published', true)).toEqual(['takedown']);
        expect(reviewActionsFor('rejected', false)).toEqual(['approve']);
        expect(reviewActionsFor('taken_down', false)).toEqual(['approve']);
    });

    it('labels every share state in both languages', () => {
        expect(communityStatusLabel('published', true)).toBe('已公开共享');
        expect(communityStatusLabel('pending_review', true)).toBe('MCP待审核');
        expect(communityStatusLabel('rejected', true)).toBe('已驳回');
        expect(communityStatusLabel('taken_down', true)).toBe('已下架');
        for (const status of ['published', 'pending_review', 'rejected', 'taken_down'] as const) {
            expect(communityStatusLabel(status, false)).not.toMatch(/[\u4e00-\u9fff]/);
        }
        expect(communityStatusTone('pending_review')).toBe('warning');
        expect(communityStatusTone('rejected')).toBe('danger');
    });

    it('formats counts compactly', () => {
        expect(formatCommunityCount(0)).toBe('0');
        expect(formatCommunityCount(-3)).toBe('0');
        expect(formatCommunityCount(999)).toBe('999');
        expect(formatCommunityCount(1_250)).toBe('1.3K');
        expect(formatCommunityCount(25_000)).toBe('25K');
    });

    it('sorts by discussions, resolves canonical comment IDs, and curates Discover plaza sections', () => {
        const c1 = { ...shared('c1', { authorAccountId: 'u1', invocationCount: 2 }), commentable: true, commentCount: 2, latestCommentAt: 100 };
        const c2 = { ...shared('c2', { authorAccountId: 'u2', invocationCount: 1, promoted: true }), commentable: true, commentCount: 1, latestCommentAt: 500 };
        const c3 = { ...shared('c3', { authorAccountId: 'u1', invocationCount: 8 }), commentable: true, commentCount: 7, latestCommentAt: 300 };
        const teamItem: MarketplaceItemView = {
            ...shared('t1'),
            scope: 'team',
            community: undefined,
            commentable: true,
            commentCount: 4,
            latestCommentAt: 400,
        };
        const privateItem: MarketplaceItemView = {
            ...shared('p1'),
            scope: 'personal',
            community: undefined,
            personal: { communityShare: null },
        };
        const sharedPersonal: MarketplaceItemView = {
            ...shared('p2'),
            scope: 'personal',
            community: undefined,
            personal: {
                communityShare: {
                    sharedItemId: 'c1',
                    status: 'published',
                    promoted: false,
                    likeCount: 1,
                    subscriberCount: 2,
                    invocationCount: 3,
                    commentCount: 2,
                    latestCommentAt: 100,
                    publishedAt: 1,
                },
            },
        };
        const localItem: MarketplaceItemView = { ...shared('l1'), scope: 'local', community: undefined };

        expect(sortCommunityItems([c1, c2, c3], 'discussed').map((i) => i.id)).toEqual(['c2', 'c3', 'c1']);
        expect(canonicalCommentItemId(c1, true)).toBe('c1');
        expect(canonicalCommentItemId(c1, false)).toBeNull();
        expect(canonicalCommentItemId(teamItem, true)).toBe('t1');
        expect(canonicalCommentItemId(privateItem, true)).toBeNull();
        expect(canonicalCommentItemId(sharedPersonal, true)).toBe('c1');
        expect(canonicalCommentItemId(localItem, true)).toBeNull();
        expect(commentCountForItem(sharedPersonal)).toBe(2);

        const plaza = curateMarketplacePlaza([c1, c2, c3, teamItem, privateItem, sharedPersonal, localItem], 'discussed', true);
        expect(plaza.featured.map((i) => i.id)).toEqual(['c2', 't1', 'c3', 'c1']);
        expect(plaza.discussed.map((i) => i.id)).toEqual(['c2', 't1', 'c3', 'c1']);
        expect(plaza.stats).toEqual({
            publishedCommunity: 3,
            teamOfficial: 1,
            totalDiscussions: 14,
            contributors: 2,
        });

        const plazaNoComments = curateMarketplacePlaza([c1, c2, teamItem], 'used', false);
        expect(plazaNoComments.discussed).toEqual([]);
        expect(plazaNoComments.stats.totalDiscussions).toBe(0);
    });
});
