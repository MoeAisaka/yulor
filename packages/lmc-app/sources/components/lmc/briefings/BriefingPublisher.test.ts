// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ account: {} as any, patch: vi.fn(), upsert: vi.fn(), targets: vi.fn(), send: vi.fn(), copy: vi.fn(async (_text: string) => true), toast: vi.fn(), settings: vi.fn(), upload: vi.fn(), overview: null as any }));
vi.mock('react-native', async () => {
    const R = await import('react');
    const box = ({ children, testID, onPress, disabled, accessibilityState }: any) => R.createElement(onPress ? 'button' : 'div', { 'data-testid': testID, onClick: onPress, disabled, 'data-checked': accessibilityState?.checked }, children);
    return {
        Platform: { OS: 'web', select: (options: any) => options.web }, View: ({ onLayout, ...props }: any) => { R.useEffect(() => { onLayout?.({ nativeEvent: { layout: { width: 688, height: 310 } } }); }, []); return box(props); }, ScrollView: box, Image: Object.assign(({ testID }: any) => R.createElement('i', { 'data-testid': testID }), { getSize: (_src: string, done: any) => done(1000, 500) }), ActivityIndicator: () => null, Pressable: box, Text: box, useWindowDimensions: () => ({ width: 1440, height: 900 }),
        TextInput: ({ testID, value, onChangeText, maxLength }: any) => R.createElement('input', { 'data-testid': testID, value, maxLength, onChange: (event: any) => onChangeText(event.target.value) }),
    };
});
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: {} } }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('expo-linear-gradient', () => ({ LinearGradient: () => null }));
vi.mock('expo-clipboard', () => ({ setStringAsync: state.copy }));
vi.mock('@/components/InteractionPressable', async () => ({ InteractionPressable: (await import('react-native')).Pressable }));
vi.mock('@/components/StyledText', async () => ({ Text: (await import('react-native')).Text }));
vi.mock('@/components/ui/BusySlot', () => ({ BusySlot: ({ children }: any) => children }));
vi.mock('@/components/ui/tokens', () => ({ lmcColors: () => ({}), uiTones: () => ({ danger: { fg: 'red' } }), uiDangerSolid: () => ({}) }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/utils/personalizationFontAssets', () => ({ loadUIFont: vi.fn() }));
vi.mock('@/text', () => ({ t: (key: string, values?: object) => key.split('.').pop() + (values ? `:${Object.values(values).join()}` : ''), getCurrentLanguage: () => 'en', isChineseLanguage: () => false }));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => 'https://server.example' }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => ({ token: 'test' }) } }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => state.account }));
vi.mock('@/sync/apiBriefings', () => ({
    BRIEFING_LIMITS: { linkedResources: 12, dmRecipients: 30, dmNote: 300, dmLinkHint: 48 }, patchBriefingIssue: state.patch, upsertBriefingIssue: state.upsert, deleteBriefingIssue: vi.fn(), uploadBriefingAsset: state.upload, updateBriefingSettings: state.settings, fetchPublicBriefingIssues: async () => ({ canViewLounge: true, issues: [] }),
    fetchBriefingsOverview: async () => state.overview, markBriefingIssueRead: vi.fn(), fetchBriefingDmTargets: state.targets, sendBriefingDm: state.send,
    useBriefingAssetUrl: (url: string | null) => (url?.startsWith('data:') ? url : null), isBriefingAssetUrl: () => false, resolveBriefingAssetBlobUrl: async () => null,
}));
vi.mock('@/sync/apiNativeHub', () => {
    const store = { error: null, library: { resources: Array.from({ length: 14 }, (_, index) => ({ id: `r${index}`, name: `Report ${index}`, project: 'Shop', type: 'Report', updatedAt: index, archived: index === 13 })) } };
    return { useNativeHubStore: (pick: any) => pick(store), loadHubLibrary: async () => {} };
});
vi.mock('../Toast', () => ({ showToast: state.toast }));
vi.mock('../useVoiceDictation', () => ({ useVoiceDictation: () => ({ available: false, engine: null, phase: 'idle', startedAt: null, errorKey: null, toggle: vi.fn(), cancel: vi.fn(), clearError: vi.fn() }) }));
vi.mock('../UtilityDialog', () => ({ UtilityDialog: ({ children }: any) => children }));

import { BriefingPublisherDialog } from './BriefingPublisherDialog';
import { useBriefingsStore } from './briefingsStore';

const issue = (over = {}) => ({ id: 'one', issueNumber: '1', periodLabel: 'Week 1', title: 'First', status: 'published', kpis: [], digitalStaff: [], highlights: [], askPrompts: [], audience: 'all', linkedResourceIds: [], coverImageUrl: '/c.png', publishedAt: 1, createdAt: 1, updatedAt: 1, isRead: true, readAt: 1, ...over });
const person = (accountId: string, over = {}) => ({ accountId, displayName: accountId.toUpperCase(), department: 'Design', isSelf: false, isExecutive: false, ...over });
let host: HTMLDivElement;
let root: Root;
const $ = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = (id: string) => act(async () => { $(id)!.click(); });
const type = (id: string, text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call($(id), text);
    $(id)!.dispatchEvent(new Event('input', { bubbles: true }));
});
const show = async (over = {}) => {
    state.overview = { canManage: true, issues: [issue(over)] };
    useBriefingsStore.setState({ token: 'test', overview: state.overview, error: null, fetchedAt: Date.now() });
    await act(async () => { root.render(React.createElement(BriefingPublisherDialog)); });
};

beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    state.account = { resourceHub: true, nativeResourceHub: true };
    state.targets.mockResolvedValue({ available: true, colleagues: [person('me', { isSelf: true, isExecutive: true }), person('ada'), person('ben', { isExecutive: true, department: 'Sales' })] });
    state.patch.mockImplementation(async (_id: string, fields: object) => { const saved = issue(fields); state.overview = { canManage: true, issues: [saved] }; return { ok: true, issue: saved }; });
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('publishing', () => {
    it('is for everyone unless it is narrowed, and says what it is based on', async () => {
        await show();
        expect([$('publisher-audience-all')!.dataset.checked, $('publisher-audience-executives')!.dataset.checked]).toEqual(['true', 'false']);
        await press('publisher-audience-executives');
        await press('publisher-linked-pick');
        // Archived entries are not offered, and twelve is the most.
        expect($('publisher-link-r13')).toBeNull();
        await type('publisher-linked-search', 'report 2');
        expect($('publisher-link-r3')).toBeNull();
        await type('publisher-linked-search', '');
        for (let index = 0; index < 13; index += 1) await press(`publisher-link-r${index}`);
        expect($('publisher-linked-r12')).toBeNull();
        await press('publisher-unlink-r0');
        await press('publisher-publish');
        expect(state.patch).toHaveBeenCalledWith('one', expect.objectContaining({ audience: 'executives', linkedResourceIds: Array.from({ length: 11 }, (_, index) => `r${index + 1}`) }));
    });
    it('offers no documents without a resource center, and keeps those already linked', async () => {
        state.account = { resourceHub: false };
        await show({ linkedResourceIds: ['r1'] });
        expect($('publisher-linked')).toBeNull();
        await type('publisher-title', 'Second');
        await press('publisher-publish');
        expect(state.patch.mock.lastCall![1].linkedResourceIds).toEqual(['r1']);
    });
    it('copies the address of the issue', async () => {
        await show();
        await press('publisher-copy-link');
        expect(state.copy).toHaveBeenCalledWith(`${window.location.origin}/briefings/one`);
        expect(state.toast).toHaveBeenCalledWith('copied', 'success');
    });
});

describe('sending privately in DingTalk', () => {
    it('waits for a published, saved issue', async () => {
        await show({ status: 'draft' });
        expect([($('publisher-dm') as HTMLButtonElement).disabled, $('publisher-dm-wait')!.textContent]).toEqual([true, 'dmPublishFirst']);
        await show();
        await type('publisher-title', 'Changed');
        expect([($('publisher-dm') as HTMLButtonElement).disabled, $('publisher-dm-wait')!.textContent]).toEqual([true, 'dmSaveFirst']);
        expect(state.targets).not.toHaveBeenCalled();
    });
    it('previews to oneself, with the cover unless it is switched off, and knows no groups', async () => {
        state.send.mockResolvedValue({ ok: true, coverEmbedded: false, sentCount: 1, failedCount: 0, results: [{ accountId: 'me', displayName: 'ME', status: 'sent' }] });
        await show();
        await press('publisher-dm');
        expect($('publisher-dm-to-me')).toBeNull();
        expect($('publisher-dm-panel')!.textContent).not.toMatch(/groups/i);
        await press('publisher-dm-self');
        expect(state.send).toHaveBeenLastCalledWith('one', { recipientAccountIds: ['me'], includeCover: true });
        expect($('publisher-dm-no-cover')).toBeTruthy();
        await press('publisher-dm-cover');
        await press('publisher-dm-self');
        expect(state.send).toHaveBeenLastCalledWith('one', { recipientAccountIds: ['me'], includeCover: false });
        expect($('publisher-dm-no-cover')).toBeNull();
    });
    it('says who has it, and sends again only to whoever has not', async () => {
        state.send.mockResolvedValue({ ok: true, coverEmbedded: true, sentCount: 1, failedCount: 1, results: [{ accountId: 'ada', displayName: 'ADA', status: 'sent' }, { accountId: 'ben', displayName: 'BEN', status: 'failed', errorCode: 'dingtalk_network_error' }] });
        await show();
        await press('publisher-dm');
        expect(($('publisher-dm-send') as HTMLButtonElement).disabled).toBe(true);
        await press('publisher-dm-to-ada');
        await press('publisher-dm-to-ben');
        await type('publisher-dm-note', ' Have a look ');
        await press('publisher-dm-send');
        expect(state.send).toHaveBeenLastCalledWith('one', { recipientAccountIds: ['ada', 'ben'], note: 'Have a look', includeCover: true });
        expect([$('publisher-dm-result-ada')!.textContent, $('publisher-dm-result-ben')!.textContent]).toEqual(['ADAdelivered', 'BENerrNetwork']);
        expect($('publisher-dm-send')!.textContent).toBe('dmSend:1');
        await press('publisher-dm-send');
        expect(state.send.mock.lastCall![1].recipientAccountIds).toEqual(['ben']);
        // No answer at all: it may have arrived, so nothing is claimed.
        state.send.mockRejectedValue(new Error('timeout'));
        await press('publisher-dm-to-ada');
        await press('publisher-dm-send');
        expect($('publisher-dm-error')!.textContent).toBe('errUnknown');
    });
    it('sets what stands after the link, shows it as it is typed, and takes it away again', async () => {
        await show();
        await press('publisher-dm');
        // An older server knows no such setting.
        expect($('publisher-dm-link')).toBeNull();
        await act(async () => { useBriefingsStore.setState({ overview: { ...state.overview, dmLinkHint: null } }); });
        const field = () => $('publisher-dm-link-hint') as HTMLInputElement;
        const save = () => $('publisher-dm-link-save') as HTMLButtonElement;
        expect([field().value, field().maxLength, save().disabled]).toEqual(['', 48, true]);
        expect($('publisher-dm-link-preview')!.textContent).toBe('dmLinkPreview dmLinkPlain');
        await type('publisher-dm-link-hint', ' office network ');
        expect($('publisher-dm-link-preview')!.textContent).toBe('dmLinkPreview dmLinkWith:office network');
        state.settings.mockRejectedValueOnce(new Error('no'));
        await press('publisher-dm-link-save');
        expect([$('publisher-dm-link-error')!.textContent, field().value]).toEqual(['no', ' office network ']);
        state.settings.mockResolvedValueOnce({ ok: true, backdrop: null, dmLinkHint: 'office network' });
        await press('publisher-dm-link-save');
        expect(state.settings).toHaveBeenLastCalledWith({ dmLinkHint: 'office network' });
        expect([useBriefingsStore.getState().overview!.dmLinkHint, field().value, save().disabled, $('publisher-dm-link-error')]).toEqual(['office network', 'office network', true, null]);
        state.settings.mockResolvedValueOnce({ ok: true, backdrop: null, dmLinkHint: null });
        await type('publisher-dm-link-hint', '');
        await press('publisher-dm-link-save');
        expect(state.settings).toHaveBeenLastCalledWith({ dmLinkHint: null });
        expect(useBriefingsStore.getState().overview!.dmLinkHint).toBeNull();
    });
    it('offers an issue for executives to executives only', async () => {
        await show({ audience: 'executives' });
        await press('publisher-dm');
        expect([($('publisher-dm-to-ada') as HTMLButtonElement).disabled, ($('publisher-dm-to-ben') as HTMLButtonElement).disabled]).toEqual([true, false]);
    });
    it('says when there is no robot, and when the list did not come', async () => {
        state.targets.mockResolvedValueOnce({ available: false, colleagues: [] });
        await show();
        await press('publisher-dm');
        expect($('publisher-dm-off')).toBeTruthy();
        await press('publisher-dm');
        state.targets.mockRejectedValueOnce(new Error('off'));
        await press('publisher-dm');
        await press('publisher-dm-retry');
        expect($('publisher-dm-self')).toBeTruthy();
    });
});

describe('the picture behind the Reading Room', () => {
    const saved = { imageFile: 'a.png', imageUrl: 'data:image/png;base64,a', opacity: 0.12, blurPx: 18 };
    const room = async (backdrop: object | null) => {
        await show();
        state.overview = { ...state.overview, backdrop };
        await act(async () => { useBriefingsStore.setState({ overview: state.overview }); });
        await press('publisher-backdrop');
    };
    beforeEach(() => {
        state.settings.mockImplementation(async ({ backdrop }: any) => {
            const next = backdrop && { ...backdrop, imageUrl: 'data:image/png;base64,a' };
            state.overview = { ...state.overview, backdrop: next };
            return { ok: true, backdrop: next };
        });
    });
    it('is tried out first and saved only on request, with no address of its own', async () => {
        await room(saved);
        expect($('lounge-backdrop')).toBeTruthy();
        expect(($('backdrop-save') as HTMLButtonElement).disabled).toBe(true);
        await press('backdrop-opacity-16%');
        await press('backdrop-blur-28px');
        expect(state.settings).not.toHaveBeenCalled();
        await press('backdrop-save');
        expect(state.settings.mock.calls).toEqual([[{ backdrop: { imageFile: 'a.png', opacity: 0.16, blurPx: 28 } }]]);
        expect(useBriefingsStore.getState().overview!.backdrop).toMatchObject({ opacity: 0.16, blurPx: 28 });
        expect(($('backdrop-save') as HTMLButtonElement).disabled).toBe(true);
    });
    it('can be taken away', async () => {
        await room(saved);
        await press('backdrop-clear');
        expect($('lounge-backdrop')).toBeNull();
        await press('backdrop-save');
        expect(state.settings).toHaveBeenCalledWith({ backdrop: null });
        expect(useBriefingsStore.getState().overview!.backdrop).toBeNull();
    });
    it('says why it was not saved and keeps the choice', async () => {
        await room(saved);
        state.settings.mockRejectedValueOnce(new Error('Too many requests'));
        await press('backdrop-opacity-8%');
        await press('backdrop-save');
        expect($('backdrop-status')!.textContent).toBe('Too many requests');
        expect(($('backdrop-save') as HTMLButtonElement).disabled).toBe(false);
    });
    it('leaves what was typed for an issue alone', async () => {
        await show();
        await type('publisher-title', 'Half written');
        await press('publisher-backdrop');
        expect($('publisher-title')).toBeNull();
        await press('publisher-backdrop');
        expect(($('publisher-title') as HTMLInputElement).value).toBe('Half written');
    });
});
