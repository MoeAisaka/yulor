import * as React from 'react';
import { Image, Platform, View, type StyleProp, type ViewStyle } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import {
    DEFAULT_BUBBLE_SCRIM,
    MAX_BUBBLE_SCRIM,
    MIN_BUBBLE_SCRIM,
    isShopBubbleId,
    type BubbleAccentTint,
    type ShopBubbleId,
} from '@/sync/apiHonors';
import { useCustomShopCosmetic, useHonorAssetUrl } from '@/sync/useMemberHonors';
import { resolveUserMessageBubbleBaseTheme, type PersonalizationAccentKey } from '@/utils/userMessageBubbleColor';
import { resolveSvgFactory, type SvgFactory } from '../christmasSkinArt';
import { BUBBLE_THEME_PALETTES, BUBBLE_TINT_PALETTES, type BubbleThemeInk } from './honorFramePalettes';

/** A community bubble as the honor store resolves it for one sender. */
export interface BubbleLook {
    bubbleId: string;
    assetUrl?: string | null;
    stickerAssetUrl?: string | null;
    tint?: BubbleAccentTint | null;
    scrim?: number | null;
}

/** Unsaved artwork and settings, so a studio previews exactly what members will see. */
export interface BubblePreviewOverride {
    assetUrl?: string | null;
    stickerUrl?: string | null;
    tint?: BubbleAccentTint | null;
    scrim?: number | null;
}

export function clampBubbleScrim(value: number | null | undefined): number {
    return typeof value === 'number' && Number.isFinite(value) ? Math.max(MIN_BUBBLE_SCRIM, Math.min(MAX_BUBBLE_SCRIM, value)) : DEFAULT_BUBBLE_SCRIM;
}

export type BubbleMode = 'skin' | 'image' | 'base';

/** Which of the three looks a bubble takes: a built-in shop skin, uploaded artwork, or a free base theme. */
export function bubbleMode(bubble: BubbleLook | null | undefined, previewOverride?: BubblePreviewOverride | null): BubbleMode {
    if (previewOverride) return 'image';
    if (!bubble) return 'base';
    return isShopBubbleId(bubble.bubbleId) ? 'skin' : 'image';
}

interface Prose { text: string | null; accent: string | null; tint: string | null; divider: string | null }

/** One small corner drawing per skin, in a 24x24 box. */
const ORNAMENTS: Record<ShopBubbleId, (h: SvgFactory, c: BubbleThemeInk) => Array<React.ReactElement | null>> = {
    'bubble:shop_aurora_glass': (h, c) => [
        h('path', { key: 'a', d: 'M1 9C6 3 12 12 23 5', fill: 'none', stroke: c.ornamentA, strokeWidth: 1.8, strokeLinecap: 'round' }),
        h('path', { key: 'b', d: 'M3 15C9 9 14 18 23 11', fill: 'none', stroke: c.ornamentB, strokeWidth: 1.4, strokeLinecap: 'round' }),
        h('circle', { key: 'c', cx: 19, cy: 18, r: 1.2, fill: c.ornamentA }),
    ],
    'bubble:shop_sakura_ink': (h, c) => [
        ...[0, 72, 144, 216, 288].map((angle) => h('ellipse', { key: angle, cx: 14, cy: 6.4, rx: 2.4, ry: 3.6, fill: c.ornamentA, transform: `rotate(${angle} 14 11)` })),
        h('circle', { key: 'core', cx: 14, cy: 11, r: 1.4, fill: c.ornamentB }),
        h('path', { key: 'twig', d: 'M2 22C6 19 9 17 12.5 13', fill: 'none', stroke: c.ornamentB, strokeWidth: 1.2, strokeLinecap: 'round' }),
    ],
    'bubble:shop_cyber_grid': (h, c) => [
        h('path', { key: 'grid', d: 'M4 4H22M4 10H22M4 16H22M10 2V20M16 2V20', fill: 'none', stroke: c.ornamentA, strokeWidth: 0.9 }),
        h('path', { key: 'corner', d: 'M22 2V8M22 2H16', fill: 'none', stroke: c.ornamentB, strokeWidth: 1.8, strokeLinecap: 'round' }),
        h('rect', { key: 'node', x: 14.5, y: 8.5, width: 3, height: 3, fill: c.ornamentB }),
    ],
    'bubble:shop_matcha_cream': (h, c) => [
        h('path', { key: 'leaf', d: 'M5 19C5 10 11 4 21 3C20 13 14 19 5 19Z', fill: c.ornamentA }),
        h('path', { key: 'vein', d: 'M5 19C10 14 14 10 19 5', fill: 'none', stroke: c.ornamentB, strokeWidth: 1, strokeLinecap: 'round' }),
        h('circle', { key: 'dot', cx: 5, cy: 6, r: 1.6, fill: c.ornamentB }),
    ],
    'bubble:shop_sunset_retro': (h, c) => [
        h('path', { key: 'sun', d: 'M3 16A9 9 0 0 1 21 16Z', fill: c.ornamentA }),
        h('path', { key: 'rays', d: 'M2 19H22M5 22H19', fill: 'none', stroke: c.ornamentB, strokeWidth: 1.4, strokeLinecap: 'round' }),
        h('path', { key: 'cut', d: 'M5.5 12.5H18.5', fill: 'none', stroke: c.bg, strokeWidth: 1.1 }),
    ],
    'bubble:shop_obsidian_gold': (h, c) => [
        h('path', { key: 'gem', d: 'M13 2L21 9L13 21L5 9Z', fill: c.ornamentB, stroke: c.ornamentA, strokeWidth: 1.2, strokeLinejoin: 'round' }),
        h('path', { key: 'facet', d: 'M5 9H21M10 9L13 2L16 9L13 21Z', fill: 'none', stroke: c.ornamentA, strokeWidth: 0.9 }),
    ],
};

/**
 * The surface of a user message bubble. One place decides between a built-in shop skin, uploaded
 * artwork under a readability scrim, and the free base themes, and hands the Markdown inside
 * colors that stay readable on whichever it drew.
 */
export const UserMessageBubbleShell = React.memo(function UserMessageBubbleShell({ bubble, baseTheme, accent, previewOverride, compact = false, forceScheme, style, dataSet, testID, children }: {
    /** The sender's equipped community bubble; null draws the base theme. */
    bubble?: BubbleLook | null;
    /** A free base theme id (`userMessageBubbleColor`). */
    baseTheme?: unknown;
    accent?: PersonalizationAccentKey;
    previewOverride?: BubblePreviewOverride | null;
    /** A small sample: tighter padding and no shadow. */
    compact?: boolean;
    /** Draws one theme whatever the app is in, for a side-by-side light and dark preview. */
    forceScheme?: 'light' | 'dark';
    style?: StyleProp<ViewStyle>;
    dataSet?: Record<string, string>;
    testID?: string;
    children?: React.ReactNode;
}) {
    const { theme } = useUnistyles();
    const dark = forceScheme ? forceScheme === 'dark' : Boolean(theme.dark);
    const scheme = dark ? 'dark' : 'light';
    const web = Platform.OS === 'web';
    const mode = bubbleMode(bubble, previewOverride);
    // A shop upload is described by its shop item when the sender's record carries no artwork.
    const item = useCustomShopCosmetic(mode === 'image' && !previewOverride && !bubble?.assetUrl && !bubble?.stickerAssetUrl ? bubble?.bubbleId : null);
    const background = useHonorAssetUrl(previewOverride ? null : bubble?.assetUrl ?? item?.assetUrl);
    const sticker = useHonorAssetUrl(previewOverride ? null : bubble?.stickerAssetUrl ?? item?.stickerAssetUrl);
    const backgroundSrc = previewOverride ? previewOverride.assetUrl ?? null : background;
    const stickerSrc = previewOverride ? previewOverride.stickerUrl ?? null : sticker;
    const [failed, setFailed] = React.useState<{ background?: string; sticker?: string }>({});
    const ref = React.useRef<View>(null);

    let surface: ViewStyle & Record<string, unknown>;
    let prose: Prose;
    let layers: React.ReactNode = null;
    let look: string = mode;

    if (mode === 'skin') {
        const colors = BUBBLE_THEME_PALETTES[bubble!.bubbleId as ShopBubbleId][scheme];
        const h = resolveSvgFactory();
        surface = { backgroundColor: colors.bg, borderColor: colors.border, ...(web ? { backgroundImage: colors.gradient, boxShadow: compact ? undefined : colors.webShadow } : null) };
        prose = { text: colors.proseText, accent: colors.proseAccent, tint: colors.proseCodeBg, divider: colors.proseDivider };
        look = bubble!.bubbleId;
        layers = h ? (
            <View pointerEvents="none" style={{ position: 'absolute', top: -3, right: -3, opacity: dark ? 0.36 : 0.42 }}>
                {h('svg', { viewBox: '0 0 24 24', width: compact ? 16 : 22, height: compact ? 16 : 22, ...(web ? { 'aria-hidden': true, focusable: 'false', style: { display: 'block' } } : {}) }, ...ORNAMENTS[bubble!.bubbleId as ShopBubbleId](h, colors))}
            </View>
        ) : null;
    } else if (mode === 'image') {
        const tintKey = previewOverride?.tint ?? bubble?.tint ?? item?.bubbleTint ?? 'auto';
        const colors = (BUBBLE_TINT_PALETTES[tintKey] ?? BUBBLE_TINT_PALETTES.auto)[scheme];
        const scrim = clampBubbleScrim(previewOverride?.scrim ?? bubble?.scrim ?? item?.bubbleScrim);
        const showBackground = backgroundSrc && failed.background !== backgroundSrc;
        const showSticker = stickerSrc && failed.sticker !== stickerSrc;
        const fill = { position: 'absolute' as const, top: 0, right: 0, bottom: 0, left: 0 };
        // Without artwork the scrim color alone is the surface, so text never sits on nothing.
        surface = { backgroundColor: `rgb(${colors.scrimRgb})`, borderColor: colors.border };
        prose = { text: colors.proseText, accent: colors.proseAccent, tint: colors.proseCodeBg, divider: colors.proseDivider };
        // A corner badge: tucked into the rounded corner, so it decorates without sitting on the first line.
        const stickerSize = compact ? 16 : 24;
        layers = (
            <>
                {showBackground ? <Image source={{ uri: backgroundSrc }} resizeMode="cover" onError={() => setFailed((prev) => ({ ...prev, background: backgroundSrc }))} accessibilityIgnoresInvertColors style={{ ...fill, width: '100%', height: '100%' }} /> : null}
                {showBackground ? <View testID={testID ? `${testID}-scrim` : undefined} pointerEvents="none" style={{ ...fill, backgroundColor: `rgba(${colors.scrimRgb}, ${scrim})` }} /> : null}
                {showSticker ? (
                    <View pointerEvents="none" style={{ position: 'absolute', top: -Math.round(stickerSize / 5), right: -Math.round(stickerSize / 5), width: stickerSize, height: stickerSize, opacity: 0.92 }}>
                        <Image source={{ uri: stickerSrc }} resizeMode="contain" onError={() => setFailed((prev) => ({ ...prev, sticker: stickerSrc }))} style={{ width: stickerSize, height: stickerSize }} />
                    </View>
                ) : null}
            </>
        );
    } else {
        const base = resolveUserMessageBubbleBaseTheme(baseTheme, dark, { accent });
        look = base.id;
        surface = {
            backgroundColor: base.background,
            borderColor: base.border,
            ...(base.borderRadius !== null ? { borderRadius: base.borderRadius } : null),
            ...(base.kind === 'terminal' && base.accentBarColor ? { borderLeftWidth: 3, borderLeftColor: base.accentBarColor } : null),
            ...(web ? {
                ...(base.gradient ? { backgroundImage: base.gradient } : null),
                ...(base.webShadow && !compact ? { boxShadow: base.webShadow } : null),
                ...(base.backdropBlurPx ? { backdropFilter: `blur(${base.backdropBlurPx}px)`, WebkitBackdropFilter: `blur(${base.backdropBlurPx}px)` } : null),
            } : null),
        };
        prose = { text: base.proseText, accent: base.proseAccent, tint: base.proseCodeBg, divider: base.proseDivider };
        layers = base.kind === 'paper' && base.accentBarColor
            ? <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 3, backgroundColor: base.accentBarColor, opacity: 0.7 }} />
            : null;
    }

    // Markdown reads these four; a style object cannot carry custom properties everywhere, so they are set on the node.
    const proseKey = `${prose.text}|${prose.accent}|${prose.tint}|${prose.divider}`;
    React.useLayoutEffect(() => {
        if (!web) return;
        const node = ref.current as unknown as { style?: { setProperty?: (name: string, value: string) => void; removeProperty?: (name: string) => void } } | null;
        if (!node?.style?.setProperty) return;
        for (const [name, value] of [['--lmc-prose-text', prose.text], ['--lmc-prose-accent', prose.accent], ['--lmc-prose-tint', prose.tint], ['--lmc-prose-divider', prose.divider]] as const) {
            if (value) node.style.setProperty(name, value);
            else node.style.removeProperty?.(name);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [proseKey, web]);

    return (
        <View
            ref={ref}
            testID={testID}
            {...(web ? { dataSet: { ...dataSet, yulorBubble: look } } : {})}
            style={[style, surface as ViewStyle, compact ? { paddingHorizontal: 10, paddingVertical: 6 } : null]}
        >
            {layers}
            {children}
        </View>
    );
});
