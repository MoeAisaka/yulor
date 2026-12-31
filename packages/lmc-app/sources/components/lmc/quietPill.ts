import { ensureMinContrast, mixHex } from '@/sync/personalizationPalette';

type PillTheme = { dark?: boolean; colors: { surface: string; text: string; textSecondary: string } };

/**
 * A pill that rests on the chat's own ground, whichever the user picked: a step off it, a hairline,
 * and two inks that read on both.
 */
export function quietPillTones(theme: PillTheme) {
    const dark = Boolean(theme.dark);
    const { surface, text, textSecondary } = theme.colors;
    const toward = dark ? '#FFFFFF' : '#000000';
    const fill = mixHex(surface, toward, dark ? 0.08 : 0.035);
    return {
        fill,
        /** The fill while the pointer is on it: a step further the same way. */
        hover: mixHex(surface, toward, dark ? 0.125 : 0.07),
        line: mixHex(surface, toward, dark ? 0.17 : 0.11),
        ink: ensureMinContrast(text, [surface, fill], dark, 7),
        mute: ensureMinContrast(textSecondary, [surface, fill], dark, 4.8),
    };
}
