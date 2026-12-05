import { describe, expect, it } from 'vitest';
import type { InspectedBrowserElement } from '@/sync/workspaceFeatures';
import {
    computeOverlayRectPercent,
    extractStyleSummaryChips,
    formatDesignModePrompt,
} from './browserDesignMode';

const sampleElement: InspectedBrowserElement = {
    tagName: 'button',
    classList: ['primary-cta'],
    selector: '[data-testid="submit-order"]',
    testId: 'submit-order',
    componentName: 'SubmitOrderButton',
    textSnippet: 'Submit Order',
    outerHtmlSnippet: '<button data-testid="submit-order" class="primary-cta">Submit Order</button>',
    rect: { x: 320, y: 180, width: 160, height: 45 },
    styles: {
        display: 'inline-flex',
        fontSize: '14px',
        fontWeight: '600',
        color: 'rgb(255, 255, 255)',
        backgroundColor: 'rgb(37, 99, 235)',
        padding: '8px 16px',
        borderRadius: '8px',
    },
};

describe('browserDesignMode', () => {
    it('computes clamped percentage overlay coordinates', () => {
        expect(computeOverlayRectPercent(sampleElement.rect, { width: 1280, height: 900 })).toEqual({
            leftPct: 25,
            topPct: 20,
            widthPct: 12.5,
            heightPct: 5,
        });
        const clamped = computeOverlayRectPercent({ x: -20, y: 890, width: 2000, height: 100 }, { width: 1280, height: 900 });
        expect(clamped.leftPct).toBe(0);
        expect(clamped.widthPct).toBe(100);
        expect(clamped.topPct + clamped.heightPct).toBeLessThanOrEqual(100);
    });

    it('extracts concise style chips', () => {
        const chips = extractStyleSummaryChips(sampleElement.styles);
        expect(chips.find((c) => c.label === 'font')?.value).toBe('14px / 600');
        expect(chips.find((c) => c.label === 'radius')?.value).toBe('8px');
        expect(chips.length).toBeLessThanOrEqual(6);
    });

    it('formats a structured UI edit prompt with selector, component, styles, and instruction', () => {
        const prompt = formatDesignModePrompt({
            element: sampleElement,
            pageUrl: 'https://demo.local/checkout',
            instruction: '把圆角改成 12px，背景色换成深蓝',
        });
        expect(prompt).toContain('[Browser Design Mode 元素定位]');
        expect(prompt).toContain('`[data-testid="submit-order"]`');
        expect(prompt).toContain('`SubmitOrderButton`');
        expect(prompt).toContain('160×45px');
        expect(prompt).toContain('borderRadius: 8px');
        expect(prompt).toContain('把圆角改成 12px，背景色换成深蓝');
    });
});
