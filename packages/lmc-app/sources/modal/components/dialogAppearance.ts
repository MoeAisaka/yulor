import { Platform } from 'react-native';
import type { Theme } from '@/theme';
import { lmcElevation, lmcSurfaceBorder } from '@/components/lmc/elevation';

/** Unified Yulor dialog button palette: red cancel, brand-blue proceed, white text. */
export const DIALOG_BUTTON_COLORS = {
    cancelLight: '#DC2626',
    cancelDark: '#D9383A',
    primary: '#0060F0',
    primaryDark: '#2B62CF',
    onButton: '#FFFFFF',
} as const;

export function dialogButtonTokens(theme: Theme) {
    const cancelBackground = theme.dark ? DIALOG_BUTTON_COLORS.cancelDark : DIALOG_BUTTON_COLORS.cancelLight;
    const primaryBackground = theme.dark ? DIALOG_BUTTON_COLORS.primaryDark : DIALOG_BUTTON_COLORS.primary;
    const nowrapWeb = Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {};
    return {
        cancelBackground,
        primaryBackground,
        textColor: DIALOG_BUTTON_COLORS.onButton,
        baseButton: {
            flexGrow: 0,
            flexShrink: 0,
            flexBasis: 'auto' as const,
            minHeight: 36,
            minWidth: 68,
            paddingHorizontal: 16,
            paddingVertical: 8,
            borderRadius: 10,
            alignItems: 'center' as const,
            justifyContent: 'center' as const,
        },
        cancelButton: {
            backgroundColor: cancelBackground,
        },
        primaryButton: {
            backgroundColor: primaryBackground,
        },
        text: {
            fontSize: 13.5,
            lineHeight: 18,
            color: DIALOG_BUTTON_COLORS.onButton,
            flexShrink: 0,
            ...nowrapWeb,
        },
    };
}

/** Same spacing, radius and elevation as LMC's settings and menus. */
export function dialogAppearance(theme: Theme) {
    const tokens = dialogButtonTokens(theme);
    if (Platform.OS !== 'web') {
        return {
            cancelButton: tokens.cancelButton,
            primaryButton: tokens.primaryButton,
            buttonText: tokens.text,
        };
    }
    return {
        container: { width: 400, maxWidth: 'calc(100vw - 32px)' as any, borderRadius: 20, ...lmcElevation(theme, 4), ...lmcSurfaceBorder(theme) },
        content: { paddingHorizontal: 24, paddingTop: 22, paddingBottom: 18, alignItems: 'stretch' as const },
        title: { fontSize: 18, lineHeight: 26, textAlign: 'left' as const, marginBottom: 4 },
        message: { fontSize: 14, lineHeight: 21, textAlign: 'left' as const, color: theme.colors.textSecondary },
        input: { minHeight: 44, height: 44, borderRadius: 10, paddingHorizontal: 12 },
        buttonContainer: { borderTopWidth: 0, paddingHorizontal: 20, paddingBottom: 18, gap: 10, justifyContent: 'flex-end' as const, alignItems: 'center' as const, flexWrap: 'nowrap' as const },
        button: { ...tokens.baseButton, backgroundColor: tokens.primaryBackground },
        cancelButton: tokens.cancelButton,
        primaryButton: tokens.primaryButton,
        buttonText: tokens.text,
        buttonSeparator: { display: 'none' as const },
    };
}
