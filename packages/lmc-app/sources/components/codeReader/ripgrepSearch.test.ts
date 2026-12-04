import { describe, expect, it, vi } from 'vitest';

const sessionRipgrepMock = vi.hoisted(() => vi.fn());
vi.mock('@/sync/ops', () => ({ sessionRipgrep: sessionRipgrepMock }));

import {
    buildRipgrepArgs,
    parseRipgrepOutput,
    searchRepoContent,
    splitHighlightParts,
} from './ripgrepSearch';

describe('ripgrepSearch', () => {
    it('builds safe ripgrep args with -- separator and optional glob filters', () => {
        const args = buildRipgrepArgs({
            query: '--leading-dash',
            caseSensitive: false,
            regex: false,
            includeGlob: 'src/**, *.ts',
        });
        expect(args).toContain('-i');
        expect(args).toContain('-F');
        expect(args).toContain('src/**');
        expect(args).toContain('*.ts');
        expect(args.slice(-2)).toEqual(['--', '--leading-dash']);
    });

    it('parses Unix and Windows ripgrep lines with colons inside code content', () => {
        const stdout = [
            './src/app.ts:12:5:const url = "https://example.com:8080/api";',
            'src/app.ts:44:1:export function run(): void {',
            'C:\\repo\\main.py:8:3:def handler(x: int) -> str:',
        ].join('\n');

        const parsed = parseRipgrepOutput(stdout, 50);
        expect(parsed.totalHits).toBe(3);
        expect(parsed.truncated).toBe(false);
        expect(parsed.groups).toHaveLength(2);
        expect(parsed.groups[0].path).toBe('src/app.ts');
        expect(parsed.groups[0].hits).toHaveLength(2);
        expect(parsed.groups[0].hits[0].text).toContain('https://example.com:8080/api');
        expect(parsed.groups[1].path).toBe('C:/repo/main.py');
        expect(parsed.groups[1].hits[0].line).toBe(8);
    });

    it('treats ripgrep exitCode 1 as empty results rather than an error', async () => {
        sessionRipgrepMock.mockResolvedValueOnce({ success: false, exitCode: 1, stdout: '', stderr: '' });
        const res = await searchRepoContent('s1', { query: 'noSuchThing' });
        expect(res.error).toBeUndefined();
        expect(res.groups).toEqual([]);
        expect(res.totalHits).toBe(0);
    });

    it('highlights matched substrings safely for both literal and regex queries', () => {
        expect(splitHighlightParts('fooBarFOO', 'foo')).toEqual([
            { text: 'foo', match: true },
            { text: 'Bar', match: false },
            { text: 'FOO', match: true },
        ]);
        expect(splitHighlightParts('a[0] = 1', '[0]', { regex: false })).toEqual([
            { text: 'a', match: false },
            { text: '[0]', match: true },
            { text: ' = 1', match: false },
        ]);
    });
});
