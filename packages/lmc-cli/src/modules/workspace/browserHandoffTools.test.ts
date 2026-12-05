import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
    buildElementInspectorExpression,
    sanitizeDiagnosticUrl,
} from './browserHandoffTools';

function createMockElement(opts: {
    tagName: string;
    id?: string;
    classList?: string[];
    attrs?: Record<string, string>;
    innerText?: string;
    outerHTML?: string;
    rect?: { left: number; top: number; width: number; height: number };
    shadowChild?: any;
    parentElement?: any;
    reactComponentName?: string;
}) {
    const attrs = opts.attrs ?? {};
    const el: any = {
        nodeType: 1,
        tagName: opts.tagName.toUpperCase(),
        id: opts.id ?? '',
        classList: opts.classList ?? [],
        innerText: opts.innerText ?? '',
        textContent: opts.innerText ?? '',
        outerHTML: opts.outerHTML ?? `<${opts.tagName.toLowerCase()}></${opts.tagName.toLowerCase()}>`,
        parentElement: opts.parentElement ?? null,
        children: [],
        getAttribute(name: string) {
            return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
        },
        getBoundingClientRect() {
            return opts.rect ?? { left: 100, top: 48, width: 140, height: 36 };
        },
        cloneNode() {
            return {
                outerHTML: el.outerHTML,
                querySelectorAll: () => [],
            };
        },
    };
    if (opts.shadowChild) {
        el.shadowRoot = {
            elementFromPoint: () => opts.shadowChild,
        };
    }
    if (opts.reactComponentName) {
        function Comp() {}
        Object.defineProperty(Comp, 'displayName', { value: opts.reactComponentName });
        el.__reactFiber$test = { type: Comp, return: null };
    }
    return el;
}

describe('browserHandoffTools (Design Mode Inspector)', () => {
    it('sanitizes diagnostic URLs by stripping query parameters and credentials', () => {
        expect(sanitizeDiagnosticUrl('https://user:pass@example.com/app/login?token=secret#frag')).toBe('https://example.com/app/login');
        expect(sanitizeDiagnosticUrl('data:image/png;base64,AAA')).toBe('data:[omitted]');
    });

    it('extracts selector, React component, rect, and curated computed styles through shadow DOM', () => {
        const innerBtn = createMockElement({
            tagName: 'button',
            classList: ['primary-cta', 'rounded'],
            attrs: { 'data-testid': 'checkout-btn', 'aria-label': 'Checkout now', role: 'button' },
            innerText: 'Proceed to Checkout',
            outerHTML: '<button data-testid="checkout-btn" class="primary-cta rounded">Proceed to Checkout</button>',
            rect: { left: 210.4, top: 88.6, width: 164.2, height: 40.1 },
            reactComponentName: 'CheckoutButton',
        });
        const shadowHost = createMockElement({
            tagName: 'div',
            shadowChild: innerBtn,
        });

        const expr = buildElementInspectorExpression(250, 100);
        const result = runInNewContext(expr, {
            document: { elementFromPoint: () => shadowHost },
            window: {
                getComputedStyle: () => ({
                    display: 'inline-flex',
                    position: 'static',
                    width: '164px',
                    height: '40px',
                    padding: '8px 16px',
                    margin: '0px',
                    gap: '8px',
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: '14px',
                    fontWeight: '600',
                    fontFamily: 'Inter, sans-serif',
                    color: 'rgb(255, 255, 255)',
                    backgroundColor: 'rgb(37, 99, 235)',
                    borderRadius: '10px',
                    border: '0px none rgb(255, 255, 255)',
                }),
            },
        });

        expect(result).toMatchObject({
            tagName: 'button',
            selector: '[data-testid="checkout-btn"]',
            testId: 'checkout-btn',
            ariaLabel: 'Checkout now',
            role: 'button',
            componentName: 'CheckoutButton',
            textSnippet: 'Proceed to Checkout',
            rect: { x: 210, y: 89, width: 164, height: 40 },
        });
        // Defaults like static position, 0px margin, 0px none border are omitted
        expect(result.styles.position).toBeUndefined();
        expect(result.styles.margin).toBeUndefined();
        expect(result.styles.border).toBeUndefined();
        expect(result.styles.backgroundColor).toBe('rgb(37, 99, 235)');
        expect(result.styles.borderRadius).toBe('10px');
    });

    it('redacts password input values and text snippets', () => {
        const pwdInput = createMockElement({
            tagName: 'input',
            id: 'user-password',
            attrs: { type: 'password', autocomplete: 'current-password', name: 'password' },
            innerText: 'SuperSecret123!',
            outerHTML: '<input id="user-password" type="password" value="SuperSecret123!" />',
        });

        const expr = buildElementInspectorExpression(300, 200);
        const result = runInNewContext(expr, {
            document: { elementFromPoint: () => pwdInput },
            window: { getComputedStyle: () => ({ display: 'block', fontSize: '14px' }) },
        });

        expect(result.selector).toBe('#user-password');
        expect(result.textSnippet).toBe('[redacted]');
        expect(result.outerHtmlSnippet).not.toContain('SuperSecret123!');
        expect(result.outerHtmlSnippet).toContain('value="[redacted]"');
    });
});
