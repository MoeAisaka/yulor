import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { isCustomAvatarFrameId, isPublicBannerId, type PointsShopItemDef } from '@/sync/apiHonors';
import { SHOP_RARITY_PALETTES } from './honorFramePalettes';
import { HonorTitleBadge } from './HonorTitleBadge';
import { MemberFramedAvatar } from './MemberFramedAvatar';
import { ProfileBannerArt } from './ProfileBannerArt';
import { UserMessageBubbleShell } from './UserMessageBubbleShell';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';

/** The item itself at the top of a card: a worn frame, a cropped banner or a title plate. */
export function ShopItemPreview({ item, zh, name, avatarUrl, level, compact = false }: {
    item: Pick<PointsShopItemDef, 'kind' | 'cosmeticId' | 'rarityTag' | 'nameZh' | 'nameEn' | 'titleZh' | 'titleEn' | 'assetUrl' | 'stickerAssetUrl' | 'bubbleTint' | 'bubbleScrim'>;
    zh: boolean;
    name: string;
    avatarUrl?: string | null;
    level?: number;
    /** Thumbnail for list rows. */
    compact?: boolean;
}) {
    const { theme } = useUnistyles();
    const tint = SHOP_RARITY_PALETTES[item.rarityTag ?? 'common'][theme.dark ? 'dark' : 'light'];
    if (item.kind === 'banner' && isPublicBannerId(item.cosmeticId)) {
        return <ProfileBannerArt bannerId={item.cosmeticId} height={compact ? 48 : 96} />;
    }
    const titleLabel = zh ? item.titleZh || item.nameZh : item.titleEn || item.nameEn;
    const compactTitle = compact || titleLabel.length >= 7;
    if (item.kind === 'bubble') {
        return (
            <View style={{ height: compact ? 60 : 136, alignItems: 'flex-end', justifyContent: 'center', paddingHorizontal: compact ? 6 : 16, backgroundColor: tint.bg, overflow: 'hidden' }}>
                <UserMessageBubbleShell
                    testID="shop-bubble-preview"
                    compact={compact}
                    bubble={{ bubbleId: item.cosmeticId, assetUrl: item.assetUrl, stickerAssetUrl: item.stickerAssetUrl, tint: item.bubbleTint, scrim: item.bubbleScrim }}
                    style={{ maxWidth: '100%', borderRadius: compact ? 10 : 16, borderWidth: 1, overflow: 'hidden', paddingHorizontal: 14, paddingVertical: 9 }}
                >
                    <Text numberOfLines={compact ? 1 : 2} style={{ fontSize: compact ? 11 : 13, lineHeight: compact ? 16 : 18, color: theme.colors.text, ...Typography.default() }}>{zh ? item.nameZh : item.nameEn}</Text>
                </UserMessageBubbleShell>
            </View>
        );
    }
    return (
        <View style={{ height: compact ? 60 : 136, alignItems: 'center', justifyContent: 'center', paddingHorizontal: compact ? 4 : 8, backgroundColor: tint.bg, overflow: 'hidden' }}>
            {item.kind === 'frame' && isCustomAvatarFrameId(item.cosmeticId) ? (
                <MemberFramedAvatar name={name} avatarUrl={avatarUrl} level={level} size={compact ? 32 : 72} frameId={item.cosmeticId} />
            ) : (
                <HonorTitleBadge titleId={item.cosmeticId} label={titleLabel} size={compactTitle ? 'sm' : 'md'} centered wrap={!compact} />
            )}
        </View>
    );
}
