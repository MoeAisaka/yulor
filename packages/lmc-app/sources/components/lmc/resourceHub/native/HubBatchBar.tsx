/** Rises from the bottom as soon as an entry is ticked: one change for all of them. */
import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { batchUpdateHub, undoHubGroupAccess, useNativeHubStore, type HubBatchPatch, type HubLibrary, type HubResource } from '@/sync/apiNativeHub';
import { t } from '@/text';
import { isWeb, webData, webStyle } from '../../briefings/loungeTheme';
import { showToast } from '../../Toast';
import { hubActionFailure } from './hubActions';
import { openHubGroupAccess } from './hubDialogs';
import { HubLabelPicker, HubTypePicker } from './HubLabels';
import { audienceLabels } from './hubModel';
import { HubButton, HubChip } from './HubOpening';
import { digits, medium, plain, stage, useHubPalette } from './hubTheme';

type Field = 'type' | 'project' | 'audiences';

export function HubBatchBar({ chosen, total, library, bottom, onAll, onClear }: { chosen: readonly HubResource[]; total: number; library: HubLibrary; bottom: number; onAll: () => void; onClear: () => void }) {
    const c = useHubPalette();
    const [field, setField] = React.useState<Field | null>(null);
    const [labels, setLabels] = React.useState<string[]>([]);
    const [busy, setBusy] = React.useState(false);
    const ids = chosen.map((item) => item.id);
    const locked = chosen.filter((item) => !item.canEdit).length;
    const none = locked === chosen.length;
    const canArchive = chosen.some((item) => item.canEdit || item.canExecutiveControl);
    const archived = chosen.every((item) => item.archived);
    const toggle = (next: Field) => {
        // What all of them carry already is where a change starts.
        if (next === 'audiences') setLabels(chosen[0].audiences.filter((label) => chosen.every((item) => item.audiences.includes(label))));
        setField(field === next ? null : next);
    };
    const run = async (patch: HubBatchPatch) => {
        if (busy) return;
        setBusy(true);
        try {
            const { updatedIds, skipped } = await batchUpdateHub(ids, patch);
            const refused = skipped.filter((item) => item.reason !== 'no_change').length;
            showToast([t('lmc.hub.batchDone', { count: updatedIds.length }), refused ? t('lmc.hub.batchSkipped', { count: refused }) : ''].filter(Boolean).join(' '), refused && updatedIds.length === 0 ? 'error' : 'success');
            setField(null);
            if (patch.archived !== undefined) onClear();
        } catch (error) {
            showToast(hubActionFailure(error), 'error');
        } finally {
            setBusy(false);
        }
    };
    const item = (key: string, icon: keyof typeof Ionicons.glyphMap, label: string, press: () => void, open?: boolean, disabled = none || busy) => (
        <Pressable key={key} testID={`hub-batch-${key}`} accessibilityRole="button" accessibilityLabel={label} disabled={disabled} accessibilityState={{ disabled, ...(open === undefined ? {} : { expanded: open }) }} onPress={press}
            style={{ height: 40, borderRadius: 20, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 6, opacity: disabled ? 0.4 : 1, backgroundColor: open ? stage.strong : 'transparent' }}>
            <Ionicons name={icon} size={15} color={stage.ink} />
            <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: stage.ink, ...plain }}>{label}</Text>
        </Pressable>
    );
    return (
        <View pointerEvents="box-none" style={{ position: 'absolute', left: 12, right: 12, bottom, alignItems: 'center', gap: 8, zIndex: 40 }}>
            {field ? (
                <View key={field} testID={`hub-batch-panel-${field}`} role="group" {...webData({ lmcHubPanel: 'true' })} style={[{ width: 560, maxWidth: '100%', maxHeight: 340, borderRadius: 20, backgroundColor: c.raised, borderWidth: 1, borderColor: c.line, overflow: 'hidden' }, webStyle({ boxShadow: c.shadow })]}>
                    <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }} keyboardShouldPersistTaps="handled">
                        {field === 'type' ? <HubTypePicker testID="hub-batch-types" types={library.types} value="" onChange={(type) => void run({ type })} /> : null}
                        {field === 'project' ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>{library.projects.map((project) => <HubChip key={project} testID={`hub-batch-projects-${project}`} label={project} on={false} onPress={() => void run({ project })} />)}</View> : null}
                        {field === 'audiences' ? (
                            <>
                                <HubLabelPicker testID="hub-batch-labels" known={audienceLabels(library.resources)} value={labels} onChange={setLabels} />
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                                    <Text style={{ flexShrink: 1, fontSize: 12, lineHeight: 18, color: c.mute, ...plain }}>{t('lmc.hub.batchLabelsHint')}</Text>
                                    <HubButton testID="hub-batch-labels-save" kind="ink" busy={busy} label={t('common.save')} onPress={() => void run({ audiences: labels })} />
                                </View>
                            </>
                        ) : null}
                    </ScrollView>
                </View>
            ) : null}
            <View testID="hub-batch-bar" role="toolbar" aria-label={t('lmc.hub.batchBar')} {...webData({ lmcHubPanel: 'true' })} style={[{ maxWidth: '100%', borderRadius: 26, backgroundColor: stage.floor, borderWidth: 1, borderColor: stage.line, overflow: 'hidden' }, webStyle({ boxShadow: '0 18px 50px -12px rgba(0,0,0,.5)' })]}>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ height: 52, paddingHorizontal: 6, alignItems: 'center', gap: 2 }}>
                    <View testID="hub-batch-count" accessibilityLabel={t('lmc.hub.selectedCount', { count: chosen.length })} style={{ height: 40, minWidth: 40, borderRadius: 20, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: c.stageAccent }}>
                        <Text style={{ fontSize: 14, lineHeight: 20, color: c.onStageAccent, ...medium, ...digits }}>{chosen.length}</Text>
                    </View>
                    {total > chosen.length ? item('all', 'checkmark-done-outline', t('lmc.hub.selectAll', { count: total }), onAll, undefined, busy) : null}
                    {item('type', 'cube-outline', t('lmc.hub.type'), () => toggle('type'), field === 'type')}
                    {item('project', 'folder-outline', t('lmc.hub.project'), () => toggle('project'), field === 'project')}
                    {item('audiences', 'pricetags-outline', t('lmc.hub.audiences'), () => toggle('audiences'), field === 'audiences')}
                    {item('archive', 'archive-outline', archived ? t('lmc.hub.restore') : t('lmc.hub.archive'), () => void run({ archived: !archived }), undefined, !canArchive || busy)}
                    {isWeb && library.canManage ? item('access', 'key-outline', t('lmc.hub.groupAccess'), () => { setField(null); openHubGroupAccess(ids, onClear); }, undefined, busy) : null}
                    {locked ? <Text style={{ paddingHorizontal: 8, fontSize: 12, lineHeight: 18, color: stage.sub, ...plain }}>{t('lmc.hub.batchLocked', { count: locked })}</Text> : null}
                    <Pressable testID="hub-batch-clear" accessibilityRole="button" accessibilityLabel={t('lmc.hub.clearSelection')} tooltip={t('lmc.hub.clearSelection')} onPress={onClear} style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' }}><Ionicons name="close" size={17} color={stage.ink} /></Pressable>
                </ScrollView>
            </View>
        </View>
    );
}

/** For ten minutes a change of access can be taken back. */
export function HubUndoBanner({ bottom }: { bottom: number }) {
    const c = useHubPalette();
    const undo = useNativeHubStore((state) => state.accessUndo);
    const [now, setNow] = React.useState(() => Date.now());
    const [busy, setBusy] = React.useState(false);
    React.useEffect(() => {
        if (!undo) return;
        setNow(Date.now());
        const timer = setInterval(() => setNow(Date.now()), 5000);
        return () => clearInterval(timer);
    }, [undo]);
    if (!undo || undo.expiresAt <= now) return null;
    const back = async () => {
        setBusy(true);
        try {
            const { restoredIds, conflicts } = await undoHubGroupAccess(undo.batchId);
            showToast([t('lmc.hub.undone', { count: restoredIds.length }), conflicts.length ? t('lmc.hub.undoKept', { count: conflicts.length }) : ''].filter(Boolean).join(' '), 'success');
        } catch (error) {
            showToast(hubActionFailure(error), 'error');
        } finally {
            setBusy(false);
        }
    };
    return (
        <View pointerEvents="box-none" style={{ position: 'absolute', left: 12, right: 12, bottom, alignItems: 'center', zIndex: 39 }}>
        <View testID="hub-undo" role="status" {...webData({ lmcHubPanel: 'true' })} style={[{ width: 460, maxWidth: '100%', minHeight: 50, borderRadius: 25, paddingLeft: 18, paddingRight: 7, paddingVertical: 6, flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: c.raised, borderWidth: 1, borderColor: c.line }, webStyle({ boxShadow: c.shadow })]}>
            <Ionicons name="key-outline" size={16} color={c.sub} />
            <Text style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 20, color: c.ink, ...plain }}>{t('lmc.hub.groupDone', { count: undo.count })} <Text style={{ color: c.mute, ...digits }}>{t('lmc.hub.undoLeft', { count: Math.max(1, Math.ceil((undo.expiresAt - now) / 60_000)) })}</Text></Text>
            <HubButton testID="hub-undo-press" busy={busy} label={t('lmc.hub.undo')} onPress={() => void back()} />
        </View>
        </View>
    );
}
