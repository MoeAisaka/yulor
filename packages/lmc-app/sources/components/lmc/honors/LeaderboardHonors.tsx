import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { MemberAvatar } from '@/components/usage/leaderboard/MemberAvatar';
import { resolveHonorBadgeMeta, type IllustratedShopFrameId, type PublicMemberHonorView, type PublicShowcaseBadgeView } from '@/sync/apiHonors';
import { useMemberHonor } from '@/sync/useMemberHonors';
import { HonorBadgePill, HonorBadgeTile } from './HonorBadgePill';
import { honorCopy, honorZh } from './honorCopy';
import { ILLUSTRATED_PENDANT_SPECS, illustratedPendantBox } from './honorIllustratedAssets';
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

/**
 * The one badge a member chose to show beside their name. `unlessShowcased` leaves it out where the
 * showcase below already carries the same badge with its rarity and note.
 */
export function HonorNameBadge({ accountId, unlessShowcased = false }: { accountId: string; unlessShowcased?: boolean }) {
    const { member, directory } = useMemberHonor(accountId);
    const featured = member?.featuredBadge;
    const badge = unlessShowcased && featured && profileShowcase(member).some((entry) => entry.id === featured.id) ? null : featured;
    const meta = badge ? resolveHonorBadgeMeta(badge.id, directory) : null;
    if (!badge || !meta) return null;
    return <HonorBadgePill testID={`leaderboard-featured-${accountId}`} look={meta} label={honorZh() ? meta.nameZh : meta.nameEn} isRare={badge.isRare} />;
}

/** The badges a profile lists: up to three, each once. */
function profileShowcase(member: PublicMemberHonorView | null): PublicShowcaseBadgeView[] {
    const badges = member?.showcaseBadges ?? [];
    return badges.filter((badge, index) => badges.findIndex((entry) => entry.id === badge.id) === index).slice(0, 3);
}

/** Whether this member's profile opens with a banner. */
export function useProfileBanner(accountId: string): boolean {
    const { member, communityConfig } = useMemberHonor(accountId);
    return Boolean(communityConfig.honorsEnabled && member?.equippedBannerId);
}

/**
 * The top of a profile that has a banner: the banner itself, with the member's framed avatar standing
 * on its lower edge and `trailing` at the other end. The avatar sits outside the banner's clip, so a
 * tall frame is never cut.
 */
export function ProfileBannerHeader({ accountId, name, avatarUrl, level, compact, trailing }: {
    accountId: string;
    name: string;
    avatarUrl?: string | null;
    level: number;
    compact: boolean;
    trailing?: React.ReactNode;
}) {
    const { theme } = useUnistyles();
    const { member } = useMemberHonor(accountId);
    if (!member?.equippedBannerId) return null;
    const size = compact ? 44 : 60;
    // An illustrated pendant reaches past the avatar; it gets that room, clear of the card edge and the name below.
    const frameId = member.equippedFrameId;
    const pendant = frameId in ILLUSTRATED_PENDANT_SPECS ? illustratedPendantBox(frameId as IllustratedShopFrameId, size) : null;
    const room = pendant ? { left: Math.max(0, Math.ceil(-pendant.left)), below: Math.max(0, Math.ceil(pendant.top + pendant.size - size)) } : { left: 0, below: 0 };
    return (
        <View testID={`leaderboard-banner-${accountId}`}>
            <View style={{ borderRadius: 12, overflow: 'hidden' }}>
                <ProfileBannerArt bannerId={member.equippedBannerId} assetUrl={member.equippedBannerAssetUrl} height={compact ? 56 : 88} />
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', marginTop: -Math.round(size * 0.55), paddingLeft: Math.max(12, room.left), paddingRight: 12, marginBottom: Math.max(0, room.below - 12) }}>
                <View style={{ borderRadius: 999, padding: 3, backgroundColor: theme.colors.surface }}>
                    <HonorMemberAvatar accountId={accountId} name={name} avatarUrl={avatarUrl} level={level} size={size} testID="leaderboard-banner-avatar" />
                </View>
                {trailing ? <View style={{ alignSelf: 'center', borderRadius: 999, padding: 2, backgroundColor: theme.colors.surface }}>{trailing}</View> : null}
            </View>
        </View>
    );
}

export type CommunityEntry = 'shop' | 'wardrobe';

/** Title and showcase inside a ladder profile; your own also links to the shop and wardrobe. The banner is the profile's header. */
export function ProfileHonorBlock({ accountId, isMe, onOpenCommunity }: {
    accountId: string;
    isMe: boolean;
    /** Switches the surrounding dialog; without it the settings section opens. */
    onOpenCommunity?: (tab: CommunityEntry) => void;
}) {
    const { theme } = useUnistyles();
    const { member, directory, communityConfig } = useMemberHonor(accountId);
    if (!communityConfig.honorsEnabled || !member) return null;
    const zh = honorZh();
    const copy = honorCopy(zh);
    const badges = profileShowcase(member);
    if (!isMe && !member.equippedTitle && badges.length === 0) return null;
    return (
        <View testID={`leaderboard-honors-${accountId}`} style={{ gap: 8 }}>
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
