import * as React from 'react';
// @ts-expect-error react-test-renderer has no declarations in this workspace.
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'web', select: (o: any) => o.web ?? o.default }, View: 'View', ActivityIndicator: 'Spinner' }));
vi.mock('react-native-unistyles', () => {
    const theme = { dark: false, colors: new Proxy({}, { get: () => '#111' }) };
    return { StyleSheet: { create: (styles: any) => (typeof styles === 'function' ? styles(theme) : styles), hairlineWidth: 1 }, useUnistyles: () => ({ theme }) };
});
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Icon', Octicons: 'Icon' }));
vi.mock('expo-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable', InteractionTouchableOpacity: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/text', () => ({ t: (key: string) => key, isChineseLanguage: () => false, getCurrentLanguage: () => 'en' }));
vi.mock('@/sync/storage', () => ({ useSetting: () => true, useSession: () => null }));
vi.mock('@/sync/ops', () => ({}));
vi.mock('./ChatWidthContext', () => ({ useChatMaxWidth: () => 800 }));
vi.mock('./layout', () => ({ layout: { maxWidth: 800 } }));
vi.mock('./FileIcon', () => ({ FileIcon: 'Icon' }));
vi.mock('./lmc/YulorIcon', () => ({ YulorIcon: 'Icon' }));
vi.mock('./TurnTimeline', () => ({ TurnTimeline: 'Timeline' }));
vi.mock('./MessageView', () => ({ MessageView: 'MessageView' }));
vi.mock('./CodeView', () => ({ CodeView: 'CodeView' }));
vi.mock('./tools/views/_all', () => ({ getToolViewComponent: () => null }));
vi.mock('./tools/knownTools', () => ({ knownTools: { think: { hidden: true } } }));
vi.mock('./tools/ToolSectionView', () => ({ ToolSectionView: 'Section' }));
vi.mock('./tools/ToolError', () => ({ ToolError: 'ToolError' }));
vi.mock('./tools/PermissionFooter', () => ({ PermissionFooter: 'PermissionFooter' }));
vi.mock('@/hooks/useGroupedMessages', () => ({ formatWorkDuration: () => '', generateGroupSummary: () => 'summary' }));
vi.mock('@/hooks/useElapsedTime', () => ({ useElapsedTime: () => 0 }));
vi.mock('@/utils/deliverResourceFile', () => ({ deliverResourceFile: vi.fn() }));
vi.mock('@/components/lmc/SessionStatusRing', () => ({ SessionStatusRing: 'Ring' }));
vi.mock('@/components/lmc/SmoothCollapsible', () => ({ SmoothChevron: 'Icon', SmoothCollapsible: ({ children }: any) => children }));
vi.mock('@/components/lmc/Toast', () => ({ showToast: vi.fn() }));
vi.mock('@/components/lmc/lmcColors', () => ({ lmcColors: () => ({}) }));
vi.mock('@/components/lmc/toolOverlayStore', () => ({ openSessionArtifact: vi.fn(), openSessionFile: vi.fn(), openToolDetail: vi.fn() }));

import { ToolGroupView } from './ToolGroupView';
import { ToolView } from './tools/ToolView';

const command = 'curl -u user:hunter2 https://host.example';
const tool = (patch: object = {}) => ({ name: 'Bash', state: 'completed', input: { command }, description: null, createdAt: 1, startedAt: 1, completedAt: 2, ...patch }) as any;

describe('a command in a collapsed row', () => {
    let root: any;
    beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });
    afterEach(() => { act(() => root?.unmount()); vi.unstubAllGlobals(); });
    const draw = (element: React.ReactElement) => { act(() => { root = create(element); }); return JSON.stringify(root.toJSON()); };
    const row = (value: any) => draw(React.createElement(ToolView, { tool: value, metadata: null, sessionId: 's', messageId: 'm' }));
    const group = (...tools: any[]) => draw(React.createElement(ToolGroupView, {
        group: { type: 'tool-group', id: 'g', hasRunning: false, messages: tools.map((value, i) => ({ kind: 'tool-call', id: 'm' + i, localId: null, createdAt: 1, children: [], tool: value })) } as any,
        metadata: null, sessionId: 's', expanded: true, onToggle: () => {},
    }));

    it.each([['the command alone', {}], ['a description repeating it', { description: 'Running ' + command }], ['an engine’s own runner', { name: 'exec', input: { cmd: command } }]])('names the program and hides its arguments: %s', (_name, patch) => {
        for (const drawn of [row(tool(patch)), group(tool(patch), tool(patch))]) {
            expect(drawn).toContain('curl');
            expect(drawn).not.toMatch(/hunter2|user:|-u /);
        }
    });

    it('does not quote a description that spells out a positional secret', () => {
        const patch = { description: 'Running redis-cli AUTH SAMPLE_VALUE', input: { parsed_cmd: [{ cmd: 'redis-cli AUTH SAMPLE_VALUE' }], description: 'redis-cli AUTH SAMPLE_VALUE' } };
        for (const drawn of [row(tool(patch)), group(tool(patch), tool(patch))]) {
            expect(drawn).toContain('· redis-cli');
            expect(drawn).not.toMatch(/SAMPLE_VALUE|AUTH/);
        }
        const mcpExecNoArgs = tool({ name: 'mcp__box__exec', description: 'Running redis-cli AUTH SAMPLE_VALUE', input: { description: 'Running redis-cli AUTH SAMPLE_VALUE' } });
        for (const drawn of [row(mcpExecNoArgs), group(mcpExecNoArgs, mcpExecNoArgs)]) {
            expect(drawn).not.toMatch(/SAMPLE_VALUE|AUTH/);
        }
        row({ ...mcpExecNoArgs, state: 'running', permission: { id: 'p3', status: 'pending' } });
        const pendingText = JSON.stringify(root.root.findAllByType('Text').map((node: any) => node.props.children));
        expect(pendingText).toContain('MCP: Box Exec');
        expect(pendingText).not.toMatch(/SAMPLE_VALUE|AUTH/);
    });

    it('shows a hidden reasoning call for as long as it carries a decision', () => {
        const think = (status?: string) => row(tool({ name: 'think', state: 'running', input: {}, ...(status ? { permission: { id: 'p', status } } : {}) }));
        for (const status of ['pending', 'denied', 'canceled']) expect(think(status), status).toContain('PermissionFooter');
        for (const status of [undefined, 'approved']) expect(think(status), String(status)).toBe('null');
    });

    it('still shows all of it beside the buttons that allow it', () => {
        const drawn = row(tool({ state: 'running', description: 'Check the page', permission: { id: 'p', status: 'pending' } }));
        expect(drawn).toContain(command);
        expect(drawn).not.toContain('Check the page');
        expect(drawn).not.toContain('"numberOfLines":1');
        expect(drawn).toContain('PermissionFooter');
        const chained = row(tool({
            name: 'CodexBash',
            state: 'running',
            input: {
                command: ['/usr/bin/zsh', '-lc', 'git status && git diff'],
                parsed_cmd: [{ cmd: 'git status' }, { cmd: 'git diff' }],
            },
            permission: { id: 'p2', status: 'pending' },
        }));
        expect(chained).toContain('git status && git diff');
    });
});
