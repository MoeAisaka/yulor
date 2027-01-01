import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const chevronRenders = vi.hoisted(() => ({ count: 0 }));

vi.mock('react-native', () => ({ View: 'View', Platform: { OS: 'web', select: (o: any) => o.web ?? o.default } }));
vi.mock('react-native-unistyles', () => {
    const theme = { dark: false, colors: new Proxy({}, { get: () => '#111827' }) };
    return { StyleSheet: { create: (fn: any) => fn(theme) }, useUnistyles: () => ({ theme }) };
});
vi.mock('expo-router', () => {
    const router = { push: vi.fn() };
    return { useRouter: () => router };
});
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/hooks/useGroupedMessages', () => ({ formatWorkDuration: (ms: number) => `${Math.floor(ms / 1000)}s` }));
vi.mock('@/utils/toolDisplay', () => ({ getTimelineToolLabel: (tool: any) => tool.name, getToolSummaryCategory: () => 'terminal' }));
vi.mock('@/utils/liveSteps', () => ({ extractTurnStepChecklist: () => null }));
vi.mock('@/utils/lmc/orchestrationTools', () => ({ isStandaloneOrchestrationToolCall: () => false }));
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('./lmc/YulorIcon', () => ({
    YulorIcon: ({ name }: { name: string }) => { if (name === 'chevron-right') chevronRenders.count += 1; return null; },
}));
vi.mock('./lmc/SessionStatusRing', () => ({ SessionStatusRing: 'SessionStatusRing' }));
vi.mock('./lmc/toolOverlayStore', () => ({ openToolDetail: () => true }));
vi.mock('./lmc/LiveStepChecklistBar', () => ({ LiveStepChecklistBar: 'LiveStepChecklistBar' }));
vi.mock('./lmc/SmoothCollapsible', () => ({ SmoothCollapsible: ({ children }: any) => children }));
vi.mock('./MessageView', () => ({ MessageView: 'MessageView' }));

import { TurnTimeline } from './TurnTimeline';

const START = 1_790_000_000_000;
const call = (id: string, startedAt: number, completedAt: number | null) => ({
    kind: 'tool-call', id, createdAt: startedAt,
    tool: { name: id, state: completedAt ? 'completed' : 'running', input: {}, createdAt: startedAt, startedAt, completedAt },
}) as any;

describe('TurnTimeline clock isolation', () => {
    beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(START + 5_000); chevronRenders.count = 0; });
    afterEach(() => vi.useRealTimers());

    const element = (messages: any[]) => React.createElement(TurnTimeline as any, {
        group: { type: 'agent-work-group', id: 'g', messages, startedAt: START, completedAt: null },
        metadata: null, sessionId: 's', expanded: true, header: null,
    });
    const elapsed = (tree: any) => tree.root.findAll((n: any) => n.type === 'Text' && n.props.testID === 'timeline-step-elapsed').map((n: any) => n.props.children);

    it('advances the running step without re-rendering any row', async () => {
        const done = call('done', START, START + 1_000);
        const running = call('running', START + 2_000, null);
        let tree: any;
        await act(async () => { tree = create(element([running, done])); });
        expect(elapsed(tree)).toEqual(['3s']);
        expect(chevronRenders.count).toBe(2);

        await act(async () => { vi.advanceTimersByTime(4_000); });
        expect(elapsed(tree)).toEqual(['7s']);
        expect(chevronRenders.count).toBe(2);

        // A new step draws itself; the rows already on screen are left alone.
        await act(async () => { tree.update(element([call('next', START + 9_000, null), running, done])); });
        expect(tree.root.findAll((n: any) => n.type === 'Pressable' && n.props.testID === 'timeline-step-next')).toHaveLength(1);
        expect(elapsed(tree)).toHaveLength(2);
        await act(async () => tree.unmount());
    });

    it('does not re-render finished rows when the group is rebuilt around them', async () => {
        const first = call('first', START, START + 1_000);
        const second = call('second', START + 1_500, START + 2_000);
        let tree: any;
        await act(async () => { tree = create(element([second, first])); });
        expect(chevronRenders.count).toBe(2);
        await act(async () => { tree.update(element([second, first])); });
        expect(chevronRenders.count).toBe(2);
        await act(async () => tree.unmount());
    });

    it('still groups steps running in parallel when the device clock is behind', async () => {
        vi.setSystemTime(START - 60_000);
        let tree: any;
        await act(async () => { tree = create(element([call('b', START + 200, null), call('a', START + 100, null)])); });
        expect(tree.root.findAll((n: any) => n.type === 'View' && n.props.testID === 'timeline-parallel')).toHaveLength(1);
        expect(elapsed(tree)).toEqual(['0s', '0s']);
        await act(async () => tree.unmount());
    });

    it('renders a bottom collapse affordance when a long completed timeline is manually expanded', async () => {
        const onCollapse = vi.fn();
        const messages = Array.from({ length: 6 }, (_, i) =>
            call(`s${i}`, START + i * 1000, START + (i + 1) * 1000),
        ).reverse();
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(TurnTimeline as any, {
                group: { type: 'agent-work-group', id: 'g-done', messages, hasRunning: false, hasPendingPermission: false, startedAt: START, completedAt: START + 7000 },
                metadata: null,
                sessionId: 's1',
                expanded: true,
                onCollapse,
                header: React.createElement('View', { testID: 'hdr' }),
            }));
        });
        const footer = tree.root.findByProps({ testID: 'timeline-collapse-footer' });
        await act(async () => { footer.props.onPress(); });
        expect(onCollapse).toHaveBeenCalledTimes(1);
        await act(async () => tree.unmount());
    });

    it('renders leading progress prose above the process card and earlier-steps toggle', async () => {
        const opening = { kind: 'agent-text', id: 'opening', localId: null, createdAt: START, text: 'Opening status' };
        const messages = [
            call('s5', START + 5000, null),
            call('s4', START + 4000, START + 4500),
            call('s3', START + 3000, START + 3500),
            call('s2', START + 2000, START + 2500),
            call('s1', START + 1000, START + 1500),
            opening,
        ];
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(TurnTimeline as any, {
                group: { type: 'agent-work-group', id: 'g-lead', messages, hasRunning: true, hasPendingPermission: false, startedAt: START, completedAt: null },
                metadata: null,
                sessionId: 's1',
                expanded: true,
                header: React.createElement('View', { testID: 'hdr' }),
            }));
        });
        const topChildren = tree.toJSON().children;
        expect(topChildren[0].type).toBe('MessageView');
        expect(topChildren[0].props.message.id).toBe('opening');
        expect(topChildren[1].props.testID).toBe('timeline-process');
        expect(tree.root.findAll((n: any) => n.type === 'Pressable' && n.props?.testID === 'timeline-earlier')).toHaveLength(1);
        await act(async () => tree.unmount());
    });
});
