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

import { YulorLogo } from './YulorLogo';
import { YulorLogoEasterEgg } from './YulorLogoEasterEgg';
import { EXTENDED_HOLIDAY_SKINS } from './holidaySkinArt';
import {
    CHRISTMAS_SKIN_PALETTE,
    NEW_YEAR_SKIN_PALETTE,
    NEW_YEAR_SPARK_OFFSETS,
    holidaySkinColors,
    resolveSeasonalGreeting,
    __resetSeasonalSkinForTests,
    resolveNewYearGreeting,
} from '@/utils/lmc/seasonalSkin';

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

const thanksText = (tree: any) => tree.root.findByProps({ testID: 'yulor-logo-easter-thanks' }).findByType('Text');
const sparks = (tree: any) => tree.root.findAll((n: any) => n.props.dataSet?.yulorEggSpark === 'true');

describe('New Year auto-skin on the top-left logo', () => {
    afterEach(() => {
        vi.useRealTimers();
        __resetSeasonalSkinForTests();
        mockThemeRef.current = { ...mockThemeRef.current, dark: false };
    });

    it('draws the gala crown in an overflowing overlay without changing the size × size box', () => {
        let tree: any;
        act(() => {
            tree = create(React.createElement(React.Fragment, null,
                React.createElement(YulorLogo, { size: 26, borderRadius: 8 }),
                React.createElement(YulorLogo, { size: 26, borderRadius: 8, seasonalSkin: 'newyear' }),
                React.createElement(YulorLogo, { size: 24, borderRadius: 7.4, seasonalSkin: 'newyear' }),
            ));
        });
        const frames = tree.root.findAll((n: any) => n.type === 'span' && n.props['data-yulor-logo-frame'] === 'newyear');
        expect(frames).toHaveLength(2);
        expect(frames[0].props.style).toMatchObject({ position: 'relative', width: 26, height: 26, overflow: 'visible' });
        expect(frames[1].props.style).toMatchObject({ width: 24, height: 24 });
        const mark = frames[0].find((n: any) => n.type === 'svg' && n.props['data-yulor-logo']);
        expect(mark.props.width).toBe(26);
        expect(mark.props.height).toBe(26);

        const overlay = frames[0].findByProps({ 'data-yulor-seasonal-skin': 'newyear' });
        expect(overlay.props.viewBox).toBe('-32 -32 128 128');
        expect(overlay.props.width).toBe(52);
        expect(overlay.props.style).toMatchObject({ position: 'absolute', left: -13, top: -13, pointerEvents: 'none' });
        expect(overlay.findAll((n: any) => n.props['data-yulor-ny-crown'] === 'A')).toHaveLength(1);
        expect(overlay.findAll((n: any) => n.props['data-yulor-xmas-hat'])).toHaveLength(0);
        expect(overlay.findAll((n: any) => n.props.transform === 'translate(47 3.5) rotate(18)')).toHaveLength(1);
        expect(overlay.findAll((n: any) => n.props.className === 'yulor-ny-star')).toHaveLength(1);
        expect(overlay.findAll((n: any) => n.props.className === 'yulor-ny-fw')).toHaveLength(1);
        expect(overlay.findAll((n: any) => n.props.className === 'yulor-ny-fw-2')).toHaveLength(1);
        // Twin pearl tips, a ruby jewel, gold hairlines on the band; the contact shadow is clipped to the squircle.
        expect(overlay.findAll((n: any) => n.type === 'circle' && n.props.r === 2.15)).toHaveLength(2);
        expect(overlay.findAll((n: any) => n.props['data-yulor-ny-jewel'] === 'true')).toHaveLength(1);
        expect(overlay.findAll((n: any) => n.type === 'path' && n.props.stroke === NEW_YEAR_SKIN_PALETTE.light.goldHairline).length).toBeGreaterThanOrEqual(3);
        const clip = overlay.findByType('clipPath');
        expect(clip.findByType('rect').props.rx).toBeCloseTo((8 / 26) * 64, 1);

        const ids = allIds(tree);
        expect(ids.length).toBeGreaterThan(14);
        expect(new Set(ids).size).toBe(ids.length);
        tree.unmount();
    });

    it('uses dark palette tokens in dark mode', () => {
        mockThemeRef.current = { ...mockThemeRef.current, dark: true };
        let tree: any;
        act(() => {
            tree = create(React.createElement(YulorLogo, { size: 26, borderRadius: 8, seasonalSkin: 'newyear' }));
        });
        expect(tree.root.findAll((n: any) => n.props.stroke === NEW_YEAR_SKIN_PALETTE.dark.goldHairline).length).toBeGreaterThan(0);
        expect(tree.root.findAll((n: any) => n.props.stroke === NEW_YEAR_SKIN_PALETTE.light.goldHairline)).toHaveLength(0);
        tree.unmount();
    });

    it('mounts the crown inside the boop wrapper so crown, star and fireworks wobble with the logo', () => {
        vi.useFakeTimers();
        let tree: any;
        act(() => {
            tree = create(React.createElement(YulorLogoEasterEgg, { size: 26, borderRadius: 8, seasonalSkin: 'newyear' }));
        });
        act(() => {
            tree.root.findByProps({ testID: 'yulor-logo-easter-egg' }).props.onPress();
        });
        const boop = tree.root.find((n: any) => n.props.dataSet?.yulorLogoBoop === 'a');
        expect(boop.findAll((n: any) => n.props['data-yulor-seasonal-skin'] === 'newyear')).toHaveLength(1);
        expect(boop.findAll((n: any) => n.props.className === 'yulor-ny-star')).toHaveLength(1);
        expect(boop.findAll((n: any) => n.props.className === 'yulor-ny-fw')).toHaveLength(1);
        expect(boop.findAll((n: any) => n.props.className === 'yulor-ny-fw-2')).toHaveLength(1);
        tree.unmount();
    });

    it('turns the 10th click into "Happy {year}!" with a gold star and a 9-spark champagne / gold / coral burst', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 11, 18, 10));
        let tree: any;
        act(() => {
            tree = create(React.createElement(YulorLogoEasterEgg, { size: 26, borderRadius: 8, seasonalSkin: 'newyear' }));
        });
        clickTimes(tree, 9);
        expect(tree.root.findAll((n: any) => n.props.testID === 'yulor-logo-easter-thanks')).toHaveLength(0);
        clickTimes(tree, 1);
        const pill = tree.root.findByProps({ testID: 'yulor-logo-easter-thanks' });
        const text = pill.findByType('Text');
        expect(text.props.children).toBe('Happy 2027!');
        expect(text.props.children).toBe(resolveNewYearGreeting(new Date(2026, 11, 18)));
        expect(Number.isInteger(text.props.style.fontSize)).toBe(true);
        expect(text.props.style.color).toBe(NEW_YEAR_SKIN_PALETTE.light.pillText);
        expect(pill.props.style.backgroundColor).toBe('#FFFFFF');
        expect(pill.props.style.borderColor).toBe(NEW_YEAR_SKIN_PALETTE.light.pillBorder);
        expect(pill.findAll((n: any) => n.props['data-yulor-ny-star-glyph'] === 'true')).toHaveLength(1);
        expect(pill.findAll((n: any) => n.props['data-yulor-xmas-star'] === 'true')).toHaveLength(0);
        const burst = sparks(tree);
        expect(burst).toHaveLength(NEW_YEAR_SPARK_OFFSETS.length);
        expect(burst).toHaveLength(9);
        expect(burst.slice(0, 3).map((n: any) => n.props.style.backgroundColor)).toEqual([
            NEW_YEAR_SKIN_PALETTE.light.sparkChampagne,
            NEW_YEAR_SKIN_PALETTE.light.sparkGold,
            NEW_YEAR_SKIN_PALETTE.light.sparkCoral,
        ]);
        tree.unmount();
    });

    it('greets the new year by the calendar: Happy 2027! on Dec 31 2026 and Jan 1 2027, Happy 2028! on Dec 31 2027', () => {
        vi.useFakeTimers();
        for (const [date, greeting] of [
            [new Date(2026, 11, 31, 22), 'Happy 2027!'],
            [new Date(2027, 0, 1, 0, 30), 'Happy 2027!'],
            [new Date(2027, 0, 2, 12), 'Happy 2027!'],
            [new Date(2027, 11, 31, 9), 'Happy 2028!'],
        ] as const) {
            vi.setSystemTime(date);
            let tree: any;
            act(() => {
                tree = create(React.createElement(YulorLogoEasterEgg, { size: 26, borderRadius: 8 }));
            });
            expect(tree.root.findAll((n: any) => n.props['data-yulor-seasonal-skin'] === 'newyear')).toHaveLength(1);
            clickTimes(tree, 10);
            expect(thanksText(tree).props.children).toBe(greeting);
            act(() => tree.unmount());
        }
    });

    it('keeps Merry Xmas! for Christmas and Thanks! with 5 sparks outside any season', () => {
        vi.useFakeTimers();
        let tree: any;
        act(() => {
            tree = create(React.createElement(YulorLogoEasterEgg, { size: 26, borderRadius: 8, seasonalSkin: 'christmas' }));
        });
        clickTimes(tree, 10);
        expect(thanksText(tree).props.children).toBe('Merry Xmas!');
        expect(thanksText(tree).props.style.color).toBe(CHRISTMAS_SKIN_PALETTE.light.pillText);
        expect(sparks(tree)).toHaveLength(9);
        act(() => tree.unmount());

        vi.setSystemTime(new Date(2027, 0, 3, 9));
        act(() => {
            tree = create(React.createElement(YulorLogoEasterEgg, { size: 26, borderRadius: 8 }));
        });
        expect(tree.root.findAll((n: any) => n.props['data-yulor-seasonal-skin'])).toHaveLength(0);
        clickTimes(tree, 10);
        expect(thanksText(tree).props.children).toBe('Thanks!');
        expect(sparks(tree)).toHaveLength(5);
        act(() => tree.unmount());
    });
});

describe('full-year holiday easter eggs', () => {
    afterEach(() => {
        vi.useRealTimers();
        __resetSeasonalSkinForTests();
        mockThemeRef.current = { ...mockThemeRef.current, dark: false };
        mockLanguageRef.current = 'en';
    });

    it.each(EXTENDED_HOLIDAY_SKINS)('%s: 10th click shows its own emblem, localized greeting and 9 sparks', (skin) => {
        vi.useFakeTimers();
        for (const [language, dark] of [['en', false], ['zh-Hans', true]] as const) {
            mockLanguageRef.current = language;
            mockThemeRef.current = { ...mockThemeRef.current, dark };
            const palette = holidaySkinColors(skin, dark);
            let tree: any;
            act(() => {
                tree = create(React.createElement(YulorLogoEasterEgg, { size: 26, borderRadius: 8, seasonalSkin: skin }));
            });
            clickTimes(tree, 9);
            expect(tree.root.findAll((n: any) => n.props.testID === 'yulor-logo-easter-thanks')).toHaveLength(0);
            const boop = tree.root.find((n: any) => n.type === 'View' && n.props.dataSet?.yulorLogoBoop);
            expect(boop.findAll((n: any) => n.props['data-yulor-hol-topper'] === skin)).toHaveLength(1);
            expect(boop.findAll((n: any) => n.props.className === 'yulor-hol-sway')).toHaveLength(1);

            clickTimes(tree, 1);
            const pill = tree.root.findByProps({ testID: 'yulor-logo-easter-thanks' });
            expect(thanksText(tree).props.children).toBe(resolveSeasonalGreeting(skin, new Date(), language !== 'en'));
            expect(thanksText(tree).props.style.color).toBe(palette.pillText);
            expect(pill.props.style.borderColor).toBe(palette.pillBorder);
            const glyph = pill.find((n: any) => n.type === 'svg');
            expect(glyph.props).toMatchObject({ 'data-yulor-hol-glyph': skin, width: 10, height: 10 });
            const burst = sparks(tree);
            expect(burst).toHaveLength(9);
            expect(burst.slice(0, 3).map((n: any) => n.props.style.backgroundColor)).toEqual([palette.spark1, palette.spark2, palette.spark3]);
            act(() => tree.unmount());
        }
    });

    it('greets Spring Festival by the calendar in the UI language', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2027, 1, 6, 9));
        mockLanguageRef.current = 'zh-Hant';
        let tree: any;
        act(() => {
            tree = create(React.createElement(YulorLogoEasterEgg, { size: 26, borderRadius: 8 }));
        });
        clickTimes(tree, 10);
        expect(thanksText(tree).props.children).toBe('新春大吉!');
        act(() => tree.unmount());
    });
});
