import { ensureMinContrast, mixHex } from '@/sync/personalizationPalette';
import { isBriefingsPath, isResourcesPath } from '@/utils/lmc/briefingsViewModel';

/** The grounds of the two rooms with a look of their own. Their palettes use these same values. */
export const LOUNGE_CANVAS = { light: '#FAFAFA', dark: '#18181B' } as const;
export const HUB_CANVAS = { light: 'rgb(242,242,244)', dark: 'rgb(25,25,25)' } as const;

type RoomTheme = {
    dark?: boolean;
    colors?: { surface?: string; text?: string; textSecondary?: string };
    personalization?: { hasCustomLightBackground?: boolean; hasCustomDarkBackground?: boolean };
};

/** Whether the user picked a background of their own for the colour mode that is on now. */
export function hasCustomBackground(theme: RoomTheme | null | undefined): boolean {
    return Boolean(theme?.dark ? theme.personalization?.hasCustomDarkBackground : theme?.personalization?.hasCustomLightBackground);
}

/**
 * The tones a room takes from the user's own background: cards a step lighter than the ground, fills a
 * step deeper, and inks that read on every one of them. Null while the room keeps its own look.
 */
export function customRoomTones(theme: RoomTheme | null | undefined) {
    const surface = theme?.colors?.surface;
    if (!surface || !hasCustomBackground(theme)) return null;
    const dark = Boolean(theme?.dark);
    const paper = mixHex(surface, '#FFFFFF', dark ? 0.06 : 0.56);
    const raised = mixHex(surface, '#FFFFFF', dark ? 0.1 : 0.7);
    const fill = mixHex(surface, dark ? '#FFFFFF' : '#000000', dark ? 0.05 : 0.035);
    const fill2 = mixHex(surface, dark ? '#FFFFFF' : '#000000', dark ? 0.12 : 0.085);
    const grounds = [surface, paper, raised, fill, fill2];
    const readable = (ink: string, ratio = 4.6) => ensureMinContrast(ink, grounds, dark, ratio);
    return {
        canvas: surface, paper, raised, fill, fill2,
        ink: readable(theme?.colors?.text ?? (dark ? '#F5F5F5' : '#18181B'), 7),
        sub: readable(dark ? '#BBBBBB' : '#575757', 5.2),
        mute: readable(dark ? '#A1A1AA' : '#666666'),
        line: mixHex(surface, dark ? '#FFFFFF' : '#000000', dark ? 0.15 : 0.13),
        /** For a colour that has to stay itself, such as the accent or a status. */
        readable,
    };
}

/** Pages whose own ground is the grouped one, a step off the chat's. */
const GROUPED_PAGES = /^\/(?:artifacts|saved-files|friends\/search|session\/recent|session\/[^/]+\/files)(?:\/|$)/;

/**
 * What the sidebar and the rail stand on: the ground of the page beside them, so the two are one
 * surface with no line and no change of colour between them. `surface` carries the user's own background,
 * and once there is one the two rooms stand on it too.
 */
export function resolveDesktopShellCanvas(input: { pathname: string | null | undefined; dark: boolean; surface: string; grouped?: string; customBackground?: boolean }): string {
    const { pathname, dark, surface, grouped, customBackground } = input;
    if (customBackground && (isBriefingsPath(pathname) || isResourcesPath(pathname))) return surface;
    if (isBriefingsPath(pathname)) return LOUNGE_CANVAS[dark ? 'dark' : 'light'];
    if (isResourcesPath(pathname)) return HUB_CANVAS[dark ? 'dark' : 'light'];
    return grouped && GROUPED_PAGES.test(pathname ?? '') ? grouped : surface;
}
