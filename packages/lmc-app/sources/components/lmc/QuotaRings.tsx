import * as React from 'react';
import { View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { useUnistyles } from 'react-native-unistyles';
import type { AccountQuotaSnapshot } from 'lmc-wire';
import { Text } from '@/components/StyledText';
import { ProviderIcon } from '@/components/ProviderIcon';
import { Typography } from '@/constants/Typography';
import {
    QUOTA_RING_SIZE, filterVisibleQuotaProviders, weeklyRemaining, antigravityPoolRemaining, quotaProviderLowestRemaining,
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

/** Degrees left open at the top and bottom, where the two halves meet. */
const SPLIT_GAP = 26;
const SPLIT_SPAN = 180 - SPLIT_GAP;

/**
 * Two independent pools on one ring: the left half is the first, the right
 * half the second, each filling upward from the bottom. Antigravity's Gemini
 * and Claude / GPT allowances cannot be added into one percentage, and two
 * lines of figures do not fit beside a name.
 */
function SplitRing({ left, right, leftColor, rightColor, track }: {
    left: number | null; right: number | null; leftColor: string; rightColor: string; track: string;
}) {
    const degrees = (remaining: number | null) => remaining == null ? 0 : (Math.max(0, Math.min(100, remaining)) / 100) * SPLIT_SPAN;
    // Zero degrees is three o'clock and angles run clockwise.
    const arc = (key: string, start: number, sweep: number, stroke: string) => sweep > 0 && <Circle
        key={key} cx={SIZE / 2} cy={SIZE / 2} r={RADIUS} stroke={stroke} strokeWidth={STROKE} fill="none" strokeLinecap="round"
        strokeDasharray={`${(sweep / 360) * CIRCUMFERENCE} ${CIRCUMFERENCE}`}
        rotation={String(start)} originX={SIZE / 2} originY={SIZE / 2}
    />;
    return (
        <Svg width={SIZE} height={SIZE} style={{ position: 'absolute' }}>
            {arc('left-track', 90 + SPLIT_GAP / 2, SPLIT_SPAN, track)}
            {arc('right-track', -90 + SPLIT_GAP / 2, SPLIT_SPAN, track)}
            {arc('left', 90 + SPLIT_GAP / 2, degrees(left), leftColor)}
            {arc('right', 90 - SPLIT_GAP / 2 - degrees(right), degrees(right), rightColor)}
        </Svg>
    );
}

/**
 * Every engine at a glance in the avatar row (Figma D23): one ring each, the
 * weekly window coloured by urgency, grey when there is no fresh reading.
 * Antigravity's two pools share a ring. The figures beside the rings appear
 * only when `availableWidth` (what the row can spare after the name) holds
 * them; the rings alone otherwise. Tapping belongs to the row.
 */
export const QuotaRings = React.memo(function QuotaRings({ snapshot, now, availableWidth, hiddenProviders }: {
    snapshot: AccountQuotaSnapshot | null; now: number; availableWidth: number; hiddenProviders?: readonly string[];
}) {
    const { theme } = useUnistyles();
    if (!snapshot) return null;
    const allProviders = filterVisibleQuotaProviders(snapshot.providers, hiddenProviders);
    if (allProviders.length === 0) return null;
    // One entry per engine however many accounts there are: the healthiest
    // account drives the ring, and a dot says another one is running low.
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
    const full = quotaRingsDensity(entries.map(entry => entry.best.engine), availableWidth) === 'full';
    const track = theme.dark ? '#3A3A3F' : '#E8E8E8';
    return (
        <View testID="avatar-quota-rings" style={{ flexDirection: 'row', alignItems: 'center', gap: full ? 10 : 6, flexShrink: 0 }}>
            {entries.map(({ best: provider, items, count: poolCount, minRemaining }) => {
                const engine = provider.engine;
                const remaining = weeklyRemaining(provider, now);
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
                    const a11yLabel = (poolSummaryTooltip
                        ? `Antigravity ×${poolCount} · ${poolSummaryTooltip}`
                        : `Antigravity · ${pools.map(p => `${p.name} ${formatQuotaPercent(p.remaining)}`).join(' · ')}`) + overNote;
                    const poolColor = (value: number | null) => quotaToneColor(quotaTone(value), theme.dark);
                    return <View key={engine} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
                        {...({ title: a11yLabel } as any)}
                        accessibilityLabel={a11yLabel}>
                        <View style={{ width: SIZE, height: SIZE, alignItems: 'center', justifyContent: 'center' }}>
                            <SplitRing left={pools[0].remaining} right={pools[1].remaining} leftColor={poolColor(pools[0].remaining)} rightColor={poolColor(pools[1].remaining)} track={track} />
                            <ProviderIcon kind="agy" size={11} />
                            {lowDot}
                        </View>
                        {full && <View style={{ gap: 1 }}>{pools.map(p => <Text key={p.id} numberOfLines={1} style={{
                            fontSize: 10, lineHeight: 12, ...Typography.default('semiBold'),
                            color: p.remaining === null ? theme.colors.textSecondary : poolColor(p.remaining),
                        }}>{p.short} {formatQuotaPercent(p.remaining)}</Text>)}</View>}
                    </View>;
                }
                const ringA11y = (poolSummaryTooltip
                    ? `${engine === 'claude' ? 'Claude' : 'Codex'} ×${poolCount} · ${poolSummaryTooltip}`
                    : t('localFeatures.quotaRing', { engine: engine === 'claude' ? 'Claude' : 'Codex', value })) + overNote;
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
