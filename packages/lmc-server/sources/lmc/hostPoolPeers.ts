import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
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
