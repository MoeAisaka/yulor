import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
    MISSION_ID_RE,
    scrubMissionDisplayText,
    type AutopilotMission,
    type MissionEngine,
    type MissionHookRule,
} from 'lmc-wire';
import type { PermissionMode } from '@/api/types';
import { configuration } from '@/configuration';
import { probeMissionLinuxSandboxTier } from '@/daemon/linuxSandbox';
import { logger } from '@/ui/logger';
import { findWorktreeSetupConfigPath, parseWorktreeSetupYaml } from '@/modules/workspace/worktreeSetup';
import { AutopilotRunner, isUncertainRemoteOutcomeError } from './autopilotRunner';
import { DeterministicHookRunner } from './deterministicHooks';
import { MissionApiClient, MissionApiError } from './missionApiClient';
import {
    classifyMissionAction,
    type MissionGateAction,
    type MissionGateController,
    type MissionGateResult,
} from './missionGate';
import type { MissionToolPort } from './missionTools';
import {
    detectModifiedTestFiles,
    MissionTrustLedger,
    resolveCanonicalRepoRoot,
} from './trustLedger';

const execFileAsync = promisify(execFile);
const MAX_YULOR_YAML_BYTES = 64 * 1024;
const LEASE_RENEW_INTERVAL_MS = 30_000;

export const MISSION_PROMPT_PREFIX = '[Yulor Autopilot Mission · ';

export function isMissionDispatchedPrompt(promptText: string | null | undefined): boolean {
    return typeof promptText === 'string' && promptText.trimStart().startsWith(MISSION_PROMPT_PREFIX);
}

/**
 * Deterministic daemon instance identity shared between `daemon/run.ts` (`missionLoop`)
 * and dynamic in-chat mission attachment so both share the exact same fencing lease without
 * epoch fights across restarts or mid-conversation Autopilot activation.
 */
export function deriveMissionDaemonInstanceId(
    machineId: string,
    lmcHomeDir: string = configuration.lmcHomeDir,
): string {
    return `dmn_${createHash('sha256').update(`${machineId}:${lmcHomeDir}`).digest('hex').slice(0, 20)}`;
}

export interface MissionBirthContext {
    missionId: string;
    daemonInstanceId: string;
    canonicalRepoRoot?: string;
}

/**
 * Reads daemon-injected Autopilot Mission birth context from process env.
 * External RPC callers cannot supply these keys because `SESSION_SCOPED_ENV_KEYS`
 * strips them during `sanitizeSessionEnvironment` before the daemon injects trusted values.
 */
export function readMissionBirthFromEnv(env: NodeJS.ProcessEnv = process.env): MissionBirthContext | null {
    if (env.LMC_MISSION_GATED !== '1') return null;
    const missionId = env.LMC_MISSION_ID?.trim() ?? '';
    const daemonInstanceId = env.LMC_MISSION_DAEMON_INSTANCE_ID?.trim() ?? '';
    if (!MISSION_ID_RE.test(missionId) || daemonInstanceId.length < 4) {
        return null;
    }
    const canonicalRepoRoot = env.LMC_MISSION_CANONICAL_REPO_ROOT?.trim() || undefined;
    return { missionId, daemonInstanceId, canonicalRepoRoot };
}

export interface LiveMissionRuntime {
    readonly missionId: string;
    readonly daemonInstanceId: string;
    readonly worktreeRoot: string;
    readonly canonicalRepoRoot: string;
    readonly runner: AutopilotRunner;
    readonly gateController: MissionGateController;
    readonly hookRunner: DeterministicHookRunner;
    readonly missionPort: MissionToolPort;
    /** Unified deterministic gate + preToolUse hook entry point shared by Claude, Codex, and Antigravity. */
    authorizeToolCall: (action: MissionGateAction) => Promise<MissionGateResult>;
    /** Called after a turn completes normally: seals executing grants, runs postEdit hooks, syncs budget/handoff. */
    onTurnCompleted: (input?: {
        lastAssistantText?: string;
        deltaTokens?: number;
        deltaActiveWallMs?: number;
        contextPct?: number;
    }) => Promise<{ handoffCreated: boolean }>;
    /** Called when a turn fails with an error: feeds 3-same-error circuit breaker and handles interrupted Red-Gate grants. */
    onTurnError: (errorText: string) => Promise<{ circuitBroken: boolean }>;
    /** True while the bound mission is actively running (not paused, completed, cancelled, or fenced). */
    isRunning: () => boolean;
    /** Stops background lease renewal timer cleanly on session exit. */
    dispose: () => void;
}

export interface AttachLiveMissionRuntimeOptions {
    missionId: string;
    daemonInstanceId: string;
    engine: MissionEngine;
    permissionMode: PermissionMode;
    machineId: string;
    sessionId: string;
    worktreeRoot: string;
    canonicalRepoRoot?: string;
    token: string;
    serverUrl?: string;
    isSharedAccount?: boolean;
    sandboxManagedByLmc?: boolean;
    /** Optional overrides for deterministic unit/integration testing. */
    apiClient?: MissionApiClient;
    storageRoot?: string;
    now?: () => number;
    listChangedFiles?: (worktreeRoot: string) => Promise<string[]>;
}

function loadRepoHooksFailClosed(worktreeRoot: string): {
    hooks: MissionHookRule[];
    parseErrors: string[];
} {
    const configPath = findWorktreeSetupConfigPath(worktreeRoot);
    if (!configPath) return { hooks: [], parseErrors: [] };
    try {
        const st = statSync(configPath);
        if (!st.isFile() || st.size > MAX_YULOR_YAML_BYTES) {
            return { hooks: [], parseErrors: ['yulor.yaml exceeds 64 KiB limit or is not a regular file'] };
        }
        const raw = readFileSync(configPath, 'utf8');
        const parsed = parseWorktreeSetupYaml(raw);
        return {
            hooks: parsed.hooks,
            parseErrors: parsed.hookParseErrors,
        };
    } catch (err) {
        return {
            hooks: [],
            parseErrors: [`Failed to read yulor.yaml: ${err instanceof Error ? err.message : String(err)}`],
        };
    }
}

async function defaultListChangedFiles(worktreeRoot: string): Promise<string[]> {
    try {
        const { stdout } = await execFileAsync(
            'git',
            ['-c', 'core.fsmonitor=false', '-c', 'protocol.ext.allow=never', 'status', '--porcelain', '-uall'],
            { cwd: worktreeRoot, timeout: 10_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
        );
        const files: string[] = [];
        for (const line of String(stdout ?? '').split(/\r?\n/)) {
            if (line.length < 4) continue;
            const rawPath = line.slice(3).trim();
            const arrowIdx = rawPath.indexOf(' -> ');
            const finalPath = (arrowIdx >= 0 ? rawPath.slice(arrowIdx + 4) : rawPath).replace(/^"(.*)"$/, '$1');
            if (finalPath) files.push(finalPath);
        }
        return files;
    } catch {
        return [];
    }
}

function buildTrustLedgerForSession(storageRoot: string, accountId: string, isSharedAccount: boolean): MissionTrustLedger {
    if (!isSharedAccount) {
        return new MissionTrustLedger(storageRoot);
    }
    // Shared accounts ALWAYS store their trust ledger inside host-owned lmcHomeDir, NEVER inside member root.
    const accountHash = createHash('sha256').update(accountId).digest('hex').slice(0, 24);
    return new MissionTrustLedger(join(storageRoot, 'shared-mission-trust', accountHash));
}

/**
 * Attaches the live Autopilot Mission runtime (`AutopilotRunner`, `MissionGateController`,
 * `DeterministicHookRunner`, `MissionToolPort`, and lease renewal) to a mission-gated session.
 *
 * Fail-closed: if `verifySelfCheck()`, control-plane fetch, or lease attachment fails, this
 * throws so the engine never executes Turn 1 unguarded.
 */
export async function attachLiveMissionRuntime(
    opts: AttachLiveMissionRuntimeOptions,
): Promise<LiveMissionRuntime> {
    const now = opts.now ?? Date.now;
    const worktreeRoot = resolve(opts.worktreeRoot);
    const canonicalRepoRoot = opts.canonicalRepoRoot
        ? resolve(opts.canonicalRepoRoot)
        : resolveCanonicalRepoRoot(worktreeRoot);
    const api = opts.apiClient ?? new MissionApiClient({
        token: opts.token,
        serverUrl: opts.serverUrl,
    });
    const controlPlane = api.createForMission(opts.missionId);
    const storageRoot = opts.storageRoot ?? configuration.lmcHomeDir;

    // 1. Fetch live mission state and team-managed lifecycle hooks fail-closed.
    const [initialMission, managedHooks] = await Promise.all([
        api.getMission(opts.missionId),
        api.listManagedHooks(),
    ]);
    const repoHooksLoaded = loadRepoHooksFailClosed(worktreeRoot);
    const trustLedger = buildTrustLedgerForSession(
        storageRoot,
        initialMission.accountId,
        opts.isSharedAccount === true,
    );
    const hookRunner = new DeterministicHookRunner({
        managedHooks,
        repoHooks: repoHooksLoaded.hooks,
        repoHookParseErrors: repoHooksLoaded.parseErrors,
        trustLedger,
        requireRepoTrust: true,
    });

    const isolationTier = probeMissionLinuxSandboxTier({ worktreeRoot });
    const runner = new AutopilotRunner({
        mission: initialMission,
        engine: opts.engine,
        permissionMode: opts.permissionMode,
        daemonInstanceId: opts.daemonInstanceId,
        machineId: opts.machineId,
        worktreeRoot,
        canonicalRepoRoot,
        sessionId: opts.sessionId,
        hostAttestedIsolationTier: isolationTier,
        sandboxManagedByLmc: opts.sandboxManagedByLmc,
        controlPlane,
        hookRunner,
        now,
    });

    // 2. Mandatory fail-closed 3-engine interception self-check before Turn 1.
    const selfCheck = runner.verifySelfCheck();
    if (!selfCheck.ok) {
        throw new Error(`Live mission self-check failed (${opts.engine}): ${selfCheck.reason}`);
    }

    // 3. Adopt daemon's active lease without bumping leaseEpoch when daemonInstanceId matches,
    //    or acquire a fresh lease if expired/absent.
    let currentMission: AutopilotMission = initialMission;
    // Permanent fence: terminal status (completed/cancelled) or another live daemon owns the lease.
    let permanentlyFenced = false;
    // Recoverable suspension: Red-Gate park, Web pause, waiting_quota/schedule, or transient 409.
    let temporarilySuspended = false;
    let turnCounter = 0;
    let activeExecutingGrantId: string | null = null;

    const classifyOwnership = (fresh: AutopilotMission): 'active' | 'suspended' | 'permanent' => {
        if (fresh.status === 'completed' || fresh.status === 'cancelled') {
            return 'permanent';
        }
        if (
            fresh.lease
            && fresh.lease.daemonInstanceId !== opts.daemonInstanceId
            && fresh.lease.expiresAtServerMs > now()
        ) {
            return 'permanent';
        }
        if (fresh.status !== 'running') {
            return 'suspended';
        }
        return 'active';
    };

    const refreshAndSyncLease = async (): Promise<AutopilotMission> => {
        const fresh = await api.getMission(opts.missionId);
        currentMission = fresh;
        const ownership = classifyOwnership(fresh);
        if (ownership === 'permanent') {
            permanentlyFenced = true;
            temporarilySuspended = false;
            return fresh;
        }
        if (ownership === 'suspended') {
            temporarilySuspended = true;
            runner.adoptLiveMission(fresh, now());
            return fresh;
        }
        // Mission is `running` and no other live daemon owns it: recover seamlessly!
        if (fresh.lease && fresh.lease.daemonInstanceId === opts.daemonInstanceId && fresh.lease.expiresAtServerMs > now() + 10_000) {
            const synced = await controlPlane.renewLease({
                daemonInstanceId: opts.daemonInstanceId,
                expectedEpoch: fresh.lease.leaseEpoch,
            });
            currentMission = synced.mission;
            runner.adoptLiveMission(synced.mission, synced.serverNowMs);
            temporarilySuspended = false;
            return currentMission;
        }
        // Same daemon recovering after lease expired (e.g. overnight sleep) -> re-acquire cleanly.
        currentMission = await runner.acquireLease();
        temporarilySuspended = currentMission.status !== 'running';
        return currentMission;
    };

    const ownLeaseActive = Boolean(
        initialMission.lease
        && initialMission.lease.daemonInstanceId === opts.daemonInstanceId
        && initialMission.lease.expiresAtServerMs > now() + 10_000,
    );
    if (ownLeaseActive) {
        // Renew without bumping epoch so serverNowMs offset is calibrated accurately on this process.
        currentMission = await runner.renewLease();
    } else {
        currentMission = await runner.acquireLease();
    }
    const initOwnership = classifyOwnership(currentMission);
    if (initOwnership === 'permanent') permanentlyFenced = true;
    else if (initOwnership === 'suspended') temporarilySuspended = true;

    // Background lease keepalive (unref'd so it never blocks graceful shutdown).
    const renewTimer = setInterval(() => {
        if (permanentlyFenced) return;
        const work = temporarilySuspended
            ? refreshAndSyncLease()
            : runner.renewLease().then((m) => {
                currentMission = m;
                const own = classifyOwnership(m);
                if (own === 'permanent') permanentlyFenced = true;
                else if (own === 'suspended') temporarilySuspended = true;
                else temporarilySuspended = false;
                return m;
            });
        void work.catch((err) => {
            if (err instanceof MissionApiError && err.status === 409) {
                if (err.code === 'mission_terminal' || err.code === 'lease_held') {
                    permanentlyFenced = true;
                } else {
                    temporarilySuspended = true;
                }
                logger.debug(`[MissionRuntime] Lease state updated for ${opts.missionId}: ${err.code ?? err.message}`);
            } else {
                logger.debug(`[MissionRuntime] Lease renew failed for ${opts.missionId}:`, err);
            }
        });
    }, LEASE_RENEW_INTERVAL_MS);
    renewTimer.unref?.();

    const gateController = runner.getGateController();

    const authorizeToolCall = async (action: MissionGateAction): Promise<MissionGateResult> => {
        const scopedAction: MissionGateAction = {
            ...action,
            cwd: action.cwd ?? worktreeRoot,
            worktreeRoot,
        };
        if (permanentlyFenced) {
            return {
                allowed: false,
                tier: 'red',
                parked: false,
                reason: 'Mission lease permanently fenced or mission already terminal',
            };
        }

        // If previously suspended (e.g. Red-Gate park, Web pause, human yield, quota wait),
        // probe server live so approved grants and Web resumes take effect immediately on the same session!
        let refreshedInThisCall = false;
        if (temporarilySuspended) {
            try {
                const fresh = await refreshAndSyncLease();
                refreshedInThisCall = true;
                if (permanentlyFenced || temporarilySuspended || fresh.status !== 'running') {
                    return {
                        allowed: false,
                        tier: classifyMissionAction(scopedAction),
                        parked: false,
                        reason: `Mission status is ${fresh.status}; action refused until resumed`,
                    };
                }
            } catch (err) {
                return {
                    allowed: false,
                    tier: classifyMissionAction(scopedAction),
                    parked: false,
                    reason: `Failed to recover mission state: ${err instanceof Error ? err.message : String(err)}`,
                };
            }
        }

        const turnId = `live_turn_${++turnCounter}`;
        // 1. Run deterministic preToolUse hook before gate decision.
        const preHook = await hookRunner.runEvent({
            event: 'preToolUse',
            turnId,
            worktreeRoot,
            canonicalRepoRoot,
            cwd: scopedAction.cwd,
            missionId: opts.missionId,
            accountId: currentMission.accountId,
            toolName: scopedAction.toolName,
        });
        if (preHook.decision === 'deny') {
            if (preHook.circuitBroken && currentMission.lease) {
                await controlPlane.transitionStatus({
                    daemonInstanceId: opts.daemonInstanceId,
                    expectedEpoch: currentMission.lease.leaseEpoch,
                    nextStatus: 'blocked',
                    blockedReason: 'Blocking preToolUse hook hit 3-strike circuit breaker',
                    summary: 'Circuit broken by blocking preToolUse hook',
                }).catch(() => {});
                temporarilySuspended = true;
            }
            return {
                allowed: false,
                tier: 'red',
                parked: false,
                reason: preHook.trustFailureReason || 'Denied by deterministic preToolUse hook',
            };
        }

        // 2. For Yellow/Red actions, refresh server mission state first (unless already refreshed above)
        //    to catch Web pause/cancel and newly-approved single-use Red-Gate grants immediately.
        const preliminaryTier = classifyMissionAction(scopedAction);
        let explicitGrant = currentMission.pendingApproval ?? undefined;
        if (preliminaryTier !== 'green' && !refreshedInThisCall) {
            try {
                const fresh = await refreshAndSyncLease();
                if (permanentlyFenced || temporarilySuspended || fresh.status !== 'running') {
                    return {
                        allowed: false,
                        tier: preliminaryTier,
                        parked: false,
                        reason: `Mission status is ${fresh.status}; action refused`,
                    };
                }
                explicitGrant = currentMission.pendingApproval ?? undefined;
            } catch (err) {
                return {
                    allowed: false,
                    tier: preliminaryTier,
                    parked: false,
                    reason: `Failed to verify live mission state: ${err instanceof Error ? err.message : String(err)}`,
                };
            }
        }

        // 3. Deterministic MissionGateController authorization (Green / Yellow / Red Reject-and-Park).
        const decision = await gateController.authorize(scopedAction, explicitGrant);
        currentMission = runner.getMission();
        if (decision.allowed && decision.approvalId) {
            activeExecutingGrantId = decision.approvalId;
        }
        if (!decision.allowed && decision.parked) {
            // Recoverable suspension: clears automatically once human approves on Web!
            temporarilySuspended = true;
        }
        return decision;
    };

    const sealPendingGrantIfAny = async (): Promise<void> => {
        if (!activeExecutingGrantId) return;
        const grantId = activeExecutingGrantId;
        activeExecutingGrantId = null;
        await gateController.complete(grantId).catch((err) => {
            logger.debug(`[MissionRuntime] Failed to seal executing grant ${grantId}:`, err);
        });
        currentMission = runner.getMission();
    };

    const listChanged = opts.listChangedFiles ?? defaultListChangedFiles;

    const onTurnCompleted: LiveMissionRuntime['onTurnCompleted'] = async (input = {}) => {
        await sealPendingGrantIfAny();
        if (permanentlyFenced) return { handoffCreated: false };
        const changedFiles = await listChanged(worktreeRoot);
        if (changedFiles.length > 0 && !temporarilySuspended) {
            const turnId = `post_edit_${++turnCounter}`;
            await hookRunner.runEvent({
                event: 'postEdit',
                turnId,
                worktreeRoot,
                canonicalRepoRoot,
                cwd: worktreeRoot,
                missionId: opts.missionId,
                accountId: currentMission.accountId,
                changedPaths: changedFiles,
            }).catch((err) => {
                logger.debug('[MissionRuntime] postEdit hook failed:', err);
            });
            const modifiedTests = detectModifiedTestFiles(worktreeRoot).modifiedTestFiles;
            if (modifiedTests.length > 0 && currentMission.lease) {
                await controlPlane.syncProgress({
                    daemonInstanceId: opts.daemonInstanceId,
                    expectedEpoch: currentMission.lease.leaseEpoch,
                    modifiedTestFiles: modifiedTests,
                    journalEntry: {
                        kind: 'test_files_modified',
                        summary: `Detected ${modifiedTests.length} modified test file(s); cross-model review flagged`,
                        sessionId: opts.sessionId,
                    },
                }).catch(() => {});
            }
        }
        try {
            const outcome = await runner.recordTurnOutcome({
                deltaTokens: input.deltaTokens ?? 0,
                deltaActiveWallMs: input.deltaActiveWallMs ?? 0,
                lastOutput: input.lastAssistantText
                    ? scrubMissionDisplayText(input.lastAssistantText, 1800)
                    : undefined,
                contextPct: input.contextPct,
                ...(typeof input.contextPct === 'number' && input.contextPct >= 75
                    ? {
                        handoffDetails: {
                            fromSessionId: opts.sessionId,
                            summary: scrubMissionDisplayText(
                                input.lastAssistantText || `Context reached ${Math.round(input.contextPct)}%; rotating session`,
                                1800,
                            ),
                            completedItems: [],
                            remainingItems: ['Continue mission from latest checkpoint and diff in worktree'],
                            modifiedFiles: changedFiles.slice(0, 100),
                        },
                    }
                    : {}),
            });
            currentMission = outcome.mission;
            return { handoffCreated: outcome.handoffCreated };
        } catch (err) {
            if (err instanceof MissionApiError && err.status === 409) {
                if (err.code === 'mission_terminal' || err.code === 'lease_held') permanentlyFenced = true;
                else temporarilySuspended = true;
            }
            logger.debug('[MissionRuntime] recordTurnOutcome failed:', err);
            return { handoffCreated: false };
        }
    };

    const onTurnError: LiveMissionRuntime['onTurnError'] = async (errorText) => {
        if (activeExecutingGrantId) {
            const grantId = activeExecutingGrantId;
            activeExecutingGrantId = null;
            if (isUncertainRemoteOutcomeError(errorText) && currentMission.lease) {
                await controlPlane.transitionStatus({
                    daemonInstanceId: opts.daemonInstanceId,
                    expectedEpoch: currentMission.lease.leaseEpoch,
                    nextStatus: 'paused',
                    pauseReason: 'unknown_remote_outcome',
                    summary: scrubMissionDisplayText(`Turn interrupted during executing grant ${grantId}: ${errorText}`, 500),
                }).catch(() => {});
                temporarilySuspended = true;
                return { circuitBroken: false };
            }
            await gateController.complete(grantId).catch(() => {});
        }
        if (permanentlyFenced || temporarilySuspended) return { circuitBroken: false };
        try {
            const res = await runner.recordTurnError(errorText);
            currentMission = res.mission;
            if (res.circuitBroken) temporarilySuspended = true;
            return { circuitBroken: res.circuitBroken };
        } catch {
            return { circuitBroken: false };
        }
    };

    const missionPort: MissionToolPort = {
        getMissionId: () => opts.missionId,
        updateProgress: async ({ missionId, summary, completedItems, remainingItems, checkpointId }) => {
            if (missionId !== opts.missionId) {
                return { ok: false, code: 'mission_mismatch', error: 'Mission ID does not match bound session.' };
            }
            if (permanentlyFenced || !currentMission.lease) {
                return { ok: false, code: 'lease_fenced', error: 'Mission lease is no longer active on this session.' };
            }
            try {
                const detail = [
                    summary,
                    completedItems?.length ? `Done: ${completedItems.join('; ')}` : '',
                    remainingItems?.length ? `Next: ${remainingItems.join('; ')}` : '',
                ].filter(Boolean).join(' | ');
                currentMission = await controlPlane.syncProgress({
                    daemonInstanceId: opts.daemonInstanceId,
                    expectedEpoch: currentMission.lease.leaseEpoch,
                    sessionId: opts.sessionId,
                    ...(checkpointId ? { lastCheckpointId: checkpointId } : {}),
                    lastOutput: scrubMissionDisplayText(detail, 2000),
                    journalEntry: {
                        kind: 'progress_update',
                        summary: scrubMissionDisplayText(summary, 500),
                        sessionId: opts.sessionId,
                        ...(checkpointId ? { checkpointId } : {}),
                    },
                });
                return { ok: true, message: 'Mission progress synced.' };
            } catch (err) {
                return {
                    ok: false,
                    code: err instanceof MissionApiError ? err.code : 'sync_failed',
                    error: err instanceof Error ? err.message : String(err),
                };
            }
        },
        requestCompletion: async ({ missionId, summary, verificationEvidence }) => {
            if (missionId !== opts.missionId) {
                return { ok: false, code: 'mission_mismatch', completed: false, error: 'Mission ID does not match bound session.' };
            }
            if (permanentlyFenced || !currentMission.lease) {
                return { ok: false, code: 'lease_fenced', completed: false, error: 'Mission lease is no longer active on this session.' };
            }
            await sealPendingGrantIfAny();
            const changedFiles = await listChanged(worktreeRoot);
            const modifiedTests = detectModifiedTestFiles(worktreeRoot).modifiedTestFiles;
            if (modifiedTests.length > 0 && currentMission.lease) {
                await controlPlane.syncProgress({
                    daemonInstanceId: opts.daemonInstanceId,
                    expectedEpoch: currentMission.lease.leaseEpoch,
                    modifiedTestFiles: modifiedTests,
                }).catch(() => {});
            }
            try {
                const combinedSummary = scrubMissionDisplayText(
                    `${summary}\nVerification:\n${verificationEvidence}`,
                    2000,
                );
                const completion = await runner.requestCompletion(combinedSummary, {
                    turnId: `stop_${++turnCounter}`,
                    changedPaths: changedFiles,
                });
                currentMission = completion.mission;
                if (completion.completed) {
                    permanentlyFenced = true;
                    return {
                        ok: true,
                        completed: true,
                        message: 'Deterministic onStop hooks passed and mission is now completed.',
                    };
                }
                return {
                    ok: true,
                    completed: false,
                    code: 'on_stop_rejected',
                    message: completion.reason || 'Deterministic onStop hook rejected mission completion.',
                };
            } catch (err) {
                return {
                    ok: false,
                    completed: false,
                    code: err instanceof MissionApiError ? err.code : 'completion_failed',
                    error: err instanceof Error ? err.message : String(err),
                };
            }
        },
    };

    return {
        missionId: opts.missionId,
        daemonInstanceId: opts.daemonInstanceId,
        worktreeRoot,
        canonicalRepoRoot,
        runner,
        gateController,
        hookRunner,
        missionPort,
        authorizeToolCall,
        onTurnCompleted,
        onTurnError,
        isRunning: () => !permanentlyFenced && !temporarilySuspended && currentMission.status === 'running',
        dispose: () => {
            clearInterval(renewTimer);
        },
    };
}

export interface DynamicSessionMissionController {
    /** Unified MCP tool port supporting `propose_autopilot`, `update_mission_progress`, and `request_mission_completion`. */
    readonly missionPort: MissionToolPort;
    /** Called before each turn begins. Lazily attaches deterministic mission runtime ONLY for mission-dispatched turns. */
    onTurnStart: (promptText: string, turnOpts?: { permissionMode?: PermissionMode; missionDispatch?: boolean }) => Promise<void>;
    /** True strictly while the currently executing turn is an autonomous mission turn. */
    isMissionGateActiveForCurrentTurn: () => boolean;
    /** Deterministic gate evaluator for active mission turns (awaits any in-flight attachment, fails closed on error). */
    authorizeToolCall: (action: MissionGateAction) => Promise<MissionGateResult>;
    /** Forwards turn completion metrics/hooks strictly when the completed turn was an autonomous mission turn. */
    onTurnCompleted: LiveMissionRuntime['onTurnCompleted'];
    /** Forwards turn errors strictly when the failed turn was an autonomous mission turn. */
    onTurnError: LiveMissionRuntime['onTurnError'];
    /** Returns the currently attached live mission runtime if active, else null. */
    getAttachedRuntime: () => LiveMissionRuntime | null;
    /** Disposes any attached runtime timers cleanly on session exit. */
    dispose: () => void;
}

export interface DynamicSessionMissionOptions {
    engine: MissionEngine;
    machineId: string;
    sessionId: string;
    getWorktreeRoot: () => string;
    getModel?: () => string | undefined;
    /** Returns the actual engine permissionMode enforced on the active turn (used by fail-closed self-check). */
    getPermissionMode?: () => PermissionMode;
    getToken: () => string;
    /** Optional callback invoked when `propose_autopilot` creates/updates a draft (e.g. nudges shared session loop). */
    onDraftProposed?: () => void;
    serverUrl?: string;
    isSharedAccount?: boolean;
    sandboxManagedByLmc?: boolean;
    daemonInstanceId?: string;
    storageRoot?: string;
    apiClient?: MissionApiClient;
    now?: () => number;
    listChangedFiles?: (worktreeRoot: string) => Promise<string[]>;
}

/**
 * Dormant-by-default controller for ordinary live Hub conversations (`workspaceMode: 'current_session'`).
 * - Zero network requests or background timers on normal chats that never use Autopilot.
 * - Enables in-chat `propose_autopilot` (strictly `draft`-only) from any non-bot Hub conversation.
 * - When the user enables Autopilot and the daemon dispatches an autonomous turn into this live session,
 *   lazily attaches `LiveMissionRuntime` with the matching `daemonInstanceId`, enforcing full deterministic
 *   Red-Gate + lifecycle hooks for the mission turn and cleanly returning to interactive mode on human turns or pause/stop.
 */
export function createDynamicSessionMissionController(
    opts: DynamicSessionMissionOptions,
): DynamicSessionMissionController {
    const storageRoot = opts.storageRoot ?? configuration.lmcHomeDir;
    const daemonInstanceId = opts.daemonInstanceId ?? deriveMissionDaemonInstanceId(opts.machineId, storageRoot);
    const getApi = (): MissionApiClient => opts.apiClient ?? new MissionApiClient({
        token: opts.getToken(),
        serverUrl: opts.serverUrl,
    });

    let attached: LiveMissionRuntime | null = null;
    let attachInFlight: Promise<LiveMissionRuntime | null> | null = null;
    let currentTurnIsMission = false;
    let lastAttachError: string | null = null;

    const detach = () => {
        if (attached) {
            attached.dispose();
            attached = null;
        }
    };

    const ensureAttached = async (turnPermissionMode?: PermissionMode): Promise<LiveMissionRuntime | null> => {
        if (attachInFlight) return attachInFlight;
        const effectivePermissionMode: PermissionMode = turnPermissionMode ?? opts.getPermissionMode?.() ?? 'default';
        const work = (async (): Promise<LiveMissionRuntime | null> => {
            lastAttachError = null;
            const api = getApi();
            const mission = await api.getSessionMission(opts.sessionId);
            if (!mission || !mission.startedViaWebAt || mission.status !== 'running') {
                detach();
                return null;
            }
            if (attached && attached.missionId === mission.id) {
                // Re-verify interception self-check if engine permission mode drifted (e.g. Claude native non-default).
                const recheck = attached.runner.verifySelfCheck();
                if (opts.engine === 'claude' && effectivePermissionMode !== 'default') {
                    detach();
                    throw new Error(`Claude mission must run in default permissionMode (got ${effectivePermissionMode})`);
                }
                if (!recheck.ok) {
                    detach();
                    throw new Error(`Live mission self-check failed (${opts.engine}): ${recheck.reason}`);
                }
                return attached;
            }
            detach();
            // For `current_session` missions, ALWAYS anchor to the live session's real workspace directory
            // rather than trusting client-supplied `mission.worktreePath` / `repoPath`.
            const isCurrentSession = mission.workspaceMode === 'current_session';
            const worktreeRoot = isCurrentSession
                ? resolve(opts.getWorktreeRoot())
                : resolve(mission.worktreePath || opts.getWorktreeRoot());
            const canonicalRepoRoot = isCurrentSession
                ? resolveCanonicalRepoRoot(worktreeRoot)
                : (mission.repoPath ? resolveCanonicalRepoRoot(mission.repoPath) : undefined);
            attached = await attachLiveMissionRuntime({
                missionId: mission.id,
                daemonInstanceId,
                engine: opts.engine,
                permissionMode: effectivePermissionMode,
                machineId: opts.machineId,
                sessionId: opts.sessionId,
                worktreeRoot,
                canonicalRepoRoot,
                token: opts.getToken(),
                serverUrl: opts.serverUrl,
                isSharedAccount: opts.isSharedAccount,
                sandboxManagedByLmc: opts.sandboxManagedByLmc,
                apiClient: api,
                storageRoot,
                now: opts.now,
                listChangedFiles: opts.listChangedFiles,
            });
            return attached;
        })().catch((err) => {
            lastAttachError = err instanceof Error ? err.message : String(err);
            logger.debug(`[MissionRuntime] Dynamic session attachment failed for ${opts.sessionId}: ${lastAttachError}`);
            return null;
        }).finally(() => {
            if (attachInFlight === work) attachInFlight = null;
        });
        attachInFlight = work;
        return work;
    };

    const onTurnStart = async (
        promptText: string,
        turnOpts?: { permissionMode?: PermissionMode; missionDispatch?: boolean },
    ): Promise<void> => {
        if (turnOpts?.missionDispatch === true || isMissionDispatchedPrompt(promptText)) {
            currentTurnIsMission = true;
            await ensureAttached(turnOpts?.permissionMode);
            return;
        }
        currentTurnIsMission = false;
        lastAttachError = null;
        // If previously attached to a mission, check asynchronously whether it ended/paused so no timer lingers.
        if (attached) {
            void getApi().getSessionMission(opts.sessionId).then((m) => {
                if (!m || m.status !== 'running') {
                    if (!currentTurnIsMission) detach();
                }
            }).catch(() => {});
        }
    };

    const authorizeToolCall = async (action: MissionGateAction): Promise<MissionGateResult> => {
        if (attachInFlight) {
            await attachInFlight;
        }
        if (!attached) {
            return {
                allowed: false,
                tier: 'red',
                parked: false,
                reason: lastAttachError
                    ? `In-chat Autopilot runtime failed to attach (${lastAttachError}); refusing action fail-closed.`
                    : 'In-chat Autopilot runtime is not attached for this mission turn; refusing action fail-closed.',
            };
        }
        return attached.authorizeToolCall(action);
    };

    const missionPort: MissionToolPort = {
        getMissionId: () => attached?.missionId ?? null,
        updateProgress: async (input) => {
            const rt = attached ?? await ensureAttached();
            if (!rt) {
                return {
                    ok: false,
                    code: 'not_mission_session',
                    error: 'No active running Autopilot Mission is bound to this conversation.',
                };
            }
            return rt.missionPort.updateProgress({ ...input, missionId: rt.missionId });
        },
        requestCompletion: async (input) => {
            const rt = attached ?? await ensureAttached();
            if (!rt) {
                return {
                    ok: false,
                    completed: false,
                    code: 'not_mission_session',
                    error: 'No active running Autopilot Mission is bound to this conversation.',
                };
            }
            const res = await rt.missionPort.requestCompletion({ ...input, missionId: rt.missionId });
            if (res.completed) {
                currentTurnIsMission = false;
                detach();
            }
            return res;
        },
        proposeAutopilot: async (input) => {
            try {
                const worktreePath = resolve(opts.getWorktreeRoot());
                const model = opts.getModel?.();
                const mission = await getApi().proposeSessionDraft({
                    title: input.title,
                    goal: input.goal,
                    ...(input.agentName !== undefined ? { agentName: input.agentName } : {}),
                    ...(input.agentRole !== undefined ? { agentRole: input.agentRole } : {}),
                    ...(input.agentIcon !== undefined ? { agentIcon: input.agentIcon } : {}),
                    autonomyLevel: input.autonomyLevel ?? 'balanced',
                    engine: opts.engine,
                    ...(model ? { model } : {}),
                    machineId: opts.machineId,
                    sessionId: opts.sessionId,
                    worktreePath,
                    repoPath: worktreePath,
                    ...(input.maxTurns || input.maxActiveWallMinutes ? {
                        budget: {
                            ...(input.maxTurns ? { maxTurns: input.maxTurns } : {}),
                            ...(input.maxActiveWallMinutes ? { maxActiveWallMinutes: input.maxActiveWallMinutes } : {}),
                        },
                    } : {}),
                    ...(typeof input.requireCrossModelReview === 'boolean'
                        ? { requireCrossModelReview: input.requireCrossModelReview }
                        : {}),
                });
                opts.onDraftProposed?.();
                return {
                    ok: true,
                    missionId: mission.id,
                    status: mission.status,
                    message: 'In-chat Autopilot proposal card created (draft). Briefly summarize the plan and wait for the user to click "Start Autopilot" in Web.',
                };
            } catch (err) {
                return {
                    ok: false,
                    code: err instanceof MissionApiError ? err.code : 'proposal_failed',
                    error: err instanceof Error ? err.message : String(err),
                };
            }
        },
    };

    return {
        missionPort,
        onTurnStart,
        isMissionGateActiveForCurrentTurn: () => currentTurnIsMission,
        authorizeToolCall,
        onTurnCompleted: async (input) => {
            if (!currentTurnIsMission) return { handoffCreated: false };
            if (attachInFlight) await attachInFlight;
            if (!attached) return { handoffCreated: false };
            return attached.onTurnCompleted(input);
        },
        onTurnError: async (errorText) => {
            if (!currentTurnIsMission) return { circuitBroken: false };
            if (attachInFlight) await attachInFlight;
            if (!attached) return { circuitBroken: false };
            return attached.onTurnError(errorText);
        },
        getAttachedRuntime: () => attached,
        dispose: () => {
            currentTurnIsMission = false;
            detach();
        },
    };
}
