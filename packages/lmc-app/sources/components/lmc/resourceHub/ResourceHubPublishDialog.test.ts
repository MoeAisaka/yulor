// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    account: { resourceHub: true, dingtalkForward: true } as any,
    store: { sessions: { s1: { id: 's1', customName: 'Checkout' } }, sessionMessages: { s1: { messages: [] } } } as any,
    show: vi.fn((_config: any) => 'modal-1'),
    hide: vi.fn(), routerPush: vi.fn(),
    toast: vi.fn(),
    forward: vi.fn(),
    openUrl: vi.fn(),
    bytes: new TextEncoder().encode('<html>hi</html>') as Uint8Array,
    replies: {} as Record<string, any>,
}));
function dom(tag: string) {
    return ({ children, testID, onPress, accessibilityLabel, accessibilityState, disabled, role, accessibilityRole }: any) => React.createElement(tag, {
        'data-testid': testID, onClick: onPress, 'aria-label': accessibilityLabel, disabled, role: role ?? accessibilityRole, 'aria-checked': accessibilityState?.checked,
    }, children);
}
vi.mock('react-native', () => ({ Platform: { OS: 'web' }, View: dom('div'), ScrollView: dom('div'), ActivityIndicator: dom('i'), useWindowDimensions: () => ({ width: 1280, height: 800 }) }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: { text: 'black', textSecondary: 'gray', surface: 'white', divider: 'gray' } } }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: ({ name }: any) => React.createElement('i', { 'data-icon': name }) }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: dom('button') }));
vi.mock('@/components/interactionGeometry', () => ({ iconActionFrame: {} }));
vi.mock('@/components/StyledText', () => ({ Text: dom('span') }));
vi.mock('@/components/Switch', () => ({ Switch: ({ value, onValueChange, testID }: any) => React.createElement('button', { 'data-testid': testID, 'aria-checked': value, onClick: () => onValueChange(!value) }) }));
vi.mock('@/components/ui/tokens', () => {
    const tone = { fg: 'a', bg: 'b', border: 'c' };
    return { uiTones: () => ({ accent: tone, warning: tone, danger: tone, success: tone, neutral: tone }), uiStableGutter: {}, uiDialog: { compactWidth: 640 }, uiFont: { bodySm: {}, caption: {}, micro: {} }, uiRadius: {} };
});
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('../lmcColors', () => ({ lmcColors: () => ({}) }));
vi.mock('../Toast', () => ({ showToast: state.toast }));
vi.mock('../UtilityDialog', () => ({ UtilityDialog: ({ children, testID }: any) => React.createElement('section', { 'data-testid': testID }, children) }));
vi.mock('../missionUi', () => ({
    MissionButton: ({ label, onPress, disabled, busy, testID }: any) => React.createElement('button', { 'data-testid': testID, disabled: disabled || busy, onClick: onPress }, label),
    MissionNotice: ({ children, testID }: any) => React.createElement('p', { 'data-testid': testID }, children),
    MissionField: ({ value, onChangeText, testID, placeholder }: any) => React.createElement('textarea', { 'data-testid': testID, value, placeholder, onChange: (e: any) => onChangeText(e.target.value) }),
    MissionSegmented: ({ options, value, onChange, testID }: any) => React.createElement('div', { 'data-testid': testID, 'data-value': value }, options.map((o: any) => React.createElement('button', { key: o.value, 'data-testid': `${testID}-${o.value}`, disabled: o.disabled, onClick: () => onChange(o.value) }, o.label))),
}));
vi.mock('../dingtalk/dingtalkForwardController', () => ({ openDingtalkForwardForMessage: state.forward }));
vi.mock('./ResourceHubPublishDialog', () => ({ ResourceHubPublishDialog: () => null }));
vi.mock('expo-router', () => ({ router: { push: state.routerPush, navigate: state.routerPush } }));
vi.mock('@/modal', () => ({ Modal: { show: state.show, hide: state.hide } }));
vi.mock('@/text', () => ({ t: (key: string, params?: any) => key.replace('lmc.resourceHub.', '') + (params ? `:${Object.values(params).join(',')}` : ''), isChineseLanguage: () => false, getDateLocale: () => 'en-US' }));
vi.mock('@/sync/storage', () => ({ storage: Object.assign((select: any) => select(state.store), { getState: () => state.store }) }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => state.account }));
vi.mock('@/sync/apiFileAssets', () => ({ getFileAsset: vi.fn(async (id: string) => ({ id, manifest: { name: 'report.html', size: state.bytes.length } })), fileAssetBlob: vi.fn(async () => ({ arrayBuffer: async () => state.bytes.slice().buffer })) }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => ({ token: 'x' }) } }));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => 'https://yulor.test' }));
vi.mock('@/utils/agentTurnCopy', () => ({ buildAgentTurnCopyTextByMessageId: () => new Map() }));
vi.mock('@/utils/isTauri', () => ({ isTauri: () => false }));
vi.mock('@/utils/openExternalUrl', () => ({ openExternalUrl: state.openUrl }));

import { resetResourceHubStoreForTests, upsertResourceHubPublication } from '@/sync/apiResourceHub';
import { MessageResourceHubButton, MessageResourceHubReceipts } from '../../MessageResourceHubButton.web';
import { ResourceHubPublishDialog, hubDate } from './ResourceHubPublishDialog.web';
import { openHubResource, openResourceHubForMessage } from './resourceHubController';
import { useSavedFileHubAction } from './useSavedFileHubAction.web';

const FILE = '11111111-1111-4111-8111-111111111111';
const page = { kind: 'hosted_html', key: `file:${FILE}`, fileId: FILE, filename: 'report.html', size: 2048, label: '' } as any;
const link = { kind: 'link', key: 'url:https://docs.test/a', url: 'https://docs.test/a', label: 'Guide' } as any;
const config = { enabled: true, name: 'Hub', nameEn: 'Hub', webUrl: 'https://hub.test', projects: ['Core', 'Web'], types: ['Report', 'Tool'], maxHtmlBytes: 10 * 1024 * 1024, supportsTopics: true, topics: [{ id: 't1', name: 'Launch' }], supportsVisibility: true, ssoEnabled: true, marketplaceItemId: null };
const pub = (over: any = {}): any => ({
    id: 'p1', sessionId: 's1', messageId: 'm1', kind: 'hosted_html', targetKey: 'file:report.html', filename: 'report.html', sourceAssetId: FILE, resourceId: 'r1', resourceUrl: 'https://hub.test/r1',
    name: 'Report', project: 'Core', type: 'Report', description: 'Weekly', autoSyncEnabled: false, lastSyncStatus: 'synced', lastKnownRevision: 'rev-1', lastSyncedAt: Date.now(), updatedAt: Date.now(), ...over,
});
const match = (over: any = {}): any => ({ resourceId: 'r7', name: 'Report', project: 'Core', type: 'Report', url: 'https://hub.test/r7', owner: 'Ann', updated: '2026-12-20', editRevision: 'rev-7', hosted: true, canEdit: true, matchReason: 'similar_title', ...over });

let host: HTMLDivElement;
let root: Root;
const onClose = vi.fn();
const $ = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const flush = () => act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const press = async (id: string) => { const node = $(id); if (!node) throw new Error(`missing ${id}`); await act(async () => { node.click(); }); await flush(); };
const type = async (id: string, value: string) => {
    const node = $(id) as any;
    await act(async () => {
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'value')!.set!.call(node, value);
        node.dispatchEvent(new Event(node.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    });
};
const render = async (node: React.ReactElement) => { await act(async () => { root.render(node); }); await flush(); };
const open = (request: any = {}) => render(React.createElement(ResourceHubPublishDialog, { request: { sessionId: 's1', messageId: 'm1', markdown: '# Report\n\nWeekly numbers.', targets: [page], ...request }, onClose }));
/** The server knows about it too, so the first load keeps it. */
const have = (item: any) => { state.replies['/publications'] = { publications: [item] }; upsertResourceHubPublication(item); };
const sent = (path: string) => (fetch as any).mock.calls.filter(([url]: any) => url.endsWith(path)).map(([, init]: any) => JSON.parse(init.body));

beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    vi.clearAllMocks();
    resetResourceHubStoreForTests();
    state.account = { resourceHub: true, dingtalkForward: true };
    state.store.sessions.s1.shared = false;
    state.bytes = new TextEncoder().encode('<html>hi</html>');
    state.replies = { '/config': config, '/publications': { publications: [] }, '/check-duplicates': { matches: [] }, '/publish': { publication: pub(), created: true }, '/update': { publication: pub() }, '/sso-launch': { url: 'https://hub.test/sso', ssoApplied: true }, '/auto-sync': { publication: pub({ autoSyncEnabled: true }) } };
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => {
        const key = Object.keys(state.replies).find((path) => new URL(url).pathname.endsWith(path))!;
        const answer = typeof state.replies[key] === 'function' ? state.replies[key](JSON.parse(init.body)) : state.replies[key];
        if (answer instanceof Error) throw answer;
        return new Response(JSON.stringify(answer.body ?? answer), { status: answer.status ?? 200 });
    }));
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe('publish dialog', () => {
    it('publishes a page as a new entry, with automatic updates off unless asked for', async () => {
        await open();
        expect($('resource-hub-mode')!.dataset.value).toBe('create');
        expect(($('resource-hub-mode-update') as HTMLButtonElement).disabled).toBe(true);
        expect($('resource-hub-auto-sync')!.getAttribute('aria-checked')).toBe('false');
        await type('resource-hub-name', 'Weekly report');
        await type('resource-hub-project', 'Web');
        await type('resource-hub-topic', 't1');
        await press('resource-hub-submit');
        const [body] = sent('/publish');
        expect(body).toMatchObject({ sessionId: 's1', messageId: 'm1', kind: 'hosted_html', name: 'Weekly report', project: 'Web', filename: 'report.html', htmlBase64: btoa('<html>hi</html>'), sourceAssetId: FILE, topicId: 't1', topicName: 'Launch', autoSyncEnabled: false });
        expect(body.requestId.length).toBeGreaterThanOrEqual(8);
        expect(body).not.toHaveProperty('readScope');
        expect($('resource-hub-success')).toBeTruthy();
        expect($('resource-hub-success-open')).toBeTruthy();
        expect($('resource-hub-success-copy')).toBeTruthy();
        await press('resource-hub-success-done');
        expect(onClose).toHaveBeenCalled();
    });

    it('asks for a conclusion and offers to submit it only where this server keeps the entries', async () => {
        await open();
        expect([$('resource-hub-conclusion'), $('resource-hub-submit-executive')]).toEqual([null, null]);
        act(() => root.unmount());
        root = createRoot(host);
        resetResourceHubStoreForTests();
        state.replies['/config'] = { ...config, mode: 'native' };
        await open();
        await type('resource-hub-conclusion', 'Three steps are enough');
        await press('resource-hub-submit-executive');
        await press('resource-hub-submit');
        expect(sent('/publish')[0]).toMatchObject({ conclusion: 'Three steps are enough', submittedToExecutive: true });
    });

    it('stops once for entries it had not shown yet, and takes one over in place', async () => {
        state.replies['/check-duplicates'] = { matches: [match(), match({ resourceId: 'r8', canEdit: false }), match({ resourceId: 'r9', hosted: false })] };
        await open();
        await press('resource-hub-submit');
        expect(sent('/publish')).toHaveLength(0);
        expect($('resource-hub-duplicates')).toBeTruthy();
        expect($('resource-hub-submit')!.textContent).toBe('publishAnyway');
        expect($('resource-hub-take-over-r8')).toBeNull();
        expect($('resource-hub-take-over-r9')).toBeNull();
        await press('resource-hub-take-over-r7');
        expect($('resource-hub-mode')!.dataset.value).toBe('update');
        await press('resource-hub-submit');
        const [body] = sent('/update');
        // What is online stays unless it was edited here, and the version that was shown is the one compared.
        expect(body).toMatchObject({ resourceId: 'r7', expectedRevision: 'rev-7', htmlBase64: expect.any(String) });
        for (const key of ['name', 'description', 'project', 'type', 'lanOnly', 'accountRequired', 'autoSyncEnabled', 'forceOverwrite']) expect(body).not.toHaveProperty(key);
    });

    it('still publishes when the person has seen the matches, or when they cannot be checked', async () => {
        state.replies['/check-duplicates'] = { matches: [match()] };
        await open();
        await press('resource-hub-submit');
        await press('resource-hub-submit');
        expect(sent('/publish')).toHaveLength(1);
        state.replies['/check-duplicates'] = { status: 502, body: { error: 'upstream_timeout' } };
        await open({ targets: [link] });
        await press('resource-hub-submit');
        expect(sent('/publish')[1]).toMatchObject({ kind: 'link', url: link.url });
        expect(sent('/publish')[1]).not.toHaveProperty('autoSyncEnabled');
    });

    it('compares with the version we last saw, shows what changed online, and overwrites only when told to', async () => {
        have(pub());
        state.replies['/update'] = (body: any) => (body.forceOverwrite ? { publication: pub() } : { status: 409, body: { error: 'revision_conflict', liveRevision: 'rev-5', liveResource: { id: 'r1', name: 'Report v5', owner: 'Ben', updated: '2026-12-25 10:00', description: 'Changed', url: 'https://hub.test/r1' } } });
        await open();
        expect($('resource-hub-mode')!.dataset.value).toBe('update');
        await type('resource-hub-description', 'Mine');
        await press('resource-hub-submit');
        expect(sent('/update')[0]).toMatchObject({ publicationId: 'p1', expectedRevision: 'rev-1', description: 'Mine' });
        expect($('resource-hub-conflict')!.textContent).toMatch(/Report v5.*Ben.*Changed/);
        await press('resource-hub-conflict-cancel');
        expect(($('resource-hub-description') as HTMLTextAreaElement).value).toBe('Mine');
        await press('resource-hub-submit');
        await press('resource-hub-overwrite');
        expect(sent('/update')[2]).toMatchObject({ forceOverwrite: true, expectedRevision: 'rev-5', description: 'Mine' });
        expect(new Set(sent('/update').map((body: any) => body.requestId)).size).toBe(3);
        expect($('resource-hub-success')).toBeTruthy();
        await press('resource-hub-success-done');
        expect(onClose).toHaveBeenCalled();
    });

    it('keeps the request id when no answer came, so trying again cannot publish twice', async () => {
        state.replies['/publish'] = new Error('offline');
        await open();
        await press('resource-hub-submit');
        expect($('resource-hub-error')!.textContent).toBe('errNoAnswer');
        state.replies['/publish'] = { publication: pub(), created: true };
        await press('resource-hub-submit');
        const ids = sent('/publish').map((body: any) => body.requestId);
        expect(ids[0]).toBe(ids[1]);
    });

    it('refuses a page that is not UTF-8 before anything is uploaded', async () => {
        state.bytes = new Uint8Array([0xff, 0xfe, 0x00]);
        await open();
        await press('resource-hub-submit');
        expect($('resource-hub-error')!.textContent).toBe('errNotUtf8');
        expect(sent('/publish')).toHaveLength(0);
    });

    it('lets one of several be chosen, hides what the hub lacks, and leaves out its own links', async () => {
        state.replies['/config'] = { ...config, supportsTopics: false, supportsVisibility: false };
        await open({ targets: [page, link, { ...link, key: 'url:https://hub.test/r2', url: 'https://hub.test/r2' }] });
        expect($('resource-hub-target-url:https://hub.test/r2')).toBeNull();
        for (const id of ['resource-hub-topic', 'resource-hub-read', 'resource-hub-download']) expect($(id)).toBeNull();
        await press(`resource-hub-target-${link.key}`);
        expect($('resource-hub-auto-sync')).toBeNull();
    });

    it('offers another try when the hub cannot be read', async () => {
        state.replies['/config'] = { status: 502, body: { error: 'upstream_unreachable' } };
        await open();
        expect($('resource-hub-load-failed')!.textContent).toContain('errHubDown');
        state.replies['/config'] = config;
        await press('resource-hub-reload');
        expect($('resource-hub-submit')).toBeTruthy();
    });

    it('shows a plain date without inventing a time', () => {
        expect(hubDate('2025-12-20')).toBe('12/20/2025');
        expect(hubDate('last week')).toBe('last week');
    });
});

describe('under a reply', () => {
    const button = (text: string) => render(React.createElement(MessageResourceHubButton, { sessionId: 's1', messageId: 'm1', text }));
    const receipts = () => render(React.createElement(MessageResourceHubReceipts, { sessionId: 's1', messageId: 'm1' }));

    it('stays away and asks nothing without a hub, and in chats shared by others', async () => {
        for (const off of [() => { state.account = { resourceHub: false }; }, () => { state.account = { resourceHub: true }; state.store.sessions.s1.shared = true; }]) {
            off();
            await button('[Guide](https://docs.test/a)');
            expect(host.innerHTML).toBe('');
            await receipts();
            expect(host.innerHTML).toBe('');
        }
        expect(fetch).not.toHaveBeenCalled();
    });

    it('appears for a link, and turns into an update once published', async () => {
        await button('Nothing to publish.');
        expect($('message-resource-hub-button')).toBeNull();
        await button('[Guide](https://docs.test/a)');
        expect($('message-resource-hub-button')!.getAttribute('aria-label')).toBe('action');
        await act(async () => { upsertResourceHubPublication(pub()); });
        expect($('message-resource-hub-button')!.getAttribute('aria-label')).toBe('actionUpdate');
        await press('message-resource-hub-button');
        expect(state.show).toHaveBeenCalledTimes(1);
        openResourceHubForMessage('s1', 'm1', '[Guide](https://docs.test/a)');
        expect(state.hide).toHaveBeenCalledWith('modal-1');
    });

    it('opens signed in, toggles automatic updates and hands the entry to DingTalk', async () => {
        have(pub());
        const tab = { opener: {}, closed: false, location: { replace: vi.fn() }, close: vi.fn() } as any;
        vi.stubGlobal('open', vi.fn(() => tab));
        await receipts();
        await press('resource-hub-receipt-open');
        expect(sent('/sso-launch')).toEqual([{ resourceUrl: 'https://hub.test/r1' }]);
        expect(tab.opener).toBeNull();
        expect(tab.location.replace).toHaveBeenCalledWith('https://hub.test/sso');
        await press('resource-hub-receipt-auto-sync');
        expect($('resource-hub-receipt-auto-sync')!.getAttribute('aria-checked')).toBe('true');
        await press('resource-hub-receipt-forward');
        expect(state.forward).toHaveBeenCalledWith('s1', 'm1', { excerpt: '**Report**\n\nWeekly\n\n[https://hub.test/r1](https://hub.test/r1)' });
    });

    it('explains a stopped update, and hides what does not apply', async () => {
        state.account = { resourceHub: true, dingtalkForward: false };
        have(pub({ lastSyncStatus: 'conflict' }));
        await receipts();
        expect($('resource-hub-receipt-conflict')).toBeTruthy();
        expect($('resource-hub-receipt-forward')).toBeNull();
        resetResourceHubStoreForTests();
        have(pub({ kind: 'link', targetKey: 'url:https://docs.test/a' }));
        await receipts();
        expect($('resource-hub-receipt-auto-sync')).toBeNull();
    });

    it('opens its own entries inside the app, without a sign-in link', async () => {
        const opened = vi.fn();
        vi.stubGlobal('open', opened);
        await openHubResource('/resources/r1');
        expect(state.routerPush).toHaveBeenCalledWith({ pathname: '/resources/[id]', params: { id: 'r1' } });
        expect([opened.mock.calls.length, sent('/sso-launch').length]).toEqual([0, 0]);
    });

    it('opens the entry itself when signing in is not possible', async () => {
        const tab = { opener: {}, closed: false, location: { replace: vi.fn() }, close: vi.fn() } as any;
        vi.stubGlobal('open', vi.fn(() => tab));
        state.replies['/sso-launch'] = { status: 400, body: { error: 'invalid_resource_url' } };
        await openHubResource('https://docs.test/a');
        expect(tab.location.replace).toHaveBeenCalledWith('https://docs.test/a');
        await openHubResource('javascript:alert(1)');
        expect(tab.close).toHaveBeenCalled();
    });
});

describe('on a file card', () => {
    let action: any;
    const Probe = (props: any) => { action = useSavedFileHubAction(props); return null; };
    const probe = (props: any = {}) => render(React.createElement(Probe, { id: FILE, name: 'report.html', size: 2048, sessionId: 's1', messageId: 'm1', ...props }));

    it('offers pages of own chats only, and opens on that page', async () => {
        for (const props of [{ name: 'notes.pdf' }, { size: 11 * 1024 * 1024 }, { sessionId: undefined }]) { await probe(props); expect(action).toBeNull(); }
        state.account = { resourceHub: false };
        await probe();
        expect(action).toBeNull();
        expect(fetch).not.toHaveBeenCalled();
        state.account = { resourceHub: true };
        await probe();
        expect(action).toMatchObject({ published: false, label: 'action' });
        action.open();
        expect(state.show.mock.calls[0][0].props.request.targets).toMatchObject([{ fileId: FILE }]);
        await act(async () => { upsertResourceHubPublication(pub()); });
        expect(action).toMatchObject({ published: true, label: 'actionUpdate' });
    });
});
