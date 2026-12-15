import * as React from 'react';
import { Modal as RNModal, Platform, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { YulorIcon } from './YulorIcon';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { lmcElevation, lmcSurfaceBorder } from './elevation';
import { lmcColors } from './lmcColors';
import {
    popoverBackdropDataSet,
    popoverMotionDataSet,
    usePopoverPresence,
} from './PopoverPresence';

export type MobileToolboxDotTone = 'none' | 'active' | 'handoff';
export type MobileToolboxToolId = 'search' | 'preview' | 'terminal' | 'browser' | 'viewMode' | 'files' | 'marketplace';
export type MobileToolboxToolStatus = 'idle' | 'active' | 'handoff';

export interface MobileToolboxStateInput {
    inChatSearchOpen: boolean;
    isSharedRestricted: boolean;
    previewActive: boolean;
    terminalActive: boolean;
    terminalAwaitingHandoff: boolean;
    browserActive: boolean;
    browserAwaitingHandoff: boolean;
    canShowSidebar: boolean;
    zenMode?: boolean;
    filesActive: boolean;
    isConciseView?: boolean;
    /** Show the isolated-browser entry proactively (desktop-class windows); otherwise it only appears while active or awaiting handoff. */
    includeDesktopBrowser?: boolean;
}

export interface MobileHeaderToolboxProps extends MobileToolboxStateInput {
    onToggleInChatSearch: () => void;
    onOpenPreview: () => void;
    onOpenTerminal: () => void;
    onOpenBrowser: () => void;
    onToggleFiles: () => void;
    onToggleViewMode?: () => void;
    viewModeLabel?: string;
    onOpenMarketplace?: () => void;
}

export interface MobileToolboxToolItem {
    id: MobileToolboxToolId;
    icon: keyof typeof Ionicons.glyphMap;
    label: string;
    status: MobileToolboxToolStatus;
    testID: string;
    onPress: () => void;
}

export const HANDOFF_AMBER = '#D97706';

/** Isolated browser is a desktop-first tool: on phones list it only while it is live or needs the user. */
function isBrowserToolVisible(state: Pick<MobileToolboxStateInput, 'browserActive' | 'browserAwaitingHandoff' | 'includeDesktopBrowser'>): boolean {
    return state.browserAwaitingHandoff || state.browserActive || state.includeDesktopBrowser === true;
}

export function resolveMobileToolboxDotTone(state: MobileToolboxStateInput): MobileToolboxDotTone {
    const allowWorkbench = !state.isSharedRestricted;
    const browserVisible = isBrowserToolVisible(state);
    if (allowWorkbench && (state.terminalAwaitingHandoff || (browserVisible && state.browserAwaitingHandoff))) {
        return 'handoff';
    }
    if (
        state.inChatSearchOpen
        || (allowWorkbench && (state.previewActive || state.terminalActive || (browserVisible && state.browserActive)))
        || (state.canShowSidebar && state.filesActive)
    ) {
        return 'active';
    }
    return 'none';
}

export function buildMobileToolboxItems(props: MobileHeaderToolboxProps): MobileToolboxToolItem[] {
    const items: MobileToolboxToolItem[] = [
        {
            id: 'search',
            icon: 'search-outline',
            label: t('lmc.workspace.searchInChat'),
            status: props.inChatSearchOpen ? 'active' : 'idle',
            testID: 'mobile-toolbox-item-search',
            onPress: props.onToggleInChatSearch,
        },
    ];

    if (!props.isSharedRestricted) {
        items.push(
            {
                id: 'preview',
                icon: 'globe-outline',
                label: t('lmc.workspace.previewPaneTitle'),
                status: props.previewActive ? 'active' : 'idle',
                testID: 'mobile-toolbox-item-preview',
                onPress: props.onOpenPreview,
            },
            {
                id: 'terminal',
                icon: 'terminal-outline',
                label: t('lmc.workspace.terminalPaneTitle'),
                status: props.terminalAwaitingHandoff
                    ? 'handoff'
                    : props.terminalActive
                        ? 'active'
                        : 'idle',
                testID: 'mobile-toolbox-item-terminal',
                onPress: props.onOpenTerminal,
            },
        );
        if (isBrowserToolVisible(props)) {
            items.push({
                id: 'browser',
                icon: 'browsers-outline',
                label: t('lmc.workspace.browserPaneTitle'),
                status: props.browserAwaitingHandoff
                    ? 'handoff'
                    : props.browserActive
                        ? 'active'
                        : 'idle',
                testID: 'mobile-toolbox-item-browser',
                onPress: props.onOpenBrowser,
            });
        }
    }

    if (props.onToggleViewMode && props.viewModeLabel) {
        items.push({
            id: 'viewMode',
            icon: props.isConciseView ? 'sparkles-outline' : 'eye-outline',
            label: props.viewModeLabel,
            status: props.isConciseView ? 'active' : 'idle',
            testID: 'mobile-toolbox-item-view-mode',
            onPress: props.onToggleViewMode,
        });
    }

    if (props.canShowSidebar) {
        items.push({
            id: 'files',
            icon: 'folder-outline',
            label: t('lmc.common.resources'),
            status: props.filesActive ? 'active' : 'idle',
            testID: 'mobile-toolbox-item-files',
            onPress: props.onToggleFiles,
        });
    }

    if (props.onOpenMarketplace) {
        items.push({
            id: 'marketplace',
            icon: 'storefront-outline',
            label: t('lmc.settings.marketplace'),
            status: 'idle',
            testID: 'mobile-toolbox-item-marketplace',
            onPress: props.onOpenMarketplace,
        });
    }

    return items;
}

type AnchorRect = {
    x: number;
    y: number;
    width: number;
    height: number;
};

const MENU_MAX_WIDTH = 236;
const MENU_ITEM_HEIGHT = 42;
const MENU_MARGIN = 12;

export const MobileHeaderToolbox = React.memo(function MobileHeaderToolbox(props: MobileHeaderToolboxProps) {
    const { theme } = useUnistyles();
    const { width: windowWidth, height: windowHeight } = useWindowDimensions();
    const buttonRef = React.useRef<View>(null);
    const [anchor, setAnchor] = React.useState<AnchorRect | null>(null);
    const open = anchor !== null;
    const presence = usePopoverPresence(open, 145);
    const lastAnchorRef = React.useRef<AnchorRect | null>(null);
    if (anchor) {
        lastAnchorRef.current = anchor;
    }
    const effectiveAnchor = anchor ?? lastAnchorRef.current;

    const dotTone = resolveMobileToolboxDotTone(props);
    const items = buildMobileToolboxItems(props);

    const close = React.useCallback(() => {
        setAnchor(null);
    }, []);

    const handleOpen = React.useCallback(() => {
        if (open) {
            setAnchor(null);
            return;
        }
        const fallbackAnchor: AnchorRect = {
            x: Math.max(MENU_MARGIN, windowWidth - 96),
            y: 48,
            width: 36,
            height: 36,
        };
        if (buttonRef.current && typeof buttonRef.current.measureInWindow === 'function') {
            buttonRef.current.measureInWindow((x, y, width, height) => {
                if (Number.isFinite(x) && Number.isFinite(y) && width > 0 && height > 0) {
                    setAnchor({ x, y, width, height });
                } else {
                    setAnchor(fallbackAnchor);
                }
            });
        } else {
            setAnchor(fallbackAnchor);
        }
    }, [open, windowWidth]);

    React.useEffect(() => {
        if (Platform.OS !== 'web' || typeof window === 'undefined' || !open) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                close();
            }
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [open, close]);

    const menuWidth = Math.min(MENU_MAX_WIDTH, Math.max(180, windowWidth - MENU_MARGIN * 2));
    const position = React.useMemo(() => {
        if (!effectiveAnchor) return null;
        const estimatedHeight = items.length * MENU_ITEM_HEIGHT + 12;
        const leftBase = effectiveAnchor.x + effectiveAnchor.width - menuWidth;
        let topBase = effectiveAnchor.y + effectiveAnchor.height + 8;
        if (topBase + estimatedHeight > windowHeight - MENU_MARGIN) {
            topBase = effectiveAnchor.y - estimatedHeight - 8;
        }
        return {
            left: Math.max(MENU_MARGIN, Math.min(windowWidth - menuWidth - MENU_MARGIN, leftBase)),
            top: Math.max(MENU_MARGIN, Math.min(windowHeight - estimatedHeight - MENU_MARGIN, topBase)),
        };
    }, [effectiveAnchor, items.length, menuWidth, windowHeight, windowWidth]);

    const tooltip = t('lmc.workspace.toolboxButton');
    const iconColor = dotTone === 'handoff'
        ? HANDOFF_AMBER
        : dotTone === 'active'
            ? theme.colors.radio.active
            : theme.colors.header.tint;

    const dotColor = dotTone === 'handoff' ? HANDOFF_AMBER : theme.colors.radio.active;

    return (
        <>
            <Pressable
                ref={buttonRef}
                testID="session-mobile-toolbox-button"
                accessibilityRole="button"
                accessibilityLabel={tooltip}
                accessibilityState={{ expanded: open }}
                {...(Platform.OS === 'web' ? ({ title: tooltip } as any) : {})}
                onPress={handleOpen}
                style={({ pressed }) => [
                    styles.headerButton,
                    { opacity: pressed ? 0.55 : 1 },
                ]}
            >
                <YulorIcon name="layout-grid" size={18} color={iconColor} strokeWidth={1.75} />
                {dotTone !== 'none' && (
                    <View
                        testID="session-mobile-toolbox-dot"
                        pointerEvents="none"
                        style={[
                            styles.cornerDot,
                            {
                                backgroundColor: dotColor,
                                borderColor: theme.colors.surface,
                            },
                        ]}
                    />
                )}
            </Pressable>

            {presence.mounted && position && (
                <RNModal
                    animationType={Platform.OS === 'web' ? 'none' : 'fade'}
                    onRequestClose={close}
                    transparent
                    visible={presence.mounted}
                >
                    <View
                        pointerEvents={presence.phase === 'closing' ? 'none' : 'auto'}
                        style={styles.modalRoot}
                    >
                        <View
                            {...popoverBackdropDataSet(presence.phase)}
                            style={styles.backdrop}
                        >
                            <Pressable
                                interaction="none"
                                testID="mobile-toolbox-backdrop"
                                accessibilityRole="button"
                                accessibilityLabel={t('common.cancel')}
                                onPress={close}
                                style={[
                                    styles.backdrop,
                                    { backgroundColor: theme.dark ? 'rgba(0, 0, 0, 0.28)' : 'rgba(0, 0, 0, 0.12)' },
                                ]}
                            />
                        </View>
                        <View
                            testID="mobile-toolbox-popover"
                            {...popoverMotionDataSet(presence.phase, 'top-right', 'down')}
                            style={[
                                styles.menuContainer,
                                {
                                    width: menuWidth,
                                    left: position.left,
                                    top: position.top,
                                },
                            ]}
                        >
                            <View
                                style={[
                                    styles.card,
                                    { backgroundColor: theme.colors.surface, borderRadius: 18 },
                                    lmcSurfaceBorder(theme),
                                    lmcElevation(theme, 3),
                                ]}
                            >
                                {items.map((item) => {
                                    const itemColor = item.status === 'handoff'
                                        ? HANDOFF_AMBER
                                        : item.status === 'active'
                                            ? theme.colors.radio.active
                                            : theme.colors.text;
                                    const statusLabel = item.status === 'handoff'
                                        ? t('lmc.workspace.toolboxStatusHandoff')
                                        : item.status === 'active'
                                            ? t('lmc.workspace.toolboxStatusActive')
                                            : null;
                                    const pillBg = item.status === 'handoff'
                                        ? (theme.dark ? 'rgba(217, 119, 6, 0.22)' : 'rgba(217, 119, 6, 0.12)')
                                        : lmcColors(theme).brandSoft;
                                    const pillFg = item.status === 'handoff'
                                        ? (theme.dark ? '#FBBF24' : HANDOFF_AMBER)
                                        : theme.colors.radio.active;

                                    return (
                                        <Pressable
                                            key={item.id}
                                            testID={item.testID}
                                            accessibilityRole="button"
                                            accessibilityLabel={statusLabel ? `${item.label} (${statusLabel})` : item.label}
                                            accessibilityState={{ selected: item.status !== 'idle' }}
                                            onPress={() => {
                                                close();
                                                item.onPress();
                                            }}
                                            style={({ pressed }) => [
                                                styles.menuItem,
                                                Platform.OS !== 'web' && pressed && styles.menuItemPressed,
                                            ]}
                                        >
                                            <Ionicons name={item.icon} size={18} color={itemColor} />
                                            <Text numberOfLines={1} style={[styles.menuItemLabel, { color: theme.colors.text }]}>
                                                {item.label}
                                            </Text>
                                            {statusLabel && (
                                                <View style={[styles.statusPill, { backgroundColor: pillBg }]}>
                                                    <View
                                                        style={[
                                                            styles.statusPillDot,
                                                            { backgroundColor: pillFg },
                                                        ]}
                                                    />
                                                    <Text style={[styles.statusPillText, { color: pillFg }]}>
                                                        {statusLabel}
                                                    </Text>
                                                </View>
                                            )}
                                        </Pressable>
                                    );
                                })}
                            </View>
                        </View>
                    </View>
                </RNModal>
            )}
        </>
    );
});

const styles = StyleSheet.create((theme) => ({
    headerButton: {
        width: 36,
        height: 36,
        borderRadius: 10,
        backgroundColor: 'transparent',
        alignItems: 'center',
        justifyContent: 'center',
        position: 'relative',
    },
    cornerDot: {
        position: 'absolute',
        top: 6,
        right: 6,
        width: 7,
        height: 7,
        borderRadius: 3.5,
        borderWidth: 1.5,
    },
    modalRoot: {
        flex: 1,
    },
    backdrop: {
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
    },
    menuContainer: {
        position: 'absolute',
    },
    card: {
        borderRadius: 16,
        padding: 6,
    },
    menuItem: {
        minHeight: 40,
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 10,
        borderRadius: 10,
        gap: 10,
    },
    menuItemPressed: {
        backgroundColor: theme.colors.surfacePressed,
    },
    menuItemLabel: {
        flex: 1,
        minWidth: 0,
        fontSize: 14,
        lineHeight: 20,
        ...Typography.default(),
    },
    statusPill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: 999,
        flexShrink: 0,
    },
    statusPillDot: {
        width: 5,
        height: 5,
        borderRadius: 2.5,
    },
    statusPillText: {
        fontSize: 11,
        lineHeight: 15,
        ...Typography.default('semiBold'),
    },
}));
