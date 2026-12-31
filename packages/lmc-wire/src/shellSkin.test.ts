import { describe, expect, it } from 'vitest';
import { ShellSkinConfigSchema } from './shellSkin';

const palette = (bg: string, ink: string) => ({
    canvasBg: bg, canvasText: ink, canvasTextMuted: ink, sidebarBg: bg,
    sidebarActiveBg: ink, sidebarActiveText: bg, accent: ink, accentText: bg,
    composerBg: bg, composerBorder: ink, headerBg: bg, headerTint: ink,
});

describe('shell skin surface polarity', () => {
    const light = palette('#ffffff', '#000000');
    const dark = palette('#000000', '#ffffff');
    it('accepts the nearest grey on each side of the 0.179 boundary', () => {
        expect(ShellSkinConfigSchema.safeParse({
            light: palette('#767676', '#000000'), dark: palette('#757575', '#ffffff'),
        }).success).toBe(true);
    });
    it.each(['canvasBg', 'sidebarBg', 'composerBg', 'headerBg'])('checks both themes at %s even when text passes AA', key => {
        for (const [scheme, swapped] of [['light', dark], ['dark', light]] as const) {
            const result = ShellSkinConfigSchema.safeParse({ light, dark, [scheme]: swapped });
            expect(result.error?.issues.some(issue => issue.path.join('.') === scheme + '.' + key)).toBe(true);
            expect(result.error?.issues).toHaveLength(4);
        }
    });
});
