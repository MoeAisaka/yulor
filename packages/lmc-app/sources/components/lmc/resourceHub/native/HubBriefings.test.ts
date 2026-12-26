// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ token: 'a', fetch: vi.fn(), push: vi.fn(), read: vi.fn() }));
vi.mock('react-native', async () => {
    const R = await import('react');
    const box = ({ children, testID, onPress, accessibilityLabel }: any) => R.createElement(onPress ? 'button' : 'div', { 'data-testid': testID, onClick: onPress, 'aria-label': accessibilityLabel }, children);
    return { Platform: { OS: 'web', select: (options: any) => options.web }, View: box, ScrollView: box, Text: box, Pressable: box, Image: () => null };
});
vi.mock('expo-router', () => ({ useRouter: () => ({ push: state.push }) }));
vi.mock('@/components/InteractionPressable', async () => ({ InteractionPressable: (await import('react-native')).Pressable }));
vi.mock('@/components/StyledText', async () => ({ Text: (await import('react-native')).Text }));
vi.mock('@/text', () => ({ t: (key: string) => key.split('.').pop() }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => ({ token: state.token }) } }));
vi.mock('@/sync/apiBriefings', () => ({ fetchPublicBriefingIssues: state.fetch, fetchBriefingsOverview: vi.fn(), markBriefingIssueRead: state.read }));
vi.mock('../../briefings/loungeTheme', () => ({ print: {}, webData: () => ({}), useBriefingImage: () => ({ src: null, width: 0, height: 0, state: 'none' }) }));
vi.mock('./hubTheme', () => ({ useHubPalette: () => ({}), medium: {}, plain: {}, digits: {} }));

import { loadPublicBriefings, markRead, usePublicBriefingsStore } from '../../briefings/briefingsStore';
import { HubBriefings } from './HubBriefings';

const issue = (id: string, publishedAt: number, over = {}) => ({ id, issueNumber: id, periodLabel: 'Week', title: `Issue ${id}`, status: 'published', publishedAt, isRead: true, ...over }) as any;
let host: HTMLDivElement;
let root: Root;
const $ = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const show = (active = true) => act(async () => { root.render(React.createElement(HubBriefings, { width: 1200, active })); });

beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    state.token = 'a';
    usePublicBriefingsStore.setState({ token: null, issues: [], fetchedAt: 0 });
    state.fetch.mockResolvedValue({ canViewLounge: false, issues: [issue('1', 1), issue('2', 2, { isRead: false })] });
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('weekly reports in the resource center', () => {
    it('stand newest first and open on their own page', async () => {
        await show();
        expect([...host.querySelectorAll('button')].map((item) => item.dataset.testid)).toEqual(['hub-briefing-2', 'hub-briefing-1']);
        expect([$('hub-briefing-unread-2') !== null, $('hub-briefing-unread-1')]).toEqual([true, null]);
        await act(async () => { $('hub-briefing-2')!.click(); });
        expect(state.push).toHaveBeenCalledWith({ pathname: '/briefings/[id]', params: { id: '2' } });
    });
    it('draw nothing at all while there are none, or on a server without them', async () => {
        state.fetch.mockResolvedValueOnce({ canViewLounge: false, issues: [] });
        await show();
        expect(host.innerHTML).toBe('');
        state.fetch.mockRejectedValueOnce(Object.assign(new Error('no'), { status: 404 }));
        await act(async () => { await loadPublicBriefings(true); });
        expect(host.innerHTML).toBe('');
    });
    it('are asked for only while the page is looked at', async () => {
        await show(false);
        expect(state.fetch).not.toHaveBeenCalled();
        await show(true);
        await show(false);
        await show(true);
        expect(state.fetch).toHaveBeenCalledOnce();
    });
    it('never pass from one account to the next', async () => {
        await show();
        let answer = (_value: unknown) => {};
        state.fetch.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
        state.token = 'b';
        await act(async () => { void loadPublicBriefings(); });
        expect(host.innerHTML).toBe('');
        state.token = 'c';
        await act(async () => { void loadPublicBriefings(); answer({ issues: [issue('9', 9)] }); });
        expect($('hub-briefing-9')).toBeNull();
    });
    it('lose the unread mark once opened', async () => {
        state.read.mockResolvedValue({ ok: true, readAt: 5, openCount: 1, unreadCount: 0 });
        await show();
        await act(async () => { await markRead(issue('2', 2, { isRead: false })); });
        expect($('hub-briefing-unread-2')).toBeNull();
    });
});
