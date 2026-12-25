import type { IllustratedShopBubbleId, IllustratedShopFrameId } from '@/sync/apiHonors';
import type { LeaderboardAxisKey } from '@/sync/apiLeaderboard';

export type BundledImageAsset = number | string | { uri?: string; default?: string };

export interface IllustratedPendantSpec {
    source: BundledImageAsset;
    /** Overlay diameter relative to the circular avatar size (supports tall toppers up to 2.25x without cropping). */
    scale: number;
    /** Vertical shift ratio relative to the avatar size (negative lifts toppers above the avatar). */
    offsetY: number;
}

export interface NineSliceInsets {
    top: number;
    right: number;
    bottom: number;
    left: number;
}

export interface NineSliceBubbleSpec {
    kind: 'nine-slice';
    light: BundledImageAsset;
    dark: BundledImageAsset;
    /** Pixel slice insets in the 640px-wide source artwork, strictly outside head, tail, and all four paws. */
    slices: NineSliceInsets;
    /** Uniform 1:1 display scale factor for full chat bubbles (preserves corner aspect ratio with zero stretch). */
    dispScale: number;
    /** Uniform 1:1 display scale factor for compact shop/wardrobe previews. */
    compactScale: number;
    /** Inner text margins relative to the border-image content box (centers text symmetrically inside the belly). */
    textMargin: NineSliceInsets;
    compactTextMargin: NineSliceInsets;
    minWidth: number;
    compactMinWidth: number;
}

export interface CornerStickerSlot {
    source: BundledImageAsset;
    size: number;
    compactSize: number;
    top?: number;
    right?: number;
    bottom?: number;
    left?: number;
    compactTop?: number;
    compactRight?: number;
    compactBottom?: number;
    compactLeft?: number;
}

export interface FourCornerBubbleSpec {
    kind: 'four-corner';
    corners: {
        tl: CornerStickerSlot;
        tr: CornerStickerSlot;
        bl: CornerStickerSlot;
        br: CornerStickerSlot;
    };
    /** Outer margin around the card so corner illustrations never clip against parent containers. */
    outerMargin: NineSliceInsets;
    compactOuterMargin: NineSliceInsets;
    borderRadius: number;
    compactBorderRadius: number;
    minWidth: number;
    compactMinWidth: number;
}

export type IllustratedBubbleSpec = NineSliceBubbleSpec | FourCornerBubbleSpec;

/**
 * Resolves a Metro/Expo static asset module into a plain URI string for Web CSS `border-image-source`.
 * `<Image source={mod} />` accepts the raw module directly on both Web and Native.
 */
export function resolveBundledAssetUri(asset: BundledImageAsset | null | undefined): string | null {
    if (!asset) return null;
    if (typeof asset === 'string') return asset;
    if (typeof asset === 'object') {
        if (typeof asset.uri === 'string' && asset.uri.length > 0) return asset.uri;
        if (typeof asset.default === 'string' && asset.default.length > 0) return asset.default;
    }
    return null;
}

/** Nine zero-crop transparent illustrated avatar pendants (512x512 WebP, total ~190 KB). */
export const ILLUSTRATED_PENDANT_SPECS: Readonly<Record<IllustratedShopFrameId, IllustratedPendantSpec>> = {
    'shop:frame_qq_self_photo': {
        source: require('@/assets/images/honors/pendant-self-photo.webp'),
        scale: 1.85,
        offsetY: -0.18,
    },
    'shop:frame_qq_xiong_qu': {
        source: require('@/assets/images/honors/pendant-xiong-qu.webp'),
        scale: 1.90,
        offsetY: -0.08,
    },
    'shop:frame_qq_sold': {
        source: require('@/assets/images/honors/pendant-sold.webp'),
        scale: 1.60,
        offsetY: 0.00,
    },
    'shop:frame_qq_loading': {
        source: require('@/assets/images/honors/pendant-loading.webp'),
        scale: 1.65,
        offsetY: -0.06,
    },
    'shop:frame_qq_deep_think': {
        source: require('@/assets/images/honors/pendant-deep-think.webp'),
        scale: 1.75,
        offsetY: -0.14,
    },
    'shop:frame_qq_scan_hajimi': {
        source: require('@/assets/images/honors/pendant-scan-hajimi.webp'),
        scale: 1.60,
        offsetY: 0.00,
    },
    'shop:frame_qq_frog_holding': {
        source: require('@/assets/images/honors/pendant-frog-holding.webp'),
        scale: 1.80,
        offsetY: -0.12,
    },
    'shop:frame_qq_frog_slacking': {
        source: require('@/assets/images/honors/pendant-frog-slacking.webp'),
        scale: 2.22,
        offsetY: -0.16,
    },
    'shop:frame_qq_frog_aloof': {
        source: require('@/assets/images/honors/pendant-frog-aloof.webp'),
        scale: 1.85,
        offsetY: -0.06,
    },
};

/** Computes exact overlay box for a bundled illustrated avatar pendant. */
export function illustratedPendantBox(id: IllustratedShopFrameId, outerSize: number) {
    const spec = ILLUSTRATED_PENDANT_SPECS[id];
    const size = outerSize * spec.scale;
    const inset = (outerSize - size) / 2;
    return {
        size,
        left: inset,
        top: inset + outerSize * spec.offsetY,
    };
}

/** Six illustrated chat bubbles: complete 5-cat seamless 9-slice stretch series + 4-corner comic rival-cats frame. */
export const ILLUSTRATED_BUBBLE_SPECS: Readonly<Record<IllustratedShopBubbleId, IllustratedBubbleSpec>> = {
    'bubble:shop_stretch_orange_cat': {
        kind: 'nine-slice',
        light: require('@/assets/images/honors/bubble-orange-cat-light.webp'),
        dark: require('@/assets/images/honors/bubble-orange-cat-dark.webp'),
        slices: { top: 148, right: 132, bottom: 84, left: 136 },
        dispScale: 0.30,
        compactScale: 0.20,
        textMargin: { top: -20, right: -15, bottom: 7, left: 3 },
        compactTextMargin: { top: -14, right: -10, bottom: 5, left: 2 },
        minWidth: 168,
        compactMinWidth: 112,
    },
    'bubble:shop_stretch_siamese_cat': {
        kind: 'nine-slice',
        light: require('@/assets/images/honors/bubble-siamese-cat-light.webp'),
        dark: require('@/assets/images/honors/bubble-siamese-cat-dark.webp'),
        slices: { top: 122, right: 112, bottom: 84, left: 118 },
        dispScale: 0.30,
        compactScale: 0.20,
        textMargin: { top: -21, right: -14, bottom: 9, left: 3 },
        compactTextMargin: { top: -15, right: -10, bottom: 6, left: 2 },
        minWidth: 168,
        compactMinWidth: 112,
    },
    'bubble:shop_stretch_grey_tabby_cat': {
        kind: 'nine-slice',
        light: require('@/assets/images/honors/bubble-grey-tabby-cat-light.webp'),
        dark: require('@/assets/images/honors/bubble-grey-tabby-cat-dark.webp'),
        slices: { top: 145, right: 127, bottom: 74, left: 130 },
        dispScale: 0.30,
        compactScale: 0.20,
        textMargin: { top: -16, right: -10, bottom: 8, left: 4 },
        compactTextMargin: { top: -11, right: -7, bottom: 5, left: 3 },
        minWidth: 168,
        compactMinWidth: 112,
    },
    'bubble:shop_stretch_cream_orange_cat': {
        kind: 'nine-slice',
        light: require('@/assets/images/honors/bubble-cream-orange-cat-light.webp'),
        dark: require('@/assets/images/honors/bubble-cream-orange-cat-dark.webp'),
        slices: { top: 130, right: 129, bottom: 75, left: 143 },
        dispScale: 0.30,
        compactScale: 0.20,
        textMargin: { top: -18, right: -11, bottom: 9, left: 4 },
        compactTextMargin: { top: -12, right: -7, bottom: 6, left: 3 },
        minWidth: 168,
        compactMinWidth: 112,
    },
    'bubble:shop_stretch_tuxedo_cat': {
        kind: 'nine-slice',
        light: require('@/assets/images/honors/bubble-tuxedo-cat-light.webp'),
        dark: require('@/assets/images/honors/bubble-tuxedo-cat-dark.webp'),
        slices: { top: 145, right: 100, bottom: 74, left: 98 },
        dispScale: 0.30,
        compactScale: 0.20,
        textMargin: { top: -24, right: -8, bottom: 11, left: 10 },
        compactTextMargin: { top: -16, right: -6, bottom: 7, left: 7 },
        minWidth: 168,
        compactMinWidth: 112,
    },
    'bubble:shop_rival_cats': {
        kind: 'four-corner',
        corners: {
            tl: {
                source: require('@/assets/images/honors/bubble-rival-tl.webp'),
                size: 26,
                compactSize: 16,
                left: -15,
                top: -15,
                compactLeft: -9,
                compactTop: -9,
            },
            tr: {
                source: require('@/assets/images/honors/bubble-rival-tr.webp'),
                size: 26,
                compactSize: 16,
                right: -15,
                top: -15,
                compactRight: -9,
                compactTop: -9,
            },
            bl: {
                source: require('@/assets/images/honors/bubble-rival-bl.webp'),
                size: 46,
                compactSize: 28,
                left: -24,
                bottom: -17,
                compactLeft: -14,
                compactBottom: -10,
            },
            br: {
                source: require('@/assets/images/honors/bubble-rival-br.webp'),
                size: 46,
                compactSize: 28,
                right: -22,
                bottom: -17,
                compactRight: -13,
                compactBottom: -10,
            },
        },
        outerMargin: { top: 12, right: 12, bottom: 14, left: 16 },
        compactOuterMargin: { top: 7, right: 8, bottom: 8, left: 10 },
        borderRadius: 14,
        compactBorderRadius: 10,
        minWidth: 156,
        compactMinWidth: 108,
    },
};

export function nineSliceWidths(spec: NineSliceBubbleSpec, compact: boolean): NineSliceInsets {
    const scale = compact ? spec.compactScale : spec.dispScale;
    return {
        top: Math.round(spec.slices.top * scale),
        right: Math.round(spec.slices.right * scale),
        bottom: Math.round(spec.slices.bottom * scale),
        left: Math.round(spec.slices.left * scale),
    };
}

/** Enamel badges (256x256 WebP) for the permanent achievements and the two built-in special medals. */
export const HONOR_BADGE_ASSETS: Readonly<Record<string, BundledImageAsset>> = {
    'ach:fullAttendance': require('@/assets/images/honors/badges/badge-ach-full-attendance.webp'),
    'ach:streakFlame': require('@/assets/images/honors/badges/badge-ach-streak-flame.webp'),
    'ach:triChannel': require('@/assets/images/honors/badges/badge-ach-tri-channel.webp'),
    'ach:highPurity': require('@/assets/images/honors/badges/badge-ach-high-purity.webp'),
    'ach:hundredCrystals': require('@/assets/images/honors/badges/badge-ach-hundred-crystals.webp'),
    'ach:sharedCrystal': require('@/assets/images/honors/badges/badge-ach-shared-crystal.webp'),
    'ach:sharePioneer': require('@/assets/images/honors/badges/badge-ach-share-pioneer.webp'),
    'ach:firstPromoted': require('@/assets/images/honors/badges/badge-ach-first-promoted.webp'),
    'ach:breakout': require('@/assets/images/honors/badges/badge-ach-breakout.webp'),
    'ach:feedbackAdopted': require('@/assets/images/honors/badges/badge-ach-feedback-adopted.webp'),
    'ach:feedbackShipped3': require('@/assets/images/honors/badges/badge-ach-feedback-shipped3.webp'),
    'ach:weeklyChampion': require('@/assets/images/honors/badges/badge-ach-weekly-champion.webp'),
    'special:alpha_pioneer': require('@/assets/images/honors/badges/badge-special-alpha.webp'),
    'special:beta_pioneer': require('@/assets/images/honors/badges/badge-special-beta.webp'),
};

/** One enamel badge per leaderboard axis. */
export const AXIS_BADGE_ASSETS: Readonly<Record<LeaderboardAxisKey, BundledImageAsset>> = {
    focus: require('@/assets/images/honors/badges/badge-axis-focus.webp'),
    throughput: require('@/assets/images/honors/badges/badge-axis-throughput.webp'),
    reach: require('@/assets/images/honors/badges/badge-axis-reach.webp'),
    crystals: require('@/assets/images/honors/badges/badge-axis-crystals.webp'),
    purity: require('@/assets/images/honors/badges/badge-axis-purity.webp'),
    influence: require('@/assets/images/honors/badges/badge-axis-influence.webp'),
};

/** The bundled artwork of a badge, or null for a medal an admin made. */
export function resolveHonorBadgeAsset(id: string | null | undefined): BundledImageAsset | null {
    return id && Object.prototype.hasOwnProperty.call(HONOR_BADGE_ASSETS, id) ? HONOR_BADGE_ASSETS[id] : null;
}

export function resolveAxisBadgeAsset(axis: string | null | undefined): BundledImageAsset | null {
    return axis && Object.prototype.hasOwnProperty.call(AXIS_BADGE_ASSETS, axis) ? AXIS_BADGE_ASSETS[axis as LeaderboardAxisKey] : null;
}
