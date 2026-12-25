import * as React from 'react';
import { Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { TITLE_EFFECTS, TITLE_ICON_POSITIONS, TITLE_PALETTES, type HonorTitleStyle, type TitleEffect, type TitleIconPosition, type TitlePalette } from '@/sync/apiHonors';
import { lmcColors } from '../lmcColors';
import type { HonorCopy } from './honorCopy';
import { BUBBLE_PREVIEW_CANVAS, customTitleInk, TITLE_PLAQUE_PALETTES } from './honorFramePalettes';
import { HonorTitleBadge, titlePlaqueKey } from './HonorTitleBadge';
import { pickShopImage, type PickedShopImage, type ShopImageProblem } from './shopImagePicker';

/** How a title is being dressed, before anything is saved. */
export interface TitleStyleDraft {
    palette: TitlePalette;
    effect: TitleEffect;
    iconPosition: TitleIconPosition;
    sticker: PickedShopImage | null;
    /** Whether the mini icon already saved stays when no new one is picked. */
    keepSticker: boolean;
}

export function titleStyleDraftFrom(existing?: HonorTitleStyle | null): TitleStyleDraft {
    return { palette: existing?.palette ?? 'auto', effect: existing?.effect ?? 'none', iconPosition: existing?.iconPosition ?? 'left', sticker: null, keepSticker: true };
}

/** The draft as a badge draws it: the new icon, or the saved one while it is kept. */
export function titleStyleOfDraft(draft: TitleStyleDraft, existing?: HonorTitleStyle | null): HonorTitleStyle {
    return { palette: draft.palette, effect: draft.effect, iconPosition: draft.iconPosition, iconUrl: draft.sticker?.src ?? (draft.keepSticker ? existing?.iconUrl ?? null : null) };
}

/** Whether saving the draft would change how the title looks. The icon's side counts only while there is one. */
export function titleStyleChanged(draft: TitleStyleDraft, existing?: HonorTitleStyle | null): boolean {
    const saved = titleStyleDraftFrom(existing);
    const had = Boolean(existing?.iconUrl);
    return draft.palette !== saved.palette || draft.effect !== saved.effect
        || Boolean(draft.sticker) || (had && !draft.keepSticker)
        || (had && draft.iconPosition !== saved.iconPosition);
}

/** The title on both themes' own page colors, large and at the size it has beside a name. */
export function TitleDualPreview({ titleId, label, titleStyle, testID }: { titleId: string; label: string; titleStyle?: HonorTitleStyle | null; testID?: string }) {
    const { theme } = useUnistyles();
    return (
        <View testID={testID} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {(['light', 'dark'] as const).map((scheme) => (
                <View
                    key={scheme}
                    style={{ flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 10, paddingVertical: 14, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.divider, backgroundColor: BUBBLE_PREVIEW_CANVAS[scheme] }}
                >
                    <HonorTitleBadge testID={testID ? `${testID}-${scheme}-md` : undefined} titleId={titleId} label={label} size="md" centered titleStyle={titleStyle} forceScheme={scheme} />
                    <HonorTitleBadge testID={testID ? `${testID}-${scheme}-sm` : undefined} titleId={titleId} label={label} size="sm" centered titleStyle={titleStyle} forceScheme={scheme} />
                </View>
            ))}
        </View>
    );
}

function Chip({ testID, label, icon, selected = false, toggle = false, disabled, onPress }: { testID: string; label: string; icon?: React.ComponentProps<typeof Ionicons>['name']; selected?: boolean; toggle?: boolean; disabled?: boolean; onPress: () => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={toggle ? { selected, disabled: Boolean(disabled) } : { disabled: Boolean(disabled) }}
            disabled={disabled}
            onPress={onPress}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 28, maxWidth: '100%', paddingHorizontal: 9, borderRadius: 8, borderWidth: 1, borderColor: selected ? colors.brand : colors.border, backgroundColor: selected ? colors.rowSelected : 'transparent', opacity: disabled ? 0.5 : 1 }}
        >
            {icon ? <Ionicons name={icon} size={13} color={theme.colors.text} /> : null}
            <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: theme.colors.text, flexShrink: 1, ...Typography.default('semiBold') }}>{label}</Text>
        </Pressable>
    );
}

/** One palette as a little plaque in its own colors; the ring marks the one in use. */
function Swatch({ testID, palette, titleId, label, selected, disabled, onPress }: { testID: string; palette: TitlePalette; titleId: string; label: string; selected: boolean; disabled: boolean; onPress: () => void }) {
    const { theme } = useUnistyles();
    const scheme = theme.dark ? 'dark' : 'light';
    const ink = customTitleInk(palette, scheme) ?? TITLE_PLAQUE_PALETTES[titlePlaqueKey(titleId)][scheme];
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ selected, disabled }}
            {...(Platform.OS === 'web' ? ({ title: label } as object) : null)}
            disabled={disabled}
            onPress={onPress}
            style={{ padding: 2, borderRadius: 9, borderWidth: 1, borderColor: selected ? lmcColors(theme).brand : 'transparent', opacity: disabled ? 0.5 : 1 }}
        >
            <View style={{ width: 26, height: 22, alignItems: 'center', justifyContent: 'center', borderRadius: 6, borderWidth: 1, borderColor: ink.border, backgroundColor: ink.from, ...(Platform.OS === 'web' ? ({ backgroundImage: `linear-gradient(120deg, ${ink.from}, ${ink.to})` } as object) : null) }}>
                {selected
                    ? <Ionicons name="checkmark" size={13} color={ink.ink} />
                    : <View style={{ width: 12, height: 3, borderRadius: 2, backgroundColor: ink.accent }} />}
            </View>
        </Pressable>
    );
}

/** The controls that dress a title: palette, finish, and an optional mini icon with its side. */
export function TitleStyleFields({ idPrefix, titleId, draft, onChange, existing, copy, disabled = false }: {
    idPrefix: string;
    /** Whose own plaque the default swatch shows. */
    titleId: string;
    draft: TitleStyleDraft;
    onChange: (patch: Partial<TitleStyleDraft>) => void;
    existing?: HonorTitleStyle | null;
    copy: HonorCopy;
    disabled?: boolean;
}) {
    const { theme } = useUnistyles();
    const [problem, setProblem] = React.useState<ShopImageProblem | null>(null);
    const picks = React.useRef(0);
    const meta = { fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() };
    const row = { flexDirection: 'row' as const, flexWrap: 'wrap' as const, alignItems: 'center' as const, gap: 6 };
    const saved = Boolean(existing?.iconUrl) && draft.keepSticker;
    const hasIcon = Boolean(draft.sticker) || saved;
    const pick = () => {
        const turn = ++picks.current;
        void pickShopImage((result) => {
            if (turn !== picks.current) return;
            if (typeof result === 'string') { setProblem(result); return; }
            setProblem(null);
            onChange({ sticker: result });
        });
    };
    // A new pick is dropped first, which brings the saved icon back; clearing that one is a second step.
    const clear = () => {
        picks.current += 1;
        setProblem(null);
        onChange(draft.sticker ? { sticker: null } : { keepSticker: false });
    };
    return (
        <View testID={`${idPrefix}-style`} style={{ minWidth: 0, gap: 10 }}>
            <View style={{ gap: 4 }}>
                <Text style={meta}>{`${copy.titlePalette} · `}<Text testID={`${idPrefix}-palette-name`} style={{ ...meta, color: theme.colors.text }}>{copy.titlePalettes[draft.palette]}</Text></Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 2, marginLeft: -3 }}>
                    {TITLE_PALETTES.map((value) => (
                        <Swatch key={value} testID={`${idPrefix}-palette-${value}`} palette={value} titleId={titleId} label={copy.titlePalettes[value]} selected={draft.palette === value} disabled={disabled} onPress={() => onChange({ palette: value })} />
                    ))}
                </View>
            </View>
            <View style={{ gap: 4 }}>
                <Text style={meta}>{copy.titleEffect}</Text>
                <View style={row}>
                    {TITLE_EFFECTS.map((value) => <Chip key={value} toggle testID={`${idPrefix}-effect-${value}`} label={copy.titleEffects[value]} selected={draft.effect === value} disabled={disabled} onPress={() => onChange({ effect: value })} />)}
                </View>
            </View>
            <View style={{ gap: 4 }}>
                <Text style={meta}>{copy.titleIcon}</Text>
                <View style={row}>
                    <Chip testID={`${idPrefix}-icon-pick`} icon="image-outline" label={hasIcon ? copy.replaceImage : copy.uploadImage} disabled={disabled} onPress={pick} />
                    {hasIcon ? TITLE_ICON_POSITIONS.map((side) => (
                        <Chip key={side} toggle testID={`${idPrefix}-icon-${side}`} label={copy.titleIconSides[side]} selected={draft.iconPosition === side} disabled={disabled} onPress={() => onChange({ iconPosition: side })} />
                    )) : null}
                    {hasIcon ? <Chip testID={`${idPrefix}-icon-clear`} icon="close-outline" label={draft.sticker && existing?.iconUrl && draft.keepSticker ? copy.titleIconDiscard : copy.titleIconClear} disabled={disabled} onPress={clear} /> : null}
                    {!hasIcon && existing?.iconUrl ? <Chip testID={`${idPrefix}-icon-restore`} icon="arrow-undo-outline" label={copy.titleIconRestore} disabled={disabled} onPress={() => onChange({ keepSticker: true })} /> : null}
                </View>
                {problem ? (
                    <Text testID={`${idPrefix}-icon-error`} accessibilityRole="alert" style={{ ...meta, color: theme.colors.textDestructive }}>
                        {problem === 'type' ? copy.imageType : problem === 'size' ? copy.imageTooLarge : copy.imageUnreadable}
                    </Text>
                ) : <Text style={meta}>{copy.titleIconHint}</Text>}
            </View>
        </View>
    );
}
