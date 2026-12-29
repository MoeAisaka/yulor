/** Two ways into every entry, side by side and always in this order: what it says, and the thing itself. */
import * as React from 'react';
import { Pressable as NativePressable, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { BusySlot } from '@/components/ui/BusySlot';
import { t } from '@/text';
import { isWeb, webData } from '../../briefings/loungeTheme';
import { medium, plain, stage, useHubPalette } from './hubTheme';
import { markPieces } from './hubModel';

export function HubOpening({ name, id, asking, onAsk, onOpen, openLabel, onStage = false, fill = false, short = false }: {
    name: string;
    id: string;
    asking: boolean;
    onAsk: () => void;
    onOpen: () => void;
    /** Overrides the primary open button label (e.g. "Open app" for bundles/internal apps). */
    openLabel?: string;
    /** On obsidian. */
    onStage?: boolean;
    /** Takes the whole width, on a phone or on the stage. */
    fill?: boolean;
    /** Only the arrow, where a column is narrow. */
    short?: boolean;
}) {
    const c = useHubPalette();
    const height = onStage ? 40 : 32;
    const ink = onStage ? stage.ink : c.ink;
    const goBg = onStage ? c.stageAccent : c.accent;
    const goInk = onStage ? c.onStageAccent : c.onAccent;
    const openText = openLabel ?? t('lmc.hub.openOriginal');
    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0, ...(fill ? { width: '100%' as const } : {}) }}>
            <Pressable testID={`hub-ask-${id}`} accessibilityRole="button" accessibilityLabel={`${t('lmc.hub.yulorRead')} · ${name}`} tooltip={t('lmc.hub.yulorReadHint')} accessibilityState={{ busy: asking, disabled: asking }} disabled={asking} onPress={onAsk}
                style={{ height, flexGrow: fill ? 1 : 0, flexShrink: 0, borderRadius: height / 2, paddingHorizontal: onStage ? 16 : 12, alignItems: 'center', justifyContent: 'center', backgroundColor: onStage ? stage.strong : c.fill2 }}>
                <BusySlot busy={asking} color={ink} gap={5}>
                    <Ionicons name="sparkles" size={13} color={ink} />
                    <Text numberOfLines={1} style={{ fontSize: onStage ? 13 : 12, lineHeight: 18, color: ink, ...medium }}>{t('lmc.hub.yulorRead')}</Text>
                </BusySlot>
            </Pressable>
            <Pressable testID={`hub-open-${id}`} accessibilityRole="button" accessibilityLabel={`${openText} · ${name}`} tooltip={short ? openText : undefined} onPress={onOpen} {...webData({ lmcHubGo: 'true' })}
                style={{ height, minWidth: height, flexGrow: fill ? 1 : 0, flexShrink: 0, borderRadius: height / 2, paddingLeft: short ? 0 : onStage ? 16 : 12, paddingRight: short ? 0 : 5, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, backgroundColor: goBg }}>
                {short ? null : <Text numberOfLines={1} style={{ fontSize: onStage ? 13 : 12, lineHeight: 18, color: goInk, ...medium }}>{openText}</Text>}
                <View {...webData({ lmcHubArrow: 'true' })} style={{ width: height - 10, height: height - 10, borderRadius: height / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: short ? 'transparent' : goInk }}>
                    <Ionicons name="arrow-up" size={onStage ? 16 : 13} color={short ? goInk : goBg} style={{ transform: [{ rotate: '45deg' }] }} />
                </View>
            </Pressable>
        </View>
    );
}

/** Text with what was searched for picked out. */
export function Marked({ text, words }: { text: string; words: readonly string[] }) {
    const c = useHubPalette();
    if (words.length === 0) return <>{text}</>;
    return (
        <>
            {markPieces(text, words).map((piece, index) => (!piece.found ? piece.text
                : isWeb ? <mark key={index} style={{ background: c.accentSoft, color: c.ink, borderRadius: 3, padding: '0 2px' }}>{piece.text}</mark>
                    : <Text key={index} style={{ backgroundColor: c.accentSoft, color: c.ink }}>{piece.text}</Text>))}
        </>
    );
}

export function Tick({ checked, label, onToggle, testID, size = 18, resting }: { checked: boolean; label: string; onToggle: (range: boolean) => void; testID: string; size?: number; /** Behind it, when nothing is ticked. */ resting?: string }) {
    const c = useHubPalette();
    return (
        <NativePressable testID={testID} accessibilityRole="checkbox" accessibilityLabel={label} accessibilityState={{ checked }} aria-checked={checked} hitSlop={8}
            onPress={(event) => onToggle(Boolean((event as unknown as { shiftKey?: boolean }).shiftKey ?? (event.nativeEvent as unknown as { shiftKey?: boolean })?.shiftKey))}
            style={{ width: size + 12, height: size + 14, alignItems: 'center', justifyContent: 'center' }}>
            <View style={{ width: size, height: size, borderRadius: 6, borderWidth: checked ? 0 : 1.5, borderColor: c.mute, alignItems: 'center', justifyContent: 'center', backgroundColor: checked ? c.accent : resting ?? 'transparent' }}>
                {checked ? <Ionicons name="checkmark" size={size - 4} color={c.onAccent} /> : null}
            </View>
        </NativePressable>
    );
}

export function HubTool({ icon, label, onPress, pressed, testID, onStage = false, lit = false, disabled = false, size = 34 }: {
    icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void; pressed?: boolean; testID: string; onStage?: boolean; /** Lit in the active accent while pressed: a star on the stage. */ lit?: boolean; disabled?: boolean; size?: number;
}) {
    const c = useHubPalette();
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} tooltip={label} disabled={disabled} accessibilityState={{ disabled }} {...(pressed === undefined ? {} : { 'aria-pressed': pressed })} onPress={onPress}
            style={{ width: size, height: size, borderRadius: size / 2, flexShrink: 0, alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.32 : 1, backgroundColor: onStage ? stage.fill : 'transparent' }}>
            <Ionicons name={icon} size={16} color={pressed && lit ? (onStage ? c.stageAccent : c.accent) : onStage ? stage.ink : pressed ? c.ink : c.sub} />
        </Pressable>
    );
}

/** A word that can be pressed: quiet until it is chosen, and then black. */
export function HubChip({ label, count, on, onPress, testID, onStage = false }: { label: string; count?: number; on: boolean; onPress: () => void; testID: string; onStage?: boolean }) {
    const c = useHubPalette();
    const ink = on ? (onStage ? stage.onInk : c.onInk) : onStage ? stage.ink : c.ink;
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} aria-pressed={on} onPress={onPress}
            style={{ height: 32, maxWidth: 220, borderRadius: 16, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: on ? (onStage ? stage.ink : c.ink) : onStage ? stage.fill : c.fill }}>
            <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 13, lineHeight: 18, color: ink, ...plain }}>{label}</Text>
            {count === undefined ? null : <Text style={{ fontSize: 12, lineHeight: 18, color: ink, opacity: 0.7, fontVariant: ['tabular-nums'], ...plain }}>{count}</Text>}
        </Pressable>
    );
}

export function HubButton({ label, onPress, icon, kind = 'plain', busy = false, disabled = false, testID, size = 36, onCanvas = false }: { /** Straight on the page, not on a card. */ onCanvas?: boolean; label: string; onPress: () => void; icon?: keyof typeof Ionicons.glyphMap; kind?: 'ink' | 'plain'; busy?: boolean; disabled?: boolean; testID: string; size?: number }) {
    const c = useHubPalette();
    const ink = kind === 'ink' ? c.onInk : c.ink;
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: disabled || busy, busy }} disabled={disabled || busy} onPress={onPress}
            style={{ height: size, flexShrink: 0, borderRadius: size / 2, paddingHorizontal: 15, alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.4 : 1, backgroundColor: kind === 'ink' ? c.ink : onCanvas ? c.paper : c.fill2 }}>
            <BusySlot busy={busy} color={ink} gap={6}>
                {icon ? <Ionicons name={icon} size={15} color={ink} /> : null}
                <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: ink, ...medium }}>{label}</Text>
            </BusySlot>
        </Pressable>
    );
}
