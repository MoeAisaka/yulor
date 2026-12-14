import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mockThemeRef = vi.hoisted(() => ({
    current: {
        dark: false,
        personalization: { accent: 'blue' } as { accent?: string } | undefined,
        colors: {
            text: '#111827',
            textSecondary: '#6B7280',
            textLink: '#0060F0',
            divider: '#E5E7EB',
            surface: '#FFFFFF',
            surfaceHigh: '#F3F4F6',
            surfaceHighest: '#E5E7EB',
        },
    },
}));

vi.mock('react-native', () => ({
    Platform: { OS: 'web', select: (map: Record<string, unknown>) => map.web ?? map.default },
    View: 'View',
    Text: 'Text',
    Pressable: 'Pressable',
}));
vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: 'Pressable',
}));
vi.mock('@/components/StyledText', () => ({
    Text: 'Text',
}));
vi.mock('@/constants/Typography', () => ({
    Typography: { default: () => ({}) },
}));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: mockThemeRef.current }),
}));

import { brandLogoPalettes, type Personalization } from '@/sync/personalization';
import { YulorLogo, buildYulorLogoSvgString, resolveBrandLogoPalette } from './YulorLogo';
import { YulorLogoEasterEgg, nextLogoEasterEggCount } from './YulorLogoEasterEgg';
import { resetFavicon, setFaviconAccent, updateFaviconWithNotification } from '@/utils/web/faviconGenerator';

describe('YulorLogo dynamic Personalization accent', () => {
    afterEach(() => {
        mockThemeRef.current = {
            dark: false,
            personalization: { accent: 'blue' },
            colors: {
                text: '#111827',
                textSecondary: '#6B7280',
                textLink: '#0060F0',
                divider: '#E5E7EB',
                surface: '#FFFFFF',
                surfaceHigh: '#F3F4F6',
                surfaceHighest: '#E5E7EB',
            },
        };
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
        mockThemeRef.current = { ...mockThemeRef.current, dark: false, personalization: { accent: 'purple' } };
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
        mockThemeRef.current = {
            ...mockThemeRef.current,
            dark: true,
            personalization: undefined,
        };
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

        // Even when blue is already active, a stale legacy /favicon.ico link must be upgraded to /yulor-favicon.ico.
        link.href = '/favicon.ico?v=legacy1';
        setFaviconAccent('blue');
        expect(link.type).toBe('image/x-icon');
        expect(link.href.startsWith('/yulor-favicon.ico?t=')).toBe(true);

        expect(buildYulorLogoSvgString('amber', { activeBadge: true })).toContain(brandLogoPalettes.amber.start);
    });
});

describe('YulorLogoEasterEgg hidden click micro-interaction', () => {
    it('increments continuously across multiples of 10 and resets after idle window', () => {
        let count = 0;
        for (let i = 1; i <= 20; i += 1) {
            count = nextLogoEasterEggCount(count, 200);
            expect(count).toBe(i);
        }
        expect(nextLogoEasterEggCount(10, 200)).toBe(11);
        expect(nextLogoEasterEggCount(6, 5000)).toBe(1);
    });

    it('renders hidden by default, shows 👍 +1 on first click, and bursts plain white-pill Thanks! on every 10th click', () => {
        vi.useFakeTimers();
        try {
            let tree: any;
            act(() => {
                tree = create(React.createElement(YulorLogoEasterEgg, { size: 26, borderRadius: 8 }));
            });

            const btn = tree.root.findByProps({ testID: 'yulor-logo-easter-egg' });
            expect(btn.props.interaction).toBe('none');
            expect(tree.root.findAllByProps({ testID: 'yulor-logo-easter-burst-1' })).toHaveLength(0);

            act(() => {
                btn.props.onPress();
            });
            const burst1 = tree.root.findByProps({ testID: 'yulor-logo-easter-burst-1' });
            expect(burst1.findByType('Text').props.children).toBe('👍 +1');
            expect(burst1.props.style.backgroundColor).toBe('#FFFFFF');

            for (let i = 2; i <= 10; i += 1) {
                act(() => {
                    vi.advanceTimersByTime(150);
                    btn.props.onPress();
                });
            }
            const thanks = tree.root.findByProps({ testID: 'yulor-logo-easter-thanks' });
            expect(thanks.findByType('Text').props.children).toBe('Thanks!');
            expect(thanks.props.style.backgroundColor).toBe('#FFFFFF');

            act(() => {
                vi.advanceTimersByTime(2500);
            });
            expect(tree.root.findAllByProps({ testID: 'yulor-logo-easter-thanks' })).toHaveLength(0);
            tree.unmount();
        } finally {
            vi.useRealTimers();
        }
    });
});
