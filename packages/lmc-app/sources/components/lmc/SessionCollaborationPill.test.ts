// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    dark: false,
    tablet: true,
    motion: 'full' as 'full' | 'gentle' | 'off',
    session: { id: 's1', thinking: false } as any,
    /** Sessions this device holds besides the chat itself. */
    others: {} as Record<string, any>,
    locked: [] as string[],
    unlocked: false,
    answer: null as any,
    width: 1280,
    use: vi.fn(),
    refresh: vi.fn(async () => {}),
    navigate: vi.fn(),
    split: vi.fn(),
    focusTab: vi.fn(),
    show: vi.fn(),
    liaison: vi.fn(),
    ledger: vi.fn(),
}));

function flat(style: any): any {
    const value = typeof style === 'function' ? style({ pressed: false }) : style;
    return Array.isArray(value) ? Object.assign({}, ...value.map(flat)) : value ?? {};
}
function dom(tag: string) {
    return ({ children, testID, onPress, accessibilityLabel, disabled, style, dataSet, onMouseDown, role, accessibilityRole, ref, 'aria-expanded': expanded, 'aria-label': aria }: any) => React.createElement(tag, {
        'data-testid': testID, onClick: onPress, 'aria-label': aria ?? accessibilityLabel, disabled, onMouseDown, ref, role: role ?? accessibilityRole, 'aria-expanded': expanded,
        'data-style': JSON.stringify(flat(style)),
        ...Object.fromEntries(Object.entries(dataSet ?? {}).map(([key, value]) => [`data-${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`, value])),
    }, children);
}

vi.mock('react-native', () => ({
    Platform: { OS: 'web' }, View: dom('div'), ScrollView: dom('div'), Pressable: dom('button'),
    Image: ({ source }: any) => React.createElement('img', { src: source.uri }),
    useWindowDimensions: () => ({ width: state.width, height: 800 }),
}));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: { dark: state.dark, colors: state.dark ? { text: 'ink-dark', textSecondary: 'sub-dark', surface: 'surface-dark', divider: 'line-dark' } : { text: 'ink-light', textSecondary: 'sub-light', surface: 'surface-light', divider: 'line-light' } } }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: ({ name }: any) => React.createElement('i', { 'data-icon': name }) }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: dom('button') }));
vi.mock('@/components/ProviderIcon', () => ({ ProviderIcon: ({ kind }: any) => React.createElement('i', { 'data-engine': kind }) }));
vi.mock('@/components/StyledText', () => ({ Text: dom('span') }));
vi.mock('@/components/ui/tokens', () => {
    const mode = (theme: any) => (theme.dark ? 'dark' : 'light');
    return {
        lmcColors: (theme: any) => ({ attention: `attention-${mode(theme)}`, attentionSoft: `attention-soft-${mode(theme)}`, brandInk: `brand-${mode(theme)}`, brandSoft: `brand-soft-${mode(theme)}`, subtle: `subtle-${mode(theme)}` }),
        uiTones: (theme: any) => Object.fromEntries(['neutral', 'accent', 'success', 'warning', 'danger'].map((tone) => [tone, { fg: `${tone}-fg-${mode(theme)}`, bg: `${tone}-bg-${mode(theme)}`, border: `${tone}-line-${mode(theme)}` }])),
        touchTarget: () => ({}),
    };
});
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/hooks/useNavigateToSession', () => ({ useNavigateToSession: () => state.navigate }));
vi.mock('@/hooks/usePersonalizationMotion', () => ({ usePersonalizationMotion: () => state.motion }));
vi.mock('@/modal', () => ({ Modal: { show: state.show } }));
vi.mock('@/sync/apiSessionCollaboration', () => ({
    useSessionCollaboration: (sessionId: string, enabled: boolean, options: any) => { state.use(sessionId, enabled, options); return enabled ? state.answer : null; },
    refreshSessionCollaboration: state.refresh,
}));
vi.mock('@/sync/storage', () => ({ useSession: (id: string) => (id === 's1' ? state.session : state.others[id] ?? null), useSetting: () => state.locked }));
vi.mock('@/text', () => ({ t: (key: string, values?: { count: number }) => (values ? `${key.split('.').pop()}(${values.count})` : key.split('.').pop()) }));
vi.mock('@/utils/lmc/hubOrchestrationNodes', () => ({ hubPodPopoverBox: () => ({ top: 52, right: 16, maxHeight: 480 }) }));
vi.mock('@/utils/lmc/lockedChats', () => ({ isSessionLocked: (id: string, list: string[]) => list.includes(id), useLockedChatsStore: (pick: any) => pick({ unlocked: state.unlocked }) }));
vi.mock('@/utils/lmc/splitPane', () => ({ openSessionInSplitView: state.split, SPLIT_PANE_MIN_WIDTH: 1100 }));
vi.mock('@/utils/responsive', () => ({ useIsTablet: () => state.tablet }));
vi.mock('./briefings/loungeTheme', () => ({ useBriefingImage: (url: string | null) => (url ? { src: `blob:${url}` } : { src: null }) }));
vi.mock('./elevation', () => ({ lmcPopoverSurface: (theme: any) => ({ backgroundColor: `popover-${theme.dark ? 'dark' : 'light'}`, borderWidth: 1, borderColor: 'popover-line' }) }));
vi.mock('./ScheduledRoutinesDialog', () => ({ openLiaisonHub: state.liaison, openSpecialistsHub: state.ledger }));
vi.mock('./UtilityDialog', () => ({ UtilityDialog: ({ children, testID, title }: any) => React.createElement('section', { 'data-testid': testID, 'aria-label': title }, children) }));
vi.mock('./workspaceBusStore', () => ({ useWorkspaceBus: { getState: () => ({ focusStageTab: state.focusTab }) } }));

import { SessionCollaborationDialog, SessionCollaborationPill } from './SessionCollaborationPill';

const specialist = (id: string, patch: object = {}) => ({
    specialistId: id, name: `Spec ${id}`, role: 'Analyst', icon: 'analytics', avatarUrl: null, serviceAccountId: `svc-${id}`, status: 'completed', activeCount: 0, totalRuns: 1, latestRunId: `run-${id}`, latestTitle: `Task ${id}`,
    progressNote: null, summary: null, error: null, specialistSessionId: null, canOpenSession: false, canApprove: false, pendingApproval: null, updatedAt: 10, ...patch,
});
const colleague = (id: string, patch: object = {}) => ({
    accountId: id, displayName: `Peer ${id}`, department: 'Ops', avatarUrl: null, direction: 'outbound', status: 'answered', activeCount: 0, requestCount: 1, latestRequestId: `req-${id}`, latestSubject: `Subject ${id}`, latestKind: 'readonly_query', updatedAt: 10, ...patch,
});
const answer = (specialists: any[], colleagues: any[]) => ({ sessionId: 's1', summary: { totalParticipants: specialists.length + colleagues.length, activeCount: 0, needsAttentionCount: 0, specialistCount: specialists.length, colleagueCount: colleagues.length }, specialists, colleagues, updatedAt: 1 });

let host: HTMLDivElement;
let root: Root;
const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const styleOf = (id: string) => JSON.parse(get(id)!.dataset.style!);
let nonce = 0;
// The component is memoised and what it reads lives outside its props, so each draw differs by a hair.
const draw = (props: { paneWidth?: number; embedded?: boolean } = {}) => act(() => root.render(React.createElement(SessionCollaborationPill, { sessionId: 's1', ...props, paneWidth: (props.paneWidth ?? 1000) + (nonce += 1) * 1e-6 })));
const press = (id: string) => act(async () => { get(id)!.click(); });
const mixed = () => answer(
    [specialist('gate', { status: 'needs_approval', canApprove: true, pendingApproval: { id: 'p1', reason: 'Wants to push', proposedAction: 'git push', requestedAt: 1 }, specialistSessionId: 'w1', canOpenSession: true }), specialist('run', { status: 'running', progressNote: 'Building', avatarUrl: '/a/run.png', serviceAccountId: null }), specialist('done', { updatedAt: 9 }), specialist('old', { status: 'failed', error: 'No host', updatedAt: 2 })],
    [colleague('live', { status: 'active', direction: 'both', updatedAt: 50 }), colleague('past', { status: 'expired', direction: 'inbound', updatedAt: 1 })],
);

beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    Object.assign(state, { dark: false, tablet: true, motion: 'full', session: { id: 's1', thinking: false }, others: {}, locked: [], unlocked: false, answer: null, width: 1280 });
    for (const mock of [state.use, state.refresh, state.navigate, state.split, state.focusTab, state.show, state.liaison, state.ledger]) mock.mockClear();
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; vi.useRealTimers(); });

describe('a chat on its own', () => {
    it('draws nothing without collaborators, without a session, when locked or when embedded, and asks nothing for the last three', () => {
        draw();
        expect(host.innerHTML).toBe('');
        state.answer = answer([], []);
        draw();
        expect(host.innerHTML).toBe('');
        state.answer = mixed();
        draw();
        expect(get('session-collaboration-pill')).not.toBeNull();
        state.locked = ['s1'];
        draw();
        expect([host.innerHTML, state.use.mock.lastCall]).toEqual(['', ['s1', false, { open: false }]]);
        state.unlocked = true;
        draw();
        expect(get('session-collaboration-pill')).not.toBeNull();
        draw({ embedded: true });
        expect([host.innerHTML, state.use.mock.lastCall![1]]).toEqual(['', false]);
        state.session = null;
        draw();
        expect([host.innerHTML, state.use.mock.lastCall![1]]).toEqual(['', false]);
    });
});

describe('the capsule on a wide desktop', () => {
    beforeEach(() => { state.answer = mixed(); });

    it('stacks four faces, whoever waits first, and counts the rest', () => {
        draw();
        const faces = [...host.querySelectorAll('[data-testid^="session-collaboration-face-"]')].map((node) => [(node as HTMLElement).dataset.testid!.replace('session-collaboration-face-', ''), (node as HTMLElement).dataset.lmcCollabFace]);
        expect(faces).toEqual([['specialist:gate', 'attention'], ['colleague:live', 'working'], ['specialist:run', 'working'], ['specialist:done', 'idle']]);
        expect(get('session-collaboration-overflow')!.textContent).toBe('+2');
        expect(host.querySelector('img')!.getAttribute('src')).toBe('blob:/a/run.png');
        expect([styleOf('session-collaboration-pill').height, get('session-collaboration-pill')!.dataset.lmcCollabSeverity, get('session-collaboration-headline')!.textContent]).toEqual([32, 'attention', 'attention(1)']);
        expect(get('session-collaboration-pill')!.getAttribute('aria-label')).toBe('summary(6) · attention(1)');
    });

    it('says working, then group, and drops the words where the header is tight', () => {
        state.answer = answer([specialist('run', { status: 'running' })], [colleague('live', { status: 'active' })]);
        draw();
        expect([get('session-collaboration-pill')!.dataset.lmcCollabSeverity, get('session-collaboration-headline')!.textContent, get('session-collaboration-overflow')]).toEqual(['working', 'working(2)', null]);
        state.answer = answer([specialist('a')], [colleague('b'), colleague('c')]);
        draw();
        expect([get('session-collaboration-pill')!.dataset.lmcCollabSeverity, get('session-collaboration-headline')!.textContent]).toEqual(['ready', 'group(3)']);
        draw({ paneWidth: 800 });
        expect([get('session-collaboration-headline'), host.querySelectorAll('[data-lmc-collab-face]').length]).toEqual([null, 3]);
    });

    it('breathes only around work under way or a decision waiting, and not at all when motion is off', () => {
        state.answer = answer([specialist('gate', { status: 'needs_approval' }), specialist('run', { status: 'running' }), specialist('queue', { status: 'queued' }), specialist('done')], []);
        draw();
        const pulsing = () => [...host.querySelectorAll('[data-lmc-collab-pulse]')].map((node) => (node.parentElement as HTMLElement).dataset.testid!.split(':')[1]);
        expect(pulsing()).toEqual(['gate', 'run']);
        state.motion = 'off';
        draw();
        expect(pulsing()).toEqual([]);
        expect(document.getElementById('lmc-collab-pill-motion')!.textContent).toMatch(/prefers-reduced-motion:reduce/);
    });

    it('takes every colour from the theme, in light and in dark', () => {
        for (const dark of [false, true]) {
            const mode = dark ? 'dark' : 'light';
            state.dark = dark;
            state.answer = mixed();
            draw();
            expect(styleOf('session-collaboration-pill').backgroundColor).toBe(`attention-soft-${mode}`);
            expect(styleOf('session-collaboration-headline').color).toBe(`attention-${mode}`);
            const face = JSON.parse((get('session-collaboration-face-specialist:gate')!.children[1] as HTMLElement).dataset.style!);
            expect([face.borderColor, face.borderWidth, face.width]).toEqual([`surface-${mode}`, 2, 26]);
            state.answer = answer([specialist('a')], []);
            draw();
            expect(styleOf('session-collaboration-pill').backgroundColor).toBe(`popover-${mode}`);
            expect(styleOf('session-collaboration-headline').color).toBe(`ink-${mode}`);
        }
        expect(host.innerHTML).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    });

    it('opens a panel on the page itself, keeps the caret where it was, and closes on Escape or a press outside', async () => {
        vi.useFakeTimers();
        draw();
        const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
        get('session-collaboration-pill')!.dispatchEvent(down);
        expect(down.defaultPrevented).toBe(true);
        await press('session-collaboration-pill');
        const panel = get('session-collaboration-popover')!;
        expect([host.contains(panel), panel.parentElement, panel.getAttribute('role'), get('session-collaboration-pill')!.getAttribute('aria-expanded')]).toEqual([false, document.body, 'dialog', 'true']);
        expect(JSON.parse(panel.dataset.style!)).toMatchObject({ position: 'fixed', top: 52, right: 16, maxHeight: 480, width: 368 });
        expect(state.use.mock.lastCall).toEqual(['s1', true, { open: true }]);
        const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        await act(async () => { window.dispatchEvent(escape); });
        expect([escape.defaultPrevented, get('session-collaboration-popover')!.dataset.lmcCollabPanel]).toEqual([true, 'closing']);
        await act(async () => { vi.advanceTimersByTime(200); });
        expect(get('session-collaboration-popover')).toBeNull();
        await press('session-collaboration-pill');
        await act(async () => { get('session-collaboration-popover')!.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
        expect(get('session-collaboration-popover')!.dataset.lmcCollabPanel).toBe('open');
        await act(async () => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
        await act(async () => { vi.advanceTimersByTime(200); });
        expect(get('session-collaboration-popover')).toBeNull();
    });

    it('lists specialists and colleagues with what each is doing, and marks only a specialist that has its own account', async () => {
        await act(async () => { root.render(React.createElement(SessionCollaborationPill, { sessionId: 's1', paneWidth: 1000 })); });
        await press('session-collaboration-pill');
        const roster = get('session-collaboration-roster')!;
        expect([...roster.querySelectorAll('[role="header"]')].map((node) => node.textContent)).toEqual(['title', 'specialists', 'colleagues']);
        expect([get('session-collaboration-state')!.textContent, get('session-collaboration-state')!.dataset.lmcCollabTone, get('session-collaboration-subtitle')!.textContent]).toEqual(['attention(1)', 'warning', 'subtitle']);
        expect(['gate', 'run', 'done', 'old'].map((id) => [get(`session-collaboration-specialist-status-${id}`)!.textContent, get(`session-collaboration-specialist-status-${id}`)!.dataset.lmcCollabTone])).toEqual([['stNeedsApproval', 'warning'], ['stRunning', 'accent'], ['stCompleted', 'success'], ['stFailed', 'danger']]);
        expect([Boolean(get('session-collaboration-isolated-gate')), get('session-collaboration-isolated-run')]).toEqual([true, null]);
        expect(get('session-collaboration-specialist-gate')!.textContent).toContain('Wants to push');
        expect(get('session-collaboration-specialist-run')!.textContent).toContain('Building');
        expect(get('session-collaboration-specialist-old')!.textContent).toContain('No host');
        expect(['live', 'past'].map((id) => [get(`session-collaboration-direction-${id}`)!.textContent, get(`session-collaboration-colleague-status-${id}`)!.textContent])).toEqual([['dirBoth', 'csActive'], ['dirInbound', 'csExpired']]);
        expect(get('session-collaboration-colleague-live')!.textContent).toContain('Subject live');
    });

    it('opens a specialist session, the approval, the ledger and the liaison pane, closing the panel each time', async () => {
        const open = async () => { if (!get('session-collaboration-popover') || get('session-collaboration-popover')!.dataset.lmcCollabPanel !== 'open') { await act(async () => { root.render(React.createElement(SessionCollaborationPill, { sessionId: 's1', paneWidth: 1000 + Math.random() })); }); await press('session-collaboration-pill'); } };
        const closing = () => get('session-collaboration-popover')?.dataset.lmcCollabPanel;
        vi.useFakeTimers();
        const settle = () => act(async () => { vi.advanceTimersByTime(200); });
        await open();
        // Only whoever may approve is sent to the approval; nobody without a session to open is offered one.
        expect(['session-collaboration-approve-gate', 'session-collaboration-ledger-gate', 'session-collaboration-open-run', 'session-collaboration-approve-run', 'session-collaboration-split-gate'].map((id) => Boolean(get(id)))).toEqual([true, false, false, false, true]);
        await press('session-collaboration-open-gate');
        expect([state.navigate.mock.calls, closing()]).toEqual([[['w1']], 'closing']);
        await settle();
        await open();
        await press('session-collaboration-split-gate');
        expect([state.split.mock.calls, state.focusTab.mock.calls]).toEqual([[['w1']], [['session']]]);
        await settle();
        await open();
        await press('session-collaboration-approve-gate');
        await settle();
        await open();
        await press('session-collaboration-ledger-run');
        expect(state.ledger.mock.calls).toEqual([['run-gate'], ['run-run']]);
        await settle();
        await open();
        await press('session-collaboration-colleague-live');
        expect([state.liaison.mock.calls, closing()]).toEqual([[['req-live']], 'closing']);
    });

    it('asks again when a turn ends', () => {
        draw();
        const before = state.refresh.mock.calls.length;
        state.session = { id: 's1', thinking: true };
        draw();
        state.session = { id: 's1', thinking: false };
        draw();
        expect(state.refresh.mock.calls.slice(before)).toEqual([['s1'], ['s1']]);
    });
});

describe('execution workers under a lead specialist', () => {
    const child = (sessionId: string, patch: object = {}) => ({ sessionId, slot: 0, active: true, updatedAt: 5, canOpenSession: true, ...patch });
    const local = (id: string, patch: any = {}) => ({ id, active: true, presence: 'online', thinking: false, agentState: null, ...patch, metadata: { ...patch.metadata } });
    const lead = (childWorkers: any[] | undefined, patch: object = {}) => { state.answer = answer([specialist('lead', { specialistSessionId: 'lead-s', childWorkers, ...patch }), specialist('solo', { childWorkers: [] })], []); };
    const open = async () => { draw(); await press('session-collaboration-pill'); };
    const status = (id: string) => { const node = get(`session-collaboration-worker-status-${id}`)!; return [node.textContent, node.dataset.lmcCollabTone]; };
    const title = (id: string) => get(`session-collaboration-worker-title-${id}`)?.textContent;
    const duty = (id: string) => get(`session-collaboration-worker-duty-${id}`)?.textContent;

    it('adds nothing for a specialist without workers or an older server', async () => {
        lead(undefined);
        await open();
        expect([get('session-collaboration-workers-lead'), get('session-collaboration-workers-solo')]).toEqual([null, null]);
    });

    it('names each worker from this device, with its engine, duty and live state', async () => {
        state.others = {
            w1: local('w1', { thinking: true, metadata: { flavor: 'codex', name: '【Backend】Fix the queue' } }),
            w2: local('w2', { agentState: { requests: { r1: { tool: 'Bash', arguments: {} } } }, metadata: { flavor: 'antigravity', name: 'Check the page' } }),
            w3: local('w3', { active: false, metadata: { flavor: 'claude', name: 'Old review' } }),
            // The lead's own record knows a worker whose session has not reached this device.
            'lead-s': local('lead-s', { metadata: { orchestration: { role: 'hub', workers: [{ sessionId: 'w4', boundAt: 1, by: 'auto', duty: 'Review', agent: 'claude' }] } } }),
        };
        lead([child('w1'), child('w2', { slot: 1 }), child('w3', { slot: 2 }), child('w4', { slot: 3 })]);
        await open();
        const branch = get('session-collaboration-workers-lead')!;
        expect([...branch.querySelectorAll('[data-engine]')].map((node) => (node as HTMLElement).dataset.engine)).toEqual(['codex', 'agy', 'claude', 'claude']);
        expect(branch.querySelectorAll('[data-icon="return-down-forward-outline"]')).toHaveLength(4);
        expect(['w1', 'w2', 'w3', 'w4'].map((id) => [duty(id), title(id)])).toEqual([['Backend', 'Fix the queue'], [undefined, 'Check the page'], [undefined, 'Old review'], ['Review', undefined]]);
        expect(['w1', 'w2', 'w3', 'w4'].map(status)).toEqual([['wkThinking', 'accent'], ['wkAttention', 'warning'], ['wkEnded', 'neutral'], ['wkActive', 'success']]);
        expect(get('session-collaboration-worker-w1')!.getAttribute('aria-label')).toBe('Backend · Fix the queue · Codex · wkThinking · openSession');
    });

    it('falls back to a number and the server’s word when nothing is known here', async () => {
        lead([child('x1'), child('x2', { slot: 1, active: false })]);
        await open();
        expect(['x1', 'x2'].map((id) => [title(id), status(id)[0]])).toEqual([['workerName(1)', 'wkActive'], ['workerName(2)', 'wkEnded']]);
        expect(get('session-collaboration-workers-lead')!.querySelector('[data-engine]')).toBeNull();
    });

    it('never reads out a locked worker or a locked lead', async () => {
        state.others = {
            w1: local('w1', { thinking: true, metadata: { flavor: 'codex', name: '【Secret】Plan' } }),
            'lead-s': local('lead-s', { metadata: { orchestration: { role: 'hub', workers: [{ sessionId: 'w1', boundAt: 1, by: 'auto', duty: 'Secret', title: 'Plan' }] } } }),
        };
        state.locked = ['w1', 'lead-s'];
        lead([child('w1')]);
        await open();
        expect([title('w1'), duty('w1'), status('w1')[0]]).toEqual(['workerName(1)', undefined, 'wkActive']);
        expect(document.body.innerHTML).not.toMatch(/Secret|Plan/);
        state.unlocked = true;
        draw();
        expect([title('w1'), duty('w1')]).toEqual(['Plan', 'Secret']);
    });

    it('keeps a locked worker nameless even when its unlocked lead knows it', async () => {
        const workers = [{ sessionId: 'w1', boundAt: 1, by: 'auto', duty: 'Secret', title: 'Plan', agent: 'codex' }];
        const leadSession = local('lead-s', { metadata: { orchestration: { role: 'hub', workers } } });
        for (const others of [{ w1: local('w1', { thinking: true, metadata: { flavor: 'codex', name: '【Secret】Plan' } }), 'lead-s': leadSession }, { 'lead-s': leadSession }]) {
            state.others = others;
            state.locked = ['w1'];
            state.unlocked = false;
            lead([child('w1')]);
            await open();
            const row = get('session-collaboration-worker-w1')!;
            expect([title('w1'), duty('w1'), status('w1')[0], row.querySelector('[data-engine]')]).toEqual(['workerName(1)', undefined, 'wkActive', null]);
            expect(row.getAttribute('aria-label')).toBe('workerName(1) · wkActive · openSession');
            expect(document.body.innerHTML).not.toMatch(/Secret|Plan|codex/i);
            state.unlocked = true;
            draw();
            expect([title('w1'), duty('w1')]).toEqual(['Plan', 'Secret']);
            await press('session-collaboration-pill');
        }
    });

    it('opens a worker in one press and closes the panel, but only where that is allowed', async () => {
        lead([child('w1'), child('w2', { slot: 1, canOpenSession: false })]);
        await open();
        const closed = get('session-collaboration-worker-w2')! as HTMLButtonElement;
        expect([closed.disabled, closed.getAttribute('role'), closed.querySelector('[data-icon="chevron-forward"]')]).toEqual([true, 'text', null]);
        await press('session-collaboration-worker-w2');
        expect(state.navigate).not.toHaveBeenCalled();
        await press('session-collaboration-worker-w1');
        expect([state.navigate.mock.calls, get('session-collaboration-popover')!.dataset.lmcCollabPanel]).toEqual([[['w1']], 'closing']);
    });

    it('shows the same branch in the dialog on a phone', async () => {
        const close = vi.fn();
        lead([child('w1')]);
        act(() => root.render(React.createElement(SessionCollaborationDialog, { sessionId: 's1', onClose: close })));
        await press('session-collaboration-worker-w1');
        expect([close.mock.calls.length, state.navigate.mock.calls]).toEqual([1, [['w1']]]);
    });
});

describe('phones, narrow panes and native', () => {
    beforeEach(() => { state.answer = mixed(); });

    it('shows two faces and the rest as a number, and opens the roster as a dialog', async () => {
        for (const [tablet, paneWidth] of [[false, 1000], [true, 700]] as const) {
            state.tablet = tablet;
            draw({ paneWidth });
            expect([host.querySelectorAll('[data-lmc-collab-face]').length, get('session-collaboration-overflow')!.textContent, styleOf('session-collaboration-pill').height, get('session-collaboration-headline')]).toEqual([2, '+4', 30, null]);
        }
        await press('session-collaboration-pill');
        expect([get('session-collaboration-popover'), state.show.mock.calls[0][0]]).toEqual([null, { component: SessionCollaborationDialog, props: { sessionId: 's1' }, blurBackdrop: true, animateExit: true }]);
    });

    it('carries the same roster in the dialog and closes it before going anywhere', async () => {
        const close = vi.fn();
        act(() => root.render(React.createElement(SessionCollaborationDialog, { sessionId: 's1', onClose: close })));
        expect([get('session-collaboration-dialog')!.getAttribute('aria-label'), state.use.mock.lastCall]).toEqual(['title', ['s1', true, { open: true }]]);
        // The dialog has its own title, so the roster does not repeat it.
        expect([...get('session-collaboration-roster')!.querySelectorAll('[role="header"]')].map((node) => node.textContent)).toEqual(['specialists', 'colleagues']);
        // A phone has no room for two chats side by side.
        state.width = 600;
        act(() => root.render(React.createElement(SessionCollaborationDialog, { sessionId: 's1', onClose: close, key: 'narrow' })));
        expect(get('session-collaboration-split-gate')).toBeNull();
        await press('session-collaboration-approve-gate');
        await press('session-collaboration-colleague-past');
        expect([close.mock.calls.length, state.ledger.mock.calls, state.liaison.mock.calls]).toEqual([2, [['run-gate']], [['req-past']]]);
    });
});
