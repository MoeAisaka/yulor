import * as React from 'react';
import { View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { useUnistyles } from 'react-native-unistyles';
import type { AccountQuotaSnapshot } from 'lmc-wire';
import { Text } from '@/components/StyledText';
import { ProviderIcon } from '@/components/ProviderIcon';
import { Typography } from '@/constants/Typography';
import { filterVisibleQuotaProviders, weeklyRemaining, antigravityPoolRemaining, quotaProviderLowestRemaining, formatQuotaPercent, quotaTone, quotaToneColor } from '@/sync/quotaDisplay';
import { t } from '@/text';

const SIZE = 22;
const STROKE = 2.5;

function Ring({ remaining, color, track }: { remaining: number | null; color: string; track: string }) {
    const radius = (SIZE - STROKE) / 2;
    const circumference = 2 * Math.PI * radius;
    const progress = remaining == null ? 0 : Math.max(0, Math.min(100, remaining)) / 100;
    return (
        <Svg width={SIZE} height={SIZE} style={{ position: 'absolute' }}>
            <Circle cx={SIZE / 2} cy={SIZE / 2} r={radius} stroke={track} strokeWidth={STROKE} fill="none" />
            {progress > 0 && <Circle
                cx={SIZE / 2} cy={SIZE / 2} r={radius} stroke={color} strokeWidth={STROKE} fill="none" strokeLinecap="round"
                strokeDasharray={`${circumference} ${circumference}`} strokeDashoffset={circumference * (1 - progress)}
                rotation="-90" originX={SIZE / 2} originY={SIZE / 2}
            />}
        </Svg>
    );
}

/**
 * Claude and Codex at a glance in the avatar row (Figma D23): each ring is
 * the weekly window, coloured by urgency; grey
 * with a dash when there is no fresh reading. Tapping belongs to the row.
 */
export const QuotaRings = React.memo(function QuotaRings({ snapshot, now, showPercent, hiddenProviders }: {
    snapshot: AccountQuotaSnapshot | null; now: number; showPercent: boolean; hiddenProviders?: readonly string[];
}) {
    const { theme } = useUnistyles();
    if (!snapshot) return null;
    const allProviders = filterVisibleQuotaProviders(snapshot.providers, hiddenProviders);
    if (allProviders.length === 0) return null;
    // Keep the compact avatar row bounded to one summary entry per engine, picking the
    // healthiest pool when multiple independent per-machine CLI accounts exist, while
    // surfacing a subtle low-water-mark indicator if any pool is running low (< 20%).
    const grouped = new Map<string, { best: (typeof allProviders)[number]; items: (typeof allProviders)[number][]; count: number; minRemaining: number | null }>();
    for (const provider of allProviders) {
        const current = grouped.get(provider.engine);
        const score = (item: (typeof allProviders)[number]) =>
            item.engine === 'agy'
                ? Math.max(antigravityPoolRemaining(item, 'gemini', now) ?? -1, antigravityPoolRemaining(item, 'claude_gpt', now) ?? -1)
                : (weeklyRemaining(item, now) ?? -1);
        const lowRem = quotaProviderLowestRemaining(provider, now);
        if (!current) {
            grouped.set(provider.engine, { best: provider, items: [provider], count: 1, minRemaining: lowRem });
        } else {
            current.count += 1;
            current.items.push(provider);
            if (lowRem !== null) {
                current.minRemaining = current.minRemaining === null ? lowRem : Math.min(current.minRemaining, lowRem);
            }
            if (score(provider) > score(current.best)) current.best = provider;
        }
    }
    const entries = [...grouped.values()];
    const track = theme.dark ? '#3A3A3F' : '#E8E8E8';
    return (
        <View testID="avatar-quota-rings" style={{ flexDirection: 'row', alignItems: 'center', gap: showPercent ? 10 : 6 }}>
            {entries.map(({ best: provider, items, count: poolCount, minRemaining }) => {
                const engine = provider.engine;
                const remaining = weeklyRemaining(provider, now);
                const tone = quotaTone(remaining);
                const color = quotaToneColor(tone, theme.dark);
                const value = formatQuotaPercent(remaining);
                const minTone = poolCount > 1 ? quotaTone(minRemaining) : 'good';
                const hasLowPool = poolCount > 1 && (minTone === 'low' || minTone === 'warn');
                const poolSummaryTooltip = poolCount > 1
                    ? items.map((item, idx) => {
                        const slot = item.accountLabel || item.machineNames?.[0] || `#${idx + 1}`;
                        if (item.engine === 'agy') {
                            return `${slot}: G ${formatQuotaPercent(antigravityPoolRemaining(item, 'gemini', now))} / C ${formatQuotaPercent(antigravityPoolRemaining(item, 'claude_gpt', now))}`;
                        }
                        return `${slot}: ${formatQuotaPercent(weeklyRemaining(item, now))}`;
                    }).join(' | ')
                    : undefined;
                if (engine === 'agy') {
                    const pools = (['gemini', 'claude_gpt'] as const).map(id => ({
                        id, name: id === 'gemini' ? 'Gemini' : 'Claude / GPT',
                        short: id === 'gemini' ? 'G' : 'C/G', remaining: antigravityPoolRemaining(provider, id, now),
                    }));
                    const a11yLabel = poolSummaryTooltip
                        ? `Antigravity ×${poolCount} · ${poolSummaryTooltip}`
                        : `Antigravity · ${pools.map(p => `${p.name} ${formatQuotaPercent(p.remaining)}`).join(' · ')}`;
                    return <View key={engine} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
                        {...({ title: a11yLabel } as any)}
                        accessibilityLabel={a11yLabel}>
                        <ProviderIcon kind="agy" size={16} />
                        {poolCount > 1 && (
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
                                <Text style={{ fontSize: 9, lineHeight: 11, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>×{poolCount}</Text>
                                {hasLowPool && <View style={{ width: 5, height: 5, borderRadius: 2.5, backgroundColor: quotaToneColor(minTone, theme.dark) }} />}
                            </View>
                        )}
                        {showPercent && <View style={{ gap: 1 }}>{pools.map(p => <Text key={p.id} numberOfLines={1} style={{
                            fontSize: 10, lineHeight: 12, ...Typography.default('semiBold'),
                            color: p.remaining === null ? theme.colors.textSecondary : quotaToneColor(quotaTone(p.remaining), theme.dark),
                        }}>{p.short} {formatQuotaPercent(p.remaining)}</Text>)}</View>}
                    </View>;
                }
                const ringA11y = poolSummaryTooltip
                    ? `${engine === 'claude' ? 'Claude' : 'Codex'} ×${poolCount} · ${poolSummaryTooltip}`
                    : t('localFeatures.quotaRing', { engine: engine === 'claude' ? 'Claude' : 'Codex', value });
                return (
                    <View key={engine} {...({ title: ringA11y } as any)} accessibilityLabel={ringA11y}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                        <View style={{ width: SIZE, height: SIZE, alignItems: 'center', justifyContent: 'center' }}>
                            <Ring remaining={remaining} color={color} track={track} />
                            <ProviderIcon kind={engine} size={11} />
                        </View>
                        {poolCount > 1 && (
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
                                <Text style={{ fontSize: 9, lineHeight: 11, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>×{poolCount}</Text>
                                {hasLowPool && <View style={{ width: 5, height: 5, borderRadius: 2.5, backgroundColor: quotaToneColor(minTone, theme.dark) }} />}
                            </View>
                        )}
                        {showPercent && <Text numberOfLines={1} style={{
                            fontSize: 12, ...Typography.default('semiBold'),
                            color: tone === 'low' ? color : tone === 'unknown' ? theme.colors.textSecondary : theme.colors.text,
                        }}>{value}</Text>}
                    </View>
                );
            })}
        </View>
    );
});
