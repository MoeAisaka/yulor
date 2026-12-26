import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    Platform: { OS: 'web', select: (options: Record<string, unknown>) => ('web' in options ? options.web : options.default) },
}));

import { darkTheme, lightTheme } from './theme';

function luminance(hex: string): number {
    const [r, g, b] = [1, 3, 5].map((start) => {
        const channel = parseInt(hex.slice(start, start + 2), 16) / 255;
        return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (high + 0.05) / (low + 0.05);
}

const read = (file: string) => fs.readFileSync(path.resolve(__dirname, file), 'utf8');

describe('surface and ink hierarchy', () => {
    it('steps dark surfaces up from the canvas and light ones down from white', () => {
        const dark = darkTheme.colors;
        const darkSteps = [dark.groupped.background, dark.surface, dark.surfaceHigh, dark.surfaceHighest].map((color) => luminance(String(color)));
        expect(darkSteps).toEqual([...darkSteps].sort((a, b) => a - b));
        expect(new Set(darkSteps).size).toBe(4);
        expect(luminance(String(dark.divider))).toBeGreaterThan(luminance(String(dark.surface)));

        const light = lightTheme.colors;
        const lightSteps = [light.surface, light.surfaceHigh, light.surfaceHighest].map((color) => luminance(String(color)));
        expect(lightSteps).toEqual([...lightSteps].sort((a, b) => b - a));
        expect(luminance(String(light.groupped.background))).toBeLessThan(luminance(String(light.surface)));
    });

    it('keeps every ink and code color readable on the surfaces it sits on', () => {
        for (const { colors } of [lightTheme, darkTheme]) {
            for (const surface of [colors.groupped.background, colors.surface, colors.surfaceHigh, colors.surfaceHighest]) {
                expect(contrast(colors.text, String(surface))).toBeGreaterThanOrEqual(7);
                expect(contrast(String(colors.textSecondary), String(surface))).toBeGreaterThanOrEqual(4.5);
            }
            for (const ink of [
                colors.syntaxKeyword, colors.syntaxString, colors.syntaxComment, colors.syntaxNumber, colors.syntaxFunction, colors.syntaxDefault,
                colors.syntaxBracket1, colors.syntaxBracket2, colors.syntaxBracket3, colors.syntaxBracket4, colors.syntaxBracket5,
            ]) expect(contrast(ink, String(colors.surfaceHigh)), ink).toBeGreaterThanOrEqual(4.5);
        }
    });
});

describe('progressive disclosure of row actions', () => {
    const css = read('interaction.css');

    it('hides them only where a mouse can bring them back, by opacity alone', () => {
        const rest = css.indexOf('[data-yulor-action-host] [data-yulor-action-reveal] { opacity: 0; }');
        expect(rest).toBeGreaterThan(-1);
        const media = css.lastIndexOf('@media', rest);
        expect(css.slice(media, rest)).toMatch(/^@media \(hover: hover\) and \(pointer: fine\) \{\s*$/);
        expect(css).toContain('[data-yulor-action-host]:hover [data-yulor-action-reveal]');
        expect(css).toContain('[data-yulor-action-host]:focus-within [data-yulor-action-reveal]');
        for (const [, body] of css.matchAll(/\[data-yulor-action-reveal\][^{}]*\{([^}]*)\}/g)) {
            expect(body).not.toMatch(/display|width|height|margin|visibility/);
        }
    });

    it('gives every revealed group a host, and leaves Copy and the time outside it', () => {
        for (const file of ['components/MessageView.tsx', 'components/lmc/PinnedProjectSection.tsx']) {
            const source = read(file);
            expect(source, file).toContain("yulorActionHost: 'true'");
            expect(source, file).toContain("yulorActionReveal: 'true'");
        }
        const row = read('components/MessageView.tsx').split('testID="message-response-actions"')[1].split('</View> : null}')[0];
        const reveal = row.indexOf('{...ACTION_REVEAL}');
        expect(row.indexOf('<MessageCopyButton')).toBeLessThan(reveal);
        expect(row.indexOf('{timestampNode}')).toBeLessThan(reveal);
        expect(row.indexOf('<MessageBranchButton')).toBeGreaterThan(reveal);
    });

    it('takes the hidden scroll pill out of reach as well as out of sight', () => {
        expect(css).toMatch(/\[data-yulor-scroll-pill="hidden"\] \{[^}]*visibility: hidden;[^}]*pointer-events: none;/);
        expect(read('components/ChatList.tsx')).toContain("yulorScrollPill: props.visible ? 'shown' : 'hidden'");
    });
});
