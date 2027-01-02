// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    filePanelMounts: 0,
    stub: (name: string) => () => null as any,
}));

vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
    ScrollView: ({ children }: any) => React.createElement('div', {}, children),
    View: ({ children, testID, style, dataSet }: any) => {
        const flat = Array.isArray(style) ? Object.assign({}, ...style.filter(Boolean)) : style;
        return React.createElement('div', { 'data-testid': testID, 'data-hidden': flat?.display === 'none' ? 'true' : undefined, 'data-anchor': dataSet?.lmcPaneAnchor, 'data-ground': flat?.backgroundColor }, children);
    },
}));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: { create: (fn: any) => fn({ colors: { surface: 'low', surfaceHigh: 'high' } }) },
    useUnistyles: () => ({ theme: { dark: false, colors: {} } }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: ({ children, onPress, testID, accessibilityState }: any) => React.createElement(
        'button', { 'data-testid': testID, 'aria-selected': accessibilityState?.selected, onClick: onPress }, children,
    ),
}));
vi.mock('@/components/StyledText', () => ({ Text: ({ children }: any) => React.createElement('span', {}, children) }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/text', () => ({ t: (key: string) => key, getCurrentLanguage: () => 'en' }));
vi.mock('@/sync/storage', () => ({
    useSession: () => ({ metadata: { path: '/repo' } }),
    useSessionGitStatusFiles: () => ({
        stagedFiles: [],
        unstagedFiles: [{ fullPath: 'docs/prd.md', status: 'modified' }, { fullPath: 'gone.ts', status: 'deleted' }],
    }),
}));
vi.mock('expo-clipboard', () => ({ setStringAsync: async () => {} }));
vi.mock('@/components/FileIcon', () => ({ FileIcon: ({ fileName }: any) => React.createElement('i', { 'data-icon': fileName }) }));
vi.mock('@/components/codeReader/FileReaderTabBar', () => ({
    FileBreadcrumbs: ({ filePath }: any) => React.createElement('div', { 'data-testid': 'breadcrumbs' }, filePath),
}));
vi.mock('@/sync/sync', () => ({ sync: { onSessionVisible: () => {} } }));
vi.mock('@/utils/sessionUtils', () => ({ getSessionName: () => 'side' }));
vi.mock('@/hooks/useNavigateToSession', () => ({ useNavigateToSession: () => () => {} }));
vi.mock('@/hooks/useGitStatusFiles', () => ({ useGitStatusFiles: () => {} }));
vi.mock('./SessionStatusRing', () => ({ SessionStatusRing: state.stub('ring') }));
vi.mock('@/utils/lmc/sessionStatusLine', () => ({ describeLmcSessionStatus: () => ({ tone: 'idle' }) }));
vi.mock('./sessionRowTone', () => ({ resolveSessionRowTone: () => 'idle' }));
vi.mock('./lmcColors', () => ({ lmcColors: () => ({}) }));
vi.mock('./Toast', () => ({ showToast: () => {} }));
vi.mock('./PlanReviewPane', () => ({ PlanReviewPane: state.stub('plan') }));
vi.mock('./LivePreviewPane', () => ({ LivePreviewPane: state.stub('preview') }));
vi.mock('./SharedTerminalPane', () => ({ SharedTerminalPane: () => React.createElement('div', { 'data-testid': 'terminal-body' }) }));
vi.mock('./RemoteBrowserPane', () => ({ RemoteBrowserPane: state.stub('browser') }));
vi.mock('@/components/markdown/interactiveSandbox', () => ({ SANDBOX_FLAGS: '', parseSandboxEvent: () => null, wrapForSandbox: (html: string) => html }));
vi.mock('@/utils/lmc/artifactExport', () => ({ downloadStandaloneHtml: () => {} }));
vi.mock('@/utils/lmc/splitPane', () => ({ closeSplitView: () => {}, openSessionInSplitView: () => {} }));
vi.mock('@/sync/workspaceFeatures', () => ({ submitInteractiveAction: async () => {} }));
vi.mock('@/-session/SessionView', () => ({ SessionViewLoaded: state.stub('session') }));
vi.mock('./HubWorkersStageTab', () => ({ HubWorkersStageTab: () => React.createElement('div', { 'data-testid': 'workers-body' }) }));
vi.mock('@/components/FileViewPanel', () => ({
    FileViewPanel: ({ filePath, draftKey, previewRequestSeq }: any) => {
        React.useEffect(() => { state.filePanelMounts++; }, []);
        return React.createElement('div', { 'data-testid': 'file-panel', 'data-draft': draftKey, 'data-preview': previewRequestSeq }, filePath);
    },
}));
vi.mock('@/components/AllFilesDiffView', () => ({ AllFilesDiffView: () => React.createElement('div', { 'data-testid': 'diff-body' }) }));
vi.mock('@/components/codeReader/fileReaderStore', () => ({ useSessionReaderState: () => ({ tabs: ['src/open.ts'] }) }));
vi.mock('@/components/codeReader/QuickOpenFileDialog', () => ({ openQuickOpenFileDialog: () => {} }));

import { SplitSessionPane } from './SplitSessionPane';
import { useWorkspaceBus } from './workspaceBusStore';

/** Mirrors how SessionView maps the store onto the pane's props. */
function Harness({ terminal }: { terminal?: boolean }) {
    const bus = useWorkspaceBus();
    return React.createElement(SplitSessionPane, {
        primarySessionId: 's1',
        splitSessionId: null,
        pinnedArtifact: null,
        onUnpinArtifact: () => {},
        showTerminalPane: terminal,
        showFilesPane: bus.openFilesSessionId === 's1',
        filesPath: bus.openStageFilePath,
        onCloseFilesPane: bus.closeFilesStage,
        showDiffPane: bus.openDiffSessionId === 's1',
        onCloseDiffPane: bus.closeDiffStage,
        showWorkersPane: bus.openWorkersSessionId === 's1',
        onCloseWorkersPane: bus.closeWorkersStage,
        canOpenRepoTabs: true,
        canOpenWorkersTab: true,
    });
}

describe('SplitSessionPane stage tabs', () => {
    let container: HTMLDivElement;
    let root: Root;
    const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
    const click = (id: string) => act(() => byTestId(id)!.click());
    const render = (terminal?: boolean) => act(() => root.render(React.createElement(Harness, { terminal })));
    const bus = () => useWorkspaceBus.getState();

    beforeEach(() => {
        (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
        state.filePanelMounts = 0;
        bus().closeFilesStage();
        bus().closeDiffStage();
        bus().closeWorkersStage();
        useWorkspaceBus.setState({ closedStageFiles: {}, stagePreviewRequest: null });
        container = document.createElement('div');
        root = createRoot(container);
    });
    afterEach(() => act(() => root.unmount()));

    it('keeps the buttons of a header together on its own ground, after the title, so a long one passes under them', () => {
        act(() => root.render(React.createElement(SplitSessionPane, { primarySessionId: 's1', splitSessionId: null, pinnedArtifact: { id: 'a', sessionId: 's1', title: 'A long title', html: '' } as any, onUnpinArtifact: () => {} })));
        const actions = byTestId('split-pane-actions')!;
        expect([actions.dataset.anchor, actions.dataset.ground, actions.parentElement!.dataset.ground]).toEqual(['end', 'high', 'high']);
        expect([...actions.children].map((button) => (button as HTMLElement).dataset.testid)).toEqual(['pinned-artifact-export', 'pinned-artifact-close']);
        expect([actions.previousElementSibling!.textContent, actions.nextElementSibling]).toEqual(['A long title', null]);
        // The line on the left and the ground are a layer behind everything else.
        expect(byTestId('desktop-split-pane')!.firstElementChild).toBe(byTestId('split-pane-ground'));
    });

    it('renders nothing without a tab', () => {
        render();
        expect(container.textContent).toBe('');
    });

    it('opens stage tabs from launchers and keeps the file reader mounted across switches', () => {
        act(() => bus().openFilesStage('s1'));
        render();
        expect(byTestId('stage-files-empty')).not.toBeNull();
        expect(byTestId('stage-file-src/open.ts')).not.toBeNull();
        expect(byTestId('stage-file-gone.ts')).toBeNull();

        click('stage-file-docs/prd.md');
        expect(byTestId('file-panel')!.textContent).toBe('docs/prd.md');
        expect(byTestId('file-panel')!.getAttribute('data-draft')).toBe('s1:docs/prd.md');

        click('stage-open-diff');
        expect(byTestId('diff-body')).not.toBeNull();
        expect(byTestId('file-panel')!.closest('[data-hidden]')).not.toBeNull();
        click('stage-tab-files');
        expect(byTestId('file-panel')!.closest('[data-hidden]')).toBeNull();
        expect(state.filePanelMounts).toBe(1);

        click('stage-open-workers');
        expect(byTestId('workers-body')).not.toBeNull();
        expect(byTestId('stage-open-workers')).toBeNull();
    });

    it('gives each file tab an icon and its own close, moving to the neighbour', () => {
        act(() => bus().openFilesStage('s1', '/repo/docs/prd.md'));
        render();
        // The absolute path and the changed list are the same file: one tab, shown relative.
        expect(container.querySelectorAll('[data-testid^="stage-file-"][data-testid$="prd.md"]:not([data-testid*="close"])')).toHaveLength(1);
        expect(byTestId('stage-file-docs/prd.md')!.getAttribute('aria-selected')).toBe('true');
        expect(container.querySelector('[data-icon="prd.md"]')).not.toBeNull();
        const toolbar = byTestId('stage-file-toolbar')!;
        expect(toolbar.querySelector('[data-testid="breadcrumbs"]')!.textContent).toBe('docs/prd.md');

        click('stage-file-close-docs/prd.md');
        // Still changed in git, but closing it must stick.
        expect(byTestId('stage-file-docs/prd.md')).toBeNull();
        expect(byTestId('file-panel')!.textContent).toBe('src/open.ts');

        // Closing a tab that is not current leaves the reader alone.
        act(() => bus().openFilesStage('s1', 'docs/prd.md'));
        expect(byTestId('stage-file-docs/prd.md')).not.toBeNull();
        expect(bus().closedStageFiles.s1).toEqual([]);
        click('stage-file-close-src/open.ts');
        expect(byTestId('file-panel')!.textContent).toBe('docs/prd.md');
        click('stage-file-close-docs/prd.md');
        expect(byTestId('stage-files-empty')).not.toBeNull();
        expect(byTestId('file-panel')).toBeNull();
    });

    it('asks the reader for the rendered preview when an artifact is opened', () => {
        act(() => bus().openFilesStage('s1', 'docs/prd.md'));
        render();
        expect(byTestId('file-panel')!.getAttribute('data-preview')).toBeNull();
        act(() => bus().openFilesStage('s1', '/repo/docs/prd.md', { preview: true }));
        expect(Number(byTestId('file-panel')!.getAttribute('data-preview'))).toBeGreaterThan(0);
        expect(byTestId('file-panel')!.textContent).toBe('docs/prd.md');
    });

    it('closes each tab on its own and falls back to what is left', () => {
        act(() => bus().openDiffStage('s1'));
        act(() => bus().openWorkersStage('s1'));
        render(true);
        // The latest explicit request beats the auto-activated terminal.
        expect(byTestId('stage-tab-workers')!.getAttribute('aria-selected')).toBe('true');
        click('stage-tab-close-workers');
        expect(byTestId('terminal-body')).not.toBeNull();
        click('stage-tab-close-diff');
        expect(byTestId('diff-body')).toBeNull();
        expect(byTestId('terminal-body')).not.toBeNull();
    });
});
