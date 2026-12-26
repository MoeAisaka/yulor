import * as z from 'zod';

export const BASE_CHAT_FONT_SIZE = 16;
export const MIN_CHAT_FONT_SIZE = 12;
export const MAX_CHAT_FONT_SIZE = 22;
export const BASE_CODE_FONT_SIZE = 14;
export const MIN_CODE_FONT_SIZE = 11;
export const MAX_CODE_FONT_SIZE = 20;
export const TEXT_SIZE_PRESET_PX = { small: 14, normal: 16, large: 18 } as const;

export function clampChatFontSize(value: number): number {
    if (!Number.isFinite(value)) return BASE_CHAT_FONT_SIZE;
    return Math.max(MIN_CHAT_FONT_SIZE, Math.min(MAX_CHAT_FONT_SIZE, Math.round(value)));
}

export function clampCodeFontSize(value: number): number {
    if (!Number.isFinite(value)) return BASE_CODE_FONT_SIZE;
    return Math.max(MIN_CODE_FONT_SIZE, Math.min(MAX_CODE_FONT_SIZE, Math.round(value)));
}

const SURFACE_HEX_RE = /^#?[0-9a-fA-F]{6}$/;
const SURFACE_SHORT_HEX_RE = /^#?[0-9a-fA-F]{3}$/;

/** Normalizes a #RRGGBB (or #RGB) hex color to uppercase #RRGGBB, or null when empty/invalid. */
export function normalizeSurfaceBackgroundHex(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (SURFACE_HEX_RE.test(trimmed)) {
        const body = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
        return `#${body.toUpperCase()}`;
    }
    if (SURFACE_SHORT_HEX_RE.test(trimmed)) {
        const body = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
        return `#${body.split('').map((c) => c + c).join('').toUpperCase()}`;
    }
    return null;
}

export type SurfaceBackgroundPresetId =
    | 'default'
    | 'bgEyeCareGreen'
    | 'bgBeanGreen'
    | 'bgWarmPaper'
    | 'bgSoftSky'
    | 'bgSoftStone'
    | 'bgDeepPine'
    | 'bgWarmCharcoal'
    | 'bgMidnightSlate'
    | 'bgDeepPlum'
    | 'bgSoftGraphite';

export interface SurfaceBackgroundPreset {
    readonly id: SurfaceBackgroundPresetId;
    readonly hex: string | null;
    readonly swatch: string;
}

export const SURFACE_BACKGROUND_PRESETS: Record<'light' | 'dark', readonly SurfaceBackgroundPreset[]> = {
    light: [
        { id: 'default', hex: null, swatch: '#FFFFFF' },
        { id: 'bgEyeCareGreen', hex: '#D7E9E1', swatch: '#D7E9E1' },
        { id: 'bgBeanGreen', hex: '#DCECE2', swatch: '#DCECE2' },
        { id: 'bgWarmPaper', hex: '#F5EFE0', swatch: '#F5EFE0' },
        { id: 'bgSoftSky', hex: '#E6EFF8', swatch: '#E6EFF8' },
        { id: 'bgSoftStone', hex: '#ECEEF2', swatch: '#ECEEF2' },
    ],
    dark: [
        { id: 'default', hex: null, swatch: '#212121' },
        { id: 'bgDeepPine', hex: '#18231E', swatch: '#18231E' },
        { id: 'bgWarmCharcoal', hex: '#221F1C', swatch: '#221F1C' },
        { id: 'bgMidnightSlate', hex: '#171D28', swatch: '#171D28' },
        { id: 'bgDeepPlum', hex: '#1E1A26', swatch: '#1E1A26' },
        { id: 'bgSoftGraphite', hex: '#26282B', swatch: '#26282B' },
    ],
};

export function defaultSurfaceSwatch(dark: boolean): string {
    return dark ? SURFACE_BACKGROUND_PRESETS.dark[0].swatch : SURFACE_BACKGROUND_PRESETS.light[0].swatch;
}

// Device-local presentation only. Never sent to an Agent or used as execution settings.
export const PersonalizationSchema = z.object({
    chrome: z.enum(['standard', 'terminal']).catch('standard'),
    motion: z.enum(['off', 'gentle', 'full']).catch('full'),
    uiFont: z.enum(['plex', 'system', 'serif', 'songti', 'magazine', 'claude', 'misans', 'wenkai', 'newsreader', 'sourceSerif', 'sarasa']).catch('system'),
    codeFont: z.enum(['plex', 'system', 'inherit', 'serif', 'songti', 'magazine', 'claude', 'misans', 'wenkai', 'newsreader', 'sourceSerif', 'sarasa', 'jetbrains']).catch('system'),
    readingStyle: z.enum(['standard', 'editorial', 'academic']).catch('standard'),
    textSize: z.enum(['small', 'normal', 'large']).catch('normal'),
    chatFontSize: z.number().int().min(MIN_CHAT_FONT_SIZE).max(MAX_CHAT_FONT_SIZE).nullable().catch(null),
    codeFontSize: z.number().int().min(MIN_CODE_FONT_SIZE).max(MAX_CODE_FONT_SIZE).nullable().catch(null),
    lineHeight: z.enum(['compact', 'normal', 'relaxed']).catch('normal'),
    accent: z.enum(['blue', 'green', 'purple', 'rose', 'amber']).catch('blue'),
    lightBackground: z.preprocess(
        (v) => (v === null || v === undefined || v === '' ? null : normalizeSurfaceBackgroundHex(v)),
        z.string().regex(/^#[0-9A-F]{6}$/).nullable(),
    ).catch(null),
    darkBackground: z.preprocess(
        (v) => (v === null || v === undefined || v === '' ? null : normalizeSurfaceBackgroundHex(v)),
        z.string().regex(/^#[0-9A-F]{6}$/).nullable(),
    ).catch(null),
    density: z.enum(['compact', 'comfortable']).catch('comfortable'),
    sidebarWidth: z.enum(['narrow', 'normal', 'wide']).catch('normal'),
    contentWidth: z.enum(['reading', 'standard']).catch('standard'),
});
export type Personalization = z.infer<typeof PersonalizationSchema>;
export const personalizationDefaults = Object.freeze(PersonalizationSchema.parse({}));
export function migrateLegacyMisansPersonalization(value: Personalization): Personalization {
    const uiFont = value.uiFont === 'misans' ? 'system' : value.uiFont;
    const codeFont = value.codeFont === 'misans' ? 'system' : value.codeFont;
    if (uiFont === value.uiFont && codeFont === value.codeFont) {
        return value;
    }
    return { ...value, uiFont, codeFont };
}
export const PERSONALIZATION_PRESETS = {
    classic: { ...personalizationDefaults },
    focus: { ...personalizationDefaults, motion: 'off', density: 'compact', sidebarWidth: 'narrow' },
    soft: { ...personalizationDefaults, motion: 'gentle', accent: 'purple', lineHeight: 'relaxed' },
    clear: { ...personalizationDefaults, motion: 'gentle', textSize: 'large', lineHeight: 'relaxed', sidebarWidth: 'wide', contentWidth: 'reading' },
    journal: { ...personalizationDefaults, motion: 'gentle', uiFont: 'newsreader', codeFont: 'jetbrains', readingStyle: 'editorial', contentWidth: 'reading' },
    scholar: { ...personalizationDefaults, motion: 'gentle', uiFont: 'sourceSerif', codeFont: 'sarasa', readingStyle: 'academic', contentWidth: 'reading' },
    terminal: { ...personalizationDefaults, chrome: 'terminal', motion: 'off', uiFont: 'sarasa', codeFont: 'sarasa', accent: 'green', density: 'compact' },
} as const satisfies Record<string, Personalization>;
export type PersonalizationPreset = keyof typeof PERSONALIZATION_PRESETS;
export function matchingPersonalizationPreset(value: Personalization): PersonalizationPreset | 'custom' {
    return (Object.keys(PERSONALIZATION_PRESETS) as PersonalizationPreset[]).find(key =>
        Object.keys(personalizationDefaults).every(field => value[field as keyof Personalization] === PERSONALIZATION_PRESETS[key][field as keyof Personalization])
    ) ?? 'custom';
}
export function personalizationMetrics(value: Personalization) {
    const chatFontSize = value.chatFontSize ?? TEXT_SIZE_PRESET_PX[value.textSize];
    const textScale = chatFontSize / BASE_CHAT_FONT_SIZE;
    const codeFontSize = value.codeFontSize ?? Math.round(BASE_CODE_FONT_SIZE * textScale * 100) / 100;
    const codeScale = codeFontSize / BASE_CODE_FONT_SIZE;
    return {
        accent: value.accent,
        hasCustomLightBackground: value.lightBackground !== null,
        hasCustomDarkBackground: value.darkBackground !== null,
        textScale,
        chatFontSize,
        codeScale,
        codeFontSize,
        customCodeFontSize: value.codeFontSize,
        lineScale: { compact: 0.9, normal: 1, relaxed: 1.2 }[value.lineHeight],
        rowPadding: value.density === 'compact' ? 4 : 8,
        messageGap: value.density === 'compact' ? 0 : 4,
        sidebarWidth: { narrow: 300, normal: 360, wide: 400 }[value.sidebarWidth],
        contentWidth: value.contentWidth === 'reading' ? 720 : 910,
    };
}
export const accentColors = {
    blue: { light: '#0060F0', dark: '#70A7FF' },
    green: { light: '#167047', dark: '#6DD6A4' },
    purple: { light: '#7047C6', dark: '#BDA0FF' },
    rose: { light: '#B33566', dark: '#FF9ABD' },
    amber: { light: '#946200', dark: '#EFC36C' },
} as const;
/** The logo surface, light to deep around the accent itself; `dot` tints the stroke that joins the stem. */
export const brandLogoPalettes = {
    blue: { start: '#2F7DFF', end: '#0050D6', dot: '#D4E4FF' },
    green: { start: '#26915F', end: '#0F5A3A', dot: '#D3F0E1' },
    purple: { start: '#8C63E3', end: '#5831AB', dot: '#E7DDFC' },
    rose: { start: '#D24A81', end: '#93214C', dot: '#FBDFE9' },
    amber: { start: '#B97E0C', end: '#7A5000', dot: '#FBEBC6' },
} as const satisfies Record<Personalization['accent'], { start: string; end: string; dot: string }>;
export function effectiveMotion(motion: Personalization['motion'], reduced: boolean): Personalization['motion'] {
    return reduced ? 'off' : motion;
}
export function motionDuration(motion: Personalization['motion'], fullDuration: number) {
    return motion === 'off' ? 0 : motion === 'gentle' ? Math.min(140, fullDuration) : fullDuration;
}
