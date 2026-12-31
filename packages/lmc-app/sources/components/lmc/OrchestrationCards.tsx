import { Typography } from '@/constants/Typography';
import { conversationFontSize, conversationLineHeight } from '@/constants/PersonalizationStyles';
import { ShimmerBand } from '@/components/ShimmerBand';
import { Text } from '@/components/StyledText';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { ProviderIcon } from '@/components/ProviderIcon';
import { SmoothChevron, SmoothCollapsible } from './SmoothCollapsible';
import * as React from 'react';
import { ActivityIndicator, Platform, View } from 'react-native';
import { EdgePressable } from '@/components/EdgePressable';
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
    formatWorkerCompactToolCount,
    formatWorkerElapsed,
    formatWorkerLiveVoice,
    formatWorkerToolSummary,
    resolveWorkerDeskIdentity,
    sliceWorkerMessagesForTask,
} from './inlineWorkerActivity';
import {
    useWorkerCardInteractions,
    type WorkerCardReportRecord,
    type WorkerCardReviewRecord,
} from './hubWorkerCardIndex';
import { resolveInlineWorkerExecutionState } from '@/utils/lmc/hubWorkerActivity';
import { installLmcRainbow } from '@/utils/lmcRainbow';
import { showToast } from './Toast';
import { resolveStopButtonRed, StopSquareGlyph } from './StopCircleSquareIcon';
import { lmcColors } from './lmcColors';
import { orchestrationTone } from './orchestrationTone';
import { splitDutyTitle } from './queuePreview';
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
    dispatchMessageId,
    dispatchedAt,
}: {
    envelope: Extract<Envelope, { kind: 'task' }>;
    workerId: string | null;
    hubSessionId?: string;
    dispatchMessageId?: string;
    dispatchedAt?: number;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const isZh = isChineseLanguage();
    React.useEffect(installLmcRainbow, []);
    const hubSession = useSession(hubSessionId ?? '');
    const workerSession = useSession(workerId ?? '');
    const { messages: workerMessages } = useSessionMessages(workerId ?? '');
    const interactions = useWorkerCardInteractions(dispatchMessageId);

    const [expanded, setExpanded] = React.useState(false);
    const [showReasoning, setShowReasoning] = React.useState(false);
    const [showTools, setShowTools] = React.useState(false);
    const [showBrief, setShowBrief] = React.useState(false);
    const [stopping, setStopping] = React.useState(false);
    const [stoppedLocally, setStoppedLocally] = React.useState(false);

    // Resolve cached worker metadata & board status from the Hub.
    const hubOrch = hubSession?.metadata?.orchestration;
    const binding = hubOrch?.role === 'hub' && workerId
        ? hubOrch.workers.find((w) => w.sessionId === workerId)
        : undefined;
    const boardEntry = hubOrch?.role === 'hub'
        ? (hubOrch.board ?? []).find((e) => e.id === envelope.id)
        : undefined;

    const reports = interactions?.reports ?? [];
    const reviews = interactions?.reviews ?? [];
    const workerNotes = interactions?.messages ?? [];
    const latestReport = reports.length > 0 ? reports[reports.length - 1] : undefined;
    const latestReview = reviews.length > 0 ? reviews[reviews.length - 1] : undefined;
    const cardAttempt = interactions?.attempt ?? (envelope.attempt > 0 ? envelope.attempt : 1);

    const effectiveBoardState: string | undefined = (() => {
        if (latestReview) return latestReview.verdict;
        if (boardEntry && (boardEntry.attempt === cardAttempt || (!latestReport && boardEntry.attempt <= cardAttempt))) {
            return boardEntry.state;
        }
        if (latestReport) return latestReport.envelope.status;
        return boardEntry?.state;
    })();

    const effectiveDispatchAt = dispatchedAt ?? interactions?.dispatchedAt ?? boardEntry?.firstAt ?? 0;
    const nextDispatchAt = React.useMemo(() => {
        if (interactions?.nextDispatchAt !== undefined) return interactions.nextDispatchAt;
        if (hubOrch?.role !== 'hub' || !workerId || !effectiveDispatchAt) return undefined;
        const later = (hubOrch.board ?? [])
            .filter((e) => e.counterpart === workerId && e.id !== envelope.id && e.firstAt > effectiveDispatchAt)
            .sort((a, b) => a.firstAt - b.firstAt)[0];
        return later?.firstAt;
    }, [effectiveDispatchAt, envelope.id, hubOrch, interactions?.nextDispatchAt, workerId]);

    const activity = React.useMemo(
        () => sliceWorkerMessagesForTask(workerMessages, effectiveDispatchAt, nextDispatchAt),
        [effectiveDispatchAt, nextDispatchAt, workerMessages],
    );

    React.useEffect(() => {
        if (workerSession?.thinking) setStoppedLocally(false);
    }, [workerSession?.thinking]);

    React.useEffect(() => {
        setStoppedLocally(false);
    }, [effectiveDispatchAt]);

    // Tick elapsed duration every second only while actively working (re-evaluates quiet fallback too).
    const [now, setNow] = React.useState(() => Date.now());
    const isArchived = workerSession ? (isSessionArchived(workerSession) || !workerSession.active) : (effectiveBoardState === 'accepted');
    const isSettledAttempt = Boolean(latestReview)
        || Boolean(latestReport)
        || Boolean(boardEntry && boardEntry.attempt > cardAttempt);
    const { isWorking, isStopped, endedAt: stoppedEndedAt } = resolveInlineWorkerExecutionState({
        workerSession,
        isArchived,
        isSettledAttempt,
        effectiveBoardState,
        effectiveDispatchAt,
        firstActivityAt: activity.firstActivityAt,
        lastActivityAt: activity.lastActivityAt,
        stoppedLocally,
        now,
    });

    // One visual state only: the composer-identical perimeter marquee while the
    // worker is actually running. A finished or stopped card is simply still.
    // Hydrate worker messages when expanded (or while running so live summary stays fresh).
    React.useEffect(() => {
        if (!workerId) return;
        if (expanded || isWorking) {
            sync.prefetchSessionMessages(workerId);
        }
    }, [expanded, isWorking, workerId]);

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
        const fromReport = latestReport?.envelope.fields.model?.trim();
        const m = fromRun || workerSession?.metadata?.modelMode || binding?.model || fromReport || '';
        return m && m !== 'default' ? m : '';
    })();

    const startMs = activity.firstActivityAt ?? effectiveDispatchAt;
    const endMs = isWorking
        ? now
        : (stoppedEndedAt ?? activity.lastActivityAt ?? latestReport?.createdAt ?? boardEntry?.updatedAt ?? startMs);
    const elapsedMs = startMs > 0 ? Math.max(0, endMs - startMs) : 0;
    const elapsedText = startMs > 0 ? formatWorkerElapsed(elapsedMs, isZh) : '';

    const goalPreview = (envelope.fields.goal ?? '').trim().split('\n')[0] ?? '';
    const reportSummaryForVoice = latestReport
        ? (latestReport.envelope.status === 'blocked'
            ? (latestReport.envelope.fields.blocked || latestReport.envelope.fields.summary)
            : latestReport.envelope.fields.summary)
        : undefined;
    const identity = React.useMemo(
        () => resolveWorkerDeskIdentity(workerLabel, binding?.duty, theme.dark),
        [binding?.duty, theme.dark, workerLabel],
    );
    const liveVoice = React.useMemo(
        () => formatWorkerLiveVoice({
            activity,
            isWorking,
            isStopped,
            isArchived,
            boardState: effectiveBoardState,
            goalPreview,
            reportSummary: reportSummaryForVoice,
            isZh,
        }),
        [activity, effectiveBoardState, goalPreview, isArchived, isStopped, isWorking, isZh, reportSummaryForVoice],
    );

    const toolSummaryText = formatWorkerToolSummary(activity.toolCounts, isZh);
    const compactToolCount = formatWorkerCompactToolCount(activity.toolCounts, isZh);
    const attemptFootItem = cardAttempt > 1 ? (isZh ? `第 ${cardAttempt} 次` : `Attempt ${cardAttempt}`) : '';
    const footMetaItems = [modelLabel, elapsedText, compactToolCount, attemptFootItem].filter(Boolean);

    type DeskStatusKind = 'working' | 'stopped' | 'accepted' | 'archived' | 'done' | 'rework' | 'blocked' | 'failed' | 'dispatched';
    const statusMeta: { kind: DeskStatusKind; label: string; bg: string; fg: string } = (() => {
        if (isWorking) {
            return {
                kind: 'working',
                label: isZh ? '工作中' : 'Working',
                bg: identity.accentSoft,
                fg: identity.accent,
            };
        }
        if (effectiveBoardState === 'blocked') {
            const tone = orchestrationTone('blocked', theme);
            return { kind: 'blocked', label: tk('lmc.orchestration.state.blocked'), bg: tone.bg, fg: tone.fg };
        }
        if (effectiveBoardState === 'failed') {
            const tone = orchestrationTone('failed', theme);
            return { kind: 'failed', label: tk('lmc.orchestration.state.failed'), bg: tone.bg, fg: tone.fg };
        }
        if (effectiveBoardState === 'rejected') {
            const tone = orchestrationTone('rejected', theme);
            return { kind: 'rework', label: isZh ? '需返工' : 'Rework', bg: tone.bg, fg: tone.fg };
        }
        if (effectiveBoardState === 'accepted') {
            const tone = orchestrationTone('accepted', theme);
            return { kind: 'accepted', label: isZh ? '已验收' : 'Accepted', bg: tone.bg, fg: tone.fg };
        }
        if (isArchived && effectiveBoardState === 'done') {
            return {
                kind: 'archived',
                label: isZh ? '已归档' : 'Archived',
                bg: theme.dark ? 'rgba(255,255,255,0.07)' : 'rgba(15,23,42,0.06)',
                fg: theme.colors.textSecondary,
            };
        }
        if (effectiveBoardState === 'done') {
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
        if (isStopped) {
            return {
                kind: 'stopped',
                label: isZh ? '已停止' : 'Stopped',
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

    const cardBorderColor = (() => {
        if (isWorking) return identity.accentBorder;
        if (statusMeta.kind === 'blocked') return theme.dark ? 'rgba(232,89,12,0.38)' : 'rgba(232,89,12,0.28)';
        if (statusMeta.kind === 'failed' || statusMeta.kind === 'rework') return `${resolveStopButtonRed(theme.dark)}${theme.dark ? '80' : '4D'}`;
        return theme.colors.divider;
    })();

    const handleStop = async (e: any) => {
        e?.stopPropagation?.();
        if (!workerId || stopping) return;
        setStopping(true);
        try {
            await sessionAbort(workerId);
            setStoppedLocally(true);
            showToast(isZh ? '已向执行节点发送停止指令' : 'Stop signal sent to worker', 'info');
        } catch {
            showToast(isZh ? '发送停止指令失败' : 'Failed to stop worker', 'error');
        } finally {
            setStopping(false);
        }
    };

    return (
        <View
            {...{ dataSet: { lmcMail: 'task', lmcInlineWorker: workerId ?? 'unknown' } }}
            style={[
                styles.inlineWrap,
                Platform.OS === 'web' && ({ isolation: 'isolate' } as any),
            ]}
        >
            {/* Working: composer-identical hairline perimeter marquee (10px soft outer bloom + 1.25px crisp rim) strictly beneath opaque card */}
            {isWorking && Platform.OS === 'web' && (
                <View
                    pointerEvents="none"
                    style={{
                        position: 'absolute',
                        top: 0,
                        right: 0,
                        bottom: 0,
                        left: 0,
                        zIndex: 0,
                    }}
                >
                    <View
                        pointerEvents="none"
                        {...({ dataSet: { lmcGlow: 'lite' } } as any)}
                        style={{ position: 'absolute', left: -1.25, right: -1.25, top: -1.25, bottom: -1.25, borderRadius: 17.25, overflow: 'clip' as any }}
                    >
                        <View {...({ dataSet: { lmcRainbow: 'true' } } as any)} />
                    </View>
                </View>
            )}

            {/* Living Desk collapsible live worker card */}
            <View
                style={[
                    styles.inlineCard,
                    {
                        backgroundColor: theme.colors.surface,
                        borderColor: cardBorderColor,
                        opacity: isWorking ? 1 : statusMeta.kind === 'archived' && !expanded ? 0.86 : isArchived && !expanded ? 0.94 : 1,
                    },
                    isWorking && Platform.OS === 'web' && ({
                        borderColor: theme.dark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.08)',
                        backgroundClip: 'padding-box',
                        transform: 'translateZ(0)',
                    } as any),
                ]}
            >

                <EdgePressable
                    accessibilityRole="button"
                    accessibilityLabel={isZh ? `${identity.dutyLabel}，${statusMeta.label}` : `${identity.dutyLabel}, ${statusMeta.label}`}
                    accessibilityState={{ expanded }}
                    aria-expanded={expanded}
                    onPress={() => setExpanded((v) => !v)}
                    style={[
                        styles.deskHead,
                        expanded
                            ? { borderTopLeftRadius: 15, borderTopRightRadius: 15, borderBottomLeftRadius: 0, borderBottomRightRadius: 0 }
                            : { borderRadius: 15 },
                        Platform.OS === 'web' && ({ position: 'relative', zIndex: 2, transform: 'translateZ(0)' } as any),
                    ]}
                >
                    {/* Left 34x34 semantic-tinted rounded squircle with centered CLI engine icon */}
                    <View
                        style={[
                            styles.engineSquircle,
                            {
                                backgroundColor: statusMeta.kind === 'archived'
                                    ? (theme.dark ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.04)')
                                    : identity.accentSoft,
                                borderColor: statusMeta.kind === 'archived'
                                    ? theme.colors.divider
                                    : identity.accentBorder,
                            },
                        ]}
                    >
                        {engine
                            ? <ProviderIcon kind={engine} size={18} />
                            : <Ionicons name="hardware-chip-outline" size={18} color={statusMeta.kind === 'archived' ? theme.colors.textSecondary : identity.accent} />}
                    </View>

                    {/* Right content column */}
                    <View style={styles.deskContent}>
                        {/* Row 1: clean duty title + right controls (Stop while working; status pill when idle/terminal) + chevron */}
                        <View style={styles.deskTopRow}>
                            <View style={styles.deskTitleGroup}>
                                <Text numberOfLines={1} style={[styles.workerNameText, { color: theme.colors.text }]}>
                                    {identity.dutyLabel}
                                </Text>
                            </View>
                            <View style={styles.inlineHeadRight}>
                                {!isWorking && (
                                    <View
                                        {...(Platform.OS === 'web' && statusMeta.kind === 'accepted'
                                            ? ({ dataSet: { lmcWorkerStamp: 'true' } } as any)
                                            : {})}
                                        style={[styles.statusPill, { backgroundColor: statusMeta.bg }]}
                                    >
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
                                )}
                                {isWorking && workerId && (
                                    <Pressable
                                        accessibilityRole="button"
                                        accessibilityLabel={isZh ? '停止执行节点' : 'Stop worker'}
                                        disabled={stopping}
                                        hitSlop={6}
                                        onPress={handleStop}
                                        style={({ pressed }) => [
                                            styles.stopBtn,
                                            { opacity: stopping ? 0.45 : pressed ? 0.72 : 1 },
                                        ]}
                                    >
                                        <StopSquareGlyph size={8} color="#FFFFFF" />
                                    </Pressable>
                                )}
                                <SmoothChevron
                                    expanded={expanded}
                                    mode="forward-down"
                                    size={14}
                                    color={theme.colors.textSecondary}
                                />
                            </View>
                        </View>

                        {/* Row 2: single-line crisp live status */}
                        <View>
                            <Text
                                numberOfLines={1}
                                style={[
                                    styles.liveVoiceText,
                                    { color: isWorking ? theme.colors.text : theme.colors.textSecondary },
                                ]}
                            >
                                {liveVoice}
                            </Text>
                            {isWorking && <ShimmerBand kind="worker" text={liveVoice} style={styles.liveVoiceText} />}
                        </View>

                        {/* Row 3: calm compact metadata line (full model name · elapsed · compact tool count) */}
                        {footMetaItems.length > 0 && (
                            <View style={styles.deskFootRow}>
                                {footMetaItems.map((item, idx) => (
                                    <React.Fragment key={`${idx}-${item}`}>
                                        {idx > 0 && (
                                            <Text style={[styles.footSep, { color: theme.colors.textSecondary }]}>·</Text>
                                        )}
                                        <Text style={[styles.footMetaText, { color: theme.colors.textSecondary }]}>
                                            {item}
                                        </Text>
                                    </React.Fragment>
                                ))}
                            </View>
                        )}
                    </View>
                </EdgePressable>

                {/* Expanded live read-only worker stream (no input box!) */}
                <SmoothCollapsible expanded={expanded} unmountWhenCollapsed>
                    <View
                        style={[
                            styles.expandedBody,
                            { borderTopColor: theme.colors.divider },
                            Platform.OS === 'web' && ({ position: 'relative', zIndex: 2, transform: 'translateZ(0)' } as any),
                        ]}
                    >
                        {/* Task brief toggle */}
                        {!!goalPreview && (
                            <View style={styles.subBlock}>
                                <EdgePressable
                                    accessibilityRole="button"
                                    onPress={() => setShowBrief((v) => !v)}
                                    style={[styles.subToggle, bleed(CARD_BODY_INSET)]}
                                >
                                    <Ionicons name="document-text-outline" size={13} color={theme.colors.textSecondary} />
                                    <Text numberOfLines={1} style={[styles.subToggleText, { color: theme.colors.textSecondary }]}>
                                        {isZh ? `任务：${goalPreview}` : `Goal: ${goalPreview}`}
                                    </Text>
                                    <SmoothChevron expanded={showBrief} mode="forward-down" size={12} color={theme.colors.textSecondary} />
                                </EdgePressable>
                                <SmoothCollapsible expanded={showBrief}>
                                    <View style={[styles.subBox, { backgroundColor: theme.colors.groupped.background, borderColor: theme.colors.divider }]}>
                                        {envelope.fields.goal && <MarkdownView markdown={envelope.fields.goal} sessionId={hubSessionId} />}
                                        {envelope.fields.scope && (
                                            <Text selectable style={[styles.monoDetail, { color: theme.colors.textSecondary }]}>
                                                {`${isZh ? '范围' : 'Scope'}: ${envelope.fields.scope}`}
                                            </Text>
                                        )}
                                        {envelope.fields.acceptance && (
                                            <View style={styles.inlineFieldBlock}>
                                                <Text style={[styles.inlineFieldLabel, { color: theme.colors.textSecondary }]}>
                                                    {tk('lmc.orchestration.field.acceptance')}
                                                </Text>
                                                <MarkdownView markdown={envelope.fields.acceptance} sessionId={hubSessionId} />
                                            </View>
                                        )}
                                        {envelope.fields.constraints && (
                                            <View style={styles.inlineFieldBlock}>
                                                <Text style={[styles.inlineFieldLabel, { color: theme.colors.textSecondary }]}>
                                                    {tk('lmc.orchestration.field.constraints')}
                                                </Text>
                                                <MarkdownView markdown={envelope.fields.constraints} sessionId={hubSessionId} />
                                            </View>
                                        )}
                                        {envelope.fields.deliver && (
                                            <View style={styles.inlineFieldBlock}>
                                                <Text style={[styles.inlineFieldLabel, { color: theme.colors.textSecondary }]}>
                                                    {tk('lmc.orchestration.field.deliver')}
                                                </Text>
                                                <MarkdownView markdown={envelope.fields.deliver} sessionId={hubSessionId} />
                                            </View>
                                        )}
                                    </View>
                                </SmoothCollapsible>
                            </View>
                        )}

                        {/* Reasoning toggle (matching "🧠 Reasoning >") */}
                        {activity.reasoning.length > 0 && (
                            <View style={styles.subBlock}>
                                <EdgePressable
                                    accessibilityRole="button"
                                    onPress={() => setShowReasoning((v) => !v)}
                                    style={[styles.subToggle, bleed(CARD_BODY_INSET)]}
                                >
                                    <Ionicons name="bulb-outline" size={13} color={theme.colors.textSecondary} />
                                    <Text style={[styles.subToggleText, { color: theme.colors.textSecondary }]}>
                                        {isZh ? `思考过程 (${activity.reasoning.length})` : `Reasoning (${activity.reasoning.length})`}
                                    </Text>
                                    <SmoothChevron expanded={showReasoning} mode="forward-down" size={12} color={theme.colors.textSecondary} />
                                </EdgePressable>
                                <SmoothCollapsible expanded={showReasoning} unmountWhenCollapsed>
                                    <View style={[styles.subBox, { backgroundColor: theme.colors.groupped.background, borderColor: theme.colors.divider }]}>
                                        {activity.reasoning.map((item) => (
                                            <Text key={item.id} selectable style={[styles.reasoningText, { color: theme.colors.textSecondary }]}>
                                                {item.text}
                                            </Text>
                                        ))}
                                    </View>
                                </SmoothCollapsible>
                            </View>
                        )}

                        {/* Tool summary toggle (matching "🔧 已使用 X 个工具、已编辑 Y 个文件并已运行 Z 条命令 >") */}
                        {toolSummaryText && (
                            <View style={styles.subBlock}>
                                <EdgePressable
                                    accessibilityRole="button"
                                    onPress={() => setShowTools((v) => !v)}
                                    style={[styles.subToggle, bleed(CARD_BODY_INSET)]}
                                >
                                    <Ionicons name="construct-outline" size={13} color={theme.colors.textSecondary} />
                                    <Text numberOfLines={1} style={[styles.subToggleText, { color: theme.colors.textSecondary }]}>
                                        {toolSummaryText}
                                    </Text>
                                    <SmoothChevron expanded={showTools} mode="forward-down" size={12} color={theme.colors.textSecondary} />
                                </EdgePressable>
                                <SmoothCollapsible expanded={showTools} unmountWhenCollapsed>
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
                                </SmoothCollapsible>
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
                        ) : reports.length === 0 && workerNotes.length === 0 && reviews.length === 0 ? (
                            <Text style={[styles.summaryText, { color: theme.colors.textSecondary }]}>
                                {isZh ? '暂无更多过程输出，可展开上方任务详情查看。' : 'No additional transcript output captured in this window.'}
                            </Text>
                        ) : null}

                        {/* Absorbed worker/hub ad-hoc notes inside this task window */}
                        {workerNotes.length > 0 && (
                            <View style={styles.inlineSectionStack}>
                                {workerNotes.map((note) => (
                                    <View
                                        key={note.messageId}
                                        style={[styles.inlineInteractionBox, { backgroundColor: theme.colors.groupped.background, borderColor: theme.colors.divider }]}
                                    >
                                        <View style={styles.inlineInteractionHead}>
                                            <Ionicons
                                                name={note.direction === 'in' ? 'arrow-up-circle-outline' : 'arrow-down-circle-outline'}
                                                size={13}
                                                color={theme.colors.textSecondary}
                                            />
                                            <Text style={[styles.inlineInteractionTitle, { color: theme.colors.textSecondary }]}>
                                                {note.direction === 'in'
                                                    ? (isZh ? '节点消息' : 'Worker message')
                                                    : (isZh ? '中枢补充' : 'Hub note')}
                                            </Text>
                                        </View>
                                        <MarkdownView markdown={note.body} sessionId={workerId ?? hubSessionId} />
                                    </View>
                                ))}
                            </View>
                        )}

                        {/* Absorbed structured worker report(s) inside this execution unit card */}
                        {reports.length > 0 && (
                            <View style={styles.inlineSectionStack}>
                                {reports.map((report) => (
                                    <InlineWorkerReportSection
                                        key={`${report.messageId}-${report.envelope.attempt}`}
                                        report={report}
                                        sessionId={workerId ?? hubSessionId}
                                        isZh={isZh}
                                    />
                                ))}
                            </View>
                        )}

                        {/* Hub review verdict(s) inside this execution unit card */}
                        {reviews.length > 0 && (
                            <View style={styles.inlineSectionStack}>
                                {reviews.map((review) => (
                                    <InlineWorkerReviewSection
                                        key={review.messageId}
                                        review={review}
                                        sessionId={hubSessionId}
                                        isZh={isZh}
                                    />
                                ))}
                            </View>
                        )}
                    </View>
                </SmoothCollapsible>
            </View>
        </View>
    );
}

function InlineWorkerReportSection({
    report,
    sessionId,
    isZh,
}: {
    report: WorkerCardReportRecord;
    sessionId?: string;
    isZh: boolean;
}) {
    const { theme } = useUnistyles();
    const [showEvidence, setShowEvidence] = React.useState(false);
    const { envelope } = report;
    const pill = orchestrationTone(envelope.status, theme);
    const fields = Object.entries(envelope.fields).filter(
        ([name, value]) => !!value?.trim() && name !== 'evidence',
    ) as [string, string][];
    const evidence = envelope.fields.evidence?.trim();
    const attemptLabel = envelope.attempt > 1 ? ` · ${t('lmc.orchestration.attempt', { n: envelope.attempt })}` : '';

    return (
        <View
            {...{ dataSet: { lmcWorkerInlineReport: envelope.id } }}
            style={[styles.inlineInteractionBox, { backgroundColor: theme.colors.groupped.background, borderColor: theme.colors.divider }]}
        >
            <View style={styles.inlineInteractionHeadRow}>
                <View style={styles.inlineInteractionHead}>
                    <Text style={[styles.inlineInteractionTitle, { color: theme.colors.text }]}>
                        ↑ {t('lmc.orchestration.report')}{attemptLabel}
                    </Text>
                </View>
                <View style={[styles.pill, { backgroundColor: pill.bg }]}>
                    <Text style={[styles.pillText, { color: pill.fg }]}>{tk(`lmc.orchestration.state.${envelope.status}`)}</Text>
                </View>
            </View>
            <View style={styles.inlineFieldsWrap}>
                {fields.map(([name, value]) => {
                    const metadata = ['cost', 'model'].includes(name) && value.length < 160 && !value.includes('\n');
                    return (
                        <View key={name} style={metadata ? styles.inlineMetaRow : styles.inlineFieldBlock}>
                            <Text style={[styles.inlineFieldLabel, { color: theme.colors.textSecondary }]}>
                                {tk(`lmc.orchestration.field.${name}`)}
                            </Text>
                            {metadata
                                ? <Text selectable style={[styles.inlineMetaValue, { color: theme.colors.text }]}>{value}</Text>
                                : <MarkdownView markdown={value} sessionId={sessionId} />}
                        </View>
                    );
                })}
            </View>
            {evidence && (
                <View style={styles.evidence}>
                    <EdgePressable
                        accessibilityRole="button"
                        accessibilityLabel={showEvidence ? t('lmc.orchestration.hideEvidence') : t('lmc.orchestration.showEvidence')}
                        accessibilityState={{ expanded: showEvidence }}
                        aria-expanded={showEvidence}
                        onPress={() => setShowEvidence((v) => !v)}
                        style={[styles.evidenceToggle, bleed(INTERACTION_BOX_INSET)]}
                    >
                        <SmoothChevron expanded={showEvidence} mode="forward-down" size={12} color={theme.colors.textSecondary} />
                        <Text style={[styles.evidenceLabel, { color: theme.colors.textSecondary }]}>
                            {showEvidence ? t('lmc.orchestration.hideEvidence') : t('lmc.orchestration.showEvidence')}
                        </Text>
                    </EdgePressable>
                    <SmoothCollapsible expanded={showEvidence} unmountWhenCollapsed>
                        <View style={[styles.evidenceBox, { backgroundColor: theme.colors.surface, borderColor: theme.colors.divider }]}>
                            <Text selectable style={[styles.evidenceText, { color: theme.colors.textSecondary }]}>{evidence}</Text>
                        </View>
                    </SmoothCollapsible>
                </View>
            )}
            {fields.length === 0 && !evidence && (
                <Text style={[styles.summaryText, { color: theme.colors.textSecondary }]}>
                    {isZh ? '已收到节点回报。' : 'Worker report received.'}
                </Text>
            )}
        </View>
    );
}

function InlineWorkerReviewSection({
    review,
    sessionId,
    isZh,
}: {
    review: WorkerCardReviewRecord;
    sessionId?: string;
    isZh: boolean;
}) {
    const { theme } = useUnistyles();
    const tone = orchestrationTone(review.verdict, theme);
    const bodyText = review.reasons?.trim() || review.summary?.trim() || '';
    return (
        <View
            {...{ dataSet: { lmcWorkerInlineReview: review.verdict } }}
            style={[styles.inlineInteractionBox, { backgroundColor: theme.colors.groupped.background, borderColor: theme.colors.divider }]}
        >
            <View style={styles.inlineInteractionHeadRow}>
                <View style={styles.inlineInteractionHead}>
                    <Ionicons
                        name={review.verdict === 'accepted' ? 'checkmark-circle' : 'refresh-outline'}
                        size={13}
                        color={tone.fg}
                    />
                    <Text style={[styles.inlineInteractionTitle, { color: tone.fg }]}>
                        {isZh ? '中枢验收' : t('lmc.orchestration.review')}
                    </Text>
                </View>
                <View style={[styles.pill, { backgroundColor: tone.bg }]}>
                    <Text style={[styles.pillText, { color: tone.fg }]}>
                        {review.verdict === 'accepted'
                            ? (isZh ? '已验收' : tk('lmc.orchestration.state.accepted'))
                            : (isZh ? '需返工' : tk('lmc.orchestration.state.rejected'))}
                    </Text>
                </View>
            </View>
            {!!bodyText && <MarkdownView markdown={bodyText} sessionId={sessionId} />}
        </View>
    );
}

/** Which kind of inter-session message a transcript card carries. */
export type InterSessionKind = 'workerReport' | 'hubTask' | 'agentMail' | 'handoff';

const INTER_SESSION_ICON: Record<InterSessionKind, keyof typeof Ionicons.glyphMap> = {
    workerReport: 'arrow-up',
    hubTask: 'arrow-down',
    agentMail: 'mail-outline',
    handoff: 'swap-horizontal',
};

/** Hub/worker traffic is marked with the brand; peer mail and handoffs stay neutral. */
export function interSessionDotColor(kind: InterSessionKind, theme: { colors: { textSecondary: string } }, brandInk: string): string {
    return kind === 'workerReport' || kind === 'hubTask' ? brandInk : theme.colors.textSecondary;
}

/** The sender's title out of the runner's `device · engine · title` description. */
function senderTitleParts(who: string | null | undefined): { duty: string | null; title: string } {
    const parts = (who ?? '').split('·').map((part) => part.trim()).filter(Boolean);
    return splitDutyTitle(parts.length >= 3 ? parts.slice(2).join(' · ') : parts.join(' · '));
}

/**
 * The leading marks of an inter-session card: a single small 6px round dot is
 * the sole color cue (no side stripe, no colored square tile, no colored heading),
 * paired with a plain monochrome icon, neutral kind label, and duty pill.
 */
function InterSessionLead({ kind, label, duty, testID }: { kind: InterSessionKind; label: string; duty?: string | null; testID?: string }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const dot = interSessionDotColor(kind, theme, colors.brandInk);
    const brand = kind === 'workerReport' || kind === 'hubTask';
    return (
        <>
            <View testID={testID ?? 'inter-session-dot'} style={[styles.sourceDot, { backgroundColor: dot, opacity: brand ? 1 : 0.55 }]} />
            <Ionicons name={INTER_SESSION_ICON[kind]} size={13} color={theme.colors.textSecondary} />
            <Text numberOfLines={1} style={[styles.headText, { color: theme.colors.text }]}>{label}</Text>
            {duty ? (
                <View testID="inter-session-duty" style={[styles.dutyPill, { borderColor: theme.colors.divider }]}>
                    <Text numberOfLines={1} style={[styles.dutyText, { color: theme.colors.textSecondary }]}>{duty}</Text>
                </View>
            ) : null}
        </>
    );
}

function CrossSessionPill() {
    const { theme } = useUnistyles();
    return (
        <View testID="inter-session-pill" style={[styles.pill, { backgroundColor: theme.dark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.045)' }]}>
            <Text numberOfLines={1} style={[styles.pillText, { color: theme.colors.textSecondary }]}>{t('lmc.orchestration.crossSession')}</Text>
        </View>
    );
}

/** A restrained caption so mail from another session is never mistaken for the person's own bubble. */
export function InterSessionFromLine() {
    const { theme } = useUnistyles();
    return (
        <View testID="inter-session-from-line" style={styles.fromLine}>
            <View style={[styles.fromRule, { backgroundColor: theme.colors.divider }]} />
            <Text numberOfLines={1} style={[styles.fromText, { color: theme.colors.textSecondary }]}>{t('lmc.orchestration.fromAnotherSession')}</Text>
            <View style={[styles.fromRule, { backgroundColor: theme.colors.divider }]} />
        </View>
    );
}

/**
 * How a hub and its workers see each other in the transcript.
 *
 * Every inter-session message is a collapsed letter card by default: a header
 * row and one line of preview; a tap opens the full body.
 */
export function MailBlock({ text, sessionId }: { text: string; sessionId?: string }) {
    const { theme } = useUnistyles();
    const mail = React.useMemo(() => parseMail(text), [text]);
    const [expanded, setExpanded] = React.useState(false);
    if (!mail) return null;
    const envelope = parseEnvelope(mail.body);
    if (envelope) {
        return (
            <View>
                <InterSessionFromLine />
                <EnvelopeCard envelope={envelope} direction="in" counterpartId={mail.senderId} counterpartLabel={mail.who} sessionId={sessionId} />
            </View>
        );
    }
    const kind: InterSessionKind = mail.relation === 'hub' ? 'hubTask' : mail.relation === 'worker' ? 'workerReport' : 'agentMail';
    const label = mail.relation === 'hub' ? t('lmc.orchestration.fromHub') : mail.relation === 'worker' ? t('lmc.orchestration.fromWorker') : t('lmc.orchestration.kindAgentMail');
    const { duty, title } = senderTitleParts(mail.who);
    const preview = mail.body.split('\n').map((line) => line.trim()).find(Boolean) ?? '';
    return (
        <View>
            <InterSessionFromLine />
            <View {...{ dataSet: { lmcMail: 'message' } }} testID="inter-session-card" style={[styles.compactCard, { backgroundColor: theme.colors.surface, borderColor: theme.colors.divider }]}>
                <EdgePressable
                    testID={expanded ? 'mail-card-head' : 'mail-card-collapsed'}
                    accessibilityRole="button"
                    accessibilityState={{ expanded }}
                    aria-expanded={expanded}
                    accessibilityLabel={[label, duty, title || mail.who].filter(Boolean).join(' · ')}
                    onPress={() => setExpanded((v) => !v)}
                    style={[
                        expanded ? styles.compactHead : styles.compactCollapsed,
                        expanded
                            ? { borderTopLeftRadius: 11, borderTopRightRadius: 11, borderBottomLeftRadius: 0, borderBottomRightRadius: 0 }
                            : { borderRadius: 11 },
                    ]}
                >
                    <View style={styles.compactHeadRow}>
                        <View style={styles.compactHeadLeft}>
                            <InterSessionLead kind={kind} label={label} duty={duty} />
                            <Text numberOfLines={1} style={[styles.identity, { color: theme.colors.text }]}>{title || mail.who}</Text>
                        </View>
                        <View style={styles.inlineHeadRight}>
                            <CrossSessionPill />
                            <SmoothChevron expanded={expanded} mode="forward-down" size={14} color={theme.colors.textSecondary} />
                        </View>
                    </View>
                    {!expanded && !!preview && (
                        <Text testID="mail-card-preview" numberOfLines={1} style={[styles.summaryText, { color: theme.colors.textSecondary }]}>{preview}</Text>
                    )}
                </EdgePressable>
                <SmoothCollapsible expanded={expanded} unmountWhenCollapsed>
                    <View {...{ dataSet: { lmcMailSection: 'body' } }} style={[styles.compactBody, { borderTopColor: theme.colors.divider }]}>
                        <MarkdownView markdown={mail.body} sessionId={sessionId} />
                    </View>
                </SmoothCollapsible>
            </View>
        </View>
    );
}

export function EnvelopeCard({ envelope, direction, counterpartId, counterpartLabel, sessionId, dispatchMessageId, createdAt }: {
    envelope: Envelope;
    /** `in`: this session received it. `out`: this session sent it. */
    direction: 'in' | 'out';
    counterpartId: string | null;
    counterpartLabel?: string | null;
    sessionId?: string;
    dispatchMessageId?: string;
    createdAt?: number;
}) {
    // Outgoing task dispatched by a Hub renders as the inline live worker card!
    if (envelope.kind === 'task' && direction === 'out') {
        return (
            <InlineWorkerRunCard
                envelope={envelope}
                workerId={counterpartId}
                hubSessionId={sessionId}
                dispatchMessageId={dispatchMessageId}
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
    // Every inter-session card opens collapsed; a tap shows the fields.
    const [expanded, setExpanded] = React.useState(false);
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
    const counterpartParts = senderTitleParts(counterpartLabel);

    return (
        <View {...{ dataSet: { lmcMail: envelope.kind } }} style={[styles.compactCard, { backgroundColor: theme.colors.surface, borderColor: theme.colors.divider }]}>
            {/* One Pressable covers the whole collapsed card, so hover/press lights it uniformly with no seam. */}
            <EdgePressable
                testID={expanded ? 'compact-envelope-head' : 'compact-envelope-collapsed'}
                accessibilityRole="button"
                accessibilityState={{ expanded }}
                aria-expanded={expanded}
                onPress={() => setExpanded((v) => !v)}
                style={[
                    expanded ? styles.compactHead : styles.compactCollapsed,
                    expanded
                        ? { borderTopLeftRadius: 11, borderTopRightRadius: 11, borderBottomLeftRadius: 0, borderBottomRightRadius: 0 }
                        : { borderRadius: 11 },
                ]}
            >
                <View style={styles.compactHeadRow}>
                    <View style={styles.compactHeadLeft}>
                        {direction === 'in' ? (
                            <InterSessionLead kind={isTask ? 'hubTask' : 'workerReport'} label={`${kind}${attemptLabel}`} duty={counterpartParts.duty} />
                        ) : (
                            <Text numberOfLines={1} style={[styles.headText, { color: accent }]}>
                                {arrow} {kind}{attemptLabel}
                            </Text>
                        )}
                        <Text numberOfLines={1} style={[styles.identity, { color: theme.colors.textSecondary }]}>
                            {direction === 'in' && counterpartParts.title
                                ? `${counterpartParts.title} · ${envelope.id}`
                                : `${envelope.id}${counterpartLabel && direction === 'in' ? ` · ${counterpartLabel}` : ''}`}
                        </Text>
                    </View>
                    <View style={styles.inlineHeadRight}>
                        {status && pill && (
                            <View style={[styles.pill, { backgroundColor: pill.bg }]}>
                                <Text style={[styles.pillText, { color: pill.fg }]}>{tk(`lmc.orchestration.state.${status}`)}</Text>
                            </View>
                        )}
                        {direction === 'in' ? <CrossSessionPill /> : null}
                        <SmoothChevron expanded={expanded} mode="forward-down" size={14} color={theme.colors.textSecondary} />
                    </View>
                </View>
                {!expanded && !!previewText && (
                    <Text testID="compact-envelope-preview" numberOfLines={1} style={[styles.summaryText, { color: theme.colors.textSecondary }]}>
                        {previewText}
                    </Text>
                )}
            </EdgePressable>

            <SmoothCollapsible expanded={expanded} unmountWhenCollapsed>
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
                            <EdgePressable
                                accessibilityRole="button"
                                accessibilityLabel={showEvidence ? t('lmc.orchestration.hideEvidence') : t('lmc.orchestration.showEvidence')}
                                accessibilityState={{ expanded: showEvidence }}
                                aria-expanded={showEvidence}
                                onPress={() => setShowEvidence((v) => !v)}
                                style={[styles.evidenceToggle, bleed(CARD_BODY_INSET)]}
                            >
                                <SmoothChevron expanded={showEvidence} mode="forward-down" size={12} color={theme.colors.textSecondary} />
                                <Text style={[styles.evidenceLabel, { color: theme.colors.textSecondary }]}>{showEvidence ? t('lmc.orchestration.hideEvidence') : t('lmc.orchestration.showEvidence')}</Text>
                            </EdgePressable>
                            <SmoothCollapsible expanded={showEvidence} unmountWhenCollapsed>
                                <View style={[styles.evidenceBox, { backgroundColor: theme.colors.groupped.background, borderColor: theme.colors.divider }]}>
                                    <Text selectable style={[styles.evidenceText, { color: theme.colors.textSecondary }]}>{evidence}</Text>
                                </View>
                            </SmoothCollapsible>
                        </View>
                    )}
                </View>
            </SmoothCollapsible>
        </View>
    );
}

const CARD_BODY_INSET = 12;
const INTERACTION_BOX_INSET = 11;
/** Takes a row inside a padded body out to its edges, leaving its text where it was. */
const bleed = (inset: number) => ({ marginHorizontal: -inset, paddingHorizontal: inset });

const styles = StyleSheet.create((theme) => ({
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
        marginVertical: 12,
        position: 'relative',
        minWidth: 0,
    },
    inlineCard: {
        borderRadius: 16,
        borderWidth: 1,
        overflow: Platform.select({ web: 'clip' as any, default: 'hidden' }),
        minWidth: 0,
        position: 'relative',
        zIndex: 2,
    },
    deskHead: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 11,
        paddingHorizontal: 12,
        paddingVertical: 11,
    },
    engineSquircle: {
        width: 34,
        height: 34,
        borderRadius: 11,
        borderWidth: 1,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        marginTop: 1,
    },
    deskContent: {
        flex: 1,
        minWidth: 0,
        gap: 3,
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
        alignItems: 'center',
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
    statusPill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: 999,
    },
    liveVoiceText: {
        fontSize: 12.5,
        lineHeight: 17.5,
        ...Typography.default(),
    },
    deskFootRow: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        columnGap: 6,
        rowGap: 2,
        minWidth: 0,
        marginTop: 1,
    },
    footSep: {
        fontSize: 11,
        lineHeight: 15,
        opacity: 0.55,
        flexShrink: 0,
    },
    footMetaText: {
        fontSize: 11.5,
        lineHeight: 16,
        flexShrink: 0,
        ...Typography.default(),
    },
    summaryText: {
        fontSize: 11.5,
        lineHeight: 16,
        flexShrink: 1,
        ...Typography.default(),
    },
    expandedBody: {
        borderTopWidth: StyleSheet.hairlineWidth,
        paddingHorizontal: CARD_BODY_INSET,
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
        paddingVertical: 5,
        marginVertical: -3,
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
    inlineSectionStack: {
        gap: 8,
    },
    inlineInteractionBox: {
        borderRadius: 12,
        borderWidth: StyleSheet.hairlineWidth,
        paddingHorizontal: INTERACTION_BOX_INSET,
        paddingVertical: 9,
        gap: 8,
        minWidth: 0,
    },
    inlineInteractionHeadRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
    },
    inlineInteractionHead: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        minWidth: 0,
        flexShrink: 1,
    },
    inlineInteractionTitle: {
        fontSize: 12,
        lineHeight: 17,
        ...Typography.default('semiBold'),
    },
    inlineFieldsWrap: {
        gap: 8,
    },
    inlineFieldBlock: {
        gap: 3,
        minWidth: 0,
    },
    inlineFieldLabel: {
        fontSize: 11.5,
        lineHeight: 16,
        ...Typography.default('semiBold'),
    },
    inlineMetaRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    inlineMetaValue: {
        fontSize: 12,
        lineHeight: 17,
        flex: 1,
        minWidth: 0,
        ...Typography.default(),
    },
    loadingRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingVertical: 4,
    },
    stopBtn: {
        width: 24,
        height: 24,
        borderRadius: 12,
        backgroundColor: resolveStopButtonRed(theme.dark),
        alignItems: 'center',
        justifyContent: 'center',
    },
    compactCard: {
        marginHorizontal: 16,
        marginVertical: 5,
        borderRadius: 12,
        borderWidth: StyleSheet.hairlineWidth,
        overflow: Platform.select({ web: 'clip' as any, default: 'hidden' }),
        minWidth: 0,
    },
    compactHead: {
        paddingHorizontal: 14,
        paddingVertical: 10,
    },
    // Collapsed: header row and one-line summary share a single, symmetric 10px top/bottom rhythm.
    compactCollapsed: {
        paddingHorizontal: 14,
        paddingVertical: 10,
        gap: 5,
    },
    compactHeadRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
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
        paddingHorizontal: CARD_BODY_INSET,
        paddingVertical: 10,
        gap: 12,
    },
    card: { marginHorizontal: 16, marginVertical: 8, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, padding: 14, gap: 12, minWidth: 0 },
    head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    headText: { fontSize: 12.5, lineHeight: 18, fontWeight: '600', flexShrink: 0 },
    // A single 6px round dot in front of the header is the sole color mark.
    // Deliberately no side stripe and no tinted square tile.
    sourceDot: { width: 6, height: 6, borderRadius: 999, flexShrink: 0 },
    dutyPill: { flexShrink: 0, maxWidth: 96, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 999, borderWidth: StyleSheet.hairlineWidth },
    dutyText: { fontSize: 11, lineHeight: 15, fontWeight: '600' },
    fromLine: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 24, marginTop: 8, marginBottom: 2, opacity: 0.72 },
    fromRule: { flex: 1, height: StyleSheet.hairlineWidth },
    fromText: { flexShrink: 1, fontSize: 11, lineHeight: 15 },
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
    evidenceToggle: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36 },
    evidenceLabel: { fontSize: 12.5 },
    evidenceBox: { borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, padding: 10 },
    evidenceText: { fontSize: conversationFontSize(12.5), lineHeight: conversationLineHeight(18.5), ...Typography.mono() },
}));
