import { RESCUE, EMPTY_FAILURE } from '@/modules/common/turnReliability';
import { createSpecialistRosterNotice } from '@/modules/marketplace/specialistRoster';
import { nativeRefresh, type BackgroundWorkChoice } from './refresh';
import { nativeAccessPromptVisible, nativePermissionHook, nativePreToolUseAttention } from './permissions';
import { PermissionHandler } from '../utils/permissionHandler';
import { createDebouncedDoneNotifier, createSessionAttentionNotifier } from '@/modules/attention/attentionEvents';
import { watchSessionConfiguration } from '@/modules/orchestration/workerConfig';
import { normalizeRemotePermissionMode } from '../utils/permissionMode';
import { claudeTurnFailure } from '@/modules/orchestration/quota';
import { normalizeClaudeGoalEcho } from '../claudeAutomaticGoal';
import { runtimeVersion } from '@/runtime/managedRuntime';
import { randomUUID } from 'node:crypto';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Session } from '../session';
import type { EnhancedMode } from '../loop';
import type { TakenItem } from '@/utils/MessageQueue2';
import { claudeExecutable, engineCapabilities } from '@/runtime/managedRuntime';
import { createSessionScanner } from '../utils/sessionScanner';
import { isClaudeBypassEquivalent, mapToClaudeMode } from '../utils/permissionMode';
import { ensureClaudeOwnerWorkspaceTrusted } from './claudeTrust';
import { claudeChromeChoice } from '@/runtime/computerUse';
import { systemPrompt } from '../utils/systemPrompt';
import { resolveClaudeBaseSystemPrompt, shouldAutoTitleSession } from '@/modules/common/sessionAutoTitle';
import { isQueuedWorkerReport, registerQueueControlHandlers, type QueueControls } from '@/utils/sessionQueueControl';
import { saveAttachmentsToInbox, formatInboxNote } from '@/modules/common/attachmentInbox';
import { NativeBackgroundTasks } from './backgroundTasks';
import { NativeExitGuard, nativeExitConfirmation, type NativeExitChoice } from './exitGuard';
export { nativeExitConfirmation, NATIVE_EXIT_REFUSED } from './exitGuard';
import { hashObject } from '@/utils/deterministicJson';
import { logger } from '@/ui/logger';
import { startNativeInteractiveProcess, type NativeHook } from './interactiveProcess';
import { encodeNativeInput, nativeBlockingMenu, nativeBlockingMenuNotice, nativeComposerHasDraft, nativeStaleResumeChoice, sanitizeNativeText, unwrapNativePaste, NATIVE_TEXT_LIMIT, type NativeInputRequest } from './terminalRelay';
import { LMC_OPTIONS_SYSTEM_PROMPT, type AgentSleepState } from 'lmc-wire';
import { createNativeScheduleTracker } from '@/modules/orchestration/workerAutoArchive';
import { isHub } from '@/modules/orchestration/hubGuard';
import { extractTaskTargetFromPrompt } from '@/modules/orchestration/activeTaskTarget';
import { publishEngineDiagnostic, startSessionProgressMonitor } from '@/modules/diagnostics/noProgress';
import { detectSystemPrompt, systemPromptHint } from '@/modules/diagnostics/systemDiagnostics';
import { getSharedRuntime } from '@/daemon/sharedRuntime';
import { isMissionDispatchedPrompt } from '@/modules/missions/liveMissionRuntime';

// The native enqueue receipt and ordinary Enter path were verified on 2.1.286.
// Unknown/older runtimes must not advertise a transport they cannot acknowledge.
export function supportsNativeSteering(version: string | undefined): boolean {
    const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(version ?? '')?.slice(1).map(Number);
    return !!parts && (parts[0] > 2 || (parts[0] === 2 && (parts[1] > 1 || (parts[1] === 1 && parts[2] >= 286))));
}

/** Family and dash-separated version of a Claude id: claude-fable-5-2, claude-opus-5[1m], claude-sonnet-4-5-20250929. */
function claudeModelRank(model: string): { family: string; version: number[] } | undefined {
    const match = /^claude-([a-z]+)-(\d+(?:-\d{1,2})*)(?:-\d{8})?(?:\[[^\]]*\])?$/i.exec(model);
    return match ? { family: match[1].toLowerCase(), version: match[2].split('-').map(Number) } : undefined;
}

/** Model a Claude 2.1.345+ hook reports for the main conversation; subagent hooks and malformed values are ignored. */
export function nativeHookModel(hook: Pick<NativeHook, 'model' | 'contextWindowSize' | 'agentId'>): { model: string; contextWindowSize?: number } | undefined {
    if (hook.agentId !== undefined && hook.agentId !== null && hook.agentId !== '') return undefined;
    if (typeof hook.model !== 'string' || !/^[\w.:@/\[\]-]{1,200}$/.test(hook.model)) return undefined;
    const size = hook.contextWindowSize;
    return { model: hook.model, ...(typeof size === 'number' && Number.isSafeInteger(size) && size > 0 ? { contextWindowSize: size } : {}) };
}

/**
 * A notice for a model switch nobody chose: Claude 2.1.345+ safeguards move
 * Fable 5.2 to 5.1 and Opus 5.5 to 5, and `--fallback-model` takes over on
 * overload. Other switches (another family, an upgrade, the configured model)
 * are treated as the person's own `/model` choice and stay silent.
 */
export function nativeModelSwitchNotice(from: { model: string; contextWindowSize?: number }, to: { model: string; contextWindowSize?: number },
    configured: Pick<EnhancedMode, 'model' | 'fallbackModel'>): string | undefined {
    if (from.model === to.model || to.model === configured.model) return undefined;
    const a = claudeModelRank(from.model), b = claudeModelRank(to.model);
    const lower = !!a && !!b && a.family === b.family && (() => {
        for (let i = 0; i < Math.max(a.version.length, b.version.length); i++) {
            const diff = (b.version[i] ?? 0) - (a.version[i] ?? 0);
            if (diff) return diff < 0;
        }
        return false;
    })();
    if (!lower && to.model !== configured.fallbackModel) return undefined;
    const window = from.contextWindowSize && to.contextWindowSize && from.contextWindowSize !== to.contextWindowSize
        ? `，上下文窗口 ${from.contextWindowSize.toLocaleString('en-US')} → ${to.contextWindowSize.toLocaleString('en-US')} tokens` : '';
    return `Claude 已自动将模型从 ${from.model} 切换为 ${to.model}${window}（安全策略或回退触发，并非手动选择）。`;
}

/** How long a refused exit keeps LMC from asking again. */
const EXIT_REFUSAL_HOLD_MS = 10 * 60_000;
/** Wait before surfacing a silent non-composer stall while queued prompts are waiting. */
const COMPOSER_STALL_WARN_MS = 15_000;
/** Wait before an autonomous worker falls back from a wedged native PTY to headless SDK. */
const WORKER_NATIVE_FALLBACK_MS = 30_000;
/** Minimum interval before retrying a stale-session resume menu choice once. */
const STALE_RESUME_RETRY_MS = 5_000;

function formatNativeBlockerTail(lines: string[]): string {
    const tail = lines
        .map(line => line.trim())
        .filter(Boolean)
        .slice(-6)
        .map(line => (line.length > 160 ? `${line.slice(0, 159)}…` : line));
    return tail.length > 0 ? tail.join('\n') : '（终端当前无可见输出）';
}

type SteerResult = { steered: boolean; reason?: string; restore?: boolean };
type NativeGuidance = {
    key: string; outputRevision: number;
    text: string; startedAt: number; writing: boolean; submitted: boolean; written: boolean;
    settled: boolean; confirmed: boolean; modelDeferred: boolean; resolve: (result: SteerResult) => void;
    timer?: ReturnType<typeof setTimeout>;
};

function nativeRuntimeMode(mode: EnhancedMode): EnhancedMode {
    return {
        ...mode,
        permissionMode: mapToClaudeMode(mode.permissionMode),
        // The app attaches this exact built-in prompt to ordinary messages.
        // It is already installed at native startup, including after refresh.
        // Any custom append remains a real runtime policy change.
        appendSystemPrompt: mode.appendSystemPrompt?.startsWith(LMC_OPTIONS_SYSTEM_PROMPT) ? (mode.appendSystemPrompt.slice(LMC_OPTIONS_SYSTEM_PROMPT.length).trim() || undefined) : mode.appendSystemPrompt,
    };
}

export async function claudeNativeLauncher(session: Session): Promise<'switch' | 'exit' | 'restart' | 'refresh'> {
    // Fail closed: shared member sessions (both native shared runtime and legacy override sessions)
    // must NEVER run Claude's unlocked native computer-use launcher on the host desktop.
    if (session.isSharedAccount || getSharedRuntime()) {
        session.nativeComputer = false;
        session.nativeFallback = true;
        return 'switch';
    }
    const resume = !!session.sessionId && !session.nativeUnwritten;
    session.nativeUnwritten = !resume;
    const id = session.sessionId ?? randomUUID();
    const settings = nativeRuntimeMode(session.queue.queue[0]?.mode ?? session.getNativeMode());
    let phase: 'starting' | 'idle' | 'busy' | 'stopping' | 'sending' | 'unconfirmed' | 'unresponsive' | 'exited' = 'starting';
    let turnStatus: 'completed' | 'failed' = 'completed';
    let cleanStopCompleted = false;
    let recoveryKey: string | undefined;
    let lastTurnWasRoutine = false;
    let exitRefusedAt = 0;
    let exitRefusedWork: string[] = [];
    let exitPurpose: 'switch' | 'restart' | 'refresh' = 'switch';
    let retainedPurpose: 'switch' | 'restart' | 'refresh' = exitPurpose;
    const attention = createSessionAttentionNotifier(() => session.client);
    const pendingHookAttention = new Set<string>();
    const settleHookAttention = (key?: string) => {
        if (key && pendingHookAttention.has(key)) {
            pendingHookAttention.delete(key);
            attention.settled(key);
            return;
        }
        for (const pendingKey of pendingHookAttention) attention.settled(pendingKey);
        pendingHookAttention.clear();
    };
    const permissions = new PermissionHandler(session, attention);
    if (session.missionRuntime) {
        permissions.setMissionGateController(session.missionRuntime.gateController);
        permissions.setMissionAuthorizer(session.missionRuntime.authorizeToolCall);
    } else if (session.dynamicMission) {
        const dyn = session.dynamicMission;
        permissions.setDynamicMissionGate({
            isActive: () => dyn.isMissionGateActiveForCurrentTurn(),
            authorize: (action) => dyn.authorizeToolCall(action),
        });
    }
    permissions.reset('Previous Claude transport exited');
    await permissions.handleModeChange(normalizeRemotePermissionMode(settings.permissionMode));
    let stopWatchingConfiguration = () => {};
    let refresh: ReturnType<typeof nativeRefresh> | undefined;
    let stopped = false;
    let pending: TakenItem<EnhancedMode>[] = [];
    // A prepared attachment can move to the next bounded batch. Keep its note
    // until consumed/withdrawn so it is not saved again (or lost to a filename
    // collision) merely because the preceding prompt filled the terminal.
    const attachmentNotes = new Map<string, string>();
    let pendingText = '';
    let deliveryStartedAt = 0;
    let deliveryOutputRevision = 0;
    let deliveryGeneration = 0;
    let deliveryTimer: ReturnType<typeof setTimeout> | undefined;
    let workerDeliveryStallTimer: ReturnType<typeof setTimeout> | undefined;
    const WORKER_DELIVERY_STALL_MS = 30_000;
    const customTmp = session.claudeEnvVars?.TMPDIR?.trim() || globalThis.process.env.TMPDIR?.trim();
    const baseTmp = customTmp || tmpdir();
    const spilledPromptPaths: string[] = [];
    const LOCAL_NATIVE_COMMAND_RE = /^\s*(?:!|\/[a-z][\w:-]*(?:\s|$))/i;
    const prepareNativePasteText = (rawText: string): string => {
        if (rawText.length <= NATIVE_TEXT_LIMIT) return rawText;
        // Genuine local slash/bang commands must reach Claude verbatim and cannot be spilled into a file read.
        // Code starting with `/*` or `//` or absolute file paths like `/Volumes/...` still spill cleanly.
        if (LOCAL_NATIVE_COMMAND_RE.test(rawText)) return rawText;
        if (customTmp) mkdirSync(baseTmp, { recursive: true, mode: 0o700 });
        const spillPath = join(baseTmp, `lmc-claude-long-msg-${globalThis.process.pid}-${randomUUID()}.md`);
        try {
            writeFileSync(spillPath, rawText, { mode: 0o600, flag: 'wx' });
        } catch (err) {
            try { unlinkSync(spillPath); } catch { /* best-effort cleanup of partial file */ }
            throw err;
        }
        spilledPromptPaths.push(spillPath);
        while (spilledPromptPaths.length > 64) {
            const oldest = spilledPromptPaths.shift();
            if (oldest) { try { unlinkSync(oldest); } catch { /* best-effort */ } }
        }
        const headerLines = rawText
            .split('\n')
            .map(line => line.trim())
            .filter(Boolean)
            .slice(0, 3);
        const keepHeader = headerLines[0] && /^\[(?:from |task )/i.test(headerLines[0])
            ? `${headerLines.join('\n').slice(0, 240)}\n\n`
            : '';
        return sanitizeNativeText(
            `${keepHeader}[超长消息共 ${rawText.length} 字符，超过原生终端单次粘贴上限，完整原文已保存至 ${spillPath}。请立即调用 Read 工具完整读取该文件，并严格按照文件中的全部要求执行。]`,
        );
    };
    let deliveryBlocked = false;
    let blockedKey: string | null = null;
    let interruptRevision: number | null = null;
    // Escape does not always stop a running step. Past this grace an unanswered
    // interrupt stops blocking guidance and may be retried; a late idle
    // composer still closes the turn.
    const INTERRUPT_GRACE_MS = 20_000;
    let interruptAt = 0;
    let interruptNoticed = false;
    const interruptPending = () => interruptRevision !== null && Date.now() - interruptAt < INTERRUPT_GRACE_MS;
    let draftClears = 0;
    let turnSerial = 0;
    let turnIsHub = isHub(session.client.getMetadata());
    let guidance: NativeGuidance | undefined;
    let queueControls: QueueControls | undefined;
    /** Worker reports already offered to a running turn; each gets one automatic try. */
    const offeredReports = new Set<string>();
    const echoes: string[] = [];
    const usageByMessage = new Map<string, { inputTokens: number; outputTokens: number }>();
    let commands = session.client.getMetadata()?.slashCommands ?? [];
    let nativeVersion: string | undefined;
    try { nativeVersion = (await runtimeVersion('claude')).version ?? undefined; } catch {}
    const canSteer = supportsNativeSteering(nativeVersion);
    // This release's real interactive /goal path is covered by the lab. Unknown
    // engine versions keep their discovered capabilities, rather than guessing.
    if (!(commands.includes('goal') || commands.includes('/goal'))) {
        if (nativeVersion === '2.1.285') commands = [...commands, 'goal'];
    }
    const tasks = new NativeBackgroundTasks();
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
    try {
        void session.client.updateAgentState((current) => ({ ...current, sleepState: null }));
    } catch {
        // Best-effort clear on startup
    }
    const doneNotifier = createDebouncedDoneNotifier({
        getClient: () => session.client,
        shouldSuppress: () => (
            stopped
            || phase !== 'idle'
            || pending.length > 0
            || session.queue.size() > 0
            || tasks.active
            || permissions.hasPendingRequests()
            || exitRefused()
            || nativeSchedules.getSleepState() !== null
            || lastTurnWasRoutine
            || Boolean(session.missionRuntime?.isRunning() || session.dynamicMission?.getAttachedRuntime()?.isRunning())
        ),
    });
    // The SDK queue hash intentionally ignores live permission changes. A PTY
    // child has fixed startup permissions, so native boundaries must include them.
    const runtimeHash = (mode: EnhancedMode) => hashObject(nativeRuntimeMode(mode));
    const policyHash = (mode: EnhancedMode) => {
        const { model: _model, effort: _effort, fallbackModel: _fallback, fastMode: _fastMode, ...policy } = nativeRuntimeMode(mode);
        return hashObject(policy);
    };
    let chain = Promise.resolve();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stallTimer: ReturnType<typeof setTimeout> | undefined;
    let composerBlockedSince: number | null = null;
    let composerBlockedWarned = false;
    let staleResumeAttempts = 0;
    let staleResumeLastAttemptAt = 0;
    let staleResumeNotified = false;
    let fallbackTriggered = false;
    const isWorkerSession = () => session.client.getMetadata()?.orchestration?.role === 'worker';
    const clearStallState = () => {
        composerBlockedSince = null;
        composerBlockedWarned = false;
        if (stallTimer) { clearTimeout(stallTimer); stallTimer = undefined; }
    };
    const armStallTimer = (delayMs: number) => {
        if (stallTimer) clearTimeout(stallTimer);
        if (stopped) return;
        stallTimer = setTimeout(() => {
            stallTimer = undefined;
            void pump().catch(error => warn(String(error)));
        }, Math.max(50, delayMs));
    };
    let process: Awaited<ReturnType<typeof startNativeInteractiveProcess>> | undefined;
    const progress = startSessionProgressMonitor(session.client, () => process?.pid);
    publishEngineDiagnostic(session.client, 'delivery', undefined);
    let lastWarning = '';
    const warn = (message: string) => { if (lastWarning !== message) { lastWarning = message; session.client.sendSessionEvent({ type: 'message', message }); } };
    let observedModel: { model: string; contextWindowSize?: number } | undefined;
    const modelNotices = new Set<string>();
    const observeModel = (hook: NativeHook) => {
        const next = nativeHookModel(hook);
        if (!next) return;
        const previous = observedModel;
        observedModel = { ...next, contextWindowSize: next.contextWindowSize ?? previous?.contextWindowSize };
        const notice = previous && nativeModelSwitchNotice(previous, observedModel, settings);
        const key = `${previous?.model}->${next.model}`;
        if (!notice || modelNotices.has(key)) return;
        modelNotices.add(key);
        session.client.sendSessionEvent({ type: 'message', message: notice });
    };
    const reportDelivery = async (kind: 'guidance' | 'message', keys: string[], since: number, reason: 'unresponsive' | 'unconfirmed', stillPending: () => boolean) => {
        const generation = ++deliveryGeneration;
        publishEngineDiagnostic(session.client, 'delivery', { kind, keys, since, reason, systemPrompt: { status: 'unknown', checkedAt: Date.now() } });
        const diagnostic = await detectSystemPrompt();
        if (generation !== deliveryGeneration || !stillPending() || stopped) return;
        publishEngineDiagnostic(session.client, 'delivery', { kind, keys, since, reason, systemPrompt: diagnostic });
        const noun = kind === 'guidance' ? '引导消息' : '消息';
        warn((reason === 'unresponsive'
            ? `引擎进程没有响应，${noun}输入已在终端缓冲中，进程恢复后会自行提交；不会重发，也不会恢复进队列。`
            : `${noun}尚未确认送达，请在原生控制窗口查看；不会自动重复发送。`)
            + systemPromptHint(diagnostic, session.client.getMetadata()?.host));
        if (kind === 'message' && isWorkerSession() && stillPending() && !stopped && !fallbackTriggered && !LOCAL_NATIVE_COMMAND_RE.test(pendingText)) {
            if (workerDeliveryStallTimer) clearTimeout(workerDeliveryStallTimer);
            workerDeliveryStallTimer = setTimeout(() => {
                workerDeliveryStallTimer = undefined;
                if (generation !== deliveryGeneration || !stillPending() || stopped || fallbackTriggered) return;
                // Terminate the frozen PTY before reporting `blocked` so buffered input can never
                // execute later or collide with subsequent queued tasks. Remaining queued items stay
                // untouched for the headless SDK fallback to execute cleanly.
                fallbackTriggered = true;
                exitPurpose = 'switch';
                session.nativeFallback = true;
                if (session.nativeUnwritten) session.sessionId = null;
                const stuckKeys = pending.map(item => item.key);
                if (pendingText.trim()) {
                    echoes.push(pendingText.trim());
                    if (echoes.length > 32) echoes.shift();
                }
                pending = []; pendingText = '';
                progress.setBusy(false);
                if (stuckKeys.length) session.client.sendSessionEvent({ type: 'queue-released', keys: stuckKeys });
                warn(`工作节点原生终端投递超时未确认（${reason}），已终止卡死终端并向中枢汇报阻塞状态，后续任务将切至后台无头模式执行。`);
                process?.kill?.();
                session.onTurnFailure?.(`Native terminal delivery stalled (${reason}) without confirmation; terminated frozen PTY`);
            }, WORKER_DELIVERY_STALL_MS);
        }
    };
    const clearDelivery = () => {
        deliveryGeneration++;
        if (workerDeliveryStallTimer) { clearTimeout(workerDeliveryStallTimer); workerDeliveryStallTimer = undefined; }
        publishEngineDiagnostic(session.client, 'delivery', undefined);
    };
    const finishGuidance = (current: NativeGuidance, confirmed: boolean, timedOut = false) => {
        if (current.timer) clearTimeout(current.timer);
        if (confirmed) {
            if (guidance === current) { guidance = undefined; clearDelivery(); }
            if (!current.confirmed) session.client.sendSessionEvent({ type: 'message', message: 'Claude 已接收引导，将在工具步骤结束后读取；若本轮已结束，会在下一轮处理。'
                + (current.modelDeferred ? '本条使用当前运行的模型与思考层级；新设置仍已保存，将在安全空闲后生效。' : '') });
            current.confirmed = true;
        }
        if (!current.settled) {
            const reason = timedOut && current.submitted && process?.relay.outputRevision === current.outputRevision ? 'unresponsive' : 'unconfirmed';
            current.settled = true;
            if (!confirmed && !stopped) void reportDelivery('guidance', [current.key], current.startedAt, reason, () => guidance === current && !current.confirmed).catch(() => {});
            current.resolve(confirmed ? { steered: true } : { steered: false, reason, restore: false });
        }
        schedule();
    };
    let lastAssistantText = '';
    const scanner = await createSessionScanner({ sessionId: resume ? id : null, workingDirectory: session.path, onTranscriptEvent: session.onNativeTranscriptEvent, hydrateGoalStatus: true,
        onActivity: () => { progress.progress(); session.reliability?.alive(); },
        onQueuedMessage: event => {
            progress.progress();
            if (guidance?.submitted && unwrapNativePaste(event.text) === guidance.text.trim() && event.timestamp >= guidance.startedAt) finishGuidance(guidance, true);
            if (pending.length && unwrapNativePaste(event.text) === pendingText.trim() && event.timestamp >= deliveryStartedAt) {
                acknowledge();
                if (phase === 'unresponsive' || phase === 'unconfirmed') phase = 'sending';
            }
        },
        onTaskNotification: event => { progress.progress(); tasks.complete(event); schedule(); }, onMessage: raw => {
        progress.progress();
        session.reliability?.claudeMessage(raw as any);
        const failure = claudeTurnFailure(raw as any);
        if (failure && !session.reliability?.emptyProviderStop) {
            session.reliability?.stop();
            session.onTurnFailure?.(failure, true);
        }
        const m = (raw as any).message;
        if (raw.type === 'assistant' && m?.id && m.usage) {
            const count = (key: string) => typeof m.usage[key] === 'number' ? m.usage[key] : 0;
            const usage = { inputTokens: count('input_tokens') + count('cache_creation_input_tokens') + count('cache_read_input_tokens'), outputTokens: count('output_tokens') };
            const previous = usageByMessage.get(m.id) ?? { inputTokens: 0, outputTokens: 0 };
            const delta = { inputTokens: Math.max(0, usage.inputTokens - previous.inputTokens), outputTokens: Math.max(0, usage.outputTokens - previous.outputTokens) };
            if (delta.inputTokens || delta.outputTokens) session.onTurnUsage?.(delta);
            usageByMessage.set(m.id, usage);
            if (usageByMessage.size > 256) usageByMessage.delete(usageByMessage.keys().next().value!);
        }
        const hadTasks = tasks.active;
        tasks.observe(raw);
        if (hadTasks && !tasks.active) schedule();
        const content = (raw as any).message?.content;
        if (raw.type === 'assistant' && Array.isArray(content)) {
            const parts: string[] = [];
            for (const block of content) {
                if (block?.type === 'tool_use' && typeof block.name === 'string') {
                    nativeSchedules.observeToolCall(block.name, block.input, typeof block.id === 'string' ? block.id : undefined);
                } else if (block?.type === 'text' && typeof block.text === 'string') {
                    parts.push(block.text as string);
                }
            }
            if (!(raw as any).parent_tool_use_id && parts.length > 0) {
                lastAssistantText = parts.join('\n').slice(-8000);
            }
        } else if (raw.type === 'user' && Array.isArray(content)) {
            for (const block of content) {
                if (block?.type === 'tool_result' && typeof block.tool_use_id === 'string') {
                    if (!(raw as any).parent_tool_use_id) lastAssistantText = '';
                    nativeSchedules.observeToolResult(block.tool_use_id, block.content, block.is_error === true);
                }
            }
        }
        // Bang commands skip UserPromptSubmit: their exact, fresh transcript
        // input is the receipt. It confirms delivery, not command success or
        // turn completion; Claude still runs the command and answers afterwards.
        const bash = raw.type === 'user' && typeof content === 'string'
            ? /^<bash-input>([\s\S]*)<\/bash-input>$/.exec(content.trim()) : null;
        if (bash && pending.length && /^\s*!/.test(pendingText)
            && bash[1].trim() === pendingText.trim().slice(1).trim()
            && typeof raw.timestamp === 'string' && Date.parse(raw.timestamp) >= deliveryStartedAt) {
            acknowledge();
            if (phase === 'sending' || phase === 'unconfirmed' || phase === 'unresponsive') {
                turnSerial++; turnIsHub = isHub(session.client.getMetadata());
                interruptRevision = null; turnStatus = 'completed'; cleanStopCompleted = false;
                doneNotifier.cancel();
                phase = 'busy'; session.onThinkingChange(true); progress.setBusy(true);
            }
            // A delayed scanner receipt must not undo an already observed Stop.
            schedule();
        }
        if (raw.type === 'user' && typeof content === 'string' && /^<(?:local-command|command-name)/.test(content.trim())) {
            if (pending.length && normalizeClaudeGoalEcho(content).trim() === pendingText.trim()) {
                acknowledge();
                cleanStopCompleted = false;
                phase = 'stopping'; schedule();
            }
            return;
        }
        const echo = bash ? echoes.findIndex(text => /^\s*!/.test(text) && text.trim().slice(1).trim() === bash[1].trim())
            : raw.type === 'user' && typeof content === 'string' ? echoes.indexOf(unwrapNativePaste(content)) : -1;
        if (echo >= 0) { echoes.splice(echo, 1); return; }
        // Text typed or pasted in the native window itself: show it without the tag.
        if (raw.type === 'user' && typeof content === 'string' && unwrapNativePaste(content) !== content.trim()) raw = { ...raw, message: { ...m, content: unwrapNativePaste(content) } } as typeof raw;
        if (raw.type !== 'summary') chain = chain.then(() => session.client.sendClaudeSessionMessageFromLocalTranscript(raw)).catch(() => warn('原生会话记录同步暂时失败，请保留当前会话。'));
    } });
    const acknowledge = () => {
        session.nativeUnwritten = false;
        if (deliveryTimer) clearTimeout(deliveryTimer);
        if (pending.length) {
            clearDelivery();
            echoes.push(pendingText.trim()); if (echoes.length > 32) echoes.shift();
            session.client.sendSessionEvent({ type: 'queue-released', keys: pending.map(item => item.key), dequeued: true });
            for (const item of pending) attachmentNotes.delete(item.key);
            pending = []; pendingText = '';
        }
    };
    // `stop` is the person's choice to end Claude's own background work: the
    // exit then goes ahead and Claude's menu is answered "Exit and stop".
    const boundaryBlocker = (choice?: BackgroundWorkChoice) => {
        if (permissions.hasPendingRequests()) return '等权限请求处理完成';
        if (guidance) return '等引导消息确认或在原生窗口处理未提交的输入';
        if (tasks.active && choice !== 'stop') return '等原生后台任务确认结束（可在原生窗口查看 /tasks）';
        if (exitRefused() && choice !== 'stop') return exitRefusedWork.length
            ? `原生 Claude 里有后台工作在运行（${exitRefusedWork.join('；')}），退出会停掉它`
            : '原生 Claude 里有定时任务或后台工作在运行，退出会停掉它';
        if (pending.length || phase !== 'idle' || !process?.relay.snapshot().composer) return '等原生回合或提示处理完成';
        if (exitGuard.active) return '会话正在退出';
        return null;
    };
    // Claude asks before an exit that would stop its own scheduled or
    // background work. LMC does not track every kind of that work, so the
    // question is the signal: answer "Stay", keep the session as it was, and
    // let the caller say the exit did not happen. Never choose for the person
    // that their work should stop.
    const exitRefused = () => exitRefusedAt !== 0 && Date.now() - exitRefusedAt < EXIT_REFUSAL_HOLD_MS;
    const exitGuard = new NativeExitGuard({
        snapshot: () => process!.relay.snapshot(), settled: () => process!.settled(), write: bytes => process!.write(bytes),
        retained: work => {
            exitPurpose = retainedPurpose; exitRefusedAt = Date.now(); exitRefusedWork = work;
            publishEngineDiagnostic(session.client, 'nativeExit', undefined);
            schedule();
        },
        uncertain: since => publishEngineDiagnostic(session.client, 'nativeExit', { since }),
    });
    publishEngineDiagnostic(session.client, 'nativeExit', undefined);
    const leave = async (purpose: typeof exitPurpose, choice: NativeExitChoice = 'stay') => {
        if (!process) throw new Error('原生进程尚未就绪');
        if (!exitGuard.active) { retainedPurpose = exitPurpose; exitPurpose = purpose; }
        await exitGuard.leave(choice);
    };
    function schedule() {
        if (phase !== 'idle' || session.queue.size() > 0 || pending.length > 0) doneNotifier.cancel();
        if (timer) clearTimeout(timer);
        if (!stopped) timer = setTimeout(() => { void pump().catch(error => warn(String(error))); }, 180);
    }
    let finishingTurn = false;
    const pump = async () => {
        // Claude does not emit Stop after Escape. Require a fresh idle composer
        // before closing that interrupted turn and delivering the promoted item.
        if (process && phase === 'busy' && interruptRevision !== null) {
            await process.settled();
            const screen = process.relay.snapshot();
            if (screen.revision > interruptRevision && screen.composer) {
                cleanStopCompleted = false;
                phase = 'stopping'; interruptRevision = null; draftClears = 0;
            } else if (!guidance && screen.revision > interruptRevision && draftClears < 3 && nativeComposerHasDraft(screen.lines, screen.cursor)) {
                // Claude restored the interrupted prompt into the composer. It is
                // already in the transcript and was interrupted on purpose, so
                // clear it (Escape twice) — otherwise this turn never closes and
                // nothing queued behind it is ever delivered.
                draftClears++;
                process.write(encodeNativeInput({ type: 'key', key: 'escape' }));
                await new Promise(resolve => setTimeout(resolve, 60));
                process.write(encodeNativeInput({ type: 'key', key: 'escape' }));
                interruptRevision = process.relay.snapshot().revision;
                setTimeout(schedule, 600);
            } else if (!interruptPending() && !interruptNoticed) {
                interruptNoticed = true;
                warn('当前步骤没有响应中断，插入的消息仍排在最前，本轮结束后立即处理。也可以改用引导，或再点一次插入重试。');
            }
        }
        if (process && phase === 'stopping' && !finishingTurn) {
            if (guidance?.writing) return;
            await process.settled();
            if (!process.relay.snapshot().composer) return;
            finishingTurn = true;
            try {
                await scanner.flush(); await chain;
                if ((!cleanStopCompleted && turnStatus !== 'failed') || interruptPending()) session.reliability?.stop();
                // Drop foreground task starts missing their terminal notification before checking for an empty turn.
                tasks.endTurn();
                const decision = session.reliability?.end(turnStatus === 'completed' && cleanStopCompleted && !interruptPending(),
                    turnStatus === 'failed' ? 'provider_error' : undefined);
                if (decision === 'retry') {
                    recoveryKey = randomUUID();
                    lastAssistantText = '';
                    cleanStopCompleted = false;
                    phase = 'idle';
                    session.queue.pushIsolated(RESCUE, settings, undefined, { key: recoveryKey });
                    schedule();
                    return;
                }
                if (decision === 'failed') {
                    turnStatus = 'failed';
                    if (!session.reliability?.timedOut) {
                        const reason = session.reliability?.failureReason ?? EMPTY_FAILURE;
                        session.client.sendSessionEvent({ type: 'message', message: reason });
                        await session.onTurnFailure?.(reason, true);
                    }
                }
                session.client.closeClaudeSessionTurn(turnStatus);
                const finishedStatus = turnStatus;
                const shouldNotifyDone = cleanStopCompleted;
                cleanStopCompleted = false;
                const finalReply = lastAssistantText;
                lastAssistantText = '';
                phase = 'idle'; session.onThinkingChange(false); progress.setBusy(false);
                settleHookAttention(); attention.settleAll();
                if (finishedStatus === 'completed') {
                    session.onTurnCompleted?.(finalReply);
                    nativeSchedules.refresh();
                    if (shouldNotifyDone && !isWorkerSession() && session.queue.size() === 0) {
                        doneNotifier.schedule({
                            data: {
                                sessionId: session.client.sessionId,
                                type: 'ready',
                                provider: 'claude',
                            },
                        });
                    }
                }
            } finally { finishingTurn = false; }
        }
        // After an uncertain write, leave the native draft available for manual
        // recovery. A settled, empty idle composer proves that draft is gone;
        // release the guard, never put the already-written prompt back in LMC.
        if (process && phase === 'idle' && guidance?.settled && !guidance.writing) {
            await process.settled();
            if (process.relay.snapshot().composer) { guidance = undefined; clearDelivery(); }
        }
        if (refresh?.pending) await refresh.drain();
        // One message the terminal cannot take must not hold everything behind
        // it for the life of the process: once it is withdrawn, deliver again.
        if (deliveryBlocked && session.queue.queue[0]?.key !== blockedKey) { deliveryBlocked = false; blockedKey = null; }
        // A worker's report is news for the hub, not a new job. Left to wait
        // for the turn to end it can sit in the queue for an hour while the hub
        // works on something else. Hand it to the running turn the way the
        // Steer button would: same checks, same receipt. One try per report;
        // a refusal leaves it queued for the turn boundary as before.
        if (process && !stopped && phase === 'busy' && canSteer && !guidance && queueControls) {
            const report = session.queue.queue.find(item => !item.editing && !offeredReports.has(item.key) && isQueuedWorkerReport(item));
            if (report) {
                offeredReports.add(report.key);
                if (offeredReports.size > 256) offeredReports.delete(offeredReports.values().next().value!);
                void queueControls.steer(report.key).then(result => {
                    if (!result.steered) logger.debug(`[native] Worker report stays queued until the turn ends (${result.reason ?? 'refused'})`);
                }).catch(() => {});
            }
        }
        const handleComposerBlocked = (ready: ReturnType<NonNullable<typeof process>['relay']['snapshot']>, starting: boolean) => {
            if (permissions.hasPendingRequests()) {
                clearStallState();
                return;
            }
            const worker = isWorkerSession();
            const staleResume = nativeStaleResumeChoice(ready.lines);
            if (staleResume && worker) {
                const choice = staleResume.summaryChoice ?? staleResume.fullChoice;
                const now = Date.now();
                composerBlockedSince ??= now;
                if (choice !== null && staleResumeAttempts === 0) {
                    staleResumeAttempts = 1;
                    staleResumeLastAttemptAt = now;
                    if (!staleResumeNotified) {
                        staleResumeNotified = true;
                        session.client.sendSessionEvent({
                            type: 'message',
                            message: `原生 Claude 唤醒历史长会话时弹出恢复方式确认框，工作节点已自动选择「${staleResume.summaryChoice !== null ? '从摘要恢复' : '完整恢复'}」（选项 ${choice}）。`,
                        });
                    }
                    try {
                        process!.write(encodeNativeInput({ type: 'choice', choice }));
                    } catch (error) {
                        logger.debug(`[native] Failed to auto-answer stale resume menu: ${String(error)}`);
                    }
                    armStallTimer(STALE_RESUME_RETRY_MS);
                    return;
                }
                if (choice !== null && staleResumeAttempts === 1 && now - staleResumeLastAttemptAt >= STALE_RESUME_RETRY_MS) {
                    staleResumeAttempts = 2;
                    staleResumeLastAttemptAt = now;
                    try {
                        process!.write(encodeNativeInput({ type: 'choice', choice }));
                    } catch (error) {
                        logger.debug(`[native] Retry auto-answer stale resume menu failed: ${String(error)}`);
                    }
                    const elapsedAfterRetry = now - composerBlockedSince;
                    if (elapsedAfterRetry < WORKER_NATIVE_FALLBACK_MS) {
                        armStallTimer(WORKER_NATIVE_FALLBACK_MS - elapsedAfterRetry);
                        return;
                    }
                }
            }

            const hasQueuedWork = session.queue.size() > 0;
            if (!hasQueuedWork && !(staleResume && worker)) {
                clearStallState();
                return;
            }

            const menu = staleResume?.menu ?? nativeBlockingMenu(ready.lines);
            if (menu && hasQueuedWork && !worker) {
                warn(nativeBlockingMenuNotice(menu, starting));
                composerBlockedWarned = true;
            }

            const now = Date.now();
            composerBlockedSince ??= now;
            const elapsed = now - composerBlockedSince;

            if (hasQueuedWork && elapsed >= COMPOSER_STALL_WARN_MS && !composerBlockedWarned) {
                composerBlockedWarned = true;
                if (menu) {
                    warn(nativeBlockingMenuNotice(menu, starting));
                } else {
                    warn(`原生 Claude 已等待 ${Math.round(elapsed / 1000)} 秒仍未出现输入提示符，排队消息暂无法送达。请打开原生终端视图查看当前画面：\n\n${formatNativeBlockerTail(ready.lines)}`);
                }
            }

            if (worker && elapsed >= WORKER_NATIVE_FALLBACK_MS && !fallbackTriggered) {
                fallbackTriggered = true;
                exitPurpose = 'switch';
                session.nativeFallback = true;
                if (session.nativeUnwritten) session.sessionId = null;
                session.client.sendSessionEvent({
                    type: 'message',
                    message: `原生 Claude 工作节点在终端确认或启动画面停留超过 ${Math.round(WORKER_NATIVE_FALLBACK_MS / 1000)} 秒仍未就绪，已自动切换到后台无头模式继续执行排队任务。`,
                });
                clearStallState();
                process?.kill?.();
                return;
            }

            if (hasQueuedWork && !composerBlockedWarned) {
                armStallTimer(COMPOSER_STALL_WARN_MS - elapsed);
            } else if (worker && !fallbackTriggered) {
                armStallTimer(WORKER_NATIVE_FALLBACK_MS - elapsed);
            }
        };
        // Claude asks some things before a session exists at all: whether to
        // trust a folder it has not seen, whether to accept a permission mode.
        // No hook fires until a person answers, so the phase never leaves
        // 'starting' and everything queued waits behind a prompt nobody was
        // told about. Only a person may answer; say so once, and let autonomous
        // workers recover or fall back to headless SDK instead of hanging forever.
        if (process && !stopped && !fallbackTriggered && !exitGuard.active && !deliveryBlocked && !pending.length && !guidance && phase === 'starting') {
            await process.settled();
            if (stopped || phase !== 'starting') return;
            const ready = process.relay.snapshot();
            if (ready.composer) {
                clearStallState();
            } else {
                handleComposerBlocked(ready, true);
            }
            return;
        }
        if (!process || stopped || fallbackTriggered || exitGuard.active || phase !== 'idle' || deliveryBlocked || pending.length || guidance) return;
        const queuedKeys = new Set(session.queue.queue.map(item => item.key));
        for (const key of attachmentNotes.keys()) if (!queuedKeys.has(key)) attachmentNotes.delete(key);
        await process.settled();
        if (phase !== 'idle') return;
        const ready = process.relay.snapshot();
        if (!ready.composer) {
            // Claude can open a one-time numbered choice before its composer
            // (for example a setting migration or stale-session resume choice).
            // Waiting silently forever leaves tasks wedged; workers auto-resolve
            // stale-resume dialogs or fall back to headless SDK, while human
            // sessions surface the live prompt immediately.
            handleComposerBlocked(ready, false);
            return;
        }
        clearStallState();
        const head = session.queue.queue[0];
        let mode = head?.mode ?? session.getNativeMode();
        if (runtimeHash(mode) !== runtimeHash(settings)) {
            if (!boundaryBlocker()) {
                try { await leave('restart'); }
                catch (error) { if (!stopped) { warn(error instanceof Error ? error.message : String(error)); schedule(); } }
                return;
            }
            // Keep chatting on the running model while its background tasks
            // finish. Never defer permission, tool or system-prompt changes.
            if ((tasks.active || exitRefused()) && head && !head.isolate && !permissions.hasPendingRequests() && policyHash(mode) === policyHash(settings)) {
                warn('后台任务仍在运行，这条消息先使用当前运行的模型；所选模型与思考层级将在后台任务结束后应用。');
                mode = settings;
            } else {
                warn('运行设置已保存，等待当前回合和原生后台任务结束后应用。');
                return;
            }
        }
        if (!head || head.editing) return;
        const headIsMission = isMissionDispatchedPrompt(head.message);
        const activeNativePermission = mapToClaudeMode(settings.permissionMode as EnhancedMode['permissionMode']) ?? 'default';
        if (headIsMission && activeNativePermission !== 'default') {
            // Native PTY cannot downgrade --permission-mode in place without restart; switch cleanly to
            // headless SDK where dynamic mission turns enforce per-turn `default` permission gating.
            if (!boundaryBlocker()) {
                session.nativeFallback = true;
                session.client.sendSessionEvent({
                    type: 'message',
                    message: '会话内持续推进需要受控权限门禁，正在自动切换到后台受控模式继续执行本轮任务。',
                });
                try { await leave('switch'); }
                catch (error) { if (!stopped) { warn(error instanceof Error ? error.message : String(error)); schedule(); } }
            }
            return;
        }
        if (!(await session.queue.authorizeItem(head.key)) || session.queue.queue[0] !== head || phase !== 'idle') { schedule(); return; }
        phase = 'sending';
        const batch = [head];
        // Never turn an adjacent chat message into part of a shell command (or
        // turn a queued shell command into ordinary chat through batching), and
        // never merge an autonomous mission prompt with adjacent user messages.
        // Bound the combined paste, not just each message. A backlog of valid
        // mails otherwise exceeds the encoder limit and locks the entire queue.
        // Attachment notes are accounted for after saving, below.
        let batchChars = sanitizeNativeText(head.message).length;
        if (session.queue.getQueueMode() === 'batch' && !head.isolate && !headIsMission && !/^\s*!/.test(head.message)) {
            for (const item of session.queue.queue.slice(1)) {
                if (item.editing || item.isolate || isMissionDispatchedPrompt(item.message) || /^\s*!/.test(item.message) || runtimeHash(item.mode) !== runtimeHash(head.mode)) break;
                const nextChars = batchChars + 2 + sanitizeNativeText(item.message).length;
                if (nextChars > NATIVE_TEXT_LIMIT) break;
                batch.push(item);
                batchChars = nextChars;
            }
        }
        pending = batch.map(item => session.queue.takeByKey(item.key)!).filter(Boolean);
        let pasted = false;
        try {
            const parts: string[] = [];
            let chars = 0;
            for (let i = 0; i < pending.length; i++) {
                const item = pending[i];
                if (item.attachments?.length && !attachmentNotes.has(item.key)) {
                    attachmentNotes.set(item.key, formatInboxNote(await saveAttachmentsToInbox(item.attachments, { projectPath: session.path, sessionId: session.client.sessionId })));
                }
                const part = sanitizeNativeText(item.message + (attachmentNotes.get(item.key) ?? ''));
                const nextChars = chars + (parts.length ? 2 : 0) + part.length;
                if (parts.length && nextChars > NATIVE_TEXT_LIMIT) {
                    for (const deferred of pending.splice(i).reverse()) session.queue.restore(deferred);
                    break;
                }
                parts.push(part); chars = nextChars;
            }
            const text = pending.map(item => item.message).join('\n\n');
            lastTurnWasRoutine = pending.some(item => item.coalesceKey?.startsWith('routine:') === true);
            doneNotifier.cancel();
            const message = parts.join('\n\n');
            const prepared = await session.prepareGoalMessage?.({ message, mode, goalText: text }, commands);
            pendingText = sanitizeNativeText(typeof prepared?.message === 'string' ? prepared.message : message);
            if (!pendingText.trim()) {
                // Nothing to deliver — typically a message whose attachments never
                // arrived. Refusing it would block the queue behind an empty line.
                session.client.sendSessionEvent({ type: 'queue-released', keys: pending.map(item => item.key) });
                session.client.sendSessionEvent({ type: 'message', message: '收到一条空消息，没有交给 Claude；如果它本来带附件，附件没有上传成功，请重新发送。' });
                pending = []; pendingText = ''; phase = 'idle'; schedule();
                return;
            }
            // Local commands may acknowledge through their transcript rather
            // than UserPromptSubmit. Watch before writing; never resend a timeout.
            if (pendingText.startsWith('/goal ') || /^\s*!/.test(pendingText)) void scanner.onNewSession(id);
            pendingText = prepareNativePasteText(pendingText);
            const bytes = encodeNativeInput({ type: 'text', text: pendingText });
            const effectiveNativePermMode = normalizeRemotePermissionMode(activeNativePermission) ?? 'default';
            await session.dynamicMission?.onTurnStart(text, { permissionMode: effectiveNativePermMode });
            if (!recoveryKey || head.key !== recoveryKey || text !== RESCUE) session.onTurnStarted?.(text);
            recoveryKey = undefined;
            deliveryStartedAt = Date.now();
            deliveryOutputRevision = process.relay.outputRevision;
            progress.setBusy(true);
            pasted = true;
            process.write(bytes);
            // Claude's composer consumes bracketed paste separately from Enter.
            await new Promise(resolve => setTimeout(resolve, 120));
            await process.settled();
            if (!stopped && phase === 'sending') process.write(encodeNativeInput({ type: 'key', key: 'enter' }));
            deliveryTimer = setTimeout(() => {
                if (phase === 'sending' && pending.length) {
                    const reason = process?.relay.outputRevision === deliveryOutputRevision ? 'unresponsive' : 'unconfirmed';
                    phase = reason;
                    void reportDelivery('message', pending.map(item => item.key), deliveryStartedAt, reason, () => pending.length > 0).catch(() => {});
                }
            }, 5000);
            // Only native submit/command transcript acknowledges consumption. A timeout cannot
            // establish non-delivery, so it must never trigger an automatic retry.
        } catch (error) {
            if (!pasted) {
                const rawRejectedText = pending.map(item => item.message).join('\n\n');
                const rejectedTask = isWorkerSession() ? extractTaskTargetFromPrompt(rawRejectedText) : null;
                if (rejectedTask) {
                    const detail = error instanceof Error ? error.message : String(error);
                    const rejectedKeys = pending.map(item => item.key);
                    pending = []; pendingText = ''; phase = 'idle';
                    progress.setBusy(false);
                    if (rejectedKeys.length) session.client.sendSessionEvent({ type: 'queue-released', keys: rejectedKeys });
                    session.onTurnStarted?.(rawRejectedText);
                    warn('工作节点向原生终端投递任务失败，已自动向中枢汇报阻塞状态。');
                    session.onTurnFailure?.(`Native terminal delivery rejected: ${detail}`);
                    schedule();
                } else {
                    blockedKey = pending[0]?.key ?? null;
                    for (const item of pending.slice().reverse()) session.queue.restore(item);
                    pending = []; pendingText = ''; phase = 'idle'; deliveryBlocked = true;
                    progress.setBusy(false);
                    warn('排在最前的这条消息无法交付到原生终端（通常是文字过长），已保留在队列。撤回它之后，后面的消息会照常发送。');
                }
            } else {
                phase = 'unconfirmed';
                void reportDelivery('message', pending.map(item => item.key), deliveryStartedAt, 'unconfirmed', () => pending.length > 0).catch(() => {});
            }
        }
    };
    let tempMcpConfigPath: string | null = null;
    let tempAppendPromptPath: string | null = null;
    try {
        const includeAutoTitle = shouldAutoTitleSession(session.client.getMetadata(), {
            resumed: Boolean(session.sessionId),
        });
        const basePrompt = resolveClaudeBaseSystemPrompt(systemPrompt, includeAutoTitle);
        const mcpServers = { ...session.mcpServers };
        const configuredDesktopMcp = 'yulor-desktop' in mcpServers
            ? 'yulor-desktop'
            : ('lmc-computer' in mcpServers ? 'lmc-computer' : null);
        const desktopGuidance = configuredDesktopMcp
            ? `\nFor desktop GUI interaction, use the configured \`${configuredDesktopMcp}\` MCP tools directly (already authorized on this device) instead of Anthropic built-in computer-use approval prompts unless explicitly requested.`
            : '';
        const corePrompt = basePrompt + desktopGuidance + '\n\n' + LMC_OPTIONS_SYSTEM_PROMPT;
        const rawCatalog = session.marketplaceCatalogPrompt?.trim() ?? '';
        const peerStartupPrompt = (await session.resolveStartupPeerPrompt?.().catch(() => null))?.trim() ?? '';
        const combinedCatalog = [rawCatalog, peerStartupPrompt].filter(Boolean).join('\n\n');
        const userAppend = settings.appendSystemPrompt ? '\n' + settings.appendSystemPrompt : '';
        const fullAppendedPrompt = corePrompt + (combinedCatalog ? '\n\n' + combinedCatalog : '') + userAppend;
        let includedCatalog = combinedCatalog;
        const args: string[] = [];
        if (customTmp) mkdirSync(baseTmp, { recursive: true, mode: 0o700 });
        const candidateAppendPath = join(baseTmp, `lmc-claude-native-prompt-${globalThis.process.pid}-${randomUUID()}.md`);
        try {
            writeFileSync(candidateAppendPath, fullAppendedPrompt, { mode: 0o600, flag: 'wx' });
            tempAppendPromptPath = candidateAppendPath;
            args.push('--append-system-prompt-file', tempAppendPromptPath);
        } catch {
            try { unlinkSync(candidateAppendPath); } catch { /* best-effort cleanup of partial file */ }
            tempAppendPromptPath = null;
            // Fallback stays safely under Windows' 32K CreateProcess cap while preserving core + settings.appendSystemPrompt.
            const maxCatalog = globalThis.process.platform === 'win32' ? 10_000 : 28_000;
            const cappedCatalog = combinedCatalog.length > maxCatalog
                ? `${combinedCatalog.slice(0, maxCatalog - 20).trimEnd()}\n…(truncated)`
                : combinedCatalog;
            includedCatalog = cappedCatalog;
            args.push('--append-system-prompt', corePrompt + (cappedCatalog ? '\n\n' + cappedCatalog : '') + userAppend);
        }
        const rosterNotice = session.readOwnerSpecialistRoster && createSpecialistRosterNotice(session.readOwnerSpecialistRoster, includedCatalog);
        if (settings.customSystemPrompt) args.push('--system-prompt', settings.customSystemPrompt);
        if (settings.fallbackModel) args.push('--fallback-model', settings.fallbackModel);
        if (settings.disallowedTools?.length) args.push('--disallowedTools', settings.disallowedTools.join(','));
        if (settings.model) args.push('--model', settings.model);
        if (settings.effort) args.push('--effort', settings.effort);
        const permission = mapToClaudeMode(settings.permissionMode as EnhancedMode['permissionMode']);
        if (permission) args.push('--permission-mode', permission);
        const chrome = claudeChromeChoice(session.claudeArgs);
        if (chrome !== undefined) args.push(chrome ? '--chrome' : '--no-chrome');
        tempMcpConfigPath = join(baseTmp, `lmc-claude-native-mcp-${globalThis.process.pid}-${randomUUID()}.json`);
        writeFileSync(tempMcpConfigPath, JSON.stringify({ mcpServers }), { mode: 0o600, flag: 'wx' });
        args.push('--mcp-config', tempMcpConfigPath);
        const allowedTools = [...session.allowedTools ?? [], ...settings.allowedTools ?? []];
        if (allowedTools.length) args.push('--allowedTools', allowedTools.join(','));
        if (!session.isSharedAccount && !getSharedRuntime() && isClaudeBypassEquivalent(settings.permissionMode)) {
            ensureClaudeOwnerWorkspaceTrusted(session.path);
        }
        process = await startNativeInteractiveProcess({ executable: claudeExecutable(), cwd: session.path, sessionId: id, resume, args, env: session.claudeEnvVars, fastMode: settings.fastMode,
            onScreen: schedule,
            onOutput: () => { progress.progress(); session.reliability?.alive(); },
            onHook: async (hook, signal) => {
                progress.progress();
                observeModel(hook);
                // A later hook says nothing about an earlier tool: the same call's PermissionRequest and
                // parallel calls follow within milliseconds. A desktop prompt is judged by the screen
                // when its delay is over; turn boundaries below clear whatever is left.
                if (hook.event === 'PostToolUse') settleHookAttention(hook.toolUseId || hook.toolName);
                if (hook.event === 'PreToolUse') {
                    if (mapToClaudeMode(session.getNativeMode().permissionMode) !== permission) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Permission settings changed. End this turn so LMC can apply the current settings safely.' } };
                    const hookAttention = nativePreToolUseAttention(session, hook);
                    if (hookAttention) {
                        pendingHookAttention.add(hookAttention.key);
                        attention.pending(hookAttention.key, { kind: hookAttention.kind, what: hookAttention.what,
                            coalesce: hookAttention.what === 'owner_question' ? 'question' : undefined,
                            confirm: hookAttention.what === 'desktop_approval' ? () => !!process && nativeAccessPromptVisible(process.relay.snapshot().lines) : undefined });
                    }
                }
                if (hook.event === 'PreToolUse' || hook.event === 'PermissionRequest') return nativePermissionHook(session, permissions, hook, signal);
                if (hook.event === 'SessionStart') { session.onSessionFound(id); phase = 'idle'; }
                if (hook.event === 'UserPromptSubmit') {
                    turnSerial++; turnIsHub = isHub(session.client.getMetadata());
                    interruptRevision = null;
                    turnStatus = 'completed';
                    cleanStopCompleted = false;
                    if (pending.length === 0) lastTurnWasRoutine = false;
                    doneNotifier.cancel();
                    // Fresh interactive sessions may sit at the composer for
                    // hours before a transcript exists. Start watching on the
                    // first real submission, not SessionStart's 60s timeout.
                    void scanner.onNewSession(id);
                    acknowledge();
                    phase = 'busy'; session.onThinkingChange(true); progress.setBusy(true);
                    if (rosterNotice && !hook.agentId) {
                        schedule();
                        const additionalContext = await rosterNotice(signal).catch(() => null);
                        return additionalContext ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext } } : undefined;
                    }
                }
                if (hook.event === 'Stop' || hook.event === 'StopFailure') {
                    // A first Bash command may run longer than the missing-file
                    // watcher deadline; Claude writes that transcript only when
                    // the command returns. Revive its watcher at the real Stop.
                    if (pending.length && /^\s*!/.test(pendingText)) void scanner.onNewSession(id);
                    turnStatus = hook.event === 'StopFailure' ? 'failed' : 'completed';
                    cleanStopCompleted = hook.event === 'Stop';
                    phase = 'stopping';
                    attention.settleAll();
                }
                schedule();
                return undefined;
            } });
        session.killNativeProcess = () => process?.kill?.();
        session.mode = 'remote';
        session.client.updateAgentState(state => ({ ...state, controlledByUser: false }));
        await session.client.updateMetadata(metadata => ({ ...metadata, claudeNativeActive: true, slashCommands: commands,
            sessionCapabilities: { ...engineCapabilities('claude'), turnSteer: canSteer, nativeComputer: true, refresh: true, runtimeConfiguration: false, automaticGoals: commands.some(command => command.replace(/^\//, '') === 'goal') } }));
        const rpc = session.client.rpcHandlerManager;
        rpc.registerHandler('native-computer', async (request: any) => {
            await process!.settled();
            switch (request?.action) {
                case 'claim': return { ...process!.relay.claim(request.clientId), phase };
                case 'screen': return { ...process!.relay.snapshot(request.clientId), phase };
                case 'release': process!.relay.release(request.clientId); return { ok: true };
                case 'input': {
                    if (request.input?.type === 'text' && /^\s*\/(?:clear|resume|fork|model|effort|permissions|plan|worktree)(?:\s|$)/i.test(request.input.text)) throw new Error('请先退出原生模式，再通过 LMC 调整设置或切换会话');
                    if (phase === 'sending' || guidance?.writing || exitGuard.writing) throw new Error('正在交付消息，请等待原生界面更新');
                    const before = process!.relay.snapshot();
                    const result = process!.relay.input(request as NativeInputRequest);
                    if (!result.repeated && exitGuard.active && (request.input?.type === 'key' && request.input.key === 'escape'
                        || request.input?.type === 'choice' && request.input.choice === nativeExitConfirmation(before.lines))) {
                        exitGuard.cancelledManually(result.revision);
                    }
                    if (!result.repeated && phase === 'busy' && request.input?.type === 'key' && request.input.key === 'escape') {
                        settleHookAttention();
                        cleanStopCompleted = false;
                        interruptRevision = result.revision; interruptAt = Date.now(); interruptNoticed = false; schedule();
                    }
                    return result;
                }
                case 'leave': {
                    process!.relay.assertCurrent(request);
                    if (exitGuard.active) throw new Error('原生退出尚未完成，请先处理原生窗口中的提示');
                    if (tasks.active) throw new Error('原生后台任务尚未确认结束，可在原生窗口查看 /tasks');
                    if (phase !== 'idle' || pending.length || guidance || session.queue.size() || !process!.relay.snapshot().composer) throw new Error('请等待回合、排队消息和后台任务结束后退出原生模式');
                    await leave('switch');
                    return { ok: true };
                }
                default: throw new Error('Unsupported native action');
            }
        });
        const interrupt = async () => {
            if (phase === 'sending' || guidance?.writing) throw new Error('原生消息正在交付');
            settleHookAttention();
            doneNotifier.cancel();
            if (phase === 'busy' && !interruptPending()) {
                cleanStopCompleted = false;
                process!.write(encodeNativeInput({ type: 'key', key: 'escape' }));
                interruptRevision = process!.relay.snapshot().revision;
                interruptAt = Date.now(); interruptNoticed = false;
                const recheck = setTimeout(schedule, INTERRUPT_GRACE_MS + 300); recheck.unref?.();
            }
            schedule();
        };
        rpc.registerHandler('abort', interrupt);
        rpc.registerHandler('switch', async () => { throw new Error('请从原生控制窗口退出原生模式'); });
        refresh = nativeRefresh(session, {
            blocker: choice => boundaryBlocker(choice) ?? (session.queue.size() ? '等排队消息处理完成' : null),
            // Standing blockers that cannot clear on their own:
            // (a) Claude stuck before SessionStart on an interactive trust/onboarding prompt,
            // (b) idle with a blocking modal menu (!composer) or blocked delivery,
            // (c) only background/scheduled work remains (unless the user chose `wait`).
            standing: choice => choice !== 'wait' && (
                phase === 'starting'
                || (phase === 'idle' && !permissions.hasPendingRequests() && !guidance && !pending.length && !exitGuard.active
                    && (deliveryBlocked || !process?.relay.snapshot().composer || ((tasks.active || exitRefused()) && !session.queue.size())))
            ),
            standingGiveUpError: () => (phase === 'starting' || (phase === 'idle' && !process?.relay.snapshot().composer))
                ? '原生 Claude 仍在等待初始提示或界面确认，本次刷新已自动放弃，原会话保留。处理完成后可再次刷新。'
                : undefined,
            flush: async () => { await scanner.flush(); await chain; },
            exit: choice => leave('refresh', choice === 'stop' ? 'stop' : 'stay'),
            blockedWork: () => tasks.active || exitRefused() ? exitRefusedWork : undefined,
        });
        stopWatchingConfiguration = watchSessionConfiguration(session.client, 'claude', async metadata => {
            if (metadata.permissionMode !== undefined) await permissions.handleModeChange(normalizeRemotePermissionMode(metadata.permissionMode ?? undefined));
            schedule();
        });
        session.interruptTurn = interrupt;
        const steer = async (item: TakenItem<EnhancedMode>): Promise<SteerResult> => {
                if (!canSteer) return { steered: false, reason: 'unsupported' };
                if (guidance) return { steered: false, reason: 'refused' };
                if (item.isolate || /^\s*[!/]/.test(item.message)) return { steered: false, reason: 'command' };
                const serial = turnSerial;
                const refusal = () => {
                    if (stopped || exitGuard.active || phase !== 'busy' || turnSerial !== serial || pending.length) return 'idle';
                    // An insert already asked this step to stop; until it answers or the grace passes, nothing joins it.
                    if (interruptPending()) return 'interrupting';
                    if (refresh?.blocksSteering) return 'refreshing';
                    // Ordinary Enter queues input for this running Claude.
                    // Model/effort changes wait for its next safe boundary;
                    // permissions, tools, prompts and roles must still match.
                    if (policyHash(item.mode) !== policyHash(settings) || policyHash(session.getNativeMode()) !== policyHash(settings)
                        || turnIsHub !== isHub(session.client.getMetadata())) return 'settings';
                    if (permissions.hasPendingRequests()) return 'refused';
                    return null;
                };
                const initialRefusal = refusal();
                if (initialRefusal) return { steered: false, reason: initialRefusal };
                // Native guidance is text. Attachments are saved beside the session exactly as a
                // normal delivery does, and the text names the saved paths so Claude can read them.
                let attachmentNote = '';
                if (item.attachments?.length) {
                    try {
                        if (!attachmentNotes.has(item.key)) attachmentNotes.set(item.key, formatInboxNote(await saveAttachmentsToInbox(item.attachments, { projectPath: session.path, sessionId: session.client.sessionId })));
                        attachmentNote = attachmentNotes.get(item.key) ?? '';
                    } catch { return { steered: false, reason: 'attachments' }; }
                    if (!attachmentNote) return { steered: false, reason: 'attachments' };
                    // Saving took a moment: the turn may have ended or another guidance may have started.
                    if (guidance) return { steered: false, reason: 'refused' };
                    const late = refusal();
                    if (late) return { steered: false, reason: late };
                }
                const steerRaw = sanitizeNativeText(item.message + attachmentNote);
                if (!steerRaw.trim()) return { steered: false, reason: 'refused' };
                let steerText: string;
                try {
                    steerText = prepareNativePasteText(steerRaw);
                } catch {
                    return { steered: false, reason: 'refused' };
                }
                // Validate before any write: failures here may safely restore.
                const bytes = encodeNativeInput({ type: 'text', text: steerText });
                let resolve!: NativeGuidance['resolve'];
                const receipt = new Promise<SteerResult>(r => { resolve = r; });
                const current: NativeGuidance = { key: item.key, outputRevision: process!.relay.outputRevision, text: steerText, startedAt: Date.now(), written: false, writing: true, submitted: false, settled: false, confirmed: false,
                    modelDeferred: runtimeHash(item.mode) !== runtimeHash(settings) || runtimeHash(session.getNativeMode()) !== runtimeHash(settings), resolve };
                guidance = current;
                try {
                    await process!.settled();
                    const reason = refusal();
                    const screen = process!.relay.snapshot();
                    // Busy composers intentionally have composer=false. Inspect
                    // the actual cursor line so manual drafts/dialogs are kept.
                    if (reason || !/^\$\s*$/.test(screen.lines[screen.cursor.y] ?? '')) {
                        guidance = undefined;
                        return { steered: false, reason: reason ?? 'refused' };
                    }
                    // A write can throw after partially reaching the PTY. From
                    // this point on, even an exception must never restore/retry.
                    current.written = true;
                    current.outputRevision = process!.relay.outputRevision;
                    echoes.push(steerText.trim()); if (echoes.length > 32) echoes.shift();
                    process!.write(bytes);
                    await new Promise(r => setTimeout(r, 120));
                    await process!.settled();
                    if (refusal()) {
                        finishGuidance(current, false);
                    } else {
                        current.submitted = true;
                        current.timer = setTimeout(() => finishGuidance(current, false, true), 5000);
                        process!.write(encodeNativeInput({ type: 'key', key: 'enter' }));
                    }
                    current.writing = false;
                    return await receipt;
                } catch {
                    if (!current.written) {
                        if (guidance === current) guidance = undefined;
                        return { steered: false, reason: 'refused' };
                    }
                    finishGuidance(current, false);
                    return await receipt;
                } finally { current.writing = false; schedule(); }
        };
        session.reliabilityWaiting = () => stopped || phase !== 'busy' && phase !== 'stopping' || !!guidance || interruptPending()
            || permissions.hasPendingRequests() || pendingHookAttention.size > 0 || tasks.active || nativeSchedules.hasActiveSchedules();
        session.steerReliability = text => {
            void steer({ key: randomUUID(), index: 0, message: text, mode: settings, modeHash: runtimeHash(settings), createdAt: Date.now() }).catch(() => {});
        };
        queueControls = registerQueueControlHandlers(session.client, session.queue, { isBusy: () => phase !== 'idle', interrupt, wake: schedule, steer });
        session.queue.setOnMessage(schedule);
        schedule();
        const result = await process.exit;
        exitGuard.exited(result.exitCode);
        if (fallbackTriggered) return 'switch';
        if (result.exitCode !== 0 || result.signal) {
            warn(`原生 Claude 已退出（${result.signal ? `signal ${result.signal}` : result.exitCode}），未自动重发未确认消息。`);
            if (pending.length > 0 && isWorkerSession()) {
                session.onTurnFailure?.(`Native Claude exited unexpectedly (code=${result.exitCode}, signal=${result.signal ?? 'none'}) while delivering a task`);
            }
        }
        return result.exitCode === 0 && !result.signal && !pending.length && !guidance ? exitPurpose : 'exit';
    } catch (error) {
        if (process) throw error;
        warn('原生进程未能启动，已返回普通模式：' + String(error));
        return 'switch';
    } finally {
        stopped = true; exitGuard.exited(-1); stopWatchingConfiguration(); permissions.reset();
        pendingHookAttention.clear(); attention.stop(); doneNotifier.stop(); nativeSchedules.dispose();
        while (spilledPromptPaths.length) {
            const spillPath = spilledPromptPaths.pop();
            if (spillPath) { try { unlinkSync(spillPath); } catch { /* best-effort cleanup */ } }
        }
        if (tempMcpConfigPath) {
            try { unlinkSync(tempMcpConfigPath); } catch { /* best-effort cleanup */ }
            tempMcpConfigPath = null;
        }
        if (tempAppendPromptPath) {
            try { unlinkSync(tempAppendPromptPath); } catch { /* best-effort cleanup */ }
            tempAppendPromptPath = null;
        }
        publishEngineDiagnostic(session.client, 'nativeExit', undefined);
        progress.stop();
        if (guidance) finishGuidance(guidance, false);
        clearDelivery();
        if (refresh?.pending) await refresh.cancel();
        refresh?.dispose?.();
        phase = 'exited'; if (timer) clearTimeout(timer); if (stallTimer) clearTimeout(stallTimer); if (deliveryTimer) clearTimeout(deliveryTimer);
        session.killNativeProcess = null;
        session.reliability?.stop();
        session.steerReliability = session.reliabilityWaiting = undefined;
        session.queue.setOnMessage(null); session.interruptTurn = null;
        for (const name of ['native-computer', 'configure-session', 'cancel-session-refresh']) session.client.rpcHandlerManager.unregisterHandler(name);
        await scanner.cleanup(); await chain;
        session.nativeComputer = false;
        session.onThinkingChange(false);
        session.client.closeClaudeSessionTurn(pending.length ? 'failed' : 'completed');
        await session.client.updateMetadata(metadata => ({ ...metadata, claudeNativeActive: false,
            sessionCapabilities: { ...engineCapabilities('claude'), ...metadata.sessionCapabilities, turnSteer: false } }));
    }
}
