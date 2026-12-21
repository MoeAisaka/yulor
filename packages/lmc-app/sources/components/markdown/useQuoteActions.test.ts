// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const io = vi.hoisted(() => ({ plain: vi.fn(), rich: vi.fn(), render: vi.fn(), canCopy: vi.fn(), save: vi.fn(), toast: vi.fn() }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { colors: { surface: 'white', text: 'black' } } }) }));
vi.mock('../lmc/Toast', () => ({ showToast: io.toast }));
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('@/utils/lmc/richClipboard', () => ({ writePlainTextToClipboard: io.plain, writeRichTextToClipboard: io.rich }));
vi.mock('@/utils/messageImage.web', () => ({ renderMessageImage: io.render }));
vi.mock('./tableCopy', async (original) => ({ ...(await original<object>()), canCopyImage: io.canCopy, saveImageFile: io.save }));

import type { QuoteSource } from './quoteCopy';
import { useQuoteActions } from './useQuoteActions.web';

const h = React.createElement as any;
const SOURCE: QuoteSource = { kind: 'callout', callout: 'note', title: null, label: 'Note', content: '**Body**' };
const PNG = new Blob(['png'], { type: 'image/png' });

function Card({ enabled = true }: { enabled?: boolean }) {
    const actions = useQuoteActions(SOURCE, enabled, () => h('b', { id: 'exported' }, 'card'));
    return h('div', { id: 'wrap', ref: actions.ref, ...actions.wrapProps },
        h('div', { id: 'card' }, h('span', { id: 'words' }, 'words'), h('a', { id: 'link' }, 'link'), h('div', { role: 'button', id: 'control' }), h('div', { 'data-lmc-block': 'table' }, h('i', { id: 'cell' }))),
        actions.shown && h('div', { id: 'bar' }, actions.items.map((item) => h('button', { key: item.key, id: item.key, 'data-state': item.state, onClick: item.run }, item.label))),
        actions.portal);
}

let root: Root;
let clipboardWrite: ReturnType<typeof vi.fn>;
const el = (id: string) => document.getElementById(id);
const flush = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); await new Promise((done) => setTimeout(done, 0)); });
const click = async (id: string) => { act(() => { el(id)!.dispatchEvent(new MouseEvent('click', { bubbles: true })); }); };
const hover = (over: boolean) => act(() => { el('wrap')!.dispatchEvent(new MouseEvent(over ? 'mouseover' : 'mouseout', { bubbles: true, relatedTarget: document.body })); });
const mount = (props: object = {}) => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(h(Card, props)));
};

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    // Like a browser: the write settles with the picture it was promised.
    clipboardWrite = vi.fn(async (items: any[]) => { await items[0].data['image/png']; });
    vi.stubGlobal('ClipboardItem', class { constructor(public data: unknown) {} });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write: clipboardWrite } });
    io.canCopy.mockReturnValue(true);
    io.plain.mockResolvedValue(true);
    io.rich.mockResolvedValue(true);
    io.render.mockResolvedValue(PNG);
    io.save.mockImplementation(async (image: Promise<Blob>) => { await image; return true; });
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe('quote copy bar on a computer', () => {
    it('appears on hover only, and never where it is switched off', () => {
        mount();
        expect(el('bar')).toBeNull();
        hover(true);
        expect([...el('bar')!.children].map((node) => node.textContent)).toEqual(['markdown.copyPlainText', 'markdown.copyRichText', 'markdown.copyMarkdown', 'markdown.copyTableImage']);
        hover(false);
        expect(el('bar')).toBeNull();
        act(() => root.unmount());
        mount({ enabled: false });
        hover(true);
        expect(el('bar')).toBeNull();
    });

    it('copies each format and marks the button, or says it failed', async () => {
        mount();
        hover(true);
        await click('text'); await flush();
        expect(io.plain).toHaveBeenLastCalledWith('Note\n\nBody');
        expect(el('text')!.textContent).toBe('markdown.copiedMark');
        await click('markdown'); await flush();
        expect(io.plain).toHaveBeenLastCalledWith('> [!NOTE]\n> **Body**');
        io.rich.mockResolvedValueOnce(false);
        await click('rich'); await flush();
        expect(io.rich.mock.calls[0][0]).toContain('<p><strong>Note</strong></p>');
        expect(io.rich.mock.calls[0][1]).toBe('Note\n\nBody');
        expect([el('rich')!.textContent, el('rich')!.dataset.state]).toEqual(['markdown.copyFailed', 'failed']);
        expect(io.toast).not.toHaveBeenCalled();
    });

    it('starts the picture\u2019s clipboard write inside the click, renders off screen once, then cleans up', async () => {
        let finish!: (blob: Blob) => void;
        io.render.mockReturnValueOnce(new Promise((done) => { finish = done; }));
        mount();
        hover(true);
        act(() => {
            el('image')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            expect(clipboardWrite).toHaveBeenCalledOnce();
        });
        await flush();
        const host = document.querySelector<HTMLElement>('[data-testid="quote-image-render-host"]')!;
        expect(host.querySelector('#exported')).toBeTruthy();
        expect(el('wrap')!.contains(host)).toBe(false);
        expect(io.render).toHaveBeenCalledWith(host);
        expect(el('image')!.dataset.state).toBe('busy');
        await click('image'); await flush();
        expect(clipboardWrite).toHaveBeenCalledOnce();
        await act(async () => { finish(PNG); });
        await flush();
        expect(el('image')!.textContent).toBe('markdown.copiedMark');
        expect(document.querySelector('[data-testid="quote-image-render-host"]')).toBeNull();
        expect(io.save).not.toHaveBeenCalled();
    });

    it('saves the picture when the clipboard refuses it or is not offered at all', async () => {
        clipboardWrite.mockRejectedValueOnce(new Error('NotAllowed'));
        mount();
        hover(true);
        await click('image'); await flush();
        expect(io.save.mock.calls[0][1]).toBe('callout-card.png');
        expect(el('image')!.textContent).toBe('markdown.imageSaved');
        act(() => root.unmount());

        io.canCopy.mockReturnValue(false);
        clipboardWrite.mockClear();
        mount();
        hover(true);
        expect(el('image')!.textContent).toBe('markdown.saveTableImage');
        await click('image'); await flush();
        expect(clipboardWrite).not.toHaveBeenCalled();
        expect(io.save).toHaveBeenCalledTimes(2);
    });

    it('reports a picture that cannot be made, and can try again', async () => {
        io.render.mockRejectedValueOnce(new Error('too long'));
        io.save.mockImplementation(async (image: Promise<Blob>) => { await image; return true; });
        mount();
        hover(true);
        await click('image'); await flush();
        expect(el('image')!.dataset.state).toBe('failed');
        expect(io.save).not.toHaveBeenCalled();
        await click('image'); await flush();
        expect(el('image')!.dataset.state).toBe('done');
    });

    it('tells the outcome in a toast once the pointer has left', async () => {
        let finish!: (blob: Blob) => void;
        io.render.mockReturnValueOnce(new Promise((done) => { finish = done; }));
        mount();
        hover(true);
        await click('image');
        hover(false);
        await flush();
        await act(async () => { finish(PNG); });
        await flush();
        expect(io.toast).toHaveBeenCalledWith('markdown.tableImageCopied', 'info');
    });

    it('cancels quietly when the card goes away mid-picture', async () => {
        io.render.mockReturnValueOnce(new Promise(() => {}));
        mount();
        hover(true);
        await click('image'); await flush();
        act(() => root.unmount());
        await flush();
        await expect(clipboardWrite.mock.results[0].value).rejects.toThrow('Cancelled');
        expect(io.save).not.toHaveBeenCalled();
        expect(io.toast).not.toHaveBeenCalled();
        mount();
    });
});

describe('quote copy bar on a touch screen', () => {
    beforeEach(() => { vi.stubGlobal('matchMedia', () => ({ matches: true })); });

    it('toggles on a tap, but not on links, controls, a table or a selection', async () => {
        mount();
        for (const id of ['link', 'control', 'cell']) { await click(id); expect(el('bar'), id).toBeNull(); }
        const selection = vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => 'picked' } as Selection);
        await click('words');
        expect(el('bar')).toBeNull();
        selection.mockReturnValue({ toString: () => ' ' } as Selection);
        await click('words');
        expect(el('bar')).toBeTruthy();
        await click('words');
        expect(el('bar')).toBeNull();
        selection.mockRestore();
    });

    it('closes on a tap elsewhere, and after a copy with a toast', async () => {
        mount();
        await click('words');
        act(() => { el('text')!.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
        expect(el('bar')).toBeTruthy();
        act(() => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
        expect(el('bar')).toBeNull();
        await click('words');
        await click('text'); await flush();
        expect(io.toast).toHaveBeenCalledWith('markdown.plainTextCopied', 'info');
        expect(el('bar')).toBeNull();
    });
});
