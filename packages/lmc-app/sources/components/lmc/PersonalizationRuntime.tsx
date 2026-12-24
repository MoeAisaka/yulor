import { resolveUIFont, resolveCodeFont, codeAssetFont } from '@/sync/personalizationFonts';
import { getLoadedUIFontStatus, loadUIFont } from '@/utils/personalizationFontAssets';
import * as React from 'react';
import { Appearance, Platform } from 'react-native';
import * as SystemUI from 'expo-system-ui';
import { UnistylesRuntime, useUnistyles } from 'react-native-unistyles';
import { readingStyles } from '@/components/markdown/readingStyles';
import { useSetting } from '@/sync/storage';
import { lightTheme, darkTheme } from '@/theme';
import { accentColors, effectiveMotion, personalizationMetrics, type Personalization } from '@/sync/personalization';
import { usePersonalizationMotion } from '@/hooks/usePersonalizationMotion';
import { personalizationPalette, terminalChromeStyles } from '@/sync/personalizationPalette';
import { applyPersonalizationToTheme } from '@/sync/personalizationTheme';
import { setFaviconAccent } from '@/utils/web/faviconGenerator';
import { setSeasonalSkinPreference } from '@/utils/lmc/seasonalSkin';
import { measureScrollbarLane, trackScrollActivity } from '@/utils/scrollActivity';

export function ensureReadingStylesSheet(): void {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const content = readingStyles + terminalChromeStyles;
    const existing = document.head.querySelector('style[data-lmc-reading-styles="true"]');
    if (existing) {
        if (existing.textContent !== content) existing.textContent = content;
        return;
    }
    const sheet = document.createElement('style');
    sheet.dataset.lmcReadingStyles = 'true';
    sheet.textContent = content;
    document.head.appendChild(sheet);
}

const ACCENT_GLOW_RGB: Record<Personalization['accent'], { head: string; headDark: string; mid: string; tail: string }> = {
    blue: { head: '0, 96, 240', headDark: '59, 130, 246', mid: '56, 189, 248', tail: '139, 92, 246' },
    green: { head: '22, 112, 71', headDark: '52, 211, 153', mid: '45, 212, 191', tail: '16, 185, 129' },
    purple: { head: '112, 71, 198', headDark: '167, 139, 250', mid: '192, 132, 252', tail: '232, 121, 249' },
    rose: { head: '179, 53, 102', headDark: '244, 114, 182', mid: '251, 113, 133', tail: '232, 121, 249' },
    amber: { head: '180, 110, 0', headDark: '245, 158, 11', mid: '251, 191, 36', tail: '249, 115, 22' },
};

function applyWebPersonalizationCssVars(
    value: Personalization,
    isDark: boolean,
    motion: Personalization['motion'],
): void {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const root = document.documentElement;
    const palette = personalizationPalette(isDark ? darkTheme : lightTheme, value);
    const glow = ACCENT_GLOW_RGB[value.accent] ?? ACCENT_GLOW_RGB.blue;
    root.style.colorScheme = isDark ? 'dark' : 'light';
    root.style.setProperty('--colors-surface', palette.surface);
    root.style.setProperty('--lmc-prose-text', palette.text);
    root.style.setProperty('--lmc-prose-text-secondary', palette.textSecondary);
    root.style.setProperty('--lmc-scrollbar-thumb', isDark ? 'rgba(255, 255, 255, 0.24)' : 'rgba(15, 23, 42, 0.22)');
    root.style.setProperty('--lmc-scrollbar-thumb-hover', isDark ? 'rgba(255, 255, 255, 0.38)' : 'rgba(15, 23, 42, 0.38)');
    root.style.setProperty('--lmc-prose-accent', accentColors[value.accent][isDark ? 'dark' : 'light']);
    root.style.setProperty('--lmc-glow-head', glow.head);
    root.style.setProperty('--lmc-glow-head-dark', glow.headDark);
    root.style.setProperty('--lmc-glow-mid', glow.mid);
    root.style.setProperty('--lmc-glow-tail', glow.tail);
    root.style.setProperty('--yulor-focus', accentColors[value.accent][isDark ? 'dark' : 'light']);
    root.style.setProperty('--yulor-focus-soft', `color-mix(in srgb, ${accentColors[value.accent][isDark ? 'dark' : 'light']} 14%, transparent)`);
    root.style.setProperty('--yulor-feedback-ink', isDark ? '255, 255, 255' : '16, 24, 40');
    root.style.setProperty('--lmc-prose-divider', palette.divider);
    root.style.setProperty('--lmc-prose-tint', palette.surfaceHigh);
    root.dataset.lmcReadingStyle = value.readingStyle;
    root.style.setProperty('--lmc-terminal-border', palette.divider);

    for (const weight of ['regular', 'italic', 'semiBold'] as const) {
        root.style.setProperty(`--lmc-font-${weight}`, resolveUIFont(value.uiFont, weight));
        root.style.setProperty(`--lmc-code-${weight}`, resolveCodeFont(value.codeFont, value.uiFont, weight));
    }
    root.dataset.lmcChrome = value.chrome;
    if (value.chrome === 'terminal') {
        root.style.setProperty('--lmc-elevation', 'none');
        root.style.setProperty('--lmc-surface-border', 'var(--lmc-terminal-border)');
    } else {
        root.style.removeProperty('--lmc-elevation');
        root.style.removeProperty('--lmc-surface-border');
    }
    // Plex uses separate already-weighted faces; other families may only
    // have a regular face and need synthesis to preserve semantic emphasis.
    root.style.setProperty('--lmc-font-synthesis', value.uiFont === 'plex' ? 'none' : 'weight style');
    root.style.setProperty('--lmc-code-synthesis', codeAssetFont(value.codeFont, value.uiFont) === 'plex' ? 'none' : 'weight style');
    root.dataset.lmcMotion = motion;
    root.style.setProperty('--lmc-motion-duration', motion === 'off' ? '0ms' : motion === 'gentle' ? '140ms' : '220ms');
    root.style.setProperty('--lmc-motion-distance', motion === 'gentle' ? '2px' : '8px');
    const metrics = personalizationMetrics(value);
    root.style.setProperty('--lmc-text-scale', String(metrics.textScale));
    root.style.setProperty('--lmc-code-text-scale', String(metrics.codeScale));
    if (typeof metrics.customCodeFontSize === 'number') {
        root.style.setProperty('--lmc-code-font-size', `${metrics.customCodeFontSize}px`);
    } else {
        root.style.removeProperty('--lmc-code-font-size');
    }
    root.style.setProperty('--lmc-line-scale', String(metrics.lineScale));
    root.style.setProperty('--lmc-row-padding', `${metrics.rowPadding}px`);
    root.style.setProperty('--lmc-message-padding', `${metrics.messageGap / 2}px`);
    setFaviconAccent(value.accent);
}

/**
 * Synchronously apply the signed-in account's personalization, Unistyles theme,
 * and CSS variables BEFORE the main navigator mounts so refreshes never paint a
 * misaligned frame using signed-out defaults.
 */
export function applyPersonalizationImmediately(
    value: Personalization,
    themePreference: 'adaptive' | 'light' | 'dark',
    seasonalSkinPreference?: string,
): void {
    if (seasonalSkinPreference !== undefined) {
        setSeasonalSkinPreference(seasonalSkinPreference);
    }
    for (const [name, base] of [['light', lightTheme], ['dark', darkTheme]] as const) {
        UnistylesRuntime.updateTheme(name, () => applyPersonalizationToTheme(base, value));
    }
    if (Platform.OS !== 'web') {
        Appearance.setColorScheme(themePreference === 'adaptive' ? 'unspecified' : themePreference);
    }
    const activeThemeName = themePreference === 'adaptive'
        ? (Appearance.getColorScheme() === 'dark' ? 'dark' : 'light')
        : themePreference;
    if (themePreference === 'adaptive') {
        if (UnistylesRuntime.themeName !== activeThemeName) {
            UnistylesRuntime.setAdaptiveThemes(false);
            UnistylesRuntime.setTheme(activeThemeName);
        }
        UnistylesRuntime.setAdaptiveThemes(true);
        if (Platform.OS === 'web' && typeof document !== 'undefined') {
            document.documentElement.classList.remove('light', 'dark');
        }
    } else {
        UnistylesRuntime.setAdaptiveThemes(false);
        UnistylesRuntime.setTheme(themePreference);
    }
    const activeBase = activeThemeName === 'dark' ? darkTheme : lightTheme;
    const color = personalizationPalette(activeBase, value).groupped.background;
    UnistylesRuntime.setRootViewBackgroundColor(color);
    void SystemUI.setBackgroundColorAsync(color);

    if (Platform.OS === 'web') {
        ensureReadingStylesSheet();
        const reduced = typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        applyWebPersonalizationCssVars(value, activeThemeName === 'dark', effectiveMotion(value.motion, reduced));
    }
}

/** One subscription for presentation changes; no session/provider restart. */
export function PersonalizationRuntime() {
    const value = useSetting('personalization');
    const themePreference = useSetting('themePreference');
    const seasonalSkinPreference = useSetting('seasonalSkinPreference');
    const motion = usePersonalizationMotion();
    const { theme } = useUnistyles();
    React.useLayoutEffect(() => {
        setSeasonalSkinPreference(seasonalSkinPreference);
    }, [seasonalSkinPreference]);
    React.useLayoutEffect(() => {
        for (const [name, base] of [['light', lightTheme], ['dark', darkTheme]] as const) {
            UnistylesRuntime.updateTheme(name, () => applyPersonalizationToTheme(base, value));
        }
    }, [value]);
    React.useLayoutEffect(() => {
        if (Platform.OS !== 'web') {
            Appearance.setColorScheme(themePreference === 'adaptive' ? 'unspecified' : themePreference);
        }
        const activeThemeName = themePreference === 'adaptive'
            ? (Appearance.getColorScheme() === 'dark' ? 'dark' : 'light')
            : themePreference;
        if (themePreference === 'adaptive') {
            if (UnistylesRuntime.themeName !== activeThemeName) {
                UnistylesRuntime.setAdaptiveThemes(false);
                UnistylesRuntime.setTheme(activeThemeName);
            }
            UnistylesRuntime.setAdaptiveThemes(true);
            if (Platform.OS === 'web' && typeof document !== 'undefined') {
                document.documentElement.classList.remove('light', 'dark');
            }
        } else {
            UnistylesRuntime.setAdaptiveThemes(false);
            UnistylesRuntime.setTheme(themePreference);
        }
        const activeBase = activeThemeName === 'dark' ? darkTheme : lightTheme;
        const color = personalizationPalette(activeBase, value).groupped.background;
        UnistylesRuntime.setRootViewBackgroundColor(color);
        void SystemUI.setBackgroundColorAsync(color);
    }, [themePreference, value]);
    React.useLayoutEffect(() => {
        ensureReadingStylesSheet();
    }, []);
    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        document.documentElement.style.setProperty('--lmc-scrollbar-lane', `${measureScrollbarLane()}px`);
        return trackScrollActivity();
    }, []);
    React.useLayoutEffect(() => {
        applyWebPersonalizationCssVars(value, theme.dark, motion);
    }, [value, theme.dark, motion]);
    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        let current = true;
        const publish = (status: string) => {
            if (!current) return;
            document.documentElement.dataset.lmcFontStatus = status;
            window.dispatchEvent(new Event('lmc-font-status'));
        };
        const alreadyLoaded = getLoadedUIFontStatus(value.uiFont);
        if (alreadyLoaded) {
            publish(alreadyLoaded);
            return () => { current = false; };
        }
        publish('loading');
        void loadUIFont(value.uiFont).then(publish, () => publish('fallback'));
        return () => { current = false; };
    }, [value.uiFont]);
    const codeAsset = codeAssetFont(value.codeFont, value.uiFont);
    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        let current = true;
        const publish = (status: string) => {
            if (!current) return;
            document.documentElement.dataset.lmcCodeFontStatus = status;
            window.dispatchEvent(new Event('lmc-font-status'));
        };
        const alreadyLoaded = getLoadedUIFontStatus(codeAsset);
        if (alreadyLoaded) {
            publish(alreadyLoaded);
            return () => { current = false; };
        }
        publish('loading');
        void loadUIFont(codeAsset).then(publish, () => publish('fallback'));
        return () => { current = false; };
    }, [codeAsset]);
    return null;
}
