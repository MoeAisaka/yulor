import * as React from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { BusySlot } from '@/components/ui/BusySlot';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { getCurrentLanguage, t } from '@/text';
import { Modal } from '@/modal';
import { sync } from '@/sync/sync';
import { storage, useSession, useSessionMessages } from '@/sync/storage';
import { spawnFollowupSession } from '@/sync/ops';
import { getSessionName } from '@/utils/sessionUtils';
import { useNavigateToSession } from '@/hooks/useNavigateToSession';
import {
    analyzeContextAnatomy,
    buildHandoffSummaryPrompt,
    evaluateContextHealth,
    type ContextAnatomySegmentKey,
} from '@/utils/lmc/contextHealth';
import { getV280CopyB } from '@/utils/lmc/v280CopyB';
import { UtilityDialog } from './UtilityDialog';
import { lmcColors, withAlpha } from './lmcColors';
import { useWorkspaceBus } from './workspaceBusStore';
import { parseConcurrencyLimitError } from '@/utils/lmc/sessionConcurrency';
import { openConcurrencyLimitDialog } from './ConcurrencyLimitDialog';

export interface ContextHealthDialogProps {
    sessionId: string;
    contextSize: number;
    contextWindow: number;
    inputTokens?: number;
    outputTokens?: number;
    cacheRead?: number;
    cacheCreation?: number;
    onClose?: () => void;
}

function formatCompactTokens(tokens: number): string {
    if (tokens < 1000) return `${Math.max(0, Math.round(tokens))}`;
    if (tokens < 999_500) return `${Math.round(tokens / 1000)}k`;
    const millions = tokens / 1_000_000;
    return `${millions >= 10 ? Math.round(millions) : Math.round(millions * 10) / 10}M`;
}

export const ContextHealthDialog = React.memo(function ContextHealthDialog(props: ContextHealthDialogProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const navigateToSession = useNavigateToSession();
    const session = useSession(props.sessionId);
    const { messages } = useSessionMessages(props.sessionId);
    const [busy, setBusy] = React.useState<'compact' | 'handoff' | null>(null);

    const evaluation = React.useMemo(
        () => evaluateContextHealth(props.contextSize, props.contextWindow),
        [props.contextSize, props.contextWindow],
    );
    const percent = evaluation?.percent ?? Math.min(100, Math.round((props.contextSize / Math.max(1, props.contextWindow)) * 100));
    const level = evaluation?.level ?? 'healthy';
    const remainingTokens = Math.max(0, props.contextWindow - props.contextSize);
    const copy = getV280CopyB(getCurrentLanguage()).anatomy;

    const anatomy = React.useMemo(
        () => analyzeContextAnatomy({
            contextSize: props.contextSize,
            contextWindow: props.contextWindow,
            cacheRead: props.cacheRead,
            messages,
            metadata: session?.metadata,
        }),
        [props.contextSize, props.contextWindow, props.cacheRead, messages, session?.metadata],
    );
    const segmentStyle: Record<ContextAnatomySegmentKey, { label: string; color: string }> = {
        cached: { label: copy.cached, color: withAlpha(colors.brandInk, 0.42) },
        conversation: { label: copy.conversation, color: colors.brandInk },
        tools: { label: copy.tools, color: withAlpha(colors.brandInk, 0.68) },
        other: { label: copy.other, color: colors.tertiary },
        headroom: { label: copy.headroom, color: theme.colors.divider },
    };
    const usageMetrics = [
        { label: copy.input, value: props.inputTokens },
        { label: copy.output, value: props.outputTokens },
        { label: copy.cacheRead, value: props.cacheRead },
        { label: copy.cacheWrite, value: props.cacheCreation },
    ].filter((metric): metric is { label: string; value: number } => metric.value !== undefined);
    const inventory = anatomy?.inventory;
    const inventoryPills = inventory ? [
        inventory.pinnedContexts !== null
            ? copy.pinnedContexts(inventory.pinnedContexts)
                + (inventory.pinnedContextTokens ? ` (~${formatCompactTokens(inventory.pinnedContextTokens)})` : '')
            : null,
        inventory.skills !== null ? copy.skills(inventory.skills) : null,
        inventory.workflows !== null ? copy.workflows(inventory.workflows) : null,
        inventory.mcpServers !== null ? copy.mcpServers(inventory.mcpServers) : null,
        inventory.mcpTools !== null ? copy.mcpTools(inventory.mcpTools) : null,
    ].filter((pill): pill is string => pill !== null) : [];

    const accent = level === 'critical'
        ? theme.colors.warningCritical
        : level === 'warn'
            ? theme.colors.warning
            : colors.brand;
    const noticeBg = level === 'critical'
        ? (theme.dark ? 'rgba(220, 38, 38, 0.14)' : 'rgba(220, 38, 38, 0.07)')
        : level === 'warn'
            ? (theme.dark ? 'rgba(217, 119, 6, 0.14)' : 'rgba(217, 119, 6, 0.08)')
            : theme.colors.surfaceHigh;

    const canCompact = Boolean(session && (!session.shared || (session.accessActions?.includes('send') && session.accessActions?.includes('configure'))));
    const canHandoff = Boolean(session && !session.shared);

    const handleCompact = () => {
        if (busy || !canCompact) return;
        setBusy('compact');
        void sync.sendMessage(props.sessionId, '/compact', { source: 'chat' }).finally(() => {
            setBusy(null);
            props.onClose?.();
        });
    };

    const handleHandoff = () => {
        if (busy || !canHandoff || !session) return;
        setBusy('handoff');
        void (async () => {
            try {
                const title = getSessionName(session);
                const prompt = buildHandoffSummaryPrompt(title, messages);
                const state = storage.getState();
                const machineId = session.metadata?.machineId ?? '';
                const machine = machineId ? state.machines[machineId] : null;
                const sharedMachine = !machine && machineId
                    ? state.sharedMachines.find((m) => m.id === machineId)
                    : undefined;
                const result = await spawnFollowupSession({
                    sourceSessionId: props.sessionId,
                    title: `${title} · Handoff`,
                });
                if (result.type === 'unavailable') {
                    await Clipboard.setStringAsync(prompt);
                    props.onClose?.();
                    Modal.alert(t('lmc.workspace.contextNewHandoff'), t('lmc.workspace.branchUnavailable'));
                    return;
                }
                if (result.type === 'success') {
                    try { await sync.refreshSessions(); } catch {}
                    useWorkspaceBus.getState().insertIntoComposer(result.sessionId, prompt);
                    props.onClose?.();
                    navigateToSession(result.sessionId);
                } else if (result.type === 'error') {
                    await Clipboard.setStringAsync(prompt);
                    props.onClose?.();
                    const limitHit = parseConcurrencyLimitError(result.errorMessage, result.errorCode, result.rawErrorMessage);
                    if (limitHit) {
                        openConcurrencyLimitDialog({
                            machineId,
                            machineName: machine?.metadata?.displayName || machine?.metadata?.host || sharedMachine?.displayName || sharedMachine?.name || undefined,
                            isSharedMachine: Boolean(session.metadata?.sharedDevice),
                            limitError: limitHit,
                            actionKind: 'create',
                        });
                    } else {
                        Modal.alert(t('common.error'), result.errorMessage);
                    }
                }
            } finally {
                setBusy(null);
            }
        })();
    };

    const isZh = String(getCurrentLanguage()).toLowerCase().startsWith('zh');
    const isLatencyWarning = evaluation?.reason === 'latency';
    const title = isLatencyWarning
        ? (isZh
            ? `上下文较长 · ${formatCompactTokens(props.contextSize)}`
            : `Long context · ${formatCompactTokens(props.contextSize)}`)
        : (level === 'critical'
            ? t('lmc.workspace.contextCriticalTitle', { pct: percent })
            : t('lmc.workspace.contextWarnTitle', { pct: percent }));
    const warnBody = isLatencyWarning
        ? (isZh
            ? `当前上下文已达 ${formatCompactTokens(props.contextSize)}，虽然大窗口尚未满载，但继续堆叠会显著拖慢思考与响应速度。建议一键压缩上下文、开新承接会话，或在底部切换至较低思考档以提速。`
            : `Context has reached ${formatCompactTokens(props.contextSize)} tokens. Even with window headroom remaining, long contexts noticeably slow replies. Compact now, start a fresh handoff, or switch to a lighter reasoning effort to speed up.`)
        : t('lmc.workspace.contextWarnBody');

    const detailLabel = t('agentInput.context.detailContext', {
        used: formatCompactTokens(props.contextSize),
        total: formatCompactTokens(props.contextWindow),
    });

    return (
        <UtilityDialog title={title} onClose={props.onClose} maxWidth={440} fitContent testID="context-health-dialog">
            <ScrollView style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={{ padding: 18, gap: 14 }}>
                <View style={{ gap: 8 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' }}>
                        <Text testID="context-health-detail-text" style={{ ...Typography.mono('semiBold'), fontSize: 13.5, color: theme.colors.text }}>
                            {detailLabel}
                        </Text>
                        <Text style={{ ...Typography.mono(), fontSize: 12, color: theme.colors.textSecondary }}>
                            {copy.remaining(100 - percent, formatCompactTokens(remainingTokens))}
                        </Text>
                    </View>
                    <View
                        testID="context-anatomy-bar"
                        accessibilityLabel={copy.title}
                        style={{ flexDirection: 'row', height: 9, borderRadius: 999, backgroundColor: theme.colors.divider, overflow: 'hidden' }}
                    >
                        {anatomy?.segments.filter((s) => s.key !== 'headroom' && s.tokens > 0).map((segment) => (
                            <View
                                key={segment.key}
                                testID={`context-anatomy-bar-${segment.key}`}
                                style={{ width: `${segment.share * 100}%`, height: '100%', backgroundColor: segmentStyle[segment.key].color }}
                            />
                        ))}
                    </View>
                </View>

                {anatomy && (
                    <View testID="context-anatomy" style={{ gap: 8 }}>
                        <Text style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default('semiBold') }}>{copy.title}</Text>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 8 }}>
                            {anatomy.segments.filter((s) => s.key === 'headroom' || s.tokens > 0).map((segment) => (
                                <View key={segment.key} testID={`context-anatomy-${segment.key}`} style={{ width: '50%', flexDirection: 'row', gap: 7, paddingRight: 8 }}>
                                    <View style={{ width: 8, height: 8, borderRadius: 2, marginTop: 4, backgroundColor: segmentStyle[segment.key].color }} />
                                    <View style={{ flex: 1, minWidth: 0 }}>
                                        <Text style={{ fontSize: 11.5, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>
                                            {segmentStyle[segment.key].label}
                                        </Text>
                                        <Text style={{ fontSize: 12.5, lineHeight: 17, color: theme.colors.text, ...Typography.mono('semiBold') }}>
                                            {`${segment.source === 'estimated' ? '~' : ''}${formatCompactTokens(segment.tokens)} · ${Math.round(segment.share * 100)}%`}
                                        </Text>
                                    </View>
                                </View>
                            ))}
                        </View>
                        {usageMetrics.length > 0 && (
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 4, borderTopWidth: 1, borderTopColor: theme.colors.divider, paddingTop: 8 }}>
                                {usageMetrics.map((metric) => (
                                    <View key={metric.label} style={{ width: '50%', flexDirection: 'row', justifyContent: 'space-between', gap: 6, paddingRight: 12 }}>
                                        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default() }}>{metric.label}</Text>
                                        <Text style={{ fontSize: 11.5, color: theme.colors.text, ...Typography.mono() }}>{formatCompactTokens(metric.value)}</Text>
                                    </View>
                                ))}
                            </View>
                        )}
                        <Text style={{ fontSize: 11, lineHeight: 16, color: colors.tertiary, ...Typography.default() }}>{copy.note}</Text>
                    </View>
                )}

                {inventoryPills.length > 0 && (
                    <View testID="context-inventory" style={{ gap: 6 }}>
                        <Text style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default('semiBold') }}>{copy.inventory}</Text>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                            {inventoryPills.map((pill) => (
                                <View key={pill} style={{ paddingHorizontal: 9, paddingVertical: 3, borderRadius: 999, borderWidth: 1, borderColor: colors.border }}>
                                    <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default() }}>{pill}</Text>
                                </View>
                            ))}
                        </View>
                    </View>
                )}

                {level !== 'healthy' && (
                    <View
                        style={{
                            borderRadius: 10,
                            paddingHorizontal: 12,
                            paddingVertical: 10,
                            backgroundColor: noticeBg,
                            flexDirection: 'row',
                            alignItems: 'flex-start',
                            gap: 8,
                        }}
                    >
                        <Ionicons
                            name={level === 'critical' ? 'alert-circle-outline' : 'information-circle-outline'}
                            size={16}
                            color={accent}
                            style={{ marginTop: 1 }}
                        />
                        <Text style={{ flex: 1, fontSize: 12.5, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default() }}>
                            {warnBody}
                        </Text>
                    </View>
                )}

                {(canCompact || canHandoff) && (
                    <View style={{ gap: 8, marginTop: 2 }}>
                        {canCompact && (
                            <Pressable
                                testID="context-health-compact"
                                disabled={busy !== null}
                                onPress={handleCompact}
                                style={({ pressed }) => ({
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    gap: 7,
                                    height: 38,
                                    paddingHorizontal: 16,
                                    borderRadius: 10,
                                    backgroundColor: colors.brand,
                                    opacity: pressed || busy !== null ? 0.8 : 1,
                                })}
                            >
                                <BusySlot busy={busy === 'compact'} color={colors.onBrand}><Ionicons name="contract-outline" size={15} color={colors.onBrand} /></BusySlot>
                                <Text numberOfLines={1} style={{ ...Typography.default('semiBold'), fontSize: 13.5, color: colors.onBrand, ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}) }}>
                                    {t('lmc.workspace.contextCompactNow')}
                                </Text>
                            </Pressable>
                        )}
                        {canHandoff && (
                            <Pressable
                                testID="context-health-handoff"
                                disabled={busy !== null}
                                onPress={handleHandoff}
                                style={({ pressed }) => ({
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    gap: 7,
                                    height: 38,
                                    paddingHorizontal: 16,
                                    borderRadius: 10,
                                    borderWidth: 1,
                                    borderColor: colors.border,
                                    backgroundColor: theme.colors.surfaceHigh,
                                    opacity: pressed || busy !== null ? 0.8 : 1,
                                })}
                            >
                                <BusySlot busy={busy === 'handoff'} color={theme.colors.text}><Ionicons name="sparkles-outline" size={15} color={theme.colors.text} /></BusySlot>
                                <Text numberOfLines={1} style={{ ...Typography.default('semiBold'), fontSize: 13.5, color: theme.colors.text, ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}) }}>
                                    {t('lmc.workspace.contextNewHandoff')}
                                </Text>
                            </Pressable>
                        )}
                    </View>
                )}
            </ScrollView>
        </UtilityDialog>
    );
});

export function openContextHealthDialog(props: Omit<ContextHealthDialogProps, 'onClose'>) {
    Modal.show({
        component: ContextHealthDialog,
        props,
        blurBackdrop: true,
    });
}
