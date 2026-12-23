import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
// @ts-ignore - jsdom types are not installed in this workspace
import { JSDOM } from 'jsdom';
import {
    bundleWorkspaceHtml,
    resolveRelativeWorkspacePath,
    revokeWorkspaceHtmlBundle,
} from './workspaceHtmlBundle';
import { interactiveHtmlPreview, staticHtmlPreview } from './filePreview';

let prevDOMParser: typeof globalThis.DOMParser | undefined;
let prevDocument: typeof globalThis.document | undefined;

beforeAll(() => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>');
    prevDOMParser = globalThis.DOMParser;
    prevDocument = globalThis.document;
    globalThis.DOMParser = dom.window.DOMParser;
    globalThis.document = dom.window.document;
});

afterAll(() => {
    if (prevDOMParser) globalThis.DOMParser = prevDOMParser;
    if (prevDocument) globalThis.document = prevDocument;
});

describe('resolveRelativeWorkspacePath', () => {
    it('resolves relative paths within a relative workspace path and rejects root escapes', () => {
        expect(resolveRelativeWorkspacePath('workbench/index.html', './app.js')).toBe('workbench/app.js');
        expect(resolveRelativeWorkspacePath('workbench/sub/index.html', '../shared/style.css?v=2#top')).toBe('workbench/shared/style.css');
        expect(resolveRelativeWorkspacePath('workbench/index.html', '../../etc/passwd')).toBeNull();
        expect(resolveRelativeWorkspacePath('workbench/index.html', '/etc/passwd')).toBeNull();
        expect(resolveRelativeWorkspacePath('workbench/index.html', 'https://cdn.example.com/a.js')).toBeNull();
        expect(resolveRelativeWorkspacePath('workbench/index.html', '//cdn.example.com/a.js')).toBeNull();
        expect(resolveRelativeWorkspacePath('workbench/index.html', 'file:///etc/passwd')).toBeNull();
        expect(resolveRelativeWorkspacePath('workbench/index.html', 'data:image/png;base64,AA')).toBeNull();
        expect(resolveRelativeWorkspacePath('workbench/index.html', '%2e%2e/%2e%2e/secret.txt')).toBeNull();
    });

    it('confines absolute paths strictly to sessionRoot or html directory when root absent', () => {
        expect(
            resolveRelativeWorkspacePath('/repo/demo/index.html', '../shared/a.css', '/repo'),
        ).toBe('/repo/shared/a.css');
        expect(
            resolveRelativeWorkspacePath('/repo/demo/index.html', '../../other/a.css', '/repo'),
        ).toBeNull();
        expect(
            resolveRelativeWorkspacePath('/repo/demo/index.html', '../../repo2/a.css', '/repo'),
        ).toBeNull();
        // Without sessionRoot, cannot traverse above /repo/demo
        expect(
            resolveRelativeWorkspacePath('/repo/demo/index.html', '../secret.css', null),
        ).toBeNull();
        expect(
            resolveRelativeWorkspacePath('/repo/demo/index.html', './sub/a.css', null),
        ).toBe('/repo/demo/sub/a.css');
        // Windows paths
        expect(
            resolveRelativeWorkspacePath('C:\\work\\app\\index.html', '..\\shared\\a.js', 'C:\\work'),
        ).toBe('C:\\work\\shared\\a.js');
        expect(
            resolveRelativeWorkspacePath('C:\\work\\app\\index.html', '..\\..\\Windows\\win.ini', 'C:\\work'),
        ).toBeNull();
    });
});

describe('bundleWorkspaceHtml', () => {
    const enc = (s: string) => new TextEncoder().encode(s);

    it('inlines relative stylesheets, CSS @import/url(), classic scripts, self-contained data: ES modules, and images safely', async () => {
        const files: Record<string, Uint8Array> = {
            'app/css/main.css': enc('@import "./base.css"; .hero { background: url("../img/bg.png"); }'),
            'app/css/base.css': enc('body { color: #222; }'),
            'app/img/bg.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
            'app/img/logo.svg': enc('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
            'app/js/legacy.js': enc('window.X = "</script>ok";'),
            'app/js/main.mjs': enc('import { hi } from "./util.mjs"; console.log(hi());'),
            'app/js/util.mjs': enc('export const hi = () => "你好-module";'),
        };
        const readFileBytes = vi.fn(async (p: string) => files[p] ?? null);

        const html = `<!doctype html><html><head>
            <link rel="stylesheet" href="./css/main.css?v=1">
            <script src="https://cdn.example.com/lib.js"></script>
        </head><body>
            <img src="./img/logo.svg" alt="logo">
            <img src="./img/missing.png" alt="missing">
            <script nomodule id="legacy-script" data-role="fallback" integrity="sha384-abc" src="./js/legacy.js"></script>
            <script type="module" src="./js/main.mjs"></script>
        </body></html>`;

        const bundled = await bundleWorkspaceHtml({
            html,
            htmlPath: 'app/index.html',
            sessionRoot: null,
            readFileBytes,
        });

        expect(bundled.stats.inlinedFiles).toBe(7);
        expect(bundled.stats.missingLocalRefs).toEqual(['./img/missing.png']);
        expect(bundled.stats.externalRefs).toEqual(['https://cdn.example.com/lib.js']);
        expect(bundled.blobUrls).toEqual([]);

        // Resulting HTML survives interactiveHtmlPreview with opaque-origin data: ES module URI
        const interactive = interactiveHtmlPreview(bundled.html);
        expect(interactive).toContain('body { color: #222; }');
        expect(interactive).toContain('data:image/png;base64,iVBORw==');
        expect(interactive).toContain('data:image/svg+xml;base64,');
        expect(interactive).toContain('<\\/script>ok');
        expect(interactive).toContain('data:text/javascript;charset=utf-8;base64,');
        expect(interactive).not.toContain('<link rel="stylesheet"');

        // Verify safe script attributes (nomodule, id, data-role) preserved while integrity/src dropped
        const parsed = new DOMParser().parseFromString(interactive, 'text/html');
        const legacyEl = parsed.querySelector('#legacy-script');
        expect(legacyEl?.hasAttribute('nomodule')).toBe(true);
        expect(legacyEl?.getAttribute('data-role')).toBe('fallback');
        expect(legacyEl?.hasAttribute('integrity')).toBe(false);
        expect(legacyEl?.hasAttribute('src')).toBe(false);

        // Decode data: ES module URI and verify UTF-8 content intact
        const dataMatch = /data:text\/javascript;charset=utf-8;base64,([A-Za-z0-9+/=]+)/.exec(interactive);
        expect(dataMatch).toBeTruthy();
        const bin = atob(dataMatch![1]);
        const decoded = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
        expect(decoded).toContain('你好-module');

        // Static preview retains inlined CSS & data images while stripping scripts
        const staticDoc = staticHtmlPreview(bundled.html);
        expect(staticDoc).toContain('body { color: #222; }');
        expect(staticDoc).toContain('data:image/svg+xml;base64,');
        expect(staticDoc).not.toContain('window.X');

        revokeWorkspaceHtmlBundle(bundled);
    });

    it('enforces maxFiles, maxAttempts, and maxAssetBytes caps even on many missing refs', async () => {
        const readFileBytes = vi.fn(async (p: string) => {
            if (p.endsWith('big.png')) return new Uint8Array(2048);
            if (p.endsWith('a.css')) return enc('body {}');
            return null;
        });
        const deadImgs = Array.from({ length: 20 }, (_, i) => `<img src="./dead-${i}.png">`).join('');
        const html = `<html><head><link rel="stylesheet" href="./a.css"><link rel="stylesheet" href="./b.css"></head><body><img src="./big.png">${deadImgs}</body></html>`;
        const bundled = await bundleWorkspaceHtml({
            html,
            htmlPath: 'demo/index.html',
            readFileBytes,
            maxFiles: 2,
            maxAttempts: 4,
            maxAssetBytes: 1024,
        });
        expect(readFileBytes).toHaveBeenCalledTimes(4);
        expect(bundled.stats.inlinedFiles).toBe(1);
        expect(bundled.stats.skippedLocalRefs.length).toBeGreaterThan(0);
    });

    it('scans adversarial single-line repeated import keywords in linear time (no ReDoS)', async () => {
        const evilJs = 'import '.repeat(25_000) + '\nimport { ok } from "./ok.mjs";';
        const readFileBytes = vi.fn(async (p: string) => {
            if (p.endsWith('entry.mjs')) return enc(evilJs);
            if (p.endsWith('ok.mjs')) return enc('export const ok = 42;');
            return null;
        });
        const t0 = Date.now();
        const bundled = await bundleWorkspaceHtml({
            html: '<html><body><script type="module" src="./entry.mjs"></script></body></html>',
            htmlPath: 'demo/index.html',
            readFileBytes,
        });
        expect(Date.now() - t0).toBeLessThan(200);
        expect(bundled.html).toContain('data:text/javascript;charset=utf-8;base64,');
    });

    it('aborts cleanly when signal aborts', async () => {
        const controller = new AbortController();
        const readFileBytes = vi.fn(async () => {
            controller.abort();
            return enc('export const a = 1;');
        });
        const bundled = await bundleWorkspaceHtml({
            html: '<html><body><script type="module" src="./a.mjs"></script></body></html>',
            htmlPath: 'demo/index.html',
            readFileBytes,
            signal: controller.signal,
        });
        expect(bundled.blobUrls).toEqual([]);
        expect(bundled.stats.inlinedFiles).toBe(0);
    });
});
