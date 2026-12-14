import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';

const mockMotionRef = vi.hoisted(() => ({ current: 'full' as 'full' | 'gentle' | 'off' }));

vi.mock('react-native', () => ({
    Platform: { OS: 'web', select: (map: Record<string, any>) => map.web ?? map.default },
    View: 'View',
    Text: 'Text',
    Pressable: 'Pressable',
}));

vi.mock('react-native-unistyles', () => ({
    StyleSheet: {
        hairlineWidth: 1,
        create: (factory: any) => factory({
            dark: false,
            colors: {
                surface: '#ffffff',
                surfaceHigh: '#f1f5f9',
                surfaceHighest: '#e2e8f0',
                surfacePressed: '#e5e7eb',
                divider: '#e5e7eb',
                text: '#111827',
                textSecondary: '#6b7280',
                radio: { active: '#2563eb' },
            },
        }),
    },
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                surface: '#ffffff',
                surfaceHigh: '#f1f5f9',
                surfaceHighest: '#e2e8f0',
                surfacePressed: '#e5e7eb',
                divider: '#e5e7eb',
                text: '#111827',
                textSecondary: '#6b7280',
                radio: { active: '#2563eb' },
            },
        },
    }),
}));

vi.mock('react-native-reanimated', () => ({
    default: { View: 'AnimatedView' },
    Easing: { out: (x: any) => x, cubic: (x: any) => x },
    ReduceMotion: { System: 'system' },
    useAnimatedStyle: (fn: () => any) => fn(),
    useDerivedValue: (fn: () => any) => ({ value: fn() }),
    useSharedValue: (initial: any) => ({ value: initial }),
    withSpring: (value: any) => value,
    withTiming: (value: any) => value,
}));

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));

vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: React.forwardRef((props: any, _ref: any) => React.createElement('InteractionPressable', props, props.children)),
}));

vi.mock('@/components/StyledText', () => ({
    Text: 'Text',
}));

vi.mock('@/constants/Typography', () => ({
    Typography: { default: () => ({}) },
}));

vi.mock('@/components/ProviderIcon', () => ({
    ProviderIcon: 'ProviderIcon',
}));

vi.mock('./StopSlider', () => ({
    StopSlider: 'StopSlider',
}));

vi.mock('@/components/haptics', () => ({
    hapticsLight: vi.fn(),
}));

vi.mock('@/hooks/usePersonalizationMotion', () => ({
    usePersonalizationMotion: () => mockMotionRef.current,
}));

vi.mock('@/sync/adminSharingOverview', () => ({
    useCurrentLmcAccount: () => ({ effectivePolicy: null }),
}));

vi.mock('@/sync/engineModelCatalog', () => ({
    ENGINE_NAMES: { agy: 'Antigravity', claude: 'Claude Code', codex: 'Codex' },
    engineForModelKey: () => null,
    engineModelGroups: () => [
        {
            engine: 'agy',
            label: 'Antigravity',
            current: true,
            models: [
                { key: 'g4-neon', name: 'Gemini 4 Neon' },
                { key: 'g4-carbon', name: 'Gemini 4 Carbon' },
            ],
        },
        {
            engine: 'claude',
            label: 'Claude Code',
            current: false,
            models: [
                { key: 'sonnet-55', name: 'Claude Sonnet 5.5' },
                { key: 'opus-55', name: 'Claude Opus 5.5' },
                { key: 'haiku', name: 'Claude Haiku' },
            ],
        },
        {
            engine: 'codex',
            label: 'Codex',
            current: false,
            models: [
                { key: 'gpt-6', name: 'GPT-6' },
            ],
        },
    ],
}));

vi.mock('@/sync/permissionScale', () => ({
    isFullAutonomyPermissionKey: () => false,
    permissionScale: () => null,
    permissionScaleIndex: () => -1,
}));

vi.mock('@/utils/permissionModeLabels', () => ({
    getPermissionModeMenuLabel: (m: any) => m.name,
    getPermissionModeShortLabel: (m: any) => m.name,
}));

vi.mock('@/text', () => ({
    t: (key: string) => key,
}));

import { ComposerModelPanel, measureEngineTabRect } from './ComposerModelPanel';

describe('ComposerModelPanel tab motion & smooth height container', () => {
    afterEach(() => {
        mockMotionRef.current = 'full';
        vi.unstubAllGlobals();
    });

    it('measures relative DOM tab coordinates cleanly via offsetParent or bounding rects', () => {
        const container = {
            getBoundingClientRect: () => ({ left: 100, top: 200 }),
        };
        expect(measureEngineTabRect({
            offsetLeft: 12,
            offsetTop: 8,
            offsetWidth: 96,
            offsetHeight: 30,
            offsetParent: container,
        }, container)).toEqual({ x: 12, y: 8, width: 96, height: 30 });

        expect(measureEngineTabRect({
            getBoundingClientRect: () => ({ left: 214, top: 208, width: 88, height: 30 }),
        }, container)).toEqual({ x: 114, y: 8, width: 88, height: 30 });

        expect(measureEngineTabRect(null, container)).toBeNull();
    });

    it('renders SmoothPopoverHeight, sliding creation engine indicator, and sliding StableTabPanels in ModelList', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(ComposerModelPanel, {
                flavor: 'agy',
                modelMode: { key: 'g4-neon', name: 'Gemini 4 Neon' } as any,
                availableModels: [{ key: 'g4-neon', name: 'Gemini 4 Neon' } as any],
                onModelModeChange: vi.fn(),
                effortLevel: null,
                availableEffortLevels: [],
                permissionMode: null,
                availableModes: [],
                onEngineSwitch: vi.fn(),
                engineTabs: [
                    { key: 'agy', label: 'Antigravity', active: true, onSelect: vi.fn() },
                    { key: 'claude', label: 'Claude Code', active: false, onSelect: vi.fn() },
                    { key: 'codex', label: 'Codex', active: false, onSelect: vi.fn() },
                ],
                onClose: vi.fn(),
            }));
        });

        const heightBox = tree.root.findByProps({ 'data-testid': 'composer-model-height-box' });
        expect(heightBox.props['data-yulor-smooth-height']).toBe('true');

        const creationIndicator = tree.root.findByProps({ 'data-testid': 'creation-engine-tabs-indicator' });
        expect(creationIndicator.props.style.width).toBe('calc((100% - 12px) / 3)');
        expect(creationIndicator.props.style.transform).toBe('translateX(calc(0% + 0px))');

        // Drill into ModelList
        const openModelsBtn = tree.root.findByProps({ accessibilityLabel: 'agentInput.model.title' });
        await act(async () => {
            openModelsBtn.props.onPress();
        });

        const panels = tree.root.findByProps({ 'data-testid': 'composer-model-engine-panels' });
        const tabPanels = panels.findAllByProps({ role: 'tabpanel' });
        expect(tabPanels).toHaveLength(3);
        expect(tabPanels[0].props.style.transform).toBe('translateX(0%)');
        expect(tabPanels[0].props.style.opacity).toBe(1);
        expect(tabPanels[1].props.style.transform).toBe('translateX(100%)');
        expect(tabPanels[1].props.style.opacity).toBe(0);
        // Outer SmoothPopoverHeight owns height animation so inner StableTabPanels avoids double-lagging height.
        expect(panels.props.style.transition).toBeUndefined();

        // Switch engine tab to Codex (index 2)
        const codexTab = tree.root.findByProps({ accessibilityRole: 'tab', accessibilityLabel: 'Codex' });
        await act(async () => {
            codexTab.props.onPress();
        });

        const shiftedPanels = tree.root.findByProps({ 'data-testid': 'composer-model-engine-panels' }).findAllByProps({ role: 'tabpanel' });
        expect(shiftedPanels[0].props.style.transform).toBe('translateX(-200%)');
        expect(shiftedPanels[2].props.style.transform).toBe('translateX(0%)');
        expect(shiftedPanels[2].props.style.opacity).toBe(1);

        await act(async () => tree.unmount());
    });

    it('disables CSS transitions when motion preference is off', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        mockMotionRef.current = 'off';
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(ComposerModelPanel, {
                flavor: 'agy',
                modelMode: { key: 'g4-neon', name: 'Gemini 4 Neon' } as any,
                availableModels: [{ key: 'g4-neon', name: 'Gemini 4 Neon' } as any],
                onModelModeChange: vi.fn(),
                effortLevel: null,
                availableEffortLevels: [],
                permissionMode: null,
                availableModes: [],
                onEngineSwitch: vi.fn(),
                engineTabs: [
                    { key: 'agy', label: 'Antigravity', active: false, onSelect: vi.fn() },
                    { key: 'codex', label: 'Codex', active: true, onSelect: vi.fn() },
                ],
                onClose: vi.fn(),
            }));
        });

        const heightBox = tree.root.findByProps({ 'data-testid': 'composer-model-height-box' });
        expect(heightBox.props.style.transition).toBe('none');
        const creationIndicator = tree.root.findByProps({ 'data-testid': 'creation-engine-tabs-indicator' });
        expect(creationIndicator.props.style.transition).toBe('none');

        await act(async () => tree.unmount());
    });
});
