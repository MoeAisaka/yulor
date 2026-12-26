// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ id: 'one', account: {} as any, back: vi.fn(), replace: vi.fn(), canGoBack: false, history: undefined as any, issue: vi.fn(), overview: vi.fn(), reader: null as any }));
vi.mock('react-native', () => ({ View: ({ children, testID }: any) => React.createElement('div', { 'data-testid': testID }, children), ActivityIndicator: () => null }));
vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
const router = { back: state.back, replace: state.replace, canGoBack: () => state.canGoBack, setParams: vi.fn() };
const navigation = { getState: () => state.history };
vi.mock('expo-router', () => ({ useNavigation: () => navigation, useRouter: () => router, useLocalSearchParams: () => ({ id: state.id }) }));
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => ({ token: 'test' }) } }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => state.account }));
vi.mock('@/sync/apiBriefings', () => ({ fetchBriefingIssue: state.issue, fetchBriefingsOverview: state.overview, markBriefingIssueRead: vi.fn() }));
vi.mock('@/components/lmc/briefings/loungeTheme', () => ({ isZh: () => false, useLoungePalette: () => ({}) }));
vi.mock('@/components/lmc/briefings/ExecutiveLounge', () => ({ Notice: ({ title, onPress }: any) => React.createElement('button', { 'data-testid': 'notice', onClick: onPress }, title) }));
vi.mock('@/components/lmc/briefings/BriefingReaderModal', () => ({ BriefingReaderModal: (props: any) => { state.reader = props; return React.createElement('div', { 'data-testid': 'reader' }, props.issue.title); } }));

import Screen from '@/app/(app)/briefings/[id]';
import { useBriefingsStore, usePublicBriefingsStore } from './briefingsStore';

const issue = (id: string, over = {}) => ({ id, title: `Issue ${id}`, status: 'published', publishedAt: 1, issueNumber: id, ...over });
const linked = [{ id: 'r1', name: 'Audit' }];
let host: HTMLDivElement;
let root: Root;
const $ = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const show = () => act(async () => { root.render(React.createElement(Screen, { key: Math.random() })); });

beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    Object.assign(state, { id: 'one', canGoBack: false, history: undefined, reader: null, account: { loaded: true, canViewBriefings: false } });
    state.issue.mockResolvedValue({ canViewLounge: false, canManage: false, issue: issue('one', { linkedResources: linked }) });
    state.overview.mockResolvedValue({ issues: [issue('two', { publishedAt: 2 }), issue('one')], sharedKnowledge: { enabled: true } });
    useBriefingsStore.setState({ token: null, overview: null, error: null, fetchedAt: 0 });
    usePublicBriefingsStore.setState({ token: null, issues: [], fetchedAt: 0 });
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });

describe('/briefings/[id]', () => {
    it('opens an issue for everyone to a member who has no Reading Room, without asking for the room', async () => {
        await show();
        expect($('reader')!.textContent).toBe('Issue one');
        expect(state.overview).not.toHaveBeenCalled();
        expect([state.reader.issue.linkedResources, state.reader.issues.length, state.reader.sharedKnowledge]).toEqual([linked, 1, false]);
        state.reader.onClose();
        expect(state.replace).toHaveBeenLastCalledWith('/new');
        state.canGoBack = true;
        state.reader.onClose();
        expect(state.back).toHaveBeenCalledOnce();
    });
    it('leads a member back to the resource center, with the other issues for everyone a page away', async () => {
        state.account = { loaded: true, canViewBriefings: false, resourceHub: true, nativeResourceHub: true };
        usePublicBriefingsStore.setState({ issues: [issue('one'), issue('two', { publishedAt: 2 })] as any });
        await show();
        expect(state.reader.issues.map((item: any) => item.id)).toEqual(['two', 'one']);
        state.reader.onClose();
        expect(state.replace).toHaveBeenLastCalledWith('/resources');
        // Opened from a link: the landing page beneath is no place to go back to.
        Object.assign(state, { canGoBack: true, history: { index: 1, routes: [{ name: 'index' }, { name: 'briefings/[id]' }] } });
        state.reader.onClose();
        expect(state.back).not.toHaveBeenCalled();
        expect(state.replace).toHaveBeenCalledTimes(2);
        state.history = { index: 2, routes: [{ name: 'index' }, { name: 'resources/index' }, { name: 'briefings/[id]' }] };
        state.reader.onClose();
        expect(state.back).toHaveBeenCalledOnce();
    });
    it('shows an executive the shelf around it, and brings the documents in', async () => {
        state.account = { loaded: true, canViewBriefings: true };
        let answer = (_value: unknown) => {};
        state.issue.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
        await show();
        expect([state.reader.issue.id, state.reader.issue.linkedResources]).toEqual(['one', undefined]);
        await act(async () => { answer({ canViewLounge: true, canManage: false, issue: issue('one', { title: 'Older copy', linkedResources: linked }) }); });
        expect([state.reader.issue.title, state.reader.issue.linkedResources, state.reader.issues.map((item: any) => item.id), state.reader.sharedKnowledge]).toEqual(['Issue one', linked, ['two', 'one'], true]);
        state.reader.onClose();
        expect(state.replace).toHaveBeenLastCalledWith('/briefings');
    });
    it('says so when it is not for this member, and leads on', async () => {
        state.issue.mockRejectedValue(Object.assign(new Error('no'), { status: 404 }));
        await show();
        expect($('notice')!.textContent).toBe('lmc.lounge.notOpen');
        $('notice')!.click();
        expect(state.replace).toHaveBeenLastCalledWith('/new');
    });
    it('tries again by itself while the server is away', async () => {
        vi.useFakeTimers();
        state.issue.mockRejectedValueOnce(new Error('offline'));
        await show();
        expect($('notice')!.textContent).toContain('unreachable');
        await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
        expect($('reader')).toBeTruthy();
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(state.issue).toHaveBeenCalledTimes(2);
    });
});
