import { parseMarkdownBlock } from "./parseMarkdownBlock"
import type { FollowupOption } from './parseFollowupDirective';
import type { MarketplaceRecommendRef } from './parseMarketplaceRecommend';

export type MarkdownParseOptions = {
    followups?: boolean;
    /** Parse raw HTML `<img ...>` tags into inline image blocks (disabled in user plain-text bubbles). */
    allowHtmlImg?: boolean;
    /** Keep the semantic tone of `<span>` / `<font>` text (disabled in user plain-text bubbles). */
    allowTones?: boolean;
    /** Parse sandboxed `lmc-ui` interactive HTML fences (disabled in untrusted user-authored community posts). */
    allowInteractive?: boolean;
    /** Parse `yulor-recommend` Capability Marketplace recommendation blocks (enabled in assistant chat only). */
    allowRecommendations?: boolean;
};

export type CalloutKind = 'note' | 'tip' | 'important' | 'warning' | 'caution';
export type TableColumnAlignment = 'left' | 'center' | 'right' | null;

export type MarkdownInlineImage = {
    alt: string;
    url: string;
    fromLink?: boolean;
};

export type MarkdownListItem = {
    depth: number;
    spans: MarkdownSpan[];
    checked?: boolean;
    number?: number;
    images?: MarkdownInlineImage[];
};

export type MarkdownNumberedListItem = {
    number: number;
    depth: number;
    spans: MarkdownSpan[];
    checked?: boolean;
    bullet?: boolean;
    images?: MarkdownInlineImage[];
};

export type MarkdownBlock = {
    type: 'text'
    content: MarkdownSpan[]
} | {
    type: 'quote',
    content: string
} | {
    type: 'callout',
    kind: CalloutKind,
    title: string | null,
    content: string
} | {
    type: 'header'
    level: 1 | 2 | 3 | 4 | 5 | 6
    content: MarkdownSpan[]
} | {
    type: 'list',
    items: MarkdownListItem[]
} | {
    type: 'numbered-list',
    items: MarkdownNumberedListItem[]
} | {
    type: 'code-block',
    language: string | null,
    content: string
} | {
    type: 'mermaid',
    content: string
} | {
    type: 'math',
    content: string
} | {
    /** D30: a sandboxed page the engine answered with, or a reference to one it wrote earlier. */
    type: 'interactive',
    id: string | null,
    title: string | null,
    ref: string | null,
    html: string,
    closed: boolean
} | {
    /** In-session Capability Marketplace recommendation card emitted by an assistant. */
    type: 'marketplace-recommend',
    items: MarketplaceRecommendRef[],
    closed: boolean
} | {
    type: 'horizontal-rule'
} | {
    type: 'options',
    items: string[]
} | {
    type: 'followups',
    items: FollowupOption[]
} | {
    type: 'table',
    headers: MarkdownSpan[][],
    rows: MarkdownSpan[][][],
    alignments?: TableColumnAlignment[]
} | {
    type: 'details',
    summary: MarkdownSpan[],
    content: string,
    open: boolean
} | {
    type: 'image',
    alt: string,
    url: string,
    fromLink?: boolean
}

export type MarkdownSpanStyle = 'italic' | 'bold' | 'semibold' | 'code' | 'strikethrough' | 'small' | 'underline' | 'sup' | 'sub' | 'mark';

/** The whole palette for coloured prose. Anything else a reply asks for is ignored. */
export type MarkdownSpanTone = 'accent' | 'success' | 'warning' | 'danger' | 'muted';

export type MarkdownSpan = {
    styles: MarkdownSpanStyle[],
    text: string,
    url: string | null,
    math?: 'inline' | 'display',
    tone?: MarkdownSpanTone,
}

export function parseMarkdown(markdown: string, options: MarkdownParseOptions = {}) {
    return parseMarkdownBlock(markdown, options);
}
