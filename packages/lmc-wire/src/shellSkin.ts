import { z } from 'zod';

const SAFE_SHOP_ASSET_NAME_RE = /^[a-f0-9]{24,64}\.(png|webp|gif|jpg)$/;
const color = z.string().regex(/^#[a-f0-9]{6}$/i);
const pairs = [
    ['canvasText', 'canvasBg'], ['canvasTextMuted', 'canvasBg'],
    ['canvasText', 'sidebarBg'], ['canvasTextMuted', 'sidebarBg'],
    ['sidebarActiveText', 'sidebarActiveBg'], ['accentText', 'accent'],
    ['canvasText', 'composerBg'], ['canvasTextMuted', 'composerBg'], ['headerTint', 'headerBg'],
] as const;

function luminance(hex: string) {
    const channel = (i: number) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

const surfaces = ['canvasBg', 'sidebarBg', 'composerBg', 'headerBg'] as const;
const palette = (scheme: 'light' | 'dark') => z.object({
    canvasBg: color, canvasText: color, canvasTextMuted: color,
    sidebarBg: color, sidebarActiveBg: color, sidebarActiveText: color,
    accent: color, accentText: color, composerBg: color, composerBorder: color,
    headerBg: color, headerTint: color,
}).strict().superRefine((tokens, ctx) => {
    // The shell keeps system icon colours, even when a skin overrides the text.
    for (const ground of surfaces) {
        if ((luminance(tokens[ground]) > 0.179) !== (scheme === 'light'))
            ctx.addIssue({ code: 'custom', path: [ground], message: 'Expected a ' + scheme + ' surface' });
    }
    for (const [ink, ground] of pairs) {
        const a = luminance(tokens[ink]), b = luminance(tokens[ground]);
        if ((Math.max(a,b) + 0.05) / (Math.min(a,b) + 0.05) < 4.5)
            ctx.addIssue({ code: 'custom', path: [ink], message: 'Contrast with ' + ground + ' must be at least 4.5:1' });
    }
});

export const ShellSkinConfigSchema = z.object({
    light: palette('light'), dark: palette('dark'),
    backgroundImageFile: z.string().regex(SAFE_SHOP_ASSET_NAME_RE).nullable().optional(),
    backgroundOpacity: z.number().min(0).max(0.18).optional(),
    readabilityScrim: z.number().min(0).max(0.45).optional(),
    cornerStickerFile: z.string().regex(SAFE_SHOP_ASSET_NAME_RE).nullable().optional(),
    cornerStickerSize: z.number().int().min(24).max(72).optional(),
    cornerStickerPosition: z.enum(['top-right','bottom-right']).optional(),
}).strict();
export type ShellSkinConfig = z.infer<typeof ShellSkinConfigSchema>;
