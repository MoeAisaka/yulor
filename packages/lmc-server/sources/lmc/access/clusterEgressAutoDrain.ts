import { log } from '@/utils/log';
import { multiAccountEnabled } from './features';
import { SHARED_MACHINE_ENGINES, type SharedMachineEngine } from './policy';
import { clusterStore } from './clusterStore';
import { EGRESS_FRESH_MS, loadClusterNodes, type ClusterNode } from './clusterRuntime';
import {
    drainClusterUnhealthyEgressSessions,
    type ClusterEgressDrainSummary,
} from './sessionDrain';

/**
 * Periodic monitor that detects cluster hosts staying LAN-online while their outbound AI
 * API egress (`egressHealth`) is continuously `unreachable` or `region_restricted`, and
 * gracefully drains idle live sessions onto healthy online cluster peers.
 *
 * Anti-flap guarantees:
 * - Only counts fresh probes (`now - checkedAt <= EGRESS_FRESH_MS`) on active cluster hosts.
 * - Requires at least 2 distinct failed `checkedAt` probe samples OR >= 90s sustained failure
 *   across fresh probes before triggering a drain sweep.
 * - Immediately resets streaks on any healthy/degraded/unknown sample or node offline.
 * - Enforces a 3-minute cooldown after a clean drain sweep (shortened to 30s if mid-turn busy
 *   sessions were deferred so they drain promptly once idle).
 */

export const EGRESS_AUTO_DRAIN_POLL_MS = 30_000;
export const EGRESS_AUTO_DRAIN_MIN_PROBES = 2;
export const EGRESS_AUTO_DRAIN_SUSTAINED_MS = 90_000;
export const EGRESS_AUTO_DRAIN_COOLDOWN_MS = 180_000;
export const EGRESS_AUTO_DRAIN_BUSY_RETRY_MS = 30_000;
export const EGRESS_WEDGED_THINKING_GRACE_MS = 90_000;

export type EgressDrainReason = 'egress_unreachable' | 'egress_region_restricted';

export interface EgressDrainTrigger {
    machineId: string;
    engine: SharedMachineEngine;
    reason: EgressDrainReason;
    key: string;
    unhealthyDurationMs: number;
}

interface StreakEntry {
    firstUnhealthyAt: number;
    lastCheckedAt: number | null;
    distinctFailedProbes: number;
    nextAllowedDrainAt: number;
}

function unhealthyReasonOf(
    node: ClusterNode,
    engine: SharedMachineEngine,
    now: number,
): { reason: EgressDrainReason; checkedAt: number | null } | null {
    if (!node.active) return null;
    const status = node.egress?.engines[engine]?.status;
    if (status !== 'unreachable' && status !== 'region_restricted') return null;
    const checkedAt = typeof node.egress?.checkedAt === 'number' && Number.isFinite(node.egress.checkedAt)
        ? node.egress.checkedAt
        : null;
    // `region_restricted` can come from a fresh quota snapshot without a daemon egress `checkedAt`;
    // `unreachable` strictly requires a fresh probe timestamp to avoid acting on stale data.
    if (status === 'unreachable') {
        if (checkedAt === null) return null;
        if (now - checkedAt > EGRESS_FRESH_MS || checkedAt > now + 60_000) return null;
    } else if (checkedAt !== null && (now - checkedAt > EGRESS_FRESH_MS || checkedAt > now + 60_000)) {
        return null;
    }
    return {
        reason: status === 'region_restricted' ? 'egress_region_restricted' : 'egress_unreachable',
        checkedAt,
    };
}

export class ClusterEgressHealthTracker {
    private readonly entries = new Map<string, StreakEntry>();

    constructor(
        private readonly opts: {
            minDistinctProbes?: number;
            sustainedMs?: number;
            cooldownMs?: number;
            busyRetryMs?: number;
        } = {},
    ) {}

    private get minDistinctProbes() { return this.opts.minDistinctProbes ?? EGRESS_AUTO_DRAIN_MIN_PROBES; }
    private get sustainedMs() { return this.opts.sustainedMs ?? EGRESS_AUTO_DRAIN_SUSTAINED_MS; }
    private get cooldownMs() { return this.opts.cooldownMs ?? EGRESS_AUTO_DRAIN_COOLDOWN_MS; }
    private get busyRetryMs() { return this.opts.busyRetryMs ?? EGRESS_AUTO_DRAIN_BUSY_RETRY_MS; }

    clear(): void {
        this.entries.clear();
    }

    /** Evaluates one cluster snapshot and returns `(machineId, engine)` pairs eligible for drain. */
    evaluate(nodes: readonly ClusterNode[], now: number): EgressDrainTrigger[] {
        const liveKeys = new Set<string>();
        const due: EgressDrainTrigger[] = [];

        for (const node of nodes) {
            for (const engine of SHARED_MACHINE_ENGINES) {
                const key = `${node.machineId}\u0000${engine}`;
                liveKeys.add(key);
                const bad = unhealthyReasonOf(node, engine, now);
                if (!bad) {
                    this.entries.delete(key);
                    continue;
                }

                let entry = this.entries.get(key);
                if (!entry) {
                    entry = {
                        firstUnhealthyAt: now,
                        lastCheckedAt: bad.checkedAt,
                        distinctFailedProbes: 1,
                        nextAllowedDrainAt: 0,
                    };
                    this.entries.set(key, entry);
                } else if (bad.checkedAt !== null && bad.checkedAt !== entry.lastCheckedAt) {
                    entry.lastCheckedAt = bad.checkedAt;
                    entry.distinctFailedProbes += 1;
                }

                const unhealthyDurationMs = Math.max(0, now - entry.firstUnhealthyAt);
                const sustained = unhealthyDurationMs >= this.sustainedMs;
                const probeThresholdMet = entry.distinctFailedProbes >= this.minDistinctProbes || sustained;
                if (probeThresholdMet && now >= entry.nextAllowedDrainAt) {
                    due.push({ machineId: node.machineId, engine, reason: bad.reason, key, unhealthyDurationMs });
                }
            }
        }

        // Prune keys for hosts that left cluster mode or were deleted.
        for (const key of this.entries.keys()) {
            if (!liveKeys.has(key)) this.entries.delete(key);
        }

        return due;
    }

    /** Records cooldown after a drain sweep completes for `key`. */
    recordDrainOutcome(key: string, now: number, outcome: { hasDeferredBusy: boolean }): void {
        const entry = this.entries.get(key);
        if (!entry) return;
        entry.nextAllowedDrainAt = now + (outcome.hasDeferredBusy ? this.busyRetryMs : this.cooldownMs);
    }
}

export interface EgressAutoDrainSweepDeps {
    isEnabled?: () => boolean;
    loadNodes?: () => Promise<ClusterNode[]>;
    drain?: (input: {
        machineId: string;
        engine: SharedMachineEngine;
        reason: EgressDrainReason;
        unhealthyDurationMs: number;
        wedgedThinkingGraceMs: number;
        now: number;
    }) => Promise<ClusterEgressDrainSummary>;
    now?: () => number;
    logger?: (message: string) => void;
}

export async function runClusterEgressAutoDrainSweep(
    tracker: ClusterEgressHealthTracker,
    deps: EgressAutoDrainSweepDeps = {},
): Promise<{ evaluated: number; triggered: number; drained: number; deferredBusy: number }> {
    const isEnabled = deps.isEnabled ?? (() => multiAccountEnabled() && clusterStore.getSettings().rebalanceIdleSessions);
    if (!isEnabled()) {
        tracker.clear();
        return { evaluated: 0, triggered: 0, drained: 0, deferredBusy: 0 };
    }
    const now = (deps.now ?? Date.now)();
    const nodes = await (deps.loadNodes ?? loadClusterNodes)();
    if (nodes.length < 2) {
        // Need at least one peer node in the cluster before auto-draining.
        tracker.evaluate(nodes, now);
        return { evaluated: nodes.length, triggered: 0, drained: 0, deferredBusy: 0 };
    }
    const due = tracker.evaluate(nodes, now);
    if (due.length === 0) {
        return { evaluated: nodes.length, triggered: 0, drained: 0, deferredBusy: 0 };
    }

    const drainFn = deps.drain ?? ((input) => drainClusterUnhealthyEgressSessions({ ...input, actorId: 'system' }));
    const logger = deps.logger ?? ((msg) => log(msg));
    let totalDrained = 0;
    let totalDeferred = 0;

    for (const item of due) {
        try {
            const res = await drainFn({
                machineId: item.machineId,
                engine: item.engine,
                reason: item.reason,
                unhealthyDurationMs: item.unhealthyDurationMs,
                wedgedThinkingGraceMs: EGRESS_WEDGED_THINKING_GRACE_MS,
                now: (deps.now ?? Date.now)(),
            });
            totalDrained += res.drained;
            totalDeferred += res.deferredBusy;
            tracker.recordDrainOutcome(item.key, (deps.now ?? Date.now)(), {
                hasDeferredBusy: res.deferredBusy > 0,
            });
            if (res.drained > 0 || res.deferredBusy > 0) {
                logger(
                    `[cluster-egress-drain] machine=${item.machineId} engine=${item.engine} reason=${item.reason} `
                    + `drained=${res.drained} forcedWedged=${res.forcedWedged ?? 0} deferredBusy=${res.deferredBusy} skippedNoPeer=${res.skippedNoHealthyPeer} `
                    + `targets=${res.targetMachineIds.join(',') || 'none'}`,
                );
            }
        } catch (error) {
            tracker.recordDrainOutcome(item.key, (deps.now ?? Date.now)(), { hasDeferredBusy: false });
            logger(
                `[cluster-egress-drain] sweep failed for machine=${item.machineId} engine=${item.engine}: `
                + `${error instanceof Error ? error.message : String(error)}`,
            );
        }
    }

    return { evaluated: nodes.length, triggered: due.length, drained: totalDrained, deferredBusy: totalDeferred };
}

export function startClusterEgressAutoDrainScheduler(
    opts: { intervalMs?: number } = {},
): () => void {
    const tracker = new ClusterEgressHealthTracker();
    const intervalMs = opts.intervalMs ?? EGRESS_AUTO_DRAIN_POLL_MS;
    let running = false;
    let stopped = false;

    const tick = async () => {
        if (running || stopped) return;
        running = true;
        try {
            await runClusterEgressAutoDrainSweep(tracker);
        } catch (error) {
            log(`[cluster-egress-drain] tick error: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
            running = false;
        }
    };

    const timer = setInterval(() => {
        void tick();
    }, intervalMs);
    timer.unref?.();

    return () => {
        stopped = true;
        clearInterval(timer);
        tracker.clear();
    };
}
