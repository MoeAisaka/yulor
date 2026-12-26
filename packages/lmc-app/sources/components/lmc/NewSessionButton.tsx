import * as React from 'react';
import { Modal as RNModal, Platform, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { canOpenInNewTab, isNewTabGesture, NEW_SESSION_PATH, openInNewTab } from '@/utils/lmc/openInNewTab';
import { lmcPopoverSurface } from './elevation';
import { popoverMotionDataSet, usePopoverPresence } from './PopoverPresence';
import { t } from '@/text';

const MENU_WIDTH = 216;

/** The sidebar's New Session button: right click, Cmd/Ctrl+click and middle click open a new tab. */
export function NewSessionButton({ onPress, style, children }: {
    onPress: () => void;
    style: (state: { pressed: boolean }) => StyleProp<ViewStyle>;
    children: React.ReactNode;
}) {
    const { theme } = useUnistyles();
    const { width } = useWindowDimensions();
    const [menu, setMenu] = React.useState<{ x: number; y: number } | null>(null);
    const { mounted, phase } = usePopoverPresence(menu !== null);
    const lastPoint = React.useRef({ x: 0, y: 0 });
    if (menu) lastPoint.current = menu;
    const at = lastPoint.current;
    const tabs = canOpenInNewTab();
    const webProps = tabs ? {
        onContextMenu: (event: any) => {
            event.preventDefault?.();
            const point = event.nativeEvent ?? event;
            setMenu({ x: point.pageX ?? point.clientX ?? 0, y: point.pageY ?? point.clientY ?? 0 });
        },
        // A middle press would otherwise start the browser's autoscroll.
        onMouseDown: (event: any) => { if ((event.nativeEvent ?? event).button === 1) event.preventDefault?.(); },
        onAuxClick: (event: any) => {
            if ((event.nativeEvent ?? event).button !== 1) return;
            event.preventDefault?.();
            openInNewTab(NEW_SESSION_PATH);
        },
    } : {};

    return (
        <View testID="new-session-button" {...(webProps as object)}>
            <Pressable
                accessibilityRole="button"
                {...(Platform.OS === 'web' ? { dataSet: { lmcAccentAction: 'true' } } : {})}
                accessibilityLabel={t('lmc.list.newSession')}
                onPress={(event) => {
                    if (isNewTabGesture(event)) {
                        event.preventDefault?.();
                        openInNewTab(NEW_SESSION_PATH);
                        return;
                    }
                    onPress();
                }}
                style={(state) => [{ borderRadius: 999 }, style(state)]}
            >
                {children}
            </Pressable>
            {menu || mounted ? (
                <RNModal visible transparent animationType="none" onRequestClose={() => setMenu(null)}>
                    <Pressable
                        testID="new-session-menu-backdrop"
                        interaction="none"
                        accessibilityRole="button"
                        accessibilityLabel={t('common.cancel')}
                        onPress={() => setMenu(null)}
                        style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: 0 }}
                    />
                    <View
                        accessibilityRole="menu"
                        {...popoverMotionDataSet(phase, 'top-left')}
                        pointerEvents={menu ? 'auto' : 'none'}
                        style={[
                            { position: 'absolute', top: at.y, left: Math.max(8, Math.min(at.x, width - MENU_WIDTH - 8)), width: MENU_WIDTH, padding: 4, borderRadius: 12 },
                            lmcPopoverSurface(theme) as ViewStyle,
                        ]}
                    >
                        <Pressable
                            testID="new-session-open-new-tab"
                            accessibilityRole="menuitem"
                            onPress={() => { setMenu(null); openInNewTab(NEW_SESSION_PATH); }}
                            style={{ flexDirection: 'row', alignItems: 'center', gap: 10, height: 36, paddingHorizontal: 10, borderRadius: 8 }}
                        >
                            <Ionicons name="open-outline" size={16} color={theme.colors.text} />
                            <Text numberOfLines={1} style={{ flex: 1, fontSize: 13, color: theme.colors.text }}>{t('lmc.workspace.newSessionInNewTab')}</Text>
                        </Pressable>
                    </View>
                </RNModal>
            ) : null}
        </View>
    );
}
