import * as React from 'react';
import { ScrollView, useWindowDimensions, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import type { HubLibrary, HubResource } from '@/sync/apiNativeHub';
import { t } from '@/text';
import { webStyle } from '../../briefings/loungeTheme';
import { buildWeeklyHubDigest } from './hubEnhancements';
import { HubLayer } from './HubLayer';
import { HubChip, HubOpening, HubTool } from './HubOpening';
import { HubWhen } from './HubWhen';
import { digits, medium, plain, useHubPalette } from './hubTheme';

export const HubWeeklyDigestModal = React.memo(function HubWeeklyDigestModal({
    library,
    asking,
    onAsk,
    onOpen,
    onClose,
}: {
    library: HubLibrary;
    asking: string | null;
    onAsk: (resource: HubResource) => void;
    onOpen: (resource: HubResource, list: readonly HubResource[]) => void;
    onClose: () => void;
}) {
    const c = useHubPalette();
    const { width, height } = useWindowDimensions();
    const wide = width >= 680;
    const [project, setProject] = React.useState('');
    const [onlySubscribed, setOnlySubscribed] = React.useState(false);

    const digest = React.useMemo(() => buildWeeklyHubDigest(library), [library]);
    const topicNames = React.useMemo(() => new Map(library.topics.map((topic) => [topic.id, topic.name])), [library.topics]);

    const visibleItems = React.useMemo(() => {
        return digest.items.filter((item) => {
            if (project && item.project !== project) return false;
            if (onlySubscribed && !item.topicIds.some((tid) => digest.subscribedTopicIds.has(tid))) return false;
            return true;
        });
    }, [digest.items, digest.subscribedTopicIds, project, onlySubscribed]);

    const kpis = [
        { label: t('lmc.hub.digestUpdated7d'), value: String(digest.items.length) },
        { label: t('lmc.hub.digestProjects'), value: String(digest.projectCounts.length) },
        { label: t('lmc.hub.digestUnread'), value: String(digest.unreadCount) },
        { label: t('lmc.hub.digestSubscribed'), value: String(digest.subscribedUpdatesCount) },
    ];

    return (
        <HubLayer onClose={onClose}>
            <View
                testID="hub-weekly-digest-modal"
                style={{
                    flex: 1,
                    backgroundColor: 'rgba(0,0,0,0.58)',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: wide ? 24 : 12,
                }}
            >
                <Pressable interaction="none" accessibilityRole="button" accessibilityLabel={t('lmc.hub.hideDetails')} onPress={onClose} style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }} />
                <View
                    style={[
                        {
                            width: '100%',
                            maxWidth: 820,
                            maxHeight: Math.min(780, Math.max(440, height - (wide ? 48 : 24))),
                            borderRadius: 22,
                            backgroundColor: c.paper,
                            borderWidth: 1,
                            borderColor: c.line,
                            overflow: 'hidden',
                        },
                        webStyle({ boxShadow: '0 24px 64px -16px rgba(0,0,0,0.45)' }),
                    ]}
                >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 20, paddingVertical: 15, borderBottomWidth: 1, borderBottomColor: c.line }}>
                        <Ionicons name="calendar-outline" size={18} color={c.ink} />
                        <View style={{ flex: 1, minWidth: 0 }}>
                            <Text numberOfLines={1} style={{ fontSize: 16, lineHeight: 23, color: c.ink, ...medium }}>
                                {t('lmc.hub.digestTitle')}
                            </Text>
                            <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: c.sub, ...plain }}>
                                {t('lmc.hub.digestSubtitle')}
                            </Text>
                        </View>
                        <HubTool testID="hub-digest-close" size={32} icon="close" label={t('lmc.hub.hideDetails')} onPress={onClose} />
                    </View>

                    <ScrollView contentContainerStyle={{ padding: 20, gap: 16 }}>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                            {kpis.map((kpi) => (
                                <View
                                    key={kpi.label}
                                    style={{
                                        flexGrow: 1,
                                        flexBasis: wide ? '22%' : '45%',
                                        borderRadius: 14,
                                        borderWidth: 1,
                                        borderColor: c.line,
                                        backgroundColor: c.canvas,
                                        paddingHorizontal: 14,
                                        paddingVertical: 11,
                                        gap: 2,
                                    }}
                                >
                                    <Text style={{ fontSize: 22, lineHeight: 28, color: c.ink, ...medium, ...digits }}>{kpi.value}</Text>
                                    <Text style={{ fontSize: 12, lineHeight: 17, color: c.sub, ...plain }}>{kpi.label}</Text>
                                </View>
                            ))}
                        </View>

                        {digest.projectCounts.length > 0 ? (
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                                <HubChip
                                    testID="hub-digest-project-all"
                                    label={`${t('lmc.hub.anyProject')} (${digest.items.length})`}
                                    on={project === '' && !onlySubscribed}
                                    onPress={() => { setProject(''); setOnlySubscribed(false); }}
                                />
                                {digest.subscribedUpdatesCount > 0 ? (
                                    <HubChip
                                        testID="hub-digest-subscribed-only"
                                        label={`${t('lmc.hub.topicSubscribedOnly')} (${digest.subscribedUpdatesCount})`}
                                        on={onlySubscribed}
                                        onPress={() => setOnlySubscribed((prev) => !prev)}
                                    />
                                ) : null}
                                {digest.projectCounts.map((p) => (
                                    <HubChip
                                        key={p.name}
                                        testID={`hub-digest-project-${p.name}`}
                                        label={`${p.name} (${p.count})`}
                                        on={project === p.name}
                                        onPress={() => setProject((prev) => (prev === p.name ? '' : p.name))}
                                    />
                                ))}
                            </View>
                        ) : null}

                        {visibleItems.length === 0 ? (
                            <View style={{ paddingVertical: 36, alignItems: 'center', gap: 6 }}>
                                <Text style={{ fontSize: 15, color: c.ink, ...medium }}>{t('lmc.hub.digestEmpty')}</Text>
                                <Text style={{ fontSize: 13, color: c.sub }}>{t('lmc.hub.digestEmptyBody')}</Text>
                            </View>
                        ) : (
                            <View style={{ gap: 10 }}>
                                {visibleItems.map((item) => {
                                    const subTopics = item.topicIds
                                        .filter((tid) => digest.subscribedTopicIds.has(tid))
                                        .map((tid) => topicNames.get(tid))
                                        .filter(Boolean);
                                    return (
                                        <View
                                            key={item.id}
                                            testID={`hub-digest-item-${item.id}`}
                                            style={{
                                                borderRadius: 16,
                                                borderWidth: 1,
                                                borderColor: c.line,
                                                backgroundColor: c.canvas,
                                                padding: 14,
                                                gap: 8,
                                            }}
                                        >
                                            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
                                                <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                                                        {item.readByMe ? null : (
                                                            <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.ink }} />
                                                        )}
                                                        <Text style={{ fontSize: 15, lineHeight: 22, color: c.ink, ...medium }}>
                                                            {item.name}
                                                        </Text>
                                                        {subTopics.length > 0 ? (
                                                            <View style={{ borderRadius: 8, paddingHorizontal: 7, paddingVertical: 1, backgroundColor: c.fill }}>
                                                                <Text style={{ fontSize: 11, color: c.ink }}>
                                                                    {subTopics[0]}
                                                                </Text>
                                                            </View>
                                                        ) : null}
                                                    </View>
                                                    {item.conclusion || item.description ? (
                                                        <Text numberOfLines={2} style={{ fontSize: 13, lineHeight: 20, color: c.sub, ...plain }}>
                                                            {item.conclusion || item.description}
                                                        </Text>
                                                    ) : null}
                                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                                                        <Text style={{ fontSize: 12, color: c.mute, ...plain }}>
                                                            {[item.project, item.type, item.ownerName].filter(Boolean).join(' · ')}
                                                        </Text>
                                                        <HubWhen at={item.updatedAt} />
                                                    </View>
                                                </View>
                                                <HubOpening
                                                    id={`digest-${item.id}`}
                                                    short={!wide}
                                                    name={item.name}
                                                    asking={asking === item.id}
                                                    onAsk={() => { onClose(); onAsk(item); }}
                                                    onOpen={() => { onClose(); onOpen(item, visibleItems); }}
                                                />
                                            </View>
                                        </View>
                                    );
                                })}
                            </View>
                        )}
                    </ScrollView>
                </View>
            </View>
        </HubLayer>
    );
});
