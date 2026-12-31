import { describe, it, expect, vi, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import {
    pickTargetMachineFromMatches,
    registerOrchestrationSpawnRoutes,
    type OrchestrationSpawnRouteDeps,
    type ResolvedTargetMachine,
} from './orchestrationSpawnRoutes';
import { reserveChildSlot } from './specialists/leadPolicy';
import { AccessError } from './access/policy';

function makeApp(overrides?: Partial<OrchestrationSpawnRouteDeps>) {
    const app = Fastify();
    const callOwnerMachineRpc = vi.fn<OrchestrationSpawnRouteDeps['callOwnerMachineRpc']>(async (_owner, _mid, method, payload) => {
        if (method === 'resume-happy-session') {
            return { type: 'success', sessionId: String(payload.sessionId) };
        }
        return {
            type: 'success',
            sessionId: 'sess-remote-1',
            directory: typeof payload.directory === 'string' ? payload.directory : '/home/dev/repo',
            ...(payload.isolation === 'worktree'
                ? { worktreeBranch: (payload.worktreeBranch as string) || 'lmc/wt/review', worktreeHeadSha: 'abc1234' }
                : {}),
        };
    });
    const createSharedWorker = vi.fn<OrchestrationSpawnRouteDeps['createSharedWorker']>(async () => ({ sessionId: 'sess-shared-1' }));
    const resumeSharedWorker = vi.fn<OrchestrationSpawnRouteDeps['resumeSharedWorker']>(async (input) => ({ sessionId: input.sessionId }));

    const deps: OrchestrationSpawnRouteDeps = {
        origin: 'https://yulor.example.com',
        verifyToken: async (token) => {
            if (token === 'owner-device-token') return { userId: 'acct-owner', kind: 'device' };
            if (token === 'member-session-token') {
                return {
                    userId: 'acct-member',
                    kind: 'session',
                    extras: { sessionId: 'hub-member-1', machineId: 'machine-a' },
                };
            }
            return null;
        },
        loadAccount: async (userId) => ({ id: userId, enabled: true }),
        loadHubSession: async (actorId, hubSessionId) => {
            if (hubSessionId === 'hub-1' && actorId === 'acct-owner') return { id: 'hub-1', role: 'hub' };
            if (hubSessionId === 'worker-1' && actorId === 'acct-owner') return { id: 'worker-1', role: 'worker' };
            if (hubSessionId === 'hub-member-1' && actorId === 'acct-member') return { id: 'hub-member-1', role: 'hub', sharedProject: 'proj-alpha' };
            return null;
        },
        resolveTargetMachine: async (actorId, actorKind, wanted) => {
            if (actorKind !== 'session' && actorId === 'acct-owner' && (wanted === 'host-b' || wanted === 'mid-host-b')) {
                return {
                    kind: 'owner',
                    machineId: 'mid-host-b',
                    machineName: 'linux-worker-02',
                    ownerId: 'acct-owner',
                    hasEncryptionKey: true,
                };
            }
            if (actorKind !== 'session' && actorId === 'acct-owner' && wanted === 'legacy-box') {
                return {
                    kind: 'owner',
                    machineId: 'mid-legacy',
                    machineName: 'legacy-box',
                    ownerId: 'acct-owner',
                    hasEncryptionKey: false,
                };
            }
            if (actorId === 'acct-member' && wanted === 'host-b') {
                return {
                    kind: 'shared',
                    machineId: 'mid-host-b',
                    machineName: 'linux-worker-02',
                    ownerId: 'acct-owner',
                    hasEncryptionKey: true,
                };
            }
            return null;
        },
        checkResumeSession: async (actorId, resumeSessionId) => {
            if (resumeSessionId === 'sess-old-host-b' && actorId === 'acct-owner') {
                return { exists: true, machineId: 'mid-host-b', workerHubSessionId: 'hub-1' };
            }
            if (resumeSessionId === 'sess-old-member-host-b' && actorId === 'acct-member') {
                return { exists: true, machineId: 'mid-host-b', isSharedDevice: true, workerHubSessionId: 'hub-member-1' };
            }
            if (resumeSessionId === 'sess-foreign-hub') {
                return { exists: true, machineId: 'mid-host-b', workerHubSessionId: 'hub-other' };
            }
            if (resumeSessionId === 'sess-not-a-worker') {
                return { exists: true, machineId: 'mid-host-b' };
            }
            if (resumeSessionId === 'sess-other-host') {
                return { exists: true, machineId: 'mid-other', workerHubSessionId: 'hub-1' };
            }
            return { exists: false };
        },
        callOwnerMachineRpc,
        createSharedWorker,
        resumeSharedWorker,
        ...overrides,
    };
    registerOrchestrationSpawnRoutes(app, deps);
    return { app, callOwnerMachineRpc, createSharedWorker, resumeSharedWorker };
}

describe('POST /v1/lmc/orchestration/spawn-worker', () => {
    const apps: FastifyInstance[] = [];
    afterEach(async () => {
        while (apps.length) {
            await apps.pop()!.close();
        }
    });

    const basePayload = {
        hubSessionId: 'hub-1',
        machine: 'host-b',
        directory: '/home/dev/repo',
        agent: 'claude',
        model: 'claude-opus-5-5',
        effort: 'high',
        permissionMode: 'bypassPermissions',
        title: '【评审】cross-machine',
    };

    it('confines specialist spawns to two reserved child slots, without falling through to human launch paths', async () => {
        const slots: string[] = [];
        const lead = { sessionId: 'lead', machineId: 'host-a', specialistService: true,
            specialistId: 'sp_abcdefgh', specialistRunId: 'sr_abcdefghij', allowChildWorkers: true };
        const { app, callOwnerMachineRpc, createSharedWorker } = makeApp({
            verifyToken: async token => ({ kind: 'session', userId: 'service', extras:
                token === 'child' ? { ...lead, sessionId: 'child', specialistChildWorker: true, parentSessionId: 'lead' }
                    : { ...lead, allowChildWorkers: token === 'lead' } }),
            spawnSpecialistChild: async (scope, accountId, input) => {
                expect(accountId).toBe('service');
                slots.push(reserveChildSlot(scope.sessionId, slots));
                return { type: 'success', sessionId: `child-${slots.length}`, machineId: input.machine,
                    machineName: input.machine, resumed: false };
            },
        });
        apps.push(app);
        const spawn = (token: string, hubSessionId: string, extra = {}) => app.inject({
            method: 'POST', url: '/v1/lmc/orchestration/spawn-worker',
            headers: { authorization: `Bearer ${token}` }, payload: { ...basePayload, permissionMode: 'default', hubSessionId, ...extra },
        });
        expect((await spawn('ordinary', 'lead')).statusCode).toBe(403);
        expect((await spawn('lead', 'other')).statusCode).toBe(403);
        expect((await spawn('lead', 'lead', { resumeSessionId: 'other' })).statusCode).toBe(403);
        const recursion = await spawn('child', 'child');
        expect(recursion.statusCode).toBe(403);
        expect(recursion.json().code).toBe('worker_recursion_forbidden');
        const responses = await Promise.all(Array.from({ length: 3 }, () => spawn('lead', 'lead')));
        expect(responses.map(r => r.statusCode).sort()).toEqual([200, 200, 429]);
        expect(responses.find(r => r.statusCode === 429)?.json().code).toBe('child_worker_limit_reached');
        slots.shift();
        expect((await spawn('lead', 'lead')).statusCode).toBe(200);
        expect(callOwnerMachineRpc).not.toHaveBeenCalled();
        expect(createSharedWorker).not.toHaveBeenCalled();
    });

    it('spawns a fresh worker directly on an owner remote machine with approvedNewDirectoryCreation=false and worktree metadata', async () => {
        const { app, callOwnerMachineRpc } = makeApp();
        apps.push(app);
        const res = await app.inject({
            method: 'POST',
            url: '/v1/lmc/orchestration/spawn-worker',
            headers: { authorization: 'Bearer owner-device-token' },
            payload: { ...basePayload, isolation: 'worktree', worktreeBranch: 'lmc/wt/review', worktreeName: 'review' },
        });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({
            type: 'success',
            sessionId: 'sess-remote-1',
            machineId: 'mid-host-b',
            machineName: 'linux-worker-02',
            resumed: false,
            directory: '/home/dev/repo',
            worktreeBranch: 'lmc/wt/review',
            worktreeHeadSha: 'abc1234',
        });
        expect(callOwnerMachineRpc).toHaveBeenCalledWith(
            'acct-owner',
            'mid-host-b',
            'spawn-happy-session',
            expect.objectContaining({
                directory: '/home/dev/repo',
                approvedNewDirectoryCreation: false,
                agent: 'claude',
                modelMode: 'claude-opus-5-5',
                effortLevel: 'high',
                hubSessionId: 'hub-1',
                isolation: 'worktree',
                worktreeBranch: 'lmc/wt/review',
                worktreeName: 'review',
            }),
            expect.any(Number),
        );
    });

    it('surfaces 409 directory_unavailable when remote daemon requests directory creation approval', async () => {
        const { app } = makeApp({
            callOwnerMachineRpc: async () => ({ type: 'requestToApproveDirectoryCreation', directory: '/home/dev/typo' }),
        });
        apps.push(app);
        const res = await app.inject({
            method: 'POST',
            url: '/v1/lmc/orchestration/spawn-worker',
            headers: { authorization: 'Bearer owner-device-token' },
            payload: { ...basePayload, directory: '/home/dev/typo' },
        });
        expect(res.statusCode).toBe(409);
        expect(res.json()).toMatchObject({ code: 'directory_unavailable' });
    });

    it('wakes an archived remote worker bound to the hub with effort forwarded and avoids fresh spawn', async () => {
        const { app, callOwnerMachineRpc } = makeApp();
        apps.push(app);
        const res = await app.inject({
            method: 'POST',
            url: '/v1/lmc/orchestration/spawn-worker',
            headers: { authorization: 'Bearer owner-device-token' },
            payload: { ...basePayload, resumeSessionId: 'sess-old-host-b' },
        });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({
            type: 'success',
            sessionId: 'sess-old-host-b',
            machineId: 'mid-host-b',
            machineName: 'linux-worker-02',
            resumed: true,
        });
        expect(callOwnerMachineRpc).toHaveBeenCalledTimes(1);
        expect(callOwnerMachineRpc).toHaveBeenCalledWith(
            'acct-owner',
            'mid-host-b',
            'resume-happy-session',
            { sessionId: 'sess-old-host-b', model: 'claude-opus-5-5', effort: 'high', permissionMode: 'bypassPermissions' },
            45_000,
        );
    });

    it('never falls through to fresh spawn when resume times out (prevents duplicate live workers)', async () => {
        const callOwnerMachineRpc = vi.fn<OrchestrationSpawnRouteDeps['callOwnerMachineRpc']>(async () => {
            throw new AccessError(504, 'rpc_timeout', '目标设备响应超时');
        });
        const { app } = makeApp({ callOwnerMachineRpc });
        apps.push(app);

        const res = await app.inject({
            method: 'POST',
            url: '/v1/lmc/orchestration/spawn-worker',
            headers: { authorization: 'Bearer owner-device-token' },
            payload: { ...basePayload, resumeSessionId: 'sess-old-host-b' },
        });
        expect(res.statusCode).toBe(504);
        expect(res.json().code).toBe('rpc_timeout');
        expect(callOwnerMachineRpc).toHaveBeenCalledTimes(1);
    });

    it('falls back to fresh spawn on definitive non-concurrency daemon refusal when resumeOnly=false, and stops when resumeOnly=true', async () => {
        const callOwnerMachineRpc = vi.fn<OrchestrationSpawnRouteDeps['callOwnerMachineRpc']>(async (_o, _m, method) => {
            if (method === 'resume-happy-session') return { error: 'Session not tracked by this daemon' };
            return { type: 'success', sessionId: 'sess-replacement-1', directory: '/home/dev/repo' };
        });
        const { app } = makeApp({ callOwnerMachineRpc });
        apps.push(app);

        const resFallback = await app.inject({
            method: 'POST',
            url: '/v1/lmc/orchestration/spawn-worker',
            headers: { authorization: 'Bearer owner-device-token' },
            payload: { ...basePayload, resumeSessionId: 'sess-old-host-b' },
        });
        expect(resFallback.statusCode).toBe(200);
        expect(resFallback.json()).toMatchObject({ sessionId: 'sess-replacement-1', resumed: false });

        callOwnerMachineRpc.mockClear();
        const resResumeOnly = await app.inject({
            method: 'POST',
            url: '/v1/lmc/orchestration/spawn-worker',
            headers: { authorization: 'Bearer owner-device-token' },
            payload: { ...basePayload, resumeSessionId: 'sess-old-host-b', resumeOnly: true },
        });
        expect(resResumeOnly.statusCode).toBe(409);
        expect(resResumeOnly.json()).toMatchObject({ code: 'resume_failed' });
        expect(callOwnerMachineRpc).toHaveBeenCalledTimes(1);
    });

    it('enforces single overall deadline and deduplicates owner spawns by requestId', async () => {
        // Dedupe test
        const { app, callOwnerMachineRpc } = makeApp();
        apps.push(app);
        const [r1, r2] = await Promise.all([
            app.inject({
                method: 'POST',
                url: '/v1/lmc/orchestration/spawn-worker',
                headers: { authorization: 'Bearer owner-device-token' },
                payload: { ...basePayload, requestId: 'req-dedupe-1' },
            }),
            app.inject({
                method: 'POST',
                url: '/v1/lmc/orchestration/spawn-worker',
                headers: { authorization: 'Bearer owner-device-token' },
                payload: { ...basePayload, requestId: 'req-dedupe-1' },
            }),
        ]);
        expect(r1.statusCode).toBe(200);
        expect(r2.statusCode).toBe(200);
        expect(r1.json().sessionId).toBe(r2.json().sessionId);
        expect(callOwnerMachineRpc).toHaveBeenCalledTimes(1);

        // Deadline exhaustion between resume refusal and spawn -> returns 504 without starting fresh spawn
        let fakeNow = 1_000_000;
        const rpcSlow = vi.fn<OrchestrationSpawnRouteDeps['callOwnerMachineRpc']>(async (_o, _m, method) => {
            if (method === 'resume-happy-session') {
                fakeNow += 92_000; // Only 3s left (< MIN_SPAWN_REMAINING_MS)
                return { error: 'Session not tracked' };
            }
            return { type: 'success', sessionId: 'should-not-run' };
        });
        const { app: appDeadline } = makeApp({ callOwnerMachineRpc: rpcSlow, now: () => fakeNow });
        apps.push(appDeadline);
        const deadlineRes = await appDeadline.inject({
            method: 'POST',
            url: '/v1/lmc/orchestration/spawn-worker',
            headers: { authorization: 'Bearer owner-device-token' },
            payload: { ...basePayload, resumeSessionId: 'sess-old-host-b' },
        });
        expect(deadlineRes.statusCode).toBe(504);
        expect(deadlineRes.json().code).toBe('rpc_timeout');
        expect(rpcSlow).toHaveBeenCalledTimes(1);
    });

    it('rejects resuming any session not bound to the caller hub (403 resume_hub_mismatch)', async () => {
        const { app, callOwnerMachineRpc, resumeSharedWorker } = makeApp();
        apps.push(app);

        for (const sid of ['sess-foreign-hub', 'sess-not-a-worker']) {
            const ownerRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/orchestration/spawn-worker',
                headers: { authorization: 'Bearer owner-device-token' },
                payload: { ...basePayload, resumeSessionId: sid },
            });
            expect(ownerRes.statusCode).toBe(403);
            expect(ownerRes.json().code).toBe('resume_hub_mismatch');

            const memberRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/orchestration/spawn-worker',
                headers: { authorization: 'Bearer member-session-token' },
                payload: { ...basePayload, hubSessionId: 'hub-member-1', resumeSessionId: sid },
            });
            expect(memberRes.statusCode).toBe(403);
            expect(memberRes.json().code).toBe('resume_hub_mismatch');
        }
        expect(callOwnerMachineRpc).not.toHaveBeenCalled();
        expect(resumeSharedWorker).not.toHaveBeenCalled();
    });

    it('never falls back to fresh spawn when resume hits concurrency_limit', async () => {
        const callOwnerMachineRpc = vi.fn<OrchestrationSpawnRouteDeps['callOwnerMachineRpc']>(async () => ({
            error: '[CONCURRENCY_LIMIT:machine:4/4] 该设备当前已达并发上限',
        }));
        const { app } = makeApp({ callOwnerMachineRpc });
        apps.push(app);
        const res = await app.inject({
            method: 'POST',
            url: '/v1/lmc/orchestration/spawn-worker',
            headers: { authorization: 'Bearer owner-device-token' },
            payload: { ...basePayload, resumeSessionId: 'sess-old-host-b' },
        });
        expect(res.statusCode).toBe(409);
        expect(res.json()).toMatchObject({
            code: 'concurrency_limit',
            concurrency: { scope: 'machine', current: 4, limit: 4 },
        });
        expect(callOwnerMachineRpc).toHaveBeenCalledTimes(1);
    });

    it('blocks worker sub-delegation, rejects invalid tokens/branches, and returns account_key_unavailable for legacy machines', async () => {
        const { app } = makeApp();
        apps.push(app);

        const workerRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/orchestration/spawn-worker',
            headers: { authorization: 'Bearer owner-device-token' },
            payload: { ...basePayload, hubSessionId: 'worker-1' },
        });
        expect(workerRes.statusCode).toBe(403);
        expect(workerRes.json().code).toBe('worker_cannot_spawn');

        const legacyRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/orchestration/spawn-worker',
            headers: { authorization: 'Bearer owner-device-token' },
            payload: { ...basePayload, machine: 'legacy-box' },
        });
        expect(legacyRes.statusCode).toBe(409);
        expect(legacyRes.json().code).toBe('account_key_unavailable');

        for (const badBranch of ['--upload-pack=evil', 'lmc/../escape', 'lmc//bad', 'lmc/bad.lock', 'lmc@{0}']) {
            const badBranchRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/orchestration/spawn-worker',
                headers: { authorization: 'Bearer owner-device-token' },
                payload: { ...basePayload, isolation: 'worktree', worktreeBranch: badBranch },
            });
            expect(badBranchRes.statusCode).toBe(400);
        }

        const noAuthRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/orchestration/spawn-worker',
            payload: basePayload,
        });
        expect(noAuthRes.statusCode).toBe(401);
    });

    it('enforces session-token hub scope, omits arbitrary directory on shared spawn, and never falls back on shared resume timeout', async () => {
        const { app, callOwnerMachineRpc, createSharedWorker, resumeSharedWorker } = makeApp();
        apps.push(app);

        const wrongHub = await app.inject({
            method: 'POST',
            url: '/v1/lmc/orchestration/spawn-worker',
            headers: { authorization: 'Bearer member-session-token' },
            payload: { ...basePayload, hubSessionId: 'hub-other' },
        });
        expect(wrongHub.statusCode).toBe(403);
        expect(wrongHub.json().code).toBe('hub_scope_mismatch');

        const wtDenied = await app.inject({
            method: 'POST',
            url: '/v1/lmc/orchestration/spawn-worker',
            headers: { authorization: 'Bearer member-session-token' },
            payload: { ...basePayload, hubSessionId: 'hub-member-1', isolation: 'worktree' },
        });
        expect(wtDenied.statusCode).toBe(400);
        expect(wtDenied.json().code).toBe('worktree_unsupported');

        const sharedOk = await app.inject({
            method: 'POST',
            url: '/v1/lmc/orchestration/spawn-worker',
            headers: { authorization: 'Bearer member-session-token' },
            payload: { ...basePayload, hubSessionId: 'hub-member-1' },
        });
        expect(sharedOk.statusCode).toBe(200);
        expect(sharedOk.json()).toEqual({
            type: 'success',
            sessionId: 'sess-shared-1',
            machineId: 'mid-host-b',
            machineName: 'linux-worker-02',
            resumed: false,
        });
        expect(sharedOk.json().directory).toBeUndefined();
        expect(createSharedWorker).toHaveBeenCalledWith(expect.objectContaining({
            actorId: 'acct-member',
            machineId: 'mid-host-b',
            project: 'proj-alpha',
            hubSessionId: 'hub-member-1',
            sessionRole: 'worker',
        }));
        expect(callOwnerMachineRpc).not.toHaveBeenCalled();

        // Shared member remote resume passes hubSessionId
        const sharedResume = await app.inject({
            method: 'POST',
            url: '/v1/lmc/orchestration/spawn-worker',
            headers: { authorization: 'Bearer member-session-token' },
            payload: { ...basePayload, hubSessionId: 'hub-member-1', resumeSessionId: 'sess-old-member-host-b', resumeOnly: true },
        });
        expect(sharedResume.statusCode).toBe(200);
        expect(sharedResume.json()).toMatchObject({ sessionId: 'sess-old-member-host-b', resumed: true });
        expect(resumeSharedWorker).toHaveBeenCalledWith(expect.objectContaining({ hubSessionId: 'hub-member-1', sessionRole: 'worker' }));

        // Shared resume timeout must NOT fall through to createSharedWorker
        createSharedWorker.mockClear();
        resumeSharedWorker.mockRejectedValueOnce(new AccessError(504, 'start_timeout', '宿主机启动会话超时'));
        const sharedTimeout = await app.inject({
            method: 'POST',
            url: '/v1/lmc/orchestration/spawn-worker',
            headers: { authorization: 'Bearer member-session-token' },
            payload: { ...basePayload, hubSessionId: 'hub-member-1', resumeSessionId: 'sess-old-member-host-b' },
        });
        expect(sharedTimeout.statusCode).toBe(504);
        expect(createSharedWorker).not.toHaveBeenCalled();

        // Shared resume hitting device_forbidden or engine_forbidden falls through cleanly to fresh spawn when !resumeOnly
        for (const revokedCode of ['device_forbidden', 'engine_forbidden'] as const) {
            createSharedWorker.mockClear();
            resumeSharedWorker.mockRejectedValueOnce(new AccessError(403, revokedCode, '设备或引擎权限已调整'));
            const recovered = await app.inject({
                method: 'POST',
                url: '/v1/lmc/orchestration/spawn-worker',
                headers: { authorization: 'Bearer member-session-token' },
                payload: { ...basePayload, hubSessionId: 'hub-member-1', resumeSessionId: 'sess-old-member-host-b' },
            });
            expect(recovered.statusCode).toBe(200);
            expect(recovered.json()).toMatchObject({ type: 'success', resumed: false });
            expect(createSharedWorker).toHaveBeenCalledTimes(1);

            // resumeOnly: true stays fail-closed even on device_forbidden / engine_forbidden
            createSharedWorker.mockClear();
            resumeSharedWorker.mockRejectedValueOnce(new AccessError(403, revokedCode, '设备或引擎权限已调整'));
            const strictFail = await app.inject({
                method: 'POST',
                url: '/v1/lmc/orchestration/spawn-worker',
                headers: { authorization: 'Bearer member-session-token' },
                payload: { ...basePayload, hubSessionId: 'hub-member-1', resumeSessionId: 'sess-old-member-host-b', resumeOnly: true },
            });
            expect(strictFail.statusCode).toBe(403);
            expect(createSharedWorker).not.toHaveBeenCalled();
        }
    });

    it('rejects ambiguous duplicate machine names even when all candidates are offline', async () => {
        const candidates: ResolvedTargetMachine[] = [
            { kind: 'owner', machineId: 'm-1', machineName: 'devbox', ownerId: 'acct-owner', hasEncryptionKey: true },
            { kind: 'owner', machineId: 'm-2', machineName: 'devbox', ownerId: 'acct-owner', hasEncryptionKey: true },
        ];
        // Exactly 1 online -> picks that one
        const oneOnline = await pickTargetMachineFromMatches('devbox', candidates, async (m) => m.machineId === 'm-2');
        expect(oneOnline?.machineId).toBe('m-2');

        // Both offline -> throws ambiguous_machine instead of returning matches[0]
        await expect(
            pickTargetMachineFromMatches('devbox', candidates, async () => false),
        ).rejects.toMatchObject({ status: 409, code: 'ambiguous_machine' });

        // Both online -> throws ambiguous_machine
        await expect(
            pickTargetMachineFromMatches('devbox', candidates, async () => true),
        ).rejects.toMatchObject({ status: 409, code: 'ambiguous_machine' });
    });

    it('surfaces machine_offline cleanly when target daemon is disconnected', async () => {
        const { app } = makeApp({
            callOwnerMachineRpc: async () => {
                throw new AccessError(503, 'machine_offline', '目标设备当前离线或 Agent 未连接');
            },
        });
        apps.push(app);
        const res = await app.inject({
            method: 'POST',
            url: '/v1/lmc/orchestration/spawn-worker',
            headers: { authorization: 'Bearer owner-device-token' },
            payload: basePayload,
        });
        expect(res.statusCode).toBe(503);
        expect(res.json()).toMatchObject({ code: 'machine_offline' });
    });
});
