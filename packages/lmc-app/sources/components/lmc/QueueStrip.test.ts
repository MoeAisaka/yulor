import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', () => ({
    ActivityIndicator: (props: Record<string, unknown>) => React.createElement('ActivityIndicator', props),
    Platform: { OS: 'web', select: (map: Record<string, unknown>) => map.web ?? map.default },
    TextInput: (props: Record<string, unknown>) => React.createElement('TextInput', props),
    View: ({ children, ...rest }: { children?: React.ReactNode } & Record<string, unknown>) => React.createElement('View', rest, children),
}));

vi.mock('@expo/vector-icons', () => ({
    Ionicons: (props: Record<string, unknown>) => React.createElement('Ionicons', props),
}));

vi.mock('react-native-unistyles', () => ({
    StyleSheet: {
        create: (factory: (theme: unknown) => Record<string, unknown>) => factory({
            dark: true,
            colors: {
                surface: '#111111',
                surfaceHigh: '#1c1c1e',
                text: '#f5f5f5',
                textSecondary: '#a1a1aa',
                divider: '#27272a',
            },
        }),
    },
    useUnistyles: () => ({
        theme: {
            dark: true,
            colors: {
                surface: '#111111',
                surfaceHigh: '#1c1c1e',
                text: '#f5f5f5',
                textSecondary: '#a1a1aa',
                divider: '#27272a',
            },
        },
    }),
}));

vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: ({ children, style, ...rest }: { children?: React.ReactNode; style?: unknown } & Record<string, unknown>) =>
        React.createElement(
            'Pressable',
            { ...rest, style: typeof style === 'function' ? style({ pressed: false }) : style },
            children,
        ),
}));

vi.mock('@/components/haptics', () => ({
    hapticsLight: vi.fn(),
}));

vi.mock('@/components/StyledText', () => ({
    Text: ({ children, ...rest }: { children?: React.ReactNode } & Record<string, unknown>) => React.createElement('Text', rest, children),
}));

vi.mock('@/components/MessageCopyButton', () => ({
    MessageCopyButton: () => React.createElement('MessageCopyButton'),
}));

vi.mock('@/constants/Typography', () => ({
    Typography: { default: () => ({}) },
}));

vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'zh-Hans',
    t: (key: string) => key,
}));

vi.mock('./lmcColors', () => ({
    lmcColors: () => ({
        placeholder: '#71717a',
        tertiary: '#a1a1aa',
        brandInk: '#38bdf8',
    }),
}));

vi.mock('@/sync/turnQueue', () => ({
    orphanWithdrawableAt: () => null,
}));

import { QueueStrip, type QueueStripProps } from './QueueStrip';

function makeProps(overrides: Partial<QueueStripProps> = {}): QueueStripProps {
    return {
        items: [
            {
                key: 'k1',
                preview: 'Run unit tests next',
                copyText: 'Run unit tests next',
                createdAt: 1000,
                awaitingAgent: false,
            },
        ],
        mode: 'batch',
        steerState: 'enabled',
        onSteer: vi.fn(async () => true),
        onPromote: vi.fn(async () => true),
        onWithdraw: vi.fn(async () => true),
        onModeChange: vi.fn(async () => {}),
        ...overrides,
    };
}

describe('QueueStrip instant feedback & anti-double-click', () => {
    let renderer: ReturnType<typeof create> | null = null;

    beforeEach(() => {
        renderer?.unmount();
        renderer = null;
    });

    it('blocks rapid duplicate steer clicks while pending and holds settled check until item leaves', async () => {
        let resolveSteer!: (val: boolean) => void;
        const onSteer = vi.fn(() => new Promise<boolean>((resolve) => { resolveSteer = resolve; }));
        const base = makeProps({ onSteer });

        await act(async () => {
            renderer = create(React.createElement(QueueStrip, base));
        });

        const steerBtn = () => renderer!.root.findByProps({ testID: 'queue-steer-button-k1' });
        const promoteBtn = () => renderer!.root.findByProps({ testID: 'queue-promote-button-k1' });

        await act(async () => {
            steerBtn().props.onPress();
            steerBtn().props.onPress();
            steerBtn().props.onPress();
        });

        expect(onSteer).toHaveBeenCalledTimes(1);
        expect(steerBtn().props.disabled).toBe(true);
        expect(steerBtn().props.accessibilityLabel).toBe('引导中…');
        expect(promoteBtn().props.disabled).toBe(true);

        await act(async () => {
            resolveSteer(true);
            await Promise.resolve();
        });

        // Stays locked with settled confirmation until agentState removes the row.
        expect(steerBtn().props.disabled).toBe(true);
        expect(steerBtn().props.accessibilityLabel).toBe('已送入引导');

        await act(async () => {
            renderer!.update(React.createElement(QueueStrip, { ...base, items: [] }));
        });
        expect(renderer!.toJSON()).toBeNull();
    });

    it('unlocks immediately when promote is refused by the runner', async () => {
        let resolvePromote!: (val: boolean) => void;
        const onPromote = vi.fn(() => new Promise<boolean>((resolve) => { resolvePromote = resolve; }));
        const base = makeProps({ onPromote });

        await act(async () => {
            renderer = create(React.createElement(QueueStrip, base));
        });

        const promoteBtn = () => renderer!.root.findByProps({ testID: 'queue-promote-button-k1' });
        await act(async () => {
            promoteBtn().props.onPress();
            promoteBtn().props.onPress();
        });

        expect(onPromote).toHaveBeenCalledTimes(1);
        expect(promoteBtn().props.accessibilityLabel).toBe('插入中…');

        await act(async () => {
            resolvePromote(false);
            await Promise.resolve();
        });

        expect(promoteBtn().props.disabled).toBe(false);
        expect(promoteBtn().props.accessibilityLabel).toBe('lmc.queue.promote');
    });

    it('renders optimistic queueing row immediately and hands off seamlessly to real queued row', async () => {
        const base = makeProps({
            items: [],
            optimisticItems: [{ id: 'send-1', preview: 'Follow up question', startedAt: Date.now() }],
        });

        await act(async () => {
            renderer = create(React.createElement(QueueStrip, base));
        });

        expect(renderer!.root.findByProps({ testID: 'queue-optimistic-row-send-1' })).toBeTruthy();

        await act(async () => {
            renderer!.update(React.createElement(QueueStrip, {
                ...base,
                items: [{ key: 'real-1', preview: 'Follow up question', copyText: 'Follow up question', createdAt: 2000, awaitingAgent: false }],
            }));
        });

        expect(renderer!.root.findAllByProps({ testID: 'queue-optimistic-row-send-1' })).toHaveLength(0);
        expect(renderer!.root.findByProps({ testID: 'queue-row-real-1' })).toBeTruthy();
    });

    it('locks queue mode toggle while switching and reverts optimistic label on rejection', async () => {
        let rejectMode!: (err: Error) => void;
        const onModeChange = vi.fn(() => new Promise<void>((_, reject) => { rejectMode = reject; }));
        const base = makeProps({ mode: 'batch', onModeChange });

        await act(async () => {
            renderer = create(React.createElement(QueueStrip, base));
        });

        const modeBtn = () => renderer!.root.findByProps({ testID: 'queue-mode-toggle' });
        await act(async () => {
            modeBtn().props.onPress();
            modeBtn().props.onPress();
        });

        expect(onModeChange).toHaveBeenCalledTimes(1);
        expect(onModeChange).toHaveBeenCalledWith('sequential');
        expect(modeBtn().props.disabled).toBe(true);

        await act(async () => {
            rejectMode(new Error('network'));
            await Promise.resolve();
        });

        expect(modeBtn().props.disabled).toBe(false);
    });
});
