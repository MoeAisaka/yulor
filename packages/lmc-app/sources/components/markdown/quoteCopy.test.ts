import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseMarkdown } from './parseMarkdown';
import { isQuoteMetaCaption, quoteImageName, quoteMarkdown, quotePlainText, quoteRichHtml, splitQuoteMetaCaption, type QuoteSource } from './quoteCopy';
import { readingStyles } from './readingStyles';
import { saveImageFile } from './tableCopy';

const quote = (content: string): QuoteSource => ({ kind: 'quote', content });
const callout = (content: string, title: string | null = null): QuoteSource => ({ kind: 'callout', callout: 'warning', title, label: title || 'Warning', content });
const BODY = '**Bold** & `code`\n\n- one\n- two';

describe('quote and callout copy formats', () => {
    it('turns the body into plain text, with the shown title above a callout', () => {
        expect(quotePlainText(quote(BODY))).toBe('Bold & code\n\n• one\n• two');
        expect(quotePlainText(callout(BODY))).toBe('Warning\n\nBold & code\n\n• one\n• two');
        expect(quotePlainText(callout('Body', 'Read <this>'))).toBe('Read <this>\n\nBody');
        expect(quotePlainText(callout(''))).toBe('Warning');
        expect(quotePlainText(callout('  \n '))).toBe('Warning');
    });

    it('keeps formatting as HTML and escapes both title and body', () => {
        const html = quoteRichHtml(quote('**Bold** <script>alert(1)</script>'));
        expect(html).toMatch(/<(b|strong)[^>]*>Bold<\/\1>/);
        expect(html).not.toContain('<script>');
        const titled = quoteRichHtml(callout('Body', '<img src=x onerror="y"> & co'));
        expect(titled.startsWith('<p><strong>&lt;img src=x onerror=&quot;y&quot;&gt; &amp; co</strong></p><div')).toBe(true);
        expect(quoteRichHtml(callout(''))).toBe('<p><strong>Warning</strong></p>');
    });

    it('gives a quote back as its own Markdown, without the quote markers', () => {
        expect(quoteMarkdown(quote(`\n${BODY}\n\n`))).toBe(BODY);
        expect(quoteMarkdown(quote('outer\n> inner'))).toBe('outer\n> inner');
    });

    it('writes a callout as GitHub syntax that parses back to the same card', () => {
        expect(quoteMarkdown(callout('First\n\nSecond', 'Mind the gap'))).toBe('> [!WARNING] Mind the gap\n> First\n>\n> Second');
        expect(quoteMarkdown(callout('Body'))).toBe('> [!WARNING]\n> Body');
        expect(quoteMarkdown(callout('', 'Only a title'))).toBe('> [!WARNING] Only a title');
        for (const [content, title] of [[BODY, null], ['> nested\n\n```ts\nconst a = 1;\n\n```', 'T'], ['[!NOTE] not a header', null]] as const) {
            expect(parseMarkdown(quoteMarkdown(callout(content, title)))).toEqual([{ type: 'callout', kind: 'warning', title, content }]);
        }
    });

    it('names the picture after the card', () => {
        expect([quoteImageName(quote('')), quoteImageName(callout(''))]).toEqual(['quote-card.png', 'callout-card.png']);
    });

    it('strips AI draft/delivery meta-captions from quote copy formats while preserving real titles', () => {
        const draft = '**可直接发给小王或拉上小李三方对齐的钉钉文案**\n\n看来你们两边信息没对齐上：\n\n1. 先对齐输入表。';
        const split = splitQuoteMetaCaption(draft);
        expect(split.caption).toBe('可直接发给小王或拉上小李三方对齐的钉钉文案');
        expect(split.body).toBe('看来你们两边信息没对齐上：\n\n1. 先对齐输入表。');
        expect(quotePlainText(quote(draft))).toBe('看来你们两边信息没对齐上：\n\n1. 先对齐输入表。');
        expect(quoteRichHtml(quote(draft))).not.toContain('钉钉文案');
        expect(quoteMarkdown(quote(draft))).toBe('看来你们两边信息没对齐上：\n\n1. 先对齐输入表。');

        // Also supports heading, bracketed, colon, English drafts, and callout meta-titles.
        expect(splitQuoteMetaCaption('### 建议回复\n\n好的，今天下午对齐。').caption).toBe('建议回复');
        expect(splitQuoteMetaCaption('【群通知文案】\n今晚 20:00 发布。').caption).toBe('群通知文案');
        expect(splitQuoteMetaCaption('**Ready-to-send reply**\n\nLooks good to me.').caption).toBe('Ready-to-send reply');
        expect(quotePlainText(callout('看来信息没对齐。', '可直接发给同事的钉钉文案'))).toBe('看来信息没对齐。');
        expect(quoteRichHtml(callout('看来信息没对齐。', '可直接发给同事的钉钉文案'))).not.toContain('钉钉文案');

        // Never strips real content headings, inline-bold sentences, or single-line quotes.
        expect(isQuoteMetaCaption('产品文案优化方案')).toBe(false);
        expect(isQuoteMetaCaption('关于本周五版本发布的通知')).toBe(false);
        expect(isQuoteMetaCaption('核心结论')).toBe(false);
        expect(splitQuoteMetaCaption('**产品文案优化方案**\n\n第一点改进。').caption).toBeNull();
        expect(splitQuoteMetaCaption('**核心结论**：本周转化率提升 12%\n\n详见报表。').caption).toBeNull();
        expect(splitQuoteMetaCaption('**可直接发给同事的钉钉文案**').caption).toBeNull();
    });
});

describe('reading styles', () => {
    it('reach a quote through its wrapper, which carries the margins', () => {
        const rules = readingStyles.split('}').filter((rule) => rule.includes('[data-lmc-block="quote"]'));
        expect(rules.length).toBeGreaterThan(3);
        for (const rule of rules) {
            expect(rule).toContain('> [data-lmc-quote-wrap] > [data-lmc-block="quote"]');
            expect(rule.includes('margin:') && !rule.includes(':first-child')).toBe(false);
        }
        expect(readingStyles.match(/> \[data-lmc-quote-wrap="quote"\] \{ margin: /g)).toHaveLength(3);
    });
});

describe('saving a picture', () => {
    afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

    const page = (nav: object) => {
        vi.useFakeTimers();
        const link = { href: '', download: '', click: vi.fn(), remove: vi.fn() };
        vi.stubGlobal('navigator', nav);
        vi.stubGlobal('document', { createElement: () => link, body: { appendChild: vi.fn() } });
        vi.stubGlobal('URL', { createObjectURL: () => 'blob:x', revokeObjectURL: vi.fn() });
        return link;
    };
    const picture = () => Promise.resolve(new Blob(['png'], { type: 'image/png' }));

    it('downloads under the given name where there is no share sheet, as on plain HTTP', async () => {
        const link = page({});
        expect(await saveImageFile(picture(), 'quote-card.png')).toBe(true);
        expect(link.download).toBe('quote-card.png');
        expect(link.click).toHaveBeenCalledOnce();
    });

    it('shares where it can, says so when the reader backs out, and downloads when sharing fails', async () => {
        const share = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(Object.assign(new Error(), { name: 'AbortError' })).mockRejectedValueOnce(new Error('blocked'));
        const link = page({ canShare: () => true, share });
        expect(await saveImageFile(picture(), 'a.png')).toBe(true);
        expect(await saveImageFile(picture(), 'a.png')).toBe(false);
        expect(link.click).not.toHaveBeenCalled();
        expect(await saveImageFile(picture(), 'a.png')).toBe(true);
        expect(link.click).toHaveBeenCalledOnce();
    });

    it('passes a failed picture on', async () => {
        page({});
        await expect(saveImageFile(Promise.reject(new Error('too long')), 'a.png')).rejects.toThrow('too long');
    });
});
