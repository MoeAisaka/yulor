import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { modalShow, modalHide } = vi.hoisted(() => ({
    modalShow: vi.fn(),
    modalHide: vi.fn(),
}));

vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
    ScrollView: 'ScrollView',
    View: 'View',
}));
vi.mock('@/modal', () => ({ Modal: { show: modalShow, hide: modalHide } }));
vi.mock('@/components/usage/LeaderboardPanel', () => ({ LeaderboardPanel: 'LeaderboardPanel' }));
vi.mock('./UtilityDialog', () => ({ UtilityDialog: 'UtilityDialog' }));
vi.mock('@/text', () => ({ t: (key: string) => key }));

import { LeaderboardDialog, openLeaderboard } from './LeaderboardDialog';
import { uiDialog } from '@/components/ui/tokens';

describe('LeaderboardDialog', () => {
    beforeEach(() => {
        modalShow.mockReset();
        modalHide.mockReset();
        modalShow.mockImplementation(() => `modal-${modalShow.mock.calls.length}`);
    });

    it('renders LeaderboardPanel inside a workspace-width scrollable UtilityDialog', async () => {
        const onClose = vi.fn();
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(LeaderboardDialog, { onClose }));
        });
        const dialog = tree.root.findByType('UtilityDialog');
        expect(dialog.props.title).toBe('lmc.leaderboard.tab');
        expect(dialog.props.maxWidth).toBe(uiDialog.workspaceWidth);
        expect(dialog.props.testID).toBe('leaderboard-dialog');
        const panels = tree.root.findAllByType('LeaderboardPanel');
        expect(panels).toHaveLength(1);
        expect(panels[0].props.layout).toBe('dialog');
        dialog.props.onClose();
        expect(onClose).toHaveBeenCalledTimes(1);
        await act(async () => tree.unmount());
    });

    it('deduplicates openLeaderboard modal instances instead of stacking duplicates', () => {
        openLeaderboard();
        expect(modalShow).toHaveBeenCalledTimes(1);
        expect(modalShow).toHaveBeenLastCalledWith({
            component: LeaderboardDialog,
            props: {},
            staticWebPresentation: true,
            animateExit: true,
        });
        openLeaderboard();
        expect(modalHide).toHaveBeenCalledWith('modal-1');
        expect(modalShow).toHaveBeenCalledTimes(2);
    });
});
