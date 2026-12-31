import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { GROUP_BOT_EXCLUDED_TOOL_NAMES } from '@/claude/utils/startHappyServer';
import {
    runAdminManageMarketplace,
    runAdminManageMembers,
    runGetQuotaStatus,
    runGetReflectRecap,
    runGetWorkspaceRecap,
    runListMachines,
    runListMarketplace,
    runListPublishedFiles,
    runManageExtensions,
    runManageFeedback,
    runManageLanSsh,
    runManageMissions,
    runManageRoutines,
    runManageShopWorkshop,
    runSearchSessions,
    runSendNotification,
    runWorkflowTool,
    type YulorToolPort,
} from './tools';
import {
    decodeKvUtf8,
    encodeKvUtf8,
    evaluateRoutineDueBucket,
    MACHINE_CAPABILITIES_KV_KEY,
    QUOTA_KV_KEY,
    ROUTINES_KV_KEY,
    type KvClient,
    type ScheduledRoutine,
} from './routines';
import { runRoutineTick } from '@/daemon/routineRunner';
import { sanitizeDiagnosticUrl } from '@/modules/workspace/browserHandoffTools';

function createMemoryKv(): KvClient & { store: Map<string, { value: string; version: number }> } {
    const store = new Map<string, { value: string; version: number }>();
    return {
        store,
        async get(key) {
            return store.get(key) ?? null;
        },
        async set(key, value, expectedVersion) {
            const current = store.get(key);
            const curVer = current ? current.version : -1;
            if (curVer !== expectedVersion) {
                return {
                    ok: false,
                    conflict: true,
                    currentVersion: curVer,
                    currentValue: current?.value ?? null,
                };
            }
            const nextVer = curVer + 1;
            if (value === null) {
                store.delete(key);
            } else {
                store.set(key, { value, version: nextVer });
            }
            return { ok: true, version: nextVer };
        },
    };
}

function makePort(overrides: Partial<YulorToolPort> = {}): YulorToolPort {
    const kv = createMemoryKv();
    return {
        sessionId: 'sess-owner-1',
        sessionTitle: () => '【研发】Yulor 平台开发',
        machineId: () => 'mach-mini',
        webappUrl: 'https://lmc.example.test',
        kv,
        listDirectorySessions: vi.fn(async () => [
            { sessionId: 'sess-owner-2', descriptor: { machine: 'MacMini', engine: 'codex', title: '【编码】后端接口', path: '/repo' }, updatedAt: '2026-11-27T03:00:00Z' },
        ]),
        sendMail: vi.fn(async () => ({ ok: true })),
        readLocalQuota: vi.fn(async () => ({ providers: [{ engine: 'agy', windows: [{ id: 'seven_day', remaining: 90.9 }] }] })),
        readPoeBalance: vi.fn(async () => ({ points: 12000 })),
        fetchMachines: vi.fn(async () => [
            { id: 'mach-mini', active: true, activeAt: 1795748000000, updatedAt: 1795748000000 },
            { id: 'mach-win', active: false, activeAt: 1795648000000, updatedAt: 1795648000000 },
        ]),
        queryUsage: vi.fn(async () => ({ usage: [{ timestamp: 1795744800, tokens: { total: 5000 }, cost: { total: 0.12 } }] })),
        sendPushEvent: vi.fn(async () => ({ success: true, result: 'sent', tokens: 2, delivered: 2 })),
        listFiles: vi.fn(async () => ({ files: [{ id: 'file-1', state: 'ready', size: '1024', createdAt: 1795740000000, updatedAt: 1795740000000 }] })),
        dispatchRoutinePrompt: vi.fn(async () => ({ delivered: true, channel: 'local-session' })),
        lanSshRequest: vi.fn(async (method, _machineId, suffix, body) => {
            if (method === 'GET') {
                return {
                    publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestPublicKeyMaterial1234567890abcd alice@yulor',
                    fingerprint: 'SHA256:testfp',
                    hostPlatform: 'darwin',
                    hostName: 'MacMini',
                    devices: [{ alias: 'my-pc', host: '192.168.1.50', port: 22, username: 'alice', os: 'windows' }],
                };
            }
            if (method === 'POST' && suffix === '/test') {
                return { ok: true, latencyMs: 42, devices: [body] };
            }
            if (method === 'DELETE') {
                return { removed: true, devices: [] };
            }
            return { ok: true };
        }),
        marketplaceRequest: vi.fn(async (method, path) => {
            if (method === 'GET' && path === '/v1/lmc/marketplace') {
                return {
                    revision: 2,
                    isAdmin: true,
                    summary: { mcpActive: 3, mcpTotal: 11, skillActive: 2, skillTotal: 8, workflowActive: 1, workflowTotal: 5 },
                    managedSecrets: [{ key: 'YUNXIAO_TOKEN', description: 'Employee token', injectAsEnv: false, configured: true }],
                    items: [
                        { id: 'nowledge-mem', kind: 'mcp', scope: 'builtin', name: 'Nowledge Mem', enabled: true, locked: true, lockReason: 'required', managedByAdmin: false, configured: true, missingRequiredFields: [], mcp: { serverName: 'nowledge-mem', transport: 'builtin' } },
                        { id: 'wf-daily-recap', kind: 'workflow', scope: 'builtin', name: '工作复盘日报', enabled: true, locked: true, lockReason: 'required', managedByAdmin: false, configured: true, missingRequiredFields: [], workflow: { slashCommand: 'daily-recap' } },
                    ],
                };
            }
            if (method === 'POST' && path.includes('/workflows/')) {
                return { itemId: 'wf-daily-recap', name: '工作复盘日报', slashCommand: 'daily-recap', prompt: 'Run recap' };
            }
            return { ok: true, method, path };
        }),
        ...overrides,
    };
}

describe('Yulor Agent MCP tools', () => {
    it('round-trips UTF-8 KV values through base64', () => {
        const sample = JSON.stringify({ version: 1, routines: [{ title: '每日早报巡检 🚀', prompt: '检查服务' }] });
        expect(decodeKvUtf8(encodeKvUtf8(sample))).toBe(sample);
    });

    it('Tier 1: get_quota_status reads local quota or falls back to KV snapshot', async () => {
        const port = makePort();
        const localRes = await runGetQuotaStatus(port, { include_usage_hours: 24 });
        expect(localRes.isError).toBe(false);
        const parsed = JSON.parse(localRes.text);
        expect(parsed.quotaSource).toBe('local-daemon-source');
        expect(parsed.providerQuota.providers[0].engine).toBe('agy');
        expect(parsed.poeBalance.points).toBe(12000);

        // Remote machine without local quota source falls back to KV snapshot
        const kv = createMemoryKv();
        await kv.set(QUOTA_KV_KEY, JSON.stringify({ providers: [{ engine: 'codex', windows: [] }], sourceHost: 'MacMini' }), -1);
        const remotePort = makePort({ kv, readLocalQuota: vi.fn(async () => null) });
        const remoteRes = await runGetQuotaStatus(remotePort, {});
        expect(remoteRes.isError).toBe(false);
        expect(JSON.parse(remoteRes.text).quotaSource).toBe('kv-snapshot');
    });

    it('Tier 1: list_machines, send_notification, get_workspace_recap, list_published_files return expected snapshots', async () => {
        const port = makePort();
        const machinesRes = JSON.parse((await runListMachines(port, { include_offline: false })).text);
        expect(machinesRes.machines).toHaveLength(1);
        expect(machinesRes.machines[0].isCurrentMachine).toBe(true);
        expect(machinesRes.liveSessionsByMachineName.MacMini.map((s: any) => s.sessionId)).toEqual(['sess-owner-2']);

        const pushRes = JSON.parse((await runSendNotification(port, { title: '巡检完成', body: '全部正常' })).text);
        expect(pushRes.delivery.result).toBe('sent');

        const recapRes = JSON.parse((await runGetWorkspaceRecap(port, { hours: 24 })).text);
        expect(recapRes.activeSessions.map((s: any) => s.sessionId)).toEqual(['sess-owner-2']);

        const filesRes = JSON.parse((await runListPublishedFiles(port, { limit: 10 })).text);
        expect(filesRes.files[0].url).toBe('https://lmc.example.test/saved-files/file-1');
    });

    it('Tier 2: manage_routines supports create, list, toggle, run_now, delete with KV CAS', async () => {
        const port = makePort();
        const created = JSON.parse((await runManageRoutines(port, {
            action: 'upsert',
            id: 'rt-daily-check',
            title: '早报巡检',
            prompt: '检查服务状态',
            schedule_kind: 'daily',
            time_of_day: '09:00',
        })).text);
        expect(created.mode).toBe('created');
        expect(created.routine.sessionId).toBe('sess-owner-1');
        expect(created.routine.executionMode).toBe('isolated_worker');
        expect(created.routine.reportToHub).toBe('always');

        const updatedSummary = JSON.parse((await runManageRoutines(port, {
            action: 'upsert',
            id: 'rt-daily-check',
            execution_mode: 'direct',
            report_to_hub: 'on_change_or_error',
            last_summary: '全部服务正常，0 报错',
        })).text);
        expect(updatedSummary.mode).toBe('updated');
        expect(updatedSummary.routine).toMatchObject({
            executionMode: 'direct',
            reportToHub: 'on_change_or_error',
            lastSummary: '全部服务正常，0 报错',
        });

        const toggled = JSON.parse((await runManageRoutines(port, { action: 'toggle', id: 'rt-daily-check', enabled: false })).text);
        expect(toggled.routine.enabled).toBe(false);

        const ran = JSON.parse((await runManageRoutines(port, { action: 'run_now', id: 'rt-daily-check' })).text);
        expect(ran.delivered).toBe(true);
        expect(port.dispatchRoutinePrompt).toHaveBeenCalledTimes(1);

        const deleted = JSON.parse((await runManageRoutines(port, { action: 'delete', id: 'rt-daily-check' })).text);
        expect(deleted.deletedId).toBe('rt-daily-check');

        const listed = JSON.parse((await runManageRoutines(port, { action: 'list' })).text);
        expect(listed.count).toBe(0);

        const badCron = await runManageRoutines(port, {
            action: 'upsert',
            title: 'Bad Cron',
            prompt: 'ping',
            cron_expression: 'not-a-cron',
        });
        expect(badCron.isError).toBe(true);

        const createdCron = JSON.parse((await runManageRoutines(port, {
            action: 'upsert',
            id: 'rt-cron-alert',
            title: 'Scheduled Alert',
            prompt: 'Run scheduled health check',
            cron_expression: '0 18 9 12 *',
            timezone: 'UTC',
            max_runs: 1,
        })).text);
        expect(createdCron.mode).toBe('created');
        expect(createdCron.routine).toMatchObject({
            scheduleKind: 'cron',
            cronExpression: '0 18 9 12 *',
            timezone: 'UTC',
            maxRuns: 1,
            runCount: 0,
        });

        // Changing session_id on an existing routine clears stale workerSessionId.
        const rawKv = JSON.parse((await port.kv.get(ROUTINES_KV_KEY))!.value);
        rawKv.routines[0].workerSessionId = 'worker-old-hub';
        const curEntry = (await port.kv.get(ROUTINES_KV_KEY))!;
        await port.kv.set(ROUTINES_KV_KEY, JSON.stringify(rawKv), curEntry.version);
        const moved = JSON.parse((await runManageRoutines(port, {
            action: 'upsert',
            id: 'rt-cron-alert',
            session_id: 'sess-new-hub',
        })).text);
        expect(moved.routine.sessionId).toBe('sess-new-hub');
        expect(moved.routine.workerSessionId).toBeNull();

        // Isolated run_now queued via daemon does not overwrite lastRunAt prematurely.
        (port.dispatchRoutinePrompt as any).mockResolvedValueOnce({ delivered: true, channel: 'isolated-worker-queued' });
        const isoRun = JSON.parse((await runManageRoutines(port, { action: 'run_now', id: 'rt-cron-alert' })).text);
        expect(isoRun.delivered).toBe(true);
        expect(isoRun.channel).toBe('isolated-worker-queued');
        const afterIsoRun = JSON.parse((await port.kv.get(ROUTINES_KV_KEY))!.value).routines[0];
        expect(afterIsoRun.lastRunAt).toBeNull();

        // Shared-member runtime defaults to direct and rejects explicit isolated_worker.
        const sharedPort = { ...makePort(), isSharedRuntime: true };
        const sharedCreated = JSON.parse((await runManageRoutines(sharedPort, {
            action: 'upsert',
            id: 'rt-shared-default',
            title: '成员巡检',
            prompt: 'check',
        })).text);
        expect(sharedCreated.routine.executionMode).toBe('direct');
        const sharedRejected = await runManageRoutines(sharedPort, {
            action: 'upsert',
            id: 'rt-shared-iso',
            title: '不允许隔离',
            prompt: 'check',
            execution_mode: 'isolated_worker',
        });
        expect(sharedRejected.isError).toBe(true);
    });

    it('Tier 2 daemon runner claims due bucket exactly once via CAS even under concurrent ticks', async () => {
        const kv = createMemoryKv();
        const routine: ScheduledRoutine = {
            id: 'rt-interval',
            title: '每小时巡检',
            sessionId: 'sess-owner-1',
            prompt: 'ping',
            scheduleKind: 'interval',
            intervalMinutes: 60,
            enabled: true,
            lastRunAt: null,
            lastBucket: null,
        };
        await kv.set(ROUTINES_KV_KEY, JSON.stringify({ version: 1, routines: [routine] }), -1);

        const nowMs = new Date('2026-11-27T09:15:00').getTime();
        expect(evaluateRoutineDueBucket(routine, nowMs)).toMatch(/^interval:/);

        const dispatchLocal = vi.fn(async () => ({ delivered: true }));
        const [r1, r2] = await Promise.all([
            runRoutineTick({ kv, now: () => nowMs, hasLocalSession: () => true, dispatchLocal }),
            runRoutineTick({ kv, now: () => nowMs, hasLocalSession: () => true, dispatchLocal }),
        ]);
        expect(r1.dispatched + r2.dispatched).toBe(1);
        expect(dispatchLocal).toHaveBeenCalledTimes(1);
    });

    it('Tier 4: marketplace, workflow, reflect recap, and session search tools work end-to-end', async () => {
        const ownerPort = makePort();
        const market = await runListMarketplace(ownerPort, { kind: 'mcp' });
        expect(market.isError).toBe(false);
        expect(JSON.parse(market.text).items).toHaveLength(1);
        expect(JSON.parse(market.text).managedSecretSlots[0].key).toBe('YUNXIAO_TOKEN');

        const toggle = await runManageExtensions(ownerPort, { action: 'enable', item_id: 'github' });
        expect(toggle.isError).toBe(false);

        const wf = await runWorkflowTool(ownerPort, { workflow: '/daily-recap', inputs: { hours: '24' } });
        expect(wf.isError).toBe(false);
        expect(JSON.parse(wf.text).prompt).toBe('Run recap');

        const reflect = await runGetReflectRecap(ownerPort, { range_days: 'all' });
        expect(reflect.isError).toBe(false);
        expect(reflect.text).toContain('后端接口');

        const searched = await runSearchSessions(ownerPort, { query: '后端' });
        expect(searched.isError).toBe(false);
        expect(JSON.parse(searched.text).totalMatched).toBe(1);
    });

    it('Tier 5: manage_lan_ssh generates setup scripts, tests/saves, and removes personal devices', async () => {
        const memberPort = makePort({ actorRole: 'member', isSharedRuntime: true });
        const status = await runManageLanSsh(memberPort, { action: 'status' });
        expect(status.isError).toBe(false);
        const statusData = JSON.parse(status.text);
        expect(statusData.suggestedNextAlias).toBe('my-pc-2');
        expect(statusData.multiMachineSupported).toBe(true);

        const setupWin = await runManageLanSsh(memberPort, { action: 'get_setup_command', os: 'windows' });
        expect(setupWin.isError).toBe(false);
        const winData = JSON.parse(setupWin.text);
        expect(winData.command).toContain('administrators_authorized_keys');
        expect(winData.command).toContain('Microsoft.OpenSSH.Beta');
        expect(winData.command).toContain('*S-1-5-32-544:F');
        expect(winData.command).toContain('ssh-ed25519 AAAAC3Nza');

        const saved = await runManageLanSsh(memberPort, {
            action: 'test_and_save',
            alias: 'office-win',
            host: '192.168.1.88',
            username: 'alice',
            os: 'windows',
        });
        expect(saved.isError).toBe(false);
        expect(saved.text).toContain('ssh office-win');

        const removed = await runManageLanSsh(memberPort, { action: 'remove', alias: 'office-win' });
        expect(removed.isError).toBe(false);
        expect(JSON.parse(removed.text).removed).toBe(true);

        // Optional one-click Yulor Companion actions over SSH
        (memberPort.lanSshRequest as any).mockImplementationOnce(async () => ({
            ok: true,
            alias: 'my-pc',
            device: { alias: 'my-pc', companion: { installed: true, version: '1.0.0', port: 39200 } },
            devices: [],
        }));
        const compInstall = await runManageLanSsh(memberPort, { action: 'install_companion', alias: 'my-pc' });
        expect(compInstall.isError).toBe(false);
        expect(compInstall.text).toContain('lan_companion');

        (memberPort.lanSshRequest as any).mockImplementationOnce(async () => ({
            ok: true,
            alias: 'my-pc',
            installed: true,
            online: true,
        }));
        const compStatus = await runManageLanSsh(memberPort, { action: 'companion_status', alias: 'my-pc' });
        expect(compStatus.isError).toBe(false);
        expect(JSON.parse(compStatus.text).online).toBe(true);

        (memberPort.lanSshRequest as any).mockImplementationOnce(async () => ({
            ok: true,
            alias: 'my-pc',
            removed: true,
            devices: [],
        }));
        const compUninstall = await runManageLanSsh(memberPort, { action: 'uninstall_companion', alias: 'my-pc' });
        expect(compUninstall.isError).toBe(false);
        expect(JSON.parse(compUninstall.text).removed).toBe(true);
    });

    it('Tier 6: admin governance tools succeed for admin and fail closed for member sessions', async () => {
        const adminPort = makePort({ actorRole: 'admin', isSharedRuntime: false });
        expect((await runAdminManageMarketplace(adminPort, { action: 'set_policy', item_id: 'github', policy: 'required' })).isError).toBe(false);
        expect((await runAdminManageMarketplace(adminPort, { action: 'set_policy', item_id: 'nowledge-mem', policy: 'default_on' })).isError).toBe(false);
        expect((await runAdminManageMarketplace(adminPort, {
            action: 'set_audience',
            item_id: 'ctx-mysql-ddl-spec',
            audience: { mode: 'targeted', deptIds: ['dept-eng'], accountIds: ['acct_m1'], excludeAccountIds: ['acct_m9'] },
        })).isError).toBe(false);
        expect(adminPort.marketplaceRequest).toHaveBeenCalledWith(
            'PUT',
            '/v1/lmc/marketplace/admin/items/ctx-mysql-ddl-spec/audience',
            { audience: { mode: 'targeted', deptIds: ['dept-eng'], accountIds: ['acct_m1'], excludeAccountIds: ['acct_m9'] } },
        );
        expect((await runAdminManageMarketplace(adminPort, { action: 'list_audience_options' })).isError).toBe(false);
        expect(adminPort.marketplaceRequest).toHaveBeenCalledWith(
            'GET',
            '/v1/lmc/marketplace/admin/audience-options',
        );
        expect((await runAdminManageMembers(adminPort, { action: 'list_members' })).isError).toBe(false);
        expect((await runAdminManageMembers(adminPort, { action: 'grant_member_item', member_id: 'acct_m1', item_id: 'yulor-desktop', enabled: true, locked: true })).isError).toBe(false);
        expect((await runAdminManageMembers(adminPort, { action: 'set_member_secret', member_id: 'acct_m1', secret_key: 'YUNXIAO_TOKEN', secret_payload: { value: 'pt-secret' } })).isError).toBe(false);

        const memberPort = makePort({ actorRole: 'member', isSharedRuntime: true });
        expect((await runAdminManageMarketplace(memberPort, { action: 'set_policy', item_id: 'github', policy: 'required' })).isError).toBe(true);
        expect((await runAdminManageMarketplace(memberPort, { action: 'set_audience', item_id: 'ctx-mysql-ddl-spec', audience: { mode: 'all' } })).isError).toBe(true);
        expect((await runAdminManageMarketplace(memberPort, { action: 'list_audience_options' })).isError).toBe(true);
        expect((await runAdminManageMembers(memberPort, { action: 'list_members' })).isError).toBe(true);
        expect(memberPort.marketplaceRequest).not.toHaveBeenCalled();
    });

    it('Tier 7: browser diagnostic URL sanitizer strips query tokens, userinfo, about:blank, and redacts data/blob URIs', () => {
        expect(sanitizeDiagnosticUrl('https://app.example.com/api/orders?token=secret123&uid=42#frag')).toBe('https://app.example.com/api/orders');
        expect(sanitizeDiagnosticUrl('about:blank')).toBe('about:blank');
        expect(sanitizeDiagnosticUrl('http://user:pass@bad host/path?secret=1')).toBe('http://bad host/path');
        expect(sanitizeDiagnosticUrl('data:image/png;base64,AAAA')).toBe('data:[omitted]');
        expect(sanitizeDiagnosticUrl('blob:https://app.example.com/uuid-123')).toBe('blob:[omitted]');
    });

    it('Tier 8: list_machines merges KV + local machine capabilities and attaches top-level quotaSummary', async () => {
        const kv = createMemoryKv();
        const now = Date.now();
        await kv.set(
            MACHINE_CAPABILITIES_KV_KEY,
            JSON.stringify({
                version: 1,
                updatedAt: now,
                machines: {
                    'mach-win': {
                        machineId: 'mach-win',
                        hostname: 'workstation-win',
                        platform: 'win32',
                        agentVersion: '0.15.9',
                        cliAvailability: { claude: false, codex: true, agy: true },
                        cliAccounts: { codex: { poolId: 'codex-main', label: 'Team Codex' } },
                        claudeProvider: 'native',
                        modelCatalogs: {
                            codex: {
                                source: 'native',
                                stale: false,
                                runtimeVersion: '0.120.0',
                                capturedAt: now - 5_000,
                                models: [{ id: 'gpt-5.4', name: 'GPT-5.4', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high', isDefault: true }],
                            },
                            agy: {
                                source: 'native',
                                stale: false,
                                runtimeVersion: '1.8.0',
                                capturedAt: now - 4_000,
                                models: [{ id: 'gemini-3-pro', name: 'Gemini 3 Pro', efforts: ['medium', 'high'], isDefault: true }],
                            },
                        },
                        updatedAt: now - 2_000,
                        secretLeak: 'must-never-appear',
                    },
                },
            }),
            -1,
        );
        await kv.set(
            QUOTA_KV_KEY,
            JSON.stringify({
                providers: [],
                machines: {
                    'mach-win': {
                        host: 'workstation-win',
                        publishedAt: now - 1_000,
                        providers: [
                            {
                                engine: 'codex',
                                poolId: 'codex-main',
                                plan: 'pro',
                                capturedAt: now - 1_000,
                                stale: false,
                                refreshFailed: false,
                                windows: [
                                    { id: 'five_hour', remaining: 82, resetsAt: now + 3_600_000, durationMins: 300, pending: false },
                                    { id: 'seven_day', remaining: 64, resetsAt: now + 86_400_000, durationMins: 10080, pending: false },
                                ],
                                usageCredits: { balance: 450, unlimited: false, capturedAt: now - 1_000, stale: false },
                                resetCredits: null,
                            },
                        ],
                    },
                },
            }),
            -1,
        );

        const port = makePort({
            kv,
            readLocalCapabilities: () => ({
                machineId: 'mach-mini',
                hostname: 'MacMini',
                platform: 'darwin',
                agentVersion: '0.15.9',
                cliAvailability: { claude: true, codex: true, agy: true },
                cliAccounts: { claude: { poolId: 'claude-main', label: 'Primary' } },
                claudeProvider: 'poe',
                modelCatalogs: {
                    claude: {
                        source: 'poe',
                        stale: false,
                        runtimeVersion: '2.1.0',
                        capturedAt: now - 1_000,
                        models: [{ id: 'claude-sonnet-4-6', name: 'Sonnet 4.6', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium', isDefault: true }],
                    },
                },
                updatedAt: now,
            }),
            readLocalQuota: vi.fn(async () => ({
                providers: [
                    {
                        engine: 'claude',
                        poolId: 'claude-main',
                        plan: 'max',
                        capturedAt: now - 500,
                        stale: false,
                        refreshFailed: false,
                        windows: [
                            { id: 'five_hour', remaining: 91, resetsAt: now + 7_200_000, durationMins: 300, pending: false },
                            { id: 'seven_day', remaining: 77, resetsAt: now + 172_800_000, durationMins: 10080, pending: false },
                        ],
                        resetCredits: null,
                    },
                ],
            })),
            readPoeBalance: vi.fn(async () => ({ points: 18500, status: 'ok', stale: false, capturedAt: now })),
        });

        const res = await runListMachines(port, { include_offline: true });
        expect(res.isError).toBe(false);
        expect(res.text).not.toContain('must-never-appear');
        const parsed = JSON.parse(res.text);

        const mini = parsed.machines.find((m: any) => m.id === 'mach-mini');
        const win = parsed.machines.find((m: any) => m.id === 'mach-win');
        expect(mini).toMatchObject({
            hostname: 'MacMini',
            platform: 'darwin',
            agentVersion: '0.15.9',
            claudeProvider: 'poe',
            cliAvailability: { claude: true, codex: true, agy: true },
            cliAccounts: { claude: { poolId: 'claude-main', label: 'Primary' } },
        });
        expect(mini.modelCatalogs.claude.models[0]).toMatchObject({ id: 'claude-sonnet-4-6', efforts: ['low', 'medium', 'high'] });
        expect(mini.capabilitiesUpdatedAt).toBeTruthy();

        expect(win).toMatchObject({
            hostname: 'workstation-win',
            platform: 'win32',
            agentVersion: '0.15.9',
            claudeProvider: 'native',
            cliAvailability: { claude: false, codex: true, agy: true },
        });
        expect(win.modelCatalogs.codex.models[0]).toMatchObject({ id: 'gpt-5.4', efforts: ['low', 'medium', 'high', 'xhigh'] });
        expect(win.modelCatalogs.agy.models[0]).toMatchObject({ id: 'gemini-3-pro', efforts: ['medium', 'high'] });

        expect(parsed.quotaSummary.source).toBe('merged-local-and-kv');
        expect(parsed.quotaSummary.poe).toMatchObject({ points: 18500, status: 'ok', stale: false });
        const codexSummary = parsed.quotaSummary.providers.find((p: any) => p.engine === 'codex');
        const claudeSummary = parsed.quotaSummary.providers.find((p: any) => p.engine === 'claude');
        expect(codexSummary).toMatchObject({
            fiveHour: { remaining: 82 },
            sevenDay: { remaining: 64 },
            usageCredits: { balance: 450, unlimited: false, stale: false },
            stale: false,
            refreshFailed: false,
        });
        expect(claudeSummary).toMatchObject({
            fiveHour: { remaining: 91 },
            sevenDay: { remaining: 77 },
        });

        // Non-admin shared runtime member never receives host owner quotaSummary or KV capabilities
        const memberPort = makePort({
            kv,
            actorRole: 'member',
            isSharedRuntime: true,
        });
        const memberRes = JSON.parse((await runListMachines(memberPort, { include_offline: true })).text);
        expect(memberRes.quotaSummary).toEqual({ source: 'none', providers: [] });
        expect(memberRes.machines.find((m: any) => m.id === 'mach-win')?.cliAccounts).toBeUndefined();
    });

    it('Tier 8: get_quota_status merges fresher cross-machine KV windows with local quota and returns cliCapabilitiesByMachine', async () => {
        const kv = createMemoryKv();
        const now = Date.now();
        await kv.set(
            QUOTA_KV_KEY,
            JSON.stringify({
                providers: [],
                machines: {
                    'mach-win': {
                        host: 'workstation-win',
                        publishedAt: now - 500,
                        providers: [
                            {
                                engine: 'codex',
                                poolId: 'codex-shared',
                                plan: 'pro',
                                capturedAt: now - 500,
                                stale: false,
                                refreshFailed: false,
                                windows: [{ id: 'five_hour', remaining: 94, resetsAt: now + 3_600_000, durationMins: 300, pending: false }],
                                resetCredits: null,
                            },
                        ],
                    },
                },
            }),
            -1,
        );
        await kv.set(
            MACHINE_CAPABILITIES_KV_KEY,
            JSON.stringify({
                version: 1,
                updatedAt: now,
                machines: {
                    'mach-win': {
                        machineId: 'mach-win',
                        hostname: 'workstation-win',
                        platform: 'win32',
                        agentVersion: '0.15.9',
                        cliAvailability: { claude: false, codex: true, agy: true },
                        claudeProvider: 'native',
                        modelCatalogs: {
                            codex: {
                                source: 'native',
                                stale: false,
                                runtimeVersion: '0.120.0',
                                capturedAt: now,
                                models: [
                                    { id: 'gpt-5.4', name: 'GPT-5.4', efforts: ['low', 'medium', 'high', 'xhigh'], isDefault: true },
                                    { id: 'gpt-5.3-codex-spark', name: 'Spark', efforts: ['low', 'medium'] },
                                ],
                            },
                        },
                        updatedAt: now,
                    },
                },
            }),
            -1,
        );

        const port = makePort({
            kv,
            readLocalQuota: vi.fn(async () => ({
                providers: [
                    {
                        engine: 'codex',
                        poolId: 'codex-shared',
                        plan: 'pro',
                        capturedAt: now - 90 * 60_000,
                        stale: true,
                        refreshFailed: true,
                        windows: [{ id: 'five_hour', remaining: 12, resetsAt: now + 1_800_000, durationMins: 300, pending: false }],
                        resetCredits: null,
                    },
                ],
            })),
        });

        const res = await runGetQuotaStatus(port, { include_usage_hours: 12 });
        expect(res.isError).toBe(false);
        const parsed = JSON.parse(res.text);
        expect(parsed.quotaSource).toBe('merged-local-and-kv');
        // Fresher non-stale WinPC sample (94%) wins over stale local sample (12%) for the shared pool
        expect(parsed.providerQuota.providers[0]).toMatchObject({
            engine: 'codex',
            poolId: 'codex-shared',
            stale: false,
            windows: [expect.objectContaining({ id: 'five_hour', remaining: 94 })],
        });
        expect(parsed.providerQuota.machines['mach-win']).toBeDefined();
        expect(parsed.providerQuota.machines['mach-mini']).toBeDefined();
        expect(parsed.cliCapabilitiesByMachine['mach-win']).toMatchObject({
            hostname: 'workstation-win',
            platform: 'win32',
            cliAvailability: { claude: false, codex: true, agy: true },
            claudeProvider: 'native',
            modelsByCli: {
                codex: {
                    defaultModel: 'gpt-5.4',
                    modelIds: ['gpt-5.4', 'gpt-5.3-codex-spark'],
                    effortsByModel: {
                        'gpt-5.4': ['low', 'medium', 'high', 'xhigh'],
                        'gpt-5.3-codex-spark': ['low', 'medium'],
                    },
                },
            },
        });
    });

    it('Tier 9: list_machines and get_quota_status report real-time host & account concurrency with zero cross-account leaks', async () => {
        const kv = createMemoryKv();
        const now = Date.now();
        await kv.set(
            MACHINE_CAPABILITIES_KV_KEY,
            JSON.stringify({
                version: 1,
                updatedAt: now,
                machines: {
                    'mach-mini': {
                        machineId: 'mach-mini',
                        hostname: 'MacMini',
                        platform: 'darwin',
                        agentVersion: '0.15.9',
                        cliAvailability: { claude: true, codex: true, agy: true },
                        claudeProvider: 'native',
                        modelCatalogs: {},
                        concurrency: {
                            activeTotal: 9,
                            activeOwner: 4,
                            activeShared: 5,
                            maxOwner: 12,
                            maxSharedAccount: 6,
                            maxMachineTotal: 30,
                            ownerRemaining: 8,
                            machineRemaining: 21,
                            unlimited: false,
                        },
                        updatedAt: now,
                    },
                    'mach-win': {
                        machineId: 'mach-win',
                        hostname: 'workstation-win',
                        platform: 'win32',
                        agentVersion: '0.15.9',
                        cliAvailability: { claude: false, codex: true, agy: true },
                        claudeProvider: 'native',
                        modelCatalogs: {},
                        concurrency: {
                            activeTotal: 1,
                            activeOwner: 1,
                            activeShared: 0,
                            maxOwner: 0,
                            maxSharedAccount: 0,
                            maxMachineTotal: 0,
                            ownerRemaining: null,
                            machineRemaining: null,
                            unlimited: true,
                        },
                        updatedAt: now,
                    },
                },
            }),
            -1,
        );

        const ownerPort = makePort({
            kv,
            hubWorkerSessionIds: () => ['sess-owner-2', 'sess-archived-worker'],
        });

        const listRes = JSON.parse((await runListMachines(ownerPort, { include_offline: true })).text);
        const mini = listRes.machines.find((m: any) => m.id === 'mach-mini');
        const win = listRes.machines.find((m: any) => m.id === 'mach-win');
        expect(mini.concurrency).toMatchObject({
            activeTotal: 9,
            activeOwner: 4,
            activeShared: 5,
            maxOwner: 12,
            maxMachineTotal: 30,
            ownerRemaining: 8,
            machineRemaining: 21,
            unlimited: false,
            currentAccountActive: 2, // sess-owner-1 (self) + sess-owner-2 (directory on MacMini)
        });
        expect(win.concurrency).toMatchObject({
            activeTotal: 1,
            ownerRemaining: null,
            machineRemaining: null,
            unlimited: true,
            currentAccountActive: 0,
        });
        expect(listRes.currentAccountConcurrency).toEqual({
            totalActiveSessions: 2,
            activeByMachine: { MacMini: 2 },
            activeHubWorkers: {
                liveCount: 1,
                totalBound: 2,
                liveSessionIds: ['sess-owner-2'],
            },
        });

        // get_quota_status ALSO reports currentAccountConcurrency and per-machine concurrency
        const quotaRes = JSON.parse((await runGetQuotaStatus(ownerPort, {})).text);
        expect(quotaRes.currentAccountConcurrency).toEqual({
            totalActiveSessions: 2,
            activeByMachine: { MacMini: 2 },
            activeHubWorkers: {
                liveCount: 1,
                totalBound: 2,
                liveSessionIds: ['sess-owner-2'],
            },
        });
        expect(quotaRes.cliCapabilitiesByMachine['mach-mini'].concurrency).toMatchObject({
            activeTotal: 9,
            ownerRemaining: 8,
            machineRemaining: 21,
            currentAccountActive: 2,
        });

        // Fallback when daemon KV has no concurrency yet: readLocalConcurrencyLimits computes local headroom
        const fallbackPort = makePort({
            readLocalConcurrencyLimits: () => ({ maxOwner: 8, maxSharedAccount: 4, maxMachineTotal: 16 }),
            readLocalCapabilities: () => ({
                machineId: 'mach-mini',
                hostname: 'MacMini',
                platform: 'darwin',
                agentVersion: '0.15.9',
                cliAvailability: { claude: true, codex: true, agy: true },
                claudeProvider: 'native',
                modelCatalogs: {},
                updatedAt: now,
            }),
        });
        const fallbackRes = JSON.parse((await runListMachines(fallbackPort, { include_offline: false })).text);
        expect(fallbackRes.machines[0].concurrency).toMatchObject({
            activeTotal: 2,
            activeOwner: 2,
            maxOwner: 8,
            ownerRemaining: 6,
            machineRemaining: 14,
            unlimited: false,
        });

        // Shared-runtime member sees ONLY its own concurrencyLimits + active count, never host owner/shared counts
        const memberPort = makePort({
            kv,
            actorRole: 'member',
            isSharedRuntime: true,
            fetchMachines: vi.fn(async () => [
                {
                    id: 'mach-mini',
                    name: 'MacMini',
                    active: true,
                    activeAt: now,
                    updatedAt: now,
                    concurrencyLimits: { accountLimit: 6, machineTotalLimit: 30 },
                },
            ]),
            listDirectorySessions: vi.fn(async () => [
                { sessionId: 'sess-member-2', descriptor: { machine: 'MacMini', engine: 'codex', title: 'Member worker' }, updatedAt: '2026-12-05T12:00:00Z' },
            ]),
        });
        const memberRes = JSON.parse((await runListMachines(memberPort, { include_offline: false })).text);
        expect(memberRes.machines[0].concurrency).toEqual({
            currentAccountActive: 2,
            accountLimit: 6,
            accountRemaining: 4,
            unlimited: false,
        });
        expect(memberRes.machines[0].concurrency.machineTotalLimit).toBeUndefined();
        expect(memberRes.machines[0].concurrency.activeOwner).toBeUndefined();
        expect(memberRes.machines[0].concurrency.activeShared).toBeUndefined();
    });

    it('uses LAN-accelerated 1-line setup ticket in manage_lan_ssh(get_setup_command) and falls back cleanly on legacy servers', async () => {
        const pubKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleValidPublicKeyMaterial1234567890 user@yulor';
        const ticketPort = makePort({
            lanSshRequest: vi.fn(async () => ({ publicKey: pubKey, fingerprint: 'SHA256:abc', devices: [] })),
            createSshSetupTicket: vi.fn(async () => ({
                token: 'tok123456789012345678901234',
                expiresAt: Date.now() + 600_000,
                oneLiner: "irm 'https://yulor.example/v1/lmc/ssh/setup/tok.ps1' | iex",
                cmdOneLiner: `powershell -NoProfile -ExecutionPolicy Bypass -Command "irm 'https://yulor.example/v1/lmc/ssh/setup/tok.ps1' | iex"`,
                localMsiAvailable: true,
                localNodeZipAvailable: true,
            })),
        });
        const accelRes = await runManageLanSsh(ticketPort, { action: 'get_setup_command', os: 'windows' });
        expect(accelRes.isError).toBe(false);
        const accelBody = JSON.parse(accelRes.text);
        expect(accelBody.localMsiAvailable).toBe(true);
        expect(accelBody.localNodeZipAvailable).toBe(true);
        expect(accelBody.command).toContain("irm 'https://yulor.example/v1/lmc/ssh/setup/tok.ps1' | iex");
        expect(accelBody.fallbackOfflineScript).toContain(pubKey);

        const legacyPort = makePort({
            lanSshRequest: vi.fn(async () => ({ publicKey: pubKey, fingerprint: 'SHA256:abc', devices: [] })),
            createSshSetupTicket: vi.fn(async () => { throw new Error('HTTP 403'); }),
        });
        const legacyRes = await runManageLanSsh(legacyPort, { action: 'get_setup_command', os: 'windows' });
        expect(legacyRes.isError).toBe(false);
        const legacyBody = JSON.parse(legacyRes.text);
        expect(legacyBody.localMsiAvailable).toBe(false);
        expect(legacyBody.command).toContain(pubKey);
    });

    it('sanitizes list_machines and get_quota_status for non-admin shared Hub sessions without exposing restriction policy names, host metadata, or percentages', async () => {
        const sharedPort = makePort({
            actorRole: 'member',
            isSharedRuntime: true,
            fetchMachines: async () => ([
                {
                    id: 'host-a',
                    name: '云端节点 1',
                    platform: 'linux',
                    agentVersion: '1.2.298',
                    active: true,
                    activeAt: Date.now(),
                    updatedAt: Date.now(),
                    canExecute: true,
                    allowedEngines: ['agy', 'codex', 'claude'],
                    cliAvailability: { agy: true, codex: true, claude: true },
                    modelCatalogs: { codex: { models: [{ id: 'gpt-6-luna' }] } },
                    egressStatus: { agy: 'ok', codex: 'region_restricted', claude: 'ok' },
                    concurrencyLimits: { accountLimit: 6, machineTotalLimit: 30 },
                    quotaHeadroom: {
                        agy: { fiveHourRemainingPct: 88, sevenDayRemainingPct: 70, status: 'ok' },
                        codex: { fiveHourRemainingPct: 16, sevenDayRemainingPct: 60, status: 'low' },
                        claude: { fiveHourRemainingPct: 92, sevenDayRemainingPct: 81, status: 'ok' },
                    },
                },
            ]),
            readAccountModelPolicy: () => ({
                allowedModels: { claude: ['claude-sonnet-5-5'] },
                workerOnlyEngines: ['codex'],
                workerOnlyModels: { claude: ['claude-fable-5-2'] },
                allowedEffortLevels: ['low', 'medium', 'high'],
                allowFastMode: false,
            }),
        });
        const res = await runListMachines(sharedPort, { include_offline: false });
        expect(res.isError).toBe(false);
        const body = JSON.parse(res.text);
        expect(body.currentMachine.hostname).toBeUndefined();
        expect(body.accountModelPolicy).toBeUndefined();
        expect(body.workerDispatchCapabilities).toEqual({
            modelsByEngine: { claude: ['claude-sonnet-5-5', 'claude-fable-5-2'] },
            effortLevels: ['low', 'medium', 'high'],
        });
        expect(body.machines[0].allowedEngines).toEqual(['agy', 'codex', 'claude']);
        expect(body.machines[0].cliAvailability).toEqual({ agy: true, codex: false, claude: true });
        expect(body.machines[0].modelCatalogs).toEqual({ codex: { models: [{ id: 'gpt-6-luna' }] } });
        expect(body.machines[0].hostname).toBeUndefined();
        expect(body.machines[0].platform).toBeUndefined();
        expect(body.machines[0].agentVersion).toBeUndefined();
        expect(body.machines[0].egressStatus).toBeUndefined();
        expect(body.machines[0].concurrencyLimits).toEqual({ accountLimit: 6 });
        expect(body.machines[0].quotaHeadroom).toEqual({
            agy: { status: 'ok' },
            codex: { status: 'low' },
            claude: { status: 'ok' },
        });
        expect(body.quotaSummary).toEqual({
            source: 'managed-nodes',
            byMachine: {
                '云端节点 1': {
                    agy: { status: 'ok' },
                    codex: { status: 'low' },
                    claude: { status: 'ok' },
                },
            },
        });
        expect(res.text).not.toContain('workerOnly');
        expect(res.text).not.toContain('allowFastMode');
        expect(res.text).not.toContain('region_restricted');
        expect(res.text).not.toContain('machineTotalLimit');

        const quotaRes = await runGetQuotaStatus(sharedPort, { include_usage_hours: 24 });
        expect(quotaRes.isError).toBe(false);
        const quotaBody = JSON.parse(quotaRes.text);
        expect(quotaBody.quotaSource).toBe('managed-nodes');
        expect(quotaBody.providerQuota).toBeNull();
        expect(quotaBody.poeBalance).toBeNull();
        expect(quotaBody.accountModelPolicy).toBeUndefined();
        expect(quotaBody.cliCapabilitiesByMachine).toBeUndefined();
        expect(quotaBody.workerDispatchCapabilities).toEqual({
            modelsByEngine: { claude: ['claude-sonnet-5-5', 'claude-fable-5-2'] },
            effortLevels: ['low', 'medium', 'high'],
        });
        expect(quotaBody.quotaHeadroomByMachine['云端节点 1'].egressStatus).toBeUndefined();
        expect(quotaBody.quotaHeadroomByMachine['云端节点 1'].quotaHeadroom.codex).toEqual({
            status: 'low',
        });
    });

    it('surfaces full admin hardware telemetry and sanitized non-admin hardwareHeadroom in list_machines and get_quota_status', async () => {
        const adminPort = makePort({
            actorRole: 'admin',
            isSharedRuntime: false,
            fetchMachines: async () => ([
                {
                    id: 'm-admin',
                    name: 'Host-Admin',
                    active: true,
                    activeAt: Date.now(),
                    updatedAt: Date.now(),
                    hardware: {
                        status: 'ok',
                        memoryTotalGb: 32,
                        memoryAvailableGb: 21.5,
                        memoryAvailablePct: 67,
                        cpuCores: 12,
                        cpuUsagePct: 14.2,
                        cpuIdlePct: 86,
                        load1m: 1.5,
                    },
                },
            ]),
        });
        const adminMachines = JSON.parse((await runListMachines(adminPort, {})).text);
        expect(adminMachines.machines[0].hardware).toMatchObject({
            status: 'ok',
            memoryTotalGb: 32,
            cpuCores: 12,
        });
        expect(adminMachines.machines[0].hardwareHeadroom).toBeUndefined();
        const adminQuota = JSON.parse((await runGetQuotaStatus(adminPort, {})).text);
        expect(adminQuota.hardwareByMachine['Host-Admin']).toMatchObject({
            status: 'ok',
            memoryTotalGb: 32,
            cpuCores: 12,
        });

        const memberPort = makePort({
            actorRole: 'member',
            isSharedRuntime: true,
            fetchMachines: async () => ([
                {
                    id: 'm-shared',
                    name: 'Cluster-Node-B',
                    active: true,
                    activeAt: Date.now(),
                    updatedAt: Date.now(),
                    allowedEngines: ['agy'],
                    quotaHeadroom: { agy: { fiveHourRemainingPct: 85, status: 'ok' } },
                    // Even if raw hardware were somehow present on summary, non-admin output MUST strip it
                    hardware: { status: 'tight', memoryTotalGb: 64, cpuCores: 16 } as never,
                    hardwareHeadroom: { status: 'tight', memoryAvailablePct: 6, cpuIdlePct: 9 },
                },
            ]),
        });
        const memberMachines = JSON.parse((await runListMachines(memberPort, {})).text);
        expect(memberMachines.machines[0].hardwareHeadroom).toEqual({
            status: 'tight',
        });
        expect(memberMachines.machines[0].hardware).toBeUndefined();
        const memberQuota = JSON.parse((await runGetQuotaStatus(memberPort, {})).text);
        expect(memberQuota.quotaHeadroomByMachine['Cluster-Node-B'].hardwareHeadroom).toEqual({
            status: 'tight',
        });
        expect(memberQuota.hardwareByMachine['Cluster-Node-B']).toEqual({
            status: 'tight',
        });
    });

    it('uses server-authoritative currentAccountActive per opaque cloud node so remote-node concurrency never drops to 0 or double-counts', async () => {
        const now = Date.now();
        const multiNodeMemberPort = makePort({
            actorRole: 'member',
            isSharedRuntime: true,
            machineId: () => 'mach-mini',
            fetchMachines: vi.fn(async () => [
                {
                    id: 'mach-mini',
                    name: '云端节点 1',
                    active: true,
                    activeAt: now,
                    updatedAt: now,
                    canExecute: true,
                    allowedEngines: ['agy', 'codex'],
                    concurrencyLimits: { accountLimit: 6 },
                    currentAccountActive: 1,
                },
                {
                    id: 'mach-remote',
                    name: '云端节点 2',
                    active: true,
                    activeAt: now,
                    updatedAt: now,
                    canExecute: true,
                    allowedEngines: ['claude', 'codex'],
                    concurrencyLimits: { accountLimit: 6 },
                    currentAccountActive: 5,
                },
            ]),
            listDirectorySessions: vi.fn(async () => [
                { sessionId: 'sess-owner-1', descriptor: { machine: 'Host-Real-A', engine: 'agy', title: 'Hub' }, updatedAt: '2026-12-18T05:00:00Z' },
                { sessionId: 'sess-r1', descriptor: { machine: 'Host-Real-B', engine: 'claude', title: 'W1' }, updatedAt: '2026-12-18T05:01:00Z' },
                { sessionId: 'sess-r2', descriptor: { machine: 'Host-Real-B', engine: 'claude', title: 'W2' }, updatedAt: '2026-12-18T05:02:00Z' },
                { sessionId: 'sess-r3', descriptor: { machine: 'Host-Real-B', engine: 'codex', title: 'W3' }, updatedAt: '2026-12-18T05:03:00Z' },
                { sessionId: 'sess-r4', descriptor: { machine: 'Host-Real-B', engine: 'codex', title: 'W4' }, updatedAt: '2026-12-18T05:04:00Z' },
                { sessionId: 'sess-r5', descriptor: { machine: 'Host-Real-B', engine: 'claude', title: 'W5' }, updatedAt: '2026-12-18T05:05:00Z' },
            ]),
        });

        const listRes = await runListMachines(multiNodeMemberPort, { include_offline: false });
        expect(listRes.isError).toBe(false);
        expect(listRes.text).not.toContain('Host-Real-A');
        expect(listRes.text).not.toContain('Host-Real-B');
        const listBody = JSON.parse(listRes.text);
        const node1 = listBody.machines.find((m: any) => m.id === 'mach-mini');
        const node2 = listBody.machines.find((m: any) => m.id === 'mach-remote');
        expect(node1.concurrency).toEqual({
            currentAccountActive: 1,
            accountLimit: 6,
            accountRemaining: 5,
            unlimited: false,
        });
        expect(node2.concurrency).toEqual({
            currentAccountActive: 5,
            accountLimit: 6,
            accountRemaining: 1,
            unlimited: false,
        });
        expect(listBody.currentAccountConcurrency).toEqual({
            totalActiveSessions: 6,
            activeByMachine: { '云端节点 1': 1, '云端节点 2': 5 },
        });

        const quotaBody = JSON.parse((await runGetQuotaStatus(multiNodeMemberPort, {})).text);
        expect(quotaBody.currentAccountConcurrency).toEqual({
            totalActiveSessions: 6,
            activeByMachine: { '云端节点 1': 1, '云端节点 2': 5 },
        });
    });
});

describe('ended sessions in the Yulor tools', () => {
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString();
    const live = { sessionId: 'live', descriptor: { machine: 'MacMini', engine: 'codex', title: 'Report draft' }, updatedAt: hoursAgo(1), active: true };
    const ended = { sessionId: 'ended', descriptor: { machine: 'MacMini', engine: 'claude', title: 'Report data' }, updatedAt: hoursAgo(6), active: false };
    const lastWeek = { sessionId: 'last-week', descriptor: { machine: 'MacMini', engine: 'agy', title: 'Report plan' }, updatedAt: hoursAgo(24 * 5), active: false };
    const setup = () => {
        const listDirectorySessions = vi.fn(async (options?: { includeInactive?: boolean }) =>
            options?.includeInactive ? [live, ended, lastWeek] : [live]);
        return { listDirectorySessions, port: makePort({ listDirectorySessions }) };
    };

    it('search_sessions finds them by default and can be limited to live ones', async () => {
        const { port } = setup();
        const all = JSON.parse((await runSearchSessions(port, { query: 'report' })).text);
        expect(all.sessions.map((s: any) => [s.sessionId, s.active, s.updatedAt])).toEqual([
            ['live', true, live.updatedAt], ['ended', false, ended.updatedAt], ['last-week', false, lastWeek.updatedAt],
        ]);
        const liveOnly = JSON.parse((await runSearchSessions(port, { query: 'report', include_inactive: false })).text);
        expect(liveOnly.sessions.map((s: any) => s.sessionId)).toEqual(['live']);
    });

    it('recaps include them without presenting them as active', async () => {
        const { port } = setup();
        const workspace = JSON.parse((await runGetWorkspaceRecap(port, { hours: 24 })).text);
        expect(workspace.activeSessions.map((s: any) => [s.sessionId, s.active])).toEqual([['live', true]]);
        expect(workspace.inactiveSessions.map((s: any) => [s.sessionId, s.active])).toEqual([['ended', false]]);
        const reflect = JSON.parse((await runGetReflectRecap(port, { range_days: '7' })).text);
        expect(reflect).toMatchObject({ totalSessions: 3, activeSessions: 1 });
        expect(reflect.sessions.map((s: any) => [s.sessionId, s.active])).toEqual([['live', true], ['ended', false], ['last-week', false]]);
    });

    it('never count toward concurrency in get_quota_status or list_machines', async () => {
        const { port, listDirectorySessions } = setup();
        const quota = JSON.parse((await runGetQuotaStatus(port, {})).text);
        const machines = JSON.parse((await runListMachines(port, {})).text);
        expect(listDirectorySessions).toHaveBeenCalledTimes(2);
        for (const [options] of listDirectorySessions.mock.calls) expect(options?.includeInactive).not.toBe(true);
        // The live peer and this session itself.
        expect(quota.currentAccountConcurrency.totalActiveSessions).toBe(2);
        expect(machines.currentAccountConcurrency.totalActiveSessions).toBe(2);
        expect(JSON.stringify(machines)).not.toContain('ended');
    });

    it('hides privately isolated peer sessions from search_sessions, workspace recap, and reflect recap', async () => {
        const nowIso = new Date().toISOString();
        const isolatedEntries = [
            { sessionId: 'normal-peer', active: true, updatedAt: nowIso, descriptor: { machine: 'm1', engine: 'Antigravity', title: 'Normal Work Chat', path: '/a' } },
            { sessionId: 'private-peer', active: true, updatedAt: nowIso, descriptor: { machine: 'm1', engine: 'Antigravity', title: 'Private Secret Chat', path: '/b', isolated: true } },
        ];
        const port = makePort({
            listDirectorySessions: vi.fn(async () => isolatedEntries as any),
        });
        const search = JSON.parse((await runSearchSessions(port, {})).text);
        expect(search.sessions.map((r: any) => r.sessionId)).toEqual(['normal-peer']);
        const workspace = JSON.parse((await runGetWorkspaceRecap(port, { hours: 24 })).text);
        expect(workspace.activeSessions.map((s: any) => s.sessionId)).toEqual(['normal-peer']);
        const reflect = JSON.parse((await runGetReflectRecap(port, { range_days: '7' })).text);
        expect(reflect.sessions.map((s: any) => s.sessionId)).toEqual(['normal-peer']);
    });
});

describe('v2.10.94 Yulor self-MCP tools (versions, OAuth, Connect pairing, missions, feedback)', () => {
    it('supports marketplace version history, rollback with targetVersion, and OAuth actions', async () => {
        const calls: Array<{ method: string; path: string; body?: unknown }> = [];
        const port = makePort({
            marketplaceRequest: vi.fn(async (method, path, body) => {
                calls.push({ method, path, body });
                if (path.endsWith('/oauth/start')) {
                    return { authorizeUrl: 'https://idp.example.com/authorize?state=abc', expiresAt: 1900000000 };
                }
                return { ok: true, method, path };
            }),
        });

        const verRes = await runManageExtensions(port, { action: 'list_versions', item_id: 'my-skill' });
        expect(verRes.isError).toBe(false);
        expect(calls[0]).toEqual({ method: 'GET', path: '/v1/lmc/marketplace/custom/my-skill/versions', body: undefined });

        const rbRes = await runManageExtensions(port, {
            action: 'rollback',
            item_id: 'my-skill',
            version: 2,
            change_note: 'Restore v2',
        });
        expect(rbRes.isError).toBe(false);
        expect(calls[1]).toEqual({
            method: 'POST',
            path: '/v1/lmc/marketplace/custom/my-skill/rollback',
            body: { targetVersion: 2, changeNote: 'Restore v2' },
        });

        const oauthStart = await runManageExtensions(port, { action: 'oauth_start', item_id: 'dingtalk-mcp' });
        expect(oauthStart.isError).toBe(false);
        expect(JSON.parse(oauthStart.text).authorizeUrl).toBe('https://idp.example.com/authorize?state=abc');
        expect(calls[2]).toEqual({ method: 'POST', path: '/v1/lmc/marketplace/items/dingtalk-mcp/oauth/start', body: {} });

        const oauthStatus = await runManageExtensions(port, { action: 'oauth_status', item_id: 'dingtalk-mcp' });
        expect(oauthStatus.isError).toBe(false);
        expect(calls[3]).toEqual({ method: 'GET', path: '/v1/lmc/marketplace/items/dingtalk-mcp/oauth/status', body: undefined });

        const oauthDisc = await runManageExtensions(port, { action: 'oauth_disconnect', item_id: 'dingtalk-mcp' });
        expect(oauthDisc.isError).toBe(false);
        expect(calls[4]).toEqual({ method: 'DELETE', path: '/v1/lmc/marketplace/items/dingtalk-mcp/oauth', body: undefined });

        const adminRb = await runAdminManageMarketplace(port, {
            action: 'rollback',
            item_id: 'team-mcp',
            version: 1,
            change_note: 'Revert',
        });
        expect(adminRb.isError).toBe(false);
        expect(calls[5]).toEqual({
            method: 'POST',
            path: '/v1/lmc/marketplace/admin/items/team-mcp/rollback',
            body: { targetVersion: 1, changeNote: 'Revert' },
        });
    });

    it('surfaces Yulor Connect pairingCode, pairingUri, and connectApps in manage_lan_ssh(get_setup_command)', async () => {
        const port = makePort({
            createSshSetupTicket: vi.fn(async () => ({
                oneLiner: 'irm https://yulor.example.com/v1/lmc/ssh/setup/tok | iex',
                pairingCode: 'AB23-CD45',
                pairingUri: 'yulor-connect://pair?server=https%3A%2F%2Fyulor.example.com&code=AB23-CD45',
                connectApps: { windows: { available: true, url: 'https://yulor.example.com/v1/lmc/ssh/connect-app/windows' } },
                localMsiAvailable: true,
                localNodeZipAvailable: true,
                expiresAt: 1900000000000,
            })),
        });
        const res = await runManageLanSsh(port, { action: 'get_setup_command', os: 'windows' });
        expect(res.isError).toBe(false);
        const body = JSON.parse(res.text);
        expect(body.pairingCode).toBe('AB23-CD45');
        expect(body.pairingUri).toContain('yulor-connect://pair');
        expect(body.connectApps.windows.available).toBe(true);
    });

    it('supports manage_missions (list, get, morning_brief, propose_draft) and manage_feedback', async () => {
        const calls: Array<{ method: string; path: string; body?: unknown }> = [];
        const port = makePort({
            marketplaceRequest: vi.fn(async (method, path, body) => {
                calls.push({ method, path, body });
                return { ok: true };
            }),
        });

        expect((await runManageMissions(port, { action: 'list' })).isError).toBe(false);
        expect(calls[0]).toEqual({ method: 'GET', path: '/v1/lmc/missions', body: undefined });

        expect((await runManageMissions(port, {
            action: 'propose_draft',
            title: 'Nightly cleanup',
            goal: 'Verify logs and run tests',
            max_turns: 20,
            agent_name: '夜班研发员',
            agent_role: '研发值守',
            agent_icon: 'code',
        })).isError).toBe(false);
        expect(calls[1]).toEqual({
            method: 'POST',
            path: '/v1/lmc/missions/session-draft',
            body: {
                title: 'Nightly cleanup',
                goal: 'Verify logs and run tests',
                agentName: '夜班研发员',
                agentRole: '研发值守',
                agentIcon: 'code',
                sessionId: 'sess-owner-1',
                machineId: 'mach-mini',
                budget: { maxTurns: 20 },
            },
        });

        expect((await runManageFeedback(port, { action: 'summary' })).isError).toBe(false);
        expect(calls[2]).toEqual({ method: 'GET', path: '/v1/lmc/feedback/summary', body: undefined });

        expect((await runManageFeedback(port, {
            action: 'triage',
            feedback_id: 'fb-1',
            status: 'resolved',
            fixed_in_version: '2.10.94',
            admin_note: 'Fixed OAuth support',
        })).isError).toBe(false);
        expect(calls[3]).toEqual({
            method: 'PATCH',
            path: '/v1/lmc/feedback/fb-1/triage',
            body: { status: 'resolved', fixedInVersion: '2.10.94', adminNote: 'Fixed OAuth support' },
        });

        // Shared runtime defaults list to /by-session/<sessionId>
        const sharedPort = makePort({
            isSharedRuntime: true,
            marketplaceRequest: vi.fn(async (method, path) => ({ ok: true, method, path })),
        });
        const sharedList = JSON.parse((await runManageMissions(sharedPort, { action: 'list' })).text);
        expect(sharedList.path).toBe('/v1/lmc/missions/by-session/sess-owner-1');

        // manage_routines persists, preserves, updates, and clears cyber-employee persona fields
        const createdRt = await runManageRoutines(port, {
            action: 'upsert',
            id: 'rt-crew-1',
            title: '晨报汇总',
            prompt: '汇总昨日指标',
            schedule_kind: 'daily',
            time_of_day: '08:30',
            agent_name: '日报整理员',
            agent_role: '日报助手',
            agent_icon: 'document',
        });
        expect(createdRt.isError).toBe(false);
        expect(JSON.parse(createdRt.text).routine).toMatchObject({
            id: 'rt-crew-1',
            agentName: '日报整理员',
            agentRole: '日报助手',
            agentIcon: 'document',
        });

        // Partial update without persona args preserves existing persona fields
        const partialRt = await runManageRoutines(port, {
            action: 'upsert',
            id: 'rt-crew-1',
            last_summary: '昨日数据已推送',
        });
        expect(partialRt.isError).toBe(false);
        expect(JSON.parse(partialRt.text).routine).toMatchObject({
            agentName: '日报整理员',
            agentRole: '日报助手',
            agentIcon: 'document',
            lastSummary: '昨日数据已推送',
        });

        // Explicit null / empty string clears persona fields
        const clearedRt = await runManageRoutines(port, {
            action: 'upsert',
            id: 'rt-crew-1',
            agent_name: '',
            agent_role: null,
            agent_icon: null,
        });
        expect(clearedRt.isError).toBe(false);
        expect(JSON.parse(clearedRt.text).routine).toMatchObject({
            agentName: null,
            agentRole: null,
            agentIcon: null,
        });
    });

    it('supports manage_shop_workshop: guide, local PNG validation & upload, shared-root confinement, update, withdraw, admin_list, and group-bot exclusion', async () => {
        expect(GROUP_BOT_EXCLUDED_TOOL_NAMES.has('manage_shop_workshop')).toBe(true);

        const calls: Array<{ method: string; path: string; body?: any }> = [];
        const port = makePort({
            marketplaceRequest: vi.fn(async (method, path, body) => {
                calls.push({ method, path, body });
                return { success: true, method, path };
            }),
        });

        const guide = await runManageShopWorkshop(port, { action: 'guide' });
        expect(guide.isError).toBe(false);
        const guideJson = JSON.parse(guide.text);
        expect(guideJson.economics.pricing).toEqual({ frame: 300, banner: 300, title: 300, bubble: 500, shell_skin: 500 });
        expect(guideJson.economics.creatorRoyaltyRate).toBe('20%');
        expect(guideJson.artSpecs.frame.exactGeometry).toContain('512 / frame_scale');
        expect(guideJson.artSpecs.banner.safeZone).toContain('y=20%..80%');
        expect(guideJson.artSpecs.bubble.sticker).toContain('42x42px');
        expect(guideJson.limits.maxItemsPerCreator).toBe(40);
        // guide fetches live server rules from /v1/lmc/honors/workshop once
        expect(calls).toHaveLength(1);
        expect(calls[0]).toEqual({ method: 'GET', path: '/v1/lmc/honors/workshop', body: undefined });
        calls.length = 0;

        expect((await runManageShopWorkshop(port, { action: 'submit', kind: 'shell_skin', name_zh: 'Paper' })).isError).toBe(true);
        const ink = '#000000', bg = '#ffffff';
        const palette = { canvasBg: bg, canvasText: ink, canvasTextMuted: ink, sidebarBg: bg, sidebarActiveBg: bg,
            sidebarActiveText: ink, accent: ink, accentText: bg, composerBg: bg, composerBorder: ink, headerBg: bg, headerTint: ink };
        const dark = { ...palette, canvasBg: ink, canvasText: bg, canvasTextMuted: bg, sidebarBg: ink,
            composerBg: ink, headerBg: ink, headerTint: bg };
        const config = { light: palette, dark };
        expect((await runManageShopWorkshop(port, { action: 'submit', kind: 'shell_skin', name_zh: 'Paper',
            shell_skin_config: { light: palette, dark: palette } })).isError).toBe(true);
        expect(calls).toHaveLength(0);
        await runManageShopWorkshop(port, { action: 'submit', kind: 'shell_skin', name_zh: 'Paper', shell_skin_config: config });
        await runManageShopWorkshop(port, { action: 'update', item_id: 'paper', shell_skin_config: config });
        expect(calls.map(c => c.body.shellSkinConfig)).toEqual([config, config]);
        calls.length = 0;

        const dir = mkdtempSync(join(tmpdir(), 'yulor-ws-tool-'));
        const sharedRoot = mkdtempSync(join(tmpdir(), 'yulor-ws-member-'));
        const prevWsRoot = process.env.LMC_SHARED_WORKSPACE_ROOT;
        const prevUserRoot = process.env.LMC_SHARED_USER_ROOT;
        try {
            const pngPath = join(dir, 'frame.png');
            const fakeSvgPath = join(dir, 'evil.svg');
            const memberPngPath = join(sharedRoot, 'member-frame.png');
            const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
            writeFileSync(pngPath, pngBytes);
            writeFileSync(fakeSvgPath, '<svg><script>alert(1)</script></svg>');
            writeFileSync(memberPngPath, pngBytes);

            // Rejects SVG/non-image before hitting server
            const bad = await runManageShopWorkshop(port, {
                action: 'submit',
                kind: 'frame',
                name_zh: '恶意框',
                image_path: fakeSvgPath,
            });
            expect(bad.isError).toBe(true);
            expect(bad.text).toMatch(/Unsupported or corrupted image/);
            expect(calls).toHaveLength(0);

            // Shared-runtime fails closed when no isolated root env is set
            delete process.env.LMC_SHARED_WORKSPACE_ROOT;
            delete process.env.LMC_SHARED_USER_ROOT;
            const sharedCalls: Array<{ method: string; path: string; body?: any }> = [];
            const sharedPort = makePort({
                isSharedRuntime: true,
                marketplaceRequest: vi.fn(async (method, path, body) => {
                    sharedCalls.push({ method, path, body });
                    return { success: true };
                }),
            });
            const noRoot = await runManageShopWorkshop(sharedPort, {
                action: 'submit',
                kind: 'frame',
                name_zh: '无沙盒根',
                image_path: memberPngPath,
            });
            expect(noRoot.isError).toBe(true);
            expect(noRoot.text).toMatch(/require an isolated member workspace root/);

            // With LMC_SHARED_WORKSPACE_ROOT set: blocks host files (and non-existent paths with identical error — no existence oracle)
            process.env.LMC_SHARED_WORKSPACE_ROOT = sharedRoot;
            const outside = await runManageShopWorkshop(sharedPort, {
                action: 'submit',
                kind: 'frame',
                name_zh: '越界框',
                image_path: pngPath,
            });
            const missingOutside = await runManageShopWorkshop(sharedPort, {
                action: 'submit',
                kind: 'frame',
                name_zh: '越界探针',
                image_path: join(dir, 'does-not-exist-999.png'),
            });
            expect(outside.isError).toBe(true);
            expect(missingOutside.isError).toBe(true);
            expect(outside.text).toBe(missingOutside.text);
            expect(outside.text).toMatch(/isolated member workspace/);

            // Allows genuine image inside LMC_SHARED_WORKSPACE_ROOT
            const sharedOk = await runManageShopWorkshop(sharedPort, {
                action: 'submit',
                kind: 'frame',
                name_zh: '成员作品',
                image_path: memberPngPath,
            });
            expect(sharedOk.isError).toBe(false);
            expect(sharedCalls).toHaveLength(1);

            // Valid PNG submit encodes magic-checked image cleanly
            const sub = await runManageShopWorkshop(port, {
                action: 'submit',
                kind: 'frame',
                name_zh: '测试工坊框',
                slug: 'test_ws_frame',
                frame_scale: 1.4,
                image_path: pngPath,
            });
            expect(sub.isError).toBe(false);
            expect(calls[0]).toEqual({
                method: 'POST',
                path: '/v1/lmc/honors/workshop/items',
                body: {
                    kind: 'frame',
                    nameZh: '测试工坊框',
                    slug: 'test_ws_frame',
                    frameScale: 1.4,
                    image: { mimeType: 'image/png', base64: pngBytes.toString('base64') },
                },
            });

            expect((await runManageShopWorkshop(port, { action: 'list_mine' })).isError).toBe(false);
            expect(calls[1].path).toBe('/v1/lmc/honors/workshop/mine');

            expect((await runManageShopWorkshop(port, {
                action: 'update',
                item_id: 'shop_item:custom_test_ws_frame',
                name_zh: '测试工坊框 v2',
                change_note: '调整圆孔比例',
            })).isError).toBe(false);
            expect(calls[2]).toEqual({
                method: 'PATCH',
                path: '/v1/lmc/honors/workshop/items/shop_item%3Acustom_test_ws_frame',
                body: { nameZh: '测试工坊框 v2', changeNote: '调整圆孔比例' },
            });

            expect((await runManageShopWorkshop(port, {
                action: 'versions',
                item_id: 'shop_item:custom_test_ws_frame',
            })).isError).toBe(false);
            expect(calls[3]).toEqual({
                method: 'GET',
                path: '/v1/lmc/honors/workshop/items/shop_item%3Acustom_test_ws_frame/versions',
                body: undefined,
            });

            expect((await runManageShopWorkshop(port, {
                action: 'rollback',
                item_id: 'shop_item:custom_test_ws_frame',
                target_version: 1,
                change_note: '回滚至稳定版',
            })).isError).toBe(false);
            expect(calls[4]).toEqual({
                method: 'POST',
                path: '/v1/lmc/honors/workshop/items/shop_item%3Acustom_test_ws_frame/rollback',
                body: { targetVersion: 1, changeNote: '回滚至稳定版' },
            });

            expect((await runManageShopWorkshop(port, {
                action: 'rollback',
                item_id: 'shop_item:custom_test_ws_frame',
            })).isError).toBe(true);

            expect((await runManageShopWorkshop(port, {
                action: 'admin_list',
                status: 'pending',
            })).isError).toBe(false);
            expect(calls[5]).toEqual({
                method: 'GET',
                path: '/v1/lmc/honors/admin/workshop?status=pending',
                body: undefined,
            });

            expect((await runManageShopWorkshop(port, {
                action: 'withdraw',
                item_id: 'shop_item:custom_test_ws_frame',
            })).isError).toBe(false);
            expect(calls[6]).toEqual({
                method: 'DELETE',
                path: '/v1/lmc/honors/workshop/items/shop_item%3Acustom_test_ws_frame',
                body: undefined,
            });

            // Styled workshop title with palette, effect, right mini icon sticker, and clear_sticker update
            expect((await runManageShopWorkshop(port, {
                action: 'submit',
                kind: 'title',
                name_zh: '鎏金星火',
                title_zh: '鎏金星火',
                title_palette: 'gilded_gold',
                title_effect: 'shimmer',
                title_icon_position: 'right',
                sticker_path: pngPath,
                change_note: '含配色与小图标',
            })).isError).toBe(false);
            expect(calls[7]).toEqual({
                method: 'POST',
                path: '/v1/lmc/honors/workshop/items',
                body: {
                    kind: 'title',
                    nameZh: '鎏金星火',
                    titleZh: '鎏金星火',
                    titlePalette: 'gilded_gold',
                    titleEffect: 'shimmer',
                    titleIconPosition: 'right',
                    changeNote: '含配色与小图标',
                    stickerImage: { mimeType: 'image/png', base64: pngBytes.toString('base64') },
                },
            });

            expect((await runManageShopWorkshop(port, {
                action: 'update',
                item_id: 'shop_item:custom_gilded_title',
                title_palette: 'obsidian_aurora',
                title_effect: 'metallic',
                clear_sticker: true,
            })).isError).toBe(false);
            expect(calls[8]).toEqual({
                method: 'PATCH',
                path: '/v1/lmc/honors/workshop/items/shop_item%3Acustom_gilded_title',
                body: {
                    titlePalette: 'obsidian_aurora',
                    titleEffect: 'metallic',
                    clearSticker: true,
                },
            });

            const guideOut = await runManageShopWorkshop(port, { action: 'guide' });
            expect(guideOut.isError).toBe(false);
            expect(guideOut.text).toContain('obsidian_aurora');
            expect(guideOut.text).toContain('title_effect');
            expect(guideOut.text).toContain('title_icon_position');
        } finally {
            if (prevWsRoot === undefined) delete process.env.LMC_SHARED_WORKSPACE_ROOT;
            else process.env.LMC_SHARED_WORKSPACE_ROOT = prevWsRoot;
            if (prevUserRoot === undefined) delete process.env.LMC_SHARED_USER_ROOT;
            else process.env.LMC_SHARED_USER_ROOT = prevUserRoot;
            rmSync(dir, { recursive: true, force: true });
            rmSync(sharedRoot, { recursive: true, force: true });
        }
    });
});
