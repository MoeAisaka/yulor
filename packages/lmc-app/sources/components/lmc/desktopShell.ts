import { Platform } from 'react-native';
import * as React from 'react';
import { create } from 'zustand';
import { usePathname } from 'expo-router';
import { useUnistyles } from 'react-native-unistyles';
import { useLayoutWindowDimensions } from '@/hooks/useLayoutWindowDimensions';
import { useSettingMutable } from '@/sync/storage';
import { useIsTablet } from '@/utils/responsive';
import { isBriefingsPath } from '@/utils/lmc/briefingsViewModel';
import { runSidebarTransition } from '@/utils/sidebarMotion';
import { resolveDesktopShellCanvas } from './shellCanvas';
import { resolveDesktopSidebarWidth } from './sidebarMetrics';

export { resolveDesktopShellCanvas };

/** What the collapsed sidebar leaves on screen. */
export const DESKTOP_NAV_RAIL_WIDTH = 64;
export const DESKTOP_LOGO_SIZE = 26;
/** The logo stands on this one spot, from the window's left edge and the top safe area, whether the sidebar is open or not. */
export const DESKTOP_LOGO_LEFT = (DESKTOP_NAV_RAIL_WIDTH - DESKTOP_LOGO_SIZE) / 2;
export const DESKTOP_LOGO_TOP = 22;
const NATIVE_SIDEBAR_WIDTH = 360;

interface DesktopShellState {
    /** Only for the reading room, and only until it is left: the chat pages keep their own saved choice. */
    loungeExpanded: boolean;
    setLoungeExpanded: (expanded: boolean) => void;
    /** Goes up by one each time the rail asks the sidebar to open its search field. */
    searchRequests: number;
    requestSearch: () => void;
}

export const useDesktopShell = create<DesktopShellState>((set) => ({
    loungeExpanded: false,
    setLoungeExpanded: (loungeExpanded) => set({ loungeExpanded }),
    searchRequests: 0,
    requestSearch: () => set((state) => ({ searchRequests: state.searchRequests + 1 })),
}));

/** The reading room starts on the rail whatever the chat pages were set to. */
export function resolveSidebarCollapsed(input: { inLounge: boolean; loungeExpanded: boolean; zenMode: boolean }): boolean {
    return input.inLounge ? !input.loungeExpanded : input.zenMode;
}

/** How much of the window the rail or the sidebar takes from the left of the page. */
export function resolveDesktopLeftInset(input: { desktop: boolean; collapsed: boolean; sidebarWidth: number }): number {
    if (!input.desktop) return 0;
    return input.collapsed ? DESKTOP_NAV_RAIL_WIDTH : input.sidebarWidth;
}

/** Takes everything inside out of the Tab order and away from screen readers; a faded-out panel needs more than opacity. */
export function useInert(ref: React.RefObject<unknown>, inert: boolean): void {
    React.useLayoutEffect(() => {
        if (Platform.OS === 'web') (ref.current as HTMLElement | null)?.toggleAttribute?.('inert', inert);
    }, [ref, inert]);
}

/** Whether the sidebar is collapsed on this page, and how to change it for this page. */
export function useSidebarCollapse(): { collapsed: boolean; inLounge: boolean; setCollapsed: (collapsed: boolean) => void } {
    const inLounge = isBriefingsPath(usePathname());
    const [zenMode, setZenMode] = useSettingMutable('zenMode');
    const loungeExpanded = useDesktopShell((state) => state.loungeExpanded);
    const setCollapsed = React.useCallback((collapsed: boolean) => {
        runSidebarTransition(() => {
            if (inLounge) useDesktopShell.getState().setLoungeExpanded(!collapsed);
            else setZenMode(collapsed);
        });
    }, [inLounge, setZenMode]);
    return { collapsed: resolveSidebarCollapsed({ inLounge, loungeExpanded, zenMode }), inLounge, setCollapsed };
}

/** The ground the sidebar and the rail share with the page that is open. */
export function useDesktopShellCanvas(): string {
    const { theme } = useUnistyles();
    const pathname = usePathname();
    return resolveDesktopShellCanvas({ pathname, dark: Boolean(theme.dark), surface: theme.colors.surface, grouped: theme.colors.groupped.background });
}

/** The room a page really has beside the rail or the sidebar. */
export function useDesktopPane(): { desktop: boolean; leftInset: number; width: number } {
    const { theme } = useUnistyles();
    const desktop = useIsTablet();
    const { width: windowWidth } = useLayoutWindowDimensions();
    const { collapsed } = useSidebarCollapse();
    const sidebarWidth = Platform.OS === 'web'
        ? resolveDesktopSidebarWidth(windowWidth, theme.personalization.sidebarWidth)
        : NATIVE_SIDEBAR_WIDTH;
    const leftInset = resolveDesktopLeftInset({ desktop, collapsed, sidebarWidth });
    return { desktop, leftInset, width: windowWidth - leftInset };
}
