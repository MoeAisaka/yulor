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

vi.mock('react-native', () => ({
    Platform: { OS: 'web', select: (map: Record<string, any>) => map.web ?? map.default },
    View: 'View',
    Text: 'Text',
    Pressable: 'Pressable',
}));

vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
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
        expect(proBadge.findAllByType('View').length).toBe(1); // subtle dot on pro/plus
        proBadge.props.onPress();
        expect(customOnPress).toHaveBeenCalledTimes(1);

        await act(async () => tree.unmount());
    });
});
