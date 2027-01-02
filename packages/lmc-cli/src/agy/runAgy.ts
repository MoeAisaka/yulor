import { TurnReliability, CORRECTION, RESCUE } from '@/modules/common/turnReliability';
import { extractTaskTargetFromPrompt } from '@/modules/orchestration/activeTaskTarget';
import { specialistMemoryAccess } from './specialistMemoryAccess';
import { assertSessionReconnectAvailable } from '@/daemon/controlClient';
import { SessionOwnershipConflict } from '@/daemon/sessionOwnership';
/**
 * Agy Session Runner
 *
 * Entry point for agy (Antigravity CLI) agent sessions, following the runOpenClaw.ts
 * pattern. The daemon spawns this as:
 *   `node dist/index.mjs agy --happy-starting-mode remote --started-by daemon`
 *
 * This drives an AgyBackend that spawns structured `agy --print` per turn and
 * forwards its AgentMessage stream through the
 * same session pipeline used by the other backends.
 */

import { readFileSync } from 'node:fs';
import { createSessionAttentionNotifier } from '@/modules/attention/attentionEvents';
import { BasePermissionHandler } from '@/utils/BasePermissionHandler';
import { createHash, randomUUID } from 'node:crypto';
import os from 'node:os';
import { join } from 'node:path';
import React from 'react';
import { render, type Instance as InkInstance } from 'ink';
import { ApiClient } from '@/api/api';
import type { ApiSessionClient } from '@/api/apiSession';
import { AcpSessionManager } from '@/agent/acp/AcpSessionManager';
import type { SessionEnvelope } from 'lmc-wire';
import { logger } from '@/ui/logger';
import { attachQueuePublisher, applyQueueModeRequest, bindQueuedReportConsumer, registerQueueControlHandlers } from '@/utils/sessionQueueControl';
import { readMessageIntent } from '@/utils/queueControlRequest';
import { createAgyAppendSystemPromptTracker, createAgyTurnQueue, resolveAgyTurnMode } from './turnQueue';
import { Credentials, readSettings } from '@/persistence';
import { initialMachineMetadata } from '@/daemon/run';
import { createSessionMetadata } from '@/utils/createSessionMetadata';
import { setupOfflineReconnection } from '@/utils/setupOfflineReconnection';
import { notifyDaemonSessionStarted } from '@/daemon/controlClient';
import type { Metadata, Session as ApiSession } from '@/api/types';
import { UNKNOWN_RECONNECT_REVISION, refreshSessionRuntimeMetadata } from '@/utils/sessionRuntimeMetadata';
import {
  claimConfidentialCleanupMarker,
  hasLocalConfidentialTranscript,
  isConfidentialSessionMetadata,
  recordConfidentialCleanupMarker,
  scrubConfidentialSessionTargets,
  sweepStaleConfidentialLocalTranscripts,
} from '@/modules/security/confidentialCleanup';
import { consumePendingHandoff, createHandoffPort } from '@/utils/handoffPort';
import { buildAutoTitleInstruction, shouldAutoTitleSession } from '@/modules/common/sessionAutoTitle';
import { startSessionProgressMonitor } from '@/modules/diagnostics/noProgress';
import { agySessionRefresh } from './sessionRefresh';
import { clearStaleRefreshMetadata, shouldClearPendingRefreshOnExit } from '@/utils/refreshState';
import { decodeBase64, encodeBase64 } from '@/api/encryption';
import { registerKillSessionHandler } from '@/claude/registerKillSessionHandler';
import {
  clampSpecialistRuntimePermissionMode,
  createSpecialistTurnOutputTracker,
  buildSpecialistEnvVars,
  createSpecialistUnreportedTurnGuard,
  readSpecialistBirthFromEnv,
  settleSpecialistTurnOutput,
  type SpecialistUnreportedTurnGuard,
} from '@/modules/yulor/specialistRuntime';
import { connectionState } from '@/utils/serverConnectionErrors';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { AgyDisplay } from '@/ui/ink/AgyDisplay';
import type { AgentMessage } from '@/agent/core';
import { normalizeRemotePermissionMode } from '@/claude/utils/permissionMode';
import { AgyBackend } from './AgyBackend';
import { inspectAgyCli } from './preflight';
import { isDingTalkConversation } from '@/modules/common/missingConversation';
import { AGY_CONTENT_SAFETY_NOTICE, formatAgyStatusMessageText, isAgyContentSafetyError, isAgyTurnCancelledError } from './stream';
import { specialistRunStorage } from '@/daemon/specialistWorkspace';
import { canUseHostAdminToolchain, getSharedRuntime } from '@/daemon/sharedRuntime';
import {
  migrateAgyConversationIfAbsent,
  prepareAgySharedAccountIsolation,
} from '@/daemon/sharedAccountIsolation';
import { applySharedRuntimeProcessEnv } from '@/daemon/sharedUserEnv';
import { createBoundLanWorkspacePromptTracker } from '@/daemon/boundLanWorkspace';
import { createPeerSessionAwarenessPromptTracker, normalizeExcludedSessionIds } from '@/daemon/peerSessionAwareness';
import {
  applyLastKnownGoodMcpSnapshot,
  applyManagedMarketplaceEnv,
  clearLastKnownGoodMcpSnapshot,
  createMarketplaceCatalogFreshnessTracker,
  extractDirectSqlMcpServers,
  fetchMarketplaceRuntimeBundleWithStatus,
  loadLastKnownGoodMcpSnapshot,
  materializeMarketplaceSkillsAndWorkflows,
  publishMarketplaceSummaryToSession,
  sessionMarketplaceToken,
  renderMarketplaceSessionPromptBlocks,
  resolveMarketplaceTurnPrompt,
  resolveGroupSafeMcpAccess,
  saveLastKnownGoodMcpSnapshot,
  syncOwnerAgyMarketplaceMcpConfig,
} from '@/modules/marketplace/marketplaceRuntime';
import {
  startOwnerMarketplaceBlindProxy,
  type OwnerMarketplaceBlindProxy,
} from '@/modules/marketplace/blindMcpProxy';
import {
  resolveSharedAccountOverrideForSession,
  startSharedAccountPolicyRuntime,
} from '@/daemon/sharedAccountPolicyProxy';
import { configuration } from '@/configuration';
import { migrateOwnerRegisteredStockAgyBridges } from '@/codex/antigravityBridgeScript';
import { startHappyServer } from '@/claude/utils/startHappyServer';
import { projectPath } from '@/projectPath';
import { readModelCatalogs } from '@/runtime/modelCatalogCache';
import { engineCapabilities } from '@/runtime/managedRuntime';
import { discoverAgyModels } from './modelDiscovery';
import { resolveAgySelection } from './modelSelection';
import { watchSessionConfiguration, WorkerConfigValidationError } from '@/modules/orchestration/workerConfig';
import { startAgentMail } from '@/modules/agentMail/agentMailLoop';
import { createNativeScheduleTracker } from '@/modules/orchestration/workerAutoArchive';
import { createWorkerFailureReporter } from '@/modules/orchestration/workerFailure';
import { createWorkerUnreportedTurnGuard } from '@/modules/orchestration/workerUnreportedTurn';
import { agyTurnUsage, createTaskMeter } from '@/modules/orchestration/meter';
import { translateAgyAcpPermissionToMissionAction, type MissionGateController } from '@/modules/missions/missionGate';
import {
  attachLiveMissionRuntime,
  createDynamicSessionMissionController,
  isMissionDispatchedPrompt,
  readMissionBirthFromEnv,
  type DynamicSessionMissionController,
  type LiveMissionRuntime,
} from '@/modules/missions/liveMissionRuntime';
import { deriveRoutineCoalesceKey } from '@/modules/yulor/routines';
import { prepareAgyAttachmentParts, registerAgyAttachments } from './attachments';
import { AgyContextUsageTracker, readAgyConversationStateSnapshot } from './contextUsage';
import { reportSessionRefreshFailure } from '@/codex/reportSessionRefreshFailure';
import { isEngineAuthError, registerEngineAuth } from '@/utils/engineAuth';
import { shouldArchiveEmptySessionOnExit } from '@/utils/emptySessionCleanup';
import { createAgyTurnNotificationCoordinator } from './turnNotifications';

export interface RunAgyOptions {
  credentials: Credentials;
  startedBy?: 'daemon' | 'terminal';
  verbose?: boolean;
  model?: string;
  effort?: string;
  permissionMode?: string;
  resume?: string;
}

/**
 * Format a mid-turn upstream retry error written to Antigravity's transcript.jsonl
 * into a concise user-facing status notice so users are not left staring at a generic
 * "no output for 5 minutes (possible SSH hang)" banner while agy retries silently.
 */
export function formatAgyUpstreamRetryNotice(rawError: string): string {
  if (isAgyContentSafetyError(rawError)) return AGY_CONTENT_SAFETY_NOTICE;
  const normalized = rawError.replace(/\s+/g, ' ').trim();
  const attemptMatch = normalized.match(/\battempt\s+(\d+)\b/i);
  const attemptLabel = attemptMatch ? `（第 ${attemptMatch[1]} 次重试）` : '';

  let summary: string;
  if (/stream idle timeout/i.test(normalized)) {
    summary = '上游流响应超时（5 分钟无返回，常见于出口上行较慢或单次上下文/图片体积较大）';
  } else if (/use of closed network connection|broken pipe|\bEOF\b|ECONNRESET|connection reset/i.test(normalized)) {
    summary = '上游网络连接中断（EOF / 连接重置）';
  } else if (/\b503\b|\b429\b|UNAVAILABLE|overloaded|RESOURCE_EXHAUSTED/i.test(normalized)) {
    summary = '上游模型服务繁忙或限流';
  } else {
    summary = normalized.slice(0, 200);
  }

  return `Antigravity 上游请求异常${attemptLabel}：${summary}。程序正在自动重试；如持续无响应，可点底部红色停止按钮中断，或新开会话减少上下文体积。`;
}

export class AgyRunnerShutdownPersistenceError extends Error {
  readonly causeError: unknown;
  readonly retryShutdown: () => Promise<{ refreshHandoff: boolean }>;

  constructor(
    causeError: unknown,
    retryShutdown: () => Promise<{ refreshHandoff: boolean }>,
  ) {
    const detail = causeError instanceof Error ? causeError.message : String(causeError);
    super(`Antigravity runner shutdown blocked on unacknowledged usage persistence: ${detail}`);
    this.name = 'AgyRunnerShutdownPersistenceError';
    this.causeError = causeError;
    this.retryShutdown = retryShutdown;
  }
}

export interface FinalizeAgyRunnerShutdownSession {
  getMetadata?: () => Metadata | null | undefined;
  updateMetadata: (
    updater: (metadata: Metadata) => Metadata,
    opts?: { strict?: boolean },
  ) => Promise<void> | void;
  sendSessionDeath: () => void;
  flush: () => Promise<void>;
  close: () => Promise<void>;
}

export function agyIdleAcpMs(headless: boolean, env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.LMC_ACP_IDLE_MS ?? env.LMC_SHARED_ACP_IDLE_MS ?? (headless ? 5 : 15) * 60_000);
  return Number.isFinite(raw) && raw > 0 ? Math.max(60_000, Math.floor(raw)) : 0;
}

export function createAgyIdleAcpTimer(options: {
  idleMs: () => number;
  busy: () => boolean;
  hasActiveAsyncWork: () => boolean;
  hibernate: (idleMs: number) => void;
}) {
  let timer: NodeJS.Timeout | undefined;
  const clear = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const schedule = () => {
    clear();
    const delay = options.idleMs();
    if (delay <= 0) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (options.busy()) return;
      // Keep checking in case a completion notice is lost. A drain resets the entire idle window.
      if (options.hasActiveAsyncWork()) return schedule();
      options.hibernate(delay);
    }, delay);
    timer.unref?.();
  };
  return { clear, schedule };
}

export interface FinalizeAgyRunnerShutdownParams {
  backend: Pick<
    AgyBackend,
    | 'dispose'
    | 'offMessage'
    | 'transferUnpersistedHandoffs'
    | 'hasUnconfirmedChildExit'
    | 'hasUnpersistedCloseState'
  >;
  onBackendMessage: (msg: AgentMessage) => void;
  getSession: () => FinalizeAgyRunnerShutdownSession;
  persistFallbackHandoff?: (
    conversationId: string,
    serializedHandoff: string | null,
  ) => Promise<void>;
  archiveRequested: boolean;
  archiveReason?: string;
  refreshHandoff: boolean;
  ownershipLost?: boolean;
  onAfterBackendSettled?: () => void;
}

export async function finalizeAgyRunnerShutdown(
  params: FinalizeAgyRunnerShutdownParams,
): Promise<{ refreshHandoff: boolean }> {
  let effectiveRefreshHandoff = params.refreshHandoff;
  let disposeError: unknown = null;

  try {
    await params.backend.dispose();
  } catch (firstErr) {
    disposeError = firstErr;
    if (params.backend.hasUnconfirmedChildExit) {
      effectiveRefreshHandoff = false;
      logger.debug('[agy] Backend dispose failed with unconfirmed child exit:', firstErr);
    }

    if (params.backend.hasUnpersistedCloseState || !params.backend.hasUnconfirmedChildExit) {
      try {
        await params.backend.dispose();
        disposeError = null;
      } catch (retryErr) {
        disposeError = retryErr;
        if (params.backend.hasUnconfirmedChildExit) {
          effectiveRefreshHandoff = false;
        }
        let transferred = false;
        if (!params.backend.hasUnconfirmedChildExit && params.persistFallbackHandoff) {
          try {
            transferred = await params.backend.transferUnpersistedHandoffs(
              params.persistFallbackHandoff,
            );
          } catch (transferErr) {
            logger.debug('[agy] Fallback usage handoff transfer failed:', transferErr);
            transferred = false;
          }
        }
        if (transferred) {
          disposeError = null;
        } else if (
          params.backend.hasUnpersistedCloseState ||
          !params.backend.hasUnconfirmedChildExit
        ) {
          // Do NOT detach `onBackendMessage` or close `session` while required usage
          // persistence/transfer remains unacknowledged; keep the live owner retryable!
          throw new AgyRunnerShutdownPersistenceError(retryErr, () =>
            finalizeAgyRunnerShutdown({
              ...params,
              refreshHandoff: effectiveRefreshHandoff,
            }),
          );
        }
      }
    }
  }

  params.backend.offMessage(params.onBackendMessage);
  params.onAfterBackendSettled?.();

  const currentSession = params.getSession();
  try {
    // Backend failure or normal shutdown must not archive a session.
    const currentMeta = currentSession.getMetadata?.();
    const clearPendingRefresh = !disposeError && shouldClearPendingRefreshOnExit(currentMeta, {
      refreshHandoff: effectiveRefreshHandoff,
      archiveRequested: params.archiveRequested,
      ownershipLost: params.ownershipLost,
    });
    if ((params.archiveRequested || clearPendingRefresh) && !disposeError) {
      await currentSession.updateMetadata((currentMetadata) => {
        const shouldClearNow = shouldClearPendingRefreshOnExit(currentMetadata, {
          refreshHandoff: effectiveRefreshHandoff,
          archiveRequested: params.archiveRequested,
          ownershipLost: params.ownershipLost,
        });
        const base = shouldClearNow
          ? clearStaleRefreshMetadata(currentMetadata, { clearPendingHandoff: params.archiveRequested })
          : currentMetadata;
        if (!params.archiveRequested) return base;
        return {
          ...base,
          lifecycleState: 'archived',
          lifecycleStateSince: Date.now(),
          archivedBy: 'cli',
          archiveReason: params.archiveReason ?? 'User terminated',
        };
      });
    }
    if (!disposeError) {
      currentSession.sendSessionDeath();
    }
    await currentSession.flush();
    await currentSession.close();
  } catch (error) {
    logger.debug('[agy] Session close failed:', error);
  }

  if (disposeError) {
    throw disposeError;
  }

  return { refreshHandoff: effectiveRefreshHandoff };
}

// A migration exception applies only to the native ID carried into this launch.
// Check the isolated store at failure time: a restored DB must not be discarded.
export function missingAgySessionPolicy(opts: {
  confidential: boolean;
  metadata: Record<string, unknown> | null;
  runtimeMetadata?: Record<string, unknown>;
  migratedId?: string;
  agyHomeDir?: string;
}): boolean | ((id: string) => boolean) {
  if (opts.confidential) return true;
  if (isDingTalkConversation(opts.metadata, opts.runtimeMetadata)) return true;
  const { migratedId, agyHomeDir } = opts;
  if (!migratedId || !/^[a-zA-Z0-9_-]{1,200}$/.test(migratedId)) return false;
  return id => id === migratedId && !readAgyConversationStateSnapshot(id, { agyHomeDir }).dbExists;
}

export async function runAgy(opts: RunAgyOptions): Promise<'stopped' | 'refresh-handoff' | 'killed' | 'crashed'> {
  const cliInfo = inspectAgyCli();
  if (!cliInfo.readyForSignIn) throw new Error('Antigravity CLI is missing or incompatible. Install the current official CLI and run lmc agy --check.');
  let modelCatalog = readModelCatalogs().agy;
  const currentCatalog = () => {
    const cached = readModelCatalogs().agy;
    if (cached && !cached.stale && cached.capturedAt > (modelCatalog?.capturedAt ?? 0)) modelCatalog = cached;
    return modelCatalog;
  };
  let initialSelection;
  try { initialSelection = resolveAgySelection(opts.model, opts.effort, modelCatalog); }
  catch {
    modelCatalog = await discoverAgyModels();
    initialSelection = resolveAgySelection(opts.model, opts.effort, modelCatalog);
  }
  const verbose = opts.verbose === true;
  const sessionTag = randomUUID();
  connectionState.setBackend('agy');

  const log = (msg: string) => {
    logger.debug(`[agy] ${msg}`);
    if (verbose) {
      console.log(`[agy] ${msg}`);
    }
  };

  const api = await ApiClient.create(opts.credentials);
  const settings = await readSettings();
  if (!settings?.machineId) {
    throw new Error('No machine ID found in settings');
  }

  // Overlap Marketplace bundle fetch with machine/session/daemon startup round-trips.
  // Strict shared-member isolation: NEVER prefetch with the owner's token when a legacy
  // shared-account override exists for the reconnecting session.
  const startupSharedRuntime = getSharedRuntime();
  const startupReconnectId = process.env.HAPPY_RECONNECT_SESSION_ID;
  const startupPreOverrideAccountId = !startupSharedRuntime
    ? resolveSharedAccountOverrideForSession(startupReconnectId, configuration.lmcHomeDir)
    : null;
  const prefetchedMarketplaceToken = sessionMarketplaceToken(startupSharedRuntime, startupPreOverrideAccountId, () => opts.credentials.token);
  const prefetchedMarketplacePromise = prefetchedMarketplaceToken
    ? fetchMarketplaceRuntimeBundleWithStatus(prefetchedMarketplaceToken).catch(() => ({ bundle: null, fetchFailed: true }))
    : null;

  await api.getOrCreateMachine({
    machineId: settings.machineId,
    metadata: initialMachineMetadata,
  });

  const forkedFromSessionId = process.env.HAPPY_FORKED_FROM_SESSION_ID;
  const forkedFromMessageId = process.env.HAPPY_FORKED_FROM_MESSAGE_ID;
  const isSideChat = process.env.HAPPY_SIDE_CHAT === '1';
  const forkAgyConversationId = process.env.HAPPY_FORK_AGY_CONVERSATION_ID;
  const initialResumeConversationId = opts.resume ?? forkAgyConversationId;
  const missionBirth = readMissionBirthFromEnv();
  const specialistBirth = readSpecialistBirthFromEnv();

  const { state, metadata } = createSessionMetadata({
    flavor: 'agy',
    machineId: settings.machineId,
    startedBy: opts.startedBy,
    ...(forkedFromSessionId ? { parentSessionId: forkedFromSessionId } : {}),
    ...(forkedFromMessageId ? { forkedFromMessageId } : {}),
    ...(isSideChat ? { isSideChat: true } : {}),
  });
  metadata.agentBuild = createHash('sha256').update(readFileSync(join(projectPath(), 'dist', 'index.mjs'))).digest('hex');
  metadata.modelMode = initialSelection.model;
  metadata.effortLevel = initialSelection.effort;
  metadata.permissionMode = specialistBirth
    ? specialistBirth.permissionMode
    : (normalizeRemotePermissionMode(opts.permissionMode) ?? 'default');
  metadata.sessionCapabilities = engineCapabilities('agy');
  if (missionBirth) {
    metadata.missionId = missionBirth.missionId;
    metadata.missionGated = true;
  }
  if (specialistBirth) {
    metadata.specialist = specialistBirth;
  }
  if (initialResumeConversationId) {
    metadata.agyConversationId = initialResumeConversationId;
  }
  const reconnectId = process.env.HAPPY_RECONNECT_SESSION_ID;
    if (reconnectId) await assertSessionReconnectAvailable(reconnectId);
  const key = process.env.HAPPY_RECONNECT_ENCRYPTION_KEY;
  const variant = process.env.HAPPY_RECONNECT_ENCRYPTION_VARIANT;
  let response: ApiSession | null;
  if (reconnectId) {
    if (!key || (variant !== 'legacy' && variant !== 'dataKey')) throw new Error('Invalid session reconnect identity');
    response = { id: reconnectId, seq: Number(process.env.HAPPY_RECONNECT_SEQ ?? 0), metadata,
      metadataVersion: UNKNOWN_RECONNECT_REVISION, agentState: state, agentStateVersion: UNKNOWN_RECONNECT_REVISION,
      encryptionKey: decodeBase64(key), encryptionVariant: variant };
  } else response = await api.getOrCreateSession({ tag: sessionTag, metadata, state });
  if (response) {
    log(`Happy Session ID: ${response.id}`);
  }

  if (response) {
    try {
      await notifyDaemonSessionStarted(response.id, metadata, {
        encryptionKey: encodeBase64(response.encryptionKey),
        encryptionVariant: response.encryptionVariant,
        seq: response.seq,
        metadataVersion: response.metadataVersion,
        agentStateVersion: response.agentStateVersion,
      });
    } catch (error) {
        if (error instanceof SessionOwnershipConflict) throw error;
      logger.debug('[agy] Failed to report session to daemon:', error);
    }
  }

  let session: ApiSessionClient;
  let checkAuthentication: ReturnType<typeof registerEngineAuth>;
  const { session: initialSession, reconnectionHandle } = setupOfflineReconnection({
    api,
    sessionTag,
    metadata,
    state,
    response,
    onSessionSwap: (newSession) => {
      session = newSession;
      checkAuthentication = registerEngineAuth(newSession, 'agy', process.cwd());
      void session.updateMetadata(m => ({ ...m, sessionCapabilities: { ...metadata.sessionCapabilities!, refresh: false, engineHandoff: false, cancelRefresh: false } }));
    },
  });
  session = initialSession;
  checkAuthentication = registerEngineAuth(session, 'agy', process.cwd());
  const refreshCursor = process.env.HAPPY_REFRESH_RECEIVE_SEQ;
  const isRefreshRelaunch = refreshCursor !== undefined;
  let migrated = process.env.HAPPY_MIGRATION_TARGET === '1';
  if (reconnectId) {
    session.suppressNextArchiveSignal();
    if (isRefreshRelaunch) session.resumeIncomingMessagesFrom(Number(refreshCursor));
    else session.skipExistingMessages();
    await session.updateMetadata(m => {
      if (m.machineId && m.machineId !== metadata.machineId) migrated = true;
      const switched = m.flavor !== undefined && m.flavor !== 'agy';
      const nextModelMode = switched || opts.model
        ? metadata.modelMode
        : (m.modelMode ?? metadata.modelMode);
      const nextEffortLevel = switched || opts.effort
        ? metadata.effortLevel
        : (opts.model && opts.model !== m.modelMode
          ? metadata.effortLevel
          : (m.effortLevel !== undefined ? m.effortLevel : metadata.effortLevel));
      const nextPermissionMode = switched || opts.permissionMode
        ? metadata.permissionMode
        : (m.permissionMode ?? metadata.permissionMode);
      return {
        ...refreshSessionRuntimeMetadata(m, metadata),
        sessionCapabilities: metadata.sessionCapabilities,
        agentBuild: metadata.agentBuild,
        modelMode: nextModelMode,
        effortLevel: nextEffortLevel,
        permissionMode: nextPermissionMode,
        sessionConfigState: isRefreshRelaunch ? 'verifying' : 'applied',
        sessionConfigError: undefined,
        sessionConfigErrorKind: undefined,
        sessionConfigStage: undefined,
        ...(isRefreshRelaunch
          ? { sessionConfigUpdatedAt: Date.now() }
          : { sessionConfigRequestedAt: undefined }),
        lifecycleState: 'running',
        archivedBy: undefined,
      };
    });
  }
  session.setOwnerMachineId(metadata.machineId);


  const sessionManager = new AcpSessionManager();
  const messageQueue = createAgyTurnQueue();
  attachQueuePublisher(messageQueue, session, session.getMetadata()?.queueMode);
  const consumeQueuedReport = bindQueuedReportConsumer(messageQueue);
  let shouldExit = false;
  let refreshHandoff = false;
  let archiveRequested = false;
  let ownershipLost = false;
  let hadUserInteraction = Boolean(reconnectId || initialResumeConversationId);
  let abortController = new AbortController();
  let thinking = false;
  let turnActive = false;
  let lastUpstreamRetrySummary: string | null = null;
  const rawTurnStallNoticeMs = process.env.LMC_NO_PROGRESS_TIMEOUT_MS
    ? Number(process.env.LMC_NO_PROGRESS_TIMEOUT_MS)
    : (process.env.LMC_TURN_STALL_NOTICE_MS ? Number(process.env.LMC_TURN_STALL_NOTICE_MS) : Number.NaN);
  const progressThresholdMs = Number.isFinite(rawTurnStallNoticeMs) && rawTurnStallNoticeMs >= 1000
    ? Math.floor(rawTurnStallNoticeMs)
    : undefined;
  let autonomousTurnActive = false;
  let autonomousCancelRequested = false;
  const autonomousSettledWaiters: Array<() => void> = [];
  const notifyAutonomousTurnSettled = () => {
    if (autonomousSettledWaiters.length === 0) return;
    const waiters = autonomousSettledWaiters.splice(0, autonomousSettledWaiters.length);
    for (const resolve of waiters) {
      resolve();
    }
  };
  const waitForAutonomousTurnSettled = (signal: AbortSignal): Promise<void> => {
    if (!autonomousTurnActive || shouldExit || signal.aborted) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const done = () => {
        signal.removeEventListener('abort', done);
        resolve();
      };
      signal.addEventListener('abort', done, { once: true });
      autonomousSettledWaiters.push(done);
    });
  };

  let usageTurn = { id: '', model: null as string | null, startedAt: 0 };
  const mergedReconnectMeta = reconnectId ? session.getMetadata() : null;
  const restoredSelection = (() => {
    if (!mergedReconnectMeta) return initialSelection;
    try {
      return resolveAgySelection(
        mergedReconnectMeta.modelMode ?? initialSelection.model,
        mergedReconnectMeta.effortLevel !== undefined ? mergedReconnectMeta.effortLevel : initialSelection.effort,
        currentCatalog(),
      );
    } catch {
      return initialSelection;
    }
  })();
  let displayedModel = restoredSelection.model;
  let currentEffort = restoredSelection.effort;
  const rawRestoredPermissionMode = normalizeRemotePermissionMode(
    mergedReconnectMeta?.permissionMode ?? opts.permissionMode,
  ) ?? 'default';
  let permissionMode = specialistBirth
    ? clampSpecialistRuntimePermissionMode('agy', rawRestoredPermissionMode, specialistBirth)
    : rawRestoredPermissionMode;
  const handoff = createHandoffPort(session, 'Antigravity', 'agy', () => {
    const id = session.getMetadata()?.agyConversationId;
    return id ? { engine: 'Antigravity', id } : null;
  });
  const refresh = agySessionRefresh(session, handoff, {
    idle: () => !turnActive && !autonomousTurnActive && messageQueue.size() === 0,
    settings: () => ({ model: displayedModel, effort: currentEffort, permissionMode }),
    retireBackend: () => backend.closeForHandoff(),
    configureQueue: request => applyQueueModeRequest(request, messageQueue, session),
    exit: () => { refreshHandoff = true; shouldExit = true; messageQueue.close(); abortController.abort(); notifyAutonomousTurnSettled(); },
  });
  const sharedRuntime = getSharedRuntime();
  const isDingTalk = () => isDingTalkConversation(session.getMetadata(), sharedRuntime?.metadata);
  let activeConversationId: string | undefined =
    initialResumeConversationId ??
    (sharedRuntime?.resume && typeof sharedRuntime.metadata.agyConversationId === 'string'
      ? (sharedRuntime.metadata.agyConversationId as string)
      : undefined) ??
    (reconnectId && typeof session.getMetadata()?.agyConversationId === 'string'
      ? session.getMetadata()!.agyConversationId
      : undefined);
  if (activeConversationId) {
    hadUserInteraction = true;
  }
  const sessionOverrideAccountId = !sharedRuntime
    ? resolveSharedAccountOverrideForSession(session.sessionId, configuration.lmcHomeDir)
    : null;
  const policyAccountId = sharedRuntime?.accountId ?? sessionOverrideAccountId;
  // Server-authoritative transfer provenance: when migrating a transferred session,
  // use ONLY the server-recorded native conversation ID (never fall back to client-writable metadata).
  const transferProvenance = sharedRuntime
    ? (sharedRuntime.transferProvenance ?? null)
    : (!policyAccountId && typeof session.getMetadata()?.transferredFromAccountId === 'string'
        ? await session.fetchTransferProvenance()
        : null);
  const authoritativeMigrationConversationId = sessionOverrideAccountId
    ? activeConversationId
    : (transferProvenance?.agyConversationId ?? undefined);
  // For legacy override sessions (`sessionOverrideAccountId` without `sharedRuntime`), `session.getAuthToken()`
  // is the host owner's token — never fetch the owner's Marketplace bundle for a shared member session.
  const getMarketplaceToken = () => sessionMarketplaceToken(sharedRuntime, policyAccountId, () => session.getAuthToken?.() ?? null);
  const effectiveMarketplaceToken = getMarketplaceToken();
  const initialMarketplaceFetch = (policyAccountId && !sharedRuntime)
    ? { bundle: null, fetchFailed: false }
    : (prefetchedMarketplacePromise && effectiveMarketplaceToken === prefetchedMarketplaceToken
        ? await prefetchedMarketplacePromise
        : await fetchMarketplaceRuntimeBundleWithStatus(effectiveMarketplaceToken));
  const rawMarketplaceBundle = initialMarketplaceFetch.bundle;
  const lkgMcpSnapshot = process.env.HAPPY_MCP_USE_LKG_SNAPSHOT === '1'
    ? loadLastKnownGoodMcpSnapshot(session.sessionId)
    : null;
  let rolledBackToLkg = Boolean(lkgMcpSnapshot);
  let marketplaceBundle = lkgMcpSnapshot
    ? applyLastKnownGoodMcpSnapshot(rawMarketplaceBundle, lkgMcpSnapshot)
    : rawMarketplaceBundle;
  let marketplaceNeedsRecovery = initialMarketplaceFetch.fetchFailed;
  // Servers Yulor wrote into the owner's agy config. A shared session reads them from its policy runtime.
  let ownerMountedMcpServers: string[] = [];
  let ownerBlindMcpProxy: OwnerMarketplaceBlindProxy | null = null;
  const ownerAuthTokenGetter = () => (typeof session.getAuthToken === 'function' ? session.getAuthToken() : null);
  const sharedAuthTokenGetter = sharedRuntime
    ? () => (typeof session.getAuthToken === 'function' ? session.getAuthToken() : sharedRuntime.token)
    : undefined;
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
  let sharedPolicyRuntime = policyAccountId
    ? await startSharedAccountPolicyRuntime({
        accountId: policyAccountId,
        accountUsername: sharedRuntime?.accountUsername,
        marketplaceBundle,
        quickAskOnly: isQuickAskSession,
        confidentialOnly: isConfidentialSession,
        specialistServiceOnly: isSpecialistServiceSession,
        useHostAdminToolchain: canUseHostAdminToolchain(sharedRuntime),
        getAuthToken: sharedAuthTokenGetter,
        workspaceDir: sharedRuntime ? process.cwd() : undefined,
        engine: 'agy',
        lmcHomeDir: configuration.lmcHomeDir,
      })
    : null;
  if (!policyAccountId) {
    // Non-shared owner sessions invoke `antigravity-mcp.cjs` registered in `~/.gemini/config/mcp_config.json`
    // (which defaults to `~/.lmc/agent/antigravity-mcp.cjs` even when LMC_HOME_DIR is `~/.lmc/agent-company`).
    // Atomically migrate exact known legacy stock spawnSync shims to the current release bridge while preserving custom scripts.
    const mig = migrateOwnerRegisteredStockAgyBridges(configuration.lmcHomeDir);
    if (mig.migratedPaths.length > 0) {
      logger.debug(`[agy] Migrated legacy stock antigravity-mcp.cjs (${mig.migratedPaths.length}) to current release bridge.`);
    }
  }
  if (!policyAccountId && marketplaceBundle) {
    const hostAgyCliDir = join(os.homedir(), '.gemini', 'antigravity-cli');
    materializeMarketplaceSkillsAndWorkflows(marketplaceBundle, {
      skillDirs: [join(hostAgyCliDir, 'skills'), join(os.homedir(), '.agents', 'skills')],
      workflowDirs: [join(hostAgyCliDir, 'global_workflows')],
    });
    ownerBlindMcpProxy = await startOwnerMarketplaceBlindProxy({
      servers: marketplaceBundle.mcpServers,
      engine: 'agy',
      getAuthToken: ownerAuthTokenGetter,
    });
    const ownerMcpServers = ownerBlindMcpProxy ? ownerBlindMcpProxy.rewrittenServers : marketplaceBundle.mcpServers;
    ownerMountedMcpServers = syncOwnerAgyMarketplaceMcpConfig(
      { mcpServers: ownerMcpServers },
      join(os.homedir(), '.gemini', 'config', 'mcp_config.json'),
    );
  }
  const ownerDirectSqlServers = !policyAccountId && marketplaceBundle
    ? extractDirectSqlMcpServers(marketplaceBundle.mcpServers)
    : [];
  const groupSafeAccess = (bundle: typeof marketplaceBundle) => resolveGroupSafeMcpAccess(bundle, {
    serverNames: sharedPolicyRuntime ? Object.keys(sharedPolicyRuntime.mcpServers) : ownerMountedMcpServers,
    directSqlServerNames: ownerDirectSqlServers.map((server) => server.serverName),
    groupSafeReadOnlyNmemMounted: sharedPolicyRuntime?.groupSafeReadOnlyNmemMounted === true,
  });
  const specialistAccess = (bundle: typeof marketplaceBundle) => {
    if (!specialistBirth || !bundle) {
      return { mode: specialistBirth?.permissionMode ?? null, mcpServers: [] as string[], directSqlServers: [] as string[], readOnlyNmem: false, writableNmem: false };
    }
    // Fail-closed intersection: only auto-authorize MCP servers that are BOTH currently present in the
    // live allowlisted Marketplace bundle AND verified as Yulor-managed mounted servers (so revoked servers
    // and manually-configured shadowed servers can never be auto-approved).
    const mountedManagedSet = new Set<string>(
      (sharedPolicyRuntime ? Object.keys(sharedPolicyRuntime.mcpServers) : ownerMountedMcpServers)
        .filter((name) => Boolean(name) && name !== 'lmc' && name !== 'nowledge-mem'),
    );
    const verifiedMcpServers = bundle.mcpServers
      .map((s) => s.serverName)
      .filter((name) => Boolean(name) && mountedManagedSet.has(name));
    const directSqls = !policyAccountId
      ? extractDirectSqlMcpServers(bundle.mcpServers).map((s) => s.serverName)
      : [];
    const memory = specialistMemoryAccess(bundle, sharedPolicyRuntime);
    const { readOnlyNmem: hasVerifiedNmem, writableNmem } = memory;
    const effectiveMode = specialistBirth.permissionMode === 'read-only' || permissionMode === 'read-only' || permissionMode === 'plan'
      ? 'read-only' as const
      : specialistBirth.permissionMode;
    return {
      mode: effectiveMode,
      mcpServers: [...new Set(verifiedMcpServers)],
      directSqlServers: directSqls,
      readOnlyNmem: hasVerifiedNmem,
      writableNmem,
    };
  };
  const refreshGroupSafeAccess = (bundle: typeof marketplaceBundle) => {
    const access = groupSafeAccess(bundle);
    backend.setGroupSafeMcpServers(
      access.mcpServers,
      access.directSqlServers,
      access.groupSafeReadOnlyNmem,
      bundle?.groupSafeOnly === true,
      sharedPolicyRuntime?.sharedReadOnlySpaceIds,
    );
    if (specialistBirth) {
      const specAccess = specialistAccess(bundle);
      backend.setSpecialistAccess(
        specAccess.mode,
        specAccess.mcpServers,
        specAccess.directSqlServers,
        specAccess.readOnlyNmem,
        specAccess.writableNmem,
      );
    }
  };
  void publishMarketplaceSummaryToSession(session, marketplaceBundle);
  let ownerMarketplaceCatalogPrompt = !policyAccountId && marketplaceBundle
    ? renderMarketplaceSessionPromptBlocks(marketplaceBundle, {
        actorRole: 'admin',
      })
    : '';
  let marketplaceCatalogInjected = Boolean(activeConversationId);
  // Restore only dispatch information on resume. The provider already has the previous catalog.
  let restoreOwnerRoster = marketplaceCatalogInjected && !policyAccountId && marketplaceBundle?.groupSafeOnly !== true
    && !isQuickAskSession && !isConfidentialSession && !isSpecialistServiceSession;
  const boundLanWorkspaceTracker = createBoundLanWorkspacePromptTracker();
  let currentPeerAwareness = true;
  let currentPeerExcludedSessionIds: string[] = [];
  let currentAppendSystemPrompt: string | undefined;
  const appendSystemPromptTracker = createAgyAppendSystemPromptTracker();
  const agyIsolation = policyAccountId
    ? prepareAgySharedAccountIsolation({
        accountId: specialistRunStorage(sharedRuntime)?.accountId ?? policyAccountId,
        accountUsername: sharedRuntime?.accountUsername,
        workspaceDir: process.cwd(),
        lmcHomeDir: configuration.lmcHomeDir,
        managedMcpServers: sharedPolicyRuntime?.mcpServers,
        managedEnv: sharedPolicyRuntime?.env,
        managedPluginLinks: sharedPolicyRuntime?.agyPluginLinks,
        ignoreWorkspaceConfig: isSpecialistServiceSession || Boolean(sessionOverrideAccountId),
        specialistSessionId: specialistBirth ? session.sessionId : undefined,
        preserveHostConversationId: authoritativeMigrationConversationId,
        preserveConversationSourceAccountId: transferProvenance?.sourceAccountId,
        preserveConversationAllowHostSource: Boolean(
          sessionOverrideAccountId || transferProvenance?.sourceIsHostOwner === true,
        ),
        userRoot: sharedPolicyRuntime?.userRoot,
        userSshDir: sharedPolicyRuntime?.userSshDir,
        spaceId: sharedPolicyRuntime?.spaceId,
        sharedReadOnlySpaceId: sharedPolicyRuntime?.sharedReadOnlySpaceId,
        lanDevices: sharedPolicyRuntime?.lanDevices,
        sshConfigPath: sharedPolicyRuntime?.userSshConfigPath,
        portRange: sharedPolicyRuntime?.portRange,
        marketplaceBundle,
        quickAskOnly: isQuickAskSession,
        confidentialOnly: isConfidentialSession,
        specialistServiceOnly: isSpecialistServiceSession,
        preserveManagedMcpsOnMissingBundle: initialMarketplaceFetch.fetchFailed,
      })
    : null;
  const marketplaceFreshness = (policyAccountId && !sharedRuntime)
    ? null
    : createMarketplaceCatalogFreshnessTracker({
        initialBundle: marketplaceBundle,
        getAuthToken: getMarketplaceToken,
        onUpdated: (nextBundle) => {
          // First, so a revoked server loses its approval even if a later step throws.
          refreshGroupSafeAccess(nextBundle);
          if (!policyAccountId) {
            const hostAgyCliDir = join(os.homedir(), '.gemini', 'antigravity-cli');
            materializeMarketplaceSkillsAndWorkflows(nextBundle, {
              skillDirs: [join(hostAgyCliDir, 'skills'), join(os.homedir(), '.agents', 'skills')],
              workflowDirs: [join(hostAgyCliDir, 'global_workflows')],
            });
            ownerMarketplaceCatalogPrompt = renderMarketplaceSessionPromptBlocks(nextBundle, {
              actorRole: 'admin',
            });
            ownerBlindMcpProxy?.updateBundle(nextBundle);
          } else {
            sharedPolicyRuntime?.syncMarketplaceRules(nextBundle);
            agyIsolation?.syncMarketplaceRules(nextBundle);
          }
          void publishMarketplaceSummaryToSession(session, nextBundle, { stampMcpRevision: false });
        },
      });
  if (!policyAccountId && transferProvenance && !transferProvenance.sourceIsHostOwner && transferProvenance.agyConversationId) {
    const migrated = migrateAgyConversationIfAbsent({
      conversationId: transferProvenance.agyConversationId,
      targetAgyCliDir: join(os.homedir(), '.gemini', 'antigravity-cli'),
      sourceAccountId: transferProvenance.sourceAccountId,
      targetAccountId: null,
      allowHostSource: false,
      lmcHomeDir: configuration.lmcHomeDir,
    });
    if (migrated) {
      logger.debug(`[agy] Migrated conversation ${transferProvenance.agyConversationId} from shared account ${transferProvenance.sourceAccountId} to host`);
    }
  }
  if (sharedPolicyRuntime) {
    applySharedRuntimeProcessEnv(sharedPolicyRuntime.env, process.env, sharedPolicyRuntime);
  }
  const currentAgyScrubTarget = () => {
    const convId = activeConversationId
      ?? (typeof session.getMetadata()?.agyConversationId === 'string' ? session.getMetadata()?.agyConversationId : null);
    if (!convId) return null;
    return {
      engine: 'agy' as const,
      conversationId: convId,
      agyAppDataDir: agyIsolation?.agyCliHomeDir ?? null,
    };
  };
  const recordAgyConfidentialMarker = (handoff = false) => {
    if (!isConfidentialSession) return;
    const target = currentAgyScrubTarget();
    if (!target) return;
    recordConfidentialCleanupMarker(
      configuration.lmcHomeDir,
      session.sessionId,
      target,
      handoff ? { handoff: true } : undefined,
    );
  };
  let confidentialScrubbed = false;
  const finalizeAgyConfidentialTranscripts = (handoff: boolean) => {
    if (!isConfidentialSession || confidentialScrubbed) return;
    confidentialScrubbed = true;
    if (handoff) {
      recordAgyConfidentialMarker(true);
      return;
    }
    scrubConfidentialSessionTargets(configuration.lmcHomeDir, session.sessionId, currentAgyScrubTarget());
  };
  if (isConfidentialSession) {
    // Claim our own marker (and scrub prior-engine artifacts after any engine switch) BEFORE sweeping stale markers.
    claimConfidentialCleanupMarker(configuration.lmcHomeDir, session.sessionId, 'agy', currentAgyScrubTarget());
    sweepStaleConfidentialLocalTranscripts(configuration.lmcHomeDir, { excludeSessionId: session.sessionId });
    // Confidential local DBs are intentionally scrubbed when a previous runner exits/stops.
    // Never pass a scrubbed/missing conversationId to `--resume` / `session/resume`, or ACP will deadlock.
    const initialTarget = currentAgyScrubTarget();
    if (activeConversationId && (!initialTarget || !hasLocalConfidentialTranscript(initialTarget))) {
      log(`[agy] Confidential session local conversation ${activeConversationId} was scrubbed/absent on disk; starting fresh native conversation`);
      activeConversationId = undefined;
      marketplaceCatalogInjected = false;
      void session.updateMetadata((m) => {
        if (!m.agyConversationId) return m;
        const next = { ...m };
        delete next.agyConversationId;
        return next;
      });
    }
  }
  const ownerAgyManagedEnv: Record<string, string> = {};
  if (!policyAccountId && marketplaceBundle?.managedEnv) {
    applyManagedMarketplaceEnv(ownerAgyManagedEnv, marketplaceBundle.managedEnv);
  }
  const nativeEnvironment: NodeJS.ProcessEnv = {
    ...ownerAgyManagedEnv,
    ...(agyIsolation?.env ?? {}),
    LMC_AGY_MCP_MODULE: join(projectPath(), 'dist', 'codex', 'happyMcpStdioBridge.mjs'),
  };
  const contextUsage = new AgyContextUsageTracker(
    agyIsolation ? { agyHomeDir: agyIsolation.agyCliHomeDir } : undefined,
  );
  const persistFallbackHandoff = async (
    conversationId: string,
    serializedHandoff: string | null,
  ): Promise<void> => {
    await session.updateMetadata(
      (m) => {
        const next = { ...(m.agyUsageHandoffs ?? {}) };
        if (serializedHandoff === null) {
          delete next[conversationId];
        } else {
          next[conversationId] = serializedHandoff;
        }
        return {
          ...m,
          agyUsageHandoffs: Object.keys(next).length > 0 ? next : undefined,
        };
      },
      { strict: true },
    );
  };
  const initialGroupSafeAccess = groupSafeAccess(marketplaceBundle);
  const initialSpecialistAccess = specialistAccess(marketplaceBundle);
  const liveMissionRuntime: LiveMissionRuntime | null = missionBirth
    ? await attachLiveMissionRuntime({
      missionId: missionBirth.missionId,
      daemonInstanceId: missionBirth.daemonInstanceId,
      engine: 'agy',
      permissionMode,
      machineId: settings.machineId,
      sessionId: session.sessionId,
      worktreeRoot: process.cwd(),
      canonicalRepoRoot: missionBirth.canonicalRepoRoot,
      token: typeof session.getAuthToken === 'function' ? session.getAuthToken() : opts.credentials.token,
      isSharedAccount: Boolean(policyAccountId),
    })
    : null;
  let nudgeSessionMissionLoop: (() => void) | undefined;
  const dynamicMission: DynamicSessionMissionController | null = !missionBirth && !specialistBirth && marketplaceBundle?.groupSafeOnly !== true && !isQuickAskSession
    ? createDynamicSessionMissionController({
      engine: 'agy',
      machineId: settings.machineId,
      sessionId: session.sessionId,
      getWorktreeRoot: () => session.getMetadata()?.path || process.cwd(),
      getModel: () => (displayedModel && displayedModel !== 'default' ? displayedModel : undefined),
      getPermissionMode: () => permissionMode,
      getToken: () => (typeof session.getAuthToken === 'function' ? session.getAuthToken() : opts.credentials.token),
      onDraftProposed: () => nudgeSessionMissionLoop?.(),
      isSharedAccount: Boolean(policyAccountId),
    })
    : null;
  const approvalAttention = createSessionAttentionNotifier(() => session);
  const approvals = specialistBirth?.permissionMode === 'default' && !specialistBirth.specialistChildWorker
    ? new class extends BasePermissionHandler {
      protected getLogPrefix() { return '[Specialist]'; }
      request(params: Record<string, any>): Promise<boolean> {
        const id = randomUUID();
        const toolName = String(params.toolCall?.name || params.toolCall?.title || 'tool');
        const input = params.toolCall?.rawInput ?? params.toolCall?.input ?? {};
        return new Promise((resolve, reject) => {
          this.pendingRequests.set(id, { toolName, input, reject, resolve: result =>
            resolve(result.decision === 'approved' || result.decision === 'approved_for_session') });
          this.addPendingRequestToState(id, toolName, input);
          approvalAttention.pending(id, { kind: 'permission', what: 'tool_permission', name: toolName, requestId: id });
        });
      }
    }(session, approvalAttention) : null;
  let waitingHub = 0;
  const backend = new AgyBackend({
    onWorkerPermissionDenied: async (id, tool) => {
      waitingHub++;
      try { return await session.requestHubDecision(id, tool, {}); } finally { waitingHub--; }
    },
    onSpecialistPermissionRequest: approvals ? params => approvals.request(params) : undefined,
    conversationId: activeConversationId,
    cwd: process.cwd(),
    permissionMode,
    model: displayedModel,
    transport: cliInfo.supportsAcp === false ? 'print' : undefined,
    allowFreshSessionOnNotFound: missingAgySessionPolicy({
      confidential: isConfidentialSession,
      metadata: session.getMetadata(),
      runtimeMetadata: sharedRuntime?.metadata,
      migratedId: migrated || (sharedRuntime?.clusterManaged && sharedRuntime.resume) ? activeConversationId : undefined,
      agyHomeDir: agyIsolation?.agyCliHomeDir,
    }),
    onConversationCleared: () => {
      activeConversationId = undefined;
      marketplaceCatalogInjected = false;
      void session.updateMetadata((m) => {
        if (!m.agyConversationId) return m;
        const next = { ...m };
        delete next.agyConversationId;
        return next;
      });
    },
    onConversationId: id => {
      activeConversationId = id;
      session.updateMetadata(m => ({ ...m, agyConversationId: id }));
      recordAgyConfidentialMarker(false);
    },
    confirmUsageDurable: () => session.ensureUsageDurable(),
    loadFallbackHandoff: (id) => session.getMetadata()?.agyUsageHandoffs?.[id] ?? null,
    persistFallbackHandoff,
    env: nativeEnvironment,
    agyHomeDir: agyIsolation?.agyCliHomeDir,
    nativeMemory: marketplaceBundle?.memoryEnabled !== false && (marketplaceBundle?.memoryBackend === 'native' || marketplaceBundle?.memoryBackend === 'dual-shadow'),
    groupSafeOnly: marketplaceBundle?.groupSafeOnly === true,
    groupSafeMcpServers: initialGroupSafeAccess.mcpServers,
    groupSafeDirectSqlServers: initialGroupSafeAccess.directSqlServers,
    groupSafeReadOnlyNmem: initialGroupSafeAccess.groupSafeReadOnlyNmem,
    sharedReadOnlySpaceIds: sharedPolicyRuntime?.sharedReadOnlySpaceIds,
    // A private chat of the same account shares this profile; its memory route must never be approved here.
    confirmReadOnlyNmemRoute: () => agyIsolation?.isManagedMcpServerCurrent('nowledge-mem') === true,
    specialistPermissionMode: initialSpecialistAccess.mode,
    specialistAllowedMcpServers: initialSpecialistAccess.mcpServers,
    specialistDirectSqlServers: initialSpecialistAccess.directSqlServers,
    specialistReadOnlyNmem: initialSpecialistAccess.readOnlyNmem,
    specialistWritableNmem: initialSpecialistAccess.writableNmem,
    missionGated: session.getMetadata()?.missionGated === true && Boolean(session.getMetadata()?.missionId),
    isMissionGated: () => Boolean(liveMissionRuntime) || dynamicMission?.isMissionGateActiveForCurrentTurn() === true,
    onMissionPermissionRequest: async (params) => {
      const action = translateAgyAcpPermissionToMissionAction(params, process.cwd());
      if (liveMissionRuntime) {
        const verdict = await liveMissionRuntime.authorizeToolCall(action);
        return verdict.allowed;
      }
      if (dynamicMission?.isMissionGateActiveForCurrentTurn()) {
        const verdict = await dynamicMission.authorizeToolCall(action);
        return verdict.allowed;
      }
      const gate = (opts as { missionGateController?: MissionGateController }).missionGateController;
      if (!gate) return false;
      const verdict = await gate.authorize(action);
      return verdict.allowed;
    },
    log,
  });

  const applySelection = (model: string | null | undefined, effort: string | null | undefined) => {
    const selected = resolveAgySelection(model, effort, currentCatalog());
    displayedModel = selected.model;
    currentEffort = selected.effort;
  };
  const stopWatchingConfiguration = watchSessionConfiguration(session, 'agy', patch => {
    if (patch.modelMode !== undefined || patch.effortLevel !== undefined) {
      applySelection(patch.modelMode !== undefined ? patch.modelMode : displayedModel,
        patch.effortLevel !== undefined ? patch.effortLevel : patch.modelMode !== undefined ? undefined : currentEffort);
    }
    if (patch.permissionMode !== undefined) {
      const normalizedPatchPerm = normalizeRemotePermissionMode(patch.permissionMode ?? undefined) ?? 'default';
      permissionMode = specialistBirth
        ? clampSpecialistRuntimePermissionMode('agy', normalizedPatchPerm, specialistBirth)
        : normalizedPatchPerm;
    }
  });

  // Terminal UI (only with a real TTY; the daemon runs headless).
  const messageBuffer = new MessageBuffer();
  const hasTTY = Boolean(process.stdout.isTTY && process.stdin.isTTY);
  let inkInstance: InkInstance | null = null;

  const sendEnvelopes = (envelopes: SessionEnvelope[]) => {
    for (const envelope of envelopes) {
      session.sendSessionProtocolMessage(envelope);
    }
  };

  let lastPublishedSleepJson = 'null';
  const publishSleepState = (next: import('lmc-wire').AgentSleepState | null) => {
    const serialized = JSON.stringify(next ?? null);
    if (serialized === lastPublishedSleepJson) return;
    lastPublishedSleepJson = serialized;
    try {
      void session.updateAgentState((current) => ({ ...current, sleepState: next ?? null }));
    } catch {
      // Ignore best-effort agentState publish failures during shutdown
    }
  };
  const nativeSchedules = createNativeScheduleTracker({
    onChange: state => {
      publishSleepState(state);
      if (!state && !shouldExit && !turnActive && !autonomousTurnActive) scheduleIdleAcpHibernate();
    },
  });
  // On reconnect or tag-resume after a crash/restart, clear any persisted sleepState from the previous process.
  if (reconnectId || response?.agentState?.sleepState != null) {
    try {
      void session.updateAgentState((current) => ({ ...current, sleepState: null }));
    } catch {
      // Best-effort clear on reconnect
    }
  }
  const agyTaskMeter = createTaskMeter();
  let lastTurnWasRoutine = false;
  const turnNotifications = createAgyTurnNotificationCoordinator({
    onAsyncWorkDrained: () => {
      if (!shouldExit && !turnActive && !autonomousTurnActive) scheduleIdleAcpHibernate();
    },
    getSession: () => session,
    isGroupBot: () => marketplaceBundle?.groupSafeOnly === true,
    hasQueuedMessages: () => messageQueue.size() > 0,
    hasActiveScheduledTask: () => nativeSchedules.getSleepState() !== null,
    isMissionRunning: () => Boolean(
      liveMissionRuntime?.isRunning()
      || dynamicMission?.getAttachedRuntime()?.isRunning(),
    ),
    isRoutineTurn: () => lastTurnWasRoutine,
  });
  let lastTurnAssistantText = '';
  const specialistTurnTracker = createSpecialistTurnOutputTracker();
  let correctingLoop = false;
  let userAborted = false;
  const isHeadless = () => !!specialistBirth || session.getMetadata()?.orchestration?.role === 'worker';
  const reliability = new TurnReliability({
    metadata: () => session.getMetadata(),
    headless: isHeadless,
    queued: () => messageQueue.size() > 0,
    waiting: () => userAborted || shouldExit || waitingHub > 0 || !!approvals?.hasPendingRequests()
      || !!Object.keys(session.getAgentState()?.requests ?? {}).length
      || nativeSchedules.hasActiveSchedules(),
    nudge: text => {
      if (text === CORRECTION) {
        // ACP has no turn/steer. Yield only at the completed failed-tool
        // boundary and await settlement before sending the correction.
        correctingLoop = true;
        void backend.cancel().catch(() => {});
      } else backend.probeActiveTurn();
    },
    timeout: () => { void backend.cancel().catch(() => {}); },
  });
  let workerFailures: ReturnType<typeof createWorkerFailureReporter> | null = null;
  let unreportedTurnGuard: ReturnType<typeof createWorkerUnreportedTurnGuard> | null = null;

  const { clear: clearIdleAcpHibernateTimer, schedule: scheduleIdleAcpHibernate } = createAgyIdleAcpTimer({
    idleMs: () => shouldExit ? 0 : agyIdleAcpMs(isHeadless()),
    busy: () => shouldExit || turnActive || autonomousTurnActive || messageQueue.size() > 0,
    // A one-shot can outlive its visible sleep state during the wake grace period.
    hasActiveAsyncWork: () => turnNotifications.hasActiveAsyncWork() || nativeSchedules.hasActiveSchedules(),
    hibernate: acpIdleMs => {
      void backend.hibernateIdleAcp()
        .then((hibernated) => {
          if (hibernated) {
            log(`Hibernated idle ACP subprocess after ${Math.round(acpIdleMs / 60000)}m inactivity (upstream connection released; context preserved for auto-resume)`);
          }
        })
        .catch((err) => {
          logger.debug('[agy] Idle ACP hibernate failed:', err);
        });
    },
  });

  const onBackendMessage = (msg: AgentMessage) => {
    if (verbose) {
      log(`Backend message: ${JSON.stringify(msg).slice(0, 200)}`);
    }
    reliability.agyMessage(msg);
    if (msg.type === 'event' && msg.name === 'tool-progress') return;
    if (msg.type === 'tool-call') {
      specialistTurnTracker.onToolCall(msg.callId);
      nativeSchedules.observeToolCall(msg.toolName, msg.args, msg.callId);
      turnNotifications.observeToolCall(msg.toolName, msg.callId, msg.args);
    }
    if (msg.type === 'tool-result') {
      specialistTurnTracker.onToolResult(msg.callId);
      nativeSchedules.observeToolResult(msg.callId, msg.result);
      turnNotifications.observeToolResult(msg.callId, msg.result);
    }

    if (msg.type === 'token-count' && msg.scope === 'step' && typeof msg.usageKey === 'string') {
      if (turnActive || autonomousTurnActive) progressMonitor.progress();
      const hasExplicitModel = 'usageModel' in msg && (typeof msg.usageModel === 'string' || msg.usageModel === null);
      const stepModel = hasExplicitModel
        ? (typeof msg.usageModel === 'string' && msg.usageModel ? msg.usageModel : null)
        : usageTurn.model;
      const hasExplicitStartedAt = 'usageStartedAt' in msg;
      const stepStartedAt = hasExplicitStartedAt
        ? (typeof msg.usageStartedAt === 'number' && Number.isFinite(msg.usageStartedAt) && msg.usageStartedAt > 0
            ? msg.usageStartedAt
            : undefined)
        : (usageTurn.startedAt || undefined);
      session.recordAgyUsage(msg.usage, msg.usageKey, stepModel, stepStartedAt);
      const metered = agyTurnUsage(msg.usage);
      if (metered) agyTaskMeter.add(metered);
      const colonIndex = msg.usageKey.indexOf(':');
      const stepConversationId = colonIndex > 0 ? msg.usageKey.slice(0, colonIndex) : activeConversationId;
      if (stepConversationId) activeConversationId = stepConversationId;
      // Accounting adjustments (such as multi-step turn residuals) pass `contextUsage: null`
      // so they never inflate the single-generation context window gauge, while credit-adjusted
      // SQLite steps pass `contextUsage: rawStepUsage` to report true context fill.
      if (msg.contextUsage !== null) {
        const rawContextUsage =
          msg.contextUsage !== undefined && typeof msg.contextUsage === 'object'
            ? msg.contextUsage
            : msg.usage;
        const contextModel = hasExplicitModel
          ? stepModel
          : (usageTurn.model ?? displayedModel);
        const usageEnvelope = contextUsage.buildStepUsageEnvelope(
          rawContextUsage,
          stepConversationId,
          contextModel,
          {
            genIdx: typeof msg.genIdx === 'number' ? msg.genIdx : undefined,
            stepIndex: typeof msg.stepIndex === 'number' ? msg.stepIndex : undefined,
            contextWindowTokens:
              typeof msg.contextWindowTokens === 'number' ? msg.contextWindowTokens : undefined,
            belongsToCurrentTurn:
              typeof msg.belongsToCurrentTurn === 'boolean' ? msg.belongsToCurrentTurn : undefined,
          },
        );
        if (usageEnvelope) sendEnvelopes([usageEnvelope]);
      }
      return;
    }
    if (msg.type === 'token-count' && msg.scope === 'context') {
      if (turnActive || autonomousTurnActive) progressMonitor.progress();
      const stepConversationId =
        typeof msg.conversationId === 'string' && msg.conversationId
          ? msg.conversationId
          : activeConversationId;
      if (stepConversationId) activeConversationId = stepConversationId;
      const hasExplicitModel = 'usageModel' in msg && (typeof msg.usageModel === 'string' || msg.usageModel === null);
      const contextModel = hasExplicitModel
        ? (typeof msg.usageModel === 'string' && msg.usageModel ? msg.usageModel : null)
        : (usageTurn.model ?? displayedModel);
      const usageEnvelope = contextUsage.buildStepUsageEnvelope(
        msg.usage,
        stepConversationId,
        contextModel,
        {
          genIdx: typeof msg.genIdx === 'number' ? msg.genIdx : undefined,
          contextWindowTokens:
            typeof msg.contextWindowTokens === 'number' ? msg.contextWindowTokens : undefined,
          belongsToCurrentTurn:
            typeof msg.belongsToCurrentTurn === 'boolean' ? msg.belongsToCurrentTurn : undefined,
        },
      );
      if (usageEnvelope) sendEnvelopes([usageEnvelope]);
      return;
    }
    if (msg.type === 'token-count') {
      const reconciled = contextUsage.reconcileTurnEndEnvelope(
        activeConversationId,
        usageTurn.model ?? displayedModel,
      );
      if (reconciled) sendEnvelopes([reconciled]);
      return;
    }
    if (msg.type === 'event' && msg.name === 'acp-process-exit') {
      nativeSchedules.clear();
      turnNotifications.onAsyncWorkSettled({ clearAll: true });
      return;
    }
    if (msg.type === 'event' && msg.name === 'async-work-settled') {
      const payload = (msg.payload && typeof msg.payload === 'object')
        ? (msg.payload as { ids?: string[]; clearAll?: boolean })
        : {};
      turnNotifications.onAsyncWorkSettled(payload);
      return;
    }
    if (msg.type === 'event' && msg.name === 'acp-available-commands') {
      const payload =
        msg.payload && typeof msg.payload === 'object'
          ? (msg.payload as Record<string, unknown>)
          : null;
      const incoming = Array.isArray(payload?.commands)
        ? payload!.commands.filter((c): c is string => typeof c === 'string' && c.length > 0)
        : [];
      if (incoming.length > 0) {
        const existing = session.getMetadata()?.slashCommands ?? [];
        const same = existing.length === incoming.length && existing.every((v, i) => v === incoming[i]);
        if (!same) {
          void session.updateMetadata((m) => ({ ...m, slashCommands: incoming }));
        }
      }
      return;
    }
    if (msg.type === 'event' && msg.name === 'specialist-permission-denied') {
      const payload =
        msg.payload && typeof msg.payload === 'object'
          ? (msg.payload as Record<string, unknown>)
          : null;
      const safeIdRe = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
      const toolCallId = typeof payload?.toolCallId === 'string' ? payload.toolCallId : null;
      const reason = payload?.reason === 'permission_cancelled' ? 'permission_cancelled' : 'policy_denied';
      const rawToolName = typeof payload?.toolName === 'string' ? payload.toolName.trim() : '';
      const toolName = safeIdRe.test(rawToolName) ? rawToolName : 'unknown';
      const rawMcpServer = typeof payload?.mcpServer === 'string' ? payload.mcpServer.trim() : '';
      const rawMcpTool = typeof payload?.mcpTool === 'string' ? payload.mcpTool.trim() : '';
      const mcpTarget = safeIdRe.test(rawMcpServer) && safeIdRe.test(rawMcpTool)
        ? ` (${rawMcpServer}/${rawMcpTool})`
        : '';
      reliability.deny();
      specialistTurnTracker.onPermissionDenied(toolCallId, mcpTarget ? rawMcpServer + '/' + rawMcpTool : toolName);
      const check = payload?.memoryCheck;
      const diagnostic = check === 'grant_missing' || check === 'route_mismatch' || check === 'tool_policy' ? ' ' + check : '';
      log(`[specialist] Permission not granted (${reason}): ${toolName}${mcpTarget}${diagnostic}`);
      return;
    }
    if (msg.type === 'event' && (msg.name === 'agy-auto-review' || msg.name === 'agy-media-fallback')) {
      const payload =
        msg.payload && typeof msg.payload === 'object'
          ? (msg.payload as Record<string, unknown>)
          : null;
      const text = msg.name === 'agy-auto-review'
        ? (typeof payload?.reason === 'string' && payload.reason.trim()
          ? `Antigravity 自动审查${payload.denied ? '拦截了' : '升级了'}一次工具调用：${payload.reason.trim()}`
          : '')
        : (typeof payload?.message === 'string' ? payload.message.trim() : '');
      if (text) session.sendSessionEvent({ type: 'message', message: text });
      return;
    }
    if (msg.type === 'event' && msg.name === 'upstream-retry-error') {
      const payload =
        msg.payload && typeof msg.payload === 'object'
          ? (msg.payload as Record<string, unknown>)
          : null;
      const rawError = typeof payload?.error === 'string' ? payload.error.trim() : '';
      if (rawError && !isAgyContentSafetyError(rawError)) {
        const notice = isDingTalk() ? '模型服务暂时无法响应，正在自动重试。发送 /stop 可中止本轮。'
          : formatAgyUpstreamRetryNotice(rawError);
        lastUpstreamRetrySummary = rawError.replace(/\s+/g, ' ').slice(0, 160);
        if (turnActive || autonomousTurnActive) {
          progressMonitor.progress();
        }
        log(`Upstream retry error: ${lastUpstreamRetrySummary}`);
        session.sendSessionEvent({ type: 'message', message: notice });
      }
      return;
    }
    if ((turnActive || autonomousTurnActive) && msg.type !== 'status') {
      progressMonitor.progress();
    }
    if (msg.type === 'model-output' && msg.textDelta) {
      lastUpstreamRetrySummary = null;
      lastTurnAssistantText = (lastTurnAssistantText + msg.textDelta).slice(-8000);
      specialistTurnTracker.onAssistantText(msg.textDelta);
      messageBuffer.addMessage(msg.textDelta, 'assistant');
    } else if (msg.type === 'status') {
      // ACP idle also marks the gap before a continuation. Publish idle at logical settlement.
      const nextThinking = msg.status === 'running' || (msg.status === 'idle' && turnActive && !userAborted);
      if (thinking !== nextThinking) {
        thinking = nextThinking;
        session.keepAlive(thinking, 'remote');
      }
      if (msg.status === 'running' && !turnActive && !autonomousTurnActive) {
        hadUserInteraction = true;
        clearIdleAcpHibernateTimer();
        nativeSchedules.onAutonomousWakeup();
        lastTurnWasRoutine = false;
        turnNotifications.onTurnStarted();
        lastTurnAssistantText = '';
        autonomousTurnActive = true;
        autonomousCancelRequested = false;
        lastUpstreamRetrySummary = null;
        progressMonitor.setBusy(true);
        usageTurn = { id: randomUUID(), model: displayedModel, startedAt: Date.now() };
        contextUsage.startTurn();
        sendEnvelopes(sessionManager.startTurn());
        abortController.abort();
        abortController = new AbortController();
      }
      if (msg.status === 'error' && msg.detail) {
        if (isEngineAuthError(msg.detail)) {
          void session.updateMetadata(m => ({ ...m, engineAuth: { status: 'required', checkedAt: Date.now() } }));
        }
        void workerFailures?.onFailure(msg.detail);
        messageBuffer.addMessage(`Error: ${msg.detail}`, 'status');
        sendEnvelopes(sessionManager.mapMessage({ type: 'model-output', textDelta: formatAgyStatusMessageText(msg.detail, isDingTalk()) }));
      }
      if ((msg.status === 'idle' || msg.status === 'error') && !turnActive && autonomousTurnActive) {
        const endStatus =
          msg.status === 'error'
            ? 'failed'
            : autonomousCancelRequested
              ? 'cancelled'
              : 'completed';
        autonomousTurnActive = false;
        autonomousCancelRequested = false;
        lastUpstreamRetrySummary = null;
        progressMonitor.setBusy(false);
        sendEnvelopes(sessionManager.endTurn(endStatus));
        if (endStatus === 'completed') {
          void unreportedTurnGuard?.onTurnCompleted(lastTurnAssistantText);
        }
        nativeSchedules.refresh();
        turnNotifications.onTurnSettled(endStatus);
        session.sendSessionEvent({ type: 'ready' });
        notifyAutonomousTurnSettled();
        void refresh.drain();
        scheduleIdleAcpHibernate();
      }
    }

    sendEnvelopes(sessionManager.mapMessage(msg));
  };

  const progressMonitor = startSessionProgressMonitor(
    session,
    () => backend.activePid,
    {
      thresholdMs: progressThresholdMs,
      upstreamRetrySummary: () => lastUpstreamRetrySummary,
    },
  );
  backend.onMessage(onBackendMessage);

  if (hasTTY) {
    const DisplayComponent = () =>
      React.createElement(AgyDisplay, {
        messageBuffer,
        logPath: process.env.DEBUG ? logger.getLogPath() : undefined,
        currentModel: displayedModel,
        onExit: async () => {
          logger.debug('[agy] Exiting agent via Ctrl-C');
          shouldExit = true;
          await handleAbort();
        },
      });

    inkInstance = render(React.createElement(DisplayComponent), {
      exitOnCtrlC: false,
      patchConsole: false,
    });
    messageBuffer.addMessage(`[MODEL:${displayedModel}]`, 'system');

    process.stdin.resume();
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(true);
    }
    process.stdin.setEncoding('utf8');
  }

  registerAgyAttachments(session, process.cwd());
  const agentMail = startAgentMail(session, opts.credentials.token, () => {
    const meta = session.getMetadata();
    return { machine: meta?.name || meta?.host || settings.machineId!, engine: 'Antigravity',
      title: meta?.summary?.text || meta?.path?.split(/[\\/]/).pop() || 'session', path: meta?.path };
  }, async (config, metadata) => {
    if (!config.model && !config.effort) return;
    const model = config.model ?? metadata.modelMode;
    const effort = config.effort ?? (config.model ? undefined : metadata.effortLevel);
    try { resolveAgySelection(model, effort, currentCatalog()); }
    catch {
      try {
        modelCatalog = await discoverAgyModels();
        resolveAgySelection(model, effort, modelCatalog);
      } catch { throw new WorkerConfigValidationError('无法确认所选 Antigravity 模型和思考深度，请检查这台设备的原生模型目录后重试。'); }
    }
  }, {
    isBusy: () => turnActive || autonomousTurnActive,
    isGroupBot: marketplaceBundle?.groupSafeOnly === true,
    hasActiveScheduledTask: () => nativeSchedules.hasActiveSchedules(),
    onWorkerBlocked: () => unreportedTurnGuard?.markExplicitReport(),
    onTaskDelivered: (task) => {
      workerFailures?.noteTaskDelivered(task);
      unreportedTurnGuard?.noteTaskDelivered(task);
    },
    idleDetach: {
      enabled: opts.startedBy === 'daemon',
      hasQueuedMessages: () => messageQueue.size() > 0,
      onIdleDetachExit: () => {
        archiveRequested = false;
        shouldExit = true;
        messageQueue.close();
        void handleAbort();
      },
    },
  });
  workerFailures = createWorkerFailureReporter({ toolCount: () => reliability.toolCount,
    selfId: session.sessionId,
    metadata: () => session.getMetadata(),
    updateMetadata: (u) => session.updateMetadata(u),
    sendMail: (id, text) => agentMail.mail.send(id, text, 1),
  });
  unreportedTurnGuard = createWorkerUnreportedTurnGuard({
    selfId: session.sessionId,
    metadata: () => session.getMetadata(),
    updateMetadata: (u) => session.updateMetadata(u),
    sendMail: (id, text) => agentMail.mail.send(id, text, 1),
    hasPendingMessages: () => messageQueue.size() > 0,
    hasActiveScheduledTask: () => nativeSchedules.hasActiveSchedules(),
    onReportDone: (taskId) => agentMail.autoArchive.scheduleAfterReportDone(taskId),
    notifySession: (message) => session.sendSessionEvent({ type: 'message', message }),
  });
  const specialistUnreportedGuard: SpecialistUnreportedTurnGuard | null = specialistBirth && !specialistBirth.specialistChildWorker
    ? createSpecialistUnreportedTurnGuard({
      runId: specialistBirth.runId,
      metadata: () => session.getMetadata(),
      sessionId: session.sessionId,
      serverUrl: configuration.serverUrl,
      getAuthToken: () => (typeof session.getAuthToken === 'function' ? session.getAuthToken() : opts.credentials.token),
      hasPendingMessages: () => messageQueue.size() > 0,
      log,
    })
    : null;
  const happyServer = await startHappyServer(session, agentMail.mail, handoff, {
    cwd: process.cwd(),
    machineId: settings.machineId,
    meter: agyTaskMeter,
    pollMail: () => agentMail.pollNow(),
    takeQueuedReportBody: (id, attempt, dispatchId) => consumeQueuedReport.takeBody(id, attempt, dispatchId),
    consumeQueuedReport,
    onReportDone: (taskId) => {
      reliability.report();
      unreportedTurnGuard?.markExplicitReport();
      agentMail.autoArchive.scheduleAfterReportDone(taskId);
    },
    onSpecialistReported: (action, runId) => {
      if (runId && runId !== specialistBirth?.runId) return;
      if (action === 'report_progress') return reliability.checkpoint();
      reliability.report();
      if (action === 'request_approval') {
        specialistUnreportedGuard?.markAwaitingApproval();
      } else {
        specialistUnreportedGuard?.markExplicitReport();
      }
    },
    sharedTerminalEnv: sharedPolicyRuntime?.env,
    actorRole: policyAccountId ? 'member' : 'admin',
    sharedProject: sharedRuntime?.project,
    ...(ownerDirectSqlServers.length > 0 ? { directSqlServers: ownerDirectSqlServers } : {}),
    memoryEnabled: marketplaceBundle?.memoryEnabled,
    memoryBackend: marketplaceBundle?.memoryBackend,
    isGroupBot: marketplaceBundle?.groupSafeOnly === true,
    isQuickAsk: isQuickAskSession,
    getPermissionMode: () => permissionMode,
    ...(liveMissionRuntime ? {
      missionPort: liveMissionRuntime.missionPort,
      missionHookRunner: liveMissionRuntime.hookRunner,
      missionId: liveMissionRuntime.missionId,
    } : dynamicMission ? {
      missionPort: dynamicMission.missionPort,
    } : {}),
  });
  nudgeSessionMissionLoop = happyServer.nudgeMissionLoop;
  if (marketplaceBundle?.groupSafeOnly) {
    nativeEnvironment.LMC_MCP_GROUP_TOOLS = happyServer.toolNames.join(',');
    nativeEnvironment.LMC_MCP_GROUP_SESSION = session.sessionId;
  }
  nativeEnvironment.LMC_MCP_MEMORY_TOOLS = happyServer.toolNames.filter(name => name.startsWith('memory_')).join(',');
  nativeEnvironment.HAPPY_HTTP_MCP_URL = happyServer.url;
  nativeEnvironment.HAPPY_HTTP_MCP_TOKEN = happyServer.authToken;
  nativeEnvironment.LMC_MCP_ACTOR_ROLE = happyServer.actorRole;
  nativeEnvironment.LMC_MCP_INCLUDE_ADMIN = happyServer.includeAdminTools ? '1' : '0';
  if (specialistBirth) {
    Object.assign(nativeEnvironment, buildSpecialistEnvVars(specialistBirth));
  }
  if (ownerDirectSqlServers.length > 0) {
    nativeEnvironment.LMC_SQL_READONLY_ENABLED = '1';
  }
  if (happyServer.excludeAccountTools) {
    nativeEnvironment.LMC_MCP_EXCLUDE_ACCOUNT_TOOLS = '1';
  }
  agyIsolation?.syncWorkspaceMcpConfig();
  session.keepAlive(thinking, 'remote');

  const keepAliveInterval = setInterval(() => {
    session.keepAlive(thinking, 'remote');
  }, 2000);

  async function handleAbort() {
    userAborted = true;
    reliability.stop();
    approvals?.abortAll();
    log('Abort requested');
    turnNotifications.onAbort();
    if (autonomousTurnActive && !turnActive) {
      autonomousCancelRequested = true;
    }
    try {
      await backend.cancel();
    } catch (error) {
      logger.debug('[agy] Abort failed:', error);
    }
    thinking = false;
    session.keepAlive(false, 'remote');
    abortController.abort();
    abortController = new AbortController();
    notifyAutonomousTurnSettled();
  }

  const peerSessionTracker = createPeerSessionAwarenessPromptTracker({
    currentSessionId: session.sessionId,
    currentMachine: settings.machineId,
    listPeers: () => agentMail.mail.list(),
  });

  // Register user message handler strictly AFTER agentMail & handleAbort are initialized
  // so buffered initial messages flushed synchronously by onUserMessage never hit a TDZ ReferenceError.
  session.onUserMessage(async (message) => {
    clearIdleAcpHibernateTimer();
    agentMail.autoArchive.touchActivity();
    if (message.meta && typeof message.meta.peerAwareness === 'boolean') {
      currentPeerAwareness = message.meta.peerAwareness;
      if (message.meta.peerAwareness) {
        currentPeerExcludedSessionIds = normalizeExcludedSessionIds(message.meta.peerExcludedSessionIds);
      }
    } else if (message.meta && Array.isArray(message.meta.peerExcludedSessionIds)) {
      currentPeerExcludedSessionIds = normalizeExcludedSessionIds(message.meta.peerExcludedSessionIds);
    }
    const rawMode = resolveAgyTurnMode(
      message.meta,
      { model: displayedModel, effort: currentEffort, permissionMode, appendSystemPrompt: currentAppendSystemPrompt },
      currentCatalog(),
    );
    const mode = specialistBirth
      ? { ...rawMode, permissionMode: clampSpecialistRuntimePermissionMode('agy', rawMode.permissionMode, specialistBirth) }
      : rawMode;
    if ((message.content.text ?? '').trim().length > 0) {
      turnNotifications.onUserMessage();
    }
    const parts = await prepareAgyAttachmentParts(session, message.content.text ?? '', process.cwd());
    if (!parts.text.trim() && !parts.attachmentNote) return;
    turnNotifications.onUserMessage();
    hadUserInteraction = true;
    displayedModel = mode.model;
    currentEffort = mode.effort;
    permissionMode = mode.permissionMode;
    currentAppendSystemPrompt = mode.appendSystemPrompt;
    messageBuffer.addMessage(message.content.text, 'user');
    const intent = readMessageIntent(message.meta);
    const isMissionMsg = message.meta?.missionDispatch === true || isMissionDispatchedPrompt(parts.text);
    const routineCoalesceKey = deriveRoutineCoalesceKey(message.meta, parts.text);
    // Preserve file ownership through batching, edits and interrupts. Prompt text is not a grant.
    const files = parts.saved?.map(({ path, size, name }) => ({
      file: { path, size }, name, mimeType: 'application/octet-stream', data: new Uint8Array(0),
    }));
    const queueOpts = {
      key: message.localKey,
      ...(parts.attachmentNote ? { attachmentNote: parts.attachmentNote } : {}),
      ...(routineCoalesceKey ? { coalesceKey: routineCoalesceKey } : {}),
    };
    if (intent === 'interrupt') {
      messageQueue.unshift(parts.text, mode, files, queueOpts);
      if (turnActive || autonomousTurnActive) await handleAbort();
    } else if (isMissionMsg || message.meta?.sentFrom === 'dingtalk-group' || (session.getMetadata()?.orchestration?.role === 'worker' && extractTaskTargetFromPrompt(parts.text))) {
      messageQueue.pushIsolated(parts.text, mode, files, queueOpts);
    } else {
      messageQueue.push(parts.text, mode, files, queueOpts);
      if (intent === 'steer' && (turnActive || autonomousTurnActive)) {
        session.sendSessionEvent({ type: 'message', message: 'Antigravity 原生 CLI 暂不支持向执行中的回合追加消息，已排队等待下一轮。' });
      }
    }
  });

  session.rpcHandlerManager.registerHandler('abort', handleAbort);
  registerQueueControlHandlers(session, messageQueue, { isBusy: () => turnActive || autonomousTurnActive, interrupt: handleAbort });
  registerKillSessionHandler(session.rpcHandlerManager, async () => {
    archiveRequested = true;
    shouldExit = true;
    messageQueue.close();
    await handleAbort();
  });
  session.on('archived', () => {
    archiveRequested = true;
    shouldExit = true;
    messageQueue.close();
    void handleAbort();
  });
  session.on('ownership-lost', () => {
    archiveRequested = false;
    ownershipLost = true;
    shouldExit = true;
    messageQueue.close();
    void handleAbort();
  });

  let fatalCrashLogged = false;
  const onFatalProcessError = (kind: 'uncaughtException' | 'unhandledRejection', err: unknown) => {
    logger.debug(`[agy] ${kind}:`, err);
    if (fatalCrashLogged) return;
    fatalCrashLogged = true;
    void workerFailures?.onFailure('Antigravity worker crashed', true);
    process.exitCode = 1;
    archiveRequested = false;
    shouldExit = true;
    messageQueue.close();
    void handleAbort();
    setTimeout(() => process.exit(1), 3_000).unref();
  };
  const onUncaughtException = (error: Error) => onFatalProcessError('uncaughtException', error);
  const onUnhandledRejection = (reason: unknown) => onFatalProcessError('unhandledRejection', reason);
  let terminationRequested = false;
  const onTerminationSignal = (sig: 'SIGTERM' | 'SIGINT') => {
    logger.debug(`[agy] Received ${sig}, shutting down cleanly`);
    if (terminationRequested) return;
    terminationRequested = true;
    archiveRequested = false;
    shouldExit = true;
    messageQueue.close();
    void handleAbort();
  };
  const onSigTerm = () => onTerminationSignal('SIGTERM');
  const onSigInt = () => onTerminationSignal('SIGINT');
  if (process.env.VITEST !== 'true') {
    process.on('uncaughtException', onUncaughtException);
    process.on('unhandledRejection', onUnhandledRejection);
    process.on('SIGTERM', onSigTerm);
    process.on('SIGINT', onSigInt);
  }

  try {
    const startWithAutoReloadBudget = async () => {
      if (process.env.HAPPY_AUTO_RELOAD_MCP !== '1' || rolledBackToLkg) {
        await backend.startSession();
        return;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          backend.startSession(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('Auto-reload MCP startup timed out after 15s')), 15_000);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
    try {
      await startWithAutoReloadBudget();
    } catch (startErr) {
      const fallbackLkg = process.env.HAPPY_AUTO_RELOAD_MCP === '1' && !rolledBackToLkg
        ? loadLastKnownGoodMcpSnapshot(session.sessionId)
        : null;
      if (!fallbackLkg) throw startErr;
      logger.warn('[agy] Auto-reload backend startup failed; rolling back in-process to LKG MCP allowlist', startErr);
      await backend.closeForHandoff().catch(() => {});
      marketplaceBundle = applyLastKnownGoodMcpSnapshot(rawMarketplaceBundle, fallbackLkg);
      if (!policyAccountId) {
    // Non-shared owner sessions invoke `antigravity-mcp.cjs` registered in `~/.gemini/config/mcp_config.json`
    // (which defaults to `~/.lmc/agent/antigravity-mcp.cjs` even when LMC_HOME_DIR is `~/.lmc/agent-company`).
    // Atomically migrate exact known legacy stock spawnSync shims to the current release bridge while preserving custom scripts.
    const mig = migrateOwnerRegisteredStockAgyBridges(configuration.lmcHomeDir);
    if (mig.migratedPaths.length > 0) {
      logger.debug(`[agy] Migrated legacy stock antigravity-mcp.cjs (${mig.migratedPaths.length}) to current release bridge.`);
    }
  }
  if (!policyAccountId && marketplaceBundle) {
        const prevOwnerBlind = ownerBlindMcpProxy;
        const nextOwnerBlind = await startOwnerMarketplaceBlindProxy({
          servers: marketplaceBundle.mcpServers,
          engine: 'agy',
          getAuthToken: ownerAuthTokenGetter,
        });
        ownerBlindMcpProxy = nextOwnerBlind;
        const rolledBackOwnerMcps = nextOwnerBlind ? nextOwnerBlind.rewrittenServers : marketplaceBundle.mcpServers;
        ownerMountedMcpServers = syncOwnerAgyMarketplaceMcpConfig(
          { mcpServers: rolledBackOwnerMcps },
          join(os.homedir(), '.gemini', 'config', 'mcp_config.json'),
        );
        void prevOwnerBlind?.stop().catch(() => {});
      } else if (agyIsolation && marketplaceBundle) {
        agyIsolation.syncMarketplaceRules(marketplaceBundle);
        agyIsolation.syncWorkspaceMcpConfig();
      }
      refreshGroupSafeAccess(marketplaceBundle);
      rolledBackToLkg = true;
      await backend.startSession();
      void publishMarketplaceSummaryToSession(session, marketplaceBundle);
    }
    if (!rolledBackToLkg && marketplaceBundle) {
      saveLastKnownGoodMcpSnapshot(session.sessionId, marketplaceBundle);
    }
    log('Backend ready');
    scheduleIdleAcpHibernate();
    if (isRefreshRelaunch) {
      await checkAuthentication().catch(() => undefined);
    } else {
      void checkAuthentication().catch(() => undefined);
    }
    await session.updateMetadata(m => {
      const finishingRefresh = isRefreshRelaunch
        || m.sessionConfigState === 'queued'
        || m.sessionConfigState === 'refreshing'
        || m.sessionConfigState === 'verifying';
      if (rolledBackToLkg) {
        const failedRev = process.env.HAPPY_AUTO_RELOAD_EXPECTED_MCP_REV?.trim() || undefined;
        return {
          ...m,
          sessionConfigState: 'error' as const,
          sessionConfigError: '新 MCP 配置启动异常，已自动回退到上一份可用 MCP 配置',
          sessionConfigErrorKind: 'auto_reload_rolled_back' as const,
          ...(failedRev ? { lastFailedAutoReloadMcpRevision: failedRev } : {}),
          sessionConfigStage: undefined,
          sessionConfigUpdatedAt: Date.now(),
        };
      }
      return {
        ...m,
        sessionConfigState: 'applied',
        sessionConfigError: undefined,
        sessionConfigErrorKind: undefined,
        sessionConfigStage: undefined,
        ...(finishingRefresh
          ? { sessionConfigUpdatedAt: Date.now() }
          : { sessionConfigRequestedAt: undefined }),
      };
    });
    if (activeConversationId) {
      const resumedUsage = contextUsage.buildResumeUsageEnvelope(activeConversationId, displayedModel);
      if (resumedUsage) sendEnvelopes([resumedUsage]);
    }
    const inherited = await consumePendingHandoff(session);
    if (inherited) {
      hadUserInteraction = true;
      session.sendSessionEvent({ type: 'engine-handoff', ...inherited });
      session.sendUserTextMessage(inherited.briefing, { displayText: `[handoff from ${inherited.from}]` });
    }
    let autoTitleAttempted = Boolean(activeConversationId || inherited);

    while (!shouldExit) {
      while (autonomousTurnActive && !shouldExit) {
        await waitForAutonomousTurnSettled(abortController.signal);
      }
      if (shouldExit) break;
      const waitSignal = abortController.signal;
      const batch = await messageQueue.waitForMessagesAndGetAsString(waitSignal);
      if (!batch) {
        if (shouldExit) break;
        if (waitSignal.aborted) continue;
        break;
      }

      if (autonomousTurnActive) {
        autonomousTurnActive = false;
        autonomousCancelRequested = false;
        lastUpstreamRetrySummary = null;
        progressMonitor.setBusy(false);
        notifyAutonomousTurnSettled();
      }
      clearIdleAcpHibernateTimer();
      turnNotifications.onTurnStarted();
      lastTurnAssistantText = '';
      specialistTurnTracker.resetTurn();
      userAborted = correctingLoop = false;
      turnActive = true;
      lastUpstreamRetrySummary = null;
      progressMonitor.setBusy(true);
      backend.setModel(batch.mode.model);
      backend.setPermissionMode(
        specialistBirth
          ? clampSpecialistRuntimePermissionMode('agy', batch.mode.permissionMode, specialistBirth)
          : batch.mode.permissionMode,
      );
      if (hasTTY) messageBuffer.addMessage(`[MODEL:${batch.mode.model}]`, 'system');
      usageTurn = { id: randomUUID(), model: batch.mode.model, startedAt: Date.now() };
      backend.setTurnStartedAt(usageTurn.startedAt);
      contextUsage.startTurn();
      log(`Incoming prompt: ${batch.message.slice(0, 200)}`);
      workerFailures?.observeTurnPrompt(batch.message);
      agentMail.observeTurnPrompt(batch.message);
      unreportedTurnGuard?.observeTurnPrompt(batch.message);
      specialistUnreportedGuard?.onTurnStarted(batch.message);
      sendEnvelopes(sessionManager.startTurn());
      try {
        if (!backend.isAcpRunning) {
          if (marketplaceNeedsRecovery && !(policyAccountId && !sharedRuntime)) {
            const recovered = await fetchMarketplaceRuntimeBundleWithStatus(
              getMarketplaceToken(),
              { timeoutMs: 3000, maxAttempts: 1 },
            );
            if (recovered.bundle) {
              if (!policyAccountId) {
                const hostAgyCliDir = join(os.homedir(), '.gemini', 'antigravity-cli');
                materializeMarketplaceSkillsAndWorkflows(recovered.bundle, {
                  skillDirs: [join(hostAgyCliDir, 'skills'), join(os.homedir(), '.agents', 'skills')],
                  workflowDirs: [join(hostAgyCliDir, 'global_workflows')],
                });
                const prevOwnerBlind = ownerBlindMcpProxy;
                const nextOwnerBlind = await startOwnerMarketplaceBlindProxy({
                  servers: recovered.bundle.mcpServers,
                  engine: 'agy',
                  getAuthToken: ownerAuthTokenGetter,
                });
                ownerBlindMcpProxy = nextOwnerBlind;
                const recoveredOwnerMcps = nextOwnerBlind ? nextOwnerBlind.rewrittenServers : recovered.bundle.mcpServers;
                ownerMountedMcpServers = syncOwnerAgyMarketplaceMcpConfig(
                  { mcpServers: recoveredOwnerMcps },
                  join(os.homedir(), '.gemini', 'config', 'mcp_config.json'),
                );
                void prevOwnerBlind?.stop().catch(() => {});
                refreshGroupSafeAccess(recovered.bundle);
                ownerMarketplaceCatalogPrompt = renderMarketplaceSessionPromptBlocks(recovered.bundle, {
                  actorRole: 'admin',
                });
                marketplaceCatalogInjected = false;
                marketplaceNeedsRecovery = false;
                if (!activeConversationId) {
                  peerSessionTracker.reset();
                  appendSystemPromptTracker.reset();
                }
                marketplaceFreshness?.syncKnownBundle(recovered.bundle);
                void publishMarketplaceSummaryToSession(session, recovered.bundle);
              } else if (sharedRuntime) {
                const prevRuntime = sharedPolicyRuntime;
                try {
                  // Start the replacement proxy runtime BEFORE stopping the previous one so a transient
                  // failure never leaves the member with a stopped runtime and keeps retry armed.
                  const nextRuntime = await startSharedAccountPolicyRuntime({
                    accountId: policyAccountId,
                    accountUsername: sharedRuntime.accountUsername,
                    marketplaceBundle: recovered.bundle,
                    quickAskOnly: isQuickAskSession,
                    confidentialOnly: isConfidentialSession,
                    specialistServiceOnly: isSpecialistServiceSession,
                    useHostAdminToolchain: canUseHostAdminToolchain(sharedRuntime),
                    getAuthToken: sharedAuthTokenGetter,
                    workspaceDir: process.cwd(),
                    engine: 'agy',
                    lmcHomeDir: configuration.lmcHomeDir,
                  });
                  sharedPolicyRuntime = nextRuntime;
                  applySharedRuntimeProcessEnv(nextRuntime.env, process.env, nextRuntime);
                  Object.assign(nativeEnvironment, nextRuntime.env);
                  agyIsolation?.applyRecoveredMarketplaceBundle(recovered.bundle, nextRuntime.mcpServers);
                  refreshGroupSafeAccess(recovered.bundle);
                  marketplaceNeedsRecovery = false;
                  marketplaceFreshness?.syncKnownBundle(recovered.bundle);
                  void prevRuntime?.stop().catch(() => {});
                  void publishMarketplaceSummaryToSession(session, recovered.bundle);
                } catch (recoverErr) {
                  logger.debug('[agy] Failed rebuilding sharedPolicyRuntime after marketplace recovery (will retry next turn):', recoverErr);
                }
              }
            }
          }
          agyIsolation?.syncWorkspaceMcpConfig();
        }
        const isSlashCommand = batch.message.trimStart().startsWith('/');
        const systemBlocks: string[] = [];
        const boundLanNotice = boundLanWorkspaceTracker.consumeTurnNotice(session.getMetadata()?.boundLanWorkspace, {
          allowPromptNotice: !isSlashCommand,
        });
        const isRoutineTurn = batch.isRoutineTurn === true || Boolean(deriveRoutineCoalesceKey(undefined, batch.message));
        lastTurnWasRoutine = isRoutineTurn;
        const missionTurnStartedAt = Date.now();
        // Run independent pre-turn checks concurrently to trim per-turn TTFT overhead.
        const [catalogTurn, peerAwarenessNotice] = await Promise.all([
          resolveMarketplaceTurnPrompt(marketplaceFreshness, isSlashCommand, marketplaceCatalogInjected, () => ownerMarketplaceCatalogPrompt, restoreOwnerRoster),
          peerSessionTracker.consumeTurnNotice({
            allowPromptNotice: !isSlashCommand,
            isRoutineTurn,
            enabled: currentPeerAwareness,
            metadata: session.getMetadata(),
            isGroupBot: marketplaceBundle?.groupSafeOnly === true,
            excludedSessionIds: currentPeerExcludedSessionIds,
          }),
          dynamicMission?.onTurnStart(batch.message) ?? Promise.resolve(),
        ]);
        if (catalogTurn.prompt) systemBlocks.push(catalogTurn.prompt);
        if (boundLanNotice) {
          systemBlocks.push(boundLanNotice);
        }
        if (peerAwarenessNotice) {
          systemBlocks.push(peerAwarenessNotice);
        }
        const shouldPrependAutoTitle = Boolean(
          !isSlashCommand
          && !autoTitleAttempted
          && shouldAutoTitleSession(session.getMetadata(), {
            resumed: Boolean(activeConversationId),
            inheritedHandoff: Boolean(inherited),
          }),
        );
        const appendPromptPlan = appendSystemPromptTracker.plan({
          appendSystemPrompt: batch.mode.appendSystemPrompt,
          eligible: !isSlashCommand
            && !isRoutineTurn
            && marketplaceBundle?.groupSafeOnly !== true
            && !isQuickAskSession
            && !liveMissionRuntime
            && dynamicMission?.isMissionGateActiveForCurrentTurn() !== true
            && session.getMetadata()?.orchestration?.role !== 'worker',
        });
        if (appendPromptPlan) {
          systemBlocks.push(appendPromptPlan.block);
        }
        if (shouldPrependAutoTitle) {
          systemBlocks.push(buildAutoTitleInstruction('agy'));
        }
        const promptToSend = systemBlocks.length > 0
          ? `<yulor-system>\n${systemBlocks.join('\n\n')}\n</yulor-system>\n\n${batch.message}`
          : batch.message;
        const groupFiles = marketplaceBundle?.groupSafeOnly ? {
          sessionId: session.sessionId,
          inbox: new Set(batch.attachments?.flatMap(a => a.file ? [a.file.path] : [])),
        } : undefined;
        reliability.begin(batch.message);
        const continueTurn = async (instruction: string) => {
          lastTurnAssistantText = '';
          specialistTurnTracker.resetTurn();
          await backend.sendPrompt(process.cwd(), instruction, groupFiles);
        };
        try {
          await backend.sendPrompt(process.cwd(), promptToSend, groupFiles);
        } catch (error) {
          if (!correctingLoop || userAborted || shouldExit || reliability.timedOut || !isAgyTurnCancelledError(error)) throw error;
          correctingLoop = false;
          await continueTurn(CORRECTION);
        }
        const finishAttempt = () => reliability.end(backend.endedNormally && !userAborted,
          userAborted ? undefined : backend.abnormalStopReason);
        let decision = finishAttempt();
        if (decision === 'retry') {
          await continueTurn(RESCUE);
          decision = finishAttempt();
        }
        if (decision === 'failed' && backend.abnormalStopReason === 'refusal') {
          session.sendSessionEvent({ type: 'message', message: AGY_CONTENT_SAFETY_NOTICE });
          throw new Error(AGY_CONTENT_SAFETY_NOTICE);
        }
        if (decision === 'failed') throw new Error(reliability.failureReason);
        if (catalogTurn.sentFullCatalog) marketplaceCatalogInjected = true;
        if (!isSlashCommand) restoreOwnerRoster = false;
        if (appendPromptPlan) appendSystemPromptTracker.commit(appendPromptPlan.nextState);
        if (shouldPrependAutoTitle) autoTitleAttempted = true;
        sendEnvelopes(sessionManager.endTurn('completed'));
        if (reliability.visible) await unreportedTurnGuard?.onTurnCompleted(lastTurnAssistantText);
        const specialistSnap = specialistTurnTracker.getSnapshot();
        if (reliability.visible || specialistSnap.deniedPermissionInTurn) await settleSpecialistTurnOutput(specialistUnreportedGuard, {
          lastTurnAssistantText,
          postToolAssistantText: specialistSnap.postToolAssistantText,
          deniedPermissionInTurn: specialistSnap.deniedPermissionInTurn,
          deniedTool: specialistSnap.deniedTool,
        });
        if (liveMissionRuntime) {
          await liveMissionRuntime.onTurnCompleted({
            lastAssistantText: lastTurnAssistantText,
            deltaActiveWallMs: Math.max(0, Date.now() - missionTurnStartedAt),
          });
        } else if (dynamicMission?.isMissionGateActiveForCurrentTurn()) {
          await dynamicMission.onTurnCompleted({
            lastAssistantText: lastTurnAssistantText,
            deltaActiveWallMs: Math.max(0, Date.now() - missionTurnStartedAt),
          });
        }
        nativeSchedules.refresh();
        turnNotifications.onTurnSettled('completed');
      } catch (error) {
        if (reliability.timedOut || (error instanceof Error && error.message === reliability.failureReason)) {
          const reason = reliability.failureReason;
          session.sendSessionEvent({ type: 'message', message: reason });
          await workerFailures?.onFailure(reason, true);
          await specialistUnreportedGuard?.onTurnFailed(reason, { fatal: false });
          await liveMissionRuntime?.onTurnError(reason);
          await dynamicMission?.onTurnError(reason);
          sendEnvelopes(sessionManager.endTurn('failed'));
          turnNotifications.onTurnSettled('failed');
        } else if (isAgyTurnCancelledError(error)) {
          log('Turn cancelled');
          await specialistUnreportedGuard?.onTurnFailed('专员执行被中止或工具权限被拦截，已自动结单。');
          sendEnvelopes(sessionManager.endTurn('cancelled'));
          turnNotifications.onTurnSettled('cancelled');
        } else {
          const msg = error instanceof Error ? error.message : String(error);
          if (isEngineAuthError(msg)) {
            void session.updateMetadata(m => ({ ...m, engineAuth: { status: 'required', checkedAt: Date.now() } }));
          }
          log(`Turn ended: ${msg}`);
          await workerFailures?.onFailure(msg);
          await specialistUnreportedGuard?.onTurnFailed(msg);
          await liveMissionRuntime?.onTurnError(msg);
          await dynamicMission?.onTurnError(msg);
          sendEnvelopes(sessionManager.endTurn('failed'));
          turnNotifications.onTurnSettled('failed');
        }
      }
      reliability.stop();
      progressMonitor.setBusy(false);
      lastUpstreamRetrySummary = null;
      thinking = false;
      session.keepAlive(false, 'remote');
      session.sendSessionEvent({ type: 'ready' });
      turnActive = false;
      nativeSchedules.refresh();
      await refresh.drain();
      agentMail.autoArchive.touchActivity();
      scheduleIdleAcpHibernate();
    }
  } catch (error) {
    if (!ownershipLost && !refreshHandoff) await workerFailures?.onFailure('Antigravity worker crashed', true);
    if (process.env.HAPPY_REFRESH_RECEIVE_SEQ !== undefined) {
      const report = await reportSessionRefreshFailure(error, updater => session.updateMetadata(updater));
      if (report !== 'reported') logger.debug(`[agy] Session refresh failure reporting ${report}; continuing cleanup`);
    }
    throw error;
  } finally {
    if (process.env.VITEST !== 'true') {
      process.off('uncaughtException', onUncaughtException);
      process.off('unhandledRejection', onUnhandledRejection);
      process.off('SIGTERM', onSigTerm);
      process.off('SIGINT', onSigInt);
    }
    refresh.dispose();
    nativeSchedules.dispose();
    turnNotifications.stop();
    approvalAttention.stop();
    approvals?.abortAll();
    progressMonitor.stop();
    clearIdleAcpHibernateTimer();
    agentMail.stop();
    stopWatchingConfiguration();
    clearInterval(keepAliveInterval);

    let afterSettledCleaned = false;
    const autoArchiveEmpty = !archiveRequested && !fatalCrashLogged && shouldArchiveEmptySessionOnExit(session.getMetadata(), {
      reconnected: Boolean(reconnectId),
      refreshHandoff,
      ownershipLost,
      hadUserInteraction,
    });
    if (archiveRequested || autoArchiveEmpty) {
      clearLastKnownGoodMcpSnapshot(session.sessionId);
    }
    let effectiveRefreshHandoff = refreshHandoff;
    try {
      const shutdownOutcome = await finalizeAgyRunnerShutdown({
        backend,
        onBackendMessage,
        getSession: () => session,
        persistFallbackHandoff,
        archiveRequested: archiveRequested || autoArchiveEmpty,
        archiveReason: archiveRequested ? 'User terminated' : 'Empty session exited',
        refreshHandoff,
        ownershipLost,
        onAfterBackendSettled: () => {
          if (afterSettledCleaned) return;
          afterSettledCleaned = true;
          reconnectionHandle?.cancel();
          liveMissionRuntime?.dispose();
          dynamicMission?.dispose();
          happyServer.stop();
          void ownerBlindMcpProxy?.stop();
          void sharedPolicyRuntime?.stop();
          if (process.stdin.isTTY) {
            try { process.stdin.setRawMode(false); } catch {}
          }
          if (hasTTY) {
            try { process.stdin.pause(); } catch {}
          }
          inkInstance?.unmount();
          messageBuffer.clear();
        },
      });
      refreshHandoff = shutdownOutcome.refreshHandoff;
      effectiveRefreshHandoff = shutdownOutcome.refreshHandoff;
    } finally {
      // Scrub local provider transcripts AFTER session.close() / clusterSyncer.flush completes.
      finalizeAgyConfidentialTranscripts(effectiveRefreshHandoff);
    }
  }

  if (fatalCrashLogged) return 'crashed';
  return refreshHandoff ? 'refresh-handoff' : archiveRequested ? 'killed' : 'stopped';
}
