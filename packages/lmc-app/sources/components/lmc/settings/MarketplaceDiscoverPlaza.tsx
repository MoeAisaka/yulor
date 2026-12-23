import * as React from 'react';
import { Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { uiSettingsCardRadius, uiSpace } from '@/components/ui/tokens';
import type { MarketplaceItemView } from '@/sync/apiMarketplace';
import { commentCountForItem, curateMarketplacePlaza, formatCommunityCount, latestCommentAtForItem, type CommunitySort } from '@/sync/marketplaceCommunity';
import { formatRelativeShort } from '@/utils/lmc/sessionStatusLine';
import { lmcColors } from '../lmcColors';
import { YulorIcon } from '../YulorIcon';
import { CapabilityMetaRow, MarketplaceActionPill, marketplaceKindLabel, StoreCardSurface, StoreGrid, StoreTag, type MarketplaceActionHandlers } from './MarketplaceCapabilityCard';
import { CommunityReviewQueue, CommunitySortRow } from './MarketplaceCommunity';
import { MarketplaceSquircleIcon } from './MarketplaceSquircleIcon';

function SectionHead({ title, hint, trailing }: { title: string; hint?: string; trailing?: React.ReactNode }) {
    const { theme } = useUnistyles();
    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 12, rowGap: 8 }}>
            <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 0, flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
                <Text accessibilityRole="header" numberOfLines={1} style={{ flexShrink: 0, fontSize: 16, lineHeight: 24, color: theme.colors.text, ...Typography.default('semiBold') }}>{title}</Text>
                {hint ? <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>{hint}</Text> : null}
            </View>
            {trailing}
        </View>
    );
}

/** The store's front page: what the team recommends, what it is talking about, and everything it has shared. */
export function MarketplaceDiscoverPlaza({ items, pendingReview, zh, compact, commentsEnabled, sort, onSort, enabledCount, onOpenInstalled, busyItemId, onOpenComments, renderCard, ...actions }: MarketplaceActionHandlers & {
    items: MarketplaceItemView[];
    pendingReview: MarketplaceItemView[];
    zh: boolean;
    compact: boolean;
    commentsEnabled: boolean;
    sort: CommunitySort;
    onSort: (next: CommunitySort) => void;
    enabledCount: number;
    /** Left out where the page already links to what is enabled. */
    onOpenInstalled?: () => void;
    busyItemId: string | null;
    onOpenComments: (item: MarketplaceItemView) => void;
    renderCard: (item: MarketplaceItemView) => React.ReactNode;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const plaza = React.useMemo(() => curateMarketplacePlaza(items, sort, commentsEnabled), [items, sort, commentsEnabled]);
    // The showcase holds still while the feed below is being re-sorted.
    const featured = React.useMemo(() => curateMarketplacePlaza(items, 'used', commentsEnabled).featured, [items, commentsEnabled]);
    const stats = [
        { key: 'community', icon: 'sparkles-outline' as const, value: plaza.stats.publishedCommunity, label: zh ? '共创能力' : 'shared' },
        { key: 'official', icon: 'shield-checkmark-outline' as const, value: plaza.stats.teamOfficial, label: zh ? '团队官方' : 'official' },
        { key: 'contributors', icon: 'people-outline' as const, value: plaza.stats.contributors, label: zh ? '贡献者' : 'makers' },
        ...(commentsEnabled ? [{ key: 'discussions', icon: 'chatbubbles-outline' as const, value: plaza.stats.totalDiscussions, label: zh ? '讨论' : 'comments' }] : []),
    ];

    return (
        <View testID="marketplace-discover" style={{ gap: uiSpace.xl }}>
            <View style={{ gap: uiSpace.lg }}>
                <View testID="marketplace-vitality" style={{ flexDirection: 'row', alignItems: 'center', gap: compact ? 0 : 20, minHeight: 44, paddingHorizontal: compact ? 4 : 16, paddingVertical: compact ? 10 : 0, borderRadius: uiSettingsCardRadius, backgroundColor: colors.subtle }}>
                    {stats.map((stat) => (
                        <View
                            key={stat.key}
                            testID={`marketplace-vitality-${stat.key}`}
                            accessible
                            accessibilityLabel={`${stat.label} ${stat.value}`}
                            style={compact ? { flex: 1, minWidth: 0, alignItems: 'center' } : { flexDirection: 'row', alignItems: 'center', gap: 6 }}
                        >
                            {compact ? null : <Ionicons name={stat.icon} size={14} color={theme.colors.textSecondary} />}
                            <Text style={{ fontSize: compact ? 16 : 13, lineHeight: compact ? 24 : 18, fontVariant: ['tabular-nums'], color: theme.colors.text, ...Typography.default('semiBold') }}>{formatCommunityCount(stat.value)}</Text>
                            <Text numberOfLines={1} style={{ fontSize: compact ? 11 : 13, lineHeight: compact ? 16 : 18, color: theme.colors.textSecondary, ...Typography.default() }}>{stat.label}</Text>
                        </View>
                    ))}
                    {onOpenInstalled ? (
                        <>
                            <View style={{ flex: 1 }} />
                            <Pressable
                                testID="marketplace-installed-trigger"
                                accessibilityRole="button"
                                onPress={onOpenInstalled}
                                style={{ flexDirection: 'row', alignItems: 'center', gap: 3, height: 28, paddingLeft: 10, paddingRight: 6, marginRight: -8, borderRadius: 14 }}
                            >
                                <Text style={{ fontSize: 13, lineHeight: 18, fontVariant: ['tabular-nums'], color: theme.colors.text, ...Typography.default('semiBold') }}>{zh ? `我已启用 ${enabledCount}` : `${enabledCount} enabled`}</Text>
                                <YulorIcon name="chevron-right" size={14} color={theme.colors.textSecondary} />
                            </Pressable>
                        </>
                    ) : null}
                </View>
                <CommunityReviewQueue items={pendingReview} zh={zh} onOpen={actions.onOpen} />
            </View>

            {featured.length > 0 ? (
                <View testID="marketplace-featured" style={{ gap: uiSpace.md }}>
                    <SectionHead title={zh ? '精选推荐' : 'Featured'} hint={zh ? '团队推荐与官方能力' : 'Recommended and official'} />
                    <StoreGrid>
                        {featured.map((item, index) => {
                            // With an odd number the first leads across the row, so the showcase never ends on a hole.
                            const wide = featured.length % 2 === 1 && index === 0;
                            const title = zh ? item.name : item.nameEn;
                            return (
                                <StoreCardSurface
                                    key={item.id}
                                    cardID={`marketplace-featured-${item.id}`}
                                    label={title}
                                    padding={compact ? 14 : 18}
                                    gap={12}
                                    onPress={() => actions.onOpen(item)}
                                    style={wide && Platform.OS === 'web' ? { gridColumn: '1 / -1' } : undefined}
                                >
                                    <View pointerEvents="box-none" style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
                                        <View pointerEvents="none" style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
                                            <MarketplaceSquircleIcon item={item} size={52} />
                                            <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                                                <Text numberOfLines={1} style={{ fontSize: 16, lineHeight: 24, color: theme.colors.text, ...Typography.default('semiBold') }}>{title}</Text>
                                                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 5, rowGap: 3 }}>
                                                    <StoreTag label={marketplaceKindLabel(item.kind, zh)} />
                                                    {item.scope === 'team' ? <StoreTag tone="accent" label={zh ? '官方' : 'Official'} />
                                                        : item.community?.promoted ? <StoreTag tone="accent" label={zh ? '团队推荐' : 'Recommended'} />
                                                            : <StoreTag label={zh ? '共创' : 'Community'} />}
                                                </View>
                                            </View>
                                        </View>
                                        <MarketplaceActionPill item={item} zh={zh} busy={busyItemId === item.id} {...actions} />
                                    </View>
                                    <View pointerEvents="none" style={{ flexGrow: 1 }}>
                                        <Text numberOfLines={2} style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default() }}>{zh ? item.description : item.descriptionEn}</Text>
                                    </View>
                                    <CapabilityMetaRow item={item} zh={zh} commentsEnabled={commentsEnabled} onOpenComments={onOpenComments} authorTestID={`marketplace-featured-author-${item.id}`} />
                                </StoreCardSurface>
                            );
                        })}
                    </StoreGrid>
                </View>
            ) : null}

            {commentsEnabled && plaza.discussed.length > 0 ? (
                <View testID="marketplace-discussed" style={{ gap: uiSpace.md }}>
                    <SectionHead title={zh ? '近期热议' : 'Recent discussions'} hint={zh ? '点开直接看讨论' : 'Opens the discussion'} />
                    <StoreGrid gap={10}>
                        {plaza.discussed.map((item) => {
                            const title = zh ? item.name : item.nameEn;
                            const latest = latestCommentAtForItem(item);
                            const count = commentCountForItem(item);
                            return (
                                <StoreCardSurface key={item.id} cardID={`marketplace-discussed-${item.id}`} label={zh ? `${title}，${count} 条讨论` : `${title}, ${count} comments`} padding={12} onPress={() => onOpenComments(item)}>
                                    <View pointerEvents="none" style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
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
                <SectionHead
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
