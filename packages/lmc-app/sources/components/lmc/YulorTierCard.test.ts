import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

const themeRef = vi.hoisted(() => ({
    current: { dark: false, colors: { surface: '#FFFFFF', text: '#111827', textSecondary: '#6B7280', divider: '#E5E7EB' } },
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

import { CHRISTMAS_SKIN_PALETTE } from '@/utils/lmc/seasonalSkin';
import { hollyWreathGeometry } from './christmasSkinArt';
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
