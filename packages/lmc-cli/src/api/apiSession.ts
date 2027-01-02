import { MissingSessionBackoff } from '@/modules/common/missingSessionBackoff';
import { isBackgroundWorker } from '@/modules/orchestration/roles';
import { reconnectSocketIfIdle } from './reconnectSocket';
import { OrphanedQueueScan, ORPHAN_RECOVERY_MAX_PAGES, type HistoryRow } from './orphanedQueueRecovery';
import { writeAttachmentParts } from '@/modules/common/attachmentParts';
import { FileAssetInbox, publishFileAsset, type FileAssetPort, type OwnerFileKey } from '@/modules/common/fileAssets';
import { FilePublications, type FilePublicationStartOptions } from '@/modules/common/filePublications';
import { readSpecialistBirthFromEnv } from '@/modules/yulor/specialistRuntime';
import { isLocalPublicationRequest } from '@/modules/common/fileDelivery';
import { resolveResourceFile } from '@/modules/common/resourceFiles';
import { isAbsoluteAnyOsPath, stagePersonalPcFileForPublish } from '@/modules/common/personalPcFileFallback';
import { FileShares, type ShareFileInput } from '@/modules/common/fileShares';
import type { PendingAttachment } from '@/utils/MessageQueue2';
import { ResourceReview } from '@/modules/common/resourceReview';
import { searchSessionResources } from '@/modules/common/resourceSearch';
import { join as joinResourcePath } from 'node:path';
import { logger } from '@/ui/logger'
import { getSharedRuntime, authorizeSharedRuntimeRpc, handleSharedRuntimeAuthError } from '@/daemon/sharedRuntime';
import { notifyDaemonSessionActivity } from '@/daemon/controlClient';
import { createSessionActivityReporter } from '@/daemon/engineConcurrency';
import { isMetadataPeerIsolated } from '@/daemon/peerSessionAwareness';
import { EventEmitter } from 'node:events'
import { io, Socket } from 'socket.io-client'
import { AgentState, ClientToServerEvents, FileEventMessage, FileEventMessageSchema, Metadata, ServerToClientEvents, Session, Update, UserMessage, UserMessageSchema, Usage } from './types'
import { decodeBase64, decryptBlob, decrypt, encodeBase64, encrypt, encryptBlob } from './encryption';
import { createBlockRegistrar } from '@/modules/interactive/interactiveBlocks';
import { readPersistedSessions } from '@/persistence';
import { backoff, delay } from '@/utils/time';
import { configuration } from '@/configuration';
import { RawJSONLines } from '@/claude/types';
import { randomUUID, createHash } from 'node:crypto';
import { AsyncLock } from '@/utils/lock';
import { deriveKey } from '@/utils/deriveKey';
import { RpcHandlerManager } from './rpc/RpcHandlerManager';
import { registerCommonHandlers } from '../modules/common/registerCommonHandlers';
import { calculateCost } from '@/utils/pricing';
import { shouldReconnect } from '@/utils/lidState';
import { createEnvelope, savedFileEnvelope, type CreateEnvelopeOptions, type SessionEnvelope, type SessionTurnEndStatus } from 'lmc-wire';
import {
    closeClaudeTurnWithStatus,
    mapClaudeLogMessageToSessionEnvelopes,
    type ClaudeSessionProtocolState,
} from '@/claude/utils/sessionProtocolMapper';
import { InvalidateSync } from '@/utils/sync';
import axios from 'axios';
import { UsageOutbox, claudeUsageRecord, agyUsageRecord } from './usageAnalytics';
import { deriveProjectKey, loadOrCreateLocalProjectSalt, resolveCanonicalProjectRoot } from './projectKey';
import { readCredentials } from '@/persistence';
import {
    classifyClusterHealthError,
    createClusterTurnSyncer,
    locateClusterNativeSourceFile,
    reportClusterHealthSignal,
    resolveClusterEnginePaths,
    type ClusterTurnSyncer,
} from '@/daemon/clusterTurnDeltaSync';
import os from 'node:os';

/**
 * ACP (Agent Communication Protocol) message data types.
 * This is the unified format for all agent messages - CLI adapts each provider's format to ACP.
 */
export type ACPMessageData =
    // Core message types
    | { type: 'message'; message: string }
    | { type: 'reasoning'; message: string }
    | { type: 'thinking'; text: string }
    // Tool interactions
    | { type: 'tool-call'; callId: string; name: string; input: unknown; id: string }
    | { type: 'tool-result'; callId: string; output: unknown; id: string; isError?: boolean }
    // File operations
    | { type: 'file-edit'; description: string; filePath: string; diff?: string; oldContent?: string; newContent?: string; id: string }
    // Terminal/command output
    | { type: 'terminal-output'; data: string; callId: string }
    // Task lifecycle events
    | { type: 'task_started'; id: string }
    | { type: 'task_complete'; id: string }
    | { type: 'turn_aborted'; id: string }
    // Permissions
    | { type: 'permission-request'; permissionId: string; toolName: string; description: string; options?: unknown }
    // Usage/metrics
    | { type: 'token_count';[key: string]: unknown };

export type ACPProvider = 'gemini' | 'codex' | 'claude' | 'opencode';

/** Mail uses a stable identity and waits for storage, never for a model turn. */
export interface SessionMessageDelivery { localId: string; timeoutMs?: number }

type V3SessionMessage = {
    id: string;
    seq: number;
    content: { t: 'encrypted'; c: string };
    localId: string | null;
    createdAt: number;
    updatedAt: number;
};

type V3GetSessionMessagesResponse = {
    messages: V3SessionMessage[];
    hasMore: boolean;
    direction?: 'forward' | 'backward';
};

type V3PostSessionMessagesResponse = {
    messages: Array<{
        id: string;
        seq: number;
        localId: string | null;
        createdAt: number;
        updatedAt: number;
    }>;
};

type AttachmentUploadResult = {
    ref: string;
    uploadUrl: string;
    method?: 'PUT' | 'POST';
    formFields?: Record<string, string>;
};

export type LocalImageAttachment = {
    data: Uint8Array;
    mimeType: string;
    name: string;
};

const ALLOWED_AGENT_MODE_PERMISSIONS = new Set([
    'default',
    'acceptEdits',
    'plan',
    'bypassPermissions',
    'yolo',
    'read-only',
    'safe-yolo',
    'auto',
]);

function parseSetAgentModesPatch(input: unknown): {
    permissionMode?: string | null;
    modelMode?: string | null;
    effortLevel?: string | null;
    fastMode?: boolean | null;
} {
    if (!isRecord(input) || Array.isArray(input)) {
        throw new Error('Invalid set-agent-modes payload');
    }
    const patch: {
        permissionMode?: string | null;
        modelMode?: string | null;
        effortLevel?: string | null;
        fastMode?: boolean | null;
    } = {};
    if ('permissionMode' in input && input.permissionMode !== undefined) {
        if (input.permissionMode === null) {
            patch.permissionMode = null;
        } else if (typeof input.permissionMode === 'string' && ALLOWED_AGENT_MODE_PERMISSIONS.has(input.permissionMode)) {
            patch.permissionMode = input.permissionMode;
        } else {
            throw new Error('Unsupported permissionMode');
        }
    }
    if ('modelMode' in input && input.modelMode !== undefined) {
        if (input.modelMode === null) {
            patch.modelMode = null;
        } else if (typeof input.modelMode === 'string' && input.modelMode.trim().length > 0 && input.modelMode.length <= 128) {
            patch.modelMode = input.modelMode;
        } else {
            throw new Error('Invalid modelMode');
        }
    }
    if ('effortLevel' in input && input.effortLevel !== undefined) {
        if (input.effortLevel === null) {
            patch.effortLevel = null;
        } else if (typeof input.effortLevel === 'string' && input.effortLevel.trim().length > 0 && input.effortLevel.length <= 64) {
            patch.effortLevel = input.effortLevel;
        } else {
            throw new Error('Invalid effortLevel');
        }
    }
    if ('fastMode' in input && input.fastMode !== undefined) {
        if (input.fastMode === null || typeof input.fastMode === 'boolean') {
            patch.fastMode = input.fastMode;
        } else {
            throw new Error('Invalid fastMode');
        }
    }
    return patch;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

function extensionForImageMime(mimeType: string): string {
    switch (mimeType.toLowerCase()) {
        case 'image/jpeg':
        case 'image/jpg':
            return 'jpg';
        case 'image/gif':
            return 'gif';
        case 'image/webp':
            return 'webp';
        case 'image/png':
        default:
            return 'png';
    }
}

function extractLocalTranscriptImageAttachments(body: RawJSONLines): LocalImageAttachment[] {
    if (body.type !== 'user' || body.isMeta || body.isSidechain) {
        return [];
    }

    const content = (body as { message?: { content?: unknown } }).message?.content;
    if (!Array.isArray(content)) {
        return [];
    }

    // Tool results are user-role messages from Claude's protocol, but they
    // represent agent tool lifecycle, not human multimodal input.
    if (content.some((block) => isRecord(block) && block.type === 'tool_result')) {
        return [];
    }

    const attachments: LocalImageAttachment[] = [];
    for (const block of content) {
        if (!isRecord(block) || block.type !== 'image') {
            continue;
        }
        const source = block.source;
        if (!isRecord(source) || source.type !== 'base64' || typeof source.data !== 'string') {
            continue;
        }

        const data = decodeBase64(source.data);
        if (data.length === 0) {
            continue;
        }

        const mimeType = typeof source.media_type === 'string' && source.media_type.startsWith('image/')
            ? source.media_type
            : 'image/png';
        const index = attachments.length + 1;
        attachments.push({
            data,
            mimeType,
            name: `claude-image-${index}.${extensionForImageMime(mimeType)}`,
        });
    }

    return attachments;
}

function escapeMultipartValue(value: string): string {
    return value.replaceAll('\r', '').replaceAll('\n', '').replaceAll('"', '%22');
}

function buildMultipartUploadBody(
    fields: Record<string, string> | undefined,
    data: Uint8Array,
): { body: Buffer; boundary: string } {
    const boundary = `----happy-cli-${randomUUID()}`;
    const chunks: Buffer[] = [];

    for (const [key, value] of Object.entries(fields ?? {})) {
        chunks.push(Buffer.from(
            `--${boundary}\r\n`
            + `Content-Disposition: form-data; name="${escapeMultipartValue(key)}"\r\n\r\n`
            + `${value}\r\n`,
            'utf8',
        ));
    }

    chunks.push(Buffer.from(
        `--${boundary}\r\n`
        + 'Content-Disposition: form-data; name="file"; filename="blob"\r\n'
        + 'Content-Type: application/octet-stream\r\n\r\n',
        'utf8',
    ));
    chunks.push(Buffer.from(data));
    chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'));

    return {
        body: Buffer.concat(chunks),
        boundary,
    };
}

export const MAX_CONSECUTIVE_SOCKET_AUTH_ERRORS = 5;

const PERMANENT_SOCKET_AUTH_ERROR_RE = /^(?:Invalid authentication token|Authentication required|Invalid token|Session revoked|Account disabled)(?:[:\s].*)?$/i;

/**
 * Distinguishes deterministic server authentication rejections (revoked or
 * rotated session credential) from transient network/gateway errors so an
 * orphaned session runner stops looping instead of spamming logs forever.
 */
export function isPermanentSocketAuthError(error: unknown): boolean {
    const msg = (error instanceof Error ? error.message : typeof error === 'string' ? error : '').trim();
    return msg.length > 0 && PERMANENT_SOCKET_AUTH_ERROR_RE.test(msg);
}

export class ApiSessionClient extends EventEmitter {
    private hubRequestHandler: ((id: string, tool: string, input: unknown) => Promise<boolean>) | null = null;
    private readonly token: string;
    readonly sessionId: string;
    private metadata: Metadata | null;
    private lastKeepAliveThinking = false;
    private clusterSyncer: ClusterTurnSyncer | null | undefined;
    /** Trips the 3D engine/pool breaker on network/region/auth/quota/rate-limit errors surfaced by a cluster-managed engine (non-blocking). */
    private reportClusterHealth(message: string): void {
        const run = getSharedRuntime();
        if (!run || run.sessionId !== this.sessionId || run.clusterManaged !== true) return;
        const kind = classifyClusterHealthError(message);
        if (!kind) return;
        const isPoolScoped = kind === 'auth_failed' || kind === 'quota_exhausted' || kind === 'rate_limited';
        const poolId = isPoolScoped && typeof run.metadata.clusterPoolId === 'string' ? run.metadata.clusterPoolId : undefined;
        reportClusterHealthSignal({
            serverUrl: configuration.serverUrl,
            token: run.token,
            kind,
            machineId: run.machineId,
            engine: run.engine,
            ...(poolId ? { poolId } : {}),
        });
    }
    /** Lazily builds the cluster turn syncer for cluster-managed shared runtimes (null otherwise). */
    private clusterTurnSyncer(): ClusterTurnSyncer | null {
        if (this.clusterSyncer !== undefined) return this.clusterSyncer;
        const run = getSharedRuntime();
        if (!run || run.sessionId !== this.sessionId || !(run.clusterManaged === true || (run.clusterLeaseEpoch ?? 0) > 0)) {
            this.clusterSyncer = null;
            return null;
        }
        const engine = run.engine;
        const workspaceDir = process.cwd();
        const enginePaths = resolveClusterEnginePaths({
            engine,
            workspaceDir,
            homeDir: os.homedir(),
            accountId: run.accountId,
            lmcHomeDir: configuration.lmcHomeDir,
        });
        this.clusterSyncer = createClusterTurnSyncer({
            serverUrl: configuration.serverUrl,
            token: run.token,
            sessionId: this.sessionId,
            keyBase64: run.key,
            leaseEpoch: run.clusterLeaseEpoch ?? 1,
            engine,
            cursorDir: enginePaths.cursorDir,
            tempDir: enginePaths.tempDir,
            resolveNative: () => {
                const meta = (this.metadata ?? {}) as Record<string, unknown>;
                const rawId = engine === 'claude' ? meta.claudeSessionId : engine === 'codex' ? meta.codexThreadId : meta.agyConversationId;
                if (typeof rawId !== 'string' || !rawId) return null;
                const located = locateClusterNativeSourceFile({
                    engine,
                    nativeSessionId: rawId,
                    workspaceDir,
                    homeDir: os.homedir(),
                    accountId: run.accountId,
                    lmcHomeDir: configuration.lmcHomeDir,
                });
                return located ? { nativeSessionId: rawId, filePath: located.absPath, ...(located.codexRelPath ? { codexRelPath: located.codexRelPath } : {}) } : null;
            },
        });
        return this.clusterSyncer;
    }
    private metadataVersion: number;
    private metadataSyncedFromServer: boolean;
    private agentState: AgentState | null;
    private agentStateVersion: number;
    private socket: Socket<ServerToClientEvents, ClientToServerEvents>;
    private pendingMessages: UserMessage[] = [];
    private pendingMessageCallback: ((message: UserMessage) => void) | null = null;
    private incomingDeliveries = new Set<Promise<void>>();

    async waitForIncomingDelivery(): Promise<void> {
        while (this.incomingDeliveries.size) await Promise.all([...this.incomingDeliveries]);
    }
    private pendingFileEvents: FileEventMessage[] = [];
    private pendingFileEventCallback: ((data: FileEventMessage) => void) | null = null;
    private blobKey: Uint8Array | null = null;
    private fileAssetPort: FileAssetPort | null = null;
    private fileAssetInbox: FileAssetInbox | null = null;
    private filePublications: FilePublications | null = null;
    private fileShares: FileShares | null = null;
    /**
     * In-flight attachment download promises that belong to the *current*
     * (not-yet-drained) batch. Each promise resolves to the decoded blob (or
     * null on failure), so per-message ownership is intrinsic — there is no
     * shared push-array between batches that a late download could leak into.
     */
    private pendingDownloads: Promise<PendingAttachment | null>[] = [];
    readonly rpcHandlerManager: RpcHandlerManager;
    private agentStateLock = new AsyncLock();
    private metadataLock = new AsyncLock();
    private encryptionKey: Uint8Array;
    private encryptionVariant: 'legacy' | 'dataKey';
    private reconnectInterval: NodeJS.Timeout | null = null;
    private reconnectTimeout: NodeJS.Timeout | null = null;
    private resourceReview: ResourceReview;
    private closed = false;
    private persistedWorking: boolean | undefined;
    private desiredWorking: boolean | undefined;
    private runtimeWrite: Promise<void> | undefined;
    private ignoreArchiveSignal = false;
    private skipInitialMessages = false;
    private orphanRecoveryDone = false;
    private orphanRecoveryAttempts = 0;
    /** Recovered prompts wait here until the runner says it can take input. */
    private recoveredPrompts: HistoryRow[] = [];
    private recoveredPromptsReleased = false;
    private readonly selfSentUserLocalIds = new Set<string>();
    private claudeSessionProtocolState: ClaudeSessionProtocolState = {
        currentTurnId: null,
        uuidToProviderSubagent: new Map<string, string>(),
        taskPromptToSubagents: new Map<string, string[]>(),
        providerSubagentToSessionSubagent: new Map<string, string>(),
        subagentTitles: new Map<string, string>(),
        bufferedSubagentMessages: new Map<string, RawJSONLines[]>(),
        hiddenParentToolCalls: new Set<string>(),
        startedSubagents: new Set<string>(),
        activeSubagents: new Set<string>(),
    };
    /**
     * How far this client has consumed the session's message log.
     *
     * A session has one seq counter and both sides draw from it, so this must
     * only ever move over messages actually routed. It used to also be advanced
     * by this client's own POST responses, which silently dropped inbound
     * messages: a prompt sent by the app at seq 1 was skipped whenever the CLI's
     * own startup event took seq 2 and its POST returned first, because the
     * cursor then sat at 2 and both the socket's contiguity check and the next
     * fetch's after_seq looked straight past seq 1.
     */
    private lastReceivedSeq = 0;
    private recoverSharedCommands = true;
    private incomingPaused = false;
    private ownerMachineId: string | null = null;
    private ownershipLost = false;
    private authRevoked = false;
    private authRevocationProbeInFlight = false;
    private readonly sessionProbeBackoff = new MissingSessionBackoff();
    private consecutivePermanentAuthErrors = 0;
    private pendingOutbox: Array<{ content: string; localId: string }> = [];
    private messagePersistence = new Map<string, { promise: Promise<void>; resolve: () => void; reject: (error: Error) => void }>();
    private readonly sendSync: InvalidateSync;
    private readonly receiveSync: InvalidateSync;
    private readonly usageOutbox: UsageOutbox;
    private resolvedProjectInfo: { projectKey: string; canonicalPath: string } | null = null;
    private projectKeyLoading: Promise<void> | null = null;
    /** Tells this machine's daemon when a turn starts or ends, for per-engine concurrency. */
    private readonly reportActivity = createSessionActivityReporter(thinking => notifyDaemonSessionActivity(this.sessionId, thinking));

    constructor(token: string, session: Session, wrapFileKey?: (key: Uint8Array) => Promise<OwnerFileKey>) {
        super()
        this.token = token;
        this.sessionId = session.id;
        const runtime = getSharedRuntime();
        if (runtime?.resume && runtime.sessionId === session.id) this.lastReceivedSeq = runtime.seq;
        this.metadata = session.metadata;
        this.metadataVersion = session.metadataVersion;
        this.metadataSyncedFromServer = session.metadataVersion >= 0;
        this.agentState = session.agentState;
        this.agentStateVersion = session.agentStateVersion;
        this.encryptionKey = session.encryptionKey;
        this.encryptionVariant = session.encryptionVariant;
        if (wrapFileKey) {
            const fileHttp = axios.create({ baseURL: configuration.serverUrl, timeout: 60_000, headers: this.authHeaders() });
            this.fileShares = new FileShares(fileHttp, configuration.webappUrl);
            this.fileAssetPort = {
                http: fileHttp,
                sessionId: this.sessionId,
                root: () => { if (!this.metadata?.path) throw new Error('会话工作目录不可用'); return this.metadata.path; },
                wrapOwnerKey: wrapFileKey,
                rememberFileKey: (id, key) => this.fileShares!.remember(id, key),
                decryptDelivery: value => decrypt(this.encryptionKey, this.encryptionVariant, decodeBase64(value)),
                encryptReceipt: value => encodeBase64(encrypt(this.encryptionKey, this.encryptionVariant, value)),
                record: async (file, identity) => {
                    const envelope = savedFileEnvelope(file, identity);
                    await this.enqueueMessage({ role: 'session', content: envelope, meta: { sentFrom: 'cli' } }, true, { localId: identity });
                },
            };
            this.fileAssetInbox = new FileAssetInbox(this.fileAssetPort);
            this.filePublications = new FilePublications((path, progress, signal, options) => publishFileAsset(this.fileAssetPort!, path, progress, signal, options));
        }
        this.sendSync = new InvalidateSync(() => this.flushOutbox());
        this.receiveSync = new InvalidateSync(() => this.fetchMessages());

        // Initialize RPC handler manager
        this.rpcHandlerManager = new RpcHandlerManager({
            scopePrefix: this.sessionId,
            encryptionKey: this.encryptionKey,
            encryptionVariant: this.encryptionVariant,
            beforeRequest: runtime ? authorizeSharedRuntimeRpc : undefined,
            logger: (msg, data) => logger.debug(msg, data)
        });
        this.rpcHandlerManager.registerHandler('publish-file', async (input: { path: string; requestId?: string }) => {
            try { return { success: true, job: this.startFilePublication(input?.path, input?.requestId) }; }
            catch (error) { return { success: false, error: error instanceof Error ? error.message : '保存文件失败' }; }
        });
        this.rpcHandlerManager.registerHandler('file-publication', async (input: { id: string }) => {
            try { return { success: true, job: await this.filePublicationStatus(input.id) }; }
            catch (error) { return { success: false, error: error instanceof Error ? error.message : '保存状态不可用' }; }
        });
        registerCommonHandlers(this.rpcHandlerManager, this.metadata.path);
        this.resourceReview=new ResourceReview(joinResourcePath(configuration.lmcHomeDir,'resource-reviews',encodeURIComponent(this.sessionId)));
        const resourceRoot = this.metadata.path;
        this.rpcHandlerManager.registerHandler('resource-search', async (data: unknown) =>
            searchSessionResources(resourceRoot, scope => this.resourceReview.paths(scope), data));
        this.rpcHandlerManager.registerHandler('resource-review', async (data:{scope?:'all'|'turn'|'unseen';viewed?:number;before?:number})=>{
            if(data?.viewed!==undefined)await this.resourceReview.markViewed(data.viewed);
            return this.resourceReview.read(data?.scope==='turn'?'turn':data?.scope==='unseen'?'unseen':'all',data?.before);
        });
        this.rpcHandlerManager.registerHandler('set-agent-modes', async (input: unknown) => {
            const patch = parseSetAgentModesPatch(input);
            if (Object.keys(patch).length === 0) return { ok: true };
            await this.updateMetadata((current) => ({
                ...current,
                ...patch,
                ...(patch.permissionMode !== undefined ? { permissionModeSource: 'explicit' as const } : {}),
            }));
            return { ok: true };
        });

        //
        // Create socket
        //

        this.socket = io(configuration.serverUrl, {
            auth: {
                token: this.token,
                clientType: 'session-scoped' as const,
                sessionId: this.sessionId,
                collaborationProtocol: ['claude', 'codex', 'agy'].includes(this.metadata?.flavor ?? '') ? 1 : 0,
                lmcClient: `cli-coding-session/${configuration.currentCliVersion}`
            },
            path: '/v1/updates',
            reconnection: false,
            transports: ['websocket'],
            withCredentials: true,
            autoConnect: false
        });
        this.usageOutbox = new UsageOutbox(joinResourcePath(configuration.lmcHomeDir, 'usage-outbox',
            createHash('sha256').update(configuration.serverUrl).digest('hex').slice(0, 16), `${encodeURIComponent(this.sessionId)}.json`),
            async record => {
                if (!this.socket.connected) return false;
                try {
                    const result = await this.socket.timeout(10_000).emitWithAck('usage-report-v2', record);
                    return result?.success === true;
                } catch { return false; }
            }, () => logger.warn('[USAGE] 用量记录暂未保存，将在后续连接重试'));
        this.kickOffProjectKeyResolution();

        //
        // Handlers
        //

        this.socket.on('connect', () => {
            if (this.closed || this.authRevoked) { this.socket.close(); return; }
            this.consecutivePermanentAuthErrors = 0;
            logger.debug('Socket connected successfully');
            if (this.reconnectInterval) {
                clearInterval(this.reconnectInterval);
                this.reconnectInterval = null;
            }
            if (this.reconnectTimeout) {
                clearTimeout(this.reconnectTimeout);
                this.reconnectTimeout = null;
            }
            this.sessionProbeBackoff.reset();
            this.rpcHandlerManager.onSocketConnect(this.socket);
            this.emit('socket-connected');
            this.receiveSync.invalidate();
            void this.usageOutbox.flush();
            void this.fileAssetInbox?.poll();
        })

        // Set up global RPC request handler
        this.socket.on('rpc-request', async (data: { method: string, params: string }, callback: (response: string) => void) => {
            callback(await this.rpcHandlerManager.handleRequest(data));
        })

        this.socket.on('disconnect', (reason) => {
            logger.debug(`[API] Socket disconnected: ${reason}`);
            this.rpcHandlerManager.onSocketDisconnect();
            this.startSmartReconnect();
        })

        this.socket.on('connect_error', (error) => {
            const msg = error instanceof Error ? error.message : String(error);
            logger.debug(`[API] Socket connection error: ${msg}`);
            this.rpcHandlerManager.onSocketDisconnect();
            if (isPermanentSocketAuthError(error)) {
                this.consecutivePermanentAuthErrors += 1;
                if (this.consecutivePermanentAuthErrors >= MAX_CONSECUTIVE_SOCKET_AUTH_ERRORS) {
                    if (!this.closed && !this.ownershipLost && !this.authRevoked && !this.authRevocationProbeInFlight) {
                        void this.confirmAuthRevocationAndDetach(msg);
                    }
                    return;
                }
            } else {
                this.consecutivePermanentAuthErrors = 0;
            }
            this.startSmartReconnect();
        })

        // Server events
        this.socket.on('update', (data: Update) => {
            try {
                logger.debugLargeJson('[SOCKET] [UPDATE] Received update:', data);

                if (!data.body) {
                    logger.debug('[SOCKET] [UPDATE] [ERROR] No body in update!');
                    return;
                }

                if (data.body.t === 'new-message') {
                    if (this.incomingPaused) return;
                    // HTTP catch-up owns the cursor until all old pages have
                    // been skipped. A socket update must not route that same
                    // history or jump past it while catch-up is in flight.
                    if (this.skipInitialMessages) {
                        this.receiveSync.invalidate();
                        return;
                    }
                    const messageSeq = data.body.message?.seq;
                    if (typeof messageSeq !== 'number' || messageSeq !== this.lastReceivedSeq + 1 || data.body.message.content.t !== 'encrypted') {
                        this.receiveSync.invalidate();
                        return;
                    }
                    const body = decrypt(this.encryptionKey, this.encryptionVariant, decodeBase64(data.body.message.content.c));
                    logger.debug('[SOCKET] [UPDATE] Decrypted message', {
                        role: typeof (body as { role?: unknown })?.role === 'string'
                            ? (body as { role: string }).role
                            : 'unknown',
                        contentType: typeof (body as { content?: { type?: unknown } })?.content?.type === 'string'
                            ? (body as { content: { type: string } }).content.type
                            : 'unknown',
                    });
                    this.lastReceivedSeq = messageSeq;
                    this.routeIncomingMessage(body, data.body.message.localId);
                } else if (data.body.t === 'update-session') {
                    if (data.body.metadata && data.body.metadata.version > this.metadataVersion) {
                        this.applyMetadata(decrypt(this.encryptionKey, this.encryptionVariant, decodeBase64(data.body.metadata.value)));
                        this.metadataVersion = data.body.metadata.version;
                        // Check if session was archived from web/mobile
                        const meta = this.metadata as any;
                        if (meta?.lifecycleState === 'archiveRequested' || meta?.lifecycleState === 'archived') {
                            if (this.ignoreArchiveSignal) {
                                logger.debug(`[SOCKET] Session archived (${meta.lifecycleState}) but suppressed for reconnect`);
                                this.ignoreArchiveSignal = false;
                            } else {
                                logger.debug(`[SOCKET] Session archived (${meta.lifecycleState}), exiting...`);
                                this.emit('archived');
                            }
                        }
                    }
                    if (data.body.agentState && data.body.agentState.version > this.agentStateVersion) {
                        this.agentState = data.body.agentState.value ? decrypt(this.encryptionKey, this.encryptionVariant, decodeBase64(data.body.agentState.value)) : null;
                        this.agentStateVersion = data.body.agentState.version;
                    }
                } else if (data.body.t === 'update-machine') {
                    // Session clients shouldn't receive machine updates - log warning
                    logger.debug(`[SOCKET] WARNING: Session client received unexpected machine update - ignoring`);
                } else {
                    // If not a user message, it might be a permission response or other message type
                    this.emit('message', data.body);
                }
            } catch (error) {
                logger.debug('[SOCKET] [UPDATE] [ERROR] Error handling update', { error });
            }
        });

        // DEATH
        this.socket.on('error', (error) => {
            logger.debug('[API] Socket error:', error);
        });

        //
        // Connect (after short delay to give a time to add handlers)
        //

        this.socket.connect();
    }

    onUserMessage(callback: (data: UserMessage) => void | Promise<void>) {
        this.pendingMessageCallback = (message) => {
            if (getSharedRuntime()) message = { ...message, meta: { ...message.meta, intent: 'queue' } };
            let delivery: Promise<void>;
            try {
                delivery = Promise.resolve(callback(message));
            } catch (syncError) {
                delivery = Promise.reject(syncError);
            }
            this.incomingDeliveries.add(delivery);
            void delivery.finally(() => this.incomingDeliveries.delete(delivery)).catch((error) => {
                logger.warn('[API] Incoming message delivery failed', {
                    errorName: error instanceof Error ? error.name : typeof error,
                    errorMessage: error instanceof Error ? error.message : String(error),
                });
                if (message.meta?.queueKey) {
                    this.sendSessionEvent({ type: 'queue-released', keys: [message.meta.queueKey] });
                }
                this.sendSessionEvent({ type: 'message', message: '消息未能排入队列，请重试。' });
            });
        };
        while (this.pendingMessages.length > 0) {
            this.pendingMessageCallback(this.pendingMessages.shift()!);
        }
    }

    async claimSharedCommand(commandId: string): Promise<boolean> {
        const runtime = getSharedRuntime();
        if (runtime) {
            try { await axios.post(`${configuration.serverUrl}/v1/lmc/runtime/${encodeURIComponent(this.sessionId)}/authorize`, {}, { headers: this.authHeaders(), timeout: 10000 }); }
            catch (error) {
                const revoked = handleSharedRuntimeAuthError(error);
                this.sendSessionEvent({
                    type: 'message',
                    message: revoked
                        ? '设备使用权限已变化，当前会话已自动停止并释放并发名额；请重新打开会话或新建会话。'
                        : '设备使用权限已变化或暂时无法核实，这条消息未执行。',
                });
                return false;
            }
        }
        if (!commandId.startsWith('lmc-shared:')) return true;
        try {
            const result = await axios.post(`${configuration.serverUrl}/v1/lmc/sessions/${encodeURIComponent(this.sessionId)}/commands/claim`, { commandId }, { headers: this.authHeaders(), timeout: 10000 });
            if (result.data?.allowed === true) return true;
        } catch { /* Unknown delivery or lost authority must never execute. */ }
        this.sendSessionEvent({ type: 'message', message: '一条共享消息未执行：授权已撤销、已处理，或暂时无法核实权限。' });
        return false;
    }

    onFileEvent(callback: (data: FileEventMessage) => void) {
        this.pendingFileEventCallback = callback;
        while (this.pendingFileEvents.length > 0) {
            callback(this.pendingFileEvents.shift()!);
        }
    }

    /**
     * Derive (and cache) the blob decryption key for this session.
     * Legacy sessions use deriveKey(masterSecret, 'Happy Blobs', ['master']).
     * DataKey sessions use deriveKey(dataKey, 'Happy Blobs', ['session']).
     */
    async getBlobKey(): Promise<Uint8Array> {
        if (!this.blobKey) {
            const path = this.encryptionVariant === 'dataKey' ? ['session'] : ['master'];
            this.blobKey = await deriveKey(this.encryptionKey, 'Happy Blobs', path);
        }
        return this.blobKey;
    }

    startFilePublication(path: string, requestId?: string, options?: FilePublicationStartOptions) {
        if (!this.filePublications) throw new Error('请升级并重新连接 Agent 以支持持久文件');
        if (typeof path !== 'string' || !path || path.length > 4096) throw new Error('无效的文件路径');
        return this.filePublications.start(path, requestId, options);
    }
    async filePublicationStatus(id: string) {
        if (!this.filePublications) throw new Error('持久文件不可用，请升级 Agent');
        return this.filePublications.status(id, 20_000);
    }
    async publishFile(input: { path?: string; job_id?: string; device_alias?: string }) {
        // Enforce this at the staging boundary, including resumed sessions and forwarded MCP calls.
        const birth = readSpecialistBirthFromEnv();
        const specialist = this.metadata?.specialist;
        const localOnly = specialist?.permissionMode === 'read-only' || birth?.permissionMode === 'read-only'
            || ((specialist || birth) && (this.metadata?.permissionMode === 'read-only' || this.metadata?.permissionMode === 'plan'));
        if (localOnly && !isLocalPublicationRequest(input)) {
            throw new Error('只读专员仅可发布本地文件或查询保存记录，不能指定远程设备');
        }
        if (input.job_id && (input.path || input.device_alias)) {
            throw new Error('只能指定文件路径或保存记录之一');
        }
        if (input.job_id) {
            return this.filePublicationStatus(input.job_id);
        }
        if (!input.path) {
            throw new Error('请提供要保存的文件路径或保存记录 job_id');
        }
        const workspaceRoot = this.metadata?.path;
        if (localOnly) {
            if (!workspaceRoot) throw new Error('只读专员的本地工作目录不可用');
            try {
                await resolveResourceFile(workspaceRoot, input.path, { confineToRoot: true });
            } catch {
                throw new Error('只读专员无法读取该本地文件，请检查工作目录内的文件路径和权限');
            }
            return this.filePublicationStatus(this.startFilePublication(input.path).id);
        }
        const explicitAlias = input.device_alias?.trim();
        if (explicitAlias) {
            if (!workspaceRoot) throw new Error('会话工作目录不可用');
            const staged = await stagePersonalPcFileForPublish({
                remotePath: input.path,
                workspaceRoot,
                deviceAlias: explicitAlias,
            });
            try {
                const job = this.startFilePublication(staged.stagedRelPath, undefined, {
                    displayName: staged.displayName,
                    cleanupOnFinish: staged.cleanup,
                });
                return this.filePublicationStatus(job.id);
            } catch (err) {
                await staged.cleanup();
                throw err;
            }
        }

        let localExists = false;
        if (workspaceRoot) {
            try {
                await resolveResourceFile(workspaceRoot, input.path);
                localExists = true;
            } catch {
                localExists = false;
            }
        }
        if (!localExists && workspaceRoot && isAbsoluteAnyOsPath(input.path) && process.env.LMC_USER_SSH_DIR?.trim()) {
            const staged = await stagePersonalPcFileForPublish({
                remotePath: input.path,
                workspaceRoot,
            });
            try {
                const job = this.startFilePublication(staged.stagedRelPath, undefined, {
                    displayName: staged.displayName,
                    cleanupOnFinish: staged.cleanup,
                });
                return this.filePublicationStatus(job.id);
            } catch (err) {
                await staged.cleanup();
                throw err;
            }
        }

        const id = this.startFilePublication(input.path).id;
        return this.filePublicationStatus(id);
    }
    async shareFile(input: ShareFileInput) {
        if (!this.fileShares) throw new Error('请升级并重新连接 Agent 以支持限时外链');
        return this.fileShares.run(input);
    }

    private async requestAttachmentUpload(filename: string, size: number): Promise<AttachmentUploadResult> {
        const response = await axios.post<AttachmentUploadResult>(
            `${configuration.serverUrl}/v1/sessions/${encodeURIComponent(this.sessionId)}/attachments/request-upload`,
            { filename, size },
            {
                headers: this.authHeaders(),
                timeout: 30000,
            },
        );

        const upload = response.data;
        if (
            !upload
            || typeof upload.ref !== 'string'
            || typeof upload.uploadUrl !== 'string'
            || (upload.method !== undefined && upload.method !== 'PUT' && upload.method !== 'POST')
        ) {
            throw new Error('request-upload returned an invalid response');
        }

        return {
            ...upload,
            method: upload.method ?? 'PUT',
        };
    }

    private async uploadEncryptedAttachmentBlob(upload: AttachmentUploadResult, encrypted: Uint8Array): Promise<void> {
        if (upload.method === 'POST') {
            const { body, boundary } = buildMultipartUploadBody(upload.formFields, encrypted);
            await axios.post(upload.uploadUrl, body, {
                headers: {
                    'Content-Type': `multipart/form-data; boundary=${boundary}`,
                },
                timeout: 120000,
                maxBodyLength: 50 * 1024 * 1024 + 64 * 1024,
            });
            return;
        }

        const headers: Record<string, string> = {
            'Content-Type': 'application/octet-stream',
        };
        if (upload.uploadUrl.startsWith(configuration.serverUrl)) {
            headers.Authorization = `Bearer ${this.token}`;
        }

        await axios.put(upload.uploadUrl, Buffer.from(encrypted), {
            headers,
            timeout: 120000,
            maxBodyLength: 50 * 1024 * 1024 + 64 * 1024,
        });
    }

    async uploadLocalImageAttachmentEnvelope(
        attachment: LocalImageAttachment,
        opts: Pick<CreateEnvelopeOptions, 'id' | 'time' | 'claudeUuid' | 'codexItemId'> = {},
    ): Promise<SessionEnvelope> {
        const blobKey = await this.getBlobKey();
        const encrypted = encryptBlob(attachment.data, blobKey);
        const upload = await this.requestAttachmentUpload(attachment.name, encrypted.length);
        await this.uploadEncryptedAttachmentBlob(upload, encrypted);

        return createEnvelope('user', {
            t: 'file',
            ref: upload.ref,
            name: attachment.name,
            size: attachment.data.length,
            mimeType: attachment.mimeType,
        }, opts);
    }

    /**
     * Download an encrypted attachment blob via the request-download flow:
     * POST /request-download → { downloadUrl } → GET downloadUrl. Local mode
     * downloadUrl points back at our server (Bearer required); S3 mode is a
     * presigned URL that does not accept extra headers.
     */
    async downloadAttachment(ref: string): Promise<Uint8Array> {
        const requestUrl = `${configuration.serverUrl}/v1/sessions/${this.sessionId}/attachments/request-download`;
        const requestRes = await axios.post(
            requestUrl,
            { ref },
            {
                headers: { 'Authorization': `Bearer ${this.token}`, 'Content-Type': 'application/json' },
                timeout: 30000,
            },
        );
        const downloadUrl = requestRes.data?.downloadUrl;
        if (typeof downloadUrl !== 'string') {
            throw new Error('request-download returned no downloadUrl');
        }

        const isServerUrl = downloadUrl.startsWith(configuration.serverUrl);
        const headers: Record<string, string> = {};
        if (isServerUrl) {
            headers['Authorization'] = `Bearer ${this.token}`;
        }
        const response = await axios.get(downloadUrl, {
            headers,
            responseType: 'arraybuffer',
            timeout: 60000,
            maxRedirects: 5,
            // The center accepts single blobs up to 50MB; a lower cap here
            // silently dropped every file between the two limits.
            maxContentLength: 64 * 1024 * 1024,
        });
        return new Uint8Array(response.data);
    }

    /**
     * A large file arrives as ordered, separately encrypted pieces. Each is
     * written as it is decrypted, so memory holds one piece rather than the
     * file. Any missing piece or a size that does not add up removes the
     * partial file: half a file must never look like the whole one.
     */
    async downloadAttachmentPartsToFile(parts: string[], path: string, expectedSize: number): Promise<number> {
        const key = await this.getBlobKey();
        return writeAttachmentParts(parts, path, expectedSize, async ref => decryptBlob(await this.downloadAttachment(ref), key));
    }

    /**
     * Download and decrypt an attachment blob.
     * Returns the decrypted binary data or null if decryption fails.
     */
    async downloadAndDecryptAttachment(ref: string): Promise<Uint8Array | null> {
        const encrypted = await this.downloadAttachment(ref);
        const key = await this.getBlobKey();
        const decrypted = decryptBlob(encrypted, key);
        return decrypted;
    }

    /**
     * Track an attachment download whose promise resolves to the decoded blob
     * (or null on failure). The download stays in the current batch until the
     * next drainAttachmentsForUserMessage call swaps the bucket out — file
     * events that arrive after the swap go into a fresh bucket bound to the
     * next user-text message.
     */
    trackAttachmentDownload(promise: Promise<PendingAttachment | null>): void {
        this.pendingDownloads.push(promise);
    }

    /**
     * Atomically claim every download started before this call, wait for them
     * to resolve, and return the successful ones. The swap-then-await order
     * guarantees that a late-arriving file event cannot leak into this batch.
     */
    async drainAttachmentsForUserMessage(): Promise<PendingAttachment[]> {
        const downloads = this.pendingDownloads;
        this.pendingDownloads = [];
        if (downloads.length === 0) return [];
        const results = await Promise.all(downloads);
        return results.filter((x): x is PendingAttachment => x !== null);
    }

    getAuthToken(): string {
        return this.token;
    }

    private authHeaders() {
        return {
            'Authorization': `Bearer ${this.token}`,
            'Content-Type': 'application/json',
            'X-Happy-Client': `cli-coding-session/${configuration.currentCliVersion}`
        };
    }

    private routeIncomingMessage(message: unknown, localId?: string | null) {
        if (localId) {
            this.selfSentUserLocalIds.delete(localId);
        }
        const userResult = UserMessageSchema.safeParse(message);
        if (userResult.success) {
            // Older agent mail stored its identity only on the transport row.
            // Keep that identity when queueing rather than minting a random key.
            let userMessage = userResult.data.localKey || !localId
                ? userResult.data : { ...userResult.data, localKey: localId };
            if (userMessage.meta && userMessage.meta.effort === undefined && userMessage.meta.effortLevel !== undefined) {
                userMessage = {
                    ...userMessage,
                    meta: {
                        ...userMessage.meta,
                        effort: userMessage.meta.effortLevel,
                    },
                };
            }
            if (this.pendingMessageCallback) {
                this.pendingMessageCallback(userMessage);
            } else {
                this.pendingMessages.push(userMessage);
            }
            return;
        }

        // Check for file events (image attachments from app)
        const fileResult = FileEventMessageSchema.safeParse(message);
        if (fileResult.success) {
            const ev = fileResult.data.content.data.ev;
            logger.debug('[API] Received file event', {
                size: ev.size,
                hasMimeType: Boolean(ev.mimeType),
            });
            if (this.pendingFileEventCallback) {
                this.pendingFileEventCallback(fileResult.data);
            } else {
                this.pendingFileEvents.push(fileResult.data);
            }
            return;
        }

        this.emit('message', message);
    }

    /**
     * A runner taking over an existing session skips what is already there.
     * A prompt its predecessor was still holding has no release receipt, so
     * it is found by that absence and routed again, once, in its old order.
     * A stale takeover briefing is retired with a receipt instead of run.
     * See orphanedQueueRecovery.ts for what counts and why.
     */
    private async recoverOrphanedQueuedPrompts(): Promise<void> {
        // Receipts are the only evidence used here. A runner that does not
        // write them proves nothing by their absence.
        if (!this.metadata?.sessionCapabilities?.turnQueueLifecycle || getSharedRuntime()) {
            this.orphanRecoveryDone = true;
            return;
        }
        const tail = this.lastReceivedSeq;
        if (tail <= 0) {
            this.orphanRecoveryDone = true;
            return;
        }
        this.orphanRecoveryAttempts += 1;
        const scan = new OrphanedQueueScan(Date.now());
        let before = tail + 1;
        for (let page = 0; page < ORPHAN_RECOVERY_MAX_PAGES && !scan.done && before > 1; page++) {
            const response = await axios.get<V3GetSessionMessagesResponse>(
                `${configuration.serverUrl}/v3/sessions/${encodeURIComponent(this.sessionId)}/messages`,
                { params: { before_seq: before, limit: 100 }, headers: this.authHeaders(), timeout: 60000 },
            );
            if (this.incomingPaused || this.closed) return;
            const messages = Array.isArray(response.data.messages) ? response.data.messages : [];
            const rows: HistoryRow[] = [];
            let oldest = before;
            for (const message of messages) {
                if (typeof message.seq !== 'number' || message.seq > tail || message.seq >= before) continue;
                if (message.seq < oldest) oldest = message.seq;
                if (message.content?.t !== 'encrypted') continue;
                try {
                    rows.push({
                        seq: message.seq,
                        localId: message.localId,
                        createdAt: typeof message.createdAt === 'number' ? message.createdAt : undefined,
                        body: decrypt(this.encryptionKey, this.encryptionVariant, decodeBase64(message.content.c)),
                    });
                } catch {
                    // An unreadable row is neither a prompt nor a receipt.
                }
            }
            scan.add(rows);
            if (oldest >= before || !response.data.hasMore) break;
            before = oldest;
        }
        const plan = scan.plan();
        this.orphanRecoveryDone = true;
        for (const key of plan.withdraw) this.sendSessionEvent({ type: 'queue-withdrawn', key });
        if (plan.overflow) {
            logger.debug('[API] Too many unreleased prompts in history; none were re-queued', { sessionId: this.sessionId });
            this.sendSessionEvent({ type: 'message', message: '发现过多未执行的历史排队消息，为避免重复执行，没有自动恢复；需要的话请重新发送。' });
            return;
        }
        if (plan.prompts === 0) return;
        logger.debug('[API] Re-queueing prompts no previous runner released', { sessionId: this.sessionId, prompts: plan.prompts });
        this.recoveredPrompts = plan.deliver;
        this.sendSessionEvent({ type: 'message', message: `已找回 ${plan.prompts} 条上一个运行端没来得及执行的消息，按原顺序继续执行。` });
        if (this.recoveredPromptsReleased) this.releaseRecoveredPrompts();
    }

    /**
     * Hand recovered prompts to the runner. They are found moments after the
     * socket connects, long before an engine exists to take them: a runner's
     * message handler may reach for a backend that is not built yet, fail,
     * and write the prompt off as undeliverable. So they are held until the
     * runner calls this, at the same point it accepts a takeover briefing.
     * Safe to call early: whatever the scan finds later goes straight through.
     */
    releaseRecoveredPrompts(): void {
        this.recoveredPromptsReleased = true;
        const rows = this.recoveredPrompts;
        this.recoveredPrompts = [];
        for (const row of rows) this.routeIncomingMessage(row.body, row.localId);
    }

    private async fetchMessages() {
        // On reconnect, skip processing existing messages — just advance the cursor
        const skipRouting = this.skipInitialMessages;
        if (skipRouting) {
            logger.debug('[API] Reconnect mode: skipping existing messages, advancing lastReceivedSeq');
        }

        let afterSeq = this.lastReceivedSeq;
        let useBackwardTailProbe = skipRouting && this.selfSentUserLocalIds.size === 0;
        while (true) {
            const response = await axios.get<V3GetSessionMessagesResponse>(
                `${configuration.serverUrl}/v3/sessions/${encodeURIComponent(this.sessionId)}/messages`,
                {
                    params: useBackwardTailProbe
                        ? { before_seq: 2_147_483_647, limit: 1 }
                        : { after_seq: afterSeq, limit: 100 },
                    headers: this.authHeaders(),
                    timeout: 60000
                }
            );
            const wasBackwardTailProbe = useBackwardTailProbe;
            useBackwardTailProbe = false;

            if (this.incomingPaused) return;
            const messages = Array.isArray(response.data.messages) ? response.data.messages : [];
            if (wasBackwardTailProbe && response.data.direction === 'backward') {
                const latestSeq = messages.reduce((acc, m) => (typeof m.seq === 'number' && m.seq > acc ? m.seq : acc), afterSeq);
                this.lastReceivedSeq = Math.max(this.lastReceivedSeq, latestSeq);
                break;
            }
            let maxSeq = afterSeq;

            for (const message of messages) {
                if (message.seq > maxSeq) {
                    maxSeq = message.seq;
                }

                // A live update can advance the cursor while HTTP is in flight.
                // Claim each sequence before routing to prevent duplicate execution.
                if (message.seq <= this.lastReceivedSeq) continue;
                this.lastReceivedSeq = message.seq;
                const isSelfSentUser = Boolean(message.localId && this.selfSentUserLocalIds.has(message.localId));
                if (skipRouting && !isSelfSentUser) continue;

                if (message.content?.t !== 'encrypted') {
                    continue;
                }

                try {
                    const body = decrypt(this.encryptionKey, this.encryptionVariant, decodeBase64(message.content.c));
                    this.routeIncomingMessage(body, message.localId);
                } catch (error) {
                    logger.debug('[API] Failed to decrypt fetched message', {
                        sessionId: this.sessionId,
                        seq: message.seq,
                        error
                    });
                }
            }

            this.lastReceivedSeq = Math.max(this.lastReceivedSeq, maxSeq);
            const hasMore = !!response.data.hasMore;
            if (hasMore && maxSeq === afterSeq) {
                logger.debug('[API] fetchMessages pagination stalled, stopping to avoid infinite loop', {
                    sessionId: this.sessionId,
                    afterSeq
                });
                if (skipRouting) return;
                break;
            }
            afterSeq = maxSeq;
            if (!hasMore) {
                break;
            }
        }
        // Before live routing starts, hand back the prompts a previous runner
        // was still holding. The skip guard stays up meanwhile, so nothing
        // newer can overtake them; a failed read is retried with the guard held.
        if (skipRouting && !this.orphanRecoveryDone) {
            try {
                await this.recoverOrphanedQueuedPrompts();
            } catch (error) {
                if (this.orphanRecoveryAttempts < 3) throw error;
                this.orphanRecoveryDone = true;
                logger.debug('[API] Giving up on queued prompt recovery; continuing with live messages', {
                    sessionId: this.sessionId,
                    errorMessage: error instanceof Error ? error.message : String(error),
                });
            }
            if (this.incomingPaused) return;
        }
        // Keep the skip guard across failed requests and retries. Clearing it
        // before the first request made the remaining history executable after
        // a timeout, including on long sessions with many pages.
        if (skipRouting) this.skipInitialMessages = false;
        if (this.recoverSharedCommands) {
            try {
                const response = await axios.get(`${configuration.serverUrl}/v1/lmc/sessions/${encodeURIComponent(this.sessionId)}/commands/pending`, { headers: this.authHeaders(), timeout: 15000 });
                for (const message of response.data.messages ?? []) {
                    if (message.content?.t !== 'encrypted') continue;
                    this.routeIncomingMessage(decrypt(this.encryptionKey, this.encryptionVariant, decodeBase64(message.content.c)), message.localId);
                }
                this.recoverSharedCommands = false;
            } catch (error) {
                // Older centers / disabled collaboration have no recovery API.
                if (axios.isAxiosError(error) && [401, 403, 404].includes(error.response?.status ?? 0)) this.recoverSharedCommands = false;
                else throw error;
            }
        }
    }

    /**
     * A page of this session's transcript, newest first from `beforeSeq`
     * (or from the present), decrypted. For the engine's own reading of the
     * session's record; see utils/sessionTranscript for what it becomes.
     */
    /** Interactive answers get a note in nmem once they are complete (D30, layer 3). */
    private noteInteractiveBlocks = createBlockRegistrar(() => ({
        sessionId: this.sessionId,
        sessionTitle: this.metadata?.summary?.text ?? this.metadata?.name ?? null,
        machine: this.metadata?.host ?? this.metadata?.machineId ?? null,
    }));

    /**
     * A reader for another session's record. Uses local cached session key when this
     * machine started the session, and falls back to same-account server-side decryption
     * (`GET /v1/lmc/sessions/:id/transcript`) for cross-host sessions owned by the same account.
     */
    transcriptReaderFor(sessionId: string, serverOnly = false): ((opts: { limit: number; beforeSeq?: number }) => Promise<{ entries: { seq: number; body: unknown }[]; hasMore: boolean }>) | null {
        if (sessionId === this.sessionId) return (opts) => this.readTranscript(opts);
        if (serverOnly) return (opts) => this.readRemoteTranscript(sessionId, opts);
        const persisted = readPersistedSessions()[sessionId];
        if (persisted) {
            const key = decodeBase64(persisted.encryptionKey);
            return (opts) => this.readTranscriptWith(sessionId, key, persisted.encryptionVariant, opts);
        }
        return (opts) => this.readRemoteTranscript(sessionId, opts);
    }

    /**
     * Checks live encrypted metadata for a same-machine session (even when offline or running an
     * older Agent) so privacy isolation flags written by the Web/App take effect immediately.
     */
    async inspectPeerIsolation(targetSessionId: string): Promise<'isolated' | 'allowed' | 'error'> {
        if (targetSessionId === this.sessionId) {
            return isMetadataPeerIsolated(this.metadata) ? 'isolated' : 'allowed';
        }
        const persisted = readPersistedSessions()[targetSessionId];
        if (!persisted) return 'allowed';
        try {
            const response = await axios.get<{ session?: { metadata?: unknown } }>(
                `${configuration.serverUrl}/v1/sessions/${encodeURIComponent(targetSessionId)}`,
                { headers: this.authHeaders(), timeout: 5_000 },
            );
            const rawMeta = response.data?.session?.metadata;
            if (typeof rawMeta !== 'string' || !rawMeta) return 'allowed';
            const key = decodeBase64(persisted.encryptionKey);
            const meta = decrypt(key, persisted.encryptionVariant, decodeBase64(rawMeta)) as Metadata | null;
            if (!meta || typeof meta !== 'object') return 'error';
            return isMetadataPeerIsolated(meta) ? 'isolated' : 'allowed';
        } catch (error) {
            if (axios.isAxiosError(error)) {
                const status = error.response?.status;
                // 404: session absent (downstream handles). 403: runtime-scoped session token cannot
                // GET another session's metadata; defer to the directory check already completed above.
                if (status === 404 || status === 403) {
                    return 'allowed';
                }
            }
            return 'error';
        }
    }

    private async readRemoteTranscript(sessionId: string, opts: { limit: number; beforeSeq?: number }): Promise<{ entries: { seq: number; body: unknown }[]; hasMore: boolean }> {
        const limit = Math.max(1, Math.min(200, Math.floor(opts.limit)));
        const params: Record<string, number> = { limit };
        if (typeof opts.beforeSeq === 'number' && Number.isFinite(opts.beforeSeq) && opts.beforeSeq >= 1) {
            params.before_seq = Math.floor(opts.beforeSeq);
        }
        try {
            const response = await axios.get<{
                entries?: Array<{ seq?: unknown; body?: unknown }>;
                hasMore?: unknown;
            }>(
                `${configuration.serverUrl}/v1/lmc/sessions/${encodeURIComponent(sessionId)}/transcript`,
                { params, headers: this.authHeaders(), timeout: 30000 },
            );
            const rawEntries = Array.isArray(response.data?.entries) ? response.data.entries : [];
            const entries: { seq: number; body: unknown }[] = [];
            for (const entry of rawEntries) {
                if (typeof entry?.seq === 'number' && Number.isFinite(entry.seq)) {
                    entries.push({ seq: entry.seq, body: entry.body });
                }
            }
            return { entries, hasMore: Boolean(response.data?.hasMore) };
        } catch (error) {
            if (axios.isAxiosError(error)) {
                const status = error.response?.status;
                if (status === 404) {
                    throw new Error(`Session ${sessionId} was not found or belongs to a different account.`);
                }
                if (status === 409) {
                    throw new Error(`Session ${sessionId} uses a legacy encryption key not available on this host.`);
                }
                if (status === 403) {
                    throw new Error(`Access denied reading transcript for session ${sessionId}.`);
                }
            }
            throw error;
        }
    }

    async readTranscript(opts: { limit: number; beforeSeq?: number }): Promise<{ entries: { seq: number; body: unknown }[]; hasMore: boolean }> {
        return this.readTranscriptWith(this.sessionId, this.encryptionKey, this.encryptionVariant, opts);
    }

    private async readTranscriptWith(sessionId: string, key: Uint8Array, variant: 'legacy' | 'dataKey', opts: { limit: number; beforeSeq?: number }): Promise<{ entries: { seq: number; body: unknown }[]; hasMore: boolean }> {
        const limit = Math.max(1, Math.min(200, Math.floor(opts.limit)));
        // The cursor is where this process has read to; anything newer is in
        // flight and will be there next time. Absent a cursor, ask from the top.
        const beforeSeq = opts.beforeSeq ?? (sessionId === this.sessionId && this.lastReceivedSeq > 0 ? this.lastReceivedSeq + 1 : 2 ** 31 - 1);
        const response = await axios.get<V3GetSessionMessagesResponse>(
            `${configuration.serverUrl}/v3/sessions/${encodeURIComponent(sessionId)}/messages`,
            { params: { before_seq: beforeSeq, limit }, headers: this.authHeaders(), timeout: 30000 },
        );
        const messages = Array.isArray(response.data.messages) ? response.data.messages : [];
        const entries: { seq: number; body: unknown }[] = [];
        for (const message of messages) {
            if (message.content?.t !== 'encrypted') continue;
            try {
                entries.push({ seq: message.seq, body: decrypt(key, variant, decodeBase64(message.content.c)) });
            } catch {
                // A frame this key cannot open is not part of the record this reader can have.
            }
        }
        return { entries, hasMore: !!response.data.hasMore };
    }

    private static readonly MAX_OUTBOX_BATCH_SIZE = 50;

    private async flushOutbox() {
        // Send latest messages first so the user sees recent activity immediately,
        // then backfill older messages in subsequent batches.
        while (this.pendingOutbox.length > 0) {
            const batchSize = Math.min(this.pendingOutbox.length, ApiSessionClient.MAX_OUTBOX_BATCH_SIZE);
            const batchStart = this.pendingOutbox.length - batchSize;
            const batch = this.pendingOutbox.slice(batchStart);

            const response = await axios.post<V3PostSessionMessagesResponse>(
                `${configuration.serverUrl}/v3/sessions/${encodeURIComponent(this.sessionId)}/messages`,
                {
                    messages: batch
                },
                {
                    headers: this.authHeaders(),
                    timeout: 60000
                }
            );

            // Deliberately does not touch the receive cursor. The seqs this
            // response reports are ours, and moving the cursor onto them steps
            // over anything the other side wrote in between — which is exactly
            // how a new session lost the first prompt. Our own messages come
            // back over the socket like everyone else's and move the cursor
            // then, once they have actually been seen.
            const stored = new Set(response.data.messages?.map(message => message.localId) ?? []);
            if (batch.some(message => this.messagePersistence.has(message.localId) && !stored.has(message.localId))) {
                throw new Error('Session storage did not confirm the mail message identity');
            }
            this.pendingOutbox.splice(batchStart, batch.length);
            for (const message of batch) {
                this.messagePersistence.get(message.localId)?.resolve();
                this.messagePersistence.delete(message.localId);
            }
        }
    }

    private enqueueMessage(content: unknown, invalidate: boolean = true, delivery?: SessionMessageDelivery, localId = delivery?.localId ?? randomUUID()): void | Promise<void> {
        if (delivery && this.closed) return Promise.reject(new Error('Session is closed'));
        const prior = delivery && this.messagePersistence.get(delivery.localId);
        if (prior) return this.waitForMessagePersistence(prior.promise, delivery!);
        const encrypted = encodeBase64(encrypt(this.encryptionKey, this.encryptionVariant, content));
        let persistence: Promise<void> | undefined;
        if (delivery) {
            let resolve!: () => void;
            let reject!: (error: Error) => void;
            persistence = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });
            this.messagePersistence.set(delivery.localId, { promise: persistence, resolve, reject });
        }
        this.pendingOutbox.push({
            content: encrypted,
            localId
        });
        if (invalidate) {
            this.sendSync.invalidate();
        }
        if (persistence) return this.waitForMessagePersistence(persistence, delivery!);
    }

    private waitForMessagePersistence(promise: Promise<void>, delivery: SessionMessageDelivery): Promise<void> {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('Session message storage is unconfirmed; mail remains pending')), delivery.timeoutMs ?? 15_000);
            promise.then(() => { clearTimeout(timer); resolve(); }, error => { clearTimeout(timer); reject(error); });
        });
    }

    private enqueueSessionProtocolEnvelopes(envelopes: SessionEnvelope[], invalidate: boolean = true) {
        for (let i = 0; i < envelopes.length; i += 1) {
            this.enqueueSessionProtocolEnvelope(envelopes[i], invalidate && i === envelopes.length - 1);
        }
    }

    private kickOffProjectKeyResolution(): void {
        if (this.projectKeyLoading || this.resolvedProjectInfo) return;
        const rawPath = this.metadata?.path;
        if (!rawPath) return;
        this.projectKeyLoading = (async () => {
            try {
                const canonicalPath = resolveCanonicalProjectRoot(rawPath);
                if (!canonicalPath) return;
                const runtime = getSharedRuntime();
                let keyMaterial: Uint8Array | Buffer;
                if (!runtime) {
                    const creds = await readCredentials();
                    keyMaterial = creds?.encryption.type === 'legacy'
                        ? creds.encryption.secret
                        : loadOrCreateLocalProjectSalt(configuration.lmcHomeDir, 'owner');
                } else {
                    keyMaterial = loadOrCreateLocalProjectSalt(configuration.lmcHomeDir, runtime.accountId || 'shared');
                }
                const projectKey = deriveProjectKey(canonicalPath, keyMaterial);
                this.resolvedProjectInfo = { projectKey, canonicalPath };
            } catch {
                // Non-fatal: usage reporting continues cleanly without projectKey.
            }
        })();
    }

    private attachResolvedProjectMetadata(updated: Metadata): Metadata {
        const info = this.resolvedProjectInfo;
        if (!info) return updated;
        if (updated.projectKey === info.projectKey && updated.canonicalProjectPath === info.canonicalPath) {
            return updated;
        }
        return {
            ...updated,
            projectKey: info.projectKey,
            canonicalProjectPath: info.canonicalPath,
        };
    }

    private usageOrigin(machineId: string): { sessionId: string; machineId: string; projectKey?: string; isWorker?: boolean } {
        const projectKey = this.resolvedProjectInfo?.projectKey ?? this.metadata?.projectKey;
        const isWorker = this.metadata?.orchestration?.role === 'worker' ? true : undefined;
        return {
            sessionId: this.sessionId,
            machineId,
            ...(projectKey ? { projectKey } : {}),
            ...(isWorker ? { isWorker } : {}),
        };
    }

    private applyClaudeSessionMessageSideEffects(body: RawJSONLines) {
        // Track usage from assistant messages
        if (body.type === 'assistant' && body.message?.usage) {
            try {
                const machineId = this.metadata?.machineId;
                if (machineId) this.usageOutbox.enqueue(() => claudeUsageRecord(body, this.usageOrigin(machineId)));
            } catch (error) {
                logger.debug('[SOCKET] Failed to send usage data:', error);
            }
        }

        // Update metadata with summary if this is a summary message
        if (body.type === 'summary' && 'summary' in body && 'leafUuid' in body) {
            this.updateMetadata((metadata) => hubTitleFixed(metadata) ? metadata : ({
                ...metadata,
                summary: {
                    text: keepDutyPrefix(metadata, String(body.summary)),
                    updatedAt: Date.now()
                }
            }));
        }
    }

    /**
     * Post a message as if the user had typed it.
     *
     * Used for agent mail: the sender cannot encrypt for this session — it has
     * no key for it — so the recipient writes the delivered text itself. Going
     * out through the outbox rather than straight to the engine means the
     * message comes back over the socket like any other, so the transcript,
     * the web app and `onUserMessage` all see one message, not two paths.
     */
    sendUserTextMessage(text: string, meta?: { displayText?: string; model?: string; effort?: string; permissionMode?: string; missionDispatch?: boolean; routineId?: string }, delivery?: SessionMessageDelivery) {
        // `meta.displayText` lets the engine receive the full text while the
        // transcript shows a line about it — used by a handoff, where the whole
        // briefing is for the engine and a paragraph of it in the user's own
        // voice is not what happened.
        const localId = delivery?.localId ?? randomUUID();
        if (this.selfSentUserLocalIds.size >= 64) {
            const oldest = this.selfSentUserLocalIds.values().next().value;
            if (oldest !== undefined) this.selfSentUserLocalIds.delete(oldest);
        }
        this.selfSentUserLocalIds.add(localId);
        // Mail and handoffs use the same durable identity in storage, the
        // engine queue and release receipts. The app must wait for a release
        // before showing queued mail in the transcript, just like typed input.
        const queueKey = this.metadata?.sessionCapabilities?.turnQueueLifecycle ? localId : undefined;
        return this.enqueueMessage({
            role: 'user', localKey: localId, content: { type: 'text', text },
            ...(meta || queueKey ? { meta: { ...meta, ...(queueKey ? { queueKey } : {}) } } : {}),
        }, true, delivery, localId);
    }

    /**
     * Send message to session
     * @param body - Message body (can be MessageContent or raw content for agent messages)
     */
    sendClaudeSessionMessage(body: RawJSONLines) {
        const mapped = mapClaudeLogMessageToSessionEnvelopes(body, this.claudeSessionProtocolState);
        this.claudeSessionProtocolState.currentTurnId = mapped.currentTurnId;
        this.enqueueSessionProtocolEnvelopes(mapped.envelopes);
        this.applyClaudeSessionMessageSideEffects(body);
    }

    async sendClaudeSessionMessageFromLocalTranscript(body: RawJSONLines): Promise<void> {
        const attachments = extractLocalTranscriptImageAttachments(body);
        if (attachments.length === 0) {
            this.sendClaudeSessionMessage(body);
            return;
        }

        const closeMapped = closeClaudeTurnWithStatus(this.claudeSessionProtocolState, 'completed');
        this.claudeSessionProtocolState.currentTurnId = closeMapped.currentTurnId;
        this.enqueueSessionProtocolEnvelopes(closeMapped.envelopes, false);

        const claudeUuid = typeof (body as { uuid?: unknown }).uuid === 'string'
            ? (body as { uuid: string }).uuid
            : undefined;
        for (const attachment of attachments) {
            try {
                const envelope = await this.uploadLocalImageAttachmentEnvelope(attachment, { claudeUuid });
                this.enqueueSessionProtocolEnvelope(envelope, false);
            } catch (error) {
                logger.debug('[API] Failed to upload local Claude transcript image attachment', {
                    sessionId: this.sessionId,
                    name: attachment.name,
                    error,
                });
            }
        }

        const mapped = mapClaudeLogMessageToSessionEnvelopes(body, this.claudeSessionProtocolState);
        this.claudeSessionProtocolState.currentTurnId = mapped.currentTurnId;
        this.enqueueSessionProtocolEnvelopes(mapped.envelopes, mapped.envelopes.length > 0);
        if (mapped.envelopes.length === 0) {
            this.sendSync.invalidate();
        }
        this.applyClaudeSessionMessageSideEffects(body);
    }

    closeClaudeSessionTurn(status: SessionTurnEndStatus = 'completed') {
        const mapped = closeClaudeTurnWithStatus(this.claudeSessionProtocolState, status);
        this.claudeSessionProtocolState.currentTurnId = mapped.currentTurnId;
        this.enqueueSessionProtocolEnvelopes(mapped.envelopes);
    }

    sendCodexMessage(body: any) {
        if (body?.type === 'agent_message' && typeof body.message === 'string') this.noteInteractiveBlocks(body.message);
        let content = {
            role: 'agent',
            content: {
                type: 'codex',
                data: body  // This wraps the entire Claude message
            },
            meta: {
                sentFrom: 'cli'
            }
        };
        this.enqueueMessage(content);
    }

    private droppedAgyUsageError: Error | null = null;

    recordAgyUsage(usage: unknown, turnId: string, model: string | null, startedAt?: number) {
        const machineId = this.metadata?.machineId;
        if (!machineId) {
            this.droppedAgyUsageError = new Error('Cannot record Antigravity usage without session machineId');
            return;
        }
        this.usageOutbox.enqueue(() => {
            const rec = agyUsageRecord(usage, this.usageOrigin(machineId), turnId, model, startedAt);
            if (!rec) {
                this.droppedAgyUsageError = new Error(`Rejected malformed Antigravity usage payload for ${turnId}`);
            }
            return rec;
        });
    }

    async ensureUsageDurable(): Promise<void> {
        if (this.droppedAgyUsageError) {
            const err = this.droppedAgyUsageError;
            throw err;
        }
        await this.usageOutbox.ensureDurable();
    }

    recordCodexUsage(message: unknown, model: string | null, activeTurn: boolean) {
        const machineId = this.metadata?.machineId;
        if (machineId) this.usageOutbox.enqueue(collector => collector.codex(message, this.usageOrigin(machineId), model, activeTurn));
    }

    private enqueueSessionProtocolEnvelope(envelope: SessionEnvelope, invalidate: boolean = true) {
        void this.resourceReview.observe(envelope).catch(()=>logger.warn('[RESOURCES] 无法保存文件变更索引'));
        if (envelope.role === 'agent' && envelope.ev.t === 'text' && envelope.ev.thinking !== true) this.noteInteractiveBlocks(envelope.ev.text);
        const content = {
            role: 'session',
            content: envelope,
            meta: {
                sentFrom: 'cli'
            }
        };

        this.enqueueMessage(content, invalidate);
    }

    sendSessionProtocolMessage(envelope: SessionEnvelope) {
        if (envelope.role !== 'user') {
            this.enqueueSessionProtocolEnvelope(envelope);
            return;
        }

        if (envelope.ev.t !== 'text') {
            this.enqueueSessionProtocolEnvelope(envelope);
            return;
        }

        this.enqueueSessionProtocolEnvelope(envelope);
    }

    /**
     * Send a generic agent message to the session using ACP (Agent Communication Protocol) format.
     * Works for any agent type (Gemini, Codex, Claude, etc.) - CLI normalizes to unified ACP format.
     * 
     * @param provider - The agent provider sending the message (e.g., 'gemini', 'codex', 'claude')
     * @param body - The message payload (type: 'message' | 'reasoning' | 'tool-call' | 'tool-result')
     */
    sendAgentMessage(provider: 'gemini' | 'codex' | 'claude' | 'opencode' | 'openclaw', body: ACPMessageData) {
        let content = {
            role: 'agent',
            content: {
                type: 'acp',
                provider,
                data: body
            },
            meta: {
                sentFrom: 'cli'
            }
        };

        logger.debug(`[SOCKET] Sending ACP message from ${provider}:`, { type: body.type, hasMessage: 'message' in body });

        this.enqueueMessage(content);
    }

    sendSessionEvent(event: {
        type: 'queue-released', keys: string[], dequeued?: true
    } | {
        type: 'queue-withdrawn', key: string
    } | {
        type: 'queue-updated', key: string, text: string
    } | {
        type: 'switch', mode: 'local' | 'remote'
    } | {
        type: 'message', message: string
    } | {
        type: 'permission-mode-changed', mode: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan'
    } | {
        type: 'ready'
    } | {
        /** One engine handed this session to another; `briefing` is what crossed. */
        type: 'engine-handoff', from: string, fromFlavor?: 'claude' | 'codex' | 'agy', source: 'engine' | 'compiled', briefing: string
    } | {
        /** A queued switch was called off before the relaunch; the session stays where it was. */
        type: 'engine-switch-cancelled', target: 'claude' | 'codex' | 'agy'
    }, id?: string, delivery?: SessionMessageDelivery) {
        if (event.type === 'message') this.reportClusterHealth(event.message);
        let content = {
            role: 'agent',
            content: {
                id: id ?? randomUUID(),
                type: 'event',
                data: event
            }
        };
        return this.enqueueMessage(content, true, delivery);
    }

    /** Returns the latest turn-activity state reported via `keepAlive`. */
    isThinking(): boolean {
        return this.lastKeepAliveThinking;
    }

    /**
     * Send a ping message to keep the connection alive
     */
    keepAlive(thinking: boolean, mode: 'local' | 'remote') {
        void this.usageOutbox.flush();
        this.reportActivity(thinking);
        // v2.9.0: millisecond turn-end encrypted delta push for compute-cluster sessions (non-blocking).
        if (this.lastKeepAliveThinking && !thinking) this.clusterTurnSyncer()?.onTurnEnd();
        this.lastKeepAliveThinking = thinking;
        this.desiredWorking = thinking;
        if (!this.runtimeWrite && this.persistedWorking !== thinking) {
            this.runtimeWrite = (async () => {
                while (!this.closed && this.persistedWorking !== this.desiredWorking) {
                    const working = this.desiredWorking!;
                    await this.updateAgentState(state => ({...state,runtime:{phase:working?'working':'idle',pid:process.pid,updatedAt:Date.now()}}));
                    this.persistedWorking = working;
                }
            })().catch(() => {}).finally(() => {this.runtimeWrite=undefined;});
        }
        if (process.env.DEBUG) { // too verbose for production
            logger.debug(`[API] Sending keep alive message: ${thinking}`);
        }
        this.socket.volatile.emit('session-alive', {
            sid: this.sessionId,
            time: Date.now(),
            thinking,
            mode,
            rssBytes: process.memoryUsage().rss,
        });
    }

    /** Fetch server-authoritative transfer provenance (used for Member -> Host return migrations). */
    async fetchTransferProvenance(): Promise<{
        sourceAccountId: string;
        sourceIsHostOwner: boolean;
        sourceWorkspaceDir?: string | null;
        agyConversationId?: string | null;
        claudeSessionId?: string | null;
        codexThreadId?: string | null;
        transferredAt: number;
    } | null> {
        try {
            const response = await axios.get<{ provenance?: any }>(
                `${configuration.serverUrl}/v1/lmc/sessions/${encodeURIComponent(this.sessionId)}/transfer-provenance`,
                { headers: this.authHeaders(), timeout: 8_000 },
            );
            const p = response.data?.provenance;
            if (!p || typeof p !== 'object' || typeof p.sourceAccountId !== 'string') return null;
            return {
                sourceAccountId: p.sourceAccountId,
                sourceIsHostOwner: p.sourceIsHostOwner === true,
                sourceWorkspaceDir: typeof p.sourceWorkspaceDir === 'string' ? p.sourceWorkspaceDir : null,
                agyConversationId: typeof p.agyConversationId === 'string' ? p.agyConversationId : null,
                claudeSessionId: typeof p.claudeSessionId === 'string' ? p.claudeSessionId : null,
                codexThreadId: typeof p.codexThreadId === 'string' ? p.codexThreadId : null,
                transferredAt: typeof p.transferredAt === 'number' ? p.transferredAt : 0,
            };
        } catch {
            return null;
        }
    }

    /**
     * This process is leaving so another can take the session over. Not a
     * death: the session is about to be more alive than it is now.
     */
    private relaunching = false;
    markRelaunching(relaunching = true) {
        this.relaunching = relaunching;
    }

    /**
     * Send session death message.
     *
     * Skipped when the process is leaving for a relaunch. `session-end` makes
     * the server mark the session inactive and ignore its heartbeats for a
     * minute — protection against a stale heartbeat reviving a stopped
     * session — and the process taking over reconnects by id, which does not
     * lift that. Announcing a death here left every refreshed or switched
     * session showing as inactive, with a Resume button over a running engine,
     * for the minute after it came back.
     */
    sendSessionDeath() {
        if (this.relaunching) {
            logger.debug('[API] Leaving for a relaunch; not announcing session end');
            return;
        }
        this.socket.emit('session-end', { sid: this.sessionId, time: Date.now() });
    }

    /**
     * Send usage data to the server
     */
    sendUsageData(usage: Usage, model?: string) {
        // Calculate total tokens
        const totalTokens = usage.input_tokens + usage.output_tokens + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0);

        const costs = calculateCost(usage, model);

        // Transform Claude usage format to backend expected format
        const usageReport = {
            key: 'claude-session',
            sessionId: this.sessionId,
            tokens: {
                total: totalTokens,
                input: usage.input_tokens,
                output: usage.output_tokens,
                cache_creation: usage.cache_creation_input_tokens || 0,
                cache_read: usage.cache_read_input_tokens || 0
            },
            cost: {
                total: costs.total,
                input: costs.input,
                output: costs.output
            }
        }
        logger.debugLargeJson('[SOCKET] Sending usage data:', usageReport)
        this.socket.emit('usage-report', usageReport);
    }

    /**
     * Returns the latest session metadata known to the client.
     */
    getMetadata(): Metadata | null {
        return this.metadata;
    }

    getAgentState(): AgentState | null {
        return this.agentState;
    }

    setHubRequestHandler(handler: ((id: string, tool: string, input: unknown) => Promise<boolean>) | null): void {
        this.hubRequestHandler = handler;
    }

    /** No approval is granted here: only hand a blocked decision to this worker's hub. */
    async requestHubDecision(id: string, tool: string, input: unknown): Promise<boolean> {
        const o = this.metadata?.orchestration;
        if (!isBackgroundWorker(o) || !this.hubRequestHandler) return false;
        try { return await this.hubRequestHandler(id, tool, input); } catch { return false; }
    }

    /**
     * Replaces the known metadata, telling the transcript when this flips
     * whether the session is a hub. This role controls coordination, not
     * tool permissions; those remain governed by the selected policy. One
     * place catches every source of the flip: this session hiring its first
     * worker or dissolving (through updateMetadata, below) and the app
     * setting or clearing the role from outside (through the socket's own
     * 'update-session' push, above) both funnel through here.
     */
    /** Lock this client to its local machineId; if another machine adopts the session, yield immediately. */
    setOwnerMachineId(machineId: string | null | undefined) {
        this.ownerMachineId = machineId?.trim() || null;
    }

    private applyMetadata(next: Metadata) {
        const wasSynced = this.metadataSyncedFromServer;
        const wasHub = this.metadata?.orchestration?.role === 'hub';
        this.metadata = next;
        this.metadataSyncedFromServer = true;
        // Control-plane consumers react to accepted metadata, never to a fake
        // user prompt. Includes remote app updates and this runner's own ACKs.
        this.emit('metadata', next);
        if (
            this.ownerMachineId
            && next.machineId
            && next.machineId !== this.ownerMachineId
            && !this.ownershipLost
        ) {
            this.ownershipLost = true;
            this.incomingPaused = true;
            logger.debug(`[API] Session ${this.sessionId} migrated to machine ${next.machineId} (${next.host ?? 'unknown'}); yielding ownership.`);
            this.emit('ownership-lost', { newMachineId: next.machineId, newHost: next.host });
            return;
        }
        // Reconnect/resume starts with UNKNOWN_RECONNECT_REVISION (-1) and fresh
        // local metadata (no orchestration role); do not announce initial server
        // hydration as a new hub role transition.
        if (!wasSynced) return;
        const isHub = next.orchestration?.role === 'hub';
        if (wasHub === isHub) return;
        this.sendSessionEvent({
            type: 'message',
            message: isHub
                ? '[hub] 本会话已成为总控：可直接处理任务，也可委派执行并验收；工具权限仍遵循当前权限设置。'
                : '[hub] 本会话已不再是总控：工具权限仍遵循当前权限设置。',
        });
    }

    /**
     * Update session metadata
     * @param handler - Handler function that returns the updated metadata
     */
    suppressNextArchiveSignal() {
        this.ignoreArchiveSignal = true;
    }

    pauseIncomingMessages(): number {
        // An incomplete skip cursor is not a safe handoff boundary: the next
        // process would treat the remaining old pages as new user input.
        if (this.skipInitialMessages) throw new Error('历史消息同步尚未完成，请稍后刷新会话');
        this.incomingPaused = true;
        return this.lastReceivedSeq;
    }

    resumeIncomingMessagesFrom(seq: number) {
        if (!Number.isSafeInteger(seq) || seq < 0) throw new Error('Invalid message cursor');
        this.lastReceivedSeq = seq;
        this.skipInitialMessages = false;
        this.incomingPaused = false;
        this.receiveSync.invalidate();
    }

    skipExistingMessages() {
        this.skipInitialMessages = true;
    }

    /**
     * Wait until the initial reconnect skip-catchup advances `lastReceivedSeq`
     * past historical messages so a newly posted handoff briefing cannot be
     * swallowed by an in-flight `skipInitialMessages` sweep.
     */
    async waitForInitialMessageSkip(timeoutMs = 15_000): Promise<void> {
        if (!this.skipInitialMessages) return;
        this.receiveSync.invalidate();
        const deadline = Date.now() + Math.max(0, timeoutMs);
        while (this.skipInitialMessages && !this.closed && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 40));
        }
    }

    updateMetadata(handler: (metadata: Metadata) => Metadata, options?: { strict?: boolean }) {
        return this.metadataLock.inLock(async () => {
            if (options?.strict) {
                for (let attempt = 0; attempt < 8; attempt++) {
                    if (this.closed) throw new Error('Session is closed');
                    if (!this.metadata) throw new Error('Session metadata is unavailable');
                    const updated = this.attachResolvedProjectMetadata(handler(this.metadata));
                    const answer = await this.socket.emitWithAck('update-metadata', { sid: this.sessionId, expectedVersion: this.metadataVersion, metadata: encodeBase64(encrypt(this.encryptionKey, this.encryptionVariant, updated)) });
                    if (answer.result === 'success') {
                        this.metadataVersion = answer.version;
                        this.applyMetadata(decrypt(this.encryptionKey, this.encryptionVariant, decodeBase64(answer.metadata)));
                        return;
                    }
                    if (answer.result !== 'version-mismatch') throw new Error('Metadata write was rejected');
                    if (answer.version > this.metadataVersion) {
                        this.metadataVersion = answer.version;
                        this.applyMetadata(decrypt(this.encryptionKey, this.encryptionVariant, decodeBase64(answer.metadata)));
                    }
                }
                throw new Error('Metadata remained in conflict');
            }
            await backoff(async () => {
                if (this.closed) return;
                let updated = this.attachResolvedProjectMetadata(handler(this.metadata!)); // Weird state if metadata is null - should never happen but here we are
                const answer = await this.socket.emitWithAck('update-metadata', { sid: this.sessionId, expectedVersion: this.metadataVersion, metadata: encodeBase64(encrypt(this.encryptionKey, this.encryptionVariant, updated)) });
                if (answer.result === 'success') {
                    this.applyMetadata(decrypt(this.encryptionKey, this.encryptionVariant, decodeBase64(answer.metadata)));
                    this.metadataVersion = answer.version;
                } else if (answer.result === 'version-mismatch') {
                    if (answer.version > this.metadataVersion) {
                        this.metadataVersion = answer.version;
                        this.applyMetadata(decrypt(this.encryptionKey, this.encryptionVariant, decodeBase64(answer.metadata)));
                    }
                    throw new Error('Metadata version mismatch');
                } else if (answer.result === 'error') {
                    // Hard error - ignore
                }
            });
        });
    }

    /**
     * Update session agent state
     * @param handler - Handler function that returns the updated agent state
     */
    updateAgentState(handler: (metadata: AgentState) => AgentState) {
        logger.debugLargeJson('Updating agent state', this.agentState);
        this.agentStateLock.inLock(async () => {
            await backoff(async () => {
                if (this.closed) return;
                let updated = handler(this.agentState || {});
                const answer = await this.socket.emitWithAck('update-state', { sid: this.sessionId, expectedVersion: this.agentStateVersion, agentState: updated ? encodeBase64(encrypt(this.encryptionKey, this.encryptionVariant, updated)) : null });
                if (answer.result === 'success') {
                    this.agentState = answer.agentState ? decrypt(this.encryptionKey, this.encryptionVariant, decodeBase64(answer.agentState)) : null;
                    this.agentStateVersion = answer.version;
                    logger.debug('Agent state updated', this.agentState);
                } else if (answer.result === 'version-mismatch') {
                    if (answer.version > this.agentStateVersion) {
                        this.agentStateVersion = answer.version;
                        this.agentState = answer.agentState ? decrypt(this.encryptionKey, this.encryptionVariant, decodeBase64(answer.agentState)) : null;
                    }
                    throw new Error('Agent state version mismatch');
                } else if (answer.result === 'error') {
                    // console.error('Agent state update error', answer);
                    // Hard error - ignore
                }
            });
        });
    }

    /**
     * Wait for socket buffer to flush
     */
    async flush(): Promise<void> {
        await Promise.race([this.usageOutbox.flush(), delay(10_000)]);
        await Promise.race([
            this.sendSync.invalidateAndAwait(),
            delay(10000)
        ]);
        if (!this.socket.connected) {
            return;
        }
        return new Promise((resolve) => {
            this.socket.emit('ping', () => {
                resolve();
            });
            setTimeout(() => {
                resolve();
            }, 10000);
        });
    }

    async close() {
        if (this.closed) return;
        // Set this before awaiting I/O: concurrent close calls must be idempotent.
        this.closed = true;
        await this.clusterSyncer?.flush(3_000).catch(() => {});
        await this.fileAssetInbox?.stop();
        await this.filePublications?.stop();
        this.fileShares?.clear();
        for (const pending of this.messagePersistence.values()) pending.reject(new Error('Session closed before message storage was confirmed'));
        this.messagePersistence.clear();
        await this.resourceReview.flush();
        logger.debug('[API] socket.close() called');
        this.sendSync.stop();
        this.receiveSync.stop();
        if (this.reconnectInterval) {
            clearInterval(this.reconnectInterval);
            this.reconnectInterval = null;
        }
        if (this.reconnectTimeout) {
            clearTimeout(this.reconnectTimeout);
            this.reconnectTimeout = null;
        }
        this.socket.close();
    }

    /**
     * Socket.IO turns transient DB failures inside `verifyToken` into
     * `Invalid authentication token`. Before detaching a live runner, verify via
     * HTTP that the server explicitly returns `401 { error: 'Invalid token' }`
     * (never `'Authentication failed'`, 5xx, or timeout).
     */
    private async confirmAuthRevocationAndDetach(reasonMsg: string): Promise<void> {
        if (this.authRevocationProbeInFlight || this.closed || this.ownershipLost || this.authRevoked) return;
        if (this.sessionProbeBackoff.paused) {
            this.startSmartReconnect();
            return;
        }
        this.authRevocationProbeInFlight = true;
        try {
            await axios.get(
                `${configuration.serverUrl}/v1/sessions/${encodeURIComponent(this.sessionId)}`,
                { headers: this.authHeaders(), timeout: 8_000 },
            );
            this.sessionProbeBackoff.record(200);
            // Token is actually still valid over HTTP; treat prior socket errors as transient.
            this.consecutivePermanentAuthErrors = 0;
            this.startSmartReconnect();
        } catch (probeErr) {
            const resp = (probeErr as { response?: { status?: number; data?: { error?: unknown } } } | null | undefined)?.response;
            this.sessionProbeBackoff.record(resp?.status);
            const isConfirmedRevoked = resp?.status === 401 && resp?.data?.error === 'Invalid token';
            if (isConfirmedRevoked) {
                if (!this.closed && !this.ownershipLost && !this.authRevoked) {
                    this.authRevoked = true;
                    this.ownershipLost = true;
                    this.incomingPaused = true;
                    if (this.reconnectInterval) {
                        clearInterval(this.reconnectInterval);
                        this.reconnectInterval = null;
                    }
                    if (this.reconnectTimeout) {
                        clearTimeout(this.reconnectTimeout);
                        this.reconnectTimeout = null;
                    }
                    logger.debug(`[API] Session authentication confirmed revoked over HTTP 401 Invalid token (socket: ${reasonMsg}); stopping reconnect and detaching session.`);
                    this.socket.close();
                    this.emit('ownership-lost', { reason: 'auth-revoked' });
                }
            } else {
                // Transient DB/gateway/network error — reset streak and keep reconnecting.
                this.consecutivePermanentAuthErrors = 0;
                this.startSmartReconnect();
            }
        } finally {
            this.authRevocationProbeInFlight = false;
        }
    }

    private startSmartReconnect() {
        if (this.closed || this.authRevoked || this.reconnectInterval) return;

        this.reconnectInterval = setInterval(() => {
            if (this.closed || this.authRevoked || (this.socket.connected && this.socket.active)) {
                clearInterval(this.reconnectInterval!);
                this.reconnectInterval = null;
                return;
            }
            if (!shouldReconnect()) {
                logger.debug('[API] Still not ready to reconnect');
                return;
            }
            logger.debug('[API] Attempting reconnect');
            reconnectSocketIfIdle(this.socket);
        }, 3000);

        if (shouldReconnect()) {
            logger.debug('[API] Network up + lid open — reconnecting in 1s');
            this.reconnectTimeout = setTimeout(() => {
                this.reconnectTimeout = null;
                if (!this.closed && !this.authRevoked && shouldReconnect()) reconnectSocketIfIdle(this.socket);
            }, 1000);
        }
    }
}


/**
 * A hub's or worker's duty lives in its title as a 【…】 prefix, put there by
 * the hub. The engine's own auto-titling (and a careless change_title) would
 * quietly drop it; the prefix survives unless the new title brings one of its
 * own — that is how a hub reassigns a duty.
 */
/**
 * A hub's title is its name: workers, the list and the person find it by that
 * name across tasks and engine handoffs. Once it has one, an engine does not
 * retitle it; the person renames it in the app, which writes metadata itself.
 */
export function hubTitleFixed(metadata: Metadata | null | undefined): boolean {
    return metadata?.orchestration?.role === 'hub' && !!metadata.summary?.text?.trim();
}

export function keepDutyPrefix(metadata: Metadata | null, title: string): string {
    if (!metadata?.orchestration) return title;
    const previous = /^【[^】]+】/.exec(metadata.summary?.text ?? '')?.[0];
    if (!previous || /^【[^】]+】/.test(title)) return title;
    return `${previous}${title}`.slice(0, 120);
}
