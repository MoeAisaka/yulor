/**
 * Live runtime hydration and core-resource health watchdog for the Executive Home.
 *
 * Pure MIT: consumes admin-configured `ExecutiveHomeConfig` from `briefingStore`,
 * merges live connected Yulor agent hardware telemetry + SSRF-safe bounded HTTP probes
 * for configured nodes, records hourly time-bucketed 24h stability slots, and alerts the
 * configured maintainer via DingTalk DM + Message Box (singleflight + cooldown) whenever
 * any configured core resource is missing, archived, empty-URL, or unreachable.
 */

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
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

const HTTP_PROBE_TTL_MS = 3 * 60 * 1000;
const HTTP_PROBE_TIMEOUT_MS = 2_500;
const CORE_LINK_CHECK_TTL_MS = 15 * 60 * 1000;
const CORE_LINK_TIMEOUT_MS = 4_000;
const MAINTAINER_ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const STABILITY_SLOTS = 24;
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

const serverProbeCache = new Map<string, ProbeCacheEntry>();
const serverStabilityByHour = new Map<string, HourlyStabilityEntry>();
const linkProbeCache = new Map<string, ProbeCacheEntry>();
let lastAlertFingerprint = '';
let lastAlertAt = 0;
let coreCheckInFlight: Promise<CoreResourceCheckReport> | null = null;

export function resetExecutiveHomeRuntimeForTests(): void {
    serverProbeCache.clear();
    serverStabilityByHour.clear();
    linkProbeCache.clear();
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
    const currentHour = Math.floor(nowMs / HOUR_MS);
    let entry = serverStabilityByHour.get(serverId);
    if (!entry) {
        entry = { buckets: new Map() };
        if (seed && seed.length > 0) {
            const slice = seed.slice(-STABILITY_SLOTS);
            const startHour = currentHour - slice.length + 1;
            for (let i = 0; i < slice.length; i += 1) {
                entry.buckets.set(startHour + i, slice[i]);
            }
        }
        serverStabilityByHour.set(serverId, entry);
    }
    const prev = entry.buckets.get(currentHour);
    // Within the same hour, retain the most severe status so an outage is never washed out by subsequent page loads.
    if (!prev || SLOT_SEVERITY[slot] >= SLOT_SEVERITY[prev]) {
        entry.buckets.set(currentHour, slot);
    }
    // Prune buckets older than 24h window.
    const oldestKeep = currentHour - STABILITY_SLOTS + 1;
    for (const key of entry.buckets.keys()) {
        if (key < oldestKeep) entry.buckets.delete(key);
    }
    const out: StabilitySlot[] = [];
    for (let h = oldestKeep; h <= currentHour; h += 1) {
        out.push(entry.buckets.get(h) ?? 'unknown');
    }
    return out;
}

/**
 * Checks whether an IP address is loopback, link-local / cloud metadata, unspecified, or multicast.
 * Standard RFC1918 intranet addresses (10/8, 172.16/12, 192.168/16) remain allowed for company
 * internal portals, while 127/8, ::1, 169.254/16, fe80::/10, and 0.0.0.0 are strictly blocked.
 */
export function isBlockedProbeIp(rawIp: string): boolean {
    const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (!ip) return true;
    const mappedV4 = ip.startsWith('::ffff:') ? ip.slice(7) : null;
    const v4 = mappedV4 ?? (isIP(ip) === 4 ? ip : null);
    if (v4) {
        const parts = v4.split('.').map((n) => Number.parseInt(n, 10));
        if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
        const [a, b, c, d] = parts;
        if (a === 0) return true; // 0.0.0.0/8
        if (a === 127) return true; // loopback 127.0.0.0/8
        if (a === 169 && b === 254) return true; // link-local / cloud IMDS 169.254.0.0/16
        if (a === 100 && b === 100 && c === 100 && d === 200) return true; // Alibaba Cloud IMDS
        if (a >= 224) return true; // multicast / reserved
        return false;
    }
    if (isIP(ip) === 6) {
        if (ip === '::' || ip === '::1') return true;
        if (ip === 'fd00:ec2::254') return true; // AWS IPv6 IMDS
        if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) return true; // fe80::/10 link-local
        if (ip.startsWith('ff')) return true; // multicast
        return false;
    }
    return true;
}

export async function validateSafeProbeUrl(
    rawUrl: string,
    resolveHost: (hostname: string) => Promise<Array<{ address: string }>> = (h) => lookup(h, { all: true }),
): Promise<{ ok: true; url: URL } | { ok: false; reason: string }> {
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
    if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.localdomain')) {
        return { ok: false, reason: '禁止探测本机回环地址' };
    }
    if (isIP(host) !== 0) {
        if (isBlockedProbeIp(host)) {
            return { ok: false, reason: '目标地址属于受限网段（回环/链路本地）' };
        }
        return { ok: true, url: parsed };
    }
    try {
        const records = await resolveHost(host);
        if (!Array.isArray(records) || records.length === 0) {
            return { ok: false, reason: '域名解析失败' };
        }
        for (const rec of records) {
            if (isBlockedProbeIp(rec.address)) {
                return { ok: false, reason: '域名解析指向受限网段（回环/链路本地）' };
            }
        }
        return { ok: true, url: parsed };
    } catch {
        return { ok: false, reason: '域名解析失败' };
    }
}

async function fetchSingleAttempt(url: string, method: 'HEAD' | 'GET', signal: AbortSignal): Promise<Response> {
    const res = await fetch(url, {
        method,
        redirect: 'manual',
        signal,
    });
    // Cancel response body immediately so large pages are never buffered in memory.
    try {
        await res.body?.cancel();
    } catch {
        // Ignore cancel errors.
    }
    return res;
}

export async function probeUrlSafe(
    initialUrl: string,
    timeoutMs: number,
    resolveHost?: (hostname: string) => Promise<Array<{ address: string }>>,
): Promise<ProbeCacheEntry> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        let currentUrl = initialUrl;
        for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
            const check = await validateSafeProbeUrl(currentUrl, resolveHost);
            if (!check.ok) {
                return { ok: false, checkedAt: Date.now(), detail: check.reason };
            }
            let res = await fetchSingleAttempt(check.url.toString(), 'HEAD', controller.signal);
            if (res.status === 403 || res.status === 404 || res.status === 405 || res.status === 501) {
                res = await fetchSingleAttempt(check.url.toString(), 'GET', controller.signal);
            }
            if (res.status >= 300 && res.status < 400) {
                const loc = res.headers.get('location');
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
        const detail = err instanceof Error && err.name === 'AbortError' ? '连接超时' : '无法访问';
        return { ok: false, checkedAt: Date.now(), detail };
    } finally {
        clearTimeout(timer);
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
    if (!force && cached && now - cached.checkedAt < ttlMs) {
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
): Promise<ClientExecutiveHomeConfig> {
    if (!config.infraLedger) {
        return { ...config, infraLedger: null };
    }
    const machineById = new Map(liveMachines.map((m) => [m.machineId, m]));
    const servers: ClientExecutiveInfraServer[] = await Promise.all(
        config.infraLedger.servers.map(async (srv) => {
            if (srv.machineId) {
                const liveMachine = machineById.get(srv.machineId);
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
                const liveStatus: 'online' | 'degraded' | 'offline' = probe.ok ? 'online' : 'offline';
                const slot: StabilitySlot = probe.ok ? 'ok' : 'down';
                return {
                    ...srv,
                    liveStatus,
                    cpuPercent: clampPct(srv.fallbackCpuPercent),
                    ramPercent: clampPct(srv.fallbackRamPercent),
                    diskPercent: clampPct(srv.fallbackDiskPercent),
                    stability24h: recordHourlyStability(srv.id, slot, nowMs, srv.stability24h),
                    telemetrySource: 'http_probe',
                    checkedAt: probe.checkedAt,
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
            if (deps.probeExternalLinks !== false && entry.kind === 'link' && entry.url && /^https?:\/\//i.test(entry.url)) {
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
