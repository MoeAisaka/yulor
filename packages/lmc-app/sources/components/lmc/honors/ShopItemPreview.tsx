import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { isCustomAvatarFrameId, isPublicBannerId, type PointsShopItemDef } from '@/sync/apiHonors';
import { SHOP_RARITY_PALETTES } from './honorFramePalettes';
import { MemberFramedAvatar } from './MemberFramedAvatar';
import { ProfileBannerArt } from './ProfileBannerArt';

/** The item itself at the top of a card: a worn frame, a cropped banner or a title plate. */
export function ShopItemPreview({ item, zh, name, avatarUrl, level, compact = false }: {
    item: Pick<PointsShopItemDef, 'kind' | 'cosmeticId' | 'rarityTag' | 'nameZh' | 'nameEn' | 'titleZh' | 'titleEn'>;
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
    return (
        <View style={{ height: compact ? 60 : 136, alignItems: 'center', justifyContent: 'center', paddingHorizontal: compact ? 4 : 12, backgroundColor: tint.bg, overflow: 'hidden' }}>
            {item.kind === 'frame' && isCustomAvatarFrameId(item.cosmeticId) ? (
                <MemberFramedAvatar name={name} avatarUrl={avatarUrl} level={level} size={compact ? 32 : 72} frameId={item.cosmeticId} />
            ) : (
                <View style={{ maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: compact ? 6 : 12, paddingVertical: compact ? 2 : 8, borderRadius: 18, borderWidth: 1, borderColor: tint.border, backgroundColor: theme.colors.surface }}>
                    {compact ? null : <Ionicons name="ribbon" size={14} color={tint.ink} />}
                    <Text numberOfLines={compact ? 1 : 2} style={{ fontSize: compact ? 11 : 14, lineHeight: compact ? 16 : 20, color: tint.ink, flexShrink: 1, textAlign: 'center', ...Typography.default('semiBold') }}>
                        {zh ? item.titleZh || item.nameZh : item.titleEn || item.nameEn}
                    </Text>
                </View>
            )}
        </View>
    );
}
