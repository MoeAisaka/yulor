import type { Session } from '../session';
import { SafeSessionRefresh } from '@/utils/safeSessionRefresh';
import { checkEngineAuth } from '@/utils/engineAuth';
import { EngineAuthPreflightError, RefreshRetryLaterError } from '@/utils/refreshErrors';
import { NativeExitRefusedError } from './exitGuard';
import { isRefreshCliRequest, readAutoReloadRequest, readBackgroundWorkChoice, readFallbackBriefing, readSwitchEngine, readSwitchSettings, type AutoReloadRequest, type BackgroundWorkChoice } from '@/utils/engineSwitchRequest';
export type { BackgroundWorkChoice } from '@/utils/engineSwitchRequest';
import { evaluateAutoReloadGuard } from '@/utils/autoReloadGuard';
import { loadLastKnownGoodMcpSnapshot } from '@/modules/marketplace/mcpLkgSnapshot';
import { clearStaleRefreshMetadata, isPendingState, parseCancelRefreshRequest } from '@/utils/refreshState';
import { prepareDaemonSessionRefresh } from '@/daemon/controlClient';
import { claudeCheckSession } from '../utils/claudeCheckSession';
import { applyQueueModeRequest } from '@/utils/sessionQueueControl';

/** Same daemon/cursor contract as the SDK runner; exit only closes our idle PTY. */
export function nativeRefresh(session: Session, boundary: {
    blocker(choice?: BackgroundWorkChoice): string | null; standing?(choice?: BackgroundWorkChoice): boolean;
    standingGiveUpError?(choice?: BackgroundWorkChoice): string | undefined;
    flush(): Promise<void>; exit(choice?: BackgroundWorkChoice): Promise<void>;
    /** The background work holding the refresh, when that is what holds it. */
    blockedWork?(): string[] | undefined;
}) {
    let switchSettings: ReturnType<typeof readSwitchSettings> = {};
    let backgroundWork: BackgroundWorkChoice | undefined;
    let pendingAutoReload: AutoReloadRequest | null = null;
    const refresh = new SafeSessionRefresh({
        isIdle: () => boundary.blocker(backgroundWork) === null,
        idleBlocker: () => boundary.blocker(backgroundWork),
        standingBlocker: () => boundary.standing?.(backgroundWork) ?? false,
        standingGiveUpError: () => boundary.standingGiveUpError?.(backgroundWork),
        allowIndefiniteWait: () => backgroundWork === 'wait',
        pause: () => session.client.pauseIncomingMessages(),
        drain: () => session.client.waitForIncomingDelivery(),
        resume: seq => session.client.resumeIncomingMessagesFrom(seq),
        preflight: async target => {
            const engine = target ?? 'claude';
            if (engine === 'claude' && !pendingAutoReload && (!session.sessionId || !claudeCheckSession(session.sessionId, session.path))) throw new Error('缺少 Claude 恢复记录，原会话已保留');
            if (engine === 'claude' && pendingAutoReload && session.sessionId && !claudeCheckSession(session.sessionId, session.path)) throw new Error('缺少 Claude 恢复记录，原会话已保留');
            const status = await checkEngineAuth(engine, session.path, session.claudeEnvVars);
            if (engine === 'claude') await session.client.updateMetadata(m => ({ ...m, engineAuth: { status, checkedAt: Date.now() } }));
            if (status === 'required') throw new EngineAuthPreflightError(`${engine} 尚未登录，原会话已保留`, engine);
            if (status !== 'ready') throw new Error(`无法核验 ${engine} 认证，原会话已保留`);
            await boundary.flush();
        },
        prepare: async (receiveSeq, target) => {
            const settings = target && target !== 'claude'
                ? { engine: target, ...switchSettings }
                : {
                    ...session.getRefreshSettings(),
                    ...(pendingAutoReload ? { autoReload: true, expectedMcpRevision: pendingAutoReload.expectedMcpRevision } : {}),
                };
            const result = await prepareDaemonSessionRefresh(session.client.sessionId, process.pid, { receiveSeq, ...settings });
            if (result.error) throw new Error(result.error);
        },
        exit: async () => {
            session.client.markRelaunching();
            try { await boundary.exit(backgroundWork); }
            catch (error) {
                session.client.markRelaunching(false);
                if (backgroundWork === 'wait' && error instanceof NativeExitRefusedError) throw new RefreshRetryLaterError(error.message, error);
                throw error;
            }
        },
        state: async (state, error, kind) => {
            if (state === 'error' || state === 'applied') {
                session.handoff?.disarm();
                pendingAutoReload = null;
            }
            if (state === 'applied') {
                await session.client.updateMetadata(m => clearStaleRefreshMetadata(m));
                return;
            }
            const blockedWork = state === 'queued' || state === 'error' ? boundary.blockedWork?.() : undefined;
            await session.client.updateMetadata(m => ({ ...m,
                sessionConfigState: state, sessionConfigError: error, sessionConfigErrorKind: kind,
                sessionConfigBackgroundWork: blockedWork,
                sessionConfigStage: undefined, sessionConfigUpdatedAt: Date.now(),
                sessionConfigRequestedAt: state === 'queued' ? (isPendingState(m.sessionConfigState) ? m.sessionConfigRequestedAt : Date.now()) : m.sessionConfigRequestedAt,
            }));
        },
        stage: async stage => { await session.client.updateMetadata(m => ({ ...m, sessionConfigStage: stage ?? undefined })); },
    });
    if (session.handoff) session.handoff.onSubmitted = () => refresh.hold();
    session.client.rpcHandlerManager.registerHandler('configure-session', async (request: unknown) => {
        if (applyQueueModeRequest(request, session.queue, session.client)) return { status: 'applied' };
        const engine = readSwitchEngine(request);
        if (engine) {
            switchSettings = readSwitchSettings(request); backgroundWork = undefined;
            session.handoff?.arm(readFallbackBriefing(request), engine);
            await refresh.request(engine);
            return { status: 'queued' };
        }
        if (!isRefreshCliRequest(request)) throw new Error('模型与思考层级请在模型面板设置');
        // A plain retry while a `wait` is queued keeps waiting; a new choice replaces the old one.
        if (refresh.pending && readBackgroundWorkChoice(request) === undefined) return { status: 'queued' };
        if (readAutoReloadRequest(request)) {
            const guard = await evaluateAutoReloadGuard(request, {
                isIdle: () => boundary.blocker(backgroundWork) === null,
                isWorkerSession: session.client.getMetadata?.()?.orchestration?.role === 'worker',
                appliedMcpRevision: session.client.getMetadata?.()?.appliedMcpRevision ?? null,
                preExistingFailedMcpIds: session.client.getMetadata?.()?.preExistingFailedMcpIds
                    ?? (session.client.sessionId ? loadLastKnownGoodMcpSnapshot(session.client.sessionId)?.preExistingFailedMcpIds : undefined)
                    ?? [],
                lastFailedAutoReloadMcpRevision: session.client.getMetadata?.()?.lastFailedAutoReloadMcpRevision ?? null,
                getAuthToken: () => (typeof session.client.getAuthToken === 'function' ? session.client.getAuthToken() : null),
            });
            if (guard.decision === 'skip') return guard.response;
            pendingAutoReload = guard.decision === 'proceed' ? guard.autoReload : null;
        } else {
            pendingAutoReload = null;
        }
        backgroundWork = readBackgroundWorkChoice(request);
        if (refresh.pending) { await refresh.cancel(); }
        await refresh.request(); return { status: 'queued' };
    });
    session.client.rpcHandlerManager.registerHandler('cancel-session-refresh', async (request?: unknown) => {
        const target = await refresh.cancel();
        if (target === undefined) {
            if (!refresh.pending) {
                const state = session.client.getMetadata?.()?.sessionConfigState;
                if (state === 'queued') {
                    await session.client.updateMetadata(m => m.sessionConfigState === 'queued' ? clearStaleRefreshMetadata(m) : m);
                } else {
                    const parsed = parseCancelRefreshRequest(request);
                    if (parsed.clearError && state === 'error') {
                        let clearedError = false;
                        await session.client.updateMetadata(m => {
                            if (m.sessionConfigState !== 'error') {
                                clearedError = false;
                                return m;
                            }
                            clearedError = true;
                            return clearStaleRefreshMetadata(m, { clearPendingHandoff: true });
                        });
                        if (clearedError) {
                            switchSettings = {}; backgroundWork = undefined;
                            if (parsed.target && parsed.target !== 'claude') {
                                session.client.sendSessionEvent({ type: 'engine-switch-cancelled', target: parsed.target });
                            }
                            return { status: 'cancelled' };
                        }
                    }
                }
            }
            return { status: refresh.pending ? 'too-late' : 'nothing-pending' };
        }
        switchSettings = {}; backgroundWork = undefined;
        if (target) session.client.sendSessionEvent({ type: 'engine-switch-cancelled', target });
        return { status: 'cancelled' };
    });
    return refresh;
}
