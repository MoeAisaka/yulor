import * as React from 'react';
import { Modal as RNModal, Platform, ScrollView, View, useWindowDimensions } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { lmcElevation, lmcSurfaceBorder } from '@/components/ui/tokens';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import type { CopyAction } from './quoteCopy';

export function tableOverlayCopy() {
    return isChineseLanguage(getCurrentLanguage())
        ? { expand: '全屏展开', title: '表格', close: '关闭' }
        : { expand: 'Expand', title: 'Table', close: 'Close' };
}

/**
 * Closes on Escape without letting the key reach a dialog underneath: the web
 * modal below closes on keyup, so the keyup that follows is swallowed too.
 */
function useEscapeToClose(onClose: () => void) {
    React.useEffect(() => {
        const win = typeof globalThis !== 'undefined' ? (globalThis as unknown as { window?: Window }).window : undefined;
        if (Platform.OS !== 'web' || !win || typeof win.addEventListener !== 'function') return;
        const swallow = (event: KeyboardEvent) => {
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation?.();
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            swallow(event);
            const onPendingKeyUp = (next: KeyboardEvent) => {
                if (next.key !== 'Escape') return;
                swallow(next);
                cleanup();
            };
            const cleanup = () => {
                clearTimeout(timer);
                win.removeEventListener('keyup', onPendingKeyUp, true);
            };
            const timer = setTimeout(cleanup, 1500);
            win.addEventListener('keyup', onPendingKeyUp, true);
            onClose();
        };
        win.addEventListener('keydown', onKeyDown, true);
        return () => win.removeEventListener('keydown', onKeyDown, true);
    }, [onClose]);
}

const stop = (event: { stopPropagation?: () => void }) => event.stopPropagation?.();
/** Portal events still bubble through React, so keep clicks from reaching the message underneath. */
const webEvents = Platform.OS === 'web' ? { onClick: stop, onPointerDown: stop, onTouchStart: stop } : {};

/** A table on its own, as large as the window allows. */
export function MarkdownViewTableOverlay({ onClose, copy, children }: {
    onClose: () => void;
    copy: CopyAction;
    children: (width: number) => React.ReactNode;
}) {
    const { theme } = useUnistyles();
    const window = useWindowDimensions();
    const labels = tableOverlayCopy();
    const [bodyWidth, setBodyWidth] = React.useState(0);
    useEscapeToClose(onClose);

    const edge = window.width < 600 ? 8 : 32;
    const button = (testID: string, label: string, icon: keyof typeof Ionicons.glyphMap, onPress: () => void) => (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            onPress={onPress}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 32, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.divider, opacity: pressed ? 0.65 : 1 })}
        >
            <Ionicons accessible={false} name={icon} size={15} color={theme.colors.text} />
            <Text selectable={false} style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default() }}>{label}</Text>
        </Pressable>
    );

    return (
        <RNModal visible transparent animationType={Platform.OS === 'web' ? 'none' : 'fade'} onRequestClose={onClose}>
            <View
                {...(webEvents as object)}
                {...(Platform.OS === 'web' ? { dataSet: { lmcCopyIgnore: 'true', imageExportIgnore: 'true' } } : {})}
                style={{ flex: 1, padding: edge, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.dark ? 'rgba(6, 10, 18, 0.68)' : 'rgba(15, 23, 42, 0.4)' }}
            >
                <Pressable
                    interaction="none"
                    accessible={false}
                    focusable={false}
                    {...(Platform.OS === 'web' ? ({ tabIndex: -1 } as object) : {})}
                    onPress={onClose}
                    style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
                />
                <View testID="markdown-table-overlay" style={{ width: '100%', maxWidth: 1400, maxHeight: '100%', borderRadius: 16, overflow: 'hidden', backgroundColor: theme.colors.surface, ...lmcSurfaceBorder(theme), ...lmcElevation(theme, 3) }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 16, paddingRight: 10, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: theme.colors.divider }}>
                        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 16, lineHeight: 24, color: theme.colors.text, ...Typography.default('semiBold') }}>{labels.title}</Text>
                        {button('markdown-table-overlay-copy', copy.label, copy.state === 'done' ? 'checkmark' : 'copy-outline', copy.run)}
                        {button('markdown-table-overlay-close', labels.close, 'close', onClose)}
                    </View>
                    <ScrollView style={{ flexGrow: 0, flexShrink: 1, minHeight: 0 }} contentContainerStyle={{ padding: 12 }}>
                        <View onLayout={(event) => setBodyWidth(Math.floor(event.nativeEvent.layout.width))}>
                            {bodyWidth > 0 && children(bodyWidth)}
                        </View>
                    </ScrollView>
                </View>
            </View>
        </RNModal>
    );
}
