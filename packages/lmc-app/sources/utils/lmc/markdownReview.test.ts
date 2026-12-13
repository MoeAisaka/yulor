import { describe, expect, it } from 'vitest';
import {
    anchorMarkdownComments,
    formatMarkdownReviewFeedback,
    parseMarkdownReviewBlocks,
    type MarkdownReviewComment,
} from './markdownReview';

const DOC = [
    '---',                       // 1
    'title: PRD',                // 2
    '---',                       // 3
    '# Goals',                   // 4
    '',                          // 5
    'Ship review comments.',     // 6
    'Second line.',              // 7
    '',                          // 8
    '## Scope',                  // 9
    '- one',                     // 10
    '  continued',               // 11
    '',                          // 12
    '- two',                     // 13
    '',                          // 14
    '| a | b |',                 // 15
    '| - | - |',                 // 16
    '| 1 | 2 |',                 // 17
    '```ts',                     // 18
    '# not a heading',           // 19
    '',                          // 20
    'const x = 1;',              // 21
    '```',                       // 22
    '> quoted',                  // 23
    'lazy continuation',         // 24
    '',                          // 25
    '---',                       // 26
    'Acceptance',                // 27
    '==========',                // 28
    'Done.',                     // 29
].join('\n');

const comment = (over: Partial<MarkdownReviewComment>): MarkdownReviewComment => ({
    id: 'c1', startLine: 6, endLine: 7, blockSource: 'Ship review comments.\nSecond line.',
    heading: 'Goals', body: 'Clarify', createdAt: 1, ...over,
});

describe('parseMarkdownReviewBlocks', () => {
    it('splits into logical blocks with exact 1-based line ranges and heading context', () => {
        const blocks = parseMarkdownReviewBlocks(DOC);
        expect(blocks.map((b) => [b.type, b.startLine, b.endLine])).toEqual([
            ['other', 1, 3],
            ['heading', 4, 4],
            ['paragraph', 6, 7],
            ['heading', 9, 9],
            ['list', 10, 13],
            ['table', 15, 17],
            ['code', 18, 22],
            ['quote', 23, 24],
            ['heading', 27, 28],
            ['paragraph', 29, 29],
        ]);
        expect(blocks[4].headingPath).toEqual(['Goals', 'Scope']);
        expect(blocks[6].source).toContain('# not a heading');
        expect(blocks[9].headingPath).toEqual(['Acceptance']);
        const lines = DOC.split('\n');
        for (const block of blocks) {
            expect(block.source).toBe(lines.slice(block.startLine - 1, block.endLine).join('\n'));
        }
    });

    it('handles CRLF, unclosed fences, fences inside lists and empty input', () => {
        expect(parseMarkdownReviewBlocks('')).toEqual([]);
        expect(parseMarkdownReviewBlocks('a\r\n\r\nb').map((b) => b.startLine)).toEqual([1, 3]);
        expect(parseMarkdownReviewBlocks('```\nx\n\ny')).toMatchObject([{ type: 'code', startLine: 1, endLine: 4 }]);
        expect(parseMarkdownReviewBlocks('- a\n\n  ```\n\nraw\n  ```\n\nafter').map((b) => [b.type, b.startLine, b.endLine]))
            .toEqual([['list', 1, 6], ['paragraph', 8, 8]]);
        expect(parseMarkdownReviewBlocks('<details>\n\nhidden\n\n</details>')).toMatchObject([{ type: 'other', endLine: 5 }]);
    });
});

describe('anchorMarkdownComments', () => {
    it('follows a block that moved and flags one that changed', () => {
        const moved = parseMarkdownReviewBlocks('intro\n\nShip review comments.\nSecond line.');
        expect(anchorMarkdownComments(moved, [comment({})])[0]).toMatchObject({ blockId: 'L3-4', startLine: 3, endLine: 4 });
        const changed = parseMarkdownReviewBlocks('rewritten');
        expect(anchorMarkdownComments(changed, [comment({})])[0]).toMatchObject({ blockId: null, startLine: 6 });
    });

    it('picks the nearest of two identical blocks', () => {
        const blocks = parseMarkdownReviewBlocks('same\n\nmid\n\nsame');
        const [anchored] = anchorMarkdownComments(blocks, [comment({ blockSource: 'same', startLine: 5, endLine: 5 })]);
        expect(anchored.blockId).toBe('L5-5');
    });
});

describe('formatMarkdownReviewFeedback', () => {
    it('orders comments by line with location, quote and body', () => {
        const prompt = formatMarkdownReviewFeedback('docs/prd.md', [
            comment({ id: 'b', startLine: 20, endLine: 20, blockSource: 'later', heading: null, body: 'Second' }),
            comment({ id: 'a', body: 'First\nmore' }),
            comment({ id: 'blank', body: '   ' }),
        ]);
        expect(prompt).toContain('`docs/prd.md` (2 total)');
        expect(prompt).toContain('1. **L6-7 · section "Goals"**\n   > Ship review comments.\n   > Second line.\n\n   Comment: First\n   more');
        expect(prompt).toContain('2. **L20**\n   > later');
        expect(formatMarkdownReviewFeedback('x.md', [])).toBe('');
    });

    it('says when the commented block changed and clips long quotes', () => {
        const source = ['1', '2', '3', '4'].join('\n');
        const prompt = formatMarkdownReviewFeedback('x.md', [{ ...comment({ blockSource: source }), blockId: null }]);
        expect(prompt).toContain('block has changed since this comment');
        expect(prompt).toContain('   > …');
        expect(prompt).not.toContain('   > 4');
    });

    it('handles long whitespace runs in headings and table delimiters in linear time', () => {
        const t0 = Date.now();
        const doc = `# a${' '.repeat(80_000)}b ##\n\n| a | b |\n|${' '.repeat(80_000)}--- | --- |\n| 1 | 2 |`;
        const blocks = parseMarkdownReviewBlocks(doc);
        expect(Date.now() - t0).toBeLessThan(500);
        expect(blocks[0]).toMatchObject({ type: 'heading' });
        expect(blocks[1]).toMatchObject({ type: 'table' });
    });
});
