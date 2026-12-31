import * as React from 'react';
import { Image, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Modal } from '@/modal';
import { createHubTopic, deleteHubTopic, removeHubTopicItem, reorderHubTopics, setHubTopicSubscription, updateHubTopic, type HubResource, type HubTopic } from '@/sync/apiNativeHub';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { isWeb } from '../../briefings/loungeTheme';
import { showToast } from '../../Toast';
import { hubActionFailure } from './hubActions';
import { openHubTopicDialog, openHubTopicItemDialog } from './hubDialogs';
import { HubButton, HubChip, HubOpening } from './HubOpening';
import { digits, medium, plain, useHubPalette } from './hubTheme';
import { modelArt } from './hubWhiteModels';
import { isHubApp, suggestTopicClusters, topicTimeline, type SuggestedTopicCluster } from './hubModel';

interface Ways { resources: readonly HubResource[]; roomy: boolean; asking: string | null; onAsk: (resource: HubResource) => void; onOpen: (resource: HubResource, list: readonly HubResource[]) => void; /** On the stage. */ onShow: (resource: HubResource, list: readonly HubResource[]) => void }

/** Moves `fromId` to the position of `toId` inside `allIds`, preserving all other entries. */
export function reorderTopicIds(allIds: readonly string[], fromId: string, toId: string): string[] {
    if (fromId === toId) return [...allIds];
    const fromIdx = allIds.indexOf(fromId);
    const toIdx = allIds.indexOf(toId);
    if (fromIdx < 0 || toIdx < 0) return [...allIds];
    const next = [...allIds];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    return next;
}

/** Deterministic subtle color dot for project distinction on topic pills and headers. */
const TOPIC_PROJECT_DOTS = ['#2563EB', '#059669', '#D97706', '#7C3AED', '#DB2777', '#0891B2'] as const;
function projectDotColor(project: string | undefined): string | null {
    const clean = project?.trim();
    if (!clean) return null;
    let hash = 0;
    for (let i = 0; i < clean.length; i += 1) hash = (hash * 31 + clean.charCodeAt(i)) >>> 0;
    return TOPIC_PROJECT_DOTS[hash % TOPIC_PROJECT_DOTS.length];
}

/** A subject and the entries that tell its story, along one line. */
export function HubTopics({ topics, ...rest }: { topics: readonly HubTopic[] } & Ways) {
    const c = useHubPalette();
    const [onlySubscribed, setOnlySubscribed] = React.useState(false);
    const [selectedProject, setSelectedProject] = React.useState<string>('');
    const [selectedTopicId, setSelectedTopicId] = React.useState<string | null>(null);
    const [draggingId, setDraggingId] = React.useState<string | null>(null);
    const [dragOverId, setDragOverId] = React.useState<string | null>(null);
    const [creatingClusterKey, setCreatingClusterKey] = React.useState<string | null>(null);
    const [dismissedClusters, setDismissedClusters] = React.useState<Record<string, true>>({});

    const subscribedCount = topics.filter((topic) => topic.subscribed).length;
    const topicProjects = React.useMemo(() => {
        const seen = new Set<string>();
        const list: string[] = [];
        for (const topic of topics) {
            const p = topic.project?.trim();
            if (p && !seen.has(p)) {
                seen.add(p);
                list.push(p);
            }
        }
        return list;
    }, [topics]);
    const effectiveProject = selectedProject && topicProjects.includes(selectedProject) ? selectedProject : '';
    const baseTopics = React.useMemo(
        () => topics.filter((topic) => (
            (!onlySubscribed || topic.subscribed)
            && (!effectiveProject || (topic.project?.trim() ?? '') === effectiveProject)
        )),
        [topics, onlySubscribed, effectiveProject],
    );
    const effectiveSelectedId = selectedTopicId && baseTopics.some((topic) => topic.id === selectedTopicId)
        ? selectedTopicId
        : null;
    const shownTopics = effectiveSelectedId
        ? baseTopics.filter((topic) => topic.id === effectiveSelectedId)
        : baseTopics;
    const countByTopicId = React.useMemo(() => {
        const map = new Map<string, number>();
        for (const topic of topics) {
            map.set(topic.id, topicTimeline(topic, rest.resources).length);
        }
        return map;
    }, [topics, rest.resources]);

    const suggestions = React.useMemo(
        () => suggestTopicClusters(rest.resources, topics)
            .filter((cluster) => !dismissedClusters[cluster.key] && (!effectiveProject || cluster.project === effectiveProject)),
        [rest.resources, topics, dismissedClusters, effectiveProject],
    );

    const createFromCluster = React.useCallback(async (cluster: SuggestedTopicCluster) => {
        if (creatingClusterKey) return;
        setCreatingClusterKey(cluster.key);
        try {
            const items = cluster.resources.map((res) => ({
                resourceId: res.id,
                day: new Date(res.updatedAt).toISOString().slice(0, 10),
            }));
            await createHubTopic({
                name: cluster.name,
                project: cluster.project,
                note: t('lmc.hub.topicAutoClusterNote', { project: cluster.project, count: cluster.resources.length }),
                items,
            });
            showToast(t('lmc.hub.topicAutoCreatedToast', { name: cluster.name }), 'success');
        } catch (error) {
            showToast(hubActionFailure(error), 'error');
        } finally {
            setCreatingClusterKey(null);
        }
    }, [creatingClusterKey]);

    const commitReorder = React.useCallback((fromId: string, toId: string) => {
        const allIds = topics.map((topic) => topic.id);
        const nextIds = reorderTopicIds(allIds, fromId, toId);
        if (nextIds.every((id, idx) => id === allIds[idx])) return;
        void reorderHubTopics(nextIds).catch((error) => showToast(hubActionFailure(error), 'error'));
    }, [topics]);

    const nudgeTopic = React.useCallback((topicId: string, delta: -1 | 1) => {
        const visibleIds = baseTopics.map((topic) => topic.id);
        const idx = visibleIds.indexOf(topicId);
        const target = visibleIds[idx + delta];
        if (!target) return;
        commitReorder(topicId, target);
    }, [baseTopics, commitReorder]);

    const suggestionBanner = isWeb && suggestions.length > 0 ? (
        <View testID="hub-topics-suggestions" style={{ borderRadius: 16, borderWidth: 1, borderColor: c.line, backgroundColor: c.paper, paddingHorizontal: 14, paddingVertical: 12, gap: 10 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Ionicons name="sparkles-outline" size={14} color={c.sub} />
                <Text style={{ fontSize: 13, lineHeight: 19, color: c.ink, ...medium }}>{t('lmc.hub.topicAutoSuggestTitle')}</Text>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {suggestions.map((cluster) => {
                    const dot = projectDotColor(cluster.project);
                    const busy = creatingClusterKey === cluster.key;
                    return (
                        <View key={cluster.key} testID={`hub-topic-suggest-${cluster.key}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, paddingLeft: 10, paddingRight: 8, borderRadius: 12, borderWidth: 1, borderColor: c.line, backgroundColor: c.fill }}>
                            {dot ? <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: dot }} /> : null}
                            <View style={{ flexShrink: 1 }}>
                                <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: c.ink, ...medium }}>{cluster.name}</Text>
                                <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: c.mute, ...plain }}>{`${cluster.project} · ${t('lmc.hub.topicAutoSuggestCount', { count: cluster.resources.length })}`}</Text>
                            </View>
                            <HubButton testID={`hub-topic-suggest-create-${cluster.key}`} size={28} icon="add" label={busy ? t('common.loading') : t('lmc.hub.topicAutoCreate')} onPress={() => void createFromCluster(cluster)} />
                            <Pressable
                                testID={`hub-topic-suggest-dismiss-${cluster.key}`}
                                accessibilityRole="button"
                                accessibilityLabel={t('common.cancel')}
                                onPress={() => setDismissedClusters((prev) => ({ ...prev, [cluster.key]: true }))}
                                style={{ width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' }}
                            >
                                <Ionicons name="close" size={13} color={c.mute} />
                            </Pressable>
                        </View>
                    );
                })}
            </View>
        </View>
    ) : null;

    if (topics.length === 0) return (
        <View style={{ gap: 16 }}>
            {suggestionBanner}
            <View testID="hub-topics-empty" style={{ alignItems: 'center', gap: 10, paddingVertical: 72 }}>
                <Text style={{ fontSize: 22, lineHeight: 32, color: c.ink, ...medium }}>{t('lmc.hub.topicsEmpty')}</Text>
                <Text style={{ maxWidth: 420, textAlign: 'center', fontSize: 14, lineHeight: 23, color: c.sub }}>{t('lmc.hub.topicsEmptyBody')}</Text>
                {isWeb ? <HubButton onCanvas testID="hub-topic-new" label={t('lmc.hub.topicNew')} onPress={() => openHubTopicDialog()} /> : null}
            </View>
        </View>
    );
    const canDrag = isWeb && baseTopics.length > 1;
    return (
        <View testID="hub-topics" style={{ gap: 16 }}>
            {topicProjects.length > 0 ? (
                <View testID="hub-topics-project-bar" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                    <HubChip
                        testID="hub-topics-project-all"
                        label={t('lmc.hub.allProjects')}
                        on={effectiveProject === ''}
                        onPress={() => { setSelectedProject(''); setSelectedTopicId(null); }}
                    />
                    {topicProjects.map((proj) => (
                        <HubChip
                            key={proj}
                            testID={`hub-topics-project-${proj}`}
                            label={proj}
                            on={effectiveProject === proj}
                            onPress={() => { setSelectedProject((prev) => (prev === proj ? '' : proj)); setSelectedTopicId(null); }}
                        />
                    ))}
                </View>
            ) : null}
            <View testID="hub-topics-toolbar" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                {isWeb ? <HubButton onCanvas testID="hub-topic-new" size={36} icon="add" label={t('lmc.hub.topicNew')} onPress={() => openHubTopicDialog()} /> : null}
                <HubChip
                    testID="hub-topics-filter-all"
                    label={`${t('lmc.hub.topicsAll')} (${topics.length})`}
                    on={!onlySubscribed && effectiveSelectedId === null}
                    onPress={() => { setOnlySubscribed(false); setSelectedTopicId(null); }}
                />
                <HubChip
                    testID="hub-topics-filter-subscribed"
                    label={`${t('lmc.hub.topicSubscribedOnly')} (${subscribedCount})`}
                    on={onlySubscribed && effectiveSelectedId === null}
                    onPress={() => { setOnlySubscribed(true); setSelectedTopicId(null); }}
                />
                {baseTopics.length > 0 ? <View style={{ width: 1, height: 18, backgroundColor: c.line, marginHorizontal: 2 }} /> : null}
                {baseTopics.map((topic) => {
                    const active = effectiveSelectedId === topic.id;
                    const isOver = dragOverId === topic.id && draggingId !== null && draggingId !== topic.id;
                    const isDragging = draggingId === topic.id;
                    const itemCount = countByTopicId.get(topic.id) ?? 0;
                    const dot = projectDotColor(topic.project);
                    const pill = (
                        <Pressable
                            testID={`hub-topic-pill-${topic.id}`}
                            accessibilityRole="button"
                            accessibilityState={{ selected: active }}
                            accessibilityLabel={`${topic.project ? `${topic.project} · ` : ''}${topic.name} (${itemCount})`}
                            tooltip={canDrag ? t('lmc.hub.topicDragHint') : topic.name}
                            onPress={() => setSelectedTopicId((prev) => (prev === topic.id ? null : topic.id))}
                            style={{
                                height: 32,
                                borderRadius: 16,
                                paddingHorizontal: 12,
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 6,
                                borderWidth: 1,
                                borderColor: isOver ? c.ink : active ? c.ink : c.line,
                                backgroundColor: active ? c.ink : c.paper,
                                opacity: isDragging ? 0.45 : 1,
                            }}
                        >
                            {dot ? <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: active ? c.onInk : dot, opacity: active ? 0.85 : 0.9 }} /> : null}
                            <Text numberOfLines={1} style={{ maxWidth: 160, fontSize: 13, lineHeight: 18, color: active ? c.onInk : c.ink, ...(active ? medium : plain) }}>
                                {topic.name}
                            </Text>
                            <Text style={{ fontSize: 12, lineHeight: 16, color: active ? c.onInk : c.mute, ...digits }}>
                                {itemCount}
                            </Text>
                        </Pressable>
                    );
                    if (!canDrag) return <React.Fragment key={topic.id}>{pill}</React.Fragment>;
                    return (
                        <div
                            key={topic.id}
                            data-testid={`hub-topic-drag-${topic.id}`}
                            draggable
                            onDragStart={(e) => {
                                setDraggingId(topic.id);
                                setDragOverId(null);
                                try {
                                    e.dataTransfer.effectAllowed = 'move';
                                    e.dataTransfer.setData('text/plain', topic.id);
                                } catch { /* ignore */ }
                            }}
                            onDragOver={(e) => {
                                e.preventDefault();
                                try { e.dataTransfer.dropEffect = 'move'; } catch { /* ignore */ }
                                if (dragOverId !== topic.id) setDragOverId(topic.id);
                            }}
                            onDragLeave={() => {
                                if (dragOverId === topic.id) setDragOverId(null);
                            }}
                            onDrop={(e) => {
                                e.preventDefault();
                                let sourceId = draggingId;
                                try {
                                    const dt = e.dataTransfer.getData('text/plain');
                                    if (dt) sourceId = dt;
                                } catch { /* ignore */ }
                                setDraggingId(null);
                                setDragOverId(null);
                                if (sourceId && sourceId !== topic.id) {
                                    commitReorder(sourceId, topic.id);
                                }
                            }}
                            onDragEnd={() => {
                                setDraggingId(null);
                                setDragOverId(null);
                            }}
                            onKeyDown={(e) => {
                                if (!e.altKey) return;
                                if (e.key === 'ArrowLeft') { e.preventDefault(); nudgeTopic(topic.id, -1); }
                                if (e.key === 'ArrowRight') { e.preventDefault(); nudgeTopic(topic.id, 1); }
                            }}
                            style={{ display: 'inline-flex', cursor: isDragging ? 'grabbing' : 'grab' }}
                        >
                            {pill}
                        </div>
                    );
                })}
            </View>
            {suggestionBanner}
            {shownTopics.length === 0 ? (
                <View testID="hub-topics-subscribed-empty" style={{ alignItems: 'center', gap: 8, paddingVertical: 48 }}>
                    <Text style={{ fontSize: 16, lineHeight: 24, color: c.ink, ...medium }}>{t('lmc.hub.topicSubscribedEmpty')}</Text>
                    <Text style={{ maxWidth: 400, textAlign: 'center', fontSize: 13, lineHeight: 21, color: c.sub }}>{t('lmc.hub.topicSubscribedEmptyBody')}</Text>
                </View>
            ) : shownTopics.map((topic) => <Topic key={topic.id} topic={topic} {...rest} />)}
        </View>
    );
}

function Topic({ topic, resources, roomy, asking, onAsk, onOpen, onShow }: { topic: HubTopic } & Ways) {
    const c = useHubPalette();
    const entries = topicTimeline(topic, resources);
    const list = entries.map((entry) => entry.resource);
    const run = (call: () => Promise<unknown>) => void call().catch((error) => showToast(hubActionFailure(error), 'error'));
    const toggleSubscribe = () => {
        const next = !topic.subscribed;
        void setHubTopicSubscription(topic.id, next)
            .then(() => showToast(next ? t('lmc.hub.topicSubscribedToast') : t('lmc.hub.topicUnsubscribedToast'), 'success'))
            .catch((error) => showToast(hubActionFailure(error), 'error'));
    };
    const remove = async () => {
        if (await Modal.confirm(t('lmc.hub.topicDeleteTitle', { name: topic.name }), t('lmc.hub.topicDeleteBody'), { confirmText: t('common.delete'), destructive: true })) run(() => deleteHubTopic(topic.id));
    };
    return (
        <View testID={`hub-topic-${topic.id}`} style={{ borderRadius: 20, paddingHorizontal: roomy ? 24 : 16, paddingVertical: 18, gap: 6, backgroundColor: c.paper }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: 12, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: c.line }}>
                <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 240, minWidth: 0, gap: 4 }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                        <Text accessibilityRole="header" style={{ fontSize: 18, lineHeight: 27, color: c.ink, ...medium }}>{topic.name}</Text>
                        {topic.project ? (
                            <View testID={`hub-topic-project-badge-${topic.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 999, borderWidth: 1, borderColor: c.line, backgroundColor: c.fill, paddingHorizontal: 8, paddingVertical: 2 }}>
                                {projectDotColor(topic.project) ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: projectDotColor(topic.project)! }} /> : null}
                                <Text style={{ fontSize: 11, lineHeight: 16, color: c.sub, ...medium }}>{topic.project}</Text>
                            </View>
                        ) : null}
                    </View>
                    {topic.note ? <Text style={{ fontSize: 14, lineHeight: 22, color: c.sub }}>{topic.note}</Text> : null}
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginRight: isWeb ? -8 : 0 }}>
                    <HubChip
                        testID={`hub-topic-subscribe-${topic.id}`}
                        label={topic.subscribed ? t('lmc.hub.topicSubscribed') : t('lmc.hub.topicSubscribe')}
                        on={Boolean(topic.subscribed)}
                        onPress={toggleSubscribe}
                    />
                    {isWeb ? (
                        <>
                            <HubButton testID={`hub-topic-add-${topic.id}`} size={34} icon="add" label={t('lmc.hub.topicAdd')} onPress={() => openHubTopicItemDialog(topic)} />
                            {topic.canManage ? <Tool testID={`hub-topic-edit-${topic.id}`} icon="create-outline" label={t('lmc.hub.edit')} onPress={() => openHubTopicDialog(topic)} /> : null}
                            {topic.canManage ? <Tool testID={`hub-topic-delete-${topic.id}`} icon="trash-outline" label={t('common.delete')} onPress={() => void remove()} /> : null}
                        </>
                    ) : null}
                </View>
            </View>
            {entries.length === 0 ? <Text style={{ paddingVertical: 14, fontSize: 14, lineHeight: 22, color: c.mute }}>{t('lmc.hub.topicNothing')}</Text> : entries.map(({ resource, day, stage, lead, canRemove }, index) => (
                <View key={resource.id} style={{ flexDirection: 'row', gap: roomy ? 20 : 12 }}>
                    <View style={{ width: roomy ? 112 : 84, paddingTop: 15 }}>
                        <Text style={{ fontSize: roomy ? 15 : 13, lineHeight: 20, color: c.ink, ...digits }}>{day}</Text>
                        {stage ? <Text numberOfLines={2} style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>{stage}</Text> : null}
                    </View>
                    <View style={{ width: 9, alignItems: 'center' }}>
                        <View style={{ position: 'absolute', top: index === 0 ? 24 : 0, bottom: index === entries.length - 1 ? undefined : 0, height: index === entries.length - 1 ? 24 : undefined, width: 1, backgroundColor: c.line }} />
                        <View style={{ marginTop: 20, width: 9, height: 9, borderRadius: 5, borderWidth: 1, borderColor: lead ? c.ink : c.mute, backgroundColor: lead ? c.ink : c.paper }} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', flexWrap: roomy ? 'nowrap' : 'wrap', alignItems: 'center', gap: 4, paddingBottom: roomy ? 0 : 8 }}>
                        <Pressable testID={`hub-topic-show-${resource.id}`} accessibilityRole="button" accessibilityLabel={resource.name} onPress={() => onShow(resource, list)} style={{ flexGrow: 1, flexShrink: 1, flexBasis: roomy ? 240 : 180, minWidth: 0, borderRadius: 12, paddingVertical: 12, paddingHorizontal: 6, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                            <Image source={modelArt(resource.type).thumb} resizeMode="contain" accessibilityIgnoresInvertColors style={[{ width: 48, height: 40 }, c.modelImageStyle]} />
                            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                                <Text style={{ flexShrink: 1, fontSize: 15, lineHeight: 23, color: c.ink, ...medium }}>{resource.name}</Text>
                                {lead ? <View style={{ borderRadius: 10, borderWidth: 1, borderColor: c.line, paddingHorizontal: 8 }}><Text style={{ fontSize: 12, lineHeight: 18, color: c.ink }}>{t('lmc.hub.lead')}</Text></View> : null}
                            </View>
                            {resource.conclusion || resource.description ? <Text numberOfLines={2} style={{ fontSize: 13, lineHeight: 21, color: c.sub }}>{resource.conclusion || resource.description}</Text> : null}
                            </View>
                        </Pressable>
                        <View style={{ paddingVertical: 4 }}><HubOpening id={`topic-${resource.id}`} name={resource.name} openLabel={isHubApp(resource) ? (isChineseLanguage(getCurrentLanguage()) ? '打开应用' : 'Open app') : undefined} asking={asking === resource.id} onAsk={() => onAsk(resource)} onOpen={() => onOpen(resource, list)} /></View>
                        {isWeb && topic.canManage ? <Tool testID={`hub-topic-lead-${resource.id}`} icon={lead ? 'ribbon' : 'ribbon-outline'} label={lead ? t('lmc.hub.leadClear') : t('lmc.hub.leadSet')} onPress={() => run(() => updateHubTopic(topic.id, { leadResourceId: lead ? null : resource.id }))} /> : null}
                        {isWeb && canRemove ? <Tool testID={`hub-topic-remove-${resource.id}`} icon="close" label={t('lmc.hub.topicRemove')} onPress={() => run(() => removeHubTopicItem(topic.id, resource.id))} /> : null}
                    </View>
                </View>
            ))}
        </View>
    );
}

function Tool({ icon, label, onPress, testID }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void; testID: string }) {
    const c = useHubPalette();
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} tooltip={label} onPress={onPress} style={{ width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' }}>
            <Ionicons name={icon} size={16} color={c.sub} />
        </Pressable>
    );
}
