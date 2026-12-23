import { describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({
    tauri: false,
    openExternalUrl: vi.fn(async (_url: string) => {}),
}));

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn(async () => {}) }));
vi.mock('@/utils/isTauri', () => ({ isTauri: () => env.tauri }));
vi.mock('@/utils/openExternalUrl', () => ({
    isSafeExternalUrl: (url: string) => /^https?:\/\//i.test(url),
    openExternalUrl: env.openExternalUrl,
}));

import {
    buildSessionFilePreviewPath,
    buildStandaloneHtmlFileName,
    canExportStandaloneHtml,
    canOpenSessionFileExternally,
    decodeSessionFilePathParam,
    encodeSessionFilePathParam,
    extractHtmlDocumentTitle,
    isHtmlFilePath,
    isStandaloneFilePreviewLocation,
    isStandaloneFilePreviewParams,
    openSessionFileInNewTab,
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

    it('builds preview route paths with automatic standalone=1 for HTML preview and respects explicit overrides', () => {
        const url = buildSessionFilePreviewPath('sess-1', '实验/index.html', { mode: 'preview' });
        const parsed = new URL(url, 'https://example.test');
        expect(parsed.pathname).toBe('/session/sess-1/file');
        expect(parsed.searchParams.get('mode')).toBe('preview');
        expect(parsed.searchParams.get('standalone')).toBe('1');
        expect(decodeSessionFilePathParam(parsed.searchParams.get('path'))).toBe('实验/index.html');

        const codeUrl = buildSessionFilePreviewPath('sess-1', '实验/index.html', { mode: 'code', standalone: false });
        const parsedCode = new URL(codeUrl, 'https://example.test');
        expect(parsedCode.searchParams.get('mode')).toBe('code');
        expect(parsedCode.searchParams.get('standalone')).toBe('0');

        const withLine = buildSessionFilePreviewPath('sess/2', 'src/main.ts', { mode: 'code', line: 42 });
        const parsedLine = new URL(withLine, 'https://example.test');
        expect(parsedLine.pathname).toBe('/session/sess%2F2/file');
        expect(parsedLine.searchParams.get('line')).toBe('42');
        expect(parsedLine.searchParams.get('standalone')).toBeNull();
    });

    it('detects standalone HTML file preview routes including legacy mode=preview links without standalone param', () => {
        const htmlPath = encodeSessionFilePathParam('D:/demo/index.html');
        const tsPath = encodeSessionFilePathParam('src/app.ts');

        expect(isStandaloneFilePreviewLocation('/session/s1/file', `?path=${htmlPath}&mode=preview&standalone=1`)).toBe(true);
        expect(isStandaloneFilePreviewLocation('/session/s1/file', `?path=${htmlPath}&mode=preview`)).toBe(true);
        expect(isStandaloneFilePreviewLocation('/session/s1/file', `?path=${htmlPath}&mode=preview&standalone=0`)).toBe(false);
        expect(isStandaloneFilePreviewLocation('/session/s1/file', `?path=${htmlPath}&mode=code&standalone=1`)).toBe(false);
        expect(isStandaloneFilePreviewLocation('/session/s1/file', `?path=${tsPath}&mode=preview&standalone=1`)).toBe(false);
        expect(isStandaloneFilePreviewLocation('/session/s1', `?path=${htmlPath}&mode=preview&standalone=1`)).toBe(false);
        // Parsed route params override any stale fallback search string.
        expect(isStandaloneFilePreviewParams(
            '/session/s1/file',
            { path: htmlPath, mode: 'code', standalone: '0' },
            `?path=${htmlPath}&mode=preview&standalone=1`,
        )).toBe(false);
    });

    it('opens standalone preview URLs in system browser when running inside Tauri over http/https', () => {
        const prevWindow = (globalThis as any).window;
        env.tauri = true;
        env.openExternalUrl.mockClear();
        (globalThis as any).window = { location: { origin: 'https://yulor.example.test' }, open: vi.fn() };
        try {
            expect(canOpenSessionFileExternally()).toBe(true);
            expect(canExportStandaloneHtml()).toBe(false);
            expect(openSessionFileInNewTab('s1', 'demo/index.html', { mode: 'preview' })).toBe(true);
            expect(env.openExternalUrl).toHaveBeenCalledTimes(1);
            expect(env.openExternalUrl.mock.calls[0][0]).toMatch(/^https:\/\/yulor\.example\.test\/session\/s1\/file\?.*standalone=1/);

            (globalThis as any).window = { location: { origin: 'tauri://localhost' }, open: vi.fn() };
            expect(canOpenSessionFileExternally()).toBe(false);
        } finally {
            env.tauri = false;
            (globalThis as any).window = prevWindow;
        }
    });

    it('extracts clean HTML titles and builds safe standalone export filenames', () => {
        expect(extractHtmlDocumentTitle('<head><title>  Demo &amp; Preview\n  v2 </title></head>')).toBe('Demo & Preview v2');
        expect(extractHtmlDocumentTitle('<p>No title</p>')).toBeNull();
        expect(buildStandaloneHtmlFileName('D:\\proj\\图生3D\\index.html')).toBe('index-standalone.html');
        expect(buildStandaloneHtmlFileName('demo.HTM')).toBe('demo-standalone.html');
        expect(buildStandaloneHtmlFileName('a:b*c?.html')).toBe('a_b_c_-standalone.html');
        expect(buildStandaloneHtmlFileName('')).toBe('preview-standalone.html');
    });
});
