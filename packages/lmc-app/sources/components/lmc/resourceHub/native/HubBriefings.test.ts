// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ token: 'a', fetch: vi.fn(), push: vi.fn(), read: vi.fn() }));
vi.mock('react-native', async () => {
    const R = await import('react');
    const box = ({ children, testID, onPress, accessibilityLabel, horizontal, style }: any) => R.createElement(onPress ? 'button' : 'div', { 'data-testid': testID, 'data-width': style?.width, 'data-line': style?.borderLeftWidth, 'data-horizontal': horizontal ? 'true' : undefined, onClick: onPress, 'aria-label': accessibilityLabel }, children);
    return { Platform: { OS: 'web', select: (options: any) => options.web }, View: box, ScrollView: box, Text: box, Pressable: box, Image: () => null };
});
vi.mock('@expo/vector-icons', async () => { const R = await import('react'); return { Ionicons: ({ name }: any) => R.createElement('i', { 'data-icon': name }) }; });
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
const show = (active = true, width = 1200) => act(async () => { root.render(React.createElement(HubBriefings, { width, active })); });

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

    describe('with a single issue', () => {
        const kpis = ['Runs', 'People', 'Hours', 'Saved', 'Extra'].map((label, index) => ({ label, value: `${index + 1}0`, unit: index === 0 ? 'a day' : undefined }));
        const alone = (over = {}) => state.fetch.mockResolvedValue({ canViewLounge: false, issues: [issue('7', 7, { isRead: false, subtitle: 'What changed', kpis, ...over })] });
        const card = () => $('hub-briefing-7')!;
        const figures = () => [...($('hub-briefing-kpis-7')?.children ?? [])].map((item) => item.textContent);

        it('fill a wide shelf with the summary and up to four key figures', async () => {
            alone();
            await show(true, 1152);
            expect(card().dataset.width).toBe('1128');
            expect($('hub-briefing-subtitle-7')!.textContent).toBe('What changed');
            expect(figures()).toEqual(['10 a dayRuns', '20People', '30Hours', '40Saved']);
            expect(card().querySelector('[data-icon="chevron-forward"]')).not.toBeNull();
            expect($('hub-briefing-unread-7')).not.toBeNull();
            expect(card().getAttribute('aria-label')).toContain('Issue 7, unread');
            await act(async () => { card().click(); });
            expect(state.push).toHaveBeenCalledWith({ pathname: '/briefings/[id]', params: { id: '7' } });
        });
        it('show fewer figures as the shelf gets narrower', async () => {
            alone();
            for (const [width, count] of [[1120, 4], [1119, 3], [940, 3], [939, 2], [820, 2], [760, 2], [759, 0], [560, 0]]) {
                await show(true, width);
                expect([width, card().dataset.width, figures().length]).toEqual([width, String(width - 24), count]);
                expect($('hub-briefing-subtitle-7')).not.toBeNull();
            }
        });
        it('stay compact on a phone', async () => {
            alone();
            await show(true, 358);
            expect(card().dataset.width).toBe('334');
            expect([$('hub-briefing-subtitle-7'), $('hub-briefing-kpis-7'), card().querySelector('[data-icon]')]).toEqual([null, null, null]);
            expect($('hub-briefing-unread-7')).not.toBeNull();
        });
        it('leave no line or gap behind where the summary or the figures are missing', async () => {
            for (const over of [{ subtitle: undefined, kpis: undefined }, { subtitle: ' ', kpis: [] }, { kpis: [{ label: '', value: '1' }, { label: 'Runs', value: ' ' }], subtitle: undefined }]) {
                alone(over);
                await act(async () => { await loadPublicBriefings(true); });
                await show(true, 1152);
                expect(card().textContent).toContain('Issue 7');
                expect([$('hub-briefing-subtitle-7'), $('hub-briefing-kpis-7'), card().querySelector('[data-line]')]).toEqual([null, null, null]);
            }
        });
    });
    it('keep to one sliding row of small cards from two issues on', async () => {
        const more = { subtitle: 'What changed', kpis: [{ label: 'Runs', value: '12' }] };
        state.fetch.mockResolvedValue({ canViewLounge: false, issues: [1, 2, 3, 4, 5].map((at) => issue(String(at), at, more)) });
        await show(true, 1152);
        const row = $('hub-briefings-row')!;
        expect(row.dataset.horizontal).toBe('true');
        expect([...row.children].map((item) => (item as HTMLElement).dataset.width)).toEqual(['280', '280', '280', '280', '280']);
        expect(row.querySelector('[data-testid^="hub-briefing-kpis"],[data-testid^="hub-briefing-subtitle"]')).toBeNull();
        await act(async () => { usePublicBriefingsStore.setState({ issues: [issue('1', 1, more), issue('2', 2, more)] }); });
        await show(true, 1152);
        expect([...row.children].map((item) => (item as HTMLElement).dataset.width)).toEqual(['420', '420']);
    });
});
