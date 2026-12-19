import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { uiFont, uiRadius, uiTones, type UiTone } from '@/components/ui/tokens';
import type { UsagePoolRef } from '@/sync/apiUsage';
import { t } from '@/text';

/** A quiet tag. Long names wrap inside the tag instead of being cut. */
export function PoolChip({ label, tone = 'neutral', icon, dot, testID }: {
    label: string;
    tone?: UiTone;
    icon?: keyof typeof Ionicons.glyphMap;
    /** A status dot instead of an icon. */
    dot?: boolean;
    testID?: string;
}) {
    const { theme } = useUnistyles();
    const palette = uiTones(theme)[tone];
    return (
        <View
            testID={testID}
            style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 4,
                maxWidth: '100%',
                paddingHorizontal: 8,
                paddingVertical: 2,
                borderRadius: uiRadius.tag,
                backgroundColor: palette.bg,
            }}
        >
            {dot ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: palette.fg }} /> : null}
            {icon ? <Ionicons name={icon} size={11} color={palette.fg} /> : null}
            <Text style={{ ...uiFont.micro, flexShrink: 1, fontWeight: '600', color: palette.fg, fontVariant: ['tabular-nums'] }}>{label}</Text>
        </View>
    );
}

/** A thin labelled bar. `value` null draws an empty track and a dash. */
export function PoolMeter({ label, value, tone, accessibilityLabel, detail, labelWidth = 44, testID }: {
    label: string;
    value: number | null | undefined;
    tone: UiTone;
    accessibilityLabel?: string;
    detail?: string;
    labelWidth?: number;
    testID?: string;
}) {
    const { theme } = useUnistyles();
    const tones = uiTones(theme);
    const known = value != null && Number.isFinite(value);
    const width = known ? Math.min(100, Math.max(0, value)) : 0;
    const figure = { ...uiFont.micro, color: theme.colors.textSecondary, fontVariant: ['tabular-nums' as const] };
    return (
        <View accessible accessibilityLabel={accessibilityLabel ?? `${label} ${known ? `${Math.round(value)}%` : '—'}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <Text style={{ ...figure, minWidth: labelWidth }}>{label}</Text>
            <View style={{ flex: 1, minWidth: 32, height: 6, borderRadius: 3, overflow: 'hidden', backgroundColor: tones.neutral.border }}>
                <View testID={testID} style={{ width: `${width}%`, height: 6, borderRadius: 3, backgroundColor: tones[tone].fg }} />
            </View>
            <Text style={{ ...figure, minWidth: 34, textAlign: 'right', fontWeight: '600', color: known ? theme.colors.text : theme.colors.textSecondary }}>
                {known ? `${Math.round(value)}%` : '—'}
            </Text>
            {detail ? <Text style={figure}>{detail}</Text> : null}
        </View>
    );
}

/** "All pools" plus one chip per pool. Renders nothing while there is only one pool to choose. */
export function PoolFilterBar({ pools, value, onChange, testIDPrefix }: {
    pools: readonly UsagePoolRef[];
    /** Empty string selects every pool. */
    value: string;
    onChange: (poolId: string) => void;
    testIDPrefix: string;
}) {
    const { theme } = useUnistyles();
    const tones = uiTones(theme);
    if (pools.length < 2) return null;
    return (
        <View testID={testIDPrefix} accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {[{ id: '', name: t('orgAccess.poolLive.allPools') }, ...pools].map((pool) => {
                const active = pool.id === value;
                return (
                    <Pressable
                        key={pool.id || 'all'}
                        testID={`${testIDPrefix}-${pool.id || 'all'}`}
                        accessibilityRole="radio"
                        accessibilityLabel={pool.name}
                        accessibilityState={{ checked: active }}
                        hitSlop={6}
                        onPress={() => onChange(pool.id)}
                        style={({ pressed }) => ({
                            maxWidth: '100%',
                            minHeight: 28,
                            justifyContent: 'center',
                            paddingHorizontal: 10,
                            borderRadius: uiRadius.control,
                            borderWidth: 1,
                            borderColor: active ? tones.accent.border : 'transparent',
                            backgroundColor: active ? tones.accent.bg : tones.neutral.bg,
                            opacity: pressed ? 0.72 : 1,
                        })}
                    >
                        {/* Constant weight: selecting a chip never changes its width. */}
                        <Text style={{ ...uiFont.caption, fontWeight: '500', color: active ? tones.accent.fg : theme.colors.text }}>{pool.name}</Text>
                    </Pressable>
                );
            })}
        </View>
    );
}
