import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    buildMemberCloudNodeLabelMap,
    buildMemberQuotaHeadroom,
    buildSharedSwitchMetadataPatch,
    filterListableSharedMachineIds,
    maskMemberClusterNodeCounts,
    resolveSharedRuntimeLaunchModes,
    sanitizeInteractiveSessionPolicyFields,
    sanitizeSharedMachineForMember,
    sanitizeSharedMachineListForMember,
    resolveVerifiedHostFromCompanionStatus,
    type SharedMachineListEntry,
} from './deviceRuns';
import { memberPolicyStore } from './memberPolicies';

describe('resolveSharedRuntimeLaunchModes', () => {
    it('prefers live decrypted metadata picks over initial sharedLaunch values on refresh/resume', () => {
        const resolved = resolveSharedRuntimeLaunchModes(
            {
                modelMode: 'gemini-4-neon',
                effortLevel: 'high',
                permissionMode: 'bypassPermissions',
                fastMode: false,
            },
            {
                modelMode: 'gemini-4-argon',
                effortLevel: 'low',
                permissionMode: 'default',
                fastMode: true,
            },
        );
        expect(resolved).toEqual({
            modelMode: 'gemini-4-neon',
            effortLevel: 'high',
            permissionMode: 'bypassPermissions',
            fastMode: false,
        });
    });

    it('falls back to initial sharedLaunch values when metadata has not yet recorded mode fields', () => {
        const resolved = resolveSharedRuntimeLaunchModes(
            { flavor: 'claude', sharedDevice: true },
            {
                modelMode: 'claude-opus-5-5',
                effortLevel: 'max',
                permissionMode: 'default',
                fastMode: true,
            },
        );
        expect(resolved).toEqual({
            modelMode: 'claude-opus-5-5',
            effortLevel: 'max',
            permissionMode: 'default',
            fastMode: true,
        });
    });

    it('honors explicit null resets in metadata instead of resurrecting stale sharedLaunch values', () => {
        const resolved = resolveSharedRuntimeLaunchModes(
            {
                modelMode: 'claude-opus-5-5',
                effortLevel: null,
                fastMode: null,
            },
            {
                modelMode: 'claude-sonnet-5-5',
                effortLevel: 'high',
                fastMode: true,
            },
        );
        expect(resolved).toEqual({
            modelMode: 'claude-opus-5-5',
            fastMode: false,
        });
    });

    it('filters invalid permission modes fail-closed while falling back to valid launch mode', () => {
        const resolved = resolveSharedRuntimeLaunchModes(
            { permissionMode: 'invalid-mode' },
            { permissionMode: 'bypassPermissions' },
        );
        expect(resolved).toEqual({
            permissionMode: 'bypassPermissions',
            fastMode: false,
        });
    });
});

describe('buildSharedSwitchMetadataPatch', () => {
    it('arms pendingHandoff, clears only target native id, updates launch modes, and builds full rollbackPatch', () => {
        const currentMeta: Record<string, unknown> = {
            flavor: 'agy',
            agyConversationId: 'conv-agy-1',
            claudeSessionId: 'stale-claude-0',
            modelMode: 'gemini-4-neon',
            effortLevel: 'high',
            permissionMode: 'yolo',
            sharedLaunch: { project: 'demo', modelMode: 'gemini-4-neon', effortLevel: 'high', permissionMode: 'yolo' },
            clusterManaged: true,
            clusterLeaseEpoch: 3,
        };
        const { nextMeta, rollbackPatch } = buildSharedSwitchMetadataPatch(currentMeta, {
            fromEngine: 'agy',
            toEngine: 'claude',
            modelMode: 'claude-opus-5-5',
            permissionMode: 'bypassPermissions',
            fallbackBriefing: '## Goal\nContinue work on Claude',
            now: 1_700_000_000_000,
        });

        // Keeps `flavor` as outgoing engine so arriving runner detects switched=true.
        expect(nextMeta.flavor).toBe('agy');
        // Keeps outgoing native ID intact for rollback while clearing stale target ID.
        expect(nextMeta.agyConversationId).toBe('conv-agy-1');
        expect(nextMeta.claudeSessionId).toBeUndefined();
        expect(nextMeta.modelMode).toBe('claude-opus-5-5');
        expect(nextMeta.effortLevel).toBeNull();
        expect(nextMeta.permissionMode).toBe('bypassPermissions');
        expect(nextMeta.sharedLaunch).toEqual({
            project: 'demo',
            modelMode: 'claude-opus-5-5',
            effortLevel: null,
            permissionMode: 'bypassPermissions',
        });
        expect(nextMeta.clusterLeaseEpoch).toBe(4);
        expect(nextMeta.sessionConfigState).toBe('verifying');
        expect(nextMeta.engineThreadHistory).toEqual([
            { engine: 'Antigravity', flavor: 'agy', id: 'conv-agy-1', endedAt: 1_700_000_000_000 },
        ]);
        expect(nextMeta.pendingHandoff).toEqual({
            from: 'Antigravity',
            fromFlavor: 'agy',
            source: 'compiled',
            briefing: '## Goal\nContinue work on Claude',
            priorThread: { engine: 'Antigravity', id: 'conv-agy-1' },
        });
        expect(rollbackPatch).toMatchObject({
            modelMode: 'gemini-4-neon',
            effortLevel: 'high',
            permissionMode: 'yolo',
            claudeSessionId: 'stale-claude-0',
            clusterLeaseEpoch: 3,
            pendingHandoff: undefined,
        });
    });

    it('falls back to default briefing when empty and ignores invalid permissionMode fail-closed', () => {
        const { nextMeta } = buildSharedSwitchMetadataPatch(
            { flavor: 'claude', permissionMode: 'default' },
            {
                fromEngine: 'claude',
                toEngine: 'agy',
                modelMode: 'gemini-4-neon',
                permissionMode: 'not-a-valid-mode',
                fallbackBriefing: '   ',
                now: 1_700_000_000_000,
            },
        );
        expect(nextMeta.permissionMode).toBe('default');
        expect((nextMeta.pendingHandoff as { briefing?: string }).briefing).toContain('read_session_transcript');
    });

    it('updates host placement and rollbackPatch cleanly when relocating across hosts during switch-engine', () => {
        const { nextMeta, rollbackPatch } = buildSharedSwitchMetadataPatch(
            {
                flavor: 'claude',
                machineId: 'm-revoked',
                host: 'node-a',
                clusterManaged: false,
                claudeSessionId: 'claude-prev-1',
            },
            {
                fromEngine: 'claude',
                toEngine: 'agy',
                modelMode: 'gemini-4-neon',
                fallbackBriefing: 'Compiled prior turns',
                relocation: {
                    targetMachineId: 'm-healthy',
                    targetHostName: 'node-b',
                    targetClusterManaged: true,
                    leaseEpoch: 5,
                },
                now: 1_700_000_000_000,
            },
        );
        expect(nextMeta).toMatchObject({
            flavor: 'claude',
            machineId: 'm-healthy',
            host: 'node-b',
            clusterManaged: true,
            clusterLeaseEpoch: 5,
            clusterRebalancedFrom: 'm-revoked',
            clusterRebalanceReason: 'engine_switch_relocate',
            modelMode: 'gemini-4-neon',
        });
        expect(rollbackPatch).toMatchObject({
            machineId: 'm-revoked',
            host: 'node-a',
            clusterManaged: false,
        });
    });
});

describe('sanitizeInteractiveSessionPolicyFields', () => {
    const prevDataDir = process.env.DATA_DIR;
    let tempDir = '';

    beforeEach(() => {
        tempDir = mkdtempSync(join(tmpdir(), 'lmc-sanitize-policy-'));
        process.env.DATA_DIR = tempDir;
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        rmSync(tempDir, { recursive: true, force: true });
    });

    it('strips revoked/worker-only interactive model, effort, fastMode, and sharedLaunch while preserving worker & admin sessions', () => {
        memberPolicyStore.set('acct-1', {
            modelPolicy: {
                allowedModels: { claude: ['claude-sonnet-5-5'] },
                workerOnlyModels: { claude: ['claude-opus-5-5'] },
                allowedEffortLevels: ['low', 'medium'],
                allowFastMode: false,
            },
        }, 'acct-admin');

        const interactive = sanitizeInteractiveSessionPolicyFields(
            {
                flavor: 'claude',
                modelMode: 'claude-opus-5-5',
                effortLevel: 'high',
                fastMode: true,
                sharedLaunch: { modelMode: 'claude-opus-5-5', effortLevel: 'high', permissionMode: 'default' },
            },
            'acct-1',
            'member',
            'claude',
        );
        expect(interactive.changed).toBe(true);
        expect(interactive.nextMeta.modelMode).toBeUndefined();
        expect(interactive.nextMeta.effortLevel).toBeUndefined();
        expect(interactive.nextMeta.fastMode).toBe(false);
        expect(interactive.nextMeta.sharedLaunch).toEqual({ permissionMode: 'default' });

        // Genuine worker session is left untouched by interactive sanitizer.
        const worker = sanitizeInteractiveSessionPolicyFields(
            {
                flavor: 'claude',
                modelMode: 'claude-opus-5-5',
                orchestration: { role: 'worker', hub: { sessionId: 'hub-1' } },
            },
            'acct-1',
            'member',
            'claude',
        );
        expect(worker.changed).toBe(false);
        expect(worker.nextMeta.modelMode).toBe('claude-opus-5-5');

        // Admin is never restricted.
        const admin = sanitizeInteractiveSessionPolicyFields(
            { flavor: 'claude', modelMode: 'claude-opus-5-5', fastMode: true },
            'acct-1',
            'admin',
            'claude',
        );
        expect(admin.changed).toBe(false);
    });

    it('preserves auto permissionMode in resolveSharedRuntimeLaunchModes instead of escalating back to bypassPermissions', () => {
        const resolved = resolveSharedRuntimeLaunchModes(
            { permissionMode: 'auto' },
            { permissionMode: 'bypassPermissions' },
        );
        expect(resolved.permissionMode).toBe('auto');
    });
});


describe('shared-machine member sanitization (v2.10.56)', () => {
    const fullEntry = (id: string, overrides: Partial<SharedMachineListEntry> = {}): SharedMachineListEntry => ({
        id,
        name: `owner-studio-${id}`,
        host: `owner-studio-${id}.lan`,
        displayName: `Owner Studio ${id}`,
        platform: 'darwin',
        deviceRole: 'shared',
        active: true,
        lastActiveAt: 1_700_000_000_000,
        canExecute: true,
        allowedEngines: ['claude', 'codex', 'agy'],
        agentVersion: '1.2.297',
        cliAvailability: { claude: true, codex: true, agy: true, detectedAt: 123 },
        modelCatalogs: { claude: { models: ['claude-opus-5-5'] } },
        concurrencyLimits: { accountLimit: 3, machineTotalLimit: 12 },
        resources: { sampledAt: 1, memory: { totalBytes: 64 * 1024 ** 3, availableBytes: 20 * 1024 ** 3 }, sessions: {} },
        egressStatus: { claude: 'region_restricted', codex: 'unreachable', agy: 'degraded' },
        quotaHeadroom: {
            claude: { fiveHourRemainingPct: 84, sevenDayRemainingPct: 62, status: 'ok' },
            codex: { fiveHourRemainingPct: 18, sevenDayRemainingPct: 75, status: 'low' },
            agy: { status: 'exhausted' },
        },
        hardwareHeadroom: { status: 'busy', memoryAvailablePct: 31, cpuIdlePct: 47 },
        clusterMode: 'cluster',
        accessSource: 'cluster',
        ...overrides,
    });

    it('keeps routing fields, hides host identity and raw telemetry, and folds blocked egress into cliAvailability', () => {
        const out = sanitizeSharedMachineForMember(fullEntry('m-1'), '云端节点 2');
        expect(out).toEqual({
            id: 'm-1',
            name: '云端节点 2',
            displayName: '云端节点 2',
            platform: '',
            deviceRole: 'shared',
            active: true,
            lastActiveAt: 1_700_000_000_000,
            canExecute: true,
            allowedEngines: ['claude', 'codex', 'agy'],
            cliAvailability: { claude: false, codex: false, agy: true, detectedAt: 123 },
            modelCatalogs: { claude: { models: ['claude-opus-5-5'] } },
            concurrencyLimits: { accountLimit: 3 },
            quotaHeadroom: { claude: { status: 'ok' }, codex: { status: 'low' }, agy: { status: 'exhausted' } },
            hardwareHeadroom: { status: 'busy' },
            clusterMode: 'cluster',
            accessSource: 'cluster',
        });
        const body = JSON.stringify(out);
        for (const leaked of ['owner-studio', 'darwin', '1.2.297', 'region_restricted', 'unreachable', 'egressStatus', 'machineTotalLimit', 'RemainingPct', 'memoryAvailablePct', 'cpuIdlePct', 'totalBytes', 'resources', 'host']) {
            expect(body, leaked).not.toContain(leaked);
        }
    });

    it('does not mutate the admin-shaped entry and leaves healthy engines available', () => {
        const entry = fullEntry('m-1', { egressStatus: { claude: 'ok', codex: 'unknown', agy: 'degraded' } });
        const snapshot = JSON.parse(JSON.stringify(entry));
        const out = sanitizeSharedMachineForMember(entry, '云端节点 1');
        expect(out.cliAvailability).toEqual({ claude: true, codex: true, agy: true, detectedAt: 123 });
        expect(entry).toEqual(snapshot);
    });

    it('omits optional blocks that were absent instead of inventing them', () => {
        const out = sanitizeSharedMachineForMember(fullEntry('m-1', {
            cliAvailability: undefined,
            modelCatalogs: undefined,
            concurrencyLimits: undefined,
            quotaHeadroom: undefined,
            hardwareHeadroom: undefined,
            clusterMode: undefined,
            accessSource: undefined,
        }), '云端节点 1');
        for (const key of ['cliAvailability', 'modelCatalogs', 'concurrencyLimits', 'quotaHeadroom', 'hardwareHeadroom', 'clusterMode', 'accessSource']) {
            expect(Object.prototype.hasOwnProperty.call(out, key), key).toBe(false);
        }
        expect(out.platform).toBe('');
    });

    it('assigns deterministic 1-based labels by machine id regardless of list order', () => {
        const forward = sanitizeSharedMachineListForMember([fullEntry('c'), fullEntry('a'), fullEntry('b')]);
        expect(forward.map((m) => [m.id, m.name, m.displayName])).toEqual([
            ['c', '云端节点 3', '云端节点 3'],
            ['a', '云端节点 1', '云端节点 1'],
            ['b', '云端节点 2', '云端节点 2'],
        ]);
        const reversed = sanitizeSharedMachineListForMember([fullEntry('b'), fullEntry('a'), fullEntry('c')]);
        expect(Object.fromEntries(reversed.map((m) => [m.id, m.name]))).toEqual(Object.fromEntries(forward.map((m) => [m.id, m.name])));
        expect(sanitizeSharedMachineListForMember([])).toEqual([]);
    });

    it('reduces quota headroom to status only', () => {
        expect(buildMemberQuotaHeadroom(undefined)).toBeUndefined();
        expect(buildMemberQuotaHeadroom({})).toBeUndefined();
        expect(buildMemberQuotaHeadroom({ codex: { fiveHourRemainingPct: 3, sevenDayRemainingPct: 40, status: 'exhausted' } }))
            .toEqual({ codex: { status: 'exhausted' } });
    });

    it('masks cluster fleet size to 0/1 presence flags', () => {
        const cluster = { enabled: true, allowedEngines: ['claude'], onlineNodeCount: 7, totalNodeCount: 9, availableEngines: ['claude'] };
        expect(maskMemberClusterNodeCounts(cluster)).toEqual({ ...cluster, onlineNodeCount: 1, totalNodeCount: 1 });
        expect(maskMemberClusterNodeCounts({ ...cluster, onlineNodeCount: 0 })).toMatchObject({ onlineNodeCount: 0, totalNodeCount: 1 });
        expect(maskMemberClusterNodeCounts({ ...cluster, allowedEngines: [] })).toMatchObject({ onlineNodeCount: 0, totalNodeCount: 0 });
    });

    it('preserves server-authoritative currentAccountActive in member sanitization', () => {
        const out = sanitizeSharedMachineForMember(fullEntry('m-1', { currentAccountActive: 4 }), '云端节点 1');
        expect(out.currentAccountActive).toBe(4);
    });

    it('filters stale/deleted/keyless/owner-mismatched grants so cloud-node labels never drift', () => {
        const grantOwnerByMachineId = new Map<string, string>([
            ['m-a-deleted', 'owner-1'],
            ['m-b-nokey', 'owner-1'],
            ['m-c-wrong-owner', 'owner-1'],
            ['m-d-valid-grant', 'owner-1'],
            ['m-e-cluster-override', 'stale-owner'],
        ]);
        const clusterReadableIds = new Set<string>(['m-e-cluster-override']);
        const machines = [
            // m-a-deleted absent from DB
            { id: 'm-b-nokey', accountId: 'owner-1', dataEncryptionKey: null },
            { id: 'm-c-wrong-owner', accountId: 'owner-2', dataEncryptionKey: Buffer.from('k') },
            { id: 'm-d-valid-grant', accountId: 'owner-1', dataEncryptionKey: Buffer.from('k') },
            { id: 'm-e-cluster-override', accountId: 'owner-admin', dataEncryptionKey: Buffer.from('k') },
        ];
        const listableIds = filterListableSharedMachineIds({
            grantOwnerByMachineId,
            clusterReadableIds,
            machines,
        });
        expect(listableIds).toEqual(['m-d-valid-grant', 'm-e-cluster-override']);
        const labelMap = buildMemberCloudNodeLabelMap(listableIds);
        const listLabels = new Map(
            sanitizeSharedMachineListForMember([fullEntry('m-d-valid-grant'), fullEntry('m-e-cluster-override')]).map((e) => [e.id, e.name]),
        );
        expect(Object.fromEntries(labelMap.entries())).toEqual(Object.fromEntries(listLabels.entries()));
        expect(labelMap.get('m-d-valid-grant')).toBe('云端节点 1');
        expect(labelMap.get('m-e-cluster-override')).toBe('云端节点 2');
    });

    it('re-attests serverVerifiedHosts strictly when companion status binds exact alias, host, port, keypair fingerprint, version, and ssh_tunnel', () => {
        const preProfile = {
            version: 7,
            fingerprint: 'SHA256:fp-yang',
            devices: [{ alias: 'my-pc', host: '192.168.0.12', port: 22, companion: { transport: 'ssh_tunnel' } }],
        };
        const postProfile = {
            version: 8,
            fingerprint: 'SHA256:fp-yang',
            devices: [{ alias: 'my-pc', host: '192.168.0.12', port: 22, companion: { transport: 'ssh_tunnel' } }],
        };
        const okResult = {
            ok: true,
            online: true,
            portableVersion: 8,
            device: { alias: 'my-pc', host: '192.168.0.12', port: 22, companion: { transport: 'ssh_tunnel' } },
        };
        expect(resolveVerifiedHostFromCompanionStatus({
            alias: 'my-pc',
            result: okResult,
            probedFingerprint: 'SHA256:fp-yang',
            snapshotFingerprint: 'SHA256:fp-yang',
            preProfile,
            postProfile,
        })).toEqual({ host: '192.168.0.12', port: 22 });

        // Reject missing portableVersion, version rollback (9 -> 8), or snapshot fingerprint mismatch
        expect(resolveVerifiedHostFromCompanionStatus({
            alias: 'my-pc',
            result: { ok: true, online: true, device: okResult.device },
            probedFingerprint: 'SHA256:fp-yang',
            snapshotFingerprint: 'SHA256:fp-yang',
            preProfile,
            postProfile,
        })).toBeNull();
        expect(resolveVerifiedHostFromCompanionStatus({
            alias: 'my-pc',
            result: okResult,
            probedFingerprint: 'SHA256:fp-yang',
            snapshotFingerprint: 'SHA256:fp-yang',
            preProfile: { ...preProfile, version: 9 },
            postProfile,
        })).toBeNull();
        expect(resolveVerifiedHostFromCompanionStatus({
            alias: 'my-pc',
            result: okResult,
            probedFingerprint: 'SHA256:fp-yang',
            snapshotFingerprint: 'SHA256:fp-rotated',
            preProfile,
            postProfile,
        })).toBeNull();

        // Reject host/port mismatch (e.g. concurrent target edit during RPC)
        expect(resolveVerifiedHostFromCompanionStatus({
            alias: 'my-pc',
            result: okResult,
            probedFingerprint: 'SHA256:fp-yang',
            preProfile,
            postProfile: {
                ...postProfile,
                devices: [{ alias: 'my-pc', host: '192.168.0.99', port: 22, companion: { transport: 'ssh_tunnel' } }],
            },
        })).toBeNull();
        expect(resolveVerifiedHostFromCompanionStatus({
            alias: 'my-pc',
            result: okResult,
            probedFingerprint: 'SHA256:fp-yang',
            preProfile: {
                ...preProfile,
                devices: [{ alias: 'my-pc', host: '192.168.0.55', port: 22, companion: { transport: 'ssh_tunnel' } }],
            },
            postProfile,
        })).toBeNull();
        expect(resolveVerifiedHostFromCompanionStatus({
            alias: 'my-pc',
            result: { ...okResult, device: { alias: 'my-pc', host: '192.168.0.12', port: 2222, companion: { transport: 'ssh_tunnel' } } },
            probedFingerprint: 'SHA256:fp-yang',
            preProfile,
            postProfile,
        })).toBeNull();

        // Reject keypair fingerprint mismatch or concurrent version jump
        expect(resolveVerifiedHostFromCompanionStatus({
            alias: 'my-pc',
            result: okResult,
            probedFingerprint: 'SHA256:fp-other',
            preProfile,
            postProfile,
        })).toBeNull();
        expect(resolveVerifiedHostFromCompanionStatus({
            alias: 'my-pc',
            result: okResult,
            probedFingerprint: 'SHA256:fp-yang',
            preProfile,
            postProfile: { ...postProfile, version: 10 },
        })).toBeNull();

        // Reject direct transport, offline/paused states, or missing profile
        expect(resolveVerifiedHostFromCompanionStatus({
            alias: 'my-pc',
            result: { ...okResult, device: { alias: 'my-pc', host: '192.168.0.12', port: 22, companion: { transport: 'direct' } } },
            probedFingerprint: 'SHA256:fp-yang',
            preProfile,
            postProfile,
        })).toBeNull();
        expect(resolveVerifiedHostFromCompanionStatus({
            alias: 'my-pc',
            result: { ...okResult, online: false, paused: true },
            probedFingerprint: 'SHA256:fp-yang',
            preProfile,
            postProfile,
        })).toBeNull();
        expect(resolveVerifiedHostFromCompanionStatus({
            alias: 'my-pc',
            result: okResult,
            probedFingerprint: 'SHA256:fp-yang',
            preProfile,
            postProfile: null,
        })).toBeNull();
    });
});
