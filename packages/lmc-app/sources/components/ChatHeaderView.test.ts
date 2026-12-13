import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    Animated: { Value: class { constructor(public value: number) {} }, timing: () => ({ start: () => {} }), View: 'Animated.View' },
    View: 'View',
    Platform: { OS: 'web', select: (spec: Record<string, unknown>) => spec.web ?? spec.default },
}));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: { create: (fn: any) => (typeof fn === 'function' ? fn({ dark: false, colors: { surface: '#fff', glass: {} } }) : fn) },
    useUnistyles: () => ({ theme: { dark: false, colors: { surface: '#fff', header: { tint: '#000' } } } }),
}));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('./lmc/YulorIcon', () => ({ YulorIcon: 'YulorIcon' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/utils/platform', () => ({ isRunningOnMac: () => false }));
vi.mock('@/utils/responsive', () => ({ useHeaderHeight: () => 44, useIsTablet: () => false }));
vi.mock('@/components/layout', () => ({ layout: { headerMaxWidth: 800 } }));
vi.mock('./MobileGlass', () => ({ MobileGlassSurface: 'MobileGlassSurface' }));
vi.mock('./lmc/elevation', () => ({ lmcElevation: () => ({}), lmcSurfaceBorder: () => ({}) }));
vi.mock('./BubblePressable', () => ({ BubblePressable: 'BubblePressable' }));
vi.mock('./navigation/headerMetrics', () => ({
    MOBILE_GLASS_CONTROL_RADIUS: 22,
    MOBILE_GLASS_CONTROL_SIZE: 44,
    MOBILE_GLASS_HEADER_HEIGHT: 52,
    DESKTOP_HEADER_HEIGHT: 56,
    resolveTitlePillInset: () => 0,
}));
vi.mock('./navigation/MobileHeaderScrim', () => ({
    MobileHeaderScrim: 'MobileHeaderScrim',
    MOBILE_STRONG_HEADER_SCRIM_RESTING_OPACITY: 0,
    MOBILE_STRONG_HEADER_SCRIM_UNDERLAP_OPACITY: 1,
}));
vi.mock('@/text', () => ({ t: (key: string) => key }));

import { buildChatHeaderWebScrimStyles, CHAT_HEADER_WEB_FEATHER_HEIGHT } from './ChatHeaderView';

type Stop = { alpha: number; at: number };
function parseMask(mask: string): Stop[] {
    const body = mask.replace(/^linear-gradient\(to bottom, /, '').replace(/\)$/, '');
    return body.split(/,\s(?![^()]*\))/).map((stop) => {
        const at = Number(stop.match(/([\d.]+)%$/)![1]);
        if (stop.startsWith('#000')) return { alpha: 1, at };
        if (stop.startsWith('transparent')) return { alpha: 0, at };
        return { alpha: Number(stop.match(/rgba\(0, 0, 0, ([\d.]+)\)/)![1]), at };
    });
}

describe('buildChatHeaderWebScrimStyles', () => {
    it.each([
        { label: 'desktop / no safe area (insets.top = 0)', barBottom: 44 },
        { label: 'iPhone notch PWA (insets.top = 59)', barBottom: 103 },
    ])('keeps the whole bar opaque and feathers 76px strictly below it: $label', ({ barBottom }) => {
        const out = buildChatHeaderWebScrimStyles(barBottom, CHAT_HEADER_WEB_FEATHER_HEIGHT, '#FAFAFA');
        expect(CHAT_HEADER_WEB_FEATHER_HEIGHT).toBe(76);
        expect(out.height).toBe(barBottom + 76);
        expect(out.solidEndPct).toBeCloseTo((barBottom / (barBottom + 76)) * 100, 2);
        expect(out.WebkitMaskImage).toBe(out.maskImage);

        const stops = parseMask(out.maskImage);
        // 0% .. solidEndPct is fully masked in.
        expect(stops[0]).toEqual({ alpha: 1, at: 0 });
        expect(stops[1]).toEqual({ alpha: 1, at: out.solidEndPct });
        // Every partial stop is strictly below the bar bottom.
        const feather = stops.slice(2);
        for (const stop of feather) {
            expect(stop.at).toBeGreaterThan(out.solidEndPct);
            expect((stop.at / 100) * out.height).toBeGreaterThan(barBottom);
        }
        // Monotonic fade that ends exactly at transparent 100%.
        for (let i = 1; i < stops.length; i += 1) {
            expect(stops[i].alpha).toBeLessThanOrEqual(stops[i - 1].alpha);
            expect(stops[i].at).toBeGreaterThanOrEqual(stops[i - 1].at);
        }
        expect(out.maskImage.endsWith('transparent 100%)')).toBe(true);
        expect(stops.at(-1)).toEqual({ alpha: 0, at: 100 });

        // The tint is the opaque surface across the bar, then fades.
        expect(out.backgroundImage.startsWith(`linear-gradient(to bottom, #FAFAFA 0%, #FAFAFA ${out.solidEndPct}%, `)).toBe(true);
        expect(out.backgroundImage).toContain('color-mix(in srgb, #FAFAFA 25%, transparent) 100%');
    });

    it('covers the notch: with insets.top = 59 the header row itself (59..103px) is never translucent', () => {
        const out = buildChatHeaderWebScrimStyles(103, 76, '#111');
        const stops = parseMask(out.maskImage);
        const firstPartial = stops.find((stop) => stop.alpha < 1)!;
        expect((firstPartial.at / 100) * out.height).toBeGreaterThan(103);
        // The old fixed-percentage mask had dropped to 0.42 at 55% (≈98px) of a 179px veil.
        expect(out.solidEndPct).toBeGreaterThan(57);
    });

    it('guards degenerate input', () => {
        const out = buildChatHeaderWebScrimStyles(-5, 0, '#000');
        expect(out.height).toBe(1);
        expect(out.solidEndPct).toBe(0);
        expect(out.maskImage.endsWith('transparent 100%)')).toBe(true);
    });
});
