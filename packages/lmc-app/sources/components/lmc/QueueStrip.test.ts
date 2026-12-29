import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', () => ({
    ActivityIndicator: (props: Record<string, unknown>) => React.createElement('ActivityIndicator', props),
    Platform: { OS: 'web', select: (map: Record<string, unknown>) => map.web ?? map.default },
    TextInput: (props: Record<string, unknown>) => React.createElement('TextInput', props),
    View: ({ children, ...rest }: { children?: React.ReactNode } & Record<string, unknown>) => React.createElement('View', rest, children),
    Image: (props: Record<string, unknown>) => React.createElement('Image', props),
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

vi.mock('@/components/FileIcon', () => ({
    FileIcon: (props: Record<string, unknown>) => React.createElement('FileIcon', props),
}));

vi.mock('@/components/ImagePreviewModal', () => ({
    openImagePreview: vi.fn(),
}));

vi.mock('@/hooks/useAttachmentImage', () => ({
    useAttachmentImage: (_sessionId: string, ref: string | undefined) => ({ uri: ref === 'ready' ? 'data:image/png;base64,AA==' : null, loading: ref !== 'ready', error: null }),
}));

vi.mock('@/utils/thumbhash', () => ({
    thumbhashToDataUri: () => 'data:image/png;base64,HASH',
}));

vi.mock('@/sync/turnQueue', () => ({
    orphanWithdrawableAt: () => null,
}));

import { QueueStrip, shouldPromoteQueueOnEnter, type QueueStripProps } from './QueueStrip';

function makeProps(overrides: Partial<QueueStripProps> = {}): QueueStripProps {
    return {
        sessionId: 's1',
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

    it('locks the header mode switcher while switching and reverts the optimistic selection on rejection', async () => {
        let rejectMode!: (err: Error) => void;
        const onModeChange = vi.fn(() => new Promise<void>((_, reject) => { rejectMode = reject; }));
        const base = makeProps({ mode: 'batch', onModeChange });

        await act(async () => {
            renderer = create(React.createElement(QueueStrip, base));
        });

        const sequential = () => renderer!.root.findByProps({ testID: 'queue-mode-sequential' });
        const batch = () => renderer!.root.findByProps({ testID: 'queue-mode-batch' });
        // Pressing the already-selected option does nothing.
        await act(async () => { batch().props.onPress(); });
        expect(onModeChange).not.toHaveBeenCalled();

        await act(async () => {
            sequential().props.onPress();
            sequential().props.onPress();
        });

        expect(onModeChange).toHaveBeenCalledTimes(1);
        expect(onModeChange).toHaveBeenCalledWith('sequential');
        expect(sequential().props.disabled).toBe(true);
        expect(sequential().props.accessibilityState).toMatchObject({ selected: true, busy: true });

        await act(async () => {
            rejectMode(new Error('network'));
            await Promise.resolve();
        });

        expect(sequential().props.disabled).toBe(false);
        expect(batch().props.accessibilityState).toMatchObject({ selected: true });
    });

    const flat = (style: unknown): Record<string, any> =>
        Array.isArray(style) ? Object.assign({}, ...style.map(flat)) : (style as Record<string, any>) ?? {};
    const labelOf = (node: any) => node.findAllByType('Text')[0];
    // The mocked InteractionPressable resolves its style function on the host node.
    const hostStyle = (node: any) => flat(node.findByType('Pressable').props.style);

    it('keeps every row action at its idle footprint: label stays in flow at opacity 0 under a centered overlay, siblings stay mounted and dim', async () => {
        let resolveSteer!: (val: boolean) => void;
        const onSteer = vi.fn(() => new Promise<boolean>((resolve) => { resolveSteer = resolve; }));
        await act(async () => {
            renderer = create(React.createElement(QueueStrip, makeProps({ onSteer })));
        });
        const root = () => renderer!.root;
        const steer = () => root().findByProps({ testID: 'queue-steer-button-k1' });

        // Idle: visible label, no overlay.
        expect(flat(labelOf(steer()).props.style).opacity).toBeUndefined();
        expect(root().findAllByProps({ testID: 'queue-steer-overlay-k1' })).toHaveLength(0);
        expect(root().findAllByProps({ testID: 'queue-accent-k1' })).toHaveLength(0);
        const idleLabel = labelOf(steer()).props.children;

        await act(async () => { steer().props.onPress(); });

        // Pending: same label node and text, now invisible; spinner overlaid with inset 0 and centered.
        expect(labelOf(steer()).props.children).toBe(idleLabel);
        expect(flat(labelOf(steer()).props.style).opacity).toBe(0);
        const overlay = root().findByProps({ testID: 'queue-steer-overlay-k1' });
        expect(flat(overlay.props.style)).toMatchObject({ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center' });
        expect(overlay.findAllByType('ActivityIndicator')).toHaveLength(1);
        expect(steer().props.accessibilityLabel).toBe('引导中…');
        expect(steer().props.accessibilityState).toMatchObject({ busy: true });

        // Siblings are still mounted in place, gently dimmed and disabled.
        for (const id of ['queue-promote-button-k1', 'queue-withdraw-button-k1']) {
            const sibling = root().findByProps({ testID: id });
            expect(sibling.props.disabled).toBe(true);
            expect(hostStyle(sibling).opacity).toBe(0.3);
        }

        expect(root().findAllByProps({ testID: 'queue-accent-k1' })).toHaveLength(0);

        await act(async () => { resolveSteer(true); await Promise.resolve(); });
        const settled = root().findByProps({ testID: 'queue-steer-overlay-k1' });
        expect(settled.findAllByType('Ionicons')[0]!.props.name).toBe('checkmark');
        expect(settled.findAllByType('ActivityIndicator')).toHaveLength(0);
        expect(flat(labelOf(steer()).props.style).opacity).toBe(0);
        expect(steer().props.accessibilityLabel).toBe('已送入引导');
    });

    it('withdraws without a width-expanding pill: the close icon stays in flow and the spinner overlays it', async () => {
        let resolveWithdraw!: (val: boolean) => void;
        const onWithdraw = vi.fn(() => new Promise<boolean>((resolve) => { resolveWithdraw = resolve; }));
        await act(async () => {
            renderer = create(React.createElement(QueueStrip, makeProps({ onWithdraw })));
        });
        const withdraw = () => renderer!.root.findByProps({ testID: 'queue-withdraw-button-k1' });
        const idleStyle = hostStyle(withdraw());

        await act(async () => { withdraw().props.onPress(); });
        expect(hostStyle(withdraw())).toMatchObject({ width: 26, height: 26 });
        expect(hostStyle(withdraw()).width).toBe(idleStyle.width);
        expect(withdraw().findAllByType('Text')).toHaveLength(0);
        expect(withdraw().findAllByType('Ionicons').some((n: any) => n.props.name === 'close')).toBe(true);
        expect(withdraw().findByProps({ testID: 'queue-withdraw-overlay-k1' }).findAllByType('ActivityIndicator')).toHaveLength(1);
        expect(withdraw().props.accessibilityState).toMatchObject({ busy: true });

        await act(async () => { resolveWithdraw(true); await Promise.resolve(); });
        expect(withdraw().findByProps({ testID: 'queue-withdraw-overlay-k1' }).findAllByType('Ionicons')[0]!.props.name).toBe('checkmark');
        expect(hostStyle(withdraw())).toMatchObject({ width: 26, height: 26 });
        expect(hostStyle(withdraw()).width).toBe(idleStyle.width);
    });

    it('puts the two-option mode switcher in the header with explicit transparent inactive backgrounds and a fixed 12x12 busy slot', async () => {
        let rejectMode!: (err: Error) => void;
        const onModeChange = vi.fn(() => new Promise<void>((_, reject) => { rejectMode = reject; }));
        await act(async () => {
            renderer = create(React.createElement(QueueStrip, makeProps({ mode: 'batch', onModeChange })));
        });
        const header = () => renderer!.root.findAllByProps({ testID: 'queue-header' })[0]!;
        expect(header().findAllByProps({ testID: 'queue-mode-toggle' }).length).toBeGreaterThan(0);
        expect(labelOf(renderer!.root.findByProps({ testID: 'queue-mode-batch' })).props.children).toBe('lmc.queue.modeBatchShort');
        expect(labelOf(renderer!.root.findByProps({ testID: 'queue-mode-sequential' })).props.children).toBe('lmc.queue.modeSequentialShort');
        expect(hostStyle(renderer!.root.findByProps({ testID: 'queue-mode-sequential' })).backgroundColor).toBe('transparent');
        expect(hostStyle(renderer!.root.findByProps({ testID: 'queue-mode-batch' })).backgroundColor).not.toBe('transparent');
        expect(renderer!.root.findAllByProps({ testID: 'queue-mode-slot' }).length).toBe(0);

        await act(async () => { renderer!.root.findByProps({ testID: 'queue-mode-sequential' }).props.onPress(); });
        const slot = renderer!.root.findAllByProps({ testID: 'queue-mode-slot' })[0]!;
        expect(flat(slot.props.style)).toMatchObject({ width: 12, height: 12 });
        expect(slot.findAllByType('ActivityIndicator')).toHaveLength(1);

        await act(async () => { rejectMode(new Error('x')); await Promise.resolve(); });
        expect(renderer!.root.findAllByProps({ testID: 'queue-mode-slot' }).length).toBe(0);
        expect(hostStyle(renderer!.root.findByProps({ testID: 'queue-mode-batch' })).backgroundColor).not.toBe('transparent');
    });

    it('numbers rows in a detached gutter, links them with a rail only in batch mode, and keeps the header to a bare count', async () => {
        const items = [
            { key: 'a', preview: 'My own prompt', copyText: 'My own prompt', createdAt: 1, awaitingAgent: false },
            { key: 'b', preview: '[from your worker · MacMini · Claude · 【方案设计】Yulor queue polish] reporting', copyText: '[from your worker · MacMini · Claude · 【方案设计】Yulor queue polish] reporting', createdAt: 2, awaitingAgent: false },
            { key: 'c', preview: '[agent mail from Box · Codex · Box inbox] hello', copyText: '[agent mail from Box · Codex · Box inbox] hello', createdAt: 3, awaitingAgent: false },
        ];
        await act(async () => {
            renderer = create(React.createElement(QueueStrip, makeProps({ items, mode: 'batch' })));
        });
        const root = renderer!.root;
        const one = (testID: string) => root.findAllByProps({ testID })[0]!;
        const textsIn = (node: any) => node.findAllByType('Text').map((n: any) => [].concat(n.props.children).join(''));

        // Header: only the concise count, no "N from other sessions" suffix and no decorative dot.
        expect(one('queue-header-count').props.children).toBe('lmc.queue.headerCount');
        expect(textsIn(one('queue-header')).join(' ')).not.toContain('headerFromOthers');

        expect(one('queue-seq-a').findAllByType('Text')[0]!.props.children).toBe(1);
        expect(one('queue-seq-c').findAllByType('Text')[0]!.props.children).toBe(3);
        expect(one('queue-seq-a').findAllByProps({ testID: 'queue-rail-a' }).length).toBeGreaterThan(0);
        expect(root.findAllByProps({ testID: 'queue-rail-c' })).toHaveLength(0);

        // The gutter (with its rail) is a sibling of the row body, never inside it, and rows carry no border.
        for (const key of ['a', 'b', 'c']) {
            const row = one(`queue-row-${key}`);
            expect(row.findAllByProps({ testID: `queue-seq-${key}` })).toHaveLength(0);
            expect(row.findAllByProps({ testID: `queue-rail-${key}` })).toHaveLength(0);
            expect(row.parent!.children).toContain(one(`queue-seq-${key}`));
            expect(flat(row.props.style).borderWidth).toBe(0);
            expect(flat(row.props.style).borderStyle).toBeUndefined();
        }
        const rail = flat(one('queue-rail-a').props.style);
        expect(rail).toMatchObject({ position: 'absolute', left: '50%', width: 1 });
        // Own prompts stay transparent; inter-session rows get only a soft neutral fill.
        expect(flat(one('queue-row-a').props.style).backgroundColor).toBe('transparent');
        expect(flat(one('queue-row-b').props.style).backgroundColor).toBe('rgba(255,255,255,0.045)');

        // Idle rows carry no static icons at all.
        const icons = root.findAllByType('Ionicons').map((n: any) => n.props.name);
        for (const name of ['time-outline', 'arrow-up', 'arrow-down', 'mail-unread-outline', 'swap-horizontal', 'alarm-outline']) {
            expect(icons).not.toContain(name);
        }
        expect(root.findAllByProps({ testID: 'queue-status-a' })).toHaveLength(0);

        // Own prompt: no dot, no tag, just the text.
        expect(root.findAllByProps({ testID: 'queue-dot-a' })).toHaveLength(0);
        expect(root.findAllByProps({ testID: 'queue-duty-a' })).toHaveLength(0);
        expect(root.findAllByProps({ testID: 'queue-kind-a' })).toHaveLength(0);
        expect(textsIn(one('queue-row-a'))).toContain('My own prompt');

        // Worker report with a duty: one duty tag + full title, never the verbose kind label beside it.
        expect(flat(one('queue-dot-b').props.style)).toMatchObject({ width: 6, height: 6, borderRadius: 999, backgroundColor: '#38bdf8' });
        expect(textsIn(one('queue-duty-b'))).toEqual(['方案设计']);
        expect(root.findAllByProps({ testID: 'queue-kind-b' })).toHaveLength(0);
        const rowB = textsIn(one('queue-row-b'));
        expect(rowB).toContain('Yulor queue polish');
        expect(rowB).not.toContain('lmc.queue.kindWorkerReport');
        expect(rowB).not.toContain('lmc.queue.kindShortWorkerReport');
        expect(rowB.join(' ')).not.toContain('[from your worker');
        // Full context survives on the accessibility label and web tooltip.
        const textColB = one('queue-row-b').findAll((n: any) => typeof n.props.accessibilityLabel === 'string' && n.props.accessibilityLabel.includes('方案设计'))[0]!;
        expect(textColB.props.accessibilityLabel).toBe('lmc.queue.kindWorkerReport · 方案设计 · Yulor queue polish · MacMini · Claude');
        expect(textColB.props.title).toBe(textColB.props.accessibilityLabel);

        // Mail without a duty: the concise short kind tag + title, muted dot.
        expect(textsIn(one('queue-kind-c'))).toEqual(['lmc.queue.kindShortAgentMail']);
        expect(root.findAllByProps({ testID: 'queue-duty-c' })).toHaveLength(0);
        expect(textsIn(one('queue-row-c'))).toContain('Box inbox');
        expect(textsIn(one('queue-row-c'))).not.toContain('lmc.queue.kindAgentMail');
        expect(flat(one('queue-dot-c').props.style)).toMatchObject({ opacity: 0.55 });

        await act(async () => {
            renderer!.update(React.createElement(QueueStrip, makeProps({ items, mode: 'sequential' })));
        });
        expect(renderer!.root.findAllByProps({ testID: 'queue-rail-a' })).toHaveLength(0);
    });

    it('shows a 14px status indicator only for busy, held and settling rows', async () => {
        let resolvePromote!: (val: boolean) => void;
        const onPromote = vi.fn(() => new Promise<boolean>((resolve) => { resolvePromote = resolve; }));
        const items = [
            { key: 'idle', preview: 'Idle prompt', copyText: 'Idle prompt', createdAt: 1, awaitingAgent: false },
            { key: 'busy', preview: 'Busy prompt', copyText: 'Busy prompt', createdAt: 2, awaitingAgent: true },
            { key: 'held', preview: 'Held prompt', copyText: 'Held prompt', createdAt: 3, awaitingAgent: false, editing: true },
        ];
        await act(async () => {
            renderer = create(React.createElement(QueueStrip, makeProps({ items, onPromote })));
        });
        const root = () => renderer!.root;
        const status = (key: string) => root().findAllByProps({ testID: `queue-status-${key}` });
        expect(status('idle')).toHaveLength(0);
        expect(status('busy')[0]!.findAllByType('ActivityIndicator')).toHaveLength(1);
        expect(status('held')[0]!.findAllByType('Ionicons')[0]!.props.name).toBe('pause-circle');
        expect(flat(status('busy')[0]!.props.style)).toMatchObject({ width: 14, height: 14 });

        await act(async () => { root().findByProps({ testID: 'queue-promote-button-idle' }).props.onPress(); });
        expect(status('idle')[0]!.findAllByType('ActivityIndicator')).toHaveLength(1);
        await act(async () => { resolvePromote(true); await Promise.resolve(); });
        expect(status('idle')[0]!.findAllByType('Ionicons')[0]!.props.name).toBe('checkmark-circle');
    });

    it('puts the optimistic spinner in the same left gutter and continues the rail from queued rows', async () => {
        await act(async () => {
            renderer = create(React.createElement(QueueStrip, makeProps({
                optimisticItems: [{ id: 'o1', preview: 'Sending now', startedAt: Date.now() }],
            })));
        });
        const root = renderer!.root;
        const seq = root.findAllByProps({ testID: 'queue-optimistic-seq-o1' })[0]!;
        expect(seq.findAllByType('ActivityIndicator')).toHaveLength(1);
        const body = root.findAllByProps({ testID: 'queue-optimistic-row-o1' })[0]!;
        expect(body.findAllByType('ActivityIndicator')).toHaveLength(0);
        expect(flat(body.props.style).borderWidth).toBe(0);
        expect(body.parent!.children).toContain(seq);
        expect(flat(seq.props.style).width).toBe(flat(root.findAllByProps({ testID: 'queue-seq-k1' })[0]!.props.style).width);
        // k1 is followed by the optimistic row, so its rail continues; the last row has none.
        expect(root.findAllByProps({ testID: 'queue-rail-k1' }).length).toBeGreaterThan(0);
        expect(root.findAllByProps({ testID: 'queue-optimistic-rail-o1' })).toHaveLength(0);
    });

    it('slides the mode thumb, retracts the batch rail in place and reveals the edit card', async () => {
        const items = ['a', 'b'].map((key, i) => ({ key, preview: key, copyText: key, createdAt: i, awaitingAgent: false }));
        const props = { items, onHoldEdit: vi.fn(async () => true), onSaveEdit: vi.fn(async () => true), onCancelEdit: vi.fn(async () => {}) };
        await act(async () => { renderer = create(React.createElement(QueueStrip, makeProps({ ...props, mode: 'batch' }))); });
        const root = () => renderer!.root;
        expect(root().findAll((n: any) => n.type === 'View' && n.props.dataSet?.yulorQueueStrip === 'true')).toHaveLength(1);
        const option = (id: string) => root().findByProps({ testID: id }).findByType('Pressable').props;
        await act(async () => {
            option('queue-mode-batch').onLayout({ nativeEvent: { layout: { x: 2, width: 50 } } });
            option('queue-mode-sequential').onLayout({ nativeEvent: { layout: { x: 54, width: 64 } } });
        });
        const thumb = () => root().findAll((n: any) => n.type === 'View' && n.props.testID === 'queue-mode-thumb')[0]!.props;
        expect(thumb().dataSet.yulorSegmentThumb).toBe('true');
        expect(flat(thumb().style)).toMatchObject({ width: 50, transform: 'translate3d(2px, 0, 0)' });

        const rails = () => root().findAll((n: any) => n.type === 'View' && n.props.dataSet?.yulorQueueRail);
        expect(rails()).toHaveLength(1);
        expect(rails()[0]!.props.dataSet.yulorQueueRail).toBe('on');
        await act(async () => { renderer!.update(React.createElement(QueueStrip, makeProps({ ...props, mode: 'sequential' }))); });
        expect(flat(thumb().style)).toMatchObject({ width: 64, transform: 'translate3d(54px, 0, 0)' });
        expect(rails()[0]!.props.dataSet.yulorQueueRail).toBe('off');
        expect(flat(rails()[0]!.props.style)).toMatchObject({ opacity: 0, transform: [{ scaleY: 0 }] });

        await act(async () => { root().findByProps({ testID: 'queue-edit-button-a' }).props.onPress(); });
        const card = root().findAll((n: any) => n.type === 'View' && n.props.testID === 'queue-edit-card-a');
        expect(card[0]!.props.dataSet).toEqual({ yulorQueueEdit: 'true' });
    });

    it('folds copy and edit behind a ··· button on narrow strips so actions never clip', async () => {
        await act(async () => {
            renderer = create(React.createElement(QueueStrip, makeProps({
                onHoldEdit: vi.fn(async () => true), onSaveEdit: vi.fn(async () => true), onCancelEdit: vi.fn(async () => {}),
            })));
        });
        const strip = renderer!.root.findAll((n: any) => n.type === 'View' && typeof n.props.onLayout === 'function')[0]!;
        expect(renderer!.root.findAllByProps({ testID: 'queue-edit-button-k1' }).length).toBeGreaterThan(0);
        expect(renderer!.root.findAllByProps({ testID: 'queue-more-button-k1' })).toHaveLength(0);

        await act(async () => { strip.props.onLayout({ nativeEvent: { layout: { width: 390 } } }); });
        expect(renderer!.root.findAllByProps({ testID: 'queue-edit-button-k1' })).toHaveLength(0);
        expect(renderer!.root.findAllByType('MessageCopyButton')).toHaveLength(0);
        // Steer / insert / withdraw stay in place.
        expect(renderer!.root.findAllByProps({ testID: 'queue-steer-button-k1' }).length).toBeGreaterThan(0);
        expect(renderer!.root.findAllByProps({ testID: 'queue-withdraw-button-k1' }).length).toBeGreaterThan(0);

        await act(async () => { renderer!.root.findByProps({ testID: 'queue-more-button-k1' }).props.onPress(); });
        expect(renderer!.root.findAllByProps({ testID: 'queue-edit-button-k1' }).length).toBeGreaterThan(0);
        expect(renderer!.root.findAllByType('MessageCopyButton')).toHaveLength(1);
    });

    it('gives the optimistic row the same footprint as a real row and a neutral accent', async () => {
        await act(async () => {
            renderer = create(React.createElement(QueueStrip, makeProps({
                items: [],
                optimisticItems: [{ id: 's1', preview: 'Pending prompt', startedAt: Date.now() }],
            })));
        });
        const real = flat(renderer!.root.findByProps({ testID: 'queue-optimistic-row-s1' }).props.style);
        expect(real.minHeight).toBe(36);
        expect(real.position).toBe('relative');
        expect(real.backgroundColor).not.toMatch(/56, ?189, ?248|14, ?165, ?233/);
    });
});

describe('send feedback and canvas seam (static source guards)', () => {
    const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');

    it('removes the floating send pill and folds sending/sent into the send circle', () => {
        const input = read('../AgentInput.tsx');
        expect(input).not.toContain('composer-send-feedback-pill');
        expect(input).not.toContain('yulorSendPill');
        expect(input.match(/composer-send-sent-check/g)?.length).toBe(2);
        // Sent confirmation stays on the same active button surface and monochrome icon ink as the sending spinner
        expect(input).not.toContain('sentCheckColor');
        expect(input).toMatch(/desktopPrimarySendActive\s*=\s*hasComposerContent[^;]*?showSentCheck/);
        expect(input).toContain('canSendMessage || props.isSending || showSentCheck || shouldShowVoiceButton');
        expect(input.match(/yulorGlyphIn:\s*'check'/g)?.length).toBe(2);
        const session = read('../../-session/SessionView.tsx');
        expect(session).not.toContain('showPillTimer');
        expect(session).not.toContain('pillVisible');
        expect(session).toContain("phase: 'sent'");
        const css = read('../../interaction.css');
        expect(css).not.toContain('send-pill');
    });

    it('uses a monochrome send ring and keeps the button visible under gentle, off and reduced motion', () => {
        const css = read('../../interaction.css');
        expect(css).not.toContain('rgba(56, 189, 248, 0.58)');
        expect(css).toContain('rgba(15, 23, 42, 0.22)');
        expect(css).toContain('rgba(255, 255, 255, 0.34)');
        expect(css).toContain('scale(1.36)');
        expect(css).toContain('html[data-lmc-motion="gentle"] [data-yulor-send-launch] { animation: none; }');
        // Never fade the button itself, while hiding decorative ::after/::before rings and sweeps under off/reduced motion.
        expect(css).not.toMatch(/\[data-yulor-send-launch\]\s*\{[^}]*opacity:\s*0/);
        expect(css).toMatch(/\[data-yulor-send-launch="a"\]::after,\s*\[data-yulor-send-launch="b"\]::after\s*\{[^}]*opacity:\s*0;/);
        expect(css).toMatch(/html\[data-lmc-motion="off"\]\s*\[data-yulor-stop-pulse="true"\]::before,\s*html\[data-lmc-motion="off"\]\s*\[data-yulor-send-launch\]::after,\s*html\[data-lmc-motion="off"\]\s*\[data-yulor-queue-row\]::after\s*\{\s*opacity:\s*0\s*!important;/);
        const reducedBlock = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'), css.indexOf('/* Reorder positioning'));
        expect(reducedBlock).toMatch(/\[data-yulor-stop-pulse="true"\]::before,\s*\[data-yulor-send-launch\]::after,\s*\[data-yulor-queue-row\]::after\s*\{\s*opacity:\s*0\s*!important;/);
        expect(css).toContain('rgba(255, 255, 255, 0.055)');
        expect(css).toContain('rgba(17, 24, 39, 0.042)');
        expect(css).not.toMatch(/data-yulor-queue-row="(steer|promote|queueing)"\]::after \{\s*background: linear-gradient\(90deg, transparent 0%, rgba\((56, 189, 248|99, 102, 241|245, 158, 11)/);
    });

    it('feathers the New Session mist at the sidebar seam in light, html.dark and prefers-color-scheme: dark', () => {
        const css = read('../../theme.css');
        const mask = 'linear-gradient(90deg, transparent 0%, rgba(0, 0, 0, 0.16) 4%, rgba(0, 0, 0, 0.58) 10%, #000 20%, #000 100%)';
        expect(css.split(`mask-image: ${mask}`).length - 1).toBe(4); // -webkit- and standard, base + media block
        expect(css.split('-webkit-mask-image').length - 1).toBe(2);
        expect(css).not.toContain('at 18% 72%');
        expect(css).toContain('at 32% 70%');
        const light = css.slice(css.indexOf('[data-yulor-ambient-mist="true"] {'), css.indexOf('html.dark [data-yulor-ambient-mist'));
        expect(light).toContain('mask-image');
        expect(css.slice(css.indexOf('@media (prefers-color-scheme: dark) {\n    html:not(.light) [data-yulor-ambient-mist'))).toContain('mask-image');
    });

    it('renders scheduled routines with the short routine tag and full localized label for assistive tech instead of unrelated peer mail', async () => {
        let tree: any;
        try {
            await act(async () => {
                tree = create(React.createElement(QueueStrip, makeProps({
                    items: [
                        {
                            key: 'rt-new',
                            preview: '[scheduled routine · Nightly Patrol] This scheduled routine was triggered',
                            copyText: '[scheduled routine · Nightly Patrol]\nThis scheduled routine was triggered\n\n[定时巡检 · Nightly Patrol]\nCheck status',
                            createdAt: 1000,
                            awaitingAgent: false,
                        },
                        {
                            key: 'rt-legacy',
                            preview: '[agent mail from HostA · Antigravity · Unrelated] This is another…',
                            copyText: '[agent mail from HostA · Antigravity · Unrelated]\nThis is another agent.\n\n[定时巡检 · Legacy Check]\nRun check',
                            createdAt: 2000,
                            awaitingAgent: false,
                        },
                    ],
                })));
            });
            const texts = tree.root.findAllByType('Text').map((n: any) => n.children.join(''));
            expect(texts.filter((text: string) => text === 'lmc.queue.kindShortRoutine')).toHaveLength(2);
            expect(texts).toContain('Nightly Patrol');
            expect(texts).toContain('Legacy Check');
            expect(texts.join(' ')).not.toContain('Unrelated');
            expect(texts.join(' ')).not.toContain('lmc.queue.kindShortAgentMail');
            // The full localized kind stays available to assistive tech.
            const labelled = tree.root.findAll((n: any) => typeof n.props.accessibilityLabel === 'string' && n.props.accessibilityLabel.startsWith('定时巡检'));
            expect(labelled.length).toBeGreaterThanOrEqual(2);
            // Idle routines no longer carry a static alarm icon.
            expect(tree.root.findAllByType('Ionicons').filter((n: any) => n.props.name === 'alarm-outline')).toHaveLength(0);
        } finally {
            await act(async () => tree?.unmount());
        }
    });
});

describe('QueueStrip attachments', () => {
    const image = (id: string, ref: string) => ({ id, ref, name: `${id}.png`, isImage: true, image: { width: 4, height: 4, thumbhash: 'abc' } });
    const withFiles = (attachments: ReturnType<typeof image>[], overrides: Partial<QueueStripProps> = {}) => makeProps({
        items: [{ key: 'k1', preview: '', copyText: '', createdAt: 1000, attachments }],
        ...overrides,
    });
    const hostByTestID = (renderer: ReturnType<typeof create>, testID: string) =>
        renderer.root.findAll((node: any) => typeof node.type === 'string' && node.props.testID === testID);

    it('shows at most three squares, a +N badge, and previews only a decrypted picture', async () => {
        const { openImagePreview } = await import('@/components/ImagePreviewModal');
        let renderer!: ReturnType<typeof create>;
        const files = [image('a', 'ready'), image('b', 'slow'), image('c', 'slow'), image('d', 'slow'), image('e', 'slow')];
        await act(async () => { renderer = create(React.createElement(QueueStrip, withFiles(files))); });

        expect(hostByTestID(renderer, 'queue-thumb-c')).toHaveLength(1);
        expect(hostByTestID(renderer, 'queue-thumb-d')).toHaveLength(0);
        expect(hostByTestID(renderer, 'queue-attachment-more')[0].props.children).toBe('+2');
        // Still decrypting: the thumbhash stands in and a click does nothing.
        await act(async () => { hostByTestID(renderer, 'queue-thumb-b')[0].props.onPress(); });
        expect(openImagePreview).not.toHaveBeenCalled();
        await act(async () => { hostByTestID(renderer, 'queue-thumb-a')[0].props.onPress(); });
        expect(openImagePreview).toHaveBeenCalledWith('data:image/png;base64,AA==', 'a.png');
        renderer.unmount();
    });

    it('saves an emptied prompt only when files travel with it', async () => {
        for (const [attachments, saves] of [[[image('a', 'ready')], true], [[], false]] as const) {
            const onSaveEdit = vi.fn(async () => true);
            const props = withFiles([...attachments], { onHoldEdit: vi.fn(async () => true), onSaveEdit, onCancelEdit: vi.fn(async () => {}) });
            let renderer!: ReturnType<typeof create>;
            await act(async () => { renderer = create(React.createElement(QueueStrip, props)); });
            await act(async () => { hostByTestID(renderer, 'queue-edit-button-k1')[0].props.onPress(); });
            expect(hostByTestID(renderer, 'queue-edit-attachments-k1')).toHaveLength(saves ? 1 : 0);
            const save = hostByTestID(renderer, 'queue-save-button-k1')[0];
            expect(save.props.disabled).toBe(!saves);
            await act(async () => { save.props.onPress(); });
            if (saves) expect(onSaveEdit).toHaveBeenCalledWith('k1', '');
            else expect(onSaveEdit).not.toHaveBeenCalled();
            renderer.unmount();
        }
    });

    it('promotes the first ready queued item on unmodified Enter when composer is empty and shows Enter hint badge', async () => {
        const items = [
            { key: 'k0', preview: 'busy', copyText: 'busy', createdAt: 1, awaitingAgent: true },
            { key: 'k1', preview: 'first ready', copyText: 'first ready', createdAt: 2 },
            { key: 'k2', preview: 'second ready', copyText: 'second ready', createdAt: 3 },
        ];
        const baseCtx = { isWeb: true, menuOpen: false, hasPrediction: false, text: '', hasStructuredExtras: false, items };
        expect(shouldPromoteQueueOnEnter({ key: 'Enter' }, baseCtx)?.key).toBe('k1');
        expect(shouldPromoteQueueOnEnter({ key: 'Enter', shiftKey: true }, baseCtx)).toBeNull();
        expect(shouldPromoteQueueOnEnter({ key: 'Enter', altKey: true }, baseCtx)).toBeNull();
        expect(shouldPromoteQueueOnEnter({ key: 'Enter', ctrlKey: true }, baseCtx)).toBeNull();
        expect(shouldPromoteQueueOnEnter({ key: 'Enter' }, { ...baseCtx, text: 'hello' })).toBeNull();
        expect(shouldPromoteQueueOnEnter({ key: 'Enter' }, { ...baseCtx, hasStructuredExtras: true })).toBeNull();
        expect(shouldPromoteQueueOnEnter({ key: 'Enter' }, { ...baseCtx, hasPrediction: true })).toBeNull();
        expect(shouldPromoteQueueOnEnter({ key: 'Enter' }, { ...baseCtx, menuOpen: true })).toBeNull();

        let renderer!: ReturnType<typeof create>;
        let resolvePromote!: (v: boolean) => void;
        const onPromote = vi.fn(() => new Promise<boolean>((r) => { resolvePromote = r; }));
        const stripRef = React.createRef<any>();
        await act(async () => {
            renderer = create(React.createElement(QueueStrip, { ...makeProps({ items, onPromote, promoteShortcutActive: true }), ref: stripRef } as any));
        });
        const btn1 = hostByTestID(renderer, 'queue-promote-button-k1')[0];
        const btn2 = hostByTestID(renderer, 'queue-promote-button-k2')[0];
        expect(String(btn1.findByType('Text').props.children)).toContain('↵');
        expect(String(btn2.findByType('Text').props.children)).not.toContain('↵');

        // Imperative promoteFirstReady shares the exact same row action lock as button clicks
        // and never skips over a locked first item to accidentally promote the second item.
        await act(async () => {
            expect(stripRef.current.promoteFirstReady()).toBe(true);
            expect(stripRef.current.promoteFirstReady()).toBe(false);
            expect(onPromote).toHaveBeenCalledTimes(1);
            expect(onPromote).toHaveBeenCalledWith('k1');
        });
        await act(async () => { resolvePromote(true); });
        renderer.unmount();
    });
});
