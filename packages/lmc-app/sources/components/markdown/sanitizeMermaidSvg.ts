/**
 * Strict defense-in-depth sanitizer for Mermaid-generated SVG markup before
 * rendering into the authenticated Web DOM. Strips active elements, inline
 * event handlers (`on*`), and dangerous URL schemes (`javascript:`, `vbscript:`,
 * `data:text/html`, etc.) even if a diagram directive attempts to bypass Mermaid's
 * strict mode.
 */
export function sanitizeMermaidSvg(svg: string): string {
    if (typeof svg !== 'string' || !svg.trim()) return '';
    if (typeof document === 'undefined') {
        return svg
            .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
            .replace(/<(?:iframe|frame|object|embed|portal|fencedframe|base|meta|link|applet)\b[^>]*>[\s\S]*?<\/(?:iframe|frame|object|embed|portal|fencedframe|base|meta|link|applet)>/gi, '')
            .replace(/<(?:iframe|frame|object|embed|portal|fencedframe|base|meta|link|applet)\b[^>]*\/?>/gi, '')
            .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
            .replace(/\s(?:href|xlink:href|src|action|formaction)\s*=\s*(?:"\s*(?:javascript|vbscript|file|data\s*:\s*(?:text\/html|application\/|image\/svg\+xml))[^"]*"|'\s*(?:javascript|vbscript|file|data\s*:\s*(?:text\/html|application\/|image\/svg\+xml))[^']*')/gi, '');
    }
    const template = document.createElement('template');
    template.innerHTML = svg;
    const forbiddenTags = 'script, iframe, frame, object, embed, portal, fencedframe, base, meta, link, applet, audio, video';
    template.content.querySelectorAll(forbiddenTags).forEach((el) => el.remove());
    const dangerousUrlRe = /^\s*(?:javascript|vbscript|file|data\s*:\s*(?:text\/html|application\/|image\/svg\+xml))/i;
    const allElements = template.content.querySelectorAll('*');
    allElements.forEach((el) => {
        for (const attr of Array.from(el.attributes)) {
            const name = attr.name.toLowerCase();
            if (name.startsWith('on') || name === 'srcdoc') {
                el.removeAttribute(attr.name);
                continue;
            }
            if (name === 'href' || name === 'xlink:href' || name === 'src' || name === 'action' || name === 'formaction') {
                if (dangerousUrlRe.test(attr.value)) {
                    el.removeAttribute(attr.name);
                }
            }
        }
    });
    return template.innerHTML;
}
