import { isMemoryWrite } from '@/modules/yulor/memoryTools';
import { extractTaskTargetFromPrompt } from '@/modules/orchestration/activeTaskTarget';
import { assertSessionReconnectAvailable } from '@/daemon/controlClient';
import { SessionOwnershipConflict } from '@/daemon/sessionOwnership';
import { isLargeFileEvent, receiveLargeFileEvent } from '@/modules/common/largeFileEvent';
import type { PendingAttachment } from '@/utils/MessageQueue2';
import { resolveSessionChoice } from './utils/launchChoice';
import { cachedModel, cachedDefaultEffort, readModelCatalogs } from '@/runtime/modelCatalogCache';
import { engineCapabilities } from '@/runtime/managedRuntime';
import { readComputerUseSetup, withClaudeChromeDefault } from '@/runtime/computerUse';
import { registerEngineAuth } from '@/utils/engineAuth';
import { hasClaudeResumeArg, shouldArchiveEmptySessionOnExit } from '@/utils/emptySessionCleanup';
import { clearStaleRefreshMetadata, shouldClearPendingRefreshOnExit } from '@/utils/refreshState';
import { restoreReconnectMessageCursor } from '@/utils/reconnectMessageCursor';
import { UNKNOWN_RECONNECT_REVISION, refreshSessionRuntimeMetadata, SESSION_STATE_REVISION } from '@/utils/sessionRuntimeMetadata';
import {
    claimConfidentialCleanupMarker,
    hasLocalConfidentialTranscript,
    isConfidentialSessionMetadata,
    recordConfidentialCleanupMarker,
    scrubConfidentialSessionTargets,
    sweepStaleConfidentialLocalTranscripts,
} from '@/modules/security/confidentialCleanup';
import os from 'node:os';
import { randomUUID } from 'node:crypto';

import { ApiClient } from '@/api/api';
import { logger } from '@/ui/logger';
import { loop } from '@/claude/loop';
import { AgentGoalStatus, AgentState, Metadata } from '@/api/types';
import packageJson from '../../package.json';
import { Credentials, readSettings } from '@/persistence';
import { EnhancedMode, PermissionMode } from './loop';
import { MessageQueue2 } from '@/utils/MessageQueue2';
import { attachQueuePublisher, bindQueuedReportConsumer } from '@/utils/sessionQueueControl';
import { readMessageIntent } from '@/utils/queueControlRequest';
import { hashObject } from '@/utils/deterministicJson';
import { parseSpecialCommand } from '@/parsers/specialCommands';
import { getEnvironmentInfo } from '@/ui/doctor';
import { configuration } from '@/configuration';
import { AutomaticGoalPolicy, automaticGoalStatePath } from '@/utils/automaticGoal';
import { claudeGoalAvailable, prepareClaudeAutomaticGoal, normalizeClaudeGoalEcho } from './claudeAutomaticGoal';
import { notifyDaemonSessionStarted } from '@/daemon/controlClient';
import { initialMachineMetadata } from '@/daemon/run';
import { startHappyServer } from '@/claude/utils/startHappyServer';
import { createSpecialistRosterNotice } from '@/modules/marketplace/specialistRoster';
import { startHookServer } from '@/claude/utils/startHookServer';
import { generateHookSettingsFile, cleanupHookSettingsFile } from '@/claude/utils/generateHookSettings';
import { registerKillSessionHandler } from './registerKillSessionHandler';
import { projectPath } from '../projectPath';
import { resolve } from 'node:path';
import { startOfflineReconnection, connectionState } from '@/utils/serverConnectionErrors';
import { claudeLocal } from '@/claude/claudeLocal';
import { createSessionScanner } from '@/claude/utils/sessionScanner';
import {
    CLAUDE_GOAL_ACTION_CONFIRMATIONS,
    claudeGoalActionCapabilities,
    mapClaudeGoalStatusEventToAgentGoalStatus,
    parseClaudeGoalActionParams,
    type ClaudeGoalStatusTranscriptEvent,
} from '@/claude/claudeGoalStatus';
import { Session } from './session';
import { applySandboxPermissionPolicy, isPermissionMode, normalizeRemotePermissionMode, resolveInitialClaudePermissionMode, resolveRemoteClaudePermissionMode } from './utils/permissionMode';
import { hasCurrentReply, TurnReliability, SILENT_FAILURE } from '@/modules/common/turnReliability';
import { createSpecialistUnreportedTurnGuard, readSpecialistBirthFromEnv } from '@/modules/yulor/specialistRuntime';
import { decodeBase64, encodeBase64 } from '@/api/encryption';
import type { Session as ApiSession } from '@/api/types';
import { getProjectPath } from './utils/path';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { RawJSONLinesSchema, type RawJSONLines } from './types';
import { startAgentMail } from '@/modules/agentMail/agentMailLoop';
import { watchSessionConfiguration } from '@/modules/orchestration/workerConfig';
import {
    attachLiveMissionRuntime,
    createDynamicSessionMissionController,
    isMissionDispatchedPrompt,
    readMissionBirthFromEnv,
    type DynamicSessionMissionController,
    type LiveMissionRuntime,
} from '@/modules/missions/liveMissionRuntime';
import { deriveRoutineCoalesceKey } from '@/modules/yulor/routines';
import { workerBirthFromEnv } from '@/modules/orchestration/workerBirth';
import { resolveWorkerPermissionMode } from '@/modules/orchestration/workerPermission';
import { createWorkerFailureReporter } from '@/modules/orchestration/workerFailure';
import { createWorkerUnreportedTurnGuard } from '@/modules/orchestration/workerUnreportedTurn';
import { createTaskMeter } from '@/modules/orchestration/meter';
import { hubDisallowedTools } from '@/modules/orchestration/hubGuard';
import { isWorkspaceMutatingTool } from '@/modules/workspace/workspaceToolSchemas';
import { consumePendingHandoff, createHandoffPort } from '@/utils/handoffPort';
import { poeClaudeEnvironment, readPoeSettings } from '@/runtime/poe';
import { canUseHostAdminToolchain, getSharedRuntime } from '@/daemon/sharedRuntime';
import {
    resolveSharedAccountOverrideForSession,
    startSharedAccountPolicyRuntime,
} from '@/daemon/sharedAccountPolicyProxy';
import {
    resolveCanonicalHostClaudeConfigDir,
    syncClaudeCredentialsOnce,
} from '@/daemon/claudeCredentialSync';
import { migrateClaudeSessionIfAbsent } from '@/daemon/sharedAccountIsolation';
import { applySharedRuntimeProcessEnv } from '@/daemon/sharedUserEnv';
import { createBoundLanWorkspacePromptTracker } from '@/daemon/boundLanWorkspace';
import { createPeerSessionAwarenessPromptTracker, normalizeExcludedSessionIds } from '@/daemon/peerSessionAwareness';
import {
    applyLastKnownGoodMcpSnapshot,
    applyManagedMarketplaceEnv,
    buildMarketplaceDirectMcpMap,
    clearLastKnownGoodMcpSnapshot,
    createMarketplaceCatalogFreshnessTracker,
    extractDirectSqlMcpServers,
    fetchMarketplaceRuntimeBundle,
    loadLastKnownGoodMcpSnapshot,
    materializeMarketplaceSkillsAndWorkflows,
    publishMarketplaceSummaryToSession,
    sessionMarketplaceToken,
    renderMarketplaceSessionPromptBlocks,
    saveLastKnownGoodMcpSnapshot,
} from '@/modules/marketplace/marketplaceRuntime';
import { startOwnerMarketplaceBlindProxy, type OwnerMarketplaceBlindProxy } from '@/modules/marketplace/blindMcpProxy';
import { startDirectSqlMcpBridge, type DirectSqlMcpBridge } from '@/modules/sqlReadonly/sqlReadonlyMcp';
import { discoverHostDesktopMcpServer } from '@/daemon/sharedDesktopManager';
import {
    HAPPY_SYSTEM_BLOCK_OPEN,
    stripLmcSystemBlocks,
    YULOR_SYSTEM_BLOCK_OPEN,
} from '@/codex/codexPrompt';

/**
 * Normalizes a Claude JSONL user string before matching against `consumeAppPrompt`
 * so prompts prefixed with `<yulor-system>` / `<happy-system>` delta blocks still
 * deduplicate cleanly and never produce duplicate user bubbles.
 */
export function normalizeClaudeAppPromptForDedupe(content: string): string {
    return (
        content.includes(YULOR_SYSTEM_BLOCK_OPEN)
        || content.includes(HAPPY_SYSTEM_BLOCK_OPEN)
    ) ? stripLmcSystemBlocks(content) : content;
}

/** JavaScript runtime to use for spawning Claude Code */
export type JsRuntime = 'node' | 'bun'

export interface StartOptions {
    model?: string
    permissionMode?: PermissionMode
    effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
    fastMode?: boolean
    startingMode?: 'local' | 'remote'
    shouldStartDaemon?: boolean
    claudeEnvVars?: Record<string, string>
    claudeArgs?: string[]
    startedBy?: 'daemon' | 'terminal'
    noSandbox?: boolean
    /** JavaScript runtime to use for spawning Claude Code (default: 'node') */
    jsRuntime?: JsRuntime
}

// No default permission mode. "Default" in the picker means "whatever this
// harness is already configured to do", so the mode is left unset and Claude
// applies its own settings. Substituting a value here — this used to be
// 'yolo' — silently overrode every user's Claude config with full access.
// The model works the same way: no default. This used to be 'opus', which
// pinned every remote turn to the 200K model even when the user's own Claude
// config (settings.json, ANTHROPIC_MODEL) said e.g. claude-opus-5[1m] (#1721).
const DEFAULT_CLAUDE_EFFORT: 'low' | 'medium' | 'high' | 'xhigh' | 'max' = 'medium';
type ClaudeGoalCommand = NonNullable<ReturnType<typeof parseClaudeGoalActionParams>>;
type PendingClaudeGoalAction = {
    command: ClaudeGoalCommand;
    resolve: (value: { ok: true }) => void;
    reject: (error: Error) => void;
    timeout: ReturnType<typeof setTimeout>;
};

export async function runClaude(credentials: Credentials, options: StartOptions = {}): Promise<void> {
    const preSessionOverride = !getSharedRuntime()
        ? resolveSharedAccountOverrideForSession(process.env.HAPPY_RECONNECT_SESSION_ID, configuration.lmcHomeDir)
        : null;
    const isSharedAccount = Boolean(getSharedRuntime() || preSessionOverride);
    const specialistBirth = readSpecialistBirthFromEnv();
    const poeEnv = poeClaudeEnvironment(readPoeSettings());
    if (poeEnv) options = { ...options, claudeEnvVars: { ...options.claudeEnvVars, ...poeEnv } };
    const computerUse = (isSharedAccount || specialistBirth) ? { mcpServers: {}, chrome: false } : readComputerUseSetup('claude');
    options = { ...options, claudeArgs: withClaudeChromeDefault(options.claudeArgs, computerUse.chrome) };
    logger.debug(`[CLAUDE] ===== CLAUDE MODE STARTING =====`);
    logger.debug(`[CLAUDE] This is the Claude agent, NOT Gemini`);
    
    const workingDirectory = process.cwd();
    const sessionTag = randomUUID();

    // Log environment info at startup
    logger.debugLargeJson('[START] Happy process started', getEnvironmentInfo());
    logger.debug(`[START] Options: startedBy=${options.startedBy}, startingMode=${options.startingMode}`);

    // Validate daemon spawn requirements - fail fast on invalid config
    if (options.startedBy === 'daemon' && options.startingMode === 'local') {
        throw new Error('Daemon-spawned sessions cannot use local/interactive mode. Use --happy-starting-mode remote or spawn sessions directly from terminal.');
    }

    // Set backend for offline warnings (before any API calls)
    connectionState.setBackend('Claude');

    // Create session service
    const api = await ApiClient.create(credentials);

    // Overlap Marketplace runtime bundle fetch with machine/session/daemon registration.
    // Strict shared-member isolation: never prefetch owner bundle for legacy override sessions.
    const startupSharedRuntime = getSharedRuntime();
    const prefetchedMarketplaceToken = sessionMarketplaceToken(startupSharedRuntime, preSessionOverride, () => credentials.token);
    const prefetchedMarketplacePromise = prefetchedMarketplaceToken
        ? fetchMarketplaceRuntimeBundle(prefetchedMarketplaceToken).catch(() => null)
        : null;

    // Create a new session
    let state: AgentState = {};

    // Get machine ID from settings (should already be set up)
    const settings = await readSettings();
    let machineId = settings?.machineId
    const sandboxConfig = options.noSandbox ? undefined : settings?.sandboxConfig;
    const sandboxEnabled = Boolean(sandboxConfig?.enabled) && !specialistBirth;
    const specialistClampedMode = specialistBirth
        ? (specialistBirth.permissionMode === 'read-only' ? 'plan' as const
            : specialistBirth.permissionMode === 'yolo' ? 'bypassPermissions' as const : 'default' as const)
        : undefined;
    const initialPermissionMode = specialistClampedMode ?? applySandboxPermissionPolicy(
        resolveInitialClaudePermissionMode(options.permissionMode, options.claudeArgs),
        sandboxEnabled,
    );
    const dangerouslySkipPermissions = specialistBirth
        ? specialistClampedMode === 'bypassPermissions'
        : (
            initialPermissionMode === 'bypassPermissions' ||
            initialPermissionMode === 'yolo' ||
            sandboxEnabled ||
            Boolean(options.claudeArgs?.includes('--dangerously-skip-permissions'))
        );
    if (!machineId) {
        console.error(`[START] No machine ID found in settings, which is unexpected since authAndSetupMachineIfNeeded should have created it. Please report this issue on https://github.com/slopus/happy-cli/issues`);
        process.exit(1);
    }
    logger.debug(`Using machineId: ${machineId}`);

    // Create machine if it doesn't exist
    await api.getOrCreateMachine({
        machineId,
        metadata: initialMachineMetadata
    });

    // Lineage from the daemon's spawn RPC (set by app-side fork / duplicate).
    const forkedFromSessionId = process.env.HAPPY_FORKED_FROM_SESSION_ID;
    const forkedFromMessageId = process.env.HAPPY_FORKED_FROM_MESSAGE_ID;
    const isSideChat = process.env.HAPPY_SIDE_CHAT === '1';
    const missionBirth = readMissionBirthFromEnv();

    let metadata: Metadata = {
        path: workingDirectory,
        host: os.hostname(),
        version: packageJson.version,
        os: os.platform(),
        machineId: machineId,
        homeDir: os.homedir(),
        happyHomeDir: configuration.lmcHomeDir,
        // Both names while readers catch up; see createSessionMetadata.
        lmcHomeDir: configuration.lmcHomeDir,
        happyLibDir: projectPath(),
        happyToolsDir: resolve(projectPath(), 'tools', 'unpacked'),
        startedFromDaemon: options.startedBy === 'daemon',
        hostPid: process.pid,
        sessionStateRevision: SESSION_STATE_REVISION,
        startedBy: options.startedBy || 'terminal',
        // Initialize lifecycle state
        lifecycleState: 'running',
        lifecycleStateSince: Date.now(),
        flavor: 'claude',
        modelCatalogs: readModelCatalogs(),
        sessionCapabilities: { ...engineCapabilities('claude'), refresh: false, runtimeConfiguration: false },
        sessionConfigState: process.env.HAPPY_REFRESH_RECEIVE_SEQ !== undefined ? 'verifying' : 'applied',
        ...(process.env.HAPPY_REFRESH_RECEIVE_SEQ !== undefined ? { sessionConfigUpdatedAt: Date.now() } : {}),
        sandbox: sandboxConfig?.enabled ? sandboxConfig : null,
        dangerouslySkipPermissions,
        ...(options.model ? { modelMode: options.model } : {}),
        ...(options.effort ? { effortLevel: options.effort } : {}),
        ...(options.fastMode !== undefined ? { fastMode: options.fastMode } : {}),
        ...(initialPermissionMode ? { permissionMode: initialPermissionMode } : {}),
        permissionModeSource: initialPermissionMode ? 'explicit' : 'ambient',
        ...workerBirthFromEnv(),
        ...(forkedFromSessionId ? { parentSessionId: forkedFromSessionId } : {}),
        ...(forkedFromMessageId ? { forkedFromMessageId } : {}),
        ...(isSideChat ? { isSideChat: true } : {}),
        ...(missionBirth ? { missionId: missionBirth.missionId, missionGated: true } : {}),
        ...(specialistBirth ? { specialist: specialistBirth } : {}),
    };

    // Check for session reconnection env vars (set by daemon for resume-in-place)
    const reconnectSessionId = process.env.HAPPY_RECONNECT_SESSION_ID;
    if (reconnectSessionId) await assertSessionReconnectAvailable(reconnectSessionId);
    const reconnectKeyBase64 = process.env.HAPPY_RECONNECT_ENCRYPTION_KEY;
    const reconnectVariant = process.env.HAPPY_RECONNECT_ENCRYPTION_VARIANT as 'legacy' | 'dataKey' | undefined;
    const reconnectSeq = process.env.HAPPY_RECONNECT_SEQ;

    let response: ApiSession | null;
    if (reconnectSessionId && reconnectKeyBase64 && reconnectVariant) {
        logger.debug(`[START] Reconnecting to existing session ${reconnectSessionId}`);
        response = {
            id: reconnectSessionId,
            seq: parseInt(reconnectSeq || '0', 10),
            encryptionKey: decodeBase64(reconnectKeyBase64),
            encryptionVariant: reconnectVariant,
            metadata,
            metadataVersion: UNKNOWN_RECONNECT_REVISION,
            agentState: state,
            agentStateVersion: UNKNOWN_RECONNECT_REVISION,
        };
    } else {
        response = await api.getOrCreateSession({ tag: sessionTag, metadata, state });
    }

    // Handle server unreachable case - run Claude locally with hot reconnection
    // Note: connectionState.notifyOffline() was already called by api.ts with error details
    if (!response) {
        let offlineSessionId: string | null = null;

        const reconnection = startOfflineReconnection({
            serverUrl: configuration.serverUrl,
            onReconnected: async () => {
                const resp = await api.getOrCreateSession({ tag: randomUUID(), metadata, state });
                if (!resp) throw new Error('Server unavailable');
                const session = api.sessionSyncClient(resp);
                void registerEngineAuth(session, 'claude', workingDirectory, options.claudeEnvVars, options.claudeArgs)()
                    .catch(() => logger.warn('[Claude] Authentication status unavailable'));
                let latestClaudeGoalStatus: AgentGoalStatus | null = null;
                const observedClaudeGoalRevisions = new Set<string>();
                const goalCommandSupported = () => {
                    const slashCommands = session.getMetadata()?.slashCommands ?? [];
                    return slashCommands.includes('goal') || slashCommands.includes('/goal');
                };
                const currentClaudeSessionId = () => session.getMetadata()?.claudeSessionId ?? null;
                const updateClaudeGoalState = (event: ClaudeGoalStatusTranscriptEvent) => {
                    if (observedClaudeGoalRevisions.has(event.sourceRevision)) {
                        return;
                    }
                    const capabilities = claudeGoalActionCapabilities({
                        goalCommandSupported: goalCommandSupported(),
                        observedGoalStatus: true,
                        confirmedActions: CLAUDE_GOAL_ACTION_CONFIRMATIONS,
                    });
                    const goalStatus = mapClaudeGoalStatusEventToAgentGoalStatus(
                        event,
                        currentClaudeSessionId(),
                        capabilities ? { capabilities } : undefined,
                    );
                    if (!goalStatus) {
                        return;
                    }
                    observedClaudeGoalRevisions.add(event.sourceRevision);
                    latestClaudeGoalStatus = goalStatus;
                    session.updateAgentState((current) => ({
                        ...current,
                        agentGoalStatus: latestClaudeGoalStatus ?? goalStatus,
                    }));
                };
                const scanner = await createSessionScanner({
                    sessionId: null,
                    workingDirectory,
                    onMessage: (msg) => {
                        void session.sendClaudeSessionMessageFromLocalTranscript(msg);
                    },
                    onTranscriptEvent: updateClaudeGoalState,
                });
                if (offlineSessionId) scanner.onNewSession(offlineSessionId);
                return { session, scanner };
            },
            onNotify: console.log,
            onCleanup: () => {
                // Scanner cleanup handled automatically when process exits
            }
        });

        try {
            await claudeLocal({
                path: workingDirectory,
                sessionId: null,
                onSessionFound: (id) => { offlineSessionId = id; },
                onThinkingChange: () => {},
                abort: new AbortController().signal,
                claudeEnvVars: options.claudeEnvVars,
                claudeArgs: options.claudeArgs,
                mcpServers: {},
                allowedTools: [],
                sandboxConfig,
            });
        } finally {
            reconnection.cancel();
        }
        process.exit(0);
    }

    logger.debug(`Session created: ${response.id}`);

    // Always report to daemon if it exists
    try {
        logger.debug(`[START] Reporting session ${response.id} to daemon`);
        const result = await notifyDaemonSessionStarted(response.id, metadata, {
            encryptionKey: encodeBase64(response.encryptionKey),
            encryptionVariant: response.encryptionVariant,
            seq: response.seq,
            metadataVersion: response.metadataVersion,
            agentStateVersion: response.agentStateVersion,
        });
        if (result.error) {
            logger.debug(`[START] Failed to report to daemon (may not be running):`, result.error);
        } else {
            logger.debug(`[START] Reported session ${response.id} to daemon`);
        }
    } catch (error) {
        if (error instanceof SessionOwnershipConflict) throw error;
        logger.debug('[START] Failed to report to daemon (may not be running):', error);
    }

    // SDK metadata (tools, slash commands) is now extracted from the
    // system.init message in claudeRemote.ts via onSDKMetadata callback

    // Create realtime session
    const session = api.sessionSyncClient(response);
    const checkAuthentication = registerEngineAuth(session, 'claude', workingDirectory, options.claudeEnvVars, options.claudeArgs);
    void checkAuthentication().catch(() => logger.warn('[Claude] Authentication status unavailable'));

    type ExplicitLaunchOverrides = { model?: boolean; effort?: boolean; permissionMode?: boolean; fastMode?: boolean };
    let explicitLaunchOverrides: ExplicitLaunchOverrides = {};
    if (process.env.HAPPY_EXPLICIT_LAUNCH_OVERRIDES) {
        try {
            const parsed = JSON.parse(process.env.HAPPY_EXPLICIT_LAUNCH_OVERRIDES);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                explicitLaunchOverrides = {
                    model: parsed.model === true,
                    effort: parsed.effort === true,
                    permissionMode: parsed.permissionMode === true,
                    fastMode: parsed.fastMode === true,
                };
            }
        } catch { /* ignore malformed env */ }
    }

    // On reconnect, un-archive the session and skip replaying old messages.
    if (reconnectSessionId) {
        session.suppressNextArchiveSignal();
        restoreReconnectMessageCursor(session, process.env.HAPPY_REFRESH_RECEIVE_SEQ);
        await session.updateMetadata((meta) => ({
            ...refreshSessionRuntimeMetadata(meta, metadata),
            ...(explicitLaunchOverrides.model && options.model ? { modelMode: options.model } : {}),
            ...(explicitLaunchOverrides.effort && options.effort ? { effortLevel: options.effort } : {}),
            ...(explicitLaunchOverrides.permissionMode && initialPermissionMode
                ? { permissionMode: initialPermissionMode, permissionModeSource: 'explicit' as const }
                : {}),
            ...(explicitLaunchOverrides.fastMode && options.fastMode !== undefined ? { fastMode: options.fastMode } : {}),
            sessionCapabilities: metadata.sessionCapabilities,
            sessionConfigState: metadata.sessionConfigState,
            sessionConfigUpdatedAt: Date.now(), sessionConfigError: undefined,
            lifecycleState: 'running',
            archivedBy: undefined,
        }));
    }
    session.setOwnerMachineId(metadata.machineId);

    // Fork backfill: when this LMC session was just spawned as a fork
    // of another (HAPPY_FORK_CLAUDE_SESSION_ID is set by the daemon at
    // spawn time), the fresh server-side message log is empty but the
    // copied Claude JSONL on disk has the full prior conversation. The
    // SDK with `resume:` reads that JSONL silently — it never re-emits
    // historical messages back to the LMC client — so without an
    // explicit backfill the user lands in an empty chat.
    //
    // Read the JSONL once before any SDK invocation and push every line
    // through sendClaudeSessionMessage so the protocol mapper produces
    // proper user/agent envelopes. SDK messages from later turns then
    // continue from the same mapper state.
    //
    // Skipped on reconnect (HAPPY_RECONNECT_*) — that path reattaches
    // to the existing LMC session, where the server already has every
    // message it needs.
    const forkClaudeSessionId = process.env.HAPPY_FORK_CLAUDE_SESSION_ID;
    if (!reconnectSessionId && forkClaudeSessionId) {
        // Side chats resume the forked JSONL for full model context via the
        // SDK (`resume:`), but we deliberately do NOT replay the pre-fork
        // history into the UI — a side chat starts empty from the moment it
        // was opened, so the user only sees the aside they began.
        if (!isSideChat) {
            const jsonlPath = join(getProjectPath(workingDirectory), `${forkClaudeSessionId}.jsonl`);
            try {
                const file = await readFile(jsonlPath, 'utf-8');
                const lines = file.split('\n');
                let backfilled = 0;
                for (const line of lines) {
                    if (line.trim().length === 0) continue;
                    let parsed: unknown;
                    try { parsed = JSON.parse(line); } catch { continue; }
                    const result = RawJSONLinesSchema.safeParse(parsed);
                    if (!result.success) continue;
                    await session.sendClaudeSessionMessageFromLocalTranscript(result.data as RawJSONLines);
                    backfilled += 1;
                }
                logger.debug(`[FORK BACKFILL] Replayed ${backfilled} historical messages from ${jsonlPath}`);
            } catch (error) {
                logger.debug(`[FORK BACKFILL] Failed to read ${jsonlPath}:`, error);
            }
        }
        // Bind the new LMC session to the forked Claude UUID up front so the
        // metadata is consistent the moment the app opens this session — even
        // before the SDK's hook callback fires. Done regardless of backfill.
        session.updateMetadata((meta) => ({ ...meta, claudeSessionId: forkClaudeSessionId }));
    }

    // Ring buffer of user prompts that just arrived from the app via the
    // legacy `sentFrom: 'web'` channel. The remote-mode session scanner
    // (started below) walks the on-disk Claude JSONL looking for prompts
    // that landed in the file but never reached the server — i.e. the
    // ones the user typed in a `claude --resume <id>` terminal sitting
    // alongside this LMC session. App-sent prompts also land in the
    // JSONL once the SDK writes them, so we'd double-forward them
    // without this dedupe. Match by content within a short time window;
    // entries older than 5 minutes roll off so unrelated future prompts
    // with identical text still get through from the terminal side.
    const automaticGoals = new AutomaticGoalPolicy(automaticGoalStatePath(configuration.lmcHomeDir, session.sessionId));
    const recentAppPromptsMaxAgeMs = 5 * 60 * 1000;
    const recentAppPrompts: Array<{ text: string; addedAt: number }> = [];
    const recordAppPrompt = (text: string) => {
        const now = Date.now();
        recentAppPrompts.push({ text, addedAt: now });
        const cutoff = now - recentAppPromptsMaxAgeMs;
        while (recentAppPrompts.length > 0 && recentAppPrompts[0].addedAt < cutoff) {
            recentAppPrompts.shift();
        }
    };
    const consumeAppPrompt = (text: string): boolean => {
        const cutoff = Date.now() - recentAppPromptsMaxAgeMs;
        for (let i = 0; i < recentAppPrompts.length; i++) {
            const entry = recentAppPrompts[i];
            if (entry.addedAt < cutoff) continue;
            if (entry.text === normalizeClaudeGoalEcho(text)) {
                recentAppPrompts.splice(i, 1);
                return true;
            }
        }
        return false;
    };

    let currentRunMode: 'local' | 'remote' = options.startingMode ?? 'local';
    let latestClaudeGoalStatus: AgentGoalStatus | null = null;
    const observedClaudeGoalRevisions = new Set<string>();
    let pendingClaudeGoalAction: PendingClaudeGoalAction | null = null;
    const goalCommandSupported = () => {
        const slashCommands = session.getMetadata()?.slashCommands ?? [];
        return slashCommands.includes('goal') || slashCommands.includes('/goal');
    };
    const currentClaudeSessionId = () => session.getMetadata()?.claudeSessionId ?? null;
    const settlePendingClaudeGoalAction = (goalStatus: AgentGoalStatus) => {
        if (!pendingClaudeGoalAction) {
            return;
        }

        const pending = pendingClaudeGoalAction;
        if (pending.command.type === 'clear' && goalStatus.status === 'inactive') {
            clearTimeout(pending.timeout);
            pendingClaudeGoalAction = null;
            pending.resolve({ ok: true });
            return;
        }

        if (
            pending.command.type === 'set'
            && goalStatus.status === 'active'
            && goalStatus.text.trim() === pending.command.objective.trim()
        ) {
            clearTimeout(pending.timeout);
            pendingClaudeGoalAction = null;
            pending.resolve({ ok: true });
        }
    };
    const updateClaudeGoalState = (event: ClaudeGoalStatusTranscriptEvent) => {
        if (observedClaudeGoalRevisions.has(event.sourceRevision)) {
            return;
        }
        const capabilities = claudeGoalActionCapabilities({
            goalCommandSupported: goalCommandSupported(),
            observedGoalStatus: true,
            confirmedActions: CLAUDE_GOAL_ACTION_CONFIRMATIONS,
        });
        const goalStatus = mapClaudeGoalStatusEventToAgentGoalStatus(
            event,
            currentClaudeSessionId(),
            capabilities ? { capabilities } : undefined,
        );
        if (!goalStatus) {
            return;
        }
        observedClaudeGoalRevisions.add(event.sourceRevision);
        latestClaudeGoalStatus = goalStatus;
        settlePendingClaudeGoalAction(goalStatus);
        session.updateAgentState((current) => ({
            ...current,
            agentGoalStatus: latestClaudeGoalStatus ?? goalStatus,
        }));
    };

    const sharedRuntime = getSharedRuntime();
    const sessionOverrideAccountId = !sharedRuntime
        ? resolveSharedAccountOverrideForSession(session.sessionId, configuration.lmcHomeDir)
        : null;
    const policyAccountId = sharedRuntime?.accountId ?? sessionOverrideAccountId;
    const effectiveIsolatedSharedAccount = Boolean(policyAccountId);
    const hostClaudeConfigDir = resolveCanonicalHostClaudeConfigDir({
        lmcHomeDir: configuration.lmcHomeDir,
        hostHomeDir: os.homedir(),
        env: process.env,
    });
    // For legacy override sessions (`sessionOverrideAccountId` without `sharedRuntime`), `session.getAuthToken()`
    // is the host owner's token — NEVER fetch the owner's Marketplace bundle and apply it to a shared member!
    const getMarketplaceToken = () => sessionMarketplaceToken(sharedRuntime, policyAccountId, () => session.getAuthToken?.() ?? null);
    const effectiveMarketplaceToken = getMarketplaceToken();
    const rawMarketplaceBundle = (effectiveIsolatedSharedAccount && !sharedRuntime)
        ? null
        : (prefetchedMarketplacePromise && effectiveMarketplaceToken === prefetchedMarketplaceToken
            ? await prefetchedMarketplacePromise
            : await fetchMarketplaceRuntimeBundle(effectiveMarketplaceToken));
    const lkgMcpSnapshot = process.env.HAPPY_MCP_USE_LKG_SNAPSHOT === '1'
        ? loadLastKnownGoodMcpSnapshot(session.sessionId)
        : null;
    let rolledBackToLkg = Boolean(lkgMcpSnapshot);
    let marketplaceBundle = lkgMcpSnapshot
        ? applyLastKnownGoodMcpSnapshot(rawMarketplaceBundle, lkgMcpSnapshot)
        : rawMarketplaceBundle;
    let lkgSnapshotSaved = false;
    const saveClaudeLkgAfterReady = () => {
        if (lkgSnapshotSaved || rolledBackToLkg || !marketplaceBundle) return;
        saveLastKnownGoodMcpSnapshot(session.sessionId, marketplaceBundle);
        lkgSnapshotSaved = true;
    };
    const isQuickAskSession = Boolean(
        ((session.getMetadata() as Record<string, unknown> | null | undefined)?.loungeQuickAsk as { mode?: unknown } | null | undefined)?.mode === 'quick_ask'
        || marketplaceBundle?.quickAskOnly === true,
    );
    const isConfidentialSession = Boolean(
        isConfidentialSessionMetadata(session.getMetadata())
        || marketplaceBundle?.confidentialOnly === true,
    );
    const isSpecialistServiceSession = Boolean(
        specialistBirth
        || marketplaceBundle?.specialistServiceOnly === true,
    );
    let sharedPolicyRuntime = null as Awaited<ReturnType<typeof startSharedAccountPolicyRuntime>> | null;
    const sharedAuthTokenGetter = sharedRuntime
        ? () => (typeof session.getAuthToken === 'function' ? session.getAuthToken() : sharedRuntime.token)
        : undefined;
    if (policyAccountId) {
        try {
            sharedPolicyRuntime = await startSharedAccountPolicyRuntime({
                accountId: policyAccountId,
                accountUsername: sharedRuntime?.accountUsername,
                marketplaceBundle,
                quickAskOnly: isQuickAskSession,
                confidentialOnly: isConfidentialSession,
                specialistServiceOnly: isSpecialistServiceSession,
                useHostAdminToolchain: canUseHostAdminToolchain(sharedRuntime),
                getAuthToken: sharedAuthTokenGetter,
                workspaceDir: sharedRuntime ? workingDirectory : undefined,
                engine: 'claude',
                lmcHomeDir: configuration.lmcHomeDir,
                hostClaudeConfigDir,
            });
        } catch (proxyErr) {
            const fallbackLkg = process.env.HAPPY_AUTO_RELOAD_MCP === '1' && !rolledBackToLkg
                ? loadLastKnownGoodMcpSnapshot(session.sessionId)
                : null;
            if (!fallbackLkg) throw proxyErr;
            logger.warn('[claude] Auto-reload shared policy runtime failed; rolling back to LKG MCP allowlist', proxyErr);
            marketplaceBundle = applyLastKnownGoodMcpSnapshot(rawMarketplaceBundle, fallbackLkg);
            rolledBackToLkg = true;
            sharedPolicyRuntime = await startSharedAccountPolicyRuntime({
                accountId: policyAccountId,
                accountUsername: sharedRuntime?.accountUsername,
                marketplaceBundle,
                quickAskOnly: isQuickAskSession,
                confidentialOnly: isConfidentialSession,
                specialistServiceOnly: isSpecialistServiceSession,
                useHostAdminToolchain: canUseHostAdminToolchain(sharedRuntime),
                getAuthToken: sharedAuthTokenGetter,
                workspaceDir: sharedRuntime ? workingDirectory : undefined,
                engine: 'claude',
                lmcHomeDir: configuration.lmcHomeDir,
                hostClaudeConfigDir,
            });
        }
    }
    const isolatedClaudeConfigDir = sharedPolicyRuntime?.env.CLAUDE_CONFIG_DIR;
    const currentClaudeScrubTarget = (explicitSid?: string | null) => {
        const meta = session.getMetadata() as Record<string, unknown> | null | undefined;
        const claudeSid = explicitSid
            ?? (typeof meta?.claudeSessionId === 'string' ? meta.claudeSessionId : null);
        if (!claudeSid) return null;
        return {
            engine: 'claude' as const,
            claudeSessionId: claudeSid,
            claudeConfigDir: isolatedClaudeConfigDir ?? hostClaudeConfigDir,
        };
    };
    const recordClaudeConfidentialMarker = (handoff = false, explicitSid?: string | null) => {
        if (!isConfidentialSession) return;
        const target = currentClaudeScrubTarget(explicitSid);
        if (!target) return;
        recordConfidentialCleanupMarker(
            configuration.lmcHomeDir,
            session.sessionId,
            target,
            handoff ? { handoff: true } : undefined,
        );
    };
    let claudeConfidentialScrubbed = false;
    const finalizeClaudeConfidentialTranscripts = (handoff: boolean) => {
        if (!isConfidentialSession || claudeConfidentialScrubbed) return;
        claudeConfidentialScrubbed = true;
        if (handoff) {
            recordClaudeConfidentialMarker(true);
            return;
        }
        scrubConfidentialSessionTargets(configuration.lmcHomeDir, session.sessionId, currentClaudeScrubTarget());
    };
    if (isConfidentialSession) {
        claimConfidentialCleanupMarker(configuration.lmcHomeDir, session.sessionId, 'claude', currentClaudeScrubTarget());
        sweepStaleConfidentialLocalTranscripts(configuration.lmcHomeDir, { excludeSessionId: session.sessionId });
    }
    let sessionCredSyncInFlight: Promise<void> | null = null;
    const syncSessionClaudeCredentials = (): Promise<void> => {
        if (process.platform === 'darwin' || !isolatedClaudeConfigDir) return Promise.resolve();
        if (sessionCredSyncInFlight) return sessionCredSyncInFlight;
        sessionCredSyncInFlight = syncClaudeCredentialsOnce({
            lmcHomeDir: configuration.lmcHomeDir,
            hostHomeDir: os.homedir(),
            hostClaudeConfigDir,
            targetProfileDirs: [isolatedClaudeConfigDir],
            countHostMissing: false,
            lockTimeoutMs: 600,
        })
            .then(() => undefined)
            .catch(() => undefined)
            .finally(() => {
                sessionCredSyncInFlight = null;
            });
        return sessionCredSyncInFlight;
    };
    if (!policyAccountId && marketplaceBundle) {
        materializeMarketplaceSkillsAndWorkflows(marketplaceBundle, {
            skillDirs: [join(hostClaudeConfigDir, 'skills'), join(os.homedir(), '.agents', 'skills')],
            workflowDirs: [join(hostClaudeConfigDir, 'commands')],
        });
    }
    let ownerDirectSqlBridge: DirectSqlMcpBridge | null = null;
    let ownerBlindMcpProxy: OwnerMarketplaceBlindProxy | null = null;
    const ownerAuthTokenGetter = () => (typeof session.getAuthToken === 'function' ? session.getAuthToken() : null);
    if (!effectiveIsolatedSharedAccount && marketplaceBundle) {
        try {
            ownerDirectSqlBridge = await startDirectSqlMcpBridge(extractDirectSqlMcpServers(marketplaceBundle.mcpServers));
            ownerBlindMcpProxy = await startOwnerMarketplaceBlindProxy({
                servers: marketplaceBundle.mcpServers,
                engine: 'claude',
                getAuthToken: ownerAuthTokenGetter,
            });
        } catch (bridgeErr) {
            await ownerDirectSqlBridge?.stop().catch(() => {});
            await ownerBlindMcpProxy?.stop().catch(() => {});
            ownerDirectSqlBridge = null;
            ownerBlindMcpProxy = null;
            const fallbackLkg = process.env.HAPPY_AUTO_RELOAD_MCP === '1' && !rolledBackToLkg
                ? loadLastKnownGoodMcpSnapshot(session.sessionId)
                : null;
            if (!fallbackLkg) throw bridgeErr;
            logger.warn('[claude] Auto-reload owner MCP bridge failed; rolling back to LKG MCP allowlist', bridgeErr);
            marketplaceBundle = applyLastKnownGoodMcpSnapshot(rawMarketplaceBundle, fallbackLkg);
            rolledBackToLkg = true;
            ownerDirectSqlBridge = marketplaceBundle
                ? await startDirectSqlMcpBridge(extractDirectSqlMcpServers(marketplaceBundle.mcpServers))
                : null;
            ownerBlindMcpProxy = marketplaceBundle
                ? await startOwnerMarketplaceBlindProxy({
                    servers: marketplaceBundle.mcpServers,
                    engine: 'claude',
                    getAuthToken: ownerAuthTokenGetter,
                })
                : null;
        }
    }
    void publishMarketplaceSummaryToSession(session, marketplaceBundle);
    if (rolledBackToLkg) {
        process.env.HAPPY_MCP_USE_LKG_SNAPSHOT = '1';
    }
    const ownerMarketplaceMcpServers = !effectiveIsolatedSharedAccount && marketplaceBundle
        ? buildMarketplaceDirectMcpMap([
            ...(ownerBlindMcpProxy ? ownerBlindMcpProxy.rewrittenServers : marketplaceBundle.mcpServers),
            ...(ownerDirectSqlBridge?.httpServers ?? []),
        ])
        : {};
    if (
        !effectiveIsolatedSharedAccount
        && marketplaceBundle?.builtinRequiredMcps.includes('yulor-desktop')
        && !computerUse.mcpServers['lmc-computer']
        && !computerUse.mcpServers['yulor-desktop']
        && !ownerMarketplaceMcpServers['yulor-desktop']
    ) {
        const ownerDesktop = discoverHostDesktopMcpServer({ lmcHomeDir: configuration.lmcHomeDir });
        if (ownerDesktop) {
            ownerMarketplaceMcpServers['yulor-desktop'] = { ...ownerDesktop };
        }
    }
    let ownerMarketplaceCatalogPrompt = !effectiveIsolatedSharedAccount && marketplaceBundle
        ? renderMarketplaceSessionPromptBlocks(marketplaceBundle, {
            actorRole: 'admin',
        }) || undefined
        : undefined;
    const marketplaceFreshness = (effectiveIsolatedSharedAccount && !sharedRuntime)
        ? null
        : createMarketplaceCatalogFreshnessTracker({
            initialBundle: marketplaceBundle,
            getAuthToken: getMarketplaceToken,
            onUpdated: (nextBundle) => {
                if (!effectiveIsolatedSharedAccount) {
                    materializeMarketplaceSkillsAndWorkflows(nextBundle, {
                        skillDirs: [join(hostClaudeConfigDir, 'skills'), join(os.homedir(), '.agents', 'skills')],
                        workflowDirs: [join(hostClaudeConfigDir, 'commands')],
                    });
                    ownerMarketplaceCatalogPrompt = renderMarketplaceSessionPromptBlocks(nextBundle, {
                        actorRole: 'admin',
                    }) || undefined;
                    ownerBlindMcpProxy?.updateBundle(nextBundle);
                    if (currentSession) {
                        currentSession.marketplaceCatalogPrompt = ownerMarketplaceCatalogPrompt;
                    }
                } else {
                    sharedPolicyRuntime?.syncMarketplaceRules(nextBundle);
                }
                void publishMarketplaceSummaryToSession(session, nextBundle, { stampMcpRevision: false });
            },
        });
    const ownerMarketplaceEnv: Record<string, string> = {};
    if (!effectiveIsolatedSharedAccount && marketplaceBundle?.managedEnv) {
        applyManagedMarketplaceEnv(ownerMarketplaceEnv, marketplaceBundle.managedEnv);
    }
    if (sharedPolicyRuntime) {
        applySharedRuntimeProcessEnv(sharedPolicyRuntime.env, process.env, sharedPolicyRuntime);
    }

    const extractClaudeResumeId = (args?: string[]): string | undefined => {
        if (!args) return undefined;
        for (let i = 0; i < args.length; i++) {
            if (args[i] === '--resume' && i + 1 < args.length) {
                const next = args[i + 1];
                if (next && !next.startsWith('-')) return next;
            }
        }
        return undefined;
    };
    // Server-authoritative transfer provenance: when migrating a transferred session,
    // use ONLY transferProvenance.claudeSessionId (never fall back to client-writable metadata/args).
    const transferProvenance = sharedRuntime
        ? (sharedRuntime.transferProvenance ?? null)
        : (!policyAccountId && typeof session.getMetadata()?.transferredFromAccountId === 'string'
            ? await session.fetchTransferProvenance()
            : null);
    const localOverrideClaudeSessionId = sessionOverrideAccountId
        ? (extractClaudeResumeId(options.claudeArgs)
            ?? (typeof session.getMetadata()?.claudeSessionId === 'string'
                ? session.getMetadata()!.claudeSessionId
                : undefined))
        : undefined;
    const authoritativeMigrationClaudeSessionId = sessionOverrideAccountId
        ? localOverrideClaudeSessionId
        : (transferProvenance?.claudeSessionId ?? undefined);
    const authoritativeSourceWorkspaceDir = sessionOverrideAccountId
        ? workingDirectory
        : (transferProvenance?.sourceWorkspaceDir ?? undefined);
    if (authoritativeMigrationClaudeSessionId && (sessionOverrideAccountId || transferProvenance)) {
        const targetClaudeConfigDir = sharedPolicyRuntime?.env.CLAUDE_CONFIG_DIR || hostClaudeConfigDir;
        const migrated = migrateClaudeSessionIfAbsent({
            claudeSessionId: authoritativeMigrationClaudeSessionId,
            targetClaudeConfigDir,
            targetWorkspaceDir: workingDirectory,
            sourceWorkspaceDir: authoritativeSourceWorkspaceDir,
            sourceAccountId: transferProvenance?.sourceAccountId,
            targetAccountId: policyAccountId,
            allowHostSource: Boolean(
                sessionOverrideAccountId || transferProvenance?.sourceIsHostOwner === true,
            ),
            lmcHomeDir: configuration.lmcHomeDir,
            hostClaudeConfigDir,
        });
        if (migrated) {
            logger.debug(`[CLAUDE] Migrated native session ${authoritativeMigrationClaudeSessionId} into ${targetClaudeConfigDir}`);
        }
    }

    const initialResumeClaudeId = extractClaudeResumeId(options.claudeArgs);
    if (
        isConfidentialSession
        && initialResumeClaudeId
        && !hasLocalConfidentialTranscript({
            engine: 'claude',
            claudeSessionId: initialResumeClaudeId,
            claudeConfigDir: isolatedClaudeConfigDir ?? hostClaudeConfigDir,
        })
    ) {
        logger.debug(`[CLAUDE] Confidential session local transcript ${initialResumeClaudeId} was scrubbed/absent on disk; starting fresh session`);
        if (options.claudeArgs) {
            const stripped: string[] = [];
            for (let i = 0; i < options.claudeArgs.length; i++) {
                if (options.claudeArgs[i] === '--resume' && i + 1 < options.claudeArgs.length) {
                    i += 1;
                    continue;
                }
                stripped.push(options.claudeArgs[i]);
            }
            options.claudeArgs = stripped;
        }
        void session.updateMetadata((m) => {
            if (!m.claudeSessionId) return m;
            const next = { ...m };
            delete next.claudeSessionId;
            return next;
        });
    }

    // Remote-mode session scanner: catches user-typed prompts that
    // appeared in the Claude JSONL while we weren't looking — typically
    // because the user opened `claude --resume <id>` in a terminal next
    // to the running LMC session. SDK-emitted assistant + tool_result
    // user messages keep flowing through the existing sdkToLogConverter
    // pipeline; the scanner here only forwards things that pipeline
    // can't see.
    const initialScannerSessionId = forkClaudeSessionId
        ?? (session.getMetadata()?.claudeSessionId ?? metadata.claudeSessionId ?? null);
    const remoteScanner = await createSessionScanner({
        sessionId: initialScannerSessionId,
        workingDirectory,
        hydrateGoalStatus: true,
        onMessage: (raw) => {
            if (currentRunMode !== 'remote') return;
            // Only user-typed prompts. SDK pipeline owns assistant and
            // tool_result-bearing user messages.
            if (raw.type !== 'user') return;
            if ((raw as any).isSidechain) return;
            const content = (raw as any).message?.content;
            if (typeof content !== 'string') return;
            // Drop empty / whitespace-only lines.
            if (content.trim().length === 0) return;
            // App-sent prompts will show up here because the SDK
            // writes them to the JSONL — dedupe by normalized content.
            if (consumeAppPrompt(normalizeClaudeAppPromptForDedupe(content))) return;
            session.sendClaudeSessionMessage(raw);
        },
        onTranscriptEvent: updateClaudeGoalState,
    });
    remoteScanner.setPaused?.(currentRunMode !== 'remote');

    // Variable to track current session instance (updated via onSessionReady callback)
    // Hoisted above startAgentMail so worker auto-archive can accurately observe thinking state.
    let currentSession: Session | null = null;

    // Agent mail: the tools go on the MCP server both engines already use, and
    // the loop only polls for sessions that opted in.
    let failures: ReturnType<typeof createWorkerFailureReporter> | null = null;
    let unreportedTurnGuard: ReturnType<typeof createWorkerUnreportedTurnGuard> | null = null;
    let triggerIdleDetach: (() => void) | null = null;
    const agentMail = startAgentMail(session, credentials.token, () => {
        const meta = session.getMetadata();
        return {
            machine: meta?.name || meta?.host || machineId,
            engine: 'Claude',
            title: meta?.summary?.text || meta?.path?.split(/[\\/]/).pop() || 'session',
            path: meta?.path,
        };
    }, undefined, {
        isBusy: () => Boolean(currentSession?.thinking),
        isGroupBot: marketplaceBundle?.groupSafeOnly === true,
        onWorkerBlocked: () => unreportedTurnGuard?.markExplicitReport(),
        onTaskDelivered: (task) => {
            failures?.noteTaskDelivered(task);
            unreportedTurnGuard?.noteTaskDelivered(task);
        },
        idleDetach: {
            enabled: options.startedBy === 'daemon',
            hasQueuedMessages: () => messageQueue.size() > 0,
            onIdleDetachExit: () => {
                triggerIdleDetach?.();
            },
        },
    });
    // A worker refused for quota reports itself to its hub; the model cannot.
    const meter = createTaskMeter();
    failures = createWorkerFailureReporter({ toolCount: () => reliability.toolCount, selfId: session.sessionId, metadata: () => session.getMetadata(), updateMetadata: (u) => session.updateMetadata(u), sendMail: (id, text) => agentMail.mail.send(id, text, 1) });
    unreportedTurnGuard = createWorkerUnreportedTurnGuard({
        selfId: session.sessionId,
        metadata: () => session.getMetadata(),
        updateMetadata: (u) => session.updateMetadata(u),
        sendMail: (id, text) => agentMail.mail.send(id, text, 1),
        hasPendingMessages: () => Boolean(currentSession && currentSession.queue.size() > 0),
        onReportDone: (taskId) => agentMail.autoArchive.scheduleAfterReportDone(taskId),
        notifySession: (message) => session.sendSessionEvent({ type: 'message', message }),
    });
    // Start Happy MCP server
    const handoffPort = createHandoffPort(session, 'Claude Code', 'claude', () => {
        const id = session.getMetadata()?.claudeSessionId;
        if (!id) return null;
        // Read at handover rather than at startup: /clear replaces the thread
        // mid-session, and the one being left is the one running now.
        return { engine: 'Claude Code', id, transcriptPath: join(getProjectPath(workingDirectory), `${id}.jsonl`) };
    });
    let takeQueuedReportBody: ((id: string, attempt: number, dispatchId?: string) => string | null) | undefined;
    let consumeQueuedReport: ((id: string, attempt: number, dispatchId?: string) => number | void) | undefined;
    const liveMissionRuntime: LiveMissionRuntime | null = missionBirth
        ? await attachLiveMissionRuntime({
            missionId: missionBirth.missionId,
            daemonInstanceId: missionBirth.daemonInstanceId,
            engine: 'claude',
            permissionMode: initialPermissionMode ?? 'default',
            machineId,
            sessionId: session.sessionId,
            worktreeRoot: workingDirectory,
            canonicalRepoRoot: missionBirth.canonicalRepoRoot,
            token: typeof session.getAuthToken === 'function' ? session.getAuthToken() : credentials.token,
            isSharedAccount: effectiveIsolatedSharedAccount,
        })
        : null;
    let nudgeSessionMissionLoop: (() => void) | undefined;
    const dynamicMission: DynamicSessionMissionController | null = !missionBirth && marketplaceBundle?.groupSafeOnly !== true && !isQuickAskSession
        ? createDynamicSessionMissionController({
            engine: 'claude',
            machineId,
            sessionId: session.sessionId,
            getWorktreeRoot: () => session.getMetadata()?.path || workingDirectory,
            getModel: () => currentModel ?? undefined,
            getPermissionMode: () => currentPermissionMode ?? 'default',
            getToken: () => (typeof session.getAuthToken === 'function' ? session.getAuthToken() : credentials.token),
            onDraftProposed: () => nudgeSessionMissionLoop?.(),
            isSharedAccount: effectiveIsolatedSharedAccount,
        })
        : null;
    const specialistGuard = specialistBirth && !specialistBirth.specialistChildWorker
        ? createSpecialistUnreportedTurnGuard({
            runId: specialistBirth.runId, sessionId: session.sessionId, serverUrl: configuration.serverUrl,
            getAuthToken: () => session.getAuthToken(), metadata: () => session.getMetadata(),
            hasPendingMessages: () => !!currentSession?.queue.size(),
        }) : null;
    const reliability = new TurnReliability({
        metadata: () => session.getMetadata(),
        headless: () => !!specialistBirth || session.getMetadata()?.orchestration?.role === 'worker',
        queued: () => !!currentSession?.queue.size() || !!currentSession?.reliabilityQueued?.(),
        waiting: () => ownershipLost || refreshHandoff || !!currentSession?.reliabilityWaiting?.()
            || !!Object.keys(session.getAgentState()?.requests ?? {}).length,
        nudge: text => currentSession?.steerReliability?.(text),
        timeout: () => {
            session.sendSessionEvent({ type: 'message', message: SILENT_FAILURE });
            session.closeClaudeSessionTurn('failed');
            void currentSession?.onTurnFailure?.(SILENT_FAILURE, true);
            void currentSession?.interruptTurn?.().catch(() => {});
        },
    });
    const happyServer = await startHappyServer(session, agentMail.mail, handoffPort, {
        cwd: workingDirectory,
        machineId,
        meter,
        pollMail: () => agentMail.pollNow?.() ?? Promise.resolve(),
        takeQueuedReportBody: (id, attempt, dispatchId) => takeQueuedReportBody?.(id, attempt, dispatchId) ?? null,
        consumeQueuedReport: (id, attempt, dispatchId) => consumeQueuedReport?.(id, attempt, dispatchId),
        onSpecialistReported: (action, runId) => {
            if (runId && runId !== specialistBirth?.runId) return;
            if (action === 'report_progress') return reliability.checkpoint();
            reliability.report();
            if (action === 'request_approval') specialistGuard?.markAwaitingApproval();
            else specialistGuard?.markExplicitReport();
        },
        onReportDone: (taskId) => {
            reliability.report();
            unreportedTurnGuard?.markExplicitReport();
            agentMail.autoArchive.scheduleAfterReportDone(taskId);
        },
        sharedTerminalEnv: sharedPolicyRuntime?.env,
        actorRole: effectiveIsolatedSharedAccount ? 'member' : 'admin',
        sharedProject: sharedRuntime?.project,
        memoryEnabled: marketplaceBundle?.memoryEnabled,
        memoryBackend: marketplaceBundle?.memoryBackend,
        isGroupBot: marketplaceBundle?.groupSafeOnly === true,
        isQuickAsk: isQuickAskSession,
        getPermissionMode: () => currentPermissionMode,
        ...(liveMissionRuntime ? {
            missionPort: liveMissionRuntime.missionPort,
            missionHookRunner: liveMissionRuntime.hookRunner,
            missionId: liveMissionRuntime.missionId,
        } : dynamicMission ? {
            missionPort: dynamicMission.missionPort,
        } : {}),
    });
    nudgeSessionMissionLoop = happyServer.nudgeMissionLoop;
    let hadUserInteraction = Boolean(
        reconnectSessionId
        || hasClaudeResumeArg(options.claudeArgs)
        || session.getMetadata()?.claudeSessionId,
    );
    let ownershipLost = false;
    let refreshHandoff = false;
    // Taking a session over: the briefing goes in the same way agent mail does,
    // as a user message, because that is the only door into a running engine.
    const inherited = await consumePendingHandoff(session);
    if (inherited) {
        hadUserInteraction = true;
        logger.debug(`[START] Delivering a ${inherited.source} handoff from the previous engine`);
        // Two deliveries of the same text for two audiences: the event is the
        // boundary the transcript draws and opens, the message is what the
        // engine actually reads. The app hides the message, since showing a
        // briefing as something the user said would be wrong twice over; the
        // display text is what an older client falls back to showing.
        session.sendSessionEvent({ type: 'engine-handoff', from: inherited.from, fromFlavor: inherited.fromFlavor, source: inherited.source, briefing: inherited.briefing });
        session.sendUserTextMessage(inherited.briefing, { displayText: `[handoff from ${inherited.from}]` });
        // A worker's hub chose a model when it dispatched; after a switch that
        // choice no longer describes who is doing the work, and the hub should
        // hear it from the session rather than notice it in a report.
        const orchestration = session.getMetadata()?.orchestration;
        if (orchestration?.role === 'worker') {
            void agentMail.mail.send(orchestration.hub.sessionId, `[notice] worker ${session.sessionId} now runs on ${inherited.from === 'Codex' ? 'Claude Code' : 'Codex'} after an engine switch; the model it was dispatched with may no longer apply.`, 1);
        }
    }
    logger.debug(`[START] Happy MCP server started at ${happyServer.url}`);

    // Start Hook server for receiving Claude session notifications
    const readOwnerSpecialistRoster = !effectiveIsolatedSharedAccount && marketplaceBundle?.groupSafeOnly !== true
        && !isQuickAskSession && !isConfidentialSession && !isSpecialistServiceSession
        ? marketplaceFreshness?.readSpecialistRoster : undefined;
    let localRosterNotice = readOwnerSpecialistRoster && createSpecialistRosterNotice(readOwnerSpecialistRoster);
    const failHookSetup = async (error: unknown): Promise<never> => {
        if (!ownershipLost && !refreshHandoff) await failures?.onFailure('Claude hook setup failed', true);
        throw error;
    };
    const hookServer = await startHookServer({
        onOwnerRosterPrompt: readOwnerSpecialistRoster ? async () => {
            if (currentRunMode !== 'local' || !currentSession || currentSession.nativeComputer) return null;
            return localRosterNotice?.() ?? null;
        } : undefined,
        onSessionHook: (sessionId, data) => {
            logger.debug(`[START] Session hook received: ${sessionId}`, data);

            // Tell the remote scanner about this sessionId so it knows
            // which JSONL to watch (and so it can fire onNewSession for
            // claude --resume hand-offs that mint a fresh session id).
            //
            // In remote mode every user prompt arrives via the SDK or the
            // app channel — both of which already deliver their messages
            // to the server before they hit disk. Anything the scanner
            // finds in the JSONL at the moment it learns the session id
            // is therefore already on the server; treating it as fresh
            // (the previous behavior) replayed the whole history back to
            // the chat on reconnect. The scanner's real job is forwarding
            // *future* JSONL writes from a parallel `claude --resume`
            // terminal, which the file watcher will pick up.
            remoteScanner.onNewSession(sessionId, { treatExistingAsProcessed: true });
            if (currentSession && currentRunMode !== 'remote') saveClaudeLkgAfterReady();

            // Update session ID in the Session instance
            if (currentSession) {
                const previousSessionId = currentSession.sessionId;
                if (previousSessionId !== sessionId) {
                    if (readOwnerSpecialistRoster) localRosterNotice = createSpecialistRosterNotice(readOwnerSpecialistRoster);
                    logger.debug(`[START] Claude session ID changed: ${previousSessionId} -> ${sessionId}`);
                    currentSession.onSessionFound(sessionId);
                }
            }
        }
    }).catch(failHookSetup);
    logger.debug(`[START] Hook server started on port ${hookServer.port}`);

    // Generate hook settings file for Claude
    let hookSettingsPath: string;
    try {
        hookSettingsPath = generateHookSettingsFile(hookServer.port, { isolatedSharedAccount: effectiveIsolatedSharedAccount });
    } catch (error) {
        hookServer.stop();
        return failHookSetup(error);
    }
    logger.debug(`[START] Generated hook settings file: ${hookSettingsPath}`);

    // Print log file path
    const logPath = logger.logFilePath;
    logger.infoDeveloper(`Session: ${response.id}`);
    logger.infoDeveloper(`Logs: ${logPath}`);

    // Set initial agent state
    session.updateAgentState((currentState) => ({
        ...currentState,
        controlledByUser: options.startingMode !== 'remote'
    }));

    // Import MessageQueue2 and create message queue
    const messageQueue = new MessageQueue2<EnhancedMode>(mode => hashObject({
        isPlan: mode.permissionMode === 'plan',
        model: mode.model,
        fallbackModel: mode.fallbackModel,
        customSystemPrompt: mode.customSystemPrompt,
        appendSystemPrompt: mode.appendSystemPrompt,
        allowedTools: mode.allowedTools,
        disallowedTools: mode.disallowedTools,
        effort: mode.effort,
    }));
    // The app sees the queue through agentState; the consumption mode survives
    // relaunches through metadata.
    attachQueuePublisher(messageQueue, session, session.getMetadata()?.queueMode);
    const queuedReportConsumer = bindQueuedReportConsumer(messageQueue);
    takeQueuedReportBody = (id, attempt, dispatchId) => queuedReportConsumer.takeBody(id, attempt, dispatchId);
    consumeQueuedReport = (id, attempt, dispatchId) => queuedReportConsumer(id, attempt, dispatchId);

    // Forward messages to the queue
    // Permission modes: Use the unified 7-mode type, mapping happens at SDK boundary in claudeRemote.ts
    let currentPermissionMode: PermissionMode | undefined = initialPermissionMode;
    // A mode named by a message outranks the one saved in session metadata until that is edited again.
    let permissionPickedByMessage = false;
    // Undefined means "no override" and lets Claude resolve the model itself —
    // same contract as the mid-session reset below (meta.model null → undefined).
    let currentModel: string | undefined = options.model;
    let currentFallbackModel: string | undefined = undefined; // Track current fallback model
    let currentCustomSystemPrompt: string | undefined = undefined; // Track current custom system prompt
    let currentAppendSystemPrompt: string | undefined = undefined; // Track current append system prompt
    let currentAllowedTools: string[] | undefined = undefined; // Track current allowed tools
    let currentDisallowedTools: string[] | undefined = undefined; // Track current disallowed tools
    let currentEffort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | undefined = options.effort ?? cachedDefaultEffort('claude', options.model, DEFAULT_CLAUDE_EFFORT) as typeof options.effort; // Track current Claude effort (thinking depth)
    let currentFastMode: boolean | undefined = options.fastMode;

    // The watcher applies the current snapshot synchronously before it returns.
    let initialConfiguration = true;
    const stopWatchingConfiguration = watchSessionConfiguration(session, 'claude', metadata => {
        if (metadata.permissionMode !== undefined && !(initialConfiguration && explicitLaunchOverrides.permissionMode && initialPermissionMode)) {
            const chosen = normalizeRemotePermissionMode(metadata.permissionMode ?? undefined);
            // An accepted metadata edit is an explicit control action, not an
            // ambient `default` attached to an old app's ordinary message.
            currentPermissionMode = specialistClampedMode ?? applySandboxPermissionPolicy(chosen, sandboxEnabled);
            permissionPickedByMessage = false;
        }
        if (metadata.modelMode !== undefined) {
            currentModel = resolveSessionChoice({
                initial: initialConfiguration,
                launched: options.model,
                current: currentModel,
                picked: metadata.modelMode,
                explicitLaunch: explicitLaunchOverrides.model,
            });
        }
        if (metadata.effortLevel === null) {
            currentEffort = resolveSessionChoice({
                initial: initialConfiguration,
                launched: options.effort,
                current: currentEffort,
                picked: null,
                explicitLaunch: explicitLaunchOverrides.effort,
            });
        } else if (initialConfiguration && explicitLaunchOverrides.effort && options.effort) {
            currentEffort = options.effort;
        } else if ((cachedModel('claude', currentModel)?.efforts ?? ['low', 'medium', 'high', 'xhigh', 'max']).includes(metadata.effortLevel ?? '')) {
            currentEffort = metadata.effortLevel as typeof currentEffort;
        }
        if (metadata.fastMode !== undefined) {
            currentFastMode = resolveSessionChoice({
                initial: initialConfiguration,
                launched: options.fastMode,
                current: currentFastMode,
                picked: metadata.fastMode,
                explicitLaunch: explicitLaunchOverrides.fastMode,
            });
        }
    });
    initialConfiguration = false;

    const resetCurrentModeDefaults = () => {
        // Model and effort are deliberately NOT reset here. The app sends them
        // only when the user changes the picker, so resetting them on abort
        // silently desyncs the picker from what the next turn actually runs.
        currentPermissionMode = initialPermissionMode;
        permissionPickedByMessage = false;
        currentFallbackModel = undefined;
        currentCustomSystemPrompt = undefined;
        currentAppendSystemPrompt = undefined;
        currentAllowedTools = undefined;
        currentDisallowedTools = undefined;
        logger.debug('[loop] Reset current mode defaults after abort');
    };
    const currentEnhancedMode = (): EnhancedMode => ({
        // Deliberately not coerced to 'default': undefined means "no override",
        // which the SDK reads as "use Claude's own configuration". Coercing it
        // would pin every unset session to prompting mode.
        permissionMode: currentPermissionMode,
        model: currentModel,
        fallbackModel: currentFallbackModel,
        customSystemPrompt: currentCustomSystemPrompt,
        appendSystemPrompt: currentAppendSystemPrompt,
        allowedTools: currentAllowedTools,
        // A hub keeps its hands off the code: no editing, no shell, no subagents.
        disallowedTools: hubDisallowedTools(session.getMetadata(), currentDisallowedTools),
        effort: currentEffort,
        fastMode: cachedModel('claude', currentModel)?.supportsFastMode === false ? undefined : currentFastMode,
    });

    session.rpcHandlerManager.registerHandler('goal-action', async (params: unknown) => {
        const actionParams = params && typeof params === 'object' && !Array.isArray(params)
            ? params as Record<string, unknown>
            : null;
        const command = actionParams ? parseClaudeGoalActionParams(actionParams) : null;
        if (!command) {
            throw new Error('Unsupported Claude goal action');
        }
        if (pendingClaudeGoalAction) {
            throw new Error('Claude goal action already in progress');
        }
        if (!latestClaudeGoalStatus || latestClaudeGoalStatus.status !== 'active') {
            throw new Error('No active Claude goal');
        }

        const capabilities = latestClaudeGoalStatus.capabilities ?? {};
        if (command.type === 'clear' && !capabilities.clear) {
            throw new Error('Claude clear goal action is not supported');
        }
        if (command.type === 'set' && !capabilities.edit) {
            throw new Error('Claude edit goal action is not supported');
        }
        if (currentRunMode !== 'remote' && !currentSession?.nativeComputer) {
            throw new Error('Claude goal action is not ready: remote mode is not active');
        }
        if (!currentSession || currentSession.thinking) {
            throw new Error('Claude goal action is not ready while Claude is thinking');
        }
        if (messageQueue.size() > 0) {
            throw new Error('Claude message queue is busy');
        }

        const slashCommand = command.type === 'clear'
            ? '/goal clear'
            : `/goal ${command.objective}`;
        const mode = currentEnhancedMode();

        return await new Promise<{ ok: true }>((resolve, reject) => {
            const timeout = setTimeout(() => {
                pendingClaudeGoalAction = null;
                reject(new Error('Timed out waiting for Claude goal confirmation'));
            }, 30000);

            pendingClaudeGoalAction = { command, resolve, reject, timeout };
            try {
                messageQueue.pushIsolated(slashCommand, mode);
            } catch (error) {
                clearTimeout(timeout);
                pendingClaudeGoalAction = null;
                reject(error instanceof Error ? error : new Error(String(error)));
            }
        });
    });

    // Exit when session is archived from web/mobile
    session.on('archived', () => {
        logger.debug('[loop] Session archived from web/mobile, cleaning up...');
        cleanup();
    });

    // Handle file events — each download promise resolves to its own decoded
    // attachment (or null). drainAttachmentsForUserMessage on the next text
    // claims the in-flight set atomically; later file events go into a fresh
    // bucket bound to the next message — no shared push-array between batches.
    session.onFileEvent((fileEvent) => {
        const ev = fileEvent.content.data.ev;
        logger.debug(`[loop] File event received: ${ev.name} (${ev.size} bytes, ref: ${ev.ref})`);
        const downloadPromise = (async (): Promise<PendingAttachment | null> => {
            if (isLargeFileEvent(fileEvent)) return receiveLargeFileEvent(session, fileEvent, workingDirectory);
            try {
                const decrypted = await session.downloadAndDecryptAttachment(ev.ref);
                if (!decrypted) {
                    logger.debug(`[loop] Failed to decrypt attachment: ${ev.name}`);
                    return null;
                }
                logger.debug(`[loop] Attachment decrypted: ${ev.name} (${decrypted.length} bytes)`);
                return { data: decrypted, mimeType: ev.mimeType ?? 'image/jpeg', name: ev.name };
            } catch (error) {
                logger.debug(`[loop] Failed to download attachment: ${ev.name}`, { error });
                return null;
            }
        })();
        session.trackAttachmentDownload(downloadPromise);
    });

    const boundLanWorkspaceTracker = createBoundLanWorkspacePromptTracker();
    const peerSessionTracker = createPeerSessionAwarenessPromptTracker({
        currentSessionId: session.sessionId,
        currentMachine: machineId,
        listPeers: () => agentMail.mail.list(),
    });
    let currentPeerAwareness = true;
    let currentPeerExcludedSessionIds: string[] = [];

    session.onUserMessage(async (message) => {
        hadUserInteraction = true;
        if (message.meta && typeof message.meta.peerAwareness === 'boolean') {
            currentPeerAwareness = message.meta.peerAwareness;
            if (message.meta.peerAwareness) {
                currentPeerExcludedSessionIds = normalizeExcludedSessionIds(message.meta.peerExcludedSessionIds);
            }
        } else if (message.meta && Array.isArray(message.meta.peerExcludedSessionIds)) {
            currentPeerExcludedSessionIds = normalizeExcludedSessionIds(message.meta.peerExcludedSessionIds);
        }
        if (currentSession?.nativeComputer && /^\s*\//.test(message.content.text) && !/^\s*\/goal(?:\s|$)/.test(message.content.text)) {
            session.sendSessionEvent({ type: 'message', message: '原生模式下请在原生控制窗口输入斜杠命令；聊天框仅接收普通消息。' });
            return;
        }
        const candidateModel = message.meta && Object.hasOwn(message.meta, 'model') ? message.meta.model ?? undefined : currentModel;
        const candidateEffort = message.meta && Object.hasOwn(message.meta, 'effort') ? message.meta.effort : currentEffort;
        const supportedEfforts = cachedModel('claude', candidateModel)?.efforts;
        if (supportedEfforts && candidateEffort != null && !supportedEfforts.includes(candidateEffort)) {
            session.sendSessionEvent({ type: 'message', message: `${candidateModel} does not support effort '${candidateEffort}'. Choose ${supportedEfforts.join(', ') || 'no effort override'} and resend. The message was not sent.` });
            return;
        }

        // Stamp the prompt so the remote-mode JSONL scanner can dedupe
        // it later — the SDK is about to write this same text to disk
        // with a real Claude uuid, and we don't want to re-forward it.
        if (message?.content?.text) {
            recordAppPrompt(message.content.text);
        }

        // Claim every file attachment that arrived strictly before this text.
        // New file events from this point on belong to the next user message.
        const attachmentsForThisMessage = await session.drainAttachmentsForUserMessage();

        // Resolve permission mode from meta - pass through as-is, mapping happens at SDK boundary
        const acceptedMetadata = session.getMetadata();
        if (!message.meta?.permissionMode && acceptedMetadata?.orchestration?.role === 'worker') {
            currentPermissionMode = specialistClampedMode ?? applySandboxPermissionPolicy(normalizeRemotePermissionMode(resolveWorkerPermissionMode(acceptedMetadata, 'claude') ?? undefined), sandboxEnabled);
        }
        let messagePermissionMode: PermissionMode | undefined = specialistClampedMode ?? currentPermissionMode;
        if (message.meta?.permissionMode) {
            const previousPermissionMode = currentPermissionMode;
            messagePermissionMode = specialistClampedMode ?? resolveRemoteClaudePermissionMode(
                currentPermissionMode,
                normalizeRemotePermissionMode(message.meta.permissionMode),
                sandboxEnabled,
            );
            currentPermissionMode = messagePermissionMode;
            const ignoredDefaultDowngrade =
                (previousPermissionMode === 'bypassPermissions' || previousPermissionMode === 'yolo')
                && message.meta.permissionMode === 'default'
                && currentPermissionMode === previousPermissionMode;
            if (ignoredDefaultDowngrade) {
                logger.debug(`[loop] Ignoring permission mode downgrade from ${previousPermissionMode} to default`);
            } else {
                // Older apps attach an ambient `default` to every message; that is not a pick.
                permissionPickedByMessage = isPermissionMode(message.meta.permissionMode) && message.meta.permissionMode !== 'default';
                logger.debug(`[loop] Permission mode updated from user message to: ${currentPermissionMode}`);
            }
        } else {
            logger.debug(`[loop] User message received with no permission mode override, using current: ${currentPermissionMode}`);
        }

        // Resolve model - use message.meta.model if provided, otherwise use current model
        let messageModel = currentModel;
        if (message.meta?.hasOwnProperty('model')) {
            messageModel = message.meta.model || undefined; // null becomes undefined
            currentModel = messageModel;
            logger.debug(`[loop] Model updated from user message: ${messageModel || 'reset to default'}`);
        } else {
            logger.debug(`[loop] User message received with no model override, using current: ${currentModel || 'default'}`);
        }

        // Resolve custom system prompt - use message.meta.customSystemPrompt if provided, otherwise use current
        let messageCustomSystemPrompt = currentCustomSystemPrompt;
        if (message.meta?.hasOwnProperty('customSystemPrompt')) {
            messageCustomSystemPrompt = message.meta.customSystemPrompt || undefined; // null becomes undefined
            currentCustomSystemPrompt = messageCustomSystemPrompt;
            logger.debug(`[loop] Custom system prompt updated from user message: ${messageCustomSystemPrompt ? 'set' : 'reset to none'}`);
        } else {
            logger.debug(`[loop] User message received with no custom system prompt override, using current: ${currentCustomSystemPrompt ? 'set' : 'none'}`);
        }

        // Resolve fallback model - use message.meta.fallbackModel if provided, otherwise use current fallback model
        let messageFallbackModel = currentFallbackModel;
        if (message.meta?.hasOwnProperty('fallbackModel')) {
            messageFallbackModel = message.meta.fallbackModel || undefined; // null becomes undefined
            currentFallbackModel = messageFallbackModel;
            logger.debug(`[loop] Fallback model updated from user message: ${messageFallbackModel || 'reset to none'}`);
        } else {
            logger.debug(`[loop] User message received with no fallback model override, using current: ${currentFallbackModel || 'none'}`);
        }

        // Resolve append system prompt - use message.meta.appendSystemPrompt if provided, otherwise use current
        let messageAppendSystemPrompt = currentAppendSystemPrompt;
        if (message.meta?.hasOwnProperty('appendSystemPrompt')) {
            messageAppendSystemPrompt = message.meta.appendSystemPrompt || undefined; // null becomes undefined
            currentAppendSystemPrompt = messageAppendSystemPrompt;
            logger.debug(`[loop] Append system prompt updated from user message: ${messageAppendSystemPrompt ? 'set' : 'reset to none'}`);
        } else {
            logger.debug(`[loop] User message received with no append system prompt override, using current: ${currentAppendSystemPrompt ? 'set' : 'none'}`);
        }

        // Resolve allowed tools - use message.meta.allowedTools if provided, otherwise use current
        let messageAllowedTools = currentAllowedTools;
        if (message.meta?.hasOwnProperty('allowedTools')) {
            messageAllowedTools = message.meta.allowedTools || undefined; // null becomes undefined
            currentAllowedTools = messageAllowedTools;
            logger.debug(`[loop] Allowed tools updated from user message: ${messageAllowedTools ? messageAllowedTools.join(', ') : 'reset to none'}`);
        } else {
            logger.debug(`[loop] User message received with no allowed tools override, using current: ${currentAllowedTools ? currentAllowedTools.join(', ') : 'none'}`);
        }

        // Resolve disallowed tools - use message.meta.disallowedTools if provided, otherwise use current
        let messageDisallowedTools = currentDisallowedTools;
        if (message.meta?.hasOwnProperty('disallowedTools')) {
            messageDisallowedTools = message.meta.disallowedTools || undefined; // null becomes undefined
            currentDisallowedTools = messageDisallowedTools;
            logger.debug(`[loop] Disallowed tools updated from user message: ${messageDisallowedTools ? messageDisallowedTools.join(', ') : 'reset to none'}`);
        } else {
            logger.debug(`[loop] User message received with no disallowed tools override, using current: ${currentDisallowedTools ? currentDisallowedTools.join(', ') : 'none'}`);
        }

        // Resolve effort — pass through to Claude SDK as the `effort` option.
        // Validate against the SDK's accepted set so a stale/garbage value
        // from the wire doesn't poison the session.
        let messageEffort = currentEffort;
        const VALID_EFFORTS: ReadonlySet<string> = new Set(cachedModel('claude', messageModel)?.efforts ?? ['low', 'medium', 'high', 'xhigh', 'max']);
        if (message.meta?.hasOwnProperty('effort')) {
            const incoming = (message.meta as Record<string, unknown>).effort;
            if (incoming === null || incoming === undefined) {
                messageEffort = undefined;
                currentEffort = undefined;
                logger.debug(`[loop] Effort reset to default`);
            } else if (typeof incoming === 'string' && VALID_EFFORTS.has(incoming)) {
                messageEffort = incoming as 'low' | 'medium' | 'high' | 'xhigh' | 'max';
                currentEffort = messageEffort;
                logger.debug(`[loop] Effort updated from user message: ${messageEffort}`);
            } else {
                logger.debug(`[loop] Ignoring invalid effort from user message: ${String(incoming)}`);
            }
        } else {
            logger.debug(`[loop] User message received with no effort override, using current: ${currentEffort ?? 'default'}`);
        }

        if (message.meta?.hasOwnProperty('fastMode')) {
            const incomingFast = message.meta.fastMode;
            currentFastMode = typeof incomingFast === 'boolean' ? incomingFast : undefined;
            logger.debug(`[loop] Fast mode updated from user message: ${currentFastMode ?? 'reset to default'}`);
        }

        // Check for special commands before processing
        const specialCommand = parseSpecialCommand(message.content.text);

        if (specialCommand.type === 'compact') {
            if (currentRunMode === 'remote' && currentSession?.blockedClaudeResumeId) {
                if (message.meta?.queueKey) session.sendSessionEvent({ type: 'queue-released', keys: [message.meta.queueKey] });
                session.sendSessionEvent({ type: 'message', message: '原会话记录不可用，无法压缩。请发送 /clear 清理上下文，或新建会话后重新发送。' });
                return;
            }
            logger.debug('[start] Detected /compact command');
            messageQueue.pushIsolateAndClear(specialCommand.originalMessage || message.content.text, currentEnhancedMode(), attachmentsForThisMessage, { key: message.localKey });
            logger.debugLargeJson('[start] /compact command pushed to queue:', message);
            return;
        }

        if (specialCommand.type === 'clear') {
            logger.debug('[start] Detected /clear command');
            boundLanWorkspaceTracker.reset();
            peerSessionTracker.reset();
            if (currentRunMode === 'remote' && currentSession?.blockedClaudeResumeId) {
                // Keep the blocked prompts visible for manual resend. The recovery
                // handler retires them only after authorizing this reset.
                messageQueue.pushIsolated('/clear', currentEnhancedMode(), undefined, { key: message.localKey });
            } else {
                messageQueue.pushIsolateAndClear(specialCommand.originalMessage || message.content.text, currentEnhancedMode(), attachmentsForThisMessage, { key: message.localKey });
            }
            logger.debugLargeJson('[start] /clear command pushed to queue:', message);
            return;
        }

        if (specialCommand.type === 'mcp' || specialCommand.type === 'skills') {
            // In local mode, let Claude Code handle these commands natively
            if (currentRunMode === 'local') {
                logger.debug(`[start] /${specialCommand.type} in local mode — passing through to Claude Code`);
            } else {
                logger.debug(`[start] Detected /${specialCommand.type} command in remote mode`);
                const metadata = session.getMetadata();
                let responseText: string;

                if (specialCommand.type === 'mcp') {
                    const servers = metadata?.mcpServers;
                    if (servers && servers.length > 0) {
                        responseText = '**MCP Servers**\n\n' + servers.map(s => `- **${s.name}** — ${s.status}`).join('\n');
                    } else {
                        responseText = 'No MCP servers configured. Session may still be initializing — try again after sending a message.';
                    }
                } else {
                    const skills = metadata?.skills ?? metadata?.slashCommands;
                    if (skills && skills.length > 0) {
                        responseText = '**Available Skills**\n\n' + skills.map(s => `- /${s}`).join('\n');
                    } else {
                        responseText = 'No skills available. Session may still be initializing — try again after sending a message.';
                    }
                }

                if (message.meta?.queueKey) session.sendSessionEvent({ type: 'queue-released', keys: [message.meta.queueKey] });
                session.sendClaudeSessionMessage({
                    type: 'assistant',
                    uuid: randomUUID(),
                    parentUuid: null,
                    isSidechain: false,
                    sessionId: session.sessionId || 'unknown',
                    timestamp: new Date().toISOString(),
                    message: {
                        role: 'assistant',
                        model: 'system',
                        content: [{ type: 'text', text: responseText }],
                    },
                } as any);
                return;
            }
        }

        // Push with resolved permission mode, model, system prompts, and tools.
        // The app's localKey travels as the queue key so the strip can match
        // the entry to the message it already shows.
        const intent = readMessageIntent(message.meta);
        const queueKey = message.localKey;
        if (intent === 'interrupt') {
            // Goes next. Only a running turn needs stopping; an idle engine picks
            // the head up on its own. The queue survives the abort.
            messageQueue.unshift(message.content.text, currentEnhancedMode(), attachmentsForThisMessage, { key: queueKey });
            const busy = currentSession?.thinking === true && currentSession.interruptTurn !== null;
            if (busy) {
                session.sendSessionEvent({ type: 'message', message: '已打断当前回合，接下来处理这条。' });
                await currentSession!.interruptTurn!();
            }
            logger.debugLargeJson(`User message ${busy ? 'interrupted the turn and' : ''} went to the queue head:`, message);
            return;
        }
        if (intent === 'steer' && currentSession?.thinking) {
            // Explicit queue steering is guarded by the active transport's RPC.
            // Older senders may still supply intent without issuing that RPC.
            session.sendSessionEvent({ type: 'message', message: session.getMetadata()?.sessionCapabilities?.turnSteer
                ? '这条已排队，可点击「引导」补充给正在运行的 Claude，或等待本轮结束后处理。'
                : '当前 Claude 会话尚未提供引导能力；这条已排队，本轮结束后处理。' });
        }
        const isMissionMsg = message.meta?.missionDispatch === true || isMissionDispatchedPrompt(message.content.text);
        const routineCoalesceKey = deriveRoutineCoalesceKey(message.meta, message.content.text);
        const queueOpts = { key: queueKey, ...(routineCoalesceKey ? { coalesceKey: routineCoalesceKey } : {}) };
        if (isMissionMsg || message.meta?.sentFrom === 'dingtalk-group' || (session.getMetadata()?.orchestration?.role === 'worker' && extractTaskTargetFromPrompt(message.content.text))) {
            messageQueue.pushIsolated(message.content.text, currentEnhancedMode(), attachmentsForThisMessage, queueOpts);
        } else {
            messageQueue.push(message.content.text, currentEnhancedMode(), attachmentsForThisMessage, queueOpts);
        }
        logger.debugLargeJson('User message pushed to queue:', message)
    });

    // Only the explicit Archive RPC stamps the lifecycle. Disconnects, signals
    // and crashes leave the session visible and available for later recovery.
    const cleanup = async (opts: { archive?: boolean; ownershipLost?: boolean } = {}) => {
        logger.debug(`[START] Received termination signal, cleaning up (archive=${opts.archive === true})...`);

        try {
            // Terminate any running native PTY child immediately so wrapper
            // shutdown or SIGTERM never leaves an orphaned Claude process behind.
            currentSession?.killNativeProcess?.();

            // Update lifecycle state to archived before closing — when explicitly
            // archiving OR when a freshly spawned session exits with zero messages
            // and no recoverable thread (avoiding ghost "New chat" rows).
            if (session) {
                const currentMeta = session.getMetadata();
                const effectiveOwnershipLost = ownershipLost || opts.ownershipLost === true;
                const autoArchiveEmpty = opts.archive !== true && shouldArchiveEmptySessionOnExit(currentMeta, {
                    reconnected: Boolean(reconnectSessionId),
                    refreshHandoff,
                    ownershipLost: effectiveOwnershipLost,
                    hadUserInteraction,
                    nativeUnwritten: currentSession?.nativeUnwritten === true,
                });
                const archiveNow = opts.archive === true || autoArchiveEmpty;
                const clearPendingRefresh = shouldClearPendingRefreshOnExit(currentMeta, {
                    refreshHandoff,
                    archiveRequested: archiveNow,
                    ownershipLost: effectiveOwnershipLost,
                });
                const clearNative = !refreshHandoff && !effectiveOwnershipLost && currentMeta?.claudeNativeActive === true;
                if (archiveNow || clearPendingRefresh || clearNative) {
                    await session.updateMetadata((currentMetadata) => {
                        const shouldClearNow = shouldClearPendingRefreshOnExit(currentMetadata, {
                            refreshHandoff,
                            archiveRequested: archiveNow,
                            ownershipLost: effectiveOwnershipLost,
                        });
                        const base = shouldClearNow
                            ? clearStaleRefreshMetadata(currentMetadata, { clearPendingHandoff: archiveNow })
                            : currentMetadata;
                        return {
                            ...base,
                            ...(clearNative && currentMetadata.claudeNativeActive === true ? { claudeNativeActive: false } : {}),
                            ...(archiveNow ? {
                                lifecycleState: 'archived' as const,
                                lifecycleStateSince: Date.now(),
                                archivedBy: 'cli' as const,
                                archiveReason: opts.archive === true ? 'User terminated' : 'Empty session exited',
                            } : {}),
                        };
                    });
                }

                // Cleanup session resources (intervals, callbacks)
                currentSession?.cleanup();

                // Send session death message
                session.sendSessionDeath();

                // Belt-and-braces: also POST /v1/sessions/<id>/archive so
                // the server flips active=false even if the socket emit
                // didn't drain before close. The HTTP endpoint touches
                // only `active` and `lastActiveAt` — it doesn't write
                // archive metadata — so this is safe in the archive=false
                // case too, and matches the "session goes inactive but
                // stays resumable" semantics we want for Ctrl-C.
                try {
                    await api.deactivateSession(session.sessionId);
                } catch (err) {
                    logger.debug('[START] deactivateSession during cleanup failed:', err);
                }

                await session.flush();
                await session.close();
            }

            // Stop Happy MCP server
            await Promise.race([syncSessionClaudeCredentials(), new Promise((r) => setTimeout(r, 800))]);
            liveMissionRuntime?.dispose();
            dynamicMission?.dispose();
            happyServer.stop();
            await ownerBlindMcpProxy?.stop();
            await ownerDirectSqlBridge?.stop();
            await sharedPolicyRuntime?.stop();
            agentMail.stop();
            stopWatchingConfiguration();

            // Stop Hook server and cleanup settings file
            hookServer.stop();
            cleanupHookSettingsFile(hookSettingsPath);

            // Stop the remote JSONL scanner (file watchers + intervals).
            await remoteScanner.cleanup();

            // Scrub confidential local transcripts on every signal/archive/idle/crash exit path.
            finalizeClaudeConfidentialTranscripts(refreshHandoff);

            logger.debug('[START] Cleanup complete, exiting');
            process.exit(0);
        } catch (error) {
            finalizeClaudeConfidentialTranscripts(refreshHandoff);
            logger.debug('[START] Error during cleanup:', error);
            process.exit(1);
        }
    };

    // Handle termination signals — Ctrl-C / SIGTERM are user-initiated
    // exits, treat as "I'll come back to this session later" rather than
    // "archive forever".
    process.on('SIGTERM', () => { void cleanup({ archive: false }); });
    process.on('SIGINT', () => { void cleanup({ archive: false }); });

    const reportCrash = async () => {
        if (!ownershipLost && !refreshHandoff) await failures?.onFailure('Claude worker crashed', true);
        await cleanup();
    };
    // A crash ends the connection, not the user's intent to keep the session.
    process.on('uncaughtException', (error) => {
        logger.debug('[START] Uncaught exception:', error);
        void reportCrash();
    });

    process.on('unhandledRejection', (reason) => {
        logger.debug('[START] Unhandled rejection:', reason);
        void reportCrash();
    });

    // Browser-side "Archive" button routes through this RPC and DOES
    // want the metadata stamped — it's the user explicitly choosing to
    // retire the session, not just disconnecting.
    registerKillSessionHandler(session.rpcHandlerManager, () => cleanup({ archive: true }));
    session.on('ownership-lost', () => { ownershipLost = true; void cleanup({ archive: false, ownershipLost: true }); });
    triggerIdleDetach = () => { void cleanup({ archive: false }); };

    // Create claude loop
    const exitCode = await loop({
        path: workingDirectory,
        model: options.model,
        permissionMode: initialPermissionMode,
        startingMode: options.startingMode,
        messageQueue,
        api,
        // Mutating/exec workspace tools are never pre-approved: bypass/yolo still auto-approves
        // them through the SDK and permission handler, other modes ask the user first.
        allowedTools: happyServer.toolNames
            .filter(toolName => !isWorkspaceMutatingTool(toolName) && !isMemoryWrite(toolName) && toolName !== 'memory_distill')
            .map(toolName => `mcp__happy__${toolName}`),
        onModeChange: (newMode) => {
            currentRunMode = newMode;
            remoteScanner.setPaused?.(newMode !== 'remote');
            session.sendSessionEvent({ type: 'switch', mode: newMode });
            session.updateAgentState((currentState) => ({
                ...currentState,
                controlledByUser: newMode === 'local' && !currentSession?.nativeComputer
            }));
        },
        onSessionReady: (sessionInstance) => {
            // Store reference for hook server callback
            currentSession = sessionInstance;
            sessionInstance.migratedSessionId = sharedRuntime?.clusterManaged && sharedRuntime.resume
                ? initialResumeClaudeId ?? session.getMetadata()?.claudeSessionId ?? undefined
                : authoritativeMigrationClaudeSessionId;
            sessionInstance.readOwnerSpecialistRoster = readOwnerSpecialistRoster;
            const localRosterHookUrl = hookServer.localRosterHookUrl;
            if (readOwnerSpecialistRoster && localRosterHookUrl) {
                sessionInstance.createLocalRosterHookSettings = () => {
                    localRosterNotice = createSpecialistRosterNotice(readOwnerSpecialistRoster);
                    return generateHookSettingsFile(hookServer.port, { localRosterHookUrl });
                };
            }
            if (isConfidentialSession) {
                if (sessionInstance.sessionId) recordClaudeConfidentialMarker(false, sessionInstance.sessionId);
                sessionInstance.addSessionFoundCallback((sid) => recordClaudeConfidentialMarker(false, sid));
            }
            sessionInstance.onMcpStartupReady = (servers) => {
                const configuredServers = marketplaceBundle?.mcpServers ?? [];
                if (configuredServers.length === 0) {
                    saveClaudeLkgAfterReady();
                    return;
                }
                const statusByName = new Map<string, string>();
                for (const srv of servers) {
                    statusByName.set(srv.name.toLowerCase(), srv.status.toLowerCase());
                }
                const allReady = configuredServers.every((srv) => {
                    const st = statusByName.get((srv.serverName ?? '').toLowerCase())
                        ?? statusByName.get((srv.itemId ?? '').toLowerCase());
                    return typeof st === 'string' && st !== 'failed' && st !== 'error' && st !== 'pending';
                });
                if (allReady) saveClaudeLkgAfterReady();
            };
            sessionInstance.prepareGoalMessage = (input, commands) => {
                const meta = session.getMetadata();
                return prepareClaudeAutomaticGoal(input, {
                    commands,
                    policy: automaticGoals,
                    missionId: meta?.missionGated === true ? meta?.missionId : undefined,
                    available: async () => !pendingClaudeGoalAction && await claudeGoalAvailable(getProjectPath(workingDirectory), sessionInstance.nativeUnwritten ? null : sessionInstance.sessionId),
                    onCommand: recordAppPrompt,
                });
            };
            sessionInstance.getNativeMode = currentEnhancedMode;
            sessionInstance.onNativeTranscriptEvent = updateClaudeGoalState;
            sessionInstance.getRefreshSettings = () => {
                const saved = session.getMetadata();
                const effectiveModel = saved?.modelMode === null
                    ? undefined
                    : (typeof saved?.modelMode === 'string' && saved.modelMode.trim() && saved.modelMode.trim() !== 'default'
                        ? saved.modelMode.trim()
                        : currentModel);
                const effectiveEffort = saved?.effortLevel === null
                    ? undefined
                    : (typeof saved?.effortLevel === 'string' && saved.effortLevel.trim()
                        ? saved.effortLevel.trim()
                        : currentEffort);
                const effectivePermission = !permissionPickedByMessage && typeof saved?.permissionMode === 'string' && saved.permissionMode.trim()
                    ? saved.permissionMode.trim()
                    : currentPermissionMode;
                const effectiveFastMode = typeof saved?.fastMode === 'boolean'
                    ? saved.fastMode
                    : (saved?.fastMode === null ? undefined : currentFastMode);
                return {
                    model: effectiveModel,
                    effort: effectiveEffort,
                    permissionMode: effectivePermission,
                    ...(effectiveFastMode !== undefined ? { fastMode: effectiveFastMode } : {}),
                };
            };
            sessionInstance.handoff = handoffPort;
            let missionTurnStartedAt = 0;
            let missionTurnTokens = 0;
            sessionInstance.reliability = reliability;
            sessionInstance.onTurnStarted = (promptText) => {
                reliability.begin(promptText);
                specialistGuard?.onTurnStarted(promptText);
                hadUserInteraction = true;
                missionTurnStartedAt = Date.now();
                missionTurnTokens = 0;
                failures?.observeTurnPrompt(promptText);
                agentMail.observeTurnPrompt(promptText);
                unreportedTurnGuard?.observeTurnPrompt(promptText);
            };
            sessionInstance.onTurnFailure = async (detail, fatal) => {
                if (ownershipLost || refreshHandoff) return;
                void liveMissionRuntime?.onTurnError(detail);
                void dynamicMission?.onTurnError(detail);
                if (detail === reliability.failureReason || (fatal && !reliability.visible)) await specialistGuard?.onTurnFailed(detail, { fatal: false });
                await failures?.onFailure(detail, fatal);
            };
            sessionInstance.onTurnCompleted = (lastAssistantText) => {
                if (hasCurrentReply(lastAssistantText)) void unreportedTurnGuard?.onTurnCompleted(lastAssistantText);
                void syncSessionClaudeCredentials().catch(() => {});
                const wallMs = missionTurnStartedAt > 0 ? Math.max(0, Date.now() - missionTurnStartedAt) : 0;
                if (liveMissionRuntime) {
                    void liveMissionRuntime.onTurnCompleted({
                        lastAssistantText,
                        deltaTokens: missionTurnTokens,
                        deltaActiveWallMs: wallMs,
                    });
                } else if (dynamicMission?.isMissionGateActiveForCurrentTurn()) {
                    void dynamicMission.onTurnCompleted({
                        lastAssistantText,
                        deltaTokens: missionTurnTokens,
                        deltaActiveWallMs: wallMs,
                    });
                }
            };
            sessionInstance.onTurnUsage = (usage) => {
                meter.add(usage);
                missionTurnTokens += Math.max(0, (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0));
            };
            sessionInstance.onTurnTotal = (total) => meter.reconcile(total);
        },
        onAbort: resetCurrentModeDefaults,
        mcpServers: {
            ...(effectiveIsolatedSharedAccount ? {} : computerUse.mcpServers),
            ...ownerMarketplaceMcpServers,
            ...(sharedPolicyRuntime?.mcpServers ?? {}),
            'happy': {
                type: 'http' as const,
                url: happyServer.url,
                headers: {
                    Authorization: `Bearer ${happyServer.authToken}`,
                },
            }
        },
        session,
        claudeEnvVars: sharedPolicyRuntime
            ? { ...options.claudeEnvVars, ...sharedPolicyRuntime.env }
            : (Object.keys(ownerMarketplaceEnv).length > 0 ? { ...options.claudeEnvVars, ...ownerMarketplaceEnv } : options.claudeEnvVars),
        claudeArgs: options.claudeArgs,
        sandboxConfig,
        hookSettingsPath,
        jsRuntime: options.jsRuntime,
        marketplaceCatalogPrompt: ownerMarketplaceCatalogPrompt,
        checkMarketplaceDelta: async (deltaOpts) => {
            const blocks: string[] = [];
            const boundLanNotice = boundLanWorkspaceTracker.consumeTurnNotice(
                session.getMetadata()?.boundLanWorkspace,
                deltaOpts,
            );
            const [catalogDelta, peerAwarenessNotice] = await Promise.all([
                marketplaceFreshness
                    ? marketplaceFreshness.checkForTurnDelta(deltaOpts)
                    : Promise.resolve(null),
                peerSessionTracker.consumeTurnNotice({
                    allowPromptNotice: deltaOpts?.allowPromptNotice,
                    isRoutineTurn: deltaOpts?.isRoutineTurn === true,
                    enabled: currentPeerAwareness,
                    metadata: session.getMetadata(),
                    isGroupBot: marketplaceBundle?.groupSafeOnly === true,
                    excludedSessionIds: currentPeerExcludedSessionIds,
                }),
            ]);
            if (catalogDelta) blocks.push(catalogDelta);
            if (boundLanNotice) blocks.push(boundLanNotice);
            if (peerAwarenessNotice) blocks.push(peerAwarenessNotice);
            return blocks.length > 0 ? blocks.join('\n\n') : null;
        },
        resolveStartupPeerPrompt: () => peerSessionTracker.consumeStartupNotice({
            allowPromptNotice: true,
            isRoutineTurn: false,
            enabled: currentPeerAwareness,
            metadata: session.getMetadata(),
            isGroupBot: marketplaceBundle?.groupSafeOnly === true,
            excludedSessionIds: currentPeerExcludedSessionIds,
        }),
        isSharedAccount: effectiveIsolatedSharedAccount,
        missionRuntime: liveMissionRuntime,
        dynamicMission,
        onRefreshHandoff: () => { refreshHandoff = true; },
    }).catch(async error => {
        if (!ownershipLost && !refreshHandoff) await failures?.onFailure('Claude worker crashed', true);
        throw error;
    });
    if (exitCode && !ownershipLost && !refreshHandoff) await failures?.onFailure('Claude exited unexpectedly', true);

    // Cleanup session resources (intervals, callbacks) - prevents memory leak
    // Note: currentSession is set by onSessionReady callback during loop()
    (currentSession as Session | null)?.cleanup();

    // Archive freshly created unstarted empty sessions on exit so they never
    // remain as offline ghost "New chat" rows in the active sidebar, and clear
    // any orphaned queued refresh or claudeNativeActive flag.
    const exitMeta = session.getMetadata();
    const exitArchiveEmpty = shouldArchiveEmptySessionOnExit(exitMeta, {
        reconnected: Boolean(reconnectSessionId),
        refreshHandoff,
        ownershipLost,
        hadUserInteraction,
        nativeUnwritten: (currentSession as Session | null)?.nativeUnwritten === true,
    });
    const exitClearRefresh = shouldClearPendingRefreshOnExit(exitMeta, {
        refreshHandoff,
        archiveRequested: exitArchiveEmpty,
        ownershipLost,
    });
    const exitClearNative = !refreshHandoff && !ownershipLost && exitMeta?.claudeNativeActive === true;
    if (exitArchiveEmpty || exitClearRefresh || exitClearNative) {
        await session.updateMetadata((currentMetadata) => {
            const shouldClearNow = shouldClearPendingRefreshOnExit(currentMetadata, {
                refreshHandoff,
                archiveRequested: exitArchiveEmpty,
                ownershipLost,
            });
            const base = shouldClearNow
                ? clearStaleRefreshMetadata(currentMetadata, { clearPendingHandoff: exitArchiveEmpty })
                : currentMetadata;
            return {
                ...base,
                ...(exitClearNative && currentMetadata.claudeNativeActive === true ? { claudeNativeActive: false } : {}),
                ...(exitArchiveEmpty ? {
                    lifecycleState: 'archived' as const,
                    lifecycleStateSince: Date.now(),
                    archivedBy: 'cli' as const,
                    archiveReason: 'Empty session exited',
                } : {}),
            };
        });
    }

    // Send session death message
    session.sendSessionDeath();

    // Wait for socket to flush
    logger.debug('Waiting for socket to flush...');
    await session.flush();

    // Close session
    logger.debug('Closing session...');
    await session.close();
    if (exitArchiveEmpty) {
        clearLastKnownGoodMcpSnapshot(session.sessionId);
    }

    // Flush any OAuth refresh performed during the final turn before exiting.
    await Promise.race([syncSessionClaudeCredentials(), new Promise((r) => setTimeout(r, 800))]);

    // Stop Happy MCP server
    happyServer.stop();
    await ownerBlindMcpProxy?.stop();
    await ownerDirectSqlBridge?.stop();
    await sharedPolicyRuntime?.stop();
    agentMail.stop();
    stopWatchingConfiguration();
    logger.debug('Stopped Happy MCP server');

    // Stop Hook server and cleanup settings file
    hookServer.stop();
    cleanupHookSettingsFile(hookSettingsPath);
    finalizeClaudeConfidentialTranscripts(refreshHandoff);
    logger.debug('Stopped Hook server and cleaned up settings file');

    // Exit with the code from Claude
    process.exit(exitCode);
}
