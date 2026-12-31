import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { mkdtempSync, writeFileSync, existsSync, readFileSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const mock = vi.hoisted(() => ({ home: '', post: vi.fn() }));
vi.mock('@/configuration', () => ({ configuration: { get lmcHomeDir() { return mock.home; }, serverUrl: 'http://127.0.0.1:44999' } }));
vi.mock('@/ui/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('axios', () => ({ default: { post: mock.post } }));
const payload = () => ({ sessionId: 'session-own', accountId: 'member-own', machineId: 'device-shared', engine: 'codex', token: 't'.repeat(43), key: Buffer.alloc(32, 1).toString('base64'), publicKey: Buffer.alloc(32, 2).toString('base64'), resume: false, seq: 0, metadata: {} });
beforeEach(() => { vi.resetModules(); mock.post.mockReset(); mock.home = mkdtempSync(join(tmpdir(), 'lmc-runtime-unit-')); });
afterEach(() => { delete process.env.LMC_SESSION_RUNTIME_FILE; rmSync(mock.home, { recursive: true, force: true }); });
describe('device-bound session bootstrap', () => {
    it.each([true, false])('requires a matching isolated service workspace before provider startup (%s)', async match => {
        const context = { ...payload(), specialistService: true, specialistId: 'sp_12345678',
            specialistRunId: 'sr_1234567890', accountUsername: '__specialist__sp_12345678',
            permissionMode: 'yolo', project: 'sp_12345678' };
        const workspace = vi.fn(() => ({ projectDir: match ? process.cwd() : mock.home }));
        vi.doMock('./specialistWorkspace', () => ({ specialistWorkspace: workspace }));
        vi.stubEnv('LMC_SPECIALIST_ISOLATED', undefined);
        try {
            const file = join(mock.home, 'context.json');
            writeFileSync(file, JSON.stringify(context), { mode: 0o600 });
            process.env.LMC_SESSION_RUNTIME_FILE = file;
            const { getSharedRuntime } = await import('./sharedRuntime');
            if (match) {
                expect(getSharedRuntime()?.accountId).toBe(context.accountId);
                expect(process.env.LMC_SPECIALIST_ISOLATED).toBe('1');
            } else {
                expect(getSharedRuntime).toThrow('身份无效');
                expect(getSharedRuntime).toThrow('身份无效');
            }
            expect(workspace).toHaveBeenCalledTimes(1);
            expect(existsSync(file)).toBe(false);
        } finally {
            vi.doUnmock('./specialistWorkspace');
            vi.unstubAllEnvs();
        }
    });

    it('rechecks device authority for RPC and prevents identity-losing relaunches', async () => {
        const file = join(mock.home, 'context.json'); writeFileSync(file, JSON.stringify(payload()), { mode: 0o600 }); process.env.LMC_SESSION_RUNTIME_FILE = file;
        const { authorizeSharedRuntimeRpc } = await import('./sharedRuntime');
        await expect(authorizeSharedRuntimeRpc('configure-session', { refreshCli: true })).rejects.toThrow('暂不支持');
        mock.post.mockRejectedValue(new Error('revoked'));
        await expect(authorizeSharedRuntimeRpc('permission', { approved: true })).rejects.toThrow('使用权限');
        await expect(authorizeSharedRuntimeRpc('abort', {})).resolves.toBeUndefined();
        mock.post.mockResolvedValue({ data: { allowed: true } });
        await expect(authorizeSharedRuntimeRpc('configure-session', { queueMode: 'queue' })).resolves.toBeUndefined();
    });
    it('consumes its one-session credential without persisting or exposing it to child environments', async () => {
        const file = join(mock.home, 'context.json'); writeFileSync(file, JSON.stringify(payload()), { mode: 0o600 });
        process.env.LMC_SESSION_RUNTIME_FILE = file;
        const { getSharedRuntime, sharedRuntimeCredentials } = await import('./sharedRuntime');
        expect(getSharedRuntime()?.sessionId).toBe('session-own');
        expect(existsSync(file)).toBe(false); expect(process.env.LMC_SESSION_RUNTIME_FILE).toBeUndefined();
        expect(sharedRuntimeCredentials()?.encryption.type).toBe('dataKey');
        expect(existsSync(join(mock.home, 'access.key'))).toBe(false);
    });
    it('never falls back to the host LMC identity after an invalid bootstrap', async () => {
        const file = join(mock.home, 'invalid.json'); writeFileSync(file, '{}', { mode: 0o600 }); process.env.LMC_SESSION_RUNTIME_FILE = file;
        const { getSharedRuntime, sharedRuntimeCredentials } = await import('./sharedRuntime');
        expect(() => getSharedRuntime()).toThrow('身份无效'); expect(() => sharedRuntimeCredentials()).toThrow('身份无效');
    });
    it.each(['codex', 'claude', 'agy'])('starts %s once in the member workspace and removes the bootstrap', async engine => {
        mock.post.mockResolvedValue({ data: { ...payload(), engine } });
        const { sharedRuntimeHandler } = await import('./sharedRuntime');
        let file = '';
        const spawn = vi.fn(async (options: any) => {
            file = options.sharedRuntimeFile;
            expect(options.directory).toBe(join(mock.home, 'shared-workspaces', 'member-own'));
            expect(options.agent).toBe(engine); expect(options.token).toBeUndefined(); expect(options.environmentVariables).toBeUndefined();
            expect(statSync(file).mode & 0o777).toBe(0o600);
            expect(JSON.parse(readFileSync(file, 'utf8')).sessionId).toBe('session-own');
            return { type: 'success' as const, sessionId: 'session-own' };
        });
        const handler = sharedRuntimeHandler('device-shared', 'host-device-token', spawn);
        const input = { sessionId: 'session-own', launchId: '11111111-1111-4111-8111-111111111111' };
        const result = await Promise.all([handler(input), handler(input)]);
        expect(result[0]).toEqual(result[1]); expect(spawn).toHaveBeenCalledTimes(1); expect(mock.post).toHaveBeenCalledTimes(1); expect(existsSync(file)).toBe(false);
    });
    it('does not launch a second process when the existing session is alive', async () => {
        const { sharedRuntimeHandler } = await import('./sharedRuntime');
        const spawn = vi.fn();
        const result = await sharedRuntimeHandler('device-shared', 'host-device-token', spawn, () => true)({ sessionId: 'session-own', launchId: '11111111-1111-4111-8111-111111111111' });
        expect(result.sessionId).toBe('session-own'); expect(mock.post).not.toHaveBeenCalled(); expect(spawn).not.toHaveBeenCalled();
    });
    it('enforces per-account and host-wide concurrency limits and frees slots after exit', async () => {
        writeFileSync(
            join(mock.home, 'shared-account-policies.json'),
            JSON.stringify({ schemaVersion: 2, defaultPolicy: { maxConcurrentSessions: 2, maxTotalSharedSessions: 3 } }),
        );
        const alive = new Set<string>();
        const spawn = vi.fn(async (opts: any) => {
            const rt = JSON.parse(readFileSync(opts.sharedRuntimeFile, 'utf8'));
            alive.add(rt.sessionId);
            return { type: 'success' as const, sessionId: rt.sessionId };
        });
        const { sharedRuntimeHandler } = await import('./sharedRuntime');
        const handler = sharedRuntimeHandler('device-shared', 'host-device-token', spawn, (sid) => alive.has(sid));

        const launch = async (sessionId: string, accountId: string, uuidSuffix: string) => {
            mock.post.mockResolvedValueOnce({ data: { ...payload(), sessionId, accountId } });
            return handler({ sessionId, launchId: `11111111-1111-4111-8111-${uuidSuffix}` });
        };

        await expect(launch('s-a1', 'acct-a', '000000000001')).resolves.toEqual({ type: 'success', sessionId: 's-a1' });
        await expect(launch('s-a2', 'acct-a', '000000000002')).resolves.toEqual({ type: 'success', sessionId: 's-a2' });
        // 3rd concurrent session for acct-a hits per-account cap (2)
        await expect(launch('s-a3', 'acct-a', '000000000003')).rejects.toThrow(/CONCURRENCY_LIMIT:account:2\/2.*归档/);

        // acct-b can still start 1 session (total = 3)
        await expect(launch('s-b1', 'acct-b', '000000000004')).resolves.toEqual({ type: 'success', sessionId: 's-b1' });
        // acct-b 2nd session hits host-wide total cap (3)
        await expect(launch('s-b2', 'acct-b', '000000000005')).rejects.toThrow(/CONCURRENCY_LIMIT:machine:3\/3.*归档/);

        // Once s-a1 finishes, acct-a can start s-a3 cleanly
        alive.delete('s-a1');
        await expect(launch('s-a3', 'acct-a', '000000000006')).resolves.toEqual({ type: 'success', sessionId: 's-a3' });
    });
    it('counts owner + shared live sessions toward the machine-wide concurrency cap', async () => {
        writeFileSync(
            join(mock.home, 'shared-account-policies.json'),
            JSON.stringify({ schemaVersion: 2, defaultPolicy: { maxConcurrentSessions: 6, maxTotalSessions: 10 } }),
        );
        const spawn = vi.fn(async (opts: any) => {
            const rt = JSON.parse(readFileSync(opts.sharedRuntimeFile, 'utf8'));
            return { type: 'success' as const, sessionId: rt.sessionId };
        });
        const { sharedRuntimeHandler } = await import('./sharedRuntime');
        // Host already has 10 live owner sessions -> shared launch must be blocked at machine cap
        const handler = sharedRuntimeHandler('device-shared', 'host-device-token', spawn, () => false, () => 10);
        mock.post.mockResolvedValueOnce({ data: { ...payload(), sessionId: 's-blocked', accountId: 'acct-a' } });
        await expect(
            handler({ sessionId: 's-blocked', launchId: '11111111-1111-4111-8111-000000000099' }),
        ).rejects.toThrow(/CONCURRENCY_LIMIT:machine:10\/10/);
        expect(spawn).not.toHaveBeenCalled();
    });
    it('does not prune in-flight shared reservations when concurrent different-session launches race', async () => {
        writeFileSync(
            join(mock.home, 'shared-account-policies.json'),
            JSON.stringify({ schemaVersion: 2, defaultPolicy: { maxConcurrentSessions: 1, maxTotalSessions: 2 } }),
        );
        const alive = new Set<string>();
        let releaseFirstSpawn!: () => void;
        const firstSpawnGate = new Promise<void>((resolve) => { releaseFirstSpawn = resolve; });
        const spawn = vi.fn(async (opts: any) => {
            const rt = JSON.parse(readFileSync(opts.sharedRuntimeFile, 'utf8'));
            if (rt.sessionId === 's-race-1') {
                await firstSpawnGate;
            }
            alive.add(rt.sessionId);
            return { type: 'success' as const, sessionId: rt.sessionId };
        });
        const { sharedRuntimeHandler, getInFlightSharedSessionCount } = await import('./sharedRuntime');
        const handler = sharedRuntimeHandler(
            'device-shared',
            'host-device-token',
            spawn,
            (sid) => alive.has(sid),
            () => alive.size + getInFlightSharedSessionCount(),
        );
        mock.post
            .mockResolvedValueOnce({ data: { ...payload(), sessionId: 's-race-1', accountId: 'acct-a' } })
            .mockResolvedValueOnce({ data: { ...payload(), sessionId: 's-race-2', accountId: 'acct-a' } })
            .mockResolvedValueOnce({ data: { ...payload(), sessionId: 's-race-3', accountId: 'acct-b' } });

        const firstPromise = handler({ sessionId: 's-race-1', launchId: '22222222-1111-4111-8111-000000000001' });
        // Yield until first launch is awaiting spawn (in-flight, not yet in `alive`)
        await vi.waitFor(() => {
            expect(getInFlightSharedSessionCount()).toBe(1);
        });
        // Concurrent second launch for same account MUST be blocked instead of pruning s-race-1
        await expect(
            handler({ sessionId: 's-race-2', launchId: '22222222-1111-4111-8111-000000000002' }),
        ).rejects.toThrow(/CONCURRENCY_LIMIT:account:1\/1/);

        // Another account can still take the 2nd machine slot (1 in-flight + 1 new <= 2)
        await expect(
            handler({ sessionId: 's-race-3', launchId: '22222222-1111-4111-8111-000000000003' }),
        ).resolves.toEqual({ type: 'success', sessionId: 's-race-3' });

        releaseFirstSpawn();
        await expect(firstPromise).resolves.toEqual({ type: 'success', sessionId: 's-race-1' });
        expect(getInFlightSharedSessionCount()).toBe(0);
    });
    it('triggers graceful shutdown only on explicit 401/403 authorization revocation, not transient 5xx', async () => {
        const file = join(mock.home, 'context-revoke.json');
        writeFileSync(file, JSON.stringify(payload()), { mode: 0o600 });
        process.env.LMC_SESSION_RUNTIME_FILE = file;
        const { authorizeSharedRuntimeRpc, registerSharedRuntimeShutdown } = await import('./sharedRuntime');
        const shutdown = vi.fn();
        registerSharedRuntimeShutdown(shutdown);

        // Transient 502 must NOT trigger shutdown
        mock.post.mockRejectedValueOnce({ response: { status: 502 } });
        await expect(authorizeSharedRuntimeRpc('bash', {})).rejects.toThrow('使用权限');
        expect(shutdown).not.toHaveBeenCalled();

        // Explicit 403 revocation MUST trigger graceful shutdown exactly once
        mock.post.mockRejectedValueOnce({ response: { status: 403 } });
        await expect(authorizeSharedRuntimeRpc('bash', {})).rejects.toThrow('使用权限');
        await Promise.resolve();
        expect(shutdown).toHaveBeenCalledTimes(1);

        // Subsequent 403 does not invoke shutdown twice
        mock.post.mockRejectedValueOnce({ response: { status: 403 } });
        await expect(authorizeSharedRuntimeRpc('bash', {})).rejects.toThrow('使用权限');
        await Promise.resolve();
        expect(shutdown).toHaveBeenCalledTimes(1);
        registerSharedRuntimeShutdown(null);
    });
    it('reaps a disconnected zombie runner when replaceZombie is set on offline resume', async () => {
        const { sharedRuntimeHandler } = await import('./sharedRuntime');
        let alive = true;
        const spawn = vi.fn(async () => ({ type: 'success' as const, sessionId: 's-zombie' }));
        const stopSession = vi.fn(async () => {
            alive = false;
            return true;
        });
        const handler = sharedRuntimeHandler('device-shared', 'device-token', spawn, async () => alive, () => (alive ? 1 : 0), stopSession);
        mock.post.mockResolvedValueOnce({ data: { ...payload(), sessionId: 's-zombie', resume: true } });

        await expect(
            handler({ sessionId: 's-zombie', launchId: '33333333-1111-4111-8111-000000000001', replaceZombie: true }),
        ).resolves.toEqual({ type: 'success', sessionId: 's-zombie' });
        expect(stopSession).toHaveBeenCalledWith('s-zombie');
        expect(spawn).toHaveBeenCalledTimes(1);
    });

    it('exempts live-session self-refresh from concurrency caps, blocks stopped-session refresh cap bypass, and rolls back failed autoReload to LKG', async () => {
        // Set tight concurrency limits: 1 per account, 1 per machine
        writeFileSync(
            join(mock.home, 'shared-account-policies.json'),
            JSON.stringify({ schemaVersion: 2, defaultPolicy: { maxConcurrentSessions: 1, maxTotalSessions: 1 } }),
            { mode: 0o600 },
        );
        const { saveLastKnownGoodMcpSnapshot } = await import('@/modules/marketplace/mcpLkgSnapshot');
        saveLastKnownGoodMcpSnapshot(
            's-refresh',
            {
                mcpRevision: 'lkg-rev-0001',
                mcpServers: [],
            },
            { lmcHomeDir: mock.home },
        );

        const { sharedRuntimeHandler } = await import('./sharedRuntime');

        // Stopped session (never ran / not alive at entry) MUST NOT bypass machine cap via refresh: true
        const blockedSpawn = vi.fn(async () => ({ type: 'success' as const, sessionId: 's-stopped' }));
        const blockedHandler = sharedRuntimeHandler(
            'device-shared',
            'device-token',
            blockedSpawn,
            async () => false,
            () => 1,
        );
        mock.post.mockResolvedValueOnce({ data: { ...payload(), sessionId: 's-stopped', resume: true } });
        await expect(
            blockedHandler({
                sessionId: 's-stopped',
                launchId: '44444444-1111-4111-8111-000000000000',
                refresh: true,
            }),
        ).rejects.toThrow();
        expect(blockedSpawn).not.toHaveBeenCalled();

        // Live session that genuinely held a slot at entry IS exempted on self-refresh and rolls back to LKG on autoReload failure
        let runningChecks = 0;
        const spawn = vi.fn()
            .mockResolvedValueOnce({ type: 'error' as const, errorMessage: 'MCP startup failed' })
            .mockResolvedValueOnce({ type: 'success' as const, sessionId: 's-refresh' });
        const handler = sharedRuntimeHandler(
            'device-shared',
            'device-token',
            spawn,
            async () => {
                // Alive at handler entry, exits right after during wait loop
                runningChecks += 1;
                return runningChecks === 1;
            },
            () => 1,
        );
        mock.post.mockResolvedValueOnce({ data: { ...payload(), sessionId: 's-refresh', resume: true } });

        await expect(
            handler({
                sessionId: 's-refresh',
                launchId: '44444444-1111-4111-8111-000000000001',
                refresh: true,
                autoReload: true,
                expectedMcpRevision: 'bad-rev-0002',
            }),
        ).resolves.toEqual({ type: 'success', sessionId: 's-refresh' });
        expect(spawn).toHaveBeenCalledTimes(2);
        expect(spawn.mock.calls[0][0]).toMatchObject({ autoReloadMcp: true, expectedMcpRevision: 'bad-rev-0002' });
        expect(spawn.mock.calls[1][0]).toMatchObject({ useLkgMcpSnapshot: true, expectedMcpRevision: 'bad-rev-0002' });
    });
});
