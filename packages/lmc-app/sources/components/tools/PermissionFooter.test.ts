import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => {
    class Value {
        constructor(public v: number) {}
        setValue() {}
        stopAnimation() {}
        interpolate() { return 0.3; }
    }
    const anim = { start: () => {}, stop: () => {} };
    return {
        Animated: { Value, View: 'Animated.View', loop: () => anim, sequence: () => anim, timing: () => anim },
        Easing: { inOut: () => () => 0, quad: () => 0 },
        ScrollView: 'ScrollView',
        TextInput: 'TextInput',
        View: 'View',
        Platform: { OS: 'web', select: (spec: Record<string, unknown>) => spec.web ?? spec.default },
        StyleSheet: { create: (s: any) => s, absoluteFillObject: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 } },
        useWindowDimensions: () => ({ width: 390, height: 844 }),
    };
});
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionTouchableOpacity: 'Touchable' }));
const ops = vi.hoisted(() => ({ sessionAllow: vi.fn(async () => {}), sessionDeny: vi.fn(async () => {}), sessionSetAgentModes: vi.fn() }));
vi.mock('@/sync/ops', () => ops);
const access = vi.hoisted(() => ({ session: { shared: false } as any }));
vi.mock('@/sync/storage', () => ({ useSession: () => access.session, storage: {} }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: { dark: false, colors: { text: '#111', textSecondary: '#666', surface: '#fff', surfaceHigh: '#f4f4f4', divider: '#e5e5e5', textLink: '#E0457B' } } }),
}));
vi.mock('@/utils/responsive', () => ({ useIsTablet: () => false }));
vi.mock('@/sync/personalization', () => ({ accentColors: { blue: { light: '#0060F0', dark: '#6DA8FF' } } }));
vi.mock('@/text', () => ({ t: (key: string) => key }));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
import { PermissionFooter } from './PermissionFooter';

const flat = (style: any): Record<string, any> => (Array.isArray(style) ? Object.assign({}, ...style.flat(Infinity).filter(Boolean)) : style ?? {});

function render(props: Partial<React.ComponentProps<typeof PermissionFooter>> = {}) {
    let tree: any;
    act(() => {
        tree = create(React.createElement(PermissionFooter, {
            permission: { id: 'p1', status: 'pending' },
            sessionId: 's1',
            toolName: 'Bash',
            toolInput: { command: 'ls' },
            ...props,
        } as any));
    });
    return tree;
}
const host = (tree: any, testID: string) => tree.root.find((node: any) => node.type === 'Touchable' && node.props.testID === testID);
const press = async (tree: any, testID: string) => { await act(async () => { await tree.root.findByProps({ testID }).props.onPress(); }); };

describe('PermissionFooter', () => {
    beforeEach(() => { access.session = { shared: false }; ops.sessionAllow.mockClear(); ops.sessionDeny.mockClear(); ops.sessionSetAgentModes.mockClear(); });

    it('denies in one tap without a note (backward compatible call)', async () => {
        const tree = render();
        await press(tree, 'permission-deny');
        expect(ops.sessionDeny).toHaveBeenCalledWith('s1', 'p1', undefined, undefined, undefined, undefined);
    });

    it('forwards an optional inline note as the deny reason and ignores a collapsed note', async () => {
        const tree = render();
        expect(tree.root.findAllByProps({ testID: 'permission-deny-note' })).toHaveLength(0);
        await press(tree, 'permission-note-toggle');
        const input = tree.root.findAll((node: any) => node.props.testID === 'permission-deny-note' && node.type === 'TextInput')[0];
        act(() => input.props.onChangeText('  use rg instead  '));
        await press(tree, 'permission-deny');
        expect(ops.sessionDeny).toHaveBeenCalledWith('s1', 'p1', undefined, undefined, undefined, 'use rg instead');

        // Collapsing the note hides it and prevents stale hidden text from being sent.
        ops.sessionDeny.mockClear();
        await press(tree, 'permission-note-toggle');
        expect(tree.root.findAllByProps({ testID: 'permission-deny-note' })).toHaveLength(0);
        await press(tree, 'permission-deny');
        expect(ops.sessionDeny).toHaveBeenCalledWith('s1', 'p1', undefined, undefined, undefined, undefined);
    });

    it('keeps the Claude allow flows intact', async () => {
        const tree = render();
        await press(tree, 'permission-allow');
        expect(ops.sessionAllow).toHaveBeenLastCalledWith('s1', 'p1');
        await press(tree, 'permission-allow-tool');
        expect(ops.sessionAllow).toHaveBeenLastCalledWith('s1', 'p1', undefined, ['Bash(ls)']);

        const plan = render({ toolName: 'ExitPlanMode', toolInput: {} });
        await press(plan, 'permission-allow-everything');
        expect(ops.sessionAllow).toHaveBeenLastCalledWith('s1', 'p1', 'bypassPermissions');
        expect(ops.sessionSetAgentModes).toHaveBeenLastCalledWith('s1', { permissionMode: 'bypassPermissions' });
    });

    it('keeps the Codex flows intact and offers no note there', async () => {
        const tree = render({ toolName: 'CodexBash', metadata: { flavor: 'codex' } });
        expect(tree.root.findAllByProps({ testID: 'permission-note-toggle' })).toHaveLength(0);
        await press(tree, 'permission-codex-allow-session');
        expect(ops.sessionAllow).toHaveBeenLastCalledWith('s1', 'p1', undefined, undefined, 'approved_for_session');
        await press(tree, 'permission-codex-abort');
        expect(ops.sessionDeny).toHaveBeenLastCalledWith('s1', 'p1', undefined, undefined, 'abort');
    });

    it('uses opaque 44px buttons with the accent only on the pending primary', () => {
        const tree = render();
        const allow = flat(host(tree, 'permission-allow').props.style);
        const deny = flat(host(tree, 'permission-deny').props.style);
        expect(allow).toMatchObject({ minHeight: 44, backgroundColor: '#E0457B', borderWidth: 1 });
        expect(deny).toMatchObject({ minHeight: 44, backgroundColor: '#fff', borderColor: '#e5e5e5', borderWidth: 1 });
        expect(deny.opacity).toBeUndefined();

        const done = render({ permission: { id: 'p1', status: 'denied' } as any });
        expect(done.root.findAllByProps({ testID: 'permission-note-toggle' })).toHaveLength(0);
        expect(flat(host(done, 'permission-allow').props.style).backgroundColor).toBe('#fff');

        const source = readFileSync(resolve(__dirname, 'PermissionFooter.tsx'), 'utf8');
        expect(source).not.toContain('0.62');
        expect(source).not.toMatch(/#0060F0|#6DA8FF|#2B62CF/i);
        expect(source).not.toMatch(/\p{Extended_Pictographic}/u);
    });

    it('shows a pending reason (e.g. agy autoReview escalation) in a neutral banner above the buttons', () => {
        const tree = render({ permission: { id: 'p1', status: 'pending', reason: '  Writes outside the workspace  ' } as any });
        const banner = tree.root.findAll((node: any) => node.type === 'View' && node.props.testID === 'permission-reason');
        expect(banner).toHaveLength(1);
        const text = banner[0].findAll((node: any) => node.type === 'Text')[0];
        expect(text.props.children).toBe('Writes outside the workspace');
        expect(render({ permission: { id: 'p1', status: 'pending', reason: '   ' } as any }).root.findAll((n: any) => n.props.testID === 'permission-reason')).toHaveLength(0);
        expect(render({ permission: { id: 'p1', status: 'approved', reason: 'done' } as any }).root.findAll((n: any) => n.props.testID === 'permission-reason')).toHaveLength(0);
    });

    it('unlocks a plain yes or no for whoever may approve digital staff tools, in both flavours', async () => {
        const shared = { shared: true, accessActions: ['read'] };
        const has = (tree: any, testID: string) => tree.root.findAllByProps({ testID }).length > 0;
        for (const session of [shared, { ...shared, canApproveTools: false }]) {
            access.session = session;
            const locked = render();
            expect([has(locked, 'permission-allow'), has(locked, 'permission-deny'), JSON.stringify(locked.toJSON()).includes('awaitingApprover')]).toEqual([false, false, true]);
        }
        access.session = { ...shared, canApproveTools: true };
        const tree = render();
        expect(JSON.stringify(tree.toJSON())).not.toContain('awaitingApprover');
        await press(tree, 'permission-allow');
        expect(ops.sessionAllow).toHaveBeenLastCalledWith('s1', 'p1');
        await press(tree, 'permission-deny');
        expect(ops.sessionDeny).toHaveBeenLastCalledWith('s1', 'p1', undefined, undefined, undefined, undefined);
        // The server keeps only the yes or no, so nothing wider is promised.
        expect(['permission-allow-tool', 'permission-note-toggle'].map((id) => has(tree, id))).toEqual([false, false]);
        const codex = render({ toolName: 'CodexBash', metadata: { flavor: 'codex' } });
        expect(['permission-codex-allow', 'permission-codex-allow-session', 'permission-codex-abort'].map((id) => has(codex, id))).toEqual([true, false, true]);
        // The full grant keeps everything it had.
        access.session = { shared: true, accessActions: ['read', 'approve'] };
        expect(has(render(), 'permission-allow-tool')).toBe(true);
    });

    it('promises nothing wider to someone who may configure and decide single tools but lacks the approval right', async () => {
        const has = (tree: any, testID: string) => tree.root.findAllByProps({ testID }).length > 0;
        const wide = ['permission-allow-all-edits', 'permission-allow-everything', 'permission-allow-tool', 'permission-codex-allow-session'];
        access.session = { shared: true, accessActions: ['read', 'configure', 'approve'] };
        const tree = render({ toolName: 'ExitPlanMode', toolInput: {} });
        expect(wide.slice(0, 2).map((id) => has(tree, id))).toEqual([true, true]);

        access.session = { shared: true, accessActions: ['read', 'configure'], canApproveTools: true };
        for (const toolName of ['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'ExitPlanMode', 'exit_plan_mode', 'Bash', 'CodexBash']) {
            const limited = render({ toolName, toolInput: {} });
            expect(wide.filter((id) => has(limited, id))).toEqual([]);
            expect(has(limited, toolName === 'CodexBash' ? 'permission-codex-allow' : 'permission-allow')).toBe(true);
        }
        const edit = render({ toolName: 'Edit', toolInput: {} });
        await press(edit, 'permission-allow');
        expect(ops.sessionAllow.mock.calls).toEqual([['s1', 'p1']]);
        // Every callback that widens is guarded itself, not only its button.
        const source = readFileSync(resolve(__dirname, 'PermissionFooter.tsx'), 'utf8');
        for (const [handler, guard] of [['handleApproveAllEdits', 'canWiden'], ['handleBypassPermissions', 'canWiden'], ['handleApproveForSession', 'hasApproveGrant'], ['handleCodexApproveForSession', 'hasApproveGrant']]) {
            expect(source).toMatch(new RegExp(`const ${handler} = async \\(\\) => \\{\\s+if \\(!${guard} \\|\\|`));
        }
    });
});
