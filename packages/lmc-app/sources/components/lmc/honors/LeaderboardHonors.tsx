import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { MemberAvatar } from '@/components/usage/leaderboard/MemberAvatar';
import { resolveHonorBadgeMeta } from '@/sync/apiHonors';
import { useMemberHonor } from '@/sync/useMemberHonors';
import { HonorBadgePill, HonorBadgeTile } from './HonorBadgePill';
import { honorCopy, honorZh } from './honorCopy';
import { HonorTitleBadge } from './HonorTitleBadge';
import { ProfileBannerArt } from './ProfileBannerArt';

/** The leaderboard avatar wearing the member's equipped public frame. */
export function HonorMemberAvatar({ accountId, ...props }: Omit<React.ComponentProps<typeof MemberAvatar>, 'frameId'> & { accountId: string }) {
    const { member, communityConfig } = useMemberHonor(accountId);
    return (
        <MemberAvatar
            {...props}
            frameId={member?.equippedFrameId}
            honorsEnabled={communityConfig.honorsEnabled}
            holidayFramesEnabled={communityConfig.holidayFramesEnabled}
        />
    );
}

/** The one badge a member chose to show beside their name. */
export function HonorNameBadge({ accountId }: { accountId: string }) {
    const { member, directory } = useMemberHonor(accountId);
    const badge = member?.featuredBadge;
    const meta = badge ? resolveHonorBadgeMeta(badge.id, directory) : null;
    if (!badge || !meta) return null;
    return <HonorBadgePill testID={`leaderboard-featured-${accountId}`} look={meta} label={honorZh() ? meta.nameZh : meta.nameEn} isRare={badge.isRare} />;
}

export type CommunityEntry = 'shop' | 'wardrobe';

/** Banner, title and showcase inside a ladder profile; your own also links to the shop and wardrobe. */
export function ProfileHonorBlock({ accountId, isMe, compact, onOpenCommunity }: {
    accountId: string;
    isMe: boolean;
    compact: boolean;
    /** Switches the surrounding dialog; without it the settings section opens. */
    onOpenCommunity?: (tab: CommunityEntry) => void;
}) {
    const { theme } = useUnistyles();
    const { member, directory, communityConfig } = useMemberHonor(accountId);
    if (!communityConfig.honorsEnabled || !member) return null;
    const zh = honorZh();
    const copy = honorCopy(zh);
    const badges = member.showcaseBadges.slice(0, 3);
    if (!isMe && !member.equippedBannerId && !member.equippedTitle && badges.length === 0) return null;
    return (
        <View testID={`leaderboard-honors-${accountId}`} style={{ gap: 8 }}>
            {member.equippedBannerId ? (
                <View style={{ borderRadius: 12, overflow: 'hidden' }}>
                    <ProfileBannerArt bannerId={member.equippedBannerId} assetUrl={member.equippedBannerAssetUrl} height={compact ? 48 : 64} />
                </View>
            ) : null}
            {member.equippedTitle ? (
                <HonorTitleBadge testID="leaderboard-honor-title" titleId={member.equippedTitle.id} label={zh ? member.equippedTitle.zh : member.equippedTitle.en} />
            ) : null}
            {badges.map((badge) => {
                const meta = resolveHonorBadgeMeta(badge.id, directory);
                return meta ? (
                    <HonorBadgeTile
                        key={badge.id}
                        testID={`leaderboard-showcase-${badge.id}`}
                        look={meta}
                        name={zh ? meta.nameZh : meta.nameEn}
                        rarityPercent={badge.rarityPercent}
                        isRare={badge.isRare}
                        note={badge.note}
                    />
                ) : null;
            })}
            {isMe ? (
                <View style={{ flexDirection: 'row', gap: 8 }}>
                    {onOpenCommunity && communityConfig.pointsShopEnabled ? (
                        <EntryButton testID="leaderboard-honor-shop" icon="bag-handle-outline" label={copy.pointsShopEntry} onPress={() => onOpenCommunity('shop')} />
                    ) : null}
                    <EntryButton
                        testID="leaderboard-honor-customize"
                        icon="color-palette-outline"
                        label={onOpenCommunity ? copy.wardrobeEntry : copy.editCommunity}
                        onPress={() => {
                            if (onOpenCommunity) onOpenCommunity('wardrobe');
                            else void import('../settings/LmcSettingsDialog').then((m) => m.openLmcSettings('community'));
                        }}
                    />
                </View>
            ) : null}
        </View>
    );
}

function EntryButton({ testID, icon, label, onPress }: { testID: string; icon: React.ComponentProps<typeof Ionicons>['name']; label: string; onPress: () => void }) {
    const { theme } = useUnistyles();
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            onPress={onPress}
            style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 36, borderRadius: 10, borderWidth: 1, borderColor: theme.colors.divider }}
        >
            <Ionicons name={icon} size={14} color={theme.colors.textSecondary} />
            <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>{label}</Text>
        </Pressable>
    );
}
