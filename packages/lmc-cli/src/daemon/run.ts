import { MissingSessionBackoff } from '@/modules/common/missingSessionBackoff';
import { archiveEmptyServerSession, fetchSessionMetadata } from './serverSessionMetadata';
import { confirmExistingSessionResume } from './existingSessionResume';
import { assertSessionOwnerAvailable } from './sessionOwnership';
import { SessionRegistration } from './sessionRegistration';
import { registerEngineLogin } from './registerEngineLogin';
import { resolveCanonicalHostClaudeConfigDir, startClaudeCredentialSync } from './claudeCredentialSync';
import { startMachineSystemDiagnostics } from './machineSystemDiagnostics';
import { startMachineResources } from './machineResources';
import { startAiTraffic } from './aiTraffic';
import { defaultProbeEndpoint, startEgressHealth } from './egressHealth';
import { reportClusterHealthSignal } from './clusterTurnDeltaSync';
import { startIsolatedBrowserIdleReaper } from './sharedBrowserManager';
import { resumableSpecialistHistory, specialistReuseReceipts } from './specialistReuse';
import { validSpecialistDelegation } from './specialistDelegation';
import { createSpecialistCleanupQueue } from './specialistCleanupQueue';
import { specialistWorkspace, supportsSpecialistIsolation } from './specialistWorkspace';
import { retireUnconfirmedSpecialist, SpecialistIsolationJournal } from './specialistIsolationJournal';
import { refreshExistingSharedUserSshWrappers } from './sharedUserEnv';
import { killProcessTreeAsync, reapOrphanedPreviewCdpBrowsers } from '@/utils/killProcessTree';
import { getActiveSharedAccountIds, getInFlightSharedSessionCount, specialistRuntimeSchema, unregisterActiveSharedSession } from './sharedRuntime';
import { formatConcurrencyLimitError, readConcurrencyLimits, writeConcurrencyLimits } from './concurrencyLimits';
import { startModelDiscovery } from '@/runtime/modelDiscovery';
import { UpgradeManager } from '@/runtime/upgradeManager';
import { stageRelease, activateRelease, latestVersion, rollbackRelease } from '@/runtime/releaseInstaller';
import { startReleaseRetentionLoop } from '@/runtime/releaseRetention';
import { AUTO_UPGRADE, checkEngineUpgrades } from '@/runtime/autoUpgrade';
import { decideRefresh } from '@/runtime/refreshDecision';
import { runtimeVersion, runsSelectedAgent, readRuntimeSelection, refreshSupported, claudeExecutable, codexExecutable } from '@/runtime/managedRuntime';
import { RefreshJournal, type RefreshJob } from './refreshJournal';
import { loadLastKnownGoodMcpSnapshot } from '@/modules/marketplace/mcpLkgSnapshot';
import { sweepStaleConfidentialLocalTranscripts } from '@/modules/security/confidentialCleanup';
import { recoverLateRefreshes } from './lateRefreshRecovery';
import { ActiveSessionJournal, StartupSessionRecovery } from './sessionRecovery';
import { canRefreshSession, resumeAfterExit, preserveRefreshSelection, type SessionRefreshOptions } from './sessionRefresh';
import { findProviderSessionPid, looksLikeHappyCli } from './sessionSpawnGuard';
import { validateCodexContextLimits } from '@/codex/contextLimits';
import { validateCodexServiceTier } from '@/codex/serviceTier';
import { assertCodexModelEffort } from '@/codex/modelEffort';
import { codexServiceTierArgs, type CodexServiceTier } from '@/codex/serviceTier';
import type { CodexContextLimits } from '@/codex/contextLimits';
import { codexContextLimitArgs } from '@/codex/contextLimits';
import fs from 'fs/promises';
import os from 'os';
import * as tmp from 'tmp';
import axios from 'axios';

import { ApiClient } from '@/api/api';
import { TrackedSession, SessionEncryptionData } from './types';
import { MachineMetadata, DaemonState, Metadata } from '@/api/types';
import { SpawnSessionOptions, SpawnSessionResult } from '@/modules/common/registerCommonHandlers';
import { logger } from '@/ui/logger';
import { authAndSetupMachineIfNeeded } from '@/ui/auth';
import { configuration } from '@/configuration';
import { startCaffeinate, stopCaffeinate } from '@/utils/caffeinate';
import packageJson from '../../package.json';
import { getEnvironmentInfo } from '@/ui/doctor';
import { spawnLmcCLI } from '@/utils/spawnLmcCLI';
import { writeDaemonState, heartbeatDaemonState, DaemonLocallyPersistedState, readDaemonState, acquireDaemonLock, releaseDaemonLock, readPersistedSessions, persistSession, touchPersistedSession, readSettings, updateSettings } from '@/persistence';
import type { PersistedSession } from '@/persistence';

import { cleanupDaemonState, isDaemonRunningCurrentlyInstalledLmcVersion, stopDaemon } from './controlClient';
import { SUPERVISED_FLAG } from './supervision';
import { startDaemonControlServer } from './controlServer';
import { z } from 'zod';
import { statSync, mkdirSync, writeFileSync, existsSync } from 'fs';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'path';
import { projectPath } from '@/projectPath';
import {
  isPathSameOrNested,
  resolveMachineDefaultWorkspaceDir,
  updateMachineDefaultWorkspaceDir,
} from './machineWorkspaceDir';
import {
  WorkspaceBrowserHandoffManager,
  type BrowserHandoffInputAction,
} from '@/modules/workspace/browserHandoffTools';
import {
  deleteCustomCliEngine,
  listCustomCliEnginesWithProbe,
  upsertCustomCliEngine,
} from './customCliEngines';
import { createManagedWorktree, rollbackManagedWorktree, type CreateWorktreeResult } from '@/modules/workspace/worktreeTools';
import {
  buildMigrationHandoffBriefing,
  probeSourceWorkspace,
  resolveAdoptedWorkspace,
} from './adoptWorkspace';
import {
  exportNativeSessionBundle,
  importNativeSessionBundle,
  isSafeNativeSessionId,
  type NativeMigrationBundleDescriptor,
} from './nativeSessionTransfer';
import { findAgyBin } from '@/agy/constants';
import { startAgyCleanup } from './agyCleanup';
import { getTmuxUtilities, isTmuxAvailable, parseTmuxSessionIdentifier, formatTmuxSessionIdentifier } from '@/utils/tmux';
import { expandEnvironmentVariables } from '@/utils/expandEnvVars';
import { detectCLIAvailability } from '@/utils/detectCLI';
import { buildResumeLaunch } from '@/resume/handleResumeCommand';
import { listSessionProcesses } from './sessionProcesses';
import { findLiveSessionProcess, findOrphanedSessionPid, isProcessAlive, SingleFlight } from './sessionSpawnGuard';
import { detectResumeSupport } from '@/resume/localHappyAgentAuth';
import { encodeBase64, decodeBase64, decrypt } from '@/api/encryption';
import {
  buildSessionChildEnvironment,
  sanitizeSessionEnvironment,
  wrapTmuxCommandWithSessionEnvironmentSanitizer,
} from './sessionEnvironment';
import { startHappyTerminalDaemon } from './happyTerminalBoot';
import { appendDaemonSpawnModeArgs, shouldForwardDaemonPermissionMode } from './spawnModeArgs';
import { applyDisabledCliProviders, createAccountQuotaHandler, createSetQuotaSlotHandler, hasAccountQuotaSource, machineConcurrencyCounts, readCliAccountSlots, readDisabledCliProviders } from './accountQuota';
import { setAgyEgressUnreachableProvider } from './antigravityQuota';
import { createEngineConcurrencyTracker, engineFromFlavor, type EngineConcurrency } from './engineConcurrency';
import { computeHostKey, createHostConcurrencyBridge, fetchCenterPoolPeersHttp } from './hostConcurrency';
import { createDeviceMetricsHandler } from './deviceMetrics';
import {
  browseMachineDirectories,
  resolveMachineDefaultDownloadDir,
  saveAndOpenLocalFile,
  updateMachineDefaultDownloadDir,
} from './localFileOpen';
import { createPoeBalanceReader } from './poeBalance';
import { fetchSessionMetadataFromServer, resolveIsolatedRoutineWorker, startDaemonRoutineRunner, startQuotaSnapshotPublisher, type IsolatedWorkerMetaLike } from './routineRunner';
import { dispatchPromptToLocalSession } from '@/modules/yulor/routines';
import { buildSpecialistEnvVars, normalizeSpecialistPermissionMode } from '@/modules/yulor/specialistRuntime';
import { startDaemonMissionLoop } from './missionLoop';
import { deriveMissionDaemonInstanceId } from '@/modules/missions/liveMissionRuntime';
import {
  buildMachineConcurrencySnapshot,
  computeMachineConcurrencySnapshot,
  startMachineCapabilitiesPublisher,
  type MachineConcurrencySnapshot,
} from './machineCapabilities';
import { startLocalMarketplaceInventoryPublisher } from '@/modules/marketplace/localInventoryScanner';
import { spawnLogSummary, suppliedCredentialEngine, withoutAmbientCredentials } from './spawnCredentials';


/** Shell-escape a string for safe interpolation into tmux commands. */
function shellescape(s: string): string {
    return "'" + s.replace(/'/g, "'\\''") + "'";
}

const VIRTUAL_IFACE_NAME_RE = /^(?:docker\d*|br-|veth|virbr|vmnet|vboxnet|cni\d*|flannel|cali|kube|podman|wsl|mihomo|clash|lo\d*$)/i;

/** Collect real LAN/overlay IP addresses of this host (excluding loopback, link-local, Docker/VM bridges, and fake-IP ranges) for anti-takeover enforcement. */
export function collectPublishedHostAddresses(): string[] {
  const seen = new Set<string>();
  try {
    const interfaces = os.networkInterfaces();
    for (const [ifaceName, entries] of Object.entries(interfaces)) {
      if (!entries) continue;
      if (VIRTUAL_IFACE_NAME_RE.test(ifaceName)) continue;
      for (const iface of entries) {
        if (!iface.address || iface.internal) continue;
        let addr = iface.address.trim().toLowerCase();
        const zoneIdx = addr.indexOf('%');
        if (zoneIdx >= 0) addr = addr.slice(0, zoneIdx);
        if (addr.startsWith('::ffff:')) addr = addr.slice('::ffff:'.length);
        if (
          !addr
          || addr === '::1'
          || addr === '::'
          || addr === '0.0.0.0'
          || addr.startsWith('127.')
          || addr.startsWith('169.254.')
          || addr.startsWith('198.18.')
          || addr.startsWith('198.19.')
          || addr.startsWith('fe80:')
        ) {
          continue;
        }
        seen.add(addr);
        if (seen.size >= 32) return [...seen];
      }
    }
  } catch {
    // Best-effort interface enumeration
  }
  return [...seen];
}

// Prepare initial metadata
// Suffix host with `-dev` for the HAPPY_VARIANT=dev variant so the dev daemon
// is visually distinct from the stable one in the machine list (they otherwise
// share the same hostname and look identical).
const hostSuffix = process.env.HAPPY_VARIANT === 'dev' ? '-dev' : '';
const initialConcurrencyLimits = readConcurrencyLimits(null, configuration.lmcHomeDir);
const initialDisabledProviders = readDisabledCliProviders();
export const initialMachineMetadata: MachineMetadata = {
  poeBalance: true,
  accountQuota: hasAccountQuotaSource(),
  ...(readCliAccountSlots() ? { cliAccounts: readCliAccountSlots() } : {}),
  concurrencyLimits: {
    owner: initialConcurrencyLimits.maxOwner,
    sharedAccount: initialConcurrencyLimits.maxSharedAccount,
    machineTotal: initialConcurrencyLimits.maxMachineTotal,
  },
  sessionMigration: true,
  engineLogin: { claude: true, codex: true, agy: Boolean(findAgyBin()) },
  managedUpgrades: true,
  modelDiscovery: true,
  codexServiceTier: true,
  codexContextLimits: true,
  host: os.hostname() + hostSuffix,
  lanAddresses: collectPublishedHostAddresses(),
  platform: os.platform(),
  happyCliVersion: packageJson.version,
  lmcCliVersion: packageJson.version,
  homeDir: os.homedir(),
  happyHomeDir: configuration.lmcHomeDir,
  lmcHomeDir: configuration.lmcHomeDir,
  happyLibDir: projectPath(),
  disabledCliProviders: [...initialDisabledProviders],
  cliAvailability: applyDisabledCliProviders(detectCLIAvailability(), initialDisabledProviders),
  resumeSupport: { ...detectResumeSupport(), rpcAvailable: true },
};

export async function startDaemon(): Promise<void> {
  // The daemon may have been launched from a session process. Keep its normal
  // environment, but never let session lineage or reconnect state reach a
  // later, unrelated child session.
  const ambientEnvironment = sanitizeSessionEnvironment(process.env);
  // Capture the canonical host Claude config directory ONCE at daemon startup so temporary
  // `process.env.CLAUDE_CONFIG_DIR` swaps (e.g. cluster turn-delta sync) can never pollute it.
  const canonicalHostClaudeConfigDir = resolveCanonicalHostClaudeConfigDir({
    lmcHomeDir: configuration.lmcHomeDir,
    hostHomeDir: os.homedir(),
    env: ambientEnvironment,
  });

  // Sweep any local transcripts orphaned by crashed confidential executive sessions.
  sweepStaleConfidentialLocalTranscripts(configuration.lmcHomeDir);

  // We don't have cleanup function at the time of server construction
  // Control flow is:
  // 1. Create promise that will resolve when shutdown is requested
  // 2. Setup signal handlers to resolve this promise with the source of the shutdown
  // 3. Once our setup is complete - if all goes well - we await this promise
  // 4. When it resolves we can cleanup and exit
  //
  // In case the setup malfunctions - our signal handlers will not properly
  // shut down. We will force exit the process with code 1.
  let shuttingDown = false;
  let requestShutdown: (source: 'happy-app' | 'happy-cli' | 'os-signal' | 'exception', errorMessage?: string) => void;
  let resolvesWhenShutdownRequested = new Promise<({ source: 'happy-app' | 'happy-cli' | 'os-signal' | 'exception', errorMessage?: string })>((resolve) => {
    requestShutdown = (source, errorMessage) => {
      shuttingDown = true;
      logger.debug(`[DAEMON RUN] Requesting shutdown (source: ${source}, errorMessage: ${errorMessage})`);

      // Fallback - in case shutdown hangs - force exit with code 1 after graceful window
      const shutdownWatchdog = setTimeout(async () => {
        logger.debug('[DAEMON RUN] Shutdown timed out, forcing exit with code 1');

        // Give time for logs to be flushed
        await new Promise(resolve => setTimeout(resolve, 100));

        process.exit(1);
      }, 4_000);
      shutdownWatchdog.unref?.();

      // Start graceful shutdown
      resolve({ source, errorMessage });
    };
  });

  // Setup signal handlers
  process.on('SIGINT', () => {
    logger.debug('[DAEMON RUN] Received SIGINT');
    requestShutdown('os-signal');
  });

  process.on('SIGTERM', () => {
    logger.debug('[DAEMON RUN] Received SIGTERM');
    requestShutdown('os-signal');
  });

  process.on('uncaughtException', (error) => {
    logger.debug('[DAEMON RUN] FATAL: Uncaught exception', error);
    logger.debug(`[DAEMON RUN] Stack trace: ${error.stack}`);
    requestShutdown('exception', error.message);
  });

  process.on('unhandledRejection', (reason, promise) => {
    logger.debug('[DAEMON RUN] FATAL: Unhandled promise rejection', reason);
    logger.debug(`[DAEMON RUN] Rejected promise:`, promise);
    const error = reason instanceof Error ? reason : new Error(`Unhandled promise rejection: ${reason}`);
    logger.debug(`[DAEMON RUN] Stack trace: ${error.stack}`);
    requestShutdown('exception', error.message);
  });

  process.on('exit', (code) => {
    logger.debug(`[DAEMON RUN] Process exiting with code: ${code}`);
  });

  process.on('beforeExit', (code) => {
    logger.debug(`[DAEMON RUN] Process about to exit with code: ${code}`);
  });

  logger.debug('[DAEMON RUN] Starting daemon process...');
  logger.debugLargeJson('[DAEMON RUN] Environment', getEnvironmentInfo());

  // Held only across the takeover: check, stop the unsupervised daemon, claim the role.
  let takeoverLockHandle: Awaited<ReturnType<typeof acquireDaemonLock>> = null;
  // Only the service manager passes this flag. An environment variable cannot
  // carry the answer: launchd's XPC_SERVICE_NAME is inherited by every
  // descendant, so a daemon a session started would claim to be supervised.
  const startedBySupervisor = process.argv.includes(SUPERVISED_FLAG);

  // Check if already running
  // Check if running daemon version matches current CLI version
  const runningDaemonVersionMatches = await isDaemonRunningCurrentlyInstalledLmcVersion();
  if (!runningDaemonVersionMatches) {
    // TODO: This hand-rolled self-restart path is awkward to reason about and awkward to test.
    // We should probably migrate this daemon to native system service management
    // (launchd/systemd, similar to OpenClaw's model), so startup/start-at-login and upgrades
    // are owned by the OS instead of by the daemon trying to replace itself in-process.
    logger.debug('[DAEMON RUN] Daemon version mismatch detected, restarting daemon with current CLI version');
    await stopDaemon();
  } else if (startedBySupervisor && (await readDaemonState())?.supervisor !== 'launchd') {
    // launchd owns this invocation but the running daemon was left behind by a
    // session or an upgrade handoff. Exiting would make KeepAlive respawn us
    // every ThrottleInterval forever, so take the role over — once. Starters
    // arrive in herds (launchd plus every session's ensureDaemonRunning), and
    // an unserialised takeover has each of them stop the previous winner and
    // rerun startup, which spawns duplicate wrappers for the same session.
    const takeover = await acquireDaemonLock(1, 0, configuration.daemonTakeoverLockFile);
    if (!takeover) {
      logger.debug('[DAEMON RUN] Another starter is taking over supervision; leaving it to that process');
      process.exit(0);
    }
    // The winner may already have installed a supervised daemon while we waited.
    const supervised = (await readDaemonState())?.supervisor === 'launchd'
      && await isDaemonRunningCurrentlyInstalledLmcVersion();
    if (supervised) {
      await releaseDaemonLock(takeover, configuration.daemonTakeoverLockFile);
      logger.debug('[DAEMON RUN] Supervised daemon already running; keeping it');
      process.exit(0);
    }
    logger.debug('[DAEMON RUN] Same-version daemon running outside the service manager; taking over supervision');
    await stopDaemon();
    takeoverLockHandle = takeover;
  } else {
    logger.debug('[DAEMON RUN] Daemon version matches, keeping existing daemon');
    console.log('Daemon already running with matching version');
    process.exit(0);
  }

  // Acquire exclusive lock (proves daemon is running)
  const daemonLockHandle = await acquireDaemonLock(5, 200);
  if (takeoverLockHandle) await releaseDaemonLock(takeoverLockHandle, configuration.daemonTakeoverLockFile);
  if (!daemonLockHandle) {
    logger.warn('[DAEMON RUN] Failed to acquire daemon lock; daemon startup did not complete');
    process.exit(1);
  }

  // At this point we should be safe to startup the daemon:
  // 1. Not have a stale daemon state
  // 2. Should not have another daemon process running

  try {
    // Happy Agent is a machine-level service shared by the mobile app and
    // Happy Terminal. Start it concurrently and keep this daemon boot path
    // independent from its install/download/network state.
    startHappyTerminalDaemon();

    // Start caffeinate
    const caffeinateStarted = startCaffeinate();
    if (caffeinateStarted) {
      logger.debug('[DAEMON RUN] Sleep prevention enabled');
    }

    // Ensure auth and machine registration BEFORE anything else
    const { credentials, machineId } = await authAndSetupMachineIfNeeded();
    logger.debug('[DAEMON RUN] Auth and machine setup complete');

    // Setup state - key by PID
    const pidToTrackedSession = new Map<number, TrackedSession>();
    const isolationJournal = new SpecialistIsolationJournal(configuration.lmcHomeDir);
    const adoptWrapper = (session: TrackedSession, pid: number) => {
      const adopted = { ...session, pid, startedBy: 'adopted' };
      isolationJournal.restore(adopted, machineId);
      pidToTrackedSession.set(pid, adopted);
      return adopted;
    };

    // Retain session data after process exits so resume can still find it.
    // Pre-populate from disk so sessions survive daemon restarts.
    const sessionIdToFinishedSession = new Map<string, TrackedSession>();
    const persisted = readPersistedSessions();
    const bootedAt = Date.now() - os.uptime() * 1000;
    const sessionBoot = (id: string) => ({ recordedAt: persisted[id]?.savedAt ?? 0, bootedAt });
    for (const [id, s] of Object.entries(persisted)) {
      sessionIdToFinishedSession.set(id, {
        startedBy: 'persisted',
        happySessionId: id,
        happySessionMetadataFromLocalWebhook: s.metadata,
        encryption: {
          encryptionKey: decodeBase64(s.encryptionKey),
          encryptionVariant: s.encryptionVariant,
          seq: s.seq,
          metadataVersion: s.metadataVersion,
          agentStateVersion: s.agentStateVersion,
        },
        pid: 0,
      });
    }
    if (Object.keys(persisted).length > 0) {
      logger.debug(`[DAEMON RUN] Loaded ${Object.keys(persisted).length} persisted sessions from disk`);
    }
    const activeSessionJournal = new ActiveSessionJournal(join(configuration.lmcHomeDir, 'active-sessions.json'));
    const rememberActiveSession = (id: string, pid: number) => {
      try { activeSessionJournal.remember(id, pid); }
      catch (error) { logger.warn('[DAEMON] Could not persist automatic session recovery', error); }
    };
    const forgetActiveSession = (id: string, pid?: number) => {
      try { activeSessionJournal.forget(id, pid); }
      catch (error) { logger.warn('[DAEMON] Could not persist session stop', error); }
    };

    // Session spawning awaiter system
    const registration = new SessionRegistration();

    // Helper functions
    const getCurrentChildren = () => Array.from(pidToTrackedSession.values());
    let inFlightOwnerSpawns = 0;
    let notifyCapabilitiesChanged = () => {};
    const pruneAndCountLiveSessions = () => {
      let totalLive = 0;
      let ownerLive = 0;
      let sharedLive = 0;
      for (const [pid, tracked] of Array.from(pidToTrackedSession.entries())) {
        if (!isProcessAlive(pid)) {
          pidToTrackedSession.delete(pid);
          if (tracked.isSharedRuntime) isolationJournal.forget(pid);
          continue;
        }
        totalLive += 1;
        if (tracked.isSharedRuntime || Boolean((tracked.happySessionMetadataFromLocalWebhook as any)?.sharedDevice)) {
          sharedLive += 1;
        } else {
          ownerLive += 1;
        }
      }
      return { totalLive, ownerLive, sharedLive };
    };
    let hostConcurrencyBridge: ReturnType<typeof createHostConcurrencyBridge> | null = null;
    const getLiveMachineConcurrency = (): MachineConcurrencySnapshot => {
      const limits = readConcurrencyLimits(null, configuration.lmcHomeDir);
      const { ownerLive, sharedLive } = pruneAndCountLiveSessions();
      const inFlightShared = getInFlightSharedSessionCount();
      const activeOwner = ownerLive + inFlightOwnerSpawns;
      const activeShared = sharedLive + inFlightShared;
      const otherCentersLive = hostConcurrencyBridge?.readOtherCentersTotalLive() ?? 0;
      if (otherCentersLive > 0) {
        return buildMachineConcurrencySnapshot({
          activeTotal: activeOwner + activeShared + otherCentersLive,
          activeOwner,
          activeShared,
          maxOwner: limits.maxOwner,
          maxSharedAccount: limits.maxSharedAccount,
          maxMachineTotal: limits.maxMachineTotal,
        });
      }
      return computeMachineConcurrencySnapshot(
        {
          activeOwner,
          activeShared,
        },
        {
          maxOwner: limits.maxOwner,
          maxSharedAccount: limits.maxSharedAccount,
          maxMachineTotal: limits.maxMachineTotal,
        },
      );
    };
    // Per-engine sessions on this machine (owner and shared alike): live runners and those mid-turn.
    // Stable per-host/profile daemon identity shared between missionLoop and mission session relaunches/refreshes,
    // surviving daemon restarts/upgrades while remaining strictly distinct across different machines or daemon profiles.
    const missionDaemonInstanceId = deriveMissionDaemonInstanceId(machineId, configuration.lmcHomeDir);
    const engineConcurrency = createEngineConcurrencyTracker();
    const getLocalEngineConcurrency = (): EngineConcurrency => {
      pruneAndCountLiveSessions();
      return engineConcurrency.count(Array.from(pidToTrackedSession.values(), tracked => ({
        pid: tracked.pid,
        engine: engineFromFlavor(tracked.happySessionMetadataFromLocalWebhook?.flavor),
      })));
    };
    // A runner's turn state counts only for a live session this daemon tracks at that pid.
    const onSessionActivity = ({ sessionId, pid, thinking }: { sessionId: string; pid: number; thinking: boolean }): boolean => {
      const tracked = pidToTrackedSession.get(pid);
      if (!tracked || tracked.happySessionId !== sessionId || !isProcessAlive(pid)) return false;
      engineConcurrency.report(pid, thinking);
      hostConcurrencyBridge?.notifyChanged();
      return true;
    };
    const checkOwnerConcurrencyLimit = (): string | null => {
      const limits = readConcurrencyLimits(null, configuration.lmcHomeDir);
      const { totalLive, ownerLive } = pruneAndCountLiveSessions();
      const effectiveOwner = ownerLive + inFlightOwnerSpawns;
      const effectiveTotal = totalLive + inFlightOwnerSpawns + getInFlightSharedSessionCount() + (hostConcurrencyBridge?.readOtherCentersTotalLive() ?? 0);
      if (limits.maxOwner > 0 && effectiveOwner >= limits.maxOwner) {
        return formatConcurrencyLimitError('owner', effectiveOwner, limits.maxOwner);
      }
      if (limits.maxMachineTotal > 0 && effectiveTotal >= limits.maxMachineTotal) {
        return formatConcurrencyLimitError('machine', effectiveTotal, limits.maxMachineTotal);
      }
      return null;
    };

    // Handle webhook from happy session reporting itself
    const onHappySessionWebhook = (sessionId: string, sessionMetadata: Metadata, encryption?: SessionEncryptionData) => {
      logger.debugLargeJson(`[DAEMON RUN] Session reported`, sessionMetadata);

      const pid = sessionMetadata.hostPid;
      if (!pid) {
        logger.debug(`[DAEMON RUN] Session webhook missing hostPid for sessionId: ${sessionId}`);
        return;
      }

      logger.debug(`[DAEMON RUN] Session webhook: ${sessionId}, PID: ${pid}, started by: ${sessionMetadata.startedBy || 'unknown'}, hasEncryption: ${!!encryption}`);
      logger.debug(`[DAEMON RUN] Current tracked sessions before webhook: ${Array.from(pidToTrackedSession.keys()).join(', ')}`);

      // Reject duplicate ownership before persisting any supplied metadata.
      assertSessionOwnerAvailable(sessionId, pid, pidToTrackedSession.values());

      // Persist encryption data to disk so it survives daemon restarts
      if (encryption) {
        persistSession(sessionId, {
          encryptionKey: encodeBase64(encryption.encryptionKey),
          encryptionVariant: encryption.encryptionVariant,
          seq: encryption.seq,
          metadataVersion: encryption.metadataVersion,
          agentStateVersion: encryption.agentStateVersion,
          metadata: sessionMetadata,
          savedAt: Date.now(),
        });
        rememberActiveSession(sessionId, pid);
      }

      // Check if we already have this PID (daemon-spawned)
      const existingSession = pidToTrackedSession.get(pid);

      if (existingSession && existingSession.startedBy === 'daemon') {
        // Update daemon-spawned session with reported data
        existingSession.happySessionId = sessionId;
        existingSession.happySessionMetadataFromLocalWebhook = sessionMetadata;
        existingSession.encryption = encryption;
        logger.debug(`[DAEMON RUN] Updated daemon-spawned session ${sessionId} with metadata`);

        // Resolve any awaiter for this PID
        registration.complete(pid, sessionId);
      } else if (!existingSession) {
        // New session started externally
        const trackedSession: TrackedSession = {
          startedBy: 'happy directly - likely by user from terminal',
          happySessionId: sessionId,
          happySessionMetadataFromLocalWebhook: sessionMetadata,
          encryption,
          pid
        };
        pidToTrackedSession.set(pid, trackedSession);
        logger.debug(`[DAEMON RUN] Registered externally-started session ${sessionId}`);
      }
      notifyCapabilitiesChanged();
    };

    // Spawn a new session (sessionId reserved for future --resume functionality)
    const spawnSession = async (options: SpawnSessionOptions, onSpawn?: (tracked: TrackedSession) => void): Promise<SpawnSessionResult> => {
      logger.debugLargeJson('[DAEMON RUN] Spawning session', spawnLogSummary(options));

      const isSharedLaunch = Boolean(options.sharedRuntimeFile);
      let reservedOwnerSlot = false;
      const releaseOwnerSlot = () => {
        if (reservedOwnerSlot) {
          reservedOwnerSlot = false;
          inFlightOwnerSpawns = Math.max(0, inFlightOwnerSpawns - 1);
        }
      };
      if (!isSharedLaunch) {
        const limitError = checkOwnerConcurrencyLimit();
        if (limitError) {
          logger.warn(`[DAEMON RUN] Concurrency limit blocked owner spawn: ${limitError}`);
          return { type: 'error', errorMessage: limitError };
        }
        reservedOwnerSlot = true;
        inFlightOwnerSpawns += 1;
      }

      try {
      let credentialEngine: 'claude' | 'codex' | null;
      try { credentialEngine = suppliedCredentialEngine(options); }
      catch (error) { return { type: 'error', errorMessage: (error as Error).message }; }
      const spawnEnvironment = withoutAmbientCredentials(ambientEnvironment, credentialEngine);

      const { directory, sessionId, machineId, approvedNewDirectoryCreation = true } = options;
      let directoryCreated = false;

      try {
        await fs.access(directory);
        logger.debug(`[DAEMON RUN] Directory exists: ${directory}`);
      } catch (error) {
        logger.debug(`[DAEMON RUN] Directory doesn't exist, creating: ${directory}`);

        // Check if directory creation is approved
        if (!approvedNewDirectoryCreation) {
          logger.debug(`[DAEMON RUN] Directory creation not approved for: ${directory}`);
          return {
            type: 'requestToApproveDirectoryCreation',
            directory
          };
        }

        try {
          await fs.mkdir(directory, { recursive: true });
          logger.debug(`[DAEMON RUN] Successfully created directory: ${directory}`);
          directoryCreated = true;
        } catch (mkdirError: any) {
          let errorMessage = `Unable to create directory at '${directory}'. `;

          // Provide more helpful error messages based on the error code
          if (mkdirError.code === 'EACCES') {
            errorMessage += `Permission denied. You don't have write access to create a folder at this location. Try using a different path or check your permissions.`;
          } else if (mkdirError.code === 'ENOTDIR') {
            errorMessage += `A file already exists at this path or in the parent path. Cannot create a directory here. Please choose a different location.`;
          } else if (mkdirError.code === 'ENOSPC') {
            errorMessage += `No space left on device. Your disk is full. Please free up some space and try again.`;
          } else if (mkdirError.code === 'EROFS') {
            errorMessage += `The file system is read-only. Cannot create directories here. Please choose a writable location.`;
          } else {
            errorMessage += `System error: ${mkdirError.message || mkdirError}. Please verify the path is valid and you have the necessary permissions.`;
          }

          logger.debug(`[DAEMON RUN] Directory creation failed: ${errorMessage}`);
          return {
            type: 'error',
            errorMessage
          };
        }
      }

      try {

        // Build environment variables for session spawning
        // Authentication tokens are resolved here

        // Resolve authentication token if provided
        const authEnv: Record<string, string> = {};
        if (credentialEngine) {
          if (credentialEngine === 'codex') {

            // Create a temporary directory for Codex
            const codexHomeDir = tmp.dirSync({ mode: 0o700 });

            // Write the token to the temporary directory
            await fs.writeFile(join(codexHomeDir.name, 'auth.json'), options.token!, { mode: 0o600 });

            // Set the environment variable for Codex
            authEnv.CODEX_HOME = codexHomeDir.name;
          } else {
            authEnv.CLAUDE_CODE_OAUTH_TOKEN = options.token!;
          }
        }

        let extraEnv: Record<string, string> = {
          ...sanitizeSessionEnvironment(options.environmentVariables ?? {}),
        };
        if (options.parentSessionId) {
          extraEnv.HAPPY_FORKED_FROM_SESSION_ID = options.parentSessionId;
        }
        if (options.forkedFromMessageId) {
          extraEnv.HAPPY_FORKED_FROM_MESSAGE_ID = options.forkedFromMessageId;
        }
        if (options.isSideChat) {
          extraEnv.HAPPY_SIDE_CHAT = '1';
        }
        if (options.hubSessionId) {
          extraEnv.HAPPY_HUB_SESSION_ID = options.hubSessionId;
        }
        if (options.title) {
          extraEnv.HAPPY_SESSION_TITLE = options.title;
        }
        // For fork: spawned LMC CLI needs to know which Claude JSONL to
        // backfill into the fresh LMC session row. Without this, the
        // SDK reads the JSONL silently as context but never re-emits the
        // historical messages, so the app shows an empty chat.
        if (options.resumeClaudeSessionId) {
          extraEnv.HAPPY_FORK_CLAUDE_SESSION_ID = options.resumeClaudeSessionId;
        }
        if (options.resumeCodexThreadId) {
          extraEnv.HAPPY_FORK_CODEX_THREAD_ID = options.resumeCodexThreadId;
        }
        if (options.resumeAgyConversationId) {
          extraEnv.HAPPY_FORK_AGY_CONVERSATION_ID = options.resumeAgyConversationId;
        }
        logger.debug(`[DAEMON RUN] Environment variable keys (before expansion) (${Object.keys(extraEnv).length}): ${Object.keys(extraEnv).join(', ')}`);

        // Expand ${VAR} references from the sanitized daemon environment.
        // This ensures variable substitution works in both tmux and non-tmux modes
        // Example: ANTHROPIC_AUTH_TOKEN="${Z_AI_AUTH_TOKEN}" → ANTHROPIC_AUTH_TOKEN="sk-real-key"
        extraEnv = expandEnvironmentVariables(extraEnv, spawnEnvironment);
        // Credentials are opaque values, never environment-variable templates.
        extraEnv = { ...extraEnv, ...authEnv };
        if (options.sharedRuntimeFile) {
          extraEnv.LMC_SESSION_RUNTIME_FILE = options.sharedRuntimeFile;
          delete extraEnv.HAPPY_FORK_CLAUDE_SESSION_ID;
          delete extraEnv.HAPPY_FORK_CODEX_THREAD_ID;
          delete extraEnv.HAPPY_FORK_AGY_CONVERSATION_ID;
        }
        if (options.missionContext?.missionId && options.missionContext?.daemonInstanceId) {
          extraEnv.LMC_MISSION_ID = options.missionContext.missionId;
          extraEnv.LMC_MISSION_GATED = '1';
          extraEnv.LMC_MISSION_DAEMON_INSTANCE_ID = options.missionContext.daemonInstanceId;
          if (options.missionContext.canonicalRepoRoot) {
            extraEnv.LMC_MISSION_CANONICAL_REPO_ROOT = options.missionContext.canonicalRepoRoot;
          }
          delete extraEnv.HAPPY_FORK_CLAUDE_SESSION_ID;
          delete extraEnv.HAPPY_FORK_CODEX_THREAD_ID;
          delete extraEnv.HAPPY_FORK_AGY_CONVERSATION_ID;
        }
        if (options.specialistContext?.specialistId && options.specialistContext?.runId) {
          Object.assign(extraEnv, buildSpecialistEnvVars({
            isHrSpecialist: options.specialistContext.isHrSpecialist,
            allowChildWorkers: options.specialistContext.allowChildWorkers,
            specialistChildWorker: options.specialistContext.specialistChildWorker,
            specialistId: options.specialistContext.specialistId,
            runId: options.specialistContext.runId,
            permissionMode: normalizeSpecialistPermissionMode(options.specialistContext.permissionMode, options.specialistContext.permissionMode === 'yolo'),
            allowedMarketplaceItemIds: options.specialistContext.allowedMarketplaceItemIds,
          }));
          delete extraEnv.HAPPY_FORK_CLAUDE_SESSION_ID;
          delete extraEnv.HAPPY_FORK_CODEX_THREAD_ID;
          delete extraEnv.HAPPY_FORK_AGY_CONVERSATION_ID;
        }
        if (options.autoReloadMcp) {
          extraEnv.HAPPY_AUTO_RELOAD_MCP = '1';
        }
        if (options.expectedMcpRevision) {
          extraEnv.HAPPY_AUTO_RELOAD_EXPECTED_MCP_REV = options.expectedMcpRevision;
        }
        if (options.useLkgMcpSnapshot) {
          extraEnv.HAPPY_MCP_USE_LKG_SNAPSHOT = '1';
        }
        logger.debug(`[DAEMON RUN] After variable expansion: ${Object.keys(extraEnv).join(', ')}`);

        // Fail fast if any passed-through environment variable still contains an
        // unresolved ${VAR} reference after expansion.
        const unresolvedEnvEntries = Object.entries(extraEnv).flatMap(([key, value]) => {
          if (typeof value !== 'string' || !value.includes('${')) {
            return [];
          }

          const unresolvedMatch = value.match(/\$\{([^}]+)\}/);
          if (!unresolvedMatch) {
            return [];
          }

          const expression = unresolvedMatch[1];
          const defaultSeparatorIndex = expression.indexOf(':-');
          const missingVar = defaultSeparatorIndex === -1
            ? expression
            : expression.slice(0, defaultSeparatorIndex);

          return [`${key} references \${${missingVar}} which is not defined`];
        });

        if (unresolvedEnvEntries.length > 0) {
          const errorMessage = `Session environment is invalid - environment variables not found in daemon: ${unresolvedEnvEntries.join('; ')}. ` +
            `Ensure these variables are set in the daemon's environment before starting sessions.`;
          logger.warn(`[DAEMON RUN] ${errorMessage}`);
          return {
            type: 'error',
            errorMessage
          };
        }

        // Check if tmux is available and should be used
        const tmuxAvailable = await isTmuxAvailable();
        let useTmux = tmuxAvailable;

        // Get tmux session name from environment variables (now set by profile system)
        // Empty string means "use current/most recent session" (tmux default behavior)
        let tmuxSessionName: string | undefined = extraEnv.TMUX_SESSION_NAME;

        // If tmux is not available or session name is explicitly undefined, fall back to regular spawning
        // Note: Empty string is valid (means use current/most recent tmux session)
        // tmux -e puts credentials in process arguments and its persistent server
        // may retain old auth variables. A supplied login uses a direct child.
        if (!tmuxAvailable || tmuxSessionName === undefined || credentialEngine || options.sharedRuntimeFile || options.missionContext || options.specialistContext) {
          useTmux = false;
          if (credentialEngine && tmuxSessionName !== undefined) {
            logger.debug('[DAEMON RUN] Using a direct child for the selected model credential');
          } else if (tmuxSessionName !== undefined) {
            logger.debug(`[DAEMON RUN] tmux session name specified but tmux not available, falling back to regular spawning`);
          }
        }

        if (useTmux && tmuxSessionName !== undefined) {
          // Try to spawn in tmux session
          const sessionDesc = tmuxSessionName || 'current/most recent session';
          logger.debug(`[DAEMON RUN] Attempting to spawn session in tmux: ${sessionDesc}`);

          const tmux = getTmuxUtilities(tmuxSessionName);

          // Construct command for the CLI
          const cliPath = join(projectPath(), 'dist', 'index.mjs');
          // Determine agent command - support claude, codex, gemini, openclaw, and agy
          const agent = options.agent === 'gemini' ? 'gemini' : (options.agent === 'codex' ? 'codex' : (options.agent === 'openclaw' ? 'openclaw' : (options.agent === 'agy' ? 'agy' : 'claude')));
          const resumeId = agent === 'claude'
            ? options.resumeClaudeSessionId
            : (agent === 'codex'
              ? options.resumeCodexThreadId
              : (agent === 'agy' ? options.resumeAgyConversationId : undefined));
          const resumeFragment = resumeId
            ? ` --resume ${shellescape(resumeId)}`
            : '';
          const launchArgs = [
            agent,
            '--happy-starting-mode', 'remote',
            '--started-by', 'daemon',
          ];
          appendDaemonSpawnModeArgs(launchArgs, options, agent);
          const modeFragment = launchArgs.map(shellescape).join(' ');
          const fullCommand = `node --no-warnings --no-deprecation ${shellescape(cliPath)} ${modeFragment}${resumeFragment}`;
          const sanitizedTmuxCommand = wrapTmuxCommandWithSessionEnvironmentSanitizer(fullCommand, extraEnv);

          // Spawn in tmux with environment variables.
          // IMPORTANT: Pass the complete safe environment (ambient + extraEnv) because:
          // 1. tmux sessions need daemon's expanded auth variables (e.g., ANTHROPIC_AUTH_TOKEN)
          // 2. regular spawning uses the same clean environment
          // 3. tmux needs explicit -e values, and the command unsets omitted
          //    session variables that could otherwise survive in its server environment
          const windowName = `happy-${Date.now()}-${agent}`;
          const tmuxEnv: Record<string, string> = {};

          // Add all safe daemon environment variables (filtering out undefined)
          for (const [key, value] of Object.entries(buildSessionChildEnvironment(spawnEnvironment, extraEnv))) {
            if (value !== undefined) {
              tmuxEnv[key] = value;
            }
          }

          const tmuxResult = await tmux.spawnInTmux([sanitizedTmuxCommand], {
            sessionName: tmuxSessionName,
            windowName: windowName,
            cwd: directory
          }, tmuxEnv);  // Pass complete environment for tmux session

          if (tmuxResult.success) {
            logger.debug(`[DAEMON RUN] Successfully spawned in tmux session: ${tmuxResult.sessionId}, PID: ${tmuxResult.pid}`);

            // Validate we got a PID from tmux
            if (!tmuxResult.pid) {
              throw new Error('Tmux window created but no PID returned');
            }

            // Create a tracked session for tmux windows - now we have the real PID!
            const trackedSession: TrackedSession = {
              startedBy: 'daemon',
              pid: tmuxResult.pid, // Real PID from tmux -P flag
              tmuxSessionId: tmuxResult.sessionId,
              isSharedRuntime: isSharedLaunch,
              directoryCreated,
              message: directoryCreated
                ? `The path '${directory}' did not exist. We created a new folder and spawned a new session in tmux session '${tmuxSessionName}'. Use 'tmux attach -t ${tmuxSessionName}' to view the session.`
                : `Spawned new session in tmux session '${tmuxSessionName}'. Use 'tmux attach -t ${tmuxSessionName}' to view the session.`
            };

            // Add to tracking map so webhook can find it later
            pidToTrackedSession.set(tmuxResult.pid, trackedSession);
            releaseOwnerSlot();

            // Wait for webhook to populate session with happySessionId (exact same as regular flow)
            logger.debug(`[DAEMON RUN] Waiting for session webhook for PID ${tmuxResult.pid} (tmux)`);

            return registration.wait(tmuxResult.pid);
          } else {
            logger.debug(`[DAEMON RUN] Failed to spawn in tmux: ${tmuxResult.error}, falling back to regular spawning`);
            useTmux = false;
          }
        }

        // Regular process spawning (fallback or if tmux not available)
        if (!useTmux) {
          logger.debug(`[DAEMON RUN] Using regular process spawning`);

          // Construct arguments for the CLI - support claude, codex, and gemini
          let agentCommand: string;
          switch (options.agent) {
            case 'claude':
            case undefined:
              agentCommand = 'claude';
              break;
            case 'codex':
              agentCommand = 'codex';
              break;
            case 'gemini':
              agentCommand = 'gemini';
              break;
            case 'openclaw':
              agentCommand = 'openclaw';
              break;
            case 'agy':
              agentCommand = 'agy';
              break;
            default:
              return {
                type: 'error',
                errorMessage: `Unsupported agent type: '${options.agent}'. Please update your CLI to the latest version.`
              };
          }
          const args = [
            agentCommand,
            '--happy-starting-mode', 'remote',
            '--started-by', 'daemon'
          ];
          appendDaemonSpawnModeArgs(args, options, agentCommand);

          // Resume ids attach the new LMC session to a pre-existing provider
          // conversation created by the fork / duplicate RPC.
          if (options.resumeClaudeSessionId && agentCommand === 'claude') {
            args.push('--resume', options.resumeClaudeSessionId);
          }
          if (options.resumeCodexThreadId && agentCommand === 'codex') {
            args.push('--resume', options.resumeCodexThreadId);
          }
          if (options.resumeAgyConversationId && agentCommand === 'agy') {
            args.push('--resume', options.resumeAgyConversationId);
          }

          // TODO: In future, sessionId could be used with --resume to continue existing sessions
          // For now, we ignore it - each spawn creates a new session
          return await spawnTrackedLmcProcess({
            args,
            cwd: directory,
            env: buildSessionChildEnvironment(spawnEnvironment, extraEnv),
            directoryCreated,
            isSharedRuntime: isSharedLaunch,
            onPidTracked: tracked => { releaseOwnerSlot(); onSpawn?.(tracked); },
            message: directoryCreated ? `The path '${directory}' did not exist. We created a new folder and spawned a new session there.` : undefined,
          });
        }

        // This should never be reached, but TypeScript requires a return statement
        return {
          type: 'error',
          errorMessage: 'Unexpected error in session spawning'
        };
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        logger.debug('[DAEMON RUN] Failed to spawn session:', error);
        return {
          type: 'error',
          errorMessage: `Failed to spawn session: ${errorMessage}`
        };
      }
      } finally {
        releaseOwnerSlot();
      }
    };

    const spawnTrackedLmcProcess = ({
      args,
      cwd,
      env,
      directoryCreated = false,
      isSharedRuntime = false,
      onPidTracked,
      message,
    }: {
      args: string[];
      cwd: string;
      env: NodeJS.ProcessEnv;
      directoryCreated?: boolean;
      isSharedRuntime?: boolean;
      onPidTracked?: (tracked: TrackedSession) => void;
      message?: string;
    }): Promise<SpawnSessionResult> => {
      const happyProcess = spawnLmcCLI(args, {
        cwd,
        detached: true,
        stdio: 'ignore',
        env,
      });

      if (!happyProcess.pid) {
        logger.debug('[DAEMON RUN] Failed to spawn process - no PID returned');
        return Promise.resolve({
          type: 'error',
          errorMessage: 'Failed to spawn the LMC process - no PID returned'
        });
      }

      logger.debug(`[DAEMON RUN] Spawned process with PID ${happyProcess.pid}`);

      const trackedSession: TrackedSession = {
        startedBy: 'daemon',
        pid: happyProcess.pid,
        childProcess: happyProcess,
        isSharedRuntime,
        directoryCreated,
        message,
      };

      pidToTrackedSession.set(happyProcess.pid, trackedSession);
      onPidTracked?.(trackedSession);

      happyProcess.on('exit', (code, signal) => {
        logger.debug(`[DAEMON RUN] Child PID ${happyProcess.pid} exited with code ${code}, signal ${signal}`);
        if (happyProcess.pid) {
          onChildExited(happyProcess.pid);
        }
      });

      happyProcess.on('error', (error) => {
        logger.debug(`[DAEMON RUN] Child process error:`, error);
        if (happyProcess.pid) {
          onChildExited(happyProcess.pid);
        }
      });

      logger.debug(`[DAEMON RUN] Waiting for session webhook for PID ${happyProcess.pid}`);

      return registration.wait(happyProcess.pid);
    };

    const findTrackedSessionById = (happySessionId: string): TrackedSession | undefined => {
      for (const session of pidToTrackedSession.values()) {
        if (session.happySessionId === happySessionId) return session;
      }
      return sessionIdToFinishedSession.get(happySessionId);
    };

    /** See sessionSpawnGuard.ts: one live CLI process per LMC session. */
    const findLiveSession = (happySessionId: string): TrackedSession | undefined =>
      findLiveSessionProcess(
        pidToTrackedSession,
        happySessionId,
        isProcessAlive,
        (pid) => logger.debug(`[DAEMON RUN] Tracked PID ${pid} for session ${happySessionId} is gone, dropping`),
      );

    const resumesInFlight = new SingleFlight<SpawnSessionResult>();

    const fetchServerSessionMetadata = (sessionId: string, encryptionKey: Uint8Array, encryptionVariant: 'legacy' | 'dataKey') =>
      fetchSessionMetadata(sessionId, encryptionKey, encryptionVariant, credentials.token);

    const resumeSession = async (
      happySessionId: string,
      options?: SessionRefreshOptions & {
        bypassConcurrencyLimit?: boolean;
        specialistContext?: { specialistId: string; runId: string; permissionMode?: 'default' | 'read-only' | 'yolo'; allowedMarketplaceItemIds?: string[] };
      },
      canStart: () => boolean = () => true,
    ): Promise<SpawnSessionResult> => {
      // Resume is idempotent: one live process per session, always.
      const live = findLiveSession(happySessionId);
      if (live) {
        logger.debug(`[DAEMON RUN] Session ${happySessionId} already running as PID ${live.pid}, not spawning a second process`);
        return confirmExistingSessionResume(happySessionId, credentials.token);
      }

      // The daemon replaces itself when its bundle changes, and sessions are
      // spawned detached — so a session running under a previous daemon is
      // absent from the tracking map but very much alive. See sessionSpawnGuard.
      // Memoize the process table snapshot across both checks to avoid scanning
      // OS processes twice sequentially on every resume (especially costly on Windows).
      let cachedProcessesPromise: ReturnType<typeof listSessionProcesses> | null = null;
      const getSessionProcesses = () => (cachedProcessesPromise ??= listSessionProcesses());

      let orphanPid: number | undefined;
      try {
        orphanPid = await findOrphanedSessionPid(
          sessionIdToFinishedSession.get(happySessionId),
          getSessionProcesses,
          sessionBoot(happySessionId),
        );
      } catch (error) {
        return { type: 'error', errorMessage: error instanceof Error ? error.message : 'Cannot verify existing session process; refusing a duplicate.' };
      }
      if (orphanPid) {
        logger.debug(`[DAEMON RUN] Session ${happySessionId} still running as orphaned PID ${orphanPid}, not spawning a second process`);
        return confirmExistingSessionResume(happySessionId, credentials.token);
      }

      // A replacement spawned through another path answers to neither check above.
      const resumeMetadata = sessionIdToFinishedSession.get(happySessionId)?.happySessionMetadataFromLocalWebhook;
      const providerSessionId = resumeMetadata?.flavor === 'agy' ? resumeMetadata.agyConversationId : resumeMetadata?.flavor === 'codex' ? resumeMetadata.codexThreadId : resumeMetadata?.claudeSessionId;
      let providerPid: number | undefined;
      try {
        providerPid = findProviderSessionPid(await getSessionProcesses(), providerSessionId ?? undefined, pid => {
          const owner = pidToTrackedSession.get(pid);
          return !!owner && owner.happySessionId !== happySessionId;
        });
      } catch (error) {
        return { type: 'error', errorMessage: error instanceof Error ? error.message : 'Cannot verify existing session process; refusing a duplicate.' };
      }
      if (providerPid) {
        logger.debug(`[DAEMON RUN] Session ${happySessionId} already resumed by PID ${providerPid} (provider session ${providerSessionId}), not spawning a second process`);
        return confirmExistingSessionResume(happySessionId, credentials.token);
      }

      return resumesInFlight.run(
        happySessionId,
        () => resumeSessionUnguarded(happySessionId, options, canStart),
        () => logger.debug(`[DAEMON RUN] Resume of session ${happySessionId} already in flight, joining it`),
      );
    };

    const resumeSessionUnguarded = async (
      happySessionId: string,
      options?: SessionRefreshOptions & {
        bypassConcurrencyLimit?: boolean;
        specialistContext?: { specialistId: string; runId: string; permissionMode?: 'default' | 'read-only' | 'yolo'; allowedMarketplaceItemIds?: string[] };
      },
      canStart: () => boolean = () => true,
    ): Promise<SpawnSessionResult> => {
      try {
        const tracked = findTrackedSessionById(happySessionId);
        if (!tracked) {
          return { type: 'error', errorMessage: `Session ${happySessionId} is not tracked by this daemon. It may have been started before the daemon or on another machine.` };
        }
        if (!tracked.happySessionMetadataFromLocalWebhook) {
          return { type: 'error', errorMessage: `Session ${happySessionId} has no metadata. Cannot resume.` };
        }
        if (!tracked.encryption) {
          return { type: 'error', errorMessage: `Session ${happySessionId} has no stored encryption data. It was likely started before this feature was available. Restart the daemon and start a new session to enable resume.` };
        }

        // Webhook metadata may be stale (missing claudeSessionId/codexThreadId set after startup,
        // or stale sharedDevice=true after a shared session was transferred back to the host owner).
        // Fetch fresh metadata from server when needed.
        let metadata = tracked.happySessionMetadataFromLocalWebhook;
        const wasTrackedShared = Boolean((metadata as any).sharedDevice);
        const needsFetch = wasTrackedShared
          || ((!options?.engine || options.engine === metadata.flavor) && (options?.effort === undefined || options?.model === undefined))
          || (!metadata.claudeSessionId && (!metadata.flavor || metadata.flavor === 'claude'))
          || (!metadata.codexThreadId && metadata.flavor === 'codex')
          || (!metadata.agyConversationId && metadata.flavor === 'agy');
        if (needsFetch) {
          logger.debug(`[DAEMON RUN] Refreshing session ${happySessionId} metadata from server (trackedShared=${wasTrackedShared})`);
          const serverMetadata = await fetchServerSessionMetadata(happySessionId, tracked.encryption.encryptionKey, tracked.encryption.encryptionVariant);
          if (serverMetadata) {
            metadata = serverMetadata;
            tracked.happySessionMetadataFromLocalWebhook = serverMetadata;
          }
        }
        if ((metadata as any).sharedDevice) return { type: 'error', errorMessage: '共享设备会话须通过 LMC 重新核实权限后恢复' };

        const isEngineSwitch = options?.engine !== undefined && options.engine !== metadata.flavor;
        const effectiveOptions = isEngineSwitch
          ? options
          : (() => {
            const preserved = preserveRefreshSelection({ ...options, engine: undefined }, metadata);
            if (options?.engine === undefined) return preserved;
            return {
              ...preserved,
              ...(options.model ? { model: options.model } : {}),
              ...(options.effort ? { effort: options.effort } : {}),
              ...(options.permissionMode ? { permissionMode: options.permissionMode } : {}),
              ...(typeof options.fastMode === 'boolean' ? { fastMode: options.fastMode } : {}),
              engine: options.engine,
            };
          })();
        const explicitLaunchOverrides = options?.engine !== undefined
          ? {
            ...(options.model ? { model: true } : {}),
            ...(options.effort ? { effort: true } : {}),
            ...(options.permissionMode ? { permissionMode: true } : {}),
            ...(typeof options.fastMode === 'boolean' ? { fastMode: true } : {}),
          }
          : {};

        // A switch relaunches as the other engine on a new native thread. The
        // stored flavor still names the engine that just exited; it is the new
        // runner that writes the new one, once it is actually up.
        // An automatic MCP reload or waking an unstarted/worker session that has not yet
        // created a native thread ID (e.g. archived after a config rejection before turn 1)
        // relaunches cleanly fresh on the same LMC session ID without passing an invalid `--resume`.
        // Whenever a native thread ID exists, `--resume <id>` is strictly preserved.
        const target = effectiveOptions?.engine ?? metadata.flavor;
        const hasNativeThreadId = target === 'agy'
          ? Boolean(metadata.agyConversationId)
          : target === 'codex'
            ? Boolean(metadata.codexThreadId)
            : Boolean(metadata.claudeSessionId);
        const startFreshWithoutNativeId = !isEngineSwitch && !hasNativeThreadId && (
          Boolean(options?.autoReload)
          || Boolean(options?.allowFreshWhenUnstarted)
          || metadata.orchestration?.role === 'worker'
        );
        const launch = buildResumeLaunch(
          { id: happySessionId, active: true, metadata: { ...metadata, flavor: target } },
          { startedBy: 'daemon', claudeStartingMode: 'remote', startFresh: isEngineSwitch || startFreshWithoutNativeId },
        );

        if (target === 'codex') assertCodexModelEffort(effectiveOptions?.model, effectiveOptions?.effort);
        if (effectiveOptions?.effort && !(target === 'agy' && (!effectiveOptions?.model || effectiveOptions.model === 'default'))) {
          launch.args.push('--effort', effectiveOptions.effort);
        }
        if (effectiveOptions?.model) {
          launch.args.push('--model', effectiveOptions.model);
        }
        const effectiveSpecialist = options?.specialistContext?.specialistId && options?.specialistContext?.runId
          ? {
            specialistId: options.specialistContext.specialistId,
            runId: options.specialistContext.runId,
            permissionMode: normalizeSpecialistPermissionMode(options.specialistContext.permissionMode ?? metadata.specialist?.permissionMode),
            allowedMarketplaceItemIds: options.specialistContext.allowedMarketplaceItemIds ?? metadata.specialist?.allowedMarketplaceItemIds,
          }
          : (metadata.specialist?.specialistId && metadata.specialist?.runId
            ? {
              specialistId: metadata.specialist.specialistId,
              runId: metadata.specialist.runId,
              permissionMode: normalizeSpecialistPermissionMode(metadata.specialist.permissionMode),
              allowedMarketplaceItemIds: metadata.specialist.allowedMarketplaceItemIds,
            }
            : null);
        const resumePermissionMode = effectiveSpecialist
          ? (effectiveSpecialist.permissionMode === 'read-only'
            ? ((target ?? 'claude') === 'claude' ? 'plan' : 'read-only')
            : 'default')
          : effectiveOptions?.permissionMode;
        if (shouldForwardDaemonPermissionMode(target ?? 'claude', resumePermissionMode, Boolean(effectiveSpecialist))) {
          launch.args.push('--permission-mode', resumePermissionMode);
        }

        if (target === 'claude' && typeof effectiveOptions?.fastMode === 'boolean') launch.args.push('--fast-mode', effectiveOptions.fastMode ? 'true' : 'false');
        if (target === 'codex') launch.args.push(...codexContextLimitArgs(effectiveOptions?.codexContextLimits), ...codexServiceTierArgs(effectiveOptions?.codexServiceTier ?? (typeof effectiveOptions?.fastMode === 'boolean' ? (effectiveOptions.fastMode ? 'fast' : 'default') : undefined)));

        await fs.access(launch.cwd);

        // Stop/shutdown may arrive while process discovery or filesystem checks
        // are awaiting. This is the last synchronous gate before creating a PID.
        if (shuttingDown || !canStart()) return { type: 'error', errorMessage: 'Session resume cancelled' };

        const skipConcurrencyCheck = Boolean(
          options?.bypassConcurrencyLimit
          || options?.receiveSeq !== undefined
          || options?.engine !== undefined,
        );
        let reservedResumeSlot = false;
        const releaseResumeSlot = () => {
          if (reservedResumeSlot) {
            reservedResumeSlot = false;
            inFlightOwnerSpawns = Math.max(0, inFlightOwnerSpawns - 1);
          }
        };
        if (!skipConcurrencyCheck) {
          const limitError = checkOwnerConcurrencyLimit();
          if (limitError) {
            logger.warn(`[DAEMON RUN] Concurrency limit blocked resume of ${happySessionId}: ${limitError}`);
            return { type: 'error', errorMessage: limitError };
          }
          reservedResumeSlot = true;
          inFlightOwnerSpawns += 1;
        }

        try {
          return await spawnTrackedLmcProcess({
            args: launch.args,
            cwd: launch.cwd,
            onPidTracked: releaseResumeSlot,
            env: buildSessionChildEnvironment(ambientEnvironment, {
              ...(options?.receiveSeq !== undefined ? { HAPPY_REFRESH_RECEIVE_SEQ: String(options.receiveSeq) } : {}),
              // A switch starts the engine on a thread it has never had. The
              // replacement checks itself against its resume record after a
              // refresh; there is nothing to check against here, and requiring
              // one reports every completed switch as a failure.
              ...(isEngineSwitch || startFreshWithoutNativeId ? { HAPPY_REFRESH_ENGINE_SWITCH: '1' } : {}),
              ...(options?.autoReload ? { HAPPY_AUTO_RELOAD_MCP: '1' } : {}),
              ...(options?.expectedMcpRevision ? { HAPPY_AUTO_RELOAD_EXPECTED_MCP_REV: options.expectedMcpRevision } : {}),
              ...(options?.useLkgMcpSnapshot ? { HAPPY_MCP_USE_LKG_SNAPSHOT: '1' } : {}),
              ...(Object.keys(explicitLaunchOverrides).length > 0
                ? { HAPPY_EXPLICIT_LAUNCH_OVERRIDES: JSON.stringify(explicitLaunchOverrides) }
                : {}),
              HAPPY_RECONNECT_SESSION_ID: happySessionId,
              HAPPY_RECONNECT_ENCRYPTION_KEY: encodeBase64(tracked.encryption.encryptionKey),
              HAPPY_RECONNECT_ENCRYPTION_VARIANT: tracked.encryption.encryptionVariant,
              HAPPY_RECONNECT_SEQ: String(tracked.encryption.seq),
              HAPPY_RECONNECT_METADATA_VERSION: String(tracked.encryption.metadataVersion),
              HAPPY_RECONNECT_AGENT_STATE_VERSION: String(tracked.encryption.agentStateVersion),
              ...(metadata.missionGated === true && typeof metadata.missionId === 'string' && metadata.missionId.trim()
                ? {
                  LMC_MISSION_ID: metadata.missionId.trim(),
                  LMC_MISSION_GATED: '1',
                  LMC_MISSION_DAEMON_INSTANCE_ID: missionDaemonInstanceId,
                }
                : {}),
              ...(effectiveSpecialist ? buildSpecialistEnvVars(effectiveSpecialist) : {}),
            }),
          });
        } finally {
          releaseResumeSlot();
        }
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : (error && typeof error === 'object' ? JSON.stringify(error) : String(error));
        logger.debug(`[DAEMON RUN] Failed to resume session: ${errorMessage}`, error instanceof Error ? error.stack : undefined);
        return {
          type: 'error',
          errorMessage: `Failed to resume session: ${errorMessage}`,
        };
      }
    };

    // Stop a session by sessionId or PID fallback
    const stopSession = (sessionId: string): boolean => {
      logger.debug(`[DAEMON RUN] Attempting to stop session ${sessionId}`);
      if (!sessionId.startsWith('PID-')) forgetActiveSession(sessionId);

      // Try to find by sessionId first
      for (const [pid, session] of pidToTrackedSession.entries()) {
        if (session.happySessionId === sessionId ||
          (sessionId.startsWith('PID-') && pid === parseInt(sessionId.replace('PID-', '')))) {
          if (session.happySessionId) forgetActiveSession(session.happySessionId, pid);

          const finalizeStopCleanup = () => {
            if (pidToTrackedSession.get(pid) === session) {
              pidToTrackedSession.delete(pid);
            }
            unregisterActiveSharedSession(sessionId);
            notifyCapabilitiesChanged();
          };

          if (session.startedBy === 'daemon' && session.childProcess) {
            const child = session.childProcess;
            const alreadyExited = child.exitCode !== null || child.signalCode !== null;
            if (alreadyExited) {
              finalizeStopCleanup();
            } else if (process.platform === 'win32') {
              // On Windows, child.kill('SIGTERM') only terminates the outer wrapper PID and orphans
              // engine/MCP descendants. Kill the full process tree and clear tracking once done.
              void killProcessTreeAsync(pid, { timeoutMs: 4_000 })
                .catch((error) => {
                  logger.debug(`[DAEMON RUN] Windows tree kill failed for session ${sessionId}:`, error);
                  try { child.kill('SIGKILL'); } catch { /* ignore */ }
                })
                .finally(() => {
                  finalizeStopCleanup();
                });
            } else {
              // Signal the whole process group on POSIX; escalate to SIGKILL if it ignores SIGTERM.
              let groupSignalled = false;
              try {
                process.kill(-pid, 'SIGTERM');
                groupSignalled = true;
                logger.debug(`[DAEMON RUN] Sent SIGTERM to process group of session ${sessionId}`);
              } catch (error) {
                logger.debug(`[DAEMON RUN] Group kill failed for session ${sessionId}, falling back:`, error);
              }
              if (!groupSignalled) {
                try {
                  child.kill('SIGTERM');
                  logger.debug(`[DAEMON RUN] Sent SIGTERM to daemon-spawned session ${sessionId}`);
                } catch (error) {
                  logger.debug(`[DAEMON RUN] Failed to kill session ${sessionId}:`, error);
                }
              }
              const escalateTimer = setTimeout(() => {
                if (child.exitCode === null && child.signalCode === null) {
                  void killProcessTreeAsync(pid, { signal: 'SIGKILL', detached: groupSignalled }).catch(() => {});
                }
                finalizeStopCleanup();
              }, 3_000);
              escalateTimer.unref?.();
              child.once('exit', () => {
                clearTimeout(escalateTimer);
                finalizeStopCleanup();
              });
            }
          } else {
            // For externally started sessions, terminate the tree/PID cleanly.
            if (process.platform === 'win32') {
              void killProcessTreeAsync(pid, { timeoutMs: 4_000 }).finally(() => finalizeStopCleanup());
            } else {
              try {
                process.kill(pid, 'SIGTERM');
                logger.debug(`[DAEMON RUN] Sent SIGTERM to external session PID ${pid}`);
              } catch (error) {
                logger.debug(`[DAEMON RUN] Failed to kill external session PID ${pid}:`, error);
              }
              finalizeStopCleanup();
            }
          }

          logger.debug(`[DAEMON RUN] Initiated stop for session ${sessionId}`);
          return true;
        }
      }

      logger.debug(`[DAEMON RUN] Session ${sessionId} not found`);
      return false;
    };

    // Handle child process exit — preserve session data for resume
    const onChildExited = (pid: number) => {
      registration.exited(pid);
      if (pidToTrackedSession.get(pid)?.isSharedRuntime) isolationJournal.forget(pid);
      const session = pidToTrackedSession.get(pid);
      if (session?.happySessionId && session.encryption) {
        if (!shuttingDown) forgetActiveSession(session.happySessionId, pid);
        sessionIdToFinishedSession.set(session.happySessionId, session);
        logger.debug(`[DAEMON RUN] Process PID ${pid} exited, preserved session ${session.happySessionId} for resume`);
      } else {
        logger.debug(`[DAEMON RUN] Removing exited process PID ${pid} from tracking`);
      }
      pidToTrackedSession.delete(pid);
      unregisterActiveSharedSession(session?.happySessionId);
      engineConcurrency.forget(pid);
      notifyCapabilitiesChanged();
    };

    const refreshJobs = new Map<string, RefreshJob>();
    const refreshJournal = new RefreshJournal(join(configuration.lmcHomeDir, 'refresh-jobs'));
    const watchRefreshJob = (job: RefreshJob) => {
      refreshJobs.set(job.sessionId, job);
      void resumeAfterExit(job.pid, pid => { try { process.kill(pid, 0); return true; } catch { return false; } }, async () => {
        const tracked = findTrackedSessionById(job.sessionId);
        if (!tracked?.encryption) throw new Error('无法核验恢复身份，刷新任务已保留');
        // The previous daemon may have spawned the replacement moments before handing
        // over; its webhook reaches us before the server copy of hostPid does. A live
        // tracked process other than the one we are waiting for already owns the session.
        const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
        if (tracked.pid && tracked.pid !== job.pid && alive(tracked.pid)) {
          logger.debug(`[DAEMON] Session ${job.sessionId} already replaced by PID ${tracked.pid}; dropping refresh job`);
          await refreshJournal.remove(job.sessionId); return;
        }
        const metadata = await fetchServerSessionMetadata(job.sessionId, tracked.encryption.encryptionKey, tracked.encryption.encryptionVariant);
        if (!metadata) throw new Error('无法读取会话，刷新任务已保留');
        // A replacement already owns the session: never launch another copy.
        if (metadata.hostPid !== job.pid) {
          if (metadata.sessionConfigState !== 'applied') throw new Error('会话所有者已变化，请检查当前会话');
          await refreshJournal.remove(job.sessionId); return;
        }
        tracked.happySessionMetadataFromLocalWebhook = metadata;
        const launchOpts = preserveRefreshSelection(job.options, metadata);
        let result = await resumeSession(job.sessionId, launchOpts);
        if (result.type !== 'success' && job.options.autoReload && loadLastKnownGoodMcpSnapshot(job.sessionId)) {
          logger.warn(`[DAEMON] Auto-reload relaunch failed for ${job.sessionId}; rolling back to LKG MCP snapshot`);
          result = await resumeSession(job.sessionId, { ...launchOpts, autoReload: false, useLkgMcpSnapshot: true });
        }
        if (result.type !== 'success') throw new Error('Failed to resume refreshed session');
        await refreshJournal.remove(job.sessionId);
      }, () => new Promise(resolve => setTimeout(resolve, 500))).catch(async error => {
        logger.warn('[DAEMON] Session refresh failed', error);
        await refreshJournal.put({...job,state:'error',updatedAt:Date.now(),error:error instanceof Error ? error.message : '刷新失败'});
      }).finally(() => refreshJobs.delete(job.sessionId));
    };
    const canVerifyDetachedRefreshOwner = async (sessionId: string, pid: number): Promise<boolean> => {
      const tracked = findTrackedSessionById(sessionId);
      if (!tracked?.encryption) return false;
      if (await canRefreshSession(tracked, pid, () => listSessionProcesses())) return true;
      // Fallback when local persisted hostPid is stale after daemon restarts:
      // verify BOTH OS process identity (must be a real Yulor CLI runner) AND authoritative
      // encrypted server metadata hostPid === pid.
      if (tracked.startedBy !== 'persisted' || tracked.pid !== 0) return false;
      try {
        const procs = await listSessionProcesses();
        const match = procs.find((p) => p.pid === pid && looksLikeHappyCli(p));
        if (!match) return false;
        const metadata = await fetchServerSessionMetadata(sessionId, tracked.encryption.encryptionKey, tracked.encryption.encryptionVariant);
        return Boolean(metadata && metadata.hostPid === pid);
      } catch {
        return false;
      }
    };

    const prepareSessionRefresh = async (sessionId: string, pid: number, options: SessionRefreshOptions): Promise<{ error?: string }> => {
      const tracked = findTrackedSessionById(sessionId);
      if (!await canVerifyDetachedRefreshOwner(sessionId, pid)) {
        logger.warn('[DAEMON] prepareSessionRefresh rejected: missing identity/resume data', {
          sessionId,
          pid,
          trackedFound: Boolean(tracked),
          trackedPid: tracked?.pid,
          trackedStartedBy: tracked?.startedBy,
          trackedHasEncryption: Boolean(tracked?.encryption),
          trackedFlavor: tracked?.happySessionMetadataFromLocalWebhook?.flavor,
          trackedHostPid: tracked?.happySessionMetadataFromLocalWebhook?.hostPid,
        });
        return { error: 'Session identity or resume data unavailable; no process was stopped' };
      }
      try {
        const metadata = await fetchServerSessionMetadata(sessionId, tracked!.encryption!.encryptionKey, tracked!.encryption!.encryptionVariant);
        if (!metadata || metadata.flavor !== tracked!.happySessionMetadataFromLocalWebhook?.flavor
            || metadata.hostPid !== pid) throw new Error('无法核验恢复身份，原会话已保留');
        if ((metadata as any).sharedDevice) {
          throw new Error('共享设备会话请通过网页刷新按钮触发，原会话已保留');
        }
        // A switch is checked against where the session is going, not where it
        // is: the Codex-only settings belong to the destination.
        const target = options.engine ?? metadata.flavor;
        const hasNativeThreadId = target === 'agy'
          ? Boolean(metadata.agyConversationId)
          : target === 'codex'
            ? Boolean(metadata.codexThreadId)
            : Boolean(metadata.claudeSessionId);
        const startFreshWithoutNativeId = !hasNativeThreadId && (
          options.autoReload === true
          || options.allowFreshWhenUnstarted === true
          || metadata.orchestration?.role === 'worker'
        );
        const launch = buildResumeLaunch(
          { id: sessionId, active: true, metadata: { ...metadata, flavor: target } },
          { startedBy: 'daemon', claudeStartingMode: 'remote', startFresh: options.engine !== undefined || startFreshWithoutNativeId },
        );
        await fs.access(launch.cwd);
        if (target === 'codex') {
          validateCodexContextLimits(options.codexContextLimits);
          validateCodexServiceTier(options.codexServiceTier);
          assertCodexModelEffort(options.model, options.effort);
        } else if (options.codexContextLimits !== undefined || options.codexServiceTier !== undefined) {
          throw new Error('Claude 不支持 Codex 专属配置');
        }
        tracked!.happySessionMetadataFromLocalWebhook = metadata;
      } catch (error) { return { error: error instanceof Error ? error.message : 'Invalid refresh settings' }; }
      const existing = refreshJobs.get(sessionId);
      if (existing) {
        if (existing.pid !== pid) return { error: 'A different process is already refreshing' };
        // The first accepted cursor is immutable; a retry must not skip queued input.
        return {};
      }
      const job: RefreshJob = { sessionId, pid, options, state:'waiting', updatedAt:Date.now() };
      await refreshJournal.put(job); // Durably accepted before the old session is allowed to exit.
      watchRefreshJob(job);
      return {};
    };

    // Resume accepted handoffs after daemon replacement. Never stop the old process.
    for (const job of await refreshJournal.list()) {
      if (job.state === 'waiting') watchRefreshJob(job);
    }
    // Scope misses to this daemon's tracked session. Explicit resumes and
    // ownership checks must always read the authoritative version immediately.
    const refreshBackoffs = new WeakMap<object, MissingSessionBackoff>();
    const recoverLateRefreshJobs = () => recoverLateRefreshes({
      journal: refreshJournal,
      alive: isProcessAlive,
      inFlight: id => refreshJobs.has(id),
      metadata: async id => {
        const tracked = findTrackedSessionById(id);
        if (!tracked?.encryption) return null;
        const backoff = refreshBackoffs.get(tracked) ?? new MissingSessionBackoff();
        refreshBackoffs.set(tracked, backoff);
        return fetchSessionMetadata(id, tracked.encryption.encryptionKey, tracked.encryption.encryptionVariant, credentials.token, backoff);
      },
      watch: watchRefreshJob,
    })
      .then(() => refreshJournal.pruneStale({ isAlive: isProcessAlive, isInFlight: id => refreshJobs.has(id) }))
      .then(pruned => {
        if (pruned > 0) logger.debug(`[DAEMON] Pruned ${pruned} stale refresh journal file(s)`);
      })
      .catch(error => logger.warn('[DAEMON] Late refresh recovery deferred', error));
    await recoverLateRefreshJobs();

    // Start control server
    const { port: controlPort, controlToken, stop: stopControlServer } = await startDaemonControlServer({
      prepareSessionRefresh,
      getChildren: getCurrentChildren,
      stopSession,
      spawnSession,
      resumeSession,
      requestShutdown: () => requestShutdown('happy-cli'),
      onHappySessionWebhook,
      onSessionActivity,
    });

    // Write initial daemon state (no lock needed for state file)
    const fileState: DaemonLocallyPersistedState = {
      pid: process.pid,
      httpPort: controlPort,
      controlToken,
      startTime: new Date().toLocaleString(),
      startedWithCliVersion: packageJson.version,
      daemonLogPath: logger.logFilePath,
      ...(startedBySupervisor ? { supervisor: 'launchd' as const } : {}),
    };
    writeDaemonState(fileState);
    logger.debug('[DAEMON RUN] Daemon state written');

    // Capture the bundled CLI's mtime at startup so the heartbeat can detect
    // when npm replaces `dist/index.mjs` on disk (= the user ran `npm i -g happy`).
    // We previously compared disk `package.json.version` to our bundled version,
    // but that produced infinite restart loops (#1107) when the manifest version
    // diverged from the bundled version (e.g. `happy-coder@0.13.1` deprecation
    // stub bumped package.json without rebuilding dist). File mtime is a more
    // reliable signal: it only changes when the bundle is actually replaced.
    const bundlePath = join(projectPath(), 'dist', 'index.mjs');
    let initialBundleMtimeMs = 0;
    try {
      initialBundleMtimeMs = statSync(bundlePath).mtimeMs;
    } catch {
      // dist/index.mjs not present (e.g. dev mode via tsx) — skip upgrade detection.
      logger.debug(`[DAEMON RUN] Bundle at ${bundlePath} not found; self-restart on upgrade disabled`);
    }

    // Prepare initial daemon state
    const initialDaemonState: DaemonState = {
      status: 'offline',
      pid: process.pid,
      httpPort: controlPort,
      startedAt: Date.now()
    };

    // Create API client
    const api = await ApiClient.create(credentials);

    // Resolve machine's unique default workspace directory from local settings
    const daemonSettings = await readSettings();
    let currentDefaultWorkspaceDir = resolveMachineDefaultWorkspaceDir(
      daemonSettings.defaultWorkspaceDir,
      os.homedir(),
    );
    let currentDefaultDownloadDir = resolveMachineDefaultDownloadDir(
      daemonSettings.defaultDownloadDir,
      os.homedir(),
    );
    if (daemonSettings.defaultWorkspaceDir && !existsSync(currentDefaultWorkspaceDir)) {
      try {
        mkdirSync(currentDefaultWorkspaceDir, { recursive: true });
      } catch (error) {
        logger.warn(`[DAEMON RUN] Failed to ensure defaultWorkspaceDir ${currentDefaultWorkspaceDir}:`, error);
      }
    }
    const startupMachineMetadata: MachineMetadata = {
      ...initialMachineMetadata,
      lanAddresses: collectPublishedHostAddresses(),
      defaultWorkspaceDir: currentDefaultWorkspaceDir,
      defaultDownloadDir: currentDefaultDownloadDir,
      engineLogin: { claude: true, codex: true, agy: Boolean(findAgyBin()) },
    };

    // Get or create machine
    const machine = await api.getOrCreateMachine({
      machineId,
      metadata: startupMachineMetadata,
      daemonState: initialDaemonState
    });
    logger.debug(`[DAEMON RUN] Machine registered: ${machine.id}`);

    // Create realtime machine session
    const apiMachine = api.machineSyncClient(machine);
    let liveCliAvailability = startupMachineMetadata.cliAvailability;
    apiMachine.onCliAvailabilityChanged = availability => {
      liveCliAvailability = availability;
      notifyCapabilitiesChanged();
    };
    // Live detections keep their own refresh path; everything else is declared here.
    const { cliAvailability: _cli, disabledCliProviders: _disabled, resumeSupport: _resume, ...initialDeclaredMetadata } = startupMachineMetadata;
    let declaredMachineMetadata: Partial<MachineMetadata> = { ...initialDeclaredMetadata };
    apiMachine.declareMetadata(declaredMachineMetadata);
    // Daemon-scoped browser handoff fallback for owner sessions that predate session-level browser RPCs or are idle.
    const daemonCookieSyncAuth = {
      authToken: credentials.token,
      serverUrl: configuration.serverUrl,
      machineId,
      tokenKind: 'device' as const,
    };
    const daemonBrowserManager = new WorkspaceBrowserHandoffManager(
      () => '__owner__',
      {
        lmcHomeDir: configuration.lmcHomeDir,
        getCookieSyncAuth: () => daemonCookieSyncAuth,
      },
    );
    apiMachine.registerDeviceHandler('browser-handoff-start', async (params: unknown) => {
      const req = (params && typeof params === 'object' ? params : {}) as {
        url?: string;
        reason?: string;
        waitForHandoff?: boolean;
        includeInitialFrame?: boolean;
        format?: 'jpeg' | 'webp';
        quality?: number;
      };
      return daemonBrowserManager.start(req);
    });
    apiMachine.registerDeviceHandler('browser-handoff-status', async () => {
      return daemonBrowserManager.status();
    });
    apiMachine.registerDeviceHandler('browser-handoff-frame', async (params: unknown) => {
      const req = (params && typeof params === 'object' ? params : {}) as {
        format?: 'jpeg' | 'webp';
        quality?: number;
        ifNoneMatch?: string;
        forceRefreshTabs?: boolean;
      };
      return daemonBrowserManager.captureFrame(req);
    });
    apiMachine.registerDeviceHandler('browser-handoff-input', async (params: unknown) => {
      const req = params as BrowserHandoffInputAction | null | undefined;
      if (!req || typeof req !== 'object' || typeof req.type !== 'string') {
        return { ok: false, error: 'Invalid input action' };
      }
      return daemonBrowserManager.dispatchInput(req);
    });
    apiMachine.registerDeviceHandler('browser-handoff-inspect', async (params: unknown) => {
      const req = (params && typeof params === 'object' ? params : {}) as { x?: number; y?: number };
      const x = typeof req.x === 'number' ? req.x : NaN;
      const y = typeof req.y === 'number' ? req.y : NaN;
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        return { ok: false, error: 'Invalid inspect coordinates' };
      }
      return daemonBrowserManager.inspectElementAtPoint(x, y);
    });
    apiMachine.registerDeviceHandler('browser-handoff-complete', async (params: unknown) => {
      const req = (params && typeof params === 'object' ? params : {}) as { note?: string };
      return daemonBrowserManager.completeHandoff(req.note);
    });
    apiMachine.registerDeviceHandler('browser-handoff-close', async () => {
      return daemonBrowserManager.close();
    });
    apiMachine.registerDeviceHandler('custom-engines-list', async () => {
      return { ok: true, ...listCustomCliEnginesWithProbe(configuration.lmcHomeDir) };
    });
    apiMachine.registerDeviceHandler('custom-engines-save', async (params: unknown) => {
      const req = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;
      return upsertCustomCliEngine(configuration.lmcHomeDir, {
        id: typeof req.id === 'string' ? req.id : undefined,
        name: typeof req.name === 'string' ? req.name : undefined,
        command: typeof req.command === 'string' ? req.command : undefined,
        args: req.args,
        env: req.env,
        description: typeof req.description === 'string' ? req.description : undefined,
        enabled: typeof req.enabled === 'boolean' ? req.enabled : undefined,
      });
    });
    apiMachine.registerDeviceHandler('custom-engines-delete', async (params: unknown) => {
      const req = (params && typeof params === 'object' ? params : {}) as { id?: string };
      if (!req.id || typeof req.id !== 'string') {
        return { ok: false, error: 'Engine id is required.' };
      }
      return deleteCustomCliEngine(configuration.lmcHomeDir, req.id);
    });
    const deliverLocalPromptWithRetry = async (
      sessionId: string,
      prompt: string,
      label: string,
      displayPrefix?: string,
      overrideAuth?: { token?: string; encryptionKeyBase64?: string },
    ): Promise<{ ok: true } | { ok: false; error: string }> => {
      const delays = [0, 400, 900, 1600];
      let lastError = 'Prompt delivery failed';
      for (const delay of delays) {
        if (delay > 0) await new Promise((resolveDelay) => setTimeout(resolveDelay, delay));
        try {
          const delivered = await dispatchPromptToLocalSession(
            overrideAuth?.token || credentials.token,
            sessionId,
            prompt,
            label,
            configuration.serverUrl,
            {
              ...(displayPrefix ? { displayPrefix } : {}),
              ...(overrideAuth?.encryptionKeyBase64 ? { encryptionKeyBase64: overrideAuth.encryptionKeyBase64 } : {}),
            },
          );
          if (delivered.delivered) return { ok: true };
          lastError = delivered.reason;
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err);
        }
      }
      return { ok: false, error: lastError };
    };

    apiMachine.registerDeviceHandler('bot-trigger-dispatch', async (params: unknown) => {
      const req = (params && typeof params === 'object' ? params : {}) as {
        directory?: string;
        agent?: 'claude' | 'codex' | 'agy';
        modelMode?: string;
        effortLevel?: string;
        useWorktree?: boolean;
        permissionMode?: string;
        title?: string;
        prompt?: string;
        triggerName?: string;
      };
      const baseDir = typeof req.directory === 'string' ? req.directory.trim() : '';
      if (!baseDir) return { ok: false, error: 'Trigger directory is required.' };
      let targetDir = baseDir;
      if (req.useWorktree) {
        try {
          const wt = await createManagedWorktree({
            repoDir: baseDir,
            name: req.triggerName || 'bot-trigger',
          });
          targetDir = wt.worktreePath;
        } catch (err) {
          logger.debug('[DAEMON RUN] bot-trigger worktree fallback to baseDir:', err);
        }
      }
      const agent = req.agent ?? 'claude';
      const safePerm = req.permissionMode === 'read-only' ? (agent === 'claude' ? 'plan' : 'read-only') : 'default';
      const spawned = await spawnSession({
        directory: targetDir,
        agent,
        modelMode: req.modelMode,
        effortLevel: req.effortLevel,
        permissionMode: safePerm,
        forceExplicitPermissionMode: true,
        title: req.title,
      });
      if (spawned.type !== 'success') {
        return {
          ok: false,
          error: spawned.type === 'error' ? spawned.errorMessage : 'Directory creation requires confirmation',
        };
      }
      const sessionId = spawned.sessionId;
      if (req.prompt && req.prompt.trim()) {
        const delivered = await deliverLocalPromptWithRetry(sessionId, req.prompt.trim(), req.triggerName || req.title || 'Webhook', 'Webhook');
        if (!delivered.ok) {
          logger.warn(`[DAEMON RUN] bot-trigger initial prompt delivery failed for ${sessionId}: ${delivered.error}`);
        }
      }
      return { ok: true, sessionId, directory: targetDir };
    });

    const isolationAvailable = supportsSpecialistIsolation();
    const cleanupQueue = createSpecialistCleanupQueue(configuration.lmcHomeDir,
      (specialistId, runId) => Array.from(pidToTrackedSession.values()).some(tracked => {
        const spec = tracked.happySessionMetadataFromLocalWebhook?.specialist;
        if (spec?.specialistId === specialistId && spec.runId === runId && isProcessAlive(tracked.pid)) return true;
        return isolationJournal.belongsToRun(tracked, machineId, specialistId, runId);
      }), () => logger.warn('[DAEMON] Deferred terminal specialist workspace cleanup'));

    const recordIsolatedLaunch = (runtime: z.infer<typeof specialistRuntimeSchema>, cwd: string) => {
      const tracked = findLiveSession(runtime.sessionId);
      if (!tracked) return false;
      try {
        isolationJournal.record(tracked, runtime, cwd);
        return true;
      } catch {
        logger.warn('[DAEMON] Could not persist specialist isolation confirmation');
        if (tracked.startedBy === 'daemon' && tracked.isSharedRuntime) stopSession(runtime.sessionId);
        return false;
      }
    };
    const dispatchSpecialist = async (params: unknown, child: boolean, isolated = false) => {
      const req = (params && typeof params === 'object' ? params : {}) as {
        directory?: string;
        agent?: 'claude' | 'codex' | 'agy';
        modelMode?: string;
        effortLevel?: string;
        useWorktree?: boolean;
        permissionMode?: string;
        title?: string;
        prompt?: string;
        specialistId?: string;
        specialistName?: string;
        runId?: string;
        allowedMarketplaceItemIds?: string[];
        specialistRuntime?: unknown;
      };
      const baseDir = typeof req.directory === 'string' ? req.directory.trim() : '';
      const specialistId = typeof req.specialistId === 'string' ? req.specialistId.trim() : '';
      const runId = typeof req.runId === 'string' ? req.runId.trim() : '';
      if (!baseDir) return { ok: false, error: 'Specialist directory is required.' };
      if (!/^sp_[a-z0-9]{8,24}$/.test(specialistId) || !/^sr_[a-z0-9]{10,32}$/.test(runId)) {
        return { ok: false, error: 'Invalid specialist dispatch metadata.' };
      }
      let parsedRuntime: z.infer<typeof specialistRuntimeSchema> | null = null;
      if (req.specialistRuntime !== undefined && req.specialistRuntime !== null) {
        const parsed = specialistRuntimeSchema.safeParse(req.specialistRuntime);
        if (
          !parsed.success
          || parsed.data.specialistService !== true
          || parsed.data.machineId !== machineId
          || parsed.data.specialistId !== specialistId
          || parsed.data.specialistRunId !== runId
        ) {
          return { ok: false, error: 'Invalid specialist service-account runtime payload.' };
        }
        parsedRuntime = parsed.data;
      }
      if (!validSpecialistDelegation(parsedRuntime, child, isolated) || (child && req.prompt)) {
        return { ok: false, error: 'Invalid specialist worker delegation.' };
      }
      const agent = req.agent === 'claude' || req.agent === 'codex' || req.agent === 'agy' ? req.agent : 'agy';
      // Only the matching server-issued runtime may authorize autonomous execution.
      const safePermissionMode = normalizeSpecialistPermissionMode(req.permissionMode, parsedRuntime?.permissionMode === 'yolo');
      if ((child || parsedRuntime?.allowChildWorkers) && (!parsedRuntime || agent !== parsedRuntime.engine
          || safePermissionMode !== normalizeSpecialistPermissionMode(parsedRuntime.permissionMode, true))) {
        return { ok: false, error: 'Specialist delegation does not match the approved runtime.' };
      }
      if (isolated !== Boolean(parsedRuntime?.project) || (isolated && (req.useWorktree || agent !== parsedRuntime?.engine))) {
        return { ok: false, error: 'Invalid isolated specialist dispatch.' };
      }
      let targetDir = isolated ? specialistWorkspace(parsedRuntime, configuration.lmcHomeDir).projectDir : baseDir;
      let worktree: CreateWorktreeResult | undefined;
      let dispatched = false;
      if (req.useWorktree) {
        try {
          const wt = await createManagedWorktree({
            repoDir: baseDir,
            name: `specialist-${specialistId.slice(-6)}`,
            launchId: runId + ':' + (parsedRuntime?.sessionId ?? randomUUID()),
          });
          worktree = wt;
          targetDir = wt.worktreePath;
        } catch (err) {
          // Fail closed when worktree isolation was explicitly configured so we never touch baseDir.
          return {
            ok: false,
            error: `创建专员隔离 Worktree 失败，已中止派发：${err instanceof Error ? err.message : String(err)}`,
          };
        }
      }
      const allowedItems = Array.isArray(req.allowedMarketplaceItemIds)
        ? req.allowedMarketplaceItemIds.filter((id): id is string => typeof id === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(id.trim()))
        : [];
      let runtimeFile: string | null = null;
      try {
        if (parsedRuntime) {
          parsedRuntime.metadata.path = targetDir;
          const folder = join(configuration.lmcHomeDir, 'shared-runtimes');
          await fs.mkdir(folder, { recursive: true, mode: 0o700 });
          runtimeFile = join(folder, `${randomUUID()}.json`);
          await fs.writeFile(runtimeFile, JSON.stringify(parsedRuntime), { mode: 0o600, flag: 'wx' });
        }
        const spawned = await spawnSession({
          directory: targetDir,
          agent,
          ...(runtimeFile ? { sharedRuntimeFile: runtimeFile } : {}),
          modelMode: typeof req.modelMode === 'string' && req.modelMode.trim() ? req.modelMode.trim() : undefined,
          effortLevel: typeof req.effortLevel === 'string' && req.effortLevel.trim() ? req.effortLevel.trim() : undefined,
          permissionMode: safePermissionMode,
          forceExplicitPermissionMode: true,
          title: typeof req.title === 'string' && req.title.trim() ? req.title.trim().slice(0, 80) : `【${req.specialistName || '专员'}】任务`,
          specialistContext: {
            isHrSpecialist: parsedRuntime?.isHrSpecialist,
            allowChildWorkers: parsedRuntime?.allowChildWorkers,
            specialistChildWorker: parsedRuntime?.specialistChildWorker,
            specialistId,
            runId,
            permissionMode: safePermissionMode,
            allowedMarketplaceItemIds: allowedItems,
          },
        });
        if (spawned.type !== 'success') {
          return {
            ok: false,
            error: spawned.type === 'error' ? spawned.errorMessage : 'Directory creation requires confirmation',
          };
        }
        const sessionId = spawned.sessionId;
        if (parsedRuntime && sessionId !== parsedRuntime.sessionId) {
          logger.warn(`[DAEMON RUN] specialist-dispatch spawned mismatched sessionId ${sessionId} (expected ${parsedRuntime.sessionId}); stopping stray session`);
          stopSession(sessionId);
          return { ok: false, error: 'Specialist session ID mismatch with pre-created service-account session.' };
        }
        if (isolated && (!parsedRuntime || !recordIsolatedLaunch(parsedRuntime, targetDir))) {
          return { ok: false, error: 'Unable to confirm isolated specialist launch.' };
        }
        if (typeof req.prompt === 'string' && req.prompt.trim()) {
          const delivered = await deliverLocalPromptWithRetry(
            sessionId,
            req.prompt.trim(),
            req.specialistName || req.title || '数字专员',
            '数字专员',
            parsedRuntime ? { token: parsedRuntime.token, encryptionKeyBase64: parsedRuntime.key } : undefined,
          );
          if (!delivered.ok) {
            logger.warn(`[DAEMON RUN] specialist prompt delivery failed for ${sessionId}; stopping orphan session: ${delivered.error}`);
            stopSession(sessionId);
            return { ok: false, error: `专员会话启动后投递任务指令失败：${delivered.error}` };
          }
        }
        dispatched = true;
        return { ok: true, sessionId, directory: targetDir,
          ...(worktree ? { worktreeBranch: worktree.branch, worktreeHeadSha: worktree.headSha } : {}) };
      } finally {
        if (!dispatched && worktree) {
          await rollbackManagedWorktree(worktree).catch(() => logger.warn('[DAEMON] Specialist launch worktree rollback failed'));
        }
        // A child shares the lead's run. Its own failure never owns the run cleanup.
        if (!dispatched && !child && isolated && (parsedRuntime?.specialistMemberRun || parsedRuntime?.allowChildWorkers)) {
          await cleanupQueue.enqueue(specialistId, runId)
            .catch(() => logger.warn('[DAEMON] Could not persist unsuccessful specialist cleanup'));
        }
        if (runtimeFile) {
          await fs.unlink(runtimeFile).catch(() => {});
        }
      }
    };
    apiMachine.registerDeviceHandler('specialist-collab-room', async () => ({ version: 1 }));
    apiMachine.registerDeviceHandler('specialist-dispatch', params => dispatchSpecialist(params, false));
    apiMachine.registerDeviceHandler('specialist-worker-dispatch', params => dispatchSpecialist(params, true));

    if (isolationAvailable) apiMachine.registerDeviceHandler('specialist-isolated-worker-dispatch', params => dispatchSpecialist(params, true, true));
    if (isolationAvailable) apiMachine.registerDeviceHandler('specialist-isolated-dispatch', params => dispatchSpecialist(params, false, true));
    type ReuseAttempt = { wrapper?: TrackedSession; previousPid?: number };
    const continueSpecialist = async (params: unknown, isolated: boolean, reuse?: ReuseAttempt) => {
      const req = (params && typeof params === 'object' ? params : {}) as {
        sessionId?: string;
        prompt?: string;
        title?: string;
        specialistId?: string;
        runId?: string;
        permissionMode?: string;
        allowedMarketplaceItemIds?: string[];
        specialistRuntime?: unknown;
      };
      const sessionId = typeof req.sessionId === 'string' ? req.sessionId.trim() : '';
      const prompt = typeof req.prompt === 'string' ? req.prompt.trim() : '';
      if (!sessionId || !prompt) {
        return { ok: false, error: 'sessionId and prompt are required.' };
      }
      const specialistId = typeof req.specialistId === 'string' ? req.specialistId.trim() : '';
      const runId = typeof req.runId === 'string' ? req.runId.trim() : '';
      let parsedRuntime: z.infer<typeof specialistRuntimeSchema> | null = null;
      if (req.specialistRuntime !== undefined && req.specialistRuntime !== null) {
        const parsed = specialistRuntimeSchema.safeParse(req.specialistRuntime);
        if (
          !parsed.success
          || parsed.data.specialistService !== true
          || parsed.data.specialistChildWorker
          || parsed.data.sessionId !== sessionId
          || parsed.data.machineId !== machineId
          || !specialistId
          || !runId
          || parsed.data.specialistId !== specialistId
          || parsed.data.specialistRunId !== runId
        ) {
          return { ok: false, error: 'Invalid specialist service-account continue runtime payload.' };
        }
        parsedRuntime = parsed.data;
      }
      const safePermissionMode = normalizeSpecialistPermissionMode(req.permissionMode, parsedRuntime?.permissionMode === 'yolo' && !parsedRuntime.specialistChildWorker);
      const allowedItems = Array.isArray(req.allowedMarketplaceItemIds)
        ? req.allowedMarketplaceItemIds.filter((id): id is string => typeof id === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(id.trim()))
        : [];
      if (isolated !== Boolean(parsedRuntime?.project) || !validSpecialistDelegation(parsedRuntime, false, isolated)) {
        return { ok: false, error: 'Invalid specialist isolation context.' };
      }
      let live = findLiveSession(sessionId);
      if (reuse) {
        // Never send a fresh order through an old wrapper: its credentials and report binding
        // still belong to the previous run. Resume only with a real provider conversation.
        const resumeId = parsedRuntime && resumableSpecialistHistory(parsedRuntime, configuration.lmcHomeDir);
        if (!resumeId || isolated) return { ok: false, error: 'Specialist resume unavailable.' };
        const processes = await listSessionProcesses();
        reuse.previousPid = live?.pid
          ?? await findOrphanedSessionPid(sessionIdToFinishedSession.get(sessionId), async () => processes, sessionBoot(sessionId))
          ?? findProviderSessionPid(processes, resumeId) ?? findLiveSession(sessionId)?.pid;
        if (reuse.previousPid) return { ok: false, error: 'Specialist still active.' };
      }
      if (isolated && parsedRuntime) {
        const cwd = specialistWorkspace(parsedRuntime, configuration.lmcHomeDir).projectDir;
        parsedRuntime.metadata.path = cwd;
        // A continue RPC can race the startup adoption scan. Check persisted wrapper identity first.
        if (!live) {
          const old = sessionIdToFinishedSession.get(sessionId);
          const pid = await findOrphanedSessionPid(old, listSessionProcesses, sessionBoot(sessionId));
          live = findLiveSession(sessionId);
          if (!live && old && pid) {
            if (pidToTrackedSession.has(pid)) return { ok: false, error: 'Specialist process ownership changed.' };
            live = adoptWrapper(old, pid);
          }
        }
        if (live && !isolationJournal.confirms(live, parsedRuntime, cwd)) {
          const previous = live;
          const retired = await retireUnconfirmedSpecialist(previous,
            async () => await findOrphanedSessionPid(previous, listSessionProcesses) === previous.pid,
            () => findLiveSession(sessionId) === previous && !engineConcurrency.isBusy(previous.pid));
          if (!retired || findLiveSession(sessionId)) {
            return { ok: false, error: 'Cannot safely replace the previous specialist wrapper. Retry after it exits.' };
          }
          isolationJournal.forget(previous.pid);
          forgetActiveSession(sessionId, previous.pid);
          unregisterActiveSharedSession(sessionId);
          live = undefined; // Fall through to a new runtime file and a fresh sandbox.
        }
      }
      let runtimeFile: string | null = null;
      let deliveredReuse = false;
      try {
        if (!live) {
          if (parsedRuntime) {
            const folder = join(configuration.lmcHomeDir, 'shared-runtimes');
            await fs.mkdir(folder, { recursive: true, mode: 0o700 });
            runtimeFile = join(folder, `${randomUUID()}.json`);
            await fs.writeFile(runtimeFile, JSON.stringify(parsedRuntime), { mode: 0o600, flag: 'wx' });
            const resumeDir = typeof parsedRuntime.metadata.path === 'string' && parsedRuntime.metadata.path.trim()
              ? parsedRuntime.metadata.path.trim()
              : currentDefaultWorkspaceDir;
            const resumeAgyId = parsedRuntime.engine === 'agy' && typeof parsedRuntime.metadata.agyConversationId === 'string'
              ? parsedRuntime.metadata.agyConversationId
              : undefined;
            const resumeClaudeId = parsedRuntime.engine === 'claude' && typeof parsedRuntime.metadata.claudeSessionId === 'string'
              ? parsedRuntime.metadata.claudeSessionId
              : undefined;
            const resumeCodexId = parsedRuntime.engine === 'codex' && typeof parsedRuntime.metadata.codexThreadId === 'string'
              ? parsedRuntime.metadata.codexThreadId
              : undefined;
            const woken = await spawnSession({
              directory: resumeDir,
              agent: parsedRuntime.engine,
              sharedRuntimeFile: runtimeFile,
              ...(parsedRuntime.modelMode ? { modelMode: parsedRuntime.modelMode } : {}),
              ...(parsedRuntime.effortLevel ? { effortLevel: parsedRuntime.effortLevel } : {}),
              permissionMode: safePermissionMode,
              forceExplicitPermissionMode: true,
              ...(resumeAgyId ? { resumeAgyConversationId: resumeAgyId } : {}),
              ...(resumeClaudeId ? { resumeClaudeSessionId: resumeClaudeId } : {}),
              ...(resumeCodexId ? { resumeCodexThreadId: resumeCodexId } : {}),
              ...(specialistId && runId
                ? {
                  specialistContext: {
                    isHrSpecialist: parsedRuntime.isHrSpecialist,
                    allowChildWorkers: parsedRuntime.allowChildWorkers,
                    specialistId,
                    runId,
                    permissionMode: safePermissionMode,
                    allowedMarketplaceItemIds: allowedItems,
                  },
                }
                : {}),
            }, reuse ? tracked => { reuse.wrapper = tracked; } : undefined);
            if (woken.type !== 'success') {
              return {
                ok: false,
                error: woken.type === 'error' ? woken.errorMessage : 'Unable to wake dormant specialist service session',
              };
            }
            if (woken.sessionId !== sessionId) {
              if (!reuse) stopSession(woken.sessionId);
              return { ok: false, error: 'Specialist resume identity mismatch.' };
            }
            if (isolated && !recordIsolatedLaunch(parsedRuntime, resumeDir)) {
              return { ok: false, error: 'Unable to confirm isolated specialist relaunch.' };
            }
          } else {
            const resumed = await resumeSession(sessionId, {
              ...(specialistId && runId
                ? {
                  specialistContext: {
                    specialistId,
                    runId,
                    permissionMode: safePermissionMode,
                    allowedMarketplaceItemIds: allowedItems,
                  },
                }
                : {}),
            });
            if (resumed.type !== 'success') {
              return {
                ok: false,
                error: resumed.type === 'error' ? resumed.errorMessage : 'Unable to wake dormant specialist session',
              };
            }
          }
        }
        const delivered = await deliverLocalPromptWithRetry(
          sessionId,
          prompt,
          req.title || '数字专员审批回执',
          '数字专员',
          parsedRuntime ? { token: parsedRuntime.token, encryptionKeyBase64: parsedRuntime.key } : undefined,
        );
        if (!delivered.ok) {
          return { ok: false, error: delivered.error };
        }
        deliveredReuse = !!reuse;
        return { ok: true, sessionId };
      } finally {
        if (runtimeFile) await fs.unlink(runtimeFile).catch(() => {});
        const reuseWrapper = reuse?.wrapper;
        if (!deliveredReuse && reuseWrapper?.childProcess && reuseWrapper.startedBy === 'daemon'
            && reuseWrapper.happySessionMetadataFromLocalWebhook?.specialist?.runId === runId
            && findLiveSession(sessionId) === reuseWrapper && !engineConcurrency.isBusy(reuseWrapper.pid)) {
          const child = reuseWrapper.childProcess;
          if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGTERM');
            for (let i = 0; i < 50 && isProcessAlive(reuseWrapper.pid); i++) {
              await new Promise(resolve => setTimeout(resolve, 100));
            }
          }
        }
      }
    };
    apiMachine.registerDeviceHandler('specialist-continue', params => continueSpecialist(params, false));
    const isolatedContinuations = new Set<string>();
    const reuseReceipts = specialistReuseReceipts();
    apiMachine.registerDeviceHandler('specialist-reuse-status', async params => {
      const { sessionId, runId } = params ?? {};
      if (!sessionId || isolatedContinuations.has(sessionId)) return { ok: false };
      return reuseReceipts.check(runId, sessionId, async pid => {
        // A registration timeout can leave a live child without a session ID.
        if ((pid && isProcessAlive(pid)) || findLiveSession(sessionId)) return false;
        const orphan = await findOrphanedSessionPid(findTrackedSessionById(sessionId), listSessionProcesses, sessionBoot(sessionId));
        return !orphan && !findLiveSession(sessionId) && !isolatedContinuations.has(sessionId);
      });
    });
    apiMachine.registerDeviceHandler('specialist-reuse', async params => {
      const id = typeof params?.sessionId === 'string' ? params.sessionId.trim() : '';
      if (!id || isolatedContinuations.has(id) || !/^sr_[a-z0-9]{10,32}$/.test(params?.reuseRunId)
          || !/^sr_[a-z0-9]{10,32}$/.test(params?.runId) || params.reuseRunId === params.runId) return { ok: false, error: 'Invalid or busy continuation.' };
      isolatedContinuations.add(id);
      const attempt: ReuseAttempt = {};
      try {
        const result = await continueSpecialist(params, Boolean(params.specialistRuntime?.project), attempt);
        reuseReceipts.record(params.runId, id, result.ok, attempt.wrapper?.pid ?? attempt.previousPid);
        return result;
      } finally { isolatedContinuations.delete(id); }
    });
    if (isolationAvailable) apiMachine.registerDeviceHandler('specialist-isolated-continue', async params => {
      const id = typeof params?.sessionId === 'string' ? params.sessionId.trim() : '';
      if (!id || isolatedContinuations.has(id)) return { ok: false, error: 'Missing or busy specialist session.' };
      isolatedContinuations.add(id);
      try { return await continueSpecialist(params, true); }
      finally { isolatedContinuations.delete(id); }
    });

    if (isolationAvailable) apiMachine.registerDeviceHandler('specialist-run-cleanup', async params => {
      const parsed = z.object({
        specialistId: z.string().regex(/^sp_[a-z0-9]{8,24}$/),
        runId: z.string().regex(/^sr_[a-z0-9]{10,32}$/),
      }).strict().safeParse(params);
      if (!parsed.success) return { ok: false, error: 'Invalid specialist run.' };
      // Match the server's terminal token flush window. Never stop the session from a cleanup RPC.
      const { specialistId, runId } = parsed.data;
      try { await cleanupQueue.enqueue(specialistId, runId); }
      catch { return { ok: false, error: 'Cannot persist specialist cleanup.' }; }
      return { ok: true };
    });

    apiMachine.registerDeviceHandler('specialist-stop', async (params: unknown) => {
      const req = (params && typeof params === 'object' ? params : {}) as { sessionId?: string };
      const sessionId = typeof req.sessionId === 'string' ? req.sessionId.trim() : '';
      if (!sessionId) return { ok: false, error: 'sessionId is required.' };
      const stopped = stopSession(sessionId);
      return { ok: true, stopped };
    });
    apiMachine.registerDeviceHandler('set-default-workspace-dir', async (params: unknown) => {
      const req = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;
      const targetPath = typeof req.path === 'string' ? req.path : '';
      const mode = req.mode === 'migrate' ? 'migrate' : req.mode === 'new' ? 'new' : null;
      if (!mode) {
        return { ok: false, error: '无效的修改模式，请选择「迁移」或「新建」' };
      }
      if (mode === 'migrate') {
        for (const [pid, tracked] of pidToTrackedSession.entries()) {
          if (!isProcessAlive(pid)) continue;
          const sessionPath = tracked.happySessionMetadataFromLocalWebhook?.path;
          // Fail closed when a live session hasn't reported its webhook metadata path yet.
          if (!sessionPath || isPathSameOrNested(currentDefaultWorkspaceDir, sessionPath)) {
            return {
              ok: false,
              error: '当前存储路径下仍有正在运行（或尚未就绪）的会话，请先结束相关会话后再整目录迁移，或选择「新建」直接切换到新目录。',
            };
          }
        }
      }
      const result = updateMachineDefaultWorkspaceDir({
        currentDir: currentDefaultWorkspaceDir,
        targetPath,
        mode,
        hostHomeDir: os.homedir(),
      });
      if (!result.ok) {
        return result;
      }
      currentDefaultWorkspaceDir = result.path;
      await updateSettings((s) => ({
        ...s,
        defaultWorkspaceDir: result.path,
      }));
      // Keep declared metadata synchronized so reconnects/heartbeats never
      // revert defaultWorkspaceDir to the startup path.
      declaredMachineMetadata = {
        ...declaredMachineMetadata,
        defaultWorkspaceDir: result.path,
      };
      apiMachine.declareMetadata(declaredMachineMetadata);
      await apiMachine.updateMachineMetadata((m) => ({
        ...m!,
        defaultWorkspaceDir: result.path,
      }));
      return result;
    });
    let concurrencyWriteChain: Promise<unknown> = Promise.resolve();
    apiMachine.registerDeviceHandler('set-concurrency-limits', async (params: unknown) => {
      const task = concurrencyWriteChain.catch(() => undefined).then(async () => {
        const req = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;
        const sharedAccount = typeof req.sharedAccount === 'number' ? req.sharedAccount : NaN;
        const owner = typeof req.owner === 'number' ? req.owner : NaN;
        const machineTotal = typeof req.machineTotal === 'number' ? req.machineTotal : NaN;
        const saved = writeConcurrencyLimits(configuration.lmcHomeDir, {
          sharedAccount,
          owner,
          machineTotal,
        });
        if (!saved.ok) {
          return saved;
        }
        const nextLimits = {
          sharedAccount: saved.limits.sharedAccount,
          owner: saved.limits.owner,
          machineTotal: saved.limits.machineTotal,
        };
        // Keep declared metadata synchronized so future reconnects never revert
        // to startup concurrencyLimits.
        declaredMachineMetadata = {
          ...declaredMachineMetadata,
          concurrencyLimits: nextLimits,
        };
        apiMachine.declareMetadata(declaredMachineMetadata);
        try {
          await apiMachine.updateMachineMetadata((m) => ({
            ...m!,
            concurrencyLimits: nextLimits,
          }));
        } catch (error) {
          logger.warn('[DAEMON RUN] Saved concurrency limits to disk, but live metadata publish failed (will sync on reconnect):', error);
        }
        notifyCapabilitiesChanged();
        return saved;
      });
      concurrencyWriteChain = task;
      return task;
    });
    apiMachine.registerDeviceHandler('account-quota', createAccountQuotaHandler(undefined, () => {
      const slots = readCliAccountSlots();
      if (hostConcurrencyBridge) {
        const agg = hostConcurrencyBridge.syncAndRead();
        return {
          counts: machineConcurrencyCounts(agg.engines, slots),
          hostKey: hostConcurrencyBridge.hostKey,
          externalHosts: agg.externalHosts,
        };
      }
      return {
        counts: machineConcurrencyCounts(getLocalEngineConcurrency(), slots),
        hostKey: computeHostKey(),
      };
    }));
    apiMachine.registerDeviceHandler('set-quota-slot', createSetQuotaSlotHandler(() => notifyCapabilitiesChanged()));
    apiMachine.registerDeviceHandler('device-metrics', createDeviceMetricsHandler());
    apiMachine.registerDeviceHandler('open-local-file', async (params: unknown) => {
      const req = (params && typeof params === 'object' ? params : {}) as {
        name?: unknown;
        contentBase64?: unknown;
        reveal?: unknown;
        targetDir?: unknown;
        mode?: unknown;
      };
      return saveAndOpenLocalFile(req, { downloadsDir: currentDefaultDownloadDir });
    });
    apiMachine.registerDeviceHandler('set-default-download-dir', async (params: unknown) => {
      const req = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;
      const result = await updateMachineDefaultDownloadDir({
        targetPath: req.path,
        hostHomeDir: os.homedir(),
      });
      if (!result.ok) {
        return result;
      }
      currentDefaultDownloadDir = result.path;
      await updateSettings((s) => ({
        ...s,
        defaultDownloadDir: result.path,
      }));
      await apiMachine.updateMachineMetadata((m) => ({
        ...m!,
        defaultDownloadDir: result.path,
      }));
      return result;
    });
    apiMachine.registerDeviceHandler('browse-directories', async (params: unknown) => {
      const req = (params && typeof params === 'object' ? params : {}) as {
        path?: unknown;
        includeHidden?: unknown;
      };
      return browseMachineDirectories(req, {
        hostHomeDir: os.homedir(),
        defaultDownloadDir: currentDefaultDownloadDir,
        defaultWorkspaceDir: currentDefaultWorkspaceDir,
      });
    });
    apiMachine.registerDeviceHandler('poe-balance', createPoeBalanceReader());
    apiMachine.registerDeviceHandler('probe-migration-source', async (params: unknown) => {
      const req = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;
      const sourcePath = typeof req.path === 'string' ? req.path.trim() : '';
      if (!sourcePath) return { exists: false, isGitRepo: false };
      return probeSourceWorkspace(sourcePath);
    });
    apiMachine.registerDeviceHandler('export-migration-session', async (params: unknown) => {
      const req = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;
      const flavor = req.flavor === 'claude' || req.flavor === 'codex' || req.flavor === 'agy' ? req.flavor : null;
      const nativeSessionId = typeof req.nativeSessionId === 'string' ? req.nativeSessionId.trim() : '';
      const sourcePath = typeof req.sourcePath === 'string' ? req.sourcePath.trim() : undefined;
      if (!flavor || !isSafeNativeSessionId(nativeSessionId)) {
        return { ok: false, reason: 'invalid_export_params' };
      }
      return exportNativeSessionBundle({
        flavor,
        nativeSessionId,
        sourceWorkspaceDir: sourcePath,
        serverUrl: configuration.serverUrl,
        authToken: credentials.token,
        lmcHomeDir: configuration.lmcHomeDir,
      });
    });
    apiMachine.registerDeviceHandler('release-session', async (params: unknown) => {
      const req = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;
      const sessionId = typeof req.sessionId === 'string' ? req.sessionId.trim() : '';
      if (!sessionId) return { ok: false, error: 'Missing sessionId' };
      const tracked = findTrackedSessionById(sessionId);
      let released = stopSession(sessionId);
      if (!released && tracked) {
        try {
          const orphanPid = await findOrphanedSessionPid(tracked, () => listSessionProcesses(), sessionBoot(sessionId));
          if (orphanPid) {
            try {
              if (process.platform !== 'win32') process.kill(-orphanPid, 'SIGTERM');
              else process.kill(orphanPid, 'SIGTERM');
              released = true;
            } catch {
              try { process.kill(orphanPid, 'SIGTERM'); released = true; } catch {}
            }
          }
        } catch {}
      }
      // Wait slightly longer than the 3s SIGKILL escalation timer so an unresponsive runner cannot re-insert itself on late exit.
      for (let i = 0; i < 30; i++) {
        if (!findLiveSession(sessionId)) break;
        await new Promise((r) => setTimeout(r, 125));
      }
      // Clear finished-session bookkeeping AFTER teardown so onChildExited cannot re-insert it.
      sessionIdToFinishedSession.delete(sessionId);
      forgetActiveSession(sessionId);
      return { ok: true, released };
    });
    apiMachine.registerDeviceHandler('adopt-session', async (params: unknown) => {
      try {
        const req = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;
        const sessionId = typeof req.sessionId === 'string' ? req.sessionId.trim() : '';
        const encryptionKey = typeof req.encryptionKey === 'string' ? req.encryptionKey.trim() : '';
        const encryptionVariant = req.encryptionVariant === 'legacy' || req.encryptionVariant === 'dataKey' ? req.encryptionVariant : null;
        const flavor = req.flavor === 'claude' || req.flavor === 'codex' || req.flavor === 'agy' ? req.flavor : null;
        if (!sessionId || !encryptionKey || !encryptionVariant || !flavor) {
          return { ok: false, error: 'Invalid session adoption payload' };
        }
        if (req.sharedDevice === true) {
          return { ok: false, error: '共享设备会话暂不支持跨机直接迁移' };
        }
        if (flavor === 'agy' && !findAgyBin()) {
          return { ok: false, error: '目标设备未安装 Antigravity CLI (agy)' };
        }
        const live = findLiveSession(sessionId);
        if (live) {
          return { ok: true, sessionId, alreadyRunning: true, resolvedPath: live.happySessionMetadataFromLocalWebhook?.path ?? '' };
        }

        const sourcePath = typeof req.sourcePath === 'string' ? req.sourcePath : '';
        const sourceHost = typeof req.sourceHost === 'string' && req.sourceHost.trim() ? req.sourceHost.trim() : 'previous machine';
        const sourceGitRemote = typeof req.sourceGitRemote === 'string' ? req.sourceGitRemote : undefined;
        const sourceGitBranch = typeof req.sourceGitBranch === 'string' ? req.sourceGitBranch : undefined;
        const sourceHeadSha = typeof req.sourceHeadSha === 'string' ? req.sourceHeadSha : undefined;
        const sourceDirtyFiles = Array.isArray(req.sourceDirtyFiles)
          ? req.sourceDirtyFiles.filter((v): v is string => typeof v === 'string').slice(0, 12)
          : undefined;
        const baseBriefing = typeof req.handoffBriefing === 'string' ? req.handoffBriefing : '';
        const fromFlavor = req.fromFlavor === 'claude' || req.fromFlavor === 'codex' || req.fromFlavor === 'agy' ? req.fromFlavor : flavor;
        const fromLabel = typeof req.fromLabel === 'string' && req.fromLabel.trim() ? req.fromLabel.trim() : sourceHost;

        // Collect all known local directories on this target machine for automatic workspace matching.
        const knownPaths = new Set<string>();
        try {
          const persisted = await readPersistedSessions();
          for (const item of Object.values(persisted)) {
            if (item?.metadata?.path) knownPaths.add(item.metadata.path);
          }
        } catch {}
        for (const item of pidToTrackedSession.values()) {
          if (item.happySessionMetadataFromLocalWebhook?.path) knownPaths.add(item.happySessionMetadataFromLocalWebhook.path);
        }

        const preferredOriginPath = typeof req.preferredOriginPath === 'string' ? req.preferredOriginPath.trim() : undefined;
        const resolved = await resolveAdoptedWorkspace({
          sessionId,
          sourcePath,
          preferredOriginPath,
          sourceGitRemote,
          sourceGitBranch,
          knownSessionPaths: [...knownPaths],
          homeDir: os.homedir(),
          lmcHomeDir: configuration.lmcHomeDir,
          allowGitClone: true,
        });

        // Attempt lossless same-engine native session import when source provided an encrypted bundle.
        let resumedNativeId: string | undefined;
        let nativeTransferNote: string | undefined;
        const rawBundle = req.nativeBundle;
        if (rawBundle && typeof rawBundle === 'object' && !Array.isArray(rawBundle)) {
          const b = rawBundle as Partial<NativeMigrationBundleDescriptor>;
          if (
            b.flavor === flavor
            && isSafeNativeSessionId(b.nativeSessionId)
            && typeof b.bundleId === 'string'
            && typeof b.bundleKeyBase64 === 'string'
            && typeof b.bundleIvBase64 === 'string'
            && typeof b.bundleAuthTagBase64 === 'string'
            && typeof b.bundleSha256 === 'string'
          ) {
            const imported = await importNativeSessionBundle({
              descriptor: b as NativeMigrationBundleDescriptor,
              targetWorkspaceDir: resolved.path,
              serverUrl: configuration.serverUrl,
              authToken: credentials.token,
              lmcHomeDir: configuration.lmcHomeDir,
            });
            if (imported.ok && imported.nativeSessionId) {
              resumedNativeId = imported.nativeSessionId;
              nativeTransferNote = '已无损恢复原生会话上下文';
            } else {
              logger.debug(`[ADOPT] Native session import failed (${imported.reason ?? 'unknown'}), falling back to compiled handoff`);
            }
          }
        }

        const nativeResumed = Boolean(resumedNativeId);
        let handoffFile: string | undefined;
        if (!nativeResumed) {
          const briefing = buildMigrationHandoffBriefing({
            baseBriefing,
            sourceHost,
            sourcePath,
            targetHost: os.hostname(),
            resolved,
            sourceGitBranch,
            sourceHeadSha,
            sourceDirtyFiles,
          });

          const tmpDir = join(configuration.lmcHomeDir, 'tmp');
          mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
          handoffFile = join(tmpDir, `adopt-handoff-${randomUUID()}.json`);
          writeFileSync(
            handoffFile,
            JSON.stringify({
              from: fromLabel,
              fromFlavor,
              source: 'compiled',
              briefing,
            }),
            { mode: 0o600 },
          );
        }

        const syntheticMetadata = {
          path: resolved.path,
          host: os.hostname(),
          homeDir: os.homedir(),
          happyHomeDir: configuration.lmcHomeDir,
          happyLibDir: projectPath(),
          happyToolsDir: join(projectPath(), 'tools', 'unpacked'),
          flavor,
          ...(nativeResumed && flavor === 'agy' ? { agyConversationId: resumedNativeId } : {}),
          ...(nativeResumed && flavor === 'claude' ? { claudeSessionId: resumedNativeId } : {}),
          ...(nativeResumed && flavor === 'codex' ? { codexThreadId: resumedNativeId } : {}),
        } as Metadata;
        const launch = buildResumeLaunch(
          { id: sessionId, active: true, metadata: syntheticMetadata },
          { startedBy: 'daemon', claudeStartingMode: 'remote', startFresh: !nativeResumed },
        );

        const model = typeof req.model === 'string' && req.model.trim() ? req.model.trim() : undefined;
        const effort = typeof req.effort === 'string' && req.effort.trim() ? req.effort.trim() : undefined;
        const permissionMode = typeof req.permissionMode === 'string' && req.permissionMode.trim() ? req.permissionMode.trim() : undefined;
        if (flavor === 'codex' && (model || effort)) assertCodexModelEffort(model, effort);
        if (effort) launch.args.push('--effort', effort);
        if (model) launch.args.push('--model', model);
        if (permissionMode && shouldForwardDaemonPermissionMode(flavor, permissionMode)) {
          launch.args.push('--permission-mode', permissionMode);
        }

        const seq = typeof req.seq === 'number' && Number.isFinite(req.seq) ? req.seq : 0;
        const metadataVersion = typeof req.metadataVersion === 'number' && Number.isFinite(req.metadataVersion) ? req.metadataVersion : -1;
        const agentStateVersion = typeof req.agentStateVersion === 'number' && Number.isFinite(req.agentStateVersion) ? req.agentStateVersion : -1;

        const spawnResult = await spawnTrackedLmcProcess({
          args: launch.args,
          cwd: resolved.path,
          env: buildSessionChildEnvironment(ambientEnvironment, {
            ...(nativeResumed ? { HAPPY_MIGRATION_NATIVE_RESUMED: '1' } : { HAPPY_REFRESH_ENGINE_SWITCH: '1' }),
            HAPPY_MIGRATION_TARGET: '1',
            ...(handoffFile ? { HAPPY_ADOPT_HANDOFF_FILE: handoffFile } : {}),
            HAPPY_RECONNECT_SESSION_ID: sessionId,
            HAPPY_RECONNECT_ENCRYPTION_KEY: encryptionKey,
            HAPPY_RECONNECT_ENCRYPTION_VARIANT: encryptionVariant,
            HAPPY_RECONNECT_SEQ: String(seq),
            HAPPY_RECONNECT_METADATA_VERSION: String(metadataVersion),
            HAPPY_RECONNECT_AGENT_STATE_VERSION: String(agentStateVersion),
          }),
        });

        if (spawnResult.type !== 'success') {
          if (handoffFile) {
            try { await fs.unlink(handoffFile); } catch {}
          }
          return {
            ok: false,
            error: spawnResult.type === 'error' ? spawnResult.errorMessage : '目标设备目录不可用',
          };
        }

        return {
          ok: true,
          sessionId,
          resolvedPath: resolved.path,
          syncStrategy: resolved.strategy,
          syncNote: nativeTransferNote ? `${resolved.note} · ${nativeTransferNote}` : resolved.note,
          nativeResumed,
        };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    });

    // Self-heal owner session tracking when an ancient (>14d) live wrapper was
    // previously evicted from sessions.json before upgrading to non-evicting persistence.
    // Strictly E2E-encrypted owner machine RPC; verifies key against real server metadata
    // and verifies hostPid is a genuine live LMC wrapper process on this machine.
    apiMachine.registerDeviceHandler('rehydrate-session-identity', async (params: any) => {
      try {
        const req = params && typeof params === 'object' ? params : {};
        const sessionId = typeof req.sessionId === 'string' ? req.sessionId.trim() : '';
        const encryptionKeyB64 = typeof req.encryptionKey === 'string' ? req.encryptionKey.trim() : '';
        const encryptionVariant: 'legacy' | 'dataKey' = req.encryptionVariant === 'legacy' ? 'legacy' : 'dataKey';
        if (!sessionId || !encryptionKeyB64) {
          return { ok: false, error: 'Missing sessionId or encryptionKey' };
        }
        const keyBytes = decodeBase64(encryptionKeyB64);
        if (keyBytes.length === 0) {
          return { ok: false, error: 'Invalid encryptionKey' };
        }
        const serverMetadata = await fetchServerSessionMetadata(sessionId, keyBytes, encryptionVariant);
        if (!serverMetadata) {
          return { ok: false, error: 'Unable to verify session metadata on server' };
        }
        if ((serverMetadata as any).sharedDevice) {
          return { ok: false, error: 'Shared device sessions cannot be rehydrated via owner RPC' };
        }
        if (serverMetadata.machineId && serverMetadata.machineId !== machineId) {
          return { ok: false, error: 'Session belongs to a different machine' };
        }
        const hostPid = serverMetadata.hostPid;
        if (!Number.isSafeInteger(hostPid) || !hostPid || hostPid <= 0) {
          return { ok: false, error: 'Session has no active hostPid' };
        }
        const encryption: SessionEncryptionData = {
          encryptionKey: keyBytes,
          encryptionVariant,
          seq: typeof req.seq === 'number' && Number.isFinite(req.seq) ? req.seq : 0,
          metadataVersion: typeof req.metadataVersion === 'number' && Number.isFinite(req.metadataVersion) ? req.metadataVersion : -1,
          agentStateVersion: typeof req.agentStateVersion === 'number' && Number.isFinite(req.agentStateVersion) ? req.agentStateVersion : -1,
        };
        const candidate: TrackedSession = {
          startedBy: 'persisted',
          happySessionId: sessionId,
          happySessionMetadataFromLocalWebhook: serverMetadata,
          encryption,
          pid: 0,
        };
        const verifiedPid = await findOrphanedSessionPid(candidate, () => listSessionProcesses());
        if (verifiedPid !== hostPid) {
          return { ok: false, error: 'Live session process could not be verified on this machine' };
        }
        assertSessionOwnerAvailable(sessionId, hostPid, pidToTrackedSession.values());
        persistSession(sessionId, {
          encryptionKey: encryptionKeyB64,
          encryptionVariant,
          seq: encryption.seq,
          metadataVersion: encryption.metadataVersion,
          agentStateVersion: encryption.agentStateVersion,
          metadata: serverMetadata,
          savedAt: Date.now(),
        });
        rememberActiveSession(sessionId, hostPid);
        sessionIdToFinishedSession.set(sessionId, candidate);
        adoptWrapper(candidate, hostPid);
        notifyCapabilitiesChanged();
        logger.debug(`[DAEMON RUN] Rehydrated live session identity for ${sessionId} (PID ${hostPid})`);
        return { ok: true, hostPid };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    });

    // Set RPC handlers
    apiMachine.setRPCHandlers({
      isSessionRunning: async id => { const tracked = findTrackedSessionById(id); return !!findLiveSession(id) || !!(tracked && await findOrphanedSessionPid(tracked, listSessionProcesses, sessionBoot(id))); },
      getTotalLiveSessions: () => pruneAndCountLiveSessions().totalLive + inFlightOwnerSpawns + getInFlightSharedSessionCount() + (hostConcurrencyBridge?.readOtherCentersTotalLive() ?? 0),
      spawnSession,
      resumeSession,
      stopSession,
      requestShutdown: () => requestShutdown('happy-app')
    });

    // Connect to server
    apiMachine.connect();

    // On an upgrade, adopt only verified live wrappers. Never seed recovery
    // from all historical sessions.json records (including closed sessions).
    try {
      const processes = await listSessionProcesses();
      for (const [id, tracked] of sessionIdToFinishedSession) {
        if (findLiveSession(id)) continue;
        let pid: number | undefined;
        try {
          pid = await findOrphanedSessionPid(tracked, async () => processes, sessionBoot(id));
        } catch (error) {
          logger.warn(`[DAEMON] Deferring adoption for ${id}`, error);
          continue;
        }
        if (!pid) continue;
        if (findLiveSession(id) || pidToTrackedSession.has(pid) || !isProcessAlive(pid)) continue;
        adoptWrapper(tracked, pid);
        rememberActiveSession(id, pid);
        touchPersistedSession(id);
      }
    } catch (error) { logger.warn('[DAEMON] Live session adoption deferred', error); }
    if (isolationAvailable) await cleanupQueue.restore()
      .catch(() => logger.warn('[DAEMON] Could not restore pending specialist cleanups'));
    const startupRecovery = new StartupSessionRecovery({
      journal: activeSessionJournal, machineId,
      stopping: () => shuttingDown,
      busy: id => refreshJobs.has(id),
      live: async id => !!(findLiveSession(id) || await findOrphanedSessionPid(findTrackedSessionById(id), () => listSessionProcesses(), sessionBoot(id))),
      metadata: async id => {
        const encryption = findTrackedSessionById(id)?.encryption;
        return encryption ? fetchServerSessionMetadata(id, encryption.encryptionKey, encryption.encryptionVariant) : null;
      },
      resume: async (id, metadata, options, canStart) => {
        const tracked = findTrackedSessionById(id);
        if (!tracked || shuttingDown) throw new Error('Session recovery unavailable');
        tracked.happySessionMetadataFromLocalWebhook = metadata;
        const result = await resumeSession(id, { ...options, bypassConcurrencyLimit: true }, canStart);
        if (result.type !== 'success') throw new Error(result.type === 'error' ? result.errorMessage : 'Saved directory unavailable');
        logger.debug(`[DAEMON] Automatically reconnected session ${id}`);
      },
      archiveEmpty: async (id) => {
        const encryption = findTrackedSessionById(id)?.encryption;
        if (!encryption) return false;
        return archiveEmptyServerSession(id, encryption.encryptionKey, encryption.encryptionVariant, credentials.token);
      },
      error: (id, error) => logger.warn(`[DAEMON] Automatic recovery deferred for ${id}`, error),
    });
    void startupRecovery.run();
    const stopResources = startMachineResources({
      publish: resources => apiMachine.updateDaemonState(state => ({ ...(state ?? { status: 'running' }), resources })),
      roots: () => getCurrentChildren().filter(s => s.happySessionId && s.pid > 0).map(s => ({ sessionId: s.happySessionId!, pid: s.pid })),
    });
    const stopAiTraffic = startAiTraffic({
      file: join(configuration.lmcHomeDir, 'ai-traffic.json'),
      publish: aiTraffic => apiMachine.updateDaemonState(state => ({ ...(state ?? { status: 'running' }), aiTraffic })),
      roots: () => getCurrentChildren()
        .filter(s => s.happySessionId && s.pid > 0)
        .map(s => ({
          sessionId: s.happySessionId!,
          pid: s.pid,
          flavor: s.happySessionMetadataFromLocalWebhook?.flavor ?? null,
        })),
      onSessionTraffic: async (batch) => {
        if (!batch.length) return;
        const res = await fetch(`${configuration.serverUrl}/v2/usage/ai-traffic`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${credentials.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            machineId,
            entries: batch.map(item => ({
              sessionId: item.sessionId,
              provider: item.provider,
              upBytes: item.up,
              downBytes: item.down,
              occurredAt: item.occurredAt,
            })),
          }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) {
          throw new Error(`ai-traffic upload failed: HTTP ${res.status}`);
        }
      },
    });
    const egressHealthController = startEgressHealth({
      lmcHomeDir: configuration.lmcHomeDir,
      engines: () => (['claude', 'codex', 'agy'] as const).filter((eng) => liveCliAvailability?.[eng] === true),
      // The probe loop falls back to every engine for an empty list.
      probeEndpoint: async opts => liveCliAvailability?.[opts.engine]
        ? defaultProbeEndpoint(opts)
        : { ok: false, latencyMs: 0, error: 'probe_unsupported' },
      publish: egressHealth => apiMachine.updateDaemonState(state => ({ ...(state ?? { status: 'running' }), egressHealth })),
      onSignal: event => {
        reportClusterHealthSignal({
          serverUrl: configuration.serverUrl,
          token: credentials.token,
          kind: event.kind,
          machineId,
          engine: event.engine,
          ...(event.scope ? { scope: event.scope } : {}),
        });
      },
    });
    setAgyEgressUnreachableProvider(() => egressHealthController.getLatest()?.engines.agy?.status === 'unreachable');
    const stopEgressHealth = () => {
      setAgyEgressUnreachableProvider(null);
      egressHealthController.stop();
    };
    hostConcurrencyBridge = createHostConcurrencyBridge({
      lmcHomeDir: configuration.lmcHomeDir,
      serverUrl: configuration.serverUrl,
      readLocal: () => ({
        counts: getLocalEngineConcurrency(),
        totalLive: pruneAndCountLiveSessions().totalLive + inFlightOwnerSpawns + getInFlightSharedSessionCount(),
      }),
      readSlots: () => readCliAccountSlots(),
      fetchCenterPoolPeers: () => fetchCenterPoolPeersHttp({
        serverUrl: configuration.serverUrl,
        token: credentials.token,
      }),
      publishClusterPools: clusterPools => apiMachine.updateDaemonState(state => ({ ...(state ?? { status: 'running' }), clusterPools })),
    });
    const stopHostConcurrency = () => hostConcurrencyBridge?.stop();
    const stopRoutineRunner = startDaemonRoutineRunner({
      token: credentials.token,
      getLiveSessionIds: () => getCurrentChildren().map(s => s.happySessionId).filter((id): id is string => Boolean(id)),
      resolveIsolatedWorker: async (routine) => {
        const persistedSessions = readPersistedSessions();
        return await resolveIsolatedRoutineWorker(routine, {
          isLive: (sid) => Boolean(findLiveSession(sid)?.pid),
          isSharedTracked: (sid) => Boolean(findLiveSession(sid)?.isSharedRuntime),
          getLocalMetadata: (sid) => (
            findLiveSession(sid)?.happySessionMetadataFromLocalWebhook
            ?? persistedSessions[sid]?.metadata
          ) as IsolatedWorkerMetaLike | undefined,
          fetchServerMetadata: async (sid) => (
            await fetchSessionMetadataFromServer(credentials.token, sid)
          ) as IsolatedWorkerMetaLike | null,
          defaultDirectory: currentDefaultWorkspaceDir,
          cliAvailability: liveCliAvailability,
          resumeWorker: async (sid) => {
            const woke = await resumeSession(sid, { allowFreshWhenUnstarted: true });
            return woke.type === 'success' && woke.sessionId
              ? { ok: true, sessionId: woke.sessionId }
              : { ok: false, error: woke.type === 'error' ? woke.errorMessage : undefined };
          },
          spawnWorker: async (req) => {
            // The routine resolver falls back to its preferred agent if all are unavailable.
            if (!liveCliAvailability?.[req.agent]) return { ok: false, error: 'Routine engine unavailable' };
            const spawned = await spawnSession({
              directory: req.directory,
              agent: req.agent,
              ...(req.modelMode ? { modelMode: req.modelMode } : {}),
              ...(req.effortLevel ? { effortLevel: req.effortLevel } : {}),
              permissionMode: req.permissionMode,
              hubSessionId: req.hubSessionId,
              title: req.title,
              approvedNewDirectoryCreation: false,
            });
            return spawned.type === 'success' && spawned.sessionId
              ? { ok: true, sessionId: spawned.sessionId }
              : { ok: false, error: spawned.type === 'error' ? spawned.errorMessage : 'Failed to spawn isolated routine worker' };
          },
        });
      },
    });
    const stopMissionLoop = startDaemonMissionLoop({
      token: credentials.token,
      machineId,
      daemonInstanceId: missionDaemonInstanceId,
      isEngineAvailable: (eng) => liveCliAvailability?.[eng] === true,
      hasLiveSession: (sid) => Boolean(findLiveSession(sid)?.pid),
      isSessionBusy: (sid) => {
        const live = findLiveSession(sid);
        return Boolean(live?.pid && engineConcurrency.isBusy(live.pid));
      },
      hasBusyChildWorkers: (hubSid) => {
        for (const tracked of pidToTrackedSession.values()) {
          const orch = tracked.happySessionMetadataFromLocalWebhook?.orchestration;
          if (
            orch?.role === 'worker'
            && orch.hub?.sessionId === hubSid
            && engineConcurrency.isBusy(tracked.pid)
          ) {
            return true;
          }
        }
        return false;
      },
      getLocalEngineConcurrency,
      resumeMissionSession: async (sessionId) => {
        const res = await resumeSession(sessionId, { allowFreshWhenUnstarted: true });
        if (res.type === 'success' && res.sessionId) {
          return { ok: true, sessionId: res.sessionId };
        }
        return {
          ok: false,
          error: res.type === 'error' ? res.errorMessage : `Unexpected resume result: ${res.type}`,
        };
      },
      spawnMissionSession: async (req) => {
        const res = await spawnSession({
          directory: req.directory,
          agent: req.agent,
          ...(req.model ? { modelMode: req.model } : {}),
          permissionMode: 'default',
          title: req.title,
          approvedNewDirectoryCreation: false,
          missionContext: req.missionContext,
        });
        if (res.type === 'success' && res.sessionId) {
          return { ok: true, sessionId: res.sessionId };
        }
        return {
          ok: false,
          error: res.type === 'error' ? res.errorMessage : `Unexpected spawn result: ${res.type}`,
        };
      },
    });
    const stopQuotaSnapshotPublisher = startQuotaSnapshotPublisher({
      token: credentials.token,
      machineId,
    });
    const machineCapabilitiesPublisher = startMachineCapabilitiesPublisher({
      token: credentials.token,
      machineId,
      getConcurrency: getLiveMachineConcurrency,
    });
    notifyCapabilitiesChanged = () => {
      hostConcurrencyBridge?.notifyChanged();
      machineCapabilitiesPublisher.schedulePublish();
    };
    const stopMarketplaceInventoryPublisher = startLocalMarketplaceInventoryPublisher({
      token: credentials.token,
      machineId,
      machineName: os.hostname(),
    });
    const stopIsolatedBrowserReaper = startIsolatedBrowserIdleReaper({
      lmcHomeDir: configuration.lmcHomeDir,
      getActiveAccountIds: () => getActiveSharedAccountIds((sid) => Boolean(findLiveSession(sid)?.pid)),
      cookieSyncAuth: daemonCookieSyncAuth,
    });
    try {
      const upgradedSshUsers = refreshExistingSharedUserSshWrappers({ lmcHomeDir: configuration.lmcHomeDir });
      if (upgradedSshUsers > 0) {
        logger.debug(`[DAEMON] Refreshed isolated SSH guard wrappers for ${upgradedSshUsers} existing shared user(s)`);
      }
    } catch (error) {
      logger.debug('[DAEMON] Failed to refresh existing shared user SSH wrappers:', error);
    }
    const runPreviewCdpReap = () => {
      void reapOrphanedPreviewCdpBrowsers()
        .then((killed) => {
          if (killed > 0) {
            logger.debug(`[DAEMON] Reaped ${killed} orphaned headless preview CDP browser process(es)`);
          }
        })
        .catch(() => {});
    };
    const previewCdpStartupTimer = setTimeout(runPreviewCdpReap, 15_000);
    previewCdpStartupTimer.unref?.();
    const previewCdpReapInterval = setInterval(runPreviewCdpReap, 10 * 60 * 1000);
    previewCdpReapInterval.unref?.();
    const stopPreviewCdpReaper = () => {
      clearTimeout(previewCdpStartupTimer);
      clearInterval(previewCdpReapInterval);
    };
    const stopSystemDiagnostics = startMachineSystemDiagnostics(fullDiskAccess => apiMachine.updateMachineMetadata(metadata => ({ ...metadata!, systemDiagnostics: { fullDiskAccess } })));
    const stopModelDiscovery = startModelDiscovery(async modelCatalogs => {
      await apiMachine.updateMachineMetadata(metadata => ({ ...metadata!, modelDiscovery: true, modelCatalogs }));
      void machineCapabilitiesPublisher.publishNow(modelCatalogs);
    }, () => getCurrentChildren()
      .filter(session => session.pid > 0 && session.happySessionMetadataFromLocalWebhook?.flavor === 'claude')
      .map(session => `${session.happySessionId ?? ''}:${session.pid}`));

    const stopClaudeCredentialSync = startClaudeCredentialSync({
      lmcHomeDir: configuration.lmcHomeDir,
      hostHomeDir: os.homedir(),
      hostClaudeConfigDir: canonicalHostClaudeConfigDir,
    });
    const stopEngineLogin = registerEngineLogin(apiMachine, {
      lmcHomeDir: configuration.lmcHomeDir,
      hostClaudeConfigDir: canonicalHostClaudeConfigDir,
      alive: async id => {
        const tracked = findTrackedSessionById(id);
        return !!(findLiveSession(id)?.pid || (tracked && await findOrphanedSessionPid(tracked, () => listSessionProcesses())));
      },
      ids: async () => {
        const processes = await listSessionProcesses();
        const all = new Map([...sessionIdToFinishedSession, ...Array.from(pidToTrackedSession.values()).filter(s => s.happySessionId).map(s => [s.happySessionId!, s] as const)]);
        const ids: string[] = [];
        for (const [id, tracked] of all) {
          if (findLiveSession(id)?.pid || await findOrphanedSessionPid(tracked, async () => processes)) ids.push(id);
        }
        return ids;
      },
      metadata: async id => {
        const encryption = findTrackedSessionById(id)?.encryption;
        return encryption ? fetchServerSessionMetadata(id, encryption.encryptionKey, encryption.encryptionVariant) : null;
      },
      call: async (id, method, params) => {
        const encryption = findTrackedSessionById(id)?.encryption;
        if (!encryption) throw new Error('offline');
        return apiMachine.callSession(id, encryption.encryptionKey, encryption.encryptionVariant, method, params);
      },
      defaultCwd: () => currentDefaultWorkspaceDir,
      isInstalled: (engine) => {
        if (engine === 'agy') return Boolean(findAgyBin());
        if (engine === 'claude') {
          try {
            return existsSync(claudeExecutable());
          } catch {
            return detectCLIAvailability().claude;
          }
        }
        const codexBin = codexExecutable();
        if (codexBin !== 'codex' && existsSync(codexBin)) return true;
        return detectCLIAvailability().codex;
      },
    });

    let agentHandoffScheduled = false;
    let handoffToSelectedAgent: (() => Promise<void>) | undefined;
    const scheduleAgentHandoff = () => {
      if (agentHandoffScheduled || shuttingDown) return;
      agentHandoffScheduled = true;
      setImmediate(() => {
        void (async () => {
          await upgradeManager.settled().catch(() => undefined);
          await handoffToSelectedAgent?.();
        })();
      });
    };

    let triggerReleaseRetention: (() => void) | undefined;
    const upgradeManager = new UpgradeManager(configuration.lmcHomeDir, {
      ready: () => runsSelectedAgent(),
      stage: stageRelease,
      activate: async release => {
        await activateRelease(release);
        triggerReleaseRetention?.();
        if (release.engine === 'agent' && !runsSelectedAgent()) {
          scheduleAgentHandoff();
        }
      },
      inspect: async () => ({}),
      // Only the Agent's own catalog can be read without cost or effect; an
      // engine upgrade would have to reach npm to answer this, so it offers no
      // answer and a job in flight keeps the slot.
      supersedes: async (engine, inProgress) => {
        if (engine !== 'agent') return false;
        try { return (await latestVersion('agent')) !== inProgress.version; }
        catch { return false; }
      },
      sessions: async engine => {
        const all = new Map([...sessionIdToFinishedSession, ...Array.from(pidToTrackedSession.values()).filter(s=>s.happySessionId).map(s=>[s.happySessionId!,s] as const)]);
        const jobs: {id:string;state:'pending'}[]=[];
        for(const [id,tracked] of all){
          if(engine!=='agent' && tracked.happySessionMetadataFromLocalWebhook?.flavor!==engine)continue;
          const live=findLiveSession(id)?.pid ?? await findOrphanedSessionPid(tracked,()=>listSessionProcesses());
          if(live)jobs.push({id,state:'pending'});
        }
        return jobs;
      },
      // Long enough that an ordinary turn ends first, short enough that a
      // session which never reports a boundary is asked again while anyone is
      // still watching the rollout. Re-asking is idempotent: the runner's own
      // refresh returns early when one is already pending.
      refresh: async (job,release) => {
        // Never poke live sessions from an outgoing Agent daemon right before it
        // deletes daemon.state.json to hand off: let the replacement daemon boot
        // first and coordinate session refreshes with its control server online.
        if(release.engine==='agent' && !runsSelectedAgent()){
          scheduleAgentHandoff();
          return {state:'pending',error:undefined};
        }
        const tracked=findTrackedSessionById(job.id);
        if(!tracked?.encryption)return {state:'blocked',error:'缺少会话恢复身份，未停止原进程'};
        const {encryptionKey,encryptionVariant}=tracked.encryption;
        const metadata=await fetchServerSessionMetadata(job.id,encryptionKey,encryptionVariant);
        if(!metadata)throw new Error('暂时无法读取会话状态，将重试');
        const actual=metadata.engineRuntime;
        const matched=release.engine==='agent'
          ? metadata.agentBuild === (release as any).sha256
          : (actual?.packageVersion ?? actual?.version)===release.version;
        const pid=metadata.hostPid ?? tracked.pid;
        let alive=false;
        if(typeof pid==='number'&&pid>0){try{process.kill(pid,0);alive=true;}catch{alive=false;}}
        const decision=decideRefresh(job,{sessionConfigState:metadata.sessionConfigState,sessionConfigError:metadata.sessionConfigError,sessionConfigUpdatedAt:metadata.sessionConfigUpdatedAt,matched,refreshSupported:refreshSupported(metadata)},alive,Date.now());
        if(decision.kind==='complete')return {state:'complete',error:undefined};
        if(decision.kind==='blocked')return {state:'blocked',error:decision.error};
        if(decision.kind==='waiting')return {state:'waiting',error:undefined};
        await apiMachine.callSession(job.id,encryptionKey,encryptionVariant,'configure-session',{refreshCli:true});
        return {state:'waiting',error:undefined,attempts:decision.attempts};
      },
    });
    apiMachine.registerDeviceHandler('runtime-status', async () => ({
      ...await upgradeManager.status(), selection:readRuntimeSelection(), agentVersion:packageJson.version, agentSwitching:!runsSelectedAgent(),
      engines:await Promise.all(['codex','claude'].map(async engine=>{
        try{return await runtimeVersion(engine as 'codex'|'claude',true);}catch{return {engine,error:'无法读取实际引擎版本'};}
      })),
    }));
    apiMachine.registerDeviceHandler('runtime-latest',async()=>Object.fromEntries(await Promise.all(['codex','claude','agent'].map(async engine=>{
      try{return [engine,await latestVersion(engine as 'codex'|'claude'|'agent')];}catch{return [engine,null];}
    }))));
    apiMachine.registerDeviceHandler('runtime-upgrade',async data=>upgradeManager.start(data?.engine));
    apiMachine.registerDeviceHandler('runtime-retry',async()=>upgradeManager.retry());
    apiMachine.registerDeviceHandler('runtime-rollback',async()=>{
      const job=(await upgradeManager.status()).job;
      if(job && ['installing','activating','refreshing'].includes(job.state))throw new Error('请等待当前升级交接结束后回退');
      return rollbackRelease();
    });
    const upgradeTimer=setInterval(()=>{void upgradeManager.tick().catch(error=>logger.warn('[UPGRADE] 状态协调失败',error));},5000);
    upgradeTimer.unref();
    if(runsSelectedAgent()){
      void upgradeManager.tick().catch(error=>logger.warn('[UPGRADE] 启动后状态协调失败',error));
    }
    // Follow engine releases without waiting for someone to press upgrade:
    // a new model is listed only once the engine serving it is installed.
    const autoUpgrade=()=>{void checkEngineUpgrades({
      selection:readRuntimeSelection,
      latest:engine=>latestVersion(engine),
      job:async()=>(await upgradeManager.status()).job,
      start:engine=>upgradeManager.start(engine),
      stateFile:join(configuration.lmcHomeDir,'auto-upgrade.json'),
      failed:(engine,stage,error)=>logger.warn(`[UPGRADE] 自动升级 ${engine} ${stage==='lookup'?'查询最新版本':'启动升级'}失败`,error),
    }).then(result=>{
      // Another upgrade is still handing sessions over: ask again shortly
      // instead of waiting out the long interval.
      if(result==='busy'){const retry=setTimeout(autoUpgrade,AUTO_UPGRADE.busyRetryMs);retry.unref();}
      else if(result)logger.debug(`[UPGRADE] 自动升级 ${result}`);
    }).catch(error=>logger.warn('[UPGRADE] 自动升级检查失败',error));};
    const autoUpgradeFirst=setTimeout(autoUpgrade,AUTO_UPGRADE.firstCheckMs);autoUpgradeFirst.unref();
    const autoUpgradeTimer=setInterval(autoUpgrade,AUTO_UPGRADE.intervalMs);autoUpgradeTimer.unref();

    const stopAgyCleanup = startAgyCleanup(message => logger.debug(message));
    const releaseRetention = startReleaseRetentionLoop({
      lmcHomeDir: configuration.lmcHomeDir,
      isUpgradeActive: async () => {
        const job = (await upgradeManager.status()).job;
        return Boolean(job && (job.state === 'installing' || job.state === 'activating'));
      },
      onReport: (trigger, report) => {
        if (report.removed.length > 0 || report.errors.length > 0) {
          logger.info(`[RETENTION] ${trigger} 清理完成: removed=${report.removed.length}, keptProtected=${report.keptProtected}, keptRecent=${report.keptRecent}, skippedLive=${report.skippedActiveProcess}, errors=${report.errors.length}`);
        } else if (report.skippedReason) {
          logger.debug(`[RETENTION] ${trigger} 已跳过: ${report.skippedReason}`);
        }
      },
      onError: (trigger, error) => logger.warn(`[RETENTION] ${trigger} 历史版本清理失败`, error),
    });
    triggerReleaseRetention = releaseRetention.triggerAfterUpgrade;

    let restartOnStaleVersionAndHeartbeat: ReturnType<typeof setInterval> | undefined;
    handoffToSelectedAgent = async () => {
      if (shuttingDown) return;
      shuttingDown = true;
      // TODO: We probably do not want to keep this in-process self-restart logic long-term.
      // A native service manager would make startup and upgrades much simpler: the CLI would
      // ask the OS to start the latest daemon instead of hand-rolling respawn/kill behavior here.
      logger.debug('[DAEMON RUN] Daemon bundle or selected Agent release changed, handing off to new daemon');

      if (restartOnStaleVersionAndHeartbeat) clearInterval(restartOnStaleVersionAndHeartbeat);
      clearInterval(upgradeTimer);
      clearTimeout(autoUpgradeFirst);
      clearInterval(autoUpgradeTimer);
      stopAgyCleanup();
      await releaseRetention.stop();

      // Release ownership BEFORE spawning the new daemon. Otherwise the spawned
      // `lmc daemon start` reads our still-present daemon.state.json, sees
      // isDaemonRunningCurrentlyInstalledLmcVersion() === true, and exits —
      // leaving nothing running once we also exit.
      stopModelDiscovery();
      stopSystemDiagnostics();
      stopResources();
      stopAiTraffic();
      stopEgressHealth();
      stopHostConcurrency();
      stopRoutineRunner();
      stopMissionLoop();
      stopQuotaSnapshotPublisher();
      machineCapabilitiesPublisher.stop();
      stopMarketplaceInventoryPublisher();
      daemonBrowserManager.dispose();
      stopIsolatedBrowserReaper();
      stopPreviewCdpReaper();
      stopEngineLogin();
      stopClaudeCredentialSync();
      apiMachine.shutdown();
      await stopControlServer();
      await cleanupDaemonState();
      await releaseDaemonLock(daemonLockHandle);
      await stopCaffeinate();

      // When launchd supervises us (--supervised), KeepAlive respawns the new
      // selected release directly; spawning an unsupervised `daemon start` races
      // launchd and causes a second takeover kill moments later.
      if (!startedBySupervisor) {
        try {
          spawnLmcCLI(['daemon', 'start'], {
            detached: true,
            stdio: 'ignore',
            env: ambientEnvironment,
          });
        } catch (error) {
          logger.debug('[DAEMON RUN] Failed to spawn new daemon, this is quite likely to happen during integration tests as we are cleaning out dist/ directory', error);
        }
      }

      process.exit(0);
    };

    // Every 60 seconds:
    // 1. Prune stale sessions
    // 2. Check if daemon needs update
    // 3. If outdated, restart with latest version
    // 4. Write heartbeat
    const heartbeatIntervalMs = parseInt(process.env.HAPPY_DAEMON_HEARTBEAT_INTERVAL || '60000');
    let heartbeatRunning = false
    restartOnStaleVersionAndHeartbeat = setInterval(async () => {
      if (heartbeatRunning) {
        return;
      }
      heartbeatRunning = true;

      await recoverLateRefreshJobs();
      await startupRecovery.run();

      if (process.env.DEBUG) {
        logger.debug(`[DAEMON RUN] Health check started at ${new Date().toLocaleString()}`);
      }

      // Prune stale sessions
      let prunedAnySession = false;
      for (const [pid, tracked] of pidToTrackedSession.entries()) {
        try {
          // Check if process is still alive (signal 0 doesn't kill, just checks)
          process.kill(pid, 0);
        } catch (error) {
          // Process is dead, remove from tracking
          logger.debug(`[DAEMON RUN] Removing stale session with PID ${pid} (process no longer exists)`);
          if (!shuttingDown && tracked.happySessionId) forgetActiveSession(tracked.happySessionId, pid);
          unregisterActiveSharedSession(tracked.happySessionId);
          pidToTrackedSession.delete(pid);
          prunedAnySession = true;
        }
      }
      if (prunedAnySession) notifyCapabilitiesChanged();

      // Check if daemon needs update by detecting whether `dist/index.mjs` was
      // replaced on disk since the daemon started (npm install rewrites the file).
      // Skip if we never captured an initial mtime (dev mode).
      let bundleReplaced = false;
      if (initialBundleMtimeMs > 0) {
        try {
          const currentMtimeMs = statSync(bundlePath).mtimeMs;
          bundleReplaced = currentMtimeMs !== initialBundleMtimeMs;
        } catch {
          // File temporarily missing (e.g. mid-install) — retry on next heartbeat.
        }
      }
      if (bundleReplaced || !runsSelectedAgent()) {
        await handoffToSelectedAgent();
        return;
      }

      // Before wrecklessly overriting the daemon state file, we should check if we are the ones who own it
      // Race condition is possible, but thats okay for the time being :D
      const daemonState = await readDaemonState();
      if (daemonState && daemonState.pid !== process.pid) {
        logger.debug('[DAEMON RUN] Somehow a different daemon was started without killing us. We should kill ourselves.')
        requestShutdown('exception', 'A different daemon was started without killing us. We should kill ourselves.')
      }

      // Heartbeat
      try {
        const updatedState = heartbeatDaemonState(fileState, {
          pid: process.pid,
          httpPort: controlPort,
          startedWithCliVersion: packageJson.version,
        }, new Date().toLocaleString());
        writeDaemonState(updatedState);
        if (process.env.DEBUG) {
          logger.debug(`[DAEMON RUN] Health check completed at ${updatedState.lastHeartbeat}`);
        }
      } catch (error) {
        logger.debug('[DAEMON RUN] Failed to write heartbeat', error);
      }

      heartbeatRunning = false;
    }, heartbeatIntervalMs); // Every 60 seconds in production

    // Setup signal handlers
    const cleanupAndShutdown = async (source: 'happy-app' | 'happy-cli' | 'os-signal' | 'exception', errorMessage?: string) => {
      cleanupQueue.stop();
      logger.debug(`[DAEMON RUN] Starting proper cleanup (source: ${source}, errorMessage: ${errorMessage})...`);

      // Clear health check interval
      if (restartOnStaleVersionAndHeartbeat) {
        clearInterval(restartOnStaleVersionAndHeartbeat);
        logger.debug('[DAEMON RUN] Health check interval cleared');
      }
      clearInterval(upgradeTimer);
      clearTimeout(autoUpgradeFirst);
      clearInterval(autoUpgradeTimer);
      stopAgyCleanup();
      await releaseRetention.stop();

      // Update daemon state before shutting down (bounded so an offline center never blocks local cleanup)
      await Promise.race([
        apiMachine.updateDaemonState((state: DaemonState | null) => ({
          ...state,
          status: 'shutting-down',
          shutdownRequestedAt: Date.now(),
          shutdownSource: source
        })).catch(() => {}),
        new Promise(resolve => setTimeout(resolve, 500)),
      ]);

      // Give time for metadata update to send
      await new Promise(resolve => setTimeout(resolve, 100));

      stopModelDiscovery();
      stopSystemDiagnostics();
      stopResources();
      stopAiTraffic();
      stopEgressHealth();
      stopHostConcurrency();
      stopRoutineRunner();
      stopMissionLoop();
      stopQuotaSnapshotPublisher();
      machineCapabilitiesPublisher.stop();
      stopMarketplaceInventoryPublisher();
      daemonBrowserManager.dispose();
      stopIsolatedBrowserReaper();
      stopPreviewCdpReaper();
      stopEngineLogin();
      stopClaudeCredentialSync();
      apiMachine.shutdown();
      await stopControlServer();
      await cleanupDaemonState();
      await stopCaffeinate();
      await releaseDaemonLock(daemonLockHandle);

      logger.debug('[DAEMON RUN] Cleanup completed, exiting process');
      process.exit(0);
    };

    logger.debug('[DAEMON RUN] Daemon started successfully, waiting for shutdown request');

    // Wait for shutdown request
    const shutdownRequest = await resolvesWhenShutdownRequested;
    await cleanupAndShutdown(shutdownRequest.source, shutdownRequest.errorMessage);
  } catch (error) {
    logger.debug('[DAEMON RUN][FATAL] Failed somewhere unexpectedly - exiting with code 1', error);
    process.exit(1);
  }
}
