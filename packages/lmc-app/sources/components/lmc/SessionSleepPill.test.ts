import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ session: null as any, routines: [] as any[], mission: null as any, sessionReads: 0, routinesHub: vi.fn(), missionsHub: vi.fn() }));
const theme = vi.hoisted(() => ({ dark: false, colors: { surface: '#FFFFFF', text: '#18181B', textSecondary: '#8E8E93' } }));
vi.mock('react-native', () => ({ View: 'View', Platform: { OS: 'web' } }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('./SmoothCollapsible', () => ({ SmoothCollapsible: ({ expanded, children }: any) => (expanded ? children : null), SmoothChevron: 'SmoothChevron' }));
vi.mock('./ScheduledRoutinesDialog', () => ({ openScheduledRoutines: state.routinesHub, openMissionsDashboard: state.missionsHub }));
vi.mock('@/sync/missionsStore', () => ({ useKnownSessionMission: () => state.mission }));
vi.mock('@/sync/storage', () => ({ useSession: () => { state.sessionReads += 1; return state.session; }, useSetting: () => state.routines }));
vi.mock('@/text', async () => {
    const { zhHans } = await import('@/text/translations/zh-Hans');
    return { getDateLocale: () => 'zh-CN', t: (key: string, params: any) => { const value = key.split('.').reduce((at: any, part) => at[part], zhHans); return typeof value === 'function' ? value(params) : value; } };
});

import { quietPillTones } from './quietPill';
import { SessionSleepPill } from './SessionSleepPill';

const NOW = new Date(2026, 11, 27, 14, 0, 0).getTime();
const asleep = (over: object = {}) => ({ thinking: false, active: true, agentState: { sleepState: { kind: 'timer', startedAt: NOW, wakeAt: NOW + 327_000, label: '检查构建', count: 1 } }, ...over });
let tree: any;
const show = () => act(() => { const element = React.createElement(SessionSleepPill, { sessionId: 's1', maxWidth: 800 }); if (tree) tree.update(React.cloneElement(element, { maxWidth: 801 })); else tree = create(element); });
const $ = (id: string) => tree.root.findAll((node: any) => typeof node.type === 'string' && node.props.testID === id)[0] ?? null;
const words = (id: string) => [$(id)?.props.children].flat().join('');

beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers({ now: NOW });
    Object.assign(state, { session: asleep(), routines: [], mission: null });
    vi.clearAllMocks();
    tree = null;
});
afterEach(() => { act(() => tree?.unmount()); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('SessionSleepPill', () => {
    it('counts down without rendering anything but its digits', () => {
        show();
        expect([words('session-sleep-label'), words('session-sleep-clock')]).toEqual(['Sleeping', '5分钟 27秒']);
        const reads = state.sessionReads;
        act(() => { vi.advanceTimersByTime(3_000); });
        expect(words('session-sleep-clock')).toBe('5分钟 24秒');
        expect(state.sessionReads).toBe(reads);
    });
    it('makes way for a running turn and leaves an ordinary chat alone, without a timer', () => {
        state.session = asleep({ thinking: true });
        show();
        expect(tree.toJSON()).toBeNull();
        state.session = { thinking: false, active: true, agentState: null };
        show();
        expect(tree.toJSON()).toBeNull();
        expect(vi.getTimerCount()).toBe(0);
    });
    it('goes by itself when the wakeup never comes', () => {
        state.session = asleep({ agentState: { sleepState: { kind: 'timer', startedAt: NOW, wakeAt: NOW + 5_000 } } });
        show();
        act(() => { vi.advanceTimersByTime(12_000); });
        expect(words('session-sleep-clock')).toBe('0秒');
        act(() => { vi.advanceTimersByTime(10_000); });
        expect(tree.toJSON()).toBeNull();
    });
    it('opens to the time, the reason and the routines', async () => {
        show();
        expect($('session-sleep-details')).toBeNull();
        expect($('session-sleep-pill').props.accessibilityLabel).toBe('Sleeping, 将在 14:05 唤醒');
        act(() => $('session-sleep-pill').props.onPress());
        expect($('session-sleep-pill').props['aria-expanded']).toBe(true);
        expect(words('session-sleep-when')).toBe('将在 14:05 唤醒 · 等计时结束后继续');
        $('session-sleep-link').props.onPress();
        await vi.waitFor(() => expect(state.routinesHub).toHaveBeenCalledOnce());
        act(() => $('session-sleep-pill').props.onPress());
        expect($('session-sleep-details')).toBeNull();
    });
    it('links a waiting mission to itself', async () => {
        state.session = asleep({ agentState: null });
        state.mission = { id: 'm-1234', title: '发布', status: 'waiting_quota', schedule: {}, updatedAt: NOW - 65_000 };
        show();
        expect(words('session-sleep-clock')).toBe('1分钟 5秒');
        act(() => $('session-sleep-pill').props.onPress());
        $('session-sleep-link').props.onPress();
        await vi.waitFor(() => expect(state.missionsHub).toHaveBeenCalledWith('m-1234'));
    });
    it('offers no way into the viewer\'s own hub from a shared chat', () => {
        state.session = asleep({ shared: true });
        show();
        act(() => $('session-sleep-pill').props.onPress());
        expect($('session-sleep-link')).toBeNull();
    });
    it('stands still while the page is hidden', () => {
        const listeners: Array<() => void> = [];
        const page = { hidden: false, addEventListener: (_: string, call: () => void) => listeners.push(call), removeEventListener: () => {} };
        vi.stubGlobal('document', page);
        show();
        page.hidden = true;
        act(() => listeners.forEach((call) => call()));
        expect(vi.getTimerCount()).toBe(0);
        vi.setSystemTime(NOW + 27_000);
        page.hidden = false;
        act(() => listeners.forEach((call) => call()));
        expect(words('session-sleep-clock')).toBe('5分钟 0秒');
    });
});

describe('quietPillTones', () => {
    const luminance = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
    it('reads on every ground', () => {
        for (const [surface, dark] of [['#FFFFFF', false], ['#D7E9E1', false], ['#F3E9D8', false], ['#18181B', true], ['#18231E', true]] as const) {
            const tones = quietPillTones({ dark, colors: { surface, text: dark ? '#F5F5F5' : '#18181B', textSecondary: '#8E8E93' } });
            for (const ink of [tones.ink, tones.mute]) for (const ground of [surface, tones.fill]) expect(contrast(ink, ground)).toBeGreaterThanOrEqual(4.5);
        }
    });
});
