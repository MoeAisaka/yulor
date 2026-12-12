import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ read: vi.fn(), clear: vi.fn(), processes: vi.fn() }));
vi.mock('@/persistence', () => ({ readDaemonState: mocks.read, clearDaemonState: mocks.clear }));
vi.mock('@/ui/logger', () => ({ logger: { debug: vi.fn() } }));
vi.mock('@/configuration', () => ({ configuration: { currentCliVersion: '1.2.96' } }));
vi.mock('./sessionProcesses', () => ({ listSessionProcesses: mocks.processes }));

import { checkIfDaemonRunningAndCleanupStaleState, cleanupDaemonState, notifyDaemonSessionActivity, notifyDaemonSessionStarted, prepareDaemonSessionRefresh } from './controlClient';

const state = { pid: 123, httpPort: 5001, startedWithCliVersion: '1.2.96' };
const daemon = { pid: 123, cmd: String.raw`"C:\Program Files\nodejs\node.exe" --no-warnings C:\Users\alice\AppData\Roaming\npm\node_modules\link-my-cli\dist\index.mjs daemon start-sync` };
beforeEach(() => {
    vi.clearAllMocks();
    mocks.read.mockResolvedValue(state);
    mocks.processes.mockResolvedValue([daemon]);
    vi.spyOn(process, 'kill').mockReturnValue(true);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('HTTP timeout')));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('daemon identity after a health probe timeout', () => {
    it('does not replace a live Windows daemon when its HTTP response is temporarily slow', async () => {
        expect(await checkIfDaemonRunningAndCleanupStaleState()).toBe(true);
        expect(mocks.clear).not.toHaveBeenCalled();
    });
    it('keeps the normal successful HTTP probe fast', async () => {
        vi.mocked(fetch).mockResolvedValue({ ok: true } as Response);
        expect(await checkIfDaemonRunningAndCleanupStaleState()).toBe(true);
        expect(mocks.processes).not.toHaveBeenCalled();
    });
    it('reclaims a PID reused by a session instead of a daemon', async () => {
        mocks.processes.mockResolvedValue([{ ...daemon, cmd: daemon.cmd.replace('daemon start-sync', 'codex --resume abcdefgh') }]);
        expect(await checkIfDaemonRunningAndCleanupStaleState()).toBe(false);
        expect(mocks.clear).toHaveBeenCalledWith(state.pid);
    });
    it('does not delete ownership when the command is inaccessible', async () => {
        mocks.processes.mockResolvedValue([{ pid: state.pid, cmd: undefined }]);
        await expect(checkIfDaemonRunningAndCleanupStaleState()).rejects.toThrow(/verify/i);
        expect(mocks.clear).not.toHaveBeenCalled();
    });
    it('does not delete ownership when process discovery fails', async () => {
        mocks.processes.mockRejectedValue(new Error('CIM unavailable'));
        await expect(checkIfDaemonRunningAndCleanupStaleState()).rejects.toThrow(/verify/i);
        expect(mocks.clear).not.toHaveBeenCalled();
    });
    it('cleans only the recorded owner when that process is dead', async () => {
        vi.mocked(process.kill).mockImplementation(() => { throw new Error('ESRCH'); });
        expect(await checkIfDaemonRunningAndCleanupStaleState()).toBe(false);
        expect(mocks.clear).toHaveBeenCalledWith(state.pid);
        expect(mocks.processes).not.toHaveBeenCalled();
    });
    it('restricts daemon shutdown cleanup to this process', async () => {
        await cleanupDaemonState();
        expect(mocks.clear).toHaveBeenCalledWith(process.pid);
    });
});

describe('prepareDaemonSessionRefresh across daemon handoff', () => {
    it('retries while daemon.state.json is missing or stale and succeeds once the replacement daemon answers', async () => {
        mocks.read
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({ pid: 999, httpPort: 5001, startedWithCliVersion: '1.2.142' })
            .mockResolvedValue({ pid: 1000, httpPort: 5002, startedWithCliVersion: '1.2.143' });
        vi.mocked(process.kill).mockImplementation((pid: number) => {
            if (pid === 999) throw new Error('ESRCH');
            return true;
        });
        vi.mocked(fetch)
            .mockRejectedValueOnce(new Error('fetch failed'))
            .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({}) } as Response);

        const result = await prepareDaemonSessionRefresh('session-1', 4242, { receiveSeq: 7 }, { timeoutMs: 2_000, intervalMs: 5 });
        expect(result).toEqual({});
        expect(mocks.read).toHaveBeenCalledTimes(4);
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('fails fast without retrying on permanent validation errors returned by the daemon', async () => {
        vi.mocked(fetch).mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ error: 'Claude 不支持 Codex 专属配置' }),
        } as Response);

        const result = await prepareDaemonSessionRefresh('session-1', 4242, { codexServiceTier: 'fast', engine: 'claude' }, { timeoutMs: 2_000, intervalMs: 5 });
        expect(result).toEqual({ error: 'Claude 不支持 Codex 专属配置' });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('returns the last transient error once the retry deadline expires', async () => {
        mocks.read.mockResolvedValue(null);
        const result = await prepareDaemonSessionRefresh('session-1', 4242, {}, { timeoutMs: 20, intervalMs: 5 });
        expect(result).toEqual({ error: 'No daemon running, no state file found' });
        expect(mocks.read.mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    it('re-registers cached session webhook and retries once when daemon reports missing identity', async () => {
        vi.mocked(fetch)
            .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ status: 'ok' }) } as Response) // initial /session-started
            .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ error: 'Session identity or resume data unavailable; no process was stopped' }) } as Response) // 1st /prepare-session-refresh
            .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ status: 'ok' }) } as Response) // re-register /session-started
            .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({}) } as Response); // 2nd /prepare-session-refresh

        await notifyDaemonSessionStarted(
            'session-selfheal',
            { path: '/tmp', host: 'h', hostPid: 4242, flavor: 'agy' } as any,
            { encryptionKey: 'a2V5', encryptionVariant: 'dataKey', seq: 1, metadataVersion: 1, agentStateVersion: 1 },
        );
        const result = await prepareDaemonSessionRefresh('session-selfheal', 4242, { receiveSeq: 9 }, { timeoutMs: 2_000, intervalMs: 5 });
        expect(result).toEqual({});
        expect(fetch).toHaveBeenCalledTimes(4);
    });
});

describe('runner turn state report', () => {
    it('posts only the session id, its own pid and the turn state', async () => {
        vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ status: 'ok' }), { status: 200 }));
        expect(await notifyDaemonSessionActivity('s-1', true)).toBe(true);
        const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit];
        expect(url).toBe('http://127.0.0.1:5001/session-activity');
        expect(JSON.parse(String(init.body))).toEqual({ sessionId: 's-1', pid: process.pid, thinking: true });
    });
    it('reports failure without throwing when the daemon is unreachable or does not track the session', async () => {
        expect(await notifyDaemonSessionActivity('s-1', false)).toBe(false);
        vi.mocked(fetch).mockResolvedValue(new Response('{}', { status: 404 }));
        expect(await notifyDaemonSessionActivity('s-1', true)).toBe(false);
        mocks.read.mockRejectedValue(new Error('no state'));
        expect(await notifyDaemonSessionActivity('s-1', true)).toBe(false);
    });
});
