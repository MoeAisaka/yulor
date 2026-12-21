import * as React from 'react';
// @ts-expect-error react-test-renderer has no declarations in this workspace.
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const io = vi.hoisted(() => ({ copy: vi.fn(), toast: vi.fn(), alert: vi.fn(), os: 'web', width: 1000 }));

vi.mock('react-native', () => {
    const ReactLib = require('react');
    const host = (name: string) => ReactLib.forwardRef(({ children, style, ...props }: any, _ref: unknown) =>
        ReactLib.createElement(name, { ...props, style: typeof style === 'function' ? style({ pressed: false }) : style }, children));
    return {
        Animated: { Value: class { interpolate() { return 1; } }, View: host('AnimatedView'), timing: () => ({ start: () => {}, stop: () => {} }) },
        KeyboardAvoidingView: host('KeyboardAvoidingView'), Modal: host('Modal'), Pressable: host('Pressable'), ScrollView: host('ScrollView'), Text: host('RNText'),
        TouchableOpacity: host('TouchableOpacity'), TouchableWithoutFeedback: host('TouchableWithoutFeedback'), View: host('View'),
        Platform: { get OS() { return io.os; }, select: (values: any) => values[io.os] ?? values.default },
        useWindowDimensions: () => ({ width: io.width, height: 800 }),
        StyleSheet: { absoluteFillObject: {}, hairlineWidth: 1, create: (styles: unknown) => styles },
    };
});
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: { text: 'text', textSecondary: 'muted', textLink: 'link', surface: 'surface', divider: 'divider' } } }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('expo-clipboard', () => ({ setStringAsync: io.copy }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({ fontFamily: 'mono' }) } }));
vi.mock('@/hooks/usePersonalizationMotion', () => ({ usePersonalizationMotion: () => 'off' }));
vi.mock('@/sync/personalization', () => ({ motionDuration: () => 0, accentColors: { blue: { light: 'a', dark: 'b' } } }));
vi.mock('@/components/AnimatedOverlay', () => ({ AnimatedBlurBackdrop: 'Backdrop' }));
vi.mock('@/components/lmc/HoverTooltip', () => ({ hideHoverTooltip: () => {}, showHoverTooltip: () => {}, updateHoverTooltipText: () => {} }));
vi.mock('@/components/lmc/Toast', () => ({ showToast: io.toast }));
vi.mock('@/modal', () => ({ Modal: { alert: io.alert } }));
vi.mock('@/text', () => ({ t: (key: string) => key }));

import { BaseModal } from '@/modal/components/BaseModal';
import { FileActionSheet } from './FileActionSheet';
import { InteractionPressable, InteractionTouchableOpacity } from './InteractionPressable';
import { Text } from './StyledText';
import { CompactControlTextContext, InteractiveControlTextContext, ModalSelectableTextContext } from './textLayoutContext';

const h = React.createElement as any;
const text = (id: string, props: object = {}, ...children: unknown[]) => h(Text, { key: id, testID: id, ...props }, ...(children.length ? children : [id]));

let tree: any;
function selectable(element: React.ReactElement): Record<string, unknown> {
    act(() => { tree = create(element); });
    return Object.fromEntries(tree.root.findAll((node: any) => node.type === 'RNText').map((node: any) => [node.props.testID, node.props.selectable]));
}

beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); io.os = 'web'; });
afterEach(() => { act(() => tree?.unmount()); tree = null; vi.useRealTimers(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe('selectable text in popup modals', () => {
    it('is off everywhere outside a modal, unless asked for', () => {
        expect(selectable(h('View', null, text('plain'), text('on', { selectable: true }), h(InteractionPressable, null, text('label')))))
            .toEqual({ plain: false, on: true, label: false });
    });

    it('is on for informational text only, and an explicit value always wins', () => {
        const inside = (Context: any) => (id: string, props: object = {}) => h(Context.Provider, { key: id, value: true }, text(id, props));
        expect(selectable(h(ModalSelectableTextContext.Provider, { value: true },
            text('info'), text('off', { selectable: false }),
            inside(InteractiveControlTextContext)('button'), inside(CompactControlTextContext)('tab'),
            inside(InteractiveControlTextContext)('forced', { selectable: true }),
            text('link', { onPress: () => {} }),
        ))).toEqual({ info: true, off: false, button: false, tab: false, forced: true, link: false });
    });

    it('lets a span follow the text around it, links included', () => {
        expect(selectable(h(ModalSelectableTextContext.Provider, { value: true },
            text('open', {}, text('open-link', { onPress: () => {} })),
            text('locked', { selectable: false }, text('locked-span')),
        ))).toEqual({ open: true, 'open-link': true, locked: false, 'locked-span': false });
    });

    it.each([['the static web panel', 'web', true], ['the animated web panel', 'web', false], ['a native dialog', 'ios', false]])('applies in %s, but not to its buttons', (_name, os, blurBackdrop) => {
        io.os = os;
        expect(selectable(h(BaseModal, { visible: true, blurBackdrop },
            text('message'), h(InteractionPressable, null, text('ok')), h(InteractionTouchableOpacity, null, text('later')), h(InteractionPressable, { accessibilityRole: 'tab' }, text('tab')),
        ))).toEqual({ message: true, ok: false, later: false, tab: false });
    });

    it('is not switched off by a button that renders the dialog', () => {
        expect(selectable(h(InteractionPressable, { accessibilityRole: 'menuitem' }, text('row'), h(BaseModal, { visible: true }, text('message')))))
            .toEqual({ row: false, message: true });
    });
});

describe('FileActionSheet path', () => {
    const PATH = '/workspace/' + 'deeply-nested-directory/'.repeat(12) + 'report.final.md';
    const open = () => selectable(h(FileActionSheet, { name: 'report.final.md', path: PATH, note: 'note', actions: [{ key: 'a', title: 'Save', subtitle: 'here', icon: 'save-outline' }] }));
    const byId = (testID: string) => tree.root.findAll((node: any) => typeof node.type === 'string' && node.props.testID === testID)[0];
    const press = () => act(async () => { byId('file-action-copy-path').props.onPress(); });
    const textOf = (node: any): string => (typeof node === 'string' ? node : node.children.map(textOf).join(''));
    const icon = () => byId('file-action-copy-path').findByType('Ionicons').props.name;

    it('shows the whole path, wrapped and selectable, with name and note', () => {
        open();
        const path = byId('file-action-path');
        expect(path.props).toMatchObject({ selectable: true, style: expect.anything() });
        expect(textOf(path)).toBe(PATH);
        // A break point after each separator but the leading one, and none inside a name.
        expect(path.findAllByType('wbr')).toHaveLength(PATH.split('/').length - 2);
        expect(path.props.numberOfLines).toBeUndefined();
        const style = JSON.stringify(path.props.style);
        // Names stay whole where the line can break elsewhere.
        expect(style).toContain('"overflowWrap":"anywhere"');
        expect(style).not.toContain('break-all');
        expect(style).toContain('"fontFamily":"mono"');
        const texts = tree.root.findAll((node: any) => node.type === 'RNText').map((node: any) => [node.props.children, node.props.selectable]);
        expect(texts).toEqual(expect.arrayContaining([['report.final.md', true], ['note', true], ['Save', false], ['here', false], ['common.cancel', false]]));
    });

    it('sets a file outside the project apart from its path', () => {
        const root = '/workspace/project';
        const sheet = (props: object) => selectable(h(FileActionSheet, { name: 'a.md', path: '/elsewhere/a.md', actions: [], ...props }));
        sheet({ outsideProject: { root } });
        const notice = byId('file-action-outside-project');
        expect(notice.findAll((node: any) => node.type === 'RNText').map((node: any) => [textOf(node), node.props.selectable])).toEqual([
            ['lmc.resources.outsideProject', true], ['lmc.resources.sessionProject', true], [root, true],
        ]);
        expect(JSON.stringify(byId('file-action-project-root').props.style)).toContain('"fontFamily":"mono"');
        // The card holds the path and its copy button, nothing of the notice.
        const card = byId('file-action-path-card');
        expect(card.findAll((node: any) => node.type === 'RNText')).toHaveLength(1);
        expect(card.findAll((node: any) => node.type === 'Pressable' && node.props.testID === 'file-action-copy-path')).toHaveLength(1);
        act(() => tree.unmount());
        sheet({ note: 'plain' });
        expect(byId('file-action-outside-project')).toBeUndefined();
    });

    it('stays inside a phone screen', () => {
        const widths = [1000, 360].map((width) => { io.width = width; open(); return byId('file-action-sheet').props.style.width; });
        io.width = 1000;
        expect(widths).toEqual([460, 336]);
    });

    it('copies the full path with a toast and a brief check mark', async () => {
        vi.useFakeTimers();
        io.copy.mockResolvedValue(true);
        open();
        expect(byId('file-action-copy-path').props.accessibilityLabel).toBe('codeReader.copyPath');
        expect(icon()).toBe('copy-outline');
        await press();
        expect(io.copy).toHaveBeenCalledWith(PATH);
        expect(io.toast.mock.calls).toEqual([['common.copied', 'success']]);
        expect(icon()).toBe('checkmark-outline');
        act(() => { vi.advanceTimersByTime(1_500); });
        expect(icon()).toBe('copy-outline');
    });

    it.each([['refused', () => io.copy.mockResolvedValue(false)], ['failing', () => io.copy.mockRejectedValue(new Error('denied'))]])('reports a %s clipboard with a toast, not a dialog', async (_name, arrange) => {
        arrange();
        open();
        await press();
        expect(io.toast.mock.calls).toEqual([['textSelection.failedToCopy', 'error']]);
        expect(io.alert).not.toHaveBeenCalled();
        expect(icon()).toBe('copy-outline');
    });
});
