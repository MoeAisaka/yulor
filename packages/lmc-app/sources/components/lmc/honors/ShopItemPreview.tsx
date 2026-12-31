import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { isCustomAvatarFrameId, isIllustratedShopBubbleId, isIllustratedShopFrameId, isPublicBannerId, shopTitleStyle, type IllustratedShopBubbleId, type IllustratedShopFrameId, type PointsShopItemDef } from '@/sync/apiHonors';
import { ILLUSTRATED_PENDANT_SPECS } from './honorIllustratedAssets';
import { ILLUSTRATED_BUBBLE_PALETTES, SHOP_RARITY_PALETTES } from './honorFramePalettes';
import { HonorTitleBadge } from './HonorTitleBadge';
import { MemberFramedAvatar } from './MemberFramedAvatar';
import { MiniShellPreview } from './MiniShellPreview';
import { ProfileBannerArt } from './ProfileBannerArt';
import { UserMessageBubbleShell } from './UserMessageBubbleShell';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';

/** The item itself at the top of a card: a worn frame, a cropped banner or a title plate. */
export function ShopItemPreview({ item, zh, name, avatarUrl, level, compact = false }: {
    item: Pick<PointsShopItemDef, 'kind' | 'cosmeticId' | 'rarityTag' | 'nameZh' | 'nameEn' | 'titleZh' | 'titleEn' | 'assetUrl' | 'stickerAssetUrl' | 'bubbleTint' | 'bubbleScrim' | 'titlePalette' | 'titleEffect' | 'titleIconPosition' | 'shellSkinConfig' | 'frameScale' | 'frameOffsetY'>;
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
        // A list thumbnail keeps its fixed strip; a card shows the whole 15:4 picture at any width.
        return compact
            ? <ProfileBannerArt bannerId={item.cosmeticId} assetUrl={item.assetUrl} height={48} />
            : <ProfileBannerArt bannerId={item.cosmeticId} assetUrl={item.assetUrl} responsive={{ aspectRatio: 15 / 4 }} />;
    }
    if (item.kind === 'shell_skin') {
        return <MiniShellPreview testID="shop-shell-skin-preview" compact={compact} height={compact ? 60 : 148} config={item.shellSkinConfig} scheme={theme.dark ? 'dark' : 'light'} />;
    }
    const titleLabel = zh ? item.titleZh || item.nameZh : item.titleEn || item.nameEn;
    const compactTitle = compact || titleLabel.length >= 7;
    if (item.kind === 'bubble') {
        // An illustrated bubble draws its own outline; a border, radius or clip from here would cut it.
        const illustrated = isIllustratedShopBubbleId(item.cosmeticId);
        return (
            <View style={{ height: compact ? 60 : 136, alignItems: 'flex-end', justifyContent: 'center', paddingHorizontal: compact ? 6 : 16, backgroundColor: tint.bg, overflow: 'hidden' }}>
                <UserMessageBubbleShell
                    testID="shop-bubble-preview"
                    compact={compact}
                    bubble={{ bubbleId: item.cosmeticId, assetUrl: item.assetUrl, stickerAssetUrl: item.stickerAssetUrl, tint: item.bubbleTint, scrim: item.bubbleScrim }}
                    style={illustrated ? { maxWidth: '100%' } : { maxWidth: '100%', borderRadius: compact ? 10 : 16, borderWidth: 1, overflow: 'hidden', paddingHorizontal: 14, paddingVertical: 9 }}
                >
                    <Text numberOfLines={compact ? 1 : 2} style={{ fontSize: compact ? 11 : 13, lineHeight: compact ? 16 : 18, color: illustrated ? ILLUSTRATED_BUBBLE_PALETTES[item.cosmeticId as IllustratedShopBubbleId][theme.dark ? 'dark' : 'light'].proseText : theme.colors.text, ...Typography.default() }}>{zh ? item.nameZh : item.nameEn}</Text>
                </UserMessageBubbleShell>
            </View>
        );
    }
    // A tall pendant or large custom frame reaches well past the avatar: shrink and shift so the whole drawing stays inside the tile.
    const tileHeight = compact ? 60 : 136;
    const preferredSize = compact ? 32 : 72;
    const pendant = item.kind === 'frame' && isIllustratedShopFrameId(item.cosmeticId)
        ? illustratedPreviewFit(item.cosmeticId, tileHeight, preferredSize)
        : item.kind === 'frame' && item.assetUrl
            ? customFramePreviewFit(item.frameScale, item.frameOffsetY, tileHeight, preferredSize)
            : null;
    return (
        <View style={{ height: tileHeight, alignItems: 'center', justifyContent: 'center', paddingHorizontal: compact ? 4 : 8, backgroundColor: tint.bg, overflow: 'hidden' }}>
            {item.kind === 'frame' && isCustomAvatarFrameId(item.cosmeticId) ? (
                <View style={pendant ? { transform: [{ translateY: pendant.shift }] } : undefined}>
                    <MemberFramedAvatar
                        name={name}
                        avatarUrl={avatarUrl}
                        level={level}
                        size={pendant ? pendant.size : preferredSize}
                        frameId={item.cosmeticId}
                        previewOverride={item.assetUrl ? { assetUrl: item.assetUrl, frameScale: item.frameScale, frameOffsetY: item.frameOffsetY } : undefined}
                    />
                </View>
            ) : (
                <HonorTitleBadge titleId={item.cosmeticId} label={titleLabel} size={compactTitle ? 'sm' : 'md'} titleStyle={shopTitleStyle(item)} centered wrap={!compact} />
            )}
        </View>
    );
}

/** Auto-fits uploaded/workshop avatar frames inside preview tiles so high scale or offset never clips. */
export function customFramePreviewFit(frameScale: number | null | undefined, frameOffsetY: number | null | undefined, height: number, preferred: number): { size: number; shift: number } {
    const scale = typeof frameScale === 'number' && Number.isFinite(frameScale) ? Math.max(1, Math.min(1.75, frameScale)) : 1.32;
    const offsetY = typeof frameOffsetY === 'number' && Number.isFinite(frameOffsetY) ? Math.max(-0.25, Math.min(0.25, frameOffsetY)) : 0;
    const room = height - 10;
    const size = Math.floor(Math.min(preferred, room / scale));
    return { size, shift: Math.round(-offsetY * size) };
}

/**
 * The avatar size and vertical shift that keep a whole illustrated pendant inside a tile of
 * `height`, with a little air above and below.
 */
export function illustratedPreviewFit(id: IllustratedShopFrameId, height: number, preferred: number): { size: number; shift: number } {
    const spec = ILLUSTRATED_PENDANT_SPECS[id];
    const room = height - 8;
    const size = Math.floor(Math.min(preferred, room / spec.scale));
    // The pendant's centre sits `offsetY` avatar-heights off the avatar's; shifting back re-centres the drawing.
    return { size, shift: Math.round(-spec.offsetY * size) };
}
