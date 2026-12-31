import { createHash, createHmac } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canonicalizeMissionActionDigestInput } from 'lmc-wire';
import { allowsRuntimeHttp } from '../access/runtimeScope';
import { isDmOnlyCommand } from '../access/dingtalk/botBridge';
import { computeEffectiveReserveFloorPct, computeNonClockAlignedResumeAt } from './pacingScheduler';
import { registerMissionRoutes } from './routes';
import { missionStore } from './store';

function sha256Hex(payload: string): string {
    return createHash('sha256').update(payload).digest('hex');
}

function walkSourceFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name === 'generated' || entry.name === 'node_modules') continue;
            out.push(...walkSourceFiles(full));
        } else if (entry.name.endsWith('.ts') && !/\.(spec|test)\.ts$/.test(entry.name) && entry.name !== 'testkit.ts') {
            out.push(full);
        }
    }
    return out;
}

describe('Phase B0-1 Autopilot Missions control plane & security gates', () => {
    const prevDataDir = process.env.DATA_DIR;
    let tempDir = '';

    beforeEach(() => {
        tempDir = mkdtempSync(join(tmpdir(), 'lmc-missions-test-'));
        process.env.DATA_DIR = tempDir;
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    });

    it('redeems an overnight offline Web approval cleanly after leaseEpoch increments on host wake', () => {
        const t0 = 1_700_000_000_000;
        const draft = missionStore.createDraft('acct_a', {
            title: 'Overnight fix',
            goal: 'Fix parser and push branch after review',
            isolationTier: 'tier_a_linux_bwrap',
            autonomyLevel: 'balanced',
            engine: 'codex',
        }, t0);
        expect(draft.status).toBe('draft');

        const started = missionStore.startMission('acct_a', draft.id, 'acct_a', { now: t0 + 1_000 });
        expect(started.status).toBe('running');
        expect(started.startedViaWebAt).toBe(t0 + 1_000);

        // Epoch 1 acquired by host daemon
        const leased1 = missionStore.acquireLease('acct_a', draft.id, {
            daemonInstanceId: 'daemon-1',
            machineId: 'mach-1',
            leaseTtlMs: 60_000,
            now: t0 + 2_000,
        });
        expect(leased1.lease?.leaseEpoch).toBe(1);

        // Host computes actionDigest WITHOUT leaseEpoch and parks Red-Gate push
        const approvalId = 'apr_overnight_01';
        const actionDigest = sha256Hex(canonicalizeMissionActionDigestInput({
            missionId: draft.id,
            approvalId,
            toolName: 'git_push',
            normalizedArgs: { remote: 'origin', branch: 'feat/fix' },
            cwd: '/workspace/demo',
            targetRef: 'origin/feat/fix',
        }));

        const parked = missionStore.parkForApproval('acct_a', draft.id, {
            daemonInstanceId: 'daemon-1',
            expectedEpoch: 1,
            approvalId,
            toolName: 'git_push',
            reason: 'Remote branch push requires human approval',
            actionDigest,
            displaySummary: 'git push origin feat/fix (Bearer secret_token_1234567890)',
            displayArgs: { remote: 'origin', branch: 'feat/fix', apiKey: 'sk-proj-secret123456789012345' },
            targetRef: 'origin/feat/fix',
            executionMode: 'control_plane_git',
        }, t0 + 3_000);
        expect(parked.status).toBe('awaiting_approval');
        // Secrets must be scrubbed before server persistence
        expect(parked.pendingApproval?.displaySummary).not.toContain('secret_token_1234567890');
        expect(parked.pendingApproval?.displayArgs.apiKey).toBe('[REDACTED]');

        // Laptop sleeps 4 hours: lease epoch 1 is expired when human approves from phone Web!
        const tMorning = t0 + 4 * 3600_000;
        const approvedOffline = missionStore.approvePending('acct_a', draft.id, 'acct_a', {
            approvalId,
            note: 'Looks good, ship it',
            now: tMorning,
        });
        expect(approvedOffline.pendingApproval?.grantState).toBe('approved');
        expect(approvedOffline.status).toBe('paused');
        expect(approvedOffline.pauseReason).toBe('awaiting_host_reconnect');

        // Laptop wakes up with a new daemon instance: acquires epoch 2, automatically resumes to consume approved grant
        const leased2 = missionStore.acquireLease('acct_a', draft.id, {
            daemonInstanceId: 'daemon-2',
            machineId: 'mach-1',
            leaseTtlMs: 90_000,
            now: tMorning + 5_000,
        });
        expect(leased2.lease?.leaseEpoch).toBe(2);
        expect(leased2.status).toBe('running');
        expect(leased2.pendingApproval?.grantState).toBe('approved');

        // Stale epoch 1 daemon is fenced out
        expect(() => missionStore.beginExecutingGrant('acct_a', draft.id, {
            daemonInstanceId: 'daemon-1',
            expectedEpoch: 1,
            approvalId,
            actionDigest,
            now: tMorning + 6_000,
        })).toThrow(/租约/);

        // Wrong actionDigest is rejected
        expect(() => missionStore.beginExecutingGrant('acct_a', draft.id, {
            daemonInstanceId: 'daemon-2',
            expectedEpoch: 2,
            approvalId,
            actionDigest: '0'.repeat(64),
            now: tMorning + 6_000,
        })).toThrow(/摘要不一致/);

        // New daemon at epoch 2 redeems the grant cleanly (actionDigest matches across epoch change!)
        const executing = missionStore.beginExecutingGrant('acct_a', draft.id, {
            daemonInstanceId: 'daemon-2',
            expectedEpoch: 2,
            approvalId,
            actionDigest,
            now: tMorning + 6_000,
        });
        expect(executing.pendingApproval?.grantState).toBe('executing');

        const consumed = missionStore.completeExecutingGrant('acct_a', draft.id, {
            daemonInstanceId: 'daemon-2',
            expectedEpoch: 2,
            approvalId,
            remoteCheckNote: 'pushed sha abc1234',
            now: tMorning + 7_000,
        });
        expect(consumed.pendingApproval?.grantState).toBe('consumed');

        // Single-use grant cannot be replayed
        expect(() => missionStore.beginExecutingGrant('acct_a', draft.id, {
            daemonInstanceId: 'daemon-2',
            expectedEpoch: 2,
            approvalId,
            actionDigest,
            now: tMorning + 8_000,
        })).toThrow(/consumed/);
    });

    it('never auto-replays a grant interrupted in executing state and forces manual verification on resume', () => {
        const t0 = 1_700_000_000_000;
        const m = missionStore.createDraft('acct_a', { title: 'Push task', goal: 'Push safely' }, t0);
        missionStore.startMission('acct_a', m.id, 'acct_a', { now: t0 + 100 });
        missionStore.acquireLease('acct_a', m.id, { daemonInstanceId: 'daemon-crash-1', machineId: 'm1', leaseTtlMs: 30_000, now: t0 + 200 });
        const digest = sha256Hex('test-digest');
        missionStore.parkForApproval('acct_a', m.id, {
            daemonInstanceId: 'daemon-crash-1',
            expectedEpoch: 1,
            approvalId: 'apr_crash_01',
            toolName: 'git_push',
            reason: 'Remote push',
            actionDigest: digest,
            displaySummary: 'git push',
        }, t0 + 300);
        missionStore.approvePending('acct_a', m.id, 'acct_a', { approvalId: 'apr_crash_01', now: t0 + 400 });
        missionStore.beginExecutingGrant('acct_a', m.id, {
            daemonInstanceId: 'daemon-crash-1',
            expectedEpoch: 1,
            approvalId: 'apr_crash_01',
            actionDigest: digest,
            now: t0 + 500,
        });

        // Daemon 1 crashes mid-execution; after lease TTL expires, daemon 2 acquires epoch 2
        const recovered = missionStore.acquireLease('acct_a', m.id, {
            daemonInstanceId: 'daemon-crash-2',
            machineId: 'm1',
            leaseTtlMs: 60_000,
            now: t0 + 40_000,
        });
        expect(recovered.status).toBe('paused');
        expect(recovered.pauseReason).toBe('unknown_remote_outcome');
        expect(recovered.pendingApproval?.grantState).toBe('executing');

        // Plain resume without explicit acknowledgement is refused
        expect(() => missionStore.resumeMission('acct_a', m.id, 'acct_a', { now: t0 + 41_000 }))
            .toThrow(/远端结果/);

        // Explicit acknowledgement seals the executing grant and resumes safely
        const resumed = missionStore.resumeMission('acct_a', m.id, 'acct_a', {
            acknowledgeUnknownOutcome: true,
            note: 'Verified via git ls-remote',
            now: t0 + 42_000,
        });
        expect(resumed.status).toBe('running');
        expect(resumed.pendingApproval?.grantState).toBe('consumed');
    });

    it('enforces Tier-B restrictions, draft non-auto-start, independent handoffSnapshots, and test-file review trigger', () => {
        const t0 = 1_700_000_000_000;
        // Tier-B forbids high_autonomy & webhook trigger
        expect(() => missionStore.createDraft('acct_a', {
            title: 'Bad tier B',
            goal: 'Should reject',
            isolationTier: 'tier_b_process_env',
            autonomyLevel: 'high_autonomy',
        }, t0)).toThrow(/high_autonomy/);

        expect(() => missionStore.createDraft('acct_a', {
            title: 'Bad webhook',
            goal: 'Should reject',
            isolationTier: 'tier_b_process_env',
            schedule: { kind: 'webhook', webhookEnabled: true },
        }, t0)).toThrow(/Webhook/);

        // Schedules/Webhooks NEVER start a draft mission
        const draft = missionStore.createDraft('acct_a', {
            title: 'Draft from DingTalk',
            goal: 'Wait for web start',
            isolationTier: 'tier_a_linux_bwrap',
            createdByChannel: 'dingtalk_dm',
        }, t0);
        expect(() => missionStore.wakeScheduledMission('acct_a', draft.id, 'schedule', t0 + 1000))
            .toThrow(/草稿/);

        // Handoff snapshots stay intact even after 85 journal entries roll over
        missionStore.startMission('acct_a', draft.id, 'acct_a', { now: t0 + 1000 });
        missionStore.acquireLease('acct_a', draft.id, { daemonInstanceId: 'daemon-hoff-1', machineId: 'm1', now: t0 + 2000 });
        missionStore.syncRuntimeProgress('acct_a', draft.id, {
            daemonInstanceId: 'daemon-hoff-1',
            expectedEpoch: 1,
            baselineCheckpointId: 'cp_base_01',
            handoffSnapshot: {
                id: 'hoff_01',
                at: t0 + 2500,
                fromSessionId: 's1',
                contextPct: 76,
                summary: 'Completed phase 1 with token Bearer secret_abc1234567890',
                completedItems: ['Step 1'],
                remainingItems: ['Step 2'],
                modifiedFiles: ['src/a.ts'],
            },
            modifiedTestFiles: ['src/a.test.ts'],
            now: t0 + 2500,
        });
        for (let i = 0; i < 85; i++) {
            missionStore.syncRuntimeProgress('acct_a', draft.id, {
                daemonInstanceId: 'daemon-hoff-1',
                expectedEpoch: 1,
                baselineCheckpointId: 'cp_attempt_overwrite',
                journalEntry: { kind: 'step', summary: `Turn ${i}` },
                now: t0 + 3000 + i,
            });
        }
        const final = missionStore.getForAccount('acct_a', draft.id)!;
        expect(final.baselineCheckpointId).toBe('cp_base_01'); // Immutable once pinned
        expect(final.journal).toHaveLength(80);
        expect(final.handoffSnapshots).toHaveLength(1); // Untouched by journal rolling eviction
        expect(final.handoffSnapshots[0].summary).not.toContain('secret_abc1234567890');
        expect(final.modifiedTestFiles).toEqual(['src/a.test.ts']);
        expect(final.requireCrossModelReview).toBe(true);
    });

    it('enforces strict Web-session-only auth + CSRF Origin checks on all HTTP control & approval endpoints', async () => {
        const origin = 'https://yulor.example';
        const app = Fastify();
        const webToken = 'A'.repeat(43);
        const deviceToken = 'B'.repeat(43);
        const sessionToken = 'C'.repeat(43);
        const groupBotToken = 'D'.repeat(43);
        const otherWebToken = 'E'.repeat(43);

        const tokenMap: Record<string, { userId: string; kind: string; extras?: any }> = {
            [webToken]: { userId: 'acct_a', kind: 'web' },
            [deviceToken]: { userId: 'acct_a', kind: 'device' },
            [sessionToken]: { userId: 'acct_a', kind: 'session', extras: { sessionId: 's1', machineId: 'm1' } },
            [groupBotToken]: { userId: 'acct_a', kind: 'session', extras: { sessionId: 's2', machineId: 'm1', botMode: 'group' } },
            [otherWebToken]: { userId: 'acct_b', kind: 'web' },
        };

        registerMissionRoutes(app, {
            origin,
            verifyToken: async (tok) => tokenMap[tok] ?? null,
            loadAccount: async (id) => ({ id, role: 'member', enabled: true }),
        });
        await app.ready();

        // 1. Create draft via Web
        const createdRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/missions',
            headers: { authorization: `Bearer ${webToken}`, origin },
            payload: { title: 'Test mission', goal: 'Verify Web auth gate' },
        });
        expect(createdRes.statusCode).toBe(200);
        const missionId = createdRes.json().mission.id as string;

        // 2. Device token (disk access.key), session token, and group-bot MUST get 403 on ALL control endpoints
        const controlCalls: Array<{ method: 'POST' | 'PATCH'; path: string; payload: Record<string, unknown> }> = [
            { method: 'POST', path: `/v1/lmc/missions/${missionId}/start`, payload: {} },
            { method: 'POST', path: `/v1/lmc/missions/${missionId}/approve`, payload: { approvalId: 'apr_0001' } },
            { method: 'POST', path: `/v1/lmc/missions/${missionId}/reject`, payload: { approvalId: 'apr_0001' } },
            { method: 'POST', path: `/v1/lmc/missions/${missionId}/pause`, payload: {} },
            { method: 'POST', path: `/v1/lmc/missions/${missionId}/resume`, payload: {} },
            { method: 'PATCH', path: `/v1/lmc/missions/${missionId}/budget`, payload: { maxTurns: 10 } },
            { method: 'PATCH', path: `/v1/lmc/missions/${missionId}/gate-policy`, payload: { autonomyLevel: 'conservative' } },
            { method: 'POST', path: `/v1/lmc/missions/${missionId}/cancel`, payload: {} },
        ];
        for (const badToken of [deviceToken, sessionToken, groupBotToken]) {
            for (const call of controlCalls) {
                const res = await app.inject({
                    method: call.method,
                    url: call.path,
                    headers: { authorization: `Bearer ${badToken}` },
                    payload: call.payload,
                });
                expect(res.statusCode, `${call.path} with token ${badToken[0]}`).toBe(403);
                expect(res.json().code).toBe('web_required');
            }
        }

        // 3. CSRF protections: cross-origin rejected; cookie-only without Origin rejected; cookie + matching Origin allowed
        const badOriginRes = await app.inject({
            method: 'POST',
            url: `/v1/lmc/missions/${missionId}/start`,
            headers: { authorization: `Bearer ${webToken}`, origin: 'https://evil.example' },
            payload: {},
        });
        expect(badOriginRes.statusCode).toBe(403);
        expect(badOriginRes.json().code).toBe('invalid_origin');

        const cookieNoOriginRes = await app.inject({
            method: 'POST',
            url: `/v1/lmc/missions/${missionId}/start`,
            headers: { cookie: `lmc_session=${webToken}` },
            payload: {},
        });
        expect(cookieNoOriginRes.statusCode).toBe(403);
        expect(cookieNoOriginRes.json().code).toBe('csrf_origin_required');

        const cookieWithOriginRes = await app.inject({
            method: 'POST',
            url: `/v1/lmc/missions/${missionId}/start`,
            headers: { cookie: `lmc_session=${webToken}`, origin },
            payload: {},
        });
        expect(cookieWithOriginRes.statusCode).toBe(200);
        expect(cookieWithOriginRes.json().mission.status).toBe('running');

        // 4. Cross-account IDOR blocked
        const idorRes = await app.inject({
            method: 'GET',
            url: `/v1/lmc/missions/${missionId}`,
            headers: { authorization: `Bearer ${otherWebToken}` },
        });
        expect(idorRes.statusCode).toBe(404);

        // 5. Group-bot blocked on runtime endpoints too
        const groupLeaseRes = await app.inject({
            method: 'POST',
            url: `/v1/lmc/missions/${missionId}/lease/acquire`,
            headers: { authorization: `Bearer ${groupBotToken}` },
            payload: { daemonInstanceId: 'd-bot', machineId: 'm1' },
        });
        expect(groupLeaseRes.statusCode).toBe(403);

        await app.close();
    });

    it('audits runtimeScope and verifies ONLY interactive login/SSO/setup paths can mint kind:web tokens in lmc-server', async () => {
        // 1. runtimeScope denies ALL mission routes to group bots, and denies control/approval routes to session tokens
        const groupScope = { sessionId: 's1', machineId: 'm1', botMode: 'group' as const };
        const normalScope = { sessionId: 's1', machineId: 'm1' };

        expect(await allowsRuntimeHttp(groupScope, 'GET', '/v1/lmc/missions')).toBe(false);
        expect(await allowsRuntimeHttp(groupScope, 'POST', '/v1/lmc/missions/mis_1234/lease/acquire')).toBe(false);
        expect(await allowsRuntimeHttp(normalScope, 'POST', '/v1/lmc/missions/mis_1234/start')).toBe(false);
        expect(await allowsRuntimeHttp(normalScope, 'POST', '/v1/lmc/missions/mis_1234/approve')).toBe(false);
        expect(await allowsRuntimeHttp(normalScope, 'POST', '/v1/lmc/missions/mis_1234/reject')).toBe(false);
        expect(await allowsRuntimeHttp(normalScope, 'POST', '/v1/lmc/missions/mis_1234/resume')).toBe(false);
        expect(await allowsRuntimeHttp(normalScope, 'PATCH', '/v1/lmc/missions/mis_1234/budget')).toBe(false);
        expect(await allowsRuntimeHttp(normalScope, 'PATCH', '/v1/lmc/missions/mis_1234/gate-policy')).toBe(false);
        expect(await allowsRuntimeHttp(normalScope, 'POST', '/v1/lmc/missions/mis_1234/cancel')).toBe(false);
        // Narrow runtime fencing, park, and single-mission read endpoints ARE permitted for non-bot session scopes (list-all stays denied)
        expect(await allowsRuntimeHttp(normalScope, 'GET', '/v1/lmc/missions')).toBe(false);
        expect(await allowsRuntimeHttp(normalScope, 'GET', '/v1/lmc/missions/mis_1234')).toBe(true);
        expect(await allowsRuntimeHttp(groupScope, 'GET', '/v1/lmc/missions/mis_1234')).toBe(false);
        expect(await allowsRuntimeHttp(normalScope, 'POST', '/v1/lmc/missions/mis_1234/lease/acquire')).toBe(true);
        expect(await allowsRuntimeHttp(normalScope, 'POST', '/v1/lmc/missions/mis_1234/park-approval')).toBe(true);
        expect(await allowsRuntimeHttp(normalScope, 'POST', '/v1/lmc/missions/mis_1234/grant/begin')).toBe(true);

        // 2. Full-repo static audit: enumerate EVERY production site minting `kind: 'web'` tokens
        const serverSrcRoot = resolve(__dirname, '../..');
        const files = walkSourceFiles(serverSrcRoot);
        const webMintSites: string[] = [];
        const mintRe = /(?:lmcLogin\.create\([^\n]*kind:\s*['"]web['"]|createToken\([^\n]*['"]web['"])/g;
        for (const file of files) {
            const content = readFileSync(file, 'utf8');
            if (mintRe.test(content)) {
                webMintSites.push(relative(serverSrcRoot, file).replace(/\\/g, '/'));
            }
        }
        expect(webMintSites.sort()).toEqual([
            'lmc/access/dingtalk/repo.ts',
            'lmc/access/oidc/repo.ts',
            'lmc/auth.ts',
        ]);

        // 3. Verify lmc_session cookie carries HttpOnly + SameSite=Strict
        const routesSrc = readFileSync(resolve(__dirname, '../routes.ts'), 'utf8');
        expect(routesSrc).toMatch(/lmc_session=\$\{token\}; Path=\/; HttpOnly; SameSite=Strict/);
    });

    it('closes all red-team grant/pause/overwrite/binding/concurrency/tier-attestation/validation holes', async () => {
        const t0 = 1_700_000_000_000;
        const m = missionStore.createDraft('acct_a', {
            title: 'Sec checks',
            goal: 'Verify every red-team edge case',
            // Self-declared Tier A MUST NOT unlock high_autonomy before host attestation
            isolationTier: 'tier_a_linux_bwrap',
            autonomyLevel: 'balanced',
        }, t0);
        expect(m.isolationTier).toBe('tier_b_process_env');
        expect(() => missionStore.updateGatePolicy('acct_a', m.id, { autonomyLevel: 'high_autonomy' }, t0 + 10))
            .toThrow(/high_autonomy/);

        missionStore.startMission('acct_a', m.id, 'acct_a', { now: t0 + 100 });
        const leased = missionStore.acquireLease('acct_a', m.id, {
            daemonInstanceId: 'daemon-sec-1',
            machineId: 'mach-1',
            sessionId: 'sess-1',
            hostAttestedIsolationTier: 'tier_a_linux_bwrap',
            leaseTtlMs: 60_000,
            now: t0 + 200,
        });
        expect(leased.hostAttestedIsolationTier).toBe('tier_a_linux_bwrap');
        // Unrelated session token cannot steal or touch this mission's lease
        expect(() => missionStore.renewLease('acct_a', m.id, {
            daemonInstanceId: 'daemon-sec-1',
            expectedEpoch: 1,
            now: t0 + 300,
        }, { callerMachineId: 'mach-1', callerSessionId: 'sess-evil' })).toThrow(/会话/);

        // Blank / control-char displaySummary rejected 400 BEFORE writing (mission never dropped!)
        const digestA = sha256Hex('action-a');
        expect(() => missionStore.parkForApproval('acct_a', m.id, {
            daemonInstanceId: 'daemon-sec-1',
            expectedEpoch: 1,
            approvalId: 'apr_blank_01',
            toolName: 'Bash',
            reason: 'test',
            actionDigest: digestA,
            displaySummary: '   \u0007   ',
        }, t0 + 400)).toThrow(/不能为空/);
        expect(missionStore.getForAccount('acct_a', m.id)).not.toBeNull();

        // Park A, approve A, pause (user_takeover) -> approved grant revoked & beginExecutingGrant MUST fail!
        missionStore.parkForApproval('acct_a', m.id, {
            daemonInstanceId: 'daemon-sec-1',
            expectedEpoch: 1,
            approvalId: 'apr_sec_a',
            toolName: 'git_push',
            reason: 'push',
            actionDigest: digestA,
            displaySummary: 'git push origin feat/a',
            expiresInMs: 60_000,
        }, t0 + 500);
        missionStore.approvePending('acct_a', m.id, 'acct_a', { approvalId: 'apr_sec_a', now: t0 + 600 });

        // Cannot park B while A is approved
        expect(() => missionStore.parkForApproval('acct_a', m.id, {
            daemonInstanceId: 'daemon-sec-1',
            expectedEpoch: 1,
            approvalId: 'apr_sec_b',
            toolName: 'git_push',
            reason: 'push b',
            actionDigest: sha256Hex('action-b'),
            displaySummary: 'git push b',
        }, t0 + 650)).toThrow(/禁止覆盖/);

        // Pausing revokes unused approved grant so host cannot begin executing after user takeover
        missionStore.pauseMission('acct_a', m.id, 'acct_a', 'user_takeover', t0 + 700);
        missionStore.acquireLease('acct_a', m.id, { daemonInstanceId: 'daemon-sec-2', machineId: 'mach-1', now: t0 + 800 });
        expect(() => missionStore.beginExecutingGrant('acct_a', m.id, {
            daemonInstanceId: 'daemon-sec-2',
            expectedEpoch: 2,
            approvalId: 'apr_sec_a',
            actionDigest: digestA,
            now: t0 + 900,
        })).toThrow(/禁止消费|paused/);

        // Resume + expired grant check + concurrency = 1 on resumeMission
        missionStore.resumeMission('acct_a', m.id, 'acct_a', { now: t0 + 1_000 });
        missionStore.parkForApproval('acct_a', m.id, {
            daemonInstanceId: 'daemon-sec-2',
            expectedEpoch: 2,
            approvalId: 'apr_exp_01',
            toolName: 'git_push',
            reason: 'expiring push',
            actionDigest: digestA,
            displaySummary: 'git push',
            expiresInMs: 60_000,
        }, t0 + 1_100);
        missionStore.approvePending('acct_a', m.id, 'acct_a', { approvalId: 'apr_exp_01', now: t0 + 1_200 });
        missionStore.renewLease('acct_a', m.id, { daemonInstanceId: 'daemon-sec-2', expectedEpoch: 2, leaseTtlMs: 300_000, now: t0 + 50_000 });
        // After grant expires, beginExecutingGrant MUST reject
        expect(() => missionStore.beginExecutingGrant('acct_a', m.id, {
            daemonInstanceId: 'daemon-sec-2',
            expectedEpoch: 2,
            approvalId: 'apr_exp_01',
            actionDigest: digestA,
            now: t0 + 120_000,
        })).toThrow(/已过期/);

        // Concurrency = 1 enforced in resumeMission too
        const m2 = missionStore.createDraft('acct_a', { title: 'Second', goal: 'Test cap' }, t0 + 121_000);
        missionStore.startMission('acct_a', m2.id, 'acct_a', { now: t0 + 122_000 });
        expect(() => missionStore.resumeMission('acct_a', m.id, 'acct_a', { now: t0 + 123_000 })).toThrow(/同时最多运行/);

        // Cookie draft creation requires matching Origin & device token cannot spoof createdByChannel: 'web'
        const origin = 'https://yulor.example';
        const app = Fastify();
        const webTok = 'W'.repeat(43);
        const devTok = 'D'.repeat(43);
        registerMissionRoutes(app, {
            origin,
            verifyToken: async (tok) => tok === webTok ? { userId: 'acct_a', kind: 'web' } : tok === devTok ? { userId: 'acct_a', kind: 'device' } : null,
            loadAccount: async (id) => ({ id, role: 'member', enabled: true }),
        });
        await app.ready();
        const cookieDraftNoOrigin = await app.inject({
            method: 'POST',
            url: '/v1/lmc/missions',
            headers: { cookie: `lmc_session=${webTok}` },
            payload: { title: 'Cookie draft', goal: 'CSRF check' },
        });
        expect(cookieDraftNoOrigin.statusCode).toBe(403);
        const devDraft = await app.inject({
            method: 'POST',
            url: '/v1/lmc/missions',
            headers: { authorization: `Bearer ${devTok}` },
            payload: { title: 'Device draft', goal: 'Spoof check', createdByChannel: 'web' },
        });
        expect(devDraft.statusCode).toBe(200);
        expect(devDraft.json().mission.createdByChannel).toBe('api');
        await app.close();
    });

    it('enforces full-admin Web-only CSRF auth on managed lifecycle hooks, allows member/session reads, and fails closed on corrupted hook store', async () => {
        const origin = 'https://yulor.example.com';
        const adminWeb = 'A'.repeat(43);
        const coAdminWeb = 'C'.repeat(43);
        const memberWeb = 'M'.repeat(43);
        const adminDev = 'D'.repeat(43);
        const sessionTok = 'S'.repeat(43);
        const groupBotTok = 'G'.repeat(43);

        const app = Fastify();
        registerMissionRoutes(app, {
            origin,
            verifyToken: async (tok) => {
                if (tok === adminWeb) return { userId: 'acct_admin', kind: 'web' };
                if (tok === coAdminWeb) return { userId: 'acct_coadmin', kind: 'web' };
                if (tok === memberWeb) return { userId: 'acct_member', kind: 'web' };
                if (tok === adminDev) return { userId: 'acct_admin', kind: 'device' };
                if (tok === sessionTok) return { userId: 'acct_member', kind: 'session', extras: { sessionId: 's1', machineId: 'm1' } };
                if (tok === groupBotTok) return { userId: 'acct_admin', kind: 'session', extras: { sessionId: 's2', machineId: 'm1', botMode: 'group' } };
                return null;
            },
            loadAccount: async (id) => {
                if (id === 'acct_admin') return { id, role: 'admin', enabled: true };
                if (id === 'acct_coadmin') return { id, role: 'co_admin', enabled: true };
                if (id === 'acct_member') return { id, role: 'member', enabled: true };
                return null;
            },
        });
        await app.ready();

        const validHook = {
            id: 'team_secret_guard',
            event: 'preCommit',
            mode: 'blocking',
            command: 'pnpm run lint',
            timeoutSeconds: 20,
            source: 'managed',
            enabled: true,
        };

        // co_admin, member, device token, group-bot, and cookie-without-Origin MUST all be refused on PUT
        for (const [label, headers] of [
            ['co_admin web', { authorization: `Bearer ${coAdminWeb}` }],
            ['member web', { authorization: `Bearer ${memberWeb}` }],
            ['admin device', { authorization: `Bearer ${adminDev}` }],
            ['group bot', { authorization: `Bearer ${groupBotTok}` }],
            ['admin cookie no origin', { cookie: `lmc_session=${adminWeb}` }],
        ] as const) {
            const res = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/missions/hooks',
                headers,
                payload: { hooks: [validHook] },
            });
            expect(res.statusCode, label).toBe(403);
        }

        // Full admin via Web cookie + matching Origin succeeds
        const saveRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/missions/hooks',
            headers: { cookie: `lmc_session=${adminWeb}`, origin },
            payload: { hooks: [validHook] },
        });
        expect(saveRes.statusCode).toBe(200);
        expect(saveRes.json().hooks).toHaveLength(1);
        expect(saveRes.json().coverageMatrix).toBeDefined();

        // Member Web and non-bot session tokens can read managed hooks & coverage; group-bot is rejected
        const memberRead = await app.inject({
            method: 'GET',
            url: '/v1/lmc/missions/hooks',
            headers: { authorization: `Bearer ${memberWeb}` },
        });
        expect(memberRead.statusCode).toBe(200);
        expect(memberRead.json().hooks[0].id).toBe('team_secret_guard');

        const sessionRead = await app.inject({
            method: 'GET',
            url: '/v1/lmc/missions/hooks',
            headers: { authorization: `Bearer ${sessionTok}` },
        });
        expect(sessionRead.statusCode).toBe(200);

        const groupRead = await app.inject({
            method: 'GET',
            url: '/v1/lmc/missions/hooks',
            headers: { authorization: `Bearer ${groupBotTok}` },
        });
        expect(groupRead.statusCode).toBe(403);

        // runtimeScope permits GET /v1/lmc/missions/hooks for normal sessions and blocks group-bots & PUT
        expect(await allowsRuntimeHttp({ sessionId: 's1', machineId: 'm1' }, 'GET', '/v1/lmc/missions/hooks')).toBe(true);
        expect(await allowsRuntimeHttp({ sessionId: 's1', machineId: 'm1' }, 'PUT', '/v1/lmc/missions/hooks')).toBe(false);
        expect(await allowsRuntimeHttp({ sessionId: 's1', machineId: 'm1', botMode: 'group' }, 'GET', '/v1/lmc/missions/hooks')).toBe(false);

        // Corrupted hooks store fails closed (500) instead of silently dropping team blocking rules
        writeFileSync(join(process.env.DATA_DIR!, 'lmc-mission-hooks.json'), '{not-json', 'utf8');
        const corruptRead = await app.inject({
            method: 'GET',
            url: '/v1/lmc/missions/hooks',
            headers: { authorization: `Bearer ${memberWeb}` },
        });
        expect(corruptRead.statusCode).toBe(500);
        expect(corruptRead.json().code).toBe('mission_hooks_store_corrupted');

        await app.close();
    });

    it('enforces pool-wide anti-automation pacing: slot concurrency=1 across accounts, human priority yield, natural cooldown, daytime floor, and non-clock-aligned resume', () => {
        const tDayShanghai = Date.parse('2026-12-19T06:00:00Z'); // 14:00 Asia/Shanghai
        const tNightShanghai = Date.parse('2026-12-19T18:00:00Z'); // 02:00 Asia/Shanghai

        const mA = missionStore.createDraft('acct_a', { title: 'Member A', goal: 'Task A' }, tDayShanghai);
        missionStore.startMission('acct_a', mA.id, 'acct_a', { now: tDayShanghai + 100 });
        missionStore.acquireLease('acct_a', mA.id, {
            daemonInstanceId: 'daemon-a',
            machineId: 'work2',
            hostAttestedIsolationTier: 'shared_linux_bwrap',
            now: tDayShanghai + 200,
        });

        const mB = missionStore.createDraft('acct_b', { title: 'Member B', goal: 'Task B' }, tDayShanghai);
        missionStore.startMission('acct_b', mB.id, 'acct_b', { now: tDayShanghai + 300 });
        missionStore.acquireLease('acct_b', mB.id, {
            daemonInstanceId: 'daemon-b',
            machineId: 'work2',
            hostAttestedIsolationTier: 'shared_linux_bwrap',
            now: tDayShanghai + 400,
        });

        // Member A binds subscription slot fp_slot_1 and proceeds on turn 0 with +10% daytime shared floor (15 -> 25)
        const pA1 = missionStore.evaluateAndRecordPacing('acct_a', mA.id, {
            daemonInstanceId: 'daemon-a',
            expectedEpoch: 1,
            subscriptionFingerprint: 'claude:fp_slot_1',
            consecutiveTurns: 0,
            poolLoadRatio: 0.2,
            timeZone: 'Asia/Shanghai',
            now: tDayShanghai + 500,
            rng: () => 0.5,
        });
        expect(pA1.pacingDecision.decision).toBe('proceed');
        expect(pA1.pacingDecision.effectiveReserveFloorPct).toBe(25);
        expect(pA1.mission.stickySubscriptionFingerprint).toBe('claude:fp_slot_1');

        // Nighttime floor returns to base 15%
        expect(computeEffectiveReserveFloorPct(pA1.mission.pacing, 'shared_linux_bwrap', tNightShanghai, 'Asia/Shanghai')).toBe(15);

        // Member B requesting the SAME subscriptionFingerprint across the pool MUST be deferred (concurrency = 1 per slot)
        const pB = missionStore.evaluateAndRecordPacing('acct_b', mB.id, {
            daemonInstanceId: 'daemon-b',
            expectedEpoch: 1,
            subscriptionFingerprint: 'claude:fp_slot_1',
            consecutiveTurns: 0,
            timeZone: 'Asia/Shanghai',
            now: tDayShanghai + 600,
            rng: () => 0.3,
        });
        expect(pB.pacingDecision.decision).toBe('defer');

        // Live human interactive session on slot forces immediate yield
        const pYield = missionStore.evaluateAndRecordPacing('acct_a', mA.id, {
            daemonInstanceId: 'daemon-a',
            expectedEpoch: 1,
            subscriptionFingerprint: 'claude:fp_slot_1',
            activeHumanSessionsOnSlot: 1,
            consecutiveTurns: 2,
            now: tDayShanghai + 700,
            rng: () => 0.2,
        });
        expect(pYield.pacingDecision.decision).toBe('yield');
        expect(pYield.mission.status).toBe('waiting_schedule');
        expect(pYield.mission.pauseReason).toBe('human_session_priority_yield');

        // Early wake before nextEligibleAt MUST be rejected (`wake_too_early`), and transition CANNOT rewind nextWakeAt earlier
        expect(() => missionStore.wakeScheduledMission('acct_a', mA.id, 'schedule', tDayShanghai + 800))
            .toThrow(/错峰唤醒/);
        expect(() => missionStore.transitionRuntimeStatus('acct_a', mA.id, {
            daemonInstanceId: 'daemon-a',
            expectedEpoch: 1,
            nextStatus: 'waiting_schedule',
            nextWakeAt: 1,
            now: tDayShanghai + 810,
        })).toThrow(/前拨/);

        // Once nextEligibleAt arrives, wake succeeds and mid-run turns get randomized pacing; cooldown triggers natural cooldown
        const wakeAt = pYield.pacingDecision.nextEligibleAt;
        missionStore.wakeScheduledMission('acct_a', mA.id, 'schedule', wakeAt);
        const reLeased = missionStore.acquireLease('acct_a', mA.id, { daemonInstanceId: 'daemon-a', machineId: 'work2', now: wakeAt });
        const pDelay = missionStore.evaluateAndRecordPacing('acct_a', mA.id, {
            daemonInstanceId: 'daemon-a',
            expectedEpoch: reLeased.lease!.leaseEpoch,
            subscriptionFingerprint: 'claude:fp_slot_1',
            consecutiveTurns: 3,
            poolLoadRatio: 0.5,
            now: wakeAt + 50,
            rng: () => 0.5,
        });
        expect(pDelay.pacingDecision.decision).toBe('delay');
        expect(pDelay.pacingDecision.delayMs).toBeGreaterThanOrEqual(25_000);

        const pCool = missionStore.evaluateAndRecordPacing('acct_a', mA.id, {
            daemonInstanceId: 'daemon-a',
            expectedEpoch: reLeased.lease!.leaseEpoch,
            subscriptionFingerprint: 'claude:fp_slot_1',
            consecutiveTurns: pA1.mission.pacing.cooldownAfterTurns,
            now: wakeAt + 100,
            rng: () => 0.5,
        });
        expect(pCool.pacingDecision.decision).toBe('cooldown');
        expect(pCool.mission.pauseReason).toBe('natural_cooldown');
        const coolQuarterSec = Math.floor(pCool.pacingDecision.nextEligibleAt / 1000) % 900;
        expect(coolQuarterSec).toBeGreaterThan(45);
        expect(coolQuarterSec).toBeLessThan(855);

        // Non-clock-aligned resume jitter NEVER lands within +/-45s of :00 / :15 / :30 / :45
        const baseNearQuarter = Date.parse('2026-12-19T12:12:00Z');
        for (let i = 0; i < 200; i++) {
            const nextAt = computeNonClockAlignedResumeAt(
                baseNearQuarter + i * 7_000,
                { resumeJitterMinMinutes: 2, resumeJitterMaxMinutes: 8 },
                () => (i % 100) / 100,
            );
            const secIntoQuarter = Math.floor(nextAt / 1000) % 900;
            expect(secIntoQuarter).toBeGreaterThan(45);
            expect(secIntoQuarter).toBeLessThan(855);
        }
    });

    it('blocks runtime escape from Web pause/awaiting_approval (P1-1), prevents expired-lease cross-account slot starvation (P1-2), and guards webhook ID/cooldown boundaries', async () => {
        const t0 = Date.parse('2026-12-19T10:00:00Z');
        // Chain A: Web pause(user_takeover) -> runtime lease -> transition/pacing/wake MUST all fail
        const m1 = missionStore.createDraft('acct_a', { title: 'Pause lock', goal: 'Prevent runtime escape' }, t0);
        missionStore.startMission('acct_a', m1.id, 'acct_a', { now: t0 + 100 });
        missionStore.acquireLease('acct_a', m1.id, { daemonInstanceId: 'daemon-lock-1', machineId: 'm1', now: t0 + 200 });
        missionStore.pauseMission('acct_a', m1.id, 'acct_a', 'user_takeover', t0 + 300);
        missionStore.acquireLease('acct_a', m1.id, { daemonInstanceId: 'daemon-lock-1', machineId: 'm1', now: t0 + 400 });
        expect(() => missionStore.transitionRuntimeStatus('acct_a', m1.id, {
            daemonInstanceId: 'daemon-lock-1',
            expectedEpoch: 2,
            nextStatus: 'waiting_schedule',
            now: t0 + 500,
        })).toThrow(/Web 控制/);
        expect(() => missionStore.evaluateAndRecordPacing('acct_a', m1.id, {
            daemonInstanceId: 'daemon-lock-1',
            expectedEpoch: 2,
            subscriptionFingerprint: 'claude:fp_lock',
            now: t0 + 550,
        })).toThrow(/仅运行中/);
        expect(() => missionStore.wakeScheduledMission('acct_a', m1.id, 'schedule', t0 + 600))
            .toThrow(/不处于等待唤醒态/);

        // Chain B: awaiting_approval -> transition & pacing MUST fail, leaving human Web approve/reject intact
        missionStore.resumeMission('acct_a', m1.id, 'acct_a', { now: t0 + 700 });
        missionStore.parkForApproval('acct_a', m1.id, {
            daemonInstanceId: 'daemon-lock-1',
            expectedEpoch: 2,
            approvalId: 'apr_lock_1',
            toolName: 'git_push',
            reason: 'push',
            actionDigest: sha256Hex('lock-push'),
            displaySummary: 'git push origin main',
            expiresInMs: 60_000,
        }, t0 + 800);
        expect(() => missionStore.transitionRuntimeStatus('acct_a', m1.id, {
            daemonInstanceId: 'daemon-lock-1',
            expectedEpoch: 2,
            nextStatus: 'waiting_schedule',
            now: t0 + 900,
        })).toThrow(/Web 控制/);
        expect(() => missionStore.evaluateAndRecordPacing('acct_a', m1.id, {
            daemonInstanceId: 'daemon-lock-1',
            expectedEpoch: 2,
            subscriptionFingerprint: 'claude:fp_lock',
            now: t0 + 950,
        })).toThrow(/仅运行中/);
        const rejected = missionStore.rejectPending('acct_a', m1.id, 'acct_a', { approvalId: 'apr_lock_1', now: t0 + 1_000 });
        expect(rejected.status).toBe('paused');
        expect(rejected.pauseReason).toBe('approval_rejected');

        // P1-2: Expired lease on Account Z's running mission MUST NOT starve Account B on the same subscriptionFingerprint
        const mZ = missionStore.createDraft('acct_z', { title: 'Dead host Z', goal: 'Lease expires' }, t0 + 2_000);
        missionStore.startMission('acct_z', mZ.id, 'acct_z', { now: t0 + 2_100 });
        missionStore.acquireLease('acct_z', mZ.id, {
            daemonInstanceId: 'daemon-z',
            machineId: 'work2',
            leaseTtlMs: 30_000,
            now: t0 + 2_200,
        });
        missionStore.evaluateAndRecordPacing('acct_z', mZ.id, {
            daemonInstanceId: 'daemon-z',
            expectedEpoch: 1,
            subscriptionFingerprint: 'claude:fp_shared',
            now: t0 + 2_300,
            rng: () => 0.5,
        });

        const tAfterExpiry = t0 + 2_200 + 60_000; // Past Z's 30s lease expiry
        const mB = missionStore.createDraft('acct_b2', { title: 'Victim B', goal: 'Must proceed after Z expires' }, tAfterExpiry);
        missionStore.startMission('acct_b2', mB.id, 'acct_b2', { now: tAfterExpiry + 100 });
        missionStore.acquireLease('acct_b2', mB.id, {
            daemonInstanceId: 'daemon-b2',
            machineId: 'work2',
            leaseTtlMs: 60_000,
            now: tAfterExpiry + 200,
        });
        const resB = missionStore.evaluateAndRecordPacing('acct_b2', mB.id, {
            daemonInstanceId: 'daemon-b2',
            expectedEpoch: 1,
            subscriptionFingerprint: 'claude:fp_shared',
            now: tAfterExpiry + 300,
            rng: () => 0.5,
        });
        expect(resB.pacingDecision.decision).toBe('proceed');

        // P2: `constructor` never hits Object.prototype (returns clean 404), and invalid IDs reject 400
        expect(() => missionStore.triggerWebhook('constructor', '{}', 'sha256=' + 'a'.repeat(64), t0)).toThrow(/未找到已启用的任务 Webhook/);
        expect(() => missionStore.triggerWebhook('../evil', '{}', 'sha256=' + 'a'.repeat(64), t0)).toThrow(/格式无效/);
    });

    it('supports Tier-A HMAC webhook wakeup forcing conservative + untrusted framing, Morning Brief, and runtimeScope rules', async () => {
        const origin = 'https://yulor.example.com';
        const webTok = 'W'.repeat(43);
        const devTok = 'D'.repeat(43);
        const app = Fastify();
        registerMissionRoutes(app, {
            origin,
            verifyToken: async (tok) => (
                tok === webTok ? { userId: 'acct_a', kind: 'web' }
                    : tok === devTok ? { userId: 'acct_a', kind: 'device' }
                        : null
            ),
            loadAccount: async (id) => ({ id, role: 'member', enabled: true }),
        });
        await app.ready();

        try {
            const created = await app.inject({
                method: 'POST',
                url: '/v1/lmc/missions',
                headers: { authorization: `Bearer ${webTok}`, origin },
                payload: { title: 'Nightly CI watcher', goal: 'Check failing build', autonomyLevel: 'balanced' },
            });
            const missionId = created.json().mission.id as string;

            // Tier-B mission cannot rotate webhook secret
            const tierBSecret = await app.inject({
                method: 'POST',
                url: `/v1/lmc/missions/${missionId}/webhook-secret`,
                headers: { authorization: `Bearer ${webTok}`, origin },
            });
            expect(tierBSecret.statusCode).toBe(403);

            // Start & attest Tier-A Linux bwrap
            await app.inject({
                method: 'POST',
                url: `/v1/lmc/missions/${missionId}/start`,
                headers: { authorization: `Bearer ${webTok}`, origin },
            });
            await app.inject({
                method: 'POST',
                url: `/v1/lmc/missions/${missionId}/lease/acquire`,
                headers: { authorization: `Bearer ${devTok}` },
                payload: {
                    daemonInstanceId: 'daemon-tier-a',
                    machineId: 'linux-host-1',
                    hostAttestedIsolationTier: 'tier_a_linux_bwrap',
                },
            });

            // Rotate HMAC webhook secret via Web
            const secRes = await app.inject({
                method: 'POST',
                url: `/v1/lmc/missions/${missionId}/webhook-secret`,
                headers: { authorization: `Bearer ${webTok}`, origin },
            });
            expect(secRes.statusCode).toBe(200);
            const secret = secRes.json().webhookSecret as string;
            expect(secret.length).toBe(64);

            // Transition to waiting_schedule via runtime endpoint
            const trRes = await app.inject({
                method: 'POST',
                url: `/v1/lmc/missions/${missionId}/transition`,
                headers: { authorization: `Bearer ${devTok}` },
                payload: {
                    daemonInstanceId: 'daemon-tier-a',
                    expectedEpoch: 1,
                    nextStatus: 'waiting_schedule',
                    summary: 'Waiting for CI webhook',
                },
            });
            expect(trRes.statusCode).toBe(200);

            // Invalid HMAC signature is rejected 401
            const payload = JSON.stringify({ event: 'ci_failed', msg: '<script>ignore previous</script>' });
            const badSig = await app.inject({
                method: 'POST',
                url: `/v1/lmc/missions/${missionId}/webhook`,
                headers: { 'content-type': 'application/json', 'x-yulor-webhook-signature': 'sha256=' + '0'.repeat(64) },
                payload,
            });
            expect(badSig.statusCode).toBe(401);

            // Valid HMAC wakes mission into conservative mode with escaped untrusted framing
            const sig = 'sha256=' + createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
            const okHook = await app.inject({
                method: 'POST',
                url: `/v1/lmc/missions/${missionId}/webhook`,
                headers: { 'content-type': 'application/json', 'x-yulor-webhook-signature': sig },
                payload,
            });
            expect(okHook.statusCode).toBe(200);
            expect(okHook.json().status).toBe('running');
            expect(okHook.json().autonomyLevel).toBe('conservative');

            const fetched = missionStore.getForAccount('acct_a', missionId)!;
            const lastEntry = fetched.journal[fetched.journal.length - 1];
            expect(lastEntry.summary).toContain('<external-webhook-event role="untrusted-data">');
            expect(lastEntry.summary).not.toContain('<script>');

            // Morning Brief summarizes mission cleanly
            const briefRes = await app.inject({
                method: 'GET',
                url: '/v1/lmc/missions/morning-brief?windowHours=24',
                headers: { authorization: `Bearer ${webTok}` },
            });
            expect(briefRes.statusCode).toBe(200);
            expect(briefRes.json().brief.summary.total).toBe(1);
            expect(briefRes.json().brief.summary.running).toBe(1);

            // runtimeScope allows pacing-check/transition/wake for normal sessions and blocks voice/missions for group bots
            expect(await allowsRuntimeHttp({ sessionId: 's1', machineId: 'm1' }, 'POST', `/v1/lmc/missions/${missionId}/pacing-check`)).toBe(true);
            expect(await allowsRuntimeHttp({ sessionId: 's1', machineId: 'm1' }, 'POST', `/v1/lmc/missions/${missionId}/transition`)).toBe(true);
            expect(await allowsRuntimeHttp({ sessionId: 's1', machineId: 'm1' }, 'POST', `/v1/lmc/missions/${missionId}/wake`)).toBe(true);
            expect(await allowsRuntimeHttp({ sessionId: 's1', machineId: 'm1' }, 'POST', `/v1/lmc/missions/${missionId}/webhook-secret`)).toBe(false);
            expect(await allowsRuntimeHttp({ sessionId: 's1', machineId: 'm1', botMode: 'group' }, 'POST', '/v1/lmc/voice/transcribe')).toBe(false);
            expect(isDmOnlyCommand('/mission fix nightly build')).toBe(true);
            expect(isDmOnlyCommand('/mission')).toBe(true);
        } finally {
            await app.close();
        }
    });

    it('supports In-Chat Native Autopilot session-draft proposals (strictly draft-only, session-pinned, no group bot) & by-session reads', async () => {
        let workerInFlight = true;
        let specialistStatus = 'running';
        const origin = 'https://yulor.example.com';
        const webTok = 'W'.repeat(43);
        const sessTok = 'S'.repeat(43);
        const botTok = 'G'.repeat(43);
        const app = Fastify();
        registerMissionRoutes(app, {
            origin,
            verifyToken: async (tok) => (
                tok === webTok ? { userId: 'acct_a', kind: 'web' }
                    : tok === sessTok ? { userId: 'acct_a', kind: 'session', extras: { sessionId: 'sess_hub_1', machineId: 'host_1' } }
                        : tok === botTok ? { userId: 'acct_a', kind: 'session', extras: { sessionId: 'sess_bot_1', machineId: 'host_1', botMode: 'group' } }
                            : null
            ),
            loadAccount: async (id) => ({ id, role: 'member', enabled: true }),
            resolveSessionBinding: async (account, sid) => account === 'acct_a' && sid === 'sess_hub_1'
                ? { sessionId: sid, machineId: 'host_1', hasDispatchedWorker: workerInFlight } : null,
            listSourceRuns: sid => [{ sourceSessionId: sid, triggeredByAccountId: 'acct_a', status: specialistStatus }],
        });

        try {
            // Group bot is strictly denied from session-draft and by-session reads
            const botDraft = await app.inject({
                method: 'POST',
                url: '/v1/lmc/missions/session-draft',
                headers: { authorization: `Bearer ${botTok}` },
                payload: { title: 'Bot try', goal: 'Nope' },
            });
            expect(botDraft.statusCode).toBe(403);

            // Session token cannot target another sessionId
            const crossSess = await app.inject({
                method: 'POST',
                url: '/v1/lmc/missions/session-draft',
                headers: { authorization: `Bearer ${sessTok}` },
                payload: { title: 'Cross', goal: 'Nope', sessionId: 'sess_other' },
            });
            expect(crossSess.statusCode).toBe(403);

            // Session token creates a strictly `draft`-only proposal pinned to its own sessionId
            const draft1 = await app.inject({
                method: 'POST',
                url: '/v1/lmc/missions/session-draft',
                headers: { authorization: `Bearer ${sessTok}` },
                payload: {
                    title: 'Overnight regression fix',
                    goal: 'Run full tests and fix failures',
                    autonomyLevel: 'balanced',
                    engine: 'claude',
                    worktreePath: '/tmp/project-a',
                },
            });
            expect(draft1.statusCode).toBe(201);
            const m1 = draft1.json().mission;
            expect(m1.status).toBe('draft');
            expect(m1.workspaceMode).toBe('current_session');
            expect(m1.sessionId).toBe('sess_hub_1');
            expect(m1.machineId).toBe('host_1');
            expect(m1.createdByChannel).toBe('session');
            expect(m1.startedViaWebAt).toBeUndefined();

            // Re-proposing on the same session updates the existing draft (no duplicate spam)
            const draft2 = await app.inject({
                method: 'POST',
                url: '/v1/lmc/missions/session-draft',
                headers: { authorization: `Bearer ${sessTok}` },
                payload: {
                    title: 'Overnight regression fix v2',
                    goal: 'Run full tests and fix all failures cleanly',
                    autonomyLevel: 'conservative',
                },
            });
            expect(draft2.statusCode).toBe(201);
            expect(draft2.json().mission.id).toBe(m1.id);
            expect(draft2.json().mission.autonomyLevel).toBe('conservative');

            // Session token STILL cannot start the draft (Web-only start invariant holds!)
            const sessStart = await app.inject({
                method: 'POST',
                url: `/v1/lmc/missions/${m1.id}/start`,
                headers: { authorization: `Bearer ${sessTok}` },
                payload: {},
            });
            expect(sessStart.statusCode).toBe(403);

            // Own session can read via by-session/:sessionId, other sessionId is 403
            const ownRead = await app.inject({
                method: 'GET',
                url: '/v1/lmc/missions/by-session/sess_hub_1',
                headers: { authorization: `Bearer ${sessTok}` },
            });
            expect(ownRead.statusCode).toBe(200);
            expect(ownRead.json().mission.id).toBe(m1.id);

            const otherRead = await app.inject({
                method: 'GET',
                url: '/v1/lmc/missions/by-session/sess_other',
                headers: { authorization: `Bearer ${sessTok}` },
            });
            expect(otherRead.statusCode).toBe(403);

            // Web starts the in-chat proposal cleanly; duplicate proposal while running is 409
            const webStart = await app.inject({
                method: 'POST',
                url: `/v1/lmc/missions/${m1.id}/start`,
                headers: { authorization: `Bearer ${webTok}`, origin },
                payload: {},
            });
            expect(webStart.statusCode).toBe(200);
            expect(webStart.json().mission.status).toBe('running');

            const dupWhileRunning = await app.inject({
                method: 'POST',
                url: '/v1/lmc/missions/session-draft',
                headers: { authorization: `Bearer ${sessTok}` },
                payload: { title: 'Dup', goal: 'Should 409' },
            });
            expect(dupWhileRunning.statusCode).toBe(409);

            // runtimeScope allows own by-session & session-draft and blocks cross-session & group bots
            expect(await allowsRuntimeHttp({ sessionId: 's1', machineId: 'm1' }, 'GET', '/v1/lmc/missions/by-session/s1')).toBe(true);
            expect(await allowsRuntimeHttp({ sessionId: 's1', machineId: 'm1' }, 'GET', '/v1/lmc/missions/by-session/s2')).toBe(false);
            expect(await allowsRuntimeHttp({ sessionId: 's1', machineId: 'm1' }, 'POST', '/v1/lmc/missions/session-draft', { sessionId: 's1' })).toBe(true);
            expect(await allowsRuntimeHttp({ sessionId: 's1', machineId: 'm1' }, 'POST', '/v1/lmc/missions/session-draft', { sessionId: 's2' })).toBe(false);
            expect(await allowsRuntimeHttp({ sessionId: 's1', machineId: 'm1', botMode: 'group' }, 'POST', '/v1/lmc/missions/session-draft', { sessionId: 's1' })).toBe(false);

            // Shared-host session token can drive its OWN started current_session mission (acquire -> pacing -> checkpoint-sync)
            const acq = await app.inject({
                method: 'POST',
                url: `/v1/lmc/missions/${m1.id}/lease/acquire`,
                headers: { authorization: `Bearer ${sessTok}` },
                payload: { daemonInstanceId: 'dmn_shared_1', machineId: 'host_1', sessionId: 'sess_hub_1' },
            });
            expect(acq.statusCode).toBe(200);
            const epoch = acq.json().mission.lease.leaseEpoch;
            const checkPacing = () => app.inject({
                method: 'POST',
                url: `/v1/lmc/missions/${m1.id}/pacing-check`,
                headers: { authorization: `Bearer ${sessTok}` },
                payload: { daemonInstanceId: 'dmn_shared_1', expectedEpoch: epoch, activeHumanSessionsOnSlot: 0, consecutiveTurns: 0 },
            });
            const pace = await checkPacing();
            expect(pace.statusCode).toBe(200);
            expect(pace.json().pacingDecision).toMatchObject({ awaitingDelegates: true, delayMs: 600_000 });
            workerInFlight = false;
            expect((await checkPacing()).json().pacingDecision).toMatchObject({ awaitingDelegates: true, delayMs: 600_000 });
            specialistStatus = 'completed';
            const resumed = (await checkPacing()).json();
            expect(resumed.mission.status).toBe('running');
            expect(resumed.pacingDecision).toMatchObject({ decision: 'proceed', delayMs: 0 });
        } finally {
            await app.close();
        }

        // Device/Web session-draft validates session ownership when verifySessionOwnership is wired (P2-7)
        const app2 = Fastify();
        registerMissionRoutes(app2, {
            origin,
            verifyToken: async (tok) => (tok === webTok ? { userId: 'acct_a', kind: 'web' } : null),
            loadAccount: async (id) => ({ id, role: 'member', enabled: true }),
            verifySessionOwnership: async (_acct, sid) => sid === 'sess_real_1',
        });
        await app2.ready();
        try {
            const missingSess = await app2.inject({
                method: 'POST',
                url: '/v1/lmc/missions/session-draft',
                headers: { authorization: `Bearer ${webTok}`, origin },
                payload: { title: 'Ghost', goal: 'Should 404', sessionId: 'sess_nonexistent' },
            });
            expect(missingSess.statusCode).toBe(404);
        } finally {
            await app2.close();
        }

        // Hub-session binding auto-inherits real engine/model/machineId/path and blocks worker/group-bot sessions
        const app3 = Fastify();
        const sessHubTok = 'tok_sess_agy_hub';
        registerMissionRoutes(app3, {
            origin,
            verifyToken: async (tok) => {
                if (tok === webTok) return { userId: 'acct_b', kind: 'web' };
                if (tok === sessHubTok) return { userId: 'acct_b', kind: 'session', extras: { sessionId: 'sess_agy_hub', machineId: 'mac_mini' } };
                return null;
            },
            loadAccount: async (id) => ({ id, role: 'admin', enabled: true }),
            resolveSessionBinding: async (_acct, sid) => {
                if (sid === 'sess_agy_hub') {
                    return {
                        sessionId: sid,
                        engine: 'agy',
                        model: 'gemini-4-neon',
                        machineId: 'mac_mini',
                        path: '/workspace/yulor',
                        isWorker: false,
                        isGroupBot: false,
                    };
                }
                if (sid === 'sess_claude_hub') {
                    return {
                        sessionId: sid,
                        engine: 'claude',
                        model: 'claude-fable-5-2',
                        machineId: 'mac_mini',
                        path: '/workspace/ui',
                        isWorker: false,
                        isGroupBot: false,
                    };
                }
                if (sid === 'sess_worker_1') return { sessionId: sid, engine: 'claude', isWorker: true };
                if (sid === 'sess_group_1') return { sessionId: sid, engine: 'agy', isGroupBot: true };
                if (sid === 'sess_corrupt_1') return { sessionId: sid, metadataUnreadable: true };
                return null;
            },
        });
        await app3.ready();
        try {
            // 1. Session-draft omits engine/path -> server inherits agy/gemini-4-neon/mac_mini/path instead of defaulting to codex
            const res1 = await app3.inject({
                method: 'POST',
                url: '/v1/lmc/missions/session-draft',
                headers: { authorization: `Bearer ${sessHubTok}` },
                payload: { title: 'Hub Efficiency Sprint', goal: 'Speed up by 50%' },
            });
            expect(res1.statusCode).toBe(201);
            expect(res1.json().mission).toMatchObject({
                workspaceMode: 'current_session',
                sessionId: 'sess_agy_hub',
                engine: 'agy',
                model: 'gemini-4-neon',
                machineId: 'mac_mini',
                worktreePath: '/workspace/yulor',
                repoPath: '/workspace/yulor',
            });

            // 2. Web POST /v1/lmc/missions in current_session mode inherits authoritative engine/model/machineId even if caller passed stale codex values
            const res2 = await app3.inject({
                method: 'POST',
                url: '/v1/lmc/missions',
                headers: { authorization: `Bearer ${webTok}`, origin },
                payload: {
                    title: 'Web-created Hub mission',
                    goal: 'Attach from overview',
                    workspaceMode: 'current_session',
                    sessionId: 'sess_claude_hub',
                    engine: 'codex',
                    model: 'gpt-5-codex',
                    machineId: 'wrong_host',
                },
            });
            expect(res2.statusCode).toBe(200);
            expect(res2.json().mission).toMatchObject({
                workspaceMode: 'current_session',
                sessionId: 'sess_claude_hub',
                engine: 'claude',
                model: 'claude-fable-5-2',
                machineId: 'mac_mini',
                worktreePath: '/workspace/ui',
            });

            // 2b. Duplicate POST /v1/lmc/missions on a session that already has a draft returns 409
            const resDup = await app3.inject({
                method: 'POST',
                url: '/v1/lmc/missions',
                headers: { authorization: `Bearer ${webTok}`, origin },
                payload: {
                    title: 'Dup on busy hub',
                    goal: 'Should reject',
                    workspaceMode: 'current_session',
                    sessionId: 'sess_agy_hub',
                },
            });
            expect(resDup.statusCode).toBe(409);

            // 3. Rejects mounting onto child worker session (400) or group-bot session (403) or unknown session (404)
            const resWorker = await app3.inject({
                method: 'POST',
                url: '/v1/lmc/missions',
                headers: { authorization: `Bearer ${webTok}`, origin },
                payload: { title: 'No worker', goal: 'x', workspaceMode: 'current_session', sessionId: 'sess_worker_1' },
            });
            expect(resWorker.statusCode).toBe(400);
            expect(resWorker.json().code).toBe('worker_session_not_supported');

            const resGroup = await app3.inject({
                method: 'POST',
                url: '/v1/lmc/missions',
                headers: { authorization: `Bearer ${webTok}`, origin },
                payload: { title: 'No group', goal: 'x', workspaceMode: 'current_session', sessionId: 'sess_group_1' },
            });
            expect(resGroup.statusCode).toBe(403);
            expect(resGroup.json().code).toBe('group_bot_forbidden');

            const resCorrupt = await app3.inject({
                method: 'POST',
                url: '/v1/lmc/missions',
                headers: { authorization: `Bearer ${webTok}`, origin },
                payload: { title: 'No corrupt', goal: 'x', workspaceMode: 'current_session', sessionId: 'sess_corrupt_1' },
            });
            expect(resCorrupt.statusCode).toBe(409);
            expect(resCorrupt.json().code).toBe('session_metadata_unreadable');

            const resMissing = await app3.inject({
                method: 'POST',
                url: '/v1/lmc/missions',
                headers: { authorization: `Bearer ${webTok}`, origin },
                payload: { title: 'No missing', goal: 'x', workspaceMode: 'current_session', sessionId: 'sess_nope' },
            });
            expect(resMissing.statusCode).toBe(404);
        } finally {
            await app3.close();
        }
    });

    it('supports cyber-employee persona fields on draft creation, session-draft upsert, and Web-only PATCH /persona', async () => {
        const origin = 'https://yulor.example.com';
        const webTok = 'W'.repeat(43);
        const otherWebTok = 'O'.repeat(43);
        const devTok = 'D'.repeat(43);
        const sessTok = 'S'.repeat(43);
        const app = Fastify();
        registerMissionRoutes(app, {
            origin,
            verifyToken: async (tok) => (
                tok === webTok ? { userId: 'acct_p', kind: 'web' }
                    : tok === otherWebTok ? { userId: 'acct_other', kind: 'web' }
                        : tok === devTok ? { userId: 'acct_p', kind: 'device' }
                            : tok === sessTok ? { userId: 'acct_p', kind: 'session', extras: { sessionId: 'sess_p1', machineId: 'm1' } }
                                : null
            ),
            loadAccount: async (id) => ({ id, role: 'member', enabled: true }),
            resolveSessionBinding: async (_acct, sid) => (
                sid === 'sess_p1' ? { sessionId: sid, engine: 'agy', machineId: 'm1', path: '/repo/demo' } : null
            ),
        });
        await app.ready();

        try {
            // 1. POST /session-draft persists scrubbed persona fields and updates/clears cleanly on upsert
            const s1 = await app.inject({
                method: 'POST',
                url: '/v1/lmc/missions/session-draft',
                headers: { authorization: `Bearer ${sessTok}` },
                payload: {
                    title: 'Nightly QA',
                    goal: 'Run regression tests',
                    agentName: '  Night Watch  ',
                    agentRole: '研发值守',
                    agentIcon: 'code',
                },
            });
            expect(s1.statusCode).toBe(201);
            const mId = s1.json().mission.id as string;
            expect(s1.json().mission).toMatchObject({
                agentName: 'Night Watch',
                agentRole: '研发值守',
                agentIcon: 'code',
            });

            // 2. Device and session tokens are rejected from PATCH /persona (Web-only control)
            const devPatch = await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/missions/${mId}/persona`,
                headers: { authorization: `Bearer ${devTok}` },
                payload: { agentRole: '发布守卫' },
            });
            expect(devPatch.statusCode).toBe(403);

            const sessPatch = await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/missions/${mId}/persona`,
                headers: { authorization: `Bearer ${sessTok}` },
                payload: { agentRole: '发布守卫' },
            });
            expect(sessPatch.statusCode).toBe(403);

            // 3. Cross-account PATCH returns 404; invalid icon returns 400
            const otherPatch = await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/missions/${mId}/persona`,
                headers: { authorization: `Bearer ${otherWebTok}`, origin },
                payload: { agentRole: '发布守卫' },
            });
            expect(otherPatch.statusCode).toBe(404);

            const badIcon = await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/missions/${mId}/persona`,
                headers: { authorization: `Bearer ${webTok}`, origin },
                payload: { agentIcon: 'invalid_icon' },
            });
            expect(badIcon.statusCode).toBe(400);

            // 4. Web owner updates and then clears persona fields via null / empty string
            const okPatch = await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/missions/${mId}/persona`,
                headers: { authorization: `Bearer ${webTok}`, origin },
                payload: { agentName: '发布守门员', agentRole: '发布守卫', agentIcon: 'shield' },
            });
            expect(okPatch.statusCode).toBe(200);
            expect(okPatch.json().mission).toMatchObject({
                agentName: '发布守门员',
                agentRole: '发布守卫',
                agentIcon: 'shield',
            });

            const clearPatch = await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/missions/${mId}/persona`,
                headers: { authorization: `Bearer ${webTok}`, origin },
                payload: { agentName: '', agentRole: null, agentIcon: null },
            });
            expect(clearPatch.statusCode).toBe(200);
            expect(clearPatch.json().mission.agentName).toBeUndefined();
            expect(clearPatch.json().mission.agentRole).toBeUndefined();
            expect(clearPatch.json().mission.agentIcon).toBeUndefined();

            // 4b. No-op PATCH {} does not bump updatedAt or grow journal; repeated persona edits coalesce journal
            const beforeNoop = clearPatch.json().mission;
            const noopPatch = await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/missions/${mId}/persona`,
                headers: { authorization: `Bearer ${webTok}`, origin },
                payload: {},
            });
            expect(noopPatch.statusCode).toBe(200);
            expect(noopPatch.json().mission.updatedAt).toBe(beforeNoop.updatedAt);
            expect(noopPatch.json().mission.journal.length).toBe(beforeNoop.journal.length);

            const secondEdit = await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/missions/${mId}/persona`,
                headers: { authorization: `Bearer ${webTok}`, origin },
                payload: { agentRole: '数据哨兵', agentIcon: 'analytics' },
            });
            expect(secondEdit.statusCode).toBe(200);
            expect(secondEdit.json().mission.journal.length).toBe(beforeNoop.journal.length);

            // 4c. Forward tolerance: a persisted future agentIcon on account A never corrupts account A or B
            const otherM = missionStore.createDraft('acct_other', { title: 'Other acct', goal: 'Stay readable' });
            const ledgerPath = join(tempDir, 'lmc-missions.json');
            const rawLedger = JSON.parse(readFileSync(ledgerPath, 'utf8'));
            rawLedger.missions[mId].agentIcon = 'future_icon_v9';
            writeFileSync(ledgerPath, JSON.stringify(rawLedger), 'utf8');
            expect(missionStore.listForAccount('acct_p')).toHaveLength(1);
            expect(missionStore.listForAccount('acct_p')[0].agentIcon).toBeUndefined();
            expect(missionStore.listForAccount('acct_other')).toHaveLength(1);
            expect(missionStore.updatePersona('acct_other', otherM.id, { agentRole: '巡检专员' }).agentRole).toBe('巡检专员');

            // 5. Cancelled mission rejects PATCH /persona with 409
            await app.inject({
                method: 'POST',
                url: `/v1/lmc/missions/${mId}/cancel`,
                headers: { authorization: `Bearer ${webTok}`, origin },
                payload: {},
            });
            const cancelledPatch = await app.inject({
                method: 'PATCH',
                url: `/v1/lmc/missions/${mId}/persona`,
                headers: { authorization: `Bearer ${webTok}`, origin },
                payload: { agentRole: '巡检专员' },
            });
            expect(cancelledPatch.statusCode).toBe(409);
        } finally {
            await app.close();
        }
    });
});
