import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { BRIEFING_LIMITS } from '@/sync/apiBriefings';
import { loadHubLibrary, useNativeHubStore } from '@/sync/apiNativeHub';
import { t } from '@/text';
import { LoungeButton } from './loungeControls';
import { useLoungePalette } from './loungeTheme';
import { Input, Label } from './publisherFields';

const LISTED = 40;
const MAX = BRIEFING_LIMITS.linkedResources;

/** The resource center entries an issue is based on, in the order they were chosen. */
export function LinkedResourcesField({ ids, disabled, onChange }: { ids: readonly string[]; disabled: boolean; onChange: (ids: string[]) => void }) {
    const c = useLoungePalette();
    const library = useNativeHubStore((state) => state.library);
    const error = useNativeHubStore((state) => state.error);
    const [picking, setPicking] = React.useState(false);
    const [query, setQuery] = React.useState('');
    React.useEffect(() => { void loadHubLibrary().catch(() => {}); }, []);
    const byId = React.useMemo(() => new Map((library?.resources ?? []).map((item) => [item.id, item])), [library]);
    const found = React.useMemo(() => {
        const words = query.trim().toLocaleLowerCase();
        return (library?.resources ?? []).filter((item) => !item.archived && (!words || `${item.name} ${item.project} ${item.type} ${item.conclusion ?? ''}`.toLocaleLowerCase().includes(words)))
            .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, LISTED);
    }, [library, query]);
    const full = ids.length >= MAX;
    const remove = (id: string) => onChange(ids.filter((item) => item !== id));
    const toggle = (id: string) => { if (ids.includes(id)) remove(id); else if (!full) onChange([...ids, id]); };
    return (
        <View testID="publisher-linked" style={{ gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <View style={{ flex: 1, minWidth: 0 }}><Label text={`${t('lmc.lounge.originals')} ${ids.length}/${MAX}`} /></View>
                <LoungeButton testID="publisher-linked-pick" size={34} icon={picking ? 'checkmark' : 'add'} label={picking ? t('lmc.hub.done') : t('lmc.lounge.linkAdd')} disabled={disabled} onPress={() => { setPicking((value) => !value); setQuery(''); }} style={{ marginRight: -12 }} />
            </View>
            <Text style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>{full && picking ? t('lmc.lounge.linkFull', { max: MAX }) : t('lmc.lounge.linkHint')}</Text>
            {ids.length > 0 ? (
                <View style={{ borderRadius: 12, borderWidth: 1, borderColor: c.line, paddingLeft: 14, paddingRight: 4 }}>
                    {ids.map((id, index) => {
                        const item = byId.get(id);
                        const name = item?.name ?? (library ? t('lmc.lounge.linkGone') : id);
                        return (
                            <View key={id} testID={`publisher-linked-${id}`} style={{ minHeight: 42, flexDirection: 'row', alignItems: 'center', gap: 10, borderTopWidth: index === 0 ? 0 : 1, borderTopColor: c.line }}>
                                <View style={{ flex: 1, minWidth: 0, paddingVertical: 7 }}>
                                    <Text numberOfLines={1} style={{ fontSize: 14, lineHeight: 20, color: item ? c.ink : c.mute }}>{name}</Text>
                                    {item || library ? <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>{item ? `${item.project} · ${item.type}` : id}</Text> : null}
                                </View>
                                <Pressable testID={`publisher-unlink-${id}`} accessibilityRole="button" accessibilityLabel={t('lmc.lounge.linkRemove', { name })} disabled={disabled} onPress={() => remove(id)} style={{ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' }}>
                                    <Ionicons name="close" size={15} color={c.sub} />
                                </Pressable>
                            </View>
                        );
                    })}
                </View>
            ) : null}
            {picking ? (
                <View style={{ gap: 8 }}>
                    <Input testID="publisher-linked-search" label={t('lmc.hub.search')} placeholder={t('lmc.hub.search')} value={query} onChange={setQuery} max={80} />
                    <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ maxHeight: 240, borderRadius: 12, borderWidth: 1, borderColor: c.line }} contentContainerStyle={{ padding: 4 }}>
                        {found.map((item) => {
                            const on = ids.includes(item.id);
                            const off = disabled || (full && !on);
                            return (
                                <Pressable key={item.id} testID={`publisher-link-${item.id}`} accessibilityRole="checkbox" accessibilityLabel={item.name} accessibilityState={{ checked: on, disabled: off }} aria-checked={on} disabled={off} onPress={() => toggle(item.id)}
                                    style={{ minHeight: 46, borderRadius: 9, paddingHorizontal: 10, paddingVertical: 5, flexDirection: 'row', alignItems: 'center', gap: 10, opacity: off ? 0.45 : 1 }}>
                                    <Ionicons name={on ? 'checkbox' : 'square-outline'} size={18} color={on ? c.ink : c.mute} />
                                    <View style={{ flex: 1, minWidth: 0 }}>
                                        <Text numberOfLines={1} style={{ fontSize: 14, lineHeight: 20, color: c.ink }}>{item.name}</Text>
                                        <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>{item.project} · {item.type}</Text>
                                    </View>
                                </Pressable>
                            );
                        })}
                        {found.length === 0 ? <Text testID="publisher-linked-none" style={{ fontSize: 13, lineHeight: 20, color: c.sub, padding: 12 }}>{library ? t('lmc.hub.noMatch') : error ? t('lmc.hub.loadFailed') : t('common.loading')}</Text> : null}
                    </ScrollView>
                </View>
            ) : null}
        </View>
    );
}
