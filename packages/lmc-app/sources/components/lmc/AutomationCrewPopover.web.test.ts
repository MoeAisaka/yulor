// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ missions: [] as unknown[], routines: [] as unknown[], specialists: [] as unknown[], full: 0, navigate: vi.fn(), hub: vi.fn(), recruit: vi.fn(), mission: vi.fn(), specialistsHub: vi.fn() }));
vi.mock('react-native', () => {
    const dom = React.forwardRef(({ children, testID, onMouseEnter, onMouseLeave, onClick, onKeyDown, onFocus, onBlur, role, 'aria-label': label }: any, ref: any) =>
        React.createElement('div', { ref, 'data-testid': testID, onMouseEnter, onMouseLeave, onClick, onKeyDown, onFocus, onBlur, role, 'aria-label': label }, children));
    return { View: dom, ScrollView: dom, Platform: { OS: 'web' } };
});
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: { surface: '#fff', text: '#000', textSecondary: '#666' } } }) }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: ({ children, testID, onPress, accessibilityLabel }: any) => React.createElement('button', { 'data-testid': testID, onClick: onPress, 'aria-label': accessibilityLabel }, children) }));
vi.mock('@/components/StyledText', () => ({ Text: ({ children }: any) => React.createElement('span', null, children) }));
vi.mock('@/components/ui/tokens', () => ({ uiFont: {}, uiRadius: {}, uiTones: () => new Proxy({}, { get: () => ({ fg: 'x' }) }) }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/hooks/useLayoutWindowDimensions', () => ({ useLayoutWindowDimensions: () => ({ width: 1440, height: 900 }) }));
vi.mock('@/hooks/useNavigateToSession', () => ({ useNavigateToSession: () => state.navigate }));
vi.mock('@/sync/apiSpecialists', () => ({ useSpecialistsStore: () => { state.full += 1; return { specialists: state.specialists }; } }));
vi.mock('@/sync/missionsStore', () => ({ useMissions: () => ({ missions: state.missions }) }));
vi.mock('@/sync/storage', () => ({ useSetting: (key: string) => (key === 'scheduledRoutines' ? state.routines : []) }));
vi.mock('@/text', () => ({ t: (key: string) => key.split('.').pop() }));
vi.mock('@/utils/lmc/openInNewTab', () => ({ isNewTabGesture: () => false, openInNewTab: vi.fn(), sessionTabPath: (id: string) => id }));
vi.mock('./crewText', () => ({ crewGlyph: () => 'x', crewScheduleText: () => 'plan', crewStatusView: () => ({ label: 'state', tone: 'success' }) }));
vi.mock('./CyberEmployeeTagPicker', () => ({ CrewPresetChips: ({ onPick }: any) => React.createElement('button', { 'data-testid': 'preset', onClick: () => onPick({ id: 'guard' }) }) }));
vi.mock('./elevation', () => ({ lmcPopoverSurface: () => ({ backgroundColor: '#fff' }) }));
vi.mock('./lmcColors', () => ({ lmcColors: () => ({}) }));
vi.mock('./ScheduledRoutinesDialog', () => ({ openCrewHub: state.hub, openCrewRecruit: state.recruit, openMissionsDashboard: state.mission, openSpecialistsHub: state.specialistsHub }));

import { AutomationCrewPopover, crewPopoverPlace } from './AutomationCrewPopover.web';

let host: HTMLElement;
let root: Root;
const press = vi.fn();
const $ = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const wait = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
const anchor = () => $('anchor')!.parentElement!;
const point = (type: 'mouseover' | 'mouseout', target: HTMLElement, buttons = 0) => act(async () => { target.dispatchEvent(new MouseEvent(type, { bubbles: true, buttons, relatedTarget: document.body })); });
const render = (enabled = true) => act(async () => { root.render(React.createElement(AutomationCrewPopover, { placement: 'right', enabled, children: React.createElement('button', { 'data-testid': 'anchor', onClick: press }) })); });
const hover = async () => { await point('mouseover', anchor()); await wait(150); };

beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    vi.clearAllMocks();
    Object.assign(state, { missions: [], specialists: [], full: 0, routines: [{ id: 'r', title: 'Check', sessionId: 's1', prompt: 'p', enabled: true, agentRole: 'Guard' }] });
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await render();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('AutomationCrewPopover', () => {
    it('opens after a short rest on the button, asks for the full roster only then, and stays open on the way over', async () => {
        await point('mouseover', anchor());
        await wait(60);
        expect([$('automation-crew-popover'), state.full]).toEqual([null, 0]);
        await wait(100);
        expect($('automation-crew-row-routine:r')).not.toBeNull();
        await point('mouseout', anchor());
        await wait(100);
        await point('mouseover', $('automation-crew-bridge')!);
        await wait(600);
        expect($('automation-crew-popover')).not.toBeNull();
        await point('mouseout', $('automation-crew-bridge')!);
        await wait(400);
        expect($('automation-crew-popover')).toBeNull();
    });

    it('does not open for a drag passing by or while its sidebar is hidden, and closes when that hides', async () => {
        await point('mouseover', anchor(), 1);
        await wait(300);
        expect($('automation-crew-popover')).toBeNull();
        await hover();
        expect($('automation-crew-popover')).not.toBeNull();
        await render(false);
        expect($('automation-crew-popover')).toBeNull();
    });

    it('closes on Escape without passing the key on, and on a press elsewhere', async () => {
        const chat = vi.fn();
        window.addEventListener('keydown', chat);
        await hover();
        await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
        await wait(200);
        expect([$('automation-crew-popover'), chat.mock.calls.length]).toEqual([null, 0]);
        window.removeEventListener('keydown', chat);
        await point('mouseout', anchor());
        await hover();
        await act(async () => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
        await wait(200);
        expect($('automation-crew-popover')).toBeNull();
    });

    it('leaves the press to the button and gets out of its way', async () => {
        await hover();
        await act(async () => { $('anchor')!.click(); });
        expect([press.mock.calls.length, $('automation-crew-popover')]).toEqual([1, null]);
    });

    it('opens the chat behind a row and the hub from the footer, and never asks for tags', async () => {
        await hover();
        await act(async () => { $('automation-crew-row-routine:r')!.click(); });
        expect([state.navigate.mock.calls, $('automation-crew-popover')]).toEqual([[['s1']], null]);
        state.routines = [{ id: 'r', title: 'Check', sessionId: 's1', prompt: 'p', enabled: true }];
        await point('mouseout', anchor());
        await hover();
        expect([$('automation-crew-untagged'), $('automation-crew-popover')!.textContent!.toLowerCase().includes('tag')]).toEqual([null, false]);
        await act(async () => { $('automation-crew-all')!.click(); });
        expect(state.hub).toHaveBeenLastCalledWith();
    });

    it('invites the first one in when there is nobody', async () => {
        state.routines = [];
        await hover();
        expect($('automation-crew-empty')).not.toBeNull();
        await act(async () => { $('preset')!.click(); });
        expect(state.recruit).toHaveBeenCalledWith('guard');
    });

    it('keeps the card inside the window, and the gap to the button inside the card', () => {
        const card = { width: 344, height: 400 }, view = { width: 1440, height: 900 };
        expect(crewPopoverPlace({ left: 14, right: 50, top: 185, bottom: 221 }, 'right', card, view)).toEqual({ left: 50, top: 177, paddingLeft: 20, paddingTop: 0 });
        expect(crewPopoverPlace({ left: 14, right: 50, top: 850, bottom: 886 }, 'right', card, view).top).toBe(488);
        expect(crewPopoverPlace({ left: 259, right: 287, top: 21, bottom: 49 }, 'bottom', card, view)).toEqual({ left: 235, top: 49, paddingLeft: 0, paddingTop: 6 });
        expect(crewPopoverPlace({ left: 1400, right: 1428, top: 21, bottom: 49 }, 'bottom', card, view).left).toBe(1084);
    });
});
