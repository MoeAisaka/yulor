import * as React from 'react';
import { Image, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import type { LiveReadingRoomSpecialist, SpecialistDeliverable } from '@/sync/apiSpecialists';
import { t } from '@/text';
import { formatRelativeShort } from '@/utils/lmc/sessionStatusLine';
import { specialistIcon } from '../specialists/specialistIcons';
import { liveStatusLabel } from './liveSpecialists';
import type { BriefingAdoption, BriefingDigitalStaff, BriefingHighlight, BriefingIssue, BriefingKpi, BriefingProductionLine } from '@/sync/apiBriefings';
import {
    adoptionRate, clampPercent, filterIssues, formatIssueNumber, issueMonths, staffOnDuty, staffStatusLabel, wallColumns,
} from '@/utils/lmc/briefingsViewModel';
import { IssueCover } from './IssueCover';
import { LoungeButton, SectionHeading } from './loungeControls';
import { Reveal, play } from './loungeMotion';
import { figures, isWeb, isZh, print, serif, useBriefingImage, useLoungePalette, webData, webStyle, type LoungePalette } from './loungeTheme';

function kpiInk(c: LoungePalette, accent: BriefingKpi['accent']): string {
    return accent === 'brand' ? c.accent : accent === 'success' ? c.live : c.ink;
}

export function Figure({ value, unit, size, color, unitColor }: { value: string; unit?: string; size: number; color: string; unitColor: string }) {
    return (
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 5 }}>
            <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: size, lineHeight: Math.round(size * 1.2), color, ...figures }}>{value}</Text>
            {unit ? <Text style={{ flexShrink: 0, fontSize: 13, lineHeight: 18, color: unitColor }}>{unit}</Text> : null}
        </View>
    );
}

/** A deeper shadow and a darker edge, drawn once and faded in under a card the pointer is on. */
export function CardGlow() {
    const c = useLoungePalette();
    if (!isWeb) return null;
    return (
        <View pointerEvents="none" {...webData({ lmcLoungeGlow: 'true' })} style={[{ position: 'absolute', top: -1, right: -1, bottom: -1, left: -1, borderRadius: 14, borderWidth: 1, borderColor: c.dark ? 'rgba(255,255,255,0.24)' : 'rgba(24,24,27,0.24)' },
            webStyle({ boxShadow: c.dark ? '0 18px 40px rgba(0,0,0,.45)' : '0 2px 6px rgba(24,24,27,.05), 0 20px 44px rgba(24,24,27,.11)' })]} />
    );
}

export function KpiGrid({ kpis, columns, size = 36 }: { kpis: BriefingKpi[]; columns: number; size?: number }) {
    const c = useLoungePalette();
    return (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', borderTopWidth: 1, borderTopColor: c.line }}>
            {kpis.map((kpi, index) => {
                const first = index % columns === 0;
                return (
                    <View key={`${kpi.label}-${index}`} {...webData({ lmcLoungeEnter: String(5 + Math.min(index, 3)) })} style={{ width: `${100 / columns}%`, paddingVertical: size < 36 ? 10 : 14, paddingLeft: first ? 0 : size < 36 ? 16 : 20, paddingRight: 12, borderBottomWidth: 1, borderBottomColor: c.line, borderLeftWidth: first ? 0 : 1, borderLeftColor: c.line, gap: 2 }}>
                        <Figure value={kpi.value} unit={kpi.unit} size={size} color={kpiInk(c, kpi.accent)} unitColor={c.sub} />
                        <Text style={{ fontSize: 14, lineHeight: 20, color: c.ink, ...Typography.default('semiBold') }}>{kpi.label}</Text>
                        {kpi.sub || kpi.trend ? <Text style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>{[kpi.sub, kpi.trend].filter(Boolean).join(' · ')}</Text> : null}
                    </View>
                );
            })}
        </View>
    );
}

/** The latest issue: its cover, headline and key figures. `compact` stands it beside something else, or on a phone. */
export function IssueShowcase({ issue, width, compact = false, onRead, onDownload, onAsk }: { issue: BriefingIssue; width: number; compact?: boolean; onRead: () => void; onDownload: (() => void) | null; onAsk: () => void }) {
    const c = useLoungePalette();
    const zh = isZh();
    if (compact) return <CompactShowcase issue={issue} width={width} onRead={onRead} onDownload={onDownload} onAsk={onAsk} />;
    const side = width >= 760;
    const coverWidth = side ? Math.min(372, Math.round(width * 0.34)) : Math.min(260, width - 48);
    const number = formatIssueNumber(issue.issueNumber);
    return (
        <View testID="lounge-showcase" style={{ flexDirection: side ? 'row' : 'column', alignItems: side ? 'center' : 'stretch', gap: side ? 64 : 28 }}>
            <View {...webData({ lmcLoungeEnter: '3' })} style={{ width: coverWidth + 6, alignSelf: side ? undefined : 'center' }}>
                <Pressable interaction="none" testID="lounge-showcase-cover" accessibilityRole="button" accessibilityLabel={zh ? `翻阅 ${number}` : `Read ${number}`} onPress={onRead} {...webData({ lmcLoungeStand: 'true' })} style={{ borderRadius: 3 }}>
                    <View {...webData({ lmcLoungeLift: 'true' })}><IssueCover issue={issue} width={coverWidth} raised /></View>
                    {issue.isRead ? null : <UnreadTag />}
                </Pressable>
            </View>
            <View style={{ flex: side ? 1 : undefined, minWidth: 0, gap: 20 }}>
                <View {...webData({ lmcLoungeEnter: '4' })} style={{ gap: 8 }}>
                    <Text style={{ fontSize: 14, lineHeight: 20, color: c.mute }}>{[number, issue.periodLabel, issue.editionTag].filter(Boolean).join('  ·  ')}</Text>
                    <Text accessibilityRole="header" style={{ fontSize: side ? 40 : 30, lineHeight: side ? 52 : 40, color: c.ink, ...serif }}>{issue.title}</Text>
                    {issue.subtitle ? <Text style={{ fontSize: 16, lineHeight: 26, color: c.sub }}>{issue.subtitle}</Text> : null}
                </View>
                {issue.kpis.length > 0 ? <KpiGrid kpis={issue.kpis.slice(0, 4)} columns={2} /> : null}
                <View {...webData({ lmcLoungeEnter: '9' })} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
                    <LoungeButton testID="lounge-read" kind="primary" size={44} icon="book-outline" label={zh ? '沉浸翻阅全刊' : 'Read the issue'} onPress={onRead} />
                    <LoungeButton testID="lounge-ask-issue" kind="outline" size={44} label={zh ? '就本期提问' : 'Ask about it'} onPress={onAsk} />
                    {onDownload ? <LoungeButton testID="lounge-download" size={44} icon="download-outline" label={zh ? '下载原图' : 'Download'} onPress={onDownload} /> : null}
                </View>
            </View>
        </View>
    );
}

function CompactShowcase({ issue, width, onRead, onDownload, onAsk }: { issue: BriefingIssue; width: number; onRead: () => void; onDownload: (() => void) | null; onAsk: () => void }) {
    const c = useLoungePalette();
    const zh = isZh();
    const roomy = width >= 460;
    const coverWidth = roomy ? 168 : 116;
    const number = formatIssueNumber(issue.issueNumber);
    const kpis = issue.kpis.slice(0, 4);
    return (
        <View testID="lounge-showcase" style={{ gap: 22 }}>
            <View style={{ flexDirection: 'row', gap: roomy ? 32 : 20 }}>
                <View {...webData({ lmcLoungeEnter: '3' })} style={{ width: coverWidth + 6 }}>
                    <Pressable interaction="none" testID="lounge-showcase-cover" accessibilityRole="button" accessibilityLabel={zh ? `翻阅 ${number}` : `Read ${number}`} onPress={onRead} {...webData({ lmcLoungeStand: 'true' })} style={{ borderRadius: 3 }}>
                        <View {...webData({ lmcLoungeLift: 'true' })}><IssueCover issue={issue} width={coverWidth} raised /></View>
                        {issue.isRead ? null : <UnreadTag />}
                    </Pressable>
                </View>
                <View {...webData({ lmcLoungeEnter: '4' })} style={{ flex: 1, minWidth: 0, gap: 6, justifyContent: 'center' }}>
                    <Text style={{ fontSize: 13, lineHeight: 20, color: c.mute }}>{[number, issue.periodLabel, issue.editionTag].filter(Boolean).join('  ·  ')}</Text>
                    <Text accessibilityRole="header" numberOfLines={4} style={{ fontSize: roomy ? 30 : 23, lineHeight: roomy ? 41 : 32, color: c.ink, ...serif }}>{issue.title}</Text>
                    {issue.subtitle ? <Text numberOfLines={3} style={{ fontSize: roomy ? 15 : 14, lineHeight: roomy ? 25 : 22, color: c.sub }}>{issue.subtitle}</Text> : null}
                </View>
            </View>
            {kpis.length > 0 ? <KpiGrid kpis={kpis} columns={roomy ? kpis.length : Math.min(2, kpis.length)} size={28} /> : null}
            <View {...webData({ lmcLoungeEnter: '9' })} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                <LoungeButton testID="lounge-read" kind="primary" size={40} icon="book-outline" label={zh ? '沉浸翻阅全刊' : 'Read the issue'} onPress={onRead} />
                <LoungeButton testID="lounge-ask-issue" kind="outline" size={40} label={zh ? '就本期提问' : 'Ask about it'} onPress={onAsk} />
                {onDownload ? <LoungeButton testID="lounge-download" size={40} icon="download-outline" label={zh ? '下载原图' : 'Download'} onPress={onDownload} /> : null}
            </View>
        </View>
    );
}

function UnreadTag() {
    const c = useLoungePalette();
    return (
        <View pointerEvents="none" testID="issue-unread" {...webData({ lmcLoungeTag: 'true' })} style={{ position: 'absolute', top: -12, right: -6, height: 24, borderRadius: 12, paddingHorizontal: 10, justifyContent: 'center', backgroundColor: c.brand }}>
            <Text style={{ fontSize: 12, lineHeight: 16, color: c.onBrand, ...Typography.default('semiBold') }}>{isZh() ? '未读' : 'New'}</Text>
        </View>
    );
}

export function IssueShelf({ issues, width, onOpen }: { issues: BriefingIssue[]; width: number; onOpen: (issue: BriefingIssue) => void }) {
    const c = useLoungePalette();
    const zh = isZh();
    const [query, setQuery] = React.useState('');
    const [month, setMonth] = React.useState<string | null>(null);
    const months = React.useMemo(() => issueMonths(issues, zh), [issues, zh]);
    const shown = React.useMemo(() => filterIssues(issues, query, month), [issues, query, month]);
    // Once the shelf is searched its covers have been seen: they move with the shelf instead of rising again.
    const sifted = React.useRef(false);
    const shelfRef = React.useRef<View>(null);
    const seen = React.useRef<string | null>(null);
    const order = shown.map((issue) => issue.id).join(' ');
    React.useLayoutEffect(() => {
        if (seen.current !== null && seen.current !== order) play(shelfRef.current, 'sift');
        seen.current = order;
    }, [order]);
    const columns = width >= 960 ? 4 : width >= 660 ? 3 : 2;
    const gap = width >= 660 ? 40 : 20;
    const coverWidth = Math.min(220, Math.floor((width - gap * (columns - 1) - 24) / columns) - 6);
    const rows = Array.from({ length: Math.ceil(shown.length / columns) }, (_, row) => shown.slice(row * columns, (row + 1) * columns));
    return (
        <View testID="lounge-shelf" style={{ gap: 28 }}>
            <Reveal><SectionHeading title={zh ? '往期杂志书架' : 'The bookshelf'} aside={issues.length > 1 ? (
                <View style={{ maxWidth: '100%', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                    {months.length > 1 ? [{ key: null, label: zh ? '全部' : 'All' }, ...months].slice(0, 5).map((item) => {
                        const active = item.key === month;
                        return (
                            <Pressable key={item.key ?? 'all'} testID={`shelf-month-${item.key ?? 'all'}`} accessibilityRole="button" accessibilityState={{ selected: active }} onPress={() => { sifted.current = true; setMonth(item.key); }}
                                {...webData({ lmcLoungePress: 'true' })} style={{ height: 34, borderRadius: 17, paddingHorizontal: 13, justifyContent: 'center' }}>
                                <View pointerEvents="none" {...webData({ lmcLoungeLayer: 'true' })} style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: 17, backgroundColor: c.ink, opacity: active ? 1 : 0, transform: [{ scale: active ? 1 : 0.9 }] }} />
                                <Text style={{ fontSize: 13, lineHeight: 18, color: active ? c.canvas : c.sub }}>{item.label}</Text>
                            </Pressable>
                        );
                    }) : null}
                    <View style={{ height: 36, width: 200, borderRadius: 18, paddingHorizontal: 13, flexDirection: 'row', alignItems: 'center', gap: 7, borderWidth: 1, borderColor: c.line }}>
                        <Ionicons name="search-outline" size={14} color={c.mute} />
                        <TextInput testID="shelf-search" value={query} onChangeText={(value) => { sifted.current = true; setQuery(value); }} placeholder={zh ? '搜索期号或标题' : 'Number or title'} accessibilityLabel={zh ? '搜索期刊' : 'Search issues'} placeholderTextColor={c.mute}
                            style={[{ flex: 1, minWidth: 0, height: 32, fontSize: 13, color: c.ink, ...Typography.default() }, webStyle({ outlineStyle: 'none' })]} />
                    </View>
                </View>
            ) : undefined} /></Reveal>
            <View ref={shelfRef} testID="shelf-rows" style={{ gap: 28 }}>
                {shown.length === 0 ? <Text testID="shelf-empty" style={{ fontSize: 14, lineHeight: 22, color: c.sub, paddingVertical: 24 }}>{zh ? '没有找到符合条件的期刊' : 'No issues match'}</Text> : null}
                {rows.map((row, rowIndex) => (
                    <View key={row[0].id} style={{ gap: 16 }}>
                        <View>
                            <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap, paddingHorizontal: 12 }}>
                                {row.map((issue, index) => (
                                    <Reveal key={issue.id} order={index} still={sifted.current} style={{ width: coverWidth + 6 }}>
                                        <Pressable interaction="none" testID={`shelf-issue-${issue.id}`} accessibilityRole="button" accessibilityLabel={`${formatIssueNumber(issue.issueNumber)} ${issue.title}`} onPress={() => onOpen(issue)} {...webData({ lmcLoungeStand: 'true' })} style={{ borderRadius: 3 }}>
                                            <View {...webData({ lmcLoungeLift: 'true' })}><IssueCover issue={issue} width={coverWidth} /></View>
                                            {issue.isRead ? null : <UnreadTag />}
                                        </Pressable>
                                    </Reveal>
                                ))}
                                {issues.length === 1 && width >= 660 ? (
                                    <Text style={{ flex: 1, minWidth: 0, alignSelf: 'center', fontSize: 14, lineHeight: 24, color: c.mute }}>{zh ? '这是第一期。之后的每一期都会陈列在这里。' : 'This is the first issue. Later ones will stand beside it.'}</Text>
                                ) : null}
                            </View>
                            {/* The ledge the covers stand on. */}
                            <View style={[{ height: 7, borderTopWidth: 1, borderTopColor: c.dark ? '#575757' : print.line, backgroundColor: c.paper }, webStyle({ boxShadow: c.dark ? '0 10px 18px rgba(0,0,0,.45)' : '0 1px 0 rgba(24,24,27,.08), 0 10px 18px rgba(24,24,27,.09)' })]} />
                        </View>
                        <View style={{ flexDirection: 'row', gap, paddingHorizontal: 12 }}>
                            {row.map((issue, index) => (
                                <Reveal key={issue.id} order={index} still={sifted.current} style={{ width: coverWidth + 6, gap: 2 }}>
                                    <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>{formatIssueNumber(issue.issueNumber)}{rowIndex === 0 && index === 0 && issue.id === issues[0]?.id ? (zh ? '  ·  本期' : '  ·  Latest') : ''}</Text>
                                    <Text numberOfLines={2} style={{ fontSize: 15, lineHeight: 22, color: c.ink, ...Typography.default('semiBold') }}>{issue.title}</Text>
                                    <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>{issue.periodLabel}</Text>
                                </Reveal>
                            ))}
                        </View>
                    </View>
                ))}
            </View>
        </View>
    );
}

export function ProductionBand({ line, width }: { line: BriefingProductionLine; width: number }) {
    const c = useLoungePalette();
    const columns = width >= 720 ? Math.min(line.metrics.length, 3) : 1;
    return (
        <Reveal testID="lounge-production" style={{ borderRadius: 4, padding: width >= 720 ? 40 : 24, gap: 24, backgroundColor: c.band, borderWidth: c.dark ? 1 : 0, borderColor: c.line }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, paddingBottom: 16, borderBottomWidth: 1, borderBottomColor: c.bandLine }}>
                <Text accessibilityRole="header" style={{ fontSize: 22, lineHeight: 30, color: c.onBand, ...serif }}>{line.heading}</Text>
                {line.badge ? <Text style={{ fontSize: 13, lineHeight: 20, color: c.onBandSub }}>{line.badge}</Text> : null}
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 24 }}>
                {line.metrics.map((metric, index) => {
                    const first = index % columns === 0;
                    return (
                        <View key={`${metric.label}-${index}`} style={{ width: `${100 / columns}%`, paddingLeft: first ? 0 : 32, paddingRight: 16, borderLeftWidth: first ? 0 : 1, borderLeftColor: c.bandLine, gap: 4 }}>
                            <Figure value={metric.value} unit={metric.unit} size={48} color={c.onBand} unitColor={c.onBandSub} />
                            <Text style={{ fontSize: 15, lineHeight: 22, color: c.onBand, ...Typography.default('semiBold') }}>{metric.label}</Text>
                            {metric.sub ? <Text style={{ fontSize: 13, lineHeight: 20, color: c.onBandSub }}>{metric.sub}</Text> : null}
                        </View>
                    );
                })}
            </View>
        </Reveal>
    );
}

function Portrait({ member, size }: { member: BriefingDigitalStaff; size: number }) {
    const c = useLoungePalette();
    const image = useBriefingImage(member.avatarUrl);
    // The drawings are ink on white, so they keep a light ground in the dark theme too.
    return (
        <View style={{ width: size, height: size, borderRadius: size / 2, overflow: 'hidden', borderWidth: 1, borderColor: c.line, backgroundColor: print.paper, alignItems: 'center', justifyContent: 'center' }}>
            {image.src ? <View {...webData({ lmcLoungeZoom: 'true' })}><Image source={{ uri: image.src }} accessibilityLabel={member.name} style={{ width: size, height: size }} /></View>
                : <Text style={{ fontSize: Math.round(size * 0.4), lineHeight: Math.round(size * 0.55), color: print.ink, ...serif }}>{[...member.name.trim()].at(-1) ?? ''}</Text>}
        </View>
    );
}

function StatusDot({ status }: { status: BriefingDigitalStaff['status'] }) {
    const c = useLoungePalette();
    return <Dot color={status === 'active' ? c.live : status === 'scheduled' ? c.accent : c.mute} breathing={status === 'active'} />;
}

export function Dot({ color, breathing }: { color: string; breathing: boolean }) {
    return (
        <View style={{ width: 8, height: 8 }}>
            {breathing ? <View {...webData({ lmcLoungeBreathe: 'true' })} style={{ position: 'absolute', width: 8, height: 8, borderRadius: 4, backgroundColor: color, opacity: 0 }} /> : null}
            <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />
        </View>
    );
}

export function StaffWall({ staff, width, pending, onAsk }: { staff: BriefingDigitalStaff[]; width: number; pending: string | null; onAsk: (member: BriefingDigitalStaff) => void }) {
    const c = useLoungePalette();
    const zh = isZh();
    const columns = wallColumns(width);
    const gap = 20;
    const cardWidth = Math.floor((width - gap * (columns - 1)) / columns);
    const onDuty = staffOnDuty(staff);
    return (
        <View testID="lounge-staff" style={{ gap: 28 }}>
            <Reveal><SectionHeading title={zh ? '数字员工值班墙' : 'Digital staff on duty'} aside={zh ? `${staff.length} 位员工，${onDuty} 位值守中` : `${onDuty} of ${staff.length} on duty`} /></Reveal>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap }}>
                {staff.map((member, index) => (
                    <Reveal key={member.id} order={index % columns} style={{ width: cardWidth }}><View testID={`lounge-staff-${member.id}`} {...webData({ lmcLoungeCard: 'true' })} style={{ flexGrow: 1, borderRadius: 14, padding: 22, gap: 16, backgroundColor: c.paper, borderWidth: 1, borderColor: c.line }}>
                        <CardGlow />
                        <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between' }}>
                            <Portrait member={member} size={76} />
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, height: 24 }}>
                                <StatusDot status={member.status} />
                                <Text style={{ fontSize: 12, lineHeight: 18, color: c.sub }}>{staffStatusLabel(member.status, zh)}</Text>
                            </View>
                        </View>
                        <View style={{ gap: 8, flexGrow: 1 }}>
                            <Text style={{ fontSize: 22, lineHeight: 30, color: c.ink, ...serif }}>{member.name}</Text>
                            <View style={{ alignSelf: 'flex-start', maxWidth: '100%', borderRadius: 11, paddingHorizontal: 10, paddingVertical: 2, backgroundColor: c.soft }}>
                                <Text style={{ fontSize: 12, lineHeight: 18, color: c.sub }}>{member.role}</Text>
                            </View>
                            <Text style={{ fontSize: 14, lineHeight: 22, color: c.sub }}>{member.duty}</Text>
                        </View>
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingTop: 14, borderTopWidth: 1, borderTopColor: c.line }}>
                            <Figure value={member.metricValue} unit={member.metricUnit} size={34} color={c.ink} unitColor={c.sub} />
                            <LoungeButton testID={`lounge-staff-ask-${member.id}`} kind="outline" size={36} label={zh ? '问问 TA' : 'Ask'} busy={pending === `staff-${member.id}`} disabled={pending !== null && pending !== `staff-${member.id}`} onPress={() => onAsk(member)} trail style={{ paddingHorizontal: 14 }} />
                        </View>
                    </View></Reveal>
                ))}
            </View>
        </View>
    );
}

/** Specialists at work now, as a ruled list: who, what they last delivered, and the week's figure. */
export function LiveSpecialistsLedger({ specialists, width, onOpenHub, onOpenDeliverable }: { specialists: LiveReadingRoomSpecialist[]; width: number; onOpenHub: () => void; onOpenDeliverable: (item: SpecialistDeliverable) => void }) {
    const c = useLoungePalette();
    const wide = width >= 860;
    const now = Date.now();
    return (
        <View testID="lounge-live-specialists" style={{ gap: 0 }}>
            <Reveal><SectionHeading title={t('lmc.specialists.liveTitle')} aside={<LoungeButton testID="lounge-specialists-open" kind="outline" size={36} label={t('lmc.specialists.liveOpen')} onPress={onOpenHub} trail />} /></Reveal>
            {specialists.map((item, index) => {
                const color = item.status === 'needs_approval' ? c.accent : item.status === 'active' ? c.live : item.status === 'scheduled' ? c.sub : c.mute;
                const deliverable = item.latestDeliverable;
                return (
                    <Reveal key={item.id} order={Math.min(index, 3)}><View testID={`lounge-live-${item.id}`} style={{ flexDirection: wide ? 'row' : 'column', alignItems: wide ? 'center' : 'stretch', gap: wide ? 32 : 12, paddingVertical: 20, borderBottomWidth: 1, borderBottomColor: c.line }}>
                        <View style={{ width: wide ? 280 : undefined, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
                            <View style={{ width: 44, height: 44, borderRadius: 22, flexShrink: 0, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: c.line, backgroundColor: c.paper }}>
                                <Ionicons name={specialistIcon(item.icon)} size={19} color={c.ink} />
                            </View>
                            <View style={{ flex: 1, minWidth: 0 }}>
                                <Text style={{ fontSize: 20, lineHeight: 28, color: c.ink, ...serif }}>{item.name}</Text>
                                <Text style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>{item.role}</Text>
                            </View>
                        </View>
                        <View style={{ flex: wide ? 1 : undefined, minWidth: 0, gap: 6 }}>
                            <Text numberOfLines={3} style={{ fontSize: 14, lineHeight: 22, color: c.sub }}>{item.lastSummary || item.duty}</Text>
                            {deliverable ? (
                                <Pressable testID={`lounge-live-deliverable-${item.id}`} accessibilityRole="link" accessibilityLabel={deliverable.label} onPress={() => onOpenDeliverable(deliverable)} hitSlop={{ top: 6, bottom: 6 }} style={({ pressed }) => ({ alignSelf: 'flex-start', maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 6, opacity: pressed ? 0.75 : 1 })}>
                                    <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 13, lineHeight: 20, color: c.accent, ...Typography.default('semiBold') }}>{deliverable.label}</Text>
                                    <Ionicons name="arrow-forward" size={13} color={c.accent} />
                                </Pressable>
                            ) : null}
                        </View>
                        <View style={{ width: wide ? 230 : undefined, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
                            <View style={{ flexShrink: 1, minWidth: 0 }}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                                    <Dot color={color} breathing={item.status === 'active'} />
                                    <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, lineHeight: 18, color: c.sub }}>{liveStatusLabel(item.status)}</Text>
                                </View>
                                {item.lastRunAt ? <Text style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>{formatRelativeShort(item.lastRunAt, now)}</Text> : null}
                            </View>
                            <Figure value={String(item.completed7d)} unit={t('lmc.specialists.liveUnit')} size={30} color={c.ink} unitColor={c.sub} />
                        </View>
                    </View></Reveal>
                );
            })}
        </View>
    );
}

export function HighlightGrid({ highlights, width, pending, onAsk }: { highlights: BriefingHighlight[]; width: number; pending: string | null; onAsk: (highlight: BriefingHighlight) => void }) {
    const c = useLoungePalette();
    const zh = isZh();
    const columns = width >= 600 ? 2 : 1;
    const gap = 20;
    return (
        <View testID="lounge-highlights" style={{ width, gap: 28 }}>
            <Reveal><SectionHeading title={zh ? '团队提效精选' : 'Team highlights'} aside={zh ? `${highlights.length} 个案例` : `${highlights.length} stories`} /></Reveal>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap }}>
                {highlights.map((item, index) => (
                    <Reveal key={item.id} order={index % columns} style={{ width: Math.floor((width - gap * (columns - 1)) / columns) }}><View {...webData({ lmcLoungeCard: 'true' })} style={{ flexGrow: 1, borderRadius: 14, padding: 24, gap: 12, backgroundColor: c.paper, borderWidth: 1, borderColor: c.line }}>
                        <CardGlow />
                        <Text style={{ fontSize: 22, lineHeight: 30, color: c.accent, ...serif }}>{item.impactTag}</Text>
                        <View style={{ gap: 6, flexGrow: 1 }}>
                            <Text style={{ fontSize: 17, lineHeight: 26, color: c.ink, ...Typography.default('semiBold') }}>{item.title}</Text>
                            <Text style={{ fontSize: 14, lineHeight: 23, color: c.sub }}>{item.summary}</Text>
                        </View>
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingTop: 10, borderTopWidth: 1, borderTopColor: c.line }}>
                            <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 20, color: c.mute }}>{[item.contributor, item.category].filter(Boolean).join(' · ')}</Text>
                            <LoungeButton testID={`lounge-highlight-ask-${item.id}`} size={36} label={zh ? '了解详情' : 'Learn more'} busy={pending === `highlight-${item.id}`} disabled={pending !== null && pending !== `highlight-${item.id}`} onPress={() => onAsk(item)} trail style={{ marginRight: -12 }} />
                        </View>
                    </View></Reveal>
                ))}
            </View>
        </View>
    );
}

export function AdoptionPulse({ adoption, width }: { adoption: BriefingAdoption; width: number }) {
    const c = useLoungePalette();
    const zh = isZh();
    const stats = [
        adoption.avgDailyHours ? { value: adoption.avgDailyHours, label: zh ? '活跃人均日用时长' : 'Daily use per person' } : null,
        adoption.sharedSkillsCount !== undefined ? { value: String(adoption.sharedSkillsCount), label: zh ? '共享技能' : 'Shared skills' } : null,
        adoption.resolvedFeedbackCount !== undefined ? { value: String(adoption.resolvedFeedbackCount), label: zh ? '反馈已解决' : 'Feedback resolved' } : null,
    ].filter((item) => item !== null);
    return (
        <View testID="lounge-adoption" style={{ width, gap: 28 }}>
            <Reveal><SectionHeading title={zh ? '团队使用脉搏' : 'Adoption pulse'} /></Reveal>
            <View style={{ gap: 26 }}>
                <Reveal style={{ gap: 4 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
                        <Text style={{ fontSize: 56, lineHeight: 66, color: c.ink, ...figures }}>{adoption.activeUsers}</Text>
                        <Text style={{ fontSize: 16, lineHeight: 24, color: c.sub }}>{zh ? `/ ${adoption.totalUsers} 人活跃` : `of ${adoption.totalUsers} active`}</Text>
                    </View>
                    <Text style={{ fontSize: 14, lineHeight: 22, color: c.mute }}>{adoption.activeRateLabel || (zh ? `活跃率 ${adoptionRate(adoption)}%` : `${adoptionRate(adoption)}% active`)}</Text>
                </Reveal>
                {adoption.departments.length > 0 ? (
                    <View style={{ gap: 16 }}>
                        {adoption.departments.map((department, index) => (
                            <Reveal key={department.name} order={index} style={{ gap: 7 }}>
                                <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
                                    <Text style={{ flex: 1, minWidth: 0, fontSize: 14, lineHeight: 20, color: c.ink }}>{department.name}</Text>
                                    <Text style={{ fontSize: 13, lineHeight: 20, color: c.mute, fontVariant: ['tabular-nums'] }}>{[`${department.sharePercent}%`, department.headcountLabel].filter(Boolean).join(' · ')}</Text>
                                </View>
                                <View style={{ height: 2, backgroundColor: c.line }}><View {...webData({ lmcLoungeGrow: 'true' })} style={{ height: 2, width: `${clampPercent(department.sharePercent)}%`, backgroundColor: c.ink }} /></View>
                            </Reveal>
                        ))}
                    </View>
                ) : null}
                {stats.length > 0 ? (
                    <Reveal style={{ flexDirection: 'row', gap: 16, paddingTop: 18, borderTopWidth: 1, borderTopColor: c.line }}>
                        {stats.map((item) => (
                            <View key={item.label} style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                <Text style={{ fontSize: 26, lineHeight: 34, color: c.ink, ...figures }}>{item.value}</Text>
                                <Text style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>{item.label}</Text>
                            </View>
                        ))}
                    </Reveal>
                ) : null}
            </View>
        </View>
    );
}
