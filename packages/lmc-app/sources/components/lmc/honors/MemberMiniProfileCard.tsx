import * as React from 'react';
import { Platform, ScrollView, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { lmcElevation } from '@/components/ui/tokens';
import { resolveHonorBadgeMeta } from '@/sync/apiHonors';
import { toggleLeaderboardCheer } from '@/sync/apiLeaderboard';
import { patchHonorDirectoryCheer, useMemberHonor } from '@/sync/useMemberHonors';
import { lmcColors } from '../lmcColors';
import { BadgeCaseRow, HonorBadgeTile } from './HonorBadgePill';
import { honorCopy, honorZh } from './honorCopy';
import { HonorTitleBadge } from './HonorTitleBadge';
import { MemberFramedAvatar } from './MemberFramedAvatar';
import { ProfileBannerArt } from './ProfileBannerArt';

/**
 * Steam-style floating profile: banner, framed avatar, title, three showcase badges and a cheer.
 * Lives in the modal layer, which closes it on Escape and on a backdrop press.
 */
export function MemberMiniProfileCard({ accountId, onClose }: { accountId: string; onClose: () => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { width, height } = useWindowDimensions();
    const { member, directory, communityConfig } = useMemberHonor(accountId);
    const zh = honorZh();
    const copy = honorCopy(zh);
    const [busy, setBusy] = React.useState(false);
    const [failed, setFailed] = React.useState(false);
    const isSelf = directory?.viewer.accountId === accountId;

    const cheer = async () => {
        if (busy || isSelf) return;
        setBusy(true);
        setFailed(false);
        try {
            const result = await toggleLeaderboardCheer({ targetAccountId: accountId, period: 'all' });
            patchHonorDirectoryCheer(accountId, result.cheeredByMe, result.cheerCount);
        } catch {
            setFailed(true);
        } finally {
            setBusy(false);
        }
    };
    const open = (go: () => void) => {
        onClose();
        go();
    };

    const textStyle = { fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() };
    const button = (primary: boolean, disabled: boolean) => ({
        flex: 1,
        minWidth: 0,
        minHeight: 36,
        flexDirection: 'row' as const,
        alignItems: 'center' as const,
        justifyContent: 'center' as const,
        gap: 6,
        paddingHorizontal: 10,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: primary ? colors.brand : theme.colors.divider,
        backgroundColor: primary ? colors.subtle : 'transparent',
        opacity: disabled ? 0.5 : 1,
    });

    return (
        <View
            testID="member-mini-profile"
            accessibilityViewIsModal
            style={{
                width: Math.min(360, width - 24),
                maxHeight: height - 48,
                borderRadius: 16,
                overflow: 'hidden',
                backgroundColor: theme.colors.surface,
                borderWidth: 1,
                borderColor: theme.colors.divider,
                ...lmcElevation(theme, 3),
            }}
        >
            <ScrollView style={{ flexGrow: 0 }} showsVerticalScrollIndicator={Platform.OS !== 'web'}>
                {member?.equippedBannerId
                    ? <ProfileBannerArt bannerId={member.equippedBannerId} assetUrl={member.equippedBannerAssetUrl} responsive={{ aspectRatio: 15 / 4 }} />
                    : <View style={{ height: 56, backgroundColor: colors.subtle }} />}
                <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 10 }}>
                    {member ? (
                        <>
                            <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 12, marginTop: -18 }}>
                                <View style={{ borderRadius: 999, backgroundColor: theme.colors.surface, padding: 2 }}>
                                    <MemberFramedAvatar
                                        name={member.displayName}
                                        avatarUrl={member.avatarUrl}
                                        level={member.highestTierLevel}
                                        size={56}
                                        frameId={member.equippedFrameId}
                                        holidayFramesEnabled={communityConfig.holidayFramesEnabled}
                                        testID="member-mini-avatar"
                                    />
                                </View>
                                <View style={{ flex: 1, minWidth: 0 }}>
                                    <Text numberOfLines={1} accessibilityRole="header" style={{ fontSize: 16, lineHeight: 24, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                        {member.displayName}
                                    </Text>
                                    <Text numberOfLines={1} style={textStyle}>
                                        {[member.department?.topDeptName, `LV.${member.highestTierLevel}`].filter(Boolean).join(' · ')}
                                    </Text>
                                </View>
                            </View>
                            {member.equippedTitle ? (
                                <HonorTitleBadge testID="member-mini-title" titleId={member.equippedTitle.id} label={zh ? member.equippedTitle.zh : member.equippedTitle.en} titleStyle={member.equippedTitle} />
                            ) : null}
                            <View testID="member-mini-showcase" style={{ gap: 8 }}>
                                {member.showcaseBadges.length > 0 ? (
                                    <BadgeCaseRow>
                                        {member.showcaseBadges.slice(0, 3).map((badge) => {
                                            const meta = resolveHonorBadgeMeta(badge.id, directory);
                                            return meta ? (
                                                <HonorBadgeTile
                                                    key={badge.id}
                                                    testID={`member-mini-badge-${badge.id}`}
                                                    look={meta}
                                                    name={zh ? meta.nameZh : meta.nameEn}
                                                    rarityPercent={badge.rarityPercent}
                                                    isRare={badge.isRare}
                                                    note={badge.note}
                                                />
                                            ) : null;
                                        })}
                                    </BadgeCaseRow>
                                ) : <Text style={textStyle}>{copy.noShowcase}</Text>}
                            </View>
                            <Text style={textStyle}>
                                {copy.unlockedTotal(member.totalUnlockedCount)}
                                {communityConfig.leaderboardEnabled ? ` · ${copy.cheerCount(member.cheerCount)}` : ''}
                            </Text>
                            {failed ? <Text style={[textStyle, { color: theme.colors.textDestructive }]}>{copy.failed}</Text> : null}
                            <View style={{ flexDirection: 'row', gap: 8 }}>
                                {communityConfig.leaderboardEnabled ? (
                                    <Pressable
                                        testID="member-mini-cheer"
                                        accessibilityRole="button"
                                        accessibilityState={{ disabled: isSelf || busy, selected: member.cheeredByMe }}
                                        accessibilityLabel={isSelf ? copy.cheerSelf : member.cheeredByMe ? copy.cheered : copy.cheer}
                                        disabled={isSelf || busy}
                                        onPress={cheer}
                                        style={button(member.cheeredByMe, isSelf || busy)}
                                    >
                                        <Ionicons name={member.cheeredByMe ? 'heart' : 'heart-outline'} size={14} color={member.cheeredByMe ? colors.brandInk : theme.colors.text} />
                                        <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                            {isSelf ? copy.cheerSelf : member.cheeredByMe ? copy.cheered : copy.cheer}
                                        </Text>
                                    </Pressable>
                                ) : null}
                                {communityConfig.leaderboardEnabled ? (
                                    <Pressable
                                        testID="member-mini-ladder"
                                        accessibilityRole="button"
                                        onPress={() => open(() => { void import('../LeaderboardDialog').then((m) => m.openLeaderboard()); })}
                                        style={button(false, false)}
                                    >
                                        <Ionicons name="trophy-outline" size={14} color={theme.colors.text} />
                                        <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>{copy.viewLadder}</Text>
                                    </Pressable>
                                ) : null}
                                {isSelf ? (
                                    <Pressable
                                        testID="member-mini-customize"
                                        accessibilityRole="button"
                                        onPress={() => open(() => { void import('../settings/LmcSettingsDialog').then((m) => m.openLmcSettings('community')); })}
                                        style={button(false, false)}
                                    >
                                        <Ionicons name="color-palette-outline" size={14} color={theme.colors.text} />
                                        <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>{copy.editCommunity}</Text>
                                    </Pressable>
                                ) : null}
                            </View>
                        </>
                    ) : (
                        <Text style={[textStyle, { paddingTop: 12 }]}>{directory ? copy.unavailable : copy.loading}</Text>
                    )}
                </View>
            </ScrollView>
            <Pressable
                testID="member-mini-close"
                accessibilityRole="button"
                accessibilityLabel={copy.close}
                onPress={onClose}
                style={{ position: 'absolute', top: 8, right: 8, width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.surface }}
            >
                <Ionicons name="close" size={18} color={theme.colors.text} />
            </Pressable>
        </View>
    );
}
