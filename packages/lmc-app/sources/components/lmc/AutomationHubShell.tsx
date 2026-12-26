/** The automation hub's frame: a grouped rail (a strip on phones), one header, and the open section. */
import * as React from 'react';
import { Platform, ScrollView, StyleSheet, View, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { lmcColors, lmcElevation, lmcSurfaceBorder, touchTarget, uiFont, uiRadius, uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { useLayoutWindowDimensions } from '@/hooks/useLayoutWindowDimensions';
import { t } from '@/text';
import { AUTOMATION_HUB_SECTIONS, automationHubGroupLabel, automationHubTitle, formatNavCount, type AutomationHubGroup, type AutomationHubTab } from './automationHub';
import { lmcPopoverSurface } from './elevation';
import { popoverMotionDataSet, usePopoverPresence } from './PopoverPresence';

export const HUB_SPLIT_FROM = 760;
const isWeb = Platform.OS === 'web';
type Icon = keyof typeof Ionicons.glyphMap;

export interface HubCount { count: number; /** Waits for the person, instead of just saying how many there are. */ waiting?: boolean }
export type HubCounts = Partial<Record<AutomationHubTab, HubCount>>;
export interface HubMenuItem { testID: string; icon: Icon; label: string; hint: string; onPress: () => void }
export type HubAction =
    | { kind: 'menu'; testID: string; label: string; items: HubMenuItem[] }
    | { kind: 'primary' | 'quiet'; testID: string; label: string; icon: Icon; disabled?: boolean; onPress: () => void };

function CountMark({ mark }: { mark?: HubCount }) {
    const { theme } = useUnistyles();
    if (!mark || mark.count <= 0) return null;
    const tone = uiTones(theme).warning;
    return mark.waiting ? (
        <View style={{ minWidth: 20, paddingHorizontal: 6, paddingVertical: 1, borderRadius: uiRadius.pill, alignItems: 'center', backgroundColor: tone.bg, borderWidth: 1, borderColor: tone.border }}>
            <Text style={{ ...uiFont.micro, color: tone.fg, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}>{formatNavCount(mark.count)}</Text>
        </View>
    ) : <Text style={{ ...uiFont.micro, color: theme.colors.textSecondary, fontVariant: ['tabular-nums'], ...Typography.default() }}>{formatNavCount(mark.count)}</Text>;
}

interface NavProps { groups: readonly AutomationHubGroup[]; value: AutomationHubTab; counts: HubCounts; onChange: (tab: AutomationHubTab) => void }

const navProps = (tab: AutomationHubTab, selected: boolean, mark?: HubCount) => {
    const label = t(AUTOMATION_HUB_SECTIONS[tab].label);
    return {
        testID: `routines-scope-${tab}`,
        accessibilityRole: 'tab' as const,
        accessibilityLabel: mark && mark.count > 0 ? `${label} (${mark.count})` : label,
        accessibilityState: { selected },
        'aria-selected': selected,
    };
};

function HubRail({ groups, value, counts, onChange }: NavProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const nodes = React.useRef(new Map<AutomationHubTab, { offsetTop?: number; offsetHeight?: number } | null>());
    const [spot, setSpot] = React.useState<{ y: number; height: number } | null>(null);
    const [armed, setArmed] = React.useState(false);
    // After every commit, because a group that turns up later moves the rows under it.
    React.useLayoutEffect(() => {
        const node = isWeb ? nodes.current.get(value) : null;
        const next = node && typeof node.offsetTop === 'number' && node.offsetHeight ? { y: node.offsetTop, height: node.offsetHeight } : null;
        setSpot((prev) => (prev?.y === next?.y && prev?.height === next?.height ? prev : next));
    });
    const placed = spot !== null;
    React.useEffect(() => {
        if (!placed || typeof requestAnimationFrame !== 'function') return;
        const frame = requestAnimationFrame(() => setArmed(true));
        return () => cancelAnimationFrame(frame);
    }, [placed]);
    return (
        <View style={{ width: 220, flexShrink: 0, paddingTop: 16, paddingBottom: 12, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: theme.colors.divider, backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.022)' : 'rgba(15, 23, 42, 0.018)' }}>
            <Text accessibilityRole="header" style={{ ...uiFont.title, color: theme.colors.text, paddingHorizontal: 20, paddingBottom: 6, ...Typography.default('semiBold') }}>{automationHubTitle()}</Text>
            <ScrollView showsVerticalScrollIndicator={false} style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 10 }}>
                <View testID="routines-scope" accessibilityRole="tablist" accessibilityLabel={automationHubTitle()} style={{ position: 'relative' }}>
                    {spot ? <View testID="routines-scope-thumb" pointerEvents="none" {...({ dataSet: { yulorSegmentThumb: 'true', armed: String(armed) } } as object)} style={{ position: 'absolute', left: 0, right: 0, top: 0, height: spot.height, borderRadius: 9, backgroundColor: colors.rowSelected, transform: [{ translateY: spot.y }] }} /> : null}
                    {groups.map((group, index) => (
                        <React.Fragment key={group.key}>
                            {index > 0 ? <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: theme.colors.divider, marginTop: 10, marginHorizontal: 10 }} /> : null}
                            <Text testID={`routines-group-${group.key}`} numberOfLines={1} style={{ ...uiFont.micro, color: theme.colors.textSecondary, paddingHorizontal: 10, paddingTop: 10, paddingBottom: 4, ...Typography.default() }}>{automationHubGroupLabel(group.key)}</Text>
                            {group.tabs.map((tab) => {
                                const selected = tab === value;
                                const ink = selected ? theme.colors.text : theme.colors.textSecondary;
                                return (
                                    <Pressable
                                        key={tab}
                                        ref={(node: unknown) => { nodes.current.set(tab, node as { offsetTop?: number } | null); }}
                                        {...navProps(tab, selected, counts[tab])}
                                        onPress={() => onChange(tab)}
                                        style={{ flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 36, paddingHorizontal: 10, marginVertical: 1, borderRadius: 9, zIndex: 1, backgroundColor: selected && !spot ? colors.rowSelected : 'transparent' }}
                                    >
                                        <Ionicons name={AUTOMATION_HUB_SECTIONS[tab].icon} size={17} color={ink} />
                                        <Text numberOfLines={1} style={{ fontSize: 14, lineHeight: 20, flex: 1, minWidth: 0, color: ink, ...Typography.default(selected ? 'semiBold' : undefined) }}>{t(AUTOMATION_HUB_SECTIONS[tab].label)}</Text>
                                        <CountMark mark={counts[tab]} />
                                    </Pressable>
                                );
                            })}
                        </React.Fragment>
                    ))}
                </View>
            </ScrollView>
        </View>
    );
}

function HubStrip({ groups, value, counts, onChange }: NavProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const strip = React.useRef<ScrollView>(null);
    const spots = React.useRef<Partial<Record<AutomationHubTab, number>>>({});
    React.useEffect(() => {
        if (isWeb) {
            const root = (strip.current as unknown as { getScrollableNode?: () => HTMLElement } | null)?.getScrollableNode?.();
            root?.querySelector?.(`[data-testid="routines-scope-${value}"]`)?.scrollIntoView({ block: 'nearest', inline: 'center' });
        } else if (spots.current[value] !== undefined) strip.current?.scrollTo({ x: Math.max(0, spots.current[value]! - 60), animated: true });
    }, [value, groups.length]);
    return (
        <ScrollView ref={strip} horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 0, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.divider }} contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 10 }}>
            <View testID="routines-scope" accessibilityRole="tablist" accessibilityLabel={automationHubTitle()} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                {groups.map((group, index) => (
                    <React.Fragment key={group.key}>
                        {index > 0 ? <View style={{ width: 1, height: 16, marginHorizontal: 4, backgroundColor: theme.colors.divider }} /> : null}
                        {group.tabs.map((tab) => {
                            const selected = tab === value;
                            const ink = selected ? theme.colors.text : theme.colors.textSecondary;
                            return (
                                <Pressable
                                    key={tab}
                                    {...navProps(tab, selected, counts[tab])}
                                    onLayout={(event) => { spots.current[tab] = event.nativeEvent.layout.x; }}
                                    onPress={() => onChange(tab)}
                                    {...touchTarget(34, 4)}
                                    style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 34, paddingHorizontal: 11, borderRadius: 9, backgroundColor: selected ? colors.rowSelected : 'transparent' }}
                                >
                                    <Ionicons name={AUTOMATION_HUB_SECTIONS[tab].icon} size={15} color={ink} />
                                    <Text numberOfLines={1} style={{ ...uiFont.bodySm, color: ink, ...Typography.default(selected ? 'semiBold' : undefined) }}>{t(AUTOMATION_HUB_SECTIONS[tab].label)}</Text>
                                    <CountMark mark={counts[tab]} />
                                </Pressable>
                            );
                        })}
                    </React.Fragment>
                ))}
            </View>
        </ScrollView>
    );
}

const asElement = (ref: React.RefObject<View | null>) => ref.current as unknown as HTMLElement | null;

function CreateMenu({ items, open, top, onClose, anchorRef }: { items: readonly HubMenuItem[]; open: boolean; top: number; onClose: () => void; anchorRef: React.RefObject<View | null> }) {
    const { theme } = useUnistyles();
    const { mounted, phase } = usePopoverPresence(open, 145);
    const menuRef = React.useRef<View>(null);
    React.useEffect(() => {
        if (!open || !isWeb || typeof window === 'undefined') return;
        const rows = () => [...(asElement(menuRef)?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
        const opener = asElement(anchorRef)?.querySelector<HTMLElement>('button,[role="button"]');
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.isComposing) return;
            if (event.key === 'Escape' || event.key === 'Tab') {
                // Escape would otherwise close the whole hub: the app listens for the key going down, the modal for it coming up.
                event.preventDefault();
                event.stopPropagation();
                if (event.key === 'Escape') window.addEventListener('keyup', (up) => { if (up.key === 'Escape') up.stopPropagation(); }, { capture: true, once: true });
                onClose();
                opener?.focus({ preventScroll: true });
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const list = rows();
                const at = list.indexOf(document.activeElement as HTMLElement);
                list[(at + (event.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus();
            }
        };
        const onPointerDown = (event: Event) => {
            const target = event.target as Node;
            if (!asElement(menuRef)?.contains(target) && !asElement(anchorRef)?.contains(target)) onClose();
        };
        window.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('pointerdown', onPointerDown, true);
        return () => {
            window.removeEventListener('keydown', onKeyDown, true);
            window.removeEventListener('pointerdown', onPointerDown, true);
        };
    }, [open, onClose, anchorRef]);
    React.useEffect(() => {
        if (open && mounted && isWeb) asElement(menuRef)?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    }, [open, mounted]);
    if (!mounted) return null;
    return (
        <>
            {isWeb ? null : <Pressable interaction="none" accessibilityLabel={t('common.cancel')} onPress={onClose} style={[StyleSheet.absoluteFill, { zIndex: 19 }]} />}
            <View ref={menuRef} testID="hub-create-menu" accessibilityRole="menu" pointerEvents={open ? 'auto' : 'none'} {...popoverMotionDataSet(phase, 'top-right')} style={[lmcPopoverSurface(theme) as unknown as ViewStyle, { position: 'absolute', top, right: 12, zIndex: 20, width: 344, maxWidth: '93%', padding: 6, borderRadius: 14 }]}>
                {items.map((item) => (
                    <Pressable key={item.testID} testID={item.testID} accessibilityRole="menuitem" accessibilityLabel={item.label} onPress={() => { onClose(); item.onPress(); }} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 11, paddingHorizontal: 10, paddingVertical: 9, borderRadius: uiRadius.control }}>
                        <Ionicons name={item.icon} size={17} color={theme.colors.textSecondary} style={{ marginTop: 2 }} />
                        <View style={{ flex: 1, minWidth: 0 }}>
                            <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{item.label}</Text>
                            <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{item.hint}</Text>
                        </View>
                    </Pressable>
                ))}
            </View>
        </>
    );
}

export function AutomationHubShell({ groups, value, counts, onChange, action, notice, onClose, maxWidth, maxHeight, children }: NavProps & {
    action?: HubAction;
    /** Said for a moment where the section's description normally is, so it shows however far the list is scrolled. */
    notice?: string | null;
    onClose?: () => void;
    maxWidth: number;
    maxHeight: number;
    children: React.ReactNode;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { width, height } = useLayoutWindowDimensions();
    const insets = useSafeAreaInsets();
    const split = width >= HUB_SPLIT_FROM;
    const [menuOpen, setMenuOpen] = React.useState(false);
    const closeMenu = React.useCallback(() => setMenuOpen(false), []);
    const actionRef = React.useRef<View>(null);
    // The section the hub opens on is simply there; only a later switch moves.
    const [first] = React.useState(value);
    const switched = React.useRef(false);
    if (value !== first) switched.current = true;
    React.useEffect(() => { setMenuOpen(false); }, [value]);
    const { label, hint } = AUTOMATION_HUB_SECTIONS[value];
    const headerHeight = split ? 60 : 62;
    const solid = action !== undefined && action.kind !== 'quiet';
    const actionInk = solid ? colors.onBrand : theme.colors.text;
    const nav = { groups, value, counts, onChange };

    return (
        <View
            testID="scheduled-routines-dialog"
            {...(isWeb ? { dataSet: { lmcDialog: 'true' } } : {})}
            style={{
                width: Math.min(maxWidth, Math.max(0, width - insets.left - insets.right - (split ? 24 : 16))),
                height: Math.min(maxHeight, Math.max(0, height - insets.top - insets.bottom) * (split ? 0.88 : 0.92)),
                borderRadius: 20, overflow: 'hidden', backgroundColor: theme.colors.surface, flexDirection: 'row',
                ...lmcElevation(theme, 3), ...lmcSurfaceBorder(theme),
            }}
        >
            {split ? <HubRail {...nav} /> : null}
            <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
                <View testID="hub-header" style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: headerHeight, paddingVertical: 8, paddingLeft: 16, paddingRight: 10, ...(split ? { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.divider } : {}) }}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                        <Text testID="hub-title" accessibilityRole="header" numberOfLines={1} style={{ ...uiFont.title, color: theme.colors.text, ...Typography.default('semiBold') }}>{t(label)}</Text>
                        <Text testID="hub-hint" accessibilityLiveRegion="polite" numberOfLines={split ? 1 : 2} style={{ ...uiFont.caption, color: notice ? colors.brandInk : theme.colors.textSecondary, ...Typography.default() }}>{notice ?? t(hint)}</Text>
                    </View>
                    {action ? (
                        <View ref={actionRef} style={{ flexShrink: 0 }}>
                            <Pressable
                                testID={action.testID}
                                accessibilityRole="button"
                                accessibilityLabel={action.label}
                                accessibilityState={{ disabled: action.kind !== 'menu' && action.disabled, ...(action.kind === 'menu' ? { expanded: menuOpen } : {}) }}
                                {...(action.kind === 'menu' ? { 'aria-haspopup': 'menu', 'aria-expanded': menuOpen } as object : {})}
                                disabled={action.kind !== 'menu' && action.disabled}
                                onPress={() => (action.kind === 'menu' ? setMenuOpen((open) => !open) : action.onPress())}
                                {...touchTarget(34, 8)}
                                style={({ pressed }) => ({
                                    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, height: 34, borderRadius: uiRadius.control,
                                    ...(split ? { paddingLeft: 10, paddingRight: action.kind === 'menu' ? 8 : 12 } : { width: 36 }),
                                    ...(solid ? { backgroundColor: colors.brand } : { backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: colors.border }),
                                    opacity: action.kind !== 'menu' && action.disabled ? 0.45 : pressed ? 0.84 : 1,
                                })}
                            >
                                <Ionicons name={action.kind === 'menu' ? 'add' : action.icon} size={split ? 16 : 19} color={actionInk} />
                                {split ? <Text numberOfLines={1} style={{ ...uiFont.bodySm, color: actionInk, ...Typography.default('semiBold') }}>{action.label}</Text> : null}
                                {split && action.kind === 'menu' ? <Ionicons name="chevron-down" size={13} color={actionInk} /> : null}
                            </Pressable>
                        </View>
                    ) : null}
                    <Pressable testID="hub-close" accessibilityRole="button" accessibilityLabel={t('lmc.dialogs.closeDialog', { title: automationHubTitle() })} onPress={onClose} {...touchTarget(36)} style={({ pressed }) => ({ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', flexShrink: 0, backgroundColor: pressed ? colors.rowSelected : 'transparent' })}>
                        <Ionicons name="close" size={20} color={theme.colors.textSecondary} />
                    </Pressable>
                </View>
                {split ? null : <HubStrip {...nav} />}
                <View key={value} testID={`hub-section-${value}`} {...(isWeb && switched.current ? { dataSet: { yulorTabPanel: 'true' } } : {})} style={{ flex: 1, minHeight: 0, paddingTop: value === 'specialists' || value === 'liaison' ? 8 : 0 }}>
                    {children}
                </View>
                {action?.kind === 'menu' ? <CreateMenu items={action.items} open={menuOpen} top={headerHeight - 4} onClose={closeMenu} anchorRef={actionRef} /> : null}
            </View>
        </View>
    );
}
