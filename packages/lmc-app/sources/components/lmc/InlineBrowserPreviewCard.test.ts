import * as React from 'react';
// @ts-expect-error react-test-renderer has no declarations in this workspace.
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ zh: true, windowWidth: 1280, frame: vi.fn(), preview: vi.fn(), openPane: vi.fn(), openDialog: vi.fn(), openDetail: vi.fn(), push: vi.fn(), sessions: {} as Record<string, any> }));
vi.mock('react-native', () => ({ View: 'View', Image: 'Image', Dimensions: { get: () => ({ width: mocks.windowWidth, height: 800 }) }, Platform: { OS: 'web', select: (o: any) => o.web ?? o.default }, AppState: { addEventListener: () => ({ remove() {} }) } }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: { text: '#111111', textSecondary: '#666666', surface: '#FFFFFF', divider: '#EEEEEE', textLink: '#0060F0' } } }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('expo-router', () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/ImagePreviewModal', () => ({ openImagePreview: mocks.preview }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'x', isChineseLanguage: () => mocks.zh }));
vi.mock('@/sync/storage', () => ({ storage: (select: any) => select({ sessions: mocks.sessions }) }));
vi.mock('@/sync/workspaceFeatures', () => ({ fetchBrowserHandoffFrame: mocks.frame }));
vi.mock('./elevation', () => ({ lmcElevation: () => ({}), lmcSurfaceBorder: () => ({}) }));
vi.mock('./SessionStatusRing', () => ({ SessionStatusRing: 'Ring' }));
vi.mock('./SmoothCollapsible', () => ({ SmoothChevron: 'Chevron', SmoothCollapsible: ({ expanded, children }: any) => (expanded ? children : null) }));
vi.mock('./toolOverlayStore', () => ({ openToolDetail: mocks.openDetail }));
vi.mock('./RemoteBrowserPane', () => ({ openRemoteBrowserDialog: mocks.openDialog }));
vi.mock('./workspaceBusStore', () => ({ useWorkspaceBus: { getState: () => ({ openBrowserPane: mocks.openPane }) } }));
vi.mock('./YulorIcon', () => ({ YulorIcon: 'YulorIcon' }));

import { buildBrowserRunIndex, type BrowserActivityRun } from '@/utils/lmc/browserToolRuns';
import { BrowserRunIndexProvider, InlineBrowserPreviewCard, clearBrowserFrameCache, useBrowserRun } from './InlineBrowserPreviewCard';

const h = React.createElement as any;
const PNG = `iVBORw0KGgo${'A'.repeat(20)}`;
const webp = (letter: string) => `UklGR${letter.repeat(16)}`;
const step = (id: string, name: string, input: object = {}, tool: object = {}) => ({ kind: 'tool-call', id, localId: null, createdAt: 1, children: [], tool: { name, input, state: 'completed', createdAt: 1, startedAt: 1, completedAt: 1, description: null, ...tool } }) as any;
const runOf = (...oldestFirst: any[]): BrowserActivityRun => [...buildBrowserRunIndex([...oldestFirst].reverse()).byAnchorId.values()][0];
const open = (over = {}) => step('a', 'mcp__yulor-browser__new_page', { url: 'https://example.com/x' }, over);

describe('InlineBrowserPreviewCard', () => {
    const mounted: any[] = [];
    const render = async (run: BrowserActivityRun, live = false, sessionId = 's') => { let tree: any; await act(async () => { tree = create(h(InlineBrowserPreviewCard, { run, live, sessionId })); }); mounted.push(tree); return tree; };
    const update = (tree: any, run: BrowserActivityRun, live: boolean) => act(async () => { tree.update(h(InlineBrowserPreviewCard, { run, live, sessionId: 's' })); });
    const get = (tree: any, id: string) => tree.root.findAll((node: any) => node.props.testID === id && typeof node.type === 'string')[0];
    const words = (node: any): string => (node?.children ?? []).map((child: any) => (typeof child === 'string' ? child : words(child))).join('');
    const press = (tree: any, id: string) => act(async () => { get(tree, id).props.onPress(); });
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const page = { visibilityState: 'visible', listeners: new Set<() => void>(), addEventListener(_: string, run: () => void) { this.listeners.add(run); }, removeEventListener(_: string, run: () => void) { this.listeners.delete(run); } };

    beforeEach(() => {
        vi.useFakeTimers();
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        page.visibilityState = 'visible';
        vi.stubGlobal('document', page);
        clearBrowserFrameCache();
        Object.assign(mocks, { zh: true, windowWidth: 1280, sessions: {} });
        for (const mock of [mocks.frame, mocks.preview, mocks.openPane, mocks.openDialog, mocks.openDetail, mocks.push]) mock.mockReset();
        mocks.openDetail.mockReturnValue(true);
        mocks.frame.mockResolvedValue({ ok: true, frameHash: 'h1', imageBase64: webp('A'), mimeType: 'image/webp', url: 'https://example.com/x?token=1', title: 'Example' });
    });
    afterEach(async () => { await act(async () => { mounted.splice(0).forEach((tree) => tree.unmount()); }); vi.useRealTimers(); vi.unstubAllGlobals(); });

    it('is one compact line, without any placeholder box, until there is a picture', async () => {
        const live = await render(runOf(open({ state: 'running' })), true);
        expect(words(get(live, 'browser-card-title'))).toBe('正在打开 example.com');
        expect(get(live, 'browser-card-compact')).toBeDefined();
        // The pill hugs its text: it may shrink for narrow screens but never stretches across the row.
        const pill = get(live, 'browser-card-steps-toggle').props.style({ pressed: false });
        expect(pill).toMatchObject({ flexShrink: 1, minWidth: 0 });
        expect(pill.flex).toBeUndefined();
        expect(pill.flexGrow).toBeUndefined();
        for (const id of ['browser-card-preview', 'browser-card-placeholder', 'browser-card-viewport', 'browser-card-address']) expect(get(live, id)).toBeUndefined();
        expect(words(get(live, 'browser-card-open'))).toBe('打开浏览器');
        expect(live.root.findAllByType('Ring').length).toBeGreaterThan(0);
        const done = await render(runOf(open(), step('b', 'mcp__yulor-browser__click')));
        expect(words(get(done, 'browser-card-title'))).toBe('点击页面元素');
        expect(words(get(done, 'browser-card-host'))).toBe('example.com');
        expect(get(done, 'browser-card-steps-toggle').props.accessibilityLabel).toContain('此前进展 · 2 步');
        // Once it is over there is nothing to take over, so the line has no button.
        expect(get(done, 'browser-card-open')).toBeUndefined();
        expect(done.root.findAllByType('Ring')).toHaveLength(0);
        // A call that never reported back does not look busy forever.
        expect(words(get(await render(runOf(open({ state: 'running' }))), 'browser-card-title'))).toContain('未返回结果');
    });

    it('says which browser is in use once there is a picture', async () => {
        const shot = { content: [{ type: 'image', data: PNG, mimeType: 'image/png' }] };
        const tree = await render(runOf(open(), step('b', 'mcp__yulor-browser__take_screenshot', {}, { result: shot })));
        expect(words(get(tree, 'browser-card-subtitle'))).toBe('已使用 Yulor 浏览器 · 2 步');
        expect(get(tree, 'browser-card').props.style.maxWidth).toBe(280);
        expect(get(tree, 'browser-card-preview').props.style).toMatchObject({ padding: 8, gap: 6 });
        expect(get(tree, 'browser-card-compact')).toBeUndefined();
    });

    it('turns into the preview when the first frame arrives', async () => {
        const tree = await render(runOf(open()), true);
        expect(get(tree, 'browser-card-compact')).toBeDefined();
        await wait(0);
        expect(get(tree, 'browser-card-compact')).toBeUndefined();
        expect(get(tree, 'browser-card-image')).toBeDefined();
    });

    it('follows the browser calmly and stops with the run', async () => {
        const run = runOf(open());
        const tree = await render(run, true);
        await wait(0);
        expect(mocks.frame.mock.calls).toEqual([['s', { format: 'webp', quality: 52 }]]);
        expect(get(tree, 'browser-card-image').props.source.uri).toBe(`data:image/webp;base64,${webp('A')}`);
        expect(words(get(tree, 'browser-card-address'))).toBe('example.com · Example');
        mocks.frame.mockResolvedValue({ ok: true, unchanged: true, frameHash: 'h1' });
        await wait(1499);
        expect(mocks.frame).toHaveBeenCalledTimes(1);
        await wait(1);
        expect(mocks.frame.mock.calls[1]).toEqual(['s', { format: 'webp', quality: 52, ifNoneMatch: 'h1' }]);
        await update(tree, run, false);
        await wait(20_000);
        expect(mocks.frame).toHaveBeenCalledTimes(2);
        // The last picture stays, also for a card that is mounted again.
        expect(get(tree, 'browser-card-image')).toBeDefined();
        expect(get(await render(run), 'browser-card-image')).toBeDefined();
        expect(get(await render(run, false, 'another'), 'browser-card-image')).toBeUndefined();
    });

    it('asks for nothing while the page is hidden, after unmounting, or without a live run', async () => {
        const tree = await render(runOf(open()), true);
        await wait(0);
        await act(async () => { page.visibilityState = 'hidden'; page.listeners.forEach((run) => run()); });
        await wait(10_000);
        expect(mocks.frame).toHaveBeenCalledTimes(1);
        await act(async () => { page.visibilityState = 'visible'; page.listeners.forEach((run) => run()); });
        await wait(0);
        expect(mocks.frame).toHaveBeenCalledTimes(2);
        await act(async () => tree.unmount());
        mounted.splice(0);
        await render(runOf(open()));
        await wait(10_000);
        expect(mocks.frame).toHaveBeenCalledTimes(2);
    });

    it('slows down when no picture can be had, and ignores unsafe ones', async () => {
        mocks.frame.mockResolvedValue({ ok: false, error: 'older host' });
        const tree = await render(runOf(open({ state: 'running' })), true);
        await wait(0);
        // The first call is still starting the browser.
        expect(mocks.frame).toHaveBeenCalledTimes(0);
        await wait(1500 + 3000 + 6000 + 12_000);
        expect(mocks.frame).toHaveBeenCalledTimes(4);
        mocks.frame.mockResolvedValue({ ok: true, imageBase64: btoa('<svg/>'), mimeType: 'image/svg+xml' });
        await wait(12_000);
        expect(get(tree, 'browser-card-image')).toBeUndefined();
        expect(get(tree, 'browser-card-compact')).toBeDefined();
    });

    it('shows a screenshot from the transcript, and enlarges it', async () => {
        const tree = await render(runOf(open(), step('b', 'mcp__chrome-bridge__browser_cdp', {}, { result: { content: [{ type: 'image', data: PNG, mimeType: 'image/png' }] } })));
        await press(tree, 'browser-card-viewport');
        expect(mocks.preview).toHaveBeenCalledWith(`data:image/png;base64,${PNG}`, 'example.com');
        expect(mocks.openPane).not.toHaveBeenCalled();
    });

    it('opens the browser from the button', async () => {
        const tree = await render(runOf(open({ state: 'running' })), true);
        await press(tree, 'browser-card-open');
        expect(mocks.openPane.mock.calls).toEqual([['s']]);
        const waiting = await render(runOf(open(), step('b', 'mcp__lmc__request_browser_handoff', {}, { state: 'running' })), true);
        expect(words(get(waiting, 'browser-card-open'))).toBe('接管浏览器');

        // Narrow/mobile viewports open the remote browser modal instead of a hidden desktop split pane.
        mocks.windowWidth = 390;
        await press(tree, 'browser-card-open');
        await Promise.resolve();
        expect(mocks.openDialog).toHaveBeenCalledWith('s');
    });

    it('captures immediately once a fast run completes and resets frame when recycled across runs', async () => {
        const runningRun = runOf(open({ state: 'running' }));
        const doneRun = runOf(open({ state: 'completed' }));
        const tree = await render(runningRun, true);
        await wait(500);
        // Still waiting during the first 1.5s startup grace period.
        expect(mocks.frame).toHaveBeenCalledTimes(0);
        // Turn completes quickly before 1.5s elapsed: grabs one final snapshot.
        await update(tree, doneRun, false);
        await wait(0);
        expect(mocks.frame).toHaveBeenCalledTimes(1);
        expect(get(tree, 'browser-card-image')).toBeDefined();

        // Recycling the same instance to another session/run without cached frames clears the old screenshot.
        await act(async () => { tree.update(h(InlineBrowserPreviewCard, { run: doneRun, live: false, sessionId: 'other-session' })); });
        expect(get(tree, 'browser-card-image')).toBeUndefined();
    });

    it('offers neither picture nor control of what the viewer may not reach', async () => {
        mocks.sessions = { s: { shared: true, accessActions: ['read'] } };
        const shared = await render(runOf(open()), true);
        const chrome = await render(runOf(step('a', 'mcp__chrome-bridge__browser_open', { url: 'https://example.com' })), true, 'own');
        await wait(5000);
        expect(mocks.frame).not.toHaveBeenCalled();
        for (const tree of [shared, chrome]) {
            expect(get(tree, 'browser-card-open')).toBeUndefined();
            expect(get(tree, 'browser-card-viewport')).toBeUndefined();
            expect(get(tree, 'browser-card-compact')).toBeDefined();
        }
    });

    it('lists the steps in order and leads to their details', async () => {
        mocks.zh = false;
        const tree = await render(runOf(open(), step('b', 'mcp__yulor-browser__click', {}, { state: 'error' })));
        expect(get(tree, 'browser-card-steps')).toBeUndefined();
        await press(tree, 'browser-card-steps-toggle');
        expect(['a', 'b'].map((id) => words(get(tree, `browser-card-step-${id}`)))).toEqual(['Opened example.com', 'Clicking on the page failed']);
        await press(tree, 'browser-card-step-b');
        expect(mocks.openDetail).toHaveBeenCalledWith('b');
        expect(mocks.push).not.toHaveBeenCalled();
        mocks.openDetail.mockReturnValue(false);
        await press(tree, 'browser-card-step-a');
        expect(mocks.push).toHaveBeenCalledWith('/session/s/message/a');
    });

    it('is live between two calls, but not once the agent has moved on', async () => {
        const live = (messages: any[], turnRunning: boolean) => {
            let seen: boolean | undefined;
            const Probe = () => { seen = useBrowserRun('a')?.live; return null; };
            act(() => { create(h(BrowserRunIndexProvider, { value: { index: buildBrowserRunIndex([...messages].reverse()), turnRunning } }, h(Probe))); });
            return seen;
        };
        const bash = step('x', 'Bash');
        expect([live([open()], true), live([open()], false), live([open(), bash], true), live([open({ state: 'running' }), bash], true), live([bash], true)]).toEqual([true, false, false, true, undefined]);
        // A later browser call of the same turn brings the same card back to life.
        expect(live([open(), bash, step('c', 'mcp__yulor-browser__click')], true)).toBe(true);
    });
});
