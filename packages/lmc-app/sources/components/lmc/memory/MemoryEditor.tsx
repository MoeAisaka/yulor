import * as React from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { touchTarget, uiHeight, uiRadius, uiSpace } from '@/components/ui/tokens';
import { addMemory, evolveMemory, updateMemory, type MemoryApiError, type MemoryItem, type MemoryRelation, type MemorySpace } from '@/sync/apiMemory';
import { t } from '@/text';
import { addLabel, checkDraft, draftFields, draftOf, draftPatch, emptyDraft, spaceLabel, UNIT_TYPES, unitTypeLabel, type DraftProblem, type MemoryDraft } from './memoryModel';
import { PrivacyNotice } from './PrivacyNotice';
import { Chip, ErrorNotice, Field, Input, MemoryButton, MText, Notice, useAction, useMemoryTheme, type DraftState } from './memoryUi';

export type EditorTarget =
    | { mode: 'create'; spaceId: string }
    | { mode: 'edit'; item: MemoryItem }
    | { mode: 'evolve'; item: MemoryItem };

const RELATIONS: readonly MemoryRelation[] = ['replaces', 'enriches', 'confirms'];
const SHARED_KINDS = ['dept', 'company'];

/** From 0 to 1 in tenths. */
const ImportanceSlider = React.memo(function ImportanceSlider({ value, onChange }: { value: number; onChange: (value: number) => void }) {
    const { colors } = useMemoryTheme();
    const label = t('lmc.memory.importance');
    if (Platform.OS === 'web') {
        return (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.md, minHeight: 36 }}>
                <input
                    type="range" min={0} max={1} step={0.1} value={value} aria-label={label} data-testid="memory-importance"
                    onChange={(event) => onChange(Math.round(Number(event.target.value) * 10) / 10)}
                    style={{ flex: 1, minWidth: 0, margin: 0, accentColor: colors.brandInk }}
                />
                <MText mono style={{ width: 32, textAlign: 'right' }}>{value.toFixed(1)}</MText>
            </View>
        );
    }
    return (
        <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {[0.1, 0.3, 0.5, 0.7, 0.9].map((step) => <Chip key={step} label={step.toFixed(1)} selected={Math.abs(step - value) < 0.1} onPress={() => onChange(step)} />)}
        </View>
    );
});

const problemText = (problem: DraftProblem) => t(`lmc.memory.problem_${problem}` as const);

/** Writes a new memory, changes one, or follows one with a successor. */
export const MemoryEditor = React.memo(function MemoryEditor({ target, spaces, readable, onSaved, onCancel, onState }: {
    target: EditorTarget;
    spaces: readonly MemorySpace[];
    /** Off while the server keeps memories closed; `spaces` is then only what was open before. */
    readable: boolean;
    onSaved: (item: MemoryItem) => void;
    onCancel: () => void;
    onState: (state: DraftState) => void;
}) {
    const initial = React.useMemo<MemoryDraft>(() => (target.mode === 'create' ? emptyDraft()
        : target.mode === 'edit' ? draftOf(target.item)
        : { ...draftOf(target.item), eventStart: '', eventEnd: '' }), [target]);
    const { theme, colors } = useMemoryTheme();
    const [draft, setDraft] = React.useState(initial);
    const [spaceId, setSpaceId] = React.useState(target.mode === 'create' ? target.spaceId : target.item.spaceId);
    const [relation, setRelation] = React.useState<MemoryRelation>('replaces');
    const [checked, setChecked] = React.useState(false);
    const { busy, error, run, clearError } = useAction();
    const writable = spaces.filter((space) => space.writable);
    const space = spaces.find(({ id }) => id === spaceId);
    // An edit starts from the server's own text, so it goes out of sight with the space it came from.
    // A new memory waits out of sight too, until it is given a space that takes it.
    const closed = !readable || (target.mode === 'create' ? !space?.writable : !space);
    const mayWrite = !closed && space?.writable === true;
    // A press can still come from what was on screen a moment ago. It counts only for the very space it was shown for,
    // with access unbroken since and the form still here: losing access, another space and unmounting each end a permit for good.
    const permit = React.useMemo(() => (mayWrite ? { spaceId } : null), [mayWrite, spaceId]);
    const livePermit = React.useRef<typeof permit>(null);
    React.useLayoutEffect(() => { livePermit.current = permit; return () => { livePermit.current = null; }; }, [permit]);
    const allowed = () => permit !== null && livePermit.current === permit;
    const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
    const state: DraftState = busy ? 'saving' : dirty ? 'dirty' : 'clean';
    React.useEffect(() => { onState(state); }, [state, onState]);
    React.useEffect(() => () => onState('clean'), [onState]);

    const problem = checkDraft(draft);
    const shown = checked ? problem : null;
    // What is typed after saving began would be lost when the editor closes, so the form waits.
    const unlessSaving = (then: () => void) => { if (busy) return; clearError(); then(); };
    const change = (patch: Partial<MemoryDraft>) => unlessSaving(() => setDraft((current) => ({ ...current, ...patch })));
    const pushLabel = () => change({ labels: addLabel(draft.labels, draft.newLabel), newLabel: '' });
    const submit = () => {
        if (!allowed()) return;
        setChecked(true);
        if (problem) return;
        if (target.mode === 'edit') {
            const patch = draftPatch(target.item, draft);
            if (!patch) { onCancel(); return; }
            void run('save', () => updateMemory({ id: target.item.id, spaceId, patch }), onSaved);
        } else if (target.mode === 'evolve') void run('save', () => evolveMemory({ id: target.item.id, spaceId, relation, memory: draftFields(draft) }), onSaved);
        else void run('save', () => addMemory({ ...draftFields(draft), spaceId }), onSaved);
    };
    // A type the server or another tool wrote stays as it is until another is picked.
    const types = (UNIT_TYPES as readonly string[]).includes(draft.unitType) ? [...UNIT_TYPES] : [...UNIT_TYPES, draft.unitType];
    const blocked = (error as MemoryApiError | null)?.code === 'memory_privacy_blocked';

    const spaceField = (
        <Field label={t('lmc.memory.space')}>
            <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {writable.map((option) => <Chip key={option.id} testID={`memory-editor-space-${option.id}`} label={spaceLabel(option, spaces)} selected={option.id === spaceId} onPress={() => unlessSaving(() => setSpaceId(option.id))} />)}
            </View>
        </Field>
    );

    if (closed) {
        return (
            <View testID="memory-editor-closed" style={{ padding: uiSpace.lg, gap: uiSpace.md }}>
                <Notice icon="lock-closed-outline" body={t('lmc.memory.draftHeld')} />
                {readable && target.mode === 'create' && writable.length ? spaceField : null}
                <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}><MemoryButton label={t('common.cancel')} onPress={onCancel} disabled={busy !== null} /></View>
            </View>
        );
    }
    return (
        <View testID="memory-editor" style={{ flex: 1, minHeight: 0 }}>
            <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: uiSpace.lg, gap: uiSpace.lg, opacity: busy ? 0.6 : 1 }}>
                {target.mode === 'create' && writable.length > 1 ? spaceField : null}
                {target.mode === 'evolve' ? (
                    <Field label={t('lmc.memory.relation')} hint={t(`lmc.memory.relationHint_${relation}` as const)}>
                        <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                            {RELATIONS.map((option) => <Chip key={option} testID={`memory-relation-${option}`} label={t(`lmc.memory.relation_${option}` as const)} selected={option === relation} onPress={() => unlessSaving(() => setRelation(option))} />)}
                        </View>
                    </Field>
                ) : null}
                {space && SHARED_KINDS.includes(space.kind) ? <Notice icon="shield-checkmark-outline" body={t('lmc.memory.sharedWriteHint')} /> : null}
                <Field label={t('lmc.memory.fieldTitle')} error={shown === 'title' || shown === 'titleLong' ? problemText(shown) : null}>
                    <Input testID="memory-field-title" label={t('lmc.memory.fieldTitle')} value={draft.title} maxLength={240} invalid={shown === 'title'} autoFocus={Platform.OS === 'web' && target.mode === 'create'} onChangeText={(title) => change({ title })} />
                </Field>
                <Field label={t('lmc.memory.fieldContent')} hint={t('lmc.memory.fieldContentHint')} error={shown === 'content' || shown === 'contentLong' ? problemText(shown) : null}>
                    <Input testID="memory-field-content" label={t('lmc.memory.fieldContent')} rows={9} value={draft.content} invalid={shown === 'content'} onChangeText={(content) => change({ content })} />
                </Field>
                <Field label={t('lmc.memory.fieldType')}>
                    <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        {types.map((type) => <Chip key={type} label={unitTypeLabel(type)} selected={type === draft.unitType} onPress={() => change({ unitType: type })} />)}
                    </View>
                </Field>
                <Field label={t('lmc.memory.fieldLabels')} hint={t('lmc.memory.fieldLabelsHint')} error={shown === 'labels' ? problemText(shown) : null}>
                    {draft.labels.length ? (
                        <View testID="memory-editor-labels" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                            {draft.labels.map((label, index) => (
                                <Pressable
                                    key={label}
                                    {...touchTarget(uiHeight.sm, uiSpace.sm)}
                                    testID={`memory-label-remove-${index}`}
                                    accessibilityRole="button"
                                    accessibilityLabel={t('lmc.memory.labelRemove', { name: label })}
                                    onPress={() => change({ labels: draft.labels.filter((entry) => entry !== label) })}
                                    style={{ flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: '100%', height: uiHeight.sm, paddingHorizontal: 10, borderRadius: uiRadius.pill, borderWidth: 1, borderColor: colors.border }}
                                >
                                    <MText size="caption" lines={1} style={{ flexShrink: 1 }}>{label}</MText>
                                    <Ionicons name="close" size={12} color={theme.colors.textSecondary} />
                                </Pressable>
                            ))}
                        </View>
                    ) : null}
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm }}>
                        <View style={{ flex: 1, minWidth: 0 }}>
                            <Input testID="memory-field-labels" label={t('lmc.memory.fieldLabels')} value={draft.newLabel} maxLength={128} invalid={shown === 'labels'} blurOnSubmit={false} onSubmitEditing={pushLabel} onChangeText={(newLabel) => change({ newLabel })} />
                        </View>
                        <MemoryButton compact testID="memory-label-add" icon="add" label={t('lmc.memory.labelAdd')} onPress={pushLabel} disabled={!draft.newLabel.trim() || busy !== null} />
                    </View>
                </Field>
                <Field label={t('lmc.memory.importance')} hint={t('lmc.memory.importanceHint')}>
                    <ImportanceSlider value={draft.importance} onChange={(importance) => change({ importance })} />
                </Field>
                <View style={{ gap: 5 }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: uiSpace.md }}>
                        <Field label={t('lmc.memory.eventStart')} style={{ flex: 1, minWidth: 130 }}>
                            <Input testID="memory-field-start" label={t('lmc.memory.eventStart')} placeholder="2027-01-31" maxLength={32} value={draft.eventStart} invalid={shown === 'date' || shown === 'dateOrder'} onChangeText={(eventStart) => change({ eventStart })} />
                        </Field>
                        <Field label={t('lmc.memory.eventEnd')} style={{ flex: 1, minWidth: 130 }}>
                            <Input testID="memory-field-end" label={t('lmc.memory.eventEnd')} placeholder="2027-01-31" maxLength={32} value={draft.eventEnd} invalid={shown === 'date' || shown === 'dateOrder'} onChangeText={(eventEnd) => change({ eventEnd })} />
                        </Field>
                    </View>
                    {shown === 'date' || shown === 'dateOrder' ? <MText size="caption" tone="danger">{problemText(shown)}</MText> : null}
                </View>
            </ScrollView>
            <View style={{ padding: uiSpace.lg, paddingTop: uiSpace.sm, gap: uiSpace.sm }}>
                {blocked ? <PrivacyNotice reasons={(error as MemoryApiError).reasons} /> : <ErrorNotice error={error} testID="memory-editor-error" />}
                {mayWrite ? null : <Notice testID="memory-editor-readonly" tone="warning" icon="lock-closed-outline" body={t('lmc.memory.draftReadOnly')} />}
                <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: uiSpace.sm }}>
                    <MemoryButton label={t('common.cancel')} onPress={onCancel} disabled={busy !== null} />
                    {mayWrite || busy ? <MemoryButton testID="memory-editor-save" kind="primary" label={t(target.mode === 'create' ? 'common.create' : 'common.save')} onPress={submit} busy={busy !== null} /> : null}
                </View>
            </View>
        </View>
    );
});
