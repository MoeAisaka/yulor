import { describe, expect, it } from 'vitest';
import {
    DEFAULT_SHELL_SKIN_TOKENS, isMainShellPath, overlayColors, resolveShellSkin, safeShellSkinBackgroundOpacity, shellSkinColors, shellSkinContrast, shellSkinCssVars, shellSkinIssues, SHELL_SKIN_TEXT_PAIRS, SHELL_SKIN_TOKEN_KEYS,
    type ShellSkinConfig, type ShellSkinRegion,
} from './shellSkin';

const file = (ext = 'png') => `${'a'.repeat(32)}.${ext}`;
const config = (over: Partial<ShellSkinConfig> = {}): ShellSkinConfig => ({ light: { ...DEFAULT_SHELL_SKIN_TOKENS.light }, dark: { ...DEFAULT_SHELL_SKIN_TOKENS.dark }, ...over });

describe('shell skin contrast', () => {
    it('measures WCAG contrast', () => {
        expect(shellSkinContrast('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
        expect(shellSkinContrast('#767676', '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
        expect(shellSkinContrast('#777777', '#FFFFFF')).toBeLessThan(4.5);
        expect(shellSkinContrast('red', '#FFFFFF')).toBe(0);
    });

    it('starts from two palettes of twelve colours that pass every check', () => {
        expect(SHELL_SKIN_TOKEN_KEYS).toHaveLength(12);
        expect(shellSkinIssues(config())).toEqual([]);
    });

    it.each(SHELL_SKIN_TEXT_PAIRS)('refuses %s that cannot be read on %s, in either mode', (ink, ground) => {
        for (const scheme of ['light', 'dark'] as const) {
            const broken = config();
            broken[scheme][ink] = broken[scheme][ground];
            expect(shellSkinIssues(broken)).toContainEqual(expect.objectContaining({ kind: 'contrast', scheme, ink, ground }));
            expect(resolveShellSkin(broken, 'light')).toBeNull();
            expect(resolveShellSkin(broken, 'dark')).toBeNull();
        }
    });

    it('falls back to the stock look for a colour that is not one, a missing palette and light grounds in dark mode', () => {
        const bad = config();
        bad.light.accent = 'url(x)';
        expect(resolveShellSkin(bad, 'dark')).toBeNull();
        expect(resolveShellSkin({ light: DEFAULT_SHELL_SKIN_TOKENS.light } as ShellSkinConfig, 'light')).toBeNull();
        expect(resolveShellSkin(config({ dark: { ...DEFAULT_SHELL_SKIN_TOKENS.light } }), 'dark')).toBeNull();
        expect(resolveShellSkin(null, 'light')).toBeNull();
    });
});

describe('shell skin artwork', () => {
    it('caps the picture at 18%, the veil at 45% and the sticker at 72 px', () => {
        const skin = resolveShellSkin(config({ backgroundImageFile: file(), backgroundOpacity: 1, readabilityScrim: 1, cornerStickerFile: file('webp'), cornerStickerSize: 400 }), 'light')!;
        expect(skin.background!.opacity).toBeLessThanOrEqual(0.18);
        expect(skin.background!.scrim).toBe(0.45);
        expect(skin.sticker).toMatchObject({ size: 72, position: 'bottom-right' });
    });

    it('weakens a picture until its worst pixel leaves the text readable', () => {
        const tokens = { ...DEFAULT_SHELL_SKIN_TOKENS.light, canvasBg: '#FFFFFF', canvasText: '#000000', canvasTextMuted: '#767676' };
        expect(safeShellSkinBackgroundOpacity(tokens, 0.18, 0)).toBeLessThan(0.02);
        expect(safeShellSkinBackgroundOpacity({ ...tokens, canvasTextMuted: '#000000' }, 0.18, 0)).toBe(0.18);
    });

    it('takes only stored shop files', () => {
        expect(resolveShellSkin(config({ backgroundImageFile: '../secret.png', cornerStickerFile: 'https://example.com/a.png' }), 'light')).toMatchObject({ background: null, sticker: null });
    });
});

describe('where a shell skin reaches', () => {
    it.each(['/', '/new', '/new/', '/session/abc'])('dresses %s', (path) => expect(isMainShellPath(path)).toBe(true));
    it.each(['/settings', '/settings/appearance', '/resources', '/briefings', '/marketplace', '/automation', '/session/abc/files', '/session/abc/info', '/session/recent', '/newer', '', null].filter((path) => path))('leaves %s alone', (path) => expect(isMainShellPath(path)).toBe(false));

    it('lays colours over a theme without changing it', () => {
        const base = { surface: '#111111', other: '#222222', header: { background: '#333333', extra: '#444444' } };
        const out = overlayColors(base, { surface: '#FFFFFF', header: { background: '#EEEEEE' } });
        expect(out).toEqual({ surface: '#FFFFFF', other: '#222222', header: { background: '#EEEEEE', extra: '#444444' } });
        expect(base.surface).toBe('#111111');
        expect(base.header.background).toBe('#333333');
    });

    it('keeps the scrolled header on its checked ground when a tint would take the text below the minimum', () => {
        const light = { ...DEFAULT_SHELL_SKIN_TOKENS.light, headerBg: '#FFFFFF', headerTint: '#767676' };
        const skin = resolveShellSkin(config({ light }), 'light')!;
        expect(skin).not.toBeNull();
        expect(shellSkinContrast('#767676', '#FAFAFA')).toBeLessThan(4.5);
        const colors = shellSkinColors(skin, 'header');
        for (const ground of [colors.surface, colors.surfaceHigh, colors.surfaceHighest, colors.surfacePressed, colors.surfaceSelected]) {
            for (const ink of [colors.text, colors.textSecondary, colors.header.tint]) expect(shellSkinContrast(ink, ground)).toBeGreaterThanOrEqual(4.5);
        }
    });

    it('checks the main text on a tinted ground too, not only the quiet one', () => {
        const light = { ...DEFAULT_SHELL_SKIN_TOKENS.light, canvasBg: '#FFFFFF', canvasText: '#767676', canvasTextMuted: '#333333' };
        const colors = shellSkinColors(resolveShellSkin(config({ light, }), 'light') ?? { scheme: 'light', tokens: light }, 'canvas');
        expect(shellSkinContrast(colors.text, colors.surfaceHigh)).toBeGreaterThanOrEqual(4.5);
    });

    it('keeps text readable on every ground it derives', () => {
        for (const scheme of ['light', 'dark'] as const) {
            const skin = resolveShellSkin(config(), scheme)!;
            for (const region of ['sidebar', 'canvas', 'header', 'composer'] as ShellSkinRegion[]) {
                const colors = shellSkinColors(skin, region);
                for (const ground of [colors.surface, colors.surfaceHigh]) {
                    expect(shellSkinContrast(colors.text, ground)).toBeGreaterThanOrEqual(4.5);
                    expect(shellSkinContrast(colors.textSecondary, ground)).toBeGreaterThanOrEqual(4.5);
                }
            }
            expect(shellSkinCssVars(shellSkinColors(skin, 'canvas'))).toMatchObject({ '--colors-surface': skin.tokens.canvasBg, '--colors-text-secondary': skin.tokens.canvasTextMuted, '--colors-groupped-section-title': skin.tokens.canvasTextMuted });
        }
    });
});
