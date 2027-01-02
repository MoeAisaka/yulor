import * as React from 'react';
import { Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Redirect, useNavigation, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { DESKTOP_HEADER_HEIGHT, resolveWebTopSafeAreaInset } from '@/components/navigation/headerMetrics';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { resolveStandaloneExit, type StandalonePage as PagePath } from '@/utils/lmc/standalonePages';
import { useDesktopPane, useDesktopShellCanvas, useSidebarCollapse } from './desktopShell';
import { openSessionDrawer } from './sessionDrawerStore';
import { useStandaloneStore } from './standaloneNavigation';

/** Wider than this, lines and tables get hard to follow. */
const PAGE_WIDTH = 1280;
/** Back and Forward stand at the page's left edge while the sidebar is collapsed (`SidebarNavigator`). */
const HISTORY_WIDTH = 84;
/** Time for a navigation that was asked for right along with leaving. */
const LEAVE_DELAY = 120;
/** Each keeps to its own side while the page glides with the sidebar (`sidebarMotion.web.ts`). */
const paneAnchor = (side: 'start' | 'end') => (Platform.OS === 'web' ? { dataSet: { lmcPaneAnchor: side } } : {}) as object;

/** One module as a page: the same ground as the sidebar, no frame and no lines, only its name on top. */
export const StandalonePage = React.memo(function StandalonePage({ title, testID, headerRight, children }: {
    title: string;
    testID: string;
    headerRight?: React.ReactNode;
    children: React.ReactNode;
}) {
    const { theme } = useUnistyles();
    const insets = useSafeAreaInsets();
    const canvas = useDesktopShellCanvas();
    const { desktop, width } = useDesktopPane();
    const { collapsed } = useSidebarCollapse();
    const top = Platform.OS === 'web' ? resolveWebTopSafeAreaInset(insets.top) : insets.top;
    const page = Math.min(PAGE_WIDTH, width);
    const inset = desktop ? Math.max(24, collapsed ? HISTORY_WIDTH - (width - page) / 2 : 0) : 8;
    return (
        <View testID={testID} style={{ flex: 1, minHeight: 0, backgroundColor: canvas, paddingTop: top, paddingBottom: Platform.OS === 'web' ? 0 : insets.bottom }}>
            <View style={{ flex: 1, minHeight: 0, width: page, alignSelf: 'center' }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: desktop ? 10 : 4, minHeight: DESKTOP_HEADER_HEIGHT, paddingLeft: inset, paddingRight: desktop ? 24 : 12 }}>
                    {desktop ? null : (
                        <Pressable testID="standalone-menu" accessibilityRole="button" accessibilityLabel={t('lmc.common.sessionList')} onPress={openSessionDrawer} style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}>
                            <Ionicons name="menu-outline" size={22} color={theme.colors.text} />
                        </Pressable>
                    )}
                    <Text {...paneAnchor('start')} accessibilityRole="header" numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: desktop ? 20 : 18, lineHeight: 28, letterSpacing: -0.2, color: theme.colors.text, ...Typography.default('semiBold') }}>{title}</Text>
                    {headerRight ? <View {...paneAnchor('end')} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 }}>{headerRight}</View> : null}
                </View>
                <View style={{ flex: 1, minHeight: 0 }}>{children}</View>
            </View>
        </View>
    );
});

/** For a page this account may not see. */
export const StandaloneRedirect = () => <Redirect href="/new" />;

/** Changes when the page is asked for again while it is open, so it starts over with what was asked for. */
export function useStandaloneRequest(page: PagePath): number {
    const navigation = useNavigation();
    const [count, setCount] = React.useState(0);
    React.useEffect(() => useStandaloneStore.subscribe(({ request }, before) => {
        if (request && request !== before.request && request.page === page && navigation.isFocused()) setCount(request.count);
    }), [navigation, page]);
    return count;
}

/** Back to the work a module was opened from, unless it has already gone somewhere by itself. */
export function useLeaveStandalone(): () => void {
    const router = useRouter();
    const navigation = useNavigation();
    return React.useCallback(() => {
        setTimeout(() => {
            if (!navigation.isFocused()) return;
            const exit = resolveStandaloneExit({ history: navigation.getState(), originSessionId: useStandaloneStore.getState().originSessionId });
            if (exit.kind === 'back' && router.canGoBack()) router.back();
            else if (exit.kind === 'session') router.navigate(`/session/${encodeURIComponent(exit.sessionId)}`);
            else router.navigate('/new');
        }, LEAVE_DELAY);
    }, [navigation, router]);
}
