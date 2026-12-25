import * as React from 'react';
import { Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { BUBBLE_ACCENT_TINTS, DEFAULT_BUBBLE_SCRIM, MAX_BUBBLE_SCRIM, MIN_BUBBLE_SCRIM, type BubbleAccentTint } from '@/sync/apiHonors';
import { useHonorAssetUrl } from '@/sync/useMemberHonors';
import { lmcColors } from '../lmcColors';
import type { HonorCopy } from './honorCopy';
import { BUBBLE_PREVIEW_CANVAS, BUBBLE_TINT_PALETTES } from './honorFramePalettes';
import { pickShopImage, type PickedShopImage, type ShopImageProblem } from './shopImagePicker';
import { UserMessageBubbleShell, clampBubbleScrim, type BubblePreviewOverride } from './UserMessageBubbleShell';

/** What a custom bubble is being changed to, before anything is saved. */
export interface BubbleDraft {
    background: PickedShopImage | null;
    sticker: PickedShopImage | null;
    /** Whether the artwork already saved stays when no new picture is picked. */
    keepBackground: boolean;
    keepSticker: boolean;
    tint: BubbleAccentTint;
    scrim: number;
}

export interface BubbleExisting { assetUrl?: string | null; stickerAssetUrl?: string | null; tint?: BubbleAccentTint | null; scrim?: number | null }

export function bubbleDraftFrom(existing?: BubbleExisting | null): BubbleDraft {
    return { background: null, sticker: null, keepBackground: true, keepSticker: true, tint: existing?.tint ?? 'auto', scrim: clampBubbleScrim(existing?.scrim ?? DEFAULT_BUBBLE_SCRIM) };
}

/** The artwork the bubble will end up with: a new pick, or what is kept. */
export function bubbleDraftArt(draft: BubbleDraft, existing?: BubbleExisting | null): { background: boolean; sticker: boolean; any: boolean; changed: boolean } {
    const background = Boolean(draft.background) || (draft.keepBackground && Boolean(existing?.assetUrl));
    const sticker = Boolean(draft.sticker) || (draft.keepSticker && Boolean(existing?.stickerAssetUrl));
    const changed = Boolean(draft.background || draft.sticker)
        || (Boolean(existing?.assetUrl) && !draft.keepBackground) || (Boolean(existing?.stickerAssetUrl) && !draft.keepSticker)
        || draft.tint !== (existing?.tint ?? 'auto') || Math.abs(draft.scrim - clampBubbleScrim(existing?.scrim ?? DEFAULT_BUBBLE_SCRIM)) > 0.001;
    return { background, sticker, any: background || sticker, changed };
}

const stepScrim = (value: number, delta: number) => Math.round(clampBubbleScrim(value + delta) * 100) / 100;

function Small({ testID, label, icon, onPress, disabled, selected }: { testID: string; label: string; icon?: React.ComponentProps<typeof Ionicons>['name']; onPress: () => void; disabled?: boolean; selected?: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ disabled: Boolean(disabled), selected: Boolean(selected) }}
            disabled={disabled}
            onPress={onPress}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 30, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: selected ? colors.brand : colors.border, backgroundColor: selected ? colors.rowSelected : 'transparent', opacity: disabled ? 0.5 : 1 }}
        >
            {icon ? <Ionicons name={icon} size={13} color={theme.colors.text} /> : null}
            <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: theme.colors.text, ...Typography.default('semiBold') }}>{label}</Text>
        </Pressable>
    );
}

/** Both themes side by side on their own page colors, so readability is judged before saving. */
export function BubbleDualPreview({ preview, text, testID, fill = false }: { preview: BubblePreviewOverride; text: string; testID?: string; /** Takes the height that is left. */ fill?: boolean }) {
    const { theme } = useUnistyles();
    return (
        <View testID={testID} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, ...(fill ? { flexGrow: 1, minHeight: 120, alignContent: 'stretch' } : null) }}>
            {(['light', 'dark'] as const).map((scheme) => (
                <View key={scheme} style={{ flexGrow: 1, flexBasis: 150, minWidth: 0, alignItems: 'flex-end', justifyContent: 'center', padding: 10, borderRadius: 10, borderWidth: 1, borderColor: theme.colors.divider, backgroundColor: BUBBLE_PREVIEW_CANVAS[scheme] }}>
                    <UserMessageBubbleShell testID={testID ? `${testID}-${scheme}` : undefined} previewOverride={preview} forceScheme={scheme} style={{ maxWidth: '100%', borderRadius: 14, borderWidth: 1, overflow: 'hidden', paddingHorizontal: 12, paddingVertical: 8 }}>
                        <Text style={{ fontSize: 13, lineHeight: 18, color: BUBBLE_TINT_PALETTES[preview.tint ?? 'auto'][scheme].proseText, ...Typography.default() }}>{text}</Text>
                    </UserMessageBubbleShell>
                </View>
            ))}
        </View>
    );
}

/**
 * The controls of a custom bubble: background and corner sticker uploads, keep-or-clear for what
 * is already saved, tint, scrim strength, and a live light and dark preview.
 */
export function BubbleStudioFields({ idPrefix, draft, onChange, existing, copy, disabled = false, split = false, footer }: {
    idPrefix: string;
    draft: BubbleDraft;
    onChange: (patch: Partial<BubbleDraft>) => void;
    existing?: BubbleExisting | null;
    copy: HonorCopy;
    disabled?: boolean;
    /** Controls on the left, preview and `footer` on the right. */
    split?: boolean;
    /** What the draft leads to, such as the buy button; it stays with the preview. */
    footer?: React.ReactNode;
}) {
    const { theme } = useUnistyles();
    const [problem, setProblem] = React.useState<ShopImageProblem | null>(null);
    const picks = React.useRef(0);
    const savedBackground = useHonorAssetUrl(existing?.assetUrl);
    const savedSticker = useHonorAssetUrl(existing?.stickerAssetUrl);
    const meta = { fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() };
    const pick = (slot: 'background' | 'sticker') => {
        const turn = ++picks.current;
        void pickShopImage((result) => {
            if (turn !== picks.current) return;
            if (typeof result === 'string') { setProblem(result); return; }
            setProblem(null);
            onChange({ [slot]: result });
        });
    };
    const preview: BubblePreviewOverride = {
        assetUrl: draft.background?.src ?? (draft.keepBackground ? savedBackground : null),
        stickerUrl: draft.sticker?.src ?? (draft.keepSticker ? savedSticker : null),
        tint: draft.tint,
        scrim: draft.scrim,
    };
    const art = bubbleDraftArt(draft, existing);
    const slot = (key: 'background' | 'sticker', label: string, keepKey: 'keepBackground' | 'keepSticker', keepLabel: string, clearLabel: string, saved: boolean) => (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            <Small testID={`${idPrefix}-${key}-pick`} icon="image-outline" label={label} disabled={disabled} onPress={() => pick(key)} />
            {draft[key] ? <Small testID={`${idPrefix}-${key}-discard`} icon="close-outline" label={clearLabel} disabled={disabled} onPress={() => { picks.current += 1; onChange({ [key]: null }); }} /> : null}
            {saved && !draft[key] ? (
                <Small testID={`${idPrefix}-${key}-keep`} icon={draft[keepKey] ? 'checkbox-outline' : 'square-outline'} label={keepLabel} selected={draft[keepKey]} disabled={disabled} onPress={() => onChange({ [keepKey]: !draft[keepKey] })} />
            ) : null}
        </View>
    );
    return (
        <View testID={`${idPrefix}-studio`} style={split ? { flexDirection: 'row', alignItems: 'stretch', gap: 20 } : { gap: 8 }}>
            <View style={{ ...(split ? { flex: 1 } : null), minWidth: 0, gap: 8 }}>
            {slot('background', copy.bubbleBackground, 'keepBackground', copy.keepBackground, copy.clearBackground, Boolean(existing?.assetUrl))}
            {slot('sticker', copy.bubbleSticker, 'keepSticker', copy.keepSticker, copy.clearSticker, Boolean(existing?.stickerAssetUrl))}
            <Text style={meta}>{copy.imageHintBubble}</Text>
            {problem ? (
                <Text testID={`${idPrefix}-image-error`} accessibilityRole="alert" style={{ ...meta, color: theme.colors.textDestructive }}>
                    {problem === 'type' ? copy.imageType : problem === 'size' ? copy.imageTooLarge : copy.imageUnreadable}
                </Text>
            ) : null}
            {!art.any ? <Text testID={`${idPrefix}-needs-one`} accessibilityRole="alert" style={{ ...meta, color: theme.colors.textDestructive }}>{copy.bubbleNeedsOne}</Text> : null}
            <Text style={meta}>{copy.bubbleTint}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {BUBBLE_ACCENT_TINTS.map((value) => <Small key={value} testID={`${idPrefix}-tint-${value}`} label={copy.tints[value]} selected={draft.tint === value} disabled={disabled} onPress={() => onChange({ tint: value })} />)}
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Text style={[meta, { flexShrink: 1 }]}>{copy.bubbleScrim}</Text>
                <Small testID={`${idPrefix}-scrim-less`} label="−" disabled={disabled || draft.scrim <= MIN_BUBBLE_SCRIM} onPress={() => onChange({ scrim: stepScrim(draft.scrim, -0.05) })} />
                {Platform.OS === 'web' ? React.createElement('input', {
                    type: 'range',
                    'data-testid': `${idPrefix}-scrim`,
                    'aria-label': copy.bubbleScrim,
                    min: MIN_BUBBLE_SCRIM,
                    max: MAX_BUBBLE_SCRIM,
                    step: 0.01,
                    value: draft.scrim,
                    disabled,
                    onChange: (event: { target: { value: string } }) => onChange({ scrim: stepScrim(Number(event.target.value), 0) }),
                    style: { flex: 1, minWidth: 0, height: 30, margin: 0, cursor: disabled ? 'default' : 'pointer', touchAction: 'pan-y' },
                }) : <View style={{ flex: 1 }} />}
                <Small testID={`${idPrefix}-scrim-more`} label="+" disabled={disabled || draft.scrim >= MAX_BUBBLE_SCRIM} onPress={() => onChange({ scrim: stepScrim(draft.scrim, 0.05) })} />
                <Text testID={`${idPrefix}-scrim-value`} style={{ ...meta, color: theme.colors.text, fontVariant: ['tabular-nums'], minWidth: 34, textAlign: 'right' }}>{`${Math.round(draft.scrim * 100)}%`}</Text>
            </View>
            </View>
            <View style={{ ...(split ? { flex: 1 } : null), minWidth: 0, gap: split ? 12 : 8 }}>
                <BubbleDualPreview testID={`${idPrefix}-preview`} preview={preview} text={copy.bubbleSample} fill={split} />
                {footer}
            </View>
        </View>
    );
}
