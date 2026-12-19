import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AutopilotMissionSchema, type AutopilotMission } from 'lmc-wire';
import { AutomaticGoalPolicy } from '@/utils/automaticGoal';
import { prepareClaudeAutomaticGoal } from '@/claude/claudeAutomaticGoal';
import { createCodexAutomaticGoal } from '@/codex/codexAutomaticGoal';
import { DeterministicHookRunner } from './deterministicHooks';
import { computeMissionActionDigest } from './missionGate';
import {
    AutopilotRunner,
    checkMissionBudget,
    detectModifiedTestFiles,
    normalizeErrorFingerprint,
    type MissionControlPlaneClient,
} from './autopilotRunner';

function makeMission(overrides: Partial<AutopilotMission> = {}): AutopilotMission {
    const now = 1_700_000_000_000;
    return AutopilotMissionSchema.parse({
        id: 'mis_runner_01',
        accountId: 'acct_a',
        title: 'Autopilot test mission',
        goal: 'Implement feature and verify',
        status: 'running',
        autonomyLevel: 'balanced',
        isolationTier: 'tier_a_linux_bwrap',
        hostAttestedIsolationTier: 'tier_a_linux_bwrap',
        engine: 'codex',
        machineId: 'mach-1',
        createdByChannel: 'web',
        startedViaWebAt: now - 1000,
        createdAt: now - 2000,
        updatedAt: now,
        budget: {},
        pacing: {},
        lease: {
            daemonInstanceId: 'daemon-run-1',
            machineId: 'mach-1',
            leaseEpoch: 1,
            acquiredAtServerMs: now - 500,
            expiresAtServerMs: now + 60_000,
        },
        ...overrides,
    });
}

describe('Phase B1 AutopilotRunner, Stop-Gate Exclusivity & Grant Completion', () => {
    let tempDir: string;

    beforeEach(() => {
        tempDir = mkdtempSync(join(tmpdir(), 'yulor-autopilot-runner-'));
    });

    afterEach(() => {
        rmSync(tempDir, { recursive: true, force: true });
    });

    it('wires MissionGateController, completes single-use grants after Red action execution, and detects modified test files', async () => {
        const now = 1_700_000_000_000;
        const approvalId = 'apr_red_01';
        const args = { command: 'npm publish --dry-run' };
        const digest = computeMissionActionDigest({
            missionId: 'mis_runner_01',
            approvalId,
            toolName: 'Bash',
            normalizedArgs: args,
            cwd: tempDir,
        });

        let currentMission = makeMission({
            pendingApproval: {
                approvalId,
                missionId: 'mis_runner_01',
                toolName: 'Bash',
                gateTier: 'red',
                reason: 'External publish command',
                actionDigest: digest,
                displaySummary: 'Bash: npm publish --dry-run',
                displayArgs: args,
                displayArgsTruncated: false,
                grantState: 'approved',
                executionMode: 'tool_grant',
                createdAt: now - 500,
                expiresAt: now + 3600_000,
                decidedAt: now - 100,
                decidedBy: 'acct_a',
            },
        });

        const beginCalls: string[] = [];
        const completeCalls: string[] = [];
        const syncedTestFiles: string[][] = [];

        const controlPlane: MissionControlPlaneClient = {
            acquireLease: async () => ({ mission: currentMission, serverNowMs: now }),
            renewLease: async () => ({ mission: currentMission, serverNowMs: now }),
            parkForApproval: async () => currentMission,
            beginExecutingGrant: async (req) => {
                beginCalls.push(req.approvalId);
                currentMission = {
                    ...currentMission,
                    pendingApproval: { ...currentMission.pendingApproval!, grantState: 'executing' },
                };
                return currentMission;
            },
            completeExecutingGrant: async (req) => {
                completeCalls.push(req.approvalId);
                currentMission = {
                    ...currentMission,
                    pendingApproval: { ...currentMission.pendingApproval!, grantState: 'consumed' },
                };
                return currentMission;
            },
            syncProgress: async (req) => {
                if (req.modifiedTestFiles) syncedTestFiles.push(req.modifiedTestFiles);
                currentMission = {
                    ...currentMission,
                    modifiedTestFiles: [...new Set([...currentMission.modifiedTestFiles, ...(req.modifiedTestFiles ?? [])])],
                    requireCrossModelReview: (req.modifiedTestFiles?.length ?? 0) > 0 || currentMission.requireCrossModelReview,
                    handoffSnapshots: req.handoffSnapshot
                        ? [...currentMission.handoffSnapshots, req.handoffSnapshot]
                        : currentMission.handoffSnapshots,
                };
                return currentMission;
            },
            checkPacing: async () => ({
                mission: currentMission,
                serverNowMs: now,
                pacingDecision: {
                    decision: 'proceed',
                    delayMs: 0,
                    nextEligibleAt: now,
                    effectiveReserveFloorPct: 20,
                    reason: 'ok',
                },
            }),
            transitionStatus: async (req) => {
                currentMission = { ...currentMission, status: req.nextStatus, pauseReason: req.pauseReason, blockedReason: req.blockedReason };
                return currentMission;
            },
        };

        const hookRunner = new DeterministicHookRunner({
            managedHooks: [
                {
                    id: 'post_edit_notice',
                    event: 'postEdit',
                    mode: 'advisory',
                    command: 'echo ok',
                    timeoutSeconds: 5,
                    source: 'managed',
                    enabled: true,
                },
            ],
            customExec: async () => ({ ok: true, exitCode: 0, timedOut: false, output: 'Lint advisory OK' }),
        });

        const runner = new AutopilotRunner({
            mission: currentMission,
            engine: 'codex',
            permissionMode: 'default',
            daemonInstanceId: 'daemon-run-1',
            machineId: 'mach-1',
            worktreeRoot: tempDir,
            hostAttestedIsolationTier: 'tier_a_linux_bwrap',
            controlPlane,
            hookRunner,
            now: () => now,
        });

        // 1. Self-check passes for codex
        expect(runner.verifySelfCheck().ok).toBe(true);

        // 2. Approved Red tool runs and ALWAYS seals grant executing -> consumed via complete()
        const redExec = await runner.executeGatedTool(
            { toolName: 'Bash', args, cwd: tempDir, worktreeRoot: tempDir },
            async () => 'published-dry-run',
        );
        expect(redExec.executed).toBe(true);
        expect(redExec.result).toBe('published-dry-run');
        expect(beginCalls).toEqual([approvalId]);
        expect(completeCalls).toEqual([approvalId]);
        expect(runner.getMission().pendingApproval?.grantState).toBe('consumed');

        // 3. Editing a test file triggers postEdit advisory + automatic modifiedTestFiles & requireCrossModelReview
        const editExec = await runner.executeGatedTool(
            { toolName: 'edit_file', args: { path: join(tempDir, 'src/parser.test.ts') }, cwd: tempDir, worktreeRoot: tempDir },
            async () => 'edited',
            { changedPaths: ['src/parser.test.ts', 'src/parser.ts'] },
        );
        expect(editExec.executed).toBe(true);
        expect(editExec.modifiedTestFiles).toEqual(['src/parser.test.ts']);
        expect(editExec.advisoryInjections[0]).toContain('<hook-advisory');
        expect(syncedTestFiles).toEqual([['src/parser.test.ts']]);
        expect(runner.getMission().requireCrossModelReview).toBe(true);

        // 4. 75% context handoff builds structured handoffSnapshot
        const turnRes = await runner.recordTurnOutcome({
            deltaTokens: 12000,
            deltaActiveWallMs: 15_000,
            contextPct: 76,
            handoffDetails: {
                fromSessionId: 'sess-1',
                summary: 'Completed step 1 cleanly',
                completedItems: ['Step 1'],
                remainingItems: ['Step 2'],
                modifiedFiles: ['src/parser.ts'],
            },
        });
        expect(turnRes.handoffCreated).toBe(true);
        expect(runner.getMission().handoffSnapshots).toHaveLength(1);

        // 5. 3 identical consecutive errors trip circuit breaker into blocked
        expect((await runner.recordTurnError('Error: EACCES at line 12')).circuitBroken).toBe(false);
        expect((await runner.recordTurnError('Error: EACCES at line 99')).circuitBroken).toBe(false);
        const third = await runner.recordTurnError('Error: EACCES at line 105');
        expect(third.circuitBroken).toBe(true);
        expect(third.mission.status).toBe('blocked');
    });

    it('refuses native AutomaticGoalPolicy claim whenever missionId is set (Stop-Gate exclusivity)', async () => {
        const policy = new AutomaticGoalPolicy(join(tempDir, 'auto-goals.json'));
        const prompt = '请帮我排查问题、修复代码并跑完整回归测试直到全部通过';

        // Direct policy claim returns null with missionId
        expect(await policy.claim(prompt, { supported: true, available: true, missionId: 'mis_1234' })).toBeNull();

        // Claude helper leaves message unchanged when missionId is set
        const claudeInput = { message: prompt, mode: { permissionMode: 'default' }, goalText: prompt };
        const claudeRes = await prepareClaudeAutomaticGoal(claudeInput, {
            commands: ['/goal'],
            policy,
            missionId: 'mis_1234',
            available: async () => true,
        });
        expect(claudeRes.message).toBe(prompt);

        // Codex helper never calls setGoal when missionId is set
        const setGoal = vi.fn(async () => undefined);
        await createCodexAutomaticGoal(prompt, {
            policy,
            supported: true,
            missionId: 'mis_1234',
            isTurnActive: () => true,
            getGoal: async () => ({ goal: null }),
            setGoal,
        });
        expect(setGoal).not.toHaveBeenCalled();

        // Utility checks
        expect(detectModifiedTestFiles(['a.ts', 'src/foo.spec.tsx', 'tests/bar.py', 'pkg/x_test.go'])).toEqual([
            'src/foo.spec.tsx',
            'tests/bar.py',
            'pkg/x_test.go',
        ]);
        expect(normalizeErrorFingerprint('Timeout 123ms at 2026-12-19T10:00:00Z')).toBe(
            normalizeErrorFingerprint('Timeout 999ms at 2026-12-19T11:11:11Z'),
        );
        expect(checkMissionBudget({
            maxTurns: 10,
            maxTotalTokens: 100_000,
            maxActiveWallMinutes: 60,
            usedTurns: 10,
            usedTotalTokens: 1000,
            usedActiveWallMs: 1000,
        }).exceeded).toBe(true);
    });

    it('refuses control_plane_git execution on truncated displayArgs or mismatched actionDigest', async () => {
        const now = 1_700_000_000_000;
        const m = makeMission();
        const beginFn = vi.fn(async () => m);
        const controlPlane: MissionControlPlaneClient = {
            acquireLease: async () => ({ mission: m, serverNowMs: now }),
            renewLease: async () => ({ mission: m, serverNowMs: now }),
            parkForApproval: async () => m,
            beginExecutingGrant: beginFn,
            completeExecutingGrant: async () => m,
            syncProgress: async () => m,
            checkPacing: async () => ({
                mission: m,
                serverNowMs: now,
                pacingDecision: { decision: 'proceed', delayMs: 0, nextEligibleAt: now, effectiveReserveFloorPct: 20, reason: 'ok' },
            }),
            transitionStatus: async () => m,
        };
        const runner = new AutopilotRunner({
            mission: m,
            engine: 'codex',
            permissionMode: 'default',
            daemonInstanceId: 'daemon-run-1',
            machineId: 'mach-1',
            worktreeRoot: tempDir,
            hostAttestedIsolationTier: 'tier_a_linux_bwrap',
            controlPlane,
            now: () => now,
        });

        const baseApproval = {
            approvalId: 'apr_git_01',
            missionId: m.id,
            toolName: 'git_push',
            gateTier: 'red' as const,
            reason: 'push',
            actionDigest: 'a'.repeat(64),
            displaySummary: 'git push origin feat/x',
            displayArgs: { remote: 'origin', confirmProtectedBranch: false },
            displayArgsTruncated: true,
            grantState: 'approved' as const,
            executionMode: 'control_plane_git' as const,
            createdAt: now - 100,
            expiresAt: now + 3600_000,
        };

        const truncRes = await runner.executeApprovedControlPlaneGit(
            { cwd: tempDir, sharedRestricted: false },
            baseApproval,
        );
        expect(truncRes.ok).toBe(false);
        expect(beginFn).not.toHaveBeenCalled();

        const mismatchRes = await runner.executeApprovedControlPlaneGit(
            { cwd: tempDir, sharedRestricted: false },
            { ...baseApproval, displayArgsTruncated: false },
        );
        expect(mismatchRes.ok).toBe(false);
        expect(beginFn).not.toHaveBeenCalled();
    });
});
