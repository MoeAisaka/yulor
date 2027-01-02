// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native-unistyles', () => {
    const shades = new Proxy({}, { get: () => '#888888' });
    const colors = { text: '#111111', textSecondary: '#555555', textLink: '#0060F0', surface: '#FFFFFF', surfaceHigh: '#F8F8F8', divider: '#EEEEEE', diff: new Proxy({ syntax: shades }, { get: (target: any, key) => target[key] ?? '#888888' }) };
    return { useUnistyles: () => ({ theme: { dark: false, colors } }), StyleSheet: { create: (value: unknown) => value } };
});
vi.mock('react-native', () => ({ View: 'div', Platform: { OS: 'web', select: (options: any) => options.web ?? options.default } }));
vi.mock('@/components/StyledText', () => ({ Text: ({ children }: any) => React.createElement('span', null, children) }));
vi.mock('@/constants/Typography', () => ({ Typography: { mono: () => ({}), default: () => ({}) } }));
vi.mock('@/components/lmc/elevation', () => ({ lmcElevation: () => ({}), lmcSurfaceBorder: () => ({}) }));
vi.mock('@/sync/personalization', () => ({ accentColors: { blue: { light: '#0060F0', dark: '#5C9BFF' } } }));
vi.mock('@/components/markdown/MarkdownView', () => ({ MarkdownView: ({ markdown }: any) => React.createElement('div', { 'data-testid': 'markdown' }, markdown) }));
vi.mock('@/components/markdown/MermaidRenderer', () => ({ MermaidRenderer: ({ content }: any) => React.createElement('div', { 'data-testid': 'mermaid' }, content) }));
vi.mock('@/components/CodeEditor', () => ({ CodeEditor: ({ value }: any) => React.createElement('pre', { 'data-testid': 'editor' }, value) }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'en', isChineseLanguage: (lang = 'en') => lang.startsWith('zh'), getDateLocale: () => 'en-US', t: (key: string, args?: Record<string, unknown>) => key.split('.').pop() + (args ? ` ${Object.values(args).join(' ')}` : '') }));

import { RichFilePreview } from '@/components/RichFilePreview';
import { readFilePreview, getFilePreviewKind } from '@/utils/lmc/filePreview';
import { zip } from '@/utils/lmc/zipFixture';
import { formatCalendarRange } from './IcsPreviewView';
import { pairLines } from './UnifiedDiffPreviewView';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
/** jsdom's Blob cannot be read back; the parsers only need these members. */
class TestBlob {
    readonly bytes: Uint8Array;
    readonly size: number;
    readonly type: string;
    constructor(parts: (string | Uint8Array | ArrayBuffer | TestBlob)[] = [], options: { type?: string } = {}) {
        this.bytes = new Uint8Array(Buffer.concat(parts.map(part => Buffer.from(part instanceof TestBlob ? part.bytes : part as any))));
        this.size = this.bytes.length;
        this.type = options.type ?? '';
    }
    slice(from = 0, to = this.size, type = '') { return new TestBlob([this.bytes.slice(from, to)], { type }); }
    async arrayBuffer() { return this.bytes.slice().buffer; }
    async text() { return new TextDecoder().decode(this.bytes); }
    stream() { const { bytes } = this; return new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } }); }
}

describe('on-demand viewers', () => {
    let root: Root;
    let host: HTMLDivElement;
    const urls = { created: [] as string[], revoked: [] as string[] };
    const original = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };

    beforeEach(() => {
        vi.stubGlobal('Blob', TestBlob);
        urls.created = [];
        urls.revoked = [];
        URL.createObjectURL = () => { urls.created.push(`blob:${urls.created.length}`); return urls.created[urls.created.length - 1]; };
        URL.revokeObjectURL = (url: string) => { urls.revoked.push(url); };
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
    });
    afterEach(async () => {
        await act(async () => root.unmount());
        host.remove();
        vi.unstubAllGlobals();
        Object.assign(URL, { createObjectURL: original.create, revokeObjectURL: original.revoke });
    });

    const settle = async () => { for (let i = 0; i < 4; i += 1) await act(async () => { await vi.dynamicImportSettled(); await new Promise(resolve => setTimeout(resolve, 5)); }); };
    const show = async (name: string, content: string | Uint8Array) => {
        const file = await readFilePreview(new TestBlob([content]) as unknown as Blob, getFilePreviewKind(name)!, name);
        await act(async () => { root.render(React.createElement(RichFilePreview, { file, name, fill: true })); });
        await settle();
    };
    const text = () => host.textContent ?? '';
    const button = (label: string) => {
        const found = [...host.querySelectorAll('button')].find(node => [node.getAttribute('aria-label'), node.title, node.textContent].includes(label));
        if (!found) throw new Error(`No button ${label} in ${text().slice(0, 400)}`);
        return found;
    };
    const press = async (label: string) => { await act(async () => button(label).click()); await settle(); };
    const type = async (label: string, value: string) => act(async () => {
        const input = host.querySelector(`input[aria-label="${label}"]`)!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const frame = () => host.querySelector('iframe')!;
    const expectInertFrame = () => {
        expect(frame().getAttribute('sandbox')).toBe('');
        expect(frame().getAttribute('srcdoc')).toContain("default-src 'none'");
        expect(frame().getAttribute('srcdoc')).not.toContain('<script');
    };

    it('browses an archive and previews files one level deep, releasing each URL', async () => {
        await show('a.zip', zip({ 'p/a.md': '# Hi', 'p/b.png': PNG, 'p/in.zip': zip({ x: 'y' }), 'p/c.exe': 'x', 'p/d.ts': 'let a' }));
        expect(text()).toContain('fileCount 5');
        await press('p/a.md');
        expect(host.querySelector('[data-testid="markdown"]')!.textContent).toBe('# Hi');
        await press('p/b.png');
        expect(host.querySelector('img')!.getAttribute('src')).toBe('blob:0');
        await press('p/d.ts');
        expect(host.querySelector('[data-testid="editor"]')!.textContent).toBe('let a');
        expect(urls.revoked).toEqual(['blob:0']);
        await press('p/in.zip');
        expect(text()).toContain('nestedArchive');
        await press('p/c.exe');
        expect(text()).toContain('previewUnsupported');
        await type('searchFiles', 'b.p');
        expect([...host.querySelectorAll('button[title]')].map(node => (node as HTMLElement).title)).toContain('p/b.png');
        expect([...host.querySelectorAll('button[title]')].map(node => (node as HTMLElement).title)).not.toContain('p/a.md');
    });

    it('opens the one file of a .gz directly and explains archives it cannot list', async () => {
        await show('notes.txt.gz', new Uint8Array(gzipSync('inside')));
        expect(host.querySelector('[data-testid="editor"]')!.textContent).toBe('inside');
        await act(async () => root.unmount());
        root = createRoot(host);
        await show('a.tar', 'z'.repeat(600));
        expect(text()).toBe('archiveDamaged');
    });

    it('saves an entry as a plain download under a clean name', async () => {
        const saved: HTMLAnchorElement[] = [];
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push(this); });
        await show('a.zip', zip({ '../../evil.html': '<script>1</script>' }));
        await type('searchFiles', 'evil');
        await press('download evil.html');
        expect(saved).toHaveLength(1);
        expect(saved[0].download).toBe('evil.html');
        click.mockRestore();
    });

    it('draws a mind map, folds it and lists it as an outline', async () => {
        await show('a.xmind', zip({ 'content.json': JSON.stringify([{ title: 'S1', rootTopic: { title: 'Root', children: { attached: [{ title: 'A', children: { attached: [{ title: 'Leaf', notes: { plain: { content: 'note' } } }] } }] } } }, { title: 'S2', rootTopic: { title: 'Other' } }]) }));
        expect(host.querySelector('svg')!.textContent).toContain('Leaf');
        await press('Collapse all');
        expect(host.querySelector('svg')!.textContent).not.toContain('Leaf');
        await press('Expand all');
        await act(async () => ([...host.querySelectorAll('[role="radio"]')].find(node => node.textContent === 'outline') as HTMLElement).click());
        expect(text()).toContain('note');
        await press('S2');
        expect(text()).toContain('Other');
    });

    it('draws Excalidraw and draw.io as SVG elements, or shows the source', async () => {
        await show('a.excalidraw', JSON.stringify({ elements: [{ type: 'text', x: 0, y: 0, width: 5, height: 5, text: '<img src=x onerror=1>' }, { type: 'arrow', x: 0, y: 0, points: [[0, 0], [9, 9]] }] }));
        expect(host.querySelector('svg text')!.textContent).toBe('<img src=x onerror=1>');
        expect(host.querySelectorAll('svg polyline')).toHaveLength(2);
        await act(async () => root.unmount());
        root = createRoot(host);
        await show('b.excalidraw', 'broken');
        expect(text()).toContain('sourceOnly');
        expect(text()).toContain('broken');
        await act(async () => root.unmount());
        root = createRoot(host);
        await show('c.drawio', '<mxfile><diagram name="One"><mxGraphModel><root><mxCell id="a" value="Box" vertex="1"><mxGeometry width="9" height="9"/></mxCell></root></mxGraphModel></diagram><diagram name="Two"><mxGraphModel><root><mxCell id="b" value="Second" vertex="1"><mxGeometry width="9" height="9"/></mxCell></root></mxGraphModel></diagram></mxfile>');
        expect(host.querySelector('svg text')!.textContent).toBe('Box');
        await press('Two');
        expect(host.querySelector('svg text')!.textContent).toBe('Second');
        await type('searchShapes', 'sec');
        expect(button('Second')).toBeTruthy();
    });

    it('hands Mermaid to the shared renderer, without the Markdown fence', async () => {
        await show('a.mmd', '```mermaid\ngraph TD\n```');
        expect(host.querySelector('[data-testid="mermaid"]')!.textContent).toBe('graph TD\n');
    });

    it('shows notebook outputs, with HTML only inside an inert frame', async () => {
        await show('a.ipynb', JSON.stringify({ cells: [{ cell_type: 'markdown', source: '# M' }, { cell_type: 'code', execution_count: 2, source: 'x = 1', outputs: [{ output_type: 'display_data', data: { 'text/html': '<b id="raw">b</b><script>1</script>' } }, { output_type: 'display_data', data: { 'image/png': Buffer.from(PNG).toString('base64') } }] }] }));
        expect(text()).toContain('In [2]:');
        expect(text()).toContain('x = 1');
        expectInertFrame();
        expect(host.querySelector('#raw')).toBeNull();
        expect(host.querySelectorAll('img')).toHaveLength(1);
        await act(async () => root.unmount());
        expect(urls.revoked).toEqual(urls.created);
        root = createRoot(host);
    });

    it('filters HAR entries and opens one', async () => {
        const entry = (path: string, status: number) => ({ time: 5, request: { method: 'GET', url: `https://example.com/${path}`, headers: [{ name: 'X-Head', value: 'v' }] }, response: { status, content: { text: '{"k":1}' } } });
        await show('a.har', JSON.stringify({ log: { entries: [entry('one', 200), entry('two', 404)] } }));
        expect(text()).toContain('requestCount 2');
        await act(async () => ([...host.querySelectorAll('[role="radio"]')].find(node => node.textContent === '4xx') as HTMLElement).click());
        expect(text()).not.toContain('/one');
        await act(async () => (host.querySelector('button[aria-pressed="false"]') as HTMLElement).click());
        expect(host.querySelector('aside')!.textContent).toContain('X-Head:v');
        expect(host.querySelector('aside pre')!.textContent).toBe('{\n  "k": 1\n}');
    });

    it('shows a patch unified and side by side', async () => {
        await show('a.patch', '--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n same\n-old\n+new\n');
        expect(text()).toContain('+1 -1');
        expect(host.querySelectorAll('tbody tr')).toHaveLength(4);
        await act(async () => ([...host.querySelectorAll('[role="radio"]')].find(node => node.textContent === 'split') as HTMLElement).click());
        expect(host.querySelectorAll('tbody tr')).toHaveLength(3);
        expect(pairLines([{ type: 'del', text: 'a' }, { type: 'add', text: 'b' }, { type: 'add', text: 'c' }])).toHaveLength(2);
    });

    it('shows data as a tree with search and source, and only the source when it cannot be read', async () => {
        await show('a.yaml', 'a:\n  b:\n    d:\n      c: deep\nz: 1');
        expect(text()).not.toContain('deep');
        await press('Expand all');
        expect(text()).toContain('c: deep');
        await press('Collapse all');
        await type('searchText', 'DEEP');
        expect(text()).toContain('matchCount 1');
        await act(async () => ([...host.querySelectorAll('[role="radio"]')].find(node => node.textContent === 'source') as HTMLElement).click());
        await settle();
        expect(host.querySelector('[data-testid="editor"]')!.textContent).toContain('c: deep');
        await act(async () => root.unmount());
        root = createRoot(host);
        await show('b.toml', 'not = = toml');
        expect(host.querySelector('[data-testid="editor"]')!.textContent).toBe('not = = toml');
    });

    it('filters a log by level and text, one page at a time', async () => {
        await show('a.log', Array.from({ length: 1200 }, (_, i) => `${i % 4 ? 'INFO' : 'ERROR'} line ${i}`).join('\n'));
        expect(host.querySelectorAll('[data-level]')).toHaveLength(500);
        await press('ERROR 300');
        expect(host.querySelectorAll('[data-level="error"]')).toHaveLength(300);
        await type('searchText', 'line 400');
        await settle();
        expect(host.querySelectorAll('[data-level]')).toHaveLength(1);
        expect(host.querySelector('mark')!.textContent).toBe('line 400');
    });

    it('reads a book chapter by chapter in an inert frame', async () => {
        const item = (id: string) => `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`;
        await show('a.epub', zip({ 'META-INF/container.xml': '<rootfile full-path="o.opf"/>', 'o.opf': `<package><dc:title>Book</dc:title><manifest>${item('a')}${item('b')}</manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>`, 'a.xhtml': '<p>one</p><script>1</script>', 'b.xhtml': '<p>two</p>' }));
        expect(text()).toContain('Book');
        expectInertFrame();
        expect(frame().getAttribute('srcdoc')).toContain('<p>one</p>');
        await press('nextChapter');
        expect(frame().getAttribute('srcdoc')).toContain('<p>two</p>');
        expect(button('nextChapter').disabled).toBe(true);
    });

    it('shows mail with an inert body, plain text and attachments', async () => {
        await show('a.eml', 'Subject: S\nFrom: a@example.com\nContent-Type: multipart/mixed; boundary=b\n\n--b\nContent-Type: multipart/alternative; boundary=c\n\n--c\n\nplain body\n--c\nContent-Type: text/html\n\n<p id="raw">html<img src="https://example.com/t.gif"></p><script>1</script>\n--c--\n--b\nContent-Disposition: attachment; filename=f.txt\n\nx\n--b--');
        expectInertFrame();
        expect(host.querySelector('#raw')).toBeNull();
        expect(text()).toContain('remoteBlocked');
        expect(button('download f.txt')).toBeTruthy();
        await act(async () => ([...host.querySelectorAll('[role="radio"]')].find(node => node.textContent === 'plainText') as HTMLElement).click());
        expect(host.querySelector('iframe')).toBeNull();
        expect(text()).toContain('plain body');
    });

    it('lists calendar items in date order and keeps written times', async () => {
        await show('a.ics', 'BEGIN:VCALENDAR\nBEGIN:VEVENT\nSUMMARY:Later\nDTSTART:20250201T100000Z\nEND:VEVENT\nBEGIN:VTODO\nSUMMARY:Sooner\nDUE:20250101T090000\nEND:VTODO\nEND:VCALENDAR');
        expect([...host.querySelectorAll('article strong')].map(node => node.textContent)).toEqual(['Sooner', 'Later']);
        expect(text()).toMatch(/10:00.*\(UTC\)/);
        const day = (d: number) => ({ year: 2025, month: 1, day: d, hour: 0, minute: 0, dateOnly: true });
        const item = { type: 'event' as const, summary: '', attendees: [] };
        expect(formatCalendarRange({ ...item, start: day(1), end: day(2) }, 'en-US')).toBe('Wed, Jan 1, 2025');
        expect(formatCalendarRange({ ...item, start: day(1), end: day(4) }, 'en-US')).toBe('Wed, Jan 1, 2025 – Fri, Jan 3, 2025');
    });

    it('copies contact details and subtitle text', async () => {
        const write = vi.fn(async () => undefined);
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: write } });
        await show('a.vcf', 'BEGIN:VCARD\nFN:Ann\nTEL:123\nEND:VCARD');
        await press('copy 123');
        expect(write).toHaveBeenCalledWith('123');
        await act(async () => root.unmount());
        root = createRoot(host);
        await show('a.vtt', 'WEBVTT\n\n00:01.000 --> 00:02.000\n<v Bob>Hello\n\n00:03.000 --> 00:04.000\nBye');
        expect(text()).toContain('cueCount 2');
        await press('copyPlainText');
        expect(write).toHaveBeenLastCalledWith('Bob: Hello\nBye');
    });

    it('registers a font from memory, removes it on close and reports a bad one', async () => {
        const fonts = new Set<unknown>();
        Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
        vi.stubGlobal('FontFace', class { constructor(readonly family: string, readonly data: ArrayBuffer) {} async load() { if (this.data.byteLength < 4) throw new Error('bad'); return this; } });
        await show('a.ttf', 'font data');
        expect(fonts.size).toBe(1);
        expect(text()).toContain('quick brown fox');
        await act(async () => root.unmount());
        expect(fonts.size).toBe(0);
        root = createRoot(host);
        await show('b.ttf', 'x');
        expect(text()).toBe('fontFailed');
    });

    it('never reaches for a CDN when the Lottie player is not installed', async () => {
        const fetched = vi.fn(async () => new Response('<!doctype html>', { status: 200 }));
        vi.stubGlobal('fetch', fetched);
        await show('a.lottie', zip({ 'manifest.json': '{}' }));
        const { VENDOR_URLS } = await import('@/utils/lmc/vendorVersions');
        expect(fetched.mock.calls).toEqual([[VENDOR_URLS.dotlottieWasm]]);
        expect(text()).toBe('lottieFailed');
    });
});
