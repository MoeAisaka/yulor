import * as React from 'react';
import { ActivityIndicator, Platform, ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { formatRelativeShort } from '@/utils/lmc/sessionStatusLine';
import { touchTarget, uiDangerSolid, uiDialog, uiFont, uiRadius, uiTones, type UiTone } from '@/components/ui/tokens';
import {
    deleteInboxItemOptimistic,
    formatInboxBadgeCount,
    markAllInboxReadOptimistic,
    markInboxItemReadOptimistic,
    refreshInbox,
    useInboxStore,
    useUnreadInboxCount,
    type InboxNotificationItem,
    type InboxNotificationKind,
} from '@/sync/apiInbox';
import { lmcColors } from './lmcColors';
import { UtilityDialog } from './UtilityDialog';
import { SettingsSegmentedControl } from './settings/settingsPrimitives';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { showToast } from './Toast';
import { playListSwap } from '@/utils/lmc/sessionListMotion';

type InboxFilter = 'all' | 'unread';

/** The word the server stamps on a run that was stopped or rejected, which is no fault of the run. */
const RUN_STOPPED = '已中止';
const REVIEW_RETURNED = '评审退回';

function inboxCopy(zh: boolean) {
    return zh
        ? {
            dialogTitle: '消息盒子',
            buttonLabel: '消息盒子',
            filterAll: '全部',
            filterUnread: '未读',
            markAllRead: '全部已读',
            emptyAll: '暂无消息通知，反馈状态变更、官方回复与审核进展会实时汇集在这里。',
            emptyUnread: '没有未读消息',
            loadFailed: '消息加载失败',
            retry: '重试',
            deleteItem: '删除这条消息',
            markAllFailed: '操作失败，请稍后重试',
            badges: {
                confirmed: '已确认',
                planned: '排期中',
                resolved: '已修复',
                wont_fix: '暂不处理',
                open: '待评估',
                official_reply: '官方回复',
                reply: '新回复',
                comment: '新评论',
                featured: '入选精华',
                approve: '已过审',
                reject: '未通过',
                takedown: '已下架',
                restore: '已恢复',
                promote: '精选推荐',
                promote_to_team: '入选团队',
                royalty: '分成到账',
                medal: '特别勋章',
                '待审核': '待确认',
                '待确认': '待确认',
                '已公开': '已公开',
                '已退回': '仅本人',
                [RUN_STOPPED]: '专员已中止',
            } as Record<string, string>,
            kindFallback: {
                feedback_status: '反馈进展',
                feedback_reply: '反馈回复',
                community_reply: '社区互动',
                community_featured: '社区精华',
                marketplace_review: '能力审核',
                marketplace_comment: '能力讨论',
                workshop_review: '工坊审核',
                workshop_royalty: '工坊分成',
                special_medal: '荣誉勋章',
                liaison_request: '协同请求',
                liaison_reply: '协同回复',
                liaison_auto_reply: '自动回复',
                resource_hub_conflict: '资源更新冲突',
                resource_hub_followup: '交代跟进',
                resource_hub_topic: '订阅专题更新',
                resource_hub_review: '资源确认',
                specialist_approval: '专员待审批',
                specialist_completed: '专员已结单',
                specialist_failed: '专员异常',
            } as Record<InboxNotificationKind, string>,
        }
        : {
            dialogTitle: 'Message Box',
            buttonLabel: 'Message Box',
            filterAll: 'All',
            filterUnread: 'Unread',
            markAllRead: 'Mark all read',
            emptyAll: 'No notifications yet. Feedback progress, official replies, and review updates appear here.',
            emptyUnread: 'All caught up',
            loadFailed: 'Could not load notifications',
            retry: 'Retry',
            deleteItem: 'Delete notification',
            markAllFailed: 'Action failed. Please try again.',
            badges: {
                confirmed: 'Confirmed',
                planned: 'Planned',
                resolved: 'Fixed',
                wont_fix: 'Closed',
                open: 'Open',
                official_reply: 'Official reply',
                reply: 'Reply',
                comment: 'Comment',
                featured: 'Featured',
                approve: 'Approved',
                reject: 'Rejected',
                takedown: 'Removed',
                restore: 'Restored',
                promote: 'Featured',
                promote_to_team: 'Team catalog',
                royalty: 'Royalty',
                medal: 'Medal',
                '待审核': 'Confirm',
                '待确认': 'Confirm',
                '已公开': 'Published',
                '已退回': 'Private',
                [RUN_STOPPED]: 'Specialist stopped',
            } as Record<string, string>,
            kindFallback: {
                feedback_status: 'Feedback update',
                feedback_reply: 'Feedback reply',
                community_reply: 'Community',
                community_featured: 'Featured',
                marketplace_review: 'Marketplace',
                marketplace_comment: 'Discussion',
                workshop_review: 'Workshop',
                workshop_royalty: 'Royalty',
                special_medal: 'Medal',
                liaison_request: 'Colleague request',
                liaison_reply: 'Colleague reply',
                liaison_auto_reply: 'Auto-reply',
                resource_hub_conflict: 'Update conflict',
                resource_hub_followup: 'Follow-up',
                resource_hub_topic: 'Topic update',
                resource_hub_review: 'Resource review',
                specialist_approval: 'Approval needed',
                specialist_completed: 'Specialist done',
                specialist_failed: 'Specialist failed',
            } as Record<InboxNotificationKind, string>,
        };
}

function badgeToneFor(item: InboxNotificationItem): UiTone {
    if (item.kind === 'liaison_request' || item.kind === 'resource_hub_conflict' || item.kind === 'specialist_approval') return 'warning';
    if (item.kind === 'resource_hub_review') {
        if (item.statusBadge === '已公开' || item.statusBadge === 'approve') return 'success';
        if (item.statusBadge === '已退回' || item.statusBadge === 'reject') return 'danger';
        return 'warning';
    }
    if (item.kind === 'specialist_completed') return item.statusBadge === REVIEW_RETURNED ? 'neutral' : 'success';
    if (item.kind === 'specialist_failed') return item.statusBadge === RUN_STOPPED ? 'neutral' : 'danger';
    if (item.kind === 'liaison_reply') return 'accent';
    const b = item.statusBadge ?? '';
    if (b === 'resolved' || b === 'approve' || b === 'restore' || b === 'promote_to_team' || b === 'royalty') return 'success';
    if (b === 'confirmed' || b === 'featured' || b === 'promote' || b === 'medal') return 'warning';
    if (b === 'reject' || b === 'takedown') return 'danger';
    if (b === 'planned' || b === 'official_reply' || b === 'reply' || b === 'comment') return 'accent';
    return 'neutral';
}

function kindIconFor(kind: InboxNotificationKind): React.ComponentProps<typeof Ionicons>['name'] {
    switch (kind) {
        case 'feedback_status':
        case 'feedback_reply':
            return 'chatbox-ellipses-outline';
        case 'community_reply':
            return 'chatbubbles-outline';
        case 'community_featured':
            return 'sparkles-outline';
        case 'marketplace_review':
        case 'marketplace_comment':
            return 'storefront-outline';
        case 'workshop_review':
        case 'workshop_royalty':
            return 'color-palette-outline';
        case 'special_medal':
            return 'ribbon-outline';
        case 'liaison_request':
        case 'liaison_reply':
        case 'liaison_auto_reply':
            return 'people-outline';
        case 'resource_hub_followup':
            return 'paper-plane-outline';
        case 'resource_hub_topic':
            return 'bookmark-outline';
        case 'resource_hub_conflict':
            return 'cloud-offline-outline';
        case 'resource_hub_review':
            return 'document-text-outline';
        case 'specialist_approval':
            return 'shield-checkmark-outline';
        case 'specialist_completed':
            return 'sparkles-outline';
        case 'specialist_failed':
            return 'alert-circle-outline';
        default:
            return 'notifications-outline';
    }
}

function openInboxTarget(item: InboxNotificationItem, resourceHub: boolean): void {
    const target = item.target;
    if (!target) return;
    if (target.type === 'feedback') {
        void import('./FeedbackDialog')
            .then((m) => m.openFeedback({ initialSegment: 'feedback', initialItemId: target.id ?? undefined }))
            .catch(() => {});
        return;
    }
    if (target.type === 'plaza') {
        void import('./FeedbackDialog')
            .then((m) => m.openFeedback({ initialSegment: 'plaza', initialItemId: target.id ?? undefined }))
            .catch(() => {});
        return;
    }
    if (target.type === 'marketplace') {
        void import('./MarketplaceDialog')
            .then((m) => m.openMarketplace(target.id ? { initialItemId: target.id } : undefined))
            .catch(() => {});
        return;
    }
    if (target.type === 'liaison') {
        void import('./ScheduledRoutinesDialog')
            .then((m) => m.openLiaisonHub(target.id ?? undefined))
            .catch(() => {});
        return;
    }
    if (target.type === 'specialist') {
        void import('./ScheduledRoutinesDialog')
            .then((m) => m.openSpecialistsHub(target.id ?? undefined))
            .catch(() => {});
        return;
    }
    if (target.type === 'resource_hub') {
        const pendingReview = item.kind === 'resource_hub_review' && (item.statusBadge === '待审核' || item.statusBadge === '待确认');
        const nextRoute = target.id
            ? (pendingReview ? `/resources?review=pending&id=${encodeURIComponent(target.id)}` : `/resources/${encodeURIComponent(target.id)}`)
            : '/resources';
        void import('expo-router')
            .then(({ router }) => router.push(nextRoute as any))
            .catch(() => {});
        return;
    }
    if (target.type === 'session') {
        const sessionId = target.id;
        if (!sessionId) return;
        void Promise.all([import('expo-router'), import('@/hooks/useNavigateToSession')])
            .then(([{ router }, { navigateToSession }]) => navigateToSession(router, sessionId))
            .catch(() => {});
        // The receipt under the reply is where the conflict is settled, so it must not show an old state.
        if (resourceHub && item.kind === 'resource_hub_conflict') {
            void import('@/sync/apiResourceHub')
                .then((m) => m.loadSessionResourceHubPublications(sessionId, { force: true }))
                .catch(() => {});
        }
        return;
    }
    if (target.type === 'workshop' || target.type === 'honors') {
        void import('./settings/LmcSettingsDialog')
            .then((m) => m.openLmcSettings('community'))
            .catch(() => {});
    }
}

let activeInboxModalId: string | null = null;
let activeInboxInstance = 0;

export const NotificationInboxDialog = React.memo(function NotificationInboxDialog({
    onClose,
}: {
    onClose?: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const tones = uiTones(theme);
    const zh = React.useMemo(() => {
        try { return isChineseLanguage(getCurrentLanguage()); } catch { return true; }
    }, []);
    const copy = React.useMemo(() => inboxCopy(zh), [zh]);
    const inbox = useInboxStore(true);
    const { resourceHub } = useCurrentLmcAccount();
    const [filter, setFilter] = React.useState<InboxFilter>('all');
    const listRef = React.useRef<View>(null);
    const lastFilter = React.useRef(filter);
    React.useLayoutEffect(() => {
        if (lastFilter.current === filter) return;
        lastFilter.current = filter;
        if (Platform.OS === 'web') playListSwap(listRef.current as unknown as HTMLElement | null);
    }, [filter]);
    const [markingAll, setMarkingAll] = React.useState(false);
    const instanceRef = React.useRef(activeInboxInstance);

    const release = React.useCallback(() => {
        if (activeInboxInstance === instanceRef.current) activeInboxModalId = null;
    }, []);

    React.useEffect(() => {
        void refreshInbox({ force: true });
        return release;
    }, [release]);

    const handleClose = React.useCallback(() => {
        release();
        onClose?.();
    }, [onClose, release]);

    const visibleItems = React.useMemo(
        () => (filter === 'unread' ? inbox.items.filter((entry) => entry.readAt === null) : inbox.items),
        [filter, inbox.items],
    );

    const handleMarkAllRead = React.useCallback(async () => {
        if (markingAll || inbox.unreadCount === 0) return;
        setMarkingAll(true);
        const ok = await markAllInboxReadOptimistic();
        setMarkingAll(false);
        if (!ok) showToast(copy.markAllFailed, 'error');
    }, [markingAll, inbox.unreadCount, copy.markAllFailed]);

    const handleOpenItem = React.useCallback((item: InboxNotificationItem) => {
        if (item.readAt === null) {
            void markInboxItemReadOptimistic(item.id);
        }
        if (item.target) {
            handleClose();
            openInboxTarget(item, resourceHub);
        }
    }, [handleClose, resourceHub]);

    const handleDeleteItem = React.useCallback(async (id: string) => {
        const ok = await deleteInboxItemOptimistic(id);
        if (!ok) showToast(copy.markAllFailed, 'error');
    }, [copy.markAllFailed]);

    const headerRight = inbox.unreadCount > 0 ? (
        <Pressable
            testID="inbox-mark-all-read"
            accessibilityRole="button"
            accessibilityLabel={copy.markAllRead}
            disabled={markingAll}
            onPress={() => { void handleMarkAllRead(); }}
            style={({ pressed }) => [
                styles.headerActionBtn,
                {
                    borderColor: colors.border,
                    backgroundColor: pressed ? colors.rowSelected : colors.subtle,
                    opacity: markingAll ? 0.5 : 1,
                },
            ]}
        >
            <Ionicons name="checkmark-done-outline" size={14} color={theme.colors.text} />
            <Text numberOfLines={1} style={[styles.headerActionText, { color: theme.colors.text }]}>
                {copy.markAllRead}
            </Text>
        </Pressable>
    ) : undefined;

    return (
        <UtilityDialog
            title={copy.dialogTitle}
            onClose={handleClose}
            headerRight={headerRight}
            maxWidth={uiDialog.compactWidth}
            testID="notification-inbox-dialog"
        >
            <View testID="inbox-root" style={styles.root}>
                <View style={[styles.toolbar, { borderBottomColor: theme.colors.divider }]}>
                    <SettingsSegmentedControl
                        testID="inbox-filter"
                        testIDPrefix="inbox-filter"
                        value={filter}
                        onChange={(v) => setFilter(v as InboxFilter)}
                        options={[
                            { value: 'all', label: inbox.total > 0 ? `${copy.filterAll} · ${inbox.total}` : copy.filterAll },
                            { value: 'unread', label: inbox.unreadCount > 0 ? `${copy.filterUnread} · ${inbox.unreadCount}` : copy.filterUnread },
                        ]}
                    />
                </View>

                <View ref={listRef} style={{ flex: 1, minHeight: 0 }}>
                {inbox.loading && !inbox.loaded ? (
                    <View style={styles.center}>
                        <ActivityIndicator color={theme.colors.textSecondary} />
                    </View>
                ) : inbox.error && !inbox.loaded ? (
                    <View style={styles.center}>
                        <Text style={[styles.emptyText, { color: theme.colors.textSecondary }]}>{copy.loadFailed}</Text>
                        <Pressable
                            testID="inbox-retry"
                            accessibilityRole="button"
                            accessibilityLabel={copy.retry}
                            onPress={() => { void refreshInbox({ force: true }); }}
                            style={[styles.retryBtn, { borderColor: colors.border, backgroundColor: colors.subtle }]}
                        >
                            <Text style={[styles.retryText, { color: theme.colors.text }]}>{copy.retry}</Text>
                        </Pressable>
                    </View>
                ) : visibleItems.length === 0 ? (
                    <View testID="inbox-empty" style={styles.center}>
                        <Ionicons name="notifications-off-outline" size={28} color={theme.colors.textSecondary} />
                        <Text style={[styles.emptyText, { color: theme.colors.textSecondary }]}>
                            {filter === 'unread' ? copy.emptyUnread : copy.emptyAll}
                        </Text>
                    </View>
                ) : (
                    <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
                        {visibleItems.map((item) => {
                            const unread = item.readAt === null;
                            const tone = tones[badgeToneFor(item)];
                            const badgeText = item.kind === 'specialist_completed' && item.statusBadge === REVIEW_RETURNED
                                ? t('lmc.specialists.reviewReturned')
                                : (item.statusBadge && copy.badges[item.statusBadge]) || copy.kindFallback[item.kind] || item.statusBadge || (zh ? '通知' : 'Notice');
                            const age = formatRelativeShort(item.createdAt, Date.now());
                            return (
                                <View
                                    key={item.id}
                                    testID={`inbox-row-${item.id}`}
                                    style={[
                                        styles.row,
                                        {
                                            borderColor: unread ? tone.border : colors.border,
                                            backgroundColor: unread ? colors.subtle : theme.colors.surface,
                                        },
                                    ]}
                                >
                                    <Pressable
                                        testID={`inbox-open-${item.id}`}
                                        accessibilityRole="button"
                                        accessibilityLabel={`${badgeText} ${item.title}`}
                                        onPress={() => handleOpenItem(item)}
                                        style={({ pressed }) => [
                                            styles.rowMain,
                                            { opacity: pressed ? 0.72 : 1 },
                                        ]}
                                    >
                                        <View style={[styles.iconBox, { backgroundColor: tone.bg, borderColor: tone.border }]}>
                                            <Ionicons name={kindIconFor(item.kind)} size={15} color={tone.fg} />
                                        </View>
                                        <View style={styles.rowTextCol}>
                                            <View style={styles.rowMeta}>
                                                {unread ? (
                                                    <View
                                                        testID={`inbox-unread-dot-${item.id}`}
                                                        style={[styles.unreadDot, { backgroundColor: colors.brand }]}
                                                    />
                                                ) : null}
                                                <View style={[styles.pill, { backgroundColor: tone.bg, borderColor: tone.border }]}>
                                                    <Text numberOfLines={1} style={[styles.pillText, { color: tone.fg }]}>
                                                        {badgeText}
                                                    </Text>
                                                </View>
                                                <Text numberOfLines={1} style={[styles.ageText, { color: theme.colors.textSecondary }]}>
                                                    {age}
                                                </Text>
                                            </View>
                                            <Text numberOfLines={1} style={[styles.itemTitle, { color: theme.colors.text }]}>
                                                {item.title}
                                            </Text>
                                            {item.body ? (
                                                <Text numberOfLines={2} style={[styles.itemBody, { color: theme.colors.textSecondary }]}>
                                                    {item.body}
                                                </Text>
                                            ) : null}
                                        </View>
                                    </Pressable>
                                    <Pressable
                                        testID={`inbox-delete-${item.id}`}
                                        accessibilityRole="button"
                                        accessibilityLabel={copy.deleteItem}
                                        onPress={() => handleDeleteItem(item.id)}
                                        {...touchTarget(28)}
                                        style={({ pressed }) => [
                                            styles.deleteBtn,
                                            { opacity: pressed ? 0.55 : 0.75 },
                                        ]}
                                    >
                                        <Ionicons name="close-outline" size={16} color={theme.colors.textSecondary} />
                                    </Pressable>
                                </View>
                            );
                        })}
                    </ScrollView>
                )}
                </View>
            </View>
        </UtilityDialog>
    );
});

export function openNotificationInbox(): void {
    if (activeInboxModalId) {
        Modal.hide(activeInboxModalId);
        activeInboxModalId = null;
    }
    activeInboxInstance += 1;
    activeInboxModalId = Modal.show({
        component: NotificationInboxDialog,
        props: {},
        staticWebPresentation: true,
        animateExit: true,
    });
}

export const NotificationInboxButton = React.memo(function NotificationInboxButton({
    testID = 'sidebar-inbox-button',
    onOpen,
    size = 28,
    rowGap = 2,
    style,
}: {
    testID?: string;
    onOpen?: () => void;
    size?: number;
    rowGap?: number;
    style?: any;
}) {
    const { theme } = useUnistyles();
    const danger = uiDangerSolid(theme);
    const tones = uiTones(theme);
    const unread = useUnreadInboxCount(true);
    const zh = React.useMemo(() => {
        try { return isChineseLanguage(getCurrentLanguage()); } catch { return true; }
    }, []);
    const label = zh ? '消息盒子' : 'Message Box';
    const fullLabel = unread > 0 ? `${label} (${unread})` : label;

    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={fullLabel}
            tooltip={label}
            onPress={() => {
                if (onOpen) onOpen();
                else openNotificationInbox();
            }}
            {...touchTarget(size, rowGap)}
            style={({ pressed }) => [
                styles.bellButton,
                { width: size, height: size, opacity: pressed ? 0.6 : 0.88 },
                style,
            ]}
        >
            <Ionicons
                name={unread > 0 ? 'notifications' : 'notifications-outline'}
                size={17}
                color={unread > 0 ? tones.accent.fg : theme.colors.textSecondary}
            />
            {unread > 0 ? (
                <View
                    testID={`${testID}-badge`}
                    pointerEvents="none"
                    style={[styles.bellBadge, { backgroundColor: danger.bg }]}
                >
                    <Text style={[styles.bellBadgeText, { color: danger.fg }]}>
                        {formatInboxBadgeCount(unread)}
                    </Text>
                </View>
            ) : null}
        </Pressable>
    );
});

const styles = StyleSheet.create(() => ({
    root: {
        flex: 1,
        minHeight: 0,
    },
    toolbar: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 16,
        paddingVertical: 10,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    headerActionBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        height: 30,
        paddingHorizontal: 10,
        borderRadius: uiRadius.pill,
        borderWidth: 1,
        ...(Platform.OS === 'web' ? ({ cursor: 'pointer' } as any) : null),
    },
    headerActionText: {
        fontSize: 12,
        lineHeight: 16,
        ...Typography.default('semiBold'),
    },
    center: {
        flex: 1,
        minHeight: 240,
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        gap: 10,
    },
    emptyText: {
        fontSize: 13,
        lineHeight: 19,
        textAlign: 'center',
        maxWidth: 360,
        ...Typography.default(),
    },
    retryBtn: {
        height: 32,
        paddingHorizontal: 14,
        borderRadius: 8,
        borderWidth: 1,
        alignItems: 'center',
        justifyContent: 'center',
    },
    retryText: {
        fontSize: 13,
        lineHeight: 18,
        ...Typography.default('semiBold'),
    },
    list: {
        flex: 1,
        minHeight: 0,
    },
    listContent: {
        padding: 12,
        gap: 8,
    },
    row: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 6,
        padding: 10,
        borderRadius: 12,
        borderWidth: 1,
    },
    rowMain: {
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 10,
        borderRadius: 8,
    },
    iconBox: {
        width: 30,
        height: 30,
        borderRadius: 8,
        borderWidth: StyleSheet.hairlineWidth,
        alignItems: 'center',
        justifyContent: 'center',
        marginTop: 1,
        flexShrink: 0,
    },
    rowTextCol: {
        flex: 1,
        minWidth: 0,
        gap: 3,
    },
    rowMeta: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
    },
    unreadDot: {
        width: 7,
        height: 7,
        borderRadius: 4,
        flexShrink: 0,
    },
    pill: {
        height: 20,
        paddingHorizontal: 7,
        borderRadius: 6,
        borderWidth: StyleSheet.hairlineWidth,
        alignItems: 'center',
        justifyContent: 'center',
    },
    pillText: {
        fontSize: 11,
        lineHeight: 14,
        ...Typography.default('semiBold'),
    },
    ageText: {
        fontSize: 11,
        lineHeight: 15,
        ...Typography.default(),
    },
    itemTitle: {
        fontSize: 14,
        lineHeight: 19,
        ...Typography.default('semiBold'),
    },
    itemBody: {
        fontSize: 12,
        lineHeight: 17,
        ...Typography.default(),
    },
    deleteBtn: {
        width: 28,
        height: 28,
        borderRadius: 8,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
    },
    bellButton: {
        borderRadius: uiRadius.control,
        alignItems: 'center',
        justifyContent: 'center',
        position: 'relative',
    },
    bellBadge: {
        position: 'absolute',
        top: -2,
        right: -2,
        minWidth: 16,
        height: 16,
        borderRadius: uiRadius.pill,
        paddingHorizontal: 4,
        alignItems: 'center',
        justifyContent: 'center',
    },
    bellBadgeText: {
        ...uiFont.micro,
        ...Typography.mono('semiBold'),
    },
}));
