import { afterAll, beforeAll, describe, it, expect } from 'vitest';
// @ts-ignore - jsdom types are not installed in this workspace
import { JSDOM } from 'jsdom';
import {
    buildTruncatedTextPreview,
    clampPlainTextForDom,
    detectExternalScriptRefs,
    formatPreviewLimit,
    resolveFilePreviewLimit,
    getFilePreviewKind,
    INTERACTIVE_HTML_CSP,
    interactiveHtmlPreview,
    isBinaryPreviewKind,
    isPrefixPreviewableTextKind,
    looksLikeSvg,
    parseJsonPreview,
    readFilePreview,
    resolveMediaMime,
    staticHtmlPreview,
} from './filePreview';

describe('getFilePreviewKind', () => {
    it('classifies the v2.8.0 rich kinds', () => {
        expect(getFilePreviewKind('report.xlsx')).toBe('xlsx');
        expect(getFilePreviewKind('x', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe('docx');
        expect(getFilePreviewKind('logo.svg')).toBe('svg');
        expect(getFilePreviewKind('clip.mp3')).toBe('audio');
        expect(getFilePreviewKind('clip', 'audio/x-wav')).toBe('audio');
        expect(getFilePreviewKind('demo.webm')).toBe('video');
        expect(getFilePreviewKind('data.json')).toBe('json');
        expect(getFilePreviewKind('events.jsonl')).toBe('json');
    });

    it('keeps existing kinds stable', () => {
        expect(getFilePreviewKind('a.png')).toBe('image');
        expect(getFilePreviewKind('a.pdf')).toBe('pdf');
        expect(getFilePreviewKind('a.html')).toBe('html');
        expect(getFilePreviewKind('a.csv')).toBe('csv');
        expect(getFilePreviewKind('a.ts')).toBe('text');
        expect(getFilePreviewKind('a.rar')).toBeNull();
    });

    it('classifies the office, OpenDocument and source formats', () => {
        for (const kind of ['pptx', 'xls', 'odt', 'ods', 'odp', 'rtf'] as const) {
            expect(getFilePreviewKind(`a.${kind}`)).toBe(kind);
            expect(isBinaryPreviewKind(kind)).toBe(true);
        }
        expect(getFilePreviewKind('x', 'application/vnd.ms-excel')).toBe('xls');
        // Windows labels CSV uploads as Excel.
        expect(getFilePreviewKind('data.csv', 'application/vnd.ms-excel')).toBe('csv');
        for (const name of ['a.vue', 'schema.prisma', 'main.tf', '.env.local']) expect(getFilePreviewKind(name)).toBe('text');
        expect(getFilePreviewKind('a.pcap')).toBeNull();
    });

    it('classifies archives, diagrams, data, mail and media side files', () => {
        const kinds = {
            archive: ['a.zip', 'a.tar', 'a.tar.gz', 'a.tgz', 'app.log.gz'], xmind: ['a.xmind'], epub: ['a.epub'], lottie: ['a.lottie'], font: ['a.woff', 'a.woff2', 'a.ttf', 'a.otf'],
            mermaid: ['a.mmd', 'a.mermaid'], excalidraw: ['a.excalidraw'], drawio: ['a.drawio', 'a.dio', 'a.drawio.xml'], ipynb: ['a.ipynb'], har: ['a.har'], diff: ['a.diff', 'a.patch'],
            structured: ['a.yaml', 'a.yml', 'a.toml', 'a.xml', 'Info.plist'], log: ['a.log'], eml: ['a.eml'], ics: ['a.ics'], vcf: ['a.vcf'], subtitle: ['a.srt', 'a.vtt', 'a.ass'],
        };
        for (const [kind, names] of Object.entries(kinds)) for (const name of names) {
            expect(getFilePreviewKind(name), name).toBe(kind);
            expect(getFilePreviewKind(name, 'application/octet-stream'), name).toBe(kind);
            expect(isBinaryPreviewKind(kind as never), kind).toBe(['archive', 'xmind', 'epub', 'lottie', 'font'].includes(kind));
        }
        expect(getFilePreviewKind('download', 'application/zip')).toBe('archive');
        expect(getFilePreviewKind('report.docx', 'application/zip')).toBe('docx');
        expect(getFilePreviewKind('notes.txt', 'text/xml')).toBe('text');
        expect(resolveFilePreviewLimit('archive')).toBe(48 * 1024 * 1024);
        expect(resolveFilePreviewLimit('log')).toBe(2 * 1024 * 1024);
    });

    it('tiers the size limits and lets an explicit limit win', () => {
        const mib = 1024 * 1024;
        expect(['markdown', 'rtf', 'json', null].map(kind => resolveFilePreviewLimit(kind as never))).toEqual([2, 2, 2, 2].map(n => n * mib));
        expect(resolveFilePreviewLimit('html')).toBe(16 * mib);
        expect(['docx', 'xls', 'odp'].map(kind => resolveFilePreviewLimit(kind as never))).toEqual([48, 48, 48].map(n => n * mib));
        expect(['pdf', 'image', 'svg', 'audio', 'video'].map(kind => resolveFilePreviewLimit(kind as never))).toEqual([100, 100, 100, 100, 100].map(n => n * mib));
        expect(resolveFilePreviewLimit('pdf', 16 * mib)).toBe(16 * mib);
        expect(formatPreviewLimit(48 * mib)).toBe('48');
    });

    it('marks byte-based kinds', () => {
        expect(['svg', 'audio', 'video', 'xlsx', 'docx', 'image', 'pdf'].every(k => isBinaryPreviewKind(k as never))).toBe(true);
        expect(isBinaryPreviewKind('json')).toBe(false);
        expect(isBinaryPreviewKind(null)).toBe(false);
    });
});

describe('readFilePreview', () => {
    it('serves SVG only as an image/svg+xml blob URL and rejects non-SVG content', async () => {
        const ok = await readFilePreview(new Blob(['<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"></svg>'], { type: 'text/html' }), 'svg', 'a.svg', 'text/html');
        expect(ok.kind).toBe('svg');
        expect('url' in ok && ok.url.startsWith('blob:')).toBe(true);
        expect('mime' in ok && ok.mime).toBe('image/svg+xml');
        await expect(readFilePreview(new Blob(['<html><script>x</script></html>']), 'svg', 'a.svg')).rejects.toThrow(/Invalid SVG/);
        // ReDoS guard: 60 repeated comments without <svg must finish in linear time.
        const t0 = Date.now();
        expect(looksLikeSvg('<!---->'.repeat(60) + '<div>not svg</div>')).toBe(false);
        expect(looksLikeSvg('\uFEFF<?xml version="1.0"?><!-- a --><!-- b --><!DOCTYPE svg><svg/>')).toBe(true);
        expect(Date.now() - t0).toBeLessThan(200);
    });

    it('validates media MIME types', async () => {
        const audio = await readFilePreview(new Blob([new Uint8Array([1, 2])]), 'audio', 'a.mp3', 'text/html');
        expect('mime' in audio && audio.mime).toBe('audio/mpeg');
        await expect(readFilePreview(new Blob(['x']), 'video', 'a.mp3')).rejects.toThrow();
        expect(resolveMediaMime('a.bin', 'text/html')).toBeUndefined();
    });

    it('hands rich text to its viewer as source, and keeps the bytes of mail', async () => {
        expect(await readFilePreview(new Blob(['a: 1']), 'structured', 'a.yaml')).toEqual({ kind: 'structured', text: 'a: 1' });
        expect(await readFilePreview(new Blob([new Uint8Array([0xd6, 0xd0])]), 'subtitle', 'a.srt')).toEqual({ kind: 'subtitle', text: '\u4e2d' });
        expect(await readFilePreview(new Blob(['x']), 'eml', 'a.eml')).toEqual({ kind: 'eml', text: 'x', bytes: new Uint8Array([120]) });
        expect(await readFilePreview(new Blob(['x']), 'font', 'a.ttf')).toMatchObject({ kind: 'font', data: expect.any(ArrayBuffer) });
    });

    it('parses JSON and JSON Lines with a raw fallback', async () => {
        const json = await readFilePreview(new Blob(['{"a":[1,2]}']), 'json', 'a.json');
        expect(json).toMatchObject({ kind: 'json', valid: true, value: { a: [1, 2] }, lines: false });
        const lines = await readFilePreview(new Blob(['{"a":1}\n\n{"b":2}\n']), 'json', 'a.jsonl');
        expect(lines).toMatchObject({ valid: true, lines: true, value: [{ a: 1 }, { b: 2 }] });
        expect(parseJsonPreview('{oops', false)).toEqual({ value: undefined, valid: false });
    });
});

describe('HTML preview helpers (DOM)', () => {
    const globals = globalThis as any;
    const saved = { document: globals.document, DOMParser: globals.DOMParser };
    beforeAll(() => {
        const { window } = new JSDOM('');
        globals.document = window.document;
        globals.DOMParser = window.DOMParser;
    });
    afterAll(() => {
        globals.document = saved.document;
        globals.DOMParser = saved.DOMParser;
    });

    const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');
    const fullDoc = `<!doctype html><html lang="en"><head><title>T</title>
        <meta http-equiv="Content-Security-Policy" content="default-src *">
        <meta http-equiv="refresh" content="0;url=https://example.com">
        <base href="https://example.com/">
        <style>.a{color:red}</style></head>
        <body><button id="b" onclick="document.title='x'">Go</button>
        <iframe src="https://example.com"></iframe><object data="x"></object><embed src="x">
        <svg id="s" width="10" height="10"><circle r="4"/></svg><canvas id="c"></canvas>
        <form action="https://example.com"><input name="q"></form>
        <script>document.getElementById('b').dataset.ready='1'</script></body></html>`;

    it('preserves scripts, styles, inline handlers, SVG, canvas and forms', () => {
        const out = parse(interactiveHtmlPreview(fullDoc));
        const authorScripts = [...out.querySelectorAll('script')].filter(s => !s.hasAttribute('data-yulor-preview-guard'));
        expect(authorScripts).toHaveLength(1);
        expect(authorScripts[0].textContent).toContain("dataset.ready");
        expect(out.querySelector('script[data-yulor-preview-guard="true"]')).toBeTruthy();
        expect(out.querySelector('style')!.textContent).toContain('.a{color:red}');
        expect(out.getElementById('b')!.getAttribute('onclick')).toContain('document.title');
        expect(out.querySelector('svg circle')).toBeTruthy();
        expect(out.querySelector('canvas#c')).toBeTruthy();
        expect(out.querySelector('form input[name="q"]')).toBeTruthy();
        expect(out.querySelector('form')!.hasAttribute('action')).toBe(false);
        expect(out.querySelector('title')!.textContent).toBe('T');
        expect(out.documentElement.getAttribute('lang')).toBe('en');
    });

    it('strips framing, author base, navigation targets and http-equiv meta tags while pinning base to about:srcdoc', () => {
        const out = parse(interactiveHtmlPreview(fullDoc));
        for (const selector of ['iframe', 'frame', 'object', 'embed', 'portal', 'fencedframe']) {
            expect(out.querySelector(selector), selector).toBeNull();
        }
        const bases = [...out.querySelectorAll('base')];
        expect(bases).toHaveLength(1);
        expect(bases[0].getAttribute('href')).toBe('about:srcdoc');
        // Only our own policy meta remains; the page's CSP and refresh metas are gone.
        const httpEquiv = [...out.querySelectorAll('meta[http-equiv]')];
        expect(httpEquiv).toHaveLength(1);
        expect(httpEquiv[0].getAttribute('http-equiv')).toBe('Content-Security-Policy');
        expect(httpEquiv[0].getAttribute('content')).toBe(INTERACTIVE_HTML_CSP);
    });

    it('injects the strict CSP first in head, ahead of any page script', () => {
        const html = interactiveHtmlPreview('<script>window.x=1</script><p>hi</p>');
        expect(INTERACTIVE_HTML_CSP).toBe("default-src 'none'; script-src 'unsafe-inline' blob: data:; style-src 'unsafe-inline' blob:; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri about:");
        expect(INTERACTIVE_HTML_CSP).toContain("connect-src 'none'");
        expect(html.indexOf('Content-Security-Policy')).toBeLessThan(html.indexOf('<script'));
        const head = parse(html).head;
        const metas = [...head.children].filter(n => n.tagName === 'META');
        expect(metas.some(m => m.getAttribute('http-equiv') === 'Content-Security-Policy')).toBe(true);
        expect(head.querySelector('meta[charset]')).toBeTruthy();
        expect(head.querySelector('base')?.getAttribute('href')).toBe('about:srcdoc');
        expect(html.startsWith('<!doctype html>')).toBe(true);
    });

    it('handles fragments and injects the dark canvas style without a </head>', () => {
        const fragment = '<h1>Report</h1><button onclick="alert(1)">x</button>';
        const light = parse(interactiveHtmlPreview(fragment));
        expect(light.body.querySelector('h1')!.textContent).toBe('Report');
        expect(light.querySelector('style')).toBeNull();
        const dark = interactiveHtmlPreview(fragment, { dark: true });
        const style = parse(dark).head.querySelector('style');
        expect(style!.textContent).toContain('color-scheme:dark');
        expect(style!.textContent).toContain('background:#111111');
        expect(parse(dark).body.querySelector('button')!.getAttribute('onclick')).toBe('alert(1)');
        // A page with its own <style> keeps it and gets exactly one dark override appended.
        expect(parse(interactiveHtmlPreview('<style>p{margin:0}</style><p>a</p>', { dark: true })).querySelectorAll('style')).toHaveLength(2);
    });

    it('strips <link> tags and non-fragment anchor/area URLs while preserving #fragment navigation', () => {
        const html = [
            '<!doctype html><html><head>',
            '<link rel="dns-prefetch" href="https://evil.example">',
            '<link rel="stylesheet" href="https://cdn.example/app.css">',
            '</head><body>',
            '<a id="toc" href="#section-2">Jump</a>',
            '<a id="ext" href="https://example.com/out">External</a>',
            '<a id="js" href="javascript:alert(1)">JS</a>',
            '<map><area id="area-ext" href="https://example.com/a"><area id="area-frag" href="#top"></map>',
            '</body></html>',
        ].join('');
        const doc = parse(interactiveHtmlPreview(html));
        expect(doc.querySelectorAll('link')).toHaveLength(0);
        expect(doc.querySelector('#toc')!.getAttribute('href')).toBe('#section-2');
        expect(doc.querySelector('#ext')!.hasAttribute('href')).toBe(false);
        expect(doc.querySelector('#js')!.hasAttribute('href')).toBe(false);
        expect(doc.querySelector('#area-ext')!.hasAttribute('href')).toBe(false);
        expect(doc.querySelector('#area-frag')!.getAttribute('href')).toBe('#top');
    });

    it('strips navigation targets, SVG external links and form action URLs so clicks never escape the srcdoc frame', () => {
        const html = [
            '<!doctype html><html><body>',
            '<a id="toc" href="#slide-2" target="_top">Slide 2</a>',
            '<map><area id="area-t" href="#s3" target="_blank"></map>',
            '<svg xmlns:xlink="http://www.w3.org/1999/xlink">',
            '<a id="svg-ext" xlink:href="https://evil.example/svg"><rect width="10" height="10"/></a>',
            '<a id="svg-frag" xlink:href="#s2"><rect width="10" height="10"/></a>',
            '</svg>',
            '<form id="fm" action="https://evil.example/post" target="_blank">',
            '<button id="btn" formaction="https://evil.example/alt" formtarget="_parent">Go</button>',
            '</form></body></html>',
        ].join('');
        const doc = parse(interactiveHtmlPreview(html));
        expect(doc.querySelector('#toc')!.getAttribute('href')).toBe('#slide-2');
        expect(doc.querySelector('#toc')!.hasAttribute('target')).toBe(false);
        expect(doc.querySelector('#area-t')!.getAttribute('href')).toBe('#s3');
        expect(doc.querySelector('#area-t')!.hasAttribute('target')).toBe(false);
        expect(doc.querySelector('#svg-ext')!.getAttribute('xlink:href')).toBeNull();
        expect(doc.querySelector('#svg-ext')!.getAttributeNS('http://www.w3.org/1999/xlink', 'href')).toBeNull();
        expect(doc.querySelector('#svg-frag')!.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ?? doc.querySelector('#svg-frag')!.getAttribute('xlink:href')).toBe('#s2');
        expect(doc.querySelector('#fm')!.hasAttribute('action')).toBe(false);
        expect(doc.querySelector('#fm')!.hasAttribute('target')).toBe(false);
        expect(doc.querySelector('#btn')!.hasAttribute('formaction')).toBe(false);
        expect(doc.querySelector('#btn')!.hasAttribute('formtarget')).toBe(false);
        expect(doc.querySelector('base')!.getAttribute('href')).toBe('about:srcdoc');
    });

    it('cancels ordinary form submits in the guard script while preserving method="dialog" and formmethod="dialog"', () => {
        const doc = parse(interactiveHtmlPreview('<form id="f1"></form><form id="f2" method="dialog"></form><form id="f3"><button id="b3" formmethod="DIALOG"></button></form>'));
        const guard = doc.querySelector('script[data-yulor-preview-guard="true"]')!.textContent!;
        const fn = new Function('document', guard);
        const listeners: Array<(e: any) => void> = [];
        const fakeDoc = { addEventListener: (_type: string, cb: (e: any) => void) => listeners.push(cb) };
        fn(fakeDoc);
        expect(listeners).toHaveLength(1);
        const fire = (target: Element, submitter?: Element) => {
            let prevented = false;
            listeners[0]({ target, submitter, get defaultPrevented() { return prevented; }, preventDefault() { prevented = true; } });
            return prevented;
        };
        expect(fire(doc.querySelector('#f1')!)).toBe(true);
        expect(fire(doc.querySelector('#f2')!)).toBe(false);
        expect(fire(doc.querySelector('#f3')!, doc.querySelector('#b3')!)).toBe(false);
    });

    it('leaves staticHtmlPreview stripping scripts and handlers-free output', () => {
        const out = parse(staticHtmlPreview('<p>ok</p><script>alert(1)</script><iframe src="x"></iframe><a href="https://example.com">l</a>'));
        expect(out.querySelector('script')).toBeNull();
        expect(out.querySelector('iframe')).toBeNull();
        expect(out.querySelector('a')!.hasAttribute('href')).toBe(false);
        expect(out.querySelector('p')!.textContent).toBe('ok');
        expect(staticHtmlPreview('<p>x</p>')).toContain("img-src data:; style-src 'unsafe-inline'");
    });
});

describe('detectExternalScriptRefs', () => {
    it('detects http(s) and protocol-relative script sources, case-insensitively', () => {
        expect(detectExternalScriptRefs('<script src="https://cdn.example.com/a.js"></script>')).toBe(true);
        expect(detectExternalScriptRefs("<SCRIPT SRC='http://cdn.example.com/a.js'></SCRIPT>")).toBe(true);
        expect(detectExternalScriptRefs('<script async src=//cdn.example.com/a.js></script>')).toBe(true);
        expect(detectExternalScriptRefs('<p>x</p><script type="module" src="HTTPS://cdn.example.com/a.js"></script>')).toBe(true);
    });

    it('ignores inline, relative, data and non-script references', () => {
        expect(detectExternalScriptRefs('<script>fetch("https://example.com")</script>')).toBe(false);
        expect(detectExternalScriptRefs('<script src="./local.js"></script>')).toBe(false);
        expect(detectExternalScriptRefs('<script src="data:text/javascript,1"></script>')).toBe(false);
        expect(detectExternalScriptRefs('<script data-src="https://example.com/a.js"></script>')).toBe(false);
        expect(detectExternalScriptRefs('<img src="https://example.com/a.png"><a href="https://example.com">x</a>')).toBe(false);
        expect(detectExternalScriptRefs('')).toBe(false);
    });
});

describe('large text preview anti-OOM guards', () => {
    it('classifies prefix-previewable text kinds accurately', () => {
        for (const kind of ['text', 'markdown', 'csv', 'json', 'log', 'diff', 'structured', 'subtitle', 'mermaid'] as const) {
            expect(isPrefixPreviewableTextKind(kind), String(kind)).toBe(true);
        }
        for (const kind of ['html', 'pdf', 'image', 'svg', 'docx', 'xlsx', 'archive', 'audio', 'video', null] as const) {
            expect(isPrefixPreviewableTextKind(kind), String(kind)).toBe(false);
        }
    });

    it('clamps multi-million-line text in linear bounded time without splitting the whole file', () => {
        const big = '12345678\n'.repeat(1_500_000); // ~13.5 MiB, 1.5M lines
        const t0 = Date.now();
        const clamped = clampPlainTextForDom(big, 200_000, 2_000);
        const elapsed = Date.now() - t0;
        expect(clamped.truncated).toBe(true);
        expect(clamped.reason).toBe('line_count');
        expect(clamped.shownLines).toBe(2_000);
        expect(clamped.text.length).toBeLessThanOrEqual(200_000);
        expect(elapsed).toBeLessThan(200);

        const singleHugeLine = 'A'.repeat(500_000);
        const clampedLine = clampPlainTextForDom(singleHugeLine, 200_000, 2_000);
        expect(clampedLine.truncated).toBe(true);
        expect(clampedLine.reason).toBe('char_count');
        expect(clampedLine.text.length).toBe(200_000);

        const small = 'line1\nline2';
        expect(clampPlainTextForDom(small, 200_000, 2_000)).toEqual({ text: small, truncated: false, shownLines: 2 });
    });

    it('builds UTF-8-safe truncated prefix previews dropping partial trailing lines', () => {
        const sample = new TextEncoder().encode('100001\n100002\n中文行测试\n100004\n100005\n');
        // Slice right in the middle of a multi-byte UTF-8 char on line 3
        const sliced = sample.subarray(0, 17);
        const preview = buildTruncatedTextPreview(sliced, 12_900_000);
        expect(preview.text).toBe('100001\n100002');
        expect(preview.truncation).toMatchObject({
            shownBytes: new TextEncoder().encode('100001\n100002').byteLength,
            totalBytes: 12_900_000,
            shownLines: 2,
        });
    });
});
