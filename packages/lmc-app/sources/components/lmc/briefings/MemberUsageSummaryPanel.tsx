/** How the team works with AI, day by day: everyone, one group, or one person. */
import * as React from 'react';
import { ActivityIndicator, ScrollView, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Svg, { Line, Rect, Text as SvgText } from 'react-native-svg';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import type { UsageDailyPoint, UsageSummaryResponse } from '@/sync/apiBriefings';
import { LoungeButton } from './loungeControls';
import { figures, isZh, serif, useLoungePalette, webStyle } from './loungeTheme';
import { EVERYONE, clockDuration, compactCount, longDuration, matchMembers, restingDay, usageChart, weekdayLabel, type UsageFilter } from './usageSummaryModel';
import { useUsageSummary } from './useUsageSummary';
import { SpecialistMetricsCard, readSpecialistMetrics } from './SpecialistMetricsCard';
import { t } from '@/text';

const FIRST_MEMBERS = { wide: 18, narrow: 8 };

export const MemberUsageSummaryPanel = React.memo(function MemberUsageSummaryPanel({ width, filter, onFilter, onOpenLeaderboard, onOpenResource }: {
    width: number;
    filter: UsageFilter;
    onFilter: (next: UsageFilter) => void;
    onOpenLeaderboard: () => void;
    onOpenResource: (resourceId: string) => void;
}) {
    const c = useLoungePalette();
    const zh = isZh();
    const { data, loading, error, retry } = useUsageSummary(filter);
    // The choices outlive a failed request, so the way back to everyone is never lost.
    const known = React.useRef<UsageSummaryResponse['filters'] | null>(null);
    if (data) known.current = data.filters;
    const account = useCurrentLmcAccount();
    // One person's page is about that person, and the staff's figures are for administrators and executives.
    const staffMetrics = (account.isAdmin || account.isExecutive) && data && data.scope.kind !== 'member' ? readSpecialistMetrics(data.specialistMetrics) : null;
    const wide = width >= 860;
    return (
        <View testID="usage-summary" style={{ width, gap: 30 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between', gap: 14 }}>
                <View style={{ flexShrink: 1, minWidth: 0, gap: 4 }}>
                    <Text accessibilityRole="header" testID="usage-title" style={{ fontSize: wide ? 30 : 24, lineHeight: wide ? 42 : 34, color: c.ink, ...serif }}>{data?.scope.label || (zh ? '成员 AI 使用情况' : 'How the team uses AI')}</Text>
                    <Text style={{ fontSize: 13, lineHeight: 20, color: c.sub }}>{data ? [data.scope.sublabel, data.scope.kind === 'member' ? null : zh ? `${data.scope.memberCount} 人，活跃 ${data.scope.activeMemberCount} 人` : `${data.scope.memberCount} people, ${data.scope.activeMemberCount} active`].filter(Boolean).join(' · ') : zh ? '按完整日统计对话与执行时长' : 'Time in conversation and execution, by whole days'}</Text>
                </View>
                <LoungeButton testID="usage-leaderboard" kind="outline" size={38} label={zh ? '查看天梯榜 →' : 'Leaderboard →'} onPress={onOpenLeaderboard} />
            </View>
            <Filters filters={known.current} filter={filter} onFilter={onFilter} wide={wide} />
            {data ? (
                <View testID="usage-body" aria-busy={loading} style={{ gap: 36, opacity: loading ? 0.55 : 1 }}>
                    <Hero data={data} width={width} onOpenLeaderboard={onOpenLeaderboard} />
                    {staffMetrics ? <SpecialistMetricsCard metrics={staffMetrics} width={width} /> : null}
                    <DailyChart daily={data.daily} width={width} note={data.methodologyNote} single={data.scope.kind === 'member'} />
                    <View style={{ flexDirection: wide ? 'row' : 'column', gap: wide ? 56 : 36 }}>
                        <View style={{ width: wide ? Math.floor((width - 56) * 0.36) : width }}><Quota percent={data.metrics.weeklyQuotaPercent} single={data.scope.kind === 'member'} /></View>
                        <View style={{ flex: wide ? 1 : undefined, minWidth: 0 }}><Highlights items={data.highlights} onOpen={onOpenResource} /></View>
                    </View>
                </View>
            ) : error ? (
                <View testID="usage-error" style={{ alignItems: 'center', gap: 10, paddingVertical: 60 }}>
                    <Text style={{ fontSize: 20, lineHeight: 30, color: c.ink, textAlign: 'center', ...serif }}>{error === 'denied' ? (zh ? '没有查看权限' : 'You cannot view this') : (zh ? '暂时取不到使用汇总' : 'The summary is unreachable right now')}</Text>
                    <Text style={{ fontSize: 14, lineHeight: 22, color: c.sub, textAlign: 'center' }}>{error === 'denied' ? (zh ? '请联系管理员开通。' : 'Please ask an administrator.') : (zh ? '正在自动重试。' : 'Trying again automatically.')}</Text>
                    {error === 'network' ? <LoungeButton testID="usage-retry" kind="outline" label={zh ? '立即重试' : 'Try now'} onPress={retry} /> : null}
                </View>
            ) : <View testID="usage-loading" style={{ height: 320, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color={c.sub} /></View>}
        </View>
    );
});

function Chip({ label, detail, on, onPress, testID }: { label: string; detail?: string; on: boolean; onPress: () => void; testID: string }) {
    const c = useLoungePalette();
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={onPress}
            style={{ height: 34, maxWidth: 240, borderRadius: 17, paddingHorizontal: 13, flexDirection: 'row', alignItems: 'center', gap: 7, borderWidth: 1, borderColor: on ? c.ink : c.line, backgroundColor: on ? c.ink : 'transparent' }}>
            <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 13, lineHeight: 18, color: on ? c.canvas : c.ink }}>{label}</Text>
            {detail ? <Text numberOfLines={1} style={{ flexShrink: 0, fontSize: 12, lineHeight: 18, color: on ? c.canvas : c.mute, fontVariant: ['tabular-nums'] }}>{detail}</Text> : null}
        </Pressable>
    );
}

function Filters({ filters, filter, onFilter, wide }: { filters: UsageSummaryResponse['filters'] | null; filter: UsageFilter; onFilter: (next: UsageFilter) => void; wide: boolean }) {
    const c = useLoungePalette();
    const zh = isZh();
    const [query, setQuery] = React.useState('');
    const [every, setEvery] = React.useState(false);
    const first = wide ? FIRST_MEMBERS.wide : FIRST_MEMBERS.narrow;
    const members = React.useMemo(() => matchMembers(filters?.members ?? [], query, filter), [filters, query, filter]);
    const chosen = filters?.members.find((member) => member.id === filter.accountId) ?? null;
    const shown = every ? members : members.slice(0, first);
    const row = { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 } as const;
    const everyone = !filter.accountId && !filter.deptId && !filter.roleCategory;
    return (
        <View testID="usage-filters" style={{ gap: 12, paddingVertical: 16, borderTopWidth: 1, borderBottomWidth: 1, borderColor: c.line }}>
            <View style={row}>
                <Chip testID="usage-everyone" label={zh ? '全员' : 'Everyone'} on={everyone} onPress={() => onFilter({ ...EVERYONE, days: filter.days })} />
                {(filters?.departments ?? []).map((dept) => <Chip key={dept.id} testID={`usage-dept-${dept.id}`} label={dept.name} detail={String(dept.memberCount)} on={!filter.accountId && filter.deptId === dept.id} onPress={() => onFilter({ ...filter, accountId: null, deptId: !filter.accountId && filter.deptId === dept.id ? null : dept.id })} />)}
            </View>
            <View style={{ ...row, justifyContent: 'space-between' }}>
                <View style={{ ...row, flexShrink: 1 }}>
                    {(filters?.roleCategories ?? []).map((role) => <Chip key={role.id} testID={`usage-role-${role.id}`} label={role.label} detail={String(role.memberCount)} on={!filter.accountId && filter.roleCategory === role.id} onPress={() => onFilter({ ...filter, accountId: null, roleCategory: !filter.accountId && filter.roleCategory === role.id ? null : role.id })} />)}
                </View>
                <View style={{ flexDirection: 'row', padding: 3, borderRadius: 18, backgroundColor: c.soft }}>
                    {([14, 30] as const).map((days) => (
                        <Pressable key={days} testID={`usage-days-${days}`} accessibilityRole="button" accessibilityState={{ selected: filter.days === days }} onPress={() => onFilter({ ...filter, days })} style={{ height: 30, minWidth: 84, borderRadius: 15, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: filter.days === days ? c.ink : 'transparent' }}>
                            <Text style={{ fontSize: 13, lineHeight: 18, color: filter.days === days ? c.canvas : c.sub, fontVariant: ['tabular-nums'] }}>{zh ? `近 ${days} 天` : `${days} days`}</Text>
                        </Pressable>
                    ))}
                </View>
            </View>
            <View style={row}>
                <View style={{ height: 34, width: wide ? 200 : '100%', borderRadius: 17, paddingHorizontal: 13, flexDirection: 'row', alignItems: 'center', gap: 7, borderWidth: 1, borderColor: c.line }}>
                    <Ionicons name="search-outline" size={14} color={c.mute} />
                    <TextInput testID="usage-search" value={query} onChangeText={setQuery} maxLength={64} accessibilityLabel={zh ? '搜索成员' : 'Search members'} placeholder={zh ? '搜索成员' : 'Search members'} placeholderTextColor={c.mute} style={[{ flex: 1, minWidth: 0, height: 30, fontSize: 13, color: c.ink, ...Typography.default() }, webStyle({ outlineStyle: 'none' })]} />
                </View>
                {chosen && !shown.includes(chosen) ? <Chip testID={`usage-member-${chosen.id}`} label={chosen.displayName} detail={clockDuration(chosen.avgDailyMinutes)} on onPress={() => onFilter({ ...filter, accountId: null })} /> : null}
                {shown.map((member) => (
                    <Chip key={member.id} testID={`usage-member-${member.id}`} label={member.displayName} detail={[clockDuration(member.avgDailyMinutes), member.leaderboardRank ? `#${member.leaderboardRank}` : null].filter(Boolean).join(' ')} on={filter.accountId === member.id} onPress={() => onFilter({ ...filter, accountId: filter.accountId === member.id ? null : member.id })} />
                ))}
                {members.length > first ? <LoungeButton testID="usage-members-more" size={34} label={every ? (zh ? '收起' : 'Show fewer') : zh ? `其余 ${members.length - first} 人` : `${members.length - first} more`} onPress={() => setEvery(!every)} /> : null}
                {filters && members.length === 0 ? <Text testID="usage-members-empty" style={{ fontSize: 13, lineHeight: 20, color: c.mute }}>{zh ? '没有找到成员' : 'No members match'}</Text> : null}
            </View>
        </View>
    );
}

function Hero({ data, width, onOpenLeaderboard }: { data: UsageSummaryResponse; width: number; onOpenLeaderboard: () => void }) {
    const c = useLoungePalette();
    const zh = isZh();
    const { metrics, scope, window: span } = data;
    const wide = width >= 860;
    const rank = scope.kind === 'member' ? scope.leaderboardRank : null;
    const peopleOnly = scope.kind !== 'member' && readSpecialistMetrics(data.specialistMetrics) !== null;
    const cell = (label: string, value: string, sub: string, testID: string) => (
        <View testID={testID} style={{ flexGrow: 1, flexShrink: 1, flexBasis: wide ? 0 : '42%', minWidth: 0, gap: 3 }}>
            <Text style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>{label}</Text>
            <Text style={{ fontSize: 18, lineHeight: 27, color: c.ink, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}>{value}</Text>
            <Text style={{ fontSize: 12, lineHeight: 18, color: c.sub, fontVariant: ['tabular-nums'] }}>{sub}</Text>
        </View>
    );
    return (
        <View testID="usage-hero" style={{ flexDirection: wide ? 'row' : 'column', alignItems: wide ? 'flex-end' : 'stretch', gap: wide ? 48 : 24 }}>
            <View style={{ gap: 4, flexShrink: 0 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <Text style={{ fontSize: 13, lineHeight: 20, color: c.sub }}>{scope.kind === 'member' ? (zh ? '日均总时长' : 'Daily average') : (zh ? '人均日均总时长' : 'Daily average per person')}</Text>
                    {peopleOnly ? <Text testID="usage-people-only" style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>{t('lmc.identity.humansOnly')}</Text> : null}
                    {rank ? (
                        <Pressable testID="usage-rank" accessibilityRole="link" onPress={onOpenLeaderboard} style={{ height: 26, borderRadius: 13, paddingHorizontal: 10, justifyContent: 'center', backgroundColor: c.soft }}>
                            <Text style={{ fontSize: 12, lineHeight: 18, color: c.accent, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}>{zh ? `天梯 #${rank}` : `Rank #${rank}`}</Text>
                        </Pressable>
                    ) : null}
                </View>
                <Text testID="usage-average" style={{ fontSize: wide ? 48 : 38, lineHeight: wide ? 60 : 48, color: c.ink, ...figures }}>{longDuration(metrics.avgDailyTotalMinutes, zh)}</Text>
                <Text style={{ fontSize: 13, lineHeight: 20, color: c.sub, fontVariant: ['tabular-nums'] }}>{zh ? `本人对话 ${longDuration(metrics.avgDailyHumanMinutes, zh)} · AI 思考与执行 ${longDuration(metrics.avgDailyAiMinutes, zh)}` : `In conversation ${longDuration(metrics.avgDailyHumanMinutes, zh)} · AI at work ${longDuration(metrics.avgDailyAiMinutes, zh)}`}</Text>
            </View>
            <View style={{ flex: wide ? 1 : undefined, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', gap: 20 }}>
                {cell(zh ? '工作日日均' : 'Workdays', longDuration(metrics.workdayAvgMinutes, zh), zh ? `周末日均 ${longDuration(metrics.weekendAvgMinutes, zh)}` : `Weekends ${longDuration(metrics.weekendAvgMinutes, zh)}`, 'usage-workday')}
                {cell(zh ? '统计区间' : 'Period', span.dateRangeLabel, zh ? `${span.completeDays} 个完整日 · ${String(span.dayCutHour).padStart(2, '0')}:00 切日` : `${span.completeDays} full days · day starts ${String(span.dayCutHour).padStart(2, '0')}:00`, 'usage-window')}
                {cell(zh ? '晚间活跃特征' : 'Late evenings', zh ? `22:00 后 ${metrics.lateNightDays} 晚` : `${metrics.lateNightDays} after 22:00`, metrics.latestActiveTime ? (zh ? `最晚 ${metrics.latestActiveTime}` : `Latest ${metrics.latestActiveTime}`) : (zh ? '没有晚间记录' : 'None recorded'), 'usage-late')}
            </View>
        </View>
    );
}

function DailyChart({ daily, width, note, single }: { daily: readonly UsageDailyPoint[]; width: number; note: string; single: boolean }) {
    const c = useLoungePalette();
    const zh = isZh();
    const [pointed, setPointed] = React.useState<string | null>(null);
    const [held, setHeld] = React.useState<string | null>(null);
    const scroll = React.useRef<ScrollView>(null);
    const gutter = 30;
    const chart = React.useMemo(() => usageChart(daily, width - gutter), [daily, width]);
    const day = daily.find((item) => item.dayKey === (pointed ?? held)) ?? restingDay(daily);
    const scrolls = chart.width > width - gutter + 1;
    if (daily.length === 0) return <Text testID="usage-chart-empty" style={{ fontSize: 14, lineHeight: 22, color: c.sub, paddingVertical: 32 }}>{zh ? '这段时间还没有使用记录' : 'Nothing was recorded in this period'}</Text>;
    const legend = [
        { label: zh ? '本人对话' : 'In conversation', color: c.ink, opacity: 1 },
        { label: zh ? 'AI 思考与执行' : 'AI at work', color: c.ink, opacity: 0.32 },
        { label: zh ? '8 小时及以上' : '8 hours or more', color: c.ember, opacity: 1 },
    ];
    return (
        <View testID="usage-chart" style={{ gap: 12 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <Text style={{ fontSize: 18, lineHeight: 26, color: c.ink, ...serif }}>{single ? (zh ? '每日使用时长' : 'Time per day') : (zh ? '每日人均使用时长' : 'Time per person per day')}</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14 }}>
                    {legend.map((item) => (
                        <View key={item.label} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <View style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: item.color, opacity: item.opacity }} />
                            <Text style={{ fontSize: 12, lineHeight: 18, color: c.sub }}>{item.label}</Text>
                        </View>
                    ))}
                </View>
            </View>
            <View style={{ flexDirection: 'row' }}>
                <View style={{ width: gutter, height: chart.height }}>
                    {chart.references.map((line) => <Text key={line.minutes} style={{ position: 'absolute', left: 0, top: line.y - 9, fontSize: 12, lineHeight: 18, color: c.mute, fontVariant: ['tabular-nums'] }}>{line.minutes / 60}h</Text>)}
                </View>
                {/* The newest days are on the right, so that is where a long window opens. */}
                <ScrollView ref={scroll} horizontal scrollEnabled={scrolls} showsHorizontalScrollIndicator={scrolls} onContentSizeChange={() => scroll.current?.scrollToEnd?.({ animated: false })} style={{ flex: 1 }}>
                    <View style={{ width: chart.width, height: chart.height }}>
                        <Svg width={chart.width} height={chart.height}>
                            {daily.map((item, index) => (item.isWeekend ? <Rect key={`w-${item.dayKey}`} x={chart.bars[index].columnX} y={0} width={chart.bars[index].columnWidth} height={chart.baseline} fill={c.ink} fillOpacity={0.045} /> : null))}
                            {chart.references.map((line) => <Line key={line.minutes} x1={0} x2={chart.width} y1={line.y} y2={line.y} stroke={c.mute} strokeOpacity={0.5} strokeWidth={1} strokeDasharray="3 5" />)}
                            <Line x1={0} x2={chart.width} y1={chart.baseline} y2={chart.baseline} stroke={c.mute} strokeOpacity={0.6} strokeWidth={1} />
                            {daily.map((item, index) => {
                                const bar = chart.bars[index];
                                const color = item.isHighIntensity ? c.ember : c.ink;
                                const partial = item.isPartialToday ? 0.5 : 1;
                                return (
                                    <React.Fragment key={item.dayKey}>
                                        {bar.aiHeight > 0 ? <Rect x={bar.x} y={bar.aiY} width={bar.width} height={bar.aiHeight} fill={color} fillOpacity={0.32 * partial} /> : null}
                                        {bar.humanHeight > 0 ? <Rect x={bar.x} y={bar.humanY} width={bar.width} height={bar.humanHeight} fill={color} fillOpacity={partial} /> : null}
                                        {item.isPartialToday && bar.label ? <Rect x={bar.x} y={bar.aiY} width={bar.width} height={bar.aiHeight + bar.humanHeight} fill="none" stroke={color} strokeWidth={1} strokeDasharray="3 3" /> : null}
                                        {bar.label ? <SvgText x={bar.columnX + bar.columnWidth / 2} y={bar.labelY} fontSize={12} textAnchor="middle" fill={item.isHighIntensity ? c.ember : c.sub}>{bar.label}</SvgText> : null}
                                        <SvgText x={bar.columnX + bar.columnWidth / 2} y={chart.baseline + 17} fontSize={12} textAnchor="middle" fill={day?.dayKey === item.dayKey ? c.ink : c.mute}>{item.label}</SvgText>
                                        <SvgText x={bar.columnX + bar.columnWidth / 2} y={chart.baseline + 33} fontSize={12} textAnchor="middle" fill={c.mute}>{item.isPartialToday ? (zh ? '今日' : 'Now') : weekdayLabel(item.weekday, zh)}</SvgText>
                                    </React.Fragment>
                                );
                            })}
                        </Svg>
                        {daily.map((item, index) => (
                            <Pressable key={item.dayKey} interaction="none" testID={`usage-day-${item.dayKey}`} accessibilityRole="button" accessibilityLabel={`${item.dayKey} ${longDuration(item.totalMinutes, zh)}`} accessibilityState={{ selected: held === item.dayKey }}
                                onPress={() => setHeld(held === item.dayKey ? null : item.dayKey)} onHoverIn={() => setPointed(item.dayKey)} onHoverOut={() => setPointed((now) => (now === item.dayKey ? null : now))}
                                style={{ position: 'absolute', top: 0, left: chart.bars[index].columnX, width: chart.bars[index].columnWidth, height: chart.height, borderRadius: 6, backgroundColor: held === item.dayKey ? c.soft : 'transparent' }} />
                        ))}
                    </View>
                </ScrollView>
            </View>
            {day ? (
                <View testID="usage-day-detail" style={{ minHeight: 44, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 11, flexDirection: 'row', flexWrap: 'wrap', columnGap: 18, rowGap: 4, backgroundColor: c.soft }}>
                    <Text style={{ fontSize: 13, lineHeight: 20, color: c.ink, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}>{day.dayKey} {weekdayLabel(day.weekday, zh)}{day.isPartialToday ? (zh ? '（今日未结束）' : ' (so far)') : ''}</Text>
                    {[
                        `${zh ? '本人对话' : 'Conversation'} ${longDuration(day.humanMinutes, zh)}`,
                        `${zh ? 'AI 思考与执行' : 'AI at work'} ${longDuration(day.aiMinutes, zh)}`,
                        ...(single ? [] : [zh ? `活跃 ${day.activeMembers} 人` : `${day.activeMembers} active`]),
                        `${compactCount(day.tokens)} tokens`,
                        zh ? `${compactCount(day.requests)} 次请求` : `${compactCount(day.requests)} requests`,
                    ].map((text) => <Text key={text} style={{ fontSize: 13, lineHeight: 20, color: c.sub, fontVariant: ['tabular-nums'] }}>{text}</Text>)}
                </View>
            ) : null}
            {note ? <Text testID="usage-method" style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>{note}</Text> : null}
        </View>
    );
}

function Quota({ percent, single }: { percent: number; single: boolean }) {
    const c = useLoungePalette();
    const zh = isZh();
    const value = Math.max(0, Math.round(percent));
    return (
        <View testID="usage-quota" style={{ gap: 12 }}>
            <Text style={{ fontSize: 18, lineHeight: 26, color: c.ink, ...serif }}>{zh ? '周配额使用强度' : 'Weekly quota use'}</Text>
            <Text style={{ fontSize: 48, lineHeight: 58, color: c.ink, ...figures }}>{value}%</Text>
            <View accessibilityRole="progressbar" style={{ height: 6, borderRadius: 3, overflow: 'hidden', backgroundColor: c.soft }}>
                <View style={{ width: `${Math.min(100, value)}%`, height: '100%', borderRadius: 3, backgroundColor: value >= 90 ? c.ember : c.ink }} />
            </View>
            <Text style={{ fontSize: 12, lineHeight: 19, color: c.mute }}>{single ? (zh ? '近 7 天使用时长相对周基准（至少 25 小时）的比例，最高计 100%' : 'Time used in the last 7 days against the weekly benchmark of at least 25 hours, capped at 100%') : (zh ? '活跃成员近 7 天平均使用时长相对周基准（至少 25 小时）的比例，最高计 100%' : 'Average time of active members in the last 7 days against the weekly benchmark of at least 25 hours, capped at 100%')}</Text>
        </View>
    );
}

function Highlights({ items, onOpen }: { items: UsageSummaryResponse['highlights']; onOpen: (resourceId: string) => void }) {
    const c = useLoungePalette();
    const zh = isZh();
    return (
        <View testID="usage-highlights" style={{ gap: 4 }}>
            <Text style={{ fontSize: 18, lineHeight: 26, color: c.ink, paddingBottom: 8, ...serif }}>{zh ? '近 1–2 周工作亮点' : 'Highlights of the last two weeks'}</Text>
            {items.length === 0 ? <Text style={{ fontSize: 14, lineHeight: 22, color: c.sub, paddingVertical: 14 }}>{zh ? '这段时间还没有登记的亮点' : 'No highlights yet for this period'}</Text> : null}
            {items.map((item) => {
                const body = (
                    <>
                        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
                            <Text style={{ flex: 1, minWidth: 0, fontSize: 15, lineHeight: 23, color: c.ink, ...Typography.default('semiBold') }}>{item.title}</Text>
                            {item.metricTag ? <View style={{ flexShrink: 0, maxWidth: '45%', borderRadius: 11, paddingHorizontal: 9, paddingVertical: 2, backgroundColor: c.soft }}><Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: c.accent, fontVariant: ['tabular-nums'] }}>{item.metricTag}</Text></View> : null}
                            {item.resourceId ? <Ionicons name="open-outline" size={15} color={c.mute} style={{ marginTop: 4 }} /> : null}
                        </View>
                        <Text numberOfLines={3} style={{ fontSize: 13, lineHeight: 21, color: c.sub }}>{item.summary}</Text>
                        {item.authorName || item.periodLabel ? <Text style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>{[item.authorName, item.periodLabel].filter(Boolean).join(' · ')}</Text> : null}
                    </>
                );
                const look = { paddingVertical: 14, gap: 4, borderTopWidth: 1, borderTopColor: c.line } as const;
                return item.resourceId
                    ? <Pressable key={item.id} testID={`usage-highlight-${item.id}`} accessibilityRole="button" onPress={() => onOpen(item.resourceId!)} style={{ ...look, borderRadius: 0 }}>{body}</Pressable>
                    : <View key={item.id} testID={`usage-highlight-${item.id}`} style={look}>{body}</View>;
            })}
        </View>
    );
}
