import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { modalShow, modalHide, refreshMyHonors } = vi.hoisted(() => ({
    refreshMyHonors: vi.fn(async () => null),
    modalShow: vi.fn(),
    modalHide: vi.fn(),
}));

vi.mock('react-native', () => ({
    useWindowDimensions: () => ({ width: 1280, height: 800 }),
    Platform: { OS: 'web' },
    ScrollView: 'ScrollView',
    View: 'View',
}));
vi.mock('@/modal', () => ({ Modal: { show: modalShow, hide: modalHide } }));
vi.mock('@/components/usage/LeaderboardPanel', () => ({ LeaderboardPanel: 'LeaderboardPanel' }));
vi.mock('./UtilityDialog', () => ({ UtilityDialog: (props: any) => React.createElement('UtilityDialog', props, props.headerRight, props.children) }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { colors: {} } }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/components/ui/tokens', () => ({ uiDialog: { workspaceWidth: 1180 } }));
vi.mock('./honors/honorCopy', () => ({ honorCopy: () => ({ shopDialogTitle: 'shop-title', backToLeaderboard: 'back' }) }));
vi.mock('./settings/lazySettingsPanes', () => ({ LazyCommunityFeaturesPane: 'CommunityPane' }));
vi.mock('@/sync/useMemberHonors', () => ({ refreshMyHonors }));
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

    it('switches to the shop inside the same dialog and back, without stacking a modal', async () => {
        let tree: any;
        await act(async () => { tree = create(React.createElement(LeaderboardDialog, {})); });
        const panel = () => tree.root.findByType('LeaderboardPanel');
        expect(tree.root.findAllByType('CommunityPane')).toHaveLength(0);
        refreshMyHonors.mockClear();
        await act(async () => { panel().props.onOpenCommunity('shop'); });
        expect(tree.root.findByType('CommunityPane').props).toMatchObject({ initialTab: 'shop', showAdminTab: false });
        expect(tree.root.findByType('UtilityDialog').props.title).toBe('shop-title');
        expect(panel()).toBeTruthy();
        expect(modalShow).not.toHaveBeenCalled();
        await act(async () => { tree.root.findByProps({ testID: 'leaderboard-back' }).props.onPress(); });
        expect(tree.root.findAllByType('CommunityPane')).toHaveLength(0);
        expect(tree.root.findByType('UtilityDialog').props.title).toBe('lmc.leaderboard.tab');
        expect(refreshMyHonors).toHaveBeenCalledTimes(2);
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
