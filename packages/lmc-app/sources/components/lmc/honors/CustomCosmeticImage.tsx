import * as React from 'react';
import { Image, Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { useCustomShopCosmetic, useHonorAssetUrl } from '@/sync/useMemberHonors';
import { CUSTOM_BANNER_TOKENS } from './honorFramePalettes';

/** Unsaved artwork (data URL) or authenticated server asset URL + alignment, so studios & pending workshop previews render before publication. */
export interface CosmeticPreviewOverride {
    assetSrc?: string | null;
    assetUrl?: string | null;
    frameScale?: number;
    frameOffsetY?: number;
}

export interface ResponsiveBannerBox {
    aspectRatio?: number;
    minHeight?: number;
    maxHeight?: number;
}

export const CUSTOM_FRAME_SCALE = { min: 1, max: 1.75, fallback: 1.32 } as const;
export const CUSTOM_FRAME_OFFSET = { min: -0.25, max: 0.25, fallback: 0 } as const;

function within(value: number | null | undefined, range: { min: number; max: number; fallback: number }): number {
    return typeof value === 'number' && Number.isFinite(value) ? Math.max(range.min, Math.min(range.max, value)) : range.fallback;
}

/** Where an uploaded frame sits around a round avatar box of `outerSize`. */
export function customFrameBox(outerSize: number, frameScale?: number | null, frameOffsetY?: number | null) {
    const size = outerSize * within(frameScale, CUSTOM_FRAME_SCALE);
    const inset = (outerSize - size) / 2;
    return { size, left: inset, top: inset + outerSize * within(frameOffsetY, CUSTOM_FRAME_OFFSET) };
}

/** Resolves the picture for a cosmetic: the unsaved preview first, then the uploaded asset. */
function useCosmeticSource(cosmeticId: string | null | undefined, preview?: CosmeticPreviewOverride, assetUrl?: string | null) {
    // Unsaved data URL first; then explicit authenticated asset URL (member custom or pending workshop); then directory lookup.
    const resolvedAssetUrl = assetUrl || preview?.assetUrl || null;
    const item = useCustomShopCosmetic(preview?.assetSrc || resolvedAssetUrl ? null : cosmeticId);
    const uploaded = useHonorAssetUrl(preview?.assetSrc ? null : resolvedAssetUrl || item?.assetUrl);
    const src = preview?.assetSrc || uploaded;
    const [failed, setFailed] = React.useState<string | null>(null);
    return { item, src: src && failed !== src ? src : null, onError: () => setFailed(src) };
}

/** An uploaded transparent picture laid over a round avatar. Takes no layout space and no touches. */
export const CustomImageAvatarFrame = React.memo(function CustomImageAvatarFrame({ frameId, outerSize, previewOverride, testID = 'honor-avatar-frame' }: {
    frameId: string;
    outerSize: number;
    previewOverride?: CosmeticPreviewOverride;
    testID?: string;
}) {
    const { item, src, onError } = useCosmeticSource(frameId, previewOverride);
    if (!src) return null;
    const box = customFrameBox(outerSize, previewOverride?.frameScale ?? item?.frameScale, previewOverride?.frameOffsetY ?? item?.frameOffsetY);
    return (
        <View
            testID={testID}
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            {...(Platform.OS === 'web' ? ({ 'aria-hidden': true } as object) : {})}
            style={{ position: 'absolute', left: box.left, top: box.top, width: box.size, height: box.size, zIndex: 2 }}
        >
            <Image source={{ uri: src }} resizeMode="contain" onError={onError} style={{ width: box.size, height: box.size }} />
        </View>
    );
});

/** An uploaded banner, cropped to fill, with a scrim that keeps controls readable in both themes. */
export function CustomImageBanner({ bannerId, height, responsive, previewOverride, assetUrl, testID }: {
    bannerId: string;
    /** Explicit authenticated picture URL (member custom banner or pending/published workshop banner). */
    assetUrl?: string | null;
    height: number;
    responsive?: ResponsiveBannerBox;
    previewOverride?: CosmeticPreviewOverride;
    testID: string;
}) {
    const { theme } = useUnistyles();
    const tokens = CUSTOM_BANNER_TOKENS[theme.dark ? 'dark' : 'light'];
    const { src, onError } = useCosmeticSource(bannerId, previewOverride, assetUrl);
    const fill = { position: 'absolute' as const, top: 0, right: 0, bottom: 0, left: 0 };
    const sizeStyle = responsive
        ? {
            width: '100%' as const,
            aspectRatio: responsive.aspectRatio ?? 15 / 4,
            ...(responsive.minHeight !== undefined ? { minHeight: responsive.minHeight } : null),
            ...(responsive.maxHeight !== undefined ? { maxHeight: responsive.maxHeight } : null),
        }
        : { height, width: '100%' as const };
    return (
        <View testID={testID} style={{ ...sizeStyle, overflow: 'hidden', backgroundColor: tokens.base }}>
            {src ? <Image source={{ uri: src }} resizeMode="cover" onError={onError} accessibilityIgnoresInvertColors style={{ ...fill, width: '100%', height: '100%' }} /> : null}
            {src ? (
                <View
                    pointerEvents="none"
                    style={{ ...fill, ...(Platform.OS === 'web' ? ({ backgroundImage: `linear-gradient(180deg, ${tokens.scrimTop}, ${tokens.scrimBottom})` } as object) : { backgroundColor: tokens.scrimTop }) }}
                />
            ) : null}
        </View>
    );
}
