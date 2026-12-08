import * as React from 'react';
import { ActivityIndicator, Platform, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { Modal } from '@/modal';
import { sync } from '@/sync/sync';
import { storage, useSession, useSessionMessages } from '@/sync/storage';
import { machineSpawnNewSession } from '@/sync/ops';
import { isMachineOnline } from '@/utils/machineUtils';
import { getSessionName } from '@/utils/sessionUtils';
import { useNavigateToSession } from '@/hooks/useNavigateToSession';
import { buildHandoffSummaryPrompt, evaluateContextHealth } from '@/utils/lmc/contextHealth';
import { UtilityDialog } from './UtilityDialog';
import { lmcColors } from './lmcColors';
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

function resolveSpawnAgent(flavor?: string | null): 'codex' | 'claude' | 'gemini' | 'openclaw' | 'agy' | undefined {
    if (flavor === 'claude' || flavor === 'codex' || flavor === 'gemini' || flavor === 'openclaw' || flavor === 'agy') {
        return flavor;
    }
    return undefined;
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
                const machineId = session.metadata?.machineId;
                const directory = session.metadata?.path;
                const machine = machineId ? storage.getState().machines[machineId] : null;
                const agent = resolveSpawnAgent(session.metadata?.flavor);
                if (!machineId || !directory || !machine || !isMachineOnline(machine) || !agent) {
                    await Clipboard.setStringAsync(prompt);
                    props.onClose?.();
                    Modal.alert(t('lmc.workspace.contextNewHandoff'), t('lmc.workspace.branchUnavailable'));
                    return;
                }
                const result = await machineSpawnNewSession({
                    machineId,
                    directory,
                    agent,
                    permissionMode: session.permissionMode ?? undefined,
                    modelMode: session.modelMode ?? undefined,
                    effortLevel: session.effortLevel ?? undefined,
                    parentSessionId: props.sessionId,
                    title: `${title} · Handoff`,
                });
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
                            machineName: machine.metadata?.displayName || machine.metadata?.host || undefined,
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

    const title = level === 'critical'
        ? t('lmc.workspace.contextCriticalTitle', { pct: percent })
        : t('lmc.workspace.contextWarnTitle', { pct: percent });

    const detailLabel = t('agentInput.context.detailContext', {
        used: formatCompactTokens(props.contextSize),
        total: formatCompactTokens(props.contextWindow),
    });

    return (
        <UtilityDialog title={title} onClose={props.onClose} maxWidth={420} fitContent testID="context-health-dialog">
            <View style={{ padding: 18, gap: 14 }}>
                <View style={{ gap: 8 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' }}>
                        <Text testID="context-health-detail-text" style={{ ...Typography.mono('semiBold'), fontSize: 13.5, color: theme.colors.text }}>
                            {detailLabel}
                        </Text>
                        <Text style={{ ...Typography.mono(), fontSize: 12, color: theme.colors.textSecondary }}>
                            {`${100 - percent}% · ${formatCompactTokens(remainingTokens)} left`}
                        </Text>
                    </View>
                    <View style={{ height: 7, borderRadius: 999, backgroundColor: theme.colors.divider, overflow: 'hidden' }}>
                        <View style={{ width: `${Math.max(2, Math.min(100, percent))}%`, height: '100%', borderRadius: 999, backgroundColor: accent }} />
                    </View>
                    {(props.inputTokens !== undefined || props.outputTokens !== undefined) && (
                        <Text style={{ ...Typography.mono(), fontSize: 11.5, color: theme.colors.textSecondary }}>
                            {`In ${formatCompactTokens(props.inputTokens ?? 0)} · Out ${formatCompactTokens(props.outputTokens ?? 0)} · Read ${formatCompactTokens(props.cacheRead ?? 0)} · Write ${formatCompactTokens(props.cacheCreation ?? 0)}`}
                        </Text>
                    )}
                </View>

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
                            {t('lmc.workspace.contextWarnBody')}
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
                                    backgroundColor: lmcColors(theme).brand,
                                    opacity: pressed || busy !== null ? 0.8 : 1,
                                })}
                            >
                                {busy === 'compact'
                                    ? <ActivityIndicator size="small" color="#FFFFFF" />
                                    : <Ionicons name="contract-outline" size={15} color="#FFFFFF" />}
                                <Text numberOfLines={1} style={{ ...Typography.default('semiBold'), fontSize: 13.5, color: '#FFFFFF', ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}) }}>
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
                                {busy === 'handoff'
                                    ? <ActivityIndicator size="small" color={theme.colors.text} />
                                    : <Ionicons name="sparkles-outline" size={15} color={theme.colors.text} />}
                                <Text numberOfLines={1} style={{ ...Typography.default('semiBold'), fontSize: 13.5, color: theme.colors.text, ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}) }}>
                                    {t('lmc.workspace.contextNewHandoff')}
                                </Text>
                            </Pressable>
                        )}
                    </View>
                )}
            </View>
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
