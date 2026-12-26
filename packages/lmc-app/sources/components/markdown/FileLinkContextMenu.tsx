/**
 * Lightweight Web right-click context menu for workspace `file://` links inside
 * Markdown chat replies. Lets users jump straight into right-side stage preview,
 * open a standalone sandboxed browser tab, copy the preview link, copy the path,
 * or open the full FileActionSheet.
 */
import * as React from 'react';
import { Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { lmcElevation } from '@/components/lmc/elevation';
import { popoverMotionDataSet, usePopoverPresence } from '@/components/lmc/PopoverPresence';
import { Typography } from '@/constants/Typography';
import { isChineseLanguage } from '@/text';

export interface FileLinkContextAction {
    key: string;
    label: string;
    icon: React.ComponentProps<typeof Ionicons>['name'];
    onPress: () => void;
}

export interface FileLinkContextMenuState {
    x: number;
    y: number;
    path: string;
    line: number | null;
    isHtml: boolean;
}

const MENU_WIDTH = 216;
const ITEM_HEIGHT = 36;
const MENU_PADDING = 6;
const EDGE_MARGIN = 10;

export function FileLinkContextMenu({
    state: current,
    actions: currentActions,
    onClose,
}: {
    state: FileLinkContextMenuState | null;
    actions: readonly FileLinkContextAction[];
    onClose: () => void;
}) {
    const { theme } = useUnistyles();
    const { mounted, phase } = usePopoverPresence(current !== null);
    // What was open is drawn until it has faded.
    const last = React.useRef({ state: current, actions: currentActions });
    if (current) last.current = { state: current, actions: currentActions };
    const { state, actions } = last.current;
    const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const viewportH = typeof window !== 'undefined' ? window.innerHeight : 800;
    const zh = isChineseLanguage();

    React.useEffect(() => {
        if (!current || Platform.OS !== 'web' || typeof window === 'undefined') return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                onClose();
            }
        };
        const dismiss = () => onClose();
        window.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('resize', dismiss);
        window.addEventListener('scroll', dismiss, true);
        return () => {
            window.removeEventListener('keydown', onKeyDown, true);
            window.removeEventListener('resize', dismiss);
            window.removeEventListener('scroll', dismiss, true);
        };
    }, [current, onClose]);

    if (!state || !(current || mounted) || Platform.OS !== 'web' || actions.length === 0) return null;

    const estimatedHeight = actions.length * ITEM_HEIGHT + MENU_PADDING * 2 + 2;
    const left = Math.max(EDGE_MARGIN, Math.min(state.x, viewportW - MENU_WIDTH - EDGE_MARGIN));
    const top = Math.max(EDGE_MARGIN, Math.min(state.y, viewportH - estimatedHeight - EDGE_MARGIN));

    const overlay = (
        <View
            testID="file-link-context-menu-overlay"
            pointerEvents={current ? 'auto' : 'none'}
            style={{
                position: 'fixed' as any,
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                zIndex: 9999,
            }}
        >
            <Pressable
                interaction="none"
                accessibilityRole="button"
                accessibilityLabel={zh ? '关闭文件链接菜单' : 'Close file link menu'}
                onPress={onClose}
                {...({ onContextMenu: (e: any) => { e?.preventDefault?.(); onClose(); } } as any)}
                style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
            />
            <View
                testID="file-link-context-menu"
                {...popoverMotionDataSet(phase, 'top-left')}
                accessibilityRole="menu"
                style={{
                    position: 'absolute',
                    left,
                    top,
                    width: MENU_WIDTH,
                    padding: MENU_PADDING,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: theme.colors.divider,
                    backgroundColor: theme.colors.surface,
                    ...lmcElevation(theme, 3),
                }}
            >
                {actions.map((action) => (
                    <Pressable
                        key={action.key}
                        testID={`file-link-menu-${action.key}`}
                        accessibilityRole="menuitem"
                        accessibilityLabel={action.label}
                        onPress={() => {
                            onClose();
                            action.onPress();
                        }}
                        style={({ pressed }) => ({
                            height: ITEM_HEIGHT,
                            paddingHorizontal: 10,
                            borderRadius: 8,
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 9,
                            opacity: pressed ? 0.72 : 1,
                        })}
                    >
                        <Ionicons name={action.icon} size={15} color={theme.colors.textSecondary} />
                        <Text
                            numberOfLines={1}
                            style={{
                                flex: 1,
                                minWidth: 0,
                                fontSize: 13,
                                lineHeight: 18,
                                color: theme.colors.text,
                                ...Typography.default(),
                            }}
                        >
                            {action.label}
                        </Text>
                    </Pressable>
                ))}
            </View>
        </View>
    );

    if (typeof document !== 'undefined' && document.body) {
        try {
            // Render in a document.body portal so parent overflow/transforms never clip the popup.
            const ReactDOM = require('react-dom');
            if (typeof ReactDOM?.createPortal === 'function') {
                return ReactDOM.createPortal(overlay, document.body);
            }
        } catch {
            // Fall through to inline rendering when react-dom is unavailable (e.g. unit tests).
        }
    }
    return overlay;
}
