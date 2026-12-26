import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Modal } from '@/modal';
import { deleteHubTopic, removeHubTopicItem, updateHubTopic, type HubResource, type HubTopic } from '@/sync/apiNativeHub';
import { t } from '@/text';
import { LoungeButton } from '../../briefings/loungeControls';
import { figures, isWeb, serif, useLoungePalette } from '../../briefings/loungeTheme';
import { showToast } from '../../Toast';
import { hubActionFailure } from './hubActions';
import { openHubTopicDialog, openHubTopicItemDialog } from './hubDialogs';
import { topicTimeline } from './hubModel';

/** A subject and the entries that tell its story, along one line. */
export function HubTopics({ topics, resources, roomy, onOpen }: { topics: readonly HubTopic[]; resources: readonly HubResource[]; roomy: boolean; onOpen: (resource: HubResource, list: readonly HubResource[]) => void }) {
    const c = useLoungePalette();
    if (topics.length === 0) return (
        <View testID="hub-topics-empty" style={{ alignItems: 'center', gap: 10, paddingVertical: 72 }}>
            <Text style={{ fontSize: 22, lineHeight: 32, color: c.ink, ...serif }}>{t('lmc.hub.topicsEmpty')}</Text>
            <Text style={{ maxWidth: 420, textAlign: 'center', fontSize: 14, lineHeight: 23, color: c.sub }}>{t('lmc.hub.topicsEmptyBody')}</Text>
            {isWeb ? <LoungeButton testID="hub-topic-new" kind="outline" label={t('lmc.hub.topicNew')} onPress={() => openHubTopicDialog()} style={{ marginTop: 8 }} /> : null}
        </View>
    );
    return (
        <View testID="hub-topics" style={{ gap: 44 }}>
            {isWeb ? <View style={{ alignSelf: 'flex-start' }}><LoungeButton testID="hub-topic-new" kind="outline" size={36} icon="add" label={t('lmc.hub.topicNew')} onPress={() => openHubTopicDialog()} /></View> : null}
            {topics.map((topic) => <Topic key={topic.id} topic={topic} resources={resources} roomy={roomy} onOpen={onOpen} />)}
        </View>
    );
}

function Topic({ topic, resources, roomy, onOpen }: { topic: HubTopic; resources: readonly HubResource[]; roomy: boolean; onOpen: (resource: HubResource, list: readonly HubResource[]) => void }) {
    const c = useLoungePalette();
    const entries = topicTimeline(topic, resources);
    const list = entries.map((entry) => entry.resource);
    const run = (call: () => Promise<unknown>) => void call().catch((error) => showToast(hubActionFailure(error), 'error'));
    const remove = async () => {
        if (await Modal.confirm(t('lmc.hub.topicDeleteTitle', { name: topic.name }), t('lmc.hub.topicDeleteBody'), { confirmText: t('common.delete'), destructive: true })) run(() => deleteHubTopic(topic.id));
    };
    return (
        <View testID={`hub-topic-${topic.id}`} style={{ gap: 6 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: 12, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: c.line }}>
                <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 240, minWidth: 0, gap: 3 }}>
                    <Text accessibilityRole="header" style={{ fontSize: 22, lineHeight: 32, color: c.ink, ...serif }}>{topic.name}</Text>
                    {topic.note ? <Text style={{ fontSize: 14, lineHeight: 22, color: c.sub }}>{topic.note}</Text> : null}
                </View>
                {isWeb ? (
                    <View style={{ flexDirection: 'row', gap: 2, marginRight: -8 }}>
                        <LoungeButton testID={`hub-topic-add-${topic.id}`} size={34} icon="add" label={t('lmc.hub.topicAdd')} onPress={() => openHubTopicItemDialog(topic)} />
                        {topic.canManage ? <Tool testID={`hub-topic-edit-${topic.id}`} icon="create-outline" label={t('lmc.hub.edit')} onPress={() => openHubTopicDialog(topic)} /> : null}
                        {topic.canManage ? <Tool testID={`hub-topic-delete-${topic.id}`} icon="trash-outline" label={t('common.delete')} onPress={() => void remove()} /> : null}
                    </View>
                ) : null}
            </View>
            {entries.length === 0 ? <Text style={{ paddingVertical: 14, fontSize: 14, lineHeight: 22, color: c.mute }}>{t('lmc.hub.topicNothing')}</Text> : entries.map(({ resource, day, stage, lead, canRemove }, index) => (
                <View key={resource.id} style={{ flexDirection: 'row', gap: roomy ? 20 : 12 }}>
                    <View style={{ width: roomy ? 112 : 74, paddingTop: 15 }}>
                        <Text style={{ fontSize: roomy ? 15 : 13, lineHeight: 20, color: c.ink, ...figures }}>{day}</Text>
                        {stage ? <Text numberOfLines={2} style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>{stage}</Text> : null}
                    </View>
                    <View style={{ width: 9, alignItems: 'center' }}>
                        <View style={{ position: 'absolute', top: index === 0 ? 24 : 0, bottom: index === entries.length - 1 ? undefined : 0, height: index === entries.length - 1 ? 24 : undefined, width: 1, backgroundColor: c.line }} />
                        <View style={{ marginTop: 20, width: 9, height: 9, borderRadius: 5, borderWidth: 1, borderColor: lead ? c.ink : c.mute, backgroundColor: lead ? c.ink : c.canvas }} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                        <Pressable testID={`hub-topic-open-${resource.id}`} accessibilityRole="button" accessibilityLabel={resource.name} onPress={() => onOpen(resource, list)} style={{ flex: 1, minWidth: 0, borderRadius: 12, paddingVertical: 12, paddingHorizontal: 10, gap: 2 }}>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                                <Text style={{ flexShrink: 1, fontSize: 15, lineHeight: 23, color: c.ink, ...Typo.medium }}>{resource.name}</Text>
                                {lead ? <View style={{ borderRadius: 10, borderWidth: 1, borderColor: c.line, paddingHorizontal: 8 }}><Text style={{ fontSize: 12, lineHeight: 18, color: c.ink }}>{t('lmc.hub.lead')}</Text></View> : null}
                            </View>
                            {resource.conclusion || resource.description ? <Text numberOfLines={2} style={{ fontSize: 13, lineHeight: 21, color: c.sub }}>{resource.conclusion || resource.description}</Text> : null}
                        </Pressable>
                        {isWeb && topic.canManage ? <Tool testID={`hub-topic-lead-${resource.id}`} icon={lead ? 'ribbon' : 'ribbon-outline'} label={lead ? t('lmc.hub.leadClear') : t('lmc.hub.leadSet')} onPress={() => run(() => updateHubTopic(topic.id, { leadResourceId: lead ? null : resource.id }))} /> : null}
                        {isWeb && canRemove ? <Tool testID={`hub-topic-remove-${resource.id}`} icon="close" label={t('lmc.hub.topicRemove')} onPress={() => run(() => removeHubTopicItem(topic.id, resource.id))} /> : null}
                    </View>
                </View>
            ))}
        </View>
    );
}

const Typo = { medium: { fontWeight: '500' as const } };

function Tool({ icon, label, onPress, testID }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void; testID: string }) {
    const c = useLoungePalette();
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} tooltip={label} onPress={onPress} style={{ width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' }}>
            <Ionicons name={icon} size={16} color={c.sub} />
        </Pressable>
    );
}
