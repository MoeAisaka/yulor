import { t } from '@/text';
import { translateLmcServerMessage } from '@/utils/lmc/serverErrorText';
/**
 * Session operations for remote procedure calls
 * Provides strictly typed functions for all session-related RPC operations
 */

import { apiSocket } from './apiSocket';
import { sync } from './sync';
import { storage } from './storage';
import { isMachineOnline } from '@/utils/machineUtils';
import type { AgentQuestionAnswer, MachineMetadata, Metadata, SessionAgentModesPatch } from './storageTypes';
import { markAgentModePushPending, clearAgentModePushPending, type AgentModeField } from './agentModesPending';
import {
    isRigMetadata,
    rigCanAbort,
    rigCanReadFiles,
    rigCanSearchFiles,
    rigCanUseShell,
    rigCanWriteFiles,
    rigHasRpcMethod,
} from './rig';
import type { HappyAgentSpawnTarget } from './happyAgentSpawn';

export type { SessionAgentModesPatch };

// Strict type definitions for all operations

// Permission operation types
interface SessionPermissionRequest {
    id: string;
    approved: boolean;
    reason?: string;
    mode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan';
    allowTools?: string[];
    updatedInput?: Record<string, unknown>;
    decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort';
}

/**
 * Reply to an agent-to-user communication. Separate from the permission channel
 * on purpose: nothing here approves or denies an action, it carries information
 * the agent asked for. `kind` mirrors the request so the agent can route the
 * reply once other kinds of communication exist.
 */
interface SessionCommunicationReply {
    id: string;
    kind: string;
    status: 'answered' | 'cancelled';
    answers?: Record<string, AgentQuestionAnswer>;
}

// Mode change operation types
interface SessionModeChangeRequest {
    to: 'remote' | 'local';
}

interface SessionGoalActionRequest {
    action: 'clear' | 'stop' | 'edit';
    objective?: string;
}

// Bash operation types
interface SessionBashRequest {
    command: string;
    cwd?: string;
    timeout?: number;
}

interface SessionBashResponse {
    truncated?: boolean;
    success: boolean;
    stdout: string;
    stderr: string;
    exitCode: number;
    error?: string;
}

// Read file operation types
interface SessionReadFileRequest {
    path: string;
}

interface SessionReadFileResponse {
    success: boolean;
    content?: string; // base64 encoded
    error?: string;
}

// Write file operation types
interface SessionWriteFileRequest {
    path: string;
    content: string; // base64 encoded
    expectedHash?: string | null;
}

interface SessionWriteFileResponse {
    success: boolean;
    hash?: string;
    error?: string;
}

// List directory operation types
interface SessionListDirectoryRequest {
    path: string;
}

interface DirectoryEntry {
    name: string;
    type: 'file' | 'directory' | 'other';
    size?: number;
    modified?: number;
}

interface SessionListDirectoryResponse {
    success: boolean;
    entries?: DirectoryEntry[];
    error?: string;
}

// Directory tree operation types
interface SessionGetDirectoryTreeRequest {
    path: string;
    maxDepth: number;
}

interface TreeNode {
    name: string;
    path: string;
    type: 'file' | 'directory';
    size?: number;
    modified?: number;
    children?: TreeNode[];
}

interface SessionGetDirectoryTreeResponse {
    success: boolean;
    tree?: TreeNode;
    error?: string;
}

// Ripgrep operation types
interface SessionRipgrepRequest {
    args: string[];
    cwd?: string;
}

interface SessionRipgrepResponse {
    success: boolean;
    exitCode?: number;
    stdout?: string;
    stderr?: string;
    error?: string;
}

// Kill session operation types
interface SessionKillRequest {
    // No parameters needed
}

interface SessionKillResponse {
    success: boolean;
    message: string;
}

// Response types for spawn session
export type SpawnSessionResult =
    | { type: 'success'; sessionId: string }
    | { type: 'pending'; clientRequestId: string; retryAfterMs?: number }
    | { type: 'requestToApproveDirectoryCreation'; directory: string }
    | {
        type: 'error';
        errorMessage: string;
        errorCode?: string;
        rawErrorMessage?: string;
        concurrency?: { scope?: 'account' | 'owner' | 'machine'; current?: number; limit?: number };
    };

// Options for spawning a session
export interface SpawnSessionOptions {
    machineId: string;
    directory: string;
    approvedNewDirectoryCreation?: boolean;
    token?: string;
    agent?: 'codex' | 'claude' | 'gemini' | 'openclaw' | 'agy' | 'rig';
    permissionMode?: string;
    modelMode?: string;
    effortLevel?: string;
    fastMode?: boolean;
    /** Stable idempotency key required by Rig's machine RPC. */
    clientRequestId?: string;
    /** Start the session bound as this hub's worker, with this title (【duty】name). */
    hubSessionId?: string;
    title?: string;
    /** Rig-native provider/model selection. */
    providerId?: string;
    modelId?: string;
    effort?: string;
    /** Catalog destination for Happy Agent's native project/workspace spawn. */
    happyAgentTarget?: HappyAgentSpawnTarget;
    /**
     * If set, the daemon spawns the agent with `--resume <id>` so the new
     * LMC session attaches to a pre-existing on-disk Claude conversation
     * file. Used by the session fork / duplicate flow.
     */
    resumeClaudeSessionId?: string;
    /**
     * If set, the daemon spawns Codex with `--resume <id>` so the new Happy
     * session attaches to an app-server thread created by fork / duplicate.
     */
    resumeCodexThreadId?: string;
    /**
     * If set, the daemon spawns Antigravity (`agy`) with `--resume <id>` so the new
     * Yulor session attaches to a natively forked ACP conversation (`session/fork`).
     */
    resumeAgyConversationId?: string;
    /** LMC session id this fork was branched from (lineage). */
    parentSessionId?: string;
    /** Happy message id used as the rewind point (only set for "duplicate"). */
    forkedFromMessageId?: string;
    /** Marks the spawned session as a hidden side chat of `parentSessionId`. */
    isSideChat?: boolean;
}

// Options for forking a Claude session on a machine
export interface ClaudeForkSessionOptions {
    machineId: string;
    /** Working directory of the source session — used to derive the Claude project dir. */
    directory: string;
    /** Source Claude session UUID (Session.metadata.claudeSessionId on the parent). */
    claudeSessionId: string;
}

export type ClaudeForkSessionResult =
    | { type: 'success'; newClaudeSessionId: string }
    | { type: 'error'; errorMessage: string };

export interface ClaudeRewindPoint {
    uuid: string;
    text: string;
    timestamp: number;
}

export type ClaudeListRewindPointsResult =
    | { type: 'success'; points: ClaudeRewindPoint[] }
    | { type: 'error'; errorMessage: string };

export interface CodexForkThreadOptions {
    machineId: string;
    /** Working directory of the source session, passed to Codex thread/fork. */
    directory: string;
    /** Source Codex app-server thread id (Session.metadata.codexThreadId). */
    codexThreadId: string;
}

export type CodexForkThreadResult =
    | { type: 'success'; newCodexThreadId: string }
    | { type: 'error'; errorMessage: string };

export interface CodexRewindPoint {
    itemId: string;
    text: string;
    timestamp: number;
}

export type CodexListRewindPointsResult =
    | { type: 'success'; points: CodexRewindPoint[] }
    | { type: 'error'; errorMessage: string };

export interface AgyForkSessionOptions {
    machineId: string;
    /** Working directory of the source session, passed to ACP session/fork. */
    directory: string;
    /** Source Antigravity conversation ID (Session.metadata.agyConversationId). */
    agyConversationId: string;
    /** Optional agy 1.5.28+ per-turn cut point (`step-N`) from agyListRewindPoints. */
    cutAfterMessageId?: string;
}

export interface AgyRewindPoint {
    messageId: string;
    text: string;
    timestamp: number;
}

export type AgyListRewindPointsResult =
    | { type: 'success'; points: AgyRewindPoint[] }
    | { type: 'error'; errorMessage: string };

export type AgyForkSessionResult =
    | { type: 'success'; newAgyConversationId: string }
    | { type: 'error'; errorMessage: string };

export interface AgyConversationsRequest {
    action: 'list' | 'compact' | 'clean';
    limit?: number;
    sort?: 'size' | 'age';
    dryRun?: boolean;
    deleteBackups?: boolean;
    olderThan?: string;
    keepRecent?: number;
    minSize?: string;
    ids?: string[];
}

export interface AgyConversationListItem {
    id: string;
    sizeText: string;
    sizeBytes: number | null;
    modifiedAt: string;
    status: string;
    title: string;
}

export interface AgyConversationMatchedItem {
    id: string;
    sizeText: string;
    sizeBytes: number | null;
    modifiedAt: string;
    role?: string;
    title: string;
}

export interface AgyBackupStats {
    count: number;
    totalBytes: number;
    totalSizeText: string;
}

export type AgyConversationsResponse =
    | {
        type: 'success';
        action: 'list';
        supported: true;
        totalCount: number;
        totalSizeText: string;
        totalBytes: number | null;
        backupStats: AgyBackupStats;
        items: AgyConversationListItem[];
    }
    | {
        type: 'success';
        action: 'compact' | 'clean';
        supported: true;
        dryRun: boolean;
        deleteBackups?: boolean;
        matchedCount: number;
        matchedSizeText: string | null;
        matchedBytes: number | null;
        skippedRecentCount: number;
        items: AgyConversationMatchedItem[];
        summaryLines: string[];
        backupStats: AgyBackupStats;
    }
    | { type: 'unsupported'; message: string }
    | { type: 'error'; errorMessage: string };

export interface ResumeSessionOptions {
    machineId: string;
    sessionId: string;
}

// Exported session operation functions

/**
 * Spawn a new remote session on a specific machine
 */
export async function machineSpawnNewSession(options: SpawnSessionOptions): Promise<SpawnSessionResult> {

    const { machineId, directory, approvedNewDirectoryCreation = false, token, agent, permissionMode, modelMode, effortLevel, fastMode, clientRequestId, providerId, modelId, effort, happyAgentTarget, resumeClaudeSessionId, resumeCodexThreadId, resumeAgyConversationId, parentSessionId, forkedFromMessageId, isSideChat, hubSessionId, title } = options;

    try {
        if (agent === 'rig' && !clientRequestId) {
            throw new Error('Rig session creation requires a client request ID');
        }
        if (happyAgentTarget && agent !== 'rig') {
            throw new Error('Happy Agent catalog targets require the Happy Agent harness');
        }
        type DirectorySpawnRequest = {
            type: 'spawn-in-directory'
            directory: string
            approvedNewDirectoryCreation?: boolean,
            token?: string,
            agent?: 'codex' | 'claude' | 'gemini' | 'openclaw' | 'agy' | 'rig',
            permissionMode?: string,
            modelMode?: string,
            effortLevel?: string,
            fastMode?: boolean,
            clientRequestId?: string,
            providerId?: string,
            modelId?: string,
            effort?: string,
            resumeClaudeSessionId?: string,
            resumeCodexThreadId?: string,
            resumeAgyConversationId?: string,
            parentSessionId?: string,
            forkedFromMessageId?: string,
            isSideChat?: boolean,
            hubSessionId?: string,
            title?: string,
        };
        type HappyAgentSpawnRequest = {
            type: 'happy-agent-spawn';
            clientRequestId: string;
            target: HappyAgentSpawnTarget;
            agentConfiguration: {
                type: 'happy-agent';
                permissionMode?: string;
                providerId?: string;
                modelId?: string;
                effort?: string;
            };
        };
        type SpawnRequest = DirectorySpawnRequest | HappyAgentSpawnRequest;
        const request: SpawnRequest = agent === 'rig' && happyAgentTarget
            ? {
                type: 'happy-agent-spawn',
                clientRequestId: clientRequestId!,
                target: happyAgentTarget,
                agentConfiguration: {
                    type: 'happy-agent',
                    ...(permissionMode ? { permissionMode } : {}),
                    ...(providerId ? { providerId } : {}),
                    ...(modelId ? { modelId } : {}),
                    ...((effort ?? effortLevel) ? { effort: effort ?? effortLevel } : {}),
                },
            }
            : agent === 'rig'
            ? {
                type: 'spawn-in-directory',
                agent: 'rig',
                directory,
                approvedNewDirectoryCreation,
                ...(clientRequestId ? { clientRequestId } : {}),
                ...(permissionMode ? { permissionMode } : {}),
                ...(providerId ? { providerId } : {}),
                ...(modelId ? { modelId } : {}),
                ...((effort ?? effortLevel) ? { effort: effort ?? effortLevel } : {}),
            }
            : { type: 'spawn-in-directory', directory, approvedNewDirectoryCreation, token, agent, permissionMode, modelMode, effortLevel, ...(fastMode !== undefined ? { fastMode } : {}), resumeClaudeSessionId, resumeCodexThreadId, resumeAgyConversationId, parentSessionId, forkedFromMessageId, isSideChat, hubSessionId, title };
        const result = await apiSocket.machineRPC<unknown, SpawnRequest>(
            machineId,
            'spawn-happy-session',
            request,
        );
        // RpcHandlerManager encrypts thrown errors as { error }, even though the
        // transport ACK is successful. Casting that to SpawnSessionResult made
        // both creation screens silently skip every switch branch on timeout.
        if (result && typeof result === 'object') {
            const response = result as Record<string, unknown>;
            if (typeof response.error === 'string') {
                return { type: 'error', errorMessage: response.error };
            }
            if (response.type === 'success' && typeof response.sessionId === 'string' && response.sessionId) {
                return { type: 'success', sessionId: response.sessionId };
            }
            if (response.type === 'error' && typeof response.errorMessage === 'string') {
                return { type: 'error', errorMessage: response.errorMessage };
            }
            if (response.type === 'requestToApproveDirectoryCreation' && typeof response.directory === 'string') {
                return { type: 'requestToApproveDirectoryCreation', directory: response.directory };
            }
            if (response.type === 'pending' && typeof response.clientRequestId === 'string'
                && (response.retryAfterMs === undefined || (typeof response.retryAfterMs === 'number' && Number.isFinite(response.retryAfterMs)))) {
                return { type: 'pending', clientRequestId: response.clientRequestId, ...(typeof response.retryAfterMs === 'number' ? { retryAfterMs: response.retryAfterMs } : {}) };
            }
        }
        return { type: 'error', errorMessage: 'The computer returned an invalid session creation response' };
    } catch (error) {
        // Handle RPC errors
        return {
            type: 'error',
            errorMessage: error instanceof Error ? error.message : 'Failed to spawn session'
        };
    }
}

/**
 * Copy the source session's Claude JSONL on the daemon machine and return
 * the new Claude session UUID. Caller then spawns a fresh LMC session
 * with `resumeClaudeSessionId` set to that UUID to attach a new Happy
 * session row to the copied conversation.
 */
export async function claudeForkSession(options: ClaudeForkSessionOptions): Promise<ClaudeForkSessionResult> {
    const { machineId, directory, claudeSessionId } = options;
    try {
        const result = await apiSocket.machineRPC<ClaudeForkSessionResult, {
            directory: string;
            claudeSessionId: string;
        }>(
            machineId,
            'claude-fork-session',
            { directory, claudeSessionId },
        );
        return result;
    } catch (error) {
        return {
            type: 'error',
            errorMessage: error instanceof Error ? error.message : 'Failed to fork session',
        };
    }
}

/**
 * Read the on-disk Claude JSONL on the daemon machine and return user-text
 * messages with their underlying claudeUuid + timestamp. Disk is the
 * source of truth for the rewind picker — server-side envelopes miss
 * claudeUuid for any user message that travelled via the legacy
 * `sentFrom: 'web'` path.
 */
export async function claudeListRewindPoints(
    options: ClaudeForkSessionOptions,
): Promise<ClaudeListRewindPointsResult> {
    const { machineId, directory, claudeSessionId } = options;
    try {
        const result = await apiSocket.machineRPC<ClaudeListRewindPointsResult, {
            directory: string;
            claudeSessionId: string;
        }>(
            machineId,
            'claude-list-rewind-points',
            { directory, claudeSessionId },
        );
        return result;
    } catch (error) {
        return {
            type: 'error',
            errorMessage: error instanceof Error ? error.message : 'Failed to list rewind points',
        };
    }
}

/**
 * Same as claudeForkSession, but truncates the copied JSONL right after the
 * line with `cutAfterUuid` (keeping the chosen message as the last entry,
 * dropping every line after — including the agent's response). Use this
 * for "rewind to message N and try again" flows. Daemon hard-fails if the
 * UUID isn't present in the source — never silently produces a
 * non-truncated copy.
 */
export async function claudeDuplicateSession(
    options: ClaudeForkSessionOptions & { cutAfterUuid: string },
): Promise<ClaudeForkSessionResult> {
    const { machineId, directory, claudeSessionId, cutAfterUuid } = options;
    try {
        const result = await apiSocket.machineRPC<ClaudeForkSessionResult, {
            directory: string;
            claudeSessionId: string;
            cutAfterUuid: string;
        }>(
            machineId,
            'claude-duplicate-session',
            { directory, claudeSessionId, cutAfterUuid },
        );
        return result;
    } catch (error) {
        return {
            type: 'error',
            errorMessage: error instanceof Error ? error.message : 'Failed to duplicate session',
        };
    }
}

export async function codexForkThread(options: CodexForkThreadOptions): Promise<CodexForkThreadResult> {
    const { machineId, directory, codexThreadId } = options;
    try {
        const result = await apiSocket.machineRPC<CodexForkThreadResult, {
            directory: string;
            codexThreadId: string;
        }>(
            machineId,
            'codex-fork-thread',
            { directory, codexThreadId },
        );
        return result;
    } catch (error) {
        return {
            type: 'error',
            errorMessage: error instanceof Error ? error.message : 'Failed to fork Codex thread',
        };
    }
}

export async function codexDuplicateThread(
    options: CodexForkThreadOptions & { cutAfterItemId: string },
): Promise<CodexForkThreadResult> {
    const { machineId, directory, codexThreadId, cutAfterItemId } = options;
    try {
        const result = await apiSocket.machineRPC<CodexForkThreadResult, {
            directory: string;
            codexThreadId: string;
            cutAfterItemId: string;
        }>(
            machineId,
            'codex-duplicate-thread',
            { directory, codexThreadId, cutAfterItemId },
        );
        return result;
    } catch (error) {
        return {
            type: 'error',
            errorMessage: error instanceof Error ? error.message : 'Failed to duplicate Codex thread',
        };
    }
}

export async function codexListRewindPoints(
    options: CodexForkThreadOptions,
): Promise<CodexListRewindPointsResult> {
    const { machineId, directory, codexThreadId } = options;
    try {
        const result = await apiSocket.machineRPC<CodexListRewindPointsResult, {
            directory: string;
            codexThreadId: string;
        }>(
            machineId,
            'codex-list-rewind-points',
            { directory, codexThreadId },
        );
        return result;
    } catch (error) {
        return {
            type: 'error',
            errorMessage: error instanceof Error ? error.message : 'Failed to list Codex rewind points',
        };
    }
}

export async function agyListRewindPoints(
    options: Omit<AgyForkSessionOptions, 'cutAfterMessageId'>,
): Promise<AgyListRewindPointsResult> {
    const { machineId, directory, agyConversationId } = options;
    try {
        const result = await apiSocket.machineRPC<AgyListRewindPointsResult | { error?: string }, {
            directory: string;
            agyConversationId: string;
        }>(
            machineId,
            'agy-list-rewind-points',
            { directory, agyConversationId },
        );
        if (result && typeof result === 'object' && 'error' in result && typeof result.error === 'string') {
            return { type: 'error', errorMessage: result.error };
        }
        return result as AgyListRewindPointsResult;
    } catch (error) {
        return {
            type: 'error',
            errorMessage: error instanceof Error ? error.message : 'Failed to list Antigravity rewind points',
        };
    }
}

export async function agyForkSession(options: AgyForkSessionOptions): Promise<AgyForkSessionResult> {
    const { machineId, directory, agyConversationId, cutAfterMessageId } = options;
    try {
        const result = await apiSocket.machineRPC<AgyForkSessionResult | { error?: string }, {
            directory: string;
            agyConversationId: string;
            cutAfterMessageId?: string;
        }>(
            machineId,
            'agy-fork-session',
            { directory, agyConversationId, ...(cutAfterMessageId ? { cutAfterMessageId } : {}) },
        );
        if (result && typeof result === 'object' && 'error' in result && typeof result.error === 'string') {
            return { type: 'error', errorMessage: result.error };
        }
        return result as AgyForkSessionResult;
    } catch (error) {
        return {
            type: 'error',
            errorMessage: error instanceof Error ? error.message : 'Failed to fork Antigravity conversation',
        };
    }
}

export async function machineAgyConversations(
    machineId: string,
    request: AgyConversationsRequest,
): Promise<AgyConversationsResponse> {
    try {
        const result = await apiSocket.machineRPC<AgyConversationsResponse | { error?: string }, AgyConversationsRequest>(
            machineId,
            'agy-conversations',
            request,
        );
        if (result && typeof result === 'object' && 'error' in result && typeof result.error === 'string') {
            return { type: 'error', errorMessage: result.error };
        }
        return result as AgyConversationsResponse;
    } catch (error) {
        return {
            type: 'error',
            errorMessage: error instanceof Error ? error.message : 'Failed to manage Antigravity conversations',
        };
    }
}

export async function sharedRuntimeListRewindPoints(
    sessionId: string,
): Promise<
    | { type: 'success'; kind: 'claude' | 'codex' | 'agy'; points: Array<{ id?: string; uuid?: string; itemId?: string; messageId?: string; text: string; timestamp: number }> }
    | { type: 'error'; errorMessage: string }
> {
    try {
        const response = await apiSocket.request(
            `/v1/lmc/runtime/${encodeURIComponent(sessionId)}/rewind-points`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: '{}',
                signal: AbortSignal.timeout(45_000),
            },
        );
        const result = await response.json().catch(() => ({})) as Record<string, unknown>;
        if (!response.ok || result?.type !== 'success' || !Array.isArray(result?.points)) {
            const rawError = typeof result?.error === 'string'
                ? result.error
                : (typeof result?.errorMessage === 'string' ? result.errorMessage : undefined);
            const code = typeof result?.code === 'string' ? result.code : undefined;
            return {
                type: 'error',
                errorMessage: translateLmcServerMessage(rawError, code) || 'Failed to list rewind points',
            };
        }
        const kind = result.kind === 'codex' || result.kind === 'agy' ? result.kind : 'claude';
        return {
            type: 'success',
            kind,
            points: result.points as Array<{ id?: string; uuid?: string; itemId?: string; messageId?: string; text: string; timestamp: number }>,
        };
    } catch (error) {
        return {
            type: 'error',
            errorMessage: error instanceof Error ? error.message : 'Failed to list rewind points',
        };
    }
}

export async function machineResumeSession(options: ResumeSessionOptions & { model?: string; effort?: string; permissionMode?: string; fastMode?: boolean }): Promise<SpawnSessionResult> {
    const { machineId, sessionId, model, effort, permissionMode, fastMode } = options;

    try {
        if (storage.getState().sessions[sessionId]?.metadata?.sharedDevice || storage.getState().sessions[sessionId]?.shared) {
            const response = await apiSocket.request(`/v1/lmc/runtime/${encodeURIComponent(sessionId)}/resume`, { method: 'POST', signal: AbortSignal.timeout(120000) });
            const result = await response.json();
            if (!response.ok) {
                throw Object.assign(
                    new Error(translateLmcServerMessage(result.error, result.code) || t('lmc.sharing.sharedDeviceResumeFailed')),
                    {
                        code: typeof result.code === 'string' ? result.code : undefined,
                        rawError: typeof result.error === 'string' ? result.error : undefined,
                        concurrency: result.concurrency && typeof result.concurrency === 'object' ? result.concurrency : undefined,
                    },
                );
            }
            return result;
        }
        const isCodex = storage.getState().sessions[sessionId]?.metadata?.flavor === 'codex';
        const result = await apiSocket.machineRPC<SpawnSessionResult, {
            sessionId: string;
            model?: string;
            effort?: string;
            permissionMode?: string;
            codexServiceTier?: 'fast' | 'default';
        }>(
            machineId,
            'resume-happy-session',
            {
                sessionId,
                model,
                ...(effort ? { effort } : {}),
                permissionMode,
                ...(isCodex && typeof fastMode === 'boolean' ? { codexServiceTier: fastMode ? 'fast' : 'default' } : {}),
            },
        );
        return result;
    } catch (error) {
        const errorCode = (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string')
            ? (error as { code: string }).code
            : undefined;
        const rawErrorMessage = (error && typeof error === 'object' && 'rawError' in error && typeof (error as { rawError?: unknown }).rawError === 'string')
            ? (error as { rawError: string }).rawError
            : undefined;
        const concurrency = (error && typeof error === 'object' && 'concurrency' in error && (error as { concurrency?: unknown }).concurrency && typeof (error as { concurrency?: unknown }).concurrency === 'object')
            ? (error as { concurrency: { scope?: 'account' | 'owner' | 'machine'; current?: number; limit?: number } }).concurrency
            : undefined;
        return {
            type: 'error',
            errorMessage: error instanceof Error ? error.message : 'Failed to resume session',
            ...(errorCode ? { errorCode } : {}),
            ...(rawErrorMessage ? { rawErrorMessage } : {}),
            ...(concurrency ? { concurrency } : {}),
        };
    }
}

/**
 * Permanently remove a machine from the server. Sessions spawned by the
 * machine are preserved; only the Machine row and its AccessKeys are deleted.
 */
export async function machineDelete(machineId: string): Promise<{ success: boolean; message?: string }> {
    try {
        const response = await apiSocket.request(`/v1/machines/${machineId}`, {
            method: 'DELETE'
        });
        if (response.ok) {
            return { success: true };
        }
        const error = await response.text();
        return { success: false, message: error || 'Failed to delete machine' };
    } catch (error) {
        return {
            success: false,
            message: error instanceof Error ? error.message : 'Unknown error'
        };
    }
}

/**
 * Ask the daemon that started a session to stop it, by SIGTERM to the process
 * it is tracking.
 *
 * This is the only stop that reaches a session which has only just been
 * spawned. `sessionKill` talks to the session's own RPC handler, which does not
 * exist until that process is up and has registered it, and it needs the
 * session's encryption key, which arrives with the sessions list — so for the
 * first seconds of a session's life it fails on both counts. The daemon's
 * socket, by contrast, is the one we just spawned through.
 */
export async function machineStopSession(
    machineId: string,
    sessionId: string,
): Promise<{ success: boolean; message?: string }> {
    try {
        const result = await apiSocket.machineRPC<{ message: string }, { sessionId: string }>(
            machineId,
            'stop-session',
            { sessionId },
        );
        return { success: true, message: result?.message };
    } catch (error) {
        return {
            success: false,
            message: error instanceof Error ? error.message : 'Failed to stop session',
        };
    }
}

/**
 * Stop the daemon on a specific machine
 */
export async function machineStopDaemon(machineId: string): Promise<{ message: string }> {
    const result = await apiSocket.machineRPC<{ message: string }, {}>(
        machineId,
        'stop-daemon',
        {}
    );
    return result;
}

export type MachineSetDefaultWorkspaceDirResult =
    | { ok: true; path: string; mode: 'migrate' | 'new'; migratedCount: number; warning?: string }
    | { ok: false; error: string };

/**
 * Update a machine's unique default workspace directory (owner-only device RPC).
 */
export async function machineSetDefaultWorkspaceDir(
    machineId: string,
    params: { path: string; mode: 'migrate' | 'new' },
): Promise<MachineSetDefaultWorkspaceDirResult> {
    try {
        const result = await apiSocket.machineRPC<MachineSetDefaultWorkspaceDirResult, { path: string; mode: 'migrate' | 'new' }>(
            machineId,
            'set-default-workspace-dir',
            params,
        );
        if (result && typeof result === 'object' && 'ok' in result) {
            return result;
        }
        return { ok: false, error: t('localFeatures.workspaceDirUpgradeRequired') };
    } catch (error) {
        const message = error instanceof Error ? error.message : '';
        if (/method not found|unknown|unsupported/i.test(message)) {
            return { ok: false, error: t('localFeatures.workspaceDirUpgradeRequired') };
        }
        return { ok: false, error: message || t('common.error') };
    }
}

export type MachineSetDefaultDownloadDirResult =
    | { ok: true; path: string }
    | { ok: false; error: string };

export async function machineSetDefaultDownloadDir(
    machineId: string,
    targetPath: string,
): Promise<MachineSetDefaultDownloadDirResult> {
    try {
        const result = await apiSocket.machineRPC<MachineSetDefaultDownloadDirResult, { path: string }>(
            machineId,
            'set-default-download-dir',
            { path: targetPath },
        );
        if (result && typeof result === 'object' && 'ok' in result) {
            return result;
        }
        return { ok: false, error: t('localFeatures.workspaceDirUpgradeRequired') };
    } catch (error) {
        const message = error instanceof Error ? error.message : '';
        if (/method not found|unknown|unsupported/i.test(message)) {
            return { ok: false, error: t('localFeatures.workspaceDirUpgradeRequired') };
        }
        return { ok: false, error: message || t('common.error') };
    }
}

export type MachineBrowseDirectoryEntry = {
    name: string;
    path: string;
};

export type MachineBrowseQuickDir = {
    id: string;
    label: string;
    labelEn: string;
    path: string;
};

export type MachineBrowseDirectoriesResult =
    | {
        ok: true;
        currentPath: string;
        parentPath: string | null;
        homeDir: string;
        defaultDownloadDir: string;
        platform: string;
        quickDirs: MachineBrowseQuickDir[];
        dirs: MachineBrowseDirectoryEntry[];
        truncated: boolean;
    }
    | {
        ok: false;
        unsupported?: boolean;
        error: string;
    };

export async function machineBrowseDirectories(
    machineId: string,
    targetPath?: string,
): Promise<MachineBrowseDirectoriesResult> {
    try {
        const result = await apiSocket.machineRPC<MachineBrowseDirectoriesResult, { path?: string }>(
            machineId,
            'browse-directories',
            targetPath ? { path: targetPath } : {},
        );
        if (result && typeof result === 'object' && 'ok' in result) {
            return result;
        }
        return { ok: false, unsupported: true, error: t('localFeatures.workspaceDirUpgradeRequired') };
    } catch (error) {
        const message = error instanceof Error ? error.message : '';
        if (/method not found|unknown|unsupported/i.test(message)) {
            return { ok: false, unsupported: true, error: t('localFeatures.workspaceDirUpgradeRequired') };
        }
        return { ok: false, error: message || t('common.error') };
    }
}

export type MachineSetConcurrencyLimitsResult =
    | { ok: true; limits: { sharedAccount: number; owner: number; machineTotal: number } }
    | { ok: false; error: string };

/**
 * Update a machine's active-session concurrency limits (owner-only device RPC).
 * Persists to shared-account-policies.json and updates machine metadata live.
 */
export async function machineSetConcurrencyLimits(
    machineId: string,
    params: { sharedAccount: number; owner: number; machineTotal: number },
): Promise<MachineSetConcurrencyLimitsResult> {
    try {
        const result = await apiSocket.machineRPC<
            MachineSetConcurrencyLimitsResult,
            { sharedAccount: number; owner: number; machineTotal: number }
        >(
            machineId,
            'set-concurrency-limits',
            params,
        );
        if (result && typeof result === 'object' && 'ok' in result) {
            return result;
        }
        return { ok: false, error: t('lmc.concurrency.settingsUpgradeRequired') };
    } catch (error) {
        const message = error instanceof Error ? error.message : '';
        if (/method not found|unknown|unsupported/i.test(message)) {
            return { ok: false, error: t('lmc.concurrency.settingsUpgradeRequired') };
        }
        return { ok: false, error: message || t('common.error') };
    }
}

/**
 * Execute a bash command on a specific machine
 */
export async function machineBash(
    machineId: string,
    command: string,
    cwd: string
): Promise<{
    success: boolean;
    stdout: string;
    stderr: string;
    exitCode: number;
}> {
    try {
        const result = await apiSocket.machineRPC<{
            success: boolean;
            stdout: string;
            stderr: string;
            exitCode: number;
        }, {
            command: string;
            cwd: string;
        }>(
            machineId,
            'bash',
            { command, cwd }
        );
        return result;
    } catch (error) {
        return {
            success: false,
            stdout: '',
            stderr: error instanceof Error ? error.message : 'Unknown error',
            exitCode: -1
        };
    }
}

/**
 * Update machine metadata with optimistic concurrency control and automatic retry
 */
export async function machineUpdateMetadata(
    machineId: string,
    metadata: MachineMetadata,
    expectedVersion: number,
    maxRetries: number = 3
): Promise<{ version: number; metadata: string }> {
    let currentVersion = expectedVersion;
    let currentMetadata = { ...metadata };
    let retryCount = 0;

    const machineEncryption = sync.encryption.getMachineEncryption(machineId);
    if (!machineEncryption) {
        throw new Error(`Machine encryption not found for ${machineId}`);
    }

    while (retryCount < maxRetries) {
        const encryptedMetadata = await machineEncryption.encryptRaw(currentMetadata);

        const result = await apiSocket.emitWithAck<{
            result: 'success' | 'version-mismatch' | 'error';
            version?: number;
            metadata?: string;
            message?: string;
        }>('machine-update-metadata', {
            machineId,
            metadata: encryptedMetadata,
            expectedVersion: currentVersion
        });

        if (result.result === 'success') {
            return {
                version: result.version!,
                metadata: result.metadata!
            };
        } else if (result.result === 'version-mismatch') {
            // Get the latest version and metadata from the response
            currentVersion = result.version!;
            const latestMetadata = await machineEncryption.decryptRaw(result.metadata!) as MachineMetadata;

            // Merge our changes with the latest metadata
            // Preserve the displayName we're trying to set, but use latest values for other fields
            currentMetadata = {
                ...latestMetadata,
                displayName: metadata.displayName // Keep our intended displayName change
            };

            retryCount++;

            // If we've exhausted retries, throw error
            if (retryCount >= maxRetries) {
                throw new Error(`Failed to update after ${maxRetries} retries due to version conflicts`);
            }

            // Otherwise, loop will retry with updated version and merged metadata
        } else {
            throw new Error(result.message || 'Failed to update machine metadata');
        }
    }

    throw new Error('Unexpected error in machineUpdateMetadata');
}

/**
 * Persist per-session mode picks into synced session metadata with optimistic
 * concurrency and automatic retry. On version conflict the latest metadata is
 * taken from the server via the schema-free raw decrypt, so fields this app
 * version doesn't know about survive the read-modify-write.
 */
/**
 * Turn agent-to-agent mail on or off for one session.
 *
 * On by default; this turns receiving off for one session. It rides in session
 * metadata so the agent and every device see the same answer. Sending never
 * needs a switch: an agent only sends because its own user asked it to.
 */
const DEFAULT_METADATA_CONFLICT_RETRIES = 8;
const METADATA_CONFLICT_BACKOFF_MS = [30, 60, 100, 150, 220, 300, 350] as const;
const sessionMetadataWriteQueues = new Map<string, Promise<unknown>>();

function enqueueSessionMetadataWrite<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
    const previous = sessionMetadataWriteQueues.get(sessionId) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(task);
    const tail = current.then(() => undefined, () => undefined);
    sessionMetadataWriteQueues.set(sessionId, tail);
    void tail.finally(() => {
        if (sessionMetadataWriteQueues.get(sessionId) === tail) {
            sessionMetadataWriteQueues.delete(sessionId);
        }
    });
    return current;
}

function waitForMetadataConflictBackoff(attempt: number): Promise<void> {
    const base = METADATA_CONFLICT_BACKOFF_MS[Math.min(attempt, METADATA_CONFLICT_BACKOFF_MS.length - 1)];
    const jitter = Math.floor(Math.random() * 20);
    return new Promise((resolve) => setTimeout(resolve, base + jitter));
}

function metadataAlreadyMatchesAgentModesPatch(
    metadata: Record<string, unknown>,
    patch: SessionAgentModesPatch,
): boolean {
    if (patch.permissionMode !== undefined && metadata.permissionModeSource !== 'explicit') {
        return false;
    }
    for (const field of Object.keys(patch) as (keyof SessionAgentModesPatch)[]) {
        const expected = patch[field] ?? null;
        const actual = metadata[field] === undefined ? null : (metadata[field] ?? null);
        if (actual !== expected) {
            return false;
        }
    }
    return true;
}

/**
 * Read-modify-write one session's metadata from the app, serialized per session
 * and retried with short backoff on version conflict with the server's copy.
 * The updater sees the latest metadata each attempt, so it must be a pure function of it.
 */
export async function sessionUpdateMetadata(
    sessionId: string,
    update: (metadata: Record<string, unknown>) => Record<string, unknown>,
    maxRetries: number = DEFAULT_METADATA_CONFLICT_RETRIES,
): Promise<void> {
    return enqueueSessionMetadataWrite(sessionId, async () => {
        const encryption = sync.encryption.getSessionEncryption(sessionId);
        const session = storage.getState().sessions[sessionId];
        if (!encryption || !session?.metadata) {
            throw new Error(`Session ${sessionId} is not ready for metadata updates`);
        }
        let version = session.metadataVersion;
        let metadata: Record<string, unknown> = update({ ...session.metadata });
        for (let attempt = 0; attempt < maxRetries; attempt++) {
            const result = await apiSocket.emitWithAck<{ result: 'success' | 'version-mismatch' | 'error'; version?: number; metadata?: string }>(
                'update-metadata',
                { sid: sessionId, metadata: await encryption.encryptRaw(metadata), expectedVersion: version },
                15_000,
            );
            if (result.result === 'success') {
                // An acknowledged write must be visible even if its push event is
                // delayed/lost. Read the current row so concurrent state is kept;
                // applySessions guards against a newer metadata version arriving.
                const current = storage.getState().sessions[sessionId];
                if (current) storage.getState().applySessions([{
                    ...current,
                    metadata: metadata as Metadata,
                    metadataVersion: result.version ?? version + 1,
                }]);
                return;
            }
            if (result.result !== 'version-mismatch') throw new Error('Failed to update session metadata');
            version = result.version!;
            const latest = await encryption.decryptRaw(result.metadata!);
            if (!latest) throw new Error('Failed to decrypt latest session metadata');
            metadata = update({ ...latest });
            if (attempt + 1 < maxRetries) {
                await waitForMetadataConflictBackoff(attempt);
            }
        }
        throw new Error('Failed to update session metadata after repeated version conflicts');
    });
}

export async function sessionSetAgentMail(sessionId: string, enabled: boolean): Promise<void> {
    await sessionUpdateMetadata(sessionId, (metadata) => ({ ...metadata, agentMail: enabled }));
}

export async function sessionRenameMetadata(sessionId: string, name: string | null): Promise<void> {
    if (name === null) {
        await sessionUpdateMetadata(sessionId, (metadata) => {
            const next = { ...metadata };
            delete next.customName;
            return next;
        });
        return;
    }
    const trimmed = name.trim();
    if (!trimmed) return;
    await sessionUpdateMetadata(sessionId, (metadata) => ({
        ...metadata,
        customName: trimmed,
        name: trimmed,
        summary: {
            ...(metadata.summary && typeof metadata.summary === 'object' ? (metadata.summary as Record<string, unknown>) : {}),
            text: trimmed,
            updatedAt: Date.now(),
        },
    }));
}

async function sessionUpdateAgentModesMetadata(
    sessionId: string,
    patch: SessionAgentModesPatch,
    maxRetries: number = DEFAULT_METADATA_CONFLICT_RETRIES
): Promise<void> {
    const enqueueSession = storage.getState().sessions[sessionId];
    const mirrorAtEnqueue: Record<string, unknown> = {};
    for (const field of Object.keys(patch) as (keyof SessionAgentModesPatch)[]) {
        mirrorAtEnqueue[field] = enqueueSession?.[field] ?? null;
    }

    return enqueueSessionMetadataWrite(sessionId, async () => {
        const encryption = sync.encryption.getSessionEncryption(sessionId);
        const session = storage.getState().sessions[sessionId];
        if (!encryption || !session?.metadata) {
            throw new Error(`Session ${sessionId} is not ready for metadata updates`);
        }

        // Defensive copy: retries drop fields from the patch (see below)
        let pendingPatch: SessionAgentModesPatch = { ...patch };
        const dropSupersededFields = () => {
            const liveSession = storage.getState().sessions[sessionId];
            for (const field of Object.keys(pendingPatch) as (keyof SessionAgentModesPatch)[]) {
                const liveValue = liveSession?.[field] ?? null;
                const wantedValue = pendingPatch[field] ?? null;
                if (liveValue !== wantedValue && liveValue !== mirrorAtEnqueue[field]) {
                    delete pendingPatch[field];
                }
            }
        };
        dropSupersededFields();
        if (Object.keys(pendingPatch).length === 0) {
            return;
        }
        if (metadataAlreadyMatchesAgentModesPatch(session.metadata as Record<string, unknown>, pendingPatch)) {
            return;
        }

        let currentVersion = session.metadataVersion;
        const withPermissionSource = (metadata: Record<string, unknown>) => ({
            ...metadata, ...pendingPatch,
            ...(pendingPatch.permissionMode !== undefined ? { permissionModeSource: 'explicit' } : {}),
        });
        let currentMetadata: Record<string, unknown> = withPermissionSource(session.metadata);

        for (let attempt = 0; attempt < maxRetries; attempt++) {
            const encrypted = await encryption.encryptRaw(currentMetadata);
            const result = await apiSocket.emitWithAck<{
                result: 'success' | 'version-mismatch' | 'error';
                version?: number;
                metadata?: string;
                error?: string;
                code?: string;
            }>('update-metadata', {
                sid: sessionId,
                metadata: encrypted,
                expectedVersion: currentVersion
            }, 15_000).catch(async (error) => {
                if (!/timeout|timed out/i.test(String(error))) throw error;
                // A lost ACK may follow a committed write. Reconcile through
                // the normal version-conflict path before retrying the patch.
                const response = await apiSocket.request(`/v1/sessions/${encodeURIComponent(sessionId)}`, {
                    signal: AbortSignal.timeout(15_000),
                });
                if (!response.ok) throw error;
                const remote = (await response.json()).session;
                if (remote?.id !== sessionId || !Number.isSafeInteger(remote.metadataVersion)
                    || remote.metadataVersion < currentVersion || typeof remote.metadata !== 'string') throw error;
                return { result: 'version-mismatch' as const, version: remote.metadataVersion, metadata: remote.metadata };
            });

            if (result.result === 'success') {
                const latest = storage.getState().sessions[sessionId];
                if (latest && typeof storage.getState().applySessions === 'function') {
                    storage.getState().applySessions([{
                        ...latest,
                        metadata: currentMetadata as any,
                        metadataVersion: typeof result.version === 'number' ? result.version : currentVersion + 1,
                    }]);
                }
                return;
            }
            if (result.result === 'version-mismatch') {
                currentVersion = result.version!;
                const latest = await encryption.decryptRaw(result.metadata!);
                if (!latest) {
                    throw new Error('Failed to decrypt latest session metadata');
                }
                // A newer local action (another pick, an abort clearing modes) may
                // have changed the mirror since this push started — that action
                // owns the field now, and blindly replaying the original patch
                // would resurrect a pick the user already cleared.
                const liveSession = storage.getState().sessions[sessionId];
                for (const field of Object.keys(pendingPatch) as (keyof SessionAgentModesPatch)[]) {
                    const liveValue = liveSession?.[field] ?? null;
                    const wantedValue = pendingPatch[field] ?? null;
                    if (liveValue !== wantedValue && liveValue !== mirrorAtEnqueue[field]) {
                        delete pendingPatch[field];
                    }
                }
                if (Object.keys(pendingPatch).length === 0) {
                    return;
                }
                if (metadataAlreadyMatchesAgentModesPatch(latest as Record<string, unknown>, pendingPatch)) {
                    if (liveSession && typeof storage.getState().applySessions === 'function') {
                        storage.getState().applySessions([{
                            ...liveSession,
                            metadata: latest as any,
                            metadataVersion: currentVersion,
                        }]);
                    }
                    return;
                }
                currentMetadata = withPermissionSource(latest);
                if (attempt + 1 < maxRetries) {
                    await waitForMetadataConflictBackoff(attempt);
                }
                continue;
            }
            throw new Error(translateLmcServerMessage(result.error, result.code) || 'Failed to update session metadata');
        }

        throw new Error(`Failed to update session metadata after ${maxRetries} retries due to version conflicts`);
    });
}

/**
 * Apply a per-session model / effort pick: updates local state immediately for
 * a snappy UI and pushes the pick into synced session metadata so other
 * devices receive it through the update-session broadcast. Never throws — a
 * failed push leaves the optimistic local value, and the next inbound
 * metadata update reconciles the UI.
 */
export function sessionSetAgentModes(sessionId: string, patch: SessionAgentModesPatch): void {
    const state = storage.getState();
    const session = state.sessions[sessionId];

    // Only touch fields that actually change — clearing modes on a session
    // with no picks (e.g. every abort) must not cost a metadata round-trip.
    // A pick counts as changed when it differs from the local mirror OR from
    // synced metadata: a local-only value (e.g. the EnterPlanMode auto-switch
    // writes the mirror without metadata) must still be pushed when the user
    // picks it explicitly, or other devices never see it.
    const isChanged = (value: string | boolean | null, field: keyof SessionAgentModesPatch): boolean => {
        const mirror = session?.[field] ?? null;
        const metaRaw = session?.metadata?.[field];
        const meta = metaRaw === undefined ? null : (metaRaw ?? null);
        return value !== mirror || value !== meta;
    };
    const changed: SessionAgentModesPatch = {};
    if (patch.permissionMode !== undefined && (isChanged(patch.permissionMode, 'permissionMode') || session?.metadata?.permissionModeSource !== 'explicit')) {
        changed.permissionMode = patch.permissionMode;
    }
    if (patch.modelMode !== undefined && isChanged(patch.modelMode, 'modelMode')) {
        changed.modelMode = patch.modelMode;
    }
    if (patch.effortLevel !== undefined && isChanged(patch.effortLevel, 'effortLevel')) {
        changed.effortLevel = patch.effortLevel;
    }
    if (patch.fastMode !== undefined && isChanged(patch.fastMode, 'fastMode')) {
        changed.fastMode = patch.fastMode;
    }
    if (Object.keys(changed).length === 0) {
        return;
    }

    const previousMirror: SessionAgentModesPatch = {};
    for (const field of Object.keys(changed) as AgentModeField[]) {
        (previousMirror as Record<string, unknown>)[field] = session?.[field] ?? null;
    }

    state.updateSessionAgentModes(sessionId, changed);

    // While the push is in flight, inbound updates still carry the OLD
    // metadata; mark the fields pending so applySessions keeps the fresher
    // local mirror instead of bouncing the pick back.
    const changedFields = Object.keys(changed) as AgentModeField[];
    markAgentModePushPending(sessionId, changedFields);
    const persistModes = session?.shared
        ? apiSocket.sessionRPC<
            { ok?: boolean; metadata?: Record<string, unknown>; metadataVersion?: number },
            SessionAgentModesPatch
        >(sessionId, 'set-agent-modes', changed).then((res) => {
            const latest = storage.getState().sessions[sessionId];
            if (latest && typeof storage.getState().applySessions === 'function') {
                const nextMetadata = res?.metadata && typeof res.metadata === 'object'
                    ? res.metadata
                    : (latest.metadata
                        ? {
                            ...latest.metadata,
                            ...changed,
                            ...(changed.permissionMode !== undefined ? { permissionModeSource: 'explicit' } : {}),
                        }
                        : latest.metadata);
                const nextVersion = typeof res?.metadataVersion === 'number'
                    ? res.metadataVersion
                    : latest.metadataVersion;
                if (nextMetadata) {
                    storage.getState().applySessions([{
                        ...latest,
                        metadata: nextMetadata as any,
                        metadataVersion: nextVersion,
                    }]);
                }
            }
        })
        : sessionUpdateAgentModesMetadata(sessionId, changed);
    persistModes
        .catch((error) => {
            console.error(`Failed to sync agent modes for session ${sessionId}`, error);
            const live = storage.getState().sessions[sessionId];
            if (live) {
                const rollback: SessionAgentModesPatch = {};
                for (const field of changedFields) {
                    if ((live[field] ?? null) === (changed[field] ?? null)) {
                        (rollback as Record<string, unknown>)[field] = previousMirror[field] ?? null;
                    }
                }
                if (Object.keys(rollback).length > 0) {
                    storage.getState().updateSessionAgentModes(sessionId, rollback);
                }
            }
            const msg = error instanceof Error ? error.message : '';
            if (msg) {
                void import('@/components/lmc/Toast').then((m) => m.showToast(msg, 'error')).catch(() => {});
            }
        })
        .finally(() => {
            clearAgentModePushPending(sessionId, changedFields);
        });
}

/**
 * Abort the current session operation
 */
export async function sessionAbort(sessionId: string): Promise<void> {
    const metadata = storage.getState().sessions[sessionId]?.metadata;
    if (!rigCanAbort(metadata)) {
        throw new Error('Abort is not available for this session');
    }
    await apiSocket.sessionRPC(sessionId, 'abort', isRigMetadata(metadata) ? {} : {
        reason: `The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.`
    });
}

/**
 * Allow a permission request
 */
export async function sessionAllow(sessionId: string, id: string, mode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan', allowedTools?: string[], decision?: 'approved' | 'approved_for_session', updatedInput?: Record<string, unknown>): Promise<void> {
    const request: SessionPermissionRequest = { id, approved: true, mode, allowTools: allowedTools, decision, updatedInput };
    await apiSocket.sessionRPC(sessionId, 'permission', request);
}

/**
 * Answer a question the agent asked. The reply carries back the same `kind` the
 * agent published, so the agent can route it without guessing.
 */
export async function sessionAnswerQuestion(
    sessionId: string,
    id: string,
    answers: Record<string, AgentQuestionAnswer>,
    kind: string = 'form',
): Promise<void> {
    const reply: SessionCommunicationReply = { id, kind, status: 'answered', answers };
    await apiSocket.sessionRPC(sessionId, 'communication', reply);
}

/**
 * Dismiss a communication without answering it.
 */
export async function sessionCancelCommunication(
    sessionId: string,
    id: string,
    kind: string = 'form',
): Promise<void> {
    const reply: SessionCommunicationReply = { id, kind, status: 'cancelled' };
    await apiSocket.sessionRPC(sessionId, 'communication', reply);
}

/**
 * Deny a permission request
 */
export async function sessionDeny(sessionId: string, id: string, mode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan', allowedTools?: string[], decision?: 'denied' | 'abort', reason?: string): Promise<void> {
    // An optional note the agent receives as the rejection message; blank means the CLI's default.
    const trimmedReason = reason?.trim();
    const request: SessionPermissionRequest = { id, approved: false, mode, allowTools: allowedTools, decision, ...(trimmedReason ? { reason: trimmedReason } : {}) };
    await apiSocket.sessionRPC(sessionId, 'permission', request);
}

/**
 * Request mode change for a session
 */
export async function sessionSwitch(sessionId: string, to: 'remote' | 'local'): Promise<boolean> {
    const request: SessionModeChangeRequest = { to };
    const response = await apiSocket.sessionRPC<boolean, SessionModeChangeRequest>(
        sessionId,
        'switch',
        request,
    );
    return response;
}

/**
 * Request an agent-owned goal action.
 */
export async function sessionGoalAction(
    sessionId: string,
    action: SessionGoalActionRequest['action'],
    objective?: string,
): Promise<void> {
    await apiSocket.sessionRPC(sessionId, 'goal-action', {
        action,
        ...(objective !== undefined ? { objective } : {}),
    } satisfies SessionGoalActionRequest);
}

/**
 * Execute a bash command in the session
 */
export async function sessionBash(sessionId: string, request: SessionBashRequest): Promise<SessionBashResponse> {
    try {
        const metadata = storage.getState().sessions[sessionId]?.metadata;
        if (!rigCanUseShell(metadata)) {
            throw new Error('Shell access is not available for this session');
        }
        const response = await apiSocket.sessionRPC<SessionBashResponse, SessionBashRequest>(
            sessionId,
            'bash',
            request
        );
        return response;
    } catch (error) {
        return {
            success: false,
            stdout: '',
            stderr: error instanceof Error ? error.message : 'Unknown error',
            exitCode: -1,
            error: error instanceof Error ? error.message : 'Unknown error'
        };
    }
}

/**
 * Read a file from the session
 */
export async function sessionReadFile(sessionId: string, path: string): Promise<SessionReadFileResponse> {
    try {
        const metadata = storage.getState().sessions[sessionId]?.metadata;
        if (!rigCanReadFiles(metadata)) {
            throw new Error('File reading is not available for this session');
        }
        const request: SessionReadFileRequest = { path };
        const response = await apiSocket.sessionRPC<SessionReadFileResponse, SessionReadFileRequest>(
            sessionId,
            'readFile',
            request
        );
        return response;
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error'
        };
    }
}

/**
 * Write a file to the session
 */
export async function sessionWriteFile(
    sessionId: string,
    path: string,
    content: string,
    expectedHash?: string | null
): Promise<SessionWriteFileResponse> {
    try {
        const metadata = storage.getState().sessions[sessionId]?.metadata;
        if (!rigCanWriteFiles(metadata)) {
            throw new Error('File writing is not available for this session');
        }
        const request: SessionWriteFileRequest = { path, content, expectedHash };
        const response = await apiSocket.sessionRPC<SessionWriteFileResponse, SessionWriteFileRequest>(
            sessionId,
            'writeFile',
            request
        );
        return response;
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error'
        };
    }
}

/**
 * List directory contents in the session
 */
export async function sessionListDirectory(sessionId: string, path: string): Promise<SessionListDirectoryResponse> {
    try {
        const metadata = storage.getState().sessions[sessionId]?.metadata;
        if (isRigMetadata(metadata) && !rigHasRpcMethod(metadata, 'listDirectory')) {
            throw new Error('Directory listing is not advertised by this Rig session');
        }
        const request: SessionListDirectoryRequest = { path };
        const response = await apiSocket.sessionRPC<SessionListDirectoryResponse, SessionListDirectoryRequest>(
            sessionId,
            'listDirectory',
            request
        );
        return response;
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error'
        };
    }
}

/**
 * Get directory tree from the session
 */
export async function sessionGetDirectoryTree(
    sessionId: string,
    path: string,
    maxDepth: number
): Promise<SessionGetDirectoryTreeResponse> {
    try {
        const metadata = storage.getState().sessions[sessionId]?.metadata;
        if (isRigMetadata(metadata) && !rigHasRpcMethod(metadata, 'getDirectoryTree')) {
            throw new Error('Directory tree is not advertised by this Rig session');
        }
        const request: SessionGetDirectoryTreeRequest = { path, maxDepth };
        const response = await apiSocket.sessionRPC<SessionGetDirectoryTreeResponse, SessionGetDirectoryTreeRequest>(
            sessionId,
            'getDirectoryTree',
            request
        );
        return response;
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error'
        };
    }
}

/**
 * Run ripgrep in the session
 */
export async function sessionRipgrep(
    sessionId: string,
    args: string[],
    cwd?: string
): Promise<SessionRipgrepResponse> {
    try {
        const metadata = storage.getState().sessions[sessionId]?.metadata;
        if (!rigCanSearchFiles(metadata)) {
            throw new Error('File search is not available for this session');
        }
        const request: SessionRipgrepRequest = { args, cwd };
        const response = await apiSocket.sessionRPC<SessionRipgrepResponse, SessionRipgrepRequest>(
            sessionId,
            'ripgrep',
            request
        );
        return response;
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error'
        };
    }
}

/**
 * Kill the session process immediately
 */
export async function sessionKill(sessionId: string): Promise<SessionKillResponse> {
    try {
        const response = await apiSocket.sessionRPC<SessionKillResponse, {}>(
            sessionId,
            'killSession',
            {}
        );
        return response;
    } catch (error) {
        return {
            success: false,
            message: error instanceof Error ? error.message : 'Unknown error'
        };
    }
}

/**
 * Manual archive shared by every UI entry. Offline records do not need an
 * unavailable process RPC; connected sessions still receive the normal stop.
 */
export async function sessionArchive(sessionId: string): Promise<{ success: boolean; message?: string }> {
    try {
        if (storage.getState().sessions[sessionId]?.active) {
            await sessionKill(sessionId);
        }
        // Deactivation alone is only a connection state, never an archive.
        // Save the user's choice even when the CLI is offline or an older agent.
        await sessionUpdateMetadata(sessionId, (metadata) => ({
            ...metadata,
            lifecycleState: 'archived',
            lifecycleStateSince: Date.now(),
            archivedBy: 'user',
            archiveReason: 'User archived',
        }));
        const response = await apiSocket.request(`/v1/sessions/${sessionId}/archive`, {
            method: 'POST'
        });
        if (!response.ok) {
            return { success: false, message: `Server error: ${response.status}` };
        }
        return { success: true };
    } catch (error) {
        return { success: false, message: error instanceof Error ? error.message : 'Unknown error' };
    }
}

/**
 * Permanently delete a session from the server
 * This will remove the session and all its associated data (messages, usage reports, access keys)
 * The session should be inactive/archived before deletion
 */
export async function sessionDelete(sessionId: string): Promise<{ success: boolean; message?: string }> {
    try {
        const response = await apiSocket.request(`/v1/sessions/${sessionId}`, {
            method: 'DELETE'
        });
        
        if (response.ok) {
            const result = await response.json();
            return { success: true };
        } else {
            const error = await response.text();
            return {
                success: false,
                message: error || 'Failed to delete session'
            };
        }
    } catch (error) {
        return {
            success: false,
            message: error instanceof Error ? error.message : 'Unknown error'
        };
    }
}

type ClaudeForkSource = {
    kind?: 'claude';
    sessionId: string;
    machineId: string;
    directory: string;
    claudeSessionId: string;
};

type CodexForkSource = {
    kind: 'codex';
    sessionId: string;
    machineId: string;
    directory: string;
    codexThreadId: string;
};

type AgyForkSource = {
    kind: 'agy';
    sessionId: string;
    machineId: string;
    directory: string;
    agyConversationId: string;
};

// Forking source description used by forkAndSpawn.
export type ForkSource = ClaudeForkSource | CodexForkSource | AgyForkSource;

type ForkOptions = {
    cutAfterUuid?: string;
    /** Antigravity per-turn cut point (`step-N`). */
    cutAfterMessageId?: string;
    cutAfterItemId?: string;
    forkedFromMessageId?: string;
    /** Marks the forked child as a hidden side chat (kept out of the session list). */
    isSideChat?: boolean;
};

/**
 * Two-step orchestrator for the session fork / duplicate flow:
 *   1. Ask the daemon to copy (and optionally truncate) the source Claude
 *      JSONL — returns a fresh Claude session UUID.
 *   2. Spawn a new LMC session on the same machine with
 *      `resumeClaudeSessionId` set to that UUID so `claude --resume` picks
 *      up the copied conversation.
 *
 * Lineage (parentSessionId, forkedFromMessageId) rides through the spawn
 * RPC into env vars, then into the new LMC session's metadata at start
 * — so the parent link survives without any server-side schema change.
 */
export async function forkAndSpawn(
    source: ForkSource,
    opts: ForkOptions = {},
): Promise<SpawnSessionResult> {
    if (storage.getState().sessions[source.sessionId]?.metadata?.sharedDevice) {
        try {
            const payload: Record<string, unknown> = {
                ...(opts.forkedFromMessageId ? { forkedFromMessageId: opts.forkedFromMessageId } : {}),
                ...(opts.isSideChat ? { isSideChat: true } : {}),
                ...(opts.cutAfterUuid ? { cutAfterUuid: opts.cutAfterUuid } : {}),
                ...(opts.cutAfterItemId ? { cutAfterItemId: opts.cutAfterItemId } : {}),
                ...(opts.cutAfterMessageId ? { cutAfterMessageId: opts.cutAfterMessageId } : {}),
            };
            const response = await apiSocket.request(
                `/v1/lmc/runtime/${encodeURIComponent(source.sessionId)}/fork`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload),
                    signal: AbortSignal.timeout(120_000),
                },
            );
            const result = await response.json().catch(() => ({})) as Record<string, unknown>;
            if (!response.ok || result?.type !== 'success' || typeof result?.sessionId !== 'string') {
                const errorCode = typeof result?.code === 'string' ? result.code : undefined;
                const rawErrorMessage = typeof result?.error === 'string'
                    ? result.error
                    : (typeof result?.errorMessage === 'string' ? result.errorMessage : undefined);
                const concurrency = result?.concurrency && typeof result.concurrency === 'object'
                    ? result.concurrency as { scope?: 'account' | 'owner' | 'machine'; current?: number; limit?: number }
                    : undefined;
                return {
                    type: 'error',
                    errorMessage: translateLmcServerMessage(rawErrorMessage, errorCode) || 'Failed to fork session',
                    ...(errorCode ? { errorCode } : {}),
                    ...(rawErrorMessage ? { rawErrorMessage } : {}),
                    ...(concurrency ? { concurrency } : {}),
                };
            }
            try {
                await sync.refreshSessions();
            } catch {
                // Refresh is best-effort; broadcast sync will still hydrate.
            }
            return { type: 'success', sessionId: result.sessionId };
        } catch (error) {
            return {
                type: 'error',
                errorMessage: error instanceof Error ? error.message : 'Failed to fork session',
            };
        }
    }

    if (source.kind === 'agy') {
        const forkResult = await agyForkSession({
            machineId: source.machineId,
            directory: source.directory,
            agyConversationId: source.agyConversationId,
            ...(opts.cutAfterMessageId ? { cutAfterMessageId: opts.cutAfterMessageId } : {}),
        });

        if (forkResult.type !== 'success') {
            return { type: 'error', errorMessage: forkResult.errorMessage };
        }

        const spawnResult = await machineSpawnNewSession({
            machineId: source.machineId,
            directory: source.directory,
            agent: 'agy',
            approvedNewDirectoryCreation: false,
            resumeAgyConversationId: forkResult.newAgyConversationId,
            parentSessionId: source.sessionId,
            forkedFromMessageId: opts.forkedFromMessageId,
            isSideChat: opts.isSideChat,
        });

        if (spawnResult.type === 'success') {
            try {
                await sync.refreshSessions();
            } catch {
                // Refresh is best-effort; broadcast sync will still hydrate.
            }
        }

        return spawnResult;
    }

    if (source.kind === 'codex') {
        const forkResult = opts.cutAfterItemId
            ? await codexDuplicateThread({
                machineId: source.machineId,
                directory: source.directory,
                codexThreadId: source.codexThreadId,
                cutAfterItemId: opts.cutAfterItemId,
            })
            : await codexForkThread({
                machineId: source.machineId,
                directory: source.directory,
                codexThreadId: source.codexThreadId,
            });

        if (forkResult.type !== 'success') {
            return { type: 'error', errorMessage: forkResult.errorMessage };
        }

        const spawnResult = await machineSpawnNewSession({
            machineId: source.machineId,
            directory: source.directory,
            agent: 'codex',
            approvedNewDirectoryCreation: false,
            resumeCodexThreadId: forkResult.newCodexThreadId,
            parentSessionId: source.sessionId,
            forkedFromMessageId: opts.forkedFromMessageId,
            isSideChat: opts.isSideChat,
        });

        if (spawnResult.type === 'success') {
            try {
                await sync.refreshSessions();
            } catch {
                // Refresh is best-effort; broadcast sync will still hydrate.
            }
        }

        return spawnResult;
    }

    const forkResult = opts.cutAfterUuid
        ? await claudeDuplicateSession({
            machineId: source.machineId,
            directory: source.directory,
            claudeSessionId: source.claudeSessionId,
            cutAfterUuid: opts.cutAfterUuid,
        })
        : await claudeForkSession({
            machineId: source.machineId,
            directory: source.directory,
            claudeSessionId: source.claudeSessionId,
        });

    if (forkResult.type !== 'success') {
        return { type: 'error', errorMessage: forkResult.errorMessage };
    }

    const spawnResult = await machineSpawnNewSession({
        machineId: source.machineId,
        directory: source.directory,
        agent: 'claude',
        approvedNewDirectoryCreation: false,
        resumeClaudeSessionId: forkResult.newClaudeSessionId,
        parentSessionId: source.sessionId,
        forkedFromMessageId: opts.forkedFromMessageId,
        isSideChat: opts.isSideChat,
    });

    // Pull the newly-created session row into local sync state before we
    // hand control back to the caller — otherwise router.replace into the
    // new session id races the broadcast and the app screams
    // "Session X not found" until the next sync tick lands.
    if (spawnResult.type === 'success') {
        try {
            await sync.refreshSessions();
        } catch {
            // Refresh is best-effort; the broadcast will still hydrate the
            // session shortly even if this fetch flaked.
        }
    }

    return spawnResult;
}

/**
 * Create a "side chat" for a session: a forked child that inherits the
 * parent's full context but is provably isolated (writes only to its own
 * transcript, never back into the parent) and is flagged `isSideChat` so it
 * stays out of the top-level session list. Rendered only inside the parent's
 * sidebar panel. Reuses the fork/spawn machinery; the only difference from a
 * normal fork is the `isSideChat` marker.
 */
export async function spawnSideChat(source: ForkSource): Promise<SpawnSessionResult> {
    return forkAndSpawn(source, { isSideChat: true });
}

function generateFollowupRequestId(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    const bytes = new Uint8Array(16);
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
        crypto.getRandomValues(bytes);
    } else {
        for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Spawn a follow-up session (e.g. message branch or context handoff) that
 * inherits the source session's engine, workspace, and mode picks across BOTH
 * direct owner machines and member shared/cluster devices.
 */
export async function spawnFollowupSession(options: {
    sourceSessionId: string;
    title: string;
    forkedFromMessageId?: string;
}): Promise<
    | SpawnSessionResult
    | { type: 'unavailable' }
> {
    const state = storage.getState();
    const session = state.sessions[options.sourceSessionId];
    const machineId = session?.metadata?.machineId;
    const directory = session?.metadata?.path;
    const rawFlavor = session?.metadata?.flavor;
    const agent = rawFlavor === 'claude' || rawFlavor === 'codex' || rawFlavor === 'gemini' || rawFlavor === 'openclaw' || rawFlavor === 'agy'
        ? rawFlavor
        : undefined;
    if (!session || session.shared || !agent) {
        return { type: 'unavailable' };
    }

    const permissionMode = session.permissionMode ?? session.metadata?.permissionMode ?? undefined;
    const modelMode = session.modelMode ?? session.metadata?.modelMode ?? undefined;
    const effortLevel = session.effortLevel ?? session.metadata?.effortLevel ?? undefined;
    const fastMode = typeof session.fastMode === 'boolean'
        ? session.fastMode
        : (typeof session.metadata?.fastMode === 'boolean' ? session.metadata.fastMode : undefined);

    if (session.metadata?.sharedDevice) {
        if (agent !== 'claude' && agent !== 'codex' && agent !== 'agy') {
            return { type: 'unavailable' };
        }
        const sharedMachine = machineId ? state.sharedMachines.find((m) => m.id === machineId) : undefined;
        const sharedLaunch = (session.metadata as Record<string, unknown>).sharedLaunch as { project?: unknown } | undefined;
        const project = typeof sharedLaunch?.project === 'string' && sharedLaunch.project.trim()
            ? sharedLaunch.project.trim()
            : undefined;
        const useCluster = Boolean(session.metadata.clusterManaged || sharedMachine?.clusterMode === 'cluster');
        if (!useCluster && !machineId) {
            return { type: 'unavailable' };
        }
        try {
            const sharedEngine: 'claude' | 'codex' | 'agy' = agent;
            const payload = {
                requestId: generateFollowupRequestId(),
                engine: sharedEngine,
                title: options.title,
                ...(project ? { project } : {}),
                ...(modelMode ? { modelMode } : {}),
                ...(effortLevel ? { effortLevel } : {}),
                ...(permissionMode ? { permissionMode } : {}),
                ...(fastMode !== undefined ? { fastMode } : {}),
            };
            const created = useCluster
                ? await (await import('./apiCluster')).createClusterSession(payload)
                : await (await import('./apiAccounts')).createSharedDeviceSession(machineId!, payload);
            return { type: 'success', sessionId: created.sessionId };
        } catch (error) {
            const errObj = error && typeof error === 'object' ? error as Record<string, unknown> : null;
            const code = typeof errObj?.code === 'string' ? errObj.code : undefined;
            const rawErrorMessage = typeof errObj?.message === 'string' ? errObj.message : undefined;
            const concurrency = errObj?.concurrency && typeof errObj.concurrency === 'object'
                ? errObj.concurrency as { scope?: 'account' | 'owner' | 'machine'; current?: number; limit?: number }
                : undefined;
            return {
                type: 'error',
                errorMessage: translateLmcServerMessage(rawErrorMessage, code) || rawErrorMessage || 'Failed to spawn follow-up session',
                ...(code ? { errorCode: code } : {}),
                ...(rawErrorMessage ? { rawErrorMessage } : {}),
                ...(concurrency ? { concurrency } : {}),
            };
        }
    }

    const machine = machineId ? state.machines[machineId] : null;
    if (!machineId || !directory || !machine || !isMachineOnline(machine)) {
        return { type: 'unavailable' };
    }
    return machineSpawnNewSession({
        machineId,
        directory,
        agent,
        permissionMode: permissionMode ?? undefined,
        modelMode: modelMode ?? undefined,
        effortLevel: effortLevel ?? undefined,
        ...(fastMode !== undefined ? { fastMode } : {}),
        parentSessionId: options.sourceSessionId,
        ...(options.forkedFromMessageId ? { forkedFromMessageId: options.forkedFromMessageId } : {}),
        title: options.title,
    });
}

// Export types for external use
export type {
    SessionBashRequest,
    SessionBashResponse,
    SessionReadFileResponse,
    SessionWriteFileResponse,
    SessionListDirectoryResponse,
    DirectoryEntry,
    SessionGetDirectoryTreeResponse,
    TreeNode,
    SessionRipgrepResponse,
    SessionKillResponse
};
