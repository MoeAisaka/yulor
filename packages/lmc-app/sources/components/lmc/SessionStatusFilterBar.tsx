import * as React from 'react';
import { Modal as RNModal, Platform, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { getCurrentLanguage } from '@/text';
import {
    SESSION_STATUS_FILTERS,
    computeFilterPopoverPosition,
    getSessionStatusFilterCopy,
    getSessionStatusFilterLabel,
    type PopoverAnchorRect,
    type SessionStatusFilter,
    type SessionStatusFilterCounts,
} from '@/utils/lmc/sessionStatusFilter';
import {
    DEFAULT_SESSION_LIST_SORT_MODE,
    SESSION_LIST_SORT_MODES,
    getSessionListSortCopy,
    getSessionListSortLabel,
    type SessionListSortMode,
} from '@/utils/lmc/sessionListSort';
import { lmcColors } from './lmcColors';
import { uiTones } from '@/components/ui/tokens';
import { lmcElevation, lmcSurfaceBorder } from './elevation';
import { SmoothCollapsible } from './SmoothCollapsible';
import { popoverMotionDataSet, usePopoverPresence } from './PopoverPresence';

const MENU_WIDTH = 224;
const ESTIMATED_MENU_HEIGHT = 228;
const MENU_Z_INDEX = 12000;
const MENU_EXIT_MS = 135;

const styles = StyleSheet.create((theme) => ({
    bar: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 6,
        paddingLeft: 10,
        paddingRight: 4,
        paddingTop: 2,
        paddingBottom: 4,
        minHeight: 30,
    },
    currentBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        minHeight: 26,
        paddingHorizontal: 6,
        marginLeft: -6,
        borderRadius: 8,
        flexShrink: 1,
        minWidth: 0,
    },
    currentLabel: {
        fontSize: 13,
        lineHeight: 18,
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    currentLabelActive: {
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    currentCount: {
        fontSize: 12,
        lineHeight: 16,
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    unifiedBar: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingLeft: 8,
        paddingRight: 4,
        height: 34,
    },
    unifiedLeading: {
        flexShrink: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
    },
    pillRow: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingLeft: 8,
        paddingRight: 8,
        paddingBottom: 4,
    },
    pill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        minHeight: 26,
        paddingLeft: 10,
        paddingRight: 2,
        borderRadius: 13,
        borderWidth: 1,
        borderColor: theme.colors.divider,
        maxWidth: '100%',
    },
    pillLabelBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        minHeight: 24,
        borderRadius: 12,
        flexShrink: 1,
        minWidth: 0,
    },
    pillClear: {
        width: 24,
        height: 24,
        borderRadius: 12,
        alignItems: 'center',
        justifyContent: 'center',
    },
    actions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 2,
        flexShrink: 0,
    },
    iconBtn: {
        width: 28,
        height: 28,
        borderRadius: 8,
        alignItems: 'center',
        justifyContent: 'center',
    },
    menuCard: {
        width: MENU_WIDTH,
        borderRadius: 18,
        padding: 6,
        gap: 2,
        backgroundColor: theme.colors.surface,
    },
    menuRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        minHeight: 40,
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderRadius: 12,
    },
    iconSlot: {
        width: 18,
        height: 18,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
    },
    rowLabel: {
        flex: 1,
        minWidth: 0,
        fontSize: 14,
        lineHeight: 19,
        color: theme.colors.text,
        ...Typography.default(),
    },
    rowLabelSelected: {
        ...Typography.default('semiBold'),
    },
    rowCount: {
        fontSize: 12,
        lineHeight: 16,
        color: theme.colors.textSecondary,
        flexShrink: 0,
        ...Typography.default(),
    },
    checkSlot: {
        width: 18,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
    },
}));

const StatusFilterIcon = React.memo(({ filter, size = 15, activeSpin = false }: {
    filter: SessionStatusFilter;
    size?: number;
    activeSpin?: boolean;
}) => {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    if (filter === 'all') {
        return <Ionicons name="filter-outline" size={size} color={theme.colors.text} />;
    }
    if (filter === 'starred') {
        return <Ionicons name="star" size={size} color={uiTones(theme).warning.fg} />;
    }
    if (filter === 'ready') {
        const dot = Math.max(8, Math.round(size * 0.6));
        return (
            <View
                style={{
                    width: dot,
                    height: dot,
                    borderRadius: dot / 2,
                    backgroundColor: colors.brand,
                }}
            />
        );
    }
    if (filter === 'attention') {
        return <Ionicons name="flag-outline" size={size} color={colors.attention} />;
    }
    const ring = Math.max(13, Math.round(size * 0.92));
    const thick = 1.75;
    return (
        <View
            {...(Platform.OS === 'web' && activeSpin ? { dataSet: { lmcRingAnim: 'spin' } } : {})}
            style={{
                width: ring,
                height: ring,
                borderRadius: ring / 2,
                borderWidth: thick,
                borderColor: theme.colors.textSecondary,
                borderTopColor: 'transparent',
                borderLeftColor: 'transparent',
            }}
        />
    );
});

const SortModeIcon = React.memo(({ mode, size = 15 }: {
    mode: SessionListSortMode;
    size?: number;
}) => {
    const { theme } = useUnistyles();
    const iconName = mode === 'recent'
        ? 'time-outline'
        : mode === 'newest'
            ? 'arrow-down-outline'
            : mode === 'oldest'
                ? 'arrow-up-outline'
                : 'reorder-three-outline';
    return <Ionicons name={iconName} size={size} color={theme.colors.text} />;
});

export interface SessionStatusFilterBarProps {
    value: SessionStatusFilter;
    counts: SessionStatusFilterCounts;
    onChange: (next: SessionStatusFilter) => void;
    sortMode?: SessionListSortMode;
    onSortChange?: (next: SessionListSortMode) => void;
    /**
     * Unified one-row toolbar: `leading` takes the left side (e.g. the Chats | Projects
     * switcher) and `extraActions` sit before the funnel and sort buttons. The active
     * filter then shows as a removable pill below the row, only while a filter is set.
     */
    leading?: React.ReactNode;
    extraActions?: React.ReactNode;
}

export const SessionStatusFilterBar = React.memo(({ value, counts, onChange, sortMode, onSortChange, leading, extraActions }: SessionStatusFilterBarProps) => {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const windowSize = useWindowDimensions();
    const lang = getCurrentLanguage();
    const copy = getSessionStatusFilterCopy(lang);
    const sortCopy = getSessionListSortCopy(lang);
    const effectiveSortMode = sortMode ?? DEFAULT_SESSION_LIST_SORT_MODE;
    const [openMenuKind, setOpenMenuKind] = React.useState<'filter' | 'sort' | null>(null);
    const [focusedIdx, setFocusedIdx] = React.useState(0);
    const [anchor, setAnchor] = React.useState<PopoverAnchorRect | null>(null);
    const [menuHeight, setMenuHeight] = React.useState(ESTIMATED_MENU_HEIGHT);
    const triggerRef = React.useRef<View>(null);
    const sortTriggerRef = React.useRef<View>(null);
    const labelBtnRef = React.useRef<View>(null);
    const menuRef = React.useRef<View>(null);
    const mountedRef = React.useRef(true);

    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const filterOpen = openMenuKind === 'filter';
    const sortOpen = openMenuKind === 'sort';
    const open = openMenuKind !== null;
    // The menu that was last open stays drawn while it fades out.
    const lastMenuKindRef = React.useRef<'filter' | 'sort'>('filter');
    if (openMenuKind) lastMenuKindRef.current = openMenuKind;
    const shownMenuKind = openMenuKind ?? lastMenuKindRef.current;
    const presence = usePopoverPresence(open, MENU_EXIT_MS);

    const close = React.useCallback(() => setOpenMenuKind(null), []);

    const toggleMenu = React.useCallback((kind: 'filter' | 'sort') => {
        if (openMenuKind === kind) {
            setOpenMenuKind(null);
            return;
        }
        const ref = kind === 'sort' ? sortTriggerRef : triggerRef;
        const node = ref.current as any;
        if (Platform.OS === 'web' && node && typeof node.getBoundingClientRect === 'function') {
            const rect = node.getBoundingClientRect();
            setAnchor({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
            setOpenMenuKind(kind);
            return;
        }
        if (node && typeof node.measureInWindow === 'function') {
            node.measureInWindow((x: number, y: number, width: number, height: number) => {
                if (!mountedRef.current) return;
                setAnchor({ left: x, top: y, right: x + width, bottom: y + height });
                setOpenMenuKind(kind);
            });
            return;
        }
        setAnchor({ left: 16, top: 80, right: 44, bottom: 108 });
        setOpenMenuKind(kind);
    }, [openMenuKind]);

    const openFilterMenu = React.useCallback(() => toggleMenu('filter'), [toggleMenu]);
    const openSortMenu = React.useCallback(() => toggleMenu('sort'), [toggleMenu]);

    React.useEffect(() => {
        if (openMenuKind === 'filter') {
            setFocusedIdx(Math.max(0, SESSION_STATUS_FILTERS.indexOf(value)));
        } else if (openMenuKind === 'sort') {
            setFocusedIdx(Math.max(0, SESSION_LIST_SORT_MODES.indexOf(effectiveSortMode)));
        }
    }, [openMenuKind, value, effectiveSortMode]);

    React.useEffect(() => {
        if (!openMenuKind || Platform.OS !== 'web' || typeof window === 'undefined') return;
        const listLen = openMenuKind === 'sort' ? SESSION_LIST_SORT_MODES.length : SESSION_STATUS_FILTERS.length;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                setOpenMenuKind(null);
                return;
            }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                const delta = e.key === 'ArrowDown' ? 1 : -1;
                setFocusedIdx((idx) => (idx + delta + listLen) % listLen);
                return;
            }
            if (e.key === 'Enter' || e.key === ' ') {
                const activeEl = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
                const menuEl = menuRef.current as unknown as HTMLElement | null;
                if (activeEl && menuEl && menuEl.contains(activeEl) && activeEl.getAttribute('role') === 'menuitem') {
                    return;
                }
                e.preventDefault();
                e.stopPropagation();
                if (openMenuKind === 'sort') {
                    const picked = SESSION_LIST_SORT_MODES[focusedIdx];
                    if (picked && onSortChange) {
                        onSortChange(picked);
                        setOpenMenuKind(null);
                    }
                } else {
                    const picked = SESSION_STATUS_FILTERS[focusedIdx];
                    if (picked) {
                        onChange(picked);
                        setOpenMenuKind(null);
                    }
                }
            }
        };
        const onPointerDown = (e: PointerEvent) => {
            const target = e.target as Node | null;
            const menuEl = menuRef.current as unknown as HTMLElement | null;
            const triggerEl = triggerRef.current as unknown as HTMLElement | null;
            const sortTriggerEl = sortTriggerRef.current as unknown as HTMLElement | null;
            const labelEl = labelBtnRef.current as unknown as HTMLElement | null;
            if (menuEl && target && menuEl.contains(target)) return;
            if (triggerEl && target && triggerEl.contains(target)) return;
            if (sortTriggerEl && target && sortTriggerEl.contains(target)) return;
            if (labelEl && target && labelEl.contains(target)) return;
            setOpenMenuKind(null);
        };
        const onResize = () => setOpenMenuKind(null);
        window.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('pointerdown', onPointerDown, true);
        window.addEventListener('resize', onResize);
        return () => {
            window.removeEventListener('keydown', onKeyDown, true);
            window.removeEventListener('pointerdown', onPointerDown, true);
            window.removeEventListener('resize', onResize);
        };
    }, [openMenuKind, focusedIdx, onChange, onSortChange]);

    const position = React.useMemo(() => {
        if (!anchor) return { left: 12, top: 80 };
        const vw = Platform.OS === 'web' && typeof window !== 'undefined' ? window.innerWidth : windowSize.width;
        const vh = Platform.OS === 'web' && typeof window !== 'undefined' ? window.innerHeight : windowSize.height;
        return computeFilterPopoverPosition(
            anchor,
            { width: MENU_WIDTH, height: menuHeight },
            { width: vw, height: vh },
        );
    }, [anchor, menuHeight, windowSize.width, windowSize.height]);

    const handleSelectFilter = React.useCallback((next: SessionStatusFilter) => {
        onChange(next);
        setOpenMenuKind(null);
    }, [onChange]);

    const handleSelectSort = React.useCallback((next: SessionListSortMode) => {
        onSortChange?.(next);
        setOpenMenuKind(null);
    }, [onSortChange]);

    const isFiltered = value !== 'all';
    // The pill keeps naming the filter it is clearing until it has folded away.
    const lastFilterRef = React.useRef(value);
    if (isFiltered) lastFilterRef.current = value;
    const pillFilter = lastFilterRef.current;
    const isCustomSort = effectiveSortMode !== DEFAULT_SESSION_LIST_SORT_MODE;
    const currentLabel = getSessionStatusFilterLabel(value, copy);
    const currentSortLabel = getSessionListSortLabel(effectiveSortMode, sortCopy);
    const sortTooltipText = isCustomSort
        ? sortCopy.sortActiveTooltip(currentSortLabel)
        : sortCopy.sortTooltip;

    const opensDown = !anchor || position.top >= anchor.top;
    const menuMotion = popoverMotionDataSet(presence.phase, opensDown ? 'top-right' : 'bottom-right', opensDown ? 'down' : 'up');

    const menuContent = shownMenuKind === 'sort' ? (
        <View
            ref={menuRef}
            testID="session-list-sort-menu"
            {...menuMotion}
            accessibilityRole="menu"
            onLayout={(e) => {
                const h = Math.round(e.nativeEvent.layout.height);
                if (h > 40 && Math.abs(h - menuHeight) >= 2) setMenuHeight(h);
            }}
            style={[
                styles.menuCard,
                lmcSurfaceBorder(theme),
                lmcElevation(theme, 3),
                {
                    position: Platform.OS === 'web' ? ('fixed' as any) : 'absolute',
                    left: position.left,
                    top: position.top,
                    zIndex: MENU_Z_INDEX,
                },
            ]}
        >
            {SESSION_LIST_SORT_MODES.map((option, idx) => {
                const selected = option === effectiveSortMode;
                const focused = Platform.OS === 'web' && idx === focusedIdx;
                const label = getSessionListSortLabel(option, sortCopy);
                return (
                    <Pressable
                        key={option}
                        testID={`session-list-sort-option-${option}`}
                        accessibilityRole="menuitem"
                        accessibilityState={{ selected }}
                        accessibilityLabel={label}
                        onPress={() => handleSelectSort(option)}
                        onFocus={Platform.OS === 'web' ? () => setFocusedIdx(idx) : undefined}
                        style={({ pressed }) => [
                            styles.menuRow,
                            (selected || focused) && { backgroundColor: colors.subtle },
                            Platform.OS !== 'web' && pressed && { backgroundColor: theme.colors.surfacePressed },
                        ]}
                    >
                        <View style={styles.iconSlot}>
                            <SortModeIcon mode={option} size={15} />
                        </View>
                        <Text
                            numberOfLines={1}
                            style={[styles.rowLabel, selected && styles.rowLabelSelected]}
                        >
                            {label}
                        </Text>
                        {option === 'manual' && (
                            <Text style={styles.rowCount}>{sortCopy.manualTag}</Text>
                        )}
                        <View style={styles.checkSlot}>
                            {selected && (
                                <Ionicons name="checkmark" size={16} color={theme.colors.text} />
                            )}
                        </View>
                    </Pressable>
                );
            })}
        </View>
    ) : (
        <View
            ref={menuRef}
            testID="session-status-filter-menu"
            {...menuMotion}
            accessibilityRole="menu"
            onLayout={(e) => {
                const h = Math.round(e.nativeEvent.layout.height);
                if (h > 40 && Math.abs(h - menuHeight) >= 2) setMenuHeight(h);
            }}
            style={[
                styles.menuCard,
                lmcSurfaceBorder(theme),
                lmcElevation(theme, 3),
                {
                    position: Platform.OS === 'web' ? ('fixed' as any) : 'absolute',
                    left: position.left,
                    top: position.top,
                    zIndex: MENU_Z_INDEX,
                },
            ]}
        >
            {SESSION_STATUS_FILTERS.map((option, idx) => {
                const selected = option === value;
                const focused = Platform.OS === 'web' && idx === focusedIdx;
                const label = getSessionStatusFilterLabel(option, copy);
                const count = counts[option];
                return (
                    <Pressable
                        key={option}
                        testID={`session-status-filter-option-${option}`}
                        accessibilityRole="menuitem"
                        accessibilityState={{ selected }}
                        accessibilityLabel={label}
                        onPress={() => handleSelectFilter(option)}
                        onFocus={Platform.OS === 'web' ? () => setFocusedIdx(idx) : undefined}
                        style={({ pressed }) => [
                            styles.menuRow,
                            (selected || focused) && { backgroundColor: colors.subtle },
                            Platform.OS !== 'web' && pressed && { backgroundColor: theme.colors.surfacePressed },
                        ]}
                    >
                        <View style={styles.iconSlot}>
                            <StatusFilterIcon
                                filter={option}
                                size={15}
                                activeSpin={option === 'working' && count > 0}
                            />
                        </View>
                        <Text
                            numberOfLines={1}
                            style={[styles.rowLabel, selected && styles.rowLabelSelected]}
                        >
                            {label}
                        </Text>
                        {option !== 'all' && count > 0 && (
                            <Text style={styles.rowCount}>{count}</Text>
                        )}
                        <View style={styles.checkSlot}>
                            {selected && (
                                <Ionicons name="checkmark" size={16} color={theme.colors.text} />
                            )}
                        </View>
                    </Pressable>
                );
            })}
        </View>
    );

    let webPortal: React.ReactPortal | null = null;
    if (presence.mounted && Platform.OS === 'web' && typeof document !== 'undefined' && document.body) {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { createPortal } = require('react-dom') as typeof import('react-dom');
        webPortal = createPortal(menuContent, document.body);
    }

    const filterTrigger = (
        <View ref={triggerRef} collapsable={false}>
            <Pressable
                testID="session-status-filter-trigger"
                accessibilityRole="button"
                accessibilityState={{ expanded: filterOpen }}
                accessibilityLabel={copy.filterTooltip}
                tooltip={copy.filterTooltip}
                onPress={openFilterMenu}
                style={({ pressed }) => [
                    styles.iconBtn,
                    (filterOpen || isFiltered) && { backgroundColor: colors.brandSoft },
                    pressed && { opacity: 0.7 },
                ]}
            >
                <Ionicons
                    name={isFiltered ? 'funnel' : 'funnel-outline'}
                    size={15}
                    color={isFiltered || filterOpen ? colors.brandInk : theme.colors.textSecondary}
                />
            </Pressable>
        </View>
    );
    const sortTrigger = onSortChange ? (
            <View ref={sortTriggerRef} collapsable={false}>
                <Pressable
                    testID="session-list-sort-trigger"
                    accessibilityRole="button"
                    accessibilityState={{ expanded: sortOpen }}
                    accessibilityLabel={sortTooltipText}
                    tooltip={sortTooltipText}
                    onPress={openSortMenu}
                    style={({ pressed }) => [
                        styles.iconBtn,
                        (sortOpen || isCustomSort) && { backgroundColor: colors.brandSoft },
                        pressed && { opacity: 0.7 },
                    ]}
                >
                    <Ionicons
                        name={isCustomSort ? 'swap-vertical' : 'swap-vertical-outline'}
                        size={15}
                        color={isCustomSort || sortOpen ? colors.brandInk : theme.colors.textSecondary}
                    />
                </Pressable>
            </View>
    ) : null;
    const menuLayer = (
        <>
        {Platform.OS === 'web' ? webPortal : (
            <RNModal
                visible={open}
                transparent
                animationType="fade"
                onRequestClose={close}
            >
                <View style={{ flex: 1 }}>
                    <Pressable
                        interaction="none"
                        accessibilityRole="button"
                        accessibilityLabel={sortOpen ? sortCopy.closeMenu : copy.closeMenu}
                        onPress={close}
                        style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }}
                    />
                    {menuContent}
                </View>
            </RNModal>
        )}
        </>
    );

    if (leading !== undefined) {
        return (
            <View testID="session-list-toolbar">
                <View style={styles.unifiedBar} testID="session-status-filter-bar">
                    <View style={styles.unifiedLeading}>{leading}</View>
                    <View style={{ flex: 1 }} />
                    <View style={styles.actions}>
                        {extraActions}
                        {filterTrigger}
                        {sortTrigger}
                    </View>
                </View>
                <SmoothCollapsible expanded={isFiltered} unmountWhenCollapsed>
                    <View style={styles.pillRow} testID="session-status-filter-pill">
                        <View style={[styles.pill, { backgroundColor: colors.subtle }]}>
                            <View ref={labelBtnRef} collapsable={false} style={{ flexShrink: 1, minWidth: 0 }}>
                                <Pressable
                                    testID="session-status-filter-label"
                                    accessibilityRole="button"
                                    accessibilityState={{ expanded: filterOpen }}
                                    accessibilityLabel={copy.filterTooltip}
                                    onPress={openFilterMenu}
                                    style={({ pressed }) => [styles.pillLabelBtn, Platform.OS !== 'web' && pressed && { opacity: 0.7 }]}
                                >
                                    <StatusFilterIcon filter={pillFilter} size={13} activeSpin={pillFilter === 'working' && counts.working > 0} />
                                    <Text numberOfLines={1} style={[styles.currentLabel, styles.currentLabelActive]}>{getSessionStatusFilterLabel(pillFilter, copy)}</Text>
                                    <Text style={styles.currentCount}>{counts[pillFilter]}</Text>
                                </Pressable>
                            </View>
                            <Pressable
                                testID="session-status-filter-clear"
                                accessibilityRole="button"
                                accessibilityLabel={copy.clearFilter}
                                tooltip={copy.clearFilter}
                                onPress={() => onChange('all')}
                                style={({ pressed }) => [styles.pillClear, pressed && { opacity: 0.65 }]}
                            >
                                <Ionicons name="close" size={14} color={theme.colors.textSecondary} />
                            </Pressable>
                        </View>
                    </View>
                </SmoothCollapsible>
                {menuLayer}
            </View>
        );
    }

    return (
        <View style={styles.bar} testID="session-status-filter-bar">
            <View ref={labelBtnRef} collapsable={false} style={{ flexShrink: 1, minWidth: 0 }}>
                <Pressable
                    testID="session-status-filter-label"
                    accessibilityRole="button"
                    accessibilityState={{ expanded: filterOpen }}
                    accessibilityLabel={copy.filterTooltip}
                    onPress={openFilterMenu}
                    style={({ pressed }) => [
                        styles.currentBtn,
                        Platform.OS !== 'web' && pressed && { opacity: 0.7 },
                    ]}
                >
                    {isFiltered && (
                        <StatusFilterIcon
                            filter={value}
                            size={13}
                            activeSpin={value === 'working' && counts.working > 0}
                        />
                    )}
                    <Text
                        numberOfLines={1}
                        style={[styles.currentLabel, isFiltered && styles.currentLabelActive]}
                    >
                        {currentLabel}
                    </Text>
                    {isFiltered && (
                        <Text style={styles.currentCount}>{counts[value]}</Text>
                    )}
                </Pressable>
            </View>

            <View style={styles.actions}>
                {isFiltered && (
                    <Pressable
                        testID="session-status-filter-clear"
                        accessibilityRole="button"
                        accessibilityLabel={copy.clearFilter}
                        tooltip={copy.clearFilter}
                        onPress={() => onChange('all')}
                        style={({ pressed }) => [
                            styles.iconBtn,
                            pressed && { opacity: 0.65 },
                        ]}
                    >
                        <Ionicons name="close-circle" size={15} color={colors.tertiary} />
                    </Pressable>
                )}
                {filterTrigger}
                {sortTrigger}
            </View>

            {menuLayer}
        </View>
    );
});
