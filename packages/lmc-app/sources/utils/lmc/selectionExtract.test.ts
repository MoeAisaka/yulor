// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { extractMessageSelection } from './selectionExtract';

describe('extractMessageSelection', () => {
    it('preserves ancestor inline formatting when selecting inside a styled span', () => {
        const host = document.createElement('div');
        host.innerHTML = `
            <div data-lmc-heading="2">
                <span data-lmc-bold="true">Release </span>
                <span data-lmc-inline-code="true">v467-beta</span>
            </div>
        `;
        document.body.appendChild(host);
        const codeNode = host.querySelector('[data-lmc-inline-code="true"]')!.firstChild!;
        const range = document.createRange();
        range.setStart(codeNode, 0);
        range.setEnd(codeNode, 4); // "v467"

        const res = extractMessageSelection(range, host);
        expect(res).not.toBeNull();
        expect(res!.plainText).toBe('v467');
        expect(res!.markdown).toBe('## `v467`');
        expect(res!.richHtml).toContain('<h2 ');
        expect(res!.richHtml).toContain('<code ');
        host.remove();
    });

    it('strips code block headers and Copy buttons when selecting across multiple blocks', () => {
        const host = document.createElement('div');
        host.innerHTML = `
            <div data-lmc-block="paragraph">
                <span>Check </span>
                <span data-lmc-bold="true">this</span>
                <span> </span>
                <span data-lmc-link="true" data-lmc-href="https://example.com">link</span>
            </div>
            <div data-lmc-block="code" data-lmc-code-lang="ts">
                <div data-lmc-code-header="true"><span>ts</span><div data-image-export-ignore="true">Copy</div></div>
                <div data-lmc-code-body="true">const ok = true;
const version = 467;</div>
            </div>
        `;
        document.body.appendChild(host);
        const range = document.createRange();
        range.selectNodeContents(host);

        const res = extractMessageSelection(range, host);
        expect(res).not.toBeNull();
        expect(res!.plainText).toContain('Check this link');
        expect(res!.plainText).toContain('const ok = true;\nconst version = 467;');
        expect(res!.plainText).not.toContain('Copy');
        expect(res!.markdown).toContain('**this**');
        expect(res!.markdown).toContain('[link](https://example.com)');
        expect(res!.markdown).toContain('```ts\nconst ok = true;\nconst version = 467;\n```');
        expect(res!.richHtml).toContain('<strong>this</strong>');
        expect(res!.richHtml).toContain('href="https://example.com"');
        expect(res!.richHtml).toContain('<pre ');
        host.remove();
    });

    it('extracts lists and tables cleanly without duplicating list bullets', () => {
        const host = document.createElement('div');
        host.innerHTML = `
            <div data-lmc-block="list">
                <div data-lmc-list-item="true" data-lmc-list-kind="ul" data-lmc-list-depth="0">
                    <span data-lmc-list-text="marker">•</span>
                    <span data-lmc-list-text="body">Alpha</span>
                </div>
                <div data-lmc-list-item="true" data-lmc-list-kind="task-checked" data-lmc-list-depth="0">
                    <span data-lmc-list-text="body">Beta</span>
                </div>
            </div>
            <div data-lmc-block="table">
                <div data-lmc-table-row="header">
                    <div data-lmc-table-cell="th">Name</div>
                    <div data-lmc-table-cell="th">Score</div>
                </div>
                <div data-lmc-table-row="even">
                    <div data-lmc-table-cell="td">Yulor</div>
                    <div data-lmc-table-cell="td"><span data-lmc-bold="true">100</span></div>
                </div>
            </div>
        `;
        document.body.appendChild(host);
        const range = document.createRange();
        range.selectNodeContents(host);

        const res = extractMessageSelection(range, host);
        expect(res).not.toBeNull();
        expect(res!.markdown).toContain('- Alpha');
        expect(res!.markdown).toContain('- [x] Beta');
        expect(res!.markdown).not.toContain('• Alpha');
        expect(res!.markdown).toContain('| Name | Score |');
        expect(res!.markdown).toContain('| Yulor | **100** |');
        expect(res!.richHtml).toContain('<ul ');
        expect(res!.richHtml).toContain('<table ');
        expect(res!.richHtml).toContain('<strong>100</strong>');
        host.remove();
    });

    it('copies the same text whether or not search has marked part of it', () => {
        const host = document.createElement('div');
        host.innerHTML = '<div data-lmc-block="paragraph"><span data-lmc-bold="true">big <span data-lmc-search-hit="active">key</span> news</span> <span data-lmc-inline-code="true">a.<span data-lmc-search-hit="match">key</span></span></div>';
        document.body.appendChild(host);
        const range = document.createRange();
        range.selectNodeContents(host);
        const res = extractMessageSelection(range, host)!;
        expect(res.markdown).toBe('**big key news** `a.key`');
        expect(res.plainText).toBe('big key news a.key');
        expect(host.querySelectorAll('[data-lmc-search-hit]')).toHaveLength(2);
        host.remove();
    });
});
