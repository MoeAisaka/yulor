import * as React from 'react';
import { Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { MemberAvatar } from '@/components/usage/leaderboard/MemberAvatar';
import { resolveHonorBadgeMeta, type IllustratedShopFrameId, type PublicMemberHonorView, type PublicShowcaseBadgeView } from '@/sync/apiHonors';
import { useMemberHonor } from '@/sync/useMemberHonors';
import { crestForLevel, leaderboardV3Palette } from '@/utils/lmc/leaderboardV3Tokens';
import { BadgeCaseRow, HonorBadgePill, HonorBadgeTile } from './HonorBadgePill';
import { honorCopy, honorZh } from './honorCopy';
import { ILLUSTRATED_PENDANT_SPECS, illustratedPendantBox } from './honorIllustratedAssets';
import { HonorTitleBadge } from './HonorTitleBadge';
import { resolveSvgFactory } from '../christmasSkinArt';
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

/** Room a worn frame needs above and below an avatar of `size`; illustrated pendants reach far past it. */
export function profileFrameRoom(frameId: string | null | undefined, size: number): { above: number; below: number } {
    if (!frameId || !(frameId in ILLUSTRATED_PENDANT_SPECS)) return { above: Math.round(size * 0.22), below: Math.round(size * 0.12) };
    const box = illustratedPendantBox(frameId as IllustratedShopFrameId, size);
    return { above: Math.max(0, Math.ceil(-box.top)), below: Math.max(0, Math.ceil(box.top + box.size - size)) };
}

/**
 * The top of a profile: the member's banner (or a wash of their tier's color) bleeding to the card's
 * edges and melting into its surface, with the framed avatar, name, pills and laurel title centred
 * over it. The picture is clipped on its own, so a tall frame never is. What should stay above the
 * picture in the same card needs a `zIndex`.
 */
export function ProfileHero({ accountId, name, avatarUrl, level, compact, bleed, offset, children }: {
    accountId: string;
    name: string;
    avatarUrl?: string | null;
    level: number;
    compact: boolean;
    /** The card's side padding, which the picture crosses. */
    bleed: number;
    /** How far below the card's top edge this block starts. */
    offset: number;
    /** Pills under the name. */
    children?: React.ReactNode;
}) {
    const { theme } = useUnistyles();
    const web = Platform.OS === 'web';
    const h = resolveSvgFactory();
    const { member, communityConfig } = useMemberHonor(accountId);
    const honors = communityConfig.honorsEnabled ? member : null;
    const size = compact ? 56 : 72;
    const room = profileFrameRoom(honors?.equippedFrameId, size);
    const bannerId = honors?.equippedBannerId ?? null;
    const title = honors?.equippedTitle ?? null;
    const height = Math.round(offset + room.above + size * 1.25);
    const tint = crestForLevel(leaderboardV3Palette(theme), level).accent;
    const melt = 'linear-gradient(to bottom, black 40%, transparent)';
    const fadeId = `melt-${React.useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
    return (
        <View testID="leaderboard-hero" style={{ alignItems: 'center', gap: 6, paddingTop: room.above }}>
            <View
                testID={bannerId ? `leaderboard-banner-${accountId}` : 'leaderboard-hero-wash'}
                pointerEvents="none"
                style={{
                    position: 'absolute', top: -offset, left: -bleed, right: -bleed, height, overflow: 'hidden',
                    borderTopLeftRadius: compact ? 0 : 15, borderTopRightRadius: compact ? 0 : 15,
                    ...(web ? ({ maskImage: melt, WebkitMaskImage: melt } as object) : null),
                    ...(bannerId ? null : web
                        ? ({ backgroundImage: `radial-gradient(90% 100% at 50% 0%, color-mix(in srgb, ${tint} 34%, transparent), transparent)` } as object)
                        : { backgroundColor: tint, opacity: 0.16 }),
                }}
            >
                {bannerId ? <ProfileBannerArt bannerId={bannerId} assetUrl={honors?.equippedBannerAssetUrl} height={height} /> : null}
                {!web && h ? h(
                    'svg',
                    { width: '100%', height: '100%', style: { position: 'absolute', left: 0, top: 0 } },
                    h('defs', { key: 'defs' },
                        h('linearGradient', { id: fadeId, x1: '0', y1: '0', x2: '0', y2: '1' },
                            h('stop', { offset: '40%', stopColor: theme.colors.surface, stopOpacity: 0 }),
                            h('stop', { offset: '100%', stopColor: theme.colors.surface, stopOpacity: 1 }),
                        ),
                    ),
                    h('rect', { key: 'fade', width: '100%', height: '100%', fill: `url(#${fadeId})` }),
                ) : null}
            </View>
            <View style={{ marginBottom: room.below }}>
                <HonorMemberAvatar accountId={accountId} name={name} avatarUrl={avatarUrl} level={level} size={size} testID="leaderboard-hero-avatar" />
            </View>
            <Text testID="leaderboard-hero-name" numberOfLines={2} style={{ maxWidth: '100%', textAlign: 'center', color: theme.colors.text, ...(compact ? { fontSize: 16, lineHeight: 22 } : { fontSize: 20, lineHeight: 26 }), ...Typography.default('semiBold') }}>{name}</Text>
            {children ? <View style={{ maxWidth: '100%', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 6 }}>{children}</View> : null}
            {title ? (
                <View style={{ maxWidth: '100%', marginTop: 4 }}>
                    <HonorTitleBadge testID="leaderboard-honor-title" titleId={title.id} label={honorZh() ? title.zh : title.en} size={compact ? 'sm' : 'md'} variant="laurel" titleStyle={title} />
                </View>
            ) : null}
        </View>
    );
}

export type CommunityEntry = 'shop' | 'wardrobe';

/** The showcased badges inside a ladder profile; your own also links to the shop and wardrobe. Banner and title are in `ProfileHero`. */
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
    if (!isMe && badges.length === 0) return null;
    return (
        <View testID={`leaderboard-honors-${accountId}`} style={{ gap: 8 }}>
            {badges.length > 0 ? (
                <BadgeCaseRow testID="leaderboard-showcase">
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
                </BadgeCaseRow>
            ) : null}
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
