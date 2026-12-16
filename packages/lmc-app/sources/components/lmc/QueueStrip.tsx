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
} as const satisfies Record<Exclude<QueuePreviewKind, 'routine'>, string>;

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

    // Quiet luxury: one hairline accent per state instead of colored fills.
    const accentSteer = theme.dark ? 'rgba(148,163,184,0.85)' : 'rgba(71,85,105,0.72)';
    const accentPromote = theme.dark ? 'rgba(217,185,130,0.85)' : 'rgba(161,122,63,0.72)';
    const accentQueueing = theme.dark ? 'rgba(226,232,240,0.52)' : 'rgba(100,116,139,0.52)';
    const accentSettled = theme.dark ? 'rgba(74,222,128,0.78)' : 'rgba(21,128,61,0.72)';
    const settledFg = accentSettled;
    const spinnerInk = theme.colors.textSecondary;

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
                                    testID={`queue-save-button-${item.key}`}
                                    accessibilityLabel={rowAction?.kind === 'save' ? feedbackCopy.saving : t('lmc.queue.saveRequeue')}
                                    accessibilityState={{ disabled: !canSave, busy: rowAction?.kind === 'save' }}
                                    disabled={!canSave}
                                    onPress={() => void saveEdit(item.key)}
                                    hitSlop={4}
                                    style={(p) => [styles.saveAction, { opacity: !canSave ? 0.55 : p.pressed ? 0.75 : 1 }]}
                                >
                                    <Text style={[styles.saveActionText, rowAction?.kind === 'save' && styles.faceHidden]}>{t('lmc.queue.saveRequeue')}</Text>
                                    {rowAction?.kind === 'save' ? (
                                        <View style={styles.faceOverlay} pointerEvents="none" testID={`queue-save-overlay-${item.key}`}>
                                            <ActivityIndicator size={12} color="#FFFFFF" />
                                        </View>
                                    ) : null}
                                </Pressable>
                            </View>
                        </View>
                    );
                }

                // Mail between sessions and scheduled routines are named cleanly
                // instead of showing raw routing headers written for the engine.
                const fullParsed = parseQueuePreview(item.copyText);
                const mail = fullParsed?.kind === 'routine'
                    ? fullParsed
                    : (parseQueuePreview(item.preview) ?? fullParsed);
                const mailKindTitle = mail
                    ? (mail.kind === 'routine' ? feedbackCopy.kindRoutine : t(QUEUE_KIND_LABEL[mail.kind]))
                    : null;
                const mailLabel = mail && mailKindTitle ? [mailKindTitle, mail.from].filter(Boolean).join(' · ') : null;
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

                const rowAccent = isSettling
                    ? accentSettled
                    : isSteering
                        ? accentSteer
                        : isPromoting
                            ? accentPromote
                            : null;
                // Siblings of the acting button stay mounted and simply recede.
                const siblingDim = rowLocked ? 0.3 : null;

                return (
                    <View
                        key={item.key}
                        testID={`queue-row-${item.key}`}
                        {...rowWebDataSet}
                        style={[styles.row, isWithdrawing && styles.rowWithdrawActive]}
                    >
                        {rowAccent ? (
                            <View testID={`queue-accent-${item.key}`} pointerEvents="none" style={[styles.accentBar, { backgroundColor: rowAccent }]} />
                        ) : null}
                        {isSettling ? (
                            <Ionicons name="checkmark-circle" size={14} color={settledFg} />
                        ) : item.awaitingAgent || isEditBusy || isSteering || isPromoting || isWithdrawing ? (
                            <ActivityIndicator size={13} color={colors.placeholder} />
                        ) : isHeld ? (
                            <Ionicons name="pause-circle" size={15} color={theme.dark ? '#FBBF24' : '#B45309'} />
                        ) : (
                            <Ionicons
                                name={mail?.kind === 'routine' ? 'alarm-outline' : mail ? 'mail-unread-outline' : 'time-outline'}
                                size={14}
                                color={colors.placeholder}
                            />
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
                                isSteering && (isSettling ? styles.actionSettled : styles.actionBusy),
                                {
                                    opacity: isSteering
                                        ? 1
                                        : siblingDim ?? (item.awaitingAgent || isHeld || props.steerState === 'disabled'
                                            ? 0.35
                                            : p.pressed ? 0.6 : 1),
                                },
                            ]}
                        >
                            <Text style={[styles.actionText, isSteering && styles.faceHidden]}>{t('lmc.queue.steer')}</Text>
                            {isSteering ? (
                                <View style={styles.faceOverlay} pointerEvents="none" testID={`queue-steer-overlay-${item.key}`}>
                                    {isSettling
                                        ? <Ionicons name="checkmark" size={13} color={settledFg} />
                                        : <ActivityIndicator size={12} color={spinnerInk} />}
                                </View>
                            ) : null}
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
                                isPromoting && (isSettling ? styles.actionSettled : styles.actionBusy),
                                {
                                    opacity: isPromoting
                                        ? 1
                                        : siblingDim ?? (item.awaitingAgent || isHeld ? 0.35 : p.pressed ? 0.6 : 1),
                                },
                            ]}
                        >
                            <Text style={[styles.actionText, isPromoting && styles.faceHidden]}>{t('lmc.queue.promote')}</Text>
                            {isPromoting ? (
                                <View style={styles.faceOverlay} pointerEvents="none" testID={`queue-promote-overlay-${item.key}`}>
                                    {isSettling
                                        ? <Ionicons name="checkmark" size={13} color={settledFg} />
                                        : <ActivityIndicator size={12} color={spinnerInk} />}
                                </View>
                            ) : null}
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
                                styles.withdraw,
                                {
                                    opacity: isWithdrawing
                                        ? 1
                                        : siblingDim ?? ((item.awaitingAgent && !orphan) ? 0.35 : p.pressed ? 0.6 : 1),
                                },
                            ]}
                        >
                            <View style={isWithdrawing ? styles.faceHidden : undefined}>
                                <Ionicons name="close" size={15} color={colors.tertiary} />
                            </View>
                            {isWithdrawing ? (
                                <View style={styles.faceOverlay} pointerEvents="none" testID={`queue-withdraw-overlay-${item.key}`}>
                                    {isSettling
                                        ? <Ionicons name="checkmark" size={13} color={settledFg} />
                                        : <ActivityIndicator size={12} color={spinnerInk} />}
                                </View>
                            ) : null}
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
                    <View pointerEvents="none" style={[styles.accentBar, { backgroundColor: accentQueueing }]} />
                    <ActivityIndicator size={13} color={colors.placeholder} />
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
                accessibilityLabel={modeSwitching ? feedbackCopy.switchingMode : t('lmc.queue.modeSwitch')}
                accessibilityState={{ disabled: modeSwitching, busy: modeSwitching }}
                disabled={modeSwitching}
                onPress={handleToggleMode}
                hitSlop={4}
                style={(p) => [styles.footer, { opacity: p.pressed ? 0.6 : 1 }]}
            >
                {/* The label never changes; only the fixed 12x12 trailing slot swaps chevron for spinner. */}
                <Text style={[styles.modeText, modeSwitching && { opacity: 0.55 }]}>
                    {displayMode === 'batch' ? t('lmc.queue.modeBatch') : t('lmc.queue.modeSequential')}
                </Text>
                <View testID="queue-mode-slot" style={styles.modeSlot}>
                    {modeSwitching
                        ? <ActivityIndicator size={12} color={colors.tertiary} />
                        : <Ionicons name="chevron-down" size={12} color={colors.tertiary} />}
                </View>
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
        position: 'relative',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingLeft: 10,
        paddingRight: 4,
        paddingVertical: 4,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: 'transparent',
        minHeight: 36,
    },
    rowQueueing: {
        // Same footprint as a real row so the swap is a 0px jump; quiet hairline surface only.
        backgroundColor: theme.dark ? 'rgba(255,255,255,0.03)' : 'rgba(15,23,42,0.025)',
        borderColor: theme.dark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.07)',
        paddingRight: 8,
    },
    accentBar: {
        // Absolute: the 2px metallic hairline never shifts row content.
        position: 'absolute',
        left: 0,
        top: 5,
        bottom: 5,
        width: 2,
        borderRadius: 2,
    },
    faceHidden: {
        opacity: 0,
    },
    faceOverlay: {
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        alignItems: 'center',
        justifyContent: 'center',
    },
    modeSlot: {
        width: 12,
        height: 12,
        alignItems: 'center',
        justifyContent: 'center',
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
    actionBusy: {
        backgroundColor: theme.dark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.055)',
        borderColor: theme.dark ? 'rgba(255,255,255,0.14)' : 'rgba(15,23,42,0.10)',
    },
    actionSettled: {
        backgroundColor: theme.dark ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.04)',
        borderColor: theme.dark ? 'rgba(74,222,128,0.42)' : 'rgba(21,128,61,0.32)',
    },
    queueingBadge: {
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 999,
        backgroundColor: theme.dark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.045)',
        borderWidth: 1,
        borderColor: theme.dark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.09)',
    },
    queueingBadgeText: {
        fontSize: 11.5,
        lineHeight: 15,
        color: theme.colors.textSecondary,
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
