import type { ApiSessionClient } from '@/api/apiSession';
import { SafeSessionRefresh } from '@/utils/safeSessionRefresh';
import { checkEngineAuth } from '@/utils/engineAuth';
import { EngineAuthPreflightError } from '@/utils/refreshErrors';
import { prepareDaemonSessionRefresh } from '@/daemon/controlClient';
import { isRefreshCliRequest, readAutoReloadRequest, readFallbackBriefing, readSwitchEngine, readSwitchSettings, type AutoReloadRequest } from '@/utils/engineSwitchRequest';
import { evaluateAutoReloadGuard } from '@/utils/autoReloadGuard';
import { loadLastKnownGoodMcpSnapshot } from '@/modules/marketplace/mcpLkgSnapshot';
import type { ArmedHandoffPort } from '@/utils/handoffPort';
import { clearStaleRefreshMetadata, isPendingState, parseCancelRefreshRequest } from '@/utils/refreshState';

/** Only the runner's settled sendPrompt boundary may relinquish the session. */
export function agySessionRefresh(session: ApiSessionClient, handoff: ArmedHandoffPort, boundary: {
    idle(): boolean; settings(): { model?: string; effort?: string; permissionMode?: string }; exit(): void;
    retireBackend?(): Promise<void>;
    configureQueue?(request: unknown): boolean;
}) {
    let settings: ReturnType<typeof readSwitchSettings> = {};
    let pendingAutoReload: AutoReloadRequest | null = null;
    const refresh = new SafeSessionRefresh({
        isIdle: boundary.idle,
        idleBlocker: () => '等当前回合与排队消息结束',
        pause: () => session.pauseIncomingMessages(),
        drain: () => session.waitForIncomingDelivery(),
        resume: seq => session.resumeIncomingMessagesFrom(seq),
        preflight: async target => {
            const engine = target ?? 'agy';
            const status = await checkEngineAuth(engine, process.cwd());
            if (status === 'required') throw new EngineAuthPreflightError(`${engine} 尚未登录，原会话已保留`, engine);
            if (status !== 'ready') throw new Error(`无法核验 ${engine} 的认证或可用性，原会话已保留`);
        },
        prepare: async (receiveSeq, target) => {
            // Confirm that the active Antigravity child has actually exited before
            // arming a daemon refresh handoff so two processes never share the conversation DB.
            if (boundary.retireBackend) {
                await boundary.retireBackend();
            }
            // A model selected in the chat UI may not have been sent in a turn
            // yet. Refresh must preserve that saved choice, not roll it back to
            // the last model that happened to execute a prompt.
            const saved = session.getMetadata();
            const current = { ...boundary.settings(),
                ...(saved?.modelMode === null ? { model: undefined } : saved?.modelMode ? { model: saved.modelMode } : {}),
                ...(saved?.effortLevel === null ? { effort: undefined } : saved?.effortLevel ? { effort: saved.effortLevel } : {}),
                ...(saved?.permissionMode ? { permissionMode: saved.permissionMode } : {}),
            };
            const result = await prepareDaemonSessionRefresh(session.sessionId, process.pid, {
                receiveSeq,
                ...(target ? { engine: target, ...settings } : {
                    ...current,
                    ...(pendingAutoReload ? { autoReload: true, expectedMcpRevision: pendingAutoReload.expectedMcpRevision } : {}),
                }),
            });
            if (result.error) throw new Error(result.error);
        },
        exit: async () => { session.markRelaunching(); boundary.exit(); },
        state: async (state, error, kind) => {
            if (state === 'error' || state === 'applied') {
                handoff.disarm();
                pendingAutoReload = null;
            }
            if (state === 'applied') {
                await session.updateMetadata(m => clearStaleRefreshMetadata(m));
                return;
            }
            await session.updateMetadata(m => ({ ...m, sessionConfigState: state, sessionConfigError: error,
                sessionConfigErrorKind: kind, sessionConfigStage: undefined, sessionConfigUpdatedAt: Date.now(),
                sessionConfigRequestedAt: state === 'queued' ? (isPendingState(m.sessionConfigState) ? m.sessionConfigRequestedAt : Date.now()) : m.sessionConfigRequestedAt }));
        },
        stage: async stage => { await session.updateMetadata(m => ({ ...m, sessionConfigStage: stage ?? undefined })); },
    });
    handoff.onSubmitted = () => refresh.hold();
    session.rpcHandlerManager.registerHandler('configure-session', async (request: unknown) => {
        if (boundary.configureQueue?.(request)) return { status: 'applied' };
        if (refresh.pending) return { status: 'queued' };
        const engine = readSwitchEngine(request);
        if (engine === 'agy') throw new Error('Antigravity 已在运行，请直接选择模型');
        if (!engine && !isRefreshCliRequest(request)) throw new Error('Unsupported session configuration');
        if (!engine && readAutoReloadRequest(request)) {
            const guard = await evaluateAutoReloadGuard(request, {
                isIdle: boundary.idle,
                isWorkerSession: session.getMetadata?.()?.orchestration?.role === 'worker',
                appliedMcpRevision: session.getMetadata?.()?.appliedMcpRevision ?? null,
                preExistingFailedMcpIds: session.getMetadata?.()?.preExistingFailedMcpIds
                    ?? loadLastKnownGoodMcpSnapshot(session.sessionId)?.preExistingFailedMcpIds
                    ?? [],
                lastFailedAutoReloadMcpRevision: session.getMetadata?.()?.lastFailedAutoReloadMcpRevision ?? null,
                getAuthToken: () => (typeof session.getAuthToken === 'function' ? session.getAuthToken() : null),
            });
            if (guard.decision === 'skip') return guard.response;
            pendingAutoReload = guard.decision === 'proceed' ? guard.autoReload : null;
        } else {
            pendingAutoReload = null;
        }
        settings = readSwitchSettings(request);
        if (engine) handoff.arm(readFallbackBriefing(request), engine);
        // Return the acknowledgement before the runner closes its RPC socket.
        setImmediate(() => { void refresh.request(engine ?? undefined); });
        return { status: 'queued' };
    });
    session.rpcHandlerManager.registerHandler('cancel-session-refresh', async (request?: unknown) => {
        const target = await refresh.cancel();
        if (target === undefined) {
            if (!refresh.pending) {
                const state = session.getMetadata()?.sessionConfigState;
                if (state === 'queued') {
                    await session.updateMetadata(m => m.sessionConfigState === 'queued' ? clearStaleRefreshMetadata(m) : m);
                } else {
                    const parsed = parseCancelRefreshRequest(request);
                    if (parsed.clearError && state === 'error') {
                        let clearedError = false;
                        await session.updateMetadata(m => {
                            if (m.sessionConfigState !== 'error') {
                                clearedError = false;
                                return m;
                            }
                            clearedError = true;
                            return clearStaleRefreshMetadata(m, { clearPendingHandoff: true });
                        });
                        if (clearedError) {
                            settings = {};
                            if (parsed.target && parsed.target !== 'agy') {
                                session.sendSessionEvent({ type: 'engine-switch-cancelled', target: parsed.target });
                            }
                            return { status: 'cancelled' };
                        }
                    }
                }
            }
            return { status: refresh.pending ? 'too-late' : 'nothing-pending' };
        }
        settings = {};
        if (target) session.sendSessionEvent({ type: 'engine-switch-cancelled', target });
        return { status: 'cancelled' };
    });
    return refresh;
}
