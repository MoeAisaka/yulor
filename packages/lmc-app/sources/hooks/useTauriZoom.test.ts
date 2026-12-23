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

    it('shows a scrollbar only while its scroller is hovered or moving, clear of rounded corners', () => {
        const css = readFileSync(resolve(__dirname, '../theme.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        expect(css).toMatch(/\n::-webkit-scrollbar \{\s*width: 6px;\s*height: 6px;/);
        expect(css).toMatch(/::-webkit-scrollbar-track \{\s*background: transparent;\s*margin-block: 8px;\s*margin-inline: 8px;/);
        expect(css).toMatch(/\[data-lmc-dialog="true"\] ::-webkit-scrollbar-track \{\s*margin-block-end: 14px;/);
        expect(css).toMatch(/\n::-webkit-scrollbar-thumb \{\s*background: transparent;\s*border-radius: 999px;/);
        const reveal = css.search(/:hover::-webkit-scrollbar-thumb,\s*\[data-lmc-scrolling="true"\]::-webkit-scrollbar-thumb \{\s*background: var\(--lmc-scrollbar-thumb,/);
        expect(reveal).toBeGreaterThan(-1);
        // Equal specificity: the darker thumb only wins from below.
        expect(css.indexOf('::-webkit-scrollbar-thumb:hover')).toBeGreaterThan(reveal);
        // Without a style change on the scroller itself, Chromium leaves the old bar painted.
        expect(css).toMatch(/@property --lmc-scrollbar-live \{[^}]*inherits: false;/);
        expect(css).toMatch(/\n:hover,\s*\[data-lmc-scrolling="true"\] \{\s*--lmc-scrollbar-live: 1;/);
        expect(css).toContain('scrollbar-color: transparent transparent');
        expect(css).toMatch(/:hover,\s*\[data-lmc-scrolling="true"\] \{\s*scrollbar-color: var\(--lmc-scrollbar-thumb,/);
    });

    it('lets Chromium draw the rounded scrollbar and Windows keep ClearType', () => {
        const css = readFileSync(resolve(__dirname, '../theme.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        const firefoxOnly = css.indexOf('@supports not selector(::-webkit-scrollbar)');
        expect(firefoxOnly).toBeGreaterThan(-1);
        expect(css.indexOf('scrollbar-color')).toBeGreaterThan(firefoxOnly);
        expect(css.indexOf('scrollbar-width: thin')).toBeGreaterThan(firefoxOnly);
        expect(css).toContain('var(--lmc-scrollbar-thumb,');
        expect(css.indexOf('scrollbar-width: none')).toBeLessThan(firefoxOnly); // the composer textarea only
        expect(css.match(/scrollbar-width/g)).toHaveLength(2);
        expect(css.slice(0, css.indexOf('@media (min-resolution: 2dppx)'))).not.toContain('font-smoothing');
    });

    it('never swallows browser Ctrl+wheel or trackpad pinch-zoom over the inverted chat list', () => {
        const chatList = readFileSync(resolve(__dirname, '../components/ChatList.tsx'), 'utf8');
        expect(chatList).toContain('e.stopImmediatePropagation()');
        expect(chatList).toContain("{ capture: true, passive: true }");
        expect(chatList).toContain('if (e.ctrlKey)');
        expect(chatList).not.toContain('e.ctrlKey || e.metaKey');

        const hScroll = readFileSync(resolve(__dirname, '../components/HorizontalScrollView.tsx'), 'utf8');
        expect(hScroll).toContain('if (e.ctrlKey) return;');

        const zoomHook = readFileSync(resolve(__dirname, './useTauriZoom.ts'), 'utf8');
        expect(zoomHook).toContain('WHEEL_ZOOM_THRESHOLD');
        expect(zoomHook).toContain("window.addEventListener('wheel', onWheel, { capture: true, passive: false })");
        expect(zoomHook).toContain("window.removeEventListener('wheel', onWheel, true)");

        const postinstall = readFileSync(resolve(__dirname, '../../../../scripts/postinstall.cjs'), 'utf8');
        expect(postinstall).toContain('fix-rnw-inverted-wheel-zoom.cjs');
    });
});
