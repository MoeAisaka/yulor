import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { modalShow, open, flags, refreshMyHonors, account, push } = vi.hoisted(() => ({
    refreshMyHonors: vi.fn(async () => null),
    modalShow: vi.fn(),
    open: vi.fn(),
    flags: { leaderboardEnabled: true },
    account: { canViewBriefings: false },
    push: vi.fn(),
}));

vi.mock('react-native', () => ({
    useWindowDimensions: () => ({ width: 1280, height: 800 }),
    Platform: { OS: 'web' },
    ScrollView: 'ScrollView',
    View: 'View',
}));
vi.mock('@/modal', () => ({ Modal: { show: modalShow } }));
vi.mock('@/components/usage/LeaderboardPanel', () => ({ LeaderboardPanel: 'LeaderboardPanel' }));
vi.mock('./StandalonePage', () => ({ StandaloneRedirect: 'StandaloneRedirect', StandalonePage: (props: any) => React.createElement('Page', props, props.headerRight, props.children) }));
vi.mock('./standaloneNavigation', () => ({ openStandalonePage: open }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { colors: {} } }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('./honors/honorCopy', () => ({ honorCopy: () => ({ shopDialogTitle: 'shop-title', backToLeaderboard: 'back' }) }));
vi.mock('./settings/lazySettingsPanes', () => ({ LazyCommunityFeaturesPane: 'CommunityPane' }));
vi.mock('@/sync/useMemberHonors', () => ({ refreshMyHonors, useCommunityFeatures: () => flags }));
vi.mock('@/text', () => ({ t: (key: string) => key, getCurrentLanguage: () => 'en', isChineseLanguage: () => false }));
vi.mock('expo-router', () => ({ useRouter: () => ({ push }) }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => account }));

import { LeaderboardPage, memberUsageHref, openLeaderboard } from './LeaderboardDialog';

describe('LeaderboardDialog', () => {
    beforeEach(() => {
        modalShow.mockReset();
        open.mockReset();
        flags.leaderboardEnabled = true;
        account.canViewBriefings = false;
    });

    it('renders LeaderboardPanel on a page of its own', async () => {
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(LeaderboardPage));
        });
        const dialog = tree.root.findByType('Page');
        expect(dialog.props.title).toBe('lmc.leaderboard.tab');
        expect(dialog.props.testID).toBe('leaderboard-page');
        const panels = tree.root.findAllByType('LeaderboardPanel');
        expect(panels).toHaveLength(1);
        expect(panels[0].props.layout).toBe('dialog');
        await act(async () => tree.unmount());
    });

    it('switches to the shop inside the same page and back, without stacking a modal', async () => {
        let tree: any;
        await act(async () => { tree = create(React.createElement(LeaderboardPage)); });
        const panel = () => tree.root.findByType('LeaderboardPanel');
        expect(tree.root.findAllByType('CommunityPane')).toHaveLength(0);
        refreshMyHonors.mockClear();
        await act(async () => { panel().props.onOpenCommunity('shop'); });
        expect(tree.root.findByType('CommunityPane').props).toMatchObject({ initialTab: 'shop', showAdminTab: false });
        expect(tree.root.findByType('Page').props.title).toBe('shop-title');
        expect(panel()).toBeTruthy();
        expect(modalShow).not.toHaveBeenCalled();
        await act(async () => { tree.root.findByProps({ testID: 'leaderboard-back' }).props.onPress(); });
        expect(tree.root.findAllByType('CommunityPane')).toHaveLength(0);
        expect(tree.root.findByType('Page').props.title).toBe('lmc.leaderboard.tab');
        expect(refreshMyHonors).toHaveBeenCalledTimes(2);
        await act(async () => tree.unmount());
    });

    it('leads to the usage summary only for those who may enter the Reading Room', async () => {
        for (const allowed of [false, true]) {
            account.canViewBriefings = allowed;
            let tree: any;
            await act(async () => { tree = create(React.createElement(LeaderboardPage)); });
            const buttons = tree.root.findAllByProps({ testID: 'leaderboard-usage' });
            expect(buttons).toHaveLength(allowed ? 1 : 0);
            if (allowed) buttons[0].props.onPress();
            await act(async () => tree.unmount());
        }
        expect(push.mock.calls).toEqual([['/briefings?tab=usage']]);
        expect(memberUsageHref('a b&c')).toBe('/briefings?tab=usage&member=a%20b%26c');
    });

    it('opens by address', () => {
        openLeaderboard();
        expect(open.mock.calls).toEqual([['/leaderboard']]);
    });

    it('is not there while the leaderboard is switched off', async () => {
        flags.leaderboardEnabled = false;
        let tree: any;
        await act(async () => { tree = create(React.createElement(LeaderboardPage)); });
        expect(tree.root.findAllByType('StandaloneRedirect')).toHaveLength(1);
        expect(tree.root.findAllByType('LeaderboardPanel')).toHaveLength(0);
    });
});
