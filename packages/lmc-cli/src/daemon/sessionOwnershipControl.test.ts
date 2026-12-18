import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/persistence', () => ({ readDaemonState: async () => ({ pid: process.pid, httpPort: 1234 }), clearDaemonState: vi.fn() }));
import { assertSessionReconnectAvailable, notifyDaemonSessionStarted } from './controlClient';
import { startDaemonControlServer } from './controlServer';
import { assertSessionOwnerAvailable, SESSION_OWNERSHIP_CONFLICT } from './sessionOwnership';
import { looksLikeHappyCli } from './sessionSpawnGuard';

afterEach(() => vi.unstubAllGlobals());
describe('session ownership at the daemon boundary', () => {
    it('rejects duplicate registration before the persistence callback can run', async () => {
        const persisted = vi.fn();
        const server = await startDaemonControlServer({ getChildren: () => [], stopSession: () => false,
            spawnSession: async () => ({ type: 'error', errorMessage: 'fixture' }), requestShutdown: () => {},
            onHappySessionWebhook: (id, metadata) => {
                assertSessionOwnerAvailable(id, metadata.hostPid!, [{ happySessionId: 'existing', pid: 10 }], () => true);
                persisted();
            } });
        try {
            const unauth = await fetch(`http://127.0.0.1:${server.port}/session-started`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ sessionId: 'existing', metadata: { hostPid: 11 } }) });
            expect(unauth.status).toBe(401);

            const badOrigin = await fetch(`http://127.0.0.1:${server.port}/session-started`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${server.controlToken}`, Origin: 'https://evil.example' },
                body: JSON.stringify({ sessionId: 'existing', metadata: { hostPid: 11 } }) });
            expect(badOrigin.status).toBe(403);

            const response = await fetch(`http://127.0.0.1:${server.port}/session-started`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${server.controlToken}` },
                body: JSON.stringify({ sessionId: 'existing', metadata: { hostPid: 11 } }) });
            expect(response.status).toBe(409);
            expect((await response.json() as { code: string }).code).toBe(SESSION_OWNERSHIP_CONFLICT);
            expect(persisted).not.toHaveBeenCalled();
        } finally { await server.stop(); }
    });
    it('does not retry or ignore a duplicate registration refusal', async () => {
        const request = vi.fn(async () => new Response(JSON.stringify({ code: SESSION_OWNERSHIP_CONFLICT, error: 'already owned' }), { status: 409 }));
        vi.stubGlobal('fetch', request);
        await expect(notifyDaemonSessionStarted('existing', { hostPid: process.pid } as any)).rejects.toThrow(/already owned/);
        expect(request).toHaveBeenCalledTimes(1);
    });
    it('refuses reconnect if the daemon owner cannot be verified', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
        await expect(assertSessionReconnectAvailable('existing')).rejects.toThrow(/Cannot verify/);
    });
    it('refuses a reconnect while a different live runner owns the session', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ children: [{ happySessionId: 'existing', pid: process.ppid }] }))));
        await expect(assertSessionReconnectAvailable('existing')).rejects.toThrow(/already owned/);
    });
    it('allows an idle handoff after the old owner has exited', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ children: [] }))));
        await expect(assertSessionReconnectAvailable('existing')).resolves.toBeUndefined();
    });
    it('requires the controlToken on /prepare-session-refresh even for a tracked session pid (no tokenless legacy bridge)', async () => {
        const prepareSessionRefresh = vi.fn(async () => ({}));
        const server = await startDaemonControlServer({
            getChildren: () => [{ happySessionId: 'tracked-sess', pid: 26061 } as any],
            stopSession: () => false,
            spawnSession: async () => ({ type: 'error', errorMessage: 'fixture' }),
            requestShutdown: () => {},
            onHappySessionWebhook: () => {},
            prepareSessionRefresh,
        });
        try {
            // A tracked session id + pid alone is no longer enough
            const tokenless = await fetch(`http://127.0.0.1:${server.port}/prepare-session-refresh`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ sessionId: 'tracked-sess', pid: 26061, options: {} }),
            });
            expect(tokenless.status).toBe(401);

            // Forged Bearer token gets 401 even for the tracked pid
            const badAuth = await fetch(`http://127.0.0.1:${server.port}/prepare-session-refresh`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong-token' },
                body: JSON.stringify({ sessionId: 'tracked-sess', pid: 26061, options: {} }),
            });
            expect(badAuth.status).toBe(401);

            // Wrong token via the alternate header also gets 401
            const badAlt = await fetch(`http://127.0.0.1:${server.port}/prepare-session-refresh`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-lmc-control-token': 'x'.repeat(64) },
                body: JSON.stringify({ sessionId: 'tracked-sess', pid: 26061, options: {} }),
            });
            expect(badAlt.status).toBe(401);
            expect(prepareSessionRefresh).not.toHaveBeenCalled();

            // Browser Origin still gets 403
            const badOrigin = await fetch(`http://127.0.0.1:${server.port}/prepare-session-refresh`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example', Authorization: `Bearer ${server.controlToken}` },
                body: JSON.stringify({ sessionId: 'tracked-sess', pid: 26061, options: {} }),
            });
            expect(badOrigin.status).toBe(403);

            // Authorized autoReload + expectedMcpRevision survive Zod schema validation unstripped
            const autoRes = await fetch(`http://127.0.0.1:${server.port}/prepare-session-refresh`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${server.controlToken}` },
                body: JSON.stringify({
                    sessionId: 'auto-sess',
                    pid: 26061,
                    options: { receiveSeq: 12, autoReload: true, expectedMcpRevision: 'mcprev0000000002' },
                }),
            });
            expect(autoRes.status).toBe(200);
            expect(prepareSessionRefresh).toHaveBeenCalledTimes(1);
            expect(prepareSessionRefresh).toHaveBeenLastCalledWith('auto-sess', 26061, {
                receiveSeq: 12,
                autoReload: true,
                expectedMcpRevision: 'mcprev0000000002',
            });

            // x-lmc-control-token header is accepted as an alternative to Bearer
            const altOk = await fetch(`http://127.0.0.1:${server.port}/prepare-session-refresh`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-lmc-control-token': server.controlToken },
                body: JSON.stringify({ sessionId: 'tracked-sess', pid: 26061, options: {} }),
            });
            expect(altOk.status).toBe(200);
        } finally {
            await server.stop();
        }
    });
    it('recognizes managed Agent releases under both ~/.lmc/agent-releases and ~/.lmc/agent/releases', () => {
        expect(looksLikeHappyCli({
            pid: 26061,
            cmd: 'node --no-warnings --no-deprecation /Users/test-user/.lmc/agent/releases/deploy-v234-local-20261209/dist/index.mjs agy --resume 4898fcfe --started-by daemon',
        })).toBe(true);
        expect(looksLikeHappyCli({
            pid: 26062,
            cmd: 'node --no-warnings /home/test-user/.lmc/agent/releases/deploy-v237-local-20261210/dist/index.mjs claude --started-by daemon',
        })).toBe(true);
        expect(looksLikeHappyCli({
            pid: 26063,
            cmd: 'node /Users/test-user/.lmc/agent-releases/deploy-v237/dist/index.mjs codex --started-by daemon',
        })).toBe(true);
        expect(looksLikeHappyCli({
            pid: 26064,
            cmd: 'node /tmp/evil/dist/index.mjs agy --started-by daemon',
        })).toBe(false);
    });
});
