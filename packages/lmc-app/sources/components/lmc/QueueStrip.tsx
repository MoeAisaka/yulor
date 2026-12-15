import * as React from 'react';
import { ActivityIndicator, Platform, TextInput, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { hapticsLight } from '@/components/haptics';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { MessageCopyButton } from '@/components/MessageCopyButton';
import { Typography } from '@/constants/Typography';
import { getCurrentLanguage, t } from '@/text';
import { orphanWithdrawableAt, type QueueMode, type QueuedPrompt, type SteerState } from '@/sync/turnQueue';
import { getQueueFeedbackCopy } from '@/utils/lmc/queueFeedbackCopy';
import { lmcColors } from './lmcColors';
import { parseQueuePreview, type QueuePreviewKind } from './queuePreview';
import {
    DEFAULT_QUEUE_SETTLE_TIMEOUT_MS,
    filterUnmatchedOptimisticEntries,
    isQueueItemLocked,
    nextQueueActionExpiryAt,
    pruneQueueActionMap,
    type OptimisticQueueEntry,
    type QueueRowActionKind,
    type QueueRowActionState,
} from './queueActionState';

/**
 * The prompts waiting for the engine, above the composer. Figma D16.
 *
 * Sending is only ever queueing — one action, decided before the message is
 * written. What to do with it afterwards is decided here, on the message
 * itself: 编辑 pauses auto-send while editing and re-queues once saved or
 * cancelled, 引导 hands it to the running turn without stopping it, 插入 stops
 * that turn so this one goes next, 撤回 takes it back.
 */
export interface QueueStripProps {
    items: QueuedPrompt[];
    /** Optimistic rows displayed immediately while a queued send is in flight. */
    optimisticItems?: readonly OptimisticQueueEntry[];
    mode: QueueMode;
    /** Dimmed on engines that cannot steer; pressing it still says why. */
    steerState: SteerState;
    /** Return `true` when accepted so the row stays in settling state until it leaves the queue. */
    onSteer: (key: string) => Promise<boolean> | void;
    onPromote: (key: string) => Promise<boolean> | void;
    /** `orphan`: the prompt is in no runner's queue; only a receipt can retire it. */
    onWithdraw: (key: string, orphan?: boolean) => Promise<boolean> | void;
    /** The session's runner can retire a prompt that an earlier runner left behind. */
    orphanWithdraw?: boolean;
    onHoldEdit?: (key: string) => Promise<boolean>;
    onSaveEdit?: (key: string, text: string) => Promise<boolean>;
    onCancelEdit?: (key: string) => Promise<void>;
    onModeChange: (mode: QueueMode) => Promise<void> | void;
    /** Why the last action did not happen. Said in place; never a blocking dialog. */
    notice?: string | null;
    onDismissNotice?: () => void;
}

const QUEUE_KIND_LABEL = {
    workerReport: 'lmc.queue.kindWorkerReport',
    hubTask: 'lmc.queue.kindHubTask',
    agentMail: 'lmc.queue.kindAgentMail',
    handoff: 'lmc.queue.kindHandoff',
} as const satisfies Record<QueuePreviewKind, string>;

export const QueueStrip = React.memo(function QueueStrip(props: QueueStripProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const feedbackCopy = getQueueFeedbackCopy(getCurrentLanguage());
    const [editingKey, setEditingKey] = React.useState<string | null>(null);
    const [draftText, setDraftText] = React.useState('');
    const [actionByKey, setActionByKey] = React.useState<Record<string, QueueRowActionState>>({});
    const [modeSwitching, setModeSwitching] = React.useState(false);
    const [optimisticMode, setOptimisticMode] = React.useState<QueueMode | null>(null);
    const editingKeyRef = React.useRef<string | null>(null);
    const actionByKeyRef = React.useRef<Record<string, QueueRowActionState>>({});
    const modeSwitchingRef = React.useRef(false);
    const onCancelEditRef = React.useRef(props.onCancelEdit);
    const mountedRef = React.useRef(true);
    editingKeyRef.current = editingKey;
    onCancelEditRef.current = props.onCancelEdit;

    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const setRowAction = React.useCallback((key: string, next: QueueRowActionState | null) => {
        // Update ref synchronously BEFORE scheduling setState so same-frame double taps are blocked deterministically.
        const current = actionByKeyRef.current;
        if (next === null) {
            if (key in current) {
                const { [key]: _removed, ...rest } = current;
                actionByKeyRef.current = rest;
            }
        } else {
            actionByKeyRef.current = { ...current, [key]: next };
        }
        if (!mountedRef.current) return;
        setActionByKey(actionByKeyRef.current);
    }, []);

    // Clear optimistic mode once server metadata catches up.
    React.useEffect(() => {
        if (optimisticMode && props.mode === optimisticMode) {
            setOptimisticMode(null);
        }
    }, [props.mode, optimisticMode]);

    // Clear local edit state if the edited item disappears from the queue (e.g. withdrawn).
    React.useEffect(() => {
        if (editingKey && !props.items.some((item) => item.key === editingKey)) {
            setEditingKey(null);
            setDraftText('');
        }
    }, [editingKey, props.items]);

    // Prune per-row locks whenever items leave the queue or a post-RPC settle window expires.
    const itemKeySet = React.useMemo(() => new Set(props.items.map((item) => item.key)), [props.items]);
    const pruneActionsNow = React.useCallback((keys: ReadonlySet<string>) => {
        const current = actionByKeyRef.current;
        const pruned = pruneQueueActionMap(current, keys, Date.now(), DEFAULT_QUEUE_SETTLE_TIMEOUT_MS);
        if (pruned !== current) {
            actionByKeyRef.current = pruned;
            if (mountedRef.current) setActionByKey(pruned);
        }
    }, []);
    React.useEffect(() => {
        pruneActionsNow(itemKeySet);
    }, [itemKeySet, pruneActionsNow]);

    const nextExpiryAt = React.useMemo(
        () => nextQueueActionExpiryAt(actionByKey, DEFAULT_QUEUE_SETTLE_TIMEOUT_MS),
        [actionByKey],
    );
    React.useEffect(() => {
        if (nextExpiryAt === null) return;
        const waitMs = Math.max(0, nextExpiryAt - Date.now()) + 30;
        const timer = setTimeout(() => {
            pruneActionsNow(itemKeySet);
        }, waitMs);
        return () => clearTimeout(timer);
    }, [nextExpiryAt, itemKeySet, pruneActionsNow]);

    // Always release hold if the strip unmounts or the Web tab closes mid-edit.
    React.useEffect(() => {
        if (Platform.OS === 'web' && typeof window !== 'undefined') {
            const handleUnload = () => {
                const key = editingKeyRef.current;
                if (key) void onCancelEditRef.current?.(key);
            };
            window.addEventListener('beforeunload', handleUnload);
            return () => {
                window.removeEventListener('beforeunload', handleUnload);
                const key = editingKeyRef.current;
                if (key) void onCancelEditRef.current?.(key);
            };
        }
        return () => {
            const key = editingKeyRef.current;
            if (key) void onCancelEditRef.current?.(key);
        };
    }, []);

    const hasAnyEditBusy = React.useMemo(
        () => Object.values(actionByKey).some((entry) => entry.kind === 'edit' || entry.kind === 'save' || entry.kind === 'cancel'),
        [actionByKey],
    );

    const runRowAction = React.useCallback(async (
        key: string,
        kind: Exclude<QueueRowActionKind, 'edit' | 'save' | 'cancel'>,
        runner: () => Promise<boolean> | void,
    ) => {
        // Synchronous ref check blocks same-frame double-taps before React re-renders.
        if (isQueueItemLocked(actionByKeyRef.current[key])) return;
        hapticsLight();
        const startedAt = Date.now();
        setRowAction(key, { kind, phase: 'pending', startedAt });
        try {
            const accepted = await runner();
            if (!mountedRef.current) return;
            if (accepted === true) {
                setRowAction(key, { kind, phase: 'settling', startedAt: Date.now() });
            } else {
                setRowAction(key, null);
            }
        } catch {
            setRowAction(key, null);
        }
    }, [setRowAction]);

    const startEdit = React.useCallback(async (item: QueuedPrompt) => {
        if (!props.onHoldEdit || item.awaitingAgent || isQueueItemLocked(actionByKeyRef.current[item.key]) || hasAnyEditBusy) return;
        hapticsLight();
        const previousKey = editingKeyRef.current;
        setRowAction(item.key, { kind: 'edit', phase: 'pending', startedAt: Date.now() });
        try {
            if (previousKey && previousKey !== item.key) {
                await props.onCancelEdit?.(previousKey);
            }
            const held = await props.onHoldEdit(item.key);
            if (mountedRef.current && held) {
                setEditingKey(item.key);
                setDraftText(item.copyText ?? item.preview);
            }
        } finally {
            setRowAction(item.key, null);
        }
    }, [props.onHoldEdit, props.onCancelEdit, hasAnyEditBusy, setRowAction]);

    const cancelEdit = React.useCallback(async (key: string) => {
        if (isQueueItemLocked(actionByKeyRef.current[key])) return;
        hapticsLight();
        setRowAction(key, { kind: 'cancel', phase: 'pending', startedAt: Date.now() });
        try {
            if (editingKeyRef.current === key) {
                setEditingKey(null);
                setDraftText('');
            }
            await props.onCancelEdit?.(key);
        } finally {
            setRowAction(key, null);
        }
    }, [props.onCancelEdit, setRowAction]);

    const saveEdit = React.useCallback(async (key: string) => {
        if (!props.onSaveEdit || isQueueItemLocked(actionByKeyRef.current[key])) return;
        const trimmed = draftText.trim();
        if (!trimmed) return;
        hapticsLight();
        setRowAction(key, { kind: 'save', phase: 'pending', startedAt: Date.now() });
        try {
            const saved = await props.onSaveEdit(key, trimmed);
            if (mountedRef.current && saved) {
                setEditingKey(null);
                setDraftText('');
            }
        } finally {
            setRowAction(key, null);
        }
    }, [props.onSaveEdit, draftText, setRowAction]);

    const handleSteer = React.useCallback((key: string) => {
        void runRowAction(key, 'steer', () => props.onSteer(key));
    }, [runRowAction, props.onSteer]);

    const handlePromote = React.useCallback((key: string) => {
        void runRowAction(key, 'promote', () => props.onPromote(key));
    }, [runRowAction, props.onPromote]);

    const handleWithdraw = React.useCallback((key: string, orphan?: boolean) => {
        if (editingKeyRef.current === key) {
            setEditingKey(null);
            setDraftText('');
        }
        void runRowAction(key, 'withdraw', () => props.onWithdraw(key, orphan));
    }, [runRowAction, props.onWithdraw]);

    const handleToggleMode = React.useCallback(() => {
        if (modeSwitchingRef.current) return;
        hapticsLight();
        const currentMode = optimisticMode ?? props.mode;
        const nextMode: QueueMode = currentMode === 'batch' ? 'sequential' : 'batch';
        modeSwitchingRef.current = true;
        setModeSwitching(true);
        setOptimisticMode(nextMode);
        void Promise.resolve(props.onModeChange(nextMode))
            .catch(() => {
                if (mountedRef.current) setOptimisticMode(null);
            })
            .finally(() => {
                modeSwitchingRef.current = false;
                if (mountedRef.current) setModeSwitching(false);
            });
    }, [optimisticMode, props.mode, props.onModeChange]);

    // A prompt still waiting for its runner after the grace period was left
    // behind by a runner that is gone. Wake once, when the first one crosses
    // that line, so its withdraw button stops being a dead control.
    const [now, setNow] = React.useState(() => Date.now());
    const nextOrphanAt = React.useMemo(() => {
        let next: number | null = null;
        for (const item of props.items) {
            const at = orphanWithdrawableAt(item, props.orphanWithdraw === true);
            if (at !== null && at > now && (next === null || at < next)) next = at;
        }
        return next;
    }, [props.items, props.orphanWithdraw, now]);
    React.useEffect(() => {
        if (nextOrphanAt === null) return;
        const timer = setTimeout(() => setNow(Date.now()), Math.max(0, nextOrphanAt - Date.now()) + 50);
        return () => clearTimeout(timer);
    }, [nextOrphanAt]);

    const visibleOptimistic = React.useMemo(
        () => filterUnmatchedOptimisticEntries(props.optimisticItems ?? [], props.items, Date.now()),
        [props.optimisticItems, props.items],
    );

    if (props.items.length === 0 && visibleOptimistic.length === 0 && !props.notice) return null;
    const displayMode = optimisticMode ?? props.mode;
    const canEdit = Boolean(props.onHoldEdit && props.onSaveEdit && props.onCancelEdit);
    const totalVisibleRows = props.items.length + visibleOptimistic.length;

    const steerAccentFg = theme.dark ? '#A5B4FC' : '#3730A3';
    const promoteAccentFg = theme.dark ? '#FCD34D' : '#92400E';
    const settledFg = theme.dark ? '#4ADE80' : '#15803D';

    return (
        <View style={styles.strip} {...({ dataSet: { lmcQueueStrip: 'true' } } as any)}>
            {props.items.map((item) => {
                const isLocalEditing = editingKey === item.key;
                const isHeld = Boolean(item.editing) || isLocalEditing;
                const rowAction = actionByKey[item.key];
                const rowLocked = isQueueItemLocked(rowAction);
                const isEditBusy = rowAction?.kind === 'edit' || rowAction?.kind === 'save' || rowAction?.kind === 'cancel';
                const canSave = draftText.trim().length > 0 && !rowLocked;

                if (isLocalEditing) {
                    return (
                        <View key={item.key} style={styles.editCard}>
                            <View style={styles.editHeader}>
                                <View style={styles.editingBadge}>
                                    <Ionicons name="pause-circle" size={13} color={theme.dark ? '#FBBF24' : '#B45309'} />
                                    <Text style={styles.editingBadgeText}>{t('lmc.queue.editingPaused')}</Text>
                                </View>
                                <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel={t('lmc.queue.withdraw')}
                                    disabled={rowLocked}
                                    onPress={() => handleWithdraw(item.key)}
                                    hitSlop={4}
                                    style={(p) => [styles.withdraw, { opacity: rowLocked ? 0.45 : p.pressed ? 0.6 : 1 }]}
                                >
                                    {rowAction?.kind === 'withdraw'
                                        ? <ActivityIndicator size={12} color={colors.tertiary} />
                                        : <Ionicons name="close" size={15} color={colors.tertiary} />}
                                </Pressable>
                            </View>
                            <TextInput
                                value={draftText}
                                onChangeText={setDraftText}
                                multiline
                                autoFocus
                                editable={!rowLocked}
                                placeholderTextColor={colors.placeholder}
                                style={styles.editInput}
                                {...(Platform.OS === 'web'
                                    ? {
                                        onKeyDown: (e: any) => {
                                            if (e.key === 'Escape') {
                                                e.preventDefault();
                                                void cancelEdit(item.key);
                                            } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                                                e.preventDefault();
                                                void saveEdit(item.key);
                                            }
                                        },
                                    } as any
                                    : {})}
                            />
                            <View style={styles.editFooter}>
                                <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel={t('lmc.queue.cancelEdit')}
                                    disabled={rowLocked}
                                    onPress={() => void cancelEdit(item.key)}
                                    hitSlop={4}
                                    style={(p) => [styles.action, { opacity: rowLocked ? 0.45 : p.pressed ? 0.65 : 1 }]}
                                >
                                    <Text style={styles.actionText}>{t('lmc.queue.cancelEdit')}</Text>
                                </Pressable>
                                <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel={t('lmc.queue.saveRequeue')}
                                    disabled={!canSave}
                                    onPress={() => void saveEdit(item.key)}
                                    hitSlop={4}
                                    style={(p) => [styles.saveAction, { opacity: !canSave ? 0.55 : p.pressed ? 0.75 : 1 }]}
                                >
                                    {rowAction?.kind === 'save' ? (
                                        <View style={styles.actionInner}>
                                            <ActivityIndicator size={11} color="#FFFFFF" />
                                            <Text style={styles.saveActionText}>{feedbackCopy.saving}</Text>
                                        </View>
                                    ) : (
                                        <Text style={styles.saveActionText}>{t('lmc.queue.saveRequeue')}</Text>
                                    )}
                                </Pressable>
                            </View>
                        </View>
                    );
                }

                // Mail between sessions is named by what it is and who sent it,
                // not by the routing header written for the engine.
                const mail = parseQueuePreview(item.preview);
                const mailLabel = mail ? [t(QUEUE_KIND_LABEL[mail.kind]), mail.from].filter(Boolean).join(' · ') : null;
                const orphanAt = orphanWithdrawableAt(item, props.orphanWithdraw === true);
                const orphan = orphanAt !== null && orphanAt <= now;

                const isSteering = rowAction?.kind === 'steer';
                const isPromoting = rowAction?.kind === 'promote';
                const isWithdrawing = rowAction?.kind === 'withdraw';
                const isSettling = rowAction?.phase === 'settling';

                const rowWebDataSet = Platform.OS === 'web'
                    ? ({
                        dataSet: {
                            yulorQueueEnter: 'true',
                            ...(isSteering ? { yulorQueueRow: 'steer' } : {}),
                            ...(isPromoting ? { yulorQueueRow: 'promote' } : {}),
                            ...(isWithdrawing ? { yulorQueueRow: 'withdraw' } : {}),
                            ...(isSettling ? { yulorQueueSettled: 'true' } : {}),
                        },
                    } as any)
                    : {};

                const rowHighlightStyle = isSteering
                    ? styles.rowSteerActive
                    : isPromoting
                        ? styles.rowPromoteActive
                        : isWithdrawing
                            ? styles.rowWithdrawActive
                            : null;

                return (
                    <View
                        key={item.key}
                        testID={`queue-row-${item.key}`}
                        {...rowWebDataSet}
                        style={[styles.row, rowHighlightStyle]}
                    >
                        {isSettling ? (
                            <Ionicons name="checkmark-circle" size={14} color={settledFg} />
                        ) : item.awaitingAgent || isEditBusy || isSteering || isPromoting || isWithdrawing ? (
                            <ActivityIndicator
                                size={13}
                                color={isSteering ? steerAccentFg : isPromoting ? promoteAccentFg : colors.placeholder}
                            />
                        ) : isHeld ? (
                            <Ionicons name="pause-circle" size={15} color={theme.dark ? '#FBBF24' : '#B45309'} />
                        ) : (
                            <Ionicons name={mail ? 'mail-unread-outline' : 'time-outline'} size={14} color={colors.placeholder} />
                        )}
                        <Text numberOfLines={1} style={[styles.preview, isWithdrawing && styles.previewDim]}>
                            {mailLabel ?? item.preview}
                        </Text>
                        {isHeld && (
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={t('lmc.queue.resumeQueue')}
                                disabled={rowLocked}
                                onPress={() => void cancelEdit(item.key)}
                                hitSlop={4}
                                style={(p) => [styles.resumeAction, { opacity: rowLocked ? 0.45 : p.pressed ? 0.65 : 1 }]}
                            >
                                <Text style={styles.resumeActionText}>{t('lmc.queue.resumeQueue')}</Text>
                            </Pressable>
                        )}
                        <MessageCopyButton text={item.copyText} compact />
                        {canEdit && (
                            <Pressable
                                testID={`queue-edit-button-${item.key}`}
                                interaction="control"
                                accessibilityRole="button"
                                accessibilityLabel={t('lmc.queue.edit')}
                                disabled={item.awaitingAgent || rowLocked || hasAnyEditBusy}
                                onPress={() => void startEdit(item)}
                                hitSlop={4}
                                {...(Platform.OS === 'web' ? ({ title: t('lmc.queue.edit') } as any) : {})}
                                style={(p) => [
                                    styles.iconAction,
                                    { opacity: item.awaitingAgent || rowLocked || hasAnyEditBusy ? 0.35 : p.pressed ? 0.5 : 1 },
                                ]}
                            >
                                {rowAction?.kind === 'edit'
                                    ? <ActivityIndicator size={12} color={theme.colors.textSecondary} />
                                    : <Ionicons name="create-outline" size={15} color={theme.colors.textSecondary} />}
                            </Pressable>
                        )}
                        <Pressable
                            testID={`queue-steer-button-${item.key}`}
                            accessibilityRole="button"
                            accessibilityLabel={isSteering ? (isSettling ? feedbackCopy.steered : feedbackCopy.steering) : t('lmc.queue.steer')}
                            accessibilityState={{ disabled: item.awaitingAgent || isHeld || rowLocked, busy: isSteering }}
                            disabled={item.awaitingAgent || isHeld || rowLocked}
                            accessibilityHint={props.steerState === 'disabled' ? t('lmc.queue.steerUnavailable') : undefined}
                            onPress={() => handleSteer(item.key)}
                            hitSlop={4}
                            style={(p) => [
                                styles.action,
                                isSteering && (isSettling ? styles.actionSettled : styles.actionSteerBusy),
                                {
                                    opacity: isSteering
                                        ? 1
                                        : item.awaitingAgent || isHeld || rowLocked || props.steerState === 'disabled'
                                            ? 0.35
                                            : p.pressed ? 0.6 : 1,
                                },
                            ]}
                        >
                            <View style={styles.actionInner}>
                                {isSteering && (
                                    isSettling
                                        ? <Ionicons name="checkmark" size={12} color={settledFg} />
                                        : <ActivityIndicator size={10} color={steerAccentFg} />
                                )}
                                <Text
                                    style={[
                                        styles.actionText,
                                        isSteering && (isSettling ? styles.actionSettledText : styles.actionSteerBusyText),
                                    ]}
                                >
                                    {isSteering ? (isSettling ? feedbackCopy.steered : feedbackCopy.steering) : t('lmc.queue.steer')}
                                </Text>
                            </View>
                        </Pressable>
                        <Pressable
                            testID={`queue-promote-button-${item.key}`}
                            accessibilityRole="button"
                            accessibilityLabel={isPromoting ? (isSettling ? feedbackCopy.promoted : feedbackCopy.promoting) : t('lmc.queue.promote')}
                            accessibilityState={{ disabled: item.awaitingAgent || isHeld || rowLocked, busy: isPromoting }}
                            disabled={item.awaitingAgent || isHeld || rowLocked}
                            onPress={() => handlePromote(item.key)}
                            hitSlop={4}
                            style={(p) => [
                                styles.action,
                                isPromoting && (isSettling ? styles.actionSettled : styles.actionPromoteBusy),
                                {
                                    opacity: isPromoting
                                        ? 1
                                        : item.awaitingAgent || isHeld || rowLocked
                                            ? 0.35
                                            : p.pressed ? 0.6 : 1,
                                },
                            ]}
                        >
                            <View style={styles.actionInner}>
                                {isPromoting && (
                                    isSettling
                                        ? <Ionicons name="checkmark" size={12} color={settledFg} />
                                        : <ActivityIndicator size={10} color={promoteAccentFg} />
                                )}
                                <Text
                                    style={[
                                        styles.actionText,
                                        isPromoting && (isSettling ? styles.actionSettledText : styles.actionPromoteBusyText),
                                    ]}
                                >
                                    {isPromoting ? (isSettling ? feedbackCopy.promoted : feedbackCopy.promoting) : t('lmc.queue.promote')}
                                </Text>
                            </View>
                        </Pressable>
                        <Pressable
                            testID={`queue-withdraw-button-${item.key}`}
                            accessibilityRole="button"
                            accessibilityLabel={isWithdrawing ? (isSettling ? feedbackCopy.withdrawn : feedbackCopy.withdrawing) : t('lmc.queue.withdraw')}
                            accessibilityState={{ disabled: (item.awaitingAgent && !orphan) || rowLocked, busy: isWithdrawing }}
                            disabled={(item.awaitingAgent && !orphan) || rowLocked}
                            onPress={() => handleWithdraw(item.key, orphan)}
                            hitSlop={4}
                            style={(p) => [
                                isWithdrawing ? styles.withdrawPill : styles.withdraw,
                                {
                                    opacity: isWithdrawing
                                        ? 1
                                        : (item.awaitingAgent && !orphan) || rowLocked
                                            ? 0.35
                                            : p.pressed ? 0.6 : 1,
                                },
                            ]}
                        >
                            {isWithdrawing ? (
                                <View style={styles.actionInner}>
                                    {isSettling
                                        ? <Ionicons name="checkmark" size={12} color={settledFg} />
                                        : <ActivityIndicator size={10} color={colors.tertiary} />}
                                    <Text style={styles.withdrawPillText}>
                                        {isSettling ? feedbackCopy.withdrawn : feedbackCopy.withdrawing}
                                    </Text>
                                </View>
                            ) : (
                                <Ionicons name="close" size={15} color={colors.tertiary} />
                            )}
                        </Pressable>
                    </View>
                );
            })}
            {visibleOptimistic.map((entry) => (
                <View
                    key={`optimistic-${entry.id}`}
                    testID={`queue-optimistic-row-${entry.id}`}
                    {...(Platform.OS === 'web'
                        ? ({ dataSet: { yulorQueueEnter: 'true', yulorQueueRow: 'queueing' } } as any)
                        : {})}
                    style={[styles.row, styles.rowQueueing]}
                >
                    <ActivityIndicator size={13} color={colors.brandInk} />
                    <Text numberOfLines={1} style={styles.preview}>{entry.preview}</Text>
                    <View style={styles.queueingBadge}>
                        <Text style={styles.queueingBadgeText}>{feedbackCopy.queueing}</Text>
                    </View>
                </View>
            ))}
            {props.notice ? (
                <Pressable
                    accessibilityRole="alert"
                    accessibilityLabel={props.notice}
                    accessibilityLiveRegion="polite"
                    onPress={props.onDismissNotice}
                    {...(Platform.OS === 'web' ? ({ dataSet: { yulorQueueNotice: 'true' } } as any) : {})}
                    style={(p) => [styles.notice, { opacity: p.pressed ? 0.7 : 1 }]}
                >
                    <Ionicons name="information-circle-outline" size={15} color={colors.tertiary} style={styles.noticeIcon} />
                    <Text style={styles.noticeText}>{props.notice}</Text>
                    <Ionicons name="close" size={13} color={colors.tertiary} style={styles.noticeIcon} />
                </Pressable>
            ) : null}
            {totalVisibleRows === 0 ? null : <Pressable
                testID="queue-mode-toggle"
                accessibilityRole="button"
                accessibilityLabel={t('lmc.queue.modeSwitch')}
                accessibilityState={{ disabled: modeSwitching, busy: modeSwitching }}
                disabled={modeSwitching}
                onPress={handleToggleMode}
                hitSlop={4}
                style={(p) => [styles.footer, { opacity: modeSwitching ? 0.7 : p.pressed ? 0.6 : 1 }]}
            >
                {modeSwitching && <ActivityIndicator size={11} color={colors.tertiary} />}
                <Text style={styles.modeText}>
                    {modeSwitching
                        ? feedbackCopy.switchingMode
                        : displayMode === 'batch'
                            ? t('lmc.queue.modeBatch')
                            : t('lmc.queue.modeSequential')}
                </Text>
                {!modeSwitching && <Ionicons name="chevron-down" size={12} color={colors.tertiary} />}
            </Pressable>}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    strip: {
        backgroundColor: theme.dark ? theme.colors.surfaceHigh : theme.colors.surface,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: theme.dark ? 'rgba(255,255,255,0.14)' : '#E5E5E5',
        paddingTop: 6,
        paddingBottom: 4,
        paddingHorizontal: 6,
        marginBottom: 8,
    },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingLeft: 10,
        paddingRight: 4,
        paddingVertical: 4,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: 'transparent',
    },
    rowQueueing: {
        backgroundColor: theme.dark ? 'rgba(56, 189, 248, 0.10)' : 'rgba(14, 165, 233, 0.07)',
        borderColor: theme.dark ? 'rgba(56, 189, 248, 0.28)' : 'rgba(14, 165, 233, 0.24)',
        paddingRight: 8,
    },
    rowSteerActive: {
        backgroundColor: theme.dark ? 'rgba(99, 102, 241, 0.14)' : 'rgba(79, 70, 229, 0.08)',
        borderColor: theme.dark ? 'rgba(129, 140, 248, 0.36)' : 'rgba(79, 70, 229, 0.26)',
    },
    rowPromoteActive: {
        backgroundColor: theme.dark ? 'rgba(245, 158, 11, 0.13)' : 'rgba(217, 119, 6, 0.08)',
        borderColor: theme.dark ? 'rgba(251, 191, 36, 0.36)' : 'rgba(217, 119, 6, 0.26)',
    },
    rowWithdrawActive: {
        opacity: 0.64,
    },
    preview: {
        flex: 1,
        minWidth: 0,
        fontSize: 13,
        lineHeight: 18,
        color: theme.colors.text,
        ...Typography.default(),
    },
    previewDim: {
        color: theme.colors.textSecondary,
    },
    action: {
        paddingHorizontal: 9,
        paddingVertical: 4,
        borderRadius: 999,
        backgroundColor: theme.dark ? 'rgba(255,255,255,0.12)' : '#F0F0F0',
        borderWidth: 1,
        borderColor: 'transparent',
    },
    actionInner: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
    },
    actionSteerBusy: {
        backgroundColor: theme.dark ? 'rgba(99, 102, 241, 0.26)' : 'rgba(79, 70, 229, 0.14)',
        borderColor: theme.dark ? 'rgba(165, 180, 252, 0.45)' : 'rgba(79, 70, 229, 0.32)',
    },
    actionSteerBusyText: {
        color: theme.dark ? '#C7D2FE' : '#3730A3',
    },
    actionPromoteBusy: {
        backgroundColor: theme.dark ? 'rgba(245, 158, 11, 0.24)' : 'rgba(217, 119, 6, 0.14)',
        borderColor: theme.dark ? 'rgba(251, 191, 36, 0.48)' : 'rgba(217, 119, 6, 0.34)',
    },
    actionPromoteBusyText: {
        color: theme.dark ? '#FDE68A' : '#92400E',
    },
    actionSettled: {
        backgroundColor: theme.dark ? 'rgba(34, 197, 94, 0.20)' : 'rgba(22, 163, 74, 0.12)',
        borderColor: theme.dark ? 'rgba(74, 222, 128, 0.42)' : 'rgba(22, 163, 74, 0.30)',
    },
    actionSettledText: {
        color: theme.dark ? '#86EFAC' : '#15803D',
    },
    queueingBadge: {
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 999,
        backgroundColor: theme.dark ? 'rgba(56, 189, 248, 0.18)' : 'rgba(14, 165, 233, 0.12)',
        borderWidth: 1,
        borderColor: theme.dark ? 'rgba(125, 211, 252, 0.36)' : 'rgba(14, 165, 233, 0.28)',
    },
    queueingBadgeText: {
        fontSize: 11.5,
        lineHeight: 15,
        color: theme.dark ? '#BAE6FD' : '#0369A1',
        ...Typography.default('semiBold'),
    },
    iconAction: {
        width: 26,
        height: 26,
        borderRadius: 8,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
    },
    actionText: {
        fontSize: 12,
        lineHeight: 16,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    resumeAction: {
        paddingHorizontal: 9,
        paddingVertical: 4,
        borderRadius: 999,
        backgroundColor: theme.dark ? 'rgba(251,191,36,0.18)' : 'rgba(217,119,6,0.12)',
        borderWidth: 1,
        borderColor: theme.dark ? 'rgba(251,191,36,0.38)' : 'rgba(217,119,6,0.28)',
    },
    resumeActionText: {
        fontSize: 12,
        lineHeight: 16,
        color: theme.dark ? '#FCD34D' : '#92400E',
        ...Typography.default('semiBold'),
    },
    editCard: {
        backgroundColor: theme.dark ? 'rgba(255,255,255,0.05)' : '#FAFAFA',
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.dark ? 'rgba(251,191,36,0.34)' : 'rgba(217,119,6,0.32)',
        paddingHorizontal: 10,
        paddingVertical: 8,
        marginVertical: 3,
        gap: 8,
    },
    editHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
    },
    editingBadge: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 999,
        backgroundColor: theme.dark ? 'rgba(251,191,36,0.16)' : 'rgba(217,119,6,0.10)',
    },
    editingBadgeText: {
        fontSize: 11.5,
        lineHeight: 15,
        color: theme.dark ? '#FCD34D' : '#92400E',
        ...Typography.default('semiBold'),
    },
    editInput: {
        minHeight: 54,
        maxHeight: 180,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.dark ? 'rgba(255,255,255,0.16)' : '#DCDCDC',
        backgroundColor: theme.dark ? theme.colors.surface : '#FFFFFF',
        color: theme.colors.text,
        fontSize: 13.5,
        lineHeight: 20,
        textAlignVertical: 'top',
        ...Typography.default(),
    },
    editFooter: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: 8,
    },
    saveAction: {
        paddingHorizontal: 12,
        paddingVertical: 5,
        borderRadius: 999,
        backgroundColor: theme.dark ? '#3B82F6' : '#0060F0',
    },
    saveActionText: {
        fontSize: 12,
        lineHeight: 16,
        color: '#FFFFFF',
        ...Typography.default('semiBold'),
    },
    withdraw: {
        width: 26,
        height: 26,
        borderRadius: 8,
        alignItems: 'center',
        justifyContent: 'center',
    },
    withdrawPill: {
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 999,
        backgroundColor: theme.dark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.06)',
    },
    withdrawPillText: {
        fontSize: 11.5,
        lineHeight: 15,
        color: theme.colors.textSecondary,
        ...Typography.default('semiBold'),
    },
    footer: {
        flexDirection: 'row',
        alignItems: 'center',
        alignSelf: 'flex-start',
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 8,
    },
    notice: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 6,
        marginHorizontal: 2,
        marginTop: 2,
        marginBottom: 4,
        paddingHorizontal: 10,
        paddingVertical: 8,
        minHeight: 36,
        borderRadius: 10,
        backgroundColor: theme.dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.035)',
    },
    noticeIcon: {
        marginTop: 2,
    },
    noticeText: {
        flex: 1,
        fontSize: 13,
        lineHeight: 18,
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    modeText: {
        fontSize: 12,
        lineHeight: 16,
        color: theme.colors.textSecondary,
        ...Typography.default('semiBold'),
    },
}));
