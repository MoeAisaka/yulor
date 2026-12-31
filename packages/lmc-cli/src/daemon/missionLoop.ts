import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    scrubMissionDisplayText,
    type AccountQuotaSnapshot,
    type AutopilotMission,
    type MissionIsolationTier,
} from 'lmc-wire';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { dispatchPromptToLocalSession } from '@/modules/yulor/routines';
import { createWorkspaceCheckpoint } from '@/modules/workspace/checkpointTools';
import { createManagedWorktree } from '@/modules/workspace/worktreeTools';
import { AutopilotRunner } from '@/modules/missions/autopilotRunner';
import { deriveMissionDaemonInstanceId, MISSION_PROMPT_PREFIX } from '@/modules/missions/liveMissionRuntime';
import { MissionApiClient, MissionApiError } from '@/modules/missions/missionApiClient';
import { evaluateMissionQuotaGate } from '@/modules/missions/quotaGate';
import { resolveCanonicalRepoRoot } from '@/modules/missions/trustLedger';
import { hasAccountQuotaSource, readDashboardQuota } from './accountQuota';
import type { EngineConcurrency } from './engineConcurrency';
import { probeMissionLinuxSandboxTier } from './linuxSandbox';

export const DEFAULT_MISSION_LOOP_INTERVAL_MS = 15_000;
export const MAX_IDLE_MISSION_LOOP_INTERVAL_MS = 60_000;
export const DEFAULT_MISSION_LEASE_RENEW_THRESHOLD_MS = 45_000;
export const MIN_MISSION_DISPATCH_COOLDOWN_MS = 12_000;
export const HUMAN_INTERACTION_GRACE_MS = 45_000;
export const MAX_CONSECUTIVE_ZERO_PROGRESS_DISPATCHES = 4;
export const MAX_CONSECUTIVE_RESUME_FAILURES = 3;
const DISPATCH_BUSY_GRACE_WINDOW_MS = 90_000;

export interface MissionSpawnRequest {
    directory: string;
    agent: AutopilotMission['engine'];
    model?: string;
    title: string;
    missionContext: {
        missionId: string;
        daemonInstanceId: string;
        canonicalRepoRoot?: string;
    };
}

export interface MissionLoopState {
    nextEligibleLocalMs: Map<string, number>;
    lastDispatchedAtMs: Map<string, number>;
    lastDispatchedSessionId: Map<string, string>;
    pacingWaitUntilMs: Map<string, { forDispatchAtMs: number; readyAtMs: number; awaitingDelegates?: boolean }>;
    consecutiveTurns: Map<string, number>;
    consecutiveNoResetChecks: Map<string, number>;
    leaseRenewedAtMs: Map<string, number>;
    baselineAttempted: Set<string>;
    dispatchedAwaitingBusy: Map<string, number>;
    missionOwnedBusy: Set<string>;
    wasBusyOutsideMission: Set<string>;
    lastHumanActivityEndedAtMs: Map<string, number>;
    lastObservedUsedTurns: Map<string, number>;
    lastProgressCheckedDispatchAtMs: Map<string, number>;
    consecutiveZeroProgressDispatches: Map<string, number>;
    consecutiveResumeFailures: Map<string, number>;
}

export function createMissionLoopState(): MissionLoopState {
    return {
        nextEligibleLocalMs: new Map(),
        lastDispatchedAtMs: new Map(),
        lastDispatchedSessionId: new Map(),
        pacingWaitUntilMs: new Map(),
        consecutiveTurns: new Map(),
        consecutiveNoResetChecks: new Map(),
        leaseRenewedAtMs: new Map(),
        baselineAttempted: new Set(),
        dispatchedAwaitingBusy: new Map(),
        missionOwnedBusy: new Set(),
        wasBusyOutsideMission: new Set(),
        lastHumanActivityEndedAtMs: new Map(),
        lastObservedUsedTurns: new Map(),
        lastProgressCheckedDispatchAtMs: new Map(),
        consecutiveZeroProgressDispatches: new Map(),
        consecutiveResumeFailures: new Map(),
    };
}

export interface MissionLoopDeps {
    api: Pick<MissionApiClient, 'listMissions' | 'wakeMission' | 'createForMission'>;
    machineId: string;
    daemonInstanceId: string;
    storageRoot?: string;
    /** True when executing inside a shared-host member session (disables host-credential control_plane_git). */
    sharedRestricted?: boolean;
    now?: () => number;
    rng?: () => number;
    isEngineAvailable?: (engine: AutopilotMission['engine']) => boolean;
    hasLiveSession: (sessionId: string) => boolean;
    isSessionBusy: (sessionId: string) => boolean;
    /** Optional Hub-awareness check: returns true if this Hub session currently has busy child Workers on this host. */
    hasBusyChildWorkers?: (sessionId: string) => boolean;
    getLocalEngineConcurrency: () => EngineConcurrency;
    getQuotaSnapshot?: () => Promise<AccountQuotaSnapshot | null>;
    probeIsolationTier?: (worktreeRoot?: string) => MissionIsolationTier;
    ensureWorktree?: (mission: AutopilotMission) => Promise<{
        worktreePath: string;
        branch?: string;
        canonicalRepoRoot: string;
    }>;
    ensureBaselineCheckpoint?: (mission: AutopilotMission, worktreePath: string) => Promise<string | undefined>;
    /** Optional in-place session resume for `workspaceMode === 'current_session'` after host/daemon restarts. */
    resumeMissionSession?: (sessionId: string) => Promise<{ ok: true; sessionId: string } | { ok: false; error: string }>;
    spawnMissionSession: (req: MissionSpawnRequest) => Promise<{ ok: true; sessionId: string } | { ok: false; error: string }>;
    dispatchToSession: (sessionId: string, prompt: string, title: string) => Promise<{ delivered: boolean; error?: string }>;
    state?: MissionLoopState;
}

export interface MissionTickSummary {
    scanned: number;
    woken: number;
    leasesRenewed: number;
    controlPlaneGitExecuted: number;
    sessionsSpawned: number;
    promptsDispatched: number;
    deferred: number;
    errors: number;
}

function isFencingOrLockConflict(err: unknown): boolean {
    if (err instanceof MissionApiError) {
        return err.status === 409 && (
            err.code === 'lease_stale'
            || err.code === 'lease_held'
            || err.code === 'mission_state_locked'
            || err.code === 'wake_too_early'
            || err.code === 'mission_not_waiting'
            || err.code === 'mission_not_running'
            || err.code === 'concurrency_limit'
        );
    }
    return false;
}

function isActionableMission(mission: AutopilotMission, machineId: string): boolean {
    if (mission.machineId && mission.machineId !== machineId) return false;
    if (!mission.startedViaWebAt || mission.status === 'draft') return false;
    if (mission.status === 'running' || mission.status === 'waiting_schedule' || mission.status === 'waiting_quota') {
        return true;
    }
    if (
        mission.status === 'paused'
        && mission.pauseReason === 'awaiting_host_reconnect'
        && mission.pendingApproval?.grantState === 'approved'
    ) {
        return true;
    }
    return false;
}

/** Builds a concise, secret-scrubbed autonomous execution prompt for the bound session. */
export function buildMissionPrompt(mission: AutopilotMission, isInitialTurn: boolean): string {
    const isCurrentSession = mission.workspaceMode === 'current_session';
    const lines: string[] = [];
    lines.push(`${MISSION_PROMPT_PREFIX}${mission.id}]`);
    lines.push(`Title: ${scrubMissionDisplayText(mission.title, 160)}`);
    if (isInitialTurn) {
        lines.push(`Goal: ${scrubMissionDisplayText(mission.goal, 2000)}`);
    } else {
        lines.push(`Continue advancing the mission goal: ${scrubMissionDisplayText(mission.goal, 800)}`);
    }
    if (mission.worktreePath) {
        lines.push(
            isCurrentSession
                ? `Workspace: ${mission.worktreePath}${mission.branch ? ` (branch: ${mission.branch})` : ''}`
                : `Isolated worktree: ${mission.worktreePath}${mission.branch ? ` (branch: ${mission.branch})` : ''}`,
        );
    }
    const latestHandoff = mission.handoffSnapshots.length > 0
        ? mission.handoffSnapshots[mission.handoffSnapshots.length - 1]
        : null;
    if (latestHandoff) {
        lines.push(`Latest handoff summary (${latestHandoff.contextPct ?? '?'}% context): ${latestHandoff.summary}`);
        if (latestHandoff.completedItems.length > 0) {
            lines.push(`Completed so far: ${latestHandoff.completedItems.slice(0, 10).join('; ')}`);
        }
        if (latestHandoff.remainingItems.length > 0) {
            lines.push(`Remaining items: ${latestHandoff.remainingItems.slice(0, 10).join('; ')}`);
        }
    }
    if (mission.pendingApproval?.grantState === 'approved' && mission.pendingApproval.executionMode === 'tool_grant') {
        lines.push(
            `Approved Red-Gate tool grant ready (${mission.pendingApproval.approvalId}): ${mission.pendingApproval.toolName} (${mission.pendingApproval.displaySummary}). Re-issue this exact tool call now to execute it.`,
        );
    }
    if (mission.modifiedTestFiles.length > 0) {
        lines.push(
            `Reminder: ${mission.modifiedTestFiles.length} test file(s) were edited; verify thoroughly and keep tests honest.`,
        );
    }
    lines.push(
        isCurrentSession
            ? 'Operating rules: You are running in In-Chat Autopilot mode inside the user\'s live Hub conversation. Advance the goal using your normal tools and Workers (`spawn_worker` / `assign_task`) when helpful. Use `update_mission_progress` after milestones and call `request_mission_completion` once all acceptance criteria are verified with fresh evidence. If a Red-Gate action parks for Web approval, stop cleanly and wait for inline confirmation.'
            : 'Operating rules: Stay strictly inside this worktree. Use `update_mission_progress` after milestones. When all acceptance criteria are verified with fresh evidence, call `request_mission_completion`. If a Red-Gate action is parked for Web approval, stop cleanly and wait.',
    );
    return lines.join('\n');
}

async function defaultEnsureWorktree(mission: AutopilotMission): Promise<{
    worktreePath: string;
    branch?: string;
    canonicalRepoRoot: string;
}> {
    if (mission.workspaceMode === 'current_session') {
        const currentDir = mission.worktreePath || mission.repoPath;
        if (currentDir && existsSync(currentDir)) {
            const resolvedDir = resolve(currentDir);
            return {
                worktreePath: resolvedDir,
                branch: mission.branch,
                canonicalRepoRoot: resolveCanonicalRepoRoot(resolvedDir),
            };
        }
        throw new Error('In-chat Autopilot mission requires an existing session workspace directory on this host');
    }
    if (mission.worktreePath && existsSync(mission.worktreePath)) {
        const canonical = mission.repoPath && existsSync(mission.repoPath)
            ? resolveCanonicalRepoRoot(mission.repoPath)
            : resolveCanonicalRepoRoot(mission.worktreePath);
        return { worktreePath: resolve(mission.worktreePath), branch: mission.branch, canonicalRepoRoot: canonical };
    }
    if (mission.repoPath && existsSync(mission.repoPath)) {
        const canonical = resolveCanonicalRepoRoot(mission.repoPath);
        // Never run untrusted `scripts.setup` during unattended mission boot before trust verification.
        const created = await createManagedWorktree({
            repoDir: mission.repoPath,
            name: `mission-${mission.id}`,
            branch: mission.branch || `lmc/mission/${mission.id}`,
            skipSetup: true,
        });
        return {
            worktreePath: created.worktreePath,
            branch: created.branch,
            canonicalRepoRoot: canonical,
        };
    }
    throw new Error('Mission requires an existing repoPath or worktreePath on this host');
}

async function defaultEnsureBaselineCheckpoint(
    mission: AutopilotMission,
    worktreePath: string,
    storageRoot: string,
): Promise<string | undefined> {
    if (mission.baselineCheckpointId) return mission.baselineCheckpointId;
    const res = await createWorkspaceCheckpoint(
        storageRoot,
        mission.sessionId || `mission-${mission.id}`,
        worktreePath,
        {
            label: `Mission baseline (${mission.id})`,
            reason: 'mission_baseline',
            pinnedBaseline: true,
            missionId: mission.id,
        },
    );
    return res.ok ? res.checkpoint.id : undefined;
}

/**
 * Single non-blocking evaluation pass for the host daemon Autopilot Mission controller.
 * - Never starts `draft` missions (strict Web-start invariant).
 * - Acquires/renews server-clock fencing leases under one stable `daemonInstanceId`.
 * - Wakes `waiting_schedule` / `waiting_quota` missions respecting `+10%` quota hysteresis and `nextRunAt`.
 * - Recovers `paused(awaiting_host_reconnect)` missions holding an approved grant on host reconnect.
 * - Executes approved `control_plane_git` actions directly without exposing host credentials to the agent.
 * - Enforces budget, 3-engine quota gate, and pool-wide anti-automation pacing before spawning/poking sessions.
 */
export async function runMissionLoopTick(deps: MissionLoopDeps): Promise<MissionTickSummary> {
    const now = deps.now ?? Date.now;
    const nowMs = now();
    const state = deps.state ?? createMissionLoopState();
    const storageRoot = deps.storageRoot ?? configuration.lmcHomeDir;
    const summary: MissionTickSummary = {
        scanned: 0,
        woken: 0,
        leasesRenewed: 0,
        controlPlaneGitExecuted: 0,
        sessionsSpawned: 0,
        promptsDispatched: 0,
        deferred: 0,
        errors: 0,
    };

    const allMissions = await deps.api.listMissions();
    const candidates = allMissions.filter((m) => isActionableMission(m, deps.machineId));
    summary.scanned = candidates.length;
    if (candidates.length === 0) return summary;

    // Clean stale state entries for missions no longer actionable.
    const activeIds = new Set(candidates.map((m) => m.id));
    for (const id of new Set([
        ...state.nextEligibleLocalMs.keys(),
        ...state.consecutiveTurns.keys(),
        ...state.pacingWaitUntilMs.keys(),
        ...state.baselineAttempted,
        ...state.dispatchedAwaitingBusy.keys(),
        ...state.missionOwnedBusy,
        ...state.wasBusyOutsideMission,
        ...state.lastHumanActivityEndedAtMs.keys(),
        ...state.lastObservedUsedTurns.keys(),
        ...state.lastProgressCheckedDispatchAtMs.keys(),
        ...state.consecutiveZeroProgressDispatches.keys(),
        ...state.consecutiveResumeFailures.keys(),
    ])) {
        if (!activeIds.has(id)) {
            state.nextEligibleLocalMs.delete(id);
            state.lastDispatchedAtMs.delete(id);
            state.lastDispatchedSessionId.delete(id);
            state.pacingWaitUntilMs.delete(id);
            state.consecutiveTurns.delete(id);
            state.consecutiveNoResetChecks.delete(id);
            state.leaseRenewedAtMs.delete(id);
            state.baselineAttempted.delete(id);
            state.dispatchedAwaitingBusy.delete(id);
            state.missionOwnedBusy.delete(id);
            state.wasBusyOutsideMission.delete(id);
            state.lastHumanActivityEndedAtMs.delete(id);
            state.lastObservedUsedTurns.delete(id);
            state.lastProgressCheckedDispatchAtMs.delete(id);
            state.consecutiveZeroProgressDispatches.delete(id);
            state.consecutiveResumeFailures.delete(id);
        }
    }

    const quotaSnapshotPromise = deps.getQuotaSnapshot
        ? deps.getQuotaSnapshot().catch(() => null)
        : Promise.resolve(null);

    for (const rawMission of candidates) {
        let mission = rawMission;
        try {
            if (deps.isEngineAvailable && !deps.isEngineAvailable(mission.engine)) {
                summary.deferred += 1;
                continue;
            }

            // Never fight another live host/daemon holding an unexpired fencing lease.
            if (
                mission.lease
                && mission.lease.daemonInstanceId !== deps.daemonInstanceId
                && mission.lease.expiresAtServerMs > nowMs
            ) {
                summary.deferred += 1;
                continue;
            }

            // 1. Handle wait states (`waiting_schedule` / `waiting_quota`) before lease acquisition.
            if (mission.status === 'waiting_schedule' || mission.status === 'waiting_quota') {
                const nextRunAt = mission.schedule?.nextRunAt ?? 0;
                if (nextRunAt > 0 && nowMs < nextRunAt) {
                    summary.deferred += 1;
                    continue;
                }
                if (mission.status === 'waiting_quota') {
                    const snapshot = await quotaSnapshotPromise;
                    const noResetCount = state.consecutiveNoResetChecks.get(mission.id) ?? 0;
                    const qd = evaluateMissionQuotaGate({
                        engine: mission.engine,
                        model: mission.model,
                        snapshot,
                        localMachineId: deps.machineId,
                        stickySubscriptionFingerprint: mission.stickySubscriptionFingerprint,
                        effectiveReserveFloorPct: mission.pacing.quotaReserveFloorPct,
                        pacing: mission.pacing,
                        wasWaitingQuota: true,
                        consecutiveNoResetChecks: noResetCount,
                        allowBudgetOnlyFallbackWhenQuotaUnavailable: mission.pacing.allowBudgetOnlyFallbackWhenQuotaUnavailable,
                        nowMs,
                        rng: deps.rng,
                    });
                    if (qd.decision !== 'allow') {
                        if (qd.resetsAt === null) {
                            state.consecutiveNoResetChecks.set(mission.id, noResetCount + 1);
                        }
                        summary.deferred += 1;
                        continue;
                    }
                    state.consecutiveNoResetChecks.set(mission.id, 0);
                }
                mission = await deps.api.wakeMission(mission.id);
                summary.woken += 1;
            }

            // 2. Acquire or renew server-clock fencing lease BEFORE provisioning any new worktree
            //    so a daemon that loses a lease race (409 lease_held) never leaves an orphan worktree.
            const probePath = (mission.worktreePath && existsSync(mission.worktreePath))
                ? mission.worktreePath
                : (mission.repoPath && existsSync(mission.repoPath) ? mission.repoPath : undefined);
            const isolationTier = (deps.probeIsolationTier ?? ((wt?: string) => probeMissionLinuxSandboxTier({ worktreeRoot: wt })))(
                probePath,
            );
            const controlPlane = deps.api.createForMission(mission.id);
            const leaseRunner = new AutopilotRunner({
                mission,
                engine: mission.engine,
                permissionMode: 'default',
                daemonInstanceId: deps.daemonInstanceId,
                machineId: deps.machineId,
                worktreeRoot: probePath ?? process.cwd(),
                sessionId: mission.sessionId,
                hostAttestedIsolationTier: isolationTier,
                controlPlane,
                now,
                rng: deps.rng,
            });

            const ownActiveLease = Boolean(
                mission.lease
                && mission.lease.daemonInstanceId === deps.daemonInstanceId
                && mission.lease.expiresAtServerMs > nowMs + 10_000,
            );
            if (!ownActiveLease) {
                mission = await leaseRunner.acquireLease();
                state.leaseRenewedAtMs.set(mission.id, nowMs);
            } else {
                const lastRenewed = state.leaseRenewedAtMs.get(mission.id) ?? 0;
                const remainingMs = (mission.lease?.expiresAtServerMs ?? 0) - nowMs;
                if (remainingMs <= DEFAULT_MISSION_LEASE_RENEW_THRESHOLD_MS || nowMs - lastRenewed >= 30_000) {
                    mission = await leaseRunner.renewLease();
                    state.leaseRenewedAtMs.set(mission.id, nowMs);
                    summary.leasesRenewed += 1;
                }
            }

            if (mission.status !== 'running') {
                summary.deferred += 1;
                continue;
            }

            // 3. Ensure worktree & canonical repo root exist on this host (only AFTER lease won).
            const worktreeInfo = await (deps.ensureWorktree
                ? deps.ensureWorktree(mission)
                : defaultEnsureWorktree(mission));
            const worktreeIsolationTier = (deps.probeIsolationTier ?? ((wt?: string) => probeMissionLinuxSandboxTier({ worktreeRoot: wt })))(
                worktreeInfo.worktreePath,
            );

            const runner = new AutopilotRunner({
                mission,
                engine: mission.engine,
                permissionMode: 'default',
                daemonInstanceId: deps.daemonInstanceId,
                machineId: deps.machineId,
                worktreeRoot: worktreeInfo.worktreePath,
                canonicalRepoRoot: worktreeInfo.canonicalRepoRoot,
                sessionId: mission.sessionId,
                hostAttestedIsolationTier: worktreeIsolationTier,
                controlPlane,
                getQuotaSnapshot: deps.getQuotaSnapshot ? () => quotaSnapshotPromise : undefined,
                getActiveHumanSessionsOnSlot: () => {
                    const counts = deps.getLocalEngineConcurrency()[mission.engine];
                    if (!counts) return 0;
                    // Subtract 1 if this mission's own session is currently counted as busy on this engine.
                    const ownBusy = mission.sessionId && deps.isSessionBusy(mission.sessionId) ? 1 : 0;
                    return Math.max(0, counts.busy - ownBusy);
                },
                allowBudgetOnlyFallbackWhenQuotaUnavailable: mission.pacing.allowBudgetOnlyFallbackWhenQuotaUnavailable,
                initialConsecutiveTurns: state.consecutiveTurns.get(mission.id) ?? 0,
                now,
                rng: deps.rng,
            });

            // 4. Sync worktree path, branch, and pinned baseline checkpoint on first run (non-git dirs attempt once).
            const shouldAttemptBaseline = !mission.baselineCheckpointId && !state.baselineAttempted.has(mission.id);
            const needsWorktreeSync = mission.worktreePath !== worktreeInfo.worktreePath
                || (worktreeInfo.branch && mission.branch !== worktreeInfo.branch)
                || shouldAttemptBaseline;
            if (needsWorktreeSync && mission.lease) {
                let baselineId = mission.baselineCheckpointId;
                if (shouldAttemptBaseline) {
                    state.baselineAttempted.add(mission.id);
                    baselineId = await (
                        deps.ensureBaselineCheckpoint
                            ? deps.ensureBaselineCheckpoint(mission, worktreeInfo.worktreePath)
                            : defaultEnsureBaselineCheckpoint(mission, worktreeInfo.worktreePath, storageRoot)
                    ).catch(() => undefined);
                }
                if (
                    mission.worktreePath !== worktreeInfo.worktreePath
                    || (worktreeInfo.branch && mission.branch !== worktreeInfo.branch)
                    || baselineId
                ) {
                    mission = await controlPlane.syncProgress({
                        daemonInstanceId: deps.daemonInstanceId,
                        expectedEpoch: mission.lease.leaseEpoch,
                        worktreePath: worktreeInfo.worktreePath,
                        ...(worktreeInfo.branch ? { branch: worktreeInfo.branch } : {}),
                        ...(baselineId ? { baselineCheckpointId: baselineId } : {}),
                    });
                    runner.adoptLiveMission(mission, nowMs);
                }
            }

            // 5. Execute any approved `control_plane_git` action directly on the host control plane.
            //    Always pass `untrustedRepo: true` so agent-writable repo hooks/filters never run with host credentials.
            if (
                mission.pendingApproval?.executionMode === 'control_plane_git'
                && mission.pendingApproval.grantState === 'approved'
            ) {
                const gitRes = await runner.executeApprovedControlPlaneGit(
                    { cwd: worktreeInfo.worktreePath, sharedRestricted: deps.sharedRestricted === true, untrustedRepo: true },
                    mission.pendingApproval,
                );
                mission = runner.getMission();
                summary.controlPlaneGitExecuted += 1;
                if (!gitRes.ok) {
                    logger.debug(`[DAEMON MISSIONS] control_plane_git failed for ${mission.id}: ${gitRes.error}`);
                    if (gitRes.uncertainRemoteOutcome) continue;
                }
                if (mission.status !== 'running') continue;
            }

            // 6. If the mission's bound session is already mid-turn (or its Hub has active child Workers), keep lease alive & wait cleanly.
            const liveSessionId = mission.sessionId && deps.hasLiveSession(mission.sessionId)
                ? mission.sessionId
                : null;
            if (liveSessionId) {
                state.consecutiveResumeFailures.delete(mission.id);
            }
            const lastDispatched = state.lastDispatchedAtMs.get(mission.id) ?? 0;
            const hasPendingApprovedToolGrant = mission.pendingApproval?.grantState === 'approved'
                && mission.pendingApproval.executionMode === 'tool_grant';
            const sessionBusy = liveSessionId && deps.isSessionBusy(liveSessionId);
            // Report mail starts its own turn. Release only the delegate timer, preserving other pacing gates.
            const wait = state.pacingWaitUntilMs.get(mission.id);
            if (wait?.awaitingDelegates && (sessionBusy || hasPendingApprovedToolGrant)) {
                if (state.nextEligibleLocalMs.get(mission.id) === wait.readyAtMs) state.nextEligibleLocalMs.delete(mission.id);
                state.pacingWaitUntilMs.delete(mission.id);
            }
            if (sessionBusy) {
                const awaitingAt = state.dispatchedAwaitingBusy.get(mission.id);
                if (state.missionOwnedBusy.has(mission.id)) {
                    // Long autonomous mission turn still running — never misclassify as human activity.
                } else if (awaitingAt !== undefined && nowMs - awaitingAt <= DISPATCH_BUSY_GRACE_WINDOW_MS) {
                    state.missionOwnedBusy.add(mission.id);
                    state.dispatchedAwaitingBusy.delete(mission.id);
                } else if (mission.workspaceMode === 'current_session') {
                    state.wasBusyOutsideMission.add(mission.id);
                }
                summary.deferred += 1;
                continue;
            }
            if (liveSessionId) {
                if (state.missionOwnedBusy.delete(mission.id)) {
                    // Our own autonomous mission turn finished cleanly; no spurious human grace wait.
                } else if (state.wasBusyOutsideMission.delete(mission.id)) {
                    state.lastHumanActivityEndedAtMs.set(mission.id, nowMs);
                }
                const awaitingAt = state.dispatchedAwaitingBusy.get(mission.id);
                if (awaitingAt !== undefined && nowMs - awaitingAt >= MIN_MISSION_DISPATCH_COOLDOWN_MS) {
                    state.dispatchedAwaitingBusy.delete(mission.id);
                }
            }

            // Stall watchdog: if repeated dispatches complete while idle with zero `usedTurns` progress
            // (e.g. attach failure / denied turns / broken runtime), block cleanly instead of looping forever.
            if (
                liveSessionId
                && lastDispatched > 0
                && nowMs - lastDispatched >= MIN_MISSION_DISPATCH_COOLDOWN_MS
                && state.lastProgressCheckedDispatchAtMs.get(mission.id) !== lastDispatched
            ) {
                state.lastProgressCheckedDispatchAtMs.set(mission.id, lastDispatched);
                const prevUsed = state.lastObservedUsedTurns.get(mission.id) ?? 0;
                const currUsed = mission.budget.usedTurns;
                if (currUsed > prevUsed) {
                    state.lastObservedUsedTurns.set(mission.id, currUsed);
                    state.consecutiveZeroProgressDispatches.set(mission.id, 0);
                } else {
                    const zeroCount = (state.consecutiveZeroProgressDispatches.get(mission.id) ?? 0) + 1;
                    state.consecutiveZeroProgressDispatches.set(mission.id, zeroCount);
                    if (zeroCount >= MAX_CONSECUTIVE_ZERO_PROGRESS_DISPATCHES && mission.lease) {
                        await controlPlane.transitionStatus({
                            daemonInstanceId: deps.daemonInstanceId,
                            expectedEpoch: mission.lease.leaseEpoch,
                            nextStatus: 'blocked',
                            blockedReason: `Session failed to record progress after ${zeroCount} consecutive autonomous dispatches`,
                            summary: 'Blocked by stall watchdog after repeated zero-progress dispatches',
                        }).catch(() => {});
                        summary.deferred += 1;
                        continue;
                    }
                }
            } else if (!state.lastObservedUsedTurns.has(mission.id)) {
                state.lastObservedUsedTurns.set(mission.id, mission.budget.usedTurns);
            }

            if (liveSessionId && deps.hasBusyChildWorkers?.(liveSessionId)) {
                summary.deferred += 1;
                continue;
            }
            if (mission.workspaceMode === 'current_session' && liveSessionId && !hasPendingApprovedToolGrant) {
                const humanEndedAt = state.lastHumanActivityEndedAtMs.get(mission.id) ?? 0;
                if (humanEndedAt > 0 && nowMs - humanEndedAt < HUMAN_INTERACTION_GRACE_MS) {
                    summary.deferred += 1;
                    continue;
                }
            }

            // Respect local inter-turn jitter window and minimum dispatch cooldown.
            const nextEligibleLocal = state.nextEligibleLocalMs.get(mission.id) ?? 0;
            if (nowMs < nextEligibleLocal) {
                summary.deferred += 1;
                continue;
            }
            if (liveSessionId && nowMs - lastDispatched < MIN_MISSION_DISPATCH_COOLDOWN_MS) {
                summary.deferred += 1;
                continue;
            }

            // 7. Run pre-turn regulation: budget -> 3-engine quota gate (+10% hysteresis) -> pool pacing.
            const preTurn = await runner.checkPreTurnRegulation();
            mission = runner.getMission();
            state.consecutiveTurns.set(mission.id, runner.getConsecutiveTurns());
            if (!preTurn.canProceed) {
                if (preTurn.delayMs > 0) {
                    state.nextEligibleLocalMs.set(mission.id, nowMs + preTurn.delayMs);
                }
                summary.deferred += 1;
                continue;
            }
            const awaitingDelegates = mission.workspaceMode === 'current_session' && preTurn.pacingDecision?.awaitingDelegates === true;
            if (preTurn.delayMs > 0 && (lastDispatched > 0 || awaitingDelegates)) {
                // Anchor the inter-turn pacing delay ONCE per completed dispatch so a drawn delay
                // is served once and never endlessly re-drawn into the future on subsequent ticks.
                const existingWait = state.pacingWaitUntilMs.get(mission.id);
                if (existingWait && existingWait.forDispatchAtMs === lastDispatched
                    && (!awaitingDelegates || existingWait.awaitingDelegates)) {
                    if (nowMs < existingWait.readyAtMs) {
                        state.nextEligibleLocalMs.set(mission.id, existingWait.readyAtMs);
                        summary.deferred += 1;
                        continue;
                    }
                    // Already waited out the drawn delay window for this turn -> proceed to dispatch.
                } else {
                    const targetAt = (awaitingDelegates ? nowMs : lastDispatched) + preTurn.delayMs;
                    if (nowMs < targetAt) {
                        state.pacingWaitUntilMs.set(mission.id, { forDispatchAtMs: lastDispatched, readyAtMs: targetAt, awaitingDelegates });
                        state.nextEligibleLocalMs.set(mission.id, targetAt);
                        summary.deferred += 1;
                        continue;
                    }
                }
            }

            // 8. Reuse live session, resume the bound `current_session` after restart, or spawn a fresh mission-gated session.
            let targetSessionId = liveSessionId;
            let isInitialTurn = mission.budget.usedTurns === 0 && lastDispatched === 0;
            if (!targetSessionId) {
                if (mission.workspaceMode === 'current_session' && mission.sessionId && deps.resumeMissionSession) {
                    const resumed = await deps.resumeMissionSession(mission.sessionId);
                    if (resumed.ok) {
                        targetSessionId = resumed.sessionId;
                        state.consecutiveResumeFailures.delete(mission.id);
                        summary.sessionsSpawned += 1;
                    } else {
                        const failCount = (state.consecutiveResumeFailures.get(mission.id) ?? 0) + 1;
                        state.consecutiveResumeFailures.set(mission.id, failCount);
                        summary.errors += 1;
                        logger.debug(`[DAEMON MISSIONS] Failed to resume current_session ${mission.sessionId} for ${mission.id} (${failCount}/${MAX_CONSECUTIVE_RESUME_FAILURES}): ${resumed.error}`);
                        if (failCount >= MAX_CONSECUTIVE_RESUME_FAILURES && mission.lease) {
                            await controlPlane.transitionStatus({
                                daemonInstanceId: deps.daemonInstanceId,
                                expectedEpoch: mission.lease.leaseEpoch,
                                nextStatus: 'blocked',
                                blockedReason: scrubMissionDisplayText(`Failed to resume bound conversation after ${failCount} attempts: ${resumed.error}`, 480),
                                summary: 'Blocked after repeated session resume failures',
                            }).catch(() => {});
                        }
                        continue;
                    }
                } else {
                    const spawned = await deps.spawnMissionSession({
                        directory: worktreeInfo.worktreePath,
                        agent: mission.engine,
                        ...(mission.model ? { model: mission.model } : {}),
                        title: `[Mission] ${scrubMissionDisplayText(mission.title, 80)}`,
                        missionContext: {
                            missionId: mission.id,
                            daemonInstanceId: deps.daemonInstanceId,
                            canonicalRepoRoot: worktreeInfo.canonicalRepoRoot,
                        },
                    });
                    if (!spawned.ok) {
                        summary.errors += 1;
                        logger.debug(`[DAEMON MISSIONS] Failed to spawn session for ${mission.id}: ${spawned.error}`);
                        continue;
                    }
                    targetSessionId = spawned.sessionId;
                    isInitialTurn = mission.budget.usedTurns === 0;
                    summary.sessionsSpawned += 1;
                    if (mission.lease) {
                        mission = await controlPlane.syncProgress({
                            daemonInstanceId: deps.daemonInstanceId,
                            expectedEpoch: mission.lease.leaseEpoch,
                            sessionId: targetSessionId,
                            journalEntry: {
                                kind: 'session_bound',
                                summary: `Mission bound to ${mission.engine} session ${targetSessionId}`,
                                sessionId: targetSessionId,
                            },
                        });
                    }
                }
            }

            // 9. Dispatch structured autonomous briefing / continuation prompt into the live session.
            const prompt = buildMissionPrompt(mission, isInitialTurn);
            const dispatched = await deps.dispatchToSession(targetSessionId, prompt, mission.title);
            if (dispatched.delivered) {
                state.lastDispatchedAtMs.set(mission.id, nowMs);
                state.lastDispatchedSessionId.set(mission.id, targetSessionId);
                state.dispatchedAwaitingBusy.set(mission.id, nowMs);
                state.pacingWaitUntilMs.delete(mission.id);
                state.consecutiveTurns.set(mission.id, (state.consecutiveTurns.get(mission.id) ?? 0) + 1);
                state.nextEligibleLocalMs.delete(mission.id);
                summary.promptsDispatched += 1;
            } else {
                summary.errors += 1;
                logger.debug(`[DAEMON MISSIONS] Prompt dispatch failed for ${mission.id}: ${dispatched.error ?? 'unknown'}`);
            }
        } catch (err) {
            if (isFencingOrLockConflict(err)) {
                summary.deferred += 1;
                logger.debug(`[DAEMON MISSIONS] Fencing/lock defer for ${mission.id}: ${(err as Error).message}`);
            } else {
                summary.errors += 1;
                logger.debug(`[DAEMON MISSIONS] Tick error for ${mission.id}:`, err);
            }
        }
    }

    return summary;
}

export function startDaemonMissionLoop(opts: {
    token: string;
    machineId: string;
    daemonInstanceId?: string;
    serverUrl?: string;
    isEngineAvailable?: (engine: AutopilotMission['engine']) => boolean;
    hasLiveSession: (sessionId: string) => boolean;
    isSessionBusy: (sessionId: string) => boolean;
    hasBusyChildWorkers?: (sessionId: string) => boolean;
    getLocalEngineConcurrency: () => EngineConcurrency;
    resumeMissionSession?: MissionLoopDeps['resumeMissionSession'];
    spawnMissionSession: MissionLoopDeps['spawnMissionSession'];
    intervalMs?: number;
}): () => void {
    const base = (opts.serverUrl ?? configuration.serverUrl).replace(/\/$/, '');
    const api = new MissionApiClient({ token: opts.token, serverUrl: base });
    const daemonInstanceId = opts.daemonInstanceId ?? `dmn_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
    const state = createMissionLoopState();
    const baseIntervalMs = opts.intervalMs ?? DEFAULT_MISSION_LOOP_INTERVAL_MS;
    let currentIntervalMs = baseIntervalMs;
    let stopped = false;
    let ticking = false;
    let nextTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleNext = (delayMs: number) => {
        if (stopped) return;
        nextTimer = setTimeout(() => {
            nextTimer = null;
            void tick();
        }, delayMs);
        nextTimer.unref?.();
    };

    const tick = async () => {
        if (stopped || ticking) return;
        ticking = true;
        try {
            const summary = await runMissionLoopTick({
                api,
                machineId: opts.machineId,
                daemonInstanceId,
                isEngineAvailable: opts.isEngineAvailable,
                hasLiveSession: opts.hasLiveSession,
                isSessionBusy: opts.isSessionBusy,
                hasBusyChildWorkers: opts.hasBusyChildWorkers,
                getLocalEngineConcurrency: opts.getLocalEngineConcurrency,
                getQuotaSnapshot: hasAccountQuotaSource() ? () => readDashboardQuota(false) : undefined,
                resumeMissionSession: opts.resumeMissionSession,
                spawnMissionSession: opts.spawnMissionSession,
                dispatchToSession: (sessionId, prompt, title) =>
                    dispatchPromptToLocalSession(opts.token, sessionId, prompt, title, base, { missionDispatch: true }),
                state,
            });
            if (summary.scanned > 0) {
                currentIntervalMs = baseIntervalMs;
            } else {
                // Back off gracefully (15s -> 30s -> 60s) when no actionable missions exist on this host.
                currentIntervalMs = Math.min(MAX_IDLE_MISSION_LOOP_INTERVAL_MS, currentIntervalMs * 2);
            }
            if (summary.woken > 0 || summary.sessionsSpawned > 0 || summary.promptsDispatched > 0 || summary.controlPlaneGitExecuted > 0) {
                logger.debug(
                    `[DAEMON MISSIONS] tick scanned=${summary.scanned} woken=${summary.woken} spawned=${summary.sessionsSpawned} dispatched=${summary.promptsDispatched} git=${summary.controlPlaneGitExecuted} deferred=${summary.deferred}`,
                );
            }
        } catch (err) {
            logger.debug('[DAEMON MISSIONS] tick failed', err);
            currentIntervalMs = Math.min(MAX_IDLE_MISSION_LOOP_INTERVAL_MS, currentIntervalMs * 2);
        } finally {
            ticking = false;
            scheduleNext(currentIntervalMs);
        }
    };

    scheduleNext(12_000);

    return () => {
        stopped = true;
        if (nextTimer) clearTimeout(nextTimer);
    };
}

/**
 * Lightweight session-scoped Autopilot Mission driver for shared-host member sessions
 * (`workspaceMode === 'current_session'`). Mirrors `startSessionRoutineRunner`:
 * - Uses strictly the member's own session-scoped token (`GET /v1/lmc/missions/by-session/:sessionId`).
 * - Shares the exact deterministic `daemonInstanceId` with `DynamicSessionMissionController`.
 * - Dispatches directly into its own live session via `deliverSelf`, with `sharedRestricted: true`
 *   so host credentials are never touched and workspace is strictly pinned to the member's sandboxed `cwd`.
 */
export function startSessionMissionLoop(opts: {
    token: string;
    machineId: string;
    sessionId: string;
    cwd: string;
    daemonInstanceId?: string;
    serverUrl?: string;
    isSelfBusy: () => boolean;
    hasBusyChildWorkers?: () => boolean;
    deliverSelf: (prompt: string, title: string) => Promise<boolean> | boolean;
    intervalMs?: number;
}): { stop: () => void; nudge: () => void } {
    const base = (opts.serverUrl ?? configuration.serverUrl).replace(/\/$/, '');
    const api = new MissionApiClient({ token: opts.token, serverUrl: base });
    const daemonInstanceId = opts.daemonInstanceId ?? deriveMissionDaemonInstanceId(opts.machineId);
    const state = createMissionLoopState();
    const baseIntervalMs = opts.intervalMs ?? DEFAULT_MISSION_LOOP_INTERVAL_MS;
    let currentIntervalMs = baseIntervalMs;
    let stopped = false;
    let ticking = false;
    let nextTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleNext = (delayMs: number) => {
        if (stopped) return;
        if (nextTimer) clearTimeout(nextTimer);
        nextTimer = setTimeout(() => {
            nextTimer = null;
            void tick();
        }, delayMs);
        nextTimer.unref?.();
    };

    const sessionScopedApi: MissionLoopDeps['api'] = {
        listMissions: async () => {
            const mission = await api.getSessionMission(opts.sessionId);
            if (!mission || mission.workspaceMode !== 'current_session' || mission.sessionId !== opts.sessionId) {
                return [];
            }
            return [mission];
        },
        wakeMission: (missionId) => api.wakeMission(missionId),
        createForMission: (missionId) => api.createForMission(missionId),
    };

    const tick = async () => {
        if (stopped || ticking) return;
        ticking = true;
        try {
            const selfBusy = opts.isSelfBusy();
            const summary = await runMissionLoopTick({
                api: sessionScopedApi,
                machineId: opts.machineId,
                daemonInstanceId,
                sharedRestricted: true,
                hasLiveSession: (sid) => sid === opts.sessionId,
                isSessionBusy: (sid) => sid === opts.sessionId && selfBusy,
                hasBusyChildWorkers: opts.hasBusyChildWorkers
                    ? (sid) => sid === opts.sessionId && opts.hasBusyChildWorkers!()
                    : undefined,
                getLocalEngineConcurrency: () => ({
                    claude: { live: 0, busy: 0 },
                    codex: { live: 0, busy: 0 },
                    agy: { live: 0, busy: 0 },
                }),
                ensureWorktree: async (mission) => {
                    const resolvedDir = resolve(opts.cwd);
                    return {
                        worktreePath: resolvedDir,
                        branch: mission.branch,
                        canonicalRepoRoot: resolveCanonicalRepoRoot(resolvedDir),
                    };
                },
                spawnMissionSession: async () => ({
                    ok: false as const,
                    error: 'Shared-session Autopilot loop only drives its own live conversation',
                }),
                dispatchToSession: async (_sid, prompt, title) => {
                    const delivered = Boolean(await opts.deliverSelf(prompt, title));
                    return delivered
                        ? { delivered: true }
                        : { delivered: false, error: 'Failed to deliver mission prompt to shared session' };
                },
                state,
            });
            if (summary.scanned > 0) {
                currentIntervalMs = baseIntervalMs;
            } else {
                currentIntervalMs = Math.min(MAX_IDLE_MISSION_LOOP_INTERVAL_MS, currentIntervalMs * 2);
            }
            if (summary.woken > 0 || summary.promptsDispatched > 0) {
                logger.debug(
                    `[SESSION MISSIONS] sessionId=${opts.sessionId} scanned=${summary.scanned} woken=${summary.woken} dispatched=${summary.promptsDispatched} deferred=${summary.deferred}`,
                );
            }
        } catch (err) {
            logger.debug('[SESSION MISSIONS] tick failed', err);
            currentIntervalMs = Math.min(MAX_IDLE_MISSION_LOOP_INTERVAL_MS, currentIntervalMs * 2);
        } finally {
            ticking = false;
            scheduleNext(currentIntervalMs);
        }
    };

    scheduleNext(15_000);

    return {
        stop: () => {
            stopped = true;
            if (nextTimer) clearTimeout(nextTimer);
        },
        nudge: () => {
            if (stopped) return;
            currentIntervalMs = baseIntervalMs;
            if (!ticking) scheduleNext(5_000);
        },
    };
}
