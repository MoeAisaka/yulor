import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    MISSION_HOOK_COVERAGE_MATRIX,
    type AutopilotMission,
    type MissionHookRule,
} from 'lmc-wire';
import { computeMissionActionDigest } from './missionGate';
import { MissionApiClient } from './missionApiClient';
import { attachLiveMissionRuntime, readMissionBirthFromEnv } from './liveMissionRuntime';

const BASE_NOW = 1_798_100_000_000;
const tempDirs: string[] = [];

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop()!;
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
});

function createTempWorktree(): string {
    const dir = mkdtempSync(join(tmpdir(), 'yulor-live-mission-'));
    tempDirs.push(dir);
    writeFileSync(join(dir, 'README.md'), '# test\n', 'utf8');
    return dir;
}

function makeMission(worktreeRoot: string, overrides: Partial<AutopilotMission> = {}): AutopilotMission {
    return {
        id: 'mis_live_01',
        accountId: 'acc_1',
        title: 'Live runtime integration',
        goal: 'Verify live mission hooks and gate',
        status: 'running',
        autonomyLevel: 'balanced',
        isolationTier: 'tier_b_process_env',
        engine: 'codex',
        machineId: 'machine-1',
        worktreePath: worktreeRoot,
        startedViaWebAt: BASE_NOW - 60_000,
        lease: {
            daemonInstanceId: 'dmn_live_01',
            machineId: 'machine-1',
            sessionId: 'sess_live_01',
            leaseEpoch: 2,
            acquiredAtServerMs: BASE_NOW - 10_000,
            expiresAtServerMs: BASE_NOW + 80_000,
        },
        lastLeaseEpoch: 2,
        pendingApproval: null,
        budget: {
            maxTurns: 20,
            maxTotalTokens: 1_000_000,
            maxActiveWallMinutes: 120,
            usedTurns: 0,
            usedTotalTokens: 0,
            usedActiveWallMs: 0,
        },
        pacing: {
            minTurnDelaySec: 25,
            maxTurnDelaySec: 90,
            cooldownAfterTurns: 8,
            cooldownMinSec: 180,
            cooldownMaxSec: 480,
            yieldToHumanSessions: true,
            resumeJitterMinMinutes: 2,
            resumeJitterMaxMinutes: 8,
            quotaReserveFloorPct: 15,
            allowBudgetOnlyFallbackWhenQuotaUnavailable: false,
        },
        schedule: { kind: 'none', webhookEnabled: false },
        journal: [],
        handoffSnapshots: [],
        modifiedTestFiles: [],
        requireCrossModelReview: false,
        createdByChannel: 'web',
        createdAt: BASE_NOW - 120_000,
        updatedAt: BASE_NOW - 10_000,
        ...overrides,
    };
}

function makeMockApi(initialMission: AutopilotMission, managedHooks: MissionHookRule[] = []) {
    let state: AutopilotMission = structuredClone(initialMission);
    const calls: string[] = [];

    const controlPlane = {
        acquireLease: vi.fn(async (input: any) => {
            calls.push('acquireLease');
            const nextEpoch = state.lastLeaseEpoch + 1;
            state = {
                ...state,
                lastLeaseEpoch: nextEpoch,
                lease: {
                    daemonInstanceId: input.daemonInstanceId,
                    machineId: input.machineId,
                    sessionId: input.sessionId,
                    leaseEpoch: nextEpoch,
                    acquiredAtServerMs: BASE_NOW,
                    expiresAtServerMs: BASE_NOW + 90_000,
                },
            };
            return { mission: state, serverNowMs: BASE_NOW };
        }),
        renewLease: vi.fn(async () => {
            calls.push('renewLease');
            state = {
                ...state,
                lease: state.lease ? { ...state.lease, expiresAtServerMs: BASE_NOW + 90_000 } : null,
            };
            return { mission: state, serverNowMs: BASE_NOW };
        }),
        parkForApproval: vi.fn(async (input: any) => {
            calls.push(`park:${input.toolName}`);
            state = {
                ...state,
                status: 'awaiting_approval',
                pendingApproval: {
                    approvalId: input.approvalId,
                    missionId: state.id,
                    toolName: input.toolName,
                    gateTier: 'red',
                    reason: input.reason,
                    actionDigest: input.actionDigest,
                    displaySummary: input.displaySummary,
                    displayArgs: input.displayArgs ?? {},
                    executionMode: input.executionMode ?? 'tool_grant',
                    grantState: 'pending',
                    createdAt: BASE_NOW,
                    expiresAt: BASE_NOW + 3_600_000,
                },
            };
            return state;
        }),
        beginExecutingGrant: vi.fn(async (input: any) => {
            calls.push(`beginGrant:${input.approvalId}`);
            if (!state.pendingApproval || state.pendingApproval.approvalId !== input.approvalId || state.pendingApproval.grantState !== 'approved') {
                throw new Error('grant not approved');
            }
            state = {
                ...state,
                pendingApproval: { ...state.pendingApproval, grantState: 'executing', executingStartedAt: BASE_NOW },
            };
            return state;
        }),
        completeExecutingGrant: vi.fn(async (input: any) => {
            calls.push(`completeGrant:${input.approvalId}`);
            if (state.pendingApproval && state.pendingApproval.approvalId === input.approvalId) {
                state = {
                    ...state,
                    pendingApproval: { ...state.pendingApproval, grantState: 'consumed', consumedAt: BASE_NOW },
                };
            }
            return state;
        }),
        syncProgress: vi.fn(async (input: any) => {
            calls.push('syncProgress');
            state = {
                ...state,
                ...(input.lastOutput ? { lastOutput: input.lastOutput } : {}),
                budget: {
                    ...state.budget,
                    usedTurns: state.budget.usedTurns + (input.deltaTurns ?? 0),
                    usedTotalTokens: state.budget.usedTotalTokens + (input.deltaTokens ?? 0),
                    usedActiveWallMs: state.budget.usedActiveWallMs + (input.deltaActiveWallMs ?? 0),
                },
            };
            return state;
        }),
        checkPacing: vi.fn(),
        transitionStatus: vi.fn(async (input: any) => {
            calls.push(`transition:${input.nextStatus}`);
            state = { ...state, status: input.nextStatus, pauseReason: input.pauseReason };
            return state;
        }),
    };

    const api = {
        getMission: vi.fn(async () => {
            calls.push('getMission');
            return state;
        }),
        listManagedHooks: vi.fn(async () => managedHooks),
        createForMission: vi.fn(() => controlPlane),
    } as unknown as MissionApiClient;

    return {
        api,
        controlPlane,
        calls,
        getState: () => state,
        setState: (next: AutopilotMission) => { state = next; },
    };
}

describe('liveMissionRuntime (Phase B2)', () => {
    it('reads daemon-injected mission birth env strictly and ignores ordinary interactive sessions', () => {
        expect(readMissionBirthFromEnv({})).toBeNull();
        expect(readMissionBirthFromEnv({ LMC_MISSION_ID: 'mis_1234' })).toBeNull();
        expect(readMissionBirthFromEnv({ LMC_MISSION_GATED: '1', LMC_MISSION_ID: 'bad id!', LMC_MISSION_DAEMON_INSTANCE_ID: 'dmn_1234' })).toBeNull();
        expect(readMissionBirthFromEnv({
            LMC_MISSION_GATED: '1',
            LMC_MISSION_ID: 'mis_live_01',
            LMC_MISSION_DAEMON_INSTANCE_ID: 'dmn_live_01',
            LMC_MISSION_CANONICAL_REPO_ROOT: '/tmp/repo',
        })).toEqual({
            missionId: 'mis_live_01',
            daemonInstanceId: 'dmn_live_01',
            canonicalRepoRoot: '/tmp/repo',
        });
    });

    it('honestly marks mission_gated_all_engines wiredInRuntime=true while keeping interactive profiles false', () => {
        const missionEntry = MISSION_HOOK_COVERAGE_MATRIX.find((e) => e.profile === 'mission_gated_all_engines');
        const nonMission = MISSION_HOOK_COVERAGE_MATRIX.filter((e) => e.profile !== 'mission_gated_all_engines');
        expect(missionEntry?.wiredInRuntime).toBe(true);
        expect(nonMission.every((e) => e.wiredInRuntime === false)).toBe(true);
    });

    it.each(['claude', 'codex', 'agy'] as const)(
        'attaches cleanly for %s, adopts daemon lease without bumping epoch, allows Green zero-RTT, and parks Red actions',
        async (engine) => {
            const wt = createTempWorktree();
            const mission = makeMission(wt, { engine });
            const mock = makeMockApi(mission);

            const runtime = await attachLiveMissionRuntime({
                missionId: mission.id,
                daemonInstanceId: 'dmn_live_01',
                engine,
                permissionMode: 'default',
                machineId: 'machine-1',
                sessionId: 'sess_live_01',
                worktreeRoot: wt,
                token: 'tok_test',
                apiClient: mock.api,
                storageRoot: wt,
                now: () => BASE_NOW,
                listChangedFiles: async () => [],
            });
            try {
                // Adopted active lease via renewLease (epoch stayed 2, no acquireLease bump)
                expect(mock.controlPlane.acquireLease).not.toHaveBeenCalled();
                expect(mock.controlPlane.renewLease).toHaveBeenCalledTimes(1);

                // Green tool: zero-RTT (no extra getMission call)
                const getCallsBefore = (mock.api.getMission as any).mock.calls.length;
                const green = await runtime.authorizeToolCall({
                    toolName: 'Read',
                    args: { file_path: join(wt, 'README.md') },
                    cwd: wt,
                });
                expect(green).toEqual({ allowed: true, tier: 'green' });
                expect((mock.api.getMission as any).mock.calls.length).toBe(getCallsBefore);

                // Red tool: parks for Web Red-Gate approval
                const red = await runtime.authorizeToolCall({
                    toolName: 'Bash',
                    args: { command: 'git push origin main' },
                    cwd: wt,
                });
                expect(red.allowed).toBe(false);
                if (!red.allowed) expect(red.parked).toBe(true);
                expect(mock.controlPlane.parkForApproval).toHaveBeenCalledTimes(1);
                expect(mock.getState().status).toBe('awaiting_approval');
            } finally {
                runtime.dispose();
            }
        },
    );

    it('redeems an approved Red-Gate tool_grant and deterministically seals it on turn completion', async () => {
        const wt = createTempWorktree();
        const approvalId = 'apr_live_grant_1';
        const args = { command: 'git push origin feat/demo' };
        const digest = computeMissionActionDigest({
            missionId: 'mis_live_01',
            approvalId,
            toolName: 'Bash',
            normalizedArgs: args,
            cwd: wt,
        });
        const mission = makeMission(wt, {
            pendingApproval: {
                approvalId,
                missionId: 'mis_live_01',
                toolName: 'Bash',
                gateTier: 'red',
                reason: 'Remote git push',
                actionDigest: digest,
                displaySummary: 'Bash: git push origin feat/demo',
                displayArgs: args,
                executionMode: 'tool_grant',
                grantState: 'approved',
                createdAt: BASE_NOW - 10_000,
                expiresAt: BASE_NOW + 3_600_000,
            },
        });
        const mock = makeMockApi(mission);

        const runtime = await attachLiveMissionRuntime({
            missionId: mission.id,
            daemonInstanceId: 'dmn_live_01',
            engine: 'codex',
            permissionMode: 'default',
            machineId: 'machine-1',
            sessionId: 'sess_live_01',
            worktreeRoot: wt,
            token: 'tok_test',
            apiClient: mock.api,
            storageRoot: wt,
            now: () => BASE_NOW,
            listChangedFiles: async () => [],
        });
        try {
            const verdict = await runtime.authorizeToolCall({ toolName: 'Bash', args, cwd: wt });
            expect(verdict).toEqual({ allowed: true, tier: 'red', approvalId });
            expect(mock.getState().pendingApproval?.grantState).toBe('executing');

            // Turn completion seals executing -> consumed deterministically
            await runtime.onTurnCompleted({ lastAssistantText: 'Pushed branch.', deltaTokens: 1200, deltaActiveWallMs: 5000 });
            expect(mock.controlPlane.completeExecutingGrant).toHaveBeenCalledTimes(1);
            expect(mock.getState().pendingApproval?.grantState).toBe('consumed');
            expect(mock.getState().budget.usedTurns).toBe(1);
        } finally {
            runtime.dispose();
        }
    });

    it('runs blocking onStop managed hook via missionPort.requestCompletion and rejects completion on failure', async () => {
        const wt = createTempWorktree();
        const mission = makeMission(wt);
        const managedHooks: MissionHookRule[] = [{
            id: 'hook_stop_fail',
            event: 'onStop',
            mode: 'blocking',
            command: 'exit 1',
            timeoutSeconds: 10,
            source: 'managed',
            enabled: true,
        }];
        const mock = makeMockApi(mission, managedHooks);

        const runtime = await attachLiveMissionRuntime({
            missionId: mission.id,
            daemonInstanceId: 'dmn_live_01',
            engine: 'claude',
            permissionMode: 'default',
            machineId: 'machine-1',
            sessionId: 'sess_live_01',
            worktreeRoot: wt,
            token: 'tok_test',
            apiClient: mock.api,
            storageRoot: wt,
            now: () => BASE_NOW,
            listChangedFiles: async () => [],
        });
        try {
            const prog = await runtime.missionPort.updateProgress({
                missionId: mission.id,
                summary: 'Step 1 done',
                completedItems: ['Built module'],
            });
            expect(prog.ok).toBe(true);

            const res = await runtime.missionPort.requestCompletion({
                missionId: mission.id,
                summary: 'All done',
                verificationEvidence: 'vitest pass',
            });
            expect(res.ok).toBe(true);
            expect(res.completed).toBe(false);
            expect(res.code).toBe('on_stop_rejected');
            expect(mock.getState().status).toBe('running');
        } finally {
            runtime.dispose();
        }
    });

    it('recovers seamlessly on the SAME live runtime after Red-Gate park -> Web approve (closes Fable P1-A)', async () => {
        const wt = createTempWorktree();
        const mission = makeMission(wt, { engine: 'codex' });
        const mock = makeMockApi(mission);

        const runtime = await attachLiveMissionRuntime({
            missionId: mission.id,
            daemonInstanceId: 'dmn_live_01',
            engine: 'codex',
            permissionMode: 'default',
            machineId: 'machine-1',
            sessionId: 'sess_live_01',
            worktreeRoot: wt,
            token: 'tok_test',
            apiClient: mock.api,
            storageRoot: wt,
            now: () => BASE_NOW,
            listChangedFiles: async () => [],
        });
        try {
            const args = { command: 'git push origin feat/recover' };
            // 1. First attempt parks for Red-Gate approval (temporarily suspended, NOT permanently fenced)
            const parked = await runtime.authorizeToolCall({ toolName: 'Bash', args, cwd: wt });
            expect(parked.allowed).toBe(false);
            if (!parked.allowed) expect(parked.parked).toBe(true);
            expect(mock.getState().status).toBe('awaiting_approval');
            const approvalId = mock.getState().pendingApproval!.approvalId;

            // Even while suspended, turn completion still records usedTurns instead of silently skipping
            await runtime.onTurnCompleted({ lastAssistantText: 'Waiting for Red-Gate approval.' });
            expect(mock.getState().budget.usedTurns).toBe(1);

            // 2. Human approves via Web (even after a leaseEpoch bump on the same daemonInstanceId!)
            const approvedState = mock.getState();
            mock.setState({
                ...approvedState,
                status: 'running',
                lastLeaseEpoch: 3,
                lease: {
                    ...approvedState.lease!,
                    leaseEpoch: 3,
                    expiresAtServerMs: BASE_NOW + 90_000,
                },
                pendingApproval: {
                    ...approvedState.pendingApproval!,
                    grantState: 'approved',
                    decidedAt: BASE_NOW + 5_000,
                },
            });

            // 3. SAME live runtime recovers automatically, redeems the approved grant, and seals it on turn end!
            const allowed = await runtime.authorizeToolCall({ toolName: 'Bash', args, cwd: wt });
            expect(allowed).toEqual({ allowed: true, tier: 'red', approvalId });
            expect(mock.getState().pendingApproval?.grantState).toBe('executing');

            await runtime.onTurnCompleted({ lastAssistantText: 'Executed approved push.' });
            expect(mock.getState().pendingApproval?.grantState).toBe('consumed');
            expect(mock.getState().budget.usedTurns).toBe(2);

            // 4. Takeover by a DIFFERENT live daemon permanently fences this runtime
            const afterConsume = mock.getState();
            mock.setState({
                ...afterConsume,
                lease: {
                    daemonInstanceId: 'dmn_other_host',
                    machineId: 'machine-2',
                    leaseEpoch: 4,
                    acquiredAtServerMs: BASE_NOW + 10_000,
                    expiresAtServerMs: BASE_NOW + 100_000,
                },
            });
            const deniedAfterTakeover = await runtime.authorizeToolCall({
                toolName: 'Bash',
                args: { command: 'npm test' },
                cwd: wt,
            });
            expect(deniedAfterTakeover.allowed).toBe(false);
        } finally {
            runtime.dispose();
        }
    });
});
