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
export const brandLogoPalettes = {
    blue: { start: '#4C55ED', end: '#147DE2', dot: '#8DF3DC' },
    green: { start: '#1F9D68', end: '#0F6B43', dot: '#A7F3D0' },
    purple: { start: '#8356E8', end: '#5A32B8', dot: '#F0ABFC' },
    rose: { start: '#DC3B76', end: '#9E2154', dot: '#FBCFE8' },
    amber: { start: '#CC7406', end: '#944F00', dot: '#FDE68A' },
} as const satisfies Record<Personalization['accent'], { start: string; end: string; dot: string }>;
export function effectiveMotion(motion: Personalization['motion'], reduced: boolean): Personalization['motion'] {
    return reduced ? 'off' : motion;
}
export function motionDuration(motion: Personalization['motion'], fullDuration: number) {
    return motion === 'off' ? 0 : motion === 'gentle' ? Math.min(140, fullDuration) : fullDuration;
}
