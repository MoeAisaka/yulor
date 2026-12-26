// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    zh: true,
    tablet: true,
    sessions: {} as Record<string, any>,
    workers: [] as any[],
    mission: null as any,
    settings: {} as Record<string, any>,
    unlocked: false,
    server: null as any[] | null,
    navigate: vi.fn(),
    split: vi.fn(),
    abort: vi.fn(async () => {}),
    send: vi.fn(async () => {}),
    toast: vi.fn(),
    show: vi.fn(),
    dashboard: vi.fn(),
    pause: vi.fn(),
    applyMission: vi.fn(),
    collect: vi.fn(),
}));

function flat(style: any): any {
    const value = typeof style === 'function' ? style({ pressed: false }) : style;
    return Array.isArray(value) ? Object.assign({}, ...value.map(flat)) : value ?? {};
}
function dom(tag: string) {
    return ({ children, testID, onPress, accessibilityLabel, disabled, style, contentContainerStyle, dataSet, onMouseDown, onKeyDown, tabIndex, role, accessibilityRole, ref, 'aria-selected': selected }: any) => React.createElement(tag, {
        'data-testid': testID, onClick: onPress, 'aria-label': accessibilityLabel, disabled, onMouseDown, onKeyDown, tabIndex, ref, role: role ?? accessibilityRole, 'aria-selected': selected,
        'data-gutter': flat(style).scrollbarGutter, 'data-pad-right': flat(contentContainerStyle).paddingRight, 'data-border-top': flat(style).borderTopWidth,
        'data-radius': tag === 'button' ? String(flat(style).borderRadius) : undefined,
        'data-top': flat(style).top, 'data-right': flat(style).right, 'data-position': flat(style).position,
        'data-width': flat(style).width, 'data-max-height': flat(style).maxHeight,
        ...(dataSet?.lmcHubRowReveal ? { 'data-lmc-hub-row-reveal': 'true' } : {}),
        ...(dataSet?.lmcHubPodPanel ? { 'data-lmc-hub-pod-panel': dataSet.lmcHubPodPanel } : {}),
    }, children);
}

vi.mock('./SmoothCollapsible', () => ({ SmoothCollapsible: ({ expanded, children }: any) => (expanded ? children : null), SmoothChevron: () => null }));
vi.mock('react-native', () => ({
    Platform: { OS: 'web' }, View: dom('div'), ScrollView: dom('div'), Pressable: dom('button'),
    useWindowDimensions: () => ({ width: 1280, height: 800 }),
}));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: { create: () => ({}) },
    useUnistyles: () => ({ theme: { dark: false, colors: { text: 'black', textSecondary: 'gray', surface: 'white', surfaceHigh: 'white' } } }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: ({ name }: any) => React.createElement('i', { 'data-icon': name }) }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: dom('button') }));
vi.mock('@/components/ProviderIcon', () => ({ ProviderIcon: ({ kind }: any) => React.createElement('i', { 'data-engine': kind }) }));
vi.mock('@/components/StyledText', () => ({ Text: dom('span') }));
vi.mock('@/components/Switch', () => ({ Switch: ({ testID, value, onValueChange }: any) => React.createElement('button', { 'data-testid': testID, 'aria-checked': value, onClick: () => onValueChange(!value) }) }));
vi.mock('@/components/ui/tokens', () => {
    const tone = { fg: 'a', bg: 'b', border: 'c' };
    return {
        lmcColors: () => ({}), uiDangerSolid: () => ({ bg: 'b', fg: 'a' }), uiTones: () => ({ neutral: tone, danger: tone }), touchTarget: () => ({}), uiSegmentedColors: () => ({}), uiStableGutter: { scrollbarGutter: 'stable' },
        uiFont: { caption: {}, bodySm: {} }, uiRadius: { tag: 6, control: 8, card: 12, pill: 999 },
    };
});
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/hooks/useNavigateToSession', () => ({ useNavigateToSession: () => state.navigate }));
vi.mock('@/modal', () => ({ Modal: { show: state.show } }));
vi.mock('@/sync/apiMissions', () => ({ pauseMission: state.pause, resumeMission: vi.fn(), startMission: vi.fn() }));
vi.mock('@/sync/missionsStore', () => ({
    applyMission: state.applyMission, refreshSessionMission: vi.fn(),
    useSessionMission: (_id: string, enabled: boolean) => (enabled ? state.mission : null),
}));
vi.mock('@/sync/ops', () => ({ sessionAbort: state.abort }));
vi.mock('@/sync/scheduledRoutinesKv', () => ({
    mutateRoutinesInServerKv: async (mutate: any) => {
        if (!state.server) return null;
        const out = mutate(state.server);
        if (out.changed !== false) state.server = out.next;
        return { routines: state.server, version: 1, result: out.result };
    },
}));
vi.mock('@/sync/storage', () => {
    const read = () => ({ sessions: state.sessions, settings: state.settings });
    return {
        storage: Object.assign((select: any) => select(read()), { getState: read }),
        useSession: (id: string) => state.sessions[id] ?? null,
        useAllSessions: () => Object.values(state.sessions),
        useSetting: (key: string) => state.settings[key],
    };
});
vi.mock('@/sync/sync', () => ({ sync: { sendMessage: state.send, applySettings: (patch: any) => { state.settings = { ...state.settings, ...patch }; } } }));
vi.mock('@/sync/sessionArchive', () => ({ isSessionArchived: () => false }));
vi.mock('@/text', () => ({ t: (key: string) => key, getCurrentLanguage: () => (state.zh ? 'zh-Hans' : 'en'), isChineseLanguage: (language: string) => language.startsWith('zh') }));
vi.mock('@/utils/lmc/lockedChats', () => ({
    isSessionLocked: (id: string, locked: string[]) => locked.includes(id),
    useLockedChatsStore: (select: any) => select({ unlocked: state.unlocked }),
}));
vi.mock('@/utils/lmc/sessionStatusLine', () => ({ formatElapsed: (ms: number) => `${Math.floor(ms / 1000)}s` }));
vi.mock('@/utils/lmc/splitPane', () => ({ openSessionInSplitView: state.split, SPLIT_PANE_MIN_WIDTH: 960 }));
vi.mock('@/utils/responsive', () => ({ useIsTablet: () => state.tablet }));
vi.mock('./elevation', () => ({ lmcPopoverSurface: () => ({ backgroundColor: 'white' }) }));
vi.mock('./HubWorkersStageTab', () => ({
    collectStageWorkers: (...args: any[]) => { state.collect(...args); return state.workers.map((worker) => ({ ...worker, durationMs: worker.startedAt ? args[3] - worker.startedAt : null })); },
}));
vi.mock('./missionUi', () => ({
    MissionBadge: dom('span'), MissionNotice: dom('div'),
    MissionButton: ({ testID, label, onPress, disabled }: any) => React.createElement('button', { 'data-testid': testID, onClick: onPress, disabled }, label),
}));
vi.mock('./ScheduledRoutinesDialog', () => ({ openMissionsDashboard: state.dashboard }));
vi.mock('./SessionStatusRing', () => ({ SessionStatusRing: ({ tone }: any) => React.createElement('i', { 'data-tone': tone }) }));
vi.mock('./StopCircleSquareIcon', () => ({ StopSquareGlyph: () => null }));
vi.mock('./Toast', () => ({ showToast: state.toast }));
vi.mock('./UtilityDialog', () => ({ UtilityDialog: ({ children, testID }: any) => React.createElement('div', { 'data-testid': testID }, children) }));
vi.mock('./workspaceBusStore', () => ({ useWorkspaceBus: { getState: () => ({ focusStageTab: vi.fn() }) } }));

import { HubOrchestrationDialog, HubOrchestrationHeaderPill } from './HubOrchestrationPod';

const worker = (sessionId: string, over: Record<string, any> = {}) => ({ sessionId, title: `T ${sessionId}`, duty: 'Build', engine: 'claude', modelLabel: 'opus', state: 'idle', tone: 'idle', ...over });
const routine = (id: string, over: Record<string, any> = {}) => ({ id, title: `R ${id}`, sessionId: 'hub', prompt: 'check', scheduleKind: 'daily', timeOfDay: '09:00', enabled: true, ...over });
const mission = (over: Record<string, any> = {}) => ({ id: 'm', sessionId: 'hub', title: 'Mission', goal: 'Goal', status: 'running', pendingApproval: null, budget: { usedTurns: 3, maxTurns: 10, usedTotalTokens: 1, maxTotalTokens: 2 }, ...over });

describe('HubOrchestrationPod', () => {
    let host: HTMLDivElement;
    let composer: HTMLTextAreaElement;
    let root: Root;
    let seq = 0;

    beforeEach(() => {
        (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
        vi.useFakeTimers();
        vi.clearAllMocks();
        Object.assign(state, {
            zh: true, tablet: true, unlocked: false, mission: null, server: null,
            workers: [worker('w1', { state: 'working', tone: 'working', startedAt: Date.now() - 5000 }), worker('w2')],
            sessions: { hub: { id: 'hub', metadata: {} }, w1: { id: 'w1' }, w2: { id: 'w2' } },
            settings: { scheduledRoutines: [], lockedSessionIds: [] },
        });
        composer = document.body.appendChild(document.createElement('textarea'));
        host = document.body.appendChild(document.createElement('div'));
        root = createRoot(host);
    });
    afterEach(() => {
        act(() => root.unmount());
        host.remove();
        composer.remove();
        vi.useRealTimers();
    });

    // The panel is drawn on the page, outside the header.
    const el = (id: string) => document.body.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
    const click = (id: string) => act(async () => { el(id)!.click(); });
    // A new width makes the memoized entry read the changed stores again.
    const pod = (over: Record<string, any> = {}) => act(() => root.render(React.createElement(HubOrchestrationHeaderPill, { sessionId: 'hub', paneWidth: 1000 + (seq += 1), ...over })));
    const header = (paneWidth: number) => act(() => root.render(React.createElement(HubOrchestrationHeaderPill, { sessionId: 'hub', paneWidth })));
    const useRoutines = (...list: any[]) => { state.workers = []; state.settings = { ...state.settings, scheduledRoutines: list }; state.server = list; };

    it('shows exactly one entry point at any size, and none on an idle chat', () => {
        const entries = () => ['hub-pod-capsule', 'hub-orchestration-header-pill'].filter((id) => el(id));
        header(760); expect(entries()).toEqual(['hub-pod-capsule']);
        header(759); expect(entries()).toEqual(['hub-orchestration-header-pill']);
        state.tablet = false;
        pod(); expect(entries()).toEqual(['hub-orchestration-header-pill']);
        state.tablet = true;
        state.workers = [];
        pod(); expect(host.innerHTML).toBe('');
        pod({ embedded: true }); expect(host.innerHTML).toBe('');
    });

    it('keeps the figures to the panel when the header is short of room', () => {
        state.mission = mission();
        header(1000); expect(el('hub-pod-chip-missions')).not.toBeNull();
        header(800); expect(el('hub-pod-chip-missions')).toBeNull();
        expect(el('hub-pod-capsule')!.getAttribute('aria-label')).toContain('3');
    });

    it('hangs the panel on the page under the capsule, and follows it', async () => {
        pod();
        let rect = { bottom: 40, right: 900 };
        el('hub-pod-capsule')!.getBoundingClientRect = () => rect as DOMRect;
        await click('hub-pod-capsule');
        const panel = el('hub-pod-popover')!;
        expect([panel.parentElement, host.contains(panel)]).toEqual([document.body, false]);
        expect(panel.dataset).toMatchObject({ top: '48', right: String(window.innerWidth - 900), position: 'fixed' });
        rect = { bottom: 60, right: 800 };
        act(() => { window.dispatchEvent(new Event('resize')); vi.advanceTimersByTime(50); });
        expect(panel.dataset).toMatchObject({ top: '68', right: String(window.innerWidth - 800) });
        // Another chat in the same header starts closed.
        state.sessions.other = { id: 'other', metadata: {} };
        pod({ sessionId: 'other' });
        expect(el('hub-pod-popover')).toBeNull();
    });

    it('reaches the panel with Tab from the capsule and hands focus back on Escape', async () => {
        pod();
        await click('hub-pod-capsule');
        el('hub-pod-capsule')!.focus();
        const tab = (shiftKey = false) => act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true })); });
        tab();
        expect(el('hub-pod-popover')!.contains(document.activeElement)).toBe(true);
        tab(true);
        expect(document.activeElement).toBe(el('hub-pod-capsule'));
        tab();
        act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
        expect(document.activeElement).toBe(el('hub-pod-capsule'));
    });

    it('opens the dialog from the header capsule', async () => {
        header(700);
        await click('hub-orchestration-header-pill');
        expect(state.show.mock.calls[0][0]).toMatchObject({ component: HubOrchestrationDialog, props: { sessionId: 'hub' } });
        act(() => root.render(React.createElement(HubOrchestrationDialog, { sessionId: 'hub' })));
        expect(el('hub-pod-worker-w1')).not.toBeNull();
    });

    it('opens under the capsule and closes on Escape or a press outside, never touching the caret', async () => {
        composer.focus();
        pod();
        const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
        el('hub-pod-capsule')!.dispatchEvent(down);
        expect(down.defaultPrevented).toBe(true);
        await click('hub-pod-capsule');
        expect(el('hub-pod-popover')!.dataset).toMatchObject({ width: '368', maxHeight: String(Math.floor(window.innerHeight * 0.68)) });
        expect(document.activeElement).toBe(composer);

        const chatEscape = vi.fn();
        composer.addEventListener('keydown', chatEscape);
        act(() => { composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true })); });
        expect(el('hub-pod-popover')!.dataset.lmcHubPodPanel).toBe('open');
        chatEscape.mockClear();
        act(() => { composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
        expect(chatEscape).not.toHaveBeenCalled();
        act(() => { vi.advanceTimersByTime(200); });
        expect(el('hub-pod-popover')).toBeNull();
        expect(document.activeElement).toBe(composer);

        await click('hub-pod-capsule');
        act(() => { el('hub-pod-popover')!.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
        expect(el('hub-pod-popover')!.dataset.lmcHubPodPanel).toBe('open');
        act(() => { composer.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
        act(() => { vi.advanceTimersByTime(200); });
        expect(el('hub-pod-popover')).toBeNull();
    });

    it('ticks only while open with someone working, and leaves nothing behind', async () => {
        pod();
        expect(vi.getTimerCount()).toBe(0);
        await click('hub-pod-capsule');
        expect(el('hub-pod-worker-w1')!.textContent).toContain('5s');
        act(() => { vi.advanceTimersByTime(3000); });
        expect(el('hub-pod-worker-w1')!.textContent).toContain('8s');
        const remove = vi.spyOn(window, 'removeEventListener');
        act(() => root.render(null));
        expect(vi.getTimerCount()).toBe(0);
        expect(remove.mock.calls.map(([name]) => name)).toEqual(expect.arrayContaining(['keydown', 'pointerdown', 'resize', 'scroll']));
        remove.mockRestore();
    });

    it('splits, opens and stops a worker', async () => {
        pod();
        await click('hub-pod-capsule');
        expect(el('hub-pod-stop-w2')).toBeNull();
        await click('hub-pod-stop-w1');
        expect(state.abort).toHaveBeenCalledWith('w1');
        await click('hub-pod-split-w1');
        expect(state.split).toHaveBeenCalledWith('w1');
        act(() => { vi.advanceTimersByTime(200); });
        await click('hub-pod-capsule');
        await click('hub-pod-open-w2');
        expect(state.navigate).toHaveBeenCalledWith('w2');
    });

    it('opens a worker from its whole row, with the other actions beside that button', async () => {
        pod();
        await click('hub-pod-capsule');
        const open = el('hub-pod-open-w1')!;
        expect(open.textContent).toContain('T w1');
        expect(open.getAttribute('aria-label')).toContain('Build');
        for (const id of ['hub-pod-split-w1', 'hub-pod-stop-w1']) expect(open.contains(el(id))).toBe(false);
        // Split waits for the pointer or the focus; Stop is always there.
        expect(el('hub-pod-split-w1')!.closest('[data-lmc-hub-row-reveal]')).not.toBeNull();
        expect(el('hub-pod-stop-w1')!.closest('[data-lmc-hub-row-reveal]')).toBeNull();
        expect(el('hub-pod-popover')!.querySelector('[data-icon="arrow-forward-outline"]')).toBeNull();
    });

    it('keeps the scrollbar lane on every tab and draws lines between groups only', async () => {
        state.settings.scheduledRoutines = [routine('r')];
        pod();
        await click('hub-pod-capsule');
        for (const tab of ['all', 'workers', 'routines']) {
            await click(`hub-pod-filter-${tab}`);
            expect(el('hub-pod-scroll')!.dataset).toMatchObject({ gutter: 'stable', padRight: expect.stringContaining('--lmc-scrollbar-lane') });
            const lines = [...el('hub-pod-scroll')!.querySelectorAll<HTMLElement>('[data-border-top="1"]')].map((node) => node.dataset.testid);
            expect(lines).toEqual(tab === 'all' ? ['hub-pod-section-routines'] : []);
        }
    });

    it('moves between filter tabs with the arrow keys', async () => {
        state.settings.scheduledRoutines = [routine('r')];
        pod();
        await click('hub-pod-capsule');
        el('hub-pod-filter-all')!.focus();
        act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })); });
        expect(document.activeElement).toBe(el('hub-pod-filter-routines'));
        expect(el('hub-pod-filter-routines')!.getAttribute('aria-selected')).toBe('true');
        expect(el('hub-pod-section-workers')).toBeNull();
    });

    it('offers no Stop on a shared worker without that permission', async () => {
        state.sessions.w1 = { id: 'w1', shared: true, accessActions: ['send'] };
        pod();
        await click('hub-pod-capsule');
        expect(el('hub-pod-stop-w1')).toBeNull();
    });

    it('folds archived workers away and hides locked ones', async () => {
        state.workers = [worker('w1'), worker('old', { state: 'archived' }), worker('secret')];
        state.settings.lockedSessionIds = ['secret'];
        pod();
        await click('hub-pod-capsule');
        expect(document.body.textContent).not.toContain('T secret');
        expect(el('hub-pod-worker-old')).toBeNull();
        await click('hub-pod-archived-toggle');
        expect(el('hub-pod-worker-old')).not.toBeNull();
    });

    it('filters only when there is more than one group', async () => {
        pod();
        await click('hub-pod-capsule');
        expect(el('hub-pod-filter')).toBeNull();
        state.mission = mission();
        pod();
        await click('hub-pod-filter-missions');
        expect(el('hub-pod-section-workers')).toBeNull();
        expect(el('hub-pod-section-missions')).not.toBeNull();
        state.mission = null;
        pod();
        expect(el('hub-pod-section-workers')).not.toBeNull();
    });

    it('pauses a mission, and sends a red gate to its full request', async () => {
        state.mission = mission();
        state.pause.mockResolvedValue({ id: 'm', status: 'paused' });
        pod();
        await click('hub-pod-capsule');
        await click('hub-pod-mission-pause');
        expect(state.applyMission).toHaveBeenCalledWith({ id: 'm', status: 'paused' });
        state.mission = mission({ status: 'awaiting_approval', pendingApproval: { grantState: 'pending', displaySummary: 'git push' } });
        pod();
        expect(el('hub-pod-mission-pause')).toBeNull();
        expect(el('hub-pod-mission')!.textContent).toContain('git push');
        await click('hub-pod-mission-approve');
        expect(state.dashboard).toHaveBeenCalledWith('m');
    });

    it('saves mode and on/off to the shared copy without losing other routines', async () => {
        useRoutines(routine('r'));
        state.server = [routine('r', { title: 'Renamed elsewhere' }), routine('other', { sessionId: 'x' })];
        pod();
        await click('hub-pod-capsule');
        await click('hub-pod-routine-mode-r');
        expect(state.server).toMatchObject([{ id: 'r', title: 'Renamed elsewhere', executionMode: 'isolated_worker', reportToHub: 'always' }, { id: 'other' }]);
        expect(state.settings.scheduledRoutines).toEqual(state.server);
        pod();
        expect(el('hub-pod-routine-mode-r')!.textContent).toContain('独立子节点 · 每次回传');
        await click('hub-pod-routine-toggle-r');
        expect(state.server![0].enabled).toBe(false);
    });

    it('puts the old value back and says so when saving fails', async () => {
        useRoutines(routine('r'));
        state.server = null;
        pod();
        await click('hub-pod-capsule');
        await click('hub-pod-routine-toggle-r');
        expect(state.settings.scheduledRoutines[0].enabled).toBe(true);
        expect(state.toast).toHaveBeenCalledWith(expect.any(String), 'error');
    });

    it('runs a direct routine here, a live worker\'s there, and otherwise queues it', async () => {
        useRoutines(routine('d'), routine('live', { executionMode: 'isolated_worker', workerSessionId: 'w1' }), routine('cold', { executionMode: 'isolated_worker' }));
        state.sessions.w1 = { id: 'w1', active: true, presence: 'online' };
        pod();
        await click('hub-pod-capsule');
        await click('hub-pod-routine-run-d');
        expect(state.send).toHaveBeenLastCalledWith('hub', 'check', expect.objectContaining({ routineId: 'd' }));
        await click('hub-pod-routine-run-live');
        expect(state.send).toHaveBeenLastCalledWith('w1', expect.stringContaining('check'), expect.objectContaining({ routineId: 'live' }));
        await click('hub-pod-routine-run-cold');
        expect(state.send).toHaveBeenCalledTimes(2);
        expect(state.server!.find((r) => r.id === 'cold').pendingRunAt).toBe(Date.now());
        pod();
        expect((el('hub-pod-routine-run-cold') as HTMLButtonElement).disabled).toBe(true);
        expect(el('hub-pod-routine-open-live')).not.toBeNull();
        expect(el('hub-pod-routine-open-cold')).toBeNull();
    });

    it('blocks switching to isolated worker on shared-device or DingTalk group Hub sessions', async () => {
        state.sessions.hub = { id: 'hub', metadata: { sharedDevice: true } };
        useRoutines(routine('r', { executionMode: 'direct' }));
        pod();
        await click('hub-pod-capsule');
        expect((el('hub-pod-routine-mode-r') as HTMLButtonElement).disabled).toBe(true);
    });

    it('nests no buttons, rounds every one, and has no Chinese in English', async () => {
        state.zh = false;
        state.mission = mission();
        state.settings.scheduledRoutines = [routine('r', { lastStatus: 'error' })];
        pod();
        await click('hub-pod-capsule');
        expect(document.body.querySelectorAll('button button')).toHaveLength(0);
        for (const button of document.body.querySelectorAll<HTMLElement>('button[data-radius]')) expect(Number(button.dataset.radius)).toBeGreaterThan(0);
        expect(document.body.innerHTML).not.toMatch(/[\u4e00-\u9fff]/);
    });
});
