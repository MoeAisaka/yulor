import { Typography } from '@/constants/Typography';
import { conversationFontSize, conversationLineHeight } from '@/constants/PersonalizationStyles';
import { Text } from '@/components/StyledText';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { ProviderIcon } from '@/components/ProviderIcon';
import * as React from 'react';
import { ActivityIndicator, Platform, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Ionicons } from '@expo/vector-icons';
import { parseEnvelope, type Envelope, type ReportStatus, type ReviewStatus } from '@/sync/orchestrationEnvelope';
import { parseMail } from '@/sync/orchestrationTasks';
import { useSession, useSessionMessages } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { isSessionArchived } from '@/sync/sessionArchive';
import { sessionAbort } from '@/sync/ops';
import { getSessionName } from '@/utils/sessionUtils';
import { engineKeyForSession } from '@/utils/lmc/deviceEngineGroups';
import {
    formatWorkerElapsed,
    formatWorkerLiveVoice,
    formatWorkerToolSummary,
    resolveWorkerDeskIdentity,
    sliceWorkerMessagesForTask,
} from './inlineWorkerActivity';
import { showToast } from './Toast';
import { lmcColors } from './lmcColors';
import { orchestrationTone } from './orchestrationTone';
import { isChineseLanguage, t } from '@/text';

/** Keys built at runtime (a field or state name) have no static parameter type. */
const tk = (key: string): string => (t as unknown as (k: string) => string)(key);

/**
 * Compact 1-line indicator for `spawn_worker` and `await_report` tool calls inside
 * a Hub conversation so orchestration plumbing stays quiet like a native timeline.
 */
export function WorkerPlumbingLine({
    kind,
    input,
    state,
    result,
}: {
    kind: 'spawn_worker' | 'await_report';
    input: Record<string, unknown> | null | undefined;
    state: 'running' | 'completed' | 'error';
    result?: unknown;
}) {
    const { theme } = useUnistyles();
    const isZh = isChineseLanguage();
    const rawResult = (() => {
        if (typeof result === 'string') return result;
        if (!result || typeof result !== 'object') return '';
        const obj = result as Record<string, unknown>;
        if (typeof obj.text === 'string') return obj.text;
        if (typeof obj.output === 'string') return obj.output;
        if (Array.isArray(obj.content)) {
            return obj.content
                .map((part) => (part && typeof part === 'object' && typeof (part as any).text === 'string' ? (part as any).text : ''))
                .filter(Boolean)
                .join('\n');
        }
        return '';
    })();

    if (kind === 'spawn_worker') {
        const duty = typeof input?.duty === 'string' ? input.duty.replace(/^【|】$/g, '').trim() : '';
        const model = typeof input?.model === 'string' ? input.model.trim() : '';
        const label = duty ? `【${duty}】` : (isZh ? '执行节点' : 'worker');
        const actionText = state === 'error'
            ? (isZh ? `未能准备 ${label}` : `Failed to prepare ${label}`)
            : rawResult.includes('Woke and reused archived')
                ? (isZh ? `⚡ 热唤醒复用 ${label}` : `⚡ Warm-resumed ${label}`)
                : rawResult.includes('Reusing live')
                    ? (isZh ? `⚡ 复用在线工位 ${label}` : `⚡ Reusing active desk ${label}`)
                    : rawResult.includes('wake-and-reuse')
                        ? (isZh ? `⚡ 正在跨机唤醒 ${label}` : `⚡ Waking remote desk ${label}`)
                        : state === 'running'
                            ? (isZh ? `✨ 正在准备工位 ${label}…` : `✨ Preparing desk ${label}…`)
                            : (isZh ? `✨ 新开工位 ${label}` : `✨ Opened desk ${label}`);
        return (
            <View style={styles.plumbingRow}>
                <Ionicons
                    name={state === 'error' ? 'alert-circle-outline' : 'return-down-forward-outline'}
                    size={13}
                    color={state === 'error' ? theme.colors.textDestructive : theme.colors.textSecondary}
                />
                <Text numberOfLines={1} style={[styles.plumbingText, { color: state === 'error' ? theme.colors.textDestructive : theme.colors.textSecondary }]}>
                    {actionText}{model ? ` · ${model}` : ''}
                </Text>
            </View>
        );
    }

    const taskId = typeof input?.id === 'string' ? input.id.trim() : '';
    const text = state === 'running'
        ? (isZh ? `等待工位回报${taskId ? ` · ${taskId}` : ''}…` : `Waiting for desk report${taskId ? ` · ${taskId}` : ''}…`)
        : (isZh ? `✓ 收到回报${taskId ? ` · ${taskId}` : ''}` : `✓ Report received${taskId ? ` · ${taskId}` : ''}`);
    return (
        <View style={styles.plumbingRow}>
            {state === 'running'
                ? <ActivityIndicator size={11} color={theme.colors.textSecondary} />
                : <Ionicons name="mail-open-outline" size={13} color={theme.colors.textSecondary} />}
            <Text numberOfLines={1} style={[styles.plumbingText, { color: theme.colors.textSecondary }]}>
                {text}
            </Text>
        </View>
    );
}

/**
 * Inline live read-only worker execution block rendered directly inside the
 * Hub's conversation stream (inspired by modern inline agent activity rows):
 *   - Collapsed by default: `[icon] 【duty】 工作了 30 秒 >` + tool summary + status pill
 *   - Expanded: real-time read-only Reasoning, tool calls, and live worker output
 *   - Lightweight Stop button while actively working; zero input box (single Hub指揮)
 */
export function InlineWorkerRunCard({
    envelope,
    workerId,
    hubSessionId,
    dispatchedAt,
}: {
    envelope: Extract<Envelope, { kind: 'task' }>;
    workerId: string | null;
    hubSessionId?: string;
    dispatchedAt?: number;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const isZh = isChineseLanguage();
    const hubSession = useSession(hubSessionId ?? '');
    const workerSession = useSession(workerId ?? '');
    const { messages: workerMessages } = useSessionMessages(workerId ?? '');

    const [expanded, setExpanded] = React.useState(false);
    const [showReasoning, setShowReasoning] = React.useState(false);
    const [showTools, setShowTools] = React.useState(false);
    const [showBrief, setShowBrief] = React.useState(false);
    const [stopping, setStopping] = React.useState(false);

    // Resolve cached worker metadata & board status from the Hub.
    const hubOrch = hubSession?.metadata?.orchestration;
    const binding = hubOrch?.role === 'hub' && workerId
        ? hubOrch.workers.find((w) => w.sessionId === workerId)
        : undefined;
    const boardEntry = hubOrch?.role === 'hub'
        ? (hubOrch.board ?? []).find((e) => e.id === envelope.id)
        : undefined;

    const effectiveDispatchAt = dispatchedAt ?? boardEntry?.firstAt ?? 0;
    const nextDispatchAt = React.useMemo(() => {
        if (hubOrch?.role !== 'hub' || !workerId || !effectiveDispatchAt) return undefined;
        const later = (hubOrch.board ?? [])
            .filter((e) => e.counterpart === workerId && e.id !== envelope.id && e.firstAt > effectiveDispatchAt)
            .sort((a, b) => a.firstAt - b.firstAt)[0];
        return later?.firstAt;
    }, [effectiveDispatchAt, envelope.id, hubOrch, workerId]);

    const activity = React.useMemo(
        () => sliceWorkerMessagesForTask(workerMessages, effectiveDispatchAt, nextDispatchAt),
        [effectiveDispatchAt, nextDispatchAt, workerMessages],
    );

    const isArchived = workerSession ? (isSessionArchived(workerSession) || !workerSession.active) : (boardEntry ? boardEntry.state === 'accepted' : false);
    const isWorking = !isArchived && (boardEntry?.state === 'dispatched' || Boolean(workerSession?.thinking));

    // Hydrate worker messages when expanded (or while running so live summary stays fresh).
    React.useEffect(() => {
        if (!workerId) return;
        if (expanded || isWorking) {
            sync.prefetchSessionMessages(workerId);
        }
    }, [expanded, isWorking, workerId]);

    // Tick elapsed duration every second only while actively working.
    const [now, setNow] = React.useState(() => Date.now());
    React.useEffect(() => {
        if (!isWorking) return;
        setNow(Date.now());
        const id = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(id);
    }, [isWorking]);

    const workerLabel = workerSession
        ? getSessionName(workerSession)
        : (binding?.title || (binding?.duty ? `【${binding.duty}】` : (workerId ? workerId.slice(0, 8) : (isZh ? '执行节点' : 'Worker'))));
    const rawEngine = workerSession ? engineKeyForSession(workerSession) : (binding?.agent ?? 'other');
    const engine = rawEngine === 'claude' || rawEngine === 'codex' || rawEngine === 'agy' ? rawEngine : null;
    const modelLabel = (() => {
        const fromRun = envelope.fields.run?.match(/model=([^\s·]+)/)?.[1];
        const m = fromRun || workerSession?.metadata?.modelMode || binding?.model || '';
        return m && m !== 'default' ? m : '';
    })();

    const startMs = activity.firstActivityAt ?? effectiveDispatchAt;
    const endMs = isWorking
        ? now
        : (activity.lastActivityAt ?? boardEntry?.updatedAt ?? startMs);
    const elapsedMs = startMs > 0 ? Math.max(0, endMs - startMs) : 0;
    const elapsedText = isWorking
        ? (isZh ? `工作中 ${formatWorkerElapsed(elapsedMs, true)}` : `Working ${formatWorkerElapsed(elapsedMs, false)}`)
        : (isZh ? `工作了 ${formatWorkerElapsed(elapsedMs, true)}` : `Worked ${formatWorkerElapsed(elapsedMs, false)}`);

    const goalPreview = (envelope.fields.goal ?? '').trim().split('\n')[0] ?? '';
    const identity = React.useMemo(
        () => resolveWorkerDeskIdentity(workerLabel, binding?.duty, theme.dark),
        [binding?.duty, theme.dark, workerLabel],
    );
    const liveVoice = React.useMemo(
        () => formatWorkerLiveVoice({
            activity,
            isWorking,
            isArchived,
            boardState: boardEntry?.state,
            goalPreview,
            isZh,
        }),
        [activity, boardEntry?.state, goalPreview, isArchived, isWorking, isZh],
    );

    const toolSummaryText = formatWorkerToolSummary(activity.toolCounts, isZh);

    type DeskStatusKind = 'working' | 'accepted' | 'archived' | 'done' | 'rework' | 'blocked' | 'failed' | 'dispatched';
    const statusMeta: { kind: DeskStatusKind; label: string; bg: string; fg: string } = (() => {
        if (isWorking) {
            return {
                kind: 'working',
                label: isZh ? '工作中' : 'Working',
                bg: identity.accentSoft,
                fg: identity.accent,
            };
        }
        if (boardEntry?.state === 'blocked') {
            const tone = orchestrationTone('blocked', theme);
            return { kind: 'blocked', label: tk('lmc.orchestration.state.blocked'), bg: tone.bg, fg: tone.fg };
        }
        if (boardEntry?.state === 'failed') {
            const tone = orchestrationTone('failed', theme);
            return { kind: 'failed', label: tk('lmc.orchestration.state.failed'), bg: tone.bg, fg: tone.fg };
        }
        if (boardEntry?.state === 'rejected') {
            const tone = orchestrationTone('rejected', theme);
            return { kind: 'rework', label: isZh ? '需返工' : 'Rework', bg: tone.bg, fg: tone.fg };
        }
        if (boardEntry?.state === 'accepted') {
            const tone = orchestrationTone('accepted', theme);
            return { kind: 'accepted', label: isZh ? '已验收' : 'Accepted', bg: tone.bg, fg: tone.fg };
        }
        if (isArchived && boardEntry?.state === 'done') {
            return {
                kind: 'archived',
                label: isZh ? '已归档' : 'Archived',
                bg: theme.dark ? 'rgba(255,255,255,0.07)' : 'rgba(15,23,42,0.06)',
                fg: theme.colors.textSecondary,
            };
        }
        if (boardEntry?.state === 'done') {
            const tone = orchestrationTone('done', theme);
            return { kind: 'done', label: isZh ? '待验收' : 'Reported', bg: tone.bg, fg: tone.fg };
        }
        if (isArchived) {
            return {
                kind: 'archived',
                label: isZh ? '已归档' : 'Archived',
                bg: theme.dark ? 'rgba(255,255,255,0.07)' : 'rgba(15,23,42,0.06)',
                fg: theme.colors.textSecondary,
            };
        }
        return {
            kind: 'dispatched',
            label: isZh ? '已派发' : 'Dispatched',
            bg: theme.dark ? 'rgba(255,255,255,0.07)' : 'rgba(15,23,42,0.06)',
            fg: theme.colors.textSecondary,
        };
    })();

    const staticAvatarBorder = (() => {
        if (statusMeta.kind === 'accepted') return theme.dark ? '#34D399' : '#1D8A4D';
        if (statusMeta.kind === 'failed' || statusMeta.kind === 'rework') return theme.colors.status.error;
        if (statusMeta.kind === 'blocked') return colors.attention;
        if (statusMeta.kind === 'archived') return theme.colors.divider;
        return identity.accentBorder;
    })();

    const cardBorderColor = (() => {
        if (isWorking) return identity.accentBorder;
        if (statusMeta.kind === 'blocked') return theme.dark ? 'rgba(232,89,12,0.38)' : 'rgba(232,89,12,0.28)';
        if (statusMeta.kind === 'failed' || statusMeta.kind === 'rework') return theme.dark ? 'rgba(248,113,113,0.38)' : 'rgba(220,38,38,0.26)';
        return theme.colors.divider;
    })();

    const handleStop = async (e: any) => {
        e?.stopPropagation?.();
        if (!workerId || stopping) return;
        setStopping(true);
        try {
            await sessionAbort(workerId);
            showToast(isZh ? '已向执行节点发送停止指令' : 'Stop signal sent to worker', 'info');
        } catch {
            showToast(isZh ? '发送停止指令失败' : 'Failed to stop worker', 'error');
        } finally {
            setStopping(false);
        }
    };

    const showFootGoal = !toolSummaryText && !!goalPreview && goalPreview !== liveVoice;

    return (
        <View
            {...{ dataSet: { lmcMail: 'task', lmcInlineWorker: workerId ?? 'unknown' } }}
            style={styles.inlineWrap}
        >
            {/* Line 1: compact handoff cue */}
            <View style={styles.handoffCue}>
                <Ionicons name="return-down-forward-outline" size={13} color={theme.colors.textSecondary} />
                <Text numberOfLines={1} style={[styles.handoffText, { color: theme.colors.textSecondary }]}>
                    {isZh ? `派发给 ${workerLabel}` : `Dispatched to ${workerLabel}`}
                    {modelLabel ? ` · ${modelLabel}` : ''}
                    {envelope.attempt > 1 ? ` · ${t('lmc.orchestration.attempt', { n: envelope.attempt })}` : ''}
                </Text>
            </View>

            {/* Line 2: Living Desk collapsible live worker card */}
            <View
                style={[
                    styles.inlineCard,
                    {
                        backgroundColor: theme.colors.surface,
                        borderColor: cardBorderColor,
                        opacity: statusMeta.kind === 'archived' && !expanded ? 0.86 : isArchived && !expanded ? 0.94 : 1,
                    },
                ]}
            >
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={isZh ? `${workerLabel}，${statusMeta.label}` : `${workerLabel}, ${statusMeta.label}`}
                    accessibilityState={{ expanded }}
                    aria-expanded={expanded}
                    onPress={() => setExpanded((v) => !v)}
                    style={({ pressed }) => [styles.deskHead, pressed && { opacity: 0.82 }]}
                >
                    {/* Left 38x38 avatar cluster (stationary orbital frame + solid inner plate + corner engine badge) */}
                    <View style={styles.avatarCluster}>
                        {isWorking ? (
                            <View
                                {...(Platform.OS === 'web' ? ({ dataSet: { lmcWorkerOrbitFrame: 'true' } } as any) : {})}
                                style={[styles.orbitFrame, { backgroundColor: identity.accentBorder }]}
                            >
                                {Platform.OS === 'web' && (
                                    <View
                                        pointerEvents="none"
                                        {...({ dataSet: { lmcWorkerOrbitBeam: 'true' } } as any)}
                                        style={[
                                            styles.orbitBeam,
                                            {
                                                backgroundImage: `conic-gradient(from 0deg, transparent 0deg, transparent 210deg, ${identity.accentBorder} 275deg, ${identity.accent} 336deg, #38BDF8 354deg, transparent 360deg)`,
                                            } as any,
                                        ]}
                                    />
                                )}
                                <View style={[styles.orbitInnerPlate, { backgroundColor: theme.colors.surface }]}>
                                    <View style={[styles.orbitInnerTint, { backgroundColor: identity.accentSoft }]}>
                                        <Text style={[styles.monogramText, { color: identity.accent }]}>
                                            {identity.monogram}
                                        </Text>
                                    </View>
                                </View>
                            </View>
                        ) : (
                            <View
                                style={[
                                    styles.staticAvatarFrame,
                                    {
                                        backgroundColor: theme.colors.surface,
                                        borderColor: staticAvatarBorder,
                                    },
                                ]}
                            >
                                <View
                                    style={[
                                        styles.staticAvatarTint,
                                        {
                                            backgroundColor: statusMeta.kind === 'archived'
                                                ? (theme.dark ? 'rgba(255,255,255,0.04)' : 'rgba(15,23,42,0.04)')
                                                : identity.accentSoft,
                                        },
                                    ]}
                                >
                                    <Text
                                        style={[
                                            styles.monogramText,
                                            { color: statusMeta.kind === 'archived' ? theme.colors.textSecondary : identity.accent },
                                        ]}
                                    >
                                        {identity.monogram}
                                    </Text>
                                </View>
                            </View>
                        )}

                        <View
                            style={[
                                styles.engineCornerBadge,
                                {
                                    backgroundColor: theme.colors.surface,
                                    borderColor: theme.colors.divider,
                                },
                            ]}
                        >
                            {engine
                                ? <ProviderIcon kind={engine} size={10} />
                                : <Ionicons name="hardware-chip-outline" size={10} color={theme.colors.textSecondary} />}
                        </View>
                    </View>

                    {/* Right content column */}
                    <View style={styles.deskContent}>
                        {/* Row 1: worker name + compact model + status pill + stop + chevron */}
                        <View style={styles.deskTopRow}>
                            <View style={styles.deskTitleGroup}>
                                <Text numberOfLines={1} style={[styles.workerNameText, { color: theme.colors.text }]}>
                                    {workerLabel}
                                </Text>
                                {!!modelLabel && (
                                    <Text numberOfLines={1} style={[styles.modelTagText, { color: theme.colors.textSecondary }]}>
                                        {modelLabel}
                                    </Text>
                                )}
                            </View>
                            <View style={styles.inlineHeadRight}>
                                <View
                                    {...(Platform.OS === 'web' && statusMeta.kind === 'accepted'
                                        ? ({ dataSet: { lmcWorkerStamp: 'true' } } as any)
                                        : {})}
                                    style={[styles.statusPill, { backgroundColor: statusMeta.bg }]}
                                >
                                    {statusMeta.kind === 'working' && (
                                        <View
                                            {...(Platform.OS === 'web' ? ({ dataSet: { lmcDotPulse: 'true' } } as any) : {})}
                                            style={[styles.workingDot, { backgroundColor: statusMeta.fg }]}
                                        />
                                    )}
                                    {statusMeta.kind === 'accepted' && (
                                        <Ionicons name="checkmark-circle" size={12} color={statusMeta.fg} />
                                    )}
                                    {statusMeta.kind === 'archived' && (
                                        <Ionicons name="moon-outline" size={11} color={statusMeta.fg} />
                                    )}
                                    {statusMeta.kind === 'rework' && (
                                        <Ionicons name="refresh-outline" size={11} color={statusMeta.fg} />
                                    )}
                                    {(statusMeta.kind === 'blocked' || statusMeta.kind === 'failed') && (
                                        <Ionicons name="alert-circle-outline" size={12} color={statusMeta.fg} />
                                    )}
                                    <Text style={[styles.pillText, { color: statusMeta.fg }]}>{statusMeta.label}</Text>
                                </View>
                                {isWorking && workerId && (
                                    <Pressable
                                        accessibilityRole="button"
                                        accessibilityLabel={isZh ? '停止执行节点' : 'Stop worker'}
                                        disabled={stopping}
                                        onPress={handleStop}
                                        style={({ pressed }) => [
                                            styles.stopBtn,
                                            {
                                                borderColor: theme.dark ? 'rgba(248,113,113,0.42)' : 'rgba(220,38,38,0.28)',
                                                backgroundColor: theme.dark ? 'rgba(239,68,68,0.14)' : 'rgba(239,68,68,0.06)',
                                                opacity: stopping ? 0.45 : pressed ? 0.7 : 1,
                                            },
                                        ]}
                                    >
                                        <Ionicons name="stop-circle-outline" size={12} color={theme.colors.textDestructive} />
                                        <Text style={[styles.stopBtnText, { color: theme.colors.textDestructive }]}>
                                            {isZh ? '停止' : 'Stop'}
                                        </Text>
                                    </Pressable>
                                )}
                                <Ionicons
                                    name={expanded ? 'chevron-down' : 'chevron-forward'}
                                    size={14}
                                    color={theme.colors.textSecondary}
                                />
                            </View>
                        </View>

                        {/* Row 2: always-visible live status voice */}
                        <Text
                            numberOfLines={expanded ? 1 : 2}
                            {...(Platform.OS === 'web' && isWorking ? ({ dataSet: { lmcWorkerShimmer: 'true' } } as any) : {})}
                            style={[
                                styles.liveVoiceText,
                                { color: isWorking ? theme.colors.text : theme.colors.textSecondary },
                            ]}
                        >
                            {liveVoice}
                        </Text>

                        {/* Row 3: compact foot row (elapsed duration + tool summary or goal preview) */}
                        <View style={styles.deskFootRow}>
                            <View style={styles.footItem}>
                                <Ionicons name="time-outline" size={11} color={theme.colors.textSecondary} />
                                <Text numberOfLines={1} style={[styles.elapsedText, { color: theme.colors.textSecondary }]}>
                                    {elapsedText}
                                </Text>
                            </View>
                            {toolSummaryText ? (
                                <>
                                    <Text style={[styles.footSep, { color: theme.colors.textSecondary }]}>·</Text>
                                    <View style={styles.footSummaryItem}>
                                        <Ionicons name="construct-outline" size={11} color={theme.colors.textSecondary} />
                                        <Text numberOfLines={1} style={[styles.summaryText, { color: theme.colors.textSecondary }]}>
                                            {toolSummaryText}
                                        </Text>
                                    </View>
                                </>
                            ) : showFootGoal ? (
                                <>
                                    <Text style={[styles.footSep, { color: theme.colors.textSecondary }]}>·</Text>
                                    <Text numberOfLines={1} style={[styles.footGoalText, { color: theme.colors.textSecondary }]}>
                                        {goalPreview}
                                    </Text>
                                </>
                            ) : null}
                        </View>
                    </View>
                </Pressable>

                {/* Expanded live read-only worker stream (no input box!) */}
                {expanded && (
                    <View style={[styles.expandedBody, { borderTopColor: theme.colors.divider }]}>
                        {/* Task brief toggle */}
                        {!!goalPreview && (
                            <View style={styles.subBlock}>
                                <Pressable
                                    accessibilityRole="button"
                                    onPress={() => setShowBrief((v) => !v)}
                                    style={styles.subToggle}
                                >
                                    <Ionicons name="document-text-outline" size={13} color={theme.colors.textSecondary} />
                                    <Text numberOfLines={1} style={[styles.subToggleText, { color: theme.colors.textSecondary }]}>
                                        {isZh ? `任务：${goalPreview}` : `Goal: ${goalPreview}`}
                                    </Text>
                                    <Ionicons name={showBrief ? 'chevron-down' : 'chevron-forward'} size={12} color={theme.colors.textSecondary} />
                                </Pressable>
                                {showBrief && (
                                    <View style={[styles.subBox, { backgroundColor: theme.colors.groupped.background, borderColor: theme.colors.divider }]}>
                                        {envelope.fields.goal && <MarkdownView markdown={envelope.fields.goal} sessionId={hubSessionId} />}
                                        {envelope.fields.scope && (
                                            <Text selectable style={[styles.monoDetail, { color: theme.colors.textSecondary }]}>
                                                {`${isZh ? '范围' : 'Scope'}: ${envelope.fields.scope}`}
                                            </Text>
                                        )}
                                    </View>
                                )}
                            </View>
                        )}

                        {/* Reasoning toggle (matching "🧠 Reasoning >") */}
                        {activity.reasoning.length > 0 && (
                            <View style={styles.subBlock}>
                                <Pressable
                                    accessibilityRole="button"
                                    onPress={() => setShowReasoning((v) => !v)}
                                    style={styles.subToggle}
                                >
                                    <Ionicons name="bulb-outline" size={13} color={theme.colors.textSecondary} />
                                    <Text style={[styles.subToggleText, { color: theme.colors.textSecondary }]}>
                                        {isZh ? `思考过程 (${activity.reasoning.length})` : `Reasoning (${activity.reasoning.length})`}
                                    </Text>
                                    <Ionicons name={showReasoning ? 'chevron-down' : 'chevron-forward'} size={12} color={theme.colors.textSecondary} />
                                </Pressable>
                                {showReasoning && (
                                    <View style={[styles.subBox, { backgroundColor: theme.colors.groupped.background, borderColor: theme.colors.divider }]}>
                                        {activity.reasoning.map((item) => (
                                            <Text key={item.id} selectable style={[styles.reasoningText, { color: theme.colors.textSecondary }]}>
                                                {item.text}
                                            </Text>
                                        ))}
                                    </View>
                                )}
                            </View>
                        )}

                        {/* Tool summary toggle (matching "🔧 已使用 X 个工具、已编辑 Y 个文件并已运行 Z 条命令 >") */}
                        {toolSummaryText && (
                            <View style={styles.subBlock}>
                                <Pressable
                                    accessibilityRole="button"
                                    onPress={() => setShowTools((v) => !v)}
                                    style={styles.subToggle}
                                >
                                    <Ionicons name="construct-outline" size={13} color={theme.colors.textSecondary} />
                                    <Text numberOfLines={1} style={[styles.subToggleText, { color: theme.colors.textSecondary }]}>
                                        {toolSummaryText}
                                    </Text>
                                    <Ionicons name={showTools ? 'chevron-down' : 'chevron-forward'} size={12} color={theme.colors.textSecondary} />
                                </Pressable>
                                {showTools && (
                                    <View style={[styles.subBox, { backgroundColor: theme.colors.groupped.background, borderColor: theme.colors.divider }]}>
                                        {activity.tools.map((tool) => (
                                            <View key={tool.id} style={styles.toolItemRow}>
                                                <Ionicons
                                                    name={tool.state === 'error' ? 'close-circle-outline' : tool.state === 'running' ? 'ellipse-outline' : 'checkmark-circle-outline'}
                                                    size={12}
                                                    color={tool.state === 'error' ? theme.colors.textDestructive : tool.state === 'running' ? colors.brandInk : theme.colors.textSecondary}
                                                />
                                                <Text numberOfLines={1} style={[styles.toolItemName, { color: theme.colors.text }]}>
                                                    {tool.name}
                                                </Text>
                                                {!!tool.detail && (
                                                    <Text numberOfLines={1} style={[styles.toolItemDetail, { color: theme.colors.textSecondary }]}>
                                                        {tool.detail}
                                                    </Text>
                                                )}
                                            </View>
                                        ))}
                                    </View>
                                )}
                            </View>
                        )}

                        {/* Live read-only worker replies */}
                        {activity.replies.length > 0 ? (
                            <View style={styles.repliesWrap}>
                                {activity.replies.map((reply) => (
                                    <MarkdownView key={reply.id} markdown={reply.text} sessionId={workerId ?? hubSessionId} />
                                ))}
                            </View>
                        ) : isWorking ? (
                            <View style={styles.loadingRow}>
                                <ActivityIndicator size="small" color={colors.brandInk} />
                                <Text style={[styles.summaryText, { color: theme.colors.textSecondary }]}>
                                    {isZh ? '执行节点正在实时处理任务…' : 'Worker is processing this task live…'}
                                </Text>
                            </View>
                        ) : (
                            <Text style={[styles.summaryText, { color: theme.colors.textSecondary }]}>
                                {isZh ? '暂无更多过程输出（展开上方任务摘要或查看下方节点回报）。' : 'No additional transcript output captured in this window.'}
                            </Text>
                        )}
                    </View>
                )}
            </View>
        </View>
    );
}

/**
 * How a hub and its workers see each other in the transcript.
 *
 * Incoming reports & hub verdicts now collapse to compact 1-line milestones by
 * default so the main Hub thread stays clean and readable.
 */
export function MailBlock({ text, sessionId }: { text: string; sessionId?: string }) {
    const { theme } = useUnistyles();
    const mail = React.useMemo(() => parseMail(text), [text]);
    if (!mail) return null;
    const envelope = parseEnvelope(mail.body);
    if (envelope) {
        return <EnvelopeCard envelope={envelope} direction="in" counterpartId={mail.senderId} counterpartLabel={mail.who} sessionId={sessionId} />;
    }
    const label = mail.relation === 'hub' ? t('lmc.orchestration.fromHub') : mail.relation === 'worker' ? t('lmc.orchestration.fromWorker') : t('lmc.orchestration.mailFrom', { who: mail.who });
    return (
        <View {...{ dataSet: { lmcMail: 'message' } }} style={[styles.card, { backgroundColor: theme.colors.surface, borderColor: theme.colors.divider }]}>
            <View style={styles.head}>
                <Ionicons name="mail-outline" size={13} color={theme.colors.textSecondary} />
                <Text style={[styles.headText, { color: theme.colors.textSecondary }]} numberOfLines={1}>{label}{mail.relation !== 'other' ? ` · ${mail.who}` : ''}</Text>
            </View>
            <View {...{ dataSet: { lmcMailSection: 'body' } }} style={styles.section}>
                <MarkdownView markdown={mail.body} sessionId={sessionId} />
            </View>
        </View>
    );
}

export function EnvelopeCard({ envelope, direction, counterpartId, counterpartLabel, sessionId, createdAt }: {
    envelope: Envelope;
    /** `in`: this session received it. `out`: this session sent it. */
    direction: 'in' | 'out';
    counterpartId: string | null;
    counterpartLabel?: string | null;
    sessionId?: string;
    createdAt?: number;
}) {
    // Outgoing task dispatched by a Hub renders as the inline live worker card!
    if (envelope.kind === 'task' && direction === 'out') {
        return (
            <InlineWorkerRunCard
                envelope={envelope}
                workerId={counterpartId}
                hubSessionId={sessionId}
                dispatchedAt={createdAt}
            />
        );
    }

    return (
        <CompactEnvelopeCard
            envelope={envelope}
            direction={direction}
            counterpartLabel={counterpartLabel}
            sessionId={sessionId}
        />
    );
}

function CompactEnvelopeCard({
    envelope,
    direction,
    counterpartLabel,
    sessionId,
}: {
    envelope: Envelope;
    direction: 'in' | 'out';
    counterpartLabel?: string | null;
    sessionId?: string;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [expanded, setExpanded] = React.useState(envelope.kind === 'task');
    const [showEvidence, setShowEvidence] = React.useState(false);

    const isTask = envelope.kind === 'task';
    const isReview = envelope.kind === 'review';
    const arrow = isTask ? '↓' : isReview ? (envelope.status === 'accepted' ? '✓' : '↩') : '↑';
    const accent = isTask ? colors.brand : isReview ? orchestrationTone(envelope.status, theme).fg : theme.colors.textSecondary;
    const kind = isTask ? t('lmc.orchestration.task') : isReview ? t('lmc.orchestration.review') : t('lmc.orchestration.report');
    const status: ReportStatus | ReviewStatus | null = envelope.kind === 'report' || envelope.kind === 'review' ? envelope.status : null;
    const pill = status ? orchestrationTone(status, theme) : null;
    const fields = Object.entries(envelope.fields).filter(([name, value]) => !!value?.trim() && name !== 'evidence') as [string, string][];
    const evidence = envelope.kind === 'report' ? envelope.fields.evidence?.trim() : undefined;
    const attemptLabel = envelope.attempt > 0 ? ` · ${t('lmc.orchestration.attempt', { n: envelope.attempt })}` : '';
    const rawPreview = envelope.kind === 'task'
        ? envelope.fields.goal
        : envelope.kind === 'report'
            ? envelope.fields.summary
            : (envelope.fields.summary ?? envelope.fields.reasons);
    const previewText = (rawPreview ?? '').trim().split('\n')[0] ?? '';

    return (
        <View {...{ dataSet: { lmcMail: envelope.kind } }} style={[styles.compactCard, { backgroundColor: theme.colors.surface, borderColor: theme.colors.divider }]}>
            <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded }}
                aria-expanded={expanded}
                onPress={() => setExpanded((v) => !v)}
                style={({ pressed }) => [styles.compactHead, pressed && { opacity: 0.78 }]}
            >
                <View style={styles.compactHeadLeft}>
                    <Text numberOfLines={1} style={[styles.headText, { color: accent }]}>
                        {arrow} {kind}{attemptLabel}
                    </Text>
                    <Text numberOfLines={1} style={[styles.identity, { color: theme.colors.textSecondary }]}>
                        {envelope.id}{counterpartLabel && direction === 'in' ? ` · ${counterpartLabel}` : ''}
                    </Text>
                </View>
                <View style={styles.inlineHeadRight}>
                    {status && pill && (
                        <View style={[styles.pill, { backgroundColor: pill.bg }]}>
                            <Text style={[styles.pillText, { color: pill.fg }]}>{tk(`lmc.orchestration.state.${status}`)}</Text>
                        </View>
                    )}
                    <Ionicons name={expanded ? 'chevron-down' : 'chevron-forward'} size={14} color={theme.colors.textSecondary} />
                </View>
            </Pressable>

            {!expanded && !!previewText && (
                <Pressable onPress={() => setExpanded(true)} style={styles.collapsedPreview}>
                    <Text numberOfLines={1} style={[styles.summaryText, { color: theme.colors.textSecondary }]}>
                        {previewText}
                    </Text>
                </Pressable>
            )}

            {expanded && (
                <View style={[styles.compactBody, { borderTopColor: theme.colors.divider }]}>
                    <View style={styles.fields}>
                        {fields.map(([name, value]) => {
                            const metadata = ['stage', 'run', 'cost', 'model'].includes(name) && value.length < 160 && !value.includes('\n');
                            return (
                                <View key={name} {...{ dataSet: { lmcMailSection: name } }} style={metadata ? styles.metadataRow : styles.section}>
                                    <Text style={[styles.fieldName, metadata && styles.metadataName, { color: theme.colors.textSecondary }]}>{tk(`lmc.orchestration.field.${name}`)}</Text>
                                    {metadata
                                        ? <Text selectable style={[styles.fieldValue, { color: theme.colors.text }]}>{value}</Text>
                                        : <MarkdownView markdown={value} sessionId={sessionId} />}
                                </View>
                            );
                        })}
                    </View>
                    {evidence && (
                        <View style={styles.evidence}>
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={showEvidence ? t('lmc.orchestration.hideEvidence') : t('lmc.orchestration.showEvidence')}
                                accessibilityState={{ expanded: showEvidence }}
                                aria-expanded={showEvidence}
                                onPress={() => setShowEvidence((v) => !v)}
                                style={[{ borderRadius: 8 }, styles.evidenceToggle]}
                            >
                                <Ionicons accessible={false} name={showEvidence ? 'chevron-down' : 'chevron-forward'} size={12} color={theme.colors.textSecondary} />
                                <Text style={[styles.evidenceLabel, { color: theme.colors.textSecondary }]}>{showEvidence ? t('lmc.orchestration.hideEvidence') : t('lmc.orchestration.showEvidence')}</Text>
                            </Pressable>
                            {showEvidence && (
                                <View style={[styles.evidenceBox, { backgroundColor: theme.colors.groupped.background, borderColor: theme.colors.divider }]}>
                                    <Text selectable style={[styles.evidenceText, { color: theme.colors.textSecondary }]}>{evidence}</Text>
                                </View>
                            )}
                        </View>
                    )}
                </View>
            )}
        </View>
    );
}

const styles = StyleSheet.create(() => ({
    plumbingRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        marginHorizontal: 18,
        marginVertical: 3,
    },
    plumbingText: {
        fontSize: 12,
        lineHeight: 17,
        flexShrink: 1,
        ...Typography.default(),
    },
    inlineWrap: {
        marginHorizontal: 16,
        marginVertical: 6,
        gap: 4,
        minWidth: 0,
    },
    handoffCue: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        paddingHorizontal: 4,
    },
    handoffText: {
        fontSize: 12,
        lineHeight: 16,
        flexShrink: 1,
        ...Typography.default(),
    },
    inlineCard: {
        borderRadius: 14,
        borderWidth: StyleSheet.hairlineWidth,
        overflow: 'hidden',
        minWidth: 0,
    },
    deskHead: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 11,
        paddingHorizontal: 12,
        paddingVertical: 11,
    },
    avatarCluster: {
        width: 38,
        height: 38,
        position: 'relative',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        marginTop: 1,
    },
    orbitFrame: {
        width: 38,
        height: 38,
        borderRadius: 13,
        padding: 2,
        overflow: 'hidden',
        position: 'relative',
        alignItems: 'center',
        justifyContent: 'center',
    },
    orbitBeam: {
        position: 'absolute',
        top: '50%',
        left: '50%',
        width: 76,
        height: 76,
        borderRadius: 38,
    },
    orbitInnerPlate: {
        width: 34,
        height: 34,
        borderRadius: 11,
        overflow: 'hidden',
        zIndex: 1,
    },
    orbitInnerTint: {
        width: 34,
        height: 34,
        borderRadius: 11,
        alignItems: 'center',
        justifyContent: 'center',
    },
    staticAvatarFrame: {
        width: 36,
        height: 36,
        borderRadius: 11,
        borderWidth: 1.5,
        overflow: 'hidden',
    },
    staticAvatarTint: {
        flex: 1,
        width: '100%',
        alignItems: 'center',
        justifyContent: 'center',
    },
    monogramText: {
        fontSize: 15,
        lineHeight: 19,
        ...Typography.default('semiBold'),
    },
    engineCornerBadge: {
        position: 'absolute',
        right: -3,
        bottom: -3,
        width: 16,
        height: 16,
        borderRadius: 8,
        borderWidth: 1.5,
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 3,
    },
    deskContent: {
        flex: 1,
        minWidth: 0,
        gap: 4,
    },
    deskTopRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        minWidth: 0,
    },
    deskTitleGroup: {
        flexDirection: 'row',
        alignItems: 'baseline',
        gap: 6,
        flex: 1,
        minWidth: 0,
    },
    inlineHeadRight: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        flexShrink: 0,
    },
    workerNameText: {
        fontSize: 13.5,
        lineHeight: 18,
        flexShrink: 1,
        ...Typography.default('semiBold'),
    },
    modelTagText: {
        fontSize: 11.5,
        lineHeight: 16,
        flexShrink: 2,
        maxWidth: 120,
        opacity: 0.78,
        ...Typography.default(),
    },
    statusPill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: 999,
    },
    workingDot: {
        width: 6,
        height: 6,
        borderRadius: 3,
    },
    liveVoiceText: {
        fontSize: 12.5,
        lineHeight: 17.5,
        ...Typography.default(),
    },
    deskFootRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        minWidth: 0,
        marginTop: 1,
    },
    footItem: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        flexShrink: 0,
    },
    footSummaryItem: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        flex: 1,
        minWidth: 0,
    },
    footSep: {
        fontSize: 11,
        lineHeight: 15,
        opacity: 0.6,
        flexShrink: 0,
    },
    footGoalText: {
        fontSize: 11.5,
        lineHeight: 16,
        flex: 1,
        minWidth: 0,
        ...Typography.default(),
    },
    elapsedText: {
        fontSize: 11.5,
        lineHeight: 16,
        flexShrink: 0,
        ...Typography.default(),
    },
    collapsedPreview: {
        paddingHorizontal: 12,
        paddingBottom: 9,
        paddingTop: 0,
    },
    summaryText: {
        fontSize: 11.5,
        lineHeight: 16,
        flexShrink: 1,
        ...Typography.default(),
    },
    expandedBody: {
        borderTopWidth: StyleSheet.hairlineWidth,
        paddingHorizontal: 12,
        paddingVertical: 10,
        gap: 10,
    },
    subBlock: {
        gap: 6,
    },
    subToggle: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingVertical: 2,
    },
    subToggleText: {
        fontSize: 12.5,
        lineHeight: 18,
        flexShrink: 1,
        ...Typography.default(),
    },
    subBox: {
        borderRadius: 10,
        borderWidth: StyleSheet.hairlineWidth,
        paddingHorizontal: 10,
        paddingVertical: 8,
        gap: 6,
    },
    reasoningText: {
        fontSize: 12.5,
        lineHeight: 18,
        ...Typography.default(),
    },
    monoDetail: {
        fontSize: 12,
        lineHeight: 17,
        ...Typography.mono(),
    },
    toolItemRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
    },
    toolItemName: {
        fontSize: 12,
        lineHeight: 17,
        ...Typography.mono('semiBold'),
        flexShrink: 0,
    },
    toolItemDetail: {
        fontSize: 12,
        lineHeight: 17,
        flex: 1,
        minWidth: 0,
        ...Typography.mono(),
    },
    repliesWrap: {
        gap: 8,
        paddingTop: 2,
    },
    loadingRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingVertical: 4,
    },
    stopBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 3,
        paddingHorizontal: 7,
        paddingVertical: 3,
        borderRadius: 7,
        borderWidth: 1,
    },
    stopBtnText: {
        fontSize: 11.5,
        lineHeight: 15,
        ...Typography.default('semiBold'),
    },
    compactCard: {
        marginHorizontal: 16,
        marginVertical: 5,
        borderRadius: 12,
        borderWidth: StyleSheet.hairlineWidth,
        overflow: 'hidden',
        minWidth: 0,
    },
    compactHead: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: 9,
    },
    compactHeadLeft: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        flex: 1,
        minWidth: 0,
    },
    compactBody: {
        borderTopWidth: StyleSheet.hairlineWidth,
        paddingHorizontal: 12,
        paddingVertical: 10,
        gap: 12,
    },
    card: { marginHorizontal: 16, marginVertical: 8, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, padding: 14, gap: 12, minWidth: 0 },
    head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    headText: { fontSize: 12.5, lineHeight: 18, fontWeight: '600', flexShrink: 0 },
    identity: { fontSize: 12, lineHeight: 18, flexShrink: 1 },
    fields: { gap: 14 },
    section: { minWidth: 0, gap: 6 },
    metadataRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
    metadataName: { width: 44, lineHeight: conversationLineHeight(21) },
    fieldName: { fontSize: conversationFontSize(12), lineHeight: conversationLineHeight(18), fontWeight: '600' },
    fieldValue: { flex: 1, minWidth: 0, fontSize: conversationFontSize(14), lineHeight: conversationLineHeight(21) },
    pill: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 999 },
    pillText: { fontSize: 11, lineHeight: 16, fontWeight: '600' },
    evidence: { gap: 6 },
    evidenceToggle: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36, paddingHorizontal: 8, marginHorizontal: -8 },
    evidenceLabel: { fontSize: 12.5 },
    evidenceBox: { borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, padding: 10 },
    evidenceText: { fontSize: conversationFontSize(12.5), lineHeight: conversationLineHeight(18.5), ...Typography.mono() },
}));
