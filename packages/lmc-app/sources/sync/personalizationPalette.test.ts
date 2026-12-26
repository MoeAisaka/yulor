import { describe, it, expect, vi } from 'vitest';
vi.mock('react-native', () => ({Platform: {OS: 'web', select: (options: Record<string, unknown>) => options.web ?? options.default}}));
import { lightTheme, darkTheme } from '../theme';
import { PERSONALIZATION_PRESETS, PersonalizationSchema, SURFACE_BACKGROUND_PRESETS, personalizationDefaults } from './personalization';
import { personalizationPalette, resolveModeSafeBackground } from './personalizationPalette';
import { localSettingsParse } from './localSettings';

function contrast(a: string, b: string) {
    const luminance = (hex: string) => hex.slice(1).match(/../g)!.map(v => parseInt(v, 16) / 255)
        .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
        .reduce((total, v, i) => total + v * [0.2126, 0.7152, 0.0722][i], 0);
    const x = luminance(a), y = luminance(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
describe('terminal presentation keeps identity and semantic colors unchanged', () => {
    it.each([lightTheme, darkTheme])('restores the complete base palette and preserves safety colors', base => {
        const snapshot = JSON.stringify(base);
        const terminal = personalizationPalette(base, PERSONALIZATION_PRESETS.terminal);
        for (const key of ['status', 'permission', 'permissionButton', 'diff'] as const) expect(terminal[key]).toEqual(base.colors[key]);
        for (const bg of [terminal.surface, terminal.surfaceHigh, terminal.groupped.background]) {
            expect(contrast(terminal.text, bg)).toBeGreaterThanOrEqual(4.5);
            expect(contrast(terminal.textSecondary, bg)).toBeGreaterThanOrEqual(4.5);
        }
        expect(personalizationPalette(base, PERSONALIZATION_PRESETS.classic)).toEqual(base.colors);
        expect(JSON.stringify(base)).toEqual(snapshot);
    });
    it('repairs old or corrupt styles without changing unrelated preferences', () => {
        expect(PersonalizationSchema.parse({accent: 'rose'})).toMatchObject({chrome: 'standard', accent: 'rose'});
        const restored = localSettingsParse({themePreference: 'dark', chatWideMode: true, personalization: {...PERSONALIZATION_PRESETS.terminal, chrome: 'invalid'}});
        expect(restored).toMatchObject({themePreference: 'dark', chatWideMode: true, personalization: {chrome: 'standard', uiFont: 'sarasa', accent: 'green'}});
        expect(localSettingsParse(JSON.parse(JSON.stringify({personalization: PERSONALIZATION_PRESETS.terminal}))).personalization).toEqual(PERSONALIZATION_PRESETS.terminal);
    });
});

describe('per-mode custom and eye-care surface backgrounds', () => {
    it('applies every light and dark preset unaltered while preserving WCAG AA contrast and semantic tokens', () => {
        for (const preset of SURFACE_BACKGROUND_PRESETS.light) {
            if (!preset.hex) continue;
            const value = { ...personalizationDefaults, lightBackground: preset.hex };
            const light = personalizationPalette(lightTheme, value);
            const dark = personalizationPalette(darkTheme, value);
            expect(light.surface).toBe(preset.hex);
            expect(light.header.background).toBe(preset.hex);
            expect(dark).toEqual(darkTheme.colors);
            for (const key of ['status', 'permission', 'permissionButton', 'diff'] as const) {
                expect(light[key]).toEqual(lightTheme.colors[key]);
            }
            for (const bg of [light.surface, light.surfaceHigh, light.surfaceHighest, light.surfacePressed, light.surfaceSelected, light.input.background, light.groupped.background]) {
                expect(contrast(light.text, bg)).toBeGreaterThanOrEqual(4.5);
                expect(contrast(light.textSecondary, bg)).toBeGreaterThanOrEqual(4.5);
            }
            expect(contrast(light.textLink, light.surface)).toBeGreaterThanOrEqual(4.5);
        }
        for (const preset of SURFACE_BACKGROUND_PRESETS.dark) {
            if (!preset.hex) continue;
            const value = { ...personalizationDefaults, darkBackground: preset.hex };
            const dark = personalizationPalette(darkTheme, value);
            const light = personalizationPalette(lightTheme, value);
            expect(dark.surface).toBe(preset.hex);
            expect(dark.header.background).toBe(preset.hex);
            expect(light).toEqual(lightTheme.colors);
            for (const key of ['status', 'permission', 'permissionButton', 'diff'] as const) {
                expect(dark[key]).toEqual(darkTheme.colors[key]);
            }
            for (const bg of [dark.surface, dark.surfaceHigh, dark.surfaceHighest, dark.surfacePressed, dark.surfaceSelected, dark.input.background, dark.groupped.background]) {
                expect(contrast(dark.text, bg)).toBeGreaterThanOrEqual(4.5);
                expect(contrast(dark.textSecondary, bg)).toBeGreaterThanOrEqual(4.5);
            }
            expect(contrast(dark.textLink, dark.surface)).toBeGreaterThanOrEqual(4.5);
        }
    });

    it('keeps extreme custom colors readable by clamping luminance into the active mode band', () => {
        const clampedLight = resolveModeSafeBackground('#000000', false);
        expect(clampedLight?.clamped).toBe(true);
        const light = personalizationPalette(lightTheme, { ...personalizationDefaults, lightBackground: '#000000' });
        for (const bg of [light.surface, light.surfaceHigh, light.surfacePressed, light.surfaceSelected, light.input.background, light.groupped.background]) {
            expect(contrast(light.text, bg)).toBeGreaterThanOrEqual(4.5);
            expect(contrast(light.textSecondary, bg)).toBeGreaterThanOrEqual(4.5);
        }

        const clampedDark = resolveModeSafeBackground('#FFFFFF', true);
        expect(clampedDark?.clamped).toBe(true);
        const clampedMidDark = resolveModeSafeBackground('#4B6978', true);
        expect(clampedMidDark?.clamped).toBe(true);
        for (const rawDark of ['#FFFFFF', '#4B6978']) {
            const dark = personalizationPalette(darkTheme, { ...personalizationDefaults, darkBackground: rawDark });
            // The softened default ink is pushed brighter when the surface behind it is lifted.
            expect(contrast(dark.text, '#000000')).toBeGreaterThan(contrast(darkTheme.colors.text, '#000000'));
            expect(dark.text).not.toBe(dark.textSecondary);
            for (const bg of [dark.surface, dark.surfaceHigh, dark.surfaceHighest, dark.surfacePressed, dark.surfaceSelected, dark.input.background, dark.groupped.background]) {
                expect(contrast(dark.text, bg)).toBeGreaterThanOrEqual(4.5);
                expect(contrast(dark.textSecondary, bg)).toBeGreaterThanOrEqual(4.5);
            }
        }

        expect(resolveModeSafeBackground('#D7E9E1', false)).toEqual({ hex: '#D7E9E1', clamped: false });
        expect(resolveModeSafeBackground('#18231E', true)).toEqual({ hex: '#18231E', clamped: false });
    });
});
