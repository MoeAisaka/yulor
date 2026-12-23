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

/**
 * Matches standalone AI delivery/draft meta-captions commonly placed on line 1 of a blockquote
 * (e.g. "可直接发给同事对齐的群文案", "建议回复", "Ready-to-send reply") so they are
 * never accidentally copied and pasted to the recipient.
 * Deliberately excludes real content titles like "产品文案优化方案" or "关于本周五发布的通知".
 */
const ZH_META_CAPTION_RE = new RegExp([
    '可直接(?:发|发送|发给|发到|发群|转发|复制|粘贴|贴给|回|回复|同步)',
    '(?:建议|参考|推荐|拟定|起草|帮拟)(?:回复|发给|发送|话术|文案|措辞|同步|口径)',
    '(?:发给|发到|发群|回复|回给|同步给|发往|发至|拉.{1,16}对齐的).{0,24}(?:文案|话术|消息|回复|通知|说明|草稿|口径)',
    '(?:钉钉|微信|企微|企业微信|飞书|群里|群内|群聊|群|邮件|私聊|私信|Slack|Teams)\\s*(?:同步|通知|公告|回复|对齐|沟通)?(?:文案|话术|回复|消息|草稿|模板)',
    '^(?:给.{1,16}的)?(?:回复|同步|对齐|沟通|通知|公告|汇报|转达|说明|转发|群发)?(?:文案|话术|回复草稿|消息草稿|邮件草稿|回复模板|通知模板|参考回复|建议回复)$',
    '(?:可直接|一键)?(?:复制|粘贴|发出|发送)(?:版|版本|使用|即可)?$',
].join('|'), 'i');

const EN_META_CAPTION_RE = new RegExp([
    '^(?:ready[- ]to[- ]send|copy[- ]ready|draft|suggested|recommended|sample|template)\\s+(?:reply|response|message|copy|note|email|announcement|notice|update|post)\\b',
    '^(?:reply|response|message|email|draft|note|dingtalk|slack|wechat)\\s+(?:to|for)\\s+\\S+',
    '\\b(?:ready[- ]to[- ]send|copy[- ]ready|for\\s+direct\\s+sending)\\b',
].join('|'), 'i');

const SENTENCE_END_RE = /[。.?!？！]$/;
const TRAILING_COLON_RE = /[:：]\s*$/;

function unwrapCaptionLine(rawLine: string): { text: string; styled: boolean } | null {
    const trimmed = rawLine.trim();
    if (!trimmed) return null;
    // Heading line: `### ...`
    const heading = /^#{1,6}\s+(.+?)\s*#*$/.exec(trimmed);
    if (heading) {
        const inner = heading[1].replace(/^\*\*(.+)\*\*$/, '$1').replace(/^__(.+)__$/, '$1').trim();
        return { text: inner.replace(TRAILING_COLON_RE, '').trim(), styled: true };
    }
    // Standalone bold line: `**...**` or `**...**：` (rejects `**Lead**: body text`)
    const bold = /^(?:\*\*([^*\n]+)\*\*|__([^_\n]+)__)\s*[:：]?$/.exec(trimmed);
    if (bold) {
        const inner = (bold[1] ?? bold[2] ?? '').trim();
        return { text: inner.replace(TRAILING_COLON_RE, '').trim(), styled: true };
    }
    // Bracketed label: `【...】` or `【...】：`
    const bracket = /^【([^】\n]+)】\s*[:：]?$/.exec(trimmed);
    if (bracket) {
        return { text: bracket[1].trim().replace(TRAILING_COLON_RE, '').trim(), styled: true };
    }
    // Plain line with trailing colon or followed by blank line
    return { text: trimmed.replace(TRAILING_COLON_RE, '').trim(), styled: TRAILING_COLON_RE.test(trimmed) };
}

export function isQuoteMetaCaption(raw: string | null | undefined): boolean {
    if (!raw) return false;
    const text = raw.trim().replace(TRAILING_COLON_RE, '').trim();
    if (text.length < 2 || text.length > 64) return false;
    if (text.includes('\n') || SENTENCE_END_RE.test(text)) return false;
    return ZH_META_CAPTION_RE.test(text) || EN_META_CAPTION_RE.test(text);
}

/**
 * Splits an optional AI draft/delivery meta-caption on line 1 of a quote block from the actual copyable body.
 * Returns `{ caption: null, body: markdown }` whenever there is no body left or line 1 is real content.
 */
export function splitQuoteMetaCaption(markdown: string): { caption: string | null; body: string } {
    const normalized = markdown.replace(/^\s*\n+/, '');
    const nlIndex = normalized.search(/\r?\n/);
    if (nlIndex < 0) return { caption: null, body: markdown };
    const firstLine = normalized.slice(0, nlIndex);
    const afterFirst = normalized.slice(nlIndex).replace(/^\r?\n/, '');
    const hasBlankSeparator = /^\s*\r?\n/.test(afterFirst);
    const body = afterFirst.replace(/^(?:\s*\r?\n)+/, '');
    if (!body.trim()) return { caption: null, body: markdown };

    const unwrapped = unwrapCaptionLine(firstLine);
    if (!unwrapped) return { caption: null, body: markdown };
    if (!unwrapped.styled && !hasBlankSeparator) return { caption: null, body: markdown };
    if (!isQuoteMetaCaption(unwrapped.text)) return { caption: null, body: markdown };

    return { caption: unwrapped.text, body };
}

export function quotePlainText(source: QuoteSource): string {
    if (source.kind === 'quote') {
        return markdownToPlainText(splitQuoteMetaCaption(source.content).body, OPTIONS);
    }
    const body = markdownToPlainText(source.content, OPTIONS);
    if (body.trim() && source.title && isQuoteMetaCaption(source.title)) {
        return body;
    }
    return body.trim() ? `${source.label}\n\n${body}` : source.label;
}

export function quoteRichHtml(source: QuoteSource): string {
    if (source.kind === 'quote') {
        return markdownToRichHtml(splitQuoteMetaCaption(source.content).body, OPTIONS);
    }
    if (source.content.trim() && source.title && isQuoteMetaCaption(source.title)) {
        return markdownToRichHtml(source.content, OPTIONS);
    }
    const title = `<p><strong>${escapeHtml(source.label)}</strong></p>`;
    return source.content.trim() ? title + markdownToRichHtml(source.content, OPTIONS) : title;
}

/**
 * A quote comes out as its own text, ready to paste into a prompt or a chat. A callout keeps its
 * GitHub syntax, since without the marker it would lose what kind of note it is.
 */
export function quoteMarkdown(source: QuoteSource): string {
    if (source.kind === 'quote') return splitQuoteMetaCaption(source.content).body.trim();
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
