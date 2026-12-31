import { describe, expect, it, vi } from 'vitest';
import type { AccountQuotaSnapshot, AutopilotMission, MissionPacingDecision } from 'lmc-wire';
import { MissionApiError } from '@/modules/missions/missionApiClient';
import {
    buildMissionPrompt,
    createMissionLoopState,
    HUMAN_INTERACTION_GRACE_MS,
    MAX_CONSECUTIVE_RESUME_FAILURES,
    MAX_CONSECUTIVE_ZERO_PROGRESS_DISPATCHES,
    runMissionLoopTick,
    type MissionLoopDeps,
} from './missionLoop';

const BASE_NOW = 1_798_000_000_000;

function makeMission(overrides: Partial<AutopilotMission> = {}): AutopilotMission {
    return {
        id: 'mis_loop_01',
        accountId: 'acc_1',
        title: 'Run nightly lint sweep',
        goal: 'Fix lint warnings and run unit tests',
        status: 'running',
        autonomyLevel: 'balanced',
        isolationTier: 'tier_b_process_env',
        engine: 'codex',
        workspaceMode: 'isolated_worktree',
        machineId: 'machine-1',
        repoPath: '/tmp/repo-demo',
        worktreePath: '/tmp/repo-demo-wt',
        branch: 'lmc/mission/mis_loop_01',
        baselineCheckpointId: 'chk_base_1',
        startedViaWebAt: BASE_NOW - 60_000,
        lease: null,
        lastLeaseEpoch: 0,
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
        updatedAt: BASE_NOW - 60_000,
        ...overrides,
    };
}

function makeHealthyQuota(remaining = 80): AccountQuotaSnapshot {
    return {
        providers: [{
            engine: 'codex',
            plan: 'pro',
            capturedAt: BASE_NOW - 10_000,
            refreshFailed: false,
            stale: false,
            windows: [
                { id: 'five_hour', remaining, resetsAt: BASE_NOW + 3_600_000, durationMins: 300, pending: false },
                { id: 'seven_day', remaining, resetsAt: BASE_NOW + 5 * 86_400_000, durationMins: 10080, pending: false },
            ],
            resetCredits: null,
            machineId: 'machine-1',
        }],
    };
}

function makeDeps(missionList: AutopilotMission[], overrides: Partial<MissionLoopDeps> = {}) {
    let current = missionList[0];
    let epoch = current?.lastLeaseEpoch ?? 0;

    const controlPlane = {
        acquireLease: vi.fn(async (input: any) => {
            epoch += 1;
            const nextStatus = current.status === 'paused'
                && current.pauseReason === 'awaiting_host_reconnect'
                && current.pendingApproval?.grantState === 'approved'
                ? 'running'
                : current.status;
            current = {
                ...current,
                status: nextStatus,
                pauseReason: nextStatus === 'running' ? undefined : current.pauseReason,
                lastLeaseEpoch: epoch,
                lease: {
                    daemonInstanceId: input.daemonInstanceId,
                    machineId: input.machineId,
                    leaseEpoch: epoch,
                    acquiredAtServerMs: BASE_NOW,
                    expiresAtServerMs: BASE_NOW + 90_000,
                },
            };
            return { mission: current, serverNowMs: BASE_NOW };
        }),
        renewLease: vi.fn(async () => {
            current = {
                ...current,
                lease: current.lease
                    ? { ...current.lease, expiresAtServerMs: BASE_NOW + 90_000 }
                    : null,
            };
            return { mission: current, serverNowMs: BASE_NOW };
        }),
        parkForApproval: vi.fn(async () => current),
        beginExecutingGrant: vi.fn(async () => current),
        completeExecutingGrant: vi.fn(async () => current),
        syncProgress: vi.fn(async (input: any) => {
            current = {
                ...current,
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                ...(input.worktreePath ? { worktreePath: input.worktreePath } : {}),
                ...(input.branch ? { branch: input.branch } : {}),
                ...(input.baselineCheckpointId ? { baselineCheckpointId: input.baselineCheckpointId } : {}),
            };
            return current;
        }),
        checkPacing: vi.fn(async (_input?: any): Promise<{ mission: AutopilotMission; pacingDecision: MissionPacingDecision; serverNowMs: number }> => ({
            mission: current,
            pacingDecision: {
                decision: 'proceed',
                delayMs: 0,
                nextEligibleAt: BASE_NOW,
                effectiveReserveFloorPct: 15,
                reason: 'ok',
            },
            serverNowMs: BASE_NOW,
        })),
        transitionStatus: vi.fn(async (input: any) => {
            current = { ...current, status: input.nextStatus, pauseReason: input.pauseReason };
            return current;
        }),
    };

    const api = {
        listMissions: vi.fn(async () => missionList),
        wakeMission: vi.fn(async () => {
            current = { ...current, status: 'running', pauseReason: undefined };
            return current;
        }),
        createForMission: vi.fn(() => controlPlane),
    };

    const deps: MissionLoopDeps = {
        api,
        machineId: 'machine-1',
        daemonInstanceId: 'dmn_test_1',
        now: () => BASE_NOW,
        rng: () => 0.5,
        isEngineAvailable: () => true,
        hasLiveSession: () => false,
        isSessionBusy: () => false,
        getLocalEngineConcurrency: () => ({
            claude: { busy: 0, live: 0 },
            codex: { busy: 0, live: 0 },
            agy: { busy: 0, live: 0 },
        }),
        getQuotaSnapshot: async () => makeHealthyQuota(80),
        probeIsolationTier: () => 'tier_b_process_env',
        ensureWorktree: vi.fn(async () => ({
            worktreePath: '/tmp/repo-demo-wt',
            branch: 'lmc/mission/mis_loop_01',
            canonicalRepoRoot: '/tmp/repo-demo',
        })),
        ensureBaselineCheckpoint: vi.fn(async () => 'chk_base_1'),
        spawnMissionSession: vi.fn(async () => ({ ok: true as const, sessionId: 'sess_mission_1' })),
        dispatchToSession: vi.fn(async () => ({ delivered: true })),
        state: createMissionLoopState(),
        ...overrides,
    };

    return { deps, api, controlPlane };
}

describe('daemon missionLoop', () => {
    it.each([false, true])('backs off in-chat reminders across restarts and releases on report activity (%s)', async callback => {
        let now = BASE_NOW;
        let busy = false;
        const state = createMissionLoopState();
        const mission = makeMission({ workspaceMode: 'current_session', sessionId: 'hub', worktreePath: process.cwd(), repoPath: process.cwd() });
        const { deps, controlPlane } = makeDeps([mission], {
            state, now: () => now, hasLiveSession: () => true, isSessionBusy: () => busy,
            getQuotaSnapshot: undefined,
        });
        const normal = controlPlane.checkPacing.getMockImplementation()!;
        controlPlane.checkPacing.mockImplementation(async input => {
            const res = await normal(input);
            if (!callback || now === BASE_NOW) {
                res.pacingDecision = { ...res.pacingDecision, decision: 'delay', delayMs: 600_000,
                    awaitingDelegates: true, nextEligibleAt: now + 600_000 };
            }
            return res;
        });
        expect((await runMissionLoopTick(deps)).deferred).toBe(1);
        expect(state.nextEligibleLocalMs.get(mission.id)).toBe(BASE_NOW + 600_000);
        now += 60_000;
        expect((await runMissionLoopTick(deps)).promptsDispatched).toBe(0);
        expect(controlPlane.checkPacing).toHaveBeenCalledTimes(1);
        if (callback) {
            busy = true;
            await runMissionLoopTick(deps);
            expect(state.nextEligibleLocalMs.has(mission.id)).toBe(false);
            busy = false;
            await runMissionLoopTick(deps);
            now += HUMAN_INTERACTION_GRACE_MS + 1;
        } else {
            now = BASE_NOW + 600_000;
        }
        expect((await runMissionLoopTick(deps)).promptsDispatched).toBe(1);
        expect(deps.dispatchToSession).toHaveBeenCalledTimes(1);
    });

    it('never starts draft missions and exits fast when no actionable missions exist', async () => {
        const draft = makeMission({ status: 'draft', startedViaWebAt: undefined });
        const { deps, api } = makeDeps([draft]);
        const summary = await runMissionLoopTick(deps);
        expect(summary.scanned).toBe(0);
        expect(api.createForMission).not.toHaveBeenCalled();
        expect(deps.spawnMissionSession).not.toHaveBeenCalled();
    });

    it('acquires lease, checks pacing, spawns mission-gated session, and dispatches initial prompt', async () => {
        const mission = makeMission();
        const { deps, controlPlane } = makeDeps([mission]);
        const summary = await runMissionLoopTick(deps);

        expect(summary).toMatchObject({
            scanned: 1,
            sessionsSpawned: 1,
            promptsDispatched: 1,
            errors: 0,
        });
        expect(controlPlane.acquireLease).toHaveBeenCalledTimes(1);
        expect(controlPlane.checkPacing).toHaveBeenCalledTimes(1);
        expect(deps.spawnMissionSession).toHaveBeenCalledWith(expect.objectContaining({
            directory: '/tmp/repo-demo-wt',
            agent: 'codex',
            missionContext: {
                missionId: 'mis_loop_01',
                daemonInstanceId: 'dmn_test_1',
                canonicalRepoRoot: '/tmp/repo-demo',
            },
        }));
        expect(controlPlane.syncProgress).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'sess_mission_1',
        }));
        expect(deps.dispatchToSession).toHaveBeenCalledTimes(1);
    });

    it('respects +10% quota hysteresis before waking a waiting_quota mission', async () => {
        // Reserve floor is 15% -> hysteresis requires >= 25% before waking!
        const waitingLow = makeMission({
            status: 'waiting_quota',
            pauseReason: 'quota_reserve_floor',
            schedule: { kind: 'none', webhookEnabled: false, nextRunAt: BASE_NOW - 1000 },
        });
        const low = makeDeps([waitingLow], { getQuotaSnapshot: async () => makeHealthyQuota(20) });
        const s1 = await runMissionLoopTick(low.deps);
        expect(s1.woken).toBe(0);
        expect(s1.deferred).toBe(1);
        expect(low.api.wakeMission).not.toHaveBeenCalled();

        // Once quota recovers to 30% (>= 25%), wakes cleanly and launches!
        const high = makeDeps([waitingLow], { getQuotaSnapshot: async () => makeHealthyQuota(30) });
        const s2 = await runMissionLoopTick(high.deps);
        expect(s2.woken).toBe(1);
        expect(s2.sessionsSpawned).toBe(1);
        expect(high.api.wakeMission).toHaveBeenCalledWith('mis_loop_01');
    });

    it('recovers paused(awaiting_host_reconnect) mission with approved tool_grant on host reconnect', async () => {
        const mission = makeMission({
            status: 'paused',
            pauseReason: 'awaiting_host_reconnect',
            pendingApproval: {
                approvalId: 'apr_reconnect_1',
                missionId: 'mis_loop_01',
                toolName: 'Bash',
                gateTier: 'red',
                reason: 'Needs network download',
                actionDigest: 'a'.repeat(64),
                displaySummary: 'Bash: npm run verify',
                displayArgs: { command: 'npm run verify' },
                executionMode: 'tool_grant',
                grantState: 'approved',
                createdAt: BASE_NOW - 60_000,
                expiresAt: BASE_NOW + 3_600_000,
            },
        });
        const { deps, controlPlane } = makeDeps([mission]);
        const summary = await runMissionLoopTick(deps);

        expect(controlPlane.acquireLease).toHaveBeenCalledTimes(1);
        expect(summary.sessionsSpawned).toBe(1);
        expect(summary.promptsDispatched).toBe(1);
        const prompt = (deps.dispatchToSession as any).mock.calls[0][1] as string;
        expect(prompt).toContain('apr_reconnect_1');
    });

    it('defers cleanly without errors when another host holds an active lease or server returns 409 lease_stale', async () => {
        const otherHost = makeMission({
            lease: {
                daemonInstanceId: 'dmn_other_host',
                machineId: 'machine-2',
                leaseEpoch: 3,
                acquiredAtServerMs: BASE_NOW - 10_000,
                expiresAtServerMs: BASE_NOW + 80_000,
            },
            machineId: undefined,
        });
        const r1 = makeDeps([otherHost]);
        expect((await runMissionLoopTick(r1.deps)).deferred).toBe(1);
        expect(r1.api.createForMission).not.toHaveBeenCalled();

        const mission = makeMission();
        const r2 = makeDeps([mission]);
        r2.controlPlane.acquireLease.mockRejectedValueOnce(new MissionApiError('lease stale', 409, 'lease_stale'));
        const s2 = await runMissionLoopTick(r2.deps);
        expect(s2.deferred).toBe(1);
        expect(s2.errors).toBe(0);
        // Lease acquisition happens BEFORE ensureWorktree so losing a lease race creates zero orphan worktrees!
        expect(r2.deps.ensureWorktree).not.toHaveBeenCalled();
    });

    it('persists consecutiveTurns across ticks, serves real inter-turn delay once per dispatch, and fires cooldown (closes Fable P1-B & P1-N)', async () => {
        const state = createMissionLoopState();
        let currentNow = BASE_NOW;
        const mission = makeMission({
            sessionId: 'sess_live_1',
            lease: {
                daemonInstanceId: 'dmn_test_1',
                machineId: 'machine-1',
                sessionId: 'sess_live_1',
                leaseEpoch: 1,
                acquiredAtServerMs: BASE_NOW - 5_000,
                expiresAtServerMs: BASE_NOW + 85_000,
            },
            lastLeaseEpoch: 1,
        });
        const { deps, controlPlane } = makeDeps([mission], {
            state,
            now: () => currentNow,
            hasLiveSession: () => true,
            isSessionBusy: () => false,
        });

        // Simulate real server pacing: turn 0 proceeds with 0 delay; turns 1..2 return `delay` (45s); turn 3 triggers `cooldown` (180s).
        controlPlane.checkPacing.mockImplementation(async (input: any) => {
            const ct = input.consecutiveTurns ?? 0;
            if (ct === 0) {
                return {
                    mission,
                    pacingDecision: { decision: 'proceed', delayMs: 0, nextEligibleAt: currentNow, effectiveReserveFloorPct: 15, reason: 'ok' },
                    serverNowMs: currentNow,
                };
            }
            if (ct >= 3) {
                return {
                    mission,
                    pacingDecision: { decision: 'cooldown', delayMs: 180_000, nextEligibleAt: currentNow + 180_000, effectiveReserveFloorPct: 15, reason: 'natural cooldown' },
                    serverNowMs: currentNow,
                };
            }
            return {
                mission,
                pacingDecision: { decision: 'delay', delayMs: 45_000, nextEligibleAt: currentNow + 45_000, effectiveReserveFloorPct: 15, reason: 'human-like jitter' },
                serverNowMs: currentNow,
            };
        });

        // Simulate 25 ticks at 15s intervals (6.25 simulated minutes):
        const dispatchTimesSec: number[] = [];
        let cooldownHit = false;
        for (let tick = 0; tick < 25; tick++) {
            currentNow = BASE_NOW + tick * 15_000;
            const res = await runMissionLoopTick(deps);
            if (res.promptsDispatched > 0) {
                dispatchTimesSec.push(tick * 15);
            }
            if (dispatchTimesSec.length === 3 && state.consecutiveTurns.get(mission.id) === 0) {
                cooldownHit = true;
                break;
            }
        }

        // Turn 1 at 0s, Turn 2 at 45s (after serving 45s delay ONCE), Turn 3 at 90s, then cooldown resets consecutiveTurns -> 0!
        expect(dispatchTimesSec).toEqual([0, 45, 90]);
        expect(cooldownHit).toBe(true);
        expect(state.consecutiveTurns.get(mission.id)).toBe(0);
    });

    it('builds scrubbed prompts carrying handoff snapshots and test-edit reminders', () => {
        const mission = makeMission({
            handoffSnapshots: [{
                id: 'hoff_1',
                at: BASE_NOW,
                fromSessionId: 'sess_old',
                contextPct: 78,
                summary: 'Finished schema update',
                completedItems: ['Wire schema'],
                remainingItems: ['Run full vitest'],
                modifiedFiles: ['src/a.ts'],
            }],
            modifiedTestFiles: ['src/a.test.ts'],
        });
        const prompt = buildMissionPrompt(mission, false);
        expect(prompt).toContain('78% context');
        expect(prompt).toContain('Wire schema');
        expect(prompt).toContain('Run full vitest');
        expect(prompt).toContain('1 test file(s)');
    });

    it('in current_session mode: defers while Hub has busy Workers, respects human grace window, and resumes bound session after restart', async () => {
        let nowMs = BASE_NOW;
        let liveSession = true;
        let busySession = false;
        let busyWorkers = true;
        const dispatched: string[] = [];
        const resumed: string[] = [];
        let spawned = 0;

        const mission = makeMission({
            workspaceMode: 'current_session',
            sessionId: 'sess_hub_live',
            worktreePath: process.cwd(),
            repoPath: process.cwd(),
        });
        const state = createMissionLoopState();
        const api: MissionLoopDeps['api'] = {
            listMissions: async () => [mission],
            wakeMission: async () => mission,
            createForMission: () => ({
                acquireLease: async (inp) => {
                    mission.lease = {
                        daemonInstanceId: inp.daemonInstanceId,
                        machineId: inp.machineId,
                        sessionId: mission.sessionId,
                        leaseEpoch: 1,
                        acquiredAtServerMs: nowMs,
                        expiresAtServerMs: nowMs + 90_000,
                    };
                    return { mission: { ...mission }, serverNowMs: nowMs };
                },
                renewLease: async () => {
                    mission.lease!.expiresAtServerMs = nowMs + 90_000;
                    return { mission: { ...mission }, serverNowMs: nowMs };
                },
                parkForApproval: async () => mission,
                beginExecutingGrant: async () => mission,
                completeExecutingGrant: async () => mission,
                syncProgress: async () => mission,
                checkPacing: async () => ({
                    mission: { ...mission },
                    pacingDecision: {
                        decision: 'proceed',
                        delayMs: 0,
                        nextEligibleAt: nowMs,
                        effectiveReserveFloorPct: 15,
                        reason: 'ok',
                    },
                    serverNowMs: nowMs,
                }),
                transitionStatus: async () => mission,
            }),
        };

        const deps = (): MissionLoopDeps => ({
            api,
            machineId: 'machine-1',
            daemonInstanceId: 'dmn_hub_1',
            now: () => nowMs,
            hasLiveSession: (sid) => liveSession && sid === 'sess_hub_live',
            isSessionBusy: (sid) => busySession && sid === 'sess_hub_live',
            hasBusyChildWorkers: (sid) => busyWorkers && sid === 'sess_hub_live',
            getLocalEngineConcurrency: () => ({
                claude: { live: 1, busy: 0 },
                codex: { live: 0, busy: 0 },
                agy: { live: 0, busy: 0 },
            }),
            ensureBaselineCheckpoint: async () => undefined,
            resumeMissionSession: async (sid) => {
                resumed.push(sid);
                liveSession = true;
                return { ok: true, sessionId: sid };
            },
            spawnMissionSession: async () => {
                spawned += 1;
                return { ok: true, sessionId: 'sess_orphan' };
            },
            dispatchToSession: async (sid, prompt) => {
                dispatched.push(`${sid}:${prompt.slice(0, 40)}`);
                return { delivered: true };
            },
            state,
        });

        // 1. Busy child Worker -> defers cleanly without poking Hub
        const s1 = await runMissionLoopTick(deps());
        expect(s1.promptsDispatched).toBe(0);
        expect(s1.deferred).toBe(1);

        // 2. Worker finishes, human types a turn -> busy then idle -> triggers human grace window
        busyWorkers = false;
        busySession = true;
        nowMs += 15_000;
        await runMissionLoopTick(deps());
        busySession = false;
        nowMs += 15_000;
        const sGrace = await runMissionLoopTick(deps());
        expect(sGrace.promptsDispatched).toBe(0);
        expect(sGrace.deferred).toBe(1);

        // 3. Past human grace window -> dispatches straight into existing live Hub session (zero spawn!)
        nowMs += HUMAN_INTERACTION_GRACE_MS + 1_000;
        const sGo = await runMissionLoopTick(deps());
        expect(sGo.promptsDispatched).toBe(1);
        expect(spawned).toBe(0);
        expect(dispatched[0]).toContain('sess_hub_live:[Yulor Autopilot Mission');

        // 4. Host restart (liveSession = false) -> resumes bound sessionId instead of spawning orphan
        liveSession = false;
        nowMs += 60_000;
        const sResume = await runMissionLoopTick(deps());
        expect(resumed).toEqual(['sess_hub_live']);
        expect(spawned).toBe(0);
        expect(sResume.promptsDispatched).toBe(1);
    });

    it('distinguishes long mission turns (>30s) from human turns, blocks after repeated zero-progress dispatches, and blocks after repeated resume failures', async () => {
        // 1. Long 120s autonomous mission turn must NOT trigger a spurious 45s human grace wait
        let nowMs = BASE_NOW;
        let busySession = false;
        const longMission = makeMission({
            workspaceMode: 'current_session',
            sessionId: 'sess_long_1',
            worktreePath: process.cwd(),
            repoPath: process.cwd(),
        });
        const state1 = createMissionLoopState();
        const { deps: d1, controlPlane: cp1 } = makeDeps([longMission], {
            state: state1,
            now: () => nowMs,
            hasLiveSession: () => true,
            isSessionBusy: () => busySession,
        });
        // Dispatch Turn 1 at t=0
        expect((await runMissionLoopTick(d1)).promptsDispatched).toBe(1);
        // Session stays busy for 120s (well beyond 30s) on our autonomous turn
        busySession = true;
        for (let step = 1; step <= 8; step++) {
            nowMs = BASE_NOW + step * 15_000;
            const s = await runMissionLoopTick(d1);
            expect(s.deferred).toBe(1);
        }
        // Mission turn completes at t=135s and increments usedTurns -> next tick dispatches immediately (no 45s human grace wait!)
        busySession = false;
        longMission.budget.usedTurns = 1;
        nowMs = BASE_NOW + 135_000;
        expect((await runMissionLoopTick(d1)).promptsDispatched).toBe(1);
        expect(cp1.transitionStatus).not.toHaveBeenCalled();

        // 2. Stall watchdog: repeated zero-progress dispatches transition to `blocked`
        let stallNow = BASE_NOW;
        const stallMission = makeMission({
            workspaceMode: 'current_session',
            sessionId: 'sess_stall_1',
            worktreePath: process.cwd(),
            repoPath: process.cwd(),
        });
        const state2 = createMissionLoopState();
        const { deps: d2, controlPlane: cp2 } = makeDeps([stallMission], {
            state: state2,
            now: () => stallNow,
            hasLiveSession: () => true,
            isSessionBusy: () => false,
        });
        for (let i = 0; i < MAX_CONSECUTIVE_ZERO_PROGRESS_DISPATCHES; i++) {
            stallNow = BASE_NOW + i * 20_000;
            expect((await runMissionLoopTick(d2)).promptsDispatched).toBe(1);
        }
        // After the 4th dispatch finishes with usedTurns still 0, watchdog transitions mission to `blocked`
        stallNow = BASE_NOW + MAX_CONSECUTIVE_ZERO_PROGRESS_DISPATCHES * 20_000;
        const blockedSummary = await runMissionLoopTick(d2);
        expect(blockedSummary.promptsDispatched).toBe(0);
        expect(cp2.transitionStatus).toHaveBeenCalledWith(expect.objectContaining({ nextStatus: 'blocked' }));

        // 3. Repeated resumeMissionSession failures transition to `blocked`
        const resumeMission = makeMission({
            workspaceMode: 'current_session',
            sessionId: 'sess_dead_1',
            worktreePath: process.cwd(),
            repoPath: process.cwd(),
        });
        const state3 = createMissionLoopState();
        const { deps: d3, controlPlane: cp3 } = makeDeps([resumeMission], {
            state: state3,
            now: () => BASE_NOW,
            hasLiveSession: () => false,
            resumeMissionSession: async () => ({ ok: false, error: 'Session no longer exists on host' }),
        });
        for (let i = 0; i < MAX_CONSECUTIVE_RESUME_FAILURES; i++) {
            const s = await runMissionLoopTick(d3);
            expect(s.errors).toBe(1);
        }
        expect(cp3.transitionStatus).toHaveBeenCalledWith(expect.objectContaining({ nextStatus: 'blocked' }));
    });
});
