import { afterEach, expect, it, vi } from 'vitest';
vi.mock('@/utils/engineAuth', () => ({ checkEngineAuth: vi.fn(async () => 'ready') }));
vi.mock('./nativeEngineLogin', () => ({ startNativeEngineLogin: vi.fn() }));
import { registerEngineLogin } from './registerEngineLogin';
import type { ApiMachineClient } from '@/api/apiMachine';
import type { Metadata } from '@/api/types';
import { checkEngineAuth } from '@/utils/engineAuth';
import { startNativeEngineLogin } from './nativeEngineLogin';

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); vi.clearAllMocks(); });

it('recovers only failed sessions in the same credential scope using safe refresh RPC', async () => {
    let handler!: (params: unknown) => Promise<any>;
    const machine = { registerDeviceHandler: (_name: string, fn: typeof handler) => { handler = fn; } } as ApiMachineClient;
    const records: Record<string, Metadata> = {};
    for (const id of ['source', 'affected', 'healthy', 'different-scope', 'old', 'codex']) records[id] = {
        flavor: id === 'codex' ? 'codex' : 'claude', hostPid: 7,
        engineAuth: { status: id === 'healthy' ? 'ready' : 'required', checkedAt: 1 },
        sessionCapabilities: { authenticationRecovery: id !== 'old', authentication: true, refresh: true, runtimeConfiguration: false },
    } as Metadata;
    const call = vi.fn(async (id: string, method: string, _params: unknown) => method === 'engine-login-context' ? { engine: 'claude', key: id === 'different-scope' ? 'other' : 'same', supported: true, homeDir: '/fake', configDir: '/fake/.claude', cwd: '/fake' } : { status: 'queued' });
    dispose = registerEngineLogin(machine, { ids: () => Object.keys(records), metadata: async id => records[id], call, alive: async () => true });
    await handler({ engine: 'claude', action: 'check', sessionId: 'source' });
    for (let i = 0; i < 100; i++) await Promise.resolve();
    expect(call.mock.calls.filter(c => c[1] === 'configure-session')).toEqual([
        ['source', 'configure-session', { refreshCli: true }], ['affected', 'configure-session', { refreshCli: true }],
    ]);
    const status = await handler({ engine: 'claude', action: 'status' });
    expect(status.flow.sessions.map((s: any) => [s.sessionId, s.state])).toEqual([['source', 'waiting'], ['affected', 'waiting'], ['old', 'upgrade']]);
    expect(startNativeEngineLogin).not.toHaveBeenCalled();
    expect(await handler({ engine: 'gemini', action: 'start', sessionId: 'source' })).toEqual({ flow: null, error: 'unsupported' });
});

it('reports device-status across all three engines and supports device-level login without sessionId', async () => {
    let handler!: (params: unknown) => Promise<any>;
    const machine = { registerDeviceHandler: (_name: string, fn: typeof handler) => { handler = fn; } } as ApiMachineClient;
    dispose = registerEngineLogin(machine, {
        ids: () => [],
        metadata: async () => null,
        call: vi.fn(),
        alive: async () => false,
        isInstalled: (engine) => engine !== 'agy',
    });

    const summary = await handler({ action: 'device-status' });
    expect(summary.statuses).toEqual({ agy: 'uninstalled', codex: 'ready', claude: 'ready' });
    expect(summary.supported.agy).toBe(false);

    const checkReply = await handler({ engine: 'codex', action: 'check' });
    expect(checkReply.flow).toBeTruthy();
    for (let i = 0; i < 100; i++) await Promise.resolve();
    expect((await handler({ engine: 'codex', action: 'status' })).flow?.state).toBe('complete');
});

it('does not inject synthetic SSH_CONNECTION when probing agy device-status or check auth', async () => {
    const prevSshConnection = process.env.SSH_CONNECTION;
    delete process.env.SSH_CONNECTION;
    try {
        let handler!: (params: unknown) => Promise<any>;
        const machine = { registerDeviceHandler: (_name: string, fn: typeof handler) => { handler = fn; } } as ApiMachineClient;
        dispose = registerEngineLogin(machine, {
            ids: () => [],
            metadata: async () => null,
            call: vi.fn(),
            alive: async () => false,
            isInstalled: () => true,
        });

        const summary = await handler({ action: 'device-status' });
        expect(summary.statuses.agy).toBe('ready');

        const agyDeviceCalls = vi.mocked(checkEngineAuth).mock.calls.filter(c => c[0] === 'agy');
        expect(agyDeviceCalls.length).toBeGreaterThanOrEqual(1);
        for (const call of agyDeviceCalls) {
            expect(call[2]?.SSH_CONNECTION).toBeUndefined();
        }
    } finally {
        if (prevSshConnection !== undefined) process.env.SSH_CONNECTION = prevSshConnection;
    }
});

it('falls back to device-level auth check when sessionId belongs to an inactive/exited session', async () => {
    let handler!: (params: unknown) => Promise<any>;
    const machine = { registerDeviceHandler: (_name: string, fn: typeof handler) => { handler = fn; } } as ApiMachineClient;
    const call = vi.fn(async () => { throw new Error('session exited'); });
    dispose = registerEngineLogin(machine, {
        ids: () => [],
        metadata: async (id) => id === 'legacy-dead'
            ? ({ flavor: 'agy', sessionCapabilities: { authenticationRecovery: false } } as Metadata)
            : ({ flavor: 'agy', sessionCapabilities: { authenticationRecovery: true } } as Metadata),
        call,
        alive: async () => false,
        isInstalled: () => true,
    });

    // Legacy inactive sessions without authenticationRecovery still fail closed with upgrade.
    expect(await handler({ engine: 'agy', action: 'check', sessionId: 'legacy-dead' })).toEqual({ flow: null, error: 'upgrade' });

    // Inactive supported session falls back to device-level check instead of failing with offline.
    const reply = await handler({ engine: 'agy', action: 'check', sessionId: 'archived-session' });
    expect(reply.flow).toBeTruthy();
    for (let i = 0; i < 100; i++) await Promise.resolve();
    const status = await handler({ engine: 'agy', action: 'status' });
    expect(status.flow?.state).toBe('complete');
    expect(status.flow?.error).toBeUndefined();
    expect(call).not.toHaveBeenCalled();
});
