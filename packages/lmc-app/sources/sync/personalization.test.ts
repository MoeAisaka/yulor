import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { UI_FONT_CHOICES, CODE_FONT_CHOICES, resolveCodeFont, resolveUIFont } from './personalizationFonts';
import { describe, it, expect } from 'vitest';
import { PersonalizationSchema, personalizationDefaults, PERSONALIZATION_PRESETS, matchingPersonalizationPreset, personalizationMetrics, effectiveMotion, motionDuration } from './personalization';
import { applyPersonalizationToTheme } from './personalizationTheme';
import { localSettingsParse, applyLocalSettings } from './localSettings';
import type { Theme } from '../theme';

describe('device-local personalization compatibility', () => {
    it('migrates old settings without resetting existing layout preferences', () => {
        const old = localSettingsParse({ themePreference: 'dark', chatWideMode: true, zenMode: true });
        expect(old.personalization).toEqual(personalizationDefaults);
        expect(personalizationDefaults).toMatchObject({
            uiFont: 'system',
            codeFont: 'system',
            textSize: 'normal',
            lineHeight: 'normal',
        });
        expect(old).toMatchObject({ themePreference: 'dark', chatWideMode: true, zenMode: true });
    });
    it('repairs an invalid field without losing the remaining preferences', () => {
        const saved = localSettingsParse({ themePreference: 'dark', personalization: { ...PERSONALIZATION_PRESETS.soft, textSize: 999, motion: 'unknown' } });
        expect(saved.themePreference).toBe('dark');
        expect(saved.personalization).toMatchObject({ accent: 'purple', lineHeight: 'relaxed', textSize: 'normal', motion: 'full' });
        expect(localSettingsParse({ zenMode: true, personalization: null })).toMatchObject({ zenMode: true, personalization: personalizationDefaults });
    });
    it('round-trips a preset and a custom override through persistence', () => {
        const settings = applyLocalSettings(localSettingsParse({}), { personalization: { ...PERSONALIZATION_PRESETS.soft, uiFont: 'serif' } });
        const restored = localSettingsParse(JSON.parse(JSON.stringify(settings)));
        expect(restored.personalization).toEqual(settings.personalization);
        expect(matchingPersonalizationPreset(restored.personalization)).toBe('custom');
    });
    it('keeps preset values valid and identifies restored defaults', () => {
        for (const [key, value] of Object.entries(PERSONALIZATION_PRESETS)) {
            expect(PersonalizationSchema.parse(value)).toEqual(value);
            expect(matchingPersonalizationPreset(value)).toBe(key);
            const metrics = personalizationMetrics(value);
            expect(metrics.sidebarWidth).toBeGreaterThanOrEqual(300);
            expect(metrics.sidebarWidth).toBeLessThanOrEqual(400);
            expect(metrics.textScale * metrics.lineScale).toBeGreaterThan(0.7);
        }
        expect(matchingPersonalizationPreset({ ...personalizationDefaults })).toBe('classic');
    });
    it('persists all new font choices without falling back to Plex', () => {
        for (const uiFont of UI_FONT_CHOICES) {
            const saved = localSettingsParse({ personalization: { ...personalizationDefaults, uiFont } });
            expect(localSettingsParse(JSON.parse(JSON.stringify(saved))).personalization.uiFont).toBe(uiFont);
        }
    });
    it('adds reading layouts to existing preferences without replacing fonts or spacing', () => {
        const old = { uiFont: 'magazine', codeFont: 'songti', lineHeight: 'relaxed', textSize: 'large' };
        expect(localSettingsParse({ personalization: old }).personalization).toMatchObject({ ...old, readingStyle: 'standard' });
        for (const readingStyle of ['standard', 'editorial', 'academic']) {
            const saved = localSettingsParse({ personalization: { ...old, readingStyle } });
            expect(localSettingsParse(JSON.parse(JSON.stringify(saved))).personalization).toMatchObject({ ...old, readingStyle });
        }
        expect(localSettingsParse({ personalization: { ...old, readingStyle: 'unknown' } }).personalization).toMatchObject({ ...old, readingStyle: 'standard' });
    });
    it('respects reduced motion even with the full preset selected', () => {
        for (const motion of ['off', 'gentle', 'full'] as const) {
            expect(motionDuration(effectiveMotion(motion, true), 260)).toBe(0);
        }
        expect(motionDuration(effectiveMotion('gentle', false), 260)).toBe(140);
        expect(motionDuration(effectiveMotion('full', false), 260)).toBe(260);
    });
    it('supports independent px chatFontSize and codeFontSize with safe bounds and backward compatibility', () => {
        // Legacy defaults preserve proportional scaling when custom px fields are omitted.
        const smallMetrics = personalizationMetrics(PersonalizationSchema.parse({ textSize: 'small' }));
        expect(smallMetrics.chatFontSize).toBe(14);
        expect(smallMetrics.textScale).toBeCloseTo(0.875);
        expect(smallMetrics.codeFontSize).toBeCloseTo(12.25);
        expect(smallMetrics.customCodeFontSize).toBeNull();

        // Explicit px values scale chat prose and code independently.
        const custom = PersonalizationSchema.parse({ chatFontSize: 13, codeFontSize: 12 });
        const customMetrics = personalizationMetrics(custom);
        expect(customMetrics.chatFontSize).toBe(13);
        expect(customMetrics.textScale).toBeCloseTo(13 / 16);
        expect(customMetrics.codeFontSize).toBe(12);
        expect(customMetrics.codeScale).toBeCloseTo(12 / 14);
        expect(customMetrics.customCodeFontSize).toBe(12);

        // Out-of-range or non-integer values safely fall back to null.
        const invalid = PersonalizationSchema.parse({ chatFontSize: 99, codeFontSize: 3 });
        expect(invalid.chatFontSize).toBeNull();
        expect(invalid.codeFontSize).toBeNull();
    });

    it('normalizes and persists independent lightBackground and darkBackground hex values with safe fallback', () => {
        const legacy = localSettingsParse({ personalization: { accent: 'green' } }).personalization;
        expect(legacy.lightBackground).toBeNull();
        expect(legacy.darkBackground).toBeNull();

        const normalized = PersonalizationSchema.parse({ lightBackground: ' #d7e9e1 ', darkBackground: '18231e' });
        expect(normalized.lightBackground).toBe('#D7E9E1');
        expect(normalized.darkBackground).toBe('#18231E');

        const shorthand = PersonalizationSchema.parse({ lightBackground: '#def', darkBackground: '#121' });
        expect(shorthand.lightBackground).toBe('#DDEEFF');
        expect(shorthand.darkBackground).toBe('#112211');

        const corrupt = PersonalizationSchema.parse({ lightBackground: 'not-a-hex', darkBackground: '#12345' });
        expect(corrupt.lightBackground).toBeNull();
        expect(corrupt.darkBackground).toBeNull();
        expect(matchingPersonalizationPreset(normalized)).toBe('custom');
    });
});

it('persists code fonts independently and resolves live inheritance for every weight', () => {
    for (const codeFont of CODE_FONT_CHOICES) {
        const saved = localSettingsParse({ personalization: { codeFont, uiFont: 'songti' } });
        expect(localSettingsParse(JSON.parse(JSON.stringify(saved))).personalization.codeFont).toBe(codeFont);
    }
    for (const weight of ['regular', 'italic', 'semiBold'] as const) {
        expect(resolveCodeFont('inherit', 'songti', weight)).toBe(resolveUIFont('songti', weight));
        expect(resolveCodeFont('inherit', 'magazine', weight)).toBe(resolveUIFont('magazine', weight));
        expect(resolveCodeFont('songti', 'plex', weight)).toBe(resolveCodeFont('songti', 'magazine', weight));
        expect(resolveCodeFont('plex', 'songti', weight)).toContain('IBMPlexMono');
    }
});

describe('font stacks', () => {
    it('defaults to the system fonts and lists them first', () => {
        expect(UI_FONT_CHOICES[0]).toBe('system');
        expect(CODE_FONT_CHOICES[0]).toBe('system');
        expect(new Set(CODE_FONT_CHOICES).size).toBe(CODE_FONT_CHOICES.length);
    });
    it('keeps a saved MiSans choice instead of moving it to the new default', () => {
        expect(localSettingsParse({ personalization: { uiFont: 'misans', codeFont: 'misans' } }).personalization)
            .toMatchObject({ uiFont: 'misans', codeFont: 'misans' });
        expect(resolveUIFont('misans', 'regular')).toBe(`"LMC MiSans", ${resolveUIFont('system', 'regular')}`);
    });
    it('never leaves Windows without a Segoe UI, YaHei UI or monospace fallback', () => {
        expect(resolveUIFont('system', 'regular')).toBe('-apple-system, BlinkMacSystemFont, "Segoe UI Variable", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif');
        expect(resolveUIFont('plex', 'semiBold')).toMatch(/^"IBMPlexSans-SemiBold", .*"Segoe UI".*"Microsoft YaHei UI", sans-serif$/);
        expect(resolveCodeFont('system', 'system', 'regular')).toBe('"Cascadia Mono", "JetBrains Mono", ui-monospace, "SFMono-Regular", Menlo, Consolas, "PingFang SC", "Microsoft YaHei UI", monospace');
        for (const font of ['plex', 'sarasa', 'jetbrains'] as const) {
            const stack = resolveCodeFont(font, 'system', 'regular');
            expect(stack).toMatch(/"Cascadia Mono", Consolas, "PingFang SC", "Microsoft YaHei UI", monospace$/);
            expect(stack).not.toContain('SimSun');
        }
    });
});

describe('personalization theme derivation & mount order', () => {
    const baseTheme = (dark: boolean) => ({
        dark,
        personalization: personalizationMetrics(personalizationDefaults),
        colors: {
            text: dark ? '#ffffff' : '#000000',
            textSecondary: dark ? '#8e8e93' : '#49454f',
            textLink: dark ? '#70A7FF' : '#0060F0',
            surface: dark ? '#212121' : '#ffffff',
            surfaceHigh: dark ? '#2c2c2e' : '#f8f8f8',
            surfaceHighest: dark ? '#38383a' : '#f0f0f0',
            surfacePressed: dark ? '#2c2c2e' : '#f0f0f2',
            surfaceSelected: dark ? '#2c2c2e' : '#eaeaea',
            divider: dark ? '#38383a' : '#eaeaea',
            processSurface: dark ? '#1e1e1e' : '#f9f9fa',
            processGroupBorder: dark ? '#38383a' : '#e2e2e5',
            agentMessageText: dark ? '#ffffff' : '#000000',
            agentEventText: dark ? '#8e8e93' : '#49454f',
            header: { background: dark ? '#18171c' : '#ffffff', tint: dark ? '#ffffff' : '#18171c' },
            groupped: { background: dark ? '#1E1E1E' : '#F5F5F5', sectionTitle: '#8e8e93' },
            input: { background: dark ? '#2c2c2e' : '#f5f5f5', text: dark ? '#ffffff' : '#000000', placeholder: '#8e8e93' },
            glass: {
                background: '#000', backgroundStrong: '#000', backgroundSubtle: '#000',
                overlay: '#000', overlayTint: '#000', border: '#000', divider: '#000',
                highlight: '#000', shadow: '#000', tint: '#000', backdrop: ['#000', '#000', '#000'],
                glowPrimary: '#000', glowSecondary: '#000',
            },
            switch: { track: { active: '#0060F0', inactive: '#ccc' }, thumb: { active: '#fff', inactive: '#fff' } },
            radio: { active: '#0060F0', inactive: '#ccc', dot: '#0060F0' },
        },
    }) as unknown as Theme;

    it('derives dark & light Terminal TUI palette, accent, and layout metrics', () => {
        const darkTerminal = applyPersonalizationToTheme(baseTheme(true), PERSONALIZATION_PRESETS.terminal);
        expect(darkTerminal.colors.surface).toBe('#11191D');
        expect(darkTerminal.colors.text).toBe('#D9E7DC');
        expect(darkTerminal.colors.groupped.background).toBe('#0C1215');
        expect(darkTerminal.colors.textLink).toBe('#6DD6A4');
        expect(darkTerminal.personalization.sidebarWidth).toBe(360);

        const lightTerminal = applyPersonalizationToTheme(baseTheme(false), PERSONALIZATION_PRESETS.terminal);
        expect(lightTerminal.colors.surface).toBe('#FAFCF9');
        expect(lightTerminal.colors.text).toBe('#203729');
        expect(lightTerminal.colors.groupped.background).toBe('#EDF2EC');
        expect(lightTerminal.colors.textLink).toBe('#167047');

        const clearTheme = applyPersonalizationToTheme(baseTheme(true), PERSONALIZATION_PRESETS.clear);
        expect(clearTheme.personalization).toMatchObject({ sidebarWidth: 400, contentWidth: 720, textScale: 1.125 });

        const classic = applyPersonalizationToTheme(baseTheme(true), personalizationDefaults);
        expect(classic.colors.surface).toBe('#212121');
        expect(classic.colors.groupped.background).toBe('#1E1E1E');
        expect(classic.colors.textLink).toBe('#70A7FF');
    });

    it('mounts PersonalizationRuntime after providers in _layout.tsx so useUnistyles listeners register first', () => {
        const layoutSource = readFileSync(resolve(__dirname, '../app/_layout.tsx'), 'utf8');
        const returnBlock = layoutSource.slice(layoutSource.lastIndexOf('return ('));
        const providersIdx = returnBlock.indexOf('{providers}');
        const runtimeIdx = returnBlock.indexOf('<PersonalizationRuntime');
        expect(providersIdx).toBeGreaterThan(-1);
        expect(runtimeIdx).toBeGreaterThan(providersIdx);
    });
});
