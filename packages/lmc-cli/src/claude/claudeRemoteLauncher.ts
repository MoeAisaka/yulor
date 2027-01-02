import { RESCUE, EMPTY_FAILURE } from '@/modules/common/turnReliability';
import { claudeTurnFailure, isQuotaFailure } from '@/modules/orchestration/quota';
import { claudeTurnTotal, claudeTurnUsage } from '@/modules/orchestration/meter';
import { engineCapabilities } from '@/runtime/managedRuntime';
import { SafeSessionRefresh } from '@/utils/safeSessionRefresh';
import { isRefreshCliRequest, readAutoReloadRequest, readFallbackBriefing, readSwitchEngine, readSwitchSettings, type AutoReloadRequest } from '@/utils/engineSwitchRequest';
import { evaluateAutoReloadGuard } from '@/utils/autoReloadGuard';
import { loadLastKnownGoodMcpSnapshot } from '@/modules/marketplace/mcpLkgSnapshot';
import { applyQueueModeRequest, registerQueueControlHandlers } from '@/utils/sessionQueueControl';
import { checkEngineAuth, isEngineAuthError } from '@/utils/engineAuth';
import { EngineAuthPreflightError } from '@/utils/refreshErrors';
import { clearStaleRefreshMetadata, isPendingState, parseCancelRefreshRequest } from '@/utils/refreshState';
import { prepareDaemonSessionRefresh } from '@/daemon/controlClient';
import { claudeCheckSession } from './utils/claudeCheckSession';
import { trackBackgroundTask, releaseForegroundTasks, type BackgroundTasks } from './utils/backgroundTasks';
import { decideQueryBoundary } from './utils/queryBoundary';
import { render } from "ink";
import { Session } from "./session";
import { MessageBuffer } from "@/ui/ink/messageBuffer";
import { RemoteModeDisplay } from "@/ui/ink/RemoteModeDisplay";
import React from "react";
import { ClaudeContextResetRequired, claudeRemote } from "./claudeRemote";
import { waitForClaudeReset } from './utils/claudeResumeRecovery';
import { parseClear } from '@/parsers/specialCommands';
import { PermissionHandler } from "./utils/permissionHandler";
import { createDebouncedDoneNotifier, createSessionAttentionNotifier } from "@/modules/attention/attentionEvents";
import { mergeUsageLimits } from "./utils/usageLimits";
import { Future } from "@/utils/future";
import { SDKAssistantMessage, SDKMessage, SDKUserMessage } from "./sdk";
import { formatClaudeMessageForInk } from "@/ui/messageFormatterInk";
import { logger } from "@/ui/logger";
import { SDKToLogConverter } from "./utils/sdkToLogConverter";
import { EnhancedMode } from "./loop";
import { RawJSONLines } from "@/claude/types";
import { OutgoingMessageQueue } from "./utils/OutgoingMessageQueue";
import { getToolName } from "./utils/getToolName";
import { getAskUserQuestionToolCallIds } from "./utils/questionNotification";
import { ConversationUnavailable } from '@/modules/common/missingConversation';
import { launchFailureMessage } from "./utils/launchFailureMessage";
import { cleanupStdinAfterInk } from "@/utils/terminalStdinCleanup";
import type { ContentBlockParam } from '@anthropic-ai/sdk/resources';
import { saveAttachmentsToInbox, formatInboxNote } from '@/modules/common/attachmentInbox';
import { shouldAutoTitleSession } from '@/modules/common/sessionAutoTitle';
import { watchSessionConfiguration } from '@/modules/orchestration/workerConfig';
import { createNativeScheduleTracker } from '@/modules/orchestration/workerAutoArchive';
import type { AgentSleepState } from 'lmc-wire';
import { normalizeRemotePermissionMode } from './utils/permissionMode';
import { nativeTransportAvailable } from './native/interactiveProcess';
import { nativeResumeIdentity } from './native/policy';
import { getSharedRuntime } from '@/daemon/sharedRuntime';

interface PermissionsField {
    date: number;
    result: 'approved' | 'denied';
    mode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan';
    allowedTools?: string[];
}

export async function claudeRemoteLauncher(session: Session): Promise<'switch' | 'exit'> {
    logger.debug('[claudeRemoteLauncher] Starting remote launcher');

    // Check if we have a TTY for UI rendering
    const hasTTY = process.stdout.isTTY && process.stdin.isTTY;
    logger.debug(`[claudeRemoteLauncher] TTY available: ${hasTTY}`);

    // Configure terminal
    let messageBuffer = new MessageBuffer();
    let inkInstance: any = null;

    if (hasTTY) {
        console.clear();
        inkInstance = render(React.createElement(RemoteModeDisplay, {
            messageBuffer,
            logPath: process.env.DEBUG ? session.logPath : undefined,
            onExit: async () => {
                // Exit the entire client
                logger.debug('[remote]: Exiting client via Ctrl-C');
                if (!exitReason) {
                    exitReason = 'exit';
                }
                await abort();
            },
            onSwitchToLocal: () => {
                // Switch to local mode
                logger.debug('[remote]: Switching to local mode via double space');
                doSwitch();
            }
        }), {
            exitOnCtrlC: false,
            patchConsole: false
        });
    }

    if (hasTTY) {
        process.stdin.resume();
        if (process.stdin.isTTY) {
            process.stdin.setRawMode(true);
        }
        process.stdin.setEncoding("utf8");
    }

    // Handle abort
    let exitReason: 'switch' | 'exit' | null = null;
    let abortController: AbortController | null = null;
    let abortFuture: Future<void> | null = null;
    let launchBackoffTimer: ReturnType<typeof setTimeout> | null = null;
    let wakeLaunchBackoff: (() => void) | null = null;

    function cancelLaunchBackoff() {
        if (launchBackoffTimer) {
            clearTimeout(launchBackoffTimer);
            launchBackoffTimer = null;
        }
        const wake = wakeLaunchBackoff;
        wakeLaunchBackoff = null;
        wake?.();
    }

    async function abort() {
        doneNotifier.cancel();
        cancelLaunchBackoff();
        if (abortController && !abortController.signal.aborted) {
            abortController.abort();
        }
        await abortFuture?.promise;
    }

    async function doAbort() {
        logger.debug('[remote]: doAbort');
        session.onAbort();
        await abort();
    }

    async function doSwitch() {
        logger.debug('[remote]: doSwitch');
        if (!exitReason) {
            exitReason = 'switch';
        }
        await abort();
    }

    // When to abort
    session.client.rpcHandlerManager.registerHandler('abort', doAbort); // When abort clicked
    session.client.rpcHandlerManager.registerHandler('switch', doSwitch); // When switch clicked
    // A message sent with intent 'interrupt' (runClaude) and the strip's
    // promote button both stop the running turn this way; the queue keeps
    // what is waiting and the loop picks the head up next.
    session.interruptTurn = abort;
    registerQueueControlHandlers(session.client, session.queue, {
        isBusy: () => session.thinking,
        interrupt: abort,
    });
    // Removed catch-all stdin handler - now handled by RemoteModeDisplay keyboard handlers

    // True only before input is consumed or after the SDK emits a result.
    let safeIdle = true;
    let lastTurnWasRoutine = false;
    let pending: Awaited<ReturnType<typeof session.queue.waitForMessagesAndGetAsString>> = null;
    const hasCarriedReset = () => pending?.isolate && parseClear(pending.message).isClear;
    let backgroundTasks: BackgroundTasks = new Map();

    // Create permission handler
    const attention = createSessionAttentionNotifier(() => session.client);
    const permissionHandler = new PermissionHandler(session, attention);
    if (session.missionRuntime) {
        permissionHandler.setMissionGateController(session.missionRuntime.gateController);
        permissionHandler.setMissionAuthorizer(session.missionRuntime.authorizeToolCall);
    } else if (session.dynamicMission) {
        const dyn = session.dynamicMission;
        permissionHandler.setDynamicMissionGate({
            isActive: () => dyn.isMissionGateActiveForCurrentTurn(),
            authorize: (action) => dyn.authorizeToolCall(action),
        });
    }

    // Drop any permission requests left over in agent state from a
    // previous CLI process that died while a tool prompt was open. The
    // in-memory pendingRequests map is fresh and empty, but the server
    // still has `requests: { [id]: {...} }` and the app shows a spinner
    // + "Permission required" banner that no click can clear — the
    // previous process is gone and the new one has no record of the id.
    // reset() moves any stale entries to completedRequests with status
    // 'canceled' so the UI reflects what actually happened.
    permissionHandler.reset('Previous CLI process exited before responding');
    let activeSetFastMode: ((fastMode: boolean | null | undefined) => Promise<void>) | null = null;
    const stopWatchingConfiguration = watchSessionConfiguration(session.client, 'claude', async metadata => {
        if (metadata.permissionMode !== undefined) await permissionHandler.handleModeChange(normalizeRemotePermissionMode(metadata.permissionMode ?? undefined));
        if (metadata.fastMode !== undefined && activeSetFastMode) {
            await activeSetFastMode(session.getNativeMode().fastMode);
        }
    });

    // Create outgoing message queue
    const messageQueue = new OutgoingMessageQueue(
        (logMessage) => session.client.sendClaudeSessionMessage(logMessage)
    );

    let lastPublishedSleepJson = 'null';
    const publishSleepState = (next: AgentSleepState | null) => {
        const serialized = JSON.stringify(next ?? null);
        if (serialized === lastPublishedSleepJson) return;
        lastPublishedSleepJson = serialized;
        try {
            void session.client.updateAgentState((current) => ({ ...current, sleepState: next ?? null }));
        } catch {
            // Best-effort agentState publish during shutdown
        }
    };
    const nativeSchedules = createNativeScheduleTracker({ onChange: publishSleepState });
    const doneNotifier = createDebouncedDoneNotifier({
        getClient: () => session.client,
        shouldSuppress: () => (
            Boolean(exitReason)
            || !safeIdle
            || Boolean(pending)
            || session.queue.size() > 0
            || backgroundTasks.size > 0
            || permissionHandler.hasPendingRequests()
            || nativeSchedules.getSleepState() !== null
            || lastTurnWasRoutine
            || Boolean(session.missionRuntime?.isRunning() || session.dynamicMission?.getAttachedRuntime()?.isRunning())
        ),
    });
    // Clear any stale sleepState persisted by a previous crashed/restarted CLI process.
    try {
        void session.client.updateAgentState((current) => ({ ...current, sleepState: null }));
    } catch {
        // Best-effort clear on startup
    }

    // Held between the request and the relaunch, which are separated by however
    // long the current turn takes to finish.
    let switchSettings: ReturnType<typeof readSwitchSettings> = {};
    let pendingAutoReload: AutoReloadRequest | null = null;
    const refresh = new SafeSessionRefresh({
        isIdle: () => safeIdle && !pending && !exitReason && session.queue.size() === 0
            && !permissionHandler.hasPendingRequests() && backgroundTasks.size === 0,
        // Named in the order a person would want to hear them: the ones they
        // can act on first. A session queued for hours is otherwise a mystery —
        // every one of these looks like "idle" from outside the process.
        idleBlocker: () => {
            if (permissionHandler.hasPendingRequests()) return '等你回复权限请求';
            if (backgroundTasks.size > 0) return `等 ${backgroundTasks.size} 个后台任务结束`;
            if (session.queue.size() > 0) return `等 ${session.queue.size()} 条排队消息`;
            if (pending) return '等当前回合换模式后重启';
            if (!safeIdle) return '等当前回合结束';
            if (exitReason) return '会话正在退出';
            return null;
        },
        standingBlocker: () => backgroundTasks.size > 0 && safeIdle && !pending && !exitReason
            && session.queue.size() === 0 && !permissionHandler.hasPendingRequests(),
        pause: () => session.client.pauseIncomingMessages(),
        drain: () => session.client.waitForIncomingDelivery(),
        resume: seq => session.client.resumeIncomingMessagesFrom(seq),
        preflight: async target => {
            if (target && target !== 'claude') {
                // Switching away: there is no Claude thread to resume, and the
                // engine whose login matters is the one about to take over.
                const status = await checkEngineAuth(target, session.path, session.claudeEnvVars);
                if (status === 'required') throw new EngineAuthPreflightError(`${target} 尚未登录。请在此设备终端完成登录后重试；原会话已保留。`, target);
                if (status !== 'ready') throw new Error(`无法核验 ${target} 认证，请检查设备连接后重试。原会话已保留。`);
                await messageQueue.flush();
                return;
            }
            const id = session.sessionId;
            if (!pendingAutoReload && (!id || !claudeCheckSession(id, session.path))) throw new Error('缺少 Claude 恢复记录，原会话已保留');
            if (pendingAutoReload && id && !claudeCheckSession(id, session.path)) throw new Error('缺少 Claude 恢复记录，原会话已保留');
            const status = await checkEngineAuth('claude', session.path, session.claudeEnvVars);
            await session.client.updateMetadata(m => ({ ...m, engineAuth: { status, checkedAt: Date.now() } }));
            if (status === 'required') throw new EngineAuthPreflightError('Claude 尚未登录。请在此设备终端运行 claude auth login，完成后重新检查认证。原会话已保留。', 'claude');
            if (status !== 'ready') throw new Error('无法核验 Claude 认证，请检查设备连接后重试。原会话已保留。');
            await messageQueue.flush();
        },
        prepare: async (receiveSeq, target) => {
            // A switch never carries the model and effort held here: they are
            // named for this engine and mean nothing to the next one. What
            // travels is what the request named for the destination — the
            // mapped permission mode and the model picked from its own list.
            const settings = target && target !== 'claude'
                ? { engine: target, ...switchSettings }
                : {
                    ...session.getRefreshSettings(),
                    ...(pendingAutoReload ? { autoReload: true, expectedMcpRevision: pendingAutoReload.expectedMcpRevision } : {}),
                };
            const result = await prepareDaemonSessionRefresh(session.client.sessionId, process.pid, { receiveSeq, ...settings });
            if (result.error) throw new Error(result.error);
        },
        exit: async () => { session.client.markRelaunching(); exitReason = 'exit'; cancelLaunchBackoff(); abortController?.abort(); },
        state: async (state, error, kind) => {
            // The switch is off: drop the briefing rather than leave it for
            // whatever relaunches this session next.
            if (state === 'error' || state === 'applied') {
                session.handoff?.disarm();
                pendingAutoReload = null;
            }
            if (state === 'applied') {
                await session.client.updateMetadata(m => clearStaleRefreshMetadata(m));
                return;
            }
            await session.client.updateMetadata(m => ({ ...m,
                sessionConfigState: state, sessionConfigError: error, sessionConfigErrorKind: kind, sessionConfigStage: undefined, sessionConfigUpdatedAt: Date.now(),
                // Stamped once, as the refresh enters the queue; re-publishing a
                // changed wait reason is the same refresh, not a new one.
                sessionConfigRequestedAt: state === 'queued' ? (isPendingState(m.sessionConfigState) ? m.sessionConfigRequestedAt : Date.now()) : m.sessionConfigRequestedAt,
            }));
        },
        stage: async stage => {
            await session.client.updateMetadata(m => ({ ...m, sessionConfigStage: stage ?? undefined }));
        },
    });
    // Writing the handoff is the last thing this engine does for this session:
    // hold the cursor there, so anything sent afterwards reaches the engine
    // taking over instead of aging the notes it is about to read.
    if (session.handoff) session.handoff.onSubmitted = () => refresh.hold();
    session.client.rpcHandlerManager.registerHandler('configure-session', async (request: unknown) => {
        // Consumption mode only; no relaunch involved, so it applies at once.
        if (applyQueueModeRequest(request, session.queue, session.client)) return { status: 'applied' };
        const engine = readSwitchEngine(request);
        if (engine) {
            switchSettings = readSwitchSettings(request);
            // Armed with the fallback before the engine is asked for anything,
            // so a refusal or a crash still hands something over.
            session.handoff?.arm(readFallbackBriefing(request), engine);
            await refresh.request(engine);
            return { status: 'queued' };
        }
        // `backgroundWork` is accepted for parity with the native runner; the
        // SDK transport has no exit prompt, so there is nothing to choose.
        if (!isRefreshCliRequest(request)) throw new Error('Claude 仅支持安全刷新；模型与思考层级请在模型面板设置');
        if (refresh.pending) return { status: 'queued' };
        if (readAutoReloadRequest(request)) {
            const guard = await evaluateAutoReloadGuard(request, {
                isIdle: () => safeIdle && !pending && !exitReason && session.queue.size() === 0 && !permissionHandler.hasPendingRequests() && backgroundTasks.size === 0,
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
        await refresh.request();
        return { status: 'queued' };
    });
    // Calling a queued refresh or switch off. Answers honestly when it is too
    // late: once the boundary work has begun the daemon may hold a reservation.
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
                            switchSettings = {};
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
        switchSettings = {};
        if (target) session.client.sendSessionEvent({ type: 'engine-switch-cancelled', target });
        return { status: 'cancelled' };
    });
    const nativeComputerAllowed = nativeTransportAvailable() && !session.sandboxConfig?.enabled && !session.isSharedAccount && !getSharedRuntime();
    await session.client.updateMetadata(m => ({ ...m,
        claudeNativeActive: false,
        sessionCapabilities: { ...engineCapabilities('claude'), nativeComputer: nativeComputerAllowed, refresh: true, runtimeConfiguration: false },
    }));
    session.client.rpcHandlerManager.registerHandler('native-computer', async (request: any) => {
        if (request?.action !== 'start') return { active: false };
        if (!nativeComputerAllowed) throw new Error('当前设备或沙盒不支持原生电脑模式');
        session.sessionId = nativeResumeIdentity(session.claudeArgs, session.sessionId);
        if (!safeIdle || pending || exitReason || session.queue.size() || permissionHandler.hasPendingRequests() || backgroundTasks.size || refresh.pending) {
            throw new Error('请等待回合、排队消息、授权和后台任务结束后开启原生模式');
        }
        if (session.sessionId && !claudeCheckSession(session.sessionId, session.path)) throw new Error('原会话记录不可恢复，未切换原生模式');
        session.nativeComputer = true;
        void doSwitch();
        return { starting: true };
    });
    // Seed the resumed identity once. /clear deliberately resets this to null.
    session.sessionId ??= session.client.getMetadata()?.claudeSessionId ?? null;
    if (process.env.HAPPY_REFRESH_RECEIVE_SEQ !== undefined) {
        const id = session.client.getMetadata()?.claudeSessionId;
        const status = await checkEngineAuth('claude', session.path, session.claudeEnvVars);
        // A refresh resumes the thread it left, so its record has to be there.
        // A switch has no such thread by design — the conversation crosses as a
        // written handoff — and judging it by a record it was never meant to
        // have reported every completed switch as a failed one.
        const switched = process.env.HAPPY_REFRESH_ENGINE_SWITCH === '1';
        const rolledBackToLkg = process.env.HAPPY_MCP_USE_LKG_SNAPSHOT === '1';
        const failedRev = rolledBackToLkg ? (process.env.HAPPY_AUTO_RELOAD_EXPECTED_MCP_REV?.trim() || undefined) : undefined;
        const resumable = switched || (!!id && claudeCheckSession(id, session.path));
        const valid = resumable && status === 'ready';
        await session.client.updateMetadata(m => ({ ...m, engineAuth: { status, checkedAt: Date.now() },
            sessionConfigState: rolledBackToLkg ? 'error' : (valid ? 'applied' : 'error'),
            sessionConfigUpdatedAt: Date.now(),
            sessionConfigErrorKind: rolledBackToLkg ? 'auto_reload_rolled_back' : (valid ? undefined : 'verify'),
            ...(failedRev ? { lastFailedAutoReloadMcpRevision: failedRev } : {}),
            sessionConfigError: rolledBackToLkg
                ? '新 MCP 配置启动异常，已自动回退到上一份可用 MCP 配置'
                : (valid ? undefined
                    : switched ? `Claude 已接手，但登录核验未通过（${status}）。请在此设备完成 claude 登录。`
                    : 'Claude 刷新后认证或恢复记录核验失败，请检查设备；原会话身份已保留'),
        }));
    }

    // Set up callback to release delayed messages when permission is requested
    permissionHandler.setOnPermissionRequest((toolCallId: string) => {
        messageQueue.releaseToolCall(toolCallId);
    });

    // Create SDK to Log converter (pass responses from permissions)
    const sdkToLogConverter = new SDKToLogConverter({
        sessionId: session.sessionId || 'unknown',
        cwd: session.path,
        version: process.env.npm_package_version
    }, permissionHandler.getResponseLookup());


    // Handle messages
    let ongoingToolCalls = new Map<string, { parentToolCallId: string | null }>();
    let notifiedQuestionToolCalls = new Set<string>();
    let lastAssistantText = '';
    let lastTurnHadFailure = false;

    function onMessage(message: SDKMessage) {
        session.reliability?.claudeMessage(message);
        const failure = claudeTurnFailure(message);
        if (failure) {
            lastTurnHadFailure = true;
            // A terminal stop with no answer is settled once at onReady. An
            // earlier nonfatal report would close the worker board as blocked.
            if (!session.reliability?.emptyProviderStop || isQuotaFailure(failure) || isEngineAuthError(failure)) {
                session.onTurnFailure?.(failure);
            }
        }
        const usage = claudeTurnUsage(message);
        if (usage) session.onTurnUsage?.(usage);
        const total = claudeTurnTotal(message);
        if (total) session.onTurnTotal?.(total);
        if (message.type === 'result' && message.is_error && isEngineAuthError('result' in message ? String(message.result) : JSON.stringify(message.errors))) {
            void session.client.updateMetadata(m => ({ ...m, engineAuth: { status: 'required', checkedAt: Date.now() } }));
        } else if (message.type === 'assistant' && (message as any).error === 'authentication_failed') {
            void session.client.updateMetadata(m => ({ ...m, engineAuth: { status: 'required', checkedAt: Date.now() } }));
        }
        if (trackBackgroundTask(backgroundTasks, message)) void refresh.drain();

        // Write to message log
        formatClaudeMessageForInk(message, messageBuffer);

        // Track active tool calls & latest plain-text assistant reply
        if (message.type === 'assistant') {
            let umessage = message as SDKAssistantMessage;
            if (umessage.message.content && Array.isArray(umessage.message.content)) {
                const textParts: string[] = [];
                for (let c of umessage.message.content) {
                    if (c.type === 'tool_use') {
                        logger.debug('[remote]: detected tool use ' + c.id! + ' parent: ' + umessage.parent_tool_use_id);
                        ongoingToolCalls.set(c.id!, { parentToolCallId: umessage.parent_tool_use_id ?? null });
                        if (typeof (c as any).name === 'string') {
                            nativeSchedules.observeToolCall((c as any).name, (c as any).input, c.id);
                        }
                    } else if (c.type === 'text' && typeof (c as any).text === 'string') {
                        textParts.push((c as any).text);
                    }
                }
                if (!umessage.parent_tool_use_id && textParts.length > 0) {
                    lastAssistantText = textParts.join('\n').slice(-8000);
                }
            }
        }

        // Notify once when Claude asks the user a native clarifying question
        for (const toolCallId of getAskUserQuestionToolCallIds(message)) {
            if (notifiedQuestionToolCalls.has(toolCallId)) {
                continue;
            }
            notifiedQuestionToolCalls.add(toolCallId);
            session.api.push().sendSessionNotification({
                kind: 'question',
                metadata: session.client.getMetadata(),
                data: {
                    sessionId: session.client.sessionId,
                    tool: 'AskUserQuestion',
                    toolCallId,
                    type: 'question_request',
                    provider: 'claude',
                }
            });
        }

        if (message.type === 'user') {
            let umessage = message as SDKUserMessage;
            if (umessage.message.content && Array.isArray(umessage.message.content)) {
                for (let c of umessage.message.content) {
                    if (c.type === 'tool_result' && c.tool_use_id) {
                        if (!message.parent_tool_use_id) lastAssistantText = '';
                        ongoingToolCalls.delete(c.tool_use_id);
                        nativeSchedules.observeToolResult(
                            c.tool_use_id,
                            (c as any).content,
                            (c as any).is_error === true,
                        );

                        // When tool result received, release any delayed messages for this tool call
                        messageQueue.releaseToolCall(c.tool_use_id);
                    }
                }
            }
        }
        if (message.type === 'result') {
            nativeSchedules.refresh();
        }

        // Convert SDK message to log format and send to client
        const logMessage = sdkToLogConverter.convert(message);
        if (logMessage) {
            // Add permissions field to tool result content
            if (logMessage.type === 'user' && logMessage.message?.content) {
                const content = Array.isArray(logMessage.message.content)
                    ? logMessage.message.content
                    : [];

                // Modify the content array to add permissions to each tool_result
                for (let i = 0; i < content.length; i++) {
                    const c = content[i];
                    if (c.type === 'tool_result' && c.tool_use_id) {
                        const response = permissionHandler.getResponseForToolUseId(c.tool_use_id);

                        if (response) {
                            const permissions: PermissionsField = {
                                date: response.receivedAt || Date.now(),
                                result: response.approved ? 'approved' : 'denied'
                            };

                            // Add optional fields if they exist
                            if (response.mode) {
                                permissions.mode = response.mode;
                            }

                            if (response.allowTools && response.allowTools.length > 0) {
                                permissions.allowedTools = response.allowTools;
                            }

                            // Add permissions directly to the tool_result content object
                            content[i] = {
                                ...c,
                                permissions
                            };
                        }
                    }
                }
            }

            // Queue message with optional delay for tool calls
            if (logMessage.type === 'assistant' && message.type === 'assistant') {
                const assistantMsg = message as SDKAssistantMessage;
                const toolCallIds: string[] = [];

                if (assistantMsg.message.content && Array.isArray(assistantMsg.message.content)) {
                    for (const block of assistantMsg.message.content) {
                        if (block.type === 'tool_use' && block.id) {
                            toolCallIds.push(block.id);
                        }
                    }
                }

                if (toolCallIds.length > 0) {
                    // Check if this is a sidechain tool call (has parent_tool_use_id)
                    const isSidechain = assistantMsg.parent_tool_use_id !== undefined;

                    if (!isSidechain) {
                        // Top-level tool call - queue with delay
                        messageQueue.enqueue(logMessage, {
                            delay: 250,
                            toolCallIds
                        });
                        return; // Don't queue again below
                    }
                }
            }

            // Queue all other messages immediately (no delay)
            messageQueue.enqueue(logMessage);
        }

        // Insert a fake message to start the sidechain
        if (message.type === 'assistant') {
            let umessage = message as SDKAssistantMessage;
            if (umessage.message.content && Array.isArray(umessage.message.content)) {
                for (let c of umessage.message.content) {
                    if (c.type === 'tool_use' && c.name === 'Task' && c.input && typeof (c.input as any).prompt === 'string') {
                        const logMessage2 = sdkToLogConverter.convertSidechainUserMessage(c.id!, (c.input as any).prompt);
                        if (logMessage2) {
                            messageQueue.enqueue(logMessage2);
                        }
                    }
                }
            }
        }
    }

    try {
        // A restored runner has no active query. Its previous process already
        // crossed the safe refresh boundary; queued input remains untouched.
        if (!session.nativeFallback && nativeComputerAllowed
            && session.client.getMetadata()?.sessionConfigState !== 'error') {
            try {
                session.sessionId = nativeResumeIdentity(session.claudeArgs, session.sessionId);
                if (session.sessionId && !claudeCheckSession(session.sessionId, session.path)) throw new Error('原会话恢复记录不可用');
                session.nativeComputer = true;
                exitReason = 'switch';
            } catch (error) {
                session.nativeFallback = true;
                session.client.sendSessionEvent({ type: 'message', message: String(error) });
            }
        }

        // Track session ID to detect when it actually changes
        // This prevents context loss when mode changes (permission mode, model, etc.)
        // without starting a new session. Only reset parent chain when session ID
        // actually changes (e.g., new session started or /clear command used).
        // See: https://github.com/anthropics/happy-cli/issues/143
        let previousSessionId: string | null = null;
        let consecutiveLaunchErrors = 0;
        while (!exitReason) {
            logger.debug('[remote]: launch');
            messageBuffer.addMessage('═'.repeat(40), 'status');

            // Only reset parent chain and show "new session" message when session ID actually changes
            const isNewSession = session.sessionId !== previousSessionId;
            if (isNewSession) {
                messageBuffer.addMessage('Starting new Claude session...', 'status');
                permissionHandler.reset();
                attention.settleAll(); // Reset permissions before starting new session
                sdkToLogConverter.resetParentChain(); // Reset parent chain for new conversation
                logger.debug(`[remote]: New session detected (previous: ${previousSessionId}, current: ${session.sessionId})`);
            } else {
                messageBuffer.addMessage('Continuing Claude session...', 'status');
                logger.debug(`[remote]: Continuing existing session: ${session.sessionId}`);
            }

            previousSessionId = session.sessionId;
            const controller = new AbortController();
            abortController = controller;
            session.reliabilityQueued = () => !!pending;
            session.reliabilityWaiting = () => controller.signal.aborted || !!exitReason || permissionHandler.hasPendingRequests() || backgroundTasks.size > 0 || nativeSchedules.hasActiveSchedules();
            abortFuture = new Future<void>();
            let modeHash: string | null = null;
            let mode: EnhancedMode | null = null;
            let initialized = false;
            const activeWorkerTurn = () => !safeIdle && !pending && modeHash !== null
                && session.client.getMetadata()?.orchestration?.role === 'worker';
            const discardMissingSession = async (id: string) => {
                const replaced = () => (session.sessionId && session.sessionId !== id)
                    || (session.client.getMetadata()?.claudeSessionId && session.client.getMetadata()?.claudeSessionId !== id);
                if (replaced() || exitReason || controller.signal.aborted) return false;
                await session.client.updateMetadata(m => {
                    if (m.claudeSessionId !== id) return m;
                    const next = { ...m };
                    delete next.claudeSessionId;
                    return next;
                });
                if (replaced() || session.client.getMetadata()?.claudeSessionId) return false;
                session.clearSessionId();
                session.consumeOneTimeFlags();
                sdkToLogConverter.resetParentChain();
                return true;
            };
            try {
                if (session.blockedClaudeResumeId) {
                    // A running query may already have carried /clear across its
                    // restart boundary. Otherwise only an authorized reset wakes us.
                    if (!hasCarriedReset() && !await waitForClaudeReset(session.queue, controller.signal)) {
                        if (session.queue.isClosed()) exitReason = 'exit';
                        continue;
                    }
                    pending = null;
                    if (!await discardMissingSession(session.blockedClaudeResumeId)) {
                        session.client.sendSessionEvent({ type: 'message', message: '未能清理原会话，请新建会话后重新发送。' });
                        continue;
                    }
                    session.blockedClaudeResumeId = null;
                    session.client.sendSessionEvent({ type: 'message', message: '已清理上下文，请重新发送需要处理的消息。' });
                    continue;
                }
                await claudeRemote({
                    sessionId: session.sessionId,
                    metadata: session.client.getMetadata(),
                    migratedSessionId: session.migratedSessionId,
                    discardMissingSession,
                    lmcSessionId: session.client.sessionId,
                    path: session.path,
                    allowedTools: session.allowedTools ?? [],
                    allowWorkerPermissionControl: session.client.getMetadata()?.orchestration?.role === 'worker',
                    includeAutoTitlePrompt: shouldAutoTitleSession(session.client.getMetadata(), {
                        resumed: Boolean(session.sessionId),
                    }),
                    mcpServers: session.mcpServers,
                    hookSettingsPath: session.hookSettingsPath,
                    jsRuntime: session.jsRuntime,
                    marketplaceCatalogPrompt: session.marketplaceCatalogPrompt,
                    checkMarketplaceDelta: session.checkMarketplaceDelta,
                    canCallTool: permissionHandler.handleToolCall,
                    isAborted: (toolCallId: string) => {
                        return permissionHandler.isAborted(toolCallId);
                    },
                    nextMessage: async () => {
                        if (exitReason) return null;
                        // A batch carried across a query restart must go through the
                        // same attachment preparation and initialize the new mode hash.
                        const carried = pending;
                        pending = null;
                        let msg = carried ?? await session.queue.waitForMessagesAndGetAsString(controller.signal);

                        // Check if mode has changed
                        if (msg) {
                            safeIdle = false;
                            lastTurnWasRoutine = msg.isRoutineTurn === true;
                            doneNotifier.cancel();
                            // Claude SDK enforces `default` permissionMode below before executing any mission turn.
                            await session.dynamicMission?.onTurnStart(msg.message, { permissionMode: 'default' });
                            session.onTurnStarted?.(msg.message);
                            const latest = session.getRefreshSettings();
                            if (Object.prototype.hasOwnProperty.call(latest, 'permissionMode')) msg.mode = { ...msg.mode, permissionMode: normalizeRemotePermissionMode(latest.permissionMode) };
                            msg.mode = { ...msg.mode, fastMode: session.getNativeMode().fastMode };
                            const effectiveTurnPermissionMode = session.dynamicMission?.isMissionGateActiveForCurrentTurn()
                                ? 'default'
                                : msg.mode.permissionMode;
                            const boundary = decideQueryBoundary({ runningModeHash: modeHash, batchHash: msg.hash, isolate: !!msg.isolate, carried: !!carried, backgroundTasks: backgroundTasks.size });
                            if (boundary === 'restart') {
                                logger.debug('[remote]: mode has changed, pending message');
                                pending = msg;
                                return null;
                            }
                            if (boundary === 'defer-mode-change') {
                                // Ending the query now would wait on background tasks that may
                                // never finish. Run this batch in the current query; a later
                                // batch in the new mode restarts once the tasks are done. The
                                // permission mode still applies at once, it needs no restart.
                                logger.debug(`[remote]: mode change deferred while ${backgroundTasks.size} background task(s) run`);
                                await permissionHandler.handleModeChange(effectiveTurnPermissionMode);
                            } else {
                                modeHash = msg.hash;
                                mode = msg.mode;
                                await permissionHandler.handleModeChange(effectiveTurnPermissionMode);
                            }

                            // Per-message attachments are already claimed by the message
                            // when it was pushed onto the queue, so there is no race window
                            // to wait out here — just consume what travelled with the batch.
                            const attachments = msg.attachments ?? [];
                            if (attachments.length > 0) {
                                // Every file lands on this Mac first; the note tells Claude
                                // where. Images additionally go along as image blocks.
                                const saved = await saveAttachmentsToInbox(attachments, { projectPath: session.path, sessionId: session.client.sessionId });
                                const messageText = msg.message + formatInboxNote(saved);
                                const contentBlocks: ContentBlockParam[] = [];
                                // Anthropic Vision caps inline base64 images at 10 MB (~7.5 MB raw).
                                // Above 7 MiB raw, keep the saved inbox path in messageText without inlining
                                // so oversized high-res images never poison this turn or subsequent turns.
                                const maxInlineImageBytes = 7 * 1024 * 1024;
                                for (const att of attachments) {
                                    // Detect media type from the decrypted bytes' magic header
                                    // rather than trusting the wire-supplied mimeType. iOS image
                                    // pickers happily report things like "image/heic" or no
                                    // mimeType at all, which the Anthropic API rejects with a
                                    // strict enum validation error. If the bytes look like one
                                    // of the four formats Claude accepts, send that label —
                                    // otherwise skip the attachment with a debug log.
                                    const detected = detectClaudeImageMime(att.data);
                                    if (!detected) {
                                        logger.debug(`[remote] Attachment is not an image, delivered by path only: ${att.name}, claimed mimeType=${att.mimeType}`);
                                        continue;
                                    }
                                    if (att.data.byteLength > maxInlineImageBytes) {
                                        logger.debug(`[remote] Image exceeds Claude inline limit (${att.data.byteLength} bytes > ${maxInlineImageBytes}), delivered by path only: ${att.name}`);
                                        continue;
                                    }
                                    contentBlocks.push({
                                        type: 'image' as const,
                                        source: {
                                            type: 'base64' as const,
                                            media_type: detected,
                                            data: Buffer.from(att.data).toString('base64'),
                                        },
                                    });
                                }
                                contentBlocks.push({ type: 'text' as const, text: messageText });
                                logger.debug(`[remote] Combined ${contentBlocks.length - 1} image(s) with text message; ${saved.length} file(s) saved to inbox`);
                                return {
                                    message: contentBlocks,
                                    goalText: msg.message,
                                    mode: msg.mode,
                                    ...(msg.isRoutineTurn ? { isRoutineTurn: true } : {}),
                                };
                            }

                            return {
                                message: msg.message,
                                goalText: msg.message,
                                mode: msg.mode,
                                ...(msg.isRoutineTurn ? { isRoutineTurn: true } : {}),
                            }
                        }

                        // Exit
                        return null;
                    },
                    onSessionFound: (sessionId) => {
                        // Update converter's session ID when new session is found
                        sdkToLogConverter.updateSessionId(sessionId);
                        session.onSessionFound(sessionId);
                    },
                    prepareGoalMessage: session.prepareGoalMessage,
                    onSDKMetadata: (metadata) => {
                        initialized = true;
                        logger.debug('[remote] SDK metadata received, updating session:', metadata);
                        session.onMcpStartupReady?.(metadata.mcpServers ?? []);
                        session.client.updateMetadata((currentMetadata) => ({
                            ...currentMetadata,
                            tools: metadata.tools,
                            slashCommands: metadata.slashCommands,
                            mcpServers: metadata.mcpServers,
                            skills: metadata.skills,
                        }));
                    },
                    onUsageLimits: (patch) => {
                        // Merging against currentAgentState re-hydrates window
                        // state across claudeRemote re-entries (mode switches).
                        session.client.updateAgentState((currentAgentState) => ({
                            ...currentAgentState,
                            usageLimits: mergeUsageLimits(currentAgentState.usageLimits, patch),
                        }));
                    },
                    onQueryReady: (q) => {
                        activeSetFastMode = q.setFastMode ?? null;
                        permissionHandler.setPermissionModeUpdater(async (mode) => {
                            await q.setPermissionMode(mode);
                        });
                    },
                    onThinkingChange: (isThinking) => {
                        if (isThinking) doneNotifier.cancel();
                        session.onThinkingChange(isThinking);
                    },
                    claudeEnvVars: session.claudeEnvVars,
                    claudeArgs: session.claudeArgs,
                    onMessage,
                    // A live hub can become a worker without restarting the SDK stream.
                    onStreamActivity: () => { if (session.reliability?.monitoring) session.reliability.alive(); },
                    onCompletionEvent: (message: string) => {
                        logger.debug(`[remote]: Completion event: ${message}`);
                        session.client.sendSessionEvent({ type: 'message', message });
                    },
                    onSessionReset: () => {
                        logger.debug('[remote]: Session reset');
                        session.clearSessionId();
                    },
                    onSteerReady: steer => { session.steerReliability = steer; },
                    onReady: async (outcome = 'completed') => {
                        consecutiveLaunchErrors = 0;
                        let turnClean = outcome === 'completed' && !lastTurnHadFailure && !controller.signal.aborted;
                        lastTurnHadFailure = false;
                        if (controller.signal.aborted || outcome === 'reset') session.reliability?.stop();
                        // The turn is over, so any task the engine did not mark
                        // backgrounded is over with it — including one whose
                        // terminal message never arrived.
                        releaseForegroundTasks(backgroundTasks);
                        const decision = session.reliability?.end(turnClean, !turnClean ? 'provider_error' : undefined);
                        const finalReply = lastAssistantText;
                        lastAssistantText = '';
                        if (decision === 'retry') return RESCUE;
                        if (decision === 'failed') {
                            turnClean = false;
                            if (!session.reliability?.timedOut) {
                                const reason = session.reliability?.failureReason ?? EMPTY_FAILURE;
                                session.client.sendSessionEvent({ type: 'message', message: reason });
                                await session.onTurnFailure?.(reason, true);
                            }
                        }
                        session.client.closeClaudeSessionTurn(decision === 'failed' || outcome === 'failed' ? 'failed' : 'completed');
                        if (turnClean) session.onTurnCompleted?.(finalReply);
                        safeIdle = true;
                        attention.settleAll();
                        await refresh.drain();
                        if (turnClean && !pending && session.queue.size() === 0) {
                            doneNotifier.schedule({
                                data: {
                                    sessionId: session.client.sessionId,
                                    type: 'ready',
                                    provider: 'claude',
                                },
                            });
                            session.api.push().sendSessionNotification({
                                kind: 'done',
                                metadata: session.client.getMetadata(),
                                data: {
                                    sessionId: session.client.sessionId,
                                    type: 'ready',
                                    provider: 'claude',
                                }
                            });
                        }
                        return undefined;
                    },
                    signal: abortController.signal,
                });
                // Some SDK transports end the iterator without throwing when
                // the child exits before init. The dequeued prompt is gone.
                if (!initialized && !exitReason && !controller.signal.aborted && activeWorkerTurn()) {
                    throw new Error('Claude process exited before initialization');
                }
                
                // An isolated first batch can request a restart before the SDK
                // ever sees --resume. Keep that identity for the carried batch.
                if (!pending) session.consumeOneTimeFlags();
                consecutiveLaunchErrors = 0;
                
                if (!exitReason && abortController.signal.aborted) {
                    session.client.closeClaudeSessionTurn('cancelled');
                    if (!session.reliability?.timedOut) session.client.sendSessionEvent({ type: 'message', message: 'Aborted by user' });
                }
            } catch (e) {
                logger.debug('[remote]: launch error', e);
                if (e instanceof Error && isEngineAuthError(e.message)) {
                    void session.client.updateMetadata(m => ({ ...m, engineAuth: { status: 'required', checkedAt: Date.now() } }));
                }
                if (process.env.HAPPY_REFRESH_RECEIVE_SEQ !== undefined && e instanceof Error && e.message.includes('恢复记录不可用')) {
                    await session.client.updateMetadata(m => ({ ...m, sessionConfigState: 'error', sessionConfigError: e.message, sessionConfigUpdatedAt: Date.now() }));
                    exitReason = 'exit';
                }
                // The SDK reports our own abort as a thrown error ("Claude Code
                // process aborted by user"), which used to reach the transcript
                // as "Process exited unexpectedly". Stop, 打断 and promote all
                // land here; it is a cancelled turn, not a failure.
                if (!exitReason && abortController?.signal.aborted) {
                    consecutiveLaunchErrors = 0;
                    session.client.closeClaudeSessionTurn('cancelled');
                    if (!session.reliability?.timedOut) session.client.sendSessionEvent({ type: 'message', message: 'Aborted by user' });
                    continue;
                }
                if (exitReason) continue;
                const resetRequired = e instanceof ClaudeContextResetRequired;
                if (resetRequired) {
                    // Cancel any outstanding nextMessage waiter from the failed
                    // query. The next iteration waits for /clear, never retries.
                    controller.abort();
                    session.blockedClaudeResumeId = e.resumeId;
                    doneNotifier.cancel();
                }
                // Neither waiting for /clear nor reopening the query replays a
                // consumed dispatch. Both recovery errors are terminal for it.
                const lostWorkerTurn = activeWorkerTurn();
                if (lostWorkerTurn) {
                    const detail = e instanceof Error ? e.message : '';
                    const reason = e instanceof ConversationUnavailable ? 'Claude conversation unavailable'
                        : isQuotaFailure(detail) ? 'Claude quota exceeded'
                        : isEngineAuthError(detail) ? 'Claude authentication failed'
                        : 'Claude worker exited unexpectedly';
                    await session.onTurnFailure?.(reason, true);
                }
                if (resetRequired || lostWorkerTurn) {
                    lastAssistantText = '';
                    lastTurnHadFailure = false;
                }
                if (!exitReason && resetRequired) {
                    session.client.closeClaudeSessionTurn('failed');
                    session.client.sendSessionEvent({ type: 'message', message: e.message });
                    continue;
                }
                if (!exitReason) {
                    consecutiveLaunchErrors += 1;
                    const backoffMs = Math.min(15_000, 500 * (2 ** Math.min(consecutiveLaunchErrors - 1, 5)));
                    session.client.closeClaudeSessionTurn('failed');
                    session.client.sendSessionEvent({ type: 'message', message: e instanceof ConversationUnavailable ? e.message : launchFailureMessage(e) });
                    logger.debug(`[remote]: backing off ${backoffMs}ms after launch error #${consecutiveLaunchErrors}`);
                    await new Promise<void>((resolve) => {
                        if (exitReason) {
                            resolve();
                            return;
                        }
                        wakeLaunchBackoff = resolve;
                        launchBackoffTimer = setTimeout(() => {
                            launchBackoffTimer = null;
                            wakeLaunchBackoff = null;
                            resolve();
                        }, backoffMs);
                        launchBackoffTimer.unref?.();
                    });
                    continue;
                }
            } finally {

                logger.debug('[remote]: launch finally');
                activeSetFastMode = null;
                safeIdle = true;
                releaseForegroundTasks(backgroundTasks);

                // Terminate all ongoing tool calls
                for (let [toolCallId, { parentToolCallId }] of ongoingToolCalls) {
                    const converted = sdkToLogConverter.generateInterruptedToolResult(toolCallId, parentToolCallId);
                    if (converted) {
                        logger.debug('[remote]: terminating tool call ' + toolCallId + ' parent: ' + parentToolCallId);
                        session.client.sendClaudeSessionMessage(converted);
                    }
                }
                ongoingToolCalls.clear();
                nativeSchedules.clear();

                // Flush any remaining messages in the queue
                logger.debug('[remote]: flushing message queue');
                await messageQueue.flush();
                messageQueue.destroy();
                logger.debug('[remote]: message queue flushed');

                // Reset abort controller and future
                session.reliability?.stop();
                session.steerReliability = session.reliabilityWaiting = session.reliabilityQueued = undefined;
                abortController = null;
                abortFuture?.resolve(undefined);
                abortFuture = null;
                logger.debug('[remote]: launch done');
                permissionHandler.reset();
                attention.settleAll();
                modeHash = null;
                mode = null;
                if (!exitReason) await refresh.drain();
            }
        }
    } finally {
        session.client.rpcHandlerManager.unregisterHandler('native-computer');
        stopWatchingConfiguration();
        session.client.rpcHandlerManager.unregisterHandler('configure-session');
        session.client.rpcHandlerManager.unregisterHandler('cancel-session-refresh');
        if ((exitReason as 'switch' | 'exit' | null) === 'switch') await session.client.updateMetadata(m => ({ ...m,
            sessionCapabilities: { ...engineCapabilities('claude'), refresh: false, runtimeConfiguration: false },
            ...(refresh.pending ? { sessionConfigState: 'error' as const, sessionConfigError: '已切换至本地终端，取消待执行刷新', sessionConfigUpdatedAt: Date.now() } : {}),
        }));
        refresh.dispose();
        nativeSchedules.dispose();
        // Clean up permission handler
        permissionHandler.reset();
        attention.stop();
        doneNotifier.stop();

        // Reset Terminal
        const t0 = Date.now();
        logger.debug(`[remote]: cleanup begin exitReason=${exitReason} hasInk=${!!inkInstance} rawMode=${(process.stdin as any).isRaw}`);
        if (inkInstance) {
            inkInstance.unmount();
        }
        logger.debug(`[remote]: ink.unmount() done +${Date.now() - t0}ms rawMode=${(process.stdin as any).isRaw}`);

        // Drain any keystrokes that landed in stdin while Ink owned it (e.g.
        // extra spaces from the double-space switch confirmation, or anything
        // typed before the user perceives that the switch has completed) so
        // they don't leak into the next interactive child process when local
        // mode takes stdin back via stdio: 'inherit'. Raw mode stays on for
        // the whole window so the kernel does not echo any in-flight bytes
        // at whatever screen position Ink last left the cursor.
        await cleanupStdinAfterInk({
            stdin: process.stdin,
            drainMs: 150,
            onDebug: (event) => {
                logger.debug(`[remote]: stdin drain ${event.bytes}B / ${event.chunks} chunk(s) +${Date.now() - t0}ms`);
            },
        });
        logger.debug(`[remote]: cleanup done +${Date.now() - t0}ms rawMode=${(process.stdin as any).isRaw}`);
        messageBuffer.clear();

        // Resolve abort future
        if (abortFuture) { // Just in case of error
            abortFuture.resolve(undefined);
        }
    }

    return exitReason || 'exit';
}

/**
 * Detect the image media type Claude accepts from the decrypted blob's
 * magic-byte header. The wire-supplied mimeType is unreliable (iOS picker
 * reports things like "image/heic" or no value at all), and the Anthropic
 * API enforces a strict enum on `image.source.base64.media_type`. Returning
 * null when the bytes don't match a supported format causes the caller to
 * drop the attachment instead of shipping an invalid request that the API
 * rejects with HTTP 400.
 */
function detectClaudeImageMime(bytes: Uint8Array): 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp' | null {
    if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) {
        return 'image/png';
    }
    if (bytes.length >= 3 && bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
        return 'image/jpeg';
    }
    if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
        return 'image/gif';
    }
    if (
        bytes.length >= 12 &&
        bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
        bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    ) {
        return 'image/webp';
    }
    return null;
}
