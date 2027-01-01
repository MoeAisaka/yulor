import * as React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    modalShow: vi.fn(),
    modalHide: vi.fn(),
    openFeedback: vi.fn(),
    openMarketplace: vi.fn(),
    openLmcSettings: vi.fn(),
    openLiaisonHub: vi.fn(),
    openSpecialistsHub: vi.fn(),
    push: vi.fn(),
    reloadHub: vi.fn(async () => {}),
    resourceHub: true,
    showToast: vi.fn(),
    refreshInbox: vi.fn(),
    markInboxItemReadOptimistic: vi.fn(),
    markAllInboxReadOptimistic: vi.fn(),
    deleteInboxItemOptimistic: vi.fn(),
    inboxState: {
        items: [] as any[],
        unreadCount: 0,
        total: 0,
        loaded: true,
        loading: false,
        error: null as string | null,
    },
}));

const theme = vi.hoisted(() => ({
    dark: false,
    colors: {
        surface: 'white',
        surfacePressed: 'gray',
        divider: 'silver',
        text: 'black',
        textSecondary: 'dimgray',
        textDestructive: 'red',
    },
}));

vi.mock('react-native', () => ({
    View: 'View',
    ScrollView: 'ScrollView',
    ActivityIndicator: 'ActivityIndicator',
    Platform: { OS: 'web' },
}));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: { hairlineWidth: 1, create: (fn: any) => (typeof fn === 'function' ? fn(theme) : fn) },
    useUnistyles: () => ({ theme }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/modal', () => ({ Modal: { show: mocks.modalShow, hide: mocks.modalHide } }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'zh-Hans', isChineseLanguage: () => true, t: (key: string) => key === 'lmc.specialists.reviewReturned' ? '评审退回' : key }));
vi.mock('@/utils/lmc/sessionStatusLine', () => ({ formatRelativeShort: () => '2m' }));
vi.mock('@/components/ui/tokens', () => {
    const tone = { fg: 'fg', bg: 'bg', border: 'border' };
    return {
        touchTarget: () => ({}),
        uiDangerSolid: () => ({ bg: 'dangerBg', fg: 'dangerFg' }),
        uiDialog: { compactWidth: 640 },
        uiFont: { micro: { fontSize: 11, lineHeight: 14 } },
        uiRadius: { control: 8, pill: 999 },
        uiTones: () => ({ neutral: tone, accent: tone, success: tone, warning: tone, danger: tone }),
    };
});
vi.mock('./lmcColors', () => ({
    lmcColors: () => ({ border: 'border', subtle: 'subtle', rowSelected: 'selected', brand: 'brand' }),
}));
vi.mock('./UtilityDialog', () => ({ UtilityDialog: 'UtilityDialog' }));
vi.mock('./settings/settingsPrimitives', () => {
    const ReactLib = require('react');
    return {
        SettingsSegmentedControl: ({ testID, testIDPrefix, options, onChange, value }: any) =>
            ReactLib.createElement(
                'View',
                { testID, value },
                options.map((o: any) =>
                    ReactLib.createElement('Pressable', {
                        key: o.value,
                        testID: `${testIDPrefix}-${o.value}`,
                        onPress: () => onChange(o.value),
                    })),
            ),
    };
});
vi.mock('./Toast', () => ({ showToast: mocks.showToast }));
vi.mock('./FeedbackDialog', () => ({ openFeedback: mocks.openFeedback }));
vi.mock('./ScheduledRoutinesDialog', () => ({ openLiaisonHub: mocks.openLiaisonHub, openSpecialistsHub: mocks.openSpecialistsHub }));
vi.mock('./MarketplaceDialog', () => ({ openMarketplace: mocks.openMarketplace }));
vi.mock('./settings/LmcSettingsDialog', () => ({ openLmcSettings: mocks.openLmcSettings }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => ({ resourceHub: mocks.resourceHub }) }));
vi.mock('expo-router', () => ({ router: { push: mocks.push } }));
vi.mock('@/hooks/useNavigateToSession', () => ({ navigateToSession: (router: any, id: string) => router.push(`/session/${encodeURIComponent(id)}`) }));
vi.mock('@/sync/apiResourceHub', () => ({ loadSessionResourceHubPublications: mocks.reloadHub }));
vi.mock('@/sync/apiInbox', () => ({
    useInboxStore: () => mocks.inboxState,
    useUnreadInboxCount: () => mocks.inboxState.unreadCount,
    refreshInbox: mocks.refreshInbox,
    markInboxItemReadOptimistic: mocks.markInboxItemReadOptimistic,
    markAllInboxReadOptimistic: mocks.markAllInboxReadOptimistic,
    deleteInboxItemOptimistic: mocks.deleteInboxItemOptimistic,
    formatInboxBadgeCount: (n: number) => (n > 99 ? '99+' : String(n)),
}));

import { NotificationInboxButton, NotificationInboxDialog, openNotificationInbox } from './NotificationInboxDialog';

const byTestId = (tree: any, id: string) =>
    tree.root.findAll((n: any) => typeof n.type === 'string' && n.props?.testID === id);

const flush = async () => {
    for (let i = 0; i < 4; i += 1) await act(async () => { await Promise.resolve(); });
};

describe('NotificationInboxDialog & NotificationInboxButton', () => {
    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        for (const fn of Object.values(mocks)) {
            if (typeof fn === 'function' && 'mockReset' in fn) (fn as any).mockReset();
        }
        mocks.modalShow.mockImplementation(() => `inbox-modal-${mocks.modalShow.mock.calls.length}`);
        mocks.markAllInboxReadOptimistic.mockResolvedValue(true);
        mocks.deleteInboxItemOptimistic.mockResolvedValue(true);
        mocks.inboxState = {
            items: [
                {
                    id: 'n1',
                    accountId: 'acc-1',
                    kind: 'feedback_status',
                    title: '你的反馈「消息盒子」已修复',
                    body: '修复版本 v2.10.151',
                    statusBadge: 'resolved',
                    target: { type: 'feedback', id: 'fb_2284bc79aaf1' },
                    createdAt: 1798200000000,
                    readAt: null,
                },
                {
                    id: 'n2',
                    accountId: 'acc-1',
                    kind: 'marketplace_review',
                    title: '能力「datawork-agent」已过审',
                    body: '已对外发布',
                    statusBadge: 'approve',
                    target: { type: 'marketplace', id: 'community-123' },
                    createdAt: 1798199000000,
                    readAt: 1798199500000,
                },
            ],
            unreadCount: 1,
            total: 2,
            loaded: true,
            loading: false,
            error: null,
        };
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('renders unread count badge on NotificationInboxButton and opens modal on press', async () => {
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(NotificationInboxButton, { testID: 'sidebar-inbox-button' }));
        });
        expect(byTestId(tree, 'sidebar-inbox-button-badge')).toHaveLength(1);
        await act(async () => {
            byTestId(tree, 'sidebar-inbox-button')[0].props.onPress();
        });
        expect(mocks.modalShow).toHaveBeenCalledTimes(1);

        // Deduplicates repeated opens without stacking.
        openNotificationInbox();
        expect(mocks.modalHide).toHaveBeenCalledWith('inbox-modal-1');
        expect(mocks.modalShow).toHaveBeenCalledTimes(2);
    });

    it('names each colleague notice in the reader’s language and opens the request itself', async () => {
        const notice = (id: string, kind: string, statusBadge: string) => ({ ...mocks.inboxState.items[0], id, kind, statusBadge, title: id, target: { type: 'liaison', id: `req-${id}` } });
        mocks.inboxState = { ...mocks.inboxState, items: [notice('l1', 'liaison_request', '待确认应答'), notice('l2', 'liaison_reply', '已回复'), notice('l3', 'liaison_auto_reply', '自动只读应答')] };
        let tree: any;
        await act(async () => { tree = create(React.createElement(NotificationInboxDialog, { onClose: vi.fn() })); });
        await flush();
        expect(['l1', 'l2', 'l3'].map((id) => byTestId(tree, `inbox-open-${id}`)[0].props.accessibilityLabel)).toEqual(['协同请求 l1', '协同回复 l2', '自动回复 l3']);
        await act(async () => { byTestId(tree, 'inbox-open-l1')[0].props.onPress(); });
        await vi.waitFor(() => expect(mocks.openLiaisonHub).toHaveBeenCalledWith('req-l1'));
    });

    it('names and colours specialist runs, and opens the run itself', async () => {
        const base = { ...mocks.inboxState.items[0], statusBadge: null, target: { type: 'specialist', id: 'sr_1234567890' } };
        mocks.inboxState = { ...mocks.inboxState, items: [
            { ...base, id: 'p1', kind: 'specialist_approval', title: 'p1', statusBadge: '待审批' },
            { ...base, id: 'p2', kind: 'specialist_completed', title: 'p2', statusBadge: '已结单' },
            { ...base, id: 'p3', kind: 'specialist_failed', title: 'p3', statusBadge: '执行异常' },
            { ...base, id: 'p5', kind: 'specialist_completed', title: 'p5', statusBadge: '评审退回' },
            { ...base, id: 'p4', kind: 'specialist_failed', title: 'p4', statusBadge: '已中止' },
        ] };
        let tree: any;
        await act(async () => { tree = create(React.createElement(NotificationInboxDialog, { onClose: vi.fn() })); });
        await flush();
        expect(['p1', 'p2', 'p3', 'p4', 'p5'].map((id) => byTestId(tree, `inbox-open-${id}`)[0].props.accessibilityLabel)).toEqual(['专员待审批 p1', '专员已结单 p2', '专员异常 p3', '专员已中止 p4', '评审退回 p5']);
        await act(async () => { byTestId(tree, 'inbox-open-p1')[0].props.onPress(); });
        await vi.waitFor(() => expect(mocks.openSpecialistsHub).toHaveBeenCalledWith('sr_1234567890'));
    });

    it('names a follow-up and opens the resource it is about', async () => {
        mocks.inboxState = { ...mocks.inboxState, items: [{ ...mocks.inboxState.items[0], id: 'u1', kind: 'resource_hub_followup', statusBadge: '待跟进', title: 'u1', target: { type: 'resource_hub', id: 'res/1' } }] };
        let tree: any;
        await act(async () => { tree = create(React.createElement(NotificationInboxDialog, { onClose: vi.fn() })); });
        await flush();
        expect(byTestId(tree, 'inbox-open-u1')[0].props.accessibilityLabel).toBe('交代跟进 u1');
        await act(async () => { byTestId(tree, 'inbox-open-u1')[0].props.onPress(); });
        await vi.waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/resources/res%2F1'));
    });

    it('renders resource_hub_review badge & icon cleanly and routes pending confirmations to the pending resource view', async () => {
        mocks.push.mockClear();
        mocks.inboxState = {
            ...mocks.inboxState,
            items: [{
                ...mocks.inboxState.items[0],
                id: 'r1',
                kind: 'resource_hub_review',
                statusBadge: '待审核',
                title: '待确认公开：复盘报告 V2',
                target: { type: 'resource_hub', id: 'res_v2' },
            }],
        };
        let tree: any;
        await act(async () => { tree = create(React.createElement(NotificationInboxDialog, { onClose: vi.fn() })); });
        await flush();
        expect(byTestId(tree, 'inbox-open-r1')[0].props.accessibilityLabel).toBe('待确认 待确认公开：复盘报告 V2');
        await act(async () => { byTestId(tree, 'inbox-open-r1')[0].props.onPress(); });
        await vi.waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/resources?review=pending&id=res_v2'));
    });

    it('opens the chat of a resource conflict, and refreshes its receipts only where a hub is connected', async () => {
        const notice = { ...mocks.inboxState.items[0], id: 'c1', kind: 'resource_hub_conflict', statusBadge: null, title: 'c1', target: { type: 'session', id: 'chat/1' } };
        mocks.inboxState = { ...mocks.inboxState, items: [notice] };
        for (const connected of [true, false]) {
            mocks.resourceHub = connected;
            mocks.push.mockClear();
            mocks.reloadHub.mockClear();
            const onClose = vi.fn();
            let tree: any;
            await act(async () => { tree = create(React.createElement(NotificationInboxDialog, { onClose })); });
            await flush();
            expect(byTestId(tree, 'inbox-open-c1')[0].props.accessibilityLabel).toBe('资源更新冲突 c1');
            await act(async () => { byTestId(tree, 'inbox-open-c1')[0].props.onPress(); });
            await vi.waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/session/chat%2F1'));
            await flush();
            expect(onClose).toHaveBeenCalled();
            if (connected) await vi.waitFor(() => expect(mocks.reloadHub).toHaveBeenCalledWith('chat/1', { force: true }));
            else expect(mocks.reloadHub).not.toHaveBeenCalled();
            act(() => tree.unmount());
        }
        mocks.resourceHub = true;
    });

    it('filters All/Unread, marks read and jumps to exact feedback target, and keeps delete sibling-only', async () => {
        const onClose = vi.fn();
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(NotificationInboxDialog, { onClose }));
        });
        await flush();

        expect(mocks.refreshInbox).toHaveBeenCalledWith({ force: true });
        expect(byTestId(tree, 'inbox-row-n1')).toHaveLength(1);
        expect(byTestId(tree, 'inbox-row-n2')).toHaveLength(1);

        // Root fills UtilityDialog height without a hardcoded maxHeight cap that leaves a blank bottom band.
        const rootStyle = byTestId(tree, 'inbox-root')[0].props.style;
        expect(rootStyle).toMatchObject({ flex: 1, minHeight: 0 });
        expect(rootStyle.maxHeight).toBeUndefined();

        // Ensure delete Pressable is NOT nested inside the open Pressable.
        const openBtn = byTestId(tree, 'inbox-open-n1')[0];
        const nestedPressables = openBtn.findAll((n: any) => n !== openBtn && n.type === 'Pressable');
        expect(nestedPressables).toHaveLength(0);

        // Filter to unread only -> hides read item n2.
        await act(async () => {
            byTestId(tree, 'inbox-filter-unread')[0].props.onPress();
        });
        expect(byTestId(tree, 'inbox-row-n1')).toHaveLength(1);
        expect(byTestId(tree, 'inbox-row-n2')).toHaveLength(0);

        // Clicking feedback notification marks read, closes inbox, and jumps directly to the feedback post.
        await act(async () => {
            byTestId(tree, 'inbox-open-n1')[0].props.onPress();
        });
        await flush();
        expect(mocks.markInboxItemReadOptimistic).toHaveBeenCalledWith('n1');
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(mocks.openFeedback).toHaveBeenCalledWith({
            initialSegment: 'feedback',
            initialItemId: 'fb_2284bc79aaf1',
        });

        // Clicking delete button calls delete without triggering openFeedback again.
        await act(async () => {
            byTestId(tree, 'inbox-delete-n1')[0].props.onPress();
        });
        expect(mocks.deleteInboxItemOptimistic).toHaveBeenCalledWith('n1');
        expect(mocks.openFeedback).toHaveBeenCalledTimes(1);
    });

    it('marks all read from header action and supports retry on load error', async () => {
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(NotificationInboxDialog, {}));
        });
        await flush();
        const dialog = tree.root.findByType('UtilityDialog');
        const markAllBtn = dialog.props.headerRight;
        expect(markAllBtn.props.testID).toBe('inbox-mark-all-read');
        await act(async () => {
            await markAllBtn.props.onPress();
        });
        expect(mocks.markAllInboxReadOptimistic).toHaveBeenCalledTimes(1);

        mocks.inboxState = {
            items: [],
            unreadCount: 0,
            total: 0,
            loaded: false,
            loading: false,
            error: 'network error',
        };
        let errTree: any;
        await act(async () => {
            errTree = create(React.createElement(NotificationInboxDialog, {}));
        });
        await flush();
        expect(byTestId(errTree, 'inbox-retry')).toHaveLength(1);
        await act(async () => {
            byTestId(errTree, 'inbox-retry')[0].props.onPress();
        });
        expect(mocks.refreshInbox).toHaveBeenLastCalledWith({ force: true });
    });
});
