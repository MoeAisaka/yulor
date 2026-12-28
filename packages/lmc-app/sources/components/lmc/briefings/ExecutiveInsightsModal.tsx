/** The working behind the top figures, opened on demand: depth, cases, pools, and who uses the quota. */
import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import type { ExecutiveEfficiencySummary, ExecutiveHomeConfig, ExecutiveLeverageSummary } from '@/sync/apiBriefings';
import { UtilityDialog } from '../UtilityDialog';
import { figures, isZh, serif, useLoungePalette } from './loungeTheme';

export function ExecutiveInsightsModal({ config, onClose }: { config: Pick<ExecutiveHomeConfig, 'efficiencySummary' | 'leverageSummary'>; onClose?: () => void }) {
    const c = useLoungePalette();
    return (
        <UtilityDialog testID="executive-insights-modal" title={isZh() ? '提效与成本明细' : 'Impact and cost details'} onClose={onClose} maxWidth={760} fitContent>
            <ScrollView style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={{ padding: 22, gap: 28 }}>
                {config.efficiencySummary ? <EfficiencySummaryCard summary={config.efficiencySummary} /> : null}
                {config.efficiencySummary && config.leverageSummary ? <View style={{ height: 1, backgroundColor: c.line }} /> : null}
                {config.leverageSummary ? <LeverageSummaryCard summary={config.leverageSummary} /> : null}
            </ScrollView>
        </UtilityDialog>
    );
}

function EfficiencySummaryCard({ summary }: { summary: ExecutiveEfficiencySummary }) {
    const c = useLoungePalette();
    const zh = isZh();
    const totalTierCount = summary.depthTiers.reduce((acc, item) => acc + item.count, 0);

    return (
        <View testID="executive-efficiency-card" style={{ gap: 18 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                <View style={{ flex: 1, minWidth: 180, gap: 4 }}>
                    <Text accessibilityRole="header" style={{ fontSize: 19, lineHeight: 27, color: c.ink, ...serif }}>
                        {zh ? '团队使用深度与提效概括' : 'Team Adoption Depth & Impact'}
                    </Text>
                    {summary.headline ? <Text style={{ fontSize: 13, lineHeight: 20, color: c.sub }}>{summary.headline}</Text> : null}
                </View>
                <View style={{ flexDirection: 'row', gap: 16 }}>
                    <View style={{ alignItems: 'flex-end' }}>
                        <Text style={{ fontSize: 11, lineHeight: 16, color: c.mute }}>{zh ? '全员活跃覆盖率' : 'Active Coverage'}</Text>
                        <Text style={{ fontSize: 22, lineHeight: 28, color: c.live, ...figures }}>{summary.coverageRateLabel}</Text>
                        {summary.activeUsersLabel ? <Text style={{ fontSize: 11, lineHeight: 16, color: c.mute }}>{summary.activeUsersLabel}</Text> : null}
                    </View>
                    <View style={{ width: 1, backgroundColor: c.line }} />
                    <View style={{ alignItems: 'flex-end' }}>
                        <Text style={{ fontSize: 11, lineHeight: 16, color: c.mute }}>{zh ? '折算节省工时' : 'Hours Saved'}</Text>
                        <Text style={{ fontSize: 22, lineHeight: 28, color: c.ink, ...figures }}>{summary.hoursSavedWeekly}</Text>
                    </View>
                </View>
            </View>

            {summary.depthTiers.length > 0 ? (
                <View style={{ gap: 10 }}>
                    <View style={{ height: 8, borderRadius: 4, overflow: 'hidden', flexDirection: 'row', backgroundColor: c.soft, gap: 2 }}>
                        {summary.depthTiers.map((tier, idx) => {
                            const pct = tier.percent ?? (totalTierCount > 0 ? Math.round((tier.count / totalTierCount) * 100) : 0);
                            const bg = tier.tone === 'brand' ? c.brand : tier.tone === 'success' ? c.live : c.mute;
                            return <View key={`${tier.label}-${idx}`} style={{ flex: Math.max(pct, 4), backgroundColor: bg }} />;
                        })}
                    </View>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                        {summary.depthTiers.map((tier, idx) => {
                            const dotColor = tier.tone === 'brand' ? c.brand : tier.tone === 'success' ? c.live : c.mute;
                            return (
                                <View key={`${tier.label}-${idx}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                    <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: dotColor }} />
                                    <Text style={{ fontSize: 12, lineHeight: 18, color: c.ink, ...Typography.default('semiBold') }}>
                                        {tier.label} {tier.count}{zh ? ' 人' : ''}
                                    </Text>
                                    {tier.hint ? <Text style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>· {tier.hint}</Text> : null}
                                </View>
                            );
                        })}
                    </View>
                </View>
            ) : null}

            {summary.cases.length > 0 ? (
                <View style={{ gap: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: c.line }}>
                    <Text style={{ fontSize: 12, lineHeight: 18, color: c.mute, ...Typography.default('semiBold') }}>
                        {zh ? '真实提效对比（以前 vs 现在）' : 'Real Before vs After Cases'}
                    </Text>
                    {summary.cases.slice(0, 3).map((item) => (
                        <View key={item.id} style={{ padding: 12, borderRadius: 12, backgroundColor: c.soft, gap: 6 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                <Text numberOfLines={1} style={{ flex: 1, fontSize: 14, lineHeight: 20, color: c.ink, ...Typography.default('semiBold') }}>
                                    {item.title}{item.role ? ` · ${item.role}` : ''}
                                </Text>
                                <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10, backgroundColor: c.paper, borderWidth: 1, borderColor: c.line }}>
                                    <Text style={{ fontSize: 11, lineHeight: 16, color: c.accent, ...Typography.default('semiBold') }}>{item.impact}</Text>
                                </View>
                            </View>
                            <Text style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>
                                {zh ? '以前：' : 'Before: '}{item.before}
                            </Text>
                            <Text style={{ fontSize: 12, lineHeight: 18, color: c.ink }}>
                                {zh ? '现在：' : 'Now: '}{item.after}
                            </Text>
                        </View>
                    ))}
                </View>
            ) : null}
        </View>
    );
}

function LeverageSummaryCard({ summary }: { summary: ExecutiveLeverageSummary }) {
    const c = useLoungePalette();
    const zh = isZh();
    const [dim, setDim] = React.useState<'department' | 'role'>(summary.byDepartment.length > 0 ? 'department' : 'role');
    const shares = dim === 'department' ? summary.byDepartment : summary.byRole;

    return (
        <View testID="executive-leverage-card" style={{ gap: 18 }}>
            <View style={{ gap: 4 }}>
                <Text accessibilityRole="header" style={{ fontSize: 19, lineHeight: 27, color: c.ink, ...serif }}>
                    {zh ? '包月会员与等效算力杠杆' : 'Subscription Spend vs API Compute Leverage'}
                </Text>
                {summary.managerNote ? <Text style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>{summary.managerNote}</Text> : null}
            </View>

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                <View style={{ flex: 1, minWidth: 180, padding: 14, borderRadius: 12, backgroundColor: c.soft, gap: 4 }}>
                    <Text style={{ fontSize: 11, lineHeight: 16, color: c.mute }}>{zh ? '当前实付包月会员费' : 'Actual Monthly Subscriptions'}</Text>
                    <Text style={{ fontSize: 26, lineHeight: 32, color: c.ink, ...figures }}>{summary.monthlySubscriptionCostLabel}</Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 2 }}>
                        <Ionicons name="checkmark-circle-outline" size={14} color={c.live} />
                        <Text style={{ flex: 1, fontSize: 12, lineHeight: 17, color: c.live }}>
                            {summary.noPerTokenBillingNote || (zh ? '固定包月，无按量 Token 额外扣费' : 'Fixed plan · zero per-token overage')}
                        </Text>
                    </View>
                </View>
                <View style={{ flex: 1, minWidth: 180, padding: 14, borderRadius: 12, backgroundColor: c.soft, gap: 4 }}>
                    <Text style={{ fontSize: 11, lineHeight: 16, color: c.mute }}>{zh ? '跑出的等效商业 API 价值' : 'Equivalent Commercial API Value'}</Text>
                    <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
                        <Text style={{ fontSize: 26, lineHeight: 32, color: c.accent, ...figures }}>{summary.equivalentApiValueLabel}</Text>
                        <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10, backgroundColor: c.paper, borderWidth: 1, borderColor: c.line }}>
                            <Text style={{ fontSize: 12, lineHeight: 16, color: c.accent, ...Typography.default('semiBold') }}>{summary.leverageMultiplierLabel}</Text>
                        </View>
                    </View>
                    <Text style={{ fontSize: 11, lineHeight: 16, color: c.mute }}>
                        {zh ? '按等效 API 单价折算，仅供衡量产出杠杆' : 'Benchmarked at public API rates for leverage only'}
                    </Text>
                </View>
            </View>

            {summary.poolExpiries.length > 0 ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {summary.poolExpiries.map((pool) => (
                        <View key={pool.name} style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, borderWidth: 1, borderColor: c.line, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: pool.status === 'expiring' ? c.accent : c.live }} />
                            <Text style={{ fontSize: 12, lineHeight: 16, color: c.sub }}>{pool.name} · {pool.expiresAtLabel}</Text>
                        </View>
                    ))}
                </View>
            ) : null}

            {summary.byDepartment.length > 0 || summary.byRole.length > 0 ? (
                <View style={{ gap: 12, paddingTop: 10, borderTopWidth: 1, borderTopColor: c.line }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                        <Text style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>
                            {zh ? '配额消耗占比与使用人数（非费用口径）' : 'Quota share & active users (non-billing)'}
                        </Text>
                        {summary.byDepartment.length > 0 && summary.byRole.length > 0 ? (
                            <View style={{ flexDirection: 'row', borderRadius: 14, padding: 2, backgroundColor: c.soft }}>
                                {([
                                    { key: 'department' as const, label: zh ? '按部门' : 'Department' },
                                    { key: 'role' as const, label: zh ? '按岗位' : 'Role' },
                                ]).map((tab) => {
                                    const active = dim === tab.key;
                                    return (
                                        <Pressable key={tab.key} testID={`leverage-dim-${tab.key}`} accessibilityRole="button" onPress={() => setDim(tab.key)}
                                            style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, backgroundColor: active ? c.ink : 'transparent' }}>
                                            <Text style={{ fontSize: 12, lineHeight: 16, color: active ? c.canvas : c.sub, ...Typography.default(active ? 'semiBold' : 'regular') }}>{tab.label}</Text>
                                        </Pressable>
                                    );
                                })}
                            </View>
                        ) : null}
                    </View>
                    <View style={{ gap: 8 }}>
                        {shares.map((item) => (
                            <View key={item.name} style={{ gap: 4 }}>
                                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                                    <Text numberOfLines={1} style={{ flex: 1, fontSize: 13, lineHeight: 18, color: c.ink }}>{item.name}</Text>
                                    <Text style={{ fontSize: 12, lineHeight: 18, color: c.sub, fontVariant: ['tabular-nums'] }}>
                                        {item.activeUsers}{zh ? ' 人 · ' : ' users · '}{Math.round(item.quotaSharePercent)}%
                                    </Text>
                                </View>
                                <View style={{ height: 6, borderRadius: 3, backgroundColor: c.soft, overflow: 'hidden' }}>
                                    <View style={{ width: `${Math.max(4, Math.min(100, item.quotaSharePercent))}%`, height: '100%', borderRadius: 3, backgroundColor: c.ink }} />
                                </View>
                            </View>
                        ))}
                    </View>
                </View>
            ) : null}
        </View>
    );
}
