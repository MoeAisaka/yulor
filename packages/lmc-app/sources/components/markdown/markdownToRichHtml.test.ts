import { describe, expect, it } from 'vitest';
import { markdownToPlainText, markdownToRichHtml } from './markdownToRichHtml';

describe('markdownToRichHtml', () => {
    it('renders headings, formatted inline spans, links, lists, code, and tables into clean semantic HTML', () => {
        const md = [
            '## Summary',
            '',
            'See **bold**, *italic*, `code`, <small>note</small>, and [docs](https://example.com).',
            '',
            '- First item',
            '  - Nested item',
            '- [x] Done task',
            '',
            '| Col A | Col B |',
            '| --- | ---: |',
            '| 1 | **2** |',
            '',
            '```ts',
            'const a = 1 < 2;',
            '```',
        ].join('\n');

        const html = markdownToRichHtml(md);
        expect(html).toContain('<h2 ');
        expect(html).toContain('Summary</h2>');
        expect(html).toContain('<strong>bold</strong>');
        expect(html).toContain('<em>italic</em>');
        expect(html).toContain('<code ');
        expect(html).toContain('<small ');
        expect(html).toContain('href="https://example.com"');
        expect(html).toContain('<ul ');
        expect(html).toContain('☑ Done task');
        expect(html).toContain('<table ');
        expect(html).toContain('<th ');
        expect(html).toContain('text-align:right;');
        expect(html).toContain('const a = 1 &lt; 2;');

        const plain = markdownToPlainText(md);
        expect(plain).toContain('Summary');
        expect(plain).toContain('Col A\tCol B');
        expect(plain).toContain('const a = 1 < 2;');
    });

    it('keeps a semantic tone as text colour only', () => {
        const html = markdownToRichHtml('<span style="color:red;background:yellow">**late** and `code`</span>, <font color="#ff00ff">plain</font>');
        expect(html).toContain('<span style="color:#B91C1C"><strong>late</strong></span>');
        expect(html).toMatch(/<span style="color:#B91C1C"><code style="[^"]*color:inherit;/);
        expect(html).not.toContain('yellow');
        expect(html).not.toContain('ff00ff');
        expect(html).toContain(', plain');
    });

    it('drops unsafe non-http links while keeping link text', () => {
        const html = markdownToRichHtml('[click](javascript:alert(1)) and [local](/etc/passwd)');
        expect(html).not.toContain('javascript:');
        expect(html).not.toContain('<a ');
        expect(html).toContain('click');
        expect(html).toContain('local');
    });
});
