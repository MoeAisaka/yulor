import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';

const mocks = vi.hoisted(() => ({
    platform: { OS: 'web' as string },
    dark: false,
    tier: {
        loaded: true,
        summary: { tier: 'basic', boundDeviceCount: 0, companionDeviceCount: 0, outdatedCompanionCount: 0, nextTier: 'plus', primaryAction: 'ssh' } as any,
    },
    refresh: vi.fn(),
}));

vi.mock('react-native', () => ({
    Platform: mocks.platform,
    View: 'View',
    Text: 'Text',
    ScrollView: 'ScrollView',
    Pressable: 'Pressable',
}));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: mocks.dark,
            colors: {
                surface: mocks.dark ? '#212121' : '#ffffff',
                surfaceHigh: '#f1f5f9',
                text: mocks.dark ? '#ececec' : '#111827',
                textSecondary: mocks.dark ? '#a8a8ad' : '#6b7280',
                textLink: mocks.dark ? '#70A7FF' : '#0060F0',
                divider: '#E5E7EB',
            },
        },
    }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'InteractionPressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/modal', () => ({ Modal: { show: vi.fn() } }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'en' }));
vi.mock('@/sync/useYulorTier', () => ({
    useYulorTier: () => mocks.tier,
    refreshYulorTier: mocks.refresh,
}));
vi.mock('./UtilityDialog', () => ({
    UtilityDialog: ({ children, testID }: any) => React.createElement('Dialog', { testID }, children),
}));

import { YulorTierDialog } from './YulorTierDialog';
import {
    ensureTierPrismStyles,
    isTierSpotlight,
    tierCtaVisual,
    tierFoil,
    tierStateInk,
    type TierScheme,
} from './yulorTierVisuals';

const CSS_ONLY = ['backgroundImage', 'boxShadow', 'transition', 'animation', 'backgroundSize'];

function setTier(tier: 'basic' | 'plus' | 'pro', action: string = 'ssh') {
    mocks.tier = {
        loaded: true,
        summary: {
            tier,
            boundDeviceCount: tier === 'basic' ? 0 : 1,
            companionDeviceCount: tier === 'pro' ? 1 : 0,
            outdatedCompanionCount: 0,
            nextTier: tier === 'basic' ? 'plus' : tier === 'plus' ? 'pro' : null,
            primaryAction: action,
        },
    };
}

async function render() {
    let tree: any;
    await act(async () => { tree = create(React.createElement(YulorTierDialog, { onClose: vi.fn() })); });
    return tree;
}
const flat = (node: any) => (typeof node.props.style === 'function' ? node.props.style({ pressed: false }) : node.props.style) ?? {};
const card = (tree: any, id: string) => flat(tree.root.findByProps({ testID: `yulor-tier-step-${id}` }));
const cta = (tree: any) => tree.root.findByProps({ testID: 'yulor-tier-cta' });

// ---- WCAG helpers (colors composited over a known backdrop) ----
type RGBA = [number, number, number, number];
function parse(color: string): RGBA {
    const hex = color.match(/^#([0-9a-f]{6})$/i);
    if (hex) return [parseInt(hex[1].slice(0, 2), 16), parseInt(hex[1].slice(2, 4), 16), parseInt(hex[1].slice(4, 6), 16), 1];
    const m = color.match(/rgba?\(([^)]+)\)/)!;
    const [r, g, b, a = '1'] = m[1].split(',').map((x) => x.trim());
    return [+r, +g, +b, +a];
}
function over(fg: RGBA, bg: RGBA): RGBA {
    const a = fg[3];
    return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a), 1];
}
function lum([r, g, b]: RGBA) {
    const c = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
}
function contrast(a: RGBA, b: RGBA) {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}
function gradientStops(gradient: string): string[] {
    return gradient.match(/#[0-9a-fA-F]{6}/g) ?? [];
}

describe('YulorTierDialog · Prism Foil', () => {
    beforeEach(() => {
        mocks.platform.OS = 'web';
        mocks.dark = false;
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    });
    afterEach(() => { vi.unstubAllGlobals(); });

    it.each(['dark', 'light'] as const)('puts the spotlight on the upgrade target, not basic (%s)', async (scheme) => {
        mocks.dark = scheme === 'dark';
        setTier('basic');
        const tree = await render();

        // Basic is current but calm: matte surface, no glow or top catchlight.
        expect(card(tree, 'basic').backgroundImage).toContain('linear-gradient');
        expect(card(tree, 'basic').boxShadow).toBeUndefined();
        // Plus is the next step: obsidian/ceramic spotlight with radial sheen, depth shadow, and 1px specular rim.
        expect(card(tree, 'plus').boxShadow).toBeTruthy();
        expect(card(tree, 'plus').backgroundImage).toContain('radial-gradient');
        expect(tree.root.findByProps({ testID: 'yulor-tier-rim-plus' })).toBeTruthy();
        // Pro is still locked: subtle ambient wash without spotlight elevation, with faint crown rim.
        expect(card(tree, 'pro').boxShadow).toBeUndefined();
        expect(card(tree, 'pro').backgroundImage).toContain('radial-gradient');
        expect(tree.root.findByProps({ testID: 'yulor-tier-rim-pro' })).toBeTruthy();
        await act(async () => tree.unmount());
    });

    it.each(['dark', 'light'] as const)('lights the current tier at plus and pro (%s)', async (scheme) => {
        mocks.dark = scheme === 'dark';
        setTier('plus', 'companion');
        let tree = await render();
        expect(card(tree, 'plus').boxShadow).toBeTruthy();
        expect(card(tree, 'pro').boxShadow).toBeTruthy(); // next
        expect(card(tree, 'basic').boxShadow).toBeUndefined();
        await act(async () => tree.unmount());

        setTier('pro', 'manage');
        tree = await render();
        expect(card(tree, 'pro').boxShadow).toBeTruthy();
        expect(card(tree, 'plus').boxShadow).toBeUndefined(); // unlocked base
        expect(tree.root.findByProps({ testID: 'yulor-tier-icon-pro' })).toBeTruthy();
        await act(async () => tree.unmount());
    });

    it('maps each primary action to its architectural CTA surface and keeps manage neutral', async () => {
        mocks.dark = true;
        setTier('basic', 'ssh');
        let tree = await render();
        expect(flat(cta(tree)).backgroundColor).toBe('#F4F4F5');
        expect(flat(cta(tree)).backgroundImage).toContain('#FFFFFF');
        expect(cta(tree).props.dataSet).toEqual({ yulorPrism: 'sheen' });
        await act(async () => tree.unmount());

        mocks.dark = false;
        for (const action of ['companion', 'upgrade_companion']) {
            setTier('plus', action);
            tree = await render();
            expect(flat(cta(tree)).backgroundColor).toBe('#111827');
            expect(cta(tree).props.dataSet).toEqual({ yulorPrism: 'sheen' });
            await act(async () => tree.unmount());
        }

        setTier('pro', 'manage');
        tree = await render();
        expect(flat(cta(tree)).backgroundImage).toBeUndefined();
        expect(cta(tree).props.dataSet).toBeUndefined();
        expect(flat(cta(tree)).backgroundColor).toBe('#ffffff');
        await act(async () => tree.unmount());
    });

    it('never leaks CSS-only properties or data attributes on native', async () => {
        mocks.platform.OS = 'ios';
        for (const scheme of ['dark', 'light'] as const) {
            mocks.dark = scheme === 'dark';
            setTier('basic', 'ssh');
            const tree = await render();
            for (const id of ['basic', 'plus', 'pro']) {
                const style = card(tree, id);
                for (const key of CSS_ONLY) expect(style).not.toHaveProperty(key);
                expect(style.backgroundColor).toBeTruthy();
                expect(style.borderColor).toBeTruthy();
                expect(tree.root.findByProps({ testID: `yulor-tier-step-${id}` }).props.dataSet).toBeUndefined();
            }
            for (const key of CSS_ONLY) expect(flat(cta(tree))).not.toHaveProperty(key);
            expect(cta(tree).props.dataSet).toBeUndefined();
            expect(flat(cta(tree)).backgroundColor).toBe(scheme === 'dark' ? '#F4F4F5' : '#111827');
            await act(async () => tree.unmount());
        }
    });

    it('keeps testIDs and copy intact', async () => {
        setTier('plus', 'companion');
        const tree = await render();
        for (const id of ['yulor-tier-dialog', 'yulor-tier-step-basic', 'yulor-tier-step-plus', 'yulor-tier-step-pro', 'yulor-tier-cta']) {
            expect(tree.root.findByProps({ testID: id })).toBeTruthy();
        }
        expect(mocks.refresh).toHaveBeenCalledWith(true);
        await act(async () => tree.unmount());
    });

    it.each(['dark', 'light'] as const)('holds >= 4.5:1 text contrast on every card, pill and CTA (%s)', (scheme: TierScheme) => {
        const dialogBg: RGBA = scheme === 'dark' ? [24, 24, 27, 1] : [255, 255, 255, 1];
        for (const tier of ['plus', 'pro'] as const) {
            for (const spotlight of [false, true]) {
                const foil = tierFoil(tier, scheme, spotlight);
                const baseBg = over(parse(foil.fallbackBg), dialogBg);
                // Also test peak radial wash composited over the obsidian/ceramic base.
                const washMatches = foil.gradient.match(/rgba\([^)]+\)/g) ?? [];
                const backdrops = [baseBg, ...washMatches.map((w) => over(parse(w), baseBg))];
                for (const bg of backdrops) {
                    for (const ink of [foil.title!, foil.summary!, foil.bullet!]) {
                        expect(contrast(over(parse(ink), bg), bg), `${scheme} ${tier} ${spotlight} ${ink}`).toBeGreaterThanOrEqual(4.5);
                    }
                    for (const ink of [foil.ok, foil.iconFg]) {
                        expect(contrast(over(parse(ink), bg), bg), `${scheme} ${tier} ${spotlight} icon ${ink}`).toBeGreaterThanOrEqual(3);
                    }
                }
            }
        }
        for (const action of ['ssh', 'companion'] as const) {
            const v = tierCtaVisual(action, scheme)!;
            for (const stop of [...gradientStops(v.gradient), v.fallbackBg]) {
                expect(contrast(parse(v.ink), parse(stop)), `${scheme} ${action} ${stop}`).toBeGreaterThanOrEqual(4.5);
            }
        }
        for (const t of ['plus', 'pro'] as const) {
            const cardBg = over(parse(tierFoil(t, scheme, true).fallbackBg), dialogBg);
            for (const state of ['next', 'current', 'unlocked'] as const) {
                const ink = tierStateInk(t, state, scheme);
                const pillBg = over(parse(ink.bg), cardBg);
                expect(contrast(over(parse(ink.fg), pillBg), pillBg), `${scheme} ${t} ${state}`).toBeGreaterThanOrEqual(4.5);
            }
        }
        expect(isTierSpotlight('next') && isTierSpotlight('current') && !isTierSpotlight('locked') && !isTierSpotlight('unlocked')).toBe(true);
    });
});

describe('ensureTierPrismStyles', () => {
    afterEach(() => { vi.unstubAllGlobals(); mocks.platform.OS = 'web'; });

    function fakeDocument() {
        const appended: any[] = [];
        return {
            appended,
            doc: {
                head: {
                    querySelector: (sel: string) => (sel.includes('data-yulor-tier-prism="1"') ? appended[0] ?? null : null),
                    appendChild: (el: any) => { appended.push(el); },
                },
                createElement: () => ({ attrs: {} as Record<string, string>, textContent: '', setAttribute(k: string, v: string) { this.attrs[k] = v; } }),
            },
        };
    }

    it('injects one stylesheet, honors reduced motion, and is idempotent', () => {
        const { appended, doc } = fakeDocument();
        vi.stubGlobal('document', doc);
        ensureTierPrismStyles();
        ensureTierPrismStyles();
        expect(appended).toHaveLength(1);
        expect(appended[0].attrs['data-yulor-tier-prism']).toBe('1');
        const css: string = appended[0].textContent;
        expect(css).toContain('@media (prefers-reduced-motion: reduce)');
        expect(css).toContain('[data-yulor-prism~="sheen"]');
        expect(css).not.toContain('9.5s ease infinite');
    });

    it('is a no-op without a document or off Web', () => {
        expect(() => ensureTierPrismStyles()).not.toThrow();
        const { appended, doc } = fakeDocument();
        vi.stubGlobal('document', doc);
        mocks.platform.OS = 'android';
        ensureTierPrismStyles();
        expect(appended).toHaveLength(0);
    });
});
