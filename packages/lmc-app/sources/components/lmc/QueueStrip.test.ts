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

        // Idle: visible label, no overlay, no accent bar.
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

        // The quiet accent is an absolute 2px bar, so it cannot move row content.
        expect(flat(root().findByProps({ testID: 'queue-accent-k1' }).props.style)).toMatchObject({ position: 'absolute', left: 0, top: 5, bottom: 5, width: 2 });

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

    it('numbers rows, links them with a rail only in batch mode, and counts entries from other sessions in the header', async () => {
        const items = [
            { key: 'a', preview: 'My own prompt', copyText: 'My own prompt', createdAt: 1, awaitingAgent: false },
            { key: 'b', preview: '[from your worker · MacMini · Claude · 【编码】Yulor] reporting', copyText: '[from your worker · MacMini · Claude · 【编码】Yulor] reporting', createdAt: 2, awaitingAgent: false },
            { key: 'c', preview: '[agent mail from Box · Codex · 【总控】Box] hello', copyText: '[agent mail from Box · Codex · 【总控】Box] hello', createdAt: 3, awaitingAgent: false },
        ];
        await act(async () => {
            renderer = create(React.createElement(QueueStrip, makeProps({ items, mode: 'batch' })));
        });
        const root = renderer!.root;
        expect(root.findAllByProps({ testID: 'queue-seq-a' })[0]!.findAllByType('Text')[0]!.props.children).toBe(1);
        expect(root.findAllByProps({ testID: 'queue-seq-c' })[0]!.findAllByType('Text')[0]!.props.children).toBe(3);
        expect(root.findAllByProps({ testID: 'queue-rail-a' }).length).toBeGreaterThan(0);
        expect(root.findAllByProps({ testID: 'queue-rail-c' })).toHaveLength(0);
        expect(root.findAllByProps({ testID: 'queue-header-count' })[0]!.props.children).toBe('lmc.queue.headerCount · lmc.queue.headerFromOthers');

        // Source treatment: worker report gets kind label, duty pill and short title, no raw header.
        const texts = root.findAllByType('Text').map((n: any) => [].concat(n.props.children).join(''));
        expect(texts).toContain('lmc.queue.kindWorkerReport');
        expect(texts).toContain('编码');
        expect(texts).toContain('Yulor');
        expect(texts.join(' ')).not.toContain('[from your worker');
        expect(root.findAllByProps({ testID: 'queue-duty-b' }).length).toBeGreaterThan(0);
        const tileIcon = (key: string) => root.findAllByProps({ testID: `queue-tile-${key}` })[0]!.findAllByType('Ionicons')[0]!.props.name;
        expect(tileIcon('a')).toBe('time-outline');
        expect(tileIcon('b')).toBe('arrow-up');
        expect(tileIcon('c')).toBe('mail-unread-outline');
        // Restrained palette: neutral monochrome rows, transparent icon slot, 6px dot only for non-human rows.
        expect(flat(root.findAllByProps({ testID: 'queue-tile-b' })[0]!.props.style)).toMatchObject({ width: 22, height: 22, backgroundColor: 'transparent' });
        expect(flat(root.findAllByProps({ testID: 'queue-dot-b' })[0]!.props.style)).toMatchObject({ width: 6, height: 6, borderRadius: 999 });
        expect(root.findAllByProps({ testID: 'queue-dot-a' })).toHaveLength(0);
        expect(flat(root.findAllByProps({ testID: 'queue-row-b' })[0]!.props.style).backgroundColor).not.toContain('0,96,240');

        await act(async () => {
            renderer!.update(React.createElement(QueueStrip, makeProps({ items, mode: 'sequential' })));
        });
        expect(renderer!.root.findAllByProps({ testID: 'queue-rail-a' })).toHaveLength(0);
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

    it('renders scheduled routines with alarm icon and localized routine label instead of unrelated peer mail', async () => {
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
            expect(texts.filter((text: string) => text === '定时巡检')).toHaveLength(2);
            expect(texts).toContain('Nightly Patrol');
            expect(texts).toContain('Legacy Check');
            expect(texts.join(' ')).not.toContain('Unrelated');
            expect(texts.join(' ')).not.toContain('lmc.queue.kindAgentMail');
            const alarmIcons = tree.root.findAllByType('Ionicons').filter((n: any) => n.props.name === 'alarm-outline');
            expect(alarmIcons).toHaveLength(2);
        } finally {
            await act(async () => tree?.unmount());
        }
    });
});
