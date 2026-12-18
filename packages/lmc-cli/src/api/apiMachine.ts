import { reconnectSocketIfIdle } from './reconnectSocket';
import { validateCodexServiceTier, type CodexServiceTier } from '@/codex/serviceTier';
import { spawnLogSummary, suppliedCredentialEngine } from '@/daemon/spawnCredentials';
import { sharedProjectsHandler, sharedRuntimeHandler, sharedSshHandler } from '@/daemon/sharedRuntime';
import { hostNetworkEnvHandler } from '@/daemon/hostNetworkEnv';
import { sharedMemberMigrateHandler } from '@/daemon/memberMigrationBundle';
import { validateCodexContextLimits } from '@/codex/contextLimits';
import type { CodexContextLimits } from '@/codex/contextLimits';
/**
 * WebSocket client for machine/daemon communication with LMC server
 * Similar to ApiSessionClient but for machine-scoped connections
 */

import { startQuotaHistory } from '@/daemon/quotaHistory';
import type { QuotaObservation } from 'lmc-wire';
import { io, Socket } from 'socket.io-client';
import { logger } from '@/ui/logger';
import { configuration } from '@/configuration';
import { MachineMetadata, DaemonState, Machine, Update, UpdateMachineBody } from './types';
import { registerCommonHandlers, SpawnSessionOptions, SpawnSessionResult } from '../modules/common/registerCommonHandlers';
import { encodeBase64, decodeBase64, encrypt, decrypt } from './encryption';
import { backoff } from '@/utils/time';
import { RpcHandlerManager } from './rpc/RpcHandlerManager';
import { detectCLIAvailability, CLIAvailability } from '@/utils/detectCLI';
import { detectResumeSupport, type ResumeSupport } from '@/resume/localHappyAgentAuth';
import { shouldReconnect } from '@/utils/lidState';
import { getProjectPath } from '@/claude/utils/path';
import {
    forkSession as claudeForkSession,
    forkAndTruncateSession as claudeForkAndTruncateSession,
    listClaudeRewindPoints,
    ForkTruncateUuidNotFoundError,
    ForkSourceMissingError,
} from '@/claude/utils/claudeSessionFork';
import { CodexAppServerClient } from '@/codex/codexAppServerClient';
import {
    CodexForkRewindPointNotFoundError,
    forkCodexThread,
    listCodexRewindPoints,
} from '@/codex/codexThreadFork';
import {
    AgyForkSourceMissingError,
    AgyForkRewindPointNotFoundError,
    listAgyRewindPoints,
    AgyForkUnsupportedError,
    forkAgySession,
} from '@/agy/agySessionFork';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createManagedWorktree } from '@/modules/workspace/worktreeTools';
import { formatWorktreeSetupSummary } from '@/modules/workspace/worktreeSetup';
import { sanitizeSessionEnvironment } from '@/daemon/sessionEnvironment';
import {
    runAgyConversationsMaintenance,
    type AgyConversationsRequest,
} from '@/agy/agyConversations';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_SHARED_ACCOUNT_ID_RE = /^[\w-]{1,191}$/;

function resolveSharedAccountForkProfileDir(
    rawSharedAccountId: unknown,
    engineSubdir: 'agy-home' | 'codex-home' | 'claude-home',
): string | undefined {
    if (rawSharedAccountId === undefined || rawSharedAccountId === null || rawSharedAccountId === '') {
        return undefined;
    }
    if (
        typeof rawSharedAccountId !== 'string'
        || !SAFE_SHARED_ACCOUNT_ID_RE.test(rawSharedAccountId)
        || rawSharedAccountId === '__owner__'
        || (rawSharedAccountId.startsWith('__') && rawSharedAccountId.endsWith('__'))
    ) {
        throw new Error('Invalid sharedAccountId');
    }
    const profilesRoot = resolve(join(configuration.lmcHomeDir, 'shared-profiles'));
    const profileDir = resolve(join(profilesRoot, rawSharedAccountId, engineSubdir));
    const rel = relative(profilesRoot, profileDir);
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        throw new Error('Invalid shared profile path');
    }
    if (!existsSync(profileDir)) {
        throw new Error('Shared account conversation profile not found on this machine');
    }
    return profileDir;
}

interface ServerToDaemonEvents {
    update: (data: Update) => void;
    'rpc-request': (data: { method: string, params: string }, callback: (response: string) => void) => void;
    'rpc-registered': (data: { method: string }) => void;
    'rpc-unregistered': (data: { method: string }) => void;
    'rpc-error': (data: { type: string, error: string }) => void;
    auth: (data: { success: boolean, user: string }) => void;
    error: (data: { message: string }) => void;
}

interface DaemonToServerEvents {
    'quota-observation-v1': (sample: QuotaObservation, cb: (r: { success: boolean }) => void) => void;
    'machine-alive': (data: {
        machineId: string;
        time: number;
    }) => void;

    'machine-update-metadata': (data: {
        machineId: string;
        metadata: string; // Encrypted MachineMetadata
        expectedVersion: number
    }, cb: (answer: {
        result: 'error'
    } | {
        result: 'version-mismatch'
        version: number,
        metadata: string
    } | {
        result: 'success',
        version: number,
        metadata: string
    }) => void) => void;

    'machine-update-state': (data: {
        machineId: string;
        daemonState: string; // Encrypted DaemonState
        expectedVersion: number
    }, cb: (answer: {
        result: 'error'
    } | {
        result: 'version-mismatch'
        version: number,
        daemonState: string
    } | {
        result: 'success',
        version: number,
        daemonState: string
    }) => void) => void;

    'rpc-register': (data: { method: string }) => void;
    'rpc-unregister': (data: { method: string }) => void;
    'rpc-call': (data: { method: string, params: any }, callback: (response: {
        ok: boolean
        result?: any
        error?: string
    }) => void) => void;
}

type MachineRpcHandlers = {
    isSessionRunning?: (sessionId: string) => Promise<boolean> | boolean;
    getTotalLiveSessions?: () => Promise<number> | number;
    spawnSession: (options: SpawnSessionOptions) => Promise<SpawnSessionResult>;
    resumeSession?: (sessionId: string, options?: { model?: string; effort?: string; permissionMode?: string; codexServiceTier?: CodexServiceTier; codexContextLimits?: CodexContextLimits }) => Promise<SpawnSessionResult>;
    stopSession: (sessionId: string) => boolean;
    requestShutdown: () => void;
}

function requireNonEmptyString(value: unknown, name: string): string {
    if (typeof value !== 'string' || value.length === 0) {
        throw new Error(`${name} is required`);
    }
    return value;
}

async function withCodexAppServerClient<T>(
    handler: (client: CodexAppServerClient) => Promise<T>,
    isolationOptions?: { extraEnv?: Record<string, string> },
): Promise<T> {
    const client = new CodexAppServerClient(undefined, undefined, undefined, undefined, isolationOptions);
    await client.connect();
    try {
        return await handler(client);
    } finally {
        await client.disconnect();
    }
}

export class ApiMachineClient {
    private socket!: Socket<ServerToDaemonEvents, DaemonToServerEvents>;
    private stopQuotaHistory: (() => void) | null = null;
    private keepAliveInterval: NodeJS.Timeout | null = null;
    private lastKnownCLIAvailability: CLIAvailability | null = null;
    private lastKnownResumeSupport: ResumeSupport | null = null;
    private rpcHandlerManager: RpcHandlerManager;
    private resumeSessionHandler: ((sessionId: string, options?: { model?: string; effort?: string; permissionMode?: string; codexServiceTier?: CodexServiceTier; codexContextLimits?: CodexContextLimits }) => Promise<SpawnSessionResult>) | null = null;
    private reconnectInterval: NodeJS.Timeout | null = null;
    private reconnectTimeout: NodeJS.Timeout | null = null;
    private closed = false;
    private declaredMetadata: Partial<MachineMetadata> | null = null;

    constructor(
        private token: string,
        private machine: Machine
    ) {
        // Initialize RPC handler manager
        this.rpcHandlerManager = new RpcHandlerManager({
            scopePrefix: this.machine.id,
            encryptionKey: this.machine.encryptionKey,
            encryptionVariant: this.machine.encryptionVariant,
            logger: (msg, data) => logger.debug(msg, data)
        });

        // null = unrestricted: the daemon serves the whole machine, and its
        // process.cwd() is an accident of where it was started, not a workspace.
        registerCommonHandlers(this.rpcHandlerManager, null);
    }

    registerDeviceHandler(method: string, handler: (params: any) => Promise<any>) {
        this.rpcHandlerManager.registerHandler(method, handler);
    }

    async callSession(sessionId: string, key: Uint8Array, variant: 'legacy' | 'dataKey', method: string, params: unknown): Promise<any> {
        if (!this.socket.connected) throw new Error('设备连接已断开');
        const result = await this.socket.timeout(20000).emitWithAck('rpc-call', {
            method: `${sessionId}:${method}`, params: encodeBase64(encrypt(key,variant,params)),
        });
        if(!result.ok) throw new Error(result.error || '会话未响应');
        const data=decrypt(key,variant,decodeBase64(result.result)) as any;
        if(data?.error)throw new Error(data.error);
        return data;
    }

    setRPCHandlers({
        spawnSession,
        resumeSession,
        stopSession,
        requestShutdown, isSessionRunning, getTotalLiveSessions
    }: MachineRpcHandlers) {
        this.resumeSessionHandler = resumeSession ?? null;

        // Register spawn session handler
        // The method was named `spawn-happy-session` before the rename. Register
        // both spellings against one handler so a caller on either side of the
        // rename reaches the same code: an app that has switched to the new name
        // must not fail against a daemon that has not, and vice versa. Drop the
        // old registration only once every device runs a version that has this.
        const spawnSessionHandler = async (params: any) => {
            const { directory, sessionId, machineId, approvedNewDirectoryCreation, agent, permissionMode, modelMode, effortLevel, fastMode, codexServiceTier, codexContextLimits, environmentVariables, token, resumeClaudeSessionId, resumeCodexThreadId, resumeAgyConversationId, parentSessionId, forkedFromMessageId, isSideChat, hubSessionId, title, isolation, worktreeBranch, worktreeName } = params || {};
            logger.debug('[API MACHINE] Spawning session', spawnLogSummary(params ?? {}));

            if (!directory) {
                throw new Error('Directory is required');
            }
            if (isolation !== undefined && isolation !== 'shared' && isolation !== 'worktree') {
                throw new Error(`Invalid isolation mode: ${String(isolation)}`);
            }
            const normalizedWorktreeBranch = typeof worktreeBranch === 'string' && worktreeBranch.trim()
                ? worktreeBranch.trim()
                : undefined;
            if (
                normalizedWorktreeBranch
                && (
                    !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$/.test(normalizedWorktreeBranch)
                    || normalizedWorktreeBranch.includes('..')
                    || normalizedWorktreeBranch.includes('//')
                    || normalizedWorktreeBranch.endsWith('/')
                    || normalizedWorktreeBranch.endsWith('.lock')
                    || normalizedWorktreeBranch.includes('@{')
                )
            ) {
                throw new Error(`Invalid worktree branch name: ${normalizedWorktreeBranch}`);
            }

            suppliedCredentialEngine({ agent, token, environmentVariables });
            if (agent === 'codex') { validateCodexServiceTier(codexServiceTier); validateCodexContextLimits(codexContextLimits); }

            let targetDirectory = directory;
            let createdWorktree: { worktreePath: string; branch: string; branchCreated: boolean; headSha: string; setupSummary: string } | null = null;
            const cleanupWorktree = async () => {
                if (!createdWorktree) return;
                const wt = createdWorktree;
                createdWorktree = null;
                await new Promise<void>((res) => {
                    execFile('git', ['worktree', 'remove', '--force', wt.worktreePath], { cwd: directory, timeout: 30_000, windowsHide: true }, (err, _stdout, stderr) => {
                        if (err) {
                            logger.warn(`[API MACHINE] Failed to remove remote worktree ${wt.worktreePath}: ${stderr?.trim() || err.message}`);
                        }
                        res();
                    });
                });
                if (wt.branchCreated) {
                    await new Promise<void>((res) => {
                        execFile('git', ['branch', '-D', wt.branch], { cwd: directory, timeout: 15_000, windowsHide: true }, (err, _stdout, stderr) => {
                            if (err) {
                                logger.warn(`[API MACHINE] Failed to delete remote worktree branch ${wt.branch}: ${stderr?.trim() || err.message}`);
                            }
                            res();
                        });
                    });
                }
            };

            if (isolation === 'worktree') {
                const wt = await createManagedWorktree({
                    repoDir: directory,
                    name: (typeof worktreeName === 'string' && worktreeName.trim())
                        || (typeof title === 'string' && title.trim())
                        || 'worker',
                    branch: normalizedWorktreeBranch,
                });
                targetDirectory = wt.worktreePath;
                createdWorktree = {
                    worktreePath: wt.worktreePath,
                    branch: wt.branch,
                    branchCreated: wt.branchCreated,
                    headSha: wt.headSha,
                    setupSummary: formatWorktreeSetupSummary(wt.setup),
                };
            }

            let result: SpawnSessionResult;
            try {
                result = await spawnSession({ directory: targetDirectory, sessionId, machineId, approvedNewDirectoryCreation, agent, permissionMode, modelMode, effortLevel, fastMode: typeof fastMode === 'boolean' ? fastMode : undefined, codexServiceTier, codexContextLimits, environmentVariables, token, resumeClaudeSessionId, resumeCodexThreadId, resumeAgyConversationId, parentSessionId, forkedFromMessageId, isSideChat, hubSessionId: typeof hubSessionId === 'string' ? hubSessionId : undefined, title: typeof title === 'string' ? title : undefined });
            } catch (error) {
                await cleanupWorktree();
                throw error;
            }

            switch (result.type) {
                case 'success':
                    logger.debug(`[API MACHINE] Spawned session ${result.sessionId}`);
                    return {
                        type: 'success',
                        sessionId: result.sessionId,
                        ...(createdWorktree
                            ? {
                                directory: targetDirectory,
                                worktreeBranch: createdWorktree.branch,
                                worktreeHeadSha: createdWorktree.headSha,
                                ...(createdWorktree.setupSummary ? { worktreeSetupSummary: createdWorktree.setupSummary } : {}),
                            }
                            : {}),
                    };

                case 'requestToApproveDirectoryCreation':
                    await cleanupWorktree();
                    logger.debug(`[API MACHINE] Requesting directory creation approval for: ${result.directory}`);
                    return { type: 'requestToApproveDirectoryCreation', directory: result.directory };

                case 'error':
                    await cleanupWorktree();
                    throw new Error(result.errorMessage);
            }
        };
        this.rpcHandlerManager.registerHandler('spawn-lmc-session', spawnSessionHandler);
        this.rpcHandlerManager.registerHandler('shared-runtime', sharedRuntimeHandler(this.machine.id, this.token, spawnSession, isSessionRunning, getTotalLiveSessions, stopSession));
        this.rpcHandlerManager.registerHandler('shared-projects', sharedProjectsHandler());
        this.rpcHandlerManager.registerHandler('shared-ssh', sharedSshHandler(this.token));
        this.rpcHandlerManager.registerHandler('host-network-env', hostNetworkEnvHandler());
        this.rpcHandlerManager.registerHandler('shared-member-migrate', sharedMemberMigrateHandler(stopSession));
        this.rpcHandlerManager.registerHandler('spawn-happy-session', spawnSessionHandler);

        this.syncResumeSessionRpcRegistration();

        // Register stop session handler
        this.rpcHandlerManager.registerHandler('stop-session', (params: any) => {
            const { sessionId } = params || {};

            if (!sessionId) {
                throw new Error('Session ID is required');
            }

            const success = stopSession(sessionId);
            if (!success) {
                throw new Error('Session not found or failed to stop');
            }

            logger.debug(`[API MACHINE] Stopped session ${sessionId}`);
            return { message: 'Session stopped' };
        });

        // Register Claude session fork handlers (used by app-side fork /
        // duplicate flows). These take the source session's working
        // directory and underlying Claude UUID, copy the on-disk JSONL
        // — optionally truncated at a chosen message — and return the new
        // Claude UUID. The caller then spawns a fresh LMC session with
        // `resumeClaudeSessionId` set so `claude --resume <newUuid>`
        // continues the conversation.
        this.rpcHandlerManager.registerHandler('claude-fork-session', async (params: any) => {
            const { directory, claudeSessionId, sharedAccountId } = params || {};
            if (typeof directory !== 'string' || directory.length === 0) {
                throw new Error('directory is required');
            }
            if (typeof claudeSessionId !== 'string' || !UUID_RE.test(claudeSessionId)) {
                throw new Error('claudeSessionId must be a valid UUID');
            }
            const claudeHomeOverride = resolveSharedAccountForkProfileDir(sharedAccountId, 'claude-home');
            try {
                const newClaudeSessionId = await claudeForkSession(getProjectPath(directory, claudeHomeOverride), claudeSessionId);
                return { type: 'success', newClaudeSessionId };
            } catch (error) {
                if (error instanceof ForkSourceMissingError) {
                    throw new Error('Claude session file not found on this machine');
                }
                throw error;
            }
        });

        // List user-text rewind points directly from the on-disk JSONL.
        // The server-side session log misses claudeUuid for messages typed
        // live in the app (legacy `sentFrom: 'web'` path); disk is the
        // source of truth and carries the right uuids for every message.
        this.rpcHandlerManager.registerHandler('claude-list-rewind-points', async (params: any) => {
            const { directory, claudeSessionId, sharedAccountId } = params || {};
            if (typeof directory !== 'string' || directory.length === 0) {
                throw new Error('directory is required');
            }
            if (typeof claudeSessionId !== 'string' || !UUID_RE.test(claudeSessionId)) {
                throw new Error('claudeSessionId must be a valid UUID');
            }
            const claudeHomeOverride = resolveSharedAccountForkProfileDir(sharedAccountId, 'claude-home');
            try {
                const points = await listClaudeRewindPoints(getProjectPath(directory, claudeHomeOverride), claudeSessionId);
                return { type: 'success', points };
            } catch (error) {
                if (error instanceof ForkSourceMissingError) {
                    throw new Error('Claude session file not found on this machine');
                }
                throw error;
            }
        });

        this.rpcHandlerManager.registerHandler('claude-duplicate-session', async (params: any) => {
            const { directory, claudeSessionId, cutAfterUuid, sharedAccountId } = params || {};
            if (typeof directory !== 'string' || directory.length === 0) {
                throw new Error('directory is required');
            }
            if (typeof claudeSessionId !== 'string' || !UUID_RE.test(claudeSessionId)) {
                throw new Error('claudeSessionId must be a valid UUID');
            }
            if (typeof cutAfterUuid !== 'string' || !UUID_RE.test(cutAfterUuid)) {
                throw new Error('cutAfterUuid must be a valid UUID');
            }
            const claudeHomeOverride = resolveSharedAccountForkProfileDir(sharedAccountId, 'claude-home');
            try {
                const newClaudeSessionId = await claudeForkAndTruncateSession(
                    getProjectPath(directory, claudeHomeOverride),
                    claudeSessionId,
                    cutAfterUuid,
                );
                return { type: 'success', newClaudeSessionId };
            } catch (error) {
                if (error instanceof ForkSourceMissingError) {
                    throw new Error('Claude session file not found on this machine');
                }
                if (error instanceof ForkTruncateUuidNotFoundError) {
                    throw new Error(
                        'The chosen rewind point is no longer present in the source session — try forking without truncation',
                    );
                }
                throw error;
            }
        });

        this.rpcHandlerManager.registerHandler('codex-fork-thread', async (params: any) => {
            const directory = requireNonEmptyString(params?.directory, 'directory');
            const codexThreadId = requireNonEmptyString(params?.codexThreadId, 'codexThreadId');
            const codexHomeOverride = resolveSharedAccountForkProfileDir(params?.sharedAccountId, 'codex-home');

            const result = await withCodexAppServerClient(
                (client) => forkCodexThread(client, {
                    threadId: codexThreadId,
                    cwd: directory,
                }),
                codexHomeOverride ? { extraEnv: { CODEX_HOME: codexHomeOverride } } : undefined,
            );
            return result;
        });

        this.rpcHandlerManager.registerHandler('codex-list-rewind-points', async (params: any) => {
            const codexThreadId = requireNonEmptyString(params?.codexThreadId, 'codexThreadId');
            const codexHomeOverride = resolveSharedAccountForkProfileDir(params?.sharedAccountId, 'codex-home');

            return withCodexAppServerClient(async (client) => {
                const { thread } = await client.readThread({
                    threadId: codexThreadId,
                    includeTurns: true,
                });
                return {
                    type: 'success',
                    points: listCodexRewindPoints(thread),
                };
            }, codexHomeOverride ? { extraEnv: { CODEX_HOME: codexHomeOverride } } : undefined);
        });

        this.rpcHandlerManager.registerHandler('codex-duplicate-thread', async (params: any) => {
            const directory = requireNonEmptyString(params?.directory, 'directory');
            const codexThreadId = requireNonEmptyString(params?.codexThreadId, 'codexThreadId');
            const cutAfterItemId = requireNonEmptyString(params?.cutAfterItemId, 'cutAfterItemId');
            const codexHomeOverride = resolveSharedAccountForkProfileDir(params?.sharedAccountId, 'codex-home');

            try {
                return await withCodexAppServerClient(
                    (client) => forkCodexThread(client, {
                        threadId: codexThreadId,
                        cwd: directory,
                        cutAfterItemId,
                    }),
                    codexHomeOverride ? { extraEnv: { CODEX_HOME: codexHomeOverride } } : undefined,
                );
            } catch (error) {
                if (error instanceof CodexForkRewindPointNotFoundError) {
                    throw new Error(
                        'The chosen rewind point is no longer present in the source Codex thread — try forking without truncation',
                    );
                }
                throw error;
            }
        });

        this.rpcHandlerManager.registerHandler('agy-list-rewind-points', async (params: any) => {
            const agyConversationId = requireNonEmptyString(params?.agyConversationId, 'agyConversationId');
            const agyHomeOverride = resolveSharedAccountForkProfileDir(params?.sharedAccountId, 'agy-home');
            try {
                const points = listAgyRewindPoints({
                    agyConversationId,
                    ...(agyHomeOverride ? { agyHomeDir: join(agyHomeOverride, '.gemini', 'antigravity-cli') } : {}),
                });
                return { type: 'success', points };
            } catch (error) {
                if (error instanceof AgyForkSourceMissingError) {
                    throw new Error(error.message);
                }
                throw error;
            }
        });

        this.rpcHandlerManager.registerHandler('agy-fork-session', async (params: any) => {
            const directory = requireNonEmptyString(params?.directory, 'directory');
            const agyConversationId = requireNonEmptyString(params?.agyConversationId, 'agyConversationId');
            const cutAfterMessageId = params?.cutAfterMessageId === undefined || params?.cutAfterMessageId === null
                ? undefined
                : requireNonEmptyString(params.cutAfterMessageId, 'cutAfterMessageId');
            const agyHomeOverride = resolveSharedAccountForkProfileDir(params?.sharedAccountId, 'agy-home');
            const env = agyHomeOverride
                ? {
                    ...sanitizeSessionEnvironment(process.env),
                    HOME: agyHomeOverride,
                    ...(process.platform === 'win32' ? { USERPROFILE: agyHomeOverride } : {}),
                }
                : undefined;

            try {
                return await forkAgySession({
                    cwd: directory,
                    agyConversationId,
                    ...(cutAfterMessageId ? { messageId: cutAfterMessageId } : {}),
                    ...(env ? { env } : {}),
                });
            } catch (error) {
                if (
                    error instanceof AgyForkSourceMissingError
                    || error instanceof AgyForkUnsupportedError
                    || error instanceof AgyForkRewindPointNotFoundError
                ) {
                    throw new Error(error.message);
                }
                throw error;
            }
        });

        this.rpcHandlerManager.registerHandler('agy-conversations', async (params: any) => {
            const action = params?.action;
            if (action !== 'list' && action !== 'compact' && action !== 'clean') {
                throw new Error('action must be one of list, compact, or clean');
            }
            const request: AgyConversationsRequest = {
                action,
                ...(typeof params?.limit === 'number' ? { limit: params.limit } : {}),
                ...(params?.sort === 'size' || params?.sort === 'age' ? { sort: params.sort } : {}),
                ...(typeof params?.dryRun === 'boolean' ? { dryRun: params.dryRun } : {}),
                ...(typeof params?.deleteBackups === 'boolean' ? { deleteBackups: params.deleteBackups } : {}),
                ...(typeof params?.olderThan === 'string' ? { olderThan: params.olderThan } : {}),
                ...(typeof params?.keepRecent === 'number' ? { keepRecent: params.keepRecent } : {}),
                ...(typeof params?.minSize === 'string' ? { minSize: params.minSize } : {}),
                ...(Array.isArray(params?.ids) ? { ids: params.ids } : {}),
            };
            return runAgyConversationsMaintenance(request);
        });

        // Register stop daemon handler
        this.rpcHandlerManager.registerHandler('stop-daemon', () => {
            logger.debug('[API MACHINE] Received stop-daemon RPC request');

            // Trigger shutdown callback after a delay
            setTimeout(() => {
                logger.debug('[API MACHINE] Initiating daemon shutdown from RPC');
                requestShutdown();
            }, 100);

            return { message: 'Daemon stop request acknowledged, starting shutdown sequence...' };
        });
    }

    private syncResumeSessionRpcRegistration(): void {
        const method = 'resume-happy-session';

        if (this.resumeSessionHandler) {
            if (!this.rpcHandlerManager.hasHandler(method)) {
                this.rpcHandlerManager.registerHandler(method, async (params: any) => {
                    const { sessionId, model, effort, permissionMode, codexServiceTier, codexContextLimits } = params || {};

                    if (!sessionId || typeof sessionId !== 'string') {
                        throw new Error('Session ID is required');
                    }

                    const handler = this.resumeSessionHandler;
                    if (!handler) {
                        throw new Error('Resume session handler not available');
                    }

                    const normalizedEffort = typeof effort === 'string' && effort.trim() ? effort.trim() : undefined;
                    validateCodexServiceTier(codexServiceTier);
                    if (codexContextLimits !== undefined) validateCodexContextLimits(codexContextLimits);
                    const result = await handler(sessionId, { model, effort: normalizedEffort, permissionMode, codexServiceTier, codexContextLimits });
                    switch (result.type) {
                        case 'success':
                            return { type: 'success', sessionId: result.sessionId };
                        case 'requestToApproveDirectoryCreation':
                            return result;
                        case 'error':
                            throw new Error(result.errorMessage);
                    }
                });
            }
            return;
        }

        if (this.rpcHandlerManager.hasHandler(method)) {
            this.rpcHandlerManager.unregisterHandler(method);
        }
    }

    /**
     * Static facts the daemon knows about itself (capabilities, version, paths).
     * Registration only creates a machine; the server hands an existing one back
     * untouched, so a daemon upgrade never reaches the app unless we merge these
     * in ourselves on every connect.
     */
    declareMetadata(values: Partial<MachineMetadata>) {
        this.declaredMetadata = values;
    }

    private async syncDeclaredMetadata() {
        const declared = this.declaredMetadata;
        if (!declared) return;
        const current = (this.machine.metadata || {}) as Record<string, unknown>;
        const stale = Object.keys(declared).some(key => JSON.stringify(current[key]) !== JSON.stringify((declared as Record<string, unknown>)[key]));
        if (!stale) return;
        try {
            await this.updateMachineMetadata(metadata => ({ ...(metadata || {} as any), ...declared }));
        } catch (error) {
            logger.debug('[API MACHINE] Failed to publish declared metadata:', error);
        }
    }

    /**
     * Update machine metadata
     */
    async updateMachineMetadata(handler: (metadata: MachineMetadata | null) => MachineMetadata): Promise<void> {
        await backoff(async () => {
            const updated = handler(this.machine.metadata);

            const answer = await this.socket.emitWithAck('machine-update-metadata', {
                machineId: this.machine.id,
                metadata: encodeBase64(encrypt(this.machine.encryptionKey, this.machine.encryptionVariant, updated)),
                expectedVersion: this.machine.metadataVersion
            });

            if (answer.result === 'success') {
                this.machine.metadata = decrypt(this.machine.encryptionKey, this.machine.encryptionVariant, decodeBase64(answer.metadata));
                this.machine.metadataVersion = answer.version;
                logger.debug('[API MACHINE] Metadata updated successfully');
            } else if (answer.result === 'version-mismatch') {
                if (answer.version > this.machine.metadataVersion) {
                    this.machine.metadataVersion = answer.version;
                    this.machine.metadata = decrypt(this.machine.encryptionKey, this.machine.encryptionVariant, decodeBase64(answer.metadata));
                }
                throw new Error('Metadata version mismatch'); // Triggers retry
            }
        });
    }

    /**
     * Update daemon state (runtime info) - similar to session updateAgentState
     * Simplified without lock - relies on backoff for retry
     */
    async updateDaemonState(handler: (state: DaemonState | null) => DaemonState): Promise<void> {
        await backoff(async () => {
            const updated = handler(this.machine.daemonState);

            const answer = await this.socket.emitWithAck('machine-update-state', {
                machineId: this.machine.id,
                daemonState: encodeBase64(encrypt(this.machine.encryptionKey, this.machine.encryptionVariant, updated)),
                expectedVersion: this.machine.daemonStateVersion
            });

            if (answer.result === 'success') {
                this.machine.daemonState = decrypt(this.machine.encryptionKey, this.machine.encryptionVariant, decodeBase64(answer.daemonState));
                this.machine.daemonStateVersion = answer.version;
                logger.debug('[API MACHINE] Daemon state updated successfully');
            } else if (answer.result === 'version-mismatch') {
                if (answer.version > this.machine.daemonStateVersion) {
                    this.machine.daemonStateVersion = answer.version;
                    this.machine.daemonState = decrypt(this.machine.encryptionKey, this.machine.encryptionVariant, decodeBase64(answer.daemonState));
                }
                throw new Error('Daemon state version mismatch'); // Triggers retry
            }
        });
    }

    connect() {
        const serverUrl = configuration.serverUrl.replace(/^http/, 'ws');
        logger.debug(`[API MACHINE] Connecting to ${serverUrl}`);

        this.socket = io(serverUrl, {
            transports: ['websocket'],
            auth: {
                token: this.token,
                clientType: 'machine-scoped' as const,
                collaborationProtocol: 1,
                machineId: this.machine.id,
                lmcClient: `cli-daemon/${configuration.currentCliVersion}`
            },
            path: '/v1/updates',
            reconnection: false,
        });

        this.stopQuotaHistory?.();
        this.stopQuotaHistory = startQuotaHistory(this.machine.id, async sample => {
            if (!this.socket.connected) return false;
            try { return (await this.socket.timeout(10_000).emitWithAck('quota-observation-v1', sample)).success === true; } catch { return false; }
        });
        this.socket.on('connect', () => {
            if (this.closed) { this.socket.close(); return; }
            if (this.reconnectTimeout) {
                clearTimeout(this.reconnectTimeout);
                this.reconnectTimeout = null;
            }
            logger.debug('[API MACHINE] Connected to server');

            if (this.reconnectInterval) {
                clearInterval(this.reconnectInterval);
                this.reconnectInterval = null;
            }

            this.updateDaemonState((state) => ({
                ...state,
                status: 'running',
                pid: process.pid,
                httpPort: this.machine.daemonState?.httpPort,
                startedAt: Date.now()
            }));

            void this.syncDeclaredMetadata();
            this.rpcHandlerManager.onSocketConnect(this.socket);
            this.syncResumeSessionRpcRegistration();
            this.startKeepAlive();
        });

        this.socket.on('disconnect', (reason) => {
            logger.debug(`[API MACHINE] Disconnected from server — reason: ${reason}`);
            this.rpcHandlerManager.onSocketDisconnect();
            this.stopKeepAlive();
            this.startSmartReconnect();
        });

        // Single consolidated RPC handler
        this.socket.on('rpc-request', async (data: { method: string, params: string }, callback: (response: string) => void) => {
            logger.debugLargeJson(`[API MACHINE] Received RPC request:`, data);
            callback(await this.rpcHandlerManager.handleRequest(data));
        });

        // Handle update events from server
        this.socket.on('update', (data: Update) => {
            // Machine clients should only care about machine updates
            if (data.body.t === 'update-machine' && (data.body as UpdateMachineBody).machineId === this.machine.id) {
                // Handle machine metadata or daemon state updates from other clients (e.g., mobile app)
                const update = data.body as UpdateMachineBody;

                if (update.metadata) {
                    logger.debug('[API MACHINE] Received external metadata update');
                    this.machine.metadata = decrypt(this.machine.encryptionKey, this.machine.encryptionVariant, decodeBase64(update.metadata.value));
                    this.machine.metadataVersion = update.metadata.version;
                }

                if (update.daemonState) {
                    logger.debug('[API MACHINE] Received external daemon state update');
                    this.machine.daemonState = decrypt(this.machine.encryptionKey, this.machine.encryptionVariant, decodeBase64(update.daemonState.value));
                    this.machine.daemonStateVersion = update.daemonState.version;
                }
            } else {
                logger.debug(`[API MACHINE] Received unknown update type: ${(data.body as any).t}`);
            }
        });

        this.socket.on('connect_error', (error) => {
            logger.debug(`[API MACHINE] Connection error: ${error.message}`);
            this.startSmartReconnect();
        });

        this.socket.io.on('error', (error: any) => {
            logger.debug('[API MACHINE] Socket error:', error);
        });
    }

    private sendKeepAlive() {
        const payload = {
            machineId: this.machine.id,
            time: Date.now()
        };
        if (process.env.DEBUG) {
            logger.debugLargeJson(`[API MACHINE] Emitting machine-alive`, payload);
        }
        this.socket.emit('machine-alive', payload);

        // Re-detect CLI availability and push metadata update if changed
        const newAvailability = detectCLIAvailability();
        const prev = this.lastKnownCLIAvailability;
        const newResumeSupport = detectResumeSupport();
        const prevResume = this.lastKnownResumeSupport;
        // Every detected CLI has to be compared here. A key left out is never
        // republished after startup, so installing or removing that agent goes
        // unnoticed for the life of the daemon — and the app hides agents it is
        // not told about.
        const cliAvailabilityChanged = !prev
            || prev.claude !== newAvailability.claude
            || prev.codex !== newAvailability.codex
            || prev.gemini !== newAvailability.gemini
            || prev.openclaw !== newAvailability.openclaw
            || prev.agy !== newAvailability.agy;
        const resumeSupportChanged = !prevResume
            || prevResume.rpcAvailable !== newResumeSupport.rpcAvailable
            || prevResume.happyAgentAuthenticated !== newResumeSupport.happyAgentAuthenticated;

        if (cliAvailabilityChanged || resumeSupportChanged) {
            this.lastKnownCLIAvailability = newAvailability;
            this.lastKnownResumeSupport = newResumeSupport;
            this.updateMachineMetadata((metadata) => ({
                ...(metadata || {} as any),
                cliAvailability: newAvailability,
                resumeSupport: { ...newResumeSupport, rpcAvailable: !!this.resumeSessionHandler },
            })).catch((err) => {
                logger.debug('[API MACHINE] Failed to update machine capabilities:', err);
            });
        }
    }

    private startKeepAlive() {
        this.stopKeepAlive();
        this.sendKeepAlive();
        this.keepAliveInterval = setInterval(() => {
            this.sendKeepAlive();
        }, 20000);
        logger.debug('[API MACHINE] Keep-alive started (20s interval)');
    }

    private startSmartReconnect() {
        if (this.closed || this.reconnectInterval) return;

        this.reconnectInterval = setInterval(() => {
            if (this.closed || (this.socket.connected && this.socket.active)) {
                clearInterval(this.reconnectInterval!);
                this.reconnectInterval = null;
                return;
            }
            if (!shouldReconnect()) {
                logger.debug('[API MACHINE] Still not ready to reconnect');
                return;
            }
            logger.debug('[API MACHINE] Attempting reconnect');
            reconnectSocketIfIdle(this.socket);
        }, 3000);

        if (shouldReconnect()) {
            logger.debug('[API MACHINE] Network up + lid open — reconnecting in 1s');
            this.reconnectTimeout = setTimeout(() => {
                this.reconnectTimeout = null;
                if (!this.closed && shouldReconnect()) reconnectSocketIfIdle(this.socket);
            }, 1000);
        }
    }

    private stopKeepAlive() {
        if (this.keepAliveInterval) {
            clearInterval(this.keepAliveInterval);
            this.keepAliveInterval = null;
            logger.debug('[API MACHINE] Keep-alive stopped');
        }
    }

    shutdown() {
        this.closed = true;
        if (this.reconnectTimeout) {
            clearTimeout(this.reconnectTimeout);
            this.reconnectTimeout = null;
        }
        this.stopQuotaHistory?.();
        logger.debug('[API MACHINE] Shutting down');
        this.stopKeepAlive();
        if (this.reconnectInterval) {
            clearInterval(this.reconnectInterval);
            this.reconnectInterval = null;
        }
        if (this.socket) {
            this.socket.close();
            logger.debug('[API MACHINE] Socket closed');
        }
    }
}
