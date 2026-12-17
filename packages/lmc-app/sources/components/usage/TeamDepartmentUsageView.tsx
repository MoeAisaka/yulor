import * as React from 'react';
import { View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { ProviderIcon } from '@/components/ProviderIcon';
import { lmcColors } from '@/components/lmc/lmcColors';
import { SmoothChevron, SmoothCollapsible } from '@/components/lmc/SmoothCollapsible';
import { compactTokens } from '@/sync/usageAnalytics';
import type { TeamUserUsageRow } from '@/sync/apiUsage';
import { departmentMembers, sharePctOf, userAiTrafficBytes, type DepartmentUsageCard } from '@/utils/lmc/departmentUsage';
import { t } from '@/text';

const ENGINE_COLORS: Record<string, string> = { claude: '#DE7358', codex: '#0060F0', agy: '#4D9C78' };
const ENGINE_LABELS: Record<string, string> = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity' };

export function formatUsageBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    if (bytes < 1024) return `${Math.round(bytes)} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

const pct = (value: number) => `${(Number.isFinite(value) ? value : 0).toFixed(1)}%`;

function Metric({ label, value }: { label: string; value: string }) {
    const { theme } = useUnistyles();
    return (
        <View style={{ alignItems: 'flex-start', minWidth: 64, maxWidth: '100%' }}>
            <Text style={{ fontSize: 11, color: theme.colors.textSecondary }}>{label}</Text>
            <Text style={{ fontSize: 13, fontWeight: '600', color: theme.colors.text, fontVariant: ['tabular-nums'] }}>{value}</Text>
        </View>
    );
}

/** A quiet name / figures line used for sub-departments and members inside an expanded card. */
function BreakdownLine({ testID, name, detail, tokens, share }: { testID?: string; name: string; detail: string; tokens: number; share: number }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <View testID={testID} style={{ gap: 4 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', columnGap: 10, rowGap: 2 }}>
                <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 0 }}>
                    <Text style={{ fontSize: 13, color: theme.colors.text }}>{name}</Text>
                    {detail ? <Text style={{ fontSize: 11, color: theme.colors.textSecondary }}>{detail}</Text> : null}
                </View>
                <Text style={{ fontSize: 12, color: theme.colors.textSecondary, fontVariant: ['tabular-nums'] }}>
                    {compactTokens(tokens)} · {pct(share)}
                </Text>
            </View>
            <View style={{ height: 3, borderRadius: 2, backgroundColor: colors.border, overflow: 'hidden' }}>
                <View style={{ height: 3, width: `${Math.min(100, Math.max(0, share))}%`, backgroundColor: colors.brand, borderRadius: 2 }} />
            </View>
        </View>
    );
}

/**
 * One card per department: headcount, tokens, requests, sessions, AI traffic and the
 * share of the team. Expanding shows the token split, engines and models, the
 * sub-departments and the members behind the numbers.
 */
export function TeamDepartmentUsageView({
    cards,
    users,
    teamTokens,
    memberName,
}: {
    cards: readonly DepartmentUsageCard[];
    users: readonly TeamUserUsageRow[];
    teamTokens: number;
    memberName: (user: TeamUserUsageRow) => string;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [expandedKey, setExpandedKey] = React.useState<string | null>(null);
    React.useEffect(() => {
        setExpandedKey((prev) => (prev && cards.some((card) => card.key === prev) ? prev : null));
    }, [cards]);
    const sectionTitle = { fontSize: 12, fontWeight: '600' as const, color: theme.colors.textSecondary };

    return (
        <View style={{ gap: 10 }} testID="team-department-usage-view" accessibilityLabel={t('orgAccess.usage.summaryTitle')}>
            {cards.map((card) => {
                const expanded = expandedKey === card.key;
                const engines = Object.entries(card.engines).sort((a, b) => b[1].tokens - a[1].tokens);
                const members = expanded ? departmentMembers(card, users) : [];
                return (
                    <View
                        key={card.key}
                        testID={`team-department-card-${card.deptId}`}
                        style={{
                            borderRadius: 12,
                            borderWidth: 1,
                            borderColor: expanded ? colors.brand : colors.border,
                            backgroundColor: theme.dark ? 'rgba(255,255,255,0.025)' : '#F9FAFC',
                            overflow: 'hidden',
                        }}
                    >
                        <Pressable
                            dataSet={{ yulorHover: 'inset' }}
                            accessibilityRole="button"
                            accessibilityLabel={card.path}
                            accessibilityState={{ expanded }}
                            onPress={() => setExpandedKey(expanded ? null : card.key)}
                            style={{ padding: 12, gap: 8 }}
                        >
                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', rowGap: 10, columnGap: 12 }}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1, minWidth: 0 }}>
                                    <SmoothChevron expanded={expanded} mode="forward-down" size={15} color={theme.colors.textSecondary} />
                                    <View style={{ flexShrink: 1, minWidth: 0 }}>
                                        <Text style={{ fontSize: 14, fontWeight: '600', color: card.isUnassigned ? theme.colors.textSecondary : theme.colors.text }}>
                                            {card.path}
                                        </Text>
                                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                                            {t('orgAccess.usage.membersActive', { count: card.memberCount, active: card.activeMemberCount })}
                                        </Text>
                                    </View>
                                </View>
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', rowGap: 8, columnGap: 16, maxWidth: '100%', minWidth: 0, flexShrink: 1 }}>
                                    <Metric label={t('lmc.usage.teamColTokens')} value={compactTokens(card.totals.totalTokens)} />
                                    <Metric label={t('orgAccess.usage.share')} value={pct(card.sharePct)} />
                                    <Metric label={t('lmc.usage.teamColRequests')} value={`${card.totals.requests}`} />
                                    <Metric label={t('orgAccess.usage.sessions')} value={`${card.totals.sessions}`} />
                                    <Metric label={t('orgAccess.usage.aiTraffic')} value={formatUsageBytes(card.aiTrafficBytes)} />
                                </View>
                            </View>
                            <View style={{ height: 4, borderRadius: 2, backgroundColor: colors.border, overflow: 'hidden' }}>
                                <View style={{ height: 4, width: `${Math.min(100, Math.max(0, card.sharePct))}%`, backgroundColor: colors.brand, borderRadius: 2 }} />
                            </View>
                        </Pressable>

                        <SmoothCollapsible expanded={expanded} unmountWhenCollapsed>
                            <View style={{ paddingHorizontal: 14, paddingBottom: 14, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border, gap: 14 }}>
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 8, columnGap: 16 }}>
                                    <Metric label={t('orgAccess.usage.input')} value={compactTokens(card.totals.input)} />
                                    <Metric label={t('orgAccess.usage.output')} value={compactTokens(card.totals.output)} />
                                    <Metric label={t('orgAccess.usage.cacheRead')} value={compactTokens(card.totals.cacheRead)} />
                                    <Metric label={t('orgAccess.usage.cacheWrite')} value={compactTokens(card.totals.cacheWrite)} />
                                </View>

                                <View style={{ gap: 6 }}>
                                    <Text style={sectionTitle}>{t('lmc.usage.teamCliBreakdown')}</Text>
                                    {engines.length === 0 ? (
                                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>—</Text>
                                    ) : (
                                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                            {engines.map(([engine, info]) => (
                                                <View
                                                    key={engine}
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
                                                    <ProviderIcon kind={engine} size={13} />
                                                    <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.text }}>{ENGINE_LABELS[engine] ?? engine}</Text>
                                                    <Text style={{ fontSize: 12, color: theme.colors.textSecondary, fontVariant: ['tabular-nums'] }}>
                                                        {compactTokens(info.tokens)} · {info.requests} req
                                                    </Text>
                                                </View>
                                            ))}
                                        </View>
                                    )}
                                </View>

                                {card.models.length > 0 ? (
                                    <View style={{ gap: 6 }}>
                                        <Text style={sectionTitle}>{t('lmc.usage.teamModelBreakdown')}</Text>
                                        {card.models.slice(0, 6).map((model) => {
                                            const width = Math.min(100, (model.tokens / Math.max(1, card.totals.totalTokens)) * 100);
                                            return (
                                                <View key={`${model.engine}:${model.model}`} style={{ gap: 4 }}>
                                                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                                        <Text numberOfLines={1} style={{ flex: 1, fontSize: 12, color: theme.colors.text }}>
                                                            {ENGINE_LABELS[model.engine] ?? model.engine} · {model.model}
                                                        </Text>
                                                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary, fontVariant: ['tabular-nums'] }}>
                                                            {compactTokens(model.tokens)} ({model.requests})
                                                        </Text>
                                                    </View>
                                                    <View style={{ height: 4, borderRadius: 2, backgroundColor: colors.border }}>
                                                        <View style={{ height: 4, width: `${width}%`, borderRadius: 2, backgroundColor: ENGINE_COLORS[model.engine] ?? colors.brand }} />
                                                    </View>
                                                </View>
                                            );
                                        })}
                                    </View>
                                ) : null}

                                {card.subDepartments.length > 0 ? (
                                    <View style={{ gap: 8 }}>
                                        <Text style={sectionTitle}>{t('orgAccess.usage.subDepartments')}</Text>
                                        {card.subDepartments.map((sub) => (
                                            <BreakdownLine
                                                key={sub.deptId}
                                                testID={`team-department-sub-${sub.deptId}`}
                                                name={sub.deptPath || sub.name}
                                                detail={t('orgAccess.usage.membersActive', { count: sub.memberCount, active: sub.activeMemberCount })}
                                                tokens={sub.totals.totalTokens}
                                                share={sub.sharePct}
                                            />
                                        ))}
                                    </View>
                                ) : null}

                                <View style={{ gap: 8 }}>
                                    <Text style={sectionTitle}>{t('orgAccess.usage.members')}</Text>
                                    {members.length === 0 ? (
                                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>{t('orgAccess.usage.noMembers')}</Text>
                                    ) : members.map((user) => (
                                        <BreakdownLine
                                            key={user.accountId}
                                            testID={`team-department-member-${user.accountId}`}
                                            name={memberName(user)}
                                            detail={[
                                                `${user.totals.requests} req`,
                                                `${t('orgAccess.usage.sessions')} ${user.totals.sessions}`,
                                                formatUsageBytes(userAiTrafficBytes(user)),
                                            ].join(' · ')}
                                            tokens={user.totals.totalTokens}
                                            share={sharePctOf(user.totals.totalTokens, teamTokens)}
                                        />
                                    ))}
                                </View>
                            </View>
                        </SmoothCollapsible>
                    </View>
                );
            })}
        </View>
    );
}
