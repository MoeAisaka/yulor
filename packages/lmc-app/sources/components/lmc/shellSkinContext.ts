/**
 * The skin the main chat shell wears, for the few parts that make the shell up. Nothing outside them reads
 * this, and it is null on every page but the chat, so a skin cannot reach another page or a dialog.
 */
import * as React from 'react';
import { Platform } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { SHELL_SKIN_LIMITS, overlayColors, shellSkinColors, shellSkinContrast, shellSkinCssVars, type ResolvedShellSkin, type ShellSkinRegion } from '@/utils/lmc/shellSkin';

export const MainShellSkinContext = React.createContext<ResolvedShellSkin | null>(null);

export const useMainShellSkin = (): ResolvedShellSkin | null => React.useContext(MainShellSkinContext);

type AppTheme = ReturnType<typeof useUnistyles>['theme'];

/** The theme as one part of the shell should read it: the app's own, or the skin's colours over it. */
export function useShellTheme(region: ShellSkinRegion): AppTheme {
    const { theme } = useUnistyles();
    const skin = useMainShellSkin();
    const colors = React.useMemo(() => (skin ? shellSkinColors(skin, region) : null), [skin, region]);
    if (!colors) return theme;
    return { ...theme, colors: overlayColors(theme.colors, colors) } as AppTheme;
}

/**
 * Stylesheets read their colours from CSS variables on the web, so a part sets the skin's values on its own
 * element: everything inside follows, and what is drawn elsewhere in the page, dialogs included, does not.
 */
export function useShellSkinVars(ref: React.RefObject<unknown>, region: ShellSkinRegion, mounted = true): void {
    const skin = useMainShellSkin();
    React.useLayoutEffect(() => {
        const style = Platform.OS === 'web' ? (ref.current as HTMLElement | null)?.style : null;
        if (!style || !skin) return;
        const vars = Object.entries(shellSkinCssVars(shellSkinColors(skin, region)));
        vars.forEach(([name, value]) => style.setProperty(name, value));
        return () => vars.forEach(([name]) => style.removeProperty(name));
    }, [ref, region, skin, mounted]);
}

type ListColors = { brand: string; onBrand: string; brandInk: string; subtle: string; rowSelected: string; tertiary: string; placeholder: string };

/** The session list's own colours under a skin. A selected row is read on the skin's active ground, so its quiet marks take that ground's ink. */
export function shellListColors<T extends ListColors>(base: T, skin: ResolvedShellSkin | null, selected = false): T {
    if (!skin) return base;
    const { tokens } = skin;
    const ground = selected ? tokens.sidebarActiveBg : tokens.sidebarBg;
    const quiet = selected ? tokens.sidebarActiveText : tokens.canvasTextMuted;
    return {
        ...base,
        brand: tokens.accent,
        onBrand: tokens.accentText,
        brandInk: shellSkinContrast(tokens.accent, ground) >= SHELL_SKIN_LIMITS.minContrast ? tokens.accent : selected ? tokens.sidebarActiveText : tokens.canvasText,
        subtle: shellSkinColors(skin, 'sidebar').surfaceHigh,
        rowSelected: tokens.sidebarActiveBg,
        tertiary: quiet,
        placeholder: quiet,
    };
}
