import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    HOTSPOT_INLINE_PADDING_X,
    HOTSPOT_INLINE_RADIUS,
    HOTSPOT_MENU_PADDING_X,
    HOTSPOT_ROW_PADDING_X,
    HOTSPOT_ROW_RADIUS,
    iconActionFrame,
    textActionFrame,
} from './interactionGeometry';

const componentsDir = resolve(__dirname);

describe('Yulor hotspot overlay geometry contract', () => {
    it('keeps shared hotspot radius and horizontal inset tokens positive and symmetric', () => {
        expect(HOTSPOT_ROW_RADIUS).toBe(10);
        expect(HOTSPOT_ROW_PADDING_X).toBe(12);
        expect(HOTSPOT_MENU_PADDING_X).toBe(10);
        expect(HOTSPOT_INLINE_RADIUS).toBe(8);
        expect(HOTSPOT_INLINE_PADDING_X).toBe(8);
        expect(iconActionFrame.borderRadius).toBe(HOTSPOT_INLINE_RADIUS);
        expect(textActionFrame.borderRadius).toBe(HOTSPOT_INLINE_RADIUS);
        expect(textActionFrame.paddingHorizontal).toBe(HOTSPOT_INLINE_PADDING_X);
    });

    it('gives flat settings items rounded corners and symmetric horizontal padding instead of 0px flush edges', () => {
        const itemSrc = readFileSync(resolve(componentsDir, 'Item.tsx'), 'utf8');
        const groupSrc = readFileSync(resolve(componentsDir, 'ItemGroup.tsx'), 'utf8');
        const settingsSrc = readFileSync(resolve(componentsDir, 'lmc/settings/LmcSettingsDialog.tsx'), 'utf8');

        expect(itemSrc).not.toMatch(/flatContainer:\s*\{[^}]*paddingHorizontal:\s*0\b/);
        expect(itemSrc).toContain('paddingHorizontal: HOTSPOT_ROW_PADDING_X');
        expect(itemSrc).toContain('borderRadius: HOTSPOT_ROW_RADIUS');
        expect(groupSrc).toContain('flatTopDivider');
        expect(settingsSrc).toMatch(/result:\s*\{[^}]*paddingHorizontal:\s*12[^}]*borderRadius:\s*10/);
    });

    it('keeps sidebar, menus, and inline tool headers free of duplicate web JS hover fills and asymmetric/zero insets', () => {
        const pickerSrc = readFileSync(resolve(componentsDir, 'lmc/PickerMenu.tsx'), 'utf8');
        const listSrc = readFileSync(resolve(componentsDir, 'lmc/DeviceEngineSessionList.tsx'), 'utf8');
        const accountRowSrc = readFileSync(resolve(componentsDir, 'lmc/AccountSettingsRow.tsx'), 'utf8');
        const toolViewSrc = readFileSync(resolve(componentsDir, 'tools/ToolView.tsx'), 'utf8');
        const toolGroupSrc = readFileSync(resolve(componentsDir, 'ToolGroupView.tsx'), 'utf8');
        const paletteSrc = readFileSync(resolve(componentsDir, 'CommandPalette/CommandPaletteItem.tsx'), 'utf8');

        expect(pickerSrc).not.toContain('onHoverIn');
        expect(listSrc).toMatch(/row:\s*\{[^}]*paddingHorizontal:\s*10/);
        expect(listSrc).toMatch(/hubHeader:\s*\{[^}]*flexDirection:\s*'row'[^}]*alignItems:\s*'center'[^}]*paddingHorizontal:\s*10/);
        expect(listSrc).not.toContain('hovered ? styles.rowPressed');
        expect(accountRowSrc).toMatch(/row:\s*\{[^}]*paddingHorizontal:\s*10/);
        expect(toolViewSrc).not.toMatch(/compactHeader:\s*\{[^}]*paddingHorizontal:\s*0\b/);
        expect(toolGroupSrc).toMatch(/toolSummaryRow:\s*\{[^}]*paddingHorizontal:\s*PROCESS_CONTENT_INSET[^}]*borderRadius:\s*PROCESS_SURFACE_FRAME\.borderRadius/);
        expect(paletteSrc).not.toContain('#F8F8F8');
    });
});
