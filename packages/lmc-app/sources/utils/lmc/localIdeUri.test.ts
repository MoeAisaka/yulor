import { describe, expect, it } from 'vitest';
import {
    LOCAL_IDE_COPY,
    buildLocalIdeUri,
    detectHostPlatform,
    detectHostPlatformLabel,
    getLocalIdeCopy,
    isWindowsStylePath,
} from './localIdeUri';

describe('buildLocalIdeUri', () => {
    it('keeps the Windows drive colon and encodes each segment', () => {
        expect(buildLocalIdeUri('vscode', 'C:\\workspace\\foo bar\\File.php', 444)).toBe('vscode://file/C:/workspace/foo%20bar/File.php:444');
        expect(buildLocalIdeUri('vscode', 'C:/workspace/foo bar/File.php', 444)).toBe('vscode://file/C:/workspace/foo%20bar/File.php:444');
        expect(buildLocalIdeUri('cursor', 'd:\\a#1\\b?x%y.ts')).toBe('cursor://file/d:/a%231/b%3Fx%25y.ts');
    });

    it('maps POSIX paths to file/ + the rooted path', () => {
        expect(buildLocalIdeUri('vscode', '/Users/a/foo.ts', 444)).toBe('vscode://file/Users/a/foo.ts:444');
        expect(buildLocalIdeUri('cursor', '/Users/a/My Docs/x.ts')).toBe('cursor://file/Users/a/My%20Docs/x.ts');
    });

    it('only appends a positive integer line', () => {
        for (const line of [null, undefined, 0, -3, 1.5, Number.NaN]) {
            expect(buildLocalIdeUri('vscode', '/a/b.ts', line as number | null | undefined)).toBe('vscode://file/a/b.ts');
        }
        expect(buildLocalIdeUri('vscode', '/a/b.ts', 7)).toBe('vscode://file/a/b.ts:7');
    });

    it('rejects relative, rootless, UNC, traversal and control-character paths', () => {
        for (const bad of ['', '   ', 'src/a.ts', './a.ts', '~/a.ts', '\\\\server\\share\\a.ts', '//server/a.ts', '/a/../etc/passwd', 'C:\\a\\..\\b', '/a/b\u0000c', '/a/\nb', 'C:', 'C:\\', '/']) {
            expect(buildLocalIdeUri('vscode', bad), JSON.stringify(bad)).toBeNull();
        }
    });
});

describe('platform helpers', () => {
    it('tells Windows-style paths from POSIX ones', () => {
        expect(isWindowsStylePath('C:\\x')).toBe(true);
        expect(isWindowsStylePath('c:/x')).toBe(true);
        expect(isWindowsStylePath('/c:/x')).toBe(false);
        expect(isWindowsStylePath('/Users/x')).toBe(false);
    });

    it('detects the session host platform from metadata', () => {
        expect(detectHostPlatform({ platform: 'darwin' })).toBe('mac');
        expect(detectHostPlatform({ os: 'win32' })).toBe('windows');
        expect(detectHostPlatform({ os: 'linux' })).toBe('linux');
        expect(detectHostPlatform({})).toBe('unknown');
        expect(detectHostPlatform(null)).toBe('unknown');
        expect(detectHostPlatformLabel({ platform: 'win32' })).toBe('Windows');
        expect(detectHostPlatformLabel(undefined)).toBe('');
    });

    it('has complete copy for all 11 languages with no CJK outside zh/ja', () => {
        const langs = Object.keys(LOCAL_IDE_COPY) as Array<keyof typeof LOCAL_IDE_COPY>;
        expect(langs).toHaveLength(11);
        for (const lang of langs) {
            const copy = getLocalIdeCopy(lang);
            expect(copy.jumpsToLine(12)).toContain('12');
            expect(copy.hostTitle(copy.host.mac)).toContain(copy.host.mac);
        }
        for (const lang of ['en', 'de', 'es', 'fr', 'ru'] as const) {
            const copy = getLocalIdeCopy(lang);
            const all = [copy.openVscode, copy.openCursor, copy.ideHint, copy.jumpsToLine(1), copy.hostTitle('x'), ...Object.values(copy.host)].join(' ');
            expect(all).not.toMatch(/[\u3040-\u30ff\u3400-\u9fff]/);
        }
    });
});
