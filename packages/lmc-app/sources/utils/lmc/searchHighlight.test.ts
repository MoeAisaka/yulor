import { describe, expect, it } from 'vitest';
import { highlightTextSegments, splitTextBySearchQuery } from './searchHighlight';

const hits = (text: string, query: string) => splitTextBySearchQuery(text, query).filter((part) => part.match).map((part) => part.text);
/** Matches in brackets, segments separated by a bar. */
const mark = (texts: Array<string | { math: string }>, query: string) => highlightTextSegments(
    texts.map((text) => (typeof text === 'string' ? { text } : { text: text.math, searchable: false })), query,
).map((parts) => parts.map((part) => (part.match ? `[${part.text}]` : part.text)).join('')).join('|');

describe('splitTextBySearchQuery', () => {
    it('marks nothing without a query, and nothing for a pasted passage', () => {
        for (const query of ['', '   ', '\n\t']) expect(splitTextBySearchQuery('a b', query)).toEqual([{ text: 'a b', match: false }]);
        expect(hits('x'.repeat(3000), 'x'.repeat(2000))).toEqual([]);
        expect(splitTextBySearchQuery('', 'a')).toEqual([{ text: '', match: false }]);
    });

    it('ignores case and outer spaces, and finds every occurrence', () => {
        expect(splitTextBySearchQuery('Deploy, then deploy', ' DEPLOY ')).toEqual([
            { text: 'Deploy', match: true }, { text: ', then ', match: false }, { text: 'deploy', match: true },
        ]);
        expect(hits('搜索正文里的搜索词', '搜索')).toEqual(['搜索', '搜索']);
        expect(hits('aaaa', 'aa')).toEqual(['aa', 'aa']);
        expect(hits('ПРИВЕТ', 'привет')).toEqual(['ПРИВЕТ']);
    });

    it('takes every regex character literally', () => {
        for (const char of '.*+?^${}()|[]\\/-') expect(hits(`a${char}b axb`, `a${char}b`), char).toEqual([`a${char}b`]);
        expect(hits('anything', '.*')).toEqual([]);
    });

    it('keeps exact positions after characters whose lowercase form is longer', () => {
        expect('İ'.toLowerCase()).toHaveLength(2);
        expect(splitTextBySearchQuery('İİ key', 'KEY')).toEqual([{ text: 'İİ ', match: false }, { text: 'key', match: true }]);
        expect(hits('😀 done 😀', '😀')).toEqual(['😀', '😀']);
        // Half an emoji is not a match.
        expect(hits('😀', '\uD83D')).toEqual([]);
    });
});

describe('highlightTextSegments', () => {
    it('projects a match across bold, code and syntax tokens', () => {
        expect(mark(['run ', 'npm ', 'install', ' now'], 'npm install')).toBe('run |[npm ]|[install]| now');
        expect(mark(['foo', '.', 'bar', '(foo.bar)'], 'foo.bar')).toBe('[foo]|[.]|[bar]|([foo.bar])');
        expect(mark(['xab', 'cab', 'c'], 'abc')).toBe('x[ab]|[c][ab]|[c]');
        expect(mark(['a', '', 'b'], 'ab')).toBe('[a]||[b]');
    });

    it('never matches inside a formula or across one', () => {
        expect(mark(['ab', { math: 'ab' }, 'ab'], 'ab')).toBe('[ab]|ab|[ab]');
        expect(mark(['a', { math: 'x' }, 'b'], 'ab')).toBe('a|x|b');
        expect(mark(['a', { math: 'b' }], 'ab')).toBe('a|b');
        expect(mark([{ math: 'a' }], 'a')).toBe('a');
        expect(highlightTextSegments([], 'a')).toEqual([]);
    });

    it('always gives back exactly the text it was given', () => {
        const texts = ['İa', 'bA', '', 'B😀ab', 'ba'];
        for (const query of ['', 'ab', 'a', 'ba', '😀', 'zzz']) {
            const parts = highlightTextSegments(texts.map((text) => ({ text })), query);
            expect(parts.map((segment) => segment.map((part) => part.text).join(''))).toEqual(texts);
        }
    });
});
