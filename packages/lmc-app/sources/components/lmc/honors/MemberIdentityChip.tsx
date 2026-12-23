import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { resolveHonorBadgeMeta } from '@/sync/apiHonors';
import { useMemberHonor } from '@/sync/useMemberHonors';
import { HonorBadgePill } from './HonorBadgePill';
import { honorCopy, honorZh } from './honorCopy';
import { MemberFramedAvatar } from './MemberFramedAvatar';
import { MemberMiniProfileCard } from './MemberMiniProfileCard';

export function openMemberMiniProfile(accountId: string) {
    Modal.show({ component: MemberMiniProfileCard, props: { accountId }, animateExit: true });
}

/**
 * Restrained inline identity: framed avatar, name, optional department and at most the one badge
 * the member chose. With honors off (or unknown to the server) it is plain avatar and name.
 */
export const MemberIdentityChip = React.memo(function MemberIdentityChip({
    accountId,
    name,
    department,
    size = 20,
    nameSize = 12,
    nested = false,
    testID = 'member-identity-chip',
}: {
    accountId: string | null | undefined;
    name: string;
    department?: string | null;
    size?: 20 | 24;
    nameSize?: 12 | 13;
    /** Set inside another pressable: web cannot nest a button in a button. */
    nested?: boolean;
    testID?: string;
}) {
    const { theme } = useUnistyles();
    const { member, directory, communityConfig } = useMemberHonor(accountId);
    const zh = honorZh();
    const badge = member?.featuredBadge ?? null;
    const meta = badge ? resolveHonorBadgeMeta(badge.id, directory) : null;
    const lineHeight = nameSize === 13 ? 18 : 16;

    const content = (
        <>
            <MemberFramedAvatar
                name={name}
                avatarUrl={member?.avatarUrl}
                level={member?.highestTierLevel ?? 1}
                size={size}
                frameId={member?.equippedFrameId}
                holidayFramesEnabled={communityConfig.holidayFramesEnabled}
            />
            <Text numberOfLines={1} style={{ fontSize: nameSize, lineHeight, color: theme.colors.text, flexShrink: 0, maxWidth: 128, ...Typography.default('semiBold') }}>
                {name}
            </Text>
            {department ? (
                <View style={{ paddingHorizontal: 5, borderRadius: 5, backgroundColor: theme.colors.surfaceHigh, flexShrink: 100, minWidth: 0 }}>
                    <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>
                        {department}
                    </Text>
                </View>
            ) : null}
            {badge && meta ? <HonorBadgePill look={meta} label={zh ? meta.nameZh : meta.nameEn} isRare={badge.isRare} /> : null}
        </>
    );
    // The frame art reaches past the avatar; the padding keeps it off neighbouring text.
    const layout = {
        flexDirection: 'row' as const,
        alignItems: 'center' as const,
        gap: 6,
        minWidth: 0,
        flexShrink: 1,
        paddingVertical: 3,
        paddingHorizontal: 3,
        borderRadius: 999,
    };

    if (!accountId || !member || !communityConfig.honorsEnabled) {
        return <View testID={testID} style={layout}>{content}</View>;
    }
    return (
        <Pressable
            testID={testID}
            accessibilityRole={nested ? 'link' : 'button'}
            accessibilityLabel={honorCopy(zh).profileOf(name)}
            onPress={(event) => {
                event?.stopPropagation?.();
                openMemberMiniProfile(accountId);
            }}
            style={layout}
        >
            {content}
        </Pressable>
    );
});
