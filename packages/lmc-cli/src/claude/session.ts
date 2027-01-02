import { ApiClient, ApiSessionClient } from "@/lib";
import { MessageQueue2 } from "@/utils/MessageQueue2";
import { EnhancedMode } from "./loop";
import { logger } from "@/ui/logger";
import type { JsRuntime } from "./runClaude";
import type { SandboxConfig } from "@/persistence";
import type { ArmedHandoffPort } from '@/utils/handoffPort';
import type { ClaudeGoalMessage } from './claudeAutomaticGoal';
import type { DynamicSessionMissionController, LiveMissionRuntime } from '@/modules/missions/liveMissionRuntime';

export class Session {
    reliability?: import('@/modules/common/turnReliability').TurnReliability;
    reliabilityWaiting?: () => boolean;
    reliabilityQueued?: () => boolean;
    steerReliability?: (text: string) => void;
    onMcpStartupReady?: (mcpServers: { name: string; status: string }[]) => void;
    readonly path: string;
    readonly logPath: string;
    readonly api: ApiClient;
    readonly client: ApiSessionClient;
    readonly queue: MessageQueue2<EnhancedMode>;
    readonly claudeEnvVars?: Record<string, string>;
    claudeArgs?: string[];  // Made mutable to allow filtering
    readonly mcpServers: Record<string, any>;
    readonly allowedTools?: string[];
    readonly sandboxConfig?: SandboxConfig;
    readonly _onModeChange: (mode: 'local' | 'remote') => void;
    readonly _onAbort?: () => void;
    /** Path to temporary settings file with SessionStart hook (required for session tracking) */
    readonly hookSettingsPath: string;
    /** JavaScript runtime to use for spawning Claude Code (default: 'node') */
    readonly jsRuntime: JsRuntime;
    /** Optional compact Capability Marketplace catalog prompt for AI recommendations. */
    marketplaceCatalogPrompt?: string;
    /** Set only for an Owner runtime, never from provider or workspace settings. */
    readOwnerSpecialistRoster?: () => Promise<string | null>;
    createLocalRosterHookSettings?: () => string;
    /** Optional throttled turn-start Marketplace delta check (returns one-shot notice only when changed). */
    checkMarketplaceDelta?: (opts?: { allowPromptNotice?: boolean; isRoutineTurn?: boolean }) => Promise<string | null>;
    /** Optional one-shot startup peer awareness prompt for native PTY launches. */
    resolveStartupPeerPrompt?: () => Promise<string | null>;
    /** True when this session belongs to a shared member account (native runtime OR legacy session override). */
    readonly isSharedAccount: boolean;
    /** Optional live Autopilot Mission runtime attached strictly for mission-gated sessions. */
    readonly missionRuntime?: LiveMissionRuntime | null;
    /** Optional dormant-by-default dynamic mission controller for in-chat Autopilot on normal Hub sessions. */
    readonly dynamicMission?: DynamicSessionMissionController | null;

    getRefreshSettings: () => { model?: string; effort?: string; permissionMode?: string; fastMode?: boolean } = () => ({});
    getNativeMode: () => EnhancedMode = () => ({});
    /** Runs only for a consumed user turn, never for a steer or a queued preview. */
    prepareGoalMessage?: (input: ClaudeGoalMessage, commands: string[]) => Promise<ClaudeGoalMessage>;
    /** Set by the runner. The launcher arms it when a switch is requested. */
    handoff: ArmedHandoffPort | null = null;
    /** Set by the runner: told when a turn starts with its prompt text so worker reporting scopes to the active task. */
    onTurnStarted: ((promptText: string) => void) | null = null;
    /** Set by the runner: told when a turn fails, with the engine's words, so a quota refusal can be reported to a hub. */
    onTurnFailure: ((detail: string, fatal?: boolean) => void | Promise<void>) | null = null;
    /** Set by the runner: told when a turn completes normally, so a worker that forgot report_task auto-forwards to its hub. */
    onTurnCompleted: ((lastAssistantText?: string) => void) | null = null;
    /** Set by the runner: told what each finished turn used, for the task meter. */
    onTurnUsage: ((usage: { inputTokens: number; outputTokens: number; usd?: number }) => void) | null = null;
    /** Set by the runner: the engine's total for a finished turn, to reconcile the meter. */
    onTurnTotal: ((total: { inputTokens: number; outputTokens: number; usd?: number }) => void) | null = null;
    // Set by the remote launcher: stops the running turn so the queue head goes
    // next. Null in local mode, where the terminal owns the turn.
    interruptTurn: (() => Promise<void>) | null = null;
    /** Set by claudeNativeLauncher so runner shutdown/SIGTERM kills the PTY child cleanly. */
    killNativeProcess: (() => void) | null = null;
    migratedSessionId?: string;
    /** Ordinary resume failed. Only an explicit /clear may release this identity. */
    blockedClaudeResumeId: string | null = null;
    sessionId: string | null;
    mode: 'local' | 'remote' = 'local';
    /** Native interactive transport is the macOS default at a safe boundary. */
    nativeComputer = false;
    nativeFallback = false;
    nativeUnwritten = false;
    onNativeTranscriptEvent?: (event: any) => void;
    thinking: boolean = false;
    
    /** Callbacks to be notified when session ID is found/changed */
    private sessionFoundCallbacks: ((sessionId: string) => void)[] = [];
    
    /** Keep alive interval reference for cleanup */
    private keepAliveInterval: NodeJS.Timeout;

    constructor(opts: {
        api: ApiClient,
        client: ApiSessionClient,
        path: string,
        logPath: string,
        sessionId: string | null,
        claudeEnvVars?: Record<string, string>,
        claudeArgs?: string[],
        mcpServers: Record<string, any>,
        messageQueue: MessageQueue2<EnhancedMode>,
        onModeChange: (mode: 'local' | 'remote') => void,
        onAbort?: () => void,
        allowedTools?: string[],
        sandboxConfig?: SandboxConfig,
        /** Path to temporary settings file with SessionStart hook (required for session tracking) */
        hookSettingsPath: string,
        /** JavaScript runtime to use for spawning Claude Code (default: 'node') */
        jsRuntime?: JsRuntime,
        /** Optional compact Capability Marketplace catalog prompt for AI recommendations. */
        marketplaceCatalogPrompt?: string,
        /** Optional throttled turn-start Marketplace delta check (returns one-shot notice only when changed). */
        checkMarketplaceDelta?: (opts?: { allowPromptNotice?: boolean; isRoutineTurn?: boolean }) => Promise<string | null>,
        /** Optional one-shot startup peer awareness prompt for native PTY launches. */
        resolveStartupPeerPrompt?: () => Promise<string | null>,
        /** True when this session belongs to a shared member account (native runtime OR legacy session override). */
        isSharedAccount?: boolean,
        /** Optional live Autopilot Mission runtime attached strictly for mission-gated sessions. */
        missionRuntime?: LiveMissionRuntime | null,
        /** Optional dormant-by-default dynamic mission controller for in-chat Autopilot on normal Hub sessions. */
        dynamicMission?: DynamicSessionMissionController | null,
    }) {
        this.path = opts.path;
        this.api = opts.api;
        this.client = opts.client;
        this.logPath = opts.logPath;
        this.sessionId = opts.sessionId;
        this.queue = opts.messageQueue;
        this.claudeEnvVars = opts.claudeEnvVars;
        this.claudeArgs = opts.claudeArgs;
        this.mcpServers = opts.mcpServers;
        this.allowedTools = opts.allowedTools;
        this.sandboxConfig = opts.sandboxConfig;
        this._onModeChange = opts.onModeChange;
        this._onAbort = opts.onAbort;
        this.hookSettingsPath = opts.hookSettingsPath;
        this.jsRuntime = opts.jsRuntime ?? 'node';
        this.marketplaceCatalogPrompt = opts.marketplaceCatalogPrompt;
        this.checkMarketplaceDelta = opts.checkMarketplaceDelta;
        this.resolveStartupPeerPrompt = opts.resolveStartupPeerPrompt;
        this.isSharedAccount = Boolean(opts.isSharedAccount);
        this.missionRuntime = opts.missionRuntime ?? null;
        this.dynamicMission = opts.dynamicMission ?? null;

        // Start keep alive
        this.client.keepAlive(this.thinking, this.mode);
        this.keepAliveInterval = setInterval(() => {
            this.client.keepAlive(this.thinking, this.mode);
        }, 2000);
    }
    
    /**
     * Cleanup resources (call when session is no longer needed)
     */
    cleanup = (): void => {
        clearInterval(this.keepAliveInterval);
        this.sessionFoundCallbacks = [];
        logger.debug('[Session] Cleaned up resources');
    }

    onThinkingChange = (thinking: boolean) => {
        this.thinking = thinking;
        this.client.keepAlive(thinking, this.mode);
    }

    onModeChange = (mode: 'local' | 'remote') => {
        this.mode = mode;
        this.client.keepAlive(this.thinking, mode);
        this._onModeChange(mode);
    }

    onAbort = () => {
        this._onAbort?.();
    }

    /**
     * Called when Claude session ID is discovered or changed.
     * 
     * This is triggered by the SessionStart hook when:
     * - Claude starts a new session (fresh start)
     * - Claude resumes a session (--continue, --resume flags)
     * - Claude forks a session (/compact, double-escape fork)
     * 
     * Updates internal state, syncs to API metadata, and notifies
     * all registered callbacks (e.g., SessionScanner) about the change.
     */
    onSessionFound = (sessionId: string) => {
        this.sessionId = sessionId;
        
        // Update metadata with Claude Code session ID
        this.client.updateMetadata((metadata) => ({
            ...metadata,
            claudeSessionId: sessionId
        }));
        logger.debug(`[Session] Claude Code session ID ${sessionId} added to metadata`);
        
        // Notify all registered callbacks
        for (const callback of this.sessionFoundCallbacks) {
            callback(sessionId);
        }
    }
    
    /**
     * Register a callback to be notified when session ID is found/changed
     */
    addSessionFoundCallback = (callback: (sessionId: string) => void): void => {
        this.sessionFoundCallbacks.push(callback);
    }
    
    /**
     * Remove a session found callback
     */
    removeSessionFoundCallback = (callback: (sessionId: string) => void): void => {
        const index = this.sessionFoundCallbacks.indexOf(callback);
        if (index !== -1) {
            this.sessionFoundCallbacks.splice(index, 1);
        }
    }

    /**
     * Clear the current session ID (used by /clear command)
     */
    clearSessionId = (): void => {
        this.sessionId = null;
        logger.debug('[Session] Session ID cleared');
    }

    /**
     * Consume one-time Claude flags from claudeArgs after Claude spawn
     * Handles: --resume (with or without session ID), --continue
     */
    consumeOneTimeFlags = (): void => {
        if (!this.claudeArgs) return;
        
        const filteredArgs: string[] = [];
        for (let i = 0; i < this.claudeArgs.length; i++) {
            const arg = this.claudeArgs[i];
            
            if (arg === '--continue') {
                logger.debug('[Session] Consumed --continue flag');
                continue;
            }
            
            if (arg === '--resume') {
                // Check if next arg looks like a UUID (contains dashes and alphanumeric)
                if (i + 1 < this.claudeArgs.length) {
                    const nextArg = this.claudeArgs[i + 1];
                    // Simple UUID pattern check - contains dashes and is not another flag
                    if (!nextArg.startsWith('-') && nextArg.includes('-')) {
                        // Skip both --resume and the UUID
                        i++; // Skip the UUID
                        logger.debug(`[Session] Consumed --resume flag with session ID: ${nextArg}`);
                    } else {
                        // Just --resume without UUID
                        logger.debug('[Session] Consumed --resume flag (no session ID)');
                    }
                } else {
                    // --resume at the end of args
                    logger.debug('[Session] Consumed --resume flag (no session ID)');
                }
                continue;
            }
            
            filteredArgs.push(arg);
        }
        
        this.claudeArgs = filteredArgs.length > 0 ? filteredArgs : undefined;
        logger.debug(`[Session] Consumed one-time flags, remaining args:`, this.claudeArgs);
    }
}
