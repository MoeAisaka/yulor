import * as React from 'react';
import { useRouter } from 'expo-router';
import { useNavigateToSession } from '@/hooks/useNavigateToSession';
import { useNewSessionDraft } from '@/hooks/useNewSessionDraft';
import { useStartSessionFromDraft } from '@/hooks/useStartSessionFromDraft';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { createClusterSession } from '@/sync/apiCluster';
import { collectMachineChoices, findMachineChoice, resolveAgentMachine, resolveChoiceAgent } from '@/sync/machineChoices';
import { useAllMachines, useSharedCluster } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { mergeDraftInput } from '@/utils/lmc/briefingsViewModel';
import { isMachineOnline } from '@/utils/machineUtils';
import { markLoungeQuickAskUnsent, openLoungeQuickAsk } from './loungeQuickAskStore';

const CLUSTER_ENGINE_PREFERENCE = ['agy', 'claude', 'codex'] as const;
export type AskOptions = {
    /** The question as the person would put it, when `question` carries reference material as well. */
    displayQuestion?: string;
};
type ClusterEngine = (typeof CLUSTER_ENGINE_PREFERENCE)[number];

/**
 * Starts a chat from a question with nothing to configure: the last computer used if it is on,
 * otherwise any own computer that is on, otherwise the account's shared compute cluster (so
 * executives on cluster-backed workspaces launch in one tap). If none is reachable, the question
 * waits on `/new`.
 *
 * `floating` keeps the reader where they are and opens the Quick Ask card, so it needs
 * `LoungeQuickAskOverlay` on the same screen; `navigate` goes to the chat itself.
 */
export function useExecutiveAsk({ mode = 'floating' }: { mode?: 'floating' | 'navigate' } = {}) {
    const router = useRouter();
    const navigateToSession = useNavigateToSession();
    const machines = useAllMachines({ includeOffline: true });
    const sharedCluster = useSharedCluster();
    const currentAccount = useCurrentLmcAccount();
    const { startSession, isStarting } = useStartSessionFromDraft();
    const [pending, setPending] = React.useState<string | null>(null);
    const busy = React.useRef(false);

    const ask = React.useCallback(async (question: string, key: string, options?: AskOptions): Promise<boolean> => {
        const text = question.trim();
        if (!text || busy.current) return false;
        const float = (sessionId: string) => openLoungeQuickAsk({ sessionId, displayQuestion: options?.displayQuestion?.trim() || text });
        busy.current = true;
        setPending(key);
        const draft = useNewSessionDraft.getState();
        const before = { input: draft.input, attachments: draft.attachments };
        const fallback = () => {
            useNewSessionDraft.setState({ attachments: before.attachments });
            useNewSessionDraft.getState().setInput(mergeDraftInput(text, before.input));
            router.push('/new');
            return false;
        };
        try {
            const choices = collectMachineChoices(machines);
            const preferred = findMachineChoice(choices, draft.selectedMachineId);
            const target = [...(preferred ? [preferred] : []), ...choices]
                .map((choice) => ({ choice, machine: resolveAgentMachine(choice, resolveChoiceAgent(choice, draft.agentType)) }))
                .find(({ machine }) => machine && isMachineOnline(machine));
            if (target?.machine) {
                if (target.choice !== preferred) {
                    draft.setMachineId(target.choice.id);
                    draft.setPath(target.machine.metadata?.defaultWorkspaceDir ?? null);
                }
                // Files and a branch picked for another task do not belong to this question.
                draft.setSessionType('simple');
                draft.setWorktreeKey(null);
                draft.setAttachments([]);
                draft.setInput(text);
                if (!await (mode === 'floating' ? startSession({ skipNavigate: true, onSessionCreated: float }) : startSession())) return fallback();
                draft.setInput(before.input);
                draft.setAttachments(before.attachments);
                return true;
            }
            // Cluster-backed executive accounts have no owned machine: launch straight on an authorized cluster engine.
            if (sharedCluster?.enabled && sharedCluster.onlineNodeCount > 0) {
                const workerOnly = currentAccount.isAdmin
                    ? new Set<string>()
                    : new Set(currentAccount.effectivePolicy?.modelPolicy?.workerOnlyEngines ?? []);
                const availableSet = new Set<string>(sharedCluster.availableEngines ?? []);
                const candidateEngines = (sharedCluster.allowedEngines ?? []).filter(
                    (eng) => (CLUSTER_ENGINE_PREFERENCE as readonly string[]).includes(eng)
                        && !workerOnly.has(eng)
                        && (availableSet.size === 0 || availableSet.has(eng)),
                ) as ClusterEngine[];
                const preferredEngine = (candidateEngines as readonly string[]).includes(draft.agentType)
                    ? (draft.agentType as ClusterEngine)
                    : CLUSTER_ENGINE_PREFERENCE.find((eng) => candidateEngines.includes(eng));
                if (preferredEngine) {
                    const created = await createClusterSession({
                        requestId: `exec-ask-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
                        engine: preferredEngine,
                        project: 'default',
                    });
                    if (created?.sessionId) {
                        // Once the cluster session exists, open it directly and never fall back to /new
                        // (falling back would orphan the created session and risk duplicate sends).
                        await sync.refreshSessions().catch(() => {});
                        if (mode === 'floating') float(created.sessionId);
                        else navigateToSession(created.sessionId);
                        try {
                            await sync.sendMessage(created.sessionId, text);
                        } catch {
                            // The card holds the question and offers to send it again.
                            if (mode === 'floating') {
                                markLoungeQuickAskUnsent(created.sessionId, text);
                                return true;
                            }
                            const { showToast } = await import('../Toast');
                            const { isZh } = await import('./loungeTheme');
                            showToast(isZh() ? '会话已创建，首条消息发送超时，请在会话内重试' : 'Chat opened, but the first message timed out. Send it again here.', 'error');
                        }
                        return true;
                    }
                }
            }
            return fallback();
        } catch {
            return fallback();
        } finally {
            busy.current = false;
            setPending(null);
        }
    }, [currentAccount.effectivePolicy?.modelPolicy?.workerOnlyEngines, currentAccount.isAdmin, machines, mode, navigateToSession, router, sharedCluster, startSession]);

    return { ask, pending: pending ?? (isStarting ? 'starting' : null) };
}
export type ExecutiveAsk = ReturnType<typeof useExecutiveAsk>;
