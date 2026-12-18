import { accountMe } from '@/sync/apiAccounts';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { uiTones } from '@/components/ui/tokens';
import { openResourceSharing, openSessionProjectAssign, removeSessionFromPinnedProject } from '@/components/lmc/lazyDialogs';
import { matchSessionToPinnedProject, pinnedProjectDraftFromSession } from '@/sync/pinnedProjects';
import { canViewFullTechnicalDetails } from '@/utils/lmc/technicalViewer';
import { Text } from '@/components/StyledText';
import * as React from 'react';
import { ScrollView, Modal as RNModal, Platform, View, useWindowDimensions } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { lmcElevation, lmcSurfaceBorder } from './lmc/elevation';
import { Ionicons } from '@expo/vector-icons';
import { Typography } from '@/constants/Typography';
import { useSessionQuickActions, SessionActionItem } from '@/hooks/useSessionQuickActions';
import { useSession, useSetting } from '@/sync/storage';
import {
    formatShortcutChord,
    getPreferredShortcutModifier,
    matchesShortcutChord,
    SESSION_ACTION_SHORTCUTS,
} from '@/keyboard/shortcuts';
import { MobileGlassSurface } from './MobileGlass';
import { AnimatedPopup, LocalBlurHalo } from './AnimatedOverlay';
import {
    popoverBackdropDataSet,
    popoverMotionDataSet,
    usePopoverPresence,
} from './lmc/PopoverPresence';
import { isSecondaryPressEvent } from '@/utils/pointerEvents';
import { t } from '@/text';
import { HANDOFF_AMBER, type MobileToolboxToolItem } from './lmc/MobileHeaderToolbox';
import { lmcColors } from './lmc/lmcColors';

export type SessionActionsAnchor =
    | {
        type: 'point';
        x: number;
        y: number;
    }
    | {
        type: 'rect';
        x: number;
        y: number;
        width: number;
        height: number;
    };

interface SessionActionsPopoverProps {
    anchor: SessionActionsAnchor | null;
    onAfterArchive?: () => void;
    onAfterDelete?: () => void;
    onClose: () => void;
    sessionId: string;
    visible: boolean;
    /** Workbench tools shown above the session actions (phone header: one unified menu). */
    toolboxItems?: MobileToolboxToolItem[];
}


const WEB_MENU_WIDTH = 288;
const WEB_MENU_ITEM_HEIGHT = 48;
const WEB_MENU_MARGIN = 12;
const TOOLBOX_DIVIDER_HEIGHT = 13;

const stylesheet = StyleSheet.create((theme) => ({
    backdrop: {
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        overflow: 'hidden',
    },
    backdropScrim: {
        ...StyleSheet.absoluteFillObject,
        backgroundColor: 'rgba(0, 0, 0, 0.10)',
    },
    webBackdrop: {
        backgroundColor: theme.dark ? 'rgba(0, 0, 0, 0.34)' : 'rgba(0, 0, 0, 0.12)',
    },
    // Same language as the account menu: a padded card whose rows are their own
    // rounded targets, rather than full-bleed rows split by rules.
    card: {
        borderRadius: 16,
        padding: 6,
        backgroundColor: Platform.select({
            web: theme.colors.surface,
            ios: theme.colors.glass.overlay,
            android: theme.colors.glass.backgroundStrong,
            default: theme.colors.surface,
        }),
        ...lmcSurfaceBorder(theme),
        ...lmcElevation(theme, 3),
    },
    handle: {
        width: 40,
        height: 4,
        borderRadius: 999,
        marginTop: 10,
        marginBottom: 8,
        alignSelf: 'center',
    },
    menuItem: {
        minHeight: 38,
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 10,
        borderRadius: 12,
        gap: 10,
    },
    menuItemPressed: {
        backgroundColor: theme.colors.surfacePressed,
    },
    menuItemDivider: {
        borderBottomWidth: 0,
    },
    menuItemLabel: {
        flex: 1,
        fontSize: 14,
        lineHeight: 20,
        ...Typography.default(),
    },
    menuItemShortcut: {
        flexShrink: 0,
        color: theme.colors.textSecondary,
        fontSize: 12,
        lineHeight: 18,
        ...Typography.default('semiBold'),
    },
    nativeContainer: {
        flex: 1,
        justifyContent: 'flex-end',
    },
    nativeSheet: {
        borderTopLeftRadius: 20,
        borderTopRightRadius: 20,
        overflow: 'hidden',
    },
    toolboxDivider: {
        height: 1,
        marginVertical: 6,
        marginHorizontal: 6,
        backgroundColor: theme.colors.divider,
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
    webContainer: {
        flex: 1,
    },
    webMenu: {
        position: 'absolute',
        width: WEB_MENU_WIDTH,
    },
}));

export function SessionActionsPopover({
    anchor,
    onAfterArchive,
    onAfterDelete,
    onClose,
    sessionId,
    visible,
    toolboxItems,
}: SessionActionsPopoverProps) {
    const styles = stylesheet;
    // Read colors while hidden so opening the menu never uses a stale theme.
    const { theme } = useUnistyles();
    const colors = theme.colors;
    const dark = theme.dark;
    const brandSoft = lmcColors(theme).brandSoft;
    const safeArea = useSafeAreaInsets();
    const { height: windowHeight, width: windowWidth } = useWindowDimensions();
    const session = useSession(sessionId);
    const [sharingAvailable, setSharingAvailable] = React.useState(false);
    React.useEffect(() => {
        let active = true;
        setSharingAvailable(false);
        if (visible && session && !session.shared) void accountMe().then(me => {
            if (active) setSharingAvailable(me.capabilities.sessionSharing);
        }).catch(() => {});
        return () => { active = false; };
    }, [visible, sessionId, session?.shared]);
    const pinnedProjects = useSetting('pinnedProjects');
    const sessionProjectOverrides = useSetting('sessionProjectOverrides');
    const allowHostProjects = canViewFullTechnicalDetails(useCurrentLmcAccount());
    // Pinned-project actions: shown once a project exists, or when this session has a folder to pin.
    const currentProject = session && pinnedProjects?.length
        ? matchSessionToPinnedProject(session, pinnedProjects, sessionProjectOverrides)
        : null;
    const projectActionsAvailable = Boolean(session && !session.shared && ((pinnedProjects?.length ?? 0) > 0 || pinnedProjectDraftFromSession(session, { allowHost: allowHostProjects })));
    const projectRowCount = projectActionsAvailable ? (currentProject ? 2 : 1) : 0;
    const { actionItems: actions } = useSessionQuickActions(session!, {
        onAfterArchive,
        onAfterDelete,
    });
    const preferredModifier = React.useMemo(() => getPreferredShortcutModifier(
        typeof navigator === 'undefined' ? undefined : navigator
    ), []);

    const isOpen = Boolean(visible && anchor && session);
    const presence = usePopoverPresence(isOpen, 145);
    const lastAnchorRef = React.useRef<SessionActionsAnchor | null>(null);
    if (anchor) {
        lastAnchorRef.current = anchor;
    }
    const effectiveAnchor = anchor ?? lastAnchorRef.current;

    const position = React.useMemo(() => {
        if (!effectiveAnchor) {
            return null;
        }

        const toolboxCount = toolboxItems?.length ?? 0;
        const estimatedHeight = (actions.length + (session?.shared ? 0 : 1) + (sharingAvailable ? 1 : 0) + projectRowCount + toolboxCount) * WEB_MENU_ITEM_HEIGHT
            + (toolboxCount > 0 ? TOOLBOX_DIVIDER_HEIGHT : 0);
        const leftBase = effectiveAnchor.type === 'point'
            ? effectiveAnchor.x
            : effectiveAnchor.x + effectiveAnchor.width - WEB_MENU_WIDTH;

        let topBase = effectiveAnchor.type === 'point'
            ? effectiveAnchor.y
            : effectiveAnchor.y + effectiveAnchor.height + 8;

        let openedUp = false;
        if (effectiveAnchor.type === 'rect' && topBase + estimatedHeight > windowHeight - WEB_MENU_MARGIN) {
            topBase = effectiveAnchor.y - estimatedHeight - 8;
            openedUp = true;
        }

        return {
            left: Math.max(WEB_MENU_MARGIN, Math.min(windowWidth - WEB_MENU_WIDTH - WEB_MENU_MARGIN, leftBase)),
            top: Math.max(WEB_MENU_MARGIN, Math.min(windowHeight - estimatedHeight - WEB_MENU_MARGIN, topBase)),
            openedUp,
            alignRight: effectiveAnchor.type === 'rect',
        };
    }, [actions.length, sharingAvailable, projectRowCount, session?.shared, toolboxItems?.length, effectiveAnchor, windowHeight, windowWidth]);

    const handleActionPress = React.useCallback((action: SessionActionItem) => {
        if (action.disabled) return;
        onClose();
        action.onPress();
    }, [onClose]);

    // When a menu opens mid-gesture on touch (stationary long-press) or before
    // pointerup on secondary click, lifting the finger dispatches a trailing
    // synthetic click onto the newly portaled modal. Ignore pointer presses
    // until a fresh pointerdown/touchstart/mousedown/keydown occurs after open.
    const armedSinceOpenRef = React.useRef(true);
    React.useLayoutEffect(() => {
        if (Platform.OS !== 'web' || typeof window === 'undefined' || !visible) {
            armedSinceOpenRef.current = true;
            return;
        }
        armedSinceOpenRef.current = false;
        const openedAt = Date.now();
        let sawPointerOrTouch = false;
        const onPointerOrTouch = (event: Event) => {
            if (isSecondaryPressEvent(event)) return;
            sawPointerOrTouch = true;
            armedSinceOpenRef.current = true;
        };
        const onMouseDown = (event: MouseEvent) => {
            if (isSecondaryPressEvent(event)) return;
            if (typeof window.PointerEvent === 'function' && !sawPointerOrTouch && Date.now() - openedAt < 500) {
                return;
            }
            armedSinceOpenRef.current = true;
        };
        const onKeyDown = () => {
            armedSinceOpenRef.current = true;
        };
        window.addEventListener('pointerdown', onPointerOrTouch, true);
        window.addEventListener('touchstart', onPointerOrTouch, true);
        window.addEventListener('mousedown', onMouseDown, true);
        window.addEventListener('keydown', onKeyDown, true);
        return () => {
            window.removeEventListener('pointerdown', onPointerOrTouch, true);
            window.removeEventListener('touchstart', onPointerOrTouch, true);
            window.removeEventListener('mousedown', onMouseDown, true);
            window.removeEventListener('keydown', onKeyDown, true);
        };
    }, [visible]);

    const runWhenArmed = React.useCallback((fn: () => void) => {
        if (Platform.OS === 'web' && !armedSinceOpenRef.current) {
            return;
        }
        fn();
    }, []);

    React.useEffect(() => {
        if (Platform.OS !== 'web' || typeof window === 'undefined' || !visible || !anchor || !session) {
            return;
        }

        const handleKeyDown = (event: KeyboardEvent) => {
            const action = actions.find((candidate) => matchesShortcutChord(
                event,
                preferredModifier,
                SESSION_ACTION_SHORTCUTS[candidate.id],
            ));
            if (!action) {
                return;
            }

            event.preventDefault();
            event.stopPropagation();
            handleActionPress(action);
        };

        window.addEventListener('keydown', handleKeyDown, true);
        return () => window.removeEventListener('keydown', handleKeyDown, true);
    }, [actions, anchor, handleActionPress, preferredModifier, session, visible]);

    if (!presence.mounted || !effectiveAnchor || !session) {
        return null;
    }

    const actionItems = actions.map((action, index) => {
        const isLast = index === actions.length - 1;
        const color = action.destructive ? colors.status.error : colors.text;
        const shortcutLabel = formatShortcutChord(
            preferredModifier,
            SESSION_ACTION_SHORTCUTS[action.id],
        );

        return (
            <Pressable
                key={action.id}
                accessibilityRole="button"
                disabled={action.disabled}
                accessibilityState={{ disabled: !!action.disabled }}
                onPress={() => runWhenArmed(() => handleActionPress(action))}
                style={({ pressed }) => [
                    styles.menuItem,
                    action.disabled && { opacity: 0.5 },
                    !isLast && styles.menuItemDivider,
                    Platform.OS !== 'web' && pressed && styles.menuItemPressed,
                ]}
            >
                <Ionicons
                    color={color}
                    name={action.icon as keyof typeof Ionicons.glyphMap}
                    size={18}
                />
                <Text numberOfLines={1} style={[styles.menuItemLabel, { color }]}>
                    {action.label}
                </Text>
                {Platform.OS === 'web' && (
                    <Text style={styles.menuItemShortcut}>{shortcutLabel}</Text>
                )}
            </Pressable>
        );
    });

    if (sharingAvailable && !session.shared) actionItems.push(
        <Pressable key="sharing" accessibilityRole="button" onPress={() => runWhenArmed(() => { onClose(); openResourceSharing('session', sessionId); })}
            style={({ pressed }) => [styles.menuItem, Platform.OS !== 'web' && pressed && styles.menuItemPressed]}>
            <Ionicons color={colors.text} name="share-social-outline" size={18} />
            <Text style={[styles.menuItemLabel, { color: colors.text }]}>{t('lmc.sharing.settingsTitle')}</Text>
        </Pressable>
    );

    if (projectActionsAvailable) {
        actionItems.push(
            <Pressable key="pinned-project-assign" testID="session-action-project-assign" accessibilityRole="button" accessibilityLabel={t('lmc.pinnedProjects.assignAction')}
                onPress={() => runWhenArmed(() => { onClose(); openSessionProjectAssign(sessionId); })}
                style={({ pressed }) => [styles.menuItem, Platform.OS !== 'web' && pressed && styles.menuItemPressed]}>
                <Ionicons color={colors.text} name="folder-outline" size={18} />
                <Text numberOfLines={1} style={[styles.menuItemLabel, { color: colors.text }]}>{t('lmc.pinnedProjects.assignAction')}</Text>
            </Pressable>
        );
        if (currentProject) actionItems.push(
            <Pressable key="pinned-project-remove" testID="session-action-project-remove" accessibilityRole="button" accessibilityLabel={t('lmc.pinnedProjects.removeFromProject', { name: currentProject.name })}
                onPress={() => runWhenArmed(() => { onClose(); removeSessionFromPinnedProject(sessionId); })}
                style={({ pressed }) => [styles.menuItem, Platform.OS !== 'web' && pressed && styles.menuItemPressed]}>
                <Ionicons color={colors.text} name="exit-outline" size={18} />
                <Text numberOfLines={1} style={[styles.menuItemLabel, { color: colors.text }]}>{t('lmc.pinnedProjects.removeFromProject', { name: currentProject.name })}</Text>
            </Pressable>
        );
    }

    const hasToolbox = Boolean(toolboxItems && toolboxItems.length > 0);
    const toolboxRows = hasToolbox
        ? [
            ...toolboxItems!.map((item) => {
                const itemColor = item.status === 'handoff'
                    ? HANDOFF_AMBER
                    : item.status === 'active'
                        ? colors.radio.active
                        : colors.text;
                const statusLabel = item.status === 'handoff'
                    ? t('lmc.workspace.toolboxStatusHandoff')
                    : item.status === 'active'
                        ? t('lmc.workspace.toolboxStatusActive')
                        : null;
                const pillBg = item.status === 'handoff'
                    ? (dark ? 'rgba(217, 119, 6, 0.22)' : 'rgba(217, 119, 6, 0.12)')
                    : brandSoft;
                const pillFg = item.status === 'handoff'
                    ? uiTones(theme).warning.fg
                    : colors.radio.active;
                return (
                    <Pressable
                        key={`toolbox-${item.id}`}
                        testID={item.testID}
                        accessibilityRole="button"
                        accessibilityLabel={statusLabel ? `${item.label} (${statusLabel})` : item.label}
                        accessibilityState={{ selected: item.status !== 'idle' }}
                        onPress={() => runWhenArmed(() => {
                            onClose();
                            item.onPress();
                        })}
                        style={({ pressed }) => [
                            styles.menuItem,
                            Platform.OS !== 'web' && pressed && styles.menuItemPressed,
                        ]}
                    >
                        <Ionicons color={itemColor} name={item.icon} size={18} />
                        <Text numberOfLines={1} style={[styles.menuItemLabel, { color: colors.text }]}>
                            {item.label}
                        </Text>
                        {statusLabel && (
                            <View style={[styles.statusPill, { backgroundColor: pillBg }]}>
                                <View style={[styles.statusPillDot, { backgroundColor: pillFg }]} />
                                <Text style={[styles.statusPillText, { color: pillFg }]}>{statusLabel}</Text>
                            </View>
                        )}
                    </Pressable>
                );
            }),
            <View key="toolbox-divider" testID="session-actions-toolbox-divider" style={styles.toolboxDivider} />,
        ]
        : [];
    const menuRows = [...toolboxRows, ...actionItems];

    const nativeContent = (
        <>
            <LocalBlurHalo borderRadius={18} expansion={14} />
            <MobileGlassSurface
                enabled
                nativeEffect
                glassEffectStyle="regular"
                intensity={88}
                tintColor={colors.glass.overlayTint}
                style={styles.card}
            >
                {Platform.OS !== 'web' && (
                    <View style={[styles.handle, { backgroundColor: colors.textSecondary }]} />
                )}
                <ScrollView
                    style={{ maxHeight: Math.max(240, windowHeight * 0.72) }}
                    keyboardShouldPersistTaps="handled"
                >
                    {menuRows}
                </ScrollView>
            </MobileGlassSurface>
        </>
    );

    if (Platform.OS === 'web' && position) {
        const origin = position.openedUp
            ? (position.alignRight ? 'bottom-right' : 'bottom-left')
            : (position.alignRight ? 'top-right' : 'top-left');
        const dir = position.openedUp ? 'up' : 'down';
        return (
            <RNModal
                animationType="none"
                onRequestClose={onClose}
                transparent
                visible={presence.mounted}
            >
                <View
                    pointerEvents={presence.phase === 'closing' ? 'none' : 'auto'}
                    style={styles.webContainer}
                    {...({
                        onContextMenu: (event: any) => {
                            event.preventDefault?.();
                            event.stopPropagation?.();
                        },
                        onPointerDown: (event: any) => event.stopPropagation?.(),
                        onPointerUp: (event: any) => event.stopPropagation?.(),
                        onPointerMove: (event: any) => event.stopPropagation?.(),
                        onMouseDown: (event: any) => event.stopPropagation?.(),
                        onMouseUp: (event: any) => event.stopPropagation?.(),
                        onAuxClick: (event: any) => {
                            event.preventDefault?.();
                            event.stopPropagation?.();
                        },
                    } as any)}
                >
                    <View
                        {...popoverBackdropDataSet(presence.phase)}
                        style={styles.backdrop}
                    >
                        <Pressable interaction="none" onPress={() => runWhenArmed(onClose)} style={[styles.backdrop, styles.webBackdrop]} />
                    </View>
                    <View
                        {...popoverMotionDataSet(presence.phase, origin, dir)}
                        style={[
                            styles.webMenu,
                            {
                                left: position.left,
                                top: position.top,
                            },
                        ]}
                    >
                        <ScrollView
                            style={[styles.card, { backgroundColor: colors.header.background, borderRadius: 18, maxHeight: Math.max(48, windowHeight - 2 * WEB_MENU_MARGIN) }]}
                            keyboardShouldPersistTaps="handled"
                        >
                            {menuRows}
                        </ScrollView>
                    </View>
                </View>
            </RNModal>
        );
    }

    return (
        <RNModal
            animationType="fade"
            onRequestClose={onClose}
            transparent
            visible={visible}
        >
            <View style={styles.nativeContainer}>
                <Pressable interaction="none" onPress={onClose} style={styles.backdrop}>
                    <View pointerEvents="none" style={styles.backdropScrim} />
                </Pressable>
                <AnimatedPopup
                    style={[
                        styles.nativeSheet,
                        {
                            paddingBottom: Math.max(16, safeArea.bottom),
                        },
                    ]}
                >
                    {nativeContent}
                </AnimatedPopup>
            </View>
        </RNModal>
    );
}
