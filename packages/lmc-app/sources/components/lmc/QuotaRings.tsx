import * as React from 'react';
import { View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { useUnistyles } from 'react-native-unistyles';
import type { AccountQuotaSnapshot } from 'lmc-wire';
import { Text } from '@/components/StyledText';
import { ProviderIcon } from '@/components/ProviderIcon';
import { Typography } from '@/constants/Typography';
import {
    QUOTA_RING_SIZE, filterVisibleQuotaProviders, primaryWeeklyRemaining, antigravityPoolRemaining, quotaProviderLowestRemaining,
    formatQuotaPercent, quotaConcurrencyOverLimit, quotaRingsDensity, quotaTone, quotaToneColor,
} from '@/sync/quotaDisplay';
import { t } from '@/text';

const SIZE = QUOTA_RING_SIZE;
const STROKE = 2.5;
const RADIUS = (SIZE - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

function Ring({ remaining, color, track }: { remaining: number | null; color: string; track: string }) {
    const progress = remaining == null ? 0 : Math.max(0, Math.min(100, remaining)) / 100;
    return (
        <Svg width={SIZE} height={SIZE} style={{ position: 'absolute' }}>
            <Circle cx={SIZE / 2} cy={SIZE / 2} r={RADIUS} stroke={track} strokeWidth={STROKE} fill="none" />
            {progress > 0 && <Circle
                cx={SIZE / 2} cy={SIZE / 2} r={RADIUS} stroke={color} strokeWidth={STROKE} fill="none" strokeLinecap="round"
                strokeDasharray={`${CIRCUMFERENCE} ${CIRCUMFERENCE}`} strokeDashoffset={CIRCUMFERENCE * (1 - progress)}
                rotation="-90" originX={SIZE / 2} originY={SIZE / 2}
            />}
        </Svg>
    );
}

/**
 * Every engine at a glance in the avatar row (Figma D23): one ring each, the
 * primary weekly window coloured by urgency, grey when there is no fresh
 * reading. Secondary/bonus pools (Claude Fable, Antigravity Claude / GPT) stay
 * in the tooltip and quota cards instead of distorting the mini ring. The
 * figures beside the rings appear only when `availableWidth` (what the row can
 * spare after the name) holds them; the rings alone otherwise. Tapping belongs
 * to the row.
 */
export const QuotaRings = React.memo(function QuotaRings({ snapshot, now, availableWidth, hiddenProviders }: {
    snapshot: AccountQuotaSnapshot | null; now: number; availableWidth: number; hiddenProviders?: readonly string[];
}) {
    const { theme } = useUnistyles();
    if (!snapshot) return null;
    const allProviders = filterVisibleQuotaProviders(snapshot.providers, hiddenProviders);
    if (allProviders.length === 0) return null;
    // One entry per engine however many accounts there are: the healthiest
    // primary weekly account drives the ring, and a dot says another one is running low.
    const grouped = new Map<string, { best: (typeof allProviders)[number]; items: (typeof allProviders)[number][]; count: number; minRemaining: number | null }>();
    for (const provider of allProviders) {
        const current = grouped.get(provider.engine);
        const score = (item: (typeof allProviders)[number]) => primaryWeeklyRemaining(item, now) ?? -1;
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
    const full = quotaRingsDensity(entries.map(entry => entry.best.engine), availableWidth) === 'full';
    const track = theme.dark ? '#3A3A3F' : '#E8E8E8';
    return (
        <View testID="avatar-quota-rings" style={{ flexDirection: 'row', alignItems: 'center', gap: full ? 10 : 6, flexShrink: 0 }}>
            {entries.map(({ best: provider, items, count: poolCount, minRemaining }) => {
                const engine = provider.engine;
                const remaining = primaryWeeklyRemaining(provider, now);
                const tone = quotaTone(remaining);
                const color = quotaToneColor(tone, theme.dark);
                const value = formatQuotaPercent(remaining);
                const minTone = poolCount > 1 ? quotaTone(minRemaining) : 'good';
                // The same dot says an account of this engine is generating above its recommended concurrency.
                const overConcurrency = items.some(quotaConcurrencyOverLimit);
                const dotTone = overConcurrency ? 'low' : minTone;
                const lowDot = overConcurrency || (poolCount > 1 && (minTone === 'low' || minTone === 'warn'))
                    ? <View testID={`avatar-quota-low-${engine}`} style={{ position: 'absolute', top: -2, right: -2, width: 6, height: 6, borderRadius: 3, backgroundColor: quotaToneColor(dotTone, theme.dark) }} />
                    : null;
                const overNote = overConcurrency ? ` · ${t('localFeatures.quotaConcurrencyOver')}` : '';
                const engineLabel = engine === 'claude' ? 'Claude' : engine === 'agy' ? 'Antigravity' : 'Codex';
                const poolSummaryTooltip = poolCount > 1
                    ? items.map((item, idx) => {
                        const slot = item.accountLabel || item.machineNames?.[0] || `#${idx + 1}`;
                        if (item.engine === 'agy') {
                            return `${slot}: G ${formatQuotaPercent(antigravityPoolRemaining(item, 'gemini', now))} / C ${formatQuotaPercent(antigravityPoolRemaining(item, 'claude_gpt', now))}`;
                        }
                        return `${slot}: ${formatQuotaPercent(primaryWeeklyRemaining(item, now))}`;
                    }).join(' | ')
                    : undefined;
                const singleAgyLabel = engine === 'agy'
                    ? `Antigravity · Gemini ${formatQuotaPercent(remaining)} · Claude / GPT ${formatQuotaPercent(antigravityPoolRemaining(provider, 'claude_gpt', now))}`
                    : t('localFeatures.quotaRing', { engine: engineLabel, value });
                const ringA11y = (poolSummaryTooltip
                    ? `${engineLabel} ×${poolCount} · ${poolSummaryTooltip}`
                    : singleAgyLabel) + overNote;
                return (
                    <View key={engine} {...({ title: ringA11y } as any)} accessibilityLabel={ringA11y}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                        <View style={{ width: SIZE, height: SIZE, alignItems: 'center', justifyContent: 'center' }}>
                            <Ring remaining={remaining} color={color} track={track} />
                            <ProviderIcon kind={engine} size={11} />
                            {lowDot}
                        </View>
                        {full && <Text numberOfLines={1} style={{
                            fontSize: 12, ...Typography.default('semiBold'),
                            color: tone === 'low' ? color : tone === 'unknown' ? theme.colors.textSecondary : theme.colors.text,
                        }}>{value}</Text>}
                    </View>
                );
            })}
        </View>
    );
});
