import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    View: 'View',
    ScrollView: 'ScrollView',
    TextInput: 'TextInput',
    Platform: { OS: 'web', select: (spec: Record<string, unknown>) => spec.web ?? spec.default },
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: { dark: true, colors: { text: '#eee', textSecondary: '#999', surface: '#111', surfaceHigh: '#1c1c1c', divider: '#333', textLink: '#3DBE8B' } } }),
}));
vi.mock('./StyledText', () => ({ Text: 'Text' }));
vi.mock('@/modal', () => ({ Modal: { show: vi.fn() } }));
const sessionRPC = vi.hoisted(() => vi.fn());
vi.mock('@/sync/apiSocket', () => ({ apiSocket: { sessionRPC } }));
vi.mock('./lmc/UtilityDialog', () => ({ UtilityDialog: ({ children, testID, title }: any) => React.createElement('UtilityDialog', { testID, title }, children) }));
vi.mock('./lmc/SmoothCollapsible', () => ({ SmoothCollapsible: ({ expanded, children, testID }: any) => React.createElement('Collapsible', { expanded, testID }, expanded ? children : null) }));
vi.mock('@/sync/personalization', () => ({ accentColors: { blue: { light: '#0060F0', dark: '#6DA8FF' } } }));
vi.mock('@/text', () => ({ t: (key: string, params?: any) => (params ? `${key}:${JSON.stringify(params)}` : key) }));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
import { ClaudeNativeDialog, nativeQuickChoices } from './ClaudeNativeDialog';

describe('nativeQuickChoices', () => {
    it('labels quick choices with the live menu words so a digit never claims the opposite action', () => {
        const lines = [
            '1. an earlier numbered list in the transcript',
            'Bash command', '  rm -rf build', 'Do you want to proceed?',
            '❯ 1. Yes',
            "  2. Yes, and don't ask again for rm commands",
            '  3. No, and tell Claude what to do differently (esc)',
        ];
        expect(nativeQuickChoices(lines)).toEqual([
            { choice: 1, label: 'Yes' },
            { choice: 2, label: "Yes, and don't ask again for rm commands" },
            { choice: 3, label: 'No, and tell Claude what to do differently' },
        ]);
        expect(nativeQuickChoices(['Claude wants to use Safari', '1. Allow for this session (1 app)', '2. Deny, and tell Claude what to do differently (esc)']))
            .toEqual([{ choice: 1, label: 'Allow for this session (1 app)' }, { choice: 2, label: 'Deny, and tell Claude what to do differently' }]);
    });

    it('falls back to bare digits 1-3 without a readable menu', () => {
        const digits = [{ choice: 1, label: '' }, { choice: 2, label: '' }, { choice: 3, label: '' }];
        expect(nativeQuickChoices(undefined)).toEqual(digits);
        expect(nativeQuickChoices(['> hello', 'just output'])).toEqual(digits);
        // A lone "1." is not a menu.
        expect(nativeQuickChoices(['1. only one item'])).toEqual(digits);
        // A numbered list far above the bottom of the screen is transcript, not the live menu.
        expect(nativeQuickChoices(['1. a', '2. b', ...Array.from({ length: 20 }, (_, i) => `line ${i}`)])).toEqual(digits);
    });
});

describe('ClaudeNativeDialog', () => {
    afterEach(() => { sessionRPC.mockReset(); vi.useRealTimers(); });

    const screen = { active: true, epoch: 'ep', revision: 7, ownsInput: true, exited: false, phase: 'busy', lines: ['Do you want to proceed?', '❯ 1. Yes', '  2. No'] };

    async function mount() {
        vi.useFakeTimers();
        sessionRPC.mockImplementation(async (_sid: string, _method: string, data: any) => (data.action === 'input' ? { ok: true } : screen));
        const scrollToEnd = vi.fn();
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(ClaudeNativeDialog, { sessionId: 's1', onClose: vi.fn() }), { createNodeMock: () => ({ scrollToEnd }) });
        });
        await act(async () => { await Promise.resolve(); });
        return { tree, scrollToEnd };
    }

    it('wraps in UtilityDialog, keeps testIDs, shows the in-control pill and follows the terminal to the bottom', async () => {
        const { tree, scrollToEnd } = await mount();
        const dialog = tree.root.findAllByProps({ testID: 'claude-native-dialog' }).find((node: any) => node.type === 'UtilityDialog');
        expect(dialog?.props.title).toBe('localFeatures.nativeTitle');
        expect(tree.root.findByProps({ testID: 'native-screen' }).props.children).toBe(screen.lines.join('\n'));
        expect(tree.root.findByProps({ testID: 'native-status' }).findByType('Text').props.children).toBe('claude.native.inControl');
        expect(scrollToEnd).toHaveBeenCalled();
        await act(async () => tree.unmount());
    });

    it('sends 1-tap quick choices with the observed epoch and revision, and keeps Enter / Esc in the quick row', async () => {
        const { tree } = await mount();
        const quick = tree.root.findByProps({ testID: 'native-quick-row' });
        const labels = quick.findAll((node: any) => node.type === 'Pressable').map((node: any) => node.findByType('Text').props.children);
        expect(labels).toEqual(['1 · Yes', '2 · No', 'localFeatures.nativeEnter', 'Esc']);
        await act(async () => { tree.root.findByProps({ testID: 'native-quick-2' }).props.onPress(); });
        await act(async () => { await Promise.resolve(); });
        const inputCall = sessionRPC.mock.calls.find((call: any[]) => call[2].action === 'input');
        expect(inputCall?.[2]).toMatchObject({ action: 'input', epoch: 'ep', revision: 7, input: { type: 'choice', choice: 2 } });
        await act(async () => tree.unmount());
    });

    it('folds secondary keys, choice and text input and exit into a collapsed section', async () => {
        const { tree } = await mount();
        const more = tree.root.findByProps({ testID: 'native-more-keys' });
        expect(more.props.expanded).toBe(false);
        expect(tree.root.findAllByProps({ testID: 'native-text' })).toHaveLength(0);
        await act(async () => { tree.root.findByProps({ testID: 'native-more-toggle' }).props.onPress(); });
        expect(tree.root.findByProps({ testID: 'native-more-keys' }).props.expanded).toBe(true);
        expect(tree.root.findAllByProps({ testID: 'native-text' }).length).toBeGreaterThan(0);
        const secondary = tree.root.findByProps({ testID: 'native-more-keys' }).findAll((node: any) => node.type === 'Pressable')
            .map((node: any) => node.props.accessibilityLabel);
        expect(secondary).toEqual(expect.arrayContaining(['y', 'n', '↑', '↓', 'Tab', 'localFeatures.nativeConfirmChoice', 'localFeatures.nativePaste', 'localFeatures.nativeLeave']));
        await act(async () => tree.unmount());
    });

    it('gives every button an explicit surface and hairline border, accent only on the primary with accessible ink', async () => {
        const { tree } = await mount();
        const buttons = tree.root.findAll((node: any) => node.type === 'Pressable' && node.props.style?.borderWidth === 1);
        expect(buttons.length).toBeGreaterThanOrEqual(4);
        for (const button of buttons) expect(button.props.style.backgroundColor).toBeTruthy();
        const primaryBtn = tree.root.findByProps({ testID: 'native-quick-1' });
        expect(primaryBtn.props.style.backgroundColor).toBe('#3DBE8B');
        expect(primaryBtn.findByType('Text').props.style.color).toBe('#0D0D0D');
        expect(primaryBtn.findByType('Text').props.numberOfLines).toBe(2);
        expect(tree.root.findByProps({ testID: 'native-quick-2' }).props.style.backgroundColor).toBe('#1c1c1c');
        const source = readFileSync(resolve(__dirname, 'ClaudeNativeDialog.tsx'), 'utf8');
        expect(source).not.toMatch(/#0060F0|#6DA8FF|#2B62CF/i);
        expect(source).not.toMatch(/\p{Extended_Pictographic}/u);
        await act(async () => tree.unmount());
    });

    it('hides numeric quick-choice buttons when no live menu is visible so bare digits cannot be submitted accidentally', async () => {
        vi.useFakeTimers();
        const idleScreen = { active: true, epoch: 'ep', revision: 8, ownsInput: true, exited: false, phase: 'idle', composer: true, lines: ['> ready for input'] };
        sessionRPC.mockImplementation(async () => idleScreen);
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(ClaudeNativeDialog, { sessionId: 's1', onClose: vi.fn() }), { createNodeMock: () => ({ scrollToEnd: vi.fn() }) });
        });
        await act(async () => { await Promise.resolve(); });
        expect(tree.root.findAllByProps({ testID: 'native-quick-1' })).toHaveLength(0);
        expect(tree.root.findAllByProps({ testID: 'native-key-enter' })).toHaveLength(1);
        expect(tree.root.findAllByProps({ testID: 'native-key-escape' })).toHaveLength(1);
        await act(async () => tree.unmount());
    });

    it('shows quick-choice buttons for an idle blocking menu shown before the composer is ready', async () => {
        vi.useFakeTimers();
        const staleResumeScreen = {
            active: true,
            epoch: 'ep',
            revision: 9,
            ownsInput: true,
            exited: false,
            phase: 'idle',
            composer: false,
            lines: [
                'This session is 4h 49m old and 904.5k tokens.',
                '1. Resume from summary (instant, recommended)',
                '2. Resume full session as-is',
                "3. Don't ask again",
                'Select with numbers [1-3]. Then Enter to submit:',
                'enter to confirm · esc to cancel',
            ],
        };
        sessionRPC.mockImplementation(async () => staleResumeScreen);
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(ClaudeNativeDialog, { sessionId: 's1', onClose: vi.fn() }), { createNodeMock: () => ({ scrollToEnd: vi.fn() }) });
        });
        await act(async () => { await Promise.resolve(); });
        const quick = tree.root.findByProps({ testID: 'native-quick-row' });
        const labels = quick.findAll((node: any) => node.type === 'Pressable').map((node: any) => node.findByType('Text').props.children);
        expect(labels).toEqual([
            '1 · Resume from summary (instant, recommended)',
            '2 · Resume full session as-is',
            "3 · Don't ask again",
            'localFeatures.nativeEnter',
            'Esc',
        ]);
        await act(async () => tree.unmount());
    });
});
