import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
}));

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BROWSER_APP_ZOOM, browserAppNeedsZoom, getBrowserAppZoomValue } from './useTauriZoom';

describe('useTauriZoom browser defaults', () => {
    it('keeps browser web zoom fixed at 1x', () => {
        expect(BROWSER_APP_ZOOM).toBe(1);
        expect(getBrowserAppZoomValue()).toBe('1');
    });

    it('applies no CSS zoom at 100%, while the page keeps its layout sizing', () => {
        expect(browserAppNeedsZoom()).toBe(false);
        expect(browserAppNeedsZoom(1.1)).toBe(true);
        const css = readFileSync(resolve(__dirname, '../theme.css'), 'utf8');
        expect(css).toMatch(/html\.lmc-app-shell body \{[^}]*--lmc-layout-width/);
        expect(css).not.toMatch(/lmc-app-shell[^{]*\{[^}]*zoom:/);
    });

    it('lets Chromium draw the rounded scrollbar and Windows keep ClearType', () => {
        const css = readFileSync(resolve(__dirname, '../theme.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        const firefoxOnly = css.indexOf('@supports not selector(::-webkit-scrollbar)');
        expect(firefoxOnly).toBeGreaterThan(-1);
        expect(css.indexOf('scrollbar-color')).toBeGreaterThan(firefoxOnly);
        expect(css.indexOf('scrollbar-width: thin')).toBeGreaterThan(firefoxOnly);
        expect(css).toContain('var(--lmc-scrollbar-thumb,');
        expect(css.slice(0, css.indexOf('@media (min-resolution: 2dppx)'))).not.toContain('font-smoothing');
    });
});
