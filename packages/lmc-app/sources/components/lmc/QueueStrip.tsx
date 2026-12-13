import * as React from 'react';
import { ActivityIndicator, Platform, TextInput, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { MessageCopyButton } from '@/components/MessageCopyButton';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { orphanWithdrawableAt, type QueueMode, type QueuedPrompt, type SteerState } from '@/sync/turnQueue';
import { lmcColors } from './lmcColors';
import { parseQueuePreview, type QueuePreviewKind } from './queuePreview';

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
    mode: QueueMode;
    /** Dimmed on engines that cannot steer; pressing it still says why. */
    steerState: SteerState;
    onSteer: (key: string) => void;
    onPromote: (key: string) => void;
    /** `orphan`: the prompt is in no runner's queue; only a receipt can retire it. */
    onWithdraw: (key: string, orphan?: boolean) => void;
    /** The session's runner can retire a prompt that an earlier runner left behind. */
    orphanWithdraw?: boolean;
    onHoldEdit?: (key: string) => Promise<boolean>;
    onSaveEdit?: (key: string, text: string) => Promise<boolean>;
    onCancelEdit?: (key: string) => Promise<void>;
    onModeChange: (mode: QueueMode) => void;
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
    const [editingKey, setEditingKey] = React.useState<string | null>(null);
    const [draftText, setDraftText] = React.useState('');
    const [busyKey, setBusyKey] = React.useState<string | null>(null);
    const editingKeyRef = React.useRef<string | null>(null);
    const onCancelEditRef = React.useRef(props.onCancelEdit);
    editingKeyRef.current = editingKey;
    onCancelEditRef.current = props.onCancelEdit;

    // Clear local edit state if the edited item disappears from the queue (e.g. withdrawn).
    React.useEffect(() => {
        if (editingKey && !props.items.some((item) => item.key === editingKey)) {
            setEditingKey(null);
            setDraftText('');
        }
    }, [editingKey, props.items]);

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

    const startEdit = React.useCallback(async (item: QueuedPrompt) => {
        if (!props.onHoldEdit || item.awaitingAgent || busyKey) return;
        const previousKey = editingKeyRef.current;
        setBusyKey(item.key);
        try {
            if (previousKey && previousKey !== item.key) {
                await props.onCancelEdit?.(previousKey);
            }
            const held = await props.onHoldEdit(item.key);
            if (held) {
                setEditingKey(item.key);
                setDraftText(item.copyText ?? item.preview);
            }
        } finally {
            setBusyKey(null);
        }
    }, [props.onHoldEdit, props.onCancelEdit, busyKey]);

    const cancelEdit = React.useCallback(async (key: string) => {
        if (busyKey) return;
        setBusyKey(key);
        try {
            if (editingKeyRef.current === key) {
                setEditingKey(null);
                setDraftText('');
            }
            await props.onCancelEdit?.(key);
        } finally {
            setBusyKey(null);
        }
    }, [props.onCancelEdit, busyKey]);

    const saveEdit = React.useCallback(async (key: string) => {
        if (!props.onSaveEdit || busyKey) return;
        const trimmed = draftText.trim();
        if (!trimmed) return;
        setBusyKey(key);
        try {
            const saved = await props.onSaveEdit(key, trimmed);
            if (saved) {
                setEditingKey(null);
                setDraftText('');
            }
        } finally {
            setBusyKey(null);
        }
    }, [props.onSaveEdit, draftText, busyKey]);

    const handleWithdraw = React.useCallback((key: string, orphan?: boolean) => {
        if (editingKeyRef.current === key) {
            setEditingKey(null);
            setDraftText('');
        }
        props.onWithdraw(key, orphan);
    }, [props.onWithdraw]);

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

    if (props.items.length === 0 && !props.notice) return null;
    const toggleMode = () => props.onModeChange(props.mode === 'batch' ? 'sequential' : 'batch');
    const canEdit = Boolean(props.onHoldEdit && props.onSaveEdit && props.onCancelEdit);

    return (
        <View style={styles.strip} {...({ dataSet: { lmcQueueStrip: 'true' } } as any)}>
            {props.items.map((item) => {
                const isLocalEditing = editingKey === item.key;
                const isHeld = Boolean(item.editing) || isLocalEditing;
                const isBusy = busyKey === item.key;
                const canSave = draftText.trim().length > 0 && !isBusy;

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
                                    onPress={() => handleWithdraw(item.key)}
                                    hitSlop={4}
                                    style={(p) => [styles.withdraw, { opacity: p.pressed ? 0.6 : 1 }]}
                                >
                                    <Ionicons name="close" size={15} color={colors.tertiary} />
                                </Pressable>
                            </View>
                            <TextInput
                                value={draftText}
                                onChangeText={setDraftText}
                                multiline
                                autoFocus
                                editable={!isBusy}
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
                                    disabled={isBusy}
                                    onPress={() => void cancelEdit(item.key)}
                                    hitSlop={4}
                                    style={(p) => [styles.action, { opacity: isBusy ? 0.45 : p.pressed ? 0.65 : 1 }]}
                                >
                                    <Text style={styles.actionText}>{t('lmc.queue.cancelEdit')}</Text>
                                </Pressable>
                                <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel={t('lmc.queue.saveRequeue')}
                                    disabled={!canSave}
                                    onPress={() => void saveEdit(item.key)}
                                    hitSlop={4}
                                    style={(p) => [styles.saveAction, { opacity: !canSave ? 0.45 : p.pressed ? 0.75 : 1 }]}
                                >
                                    <Text style={styles.saveActionText}>{t('lmc.queue.saveRequeue')}</Text>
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
                return (
                    <View key={item.key} style={styles.row}>
                        {item.awaitingAgent || isBusy
                            ? <ActivityIndicator size={14} color={colors.placeholder} />
                            : isHeld
                                ? <Ionicons name="pause-circle" size={15} color={theme.dark ? '#FBBF24' : '#B45309'} />
                                : <Ionicons name={mail ? 'mail-unread-outline' : 'time-outline'} size={14} color={colors.placeholder} />}
                        <Text numberOfLines={1} style={styles.preview}>{mailLabel ?? item.preview}</Text>
                        {isHeld && (
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={t('lmc.queue.resumeQueue')}
                                disabled={isBusy}
                                onPress={() => void cancelEdit(item.key)}
                                hitSlop={4}
                                style={(p) => [styles.resumeAction, { opacity: isBusy ? 0.45 : p.pressed ? 0.65 : 1 }]}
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
                                disabled={item.awaitingAgent || Boolean(busyKey)}
                                onPress={() => void startEdit(item)}
                                hitSlop={4}
                                {...(Platform.OS === 'web' ? ({ title: t('lmc.queue.edit') } as any) : {})}
                                style={(p) => [
                                    styles.iconAction,
                                    { opacity: item.awaitingAgent || Boolean(busyKey) ? 0.38 : p.pressed ? 0.5 : 1 },
                                ]}
                            >
                                <Ionicons name="create-outline" size={15} color={theme.colors.textSecondary} />
                            </Pressable>
                        )}
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.queue.steer')}
                            disabled={item.awaitingAgent || isHeld}
                            accessibilityHint={props.steerState === 'disabled' ? t('lmc.queue.steerUnavailable') : undefined}
                            onPress={() => props.onSteer(item.key)}
                            hitSlop={4}
                            style={(p) => [styles.action, { opacity: item.awaitingAgent || isHeld || props.steerState === 'disabled' ? 0.38 : p.pressed ? 0.6 : 1 }]}
                        >
                            <Text style={styles.actionText}>{t('lmc.queue.steer')}</Text>
                        </Pressable>
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.queue.promote')}
                            disabled={item.awaitingAgent || isHeld}
                            onPress={() => props.onPromote(item.key)}
                            hitSlop={4}
                            style={(p) => [styles.action, { opacity: item.awaitingAgent || isHeld ? 0.38 : p.pressed ? 0.6 : 1 }]}
                        >
                            <Text style={styles.actionText}>{t('lmc.queue.promote')}</Text>
                        </Pressable>
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.queue.withdraw')}
                            disabled={item.awaitingAgent && !orphan}
                            onPress={() => handleWithdraw(item.key, orphan)}
                            hitSlop={4}
                            style={(p) => [styles.withdraw, { opacity: item.awaitingAgent && !orphan ? 0.38 : p.pressed ? 0.6 : 1 }]}
                        >
                            <Ionicons name="close" size={15} color={colors.tertiary} />
                        </Pressable>
                    </View>
                );
            })}
            {props.notice ? (
                <Pressable
                    accessibilityRole="alert"
                    accessibilityLabel={props.notice}
                    accessibilityLiveRegion="polite"
                    onPress={props.onDismissNotice}
                    style={(p) => [styles.notice, { opacity: p.pressed ? 0.7 : 1 }]}
                >
                    <Ionicons name="information-circle-outline" size={15} color={colors.tertiary} style={styles.noticeIcon} />
                    <Text style={styles.noticeText}>{props.notice}</Text>
                    <Ionicons name="close" size={13} color={colors.tertiary} style={styles.noticeIcon} />
                </Pressable>
            ) : null}
            {props.items.length === 0 ? null : <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('lmc.queue.modeSwitch')}
                onPress={toggleMode}
                hitSlop={4}
                style={(p) => [styles.footer, { opacity: p.pressed ? 0.6 : 1 }]}
            >
                <Text style={styles.modeText}>{props.mode === 'batch' ? t('lmc.queue.modeBatch') : t('lmc.queue.modeSequential')}</Text>
                <Ionicons name="chevron-down" size={12} color={colors.tertiary} />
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
    },
    preview: {
        flex: 1,
        minWidth: 0,
        fontSize: 13,
        lineHeight: 18,
        color: theme.colors.text,
        ...Typography.default(),
    },
    action: {
        paddingHorizontal: 9,
        paddingVertical: 4,
        borderRadius: 999,
        backgroundColor: theme.dark ? 'rgba(255,255,255,0.12)' : '#F0F0F0',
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
