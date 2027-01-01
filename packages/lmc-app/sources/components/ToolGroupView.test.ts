// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ view: 'detailed', artifacts: [] as string[], files: [] as string[], reads: [] as string[], delivered: [] as any[] }));

vi.mock('react-native', () => ({ Platform: { OS: 'web', select: (o: any) => o.web ?? o.default }, View: ({ children, testID }: any) => React.createElement('div', { 'data-testid': testID }, children) }));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: { create: (fn: any) => fn({ colors: {} }), hairlineWidth: 1 },
    useUnistyles: () => ({ theme: { dark: false, colors: {} } }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: ({ children, onPress, testID, accessibilityLabel }: any) => React.createElement('button', { 'data-testid': testID, 'aria-label': accessibilityLabel, onClick: () => onPress?.() }, children),
}));
vi.mock('@/components/StyledText', () => ({ Text: ({ children }: any) => React.createElement('span', {}, children) }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('./ChatWidthContext', () => ({ useChatMaxWidth: () => 800 }));
vi.mock('./MessageView', () => ({ MessageView: () => null }));
vi.mock('./layout', () => ({ layout: { maxWidth: 800 } }));
vi.mock('./FileIcon', () => ({ FileIcon: () => null }));
vi.mock('@/components/FileIcon', () => ({ FileIcon: () => null }));
vi.mock('./lmc/YulorIcon', () => ({ YulorIcon: () => null }));
vi.mock('expo-router', () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock('./TurnTimeline', () => ({ TurnTimeline: ({ header }: any) => React.createElement('div', {}, header) }));
vi.mock('@/utils/turnTimeline', () => ({ getTimelineStatus: (tool: any) => (tool.state === 'error' ? 'error' : 'completed'), isTimelineExpanded: (expanded?: boolean) => Boolean(expanded) }));
vi.mock('@/utils/lmc/browserToolRuns', () => ({ isBrowserRunMessage: () => false }));
vi.mock('@/utils/lmc/orchestrationTools', () => ({ isStandaloneOrchestrationToolCall: () => false }));
vi.mock('@/utils/toolDisplay', () => ({ getCollapsedToolLabel: () => 'step', isCommandTool: () => false, getToolSummaryCategory: () => 'edit', isInteractiveQuestionToolName: () => false }));
vi.mock('@/hooks/useGroupedMessages', () => ({ formatWorkDuration: (ms: number) => `${Math.floor(ms / 60000)}m${(ms % 60000) / 1000}s`, generateGroupSummary: () => 'summary' }));
vi.mock('@/components/lmc/SessionStatusRing', () => ({ SessionStatusRing: () => null }));
vi.mock('@/components/lmc/SmoothCollapsible', () => ({ SmoothChevron: () => null, SmoothCollapsible: () => null }));
vi.mock('@/sync/storage', () => ({ useSetting: () => state.view, useSession: () => ({ metadata: { path: '/repo' } }) }));
vi.mock('@/sync/ops', () => ({ sessionReadFile: async (_id: string, path: string) => { state.reads.push(path); return { success: true, content: 'PHN2Zy8+' }; } }));
vi.mock('@/utils/deliverResourceFile', () => ({ deliverResourceFile: async (file: any, action: string) => { state.delivered.push({ ...file, action }); } }));
vi.mock('@/components/lmc/Toast', () => ({ showToast: () => {} }));
vi.mock('@/components/lmc/lmcColors', () => ({ lmcColors: () => ({}) }));
vi.mock('@/text', () => ({ t: (key: string, args?: any) => (args?.count !== undefined ? `${key}:${args.count}` : key), getCurrentLanguage: () => 'zh-Hans' }));
vi.mock('@/utils/lmc/v280CopyA', () => ({
    formatCompactDuration: () => '',
    getV280CopyA: () => ({ viewMode: { conciseSummary: (n: number) => `${n} steps`, showDetails: 'details' }, delivery: { title: 'done', elapsed: (text: string) => `用时 ${text}`, files: 'files', created: 'new', modified: 'edit', verified: 'ok' } }),
}));
vi.mock('@/components/lmc/toolOverlayStore', () => ({
    openSessionArtifact: (path: string) => { state.artifacts.push(path); return true; },
    openSessionFile: (path: string) => { state.files.push(path); return true; },
    openToolDetail: () => true,
}));

import { AgentWorkGroupView, ToolGroupView } from './ToolGroupView';

const tool = (id: string, name: string, input: unknown, toolState = 'completed') => ({ id, kind: 'tool-call', tool: { name, input, state: toolState } });
const group = (messages: unknown[], completedAt: number | null = 131_000) => ({ type: 'agent-work-group', id: 'g', startedAt: 1_000, completedAt, hasRunning: completedAt === null, messages }) as any;

describe('tool step folding', () => {
    let container: HTMLDivElement;
    let root: Root;
    const all = (id: string) => [...container.querySelectorAll(`[data-testid="${id}"]`)] as HTMLElement[];
    const render = (messages: unknown[], props: Record<string, unknown> = {}, completedAt?: number | null) => act(() => root.render(React.createElement(AgentWorkGroupView, {
        group: group(messages, completedAt === undefined ? 131_000 : completedAt), metadata: null, sessionId: 's1', onToggle: () => {}, ...props,
    })));

    beforeEach(() => {
        (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
        Object.assign(state, { view: 'detailed', artifacts: [], files: [], reads: [], delivered: [] });
        container = document.createElement('div');
        root = createRoot(container);
    });
    afterEach(() => act(() => root.unmount()));

    it('does not announce delivery for completed tools without a final answer', () => {
        const messages = [tool('1', 'Bash', {}), tool('2', 'Bash', {})];
        render(messages, { group: { ...group(messages), hasFinalAnswer: false } });
        expect(all('turn-delivery-card')).toHaveLength(0);
        render(messages, { group: { ...group(messages), hasFinalAnswer: true } });
        expect(all('turn-delivery-card')).toHaveLength(1);
    });

    it('folds a finished clean turn into how long it took and how many steps', () => {
        render([tool('1', 'Bash', { command: 'ls' }), tool('2', 'Bash', { command: 'ls' })]);
        const header = container.querySelector('button')!;
        expect(header.textContent).toBe('用时 2m10stoolGroup.timeline.operations:2');
        state.view = 'concise';
        render([tool('1', 'Bash', { command: 'ls' }), tool('2', 'Bash', { command: 'pwd' })]);
        expect(container.querySelector('button')!.textContent).toBe('用时 2m10s');
    });

    it('keeps the full status for a turn that failed, is running or is unfolded', () => {
        render([tool('1', 'Bash', {}, 'error')]);
        expect(container.textContent).toContain('toolGroup.timeline.errors:1');
        expect(container.textContent).not.toContain('用时');
        render([tool('1', 'Bash', {})], {}, null);
        expect(container.textContent).toContain('toolGroup.timeline.process');
        render([tool('1', 'Bash', {})], { expanded: true });
        expect(container.textContent).toContain('toolGroup.timeline.process');
    });

    it('offers preview and download for the one artifact a single step wrote', async () => {
        render([tool('1', 'Write', { file_path: '/repo/art/penguin.svg' })]);
        expect(all('artifact-shortcuts')).toHaveLength(1);
        act(() => all('artifact-preview')[0].click());
        expect(state.artifacts).toEqual(['art/penguin.svg']);
        await act(async () => { all('artifact-download')[0].click(); });
        expect(state.delivered).toEqual([{ name: 'penguin.svg', content: 'PHN2Zy8+', action: 'download' }]);
    });

    it.each([
        ['source code', tool('1', 'Write', { file_path: '/repo/a.ts' })],
        ['a failed write', tool('1', 'Write', { file_path: '/repo/a.svg' }, 'error')],
        ['a command', tool('1', 'Bash', { command: 'ls' })],
    ])('adds no shortcut for %s', (_name, message) => {
        render([message]);
        expect(all('artifact-shortcuts')).toHaveLength(0);
    });

    it('gives a lone step outside a turn the same shortcut', () => {
        act(() => root.render(React.createElement(ToolGroupView, {
            group: { type: 'tool-group', id: 't', hasRunning: false, messages: [tool('1', 'Write', { file_path: 'report.md' })] } as any,
            metadata: null, sessionId: 's1', expanded: false, onToggle: () => {}, hideSingleToolChildren: true,
        })));
        expect(all('artifact-preview')).toHaveLength(1);
    });
});
