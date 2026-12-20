import { createHash, randomUUID } from 'node:crypto';
import {
    scrubMissionDisplayText,
    type AccountQuotaSnapshot,
    type AutopilotMission,
    type MissionBudget,
    type MissionEngine,
    type MissionHandoffSnapshot,
    type MissionIsolationTier,
    type MissionPacingDecision,
    type MissionPauseReason,
    type PendingApproval,
} from 'lmc-wire';
import type { PermissionMode } from '@/api/types';
import {
    commitStagedChanges,
    createGitPullRequest,
    pushCurrentBranch,
    type GitWorkflowContext,
} from '@/modules/workspace/gitWorkflowHandlers';
import { DeterministicHookRunner, type HookRunResult } from './deterministicHooks';
import {
    computeMissionActionDigest,
    MissionGateController,
    verifyMissionInterceptionSelfCheck,
    type MissionGateAction,
    type MissionGateResult,
} from './missionGate';
import { evaluateMissionQuotaGate, type QuotaGateDecision } from './quotaGate';

export const DEFAULT_CONTEXT_HANDOFF_THRESHOLD_PCT = 75;
export const DEFAULT_SAME_ERROR_BREAKER_LIMIT = 3;

const TEST_FILE_PATTERNS: readonly RegExp[] = [
    /(?:^|\/)(?:__tests__|tests?)\//i,
    /\.(?:test|spec)\.[cm]?[jt]sx?$/i,
    /(?:^|\/)test_[^/]+\.py$/i,
    /_test\.(?:py|go|rs)$/i,
    /(?:^|\/)(?:vitest|jest|playwright|cypress)\.config\.[cm]?[jt]s$/i,
];

export function isTestFilePath(filePath: string): boolean {
    const normalized = String(filePath ?? '').trim().replace(/\\/g, '/');
    if (!normalized) return false;
    return TEST_FILE_PATTERNS.some((re) => re.test(normalized));
}

export function detectModifiedTestFiles(paths: readonly string[]): string[] {
    const out = new Set<string>();
    for (const p of paths) {
        const clean = String(p ?? '').trim().replace(/\\/g, '/');
        if (clean && isTestFilePath(clean)) out.add(clean);
    }
    return [...out];
}

export function normalizeErrorFingerprint(errorText: string): string {
    const normalized = String(errorText ?? '')
        .toLowerCase()
        .replace(/\b\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}:\d{2}(?:\.\d+)?z?\b/g, '<ts>')
        .replace(/\b[0-9a-f]{7,64}\b/g, '<hex>')
        .replace(/\d+/g, '<n>')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 400);
    return createHash('sha256').update(normalized).digest('hex').slice(0, 24);
}

export function checkMissionBudget(budget: MissionBudget): { exceeded: false } | { exceeded: true; reason: string } {
    if (budget.usedTurns >= budget.maxTurns) {
        return { exceeded: true, reason: `Turn budget reached (${budget.usedTurns}/${budget.maxTurns})` };
    }
    if (budget.usedTotalTokens >= budget.maxTotalTokens) {
        return { exceeded: true, reason: `Token budget reached (${budget.usedTotalTokens}/${budget.maxTotalTokens})` };
    }
    const maxWallMs = budget.maxActiveWallMinutes * 60_000;
    if (budget.usedActiveWallMs >= maxWallMs) {
        return { exceeded: true, reason: `Active wall-time budget reached (${Math.round(budget.usedActiveWallMs / 60_000)}m/${budget.maxActiveWallMinutes}m)` };
    }
    return { exceeded: false };
}

export function shouldTriggerContextHandoff(
    contextPct: number | null | undefined,
    thresholdPct = DEFAULT_CONTEXT_HANDOFF_THRESHOLD_PCT,
): boolean {
    return typeof contextPct === 'number' && Number.isFinite(contextPct) && contextPct >= thresholdPct;
}

export function isUncertainRemoteOutcomeError(error: unknown): boolean {
    const msg = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? '');
    return /(?:etimedout|econnreset|econnrefused|epipe|socket hang up|aborted|timed?\s*out|network|eof|connection closed)/i.test(msg);
}

export interface MissionControlPlaneClient {
    acquireLease(input: {
        daemonInstanceId: string;
        machineId: string;
        sessionId?: string;
        hostAttestedIsolationTier?: MissionIsolationTier;
        leaseTtlMs?: number;
    }): Promise<{ mission: AutopilotMission; serverNowMs: number }>;
    renewLease(input: {
        daemonInstanceId: string;
        expectedEpoch: number;
        leaseTtlMs?: number;
    }): Promise<{ mission: AutopilotMission; serverNowMs: number }>;
    parkForApproval(input: {
        daemonInstanceId: string;
        expectedEpoch: number;
        approvalId: string;
        toolName: string;
        reason: string;
        actionDigest: string;
        displaySummary: string;
        displayArgs?: Record<string, unknown>;
        targetRef?: string;
        diffPreview?: string;
        executionMode?: 'control_plane_git' | 'tool_grant';
    }): Promise<AutopilotMission>;
    beginExecutingGrant(input: {
        daemonInstanceId: string;
        expectedEpoch: number;
        approvalId: string;
        actionDigest: string;
    }): Promise<AutopilotMission>;
    completeExecutingGrant(input: {
        daemonInstanceId: string;
        expectedEpoch: number;
        approvalId: string;
        remoteCheckNote?: string;
    }): Promise<AutopilotMission>;
    syncProgress(input: {
        daemonInstanceId: string;
        expectedEpoch: number;
        sessionId?: string;
        worktreePath?: string;
        branch?: string;
        baselineCheckpointId?: string;
        lastCheckpointId?: string;
        lastOutput?: string;
        deltaTurns?: number;
        deltaTokens?: number;
        deltaActiveWallMs?: number;
        modifiedTestFiles?: string[];
        handoffSnapshot?: MissionHandoffSnapshot;
        journalEntry?: { kind: string; summary: string; sessionId?: string; checkpointId?: string; approvalId?: string };
    }): Promise<AutopilotMission>;
    checkPacing(input: {
        daemonInstanceId: string;
        expectedEpoch: number;
        subscriptionFingerprint?: string;
        activeHumanSessionsOnSlot?: number;
        consecutiveTurns?: number;
        poolLoadRatio?: number;
        timeZone?: string;
    }): Promise<{ mission: AutopilotMission; pacingDecision: MissionPacingDecision; serverNowMs: number }>;
    transitionStatus(input: {
        daemonInstanceId: string;
        expectedEpoch: number;
        nextStatus: 'waiting_quota' | 'waiting_schedule' | 'blocked' | 'completed' | 'paused';
        pauseReason?: MissionPauseReason;
        blockedReason?: string;
        nextWakeAt?: number;
        lastOutput?: string;
        summary?: string;
    }): Promise<AutopilotMission>;
}

export interface AutopilotRunnerOptions {
    mission: AutopilotMission;
    engine: MissionEngine;
    permissionMode: PermissionMode;
    daemonInstanceId: string;
    machineId: string;
    worktreeRoot: string;
    canonicalRepoRoot?: string;
    sessionId?: string;
    hostAttestedIsolationTier: MissionIsolationTier;
    sandboxManagedByLmc?: boolean;
    controlPlane: MissionControlPlaneClient;
    hookRunner?: DeterministicHookRunner;
    getQuotaSnapshot?: () => Promise<AccountQuotaSnapshot | null>;
    getActiveHumanSessionsOnSlot?: (subscriptionFingerprint?: string) => Promise<number> | number;
    getPoolLoadRatio?: () => Promise<number> | number;
    allowBudgetOnlyFallbackWhenQuotaUnavailable?: boolean;
    /** Optional initial consecutive-turn count carried across daemon loop ticks for natural cooldown pacing. */
    initialConsecutiveTurns?: number;
    timeZone?: string;
    now?: () => number;
    rng?: () => number;
}

export interface GatedToolExecutionResult<T> {
    executed: boolean;
    result?: T;
    gateResult?: MissionGateResult;
    preHookResult?: HookRunResult;
    postHookResult?: HookRunResult;
    advisoryInjections: string[];
    modifiedTestFiles: string[];
    error?: string;
    uncertainRemoteOutcome?: boolean;
}

export interface PreTurnCheckResult {
    canProceed: boolean;
    delayMs: number;
    reason: string;
    nextStatus?: AutopilotMission['status'];
    nextWakeAt?: number;
    quotaDecision?: QuotaGateDecision;
    pacingDecision?: MissionPacingDecision;
}

/**
 * Unified Phase B1 Autopilot Mission runtime coordinator:
 * - Enforces pre-entry 3-engine interception self-check (fail-closed)
 * - Acquires & fences Server-Clock Leases
 * - Wires live `MissionGateController` AND seals single-use grants (`complete()`)
 * - Executes approved `control_plane_git` actions directly without exposing host credentials to the agent
 * - Enforces budgets, 3-engine quota gate (+10% hysteresis), pool-wide anti-automation pacing,
 *   75% cross-context handoff snapshots, 3-same-error circuit breaker, and deterministic lifecycle hooks.
 */
export class AutopilotRunner {
    private mission: AutopilotMission;
    private leaseAcquiredLocalMs: number;
    private leaseRemainingMsAtAcquire: number;
    private consecutiveTurns = 0;
    private consecutiveNoResetChecks = 0;
    private lastErrorFp: string | null = null;
    private sameErrorCount = 0;
    private turnCounter = 0;
    private readonly gateController: MissionGateController;

    constructor(private readonly opts: AutopilotRunnerOptions) {
        this.mission = opts.mission;
        this.consecutiveTurns = Math.max(0, Math.trunc(opts.initialConsecutiveTurns ?? 0));
        const localNow = this.nowMs();
        this.leaseAcquiredLocalMs = localNow;
        this.leaseRemainingMsAtAcquire = opts.mission.lease
            ? Math.max(0, opts.mission.lease.expiresAtServerMs - localNow)
            : 0;
        this.gateController = new MissionGateController({
            missionId: opts.mission.id,
            worktreeRoot: opts.worktreeRoot,
            getLease: () => this.mission.lease
                ? {
                    lease: this.mission.lease,
                    acquiredLocalMs: this.leaseAcquiredLocalMs,
                    remainingMsAtAcquire: this.leaseRemainingMsAtAcquire,
                }
                : null,
            expectedEpoch: async () => this.mission.lease?.leaseEpoch ?? 0,
            getActiveGrant: () => this.mission.pendingApproval ?? undefined,
            now: () => this.nowMs(),
            parkForApproval: async (req) => {
                const epoch = this.mission.lease?.leaseEpoch ?? req.expectedEpoch;
                this.mission = await this.opts.controlPlane.parkForApproval({
                    daemonInstanceId: this.opts.daemonInstanceId,
                    expectedEpoch: epoch,
                    approvalId: req.approvalId,
                    toolName: req.toolName,
                    reason: req.reason,
                    actionDigest: req.actionDigest,
                    displaySummary: req.displaySummary,
                    displayArgs: req.displayArgs,
                    targetRef: req.targetRef,
                    executionMode: isControlPlaneGitTool(req.toolName) ? 'control_plane_git' : 'tool_grant',
                });
            },
            beginExecuting: async (approvalId, epoch, actionDigest) => {
                try {
                    this.mission = await this.opts.controlPlane.beginExecutingGrant({
                        daemonInstanceId: this.opts.daemonInstanceId,
                        expectedEpoch: epoch,
                        approvalId,
                        actionDigest,
                    });
                    return true;
                } catch {
                    return false;
                }
            },
            completeExecuting: async (approvalId, epoch) => {
                this.mission = await this.opts.controlPlane.completeExecutingGrant({
                    daemonInstanceId: this.opts.daemonInstanceId,
                    expectedEpoch: epoch,
                    approvalId,
                });
            },
        });
    }

    private nowMs(): number {
        return this.opts.now ? this.opts.now() : Date.now();
    }

    private syncCachedLease(mission: AutopilotMission, serverNowMs: number): void {
        this.mission = mission;
        this.leaseAcquiredLocalMs = this.nowMs();
        this.leaseRemainingMsAtAcquire = mission.lease
            ? Math.max(0, mission.lease.expiresAtServerMs - serverNowMs)
            : 0;
    }

    getMission(): AutopilotMission {
        return this.mission;
    }

    getConsecutiveTurns(): number {
        return this.consecutiveTurns;
    }

    /** Adopts a fresher server mission snapshot (e.g. after Web approval or same-daemon epoch renewal). */
    adoptLiveMission(mission: AutopilotMission, serverNowMs = this.nowMs()): void {
        this.syncCachedLease(mission, serverNowMs);
    }

    getGateController(): MissionGateController {
        return this.gateController;
    }

    /** Fail-closed pre-entry verification that the engine really has deterministic gate interception wired. */
    verifySelfCheck(): { ok: true } | { ok: false; reason: string } {
        return verifyMissionInterceptionSelfCheck({
            engine: this.opts.engine,
            permissionMode: this.opts.permissionMode,
            missionId: this.mission.id,
            missionGated: true,
            sandboxManagedByLmc: this.opts.sandboxManagedByLmc,
            hasPermissionHandler: true,
        });
    }

    /** Acquires fencing lease on the control plane and records server clock offset. */
    async acquireLease(leaseTtlMs?: number): Promise<AutopilotMission> {
        const selfCheck = this.verifySelfCheck();
        if (!selfCheck.ok) {
            throw new Error(`Mission self-check refused launch: ${selfCheck.reason}`);
        }
        const { mission, serverNowMs } = await this.opts.controlPlane.acquireLease({
            daemonInstanceId: this.opts.daemonInstanceId,
            machineId: this.opts.machineId,
            sessionId: this.opts.sessionId,
            hostAttestedIsolationTier: this.opts.hostAttestedIsolationTier,
            leaseTtlMs,
        });
        this.syncCachedLease(mission, serverNowMs);
        return mission;
    }

    /** Renews active fencing lease before TTL expiry. */
    async renewLease(leaseTtlMs?: number): Promise<AutopilotMission> {
        const epoch = this.mission.lease?.leaseEpoch;
        if (!epoch) throw new Error('Cannot renew lease without an active leaseEpoch');
        const { mission, serverNowMs } = await this.opts.controlPlane.renewLease({
            daemonInstanceId: this.opts.daemonInstanceId,
            expectedEpoch: epoch,
            leaseTtlMs,
        });
        this.syncCachedLease(mission, serverNowMs);
        return mission;
    }

    /**
     * Evaluates budget -> 3-engine quota gate (+10% hysteresis) -> pool-wide anti-automation pacing
     * BEFORE dispatching the next autonomous turn.
     */
    async checkPreTurnRegulation(): Promise<PreTurnCheckResult> {
        const epoch = this.mission.lease?.leaseEpoch;
        if (!epoch) {
            return { canProceed: false, delayMs: 0, reason: 'No active fencing lease' };
        }
        if (this.mission.status !== 'running') {
            return { canProceed: false, delayMs: 0, reason: `Mission status is ${this.mission.status}`, nextStatus: this.mission.status };
        }

        // 1. Budget guard (active wall time excludes wait states)
        const budgetCheck = checkMissionBudget(this.mission.budget);
        if (budgetCheck.exceeded) {
            this.mission = await this.opts.controlPlane.transitionStatus({
                daemonInstanceId: this.opts.daemonInstanceId,
                expectedEpoch: epoch,
                nextStatus: 'paused',
                pauseReason: 'user_paused',
                summary: budgetCheck.reason,
            });
            return { canProceed: false, delayMs: 0, reason: budgetCheck.reason, nextStatus: 'paused' };
        }

        // 2. 3-engine quota gate with +10% hysteresis and same-host sticky slot affinity
        let selectedFp = this.mission.stickySubscriptionFingerprint;
        let quotaDecision: QuotaGateDecision | undefined;
        if (this.opts.getQuotaSnapshot) {
            const snapshot = await this.opts.getQuotaSnapshot();
            quotaDecision = evaluateMissionQuotaGate({
                engine: this.opts.engine,
                model: this.mission.model,
                snapshot,
                localMachineId: this.opts.machineId,
                stickySubscriptionFingerprint: this.mission.stickySubscriptionFingerprint,
                effectiveReserveFloorPct: this.mission.pacing.quotaReserveFloorPct,
                pacing: this.mission.pacing,
                wasWaitingQuota: this.mission.pauseReason === 'quota_reserve_floor',
                consecutiveNoResetChecks: this.consecutiveNoResetChecks,
                allowBudgetOnlyFallbackWhenQuotaUnavailable: this.opts.allowBudgetOnlyFallbackWhenQuotaUnavailable,
                nowMs: this.nowMs(),
                rng: this.opts.rng,
            });
            if (quotaDecision.selectedSubscriptionFingerprint) {
                selectedFp = quotaDecision.selectedSubscriptionFingerprint;
            }
            if (quotaDecision.decision !== 'allow') {
                if (quotaDecision.resetsAt === null) this.consecutiveNoResetChecks += 1;
                this.mission = await this.opts.controlPlane.transitionStatus({
                    daemonInstanceId: this.opts.daemonInstanceId,
                    expectedEpoch: epoch,
                    nextStatus: quotaDecision.decision === 'wait_quota' ? 'waiting_quota' : 'blocked',
                    ...(quotaDecision.decision === 'wait_quota'
                        ? { pauseReason: 'quota_reserve_floor' as const, nextWakeAt: quotaDecision.nextWakeAt }
                        : { blockedReason: quotaDecision.reason }),
                    summary: quotaDecision.reason,
                });
                return {
                    canProceed: false,
                    delayMs: 0,
                    reason: quotaDecision.reason,
                    nextStatus: this.mission.status,
                    nextWakeAt: quotaDecision.nextWakeAt,
                    quotaDecision,
                };
            }
            this.consecutiveNoResetChecks = 0;
        }

        // 3. Server pool-wide anti-automation pacing (slot concurrency=1, human yield, cooldown, jitter)
        const activeHumanSessions = this.opts.getActiveHumanSessionsOnSlot
            ? await this.opts.getActiveHumanSessionsOnSlot(selectedFp)
            : 0;
        const poolLoadRatio = this.opts.getPoolLoadRatio
            ? await this.opts.getPoolLoadRatio()
            : 0;
        const pacingRes = await this.opts.controlPlane.checkPacing({
            daemonInstanceId: this.opts.daemonInstanceId,
            expectedEpoch: epoch,
            ...(selectedFp ? { subscriptionFingerprint: selectedFp } : {}),
            activeHumanSessionsOnSlot: activeHumanSessions,
            consecutiveTurns: this.consecutiveTurns,
            poolLoadRatio,
            timeZone: this.opts.timeZone,
        });
        this.syncCachedLease(pacingRes.mission, pacingRes.serverNowMs);

        const pd = pacingRes.pacingDecision;
        if (pd.decision === 'yield' || pd.decision === 'cooldown' || pd.decision === 'defer') {
            if (pd.decision === 'cooldown') this.consecutiveTurns = 0;
            return {
                canProceed: false,
                delayMs: pd.delayMs,
                reason: pd.reason,
                nextStatus: this.mission.status,
                nextWakeAt: pd.nextEligibleAt,
                quotaDecision,
                pacingDecision: pd,
            };
        }

        return {
            canProceed: true,
            delayMs: pd.delayMs,
            reason: pd.reason,
            quotaDecision,
            pacingDecision: pd,
        };
    }

    /**
     * Executes a single tool action through:
     *   1) `preToolUse` deterministic hook
     *   2) `MissionGateController.evaluate()` (Green / Yellow / Red Reject-and-Park)
     *   3) Tool execution + mandatory `gateController.complete(approvalId)` on deterministic finish
     *   4) `postEdit` deterministic hook + automatic `modifiedTestFiles` detection
     */
    async executeGatedTool<T>(
        action: MissionGateAction,
        execFn: () => Promise<T>,
        opts: { turnId?: string; changedPaths?: readonly string[] } = {},
    ): Promise<GatedToolExecutionResult<T>> {
        const turnId = opts.turnId ?? `turn_${++this.turnCounter}`;
        const advisoryInjections: string[] = [];

        // 1. preToolUse deterministic hook
        let preHookResult: HookRunResult | undefined;
        if (this.opts.hookRunner) {
            preHookResult = await this.opts.hookRunner.runEvent({
                event: 'preToolUse',
                turnId,
                worktreeRoot: this.opts.worktreeRoot,
                canonicalRepoRoot: this.opts.canonicalRepoRoot,
                cwd: action.cwd ?? this.opts.worktreeRoot,
                missionId: this.mission.id,
                accountId: this.mission.accountId,
                toolName: action.toolName,
                changedPaths: opts.changedPaths,
            });
            advisoryInjections.push(...preHookResult.advisoryInjections);
            if (preHookResult.decision === 'deny') {
                if (preHookResult.circuitBroken && this.mission.lease) {
                    this.mission = await this.opts.controlPlane.transitionStatus({
                        daemonInstanceId: this.opts.daemonInstanceId,
                        expectedEpoch: this.mission.lease.leaseEpoch,
                        nextStatus: 'blocked',
                        blockedReason: 'Blocking lifecycle hook hit 3-strike circuit breaker in one turn',
                        summary: 'Circuit broken by blocking preToolUse hook',
                    });
                }
                return {
                    executed: false,
                    preHookResult,
                    advisoryInjections,
                    modifiedTestFiles: [],
                    error: preHookResult.trustFailureReason || 'Denied by deterministic preToolUse hook',
                };
            }
        }

        // 2. Unified deterministic gate evaluation
        const gateResult = await this.gateController.authorize(action);
        if (!gateResult.allowed) {
            return {
                executed: false,
                gateResult,
                preHookResult,
                advisoryInjections,
                modifiedTestFiles: [],
                error: gateResult.reason,
            };
        }

        // 3. Execute tool and deterministically seal any consumed single-use Red-Gate grant
        let result: T;
        try {
            result = await execFn();
        } catch (err) {
            const uncertain = Boolean(gateResult.approvalId && isUncertainRemoteOutcomeError(err));
            if (uncertain && this.mission.lease) {
                this.mission = await this.opts.controlPlane.transitionStatus({
                    daemonInstanceId: this.opts.daemonInstanceId,
                    expectedEpoch: this.mission.lease.leaseEpoch,
                    nextStatus: 'paused',
                    pauseReason: 'unknown_remote_outcome',
                    summary: scrubMissionDisplayText(
                        `Interrupted Red-Gate action ${action.toolName}: ${err instanceof Error ? err.message : String(err)}`,
                        500,
                    ),
                });
            } else if (gateResult.approvalId) {
                // Deterministic local error (action failed cleanly without remote ambiguity): seal grant so it cannot be replayed.
                await this.gateController.complete(gateResult.approvalId).catch(() => undefined);
            }
            return {
                executed: true,
                gateResult,
                preHookResult,
                advisoryInjections,
                modifiedTestFiles: [],
                error: err instanceof Error ? err.message : String(err),
                ...(uncertain ? { uncertainRemoteOutcome: true } : {}),
            };
        }

        // Deterministic success -> ALWAYS seal `executing -> consumed` (closes B0-1 P2-3!)
        if (gateResult.approvalId) {
            await this.gateController.complete(gateResult.approvalId);
        }

        // 4. postEdit hook + test-file modification tamper detection
        const changedPaths = opts.changedPaths ? [...opts.changedPaths] : [];
        const modifiedTestFiles = detectModifiedTestFiles(changedPaths);
        let postHookResult: HookRunResult | undefined;
        if (changedPaths.length > 0 && this.opts.hookRunner) {
            postHookResult = await this.opts.hookRunner.runEvent({
                event: 'postEdit',
                turnId,
                worktreeRoot: this.opts.worktreeRoot,
                canonicalRepoRoot: this.opts.canonicalRepoRoot,
                cwd: action.cwd ?? this.opts.worktreeRoot,
                missionId: this.mission.id,
                accountId: this.mission.accountId,
                toolName: action.toolName,
                changedPaths,
            });
            advisoryInjections.push(...postHookResult.advisoryInjections);
        }
        if (modifiedTestFiles.length > 0 && this.mission.lease) {
            this.mission = await this.opts.controlPlane.syncProgress({
                daemonInstanceId: this.opts.daemonInstanceId,
                expectedEpoch: this.mission.lease.leaseEpoch,
                modifiedTestFiles,
                journalEntry: {
                    kind: 'test_files_modified',
                    summary: `Detected edits to ${modifiedTestFiles.length} test file(s); cross-model review required`,
                },
            });
        }

        return {
            executed: true,
            result,
            gateResult,
            preHookResult,
            postHookResult,
            advisoryInjections,
            modifiedTestFiles,
        };
    }

    /**
     * Control-plane executor for approved `control_plane_git` Red-Gate actions (`git_push`, `git_create_pr`).
     * Consumes the approved grant directly from stored parameters so host Git/GH credentials are never exposed to the agent.
     */
    async executeApprovedControlPlaneGit(
        gitCtx: GitWorkflowContext,
        approval: PendingApproval,
    ): Promise<{ ok: true; output: string } | { ok: false; error: string; uncertainRemoteOutcome?: boolean }> {
        const epoch = this.mission.lease?.leaseEpoch;
        if (!epoch) return { ok: false, error: 'No active fencing lease' };
        if (approval.executionMode !== 'control_plane_git' || approval.grantState !== 'approved') {
            return { ok: false, error: 'Approval is not an approved control_plane_git grant' };
        }
        if (approval.displayArgsTruncated === true) {
            return { ok: false, error: 'Refusing control_plane_git execution because displayArgs was truncated' };
        }
        const args = approval.displayArgs ?? {};
        const digest = computeMissionActionDigest({
            missionId: this.mission.id,
            approvalId: approval.approvalId,
            toolName: approval.toolName,
            normalizedArgs: args,
            cwd: gitCtx.cwd,
            targetRef: approval.targetRef,
        });
        if (digest !== approval.actionDigest) {
            return { ok: false, error: 'Refusing control_plane_git execution: actionDigest mismatch against approved parameters' };
        }
        this.mission = await this.opts.controlPlane.beginExecutingGrant({
            daemonInstanceId: this.opts.daemonInstanceId,
            expectedEpoch: epoch,
            approvalId: approval.approvalId,
            actionDigest: digest,
        });

        try {
            let output = '';
            if (approval.toolName === 'git_push') {
                const res = await pushCurrentBranch(gitCtx, {
                    remote: typeof args.remote === 'string' ? args.remote : 'origin',
                    confirmProtectedBranch: args.confirmProtectedBranch === true,
                });
                if (!res.ok) {
                    if (isUncertainRemoteOutcomeError(res.error)) {
                        this.mission = await this.opts.controlPlane.transitionStatus({
                            daemonInstanceId: this.opts.daemonInstanceId,
                            expectedEpoch: epoch,
                            nextStatus: 'paused',
                            pauseReason: 'unknown_remote_outcome',
                            summary: scrubMissionDisplayText(`Uncertain git_push outcome: ${res.error}`, 500),
                        });
                        return { ok: false, error: res.error, uncertainRemoteOutcome: true };
                    }
                    await this.opts.controlPlane.completeExecutingGrant({
                        daemonInstanceId: this.opts.daemonInstanceId,
                        expectedEpoch: epoch,
                        approvalId: approval.approvalId,
                        remoteCheckNote: `git_push failed deterministically: ${res.error}`,
                    });
                    return { ok: false, error: res.error };
                }
                output = res.output || `pushed ${res.branch} to ${res.remote}`;
            } else if (approval.toolName === 'git_create_pr') {
                const res = await createGitPullRequest(gitCtx, {
                    title: typeof args.title === 'string' ? args.title : this.mission.title,
                    body: typeof args.body === 'string' ? args.body : this.mission.goal,
                    baseBranch: typeof args.baseBranch === 'string' ? args.baseBranch : undefined,
                    draft: args.draft === true,
                });
                if (!res.ok) {
                    if (isUncertainRemoteOutcomeError(res.error)) {
                        this.mission = await this.opts.controlPlane.transitionStatus({
                            daemonInstanceId: this.opts.daemonInstanceId,
                            expectedEpoch: epoch,
                            nextStatus: 'paused',
                            pauseReason: 'unknown_remote_outcome',
                            summary: scrubMissionDisplayText(`Uncertain git_create_pr outcome: ${res.error}`, 500),
                        });
                        return { ok: false, error: res.error, uncertainRemoteOutcome: true };
                    }
                    await this.opts.controlPlane.completeExecutingGrant({
                        daemonInstanceId: this.opts.daemonInstanceId,
                        expectedEpoch: epoch,
                        approvalId: approval.approvalId,
                        remoteCheckNote: `git_create_pr failed deterministically: ${res.error}`,
                    });
                    return { ok: false, error: res.error };
                }
                output = res.url || 'PR created';
            } else if (approval.toolName === 'git_commit') {
                const res = await commitStagedChanges(
                    { ...gitCtx, missionHookRunner: this.opts.hookRunner, missionId: this.mission.id },
                    { message: typeof args.message === 'string' ? args.message : this.mission.title },
                );
                if (!res.ok) {
                    await this.opts.controlPlane.completeExecutingGrant({
                        daemonInstanceId: this.opts.daemonInstanceId,
                        expectedEpoch: epoch,
                        approvalId: approval.approvalId,
                        remoteCheckNote: `git_commit failed: ${res.error}`,
                    });
                    return { ok: false, error: res.error };
                }
                output = `${res.branch}@${res.commitSha}`;
            } else {
                await this.opts.controlPlane.completeExecutingGrant({
                    daemonInstanceId: this.opts.daemonInstanceId,
                    expectedEpoch: epoch,
                    approvalId: approval.approvalId,
                    remoteCheckNote: `Unsupported control_plane_git tool: ${approval.toolName}`,
                });
                return { ok: false, error: `Unsupported control_plane_git tool: ${approval.toolName}` };
            }

            this.mission = await this.opts.controlPlane.completeExecutingGrant({
                daemonInstanceId: this.opts.daemonInstanceId,
                expectedEpoch: epoch,
                approvalId: approval.approvalId,
                remoteCheckNote: scrubMissionDisplayText(output, 1024),
            });
            return { ok: true, output };
        } catch (err) {
            if (isUncertainRemoteOutcomeError(err)) {
                this.mission = await this.opts.controlPlane.transitionStatus({
                    daemonInstanceId: this.opts.daemonInstanceId,
                    expectedEpoch: epoch,
                    nextStatus: 'paused',
                    pauseReason: 'unknown_remote_outcome',
                    summary: scrubMissionDisplayText(`Interrupted control_plane_git: ${err instanceof Error ? err.message : String(err)}`, 500),
                });
                return { ok: false, error: err instanceof Error ? err.message : String(err), uncertainRemoteOutcome: true };
            }
            throw err;
        }
    }

    /** Records a completed turn's usage, resets same-error counter, and triggers 75% cross-context handoff if needed. */
    async recordTurnOutcome(input: {
        deltaTokens: number;
        deltaActiveWallMs: number;
        lastOutput?: string;
        lastCheckpointId?: string;
        baselineCheckpointId?: string;
        contextPct?: number;
        handoffDetails?: {
            fromSessionId: string;
            summary: string;
            completedItems: string[];
            remainingItems: string[];
            modifiedFiles: string[];
        };
    }): Promise<{ mission: AutopilotMission; handoffCreated: boolean }> {
        const epoch = this.mission.lease?.leaseEpoch;
        if (!epoch) throw new Error('No active fencing lease');
        this.consecutiveTurns += 1;
        this.lastErrorFp = null;
        this.sameErrorCount = 0;

        let handoffSnapshot: MissionHandoffSnapshot | undefined;
        if (shouldTriggerContextHandoff(input.contextPct) && input.handoffDetails) {
            handoffSnapshot = {
                id: `hoff_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
                at: this.nowMs(),
                fromSessionId: input.handoffDetails.fromSessionId,
                contextPct: Math.min(100, Math.max(0, Math.round(input.contextPct!))),
                summary: scrubMissionDisplayText(input.handoffDetails.summary, 2048),
                completedItems: input.handoffDetails.completedItems.slice(0, 30),
                remainingItems: input.handoffDetails.remainingItems.slice(0, 30),
                modifiedFiles: input.handoffDetails.modifiedFiles.slice(0, 100),
                ...(input.baselineCheckpointId || this.mission.baselineCheckpointId
                    ? { baselineCheckpointId: input.baselineCheckpointId || this.mission.baselineCheckpointId }
                    : {}),
                ...(input.lastCheckpointId || this.mission.lastCheckpointId
                    ? { lastCheckpointId: input.lastCheckpointId || this.mission.lastCheckpointId }
                    : {}),
            };
        }

        this.mission = await this.opts.controlPlane.syncProgress({
            daemonInstanceId: this.opts.daemonInstanceId,
            expectedEpoch: epoch,
            deltaTurns: 1,
            deltaTokens: Math.max(0, Math.trunc(input.deltaTokens)),
            deltaActiveWallMs: Math.max(0, Math.trunc(input.deltaActiveWallMs)),
            ...(input.lastOutput ? { lastOutput: input.lastOutput } : {}),
            ...(input.baselineCheckpointId ? { baselineCheckpointId: input.baselineCheckpointId } : {}),
            ...(input.lastCheckpointId ? { lastCheckpointId: input.lastCheckpointId } : {}),
            ...(handoffSnapshot ? { handoffSnapshot } : {}),
        });
        return { mission: this.mission, handoffCreated: Boolean(handoffSnapshot) };
    }

    /** Tracks consecutive identical errors; after 3 identical failures, breaks the loop into `blocked`. */
    async recordTurnError(errorText: string): Promise<{ circuitBroken: boolean; count: number; mission: AutopilotMission }> {
        const fp = normalizeErrorFingerprint(errorText);
        if (fp === this.lastErrorFp) {
            this.sameErrorCount += 1;
        } else {
            this.lastErrorFp = fp;
            this.sameErrorCount = 1;
        }
        if (this.sameErrorCount >= DEFAULT_SAME_ERROR_BREAKER_LIMIT && this.mission.lease) {
            this.mission = await this.opts.controlPlane.transitionStatus({
                daemonInstanceId: this.opts.daemonInstanceId,
                expectedEpoch: this.mission.lease.leaseEpoch,
                nextStatus: 'blocked',
                blockedReason: scrubMissionDisplayText(`3 consecutive identical errors: ${errorText}`, 500),
                summary: 'Same-error 3-strike circuit breaker tripped',
            });
            return { circuitBroken: true, count: this.sameErrorCount, mission: this.mission };
        }
        return { circuitBroken: false, count: this.sameErrorCount, mission: this.mission };
    }

    /** Runs `onStop` deterministic hooks before sealing a mission as `completed`. */
    async requestCompletion(summary: string, opts: { turnId?: string; changedPaths?: readonly string[] } = {}): Promise<{
        completed: boolean;
        onStopResult?: HookRunResult;
        mission: AutopilotMission;
        reason?: string;
    }> {
        const epoch = this.mission.lease?.leaseEpoch;
        if (!epoch) throw new Error('No active fencing lease');

        let onStopResult: HookRunResult | undefined;
        if (this.opts.hookRunner) {
            onStopResult = await this.opts.hookRunner.runEvent({
                event: 'onStop',
                turnId: opts.turnId ?? `stop_${++this.turnCounter}`,
                worktreeRoot: this.opts.worktreeRoot,
                canonicalRepoRoot: this.opts.canonicalRepoRoot,
                cwd: this.opts.worktreeRoot,
                missionId: this.mission.id,
                accountId: this.mission.accountId,
                changedPaths: opts.changedPaths,
            });
            if (onStopResult.decision === 'deny') {
                if (onStopResult.circuitBroken) {
                    this.mission = await this.opts.controlPlane.transitionStatus({
                        daemonInstanceId: this.opts.daemonInstanceId,
                        expectedEpoch: epoch,
                        nextStatus: 'blocked',
                        blockedReason: 'onStop acceptance hook failed 3 times',
                        summary: 'Blocked by onStop circuit breaker',
                    });
                }
                return {
                    completed: false,
                    onStopResult,
                    mission: this.mission,
                    reason: onStopResult.trustFailureReason || 'onStop deterministic hook rejected completion',
                };
            }
        }

        this.mission = await this.opts.controlPlane.transitionStatus({
            daemonInstanceId: this.opts.daemonInstanceId,
            expectedEpoch: epoch,
            nextStatus: 'completed',
            lastOutput: summary,
            summary: scrubMissionDisplayText(summary, 500),
        });
        return { completed: true, onStopResult, mission: this.mission };
    }
}

function isControlPlaneGitTool(toolName: string): boolean {
    const lower = toolName.trim().toLowerCase();
    return lower === 'git_push' || lower === 'git_create_pr' || lower === 'git-push' || lower === 'git-create-pr';
}
