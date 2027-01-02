// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    path: '/session/a', canViewBriefings: true, resourceHub: true, resources: vi.fn(), unreadIssues: 0, unread: 0, attention: { count: 0, running: 0, activeCrewCount: 0, label: 'Automation' },
    navigate: vi.fn(), zen: vi.fn(), account: vi.fn(), hub: vi.fn(), inbox: vi.fn(), briefings: vi.fn(), stage: null as any,
}));
const inert: string[] = [];
const layouts: Array<(event: any) => void> = [];
function dom(tag: string) {
    return React.forwardRef(({ children, testID, onPress, accessibilityLabel, accessibilityState, dataSet, pointerEvents, onLayout, 'aria-hidden': hidden, 'aria-current': current }: any, ref: any) => {
    if (onLayout) layouts.push(onLayout);
    React.useImperativeHandle(ref, () => ({ measureInWindow: (done: any) => done(8, 750, 40, 40), toggleAttribute: (name: string, on: boolean) => { inert.push(`${testID ?? tag}:${name}:${on}`); } }));
    return React.createElement(tag, {
        'data-testid': testID, onClick: onPress, 'aria-label': accessibilityLabel, 'aria-selected': accessibilityState?.selected, 'aria-hidden': hidden, 'aria-current': current, 'data-events': pointerEvents,
        ...Object.fromEntries(Object.entries(dataSet ?? {}).map(([key, value]) => [`data-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, value])),
    }, children);
    });
}
vi.mock('react-native', () => ({ Platform: { OS: 'web' }, View: dom('div') }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: ({ name }: any) => React.createElement('i', { 'data-icon': name }) }));
vi.mock('expo-router', () => ({ usePathname: () => state.path, useRouter: () => ({ navigate: state.navigate }) }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: { groupped: { background: '#F6F6F7' } }, personalization: { sidebarWidth: 360 } } }) }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: dom('button') }));
vi.mock('@/components/ui/tokens', () => ({ uiTones: () => ({ accent: { fg: 'blue', bg: 'sky' } }) }));
vi.mock('@/hooks/useLayoutWindowDimensions', () => ({ useLayoutWindowDimensions: () => ({ width: 1440, height: 800 }) }));
vi.mock('@/utils/responsive', () => ({ useIsTablet: () => true }));
vi.mock('@/utils/isTauri', () => ({ isTauri: () => false }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => ({ canViewBriefings: state.canViewBriefings, resourceHub: state.resourceHub, nativeResourceHub: true, username: 'sam' }) }));
vi.mock('@/sync/apiInbox', () => ({ useUnreadInboxCount: () => state.unread }));
vi.mock('@/sync/profile', () => ({ getAvatarUrl: () => null, getDisplayName: () => 'Sam' }));
vi.mock('@/sync/storage', () => ({ useProfile: () => ({}), useSettingMutable: () => [true, state.zen] }));
vi.mock('@/sync/useYulorTier', () => ({ useYulorTier: () => ({ loaded: false }) }));
vi.mock('@/text', () => ({ t: (key: string) => key.split('.').pop(), getCurrentLanguage: () => 'en', isChineseLanguage: () => false }));
vi.mock('@/utils/lmc/briefingsViewModel', () => ({ isBriefingsPath: (path: string) => path.startsWith('/briefings'), isResourcesPath: (path: string) => path.startsWith('/resources') }));
vi.mock('./resourceHub/resourceHubController', () => ({ openResourceCenter: state.resources }));
vi.mock('./AccountMenu', () => ({ openAccountMenu: state.account }));
vi.mock('./automationHub', () => ({ useAutomationAttention: () => state.attention }));
vi.mock('./briefings/briefingsStore', () => ({ useBriefings: (enabled: boolean) => { state.briefings(enabled); return { overview: { unreadCount: state.unreadIssues } }; } }));
vi.mock('./lmcColors', () => ({ lmcColors: () => ({ brand: 'blue' }) }));
vi.mock('./NavBadge', () => ({
    NavCountBadge: ({ testID, count }: any) => React.createElement('b', { 'data-testid': testID }, count),
    NavDot: ({ testID }: any) => React.createElement('b', { 'data-testid': testID }),
}));
vi.mock('./NotificationInboxDialog', () => ({ openNotificationInbox: state.inbox }));
vi.mock('./ScheduledRoutinesDialog', () => ({ openAutomationHub: state.hub }));
vi.mock('./settings/LmcSettingsDialog', () => ({ openLmcSettings: vi.fn() }));
vi.mock('./SidebarStageManager', () => ({ SidebarStageManager: (props: any) => { state.stage = props; return React.createElement('div', { 'data-testid': 'stage-manager' }); } }));
vi.mock('./YulorIcon', () => ({ YulorIcon: dom('i') }));
vi.mock('./YulorLogoEasterEgg', () => ({ YulorLogoEasterEgg: dom('i') }));
vi.mock('./YulorTierCard', () => ({ TierAvatar: dom('i') }));

import { DesktopNavRail } from './DesktopNavRail';
import { useDesktopShell } from './desktopShell';

let host: HTMLElement;
let root: Root;
const $ = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = (id: string) => act(() => $(id)!.click());
let shown = 0;
const render = (visible = true) => act(() => root.render(React.createElement(DesktopNavRail, { key: ++shown, visible, topInset: 6, bottomInset: 0 })));

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.clearAllMocks();
    Object.assign(state, { path: '/session/a', canViewBriefings: true, resourceHub: true, unreadIssues: 0, unread: 0, attention: { count: 0, running: 0, activeCrewCount: 0, label: 'Automation' } });
    useDesktopShell.setState({ standaloneExpanded: false, searchRequests: 0 });
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe('DesktopNavRail', () => {
    it('lists the destinations top to bottom, the message box right above the avatar, with no button in a button', () => {
        render();
        const ids = [...host.querySelectorAll('button')].map((node) => node.dataset.testid);
        expect(ids).toEqual(['sidebar-toggle-button', 'rail-new-chat', 'rail-search', 'rail-briefings-button', 'rail-resources-button', 'rail-automation-button', 'rail-inbox-button', 'rail-account-button']);
        expect(host.querySelectorAll('button button')).toHaveLength(0);
        expect(host.querySelectorAll('button:not([aria-label])')).toHaveLength(0);
        expect(host.querySelectorAll('b')).toHaveLength(0);
    });

    it('hides the reading room from accounts without access, and asks nothing for them', () => {
        state.canViewBriefings = false;
        render();
        expect($('rail-briefings-button')).toBeNull();
        expect(state.briefings).toHaveBeenLastCalledWith(false);
    });

    it('shows the resource center only where the server has one, and marks it while it is open', () => {
        state.resourceHub = false;
        render();
        expect($('rail-resources-button')).toBeNull();
        Object.assign(state, { resourceHub: true, path: '/resources/r1' });
        render();
        expect($('rail-resources-button')!.getAttribute('aria-selected')).toBe('true');
        press('rail-resources-button');
        expect(state.resources).toHaveBeenCalledWith(true);
    });

    it('marks where you are and what waits', () => {
        Object.assign(state, { path: '/briefings/one', unreadIssues: 1, unread: 3, attention: { count: 2, running: 1, activeCrewCount: 1, label: 'Automation · 2 waiting for you' } });
        render();
        expect($('rail-briefings-button')!.getAttribute('aria-selected')).toBe('true');
        expect($('rail-briefings-unread')).toBeTruthy();
        expect([$('rail-automation-badge')!.textContent, $('rail-inbox-badge')!.textContent]).toEqual(['2', '3']);
        expect($('rail-automation-running')).toBeNull();
        Object.assign(state, { attention: { count: 0, running: 0, activeCrewCount: 2, label: 'Automation · 2 on duty' } });
        render();
        expect([$('rail-automation-running') !== null, $('rail-automation-button')!.getAttribute('aria-label')]).toEqual([true, 'Automation · 2 on duty']);
        expect($('rail-inbox-button')!.getAttribute('aria-label')).toBe('Message Box (3)');
    });

    it('opens each destination', () => {
        render();
        press('rail-new-chat');
        press('rail-briefings-button');
        expect(state.navigate.mock.calls).toEqual([['/new'], ['/briefings']]);
        press('rail-automation-button');
        press('rail-inbox-button');
        expect([state.hub.mock.calls, state.inbox.mock.calls]).toEqual([[[]], [[]]]);
        press('rail-account-button');
        expect(state.account).toHaveBeenCalledWith(expect.objectContaining({ beside: { right: 64, bottom: 790 } }));
    });

    it('opens the sidebar for good in a chat, and only for the visit in the reading room', () => {
        render();
        press('sidebar-toggle-button');
        expect(state.zen).toHaveBeenLastCalledWith(false);
        press('rail-search');
        expect(useDesktopShell.getState().searchRequests).toBe(1);
        state.zen.mockClear();
        state.path = '/briefings';
        render();
        press('rail-search');
        expect(state.zen).not.toHaveBeenCalled();
        expect(useDesktopShell.getState()).toMatchObject({ standaloneExpanded: true, searchRequests: 2 });
    });

    it('gives the session thumbnails exactly the room between its two groups of buttons', () => {
        layouts.length = 0;
        render();
        expect(state.stage).toMatchObject({ visible: true, maxHeight: 0 });
        act(() => layouts.at(-1)!({ nativeEvent: { layout: { height: 412.6 } } }));
        expect(state.stage.maxHeight).toBe(412);
        const order = ['rail-automation-button', 'stage-manager', 'rail-inbox-button'].map((id) => [...host.querySelectorAll('[data-testid]')].indexOf($(id)!));
        expect(order).toEqual([...order].sort((a, b) => a - b));
        expect($('stage-manager')!.closest('[role="toolbar"], button')).toBeNull();
        act(() => state.stage.onExpand());
        expect(state.zen).toHaveBeenLastCalledWith(false);
        state.path = '/briefings';
        render();
        expect(state.stage.visible).toBe(true);
        state.zen.mockClear();
        act(() => state.stage.onExpand());
        expect(state.zen).not.toHaveBeenCalled();
        expect(useDesktopShell.getState().standaloneExpanded).toBe(true);
        render(false);
        expect(state.stage.visible).toBe(false);
    });

    it('takes no clicks and no Tab stop while the open sidebar covers it', () => {
        render(false);
        expect($('desktop-nav-rail')!.dataset).toMatchObject({ events: 'none', lmcNavRail: 'closed' });
        expect($('desktop-nav-rail')!.getAttribute('aria-hidden')).toBe('true');
        expect(inert.at(-1)).toBe('desktop-nav-rail:inert:true');
    });

    it.each(['/usage', '/marketplace', '/settings', '/leaderboard', '/community', '/memory'])('marks the account button while %s is open, which its menu leads to', (path) => {
        state.path = path;
        render();
        expect($('rail-account-button')!.getAttribute('aria-current')).toBe('page');
        state.path = '/settings/agents';
        render();
        expect($('rail-account-button')!.getAttribute('aria-current')).toBeNull();
    });
});
