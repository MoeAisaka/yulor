import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn(async () => {}) }));
vi.mock('@/utils/isTauri', () => ({ isTauri: () => false }));

import {
    buildSessionFilePreviewPath,
    decodeSessionFilePathParam,
    encodeSessionFilePathParam,
    isHtmlFilePath,
} from './sessionFileUrl';

describe('sessionFileUrl', () => {
    it('detects html and htm paths regardless of case or separators', () => {
        expect(isHtmlFilePath('workbench/index.html')).toBe(true);
        expect(isHtmlFilePath('C:\\work\\preview\\DEMO.HTM')).toBe(true);
        expect(isHtmlFilePath('/a/b/report.md')).toBe(false);
        expect(isHtmlFilePath('')).toBe(false);
    });

    it('round-trips UTF-8 paths with Chinese characters, spaces, and Windows backslashes', () => {
        const cases = [
            'workbench-v2-exp-download/index.html',
            '/Users/dev/实验副本/演示页面 v2/index.html',
            'C:\\Users\\demo\\项目 1\\index.htm',
            'docs/a+b/c=d&e=f.html',
        ];
        for (const input of cases) {
            const encoded = encodeSessionFilePathParam(input);
            expect(encoded).not.toMatch(/[+/=]/);
            expect(decodeSessionFilePathParam(encoded)).toBe(input);
        }
    });

    it('remains backward-compatible with legacy ASCII btoa params and raw paths', () => {
        const legacy = btoa('src/app/index.html');
        expect(decodeSessionFilePathParam(legacy)).toBe('src/app/index.html');
        expect(decodeSessionFilePathParam('src/already/raw.html')).toBe('src/already/raw.html');
        expect(decodeSessionFilePathParam('')).toBe('');
    });

    it('builds preview route paths with mode and optional line anchor', () => {
        const url = buildSessionFilePreviewPath('sess-1', '实验/index.html', { mode: 'preview' });
        const parsed = new URL(url, 'https://example.test');
        expect(parsed.pathname).toBe('/session/sess-1/file');
        expect(parsed.searchParams.get('mode')).toBe('preview');
        expect(decodeSessionFilePathParam(parsed.searchParams.get('path'))).toBe('实验/index.html');

        const withLine = buildSessionFilePreviewPath('sess/2', 'src/main.ts', { mode: 'code', line: 42 });
        const parsedLine = new URL(withLine, 'https://example.test');
        expect(parsedLine.pathname).toBe('/session/sess%2F2/file');
        expect(parsedLine.searchParams.get('line')).toBe('42');
    });
});
