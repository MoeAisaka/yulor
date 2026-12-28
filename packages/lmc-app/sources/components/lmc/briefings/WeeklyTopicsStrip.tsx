/** The week's five fixed topics: a row of short cards, and the one that is open in full underneath. */
import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import type { BriefingWeeklyTopic } from '@/sync/apiBriefings';
import { LoungeButton, SectionHeading } from './loungeControls';
import { Appear } from './loungeMotion';
import { isZh, serif, useLoungePalette, webData, type LoungePalette } from './loungeTheme';
import { topicColumns, topicStatusLabel, weeklyTopicsOf } from './weeklyTopics';

const GAP = 12;

const statusInk = (c: LoungePalette, status: BriefingWeeklyTopic['status']) => (
    status === 'highlight' ? c.accent : status === 'watch' ? c.caution : status === 'risk' ? c.danger : c.live
);

export const WeeklyTopicsStrip = React.memo(function WeeklyTopicsStrip({ topics, width, paneWidth, pending = null, onAsk, onOpenResource }: {
    topics: readonly BriefingWeeklyTopic[] | null | undefined;
    width: number;
    /** What the breakpoints go by; the strip itself is a little narrower. */
    paneWidth: number;
    pending?: string | null;
    onAsk: (topic: BriefingWeeklyTopic) => void;
    onOpenResource?: (resourceId: string) => void;
}) {
    const c = useLoungePalette();
    const zh = isZh();
    const shown = React.useMemo(() => weeklyTopicsOf(topics), [topics]);
    const [openId, setOpenId] = React.useState<string | null>(null);
    if (shown.length === 0) return null;
    const columns = topicColumns(paneWidth, shown.length);
    const stacked = columns === 1;
    const cardWidth = stacked ? width : Math.floor((width - GAP * (columns - 1)) / columns);
    const open = shown.find((topic) => topic.id === openId) ?? null;
    const detail = open ? (
        <Appear key={open.id} motion="fade">
            <TopicDetail topic={open} busy={pending === `topic-${open.id}`} disabled={pending !== null} onAsk={() => onAsk(open)} onOpenResource={onOpenResource} onClose={() => setOpenId(null)} />
        </Appear>
    ) : null;
    return (
        <View testID="weekly-topics" style={{ width, gap: 16 }}>
            <SectionHeading small title={zh ? '本周焦点专题' : 'Topics of the week'} />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: GAP }}>
                {shown.map((topic) => {
                    const selected = topic.id === open?.id;
                    const ink = statusInk(c, topic.status);
                    return (
                        <React.Fragment key={topic.id}>
                            <Pressable testID={`weekly-topic-${topic.id}`} accessibilityRole="button" accessibilityLabel={`${topic.slot} ${topic.title}`} accessibilityState={{ expanded: selected }} onPress={() => setOpenId(selected ? null : topic.id)} {...webData({ lmcLoungeCard: 'true' })}
                                style={{ width: cardWidth, borderRadius: 14, padding: 16, gap: 8, backgroundColor: selected ? c.soft : c.paper, borderWidth: 1, borderColor: selected ? c.ink : c.line }}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                    <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 12, lineHeight: 18, color: c.mute }}>{topic.slot}</Text>
                                    <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: ink }} />
                                    <Text numberOfLines={1} style={{ flexShrink: 0, maxWidth: '55%', fontSize: 12, lineHeight: 18, color: ink }}>{topicStatusLabel(topic, zh)}</Text>
                                </View>
                                <Text numberOfLines={2} style={{ minHeight: stacked ? undefined : 48, fontSize: 17, lineHeight: 24, color: c.ink, ...serif }}>{topic.title}</Text>
                                {topic.keyMetric ? (
                                    <View style={{ alignSelf: 'flex-start', maxWidth: '100%', borderRadius: 11, paddingHorizontal: 9, paddingVertical: 2, backgroundColor: c.soft }}>
                                        <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: c.ink, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}>{topic.keyMetric}</Text>
                                    </View>
                                ) : stacked ? null : <View style={{ height: 22 }} />}
                                <Text numberOfLines={2} style={{ minHeight: stacked ? undefined : 40, fontSize: 13, lineHeight: 20, color: c.sub }}>{topic.summary}</Text>
                            </Pressable>
                            {stacked && selected ? <View style={{ width }}>{detail}</View> : null}
                        </React.Fragment>
                    );
                })}
            </View>
            {stacked ? null : detail}
        </View>
    );
});

function TopicDetail({ topic, busy, disabled, onAsk, onOpenResource, onClose }: { topic: BriefingWeeklyTopic; busy: boolean; disabled: boolean; onAsk: () => void; onOpenResource?: (resourceId: string) => void; onClose: () => void }) {
    const c = useLoungePalette();
    const zh = isZh();
    const meta = [topic.owner ? (zh ? `负责人 ${topic.owner}` : `Owner: ${topic.owner}`) : null, topic.updatedAtLabel].filter(Boolean).join(' · ');
    return (
        <View testID={`weekly-topic-detail-${topic.id}`} style={{ borderRadius: 14, padding: 20, gap: 14, backgroundColor: c.paper, borderWidth: 1, borderColor: c.line }}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
                <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                    <Text accessibilityRole="header" style={{ fontSize: 20, lineHeight: 28, color: c.ink, ...serif }}>{topic.title}</Text>
                    {meta ? <Text style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>{meta}</Text> : null}
                </View>
                <Pressable testID="weekly-topic-close" accessibilityRole="button" accessibilityLabel={zh ? '收起' : 'Close'} onPress={onClose} style={{ width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: c.soft }}>
                    <Ionicons name="close" size={17} color={c.ink} />
                </Pressable>
            </View>
            <Text style={{ fontSize: 14, lineHeight: 23, color: c.sub }}>{topic.summary}</Text>
            {topic.bullets.length > 0 ? (
                <View style={{ gap: 8 }}>
                    {topic.bullets.slice(0, 5).map((bullet, index) => (
                        <View key={index} style={{ flexDirection: 'row', gap: 10 }}>
                            <View style={{ width: 4, height: 4, borderRadius: 2, marginTop: 10, backgroundColor: c.mute }} />
                            <Text style={{ flex: 1, minWidth: 0, fontSize: 14, lineHeight: 23, color: c.ink }}>{bullet}</Text>
                        </View>
                    ))}
                </View>
            ) : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <LoungeButton testID={`weekly-topic-ask-${topic.id}`} kind="primary" size={38} busy={busy} disabled={disabled} label={zh ? '就本专题提问' : 'Ask about this topic'} onPress={onAsk} />
                {topic.resourceId && onOpenResource ? <LoungeButton testID={`weekly-topic-resource-${topic.id}`} kind="outline" size={38} icon="document-text-outline" label={zh ? '查看关联资源' : 'Open the source'} onPress={() => onOpenResource(topic.resourceId!)} /> : null}
            </View>
        </View>
    );
}
