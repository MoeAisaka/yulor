import * as React from 'react';
import { ActivityIndicator, Image, Platform, TextInput, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { hapticsLight } from '@/components/haptics';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { MessageCopyButton } from '@/components/MessageCopyButton';
import { SlidingThumb, useSlidingThumb } from '@/components/ui/SlidingThumb';
import { Typography } from '@/constants/Typography';
import { getCurrentLanguage, t } from '@/text';
import { orphanWithdrawableAt, type QueueMode, type QueuedPrompt, type QueuedPromptAttachment, type SteerState } from '@/sync/turnQueue';
import { FileIcon } from '@/components/FileIcon';
import { openImagePreview } from '@/components/ImagePreviewModal';
import { useAttachmentImage } from '@/hooks/useAttachmentImage';
import { thumbhashToDataUri } from '@/utils/thumbhash';
import { getQueueFeedbackCopy } from '@/utils/lmc/queueFeedbackCopy';
import { lmcColors } from './lmcColors';
import { describeQueueEntry, type QueueEntryKind, type QueuePreviewKind } from './queuePreview';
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
    /** Session that owns the attachments; needed to decrypt thumbnails. */
    sessionId: string;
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
    /** When true on Web (composer empty, no menu/prediction), pressing Enter promotes the first ready queued item. */
    promoteShortcutActive?: boolean;
}

export interface QueueStripHandle {
    /** Promotes the first unlocked ready item via the same guarded action pipeline as the button. */
    promoteFirstReady: () => boolean;
}

/** First queued item ready to be promoted immediately via Enter or click. */
export function findPromotableQueueItem(items: readonly QueuedPrompt[] | undefined | null): QueuedPrompt | null {
    if (!items || items.length === 0) return null;
    return items.find((item) => !item.awaitingAgent && !item.editing) ?? null;
}

/**
 * Resolves whether an unmodified Enter on an empty composer should promote the first ready queued prompt
 * (cutting in ahead of the currently running turn).
 */
export function shouldPromoteQueueOnEnter(
    event: { key: string; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; repeat?: boolean },
    ctx: {
        isWeb: boolean;
        menuOpen: boolean;
        hasPrediction: boolean;
        text: string;
        hasStructuredExtras: boolean;
        items: readonly QueuedPrompt[] | undefined | null;
    },
): QueuedPrompt | null {
    if (!ctx.isWeb || ctx.menuOpen || ctx.hasPrediction) return null;
    if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return null;
    if (ctx.text.length > 0 || ctx.hasStructuredExtras) return null;
    return findPromotableQueueItem(ctx.items);
}

const QUEUE_KIND_LABEL = {
    workerReport: 'lmc.queue.kindWorkerReport',
    hubTask: 'lmc.queue.kindHubTask',
    agentMail: 'lmc.queue.kindAgentMail',
    handoff: 'lmc.queue.kindHandoff',
} as const satisfies Record<Exclude<QueuePreviewKind, 'routine'>, string>;

/** One short tag per inter-session row; the full kind stays on the accessibility label. */
const QUEUE_KIND_SHORT_LABEL = {
    workerReport: 'lmc.queue.kindShortWorkerReport',
    hubTask: 'lmc.queue.kindShortHubTask',
    agentMail: 'lmc.queue.kindShortAgentMail',
    handoff: 'lmc.queue.kindShortHandoff',
    routine: 'lmc.queue.kindShortRoutine',
} as const satisfies Record<QueuePreviewKind, string>;

const QUEUE_INLINE_ATTACHMENTS = 3;

function AttachmentSquare({ sessionId, attachment }: { sessionId: string; attachment: QueuedPromptAttachment }) {
    const image = useAttachmentImage(sessionId, attachment.isImage ? attachment.ref : undefined);
    const thumbhash = attachment.image?.thumbhash;
    const placeholder = React.useMemo(() => (thumbhash ? thumbhashToDataUri(thumbhash) : undefined), [thumbhash]);
    if (!attachment.isImage) {
        return (
            <View testID={`queue-file-${attachment.id}`} style={styles.attachment} accessibilityLabel={attachment.name}>
                <FileIcon fileName={attachment.name} size={12} />
            </View>
        );
    }
    // The box is fixed, so placeholder and decrypted picture swap without a jump.
    const uri = image.uri ?? placeholder;
    return (
        <Pressable
            testID={`queue-thumb-${attachment.id}`}
            accessibilityRole="imagebutton"
            accessibilityLabel={attachment.name}
            accessibilityState={{ busy: image.loading }}
            // Only the real picture is worth a lightbox; a blurred placeholder is not.
            onPress={() => { if (image.uri) openImagePreview(image.uri, attachment.name); }}
            hitSlop={6}
            style={styles.attachment}
        >
            {uri
                ? <Image source={{ uri }} style={styles.attachmentImage} resizeMode="cover" />
                : <FileIcon fileName={attachment.name} size={12} />}
        </Pressable>
    );
}

function AttachmentSquares({ sessionId, attachments, limit }: { sessionId: string; attachments: QueuedPromptAttachment[]; limit?: number }) {
    const shown = limit ? attachments.slice(0, limit) : attachments;
    const rest = attachments.length - shown.length;
    return (
        <View style={styles.attachments}>
            {shown.map((attachment) => <AttachmentSquare key={attachment.id} sessionId={sessionId} attachment={attachment} />)}
            {rest > 0 ? <Text testID="queue-attachment-more" style={styles.attachmentMore}>{`+${rest}`}</Text> : null}
        </View>
    );
}

function keptAttachmentsCaption(attachments: QueuedPromptAttachment[]): string {
    const values = { count: attachments.length };
    return attachments.every((attachment) => attachment.isImage)
        ? t('lmc.queue.keptImages', values)
        : t('lmc.queue.keptFiles', values);
}

/** Below this strip width copy/edit fold behind a ··· button so a 390px phone never clips. */
const QUEUE_NARROW_WIDTH = 520;

export const QueueStrip = React.memo(React.forwardRef<QueueStripHandle, QueueStripProps>(function QueueStrip(props, ref) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const feedbackCopy = getQueueFeedbackCopy(getCurrentLanguage());
    const [editingKey, setEditingKey] = React.useState<string | null>(null);
    const [draftText, setDraftText] = React.useState('');
    const [actionByKey, setActionByKey] = React.useState<Record<string, QueueRowActionState>>({});
    const [modeSwitching, setModeSwitching] = React.useState(false);
    const [optimisticMode, setOptimisticMode] = React.useState<QueueMode | null>(null);
    const [narrow, setNarrow] = React.useState(false);
    const [moreKey, setMoreKey] = React.useState<string | null>(null);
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
        // Words are optional only when files travel with the prompt.
        if (!trimmed && !props.items.find((item) => item.key === key)?.attachments?.length) return;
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
    }, [props.onSaveEdit, props.items, draftText, setRowAction]);

    const handleSteer = React.useCallback((key: string) => {
        void runRowAction(key, 'steer', () => props.onSteer(key));
    }, [runRowAction, props.onSteer]);

    const handlePromote = React.useCallback((key: string) => {
        void runRowAction(key, 'promote', () => props.onPromote(key));
    }, [runRowAction, props.onPromote]);

    React.useImperativeHandle(ref, () => ({
        promoteFirstReady() {
            if (editingKeyRef.current !== null) return false;
            const target = findPromotableQueueItem(props.items);
            if (!target || isQueueItemLocked(actionByKeyRef.current[target.key])) return false;
            handlePromote(target.key);
            return true;
        },
    }), [props.items, handlePromote]);

    const handleWithdraw = React.useCallback((key: string, orphan?: boolean) => {
        if (editingKeyRef.current === key) {
            setEditingKey(null);
            setDraftText('');
        }
        void runRowAction(key, 'withdraw', () => props.onWithdraw(key, orphan));
    }, [runRowAction, props.onWithdraw]);

    const handleSelectMode = React.useCallback((nextMode: QueueMode) => {
        if (modeSwitchingRef.current) return;
        const currentMode = optimisticMode ?? props.mode;
        if (nextMode === currentMode) return;
        hapticsLight();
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

    const displayMode = optimisticMode ?? props.mode;
    const modeThumb = useSlidingThumb(displayMode, 'batch|sequential');

    if (props.items.length === 0 && visibleOptimistic.length === 0 && !props.notice) return null;
    const canEdit = Boolean(props.onHoldEdit && props.onSaveEdit && props.onCancelEdit);
    const totalVisibleRows = props.items.length + visibleOptimistic.length;
    const firstReady = props.promoteShortcutActive && !editingKey ? findPromotableQueueItem(props.items) : null;
    const firstPromotableKey = firstReady && !isQueueItemLocked(actionByKey[firstReady.key]) ? firstReady.key : null;

    // Quiet luxury: one hairline accent per state instead of colored fills.
    const settledFg = theme.dark ? 'rgba(74,222,128,0.78)' : 'rgba(21,128,61,0.72)';
    const spinnerInk = theme.colors.textSecondary;
    const subtleRowBg = theme.dark ? 'rgba(255,255,255,0.045)' : 'rgba(15,23,42,0.032)';
    const neutralBorder = theme.dark ? 'rgba(255,255,255,0.10)' : 'rgba(15,23,42,0.08)';
    const tagBg = theme.dark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.055)';
    // Restrained palette: borderless rows, a whisper-soft fill for entries from
    // other sessions or routines, and a single 6px dot as the only color cue.
    const rowTone = (kind: QueueEntryKind) => {
        switch (kind) {
            case 'workerReport':
            case 'hubTask':
                return { bg: subtleRowBg, dot: colors.brandInk as string | null, dotOpacity: 1 };
            case 'agentMail':
            case 'handoff':
            case 'routine':
                return { bg: subtleRowBg, dot: theme.colors.textSecondary as string | null, dotOpacity: 0.55 };
            default:
                return { bg: 'transparent', dot: null as string | null, dotOpacity: 1 };
        }
    };
    const entries = props.items.map((item) => describeQueueEntry(item.preview, item.copyText));
    const showRail = displayMode === 'batch' && totalVisibleRows > 1;
    const headerText = t('lmc.queue.headerCount', { count: totalVisibleRows });
    // The sequence gutter sits outside the row body, so the batch rail never
    // touches or crosses a row surface: it runs from below numeral N into the
    // gap toward numeral N+1.
    const gutter = (testID: string, railTestID: string, index: number, content: React.ReactNode) => (
        <View testID={testID} style={styles.seqCol}>
            <View style={styles.seqHead}>{content}</View>
            {/* Stays mounted between rows so it can retract as well as grow; its testID means "shown". */}
            {index < totalVisibleRows - 1 ? (
                <View
                    testID={showRail ? railTestID : undefined}
                    pointerEvents="none"
                    {...(Platform.OS === 'web' ? ({ dataSet: { yulorQueueRail: showRail ? 'on' : 'off' } } as object) : {})}
                    style={[styles.rail, { backgroundColor: neutralBorder, opacity: showRail ? 1 : 0, transform: [{ scaleY: showRail ? 1 : 0 }] }]}
                />
            ) : null}
        </View>
    );
    const modeThumbBg = theme.dark ? 'rgba(255,255,255,0.12)' : theme.colors.surface;
    const modeOption = (value: QueueMode, label: string) => {
        const active = displayMode === value;
        return (
            <Pressable
                key={value}
                {...modeThumb.segmentProps(value)}
                testID={`queue-mode-${value}`}
                accessibilityRole="tab"
                accessibilityLabel={label}
                accessibilityState={{ selected: active, disabled: modeSwitching, busy: modeSwitching && active }}
                disabled={modeSwitching}
                onPress={() => handleSelectMode(value)}
                hitSlop={4}
                style={(p) => [styles.modeOption, { backgroundColor: active && !modeThumb.box ? modeThumbBg : 'transparent', opacity: p.pressed ? 0.7 : 1 }]}
            >
                <Text numberOfLines={1} style={[styles.modeText, { color: active ? theme.colors.text : theme.colors.textSecondary }]}>{label}</Text>
            </Pressable>
        );
    };

    return (
        <View
            style={styles.strip}
            onLayout={(event) => {
                const next = event.nativeEvent.layout.width < QUEUE_NARROW_WIDTH;
                if (next !== narrow) setNarrow(next);
            }}
            {...({ dataSet: { lmcQueueStrip: 'true', yulorQueueStrip: 'true' } } as any)}
        >
            {totalVisibleRows === 0 ? null : (
                <View testID="queue-header" style={styles.header}>
                    <View style={styles.headerLeft}>
                        <Text testID="queue-header-count" numberOfLines={1} style={styles.headerText}>{headerText}</Text>
                    </View>
                    <View
                        testID="queue-mode-toggle"
                        accessibilityRole="tablist"
                        accessibilityLabel={modeSwitching ? feedbackCopy.switchingMode : t('lmc.queue.modeSwitch')}
                        accessibilityState={{ busy: modeSwitching }}
                        style={[styles.modeTrack, { opacity: modeSwitching ? 0.6 : 1 }]}
                    >
                        <SlidingThumb testID="queue-mode-thumb" state={modeThumb} style={[styles.modeThumb, { backgroundColor: modeThumbBg }]} />
                        {modeOption('batch', t('lmc.queue.modeBatchShort'))}
                        {modeOption('sequential', t('lmc.queue.modeSequentialShort'))}
                        {modeSwitching ? (
                            <View testID="queue-mode-slot" style={styles.modeSlot}>
                                <ActivityIndicator size={12} color={colors.tertiary} />
                            </View>
                        ) : null}
                    </View>
                </View>
            )}
            {props.items.map((item, index) => {
                const isLocalEditing = editingKey === item.key;
                const isHeld = Boolean(item.editing) || isLocalEditing;
                const rowAction = actionByKey[item.key];
                const rowLocked = isQueueItemLocked(rowAction);
                const isEditBusy = rowAction?.kind === 'edit' || rowAction?.kind === 'save' || rowAction?.kind === 'cancel';
                const attachments = item.attachments ?? [];
                const canSave = (draftText.trim().length > 0 || attachments.length > 0) && !rowLocked;

                const seqNumber = <Text style={styles.seqText}>{index + 1}</Text>;

                if (isLocalEditing) {
                    return (
                        <View key={item.key} style={styles.rowWrap}>
                            {gutter(`queue-seq-${item.key}`, `queue-rail-${item.key}`, index, seqNumber)}
                            {/* Keyed apart from the row, so each one plays its own entrance when they trade places. */}
                            <View
                                key="edit"
                                testID={`queue-edit-card-${item.key}`}
                                {...(Platform.OS === 'web' ? ({ dataSet: { yulorQueueEdit: 'true' } } as object) : {})}
                                style={styles.editCard}
                            >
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
                                {attachments.length > 0 ? (
                                    <View testID={`queue-edit-attachments-${item.key}`} style={styles.editAttachments}>
                                        <AttachmentSquares sessionId={props.sessionId} attachments={attachments} />
                                        <Text style={styles.editAttachmentsText}>{keptAttachmentsCaption(attachments)}</Text>
                                    </View>
                                ) : null}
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
                        </View>
                    );
                }

                // Mail between sessions and scheduled routines are named cleanly
                // instead of showing raw routing headers written for the engine.
                const entry = entries[index];
                const tone = rowTone(entry.kind);
                const kindLabel = entry.kind === 'me'
                    ? null
                    : entry.kind === 'routine' ? feedbackCopy.kindRoutine : t(QUEUE_KIND_LABEL[entry.kind]);
                // One concise tag: the sender's duty when known, otherwise the short kind.
                const shortTag = entry.kind === 'me' ? null : (entry.duty ?? t(QUEUE_KIND_SHORT_LABEL[entry.kind]));
                const fullContext = [kindLabel, entry.duty, entry.title, entry.sourceDetail].filter(Boolean).join(' · ') || undefined;
                const showSecondary = !narrow || moreKey === item.key;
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

                // Siblings of the acting button stay mounted and simply recede.
                const siblingDim = rowLocked ? 0.3 : null;

                const isBusy = item.awaitingAgent || isEditBusy || isSteering || isPromoting || isWithdrawing;

                return (
                    <View key={item.key} style={styles.rowWrap}>
                        {gutter(`queue-seq-${item.key}`, `queue-rail-${item.key}`, index, seqNumber)}
                        <View
                            key="row"
                            testID={`queue-row-${item.key}`}
                            {...rowWebDataSet}
                            style={[
                                styles.row,
                                { backgroundColor: tone.bg },
                                isWithdrawing && styles.rowWithdrawActive,
                            ]}
                        >
                            {tone.dot ? (
                                <View
                                    testID={`queue-dot-${item.key}`}
                                    pointerEvents="none"
                                    style={[styles.sourceDot, { backgroundColor: tone.dot, opacity: tone.dotOpacity }]}
                                />
                            ) : null}
                            {/* Idle rows carry no icon; only a transient state earns the 14px slot. */}
                            {isSettling || isBusy || isHeld ? (
                                <View testID={`queue-status-${item.key}`} style={styles.statusSlot}>
                                    {isSettling ? (
                                        <Ionicons name="checkmark-circle" size={14} color={settledFg} />
                                    ) : isBusy ? (
                                        <ActivityIndicator size={12} color={colors.placeholder} />
                                    ) : (
                                        <Ionicons name="pause-circle" size={14} color={theme.dark ? '#FBBF24' : '#B45309'} />
                                    )}
                                </View>
                            ) : null}
                            <View
                                style={styles.textCol}
                                accessibilityLabel={fullContext}
                                {...(Platform.OS === 'web' && kindLabel && fullContext ? ({ title: fullContext } as any) : {})}
                            >
                                {shortTag ? (
                                    <>
                                        <View
                                            testID={entry.duty ? `queue-duty-${item.key}` : `queue-kind-${item.key}`}
                                            style={[styles.tag, { backgroundColor: tagBg }]}
                                        >
                                            <Text numberOfLines={1} style={styles.tagText}>{shortTag}</Text>
                                        </View>
                                        {attachments.length > 0 ? <AttachmentSquares sessionId={props.sessionId} attachments={attachments} limit={QUEUE_INLINE_ATTACHMENTS} /> : null}
                                        {entry.title && entry.title !== entry.duty ? (
                                            <Text numberOfLines={1} style={[styles.preview, isWithdrawing && styles.previewDim]}>{entry.title}</Text>
                                        ) : null}
                                    </>
                                ) : (
                                    <>
                                        {attachments.length > 0 ? <AttachmentSquares sessionId={props.sessionId} attachments={attachments} limit={QUEUE_INLINE_ATTACHMENTS} /> : null}
                                        <Text numberOfLines={1} style={[styles.preview, isWithdrawing && styles.previewDim]}>
                                            {item.preview || attachments.length > 0 ? item.preview : getCurrentLanguage().startsWith('zh') ? '附件' : 'Attachment'}
                                        </Text>
                                    </>
                                )}
                            </View>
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
                            {showSecondary ? <MessageCopyButton text={item.copyText} compact /> : null}
                            {narrow ? (
                                <Pressable
                                    testID={`queue-more-button-${item.key}`}
                                    accessibilityRole="button"
                                    accessibilityLabel={t('lmc.queue.moreActions')}
                                    accessibilityState={{ expanded: moreKey === item.key }}
                                    onPress={() => setMoreKey((current) => (current === item.key ? null : item.key))}
                                    hitSlop={4}
                                    style={(p) => [styles.iconAction, { opacity: p.pressed ? 0.5 : 1 }]}
                                >
                                    <Ionicons name="ellipsis-horizontal" size={15} color={theme.colors.textSecondary} />
                                </Pressable>
                            ) : null}
                            {canEdit && showSecondary && (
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
                                <Text style={[styles.actionText, isPromoting && styles.faceHidden]}>
                                    {firstPromotableKey === item.key ? `${t('lmc.queue.promote')} ↵` : t('lmc.queue.promote')}
                                </Text>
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
                    </View>
                );
            })}
            {visibleOptimistic.map((entry, optimisticIndex) => (
                <View key={`optimistic-${entry.id}`} style={styles.rowWrap}>
                    {gutter(
                        `queue-optimistic-seq-${entry.id}`,
                        `queue-optimistic-rail-${entry.id}`,
                        props.items.length + optimisticIndex,
                        <ActivityIndicator size={12} color={colors.placeholder} />,
                    )}
                    <View
                        testID={`queue-optimistic-row-${entry.id}`}
                        {...(Platform.OS === 'web'
                            ? ({ dataSet: { yulorQueueEnter: 'true', yulorQueueRow: 'queueing' } } as any)
                            : {})}
                        style={[styles.row, styles.rowQueueing]}
                    >
                        <Text numberOfLines={1} style={styles.preview}>{entry.preview}</Text>
                        <View style={styles.queueingBadge}>
                            <Text style={styles.queueingBadgeText}>{feedbackCopy.queueing}</Text>
                        </View>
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
        </View>
    );
}));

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
    rowWrap: {
        flexDirection: 'row',
        alignItems: 'stretch',
        gap: 2,
        marginBottom: 4,
    },
    row: {
        position: 'relative',
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingLeft: 8,
        paddingRight: 4,
        paddingVertical: 4,
        borderRadius: 10,
        borderWidth: 0,
        minHeight: 36,
    },
    rowQueueing: {
        // Same footprint as a real row so the swap is a 0px jump; quiet borderless surface only.
        backgroundColor: theme.dark ? 'rgba(255,255,255,0.03)' : 'rgba(15,23,42,0.025)',
        paddingRight: 8,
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
        marginHorizontal: 4,
        alignItems: 'center',
        justifyContent: 'center',
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingLeft: 8,
        paddingRight: 2,
        paddingBottom: 6,
        minHeight: 30,
    },
    headerLeft: {
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 7,
    },
    headerText: {
        flexShrink: 1,
        fontSize: 12,
        lineHeight: 16,
        color: theme.colors.textSecondary,
        ...Typography.default('semiBold'),
    },
    modeTrack: {
        flexDirection: 'row',
        alignItems: 'center',
        flexShrink: 0,
        padding: 2,
        gap: 2,
        borderRadius: 9,
        backgroundColor: theme.dark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.05)',
    },
    modeThumb: {
        top: 2,
        height: 24,
        borderRadius: 7,
    },
    modeOption: {
        height: 24,
        paddingHorizontal: 10,
        borderRadius: 7,
        alignItems: 'center',
        justifyContent: 'center',
    },
    seqCol: {
        position: 'relative',
        width: 20,
        alignSelf: 'stretch',
        alignItems: 'center',
        flexShrink: 0,
    },
    seqHead: {
        // Matches the row's 36px minimum so the numeral centers on a one-line row.
        height: 36,
        alignItems: 'center',
        justifyContent: 'center',
    },
    seqText: {
        fontSize: 11,
        lineHeight: 14,
        textAlign: 'center',
        fontVariant: ['tabular-nums'],
        color: theme.colors.textSecondary,
        ...Typography.default('semiBold'),
    },
    rail: {
        // From just below numeral N (centered at 18, 14px line) down through the
        // 4px row gap, stopping 2px short of numeral N+1.
        position: 'absolute',
        left: '50%',
        marginLeft: -0.5,
        top: 27,
        bottom: -13,
        width: 1,
    },
    sourceDot: {
        width: 6,
        height: 6,
        borderRadius: 999,
        flexShrink: 0,
    },
    statusSlot: {
        width: 14,
        height: 14,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
    },
    textCol: {
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
    },
    attachments: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        flexShrink: 0,
        gap: 4,
    },
    attachment: {
        width: 18,
        height: 18,
        borderRadius: 4,
        borderWidth: 1,
        borderColor: theme.dark ? 'rgba(255,255,255,0.18)' : 'rgba(15,23,42,0.14)',
        backgroundColor: theme.dark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.04)',
        overflow: 'hidden',
        alignItems: 'center',
        justifyContent: 'center',
    },
    attachmentImage: {
        width: 16,
        height: 16,
    },
    attachmentMore: {
        fontSize: 11,
        lineHeight: 14,
        color: theme.colors.textSecondary,
        ...Typography.default('semiBold'),
    },
    editAttachments: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 8,
    },
    editAttachmentsText: {
        flexShrink: 1,
        fontSize: 12,
        lineHeight: 16,
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    tag: {
        flexShrink: 0,
        maxWidth: 88,
        paddingHorizontal: 5,
        paddingVertical: 1,
        borderRadius: 6,
    },
    tagText: {
        fontSize: 11,
        lineHeight: 14,
        color: theme.colors.textSecondary,
        ...Typography.default('semiBold'),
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
        fontSize: 12,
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
        flex: 1,
        minWidth: 0,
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
        fontSize: 12,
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
        fontSize: 14,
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
