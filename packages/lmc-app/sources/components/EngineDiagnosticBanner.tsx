import { Text } from '@/components/StyledText';
import * as React from 'react';
import { View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { useUnistyles } from 'react-native-unistyles';
import { useSession, useSessionMessages } from '@/sync/storage';
import { engineDiagnosticNotice, latestRunningTool, quietStretch, type QuietKind } from '@/sync/engineDiagnosticNotice';
import { lmcSurfaceBorder } from '@/components/lmc/elevation';
import { t } from '@/text';
import { supportsNativeAppApproval } from '@/sync/nativeAppApproval';
import { useNativeAppApproval } from '@/hooks/useNativeAppApproval';
import { NativeAppApprovalCard } from './NativeAppApprovalCard';
import { openClaudeNative } from './ClaudeNativeDialog';

const ATTENTION = '#D97706';

function quietText(quiet: { kind: QuietKind; tool?: string; helpers: number }): { title: string; body: string } {
    const tool = quiet.tool ?? '';
    switch (quiet.kind) {
        case 'approval': return { title: t('lmc.diagnostics.quietApprovalTitle'), body: t('lmc.diagnostics.quietApprovalBody') };
        case 'waiting': return { title: t('lmc.diagnostics.quietWaitingTitle'), body: t('lmc.diagnostics.quietWaitingBody', { tool }) };
        case 'tool': return { title: t('lmc.diagnostics.quietToolTitle'), body: t('lmc.diagnostics.quietToolBody', { tool }) };
        case 'helpers': return { title: t('lmc.diagnostics.quietHelpersTitle'), body: t('lmc.diagnostics.quietHelpersBody', { count: quiet.helpers }) };
        default: return { title: t('lmc.diagnostics.quietHelpersTitle'), body: t('lmc.diagnostics.quietSilentBody') };
    }
}

export function EngineDiagnosticBanner({ sessionId, maxWidth, visible = true }: { sessionId: string; maxWidth?: number | string; visible?: boolean }) {
    const session = useSession(sessionId);
    const { messages } = useSessionMessages(sessionId);
    const { theme } = useUnistyles();
    const diagnostics = session?.agentState?.engineDiagnostics;
    const nativeSupported = supportsNativeAppApproval(session);
    const approval = useNativeAppApproval(sessionId, nativeSupported && visible, !!session?.active);
    const working = !!session?.active && !!session?.thinking;
    const running = React.useMemo(() => working ? latestRunningTool(messages) : null, [working, messages]);
    const [now, setNow] = React.useState(Date.now);
    const ticking = !!diagnostics?.noProgress || running?.kind === 'approval';
    React.useEffect(() => {
        if (!ticking) return;
        setNow(Date.now());
        const timer = setInterval(() => setNow(Date.now()), running?.kind === 'approval' ? 5_000 : 15_000);
        return () => clearInterval(timer);
    }, [ticking, diagnostics?.noProgress?.since, running?.kind, running?.since]);
    const notice = engineDiagnosticNotice(diagnostics, now);
    const quiet = quietStretch(notice?.noProgress, running, now);
    if (approval.prompt) return <NativeAppApprovalCard sessionId={sessionId} state={approval} respond={approval.respond} maxWidth={maxWidth} />;
    if (!notice && !quiet) return null;
    const color = { color: theme.colors.text };
    const secondary = { color: theme.colors.textSecondary, fontSize: 13, lineHeight: 19 };
    const host = session?.metadata?.host ?? t('lmc.diagnostics.engineMac');
    const text = quiet ? quietText(quiet) : null;
    const needsPerson = quiet?.kind === 'approval' || quiet?.kind === 'silent' || notice?.systemPrompt?.status === 'detected';
    // Only a detected dialog is something to act on here; "none" is noise, and
    // the other states matter only when a delivery is the thing in doubt.
    const prompt = notice?.systemPrompt;
    const promptLine = !prompt ? null
        : prompt.status === 'detected' ? t('lmc.diagnostics.systemPrompt', { host })
            : !notice?.delivery || prompt.status === 'none' ? null
                : prompt.status === 'unsupported' ? t('lmc.diagnostics.unsupported') : t('lmc.diagnostics.unknown');
    return (
        <View accessibilityLiveRegion="polite" style={{ width: '100%', maxWidth: maxWidth as any, paddingHorizontal: 14, paddingVertical: 12, gap: 6, borderRadius: 16, backgroundColor: theme.colors.surface, ...lmcSurfaceBorder(theme) }}>
            {quiet && text && <>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: needsPerson ? ATTENTION : theme.colors.textSecondary, opacity: needsPerson ? 1 : 0.55 }} />
                    <Text numberOfLines={2} style={[color, { flex: 1, fontSize: 14, lineHeight: 20, fontWeight: '600' }]}>{text.title}</Text>
                    <Text style={[secondary, { fontVariant: ['tabular-nums'] }]}>{t('lmc.diagnostics.quietElapsed', { minutes: quiet.minutes })}</Text>
                </View>
                <Text style={secondary}>{text.body}</Text>
            </>}
            {notice?.delivery && <Text style={color}>{notice.delivery.reason === 'unresponsive'
                ? t('lmc.diagnostics.unresponsive') : t('lmc.diagnostics.unconfirmed')}</Text>}
            {notice?.nativeExit && <Text style={color}>{t('lmc.diagnostics.nativeExit')}</Text>}
            {promptLine && <Text style={[secondary, prompt?.status === 'detected' ? { color: ATTENTION } : null]}>{promptLine}</Text>}
            {nativeSupported && <Pressable accessibilityRole="button" disabled={approval.unavailable} onPress={() => openClaudeNative(sessionId)}
                accessibilityLabel={quiet?.kind === 'approval' ? t('lmc.diagnostics.quietApprovalOpen') : t('localFeatures.nativeApprovalOpen')}
                style={{ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingRight: 12, opacity: approval.unavailable ? 0.45 : 1 }}>
                <Text style={[color, { fontSize: 13, lineHeight: 19, fontWeight: '600' }]}>{quiet?.kind === 'approval' ? t('lmc.diagnostics.quietApprovalOpen') : t('localFeatures.nativeApprovalOpen')}</Text>
            </Pressable>}
            {!nativeSupported && session?.metadata?.flavor === 'claude' && session.metadata.claudeNativeActive &&
                <Text style={secondary}>{t('localFeatures.loginErrorUpgrade')}</Text>}
        </View>
    );
}
