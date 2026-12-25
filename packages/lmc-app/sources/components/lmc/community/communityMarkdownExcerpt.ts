/**
 * Strips common Markdown syntax into clean plain prose for compact 2–3 line feed excerpts
 * and quoted comment previews, avoiding raw `###`, `**`, backticks, or link URLs leaking into cards.
 */
export function stripMarkdownExcerpt(raw: string | null | undefined): string {
    if (!raw) return '';
    let text = raw.replace(/\r\n/g, '\n');
    // Drop fenced code delimiters while keeping brief code text readable.
    text = text.replace(/^[ \t]*(`{3,}|~{3,})[^\n]*$/gm, '');
    // Images -> alt text (or omit empty alt).
    text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
    // Links -> visible label only.
    text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
    // ATX headings (`### Title` -> `Title`) and blockquote markers (`> quote` -> `quote`).
    text = text.replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '');
    text = text.replace(/^[ \t]{0,3}(?:>[ \t]?)+/gm, '');
    // Horizontal rules.
    text = text.replace(/^[ \t]{0,3}(?:[-*_][ \t]*){3,}$/gm, ' ');
    // Task list / unordered list prefixes (`- [x] `, `- `, `* `, `+ `).
    text = text.replace(/^[ \t]*[-*+][ \t]+(?:\[[ xX]\][ \t]+)?/gm, '');
    // Protect inline code spans so emphasis stripping never mangles identifiers like `__init__` or `a * b`.
    const codeTokens: string[] = [];
    text = text.replace(/`+([^`\n]+)`+/g, (_match, inner: string) => {
        const idx = codeTokens.push(inner) - 1;
        return `\u0000CODE${idx}\u0000`;
    });
    // Bold, italic, strikethrough wrappers (require non-space inside markers to preserve math/SQL `*`).
    text = text.replace(/(\*\*|__)(?=\S)(.*?\S)\1/g, '$2');
    text = text.replace(/~~(?=\S)(.*?\S)~~/g, '$1');
    text = text.replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?!\*)/g, '$1$2');
    text = text.replace(/(^|[^\w_])_(?=\S)([^_\n]*?\S)_(?![\w_])/g, '$1$2');
    // Restore inline code text verbatim.
    text = text.replace(/\u0000CODE(\d+)\u0000/g, (_match, idx: string) => codeTokens[Number(idx)] ?? '');
    // Collapse newlines & excess whitespace into crisp single-space sentences.
    return text.replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim();
}
