// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ theme: { dark: false } as any, update: vi.fn(), confirm: vi.fn(), toast: vi.fn(), batch: vi.fn(), undo: vi.fn(), group: vi.fn(), create: vi.fn(), zip: vi.fn(), ticket: vi.fn(), view: vi.fn(async () => {}), comments: vi.fn(), comment: vi.fn(), uncomment: vi.fn(), copy: vi.fn(async () => {}), open: vi.fn(async () => {}), store: {} as any, listeners: new Set<() => void>() }));
vi.mock('react-native', async () => {
    const R = await import('react');
    const box = ({ children, testID, accessibilityRole, role, accessibilityLabel, style, dataSet, disabled, onPress, pointerEvents, ...rest }: any, ref: any) => R.createElement(onPress ? 'button' : 'div', {
        ref, 'data-testid': testID, role: role ?? accessibilityRole, 'aria-label': accessibilityLabel, 'aria-pressed': rest['aria-pressed'], 'aria-checked': rest['aria-checked'], disabled, onClick: onPress,
        'data-style': JSON.stringify(Object.assign({}, ...[style].flat(9).filter(Boolean))), ...Object.fromEntries(Object.entries(dataSet ?? {}).map(([key, value]) => [`data-${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`, value])),
    }, children);
    const Box = R.forwardRef(box);
    return {
        View: Box, Text: Box, Pressable: Box, ScrollView: Box, Image: () => null, Platform: { OS: 'web' },
        TextInput: ({ testID, value, onChangeText, onBlur, onKeyPress, onSubmitEditing }: any) => R.createElement('textarea', { 'data-testid': testID, value: value ?? '', onChange: (event: any) => onChangeText(event.target.value), onBlur, onKeyDown: (event: any) => { onKeyPress?.(event); if (event.key === 'Enter') onSubmitEditing?.(); } }),
    };
});
vi.mock('react-native-unistyles', async () => {
    const R = await import('react');
    return {
        useUnistyles: () => ({
            theme: R.useSyncExternalStore(
                (listen) => { state.listeners.add(listen); return () => state.listeners.delete(listen); },
                () => state.theme,
            ),
        }),
    };
});
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('@/components/InteractionPressable', async () => ({ InteractionPressable: (await import('react-native')).Pressable }));
vi.mock('@/components/StyledText', async () => ({ Text: (await import('react-native')).Text }));
vi.mock('@/components/ui/BusySlot', () => ({ BusySlot: ({ children }: any) => children }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/text', () => ({ t: (key: string, values?: object) => (values ? `${key}(${Object.values(values).join()})` : key), getDateLocale: () => 'en', getCurrentLanguage: () => 'en', isChineseLanguage: () => false }));
vi.mock('@/modal', () => ({ Modal: { confirm: state.confirm } }));
vi.mock('../../Toast', () => ({ showToast: state.toast }));
vi.mock('./hubActions', async (original) => ({ ...await original<object>(), hubActionFailure: () => 'failed' }));
vi.mock('@/sync/apiFileAssets', () => ({ fileAssetBlob: vi.fn(), getFileAsset: vi.fn() }));
vi.mock('@/utils/lmc/sessionStatusLine', () => ({ formatRelativeShort: () => 'now' }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('expo-clipboard', () => ({ setStringAsync: state.copy }));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => 'https://yulor.example' }));
vi.mock('@/utils/isTauri', () => ({ isTauri: () => false }));
vi.mock('@/utils/openExternalUrl', () => ({ openExternalUrl: state.open, isSafeExternalUrl: (url: string) => /^(https?|mailto):/.test(url) }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => ({ accountId: 'me' }) }));
vi.mock('@/hooks/usePaneMotion', () => ({ smoothScroll: () => false }));
vi.mock('@/encryption/base64', () => ({ encodeBase64: () => 'PGh0bWw+' }));
vi.mock('@/components/Switch', () => ({ Switch: () => null }));
vi.mock('../../SmoothCollapsible', () => ({ SmoothChevron: () => null, SmoothCollapsible: ({ expanded, children }: any) => (expanded ? children : null) }));
vi.mock('../../UtilityDialog', () => ({ UtilityDialog: ({ children }: any) => children }));
vi.mock('../../missionUi', async () => {
    const R = await import('react');
    const { TextInput } = await import('react-native') as any;
    return {
        MissionButton: ({ testID, disabled, onPress, label }: any) => R.createElement('button', { 'data-testid': testID, disabled, onClick: onPress }, label),
        MissionField: (props: any) => R.createElement(TextInput, props),
        MissionNotice: ({ testID, children }: any) => R.createElement('div', { 'data-testid': testID }, children),
        MissionSegmented: ({ testID, options, onChange }: any) => options.map((option: any) => R.createElement('button', { key: option.value, 'data-testid': `${testID}-${option.value}`, onClick: () => onChange(option.value) }, option.label)),
    };
});
vi.mock('../../briefings/loungeControls', () => ({ LoungeButton: ({ testID, label, onPress, disabled }: any) => React.createElement('button', { 'data-testid': testID, onClick: onPress, disabled }, label) }));
vi.mock('./HubReview', () => ({ HubReviewBar: () => null }));
vi.mock('./HubRevisionCompareModal', () => ({ HubRevisionCompareModal: () => null }));
vi.mock('./HubLayer', () => ({ HubLayer: ({ children }: any) => children }));
vi.mock('./HubPage', () => ({ HubPage: () => null }));
vi.mock('./HubMiniature', () => ({ HubMiniature: () => null, useReadingSlot: () => {} }));
vi.mock('./HubDockPanels', () => ({ FollowUpPanel: () => null, PanelRow: () => null, ReceiptsPanel: () => null, DockPanel: () => null, glass: {} }));
vi.mock('./hubMotion', () => ({ installHubStyle: () => {}, rectOf: () => null, useHubExit: (leave: () => void) => ({ leaving: false, leave }), HUB_PANEL_EXIT_MS: 0, morphFrom: () => {} }));
vi.mock('./hubDialogs', () => ({ openHubGroupAccess: state.group }));
vi.mock('./hubModelArt', () => ({ HUB_MODEL_ART: Object.fromEntries(['report', 'board', 'admin', 'content', 'link', 'kit', 'agent', 'skill', 'algo'].map((model) => [model, { dark: `${model}-dark`, thumb: model, turn: `turn/${model}` }])), HUB_PLINTH: {}, HUB_STUDIO: '' }));
vi.mock('../../briefings/loungeTheme', () => ({ isWeb: true, webData: (dataSet: object) => ({ dataSet }), webStyle: (style: object) => style, serif: {}, useLoungePalette: () => ({}) }));
vi.mock('../../briefings/loungeMotion', () => ({ motionAllowed: () => document.documentElement.dataset.lmcMotion !== 'off' }));
vi.mock('@/sync/apiResourceHub', () => ({ isRevisionConflict: (error: any) => error?.code === 'revision_conflict', loadResourceHubConfig: async () => ({ maxHtmlBytes: 0 }), ResourceHubError: class extends Error { constructor(public status: number, public code: string, message: string) { super(message); } } }));
vi.mock('@/sync/apiNativeHub', async () => {
    const R = await import('react');
    const use: any = (pick: any = (all: any) => all) => R.useSyncExternalStore((listen) => { state.listeners.add(listen); return () => state.listeners.delete(listen); }, () => pick(state.store));
    use.getState = () => state.store;
    use.setState = (patch: any) => { state.store = { ...state.store, ...(typeof patch === 'function' ? patch(state.store) : patch) }; state.listeners.forEach((listen) => listen()); };
    return { useNativeHubStore: use, updateHubResource: state.update, batchUpdateHub: state.batch, undoHubGroupAccess: state.undo, OPEN_PERMISSIONS: { read: 'all', download: 'readers', readers: [], downloaders: [], readGroups: [], downloadGroups: [] }, createHubResource: state.create, uploadHubBundleZip: state.zip, createHubAppTicket: state.ticket, recordHubView: state.view, fetchHubResource: async () => {}, fetchHubComments: state.comments, createHubComment: state.comment, deleteHubComment: state.uncomment };
});

import { accentColors } from '@/sync/personalization';
import { HubBatchBar, HubUndoBanner } from './HubBatchBar';
import { copyHubDirectLink, hubAddress, hubEntryUrl, launchHubApp, openHubEntryInNewTab, openHubLink, openHubPathInNewTab, openHubRepo } from './hubActions';
import { HubEditorDialog } from './hubDialogs.web';
import { HubComments, HubInspector } from './HubInspector';
import { LinkSheet } from './HubReader';
import { HubInlineText, saveInline } from './HubInlineText';
import { HubOpening, Marked, Tick } from './HubOpening';
import { HubWhen } from './HubWhen';
import { HUB_MODEL_FILTERS, useHubPalette } from './hubTheme';
import { HubTurntable, turnStep } from './HubTurntable.web';
import { modelOf } from './hubWhiteModels';
import { useStageKeys } from './useStageKeys';

const entry = (id: string, patch: object = {}): any => ({ id, name: id, description: 'Old', type: 'Report', project: 'Shop', audiences: [], canEdit: true, archived: false, editRevision: 'v1', ...patch });
let host: HTMLDivElement;
let root: Root;
const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const show = (node: React.ReactNode) => act(() => root.render(node));
const press = (id: string) => act(async () => { get(id)!.click(); });
const key = (name: string, target: EventTarget = window, extra: KeyboardEventInit = {}) => act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...extra })); });
const write = (id: string, text: string) => act(() => { const field = get(id) as HTMLTextAreaElement; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text); field.dispatchEvent(new Event('input', { bubbles: true })); });

beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    state.theme = { dark: false };
    for (const mock of [state.update, state.confirm, state.toast, state.batch, state.undo, state.group, state.create, state.zip, state.ticket, state.comments, state.comment, state.uncomment, state.view, state.copy, state.open]) mock.mockReset();
    state.view.mockResolvedValue(undefined);
    state.comments.mockResolvedValue([]);
    state.store = { library: { resources: [entry('a'), entry('b', { canEdit: false })], types: ['Report', 'Tool'], projects: ['Shop', 'App'], canManage: true }, accessUndo: null };
    document.documentElement.dataset.lmcMotion = 'full';
    HTMLCanvasElement.prototype.getContext = (() => null) as never;
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; });

describe('white models', () => {
    it('knows a type in either language, and has a plain box for the rest', () => {
        expect(['分析报告', '数据看板', '运营后台', '内容中台', '常用链接', '其他资源包', 'Agent', 'Skill', '算法专用'].map(modelOf)).toEqual(['report', 'board', 'admin', 'content', 'link', 'kit', 'agent', 'skill', 'algo']);
        expect(['Report', 'Dashboard', 'Tool', 'Link', 'Document', 'Algorithm', 'Weekly analysis', 'Agents', 'Anything else', ''].map(modelOf)).toEqual(['report', 'board', 'admin', 'link', 'content', 'algo', 'report', 'agent', 'kit', 'kit']);
    });

    it('uses every picture that ships, and asks for none that does not', () => {
        const folder = join(__dirname, '../../../../assets/resource-hub-models');
        const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((file) => file.isFile()).map((file) => relative(folder, join(file.parentPath, file.name)).replaceAll('\\', '/')).sort();
        const wired = [...readFileSync(join(__dirname, 'hubModelArt.ts'), 'utf8').matchAll(/require\('@\/assets\/resource-hub-models\/([^']+)'\)/g)].map((match) => match[1]).sort();
        expect(files).toHaveLength(49);
        expect(wired).toEqual(files);
    });
});

describe('the turntable', () => {
    it('faces whoever looks at it, one of eleven ways', () => {
        expect([0, 250, 500, 1000, -9, 2000].map((x) => turnStep(x, 1000))).toEqual([10, 8, 5, 0, 10, 0]);
    });

    it('fetches the strip only when a pointer comes by, and never when nothing may move', async () => {
        const fetched = vi.fn(async (_uri: string) => ({ blob: async () => new Blob() }));
        vi.stubGlobal('fetch', fetched);
        vi.stubGlobal('createImageBitmap', async () => ({ width: 88, height: 1100, close: () => {} }));
        const over = (pointerType: string) => act(async () => { get('hub-turntable')!.dispatchEvent(Object.assign(new MouseEvent('pointermove', { bubbles: true, clientX: 1 }), { pointerType })); });
        document.documentElement.dataset.lmcMotion = 'off';
        show(React.createElement(HubTurntable, { type: 'Report' }));
        await over('mouse');
        document.documentElement.dataset.lmcMotion = 'full';
        await over('touch');
        expect(fetched).not.toHaveBeenCalled();
        await over('mouse');
        await over('mouse');
        expect(fetched.mock.calls).toEqual([['turn/report']]);
        expect(host.querySelector('img')!.getAttribute('src')).toBe('report-dark');
        expect(host.querySelector('img')!.style.filter).toBe(HUB_MODEL_FILTERS.blue);
        expect(host.querySelector('canvas')!.style.filter).toBe(HUB_MODEL_FILTERS.blue);
        vi.unstubAllGlobals();
    });
});

describe('two ways in', () => {
    it('puts the reading left and the original right, and follows Yulor global accent', async () => {
        const [ask, open] = [vi.fn(), vi.fn()];
        const draw = (asking: boolean, onStage = false) => show(React.createElement(HubOpening, { id: 'a', name: 'Review', asking, onStage, onAsk: ask, onOpen: open }));
        draw(false);
        expect([...host.querySelectorAll('button')].map((button) => button.dataset.testid)).toEqual(['hub-ask-a', 'hub-open-a']);
        expect([...host.querySelectorAll('button')].map((button) => JSON.parse(button.dataset.style!).backgroundColor === accentColors.blue.light)).toEqual([false, true]);
        draw(false, true);
        expect(JSON.parse(get('hub-open-a')!.dataset.style!).backgroundColor).toBe(accentColors.blue.dark);
        await press('hub-ask-a');
        await press('hub-open-a');
        expect([ask.mock.calls.length, open.mock.calls.length]).toEqual([1, 1]);
        draw(true);
        expect((get('hub-ask-a') as HTMLButtonElement).disabled).toBe(true);
    });

    it('lights a tick only while it is on', () => {
        const color = () => JSON.parse((get('t')!.firstElementChild as HTMLElement).dataset.style!).backgroundColor;
        show(React.createElement(Tick, { testID: 't', checked: false, label: 'a', onToggle: () => {} }));
        expect([color(), get('t')!.getAttribute('aria-checked')]).toEqual(['transparent', 'false']);
        show(React.createElement(Tick, { testID: 't', checked: true, label: 'a', onToggle: () => {} }));
        expect([color(), get('t')!.getAttribute('aria-checked')]).toEqual([accentColors.blue.light, 'true']);
    });

    it('adapts UI tokens and 3D model filters across all five Yulor accents in light and dark mode with WCAG AA contrast on every surface', () => {
        const parse = (color: string): [number, number, number, number] => {
            if (color.startsWith('#')) return [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)).concat(1) as any;
            const nums = color.match(/[\d.]+/g)!.map(Number);
            return [nums[0], nums[1], nums[2], nums[3] ?? 1];
        };
        const over = (top: string, base: [number, number, number]): [number, number, number] => {
            const [r, g, b, a] = parse(top);
            return [r * a + base[0] * (1 - a), g * a + base[1] * (1 - a), b * a + base[2] * (1 - a)];
        };
        const lum = (rgb: [number, number, number]) => {
            const [r, g, b] = rgb.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const contrast = (a: [number, number, number], b: [number, number, number]) => {
            const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
            return (hi + 0.05) / (lo + 0.05);
        };
        for (const accent of ['blue', 'green', 'purple', 'rose', 'amber'] as const) {
            for (const dark of [false, true]) {
                state.theme = { dark, colors: { textLink: accentColors[accent][dark ? 'dark' : 'light'] }, personalization: { accent } };
                act(() => { state.listeners.forEach((listen) => listen()); });
                show(React.createElement(
                    React.Fragment,
                    null,
                    React.createElement(HubOpening, { id: 'x', name: 'X', asking: false, onAsk: () => {}, onOpen: () => {} }),
                    React.createElement(HubOpening, { id: 's', name: 'S', asking: false, onStage: true, onAsk: () => {}, onOpen: () => {} }),
                    React.createElement(HubWhen, { at: Date.now() }),
                    React.createElement(Marked, { text: 'Hello Yulor', words: ['yulor'] }),
                    React.createElement(HubTurntable, { type: 'Report' }),
                ));
                const expectedAccent = accentColors[accent][dark ? 'dark' : 'light'];
                expect(JSON.parse(get('hub-open-x')!.dataset.style!).backgroundColor).toBe(expectedAccent);
                expect(JSON.parse(get('hub-open-s')!.dataset.style!).backgroundColor).toBe(accentColors[accent].dark);
                const todayStyle = JSON.parse(get('hub-today')!.dataset.style!);
                const todayTextStyle = JSON.parse((get('hub-today')!.firstElementChild as HTMLElement).dataset.style!);
                expect(todayStyle.backgroundColor).toBe(expectedAccent);
                expect(contrast(over(todayTextStyle.color, [0, 0, 0]), over(todayStyle.backgroundColor, [0, 0, 0])), `today ${accent}/${dark}`).toBeGreaterThanOrEqual(4.5);

                const mark = host.querySelector('mark')!;
                expect(mark.style.background).toContain('rgba(');
                const paper: [number, number, number] = dark ? [33, 33, 33] : [255, 255, 255];
                const selectedRow = dark ? over('rgba(255,255,255,0.055)', paper) : ([246, 246, 247] as [number, number, number]);
                for (const surface of [paper, selectedRow]) {
                    const markBg = over(mark.style.background, surface);
                    const markFg = over(mark.style.color, markBg);
                    expect(contrast(markFg, markBg), `mark ${accent}/${dark}`).toBeGreaterThanOrEqual(4.5);
                }
                expect(host.querySelector('img')!.style.filter).toBe(HUB_MODEL_FILTERS[accent]);
            }
        }
    });
});

describe('the light gallery beside the light sidebar', () => {
    it('is a neutral ground one step from the sidebar, with AA text on it and on every fill', () => {
        state.theme = { dark: false, colors: { textLink: accentColors.blue.light }, personalization: { accent: 'blue' } };
        let c!: ReturnType<typeof useHubPalette>;
        const Probe = () => { c = useHubPalette(); return null; };
        show(React.createElement(Probe));
        const rgb = (color: string) => color.match(/\d+/g)!.map(Number);
        const lum = (color: string) => rgb(color).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        for (const ground of [c.canvas, c.fill, c.fill2]) {
            const [r, g, b] = rgb(ground);
            expect(r === g && b >= r && b - r <= 3, `${ground} is neutral, never warm`).toBe(true);
            for (const text of [c.ink, c.sub, c.mute]) expect((lum(ground) + 0.05) / (lum(text) + 0.05), `${text} on ${ground}`).toBeGreaterThanOrEqual(4.5);
        }
        // #F6F6F7 is the sidebar.
        expect(Math.abs(rgb(c.canvas)[0] - 0xf6)).toBeLessThanOrEqual(6);
    });
});

describe('the keys of the stage', () => {
    const keys = { previous: vi.fn(), next: vi.fn(), open: vi.fn(), copy: vi.fn(), close: vi.fn() };
    const Stage = ({ layer = false, active }: { layer?: boolean; active?: boolean }) => { useStageKeys({ active, layer, ...keys }); return React.createElement('div', null, React.createElement('input', { 'data-testid': 'field' }), React.createElement('button', { 'data-testid': 'button' }), React.createElement('button', { 'data-testid': 'row', 'data-lmc-hub-row': 'a' })); };
    const counts = () => Object.values(keys).map((mock) => mock.mock.calls.length);
    beforeEach(() => Object.values(keys).forEach((mock) => mock.mockReset()));

    it('walks, reads, copies and closes', async () => {
        show(React.createElement(Stage));
        for (const name of ['ArrowUp', 'ArrowDown', ' ', 'c', 'Escape']) await key(name);
        expect(counts()).toEqual([1, 1, 1, 1, 1]);
    });

    it('is silent while another screen covers the page', async () => {
        show(React.createElement(Stage, { active: false }));
        for (const name of ['ArrowUp', 'ArrowDown', ' ', 'c', 'Escape']) await key(name);
        expect(counts()).toEqual([0, 0, 0, 0, 0]);
    });

    it('leaves typing, shortcuts, a focused button and whatever lies on top alone', async () => {
        show(React.createElement(Stage));
        get('field')!.focus();
        for (const name of ['ArrowDown', ' ', 'c']) await key(name);
        get('button')!.focus();
        await key(' ');
        await key('c', window, { metaKey: true });
        expect(counts()).toEqual([0, 0, 0, 0, 0]);
        get('row')!.focus();
        await key(' ');
        expect(keys.open).toHaveBeenCalledTimes(1);
        const menu = document.body.appendChild(document.createElement('div'));
        menu.dataset.lmcHubMenu = 'true';
        await key('ArrowDown');
        menu.remove();
        host.id = 'root';
        host.toggleAttribute('inert', true);
        await key('ArrowDown');
        expect(keys.next).not.toHaveBeenCalled();
        // Over the page it is itself on top, and its layer closes it.
        show(React.createElement(Stage, { layer: true }));
        await key('ArrowDown');
        await key('Escape');
        expect([keys.next.mock.calls.length, keys.close.mock.calls.length]).toEqual([1, 0]);
    });

    it('opens on Space from stale sidebar nav focus, zoom surface, full-width IME Space, and mouse-clicked buttons', async () => {
        const WithPage = () => {
            useStageKeys({ layer: false, ...keys });
            return React.createElement(
                'div',
                null,
                React.createElement('button', { 'data-testid': 'nav-resources' }),
                React.createElement(
                    'div',
                    { 'data-testid': 'hub-page' },
                    React.createElement('button', { 'data-testid': 'stage-next' }),
                    React.createElement('button', { 'data-testid': 'hub-inspector-read' }),
                    React.createElement('button', { 'data-testid': 'hub-tick', role: 'checkbox' }),
                ),
            );
        };
        show(React.createElement(WithPage));
        // Stale focus left on the sidebar navigation button after entering /resources still opens.
        get('nav-resources')!.focus();
        await key(' ');
        expect(keys.open).toHaveBeenCalledTimes(1);
        // Focus on the zoom surface itself opens.
        get('hub-inspector-read')!.focus();
        await key(' ');
        expect(keys.open).toHaveBeenCalledTimes(2);
        // Full-width IME Space (code === 'Space', not composing) opens.
        (document.activeElement as HTMLElement | null)?.blur?.();
        await key('\u3000', window, { code: 'Space' });
        expect(keys.open).toHaveBeenCalledTimes(3);
        // In browsers supporting :focus-visible, mouse-clicked buttons (not :focus-visible) open,
        // while keyboard-tabbed buttons (:focus-visible) and checkboxes yield Space cleanly.
        const origCss = (globalThis as any).CSS;
        (globalThis as any).CSS = { supports: (q: string) => q === 'selector(:focus-visible)' };
        try {
            const nextBtn = get('stage-next')!;
            const origMatches = nextBtn.matches.bind(nextBtn);
            let focusVis = false;
            nextBtn.matches = ((sel: string) => (sel === ':focus-visible' ? focusVis : origMatches(sel))) as typeof nextBtn.matches;
            nextBtn.focus();
            await key(' ');
            expect(keys.open).toHaveBeenCalledTimes(4);
            focusVis = true;
            await key(' ');
            expect(keys.open).toHaveBeenCalledTimes(4);
            // Checkbox always yields Space.
            get('hub-tick')!.focus();
            await key(' ');
            expect(keys.open).toHaveBeenCalledTimes(4);
        } finally {
            (globalThis as any).CSS = origCss;
        }
    });
});

describe('changing text where it stands', () => {
    const draw = (onSave: (value: string) => Promise<boolean>, required = false) => show(React.createElement(HubInlineText, { testID: 'x', label: 'Name', value: 'Old', max: 20, editable: true, required, style: {}, onSave }));

    it('saves once with Enter, leaves with Escape, and keeps the draft when it could not be saved', async () => {
        const save = vi.fn(async (_value: string) => true);
        draw(save);
        await press('x-edit');
        write('x-field', ' New ');
        await key('Enter', get('x-field')!);
        expect(save.mock.calls).toEqual([['New']]);
        await press('x-edit');
        write('x-field', 'Other');
        await key('Escape', get('x-field')!);
        expect([save.mock.calls.length, get('x-field')]).toEqual([1, null]);
        draw(async () => false);
        await press('x-edit');
        write('x-field', 'Mine');
        await key('Enter', get('x-field')!);
        expect((get('x-field') as HTMLTextAreaElement).value).toBe('Mine');
    });

    it('never saves an empty name', async () => {
        const save = vi.fn(async () => true);
        draw(save, true);
        await press('x-edit');
        write('x-field', '  ');
        await key('Enter', get('x-field')!);
        expect(save).not.toHaveBeenCalled();
    });

    it('shows a change at once, asks before writing over someone else, and puts the old text back otherwise', async () => {
        const shown = () => state.store.library.resources[0].description;
        const conflict = { code: 'revision_conflict', liveRevision: 'v9' };
        state.update.mockImplementationOnce(async () => { expect(shown()).toBe('New'); throw conflict; }).mockResolvedValueOnce({});
        state.confirm.mockResolvedValueOnce(true);
        await expect(saveInline(entry('a'), { description: 'New' })).resolves.toBe(true);
        expect(state.update.mock.calls.map((call) => call[1])).toEqual([{ description: 'New', expectedRevision: 'v1' }, { description: 'New', expectedRevision: 'v9', forceOverwrite: true }]);
        state.update.mockReset().mockRejectedValueOnce(conflict);
        state.confirm.mockResolvedValueOnce(false);
        await expect(saveInline(entry('a'), { description: 'Third' })).resolves.toBe(false);
        expect([shown(), state.update.mock.calls.length, state.toast.mock.calls.length]).toEqual(['Old', 1, 0]);
        state.update.mockRejectedValueOnce(new Error('offline'));
        await expect(saveInline(entry('a'), { description: 'Third' })).resolves.toBe(false);
        expect([shown(), state.toast.mock.calls]).toEqual(['Old', [['failed', 'error']]]);

        // Live refresh advancing editRevision while a field is open still triggers conflict confirmation when that field changed.
        state.store.library.resources[0] = entry('a', { description: 'Colleague edit', editRevision: 'v2' });
        state.update.mockReset().mockResolvedValue({});
        state.confirm.mockReset().mockResolvedValueOnce(false);
        await expect(saveInline(entry('a'), { description: 'My draft' }, { baseline: { description: 'Old' } })).resolves.toBe(false);
        expect(state.confirm).toHaveBeenCalledTimes(1);
        expect(state.update).not.toHaveBeenCalled();
        expect(shown()).toBe('Colleague edit');

        state.confirm.mockResolvedValueOnce(true);
        await expect(saveInline(entry('a'), { description: 'My draft' }, { baseline: { description: 'Old' } })).resolves.toBe(true);
        expect(state.update).toHaveBeenCalledWith('a', { description: 'My draft', expectedRevision: 'v2', forceOverwrite: true });
    });
});

describe('the bar for what is ticked', () => {
    const [all, clear] = [vi.fn(), vi.fn()];
    const draw = (ids: string[], canManage = true) => show(React.createElement(HubBatchBar, { chosen: state.store.library.resources.filter((item: any) => ids.includes(item.id)), total: 2, library: { ...state.store.library, canManage }, bottom: 0, onAll: all, onClear: clear }));

    it('changes them together and says how many stayed as they were', async () => {
        state.batch.mockResolvedValueOnce({ updatedIds: ['a'], skipped: [{ id: 'b', reason: 'forbidden' }] });
        draw(['a', 'b']);
        expect(get('hub-batch-count')!.textContent).toBe('2');
        await press('hub-batch-project');
        await press('hub-batch-projects-App');
        expect(state.batch.mock.calls).toEqual([[['a', 'b'], { project: 'App' }]]);
        expect(state.toast.mock.calls[0]).toEqual(['lmc.hub.batchDone(1) lmc.hub.batchSkipped(1)', 'success']);
        expect(get('hub-batch-panel-project')).toBeNull();
    });

    it('offers group access to administrators only, and no change to someone who may edit none of them', () => {
        draw(['b'], false);
        expect([get('hub-batch-access'), (get('hub-batch-type') as HTMLButtonElement).disabled]).toEqual([null, true]);
        draw(['b']);
        expect((get('hub-batch-access') as HTMLButtonElement).disabled).toBe(false);
    });

    it('takes a change of access back until its ten minutes are over', async () => {
        vi.useFakeTimers();
        state.store.accessUndo = { batchId: 'b1', expiresAt: Date.now() + 600_000, count: 3 };
        show(React.createElement(HubUndoBanner, { bottom: 0 }));
        expect(get('hub-undo')!.textContent).toContain('lmc.hub.undoLeft(10)');
        state.undo.mockResolvedValueOnce({ restoredIds: ['a'], conflicts: [{ id: 'b', reason: 'deleted' }] });
        await press('hub-undo-press');
        expect([state.undo.mock.calls, state.toast.mock.calls[0][0]]).toEqual([[['b1']], 'lmc.hub.undone(1) lmc.hub.undoKept(1)']);
        act(() => { vi.advanceTimersByTime(601_000); });
        expect(get('hub-undo')).toBeNull();
        vi.useRealTimers();
    });
});

describe('bundles and intranet apps', () => {
    const app = (patch: object = {}) => entry('app', { kind: 'internal_app', hosted: false, url: 'https://apps.example/a/app/', appDirectUrl: 'https://apps.example/a/app/', repoUrl: 'https://git.example/team/app', readByMe: false, topicIds: [], canEdit: false, updatedAt: 1, commentCount: 0, ...patch });
    const tab = () => ({ opener: window as unknown, location: { replace: vi.fn() }, close: vi.fn() });
    let popup: ReturnType<typeof tab>;
    let opened: { mock: { calls: unknown[][] }; mockRestore: () => void };
    beforeEach(() => { state.theme = { dark: false, colors: { textLink: accentColors.blue.light } }; Object.assign(state.store.library, { members: [], accessGroups: [], topics: [] }); popup = tab(); opened = vi.spyOn(window, 'open').mockReturnValue(popup as never); });
    afterEach(() => { opened.mockRestore(); });

    it('opens the tab inside the press, cuts it off from this page and sends it to a fresh ticket', async () => {
        let give!: (ticket: object) => void;
        state.ticket.mockReturnValueOnce(new Promise((resolve) => { give = resolve; }));
        const going = launchHubApp(app());
        expect([opened.mock.calls, popup.opener]).toEqual([[['about:blank', '_blank']], null]);
        // A second press while the first waits asks for nothing.
        await expect(launchHubApp(app())).resolves.toBe(false);
        give({ launchUrl: 'https://apps.example/a/app/?ticket=t1', directUrl: 'https://apps.example/a/app/', expiresAt: 1 });
        await expect(going).resolves.toBe(true);
        expect(popup.location.replace.mock.calls).toEqual([['https://apps.example/a/app/?ticket=t1']]);
        expect([state.ticket.mock.calls, state.view.mock.calls]).toEqual([[['app']], [['app']]]);
    });

    it('closes the waiting tab when there is no ticket or it leads somewhere unsafe', async () => {
        state.ticket.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ launchUrl: 'javascript:alert(1)' });
        await expect(launchHubApp(app())).resolves.toBe(false);
        await expect(launchHubApp(app())).resolves.toBe(false);
        expect([popup.close.mock.calls.length, popup.location.replace.mock.calls.length, state.toast.mock.calls.length, state.view.mock.calls.length]).toEqual([2, 0, 2, 0]);
    });

    it('sends a link straight there, a bundle through its ticket, and never opens a repository that is not a web page', async () => {
        await openHubLink(entry('l', { kind: 'link', url: 'https://docs.example' }));
        expect([state.open.mock.calls, state.ticket.mock.calls.length, state.view.mock.calls]).toEqual([[['https://docs.example']], 0, [['l']]]);
        state.ticket.mockResolvedValueOnce({ launchUrl: 'https://apps.example/b?ticket=t2' });
        await openHubLink(app({ kind: 'hosted_bundle' }));
        expect(popup.location.replace).toHaveBeenCalledWith('https://apps.example/b?ticket=t2');
        await openHubRepo(app());
        await openHubRepo(app({ repoUrl: 'javascript:alert(1)' }));
        expect(state.open.mock.calls.slice(1)).toEqual([['https://git.example/team/app']]);
    });

    it('opens hosted HTML entries and /resources paths in a new browser tab with noopener,noreferrer', () => {
        expect(hubEntryUrl('r/1', { revision: 'rev-2' })).toMatch(/\/resources\/r%2F1\?rev=rev-2$/);
        expect(openHubPathInNewTab('/resources')).toBe(true);
        expect(opened.mock.calls.at(-1)).toEqual([expect.stringMatching(/\/resources$/), '_blank', 'noopener,noreferrer']);
        expect(openHubEntryInNewTab(entry('doc-1', { kind: 'hosted_html', hosted: true }), { revision: 'rev-9' })).toBe(true);
        expect(opened.mock.calls.at(-1)).toEqual([expect.stringMatching(/\/resources\/doc-1\?rev=rev-9$/), '_blank', 'noopener,noreferrer']);
        expect(openHubPathInNewTab('javascript:alert(1)')).toBe(false);
        expect(openHubPathInNewTab('//evil.example/phish')).toBe(false);
    });

    it('copies the address without a ticket, and keeps the page here as its shared link', async () => {
        await copyHubDirectLink(app());
        expect(state.copy.mock.calls).toEqual([['https://apps.example/a/app/']]);
        expect(hubAddress(app())).toMatch(/\/resources\/app$/);
        expect(state.ticket).not.toHaveBeenCalled();
    });

    const stageOf = (resource: any) => show(React.createElement(HubInspector, { resource, list: [resource], asking: false, onAsk: () => {}, onRead: () => {}, onTurn: () => {}, onEdit: null, onClose: () => {} }));
    it('offers launch, direct link and repository on the stage, and the internal address only when it was sent', async () => {
        stageOf(app({ upstreamUrl: 'http://10.0.0.8:3000/' }));
        expect(get('hub-stage-specs')!.textContent).toContain('http://10.0.0.8:3000/');
        state.ticket.mockResolvedValueOnce({ launchUrl: 'https://apps.example/a/app/?ticket=t3' });
        await press('hub-inspector-launch');
        await press('hub-inspector-copy-direct');
        await press('hub-inspector-repo');
        expect([popup.location.replace.mock.calls.length, state.copy.mock.calls.length, state.open.mock.calls.length]).toEqual([1, 1, 1]);
        stageOf(entry('plain', { kind: 'link', hosted: false, topicIds: [], updatedAt: 1 }));
        expect(['hub-inspector-launch', 'hub-inspector-copy-direct', 'hub-inspector-repo'].map(get)).toEqual([null, null, null]);
    });

    it('says why an app cannot open while the server has no origin for it', () => {
        show(React.createElement(LinkSheet, { resource: app({ appDirectUrl: undefined }) }));
        expect([(get('hub-open-link') as HTMLButtonElement).disabled, Boolean(get('hub-app-unavailable')), get('hub-copy-direct')]).toEqual([true, true, null]);
        show(React.createElement(LinkSheet, { resource: app() }));
        expect([(get('hub-open-link') as HTMLButtonElement).disabled, get('hub-app-unavailable')]).toEqual([false, null]);
    });

    describe('publishing', () => {
        const uploaded = (token: string, patch: object = {}) => ({ bundleToken: token, filename: 'site.zip', size: 2048, fileCount: 7, entryFile: 'index.html', sha256: '', expiresAt: Date.now() + 900_000, ...patch });
        const choose = (name: string, size = 4) => act(async () => { const field = get('hub-file') as HTMLInputElement; Object.defineProperty(field, 'files', { configurable: true, value: [new File(['x'.repeat(size)], name)] }); field.dispatchEvent(new Event('change', { bubbles: true })); });
        const edit = (resource?: any) => { const close = vi.fn(); show(React.createElement(HubEditorDialog, { resource, onClose: close })); return close; };
        const canSave = () => !(get('hub-editor-save') as HTMLButtonElement).disabled;
        beforeEach(() => { Object.assign(state.store.library, { appsOriginConfigured: false, maxBundleZipBytes: 100 }); });

        it('uploads a bundle once it is chosen and publishes its token with the repository', async () => {
            const close = edit();
            await press('hub-kind-hosted_bundle');
            expect(get('hub-apps-origin-missing')).not.toBeNull();
            await choose('page.html');
            await choose('big.zip', 101);
            expect([state.zip.mock.calls.length, get('hub-editor-problem')!.textContent, canSave()]).toEqual([0, expect.stringContaining('up to'), false]);
            state.zip.mockResolvedValueOnce(uploaded('t1'));
            await choose('site.zip');
            expect(get('hub-pick-detail')!.textContent).toContain('7 files · index.html');
            write('hub-repo-url', 'git@host:team/app');
            expect(canSave()).toBe(false);
            write('hub-repo-url', 'https://git.example/team/app');
            await press('hub-editor-save');
            expect(state.create.mock.calls[0][0]).toMatchObject({ kind: 'hosted_bundle', name: 'site', bundleToken: 't1', repoUrl: 'https://git.example/team/app' });
            expect(state.create.mock.calls[0][0]).not.toHaveProperty('url');
            expect(close).toHaveBeenCalledTimes(1);
        });

        it('uploads again when the first save used the token up', async () => {
            edit();
            state.zip.mockResolvedValueOnce(uploaded('t1')).mockResolvedValueOnce(uploaded('t2'));
            await choose('site.zip');
            state.create.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({});
            await press('hub-editor-save');
            await press('hub-editor-save');
            expect(state.create.mock.calls.map(([body]) => body.bundleToken)).toEqual(['t1', 't2']);
        });

        it('edits an intranet app by its real address, and clears a repository', async () => {
            state.store.library.appsOriginConfigured = true;
            edit(app({ canEdit: true, upstreamUrl: 'http://10.0.0.8:3000/' }));
            expect([get('hub-apps-origin-missing'), (get('hub-url') as HTMLTextAreaElement).value]).toEqual([null, 'http://10.0.0.8:3000/']);
            write('hub-url', 'http://10.0.0.9:3000/');
            write('hub-repo-url', '');
            await press('hub-editor-save');
            expect(state.update.mock.calls[0]).toEqual(['app', expect.objectContaining({ url: 'http://10.0.0.9:3000/', repoUrl: null, expectedRevision: 'v1' })]);
        });
    });

    describe('comments', () => {
        const said = (id: string, patch: object = {}) => ({ id, authorAccountId: 'you', authorName: 'Ben', body: 'Hello', mentions: [], createdAt: Date.now(), canDelete: false, ...patch });
        const draw = async (resource: any) => { show(React.createElement(HubComments, { resource })); await act(async () => { await new Promise((done) => setTimeout(done, 280)); }); };
        beforeEach(() => { state.store.library.members = [{ id: 'me', displayName: 'Ada', department: null }, { id: 'u1', displayName: 'Ann', department: 'Ops' }, { id: 'u2', displayName: 'Anna', department: null }]; });

        it('mentions whoever is picked, and says who could not be told', async () => {
            state.comments.mockResolvedValueOnce([said('c1')]);
            await draw(app({ commentCount: 1 }));
            expect(get('hub-comment-c1')!.textContent).toContain('Ben');
            write('hub-comment-field', 'Look @');
            expect([get('hub-mention-me'), Boolean(get('hub-mention-u1'))]).toEqual([null, true]);
            await press('hub-mention-u1');
            expect((get('hub-comment-field') as HTMLTextAreaElement).value).toBe('Look @Ann ');
            state.comment.mockResolvedValueOnce(said('c2', { body: 'Look @Ann' }));
            await press('hub-comment-send');
            expect(state.comment.mock.calls).toEqual([['app', { body: 'Look @Ann', mentionAccountIds: ['u1'] }]]);
            expect(state.toast.mock.calls[0][0]).toContain('Ann');
            expect([Boolean(get('hub-comment-c2')), (get('hub-comment-field') as HTMLTextAreaElement).value]).toEqual([true, '']);
        });

        it('keeps the draft when sending fails, and deletes only after asking', async () => {
            state.comments.mockResolvedValueOnce([said('c1', { canDelete: true }), said('c3')]);
            await draw(app({ commentCount: 2 }));
            expect(get('hub-comment-delete-c3')).toBeNull();
            write('hub-comment-field', 'Mine');
            state.comment.mockRejectedValueOnce(new Error('offline'));
            await press('hub-comment-send');
            expect([(get('hub-comment-field') as HTMLTextAreaElement).value, get('hub-comment-problem')!.textContent]).toEqual(['Mine', 'failed']);
            state.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
            await press('hub-comment-delete-c1');
            expect(state.uncomment).not.toHaveBeenCalled();
            await press('hub-comment-delete-c1');
            expect([state.uncomment.mock.calls, get('hub-comment-c1')]).toEqual([[['app', 'c1']], null]);
        });
    });
});
