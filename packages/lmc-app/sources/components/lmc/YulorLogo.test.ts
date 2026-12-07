import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mockThemeRef = vi.hoisted(() => ({
    current: {
        dark: false,
        personalization: { accent: 'blue' } as { accent?: string } | undefined,
    },
}));

vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
}));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: mockThemeRef.current }),
}));

import { brandLogoPalettes, type Personalization } from '@/sync/personalization';
import { YulorLogo, buildYulorLogoSvgString, resolveBrandLogoPalette } from './YulorLogo';
import { resetFavicon, setFaviconAccent, updateFaviconWithNotification } from '@/utils/web/faviconGenerator';

describe('YulorLogo dynamic Personalization accent', () => {
    afterEach(() => {
        mockThemeRef.current = { dark: false, personalization: { accent: 'blue' } };
        delete (globalThis as { document?: unknown }).document;
    });

    it('maps every personalization accent to a distinct gradient palette and falls back safely to blue', () => {
        const accents: Personalization['accent'][] = ['blue', 'green', 'purple', 'rose', 'amber'];
        const seenStarts = new Set<string>();
        for (const accent of accents) {
            const p = resolveBrandLogoPalette(accent);
            expect(p.accent).toBe(accent);
            expect(p.start).toBe(brandLogoPalettes[accent].start);
            expect(p.end).toBe(brandLogoPalettes[accent].end);
            expect(p.dot).toBe(brandLogoPalettes[accent].dot);
            seenStarts.add(p.start);
        }
        expect(seenStarts.size).toBe(accents.length);
        expect(resolveBrandLogoPalette('unknown').accent).toBe('blue');
        expect(resolveBrandLogoPalette(undefined).accent).toBe('blue');
    });

    it('automatically inherits theme.personalization.accent and supports explicit override & missing personalization fallback', () => {
        mockThemeRef.current = { dark: false, personalization: { accent: 'purple' } };
        let tree: any;
        act(() => {
            tree = create(React.createElement(YulorLogo, { size: 42, borderRadius: 11, accessibilityLabel: 'Yulor' }));
        });
        const svg = tree.root.findByType('svg');
        expect(svg.props['data-yulor-logo']).toBe('purple');
        expect(svg.props.width).toBe(42);
        expect(svg.props.role).toBe('img');
        expect(svg.props['aria-label']).toBe('Yulor');
        const stops = tree.root.findAllByType('stop');
        expect(stops[0].props.stopColor).toBe(brandLogoPalettes.purple.start);
        expect(stops[1].props.stopColor).toBe(brandLogoPalettes.purple.end);
        const dot = tree.root.findByType('circle');
        expect(dot.props.fill).toBe(brandLogoPalettes.purple.dot);
        tree.unmount();

        // Explicit accent prop overrides theme accent; missing personalization safely falls back to blue.
        mockThemeRef.current = { dark: true, personalization: undefined };
        act(() => {
            tree = create(React.createElement(React.Fragment, null,
                React.createElement(YulorLogo, { size: 26, borderRadius: 8 }),
                React.createElement(YulorLogo, { size: 26, borderRadius: 8, accent: 'rose' }),
            ));
        });
        const svgs = tree.root.findAllByType('svg');
        expect(svgs).toHaveLength(2);
        expect(svgs[0].props['data-yulor-logo']).toBe('blue');
        expect(svgs[1].props['data-yulor-logo']).toBe('rose');
        const grads = tree.root.findAllByType('linearGradient');
        expect(grads[0].props.id).not.toBe(grads[1].props.id);
        tree.unmount();
    });

    it('syncs Web favicon SVG with active personalization accent and preserves it across notification badges', () => {
        const link = { rel: 'icon', type: 'image/x-icon', href: '/yulor-favicon.ico' };
        (globalThis as unknown as { document: unknown }).document = {
            querySelector: (sel: string) => (sel === 'link[rel="icon"]' ? link : null),
            createElement: () => link,
            head: { appendChild: vi.fn() },
        };

        setFaviconAccent('green');
        expect(link.type).toBe('image/svg+xml');
        expect(decodeURIComponent(link.href)).toContain(brandLogoPalettes.green.start);
        expect(decodeURIComponent(link.href)).not.toContain('#FF3B30');

        updateFaviconWithNotification();
        expect(link.type).toBe('image/svg+xml');
        expect(decodeURIComponent(link.href)).toContain(brandLogoPalettes.green.start);
        expect(decodeURIComponent(link.href)).toContain('#FF3B30');

        resetFavicon();
        expect(link.type).toBe('image/svg+xml');
        expect(decodeURIComponent(link.href)).toContain(brandLogoPalettes.green.start);
        expect(decodeURIComponent(link.href)).not.toContain('#FF3B30');

        setFaviconAccent('blue');
        expect(link.type).toBe('image/x-icon');
        expect(link.href.startsWith('/yulor-favicon.ico?t=')).toBe(true);

        expect(buildYulorLogoSvgString('amber', { activeBadge: true })).toContain(brandLogoPalettes.amber.start);
    });
});
