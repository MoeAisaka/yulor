// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    account: { dingtalkForward: true } as any,
    targets: null as any,
    receipts: [] as any[],
    messages: [] as any[],
    getTargets: vi.fn(),
    getReceipts: vi.fn(),
    send: vi.fn(),
    upload: vi.fn(),
    show: vi.fn((_config: any) => 'modal-1'),
    hide: vi.fn(),
    toast: vi.fn(),
    settings: vi.fn(),
    receiptsEnabled: [] as boolean[],
}));

function flat(style: any): any {
    const value = typeof style === 'function' ? style({ pressed: false }) : style;
    return Array.isArray(value) ? Object.assign({}, ...value.map(flat)) : value ?? {};
}
function dom(tag: string) {
    return ({ children, testID, onPress, accessibilityLabel, accessibilityState, disabled, role, accessibilityRole, ref }: any) => React.createElement(tag, {
        'data-testid': testID, onClick: onPress, 'aria-label': accessibilityLabel, disabled, ref, role: role ?? accessibilityRole, 'aria-checked': accessibilityState?.checked,
    }, children);
}
vi.mock('react-native', () => ({
    Platform: { OS: 'web' }, View: dom('div'), ScrollView: dom('div'), Image: dom('i'), ActivityIndicator: dom('i'),
    TextInput: ({ testID, value, onChangeText, placeholder }: any) => React.createElement('textarea', { 'data-testid': testID, value, placeholder, onChange: (e: any) => onChangeText(e.target.value) }),
    useWindowDimensions: () => ({ width: 1280, height: 800 }),
}));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: { text: 'black', textSecondary: 'gray', surface: 'white', divider: 'gray' } } }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: ({ name }: any) => React.createElement('i', { 'data-icon': name }) }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: dom('button') }));
vi.mock('@/components/interactionGeometry', () => ({ iconActionFrame: { borderRadius: 8 } }));
vi.mock('@/components/StyledText', () => ({ Text: dom('span') }));
vi.mock('@/components/markdown/MarkdownView', () => ({ MarkdownView: ({ markdown }: any) => React.createElement('pre', null, markdown) }));
vi.mock('@/components/ui/SlidingThumb', () => ({ SlidingThumb: () => null, useSlidingThumb: () => ({ box: null, armed: false, segmentProps: () => ({}) }) }));
vi.mock('@/components/ui/tokens', () => {
    const tone = { fg: 'a', bg: 'b', border: 'c' };
    return {
        uiTones: () => ({ accent: tone, warning: tone, danger: tone, success: tone, neutral: tone }), uiSegmentedColors: () => ({}), uiStableGutter: {},
        uiDialog: { compactWidth: 640 }, uiFont: { bodySm: {}, caption: {}, micro: {} }, uiRadius: { tag: 6, control: 8, card: 12, pill: 999 },
    };
});
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('../lmcColors', () => ({ lmcColors: () => ({}) }));
vi.mock('../Toast', () => ({ showToast: state.toast }));
vi.mock('../UtilityDialog', () => ({ UtilityDialog: ({ title, children, testID }: any) => React.createElement('section', { 'data-testid': testID }, React.createElement('h1', null, title), children) }));
vi.mock('../missionUi', () => ({
    MissionButton: ({ label, onPress, disabled, testID }: any) => React.createElement('button', { 'data-testid': testID, disabled, onClick: onPress }, label),
    MissionCheckbox: ({ label, checked, onToggle, testID }: any) => React.createElement('button', { 'data-testid': testID, 'aria-checked': checked, onClick: onToggle }, label),
    MissionNotice: ({ children, testID }: any) => React.createElement('p', { 'data-testid': testID }, children),
}));
vi.mock('../settings/LmcSettingsDialog', () => ({ openLmcSettings: state.settings }));
vi.mock('@/modal', () => ({ Modal: { show: state.show, hide: state.hide } }));
vi.mock('@/sync/persistence', () => ({ loadSettings: () => ({ settings: {} }) }));
vi.mock('@/sync/storage', () => ({ storage: { getState: () => ({ sessionMessages: { s1: { messages: state.messages } } }) } }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => state.account }));
vi.mock('@/sync/apiFileAssets', () => ({ getFileAsset: vi.fn(async () => { throw new Error('gone'); }) }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => ({ token: 'x' }) } }));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => 'https://example.test' }));
vi.mock('@/sync/apiAccounts', () => ({ accountRequest: vi.fn() }));
vi.mock('@/sync/apiDingtalkForward', async (original) => ({
    ...(await original<typeof import('@/sync/apiDingtalkForward')>()),
    getDingtalkForwardTargets: state.getTargets,
    getDingtalkForwardReceipts: state.getReceipts,
    sendDingtalkForward: state.send,
    upsertSessionDingtalkReceipt: vi.fn(),
    decryptAndUploadSavedFileForDingtalk: state.upload,
    useMessageDingtalkReceipts: (_s: string, _m: string, enabled: boolean) => { state.receiptsEnabled.push(enabled); return enabled ? state.receipts : []; },
}));

import { MessageDingtalkForwardButton, MessageDingtalkReceipts } from '../../MessageDingtalkForwardButton.web';
import { DingtalkForwardDialog, DingtalkReceiptsDialog } from './DingtalkForwardDialog.web';
import { retryDingtalkReceipt } from './dingtalkForwardController';
import { buildForwardPreview, latestDeliveries, runForward, toggleParagraph, type ForwardRun } from './dingtalkForwardModel';

const FILE = '11111111-1111-4111-8111-111111111111';
const HEAVY = '22222222-2222-4222-8222-222222222222';
const TEXT = `## Summary\n\nFirst point.\n\nSecond point. [report](/saved-files/${FILE})`;
const files = new Map([[FILE, { id: FILE, name: 'report.csv', size: 2048, messageId: 'm1' }]]);
const person = (id: string, label: string, department = 'Design', extra = {}) => ({ kind: 'user', id, channel: 'company', label, username: id, department, avatarUrl: null, isSelf: false, ...extra });
const result = (r: any, status: 'sent' | 'failed', extra = {}) => ({ kind: r.kind, id: r.id, channel: r.channel, label: r.label ?? r.id, status, textSent: status === 'sent', filesSentCount: 0, filesFailedCount: 0, ...extra });
const receipt = (id: string, sentAt: number, recipients: any[], extra = {}) => ({ id, accountId: 'me', sessionId: 's1', messageId: 'm1', contentMode: 'full', note: null, title: 'x', fileNames: [], sentAt, recipients, ...extra });

let host: HTMLDivElement;
let root: Root;
const $ = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = async (id: string) => { const node = $(id); if (!node) throw new Error(`missing ${id}`); await act(async () => { node.click(); }); };
const type = async (id: string, value: string) => {
    const node = $(id) as HTMLTextAreaElement;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(node, value);
        node.dispatchEvent(new Event('input', { bubbles: true }));
    });
};
const render = async (node: React.ReactElement) => { await act(async () => { root.render(node); }); };
const open = (request: any = {}) => render(React.createElement(DingtalkForwardDialog, { request: { sessionId: 's1', messageId: 'm1', fullText: TEXT, savedFiles: files, ...request } }));

beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    vi.clearAllMocks();
    state.account = { dingtalkForward: true };
    state.receipts = [];
    state.receiptsEnabled = [];
    state.messages = [{ id: 'm1', kind: 'agent-text', text: TEXT, createdAt: 1 }];
    state.targets = {
        available: true,
        sender: { accountId: 'me', displayName: 'Robin', department: 'Product', selfTarget: person('me', 'Robin', 'Product', { isSelf: true }) },
        colleagues: [person('ann', 'Ann'), person('ben', 'Ben', 'Research')],
        groups: [{ kind: 'group', id: 'g1', channel: 'company', label: 'Launch room' }, { kind: 'group', id: 'g2', channel: 'personal', label: 'My robot group', isPersonalBot: true }],
        recent: [{ kind: 'group', id: 'g1', channel: 'company', label: 'Launch room', lastSentAt: 1 }],
        limits: { maxRecipients: 2, maxFiles: 5, maxFileBytes: 20 * 1024 * 1024, maxTotalFileBytes: 30 * 1024 * 1024 },
    };
    state.getTargets.mockImplementation(async () => state.targets);
    state.upload.mockImplementation(async ({ channel, fileId }: any) => ({ uploadToken: `tok-${channel}-${fileId.slice(0, 4)}` }));
    state.send.mockImplementation(async (payload: any) => ({ receipt: receipt(`r${state.send.mock.calls.length}`, 1, payload.recipients.map((r: any) => result(r, 'sent')), { contentMode: payload.contentMode }) }));
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });

describe('forward button', () => {
    it('stays away, and asks for no receipts, while the robot is off', async () => {
        state.account = { dingtalkForward: false };
        state.receipts = [receipt('r1', 1, [result(person('ann', 'Ann'), 'sent')])];
        await render(React.createElement(React.Fragment, null,
            React.createElement(MessageDingtalkForwardButton, { sessionId: 's1', messageId: 'm1', text: TEXT }),
            React.createElement(MessageDingtalkReceipts, { sessionId: 's1', messageId: 'm1' })));
        expect(host.textContent).toBe('');
        expect($('message-dingtalk-forward-button')).toBeNull();
        expect(state.receiptsEnabled).toEqual([false]);
    });

    it('opens one dialog, with the selection made in this message as the excerpt', async () => {
        await render(React.createElement('div', { 'data-lmc-message-id': 'm1' },
            React.createElement('p', { id: 'words' }, 'Only this sentence'),
            React.createElement(MessageDingtalkForwardButton, { sessionId: 's1', messageId: 'm1', text: TEXT })));
        const range = document.createRange();
        range.selectNodeContents(host.querySelector('#words')!);
        window.getSelection()!.addRange(range);
        const button = $('message-dingtalk-forward-button')!;
        await act(async () => { button.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
        const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
        button.dispatchEvent(down);
        expect(down.defaultPrevented).toBe(true);
        window.getSelection()!.removeAllRanges(); // a browser that drops it on focus
        await press('message-dingtalk-forward-button');
        expect(state.show.mock.calls[0][0].props.request).toMatchObject({ initialMode: 'excerpt', initialExcerpt: 'Only this sentence', fullText: TEXT });

        await press('message-dingtalk-forward-button');
        expect(state.show.mock.calls[1][0].props.request.initialMode).toBeUndefined();
        expect(state.hide).toHaveBeenCalledWith('modal-1');
    });
});

describe('forward dialog', () => {
    it('explains why forwarding is unavailable and leads to linking', async () => {
        state.targets = { ...state.targets, available: false, unavailableCode: 'dingtalk_not_bound' };
        await open();
        expect($('dingtalk-forward-unavailable')).not.toBeNull();
        expect($('dingtalk-forward-send')).toBeNull();
        await press('dingtalk-forward-open-settings');
        await vi.waitFor(() => expect(state.settings).toHaveBeenCalledWith('account'));
    });

    it('offers another try when the contacts do not load', async () => {
        state.getTargets.mockRejectedValueOnce(new Error('offline'));
        await open();
        await press('dingtalk-forward-reload');
        expect($('dingtalk-forward-send')).not.toBeNull();
    });

    it('picks people and groups, searches both, and stops at the limit', async () => {
        await open();
        expect(($('dingtalk-forward-send') as HTMLButtonElement).disabled).toBe(true);
        await type('dingtalk-forward-search', 'research');
        expect($('dingtalk-forward-target-ann')).toBeNull();
        await press('dingtalk-forward-target-ben');
        await type('dingtalk-forward-search', 'robot');
        expect($('dingtalk-forward-groups-hint')).not.toBeNull();
        expect($('dingtalk-forward-target-g2')!.textContent).toContain('Personal robot');
        await type('dingtalk-forward-search', '');
        await press('dingtalk-forward-self');
        expect($('dingtalk-forward-count')!.textContent).toBe('2/2 selected');
        expect(($('dingtalk-forward-target-ann') as HTMLButtonElement).disabled).toBe(true);
        await press('dingtalk-forward-remove-ben');
        await press('dingtalk-forward-recent-g1');
        expect($('dingtalk-forward-selected')!.textContent).toBe('MyselfLaunch room');
    });

    it('builds an excerpt from ticked paragraphs in reading order', async () => {
        await open({ initialMode: 'excerpt' });
        await press('dingtalk-forward-paragraph-p_1');
        await press('dingtalk-forward-paragraph-p_0');
        expect(($('dingtalk-forward-excerpt') as HTMLTextAreaElement).value).toBe('## Summary\n\nFirst point.');
        await press('dingtalk-forward-self');
        await press('dingtalk-forward-send');
        expect(state.send.mock.calls[0][0]).toMatchObject({ contentMode: 'excerpt', markdown: '## Summary\n\nFirst point.' });
        expect(state.send.mock.calls[0][0].uploads).toBeUndefined();
    });

    it('keeps files-only off without files and blocks a file over the limit', async () => {
        await open({ fullText: 'No files here', savedFiles: null });
        expect(($('dingtalk-forward-mode-files_only') as HTMLButtonElement).disabled).toBe(true);
        await act(async () => { root.unmount(); });
        root = createRoot(host);
        await open({ fullText: `${TEXT} /saved-files/${HEAVY}`, savedFiles: new Map([...files, [HEAVY, { id: HEAVY, name: 'video.mp4', size: 25 * 1024 * 1024, messageId: 'm1' }]]) });
        expect(($(`dingtalk-forward-file-${HEAVY}`) as HTMLButtonElement).disabled).toBe(true);
        expect($(`dingtalk-forward-file-${FILE}`)!.getAttribute('aria-checked')).toBe('true');
    });

    it('asks for a confirmation on sensitive content, and again when the recipients change', async () => {
        await open();
        await press('dingtalk-forward-self');
        await type('dingtalk-forward-full', 'password: hunter2hunter2');
        expect($('dingtalk-forward-sensitive')!.textContent).toContain('May contain a password or key');
        expect(($('dingtalk-forward-send') as HTMLButtonElement).disabled).toBe(true);
        await press('dingtalk-forward-confirm');
        expect(($('dingtalk-forward-send') as HTMLButtonElement).disabled).toBe(false);
        await press('dingtalk-forward-target-ann');
        expect(($('dingtalk-forward-send') as HTMLButtonElement).disabled).toBe(true);
        await type('dingtalk-forward-full', 'Nothing special');
        expect($('dingtalk-forward-sensitive')).toBeNull();
        await type('dingtalk-forward-note', 'password: hunter2hunter2');
        expect($('dingtalk-forward-sensitive')).not.toBeNull();
    });

    it('uploads each file once per robot, then retries only what failed without repeating the text', async () => {
        state.send.mockImplementationOnce(async (payload: any) => ({ receipt: receipt('first', 1, payload.recipients.map((r: any) => (r.id === 'g2'
            ? result(r, 'failed', { textSent: true, filesFailedCount: 1, errorCode: 'partial_file_failure' }) : result(r, 'sent')))) }));
        await open();
        await press('dingtalk-forward-self');
        await press('dingtalk-forward-tab-groups');
        await press('dingtalk-forward-target-g2');
        await press('dingtalk-forward-send');
        expect(state.upload.mock.calls.map(([input]) => input.channel)).toEqual(['company', 'personal']);
        expect(state.send.mock.calls[0][0].uploads).toHaveLength(2);
        expect($('dingtalk-forward-result-g2')!.textContent).toContain('The text arrived, but 1 file(s) did not');
        await press('dingtalk-forward-retry-failed');
        expect(state.upload).toHaveBeenCalledTimes(2);
        expect(state.send.mock.calls[1][0]).toMatchObject({ contentMode: 'files_only', recipients: [{ kind: 'group', id: 'g2', channel: 'personal' }] });
        expect(state.send.mock.calls[1][0].markdown).toBeUndefined();
        expect($('dingtalk-forward-retry-failed')).toBeNull();
        expect($('dingtalk-forward-results')!.textContent).toContain('Delivered to all 2');
    });

    it('sends nothing when an upload fails, and says which file', async () => {
        state.upload.mockRejectedValueOnce(Object.assign(new Error('no'), { status: 429, code: 'rate_limit' }));
        await open();
        await press('dingtalk-forward-self');
        await press('dingtalk-forward-send');
        expect(state.send).not.toHaveBeenCalled();
        expect($('dingtalk-forward-error')!.textContent).toContain('report.csv');
        expect($('dingtalk-forward-selected')!.textContent).toBe('Myself');
    });

    it('waits for the receipt when the answer times out instead of inviting a second copy', async () => {
        await open();
        await press('dingtalk-forward-self');
        vi.useFakeTimers();
        state.send.mockRejectedValueOnce(new DOMException('slow', 'TimeoutError'));
        state.getReceipts.mockResolvedValue({ receipts: [receipt('late', 2, [result(person('me', 'Robin'), 'sent')])] });
        await press('dingtalk-forward-send');
        await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
        expect($('dingtalk-forward-results')!.textContent).toContain('Delivered to all 1');
        expect(state.send).toHaveBeenCalledTimes(1);
    });
});

describe('request ids', () => {
    const ids = () => state.send.mock.calls.map(([payload]) => payload.requestId as string);
    const base = (over: Partial<ForwardRun> = {}): ForwardRun => ({
        sessionId: 's1', messageId: 'm1', mode: 'full', markdown: 'Hello', note: '', files: [...files.values()] as ForwardRun['files'], maxFileBytes: 1024 * 1024 * 20,
        recipients: [person('ann', 'Ann'), person('ben', 'Ben')] as ForwardRun['recipients'], tokens: new Map(), requestIds: new Map(), onProgress: () => {}, ...over,
    });

    it('gives every batch its own valid id, and a later send a new one', async () => {
        const run = base({ textDelivered: new Set(['user:company:ben']) });
        await runForward(run);
        expect(state.send.mock.calls.map(([payload]) => payload.contentMode)).toEqual(['full', 'files_only']);
        await runForward(run);
        expect(new Set(ids()).size).toBe(4);
        for (const id of ids()) expect(id).toMatch(/^[A-Za-z0-9._:-]{8,128}$/);
    });

    it('takes a new id with fresh upload tokens, which are different content to the server', async () => {
        let round = 0;
        state.upload.mockImplementation(async () => ({ uploadToken: `tok-${++round}` }));
        state.send.mockRejectedValueOnce(Object.assign(new Error('expired'), { status: 400, code: 'upload_token_invalid' }));
        await runForward(base());
        expect(state.send.mock.calls.map(([payload]) => payload.uploads[0].uploadToken)).toEqual(['tok-1', 'tok-2']);
        expect(new Set(ids()).size).toBe(2);
    });

    it('repeats the id after an unknown outcome, so the server cannot deliver the batch twice', async () => {
        vi.useFakeTimers();
        state.getReceipts.mockResolvedValue({ receipts: [] });
        state.send.mockRejectedValueOnce(new DOMException('slow', 'TimeoutError'));
        const run = base();
        const lost = expect(runForward(run)).rejects.toMatchObject({ code: 'outcome_unknown' });
        await vi.runAllTimersAsync();
        await lost;
        await runForward(run);
        await runForward({ ...run, note: 'Please look' });
        const [first, retry, edited] = ids();
        expect(retry).toBe(first);
        expect(edited).not.toBe(first);
    });

    it('drops the id after a clear refusal', async () => {
        state.send.mockRejectedValueOnce(Object.assign(new Error('busy'), { status: 429, code: 'rate_limit' }));
        const run = base();
        await expect(runForward(run)).rejects.toMatchObject({ code: 'rate_limit' });
        await runForward(run);
        expect(new Set(ids()).size).toBe(2);
    });
});

describe('receipts', () => {
    const ann = person('ann', 'Ann');
    const ben = person('ben', 'Ben');

    it('shows the latest outcome per recipient under the reply', async () => {
        state.receipts = [receipt('r2', 2, [result(ben, 'sent')]), receipt('r1', 1, [result(ann, 'sent'), result(ben, 'failed')])];
        await render(React.createElement(MessageDingtalkReceipts, { sessionId: 's1', messageId: 'm1' }));
        expect($('message-dingtalk-receipts')!.textContent).toContain('Sent to Ben, Ann');
        expect($('message-dingtalk-receipts')!.textContent).not.toContain('failed');
        expect(latestDeliveries(state.receipts)).toHaveLength(2);
    });

    it('lists every send and retries with only the recipients that were missed', async () => {
        state.receipts = [receipt('r1', 1, [result(ann, 'sent'), result(ben, 'failed', { errorCode: 'recipient_unavailable' })], { note: 'Please read', fileNames: ['report.zip'] })];
        await render(React.createElement(DingtalkReceiptsDialog, { sessionId: 's1', messageId: 'm1', onRetry: retryDingtalkReceipt }));
        expect($('dingtalk-receipt-r1')!.textContent).toContain('not linked to DingTalk');
        expect($('dingtalk-receipt-r1')!.textContent).toContain('Please read');
        await press('dingtalk-receipt-retry-r1');
        expect(state.show.mock.calls[0][0].props.request).toMatchObject({ initialMode: 'full', initialNote: 'Please read', fullText: TEXT, initialRecipients: [{ id: 'ben' }], initialTextDelivered: [] });
    });
});

describe('forward text', () => {
    const paragraphs = [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }];

    it('keeps hand edits when a paragraph is ticked or unticked', () => {
        const added = toggleParagraph('mine', paragraphs, new Set(), 'b');
        expect(added.excerpt).toBe('mine\n\nB');
        expect(toggleParagraph(added.excerpt, paragraphs, added.picked, 'b').excerpt).toBe('mine');
    });

    it('previews the sender, the note, tables as lists and links as attachments', () => {
        const preview = buildForwardPreview({ senderName: 'Robin', department: 'Product', note: 'Hi', mode: 'full', markdown: `| Name | Size |\n| --- | --- |\n| Bag | 3 |\n\n[report](/saved-files/${FILE})`, files: [{ id: FILE, name: 'report.csv', size: 1 }] });
        expect(preview).toContain('**Robin · Product**');
        expect(preview).toContain('Hi');
        expect(preview).toContain('- **Bag** · Size: 3');
        expect(preview).toContain('《report.csv》');
        expect(preview).not.toContain('saved-files');
    });
});
