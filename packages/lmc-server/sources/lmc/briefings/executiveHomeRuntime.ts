/**
 * Live runtime hydration and core-resource health watchdog for the Executive Home.
 *
 * Pure MIT: consumes admin-configured `ExecutiveHomeConfig` from `briefingStore`,
 * merges live connected Yulor agent hardware telemetry + SSRF-safe bounded HTTP probes
 * for configured nodes, records hourly time-bucketed 24h stability slots, and alerts the
 * configured maintainer via DingTalk DM + Message Box (singleflight + cooldown) whenever
 * any configured core resource is missing, archived, empty-URL, or unreachable.
 */

import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { dirname, join } from 'node:path';
import {
    executePinnedHttpRequest,
    expandIpv6Words,
    parseIpv4Octets,
    type PinnedProbeHttpRequest,
    type PinnedProbeHttpResponse,
} from '../marketplace/probe';
import type {
    ClientExecutiveHomeConfig,
    ClientExecutiveInfraServer,
    ExecutiveHomeConfig,
    ExecutiveTopologySummary,
} from './store';
import type { CoreResourceHealthEntry } from '../resourceHub/nativeStore';

export type StabilitySlot = 'ok' | 'warn' | 'down' | 'unknown';

export interface LiveMachineTelemetrySample {
    machineId: string;
    active: boolean;
    cpuPercent: number | null;
    ramPercent: number | null;
    diskPercent: number | null;
    checkedAt: number;
}

export interface CoreResourceAlertIssue {
    id: string;
    status: 'missing' | 'archived' | 'empty_url' | 'unreachable';
    name?: string;
    url?: string;
    detail?: string;
}

export interface CoreResourceCheckReport {
    checkedCount: number;
    issues: CoreResourceAlertIssue[];
    alertSent: boolean;
    skippedReason?: string;
}

export interface LiveGatewayHealthSample {
    cpuPercent: number | null;
    ramPercent: number | null;
    ok?: boolean;
    checkedAt?: number;
}

export interface LiveNodeThroughputSample {
    activeConcurrency?: number;
    activeSessions?: number;
    maxConcurrency?: number | null;
    traffic1hBytes?: number;
    traffic24hBytes?: number;
}

export interface PushedInfraServerTelemetryInput {
    serverId: string;
    cpuPercent?: number | null;
    ramPercent?: number | null;
    diskPercent?: number | null;
    status?: 'online' | 'degraded' | 'offline';
    checkedAt?: number;
}

interface StoredPushedInfraTelemetry {
    cpuPercent: number | null;
    ramPercent: number | null;
    diskPercent: number | null;
    status?: 'online' | 'degraded' | 'offline';
    checkedAt: number;
}

const PUSHED_TELEMETRY_MAX_AGE_MS = 15 * 60_000;
const PUSHED_TELEMETRY_MAX_SERVERS = 64;
const SAFE_SERVER_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
let pushedTelemetryCache: Map<string, StoredPushedInfraTelemetry> | null = null;
let pushedTelemetryDataDir: string | null = null;

function pushedTelemetryPath(): string {
    const dataDir = process.env.DATA_DIR || './data';
    return join(dataDir, 'lmc-briefings-infra-telemetry.json');
}

function ensurePushedTelemetryLoaded(): Map<string, StoredPushedInfraTelemetry> {
    const currentDir = process.env.DATA_DIR || './data';
    if (pushedTelemetryCache && pushedTelemetryDataDir === currentDir) {
        return pushedTelemetryCache;
    }
    pushedTelemetryDataDir = currentDir;
    const map = new Map<string, StoredPushedInfraTelemetry>();
    const filePath = pushedTelemetryPath();
    try {
        if (existsSync(filePath)) {
            const raw = JSON.parse(readFileSync(filePath, 'utf8'));
            const servers = raw && typeof raw === 'object' && raw.servers && typeof raw.servers === 'object' ? raw.servers : {};
            for (const [id, entry] of Object.entries(servers as Record<string, any>)) {
                if (!SAFE_SERVER_ID_RE.test(id) || !entry || typeof entry !== 'object') continue;
                const checkedAt = typeof entry.checkedAt === 'number' && Number.isFinite(entry.checkedAt) ? Math.floor(entry.checkedAt) : 0;
                if (checkedAt <= 0) continue;
                map.set(id, {
                    cpuPercent: clampPct(entry.cpuPercent),
                    ramPercent: clampPct(entry.ramPercent),
                    diskPercent: clampPct(entry.diskPercent),
                    ...(entry.status === 'online' || entry.status === 'degraded' || entry.status === 'offline' ? { status: entry.status } : {}),
                    checkedAt,
                });
                if (map.size >= PUSHED_TELEMETRY_MAX_SERVERS) break;
            }
        }
    } catch {
        // Corrupted telemetry cache starts fresh cleanly.
    }
    pushedTelemetryCache = map;
    return map;
}

function persistPushedTelemetry(map: Map<string, StoredPushedInfraTelemetry>): void {
    const filePath = pushedTelemetryPath();
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const servers: Record<string, StoredPushedInfraTelemetry> = {};
    for (const [id, val] of map.entries()) servers[id] = val;
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify({ schemaVersion: 1, updatedAt: Date.now(), servers }), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, filePath);
    } catch {
        try { unlinkSync(tmp); } catch {}
    }
}

export function recordPushedInfraTelemetry(
    samples: readonly PushedInfraServerTelemetryInput[],
    nowMs = Date.now(),
): { updated: number; updatedAt: number } {
    const map = ensurePushedTelemetryLoaded();
    let pruned = false;
    for (const [existingId, existingEntry] of map.entries()) {
        if (existingEntry.checkedAt > nowMs + 60_000 || nowMs - existingEntry.checkedAt > PUSHED_TELEMETRY_MAX_AGE_MS) {
            map.delete(existingId);
            pruned = true;
        }
    }
    let updated = 0;
    for (const s of samples.slice(0, PUSHED_TELEMETRY_MAX_SERVERS)) {
        const id = typeof s?.serverId === 'string' ? s.serverId.trim() : '';
        if (!SAFE_SERVER_ID_RE.test(id)) continue;
        const rawTs = typeof s.checkedAt === 'number' && Number.isFinite(s.checkedAt) ? Math.floor(s.checkedAt) : nowMs;
        const checkedAt = Math.min(nowMs + 60_000, Math.max(0, rawTs));
        if (nowMs - checkedAt > PUSHED_TELEMETRY_MAX_AGE_MS) continue;
        const existing = map.get(id);
        if (existing && checkedAt < existing.checkedAt) continue;
        if (!existing && map.size >= PUSHED_TELEMETRY_MAX_SERVERS) continue;
        map.set(id, {
            cpuPercent: clampPct(s.cpuPercent),
            ramPercent: clampPct(s.ramPercent),
            diskPercent: clampPct(s.diskPercent),
            ...(s.status === 'online' || s.status === 'degraded' || s.status === 'offline' ? { status: s.status } : {}),
            checkedAt,
        });
        updated += 1;
    }
    if (updated > 0 || pruned) {
        persistPushedTelemetry(map);
    }
    return { updated, updatedAt: nowMs };
}

export function getFreshPushedInfraTelemetry(
    serverId: string,
    nowMs = Date.now(),
    maxAgeMs = PUSHED_TELEMETRY_MAX_AGE_MS,
): StoredPushedInfraTelemetry | null {
    const map = ensurePushedTelemetryLoaded();
    const entry = map.get(serverId);
    if (!entry) return null;
    if (entry.checkedAt > nowMs + 60_000 || nowMs - entry.checkedAt > maxAgeMs) return null;
    return entry;
}

export function resetPushedInfraTelemetryForTests(): void {
    pushedTelemetryCache = null;
    pushedTelemetryDataDir = null;
}

export interface HydrateExecutiveHomeOptions {
    gatewayHealth?: LiveGatewayHealthSample | null;
    nodeMetricsByMachineId?: Readonly<Record<string, LiveNodeThroughputSample>>;
}

export interface ExecutiveStabilitySamplerHandle {
    tick: () => Promise<void>;
    stop: () => Promise<void>;
}

const HTTP_PROBE_TTL_MS = 3 * 60 * 1000;
const HTTP_PROBE_FAIL_TTL_MS = 15 * 1000;
const HTTP_PROBE_TIMEOUT_MS = 4_000;
const CORE_LINK_CHECK_TTL_MS = 15 * 60 * 1000;
const CORE_LINK_TIMEOUT_MS = 4_000;
const MAINTAINER_ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const STABILITY_SLOTS = 24;
const STABILITY_MAX_SERVERS = 64;
const STABILITY_FLUSH_DEBOUNCE_MS = 5_000;
const DEFAULT_SAMPLER_INTERVAL_MS = 10 * 60 * 1000;
const INITIAL_SAMPLER_DELAY_MS = 15_000;
const HOUR_MS = 60 * 60 * 1000;
const MAX_REDIRECT_HOPS = 3;

interface ProbeCacheEntry {
    ok: boolean;
    checkedAt: number;
    detail?: string;
}

interface HourlyStabilityEntry {
    /** Map of `Math.floor(timestampMs / HOUR_MS)` -> worst observed slot in that hour. */
    buckets: Map<number, StabilitySlot>;
}

interface StoredStabilityFile {
    schemaVersion: 1;
    updatedAt: number;
    servers: Record<string, Record<string, StabilitySlot>>;
}

const VALID_SLOTS = new Set<StabilitySlot>(['ok', 'warn', 'down', 'unknown']);
const serverProbeCache = new Map<string, ProbeCacheEntry>();
const serverStabilityByHour = new Map<string, HourlyStabilityEntry>();
const linkProbeCache = new Map<string, ProbeCacheEntry>();
let loadedStabilityPath: string | null = null;
let stabilityDirty = false;
let stabilityFlushTimer: ReturnType<typeof setTimeout> | null = null;
let lastAlertFingerprint = '';
let lastAlertAt = 0;
let coreCheckInFlight: Promise<CoreResourceCheckReport> | null = null;

function resolveStabilityStorePath(): string | null {
    const explicitDataDir = process.env.DATA_DIR?.trim() || process.env.LMC_DATA_DIR?.trim();
    const isTest = process.env.VITEST === 'true' || process.env.NODE_ENV === 'test';
    if (isTest && !explicitDataDir) return null;
    return join(explicitDataDir || './data', 'lmc-executive-stability.json');
}

function ensureStabilityStoreLoaded(): void {
    const targetPath = resolveStabilityStorePath();
    if (targetPath === loadedStabilityPath) return;
    if (stabilityFlushTimer) {
        clearTimeout(stabilityFlushTimer);
        stabilityFlushTimer = null;
    }
    serverStabilityByHour.clear();
    stabilityDirty = false;
    loadedStabilityPath = targetPath;
    if (!targetPath || !existsSync(targetPath)) return;
    try {
        const parsed = JSON.parse(readFileSync(targetPath, 'utf8')) as Partial<StoredStabilityFile>;
        if (!parsed || typeof parsed !== 'object' || !parsed.servers || typeof parsed.servers !== 'object') return;
        let count = 0;
        for (const [serverId, hoursObj] of Object.entries(parsed.servers)) {
            if (!serverId || !hoursObj || typeof hoursObj !== 'object') continue;
            const buckets = new Map<number, StabilitySlot>();
            for (const [hourStr, rawSlot] of Object.entries(hoursObj)) {
                const hourEpoch = Number(hourStr);
                if (!Number.isInteger(hourEpoch) || hourEpoch <= 0) continue;
                if (typeof rawSlot === 'string' && VALID_SLOTS.has(rawSlot as StabilitySlot)) {
                    buckets.set(hourEpoch, rawSlot as StabilitySlot);
                }
            }
            if (buckets.size > 0) {
                serverStabilityByHour.set(serverId, { buckets });
                count += 1;
                if (count >= STABILITY_MAX_SERVERS) break;
            }
        }
    } catch {
        // Corrupt or unreadable stability store degrades cleanly to empty in-memory buckets.
    }
}

export function flushExecutiveStabilityStore(nowMs = Date.now()): void {
    ensureStabilityStoreLoaded();
    if (stabilityFlushTimer) {
        clearTimeout(stabilityFlushTimer);
        stabilityFlushTimer = null;
    }
    const targetPath = loadedStabilityPath;
    if (!targetPath || !stabilityDirty) return;
    const currentHour = Math.floor(nowMs / HOUR_MS);
    const oldestKeep = currentHour - STABILITY_SLOTS + 1;
    const servers: Record<string, Record<string, StabilitySlot>> = {};
    let keptServers = 0;
    for (const [serverId, entry] of serverStabilityByHour) {
        const serialized: Record<string, StabilitySlot> = {};
        for (const [hourEpoch, slot] of entry.buckets) {
            if (hourEpoch < oldestKeep) {
                entry.buckets.delete(hourEpoch);
                continue;
            }
            serialized[String(hourEpoch)] = slot;
        }
        if (Object.keys(serialized).length === 0) {
            serverStabilityByHour.delete(serverId);
            continue;
        }
        servers[serverId] = serialized;
        keptServers += 1;
        if (keptServers >= STABILITY_MAX_SERVERS) break;
    }
    const payload: StoredStabilityFile = {
        schemaVersion: 1,
        updatedAt: nowMs,
        servers,
    };
    const tmp = `${targetPath}.${randomUUID()}.tmp`;
    try {
        mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 });
        writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, targetPath);
        stabilityDirty = false;
    } catch {
        // Best-effort persistence; retain dirty bit for retry.
    } finally {
        if (existsSync(tmp)) {
            try { unlinkSync(tmp); } catch { /* ignore */ }
        }
    }
}

function scheduleStabilityFlush(): void {
    stabilityDirty = true;
    if (!loadedStabilityPath || stabilityFlushTimer) return;
    stabilityFlushTimer = setTimeout(() => {
        stabilityFlushTimer = null;
        flushExecutiveStabilityStore();
    }, STABILITY_FLUSH_DEBOUNCE_MS);
    stabilityFlushTimer.unref?.();
}

export function resetExecutiveHomeRuntimeForTests(): void {
    if (stabilityFlushTimer) {
        clearTimeout(stabilityFlushTimer);
        stabilityFlushTimer = null;
    }
    serverProbeCache.clear();
    serverStabilityByHour.clear();
    linkProbeCache.clear();
    loadedStabilityPath = null;
    stabilityDirty = false;
    lastAlertFingerprint = '';
    lastAlertAt = 0;
    coreCheckInFlight = null;
}

function clampPct(value: number | null | undefined): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    return Math.max(0, Math.min(100, Math.round(value)));
}

const SLOT_SEVERITY: Record<StabilitySlot, number> = {
    unknown: 0,
    ok: 1,
    warn: 2,
    down: 3,
};

function recordHourlyStability(
    serverId: string,
    slot: StabilitySlot,
    nowMs: number,
    seed?: readonly StabilitySlot[],
): StabilitySlot[] {
    ensureStabilityStoreLoaded();
    const currentHour = Math.floor(nowMs / HOUR_MS);
    let entry = serverStabilityByHour.get(serverId);
    let changed = false;
    if (!entry) {
        entry = { buckets: new Map() };
        if (seed && seed.length > 0) {
            const slice = seed.slice(-STABILITY_SLOTS);
            const startHour = currentHour - slice.length + 1;
            for (let i = 0; i < slice.length; i += 1) {
                entry.buckets.set(startHour + i, slice[i]);
            }
            changed = true;
        }
        serverStabilityByHour.set(serverId, entry);
    }
    const prev = entry.buckets.get(currentHour);
    // Within the same hour, retain the most severe status so an outage is never washed out by subsequent page loads.
    if (!prev || SLOT_SEVERITY[slot] >= SLOT_SEVERITY[prev]) {
        if (prev !== slot) {
            entry.buckets.set(currentHour, slot);
            changed = true;
        }
    }
    // Prune buckets older than 24h window.
    const oldestKeep = currentHour - STABILITY_SLOTS + 1;
    for (const key of entry.buckets.keys()) {
        if (key < oldestKeep) {
            entry.buckets.delete(key);
            changed = true;
        }
    }
    if (changed) {
        scheduleStabilityFlush();
    }
    const out: StabilitySlot[] = [];
    for (let h = oldestKeep; h <= currentHour; h += 1) {
        out.push(entry.buckets.get(h) ?? 'unknown');
    }
    return out;
}

const BLOCKED_PROBE_HOSTNAMES = new Set([
    'localhost',
    'metadata.google.internal',
    'metadata.goog',
    'metadata.azure.internal',
]);

function isBlockedIpv4Octets(octets: [number, number, number, number]): boolean {
    const [a, b, c, d] = octets;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 127) return true; // loopback 127.0.0.0/8
    if (a === 169 && b === 254) return true; // link-local / cloud IMDS 169.254.0.0/16
    if (a === 100 && b === 100 && c === 100 && d === 200) return true; // Alibaba Cloud IMDS
    if (a === 192 && b === 0 && c === 0) return true; // IETF protocol assignments
    if (a >= 224) return true; // multicast / reserved
    return false;
}

/**
 * Checks whether an IP address is loopback, link-local / cloud metadata, unspecified, or multicast
 * across canonical IPv4 and fully expanded IPv6 forms (including IPv4-mapped, IPv4-compatible,
 * SIIT, NAT64, 6to4, Teredo, and non-canonical zero-padded spellings).
 * Standard RFC1918 intranet addresses (10/8, 172.16/12, 192.168/16) and Tailscale overlay IPs
 * (except Alibaba Cloud IMDS 100.100.100.200) remain allowed for company internal portals.
 */
export function isBlockedProbeIp(rawIp: string): boolean {
    const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (!ip) return true;
    const v4 = parseIpv4Octets(ip);
    if (v4) {
        return isBlockedIpv4Octets(v4);
    }
    const words = expandIpv6Words(ip);
    if (!words) return true;

    const allZero = words.every((w) => w === 0);
    if (allZero) return true; // ::
    const firstFiveZero = words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0;
    const firstSixZero = firstFiveZero && words[5] === 0;
    // ::1 loopback (any compressed or expanded spelling)
    if (firstSixZero && words[6] === 0 && words[7] === 1) return true;
    // IPv4-mapped ::ffff:a.b.c.d (e.g. 0:0:0:0:0:ffff:7f00:1)
    if (firstFiveZero && words[5] === 0xffff) {
        return isBlockedIpv4Octets([
            (words[6] >> 8) & 0xff,
            words[6] & 0xff,
            (words[7] >> 8) & 0xff,
            words[7] & 0xff,
        ]);
    }
    // IPv4-translated SIIT ::ffff:0:a.b.c.d
    if (words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0xffff && words[5] === 0) {
        return isBlockedIpv4Octets([
            (words[6] >> 8) & 0xff,
            words[6] & 0xff,
            (words[7] >> 8) & 0xff,
            words[7] & 0xff,
        ]);
    }
    // Deprecated IPv4-compatible ::a.b.c.d
    if (firstSixZero && (words[6] !== 0 || words[7] > 1)) {
        return isBlockedIpv4Octets([
            (words[6] >> 8) & 0xff,
            words[6] & 0xff,
            (words[7] >> 8) & 0xff,
            words[7] & 0xff,
        ]);
    }
    // NAT64 64:ff9b::/96 and 64:ff9b:1::/48 -> always block embedded targets
    if (words[0] === 0x0064 && words[1] === 0xff9b) return true;
    // 6to4 2002::/16 (embeds IPv4 in words[1..2])
    if (words[0] === 0x2002) {
        return isBlockedIpv4Octets([
            (words[1] >> 8) & 0xff,
            words[1] & 0xff,
            (words[2] >> 8) & 0xff,
            words[2] & 0xff,
        ]);
    }
    // Teredo 2001:0000::/32
    if (words[0] === 0x2001 && words[1] === 0x0000) return true;
    // AWS IPv6 IMDS fd00:ec2::254 (any compressed or expanded spelling)
    if (
        words[0] === 0xfd00
        && words[1] === 0x0ec2
        && words[2] === 0
        && words[3] === 0
        && words[4] === 0
        && words[5] === 0
        && words[6] === 0
        && words[7] === 0x0254
    ) {
        return true;
    }
    // Link-local fe80::/10
    if ((words[0] & 0xffc0) === 0xfe80) return true;
    // Multicast ff00::/8
    if ((words[0] & 0xff00) === 0xff00) return true;
    // Allow global unicast (2000::/3) and corporate ULA (fc00::/7, except AWS IMDS above)
    if ((words[0] & 0xe000) === 0x2000 || (words[0] & 0xfe00) === 0xfc00) return false;
    return true;
}

async function resolveHostWithTimeout(
    resolveHost: (hostname: string) => Promise<Array<{ address: string }>>,
    hostname: string,
    timeoutMs?: number,
): Promise<Array<{ address: string }>> {
    if (timeoutMs === undefined) {
        return resolveHost(hostname);
    }
    const clamped = Math.max(1, timeoutMs);
    return await new Promise<Array<{ address: string }>>((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            const err = new Error('DNS lookup timed out');
            err.name = 'AbortError';
            reject(err);
        }, clamped);
        resolveHost(hostname).then(
            (records) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(records);
            },
            (err) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(err);
            },
        );
    });
}

export async function validateSafeProbeUrl(
    rawUrl: string,
    resolveHost: (hostname: string) => Promise<Array<{ address: string }>> = (h) => lookup(h, { all: true }),
    timeoutMs?: number,
): Promise<
    | { ok: true; url: URL; pinnedAddress: string; pinnedFamily: 4 | 6; pinnedTargets: Array<{ address: string; family: 4 | 6 }> }
    | { ok: false; reason: string; timedOut?: boolean }
> {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        return { ok: false, reason: '链接格式无效' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { ok: false, reason: '仅支持 http/https 协议' };
    }
    if (parsed.username || parsed.password) {
        return { ok: false, reason: '禁止在探测链接中携带凭据' };
    }
    const host = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (
        !host
        || BLOCKED_PROBE_HOSTNAMES.has(host)
        || host.endsWith('.localhost')
        || host.endsWith('.localdomain')
    ) {
        return { ok: false, reason: '禁止探测本机回环或受限主机名' };
    }
    const ipVersion = isIP(host);
    if (ipVersion === 4 || ipVersion === 6) {
        if (isBlockedProbeIp(host)) {
            return { ok: false, reason: '目标地址属于受限网段（回环/链路本地）' };
        }
        return {
            ok: true,
            url: parsed,
            pinnedAddress: host,
            pinnedFamily: ipVersion,
            pinnedTargets: [{ address: host, family: ipVersion }],
        };
    }
    try {
        const records = await resolveHostWithTimeout(resolveHost, host, timeoutMs);
        if (!Array.isArray(records) || records.length === 0) {
            return { ok: false, reason: '域名解析失败' };
        }
        const pinnedTargets: Array<{ address: string; family: 4 | 6 }> = [];
        const seen = new Set<string>();
        for (const rec of records) {
            if (isBlockedProbeIp(rec.address)) {
                return { ok: false, reason: '域名解析指向受限网段（回环/链路本地）' };
            }
            const cleanAddr = rec.address.trim().replace(/^\[|\]$/g, '');
            const family = isIP(cleanAddr);
            if ((family === 4 || family === 6) && !seen.has(cleanAddr) && pinnedTargets.length < 6) {
                seen.add(cleanAddr);
                pinnedTargets.push({ address: cleanAddr, family });
            }
        }
        if (pinnedTargets.length === 0) {
            return { ok: false, reason: '域名解析失败' };
        }
        return {
            ok: true,
            url: parsed,
            pinnedAddress: pinnedTargets[0].address,
            pinnedFamily: pinnedTargets[0].family,
            pinnedTargets,
        };
    } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
            return { ok: false, reason: '连接超时', timedOut: true };
        }
        return { ok: false, reason: '域名解析失败' };
    }
}

async function requestWithTargetFallback(
    url: URL,
    targets: ReadonlyArray<{ address: string; family: 4 | 6 }>,
    method: 'HEAD' | 'GET',
    deadline: number,
    requestImpl: (req: PinnedProbeHttpRequest) => Promise<PinnedProbeHttpResponse>,
): Promise<{ res: PinnedProbeHttpResponse; target: { address: string; family: 4 | 6 } }> {
    let lastError: unknown;
    for (let i = 0; i < targets.length; i += 1) {
        const target = targets[i];
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
            const err = new Error('Probe timed out');
            err.name = 'AbortError';
            throw err;
        }
        // Divide remaining budget conservatively across fallback addresses so a single stalled family
        // doesn't starve the remaining validated target(s).
        const perAttemptTimeout = targets.length - i > 1
            ? Math.max(250, Math.floor(remaining / (targets.length - i)))
            : remaining;
        try {
            const res = await requestImpl({
                url,
                pinnedAddress: target.address,
                pinnedFamily: target.family,
                method,
                headers: {},
                timeoutMs: Math.min(remaining, perAttemptTimeout),
                maxBytes: 0,
                readBody: false,
            });
            return { res, target };
        } catch (err) {
            lastError = err;
        }
    }
    throw lastError ?? new Error('Probe failed');
}

export async function probeUrlSafe(
    initialUrl: string,
    timeoutMs: number,
    resolveHost?: (hostname: string) => Promise<Array<{ address: string }>>,
    requestImpl: (req: PinnedProbeHttpRequest) => Promise<PinnedProbeHttpResponse> = executePinnedHttpRequest,
): Promise<ProbeCacheEntry> {
    const deadline = Date.now() + Math.max(250, timeoutMs);
    try {
        let currentUrl = initialUrl;
        for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
            const remainingForDns = deadline - Date.now();
            if (remainingForDns <= 0) {
                return { ok: false, checkedAt: Date.now(), detail: '连接超时' };
            }
            const check = await validateSafeProbeUrl(currentUrl, resolveHost, remainingForDns);
            if (!check.ok) {
                return { ok: false, checkedAt: Date.now(), detail: check.reason };
            }
            const headAttempt = await requestWithTargetFallback(check.url, check.pinnedTargets, 'HEAD', deadline, requestImpl);
            let res = headAttempt.res;
            if (res.status === 403 || res.status === 404 || res.status === 405 || res.status === 501) {
                const orderedTargets = [
                    headAttempt.target,
                    ...check.pinnedTargets.filter((t) => t.address !== headAttempt.target.address),
                ];
                res = (await requestWithTargetFallback(check.url, orderedTargets, 'GET', deadline, requestImpl)).res;
            }
            if (res.status >= 300 && res.status < 400) {
                const loc = res.headers['location'];
                if (!loc) {
                    return { ok: true, checkedAt: Date.now() };
                }
                if (hop === MAX_REDIRECT_HOPS) {
                    return { ok: false, checkedAt: Date.now(), detail: '重定向次数过多' };
                }
                currentUrl = new URL(loc, check.url).toString();
                continue;
            }
            // Any 2xx or 401/403 (auth wall on internal portals) proves the service is live and reachable.
            const ok = (res.status >= 200 && res.status < 400) || res.status === 401 || res.status === 403;
            return {
                ok,
                checkedAt: Date.now(),
                ...(ok ? {} : { detail: `HTTP ${res.status}` }),
            };
        }
        return { ok: false, checkedAt: Date.now(), detail: '重定向次数过多' };
    } catch (err) {
        const msg = err instanceof Error ? err.message.toLowerCase() : '';
        const isTimeout = (err instanceof Error && err.name === 'AbortError') || msg.includes('timeout') || msg.includes('timed out');
        const detail = isTimeout ? '连接超时' : '无法访问';
        return { ok: false, checkedAt: Date.now(), detail };
    }
}

async function probeUrlCached(
    url: string,
    cache: Map<string, ProbeCacheEntry>,
    ttlMs: number,
    timeoutMs: number,
    force = false,
): Promise<ProbeCacheEntry> {
    const now = Date.now();
    const cached = cache.get(url);
    const effectiveTtlMs = cached ? (cached.ok ? ttlMs : Math.min(ttlMs, HTTP_PROBE_FAIL_TTL_MS)) : ttlMs;
    if (!force && cached && now - cached.checkedAt < effectiveTtlMs) {
        return cached;
    }
    const entry = await probeUrlSafe(url, timeoutMs);
    cache.set(url, entry);
    return entry;
}

export async function hydrateExecutiveHomeConfig(
    config: ExecutiveHomeConfig,
    liveMachines: readonly LiveMachineTelemetrySample[],
    nowMs = Date.now(),
    liveTopologySummary?: ExecutiveTopologySummary | null,
    opts?: HydrateExecutiveHomeOptions,
): Promise<ClientExecutiveHomeConfig> {
    if (!config.infraLedger) {
        return { ...config, infraLedger: null };
    }
    const machineById = new Map(liveMachines.map((m) => [m.machineId, m]));
    const unlinkedGateways = config.infraLedger.servers.filter((s) => s.nodeRole === 'gateway' && !s.machineId);
    const singleUnlinkedGatewayId = unlinkedGateways.length === 1 ? unlinkedGateways[0].id : null;
    const nodeMetrics = opts?.nodeMetricsByMachineId ?? {};

    const servers: ClientExecutiveInfraServer[] = await Promise.all(
        config.infraLedger.servers.map(async (srv) => {
            if (srv.machineId) {
                const liveMachine = machineById.get(srv.machineId);
                const extra = nodeMetrics[srv.machineId];
                const extraFields = extra
                    ? {
                        ...(extra.activeConcurrency !== undefined ? { activeConcurrency: extra.activeConcurrency } : {}),
                        ...(extra.activeSessions !== undefined ? { activeSessions: extra.activeSessions } : {}),
                        ...(extra.maxConcurrency !== undefined ? { maxConcurrency: extra.maxConcurrency } : {}),
                        ...(extra.traffic1hBytes !== undefined ? { traffic1hBytes: extra.traffic1hBytes } : {}),
                        ...(extra.traffic24hBytes !== undefined ? { traffic24hBytes: extra.traffic24hBytes } : {}),
                    }
                    : {};
                if (liveMachine) {
                    const cpu = clampPct(liveMachine.cpuPercent) ?? clampPct(srv.fallbackCpuPercent);
                    const ram = clampPct(liveMachine.ramPercent) ?? clampPct(srv.fallbackRamPercent);
                    const disk = clampPct(liveMachine.diskPercent) ?? clampPct(srv.fallbackDiskPercent);
                    const stressed = (cpu !== null && cpu >= 85) || (ram !== null && ram >= 88) || (disk !== null && disk >= 90);
                    const liveStatus: 'online' | 'degraded' | 'offline' = !liveMachine.active
                        ? 'offline'
                        : (stressed ? 'degraded' : 'online');
                    const slot: StabilitySlot = liveStatus === 'online' ? 'ok' : liveStatus === 'degraded' ? 'warn' : 'down';
                    return {
                        ...srv,
                        ...extraFields,
                        liveStatus,
                        cpuPercent: cpu,
                        ramPercent: ram,
                        diskPercent: disk,
                        stability24h: recordHourlyStability(srv.id, slot, nowMs, srv.stability24h),
                        telemetrySource: 'live_agent',
                        checkedAt: liveMachine.checkedAt,
                    };
                }
                // Configured machineId is missing from live telemetry: report honestly as unknown, never fake online.
                return {
                    ...srv,
                    ...extraFields,
                    liveStatus: 'unknown',
                    cpuPercent: null,
                    ramPercent: null,
                    diskPercent: null,
                    stability24h: recordHourlyStability(srv.id, 'unknown', nowMs, srv.stability24h),
                    telemetrySource: 'unavailable',
                    checkedAt: null,
                };
            }
            if (srv.statusUrl) {
                const probe = await probeUrlCached(srv.statusUrl, serverProbeCache, HTTP_PROBE_TTL_MS, HTTP_PROBE_TIMEOUT_MS);
                if (!probe.ok) {
                    return {
                        ...srv,
                        liveStatus: 'offline',
                        cpuPercent: null,
                        ramPercent: null,
                        diskPercent: null,
                        stability24h: recordHourlyStability(srv.id, 'down', nowMs, srv.stability24h),
                        telemetrySource: 'http_probe',
                        checkedAt: probe.checkedAt,
                    };
                }
                if (singleUnlinkedGatewayId && srv.id === singleUnlinkedGatewayId && opts?.gatewayHealth) {
                    const gh = opts.gatewayHealth;
                    const cpu = clampPct(gh.cpuPercent) ?? clampPct(srv.fallbackCpuPercent);
                    const ram = clampPct(gh.ramPercent) ?? clampPct(srv.fallbackRamPercent);
                    const stressed = gh.ok === false || (cpu !== null && cpu >= 85) || (ram !== null && ram >= 88);
                    const liveStatus: 'online' | 'degraded' = stressed ? 'degraded' : 'online';
                    const slot: StabilitySlot = liveStatus === 'online' ? 'ok' : 'warn';
                    return {
                        ...srv,
                        liveStatus,
                        cpuPercent: cpu,
                        ramPercent: ram,
                        diskPercent: null,
                        stability24h: recordHourlyStability(srv.id, slot, nowMs, srv.stability24h),
                        telemetrySource: 'live_agent',
                        checkedAt: gh.checkedAt ?? probe.checkedAt,
                    };
                }
                const pushed = getFreshPushedInfraTelemetry(srv.id, nowMs);
                if (pushed) {
                    const cpu = pushed.cpuPercent ?? clampPct(srv.fallbackCpuPercent);
                    const ram = pushed.ramPercent ?? clampPct(srv.fallbackRamPercent);
                    const disk = pushed.diskPercent ?? clampPct(srv.fallbackDiskPercent);
                    const stressed = pushed.status === 'degraded' || (cpu !== null && cpu >= 85) || (ram !== null && ram >= 88);
                    const liveStatus: 'online' | 'degraded' = stressed ? 'degraded' : 'online';
                    const slot: StabilitySlot = liveStatus === 'online' ? 'ok' : 'warn';
                    return {
                        ...srv,
                        liveStatus,
                        cpuPercent: cpu,
                        ramPercent: ram,
                        diskPercent: disk,
                        stability24h: recordHourlyStability(srv.id, slot, nowMs, srv.stability24h),
                        telemetrySource: 'live_agent',
                        checkedAt: pushed.checkedAt,
                    };
                }
                return {
                    ...srv,
                    liveStatus: 'online',
                    cpuPercent: clampPct(srv.fallbackCpuPercent),
                    ramPercent: clampPct(srv.fallbackRamPercent),
                    diskPercent: clampPct(srv.fallbackDiskPercent),
                    stability24h: recordHourlyStability(srv.id, 'ok', nowMs, srv.stability24h),
                    telemetrySource: 'http_probe',
                    checkedAt: probe.checkedAt,
                };
            }
            if (singleUnlinkedGatewayId && srv.id === singleUnlinkedGatewayId && opts?.gatewayHealth) {
                const gh = opts.gatewayHealth;
                const cpu = clampPct(gh.cpuPercent) ?? clampPct(srv.fallbackCpuPercent);
                const ram = clampPct(gh.ramPercent) ?? clampPct(srv.fallbackRamPercent);
                const stressed = gh.ok === false || (cpu !== null && cpu >= 85) || (ram !== null && ram >= 88);
                const liveStatus: 'online' | 'degraded' = stressed ? 'degraded' : 'online';
                const slot: StabilitySlot = liveStatus === 'online' ? 'ok' : 'warn';
                return {
                    ...srv,
                    liveStatus,
                    cpuPercent: cpu,
                    ramPercent: ram,
                    diskPercent: null,
                    stability24h: recordHourlyStability(srv.id, slot, nowMs, srv.stability24h),
                    telemetrySource: 'live_agent',
                    checkedAt: gh.checkedAt ?? nowMs,
                };
            }
            const pushedUnprobed = getFreshPushedInfraTelemetry(srv.id, nowMs);
            if (pushedUnprobed) {
                const cpu = pushedUnprobed.cpuPercent ?? clampPct(srv.fallbackCpuPercent);
                const ram = pushedUnprobed.ramPercent ?? clampPct(srv.fallbackRamPercent);
                const disk = pushedUnprobed.diskPercent ?? clampPct(srv.fallbackDiskPercent);
                const stressed = pushedUnprobed.status === 'degraded' || (cpu !== null && cpu >= 85) || (ram !== null && ram >= 88);
                const liveStatus: 'online' | 'degraded' | 'offline' = pushedUnprobed.status === 'offline'
                    ? 'offline'
                    : (stressed ? 'degraded' : 'online');
                const slot: StabilitySlot = liveStatus === 'online' ? 'ok' : liveStatus === 'degraded' ? 'warn' : 'down';
                return {
                    ...srv,
                    liveStatus,
                    cpuPercent: cpu,
                    ramPercent: ram,
                    diskPercent: disk,
                    stability24h: recordHourlyStability(srv.id, slot, nowMs, srv.stability24h),
                    telemetrySource: 'live_agent',
                    checkedAt: pushedUnprobed.checkedAt,
                };
            }
            const fallbackStatus = srv.fallbackStatus ?? 'unknown';
            const slot: StabilitySlot = fallbackStatus === 'online'
                ? 'ok'
                : fallbackStatus === 'degraded'
                    ? 'warn'
                    : fallbackStatus === 'offline'
                        ? 'down'
                        : 'unknown';
            return {
                ...srv,
                liveStatus: fallbackStatus,
                cpuPercent: clampPct(srv.fallbackCpuPercent),
                ramPercent: clampPct(srv.fallbackRamPercent),
                diskPercent: clampPct(srv.fallbackDiskPercent),
                stability24h: recordHourlyStability(srv.id, slot, nowMs, srv.stability24h),
                telemetrySource: 'configured',
                checkedAt: null,
            };
        }),
    );

    return {
        ...config,
        infraLedger: {
            ...config.infraLedger,
            ...(liveTopologySummary ? { topologySummary: liveTopologySummary } : {}),
            servers,
        },
    };
}

/**
 * Periodically samples all configured Executive Home infrastructure nodes so 24h stability bars
 * stay continuously populated across idle hours and survive container restarts.
 */
export function startExecutiveStabilitySampler(deps: {
    getConfig: () => ExecutiveHomeConfig | null;
    loadLiveMachines: () => Promise<readonly LiveMachineTelemetrySample[]>;
    loadGatewayHealth?: () => Promise<LiveGatewayHealthSample | null>;
    intervalMs?: number;
    initialDelayMs?: number;
}): ExecutiveStabilitySamplerHandle {
    const intervalMs = Math.max(30_000, deps.intervalMs ?? DEFAULT_SAMPLER_INTERVAL_MS);
    const initialDelayMs = Math.max(0, deps.initialDelayMs ?? INITIAL_SAMPLER_DELAY_MS);
    let stopped = false;
    let inFlight: Promise<void> | null = null;

    const tick = async (): Promise<void> => {
        if (stopped) return;
        if (inFlight) return inFlight;
        const job = (async () => {
            const config = deps.getConfig();
            if (!config?.infraLedger?.servers?.length) return;
            const [machines, gatewayHealth] = await Promise.all([
                deps.loadLiveMachines().catch(() => [] as readonly LiveMachineTelemetrySample[]),
                deps.loadGatewayHealth ? deps.loadGatewayHealth().catch(() => null) : Promise.resolve(null),
            ]);
            const nowMs = Date.now();
            await hydrateExecutiveHomeConfig(config, machines, nowMs, null, { gatewayHealth });
            flushExecutiveStabilityStore(nowMs);
        })().finally(() => {
            if (inFlight === job) inFlight = null;
        });
        inFlight = job;
        return job;
    };

    const initialTimer = setTimeout(() => {
        void tick().catch(() => {});
    }, initialDelayMs);
    initialTimer.unref?.();

    const timer = setInterval(() => {
        void tick().catch(() => {});
    }, intervalMs);
    timer.unref?.();

    return {
        tick,
        stop: async () => {
            stopped = true;
            clearTimeout(initialTimer);
            clearInterval(timer);
            if (inFlight) {
                await inFlight.catch(() => {});
            }
            flushExecutiveStabilityStore();
        },
    };
}

export async function checkExecutiveCoreResourcesAndAlert(
    config: ExecutiveHomeConfig | null,
    deps: {
        inspectHealth: (ids: readonly string[]) => CoreResourceHealthEntry[];
        sendMaintainerAlert: (input: {
            maintainerAccountId: string;
            issues: readonly CoreResourceAlertIssue[];
        }) => Promise<boolean>;
        probeExternalLinks?: boolean;
        force?: boolean;
    },
): Promise<CoreResourceCheckReport> {
    if (!deps.force && coreCheckInFlight) {
        return coreCheckInFlight;
    }
    const run = (async (): Promise<CoreResourceCheckReport> => {
        const ids = config?.defaultPinnedResourceIds ?? [];
        if (!config || ids.length === 0) {
            return { checkedCount: 0, issues: [], alertSent: false, skippedReason: 'no_core_resources' };
        }
        const entries = deps.inspectHealth(ids);
        const issues: CoreResourceAlertIssue[] = [];
        for (const entry of entries) {
            if (entry.status !== 'ok') {
                issues.push({
                    id: entry.id,
                    status: entry.status,
                    ...(entry.name ? { name: entry.name } : {}),
                    ...(entry.url ? { url: entry.url } : {}),
                    detail: entry.status === 'missing'
                        ? '条目不存在或已被删除'
                        : entry.status === 'archived'
                            ? '条目已归档，高管首页无法直达'
                            : '外链地址为空或格式无效',
                });
                continue;
            }
            if (deps.probeExternalLinks !== false && !entry.pendingReview && entry.kind === 'link' && entry.url && /^https?:\/\//i.test(entry.url)) {
                const probe = await probeUrlCached(
                    entry.url,
                    linkProbeCache,
                    CORE_LINK_CHECK_TTL_MS,
                    CORE_LINK_TIMEOUT_MS,
                    deps.force === true,
                );
                if (!probe.ok) {
                    issues.push({
                        id: entry.id,
                        status: 'unreachable',
                        ...(entry.name ? { name: entry.name } : {}),
                        url: entry.url,
                        detail: probe.detail ?? '链接不可访问',
                    });
                }
            }
        }

        if (issues.length === 0) {
            return { checkedCount: ids.length, issues: [], alertSent: false };
        }

        const maintainerId = config.resourceMaintainerAccountId?.trim() || null;
        if (!maintainerId) {
            return { checkedCount: ids.length, issues, alertSent: false, skippedReason: 'no_maintainer' };
        }

        const fingerprint = issues.map((i) => `${i.id}:${i.status}`).sort().join('|');
        const now = Date.now();
        if (!deps.force && fingerprint === lastAlertFingerprint && now - lastAlertAt < MAINTAINER_ALERT_COOLDOWN_MS) {
            return { checkedCount: ids.length, issues, alertSent: false, skippedReason: 'cooldown' };
        }

        const sent = await deps.sendMaintainerAlert({ maintainerAccountId: maintainerId, issues }).catch(() => false);
        if (sent) {
            lastAlertFingerprint = fingerprint;
            lastAlertAt = now;
        }
        return { checkedCount: ids.length, issues, alertSent: sent };
    })();

    if (!deps.force) {
        coreCheckInFlight = run;
        try {
            return await run;
        } finally {
            if (coreCheckInFlight === run) coreCheckInFlight = null;
        }
    }
    return run;
}
