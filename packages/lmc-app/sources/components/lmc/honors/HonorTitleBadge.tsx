import * as React from 'react';
import { Image, Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import type { HonorTitleStyle } from '@/sync/apiHonors';
import { useHonorAssetUrl } from '@/sync/useMemberHonors';
import { LAUREL_SPRAY } from '@/utils/lmc/leaderboardV3Tokens';
import { resolveSvgFactory, type SvgFactory } from '../christmasSkinArt';
import { customTitleInk, TITLE_PLAQUE_PALETTES, TITLE_SHEEN, type TitlePlaqueInk, type TitlePlaqueKey } from './honorFramePalettes';

type Tone = 'ink' | 'accent' | 'border' | 'from';
/** One stroke of a 24x24 motif: path, fill, stroke, stroke width. */
type Mark = [d: string, fill: Tone | null, stroke?: Tone | null, width?: number];

const SPARK = 'l.8 1.7 1.7.8-1.7.8-.8 1.7-.8-1.7-1.7-.8 1.7-.8Z';

/** Hand-drawn motifs, one per plaque. */
export const TITLE_PLAQUE_MOTIFS: Record<TitlePlaqueKey, Mark[]> = {
    // Red alert: warning triangle.
    banned: [['M12 3L22 20H2Z', 'accent', 'ink', 1.2], ['M12 9V14.5M12 17.3V17.5', null, 'from', 2]],
    // Whale with a spout.
    bigFish: [
        ['M3 13C3 9 7 7 11 7C16 7 19 10 19 14C19 15 20.5 15 21.5 13.5C22 16 21 18.5 18.5 19H9C5.5 19 3 16.5 3 13Z', 'border', 'ink', 1.1],
        ['M4.5 15.5C7 17.8 10.5 18.4 14 18', null, 'from', 1],
        ['M8 12.4V12.6', null, 'ink', 1.8],
        ['M11 6C11 4 9.5 3 8.3 3.6M11 6C11 4 12.5 3 13.7 3.6', null, 'accent', 1.2],
    ],
    // Steamed bun with pleats and a smile.
    bayBun: [
        ['M3 16C3 10 7 6 12 6C17 6 21 10 21 16C21 18 19 19 17 19H7C5 19 3 18 3 16Z', 'from', 'ink', 1.2],
        ['M12 6.5V10M8.5 7.8L10 10.6M15.5 7.8L14 10.6', null, 'border', 1.1],
        ['M7.5 14.4V14.6M16.5 14.4V14.6', null, 'accent', 2.2],
        ['M10.5 15.4Q12 16.8 13.5 15.4', null, 'ink', 1],
        ['M12 2q-1.2 1 0 2.2', null, 'accent', 1],
    ],
    // Mint crystal.
    mint: [
        ['M12 2.5L18 8L12 21.5L6 8Z', 'accent', 'ink', 1.1],
        ['M6 8H18M12 2.5L9.5 8L12 21.5L14.5 8Z', null, 'from', 0.9],
        [`M19.5 14${SPARK}`, 'border'],
    ],
    // Shield that says no.
    apologies: [
        ['M12 2.5L20 5.5V12C20 17 16.5 20.3 12 21.8C7.5 20.3 4 17 4 12V5.5Z', 'border', 'ink', 1.1],
        ['M8.6 8.6L15.4 15.4M15.4 8.6L8.6 15.4', null, 'from', 2],
    ],
    // Applause: an approval seal with clapping sparks.
    correct: [
        ['M12 4.5A7.5 7.5 0 1 1 11.99 4.5Z', 'border', 'ink', 1.1],
        ['M8.5 12.2L11 14.7L15.8 9.6', null, 'from', 2],
        ['M12 .8V2.6M4 4L5.4 5.4M20 4L18.6 5.4M.8 12H2.6M21.4 12H23.2', null, 'accent', 1.3],
    ],
    // Ticket with a clock: next week, promise.
    soon: [
        ['M2.5 7H21.5V10.5A1.5 1.5 0 0 0 21.5 13.5V17H2.5V13.5A1.5 1.5 0 0 0 2.5 10.5Z', 'from', 'ink', 1.1],
        ['M15.5 8V9.6M15.5 11.2V12.8M15.5 14.4V16', null, 'border', 1.1],
        ['M9 8.8A3.2 3.2 0 1 1 8.99 8.8Z', null, 'ink', 1],
        ['M9 10.2V12L10.3 12.8', null, 'accent', 1.2],
    ],
    // Chip with pins and a glowing core.
    deepThink: [
        ['M9.5 4V7M14.5 4V7M9.5 17V20M14.5 17V20M4 9.5H7M4 14.5H7M17 9.5H20M17 14.5H20', null, 'ink', 1.2],
        ['M7 7H17V17H7Z', 'border', 'ink', 1.1],
        ['M10 10H14V14H10Z', 'from'],
        ['M12 11.9V12.1', null, 'accent', 2.2],
    ],
    // Fuel gauge near empty.
    quota: [
        ['M4 16A8 8 0 0 1 20 16', null, 'border', 2.6],
        ['M4 16A8 8 0 0 1 7.2 9.6', null, 'accent', 2.6],
        ['M12 16L7.6 11.4', null, 'ink', 1.5],
        ['M12 15.9V16.1', null, 'ink', 3],
        ['M5 19.5H19', null, 'ink', 1.2],
    ],
    // Coin stack.
    token: [
        ['M5 8V16C5 17.7 8.1 19 12 19S19 17.7 19 16V8Z', 'border', 'ink', 1.1],
        ['M5 12C5 13.7 8.1 15 12 15S19 13.7 19 12', null, 'ink', 1],
        ['M5 8C5 6.3 8.1 5 12 5S19 6.3 19 8S15.9 11 12 11S5 9.7 5 8Z', 'accent', 'ink', 1.1],
        ['M12 6.6V9.4M10.6 8H13.4', null, 'from', 1],
    ],
    // Crescent moon and stars.
    night: [
        ['M15.5 3.5A8.5 8.5 0 1 0 20.5 15.5A6.8 6.8 0 0 1 15.5 3.5Z', 'accent', 'ink', 1.1],
        [`M5 4.5${SPARK}`, 'border'],
        ['M19.5 6.4V6.6', null, 'border', 1.8],
    ],
    // Pixels under a magnifier.
    pixel: [
        ['M4 4H9V9H4Z', 'accent'],
        ['M10 4H15V9H10ZM4 10H9V15H4Z', 'border'],
        ['M10 10H15V15H10Z', 'ink'],
        ['M16.5 13.5A3.5 3.5 0 1 1 16.49 13.5ZM19 19.6L21.6 22.2', 'from', 'ink', 1.4],
    ],
    // Flame.
    fire: [
        ['M12 2.5C13 6 17.5 8 17.5 13.5C17.5 17.5 15 21 12 21C9 21 6.5 17.5 6.5 13.5C6.5 11 8 9.5 9 8C9.5 10 10.5 10.5 11 10C11.5 8 11 5 12 2.5Z', 'accent', 'ink', 1.1],
        ['M12 20C10.3 20 9.3 18.3 9.3 16.5C9.3 14.5 11 13.5 12 11.5C13 13.5 14.7 14.5 14.7 16.5C14.7 18.3 13.7 20 12 20Z', 'from'],
    ],
    // Hard hat.
    builder: [
        ['M5 15C5 10 8 7 12 7C16 7 19 10 19 15Z', 'border', 'ink', 1.1],
        ['M12 5.5V10', null, 'ink', 2.2],
        ['M3 15H21V17.6H3Z', 'accent', 'ink', 1.1],
    ],
    // Prism throwing light: the member's own title.
    custom: [
        ['M12 3L20 10L12 21L4 10Z', 'border', 'ink', 1.1],
        ['M4 10H20M8.5 10L12 3L15.5 10L12 21Z', null, 'from', 0.9],
        ['M2 3.6L4 5.2M22 3.6L20 5.2M12 .6V2', null, 'accent', 1.2],
    ],
    // Star between laurels.
    achievement: [
        ['M4 8C2.5 12 3.5 17 7.5 20.5M20 8C21.5 12 20.5 17 16.5 20.5', null, 'border', 1.4],
        ['M12 5.5l1.9 3.9 4.3.6-3.1 3 .7 4.3L12 15.3 8.2 17.3l.7-4.3-3.1-3 4.3-.6Z', 'accent', 'ink', 0.9],
    ],
    // Rosette with ribbon tails.
    special: [
        ['M8.5 13L6.5 21.5L10 19.5L12 22L14 19.5L17.5 21.5L15.5 13Z', 'accent', 'ink', 0.9],
        ['M12 2.5A6.5 6.5 0 1 1 11.99 2.5Z', 'border', 'ink', 1.1],
        ['M12 8.9V9.1', null, 'from', 3.2],
    ],
    // Rank crest with chevrons.
    tier: [
        ['M5 4H19V13L12 20L5 13Z', 'border', 'ink', 1.1],
        ['M8 8.5L12 12L16 8.5M8 12L12 15.5L16 12', null, 'from', 1.5],
    ],
    plain: [['M6 4H18V20L12 16.5L6 20Z', 'border', 'ink', 1.1]],
};

const SHOP_TITLE_PLAQUES: Record<string, TitlePlaqueKey> = {
    'title:shop_meme_banned': 'banned',
    'title:shop_meme_big_fish': 'bigFish',
    'title:shop_meme_bay_bun': 'bayBun',
    'title:shop_meme_no_heartburn': 'mint',
    'title:shop_meme_apologies': 'apologies',
    'title:shop_prompt_wizard': 'correct',
    'title:shop_meme_soon': 'soon',
    'title:shop_meme_deepthink': 'deepThink',
    'title:shop_meme_quota_reset': 'quota',
    'title:shop_coffee_coder': 'token',
    'title:shop_night_owl': 'night',
    'title:shop_pixel_artisan': 'pixel',
    'title:shop_bug_hunter': 'fire',
    'title:shop_star_voyager': 'builder',
};

/** Which plaque a title wears. Titles this build does not know get the plain ribbon. */
export function titlePlaqueKey(titleId: string | null | undefined): TitlePlaqueKey {
    if (!titleId) return 'plain';
    if (titleId === 'title:member_custom') return 'custom';
    if (titleId.startsWith('title:ach_')) return 'achievement';
    if (titleId.startsWith('title:special')) return 'special';
    if (titleId.startsWith('title:tier_')) return 'tier';
    return SHOP_TITLE_PLAQUES[titleId] ?? 'plain';
}

function motif(h: SvgFactory, key: TitlePlaqueKey, colors: TitlePlaqueInk, size: number, extra: Record<string, unknown> = {}) {
    return h(
        'svg',
        { viewBox: '0 0 24 24', width: size, height: size, ...(Platform.OS === 'web' ? { 'aria-hidden': true, focusable: 'false', style: { display: 'block', flexShrink: 0, ...extra } } : { style: extra }) },
        ...TITLE_PLAQUE_MOTIFS[key].map(([d, fill, stroke, width], index) => h('path', {
            key: index,
            d,
            fill: fill ? colors[fill] : 'none',
            stroke: stroke ? colors[stroke] : 'none',
            strokeWidth: width,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
        })),
    );
}

const SIZES = {
    sm: { height: 22, art: 14, icon: 14, pad: 7, radius: 6, font: { fontSize: 11, lineHeight: 16 } },
    md: { height: 34, art: 22, icon: 18, pad: 12, radius: 11, font: { fontSize: 14, lineHeight: 20 } },
} as const;
const LAUREL_ICON = 20;
/** Room for the glow around hero words: a line-clamped text cuts its own shadow at its box. */
const GLOW_ROOM = 16;

/** The mini icon beside a title. `ready` turns true once the picture is really there to show. */
function useTitleIcon(url: string | null) {
    const unsaved = url && /^(blob:|data:image\/(png|webp|gif|jpeg);base64,)/i.test(url) ? url : null;
    const saved = useHonorAssetUrl(unsaved ? null : url);
    const src = unsaved ?? saved;
    const [shown, setShown] = React.useState<{ src: string; ok: boolean } | null>(null);
    const seen = shown && shown.src === src ? shown : null;
    // The web Image loads again whenever a handler is a new function, so these change only with the picture.
    const onLoad = React.useCallback(() => { if (src) setShown({ src, ok: true }); }, [src]);
    const onError = React.useCallback(() => { if (src) setShown({ src, ok: false }); }, [src]);
    return { src: src && seen?.ok !== false ? src : null, ready: seen?.ok === true, onLoad, onError };
}

const SHIMMER_STYLE_ID = 'yulor-title-shimmer';
/**
 * One slow pass, then a long rest, and only transforms move. On a plaque a bar of light crosses the box. On bare words
 * the light must stay inside the letters: a window slides over them while the brighter copy in it slides back
 * by the same distance, so the copy never leaves its place and nothing is painted again.
 * Gentle motion makes both slower and fainter. With motion off the light is gone and the words keep their ink.
 */
const SHIMMER_CSS = `@keyframes yulorTitleGleam{0%,55%{transform:translateX(-160%) skewX(-20deg)}90%,100%{transform:translateX(420%) skewX(-20deg)}}
@keyframes yulorTitleWindow{0%,55%{transform:translateX(-100%)}90%,100%{transform:translateX(400%)}}
@keyframes yulorTitleCopy{0%,55%{transform:translateX(25%)}90%,100%{transform:translateX(-100%)}}
[data-yulor-title-gleam]{animation:yulorTitleGleam 6.5s ease-in-out infinite}
[data-yulor-title-window]{animation:yulorTitleWindow 6.5s ease-in-out infinite;-webkit-mask-image:linear-gradient(90deg,transparent,#000 35%,#000 65%,transparent);mask-image:linear-gradient(90deg,transparent,#000 35%,#000 65%,transparent)}
[data-yulor-title-copy]{animation:yulorTitleCopy 6.5s ease-in-out infinite}
[data-yulor-title-copy-text]::before{content:attr(data-yulor-title-copy-text)}
html[data-lmc-motion="gentle"] :is([data-yulor-title-gleam],[data-yulor-title-window],[data-yulor-title-copy]){animation-duration:11s}
html[data-lmc-motion="gentle"] :is([data-yulor-title-gleam],[data-yulor-title-window]){opacity:.55}
html[data-lmc-motion="off"] :is([data-yulor-title-gleam],[data-yulor-title-window]){display:none}
html[data-lmc-motion="off"] [data-yulor-title-copy]{animation:none}
@media (prefers-reduced-motion: reduce){[data-yulor-title-gleam],[data-yulor-title-window]{animation:none;display:none}[data-yulor-title-copy]{animation:none}}`;

/** Adds the shimmer's keyframes to the page the first time a shimmering title mounts. */
function useShimmerStyles(on: boolean) {
    React.useEffect(() => {
        if (!on || typeof document === 'undefined' || document.getElementById(SHIMMER_STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = SHIMMER_STYLE_ID;
        style.textContent = SHIMMER_CSS;
        document.head.appendChild(style);
    }, [on]);
}

/**
 * A title as a collectible plaque: its own colors, a hand-drawn motif, and the same motif as a
 * faint watermark. `titleStyle` recolors it (a picked palette stays clean, without the watermark),
 * adds a finish, and puts an uploaded mini icon where the motif was. `testID` names the text, so existing lookups keep reading the title itself.
 */
export const HonorTitleBadge = React.memo(function HonorTitleBadge({ titleId, label, size = 'sm', faded = false, centered = false, wrap = false, variant = 'plaque', titleStyle, forceScheme, testID }: {
    titleId: string | null | undefined;
    label: string;
    size?: keyof typeof SIZES;
    /** A placeholder, such as an empty custom title. */
    faded?: boolean;
    /** Sits in the middle of a preview well, not at the start of a text column. */
    centered?: boolean;
    /** Lets a long title take a second line where the plaque is the whole preview. */
    wrap?: boolean;
    /** `laurel` is the hero of a profile: glowing words between two olive sprays, without a box. */
    variant?: 'plaque' | 'laurel';
    titleStyle?: HonorTitleStyle | null;
    /** Draws the title for this theme whatever the page's own is, for side-by-side previews. */
    forceScheme?: 'light' | 'dark';
    testID?: string;
}) {
    const { theme } = useUnistyles();
    const scheme = forceScheme ?? (theme.dark ? 'dark' : 'light');
    const key = titlePlaqueKey(titleId);
    const dyed = customTitleInk(titleStyle?.palette, scheme);
    const colors = dyed ?? TITLE_PLAQUE_PALETTES[key][scheme];
    const effect = titleStyle?.effect ?? 'none';
    const sheen = TITLE_SHEEN[scheme];
    const box = SIZES[size];
    const h = resolveSvgFactory();
    const web = Platform.OS === 'web';
    const shimmer = web && effect === 'shimmer';
    useShimmerStyles(shimmer);
    const icon = useTitleIcon(titleStyle?.iconUrl ?? null);
    const iconSide = titleStyle?.iconUrl && titleStyle.iconPosition === 'right' ? 'right' : 'left';
    // The motif holds the icon's place until the picture is in, and keeps it if that never comes.
    const iconSlot = (side: 'left' | 'right', edge: number) => (titleStyle?.iconUrl && side === iconSide ? (
        <View
            testID={testID ? `${testID}-icon` : undefined}
            {...(web ? ({ dataSet: { yulorTitleIcon: side } } as object) : null)}
            pointerEvents="none"
            style={{ width: edge, height: edge, flexShrink: 0, alignItems: 'center', justifyContent: 'center' }}
        >
            {h && !icon.ready ? motif(h, key, colors, edge) : null}
            {icon.src ? (
                <Image
                    source={{ uri: icon.src }}
                    onLoad={icon.onLoad}
                    onError={icon.onError}
                    resizeMode="contain"
                    accessibilityIgnoresInvertColors
                    style={{ position: 'absolute', left: 0, top: 0, width: edge, height: edge, opacity: icon.ready ? 1 : 0 }}
                />
            ) : null}
        </View>
    ) : null);
    if (variant === 'laurel') {
        const large = size === 'md';
        const spray = (side: 'left' | 'right') => (h ? h(
            'svg',
            {
                key: side,
                viewBox: `0 0 ${LAUREL_SPRAY.width} ${LAUREL_SPRAY.height}`,
                width: large ? 18 : 14,
                height: large ? 36 : 28,
                'data-yulor-laurel': side,
                ...(web
                    ? { 'aria-hidden': true, focusable: 'false', style: { display: 'block', flexShrink: 0, transform: side === 'right' ? 'scaleX(-1)' : undefined, filter: `drop-shadow(0 0 4px color-mix(in srgb, ${colors.accent} 55%, transparent))` } }
                    : { style: { transform: [{ scaleX: side === 'right' ? -1 : 1 }] } }),
            },
            h('path', { key: 'stem', d: LAUREL_SPRAY.stem, fill: 'none', stroke: colors.accent, strokeWidth: 1.2, strokeLinecap: 'round' }),
            h('path', { key: 'leaves', d: LAUREL_SPRAY.leaves, fill: colors.accent }),
        ) : null);
        const glow = (inner: number, outer: number) => `0 0 6px color-mix(in srgb, ${colors.accent} ${inner}%, transparent), 0 0 18px color-mix(in srgb, ${colors.accent} ${outer}%, transparent)`;
        const words = !web
            ? { textShadowColor: colors.accent, textShadowRadius: 8, textShadowOffset: { width: 0, height: 0 } }
            : shimmer
                ? { textShadow: `0 0 10px color-mix(in srgb, ${colors.accent} 45%, transparent)` }
                : effect === 'metallic'
                    ? { textShadow: `0 -1px 0 ${sheen.shade}, 0 1px 0 ${sheen.rim}, 0 0 14px color-mix(in srgb, ${colors.accent} 35%, transparent)` }
                    : effect === 'soft_glow'
                        ? { textShadow: `${scheme === 'dark' ? glow(65, 50) : glow(42, 30)}, 0 0 26px color-mix(in srgb, ${colors.accent} ${scheme === 'dark' ? 42 : 24}%, transparent)` }
                        : { textShadow: glow(60, 45) };
        const font = {
            ...(large ? { fontSize: 18, lineHeight: 26 } : { fontSize: 15, lineHeight: 22 }),
            textAlign: 'center',
            letterSpacing: 0.5,
            ...Typography.default('semiBold'),
        } as const;
        const title = (
            <Text
                testID={testID}
                numberOfLines={2}
                {...(shimmer ? ({ dataSet: { yulorTitleInk: '' } } as object) : null)}
                style={{
                    ...font,
                    flexShrink: 1,
                    color: colors.ink,
                    ...(web ? { padding: GLOW_ROOM, margin: -GLOW_ROOM } : null),
                    // Inside its wrapper the text is wider than its parent by that room.
                    ...(shimmer ? { maxWidth: 'none' as unknown as number } : null),
                    ...(words as object),
                }}
            >
                {label}
            </Text>
        );
        return (
            <View
                testID={testID ? `${testID}-laurel` : undefined}
                {...(web ? ({ dataSet: { yulorTitleLaurel: key, yulorTitleEffect: effect } } as object) : null)}
                style={{ alignSelf: 'center', maxWidth: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: large ? 10 : 8 }}
            >
                {spray('left')}
                {iconSlot('left', LAUREL_ICON)}
                {shimmer ? (
                    <View style={{ position: 'relative', flexShrink: 1, minWidth: 0 }}>
                        {title}
                        <View pointerEvents="none" style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, overflow: 'hidden' }}>
                            <View {...({ dataSet: { yulorTitleWindow: '' }, 'aria-hidden': true } as object)} style={{ position: 'absolute', top: 0, bottom: 0, left: 0, width: '25%', overflow: 'hidden' }}>
                                <View {...({ dataSet: { yulorTitleCopy: '' } } as object)} style={{ width: '400%' }}>
                                    {/* A pixel of slack on each side: a width rounded down must not break the line elsewhere. */}
                                    <Text numberOfLines={2} {...({ dataSet: { yulorTitleCopyText: label } } as object)} style={{ ...font, color: colors.accent, marginHorizontal: -1, maxWidth: 'none' as unknown as number }} />
                                </View>
                            </View>
                        </View>
                    </View>
                ) : title}
                {iconSlot('right', LAUREL_ICON)}
                {spray('right')}
            </View>
        );
    }
    const rimmed = size === 'md' && (key === 'custom' || key === 'achievement' || key === 'banned');
    const shadows = [
        effect === 'metallic' ? `inset 0 1px 0 ${sheen.rim}, inset 0 -1px 0 ${sheen.shade}, inset 0 0 0 1px color-mix(in srgb, ${colors.accent} 45%, transparent)` : null,
        effect === 'soft_glow' ? `0 0 ${size === 'sm' ? 7 : 12}px color-mix(in srgb, ${colors.accent} 42%, transparent)` : null,
        rimmed && effect !== 'metallic' ? `inset 0 0 0 1px ${colors.accent}` : null,
    ].filter(Boolean).join(', ');
    return (
        <View
            testID={testID ? `${testID}-plaque` : undefined}
            {...(web ? ({ dataSet: { yulorTitlePlaque: key, yulorTitleEffect: effect } } as object) : null)}
            style={{
                alignSelf: centered ? 'center' : 'flex-start',
                maxWidth: '100%',
                minHeight: box.height,
                flexDirection: 'row',
                alignItems: 'center',
                gap: size === 'sm' ? 5 : 7,
                // The side with the picture sits closer to the rim than the side that ends in words.
                paddingLeft: iconSide === 'left' ? box.pad - 2 : box.pad + 1,
                paddingRight: iconSide === 'left' ? box.pad + 4 : box.pad - 1,
                paddingVertical: wrap ? 5 : 0,
                borderRadius: box.radius,
                borderWidth: 1,
                borderStyle: key === 'soon' ? 'dashed' : 'solid',
                borderColor: colors.border,
                backgroundColor: colors.from,
                overflow: 'hidden',
                ...(web ? ({
                    backgroundImage: `linear-gradient(120deg, ${colors.from}, ${colors.to})`,
                    boxShadow: shadows || undefined,
                } as object) : null),
            }}
        >
            {h && !dyed && !icon.ready ? (
                <View pointerEvents="none" style={{ position: 'absolute', right: -box.art * 0.35, top: (box.height - box.art * 2.1) / 2, opacity: size === 'sm' ? 0.1 : 0.16 }}>
                    {motif(h, key, colors, box.art * 2.1)}
                </View>
            ) : null}
            {shimmer ? (
                <View
                    pointerEvents="none"
                    {...({ dataSet: { yulorTitleGleam: '' } } as object)}
                    style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: '30%', ...({ backgroundImage: `linear-gradient(90deg, transparent, ${sheen.gleam}, transparent)` } as object) }}
                />
            ) : null}
            {h && !titleStyle?.iconUrl ? motif(h, key, colors, box.art) : null}
            {iconSlot('left', box.icon)}
            <Text testID={testID} numberOfLines={wrap ? 2 : 1} style={{ ...box.font, color: colors.ink, flexShrink: 1, opacity: faded ? 0.6 : 1, ...Typography.default('semiBold') }}>{label}</Text>
            {iconSlot('right', box.icon)}
        </View>
    );
});
