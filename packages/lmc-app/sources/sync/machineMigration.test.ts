import { describe, expect, it, vi } from 'vitest';

const mockState: any = { sessions: {}, machines: {}, sessionMessages: {} };
const mockMachineRPC = vi.fn();
const mockGetSessionReconnectKey = vi.fn();
const mockRefreshSessions = vi.fn(async () => {});

vi.mock('./apiSocket', () => ({ apiSocket: { machineRPC: (...args: any[]) => mockMachineRPC(...args) } }));
vi.mock('./storage', () => ({ storage: { getState: () => mockState } }));
vi.mock('./sync', () => ({
    sync: {
        encryption: { getSessionReconnectKey: (...args: any[]) => mockGetSessionReconnectKey(...args) },
        refreshSessions: () => mockRefreshSessions(),
    },
}));

import { canMigrateSession, getMigrationTargetMachines, migrateSessionToMachine } from './machineMigration';
import { clearMigrationInFlight, isMigrationInFlight } from './migrationInFlight';

const makeMachine = (id: string, name: string, active: boolean, sessionMigration = true): any => ({
    id,
    active,
    activeAt: Date.now(),
    metadata: { host: name, displayName: name, platform: 'darwin', homeDir: '/tmp', sessionMigration },
});

const makeSession = (overrides: Record<string, any> = {}): any => ({
    id: 'sess-1',
    active: true,
    shared: false,
    metadata: {
        machineId: 'm-mini',
        host: 'MacMini',
        path: '/Volumes/Work/App',
        flavor: 'agy',
        ...overrides.metadata,
    },
    ...overrides,
});

describe('machineMigration guards and target discovery', () => {
    it('allows own non-rig switchable sessions and rejects shared or rig sessions', () => {
        expect(canMigrateSession(makeSession())).toBe(true);
        expect(canMigrateSession(makeSession({ active: false }))).toBe(true);
        expect(canMigrateSession(makeSession({ shared: true }))).toBe(false);
        expect(canMigrateSession(makeSession({ metadata: { sharedDevice: true, flavor: 'agy' } }))).toBe(false);
        expect(canMigrateSession(makeSession({ metadata: { flavor: 'openclaw' } }))).toBe(false);
    });

    it('excludes the current machine and sorts online supported targets before legacy or offline ones', () => {
        const targets = getMigrationTargetMachines(makeSession(), [
            makeMachine('m-mini', 'MacMini', true, true),
            makeMachine('m-off', 'OldMac', false, true),
            makeMachine('m-legacy', 'LegacyHost', true, false),
            makeMachine('m-work', 'Workstation', true, true),
            makeMachine('m-book', 'MacBook', true, true),
        ]);
        expect(targets.map((t) => t.name)).toEqual(['MacBook', 'Workstation', 'LegacyHost', 'OldMac']);
        expect(targets.map((t) => t.disabledReason)).toEqual([null, null, 'upgrade-required', 'offline']);
    });

    it('orchestrates probe -> release -> adopt in-place for an online source session', async () => {
        mockMachineRPC.mockReset();
        mockGetSessionReconnectKey.mockReset().mockReturnValue({ encryptionKey: 'a2V5', encryptionVariant: 'dataKey' });
        mockRefreshSessions.mockClear();
        mockState.sessions = { 'sess-1': makeSession({ seq: 42, metadataVersion: 3, agentStateVersion: 1 }) };
        mockState.machines = {
            'm-mini': makeMachine('m-mini', 'MacMini', true, true),
            'm-book': makeMachine('m-book', 'MacBook', true, true),
        };
        mockState.sessionMessages = { 'sess-1': { messages: [] } };
        mockMachineRPC.mockImplementation(async (_machineId: string, method: string) => {
            if (method === 'probe-migration-source') return { exists: true, isGitRepo: true, gitRemote: 'git@github.com:org/app.git', gitBranch: 'main', headSha: 'abc1234' };
            if (method === 'release-session') return { ok: true, released: true };
            if (method === 'adopt-session') return { ok: true, resolvedPath: '/Users/me/App', syncStrategy: 'git-remote', syncNote: '已自动匹配 Git 仓库' };
            return null;
        });

        const stages: string[] = [];
        const res = await migrateSessionToMachine({
            sessionId: 'sess-1',
            targetMachineId: 'm-book',
            onStage: (s) => stages.push(s),
        });

        expect(stages).toEqual(['probing', 'releasing', 'adopting']);
        expect(mockMachineRPC.mock.calls.map((c) => [c[0], c[1]])).toEqual([
            ['m-mini', 'probe-migration-source'],
            ['m-mini', 'release-session'],
            ['m-book', 'adopt-session'],
        ]);
        const adoptPayload = mockMachineRPC.mock.calls[2][2];
        expect(adoptPayload.sessionId).toBe('sess-1');
        expect(adoptPayload.encryptionKey).toBe('a2V5');
        expect(adoptPayload.encryptionVariant).toBe('dataKey');
        expect(adoptPayload.sourceGitRemote).toBe('git@github.com:org/app.git');
        expect(res.ok).toBe(true);
        expect(res.targetMachineName).toBe('MacBook');
        expect(mockRefreshSessions).toHaveBeenCalledTimes(1);
    });

    it('takes over cleanly without contacting an offline source machine', async () => {
        mockMachineRPC.mockReset();
        mockGetSessionReconnectKey.mockReset().mockReturnValue({ encryptionKey: 'a2V5', encryptionVariant: 'dataKey' });
        mockState.sessions = { 'sess-2': makeSession({ id: 'sess-2', active: false, metadata: { machineId: 'm-off', host: 'OldMac', path: '/tmp/proj', flavor: 'codex' } }) };
        mockState.machines = {
            'm-off': makeMachine('m-off', 'OldMac', false, true),
            'm-work': makeMachine('m-work', 'Workstation', true, true),
        };
        mockState.sessionMessages = { 'sess-2': { messages: [] } };
        mockMachineRPC.mockResolvedValueOnce({ ok: true, resolvedPath: 'C:/Users/me/.lmc/migrated-workspaces/proj', syncStrategy: 'managed-workspace' });

        const res = await migrateSessionToMachine({
            sessionId: 'sess-2',
            targetMachineId: 'm-work',
            targetFlavor: 'agy',
        });

        expect(mockMachineRPC.mock.calls).toHaveLength(1);
        expect(mockMachineRPC.mock.calls[0][0]).toBe('m-work');
        expect(mockMachineRPC.mock.calls[0][1]).toBe('adopt-session');
        expect(mockMachineRPC.mock.calls[0][2].flavor).toBe('agy');
        expect(res.targetMachineName).toBe('Workstation');
    });
});

describe('sends made while a session is between machines', () => {
    const arrange = (targetVersion?: string) => {
        mockMachineRPC.mockReset();
        mockGetSessionReconnectKey.mockReset().mockReturnValue({ encryptionKey: 'a2V5', encryptionVariant: 'dataKey' });
        mockState.sessions = { 'sess-1': makeSession() };
        const target = makeMachine('m-book', 'MacBook', true, true);
        if (targetVersion) target.metadata.happyCliVersion = targetVersion;
        mockState.machines = { 'm-mini': makeMachine('m-mini', 'MacMini', true, true), 'm-book': target };
        mockState.sessionMessages = { 'sess-1': { messages: [] } };
        clearMigrationInFlight('sess-1');
    };

    it('are marked as queued from release until the target is live, then no longer', async () => {
        vi.useFakeTimers();
        try {
            arrange('1.2.254');
            const seen: Record<string, boolean> = {};
            mockMachineRPC.mockImplementation(async (_machineId: string, method: string) => {
                seen[method] = isMigrationInFlight('sess-1');
                return method === 'adopt-session' ? { ok: true, resolvedPath: '/Users/me/App' } : { ok: true };
            });
            await migrateSessionToMachine({ sessionId: 'sess-1', targetMachineId: 'm-book' });
            expect(seen['release-session']).toBe(true);
            expect(seen['adopt-session']).toBe(true);
            // Adopted, not yet heard from: still marked.
            expect(isMigrationInFlight('sess-1')).toBe(true);
            mockState.sessions['sess-1'] = makeSession({ active: true, metadata: { machineId: 'm-book' } });
            await vi.advanceTimersByTimeAsync(500 + 4_000 + 10);
            expect(isMigrationInFlight('sess-1')).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    it('are left alone when the handover fails or the target cannot recover them', async () => {
        arrange('1.2.254');
        mockMachineRPC.mockImplementation(async (_machineId: string, method: string) => (
            method === 'adopt-session' ? { ok: false, error: 'no room' } : { ok: true }
        ));
        await expect(migrateSessionToMachine({ sessionId: 'sess-1', targetMachineId: 'm-book' })).rejects.toThrow('no room');
        expect(isMigrationInFlight('sess-1')).toBe(false);

        arrange('1.2.253');
        const seen: boolean[] = [];
        mockMachineRPC.mockImplementation(async (_machineId: string, method: string) => {
            seen.push(isMigrationInFlight('sess-1'));
            return method === 'adopt-session' ? { ok: true, resolvedPath: '/Users/me/App' } : { ok: true };
        });
        await migrateSessionToMachine({ sessionId: 'sess-1', targetMachineId: 'm-book' });
        expect(seen.every(marked => marked === false)).toBe(true);
    });
});
