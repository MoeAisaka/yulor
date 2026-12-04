import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const show = vi.hoisted(() => vi.fn(() => 'preview-modal'));
vi.mock('react-native', () => ({ View: 'View', Platform: { OS: 'web' }, useWindowDimensions: () => ({ width: 1280, height: 800 }) }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { colors: { groupped: {} } } }) }));
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn() }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/FileViewPanel', () => ({ FileViewPanel: 'FileViewPanel' }));
vi.mock('@/components/AllFilesDiffView', () => ({ AllFilesDiffView: 'AllFilesDiffView' }));
vi.mock('@/components/lmc/Toast', () => ({ showToast: vi.fn() }));
vi.mock('@/components/codeReader/FileReaderTabBar', () => ({
    FileReaderTabBar: 'FileReaderTabBar',
    FileBreadcrumbs: 'FileBreadcrumbs',
}));
vi.mock('@/components/codeReader/QuickOpenFileDialog', () => ({
    openQuickOpenFileDialog: vi.fn(),
}));
vi.mock('@/modal/components/BaseModal', () => ({ BaseModal: 'BaseModal' }));
vi.mock('@/modal', () => ({ Modal: { show } }));
vi.mock('./UtilityDialog', () => ({ UtilityDialog: 'UtilityDialog' }));
vi.mock('@/text', () => ({ t: (key: string) => key }));
import { SessionPreviewDialog, openSessionFileDialog } from './SessionPreviewDialog';
import { useFileReaderStore } from '@/components/codeReader/fileReaderStore';

let tree: ReturnType<typeof create> | undefined;
beforeEach(() => {
    vi.clearAllMocks();
    useFileReaderStore.setState({ sessions: {} });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});
afterEach(async () => {
    if (tree) await act(async () => tree!.unmount());
    tree = undefined;
    vi.unstubAllGlobals();
});
describe('session preview window', () => {
    it.each(['claude', 'codex'])('hosts %s file controls inside a bounded native modal and closes through its owner', async sessionId => {
        const close = vi.fn();
        await act(async () => { tree = create(React.createElement(SessionPreviewDialog, { sessionId, filePath: 'D:\\Project\\report.md', onClose: close })); });
        const modal = tree!.root.findByType('BaseModal');
        const dialog = tree!.root.findByType('UtilityDialog');
        expect(modal.props.visible).toBe(true);
        expect(modal.props.blurBackdrop).toBe(true);
        expect(dialog.props.title).toBe('report.md');
        expect(dialog.props.maxWidth).toBe(1100);
        const panel = dialog.findByType('FileViewPanel');
        expect(panel.props.sessionId).toBe(sessionId);
        await act(async () => panel.props.onHeaderRightSlotChange(React.createElement('FileControls')));
        expect(dialog.findAllByType('FileControls')).toHaveLength(1);
        expect(dialog.findAllByType('AllFilesDiffView')).toHaveLength(0);
        await act(async () => modal.props.onClose());
        expect(close).toHaveBeenCalledOnce();
    });
    it('hosts change previews in the same window with their own toolbar', async () => {
        await act(async () => { tree = create(React.createElement(SessionPreviewDialog, { sessionId: 'codex', diffFile: 'src/main.ts' })); });
        const dialog = tree!.root.findByType('UtilityDialog');
        expect(dialog.props.title).toBe('files.changes');
        const diff = dialog.findByType('AllFilesDiffView');
        expect(diff.props.scrollToFile).toBe('src/main.ts');
        await act(async () => diff.props.onHeaderRightSlotChange(React.createElement('DiffControls')));
        expect(dialog.findAllByType('DiffControls')).toHaveLength(1);
        expect(dialog.findAllByType('FileViewPanel')).toHaveLength(0);
    });
    it('expands to a side-by-side split view on wide screens when splitPath is active', async () => {
        await act(async () => { tree = create(React.createElement(SessionPreviewDialog, { sessionId: 'codex', filePath: 'src/a.ts' })); });
        await act(async () => {
            useFileReaderStore.getState().openSplit('codex', 'src/b.ts', { line: 12 });
        });
        const dialog = tree!.root.findByType('UtilityDialog');
        expect(dialog.props.maxWidth).toBe(1420);
        const panels = dialog.findAllByType('FileViewPanel');
        expect(panels).toHaveLength(2);
        expect(panels[0].props.filePath).toBe('src/a.ts');
        expect(panels[1].props.filePath).toBe('src/b.ts');
        expect(panels[1].props.targetLine).toBe(12);
    });
    it('opens a floating file window for embedded transcript fallbacks', () => {
        expect(openSessionFileDialog('codex', '/project/report.md')).toBe(true);
        expect(show).toHaveBeenCalledWith(expect.objectContaining({ props: { sessionId: 'codex', filePath: '/project/report.md' }, blurBackdrop: true }));
    });
});
