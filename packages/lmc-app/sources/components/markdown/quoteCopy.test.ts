import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseMarkdown } from './parseMarkdown';
import { quoteImageName, quoteMarkdown, quotePlainText, quoteRichHtml, type QuoteSource } from './quoteCopy';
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
