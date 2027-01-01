/**
 * Side-effect-free managed Markdown fence markers shared between `sharedUserEnv`
 * and `marketplaceRuntime`. Keeping these constants free of logger/configuration
 * imports avoids eager initialization crashes in lightweight unit-test mocks.
 */
export const MARKETPLACE_CATALOG_BEGIN = '<!-- YULOR-MARKETPLACE-CATALOG BEGIN -->';
export const MARKETPLACE_CATALOG_END = '<!-- YULOR-MARKETPLACE-CATALOG END -->';
export const PINNED_CONTEXTS_BEGIN = '<!-- YULOR-PINNED-CONTEXTS BEGIN -->';
export const PINNED_CONTEXTS_END = '<!-- YULOR-PINNED-CONTEXTS END -->';
export const AI_PERSONALIZATION_BEGIN = '<!-- YULOR-AI-PERSONALIZATION BEGIN -->';
export const AI_PERSONALIZATION_END = '<!-- YULOR-AI-PERSONALIZATION END -->';

/**
 * Escapes HTML comment openers and system-wrapper tags inside user-authored or catalog-provided
 * text using a fixed-point loop so nested inputs (e.g. `<!<!----`) can never reassemble a
 * managed Markdown fence (`<!-- YULOR-... -->`) or `<happy-system>` / `<yulor-system>` tag,
 * while preserving normal Markdown/Mermaid arrows (`A --> B`).
 */
export function sanitizePromptText(
    raw: string | null | undefined,
    opts: { singleLine?: boolean; stripBackticks?: boolean } = {},
): string {
    let text = String(raw ?? '');
    let prev = '';
    let guard = 0;
    while (text !== prev && guard < 8) {
        prev = text;
        guard += 1;
        text = text
            .replace(/<!--/g, '&lt;!--')
            .replace(/<(\/?(?:happy-system|yulor-system)\b)/gi, '&lt;$1');
    }
    if (opts.stripBackticks) {
        text = text.replace(/`/g, '\'');
    }
    if (opts.singleLine) {
        text = text.replace(/\s+/g, ' ');
    }
    return text.trim();
}
