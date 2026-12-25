import * as React from 'react';
import { Image, Platform, View, type ViewStyle } from 'react-native';
import { resolveHonorBadgeAsset, type BundledImageAsset } from './honorIllustratedAssets';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import type { AchievementMetal, SpecialMedalIcon, SpecialMedalStyle } from '@/sync/apiHonors';
import { resolveSvgFactory } from '../christmasSkinArt';
import { ACHIEVEMENT_METAL_PALETTES, MEDAL_METALS, RARE_BADGE_TOKENS, SPECIAL_MEDAL_PALETTES } from './honorFramePalettes';

export interface HonorMedalLook {
    /** The badge itself; one with bundled enamel artwork is drawn from it. */
    id?: string;
    icon: SpecialMedalIcon;
    metal?: AchievementMetal;
    style?: SpecialMedalStyle;
    /** Achievement category; picks the silhouette when there is no special style. */
    category?: string;
}

export type MedalSilhouette = 'hexagon' | 'shield' | 'cog' | 'sunburst' | 'compass' | 'wingShield' | 'rosette' | 'disc' | 'gem' | 'laurel';

const CX = 24;
const CY = 22;
const n2 = (value: number) => Math.round(value * 100) / 100;

function ring(points: number, outer: number, inner: number, turn: number, scale: number): string {
    const steps = inner === outer ? points : points * 2;
    return `M${Array.from({ length: steps }, (_, i) => {
        const radius = (inner === outer || i % 2 === 0 ? outer : inner) * scale;
        const angle = ((turn + (360 * i) / steps) * Math.PI) / 180;
        return `${n2(CX + radius * Math.cos(angle))} ${n2(CY + radius * Math.sin(angle))}`;
    }).join('L')}Z`;
}

const circle = (radius: number, scale: number) => {
    const r = n2(radius * scale);
    return `M${CX} ${n2(CY - r)}A${r} ${r} 0 1 1 ${n2(CX - 0.01)} ${n2(CY - r)}Z`;
};

function shield(scale: number): string {
    const p = (x: number, y: number) => `${n2(CX + (x - CX) * scale)} ${n2(CY + (y - CY) * scale)}`;
    return `M${p(24, 3)}L${p(40, 8)}V${n2(CY + (21 - CY) * scale)}C${p(40, 31)} ${p(33, 38)} ${p(24, 41)}C${p(15, 38)} ${p(8, 31)} ${p(8, 21)}V${n2(CY + (8 - CY) * scale)}Z`;
}

/** Outline of a silhouette, scaled about the medal's centre. Each one reads differently at a glance. */
export function medalOutline(shape: MedalSilhouette, scale = 1): string {
    switch (shape) {
        case 'hexagon': return ring(6, 20, 20, 30, scale);
        case 'shield': case 'wingShield': return shield(scale);
        case 'cog': return ring(10, 20, 16.6, 0, scale);
        case 'sunburst': return ring(8, 21, 14.5, 22.5, scale);
        case 'compass': return ring(4, 21.5, 12, 270, scale);
        case 'rosette': return ring(14, 20, 17.4, 0, scale);
        case 'gem': return ring(8, 20, 20, 22.5, scale);
        case 'laurel': return circle(15.5, scale);
        default: return circle(19.5, scale);
    }
}

const STYLE_SHAPES: Record<SpecialMedalStyle, MedalSilhouette> = {
    obsidian_gold: 'compass',
    azure_gold: 'wingShield',
    crimson_gold: 'rosette',
    emerald_jade: 'disc',
    amethyst_prism: 'gem',
    champagne_gold: 'laurel',
};
const CATEGORY_SHAPES: Record<string, MedalSilhouette> = { usage: 'hexagon', knowledge: 'shield', ecosystem: 'cog', prestige: 'sunburst' };

export function medalSilhouette(look: Pick<HonorMedalLook, 'style' | 'category'>): MedalSilhouette {
    if (look.style) return STYLE_SHAPES[look.style] ?? 'disc';
    return CATEGORY_SHAPES[look.category ?? ''] ?? 'disc';
}

const WINGS = 'M9 12L1 8L3 14L0 15L4 20L2 22L8.5 25ZM39 12L47 8L45 14L48 15L44 20L46 22L39.5 25Z';
const LAURELS = 'M9 10C3 16 3 28 10 35M6.5 15L2.5 13.5M5.2 21L1 21M6 27L2.2 29M39 10C45 16 45 28 38 35M41.5 15L45.5 13.5M42.8 21L47 21M42 27L45.8 29';
const RIBBONS = ['M15 31L10 46.5L16.5 43L20 47.5L25 34Z', 'M33 31L38 46.5L31.5 43L28 47.5L23 34Z'];
const GLINT = 'M38 3l1.3 2.9 2.9 1.3-2.9 1.3L38 11.4l-1.3-2.9-2.9-1.3 2.9-1.3Z';

/** Unearned enamel: the same relief without its color, as if only engraved. No padlock. */
const ENGRAVED = Platform.OS === 'web' ? { opacity: 0.45, filter: 'grayscale(1) contrast(0.92) brightness(0.8)' } : { opacity: 0.38 };

/** A badge as the site knows it: its enamel artwork when it is bundled, otherwise the sculpted medal. */
export const HonorMedalArt = React.memo(function HonorMedalArt(props: HonorMedalArtProps) {
    const asset = resolveHonorBadgeAsset(props.look.id);
    const [failed, setFailed] = React.useState<BundledImageAsset | null>(null);
    if (!asset || failed === asset) return <SculptedMedal {...props} />;
    const { look, size = 36, locked = false, testID } = props;
    return (
        <View
            testID={testID}
            {...(Platform.OS === 'web' ? { dataSet: { yulorMedal: 'enamel', yulorMedalId: look.id, ...(locked ? { yulorMedalLocked: 'true' } : null) } } : null)}
            style={[
                { width: size, height: size, flexShrink: 0 },
                locked ? (ENGRAVED as ViewStyle) : size >= 32 && Platform.OS === 'web' ? ({ filter: 'drop-shadow(0 2px 4px rgba(0, 0, 0, 0.28))' } as ViewStyle) : null,
            ]}
        >
            <Image source={asset as never} resizeMode="contain" accessibilityIgnoresInvertColors onError={() => setFailed(asset)} style={{ width: size, height: size }} />
        </View>
    );
});

interface HonorMedalArtProps {
    look: HonorMedalLook;
    size?: number;
    locked?: boolean;
    isRare?: boolean;
    testID?: string;
}

/**
 * A sculpted medal: ribbon tails, a metal body in the badge's own silhouette, an inset face, a
 * specular arc and, for rare badges, a gold glint. Small sizes drop the ribbons and keep the shape.
 */
const SculptedMedal = React.memo(function SculptedMedal({ look, size = 36, locked = false, isRare = false, testID }: HonorMedalArtProps) {
    const { theme } = useUnistyles();
    const gradient = `medal-${React.useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const scheme = theme.dark ? 'dark' : 'light';
    const metal = MEDAL_METALS[look.style ?? look.metal ?? 'bronze'];
    const face = look.style ? SPECIAL_MEDAL_PALETTES[look.style][scheme] : ACHIEVEMENT_METAL_PALETTES[look.metal ?? 'bronze'][scheme];
    const shape = medalSilhouette(look);
    const detailed = size >= 24;
    const h = resolveSvgFactory();
    // Small medals are cropped to the body, which is centred two units above the canvas centre.
    const viewBox = detailed ? '0 0 48 48' : '2 0 44 44';
    return (
        <View testID={testID} style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center', flexShrink: 0, opacity: locked ? 0.6 : 1 }}>
            {h ? h(
                'svg',
                {
                    viewBox,
                    width: size,
                    height: size,
                    'data-yulor-medal': shape,
                    ...(Platform.OS === 'web' ? { 'aria-hidden': true, focusable: 'false', style: { position: 'absolute', left: 0, top: 0, display: 'block', overflow: 'visible' } } : { style: { position: 'absolute', left: 0, top: 0 } }),
                },
                h('defs', { key: 'defs' },
                    h('linearGradient', { id: gradient, x1: '0', y1: '0', x2: '1', y2: '1' },
                        h('stop', { offset: '0%', stopColor: metal.hi }),
                        h('stop', { offset: '50%', stopColor: metal.mid }),
                        h('stop', { offset: '100%', stopColor: metal.lo }),
                    ),
                ),
                detailed ? h('path', { key: 'ribbon-a', 'data-part': 'ribbon-a', d: RIBBONS[0], fill: metal.ribbonA, stroke: metal.rim, strokeWidth: 0.6, strokeLinejoin: 'round' }) : null,
                detailed ? h('path', { key: 'ribbon-b', 'data-part': 'ribbon-b', d: RIBBONS[1], fill: metal.ribbonB, stroke: metal.rim, strokeWidth: 0.6, strokeLinejoin: 'round' }) : null,
                shape === 'wingShield' ? h('path', { key: 'wings', 'data-part': 'wings', d: WINGS, fill: `url(#${gradient})`, stroke: metal.rim, strokeWidth: 0.8, strokeLinejoin: 'round' }) : null,
                shape === 'laurel' ? h('path', { key: 'laurels', 'data-part': 'laurels', d: LAURELS, fill: 'none', stroke: metal.mid, strokeWidth: 2.2, strokeLinecap: 'round' }) : null,
                h('path', { key: 'body', 'data-part': 'body', d: medalOutline(shape), fill: `url(#${gradient})`, stroke: metal.rim, strokeWidth: 1.2, strokeLinejoin: 'round' }),
                shape === 'disc' ? h('path', { key: 'groove', 'data-part': 'groove', d: circle(16.4, 1), fill: 'none', stroke: metal.hi, strokeWidth: 0.9, strokeDasharray: '1.4 2.2', opacity: 0.9 }) : null,
                h('path', { key: 'face', 'data-part': 'face', d: medalOutline(shape, shape === 'compass' || shape === 'sunburst' ? 0.6 : 0.7), fill: face.bg, stroke: metal.lo, strokeWidth: 0.9, strokeLinejoin: 'round' }),
                detailed && shape === 'gem' ? h('path', { key: 'facets', 'data-part': 'facets', d: `${medalOutline('gem', 0.85)}M24 2V8M24 36V42M4 22H10M38 22H44`, fill: 'none', stroke: metal.hi, strokeWidth: 0.7, opacity: 0.8 }) : null,
                h('path', { key: 'specular', 'data-part': 'specular', d: 'M9.5 15.5A16 16 0 0 1 19 7', fill: 'none', stroke: metal.hi, strokeWidth: 1.6, strokeLinecap: 'round', opacity: 0.9 }),
                isRare && !locked ? h('path', { key: 'glint', 'data-part': 'glint', d: GLINT, fill: RARE_BADGE_TOKENS[scheme].rim, stroke: metal.hi, strokeWidth: 0.5 }) : null,
            ) : null}
            <View style={detailed ? { marginTop: -Math.round(size / 12) } : null}>
                <Ionicons name={locked ? 'lock-closed' : look.icon} size={Math.round(size * (detailed ? 0.34 : 0.48))} color={face.ink} />
            </View>
        </View>
    );
});
