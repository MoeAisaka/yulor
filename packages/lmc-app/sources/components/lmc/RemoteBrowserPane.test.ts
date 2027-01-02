import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
    width: 390,
    session: { shared: false } as any,
    sendMessage: vi.fn(),
    toast: vi.fn(),
    sendInput: vi.fn(async () => ({ ok: true })),
    frame: { ok: false, error: 'no-frame' } as any,
    privacySeen: true,
    setPrivacySeen: vi.fn(),
}));

vi.mock('react-native', () => ({
    Platform: { OS: 'ios', select: (o: any) => o.ios ?? o.default },
    useWindowDimensions: () => ({ width: mocks.width, height: 800 }),
    View: 'View',
    Image: 'Image',
    ScrollView: 'ScrollView',
    TextInput: 'TextInput',
    ActivityIndicator: 'ActivityIndicator',
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: new Proxy({}, { get: () => '#000' }),
        },
    }),
}));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('@/sync/storage', () => ({
    useSession: () => mocks.session,
    useLocalSettingMutable: () => [mocks.privacySeen, mocks.setPrivacySeen],
}));
vi.mock('@/sync/workspaceFeatures', () => ({
    closeBrowserHandoff: vi.fn(async () => ({ ok: true })),
    completeBrowserHandoff: vi.fn(async () => ({ ok: true })),
    fetchBrowserHandoffFrame: vi.fn(async () => mocks.frame),
    inspectBrowserHandoffElement: vi.fn(async () => ({
        ok: true, element: { selector: 'button', tagName: 'button', rect: { width: 40, height: 20 } },
    })),
    sendBrowserHandoffInput: mocks.sendInput,
    startBrowserHandoff: vi.fn(async () => (mocks.frame.ok ? mocks.frame : { ok: false, error: 'no-start' })),
}));
vi.mock('@/sync/sync', () => ({ sync: { sendMessage: mocks.sendMessage } }));
vi.mock('./workspaceBusStore', () => ({ useWorkspaceBus: Object.assign(() => undefined, { getState: () => ({}) }) }));
vi.mock('./browserDesignMode', () => ({
    computeOverlayRectPercent: () => ({ leftPct: 5, topPct: 5, widthPct: 10, heightPct: 10 }),
    extractStyleSummaryChips: () => [],
    formatDesignModePrompt: () => '',
}));
vi.mock('./lmcColors', () => ({ lmcColors: () => new Proxy({}, { get: () => '#000' }), withAlpha: () => '#000' }));
vi.mock('./Toast', () => ({ showToast: mocks.toast }));
vi.mock('@/modal', () => ({ Modal: { show: vi.fn(), alert: vi.fn() } }));
vi.mock('./UtilityDialog', () => ({ UtilityDialog: 'UtilityDialog' }));

import { RemoteBrowserPane } from './RemoteBrowserPane';

function findByTestId(root: any, testID: string) {
    return root.findAll((n: any) => n.props?.testID === testID && typeof n.type === 'string');
}

async function mount() {
    let tree: any;
    await act(async () => {
        tree = create(React.createElement(RemoteBrowserPane, { sessionId: 's1' }));
        await Promise.resolve();
    });
    return tree;
}

describe('RemoteBrowserPane compact page scroll buttons', () => {
    beforeEach(() => {
        mocks.width = 390;
        mocks.session = { shared: false };
        mocks.sendInput.mockClear();
    });
    afterEach(() => vi.clearAllMocks());

    it('renders ▲/▼ page scroll buttons in the compact toolbar and sends wheel input', async () => {
        const tree = await mount();
        const up = findByTestId(tree.root, 'remote-browser-scroll-up');
        const down = findByTestId(tree.root, 'remote-browser-scroll-down');
        expect(up).toHaveLength(1);
        expect(down).toHaveLength(1);

        await act(async () => { up[0].props.onPress(); await Promise.resolve(); });
        await act(async () => { down[0].props.onPress(); await Promise.resolve(); });
        expect(mocks.sendInput).toHaveBeenNthCalledWith(1, 's1', { type: 'wheel', x: 640, y: 450, deltaX: 0, deltaY: -360 });
        expect(mocks.sendInput).toHaveBeenNthCalledWith(2, 's1', { type: 'wheel', x: 640, y: 450, deltaX: 0, deltaY: 360 });
        await act(async () => tree.unmount());
    });

    it.each(['rejected', 'cancelled', 'throw'])('keeps the selected element and instruction on send failure (%s)', async failure => {
        mocks.session = { shared: true, accessActions: ['send'] };
        if (failure === 'throw') mocks.sendMessage.mockRejectedValueOnce(new Error('denied'));
        else mocks.sendMessage.mockResolvedValueOnce(failure);
        const tree = await mount();
        const byId = (id: string) => findByTestId(tree.root, 'remote-browser-' + id)[0];
        try {
            await act(async () => { byId('design-mode-toggle').props.onPress(); });
            const canvas = tree.root.find((n: any) => n.type === 'Pressable' && n.props.onLayout && n.props.onPress);
            await act(async () => { canvas.props.onLayout({ nativeEvent: { layout: { width: 320, height: 240 } } }); });
            await act(async () => { canvas.props.onPress({ nativeEvent: { locationX: 20, locationY: 20 } }); });
            await act(async () => { byId('design-instruction').props.onChangeText('Keep this'); });
            await act(async () => { byId('design-send').props.onPress(); });
            expect(mocks.sendMessage).toHaveBeenCalledOnce();
            expect(byId('design-instruction').props.value).toBe('Keep this');
            expect(byId('design-send').props.disabled).toBeFalsy();
            expect(mocks.toast).not.toHaveBeenCalledWith('lmc.workspace.browserDesignModeSentToast', 'info');
        } finally { await act(async () => tree.unmount()); }
    });

    it('omits the scroll buttons on a wide toolbar', async () => {
        mocks.width = 900;
        const tree = await mount();
        expect(findByTestId(tree.root, 'remote-browser-scroll-up')).toHaveLength(0);
        expect(findByTestId(tree.root, 'remote-browser-scroll-down')).toHaveLength(0);
        await act(async () => tree.unmount());
    });

    it('disables the scroll buttons for read-only shared viewers', async () => {
        mocks.session = { shared: true, accessActions: ['read'] };
        const tree = await mount();
        const up = findByTestId(tree.root, 'remote-browser-scroll-up')[0];
        expect(up.props.disabled).toBe(true);
        await act(async () => tree.unmount());
    });
});

describe('RemoteBrowserPane tab strip', () => {
    beforeEach(() => {
        mocks.width = 900;
        mocks.session = { shared: false };
        mocks.frame = { ok: true, tabs: [{ id: 'a', title: 'Docs', active: true }, { id: 'b', title: 'Login', active: false }] };
    });
    afterEach(() => { mocks.frame = { ok: false, error: 'no-frame' }; vi.clearAllMocks(); });

    it('names and enlarges the small close and new-tab buttons', async () => {
        const tree = await mount();
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        const buttons = [
            ...findByTestId(tree.root, 'remote-browser-close-tab-a'),
            ...findByTestId(tree.root, 'remote-browser-close-tab-b'),
            ...findByTestId(tree.root, 'remote-browser-new-tab'),
        ];
        expect(buttons).toHaveLength(3);
        for (const button of buttons) {
            // Neighbours sit 4px apart, so neither side may reach past the middle of that gap.
            expect(Math.max(button.props.hitSlop.left, button.props.hitSlop.right)).toBeLessThanOrEqual(2);
            expect(button.props.accessibilityLabel).toBeTruthy();
            const { height } = button.props.style;
            expect(height + button.props.hitSlop.top + button.props.hitSlop.bottom).toBeGreaterThanOrEqual(44);
            expect(button.props.dataSet).toEqual({ yulorHit: 'row' });
        }
        await act(async () => { buttons[1].props.onPress(); await Promise.resolve(); });
        expect(mocks.sendInput).toHaveBeenCalledWith('s1', { type: 'closeTab', targetId: 'b' });
        await act(async () => tree.unmount());
    });
});

describe('RemoteBrowserPane privacy note and chrome', () => {
    beforeEach(() => {
        mocks.width = 900;
        mocks.session = { shared: false };
        mocks.privacySeen = true;
    });
    afterEach(() => { mocks.frame = { ok: false, error: 'no-frame' }; vi.clearAllMocks(); });

    const bar = (tree: any) => findByTestId(tree.root, 'remote-browser-info-bar');
    const toggle = (tree: any) => findByTestId(tree.root, 'remote-browser-privacy-toggle')[0];

    it('explains itself on first use, then stays behind the shield', async () => {
        mocks.privacySeen = false;
        const first = await mount();
        expect(bar(first)).toHaveLength(1);
        expect(mocks.setPrivacySeen).toHaveBeenCalledWith(true);
        await act(async () => { toggle(first).props.onPress(); });
        expect(bar(first)).toHaveLength(0);
        await act(async () => first.unmount());

        mocks.privacySeen = true;
        const later = await mount();
        expect(bar(later)).toHaveLength(0);
        expect(toggle(later).props.accessibilityState.expanded).toBe(false);
        await act(async () => { toggle(later).props.onPress(); });
        expect(bar(later)).toHaveLength(1);
        await act(async () => later.unmount());
    });

    it('always shows the note while the agent waits for a person, with the reason', async () => {
        mocks.session = { shared: false, metadata: { activeBrowserHandoff: { status: 'awaiting_handoff', reason: 'Sign in' } } };
        const tree = await mount();
        const text = () => bar(tree)[0].findAll((n: any) => n.type === 'Text').map((n: any) => n.props.children).join('');
        expect(text()).toContain('Sign in');
        expect(text()).toContain('lmc.workspace.browserPrivacyHint');
        // It cannot be put away while someone is about to type a password.
        await act(async () => { toggle(tree).props.onPress(); toggle(tree).props.onPress(); });
        expect(bar(tree)).toHaveLength(1);
        await act(async () => tree.unmount());
    });

    it('drops the tab strip for a single page but keeps the new-tab button', async () => {
        mocks.frame = { ok: true, tabs: [{ id: 'a', title: 'Docs', active: true }] };
        const tree = await mount();
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(tree.root.findAll((n: any) => n.props?.accessibilityRole === 'tab' && typeof n.type === 'string')).toHaveLength(0);
        expect(findByTestId(tree.root, 'remote-browser-new-tab')).toHaveLength(1);
        await act(async () => tree.unmount());
    });
});
