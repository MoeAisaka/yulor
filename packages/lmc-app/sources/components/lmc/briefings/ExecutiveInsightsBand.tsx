import * as React from 'react';
import { Linking, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import type {
    ExecutiveEfficiencySummary,
    ExecutiveHomeConfig,
    ExecutiveInfraLedger,
    ExecutiveInfraProject,
    ExecutiveInfraServer,
    ExecutiveLeverageSummary,
} from '@/sync/apiBriefings';
import { summarizeProjectRepoCoverage } from './executiveHomePrompts';
import { ExecutiveInfraModal } from './ExecutiveInfraModal';
import { SectionHeading } from './loungeControls';
import { Reveal } from './loungeMotion';
import { figures, isZh, serif, useLoungePalette, webData } from './loungeTheme';

interface Props {
    config: ExecutiveHomeConfig;
    width: number;
    onAsk?: (question: string, key: string) => void;
}

export function ExecutiveInsightsBand({ config, width, onAsk }: Props) {
    const hasEfficiency = Boolean(config.efficiencySummary);
    const hasLeverage = Boolean(config.leverageSummary);
    const hasInfra = Boolean(config.infraLedger && (config.infraLedger.servers.length > 0 || config.infraLedger.projects.length > 0));
    if (!hasEfficiency && !hasLeverage && !hasInfra) return null;

    const wide = width >= 920;
    const gap = wide ? 28 : 20;

    return (
        <View testID="executive-insights-band" style={{ gap: wide ? 44 : 32 }}>
            {hasEfficiency || hasLeverage ? (
                <View style={{ flexDirection: wide && hasEfficiency && hasLeverage ? 'row' : 'column', gap, alignItems: 'stretch' }}>
                    {config.efficiencySummary ? (
                        <View style={{ flex: wide && hasLeverage ? 1.15 : undefined, minWidth: 0 }}>
                            <EfficiencySummaryCard summary={config.efficiencySummary} width={wide && hasLeverage ? Math.floor((width - gap) * 0.53) : width} />
                        </View>
                    ) : null}
                    {config.leverageSummary ? (
                        <View style={{ flex: wide && hasEfficiency ? 1 : undefined, minWidth: 0 }}>
                            <LeverageSummaryCard summary={config.leverageSummary} />
                        </View>
                    ) : null}
                </View>
            ) : null}
            {hasInfra && config.infraLedger ? (
                <InfraMonitorSection ledger={config.infraLedger} width={width} onAsk={onAsk} />
            ) : null}
        </View>
    );
}

function EfficiencySummaryCard({ summary, width }: { summary: ExecutiveEfficiencySummary; width: number }) {
    const c = useLoungePalette();
    const zh = isZh();
    const totalTierCount = summary.depthTiers.reduce((acc, item) => acc + item.count, 0);

    return (
        <Reveal testID="executive-efficiency-card" style={{ flex: 1, borderRadius: 16, padding: width >= 500 ? 24 : 18, backgroundColor: c.paper, borderWidth: 1, borderColor: c.line, gap: 18 }}>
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
        </Reveal>
    );
}

function LeverageSummaryCard({ summary }: { summary: ExecutiveLeverageSummary }) {
    const c = useLoungePalette();
    const zh = isZh();
    const [dim, setDim] = React.useState<'department' | 'role'>(summary.byDepartment.length > 0 ? 'department' : 'role');
    const shares = dim === 'department' ? summary.byDepartment : summary.byRole;

    return (
        <Reveal testID="executive-leverage-card" style={{ flex: 1, borderRadius: 16, padding: 22, backgroundColor: c.paper, borderWidth: 1, borderColor: c.line, gap: 18 }}>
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
        </Reveal>
    );
}

function InfraMonitorSection({ ledger, width, onAsk }: { ledger: ExecutiveInfraLedger; width: number; onAsk?: (q: string, k: string) => void }) {
    const c = useLoungePalette();
    const zh = isZh();
    const columns = width >= 960 ? 3 : width >= 620 ? 2 : 1;
    const gap = 16;
    const cardWidth = columns === 1 ? width : Math.floor((width - gap * (columns - 1)) / columns);
    const repoStats = React.useMemo(() => summarizeProjectRepoCoverage(ledger.projects), [ledger.projects]);

    const openServer = (server: ExecutiveInfraServer) => {
        const nodeProjects = ledger.projects.filter((p) => p.serverId === server.id || p.serverName === server.name);
        Modal.show({
            component: ExecutiveInfraModal,
            props: { server, projects: nodeProjects },
            blurBackdrop: true,
        });
    };

    const openExternal = (url: string) => {
        if (!/^https?:\/\//i.test(url)) return;
        void Linking.openURL(url).catch(() => {});
    };

    return (
        <View testID="executive-infra-section" style={{ gap: 24 }}>
            <SectionHeading
                small
                title={zh ? '公司自有内网服务器与部署项目台账' : 'Company Servers & Deployed Projects'}
                aside={
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 14, backgroundColor: c.soft }}>
                        <Ionicons name="shield-checkmark-outline" size={14} color={c.live} />
                        <Text style={{ fontSize: 12, lineHeight: 18, color: c.sub }}>
                            {ledger.dataSovereigntyNote || (zh ? '全员数据安全存储在公司自有内网服务器' : 'All team data stays on company-owned intranet servers')}
                        </Text>
                    </View>
                }
            />

            {ledger.servers.length > 0 ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap }}>
                    {ledger.servers.map((srv) => {
                        const statusColor = srv.liveStatus === 'online'
                            ? c.live
                            : srv.liveStatus === 'degraded'
                                ? c.accent
                                : srv.liveStatus === 'offline'
                                    ? '#DC2626'
                                    : c.mute;
                        const statusText = srv.liveStatus === 'online'
                            ? (zh ? '在线' : 'Online')
                            : srv.liveStatus === 'degraded'
                                ? (zh ? '高载' : 'Busy')
                                : srv.liveStatus === 'offline'
                                    ? (zh ? '离线' : 'Offline')
                                    : (zh ? '未知' : 'Unknown');
                        return (
                            <Pressable key={srv.id} testID={`infra-server-${srv.id}`} accessibilityRole="button" onPress={() => openServer(srv)}
                                {...webData({ lmcLoungeCard: 'true' })}
                                style={{ width: cardWidth, borderRadius: 14, padding: 16, backgroundColor: c.paper, borderWidth: 1, borderColor: c.line, gap: 12 }}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                    <View style={{ flex: 1, minWidth: 0 }}>
                                        <Text numberOfLines={1} style={{ fontSize: 15, lineHeight: 22, color: c.ink, ...Typography.default('semiBold') }}>{srv.name}</Text>
                                        <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 17, color: c.mute }}>{[srv.role, srv.hostHint].filter(Boolean).join(' · ')}</Text>
                                    </View>
                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10, backgroundColor: c.soft }}>
                                        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: statusColor }} />
                                        <Text style={{ fontSize: 11, lineHeight: 15, color: c.ink }}>{statusText}</Text>
                                    </View>
                                </View>

                                <View style={{ gap: 6 }}>
                                    {[
                                        { label: 'CPU', pct: srv.cpuPercent },
                                        { label: zh ? '内存' : 'RAM', pct: srv.ramPercent },
                                        { label: zh ? '存储' : 'Disk', pct: srv.diskPercent },
                                    ].filter((m) => m.pct !== null).map((m) => (
                                        <View key={m.label} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                            <Text style={{ width: 32, fontSize: 11, lineHeight: 16, color: c.mute }}>{m.label}</Text>
                                            <View style={{ flex: 1, height: 5, borderRadius: 3, backgroundColor: c.soft, overflow: 'hidden' }}>
                                                <View style={{ width: `${Math.max(3, Math.min(100, m.pct!))}%`, height: '100%', borderRadius: 3, backgroundColor: m.pct! >= 85 ? c.accent : c.ink }} />
                                            </View>
                                            <Text style={{ width: 32, textAlign: 'right', fontSize: 11, lineHeight: 16, color: c.sub, fontVariant: ['tabular-nums'] }}>{m.pct}%</Text>
                                        </View>
                                    ))}
                                </View>

                                <View style={{ gap: 4 }}>
                                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                                        <Text style={{ fontSize: 11, lineHeight: 15, color: c.mute }}>{zh ? '近 24 小时稳定性' : '24h Stability'}</Text>
                                        <Text style={{ fontSize: 11, lineHeight: 15, color: c.sub }}>{zh ? '点选查权限与备份 ↗' : 'Inspect details ↗'}</Text>
                                    </View>
                                    <View style={{ flexDirection: 'row', gap: 2, height: 14, alignItems: 'stretch' }}>
                                        {srv.stability24h.slice(-24).map((slot, idx) => (
                                            <View key={idx} style={{ flex: 1, borderRadius: 2, backgroundColor: slot === 'ok' ? c.live : slot === 'warn' ? c.accent : slot === 'down' ? '#DC2626' : c.line, opacity: slot === 'ok' ? 0.8 : slot === 'unknown' ? 0.55 : 1 }} />
                                        ))}
                                    </View>
                                </View>
                            </Pressable>
                        );
                    })}
                </View>
            ) : null}

            {ledger.projects.length > 0 ? (
                <View testID="executive-project-ledger" style={{ borderRadius: 16, backgroundColor: c.paper, borderWidth: 1, borderColor: c.line, overflow: 'hidden' }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingHorizontal: 18, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: c.line }}>
                        <Text style={{ fontSize: 16, lineHeight: 22, color: c.ink, ...serif }}>
                            {zh ? '服务器部署项目台账' : 'Deployed Project Ledger'}
                        </Text>
                        <Text style={{ fontSize: 12, lineHeight: 18, color: repoStats.unlinked > 0 ? c.accent : c.mute, fontVariant: ['tabular-nums'] }}>
                            {zh
                                ? `共 ${repoStats.total} 项 · 已关联云效仓库 ${repoStats.linked} 项${repoStats.unlinked > 0 ? ` · 待关联 ${repoStats.unlinked} 项` : ''}`
                                : `${repoStats.total} projects · ${repoStats.linked} linked repos${repoStats.unlinked > 0 ? ` · ${repoStats.unlinked} unlinked` : ''}`}
                        </Text>
                    </View>
                    {ledger.projects.map((proj, index) => (
                        <ProjectRow key={proj.id} project={proj} first={index === 0} wide={width >= 760} onOpenRepo={openExternal} onRemind={onAsk} />
                    ))}
                </View>
            ) : null}
        </View>
    );
}

function ProjectRow({ project, first, wide, onOpenRepo, onRemind }: {
    project: ExecutiveInfraProject;
    first: boolean;
    wide: boolean;
    onOpenRepo: (url: string) => void;
    onRemind?: (q: string, k: string) => void;
}) {
    const c = useLoungePalette();
    const zh = isZh();
    const hasRepo = Boolean(project.repoUrl && /^https?:\/\//i.test(project.repoUrl.trim()));
    const statusColor = project.status === 'online' ? c.live : project.status === 'degraded' ? c.accent : c.mute;
    const statusLabel = project.status === 'online'
        ? (zh ? '运行中' : 'Running')
        : project.status === 'degraded'
            ? (zh ? '异常关注' : 'Degraded')
            : (zh ? '维护中' : 'Maintenance');

    return (
        <View testID={`infra-project-${project.id}`} style={{ flexDirection: wide ? 'row' : 'column', alignItems: wide ? 'center' : 'stretch', gap: wide ? 16 : 8, paddingHorizontal: 18, paddingVertical: 14, borderTopWidth: first ? 0 : 1, borderTopColor: c.line }}>
            <View style={{ flex: wide ? 1.5 : undefined, minWidth: 0, gap: 2 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: statusColor }} />
                    <Text numberOfLines={1} style={{ flex: 1, fontSize: 14, lineHeight: 20, color: c.ink, ...Typography.default('semiBold') }}>{project.name}</Text>
                </View>
                {project.summary ? <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: c.sub }}>{project.summary}</Text> : null}
            </View>
            <View style={{ flex: wide ? 1 : undefined, flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>
                    {project.serverName || project.serverId || '—'}
                </Text>
                <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: c.sub }}>
                    {zh ? `创建 ${project.creator} · 维护 ${project.maintainer}` : `${project.creator} / ${project.maintainer}`}
                </Text>
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: wide ? 'flex-end' : 'space-between', gap: 10 }}>
                <Text style={{ fontSize: 12, lineHeight: 18, color: statusColor }}>{statusLabel}</Text>
                {hasRepo ? (
                    <Pressable testID={`infra-project-repo-${project.id}`} accessibilityRole="link" onPress={() => onOpenRepo(project.repoUrl!)}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 12, borderWidth: 1, borderColor: c.line, backgroundColor: c.soft }}>
                        <Ionicons name="git-branch-outline" size={13} color={c.ink} />
                        <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: c.ink }}>
                            {project.repoName || (zh ? '云效仓库' : 'Repo')}
                        </Text>
                        <Ionicons name="open-outline" size={12} color={c.mute} />
                    </Pressable>
                ) : (
                    <Pressable testID={`infra-project-unlinked-${project.id}`} accessibilityRole="button"
                        onPress={() => onRemind?.(
                            zh ? `服务器项目「${project.name}」（维护人：${project.maintainer}）目前在台账中尚未关联公司云效代码仓库，请核查其代码归属并整理提醒事项。` : `Deployed project "${project.name}" (maintainer: ${project.maintainer}) has no linked organization repository yet; summarize status and reminder.`,
                            `repo-remind-${project.id}`,
                        )}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 12, borderWidth: 1, borderColor: c.accent, backgroundColor: c.soft }}>
                        <Ionicons name="alert-circle-outline" size={13} color={c.accent} />
                        <Text style={{ fontSize: 12, lineHeight: 16, color: c.accent, ...Typography.default('semiBold') }}>
                            {zh ? '待关联仓库' : 'Repo Unlinked'}
                        </Text>
                    </Pressable>
                )}
            </View>
        </View>
    );
}
