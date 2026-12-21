import type { CalloutKind } from './parseMarkdown';
import { escapeHtml, markdownToPlainText, markdownToRichHtml } from './markdownToRichHtml';

/** A quote or callout card, as the copy actions need it. */
export type QuoteSource =
    | { kind: 'quote'; content: string }
    | {
        kind: 'callout';
        callout: CalloutKind;
        /** What the author wrote after `[!NOTE]`; null when the card shows its default label. */
        title: string | null;
        /** What the card shows. */
        label: string;
        content: string;
    };

const OPTIONS = { followups: false } as const;

export function quotePlainText(source: QuoteSource): string {
    const body = markdownToPlainText(source.content, OPTIONS);
    if (source.kind === 'quote') return body;
    return body.trim() ? `${source.label}\n\n${body}` : source.label;
}

export function quoteRichHtml(source: QuoteSource): string {
    if (source.kind === 'quote') return markdownToRichHtml(source.content, OPTIONS);
    const title = `<p><strong>${escapeHtml(source.label)}</strong></p>`;
    return source.content.trim() ? title + markdownToRichHtml(source.content, OPTIONS) : title;
}

/**
 * A quote comes out as its own text, ready to paste into a prompt or a chat. A callout keeps its
 * GitHub syntax, since without the marker it would lose what kind of note it is.
 */
export function quoteMarkdown(source: QuoteSource): string {
    if (source.kind === 'quote') return source.content.trim();
    const header = `> [!${source.callout.toUpperCase()}]${source.title ? ` ${source.title}` : ''}`;
    const body = source.content.trim();
    return body ? [header, ...body.split(/\r?\n/).map((line) => (line ? `> ${line}` : '>'))].join('\n') : header;
}

export const quoteImageName = (source: QuoteSource): string => (source.kind === 'quote' ? 'quote-card.png' : 'callout-card.png');

export type CopyActionState = 'done' | 'failed' | 'busy' | null;
export type CopyAction = { key: string; label: string; state: CopyActionState; run: () => void };

/** What the card needs to draw its copy bar; the web implementation fills it in. */
export type QuoteActions = {
    ref: React.RefObject<import('react-native').View | null>;
    shown: boolean;
    touch: boolean;
    items: CopyAction[];
    /** Hover or tap handlers for the wrapper. */
    wrapProps: object;
    /** The off-screen copy of the card while its picture is being made. */
    portal: React.ReactNode;
};
