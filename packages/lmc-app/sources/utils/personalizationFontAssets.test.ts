import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** A page whose stylesheet requests all answer 404. */
function stubDocument() {
    const requested: string[] = [];
    vi.stubGlobal('document', {
        head: {
            querySelector: () => null,
            appendChild: (link: { href: string; onerror: () => void }) => { requested.push(link.href); queueMicrotask(() => link.onerror()); },
        },
        createElement: () => ({ remove() {} }),
        fonts: { load: vi.fn(async () => []) },
    });
    return requested;
}

describe('loadUIFont', () => {
    beforeEach(() => { vi.resetModules(); });
    afterEach(() => { vi.unstubAllGlobals(); });

    it('answers fallback when a font is not part of the build, and does not keep asking', async () => {
        const requested = stubDocument();
        const { loadUIFont, getLoadedUIFontStatus } = await import('./personalizationFontAssets');
        for (const font of ['misans', 'jetbrains', 'songti'] as const) {
            await expect(loadUIFont(font)).resolves.toBe('fallback');
        }
        const count = requested.length;
        await expect(loadUIFont('misans')).resolves.toBe('fallback');
        expect(requested).toHaveLength(count);
        expect(getLoadedUIFontStatus('misans')).toBeNull();
    });

    it('asks past a cached 404, and at once when the font is chosen again', async () => {
        const requested = stubDocument();
        const { loadUIFont, clearUIFontRetryCooldown, getLoadedUIFontStatus } = await import('./personalizationFontAssets');
        await loadUIFont('misans');
        expect(requested).toEqual(['/fonts/personalization-v2/misans.css?r=3']);
        clearUIFontRetryCooldown('misans');
        await loadUIFont('misans');
        expect(requested).toHaveLength(2);

        // The local-only Claude face settles on `fallback` for good, until it is chosen again.
        vi.stubGlobal('document', { ...document, head: { querySelector: () => ({}), appendChild: () => {} } });
        await expect(loadUIFont('claude')).resolves.toBe('fallback');
        expect(getLoadedUIFontStatus('claude')).toBe('fallback');
        clearUIFontRetryCooldown('claude');
        expect(getLoadedUIFontStatus('claude')).toBeNull();

        // A font that loaded stays loaded.
        await loadUIFont('system');
        clearUIFontRetryCooldown('system');
        expect(getLoadedUIFontStatus('system')).toBe('ready');
    });

    it('needs no files for the system default', async () => {
        const requested = stubDocument();
        const { loadUIFont } = await import('./personalizationFontAssets');
        await expect(loadUIFont('system')).resolves.toBe('ready');
        expect(requested).toEqual([]);
    });
});
