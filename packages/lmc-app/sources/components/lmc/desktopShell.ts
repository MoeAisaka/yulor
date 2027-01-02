import { Platform } from 'react-native';
import * as React from 'react';
import { create } from 'zustand';
import { usePathname } from 'expo-router';
import { useUnistyles } from 'react-native-unistyles';
import { useLayoutWindowDimensions } from '@/hooks/useLayoutWindowDimensions';
import { useSettingMutable } from '@/sync/storage';
import { useIsTablet } from '@/utils/responsive';
import { isStandalonePath } from '@/utils/lmc/standalonePages';
import { resolveWebTopSafeAreaInset } from '@/components/navigation/headerMetrics';
import { isTauri } from '@/utils/isTauri';
import { runSidebarTransition } from '@/utils/sidebarMotion';
import { hasCustomBackground, resolveDesktopShellCanvas } from './shellCanvas';
import { resolveDesktopSidebarWidth } from './sidebarMetrics';

export { resolveDesktopShellCanvas };

/** What the collapsed sidebar leaves on screen. */
export const DESKTOP_NAV_RAIL_WIDTH = 64;
export const DESKTOP_LOGO_SIZE = 26;
/** The logo stands on this one spot, from the window's left edge and the top safe area, whether the sidebar is open or not. */
export const DESKTOP_LOGO_LEFT = (DESKTOP_NAV_RAIL_WIDTH - DESKTOP_LOGO_SIZE) / 2;
export const DESKTOP_LOGO_TOP = 22;
/** The open sidebar and the rail are the same floating card: one inset from the window, one corner, two widths. */
export const DESKTOP_SIDEBAR_INSET = 8;
export const DESKTOP_SIDEBAR_RADIUS = 20;
/** How much lower both cards start in the Mac shell, whose window buttons lie over the page's top-left corner. */
export const MAC_WINDOW_BUTTONS_DROP = 31;
const NATIVE_SIDEBAR_WIDTH = 360;

interface DesktopShellState {
    /** Only for the standalone pages, and only until they are left: the chat pages keep their own saved choice. */
    standaloneExpanded: boolean;
    setStandaloneExpanded: (expanded: boolean) => void;
    /** Goes up by one each time the rail asks the sidebar to open its search field. */
    searchRequests: number;
    requestSearch: () => void;
}

export const useDesktopShell = create<DesktopShellState>((set) => ({
    standaloneExpanded: false,
    setStandaloneExpanded: (standaloneExpanded) => set({ standaloneExpanded }),
    searchRequests: 0,
    requestSearch: () => set((state) => ({ searchRequests: state.searchRequests + 1 })),
}));

/** A standalone page starts on the rail whatever the chat pages were set to. */
export function resolveSidebarCollapsed(input: { standalone: boolean; standaloneExpanded: boolean; zenMode: boolean }): boolean {
    return input.standalone ? !input.standaloneExpanded : input.zenMode;
}

/** How much of the window the rail or the sidebar takes from the left of the page. */
export function resolveDesktopLeftInset(input: { desktop: boolean; collapsed: boolean; sidebarWidth: number }): number {
    if (!input.desktop) return 0;
    return input.collapsed ? DESKTOP_NAV_RAIL_WIDTH : input.sidebarWidth;
}

export const isMacTauriShell = () => isTauri() && typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);

/** Zero everywhere but in the Mac shell. */
export const macWindowButtonsDrop = () => (isMacTauriShell() ? MAC_WINDOW_BUTTONS_DROP : 0);

/** The line the open sidebar, the rail and the logo over them are all measured from, so none of them moves when one gives way to the other. */
export function desktopShellTop(safeAreaTop: number): number {
    return (Platform.OS === 'web' ? resolveWebTopSafeAreaInset(safeAreaTop) : safeAreaTop) + macWindowButtonsDrop();
}

/** How wide the rail's card is beside the open one, for the card that narrows into it. */
export function railCardScale(sidebarWidth: number): number {
    return (DESKTOP_NAV_RAIL_WIDTH - DESKTOP_SIDEBAR_INSET * 2) / (sidebarWidth - DESKTOP_SIDEBAR_INSET * 2);
}

/** Takes everything inside out of the Tab order and away from screen readers; a faded-out panel needs more than opacity. */
export function useInert(ref: React.RefObject<unknown>, inert: boolean): void {
    React.useLayoutEffect(() => {
        if (Platform.OS === 'web') (ref.current as HTMLElement | null)?.toggleAttribute?.('inert', inert);
    }, [ref, inert]);
}

/** Whether the sidebar is collapsed on this page, and how to change it for this page. */
export function useSidebarCollapse(): { collapsed: boolean; standalone: boolean; setCollapsed: (collapsed: boolean) => void } {
    const standalone = isStandalonePath(usePathname());
    const [zenMode, setZenMode] = useSettingMutable('zenMode');
    const standaloneExpanded = useDesktopShell((state) => state.standaloneExpanded);
    const setCollapsed = React.useCallback((collapsed: boolean) => {
        runSidebarTransition(() => {
            if (standalone) useDesktopShell.getState().setStandaloneExpanded(!collapsed);
            else setZenMode(collapsed);
        });
    }, [standalone, setZenMode]);
    return { collapsed: resolveSidebarCollapsed({ standalone, standaloneExpanded, zenMode }), standalone, setCollapsed };
}

/** The ground the sidebar and the rail share with the page that is open. */
export function useDesktopShellCanvas(): string {
    const { theme } = useUnistyles();
    const pathname = usePathname();
    return resolveDesktopShellCanvas({ pathname, dark: Boolean(theme.dark), surface: theme.colors.surface, grouped: theme.colors.groupped.background, customBackground: hasCustomBackground(theme) });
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
