import { describe, expect, it, vi } from 'vitest';
import {
    runGetQuotaStatus,
    runGetWorkspaceRecap,
    runListMachines,
    runListPublishedFiles,
    runManageLanSsh,
    runManageRoutines,
    runSendNotification,
    type YulorToolPort,
} from './tools';
import {
    decodeKvUtf8,
    encodeKvUtf8,
    evaluateRoutineDueBucket,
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
        sessionId: 'sess-main-1',
        sessionTitle: () => 'Yulor Workspace',
        machineId: () => 'mach-primary',
        webappUrl: 'https://yulor.example.test',
        kv,
        listDirectorySessions: vi.fn(async () => [
            { sessionId: 'sess-worker-2', descriptor: { machine: 'Workstation', engine: 'codex', title: 'Backend API', path: '/repo' }, updatedAt: '2026-11-27T03:00:00Z' },
        ]),
        sendMail: vi.fn(async () => ({ ok: true })),
        readLocalQuota: vi.fn(async () => ({ providers: [{ engine: 'agy', windows: [{ id: 'seven_day', remaining: 90.9 }] }] })),
        readPoeBalance: vi.fn(async () => ({ points: 12000 })),
        fetchMachines: vi.fn(async () => [
            { id: 'mach-primary', active: true, activeAt: 1795748000000, updatedAt: 1795748000000 },
            { id: 'mach-secondary', active: false, activeAt: 1795648000000, updatedAt: 1795648000000 },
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
                    hostName: 'HostMachine',
                    devices: [{ alias: 'my-pc', host: '192.168.1.50', port: 22, username: 'alice', os: 'windows' }],
                };
            }
            if (method === 'POST' && suffix === '/test') {
                return { ok: true, latencyMs: 42, sshConfigPath: '/tmp/lan-ssh/config', devices: [body] };
            }
            if (method === 'DELETE') {
                return { removed: true, devices: [] };
            }
            return { ok: true };
        }),
        marketplaceRequest: vi.fn(async () => ({ revision: 1, isAdmin: true, items: [], managedSecrets: [], summary: {} })),
        ...overrides,
    };
}

describe('Yulor platform & routine MCP tools', () => {
    it('round-trips UTF-8 KV values cleanly through base64', () => {
        const sample = JSON.stringify({ version: 1, routines: [{ title: '每日早报巡检 🚀', prompt: '检查服务' }] });
        expect(decodeKvUtf8(encodeKvUtf8(sample))).toBe(sample);
    });

    it('get_quota_status reads local quota or falls back to KV snapshot', async () => {
        const port = makePort();
        const localRes = await runGetQuotaStatus(port, { include_usage_hours: 24 });
        expect(localRes.isError).toBe(false);
        const parsed = JSON.parse(localRes.text);
        expect(parsed.quotaSource).toBe('local-daemon-source');
        expect(parsed.providerQuota.providers[0].engine).toBe('agy');
        expect(parsed.poeBalance.points).toBe(12000);

        const kv = createMemoryKv();
        await kv.set(QUOTA_KV_KEY, JSON.stringify({ providers: [{ engine: 'codex', windows: [] }], sourceHost: 'Primary' }), -1);
        const remotePort = makePort({ kv, readLocalQuota: vi.fn(async () => null) });
        const remoteRes = await runGetQuotaStatus(remotePort, {});
        expect(remoteRes.isError).toBe(false);
        expect(JSON.parse(remoteRes.text).quotaSource).toBe('kv-snapshot');
    });

    it('list_machines, send_notification, get_workspace_recap, and list_published_files return expected snapshots', async () => {
        const port = makePort();
        const machinesRes = JSON.parse((await runListMachines(port, { include_offline: false })).text);
        expect(machinesRes.machines).toHaveLength(1);
        expect(machinesRes.machines[0].isCurrentMachine).toBe(true);

        const pushRes = JSON.parse((await runSendNotification(port, { title: 'Check done', body: 'All healthy' })).text);
        expect(pushRes.delivery.result).toBe('sent');

        const recapRes = JSON.parse((await runGetWorkspaceRecap(port, { hours: 24 })).text);
        expect(recapRes.activeSessions.map((s: any) => s.sessionId)).toEqual(['sess-worker-2']);

        const filesRes = JSON.parse((await runListPublishedFiles(port, { limit: 10 })).text);
        expect(filesRes.files[0].url).toBe('https://yulor.example.test/saved-files/file-1');
    });

    it('manage_routines supports create, list, toggle, run_now, and delete with KV CAS', async () => {
        const port = makePort();
        const created = JSON.parse((await runManageRoutines(port, {
            action: 'upsert',
            id: 'rt-daily-check',
            title: 'Morning check',
            prompt: 'Inspect service health',
            schedule_kind: 'daily',
            time_of_day: '09:00',
        })).text);
        expect(created.mode).toBe('created');
        expect(created.routine.sessionId).toBe('sess-main-1');

        const toggled = JSON.parse((await runManageRoutines(port, { action: 'toggle', id: 'rt-daily-check', enabled: false })).text);
        expect(toggled.routine.enabled).toBe(false);

        const ran = JSON.parse((await runManageRoutines(port, { action: 'run_now', id: 'rt-daily-check' })).text);
        expect(ran.delivered).toBe(true);
        expect(port.dispatchRoutinePrompt).toHaveBeenCalledTimes(1);

        const deleted = JSON.parse((await runManageRoutines(port, { action: 'delete', id: 'rt-daily-check' })).text);
        expect(deleted.deletedId).toBe('rt-daily-check');

        const listed = JSON.parse((await runManageRoutines(port, { action: 'list' })).text);
        expect(listed.count).toBe(0);
    });

    it('daemon runner claims due bucket exactly once via CAS under concurrent ticks', async () => {
        const kv = createMemoryKv();
        const routine: ScheduledRoutine = {
            id: 'rt-interval',
            title: 'Hourly check',
            sessionId: 'sess-main-1',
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

    it('manage_lan_ssh generates setup scripts, tests/saves, and removes personal devices', async () => {
        const port = makePort();
        const status = await runManageLanSsh(port, { action: 'status' });
        expect(status.isError).toBe(false);
        const statusData = JSON.parse(status.text);
        expect(statusData.suggestedNextAlias).toBe('my-pc-2');
        expect(statusData.multiMachineSupported).toBe(true);

        const setupWin = await runManageLanSsh(port, { action: 'get_setup_command', os: 'windows' });
        expect(setupWin.isError).toBe(false);
        const winData = JSON.parse(setupWin.text);
        expect(winData.command).toContain('administrators_authorized_keys');
        expect(winData.command).toContain('ssh-ed25519 AAAAC3Nza');

        const saved = await runManageLanSsh(port, {
            action: 'test_and_save',
            alias: 'office-win',
            host: '192.168.1.88',
            username: 'alice',
            os: 'windows',
        });
        expect(saved.isError).toBe(false);
        expect(saved.text).toContain('office-win');

        const removed = await runManageLanSsh(port, { action: 'remove', alias: 'office-win' });
        expect(removed.isError).toBe(false);
        expect(JSON.parse(removed.text).removed).toBe(true);
    });

    it('sanitizeDiagnosticUrl strips query tokens, fragments, and userinfo from diagnostic URLs', () => {
        expect(sanitizeDiagnosticUrl('https://user:pass@app.example.com/auth/callback?access_token=secret123&code=abc#id_token=xyz')).toBe('https://app.example.com/auth/callback');
        expect(sanitizeDiagnosticUrl('https://app.example.com/api/items?page=2')).toBe('https://app.example.com/api/items');
        expect(sanitizeDiagnosticUrl('about:blank')).toBe('about:blank');
    });
});
