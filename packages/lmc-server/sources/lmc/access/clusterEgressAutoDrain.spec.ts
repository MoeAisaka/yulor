import { describe, expect, it, vi } from 'vitest';
import type { ClusterNode } from './clusterRuntime';
import {
    ClusterEgressHealthTracker,
    EGRESS_AUTO_DRAIN_BUSY_RETRY_MS,
    EGRESS_AUTO_DRAIN_COOLDOWN_MS,
    runClusterEgressAutoDrainSweep,
} from './clusterEgressAutoDrain';
import { buildSessionDrainMetadataPatch, compileDrainHandoffBriefing } from './sessionDrain';

function makeNode(
    machineId: string,
    opts: {
        active?: boolean;
        checkedAt?: number;
        agyStatus?: 'ok' | 'degraded' | 'unreachable' | 'region_restricted' | 'unknown';
        claudeStatus?: 'ok' | 'degraded' | 'unreachable' | 'region_restricted' | 'unknown';
    } = {},
): ClusterNode {
    const active = opts.active ?? true;
    return {
        machineId,
        ownerId: 'owner-1',
        name: machineId,
        host: machineId,
        platform: 'linux',
        active,
        lastActiveAt: opts.checkedAt ?? 1_000_000,
        cliAvailability: { agy: true, claude: true, codex: true },
        modelCatalogs: {},
        pools: {},
        activeRuns: 2,
        egress: {
            overall: opts.agyStatus === 'unreachable' ? 'unreachable' : 'ok',
            ...(opts.checkedAt !== undefined ? { checkedAt: opts.checkedAt } : {}),
            engines: {
                ...(opts.agyStatus ? { agy: { status: opts.agyStatus } } : { agy: { status: 'ok' } }),
                ...(opts.claudeStatus ? { claude: { status: opts.claudeStatus } } : { claude: { status: 'ok' } }),
                codex: { status: 'ok' },
            },
        },
    };
}

describe('ClusterEgressHealthTracker & runClusterEgressAutoDrainSweep', () => {
    it('does not trigger on a single failed probe or repeated identical checkedAt timestamp before sustained threshold', () => {
        const tracker = new ClusterEgressHealthTracker();
        const t0 = 1_700_000_000_000;
        const nodes = [
            makeNode('host-a', { checkedAt: t0 - 5_000, agyStatus: 'unreachable' }),
            makeNode('host-b', { checkedAt: t0 - 5_000, agyStatus: 'ok' }),
        ];

        // First probe -> streak 1, should not drain yet.
        expect(tracker.evaluate(nodes, t0)).toEqual([]);
        // Same checkedAt 30s later -> still 1 distinct probe, < 90s sustained -> still no drain.
        expect(tracker.evaluate(nodes, t0 + 30_000)).toEqual([]);

        // Second distinct probe timestamp -> streak 2 -> triggers drain strictly for (host-a, agy).
        const nodes2 = [
            makeNode('host-a', { checkedAt: t0 + 55_000, agyStatus: 'unreachable' }),
            makeNode('host-b', { checkedAt: t0 + 55_000, agyStatus: 'ok' }),
        ];
        const due = tracker.evaluate(nodes2, t0 + 60_000);
        expect(due).toHaveLength(1);
        expect(due[0]).toMatchObject({ machineId: 'host-a', engine: 'agy', reason: 'egress_unreachable' });
    });

    it('resets streak immediately when egress recovers to ok or degraded, and ignores stale probes', () => {
        const tracker = new ClusterEgressHealthTracker();
        const t0 = 1_700_000_000_000;

        // First failure
        expect(tracker.evaluate([
            makeNode('host-a', { checkedAt: t0 - 1_000, agyStatus: 'unreachable' }),
            makeNode('host-b', { checkedAt: t0 - 1_000, agyStatus: 'ok' }),
        ], t0)).toEqual([]);

        // Recovery clears streak
        expect(tracker.evaluate([
            makeNode('host-a', { checkedAt: t0 + 20_000, agyStatus: 'ok' }),
            makeNode('host-b', { checkedAt: t0 + 20_000, agyStatus: 'ok' }),
        ], t0 + 25_000)).toEqual([]);

        // Next failure starts fresh at streak 1 -> no immediate drain
        expect(tracker.evaluate([
            makeNode('host-a', { checkedAt: t0 + 50_000, agyStatus: 'unreachable' }),
            makeNode('host-b', { checkedAt: t0 + 50_000, agyStatus: 'ok' }),
        ], t0 + 55_000)).toEqual([]);

        // Stale probe (> 180s old) resets rather than firing
        expect(tracker.evaluate([
            makeNode('host-a', { checkedAt: t0 + 50_000, agyStatus: 'unreachable' }),
            makeNode('host-b', { checkedAt: t0 + 260_000, agyStatus: 'ok' }),
        ], t0 + 260_000)).toEqual([]);
    });

    it('applies full cooldown after clean drain and shorter busy-retry cooldown when mid-turn sessions are deferred', async () => {
        const tracker = new ClusterEgressHealthTracker();
        let now = 1_700_000_000_000;
        let probeAt = now - 5_000;
        let deferredBusy = 1;
        const drainSpy = vi.fn(async () => ({
            drained: 2,
            forcedWedged: 0,
            deferredBusy,
            skippedNoHealthyPeer: 0,
            stoppedRunners: 2,
            targetMachineIds: ['host-b'],
        }));
        const loadNodes = async () => [
            makeNode('host-a', { checkedAt: probeAt, agyStatus: 'unreachable' }),
            makeNode('host-b', { checkedAt: probeAt, agyStatus: 'ok' }),
        ];

        // Probe 1 -> not due yet
        await runClusterEgressAutoDrainSweep(tracker, { isEnabled: () => true, loadNodes, drain: drainSpy, now: () => now, logger: () => {} });
        expect(drainSpy).toHaveBeenCalledTimes(0);

        // Probe 2 -> triggers drain (with 1 deferredBusy session)
        now += 60_000;
        probeAt = now - 2_000;
        const r1 = await runClusterEgressAutoDrainSweep(tracker, { isEnabled: () => true, loadNodes, drain: drainSpy, now: () => now, logger: () => {} });
        expect(drainSpy).toHaveBeenCalledTimes(1);
        expect(r1).toMatchObject({ triggered: 1, drained: 2, deferredBusy: 1 });

        // 15s later -> still within 30s busy-retry window
        now += 15_000;
        await runClusterEgressAutoDrainSweep(tracker, { isEnabled: () => true, loadNodes, drain: drainSpy, now: () => now, logger: () => {} });
        expect(drainSpy).toHaveBeenCalledTimes(1);

        // At +30s (busy retry elapsed) -> retries and drains cleanly with deferredBusy=0
        now += EGRESS_AUTO_DRAIN_BUSY_RETRY_MS - 15_000;
        probeAt = now - 2_000;
        deferredBusy = 0;
        await runClusterEgressAutoDrainSweep(tracker, { isEnabled: () => true, loadNodes, drain: drainSpy, now: () => now, logger: () => {} });
        expect(drainSpy).toHaveBeenCalledTimes(2);

        // 60s later -> suppressed by full 180s cooldown
        now += 60_000;
        probeAt = now - 2_000;
        await runClusterEgressAutoDrainSweep(tracker, { isEnabled: () => true, loadNodes, drain: drainSpy, now: () => now, logger: () => {} });
        expect(drainSpy).toHaveBeenCalledTimes(2);

        // Past full cooldown -> allowed again
        now += EGRESS_AUTO_DRAIN_COOLDOWN_MS;
        probeAt = now - 2_000;
        await runClusterEgressAutoDrainSweep(tracker, { isEnabled: () => true, loadNodes, drain: drainSpy, now: () => now, logger: () => {} });
        expect(drainSpy).toHaveBeenCalledTimes(3);
    });

    it('skips sweeps when disabled or when fewer than 2 cluster nodes exist', async () => {
        const tracker = new ClusterEgressHealthTracker();
        const drainSpy = vi.fn();
        const t0 = 1_700_000_000_000;

        // Disabled -> clears and skips
        const resOff = await runClusterEgressAutoDrainSweep(tracker, {
            isEnabled: () => false,
            loadNodes: async () => [makeNode('host-a', { checkedAt: t0, agyStatus: 'unreachable' }), makeNode('host-b', { checkedAt: t0 })],
            drain: drainSpy,
            now: () => t0,
        });
        expect(resOff.triggered).toBe(0);
        expect(drainSpy).not.toHaveBeenCalled();

        // Single cluster node -> never triggers
        const resSingle = await runClusterEgressAutoDrainSweep(tracker, {
            isEnabled: () => true,
            loadNodes: async () => [makeNode('host-a', { checkedAt: t0, agyStatus: 'unreachable' })],
            drain: drainSpy,
            now: () => t0 + 120_000,
        });
        expect(resSingle.triggered).toBe(0);
        expect(drainSpy).not.toHaveBeenCalled();
    });

    it('stamps egress rebalance reason in metadata patch and handoff briefing while preserving revoked default', () => {
        const egressPatch = buildSessionDrainMetadataPatch(
            { agyConversationId: 'conv-1', host: 'host-a' },
            {
                engine: 'agy',
                sourceMachineId: 'm-a',
                targetMachineId: 'm-b',
                targetHostName: 'host-b',
                targetClusterManaged: true,
                hasMatchingVault: true,
                leaseEpoch: 3,
                hasPriorHistory: true,
                rebalanceReason: 'egress_unreachable',
                now: 123456,
            },
        );
        expect(egressPatch.clusterRebalanceReason).toBe('egress_unreachable');

        const defaultPatch = buildSessionDrainMetadataPatch(
            { agyConversationId: 'conv-1', host: 'host-a' },
            {
                engine: 'agy',
                sourceMachineId: 'm-a',
                targetMachineId: 'm-b',
                targetHostName: 'host-b',
                targetClusterManaged: true,
                hasMatchingVault: true,
                leaseEpoch: 3,
                hasPriorHistory: true,
                now: 123456,
            },
        );
        expect(defaultPatch.clusterRebalanceReason).toBe('machine_grant_revoked');

        const briefing = compileDrainHandoffBriefing({
            engine: 'agy',
            turns: [{ role: 'user', text: 'hello' }],
            sourceHostLabel: 'host-a',
            reasonKind: 'egress_unhealthy',
        });
        expect(briefing).toContain('outbound network became unavailable');
        expect(briefing).not.toContain('revoked host');

        const manualBriefing = compileDrainHandoffBriefing({
            engine: 'claude',
            turns: [{ role: 'user', text: 'continue work' }],
            sourceHostLabel: 'host-a',
            reasonKind: 'manual',
        });
        expect(manualBriefing).toContain('at user request');
        expect(manualBriefing).not.toContain('revoked host');
    });
});
