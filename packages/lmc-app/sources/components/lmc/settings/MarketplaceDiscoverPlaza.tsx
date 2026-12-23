import * as React from 'react';
import { Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { uiSettingsCardRadius, uiSpace } from '@/components/ui/tokens';
import type { MarketplaceItemView } from '@/sync/apiMarketplace';
import { commentCountForItem, curateMarketplacePlaza, formatCommunityCount, latestCommentAtForItem, type CommunitySort } from '@/sync/marketplaceCommunity';
import { formatRelativeShort } from '@/utils/lmc/sessionStatusLine';
import { lmcColors } from '../lmcColors';
import { MarketplaceCapabilityCard, marketplaceKindLabel, MarketplaceSectionHead, StoreCardSurface, StoreGrid, type MarketplaceActionHandlers } from './MarketplaceCapabilityCard';
import { CommunityReviewQueue, CommunitySortRow } from './MarketplaceCommunity';
import { MarketplaceSquircleIcon } from './MarketplaceSquircleIcon';

/** How lively the store is, for the bar under the tabs. */
export function MarketplaceVitality({ items, zh, compact, commentsEnabled }: { items: MarketplaceItemView[]; zh: boolean; compact: boolean; commentsEnabled: boolean }) {
    const { theme } = useUnistyles();
    const { stats: totals } = React.useMemo(() => curateMarketplacePlaza(items, 'used', commentsEnabled), [items, commentsEnabled]);
    const stats = [
        { key: 'community', icon: 'sparkles-outline' as const, value: totals.publishedCommunity, label: zh ? '共创能力' : 'shared' },
        { key: 'official', icon: 'shield-checkmark-outline' as const, value: totals.teamOfficial, label: zh ? '团队官方' : 'official' },
        { key: 'contributors', icon: 'people-outline' as const, value: totals.contributors, label: zh ? '贡献者' : 'makers' },
        ...(commentsEnabled ? [{ key: 'discussions', icon: 'chatbubbles-outline' as const, value: totals.totalDiscussions, label: zh ? '讨论' : 'comments' }] : []),
    ];
    return (
        <View testID="marketplace-vitality" style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', justifyContent: compact ? 'space-between' : 'flex-start', gap: compact ? 6 : 20 }}>
            {stats.map((stat) => (
                <View key={stat.key} testID={`marketplace-vitality-${stat.key}`} accessible accessibilityLabel={`${stat.label} ${stat.value}`} style={{ flexDirection: 'row', alignItems: 'center', gap: compact ? 3 : 6 }}>
                    {compact ? null : <Ionicons name={stat.icon} size={14} color={theme.colors.textSecondary} />}
                    <Text style={{ fontSize: 13, lineHeight: 18, fontVariant: ['tabular-nums'], color: theme.colors.text, ...Typography.default('semiBold') }}>{formatCommunityCount(stat.value)}</Text>
                    <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>{stat.label}</Text>
                </View>
            ))}
        </View>
    );
}

/** The store's front page: what the team recommends, what it is talking about, and everything it has shared. */
export function MarketplaceDiscoverPlaza({ items, pendingReview, zh, compact, commentsEnabled, sort, onSort, busyItemId, onOpenComments, renderCard, ...actions }: MarketplaceActionHandlers & {
    items: MarketplaceItemView[];
    pendingReview: MarketplaceItemView[];
    zh: boolean;
    compact: boolean;
    commentsEnabled: boolean;
    sort: CommunitySort;
    onSort: (next: CommunitySort) => void;
    busyItemId: string | null;
    onOpenComments: (item: MarketplaceItemView) => void;
    renderCard: (item: MarketplaceItemView) => React.ReactNode;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const plaza = React.useMemo(() => curateMarketplacePlaza(items, sort, commentsEnabled), [items, sort, commentsEnabled]);
    // The showcase holds still while the feed below is being re-sorted.
    const featured = React.useMemo(() => curateMarketplacePlaza(items, 'used', commentsEnabled).featured, [items, commentsEnabled]);

    return (
        <View testID="marketplace-discover" style={{ gap: uiSpace.xl }}>
            <CommunityReviewQueue items={pendingReview} zh={zh} onOpen={actions.onOpen} />

            {featured.length > 0 ? (
                <View testID="marketplace-featured" style={{ gap: uiSpace.md }}>
                    <MarketplaceSectionHead title={zh ? '精选推荐' : 'Featured'} hint={zh ? '团队推荐与官方能力' : 'Recommended and official'} />
                    <StoreGrid>
                        {featured.map((item, index) => {
                            // With an odd number the first leads across the row, so the showcase never ends on a hole.
                            const wide = featured.length % 2 === 1 && index === 0;
                            return (
                                <MarketplaceCapabilityCard
                                    key={item.id}
                                    featured
                                    showKind
                                    item={item}
                                    zh={zh}
                                    busy={busyItemId === item.id}
                                    commentsEnabled={commentsEnabled}
                                    onOpenComments={onOpenComments}
                                    style={wide && Platform.OS === 'web' ? { gridColumn: '1 / -1' } : undefined}
                                    {...actions}
                                />
                            );
                        })}
                    </StoreGrid>
                </View>
            ) : null}

            {commentsEnabled && plaza.discussed.length > 0 ? (
                <View testID="marketplace-discussed" style={{ gap: uiSpace.md }}>
                    <MarketplaceSectionHead title={zh ? '近期热议' : 'Recent discussions'} hint={zh ? '点开直接看讨论' : 'Opens the discussion'} />
                    <StoreGrid>
                        {plaza.discussed.map((item) => {
                            const title = zh ? item.name : item.nameEn;
                            const latest = latestCommentAtForItem(item);
                            const count = commentCountForItem(item);
                            return (
                                <StoreCardSurface key={item.id} cardID={`marketplace-discussed-${item.id}`} label={zh ? `${title}，${count} 条讨论` : `${title}, ${count} comments`} onPress={() => onOpenComments(item)}>
                                    <View pointerEvents="none" style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                                        <MarketplaceSquircleIcon item={item} size={36} />
                                        <View style={{ flex: 1, minWidth: 0 }}>
                                            <Text numberOfLines={1} style={{ fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold') }}>{title}</Text>
                                            <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>
                                                {[marketplaceKindLabel(item.kind, zh), latest > 0 ? `${zh ? '最新评论 ' : 'Last comment '}${formatRelativeShort(latest, Date.now())}` : null].filter(Boolean).join(' · ')}
                                            </Text>
                                        </View>
                                        <View style={{ flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 4, height: 26, paddingHorizontal: 9, borderRadius: 13, backgroundColor: colors.brandSoft }}>
                                            <Ionicons name="chatbubble-outline" size={12} color={colors.brandInk} />
                                            <Text style={{ fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'], color: colors.brandInk, ...Typography.default('semiBold') }}>{formatCommunityCount(count)}</Text>
                                        </View>
                                    </View>
                                </StoreCardSurface>
                            );
                        })}
                    </StoreGrid>
                </View>
            ) : null}

            <View testID="marketplace-community-feed" style={{ gap: uiSpace.md }}>
                <MarketplaceSectionHead
                    title={zh ? '团队共创' : 'Made by the team'}
                    hint={plaza.community.length > 0 ? String(plaza.community.length) : undefined}
                    trailing={plaza.community.length > 1 ? <CommunitySortRow value={sort} onChange={onSort} zh={zh} commentsEnabled={commentsEnabled} /> : null}
                />
                {plaza.community.length > 0 ? <StoreGrid>{plaza.community.map(renderCard)}</StoreGrid> : (
                    <View testID="marketplace-community-empty" style={{ alignItems: 'center', gap: 4, paddingVertical: 28, paddingHorizontal: 16, borderRadius: uiSettingsCardRadius, backgroundColor: colors.subtle }}>
                        <Text style={{ fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold') }}>{zh ? '还没有人共享能力' : 'Nothing shared yet'}</Text>
                        <Text style={{ fontSize: 13, lineHeight: 18, textAlign: 'center', color: theme.colors.textSecondary, ...Typography.default() }}>{zh ? '点「添加」创建一项，再在详情里共享给团队。' : 'Press Add to make one, then share it with the team from its details.'}</Text>
                    </View>
                )}
            </View>
        </View>
    );
}
