import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'web', select: (options: any) => options.web ?? options.default } }));

import { darkTheme, lightTheme } from '@/theme';
import { orchestrationTone } from './orchestrationTone';
import { STOP_BUTTON_RED, STOP_BUTTON_RED_DARK } from './stopButtonRed';

const channels = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);
const luminance = (hex: string) => {
    const [r, g, b] = channels(hex).map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (high + 0.05) / (low + 0.05);
};

describe('alert red', () => {
    it.each([['light', lightTheme, STOP_BUTTON_RED], ['dark', darkTheme, STOP_BUTTON_RED_DARK]] as const)('fills the rework pill like the stop button in the %s theme, with readable print', (_name, theme, red) => {
        const pill = orchestrationTone('rejected', theme);
        expect(pill).toEqual({ bg: red, fg: '#FFFFFF' });
        expect(contrast(pill.fg, pill.bg)).toBeGreaterThan(4.5);
    });

    it('keeps the critical context figure readable beside it', () => {
        expect(lightTheme.colors.warningCritical).toBe(STOP_BUTTON_RED);
        for (const theme of [lightTheme, darkTheme]) expect(contrast(theme.colors.warningCritical, theme.colors.surface)).toBeGreaterThan(4.5);
    });
});
