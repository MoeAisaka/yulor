import { findCatalogModel } from 'lmc-wire';
import { withModelCatalogs } from './modelCatalogMetadata';
import { resolveAgyCatalogDefaultEffort } from '@/components/modelModeOptions';
import { sessionCapabilities } from './sessionCapabilities';
import { storage } from './storage';
import { apiSocket } from './apiSocket';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { translateLmcServerMessage } from '@/utils/lmc/serverErrorText';
import { refreshProgress } from './sessionRefreshProgress';
import { openAutoReloadGate } from './autoMcpReloadState';
import { machineResumeSession, sessionSetAgentModes } from './ops';
import { resolveMessageModeMeta } from './messageMeta';
import { getSessionPolicyContext } from './accountPolicyContext';
import { isSwitchableEngine, mapPermissionMode, type SwitchableEngine } from './engineSwitch';
import { compileHandoff, formatHandoffBriefing } from './engineHandoff';
import { sync } from './sync';
const submitting = new Set<string>();

/** A model chosen alongside an engine, waiting for that engine to be the one running. */
const pendingEngineModel = new Map<string, { engine: SwitchableEngine; modelKey: string }>();

/** The model a switch in progress will apply on arrival, if one was chosen. */
export function peekPendingEngineModel(sessionId: string): { engine: SwitchableEngine; modelKey: string } | null {
    return pendingEngineModel.get(sessionId) ?? null;
}

/** Drop any held destination model when a failed or cancelled switch is abandoned. */
export function clearPendingEngineModel(sessionId: string): void {
    pendingEngineModel.delete(sessionId);
}

/**
 * Applies a model that was chosen along with an engine, once the session is
 * actually on that engine. A no-op at every other moment, including the whole
 * stretch between asking for the switch and the relaunch landing.
 */
export function applyPendingEngineModel(sessionId: string, flavor: string | null | undefined): void {
    const pending = pendingEngineModel.get(sessionId);
    if (!pending || pending.engine !== flavor) return;
    pendingEngineModel.delete(sessionId);
    sessionSetAgentModes(sessionId, { modelMode: pending.modelKey, effortLevel: null });
}

/**
 * Ask a session to relaunch its engine at the next idle boundary.
 *
 * The request carries nothing but the ask: both runners keep the model, effort
 * and — for Codex — the context limits they are already running with, so a
 * refresh is a restart rather than a reconfiguration. It used to carry Codex's
 * context window and service tier too, back when those were editable per
 * session; they are set at launch now.
 */
export type BackgroundWorkChoice = 'stop' | 'wait';

async function bestEffortRehydrateSessionIdentity(
    sessionId: string,
    session: {
        shared?: boolean;
        seq?: number;
        metadataVersion?: number;
        agentStateVersion?: number;
        metadata?: { machineId?: string; sharedDevice?: boolean } | null;
    },
): Promise<void> {
    if (session.shared || session.metadata?.sharedDevice) return;
    const machineId = session.metadata?.machineId;
    if (!machineId) return;
    if (typeof sync?.encryption?.getSessionReconnectKey !== 'function') return;
    if (typeof apiSocket?.machineRPC !== 'function') return;
    const reconnectKey = sync.encryption.getSessionReconnectKey(sessionId);
    if (!reconnectKey) return;
    try {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
            apiSocket.machineRPC<{ ok?: boolean; error?: string }, Record<string, unknown>>(
                machineId,
                'rehydrate-session-identity',
                {
                    sessionId,
                    encryptionKey: reconnectKey.encryptionKey,
                    encryptionVariant: reconnectKey.encryptionVariant,
                    seq: typeof session.seq === 'number' ? session.seq : 0,
                    metadataVersion: typeof session.metadataVersion === 'number' ? session.metadataVersion : -1,
                    agentStateVersion: typeof session.agentStateVersion === 'number' ? session.agentStateVersion : -1,
                },
            ),
            new Promise<void>((resolve) => { timer = setTimeout(resolve, 5_000); }),
        ]).finally(() => {
            if (timer) clearTimeout(timer);
        });
    } catch {
        // Best-effort: older daemons without rehydrate-session-identity fall through cleanly.
    }
}

/** Set only by the reload a message triggers on its way out; a refresh somebody asked for carries neither. */
export interface RefreshSessionOptions {
    autoReload?: boolean;
    expectedMcpRevision?: string;
}

export type RefreshSkipReason = 'preflight_failed' | 'local_mode' | 'session_busy' | 'already_current';

export interface RefreshSessionResult {
    status?: string;
    /** With `status: 'skipped'`: the session was left running as it was. */
    reason?: RefreshSkipReason;
    failedMcpIds?: string[];
}

function refreshResult(status: string, answer: { reason?: unknown; failedMcpIds?: unknown }): RefreshSessionResult {
    if (status !== 'skipped') return { status };
    const failed = Array.isArray(answer.failedMcpIds) ? answer.failedMcpIds.filter((id): id is string => typeof id === 'string' && Boolean(id)) : [];
    return { status, reason: answer.reason as RefreshSkipReason | undefined, ...(failed.length > 0 ? { failedMcpIds: failed } : {}) };
}

const AUTO_RELOAD_RPC_TIMEOUT_MS = 15_000;

export async function refreshSessionCli(sessionId: string, backgroundWork?: BackgroundWorkChoice, options?: RefreshSessionOptions): Promise<RefreshSessionResult> {
    // Asking by hand is a fresh start for a tool configuration that failed on its own.
    if (!options?.autoReload) openAutoReloadGate(sessionId);
    const autoReload = options?.autoReload
        ? { autoReload: true, ...(options.expectedMcpRevision ? { expectedMcpRevision: options.expectedMcpRevision } : {}) }
        : null;
    const session = storage.getState().sessions[sessionId];
    if (!session?.metadata) throw new Error(t('localFeatures.legacySessionConfig'));
    if (session.metadata.sharedDevice) {
        if (session.thinking) {
            const zh = isChineseLanguage(getCurrentLanguage());
            throw new Error(zh ? '当前回合仍在执行中，请等回复结束后再刷新会话配置' : 'Wait for the current turn to finish before refreshing this session.');
        }
        if (submitting.has(sessionId) || refreshProgress(session.metadata, Date.now(), session).pending) return { status: 'queued' };
        submitting.add(sessionId);
        try {
            const response = await apiSocket.request(`/v1/lmc/runtime/${encodeURIComponent(sessionId)}/refresh`, {
                method: 'POST',
                ...(autoReload ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(autoReload) } : {}),
                signal: AbortSignal.timeout(20_000),
            });
            const data = await response.json().catch(() => ({})) as { status?: string; error?: string; code?: string; reason?: unknown; failedMcpIds?: unknown };
            if (!response.ok) {
                throw new Error(translateLmcServerMessage(data.error, data.code) || t('localFeatures.configFailed'));
            }
            void sync.refreshSessions().catch(() => {});
            return refreshResult(data.status || 'queued', data);
        } finally {
            submitting.delete(sessionId);
        }
    }
    if (!sessionCapabilities(session.metadata).refresh) throw new Error(t('localFeatures.legacySessionConfig'));
    // A choice about the work holding a queued refresh is a new ask, not a duplicate.
    if (submitting.has(sessionId) || (!backgroundWork && refreshProgress(session.metadata, Date.now(), session).pending)) return { status: 'queued' };
    submitting.add(sessionId);
    try {
        await bestEffortRehydrateSessionIdentity(sessionId, session);
        const asked = apiSocket.sessionRPC<{ status?: string; error?: string; reason?: unknown; failedMcpIds?: unknown }, unknown>(sessionId, 'configure-session', { refreshCli: true, ...(backgroundWork ? { backgroundWork } : {}), ...autoReload });
        // An agent that never answers must not keep a later refresh by hand locked out.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const result = await (autoReload
            ? Promise.race([asked, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(t('localFeatures.configFailed'))), AUTO_RELOAD_RPC_TIMEOUT_MS); })]).finally(() => clearTimeout(timer))
            : asked);
        if (typeof result?.error === 'string' && result.error.trim()) throw new Error(result.error.trim());
        if (result?.status === 'skipped') return refreshResult('skipped', result);
        if (result?.status === 'queued' || result?.status === 'refreshing' || result?.status === 'applied') return result as RefreshSessionResult;
        throw new Error(t('localFeatures.configFailed'));
    } finally { submitting.delete(sessionId); }
}

/**
 * Format the user-facing completion alert for `refreshSessionCli`:
 * - Shared-device runtime refresh restarts synchronously and returns `applied` (or `refreshing`).
 * - Direct host sessions queue a safe idle-boundary refresh and return `queued`.
 */
export function formatSessionRefreshNotice(status: string | undefined, opts?: { isBusy?: boolean }): string {
    const zh = isChineseLanguage(getCurrentLanguage());
    if (status === 'applied' || status === 'refreshed') {
        return zh ? '会话配置已刷新' : 'Session configuration refreshed';
    }
    if (status === 'skipped') {
        return zh ? '未能应用新配置，会话保持原有配置' : 'New configuration not applied; the session keeps its current one';
    }
    // An idle session is relaunched right away, so "queued until idle" would be untrue.
    if (status === 'refreshing' || (status === 'queued' && opts?.isBusy === false)) {
        return zh ? '正在刷新会话配置…' : 'Refreshing session configuration…';
    }
    return zh ? '当前回合结束后自动应用最新配置' : 'Queued — will apply after the current turn finishes';
}

/** Toast tone for a refresh status: settled work is a success, everything pending is informational. */
export function sessionRefreshNoticeTone(status: string | undefined): 'success' | 'info' {
    return status === 'applied' || status === 'refreshed' ? 'success' : 'info';
}

/**
 * Move a running session to the other engine.
 *
 * Rides the safe refresh the session already knows how to do: the request is
 * queued, the current turn and anything waiting behind it finish, and the
 * relaunch comes back as the other engine on a new native thread. The engine
 * being left behind cannot hand over its context — neither engine can read the
 * other's transcript store — so the conversation crosses as text: a briefing,
 * armed here from the transcript and then replaced by the engine's own if it
 * writes one before the relaunch.
 *
 * The permission mode travels mapped here, because this is where a mode is
 * chosen. The current model and effort stay behind — they are named per engine
 * and mean nothing across — but a model picked from the destination's own list
 * travels with the request, so the runner launches the new engine on it and
 * records it for every device.
 */
export async function switchSessionEngine(sessionId: string, engine: SwitchableEngine, modelKey?: string | null, permissionMode?: string | null) {
    const session = storage.getState().sessions[sessionId];
    const current = session?.metadata?.flavor;
    if (!session?.metadata || !isSwitchableEngine(current)) throw new Error(t('localFeatures.legacySessionConfig'));
    if (current === engine) return { status: 'queued' as const };
    if (session.metadata.sharedDevice) {
        if (session.thinking) {
            const zh = isChineseLanguage(getCurrentLanguage());
            throw new Error(zh ? '当前回合仍在执行中，请等回复结束后再切换引擎' : 'Wait for the current turn to finish before switching engines.');
        }
        if (submitting.has(sessionId) || refreshProgress(session.metadata, Date.now(), session).pending) return { status: 'queued' as const };
        submitting.add(sessionId);
        try {
            const messages = storage.getState().sessionMessages[sessionId]?.messages ?? [];
            const fallbackBriefing = formatHandoffBriefing(compileHandoff(messages), ENGINE_NAMES[current], 'compiled');
            const catalog = withModelCatalogs(session.metadata, storage.getState().machines[session.metadata.machineId ?? '']?.metadata)?.modelCatalogs?.agy;
            const model = engine === 'agy' ? findCatalogModel(catalog, modelKey) : undefined;
            const defaultEffort = resolveAgyCatalogDefaultEffort(model);
            const nativeModel = model?.effortModels && defaultEffort ? model.effortModels[defaultEffort] : modelKey;
            const mappedPermission = mapPermissionMode(current, engine, permissionMode ?? session.permissionMode ?? session.metadata.permissionMode);
            const response = await apiSocket.request(`/v1/lmc/runtime/${encodeURIComponent(sessionId)}/switch-engine`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    engine,
                    ...(mappedPermission ? { permissionMode: mappedPermission } : {}),
                    ...(nativeModel ? { model: nativeModel } : {}),
                    fallbackBriefing,
                }),
                signal: AbortSignal.timeout(25_000),
            });
            const data = await response.json().catch(() => ({})) as { status?: string; error?: string; code?: string };
            if (!response.ok) {
                throw new Error(translateLmcServerMessage(data.error, data.code) || t('localFeatures.configFailed'));
            }
            if (modelKey) pendingEngineModel.set(sessionId, { engine, modelKey });
            void sync.refreshSessions().catch(() => {});
            return { status: (data.status === 'refreshing' ? 'refreshing' : 'queued') as 'queued' | 'refreshing' };
        } finally {
            submitting.delete(sessionId);
        }
    }
    if (!sessionCapabilities(session.metadata).refresh) throw new Error(t('localFeatures.legacySessionConfig'));
    if ((current === 'agy' || engine === 'agy') && !session.metadata.sessionCapabilities?.engineHandoff) throw new Error(t('localFeatures.legacySessionConfig'));
    if (submitting.has(sessionId) || refreshProgress(session.metadata, Date.now(), session).pending) return { status: 'queued' as const };
    submitting.add(sessionId);
    try {
        // Armed with the fallback first. Asking the engine for a handoff is a
        // request it may ignore, crash during, or answer badly; arming before
        // asking means every one of those still hands something over.
        const messages = storage.getState().sessionMessages[sessionId]?.messages ?? [];
        const fallbackBriefing = formatHandoffBriefing(compileHandoff(messages), ENGINE_NAMES[current], 'compiled');
        // Asked before the switch is requested, not after.
        //
        // The relaunch waits for an idle boundary, and an idle session has one
        // the moment the request lands: the runner saw an empty queue, exited,
        // and the question — still in flight — was replayed to the engine that
        // had just arrived, which has nothing to hand over. Sending it first,
        // and waiting for the server to take it, puts it in the queue the
        // runner checks before it decides it is idle.
        const delivery = await sync.sendMessage(sessionId, handoffRequestPrompt(ENGINE_NAMES[engine], current), {
            source: 'engine_switch',
            displayText: t('lmc.engineSwitch.requestingHandoff', { engine: ENGINE_NAMES[engine] }),
            awaitDelivery: true,
        });
        if (delivery !== 'sent') throw new Error(t('localFeatures.configFailed'));

        const catalog = withModelCatalogs(session.metadata, storage.getState().machines[session.metadata.machineId ?? '']?.metadata)?.modelCatalogs?.agy;
        const model = engine === 'agy' ? findCatalogModel(catalog, modelKey) : undefined;
        const defaultEffort = resolveAgyCatalogDefaultEffort(model);
        const nativeModel = model?.effortModels && defaultEffort ? model.effortModels[defaultEffort] : modelKey;
        await bestEffortRehydrateSessionIdentity(sessionId, session);
        const result = await apiSocket.sessionRPC<{ status?: string; error?: string }, unknown>(sessionId, 'configure-session', {
            engine,
            // The mode the composer shows is the one the person believes is in
            // force; metadata alone holds it only once it has been picked here.
            permissionMode: mapPermissionMode(current, engine, permissionMode ?? session.permissionMode ?? session.metadata.permissionMode),
            ...(nativeModel ? { model: nativeModel } : {}),
            fallbackBriefing,
        });
        if (typeof result?.error === 'string' && result.error.trim()) throw new Error(result.error.trim());
        if (result?.status !== 'queued' && result?.status !== 'refreshing') throw new Error(t('localFeatures.configFailed'));

        // Held, not applied. The relaunch waits for an idle boundary, so the
        // session keeps running on the engine being left for as long as the
        // current turn takes — and the model rides every message's metadata.
        // Setting it now would hand the outgoing engine a model belonging to the
        // other one, starting with the handoff request above — the one turn
        // that must not fail. The request above already carries the pick to a
        // current runner; this copy covers runners that predate that and drop
        // it, and it only lasts while this app stays open.
        if (modelKey) pendingEngineModel.set(sessionId, { engine, modelKey });

        return result;
    } finally { submitting.delete(sessionId); }
}

const ENGINE_NAMES: Record<SwitchableEngine, string> = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity' };

/**
 * What the engine being left is asked for.
 *
 * Written at the engine rather than at the user: it names the tool, says who
 * the reader will be, and rules out doing anything else this turn — an engine
 * that treats the request as a new instruction would carry on working right up
 * to the moment it is replaced.
 */
function handoffRequestPrompt(target: string, from: SwitchableEngine): string {
    return [
        '[engine switch requested]',
        `[source engine: ${from}]`,
        `Your user is moving this session to ${target}. Before that happens, write a handoff by calling the submit_handoff tool.`,
        'The engine taking over has none of your memory and cannot see this conversation. Tell it what it needs in order to continue — the goal, what is done, which files and why, what you tried that did not work, and the specific next action. Not a summary of what you did.',
        'Call submit_handoff and stop. Do not start new work in this turn.',
    ].join('\n');
}

/**
 * Call a queued switch off.
 *
 * Only the runner can do it, and only while the request is still a request:
 * once it has started leaving, the cursor is mid-handover and the daemon may
 * hold a reservation, and the runner says so. The caller shows that answer
 * rather than pretending.
 */
const CANCEL_RPC_TIMEOUT_MS = 10_000;

export async function cancelSessionSwitch(sessionId: string): Promise<'cancelled' | 'too-late' | 'nothing-pending'> {
    const session = storage.getState().sessions[sessionId];
    if (!session?.metadata || !sessionCapabilities(session.metadata).cancelRefresh) throw new Error(t('lmc.engineSwitch.cancelUnsupported'));
    if (session.active === false) {
        pendingEngineModel.delete(sessionId);
        return 'nothing-pending';
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const result = await Promise.race([
        apiSocket.sessionRPC<{ status: string }, Record<string, never>>(sessionId, 'cancel-session-refresh', {}),
        new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(t('lmc.engineSwitch.cancelFailed'))), CANCEL_RPC_TIMEOUT_MS);
        }),
    ]).finally(() => {
        if (timer) clearTimeout(timer);
    });
    if (result.status === 'cancelled' || result.status === 'too-late' || result.status === 'nothing-pending') {
        if (result.status === 'cancelled' || result.status === 'nothing-pending') pendingEngineModel.delete(sessionId);
        return result.status;
    }
    throw new Error(t('lmc.engineSwitch.cancelFailed'));
}

/** The same RPC, for a refresh that is not a switch. */
export const cancelSessionRefresh = cancelSessionSwitch;

/**
 * Best-effort cleanup when a user abandons a failed engine switch card.
 * Always clears the local pending destination model; if the runner is online
 * and still holds `sessionConfigState === 'error'`, asks it to clear the stale
 * error metadata and emit `engine-switch-cancelled` so other devices reconcile
 * too. Older Agents, offline sessions, or transport timeouts degrade silently
 * because local dismissal already collapsed the card on this device.
 */
export async function dismissFailedSessionSwitch(
    sessionId: string,
    opts?: { target?: SwitchableEngine; emitCancelledEvent?: boolean },
): Promise<'cancelled' | 'nothing-pending' | 'skipped'> {
    pendingEngineModel.delete(sessionId);
    const session = storage.getState().sessions[sessionId];
    if (
        !session?.metadata
        || session.active === false
        || session.metadata.sessionConfigState !== 'error'
        || !sessionCapabilities(session.metadata).cancelRefresh
    ) {
        return 'skipped';
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const payload: { clearError: true; target?: SwitchableEngine } = {
            clearError: true,
            ...(opts?.emitCancelledEvent && opts.target ? { target: opts.target } : {}),
        };
        const result = await Promise.race([
            apiSocket.sessionRPC<{ status?: string }, typeof payload>(sessionId, 'cancel-session-refresh', payload),
            new Promise<null>((resolve) => {
                timer = setTimeout(() => resolve(null), CANCEL_RPC_TIMEOUT_MS);
            }),
        ]).finally(() => {
            if (timer) clearTimeout(timer);
        });
        if (result?.status === 'cancelled' || result?.status === 'nothing-pending') {
            return result.status;
        }
        return 'skipped';
    } catch {
        return 'skipped';
    }
}

export async function retrySessionRefresh(sessionId: string, backgroundWork?: BackgroundWorkChoice) {
    const state = storage.getState();
    const session = state.sessions[sessionId];
    if (!session) throw new Error(t('localFeatures.configFailed'));
    if (session.active || session.metadata?.sharedDevice) return refreshSessionCli(sessionId, backgroundWork);

    const machineId = session.metadata?.machineId;
    if (!machineId) throw new Error(t('sessionInfo.resumeSessionMissingMachine'));
    const mode = resolveMessageModeMeta(session, state.settings, state.machines[session.metadata?.machineId ?? '']?.metadata, getSessionPolicyContext(session.metadata));
    const result = await machineResumeSession({
        machineId,
        sessionId,
        model: mode.model ?? undefined,
        effort: mode.effort ?? undefined,
        permissionMode: mode.permissionMode,
        ...(typeof mode.fastMode === 'boolean' ? { fastMode: mode.fastMode } : {}),
    });
    if (result.type === 'error') throw new Error(result.errorMessage);
    if (result.type === 'requestToApproveDirectoryCreation') {
        throw new Error(t('sessionInfo.resumeSessionUnexpectedDirectoryPrompt'));
    }
    return result;
}
