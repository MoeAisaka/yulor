import * as React from 'react';
import { Platform, TextInput, useWindowDimensions, View, type TextInputProps, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Switch } from '@/components/Switch';
import { BusySlot } from '@/components/ui/BusySlot';
import { touchTarget, uiFont, uiHeight, uiRadius, uiSpace, uiTones, type UiTone } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { isMemoryAborted, isMemoryAccessLost } from '@/sync/apiMemory';
import { t } from '@/text';
import { lmcSurfaceBorder } from '../elevation';
import { lmcColors } from '../lmcColors';
import { showToast } from '../Toast';
import { memoryErrorText } from './memoryModel';

export type IconName = keyof typeof Ionicons.glyphMap;
const isWeb = Platform.OS === 'web';

export function useMemoryTheme() {
    const { theme } = useUnistyles();
    return { theme, colors: lmcColors(theme), tones: uiTones(theme) };
}

/** Every text on these pages: a step of the shared scale and a tone. */
export const MText = React.memo(function MText({ size = 'bodySm', tone = 'text', strong, mono, lines, style, children, testID, header }: {
    size?: keyof typeof uiFont;
    tone?: 'text' | 'sub' | UiTone;
    strong?: boolean;
    mono?: boolean;
    lines?: number;
    style?: object;
    children: React.ReactNode;
    testID?: string;
    header?: boolean;
}) {
    const { theme, tones } = useMemoryTheme();
    const color = tone === 'text' ? theme.colors.text : tone === 'sub' ? theme.colors.textSecondary : tones[tone].fg;
    return (
        <Text testID={testID} accessibilityRole={header ? 'header' : undefined} numberOfLines={lines} style={{ ...uiFont[size], color, ...(mono ? Typography.mono() : Typography.default(strong ? 'semiBold' : undefined)), ...style }}>
            {children}
        </Text>
    );
});

export const MemoryButton = React.memo(function MemoryButton({ label, icon, onPress, kind = 'plain', disabled, busy, testID, compact }: {
    label: string;
    icon?: IconName;
    onPress: () => void;
    kind?: 'primary' | 'plain' | 'danger';
    disabled?: boolean;
    busy?: boolean;
    testID?: string;
    /** Only the icon; the label stays as its name. */
    compact?: boolean;
}) {
    const { theme, colors, tones } = useMemoryTheme();
    const fg = kind === 'primary' ? colors.onBrand : kind === 'danger' ? tones.danger.fg : theme.colors.text;
    const off = disabled || busy;
    return (
        <Pressable
            {...touchTarget(uiHeight.md, uiSpace.sm)}
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ disabled: Boolean(off), busy: Boolean(busy) }}
            tooltip={compact ? label : undefined}
            disabled={off}
            onPress={onPress}
            style={({ pressed }) => ({
                flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, flexShrink: 0, maxWidth: '100%',
                height: uiHeight.md, minWidth: uiHeight.md, paddingHorizontal: compact ? 0 : uiSpace.md, borderRadius: uiRadius.control,
                borderWidth: 1, borderColor: kind === 'primary' ? 'transparent' : kind === 'danger' ? tones.danger.border : colors.border,
                backgroundColor: kind === 'primary' ? colors.brand : kind === 'danger' ? tones.danger.bg : 'transparent',
                opacity: disabled ? 0.45 : pressed ? 0.7 : 1,
            })}
        >
            <BusySlot busy={Boolean(busy)} color={fg} gap={6} style={{ flexShrink: 1, minWidth: 0 }}>
                {icon ? <Ionicons name={icon} size={15} color={fg} /> : null}
                {compact ? null : <Text numberOfLines={1} style={{ ...uiFont.bodySm, color: fg, flexShrink: 1, ...Typography.default('semiBold') }}>{label}</Text>}
            </BusySlot>
        </Pressable>
    );
});

export const Badge = React.memo(function Badge({ label, tone = 'neutral', icon, testID }: { label: string; tone?: UiTone; icon?: IconName; testID?: string }) {
    const { tones } = useMemoryTheme();
    const palette = tones[tone];
    return (
        <View testID={testID} style={{ flexDirection: 'row', alignItems: 'center', gap: 3, flexShrink: 1, maxWidth: '100%', paddingHorizontal: 6, paddingVertical: 1, borderRadius: uiRadius.tag, backgroundColor: palette.bg }}>
            {icon ? <Ionicons name={icon} size={11} color={palette.fg} /> : null}
            <Text numberOfLines={1} style={{ ...uiFont.micro, color: palette.fg, flexShrink: 1, ...Typography.default('semiBold') }}>{label}</Text>
        </View>
    );
});

/** One choice among several, or a filter that is on or off. */
export const Chip = React.memo(function Chip({ label, selected, onPress, icon, trailing, testID, role = 'radio' }: {
    label: string;
    selected: boolean;
    onPress: () => void;
    icon?: IconName;
    trailing?: React.ReactNode;
    testID?: string;
    role?: 'radio' | 'checkbox';
}) {
    const { theme, colors, tones } = useMemoryTheme();
    const fg = selected ? tones.accent.fg : theme.colors.textSecondary;
    return (
        <Pressable
            {...touchTarget(uiHeight.sm, uiSpace.sm)}
            testID={testID}
            accessibilityRole={role}
            accessibilityLabel={label}
            accessibilityState={role === 'radio' ? { selected, checked: selected } : { checked: selected }}
            aria-checked={selected}
            onPress={onPress}
            style={({ pressed }) => ({
                flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 0, maxWidth: 220, height: uiHeight.sm, paddingHorizontal: 10, borderRadius: uiRadius.pill,
                borderWidth: 1, borderColor: selected ? tones.accent.border : colors.border, backgroundColor: selected ? tones.accent.bg : 'transparent', opacity: pressed ? 0.7 : 1,
            })}
        >
            {icon ? <Ionicons name={icon} size={13} color={fg} /> : null}
            <Text numberOfLines={1} style={{ ...uiFont.caption, color: fg, flexShrink: 1, ...Typography.default('semiBold') }}>{label}</Text>
            {trailing}
        </Pressable>
    );
});

export const Card = React.memo(function Card({ title, hint, icon, right, children, testID, style }: {
    title?: string;
    hint?: string;
    icon?: IconName;
    right?: React.ReactNode;
    children?: React.ReactNode;
    testID?: string;
    style?: ViewStyle;
}) {
    const { theme } = useMemoryTheme();
    return (
        <View testID={testID} style={[{ padding: uiSpace.lg, gap: uiSpace.md, borderRadius: 14, backgroundColor: theme.colors.surface, minWidth: 0 }, lmcSurfaceBorder(theme), style]}>
            {title ? (
                <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: uiSpace.sm, flexWrap: 'wrap' }}>
                    <View style={{ flex: 1, minWidth: 180, gap: 2 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                            {icon ? <Ionicons name={icon} size={16} color={theme.colors.textSecondary} /> : null}
                            <MText size="body" strong header style={{ flexShrink: 1 }}>{title}</MText>
                        </View>
                        {hint ? <MText size="caption" tone="sub">{hint}</MText> : null}
                    </View>
                    {right}
                </View>
            ) : null}
            {children}
        </View>
    );
});

export const Notice = React.memo(function Notice({ tone = 'neutral', icon = 'information-circle-outline', title, body, children, testID }: {
    tone?: UiTone;
    icon?: IconName;
    title?: string;
    body?: string;
    children?: React.ReactNode;
    testID?: string;
}) {
    const { theme, tones } = useMemoryTheme();
    const palette = tones[tone];
    return (
        <View testID={testID} accessibilityRole={tone === 'danger' ? 'alert' : undefined} style={{ flexDirection: 'row', gap: 10, padding: uiSpace.md, borderRadius: uiRadius.card, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.bg }}>
            <Ionicons name={icon} size={17} color={palette.fg} style={{ marginTop: 1 }} />
            <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                {title ? <Text style={{ ...uiFont.bodySm, color: palette.fg, ...Typography.default('semiBold') }}>{title}</Text> : null}
                {body ? <Text style={{ ...uiFont.caption, color: theme.colors.text, ...Typography.default() }}>{body}</Text> : null}
                {children ? <View style={{ marginTop: 4, gap: uiSpace.sm }}>{children}</View> : null}
            </View>
        </View>
    );
});

export const Field = React.memo(function Field({ label, hint, error, children, style }: { label: string; hint?: string; error?: string | null; children: React.ReactNode; style?: ViewStyle }) {
    return (
        <View style={[{ gap: 5, minWidth: 0 }, style]}>
            <MText size="caption" strong>{label}</MText>
            {children}
            {error ? <MText size="caption" tone="danger">{error}</MText> : hint ? <MText size="caption" tone="sub">{hint}</MText> : null}
        </View>
    );
});

/** `label` is its accessible name; the visible one belongs to `Field`. */
export const Input = React.memo(React.forwardRef<TextInput, TextInputProps & { label: string; rows?: number; mono?: boolean; invalid?: boolean }>(function Input({ label, rows, mono, invalid, style, ...props }, ref) {
    const { theme, colors, tones } = useMemoryTheme();
    // iOS zooms the page into any field set smaller than 16.
    const fontSize = useWindowDimensions().width < 700 ? 16 : 14;
    return (
        <TextInput
            ref={ref}
            accessibilityLabel={label}
            placeholderTextColor={colors.placeholder}
            autoCapitalize="none"
            autoCorrect={false}
            multiline={rows !== undefined}
            {...props}
            style={[{
                width: '100%', minWidth: 0, minHeight: rows ? rows * 20 + 18 : 36, paddingHorizontal: 10, paddingVertical: rows ? 8 : 6,
                borderRadius: uiRadius.control, borderWidth: 1, borderColor: invalid ? tones.danger.fg : colors.border,
                backgroundColor: colors.subtle, color: theme.colors.text, fontSize, lineHeight: fontSize + 6,
                ...(rows ? { textAlignVertical: 'top' } : {}), ...(mono ? Typography.mono() : Typography.default()),
                ...(isWeb ? ({ outlineStyle: 'none', ...(rows ? { resize: 'vertical' } : {}) } as object) : {}),
            }, style]}
        />
    );
}));

export const ToggleRow = React.memo(function ToggleRow({ label, hint, value, onChange, disabled, testID }: {
    label: string;
    hint?: string;
    value: boolean;
    onChange: (value: boolean) => void;
    disabled?: boolean;
    testID?: string;
}) {
    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.md }}>
            <View style={{ flex: 1, minWidth: 0 }}>
                <MText strong>{label}</MText>
                {hint ? <MText size="caption" tone="sub">{hint}</MText> : null}
            </View>
            <Switch testID={testID} accessibilityLabel={label} value={value} onValueChange={onChange} disabled={disabled} />
        </View>
    );
});

/** Monospaced text to copy from. Long lines scroll inside it, never the page. */
export const CodeBlock = React.memo(function CodeBlock({ text, testID }: { text: string; testID?: string }) {
    const { theme, colors } = useMemoryTheme();
    return (
        <View testID={testID} style={{ borderRadius: uiRadius.control, backgroundColor: colors.subtle, padding: 10, maxWidth: '100%', ...(isWeb ? ({ overflowX: 'auto', overflowY: 'hidden' } as object) : {}) }}>
            <Text selectable style={{ ...uiFont.caption, color: theme.colors.text, ...Typography.mono(), ...(isWeb ? ({ whiteSpace: 'pre', width: 'max-content' } as object) : {}) }}>{text}</Text>
        </View>
    );
});

export async function copyText(text: string): Promise<void> {
    try {
        await Clipboard.setStringAsync(text);
        showToast(t('common.copied'), 'success');
    } catch {
        showToast(t('lmc.memory.copyFailed'), 'error');
    }
}

/** Tells the page that the server has closed something, so it asks again what is open. */
export const MemoryAccessContext = React.createContext<(error: unknown) => void>(() => {});

/**
 * Runs one action at a time: the name of the one under way, and what went wrong with the last. An answer that
 * arrives after the page is gone, or after `cancel`, is dropped. `signal` is for work that may be broken off.
 */
export function useAction() {
    const [busy, setBusy] = React.useState<string | null>(null);
    const [error, setError] = React.useState<unknown>(null);
    const onAccess = React.useContext(MemoryAccessContext);
    const current = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => { current.current?.abort(); current.current = null; }, []);
    const run = React.useCallback(async <T,>(name: string, work: (signal: AbortSignal) => Promise<T>, done?: (value: T) => void): Promise<void> => {
        if (current.current) return;
        const own = new AbortController();
        current.current = own;
        setBusy(name);
        setError(null);
        try {
            const value = await work(own.signal);
            if (current.current === own) done?.(value);
        } catch (failure) {
            if (isMemoryAccessLost(failure)) onAccess(failure);
            if (current.current === own && !isMemoryAborted(failure)) setError(failure);
        } finally {
            if (current.current === own) {
                current.current = null;
                setBusy(null);
            }
        }
    }, [onAccess]);
    const cancel = React.useCallback(() => {
        current.current?.abort();
        current.current = null;
        setBusy(null);
        setError(null);
    }, []);
    return { busy, error, run, cancel, clearError: React.useCallback(() => setError(null), []) };
}

/** What would be lost: nothing, typed text, or text on its way to the server. */
export type DraftState = 'clean' | 'dirty' | 'saving';
/** Asks before typed text is thrown away, and never lets go of text that is still being saved. True when it is fine to go on. */
export async function mayLeaveDraft(...states: DraftState[]): Promise<boolean> {
    if (states.includes('saving')) { Modal.alert(t('lmc.memory.savingTitle'), t('lmc.memory.savingBody')); return false; }
    return !states.includes('dirty') || Modal.confirm(t('lmc.memory.discardTitle'), t('lmc.memory.discardBody'), { cancelText: t('lmc.memory.keepEditing'), confirmText: t('lmc.memory.discard'), destructive: true });
}

export const ErrorNotice = React.memo(function ErrorNotice({ error, onRetry, testID }: { error: unknown; onRetry?: () => void; testID?: string }) {
    if (!error) return null;
    return (
        <Notice testID={testID} tone="danger" icon="alert-circle-outline" body={memoryErrorText(error)}>
            {onRetry ? <View style={{ flexDirection: 'row' }}><MemoryButton label={t('common.retry')} icon="refresh" onPress={onRetry} /></View> : null}
        </Notice>
    );
});

/** Web only: one text file from the person's disk, or null when they close the picker. */
export function pickJsonFile(maxBytes: number): Promise<{ name: string; text: string } | 'too_large' | null> {
    if (!isWeb || typeof document === 'undefined') return Promise.resolve(null);
    return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.json,application/json';
        input.addEventListener('cancel', () => resolve(null));
        input.onchange = () => {
            const file = input.files?.[0];
            if (!file) resolve(null);
            else if (file.size > maxBytes) resolve('too_large');
            else file.text().then((text) => resolve({ name: file.name, text }), () => resolve(null));
        };
        input.click();
    });
}

export function saveJsonFile(name: string, text: string): void {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
