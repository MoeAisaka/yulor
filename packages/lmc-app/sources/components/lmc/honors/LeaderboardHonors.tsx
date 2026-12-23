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
import { ProfileBannerArt } from './ProfileBannerArt';

/** The leaderboard avatar wearing the member's equipped public frame. */
export function HonorMemberAvatar({ accountId, ...props }: Omit<React.ComponentProps<typeof MemberAvatar>, 'frameId'> & { accountId: string }) {
    const { member, communityConfig } = useMemberHonor(accountId);
    return <MemberAvatar {...props} frameId={member?.equippedFrameId} holidayFramesEnabled={communityConfig.holidayFramesEnabled} />;
}

/** The one badge a member chose to show beside their name. */
export function HonorNameBadge({ accountId }: { accountId: string }) {
    const { member, directory } = useMemberHonor(accountId);
    const badge = member?.featuredBadge;
    const meta = badge ? resolveHonorBadgeMeta(badge.id, directory) : null;
    if (!badge || !meta) return null;
    return <HonorBadgePill testID={`leaderboard-featured-${accountId}`} look={meta} label={honorZh() ? meta.nameZh : meta.nameEn} isRare={badge.isRare} />;
}

/** Banner, title and showcase inside a ladder profile; your own also links to the wardrobe. */
export function ProfileHonorBlock({ accountId, isMe, compact }: { accountId: string; isMe: boolean; compact: boolean }) {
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
                    <ProfileBannerArt bannerId={member.equippedBannerId} height={compact ? 48 : 64} />
                </View>
            ) : null}
            {member.equippedTitle ? (
                <Text testID="leaderboard-honor-title" numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                    {zh ? member.equippedTitle.zh : member.equippedTitle.en}
                </Text>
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
                <Pressable
                    testID="leaderboard-honor-customize"
                    accessibilityRole="button"
                    onPress={() => { void import('../settings/LmcSettingsDialog').then((m) => m.openLmcSettings('community')); }}
                    style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 36, borderRadius: 10, borderWidth: 1, borderColor: theme.colors.divider }}
                >
                    <Ionicons name="color-palette-outline" size={14} color={theme.colors.textSecondary} />
                    <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>{copy.editCommunity}</Text>
                </Pressable>
            ) : null}
        </View>
    );
}
