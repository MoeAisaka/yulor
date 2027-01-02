import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sessionBash } from '@/sync/ops';
import { getGitStatusFiles, type GitFileStatus, type GitStatusFiles } from '@/sync/gitStatusFiles';
import { runWorkspaceDiagnostics } from './codeReader/codeDiagnostics';
import { fetchCommitFileDiff, fetchFileBlame, fetchFileHistory } from './codeReader/codeGitHistory';
import { InlineFileDiff } from './InlineFileDiff';
import { FileDiffPane } from './FileDiffPane';
import FileScreen from '@/app/(app)/session/[id]/file';

import FilesScreen from '@/app/(app)/session/[id]/files';
import { AllFilesDiffView } from './AllFilesDiffView';
import { FilesSidebar } from './FilesSidebar';
import { usePrefetchFileContents } from '@/hooks/usePrefetchFileContents';

const { cache, statuses, session } = vi.hoisted(() => ({ cache: vi.fn(), statuses: {} as Record<string, GitStatusFiles>, session: { metadata: { path: '/repo' } } }));
vi.mock('@/sync/storage', () => ({
    storage: { getState: () => ({
        sessions: { s: session }, applyFileCache: cache, sessionFileCache: {},
        getSessionPathKey: () => 'p', pathGitStatusFiles: statuses, applyGitStatusFiles: vi.fn(),
    }) },
    useSessionGitStatusFiles: () => statuses.p ?? null, useSessionGitStatus: () => null,
    useSessionMessages: () => ({ messages: [] }),
    useSettingMutable: () => ['unified', vi.fn()], useSession: () => session, useSessionFileCache: () => ({ diff: 'stale', content: 'old' }),
}));
vi.mock('@/sync/ops', () => ({ sessionBash: vi.fn(), sessionReadFile: async () => ({ success: true, content: btoa('complete') }) }));
vi.mock('@/sync/sync', () => ({ sync: {} }));
vi.mock('@/sync/apiSocket', () => ({ apiSocket: {} }));
vi.mock('@/modal', () => ({ Modal: {} }));
vi.mock('@/components/Item', () => ({ Item: 'Item' }));
vi.mock('@/components/ItemList', () => ({ ItemList: 'ItemList' }));
vi.mock('@/components/Shaker', () => ({ Shaker: 'Shaker' }));
vi.mock('@/sync/suggestionFile', () => ({ searchFiles: vi.fn() }));
vi.mock('@/components/diff/DiffFilesList', () => ({ DiffFilesList: 'DiffFilesList' }));
vi.mock('@/components/diff/GitCommitBar', () => ({ GitCommitBar: 'GitCommitBar' }));
vi.mock('@/components/diff/CrossModelReviewBar', () => ({ CrossModelReviewBar: 'CrossModelReviewBar' }));
vi.mock('@/sync/workspaceFeatures', () => ({}));
vi.mock('@/components/lmc/Toast', () => ({}));
vi.mock('@/components/lmc/CheckpointsDialog', () => ({}));
vi.mock('@/components/lmc/lmcColors', () => ({ lmcColors: () => ({}) }));
vi.mock('@/components/lmc/workspaceBusStore', () => ({}));
vi.mock('@/components/lmc/SmoothCollapsible', () => ({}));
vi.mock('@/components/AnimatedOverlay', () => ({}));
vi.mock('@/components/SideChatPanel', () => ({}));
vi.mock('@/components/codeReader/RepoSearchTab', () => ({}));
vi.mock('@/components/codeReader/ProblemsTab', () => ({}));
vi.mock('@/sync/projectFiles', () => ({}));
vi.mock('react-native-reanimated', () => ({ Easing: { out: vi.fn() } }));
vi.mock('expo-linear-gradient', () => ({}));
vi.mock('expo-router', () => ({ useFocusEffect: () => {}, useRouter: () => ({}), useLocalSearchParams: () => ({ id: 's', path: 'file' }) }));
vi.mock('@/utils/lmc/sessionFileUrl', () => ({ decodeSessionFilePathParam: () => 'file.ts' }));
vi.mock('react-native', () => ({ useWindowDimensions: () => ({ width: 1024 }), TextInput: 'TextInput', View: 'View', ScrollView: 'ScrollView', ActivityIndicator: 'ActivityIndicator', Platform: { OS: 'ios', select: () => ({}) } }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { colors: { groupped: {}, glass: {}, input: {}, diff: {} } } }), StyleSheet: { create: () => ({}) } }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/ui/StableTabLabel', () => ({ StableTabLabel: 'Label' }));
vi.mock('@/components/FileViewPanel', () => ({ FileViewPanel: 'FileViewPanel' }));
vi.mock('@/components/FileIcon', () => ({ FileIcon: 'Icon' }));
vi.mock('@/components/layout', () => ({ layout: {} }));
vi.mock('@/components/MobileGlass', () => ({ MobileGlassSurface: 'Glass' }));
vi.mock('@/components/SimpleSyntaxHighlighter', () => ({ SimpleSyntaxHighlighter: 'Code' }));
vi.mock('@/components/diff/DiffChunk', () => ({ DiffChunk: 'Chunk' }));
vi.mock('@/components/diff/DiffFileView', () => ({ DiffFileView: 'Diff' }));
vi.mock('@/components/diff/useDiffDocument', () => ({ useDiffDocument: () => ({ files: [] }) }));
vi.mock('@expo/vector-icons', () => ({ Octicons: 'Icon', Ionicons: 'Icon' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/text', () => ({ t: (key: string) => key, getCurrentLanguage: () => 'en' }));

const partial = { success: true, exitCode: 0, stdout: 'partial-output', stderr: '', truncated: true };
const bash = vi.mocked(sessionBash);
afterEach(() => { delete statuses.p; vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe('truncated bash responses with successful exits', () => {
    const status = { ...partial, stdout: '# branch.head main\n1 .M N... 100644 100644 100644 abc abc file.ts\n? new.ts', truncated: false };

    it('retains the entire status list but discards even parseable rows of a truncated numstat', async () => {
        bash.mockResolvedValueOnce(status).mockResolvedValueOnce({ ...partial, stdout: '10\t20\tfile.ts' });
        const files = await getGitStatusFiles('s');
        expect(files?.truncated).toBeFalsy();
        expect(files).toMatchObject({ branch: 'main', totalUnstaged: 2, unstagedFiles: [
            { fullPath: 'file.ts', linesAdded: 0, linesRemoved: 0 }, { fullPath: 'new.ts' },
        ] });
    });

    it('keeps the previous complete snapshot on truncated status and clears the warning on recovery', async () => {
        bash.mockResolvedValueOnce(status).mockResolvedValueOnce({ ...status, stdout: '10\t20\tfile.ts' });
        const previous = (await getGitStatusFiles('s'))!;
        statuses.p = previous;
        bash.mockResolvedValueOnce({ ...partial, stdout: '? incomplete' });
        statuses.p = (await getGitStatusFiles('s'))!;
        expect(statuses.p).toEqual({ ...previous, truncated: true });
        expect(bash).toHaveBeenCalledTimes(3);
        bash.mockResolvedValueOnce(status).mockResolvedValueOnce({ ...status, stdout: '10\t20\tfile.ts' });
        expect(await getGitStatusFiles('s')).toEqual(previous);
    });

    it.each(['files', 'sidebar', 'review', 'pane'])('shows a warning instead of an empty repository in %s', async kind => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        bash.mockResolvedValue(partial);
        statuses.p = (await getGitStatusFiles('s'))!;
        expect(statuses.p).toMatchObject({ truncated: true, stagedFiles: [], unstagedFiles: [] });
        const header = vi.fn();
        const element = kind === 'files' ? React.createElement(FilesScreen)
            : kind === 'review' ? React.createElement(AllFilesDiffView, { sessionId: 's', onHeaderRightSlotChange: header })
            : kind === 'sidebar' ? React.createElement(FilesSidebar, {
                sessionId: 's', openPanels: ['changes'], activePanel: 'changes', sideChats: [], activeSideChatId: null,
                onOpenPanel: vi.fn(), onSelectPanel: vi.fn(), onClosePanel: vi.fn(), onSelectSideChat: vi.fn(),
                onCloseSideChat: vi.fn(), onCreateSideChat: vi.fn(), canCreateSideChat: false, creatingSideChat: false,
            })
            : React.createElement(FileDiffPane, { sessionId: 's', change: { fullPath: 'file.ts', status: 'modified' } as GitFileStatus });
        if (kind === 'pane') bash.mockResolvedValueOnce({ ...status, stdout: '' });
        let tree: ReturnType<typeof create>;
        try {
            await act(async () => { tree = create(element); });
            const view = JSON.stringify(tree.toJSON());
            expect(view).toContain('codeReader.resultsTruncated');
            expect(view).not.toMatch(/files\.notRepo|files\.noChanges|diff\.noChanges/);
            if (kind === 'review') expect(header).toHaveBeenLastCalledWith(null);
        } finally {
            await act(async () => tree?.unmount());
        }
    });

    it('prefetches complete content without caching a truncated diff', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        bash.mockResolvedValueOnce({ ...status, stdout: '? file.ts' }).mockResolvedValue(partial);
        const files = await getGitStatusFiles('s');
        function Prefetch() {
            usePrefetchFileContents('s', files);
            return null;
        }
        let tree: ReturnType<typeof create>;
        try {
            await act(async () => { tree = create(React.createElement(Prefetch)); });
            expect(bash).toHaveBeenCalledTimes(3);
            expect(cache).toHaveBeenCalledWith('s', '/repo/file.ts', 'complete', null, false);
        } finally {
            await act(async () => tree?.unmount());
        }
    });

    it('does not report a clean diagnostic run or parse incomplete history', async () => {
        bash.mockResolvedValue(partial);
        const error = expect.stringContaining('truncated');
        expect(await runWorkspaceDiagnostics('s')).toMatchObject({ truncated: true, error, diagnostics: [] });
        expect(await fetchFileBlame('s', 'file.ts')).toEqual({ lines: [], error });
        expect(await fetchFileHistory('s', 'file.ts')).toEqual({ commits: [], error });
        expect(await fetchCommitFileDiff('s', 'abcdef1', 'file.ts')).toEqual({ patch: '', error });
    });

    it.each(['modified', 'untracked', 'pane', 'mobile'] as const)('discards partial output in %s', async kind => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        bash.mockResolvedValue(partial);
        const element = kind === 'mobile' ? React.createElement(FileScreen)
            : kind === 'pane' ? React.createElement(FileDiffPane, { sessionId: 's', change: { fullPath: 'file.ts', status: 'modified' } as GitFileStatus })
            : React.createElement(InlineFileDiff, { sessionId: 's', fullPath: 'file.ts', status: kind, onClose: vi.fn() });
        let tree: ReturnType<typeof create>;
        try {
            await act(async () => { tree = create(element); });
            const view = JSON.stringify(tree.toJSON());
            expect(view).toContain('codeReader.resultsTruncated');
            expect(view).not.toContain('partial-output');
            if (kind === 'mobile') expect(cache).toHaveBeenCalledWith('s', '/repo/file.ts', 'complete', null, false);
        } finally {
            await act(async () => tree?.unmount());
        }
    });
});
