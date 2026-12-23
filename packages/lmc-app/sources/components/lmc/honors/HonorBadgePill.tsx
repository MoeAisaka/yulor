import * as React from 'react';
import { Platform, View, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import type { AchievementMetal, SpecialMedalIcon, SpecialMedalStyle } from '@/sync/apiHonors';
import { ACHIEVEMENT_METAL_PALETTES, RARE_BADGE_TOKENS, SPECIAL_MEDAL_PALETTES, type MedalInk } from './honorFramePalettes';
import { honorCopy } from './honorCopy';

export interface HonorBadgeLook {
    icon: SpecialMedalIcon;
    metal?: AchievementMetal;
    style?: SpecialMedalStyle;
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
                gap: 3,
                height: 18,
                paddingHorizontal: 6,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: isRare ? rare.rim : ink.border,
                backgroundColor: ink.bg,
                flexShrink: 1,
                minWidth: 0,
            }}
        >
            <Ionicons name={look.icon} size={10} color={ink.ink} />
            <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: ink.ink, flexShrink: 1, ...Typography.default('semiBold') }}>
                {label}
            </Text>
        </View>
    );
});

/** A showcase tile: name, rarity (gold rim when few hold it) and the award note. */
export const HonorBadgeTile = React.memo(function HonorBadgeTile({ look, name, description, rarityPercent, isRare = false, note, locked = false, testID }: {
    look: HonorBadgeLook;
    name: string;
    description?: string;
    rarityPercent: number;
    isRare?: boolean;
    note?: string | null;
    locked?: boolean;
    testID?: string;
}) {
    const { theme } = useUnistyles();
    const copy = honorCopy();
    const ink = honorBadgeInk(look, Boolean(theme.dark));
    const rare = RARE_BADGE_TOKENS[theme.dark ? 'dark' : 'light'];
    const glow = isRare && !locked;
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
                opacity: locked ? 0.55 : 1,
                minWidth: 0,
                ...(glow && Platform.OS === 'web'
                    ? ({ backgroundImage: rare.shimmer, boxShadow: `0 0 0 1px ${rare.glow}, 0 0 12px ${rare.glow}` } as ViewStyle)
                    : null),
            }}
        >
            <View style={{ width: 36, height: 36, borderRadius: 18, borderWidth: 1, borderColor: ink.border, backgroundColor: ink.bg, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                <Ionicons name={locked ? 'lock-closed' : look.icon} size={18} color={ink.ink} />
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>{name}</Text>
                {description ? (
                    <Text numberOfLines={2} style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>{description}</Text>
                ) : null}
                <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: isRare ? rare.ink : theme.colors.textSecondary, ...Typography.default(isRare ? 'semiBold' : 'regular') }}>
                    {isRare ? copy.rarity(rarityPercent) : copy.rarityCommon(rarityPercent)}
                </Text>
                {note ? (
                    <Text numberOfLines={2} style={{ fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>{copy.note(note)}</Text>
                ) : null}
            </View>
        </View>
    );
});
