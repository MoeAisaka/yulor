import * as React from 'react';
import { Image, TextInput, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { t } from '@/text';
import { webData, webStyle } from '../../briefings/loungeTheme';
import { plain, stage, useHubPalette } from './hubTheme';
import { HubChip } from './HubOpening';
import { cleanHubLabel } from './hubModel';
import { modelArt } from './hubWhiteModels';

/** The server keeps this many on one entry, each up to 40 characters. */
export const MAX_LABELS = 12;

/** Labels in use are one press away, and a new one can be written. */
export function HubLabelPicker({ known, value, onChange, testID, max = MAX_LABELS, onStage = false }: { known: readonly string[]; value: readonly string[]; onChange: (value: string[]) => void; testID: string; max?: number; onStage?: boolean }) {
    const c = useHubPalette();
    const [draft, setDraft] = React.useState('');
    const full = value.length >= max;
    const toggle = (label: string) => {
        const clean = cleanHubLabel(label);
        if (!clean) return;
        if (value.includes(label)) onChange(value.filter((item) => item !== label));
        else if (value.includes(clean)) onChange(value.filter((item) => item !== clean));
        else if (!full) onChange([...value, clean]);
    };
    const add = () => {
        const label = cleanHubLabel(draft);
        if (label && !value.includes(label)) toggle(label);
        setDraft('');
    };
    const options = [...new Set([...value, ...known].map(cleanHubLabel).filter(Boolean))].slice(0, 40);
    return (
        <View testID={testID} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {options.map((label) => <HubChip key={label} testID={`${testID}-${label}`} label={label} on={value.some((v) => cleanHubLabel(v) === label)} onPress={() => toggle(label)} onStage={onStage} />)}
            <TextInput testID={`${testID}-new`} accessibilityLabel={t('lmc.hub.addLabel')} placeholder={t('lmc.hub.addLabel')} placeholderTextColor={onStage ? stage.sub : c.mute} value={draft} maxLength={40} editable={!full} onChangeText={setDraft} onSubmitEditing={add} onBlur={add} blurOnSubmit={false}
                style={[{ width: 128, height: 32, borderRadius: 16, paddingHorizontal: 12, borderWidth: 1, borderColor: onStage ? stage.line : c.line, fontSize: 13, color: onStage ? stage.ink : c.ink, ...plain }, webStyle({ outlineStyle: 'none' })]} />
        </View>
    );
}

/** A type is picked by its model. */
export function HubTypePicker({ types, value, onChange, testID, onStage = false }: { types: readonly string[]; value: string; onChange: (type: string) => void; testID: string; onStage?: boolean }) {
    const c = useHubPalette();
    return (
        <View testID={testID} role="radiogroup" aria-label={t('lmc.hub.type')} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {[...new Set([...types, ...(value ? [value] : [])])].map((type) => {
                const on = type === value;
                return (
                    <Pressable key={type} testID={`${testID}-${type}`} accessibilityRole="radio" accessibilityLabel={type} accessibilityState={{ checked: on }} aria-checked={on} onPress={() => onChange(type)} {...webData({ lmcHubLifts: 'true' })}
                        style={{ width: 88, borderRadius: 12, paddingBottom: 6, alignItems: 'center', backgroundColor: on ? (onStage ? stage.ink : c.ink) : onStage ? stage.fill : c.fill }}>
                        <View {...webData({ lmcHubLift: 'true' })}><Image source={modelArt(type).thumb} resizeMode="contain" accessibilityIgnoresInvertColors style={[{ width: 60, height: 50 }, c.modelImageStyle]} /></View>
                        <Text numberOfLines={1} style={{ maxWidth: 80, fontSize: 12, lineHeight: 18, color: on ? (onStage ? stage.onInk : c.onInk) : onStage ? stage.ink : c.ink, ...plain }}>{type}</Text>
                    </Pressable>
                );
            })}
        </View>
    );
}
