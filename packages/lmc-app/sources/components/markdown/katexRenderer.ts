import katex from 'katex';

const MAX_RENDER_CACHE = 512;
const renderCache = new Map<string, string>();

/**
 * Render LaTeX to KaTeX HTML + accessible MathML string (`throwOnError: false`, `trust: false`).
 * Isolated in its own module so `katex` (~262KB) is lazy-loaded only when a conversation
 * actually contains math formulas.
 */
export function renderMathToHtml(latex: string, displayMode: boolean): string {
    const key = `${displayMode ? 'D' : 'I'}:${latex}`;
    const cached = renderCache.get(key);
    if (cached !== undefined) return cached;

    const html = katex.renderToString(latex, {
        displayMode,
        throwOnError: false,
        strict: 'ignore',
        trust: false,
    });

    if (renderCache.size >= MAX_RENDER_CACHE) {
        const oldest = renderCache.keys().next().value;
        if (oldest !== undefined) renderCache.delete(oldest);
    }
    renderCache.set(key, html);
    return html;
}
