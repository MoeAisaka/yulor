import { DashboardCard } from '@/components/usage/DashboardCard';
import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { lmcColors } from '@/components/lmc/lmcColors';
import {
    formatTraffic,
    groupAiTrafficByEgress,
    providerSum,
    summarizeAiTraffic,
    trafficSum,
    type AiTraffic,
    type AiTrafficProvider,
    type TrafficBytes,
    type TrafficPeriod,
} from '@/utils/lmc/aiTraffic';
import { isChineseLanguage, t } from '@/text';

export type AiTrafficMachine = { id: string; name: string; traffic: AiTraffic | null };
const CLAUDE = '#DE7358';
const OPENAI = '#0060F0';
const ANTIGRAVITY = '#4D9C78';

const styles = StyleSheet.create(theme => ({
    title: { color: theme.colors.text, fontSize: 15, fontWeight: '600', lineHeight: 22 },
    muted: { color: theme.colors.textSecondary, fontSize: 12, lineHeight: 19 },
    text: { color: theme.colors.text, fontSize: 14, lineHeight: 21 },
    head: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
    stats: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
    stat: { flexGrow: 1, borderRadius: 12, backgroundColor: lmcColors(theme).subtle, paddingHorizontal: 14, paddingVertical: 12, gap: 2, minWidth: 0 },
    statNumber: { color: theme.colors.text, fontSize: 24, lineHeight: 32, fontVariant: ['tabular-nums'] },
    label: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    dot: { width: 8, height: 8, borderRadius: 4 },
    group: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingTop: 10, paddingBottom: 2 },
    groupText: { color: theme.colors.text, fontSize: 13, lineHeight: 20, fontWeight: '600', flexShrink: 1 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 7, flexWrap: 'wrap' },
    name: { color: theme.colors.text, fontSize: 13, lineHeight: 20, width: 82 },
    track: { flexGrow: 1, flexBasis: 80, height: 6, borderRadius: 3, backgroundColor: lmcColors(theme).subtle, overflow: 'hidden' },
    bar: { height: 6, borderRadius: 3 },
    figures: { flexDirection: 'row', alignItems: 'center', gap: 10, marginLeft: 'auto' },
    figure: { color: theme.colors.textSecondary, fontSize: 12, lineHeight: 19, fontVariant: ['tabular-nums'], minWidth: 72, textAlign: 'right' },
    total: { color: theme.colors.text, fontSize: 14, lineHeight: 21, fontVariant: ['tabular-nums'], minWidth: 64, textAlign: 'right' },
    line: { height: 1, backgroundColor: lmcColors(theme).border },
}));

const split = (t: TrafficBytes) => `↑ ${formatTraffic(t.up)} · ↓ ${formatTraffic(t.down)}`;

/** D29: what Claude, OpenAI, and Antigravity cost in network data, for sizing a metered plan. */
export function AiTrafficCard(props: {
    machines: AiTrafficMachine[];
    period: TrafficPeriod;
    now: number;
    machineId: string;
    phone: boolean;
    egressByMachine?: Record<string, { id: string; name: string }>;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = isChineseLanguage();
    const summary = React.useMemo(() => summarizeAiTraffic(props.machines, props.period, props.now, props.machineId), [props.machines, props.period, props.now, props.machineId]);
    const hasBoundEgress = React.useMemo(
        () => summary.machines.some((m) => Boolean(props.egressByMachine?.[m.id])),
        [summary.machines, props.egressByMachine],
    );
    const [viewMode, setViewMode] = React.useState<'egress' | 'device'>('egress');
    const effectiveMode = hasBoundEgress ? viewMode : 'device';
    const egressGroups = React.useMemo(
        () => groupAiTrafficByEgress(summary.machines, props.egressByMachine, zh ? '未绑定出口' : 'Unbound'),
        [summary.machines, props.egressByMachine, zh],
    );
    const period = props.period === 'today' ? t('lmc.usage.trafficPeriodToday') : props.period === '7days' ? t('lmc.usage.trafficPeriod7d') : t('lmc.usage.trafficPeriod30d');
    const providerMeta: Record<AiTrafficProvider, { label: string; color: string }> = {
        claude: { label: 'Claude', color: CLAUDE },
        openai: { label: 'OpenAI', color: OPENAI },
        antigravity: { label: 'Antigravity', color: ANTIGRAVITY },
    };
    const total = {
        up: summary.total.claude.up + summary.total.openai.up + summary.total.antigravity.up,
        down: summary.total.claude.down + summary.total.openai.down + summary.total.antigravity.down,
    };
    const largest = Math.max(
        1,
        ...summary.machines.flatMap(m => [
            trafficSum(m.traffic.claude),
            trafficSum(m.traffic.openai),
            trafficSum(m.traffic.antigravity),
        ]),
    );
    const stat = (key: string, label: string, value: string, note: string, dot?: string) => <DashboardCard testID={`ai-traffic-${key}`} style={[styles.stat, { flexBasis: props.phone ? '45%' : 170 }]}>
        <View style={styles.label}>{!!dot && <View style={[styles.dot, { backgroundColor: dot }]} />}<Text numberOfLines={1} style={styles.muted}>{label}</Text></View>
        <Text numberOfLines={1} style={styles.statNumber}>{value}</Text>
        <Text numberOfLines={1} style={styles.muted}>{note}</Text>
    </DashboardCard>;
    const row = (machine: string, key: AiTrafficProvider, traffic: TrafficBytes) => {
        const { label, color } = providerMeta[key];
        return <View key={key} testID={`ai-traffic-row-${machine}-${key}`} style={styles.row}>
            <View style={[styles.dot, { backgroundColor: color }]} />
            <Text numberOfLines={1} style={styles.name}>{label}</Text>
            <View style={styles.track}><View style={[styles.bar, { backgroundColor: color, width: `${Math.max(trafficSum(traffic) > 0 ? 1 : 0, trafficSum(traffic) / largest * 100)}%` }]} /></View>
            <View style={styles.figures}><Text style={styles.figure}>↑ {formatTraffic(traffic.up)}</Text><Text style={styles.figure}>↓ {formatTraffic(traffic.down)}</Text><Text style={styles.total}>{formatTraffic(trafficSum(traffic))}</Text></View>
        </View>;
    };
    const projection = summary.projection;
    return <>
        <View style={styles.head}>
            <Text style={styles.title}>{t('lmc.usage.trafficTitle')}</Text>
            <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: lmcColors(theme).subtle, borderWidth: 1, borderColor: lmcColors(theme).border }}>
                <Text style={{ fontSize: 11, fontWeight: '600', color: theme.colors.textSecondary }}>{t('lmc.usage.trafficScopeByDevice')}</Text>
            </View>
            <Text style={[styles.muted, { flex: 1, minWidth: 140 }]}>{t('lmc.usage.trafficSubtitle')}</Text>
            {hasBoundEgress && (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: colors.subtle, padding: 2, borderRadius: 999 }}>
                    {([
                        ['egress', zh ? '按流量出口' : 'By Egress'],
                        ['device', zh ? '按设备' : 'By Device'],
                    ] as const).map(([key, label]) => {
                        const active = effectiveMode === key;
                        return (
                            <Pressable
                                key={key}
                                testID={`ai-traffic-mode-${key}`}
                                accessibilityRole="button"
                                accessibilityState={{ selected: active }}
                                onPress={() => setViewMode(key)}
                                style={{
                                    paddingHorizontal: 9,
                                    paddingVertical: 3,
                                    borderRadius: 999,
                                    backgroundColor: active ? theme.colors.surface : 'transparent',
                                }}
                            >
                                <StableTabLabel
                                    label={label}
                                    active={active}
                                    inactiveWeight="medium"
                                    activeWeight="semiBold"
                                    color={active ? colors.brandInk : theme.colors.textSecondary}
                                    style={{ fontSize: 11 }}
                                />
                            </Pressable>
                        );
                    })}
                </View>
            )}
            <Text style={styles.muted}>{period}</Text>
        </View>
        {!summary.reporting ? <Text testID="ai-traffic-empty" style={styles.muted}>{t('lmc.usage.trafficEmpty')}</Text> : <>
            <View style={styles.stats}>
                {stat('total', t('lmc.usage.trafficTotalPeriod', { period }), formatTraffic(trafficSum(total)), split(total))}
                {stat('claude', `Claude · ${period}`, formatTraffic(trafficSum(summary.total.claude)), split(summary.total.claude), CLAUDE)}
                {stat('openai', `OpenAI · ${period}`, formatTraffic(trafficSum(summary.total.openai)), split(summary.total.openai), OPENAI)}
                {stat('antigravity', `Antigravity · ${period}`, formatTraffic(trafficSum(summary.total.antigravity)), split(summary.total.antigravity), ANTIGRAVITY)}
                {stat('projection', t('lmc.usage.trafficProjectionTitle'), projection ? `≈ ${formatTraffic(projection.monthlyBytes)}` : '—',
                    projection ? t('lmc.usage.trafficProjectionSub', { days: projection.days, daily: formatTraffic(projection.dailyBytes) }) : t('lmc.usage.trafficProjectionWaiting'))}
            </View>
            {summary.machines.length ? (
                effectiveMode === 'egress' ? (
                    <View style={{ gap: 10 }} testID="ai-traffic-egress-groups">
                        {egressGroups.map((egGroup) => {
                            const egTotal: TrafficBytes = {
                                up: egGroup.traffic.claude.up + egGroup.traffic.openai.up + egGroup.traffic.antigravity.up,
                                down: egGroup.traffic.claude.down + egGroup.traffic.openai.down + egGroup.traffic.antigravity.down,
                            };
                            return (
                                <View
                                    key={egGroup.id}
                                    testID={`ai-traffic-egress-group-${egGroup.id}`}
                                    style={{
                                        borderRadius: 12,
                                        borderWidth: 1,
                                        borderColor: colors.border,
                                        paddingHorizontal: 12,
                                        paddingVertical: 10,
                                        gap: 4,
                                        backgroundColor: theme.dark ? 'rgba(255,255,255,0.02)' : 'rgba(0,0,0,0.015)',
                                    }}
                                >
                                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', paddingBottom: 4 }}>
                                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 }}>
                                            <Ionicons
                                                name={egGroup.bound ? 'git-network-outline' : 'help-circle-outline'}
                                                size={14}
                                                color={egGroup.bound ? (theme.dark ? '#3DBE8B' : '#21A06B') : theme.colors.textSecondary}
                                            />
                                            <Text numberOfLines={1} style={[styles.groupText, { color: egGroup.bound ? theme.colors.text : theme.colors.textSecondary }]}>
                                                {egGroup.name}
                                            </Text>
                                            <Text style={styles.muted}>
                                                · {egGroup.machines.length}{zh ? ' 台设备' : ` device${egGroup.machines.length > 1 ? 's' : ''}`}
                                            </Text>
                                        </View>
                                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                                            <Text style={styles.muted}>{split(egTotal)}</Text>
                                            <Text style={[styles.groupText, { fontVariant: ['tabular-nums'], color: colors.brandInk }]}>
                                                {formatTraffic(providerSum(egGroup.traffic))}
                                            </Text>
                                        </View>
                                    </View>
                                    {egGroup.machines.map((machine, index) => (
                                        <View key={machine.id}>
                                            {index > 0 && <View style={styles.line} />}
                                            <View style={styles.group}>
                                                <Text numberOfLines={1} style={styles.groupText}>{machine.name}</Text>
                                                <Text style={[styles.groupText, { fontVariant: ['tabular-nums'] }]}>{formatTraffic(providerSum(machine.traffic))}</Text>
                                            </View>
                                            {row(machine.id, 'claude', machine.traffic.claude)}
                                            {row(machine.id, 'openai', machine.traffic.openai)}
                                            {row(machine.id, 'antigravity', machine.traffic.antigravity)}
                                        </View>
                                    ))}
                                </View>
                            );
                        })}
                    </View>
                ) : (
                    <View>{summary.machines.map((machine, index) => {
                        const eg = props.egressByMachine?.[machine.id];
                        return (
                            <View key={machine.id}>
                                {index > 0 && <View style={styles.line} />}
                                <View style={styles.group}>
                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 }}>
                                        <Text numberOfLines={1} style={styles.groupText}>{machine.name}</Text>
                                        {eg && (
                                            <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 999, backgroundColor: theme.dark ? 'rgba(61,190,139,0.16)' : 'rgba(33,160,107,0.11)' }}>
                                                <Text numberOfLines={1} style={{ fontSize: 10.5, fontWeight: '600', color: theme.dark ? '#3DBE8B' : '#21A06B' }}>
                                                    {eg.name}
                                                </Text>
                                            </View>
                                        )}
                                    </View>
                                    <Text style={[styles.groupText, { fontVariant: ['tabular-nums'] }]}>{formatTraffic(providerSum(machine.traffic))}</Text>
                                </View>
                                {row(machine.id, 'claude', machine.traffic.claude)}
                                {row(machine.id, 'openai', machine.traffic.openai)}
                                {row(machine.id, 'antigravity', machine.traffic.antigravity)}
                            </View>
                        );
                    })}</View>
                )
            ) : <Text style={styles.muted}>{t('lmc.usage.trafficNoneInPeriod', { period })}</Text>}
            <View style={styles.line} />
            <Text style={styles.muted}>{t('lmc.usage.trafficFootnote')}</Text>
        </>}
    </>;
}
