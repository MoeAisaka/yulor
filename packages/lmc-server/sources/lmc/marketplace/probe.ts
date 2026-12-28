import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { McpOAuthMode, McpTransport, RuntimeMcpServerSpec } from './types';
import { discoverMcpOAuthMetadata, parseWwwAuthenticateBearer } from './oauth';
import { connectPinnedTlsSocket } from '../resourceHub/tlsPin';

export type MarketplaceMcpProbeStatus =
    | 'healthy'
    | 'auth_failed'
    | 'oauth_required'
    | 'bad_request'
    | 'timeout'
    | 'unreachable'
    | 'not_configured'
    | 'configured_local';

export interface MarketplaceMcpOAuthDiscoveryHint {
    resource?: string;
    issuer?: string;
    authorizationServers?: string[];
    scopesSupported?: string[];
    supportsDcr?: boolean;
}

export interface MarketplaceMcpProbeResult {
    itemId: string;
    serverName: string;
    transport: McpTransport | 'sql';
    ok: boolean;
    status: MarketplaceMcpProbeStatus;
    httpStatus?: number;
    latencyMs: number;
    toolsCount?: number;
    serverInfo?: { name?: string; version?: string };
    missingFields?: string[];
    oauthDiscovery?: MarketplaceMcpOAuthDiscoveryHint;
    hint: string;
    checkedAt: number;
}

export type MarketplaceProbeTarget =
    | {
        kind: 'builtin';
        itemId: string;
        serverName: string;
        missingFields: string[];
    }
    | {
        kind: 'missing_fields';
        itemId: string;
        serverName: string;
        transport: McpTransport;
        missingFields: string[];
    }
    | {
        kind: 'invalid_config';
        itemId: string;
        serverName: string;
        transport: McpTransport;
        reason?: string;
    }
    | {
        kind: 'resolved';
        itemId: string;
        serverName: string;
        spec: RuntimeMcpServerSpec;
        /** True only when the URL itself comes from admin/team config or an admin caller. */
        isAdminControlled: boolean;
        /** True only when this item is the caller's own personal custom MCP (never community/team/builtin). */
        isPersonalOwned?: boolean;
        /**
         * True when the caller may reach their own server-attested bound personal PCs:
         * either a personal custom MCP or a community template MCP whose URL was explicitly supplied
         * by the subscriber's own `target: 'url'` configuration field (never author-authored URL/defaultValue).
         */
        allowPersonalBoundPc?: boolean;
        /** Configured OAuth mode for this MCP item (defaults to 'auto'). */
        oauthMode?: McpOAuthMode;
        /** Optional explicit authorization server URL configured on this MCP item. */
        oauthAuthorizationServer?: string;
        /** True when this account currently has a stored OAuth grant for this MCP item. */
        hasOAuthGrant?: boolean;
    };

export interface PinnedProbeHttpRequest {
    url: URL;
    pinnedAddress: string;
    pinnedFamily: 4 | 6;
    method: 'GET' | 'POST' | 'HEAD';
    headers: Record<string, string>;
    body?: string;
    timeoutMs: number;
    maxBytes: number;
    readBody: boolean;
    /** Optional 64-hex leaf certificate SHA-256 pin (strictly honored for admin-controlled team HTTPS MCPs). */
    tlsPinSha256?: string | null;
}

export interface PinnedProbeHttpResponse {
    status: number;
    headers: Record<string, string | undefined>;
    body: string;
}

export interface ProbeDeps {
    requestImpl?: (req: PinnedProbeHttpRequest) => Promise<PinnedProbeHttpResponse>;
    lookupImpl?: (hostname: string) => Promise<Array<{ address: string; family?: number }>>;
    now?: () => number;
    initTimeoutMs?: number;
    toolsTimeoutMs?: number;
    /**
     * Canonical RFC1918 IPv4 addresses of the caller's own SSH-verified bound personal PCs.
     * Honored strictly when `target.isPersonalOwned === true && !target.isAdminControlled`.
     */
    allowedPersonalPrivateIps?: ReadonlySet<string> | readonly string[];
}

const MAX_PROBE_RESPONSE_BYTES = 256 * 1024;
const DEFAULT_INIT_TIMEOUT_MS = 6_000;
const DEFAULT_TOOLS_TIMEOUT_MS = 3_500;

const BLOCKED_HOSTNAMES = new Set([
    'localhost',
    'metadata.google.internal',
    'metadata.goog',
    'metadata.azure.internal',
]);

export function parseIpv4Octets(ip: string): [number, number, number, number] | null {
    const parts = ip.split('.');
    if (parts.length !== 4) return null;
    const nums: number[] = [];
    for (const part of parts) {
        if (!/^\d{1,3}$/.test(part)) return null;
        const n = Number(part);
        if (!Number.isInteger(n) || n < 0 || n > 255) return null;
        nums.push(n);
    }
    return [nums[0], nums[1], nums[2], nums[3]];
}

export function expandIpv6Words(raw: string): number[] | null {
    let ip = raw.toLowerCase().trim();
    const zoneIdx = ip.indexOf('%');
    if (zoneIdx >= 0) ip = ip.slice(0, zoneIdx);
    if (!ip.includes(':')) return null;

    // Handle embedded IPv4 tail (e.g. ::ffff:127.0.0.1 or ::10.0.0.1 or 64:ff9b::127.0.0.1)
    const lastColon = ip.lastIndexOf(':');
    const tail = ip.slice(lastColon + 1);
    if (tail.includes('.')) {
        const octets = parseIpv4Octets(tail);
        if (!octets) return null;
        const hi = ((octets[0] << 8) | octets[1]).toString(16);
        const lo = ((octets[2] << 8) | octets[3]).toString(16);
        ip = `${ip.slice(0, lastColon + 1)}${hi}:${lo}`;
    }

    const doubleColons = ip.split('::');
    if (doubleColons.length > 2) return null;
    const parseSegmentList = (seg: string): number[] | null => {
        if (!seg) return [];
        const parts = seg.split(':');
        const out: number[] = [];
        for (const p of parts) {
            if (!/^[0-9a-f]{1,4}$/.test(p)) return null;
            out.push(parseInt(p, 16));
        }
        return out;
    };

    if (doubleColons.length === 1) {
        const words = parseSegmentList(doubleColons[0]);
        return words && words.length === 8 ? words : null;
    }
    const left = parseSegmentList(doubleColons[0]);
    const right = parseSegmentList(doubleColons[1]);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function classifyIpv4(octets: [number, number, number, number]): 'public' | 'rfc1918' | 'blocked' {
    const [a, b, c, d] = octets;
    // Unspecified (0.0.0.0/8), Loopback (127.0.0.0/8), Link-local / AWS+GCP metadata (169.254.0.0/16)
    if (a === 0 || a === 127 || (a === 169 && b === 254)) return 'blocked';
    // Alibaba Cloud metadata (100.100.100.200) and CGNAT (100.64.0.0/10)
    if (a === 100 && b >= 64 && b <= 127) return 'blocked';
    // Multicast (224.0.0.0/4) and Reserved/Broadcast (240.0.0.0/4)
    if (a >= 224) return 'blocked';
    // RFC1918 corporate LAN ranges (allowed ONLY for admin/team-controlled URLs)
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
        return 'rfc1918';
    }
    // Benchmark (198.18.0.0/15) and IETF protocol assignments (192.0.0.0/24)
    if ((a === 198 && (b === 18 || b === 19)) || (a === 192 && b === 0 && c === 0)) {
        return 'blocked';
    }
    void d;
    return 'public';
}

function classifyIpv6(words: number[]): 'public' | 'rfc1918' | 'blocked' {
    const allZero = words.every((w) => w === 0);
    if (allZero) return 'blocked'; // ::
    const firstSixZero = words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0;
    // ::1 loopback
    if (firstSixZero && words[6] === 0 && words[7] === 1) return 'blocked';
    // IPv4-mapped ::ffff:a.b.c.d
    if (words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0xffff) {
        return classifyIpv4([
            (words[6] >> 8) & 0xff,
            words[6] & 0xff,
            (words[7] >> 8) & 0xff,
            words[7] & 0xff,
        ]);
    }
    // Deprecated IPv4-compatible ::a.b.c.d
    if (firstSixZero && (words[6] !== 0 || words[7] > 1)) {
        return classifyIpv4([
            (words[6] >> 8) & 0xff,
            words[6] & 0xff,
            (words[7] >> 8) & 0xff,
            words[7] & 0xff,
        ]);
    }
    // NAT64 well-known prefix 64:ff9b::/96 and local-use 64:ff9b:1::/48 -> always block embedded targets
    if (words[0] === 0x0064 && words[1] === 0xff9b) return 'blocked';
    // 6to4 2002::/16 (embeds IPv4 in words[1..2])
    if (words[0] === 0x2002) {
        return classifyIpv4([
            (words[1] >> 8) & 0xff,
            words[1] & 0xff,
            (words[2] >> 8) & 0xff,
            words[2] & 0xff,
        ]);
    }
    // Teredo 2001:0000::/32
    if (words[0] === 0x2001 && words[1] === 0x0000) return 'blocked';
    // Unique local fc00::/7 (includes fd00:ec2::254 AWS IPv6 metadata)
    if ((words[0] & 0xfe00) === 0xfc00) return 'blocked';
    // Link-local fe80::/10
    if ((words[0] & 0xffc0) === 0xfe80) return 'blocked';
    // Multicast ff00::/8
    if ((words[0] & 0xff00) === 0xff00) return 'blocked';
    // Only global unicast 2000::/3 is public
    if ((words[0] & 0xe000) !== 0x2000) return 'blocked';
    return 'public';
}

/**
 * Canonicalizes an IPv4 or IPv4-mapped/compatible IPv6 literal strictly when it falls inside
 * RFC1918 private LAN space (`10/8`, `172.16/12`, `192.168/16`). Returns `null` for public IPs,
 * hostnames, loopback, link-local, metadata, CGNAT, ULA, and all other reserved/blocked ranges.
 */
export function canonicalizePrivateIpv4(raw: string): string | null {
    const clean = raw.trim().replace(/^\[|\]$/g, '');
    if (!clean) return null;
    const v4 = parseIpv4Octets(clean);
    if (v4) {
        return classifyIpv4(v4) === 'rfc1918' ? `${v4[0]}.${v4[1]}.${v4[2]}.${v4[3]}` : null;
    }
    const v6 = expandIpv6Words(clean);
    if (!v6) return null;
    const firstFiveZero = v6[0] === 0 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0 && v6[4] === 0;
    const isMapped = firstFiveZero && v6[5] === 0xffff;
    const isCompat = firstFiveZero && v6[5] === 0 && (v6[6] !== 0 || v6[7] > 1);
    if (!isMapped && !isCompat) return null;
    const embedded: [number, number, number, number] = [
        (v6[6] >> 8) & 0xff,
        v6[6] & 0xff,
        (v6[7] >> 8) & 0xff,
        v6[7] & 0xff,
    ];
    return classifyIpv4(embedded) === 'rfc1918'
        ? `${embedded[0]}.${embedded[1]}.${embedded[2]}.${embedded[3]}`
        : null;
}

export function isProbeAddressAllowed(
    address: string,
    isAdminControlled: boolean,
    allowedPersonalPrivateIps?: ReadonlySet<string>,
): boolean {
    const clean = address.trim().replace(/^\[|\]$/g, '');
    if (!clean) return false;
    const v4 = parseIpv4Octets(clean);
    if (v4) {
        const cls = classifyIpv4(v4);
        if (cls === 'public') return true;
        if (cls === 'rfc1918') {
            if (isAdminControlled) return true;
            if (allowedPersonalPrivateIps && allowedPersonalPrivateIps.size > 0) {
                return allowedPersonalPrivateIps.has(`${v4[0]}.${v4[1]}.${v4[2]}.${v4[3]}`);
            }
        }
        return false;
    }
    const v6 = expandIpv6Words(clean);
    if (v6) {
        const cls = classifyIpv6(v6);
        if (cls === 'public') return true;
        if (cls === 'rfc1918') {
            if (isAdminControlled) return true;
            if (allowedPersonalPrivateIps && allowedPersonalPrivateIps.size > 0) {
                const canonical = canonicalizePrivateIpv4(clean);
                return Boolean(canonical && allowedPersonalPrivateIps.has(canonical));
            }
        }
        return false;
    }
    return false;
}

export function isBlockedHostnameLiteral(hostname: string): boolean {
    const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (!h) return true;
    return BLOCKED_HOSTNAMES.has(h) || h.endsWith('.localhost') || h.endsWith('.local');
}

export class ProbeInvalidHeaderError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'ProbeInvalidHeaderError';
    }
}

export function executePinnedHttpRequest(req: PinnedProbeHttpRequest): Promise<PinnedProbeHttpResponse> {
    return new Promise((resolveReq, rejectReq) => {
        const isHttps = req.url.protocol === 'https:';
        const mod = isHttps ? https : http;
        const port = req.url.port
            ? Number(req.url.port)
            : (isHttps ? 443 : 80);
        const path = `${req.url.pathname || '/'}${req.url.search || ''}`;
        const rawHost = req.url.hostname.replace(/^\[|\]$/g, '');
        let settled = false;

        // Pin socket connection strictly to the already-validated IP (zero second DNS lookup -> eliminates DNS-rebinding TOCTOU).
        const pinnedLookup = (
            _hostname: string,
            optionsOrCb: unknown,
            maybeCb?: unknown,
        ) => {
            const cb = (typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb) as (
                err: NodeJS.ErrnoException | null,
                address: string | Array<{ address: string; family: number }>,
                family?: number,
            ) => void;
            const opts = typeof optionsOrCb === 'object' && optionsOrCb !== null
                ? (optionsOrCb as { all?: boolean })
                : undefined;
            if (opts?.all) {
                cb(null, [{ address: req.pinnedAddress, family: req.pinnedFamily }]);
            } else {
                cb(null, req.pinnedAddress, req.pinnedFamily);
            }
        };

        const headers: Record<string, string> = {
            ...req.headers,
            Host: req.url.host,
        };
        if (req.body !== undefined) {
            headers['Content-Length'] = String(Buffer.byteLength(req.body, 'utf8'));
        }
        for (const [hk, hv] of Object.entries(headers)) {
            try {
                http.validateHeaderName(hk);
                http.validateHeaderValue(hk, hv);
                if (!/^[\t\x20-\x7E]*$/.test(hv)) {
                    throw new Error(`Invalid ASCII header value for ${hk}`);
                }
            } catch {
                rejectReq(new ProbeInvalidHeaderError(`请求头 ${hk} 包含非法字符（如中文、换行或不可见字符）`));
                return;
            }
        }

        let clientReq: http.ClientRequest;
        let preVerifiedSocket: import('node:tls').TLSSocket | null = null;
        const startedAt = Date.now();
        if (req.tlsPinSha256 && !isHttps) {
            settled = true;
            rejectReq(new Error('TLS certificate pinning requires an https:// URL'));
            return;
        }
        if (isHttps && req.tlsPinSha256) {
            connectPinnedTlsSocket({
                host: req.pinnedAddress,
                port,
                servername: net.isIP(rawHost) ? undefined : rawHost,
                expectedPinHex: req.tlsPinSha256,
                timeoutMs: req.timeoutMs,
            }).then((tlsSock) => {
                preVerifiedSocket = tlsSock;
                issueHttpRequest(tlsSock);
            }).catch((err) => {
                settled = true;
                rejectReq(err instanceof Error ? err : new Error(String(err)));
            });
            return;
        }
        issueHttpRequest(null);

        function issueHttpRequest(verifiedSock: import('node:tls').TLSSocket | null) {
        try {
            const reqMod = verifiedSock ? http : mod;
            const pinnedAgent = verifiedSock
                ? Object.assign(new http.Agent({ keepAlive: false }), { createConnection: () => verifiedSock })
                : undefined;
            clientReq = reqMod.request(
            {
                protocol: verifiedSock ? 'http:' : req.url.protocol,
                hostname: rawHost,
                port,
                path,
                method: req.method,
                headers,
                ...(pinnedAgent
                    ? { agent: pinnedAgent }
                    : {
                        // Disable global keep-alive pooling so a fresh socket is always opened
                        // against `req.pinnedAddress` even if the same hostname later resolves to a new IP.
                        agent: false,
                        lookup: pinnedLookup as any,
                        ...(isHttps ? { servername: net.isIP(rawHost) ? undefined : rawHost, rejectUnauthorized: true } : {}),
                    }),
            },
            (res) => {
                const status = res.statusCode ?? 0;
                const respHeaders: Record<string, string | undefined> = {};
                for (const [k, v] of Object.entries(res.headers)) {
                    respHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
                }
                if (!req.readBody) {
                    res.destroy();
                    if (!settled) {
                        settled = true;
                        clearTimeout(timer);
                        resolveReq({ status, headers: respHeaders, body: '' });
                    }
                    return;
                }
                const chunks: Buffer[] = [];
                let total = 0;
                const finish = () => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    resolveReq({
                        status,
                        headers: respHeaders,
                        body: Buffer.concat(chunks, total).toString('utf8'),
                    });
                };
                res.on('data', (chunk: Buffer) => {
                    if (settled) return;
                    const remaining = req.maxBytes - total;
                    if (remaining <= 0) {
                        res.destroy();
                        finish();
                        return;
                    }
                    if (chunk.length > remaining) {
                        chunks.push(chunk.subarray(0, remaining));
                        total += remaining;
                        res.destroy();
                        finish();
                        return;
                    }
                    chunks.push(chunk);
                    total += chunk.length;
                });
                res.once('end', finish);
                res.once('close', finish);
                res.once('error', (err) => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    rejectReq(err);
                });
            },
        );
        } catch (err) {
            settled = true;
            rejectReq(err instanceof Error ? err : new Error(String(err)));
            return;
        }

        const remainingTimeoutMs = Math.max(1, req.timeoutMs - (Date.now() - startedAt));
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            const timeoutErr = Object.assign(new Error('Probe request timed out'), { name: 'TimeoutError' });
            clientReq.destroy(timeoutErr);
            if (preVerifiedSocket && !preVerifiedSocket.destroyed) preVerifiedSocket.destroy(timeoutErr);
            rejectReq(timeoutErr);
        }, remainingTimeoutMs);

        clientReq.once('error', (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (preVerifiedSocket && !preVerifiedSocket.destroyed) preVerifiedSocket.destroy();
            rejectReq(err);
        });

        if (req.body !== undefined) {
            clientReq.write(req.body);
        }
        clientReq.end();
        }
    });
}

function parseJsonRpcPayload(raw: string): Record<string, unknown> | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('{')) {
        try {
            const parsed = JSON.parse(trimmed);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed as Record<string, unknown>;
            }
        } catch {
            // Fall through to SSE line scanning
        }
    }
    const lines = trimmed.split(/\r?\n/);
    let dataLines: string[] = [];
    const flush = (): Record<string, unknown> | null => {
        if (dataLines.length === 0) return null;
        const joined = dataLines.join('\n').trim();
        dataLines = [];
        if (!joined || joined === '[DONE]') return null;
        try {
            const parsed = JSON.parse(joined);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed as Record<string, unknown>;
            }
        } catch {
            return null;
        }
        return null;
    };
    for (const line of lines) {
        if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart());
        } else if (line.trim() === '') {
            const found = flush();
            if (found && ('result' in found || 'error' in found)) return found;
        }
    }
    const tail = flush();
    return tail && ('result' in tail || 'error' in tail) ? tail : null;
}

function sanitizeServerInfo(raw: unknown): { name?: string; version?: string } | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const obj = raw as Record<string, unknown>;
    const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim().slice(0, 80) : undefined;
    const version = typeof obj.version === 'string' && obj.version.trim() ? obj.version.trim().slice(0, 40) : undefined;
    if (!name && !version) return undefined;
    return { ...(name ? { name } : {}), ...(version ? { version } : {}) };
}

function isAbortOrTimeoutError(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;
    const e = err as { name?: string; code?: string; message?: string };
    return e.name === 'TimeoutError'
        || e.name === 'AbortError'
        || e.code === 'ABORT_ERR'
        || e.code === 'ETIMEDOUT'
        || /timed?\s*out|aborted/i.test(String(e.message ?? ''));
}

export async function probeMarketplaceMcpItem(
    target: MarketplaceProbeTarget,
    deps: ProbeDeps = {},
): Promise<MarketplaceMcpProbeResult> {
    const now = deps.now ?? (() => Date.now());
    const startedAt = now();
    const checkedAt = startedAt;

    if (target.kind === 'builtin') {
        if (target.missingFields.length > 0) {
            return {
                itemId: target.itemId,
                serverName: target.serverName,
                transport: 'builtin',
                ok: false,
                status: 'not_configured',
                latencyMs: 0,
                missingFields: target.missingFields,
                hint: `缺少必填配置项：${target.missingFields.join('、')}`,
                checkedAt,
            };
        }
        return {
            itemId: target.itemId,
            serverName: target.serverName,
            transport: 'builtin',
            ok: true,
            status: 'configured_local',
            latencyMs: 0,
            hint: '内置能力由宿主机运行时自动挂载',
            checkedAt,
        };
    }

    if (target.kind === 'missing_fields') {
        return {
            itemId: target.itemId,
            serverName: target.serverName,
            transport: target.transport,
            ok: false,
            status: 'not_configured',
            latencyMs: 0,
            missingFields: target.missingFields,
            hint: `请先完善必填配置：${target.missingFields.join('、')}`,
            checkedAt,
        };
    }

    if (target.kind === 'invalid_config') {
        return {
            itemId: target.itemId,
            serverName: target.serverName,
            transport: target.transport,
            ok: false,
            status: 'bad_request',
            latencyMs: 0,
            hint: target.reason || '连接地址或配置格式无效，请检查是否填写了合法的 http:// 或 https:// MCP 地址',
            checkedAt,
        };
    }

    const { spec, isAdminControlled } = target;
    if (spec.transport === 'stdio') {
        return {
            itemId: target.itemId,
            serverName: spec.serverName,
            transport: 'stdio',
            ok: true,
            status: 'configured_local',
            latencyMs: 0,
            hint: '本地命令行 MCP 将在宿主机启动会话时加载',
            checkedAt,
        };
    }

    if (spec.transport === 'sql') {
        return {
            itemId: target.itemId,
            serverName: spec.serverName,
            transport: 'sql',
            ok: true,
            status: 'configured_local',
            latencyMs: 0,
            hint: '只读数据库连接配置格式有效，将在宿主机运行时直连校验',
            checkedAt,
        };
    }

    const url = spec.url?.trim() ?? '';
    if (!url) {
        return {
            itemId: target.itemId,
            serverName: spec.serverName,
            transport: spec.transport,
            ok: false,
            status: 'not_configured',
            latencyMs: 0,
            hint: '尚未配置有效的 MCP 服务地址',
            checkedAt,
        };
    }

    let parsedUrl: URL;
    try {
        parsedUrl = new URL(url);
        if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
            return {
                itemId: target.itemId,
                serverName: spec.serverName,
                transport: spec.transport,
                ok: false,
                status: 'bad_request',
                latencyMs: 0,
                hint: '仅支持 http:// 或 https:// 协议的远程 MCP 地址',
                checkedAt,
            };
        }
    } catch {
        return {
            itemId: target.itemId,
            serverName: spec.serverName,
            transport: spec.transport,
            ok: false,
            status: 'bad_request',
            latencyMs: 0,
            hint: 'MCP 服务地址格式不合法，请核对链接是否完整',
            checkedAt,
        };
    }

    const rawHost = parsedUrl.hostname.replace(/^\[|\]$/g, '');
    if (isBlockedHostnameLiteral(rawHost)) {
        return {
            itemId: target.itemId,
            serverName: spec.serverName,
            transport: spec.transport,
            ok: false,
            status: 'unreachable',
            latencyMs: Math.max(0, now() - startedAt),
            hint: '目标地址指向本机回环或受限元数据主机名，服务端已拒绝探测',
            checkedAt,
        };
    }

    // Strict SSRF & DNS-rebinding defense: resolve once, validate EVERY returned address,
    // and pin the socket connection directly to the validated IP (zero second DNS lookup).
    // Personal custom MCPs — and parameterized community templates whose URL was explicitly supplied by
    // the subscriber's own `target: 'url'` field — may additionally reach the caller's own SSH-verified bound PCs.
    const canUsePersonalBoundPc = (target.allowPersonalBoundPc === true || target.isPersonalOwned === true) && !isAdminControlled;
    let effectiveAllowedPrivateIps: Set<string> | undefined;
    if (canUsePersonalBoundPc && deps.allowedPersonalPrivateIps) {
        const sanitized = new Set<string>();
        for (const rawIp of deps.allowedPersonalPrivateIps) {
            const canonical = canonicalizePrivateIpv4(String(rawIp ?? ''));
            if (canonical) sanitized.add(canonical);
        }
        if (sanitized.size > 0) effectiveAllowedPrivateIps = sanitized;
    }

    let pinnedAddress: string;
    let pinnedFamily: 4 | 6;
    const ipVersion = net.isIP(rawHost);
    if (ipVersion === 4 || ipVersion === 6) {
        if (!isProbeAddressAllowed(rawHost, isAdminControlled, effectiveAllowedPrivateIps)) {
            return {
                itemId: target.itemId,
                serverName: spec.serverName,
                transport: spec.transport,
                ok: false,
                status: 'unreachable',
                latencyMs: Math.max(0, now() - startedAt),
                hint: isAdminControlled
                    ? '目标地址指向受限回环或云元数据网段，服务端已拒绝探测'
                    : canUsePersonalBoundPc
                        ? '仅允许探测公网地址或本人已校验的绑定个人电脑地址，禁止探测其他私网或受限网段'
                        : '非管理员发布的内网 MCP 禁止直接探测私网或受限网段，请联系管理员转为团队能力或改用个人电脑配置项',
                checkedAt,
            };
        }
        pinnedAddress = rawHost;
        pinnedFamily = ipVersion;
    } else {
        const lookupImpl = deps.lookupImpl ?? (async (hostname: string) => dns.lookup(hostname, { all: true }));
        try {
            const resolvedAddrs = await lookupImpl(rawHost);
            if (!Array.isArray(resolvedAddrs) || resolvedAddrs.length === 0) {
                return {
                    itemId: target.itemId,
                    serverName: spec.serverName,
                    transport: spec.transport,
                    ok: false,
                    status: 'unreachable',
                    latencyMs: Math.max(0, now() - startedAt),
                    hint: '域名解析失败，请检查 MCP 地址是否正确',
                    checkedAt,
                };
            }
            if (resolvedAddrs.some((entry) => !isProbeAddressAllowed(entry.address, isAdminControlled, effectiveAllowedPrivateIps))) {
                return {
                    itemId: target.itemId,
                    serverName: spec.serverName,
                    transport: spec.transport,
                    ok: false,
                    status: 'unreachable',
                    latencyMs: Math.max(0, now() - startedAt),
                    hint: isAdminControlled
                        ? '目标域名解析到受限回环或云元数据地址，服务端已拒绝探测'
                        : canUsePersonalBoundPc
                            ? '目标域名解析到未授权的私网或受限网段，仅允许公网地址或本人已校验的绑定个人电脑地址'
                            : '目标域名解析到私有或受限网段，非团队级 MCP 禁止服务端探测',
                    checkedAt,
                };
            }
            pinnedAddress = resolvedAddrs[0].address.trim();
            const detected = net.isIP(pinnedAddress);
            pinnedFamily = detected === 6 ? 6 : 4;
        } catch {
            return {
                itemId: target.itemId,
                serverName: spec.serverName,
                transport: spec.transport,
                ok: false,
                status: 'unreachable',
                latencyMs: Math.max(0, now() - startedAt),
                hint: '目标主机无法解析或网络不可达',
                checkedAt,
            };
        }
    }

    const requestImpl = deps.requestImpl ?? executePinnedHttpRequest;
    const initTimeoutMs = deps.initTimeoutMs ?? DEFAULT_INIT_TIMEOUT_MS;
    const toolsTimeoutMs = deps.toolsTimeoutMs ?? DEFAULT_TOOLS_TIMEOUT_MS;
    const baseHeaders: Record<string, string> = {
        ...(spec.headers ?? {}),
    };
    const tlsPinSha256 = target.isAdminControlled && spec.tlsPinSha256 ? spec.tlsPinSha256 : null;

    try {
        const initRes = await requestImpl({
            url: parsedUrl,
            pinnedAddress,
            pinnedFamily,
            ...(tlsPinSha256 ? { tlsPinSha256 } : {}),
            method: 'POST',
            headers: {
                ...baseHeaders,
                'Content-Type': 'application/json',
                Accept: 'application/json, text/event-stream',
            },
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'initialize',
                params: {
                    protocolVersion: '2024-11-05',
                    capabilities: {},
                    clientInfo: { name: 'yulor-health-probe', version: '1.0.0' },
                },
            }),
            timeoutMs: initTimeoutMs,
            maxBytes: MAX_PROBE_RESPONSE_BYTES,
            readBody: true,
        });

        const latencyMs = Math.max(0, now() - startedAt);
        const httpStatus = initRes.status;

        const maybeBuildOAuthRequiredResult = async (
            challengeHeader: string | undefined,
            statusCode: number,
            currentLatencyMs: number,
        ): Promise<MarketplaceMcpProbeResult | null> => {
            if (statusCode !== 401) return null;
            const oauthMode = target.oauthMode ?? 'auto';
            if (oauthMode === 'none') return null;
            const parsedChallenge = parseWwwAuthenticateBearer(challengeHeader);
            let discovered: Awaited<ReturnType<typeof discoverMcpOAuthMetadata>> = null;
            if (parsedChallenge?.resourceMetadataUrl || parsedChallenge || oauthMode === 'oauth2' || target.hasOAuthGrant) {
                try {
                    discovered = await discoverMcpOAuthMetadata(
                        {
                            mcpUrl: url,
                            isAdminControlled,
                            explicitAuthorizationServer: target.oauthAuthorizationServer,
                            wwwAuthenticateHeader: challengeHeader,
                            allowProbeChallenge: false,
                        },
                        {
                            ...deps,
                            discoveryTimeoutMs: Math.min(initTimeoutMs, 4_000),
                        },
                    );
                } catch {
                    discovered = null;
                }
            }
            if (!discovered && !parsedChallenge?.resourceMetadataUrl && oauthMode !== 'oauth2' && !target.hasOAuthGrant) {
                return null;
            }
            const oauthDiscovery: MarketplaceMcpOAuthDiscoveryHint = discovered
                ? {
                    resource: discovered.resource,
                    issuer: discovered.issuer,
                    authorizationServers: [discovered.issuer],
                    ...(discovered.scopesSupported.length > 0 ? { scopesSupported: discovered.scopesSupported } : {}),
                    supportsDcr: discovered.supportsDcr,
                }
                : {
                    resource: url,
                    ...(parsedChallenge?.scope ? { scopesSupported: parsedChallenge.scope.split(/\s+/).filter(Boolean) } : {}),
                };
            return {
                itemId: target.itemId,
                serverName: spec.serverName,
                transport: spec.transport,
                ok: false,
                status: 'oauth_required',
                httpStatus: statusCode,
                latencyMs: currentLatencyMs,
                oauthDiscovery,
                hint: target.hasOAuthGrant
                    ? 'OAuth 2.0 授权令牌已被服务端拒绝或已失效，请点击「重新授权」恢复连接'
                    : '该远程 MCP 采用标准 OAuth 2.0 授权，请点击「去授权」完成登录，Yulor 将自动托管并续签令牌',
                checkedAt,
            };
        };

        if (httpStatus === 401 || httpStatus === 403) {
            const oauthResult = await maybeBuildOAuthRequiredResult(
                initRes.headers['www-authenticate'],
                httpStatus,
                latencyMs,
            );
            if (oauthResult) return oauthResult;
            return {
                itemId: target.itemId,
                serverName: spec.serverName,
                transport: spec.transport,
                ok: false,
                status: 'auth_failed',
                httpStatus,
                latencyMs,
                hint: '鉴权失败，请检查该 MCP 的 Token、API Key 或连接地址是否有效且未过期',
                checkedAt,
            };
        }

        if (httpStatus >= 300 && httpStatus < 400) {
            return {
                itemId: target.itemId,
                serverName: spec.serverName,
                transport: spec.transport,
                ok: false,
                status: 'unreachable',
                httpStatus,
                latencyMs,
                hint: '目标地址触发了 HTTP 重定向，请直接填写最终的 MCP 服务地址',
                checkedAt,
            };
        }

        // Legacy SSE-only MCP endpoints reject POST /sse with 400/404/405; verify SSE GET handshake using the same pinned IP.
        if (spec.transport === 'sse' && (httpStatus === 400 || httpStatus === 404 || httpStatus === 405)) {
            try {
                const sseRes = await requestImpl({
                    url: parsedUrl,
                    pinnedAddress,
                    pinnedFamily,
                    ...(tlsPinSha256 ? { tlsPinSha256 } : {}),
                    method: 'GET',
                    headers: {
                        ...baseHeaders,
                        Accept: 'text/event-stream',
                    },
                    timeoutMs: Math.min(initTimeoutMs, 4_000),
                    maxBytes: 0,
                    readBody: false,
                });
                const sseStatus = sseRes.status;
                const ct = (sseRes.headers['content-type'] || '').toLowerCase();
                const sseLatency = Math.max(0, now() - startedAt);
                if (sseStatus === 401 || sseStatus === 403) {
                    const oauthResult = await maybeBuildOAuthRequiredResult(
                        sseRes.headers['www-authenticate'],
                        sseStatus,
                        sseLatency,
                    );
                    if (oauthResult) return oauthResult;
                    return {
                        itemId: target.itemId,
                        serverName: spec.serverName,
                        transport: spec.transport,
                        ok: false,
                        status: 'auth_failed',
                        httpStatus: sseStatus,
                        latencyMs: sseLatency,
                        hint: 'SSE 通道鉴权失败，请检查凭据或连接链接是否已过期',
                        checkedAt,
                    };
                }
                if (sseStatus >= 200 && sseStatus < 300 && (ct.includes('text/event-stream') || ct === '')) {
                    return {
                        itemId: target.itemId,
                        serverName: spec.serverName,
                        transport: spec.transport,
                        ok: true,
                        status: 'healthy',
                        httpStatus: sseStatus,
                        latencyMs: sseLatency,
                        hint: 'SSE 通道握手成功',
                        checkedAt,
                    };
                }
                return {
                    itemId: target.itemId,
                    serverName: spec.serverName,
                    transport: spec.transport,
                    ok: false,
                    status: sseStatus >= 400 && sseStatus < 500 ? 'bad_request' : 'unreachable',
                    httpStatus: sseStatus,
                    latencyMs: sseLatency,
                    hint: '目标 SSE 地址响应异常，请确认填写的是完整的 MCP 链接',
                    checkedAt,
                };
            } catch (sseErr) {
                return {
                    itemId: target.itemId,
                    serverName: spec.serverName,
                    transport: spec.transport,
                    ok: false,
                    status: isAbortOrTimeoutError(sseErr) ? 'timeout' : 'unreachable',
                    latencyMs: Math.max(0, now() - startedAt),
                    hint: isAbortOrTimeoutError(sseErr) ? '连接超时，目标 MCP 服务未在预期时间内响应' : '无法连接到目标 MCP 服务',
                    checkedAt,
                };
            }
        }

        if (httpStatus === 400 || httpStatus === 422 || httpStatus === 404 || httpStatus === 405) {
            return {
                itemId: target.itemId,
                serverName: spec.serverName,
                transport: spec.transport,
                ok: false,
                status: 'bad_request',
                httpStatus,
                latencyMs,
                hint: '目标服务拒绝了 MCP 握手请求，请核对是否为完整的 Streamable HTTP / SSE 链接且不含多余引号或空格',
                checkedAt,
            };
        }

        if (httpStatus < 200 || httpStatus >= 300) {
            return {
                itemId: target.itemId,
                serverName: spec.serverName,
                transport: spec.transport,
                ok: false,
                status: 'unreachable',
                httpStatus,
                latencyMs,
                hint: `目标 MCP 服务返回 HTTP ${httpStatus}，服务可能正在重启或暂时不可用`,
                checkedAt,
            };
        }

        const rpc = parseJsonRpcPayload(initRes.body);
        if (rpc && rpc.error && typeof rpc.error === 'object') {
            const rpcErr = rpc.error as { code?: unknown };
            const isAuthRpc = rpcErr.code === 401 || rpcErr.code === 403 || rpcErr.code === -32001;
            return {
                itemId: target.itemId,
                serverName: spec.serverName,
                transport: spec.transport,
                ok: false,
                status: isAuthRpc ? 'auth_failed' : 'bad_request',
                httpStatus,
                latencyMs,
                hint: isAuthRpc
                    ? 'MCP 服务返回鉴权错误，请检查令牌配置'
                    : 'MCP 初始化握手被拒绝，请确认目标服务兼容 MCP 协议',
                checkedAt,
            };
        }

        const resultObj = rpc && rpc.result && typeof rpc.result === 'object'
            ? (rpc.result as Record<string, unknown>)
            : null;
        if (!resultObj) {
            return {
                itemId: target.itemId,
                serverName: spec.serverName,
                transport: spec.transport,
                ok: false,
                status: 'bad_request',
                httpStatus,
                latencyMs,
                hint: '目标地址未返回有效的 MCP JSON-RPC 握手响应，请核对链接是否正确',
                checkedAt,
            };
        }

        const serverInfo = sanitizeServerInfo(resultObj.serverInfo);
        const mcpSessionId = initRes.headers['mcp-session-id']?.trim();
        let toolsCount: number | undefined;
        try {
            const toolsRes = await requestImpl({
                url: parsedUrl,
                pinnedAddress,
                pinnedFamily,
                ...(tlsPinSha256 ? { tlsPinSha256 } : {}),
                method: 'POST',
                headers: {
                    ...baseHeaders,
                    'Content-Type': 'application/json',
                    Accept: 'application/json, text/event-stream',
                    ...(mcpSessionId ? { 'Mcp-Session-Id': mcpSessionId } : {}),
                },
                body: JSON.stringify({
                    jsonrpc: '2.0',
                    id: 2,
                    method: 'tools/list',
                    params: {},
                }),
                timeoutMs: toolsTimeoutMs,
                maxBytes: MAX_PROBE_RESPONSE_BYTES,
                readBody: true,
            });
            if (toolsRes.status >= 200 && toolsRes.status < 300) {
                const toolsRpc = parseJsonRpcPayload(toolsRes.body);
                const toolsResult = toolsRpc?.result && typeof toolsRpc.result === 'object'
                    ? (toolsRpc.result as Record<string, unknown>)
                    : null;
                if (Array.isArray(toolsResult?.tools)) {
                    toolsCount = toolsResult.tools.length;
                }
            }
        } catch {
            // Optional tools/list failure does not negate a successful initialize handshake.
        }

        return {
            itemId: target.itemId,
            serverName: spec.serverName,
            transport: spec.transport,
            ok: true,
            status: 'healthy',
            httpStatus,
            latencyMs,
            ...(toolsCount !== undefined ? { toolsCount } : {}),
            ...(serverInfo ? { serverInfo } : {}),
            hint: toolsCount !== undefined
                ? `MCP 握手成功，发现 ${toolsCount} 个可用工具`
                : 'MCP 握手成功',
            checkedAt,
        };
    } catch (err) {
        const latencyMs = Math.max(0, now() - startedAt);
        if (err instanceof ProbeInvalidHeaderError) {
            return {
                itemId: target.itemId,
                serverName: spec.serverName,
                transport: spec.transport,
                ok: false,
                status: 'bad_request',
                latencyMs,
                hint: err.message,
                checkedAt,
            };
        }
        const timedOut = isAbortOrTimeoutError(err);
        return {
            itemId: target.itemId,
            serverName: spec.serverName,
            transport: spec.transport,
            ok: false,
            status: timedOut ? 'timeout' : 'unreachable',
            latencyMs,
            hint: timedOut
                ? '连接超时，目标 MCP 服务未在预期时间内响应'
                : '无法连接到目标 MCP 服务，请检查网络连通性与地址',
            checkedAt,
        };
    }
}
