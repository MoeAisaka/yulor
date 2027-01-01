import { execFile } from 'node:child_process';
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import { delimiter, join } from 'node:path';
import tls from 'node:tls';
import type { DaemonEgressHealth, EgressEngineSample } from '@/api/types';
import { logger } from '@/ui/logger';
import { onHostNetworkEgressChanged, resolveHostNetworkCliEnv } from './hostNetworkEnv';
import { sanitizeSessionEnvironment } from './sessionEnvironment';

/**
 * v2.9.1 proactive network-egress connectivity monitor for compute-cluster hosts.
 *
 * Probes each installed AI engine's canonical upstream HTTPS endpoint through the exact
 * effective proxy chain that spawned sessions use (host network profile, ambient proxy env,
 * or per-CLI egress shim), applies 3-strike anti-flap confirmation (fast 10s recheck), and
 * publishes sanitized connectivity snapshots into `daemonState.egressHealth` while emitting
 * engine-scoped breaker / recovery signals to the server.
 */

export type EgressEngineKey = 'claude' | 'codex' | 'agy';
export type EgressEngineStatus = EgressEngineSample['status'];
export type EgressOverallStatus = DaemonEgressHealth['overall'];

export const EGRESS_ENGINES: readonly EgressEngineKey[] = ['claude', 'codex', 'agy'];

export const EGRESS_UPSTREAM_TARGETS: Record<EgressEngineKey, { host: string; port: number; path: string }> = {
    claude: { host: 'api.anthropic.com', port: 443, path: '/' },
    codex: { host: 'api.openai.com', port: 443, path: '/' },
    agy: { host: 'daily-cloudcode-pa.googleapis.com', port: 443, path: '/' },
};

export const DEFAULT_PROBE_INTERVAL_MS = 45_000;
export const DEFAULT_INITIAL_DELAY_MS = 3_000;
export const DEFAULT_RECHECK_DELAY_MS = 10_000;
export const DEFAULT_PROBE_TIMEOUT_MS = 10_000;
export const DEFAULT_HEARTBEAT_REPUBLISH_MS = 90_000;
export const DEGRADED_LATENCY_MS = 5_000;
export const FAILURE_CONFIRM_THRESHOLD = 3;

const MAX_SHIM_READ_BYTES = 8 * 1024;
const MAX_HEADER_BYTES = 16 * 1024;

export interface RawEndpointProbeResult {
    ok: boolean;
    statusCode?: number;
    latencyMs: number;
    error?: string;
}

export type EgressSignalEvent = {
    kind: 'egress_unreachable' | 'region_restricted' | 'recovered';
    engine: EgressEngineKey;
    scope?: 'engine';
};

export function isSupportedProxyUrl(value: string | undefined | null): value is string {
    if (typeof value !== 'string') return false;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 512 || /[\r\n\t\0"'`$;|&<>\\]/.test(trimmed)) return false;
    try {
        const parsed = new URL(trimmed);
        return ['http:', 'https:', 'socks5:', 'socks5h:'].includes(parsed.protocol) && Boolean(parsed.hostname);
    } catch {
        return false;
    }
}

/** Standard NO_PROXY host matching (wildcard `*`, exact host, leading dot or domain suffix). */
export function shouldBypassProxy(hostname: string, noProxyRaw: string | undefined): boolean {
    if (!noProxyRaw) return false;
    const target = hostname.trim().toLowerCase();
    if (!target) return false;
    for (const rawEntry of noProxyRaw.split(',')) {
        const entry = rawEntry.trim().toLowerCase();
        if (!entry) continue;
        if (entry === '*') return true;
        // Strip optional :port suffix on non-IPv6 entries.
        const hostOnly = entry.startsWith('[') ? entry : entry.replace(/:\d+$/, '');
        const clean = hostOnly.replace(/^\.+/, '');
        if (!clean) continue;
        if (target === clean || target.endsWith(`.${clean}`)) return true;
    }
    return false;
}

function readSmallTextFile(filePath: string): { exists: boolean; content: string | null } {
    let fd = -1;
    try {
        const st = statSync(filePath);
        if (!st.isFile()) return { exists: false, content: null };
        if (st.size === 0) return { exists: true, content: null };
        fd = openSync(filePath, 'r');
        const buf = Buffer.allocUnsafe(Math.min(st.size, MAX_SHIM_READ_BYTES));
        const bytesRead = readSync(fd, buf, 0, buf.length, 0);
        const slice = buf.subarray(0, bytesRead);
        if (slice.includes(0)) return { exists: true, content: null }; // Binary executable, not a wrapper script.
        return { exists: true, content: slice.toString('utf8') };
    } catch {
        return { exists: false, content: null };
    } finally {
        if (fd >= 0) {
            try {
                closeSync(fd);
            } catch {
                // Ignore close failure.
            }
        }
    }
}

/**
 * Extracts a proxy URL explicitly exported inside a small POSIX (`#!`) or Windows (`.cmd`/`.bat`)
 * wrapper shim on PATH (e.g. `~/.config/yulor-ai-egress/bin/agy`).
 */
export function extractProxyFromShimContent(content: string, platform: NodeJS.Platform = process.platform): string | null {
    const found: Partial<Record<'https' | 'all' | 'http', string>> = {};
    if (platform === 'win32') {
        const re = /(?:^|[\r\n])\s*(?:@\s*)?set\s+"?(HTTPS_PROXY|ALL_PROXY|HTTP_PROXY)=([^"\r\n&]+)"?/gi;
        let match: RegExpExecArray | null;
        while ((match = re.exec(content)) !== null) {
            const key = match[1].toLowerCase().replace('_proxy', '') as 'https' | 'all' | 'http';
            const val = match[2].trim();
            if (isSupportedProxyUrl(val)) found[key] = val;
        }
    } else {
        if (!content.startsWith('#!')) return null;
        const re = /(?:^|[\r\n])\s*(?:export\s+)?(HTTPS_PROXY|https_proxy|ALL_PROXY|all_proxy|HTTP_PROXY|http_proxy)=['"]?([^'"\s;#]+)['"]?/g;
        let match: RegExpExecArray | null;
        while ((match = re.exec(content)) !== null) {
            const key = match[1].toLowerCase().replace('_proxy', '') as 'https' | 'all' | 'http';
            const val = match[2].trim();
            if (isSupportedProxyUrl(val)) found[key] = val;
        }
    }
    return found.https ?? found.all ?? found.http ?? null;
}

/** Looks up the engine's executable on PATH and returns any shim-declared proxy URL. */
export function detectEngineShimProxyUrl(
    engine: EgressEngineKey,
    env: NodeJS.ProcessEnv = process.env,
    platform: NodeJS.Platform = process.platform,
): string | null {
    const pathVar = env.PATH ?? env.Path ?? '';
    if (!pathVar) return null;
    const names = platform === 'win32' ? [`${engine}.cmd`, `${engine}.bat`] : [engine];
    for (const dir of pathVar.split(delimiter)) {
        const trimmedDir = dir.trim();
        if (!trimmedDir) continue;
        for (const name of names) {
            const fullPath = join(trimmedDir, name);
            const inspected = readSmallTextFile(fullPath);
            if (!inspected.exists) continue;
            // First executable on PATH found (binary or script) — stop walking PATH so we
            // never pick up a shadowed shim that live sessions will not execute.
            return inspected.content ? extractProxyFromShimContent(inspected.content, platform) : null;
        }
    }
    return null;
}

/**
 * Resolves the effective proxy URL for one engine using the exact precedence of live sessions:
 * per-CLI shim override -> host network profile (`injectCliEnv`) -> ambient daemon proxy env,
 * honoring `NO_PROXY` for the target host.
 */
export function resolveEngineEffectiveProxy(opts: {
    engine: EgressEngineKey;
    targetHost: string;
    lmcHomeDir?: string;
    ambientEnv?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    detectShimProxy?: (engine: EgressEngineKey, env: NodeJS.ProcessEnv, platform: NodeJS.Platform) => string | null;
    resolveHostEnv?: (lmcHomeDir?: string) => Record<string, string>;
}): string | null {
    const platform = opts.platform ?? process.platform;
    const cleanAmbient = sanitizeSessionEnvironment(opts.ambientEnv ?? process.env);
    const hostEnv = (opts.resolveHostEnv ?? resolveHostNetworkCliEnv)(opts.lmcHomeDir);
    const mergedEnv: NodeJS.ProcessEnv = { ...cleanAmbient, ...hostEnv };

    const noProxy = mergedEnv.NO_PROXY || mergedEnv.no_proxy || '';
    if (shouldBypassProxy(opts.targetHost, noProxy)) {
        return null;
    }

    const shimProxy = (opts.detectShimProxy ?? detectEngineShimProxyUrl)(opts.engine, mergedEnv, platform);
    if (isSupportedProxyUrl(shimProxy)) {
        return shimProxy.trim();
    }

    const candidates = [
        mergedEnv.HTTPS_PROXY,
        mergedEnv.https_proxy,
        mergedEnv.ALL_PROXY,
        mergedEnv.all_proxy,
        mergedEnv.HTTP_PROXY,
        mergedEnv.http_proxy,
    ];
    for (const raw of candidates) {
        if (isSupportedProxyUrl(raw)) return raw.trim();
    }
    return null;
}

/** Maps raw network/TLS error codes to short, non-sensitive telemetry tokens. */
export function sanitizeNetworkErrorCode(err: unknown, viaProxy: boolean): string {
    const obj = err as { code?: unknown; message?: unknown } | null | undefined;
    const code = typeof obj?.code === 'string' ? obj.code.toUpperCase() : '';
    const msg = typeof obj?.message === 'string' ? obj.message.toLowerCase() : String(err ?? '').toLowerCase();
    if (code === 'ECONNREFUSED' || msg.includes('econnrefused')) {
        return viaProxy ? 'proxy_refused' : 'connection_refused';
    }
    if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT' || msg.includes('timeout') || msg.includes('timed out')) {
        return 'timeout';
    }
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || msg.includes('enotfound') || msg.includes('could not resolve')) {
        return 'dns_failed';
    }
    if (code === 'ENETUNREACH' || code === 'EHOSTUNREACH' || msg.includes('enetunreach') || msg.includes('ehostunreach')) {
        return 'network_unreachable';
    }
    if (code === 'ECONNRESET' || code === 'EPIPE' || msg.includes('econnreset') || msg.includes('socket hang up')) {
        return 'connection_reset';
    }
    if (code.startsWith('ERR_TLS') || code.includes('CERT') || msg.includes('certificate') || msg.includes('tls') || msg.includes('ssl')) {
        return 'tls_error';
    }
    return 'network_error';
}

function parseHttpStatusLine(raw: string): number | null {
    const match = /^HTTP\/\d(?:\.\d)?\s+(\d{3})\b/.exec(raw);
    if (!match) return null;
    const code = Number.parseInt(match[1], 10);
    return Number.isInteger(code) && code >= 100 && code <= 599 ? code : null;
}

/** Direct HTTPS HEAD probe with strict TLS verification and bounded timeout. */
export function probeDirectHttps(host: string, port: number, path: string, timeoutMs: number): Promise<RawEndpointProbeResult> {
    const started = Date.now();
    return new Promise((resolveProbe) => {
        let settled = false;
        const finish = (res: RawEndpointProbeResult) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolveProbe(res);
        };
        const req = https.request(
            {
                hostname: host,
                port,
                path,
                method: 'HEAD',
                agent: false,
                headers: {
                    Host: host,
                    'User-Agent': 'yulor-egress-probe/1.0',
                    Connection: 'close',
                },
            },
            (res) => {
                res.resume();
                const statusCode = res.statusCode ?? 0;
                finish({
                    ok: statusCode >= 100,
                    statusCode,
                    latencyMs: Math.max(0, Date.now() - started),
                });
            },
        );
        const timer = setTimeout(() => {
            req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }));
        }, timeoutMs);
        timer.unref?.();
        req.on('error', (err) => {
            finish({
                ok: false,
                latencyMs: Math.max(0, Date.now() - started),
                error: sanitizeNetworkErrorCode(err, false),
            });
        });
        req.end();
    });
}

/** End-to-end CONNECT + TLS + HTTP HEAD probe through an HTTP/HTTPS proxy (cross-platform). */
export function probeViaHttpProxy(
    proxyUrl: string,
    targetHost: string,
    targetPort: number,
    targetPath: string,
    timeoutMs: number,
): Promise<RawEndpointProbeResult> {
    const started = Date.now();
    let parsed: URL;
    try {
        parsed = new URL(proxyUrl);
    } catch {
        return Promise.resolve({ ok: false, latencyMs: 0, error: 'invalid_proxy' });
    }
    const proxyHost = parsed.hostname.replace(/^\[|\]$/g, '');
    const proxyPort = parsed.port ? Number.parseInt(parsed.port, 10) : parsed.protocol === 'https:' ? 443 : 80;
    const authHeader = parsed.username || parsed.password
        ? `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`).toString('base64')}\r\n`
        : '';

    return new Promise((resolveProbe) => {
        let settled = false;
        let rawSocket: net.Socket | tls.TLSSocket | null = null;
        let tlsSocket: tls.TLSSocket | null = null;

        const finish = (res: RawEndpointProbeResult) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try { tlsSocket?.destroy(); } catch { /* ignore */ }
            try { rawSocket?.destroy(); } catch { /* ignore */ }
            resolveProbe(res);
        };

        const timer = setTimeout(() => {
            finish({ ok: false, latencyMs: Math.max(0, Date.now() - started), error: 'timeout' });
        }, timeoutMs);
        timer.unref?.();

        const onConnect = () => {
            if (settled || !rawSocket) return;
            const connectReq =
                `CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\n` +
                `Host: ${targetHost}:${targetPort}\r\n` +
                authHeader +
                `Proxy-Connection: Keep-Alive\r\n\r\n`;
            rawSocket.write(connectReq);
        };

        rawSocket = parsed.protocol === 'https:'
            ? tls.connect({ host: proxyHost, port: proxyPort, servername: proxyHost }, onConnect)
            : net.connect({ host: proxyHost, port: proxyPort }, onConnect);

        let proxyBuf = Buffer.alloc(0);
        const onProxyError = (err: Error) => {
            finish({ ok: false, latencyMs: Math.max(0, Date.now() - started), error: sanitizeNetworkErrorCode(err, true) });
        };
        const onProxyClose = () => {
            finish({ ok: false, latencyMs: Math.max(0, Date.now() - started), error: 'connection_reset' });
        };
        const onProxyData = (chunk: Buffer) => {
            if (settled || !rawSocket) return;
            proxyBuf = Buffer.concat([proxyBuf, chunk]);
            const headerEnd = proxyBuf.indexOf('\r\n\r\n');
            if (headerEnd === -1) {
                if (proxyBuf.length > MAX_HEADER_BYTES) {
                    finish({ ok: false, latencyMs: Math.max(0, Date.now() - started), error: 'proxy_protocol_error' });
                }
                return;
            }
            const headerText = proxyBuf.subarray(0, headerEnd).toString('latin1');
            const proxyStatus = parseHttpStatusLine(headerText);
            if (proxyStatus === 407) {
                finish({ ok: false, statusCode: 407, latencyMs: Math.max(0, Date.now() - started), error: 'proxy_auth' });
                return;
            }
            if (!proxyStatus || proxyStatus < 200 || proxyStatus >= 300) {
                finish({
                    ok: false,
                    ...(proxyStatus ? { statusCode: proxyStatus } : {}),
                    latencyMs: Math.max(0, Date.now() - started),
                    error: proxyStatus ? `proxy_http_${proxyStatus}` : 'proxy_protocol_error',
                });
                return;
            }

            // Tunnel established: detach raw listeners and upgrade to real end-to-end TLS.
            rawSocket.off('data', onProxyData);
            rawSocket.off('error', onProxyError);
            rawSocket.off('close', onProxyClose);

            tlsSocket = tls.connect({
                socket: rawSocket,
                servername: targetHost,
                rejectUnauthorized: true,
            }, () => {
                if (settled || !tlsSocket) return;
                tlsSocket.write(
                    `HEAD ${targetPath} HTTP/1.1\r\n` +
                    `Host: ${targetHost}\r\n` +
                    `User-Agent: yulor-egress-probe/1.0\r\n` +
                    `Connection: close\r\n\r\n`,
                );
            });

            let respText = '';
            tlsSocket.on('data', (tChunk: Buffer) => {
                if (settled) return;
                respText += tChunk.toString('latin1');
                const nl = respText.indexOf('\r\n');
                if (nl !== -1) {
                    const statusCode = parseHttpStatusLine(respText.slice(0, nl));
                    if (statusCode) {
                        finish({ ok: true, statusCode, latencyMs: Math.max(0, Date.now() - started) });
                    } else {
                        finish({ ok: false, latencyMs: Math.max(0, Date.now() - started), error: 'invalid_http_response' });
                    }
                } else if (respText.length > MAX_HEADER_BYTES) {
                    finish({ ok: false, latencyMs: Math.max(0, Date.now() - started), error: 'invalid_http_response' });
                }
            });
            tlsSocket.on('error', (err) => {
                finish({ ok: false, latencyMs: Math.max(0, Date.now() - started), error: sanitizeNetworkErrorCode(err, false) });
            });
            tlsSocket.on('close', () => {
                finish({ ok: false, latencyMs: Math.max(0, Date.now() - started), error: 'connection_reset' });
            });
        };

        rawSocket.on('data', onProxyData);
        rawSocket.on('error', onProxyError);
        rawSocket.on('close', onProxyClose);
    });
}

/** SOCKS5/SOCKS5H probe via system curl with proxy passed on stdin (`-K -`) so credentials never appear in argv. */
export function probeViaSocksProxy(
    proxyUrl: string,
    targetHost: string,
    targetPath: string,
    timeoutMs: number,
    platform: NodeJS.Platform = process.platform,
): Promise<RawEndpointProbeResult> {
    const started = Date.now();
    const secs = Math.max(1, Math.ceil(timeoutMs / 1000));
    const cmd = platform === 'win32' ? 'curl.exe' : 'curl';
    const nullDev = platform === 'win32' ? 'NUL' : '/dev/null';
    const escapedProxy = proxyUrl.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return new Promise((resolveProbe) => {
        const child = execFile(
            cmd,
            ['-sS', '-I', '--max-time', String(secs), '-K', '-', '-o', nullDev, '-w', '%{http_code}', `https://${targetHost}${targetPath}`],
            { timeout: timeoutMs + 1500, windowsHide: true, encoding: 'utf8' },
            (error, stdout, stderr) => {
                const latencyMs = Math.max(0, Date.now() - started);
                const code = Number.parseInt((stdout ?? '').trim(), 10);
                if (Number.isInteger(code) && code >= 100 && code <= 599) {
                    resolveProbe({ ok: true, statusCode: code, latencyMs });
                    return;
                }
                const errCode = (error as NodeJS.ErrnoException | null)?.code;
                if (errCode === 'ENOENT') {
                    resolveProbe({ ok: false, latencyMs, error: 'probe_unsupported' });
                    return;
                }
                const detail = stderr || (error instanceof Error ? error.message : '');
                resolveProbe({ ok: false, latencyMs, error: sanitizeNetworkErrorCode(new Error(detail), true) });
            },
        );
        child.stdin?.end(`proxy = "${escapedProxy}"\n`);
    });
}

export async function defaultProbeEndpoint(opts: {
    engine: EgressEngineKey;
    proxyUrl: string | null;
    timeoutMs: number;
    platform?: NodeJS.Platform;
}): Promise<RawEndpointProbeResult> {
    const target = EGRESS_UPSTREAM_TARGETS[opts.engine];
    if (!opts.proxyUrl) {
        return probeDirectHttps(target.host, target.port, target.path, opts.timeoutMs);
    }
    if (opts.proxyUrl.startsWith('socks5://') || opts.proxyUrl.startsWith('socks5h://')) {
        return probeViaSocksProxy(opts.proxyUrl, target.host, target.path, opts.timeoutMs, opts.platform);
    }
    return probeViaHttpProxy(opts.proxyUrl, target.host, target.port, target.path, opts.timeoutMs);
}

/**
 * Classifies one raw endpoint probe with 3-strike anti-flap confirmation.
 * Any HTTP 2xx–4xx (except 407 proxy auth and 451 legal/region block) proves end-to-end
 * TCP + proxy + TLS + upstream HTTP reachability without incurring model API charges.
 */
export function classifyEgressProbeSample(
    raw: RawEndpointProbeResult,
    prevConsecutiveFailures: number,
    degradedLatencyMs: number = DEGRADED_LATENCY_MS,
): EgressEngineSample {
    const latencyMs = Math.max(0, Math.round(raw.latencyMs));
    if (raw.ok && typeof raw.statusCode === 'number') {
        if (raw.statusCode === 451) {
            return {
                status: 'region_restricted',
                latencyMs,
                statusCode: 451,
                consecutiveFailures: Math.max(1, prevConsecutiveFailures + 1),
                error: 'region_restricted',
            };
        }
        if (raw.statusCode >= 200 && raw.statusCode < 500 && raw.statusCode !== 407) {
            const slow = latencyMs > degradedLatencyMs;
            return {
                status: slow ? 'degraded' : 'ok',
                latencyMs,
                statusCode: raw.statusCode,
                consecutiveFailures: 0,
                ...(slow ? { error: 'high_latency' } : {}),
            };
        }
        const fails = Math.max(1, prevConsecutiveFailures + 1);
        return {
            status: fails >= FAILURE_CONFIRM_THRESHOLD ? 'unreachable' : 'degraded',
            latencyMs,
            statusCode: raw.statusCode,
            consecutiveFailures: fails,
            error: raw.statusCode === 407 ? 'proxy_auth' : `http_${raw.statusCode}`,
        };
    }

    const fails = Math.max(1, prevConsecutiveFailures + 1);
    return {
        status: fails >= FAILURE_CONFIRM_THRESHOLD ? 'unreachable' : 'degraded',
        latencyMs,
        ...(typeof raw.statusCode === 'number' ? { statusCode: raw.statusCode } : {}),
        consecutiveFailures: fails,
        error: raw.error || 'network_error',
    };
}

export function summarizeOverallEgress(engines: Partial<Record<EgressEngineKey, EgressEngineSample>>): EgressOverallStatus {
    const samples = Object.values(engines).filter((s): s is EgressEngineSample => Boolean(s));
    if (samples.length === 0) return 'ok';
    const hardDown = samples.filter((s) => s.status === 'unreachable' || s.status === 'region_restricted');
    if (hardDown.length === samples.length) return 'unreachable';
    if (hardDown.length > 0 || samples.some((s) => s.status === 'degraded')) return 'degraded';
    return 'ok';
}

/** True when the snapshot changed materially or needs a periodic freshness heartbeat. */
export function egressHealthShouldPublish(
    previous: DaemonEgressHealth | undefined,
    next: DaemonEgressHealth,
    heartbeatRepublishMs: number = DEFAULT_HEARTBEAT_REPUBLISH_MS,
): boolean {
    if (!previous) return true;
    if (previous.overall !== next.overall || previous.proxyConfigured !== next.proxyConfigured) return true;
    if (next.checkedAt - previous.checkedAt >= heartbeatRepublishMs) return true;
    for (const eng of EGRESS_ENGINES) {
        const a = previous.engines[eng];
        const b = next.engines[eng];
        if (Boolean(a) !== Boolean(b)) return true;
        if (!a || !b) continue;
        if (a.status !== b.status || (a.error ?? '') !== (b.error ?? '') || (a.consecutiveFailures ?? 0) !== (b.consecutiveFailures ?? 0)) {
            return true;
        }
    }
    return false;
}

export interface StartEgressHealthOptions {
    lmcHomeDir?: string;
    ambientEnv?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    intervalMs?: number;
    initialDelayMs?: number;
    recheckDelayMs?: number;
    timeoutMs?: number;
    heartbeatRepublishMs?: number;
    now?: () => number;
    /** Optional filter limiting probes to engines currently installed on this host. */
    engines?: () => readonly EgressEngineKey[];
    probeEndpoint?: typeof defaultProbeEndpoint;
    resolveProxy?: typeof resolveEngineEffectiveProxy;
    publish: (health: DaemonEgressHealth) => void | Promise<void>;
    onSignal?: (event: EgressSignalEvent) => void;
    subscribeConfigChange?: (cb: () => void) => () => void;
}

export interface EgressHealthController {
    stop: () => void;
    triggerNow: (opts?: { resetFailures?: boolean }) => void;
    getLatest: () => DaemonEgressHealth | undefined;
}

/**
 * Starts the daemon's periodic network-egress connectivity probe loop.
 * Never throws; every timer is unref'd so it never blocks graceful daemon shutdown.
 */
export function startEgressHealth(opts: StartEgressHealthOptions): EgressHealthController {
    const intervalMs = opts.intervalMs ?? DEFAULT_PROBE_INTERVAL_MS;
    const initialDelayMs = opts.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
    const recheckDelayMs = opts.recheckDelayMs ?? DEFAULT_RECHECK_DELAY_MS;
    const timeoutMs = opts.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    const heartbeatRepublishMs = opts.heartbeatRepublishMs ?? DEFAULT_HEARTBEAT_REPUBLISH_MS;
    const now = opts.now ?? Date.now;
    const probeEndpoint = opts.probeEndpoint ?? defaultProbeEndpoint;
    const resolveProxy = opts.resolveProxy ?? resolveEngineEffectiveProxy;

    let stopped = false;
    let inFlight = false;
    let pendingRetrigger = false;
    let lastPublished: DaemonEgressHealth | undefined;
    const consecutiveFailures: Record<EgressEngineKey, number> = { claude: 0, codex: 0, agy: 0 };
    const trippedEngines = new Set<EgressEngineKey>();

    let initialTimer: ReturnType<typeof setTimeout> | null = null;
    let intervalTimer: ReturnType<typeof setInterval> | null = null;
    let recheckTimer: ReturnType<typeof setTimeout> | null = null;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    const clearRecheck = () => {
        if (recheckTimer) {
            clearTimeout(recheckTimer);
            recheckTimer = null;
        }
    };

    const runCycle = async () => {
        if (stopped) return;
        if (inFlight) {
            pendingRetrigger = true;
            return;
        }
        inFlight = true;
        clearRecheck();
        try {
            const activeEngines = opts.engines ? opts.engines() : EGRESS_ENGINES;
            const targetEngines = activeEngines.length > 0 ? activeEngines : EGRESS_ENGINES;
            let anyProxyConfigured = false;
            const enginesResult: Partial<Record<EgressEngineKey, EgressEngineSample>> = {};

            await Promise.all(
                targetEngines.map(async (engine) => {
                    const target = EGRESS_UPSTREAM_TARGETS[engine];
                    const proxyUrl = resolveProxy({
                        engine,
                        targetHost: target.host,
                        lmcHomeDir: opts.lmcHomeDir,
                        ambientEnv: opts.ambientEnv,
                        platform: opts.platform,
                    });
                    if (proxyUrl) anyProxyConfigured = true;
                    const raw = await probeEndpoint({
                        engine,
                        proxyUrl,
                        timeoutMs,
                        platform: opts.platform,
                    }).catch((err): RawEndpointProbeResult => ({
                        ok: false,
                        latencyMs: 0,
                        error: sanitizeNetworkErrorCode(err, Boolean(proxyUrl)),
                    }));
                    // Unsupported probe environment (e.g., SOCKS proxy on a host without curl):
                    // omit this engine so the server treats it as `unknown` rather than false-excluding.
                    if (!raw.ok && raw.error === 'probe_unsupported') {
                        return;
                    }
                    const sample = classifyEgressProbeSample(raw, consecutiveFailures[engine]);
                    consecutiveFailures[engine] = sample.consecutiveFailures ?? 0;
                    enginesResult[engine] = sample;
                }),
            );

            if (stopped) return;

            const snapshot: DaemonEgressHealth = {
                checkedAt: now(),
                overall: summarizeOverallEgress(enginesResult),
                proxyConfigured: anyProxyConfigured,
                engines: enginesResult,
            };

            // Emit engine-scoped circuit-breaker / recovery signals to the server.
            let needsFastRecheck = false;
            for (const engine of targetEngines) {
                const sample = enginesResult[engine];
                if (!sample) continue;
                const failures = sample.consecutiveFailures ?? 0;
                if (sample.status === 'unreachable' || sample.status === 'region_restricted') {
                    trippedEngines.add(engine);
                    opts.onSignal?.({
                        kind: sample.status === 'region_restricted' ? 'region_restricted' : 'egress_unreachable',
                        engine,
                    });
                } else if (failures === 0) {
                    if (trippedEngines.delete(engine)) {
                        opts.onSignal?.({ kind: 'recovered', engine, scope: 'engine' });
                    }
                } else if (failures > 0 && failures < FAILURE_CONFIRM_THRESHOLD) {
                    needsFastRecheck = true;
                }
            }

            if (egressHealthShouldPublish(lastPublished, snapshot, heartbeatRepublishMs)) {
                lastPublished = snapshot;
                try {
                    await opts.publish(snapshot);
                } catch (err) {
                    logger.debug('[EGRESS] Failed to publish daemon egressHealth', err);
                }
            }

            if (needsFastRecheck && !stopped) {
                recheckTimer = setTimeout(() => {
                    recheckTimer = null;
                    void runCycle();
                }, recheckDelayMs);
                recheckTimer.unref?.();
            }
        } finally {
            inFlight = false;
            if (pendingRetrigger && !stopped) {
                pendingRetrigger = false;
                void runCycle();
            }
        }
    };

    const triggerNow = (triggerOpts?: { resetFailures?: boolean }) => {
        if (stopped) return;
        if (triggerOpts?.resetFailures) {
            consecutiveFailures.claude = 0;
            consecutiveFailures.codex = 0;
            consecutiveFailures.agy = 0;
        }
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
            debounceTimer = null;
            void runCycle();
        }, 500);
        debounceTimer.unref?.();
    };

    const unsubscribeConfig = (opts.subscribeConfigChange ?? onHostNetworkEgressChanged)(() => {
        triggerNow({ resetFailures: true });
    });

    if (initialDelayMs <= 0) {
        void runCycle();
    } else {
        initialTimer = setTimeout(() => {
            initialTimer = null;
            void runCycle();
        }, initialDelayMs);
        initialTimer.unref?.();
    }

    intervalTimer = setInterval(() => {
        void runCycle();
    }, intervalMs);
    intervalTimer.unref?.();

    return {
        stop: () => {
            stopped = true;
            if (initialTimer) clearTimeout(initialTimer);
            if (intervalTimer) clearInterval(intervalTimer);
            clearRecheck();
            if (debounceTimer) clearTimeout(debounceTimer);
            unsubscribeConfig();
        },
        triggerNow,
        getLatest: () => lastPublished,
    };
}
