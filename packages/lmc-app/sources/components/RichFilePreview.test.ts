// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const lang = vi.hoisted(() => ({ current: 'en' }));

vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: { colors: new Proxy({}, { get: () => '#888' }) } }),
}));
vi.mock('@/components/StyledText', () => ({ Text: ({ children }: any) => React.createElement('span', null, children) }));
vi.mock('@/constants/Typography', () => ({ Typography: { mono: () => ({}), default: () => ({}) } }));
vi.mock('@/components/lmc/lmcColors', () => ({ lmcColors: () => new Proxy({}, { get: () => '#888' }) }));
vi.mock('@/utils/lmc/officePreview', () => ({ parseDocx: vi.fn(), parseXlsx: vi.fn() }));
vi.mock('@/utils/lmc/v280CopyA', () => ({
    getV280CopyA: () => ({ preview: { zoom: 'Zoom', zoomFit: 'Fit', backdropLight: 'Light canvas', backdropDark: 'Dark canvas', backdropNeutral: 'Checker', canvasLight: 'Light', canvasDark: 'Dark', viewportDesktop: 'Desktop', viewportMobile: 'Mobile' } }),
}));
vi.mock('@/text', () => ({ getCurrentLanguage: () => lang.current, t: (key: string) => key }));

import { RichFilePreview } from './RichFilePreview';

describe('RichFilePreview HTML modes', () => {
    let root: Root | null = null;
    let host: HTMLDivElement | null = null;
    afterEach(async () => {
        if (root) await act(async () => root!.unmount());
        host?.remove();
        root = null;
        host = null;
        lang.current = 'en';
    });

    async function mount(text: string) {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        await act(async () => {
            root!.render(React.createElement(RichFilePreview, { file: { kind: 'html', text }, name: 'page.html' }));
        });
        return host;
    }
    const iframe = () => host!.querySelector('iframe') as HTMLIFrameElement;
    const radio = (label: string) => [...host!.querySelectorAll('[role="radio"]')].find(n => n.textContent === label) as HTMLButtonElement;

    it('defaults to interactive with a script-only opaque-origin sandbox and keeps scripts', async () => {
        await mount('<button onclick="1">x</button><script>window.a=1</script>');
        const frame = iframe();
        expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-forms');
        expect(frame.getAttribute('sandbox')).not.toMatch(/allow-same-origin|allow-top-navigation|allow-popups/);
        expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
        expect(frame.getAttribute('srcdoc')).toContain('<script>window.a=1</script>');
        expect(frame.getAttribute('srcdoc')).toContain("connect-src 'none'");
        expect(radio('Interactive').getAttribute('aria-checked')).toBe('true');
    });

    it('switches to static mode with an empty sandbox and no scripts', async () => {
        await mount('<p>hi</p><script>window.a=1</script>');
        await act(async () => { radio('Static').click(); });
        const frame = iframe();
        expect(frame.getAttribute('sandbox')).toBe('');
        expect(frame.getAttribute('srcdoc')).not.toContain('<script');
        expect(frame.getAttribute('srcdoc')).toContain('<p>hi</p>');
    });

    it('shows the external-script hint only in interactive mode, localised', async () => {
        await mount('<script src="https://cdn.example.com/x.js"></script>');
        expect(host!.querySelector('[data-testid="html-preview-external-hint"]')?.textContent).toContain('external script requests are blocked');
        await act(async () => { radio('Static').click(); });
        expect(host!.querySelector('[data-testid="html-preview-external-hint"]')).toBeNull();
        await act(async () => root!.unmount());
        host!.remove();
        root = null;
        lang.current = 'zh-Hans';
        await mount('<script src="//cdn.example.com/x.js"></script>');
        expect(host!.querySelector('[data-testid="html-preview-external-hint"]')?.textContent).toContain('外部远程脚本请求已默认拦截');
        expect(radio('交互')).toBeTruthy();
    });

    it('omits the hint for local-only scripts and applies the dark canvas in interactive mode', async () => {
        await mount('<script>1</script><p>x</p>');
        expect(host!.querySelector('[data-testid="html-preview-external-hint"]')).toBeNull();
        await act(async () => { radio('Dark').click(); });
        expect(iframe().getAttribute('srcdoc')).toContain('color-scheme:dark');
        expect(iframe().getAttribute('sandbox')).toBe('allow-scripts allow-forms');
    });

    it('renders chromeless full-bleed HTML in standalone mode with floating pill, export button, and synced document.title', async () => {
        const prevTitle = document.title;
        document.title = 'Yulor';
        const onReload = vi.fn();
        const onCopyLink = vi.fn();
        const onExportSingleHtml = vi.fn();
        const onViewSource = vi.fn();
        const onBackToSession = vi.fn();
        const onHidePill = vi.fn();

        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        await act(async () => {
            root!.render(React.createElement(RichFilePreview, {
                file: { kind: 'html', text: '<html><head><title>3D Workbench</title></head><body><h1>Hi</h1></body></html>' },
                name: 'index.html',
                fill: true,
                standaloneHtml: true,
                standaloneHtmlControls: {
                    displayPath: 'workbench-v2/index.html',
                    hasExternalChange: true,
                    onReload,
                    onCopyLink,
                    onExportSingleHtml,
                    onViewSource,
                    onBackToSession,
                    onHidePill,
                },
            }));
        });

        try {
            expect(document.title).toBe('3D Workbench');
            expect(host!.querySelector('[data-testid="standalone-html-viewport"]')).not.toBeNull();
            expect(host!.querySelector('[role="radio"]')).toBeNull(); // Top toolbar hidden until pill is opened.
            const frame = iframe();
            expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-forms');
            expect(frame.getAttribute('sandbox')).not.toMatch(/allow-same-origin|allow-top-navigation|allow-popups/);

            const pill = host!.querySelector('[data-testid="standalone-html-pill"]') as HTMLButtonElement;
            expect(pill).not.toBeNull();
            await act(async () => { pill.click(); });
            expect(host!.querySelector('[data-testid="standalone-html-menu"]')).not.toBeNull();

            await act(async () => { (host!.querySelector('[data-testid="standalone-html-copy-link"]') as HTMLButtonElement).click(); });
            expect(onCopyLink).toHaveBeenCalledOnce();
            await act(async () => { (host!.querySelector('[data-testid="standalone-html-export"]') as HTMLButtonElement).click(); });
            expect(onExportSingleHtml).toHaveBeenCalledOnce();
            await act(async () => { (host!.querySelector('[data-testid="standalone-html-view-source"]') as HTMLButtonElement).click(); });
            expect(onViewSource).toHaveBeenCalledOnce();

            // Re-open pill and hide it cleanly.
            await act(async () => { pill.click(); });
            await act(async () => { (host!.querySelector('[data-testid="standalone-html-hide-pill"]') as HTMLButtonElement).click(); });
            expect(onHidePill).toHaveBeenCalledOnce();
            expect(host!.querySelector('[data-testid="standalone-html-pill"]')).toBeNull();

            await act(async () => root!.unmount());
            root = null;
            expect(document.title).toBe('Yulor');
        } finally {
            document.title = prevTitle;
        }
    });
});

describe('RichFilePreview documents', () => {
    let root: Root | null = null;
    const host = document.createElement('div');
    const created: string[] = [];
    const revoked: string[] = [];
    const originals = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
    const render = async (file: unknown, name = 'file') => {
        root = createRoot(host);
        await act(async () => { root!.render(React.createElement(RichFilePreview, { file: file as never, name })); });
    };
    const button = (label: string) => host.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement;
    const type = async (input: HTMLInputElement, value: string) => act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    beforeEach(() => {
        created.length = revoked.length = 0;
        URL.createObjectURL = () => { created.push(`blob:${created.length}`); return created[created.length - 1]; };
        URL.revokeObjectURL = (url: string) => { revoked.push(url); };
        document.body.appendChild(host);
    });
    afterEach(async () => {
        if (root) await act(async () => root!.unmount());
        root = null;
        host.remove();
        Object.assign(URL, { createObjectURL: originals.create, revokeObjectURL: originals.revoke });
    });

    const image = { type: 'image', image: { blob: new Blob(['x']), mime: 'image/png', alt: 'Chart' } };

    it('shows formatted runs and pictures, and revokes picture URLs on unmount', async () => {
        await render({ kind: 'docx', truncated: false, blocks: [
            { type: 'paragraph', text: 'a<b>link', runs: [{ text: 'a<b>', bold: true }, { text: 'link', href: 'https://example.com/' }] }, image,
        ] });
        const link = host.querySelector('a')!;
        expect(link.getAttribute('href')).toBe('https://example.com/');
        expect(link.getAttribute('rel')).toContain('noopener');
        expect(host.querySelector('b')).toBeNull();
        expect(host.querySelector('img')!.getAttribute('alt')).toBe('Chart');
        await act(async () => root!.unmount());
        root = null;
        expect(created).toHaveLength(1);
        expect(revoked).toEqual(created);
    });

    it('pages a long sheet, keeps the header and searches every row', async () => {
        const rows = [['Name', 'No'], ...Array.from({ length: 250 }, (_, i) => [`item ${i + 1}`, String(i + 1)])];
        await render({ kind: 'xlsx', truncated: false, sheets: [{ name: 'A', rows, truncated: false }, { name: 'B', rows: [['only']], truncated: false }] });
        expect(host.querySelectorAll('tbody tr')).toHaveLength(100);
        await act(async () => button('lmc.filePreview.nextPage').click());
        await act(async () => button('lmc.filePreview.nextPage').click());
        expect(host.querySelectorAll('tbody tr')).toHaveLength(50);
        expect(button('lmc.filePreview.nextPage').disabled).toBe(true);
        expect(host.querySelector('thead')!.textContent).toBe('1NameNo');
        await type(host.querySelector('input[type="search"]')!, 'ITEM 240');
        expect([...host.querySelectorAll('tbody tr')].map(row => row.textContent)).toEqual(['241item 240240']);
        expect(host.textContent).toContain('lmc.filePreview.matchCount');
        await act(async () => (host.querySelectorAll('[role="tab"]')[1] as HTMLButtonElement).click());
        expect(host.querySelector('thead')!.textContent).toBe('1only');
    });

    it('moves between slides with the arrow keys and toggles the notes', async () => {
        const slide = (title: string, notes = '', elements: unknown[] = []) => ({ title, notes, elements });
        await render({ kind: 'pptx', truncated: false, slides: [slide('One', 'say this', [image]), slide('Two')] });
        const heading = () => host.querySelector('[role="heading"]')!.textContent;
        expect(heading()).toBe('One');
        expect(host.querySelector('section')!.textContent).toContain('say this');
        await act(async () => button('lmc.filePreview.speakerNotes').click());
        expect(host.querySelector('section')).toBeNull();
        const press = (key: string) => act(async () => { host.querySelector('[role="group"]')!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
        await press('ArrowRight');
        await press('ArrowRight');
        expect(heading()).toBe('Two');
        expect(revoked).toEqual(created);
        await press('ArrowLeft');
        expect(heading()).toBe('One');
    });

    it('destroys the PDF document on unmount and never falls back once pdf.js has loaded', async () => {
        const destroy = vi.fn(async () => undefined);
        const page = { getViewport: () => ({ width: 600, height: 800 }), getTextContent: async () => ({ items: [] }), render: () => ({ promise: Promise.resolve(), cancel: () => undefined }), cleanup: () => undefined };
        const doc = { numPages: 3, getPage: async () => page, getOutline: async () => [{ title: 'Part 1', dest: [1], items: [] }] };
        (window as any).__yulorPdfJs = { getDocument: () => ({ promise: Promise.resolve(doc), destroy }) };
        await render({ kind: 'pdf', url: 'blob:pdf' }, 'a.pdf');
        expect(host.querySelectorAll('[data-page]')).toHaveLength(3);
        await act(async () => button('lmc.filePreview.outline').click());
        await act(async () => (host.querySelector('aside li button') as HTMLButtonElement).click());
        expect((host.querySelector('input[inputmode="numeric"]') as HTMLInputElement).value).toBe('2');
        await act(async () => root!.unmount());
        expect(destroy).toHaveBeenCalledOnce();

        (window as any).__yulorPdfJs = { getDocument: () => ({ promise: Promise.reject(new Error('corrupt')), destroy }) };
        await render({ kind: 'pdf', url: 'blob:pdf' }, 'a.pdf');
        expect(host.querySelector('iframe')).toBeNull();
        expect(host.textContent).toContain('lmc.filePreview.pdfFailed');
        delete (window as any).__yulorPdfJs;
    });
});

describe('RichFilePreview SVG canvas', () => {
    let root: Root | null = null;
    let host: HTMLDivElement;
    afterEach(async () => {
        if (root) await act(async () => root!.unmount());
        host.remove();
        root = null;
    });
    const radio = (label: string) => [...host.querySelectorAll('[role="radio"]')].find(n => n.textContent === label) as HTMLButtonElement;
    const img = () => host.querySelector('img') as HTMLImageElement;
    const canvas = () => host.querySelector('[data-testid="svg-canvas"]') as HTMLElement;

    it('fits the whole drawing on a soft light canvas by default, then zooms and changes backdrop', async () => {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        await act(async () => {
            root!.render(React.createElement(RichFilePreview, { file: { kind: 'svg', url: 'blob:svg', mime: 'image/svg+xml' }, name: 'a.svg', fill: true }));
        });
        expect(radio('Fit').getAttribute('aria-checked')).toBe('true');
        expect(radio('Light canvas').getAttribute('aria-checked')).toBe('true');
        expect(canvas().style.background).toContain('rgb(248, 250, 252)');
        expect(canvas().style.justifyContent).toBe('center');
        expect(img().getAttribute('src')).toBe('blob:svg');
        expect(img().style.objectFit).toBe('contain');
        expect(img().style.width).toBe('100%');

        await act(async () => { radio('200%').click(); });
        expect(img().style.width).toBe('200%');
        expect(img().style.objectFit).toBe('');
        expect(canvas().style.justifyContent).toBe('');

        await act(async () => { radio('Dark canvas').click(); });
        expect(canvas().getAttribute('data-backdrop')).toBe('dark');
        await act(async () => { radio('Checker').click(); });
        expect(canvas().getAttribute('data-backdrop')).toBe('neutral');
        await act(async () => { radio('Fit').click(); });
        expect(img().style.objectFit).toBe('contain');
    });
});
