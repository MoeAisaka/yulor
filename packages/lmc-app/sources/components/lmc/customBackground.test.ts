import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ theme: {} as any }));
vi.mock('react-native', () => ({ Platform: { OS: 'web', select: (options: any) => options.web }, Image: { getSize: vi.fn() } }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: state.theme }) }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/components/ui/tokens', async () => ({ lmcColors: (await import('./lmcColors')).lmcColors }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'en', isChineseLanguage: () => false }));
vi.mock('@/sync/apiBriefings', () => ({}));
vi.mock('@/utils/personalizationFontAssets', () => ({ loadUIFont: vi.fn() }));

import { darkTheme, lightTheme } from '@/theme';
import { SURFACE_BACKGROUND_PRESETS, accentColors, personalizationDefaults, personalizationMetrics, type Personalization } from '@/sync/personalization';
import { personalizationPalette } from '@/sync/personalizationPalette';
import { useLoungePalette } from './briefings/loungeTheme';
import { stage, useHubPalette } from './resourceHub/native/hubTheme';
import { hasCustomBackground } from './shellCanvas';

const wear = (dark: boolean, change: Partial<Personalization> = {}) => {
    const base = dark ? darkTheme : lightTheme;
    const value = { ...personalizationDefaults, ...change };
    state.theme = { ...base, colors: personalizationPalette(base as any, value), personalization: personalizationMetrics(value) };
};
const channels = (color: string) => (color.startsWith('#') ? [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16)) : color.match(/\d+/g)!.slice(0, 3).map(Number));
const luminance = (color: string) => channels(color).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a: string, b: string) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);

describe('the two rooms and the background the user picked', () => {
    beforeEach(() => wear(false));

    it('keep their own look, to the last value, while there is none', () => {
        for (const [dark, lounge, hub] of [
            [false, { canvas: '#FAFAFA', paper: '#FFFFFF', ink: '#18181B', sub: '#575757', mute: '#666666', line: 'rgba(24,24,27,0.13)', soft: 'rgba(24,24,27,0.045)', live: '#15803D' },
                { canvas: 'rgb(242,242,244)', paper: 'rgb(255,255,255)', raised: 'rgb(255,255,255)', ink: 'rgb(20,20,22)', sub: 'rgb(82,82,88)', mute: 'rgb(98,98,105)', line: 'rgba(20,20,24,0.09)', fill: 'rgb(246,246,247)', fill2: 'rgb(233,233,236)' }],
            [true, { canvas: '#18181B', paper: '#27272A', ink: '#F5F5F5', sub: '#BBBBBB', mute: '#A1A1AA', line: 'rgba(255,255,255,0.13)', soft: 'rgba(255,255,255,0.06)', live: '#4ADE80' },
                { canvas: 'rgb(25,25,25)', paper: 'rgb(33,33,33)', raised: 'rgb(40,40,41)', ink: 'rgb(244,244,241)', sub: 'rgb(190,190,184)', mute: 'rgb(163,163,157)', line: 'rgba(255,255,255,0.1)', fill: 'rgba(255,255,255,0.055)', fill2: 'rgba(255,255,255,0.11)' }],
        ] as const) {
            // One picked for the other colour mode, or a terminal surface, is not one for this mode.
            for (const change of [{}, dark ? { lightBackground: '#D7E9E1' } : { darkBackground: '#18231E' }, { chrome: 'terminal' as const }]) {
                wear(dark, change);
                expect(hasCustomBackground(state.theme)).toBe(false);
                expect(useLoungePalette()).toMatchObject(lounge);
                expect(useHubPalette()).toMatchObject(hub);
            }
        }
    });

    it('stand on it once there is one, with every ink readable on every surface', () => {
        const backgrounds = [
            ...SURFACE_BACKGROUND_PRESETS.light.filter((item) => item.hex).map((item) => [false, item.hex!] as const), [false, '#B9A98C'] as const, [false, '#101010'] as const,
            ...SURFACE_BACKGROUND_PRESETS.dark.filter((item) => item.hex).map((item) => [true, item.hex!] as const), [true, '#3C4A44'] as const, [true, '#FFFFFF'] as const,
        ];
        for (const [dark, hex] of backgrounds) {
            for (const accent of Object.keys(accentColors) as Personalization['accent'][]) {
                wear(dark, { accent, [dark ? 'darkBackground' : 'lightBackground']: hex });
                const lounge = useLoungePalette();
                const hub = useHubPalette();
                expect([lounge.canvas, hub.canvas]).toEqual([state.theme.colors.surface, state.theme.colors.surface]);
                expect(lounge.paper).not.toBe(lounge.canvas);
                for (const ground of [lounge.canvas, lounge.paper, lounge.soft]) {
                    for (const ink of [lounge.ink, lounge.sub, lounge.mute, lounge.accent, lounge.live]) expect(contrast(ink, ground), `lounge ${hex} ${ink} on ${ground}`).toBeGreaterThanOrEqual(4.5);
                }
                for (const ground of [hub.canvas, hub.paper, hub.raised, hub.fill, hub.fill2]) {
                    for (const ink of [hub.ink, hub.sub, hub.mute, hub.accentInk]) expect(contrast(ink, ground), `hub ${hex} ${ink} on ${ground}`).toBeGreaterThanOrEqual(4.5);
                }
                expect(contrast(hub.onAccent, hub.accent)).toBeGreaterThanOrEqual(4.5);
            }
        }
    });

    it('leave the band and the stage as they are', () => {
        wear(false, { lightBackground: '#D7E9E1' });
        expect(useLoungePalette()).toMatchObject({ band: '#18181B', onBand: '#FAFAFA' });
        expect(stage.floor).toBe('rgb(18,18,18)');
        expect(useHubPalette().stageAccent).toBe(accentColors.blue.dark);
    });
});
