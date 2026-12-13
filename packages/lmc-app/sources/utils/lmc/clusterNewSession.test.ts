import { describe, it, expect } from 'vitest';
import type { SharedMachinesClusterSummary } from '@/sync/apiAccounts';
import type { Machine } from '@/sync/storageTypes';
import { normalizeClusterOverview } from './clusterOverview';
import {
    CLUSTER_AUTO_MACHINE_ID,
    CLUSTER_MIN_AGENT_VERSION,
    buildClusterMachine,
    clusterEngines,
    resolveClusterAgentVersion,
    resolveClusterSelection,
    resolveClusterSessionStatus,
    resolveClusterSummary,
} from './clusterNewSession';

const summary = (patch: Partial<SharedMachinesClusterSummary> = {}): SharedMachinesClusterSummary => ({
    enabled: true,
    allowedEngines: ['claude', 'codex'],
    onlineNodeCount: 2,
    totalNodeCount: 3,
    availableEngines: ['agy', 'codex', 'claude'],
    ...patch,
});

const machine = (id: string, active: boolean, metadata: Record<string, unknown> = {}): Machine => ({
    id, active, seq: 0, createdAt: 0, updatedAt: 0, activeAt: 0, metadataVersion: 1, daemonState: null, daemonStateVersion: 0,
    metadata: { host: id, platform: 'darwin', happyCliVersion: '1.2.270', homeDir: '', happyHomeDir: '', ...metadata } as any,
});

const selection = (patch: Partial<Parameters<typeof resolveClusterSelection>[0]> = {}) => resolveClusterSelection({
    selectedMachineId: null,
    selectionIsValid: false,
    clusterOffered: true,
    clusterResolved: true,
    isAdmin: false,
    ownMachineCount: 0,
    ...patch,
});

describe('cluster new-session target', () => {
    it('offers only engines that are both available and allowed', () => {
        expect(clusterEngines(summary())).toEqual(['claude', 'codex']);
        expect(clusterEngines(summary({ availableEngines: ['agy'] }))).toEqual([]);
        expect(clusterEngines(null)).toEqual([]);
    });

    it('defaults a cluster member without own machines to Auto', () => {
        expect(selection()).toBe('cluster');
        expect(selection({ selectedMachineId: 'gone' })).toBe('cluster');
    });

    it('respects a valid choice, own machines and administrators', () => {
        expect(selection({ selectedMachineId: 'm-pinned', selectionIsValid: true })).toBe('keep');
        expect(selection({ ownMachineCount: 1 })).toBe('keep');
        expect(selection({ isAdmin: true })).toBe('keep');
        expect(selection({ isAdmin: true, selectedMachineId: CLUSTER_AUTO_MACHINE_ID, selectionIsValid: true })).toBe('keep');
    });

    it('falls back from Auto only once the cluster is known to be unavailable', () => {
        const stored = { selectedMachineId: CLUSTER_AUTO_MACHINE_ID, clusterOffered: false };
        expect(selection({ ...stored, clusterResolved: false })).toBe('keep');
        expect(selection(stored)).toBe('fallback');
        expect(selection({ clusterOffered: false })).toBe('keep');
    });

    it('uses the member summary only while access is enabled', () => {
        const base = { isAdmin: false, overview: null, ownMachines: [] };
        expect(resolveClusterSummary({ ...base, sharedCluster: summary() })).toEqual(summary());
        expect(resolveClusterSummary({ ...base, sharedCluster: summary({ enabled: false }) })).toBeNull();
        expect(resolveClusterSummary({ ...base, sharedCluster: null })).toBeNull();
    });

    it('derives an admin cluster from overview nodes and owned machines', () => {
        const overview = normalizeClusterOverview({
            nodes: [
                { machineId: 'a', clusterMode: 'cluster', active: true },
                { machineId: 'b', clusterMode: 'cluster', active: false },
                { machineId: 'c', clusterMode: 'pinned', active: true },
            ],
        });
        const catalog = { capturedAt: 5, models: [{ id: 'opus' }] };
        const result = resolveClusterSummary({
            isAdmin: true,
            sharedCluster: null,
            overview,
            ownMachines: [
                machine('a', true, { cliAvailability: { claude: true, codex: false, agy: false }, modelCatalogs: { claude: catalog } }),
                machine('b', false, { cliAvailability: { codex: true } }),
                machine('c', true, { cliAvailability: { agy: true } }),
            ],
        });
        expect(result).toMatchObject({ enabled: true, onlineNodeCount: 1, totalNodeCount: 2, availableEngines: ['claude'] });
        expect(result?.modelCatalogs).toEqual({ claude: catalog });
    });

    it('falls back for an admin with no cluster machine', () => {
        const overview = normalizeClusterOverview({ nodes: [{ machineId: 'a', clusterMode: 'pinned', active: true }] });
        expect(resolveClusterSummary({ isAdmin: true, sharedCluster: null, overview, ownMachines: [] })).toBeNull();
        const empty = summary({ totalNodeCount: 0, onlineNodeCount: 0 });
        expect(resolveClusterSummary({ isAdmin: true, sharedCluster: empty, overview, ownMachines: [] })).toBeNull();
        expect(resolveClusterSummary({ isAdmin: true, sharedCluster: empty, overview: null, ownMachines: [] })).toBeNull();
    });

    it('builds a synthetic machine that exposes the permitted engines', () => {
        const built = buildClusterMachine(summary(), '1.2.270', 'Cluster');
        expect(built.id).toBe(CLUSTER_AUTO_MACHINE_ID);
        expect(built.active).toBe(true);
        expect(built.metadata?.cliAvailability).toMatchObject({ claude: true, codex: true, agy: false });
        expect(buildClusterMachine(summary({ onlineNodeCount: 0 }), '1.2.270', 'Cluster').active).toBe(false);
    });

    it('takes the oldest node version, with a floor when unknown', () => {
        expect(resolveClusterAgentVersion(['1.2.300', '1.2.265', undefined])).toBe('1.2.265');
        expect(resolveClusterAgentVersion([])).toBe(CLUSTER_MIN_AGENT_VERSION);
    });

    it('describes the session node and only recent moves', () => {
        const names = { current: 'Studio', previous: (id: string) => (id === 'old' ? 'Laptop' : null) };
        const now = 10 * 24 * 3600_000;
        expect(resolveClusterSessionStatus({}, names, now)).toBeNull();
        expect(resolveClusterSessionStatus(
            { clusterManaged: true, clusterRebalancedAt: now - 1000, clusterRebalancedFrom: 'old' }, names, now,
        )).toEqual({ node: 'Studio', rebalanced: true, from: 'Laptop' });
        expect(resolveClusterSessionStatus(
            { clusterManaged: true, clusterRebalancedAt: now - 2 * 24 * 3600_000, clusterRebalancedFrom: 'old' }, names, now,
        )).toEqual({ node: 'Studio', rebalanced: false, from: null });
    });
});
