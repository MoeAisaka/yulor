import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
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

const mockLanguageRef = vi.hoisted(() => ({ current: 'en' }));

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
vi.mock('@/text', () => ({
    getCurrentLanguage: () => mockLanguageRef.current,
    isChineseLanguage: () => mockLanguageRef.current.startsWith('zh'),
}));

import { brandLogoPalettes, type Personalization } from '@/sync/personalization';
import { YulorLogo, buildYulorLogoSvgString, resolveBrandLogoPalette } from './YulorLogo';
import { YulorLogoEasterEgg, nextLogoEasterEggCount } from './YulorLogoEasterEgg';
import { MARK_FITTED, MARK_JOIN_PATH, MARK_RX, MARK_STEM_PATH, MARK_STROKE_WIDTH } from './yulorMark';
import { resetFavicon, setFaviconAccent, updateFaviconWithNotification } from '@/utils/web/faviconGenerator';
import { CHRISTMAS_SKIN_PALETTE, CHRISTMAS_SPARK_OFFSETS, HOLIDAY_SKIN_PALETTES, SEASONAL_SKINS } from '@/utils/lmc/seasonalSkin';
import { EXTENDED_HOLIDAY_SKINS } from './holidaySkinArt';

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
        // Two strokes and nothing else: the one that joins is tinted, the one that runs through is white.
        expect(tree.root.findAllByType('circle')).toHaveLength(0);
        expect(tree.root.findAllByType('path').map((n: any) => [n.props.d, n.props.stroke])).toEqual([
            [MARK_JOIN_PATH, brandLogoPalettes.purple.dot],
            [MARK_STEM_PATH, '#FFFFFF'],
        ]);
        // The rim of light follows the corner the caller asked for.
        const [surface, rim] = tree.root.findAllByType('rect');
        expect(surface.props.rx).toBeCloseTo((11 / 42) * 64, 1);
        expect(rim.props.rx).toBeCloseTo(surface.props.rx - 0.5, 5);
        expect(rim.props.stroke).toBe(`url(#${tree.root.findAllByType('linearGradient')[1].props.id})`);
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
        expect(new Set(grads.map((n: any) => n.props.id)).size).toBe(4);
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

describe('one logo on every surface', () => {
    const app = resolve(__dirname, '../../..');
    const read = (file: string) => readFileSync(resolve(app, file), 'utf8');
    const pngSize = (bytes: Buffer) => [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];

    it('draws the static icon from the numbers the component uses', () => {
        const svg = read('public/yulor-icon.svg');
        for (const part of [MARK_JOIN_PATH, MARK_STEM_PATH, `rx="${MARK_RX}"`, `stroke-width="${MARK_STROKE_WIDTH}"`, ...Object.values(brandLogoPalettes.blue)]) expect(svg).toContain(part);
        expect(svg.replace(/ role="img"[^>]*><title[^>]*>Yulor<\/title>/, '>').trim()).toBe(buildYulorLogoSvgString('blue'));
        // The script that makes every icon file starts from the same drawing.
        expect(read('../../brand/yulor-mark.svg').replace(/>\s+</g, '><').trim()).toBe(svg.trim());
    });

    it('rounds every end and corner of both strokes, on the web and in the files', () => {
        let tree: any;
        act(() => { tree = create(React.createElement(YulorLogo, { size: 26, accent: 'rose' })); });
        const strokes = tree.root.findAllByType('path');
        expect(strokes.map((n: any) => [n.props.d, n.props.stroke])).toEqual([[MARK_JOIN_PATH, brandLogoPalettes.rose.dot], [MARK_STEM_PATH, '#FFFFFF']]);
        for (const n of strokes) expect(n.props).toMatchObject({ fill: 'none', strokeWidth: MARK_STROKE_WIDTH, strokeLinecap: 'round', strokeLinejoin: 'round' });
        tree.unmount();
        for (const accent of ['blue', 'green', 'purple', 'rose', 'amber'] as const) {
            expect(buildYulorLogoSvgString(accent).match(/<path [^>]*fill="none"[^>]*stroke-linecap="round" stroke-linejoin="round"\/>/g)).toHaveLength(2);
        }
    });

    it('leaves none of the old blue-purple mark behind', () => {
        for (const file of ['public/yulor-icon.svg', 'public/yulor.webmanifest', 'public/index.html', 'sources/app/+html.tsx', 'sources/sync/personalization.ts', 'sources/components/lmc/YulorLogo.tsx', 'sources/components/lmc/yulorMark.ts', 'app.config.js']) {
            expect(read(file), file).not.toMatch(/4c55ed|147de2|8df3dc|M12\.83 16\.97|yulor[23]\b/i);
        }
        for (const file of ['public/index.html', 'sources/app/+html.tsx', '../../deploy/lmc/publish-web.mjs']) expect(read(file).match(/\?v=yulor4/g), file).toHaveLength(2);
    });

    it('keeps both names of every icon file the same picture, at its size', () => {
        const bytes = (file: string) => readFileSync(resolve(app, file));
        for (const [a, b] of [['yulor-favicon.ico', 'favicon.ico'], ['yulor-favicon-active.ico', 'favicon-active.ico'], ['yulor-apple-touch-icon.png', 'apple-touch-icon.png'], ['yulor-icon-192.png', 'lmc-icon-192.png'], ['yulor-icon-512.png', 'lmc-icon-512.png']]) {
            expect(bytes(`public/${a}`).equals(bytes(`public/${b}`)), a).toBe(true);
        }
        expect(pngSize(bytes('public/yulor-apple-touch-icon.png'))).toEqual([180, 180]);
        const sizes: Record<string, number> = { 'yulor-icon.png': 1024, 'yulor-adaptive.png': 1024, 'yulor-monochrome.png': 256, 'yulor-splash.png': 512, 'yulor-favicon.png': 48, 'yulor-logo.png': 256, 'yulor-logo@2x.png': 512, 'yulor-logo@3x.png': 768 };
        expect(readdirSync(resolve(app, 'sources/assets/images')).filter((name) => name.startsWith('yulor-')).sort()).toEqual(Object.keys(sizes).sort());
        for (const [name, size] of Object.entries(sizes)) expect(pngSize(bytes(`sources/assets/images/${name}`)), name).toEqual([size, size]);
        const ico = bytes('public/yulor-favicon.ico');
        expect(Array.from({ length: ico.readUInt16LE(4) }, (_, i) => ico[6 + i * 16] || 256)).toEqual([16, 32, 48, 64, 128, 256]);
    });

    it('gives the 16px tab a drawing of its own, the same in the icon script and for every accent', () => {
        const fitted = buildYulorLogoSvgString('blue', { fitted: true });
        for (const part of [MARK_FITTED.join, MARK_FITTED.stem, `stroke-width="${MARK_FITTED.width}"`, '#EEF4FF']) {
            expect(fitted).toContain(part);
            expect(read('../../brand/render-icons.cjs')).toContain(part);
        }
        expect(fitted).not.toContain('stroke="url(#r)"');
        expect(read('sources/utils/web/faviconGenerator.ts')).toContain('fitted: true');
        expect(new Set(Object.keys(brandLogoPalettes).map((accent) => buildYulorLogoSvgString(accent, { fitted: true }))).size).toBe(5);
    });

    it('cuts the notification badge out of the mark, with no white ring for dark tab bars', () => {
        const svg = buildYulorLogoSvgString('rose', { activeBadge: true });
        expect(svg).toMatch(/<g mask="url\(#m\)">.*<\/g><circle [^>]*fill="#FF3B30"\/><\/svg>$/);
        expect(svg).not.toMatch(/<circle [^>]*stroke/);
        expect(buildYulorLogoSvgString('rose')).not.toContain('mask');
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
                tree = create(React.createElement(YulorLogoEasterEgg, { size: 26, borderRadius: 8, seasonalSkin: null }));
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

const allIds = (tree: any): string[] => tree.root
    .findAll((node: any) => typeof node.type === 'string' && typeof node.props.id === 'string')
    .map((node: any) => node.props.id);

const clickTimes = (tree: any, n: number) => {
    const btn = tree.root.findByProps({ testID: 'yulor-logo-easter-egg' });
    for (let i = 0; i < n; i += 1) {
        act(() => {
            vi.advanceTimersByTime(150);
            btn.props.onPress();
        });
    }
};

describe('Christmas auto-skin on the top-left logo', () => {
    it('keeps the plain mark by default and draws the Santa hat in an overflowing overlay without changing the size × size box', () => {
        let tree: any;
        act(() => {
            tree = create(React.createElement(React.Fragment, null,
                React.createElement(YulorLogo, { size: 26, borderRadius: 8 }),
                React.createElement(YulorLogo, { size: 26, borderRadius: 8, seasonalSkin: 'christmas' }),
                React.createElement(YulorLogo, { size: 24, borderRadius: 7, seasonalSkin: 'christmas' }),
            ));
        });
        const frames = tree.root.findAll((n: any) => n.type === 'span' && n.props['data-yulor-logo-frame'] === 'christmas');
        expect(frames).toHaveLength(2);
        expect(frames[0].props.style).toMatchObject({ position: 'relative', width: 26, height: 26, overflow: 'visible' });
        expect(frames[1].props.style).toMatchObject({ width: 24, height: 24 });

        const overlay = frames[0].findByProps({ 'data-yulor-seasonal-skin': 'christmas' });
        expect(overlay.props.viewBox).toBe('-32 -32 128 128');
        expect(overlay.props.width).toBe(52);
        expect(overlay.props.style).toMatchObject({ position: 'absolute', left: -13, top: -13, pointerEvents: 'none' });
        expect(overlay.findAll((n: any) => n.props.className === 'yulor-xmas-pom')).toHaveLength(1);
        expect(overlay.findAll((n: any) => n.props['data-yulor-xmas-hat'] === 'A')).toHaveLength(1);
        // Snow-white brim carries a warm-gold hairline; the contact shadow is clipped to the squircle.
        expect(overlay.findAll((n: any) => n.type === 'rect' && n.props.stroke === CHRISTMAS_SKIN_PALETTE.light.goldHairline)).toHaveLength(1);
        const clip = overlay.findByType('clipPath');
        expect(clip.findByType('rect').props.rx).toBeCloseTo((8 / 26) * 64, 1);

        // Every gradient / clip / filter id is unique across all rendered logos.
        const ids = allIds(tree);
        expect(ids.length).toBeGreaterThan(10);
        expect(new Set(ids).size).toBe(ids.length);
        tree.unmount();
    });

    it('mounts the hat inside the boop wrapper so hat, pom-pom and logo wobble together', () => {
        vi.useFakeTimers();
        try {
            let tree: any;
            act(() => {
                tree = create(React.createElement(YulorLogoEasterEgg, { size: 26, borderRadius: 8, seasonalSkin: 'christmas' }));
            });
            const logos = tree.root.findAll((n: any) => typeof n.type !== 'string' && n.props.borderRadius === 8 && 'seasonalSkin' in n.props && n.props.testID === undefined);
            expect(logos.length).toBeGreaterThan(0);
            expect(logos.every((n: any) => n.props.seasonalSkin === 'christmas')).toBe(true);
            act(() => {
                tree.root.findByProps({ testID: 'yulor-logo-easter-egg' }).props.onPress();
            });
            const boop = tree.root.find((n: any) => n.props.dataSet?.yulorLogoBoop === 'a');
            expect(boop.findAll((n: any) => n.props['data-yulor-seasonal-skin'] === 'christmas')).toHaveLength(1);
            expect(boop.findAll((n: any) => n.props.className === 'yulor-xmas-pom')).toHaveLength(1);
            tree.unmount();
        } finally {
            vi.useRealTimers();
        }
    });

    it('turns the 10th click into "Merry Xmas!" with a gold star and 9 festive sparkles, and keeps Thanks! otherwise', () => {
        vi.useFakeTimers();
        try {
            let tree: any;
            act(() => {
                tree = create(React.createElement(YulorLogoEasterEgg, { size: 26, borderRadius: 8, seasonalSkin: 'christmas' }));
            });
            clickTimes(tree, 10);
            const pill = tree.root.findByProps({ testID: 'yulor-logo-easter-thanks' });
            const text = pill.findByType('Text');
            expect(text.props.children).toBe('Merry Xmas!');
            expect(Number.isInteger(text.props.style.fontSize)).toBe(true);
            expect(text.props.style.color).toBe(CHRISTMAS_SKIN_PALETTE.light.pillText);
            expect(pill.props.style.backgroundColor).toBe('#FFFFFF');
            expect(pill.props.style.borderColor).toBe(CHRISTMAS_SKIN_PALETTE.light.pillBorder);
            expect(pill.findAll((n: any) => n.props['data-yulor-xmas-star'] === 'true')).toHaveLength(1);
            const sparks = tree.root.findAll((n: any) => n.props.dataSet?.yulorEggSpark === 'true');
            expect(sparks).toHaveLength(CHRISTMAS_SPARK_OFFSETS.length);
            expect(sparks[0].props.style.backgroundColor).toBe(CHRISTMAS_SKIN_PALETTE.light.sparkCrimson);
            expect(sparks[1].props.style.backgroundColor).toBe(CHRISTMAS_SKIN_PALETTE.light.sparkGold);
            expect(sparks[2].props.style.backgroundColor).toBe(CHRISTMAS_SKIN_PALETTE.light.sparkFrost);
            tree.unmount();

            act(() => {
                tree = create(React.createElement(YulorLogoEasterEgg, { size: 26, borderRadius: 8, seasonalSkin: null }));
            });
            vi.advanceTimersByTime(5000);
            clickTimes(tree, 10);
            expect(tree.root.findByProps({ testID: 'yulor-logo-easter-thanks' }).findByType('Text').props.children).toBe('Thanks!');
            expect(tree.root.findAll((n: any) => n.props.dataSet?.yulorEggSpark === 'true')).toHaveLength(5);
            expect(tree.root.findAll((n: any) => n.props['data-yulor-seasonal-skin'] === 'christmas')).toHaveLength(0);
            tree.unmount();
        } finally {
            vi.useRealTimers();
        }
    });

    it('follows the local calendar by default: hat and Merry Xmas! on Dec 25, plain logo and Thanks! on Dec 27', () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date(2026, 11, 25, 10, 0, 0));
            let tree: any;
            act(() => {
                tree = create(React.createElement(YulorLogoEasterEgg, { size: 26, borderRadius: 8 }));
            });
            expect(tree.root.findAll((n: any) => n.props['data-yulor-seasonal-skin'] === 'christmas')).toHaveLength(1);
            clickTimes(tree, 10);
            expect(tree.root.findByProps({ testID: 'yulor-logo-easter-thanks' }).findByType('Text').props.children).toBe('Merry Xmas!');
            act(() => {
                tree.unmount();
            });

            vi.setSystemTime(new Date(2026, 11, 27, 10, 0, 0));
            act(() => {
                tree = create(React.createElement(YulorLogoEasterEgg, { size: 26, borderRadius: 8 }));
            });
            expect(tree.root.findAll((n: any) => n.props['data-yulor-seasonal-skin'] === 'christmas')).toHaveLength(0);
            clickTimes(tree, 10);
            expect(tree.root.findByProps({ testID: 'yulor-logo-easter-thanks' }).findByType('Text').props.children).toBe('Thanks!');
            act(() => {
                tree.unmount();
            });
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('full-year holiday toppers on the logo', () => {
    afterEach(() => {
        mockThemeRef.current = { ...mockThemeRef.current, dark: false };
    });

    it('draws every one of the 12 skins at once without a duplicate id or a changed layout box', () => {
        let tree: any;
        act(() => {
            tree = create(React.createElement(React.Fragment, null, ...SEASONAL_SKINS.map((skin) =>
                React.createElement(YulorLogo, { key: skin, size: 26, borderRadius: 8, seasonalSkin: skin }))));
        });
        for (const skin of SEASONAL_SKINS) {
            const frame = tree.root.find((n: any) => n.type === 'span' && n.props['data-yulor-logo-frame'] === skin);
            expect(frame.props.style).toMatchObject({ position: 'relative', width: 26, height: 26, overflow: 'visible' });
            const overlay = frame.findByProps({ 'data-yulor-seasonal-skin': skin });
            expect(overlay.props.viewBox).toBe('-32 -32 128 128');
            expect(overlay.props.width).toBe(52);
            expect(overlay.props.style).toMatchObject({ position: 'absolute', left: -13, top: -13, pointerEvents: 'none' });
        }
        const ids = allIds(tree);
        expect(new Set(ids).size).toBe(ids.length);
        // Every url(#…) points at an id that exists.
        const known = new Set(ids);
        for (const node of tree.root.findAll((n: any) => typeof n.type === 'string')) {
            for (const key of ['fill', 'filter', 'clipPath']) {
                const ref = /^url\(#(.+)\)$/.exec(String(node.props[key] ?? ''))?.[1];
                if (ref) expect(known.has(ref)).toBe(true);
            }
        }
        tree.unmount();
    });

    it.each(EXTENDED_HOLIDAY_SKINS)('%s: layered art, clipped contact shadow, drop shadow and motion in both themes', (skin) => {
        for (const dark of [false, true]) {
            mockThemeRef.current = { ...mockThemeRef.current, dark };
            let tree: any;
            act(() => {
                tree = create(React.createElement(YulorLogo, { size: 26, borderRadius: 8, seasonalSkin: skin }));
            });
            const palette = HOLIDAY_SKIN_PALETTES[skin][dark ? 'dark' : 'light'];
            const topper = tree.root.findByProps({ 'data-yulor-hol-topper': skin });
            expect(topper.findAll((n: any) => typeof n.type === 'string' && ['path', 'circle', 'ellipse', 'rect'].includes(n.type)).length).toBeGreaterThanOrEqual(15);
            expect(topper.findByType('clipPath').findByType('rect').props.rx).toBeCloseTo((8 / 26) * 64, 1);
            const shadow = topper.find((n: any) => n.type === 'ellipse' && /-blur\)$/.test(String(n.props.filter)));
            expect(shadow.parent.props.clipPath).toMatch(/-clip\)$/);
            expect(topper.findByType('feDropShadow').props.floodColor).toBe(palette.dropShadow);
            expect(topper.findAll((n: any) => n.props.stroke === palette.highlight).length).toBeGreaterThan(0);
            expect(topper.findAll((n: any) => n.props.className === 'yulor-hol-sway')).toHaveLength(1);
            expect(topper.findAll((n: any) => String(n.props.className ?? '').startsWith('yulor-hol-twinkle')).length).toBeGreaterThan(0);
            tree.unmount();
        }
    });
});
