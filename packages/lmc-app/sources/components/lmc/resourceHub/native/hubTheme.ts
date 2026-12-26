/**
 * The resource center in black and white. Lime says one thing: here you can go, or this is now. It is on
 * “open the original”, what a search found, today, what is ticked, and the light on the stage. Never as decoration.
 */
import { type TextStyle } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Typography } from '@/constants/Typography';

export const LIME = 'rgb(204,238,70)';
export const ON_LIME = 'rgb(20,20,20)';
/** The stage is obsidian in both themes. */
export const stage = {
    floor: 'rgb(18,18,18)', ink: 'rgba(244,244,241,0.98)', sub: 'rgb(169,169,163)', line: 'rgba(255,255,255,0.1)', fill: 'rgba(255,255,255,0.07)', strong: 'rgba(255,255,255,0.14)',
};

export function useHubPalette() {
    const { theme } = useUnistyles();
    const dark = Boolean(theme.dark);
    return {
        dark,
        canvas: dark ? 'rgb(25,25,25)' : 'rgb(231,231,228)',
        paper: dark ? 'rgb(33,33,33)' : 'rgb(255,255,255)',
        raised: dark ? 'rgb(40,40,41)' : 'rgb(255,255,255)',
        ink: dark ? 'rgb(244,244,241)' : 'rgb(20,20,20)',
        onInk: dark ? 'rgb(20,20,20)' : 'rgb(255,255,255)',
        sub: dark ? 'rgb(190,190,184)' : 'rgb(86,86,79)',
        mute: dark ? 'rgb(163,163,157)' : 'rgb(105,105,98)',
        line: dark ? 'rgba(255,255,255,0.1)' : 'rgba(20,20,20,0.09)',
        fill: dark ? 'rgba(255,255,255,0.055)' : 'rgb(243,243,241)',
        fill2: dark ? 'rgba(255,255,255,0.11)' : 'rgb(233,233,230)',
        shadow: dark ? '0 18px 48px -12px rgba(0,0,0,.7)' : '0 0 0 1px rgba(20,20,20,.06), 0 14px 44px -10px rgba(20,20,20,.18)',
    };
}
export type HubPalette = ReturnType<typeof useHubPalette>;

/** Two weights only. The rest of the order comes from size, place and room. */
export const plain: TextStyle = { ...Typography.default() };
export const medium: TextStyle = { ...Typography.default(), fontWeight: '500' };
export const digits: TextStyle = { fontVariant: ['tabular-nums'] };
