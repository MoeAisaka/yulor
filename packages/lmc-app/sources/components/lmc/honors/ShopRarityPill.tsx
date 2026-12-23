import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import type { PointsShopItemDef } from '@/sync/apiHonors';
import { SHOP_RARITY_PALETTES } from './honorFramePalettes';
import { honorCopy } from './honorCopy';

/** The one tag on a shop card: the admin's own wording when there is one, otherwise its rarity. */
export function ShopRarityPill({ item, zh, testID }: {
    item: Pick<PointsShopItemDef, 'rarityTag' | 'badgeTextZh' | 'badgeTextEn'>;
    zh: boolean;
    testID?: string;
}) {
    const { theme } = useUnistyles();
    const rarity = item.rarityTag ?? 'common';
    const custom = zh ? item.badgeTextZh : item.badgeTextEn || item.badgeTextZh;
    const label = custom?.trim() || (rarity === 'common' ? '' : honorCopy(zh).rarityTags[rarity]);
    if (!label) return null;
    const colors = SHOP_RARITY_PALETTES[rarity][theme.dark ? 'dark' : 'light'];
    return (
        <View testID={testID} style={{ flexShrink: 1, minWidth: 0, paddingHorizontal: 8, paddingVertical: 1, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bg }}>
            <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: colors.ink, ...Typography.default('semiBold') }}>{label}</Text>
        </View>
    );
}
