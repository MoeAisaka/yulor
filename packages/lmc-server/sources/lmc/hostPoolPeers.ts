import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
    AccountQuotaExternalHostConcurrencyListSchema,
    HostConcurrencyKeySchema,
    type AccountQuotaExternalHostConcurrency,
    type AccountQuotaMachineConcurrency,
} from 'lmc-wire';
import { db } from '@/storage/db';
import { lmcAuth } from './auth';
import { HEARTBEAT_FRESH_MS } from './access/clusterScheduler';
import { decryptResourceJson } from './access/resourceCrypto';

const ENGINES = ['claude', 'codex', 'agy'] as const;
const SAFE_POOL_ID_RE = /^[a-zA-Z0-9._-]{1,48}$/;
const MAX_COUNT = 1_000;
const MAX_PEERS = 32;

function rec(v: unknown): Record<string, unknown> | null {
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
}

function clampInt(v: unknown): number | null {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) return null;
    return Math.min(MAX_COUNT, v);
}

/** Deterministic non-secret 16-hex physical host fingerprint shared across CLI & server. */
export function computeHostKey(platform: string, hostname: string): string {
    const p = platform.trim().toLowerCase();
    const h = hostname.trim().toLowerCase();
    return createHash('sha256').update(`${p}:${h}`).digest('hex').slice(0, 16);
}

/**
 * Extracts a machine's hostKey and strictly center-local per-engine counts for
 * cross-center pool sharing. Never falls back to already-aggregated `activeSessions`
 * so sibling centers can never form an echo/amplification loop.
 */
export function extractMachineLocalPoolPeer(opts: {
    metadata: unknown;
    daemonState: unknown;
}): { hostKey: string | null; peer: AccountQuotaExternalHostConcurrency | null } {
    const meta = rec(opts.metadata);
    const state = rec(opts.daemonState);
    const cluster = rec(state?.clusterPools);
    const cliAccounts = rec(meta?.cliAccounts);

    let hostKey: string | null = null;
    if (typeof cluster?.hostKey === 'string' && HostConcurrencyKeySchema.safeParse(cluster.hostKey).success) {
        hostKey = cluster.hostKey;
    } else if (typeof meta?.platform === 'string' && meta.platform.trim() && typeof meta?.host === 'string' && meta.host.trim()) {
        hostKey = computeHostKey(meta.platform, meta.host);
    }
    if (!hostKey) return { hostKey: null, peer: null };

    const counts: AccountQuotaMachineConcurrency[] = [];
    for (const engine of ENGINES) {
        const entry = rec(cluster?.[engine]);
        const slot = rec(cliAccounts?.[engine]);
        const localLive = clampInt(entry?.localActiveSessions);
        if (localLive === null) continue;
        const localBusy = clampInt(entry?.localBusyRequests) ?? 0;
        const rawPool = entry?.poolId ?? slot?.poolId;
        if (typeof rawPool !== 'string' || !SAFE_POOL_ID_RE.test(rawPool.trim())) continue;
        counts.push({
            engine,
            poolId: rawPool.trim(),
            busy: localBusy,
            live: localLive,
        });
    }
    return {
        hostKey,
        peer: counts.length > 0 ? { hostKey, counts } : null,
    };
}

export interface HostPoolPeersResponse {
    presentHostKeys: string[];
    peers: AccountQuotaExternalHostConcurrency[];
}

export function mergeLocalPeersByHostKey(
    extracted: readonly { hostKey: string | null; peer: AccountQuotaExternalHostConcurrency | null }[],
): HostPoolPeersResponse {
    const present = new Set<string>();
    const byHost = new Map<string, Map<string, AccountQuotaMachineConcurrency>>();

    for (const item of extracted) {
        if (item.hostKey) present.add(item.hostKey);
        if (!item.peer) continue;
        let engineMap = byHost.get(item.peer.hostKey);
        if (!engineMap) {
            if (byHost.size >= MAX_PEERS) continue;
            engineMap = new Map();
            byHost.set(item.peer.hostKey, engineMap);
        }
        for (const c of item.peer.counts) {
            const existing = engineMap.get(c.engine);
            if (!existing) {
                engineMap.set(c.engine, { ...c });
            } else if (existing.poolId === c.poolId) {
                existing.busy = Math.min(MAX_COUNT, existing.busy + c.busy);
                existing.live = Math.min(MAX_COUNT, existing.live + c.live);
            }
        }
    }

    const peers: AccountQuotaExternalHostConcurrency[] = [];
    for (const [hostKey, engineMap] of byHost.entries()) {
        const counts = Array.from(engineMap.values());
        if (counts.length > 0) peers.push({ hostKey, counts });
    }
    return {
        presentHostKeys: Array.from(present).sort().slice(0, 64),
        peers: peers.sort((a, b) => a.hostKey.localeCompare(b.hostKey)),
    };
}

export interface FleetLiveConcurrencySummary {
    running: number;
    activeSessions: number;
}

/**
 * Aggregates cross-center fleet-wide live sessions and in-flight requests from
 * online machines' `daemonState.clusterPools` (plus bridged `externalHosts`),
 * deduplicated by physical `hostKey` so dual-homed hosts and sibling-center
 * bridge peers are never double-counted.
 */
export function aggregateFleetLiveConcurrency(
    machines: ReadonlyArray<{ id?: string; metadata: unknown; daemonState: unknown }>,
): FleetLiveConcurrencySummary {
    const directByHostKey = new Map<string, { live: number; busy: number }>();
    const allExternal: AccountQuotaExternalHostConcurrency[] = [];

    for (let i = 0; i < machines.length; i++) {
        const row = machines[i];
        const meta = rec(row.metadata);
        const state = rec(row.daemonState);
        const cluster = rec(state?.clusterPools);
        if (!cluster) continue;

        let hostKey: string | null = null;
        if (typeof cluster.hostKey === 'string' && HostConcurrencyKeySchema.safeParse(cluster.hostKey).success) {
            hostKey = cluster.hostKey;
        } else if (typeof meta?.platform === 'string' && meta.platform.trim() && typeof meta?.host === 'string' && meta.host.trim()) {
            hostKey = computeHostKey(meta.platform, meta.host);
        }
        const dedupeKey = hostKey ?? `machine:${row.id ?? i}`;

        let engineLiveSum = 0;
        let engineBusySum = 0;
        for (const engine of ENGINES) {
            const entry = rec(cluster[engine]);
            if (!entry) continue;
            engineLiveSum += clampInt(entry.activeSessions) ?? 0;
            engineBusySum += clampInt(entry.busyRequests) ?? 0;
        }
        const hostActiveTotal = clampInt(cluster.hostActiveTotal) ?? 0;
        const live = Math.min(10_000, Math.max(hostActiveTotal, engineLiveSum));
        const busy = Math.min(10_000, engineBusySum);

        const prev = directByHostKey.get(dedupeKey);
        if (!prev) {
            directByHostKey.set(dedupeKey, { live, busy });
        } else {
            prev.live = Math.max(prev.live, live);
            prev.busy = Math.max(prev.busy, busy);
        }

        const parsedExt = AccountQuotaExternalHostConcurrencyListSchema.safeParse(cluster.externalHosts);
        if (parsedExt.success && parsedExt.data.length > 0) {
            allExternal.push(...parsedExt.data);
        }
    }

    const externalByHostKey = new Map<string, { live: number; busy: number }>();
    for (const ext of allExternal) {
        if (directByHostKey.has(ext.hostKey)) continue;
        const perEngine = new Map<string, { live: number; busy: number }>();
        for (const c of ext.counts) {
            const prev = perEngine.get(c.engine);
            if (!prev) {
                perEngine.set(c.engine, { live: c.live, busy: c.busy });
            } else {
                prev.live = Math.max(prev.live, c.live);
                prev.busy = Math.max(prev.busy, c.busy);
            }
        }
        let extLive = 0;
        let extBusy = 0;
        for (const v of perEngine.values()) {
            extLive += v.live;
            extBusy += v.busy;
        }
        const existing = externalByHostKey.get(ext.hostKey);
        if (!existing) {
            externalByHostKey.set(ext.hostKey, { live: extLive, busy: extBusy });
        } else {
            existing.live = Math.max(existing.live, extLive);
            existing.busy = Math.max(existing.busy, extBusy);
        }
    }

    let running = 0;
    let activeSessions = 0;
    for (const v of directByHostKey.values()) {
        running += v.busy;
        activeSessions += v.live;
    }
    for (const v of externalByHostKey.values()) {
        running += v.busy;
        activeSessions += v.live;
    }
    return {
        running: Math.min(10_000, running),
        activeSessions: Math.min(10_000, activeSessions),
    };
}

/**
 * Loads cross-center fleet-wide live concurrency across all online active
 * machines visible to this center (used only by admin/co-admin team overview).
 */
export async function loadFleetLiveConcurrency(now = Date.now()): Promise<FleetLiveConcurrencySummary> {
    const machineModel = (db as unknown as { machine?: { findMany?: typeof db.machine.findMany } }).machine;
    if (!machineModel || typeof machineModel.findMany !== 'function') {
        return { running: 0, activeSessions: 0 };
    }
    const rows = await machineModel.findMany({
        where: {
            active: true,
            lastActiveAt: { gte: new Date(now - HEARTBEAT_FRESH_MS) },
            dataEncryptionKey: { not: null },
        },
        select: {
            id: true,
            accountId: true,
            metadata: true,
            daemonState: true,
            dataEncryptionKey: true,
        },
        orderBy: { id: 'asc' },
        take: 64,
    });
    if (!Array.isArray(rows) || rows.length === 0) {
        return { running: 0, activeSessions: 0 };
    }
    const decoded: Array<{ id: string; metadata: unknown; daemonState: unknown }> = [];
    for (const row of rows) {
        if (!row.dataEncryptionKey) continue;
        try {
            const pair = await db.$transaction((tx) =>
                lmcAuth.withResourceKey(
                    tx,
                    { accountId: row.accountId, ownerKey: row.dataEncryptionKey!, keyMode: 'sealed' },
                    (key) => ({
                        id: row.id,
                        metadata: decryptResourceJson(key, row.metadata),
                        daemonState: row.daemonState ? decryptResourceJson(key, row.daemonState) : null,
                    }),
                ),
            );
            decoded.push(pair);
        } catch {
            // Skip unreadable machine rows cleanly.
        }
    }
    return aggregateFleetLiveConcurrency(decoded);
}

const bearer = (req: FastifyRequest) => req.headers.authorization?.replace(/^Bearer /, '').trim() || '';

export function registerHostPoolPeersRoute(
    app: FastifyInstance<any, any, any, any>,
    deps?: {
        verifyToken?: (token: string) => Promise<{ userId: string; kind: string } | null>;
        loadAccountMachines?: (accountId: string) => Promise<Array<{ metadata: unknown; daemonState: unknown }>>;
    },
) {
    const verifyToken = deps?.verifyToken ?? ((token: string) => lmcAuth.verifyToken(token));
    const loadAccountMachines = deps?.loadAccountMachines ?? (async (accountId: string) => {
        const rows = await db.machine.findMany({
            where: {
                accountId,
                active: true,
                lastActiveAt: { gte: new Date(Date.now() - HEARTBEAT_FRESH_MS) },
                dataEncryptionKey: { not: null },
            },
            select: {
                id: true,
                accountId: true,
                metadata: true,
                daemonState: true,
                dataEncryptionKey: true,
            },
            orderBy: { id: 'asc' },
            take: 32,
        });
        const decoded: Array<{ metadata: unknown; daemonState: unknown }> = [];
        for (const row of rows) {
            if (!row.dataEncryptionKey) continue;
            try {
                const pair = await db.$transaction((tx) =>
                    lmcAuth.withResourceKey(
                        tx,
                        { accountId: row.accountId, ownerKey: row.dataEncryptionKey!, keyMode: 'sealed' },
                        (key) => ({
                            metadata: decryptResourceJson(key, row.metadata),
                            daemonState: row.daemonState ? decryptResourceJson(key, row.daemonState) : null,
                        }),
                    ),
                );
                decoded.push(pair);
            } catch {
                // Skip unreadable machine rows cleanly.
            }
        }
        return decoded;
    });

    app.get('/v1/lmc/host-pool-peers', async (req, reply) => {
        reply.header('Cache-Control', 'no-store');
        const user = await verifyToken(bearer(req));
        if (!user || user.kind !== 'device') {
            return reply.code(401).send({ error: '设备授权已失效' });
        }
        const machines = await loadAccountMachines(user.userId);
        return mergeLocalPeersByHostKey(machines.map((m) => extractMachineLocalPoolPeer(m)));
    });
}
