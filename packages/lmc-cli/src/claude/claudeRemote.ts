import { isMemoryWrite } from '@/modules/yulor/memoryTools';
import { canReplaceConversation, ConversationUnavailable, unchangedTranscript } from '@/modules/common/missingConversation';
import { EnhancedMode } from "./loop";
import { claudeChromeChoice } from '@/runtime/computerUse';
import { query, type CanCallToolOptions, type QueryOptions, type SDKMessage, type SDKSystemMessage, AbortError, SDKUserMessage } from '@/claude/sdk'
import type { MessageParam } from '@anthropic-ai/sdk/resources'
import { mapToClaudeMode } from "./utils/permissionMode";
import { claudeCheckSession } from "./utils/claudeCheckSession";
import { join } from 'node:path';
import { parseSpecialCommand } from "@/parsers/specialCommands";
import { logger } from "@/lib";
import { PushableAsyncIterable } from "@/utils/PushableAsyncIterable";
import { getProjectPath } from "./utils/path";
import { awaitFileExist } from "@/modules/watcher/awaitFileExist";
import { systemPrompt } from "./utils/systemPrompt";
import { resolveClaudeBaseSystemPrompt } from "@/modules/common/sessionAutoTitle";
import { PermissionResult } from "./sdk/types";
import type { JsRuntime } from "./runClaude";
import { fromRateLimitEvent, windowsFromGetUsage, type UnboundRateLimit, type UsageLimitsPatch, type RateLimitEventInfo } from "./utils/usageLimits";
import type { UsageLimitWindow } from "@/api/types";
import type { ClaudeGoalMessage } from './claudeAutomaticGoal';
import { readSharedUsage, usageAccountKey } from "./utils/sharedUsageCache";
import { configuration } from "@/configuration";
import { canUseNativeClaudeKeychain, getSharedRuntime } from "@/daemon/sharedRuntime";
import { resolveClaudeSharedAccountIsolation } from "@/daemon/sharedAccountIsolation";
import { resolveSharedAccountOverrideForSession } from "@/daemon/sharedAccountPolicyProxy";
import { GROUP_SAFE_NMEM_READONLY_TOOLS } from '@/modules/marketplace/marketplaceRuntime';
import { isSpecialistSafeMcpToolName, readSpecialistBirthFromEnv } from "@/modules/yulor/specialistRuntime";

/**
 * Applies a throttled one-shot Marketplace catalog delta notice AFTER automatic-goal
 * conversion (`prepareGoalMessage`) and attachment preparation, immediately before pushing
 * the message to Claude. Slash commands (including `/goal ...` produced by automatic goals)
 * refresh disk rules without prefixing the command text, deferring the notice cleanly.
 */
export async function applyMarketplaceDeltaToClaudeMessage(
    message: MessageParam['content'],
    checkMarketplaceDelta?: (opts?: { allowPromptNotice?: boolean; isRoutineTurn?: boolean }) => Promise<string | null>,
    extraOpts?: { isRoutineTurn?: boolean },
): Promise<MessageParam['content']> {
    if (!checkMarketplaceDelta) return message;
    const leadingText = typeof message === 'string'
        ? message
        : (message.find((b) => b.type === 'text') as { type: 'text'; text: string } | undefined)?.text ?? '';
    const isSlashOrGoal = leadingText.trimStart().startsWith('/');
    const delta = await checkMarketplaceDelta({
        allowPromptNotice: !isSlashOrGoal,
        ...(extraOpts?.isRoutineTurn ? { isRoutineTurn: true } : {}),
    });
    if (!delta) return message;
    const prefix = `<yulor-system>\n${delta}\n</yulor-system>\n\n`;
    if (typeof message === 'string') {
        return prefix + message;
    }
    let prefixed = false;
    const nextBlocks = message.map((block) => {
        if (!prefixed && block.type === 'text') {
            prefixed = true;
            return { ...block, text: prefix + block.text };
        }
        return block;
    });
    if (!prefixed) {
        return [{ type: 'text' as const, text: prefix.trimEnd() }, ...nextBlocks];
    }
    return nextBlocks;
}

type RemoteOptions = {
    metadata?: unknown;
    migratedSessionId?: string;
    discardMissingSession?: (id: string) => Promise<boolean>;

    // Fixed parameters
    sessionId: string | null,
    lmcSessionId?: string,
    path: string,
    mcpServers?: Record<string, any>,
    claudeEnvVars?: Record<string, string>,
    claudeArgs?: string[],
    allowedTools: string[],
    /** Capability only; permissionMode remains the effective decision. */
    allowWorkerPermissionControl?: boolean,
    /** Whether to include the one-time auto-title instruction (omitted on resumed/titled/worker sessions). */
    includeAutoTitlePrompt?: boolean,
    signal?: AbortSignal,
    canCallTool: (toolName: string, input: unknown, mode: EnhancedMode, options: CanCallToolOptions) => Promise<PermissionResult>,
    /** Called when the Query object is ready — allows permission handler to call setPermissionMode */
    onQueryReady?: (query: {
        setPermissionMode: (mode: string) => Promise<void>;
        setFastMode?: (fastMode: boolean | null | undefined) => Promise<void>;
    }) => void,
    /** Path to temporary settings file with SessionStart hook (required for session tracking) */
    hookSettingsPath: string,
    /** JavaScript runtime to use for spawning Claude Code (default: 'node') */
    jsRuntime?: JsRuntime,
    /** Optional compact Capability Marketplace catalog prompt for AI recommendations. */
    marketplaceCatalogPrompt?: string,
    /** Optional throttled turn-start Marketplace delta check applied after automatic-goal preparation. */
    checkMarketplaceDelta?: (opts?: { allowPromptNotice?: boolean; isRoutineTurn?: boolean }) => Promise<string | null>,

    // Dynamic parameters
    nextMessage: () => Promise<{ message: MessageParam['content'], mode: EnhancedMode, goalText?: string, isRoutineTurn?: boolean } | null>,
    prepareGoalMessage?: (input: ClaudeGoalMessage, commands: string[]) => Promise<ClaudeGoalMessage>,
    onReady: (outcome?: 'completed' | 'failed' | 'reset') => void | Promise<void | string>,
    onSteerReady?: (steer: (text: string) => void) => void,
    isAborted: (toolCallId: string) => boolean,

    // Callbacks
    onSessionFound: (id: string) => void,
    onThinkingChange?: (thinking: boolean) => void,
    onMessage: (message: SDKMessage) => void,
    onStreamActivity?: () => void,
    onCompletionEvent?: (message: string) => void,
    onSessionReset?: () => void,
    onSDKMetadata?: (metadata: { tools?: string[]; slashCommands?: string[]; mcpServers?: { name: string; status: string }[]; skills?: string[] }) => void,
    /** Per-turn plan rate-limit delta; the launcher merges it into agent state. */
    onUsageLimits?: (patch: UsageLimitsPatch) => void
};

function missingClaudeSession(error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    return /\b(?:no conversation found with session id|no (?:conversation|session) found for|(?:session|conversation)(?: with id)?(?: [a-z0-9_-]+)? (?:not found|does not exist)|could not find (?:session|conversation))\b/i.test(reason);
}

export class ClaudeContextResetRequired extends ConversationUnavailable {
    constructor(readonly resumeId: string, beforeInput: boolean) {
        super('Claude');
        this.message = 'Claude 无法恢复原会话，原始记录缺失或不可用。'
            + (beforeInput ? '已暂停发送排队消息。' : '已停止自动重试，请先核对本轮执行结果。')
            + '请发送 /clear 清理上下文，或新建会话，然后重新发送需要处理的消息。';
    }
}

export async function claudeRemote(opts: RemoteOptions) {
    // Resolve both sources once, before validation. A failed record must never
    // re-enter via --resume when the replacement query starts.
    const index = opts.claudeArgs?.indexOf('--resume') ?? -1;
    const arg = index >= 0 ? opts.claudeArgs?.[index + 1] : null;
    let startFrom = opts.sessionId ?? (arg && !arg.startsWith('-') && arg.includes('-') ? arg : null);
    const checkReplacement = (id: string, beforeInput: boolean) => {
        if (process.env.HAPPY_REFRESH_RECEIVE_SEQ !== undefined) {
            throw new Error('Claude 恢复记录不可用，已拒绝创建替代会话');
        }
        if (!canReplaceConversation(id, opts.migratedSessionId, opts.metadata, getSharedRuntime()?.metadata)) {
            throw new ClaudeContextResetRequired(id, beforeInput);
        }
    };

    // Set environment variables for Claude Code SDK
    if (opts.claudeEnvVars) {
        Object.entries(opts.claudeEnvVars).forEach(([key, value]) => {
            process.env[key] = value;
        });
    }
    // Claude 2.1.341+ `-p` refuses to continue a session started by another
    // account or API key unless this is set (2.1.339+ honours it, older Claude
    // ignores it). `--allow-account-switch` is equivalent but would be an
    // unknown option to older binaries, so only the environment is used.
    process.env.CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG ??= '1';

    // nextMessage releases queue receipts, starts missions and saves attachments.
    // Check before those side effects, and again after a potentially long wait.
    if (startFrom && !claudeCheckSession(startFrom, opts.path)) checkReplacement(startFrom, true);
    const initial = await opts.nextMessage();
    if (!initial) { // No initial message - exit
        return;
    }

    // Handle special commands (extract text for parsing when content is a block array)
    const initialText = typeof initial.message === 'string'
        ? initial.message
        : (initial.message.find((b) => b.type === 'text') as { type: 'text'; text: string } | undefined)?.text ?? '';
    const specialCommand = parseSpecialCommand(initialText);

    // Handle /clear command
    if (specialCommand.type === 'clear') {
        if (opts.onCompletionEvent) {
            opts.onCompletionEvent('Context was reset');
        }
        if (opts.onSessionReset) {
            opts.onSessionReset();
        }
        await opts.onReady('reset');
        return;
    }

    const discard = async (id: string, replaySafe: boolean) => {
        checkReplacement(id, false);
        if (!replaySafe || opts.signal?.aborted || !await opts.discardMissingSession?.(id) || opts.signal?.aborted) {
            throw new ConversationUnavailable('Claude');
        }
        opts.onCompletionEvent?.('原 Claude 会话记录已失效，将在新会话中继续本次请求。');
    };
    if (startFrom && !claudeCheckSession(startFrom, opts.path)) {
        await discard(startFrom, true);
        startFrom = null;
    }
    const unchanged = unchangedTranscript(startFrom ? join(getProjectPath(opts.path), startFrom + '.jsonl') : null);
    const attempt: { active: boolean; content?: MessageParam['content'] } = { active: false };
    try {
        await runQuery(opts, initial, startFrom, specialCommand.type === 'compact', attempt);
    } catch (error) {
        if (error instanceof AbortError || !missingClaudeSession(error)) throw error;
        if (!startFrom) throw new ConversationUnavailable('Claude');
        await discard(startFrom, !attempt.active && unchanged() && specialCommand.type !== 'compact');
        // Reuse the exact prepared input. No second dequeue, attachment save,
        // goal creation or marketplace delta consumption.
        try {
            await runQuery(opts, initial, null, false, attempt);
        } catch (retryError) {
            if (missingClaudeSession(retryError)) throw new ConversationUnavailable('Claude');
            throw retryError;
        }
    }
}

async function runQuery(opts: RemoteOptions, initial: NonNullable<Awaited<ReturnType<RemoteOptions['nextMessage']>>>,
    startFrom: string | null, compact: boolean, attempt: { active: boolean; content?: MessageParam['content'] }) {
    // Handle /compact command
    let isCompactCommand = false;
    if (compact) {
        logger.debug('[claudeRemote] /compact command detected - will process as normal but with compaction behavior');
        isCompactCommand = true;
        if (opts.onCompletionEvent) {
            opts.onCompletionEvent('Compaction started');
        }
    }

    // Prepare SDK options
    let mode = initial.mode;
    const sharedRuntime = getSharedRuntime();
    const sessionOverrideAccountId = !sharedRuntime && opts.lmcSessionId
        ? resolveSharedAccountOverrideForSession(opts.lmcSessionId)
        : null;
    const claudeIsolation = (sharedRuntime || sessionOverrideAccountId)
        ? resolveClaudeSharedAccountIsolation(opts.path, {
            ignoreWorkspaceConfig: Boolean(sessionOverrideAccountId || sharedRuntime?.specialistService),
            // An explicitly configured native Keychain root is still host config.
            isolatedUserConfigDir: Boolean(process.env.CLAUDE_CONFIG_DIR) && !canUseNativeClaudeKeychain(sharedRuntime),
        })
        : null;
    const includeAutoTitle = (opts.includeAutoTitlePrompt ?? true) && !startFrom;
    const baseSystemPrompt = resolveClaudeBaseSystemPrompt(systemPrompt, includeAutoTitle);
    const effectiveSystemPrompt = opts.marketplaceCatalogPrompt?.trim()
        ? `${baseSystemPrompt}\n\n${opts.marketplaceCatalogPrompt.trim()}`
        : baseSystemPrompt;
    const specialistBirth = readSpecialistBirthFromEnv();
    const effectiveClaudePermissionMode = specialistBirth
        ? (specialistBirth.permissionMode === 'read-only' ? 'plan' as const
            : specialistBirth.permissionMode === 'yolo' ? 'bypassPermissions' as const : 'default' as const)
        : mapToClaudeMode(initial.mode.permissionMode);
    const sdkOptions: QueryOptions = {
        ...(opts.onStreamActivity ? { includePartialMessages: true } : {}),
        cwd: opts.path,
        resume: startFrom ?? undefined,
        mcpServers: claudeIsolation ? { ...claudeIsolation.mcpServers, ...opts.mcpServers } : opts.mcpServers,
        strictMcpConfig: (claudeIsolation || specialistBirth) ? true : undefined,
        settingSources: claudeIsolation?.settingSources,
        plugins: claudeIsolation?.plugins,
        skills: claudeIsolation?.skills,
        chrome: (claudeIsolation || specialistBirth) ? false : claudeChromeChoice(opts.claudeArgs),
        permissionMode: effectiveClaudePermissionMode,
        allowDangerouslySkipPermissions: specialistBirth
            ? effectiveClaudePermissionMode === 'bypassPermissions' || undefined
            : (opts.allowWorkerPermissionControl
                || initial.mode.permissionMode === 'bypassPermissions' || initial.mode.permissionMode === 'yolo' || undefined),
        model: initial.mode.model,
        fallbackModel: initial.mode.fallbackModel,
        customSystemPrompt: initial.mode.customSystemPrompt ? initial.mode.customSystemPrompt + '\n\n' + effectiveSystemPrompt : undefined,
        appendSystemPrompt: initial.mode.appendSystemPrompt ? initial.mode.appendSystemPrompt + '\n\n' + effectiveSystemPrompt : effectiveSystemPrompt,
        allowedTools: initial.mode.allowedTools ? initial.mode.allowedTools.concat(opts.allowedTools) : opts.allowedTools,
        disallowedTools: specialistBirth?.permissionMode === 'read-only'
            ? [...(initial.mode.disallowedTools ?? []), 'Bash', 'PowerShell', 'Edit', 'Write', 'NotebookEdit', 'Agent', 'Task']
            : initial.mode.disallowedTools,
        effort: initial.mode.effort,
        canCallTool: async (toolName: string, input: unknown, options: CanCallToolOptions) => {
            attempt.active = true;
            // A headless read-only specialist cannot answer an interactive permission card.
            if (specialistBirth?.permissionMode === 'read-only') {
                const args = (input ?? {}) as Record<string, unknown>;
                const match = /^mcp__([A-Za-z0-9_.-]+?)__([A-Za-z0-9_.-]+)$/.exec(toolName);
                const allowed = match
                    ? Object.hasOwn(opts.mcpServers ?? {}, match[1]) && (match[1] === 'nowledge-mem'
                        ? GROUP_SAFE_NMEM_READONLY_TOOLS.has(match[2])
                        : match[1] === 'happy'
                            ? !isMemoryWrite(match[2]) && opts.allowedTools.includes(toolName)
                            : isSpecialistSafeMcpToolName(match[2], 'read-only'))
                    : ['Read', 'Glob', 'Grep', 'ToolSearch'].includes(toolName);
                return allowed ? { behavior: 'allow', updatedInput: args }
                    : { behavior: 'deny', message: 'This tool is unavailable in a read-only specialist session.' };
            }
            return opts.canCallTool(toolName, input, mode, options);
        },
        abort: opts.signal,
        settingsPath: opts.hookSettingsPath,
    }

    // Track thinking state
    let thinking = false;
    const updateThinking = (newThinking: boolean) => {
        if (thinking !== newThinking) {
            thinking = newThinking;
            logger.debug(`[claudeRemote] Thinking state changed to: ${thinking}`);
            if (opts.onThinkingChange) {
                opts.onThinkingChange(thinking);
            }
        }
    };

    // Push initial message
    let messages = new PushableAsyncIterable<SDKUserMessage>();

    // Start the loop
    const response = query({
        prompt: messages,
        options: sdkOptions,
    });

    let appliedFastMode: boolean | null | undefined = undefined;
    const applyFastMode = async (nextFastMode: boolean | null | undefined) => {
        if (nextFastMode === appliedFastMode) return;
        if (nextFastMode === undefined && appliedFastMode === undefined) return;
        const fn = (response as any).applyFlagSettings;
        if (typeof fn !== 'function') return;
        try {
            await fn.call(response, { fastMode: nextFastMode ?? null });
            appliedFastMode = nextFastMode;
        } catch (err) {
            logger.debug('[claudeRemote] applyFlagSettings(fastMode) unavailable:', err);
        }
    };

    let goalCommands: string[] = [];
    if (opts.prepareGoalMessage && typeof response.initializationResult === 'function') {
        try {
            const initialized = await response.initializationResult();
            goalCommands = initialized.commands.map(command => command.name);
        } catch {
            logger.debug('[claudeRemote] Native goal capability unavailable; continuing normally');
        }
    }
    const prepare = async (input: ClaudeGoalMessage) => {
        try {
            return await opts.prepareGoalMessage?.(input, goalCommands) ?? input;
        } catch {
            logger.debug('[claudeRemote] Automatic goal unavailable; preserving the user turn');
            return input;
        }
    };
    if (initial.mode.fastMode !== undefined) {
        await applyFastMode(initial.mode.fastMode);
    }
    const initialContent = attempt.content ??= await applyMarketplaceDeltaToClaudeMessage((await prepare(initial)).message,
        opts.checkMarketplaceDelta, { isRoutineTurn: Boolean(initial.isRoutineTurn) });
    messages.push({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: initialContent } });

    const steer = (text: string) => {
        if (!opts.signal?.aborted) messages.push({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: text } });
    };
    opts.onSteerReady?.(steer);
    // Expose query control methods to permission handler
    if (opts.onQueryReady) {
        opts.onQueryReady({
            // Claude refuses to enter bypass in a query that was not launched with it. Such a query
            // stays in default mode, where every request reaches canCallTool, and the permission
            // handler approves it there. The next query launches with bypass itself.
            setPermissionMode: (mode: string) => response.setPermissionMode(
                (specialistBirth ? effectiveClaudePermissionMode : mode === 'bypassPermissions' && !sdkOptions.allowDangerouslySkipPermissions ? 'default' : mode) as any,
            ),
            setFastMode: applyFastMode,
        });
    }

    // Refresh full quota snapshots while the query lives, including idle time.
    // Push events are published immediately; they often omit percentages.
    const pendingUsageWindows = new Map<string, UsageLimitWindow>();
    let pendingUnbound: UnboundRateLimit | null = null;
    let lastUsagePull = -Infinity;
    // The account behind this query, as a hash: the shared reading is keyed by
    // it so sessions signed in to different accounts never share numbers.
    let usageAccount: Promise<string> | null = null;
    const accountKey = () => usageAccount ??= (async () => {
        try {
            const info = await (response as any).accountInfo?.();
            if (info && (info.email || info.organization)) return usageAccountKey([info.apiProvider, info.email, info.organization]);
        } catch { /* fall through to the config directory */ }
        return usageAccountKey(['config', process.env.CLAUDE_CONFIG_DIR ?? join(process.env.HOME ?? '', '.claude')]);
    })();
    let seededCapturedAt: number | null = null;
    let lastUsageSignature: string | null = null;
    let lastUsageEmittedAt = 0;
    // Identical data still gets re-written occasionally so the snapshot's
    // capturedAt (the app's "as of" footer) doesn't misreport freshness.
    const USAGE_REFRESH_INTERVAL_MS = 30_000;
    const flushUsageLimits = async () => {
        if (!opts.onUsageLimits) return;
        // Poe points are read by the device balance connector, not the old official account.
        if (process.env.ANTHROPIC_BASE_URL === 'https://api.poe.com') return;
        let seededThisFlush = false;
        if (Date.now() - lastUsagePull >= 30_000) {
            lastUsagePull = Date.now();
            // typeof-gated: the method is experimental and absent in older SDKs.
            const usageFn = (response as any).usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
            if (typeof usageFn === 'function') {
                try {
                    // One real call per account per device every few minutes,
                    // whichever session gets there first; the rest read its result.
                    const usage = await readSharedUsage({
                        dir: join(configuration.lmcHomeDir, 'claude-usage'),
                        accountKey: await accountKey(),
                        fetchUsage: async () => {
                            const result = await usageFn.call(response, { skipBehaviors: true });
                            return { available: !!result?.rate_limits_available, rateLimits: result?.rate_limits ?? null };
                        },
                    });
                    if (usage) {
                        seededCapturedAt = usage.capturedAt;
                        for (const w of windowsFromGetUsage(usage.rateLimits)) {
                            // Events are fresher than the seed for the same
                            // window, but allowed events carry no utilization —
                            // backfill the snapshot's percentage so it isn't
                            // dropped on the floor.
                            const pending = pendingUsageWindows.get(w.id);
                            if (!pending) {
                                pendingUsageWindows.set(w.id, w);
                            } else if (pending.utilization === null || pending.utilization === undefined) {
                                pendingUsageWindows.set(w.id, {
                                    ...pending,
                                    utilization: w.utilization,
                                    resetsAt: pending.resetsAt ?? w.resetsAt,
                                });
                            }
                        }
                        seededThisFlush = true;
                    }
                } catch (e) {
                    logger.debug('[claudeRemote] usage refresh unavailable');
                }
            }
        }
        if (pendingUsageWindows.size === 0 && !pendingUnbound) return;
        // A reading taken from the shared cache is as old as the cache, not
        // this flush; events are always new.
        const capturedAt = seededThisFlush && !pendingUnbound && seededCapturedAt !== null ? seededCapturedAt : Date.now();
        const patch: UsageLimitsPatch = {
            capturedAt,
            windows: [...pendingUsageWindows.values()],
            unbound: pendingUnbound ?? undefined,
            // A full snapshot replaces persisted windows so ones the backend
            // stopped reporting don't linger with a stale status.
            replace: seededThisFlush || undefined,
        };
        pendingUsageWindows.clear();
        pendingUnbound = null;
        const signature = JSON.stringify([patch.windows, patch.unbound ?? null]);
        if (signature === lastUsageSignature && Date.now() - lastUsageEmittedAt < USAGE_REFRESH_INTERVAL_MS) return;
        lastUsageSignature = signature;
        lastUsageEmittedAt = Date.now();
        if (!usageStopped) opts.onUsageLimits(patch);
    };
    // Coalesce refreshes instead of queueing polls behind a slow provider.
    let usageFlushRunning = false;
    let usageStopped = false;
    const scheduleUsageFlush = () => {
        if (usageStopped || usageFlushRunning) return;
        usageFlushRunning = true;
        void flushUsageLimits().catch(() => {
            logger.debug('[claudeRemote] usage refresh unavailable');
        }).finally(() => { usageFlushRunning = false; });
    };
    const usageTimer = opts.onUsageLimits ? setInterval(scheduleUsageFlush, 30_000) : null;
    usageTimer?.unref();
    scheduleUsageFlush();

    updateThinking(true);
    try {
        logger.debug(`[claudeRemote] Starting to iterate over response`);

        for await (const message of response) {
            // A delta is a heartbeat only. Do not log, render or count it twice.
            if (message.type === 'stream_event') {
                opts.onStreamActivity?.();
                continue;
            }
            logger.debugLargeJson(`[claudeRemote] Message ${message.type}`, message);

            if (message.type === 'result' && (message.is_error || message.subtype?.startsWith('error_'))) {
                const failure = [
                    'errors' in message && Array.isArray(message.errors) ? message.errors.join(' ') : '',
                    'result' in message ? message.result : '',
                ].join(' ');
                if (missingClaudeSession(failure)) throw new Error(failure);
            }
            if (message.type !== 'rate_limit_event') attempt.active = true;
            // Handle messages. During /compact, Claude emits the generated
            // summary as a normal assistant text message before the result.
            // Mark it so downstream UI/protocol mapping can treat it as
            // housekeeping instead of a real assistant response.
            const outboundMessage = isCompactCommand && message.type === 'assistant'
                ? { ...message, isCompactSummary: true } as SDKMessage
                : message;
            opts.onMessage(outboundMessage);

            // Handle special system messages
            if (message.type === 'system' && message.subtype === 'init') {
                // Start thinking when session initializes
                updateThinking(true);

                const systemInit = message as SDKSystemMessage;

                // Session id is still in memory, wait until session file is written to disk
                // Start a watcher for to detect the session id
                // Emit SDK metadata (tools, slash commands) from init message
                if (opts.onSDKMetadata) {
                    opts.onSDKMetadata({
                        tools: systemInit.tools,
                        slashCommands: systemInit.slash_commands,
                        mcpServers: systemInit.mcp_servers?.map(s => ({ name: s.name, status: s.status })),
                        skills: systemInit.skills,
                    });
                }

                // Session id is still in memory, wait until session file is written to disk
                // Start a watcher for to detect the session id
                if (systemInit.session_id) {
                    logger.debug(`[claudeRemote] Waiting for session file to be written to disk: ${systemInit.session_id}`);
                    const projectDir = getProjectPath(opts.path);
                    const found = await awaitFileExist(join(projectDir, `${systemInit.session_id}.jsonl`), 30000);
                    logger.debug(`[claudeRemote] Session file found: ${systemInit.session_id} ${found}`);
                    if (!found) {
                        // The transcript never landed on disk within the grace
                        // window. We still register the id so the (now
                        // bounded) scanner watcher can pick it up if it shows
                        // up late and otherwise drops it cleanly instead of
                        // wedging — but surface the anomaly so a stuck remote
                        // launch is visible in the app rather than a silent
                        // "dead instance".
                        logger.debug(`[claudeRemote] WARNING: session transcript ${systemInit.session_id} never appeared after 30s`);
                        opts.onCompletionEvent?.('Claude 暂未保存会话记录，请先核对本轮结果再决定是否重试。');
                    }
                    opts.onSessionFound(systemInit.session_id);
                }
            }

            // Publish provider events without waiting for the turn to finish
            if (message.type === 'rate_limit_event') {
                const info = (message as { rate_limit_info?: RateLimitEventInfo }).rate_limit_info;
                if (info) {
                    const normalized = fromRateLimitEvent(info);
                    if (normalized.window) {
                        pendingUsageWindows.set(normalized.window.id, normalized.window);
                    } else if (normalized.unbound) {
                        pendingUnbound = normalized.unbound;
                    }
                }
            }

            if (message.type === 'rate_limit_event') scheduleUsageFlush();

            // Handle result messages
            if (message.type === 'result') {
                logger.debug('[claudeRemote] Result received');

                // Fire-and-forget: unavailable for API key / Bedrock / Vertex
                // sessions and experimental besides, so failures are ignored.
                scheduleUsageFlush();

                // Send completion messages
                const wasCompact = isCompactCommand;
                if (isCompactCommand) {
                    logger.debug('[claudeRemote] Compaction completed');
                    if (opts.onCompletionEvent) {
                        opts.onCompletionEvent('Compaction completed');
                    }
                    isCompactCommand = false;
                }

                // Send ready event with accurate turn outcome so /clear, /compact, and error results do not fire done push.
                const resultFailed = Boolean(
                    message.is_error ||
                    (typeof message.subtype === 'string' && message.subtype.startsWith('error_')),
                );
                const continuation = await opts.onReady(resultFailed ? 'failed' : (wasCompact ? 'reset' : 'completed'));
                if (continuation && !opts.signal?.aborted) {
                    steer(continuation);
                    continue;
                }
                updateThinking(false);

                // Wait for next user message without blocking the message loop.
                // Background task messages (task_started, task_progress, task_notification)
                // continue flowing through while we wait for user input.
                opts.nextMessage().then(async (next) => {
                    if (!next) {
                        messages.end();
                    } else {
                        mode = next.mode;
                        await applyFastMode(next.mode.fastMode);
                        updateThinking(true);
                        const prepared = await prepare(next);
                        const nextContent = await applyMarketplaceDeltaToClaudeMessage(prepared.message, opts.checkMarketplaceDelta, {
                            isRoutineTurn: Boolean(next.isRoutineTurn),
                        });
                        messages.push({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: nextContent } });
                    }
                }).catch(() => {
                    messages.end();
                });
            }

            // Handle tool result
            if (message.type === 'user') {
                const msg = message as SDKUserMessage;
                if (msg.message.role === 'user' && Array.isArray(msg.message.content)) {
                    for (let c of msg.message.content) {
                        if (c.type === 'tool_result' && c.tool_use_id && opts.isAborted(c.tool_use_id)) {
                            logger.debug('[claudeRemote] Tool aborted, exiting claudeRemote');
                            return;
                        }
                    }
                }
            }
        }
    } catch (e) {
        if (e instanceof AbortError) {
            logger.debug(`[claudeRemote] Aborted`);
            // Ignore
        } else {
            throw e;
        }
    } finally {
        messages.end();
        usageStopped = true;
        if (usageTimer) clearInterval(usageTimer);
        updateThinking(false);
    }
}
