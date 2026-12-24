import '@/components/lmc/honors/bundledImageTestSetup';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';

const mockTierState = vi.hoisted(() => ({
    current: {
        loaded: true,
        summary: {
            tier: 'basic' as 'basic' | 'plus' | 'pro',
            boundDeviceCount: 0,
            companionDeviceCount: 0,
            outdatedCompanionCount: 0,
            nextTier: 'plus' as 'plus' | 'pro' | null,
            primaryAction: 'ssh' as 'ssh' | 'companion' | 'upgrade_companion' | 'manage',
        },
    },
}));

const openTierDialogSpy = vi.hoisted(() => vi.fn());
const env = vi.hoisted(() => ({ platform: { OS: 'web' as string, select: (map: Record<string, any>) => map.web ?? map.default }, dark: false }));

vi.mock('@/sync/useMemberHonors', () => ({
    useOwnHonorFrame: () => null,
    useCommunityFeatures: () => ({ leaderboardEnabled: true, honorsEnabled: true, pointsShopEnabled: true, holidayFramesEnabled: true, feedbackBoardEnabled: true, communityPlazaEnabled: true }),
}));
vi.mock('react-native', () => ({
    Platform: env.platform,
    View: 'View',
    Text: 'Text',
    Pressable: 'Pressable',
}));

vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: env.dark,
            colors: {
                surface: '#ffffff',
                surfaceHigh: '#f1f5f9',
                text: '#111827',
                textSecondary: '#6b7280',
                button: { primary: { background: '#0060F0', tint: '#FFFFFF' } },
                textLink: '#0060F0',
                divider: '#E5E7EB',
            },
        },
    }),
}));

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));

vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: 'InteractionPressable',
}));

vi.mock('@/components/StyledText', () => ({
    Text: 'Text',
}));

vi.mock('@/constants/Typography', () => ({
    Typography: { default: () => ({}) },
}));

vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'zh-Hans',
}));

vi.mock('@/sync/useYulorTier', () => ({
    useYulorTier: () => mockTierState.current,
}));

vi.mock('./YulorTierDialog', () => ({
    openYulorTierDialog: openTierDialogSpy,
}));

import { YulorTierBrandBadge } from './YulorTierCard';

describe('YulorTierBrandBadge', () => {
    afterEach(() => {
        env.platform.OS = 'web';
        env.dark = false;
        openTierDialogSpy.mockReset();
        vi.unstubAllGlobals();
    });

    it('renders nothing before tier state is loaded', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        mockTierState.current = { ...mockTierState.current, loaded: false };
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(YulorTierBrandBadge));
        });
        expect(tree.toJSON()).toBeNull();
        await act(async () => tree.unmount());
    });

    it('renders basic/plus/pro badges with upgrade guide trigger and tooltip', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        mockTierState.current = {
            loaded: true,
            summary: {
                tier: 'basic',
                boundDeviceCount: 0,
                companionDeviceCount: 0,
                outdatedCompanionCount: 0,
                nextTier: 'plus',
                primaryAction: 'ssh',
            },
        };
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(YulorTierBrandBadge));
        });
        const badge = tree.root.findByProps({ testID: 'sidebar-yulor-tier-badge' });
        expect(badge.findByType('Text').props.children).toBe('基础版');
        expect(badge.props.tooltip).toContain('Yulor 基础版');
        expect(badge.props.tooltip).toContain('进阶版');
        badge.props.onPress();
        expect(openTierDialogSpy).toHaveBeenCalledTimes(1);

        // Switch to pro with custom onPress
        const customOnPress = vi.fn();
        mockTierState.current = {
            loaded: true,
            summary: {
                tier: 'pro',
                boundDeviceCount: 2,
                companionDeviceCount: 2,
                outdatedCompanionCount: 0,
                nextTier: null,
                primaryAction: 'manage',
            },
        };
        await act(async () => {
            tree.update(React.createElement(YulorTierBrandBadge, { onPress: customOnPress, testID: 'drawer-yulor-tier-badge' }));
        });
        const proBadge = tree.root.findByProps({ testID: 'drawer-yulor-tier-badge' });
        expect(proBadge.findByType('Text').props.children).toBe('专业版');
        expect(proBadge.findAllByType('View')).toHaveLength(0); // no decorative dot; only a pending Companion update earns one
        proBadge.props.onPress();
        expect(customOnPress).toHaveBeenCalledTimes(1);

        await act(async () => tree.unmount());
    });

    const style = (node: any) => (typeof node.props.style === 'function' ? node.props.style({ pressed: false }) : node.props.style);
    const loadedState = (tier: 'basic' | 'plus' | 'pro', outdated = 0) => ({
        loaded: true,
        summary: {
            tier,
            boundDeviceCount: 1,
            companionDeviceCount: tier === 'pro' ? 1 : 0,
            outdatedCompanionCount: outdated,
            nextTier: null,
            primaryAction: 'manage' as const,
        },
    });

    it.each([false, true])('renders hairline micro-typography badges: basic recedes, plus is slate, pro is the one high-contrast mark (dark=%s)', async (dark) => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        env.dark = dark;
        const seen: Record<string, any> = {};
        const text: Record<string, any> = {};
        for (const tier of ['basic', 'plus', 'pro'] as const) {
            mockTierState.current = loadedState(tier) as any;
            let tree: any;
            await act(async () => { tree = create(React.createElement(YulorTierBrandBadge)); });
            const badge = tree.root.findByProps({ testID: 'sidebar-yulor-tier-badge' });
            seen[tier] = style(badge);
            text[tier] = badge.findByType('Text').props.style;
            expect(seen[tier].height).toBe(20);
            expect(seen[tier].borderWidth).toBe(1);
            // No icon glyphs, no dots, no glow.
            expect(badge.findAllByType('Ionicons')).toHaveLength(0);
            expect(badge.findAllByType('View')).toHaveLength(0);
            expect(seen[tier].boxShadow).toBeUndefined();
            expect(text[tier].letterSpacing).toBeGreaterThanOrEqual(0.3);
            await act(async () => tree.unmount());
        }
        expect(seen.basic.backgroundColor).toBe('transparent');
        expect(seen.basic.backgroundImage).toBeUndefined();
        expect(seen.plus.backgroundImage).toBeUndefined();
        expect(seen.plus.borderColor).toBe(dark ? 'rgba(148, 163, 184, 0.38)' : 'rgba(71, 85, 105, 0.34)');
        if (dark) {
            expect(seen.pro.borderColor).toBe('rgba(255, 255, 255, 0.22)');
            expect(seen.pro.backgroundImage).toContain('linear-gradient');
            expect(text.pro.color).toBe('#FAFAFA');
        } else {
            expect(seen.pro.backgroundColor).toBe('#111318');
            expect(text.pro.color).toBe('#F4F4F5');
            expect(seen.pro.backgroundImage).toBeUndefined();
        }
    });

    it('falls back to solid colors on native and never emits CSS-only properties', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        env.dark = true;
        env.platform.OS = 'ios';
        for (const tier of ['basic', 'plus', 'pro'] as const) {
            mockTierState.current = loadedState(tier) as any;
            let tree: any;
            await act(async () => { tree = create(React.createElement(YulorTierBrandBadge)); });
            const badge = tree.root.findByProps({ testID: 'sidebar-yulor-tier-badge' });
            const s = style(badge);
            for (const key of ['backgroundImage', 'boxShadow', 'transition', 'cursor']) expect(s).not.toHaveProperty(key);
            expect(s.backgroundColor).toBeTruthy();
            expect(s.borderColor).toBeTruthy();
            await act(async () => tree.unmount());
        }
    });

    it('shows the amber dot only while a Companion update is genuinely pending', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        for (const outdated of [0, 1]) {
            mockTierState.current = loadedState('pro', outdated) as any;
            let tree: any;
            await act(async () => { tree = create(React.createElement(YulorTierBrandBadge)); });
            const dots = tree.root.findByProps({ testID: 'sidebar-yulor-tier-badge' }).findAllByProps({ testID: 'yulor-tier-update-dot' });
            if (outdated === 0) {
                expect(dots).toHaveLength(0);
            } else {
                expect(dots).toHaveLength(1);
                expect(dots[0].props.style.backgroundColor).toBe('#F59E0B');
                expect(dots[0].props.style.boxShadow).toBeUndefined();
            }
            await act(async () => tree.unmount());
        }
    });
});
