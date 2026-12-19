/**
 * Formats that are text on disk and have a viewer of their own. They keep the
 * Preview | Code | Edit switch in the workspace panel.
 */
const KINDS = ['ipynb', 'har', 'diff', 'structured', 'log', 'mermaid', 'excalidraw', 'drawio', 'eml', 'ics', 'vcf', 'subtitle'] as const;
export type RichTextKind = (typeof KINDS)[number];

export function isRichTextKind(kind: string | null | undefined): kind is RichTextKind {
    return (KINDS as readonly (string | null | undefined)[]).includes(kind);
}
