import * as React from 'react';
import { Platform, ScrollView, View, type StyleProp, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { BusySlot } from '@/components/ui/BusySlot';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import type { MachineDeviceRole } from '@/sync/apiAccounts';
import { touchSlop, uiFont, uiHeight, uiRadius, uiSegmented, uiSegmentedColors, uiTones, type UiTone, uiSettingsFont, uiSettingsCardRadius } from '@/components/ui/tokens';
import { lmcColors } from '../lmcColors';

export type SettingsTone = UiTone;

export function useSettingsTokens() {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const dark = theme.dark;

    const accent = colors.brand;
    const onAccent = colors.onBrand;
    const accentInk = colors.brandInk;

    return React.useMemo(() => {
        const tones = uiTones(theme);

        return {
            dark,
            theme,
            accent,
            onAccent,
            accentInk,
            cardBg: dark ? 'rgba(255, 255, 255, 0.036)' : 'rgba(15, 23, 42, 0.025)',
            cardElevatedBg: dark ? 'rgba(255, 255, 255, 0.055)' : theme.colors.surface,
            trackBg: uiSegmentedColors(theme).track,
            thumbBg: uiSegmentedColors(theme).thumb,
            thumbShadow: uiSegmentedColors(theme).thumbShadow,
            border: dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.075)',
            borderStrong: dark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(15, 23, 42, 0.13)',
            divider: dark ? 'rgba(255, 255, 255, 0.07)' : 'rgba(15, 23, 42, 0.07)',
            inputBg: dark ? 'rgba(255, 255, 255, 0.045)' : theme.colors.surface,
            codeBg: dark ? 'rgba(0, 0, 0, 0.28)' : 'rgba(15, 23, 42, 0.035)',
            tones,
            radius: {
                card: uiSettingsCardRadius,
                control: uiRadius.control,
                pill: uiRadius.pill,
            },
        };
    }, [accent, accentInk, dark, onAccent, theme]);
}

/**
 * Restrained 28x28 rounded-8 icon badge for all Settings rows.
 * Replaces legacy 29px rainbow icons with a cohesive monochrome / theme-accented grammar.
 */
export const SettingsRowIcon = React.memo(function SettingsRowIcon({
    name,
    tone = 'neutral',
    size = 16,
}: {
    name: keyof typeof Ionicons.glyphMap;
    tone?: SettingsTone;
    size?: number;
}) {
    const tokens = useSettingsTokens();
    const palette = tokens.tones[tone];
    return (
        <View
            style={{
                width: 28,
                height: 28,
                borderRadius: uiRadius.control,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: palette.bg,
                flexShrink: 0,
            }}
        >
            <Ionicons name={name} size={size} color={palette.fg} />
        </View>
    );
});

export const SettingsBadge = React.memo(function SettingsBadge({
    label,
    tone = 'neutral',
    icon,
    testID,
}: {
    label: string;
    tone?: SettingsTone;
    icon?: keyof typeof Ionicons.glyphMap;
    testID?: string;
}) {
    const tokens = useSettingsTokens();
    const palette = tokens.tones[tone];
    return (
        <View
            testID={testID}
            style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 4,
                paddingHorizontal: 8,
                paddingVertical: 2,
                borderRadius: tokens.radius.pill,
                backgroundColor: palette.bg,
                borderWidth: 1,
                borderColor: palette.border,
                flexShrink: 0,
            }}
        >
            {icon ? <Ionicons name={icon} size={11} color={palette.fg} /> : null}
            <Text
                numberOfLines={1}
                style={{
                    ...uiFont.micro,
                    color: palette.fg,
                    ...Typography.default('semiBold'),
                    ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}),
                }}
            >
                {label}
            </Text>
        </View>
    );
});

export interface SettingsSegment<T extends string> {
    value: T;
    label: string;
    icon?: keyof typeof Ionicons.glyphMap;
    /** Muted figure beside the label. */
    count?: string | number;
}

type SegmentNode = { offsetLeft: number; offsetWidth: number };
const isSegmentNode = (node: unknown): node is SegmentNode => typeof (node as SegmentNode | null)?.offsetLeft === 'number';

/**
 * The one sliding tab strip. On Web the thumb is placed from the DOM inside the
 * layout phase, so it is right in the first painted frame and starts moving in
 * the frame of the press; `onLayout` widths cover native and tests.
 */
export function SettingsSegmentedControl<T extends string>({
    value,
    options,
    onChange,
    disabled = false,
    size = 'md',
    testID,
    testIDPrefix,
    role = 'radio',
    scrollable = false,
}: {
    value: T;
    options: ReadonlyArray<SettingsSegment<T>>;
    onChange: (next: T) => void;
    disabled?: boolean;
    size?: 'sm' | 'md';
    testID?: string;
    testIDPrefix?: string;
    /** `tab` when the choice switches a pane, `radio` when it is a setting. */
    role?: 'radio' | 'tab';
    /** Keeps every label whole and scrolls sideways when the strip outgrows its row. */
    scrollable?: boolean;
}) {
    const tokens = useSettingsTokens();
    const text = size === 'sm' ? uiSegmented.textSm : uiSegmented.text;
    const web = Platform.OS === 'web';
    const nodes = React.useRef(new Map<string, unknown>());
    const scrollRef = React.useRef<ScrollView>(null);
    const [placed, setPlaced] = React.useState<{ x: number; width: number } | null>(null);
    // Off for the first placement, so the thumb never flies in from the corner.
    const [armed, setArmed] = React.useState(false);

    // A tab's pane can be heavy, so its switch runs as a transition and only this
    // strip shows the new choice right away. Equal to `value` once the pane is up.
    const [shown, showNow] = React.useOptimistic(value);
    const choose = (next: T) => {
        if (role !== 'tab') { onChange(next); return; }
        React.startTransition(() => { showNow(next); onChange(next); });
    };

    const place = React.useCallback(() => {
        const node = web ? nodes.current.get(shown) : null;
        if (!isSegmentNode(node) || node.offsetWidth <= 0) { setPlaced(null); return; }
        const next = { x: node.offsetLeft, width: node.offsetWidth };
        setPlaced((prev) => prev && prev.x === next.x && prev.width === next.width ? prev : next);
    }, [shown, web]);
    // After every commit: a relabelled or recounted sibling moves the thumb too.
    React.useLayoutEffect(() => { if (web) place(); });
    const layoutKey = options.map((opt) => opt.value).join('|');
    React.useEffect(() => {
        if (!web || typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(place);
        // Fonts that load late resize the segments without a render.
        nodes.current.forEach((node) => { if (node instanceof Element) observer.observe(node); });
        return () => observer.disconnect();
    }, [place, web, layoutKey]);
    const isPlaced = placed !== null;
    React.useEffect(() => {
        if (!isPlaced) { setArmed(false); return; }
        if (typeof requestAnimationFrame !== 'function') { setArmed(true); return; }
        const frame = requestAnimationFrame(() => setArmed(true));
        return () => cancelAnimationFrame(frame);
    }, [isPlaced]);

    // Bring the chosen tab into view without moving the page around the strip.
    React.useEffect(() => {
        if (!scrollable || !placed) return;
        if (!web) return;
        const scroller = (scrollRef.current as unknown as { getScrollableNode?: () => HTMLElement } | null)?.getScrollableNode?.();
        if (!scroller || scroller.scrollWidth <= scroller.clientWidth) return;
        const margin = uiHeight.xs;
        const left = placed.x < scroller.scrollLeft + margin ? placed.x - margin
            : placed.x + placed.width > scroller.scrollLeft + scroller.clientWidth - margin ? placed.x + placed.width - scroller.clientWidth + margin
                : null;
        // react-native-web puts its own scrollTo on the node; only the x/animated form works.
        if (left !== null) scrollRef.current?.scrollTo({ x: Math.max(0, left), y: 0, animated: armed && document.documentElement.dataset.lmcMotion !== 'off' });
    }, [scrollable, placed, armed, web]);

    // Segments size to their own labels, so the fallback sums widths rather than
    // reading `x`: a relabelled sibling reports its new width, but the ones it
    // pushes along report nothing.
    const [widths, setWidths] = React.useState<Partial<Record<string, number>>>({});
    const activeIndex = options.findIndex((opt) => opt.value === shown);
    const before = options.slice(0, Math.max(0, activeIndex)).map((opt) => widths[opt.value]);
    const thumbWidth = activeIndex >= 0 ? widths[shown] : undefined;
    const summed = thumbWidth && before.every(Boolean)
        ? { width: thumbWidth, x: uiSegmented.trackPadding + before.reduce<number>((sum, w) => sum + (w ?? 0) + uiSegmented.gap, 0) }
        : null;
    const thumb = placed ?? summed;
    const slop = touchSlop(uiSegmented.thumbHeight);

    const track = (
        <View
            testID={testID}
            accessibilityRole={role === 'tab' ? 'tablist' : undefined}
            style={{
                position: 'relative',
                flexDirection: 'row',
                alignItems: 'center',
                height: uiSegmented.trackHeight,
                padding: uiSegmented.trackPadding,
                borderRadius: uiSegmented.trackRadius,
                backgroundColor: tokens.trackBg,
                alignSelf: 'flex-start',
                maxWidth: scrollable ? undefined : '100%',
                gap: uiSegmented.gap,
                opacity: disabled ? 0.55 : 1,
            }}
        >
            {thumb ? (
                <View
                    pointerEvents="none"
                    {...(web ? ({ dataSet: { yulorSegmentThumb: 'true', armed: !placed || armed ? 'true' : 'false' } } as any) : {})}
                    style={{
                        position: 'absolute',
                        left: 0,
                        top: uiSegmented.trackPadding,
                        height: uiSegmented.thumbHeight,
                        width: thumb.width,
                        borderRadius: uiSegmented.thumbRadius,
                        backgroundColor: tokens.thumbBg,
                        transform: web ? `translate3d(${thumb.x}px, 0, 0)` as any : [{ translateX: thumb.x }],
                        ...(web ? ({ boxShadow: tokens.thumbShadow } as any) : {}),
                    }}
                />
            ) : null}
            {options.map((opt) => {
                const active = opt.value === shown;
                return (
                    <Pressable
                        key={opt.value}
                        ref={(node) => { if (node) nodes.current.set(opt.value, node); else nodes.current.delete(opt.value); }}
                        testID={testIDPrefix ? `${testIDPrefix}-${opt.value}` : undefined}
                        accessibilityRole={role}
                        accessibilityState={role === 'tab' ? { selected: active, disabled } : { checked: active, disabled }}
                        disabled={disabled}
                        hitSlop={{ top: slop, bottom: slop }}
                        dataSet={{ yulorHit: 'row' }}
                        onLayout={(event) => {
                            const next = event.nativeEvent.layout.width;
                            setWidths((prev) => (prev[opt.value] === next ? prev : { ...prev, [opt.value]: next }));
                        }}
                        onPress={() => {
                            if (!active) choose(opt.value);
                        }}
                        style={({ pressed }) => ({
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 4,
                            flexShrink: scrollable ? 0 : 1,
                            minWidth: 0,
                            height: uiSegmented.thumbHeight,
                            paddingHorizontal: size === 'sm' ? 8 : 12,
                            borderRadius: uiSegmented.thumbRadius,
                            backgroundColor: active && !thumb ? tokens.thumbBg : 'transparent',
                            opacity: pressed && !active ? 0.72 : 1,
                        })}
                    >
                        {opt.icon ? (
                            <Ionicons
                                name={opt.icon}
                                size={13}
                                color={active ? tokens.accentInk : tokens.theme.colors.textSecondary}
                            />
                        ) : null}
                        <Text
                            numberOfLines={1}
                            style={{
                                ...text,
                                color: active ? tokens.theme.colors.text : tokens.theme.colors.textSecondary,
                                // One weight for every state: a bolder active label would resize the segment.
                                ...Typography.default('semiBold'),
                                ...(web ? ({ whiteSpace: 'nowrap' } as any) : {}),
                            }}
                        >
                            {opt.label}
                        </Text>
                        {opt.count !== undefined ? (
                            <Text
                                testID={testIDPrefix ? `${testIDPrefix}-count-${opt.value}` : undefined}
                                numberOfLines={1}
                                style={{
                                    ...uiSegmented.textSm,
                                    color: tokens.theme.colors.textSecondary,
                                    fontVariant: ['tabular-nums'],
                                    ...Typography.default(),
                                    ...(web ? ({ whiteSpace: 'nowrap' } as any) : {}),
                                }}
                            >
                                {opt.count}
                            </Text>
                        ) : null}
                    </Pressable>
                );
            })}
        </View>
    );
    if (!scrollable) return track;
    return (
        <ScrollView ref={scrollRef} horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 1, minWidth: 0, maxWidth: '100%' }}>
            {track}
        </ScrollView>
    );
}

export const SettingsButton = React.memo(function SettingsButton({
    label,
    onPress,
    variant = 'secondary',
    size = 'md',
    icon,
    disabled = false,
    loading = false,
    testID,
}: {
    label: string;
    onPress: () => void;
    variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
    size?: 'sm' | 'md';
    icon?: keyof typeof Ionicons.glyphMap;
    disabled?: boolean;
    loading?: boolean;
    testID?: string;
}) {
    const tokens = useSettingsTokens();
    const isPrimary = variant === 'primary';
    const isDanger = variant === 'danger';
    const isGhost = variant === 'ghost';

    const bg = isPrimary
        ? tokens.accent
        : isDanger
            ? tokens.tones.danger.bg
            : isGhost
                ? 'transparent'
                : tokens.cardElevatedBg;
    const borderColor = isPrimary
        ? tokens.accent
        : isDanger
            ? tokens.tones.danger.border
            : isGhost
                ? 'transparent'
                : tokens.borderStrong;
    const textColor = isPrimary
        ? tokens.onAccent
        : isDanger
            ? tokens.tones.danger.fg
            : tokens.theme.colors.text;
    const iconColor = isPrimary
        ? tokens.onAccent
        : isDanger
            ? tokens.tones.danger.fg
            : tokens.theme.colors.textSecondary;

    const text = (
        <Text
            numberOfLines={1}
            style={{
                ...(size === 'sm' ? uiSettingsFont.meta : uiSettingsFont.body),
                color: textColor,
                ...Typography.default('semiBold'),
                ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}),
            }}
        >
            {label}
        </Text>
    );

    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            disabled={disabled || loading}
            onPress={onPress}
            hitSlop={touchSlop(size === 'sm' ? uiHeight.sm : uiHeight.md, uiHeight.lg)}
            style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 4,
                minHeight: size === 'sm' ? uiHeight.sm : uiHeight.md,
                paddingHorizontal: size === 'sm' ? 10 : 12,
                paddingVertical: size === 'sm' ? 4 : 6,
                borderRadius: tokens.radius.control,
                borderWidth: isGhost ? 0 : 1,
                borderColor,
                backgroundColor: bg,
                opacity: disabled || loading ? 0.5 : pressed ? 0.78 : 1,
                flexShrink: 0,
            })}
        >
            {icon ? <BusySlot busy={Boolean(loading)} color={textColor}><Ionicons name={icon} size={size === 'sm' ? 13 : 14} color={iconColor} /></BusySlot> : null}
            {icon ? text : <BusySlot busy={Boolean(loading)} color={textColor}>{text}</BusySlot>}
        </Pressable>
    );
});

export const SettingsCard = React.memo(function SettingsCard({
    children,
    style,
    padded = true,
    testID,
}: {
    children: React.ReactNode;
    style?: StyleProp<ViewStyle>;
    padded?: boolean;
    testID?: string;
}) {
    const tokens = useSettingsTokens();
    return (
        <View
            testID={testID}
            style={[
                {
                    borderRadius: tokens.radius.card,
                    borderWidth: 1,
                    borderColor: tokens.border,
                    backgroundColor: tokens.cardBg,
                    ...(padded ? { padding: 16, gap: 10 } : {}),
                    overflow: 'hidden',
                },
                style,
            ]}
        >
            {children}
        </View>
    );
});

export const SettingsBanner = React.memo(function SettingsBanner({
    tone = 'neutral',
    icon,
    title,
    message,
    action,
    testID,
}: {
    tone?: SettingsTone;
    icon?: keyof typeof Ionicons.glyphMap;
    title?: string;
    message: string;
    action?: React.ReactNode;
    testID?: string;
}) {
    const tokens = useSettingsTokens();
    const palette = tokens.tones[tone];
    return (
        <View
            testID={testID}
            style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
                paddingHorizontal: 12,
                paddingVertical: 10,
                borderRadius: tokens.radius.card,
                borderWidth: 1,
                borderColor: palette.border,
                backgroundColor: palette.bg,
            }}
        >
            {icon ? <Ionicons name={icon} size={16} color={palette.fg} style={{ flexShrink: 0 }} /> : null}
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                {title ? (
                    <Text style={{ ...uiSettingsFont.body, color: tokens.theme.colors.text, ...Typography.default('semiBold') }}>
                        {title}
                    </Text>
                ) : null}
                <Text style={{ ...uiSettingsFont.meta, color: tone === 'danger' ? palette.fg : tokens.theme.colors.textSecondary }}>
                    {message}
                </Text>
            </View>
            {action}
        </View>
    );
});

export function formatMachineRoleLabel(role: MachineDeviceRole | undefined, zh: boolean): string {
    if (role === 'work') return zh ? '工作机' : 'Work';
    if (role === 'shared') return zh ? '共用' : 'Shared';
    return zh ? '个人机' : 'Personal';
}

export function machineRoleTone(role: MachineDeviceRole | undefined): SettingsTone {
    if (role === 'shared') return 'success';
    if (role === 'work') return 'accent';
    return 'neutral';
}

export function machineRoleIcon(role: MachineDeviceRole | undefined): keyof typeof Ionicons.glyphMap {
    if (role === 'shared') return 'people-outline';
    if (role === 'work') return 'briefcase-outline';
    return 'person-outline';
}

export function isPortableRole(role: MachineDeviceRole | undefined): boolean {
    return role === 'work' || role === 'shared';
}
