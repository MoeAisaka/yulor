import { createHash, randomUUID } from 'node:crypto';
import {
    existsSync,
    lstatSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    renameSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs';
import os from 'node:os';
import { join, resolve } from 'node:path';
import type { CliAccountsMetadata } from 'lmc-wire';
import type { DaemonClusterPools } from '@/api/types';
import { QUOTA_ENGINES, type EngineConcurrency, type QuotaEngine } from './engineConcurrency';

/** Sibling daemon records older than this are ignored so crashed daemons cannot pin counts. */
export const HOST_CONCURRENCY_TTL_MS = 90_000;
/** Heartbeat write cadence keeping live daemons well inside HOST_CONCURRENCY_TTL_MS. */
export const HOST_CONCURRENCY_HEARTBEAT_MS = 20_000;
/** Minimum spacing between daemonState.clusterPools socket updates when counts change. */
export const CLUSTER_POOLS_DEBOUNCE_MS = 2_000;
/** Orphaned dead-PID record files older than this are pruned lazily on read. */
const ORPHAN_PRUNE_AGE_MS = 5 * 60_000;
const MAX_PEER_FILES = 32;
const MAX_RECORD_BYTES = 8 * 1024;
const MAX_COUNT = 1_000;

export interface HostConcurrencyRecord {
    schemaVersion: 1;
    daemonPid: number;
    /** SHA-256 prefix of normalized Yulor center origin; only distinct centers aggregate. */
    serverHash: string;
    updatedAt: number;
    totalLive: number;
    counts: EngineConcurrency;
}

export interface AggregatedHostConcurrency {
    engines: EngineConcurrency;
    otherCentersTotalLive: number;
    peerCount: number;
}

function clampCount(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
    return Math.min(MAX_COUNT, Math.floor(value));
}

function cloneCounts(counts: EngineConcurrency): EngineConcurrency {
    return {
        claude: { busy: clampCount(counts.claude.busy), live: clampCount(counts.claude.live) },
        codex: { busy: clampCount(counts.codex.busy), live: clampCount(counts.codex.live) },
        agy: { busy: clampCount(counts.agy.busy), live: clampCount(counts.agy.live) },
    };
}

export function resolveHostConcurrencyDir(overrideDir?: string): string {
    const raw = overrideDir ?? process.env.LMC_HOST_CONCURRENCY_DIR?.trim();
    if (raw) return resolve(raw);
    return join(os.homedir(), '.lmc', 'host-concurrency');
}

export function daemonInstanceFileName(lmcHomeDir: string): string {
    const hash = createHash('sha256').update(resolve(lmcHomeDir)).digest('hex').slice(0, 16);
    return `${hash}.json`;
}

export function normalizeServerHash(serverUrl: string): string {
    const trimmed = serverUrl.trim();
    let canonical = trimmed.replace(/\/+$/, '').toLowerCase();
    try {
        canonical = new URL(trimmed).origin.toLowerCase();
    } catch {
        // Non-URL test values fall back to normalized lowercase string.
    }
    return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

export function defaultIsPidAlive(pid: number): boolean {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        const code = (error as NodeJS.ErrnoException | null)?.code;
        return code === 'EPERM';
    }
}

function parsePeerRecord(raw: unknown): HostConcurrencyRecord | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    if (obj.schemaVersion !== 1) return null;
    if (typeof obj.daemonPid !== 'number' || !Number.isInteger(obj.daemonPid) || obj.daemonPid <= 0) return null;
    if (typeof obj.serverHash !== 'string' || !/^[a-f0-9]{16}$/.test(obj.serverHash)) return null;
    if (typeof obj.updatedAt !== 'number' || !Number.isFinite(obj.updatedAt) || obj.updatedAt <= 0) return null;
    const rawCounts = obj.counts;
    if (!rawCounts || typeof rawCounts !== 'object' || Array.isArray(rawCounts)) return null;
    const countsObj = rawCounts as Record<string, unknown>;
    const counts: EngineConcurrency = {
        claude: { busy: 0, live: 0 },
        codex: { busy: 0, live: 0 },
        agy: { busy: 0, live: 0 },
    };
    for (const eng of QUOTA_ENGINES) {
        const entry = countsObj[eng];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
        const rec = entry as Record<string, unknown>;
        counts[eng] = {
            busy: clampCount(rec.busy),
            live: clampCount(rec.live),
        };
    }
    const engineSum = counts.claude.live + counts.codex.live + counts.agy.live;
    const totalLive = Math.max(clampCount(obj.totalLive), engineSum);
    return {
        schemaVersion: 1,
        daemonPid: obj.daemonPid,
        serverHash: obj.serverHash,
        updatedAt: obj.updatedAt,
        totalLive,
        counts,
    };
}

export function writeHostConcurrencyRecord(opts: {
    dir: string;
    fileName: string;
    record: HostConcurrencyRecord;
}): boolean {
    try {
        if (existsSync(opts.dir)) {
            const dirStat = lstatSync(opts.dir);
            if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return false;
        } else {
            mkdirSync(opts.dir, { recursive: true, mode: 0o700 });
        }
        const dest = join(opts.dir, opts.fileName);
        if (existsSync(dest)) {
            const st = lstatSync(dest);
            if (st.isSymbolicLink() || !st.isFile()) return false;
        }
        const payload = JSON.stringify(opts.record);
        const tmp = join(opts.dir, `.${opts.fileName}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`);
        try {
            writeFileSync(tmp, payload, { encoding: 'utf8', mode: 0o600 });
            try {
                renameSync(tmp, dest);
            } catch (renameErr) {
                const code = (renameErr as NodeJS.ErrnoException | null)?.code;
                // On Windows, replacing a file briefly opened by a sibling daemon can throw EPERM/EACCES.
                if (code === 'EPERM' || code === 'EACCES') {
                    writeFileSync(dest, payload, { encoding: 'utf8', mode: 0o600 });
                    try { unlinkSync(tmp); } catch { /* ignore */ }
                } else {
                    throw renameErr;
                }
            }
            return true;
        } finally {
            if (existsSync(tmp)) {
                try { unlinkSync(tmp); } catch { /* ignore */ }
            }
        }
    } catch {
        return false;
    }
}

export function readAggregatedHostConcurrency(opts: {
    dir: string;
    selfFileName: string;
    selfPid: number;
    selfServerHash: string;
    localCounts: EngineConcurrency;
    now?: number;
    isPidAlive?: (pid: number) => boolean;
}): AggregatedHostConcurrency {
    const engines = cloneCounts(opts.localCounts);
    const now = opts.now ?? Date.now();
    const isPidAlive = opts.isPidAlive ?? defaultIsPidAlive;
    let otherCentersTotalLive = 0;
    let peerCount = 0;

    let entries: string[];
    try {
        if (!existsSync(opts.dir)) return { engines, otherCentersTotalLive, peerCount };
        const dirStat = lstatSync(opts.dir);
        if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return { engines, otherCentersTotalLive, peerCount };
        entries = readdirSync(opts.dir)
            .filter(name => name.endsWith('.json') && !name.startsWith('.'))
            .sort()
            .slice(0, MAX_PEER_FILES);
    } catch {
        return { engines, otherCentersTotalLive, peerCount };
    }

    for (const name of entries) {
        if (name === opts.selfFileName) continue;
        const full = join(opts.dir, name);
        let rawText: string;
        try {
            const st = lstatSync(full);
            if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_RECORD_BYTES) continue;
            rawText = readFileSync(full, 'utf8');
        } catch {
            continue;
        }
        let parsed: HostConcurrencyRecord | null = null;
        try {
            parsed = parsePeerRecord(JSON.parse(rawText));
        } catch {
            continue;
        }
        if (!parsed) continue;
        if (parsed.daemonPid === opts.selfPid) continue;
        if (parsed.serverHash === opts.selfServerHash) continue;

        const age = now - parsed.updatedAt;
        const alive = isPidAlive(parsed.daemonPid);
        if (!alive) {
            if (age > ORPHAN_PRUNE_AGE_MS) {
                try { unlinkSync(full); } catch { /* ignore */ }
            }
            continue;
        }
        if (age > HOST_CONCURRENCY_TTL_MS || parsed.updatedAt > now + 60_000) continue;

        peerCount += 1;
        otherCentersTotalLive = Math.min(MAX_COUNT, otherCentersTotalLive + parsed.totalLive);
        for (const eng of QUOTA_ENGINES) {
            engines[eng].busy = Math.min(MAX_COUNT, engines[eng].busy + parsed.counts[eng].busy);
            engines[eng].live = Math.min(MAX_COUNT, engines[eng].live + parsed.counts[eng].live);
        }
    }

    return { engines, otherCentersTotalLive, peerCount };
}

export function buildDaemonClusterPools(
    engines: EngineConcurrency,
    slots: CliAccountsMetadata | undefined,
): DaemonClusterPools {
    const out: DaemonClusterPools = {};
    for (const eng of QUOTA_ENGINES) {
        const poolId = slots?.[eng]?.poolId;
        out[eng as QuotaEngine] = {
            ...(poolId ? { poolId } : {}),
            activeSessions: clampCount(engines[eng].live),
            busyRequests: clampCount(engines[eng].busy),
        };
    }
    return out;
}

export function createHostConcurrencyBridge(opts: {
    lmcHomeDir: string;
    serverUrl: string;
    readLocal: () => { counts: EngineConcurrency; totalLive: number };
    readSlots: () => CliAccountsMetadata | undefined;
    publishClusterPools?: (clusterPools: DaemonClusterPools) => Promise<unknown> | unknown;
    dir?: string;
    selfPid?: number;
    now?: () => number;
    isPidAlive?: (pid: number) => boolean;
    heartbeatMs?: number;
    publishDebounceMs?: number;
}) {
    const dir = resolveHostConcurrencyDir(opts.dir);
    const fileName = daemonInstanceFileName(opts.lmcHomeDir);
    const selfPid = opts.selfPid ?? process.pid;
    const serverHash = normalizeServerHash(opts.serverUrl);
    const now = opts.now ?? Date.now;
    const isPidAlive = opts.isPidAlive ?? defaultIsPidAlive;
    const heartbeatMs = opts.heartbeatMs ?? HOST_CONCURRENCY_HEARTBEAT_MS;
    const publishDebounceMs = opts.publishDebounceMs ?? CLUSTER_POOLS_DEBOUNCE_MS;

    let stopped = false;
    let lastPublishedJson = '';
    let lastWrittenSignature = '';
    let lastWrittenAt = 0;
    let cachedPeers: { at: number; engines: EngineConcurrency; otherCentersTotalLive: number; peerCount: number } | null = null;
    let publishTimer: NodeJS.Timeout | null = null;
    let publishInFlight = false;

    const writeSelf = (local: { counts: EngineConcurrency; totalLive: number }, force = false): void => {
        if (stopped) return;
        const ts = now();
        const normalizedCounts = cloneCounts(local.counts);
        const totalLive = clampCount(local.totalLive);
        const signature = JSON.stringify({ totalLive, counts: normalizedCounts });
        if (!force && signature === lastWrittenSignature && ts - lastWrittenAt < Math.min(heartbeatMs, 15_000)) {
            return;
        }
        const ok = writeHostConcurrencyRecord({
            dir,
            fileName,
            record: {
                schemaVersion: 1,
                daemonPid: selfPid,
                serverHash,
                updatedAt: ts,
                totalLive,
                counts: normalizedCounts,
            },
        });
        if (ok) {
            lastWrittenSignature = signature;
            lastWrittenAt = ts;
        }
    };

    const readPeersCached = (force = false): { engines: EngineConcurrency; otherCentersTotalLive: number; peerCount: number } => {
        const ts = now();
        if (!force && cachedPeers && ts - cachedPeers.at < 1_500 && ts >= cachedPeers.at) {
            return cachedPeers;
        }
        const zero: EngineConcurrency = {
            claude: { busy: 0, live: 0 },
            codex: { busy: 0, live: 0 },
            agy: { busy: 0, live: 0 },
        };
        const peers = readAggregatedHostConcurrency({
            dir,
            selfFileName: fileName,
            selfPid,
            selfServerHash: serverHash,
            localCounts: zero,
            now: ts,
            isPidAlive,
        });
        cachedPeers = { at: ts, engines: peers.engines, otherCentersTotalLive: peers.otherCentersTotalLive, peerCount: peers.peerCount };
        return cachedPeers;
    };

    const syncAndRead = (forcePeerRefresh = false): AggregatedHostConcurrency => {
        const local = opts.readLocal();
        writeSelf(local);
        const peers = readPeersCached(forcePeerRefresh);
        const engines = cloneCounts(local.counts);
        for (const eng of QUOTA_ENGINES) {
            engines[eng].busy = Math.min(MAX_COUNT, engines[eng].busy + peers.engines[eng].busy);
            engines[eng].live = Math.min(MAX_COUNT, engines[eng].live + peers.engines[eng].live);
        }
        return {
            engines,
            otherCentersTotalLive: peers.otherCentersTotalLive,
            peerCount: peers.peerCount,
        };
    };

    const flushPublish = (): void => {
        if (stopped || !opts.publishClusterPools || publishInFlight) return;
        const agg = syncAndRead(true);
        const pools = buildDaemonClusterPools(agg.engines, opts.readSlots());
        const serialized = JSON.stringify(pools);
        if (serialized === lastPublishedJson) return;
        publishInFlight = true;
        Promise.resolve(opts.publishClusterPools(pools))
            .then(() => {
                lastPublishedJson = serialized;
            })
            .catch(() => {
                // Retry on next change or heartbeat.
            })
            .finally(() => {
                publishInFlight = false;
            });
    };

    const schedulePublish = (): void => {
        if (stopped || !opts.publishClusterPools || publishTimer) return;
        publishTimer = setTimeout(() => {
            publishTimer = null;
            flushPublish();
        }, publishDebounceMs);
        publishTimer.unref?.();
    };

    const notifyChanged = (): void => {
        if (stopped) return;
        try {
            writeSelf(opts.readLocal());
        } catch {
            // Best-effort local sync.
        }
        schedulePublish();
    };

    const readOtherCentersTotalLive = (): number => {
        try {
            return syncAndRead().otherCentersTotalLive;
        } catch {
            return 0;
        }
    };

    // Initial write & publish so sibling daemons and the center see this host immediately.
    notifyChanged();
    const heartbeat = setInterval(() => {
        if (stopped) return;
        try {
            if (opts.publishClusterPools) {
                writeSelf(opts.readLocal(), true);
                flushPublish();
            } else {
                writeSelf(opts.readLocal(), true);
            }
        } catch {
            // Keep heartbeat resilient.
        }
    }, heartbeatMs);
    heartbeat.unref?.();

    const stop = (): void => {
        if (stopped) return;
        stopped = true;
        clearInterval(heartbeat);
        if (publishTimer) {
            clearTimeout(publishTimer);
            publishTimer = null;
        }
        try {
            const selfPath = join(dir, fileName);
            if (existsSync(selfPath) && !lstatSync(selfPath).isSymbolicLink()) {
                unlinkSync(selfPath);
            }
        } catch {
            // Best-effort cleanup on shutdown.
        }
    };

    return {
        syncAndRead,
        readOtherCentersTotalLive,
        notifyChanged,
        stop,
    };
}
