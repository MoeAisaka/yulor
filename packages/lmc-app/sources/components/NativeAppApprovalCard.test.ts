import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    View: 'View',
    ScrollView: 'ScrollView',
    ActivityIndicator: 'ActivityIndicator',
    Platform: { OS: 'web', select: (spec: Record<string, unknown>) => spec.web ?? spec.default },
    useWindowDimensions: () => ({ width: 390, height: 844 }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: { dark: false, colors: { text: '#111', textSecondary: '#666', surface: '#fff', surfaceHigh: '#f4f4f4', divider: '#e5e5e5', textLink: '#7A5AF8' } } }),
}));
vi.mock('./StyledText', () => ({ Text: 'Text' }));
const openClaudeNative = vi.hoisted(() => vi.fn());
vi.mock('./ClaudeNativeDialog', () => ({ openClaudeNative }));
vi.mock('./lmc/elevation', () => ({ lmcSurfaceBorder: () => ({ borderWidth: 1, borderColor: '#e5e5e5' }) }));
vi.mock('./lmc/SmoothCollapsible', () => ({ SmoothCollapsible: ({ expanded, children }: any) => (expanded ? children : null) }));
vi.mock('@/sync/personalization', () => ({ accentColors: { blue: { light: '#0060F0', dark: '#6DA8FF' } } }));
vi.mock('@/text', () => ({ t: (key: string, params?: any) => (params ? `${key}:${JSON.stringify(params)}` : key) }));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
import { NativeAppApprovalCard } from './NativeAppApprovalCard';

const prompt = {
    epoch: 'e1', raw: 'Claude wants to use Safari\n...', apps: ['Safari', 'Finder'], reason: 'Open the docs', hiddenApps: 2,
    notes: ['Full control.'], choices: { allow: 1, deny: 2 },
};
const baseState = { prompt, busy: false, unavailable: false, submitted: false, issue: null } as any;
const flat = (style: any): Record<string, any> => (Array.isArray(style) ? Object.assign({}, ...style.flat(Infinity).filter(Boolean)) : style ?? {});

function render(state: any, respond = vi.fn()) {
    let tree: any;
    act(() => { tree = create(React.createElement(NativeAppApprovalCard, { sessionId: 's1', state, respond })); });
    return { tree, respond };
}

describe('NativeAppApprovalCard', () => {
    it('keeps every existing testID and renders apps as neutral pill chips', () => {
        const { tree } = render(baseState);
        for (const id of ['native-app-approval', 'native-approval-details', 'native-approval-apps', 'native-approval-notes']) {
            expect(tree.root.findAllByProps({ testID: id }).length).toBeGreaterThan(0);
        }
        const apps = tree.root.findByProps({ testID: 'native-approval-apps' });
        const chips = apps.findAll((node: any) => node.type === 'Text').map((node: any) => node.props.children);
        expect(chips).toEqual(['Safari', 'Finder']);
        expect(apps.props.accessibilityLabel).toBe('Safari, Finder');
        // Raw request is collapsed until asked for.
        expect(tree.root.findAllByProps({ testID: 'native-approval-raw' })).toHaveLength(0);
    });

    it('uses an equal-width 44px Allow / Deny row with the dynamic accent only on Allow, and responds once per tap', () => {
        const { tree, respond } = render(baseState);
        const allow = tree.root.findByProps({ testID: 'native-approval-allow' });
        const deny = tree.root.findByProps({ testID: 'native-approval-deny' });
        const allowStyle = flat(allow.props.style);
        const denyStyle = flat(deny.props.style);
        for (const style of [allowStyle, denyStyle]) {
            expect(style).toMatchObject({ flex: 1, flexBasis: 0, minHeight: 44, borderWidth: 1 });
        }
        expect(allowStyle.backgroundColor).toBe('#7A5AF8');
        expect(denyStyle.backgroundColor).toBe('#fff');
        expect(denyStyle.borderColor).toBe('#e5e5e5');
        act(() => allow.props.onPress());
        act(() => deny.props.onPress());
        expect(respond.mock.calls).toEqual([['allow'], ['deny']]);
        // Pending pill and 28x28 accent icon chip.
        expect(tree.root.findByProps({ testID: 'native-approval-pending' })).toBeTruthy();
        expect(flat(tree.root.findByProps({ testID: 'native-approval-icon' }).props.style)).toMatchObject({ width: 28, height: 28 });
    });

    it('puts the details toggle and native-terminal link in the bottom utility row', () => {
        const { tree } = render(baseState);
        const utility = tree.root.findByProps({ testID: 'native-approval-utility' });
        const labels = utility.findAll((node: any) => node.type === 'Pressable').map((node: any) => node.props.accessibilityLabel);
        expect(labels).toEqual(['localFeatures.nativeApprovalDetails', 'localFeatures.nativeApprovalOpen']);
        act(() => utility.findAll((node: any) => node.type === 'Pressable')[0].props.onPress());
        expect(tree.root.findAllByProps({ testID: 'native-approval-raw' }).length).toBeGreaterThan(0);
        act(() => utility.findAll((node: any) => node.type === 'Pressable')[1].props.onPress());
        expect(openClaudeNative).toHaveBeenCalledWith('s1');
    });

    it('disables choices and shows status while submitted or offline; unknown menus show the raw request without choices', () => {
        const { tree } = render({ ...baseState, submitted: true });
        expect(tree.root.findByProps({ testID: 'native-approval-allow' }).props.disabled).toBe(true);
        expect(tree.root.findByProps({ testID: 'native-approval-status' }).props.children).toBe('localFeatures.nativeApprovalSubmitted');
        expect(tree.root.findAllByProps({ testID: 'native-approval-pending' })).toHaveLength(0);

        const unknown = render({ ...baseState, prompt: { ...prompt, choices: null } }).tree;
        expect(unknown.root.findAllByProps({ testID: 'native-approval-allow' })).toHaveLength(0);
        expect(unknown.root.findAllByProps({ testID: 'native-approval-raw' }).length).toBeGreaterThan(0);
    });

    it('stays emoji-free with no hardcoded accent blues', () => {
        const source = readFileSync(resolve(__dirname, 'NativeAppApprovalCard.tsx'), 'utf8');
        expect(source).not.toMatch(/#0060F0|#6DA8FF|#2B62CF/i);
        expect(source).not.toMatch(/\p{Extended_Pictographic}/u);
    });
});
