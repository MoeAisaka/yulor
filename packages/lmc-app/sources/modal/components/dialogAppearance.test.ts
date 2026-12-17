import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('react-native', () => ({
    Platform: { OS: 'web', select: (v: Record<string, unknown>) => v.web ?? v.default },
}));

import { DIALOG_BUTTON_COLORS, dialogAppearance, dialogButtonTokens } from './dialogAppearance';

const sourcesDir = resolve(__dirname, '../..');

const fakeLightTheme = {
    dark: false,
    colors: {
        text: '#111111',
        textSecondary: '#666666',
        divider: '#E5E7EB',
        surface: '#FFFFFF',
        surfaceHigh: '#F3F4F6',
        shadow: { color: '#000000' },
    },
} as any;

const fakeDarkTheme = {
    ...fakeLightTheme,
    dark: true,
} as any;

describe('Yulor unified dialog button contract', () => {
    it('defines red cancel, brand-blue proceed, and white button text tokens', () => {
        expect(DIALOG_BUTTON_COLORS.cancelLight).toBe('#DC2626');
        expect(DIALOG_BUTTON_COLORS.cancelDark).toBe('#D9383A');
        expect(DIALOG_BUTTON_COLORS.primary).toBe('#0060F0');
        expect(DIALOG_BUTTON_COLORS.onButton).toBe('#FFFFFF');

        const lightTokens = dialogButtonTokens(fakeLightTheme);
        expect(lightTokens.cancelButton.backgroundColor).toBe('#DC2626');
        expect(lightTokens.primaryButton.backgroundColor).toBe('#0060F0');
        expect(lightTokens.text.color).toBe('#FFFFFF');
        expect(lightTokens.baseButton.flexBasis).toBe('auto');
        expect(lightTokens.baseButton.flexShrink).toBe(0);

        const darkTokens = dialogButtonTokens(fakeDarkTheme);
        expect(darkTokens.cancelButton.backgroundColor).toBe('#D9383A');
        expect(darkTokens.primaryButton.backgroundColor).toBe('#2B62CF');

        const webAppearance = dialogAppearance(fakeLightTheme) as any;
        expect(webAppearance.button.flexBasis).toBe('auto');
        expect(webAppearance.button.flexShrink).toBe(0);
        // Labels never break; when a row is too narrow a whole button moves to the next line.
        expect(webAppearance.buttonContainer.flexWrap).toBe('wrap');
        expect(webAppearance.buttonText.whiteSpace).toBe('nowrap');
    });

    it('prevents two-line button wrapping in dialogAppearance by avoiding flex: 0 and enforcing nowrap', () => {
        const src = readFileSync(resolve(__dirname, 'dialogAppearance.ts'), 'utf8');
        expect(src).not.toMatch(/\bflex:\s*0\b/);
        expect(src).toContain("flexBasis: 'auto'");
        expect(src).toContain('flexShrink: 0');
        expect(src).toContain("whiteSpace: 'nowrap'");
    });

    it('styles WebAlertModal and WebPromptModal with red cancel, blue proceed, single-line text, and localized defaults', () => {
        const alertSrc = readFileSync(resolve(__dirname, 'WebAlertModal.tsx'), 'utf8');
        const promptSrc = readFileSync(resolve(__dirname, 'WebPromptModal.tsx'), 'utf8');

        expect(alertSrc).toContain("buttons.length > 1 && button.style === 'cancel'");
        expect(alertSrc).toContain('isCancel ? styles.cancelButton : styles.primaryButton');
        expect(alertSrc).toContain('numberOfLines={1}');
        expect(alertSrc).toContain("t('common.cancel')");
        expect(alertSrc).toContain("t('common.ok')");

        expect(promptSrc).toContain('styles.cancelButton');
        expect(promptSrc).toContain('styles.primaryButton');
        expect(promptSrc).toContain('numberOfLines={1}');
        expect(promptSrc).toContain("t('common.cancel')");
        expect(promptSrc).toContain("t('common.ok')");
    });

    it('aligns custom dialogs and action sheets to the same red cancel / blue proceed single-line rule', () => {
        const files = [
            'components/DuplicateSheet.tsx',
            'components/ProjectAvatarCropModal.tsx',
            'components/lmc/LockedChatsPinModal.tsx',
            'components/lmc/ScheduledRoutinesDialog.tsx',
            'components/FileActionSheet.tsx',
            'components/lmc/SharedDevicesDialog.tsx',
        ];
        for (const rel of files) {
            const src = readFileSync(resolve(sourcesDir, rel), 'utf8');
            expect(src, `${rel} must prevent button label wrapping`).toContain('numberOfLines={1}');
            expect(src, `${rel} must use unified red cancel tone or dialogButtonTokens`).toMatch(/#DC2626|dialogButtonTokens/);
        }
    });

    it('keeps zh-Hans and en dialog action labels concise for single-line buttons', () => {
        const zh = readFileSync(resolve(sourcesDir, 'text/translations/zh-Hans.ts'), 'utf8');
        const en = readFileSync(resolve(sourcesDir, 'text/translations/en.ts'), 'utf8');

        expect(zh).toContain("branchCreate: '分叉'");
        expect(zh).toContain("lockedGateAction: '解锁'");
        expect(zh).toContain("contextCompactNow: '立即压缩'");
        expect(zh).toContain("contextNewHandoff: '摘要新开'");
        expect(zh).toContain("applyChanges: '应用'");

        expect(en).toContain("branchCreate: 'Branch'");
        expect(en).toContain("lockedGateAction: 'Unlock'");
        expect(en).toContain("contextCompactNow: 'Compact'");
        expect(en).toContain("contextNewHandoff: 'New handoff'");
        expect(en).toContain("applyChanges: 'Apply'");
    });
});
