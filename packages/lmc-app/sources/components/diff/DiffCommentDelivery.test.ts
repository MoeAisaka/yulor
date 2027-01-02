import * as React from 'react';
// @ts-expect-error react-test-renderer has no declarations in this workspace
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { DiffChunk } from './DiffChunk';
import { AllFilesDiffView } from '../AllFilesDiffView';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const mocks = vi.hoisted(() => ({
    send: vi.fn(), toast: vi.fn(),
    session: { shared: true, accessActions: ['send'] },
    status: { stagedFiles: [], unstagedFiles: [{ fullPath: 'file.ts', status: 'modified' }] },
}));
vi.mock('react-native', () => ({
    View: 'View', TextInput: 'TextInput', ScrollView: 'ScrollView', ActivityIndicator: 'Spinner',
    Platform: { OS: 'web' }, useWindowDimensions: () => ({ width: 1024 }),
}));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: { colors: {} } }), StyleSheet: { create: (obj: unknown) => obj },
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/ui/BusySlot', () => ({ BusySlot: 'BusySlot' }));
vi.mock('@/components/ui/StableTabLabel', () => ({ StableTabLabel: 'Label' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Icon' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('@/sync/sync', () => ({ sync: { sendMessage: mocks.send } }));
vi.mock('@/sync/storage', () => ({
    useSession: () => mocks.session, useSessionGitStatusFiles: () => mocks.status,
    storage: { getState: () => ({ sessions: { s: mocks.session } }) },
    useSettingMutable: () => ['unified', vi.fn()], useSessionMessages: () => ({ messages: [] }),
}));
vi.mock('@/sync/ops', () => ({}));
vi.mock('@/sync/gitStatusFiles', () => ({}));
vi.mock('@/sync/workspaceFeatures', () => ({}));
vi.mock('@/components/lmc/workspaceBusStore', () => ({}));
vi.mock('@/components/lmc/CheckpointsDialog', () => ({}));
vi.mock('@/components/lmc/Toast', () => ({ showToast: mocks.toast }));
vi.mock('@/components/lmc/lmcColors', () => ({ lmcColors: () => ({}) }));
vi.mock('@/modal', () => ({}));
vi.mock('./DiffFileView', () => ({ DiffFileView: 'File' }));
vi.mock('./DiffFilesList', () => ({ DiffFilesList: 'FileList' }));
vi.mock('./GitCommitBar', () => ({ GitCommitBar: 'Commit' }));
vi.mock('./CrossModelReviewBar', () => ({ CrossModelReviewBar: 'Review' }));
vi.mock('./DiffPalette', () => ({ useDiffPalette: () => ({}) }));
vi.mock('./useDiffDocument', () => ({ useDiffDocument: () => ({ files: [{ path: 'file.ts', rows: [] }] }) }));

describe.each(['DiffChunk', 'AllFilesDiffView'])('%s shared annotations', component => {
    it.each(['rejected', 'cancelled', 'throw'])('keeps comments available for retry after %s', async failure => {
        vi.clearAllMocks();
        const afterSend = vi.fn();
        const inline = component === 'DiffChunk';
        let tree: any;
        await act(async () => {
            tree = create(inline
                ? React.createElement(DiffChunk, { sessionId: 's', patch: 'patch' })
                : React.createElement(AllFilesDiffView, { sessionId: 's', onHeaderRightSlotChange: vi.fn(), onAfterSendComments: afterSend }));
        });
        try {
            const target = { filePath: 'file.ts', lineNumber: 1, side: 'new', lineText: 'line' };
            const byId = (testID: string) => tree.root.findByProps({ testID });
            if (inline) {
                await act(async () => tree.root.findByType('File').props.onLineComment(target));
                await act(async () => byId('diff-chunk-comment-input').props.onChangeText('keep my comment'));
                await act(async () => byId('diff-chunk-comment-save').props.onPress());
            } else {
                await act(async () => tree.root.findByType('FileList').props.onAddComment({ ...target, body: 'keep my comment' }));
            }
            const button = inline ? 'diff-chunk-send-comments' : 'diff-send-comments-button';
            if (failure === 'throw') mocks.send.mockRejectedValueOnce(new Error('denied'));
            else mocks.send.mockResolvedValueOnce(failure);
            await act(async () => byId(button).props.onPress());
            expect(mocks.send).toHaveBeenCalledWith('s', expect.stringContaining('keep my comment'));
            expect(mocks.toast).not.toHaveBeenCalledWith('lmc.workspace.diffSentDirectToast', 'info');
            expect(afterSend).not.toHaveBeenCalled();
            expect(byId(button).props.disabled).toBeFalsy();
            mocks.send.mockResolvedValueOnce('sent');
            await act(async () => byId(button).props.onPress());
            expect(mocks.send.mock.calls[1]).toEqual(mocks.send.mock.calls[0]);
            expect(mocks.toast).toHaveBeenCalledWith('lmc.workspace.diffSentDirectToast', 'info');
            expect(tree.root.findAllByProps({ testID: button })).toHaveLength(0);
        } finally { await act(async () => tree.unmount()); }
    });
});
