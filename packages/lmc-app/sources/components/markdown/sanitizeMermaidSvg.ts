/**
 * Strict defense-in-depth sanitizer for Mermaid-generated SVG markup before
 * rendering into the authenticated Web DOM.
 *
 * - Strips active, scripting, SMIL animation, and form elements.
 * - Strips all `on*` event handlers, `srcdoc`, and `formaction` attributes.
 * - Normalizes ASCII control characters / whitespace before checking URL
 *   attributes against a tight allowlist (`#fragment`, `https://`, `http://`,
 *   `mailto:`), restricting `<use>` strictly to same-document `#fragment` refs.
 * - Preserves Mermaid's inline `<style>` and `style` rules for diagram colors
 *   and `#marker` references while stripping `@import`, `@font-face`, external
 *   or scheme-based `url(...)`, `expression(...)`, `-moz-binding`, and `behavior`.
 */

const FORBIDDEN_TAG_NAMES = [
    'script',
    'iframe',
    'frame',
    'object',
    'embed',
    'portal',
    'fencedframe',
    'base',
    'meta',
    'link',
    'applet',
    'audio',
    'video',
    'animate',
    'animatetransform',
    'animatemotion',
    'set',
    'form',
    'input',
    'button',
    'textarea',
    'select',
    'option',
    'handler',
] as const;

const FORBIDDEN_TAG_SET: ReadonlySet<string> = new Set(FORBIDDEN_TAG_NAMES);
const FORBIDDEN_TAGS_PATTERN = FORBIDDEN_TAG_NAMES.join('|');
const VALID_SVG_TAG_RE = /^[a-z][a-z0-9:_-]*$/i;

const URL_ATTR_NAMES = new Set([
    'href',
    'xlink:href',
    'src',
    'action',
    'formaction',
    'poster',
    'data',
    'background',
]);

const SAFE_FRAGMENT_RE = /^#[A-Za-z0-9_.:-]+$/;

function decodeBasicHtmlEntities(input: string): string {
    return input
        .replace(/&#x([0-9a-f]+);?/gi, (_m, hex: string) => {
            const cp = parseInt(hex, 16);
            return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
        })
        .replace(/&#([0-9]+);?/g, (_m, dec: string) => {
            const cp = parseInt(dec, 10);
            return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
        })
        .replace(/&colon;?/gi, ':')
        .replace(/&tab;?/gi, '\t')
        .replace(/&newline;?/gi, '\n');
}

function decodeCssEscapes(css: string): string {
    return css
        .replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_m, hex: string) => {
            const cp = parseInt(hex, 16);
            if (!Number.isFinite(cp) || cp === 0 || cp > 0x10ffff) return '';
            return String.fromCodePoint(cp);
        })
        .replace(/\\([^\r\n0-9a-fA-F])/g, '$1');
}

/**
 * Sanitizes Mermaid `<style>` blocks and inline `style` attributes while
 * preserving diagram geometry, theme colors, and local `#marker` references.
 */
export function sanitizeMermaidCss(css: string): string {
    if (typeof css !== 'string' || !css) return '';
    let cleaned = css
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\*[\s\S]*$/g, '');
    // Decode CSS backslash escapes twice to defeat layered obfuscation like `\75 rl(`.
    cleaned = decodeCssEscapes(decodeCssEscapes(cleaned));
    cleaned = cleaned
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
        // Strip `<` after escape decoding so decoded `\3c /style` can never break out of `<style>` (preserves CSS `>` child combinators).
        .replace(/</g, '')
        .replace(/@(?:import|charset|namespace)\b[^;{}]*(?:;|$)/gi, '')
        .replace(/@font-face\s*\{[^}]*\}/gi, '')
        .replace(/expression\s*\((?:[^()]|\([^()]*\))*\)/gi, 'none')
        .replace(/expression\s*\([^;{}]*/gi, 'none')
        .replace(/-moz-binding\s*:[^;{}]*;?/gi, '')
        .replace(/behavior\s*:[^;{}]*;?/gi, '')
        .replace(/url\s*\(\s*((?:'[^']*'|"[^"]*"|[^)])*)\)/gi, (_match, rawArg: string) => {
            const unquoted = rawArg.trim().replace(/^['"]|['"]$/g, '').trim();
            return SAFE_FRAGMENT_RE.test(unquoted) ? `url(${unquoted})` : 'none';
        })
        .replace(/url\s*\((?!#[A-Za-z0-9_.:-]+\))[^;{}]*/gi, 'none');
    return cleaned.trim();
}

function isSafeMermaidUrl(rawValue: string, tagName: string, decodeEntities: boolean): boolean {
    const decoded = decodeEntities ? decodeBasicHtmlEntities(rawValue) : rawValue;
    const normalized = decoded.replace(/[\u0000-\u0020\u007f]+/g, '');
    if (!normalized) return false;
    if (tagName === 'use') {
        return SAFE_FRAGMENT_RE.test(normalized);
    }
    if (normalized.startsWith('#')) return true;
    return /^(?:https?:\/\/|mailto:)/i.test(normalized);
}

function sanitizeSvgWithoutDom(svg: string): string {
    const pairedForbiddenRe = new RegExp(
        `<(?:${FORBIDDEN_TAGS_PATTERN})\\b[^>]*>[\\s\\S]*?<\\/(?:${FORBIDDEN_TAGS_PATTERN})\\s*>`,
        'gi',
    );
    const singleForbiddenRe = new RegExp(`<(?:${FORBIDDEN_TAGS_PATTERN})\\b[^>]*\\/?>`, 'gi');
    const closingForbiddenRe = new RegExp(`<\\/(?:${FORBIDDEN_TAGS_PATTERN})\\s*>`, 'gi');

    let out = svg;
    for (let pass = 0; pass < 6; pass++) {
        const next = out
            .replace(pairedForbiddenRe, '')
            .replace(singleForbiddenRe, '')
            .replace(closingForbiddenRe, '');
        if (next === out) break;
        out = next;
    }

    // Sanitize <style> contents while preserving Mermaid theme rules.
    out = out.replace(/<style\b([^>]*)>([\s\S]*?)<\/style\s*>/gi, (_m, rawAttrs: string, css: string) => {
        const safeCss = sanitizeMermaidCss(css);
        if (!safeCss) return '';
        const safeAttrs = rawAttrs.replace(/\son[a-z0-9_-]*\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
        return `<style${safeAttrs}>${safeCss}</style>`;
    });
    // Strip any dangling unclosed <style> tag (one with no closing </style> after it).
    out = out.replace(/<style\b[^>]*>(?![\s\S]*<\/style\s*>)[\s\S]*$/gi, '');

    // Sanitize attributes on every remaining opening tag (including `/` attribute separators like `<svg/onload=...>`).
    out = out.replace(/<([a-zA-Z][a-zA-Z0-9:_-]*)([\s/][^>]*?)?(\/?)>/g, (_tag, tagName: string, rawAttrs: string | undefined, selfClose: string) => {
        if (!rawAttrs) return `<${tagName}${selfClose}>`;
        const lowerTag = tagName.toLowerCase();
        const attrRe = /(?:[\s/]+)([a-zA-Z_:][a-zA-Z0-9:._-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`/]+)))?/g;
        const kept: string[] = [];
        let match: RegExpExecArray | null;
        while ((match = attrRe.exec(rawAttrs)) !== null) {
            const attrName = match[1];
            const lowerName = attrName.toLowerCase();
            const hasValue = match[2] !== undefined || match[3] !== undefined || match[4] !== undefined;
            const rawVal = match[2] ?? match[3] ?? match[4] ?? '';

            if (lowerName.startsWith('on') || lowerName === 'srcdoc' || lowerName === 'formaction') {
                continue;
            }
            if (lowerName === 'style') {
                const safeCss = sanitizeMermaidCss(decodeBasicHtmlEntities(rawVal));
                if (safeCss) {
                    kept.push(`${attrName}="${safeCss.replace(/"/g, '&quot;')}"`);
                }
                continue;
            }
            if (URL_ATTR_NAMES.has(lowerName)) {
                if (!hasValue || !isSafeMermaidUrl(rawVal, lowerTag, true)) {
                    continue;
                }
            }
            kept.push(match[0].replace(/^[\s/]+/, ''));
        }
        return kept.length > 0 ? `<${tagName} ${kept.join(' ')}${selfClose}>` : `<${tagName}${selfClose}>`;
    });

    return out;
}

export function sanitizeMermaidSvg(svg: string): string {
    if (typeof svg !== 'string' || !svg.trim()) return '';
    if (typeof document === 'undefined') {
        return sanitizeSvgWithoutDom(svg);
    }
    const template = document.createElement('template');
    template.innerHTML = svg;

    // Walk all elements case-insensitively (SVG tags like <animateTransform> are
    // case-sensitive in CSS selectors) and also drop malformed/bogus tag names
    // such as `<scr<script>` that HTML5 parsers can emit during error recovery.
    for (const el of Array.from(template.content.querySelectorAll('*'))) {
        const lowerTag = el.tagName.toLowerCase();
        if (FORBIDDEN_TAG_SET.has(lowerTag) || !VALID_SVG_TAG_RE.test(el.tagName)) {
            el.remove();
            continue;
        }
        if (lowerTag === 'style') {
            const safeCss = sanitizeMermaidCss(el.textContent ?? '');
            if (!safeCss) {
                el.remove();
            } else {
                el.textContent = safeCss;
            }
            continue;
        }
        for (const attr of Array.from(el.attributes)) {
            const name = attr.name.toLowerCase();
            if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction') {
                el.removeAttribute(attr.name);
                continue;
            }
            if (name === 'style') {
                const safeCss = sanitizeMermaidCss(attr.value);
                if (!safeCss) {
                    el.removeAttribute(attr.name);
                } else if (safeCss !== attr.value) {
                    el.setAttribute(attr.name, safeCss);
                }
                continue;
            }
            if (URL_ATTR_NAMES.has(name)) {
                if (!isSafeMermaidUrl(attr.value, lowerTag, false)) {
                    el.removeAttribute(attr.name);
                }
            }
        }
    }
    return template.innerHTML;
}
