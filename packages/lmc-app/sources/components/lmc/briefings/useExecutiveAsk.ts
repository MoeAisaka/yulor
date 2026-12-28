import * as React from 'react';
import type { ModelCatalogs } from 'lmc-wire';
import { randomUUID } from 'expo-crypto';
import { useRouter } from 'expo-router';
import { useNavigateToSession } from '@/hooks/useNavigateToSession';
import { useNewSessionDraft } from '@/hooks/useNewSessionDraft';
import { useStartSessionFromDraft } from '@/hooks/useStartSessionFromDraft';
import type { AccountRole } from '@/sync/apiAccounts';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { fetchBriefingQuickAskContext, warmBriefingQuickAsk, type BriefingQuickAskFocus } from '@/sync/apiBriefings';
import { createClusterSession } from '@/sync/apiCluster';
import { collectMachineChoices, findMachineChoice, resolveAgentMachine } from '@/sync/machineChoices';
import { storage, useAllMachines, useSharedCluster } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { mergeDraftInput } from '@/utils/lmc/briefingsViewModel';
import { isQuickAskSessionPromoted, markLoungeQuickAskUnsent, noteLoungeQuickAskSent, openLoungeQuickAsk, useLoungeQuickAskStore } from './loungeQuickAskStore';
import { isZh } from './loungeTheme';
import { canMachineRunQuickAskGemini, resolveDeepChatGeminiProfile, resolveQuickAskGeminiProfile } from './quickAskModel';
import { QUICK_ASK_SLOW_MS, turnMessages, unansweredSince } from './quickAskView';

/** Quick Ask and Reading Room interpretations strictly use Gemini (`agy`), never Codex or Claude. */
const CLUSTER_ENGINE_PREFERENCE = ['agy'] as const;
/** The server lets a Quick Ask chat grow no longer than this either. */
const WARM_MAX_SEQ = 40;
/** The server answers in a fraction of this; a question never waits longer for its evidence. */
const CONTEXT_WAIT_MS = 3_000;
const PREWARM_DELAY_MS = 600;
/** How far this clock and the server's may be apart. */
const CLOCK_SLACK_MS = 30_000;

export type AskOptions = {
    /** The question as the person would put it, when `question` carries reference material as well. */
    displayQuestion?: string;
    /** What it is about, so the server can put the evidence together. */
    issueId?: string;
    resourceId?: string;
    focusKind?: BriefingQuickAskFocus;
    /** `question` already holds all of its evidence, some of which the server would not find again. */
    complete?: boolean;
    /** Not in a chat that is already there. */
    forceNew?: boolean;
};
type ClusterEngine = (typeof CLUSTER_ENGINE_PREFERENCE)[number];

const messagesOf = (sessionId: string) => storage.getState().sessionMessages[sessionId]?.messages ?? [];

/** Still at work, waiting for a person, or handed a question a moment ago that it has not picked up. */
function occupied(sessionId: string): boolean {
    const session = storage.getState().sessions[sessionId];
    if (session?.thinking === true || Object.keys(session?.agentState?.requests ?? {}).length > 0) return true;
    const { turn } = useLoungeQuickAskStore.getState();
    return turn?.sessionId === sessionId && Date.now() - turn.askedAt < QUICK_ASK_SLOW_MS
        && unansweredSince(turnMessages(messagesOf(sessionId), turn).messages, turn.askedAt) !== null;
}
const isReusableQuickAskSession = (sessionId: string): boolean => {
    if (isQuickAskSessionPromoted(sessionId)) return false;
    const session = storage.getState().sessions[sessionId];
    if (!session?.active || occupied(sessionId)) return false;
    const flavor = session.metadata?.flavor;
    if (flavor && flavor !== 'agy') return false;
    const effort = session.effortLevel ?? session.metadata?.effortLevel;
    return effort !== 'high' && effort !== 'xhigh';
};

const refresh = () => sync.refreshSessions().catch(() => {});

/** A cluster chat ready for a question, or `null` where the server has none to give. */
async function acquireWarm(forceNew: boolean): Promise<string | null> {
    const cached = useLoungeQuickAskStore.getState().warmSessionId;
    if (!forceNew && cached && isReusableQuickAskSession(cached) && storage.getState().sessions[cached].seq < WARM_MAX_SEQ) return cached;
    let warm = await warmBriefingQuickAsk(forceNew ? { engine: 'agy', forceNew: true } : { engine: 'agy' });
    if (warm.mode !== 'cluster' || !warm.sessionId) return null;
    if (!storage.getState().sessions[warm.sessionId]) await refresh();
    if (!forceNew && (occupied(warm.sessionId) || isQuickAskSessionPromoted(warm.sessionId))) {
        warm = await warmBriefingQuickAsk({ engine: 'agy', forceNew: true });
        if (warm.mode !== 'cluster' || !warm.sessionId) return null;
        await refresh();
    }
    useLoungeQuickAskStore.setState({ warmSessionId: warm.sessionId });
    return warm.sessionId;
}

let warming: Promise<string | null> | null = null;
/** Gets a chat ready before anybody asks. Says nothing when it cannot. */
export function warmQuickAsk(): Promise<string | null> {
    if (warming) return warming;
    const task = acquireWarm(false).catch(() => null).finally(() => { if (warming === task) warming = null; });
    warming = task;
    return task;
}

/** Once per visit, a moment after the page is there. */
export function useBriefingQuickAskWarm(ready: boolean): void {
    const cluster = useSharedCluster();
    const { canViewBriefings } = useCurrentLmcAccount();
    const on = ready && canViewBriefings && cluster?.enabled === true && cluster.onlineNodeCount > 0;
    const done = React.useRef(false);
    React.useEffect(() => {
        if (!on || done.current) return;
        const timer = setTimeout(() => { done.current = true; void warmQuickAsk(); }, PREWARM_DELAY_MS);
        return () => clearTimeout(timer);
    }, [on]);
}

/** The question with the server's evidence, or `null` on an older server, without access or when it takes too long. */
async function serverPrompt(question: string, { issueId, resourceId, focusKind }: AskOptions): Promise<string | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const context = await Promise.race([
            fetchBriefingQuickAskContext({ question, ...(issueId ? { issueId } : {}), ...(resourceId ? { resourceId } : {}), ...(focusKind ? { focusKind } : {}), lang: isZh() ? 'zh' : 'en' }),
            new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), CONTEXT_WAIT_MS); }),
        ]);
        // Asked about one document that the server could not read: what the page has says more.
        if (!context || (resourceId && !context.sourcesUsed.includes('focused_resource'))) return null;
        return context.prompt.trim() || null;
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

/** Puts the question on the card and sends it. The card keeps it when it does not leave. */
function askOnCard(sessionId: string, displayQuestion: string, fresh: boolean): (prompt: Promise<string>) => Promise<void> {
    const anchorId = randomUUID();
    const before = fresh ? [] : messagesOf(sessionId);
    openLoungeQuickAsk({
        sessionId, displayQuestion,
        turn: {
            anchorId, ignoredMessageIds: before.map((message) => message.id),
            // Whatever is loaded marks the end of the past; with nothing loaded, the clock does.
            floorCreatedAt: fresh ? 0 : before.length > 0 ? Math.max(...before.map((message) => message.createdAt)) : Date.now() - CLOCK_SLACK_MS,
        },
    });
    return async (prompt) => {
        const text = await prompt;
        noteLoungeQuickAskSent(anchorId, text);
        try {
            await sync.sendMessage(sessionId, text, { clientMessageId: anchorId, displayText: displayQuestion });
        } catch {
            // Another question may be on the card by now.
            if (useLoungeQuickAskStore.getState().turn?.anchorId === anchorId) markLoungeQuickAskUnsent(sessionId, text);
        }
    };
}

/**
 * Starts a chat from a question with nothing to configure.
 *
 * `floating` keeps the reader where they are and opens the Quick Ask card, so it needs
 * `LoungeQuickAskOverlay` on the same screen. It asks the cluster first, whose Quick Ask chats are
 * light and already running, also for someone with a computer of their own; without a cluster the
 * own computer answers, in the chat of the last question if that is free. The server's evidence is
 * put together meanwhile.
 *
 * `navigate` goes to the chat itself: the last computer used if it is on, otherwise any own computer
 * that is on, otherwise the cluster. If nothing can take it, the question waits on `/new`.
 */
export type ConfidentialClusterCandidate = {
    engine: ClusterEngine;
    modelMode: string;
    effortLevel?: string | null;
};

/**
 * Single authoritative check shared by `ExecutiveLounge` (badge visibility) and
 * `useExecutiveAsk` (launcher): returns the exact confidential Gemini cluster profile
 * when an executive account can genuinely launch a server-enforced confidential cluster
 * session, or `null` otherwise (preventing false promises or silent downgrades).
 */
export function resolveConfidentialClusterCandidate(input: {
    sharedCluster: ReturnType<typeof useSharedCluster>;
    account: {
        canViewBriefings?: boolean;
        isAdmin?: boolean;
        role?: AccountRole | null;
        effectivePolicy?: ReturnType<typeof useCurrentLmcAccount>['effectivePolicy'];
    };
    mode?: 'floating' | 'navigate';
}): ConfidentialClusterCandidate | null {
    const { sharedCluster, account, mode = 'floating' } = input;
    if (!account.canViewBriefings) return null;
    if (sharedCluster?.enabled !== true || sharedCluster.onlineNodeCount <= 0) return null;
    const accountRole = account.isAdmin ? 'admin' : account.role;
    const workerOnly = account.isAdmin
        ? new Set<string>()
        : new Set(account.effectivePolicy?.modelPolicy?.workerOnlyEngines ?? []);
    const availableSet = new Set<string>(sharedCluster.availableEngines ?? []);
    const candidateEngines = (sharedCluster.allowedEngines ?? []).filter(
        (eng) => (CLUSTER_ENGINE_PREFERENCE as readonly string[]).includes(eng)
            && !workerOnly.has(eng)
            && (availableSet.size === 0 || availableSet.has(eng)),
    ) as ClusterEngine[];
    const preferredEngine = CLUSTER_ENGINE_PREFERENCE.find((eng) => candidateEngines.includes(eng));
    if (!preferredEngine) return null;
    const clusterCatalogs = (sharedCluster.modelCatalogs as ModelCatalogs | undefined) ?? null;
    const clusterProfile = mode === 'floating'
        ? resolveQuickAskGeminiProfile({
            modelCatalogs: clusterCatalogs,
            policy: account.effectivePolicy,
            accountRole,
        })
        : resolveDeepChatGeminiProfile({
            modelCatalogs: clusterCatalogs,
            policy: account.effectivePolicy,
            accountRole,
        });
    if (!clusterProfile.modelMode) return null;
    return {
        engine: preferredEngine,
        modelMode: clusterProfile.modelMode,
        effortLevel: clusterProfile.effortLevel,
    };
}

export function useExecutiveAsk({ mode = 'floating' }: { mode?: 'floating' | 'navigate' } = {}) {
    const router = useRouter();
    const navigateToSession = useNavigateToSession();
    const machines = useAllMachines({ includeOffline: true });
    const sharedCluster = useSharedCluster();
    const currentAccount = useCurrentLmcAccount();
    // The server keeps both Quick Ask endpoints for the Reading Room; everybody else would only be refused.
    const { canViewBriefings } = currentAccount;
    const { startSession, isStarting } = useStartSessionFromDraft();
    const [pending, setPending] = React.useState<string | null>(null);
    const busy = React.useRef(false);

    const ask = React.useCallback(async (question: string, key: string, options?: AskOptions): Promise<boolean> => {
        const text = question.trim();
        if (!text || busy.current) return false;
        const floating = mode === 'floating';
        const shown = options?.displayQuestion?.trim() || text;
        const forceNew = options?.forceNew === true;
        busy.current = true;
        setPending(key);
        const draft = useNewSessionDraft.getState();
        const { input, attachments, selectedMachineId, selectedPath, sessionType, worktreeKey } = draft;
        const before = { input, attachments };
        // What the person had set up for a chat of their own; this question only borrows the draft.
        const setup = { selectedMachineId, selectedPath, sessionType, worktreeKey };
        let borrowed = false;
        const giveBack = () => {
            if (!borrowed) return;
            borrowed = false;
            const current = useNewSessionDraft.getState();
            // In this order: choosing a computer clears the folder, and choosing a folder clears the branch.
            current.setMachineId(setup.selectedMachineId);
            current.setPath(setup.selectedPath);
            current.setSessionType(setup.sessionType);
            current.setWorktreeKey(setup.worktreeKey);
        };
        const fallback = () => {
            giveBack();
            useNewSessionDraft.setState({ attachments: before.attachments });
            useNewSessionDraft.getState().setInput(mergeDraftInput(text, before.input));
            router.push('/new');
            return false;
        };
        try {
            const clusterOn = sharedCluster?.enabled === true && sharedCluster.onlineNodeCount > 0;
            const accountRole = currentAccount.isAdmin ? 'admin' : currentAccount.role;
            const confidentialCandidate = resolveConfidentialClusterCandidate({
                sharedCluster,
                account: currentAccount,
                mode,
            });
            const mustStayConfidential = Boolean(confidentialCandidate);
            // On its way while a chat is found for it.
            const prompt = floating && !options?.complete && canViewBriefings ? serverPrompt(shown, options ?? {}).then((found) => found ?? text) : Promise.resolve(text);
            const launchClusterGemini = async (confidential: boolean): Promise<boolean> => {
                if (!clusterOn) return false;
                const candidate = confidential
                    ? confidentialCandidate
                    : (() => {
                        const workerOnly = currentAccount.isAdmin
                            ? new Set<string>()
                            : new Set(currentAccount.effectivePolicy?.modelPolicy?.workerOnlyEngines ?? []);
                        const availableSet = new Set<string>(sharedCluster.availableEngines ?? []);
                        const candidateEngines = (sharedCluster.allowedEngines ?? []).filter(
                            (eng) => (CLUSTER_ENGINE_PREFERENCE as readonly string[]).includes(eng)
                                && !workerOnly.has(eng)
                                && (availableSet.size === 0 || availableSet.has(eng)),
                        ) as ClusterEngine[];
                        const preferredEngine = CLUSTER_ENGINE_PREFERENCE.find((eng) => candidateEngines.includes(eng));
                        if (!preferredEngine) return null;
                        const clusterCatalogs = (sharedCluster.modelCatalogs as ModelCatalogs | undefined) ?? null;
                        const clusterProfile = floating
                            ? resolveQuickAskGeminiProfile({ modelCatalogs: clusterCatalogs, policy: currentAccount.effectivePolicy, accountRole })
                            : resolveDeepChatGeminiProfile({ modelCatalogs: clusterCatalogs, policy: currentAccount.effectivePolicy, accountRole });
                        return clusterProfile.modelMode ? { engine: preferredEngine, modelMode: clusterProfile.modelMode, effortLevel: clusterProfile.effortLevel } : null;
                    })();
                if (!candidate) return false;
                const created = await createClusterSession({
                    requestId: `exec-ask-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
                    engine: candidate.engine,
                    project: 'default',
                    modelMode: candidate.modelMode,
                    ...(candidate.effortLevel ? { effortLevel: candidate.effortLevel } : {}),
                    ...(confidential ? { confidential: true } : {}),
                });
                if (!created?.sessionId) return false;
                // Once the cluster session exists, open it directly and never fall back to /new
                // (falling back would orphan the created session and risk duplicate sends).
                await sync.refreshSessions().catch(() => {});
                if (floating) {
                    await askOnCard(created.sessionId, shown, true)(prompt);
                    return true;
                }
                navigateToSession(created.sessionId);
                try {
                    await sync.sendMessage(created.sessionId, text);
                } catch {
                    const { showToast } = await import('../Toast');
                    showToast(isZh() ? '会话已创建，首条消息发送超时，请在会话内重试' : 'Chat opened, but the first message timed out. Send it again here.', 'error');
                }
                return true;
            };
            const notifyConfidentialUnavailable = async (): Promise<false> => {
                const { showToast } = await import('../Toast');
                showToast(
                    isZh()
                        ? '专属机密会话暂时不可用，未自动降级为普通会话，请稍后重试'
                        : 'Confidential session is temporarily unavailable and was not downgraded to a regular chat. Please retry.',
                    'error',
                );
                return false;
            };
            if (mustStayConfidential) {
                if (floating) {
                    // One that is being warmed up right now is for this question.
                    if (warming && !forceNew) await warming;
                    const sessionId = await acquireWarm(forceNew).catch(() => null);
                    if (sessionId) {
                        await askOnCard(sessionId, shown, false)(prompt);
                        return true;
                    }
                }
                try {
                    if (await launchClusterGemini(true)) return true;
                } catch {
                    return await notifyConfidentialUnavailable();
                }
                // Never silently downgrade an executive confidential launch onto an unencrypted owned machine or /new.
                return await notifyConfidentialUnavailable();
            }
            const choices = collectMachineChoices(machines);
            const preferred = findMachineChoice(choices, draft.selectedMachineId);
            const target = [...(preferred ? [preferred] : []), ...choices]
                .map((choice) => ({ choice, machine: resolveAgentMachine(choice, 'agy') }))
                .find(({ machine }) => canMachineRunQuickAskGemini(machine));
            if (target?.machine) {
                const ownKey = `${target.machine.id}:agy`;
                const own = useLoungeQuickAskStore.getState().ownWarm;
                if (floating && !forceNew && own?.key === ownKey && isReusableQuickAskSession(own.sessionId)) {
                    await askOnCard(own.sessionId, shown, false)(prompt);
                    return true;
                }
                const geminiProfile = floating
                    ? resolveQuickAskGeminiProfile({
                        machine: target.machine,
                        policy: currentAccount.effectivePolicy,
                        accountRole,
                    })
                    : resolveDeepChatGeminiProfile({
                        machine: target.machine,
                        policy: currentAccount.effectivePolicy,
                        accountRole,
                    });
                if (geminiProfile.modelMode) {
                    borrowed = true;
                    if (target.choice !== preferred) {
                        draft.setMachineId(target.choice.id);
                        draft.setPath(target.machine.metadata?.defaultWorkspaceDir ?? null);
                    }
                    // Files and a branch picked for another task do not belong to this question.
                    draft.setSessionType('simple');
                    draft.setWorktreeKey(null);
                    draft.setAttachments([]);
                    let send: ReturnType<typeof askOnCard> | null = null;
                    // The card sends it itself, so the chat can start before the evidence is there.
                    draft.setInput(floating ? '' : text);
                    const started = await (floating
                        ? startSession({
                            skipNavigate: true,
                            agentOverride: 'agy',
                            modelOverride: geminiProfile.modelMode,
                            ...(geminiProfile.effortLevel ? { effortOverride: geminiProfile.effortLevel } : {}),
                            onSessionCreated: (sessionId) => {
                                useLoungeQuickAskStore.setState({ ownWarm: { sessionId, key: ownKey } });
                                send = askOnCard(sessionId, shown, true);
                            },
                        })
                        : startSession({
                            agentOverride: 'agy',
                            modelOverride: geminiProfile.modelMode,
                            ...(geminiProfile.effortLevel ? { effortOverride: geminiProfile.effortLevel } : {}),
                        }));
                    if (!started) return fallback();
                    giveBack();
                    draft.setInput(before.input);
                    draft.setAttachments(before.attachments);
                    await (send as ReturnType<typeof askOnCard> | null)?.(prompt);
                    return true;
                }
            }
            // Cluster-backed accounts with no owned Gemini machine (or non-executive accounts) fall back to cluster Gemini (`agy`).
            if (clusterOn && !canViewBriefings && await launchClusterGemini(false)) {
                return true;
            }
            return fallback();
        } catch {
            return fallback();
        } finally {
            busy.current = false;
            setPending(null);
        }
    }, [canViewBriefings, currentAccount.effectivePolicy, currentAccount.isAdmin, currentAccount.role, machines, mode, navigateToSession, router, sharedCluster, startSession]);

    return { ask, pending: pending ?? (isStarting ? 'starting' : null) };
}
export type ExecutiveAsk = ReturnType<typeof useExecutiveAsk>;
