import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { readNativeBundleResponseFile } from './nativeBundleAssets';
import { NATIVE_ID_RE, nativeResourceHubStore, type NativeViewerContext } from './nativeStore';
import type { ResourceHubActor } from './routes';

const APP_COOKIE_NAME = '__yulor_app_sid';
const APP_TICKET_QUERY_PARAM = '__yulor_ticket';
const APP_TICKET_TTL_MS = 60_000;
const APP_TICKET_MAX_ENTRIES = 4_096;
const APP_SESSION_TTL_SEC = 8 * 3600;
const PROXY_DNS_TIMEOUT_MS = 3_000;
const PROXY_TOTAL_TIMEOUT_MS = 25_000;
const PROXY_MAX_REQUEST_BODY_BYTES = 15 * 1024 * 1024;
const PROXY_MAX_RESPONSE_BYTES = 50 * 1024 * 1024;
const SUBDOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const DEFAULT_BLOCKED_UPSTREAM_PORTS = new Set<number>([
    22, 23, 25, 53, 110, 143, 389, 445, 636, 1080, 1081, 1433, 1521,
    2375, 2376, 3306, 5432, 6379, 7890, 7891, 7897, 7898, 7899,
    8765, 8766, 9090, 9091, 9200, 10808, 10809, 11211, 11455, 14242, 27017,
]);

const HOP_BY_HOP_HEADERS = new Set<string>([
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'proxy-connection',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
    'host',
    'content-length',
]);

const STRIPPED_UPSTREAM_RESPONSE_HEADERS = new Set<string>([
    ...HOP_BY_HOP_HEADERS,
    'content-security-policy',
    'content-security-policy-report-only',
    'x-frame-options',
    'set-cookie',
    'strict-transport-security',
    'cache-control',
    'pragma',
    'expires',
    'etag',
    'last-modified',
    'age',
]);

export interface ResolvedIsolatedAppsOrigin {
    /** Original normalized wildcard pattern, e.g. `https://*.apps.example.com`. */
    pattern: string;
    /** Apex origin (`https://apps.example.com`), used strictly for `/_apps-health`. */
    apexOrigin: string;
    protocol: 'http:' | 'https:';
    /** Base domain without wildcard (`apps.example.com`). */
    baseHostname: string;
    /** Base host including non-default port (`apps.example.com` or `apps.example.com:8443`). */
    baseHost: string;
    port: string;
    /** Computes the unique RFC 6454 browser origin for a single resource ID. */
    originForResource: (resourceId: string) => string;
}

export type ParsedIsolatedAppsHost =
    | { kind: 'apex'; host: string }
    | { kind: 'app'; subdomain: string; host: string; appOrigin: string };

/**
 * Deterministic, DNS-safe (RFC 1123, <=41 chars) subdomain label unique to one resource ID.
 * Ensures every hosted bundle and internal app runs in its own isolated browser Origin
 * (`https://<label>.apps.example.com/`), preventing cross-app JS/cookie/storage access.
 */
export function appSubdomainForResourceId(resourceId: string): string {
    const prefix = resourceId
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 28) || 'app';
    const hash = createHash('sha256').update(`yulor-app-origin-v1:${resourceId}`).digest('hex').slice(0, 12);
    return `${prefix}-${hash}`;
}

export function normalizeHostHeader(rawHost: string | undefined, fallbackProto: 'http:' | 'https:' = 'https:'): string {
    if (!rawHost) return '';
    const trimmed = rawHost.trim().toLowerCase();
    if (!trimmed || /[\s/\\@?]/.test(trimmed)) return '';
    try {
        const parsed = new URL(`${fallbackProto}//${trimmed}`);
        return parsed.host.toLowerCase();
    } catch {
        return '';
    }
}

/**
 * Resolves `LMC_RESOURCE_APPS_ORIGIN` in strict wildcard per-app origin format
 * (e.g., `https://*.apps.example.com` or `http://*.apps.local:4193`).
 *
 * Non-wildcard single-host origins are refused fail-closed because multiple apps on one shared
 * Origin cannot isolate cookies/DOM/fetch from one another (RFC 6265 Path is not a JS boundary).
 */
export function resolveIsolatedAppsOrigin(
    mainOrigin: string,
    rawAppsOrigin = process.env.LMC_RESOURCE_APPS_ORIGIN,
): ResolvedIsolatedAppsOrigin | null {
    const trimmed = (rawAppsOrigin ?? '').trim().replace(/\/+$/, '');
    if (!trimmed) return null;
    const match = /^(https?):\/\/\*\.([^/\s?#]+)$/i.exec(trimmed);
    if (!match) {
        console.error('[resourceHub] LMC_RESOURCE_APPS_ORIGIN must use wildcard per-app subdomain format (e.g. https://*.apps.example.com); isolated apps disabled');
        return null;
    }
    const protoRaw = match[1].toLowerCase();
    const baseHostRaw = match[2].toLowerCase();
    try {
        const apexUrl = new URL(`${protoRaw}://${baseHostRaw}`);
        const mainUrl = new URL(mainOrigin);
        if (apexUrl.protocol !== 'http:' && apexUrl.protocol !== 'https:') return null;
        if (apexUrl.username || apexUrl.password) return null;
        if (apexUrl.pathname !== '/' || apexUrl.search || apexUrl.hash) return null;
        const baseHostname = apexUrl.hostname.toLowerCase();
        const mainHostname = mainUrl.hostname.toLowerCase();
        // Reject raw IP addresses (wildcards require a DNS suffix) and reject sharing/enclosing main hostname.
        if (net.isIP(baseHostname.replace(/^\[|\]$/g, '')) || !baseHostname.includes('.')) {
            console.error('[resourceHub] LMC_RESOURCE_APPS_ORIGIN wildcard base must be a valid DNS domain; isolated apps disabled');
            return null;
        }
        if (baseHostname === mainHostname || mainHostname.endsWith(`.${baseHostname}`)) {
            console.error('[resourceHub] LMC_RESOURCE_APPS_ORIGIN must not match or enclose LMC_PUBLIC_ORIGIN; isolated apps disabled');
            return null;
        }
        const baseHost = apexUrl.host.toLowerCase();
        const protocol = apexUrl.protocol as 'http:' | 'https:';
        const port = apexUrl.port;
        return {
            pattern: `${protocol}//*.${baseHost}`,
            apexOrigin: apexUrl.origin,
            protocol,
            baseHostname,
            baseHost,
            port,
            originForResource: (resourceId: string) => `${protocol}//${appSubdomainForResourceId(resourceId)}.${baseHost}`,
        };
    } catch {
        return null;
    }
}

export function parseIsolatedAppsHost(
    req: Pick<FastifyRequest, 'headers'>,
    appsOrigin: ResolvedIsolatedAppsOrigin | null,
): ParsedIsolatedAppsHost | null {
    if (!appsOrigin) return null;
    const rawHost = typeof req.headers.host === 'string' ? req.headers.host : '';
    const incoming = normalizeHostHeader(rawHost, appsOrigin.protocol);
    if (!incoming) return null;
    if (incoming === appsOrigin.baseHost) {
        return { kind: 'apex', host: incoming };
    }
    const suffix = `.${appsOrigin.baseHost}`;
    if (incoming.endsWith(suffix)) {
        const label = incoming.slice(0, incoming.length - suffix.length);
        if (SUBDOMAIN_LABEL_RE.test(label)) {
            return {
                kind: 'app',
                subdomain: label,
                host: incoming,
                appOrigin: `${appsOrigin.protocol}//${incoming}`,
            };
        }
    }
    return null;
}

export function isIsolatedAppsHostRequest(
    req: Pick<FastifyRequest, 'headers'>,
    appsOrigin: ResolvedIsolatedAppsOrigin | null,
): boolean {
    return parseIsolatedAppsHost(req, appsOrigin) !== null;
}

export function isBlockedAppSubdomainPath(rawUrl: string | undefined): boolean {
    const pathOnly = (rawUrl || '/').split('?', 1)[0];
    return (
        pathOnly === '/health'
        || pathOnly === '/_apps-health'
        || pathOnly === '/v1'
        || pathOnly.startsWith('/v1/')
        || pathOnly === '/v2'
        || pathOnly.startsWith('/v2/')
        || pathOnly === '/socket.io'
        || pathOnly.startsWith('/socket.io/')
    );
}

export function isIsolatedAppsAllowedPath(
    rawUrl: string | undefined,
    hostKind: 'apex' | 'app' = 'app',
): boolean {
    const pathOnly = (rawUrl || '/').split('?', 1)[0];
    if (hostKind === 'apex') {
        return pathOnly === '/_apps-health';
    }
    return !isBlockedAppSubdomainPath(pathOnly);
}

function getLocalInterfaceIps(): Set<string> {
    const ips = new Set<string>(['127.0.0.1', '::1']);
    const ifaces = os.networkInterfaces();
    for (const entries of Object.values(ifaces)) {
        if (!entries) continue;
        for (const entry of entries) {
            ips.add(entry.address.toLowerCase());
        }
    }
    return ips;
}

function parseIpv4Parts(ip: string): [number, number, number, number] | null {
    const parts = ip.split('.');
    if (parts.length !== 4) return null;
    const nums = parts.map((p) => Number.parseInt(p, 10));
    if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    return nums as [number, number, number, number];
}

function isPrivateIntranetIpv4(parts: [number, number, number, number]): boolean {
    const [a, b] = parts;
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    // RFC 6598 CGNAT / Tailscale / internal overlay networks.
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
}

export function isBlockedProxyIp(
    rawIp: string,
    opts?: {
        allowLoopback?: boolean;
        allowPublicIps?: boolean;
        targetPort?: number;
        yulorPorts?: ReadonlySet<number>;
        localIps?: ReadonlySet<string>;
    },
): string | null {
    const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
    const zoneIdx = ip.indexOf('%');
    const cleanIp = zoneIdx >= 0 ? ip.slice(0, zoneIdx) : ip;
    const allowPublicIps = opts?.allowPublicIps ?? (process.env.LMC_INTERNAL_APP_ALLOW_PUBLIC_IPS === '1');

    // Recursively unwrap IPv4-mapped IPv6 (`::ffff:a.b.c.d` or hex form `::ffff:7f00:1`).
    if (cleanIp.startsWith('::ffff:')) {
        const tail = cleanIp.slice(7);
        if (net.isIPv4(tail)) {
            return isBlockedProxyIp(tail, opts);
        }
        const hexParts = tail.split(':');
        if (hexParts.length === 2) {
            const hi = Number.parseInt(hexParts[0], 16);
            const lo = Number.parseInt(hexParts[1], 16);
            if (Number.isInteger(hi) && Number.isInteger(lo) && hi >= 0 && hi <= 0xffff && lo >= 0 && lo <= 0xffff) {
                const v4 = `${(hi >>> 8) & 0xff}.${hi & 0xff}.${(lo >>> 8) & 0xff}.${lo & 0xff}`;
                return isBlockedProxyIp(v4, opts);
            }
        }
        return 'unsupported_ipv6_mapped';
    }

    if (net.isIPv4(cleanIp)) {
        const p = parseIpv4Parts(cleanIp);
        if (!p) return 'invalid_ip';
        const [a, b] = p;
        if (a === 0) return 'unspecified_network';
        if (a === 169 && b === 254) return 'link_local_metadata';
        if (a >= 224) return 'multicast_or_reserved';
        if (a === 127) {
            if (!opts?.allowLoopback) return 'loopback_blocked';
        } else if (!allowPublicIps && !isPrivateIntranetIpv4(p)) {
            return 'public_ip_blocked';
        }
    } else if (net.isIPv6(cleanIp)) {
        if (cleanIp === '::' || cleanIp === '0:0:0:0:0:0:0:0') return 'unspecified_network';
        if (cleanIp === '::1') {
            if (!opts?.allowLoopback) return 'loopback_blocked';
        } else {
            if (/^fe[89ab][0-9a-f]:/i.test(cleanIp)) return 'link_local_metadata';
            if (/^ff[0-9a-f]{2}:/i.test(cleanIp)) return 'multicast_or_reserved';
            if (!allowPublicIps && !/^f[cd][0-9a-f]{2}:/i.test(cleanIp)) {
                return 'public_ip_blocked';
            }
        }
    } else {
        return 'invalid_ip';
    }

    if (opts?.localIps?.has(cleanIp) && opts.targetPort && opts.yulorPorts?.has(opts.targetPort)) {
        return 'yulor_self_port_blocked';
    }
    return null;
}

/**
 * Parses `LMC_INTERNAL_APP_ALLOWED_HOSTS` (comma-separated entries of `hostname`, `hostname:port`,
 * `http(s)://hostname[:port]`, or a single-label sandbox prefix wildcard such as `yulor-app-*:8080`)
 * governing which upstream intranet targets non-admin members are authorized to register as
 * `internal_app` reverse-proxy resources.
 */
export function parseInternalAppAllowedHosts(
    raw = process.env.LMC_INTERNAL_APP_ALLOWED_HOSTS,
): Array<{ protocol?: 'http:' | 'https:'; hostname?: string; hostnamePrefix?: string; port?: number }> {
    if (!raw?.trim()) return [];
    const rules: Array<{ protocol?: 'http:' | 'https:'; hostname?: string; hostnamePrefix?: string; port?: number }> = [];
    for (const part of raw.split(',')) {
        const trimmed = part.trim().toLowerCase();
        if (!trimmed) continue;
        try {
            const hasProto = /^https?:\/\//i.test(trimmed);
            // Capture an explicit `:port` from the raw entry before `new URL()` strips default ports (:80 / :443).
            const explicitMatch = /^(?:https?:\/\/)?(?:\[[^\]]+\]|[^:/\s?#]+)(?::(\d+))?$/i.exec(trimmed);
            if (!explicitMatch) continue;
            const explicitPortRaw = explicitMatch[1];
            const explicitPort = explicitPortRaw !== undefined ? Number.parseInt(explicitPortRaw, 10) : undefined;
            if (explicitPort !== undefined && (!Number.isInteger(explicitPort) || explicitPort < 1 || explicitPort > 65535)) {
                continue;
            }
            const protoMatch = hasProto ? /^(https?:)\/\//i.exec(trimmed) : null;
            const protocol = protoMatch ? (protoMatch[1].toLowerCase() as 'http:' | 'https:') : undefined;
            const withoutProto = hasProto ? trimmed.replace(/^https?:\/\//i, '') : trimmed;
            const hostPart = explicitPortRaw !== undefined ? withoutProto.slice(0, -(explicitPortRaw.length + 1)) : withoutProto;
            // Support strictly single-label sandbox container prefix wildcards (e.g. `yulor-app-*`, minimum 3-char prefix ending in `-` or alnum, no dots).
            if (hostPart.endsWith('*')) {
                const prefix = hostPart.slice(0, -1);
                if (!/^[a-z0-9][a-z0-9-]{1,30}-$/.test(prefix)) {
                    continue;
                }
                rules.push({
                    ...(protocol ? { protocol } : {}),
                    hostnamePrefix: prefix,
                    ...(explicitPort !== undefined ? { port: explicitPort } : {}),
                });
                continue;
            }
            const parsed = new URL(hasProto ? trimmed : `http://${trimmed}`);
            if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
                continue;
            }
            const hostname = parsed.hostname.toLowerCase();
            if (!hostname) continue;
            rules.push({
                ...(protocol ? { protocol } : {}),
                hostname,
                ...(explicitPort !== undefined ? { port: explicitPort } : {}),
            });
        } catch {
            // Skip malformed entry fail-closed
        }
    }
    return rules;
}

const SAFE_SANDBOX_SLUG_SUFFIX_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

/**
 * Authorizes an `internal_app` upstream target:
 * - Resource Hub / system admins may register any non-blocked intranet host/port.
 * - Non-admin members may ONLY register targets explicitly matching the admin-maintained
 *   `LMC_INTERNAL_APP_ALLOWED_HOSTS` allowlist (default empty => admin-only fail-closed).
 */
export function checkInternalAppTargetAuthorization(
    url: URL,
    port: number,
    opts: { isAdmin: boolean; allowedHostsRaw?: string },
): { ok: true } | { ok: false; status: number; code: string; message: string } {
    if (opts.isAdmin) {
        return { ok: true };
    }
    const rules = parseInternalAppAllowedHosts(opts.allowedHostsRaw);
    if (rules.length === 0) {
        return {
            ok: false,
            status: 403,
            code: 'internal_app_admin_only',
            message: '登记或修改内网应用代理地址需由资源中心管理员操作（或联系管理员将目标主机加入白名单）',
        };
    }
    const host = url.hostname.toLowerCase();
    const matched = rules.some((rule) => {
        if (rule.protocol !== undefined && rule.protocol !== url.protocol) return false;
        if (rule.port !== undefined && rule.port !== port) return false;
        if (rule.hostname !== undefined) return rule.hostname === host;
        if (rule.hostnamePrefix !== undefined) {
            if (!host.startsWith(rule.hostnamePrefix) || host.includes('.')) return false;
            const suffix = host.slice(rule.hostnamePrefix.length);
            return SAFE_SANDBOX_SLUG_SUFFIX_RE.test(suffix);
        }
        return false;
    });
    if (!matched) {
        return {
            ok: false,
            status: 403,
            code: 'upstream_host_not_allowed',
            message: '该内网应用目标地址不在管理员授权白名单内，请联系管理员登记或开放白名单',
        };
    }
    return { ok: true };
}

export function validateInternalAppUpstreamUrl(
    rawUrl: string | undefined,
    opts?: { allowLoopback?: boolean; allowPublicIps?: boolean; yulorPort?: number },
): { ok: true; url: URL; port: number } | { ok: false; code: string; message: string } {
    if (!rawUrl?.trim()) {
        return { ok: false, code: 'invalid_url', message: '请填写有效的内网应用地址（http:// 或 https://）' };
    }
    let parsed: URL;
    try {
        parsed = new URL(rawUrl.trim());
    } catch {
        return { ok: false, code: 'invalid_url', message: '内网应用地址格式无效' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { ok: false, code: 'invalid_url', message: '内网应用仅支持 http:// 或 https:// 协议' };
    }
    if (parsed.username || parsed.password) {
        return { ok: false, code: 'invalid_url', message: '内网应用地址不可包含账号密码' };
    }
    if (parsed.href.length > 2048) {
        return { ok: false, code: 'invalid_url', message: '内网应用地址过长' };
    }
    const hostname = parsed.hostname.toLowerCase();
    const allowLoopback = opts?.allowLoopback ?? (process.env.LMC_RESOURCE_APP_ALLOW_LOOPBACK === '1');
    if (!allowLoopback && (hostname === 'localhost' || hostname.endsWith('.localhost'))) {
        return { ok: false, code: 'upstream_host_blocked', message: '禁止将本机回环地址登记为内网应用上游' };
    }
    const port = parsed.port ? Number.parseInt(parsed.port, 10) : (parsed.protocol === 'https:' ? 443 : 80);
    const yulorPort = opts?.yulorPort ?? Number.parseInt(process.env.PORT || '4193', 10);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        return { ok: false, code: 'invalid_port', message: '内网应用端口无效' };
    }
    if (DEFAULT_BLOCKED_UPSTREAM_PORTS.has(port) || (Number.isInteger(yulorPort) && port === yulorPort)) {
        return { ok: false, code: 'upstream_port_blocked', message: `端口 ${port} 属于受保护基础设施端口，禁止通过应用网关代理` };
    }
    const yulorPorts = new Set<number>([80, 443, 11455, ...(Number.isInteger(yulorPort) ? [yulorPort] : [])]);
    if (net.isIP(hostname.replace(/^\[|\]$/g, ''))) {
        const ipErr = isBlockedProxyIp(hostname, {
            allowLoopback,
            allowPublicIps: opts?.allowPublicIps,
            targetPort: port,
            yulorPorts,
            localIps: getLocalInterfaceIps(),
        });
        if (ipErr) {
            return {
                ok: false,
                code: 'upstream_host_blocked',
                message: ipErr === 'public_ip_blocked'
                    ? '内网应用禁止代理公网地址（仅允许内网私网地址或隔离沙箱容器）'
                    : '目标主机地址受安全策略限制，无法作为内网应用上游',
            };
        }
    }
    return { ok: true, url: parsed, port };
}

async function resolvePinnedUpstreamAddresses(
    hostname: string,
    port: number,
    opts: { allowLoopback: boolean; yulorPorts: ReadonlySet<number>; deadlineMs: number },
): Promise<Array<{ address: string; family: 4 | 6 }>> {
    const cleanHost = hostname.replace(/^\[|\]$/g, '');
    const localIps = getLocalInterfaceIps();
    const ipFamily = net.isIP(cleanHost);
    if (ipFamily === 4 || ipFamily === 6) {
        const reason = isBlockedProxyIp(cleanHost, {
            allowLoopback: opts.allowLoopback,
            targetPort: port,
            yulorPorts: opts.yulorPorts,
            localIps,
        });
        if (reason) throw new Error(`blocked_ip:${reason}`);
        return [{ address: cleanHost, family: ipFamily }];
    }

    const remaining = Math.max(50, Math.min(PROXY_DNS_TIMEOUT_MS, opts.deadlineMs - Date.now()));
    const records = await new Promise<dns.LookupAddress[]>((resolveDone, rejectDone) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (!settled) {
                settled = true;
                rejectDone(new Error('dns_timeout'));
            }
        }, remaining);
        dns.lookup(cleanHost, { all: true, verbatim: true }, (err, list) => {
            clearTimeout(timer);
            if (settled) return;
            settled = true;
            if (err || !Array.isArray(list) || list.length === 0) {
                rejectDone(err ?? new Error('dns_empty'));
                return;
            }
            resolveDone(list);
        });
    });

    const valid: Array<{ address: string; family: 4 | 6 }> = [];
    for (const rec of records) {
        const reason = isBlockedProxyIp(rec.address, {
            allowLoopback: opts.allowLoopback,
            targetPort: port,
            yulorPorts: opts.yulorPorts,
            localIps,
        });
        if (reason) {
            throw new Error(`blocked_ip:${reason}`);
        }
        if (rec.family === 4 || rec.family === 6) {
            valid.push({ address: rec.address, family: rec.family });
        }
    }
    if (valid.length === 0) throw new Error('dns_empty');
    return valid;
}

/**
 * Node 22 & Node 26 compatible custom `lookup` callback pinning a single pre-validated IP.
 * Handles both `{ all: true }` (Node 26 default happy-eyeballs path) and single-address form.
 */
export function makePinnedLookup(pinned: { address: string; family: 4 | 6 }): NonNullable<http.RequestOptions['lookup']> {
    return ((
        _hostname: string,
        options: dns.LookupOptions | ((err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void),
        callback?: (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void,
    ) => {
        const cb = typeof options === 'function' ? options : callback;
        const all = typeof options === 'object' && options !== null && options.all === true;
        if (!cb) return;
        if (all) {
            cb(null, [{ address: pinned.address, family: pinned.family }]);
        } else {
            cb(null, pinned.address, pinned.family);
        }
    }) as NonNullable<http.RequestOptions['lookup']>;
}

interface AppLaunchTicket {
    accountId: string;
    resourceId: string;
    expiresAt: number;
}

interface AppSessionPayload {
    sub: string;
    rid: string;
    iat: number;
    exp: number;
}

function parseCookieHeader(raw: string | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    if (!raw) return out;
    for (const part of raw.split(';')) {
        const eq = part.indexOf('=');
        if (eq <= 0) continue;
        const name = part.slice(0, eq).trim();
        const value = part.slice(eq + 1).trim();
        if (name) out[name] = value;
    }
    return out;
}

function filterForwardedCookieHeader(raw: string | undefined): string | undefined {
    if (!raw) return undefined;
    const kept: string[] = [];
    for (const part of raw.split(';')) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        const eq = trimmed.indexOf('=');
        const name = (eq > 0 ? trimmed.slice(0, eq) : trimmed).trim().toLowerCase();
        if (!name || name === APP_COOKIE_NAME || name === 'lmc_session') continue;
        kept.push(trimmed);
    }
    return kept.length > 0 ? kept.join('; ') : undefined;
}

function sanitizeRelativeNextPath(raw: string | undefined): string {
    const trimmed = (raw ?? '').trim();
    if (!trimmed || !trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\') || /[\r\n]/.test(trimmed)) {
        return '/';
    }
    if (isBlockedAppSubdomainPath(trimmed)) {
        return '/';
    }
    return trimmed;
}

function stripTicketFromRawUrl(rawUrl: string): string {
    try {
        const parsed = new URL(rawUrl, 'http://app.invalid');
        parsed.searchParams.delete(APP_TICKET_QUERY_PARAM);
        const qs = parsed.searchParams.toString();
        return `${parsed.pathname}${qs ? `?${qs}` : ''}`;
    } catch {
        return '/';
    }
}

function escapeHtml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function renderStatusHtml(title: string, message: string, backUrl: string): string {
    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f5f5f7; color: #18181b; display: grid; place-items: center; min-height: 100vh; padding: 24px; box-sizing: border-box; }
  .card { max-width: 440px; width: 100%; background: #ffffff; border: 1px solid #e4e4e7; border-radius: 16px; padding: 24px; box-shadow: 0 8px 30px rgba(0,0,0,0.06); }
  h1 { margin: 0 0 10px; font-size: 18px; }
  p { margin: 0 0 18px; font-size: 14px; line-height: 1.6; color: #52525b; }
  a { display: inline-block; text-decoration: none; font-size: 13px; font-weight: 600; padding: 8px 14px; border-radius: 999px; background: #18181b; color: #ffffff; }
</style>
</head>
<body>
  <div class="card">
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
    <a href="${escapeHtml(backUrl)}">返回资源中心</a>
  </div>
</body>
</html>`;
}

async function readRawRequestBody(
    raw: http.IncomingMessage,
    maxBytes: number,
    deadlineMs: number,
): Promise<{ ok: true; body: Buffer } | { ok: false; status: number; code: string; message: string }> {
    return new Promise((resolveDone) => {
        const chunks: Buffer[] = [];
        let total = 0;
        let settled = false;
        const finish = (res: { ok: true; body: Buffer } | { ok: false; status: number; code: string; message: string }) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            raw.off('data', onData);
            raw.off('end', onEnd);
            raw.off('error', onErr);
            raw.off('aborted', onAborted);
            resolveDone(res);
        };
        const remaining = Math.max(50, deadlineMs - Date.now());
        const timer = setTimeout(() => finish({ ok: false, status: 408, code: 'request_timeout', message: '请求体读取超时' }), remaining);
        const onData = (chunk: Buffer | string) => {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            total += buf.length;
            if (total > maxBytes) {
                finish({ ok: false, status: 413, code: 'request_too_large', message: '请求体超过代理上限' });
                return;
            }
            chunks.push(buf);
        };
        const onEnd = () => finish({ ok: true, body: Buffer.concat(chunks) });
        const onErr = () => finish({ ok: false, status: 400, code: 'request_read_error', message: '读取请求体失败' });
        const onAborted = () => finish({ ok: false, status: 499, code: 'client_closed', message: '客户端已断开' });
        raw.on('data', onData);
        raw.on('end', onEnd);
        raw.on('error', onErr);
        raw.on('aborted', onAborted);
    });
}

export interface IsolatedAppsDeps {
    mainOrigin: string;
    appsOriginRaw?: string;
    loadActor: (accountId: string, tokenKind: string) => Promise<ResourceHubActor | null>;
    verifyMainSessionCookie?: (req: FastifyRequest) => Promise<ResourceHubActor | null>;
    nativeStore?: typeof nativeResourceHubStore;
    allowLoopbackUpstream?: boolean;
    now?: () => number;
}

export interface IsolatedAppsController {
    appsOrigin: ResolvedIsolatedAppsOrigin | null;
    issueLaunchTicket: (accountId: string, resourceId: string, nextPath?: string) => {
        launchUrl: string;
        directUrl: string;
        expiresAt: number;
    } | null;
    directUrlForResource: (resourceId: string) => string | undefined;
}

export function registerIsolatedAppsRoutes(
    app: FastifyInstance,
    deps: IsolatedAppsDeps,
): IsolatedAppsController {
    const appsOrigin = resolveIsolatedAppsOrigin(deps.mainOrigin, deps.appsOriginRaw);
    const store = deps.nativeStore ?? nativeResourceHubStore;
    const now = deps.now ?? (() => Date.now());
    const tickets = new Map<string, AppLaunchTicket>();

    let signingKey: Buffer | null = null;
    const getSigningKey = (): Buffer => {
        if (!signingKey) {
            const seed = process.env.LMC_RESOURCE_APP_SECRET || process.env.HANDY_MASTER_SECRET;
            signingKey = seed
                ? createHmac('sha256', seed).update('yulor-resource-app-cookie-v1').digest()
                : randomBytes(32);
        }
        return signingKey;
    };

    function sweepTickets(ts: number): void {
        for (const [k, v] of tickets) {
            if (v.expiresAt <= ts) tickets.delete(k);
        }
        while (tickets.size >= APP_TICKET_MAX_ENTRIES) {
            const oldest = tickets.keys().next().value;
            if (oldest === undefined) break;
            tickets.delete(oldest);
        }
    }

    function issueLaunchTicket(accountId: string, resourceId: string, nextPath?: string) {
        if (!appsOrigin) return null;
        const ts = now();
        sweepTickets(ts);
        const token = randomBytes(24).toString('base64url');
        const expiresAt = ts + APP_TICKET_TTL_MS;
        tickets.set(token, { accountId, resourceId, expiresAt });
        const appOrigin = appsOrigin.originForResource(resourceId);
        const safeNext = sanitizeRelativeNextPath(nextPath);
        const sepChar = safeNext.includes('?') ? '&' : '?';
        return {
            launchUrl: `${appOrigin}${safeNext}${sepChar}${APP_TICKET_QUERY_PARAM}=${encodeURIComponent(token)}`,
            directUrl: `${appOrigin}/`,
            expiresAt,
        };
    }

    function signAppCookie(accountId: string, resourceId: string, ts: number): string {
        const iat = Math.floor(ts / 1000);
        const payload: AppSessionPayload = { sub: accountId, rid: resourceId, iat, exp: iat + APP_SESSION_TTL_SEC };
        const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
        const sig = createHmac('sha256', getSigningKey()).update(`v1.${encoded}`).digest('base64url');
        return `v1.${encoded}.${sig}`;
    }

    function verifyAppCookie(rawToken: string | undefined, expectedResourceId: string, ts: number): AppSessionPayload | null {
        if (!rawToken || !rawToken.startsWith('v1.')) return null;
        const parts = rawToken.split('.');
        if (parts.length !== 3) return null;
        const [, encoded, sig] = parts;
        const expectedSig = createHmac('sha256', getSigningKey()).update(`v1.${encoded}`).digest('base64url');
        const a = Buffer.from(sig, 'utf8');
        const b = Buffer.from(expectedSig, 'utf8');
        if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
        try {
            const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<AppSessionPayload>;
            if (typeof parsed.sub !== 'string' || !parsed.sub) return null;
            if (parsed.rid !== expectedResourceId) return null;
            if (typeof parsed.exp !== 'number' || parsed.exp <= Math.floor(ts / 1000)) return null;
            return parsed as AppSessionPayload;
        } catch {
            return null;
        }
    }

    // Host-only cookie (no `Domain=` attribute) scoped strictly to this single app's subdomain Origin.
    function formatAppSetCookie(value: string, maxAgeSec: number): string {
        const secure = appsOrigin?.protocol === 'https:' ? '; Secure' : '';
        return `${APP_COOKIE_NAME}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`;
    }

    async function loadLiveAuthorizedResource(accountId: string, resourceId: string) {
        const actor = await deps.loadActor(accountId, 'web').catch(() => null);
        if (!actor || !actor.enabled || actor.approvalPending || actor.isGroupBot) {
            return { ok: false as const, status: 403 as const, reason: 'account_blocked' };
        }
        const viewer: NativeViewerContext = {
            accountId: actor.id,
            role: actor.role,
            isExecutive: actor.role === 'admin' || actor.role === 'executive' || actor.executiveBriefing === true,
            isResourceHubAdmin: actor.role === 'admin' || actor.resourceHubAdmin === true,
        };
        const found = store.getResourceForViewer(resourceId, viewer);
        if (!found) {
            return { ok: false as const, status: 403 as const, reason: 'forbidden' };
        }
        if (found.record.archived && !found.client.canEdit) {
            return { ok: false as const, status: 404 as const, reason: 'archived' };
        }
        if (found.record.kind !== 'hosted_bundle' && found.record.kind !== 'internal_app') {
            return { ok: false as const, status: 404 as const, reason: 'not_an_app' };
        }
        return { ok: true as const, actor, found };
    }

    function applyIsolatedAppHeaders(reply: FastifyReply): void {
        reply.removeHeader('X-Frame-Options');
        reply.header('Content-Security-Policy', `frame-ancestors 'self' ${deps.mainOrigin}`);
        reply.header('X-Content-Type-Options', 'nosniff');
        reply.header('Referrer-Policy', 'no-referrer');
        // Always prevent browser/shared-proxy caching of ACL-gated app resources so revoked users cannot read cached assets.
        reply.header('Cache-Control', 'private, no-store');
        reply.header('Pragma', 'no-cache');
    }

    // 1. Main-origin browser SSO launch bridge (when a user opens a shared per-app subdomain link directly)
    app.get('/v1/lmc/resource-hub/apps/:id/launch', async (req, reply) => {
        if (!appsOrigin) {
            return reply.code(404).type('text/html; charset=utf-8').send(
                renderStatusHtml('独立应用域名未启用', '当前站点尚未配置独立应用托管泛域名。', `${deps.mainOrigin}/resources`),
            );
        }
        const id = String((req.params as { id?: string })?.id ?? '').trim();
        if (!NATIVE_ID_RE.test(id)) {
            return reply.code(400).type('text/html; charset=utf-8').send(
                renderStatusHtml('应用地址无效', '请检查应用链接是否完整。', `${deps.mainOrigin}/resources`),
            );
        }
        const q = (req.query ?? {}) as { next?: string };
        const safeNext = sanitizeRelativeNextPath(typeof q.next === 'string' ? q.next : '/');
        const actor = deps.verifyMainSessionCookie ? await deps.verifyMainSessionCookie(req).catch(() => null) : null;
        if (!actor || !actor.enabled || actor.approvalPending) {
            const loginTarget = `${deps.mainOrigin}/resources/${encodeURIComponent(id)}`;
            return reply.redirect(loginTarget, 302);
        }
        const authz = await loadLiveAuthorizedResource(actor.id, id);
        if (!authz.ok) {
            reply.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
            return reply.code(authz.status).type('text/html; charset=utf-8').send(
                renderStatusHtml(
                    authz.status === 404 ? '应用不可用' : '暂无访问权限',
                    authz.status === 404
                        ? '该应用不存在或已归档。'
                        : '你当前没有访问该内部项目的权限，请联系发布者在资源中心为你开放阅读权限。',
                    `${deps.mainOrigin}/resources`,
                ),
            );
        }
        const issued = issueLaunchTicket(actor.id, id, safeNext);
        if (!issued) {
            return reply.code(503).send({ error: 'apps_origin_unavailable' });
        }
        reply.header('Cache-Control', 'no-store');
        return reply.redirect(issued.launchUrl, 302);
    });

    // 2. Isolated per-app subdomain + apex health request interceptor (`onRequest` short-circuit).
    // Running directly in `onRequest` guarantees zero collision with `@fastify/static` (`/*`) and
    // guarantees no main-origin API/static route can ever execute for any isolated app host request.
    async function handleAppSubdomainRequest(
        req: FastifyRequest,
        reply: FastifyReply,
        parsedHost: Extract<ParsedIsolatedAppsHost, { kind: 'app' }>,
    ): Promise<FastifyReply> {
        const rawUrl = req.raw.url || '/';
        if (isBlockedAppSubdomainPath(rawUrl)) {
            return reply.code(404).send({ error: 'not_found' });
        }

        const rawOriginHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
        if (
            rawOriginHeader
            && rawOriginHeader !== parsedHost.appOrigin
            && req.method !== 'GET'
            && req.method !== 'HEAD'
            && req.method !== 'OPTIONS'
        ) {
            return reply.code(403).send({ error: 'invalid_origin', message: '跨源写请求已被拦截' });
        }

        const id = store.findResourceIdByAppSubdomain(parsedHost.subdomain, appSubdomainForResourceId);
        if (!id || !NATIVE_ID_RE.test(id)) {
            return reply.code(404).send({ error: 'app_not_found' });
        }

        const ts = now();
        let parsedReqUrl: URL;
        try {
            parsedReqUrl = new URL(rawUrl, parsedHost.appOrigin);
        } catch {
            return reply.code(400).send({ error: 'invalid_url' });
        }
        const ticketParam = (parsedReqUrl.searchParams.get(APP_TICKET_QUERY_PARAM) ?? '').trim();
        if (ticketParam) {
            sweepTickets(ts);
            const ticket = tickets.get(ticketParam);
            tickets.delete(ticketParam); // Always single-use before any await!
            if (!ticket || ticket.resourceId !== id || ticket.expiresAt <= ts) {
                reply.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
                return reply.code(401).type('text/html; charset=utf-8').send(
                    renderStatusHtml('启动凭证已失效', '一次性访问凭证已过期或已被使用，请重新打开。', `${deps.mainOrigin}/resources/${encodeURIComponent(id)}`),
                );
            }
            const authz = await loadLiveAuthorizedResource(ticket.accountId, id);
            if (!authz.ok) {
                reply.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
                return reply.code(authz.status).type('text/html; charset=utf-8').send(
                    renderStatusHtml('暂无访问权限', '当前账号无权访问该应用，请联系发布者确认权限。', `${deps.mainOrigin}/resources`),
                );
            }
            const cookieVal = signAppCookie(ticket.accountId, id, ts);
            reply.header('Set-Cookie', formatAppSetCookie(cookieVal, APP_SESSION_TTL_SEC));
            reply.header('Cache-Control', 'private, no-store');
            const cleanUrl = stripTicketFromRawUrl(rawUrl);
            return reply.redirect(cleanUrl.startsWith('/') ? cleanUrl : '/', 302);
        }

        const cookies = parseCookieHeader(req.headers.cookie);
        const session = verifyAppCookie(cookies[APP_COOKIE_NAME], id, ts);
        if (!session) {
            const accept = String(req.headers.accept ?? '');
            if ((req.method === 'GET' || req.method === 'HEAD') && (accept.includes('text/html') || !accept.includes('application/json'))) {
                const nextSafe = sanitizeRelativeNextPath(`${parsedReqUrl.pathname}${parsedReqUrl.search}`);
                const launchBridge = `${deps.mainOrigin}/v1/lmc/resource-hub/apps/${encodeURIComponent(id)}/launch?next=${encodeURIComponent(nextSafe)}`;
                reply.header('Cache-Control', 'private, no-store');
                return reply.redirect(launchBridge, 302);
            }
            return reply.code(401).send({ error: 'app_session_expired', message: '应用访问会话已失效，请刷新页面重新认证' });
        }

        const authz = await loadLiveAuthorizedResource(session.sub, id);
        if (!authz.ok) {
            reply.header('Set-Cookie', formatAppSetCookie('', 0));
            reply.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
            return reply.code(authz.status).type('text/html; charset=utf-8').send(
                renderStatusHtml(
                    authz.status === 404 ? '应用已下线或归档' : '访问权限已变更',
                    authz.status === 404
                        ? '该应用已被删除或归档。'
                        : '你当前不再拥有该应用的访问权限。',
                    `${deps.mainOrigin}/resources`,
                ),
            );
        }

        const record = authz.found.record;
        const rawPathOnly = rawUrl.split('?', 1)[0].split('#', 1)[0];
        const subPath = parsedReqUrl.pathname.replace(/^\/+/, '');

        if (record.kind === 'hosted_bundle') {
            if (req.method !== 'GET' && req.method !== 'HEAD') {
                return reply.code(405).send({ error: 'method_not_allowed' });
            }
            if (!record.bundleId) {
                return reply.code(404).send({ error: 'bundle_missing' });
            }
            let decodedSubPath = '';
            const rawTrimmed = rawPathOnly.replace(/^\/+/, '');
            if (rawTrimmed) {
                const decodedSegments: string[] = [];
                for (const seg of rawTrimmed.split('/')) {
                    if (!seg) continue;
                    let dec: string;
                    try {
                        dec = decodeURIComponent(seg);
                    } catch {
                        return reply.code(400).send({ error: 'invalid_path_encoding' });
                    }
                    if (!dec || dec === '.' || dec === '..' || dec.includes('/') || dec.includes('\\') || dec.includes('\0')) {
                        return reply.code(400).send({ error: 'invalid_path_segment' });
                    }
                    decodedSegments.push(dec);
                }
                decodedSubPath = decodedSegments.join('/');
            }
            const accept = String(req.headers.accept ?? '');
            const allowSpaFallback = accept.includes('text/html') || !decodedSubPath;
            // Per-app subdomain serves natively at root `/`: zero HTML/CSS path rewriting needed.
            const file = readNativeBundleResponseFile(record.bundleId, decodedSubPath, {
                allowSpaFallback,
                appPrefix: '',
            });
            if (!file) {
                return reply.code(404).send({ error: 'file_not_found' });
            }
            applyIsolatedAppHeaders(reply);
            reply.header('Content-Type', file.contentType);
            if (req.method === 'HEAD') {
                reply.header('Content-Length', String(file.bytes.length));
                return reply.code(200).send();
            }
            return reply.code(200).send(file.bytes);
        }

        // `internal_app`: SSRF-safe reverse proxy to registered intranet HTTP(S) service.
        const yulorPort = Number.parseInt(process.env.PORT || '4193', 10);
        const allowLoopback = deps.allowLoopbackUpstream ?? (process.env.LMC_RESOURCE_APP_ALLOW_LOOPBACK === '1');
        const validated = validateInternalAppUpstreamUrl(record.url, { allowLoopback, yulorPort });
        if (!validated.ok) {
            return reply.code(502).send({ error: validated.code, message: validated.message });
        }
        const upstreamBase = validated.url;
        const deadlineMs = Date.now() + PROXY_TOTAL_TIMEOUT_MS;
        const yulorPorts = new Set<number>([80, 443, 11455, ...(Number.isInteger(yulorPort) ? [yulorPort] : [])]);

        let pinnedList: Array<{ address: string; family: 4 | 6 }>;
        try {
            pinnedList = await resolvePinnedUpstreamAddresses(upstreamBase.hostname, validated.port, {
                allowLoopback,
                yulorPorts,
                deadlineMs,
            });
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'upstream_dns_failed';
            const status = msg.startsWith('blocked_ip:') ? 403 : 502;
            return reply.code(status).send({ error: 'upstream_unreachable', message: '内网应用目标主机校验失败或无法解析' });
        }

        const isClientGone = () => Boolean(
            req.raw.aborted
            || reply.raw.destroyed
            || reply.raw.writableEnded
            || req.socket?.destroyed,
        );
        if (isClientGone()) {
            return reply.code(499).send();
        }

        const basePath = upstreamBase.pathname.replace(/\/+$/, '');
        const cleanSub = subPath.replace(/^\/+/, '');
        const qIdx = rawUrl.indexOf('?');
        const rawQuery = qIdx >= 0 ? rawUrl.slice(qIdx) : '';
        const upstreamPathname = `${basePath}/${cleanSub}`.replace(/\/{2,}/g, '/');
        const upstreamPath = `${upstreamPathname}${rawQuery}`;
        const actualUpstreamRequestUrl = new URL(upstreamPath, upstreamBase.origin);

        let reqBody: Buffer | undefined;
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            const bodyRes = await readRawRequestBody(req.raw, PROXY_MAX_REQUEST_BODY_BYTES, deadlineMs);
            if (!bodyRes.ok) {
                return reply.code(bodyRes.status).send({ error: bodyRes.code, message: bodyRes.message });
            }
            reqBody = bodyRes.body;
        }

        const forwardHeaders: Record<string, string | string[]> = {};
        for (const [k, v] of Object.entries(req.headers)) {
            if (v === undefined) continue;
            const lower = k.toLowerCase();
            if (HOP_BY_HOP_HEADERS.has(lower)) continue;
            if (lower === 'cookie') {
                const filtered = filterForwardedCookieHeader(Array.isArray(v) ? v.join('; ') : v);
                if (filtered) forwardHeaders.cookie = filtered;
                continue;
            }
            if (lower === 'origin' || lower === 'referer') continue;
            forwardHeaders[lower] = v;
        }
        forwardHeaders.host = upstreamBase.host;
        forwardHeaders['x-forwarded-proto'] = appsOrigin!.protocol.slice(0, -1);
        forwardHeaders['x-yulor-user-id'] = authz.actor.id;
        forwardHeaders['x-yulor-user-name'] = encodeURIComponent(authz.actor.displayName);
        if (reqBody && reqBody.length > 0) {
            forwardHeaders['content-length'] = String(reqBody.length);
        }

        const transport = upstreamBase.protocol === 'https:' ? https : http;

        type ProxySuccess = { status: number; headers: http.IncomingHttpHeaders; body: Buffer };
        type ProxyFailure = { errorStatus: number; errorCode: string; errorMessage: string };

        const attemptProxy = (pinned: { address: string; family: 4 | 6 }): Promise<{ ok: true; value: ProxySuccess } | { ok: false; retryable: boolean; err: Error }> => {
            if (isClientGone()) {
                return Promise.resolve({ ok: false, retryable: false, err: new Error('client_disconnected') });
            }
            const remainingMs = deadlineMs - Date.now();
            if (remainingMs <= 10) {
                return Promise.resolve({ ok: false, retryable: false, err: new Error('upstream_timeout') });
            }
            return new Promise((resolveAttempt) => {
                let connected = false;
                let settled = false;
                let upstreamReq: http.ClientRequest | null = null;
                let deadlineTimer: NodeJS.Timeout | null = null;
                const onClientClose = () => {
                    if (!settled && isClientGone()) {
                        upstreamReq?.destroy(new Error('client_disconnected'));
                    }
                };
                const finish = (outcome: { ok: true; value: ProxySuccess } | { ok: false; retryable: boolean; err: Error }) => {
                    if (settled) return;
                    settled = true;
                    if (deadlineTimer) {
                        clearTimeout(deadlineTimer);
                        deadlineTimer = null;
                    }
                    req.raw.off('aborted', onClientClose);
                    reply.raw.off('close', onClientClose);
                    resolveAttempt(outcome);
                };

                // Enforce absolute total proxy deadline even against slow-dripping upstreams.
                deadlineTimer = setTimeout(() => {
                    upstreamReq?.destroy(new Error('upstream_timeout'));
                    finish({ ok: false, retryable: false, err: new Error('upstream_timeout') });
                }, remainingMs);

                req.raw.on('aborted', onClientClose);
                reply.raw.on('close', onClientClose);

                upstreamReq = transport.request(
                    {
                        protocol: upstreamBase.protocol,
                        hostname: upstreamBase.hostname,
                        port: validated.port,
                        path: upstreamPath,
                        method: req.method,
                        headers: forwardHeaders,
                        agent: false,
                        family: pinned.family,
                        lookup: makePinnedLookup(pinned),
                        timeout: remainingMs,
                    },
                    (upstreamRes) => {
                        connected = true;
                        const chunks: Buffer[] = [];
                        let totalBytes = 0;
                        upstreamRes.on('data', (chunk: Buffer) => {
                            totalBytes += chunk.length;
                            if (totalBytes > PROXY_MAX_RESPONSE_BYTES) {
                                upstreamReq?.destroy(new Error('upstream_response_too_large'));
                                return;
                            }
                            chunks.push(chunk);
                        });
                        upstreamRes.on('end', () => {
                            finish({
                                ok: true,
                                value: {
                                    status: upstreamRes.statusCode ?? 502,
                                    headers: upstreamRes.headers,
                                    body: Buffer.concat(chunks),
                                },
                            });
                        });
                        upstreamRes.on('error', (err) => finish({ ok: false, retryable: false, err }));
                    },
                );
                upstreamReq.on('socket', (sock) => {
                    sock.once('connect', () => { connected = true; });
                });
                upstreamReq.on('timeout', () => upstreamReq?.destroy(new Error('upstream_timeout')));
                upstreamReq.on('error', (err: NodeJS.ErrnoException) => {
                    const retryable = !connected && (
                        err.code === 'ECONNREFUSED'
                        || err.code === 'ENETUNREACH'
                        || err.code === 'EHOSTUNREACH'
                    );
                    finish({ ok: false, retryable, err });
                });
                if (reqBody && reqBody.length > 0) upstreamReq.write(reqBody);
                upstreamReq.end();
            });
        };

        let proxyResult: ProxySuccess | ProxyFailure = {
            errorStatus: 502,
            errorCode: 'upstream_bad_gateway',
            errorMessage: '无法连接该内网应用服务，请确认服务已启动',
        };
        for (let i = 0; i < pinnedList.length; i += 1) {
            const attempt = await attemptProxy(pinnedList[i]);
            if (attempt.ok) {
                proxyResult = attempt.value;
                break;
            }
            if (attempt.retryable && i + 1 < pinnedList.length) {
                continue;
            }
            const msg = attempt.err.message;
            if (msg === 'upstream_response_too_large') {
                proxyResult = { errorStatus: 502, errorCode: 'upstream_too_large', errorMessage: '内网应用响应体超过代理上限' };
            } else if (msg === 'upstream_timeout') {
                proxyResult = { errorStatus: 504, errorCode: 'upstream_timeout', errorMessage: '内网应用响应超时' };
            } else if (msg === 'client_disconnected') {
                return reply.code(499).send();
            } else {
                proxyResult = { errorStatus: 502, errorCode: 'upstream_bad_gateway', errorMessage: '无法连接该内网应用服务，请确认服务已启动' };
            }
            break;
        }

        if ('errorStatus' in proxyResult) {
            return reply.code(proxyResult.errorStatus).send({
                error: proxyResult.errorCode,
                message: proxyResult.errorMessage,
            });
        }

        applyIsolatedAppHeaders(reply);

        for (const [k, v] of Object.entries(proxyResult.headers)) {
            if (v === undefined) continue;
            const lower = k.toLowerCase();
            if (STRIPPED_UPSTREAM_RESPONSE_HEADERS.has(lower)) {
                continue;
            }
            if (lower === 'location') {
                const rawLoc = Array.isArray(v) ? v[0] : v;
                if (typeof rawLoc === 'string' && rawLoc.trim()) {
                    try {
                        // Resolve relative redirects against the ACTUAL requested upstream URL, not base root.
                        const resolvedLoc = new URL(rawLoc, actualUpstreamRequestUrl);
                        if (resolvedLoc.origin === upstreamBase.origin) {
                            const relPath = basePath && resolvedLoc.pathname.startsWith(`${basePath}/`)
                                ? resolvedLoc.pathname.slice(basePath.length)
                                : basePath && resolvedLoc.pathname === basePath
                                    ? '/'
                                    : resolvedLoc.pathname;
                            reply.header('Location', `${parsedHost.appOrigin}${relPath}${resolvedLoc.search}${resolvedLoc.hash}`);
                        } else if (resolvedLoc.protocol === 'http:' || resolvedLoc.protocol === 'https:') {
                            reply.header('Location', resolvedLoc.href);
                        }
                    } catch {
                        // Drop malformed Location header
                    }
                }
                continue;
            }
            reply.header(k, v);
        }
        return reply.code(proxyResult.status).send(req.method === 'HEAD' ? undefined : proxyResult.body);
    }

    if (appsOrigin) {
        app.addHook('onRequest', async (req, reply) => {
            const parsedHost = parseIsolatedAppsHost(req, appsOrigin);
            if (!parsedHost) return;
            if (parsedHost.kind === 'apex') {
                const pathOnly = (req.raw.url || '/').split('?', 1)[0];
                if (pathOnly === '/_apps-health' && (req.method === 'GET' || req.method === 'HEAD')) {
                    reply.header('Cache-Control', 'no-store');
                    return reply.code(200).send({ ok: true, mode: 'isolated_apps_wildcard' });
                }
                return reply.code(404).send({ error: 'not_found' });
            }
            return handleAppSubdomainRequest(req, reply, parsedHost);
        });
    }

    return {
        appsOrigin,
        issueLaunchTicket,
        directUrlForResource: (resourceId: string) => (
            appsOrigin ? `${appsOrigin.originForResource(resourceId)}/` : undefined
        ),
    };
}
