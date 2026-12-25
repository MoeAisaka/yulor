import * as React from 'react';
import { Platform, View, type ViewStyle } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import type { AchievementMetal, SpecialMedalIcon, SpecialMedalStyle } from '@/sync/apiHonors';
import { ACHIEVEMENT_METAL_PALETTES, BADGE_CASE_TOKENS, RARE_BADGE_TOKENS, SPECIAL_MEDAL_PALETTES, type MedalInk } from './honorFramePalettes';
import { honorCopy } from './honorCopy';
import { HonorMedalArt } from './HonorMedalArt';

export interface HonorBadgeLook {
    /** The badge itself, for its bundled enamel artwork. */
    id?: string;
    icon: SpecialMedalIcon;
    metal?: AchievementMetal;
    style?: SpecialMedalStyle;
    /** Achievement category; picks the medal's silhouette. */
    category?: string;
}

export function honorBadgeInk(look: HonorBadgeLook, dark: boolean): MedalInk {
    const scheme = dark ? 'dark' : 'light';
    if (look.style) return SPECIAL_MEDAL_PALETTES[look.style][scheme];
    return ACHIEVEMENT_METAL_PALETTES[look.metal ?? 'bronze'][scheme];
}

/** The compact badge that may sit beside a name. */
export const HonorBadgePill = React.memo(function HonorBadgePill({ look, label, isRare = false, testID = 'honor-badge-pill' }: {
    look: HonorBadgeLook;
    label: string;
    isRare?: boolean;
    testID?: string;
}) {
    const { theme } = useUnistyles();
    const ink = honorBadgeInk(look, Boolean(theme.dark));
    const rare = RARE_BADGE_TOKENS[theme.dark ? 'dark' : 'light'];
    return (
        <View
            testID={testID}
            accessibilityLabel={label}
            style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 4,
                height: 22,
                paddingLeft: 3,
                paddingRight: 8,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: isRare ? rare.rim : ink.border,
                backgroundColor: ink.bg,
                flexShrink: 1,
                minWidth: 0,
            }}
        >
            <HonorMedalArt look={look} size={16} isRare={isRare} />
            <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: ink.ink, flexShrink: 1, ...Typography.default('semiBold') }}>
                {label}
            </Text>
        </View>
    );
});

/**
 * A recessed square well with one badge in it, as in a display case. `tag` sits on the lower rim,
 * outside the artwork's own area; a rare badge lights the rim gold.
 */
export function BadgeCase({ look, art, locked = false, isRare = false, tag, testID }: {
    look: HonorBadgeLook;
    /** Badge size; the well adds its own margin and never grows past it. */
    art: number;
    locked?: boolean;
    isRare?: boolean;
    tag?: string | null;
    testID?: string;
}) {
    const { theme } = useUnistyles();
    const scheme = theme.dark ? 'dark' : 'light';
    const ink = honorBadgeInk(look, Boolean(theme.dark));
    const rare = RARE_BADGE_TOKENS[scheme];
    const well = BADGE_CASE_TOKENS[scheme];
    const glow = isRare && !locked;
    return (
        <View
            testID={testID}
            style={{
                width: '100%',
                maxWidth: Math.round(art * 1.42),
                aspectRatio: 1,
                alignSelf: 'center',
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: 14,
                borderWidth: 1,
                borderColor: glow ? rare.rim : well.rim,
                backgroundColor: well.bg,
                ...(Platform.OS === 'web' ? ({ boxShadow: glow ? `${well.inset}, 0 0 0 1px ${rare.glow}, 0 0 12px ${rare.glow}` : well.inset, ...(glow ? { backgroundImage: rare.shimmer } : null) } as ViewStyle) : null),
            }}
        >
            <HonorMedalArt look={look} size={art} locked={locked} isRare={isRare} />
            {tag ? (
                <View pointerEvents="none" style={{ position: 'absolute', right: -1, bottom: -1, paddingHorizontal: 5, borderTopLeftRadius: 8, borderBottomRightRadius: 13, borderWidth: 1, borderColor: locked ? well.rim : ink.border, backgroundColor: locked ? well.bg : ink.bg }}>
                    <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 15, color: locked ? theme.colors.textSecondary : ink.ink, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}>{tag}</Text>
                </View>
            ) : null}
        </View>
    );
}

/** A showcase tile: name, rarity (gold rim when few hold it) and the award note, under a display case or beside the badge. */
export const HonorBadgeTile = React.memo(function HonorBadgeTile({ look, name, description, rarityPercent, isRare = false, note, locked = false, variant = 'case', testID }: {
    look: HonorBadgeLook;
    name: string;
    description?: string;
    rarityPercent: number;
    isRare?: boolean;
    note?: string | null;
    locked?: boolean;
    variant?: 'case' | 'row';
    testID?: string;
}) {
    const { theme } = useUnistyles();
    const copy = honorCopy();
    const rare = RARE_BADGE_TOKENS[theme.dark ? 'dark' : 'light'];
    const glow = isRare && !locked;
    const cased = variant === 'case';
    const align = cased ? 'center' as const : 'left' as const;
    const words = (
        <>
            <Text numberOfLines={cased ? 2 : 1} style={{ fontSize: 13, lineHeight: 18, textAlign: align, color: locked ? theme.colors.textSecondary : theme.colors.text, ...Typography.default('semiBold') }}>{name}</Text>
            {description ? (
                <Text numberOfLines={cased ? 3 : 2} style={{ fontSize: 12, lineHeight: 16, textAlign: align, color: theme.colors.textSecondary, ...Typography.default() }}>{description}</Text>
            ) : null}
            <Text numberOfLines={cased ? 2 : 1} style={{ fontSize: 11, lineHeight: 16, textAlign: align, color: glow ? rare.ink : theme.colors.textSecondary, ...Typography.default(glow ? 'semiBold' : 'regular') }}>
                {isRare ? copy.rarity(rarityPercent) : copy.rarityCommon(rarityPercent)}
            </Text>
            {note ? (
                <Text numberOfLines={2} style={{ fontSize: 11, lineHeight: 16, textAlign: align, color: theme.colors.textSecondary, ...Typography.default() }}>{copy.note(note)}</Text>
            ) : null}
        </>
    );
    if (cased) {
        return (
            <View testID={testID} style={{ minWidth: 0, gap: 8 }}>
                <BadgeCase look={look} art={72} locked={locked} isRare={isRare} tag={`${rarityPercent}%`} testID={testID ? `case-${testID}` : undefined} />
                <View style={{ minWidth: 0, gap: 1 }}>{words}</View>
            </View>
        );
    }
    return (
        <View
            testID={testID}
            style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
                padding: 10,
                borderRadius: 12,
                borderWidth: 1,
                borderColor: glow ? rare.rim : theme.colors.divider,
                minWidth: 0,
                ...(glow && Platform.OS === 'web'
                    ? ({ backgroundImage: rare.shimmer, boxShadow: `0 0 0 1px ${rare.glow}, 0 0 12px ${rare.glow}` } as ViewStyle)
                    : null),
            }}
        >
            <HonorMedalArt look={look} size={44} locked={locked} isRare={isRare} />
            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>{words}</View>
        </View>
    );
});

/** Up to three showcased badges side by side, centred when there are fewer. */
export function BadgeCaseRow({ children, testID }: { children: React.ReactNode; testID?: string }) {
    return (
        <View testID={testID} style={{ flexDirection: 'row', justifyContent: 'center', gap: 10 }}>
            {React.Children.map(children, (child) => (child ? <View style={{ flex: 1, minWidth: 0, maxWidth: 140 }}>{child}</View> : null))}
        </View>
    );
}
