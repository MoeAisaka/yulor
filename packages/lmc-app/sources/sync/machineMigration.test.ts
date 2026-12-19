import { describe, expect, it, vi } from 'vitest';

const mockState: any = { sessions: {}, machines: {}, sessionMessages: {} };
const mockMachineRPC = vi.fn();
const mockGetSessionReconnectKey = vi.fn();
const mockRefreshSessions = vi.fn(async () => {});
const mockRebalance = vi.fn();
const lang = vi.hoisted(() => ({ chinese: false }));

vi.mock('./apiSocket', () => ({ apiSocket: { machineRPC: (...args: any[]) => mockMachineRPC(...args) } }));
vi.mock('./apiCluster', () => ({ rebalanceClusterSession: (...args: any[]) => mockRebalance(...args) }));
vi.mock('@/text', () => ({ isChineseLanguage: () => lang.chinese, t: (key: string) => key }));
vi.mock('./storage', () => ({ storage: { getState: () => mockState } }));
vi.mock('./sync', () => ({
    sync: {
        encryption: { getSessionReconnectKey: (...args: any[]) => mockGetSessionReconnectKey(...args) },
        refreshSessions: () => mockRefreshSessions(),
    },
}));

import { MIGRATION_TRANSFER_ACK_TIMEOUT_MS } from 'lmc-wire';
import {
    canMigrateSession,
    getMigrationTargetMachines,
    getSharedMigrationTargetMachines,
    isSharedDeviceMigrationSession,
    migrateSessionToMachine,
    migrateSharedDeviceSession,
} from './machineMigration';
import { clearMigrationInFlight, isMigrationInFlight, MIGRATION_IN_FLIGHT_TTL_MS } from './migrationInFlight';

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
    it('keeps migration-in-flight TTL longer than two full migration transfer ack budgets', () => {
        expect(MIGRATION_IN_FLIGHT_TTL_MS).toBeGreaterThan(MIGRATION_TRANSFER_ACK_TIMEOUT_MS * 2);
    });

    it('allows own non-rig switchable sessions and rejects shared or rig sessions', () => {
        expect(canMigrateSession(makeSession())).toBe(true);
        expect(canMigrateSession(makeSession({ active: false }))).toBe(true);
        expect(canMigrateSession(makeSession({ shared: true }))).toBe(false);
        // Own session on a granted shared device migrates through the server cluster API.
        expect(canMigrateSession(makeSession({ metadata: { sharedDevice: true, flavor: 'agy' } }))).toBe(true);
        // A session someone shared with the caller never does, even when it sits on a shared device.
        expect(canMigrateSession(makeSession({ shared: true, metadata: { sharedDevice: true, flavor: 'agy' } }))).toBe(false);
        expect(canMigrateSession(makeSession({ metadata: { sharedDevice: true, flavor: 'openclaw' } }))).toBe(false);
        expect(canMigrateSession(makeSession({ metadata: { sharedDevice: true, flavor: 'agy', client: { id: 'rig' } } }))).toBe(false);
        expect(canMigrateSession({ id: 'x' } as any)).toBe(false);
        expect(canMigrateSession(null)).toBe(false);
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


const makeShared = (id: string, overrides: Record<string, any> = {}): any => ({
    id,
    name: id,
    platform: 'linux',
    active: true,
    canExecute: true,
    allowedEngines: ['agy', 'codex', 'claude'],
    ...overrides,
});

const sharedSession = (overrides: Record<string, any> = {}): any => makeSession({
    metadata: { sharedDevice: true, machineId: 's-cur', flavor: 'codex', ...overrides.metadata },
    ...Object.fromEntries(Object.entries(overrides).filter(([k]) => k !== 'metadata')),
});

describe('isSharedDeviceMigrationSession', () => {
    it('is true only for own migratable sessions on a shared device', () => {
        expect(isSharedDeviceMigrationSession(sharedSession())).toBe(true);
        expect(isSharedDeviceMigrationSession(makeSession())).toBe(false);
        expect(isSharedDeviceMigrationSession(sharedSession({ shared: true }))).toBe(false);
        expect(isSharedDeviceMigrationSession(null)).toBe(false);
    });
});

describe('getSharedMigrationTargetMachines', () => {
    it('excludes the current host and dedupes, sorting healthy cluster nodes first and unavailable last', () => {
        const targets = getSharedMigrationTargetMachines(sharedSession(), [
            makeShared('s-cur'),
            makeShared('s-off', { name: 'Offline', active: false, clusterMode: 'cluster' }),
            makeShared('s-grant', { name: 'Granted' }),
            makeShared('s-cluster', { name: 'ClusterNode', clusterMode: 'cluster', accessSource: 'cluster' }),
            makeShared('s-deg', { name: 'Degraded', clusterMode: 'cluster', egressStatus: { codex: 'degraded' } }),
            makeShared('s-grant', { name: 'DuplicateGrant' }),
        ]);
        expect(targets.map((c) => c.id)).toEqual(['s-cluster', 's-grant', 's-deg', 's-off']);
        expect(targets.map((c) => c.disabledReason)).toEqual([null, null, null, 'offline']);
        expect(targets.find((c) => c.id === 's-deg')?.degraded).toBe(true);
        expect(targets.find((c) => c.id === 's-cluster')?.cluster).toBe(true);
    });

    it('derives disabled reasons for the session engine only', () => {
        const targets = getSharedMigrationTargetMachines(sharedSession(), [
            makeShared('forbidden', { allowedEngines: ['agy'] }),
            makeShared('noexec', { canExecute: false }),
            makeShared('nocli', { cliAvailability: { codex: false, claude: true } }),
            makeShared('blocked', { egressStatus: { codex: 'region_restricted' } }),
            makeShared('unreach', { egressStatus: { codex: 'unreachable' } }),
            makeShared('otherEngineBlocked', { egressStatus: { claude: 'unreachable' }, cliAvailability: { agy: false } }),
            makeShared('unknown', { egressStatus: { codex: 'unknown' } }),
        ]);
        const reason = (id: string) => targets.find((c) => c.id === id)?.disabledReason;
        expect(reason('forbidden')).toBe('engine-forbidden');
        expect(reason('noexec')).toBe('engine-forbidden');
        expect(reason('nocli')).toBe('cli-unavailable');
        expect(reason('blocked')).toBe('egress-unavailable');
        expect(reason('unreach')).toBe('egress-unavailable');
        expect(reason('otherEngineBlocked')).toBeNull();
        expect(reason('unknown')).toBeNull();
    });

    it('skips rig hosts, refines overlapping own records, and includes additional own paired machines', () => {
        const ownA = makeMachine('s-a', 'Renamed Box', true, true);
        ownA.metadata.platform = 'darwin';
        const ownB = makeMachine('own-peer', 'Owner Peer', true, true);
        ownB.metadata.platform = 'linux';
        const ownRig = makeMachine('own-rig', 'Rig Host', true, true);
        ownRig.metadata.platform = 'rig';
        const targets = getSharedMigrationTargetMachines(sharedSession(), [
            makeShared('s-a', { name: 'raw-a', active: false }),
            makeShared('s-rig', { platform: 'rig' }),
        ], [ownA, ownB, ownRig]);
        expect(targets.map((c) => c.id)).toEqual(['own-peer', 's-a']);
        expect(targets.find((c) => c.id === 's-a')?.name).toBe('Renamed Box');
        expect(targets.find((c) => c.id === 's-a')?.online).toBe(true);
        expect(targets.find((c) => c.id === 'own-peer')?.disabledReason).toBeNull();
    });

    it('returns nothing without a session', () => {
        expect(getSharedMigrationTargetMachines(null, [makeShared('x')])).toEqual([]);
    });
});

describe('migrateSharedDeviceSession', () => {
    const arrangeShared = () => {
        mockMachineRPC.mockReset();
        mockRebalance.mockReset();
        mockRefreshSessions.mockClear();
        lang.chinese = false;
        mockState.sessions = { 'sess-s': sharedSession({ id: 'sess-s' }) };
        mockState.machines = {};
        mockState.sharedMachines = [makeShared('s-peer', { name: 'Peer Node' })];
    };

    it('rebalances through the server without touching machineRPC and refreshes sessions', async () => {
        arrangeShared();
        mockRebalance.mockResolvedValue({
            type: 'success', sessionId: 'sess-s', machineId: 's-peer', machineName: 'Peer One',
            previousMachineId: 's-cur', leaseEpoch: 4, reason: 'manual', nativeResumed: true,
        });
        const stages: string[] = [];
        const res = await migrateSharedDeviceSession({ sessionId: 'sess-s', onStage: (s) => stages.push(s) });
        expect(mockRebalance).toHaveBeenCalledWith('sess-s', undefined);
        expect(mockMachineRPC).not.toHaveBeenCalled();
        expect(mockRefreshSessions).toHaveBeenCalledTimes(1);
        expect(stages).toEqual(['adopting']);
        expect(res).toMatchObject({ ok: true, targetMachineId: 's-peer', targetMachineName: 'Peer One', nativeResumed: true, previousMachineId: 's-cur' });
    });

    it('passes an explicit target and falls back to the shared machine name', async () => {
        arrangeShared();
        mockRebalance.mockResolvedValue({ type: 'success', sessionId: 'sess-s', machineId: 's-peer', leaseEpoch: 2 });
        const res = await migrateSharedDeviceSession({ sessionId: 'sess-s', targetMachineId: 's-peer' });
        expect(mockRebalance).toHaveBeenCalledWith('sess-s', 's-peer');
        expect(res.targetMachineName).toBe('Peer Node');
        expect(res.nativeResumed).toBe(false);
    });

    it('rejects sessions that are not own shared-device sessions without calling the server', async () => {
        arrangeShared();
        mockState.sessions['sess-o'] = makeSession({ id: 'sess-o' });
        mockState.sessions['sess-c'] = sharedSession({ id: 'sess-c', shared: true });
        await expect(migrateSharedDeviceSession({ sessionId: 'sess-o' })).rejects.toThrow('cannot be moved');
        await expect(migrateSharedDeviceSession({ sessionId: 'sess-c' })).rejects.toThrow('cannot be moved');
        await expect(migrateSharedDeviceSession({ sessionId: 'missing' })).rejects.toThrow('cannot be moved');
        expect(mockRebalance).not.toHaveBeenCalled();
    });

    it('refuses a target equal to the current host locally', async () => {
        arrangeShared();
        await expect(migrateSharedDeviceSession({ sessionId: 'sess-s', targetMachineId: 's-cur' })).rejects.toMatchObject({ code: 'already_on_target' });
        expect(mockRebalance).not.toHaveBeenCalled();
    });

    it.each([
        ['session_busy', 'still working', '仍在处理中'],
        ['no_migration_target', 'No healthy device', '暂无健康的设备'],
        ['target_unavailable', 'not available', '当前不可用'],
        ['target_egress_unavailable', 'engine network', '引擎网络'],
        ['already_on_target', 'already on that device', '已经在该设备上'],
        ['session_owner_required', 'owner or an administrator', '所有者或管理员'],
        ['session_draining', 'already being moved', '正在迁移中'],
    ])('maps server error %s to clean English and Chinese messages', async (code, en, zh) => {
        arrangeShared();
        mockRebalance.mockRejectedValue(Object.assign(new Error('raw server text'), { code, status: 409 }));
        await expect(migrateSharedDeviceSession({ sessionId: 'sess-s' })).rejects.toThrow(en);
        lang.chinese = true;
        await expect(migrateSharedDeviceSession({ sessionId: 'sess-s' })).rejects.toThrow(zh);
    });

    it('hides raw server text for unknown failures', async () => {
        arrangeShared();
        mockRebalance.mockRejectedValue(Object.assign(new Error('prisma exploded at /srv/db'), { code: 'weird' }));
        await expect(migrateSharedDeviceSession({ sessionId: 'sess-s' })).rejects.toThrow('Failed to move the session');
    });
});
