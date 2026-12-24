import '@/components/lmc/honors/bundledImageTestSetup';
import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

const themeRef = vi.hoisted(() => ({
    current: { dark: false, colors: { surface: '#FFFFFF', text: '#111827', textSecondary: '#6B7280', divider: '#E5E7EB' } },
}));

vi.mock('@/sync/useMemberHonors', () => ({
    useOwnHonorFrame: () => null,
    useCommunityFeatures: () => ({ leaderboardEnabled: true, honorsEnabled: true, pointsShopEnabled: true, holidayFramesEnabled: true, feedbackBoardEnabled: true, communityPlazaEnabled: true }),
}));
vi.mock('react-native', () => ({
    Platform: { OS: 'web', select: (map: Record<string, unknown>) => map.web ?? map.default },
    View: 'View',
    Image: 'Image',
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: themeRef.current }) }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'en' }));
vi.mock('@/sync/useYulorTier', () => ({ useYulorTier: () => ({ loaded: false }) }));
vi.mock('./YulorTierDialog', () => ({ openYulorTierDialog: vi.fn() }));
vi.mock('./settings/settingsPrimitives', () => ({
    SettingsBadge: 'SettingsBadge',
    SettingsRowIcon: 'SettingsRowIcon',
    useSettingsTokens: () => ({ dark: false, radius: { pill: 999 } }),
}));

import { CHRISTMAS_SKIN_PALETTE, HOLIDAY_SKIN_PALETTES, NEW_YEAR_SKIN_PALETTE, SEASONAL_SKINS } from '@/utils/lmc/seasonalSkin';
import { hollyWreathGeometry } from './christmasSkinArt';
import { laurelFrameGeometry } from './newYearSkinArt';
import { EXTENDED_HOLIDAY_SKINS, holidayFrameGeometry } from './holidaySkinArt';
import { TierAvatar } from './YulorTierCard';

type Tier = 'basic' | 'plus' | 'pro';
const renderAvatars = (tiers: Tier[], extra: Record<string, unknown> = {}) => {
    let tree: any;
    act(() => {
        tree = create(React.createElement(React.Fragment, null, ...tiers.map((tier, i) => React.createElement(TierAvatar, {
            key: tier + i,
            size: 30,
            fallbackInitial: 'Y',
            fallbackBg: '#4C55ED',
            tier,
            hasCompanionUpdate: true,
            testID: `av-${tier}-${i}`,
            ...extra,
        }))));
    });
    return tree;
};
const frames = (tree: any) => tree.root.findAll((n: any) => n.type === 'svg' && n.props['data-yulor-seasonal-skin'] === 'christmas');

describe('TierAvatar Christmas holly wreath', () => {
    afterEach(() => {
        vi.useRealTimers();
        themeRef.current = { ...themeRef.current, dark: false };
    });

    it('frames Basic, Plus and Pro avatars with the wreath overlay; the gold ring hugs the tier ring or the bare avatar', () => {
        const tree = renderAvatars(['basic', 'plus', 'pro'], { seasonalSkin: 'christmas' });
        const svgs = frames(tree);
        expect(svgs).toHaveLength(3);
        for (const svg of svgs) {
            expect(svg.props.viewBox).toBe('-9 -9 54 54');
            expect(svg.props.width).toBe(54);
            expect(svg.props.style).toMatchObject({ position: 'absolute', left: -9, top: -9, pointerEvents: 'none' });
        }
        const ring = (svg: any) => svg.find((n: any) => n.type === 'circle' && n.props.stroke === CHRISTMAS_SKIN_PALETTE.light.goldRing);
        expect(ring(svgs[0]).props.r).toBe(16.5);
        expect(ring(svgs[1]).props.r).toBe(19.25);
        expect(ring(svgs[2]).props.r).toBe(19.25);
        expect(svgs[0].findByProps({ 'data-yulor-xmas-wreath': 'bare' })).toBeTruthy();
        expect(svgs[1].findByProps({ 'data-yulor-xmas-wreath': 'ringed' })).toBeTruthy();

        // Twin crimson berries per wreath, with unique gradient ids across avatars.
        for (const svg of svgs) {
            expect(svg.findAll((n: any) => n.type === 'circle' && n.props.r === 1.7)).toHaveLength(2);
        }
        const ids = tree.root.findAll((n: any) => typeof n.type === 'string' && typeof n.props.id === 'string').map((n: any) => n.props.id);
        expect(ids).toHaveLength(3);
        expect(new Set(ids).size).toBe(3);

        // Outer boxes never clip the wreath; the update dot is drawn after (above) the frame.
        for (const tier of ['basic', 'plus', 'pro']) {
            const outer = tree.root.find((n: any) => n.type === 'View' && n.props.testID === `av-${tier}-${['basic', 'plus', 'pro'].indexOf(tier)}`);
            expect(outer.props.style.overflow).toBe('visible');
            expect(outer.props.style.width).toBe(36);
            const kids = outer.children.map((c: any) => c.props?.testID ?? c.props?.['data-yulor-seasonal-skin'] ?? null);
            const frameIndex = kids.indexOf('christmas');
            const dotIndex = kids.findIndex((k: any) => typeof k === 'string' && k.endsWith('-update-dot'));
            if (dotIndex >= 0) expect(frameIndex).toBeLessThan(dotIndex);
        }
        tree.unmount();
    });

    it('keeps the bottom-right corner clear for the companion update dot', () => {
        for (const ringed of [true, false]) {
            const g = hollyWreathGeometry(ringed);
            expect(g.leaves.length).toBeGreaterThan(10);
            for (const leaf of g.leaves) {
                // Update dot sits at the 36-box corner (≈ 33,33); no leaf anchor enters that quadrant.
                expect(leaf.x > 26 && leaf.y > 26).toBe(false);
            }
            expect(g.cluster.x < 18).toBe(true);
        }
    });

    it('uses dark palette tokens in dark mode', () => {
        themeRef.current = { ...themeRef.current, dark: true };
        const tree = renderAvatars(['pro'], { seasonalSkin: 'christmas' });
        const svg = frames(tree)[0];
        expect(svg.findAll((n: any) => n.props.fill === CHRISTMAS_SKIN_PALETTE.dark.pine1).length).toBeGreaterThan(0);
        expect(svg.findAll((n: any) => n.props.stroke === CHRISTMAS_SKIN_PALETTE.dark.goldRing)).toHaveLength(1);
        tree.unmount();
    });

    it('follows the calendar by default and can be opted out with seasonalSkin={null}', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 11, 24, 9, 0, 0));
        let tree = renderAvatars(['plus']);
        expect(frames(tree)).toHaveLength(1);
        act(() => tree.unmount());

        tree = renderAvatars(['plus'], { seasonalSkin: null });
        expect(frames(tree)).toHaveLength(0);
        act(() => tree.unmount());

        vi.setSystemTime(new Date(2026, 11, 27, 9, 0, 0));
        tree = renderAvatars(['basic', 'pro']);
        expect(frames(tree)).toHaveLength(0);
        act(() => tree.unmount());
    });
});

const nyFrames = (tree: any) => tree.root.findAll((n: any) => n.type === 'svg' && n.props['data-yulor-seasonal-skin'] === 'newyear');

describe('TierAvatar New Year laurel frame', () => {
    afterEach(() => {
        vi.useRealTimers();
        themeRef.current = { ...themeRef.current, dark: false };
    });

    it('mounts NewYearAvatarFrame on Basic (r=16.5) and Plus/Pro (r=19.25) without changing the 36px box', () => {
        const tree = renderAvatars(['basic', 'plus', 'pro'], { seasonalSkin: 'newyear' });
        const svgs = nyFrames(tree);
        expect(svgs).toHaveLength(3);
        expect(frames(tree)).toHaveLength(0);
        for (const svg of svgs) {
            expect(svg.props.viewBox).toBe('-9 -9 54 54');
            expect(svg.props.width).toBe(54);
            expect(svg.props.style).toMatchObject({ position: 'absolute', left: -9, top: -9, pointerEvents: 'none' });
            expect(svg.findAll((n: any) => n.props['data-yulor-ny-charm'] === 'true')).toHaveLength(1);
        }
        const ring = (svg: any) => svg.find((n: any) => n.type === 'circle' && n.props.stroke === NEW_YEAR_SKIN_PALETTE.light.goldRing);
        expect(ring(svgs[0]).props.r).toBe(16.5);
        expect(ring(svgs[1]).props.r).toBe(19.25);
        expect(ring(svgs[2]).props.r).toBe(19.25);
        expect(svgs[0].findByProps({ 'data-yulor-ny-laurel': 'bare' })).toBeTruthy();
        expect(svgs[2].findByProps({ 'data-yulor-ny-laurel': 'ringed' })).toBeTruthy();
        expect(tree.root.findByProps({ testID: 'av-plus-1-ny-frame' })).toBeTruthy();

        const ids = tree.root.findAll((n: any) => typeof n.type === 'string' && typeof n.props.id === 'string').map((n: any) => n.props.id);
        expect(ids).toHaveLength(9);
        expect(new Set(ids).size).toBe(9);

        ['basic', 'plus', 'pro'].forEach((tier, i) => {
            const outer = tree.root.find((n: any) => n.type === 'View' && n.props.testID === `av-${tier}-${i}`);
            expect(outer.props.style.overflow).toBe('visible');
            expect(outer.props.style.width).toBe(36);
            const kids = outer.children.map((c: any) => c.props?.testID ?? c.props?.['data-yulor-seasonal-skin'] ?? null);
            const frameIndex = kids.indexOf(`av-${tier}-${i}-ny-frame`);
            const dotIndex = kids.findIndex((k: any) => typeof k === 'string' && k.endsWith('-update-dot'));
            expect(frameIndex).toBeGreaterThanOrEqual(0);
            if (dotIndex >= 0) expect(frameIndex).toBeLessThan(dotIndex);
        });
        tree.unmount();
    });

    it('keeps the bottom-right corner clear for the companion update dot', () => {
        for (const ringed of [true, false]) {
            const g = laurelFrameGeometry(ringed);
            expect(g.ringRadius).toBe(ringed ? 19.25 : 16.5);
            expect(g.leaves.length).toBeGreaterThan(20);
            for (const point of [...g.leaves, g.base, g.charm]) {
                expect(point.x > 26 && point.y > 26).toBe(false);
            }
            // Charm sits upper-left; the branch starts at the bottom and grows clockwise to the left.
            expect(g.charm.x < 18 && g.charm.y < 18).toBe(true);
            expect(g.base.x).toBeLessThan(18);
        }
    });

    it('uses dark palette tokens in dark mode', () => {
        themeRef.current = { ...themeRef.current, dark: true };
        const tree = renderAvatars(['plus'], { seasonalSkin: 'newyear' });
        const svg = nyFrames(tree)[0];
        expect(svg.findAll((n: any) => n.props.fill === NEW_YEAR_SKIN_PALETTE.dark.leaf1).length).toBeGreaterThan(0);
        expect(svg.findAll((n: any) => n.props.stroke === NEW_YEAR_SKIN_PALETTE.dark.goldRing)).toHaveLength(1);
        tree.unmount();
    });

    it('follows the calendar: laurel on Dec 31 and Jan 2, wreath on Dec 25, nothing on Jan 3', () => {
        vi.useFakeTimers();
        for (const [date, ny, xmas] of [
            [new Date(2026, 11, 31, 9), 1, 0],
            [new Date(2027, 0, 2, 22), 1, 0],
            [new Date(2026, 11, 25, 9), 0, 1],
            [new Date(2027, 0, 3, 9), 0, 0],
        ] as const) {
            vi.setSystemTime(date);
            const tree = renderAvatars(['basic']);
            expect(nyFrames(tree)).toHaveLength(ny);
            expect(frames(tree)).toHaveLength(xmas);
            act(() => tree.unmount());
        }
    });
});

describe('TierAvatar full-year holiday frames', () => {
    afterEach(() => {
        themeRef.current = { ...themeRef.current, dark: false };
    });

    it.each(EXTENDED_HOLIDAY_SKINS)('%s: hugs the bare or ringed avatar in both themes, under the update dot', (skin) => {
        for (const dark of [false, true]) {
            themeRef.current = { ...themeRef.current, dark };
            const tree = renderAvatars(['basic', 'plus', 'pro'], { seasonalSkin: skin });
            const svgs = tree.root.findAll((n: any) => n.type === 'svg' && n.props['data-yulor-seasonal-skin'] === skin);
            expect(svgs).toHaveLength(3);
            svgs.forEach((svg: any, i: number) => {
                expect(svg.props.viewBox).toBe('-9 -9 54 54');
                expect(svg.props.width).toBe(54);
                expect(svg.props.style).toMatchObject({ position: 'absolute', left: -9, top: -9, pointerEvents: 'none' });
                const ring = svg.find((n: any) => n.type === 'circle' && n.props.cx === 18 && n.props.cy === 18);
                expect(ring.props.stroke).toBe(HOLIDAY_SKIN_PALETTES[skin][dark ? 'dark' : 'light'].ringStroke);
                expect(ring.props.r).toBe(i === 0 ? 16.5 : 19.25);
                expect(svg.findByProps({ 'data-yulor-hol-frame': skin }).props['data-yulor-hol-ring']).toBe(i === 0 ? 'bare' : 'ringed');
            });
            const outer = tree.root.find((n: any) => n.type === 'View' && n.props.testID === 'av-pro-2');
            expect(outer.props.style.width).toBe(36);
            const kids = outer.children.map((c: any) => c.props?.testID ?? null);
            expect(kids.indexOf(`av-pro-2-${skin}-frame`)).toBeGreaterThanOrEqual(0);
            expect(kids.indexOf(`av-pro-2-${skin}-frame`)).toBeLessThan(kids.indexOf('av-pro-2-update-dot'));
            act(() => tree.unmount());
        }
    });

    it.each(EXTENDED_HOLIDAY_SKINS)('%s: no ornament tip or extent enters the bottom-right corner or leaves the canvas', (skin) => {
        for (const ringed of [true, false]) {
            const g = holidayFrameGeometry(skin, ringed);
            expect(g.ringRadius).toBe(ringed ? 19.25 : 16.5);
            expect(g.marks.length).toBeGreaterThan(5);
            for (const point of g.audit) {
                expect(point.x > 26 && point.y > 26).toBe(false);
                expect(Math.min(point.x, point.y)).toBeGreaterThanOrEqual(-9);
                expect(Math.max(point.x, point.y)).toBeLessThanOrEqual(45);
            }
            // The charm hangs on the upper-left arc unless the holiday puts its bloom lower-left (labor).
            const charm = g.marks.find((m) => m.kind === (skin === 'labor' ? 'sun' : 'charm'));
            expect(charm && charm.x < 18).toBe(true);
        }
    });

    it('mounts all 12 skins on every tier at once with zero duplicate ids', () => {
        let tree: any;
        act(() => {
            tree = create(React.createElement(React.Fragment, null, ...SEASONAL_SKINS.flatMap((skin) => (['basic', 'pro'] as const).map((tier) =>
                React.createElement(TierAvatar, { key: skin + tier, size: 30, fallbackInitial: 'Y', fallbackBg: '#4C55ED', tier, seasonalSkin: skin })))));
        });
        const ids = tree.root.findAll((n: any) => typeof n.type === 'string' && typeof n.props.id === 'string').map((n: any) => n.props.id);
        expect(ids.length).toBeGreaterThan(24);
        expect(new Set(ids).size).toBe(ids.length);
        act(() => tree.unmount());
    });
});
