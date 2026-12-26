import { isBriefingsPath, isResourcesPath } from '@/utils/lmc/briefingsViewModel';

/** The grounds of the two rooms with a look of their own. Their palettes use these same values. */
export const LOUNGE_CANVAS = { light: '#FAFAFA', dark: '#18181B' } as const;
export const HUB_CANVAS = { light: 'rgb(242,242,244)', dark: 'rgb(25,25,25)' } as const;

/** Pages whose own ground is the grouped one, a step off the chat's. */
const GROUPED_PAGES = /^\/(?:artifacts|saved-files|friends\/search|session\/recent|session\/[^/]+\/files)(?:\/|$)/;

/**
 * What the sidebar and the rail stand on: the ground of the page beside them, so the two are one
 * surface with no line and no change of colour between them. `surface` carries the user's own background.
 */
export function resolveDesktopShellCanvas(input: { pathname: string | null | undefined; dark: boolean; surface: string; grouped?: string }): string {
    const { pathname, dark, surface, grouped } = input;
    if (isBriefingsPath(pathname)) return LOUNGE_CANVAS[dark ? 'dark' : 'light'];
    if (isResourcesPath(pathname)) return HUB_CANVAS[dark ? 'dark' : 'light'];
    return grouped && GROUPED_PAGES.test(pathname ?? '') ? grouped : surface;
}
