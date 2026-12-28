import React from 'react';
import { useWindowDimensions, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useUnistyles } from 'react-native-unistyles';
import { LeaderboardPanel } from '@/components/usage/LeaderboardPanel';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { StandalonePage, StandaloneRedirect } from './StandalonePage';
import { openStandalonePage } from './standaloneNavigation';
import { honorCopy } from './honors/honorCopy';
import { LazyCommunityFeaturesPane } from './settings/lazySettingsPanes';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { refreshMyHonors, useCommunityFeatures } from '@/sync/useMemberHonors';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';

/** The community pane, member side only: admin settings stay under Settings. */
const CommunityPane = LazyCommunityFeaturesPane as React.ComponentType<{ initialTab: 'shop' | 'wardrobe'; showAdminTab: boolean }>;

/** The Reading Room's usage summary, for everyone or opened on one member. */
export const memberUsageHref = (accountId?: string) => `/briefings?tab=usage${accountId ? `&member=${encodeURIComponent(accountId)}` : ''}`;

/** The leaderboard with the honors, the shop and the wardrobe, at `/leaderboard`. */
export const LeaderboardPage = React.memo(function LeaderboardPage() {
    const { theme } = useUnistyles();
    const [view, setView] = React.useState<'leaderboard' | 'shop' | 'wardrobe'>('leaderboard');
    const { leaderboardEnabled } = useCommunityFeatures();
    const { canViewBriefings } = useCurrentLmcAccount();
    const router = useRouter();

    // The balance on the ladder's shop entry must not go stale, so each switch reads it again.
    React.useEffect(() => { void refreshMyHonors(); }, [view]);

    const inShop = view !== 'leaderboard';
    // A phone header cannot hold the title beside the long label.
    const compact = useWindowDimensions().width < 520;
    const copy = honorCopy();
    const usageLabel = isChineseLanguage(getCurrentLanguage()) ? (compact ? '使用汇总' : '成员使用汇总') : (compact ? 'Usage' : 'Member usage');

    if (!leaderboardEnabled) return <StandaloneRedirect />;

    return (
        <StandalonePage
            title={inShop ? copy.shopDialogTitle : t('lmc.leaderboard.tab')}
            testID="leaderboard-page"
            headerRight={inShop ? (
                <Pressable
                    testID="leaderboard-back"
                    accessibilityRole="button"
                    accessibilityLabel={copy.backToLeaderboard}
                    onPress={() => setView('leaderboard')}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 4, height: 32, paddingLeft: 8, paddingRight: 12, borderRadius: 16, borderWidth: 1, borderColor: theme.colors.divider }}
                >
                    <Ionicons name="chevron-back" size={14} color={theme.colors.textSecondary} />
                    <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>{compact ? copy.backShort : copy.backToLeaderboard}</Text>
                </Pressable>
            ) : canViewBriefings ? (
                // Only for those who may enter the Reading Room; the summary itself lists every member with their rank.
                <Pressable
                    testID="leaderboard-usage"
                    accessibilityRole="link"
                    accessibilityLabel={usageLabel}
                    onPress={() => router.push(memberUsageHref() as never)}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 32, paddingHorizontal: 12, borderRadius: 16, borderWidth: 1, borderColor: theme.colors.divider }}
                >
                    <Ionicons name="stats-chart-outline" size={14} color={theme.colors.textSecondary} />
                    <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>{usageLabel}</Text>
                </Pressable>
            ) : null}
        >
            {/* The panel owns its scrolling and stays mounted behind the shop, so period, board and position survive. */}
            <View style={{ flex: 1, minHeight: 0, display: inShop ? 'none' : 'flex' }}>
                <LeaderboardPanel
                    layout="dialog"
                    onOpenCommunity={setView}
                    onOpenMemberUsage={canViewBriefings ? (accountId) => router.push(memberUsageHref(accountId) as never) : undefined}
                />
            </View>
            {view !== 'leaderboard' ? <CommunityPane initialTab={view} showAdminTab={false} /> : null}
        </StandalonePage>
    );
});

export function openLeaderboard() {
    openStandalonePage('/leaderboard');
}
