import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    modalShow: vi.fn(),
    modalAlert: vi.fn(),
    setStringAsync: vi.fn(),
    theme: {
        dark: true,
        colors: { surface: 'white', surfaceHigh: 'gainsboro', surfaceHighest: 'whitesmoke', surfacePressed: 'gray', divider: 'silver', text: 'black', textSecondary: 'dimgray' },
    },
}));

vi.mock('react-native', () => ({
    View: 'View',
    Platform: { OS: 'web' },
    useWindowDimensions: () => ({ width: 1200, height: 800 }),
}));
vi.mock('react-native-webview', () => ({ WebView: 'WebView' }));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: { hairlineWidth: 1, create: (fn: any) => (typeof fn === 'function' ? fn(mocks.theme) : fn) },
    useUnistyles: () => ({ theme: mocks.theme }),
}));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('expo-clipboard', () => ({ setStringAsync: mocks.setStringAsync }));
vi.mock('@/modal', () => ({ Modal: { show: mocks.modalShow, alert: mocks.modalAlert } }));
vi.mock('@/text', () => ({ t: (key: string) => key }));

import {
    MERMAID_UPDATE_DEBOUNCE_MS,
    clampMermaidZoom,
    cleanupMermaidArtifacts,
    createRenderGeneration,
    enqueueMermaidRender,
    nextMermaidDiagramId,
    renderMermaidSerialized,
} from './mermaidQueue';
import { MermaidRenderer } from './MermaidRenderer';
import { MermaidPreviewModal } from './MermaidPreviewModal';
import { sanitizeMermaidSvg } from './sanitizeMermaidSvg';

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void };
function deferred<T>(): Deferred<T> {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

const flush = async () => {
    for (let i = 0; i < 8; i += 1) await act(async () => { await Promise.resolve(); });
};
const byTestId = (tree: any, id: string) => tree.root.findAll((n: any) => (n.props?.testID === id || n.props?.['data-testid'] === id) && typeof n.type === 'string');

/** Fake Mermaid that records initialize/render ordering and fails on "INVALID". */
function fakeMermaid() {
    return {
        initialize: vi.fn(),
        render: vi.fn(async (id: string, text: string) => {
            await new Promise((r) => setTimeout(r, 1));
            if (text.includes('INVALID')) throw new Error('Parse error');
            return { svg: `<svg id="${id}"><text>${text}</text><script>alert(1)</script></svg>` };
        }),
    };
}

describe('mermaidQueue', () => {
    it('hands out unique monotonic ids, even within the same tick', () => {
        const ids = Array.from({ length: 50 }, () => nextMermaidDiagramId());
        expect(new Set(ids).size).toBe(50);
        const numbers = ids.map((id) => Number(id.replace('mermaid-diag-', '')));
        expect(numbers.every((n, i) => i === 0 || n === numbers[i - 1] + 1)).toBe(true);
        expect(ids[0]).toMatch(/^mermaid-diag-\d+$/);
    });

    it('serializes renders in order and keeps going after a failure', async () => {
        const order: string[] = [];
        const first = deferred<string>();
        const a = enqueueMermaidRender(async () => { order.push('a:start'); const v = await first.promise; order.push('a:end'); return v; });
        const b = enqueueMermaidRender(async () => { order.push('b:start'); throw new Error('b failed'); });
        const c = enqueueMermaidRender(() => { order.push('c:start'); return 'c'; });
        await Promise.resolve();
        await Promise.resolve();
        expect(order).toEqual(['a:start']);
        first.resolve('a');
        await expect(a).resolves.toBe('a');
        await expect(b).rejects.toThrow('b failed');
        await expect(c).resolves.toBe('c');
        expect(order).toEqual(['a:start', 'a:end', 'b:start', 'c:start']);
    });

    it('never interleaves initialize + render pairs across simultaneous diagrams', async () => {
        const log: string[] = [];
        let active = 0;
        let maxActive = 0;
        const mermaid = {
            initialize: vi.fn((config: any) => { log.push(`init:${config.theme}`); }),
            render: vi.fn(async (id: string) => {
                active += 1;
                maxActive = Math.max(maxActive, active);
                log.push(`render:${id}`);
                await new Promise((r) => setTimeout(r, 2));
                active -= 1;
                return { svg: `<svg id="${id}"></svg>` };
            }),
        };
        const results = await Promise.all([
            renderMermaidSerialized(mermaid, 'graph TD; A-->B', true),
            renderMermaidSerialized(mermaid, 'graph TD; C-->D', false),
            renderMermaidSerialized(mermaid, 'graph TD; E-->F', true),
        ]);
        expect(maxActive).toBe(1);
        expect(log.filter((_, i) => i % 2 === 0)).toEqual(['init:dark', 'init:default', 'init:dark']);
        const ids = mermaid.render.mock.calls.map((call) => call[0]);
        expect(new Set(ids).size).toBe(3);
        expect(results.map((svg) => svg.match(/id="([^"]+)"/)![1])).toEqual(ids);
        expect(mermaid.initialize.mock.calls[0][0]).toMatchObject({ securityLevel: 'strict', startOnLoad: false });
    });

    it('removes orphaned Mermaid temp/error nodes when a render fails', async () => {
        const removed: string[] = [];
        const doc = { getElementById: (id: string) => ({ remove: () => removed.push(id) }) };
        expect(cleanupMermaidArtifacts('mermaid-diag-9', doc)).toBe(2);
        expect(removed).toEqual(['dmermaid-diag-9', 'mermaid-diag-9']);
        expect(cleanupMermaidArtifacts('x', { getElementById: () => null })).toBe(0);
        expect(cleanupMermaidArtifacts('x', undefined)).toBe(0);

        removed.length = 0;
        vi.stubGlobal('document', doc);
        const mermaid = { initialize: vi.fn(), render: vi.fn(async () => { throw new Error('Parse error'); }) };
        await expect(renderMermaidSerialized(mermaid, 'INVALID', false)).rejects.toThrow('Parse error');
        const failedId = (mermaid.render.mock.calls[0] as unknown[])[0] as string;
        expect(removed).toEqual([`d${failedId}`, failedId]);
        vi.unstubAllGlobals();
    });

    it('discards results from superseded render generations', () => {
        const gen = createRenderGeneration();
        const first = gen.next();
        expect(gen.isCurrent(first)).toBe(true);
        const second = gen.next();
        expect(gen.isCurrent(first)).toBe(false);
        expect(gen.isCurrent(second)).toBe(true);
        gen.invalidate();
        expect(gen.isCurrent(second)).toBe(false);
    });

    it('clamps fullscreen zoom to 50%–400%', () => {
        expect(clampMermaidZoom(0.1)).toBe(0.5);
        expect(clampMermaidZoom(9)).toBe(4);
        expect(clampMermaidZoom(1.5)).toBe(1.5);
        expect(clampMermaidZoom(Number.NaN)).toBe(1);
    });
});

describe('MermaidRenderer (web)', () => {
    let mermaid: ReturnType<typeof fakeMermaid>;

    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        mocks.modalShow.mockReset();
        mocks.modalAlert.mockReset();
        mocks.setStringAsync.mockReset();
        mocks.setStringAsync.mockResolvedValue(true);
        mermaid = fakeMermaid();
        vi.stubGlobal('window', { mermaid });
        vi.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('renders simultaneous diagrams with distinct ids and sanitized SVG', async () => {
        let tree: any;
        await act(async () => {
            tree = create(React.createElement('View', null,
                React.createElement(MermaidRenderer, { content: 'graph TD; A-->B' }),
                React.createElement(MermaidRenderer, { content: 'graph TD; C-->D' }),
            ));
        });
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
        await flush();
        const diagrams = byTestId(tree, 'mermaid-diagram');
        expect(diagrams).toHaveLength(2);
        const htmls = diagrams.map((d: any) => d.props.dangerouslySetInnerHTML.__html as string);
        const ids = htmls.map((html: string) => html.match(/id="([^"]+)"/)![1]);
        expect(new Set(ids).size).toBe(2);
        expect(htmls.every((html: string) => !html.includes('<script'))).toBe(true);
        expect(htmls[0]).toContain('A-->B');
        expect(htmls[1]).toContain('C-->D');
        await act(async () => tree.unmount());
    });

    it('toggles source, copies source, and opens the zoom modal from the diagram or toolbar', async () => {
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(MermaidRenderer, { content: 'graph TD; A-->B' }));
        });
        await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
        await flush();
        expect(byTestId(tree, 'mermaid-card')).toHaveLength(1);

        await act(async () => byTestId(tree, 'mermaid-diagram')[0].props.onClick());
        expect(mocks.modalShow).toHaveBeenCalledTimes(1);
        const shown = mocks.modalShow.mock.calls[0][0];
        expect(shown.component).toBe(MermaidPreviewModal);
        expect(shown.animateExit).toBe(true);
        expect(byTestId(tree, 'mermaid-diagram')[0].props['data-yulor-mermaid-in']).toBe('true');
        expect(shown.props.source).toBe('graph TD; A-->B');
        expect(shown.props.dark).toBe(true);
        expect(shown.props.svg).toContain('<svg');
        expect(shown.props.svg).not.toContain('<script');

        await act(async () => byTestId(tree, 'mermaid-zoom')[0].props.onPress());
        expect(mocks.modalShow).toHaveBeenCalledTimes(2);

        await act(async () => byTestId(tree, 'mermaid-source-toggle')[0].props.onPress());
        expect(byTestId(tree, 'mermaid-diagram')).toHaveLength(0);
        expect(byTestId(tree, 'mermaid-source')).toHaveLength(1);
        expect(byTestId(tree, 'mermaid-source')[0].props.dataSet).toEqual({ yulorTabPanel: 'true', dir: 'right' });
        await act(async () => byTestId(tree, 'mermaid-source-toggle')[0].props.onPress());
        expect(byTestId(tree, 'mermaid-diagram')).toHaveLength(1);

        // Coming back is a tab switch, not a second first-render fade.
        expect(byTestId(tree, 'mermaid-diagram')[0].props).toMatchObject({ 'data-yulor-tab-panel': 'true', 'data-dir': 'left' });
        expect(byTestId(tree, 'mermaid-diagram')[0].props['data-yulor-mermaid-in']).toBeUndefined();

        await act(async () => byTestId(tree, 'mermaid-copy')[0].props.onPress());
        expect(mocks.setStringAsync).toHaveBeenCalledWith('graph TD; A-->B');
        await act(async () => tree.unmount());
    });

    it('shows a calm localized error with retry and copy source for invalid syntax', async () => {
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(MermaidRenderer, { content: 'INVALID graph' }));
        });
        await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
        await flush();
        expect(byTestId(tree, 'mermaid-error')).toHaveLength(1);
        const labels = tree.root.findAllByType('Text').map((n: any) => n.children.join(''));
        expect(labels).toContain('markdown.mermaidRenderFailed');
        expect(labels).toContain('INVALID graph');
        expect(labels).not.toContain('Mermaid diagram syntax error');

        await act(async () => byTestId(tree, 'mermaid-copy-source')[0].props.onPress());
        expect(mocks.setStringAsync).toHaveBeenCalledWith('INVALID graph');

        const callsBefore = mermaid.render.mock.calls.length;
        await act(async () => byTestId(tree, 'mermaid-retry')[0].props.onPress());
        await act(async () => { await new Promise((r) => setTimeout(r, MERMAID_UPDATE_DEBOUNCE_MS + 30)); });
        await flush();
        expect(mermaid.render.mock.calls.length).toBe(callsBefore + 1);
        await act(async () => tree.unmount());
    });

    it('debounces streaming updates and never lets a stale error overwrite a finished diagram', async () => {
        const pending: Array<Deferred<{ svg: string }>> = [];
        const slow = {
            initialize: vi.fn(),
            render: vi.fn((_id: string, text: string) => {
                const d = deferred<{ svg: string }>();
                pending.push(d);
                return d.promise.then((value) => {
                    if (text.includes('INVALID')) throw new Error('Parse error');
                    return value;
                });
            }),
        };
        vi.stubGlobal('window', { mermaid: slow });
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(MermaidRenderer, { content: 'graph TD; A' }));
        });
        await flush();
        // First mount renders immediately, without waiting for the debounce.
        expect(slow.render).toHaveBeenCalledTimes(1);
        pending[0].resolve({ svg: '<svg id="first"></svg>' });
        await flush();
        expect(byTestId(tree, 'mermaid-diagram')).toHaveLength(1);

        // Rapid streaming updates collapse into one render of the latest content.
        await act(async () => tree.update(React.createElement(MermaidRenderer, { content: 'graph TD; A-' })));
        await act(async () => tree.update(React.createElement(MermaidRenderer, { content: 'graph TD; A--' })));
        await act(async () => tree.update(React.createElement(MermaidRenderer, { content: 'INVALID partial' })));
        expect(slow.render).toHaveBeenCalledTimes(1);
        await act(async () => { await new Promise((r) => setTimeout(r, MERMAID_UPDATE_DEBOUNCE_MS + 30)); });
        await flush();
        expect(slow.render).toHaveBeenCalledTimes(2);
        expect(slow.render.mock.calls[1][1]).toBe('INVALID partial');

        // A newer, valid chunk arrives before the stale invalid render settles.
        await act(async () => tree.update(React.createElement(MermaidRenderer, { content: 'graph TD; A-->B' })));
        pending[1].resolve({ svg: '' });
        await flush();
        expect(byTestId(tree, 'mermaid-error')).toHaveLength(0);
        expect(byTestId(tree, 'mermaid-diagram')).toHaveLength(1);
        await act(async () => { await new Promise((r) => setTimeout(r, MERMAID_UPDATE_DEBOUNCE_MS + 30)); });
        await flush();
        expect(slow.render).toHaveBeenCalledTimes(3);
        pending[2].resolve({ svg: '<svg id="final"><text>A-->B</text></svg>' });
        await flush();
        expect(byTestId(tree, 'mermaid-diagram')[0].props.dangerouslySetInnerHTML.__html).toContain('final');
        await act(async () => tree.unmount());
    });
});

describe('MermaidPreviewModal', () => {
    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        mocks.setStringAsync.mockReset();
        mocks.setStringAsync.mockResolvedValue(true);
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('zooms between 50% and 400%, resets, copies source, closes, and sanitizes SVG', async () => {
        const onClose = vi.fn();
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(MermaidPreviewModal, { svg: '<svg><script>x</script><g onclick="y"></g></svg>', source: 'graph TD; A', dark: true, onClose }));
        });
        const html = tree.root.find((n: any) => n.type === 'div').props.dangerouslySetInnerHTML.__html as string;
        expect(html).not.toContain('<script');
        expect(html).not.toContain('onclick');
        const zoomLabel = () => byTestId(tree, 'mermaid-preview-reset')[0].findAllByType('Text')[0].children.join('');
        expect(zoomLabel()).toBe('100%');
        for (let i = 0; i < 20; i += 1) await act(async () => byTestId(tree, 'mermaid-preview-zoom-in')[0].props.onPress());
        expect(zoomLabel()).toBe('400%');
        for (let i = 0; i < 20; i += 1) await act(async () => byTestId(tree, 'mermaid-preview-zoom-out')[0].props.onPress());
        expect(zoomLabel()).toBe('50%');
        await act(async () => byTestId(tree, 'mermaid-preview-reset')[0].props.onPress());
        expect(zoomLabel()).toBe('100%');
        await act(async () => byTestId(tree, 'mermaid-preview-copy')[0].props.onPress());
        expect(mocks.setStringAsync).toHaveBeenCalledWith('graph TD; A');
        await act(async () => byTestId(tree, 'mermaid-preview-close')[0].props.onPress());
        expect(onClose).toHaveBeenCalledTimes(1);
        await act(async () => tree.unmount());
    });

    it('glides on buttons and double-click but tracks drag and wheel 1:1', async () => {
        const wheel: { current?: (event: any) => void } = {};
        const node = { addEventListener: (name: string, fn: any) => { if (name === 'wheel') wheel.current = fn; }, removeEventListener: () => {} };
        let tree: any;
        await act(async () => {
            tree = create(
                React.createElement(MermaidPreviewModal, { svg: '<svg></svg>', source: 'graph TD; A', onClose: vi.fn() }),
                { createNodeMock: (element: any) => (element.props.testID === 'mermaid-preview-frame' ? node : null) } as any,
            );
        });
        const zoom = () => tree.root.find((n: any) => n.type === 'div').props['data-yulor-mermaid-zoom'];
        const frame = () => byTestId(tree, 'mermaid-preview-frame')[0].props;
        const at = (clientX: number) => ({ pointerId: 1, button: 0, clientX, clientY: 0 });
        expect(zoom()).toBe('instant');
        await act(async () => byTestId(tree, 'mermaid-preview-zoom-in')[0].props.onPress());
        expect(zoom()).toBe('smooth');
        await act(async () => frame().onPointerDown(at(0)));
        expect(zoom()).toBe('instant');
        await act(async () => frame().onPointerMove(at(40)));
        await act(async () => frame().onPointerUp(at(40)));
        expect(zoom()).toBe('instant');
        await act(async () => byTestId(tree, 'mermaid-preview-reset')[0].props.onPress());
        expect(zoom()).toBe('smooth');
        await act(async () => wheel.current!({ deltaY: -100, preventDefault: () => {}, stopPropagation: () => {} }));
        expect(zoom()).toBe('instant');
        await act(async () => tree.unmount());
    });

    it('strips event attributes on <style> tags in both DOM and non-DOM sanitization paths', () => {
        // Non-DOM path
        const raw = '<svg><style onload="alert(1)" onerror="alert(2)">.node rect { fill: #fff; }</style><rect/></svg>';
        const regexClean = sanitizeMermaidSvg(raw);
        expect(regexClean).not.toMatch(/onload|onerror/i);
        expect(regexClean).toContain('.node rect');

        // Simulated DOM template path
        const attrs = new Map<string, string>([
            ['onload', 'alert(1)'],
            ['onerror', 'alert(2)'],
            ['type', 'text/css'],
        ]);
        const styleEl = {
            tagName: 'style',
            textContent: '.node rect { fill: #fff; }',
            removed: false,
            remove() { this.removed = true; },
            get attributes() {
                return Array.from(attrs.entries()).map(([name, value]) => ({ name, value }));
            },
            removeAttribute(name: string) { attrs.delete(name); },
            setAttribute(name: string, value: string) { attrs.set(name, value); },
        };
        const fakeTemplate = {
            innerHTML: '',
            content: { querySelectorAll: () => [styleEl] },
        };
        vi.stubGlobal('document', { createElement: () => fakeTemplate });
        try {
            sanitizeMermaidSvg(raw);
            expect(styleEl.removed).toBe(false);
            expect(attrs.has('onload')).toBe(false);
            expect(attrs.has('onerror')).toBe(false);
            expect(attrs.get('type')).toBe('text/css');
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
