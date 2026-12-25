import * as React from 'react';
import { uiTones, uiDialog, uiStableGutter } from '@/components/ui/tokens';
import { Platform, ActivityIndicator, ScrollView, TextInput, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { dialogButtonTokens } from '@/modal/components/dialogAppearance';
import { t } from '@/text';
import { storage, useAllSessions, useSetting } from '@/sync/storage';
import { useReviewQueueStore, type ReviewQueueItem } from '@/sync/reviewQueueKv';
import { useNavigateToSession } from '@/hooks/useNavigateToSession';
import { getSessionName } from '@/utils/sessionUtils';
import { UtilityDialog } from './UtilityDialog';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { lmcColors } from './lmcColors';
import { countOpenReviews } from './automationHub';

type FilterTab = 'open' | 'resolved' | 'all';

function kindLabel(kind: ReviewQueueItem['kind']): string {
    switch (kind) {
        case 'plan': return t('lmc.workspace.reviewQueueKindPlan');
        case 'diff': return t('lmc.workspace.reviewQueueKindDiff');
        case 'routine': return t('lmc.workspace.reviewQueueKindRoutine');
        case 'alert': return t('lmc.workspace.reviewQueueKindAlert');
        case 'approval': return t('lmc.workspace.reviewQueueKindApproval');
    }
}

function kindColor(kind: ReviewQueueItem['kind'], brand: string, warning: string): string {
    switch (kind) {
        case 'plan': return '#7C3AED';
        case 'diff': return brand;
        case 'routine': return '#0D9488';
        case 'alert': return '#DC2626';
        case 'approval': return warning;
    }
}

function formatAge(ms: number): string {
    const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (diffSec < 60) return `${diffSec}s`;
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins}m`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h`;
    return `${Math.floor(hrs / 24)}d`;
}

/** The queue itself; the automation hub shows it as a tab and the dialog below on its own. */
export const ReviewQueueContent = React.memo(function ReviewQueueContent({
    onClose,
}: {
    onClose?: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const btnTokens = dialogButtonTokens(theme);
    const navigateToSession = useNavigateToSession();
    const allSessions = useAllSessions();
    const lockedSessionIds = useSetting('lockedSessionIds');
    const lockedSet = React.useMemo(() => new Set(lockedSessionIds), [lockedSessionIds]);
    const sessionMap = React.useMemo(() => new Map(allSessions.map((s) => [s.id, s])), [allSessions]);

    const items = useReviewQueueStore((s) => s.items);
    const loading = useReviewQueueStore((s) => s.loading);
    const refresh = useReviewQueueStore((s) => s.refresh);
    const resolveItem = useReviewQueueStore((s) => s.resolveItem);
    const addItem = useReviewQueueStore((s) => s.addItem);

    const [tab, setTab] = React.useState<FilterTab>('open');
    const [busyId, setBusyId] = React.useState<string | null>(null);
    const [adding, setAdding] = React.useState(false);
    const [draftTitle, setDraftTitle] = React.useState('');
    const [draftSummary, setDraftSummary] = React.useState('');

    React.useEffect(() => {
        void refresh();
    }, [refresh]);

    const visibleItems = React.useMemo(() => {
        return items.filter((item) => {
            if (item.sessionId && lockedSet.has(item.sessionId)) return false;
            if (tab === 'open') return item.status === 'open';
            if (tab === 'resolved') return item.status !== 'open';
            return true;
        });
    }, [items, lockedSet, tab]);

    const openCount = React.useMemo(() => countOpenReviews(items, lockedSessionIds), [items, lockedSessionIds]);

    const handleResolve = React.useCallback(async (id: string, status: 'approved' | 'dismissed') => {
        setBusyId(id);
        await resolveItem(id, status);
        setBusyId(null);
    }, [resolveItem]);

    const handleJump = React.useCallback((sessionId: string) => {
        onClose?.();
        navigateToSession(sessionId);
    }, [navigateToSession, onClose]);

    const handleAdd = React.useCallback(async () => {
        if (!draftTitle.trim() || !draftSummary.trim()) return;
        const currentSessionId = storage.getState().currentViewingSessionId ?? undefined;
        const currentSession = currentSessionId ? sessionMap.get(currentSessionId) : undefined;
        const ok = await addItem({
            title: draftTitle,
            summary: draftSummary,
            kind: 'approval',
            priority: 'normal',
            sessionId: currentSessionId,
            sessionTitle: currentSession ? getSessionName(currentSession) : undefined,
        });
        if (ok) {
            setDraftTitle('');
            setDraftSummary('');
            setAdding(false);
        }
    }, [addItem, draftSummary, draftTitle, sessionMap]);

    const tabs: Array<{ id: FilterTab; label: string }> = [
        { id: 'open', label: `${t('lmc.workspace.reviewQueueOpenTab')} (${openCount})` },
        { id: 'resolved', label: t('lmc.workspace.reviewQueueResolvedTab') },
        { id: 'all', label: t('lmc.workspace.reviewQueueAllTab') },
    ];

    return (
            <View testID="review-queue-content" style={{ flex: 1, minHeight: 0, padding: 14, gap: 12 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        {tabs.map((entry) => {
                            const active = tab === entry.id;
                            return (
                                <Pressable
                                    key={entry.id}
                                    testID={`review-queue-tab-${entry.id}`}
                                    onPress={() => setTab(entry.id)}
                                    style={{
                                        paddingHorizontal: 11,
                                        paddingVertical: 5,
                                        borderRadius: 999,
                                        borderWidth: 1,
                                        borderColor: active ? colors.brand : theme.colors.divider,
                                        backgroundColor: active ? `${colors.brand}18` : theme.colors.surfaceHigh,
                                    }}
                                >
                                    <StableTabLabel
                                        label={entry.label}
                                        active={active}
                                        color={active ? colors.brand : theme.colors.text}
                                        style={{ fontSize: 12 }}
                                    />
                                </Pressable>
                            );
                        })}
                    </View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Pressable
                            onPress={() => void refresh()}
                            style={({ pressed }) => ({
                                width: 32,
                                height: 32,
                                borderRadius: 8,
                                borderWidth: 1,
                                borderColor: theme.colors.divider,
                                alignItems: 'center',
                                justifyContent: 'center',
                                opacity: pressed ? 0.65 : 1,
                            })}
                        >
                            <Ionicons name="refresh-outline" size={15} color={theme.colors.textSecondary} />
                        </Pressable>
                        <Pressable
                            testID="review-queue-add-toggle"
                            onPress={() => setAdding((v) => !v)}
                            style={({ pressed }) => [
                                btnTokens.baseButton,
                                btnTokens.primaryButton,
                                { height: 32, paddingHorizontal: 12, borderRadius: 8, opacity: pressed ? 0.8 : 1 },
                            ]}
                        >
                            <Text numberOfLines={1} style={[btnTokens.text, { fontSize: 12 }]}>
                                {adding ? t('common.cancel') : t('lmc.workspace.reviewQueueAdd')}
                            </Text>
                        </Pressable>
                    </View>
                </View>

                {adding && (
                    <View
                        style={{
                            borderRadius: 11,
                            borderWidth: 1,
                            borderColor: colors.brand,
                            backgroundColor: theme.colors.surfaceHigh,
                            padding: 11,
                            gap: 8,
                        }}
                    >
                        <TextInput
                            value={draftTitle}
                            onChangeText={setDraftTitle}
                            placeholder={t('lmc.workspace.reviewQueueTitlePlaceholder')}
                            placeholderTextColor={theme.colors.textSecondary}
                            style={{
                                height: 34,
                                borderRadius: 8,
                                borderWidth: 1,
                                borderColor: theme.colors.divider,
                                backgroundColor: theme.colors.surface,
                                color: theme.colors.text,
                                paddingHorizontal: 10,
                                fontSize: 13,
                                ...Typography.default(),
                            }}
                        />
                        <TextInput
                            value={draftSummary}
                            onChangeText={setDraftSummary}
                            placeholder={t('lmc.workspace.reviewQueueSummaryPlaceholder')}
                            placeholderTextColor={theme.colors.textSecondary}
                            multiline
                            style={{
                                minHeight: 58,
                                borderRadius: 8,
                                borderWidth: 1,
                                borderColor: theme.colors.divider,
                                backgroundColor: theme.colors.surface,
                                color: theme.colors.text,
                                paddingHorizontal: 10,
                                paddingVertical: 8,
                                fontSize: 12.5,
                                ...Typography.default(),
                            }}
                        />
                        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                            <Pressable
                                onPress={() => setAdding(false)}
                                style={[btnTokens.baseButton, btnTokens.cancelButton, { height: 32, paddingHorizontal: 12, borderRadius: 8 }]}
                            >
                                <Text numberOfLines={1} style={[btnTokens.text, { fontSize: 12 }]}>{t('common.cancel')}</Text>
                            </Pressable>
                            <Pressable
                                onPress={handleAdd}
                                style={[btnTokens.baseButton, btnTokens.primaryButton, { height: 32, paddingHorizontal: 14, borderRadius: 8 }]}
                            >
                                <Text numberOfLines={1} style={[btnTokens.text, { fontSize: 12 }]}>{t('common.save')}</Text>
                            </Pressable>
                        </View>
                    </View>
                )}

                {loading && items.length === 0 ? (
                    <View style={{ paddingVertical: 28, alignItems: 'center' }}>
                        <ActivityIndicator size="small" color={theme.colors.textSecondary} />
                    </View>
                ) : visibleItems.length === 0 ? (
                    <View style={{ paddingVertical: 30, alignItems: 'center', gap: 6 }}>
                        <Ionicons name="checkmark-done-circle-outline" size={28} color={theme.colors.textSecondary} />
                        <Text style={{ ...Typography.default(), fontSize: 13, color: theme.colors.textSecondary }}>
                            {t('lmc.workspace.reviewQueueEmpty')}
                        </Text>
                    </View>
                ) : (
                    <ScrollView style={[{ flex: 1, minHeight: 0 }, Platform.OS === 'web' && uiStableGutter]} contentContainerStyle={{ gap: 8, paddingBottom: 6 }}>
                        {visibleItems.map((item) => {
                            const accent = kindColor(item.kind, colors.brand, uiTones(theme).warning.fg);
                            const linkedSession = item.sessionId ? sessionMap.get(item.sessionId) : undefined;
                            const sessionLabel = linkedSession ? getSessionName(linkedSession) : item.sessionTitle;
                            const isBusy = busyId === item.id;
                            return (
                                <View
                                    key={item.id}
                                    testID={`review-queue-item-${item.id}`}
                                    style={{
                                        borderRadius: 11,
                                        borderWidth: 1,
                                        borderColor: item.priority === 'high' && item.status === 'open'
                                            ? 'rgba(220, 38, 38, 0.45)'
                                            : theme.colors.divider,
                                        backgroundColor: theme.colors.surfaceHigh,
                                        padding: 12,
                                        gap: 7,
                                    }}
                                >
                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                        <View style={{ paddingHorizontal: 7, paddingVertical: 2, borderRadius: 999, backgroundColor: `${accent}1E` }}>
                                            <Text style={{ ...Typography.default('semiBold'), fontSize: 11, color: accent }}>
                                                {kindLabel(item.kind)}
                                            </Text>
                                        </View>
                                        {item.priority === 'high' && (
                                            <View style={{ paddingHorizontal: 7, paddingVertical: 2, borderRadius: 999, backgroundColor: 'rgba(220, 38, 38, 0.16)' }}>
                                                <Text style={{ ...Typography.default('semiBold'), fontSize: 11, color: '#DC2626' }}>
                                                    {t('lmc.workspace.reviewQueuePriorityHigh')}
                                                </Text>
                                            </View>
                                        )}
                                        <Text style={{ ...Typography.default('semiBold'), fontSize: 13.5, color: theme.colors.text, flex: 1 }}>
                                            {item.title}
                                        </Text>
                                        <Text style={{ ...Typography.mono(), fontSize: 11, color: theme.colors.textSecondary }}>
                                            {formatAge(item.createdAt)}
                                        </Text>
                                    </View>

                                    <Text style={{ ...Typography.default(), fontSize: 12.5, lineHeight: 18, color: theme.colors.text }}>
                                        {item.summary}
                                    </Text>

                                    {item.actionHint ? (
                                        <Text style={{ ...Typography.default(), fontSize: 11.5, color: theme.colors.textSecondary }}>
                                            {item.actionHint}
                                        </Text>
                                    ) : null}

                                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', paddingTop: 2 }}>
                                        {item.sessionId ? (
                                            <Pressable
                                                onPress={() => handleJump(item.sessionId!)}
                                                style={({ pressed }) => ({
                                                    flexDirection: 'row',
                                                    alignItems: 'center',
                                                    gap: 4,
                                                    paddingHorizontal: 8,
                                                    paddingVertical: 4,
                                                    borderRadius: 7,
                                                    borderWidth: 1,
                                                    borderColor: theme.colors.divider,
                                                    backgroundColor: theme.colors.surface,
                                                    opacity: pressed ? 0.7 : 1,
                                                })}
                                            >
                                                <Ionicons name="open-outline" size={12} color={colors.brand} />
                                                <Text numberOfLines={1} style={{ ...Typography.default('semiBold'), fontSize: 11.5, color: colors.brand, maxWidth: 260 }}>
                                                    {sessionLabel || t('lmc.workspace.reviewQueueJump')}
                                                </Text>
                                            </Pressable>
                                        ) : <View />}

                                        {item.status === 'open' ? (
                                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                                <Pressable
                                                    disabled={isBusy}
                                                    onPress={() => handleResolve(item.id, 'dismissed')}
                                                    style={({ pressed }) => [
                                                        btnTokens.baseButton,
                                                        btnTokens.cancelButton,
                                                        { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8, opacity: isBusy ? 0.6 : pressed ? 0.8 : 1 },
                                                    ]}
                                                >
                                                    <Text numberOfLines={1} style={[btnTokens.text, { fontSize: 12 }]}>
                                                        {t('lmc.workspace.reviewQueueDismiss')}
                                                    </Text>
                                                </Pressable>
                                                <Pressable
                                                    disabled={isBusy}
                                                    onPress={() => handleResolve(item.id, 'approved')}
                                                    style={({ pressed }) => [
                                                        btnTokens.baseButton,
                                                        btnTokens.primaryButton,
                                                        { paddingHorizontal: 11, paddingVertical: 5, borderRadius: 8, opacity: isBusy ? 0.6 : pressed ? 0.8 : 1 },
                                                    ]}
                                                >
                                                    <Text numberOfLines={1} style={[btnTokens.text, { fontSize: 12 }]}>
                                                        {t('lmc.workspace.reviewQueueApprove')}
                                                    </Text>
                                                </Pressable>
                                            </View>
                                        ) : (
                                            <Text style={{ ...Typography.mono('semiBold'), fontSize: 11.5, color: item.status === 'approved' ? '#16A34A' : theme.colors.textSecondary }}>
                                                {item.status.toUpperCase()}{item.resolutionNote ? ` · ${item.resolutionNote}` : ''}
                                            </Text>
                                        )}
                                    </View>
                                </View>
                            );
                        })}
                    </ScrollView>
                )}
            </View>
    );
});

export const ReviewQueueDialog = React.memo(function ReviewQueueDialog({ onClose }: { onClose?: () => void }) {
    return (
        <UtilityDialog
            title={t('lmc.workspace.reviewQueueTitle')}
            onClose={onClose}
            maxWidth={uiDialog.compactWidth}
            testID="review-queue-dialog"
        >
            <ReviewQueueContent onClose={onClose} />
        </UtilityDialog>
    );
});

export function openReviewQueueDialog() {
    Modal.show({
        component: ReviewQueueDialog,
        props: {},
        blurBackdrop: true,
    });
}
