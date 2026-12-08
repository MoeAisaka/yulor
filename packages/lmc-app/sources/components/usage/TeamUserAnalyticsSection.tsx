import * as React from 'react';
import { ActivityIndicator, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { ProviderIcon } from '@/components/ProviderIcon';
import { lmcColors } from '@/components/lmc/lmcColors';
import { SmoothChevron, SmoothCollapsible } from '@/components/lmc/SmoothCollapsible';
import { compactTokens, type UsageTimeRange } from '@/sync/usageAnalytics';
import { fetchTeamUsageBreakdown, type TeamUserUsageRow } from '@/sync/apiUsage';
import { useAdminSharingOverview } from '@/sync/adminSharingOverview';
import { formatMemberUsernameWithNote } from '@/utils/lmc/memberDisplayName';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';

const ENGINE_COLORS: Record<string, string> = {
    claude: '#DE7358',
    codex: '#0060F0',
    agy: '#4D9C78',
};

const ENGINE_LABELS: Record<string, string> = {
    claude: 'Claude',
    codex: 'Codex',
    agy: 'Antigravity',
};

function formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    if (bytes < 1024) return `${Math.round(bytes)} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatMemMb(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '—';
    const mb = bytes / (1024 * 1024);
    return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${Math.round(mb)} MB`;
}

function peakActiveHourLabel(hourly: TeamUserUsageRow['hourlyActivity']): string {
    let bestHour = -1;
    let bestVal = 0;
    for (const h of hourly) {
        const score = h.requests > 0 ? h.requests : h.tokens;
        if (score > bestVal) {
            bestVal = score;
            bestHour = h.hour;
        }
    }
    if (bestHour < 0) return '—';
    return `${String(bestHour).padStart(2, '0')}:00–${String((bestHour + 1) % 24).padStart(2, '0')}:00`;
}

function formatTeamTrafficSummary(traffic: TeamUserUsageRow['traffic'], zh: boolean): {
    inlineValue: string;
    cardTitle: string;
    cardPrimary: string;
    cardSecondary: string;
} {
    const measuredTotal = traffic.aiTotalBytes ?? 0;
    const estTotal = traffic.estimatedAiBytes ?? 0;
    const effectiveTotal = traffic.effectiveAiBytes ?? traffic.totalBytes ?? 0;
    const effectiveUp = traffic.effectiveAiUpBytes ?? traffic.rxBytes ?? 0;
    const effectiveDown = traffic.effectiveAiDownBytes ?? traffic.txBytes ?? 0;
    const syncTotal = (traffic.syncRxBytes ?? 0) + (traffic.syncTxBytes ?? 0);
    const attBytes = traffic.attachmentBytes ?? 0;
    const source = traffic.aiSource ?? (measuredTotal > 0 ? 'measured' : effectiveTotal > 0 ? 'measured' : 'none');

    const cardTitle = zh ? 'AI 出网流量' : 'AI Outbound Traffic';
    const inlineValue = source === 'estimated'
        ? `~${formatBytes(effectiveTotal)}`
        : formatBytes(effectiveTotal);
    const cardPrimary = inlineValue;

    const parts: string[] = [];
    if (source === 'measured') {
        parts.push(zh
            ? `实测 · 上行 ${formatBytes(effectiveUp)} · 下行 ${formatBytes(effectiveDown)}`
            : `Measured · Up ${formatBytes(effectiveUp)} · Down ${formatBytes(effectiveDown)}`);
    } else if (source === 'hybrid') {
        parts.push(zh
            ? `实测 ${formatBytes(measuredTotal)} + 历史估算 ~${formatBytes(estTotal)}`
            : `Measured ${formatBytes(measuredTotal)} + Est. ~${formatBytes(estTotal)}`);
    } else if (source === 'estimated') {
        parts.push(zh
            ? `历史估算 · 上行 ~${formatBytes(effectiveUp)} · 下行 ~${formatBytes(effectiveDown)}`
            : `Est. · Up ~${formatBytes(effectiveUp)} · Down ~${formatBytes(effectiveDown)}`);
    } else {
        parts.push(zh ? '上行 0 B · 下行 0 B' : 'Up 0 B · Down 0 B');
    }
    if (syncTotal > 0) {
        parts.push(zh ? `同步 ${formatBytes(syncTotal)}` : `Sync ${formatBytes(syncTotal)}`);
    }
    if (attBytes > 0) {
        parts.push(zh ? `附件 ${formatBytes(attBytes)}（独立）` : `Files ${formatBytes(attBytes)} (separate)`);
    }

    return {
        inlineValue,
        cardTitle,
        cardPrimary,
        cardSecondary: parts.join(' · '),
    };
}

export function TeamUserAnalyticsSection({
    range,
    refreshTick,
}: {
    range: UsageTimeRange;
    refreshTick: number;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = isChineseLanguage(getCurrentLanguage());
    const sharingOverview = useAdminSharingOverview(0);
    const [users, setUsers] = React.useState<TeamUserUsageRow[]>([]);
    const [loading, setLoading] = React.useState<boolean>(true);
    const [error, setError] = React.useState<string>('');
    const [expandedAccountId, setExpandedAccountId] = React.useState<string | null>(null);
    const [showAllTeamModels, setShowAllTeamModels] = React.useState<boolean>(false);

    React.useEffect(() => {
        let alive = true;
        setLoading(true);
        setError('');
        void fetchTeamUsageBreakdown(range.start, range.end)
            .then((res) => {
                if (!alive) return;
                setUsers(res.users);
                setExpandedAccountId((prev) => {
                    if (prev && res.users.some((u) => u.accountId === prev)) return prev;
                    return res.users[0]?.accountId ?? null;
                });
            })
            .catch((e) => {
                if (!alive) return;
                setError(e instanceof Error ? e.message : t('lmc.usage.unavailableShort'));
            })
            .finally(() => {
                if (alive) setLoading(false);
            });
        return () => {
            alive = false;
        };
    }, [range.start, range.end, refreshTick]);

    const teamSummary = React.useMemo(() => {
        let totalTokens = 0;
        let totalRequests = 0;
        let activeMembers = 0;
        let totalAiTrafficBytes = 0;
        const modelMap = new Map<string, { engine: string; model: string; tokens: number; requests: number; users: number }>();
        for (const u of users) {
            totalTokens += u.totals.totalTokens;
            totalRequests += u.totals.requests;
            if (u.totals.totalTokens > 0 || u.totals.requests > 0) activeMembers += 1;
            totalAiTrafficBytes += u.traffic.effectiveAiBytes ?? u.traffic.totalBytes ?? 0;
            for (const m of u.models) {
                const key = `${m.engine}:${m.model}`;
                const prev = modelMap.get(key) ?? { engine: m.engine, model: m.model, tokens: 0, requests: 0, users: 0 };
                prev.tokens += m.tokens;
                prev.requests += m.requests;
                prev.users += 1;
                modelMap.set(key, prev);
            }
        }
        const models = Array.from(modelMap.values()).sort((a, b) => b.tokens - a.tokens);
        return { totalTokens, totalRequests, activeMembers, totalAiTrafficBytes, models };
    }, [users]);

    if (loading && users.length === 0) {
        return (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8 }}>
                <ActivityIndicator size="small" />
                <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary }}>{t('lmc.usage.loadingRecords')}</Text>
            </View>
        );
    }

    if (error && users.length === 0) {
        return (
            <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary }}>{error}</Text>
        );
    }

    if (users.length === 0) {
        return (
            <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary }}>{t('lmc.usage.teamUsersEmpty')}</Text>
        );
    }

    const maxTeamTokens = Math.max(1, ...users.map((u) => u.totals.totalTokens));
    const visibleTeamModels = showAllTeamModels ? teamSummary.models : teamSummary.models.slice(0, 5);

    return (
        <View style={{ gap: 10 }} testID="team-user-analytics-section">
            {/* Team aggregate summary + model distribution */}
            <View
                testID="team-usage-summary-card"
                style={{
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: theme.dark ? 'rgba(0,96,240,0.08)' : '#F4F7FC',
                    padding: 12,
                    gap: 10,
                }}
            >
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Text style={{ fontSize: 13.5, fontWeight: '600', color: theme.colors.text }}>
                            {t('lmc.usage.teamSummaryTitle')}
                        </Text>
                        <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary }}>
                            {t('lmc.usage.teamSummaryActiveMembers', { count: teamSummary.activeMembers })}
                        </Text>
                    </View>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', rowGap: 8, columnGap: 16 }}>
                        <MetricInline label={t('lmc.usage.teamColTokens')} value={compactTokens(teamSummary.totalTokens)} />
                        <MetricInline label={t('lmc.usage.teamColRequests')} value={`${teamSummary.totalRequests}`} />
                        <MetricInline label={zh ? 'AI 流量' : 'AI Traffic'} value={formatBytes(teamSummary.totalAiTrafficBytes)} />
                    </View>
                </View>

                {teamSummary.models.length > 0 && (
                    <View style={{ gap: 6, paddingTop: 8, borderTopWidth: 1, borderTopColor: colors.border }}>
                        <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
                            {t('lmc.usage.teamSummaryModels')}
                        </Text>
                        {visibleTeamModels.map((m) => {
                            const pct = Math.min(100, (m.tokens / Math.max(1, teamSummary.totalTokens)) * 100);
                            return (
                                <View key={`team:${m.engine}:${m.model}`} style={{ gap: 4 }}>
                                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                        <Text numberOfLines={1} style={{ flex: 1, fontSize: 12, color: theme.colors.text }}>
                                            {ENGINE_LABELS[m.engine] ?? m.engine} · {m.model}
                                        </Text>
                                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary, fontVariant: ['tabular-nums'] }}>
                                            {compactTokens(m.tokens)} ({m.requests})
                                        </Text>
                                    </View>
                                    <View style={{ height: 4, borderRadius: 2, backgroundColor: colors.border }}>
                                        <View
                                            style={{
                                                height: 4,
                                                width: `${pct}%`,
                                                borderRadius: 2,
                                                backgroundColor: ENGINE_COLORS[m.engine] ?? colors.brand,
                                            }}
                                        />
                                    </View>
                                </View>
                            );
                        })}
                        {teamSummary.models.length > 5 && (
                            <Pressable accessibilityRole="button" onPress={() => setShowAllTeamModels((v) => !v)} style={{ alignSelf: 'flex-start', paddingTop: 2 }}>
                                <Text style={{ fontSize: 12, fontWeight: '500', color: colors.brandInk }}>
                                    {showAllTeamModels ? t('lmc.usage.collapseModels') : t('lmc.usage.showAllModels', { count: teamSummary.models.length })}
                                </Text>
                            </Pressable>
                        )}
                    </View>
                )}
            </View>
            {users.map((user) => {
                const expanded = expandedAccountId === user.accountId;
                const engineEntries = Object.entries(user.engines).sort((a, b) => b[1].tokens - a[1].tokens);
                const maxHourReq = Math.max(1, ...user.hourlyActivity.map((h) => h.requests));
                const maxHourTok = Math.max(1, ...user.hourlyActivity.map((h) => h.tokens));
                const tokenSharePct = Math.min(100, (user.totals.totalTokens / maxTeamTokens) * 100);
                const liveMemberLabel = sharingOverview.loaded ? sharingOverview.memberNameById[user.accountId] : undefined;
                const displayUsername = liveMemberLabel || formatMemberUsernameWithNote(user.username, user.adminNote);
                const trafficView = formatTeamTrafficSummary(user.traffic, zh);

                return (
                    <View
                        key={user.accountId}
                        style={{
                            borderRadius: 12,
                            borderWidth: 1,
                            borderColor: expanded ? colors.brand : colors.border,
                            backgroundColor: theme.dark ? 'rgba(255,255,255,0.025)' : '#F9FAFC',
                            overflow: 'hidden',
                        }}
                    >
                        <Pressable
                            accessibilityRole="button"
                            accessibilityState={{ expanded }}
                            onPress={() => setExpandedAccountId(expanded ? null : user.accountId)}
                            style={{ padding: 12, gap: 8 }}
                        >
                            {/* Header row: user identity + core KPI pills */}
                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', rowGap: 10, columnGap: 12 }}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1, minWidth: 0 }}>
                                    <SmoothChevron
                                        expanded={expanded}
                                        mode="forward-down"
                                        size={15}
                                        color={theme.colors.textSecondary}
                                    />
                                    <Text style={{ fontSize: 14, fontWeight: '600', color: theme.colors.text }}>
                                        {displayUsername}
                                    </Text>
                                    <View
                                        style={{
                                            paddingHorizontal: 7,
                                            paddingVertical: 1.5,
                                            borderRadius: 999,
                                            borderWidth: 1,
                                            borderColor: user.role === 'admin'
                                                ? colors.brand
                                                : user.role === 'co_admin'
                                                    ? (theme.dark ? 'rgba(74,222,128,0.45)' : 'rgba(22,163,74,0.35)')
                                                    : colors.border,
                                            backgroundColor: user.role === 'admin'
                                                ? (theme.dark ? 'rgba(0,96,240,0.22)' : 'rgba(0,96,240,0.08)')
                                                : user.role === 'co_admin'
                                                    ? (theme.dark ? 'rgba(22,163,74,0.22)' : 'rgba(22,163,74,0.1)')
                                                    : 'transparent',
                                        }}
                                    >
                                        <Text
                                            style={{
                                                fontSize: 10.5,
                                                fontWeight: '600',
                                                color: user.role === 'admin'
                                                    ? colors.brandInk
                                                    : user.role === 'co_admin'
                                                        ? (theme.dark ? '#86EFAC' : '#15803D')
                                                        : theme.colors.textSecondary,
                                            }}
                                        >
                                            {user.role === 'admin'
                                                ? t('lmc.sharing.roleAdmin')
                                                : user.role === 'co_admin'
                                                    ? t('lmc.sharing.roleCoAdmin')
                                                    : t('lmc.sharing.roleMember')}
                                        </Text>
                                    </View>
                                    {!user.enabled && (
                                        <Text style={{ fontSize: 11, color: theme.colors.textDestructive }}>
                                            {t('lmc.sharing.disabledBadge')}
                                        </Text>
                                    )}
                                </View>

                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', rowGap: 8, columnGap: 16, maxWidth: '100%', minWidth: 0, flexShrink: 1 }}>
                                    <MetricInline label={t('lmc.usage.teamColTokens')} value={compactTokens(user.totals.totalTokens)} />
                                    <MetricInline
                                        label={t('lmc.usage.teamColRequests')}
                                        value={`${user.totals.requests} (${user.frequency.requestsPerHour}/h)`}
                                    />
                                    <MetricInline
                                        label={t('lmc.usage.teamColMemory')}
                                        value={formatMemMb(user.memory.liveMemoryBytes || user.memory.peakMemoryBytes)}
                                    />
                                    <MetricInline
                                        label={zh ? 'AI 流量' : 'AI Traffic'}
                                        value={trafficView.inlineValue}
                                    />
                                    <MetricInline
                                        label={t('lmc.usage.teamColPeakHour')}
                                        value={peakActiveHourLabel(user.hourlyActivity)}
                                    />
                                </View>
                            </View>

                            {/* Relative token bar */}
                            <View style={{ height: 4, borderRadius: 2, backgroundColor: colors.border, overflow: 'hidden' }}>
                                <View style={{ height: 4, width: `${tokenSharePct}%`, backgroundColor: colors.brand, borderRadius: 2 }} />
                            </View>
                        </Pressable>

                        <SmoothCollapsible expanded={expanded} unmountWhenCollapsed>
                            <View
                                style={{
                                    paddingHorizontal: 14,
                                    paddingBottom: 14,
                                    paddingTop: 10,
                                    borderTopWidth: 1,
                                    borderTopColor: colors.border,
                                    gap: 14,
                                }}
                            >
                                {/* Row 1: Memory, Traffic, Request Frequency cards */}
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                                    <DetailMetricCard
                                        title={t('lmc.usage.teamMemoryCardTitle')}
                                        primary={formatMemMb(user.memory.liveMemoryBytes)}
                                        secondary={t('lmc.usage.teamMemoryDetail', {
                                            peak: formatMemMb(user.memory.peakMemoryBytes),
                                            sessions: user.memory.activeSessions,
                                        })}
                                    />
                                    <DetailMetricCard
                                        title={trafficView.cardTitle}
                                        primary={trafficView.cardPrimary}
                                        secondary={trafficView.cardSecondary}
                                    />
                                    <DetailMetricCard
                                        title={t('lmc.usage.teamFreqCardTitle')}
                                        primary={`${user.totals.requests}`}
                                        secondary={t('lmc.usage.teamFreqDetail', {
                                            avg: user.frequency.requestsPerHour,
                                            peak: user.frequency.peakRequestsPerHour,
                                            lastHour: user.frequency.requestsLastHour,
                                        })}
                                    />
                                </View>

                                {/* Row 2: CLI Engine breakdown */}
                                <View style={{ gap: 6 }}>
                                    <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
                                        {t('lmc.usage.teamCliBreakdown')}
                                    </Text>
                                    {engineEntries.length === 0 ? (
                                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>—</Text>
                                    ) : (
                                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                            {engineEntries.map(([eng, info]) => (
                                                <View
                                                    key={eng}
                                                    style={{
                                                        flexDirection: 'row',
                                                        alignItems: 'center',
                                                        gap: 6,
                                                        paddingHorizontal: 10,
                                                        paddingVertical: 5,
                                                        borderRadius: 9,
                                                        borderWidth: 1,
                                                        borderColor: colors.border,
                                                        backgroundColor: theme.colors.surface,
                                                    }}
                                                >
                                                    <ProviderIcon kind={eng} size={13} />
                                                    <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.text }}>
                                                        {ENGINE_LABELS[eng] ?? eng}
                                                    </Text>
                                                    <Text style={{ fontSize: 12, color: theme.colors.textSecondary, fontVariant: ['tabular-nums'] }}>
                                                        {compactTokens(info.tokens)} · {info.requests} req
                                                    </Text>
                                                </View>
                                            ))}
                                        </View>
                                    )}
                                </View>

                                {/* Row 3: Model usage breakdown */}
                                <View style={{ gap: 6 }}>
                                    <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
                                        {t('lmc.usage.teamModelBreakdown')}
                                    </Text>
                                    {user.models.length === 0 ? (
                                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>{t('lmc.usage.noModelRecords')}</Text>
                                    ) : (
                                        <View style={{ gap: 6 }}>
                                            {user.models.slice(0, 6).map((m) => {
                                                const pct = Math.min(100, (m.tokens / Math.max(1, user.totals.totalTokens)) * 100);
                                                return (
                                                    <View key={`${m.engine}:${m.model}`} style={{ gap: 4 }}>
                                                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                                            <Text numberOfLines={1} style={{ flex: 1, fontSize: 12, color: theme.colors.text }}>
                                                                {ENGINE_LABELS[m.engine] ?? m.engine} · {m.model}
                                                            </Text>
                                                            <Text style={{ fontSize: 12, color: theme.colors.textSecondary, fontVariant: ['tabular-nums'] }}>
                                                                {compactTokens(m.tokens)} ({m.requests})
                                                            </Text>
                                                        </View>
                                                        <View style={{ height: 4, borderRadius: 2, backgroundColor: colors.border }}>
                                                            <View
                                                                style={{
                                                                    height: 4,
                                                                    width: `${pct}%`,
                                                                    borderRadius: 2,
                                                                    backgroundColor: ENGINE_COLORS[m.engine] ?? colors.brand,
                                                                }}
                                                            />
                                                        </View>
                                                    </View>
                                                );
                                            })}
                                        </View>
                                    )}
                                </View>

                                {/* Row 4: 24-Hour Active Hours Heatmap */}
                                <View style={{ gap: 6 }}>
                                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                                        <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
                                            {t('lmc.usage.teamActiveHoursTitle')}
                                        </Text>
                                        <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary }}>
                                            {t('lmc.usage.teamPeakWindow', { window: peakActiveHourLabel(user.hourlyActivity) })}
                                        </Text>
                                    </View>
                                    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 3, height: 46 }}>
                                        {user.hourlyActivity.map((slot) => {
                                            const ratio = slot.requests > 0
                                                ? slot.requests / maxHourReq
                                                : (slot.tokens > 0 ? slot.tokens / maxHourTok : 0);
                                            const barH = Math.max(3, Math.round(ratio * 34));
                                            return (
                                                <View key={slot.hour} style={{ flex: 1, alignItems: 'center', gap: 3 }}>
                                                    <View
                                                        style={{
                                                            width: '100%',
                                                            height: barH,
                                                            borderRadius: 2,
                                                            backgroundColor: ratio > 0
                                                                ? colors.brand
                                                                : colors.border,
                                                            opacity: ratio > 0 ? Math.max(0.28, ratio) : 0.45,
                                                        }}
                                                    />
                                                    {slot.hour % 4 === 0 ? (
                                                        <Text style={{ fontSize: 9.5, color: theme.colors.textSecondary, fontVariant: ['tabular-nums'] }}>
                                                            {String(slot.hour).padStart(2, '0')}
                                                        </Text>
                                                    ) : (
                                                        <Text style={{ fontSize: 9.5, color: 'transparent' }}>0</Text>
                                                    )}
                                                </View>
                                            );
                                        })}
                                    </View>
                                </View>
                            </View>
                        </SmoothCollapsible>
                    </View>
                );
            })}
        </View>
    );
}

function MetricInline({ label, value }: { label: string; value: string }) {
    const { theme } = useUnistyles();
    return (
        <View style={{ alignItems: 'flex-start', minWidth: 64, maxWidth: '100%' }}>
            <Text style={{ fontSize: 10.5, color: theme.colors.textSecondary }}>{label}</Text>
            <Text style={{ fontSize: 12.5, fontWeight: '600', color: theme.colors.text, fontVariant: ['tabular-nums'] }}>
                {value}
            </Text>
        </View>
    );
}

function DetailMetricCard({ title, primary, secondary }: { title: string; primary: string; secondary: string }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <View
            style={{
                flexGrow: 1,
                flexBasis: 190,
                minWidth: 0,
                maxWidth: '100%',
                padding: 10,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: theme.colors.surface,
                gap: 4,
            }}
        >
            <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary }}>{title}</Text>
            <Text style={{ fontSize: 17, fontWeight: '600', color: theme.colors.text, fontVariant: ['tabular-nums'] }}>
                {primary}
            </Text>
            <Text style={{ fontSize: 11, color: theme.colors.textSecondary }}>{secondary}</Text>
        </View>
    );
}
