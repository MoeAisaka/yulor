import * as React from 'react';
import { TextInput, View, type TextStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Modal } from '@/modal';
import { updateHubResource, useNativeHubStore, type HubResource, type HubResourceInput } from '@/sync/apiNativeHub';
import { isRevisionConflict } from '@/sync/apiResourceHub';
import { t } from '@/text';
import { webData, webStyle } from '../../briefings/loungeTheme';
import { showToast } from '../../Toast';
import { hubActionFailure } from './hubActions';
import { stage } from './hubTheme';

type InlinePatch = Pick<HubResourceInput, 'name' | 'conclusion' | 'description' | 'type' | 'project' | 'audiences'>;

const show = (id: string, patch: Partial<HubResource>) => useNativeHubStore.setState(({ library }) => ({ library: library && { ...library, resources: library.resources.map((item) => (item.id === id ? { ...item, ...patch } : item)) } }));

function fieldValueEqual(a: unknown, b: unknown): boolean {
    if (Array.isArray(a) || Array.isArray(b)) {
        return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, idx) => item === b[idx]);
    }
    return (a ?? null) === (b ?? null);
}

/**
 * Shows the change at once. When someone else changed the entry in between, the person decides whose version stays;
 * when it cannot be saved, the old text comes back. False means the draft is still the only copy.
 */
export async function saveInline(
    resource: HubResource,
    patch: InlinePatch,
    options?: { baseline?: Partial<Record<keyof InlinePatch, unknown>> },
): Promise<boolean> {
    const liveResource = useNativeHubStore.getState().library?.resources.find((item) => item.id === resource.id) ?? resource;
    const baseline = options?.baseline;
    const beforeSource = baseline ? liveResource : resource;
    const before = Object.fromEntries(Object.keys(patch).map((key) => [key, beforeSource[key as keyof HubResource]])) as Partial<HubResource>;
    const fieldChangedExternally = Boolean(
        baseline && Object.keys(patch).some((key) => !fieldValueEqual(liveResource[key as keyof HubResource], baseline[key as keyof InlinePatch])),
    );
    if (fieldChangedExternally) {
        const over = await Modal.confirm(t('lmc.hub.conflictTitle'), t('lmc.hub.conflictBody'), {
            confirmText: t('lmc.hub.conflictOverwrite'),
            cancelText: t('lmc.hub.conflictBack'),
            destructive: true,
        });
        if (!over) return false;
    }
    show(resource.id, Object.fromEntries(Object.entries(patch).map(([key, value]) => [key, value ?? undefined])) as Partial<HubResource>);
    try {
        // The list may hold a newer revision than the one the field was opened with, after another field was saved.
        const revision = liveResource.editRevision;
        try {
            await updateHubResource(resource.id, {
                ...patch,
                expectedRevision: revision,
                ...(fieldChangedExternally ? { forceOverwrite: true } : {}),
            });
        } catch (error) {
            if (!isRevisionConflict(error)) throw error;
            const live = error.liveRevision;
            const over = live && await Modal.confirm(t('lmc.hub.conflictTitle'), t('lmc.hub.conflictBody'), { confirmText: t('lmc.hub.conflictOverwrite'), cancelText: t('lmc.hub.conflictBack'), destructive: true });
            if (!over) { show(resource.id, before); return false; }
            await updateHubResource(resource.id, { ...patch, expectedRevision: live, forceOverwrite: true });
        }
        return true;
    } catch (error) {
        show(resource.id, before);
        showToast(hubActionFailure(error), 'error');
        return false;
    }
}

/** Text that turns into a field where it stands. Enter or leaving saves, Escape leaves it as it was. */
export function HubInlineText({ label, value, max, required = false, editable, heading = false, style, onSave, testID }: { label: string; value: string; max: number; required?: boolean; editable: boolean; heading?: boolean; style: TextStyle; onSave: (value: string) => Promise<boolean>; testID: string }) {
    const [draft, setDraft] = React.useState<string | null>(null);
    const openedValue = React.useRef(value);
    const done = React.useRef(false);
    const text = <Text testID={testID} {...(heading ? { accessibilityRole: 'header' as const } : {})} style={[style, value ? null : { color: stage.sub }]}>{value || t('lmc.hub.addField', { name: label })}</Text>;
    if (!editable) return text;
    if (draft === null) return (
        <Pressable testID={`${testID}-edit`} accessibilityRole="button" accessibilityLabel={`${t('lmc.hub.edit')} · ${label}`} onPress={() => { done.current = false; openedValue.current = value; setDraft(value); }} {...webData({ yulorActionHost: 'true' })} style={[{ marginHorizontal: -8, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8, flexDirection: 'row', alignItems: 'flex-start', gap: 8 }, webStyle({ cursor: 'text' })]}>
            <View style={{ flex: 1, minWidth: 0 }}>{text}</View>
            <View {...webData({ yulorActionReveal: 'true' })} style={{ paddingTop: 4 }}><Ionicons name="pencil" size={13} color={stage.sub} /></View>
        </Pressable>
    );
    const finish = async (save: boolean) => {
        if (done.current) return;
        done.current = true;
        const next = draft.trim();
        const baseline = openedValue.current;
        if (!save || next === baseline.trim() || (required && !next)) { setDraft(null); return; }
        if (value !== baseline) {
            const over = await Modal.confirm(t('lmc.hub.conflictTitle'), t('lmc.hub.conflictBody'), {
                confirmText: t('lmc.hub.conflictOverwrite'),
                cancelText: t('lmc.hub.conflictBack'),
                destructive: true,
            });
            if (!over) { done.current = false; setDraft(next); return; }
        }
        setDraft(null);
        // What was written is not thrown away with a failure.
        if (!await onSave(next)) { done.current = false; setDraft(next); }
    };
    return (
        <View {...webData({ lmcHubEditing: 'true' })} style={{ marginHorizontal: -8 }}>
            <TextInput testID={`${testID}-field`} accessibilityLabel={label} autoFocus multiline numberOfLines={heading ? 2 : 3} value={draft} maxLength={max} onChangeText={setDraft} onBlur={() => void finish(true)}
                onKeyPress={(event) => {
                    const key = event.nativeEvent as unknown as { key: string; shiftKey?: boolean; isComposing?: boolean };
                    if (key.isComposing) return;
                    if (key.key === 'Escape') { event.preventDefault(); event.stopPropagation(); void finish(false); }
                    else if (key.key === 'Enter' && !key.shiftKey) { event.preventDefault(); void finish(true); }
                }}
                style={[style, { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8, backgroundColor: stage.fill, borderWidth: 0 }, webStyle({ outlineStyle: 'none', boxShadow: `inset 0 0 0 1px ${stage.sub}`, fieldSizing: 'content' })]} />
        </View>
    );
}
