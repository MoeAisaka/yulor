// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
    expandHorizontalOverflow,
    mergeInlineClientRects,
    normalizeClonedDocumentColors,
    normalizeCssColorValue,
    normalizeWrappedInlineBoxes,
    resolveCssColorFunction,
} from './messageImage.web';
import { readingStyles } from '@/components/markdown/readingStyles';

vi.mock('@/text', () => ({ t: (key: string) => key }));

describe('messageImage.web CSS Color 4/5 normalization', () => {
    it('converts color(srgb ...), color(srgb-linear ...), and color(display-p3 ...) into rgb/rgba', () => {
        expect(resolveCssColorFunction('color(srgb 0 0.376471 0.941176)', null)).toBe('rgb(0, 96, 240)');
        expect(resolveCssColorFunction('color(srgb 0 0.376471 0.941176 / 0.45)', null)).toBe('rgba(0, 96, 240, 0.45)');
        expect(resolveCssColorFunction('color(srgb 100% 50% none / 50%)', null)).toBe('rgba(255, 128, 0, 0.5)');
        expect(resolveCssColorFunction('color(srgb 0.2 0.4 0.8 / 0)', null)).toBe('rgba(0, 0, 0, 0)');
        expect(resolveCssColorFunction('color(srgb-linear 1 0 0)', null)).toBe('rgb(255, 0, 0)');
        expect(resolveCssColorFunction('color(display-p3 0 0 1 / 0.8)', null)).toMatch(/^rgba\(\d+, \d+, 255, 0\.8\)$/);
    });

    it('uses a 1x1 2D canvas pixel sample for color-mix(...) and oklch(...)', () => {
        const fakeCtx = {
            clearRect: vi.fn(),
            fillRect: vi.fn(),
            fillStyle: '',
            getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([37, 99, 235, 102]) })),
        } as unknown as CanvasRenderingContext2D;

        expect(resolveCssColorFunction('color-mix(in srgb, #2563eb 40%, transparent)', fakeCtx)).toBe('rgba(37, 99, 235, 0.4)');
        expect(resolveCssColorFunction('oklch(0.62 0.19 259 / 0.4)', fakeCtx)).toBe('rgba(37, 99, 235, 0.4)');
    });

    it('normalizes nested color functions inside compound CSS values without altering property names', () => {
        const resolver = (expr: string) => expr.startsWith('color(')
            ? resolveCssColorFunction(expr, null)
            : 'rgba(0, 96, 240, 0.35)';

        expect(normalizeCssColorValue('0px 8px 24px color(srgb 0 0 0 / 0.12)', resolver))
            .toBe('0px 8px 24px rgba(0, 0, 0, 0.12)');
        expect(normalizeCssColorValue('linear-gradient(180deg, color-mix(in srgb, rgb(0, 96, 240) 35%, transparent), rgba(0, 0, 0, 0))', resolver))
            .toBe('linear-gradient(180deg, rgba(0, 96, 240, 0.35), rgba(0, 0, 0, 0))');
        expect(normalizeCssColorValue('background-color: #ffffff;', resolver))
            .toBe('background-color: #ffffff;');
    });

    it('scrubs both computed color(srgb ...) properties and readingStyles color-mix(...) rules on cloned documents', () => {
        const doc = document.implementation.createHTMLDocument('clone');
        const styleEl = doc.createElement('style');
        styleEl.textContent = readingStyles;
        doc.head.appendChild(styleEl);

        const prose = doc.createElement('div');
        prose.setAttribute('data-lmc-prose', 'prose');
        const link = doc.createElement('a');
        link.setAttribute('data-lmc-link', 'true');
        link.textContent = 'Link';
        prose.appendChild(link);
        doc.body.appendChild(prose);

        const realGetComputedStyle = window.getComputedStyle.bind(window);
        vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element) => {
            const base = realGetComputedStyle(el);
            if (el === link) {
                return {
                    getPropertyValue: (prop: string) => prop === 'text-decoration-color'
                        ? 'color(srgb 0 0.376471 0.941176 / 0.45)'
                        : base.getPropertyValue(prop),
                } as CSSStyleDeclaration;
            }
            return base;
        });

        normalizeClonedDocumentColors(doc, (expr) => expr.startsWith('color(')
            ? resolveCssColorFunction(expr, null)
            : 'rgba(0, 96, 240, 0.45)');

        expect(link.style.getPropertyValue('text-decoration-color')).toBe('rgba(0, 96, 240, 0.45)');
        expect(styleEl.textContent).not.toMatch(/color-mix\s*\(/i);
        vi.restoreAllMocks();
    });
});

function makeDomRect(left: number, top: number, width: number, height: number): DOMRect {
    return {
        x: left,
        y: top,
        left,
        top,
        width,
        height,
        right: left + width,
        bottom: top + height,
        toJSON: () => ({}),
    } as DOMRect;
}

function makeRectList(rects: DOMRect[]): DOMRectList {
    return Object.assign([...rects], {
        item: (index: number) => rects[index] ?? null,
    }) as unknown as DOMRectList;
}

describe('messageImage.web wrapped inline box normalization', () => {
    it('merges same-line fragments, drops zero-area rects, and sorts distinct visual lines', () => {
        const merged = mergeInlineClientRects([
            makeDomRect(0, 0, 0, 20),
            makeDomRect(120, 48, 80, 21),
            makeDomRect(200, 49, 45, 19),
            makeDomRect(420, 20, 140, 21),
        ]);
        expect(merged).toEqual([
            { left: 420, top: 20, right: 560, bottom: 41 },
            { left: 120, top: 48, right: 245, bottom: 69 },
        ]);
    });

    it('replaces multi-line wrapped inline code with per-line underlay boxes and leaves single-line spans untouched', () => {
        const doc = document.implementation.createHTMLDocument('clone');
        const root = doc.createElement('div');
        const body = doc.createElement('div');
        const single = doc.createElement('span');
        single.textContent = '#REF!';
        const wrapped = doc.createElement('span');
        wrapped.setAttribute('data-lmc-inline-code', 'true');
        wrapped.textContent = '团队统筹管理（仅管理岗，10分）';
        const ignoredWrap = doc.createElement('div');
        ignoredWrap.setAttribute('data-image-export-ignore', 'true');
        const ignoredSpan = doc.createElement('span');
        ignoredSpan.textContent = 'copy';
        ignoredWrap.appendChild(ignoredSpan);

        body.append(single, wrapped, ignoredWrap);
        root.appendChild(body);
        doc.body.appendChild(root);

        body.getBoundingClientRect = () => makeDomRect(50, 100, 700, 80);
        single.getClientRects = () => makeRectList([makeDomRect(60, 102, 50, 21)]);
        wrapped.getClientRects = () => makeRectList([
            makeDomRect(400, 102, 340, 21),
            makeDomRect(52, 130, 180, 21),
        ]);
        ignoredSpan.getClientRects = () => makeRectList([
            makeDomRect(400, 102, 40, 21),
            makeDomRect(52, 130, 40, 21),
        ]);

        const mockStyle = (props: Record<string, string>) => ({
            display: props.display ?? 'block',
            visibility: props.visibility ?? 'visible',
            position: props.position ?? 'static',
            zIndex: props.zIndex ?? 'auto',
            getPropertyValue: (name: string) => props[name] ?? '',
        }) as unknown as CSSStyleDeclaration;

        vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element) => {
            if (el === body) {
                return mockStyle({
                    display: 'block',
                    position: 'static',
                    zIndex: 'auto',
                    'border-left-width': '2px',
                    'border-top-width': '1px',
                });
            }
            if (el === single || el === wrapped || el === ignoredSpan) {
                return mockStyle({
                    display: 'inline',
                    'background-color': 'color(srgb 0 0.376471 0.941176 / 0.1)',
                    'background-image': 'none',
                    'box-shadow': 'none',
                    opacity: '1',
                    'box-decoration-break': 'clone',
                    'border-top-width': '1px',
                    'border-top-style': 'solid',
                    'border-top-color': 'rgba(0, 0, 0, 0.12)',
                    'border-right-width': '1px',
                    'border-right-style': 'solid',
                    'border-right-color': 'rgba(0, 0, 0, 0.12)',
                    'border-bottom-width': '1px',
                    'border-bottom-style': 'solid',
                    'border-bottom-color': 'rgba(0, 0, 0, 0.12)',
                    'border-left-width': '1px',
                    'border-left-style': 'solid',
                    'border-left-color': 'rgba(0, 0, 0, 0.12)',
                    'border-top-left-radius': '5px',
                    'border-top-right-radius': '5px',
                    'border-bottom-right-radius': '5px',
                    'border-bottom-left-radius': '5px',
                });
            }
            return mockStyle({ display: 'block' });
        });

        const count = normalizeWrappedInlineBoxes(doc, root, (expr) => resolveCssColorFunction(expr, null));
        expect(count).toBe(1);
        expect(body.style.position).toBe('relative');
        expect(body.style.zIndex).toBe('0');
        expect(single.style.backgroundColor).toBe('');
        expect(wrapped.style.getPropertyValue('background-color')).toBe('transparent');
        expect(wrapped.style.getPropertyValue('border-top-color')).toBe('transparent');
        expect(wrapped.style.borderTopWidth).toBe('');

        const fragments = [...body.querySelectorAll<HTMLElement>('[data-lmc-inline-box-fragment="true"]')];
        expect(fragments).toHaveLength(2);
        // Offset by hostRect (50, 100) + host border (2, 1) = (52, 101)
        expect(fragments[0].style.left).toBe('348px');
        expect(fragments[0].style.top).toBe('1px');
        expect(fragments[0].style.width).toBe('340px');
        expect(fragments[0].style.height).toBe('21px');
        expect(fragments[0].style.zIndex).toBe('-1');
        expect(fragments[0].style.backgroundColor).toBe('rgba(0, 96, 240, 0.1)');
        expect(fragments[0].style.borderTopLeftRadius).toBe('5px');
        expect(fragments[0].style.borderTopRightRadius).toBe('5px');

        expect(fragments[1].style.left).toBe('0px');
        expect(fragments[1].style.top).toBe('29px');
        expect(fragments[1].style.width).toBe('180px');
        expect(fragments[1].style.height).toBe('21px');
        expect(fragments[1].style.borderTopLeftRadius).toBe('5px');
        expect(fragments[1].style.borderBottomRightRadius).toBe('5px');
        vi.restoreAllMocks();
    });

    it('applies slice borders and radii only to the start and end lines when box-decoration-break is slice', () => {
        const doc = document.implementation.createHTMLDocument('clone');
        const root = doc.createElement('div');
        const para = doc.createElement('div');
        const span = doc.createElement('span');
        span.textContent = 'line1 line2 line3';
        para.appendChild(span);
        root.appendChild(para);
        doc.body.appendChild(root);

        para.getBoundingClientRect = () => makeDomRect(0, 0, 500, 90);
        span.getClientRects = () => makeRectList([
            makeDomRect(200, 0, 300, 20),
            makeDomRect(0, 28, 500, 20),
            makeDomRect(0, 56, 150, 20),
        ]);

        vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element) => {
            if (el === span) {
                return {
                    display: 'inline',
                    visibility: 'visible',
                    getPropertyValue: (name: string) => ({
                        'background-color': 'rgb(248, 248, 248)',
                        'background-image': 'none',
                        'box-shadow': 'none',
                        opacity: '0.72',
                        'box-decoration-break': 'slice',
                        'border-top-width': '1px',
                        'border-top-style': 'solid',
                        'border-top-color': 'rgb(200, 200, 200)',
                        'border-right-width': '1px',
                        'border-right-style': 'solid',
                        'border-right-color': 'rgb(200, 200, 200)',
                        'border-bottom-width': '1px',
                        'border-bottom-style': 'solid',
                        'border-bottom-color': 'rgb(200, 200, 200)',
                        'border-left-width': '1px',
                        'border-left-style': 'solid',
                        'border-left-color': 'rgb(200, 200, 200)',
                        'border-top-left-radius': '4px',
                        'border-top-right-radius': '4px',
                        'border-bottom-right-radius': '4px',
                        'border-bottom-left-radius': '4px',
                    } as Record<string, string>)[name] ?? '',
                } as unknown as CSSStyleDeclaration;
            }
            return {
                display: 'block',
                position: 'relative',
                zIndex: '0',
                getPropertyValue: () => '',
            } as unknown as CSSStyleDeclaration;
        });

        expect(normalizeWrappedInlineBoxes(doc, root)).toBe(1);
        const fragments = [...para.querySelectorAll<HTMLElement>('[data-lmc-inline-box-fragment="true"]')];
        expect(fragments).toHaveLength(3);
        expect(fragments[0].style.borderLeft).toContain('solid');
        expect(fragments[0].style.borderRight).toBe('');
        expect(fragments[0].style.borderTopLeftRadius).toBe('4px');
        expect(fragments[0].style.borderTopRightRadius).toBe('');
        expect(fragments[0].style.opacity).toBe('0.72');

        expect(fragments[1].style.borderLeft).toBe('');
        expect(fragments[1].style.borderRight).toBe('');

        expect(fragments[2].style.borderLeft).toBe('');
        expect(fragments[2].style.borderRight).toContain('solid');
        expect(fragments[2].style.borderTopRightRadius).toBe('4px');
        expect(fragments[2].style.borderBottomRightRadius).toBe('4px');
        vi.restoreAllMocks();
    });
});

describe('messageImage.web expandHorizontalOverflow', () => {
    it('keeps non-overflowing containers and root width untouched, and expands only overflowing scrollers', () => {
        const doc = document.implementation.createHTMLDocument('overflow');
        const root = doc.createElement('div');
        const roundedCard = doc.createElement('div');
        const wideScroller = doc.createElement('div');
        root.append(roundedCard, wideScroller);
        doc.body.appendChild(root);

        const defineMetrics = (el: HTMLElement, m: { clientWidth: number; scrollWidth: number; offsetWidth: number }) => {
            Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => m.clientWidth });
            Object.defineProperty(el, 'scrollWidth', { configurable: true, get: () => m.scrollWidth });
            Object.defineProperty(el, 'offsetWidth', { configurable: true, get: () => m.offsetWidth });
        };

        defineMetrics(root, { clientWidth: 760, scrollWidth: 760, offsetWidth: 760 });
        defineMetrics(roundedCard, { clientWidth: 712, scrollWidth: 712, offsetWidth: 714 });
        defineMetrics(wideScroller, { clientWidth: 712, scrollWidth: 712, offsetWidth: 712 });

        vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element) => ({
            overflowX: el === roundedCard ? 'hidden' : el === wideScroller ? 'auto' : 'visible',
            boxSizing: 'border-box',
        }) as unknown as CSSStyleDeclaration);

        expandHorizontalOverflow(root);
        expect(roundedCard.style.width).toBe('');
        expect(roundedCard.style.overflow).toBe('');
        expect(wideScroller.style.width).toBe('');
        expect(root.style.width).toBe('');

        // Now simulate actual horizontal overflow on wideScroller + root.
        defineMetrics(wideScroller, { clientWidth: 710, scrollWidth: 1100, offsetWidth: 712 });
        defineMetrics(root, { clientWidth: 760, scrollWidth: 1124, offsetWidth: 760 });
        expandHorizontalOverflow(root);
        expect(wideScroller.style.width).toBe('1102px');
        expect(wideScroller.style.overflow).toBe('visible');
        expect(root.style.width).toBe('1148px');
        vi.restoreAllMocks();
    });
});
