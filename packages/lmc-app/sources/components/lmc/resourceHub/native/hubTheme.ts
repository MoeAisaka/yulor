/**
 * The resource center in black and white, lit by Yulor's active global accent.
 * Accent says one thing: here you can go, or this is now. It is on "open the original",
 * what a search found, today, what is ticked, and the light on the stage. Never as decoration.
 */
import { type ImageStyle, type TextStyle } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Typography } from '@/constants/Typography';
import { accentColors, type Personalization } from '@/sync/personalization';
import { webStyle } from '../../briefings/loungeTheme';
import { contrastTextColor, lmcColors, withAlpha } from '../../lmcColors';
import { HUB_CANVAS, customRoomTones } from '../../shellCanvas';

/**
 * Per-accent Web CSS filters tuned to rotate the lime marker on the 3D white-model webp
 * sculptures into each of Yulor's 5 global accents while keeping the neutral clay untouched.
 */
export const HUB_MODEL_FILTERS: Record<Personalization['accent'], string> = {
    blue: 'hue-rotate(158deg) saturate(1.4)',
    green: 'hue-rotate(66deg) saturate(0.82)',
    purple: 'hue-rotate(175deg) saturate(1.3)',
    rose: 'hue-rotate(272deg) saturate(1.25)',
    amber: 'hue-rotate(-38deg) saturate(0.92)',
};

export function resolveHubAccentKey(accent: unknown): Personalization['accent'] {
    return typeof accent === 'string' && accent in accentColors
        ? (accent as Personalization['accent'])
        : 'blue';
}

/** The stage is obsidian in both themes. */
export const stage = {
    floor: 'rgb(18,18,18)',
    ink: 'rgba(244,244,241,0.98)',
    onInk: 'rgb(20,20,20)',
    sub: 'rgb(169,169,163)',
    line: 'rgba(255,255,255,0.1)',
    fill: 'rgba(255,255,255,0.07)',
    strong: 'rgba(255,255,255,0.14)',
};

export function useHubPalette() {
    const { theme } = useUnistyles();
    const dark = Boolean(theme?.dark);
    const colors = lmcColors(theme);
    const accentKey = resolveHubAccentKey(theme?.personalization?.accent);
    const stageAccent = accentColors[accentKey].dark;
    const onStageAccent = contrastTextColor(stageAccent);
    const lightBrand = theme?.colors?.textLink ? colors.brand : accentColors[accentKey].light;
    // The user's own background, when there is one; the stage stays obsidian.
    const own = customRoomTones(theme);
    const roomAccent = dark ? stageAccent : lightBrand;
    const accent = own ? own.readable(roomAccent) : roomAccent;
    const onAccent = contrastTextColor(accent);
    const accentInk = accent;
    const accentSoft = withAlpha(accentInk, dark ? 0.20 : 0.11);
    const modelFilter = HUB_MODEL_FILTERS[accentKey];
    return {
        dark,
        accentKey,
        accent,
        onAccent,
        accentSoft,
        accentInk,
        stageAccent,
        onStageAccent,
        modelFilter,
        modelImageStyle: webStyle({ filter: modelFilter }) as ImageStyle | undefined,
        canvas: own?.canvas ?? HUB_CANVAS[dark ? 'dark' : 'light'],
        paper: own?.paper ?? (dark ? 'rgb(33,33,33)' : 'rgb(255,255,255)'),
        raised: own?.raised ?? (dark ? 'rgb(40,40,41)' : 'rgb(255,255,255)'),
        ink: own?.ink ?? (dark ? 'rgb(244,244,241)' : 'rgb(20,20,22)'),
        onInk: dark ? 'rgb(20,20,20)' : 'rgb(255,255,255)',
        sub: own?.sub ?? (dark ? 'rgb(190,190,184)' : 'rgb(82,82,88)'),
        mute: own?.mute ?? (dark ? 'rgb(163,163,157)' : 'rgb(98,98,105)'),
        line: own?.line ?? (dark ? 'rgba(255,255,255,0.1)' : 'rgba(20,20,24,0.09)'),
        fill: own?.fill ?? (dark ? 'rgba(255,255,255,0.055)' : 'rgb(246,246,247)'),
        fill2: own?.fill2 ?? (dark ? 'rgba(255,255,255,0.11)' : 'rgb(233,233,236)'),
        shadow: dark ? '0 18px 48px -12px rgba(0,0,0,.7)' : '0 0 0 1px rgba(20,20,24,.06), 0 14px 44px -10px rgba(20,20,24,.18)',
    };
}
export type HubPalette = ReturnType<typeof useHubPalette>;

/** Two weights only. The rest of the order comes from size, place and room. */
export const plain: TextStyle = { ...Typography.default() };
export const medium: TextStyle = { ...Typography.default(), fontWeight: '500' };
export const digits: TextStyle = { fontVariant: ['tabular-nums'] };
