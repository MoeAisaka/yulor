/** What the digital staff got done, beside the people's figures and never mixed into them. */
import * as React from 'react';
import { View } from 'react-native';
import { Text } from '@/components/StyledText';
import { uiFont } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import type { ReliabilityOverview } from '@/sync/apiSpecialists';
import { readNumber } from '@/utils/lmc/identityBreakdown';
import { serif, useLoungePalette } from './loungeTheme';
import { compactCount } from './usageSummaryModel';

export interface SpecialistMetrics { active: number | null; total: number | null; runs7d: number | null; completed7d: number | null; tokens: number | null; cost: number | null }

/** Null when the server says nothing about digital staff; a single missing figure only leaves its own cell out. */
export function readSpecialistMetrics(raw: unknown): SpecialistMetrics | null {
    const metrics: SpecialistMetrics = {
        active: readNumber(raw, ['activeCount', 'activeSpecialists', 'activeSpecialistCount', 'activeAccounts', 'active']),
        total: readNumber(raw, ['totalCount', 'totalSpecialists', 'specialistCount', 'accounts', 'total']),
        runs7d: readNumber(raw, ['runs7d', 'totalRuns7d', 'weeklyRuns', 'runs']),
        completed7d: readNumber(raw, ['completed7d', 'completedRuns7d', 'weeklyCompleted', 'completed']),
        tokens: readNumber(raw, ['tokens7d', 'totalTokens7d', 'totalTokens', 'tokens']),
        cost: readNumber(raw, ['cost7d', 'totalCost7d', 'totalCost', 'costUsd', 'cost']),
    };
    return metrics.active !== null || metrics.runs7d !== null ? metrics : null;
}

export const SpecialistMetricsCard = React.memo(function SpecialistMetricsCard({ metrics, width }: { metrics: SpecialistMetrics; width: number }) {
    const c = useLoungePalette();
    const { active, total, runs7d, completed7d, tokens, cost } = metrics;
    const cells = ([
        active !== null ? { key: 'active', label: t('lmc.identity.staffActive'), value: total !== null && total >= active ? `${active} / ${total}` : String(active) } : null,
        runs7d !== null ? { key: 'runs', label: t('lmc.identity.staffRuns'), value: String(runs7d) } : null,
        completed7d !== null ? { key: 'done', label: t('lmc.identity.staffDone'), value: String(completed7d), sub: runs7d ? t('lmc.identity.staffRate', { share: String(Math.min(100, Math.round((completed7d / runs7d) * 100))) }) : undefined } : null,
        tokens !== null ? { key: 'tokens', label: t('lmc.identity.staffTokens'), value: String(compactCount(tokens)) } : null,
        cost !== null ? { key: 'cost', label: t('lmc.identity.staffCost'), value: `$${cost.toFixed(2)}` } : null,
    ] as ({ key: string; label: string; value: string; sub?: string } | null)[]).filter((cell) => cell !== null);
    return (
        <View testID="executive-specialist-metrics" style={{ borderRadius: 16, borderWidth: 1, borderColor: c.line, backgroundColor: c.paper, paddingHorizontal: 18, paddingVertical: 16, gap: 14 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <Text accessibilityRole="header" style={{ fontSize: 16, lineHeight: 22, color: c.ink, ...serif }}>{t('lmc.identity.staffTitle')}</Text>
                <Text style={{ fontSize: 12, lineHeight: 18, color: c.sub }}>{t('lmc.identity.staffApart')}</Text>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 18 }}>
                {cells.map((cell) => (
                    <View key={cell.key} testID={`specialist-metric-${cell.key}`} style={{ flexGrow: 1, flexBasis: width >= 860 ? 0 : '40%', minWidth: 0, gap: 2 }}>
                        <Text style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>{cell.label}</Text>
                        <Text style={{ fontSize: 20, lineHeight: 29, color: c.ink, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}>{cell.value}</Text>
                        {cell.sub ? <Text style={{ fontSize: 12, lineHeight: 18, color: c.sub }}>{cell.sub}</Text> : null}
                    </View>
                ))}
            </View>
        </View>
    );
});

export function SpecialistReliabilityCard({ overview, width }: { overview: ReliabilityOverview; width: number }) {
    const c = useLoungePalette();
    const { totalRuns7d, completed7d, firstPassSuccessRate, overallCompletionRate, selfHealedCount, salvagedCount, avgDurationMs } = overview;
    const rate = (value: number) => totalRuns7d ? Math.round(value * 100) + '%' : '—';
    const seconds = Math.round(avgDurationMs / 1000);
    const cells = [
        [t('lmc.specialists.completedOfTotal'), completed7d + ' / ' + totalRuns7d],
        [t('lmc.specialists.firstPassRate'), rate(firstPassSuccessRate)],
        [t('lmc.specialists.completionRate'), rate(overallCompletionRate)],
        [t('lmc.specialists.selfHealed'), selfHealedCount],
        [t('lmc.specialists.salvaged'), salvagedCount],
        [t('lmc.specialists.avgDuration'), avgDurationMs ? Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') : '—'],
    ];
    const categories = {
        timeout: t('lmc.specialists.failureTimeout'), offline: t('lmc.specialists.failureOffline'),
        quota: t('lmc.specialists.failureQuota'), access: t('lmc.specialists.failureAccess'), other: t('lmc.specialists.failureOther'),
    };
    const failures = overview.topFailureCategories.slice(0, 3).map(({ category, count }) =>
        (Object.prototype.hasOwnProperty.call(categories, category) ? categories[category] : categories.other) + ' × ' + count);
    return (
        <View testID="specialist-reliability" style={{ borderRadius: 16, borderWidth: 1, borderColor: c.line, backgroundColor: c.paper, padding: 16, gap: 12 }}>
            <Text accessibilityRole="header" style={{ fontSize: 16, lineHeight: 22, color: c.ink, ...Typography.default('semiBold') }}>{t('lmc.specialists.reliability7d')}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                {cells.map(([label, value]) => (
                    <View key={label} testID="reliability-metric" style={{ flexGrow: 1, flexBasis: width >= 860 ? 100 : '40%', minWidth: 0, gap: 2 }}>
                        <Text style={{ fontSize: 12, lineHeight: 18, color: c.sub }}>{label}</Text>
                        <Text style={{ fontSize: 19, lineHeight: 26, color: c.ink, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}>{value}</Text>
                    </View>
                ))}
            </View>
            {failures.length > 0 && <Text style={{ fontSize: 12, lineHeight: 18, color: c.sub }}>{t('lmc.specialists.failureCategories')} · {failures.join('   ·   ')}</Text>}
            {totalRuns7d > 0 && <Text style={{ ...uiFont.micro, color: c.sub }}>{t('lmc.specialists.retentionHint')}</Text>}
        </View>
    );
}
