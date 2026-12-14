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
vi.mock('./navigation/MobileHeaderScrim', () => ({
    MobileHeaderScrim: 'MobileHeaderScrim',
    MOBILE_STRONG_HEADER_SCRIM_RESTING_OPACITY: 0,
    MOBILE_STRONG_HEADER_SCRIM_UNDERLAP_OPACITY: 1,
}));
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('@/hooks/usePersonalizationMotion', () => ({ usePersonalizationMotion: () => 'full' }));

import { buildChatHeaderWebScrimStyles, CHAT_HEADER_WEB_FEATHER_HEIGHT } from './ChatHeaderView';
import {
    IOS_STANDALONE_PWA_TOP_CLEARANCE,
    resolveIosStandalonePwaTopClearance,
} from './navigation/headerMetrics';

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
        { label: 'desktop / no safe area (insets.top = 0)', barBottom: 48 },
        { label: 'iPhone standalone PWA (30px clearance + 56px bar)', barBottom: 86 },
        { label: 'iPhone notch PWA with safe area + clearance', barBottom: 145 },
    ])('positions the frosted feather strictly below barBottom with zero control overlap: $label', ({ barBottom }) => {
        const out = buildChatHeaderWebScrimStyles(barBottom, CHAT_HEADER_WEB_FEATHER_HEIGHT, '#FAFAFA');
        expect(CHAT_HEADER_WEB_FEATHER_HEIGHT).toBe(40);
        expect(out.top).toBe(barBottom);
        expect(out.height).toBe(40);
        expect(out.totalHeight).toBe(barBottom + 40);
        expect(out.WebkitMaskImage).toBe(out.maskImage);

        const stops = parseMask(out.maskImage);
        expect(stops[0]).toEqual({ alpha: 1, at: 0 });
        for (let i = 1; i < stops.length; i += 1) {
            expect(stops[i].alpha).toBeLessThanOrEqual(stops[i - 1].alpha);
            expect(stops[i].at).toBeGreaterThanOrEqual(stops[i - 1].at);
        }
        expect(out.maskImage.endsWith('transparent 100%)')).toBe(true);
        expect(stops.at(-1)).toEqual({ alpha: 0, at: 100 });

        expect(out.backgroundImage.startsWith('linear-gradient(to bottom, #FAFAFA 0%, ')).toBe(true);
        expect(out.backgroundImage).toContain('color-mix(in srgb, #FAFAFA 10%, transparent) 100%');
    });

    it('guards degenerate input', () => {
        const out = buildChatHeaderWebScrimStyles(-5, 0, '#000');
        expect(out.top).toBe(0);
        expect(out.height).toBe(1);
        expect(out.totalHeight).toBe(1);
        expect(out.maskImage.endsWith('transparent 100%)')).toBe(true);
    });
});

describe('resolveIosStandalonePwaTopClearance', () => {
    it('adds 30px top clearance only for iOS / iPadOS standalone web PWAs', () => {
        expect(IOS_STANDALONE_PWA_TOP_CLEARANCE).toBe(30);
        expect(resolveIosStandalonePwaTopClearance({
            platform: 'web',
            standalone: true,
            userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15',
            maxTouchPoints: 5,
        })).toBe(30);
        expect(resolveIosStandalonePwaTopClearance({
            platform: 'web',
            standalone: true,
            userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
            maxTouchPoints: 5,
        })).toBe(30);
    });

    it('returns 0 for regular iOS Safari tabs, desktop browsers, Android PWAs, and native', () => {
        expect(resolveIosStandalonePwaTopClearance({
            platform: 'web',
            standalone: false,
            userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15',
            maxTouchPoints: 5,
        })).toBe(0);
        expect(resolveIosStandalonePwaTopClearance({
            platform: 'web',
            standalone: true,
            userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/135.0',
            maxTouchPoints: 0,
        })).toBe(0);
        expect(resolveIosStandalonePwaTopClearance({
            platform: 'web',
            standalone: true,
            userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36',
            maxTouchPoints: 5,
        })).toBe(0);
        expect(resolveIosStandalonePwaTopClearance({
            platform: 'ios',
            standalone: true,
            userAgent: 'iPhone',
            maxTouchPoints: 5,
        })).toBe(0);
    });
});
